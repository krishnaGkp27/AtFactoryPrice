'use strict';

/**
 * ANL-1 (specs/ANL-1_USAGE_ANALYTICS.md): usage event capture.
 *
 * Pins the fire-and-forget contract: classification of callback data,
 * buffer cap with drop-oldest, batched flush SQL, session observers
 * (flow_started dedup + flow_abandoned duration/steps), and that a
 * failed flush drops events without throwing.
 *
 * Env seeds analytics ON + a fake DATABASE_URL before the require chain
 * loads config; postgresPool.query is stubbed so no real pool exists.
 */

process.env.ANALYTICS_ENABLED = '1';
process.env.DATABASE_URL = 'postgres://user:pass@fake-host:5432/fake';
process.env.ANALYTICS_BUFFER_MAX = '5';
process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');

const postgresPool = require('../../../src/db/postgresPool');

let queries = [];
let failNext = false;
postgresPool.query = async (text, params) => {
  if (failNext) { failNext = false; throw new Error('pg down'); }
  queries.push({ text, params });
  return { rows: [] };
};

const tracker = require('../../../src/services/usageTracker');
const {
  buffer, classifyCallback, handleSessionSet, handleSessionExpired,
  handleSessionCleared, flowState,
} = tracker._internals;

function reset() {
  buffer.length = 0;
  flowState.clear();
  queries = [];
  failNext = false;
}

test('classifyCallback maps taps, hubs and flow prefixes', () => {
  assert.deepEqual(classifyCallback('act:check_stock'),
    { surface: 'tap', feature: 'check_stock', event: 'tile_tapped' });
  assert.deepEqual(classifyCallback('act:__hub__:inventory'),
    { surface: 'tap', feature: 'inventory', event: 'hub_opened' });
  assert.equal(classifyCallback('gr:accept:3').feature, 'receive_goods');
  assert.equal(classifyCallback('atd_rpt:7').feature, 'attendance_report');
  // WH-R1 — whr: is its own feature, never read as wh:
  assert.equal(classifyCallback('whr:p:0').feature, 'remove_warehouse');
  assert.equal(classifyCallback('wh:submit').feature, 'manage_warehouses');
  const unknown = classifyCallback('zzq:whatever');
  assert.equal(unknown.feature, 'other');
  assert.equal(unknown.meta.prefix, 'zzq');
});

test('track buffers events and honors the cap (drop-oldest)', () => {
  reset();
  for (let i = 0; i < 8; i++) {
    tracker.track({ userId: '555', surface: 'tap', feature: `f${i}`, event: 'tile_tapped' });
  }
  assert.equal(buffer.length, 5, 'cap = ANALYTICS_BUFFER_MAX');
  assert.equal(buffer[0].feature, 'f3', 'oldest events dropped first');
  assert.equal(buffer[0].role, 'employee');
});

test('track resolves admin role from env auth', () => {
  reset();
  tracker.track({ userId: '777', surface: 'tap', feature: 'x', event: 'tile_tapped' });
  assert.equal(buffer[0].role, 'admin');
});

test('flushNow writes one multi-row INSERT and empties the buffer', async () => {
  reset();
  tracker.track({ userId: '555', surface: 'tap', feature: 'a', event: 'tile_tapped' });
  tracker.track({ userId: '555', surface: 'nlp', feature: 'sell', event: 'nlp_intent', meta: { confidence: 0.9 } });
  const n = await tracker.flushNow();
  assert.equal(n, 2);
  assert.equal(buffer.length, 0);
  assert.equal(queries.length, 1, 'single batched INSERT');
  assert.match(queries[0].text, /INSERT INTO usage_events/);
  assert.equal(queries[0].params.length, 22, '11 params per event');
});

test('flushNow drops the batch without throwing when Postgres is down', async () => {
  reset();
  tracker.track({ userId: '555', surface: 'tap', feature: 'a', event: 'tile_tapped' });
  failNext = true;
  const n = await tracker.flushNow();
  assert.equal(n, 0);
  assert.equal(buffer.length, 0, 'failed batch is dropped, not retried forever');
});

