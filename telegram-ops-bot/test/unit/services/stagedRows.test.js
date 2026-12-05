'use strict';

/**
 * STG-1 — the rows of a container upload wait in two places (the bot's own
 * disk and Postgres). Approve reads the file first and falls back to the
 * database; either copy is used only when it hashes to the fingerprint on
 * the request.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const pool = require(path.join(SRC, 'db/postgresPool'));
const staged = require(path.join(SRC, 'services/stagedRows'));

const ROWS = Array.from({ length: 6 }, (_, i) => ({
  packageNo: String(2001 + Math.floor(i / 3)), thanNo: (i % 3) + 1, design: '90253-A', shade: '', color: '',
  yards: 30, netMtrs: 0, netWeight: 0, notes: '', indent: 'SA/2026/594', csNo: '',
}));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** An in-memory `staged_uploads` behind the pool seam. `fail` makes every query throw. */
function memoryDb() {
  const table = new Map();
  const state = { table, calls: [], fail: null };
  state.query = async (text, params = []) => {
    const sql = String(text).replace(/\s+/g, ' ').trim();
    state.calls.push({ sql, params });
    if (state.fail) throw new Error(state.fail);
    if (sql.startsWith('INSERT INTO staged_uploads')) {
      table.set(params[0], { row_count: params[1], payload: params[2] });
      return { rowCount: 1, rows: [] };
    }
    if (sql.startsWith('SELECT payload FROM staged_uploads')) {
      const row = table.get(params[0]);
      return { rows: row ? [{ payload: row.payload }] : [] };
    }
    if (sql.startsWith('DELETE FROM staged_uploads WHERE sha256')) {
      return { rowCount: table.delete(params[0]) ? 1 : 0, rows: [] };
    }
    if (sql.startsWith('DELETE FROM staged_uploads WHERE created_at')) return { rowCount: 0, rows: [] };
    throw new Error(`unexpected SQL: ${sql}`);
  };
  return state;
}

/** Run `fn` with a temp staging folder and (unless db is null) a database behind the pool seam. */
async function scene(db, fn) {
  const orig = { enabled: pool.isEnabled, query: pool.query };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stg1-'));
  pool.isEnabled = () => Boolean(db);
  pool.query = db ? db.query : (async () => null);
  try {
    return await fn(dir);
  } finally {
    pool.isEnabled = orig.enabled; pool.query = orig.query;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/** The request fields, as the Add Stock door writes them (the mark only when the database took the rows). */
const ajOf = (s) => ({ balesStagedPath: s.path, stagedSha256: s.sha256, ...(s.inDb ? { stagedInDb: true } : {}) });
/** A database that accepts the call and never answers. */
function silentDb() {
  const state = { calls: 0 };
  state.query = () => { state.calls += 1; return new Promise(() => {}); };
  return state;
}

test('stage: the same file as before (name, bytes, fingerprint) and one database copy', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    const payload = JSON.stringify(ROWS);
    assert.equal(s.sha256, sha(payload));
    assert.equal(s.path, path.join(dir, `pl-${s.sha256.slice(0, 16)}.json`));
    assert.equal(s.count, 6);
    assert.equal(s.onDisk, true);
    assert.equal(s.inDb, true);
    assert.equal(s.dbOn, true);
    assert.equal(fs.readFileSync(s.path, 'utf8'), payload);
    assert.deepEqual(db.table.get(s.sha256), { row_count: 6, payload });
    assert.ok(db.calls.some((c) => c.sql.startsWith('DELETE FROM staged_uploads WHERE created_at')), 'old uploads are swept when a new one is staged');
  });
});

test('the default staging folder is the one the executor has always read', () => {
  assert.equal(staged.DIR, path.join(SRC, '..', 'data', 'uploads'));
});

test('read: the file is used when it is there, and the database is not asked', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    db.calls.length = 0;
    const res = await staged.read(ajOf(s));
    assert.deepEqual(res, { ok: true, rows: ROWS, from: 'file' });
    assert.equal(db.calls.length, 0);
  });
});

test('read after a restart: the file is gone, the database copy lands the same rows', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.unlinkSync(s.path); // what a deploy does to the disk
    const res = await staged.read(ajOf(s));
    assert.equal(res.ok, true);
    assert.equal(res.from, 'database');
    assert.deepEqual(res.rows, ROWS);
  });
});

test('read: no file and no database copy is "gone", with the sentence the admin has always been given', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.unlinkSync(s.path);
    db.table.clear();
    const res = await staged.read(ajOf(s));
    assert.deepEqual(res, { ok: false, reason: 'gone' });
    assert.equal(staged.failureMessage(res),
      'Staged container file is gone (bot restarted since submission). Please re-upload the packing list and submit again.');
  });
});

