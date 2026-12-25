'use strict';
/**
 * MNU-2 (owner, 24-Dec-2026) — the personal row under the fixed main menu:
 * the window, the one read for everyone, and the pick.
 */
delete process.env.DATABASE_URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const fav = require(path.join(SRC, 'services/menuFavourites'));
const registry = require(path.join(SRC, 'services/activityRegistry'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const postgresPool = require(path.join(SRC, 'db/postgresPool'));
const usageTracker = require(path.join(SRC, 'services/usageTracker'));

const act = (code) => registry.getActivity(code);
const counts = (obj) => new Map(Object.entries(obj).map(([k, v]) => [k, Array.isArray(v) ? { days: v[0], taps: v[1] } : { days: v, taps: v }]));
const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const origStrict = settingsRepository.getAllStrict;
const origGetAll = settingsRepository.getAll;
let tiles = 2;
const tick = () => new Promise((r) => setImmediate(r));

test.beforeEach(() => {
  fav._internals.reset();
  tiles = 2;
  settingsRepository.getAllStrict = async () => ({ MENU_PERSONAL_TILES: tiles });
  // The plain read answers the DEFAULTS on a failed sheet read: the row must never lean on it.
  settingsRepository.getAll = async () => { throw new Error('the row reads Settings strictly'); };
});
test.after(() => { settingsRepository.getAllStrict = origStrict; settingsRepository.getAll = origGetAll; fav._internals.reset(); });

// Days far from any run date, so no test can pass by reading "now": Thursday 06-Mar-2031.
const THU = new Date('2031-03-06T09:00:00Z').getTime();
const NEXT_MON = new Date('2031-03-10T07:00:00Z').getTime();
const WIN = { key: '2031-03-03', from: '2031-02-03T00:00:00+01:00', to: '2031-03-03T00:00:00+01:00' };

// ── the window ───────────────────────────────────────────────────────────

test('the window is the four complete Lagos weeks before this week; its key is this week\'s Monday', () => {
  // Thursday 24-Dec-2026, 10:00 Lagos.
  assert.deepEqual(fav.weekWindow(new Date('2026-12-24T09:00:00Z')), {
    key: '2026-12-21', from: '2026-11-23T00:00:00+01:00', to: '2026-12-21T00:00:00+01:00',
  });
  // The same window all week: Monday 00:00 Lagos … Sunday 23:59 Lagos.
  assert.equal(fav.weekWindow(new Date('2026-12-20T23:00:00Z')).key, '2026-12-21', 'Monday 00:00 Lagos is Sunday 23:00 UTC');
  assert.equal(fav.weekWindow(new Date('2026-12-20T22:59:59Z')).key, '2026-12-14', 'one second earlier is still last week');
  assert.equal(fav.weekWindow(new Date('2026-12-27T22:59:59Z')).key, '2026-12-21', 'Sunday 23:59:59 Lagos');
  assert.equal(fav.weekWindow(new Date('2026-12-27T23:00:00Z')).key, '2026-12-28');
  // Across a year end.
  assert.deepEqual(fav.weekWindow(new Date('2027-01-01T12:00:00Z')), {
    key: '2026-12-28', from: '2026-11-30T00:00:00+01:00', to: '2026-12-28T00:00:00+01:00',
  });
  // Exactly 28 days.
  const w = fav.weekWindow(new Date('2026-12-24T09:00:00Z'));
  assert.equal((new Date(w.to) - new Date(w.from)) / 86400000, 28);
});

// ── which tiles may stand in the row ─────────────────────────────────────

test('a tile\'s recorded name is its callback after act:, and only a plain act: tile has one', () => {
  assert.equal(fav.featureOf(act('transfer_stock')), 'transfer_stock');
  assert.equal(fav.featureOf(act('mark_order_delivered')), 'mark_delivered', 'the callback, not the code');
  assert.equal(fav.featureOf(act('manage_warehouses')), 'manage_wh');
  assert.equal(fav.featureOf(act('remove_customer')), null, 'rmc:start');
  assert.equal(fav.featureOf(act('promote_admin')), null, 'umg:start:promote');
  assert.equal(fav.featureOf(act('deactivate_user')), null);
  assert.equal(fav.featureOf({ code: 'x', callback: 'act:__more__' }), null);
  assert.equal(fav.featureOf({ code: 'x', callback: 'act:a:b' }), null);
  assert.equal(fav.featureOf({ code: 'x', callback: 'contact:go' }), null);
  assert.equal(fav.featureOf({ code: 'x', callback: 'xact:go' }), null);
  assert.equal(fav.featureOf(null), null);
  // Every plain act: tile maps back to itself, and no two tiles share a name.
  const seen = new Map();
  for (const a of registry.getAll()) {
    const f = fav.featureOf(a);
    if (!f) continue;
    assert.equal(registry.getByCallback(`act:${f}`), a);
    assert.ok(!seen.has(f), `${f} is recorded for two tiles`);
    seen.set(f, a.code);
  }
  assert.ok(seen.size > 80);
});

test('candidates: every tile inside a section, and a top-level tile only when it is beyond the first screen', () => {
  const entries = [
    { kind: 'door', hub: { id: 'sales' }, activity: act('supply_request') },
    { kind: 'hub', hub: { id: 'inventory' }, activities: [act('bundle_sale'), act('transfer_stock'), act('remove_warehouse')] },
    { kind: 'activity', activity: act('snap_sale') },
    { kind: 'hub', hub: { id: 'hr' }, activities: [act('manage_users'), act('promote_admin')] },
    { kind: 'activity', activity: act('approvals_inbox') },
    { kind: 'activity', activity: act('bundle_sale') }, // the same tile twice is one candidate
  ];
  const codes = (n) => fav.candidatesFrom(entries, n).map((a) => a.code);
  assert.deepEqual(codes(6), ['bundle_sale', 'transfer_stock', 'remove_warehouse', 'manage_users'],
    'first screen = all six: no top-level tile, no door; Promote to Admin is not an act: tile');
  assert.deepEqual(codes(4), ['bundle_sale', 'transfer_stock', 'remove_warehouse', 'manage_users', 'approvals_inbox'],
    'a top-level tile beyond the first screen is a candidate');
  assert.deepEqual(codes(0), ['supply_request', 'bundle_sale', 'transfer_stock', 'remove_warehouse', 'snap_sale', 'manage_users', 'approvals_inbox']);
  assert.deepEqual(fav.candidatesFrom(null, 6), []);
  assert.deepEqual(fav.candidatesFrom([{ kind: 'activity' }, { kind: 'hub', activities: [null, act('bundle_sale')] }], 0).map((a) => a.code), ['bundle_sale']);
  assert.deepEqual(fav.candidatesFrom([null, { kind: 'hub' }], 6), []);
});

// ── the pick ─────────────────────────────────────────────────────────────

const CANDS = ['bundle_sale', 'sell_bale', 'check_stock', 'transfer_stock', 'approvals_inbox'].map(act);

test('pick: at least five different days, most days first, two at most, drawn in the menu register\'s order', () => {
  const picked = (c, n) => fav.pick(counts(c), CANDS, n).map((a) => a.code);
  assert.deepEqual(picked({ transfer_stock: 20, bundle_sale: 12, check_stock: 9 }), ['bundle_sale', 'transfer_stock'],
    'the top two, bundle_sale first because it comes first in the register');
  assert.deepEqual(picked({ transfer_stock: 12, bundle_sale: 20, check_stock: 9 }), ['bundle_sale', 'transfer_stock'],
    'the two trade rank and nothing moves');
  assert.deepEqual(picked({ transfer_stock: 5, bundle_sale: 4 }), ['transfer_stock'], '4 days is not enough: one wide button');
  assert.deepEqual(picked({ transfer_stock: 4, bundle_sale: 4 }), [], 'nothing qualifies: no row');
  assert.deepEqual(picked({}), []);
  assert.deepEqual(picked({ transfer_stock: 20, bundle_sale: 12 }, 1), ['transfer_stock'], 'Settings 1: the single most opened');
  assert.deepEqual(picked({ transfer_stock: 20, bundle_sale: 12 }, 0), []);
  assert.deepEqual(picked({ transfer_stock: 20, bundle_sale: 12 }, -1), []);
  assert.deepEqual(picked({ transfer_stock: 20, bundle_sale: 12, check_stock: 9 }, 4), ['bundle_sale', 'transfer_stock'], 'never more than one row');
  assert.deepEqual(picked({ transfer_stock: 20, bundle_sale: 12 }, 'x'), []);
  assert.deepEqual(fav.pick(null, CANDS, 2), []);
  assert.deepEqual(fav.pick(counts({ transfer_stock: 9 }), null, 2), []);
});

test('pick: days decide before taps; taps break a tie of days; the register breaks a tie of both', () => {
  const picked = (c) => fav.pick(counts(c), CANDS, 1).map((a) => a.code);
  assert.deepEqual(picked({ sell_bale: [6, 500], check_stock: [7, 7] }), ['check_stock'], 'one busy sitting does not win');
  assert.deepEqual(picked({ sell_bale: [7, 9], check_stock: [7, 30] }), ['check_stock']);
  assert.deepEqual(picked({ sell_bale: [7, 30], check_stock: [7, 30] }), ['sell_bale'], 'earlier in the register');
});

test('pick: a recorded name that is no candidate takes no place (More Options is recorded as a tile tap)', () => {
  const c = counts({ __more__: 28, menu: 28, customer_history: 28, transfer_stock: 9, bundle_sale: 6 });
  assert.deepEqual(fav.pick(c, CANDS, 2).map((a) => a.code), ['bundle_sale', 'transfer_stock']);
});

// ── the read ─────────────────────────────────────────────────────────────

const rowsOf = (uid, obj) => Object.entries(obj).map(([feature, days]) => ({ user_id: uid, feature, days, taps: days * 2 }));

test('recording off: no counts and the database is never asked', async () => {
  let asked = 0;
  fav._internals.install({ reader: async () => { asked += 1; return []; }, enabled: false });
  assert.equal(await fav.countsFor('7'), null);
  assert.equal(asked, 0);
  fav.warm();
  await tick();
  assert.equal(asked, 0, 'warm asks nothing either');
  assert.equal(fav._internals.state(), null);
  const warned = [];
  logger.warn = (m) => warned.push(m);
  try { assert.deepEqual(await fav.rowFor('7', [{ kind: 'hub', activities: [act('transfer_stock')] }], 6), []); } finally { logger.warn = () => {}; }
  assert.deepEqual(warned, [], 'no row, and nothing to warn about');
  assert.equal(asked, 0);
});

test('a tracker that cannot say whether it is on counts as off', async () => {
  let asked = 0;
  fav._internals.install({ reader: async () => { asked += 1; return []; } });
  const orig = usageTracker.isEnabled;
  usageTracker.isEnabled = () => { throw new Error('boom'); };
  try { assert.equal(await fav.countsFor('7'), null); } finally { usageTracker.isEnabled = orig; }
  assert.equal(asked, 0);
});

test('without the test seam, "on" is the usage tracker\'s own answer (off with no database)', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9 }) });
  assert.equal(usageTracker.isEnabled(), false);
  assert.equal(await fav.countsFor('7'), null);
});