test('session observer: flow_started once per type change, abandoned carries duration+steps', () => {
  reset();
  handleSessionSet('555', { type: 'bundle_sale_flow', step: 'design' });
  handleSessionSet('555', { type: 'bundle_sale_flow', step: 'shade' }); // same flow — no new start
  assert.equal(buffer.filter((e) => e.event === 'flow_started').length, 1);

  tracker.trackCallback('555', 'bs:pick:1');
  tracker.trackCallback('555', 'bs:pick:2');

  handleSessionExpired({ userId: '555', type: 'bundle_sale_flow', step: 'shade' });
  const abandoned = buffer.find((e) => e.event === 'flow_abandoned');
  assert.ok(abandoned, 'abandonment event emitted');
  assert.equal(abandoned.steps, 2, 'steps counted from callbacks during the flow');
  assert.ok(abandoned.durationMs >= 0, 'duration measured');
  assert.equal(flowState.size, 0, 'flow state cleaned up');
});

test('trackCallback is a no-op that never throws on junk input', () => {
  reset();
  tracker.trackCallback(undefined, null);
  tracker.track(null);
  tracker.track({ userId: '5' }); // missing feature/event
  assert.equal(buffer.length, 0);
});

// ---------------------------------------------------------------------------
// ANL-2 — deliberate flow endings, interruptions, errors, media, text steps.

test('cleared with outcome completed → flow_completed with duration+steps, state freed', () => {
  reset();
  handleSessionSet('555', { type: 'attendance_flow', step: 'pick' });
  tracker.trackCallback('555', 'atd:loc:1');
  handleSessionCleared({ userId: '555', type: 'attendance_flow', step: 'confirm' }, 'completed');
  const done = buffer.find((e) => e.event === 'flow_completed');
  assert.ok(done, 'flow_completed emitted');
  assert.equal(done.feature, 'attendance_flow');
  assert.equal(done.steps, 1);
  assert.ok(done.durationMs >= 0);
  assert.equal(flowState.size, 0, 'flowState freed so a restart counts as a new flow');
});

test('cleared with outcome cancelled → flow_cancelled; unannotated → flow_ended', () => {
  reset();
  handleSessionSet('555', { type: 'bundle_sale_flow', step: 'design' });
  handleSessionCleared({ userId: '555', type: 'bundle_sale_flow', step: 'design' }, 'cancelled');
  assert.ok(buffer.find((e) => e.event === 'flow_cancelled'));

  handleSessionSet('555', { type: 'bundle_sale_flow', step: 'design' });
  assert.equal(buffer.filter((e) => e.event === 'flow_started').length, 2,
    'restarting the SAME type after a clear emits a fresh flow_started (pre-ANL-2 it was suppressed)');
  handleSessionCleared({ userId: '555', type: 'bundle_sale_flow', step: 'design' }, undefined);
  const ended = buffer.find((e) => e.event === 'flow_ended');
  assert.ok(ended, 'unannotated clear stays visible as flow_ended');
  assert.equal(ended.meta.step, 'design');
});

test('a different flow type replacing a live one emits flow_interrupted (raw-only)', () => {
  reset();
  handleSessionSet('555', { type: 'sell_bale_flow', step: 'cart' });
  handleSessionSet('555', { type: 'transfer_flow', step: 'source' });
  const intr = buffer.find((e) => e.event === 'flow_interrupted');
  assert.ok(intr, 'interruption recorded');
  assert.equal(intr.feature, 'sell_bale_flow');
  assert.equal(intr.meta.next, 'transfer_flow');
});

test('trackError attributes the error to the live flow, else other', () => {
  reset();
  handleSessionSet('555', { type: 'payment_flow', step: 'amount' });
  tracker.trackError('555', 'message', 'boom happened');
  const err = buffer.find((e) => e.event === 'flow_error');
  assert.equal(err.feature, 'payment_flow');
  assert.equal(err.meta.kind, 'message');
  assert.equal(err.meta.error, 'boom happened');
  tracker.trackError('999', 'callback', 'x');
  assert.equal(buffer.filter((e) => e.event === 'flow_error')[1].feature, 'other');
});