test('without Postgres nothing changes: file only at Submit, "gone" after a restart', async () => {
  await scene(null, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    assert.equal(s.onDisk, true);
    assert.equal(s.inDb, false);
    assert.equal(s.dbOn, false, 'no database at all: nothing to warn about');
    assert.deepEqual(await staged.read(ajOf(s)), { ok: true, rows: ROWS, from: 'file' });
    fs.unlinkSync(s.path);
    assert.deepEqual(await staged.read(ajOf(s)), { ok: false, reason: 'gone' });
  });
});

test('read: a file that fails its fingerprint is not used; the database copy is', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.writeFileSync(s.path, JSON.stringify([{ packageNo: '9999', thanNo: 1, design: 'X', yards: 1 }]));
    const res = await staged.read(ajOf(s));
    assert.equal(res.from, 'database');
    assert.deepEqual(res.rows, ROWS);
  });
});

test('read: a file that fails its fingerprint, with no database copy, is an integrity failure', async () => {
  await scene(null, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.writeFileSync(s.path, '[]');
    const res = await staged.read(ajOf(s));
    assert.deepEqual(res, { ok: false, reason: 'integrity' });
    assert.equal(staged.failureMessage(res),
      'Staged container file failed integrity check. Please re-upload the packing list and submit again.');
  });
});

test('read: bytes that hash right but are not a list of rows are "corrupted"', async () => {
  await scene(null, async (dir) => {
    for (const junk of ['{not json', '{"rows":[]}', '"text"', '12']) {
      const file = path.join(dir, 'pl-junk.json');
      fs.writeFileSync(file, junk);
      const res = await staged.read({ balesStagedPath: file, stagedSha256: sha(junk) });
      assert.deepEqual(res, { ok: false, reason: 'corrupted' }, junk);
    }
    assert.equal(staged.failureMessage({ reason: 'corrupted' }),
      'Staged container file is corrupted. Please re-upload the packing list and submit again.');
  });
});

test('read: a database copy that fails its fingerprint is never used', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.unlinkSync(s.path);
    db.table.set(s.sha256, { row_count: 1, payload: JSON.stringify([{ packageNo: '9999' }]) });
    assert.deepEqual(await staged.read(ajOf(s)), { ok: false, reason: 'integrity' });
  });
});

test('read: the file is gone and the database cannot be asked: worth another tap, not a re-upload', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.unlinkSync(s.path);
    db.fail = 'connection terminated unexpectedly';
    const res = await staged.read(ajOf(s));
    assert.deepEqual(res, { ok: false, reason: 'unreadable', detail: 'connection terminated unexpectedly' });
    assert.equal(staged.failureMessage(res),
      'Nothing was added: the waiting rows of this container could not be read right now (connection terminated unexpectedly).'
      + ' Tap ✅ Approve again in a minute, from 🛂 Approvals.');
    db.fail = null;
    assert.equal((await staged.read(ajOf(s))).from, 'database', 'the next tap reads it');
  });
});

test('read: a request with no fingerprint (raised before fingerprints) reads its file as before and asks no database', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const file = path.join(dir, 'pl-old.json');
    fs.writeFileSync(file, JSON.stringify(ROWS));
    assert.deepEqual(await staged.read({ balesStagedPath: file }), { ok: true, rows: ROWS, from: 'file' });
    fs.unlinkSync(file);
    assert.deepEqual(await staged.read({ balesStagedPath: file }), { ok: false, reason: 'gone' });
    assert.equal(db.calls.length, 0);
  });
});

test('read: a request that names no file at all still finds its database copy', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    const res = await staged.read({ stagedSha256: s.sha256 });
    assert.equal(res.from, 'database');
    assert.deepEqual(res.rows, ROWS);
  });
});

test('stage: a database that cannot be written leaves the upload as it was before (file only)', async () => {
  const db = memoryDb();
  db.fail = 'too many clients';
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    assert.equal(s.onDisk, true);
    assert.equal(s.inDb, false);
    assert.equal(s.dbOn, true, 'there is a database and it did not take the rows: the uploader is told');
    assert.deepEqual(await staged.read(ajOf(s)), { ok: true, rows: ROWS, from: 'file' });
  });
});