test('one read for everyone: the second person and the second draw ask nothing', async () => {
  const asked = [];
  fav._internals.install({
    reader: async (win) => { asked.push(win); return [...rowsOf('7', { transfer_stock: 9 }), ...rowsOf('8', { sell_bale: 6 })]; },
    enabled: true,
  });
  const now = THU;
  const t0 = Date.now();
  assert.deepEqual([...(await fav.countsFor('7', now))], [['transfer_stock', { days: 9, taps: 18 }]]);
  assert.ok(Date.now() - t0 < 300, 'a database that answers at once is not waited for any longer');
  assert.deepEqual([...(await fav.countsFor(8, now))], [['sell_bale', { days: 6, taps: 12 }]]);
  assert.equal((await fav.countsFor('nobody', now)).size, 0, 'a person with no taps: an empty map, not "nothing read"');
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0], WIN);
  assert.equal(fav._internals.state().key, WIN.key);
  assert.equal(await fav.refresh(fav.weekWindow(now)), true, 'a good read answers true');
});

test('rows that cannot be counts are left out', () => {
  const idx = fav._internals.index([
    { user_id: '7', feature: 'a', days: 3, taps: 9 }, { user_id: '', feature: 'a', days: 3 }, { user_id: '7', feature: '', days: 3 },
    { user_id: '7', feature: 'b', days: 0 }, { user_id: '7', feature: 'c', days: 'x' }, null,
    { user_id: 8, feature: 'a', days: '4', taps: '6' },
  ]);
  assert.deepEqual([...idx.get('7')], [['a', { days: 3, taps: 9 }]]);
  assert.deepEqual([...idx.get('8')], [['a', { days: 4, taps: 6 }]]);
  assert.equal(idx.size, 2);
  assert.equal(idx.has(''), false);
  assert.deepEqual([...fav._internals.index([{ user_id: '9', feature: 'a', days: 1, taps: 1 }]).get('9')], [['a', { days: 1, taps: 1 }]], 'one day is a count');
  assert.equal(fav._internals.index(null).size, 0);
});