test('trackMedia counts a flow step and records media_received; trackTextStep bumps steps only', () => {
  reset();
  handleSessionSet('555', { type: 'photo_receive_flow', step: 'await_file' });
  tracker.trackMedia('555', 'photo');
  tracker.trackTextStep('555');
  const media = buffer.find((e) => e.event === 'media_received');
  assert.equal(media.feature, 'photo_receive_flow');
  assert.equal(media.meta.kind, 'photo');
  handleSessionCleared({ userId: '555', type: 'photo_receive_flow', step: 'await_file' }, 'cancelled');
  const cancelled = buffer.find((e) => e.event === 'flow_cancelled');
  assert.equal(cancelled.steps, 2, 'photo + typed message both counted as steps');
  // No live flow: both are silent no-ops.
  tracker.trackMedia('999', 'document');
  assert.equal(buffer.find((e) => e.userId === '999' && e.event === 'media_received').feature, 'media');
  tracker.trackTextStep('999'); // must not throw
});

test('sessionStore.clear() drives the tracker end-to-end via the onCleared observer', () => {
  reset();
  const sessionStore = require('../../../src/utils/sessionStore');
  sessionStore.onSet(handleSessionSet);
  sessionStore.onCleared(handleSessionCleared);
  try {
    sessionStore.set('661', { type: 'role_edit_flow', step: 'pick' });
    sessionStore.clear('661', 'completed');
    assert.ok(buffer.find((e) => e.event === 'flow_completed' && e.feature === 'role_edit_flow'));
    sessionStore.set('661', { type: 'role_edit_flow', step: 'pick' });
    sessionStore.clear('661'); // unannotated
    assert.ok(buffer.find((e) => e.event === 'flow_ended'));
    sessionStore.clear('661'); // no session — observer must not fire
    assert.equal(buffer.filter((e) => e.event === 'flow_ended').length, 1);
  } finally {
    sessionStore.onSet(null);
    sessionStore.onCleared(null);
  }
});

// ── FIX-USAGEDUR (19-Dec-2026) ──────────────────────────────────────────────
// An approval logs the AGE of its request as its duration. A request approved
// after more than 24.8 days gave a figure the INT column cannot hold, Postgres
// refused the whole batch, and every usage event of those 15 seconds was lost.

const {
  intOrNull, figuresOf, metaJson, cleanText, isDataError, PG_INT_MAX,
} = tracker._internals;

/** An error as node-postgres raises it: the SQLSTATE sits in `code`. */
function pgError(code, message) {
  const e = new Error(message || 'refused');
  e.code = code;
  return e;
}

/** Run `body` with postgresPool.query replaced by `fn`, then put this file's stub back. */
async function withQuery(fn, body) {
  const before = postgresPool.query;
  postgresPool.query = fn;
  try { return await body(); } finally { postgresPool.query = before; }
}

test('FIX-USAGEDUR: intOrNull keeps what an INT column holds and nothing else', () => {
  assert.equal(PG_INT_MAX, 2147483647);
  assert.equal(intOrNull(0), 0);
  assert.equal(intOrNull(1500), 1500);
  assert.equal(intOrNull(1500.4), 1500, 'rounded, as before');
  assert.equal(intOrNull(1500.5), 1501);
  assert.equal(intOrNull(PG_INT_MAX), PG_INT_MAX, 'the largest figure the column holds');
  assert.equal(intOrNull(PG_INT_MAX + 0.4), PG_INT_MAX, 'rounded down onto the limit');
  assert.equal(intOrNull(PG_INT_MAX + 0.5), null, 'rounded up past the limit');
  assert.equal(intOrNull(PG_INT_MAX + 1), null);
  assert.equal(intOrNull(-1), null, 'a negative duration is not a duration');
  assert.equal(intOrNull(-0.4), 0, 'rounds to zero');
  for (const v of [NaN, Infinity, -Infinity, null, undefined, '12', {}, [], true]) {
    assert.equal(intOrNull(v), null, `not a figure: ${String(v)}`);
  }
});