test('stage: a disk that cannot be written still keeps the upload in the database', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const blocked = path.join(dir, 'a-file-not-a-folder');
    fs.writeFileSync(blocked, 'x');
    const s = await staged.stage(ROWS, { dir: blocked });
    assert.equal(s.onDisk, false);
    assert.equal(s.inDb, true);
    const res = await staged.read(ajOf(s));
    assert.equal(res.from, 'database');
    assert.deepEqual(res.rows, ROWS);
  });
});

test('stage: with neither copy kept the Submit fails, as a failed file write always did', async () => {
  await scene(null, async (dir) => {
    const blocked = path.join(dir, 'a-file-not-a-folder');
    fs.writeFileSync(blocked, 'x');
    await assert.rejects(() => staged.stage(ROWS, { dir: blocked }));
  });
});

test('drop: both copies go once the container is in the sheet; a second drop is harmless', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    await staged.drop(ajOf(s));
    assert.equal(fs.existsSync(s.path), false);
    assert.equal(db.table.has(s.sha256), false);
    await staged.drop(ajOf(s));
    db.fail = 'down';
    await staged.drop(ajOf(s)); // a database error is a warning, never a throw
    await staged.drop({});
    await staged.drop(null);
  });
});

test('staging the same file twice keeps ONE database row', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const a = await staged.stage(ROWS, { dir });
    const b = await staged.stage(ROWS, { dir });
    assert.equal(a.sha256, b.sha256);
    assert.equal(a.path, b.path);
    assert.equal(db.table.size, 1);
  });
});

/* ── review, 04-Dec: a database that hangs, and a request with no copy there ── */

test('read: a request raised before STG-1 (no mark) keeps the old "gone" answer when the database cannot be asked', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.unlinkSync(s.path);
    db.table.clear(); // it never had a database copy
    db.fail = 'relation "staged_uploads" does not exist';
    const old = { balesStagedPath: s.path, stagedSha256: s.sha256 }; // no stagedInDb
    const res = await staged.read(old);
    assert.deepEqual(res, { ok: false, reason: 'gone' });
    assert.equal(staged.failureMessage(res),
      'Staged container file is gone (bot restarted since submission). Please re-upload the packing list and submit again.');
  });
});

test('read: a request without the mark is still looked up, and a copy that is there is used', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir }); // e.g. a save that answered after Submit stopped waiting
    fs.unlinkSync(s.path);
    const res = await staged.read({ balesStagedPath: s.path, stagedSha256: s.sha256 });
    assert.equal(res.from, 'database');
    assert.deepEqual(res.rows, ROWS);
  });
});

test('read: a file that failed its check keeps that answer when the database cannot be asked for an unmarked request', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.writeFileSync(s.path, JSON.stringify([{ packageNo: '1' }]));
    db.fail = 'down';
    assert.deepEqual(await staged.read({ balesStagedPath: s.path, stagedSha256: s.sha256 }), { ok: false, reason: 'integrity' });
  });
});

test('read: a database that never answers does not hold the Approve: a marked request is told to tap again', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    fs.unlinkSync(s.path);
    const silent = silentDb();
    pool.query = silent.query;
    const res = await staged.read(ajOf(s), { waitMs: 30 });
    assert.equal(silent.calls, 1);
    assert.deepEqual(res, { ok: false, reason: 'unreadable', detail: 'the database did not answer in 1 s' });
    assert.equal(staged.failureMessage(res),
      'Nothing was added: the waiting rows of this container could not be read right now (the database did not answer in 1 s).'
      + ' Tap ✅ Approve again in a minute, from 🛂 Approvals.');
  });
});

test('stage: a database that never answers does not hold the Submit: the upload goes through on the file, unmarked', async () => {
  const silent = silentDb();
  await scene(silent, async (dir) => {
    const s = await staged.stage(ROWS, { dir, waitMs: 30 });
    assert.equal(s.onDisk, true);
    assert.equal(s.inDb, false);
    assert.equal(s.dbOn, true, 'the uploader is told the rows are on the disk only');
    assert.equal(silent.calls, 1, 'the sweep is not tried on a database that did not take the save');
    assert.deepEqual(ajOf(s), { balesStagedPath: s.path, stagedSha256: s.sha256 });
  });
});

test('drop: a database that never answers does not hold the end of an approval', async () => {
  const db = memoryDb();
  await scene(db, async (dir) => {
    const s = await staged.stage(ROWS, { dir });
    pool.query = silentDb().query;
    await staged.drop(ajOf(s), { waitMs: 30 });
    assert.equal(fs.existsSync(s.path), false, 'the file copy went');
  });
});

test('the wait on the database is bounded by default', () => {
  assert.ok(staged.DB_WAIT_MS >= 5000 && staged.DB_WAIT_MS <= 30000);
});