test('a new week: the old row stays while the new week is read, then the new counts are served', async () => {
  let week = 1; let release;
  fav._internals.install({
    reader: (win) => (week === 1
      ? Promise.resolve(rowsOf('7', { transfer_stock: 9 }))
      : new Promise((res) => { release = () => res(rowsOf('7', { sell_bale: 8 })); assert.equal(win.key, '2031-03-10'); })),
    enabled: true,
  });
  const thu = THU;
  assert.ok((await fav.countsFor('7', thu)).has('transfer_stock'));
  week = 2;
  const mon = NEXT_MON;
  const first = await fav.countsFor('7', mon);
  assert.ok(first.has('transfer_stock'), 'last week\'s counts, at once, while the read runs');
  assert.ok((await fav.countsFor('7', mon)).has('transfer_stock'), 'and no second read is started');
  release();
  await fav.refresh();
  const after = await fav.countsFor('7', mon);
  assert.deepEqual([...after.keys()], ['sell_bale']);
  assert.equal(fav._internals.state().key, '2031-03-10');
});

test('a failed read: no row from it, and nobody asks again for ten minutes; then one more try', async () => {
  let asked = 0; let fail = true;
  fav._internals.install({
    reader: async () => { asked += 1; if (fail) throw new Error('connection refused'); return rowsOf('7', { transfer_stock: 9 }); },
    enabled: true,
  });
  assert.equal(await fav.countsFor('7'), null);
  assert.equal(asked, 1);
  assert.ok(fav._internals.failedAt() > 0);
  const t0 = Date.now();
  assert.equal(await fav.countsFor('7'), null);
  assert.equal(await fav.countsFor('8'), null);
  assert.ok(Date.now() - t0 < 350, 'while nobody may ask, a draw waits for nothing');
  assert.equal(asked, 1, 'the breaker is open');
  assert.equal(fav._internals.RETRY_AFTER_FAIL_MS, 10 * 60 * 1000);
  fav._internals.setFailedAt(Date.now() - 9 * 60 * 1000);
  assert.equal(await fav.countsFor('7'), null);
  assert.equal(asked, 1, 'nine minutes later: still nobody asks');
  fav._internals.setFailedAt(Date.now() - fav._internals.RETRY_AFTER_FAIL_MS - 1);
  fail = false;
  const t1 = Date.now();
  assert.equal(await fav.countsFor('7'), null, 'this draw starts the read and is drawn at once: the one wait of the process is spent');
  assert.ok(Date.now() - t1 < 350);
  await fav.refresh();
  assert.ok((await fav.countsFor('7')).has('transfer_stock'));
  assert.equal(asked, 2);
  assert.equal(fav._internals.failedAt(), 0);
});