test('FIX-USAGEDUR: a figure that does not fit is stored as null and kept in meta', () => {
  const big = figuresOf({ durationMs: 15878316910, steps: 3, meta: { a: 1 } });
  assert.deepEqual(big, { durationMs: null, steps: 3, meta: { a: 1, durationMsRaw: 15878316910 } });
  const neg = figuresOf({ durationMs: -5, steps: PG_INT_MAX + 10 });
  assert.deepEqual(neg, { durationMs: null, steps: null, meta: { durationMsRaw: -5, stepsRaw: PG_INT_MAX + 10 } });
  const meta = { kept: true };
  const fine = figuresOf({ durationMs: 1200.6, steps: 2.4, meta });
  assert.deepEqual(fine, { durationMs: 1201, steps: 2, meta: { kept: true } });
  assert.equal(fine.meta, meta, 'meta is passed through untouched when nothing was cut');
  assert.deepEqual(figuresOf({}), { durationMs: null, steps: null, meta: {} });
  assert.deepEqual(figuresOf({ durationMs: NaN }), { durationMs: null, steps: null, meta: {} },
    'a figure that is no number at all has nothing to keep');
  assert.deepEqual(figuresOf(null), { durationMs: null, steps: null, meta: {} });
  assert.deepEqual(figuresOf({ meta: 'not an object' }), { durationMs: null, steps: null, meta: {} });
});

test('FIX-USAGEDUR: track() buffers the clamped figures, so the INSERT carries nothing over the limit', async () => {
  reset();
  tracker.track({ userId: '777', surface: 'approval', feature: 'add_warehouse', event: 'approval_approved',
    requestId: 'r-1', durationMs: 13550966878 });
  tracker.track({ userId: '777', surface: 'approval', feature: 'add_user', event: 'approval_approved',
    requestId: 'r-2', durationMs: 4200.4, steps: 3 });
  assert.equal(buffer.length, 2);
  assert.equal(buffer[0].durationMs, null, 'a 157-day age is not stored as a duration');
  assert.equal(buffer[0].meta.durationMsRaw, 13550966878, 'and the real figure is kept in the note');
  assert.equal(buffer[1].durationMs, 4200);
  assert.equal(buffer[1].steps, 3);
  assert.deepEqual(buffer[1].meta, {}, 'an ordinary event gains nothing');
  const n = await tracker.flushNow();
  assert.equal(n, 2, 'both rows are written in the one statement');
  assert.equal(queries.length, 1);
  const { params } = queries[0];
  assert.equal(params.length, 22);
  assert.equal(params[8], null);
  assert.equal(params[19], 4200);
  for (const p of params) {
    if (typeof p === 'number') assert.ok(p >= 0 && p <= PG_INT_MAX, `a figure the column holds: ${p}`);
  }
  assert.equal(JSON.parse(params[10]).durationMsRaw, 13550966878);
});

test('FIX-USAGEDUR: metaJson takes the character U+0000 out of every text and never throws', () => {
  assert.equal(metaJson({ a: 'x\u0000y', deep: { list: ['\u0000', 'ok\u0000'] } }),
    '{"a":"xy","deep":{"list":["","ok"]}}');
  assert.equal(metaJson({ n: 5, t: true, z: null }), '{"n":5,"t":true,"z":null}', 'other values are untouched');
  assert.equal(metaJson(null), '{}');
  assert.equal(metaJson(undefined), '{}');
  assert.equal(metaJson('text'), '{}');
  const loop = { name: 'loop' };
  loop.self = loop;
  assert.equal(metaJson(loop), '{}', 'a note that cannot be written is an empty note, not an exception');
  assert.equal(metaJson({ big: 10n }), '{}', 'nor does a value JSON cannot hold throw');
  assert.equal(metaJson({ f() {} }), '{}', 'a note of only a function is an empty note');
});

