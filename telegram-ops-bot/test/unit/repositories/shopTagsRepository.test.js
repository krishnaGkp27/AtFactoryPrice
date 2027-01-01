'use strict';

/**
 * TAG-1 — `src/repositories/shopTagsRepository.js`, without a database.
 *
 *   1. The contract (`test/contracts/shopTagsContract.js`) on the in-memory twin. The SAME
 *      cases run on a real PostgreSQL in `scripts/shop-tags-sql-check.js`.
 *   2. What only the twin can show: the very moment a window ends (its clock can stand
 *      still), its seams, a bot with no store at all.
 *   3. The table's own rules, which the twin writes a second time, each by its name.
 *   4. The Postgres path on a pool that records everything: one transaction a call, the
 *      server's limits in it, and what the caller is told when the database fails at each
 *      step — and that the client is never handed back in a state nobody knows.
 */

delete process.env.DATABASE_URL; // nothing in this file may reach a database

const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');

const pool = require('../../../src/db/postgresPool');
const { MIGRATIONS } = require('../../../src/db/migrations')._internals;
const repo = require('../../../src/repositories/shopTagsRepository');
const { cases, untouched, calls, rawRows, rawMoves, rawRow, kit, noPosition, world } = require('../../contracts/shopTagsContract');

const twin = repo._internals;
const { ABDUL, KRISHNA, MUSA, OPTIONS, POSITION, LAT, LNG, DIGITS } = world;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

const real = { isEnabled: pool.isEnabled, getPool: pool.getPool };
test.beforeEach(() => {
  Object.assign(pool, real);
  twin.useMemory(true);
  twin.reset();
  twin.setNow(null);
  twin.limits(null);
});

/* ── 1. the contract, on the twin ──────────────────────────────────── */

const h = {
  assert,
  reset: async () => twin.reset(),
  age: async (id, field, ms) => assert.equal(twin.age(id, field, ms), true, `${field} of tag ${id} is moved back`),
  events: async () => twin.events(),
  sleep,
};
const k = kit(repo, h);

for (const c of cases) test(`contract · ${c.name}`, () => c.run(repo, h));

test('contract · the cases called every function of the API', () => {
  assert.deepEqual(untouched(repo), []);
});

test('contract · its list of calls names every function of the API', () => {
  const api = Object.keys(repo).filter((n) => typeof repo[n] === 'function' && !['available', 'ShopTagError'].includes(n));
  assert.deepEqual(Object.keys(calls).sort(), api.sort());
});

/* ── 2. the twin: windows to the millisecond, seams, no store ──────── */

/** The twin's clock stands still; `at(ms)` puts it that many ms after it was made. */
function still() {
  const t0 = Date.UTC(2027, 0, 4, 9);
  let ms = 0;
  twin.setNow(() => new Date(t0 + ms));
  return { at(x) { ms = x; }, iso: (x = 0) => new Date(t0 + x).toISOString(), date: (x = 0) => new Date(t0 + x) };
}
const ids = (rows) => rows.map((r) => r.id);

test('twin · a wait ends at its last moment: not a millisecond before, not one after', async () => {
  const now = still();
  const armed = await k.saved(ABDUL, { at: now.date() });
  await repo.armPosition(armed, ABDUL);
  await k.saved(KRISHNA, { at: now.date() });
  const { id: open } = await repo.openWait(MUSA);
  const wait = (by) => repo.positionWait(by);
  for (const [limit, what, read] of [
    [30 * MINUTE, 'a saved tag', async () => (await wait(ABDUL)).armedId === armed],
    [12 * HOUR, 'used today', async () => (await wait(KRISHNA)).openedToday],
    [12 * HOUR, 'used today, as a position that nothing takes is told', async () => (await k.take(KRISHNA)).openedToday],
    [24 * HOUR, 'the tile', async () => (await wait(MUSA)).open],
  ]) {
    now.at(limit - 1);
    assert.equal(await read(), true, `${what}: a millisecond before`);
    now.at(limit);
    assert.equal(await read(), false, `${what}: at the end`);
  }
  assert.equal((await wait(ABDUL)).openedToday, true, 'a tag that still waits for a new position has no such end');
  // …and a position that comes at that moment is not taken: the same edge in both functions.
  assert.equal((await k.take(MUSA)).outcome, 'none');
  now.at(24 * HOUR - 1);
  assert.deepEqual([(await k.take(MUSA)).outcome, (await repo.get(open)).status], ['saved', 'saved']);
  now.at(30 * MINUTE);
  assert.deepEqual(await k.take(ABDUL), { outcome: 'none', openedToday: true });
  now.at(30 * MINUTE - 1);
  assert.equal((await k.take(ABDUL)).outcome, 'replaced');
});