test('a failed read of a NEW week keeps last week\'s counts', async () => {
  let fail = false;
  fav._internals.install({ reader: async () => { if (fail) throw new Error('down'); return rowsOf('7', { transfer_stock: 9 }); }, enabled: true });
  assert.ok((await fav.countsFor('7', THU)).has('transfer_stock'));
  fail = true;
  const mon = NEXT_MON;
  assert.ok((await fav.countsFor('7', mon)).has('transfer_stock'));
  assert.equal(await fav.refresh(), false, 'a failed read answers false');
  assert.ok((await fav.countsFor('7', mon)).has('transfer_stock'), 'still last week\'s');
  assert.equal(fav._internals.state().key, WIN.key);
});

test('a slow first read: the first menu waits a moment and is drawn without the row; the next has it', async () => {
  let release;
  fav._internals.install({ reader: () => new Promise((res) => { release = () => res(rowsOf('7', { transfer_stock: 9 })); }), enabled: true });
  assert.equal(fav._internals.COLD_WAIT_MS, 700);
  const t0 = Date.now();
  assert.equal(await fav.countsFor('7'), null);
  const waited = Date.now() - t0;
  assert.ok(waited >= 650 && waited < 1600, `waited ${waited} ms`);
  // ONE draw per process waits. Every other draw while the read still runs is drawn at once.
  const t1 = Date.now();
  assert.equal(await fav.countsFor('7'), null);
  assert.equal(await fav.countsFor('8'), null);
  assert.ok(Date.now() - t1 < 350, `the next draws waited ${Date.now() - t1} ms`);
  release();
  await fav.refresh();
  assert.ok((await fav.countsFor('7')).has('transfer_stock'));
});