test('FIX-USAGEDUR: isDataError reads the SQLSTATE class, not the message', () => {
  assert.equal(isDataError(pgError('22003', 'out of range')), true, 'class 22: a data exception');
  assert.equal(isDataError(pgError('22P05', 'unsupported Unicode escape sequence')), true);
  assert.equal(isDataError(pgError('23514', 'violates check constraint')), true, 'class 23: a constraint');
  assert.equal(isDataError(pgError('57P01', 'value out of range for type integer')), false,
    'the words do not decide: an administrator shutdown is not about a row');
  assert.equal(isDataError(pgError('08006', 'connection failure')), false);
  assert.equal(isDataError(pgError('42P01', 'relation "usage_events" does not exist')), false);
  assert.equal(isDataError(pgError('2200', 'too short')), false);
  assert.equal(isDataError(pgError('220031', 'too long')), false);
  assert.equal(isDataError(new Error('out of range for type integer')), false, 'no code = not known to be about a row');
  assert.equal(isDataError(null), false);
});

test('FIX-USAGEDUR: half of a split emoji in a note does not reach the database', () => {
  assert.equal(cleanText('ok \uD83D\uDE00 fine'), 'ok \uD83D\uDE00 fine', 'a whole emoji is kept');
  assert.equal(cleanText('cut \uD83D'), 'cut \uFFFD', 'the first half alone');
  assert.equal(cleanText('\uDE00 cut'), '\uFFFD cut', 'the second half alone');
  assert.equal(cleanText('a\u0000b'), 'ab');
  assert.equal(cleanText(12), '12');
  // The first 40 characters of a typed line are kept in the note: the cut can fall inside an emoji.
  const head = 'x'.repeat(39) + '\uD83D\uDE00';
  const json = metaJson({ head: head.slice(0, 40) });
  assert.ok(!/\\ud83d/i.test(json), 'no lone surrogate escape is sent');
  assert.equal(JSON.parse(json).head, 'x'.repeat(39) + '\uFFFD');
});

test('FIX-USAGEDUR: a batch refused for ONE row is saved row by row and only that row is lost', async () => {
  reset();
  tracker.track({ userId: '555', surface: 'tap', feature: 'first', event: 'tile_tapped' });
  tracker.track({ userId: '555', surface: 'tap', feature: 'bad', event: 'tile_tapped' });
  tracker.track({ userId: '555', surface: 'tap', feature: 'third', event: 'tile_tapped' });
  const seen = [];
  const n = await withQuery(async (text, params) => {
    seen.push({ text, params });
    if (params.length > 11) throw pgError('22003', 'value "15900666457" is out of range for type integer');
    if (params[4] === 'bad') throw pgError('22003', 'value "15900666457" is out of range for type integer');
    return { rows: [] };
  }, () => tracker.flushNow());
  assert.equal(n, 2, 'two of three saved');
  assert.equal(buffer.length, 0);
  assert.equal(seen.length, 4, 'the batch once, then each row once');
  assert.equal(seen[0].params.length, 33);
  assert.deepEqual(seen.slice(1).map((q) => q.params[4]), ['first', 'bad', 'third'], 'in their own order');
  for (const q of seen.slice(1)) {
    assert.equal(q.params.length, 11);
    assert.match(q.text, /VALUES \(\$1,\$2,\$3,\$4,\$5,\$6,\$7,\$8,\$9,\$10,\$11\)$/);
  }
});

test('FIX-USAGEDUR: the one statement numbers its parameters row after row', async () => {
  reset();
  tracker.track({ userId: '555', surface: 'tap', feature: 'a', event: 'tile_tapped' });
  tracker.track({ userId: '555', surface: 'tap', feature: 'b', event: 'tile_tapped' });
  await tracker.flushNow();
  assert.equal(queries.length, 1);
  assert.match(queries[0].text, /VALUES \(\$1,\$2,\$3,\$4,\$5,\$6,\$7,\$8,\$9,\$10,\$11\),\(\$12,\$13,\$14,\$15,\$16,\$17,\$18,\$19,\$20,\$21,\$22\)$/);
  assert.equal(queries[0].params[4], 'a');
  assert.equal(queries[0].params[15], 'b');
});