test('twin · a grace, a reminder, the sweep and the snapshot turn a millisecond after their time', async () => {
  const now = still();
  const at = now.date();
  const sent = await k.waiting(ABDUL, { at });
  const own = await k.own(KRISHNA, { at });
  const rejected = await k.rejected(ABDUL, { at });
  const removed = await k.removed(ABDUL, { at });
  const draft = await k.ready(ABDUL, { at });
  const told = await k.waiting(ABDUL, { at });
  await repo.claimAdminsTold([told]);
  await repo.addAdminCard(removed, { a: KRISHNA, m: 21, k: 'm' });
  await repo.openWait(ABDUL);
  await repo.remind(sent, ABDUL);
  const owed = async () => { const r = await repo.owed(); return [ids(r.waiting), ids(r.own), ids(r.decided), ids(r.cardsLeft), ids(r.removed)]; };
  now.at(120 * SECOND);
  assert.deepEqual(await owed(), [[], [], [], [], []]);
  now.at(120 * SECOND + 1);
  assert.deepEqual(await owed(), [[sent], [own], [rejected, removed], [removed], [removed]]);
  now.at(10 * MINUTE);
  assert.deepEqual(ids((await repo.owed()).waiting), [sent]);
  now.at(10 * MINUTE + 1);
  assert.deepEqual(ids((await repo.owed()).waiting), [sent, told], 'told, and nothing of it on record');

  now.at(20 * HOUR);
  assert.equal(await repo.remind(sent, ABDUL), false);
  now.at(20 * HOUR + 1);
  assert.equal(await repo.remind(sent, ABDUL), true);

  now.at(24 * HOUR);
  assert.deepEqual(await repo.sweep(), { deleted: [], opened: 0 });
  now.at(24 * HOUR + 1);
  assert.deepEqual(await repo.sweep(), { deleted: [], opened: 1 });
  now.at(14 * DAY);
  assert.deepEqual(ids((await repo.sweep()).deleted), []);
  now.at(14 * DAY + 1);
  assert.deepEqual(ids((await repo.sweep()).deleted), [draft]);

  now.at(30 * DAY - 1);
  assert.deepEqual(ids(await repo.snapshotRows()), [sent, own, rejected, removed, told]);
  now.at(30 * DAY);
  assert.deepEqual(ids(await repo.snapshotRows()), [sent, own, told]);
});

test('twin · setNow: every time the store writes is the clock\'s; without it no millisecond is given twice', async () => {
  const now = still();
  const id = await k.ready(ABDUL, { at: now.date() });
  now.at(5000);
  await repo.send(id, ABDUL, OPTIONS);
  now.at(6000);
  await repo.reject(id, KRISHNA, 'Not a shop');
  const t = await repo.get(id);
  assert.deepEqual([t.at, t.sentAt, t.decidedAt], [now.iso(), now.iso(5000), now.iso(6000)]);
  assert.deepEqual(twin.events().map((e) => e.at), [now.iso(), now.iso(5000), now.iso(6000)]);
  twin.setNow(() => 'no time at all'); // a clock that gives nonsense is the real one
  assert.ok(Math.abs(new Date((await repo.get((await repo.openWait(MUSA)).id)).at) - Date.now()) < MINUTE);
  twin.setNow(null);
  const sent = [];
  for (let i = 0; i < 5; i += 1) sent.push((await repo.get(await k.waiting())).sentAt);
  assert.deepEqual([...new Set(sent)].sort(), sent, 'five tags sent in a row keep their order');
});

test('twin · age, timeField: one time field goes back; anything else is a mistake of the test', async () => {
  const now = still();
  const id = await k.waiting(ABDUL, { at: now.date() });
  assert.equal(twin.age(id, 'sent_at', 90 * MINUTE), true);
  assert.equal(twin.age(String(id), 'at', 1500), true, 'by the view\'s name too');
  const t = await repo.get(id);
  assert.deepEqual([t.sentAt, t.at], [now.iso(-90 * MINUTE), now.iso(-1500)]);
  assert.equal(twin.age(id, 'decided_at', 1), false, 'an empty field');
  assert.equal(twin.age(99, 'sent_at', 1), false, 'no such tag');
  assert.deepEqual(['sentAt', 'at', 'awaitingPosition', 'adminsToldAt', ...twin.TIME_FIELDS].map(twin.timeField),
    ['sent_at', 'tagged_at', 'await_position_at', 'admins_told_at', ...twin.TIME_FIELDS]);
  for (const f of ['lat', 'rev', 'status', 'sent_at; DROP', '', undefined]) assert.throws(() => twin.age(id, f, 1), /not a time field/);
});

test('twin · rows, events: copies, positions in the rows and never in the trail', async () => {
  const id = await k.waiting();
  const [row] = twin.rows();
  assert.deepEqual([row.id, row.lat, row.lng, row.status], [id, LAT, LNG, 'waiting']);
  const [ev] = twin.events();
  assert.deepEqual(Object.keys(ev).sort(), ['actor', 'at', 'detail', 'event', 'id', 'tagId', 'tag_id']);
  row.status = 'approved'; row.hint.push('x'); ev.event = 'sent'; ev.detail.x = 1;
  twin.rows().length = 0; twin.events().length = 0;
  assert.deepEqual([(await repo.get(id)).status, (await repo.get(id)).hint, twin.events().map((e) => [e.event, e.detail])],
    ['waiting', [], [['saved', {}], ['sent', {}]]]);
  noPosition(assert, 'the trail', twin.events());
});

test('twin · an answer is a copy: whatever a caller does to it, the store does not change', async () => {
  const vandalise = (v) => {
    if (!v || typeof v !== 'object') return;
    for (const key of Object.keys(v)) { vandalise(v[key]); v[key] = 'vandal'; }
    if (Array.isArray(v)) v.push('vandal');
  };
  for (const s of world.STATUSES) await k.inStatus(s);
  await k.own(ABDUL);
  for (const id of ids(twin.rows())) { await repo.setUi(id, { card: { n: 1 } }); await repo.addAdminCard(id, { a: KRISHNA, m: 21, k: 'n' }); }
  for (const [name, [, args]] of Object.entries(calls)) {
    const given = structuredClone(args);
    const answer = await repo[name](...given);
    const after = [twin.rows(), twin.events()];
    vandalise(answer);
    vandalise(given);
    assert.deepEqual([twin.rows(), twin.events()], after, name);
  }
});