test('several menus drawn at the same moment while the first read is out: exactly one waits', async () => {
  fav._internals.install({ reader: () => new Promise(() => {}), enabled: true });
  const timed = async (uid) => { const t = Date.now(); const c = await fav.countsFor(uid); return [c, Date.now() - t]; };
  const got = await Promise.all(['7', '8', '9', '10'].map(timed));
  assert.deepEqual(got.map(([c]) => c), [null, null, null, null]);
  const waits = got.map(([, ms]) => ms);
  assert.equal(waits.filter((ms) => ms >= 650).length, 1, `waits ${waits}`);
  assert.equal(waits.filter((ms) => ms < 350).length, 3, `waits ${waits}`);
});

test('a process starts from the state reset() gives back: nothing read, no wait taken, no row until Settings is read', () => {
  const file = require.resolve(path.join(SRC, 'services/menuFavourites'));
  const kept = require.cache[file];
  delete require.cache[file];
  let fresh;
  try { fresh = require(file); } finally { require.cache[file] = kept; }
  assert.notEqual(fresh, fav);
  const start = fresh._internals.snapshot();
  assert.deepEqual(start, {
    state: null, inflight: null, failedAt: 0, lastTiles: null, settingsRead: null, settingsSlow: false,
    coldWaited: false, loadTimeout: 10000, reader: null, enabled: null,
  });
  fav._internals.reset();
  assert.deepEqual(fav._internals.snapshot(), start);
});

test('warm reads once at start-up and never throws', async () => {
  let asked = 0;
  fav._internals.install({ reader: async () => { asked += 1; return rowsOf('7', { transfer_stock: 9 }); }, enabled: true });
  fav.warm();
  fav.warm();
  await tick(); await tick();
  assert.equal(asked, 1, 'warm itself starts the read, and one read is in flight at a time');
  assert.equal(fav._internals.state().key, fav.weekWindow().key, 'the counts are there before any menu is drawn');
  const t0 = Date.now();
  assert.ok((await fav.countsFor('7')).has('transfer_stock'));
  assert.ok(Date.now() - t0 < 350);
  assert.equal(asked, 1);
  fav._internals.reset();
  fav._internals.install({ reader: () => { throw new Error('boom'); }, enabled: true });
  assert.doesNotThrow(() => fav.warm());
  await fav.refresh();
});

test('the database read: bounds on the bare ts column, the values as the second argument, a time limit on the query', async () => {
  const calls = [];
  const orig = postgresPool.query;
  postgresPool.query = async (text, params) => { calls.push({ text, params }); return { rows: rowsOf('7', { transfer_stock: 9 }) }; };
  try {
    fav._internals.install({ enabled: true });
    assert.ok((await fav.countsFor('7', THU)).has('transfer_stock'));
  } finally { postgresPool.query = orig; }
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [WIN.from, WIN.to]);
  assert.equal(calls[0].text.query_timeout, 8000);
  assert.equal(fav._internals.LOAD_TIMEOUT_MS, 10000, 'the outer limit is above the query\'s own');
  const sql = calls[0].text.text;
  assert.equal(sql, fav._internals.SQL);
  assert.equal(sql.replace(/\s+/g, ' '), 'SELECT user_id, feature, '
    + "COUNT(DISTINCT (ts AT TIME ZONE 'Africa/Lagos')::date)::int AS days, COUNT(*)::int AS taps "
    + "FROM usage_events WHERE ts >= $1 AND ts < $2 AND surface = 'tap' AND event = 'tile_tapped' "
    + 'GROUP BY user_id, feature');
  assert.match(sql, /WHERE ts >= \$1 AND ts < \$2 AND surface = 'tap' AND event = 'tile_tapped'/);
  assert.match(sql, /COUNT\(DISTINCT \(ts AT TIME ZONE 'Africa\/Lagos'\)::date\)::int AS days/);
  assert.match(sql, /GROUP BY user_id, feature/);
  assert.doesNotMatch(sql, /LIMIT/i, 'no cut in SQL: More Options would take a place');
  assert.equal(calls[0].text.values, undefined);
});