test('FIX-USAGEDUR: a failure that is not about a row is not retried row by row', async () => {
  reset();
  tracker.track({ userId: '555', surface: 'tap', feature: 'a', event: 'tile_tapped' });
  tracker.track({ userId: '555', surface: 'tap', feature: 'b', event: 'tile_tapped' });
  let calls = 0;
  const n = await withQuery(async () => {
    calls += 1;
    throw pgError('57P01', 'terminating connection due to administrator command');
  }, () => tracker.flushNow());
  assert.equal(n, 0);
  assert.equal(calls, 1, 'one attempt, as before');
  assert.equal(buffer.length, 0);
});

test('FIX-USAGEDUR: saving row by row stops when the database goes away and reports what was saved', async () => {
  reset();
  for (const f of ['one', 'two', 'three', 'four']) {
    tracker.track({ userId: '555', surface: 'tap', feature: f, event: 'tile_tapped' });
  }
  const rows = [];
  const n = await withQuery(async (_text, params) => {
    if (params.length > 11) throw pgError('22P05', 'unsupported Unicode escape sequence');
    rows.push(params[4]);
    if (params[4] === 'three') throw new Error('Connection terminated unexpectedly');
    return { rows: [] };
  }, () => tracker.flushNow());
  assert.equal(n, 2, 'the two rows written before the connection was lost');
  assert.deepEqual(rows, ['one', 'two', 'three'], 'nothing is sent after the failure that is not about a row');
});

test('FIX-USAGEDUR: every row refused = nothing saved, nothing thrown', async () => {
  reset();
  tracker.track({ userId: '555', surface: 'tap', feature: 'a', event: 'tile_tapped' });
  tracker.track({ userId: '555', surface: 'tap', feature: 'b', event: 'tile_tapped' });
  const n = await withQuery(async () => { throw pgError('22003', 'out of range'); }, () => tracker.flushNow());
  assert.equal(n, 0);
  assert.equal(buffer.length, 0);
});

/** One buffered event, put straight into the buffer (the cap of track() is 5 in this file). */
const ev = (feature, extra = {}) => ({
  ts: new Date().toISOString(), userId: '555', role: 'employee', surface: 'tap', feature, event: 'tile_tapped',
  sessionType: null, requestId: null, durationMs: null, steps: null, meta: {}, ...extra,
});

test('FIX-USAGEDUR: a fault shared by every row ends the row-by-row pass after a few rows', async () => {
  reset();
  const { SALVAGE_GIVE_UP } = tracker._internals;
  for (let i = 0; i < 40; i++) buffer.push(ev(`f${i}`));
  let calls = 0;
  const n = await withQuery(async () => { calls += 1; throw pgError('23514', 'violates check constraint'); },
    () => tracker.flushNow());
  assert.equal(n, 0);
  assert.equal(calls, 1 + SALVAGE_GIVE_UP, 'the batch once, then the first rows only: not forty failed statements');
  assert.equal(buffer.length, 0);
});

test('FIX-USAGEDUR: bad rows at the head of a batch do not end the pass once a row was saved', async () => {
  reset();
  const { SALVAGE_GIVE_UP } = tracker._internals;
  buffer.push(ev('good-first'));
  for (let i = 0; i < SALVAGE_GIVE_UP + 5; i++) buffer.push(ev('bad'));
  buffer.push(ev('good-last'));
  const saved = [];
  const n = await withQuery(async (_text, params) => {
    if (params.length > 11 || params[4] === 'bad') throw pgError('22003', 'out of range');
    saved.push(params[4]);
    return { rows: [] };
  }, () => tracker.flushNow());
  assert.equal(n, 2);
  assert.deepEqual(saved, ['good-first', 'good-last'], 'the row after a long run of refused rows is still saved');
});

