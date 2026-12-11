'use strict';

require('../../helpers/noNetwork');

/**
 * DRV-1 — the read-only Drive client (repositories/driveReadClient): the
 * folder link forms, paging, a refused folder, the size cap. A fake Drive
 * client throughout (no googleapis client is ever built); made-up ids only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');

const config = require('../../../src/config');
const drive = require('../../../src/repositories/driveReadClient');

const FOLDER = 'FakeFolder0123456789abc';
const FILE = 'FakeFile_0123456789-xyz';

test.afterEach(() => drive._setDriveForTest(null));

test('parseFolderRef: a bare id and the usual link forms', () => {
  const ok = [
    FOLDER,
    `https://drive.google.com/drive/folders/${FOLDER}`,
    `https://drive.google.com/drive/folders/${FOLDER}?usp=sharing`,
    `https://drive.google.com/drive/u/0/folders/${FOLDER}?usp=drive_link`,
    `drive.google.com/drive/folders/${FOLDER}`,
    `https://drive.google.com/open?id=${FOLDER}`,
    `https://drive.google.com/drive/folders?id=${FOLDER}&resourcekey=0-abc`,
    `  <https://drive.google.com/drive/folders/${FOLDER}#x>  `,
  ];
  for (const t of ok) assert.equal(drive.parseFolderRef(t), FOLDER, t);
});

test('parseFolderRef refuses anything else', () => {
  const bad = [
    '', null, 'hello world', 'short', `https://example.com/drive/folders/${FOLDER}`,
    `https://drive.google.com/file/d/${FOLDER}/view`,
    `https://docs.google.com/spreadsheets/d/${FOLDER}/edit`,
    'https://drive.google.com/drive/my-drive',
    `ftp://drive.google.com/drive/folders/${FOLDER}`,
    `https://drive.google.com/drive/folders/bad'quote${FOLDER}`,
    `${FOLDER}' or '1'='1`,
  ];
  for (const t of bad) assert.equal(drive.parseFolderRef(t), null, String(t));
});

test('accountEmail: the client_email of the credentials, or "" — never throws', () => {
  const before = config.sheets.credentials;
  try {
    config.sheets.credentials = { client_email: 'bot-reader@example-project.iam.gserviceaccount.test' };
    assert.equal(drive.accountEmail(), 'bot-reader@example-project.iam.gserviceaccount.test');
    config.sheets.credentials = null;
    assert.equal(drive.accountEmail(), '');
    config.sheets.credentials = 'not an object';
    assert.equal(drive.accountEmail(), '');
  } finally {
    config.sheets.credentials = before;
  }
});

test('no credentials and no fake: not_configured, before any network', async () => {
  const before = config.sheets.credentials;
  try {
    config.sheets.credentials = null;
    await assert.rejects(drive.folderInfo(FOLDER), (e) => e.kind === 'not_configured');
    await assert.rejects(drive.listFolder(FOLDER), (e) => e.kind === 'not_configured');
  } finally {
    config.sheets.credentials = before;
  }
});

function googleError(code, reason) {
  const e = new Error(`HTTP ${code}`);
  e.code = code;
  if (reason) e.errors = [{ reason }];
  return e;
}

test('folderInfo: the name; a file is not_folder; 404 / 403 named; explain words both as "not shared"', async () => {
  const calls = [];
  drive._setDriveForTest({ files: {
    async get(p) {
      calls.push(p);
      if (p.fileId === FOLDER) return { data: { id: FOLDER, name: 'Catalogue photos for the bot', mimeType: drive.FOLDER_MIME } };
      if (p.fileId === FILE) return { data: { id: FILE, name: 'a.jpg', mimeType: 'image/jpeg' } };
      if (p.fileId === 'Missing0123456789') throw googleError(404);
      if (p.fileId === 'Refused0123456789') throw googleError(403, 'insufficientFilePermissions');
      if (p.fileId === 'Limited0123456789') throw googleError(403, 'userRateLimitExceeded');
      throw new Error('socket hang up');
    },
  } });
  assert.deepEqual(await drive.folderInfo(FOLDER), { id: FOLDER, name: 'Catalogue photos for the bot' });
  assert.equal(calls[0].supportsAllDrives, true);
  await assert.rejects(drive.folderInfo(FILE), (e) => e.kind === 'not_folder');
  const notFound = await drive.folderInfo('Missing0123456789').catch((e) => e);
  const refused = await drive.folderInfo('Refused0123456789').catch((e) => e);
  const limited = await drive.folderInfo('Limited0123456789').catch((e) => e);
  const other = await drive.folderInfo('Broken0123456789').catch((e) => e);
  assert.equal(notFound.kind, 'not_found');
  assert.equal(refused.kind, 'no_access');
  assert.equal(limited.kind, 'other', 'a rate limit is not a refusal');
  assert.equal(other.kind, 'other');
  assert.equal(drive.explain(notFound), drive.explain(refused));
  assert.match(drive.explain(notFound), /not shared with the bot's Google account/);
  assert.match(drive.explain(other), /Google did not answer/);
  assert.match(drive.explain({ kind: 'not_configured' }), /no Google account/);
  assert.match(drive.explain({ kind: 'too_large' }), /25 MB/);
  assert.match(drive.explain(notFound.kind ? { kind: 'not_folder' } : null), /file, not a folder/);
  assert.match(drive.explain(undefined), /Google did not answer/);
  await assert.rejects(drive.folderInfo("x' or 1=1"), (e) => e.kind === 'not_found', 'an id that is not an id never reaches Google');
});

test('listFolder: every page, subfolders counted not listed, the query and flags', async () => {
  const seen = [];
  const pages = {
    '': { files: [
      { id: 'F1aaaaaaaaaa', name: '9121-1.jpg', mimeType: 'image/jpeg', size: '2048', modifiedTime: '2026-12-10T00:00:00Z' },
      { id: 'D1aaaaaaaaaa', name: 'old', mimeType: drive.FOLDER_MIME },
    ], nextPageToken: 'p2' },
    p2: { files: [{ id: 'F2aaaaaaaaaa', name: '9121-2.jpg', mimeType: 'image/jpeg' }], nextPageToken: 'p3' },
    p3: { files: [{ id: 'F3aaaaaaaaaa', name: 'list.pdf', mimeType: 'application/pdf', size: '10' }] },
  };
  drive._setDriveForTest({ files: {
    async list(p) { seen.push(p); return { data: pages[p.pageToken || ''] }; },
  } });
  const r = await drive.listFolder(FOLDER);
  assert.deepEqual(r.files.map((f) => f.id), ['F1aaaaaaaaaa', 'F2aaaaaaaaaa', 'F3aaaaaaaaaa']);
  assert.equal(r.files[0].size, 2048);
  assert.equal(r.files[1].size, null);
  assert.equal(r.subfolders, 1);
  assert.equal(r.truncated, false);
  assert.equal(seen.length, 3);
  assert.equal(seen[0].q, `'${FOLDER}' in parents and trashed = false`);
  assert.equal(seen[0].supportsAllDrives, true);
  assert.equal(seen[0].includeItemsFromAllDrives, true);
});

test('listFolder: capped at 1,000 files with truncated; a failed page is an error, never an empty folder', async () => {
  const big = Array.from({ length: 1200 }, (_, i) => ({ id: `F${String(i).padStart(11, '0')}`, name: `${i}.jpg`, mimeType: 'image/jpeg' }));
  drive._setDriveForTest({ files: { async list(p) {
    return p.pageToken ? { data: { files: big.slice(600) } } : { data: { files: big.slice(0, 600), nextPageToken: 'n' } };
  } } });
  const r = await drive.listFolder(FOLDER);
  assert.equal(r.files.length, 1000);
  assert.equal(r.truncated, true);

  drive._setDriveForTest({ files: { async list(p) {
    if (p.pageToken) throw googleError(500);
    return { data: { files: [{ id: 'F1aaaaaaaaaa', name: 'a.jpg', mimeType: 'image/jpeg' }], nextPageToken: 'n' } };
  } } });
  await assert.rejects(drive.listFolder(FOLDER), (e) => e.kind === 'other');

  drive._setDriveForTest({ files: { async list() { throw googleError(404); } } });
  await assert.rejects(drive.listFolder(FOLDER), (e) => e.kind === 'not_found');

  drive._setDriveForTest({ files: { async list() { return { data: {} }; } } });
  await assert.rejects(drive.listFolder(FOLDER), (e) => e.kind === 'other', 'an answer with no list is not an empty folder');
});

test('download: the bytes, as a stream or a buffer', async () => {
  const bytes = Buffer.from('fake-jpeg-bytes');
  let mediaCalls = 0;
  drive._setDriveForTest({ files: { async get(p, opts) {
    if (p.alt === 'media') {
      mediaCalls += 1;
      assert.equal(opts.responseType, 'stream');
      return { data: Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]) };
    }
    return { data: { id: FILE, size: String(bytes.length), mimeType: 'image/jpeg' } };
  } } });
  assert.deepEqual(await drive.download(FILE), bytes);
  assert.equal(mediaCalls, 1);

  drive._setDriveForTest({ files: { async get(p) {
    return p.alt === 'media' ? { data: new Uint8Array(bytes).buffer } : { data: { id: FILE } };
  } } });
  assert.deepEqual(await drive.download(FILE), bytes);
});

test('download: a stated size over the cap is refused BEFORE downloading', async () => {
  let mediaCalls = 0;
  drive._setDriveForTest({ files: { async get(p) {
    if (p.alt === 'media') { mediaCalls += 1; return { data: Buffer.alloc(10) }; }
    return { data: { id: FILE, size: String(drive.DEFAULT_MAX_BYTES + 1) } };
  } } });
  await assert.rejects(drive.download(FILE), (e) => e.kind === 'too_large');
  assert.equal(mediaCalls, 0, 'nothing was downloaded');
  await assert.rejects(drive.download(FILE, { maxBytes: 5 }), (e) => e.kind === 'too_large');
  assert.equal(mediaCalls, 0);
});

test('download: stops when the bytes received pass the cap (size not stated, or understated)', async () => {
  let destroyed = false;
  drive._setDriveForTest({ files: { async get(p) {
    if (p.alt === 'media') {
      const s = new Readable({ read() {} });
      s.destroy = () => { destroyed = true; return s; };
      setImmediate(() => { s.push(Buffer.alloc(6)); s.push(Buffer.alloc(6)); });
      return { data: s };
    }
    return { data: { id: FILE, size: '3' } };
  } } });
  await assert.rejects(drive.download(FILE, { maxBytes: 10 }), (e) => e.kind === 'too_large');
  assert.equal(destroyed, true, 'the stream is stopped');

  drive._setDriveForTest({ files: { async get(p) {
    return p.alt === 'media' ? { data: Buffer.alloc(11) } : { data: { id: FILE } };
  } } });
  await assert.rejects(drive.download(FILE, { maxBytes: 10 }), (e) => e.kind === 'too_large');
});

test('download: a refused file and a broken stream are named errors', async () => {
  drive._setDriveForTest({ files: { async get() { throw googleError(403, 'insufficientFilePermissions'); } } });
  await assert.rejects(drive.download(FILE), (e) => e.kind === 'no_access');
  drive._setDriveForTest({ files: { async get(p) {
    if (p.alt !== 'media') return { data: { id: FILE } };
    const s = new Readable({ read() {} });
    setImmediate(() => s.destroy(new Error('reset')));
    return { data: s };
  } } });
  await assert.rejects(drive.download(FILE), (e) => e.kind === 'other');
});

test('parseFolderRef (review R6): trailing punctuation, a link inside a sentence, a bare word is not an id', () => {
  const link = `https://drive.google.com/drive/folders/${FOLDER}`;
  for (const t of [`${link}.`, `${link}),`, `Folder: ${link}`, `${link} please`, `here it is ${link}!`]) {
    assert.equal(drive.parseFolderRef(t), FOLDER, t);
  }
  for (const t of ['my-folder-name', 'abcdefghij0123456789'.slice(0, 19), 'Stock 1111', 'please use the folder']) {
    assert.equal(drive.parseFolderRef(t), null, t);
  }
  assert.equal(drive.parseFolderRef('abcdefghij0123456789'), 'abcdefghij0123456789', 'twenty characters is an id');
});

test('download (review R3 / D7 / R2): a 403 on the media call is "other"; the file wording; the timeouts', async () => {
  const opts = [];
  drive._setDriveForTest({ files: { async get(p, o) {
    opts.push(o);
    if (p.alt !== 'media') return { data: { id: FILE } };
    const e = new Error('x');
    e.message = { readable: true };
    e.status = 403;
    throw e;
  } } });
  await assert.rejects(drive.download(FILE), (e) => e.kind === 'other' && typeof e.message === 'string' && !/object Object/.test(e.message));
  assert.ok(opts.every((o) => o && o.timeout === 60000), JSON.stringify(opts));
  assert.match(drive.explain({ kind: 'not_found' }, { file: true }), /This picture is no longer in the folder, or the bot cannot open it\./);
  assert.match(drive.explain({ kind: 'no_access' }, { file: true }), /This picture is no longer in the folder/);
  assert.match(drive.explain({ kind: 'other' }, { file: true }), /Google did not answer/);
});

test('download (last check P1): a body that stops sending is ended — idle and overall timers, the stream destroyed', async () => {
  // A body that sends a few bytes and then nothing.
  let destroyed = 0;
  drive._setDriveForTest({ files: { async get(p) {
    if (p.alt !== 'media') return { data: { id: FILE } };
    const s = new Readable({ read() {} });
    const realDestroy = s.destroy.bind(s);
    s.destroy = (...a) => { destroyed += 1; return realDestroy(...a); };
    setImmediate(() => s.push(Buffer.alloc(4)));
    return { data: s };
  } } });
  await assert.rejects(drive.download(FILE, { idleMs: 30, totalMs: 5000 }),
    (e) => e.kind === 'other' && /Google stopped sending the picture/.test(e.message));
  assert.equal(destroyed, 1, 'the stalled stream is destroyed');

  // A body that keeps dribbling (never idle) but never ends.
  let timer = null;
  drive._setDriveForTest({ files: { async get(p) {
    if (p.alt !== 'media') return { data: { id: FILE } };
    const s = new Readable({ read() {} });
    const realDestroy = s.destroy.bind(s);
    s.destroy = (...a) => { destroyed += 1; clearInterval(timer); return realDestroy(...a); };
    timer = setInterval(() => s.push(Buffer.alloc(1)), 5);
    return { data: s };
  } } });
  await assert.rejects(drive.download(FILE, { idleMs: 1000, totalMs: 60 }),
    (e) => e.kind === 'other' && /Google stopped sending the picture/.test(e.message));
  clearInterval(timer);
  assert.equal(destroyed, 2);
  assert.match(drive.explain({ kind: 'other' }, { file: true }), /Google did not answer/);

  // A body that ends in time is not affected by the timers.
  drive._setDriveForTest({ files: { async get(p) {
    return p.alt === 'media' ? { data: Readable.from([Buffer.from('abc')]) } : { data: { id: FILE } };
  } } });
  assert.deepEqual(await drive.download(FILE, { idleMs: 50, totalMs: 100 }), Buffer.from('abc'));
  assert.equal(drive.BODY_IDLE_MS, 60 * 1000);
  assert.equal(drive.BODY_TOTAL_MS, 180 * 1000);
});