test('a database that answers nothing (disabled pool) is an empty read, not a crash', async () => {
  const orig = postgresPool.query;
  postgresPool.query = async () => null;
  try {
    fav._internals.install({ enabled: true });
    assert.equal((await fav.countsFor('7')).size, 0);
  } finally { postgresPool.query = orig; }
});

// ── the row ──────────────────────────────────────────────────────────────

const ENTRIES = [
  { kind: 'door', hub: { id: 'sales' }, activity: act('supply_request') },
  { kind: 'hub', hub: { id: 'inventory' }, activities: [act('bundle_sale'), act('sell_bale'), act('transfer_stock')] },
  { kind: 'hub', hub: { id: 'planning' }, activities: [act('mark_order_delivered'), act('my_orders')] },
];

test('the row: the tile\'s own icon and name, no star; the button names the tile by its recorded name', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9, mark_delivered: 7, sell_bale: 5 }), enabled: true });
  assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), [
    { text: '✅ Mark Order Delivered', callback_data: 'act:__fav__:mark_delivered' },
    { text: '🚚 Transfer Stock', callback_data: 'act:__fav__:transfer_stock' },
  ]);
  assert.deepEqual(await fav.rowFor('8', ENTRIES, 6), [], 'another person: their own counts, here none');
  for (const a of registry.getAll()) {
    if (!fav.featureOf(a)) continue;
    const b = fav._internals.buttonFor(a);
    assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
    assert.equal(fav.tileOf(b.callback_data.slice(4)), a, 'the button leads back to its own tile');
  }
});

test('Settings MENU_PERSONAL_TILES: 0 = no row, 1 = one tile, never more than two, words for "off" are off', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9, sell_bale: 7 }), enabled: true });
  const cell = async (v) => { settingsRepository.getAllStrict = async () => ({ MENU_PERSONAL_TILES: v }); return (await fav.rowFor('7', ENTRIES, 6)).length; };
  assert.equal(await cell(0), 0);
  assert.equal(await fav._internals.tilesSetting(), 0);
  assert.equal(await cell(1), 1);
  assert.deepEqual((await fav.rowFor('7', ENTRIES, 6)).map((b) => b.text), ['🚚 Transfer Stock']);
  assert.equal(await cell(2), 2);
  assert.equal(await cell(9), 2, 'never more than two');
  assert.equal(await fav._internals.tilesSetting(), 2);
  assert.equal(await cell(-3), 0);
  assert.equal(await fav._internals.tilesSetting(), 0);
  assert.equal(await cell('abc'), 2, 'not a number: the default');
  assert.equal(await cell(undefined), 2, 'no such key: the default');
  for (const off of ['off', 'OFF', ' no ', 'false', 'none', '0', 'Off.', 'No row', '0 tiles', 'zero', 'disabled', '0.0', '-1']) assert.equal(await cell(off), 0, `"${off}" is off`);
  const from = fav._internals.tilesFrom;
  assert.deepEqual([from(''), from(null), from(undefined), from(' '), from('1'), from(1.9), from('2 tiles'), from('1 tile'), from(true), from(false)], [2, 2, 2, 2, 1, 1, 2, 1, 2, 0]);
  assert.deepEqual([from('november'), from('notes'), from('offer'), from('two'), from('Infinity'), from('3')], [2, 2, 2, 2, 2, 2], 'a word that only starts like "no" or "off" is not off');
});

test('an unreadable Settings sheet keeps the last value read: a row switched off stays off', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9, sell_bale: 7 }), enabled: true });
  // Through the REAL repository: its plain read answers the defaults (2) when the sheet fails.
  settingsRepository.getAllStrict = origStrict;
  settingsRepository.getAll = origGetAll;
  const origRead = sheetsClient.readRange;
  let cellValue = '0'; let fail = false;
  sheetsClient.readRange = async (sheet) => {
    if (sheet !== 'Settings') return [];
    if (fail) throw new Error('Quota exceeded');
    return [['MENU_PERSONAL_TILES', cellValue, '']];
  };
  try {
    settingsRepository.invalidateCache();
    assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), [], 'the owner typed 0');
    fail = true;
    settingsRepository.invalidateCache();
    assert.equal((await origGetAll()).MENU_PERSONAL_TILES, 2, 'the plain read answers the default during the outage');
    assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), [], 'and the row stays off all the same');
    fail = false; cellValue = '1';
    settingsRepository.invalidateCache();
    assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
    fail = true;
    settingsRepository.invalidateCache();
    assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1, 'the last value read (1) stands');
  } finally { sheetsClient.readRange = origRead; settingsRepository.invalidateCache(); }
});