test('twin · reset: both lists empty, the first id is 1 again, no failure waits', async () => {
  await k.waiting();
  twin.failNext('not_saved');
  twin.reset();
  assert.deepEqual([twin.rows(), twin.events()], [[], []]);
  assert.deepEqual(await repo.openWait(ABDUL), { id: 1, s1: [] });
  await k.take(ABDUL);
  assert.deepEqual(ids(twin.events()), [1], 'and so is the first trail row');
});

/** What a call was refused with, in one line; null when it answered. */
async function why(call) {
  try { await call(); return null; } catch (e) {
    assert.ok(e instanceof repo.ShopTagError, `${e.name}: ${e.message}`);
    clean(e);
    return [e.kind, e.code, e.constraint, e.down ? 'down' : ''].filter(Boolean).join(' ');
  }
}
/** An error of the repository carries its four facts, and nothing of a position or of the original. */
function clean(e) {
  assert.deepEqual(Object.keys(e).sort(), ['code', 'constraint', 'down', 'kind']);
  assert.deepEqual(Object.getOwnPropertyNames(e).sort(), ['code', 'constraint', 'down', 'kind', 'message', 'stack']);
  assert.equal(e.name, 'ShopTagError');
  assert.equal(e.message, `shop tags: ${[e.kind, e.code, e.constraint].filter(Boolean).join(' ')}`);
  const said = [e.message, e.stack, String(e), JSON.stringify(e), util.inspect(e, { showHidden: true, depth: 9 }), util.inspect({ err: e }, { depth: 9 })].join('\n');
  for (const d of [...DIGITS, 'Failing row', 'original']) assert.ok(!said.includes(d), 'nothing of the original error');
}

test('twin · failNext: the next call fails as asked, and nothing is written', async () => {
  const id = await k.ready();
  const before = twin.rows();
  twin.failNext('not_saved');
  assert.equal(await why(() => repo.send(id, ABDUL, OPTIONS)), 'not_saved');
  assert.deepEqual([twin.rows(), twin.events().length], [before, 1]);
  assert.equal(await repo.send(id, ABDUL, OPTIONS), true, 'once');
  twin.failNext('read_failed', { code: '57014', constraint: 'x_ck', down: true });
  assert.equal(await why(() => repo.get(id)), 'read_failed 57014 x_ck down');
});

test('twin · failNext, landed: the call fails although it was written, as an answer that was lost', async () => {
  const id = await k.ready();
  twin.failNext('unknown', { landed: true });
  assert.equal(await why(() => repo.send(id, ABDUL, OPTIONS)), 'unknown');
  assert.equal((await repo.get(id)).status, 'waiting');
  assert.deepEqual(twin.events().map((e) => e.event), ['saved', 'sent']);
  // …and a position whose answer was lost: the same message again says what happened.
  await repo.openWait(ABDUL);
  const messageId = k.msg();
  twin.failNext('unknown', { landed: true });
  assert.equal(await why(() => k.take(ABDUL, { messageId })), 'unknown');
  assert.equal((await k.take(ABDUL, { messageId })).outcome, 'duplicate');
});

test('twin · failNext, op: it waits for that function; a refused value does not use it up', async () => {
  const id = await k.ready();
  twin.failNext('read_failed', { op: 'near' });
  assert.equal((await repo.get(id)).id, id);
  assert.equal(await why(() => repo.near(id, -1)), 'bad_input withinM');
  assert.equal(await why(() => repo.near(id, 50)), 'read_failed');
  assert.deepEqual(await repo.near(id, 50), []);
});

test('twin · limits: a patch changes what it names, null puts the defaults back', () => {
  assert.deepEqual(twin.limits(), { statementMs: 4000, lockMs: 2000, capMs: 9000 });
  assert.deepEqual(twin.limits({ lockMs: 150.4, capMs: 0, statementMs: 'x', other: 1 }), { statementMs: 4000, lockMs: 150, capMs: 9000 });
  twin.limits().lockMs = 1;
  assert.deepEqual(twin.limits(), { statementMs: 4000, lockMs: 150, capMs: 9000 });
  assert.deepEqual(twin.limits(null), twin.DEFAULT_LIMITS);
});

test('asId: the digits of a whole positive number, however it is given', () => {
  for (const [x, want] of [['777', '777'], [777, '777'], [' 777\n', '777'], [777n, '777'], ['9223372036854775807', '9223372036854775807'], [Number.MAX_SAFE_INTEGER, '9007199254740991']]) {
    assert.equal(twin.asId(x), want);
  }
  for (const x of ['', ' ', '0', '-7', '+7', '7.0', '7e3', '0x7', '7 7', '٧', '9223372036854775808', '99999999999999999999', 2 ** 53, 7.5, NaN, Infinity, -7, 0, true, null, undefined, {}, ['7']]) {
    assert.throws(() => twin.asId(x, 'by'), (e) => e instanceof repo.ShopTagError && e.message === 'shop tags: bad_input by', `${typeof x} ${String(x)}`);
  }
});

test('no store: the bot says it has none, and no position is kept', async () => {
  const id = await k.waiting();
  twin.useMemory(true);
  assert.equal((await repo.get(id)).id, id, 'switched on twice, the twin keeps what it has');
  twin.useMemory(false);
  assert.equal(repo.available(), false);
  for (const [name, [, args]] of Object.entries(calls)) {
    assert.equal(await why(() => repo[name](...args)), 'unavailable', name);
    assert.equal(await why(() => repo[name]()), 'unavailable', `${name}: also before its arguments are looked at`);
  }
  twin.useMemory(true);
  assert.equal(repo.available(), true);
  assert.deepEqual([await repo.get(id), twin.rows(), twin.events()], [null, [], []], 'switched off, the twin is empty');
});