test('FIX-USAGEDUR: at most SALVAGE_MAX rows are tried one by one', async () => {
  reset();
  const { SALVAGE_MAX } = tracker._internals;
  assert.equal(SALVAGE_MAX, 500, 'the default buffer holds 500 events: a full refused batch is tried whole');
  for (let i = 0; i < SALVAGE_MAX + 3; i++) buffer.push(ev(`f${i}`));
  let single = 0;
  const n = await withQuery(async (_text, params) => {
    if (params.length > 11) throw pgError('22003', 'out of range');
    single += 1;
    return { rows: [] };
  }, () => tracker.flushNow());
  assert.equal(single, SALVAGE_MAX, 'exactly SALVAGE_MAX single-row statements');
  assert.equal(n, SALVAGE_MAX);
  assert.equal(buffer.length, 0, 'the three rows past the limit are dropped, and counted in the warning');
});

test('FIX-USAGEDUR: what the INSERT carries is cleaned: the note, and a text column too', async () => {
  reset();
  buffer.push(ev('typed\u0000word', { userId: '55\u00005', meta: { head: 'a\u0000b', half: 'x\uD83D' } }));
  const seen = [];
  await withQuery(async (text, params) => { seen.push(params); return { rows: [] }; }, () => tracker.flushNow());
  assert.equal(seen.length, 1);
  const params = seen[0];
  assert.equal(params[4], 'typedword', 'a NUL is taken out of the feature');
  assert.equal(params[1], '555', 'and out of the user id');
  const meta = String(params[10]);
  assert.ok(!meta.includes('\\u0000') && !meta.includes('\u0000'), 'no NUL in the note');
  assert.deepEqual(JSON.parse(meta), { head: 'ab', half: 'x\uFFFD' });
});

test('FIX-USAGEDUR: the figure kept in the note is a whole number, and the bot\'s own figure wins', () => {
  const big = figuresOf({ durationMs: 3e9 + 0.6, meta: { durationMsRaw: 1, other: 2 } });
  assert.equal(big.durationMs, null);
  assert.deepEqual(big.meta, { durationMsRaw: 3000000001, other: 2 });
});

test('FIX-USAGEDUR: a batch saved row by row re-arms the "buffer full" warning, as a saved batch does', async () => {
  reset();
  const logger = require('../../../src/utils/logger');
  const realWarn = logger.warn;
  const warned = [];
  logger.warn = (m) => { warned.push(String(m)); };
  try {
    const full = () => warned.filter((m) => /buffer full/i.test(m)).length;
    for (let i = 0; i < 7; i++) tracker.track({ userId: '555', surface: 'tap', feature: `a${i}`, event: 'tile_tapped' });
    assert.equal(full(), 1, 'the first overflow is reported once');
    await withQuery(async (_text, params) => {
      if (params.length > 11 || params[4] === 'a3') throw pgError('22003', 'out of range');
      return { rows: [] };
    }, () => tracker.flushNow());
    for (let i = 0; i < 7; i++) tracker.track({ userId: '555', surface: 'tap', feature: `b${i}`, event: 'tile_tapped' });
    assert.equal(full(), 2, 'the next overflow is reported again');
  } finally {
    logger.warn = realWarn;
    reset();
  }
});

test('FIX-USAGEDUR: the warning of a row-by-row pass says what was saved, dropped and why it stopped', async () => {
  reset();
  const logger = require('../../../src/utils/logger');
  const realWarn = logger.warn;
  const warned = [];
  logger.warn = (m) => { warned.push(String(m)); };
  try {
    for (const f of ['one', 'bad', 'three']) buffer.push(ev(f));
    await withQuery(async (_text, params) => {
      if (params.length > 11 || params[4] === 'bad') throw pgError('22003', 'out of range for type integer');
      return { rows: [] };
    }, () => tracker.flushNow());
    assert.equal(warned.length, 1, 'one line for the batch');
    assert.match(warned[0], /saved 2 of 3 one by one, 1 dropped \(1 refused\)$/);
    assert.match(warned[0], /out of range for type integer/, 'the database\'s own reason is in the line');
  } finally {
    logger.warn = realWarn;
    reset();
  }
});