test('until Settings has been read once in this process there is no row (a restart during an outage)', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9 }), enabled: true });
  settingsRepository.getAllStrict = async () => { throw new Error('Quota exceeded'); };
  assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), []);
  settingsRepository.getAllStrict = async () => ({ MENU_PERSONAL_TILES: 2 });
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
});

test('a Settings sheet that does not answer: ONE draw waits 1.5 s, the others not at all, and the last value stands', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9 }), enabled: true });
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
  assert.equal(fav._internals.SETTINGS_WAIT_MS, 1500);
  let reads = 0; let answer;
  settingsRepository.getAllStrict = () => { reads += 1; return new Promise((res) => { answer = res; }); };
  const t0 = Date.now();
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
  const waited = Date.now() - t0;
  assert.ok(waited >= 1400 && waited < 2500, `waited ${waited} ms`);
  const t1 = Date.now();
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
  assert.ok(Date.now() - t1 < 350, `the next draws waited ${Date.now() - t1} ms`);
  assert.equal(reads, 1, 'and no second read is started while the first is still out');
  // The slow read answers at last: its value is taken, and the next draw reads again as usual.
  answer({ MENU_PERSONAL_TILES: 0 });
  await tick(); await tick();
  assert.equal(fav._internals.snapshot().settingsRead, null);
  assert.equal(fav._internals.snapshot().lastTiles, 0);
  // A new read is waited for again: the draw shows what THAT read says, not the value before it.
  settingsRepository.getAllStrict = async () => { reads += 1; await tick(); return { MENU_PERSONAL_TILES: 2 }; };
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
  assert.equal(reads, 2);
});

test('menus drawn at the same moment share ONE Settings read, so two reads of the row never answer out of order', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9 }), enabled: true });
  await fav.refresh();
  let reads = 0; const answers = [];
  settingsRepository.getAllStrict = () => { reads += 1; return new Promise((res) => answers.push(res)); };
  const draws = Promise.all([fav.rowFor('7', ENTRIES, 6), fav.rowFor('7', ENTRIES, 6), fav.rowFor('7', ENTRIES, 6)]);
  await tick(); await tick();
  assert.equal(reads, 1);
  answers[0]({ MENU_PERSONAL_TILES: 2 });
  assert.deepEqual((await draws).map((r) => r.length), [1, 1, 1]);
});

test('Settings 0: nothing else is asked, the database included; a 0 read by anybody\'s menu holds through an outage', async () => {
  let asked = 0;
  fav._internals.install({ reader: async () => { asked += 1; return rowsOf('7', { transfer_stock: 9 }); }, enabled: true });
  settingsRepository.getAllStrict = async () => ({ MENU_PERSONAL_TILES: 0 });
  assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), []);
  assert.equal(asked, 0, 'the tap counts are not read for a row that is switched off');
  // The row is on; the owner types 0; the next menu is a person's with nothing recorded; then the sheet fails.
  settingsRepository.getAllStrict = async () => ({ MENU_PERSONAL_TILES: 2 });
  assert.equal((await fav.rowFor('7', ENTRIES, 6)).length, 1);
  settingsRepository.getAllStrict = async () => ({ MENU_PERSONAL_TILES: 0 });
  assert.deepEqual(await fav.rowFor('nobody', ENTRIES, 6), []);
  settingsRepository.getAllStrict = async () => { throw new Error('Quota exceeded'); };
  assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), [], 'the 0 that menu read stands');
});

test('recording off: neither Settings nor the database is read', async () => {
  let read = 0; let asked = 0;
  settingsRepository.getAllStrict = async () => { read += 1; return { MENU_PERSONAL_TILES: 2 }; };
  fav._internals.install({ reader: async () => { asked += 1; return rowsOf('7', { transfer_stock: 9 }); }, enabled: false });
  assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), []);
  assert.deepEqual([read, asked], [0, 0]);
});