/* ── 3. the table's own rules, by name ─────────────────────────────── */

const refusal = (fn) => { try { fn(); return ''; } catch (e) { clean(e); assert.equal(e.kind, 'not_saved'); return [e.code, e.constraint].filter(Boolean).join(' '); } };

test('checkRow: the rows the table takes, and the rows it refuses, each by its rule', () => {
  for (const { name, row, code, constraint } of rawRows) {
    assert.equal(refusal(() => twin.checkRow(row)), [code, constraint].filter(Boolean).join(' '), name);
  }
});

test('guardMove: the changes the trigger lets through, and the ones it refuses, each by its rule', () => {
  for (const { name, old, next, constraint } of rawMoves) {
    assert.equal(refusal(() => twin.guardMove(old, next)), constraint && `23514 ${constraint}`, name);
    if (next && !constraint) assert.equal(refusal(() => twin.checkRow(next)), '', `${name}: and the row itself is one the table takes`);
  }
});

test('the lists above meet every rule the migration writes: a new one needs a row or a change of its own', () => {
  const { sql } = MIGRATIONS.find((m) => m.id === '009_shop_tags');
  const table = sql.match(/CREATE TABLE IF NOT EXISTS shop_tags \(([\s\S]*?)\n\);/)[1];
  const columns = [...table.matchAll(/^ {2}([a-z_]+) +[A-Z].*?(?=\n {2}[a-zC-]|$(?![\s\S]))/gms)].map((m) => ({ name: m[1], text: m[0] }));
  const named = [...sql.matchAll(/CONSTRAINT (?:= ')?(shop_tags_[a-z_]+)/g)].map((m) => m[1]);
  const unnamed = columns.filter((c) => /\bCHECK \(/.test(c.text)).map((c) => `shop_tags_${c.name}_check`);
  const met = [...rawRows, ...rawMoves].map((x) => x.constraint).filter(Boolean);
  assert.deepEqual([...new Set(met)].sort(), [...new Set([...named, ...unnamed])].sort());

  const required = columns.filter((c) => /\bNOT NULL\b/.test(c.text) && c.name !== 'id').map((c) => c.name);
  const empty = rawRows.filter((r) => r.code === '23502').map((r) => required.find((col) => r.row[col] === null));
  assert.deepEqual(empty.sort(), required.sort());
  assert.deepEqual(columns.map((c) => c.name), Object.keys(rawRow('open')), 'and a raw row has every column');
});

test('checkEvent: a trail row says what happened, and never where', () => {
  const ev = { tag_id: 1, at: '2027-01-04T09:00:00.000Z', event: 'named', actor: '', detail: { customer_id: 'c1', was: null } };
  assert.equal(refusal(() => twin.checkEvent(ev)), '');
  for (const event of twin.EVENTS) assert.equal(refusal(() => twin.checkEvent({ ...ev, event })), '', event);
  for (const event of ['moved', 'Saved', '']) assert.equal(refusal(() => twin.checkEvent({ ...ev, event })), '23514 shop_tag_events_event_check', event);
  for (const key of ['lat', 'lng', 'latitude', 'longitude', 'location', 'accuracy_m']) {
    assert.equal(refusal(() => twin.checkEvent({ ...ev, detail: { a: 1, [key]: 1 } })), '23514 shop_tag_events_detail_check', key);
    assert.equal(refusal(() => twin.checkEvent({ ...ev, detail: ['a', key] })), '23514 shop_tag_events_detail_check', `${key} in a list`);
  }
  for (const col of Object.keys(ev)) assert.equal(refusal(() => twin.checkEvent({ ...ev, [col]: null })), '23502', `no ${col}`);
});

/* ── 4. the Postgres path, on a pool that records everything ───────── */

const never = () => new Promise(() => {});
/** An error as the server sends it: the refused row, position and all, is in it. */
const refuses = (code, constraint, severity = 'ERROR') => () => {
  throw Object.assign(new Error(`original: bad value ${LAT}`), {
    severity, code, constraint, detail: `Failing row contains (1, saved, 0, ${LAT}, ${LNG}, 17.5)`, where: `row ${LNG}`, hint: String(LAT),
    internalQuery: `SELECT ${LAT}`, table: 'shop_tags', schema: 'public', cause: new Error(`original ${LNG}`),
  });
};
/** A connection that broke: an error of Node's or of the driver, never a server's answer. */
const breaks = () => { throw Object.assign(new Error(`original: connection lost near ${LAT}`), { code: 'ECONNRESET', errno: -104, syscall: 'read' }); };
const terminated = () => { throw new Error('original: Connection terminated unexpectedly'); };
/** Node's own code for a pipe that broke has the form of an SQLSTATE, and is none. */
const pipe = () => { throw Object.assign(new Error(`original: write EPIPE ${LAT}`), { code: 'EPIPE' }); };
const rows = (...list) => () => ({ rows: list });

const STEPS = [['BEGIN', /^BEGIN\b/], ['limits', /^SELECT set_config\(/], ['SAVEPOINT', /^SAVEPOINT /], ['ROLLBACK TO', /^ROLLBACK TO /],
  ['ROLLBACK', /^ROLLBACK$/], ['COMMIT', /^COMMIT$/], ['data', /./]];

/**
 * Put a pool in the place of the database. `does` says what it answers at each step:
 * `connect`, `BEGIN`, `limits`, `data` (every statement of ours), `SAVEPOINT`, `ROLLBACK TO`,
 * `COMMIT`, `ROLLBACK`; one function, or a list with one per time. What is not said goes well.
 * `log` = every step on every client, in order; `sql` = our own statements.
 */
function database(does = {}) {
  const db = { log: [], sql: [], clients: [] };
  const times = {};
  const act = (step, client, text) => {
    const plan = does[step];
    times[step] = (times[step] || 0) + 1;
    const fn = Array.isArray(plan) ? plan[times[step] - 1] : plan;
    return fn ? fn(client, text) : { rows: [], command: step };
  };
  const connect = async () => {
    await act('connect');
    const client = new EventEmitter();
    const n = db.clients.push(client);
    client.query = async (text, params) => {
      const [step] = STEPS.find(([, form]) => form.test(text));
      db.log.push(`${n} ${step}`);
      db.sql.push({ step, text, params });
      return act(step, client, text);
    };
    client.release = (destroy) => { db.log.push(`${n} ${destroy ? 'destroyed' : 'returned'}`); };
    return client;
  };
  pool.isEnabled = () => true;
  pool.getPool = () => ({ connect });
  db.data = () => db.sql.filter((s) => s.step === 'data');
  return db;
}
const GOOD = ['1 BEGIN', '1 limits', '1 data', '1 COMMIT', '1 returned'];

/** A raw row as the driver hands it over: BIGINT as text, a time as a Date. */
function asPg(row) {
  const out = { ...row };
  for (const col of ['id', 'tg_message_id', 'tagged_by', 'named_by', 'decided_by', 'removed_by']) out[col] = row[col] === null ? null : String(row[col]);
  for (const col of twin.TIME_FIELDS) out[col] = row[col] === null ? null : new Date(row[col]);
  return out;
}

test('postgres · every call is ONE transaction under the server\'s own limits, and the client goes back clean', async () => {
  for (const [name, [kind, args, statements]] of Object.entries(calls)) {
    const db = database({ data: rows({ id: '1', tag_id: '1', n: '1', status: 'saved' }) });
    await repo[name](...args);
    const data = db.data();
    assert.deepEqual(db.log, ['1 BEGIN', '1 limits', ...data.map(() => '1 data'), '1 COMMIT', '1 returned'], name);
    assert.equal(db.sql[0].text, kind === 'read' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY' : 'BEGIN', name);
    assert.equal(db.sql[1].text, "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)", 'local to the transaction');
    assert.deepEqual(db.sql[1].params, ['4000', '2000']);
    if (statements !== null) assert.equal(data.length, statements, `${name}: its statements`);
    if (kind === 'read') for (const { text } of data) assert.doesNotMatch(text, /\b(INSERT|UPDATE|DELETE)\b/, name);
    if (kind === 'move') assert.match(data[0].text, /\b(UPDATE|DELETE FROM) shop_tags\b[\s\S]+\bINSERT INTO shop_tag_events\b/, `${name}: the move and its trail row are one statement`);
    assert.equal(db.clients[0].listenerCount('error'), 0, 'no listener is left on it');
  }
});

test('postgres · every call has its cap, and the cap\'s clock stops with the call', async () => {
  const clocks = { set: 0, running: new Set() };
  const { setTimeout: set, clearTimeout: clear } = global;
  global.setTimeout = (fn, ms, ...rest) => {
    const t = set(fn, ms, ...rest);
    if (ms === twin.DEFAULT_LIMITS.capMs) { clocks.set += 1; clocks.running.add(t); }
    return t;
  };
  global.clearTimeout = (t) => { clocks.running.delete(t); clear(t); };
  try {
    for (const [name, [, args]] of Object.entries(calls)) {
      const { set: before } = clocks;
      database({ data: rows({ id: '1', tag_id: '1', n: '1', status: 'saved' }) });
      await repo[name](...args);
      database({ data: refuses('23514', 'shop_tags_sent_ck') });
      assert.equal(await why(() => repo[name](...args)), `${calls[name][0] === 'read' ? 'read_failed' : 'not_saved'} 23514 shop_tags_sent_ck`, name);
      assert.deepEqual([clocks.set - before, clocks.running.size], [2, 0], name);
    }
  } finally { Object.assign(global, { setTimeout: set, clearTimeout: clear }); }
});

test('postgres · a value is bound, never written into the statement', async () => {
  const texts = async (list) => {
    const db = database({ data: (_client, text) => ({ rows: /^SELECT EXISTS/.test(text) ? [{ yes: false }] : [] }) });
    for (const call of list) await call();
    return db.data();
  };
  const one = await texts([() => repo.takePosition(POSITION), () => repo.setShop(1, ABDUL, { shopName: 'Green gate', shopKind: 'new' }),
    () => repo.placesList({ customerId: 'c1', category: 'Chinos', by: ABDUL, limit: 3, offset: 4 }), () => repo.reject(1, KRISHNA, 'Not a shop')]);
  const two = await texts([() => repo.takePosition({ ...POSITION, by: MUSA, lat: -1.5, lng: 2.5, accuracy: null, messageId: 7 }), () => repo.setShop(2, MUSA, { shopName: '\'; --', shopKind: 'later' }),
    () => repo.placesList(), () => repo.reject(2, ABDUL, 'x')]);
  assert.deepEqual(one.map((s) => s.text), two.map((s) => s.text), 'other values, the same text');
  const text = one.map((s) => s.text).join('\n');
  for (const v of [...DIGITS, '4242', 'Green gate', 'Chinos', 'Not a shop', '901']) assert.ok(!text.includes(v), v);
  const take = one.find((s) => /SET lat = \$3/.test(s.text));
  assert.deepEqual(take.params, [ABDUL, 901, LAT, LNG, 17.5, POSITION.at, 1800]);
});

test('postgres · a stored row becomes the tag view: numbers, ISO times, and no position', async () => {
  for (const status of world.STATUSES) {
    const row = rawRow(status, { ui: { card: 1 }, admin_cards: [{ a: KRISHNA, m: 21, k: 'n' }] });
    database({ data: rows(asPg(row)) });
    const view = await repo.get(1);
    noPosition(assert, status, view);
    assert.deepEqual([view.id, view.by, view.at, view.sentAt, view.decidedBy, view.accuracy], [1, ABDUL, row.tagged_at, row.sent_at, row.decided_by, row.accuracy_m]);
    assert.deepEqual([view.ui, view.adminCards, view.options], [{ card: 1 }, [{ a: KRISHNA, m: 21, k: 'n' }], row.category_options]);
  }
});

test('postgres · with a database the twin is never asked, whatever a test left switched on', async () => {
  const db = database({ data: rows({ id: '5' }) });
  assert.deepEqual([repo.available(), await repo.openWait(ABDUL), twin.rows(), db.log.length], [true, { id: 5, s1: [] }, [], 7]);
});

test('postgres · a look at the tile makes a row only when there is none: every row it makes takes a number', async () => {
  const there = database({ data: [rows({ id: '5', status: 'open', ui: { s1: [31, 32] } }), rows(), rows({ id: '5' })] });
  assert.deepEqual(await repo.openWait(ABDUL), { id: 5, s1: [31, 32] });
  assert.ok(!there.data().some((s) => /\bINSERT\b/.test(s.text)));
  const none = database({ data: [rows(), rows(), rows(), rows({ id: '6' })] });
  assert.deepEqual(await repo.openWait(ABDUL), { id: 6, s1: [] });
  assert.match(none.data()[3].text, /^INSERT INTO shop_tags \(status, tagged_by\)[\s\S]+ON CONFLICT \(tagged_by\) WHERE status = 'open'/, 'and two at one moment make one');
});

test('postgres · a pool that is not there, or breaks by itself, is an error of the repository too', async () => {
  pool.isEnabled = () => true;
  pool.getPool = () => null;
  assert.deepEqual([await why(() => repo.get(1)), await why(() => repo.send(1, ABDUL, OPTIONS))], ['unavailable', 'unavailable']);
  pool.getPool = () => { throw new Error(`original: no pool near ${LAT}`); };
  assert.deepEqual([await why(() => repo.get(1)), await why(() => repo.send(1, ABDUL, OPTIONS))], ['read_failed down', 'unknown down']);
});

/**
 * What the database does, what a write is told, what a read is told, and what became of the
 * clients of the WRITE. `not_saved` is said only when it is certain; else it is `unknown`.
 */
const FAILURES = [
  ['it cannot be reached', { connect: breaks }, 'not_saved down', 'read_failed down', []],
  ['it has no connection left', { connect: refuses('53300', undefined, 'FATAL') }, 'not_saved 53300 down', 'read_failed 53300 down', []],
  ['BEGIN is lost, and lost again', { BEGIN: breaks }, 'not_saved down', 'read_failed down', ['1 BEGIN', '1 destroyed', '2 BEGIN', '2 destroyed']],
  ['BEGIN is refused', { BEGIN: refuses('0A000') }, 'not_saved 0A000 down', 'read_failed 0A000 down', ['1 BEGIN', '1 destroyed']],
  ['the limits are lost, and lost again', { limits: terminated }, 'not_saved down', 'read_failed down',
    ['1 BEGIN', '1 limits', '1 destroyed', '2 BEGIN', '2 limits', '2 destroyed']],
  ['a rule refuses the row', { data: refuses('23514', 'shop_tags_position_ck') }, 'not_saved 23514 shop_tags_position_ck', 'read_failed 23514 shop_tags_position_ck',
    ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['the server\'s time limit ends it', { data: refuses('57014') }, 'not_saved 57014', 'read_failed 57014', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['the lock limit ends it', { data: refuses('55P03') }, 'not_saved 55P03', 'read_failed 55P03', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['a deadlock ends it, and the second try too', { data: refuses('40P01') }, 'not_saved 40P01', 'read_failed 40P01',
    ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned', '2 BEGIN', '2 limits', '2 data', '2 ROLLBACK', '2 returned']],
  ['its disk is full', { data: refuses('53100') }, 'not_saved 53100', 'read_failed 53100', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['a value is no number', { data: refuses('22P02') }, 'not_saved 22P02', 'read_failed 22P02', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['the table is not there yet', { data: refuses('42P01') }, 'not_ready 42P01', 'not_ready 42P01', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['a column is not there yet', { data: refuses('42703') }, 'not_ready 42703', 'not_ready 42703', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['a function is not there yet', { data: refuses('42883') }, 'not_ready 42883', 'not_ready 42883', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['it refuses, and the ROLLBACK is lost', { data: refuses('23514', 'shop_tags_sent_ck'), ROLLBACK: breaks }, 'not_saved 23514 shop_tags_sent_ck', 'read_failed 23514 shop_tags_sent_ck',
    ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 destroyed']],
  ['it is shut down during the statement', { data: refuses('57P01', undefined, 'FATAL') }, 'not_saved 57P01 down', 'read_failed 57P01 down',
    ['1 BEGIN', '1 limits', '1 data', '1 destroyed']],
  ...['57P01', '57P02', '57P03', '57P04', '57P05', '25P03', '08006'].map((code) => [`it ends the session with ${code} and calls that an error`, { data: refuses(code) },
    `not_saved ${code} down`, `read_failed ${code} down`, ['1 BEGIN', '1 limits', '1 data', '1 destroyed']]),
  ['it breaks down altogether', { data: refuses('XX000', undefined, 'PANIC') }, 'not_saved XX000 down', 'read_failed XX000 down', ['1 BEGIN', '1 limits', '1 data', '1 destroyed']],
  ['the connection breaks during the statement', { data: breaks, ROLLBACK: breaks }, 'unknown down', 'read_failed down',
    ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 destroyed']],
  ['the pipe breaks during the statement', { data: pipe, ROLLBACK: pipe }, 'unknown down', 'read_failed down',
    ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 destroyed']],
  ['the statement never left, and the connection lives', { data: terminated }, 'not_saved', 'read_failed', ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned']],
  ['the COMMIT is refused', { COMMIT: refuses('40001') }, 'not_saved 40001', null, ['1 BEGIN', '1 limits', '1 data', '1 COMMIT', '1 ROLLBACK', '1 returned']],
  ['the COMMIT is answered with a rollback', { COMMIT: () => ({ command: 'ROLLBACK' }) }, 'not_saved', null, GOOD],
  ['the answer to the COMMIT is lost', { COMMIT: breaks }, 'unknown down', null, ['1 BEGIN', '1 limits', '1 data', '1 COMMIT', '1 destroyed']],
  ['it is shut down on the COMMIT', { COMMIT: refuses('57P01', undefined, 'FATAL') }, 'unknown 57P01 down', null, ['1 BEGIN', '1 limits', '1 data', '1 COMMIT', '1 destroyed']],
];
for (const [what, does, write, read, log] of FAILURES) {
  test(`postgres · ${what}: a write is told "${write}", a read ${read ? `"${read}"` : 'has its answer'}`, async () => {
    const moved = { rows: [{ tag_id: '1' }] };
    const db = database({ data: () => moved, ...does });
    assert.equal(await why(() => repo.approve(1, KRISHNA, { rev: 2, categories: ['Chinos'] })), write);
    assert.deepEqual(db.log, log);

    const again = database({ data: () => ({ rows: [{ n: '3' }] }), ...does });
    if (read) {
      assert.equal(await why(() => repo.waitingCount()), read);
      assert.deepEqual(again.log, log, 'the same steps');
    } else {
      assert.equal(await repo.waitingCount(), 3, 'what was read stays read');
      assert.deepEqual(again.log, log === GOOD ? GOOD : ['1 BEGIN', '1 limits', '1 data', '1 COMMIT', '1 destroyed'], 'and a connection that failed is not used again');
    }
    for (const { clients, log: steps } of [db, again]) {
      for (const [i, client] of clients.entries()) {
        const ends = steps.filter((l) => [`${i + 1} returned`, `${i + 1} destroyed`].includes(l));
        assert.equal(ends.length, 1, 'every client is given back, once');
        if (ends[0].endsWith('returned')) assert.equal(client.listenerCount('error'), 0, 'and with no listener left on it');
      }
    }
  });
}

test('postgres · a connection that went stale in the pool is replaced once, and the call goes through', async () => {
  for (const does of [{ BEGIN: [breaks] }, { limits: [terminated] }, { BEGIN: [refuses('57P01', undefined, 'FATAL')] }]) {
    const db = database({ data: rows({ tag_id: '1' }), ...does });
    assert.equal(await repo.approve(1, KRISHNA, { rev: 2, categories: ['Chinos'] }), true);
    assert.deepEqual(db.log.slice(-6), ['1 destroyed', '2 BEGIN', '2 limits', '2 data', '2 COMMIT', '2 returned']);
  }
});

test('postgres · a deadlock undoes the whole call: it is done again, once, and nothing else is', async () => {
  const db = database({ data: [refuses('40P01'), rows({ tag_id: '1' })] });
  assert.equal(await repo.approve(1, KRISHNA, { rev: 2, categories: ['Chinos'] }), true);
  assert.deepEqual(db.log, ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 returned', '2 BEGIN', '2 limits', '2 data', '2 COMMIT', '2 returned']);
  const other = database({ data: [refuses('55P03'), rows({ tag_id: '1' })] });
  assert.equal(await why(() => repo.approve(1, KRISHNA, { rev: 2, categories: ['Chinos'] })), 'not_saved 55P03');
  assert.equal(other.clients.length, 1, 'another refusal is told, not repeated');
});

test('postgres · a connection that dies between two statements ends the call, not the bot', async () => {
  const db = database({ data: (client) => { client.emit('error', new Error('original: gone')); return breaks(); }, ROLLBACK: breaks });
  assert.equal(await why(() => repo.send(1, ABDUL, OPTIONS)), 'unknown down');
  assert.ok(db.clients[0].listenerCount('error') > 0, 'a destroyed client may still cry out: it is listened to');
  db.clients[0].emit('error', new Error('original: gone'));
});

test('postgres · the cap: what was not sent is not saved, what was sent is unknown; the client is destroyed at once', async () => {
  const plans = [
    ['no connection comes', { connect: never }, 'not_saved down', []],
    ['BEGIN is not answered', { BEGIN: never }, 'not_saved down', ['1 BEGIN', '1 destroyed']],
    ['the limits are not answered', { limits: never }, 'not_saved down', ['1 BEGIN', '1 limits', '1 destroyed']],
    ['the statement is not answered', { data: never }, 'unknown down', ['1 BEGIN', '1 limits', '1 data', '1 destroyed']],
    ['the COMMIT is not answered', { COMMIT: never }, 'unknown down', ['1 BEGIN', '1 limits', '1 data', '1 COMMIT', '1 destroyed']],
    ['a rule refused the row, and the ROLLBACK is not answered', { data: refuses('23514', 'shop_tags_sent_ck'), ROLLBACK: never }, 'not_saved 23514 shop_tags_sent_ck',
      ['1 BEGIN', '1 limits', '1 data', '1 ROLLBACK', '1 destroyed']],
  ];
  twin.limits({ capMs: 25 });
  for (const [what, does, error, log] of plans) {
    const db = database(does);
    const t0 = Date.now();
    assert.equal(await why(() => repo.remind(1, ABDUL)), error, what);
    assert.ok(Date.now() - t0 < 1000, 'within its cap');
    assert.deepEqual(db.log, log, what);
    const again = database(does);
    assert.equal(await why(() => repo.waitingCount()), error.includes('23514') ? error.replace('not_saved', 'read_failed') : 'read_failed down', `${what}: a read`);
    assert.deepEqual(again.log, log, `${what}: a read`);
  }
});

test('postgres · what the cap ended is never carried on: no later statement, no COMMIT', async () => {
  twin.limits({ capMs: 25 });
  const late = async () => { await sleep(60); return { rows: [{ id: '1' }] }; };
  // one of several statements, and the last one before the COMMIT
  for (const call of [() => repo.armPosition(1, ABDUL), () => repo.remind(1, ABDUL)]) {
    const db = database({ data: late });
    assert.equal(await why(call), 'unknown down');
    await sleep(80);
    assert.deepEqual(db.log, ['1 BEGIN', '1 limits', '1 data', '1 destroyed']);
  }

  // A connection that comes too late was never used: it goes back to the pool as it came.
  const slow = database({ connect: () => sleep(60) });
  assert.equal(await why(() => repo.send(1, ABDUL, OPTIONS)), 'not_saved down');
  await sleep(80);
  assert.deepEqual(slow.log, ['1 returned']);
  assert.equal(slow.clients[0].listenerCount('error'), 0);

  // A failure that comes after the cap has spoken is nobody's: no second error, no crash.
  const sick = database({ data: async () => { await sleep(60); return breaks(); } });
  assert.equal(await why(() => repo.send(1, ABDUL, OPTIONS)), 'unknown down');
  await sleep(80);
  assert.deepEqual(sick.log, ['1 BEGIN', '1 limits', '1 data', '1 destroyed']);
});

test('postgres · the same message twice at one moment: the unique index refuses one, and it is the duplicate', async () => {
  const twice = refuses('23505', 'shop_tags_one_per_message');
  const seen = rows({ id: '7', status: 'saved' });
  // looked for it · the armed tag · the open row: refused · looked again
  const db = database({ data: [rows(), rows(), twice, seen] });
  assert.deepEqual(await repo.takePosition(POSITION), { outcome: 'duplicate', id: 7, status: 'saved' });
  assert.deepEqual(db.log, ['1 BEGIN', '1 limits', '1 data', '1 SAVEPOINT', '1 data', '1 data', '1 ROLLBACK TO', '1 data', '1 COMMIT', '1 returned']);

  database({ data: [rows(), twice, seen] });
  assert.equal((await repo.takePosition(POSITION)).outcome, 'duplicate', 'refused on the armed tag');
  database({ data: [rows(), rows(), twice, rows()] });
  assert.equal(await why(() => repo.takePosition(POSITION)), 'not_saved 23505 shop_tags_one_per_message', 'refused, and the other one is not there');
  database({ data: [rows(), rows(), refuses('23505', 'shop_tags_pkey')] });
  assert.equal(await why(() => repo.takePosition(POSITION)), 'not_saved 23505 shop_tags_pkey', 'another index is another matter');
  // Nothing took it, and meanwhile the other delivery has landed.
  database({ data: [rows(), rows(), rows(), seen] });
  assert.equal((await repo.takePosition(POSITION)).outcome, 'duplicate');
});

/* ── the check script refuses a database that is not a local one ───── */

test('scripts/shop-tags-sql-check.js runs on a local database only: it empties two tables', () => {
  const { isLocal } = require('../../../scripts/shop-tags-sql-check');
  for (const url of ['postgres://u@127.0.0.1:54331/tags', 'postgresql://localhost/tags', 'postgres://u:p@LocalHost:5432/tags', 'socket:/var/run/postgresql?db=tags', 'postgres://u@/tags?host=/tmp/sock']) {
    assert.equal(isLocal(url), true, url);
  }
  for (const url of ['postgres://u@db.example.invalid/tags', 'postgres://u@10.0.0.5/tags', 'postgres://127.0.0.1@db.example.invalid/tags', 'postgres://u@localhost.example.invalid/tags',
    'postgres://u@127.0.0.1/tags?host=db.example.invalid', 'postgres://u@/tags?host=db.example.invalid', 'postgres://u@0.0.0.0/tags', 'not an address', '', undefined]) {
    assert.equal(isLocal(url), false, String(url));
  }
  const script = path.join(__dirname, '../../../scripts/shop-tags-sql-check.js');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 20000, env: { ...process.env, DATABASE_URL: 'postgres://u@127.0.0.1:1/tags' } });
  const remote = run('postgres://u:secret@db.example.invalid/tags');
  assert.notEqual(remote.status, 0);
  assert.match(remote.stderr, /only on a local database/);
  assert.doesNotMatch(remote.stdout + remote.stderr, /secret/, 'and the password is not printed');
  const none = run();
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /^Usage: /, 'the address is given on the command line, never taken from the environment');
});