test('a read that never ends is given up at the outer limit, counted as a failure, and the next one may start', async () => {
  let asked = 0; let hang = true;
  fav._internals.install({ reader: () => { asked += 1; return hang ? new Promise(() => {}) : Promise.resolve(rowsOf('7', { transfer_stock: 9 })); }, enabled: true });
  fav._internals.setLoadTimeout(120);
  const keep = setTimeout(() => {}, 10000); // the module's own limit never holds a process open
  const t0 = Date.now();
  try { assert.equal(await fav.refresh(), false); } finally { clearTimeout(keep); }
  assert.ok(Date.now() - t0 >= 100 && Date.now() - t0 < 1000);
  assert.ok(fav._internals.failedAt() > 0);
  assert.equal(fav._internals.state(), null);
  hang = false;
  assert.equal(await fav.refresh(), true, 'nothing is left in flight');
  assert.equal(asked, 2);
});

test('rowFor never throws: a fault inside it is a menu without the row', async () => {
  fav._internals.install({ reader: async () => rowsOf('7', { transfer_stock: 9 }), enabled: true });
  assert.deepEqual(await fav.rowFor('7', [{ kind: 'hub', get activities() { throw new Error('boom'); } }], 6), []);
});

test('tileOf: only a starred button that names a real act: tile', () => {
  assert.equal(fav.tileOf('__fav__:transfer_stock'), act('transfer_stock'));
  assert.equal(fav.tileOf('__fav__:mark_delivered'), act('mark_order_delivered'));
  assert.equal(fav.tileOf('__fav__:nothing_here'), null);
  assert.equal(fav.tileOf('__fav__:__more__'), null);
  assert.equal(fav.tileOf('__fav__:__back__'), null);
  assert.equal(fav.tileOf('__fav__:'), null);
  assert.equal(fav.tileOf('transfer_stock'), null);
  assert.equal(fav.tileOf('12345678transfer_stock'), null, 'only the starred form');
  assert.equal(fav.tileOf(null), null);
});

test('a starred tap is recorded as a tap on its tile; More Options and the grid are recorded as before', () => {
  const classify = usageTracker._internals.classifyCallback;
  assert.deepEqual(classify('act:__fav__:transfer_stock'), { surface: 'tap', feature: 'transfer_stock', event: 'tile_tapped', meta: { via: 'fav' } });
  assert.deepEqual(classify('act:__fav__:mark_delivered'), { surface: 'tap', feature: 'mark_delivered', event: 'tile_tapped', meta: { via: 'fav' } });
  assert.deepEqual(classify('act:transfer_stock'), { surface: 'tap', feature: 'transfer_stock', event: 'tile_tapped' });
  assert.deepEqual(classify('act:__more__'), { surface: 'tap', feature: '__more__', event: 'tile_tapped' });
  assert.deepEqual(classify('act:__hub__:inventory'), { surface: 'tap', feature: 'inventory', event: 'hub_opened' });
  assert.deepEqual(classify('act:__back__'), { surface: 'tap', feature: 'menu', event: 'nav_back' });
  assert.equal(classify('act:__fav__:a:b').feature, 'a');
  assert.equal(classify('act:__fav__:').feature, 'menu');
});

test('at start-up the tracker reads the window once, so the first menu has its row (no seam)', async () => {
  const config = require(path.join(SRC, 'config'));
  const origEnabled = postgresPool.isEnabled; const origQuery = postgresPool.query; const was = config.analytics.enabled;
  const queries = [];
  postgresPool.isEnabled = () => true;
  postgresPool.query = async (text, params) => {
    const sql = typeof text === 'string' ? text : text.text;
    queries.push(sql);
    return /FROM usage_events/.test(sql) && /GROUP BY user_id, feature/.test(sql)
      ? { rows: rowsOf('7', { transfer_stock: 9 }) } : { rows: [] };
  };
  config.analytics.enabled = true;
  try {
    assert.equal(usageTracker.isEnabled(), true);
    assert.equal(usageTracker.init(), true);
    await tick(); await tick(); await tick();
    assert.equal(queries.filter((q) => q === fav._internals.SQL).length, 1, 'one read of the window, started by init itself');
    assert.equal(fav._internals.state().key, fav.weekWindow().key);
    const t0 = Date.now();
    assert.deepEqual(await fav.rowFor('7', ENTRIES, 6), [{ text: '🚚 Transfer Stock', callback_data: 'act:__fav__:transfer_stock' }]);
    assert.ok(Date.now() - t0 < 350, 'the first menu waits for nothing');
  } finally {
    await usageTracker.stop();
    config.analytics.enabled = was; postgresPool.isEnabled = origEnabled; postgresPool.query = origQuery;
  }
});
