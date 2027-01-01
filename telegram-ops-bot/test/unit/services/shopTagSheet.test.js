'use strict';

/**
 * TAG-1 — shopTagSheet: the writer of the `ShopTags` snapshot tab.
 *
 * Owner, 31-Dec-2026: "The sheet must only contain the snapshot of the
 * current situation if I want to go through and understand the present
 * situation or to debug the error related to data."
 *
 * Pinned here: `build` cell by cell (every cell a string, no position);
 * `flush` as ONE whole-tab write; when it is skipped; the empty-database
 * guard (a database with no shop tags at all never erases a tab that holds
 * rows; the admins are told once a Lagos day); a failed store or a failed
 * write keeps the mark and the next flush repairs the tab; ONE timer; one
 * flush at a time; and what a failed flush may print.
 *
 * The store is NOT the real one: the three functions the snapshot reads
 * (`available`, `snapshotRows`, `everSent`) are replaced on the repository's
 * module object, and put back after each test. While the repository file is
 * not in the tree (or does not load), a stub module stands at its path in
 * require.cache and is taken away afterwards. Sheets are the harness fakes:
 * no credentials, no network, no database.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { execFileSync } = require('child_process');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { createFakeBot } = require('../../helpers/fakeBot');

/* ── the store seam ─────────────────────────────────────────────────── */

const REPO_FILE = path.join(SRC, 'repositories', 'shopTagsRepository.js');
const REPO_FUNCTIONS = ['available', 'snapshotRows', 'everSent'];

/**
 * The module object the snapshot is handed for `../repositories/shopTagsRepository`:
 * the real one when it is in the tree and loads; else a stub module put into
 * require.cache for that path (the resolver is told the path, since no file is there).
 */
function repositorySeam() {
  if (fs.existsSync(REPO_FILE)) {
    try { return { repo: require(REPO_FILE), real: true, remove() {} }; } catch (_) { /* in the tree, but it does not load yet: the stub stands in */ }
  }
  const previous = require.cache[REPO_FILE];
  const stub = new Module(REPO_FILE, module);
  stub.filename = REPO_FILE;
  stub.loaded = true;
  stub.exports = {};
  require.cache[REPO_FILE] = stub;
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function resolveWithStub(request, parent, ...rest) {
    if (parent && parent.filename && /^\.{1,2}[\\/]/.test(String(request))) {
      const abs = path.resolve(path.dirname(parent.filename), request);
      if (abs === REPO_FILE || `${abs}.js` === REPO_FILE) return REPO_FILE;
    }
    return resolve.call(this, request, parent, ...rest);
  };
  return {
    repo: stub.exports,
    real: false,
    remove() {
      Module._resolveFilename = resolve;
      if (previous) require.cache[REPO_FILE] = previous; else delete require.cache[REPO_FILE];
    },
  };
}

const seam = repositorySeam();
const repo = seam.repo;
const REPO_ORIGINAL = Object.fromEntries(REPO_FUNCTIONS.map((k) => [k, repo[k]]));
function restoreRepo() {
  for (const k of REPO_FUNCTIONS) {
    if (REPO_ORIGINAL[k] === undefined) delete repo[k]; else repo[k] = REPO_ORIGINAL[k];
  }
}

/** What the stubbed store answers in a test. */
let store;
function freshStore() {
  return { available: true, rows: [], ever: 0, asked: [], availableAsked: 0, everAsked: 0, failSnapshot: null, failEver: null, hold: null };
}
function stubRepo() {
  repo.available = () => { store.availableAsked += 1; return store.available; };
  repo.snapshotRows = async (opts) => {
    store.asked.push(opts);
    if (store.hold) await store.hold;
    if (store.failSnapshot) { const e = store.failSnapshot; store.failSnapshot = null; throw e; }
    return typeof store.rows === 'function' ? store.rows() : store.rows;
  };
  repo.everSent = async () => {
    store.everAsked += 1;
    if (store.failEver) { const e = store.failEver; store.failEver = null; throw e; }
    return store.ever;
  };
}

/* ── the sheets ─────────────────────────────────────────────────────── */

const USERS_HEADER = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'];
const USERS = [
  USERS_HEADER,
  ['777', 'Krishna', 'admin', '', 'full', 'active', '', 'Admin', '', '', ''],
  ['4242', 'Abdul', 'employee', '', 'basic', 'active', '', 'Sales', 'Lagos', '', ''],
];
const SETTINGS_HEADER = ['Key', 'Value', 'UpdatedAt'];

const fake = createFakeSheets({ Settings: [SETTINGS_HEADER], Users: USERS });
const writes = [];       // every replaceTab call
const reads = [];        // every readRange call, as `Tab!range`
let failWrite = null;    // the next replaceTab throws this
let holdWrite = null;    // the next replaceTab is answered only when this is
let failReadOf = null;   // a tab whose next read throws
const realReplace = fake.replaceTab.bind(fake);
fake.replaceTab = async (sheet, rows) => {
  writes.push({ sheet, rows: rows.map((r) => [...r]) });
  if (failWrite) { const e = failWrite; failWrite = null; throw e; }
  if (holdWrite) { const held = holdWrite; holdWrite = null; await held; }
  return realReplace(sheet, rows);
};
const realRead = fake.readRange.bind(fake);
fake.readRange = async (sheet, range) => {
  reads.push(`${sheet}!${range}`);
  if (failReadOf === sheet) { failReadOf = null; throw new Error('read refused (test)'); }
  return realRead(sheet, range);
};
const restoreSheets = installFakeSheets(fake); // binds the wrappers above

const logger = require(path.join(SRC, 'utils/logger'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const sheet = require(path.join(SRC, 'services/shopTagSheet'));

const { HEADERS, SHEET } = sheet;
const { state } = sheet._internals;

/** Every log line of the process, as the real logger hands it to its sinks. */
const logged = [];
const removeSink = logger.addSink((line) => { logged.push(line); });
const warns = () => logged.filter((l) => l.level === 'WARN' && l.msg.startsWith('shopTagSheet:')).map((l) => l.msg);

const NOTICE = '🏪 The ShopTags tab was NOT rewritten: the database answers with no shop tags at all, and the tab still holds rows. Check the database before anything else.';
const NOW = new Date('2026-12-31T09:41:00.000Z'); // 10:41 in Lagos
const WRITTEN = '31-Dec-2026 10:41';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const settle = () => new Promise((r) => { setImmediate(r); });
async function waitFor(cond, what, ms = 2000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) assert.fail(`timed out waiting for ${what}`);
    await sleep(2);
  }
}
const tabNow = () => (fake._store.get(SHEET) || []).map((r) => [...r]);
const setSettings = (...rows) => { fake._store.set('Settings', [SETTINGS_HEADER, ...rows]); settingsRepository.invalidateCache(); };
const toldTo = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => `${c.args.chatId}|${c.args.text}`);

/** Three sent tags as the store's snapshotRows gives them (no position). */
const ROWS = () => [
  { id: 42, status: 'approved', customerId: 'CUS-0007', customerName: 'Bello Fabrics', shopName: null, placeName: 'Kwari shop',
    categories: ['Cashmere', 'Senator'], hint: ['Cashmere'], by: '4242', at: '2026-12-30T08:05:00.000Z', sentAt: '2026-12-30T08:09:30.000Z',
    decidedBy: '777', decidedAt: '2026-12-30T23:30:00.000Z', reason: null, nearM: 12, nearId: 31 },
  { id: 43, status: 'waiting', customerId: null, customerName: null, shopName: 'Blue gate, Kwari', placeName: null,
    categories: [], hint: [], by: '4343', at: '2026-12-31T09:00:00.000Z', sentAt: '2026-12-31T09:02:00.000Z',
    decidedBy: null, decidedAt: null, reason: null, nearM: null, nearId: null },
  { id: 12345, status: 'rejected', customerId: '0746', customerName: 'Sani & Sons', shopName: null, placeName: null,
    categories: [], hint: ['Chinos', 'TR'], by: '4242', at: '2026-12-29T12:00:00.000Z', sentAt: '2026-12-29T12:01:00.000Z',
    decidedBy: '888', decidedAt: '2026-12-29T13:15:00.000Z', reason: 'Wrong customer', nearM: null, nearId: null },
];
const NAMES = { 4242: 'Abdul', 777: 'Krishna' };
const nameOf = (id) => NAMES[id] || '';
const TABLE = () => [
  [...HEADERS],
  ['T-0042', 'approved', 'CUS-0007', 'Bello Fabrics', '', 'Kwari shop', 'Cashmere, Senator', 'Cashmere', 'Abdul (4242)', '30-Dec-2026 09:05', '30-Dec-2026 09:09', 'Krishna (777)', '31-Dec-2026 00:30', '', '12 m · T-0031', WRITTEN, '', ''],
  ['T-0043', 'waiting', '', '', 'Blue gate, Kwari', '', '', '', '4343', '31-Dec-2026 10:00', '31-Dec-2026 10:02', '', '', '', '', WRITTEN, '', ''],
  ['T-12345', 'rejected', '0746', 'Sani & Sons', '', '', '', 'Chinos, TR', 'Abdul (4242)', '29-Dec-2026 13:00', '29-Dec-2026 13:01', '888', '29-Dec-2026 14:15', 'Wrong customer', '', WRITTEN, '', ''],
];

let bot;
test.beforeEach(() => {
  sheet._internals.reset();
  store = freshStore();
  stubRepo();
  fake._store.set('Settings', [SETTINGS_HEADER]);
  fake._store.set('Users', USERS.map((r) => [...r]));
  fake._store.delete(SHEET);
  writes.length = 0;
  reads.length = 0;
  logged.length = 0;
  failWrite = null;
  holdWrite = null;
  failReadOf = null;
  settingsRepository.invalidateCache();
  usersRepository.invalidateCache();
  approvalCards._resetNameCacheForTests();
  bot = createFakeBot();
  adminNotice.bind(bot);
});
test.afterEach(() => {
  sheet._internals.reset();
  restoreRepo();
});
test.after(() => {
  adminNotice.bind(null);
  removeSink();
  restoreSheets();
  seam.remove();
});

/* ── 1. the tab's shape ─────────────────────────────────────────────── */

test('the header: eighteen names, no position among them, and the list the tab is registered with', () => {
  assert.equal(SHEET, 'ShopTags');
  assert.deepEqual([...HEADERS], ['tag', 'status', 'customer_id', 'customer', 'shop_name', 'place_name', 'categories',
    'tagger_ticks', 'tagged_by', 'tagged_at', 'sent_at', 'decided_by', 'decided_at', 'reason', 'near', 'written_at', 'removed_by', 'removed_at']);
  assert.ok(!HEADERS.some((h) => /lat|lng|lon|position|accuracy|coord/i.test(h)), 'no column could hold a position');
  assert.ok(Object.isFrozen(HEADERS), 'the list cannot be changed by a caller');
  const schemaMapper = require(path.join(SRC, 'services/schemaMapper'));
  assert.ok(schemaMapper.REQUIRED_SHEETS.ShopTags, 'the tab is registered, so the bootstrap makes it');
  assert.equal(schemaMapper.REQUIRED_SHEETS.ShopTags.headers, HEADERS, 'the bootstrap and the writer use the SAME list');
  assert.equal(sheet.DELAY_MS, 60000);
});

test('loading the module loads the logger and nothing else (schemaMapper requires it at boot)', () => {
  const source = fs.readFileSync(path.join(SRC, 'services/shopTagSheet.js'), 'utf8');
  // every require() that is not indented sits at the top level: there is one, the logger
  const top = source.split('\n').filter((l) => /^\S.*\brequire\(/.test(l));
  assert.deepEqual(top, ["const logger = require('../utils/logger');"]);
  // and in a fresh process: with the logger loaded, loading the module adds the module itself and nothing more
  const script = [
    "const path = require('path');",
    `const SRC = ${JSON.stringify(SRC)};`,
    "require(path.join(SRC, 'utils/logger'));",
    'const before = new Set(Object.keys(require.cache));',
    "require(path.join(SRC, 'services/shopTagSheet'));",
    "const added = Object.keys(require.cache).filter((f) => !before.has(f)).map((f) => path.relative(SRC, f).split(path.sep).join('/'));",
    'process.stdout.write(JSON.stringify(added));',
  ].join('\n');
  const added = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
  assert.deepEqual(added, ['services/shopTagSheet.js']);
});

/* ── 2. build ───────────────────────────────────────────────────────── */

test('build: row 1 is the header, then one row a tag in the order given, every column as the contract words it', () => {
  assert.deepEqual(sheet.build(ROWS(), nameOf, NOW), TABLE());
  assert.equal(sheet._internals.build, sheet.build);
});

test('build: the times are Lagos wall-clock times (23:30 UTC is already the next day)', () => {
  const [, row] = sheet.build([{ id: 1, at: '2026-12-31T23:30:00.000Z', sentAt: '2026-12-31T22:59:59.000Z', decidedAt: new Date('2027-01-01T00:00:00.000Z') }], nameOf, '2026-12-31T23:00:00.000Z');
  assert.equal(row[9], '01-Jan-2027 00:30');
  assert.equal(row[10], '31-Dec-2026 23:59');
  assert.equal(row[12], '01-Jan-2027 01:00');
  assert.equal(row[15], '01-Jan-2027 00:00', 'written_at takes an ISO string as well as a Date');
});

test('build: a tag with nothing decided, no customer and no name leaves those cells empty (never a dash, never "null")', () => {
  const [, row] = sheet.build([{ id: 7, status: 'waiting', by: '4343', at: '2026-12-31T09:00:00.000Z', sentAt: '2026-12-31T09:02:00.000Z' }], nameOf, NOW);
  assert.deepEqual(row, ['T-0007', 'waiting', '', '', '', '', '', '', '4343', '31-Dec-2026 10:00', '31-Dec-2026 10:02', '', '', '', '', WRITTEN, '', '']);
});

test('build and flush: a removed place keeps who approved it, and names who removed it and when in the two last columns', async () => {
  const gone = { id: 44, status: 'removed', customerId: 'CUS-0007', customerName: 'Bello Fabrics', shopName: null, placeName: null,
    categories: ['TR'], hint: [], by: '4242', at: '2026-12-28T08:00:00.000Z', sentAt: '2026-12-28T08:01:00.000Z',
    decidedBy: '888', decidedAt: '2026-12-28T09:00:00.000Z', removedBy: '777', removedAt: '2026-12-30T17:20:00.000Z', reason: 'Shop closed', nearM: null, nearId: null };
  const row = ['T-0044', 'removed', 'CUS-0007', 'Bello Fabrics', '', '', 'TR', '', 'Abdul (4242)', '28-Dec-2026 09:00', '28-Dec-2026 09:01', '888', '28-Dec-2026 10:00', 'Shop closed', '', WRITTEN, 'Krishna (777)', '30-Dec-2026 18:20'];
  assert.deepEqual(sheet.build([gone], nameOf, NOW)[1], row);
  store.rows = [gone];
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 1 });
  assert.deepEqual(writes[0].rows[1], row, 'the one who removed it is looked up too, although they appear nowhere else');
});

test('build: every cell is a STRING, whatever the store hands over (ids and codes must stay text on the sheet)', () => {
  const table = sheet.build([
    { id: 5, status: 'approved', customerId: 746, customerName: 12, shopName: 0, placeName: 3, categories: [1, 'Two', null, ''], hint: 'Cashmere',
      by: 4242, at: Date.UTC(2026, 11, 31, 9, 0), sentAt: new Date('2026-12-31T09:02:00.000Z'), decidedBy: 777, decidedAt: '2026-12-31T09:30:00.000Z', reason: 404, nearM: 12.4, nearId: 31 },
  ], nameOf, NOW);
  for (const row of table) {
    assert.equal(row.length, HEADERS.length);
    for (const cell of row) assert.equal(typeof cell, 'string', JSON.stringify(row));
  }
  assert.deepEqual(table[1], ['T-0005', 'approved', '746', '12', '0', '3', '1, Two', 'Cashmere', 'Abdul (4242)', '31-Dec-2026 10:00', '31-Dec-2026 10:02', 'Krishna (777)', '31-Dec-2026 10:30', '404', '12 m · T-0031', WRITTEN, '', '']);
});

test('build: the tag is T- and the id padded to four digits; a longer id is not cut', () => {
  const tags = sheet.build([{ id: 1 }, { id: 42 }, { id: 9999 }, { id: 10000 }, { id: '123456789' }], nameOf, NOW).slice(1).map((r) => r[0]);
  assert.deepEqual(tags, ['T-0001', 'T-0042', 'T-9999', 'T-10000', 'T-123456789']);
});

test('build: the near column is "12 m · T-0031" only when the row names a near tag', () => {
  const near = (row) => sheet.build([{ id: 1, ...row }], nameOf, NOW)[1][14];
  assert.equal(near({ nearM: 12, nearId: 31 }), '12 m · T-0031');
  assert.equal(near({ nearM: 0, nearId: 31 }), '0 m · T-0031');
  assert.equal(near({ nearM: 49.6, nearId: 12345 }), '50 m · T-12345', 'a whole metre; a longer id is not cut');
  assert.equal(near({ nearM: null, nearId: 31 }), 'T-0031', 'a near tag with no distance is still named');
  assert.equal(near({ nearM: 12, nearId: null }), '', 'a distance to nothing is nothing');
  assert.equal(near({}), '');
});

test('build: a person is "Name (id)" when a name is known, else the id, and nothing for nobody', () => {
  const who = (by, names) => sheet.build([{ id: 1, by, decidedBy: by }], names, NOW)[1];
  assert.equal(who('4242', nameOf)[8], 'Abdul (4242)');
  assert.equal(who('4242', nameOf)[11], 'Abdul (4242)');
  assert.equal(who('999', nameOf)[8], '999', 'no name: the id alone');
  assert.equal(who(null, nameOf)[8], '');
  assert.equal(who('', nameOf)[11], '');
  assert.equal(who('4242', undefined)[8], '4242', 'no name function: the id alone');
  assert.equal(who('4242', () => { throw new Error('names are down'); })[8], '4242', 'a name function that throws never fails the tab');
  assert.equal(who('4242', () => '  ')[8], '4242');
});

test('build: written_at is the same on every row, and empty when no time was given; build reads no clock', () => {
  const a = sheet.build(ROWS(), nameOf, NOW);
  assert.deepEqual([...new Set(a.slice(1).map((r) => r[15]))], [WRITTEN]);
  const b = sheet.build(ROWS(), nameOf);
  assert.deepEqual([...new Set(b.slice(1).map((r) => r[15]))], ['']);
  assert.deepEqual(sheet.build(ROWS(), nameOf, NOW), a, 'the same input gives the same tab');
});

test('build: no rows is the header alone; the header row is a copy; junk entries are passed over', () => {
  for (const none of [[], null, undefined, 'rows']) assert.deepEqual(sheet.build(none, nameOf, NOW), [[...HEADERS]]);
  const table = sheet.build([], nameOf, NOW);
  assert.notEqual(table[0], HEADERS);
  table[0][0] = 'changed';
  assert.equal(HEADERS[0], 'tag');
  assert.deepEqual(sheet.build([null, undefined, 7, 'x', { id: 2, status: 'waiting' }], nameOf, NOW).map((r) => r[0]), ['tag', 'T-0002']);
  assert.equal(sheet.build([{ status: 'waiting' }], nameOf, NOW)[1][0], 'T-?', 'column A of a data row is never empty: the guard reads it');
});

test('build: NO latitude or longitude can reach a cell, whatever else a row carries', () => {
  const LAT = 6.524379;
  const LNG = 3.379206;
  const rows = ROWS().map((r) => ({
    ...r,
    lat: LAT, lng: LNG, latitude: String(LAT), longitude: LNG, lon: LNG, accuracy: 17.25, accuracy_m: 17.25,
    position: { lat: LAT, lng: LNG }, location: { latitude: LAT, longitude: LNG }, coords: [LAT, LNG], ui: { lat: LAT }, tg_message_id: 918273,
  }));
  const table = sheet.build(rows, nameOf, NOW);
  assert.deepEqual(table, TABLE(), 'exactly the tab of the same rows without those fields');
  const flat = JSON.stringify(table);
  for (const digits of ['6.524379', '3.379206', '6.52', '3.37', '17.25', '918273']) assert.ok(!flat.includes(digits), digits);
});

/* ── 3. flush ───────────────────────────────────────────────────────── */

test('flush: the header and every row in ONE whole-tab write; the people are named from the Users sheet', async () => {
  fake._store.set(SHEET, [[...HEADERS], ['T-0001', 'waiting'], ['T-0002', 'waiting'], ['T-0003', 'waiting'], ['T-0004', 'waiting'], ['T-0005', 'waiting']]);
  store.rows = ROWS();
  assert.equal(sheet.lastWrite(), null);
  sheet.markDirty();
  const out = await sheet.flush({ now: NOW });
  assert.deepEqual(out, { wrote: 3 });
  assert.equal(writes.length, 1, 'ONE replaceTab');
  assert.equal(writes[0].sheet, 'ShopTags');
  assert.deepEqual(writes[0].rows, TABLE(), 'Abdul and Krishna are on the Users sheet; 4343 and 888 are not, so their ids stand alone');
  assert.deepEqual(tabNow(), TABLE(), 'the tab is exactly the write: the two rows it used to hold beyond it are gone');
  assert.deepEqual(store.asked, [{ decidedDays: 30, nearM: 50 }], 'the Settings defaults');
  assert.equal(store.everAsked, 0, 'a snapshot with rows needs no second question');
  assert.deepEqual(reads.filter((r) => r.startsWith('ShopTags!')), [], 'the tab itself is never read');
  assert.deepEqual(sheet.lastWrite(), { at: NOW.toISOString(), rows: 3 });
  assert.equal(state().dirty, false);
  assert.deepEqual(warns(), []);
});

test('flush: a shorter snapshot leaves no tail on the tab', async () => {
  store.rows = ROWS();
  sheet.markDirty();
  await sheet.flush({ now: NOW });
  store.rows = ROWS().slice(1, 2);
  sheet.markDirty();
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 1 });
  assert.deepEqual(tabNow(), [TABLE()[0], TABLE()[2]]);
});

test('flush: SHOP_TAG_DECIDED_DAYS and SHOP_TAG_NEAR_M come from Settings; an empty cell is the default, a typed 0 is 0', async () => {
  store.rows = ROWS();
  setSettings(['SHOP_TAG_DECIDED_DAYS', '45', ''], ['SHOP_TAG_NEAR_M', '80.5', '']);
  await sheet.flush({ force: true, now: NOW });
  setSettings(['SHOP_TAG_DECIDED_DAYS', '', ''], ['SHOP_TAG_NEAR_M', '', '']);
  await sheet.flush({ force: true, now: NOW });
  setSettings(['SHOP_TAG_DECIDED_DAYS', '0', ''], ['SHOP_TAG_NEAR_M', '0', '']);
  await sheet.flush({ force: true, now: NOW });
  setSettings(['SHOP_TAG_DECIDED_DAYS', 'a month', ''], ['SHOP_TAG_NEAR_M', '-5', '']);
  await sheet.flush({ force: true, now: NOW });
  setSettings(['SHOP_TAG_DECIDED_DAYS', '99999999', ''], ['SHOP_TAG_NEAR_M', '1e12', '']);
  await sheet.flush({ force: true, now: NOW });
  assert.deepEqual(store.asked, [
    { decidedDays: 45, nearM: 80.5 },
    { decidedDays: 30, nearM: 50 },          // an empty cell is the default, never 0
    { decidedDays: 0, nearM: 0 },            // a typed 0 is 0
    { decidedDays: 30, nearM: 0 },           // words are the default; a number below 0 is 0
    { decidedDays: 100000, nearM: 1e9 },     // never more than the store takes (it would refuse every flush)
  ]);
  for (const o of store.asked) {
    assert.equal(typeof o.decidedDays, 'number');
    assert.equal(typeof o.nearM, 'number');
  }
  assert.equal(writes.length, 5);
});

test('flush: a Settings sheet that cannot be read is the defaults, and the tab is still written', async () => {
  store.rows = ROWS();
  failReadOf = 'Settings';
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 3 });
  assert.deepEqual(store.asked, [{ decidedDays: 30, nearM: 50 }]);
});

test('flush: nothing was marked and it is not forced → skipped as clean, and nothing is asked of anyone', async () => {
  store.rows = ROWS();
  assert.deepEqual(await sheet.flush(), { skipped: 'clean' });
  assert.deepEqual(await sheet.flush({ force: false, now: NOW }), { skipped: 'clean' });
  assert.equal(store.availableAsked, 0);
  assert.deepEqual(store.asked, []);
  assert.deepEqual(reads, []);
  assert.equal(writes.length, 0);
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 3 }, 'forced, it writes without a mark');
});

test('flush: no store → skipped, nothing read or written, and the mark is kept', async () => {
  store.available = false;
  store.rows = ROWS();
  sheet.markDirty();
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'no store' });
  assert.deepEqual(store.asked, []);
  assert.deepEqual(reads, []);
  assert.equal(writes.length, 0);
  assert.equal(state().dirty, true);
  assert.deepEqual(warns(), []);
  store.available = true;
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 3 }, 'once the store is there, the marked tab is written');
});

test('flush never throws, whatever it is handed', async () => {
  store.rows = ROWS();
  assert.deepEqual(await sheet.flush(null), { skipped: 'clean' });
  assert.deepEqual(await sheet.flush({ force: true, now: 'not a time' }), { wrote: 3 });
  assert.match(tabNow()[1][15], /^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2}$/, 'the clock stands in for a time that cannot be read');
  assert.deepEqual(await sheet.flush({ force: true, now: null }), { wrote: 3 });
});

/* ── 4. the empty-database guard ────────────────────────────────────── */

const OLD_TAB = () => [[...HEADERS], ['T-0001', 'approved', 'CUS-0001', 'Bello Fabrics'], ['T-0002', 'waiting', '', '']];

test('the guard: a database with no shop tags at all never rewrites a tab that holds rows; the admins are told', async () => {
  fake._store.set(SHEET, OLD_TAB());
  store.rows = [];
  store.ever = 0;
  sheet.markDirty();
  const out = await sheet.flush({ now: NOW });
  assert.deepEqual(out, { skipped: 'empty database' });
  assert.equal(writes.length, 0, 'NOTHING was written');
  assert.deepEqual(tabNow(), OLD_TAB(), 'the tab is as it was');
  assert.deepEqual(reads.filter((r) => r.startsWith('ShopTags!')), ['ShopTags!A2:A2'], 'the ONE cell the tab is ever read for');
  assert.equal(store.everAsked, 1);
  assert.equal(state().dirty, false, 'not marked any more: the next change marks it again');
  assert.deepEqual(warns(), ['shopTagSheet: the ShopTags tab was NOT rewritten: the database answers with no shop tags at all, and the tab still holds rows']);
  await settle();
  assert.deepEqual(toldTo(bot), [`777|${NOTICE}`, `888|${NOTICE}`], 'every admin, the contract\'s words');
  assert.equal(sheet.lastWrite(), null);
});

test('the guard: the admins are told ONCE a Lagos day, however often it holds; the WARN line is written each time', async () => {
  fake._store.set(SHEET, OLD_TAB());
  for (const now of ['2026-12-31T09:41:00.000Z', '2026-12-31T15:00:00.000Z', '2026-12-31T22:59:00.000Z']) { // 23:59 in Lagos: still the 31st
    assert.deepEqual(await sheet.flush({ force: true, now: new Date(now) }), { skipped: 'empty database' });
    await settle();
  }
  assert.equal(toldTo(bot).length, 2, 'two admins, one message each for the whole day');
  assert.equal(warns().length, 3);
  assert.equal(state().toldDay, '2026-12-31');
  assert.deepEqual(await sheet.flush({ force: true, now: new Date('2026-12-31T23:00:00.000Z') }), { skipped: 'empty database' }); // 00:00 on 1 January in Lagos
  await settle();
  assert.equal(toldTo(bot).length, 4, 'a new Lagos day: told again');
  assert.equal(state().toldDay, '2027-01-01');
  assert.equal(writes.length, 0);
});

test('the guard: a notice that reached nobody is not counted, so the admins are told the next time it holds', async () => {
  fake._store.set(SHEET, OLD_TAB());
  adminNotice.bind(null); // no bot yet: nobody can be messaged
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { skipped: 'empty database' });
  await settle();
  assert.equal(state().toldDay, '', 'the day was given back');
  const failing = createFakeBot();
  failing.sendMessage = async () => { throw new Error('ETELEGRAM: 403 Forbidden'); };
  adminNotice.bind(failing); // every send fails
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { skipped: 'empty database' });
  await settle();
  assert.equal(state().toldDay, '');
  adminNotice.bind(bot);
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { skipped: 'empty database' });
  await settle();
  assert.deepEqual(toldTo(bot), [`777|${NOTICE}`, `888|${NOTICE}`]);
  assert.equal(state().toldDay, '2026-12-31');
});

test('the guard: the flush does not wait for Telegram', async () => {
  fake._store.set(SHEET, OLD_TAB());
  const slow = createFakeBot();
  let release;
  slow.sendMessage = () => new Promise((r) => { release = r; });
  adminNotice.bind(slow);
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { skipped: 'empty database' });
  assert.equal(state().running, false, 'the flush is over while the message is still on its way');
  release({});
});

test('the guard: an EMPTY tab and an empty database → the header alone is written', async () => {
  for (const before of [undefined, [[...HEADERS]], [[...HEADERS], ['', 'left over']]]) {
    if (before) fake._store.set(SHEET, before); else fake._store.delete(SHEET);
    writes.length = 0;
    assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 0 });
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].rows, [[...HEADERS]]);
    assert.deepEqual(tabNow(), [[...HEADERS]]);
  }
  assert.equal(toldTo(bot).length, 0);
  assert.deepEqual(warns(), []);
  assert.deepEqual(sheet.lastWrite(), { at: NOW.toISOString(), rows: 0 });
});

test('the guard: tags WERE sent and none is in the window any more → the tab is emptied to its header, and is not read', async () => {
  fake._store.set(SHEET, OLD_TAB());
  store.rows = [];
  store.ever = 7;
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 0 });
  assert.deepEqual(tabNow(), [[...HEADERS]]);
  assert.deepEqual(reads.filter((r) => r.startsWith('ShopTags!')), []);
  assert.equal(toldTo(bot).length, 0);
});

test('the guard: only a count above zero may empty the tab (an answer that is no number protects it)', async () => {
  for (const ever of [undefined, null, 'none', NaN, '0', -1]) {
    fake._store.set(SHEET, OLD_TAB());
    store.rows = [];
    store.ever = ever;
    assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { skipped: 'empty database' }, String(ever));
    assert.deepEqual(tabNow(), OLD_TAB());
  }
  store.ever = '3'; // a count that arrives as text is still a count
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 0 });
});

test('the guard: when the one cell cannot be read, nothing is written and the mark is kept', async () => {
  fake._store.set(SHEET, OLD_TAB());
  sheet.markDirty();
  failReadOf = SHEET;
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  assert.equal(writes.length, 0);
  assert.deepEqual(tabNow(), OLD_TAB());
  assert.equal(state().dirty, true);
  assert.deepEqual(warns(), ['shopTagSheet: read refused (test)']);
});

/* ── 5. failures ────────────────────────────────────────────────────── */

test('a failing store: one WARN line with the repository\'s own message, the mark is kept, and the next flush writes', async () => {
  fake._store.set(SHEET, OLD_TAB());
  store.rows = ROWS();
  store.failSnapshot = Object.assign(new Error('shop tags: read_failed 57014'), { name: 'ShopTagError', kind: 'read_failed', code: '57014', constraint: '', down: false });
  sheet.markDirty();
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  assert.equal(writes.length, 0);
  assert.deepEqual(tabNow(), OLD_TAB(), 'the tab is as it was');
  assert.equal(state().dirty, true, 'still marked');
  assert.deepEqual(warns(), ['shopTagSheet: shop tags: read_failed 57014']);
  assert.equal(sheet.lastWrite(), null);
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 3 }, 'the next flush repairs it');
  assert.deepEqual(tabNow(), TABLE());
  assert.equal(state().dirty, false);
});

test('a failing count of sent tags, and a store that answers with no list, fail the same way', async () => {
  fake._store.set(SHEET, OLD_TAB());
  sheet.markDirty();
  store.failEver = Object.assign(new Error('shop tags: read_failed'), { name: 'ShopTagError' });
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  store.rows = () => null;
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  store.rows = () => ({ rows: [] });
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  assert.equal(writes.length, 0);
  assert.deepEqual(tabNow(), OLD_TAB());
  assert.equal(state().dirty, true);
  assert.deepEqual(warns(), ['shopTagSheet: shop tags: read_failed', 'shopTagSheet: the store answered with no list of rows'], 'the same cause is logged once an hour');
});

const REFUSED = 'You are trying to edit a protected cell or object.';
const STUCK = '🏪 The ShopTags tab could not be updated for an hour, so it may show an old picture. The shop tags themselves are safe. If the tab is protected, allow the bot\'s account to edit it.';

test('Google refuses the tab for good: one line an hour in the log, and after twelve refusals the admins are told once a day', async () => {
  store.rows = ROWS();
  sheet.markDirty();
  const refused = async (now = NOW) => { failWrite = new Error(REFUSED); assert.deepEqual(await sheet.flush({ now }), { skipped: 'failed' }); await settle(); };
  for (let i = 0; i < 11; i += 1) await refused();
  assert.deepEqual(warns(), [`shopTagSheet: ${REFUSED}`]);
  assert.deepEqual(toldTo(bot), []);
  await refused(); await refused();
  assert.deepEqual(toldTo(bot), [`777|${STUCK}`, `888|${STUCK}`]);
  sheet._internals.age(61 * 60 * 1000);
  await refused(new Date(NOW.getTime() + 24 * 3600 * 1000));
  assert.equal(warns().length, 2, 'an hour later the line is written again');
  assert.equal(toldTo(bot).length, 4, 'and on the next day the admins are told again');
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 3 });
  sheet.markDirty();
  await refused();
  assert.equal(toldTo(bot).length, 4, 'a write that went through starts the count again');
  assert.equal(warns().length, 3);
});

test('a database that cannot be read is not a refusal of the tab: the admins are not told to look at the tab', async () => {
  sheet.markDirty();
  for (let i = 0; i < 15; i += 1) {
    store.failSnapshot = Object.assign(new Error('shop tags: unavailable'), { name: 'ShopTagError' });
    assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  }
  await settle();
  assert.deepEqual(toldTo(bot), []);
});

test('a rewrite Google never answers is given up after ten minutes: the next one writes; if the old one ends after all, the tab is written once more', async () => {
  store.rows = ROWS();
  sheet.markDirty();
  let answer;
  holdWrite = new Promise((resolve) => { answer = resolve; });
  const old = sheet.flush({ now: NOW });
  await waitFor(() => writes.length === 1, 'the write to be under way');
  sheet._internals.age(9 * 60 * 1000);
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'running' });
  sheet._internals.age(2 * 60 * 1000);
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 3 });
  assert.deepEqual(tabNow(), TABLE());
  assert.deepEqual([state().dirty, state().running], [false, false]);
  assert.deepEqual(warns(), ['shopTagSheet: an earlier rewrite of the tab was never answered; it is given up']);
  answer();
  await old;
  assert.deepEqual([state().dirty, state().running], [true, false], 'its older picture may stand there now');
});

test('a failing write: the tab keeps what it held, the mark is kept, and the next flush writes', async () => {
  fake._store.set(SHEET, OLD_TAB());
  store.rows = ROWS();
  failWrite = Object.assign(new Error('The service is currently unavailable.'), { code: 503 });
  sheet.markDirty();
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  assert.equal(writes.length, 1, 'it was tried once');
  assert.deepEqual(tabNow(), OLD_TAB());
  assert.equal(state().dirty, true);
  assert.equal(sheet.lastWrite(), null);
  assert.deepEqual(warns(), ['shopTagSheet: The service is currently unavailable.']);
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 3 });
  assert.deepEqual(tabNow(), TABLE());
  assert.equal(state().dirty, false);
});

test('the tab is not in the workbook (never made at a start, or deleted by hand): it is made and written', async () => {
  const MISSING = [`Sheet "${SHEET}" was not found in the workbook`, `Unable to parse range: ${SHEET}!A1:P4`];
  for (const words of MISSING) {
    sheet._internals.reset();
    fake._store.delete(SHEET);
    writes.length = 0;
    store.rows = ROWS();
    store.ever = 3;
    failWrite = new Error(words);
    const made = [];
    const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
    const add = sheetsClient.addSheet;
    sheetsClient.addSheet = async (name) => { made.push([name, writes.length]); return add(name); };
    try { assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 3 }, words); } finally { sheetsClient.addSheet = add; }
    assert.deepEqual([made, writes.length, tabNow()], [[[SHEET, 1]], 2, TABLE()], words);
  }
  // no tag was ever sent, and the cell the guard asks for is in no tab: nothing to protect
  sheet._internals.reset();
  fake._store.delete(SHEET);
  store.rows = [];
  store.ever = 0;
  const real = fake.readRange;
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  const bound = sheetsClient.readRange;
  sheetsClient.readRange = async (name, range) => { if (name === SHEET) throw new Error(MISSING[1]); return real(name, range); };
  try { assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 0 }); } finally { sheetsClient.readRange = bound; }
  assert.deepEqual(tabNow(), [[...HEADERS]]);
  // any other refusal is still a failure: no second tab, and the mark is kept
  store.rows = ROWS();
  store.ever = 3;
  writes.length = 0;
  failWrite = new Error('Quota exceeded');
  assert.deepEqual([await sheet.flush({ force: true, now: NOW }), writes.length], [{ skipped: 'failed' }, 1]);
});

test('a failed flush prints ONE line, the message only: no value of a row, and nothing else the error carries', async () => {
  store.rows = ROWS();
  // An error that is NOT the repository's own, thrown while the store is read, quoting a position:
  store.failSnapshot = Object.assign(new Error('invalid input syntax for type double precision: "6.524379, 3.379206"\nsecond line 6.524379'), {
    code: '22P02', detail: 'Failing row contains (42, 6.524379, 3.379206, 17.25).', where: 'lat 6.524379', hint: 'lng 3.379206',
  });
  sheet.markDirty();
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  assert.deepEqual(warns(), ['shopTagSheet: invalid input syntax for type double precision: "#.######, #.######"'], 'every digit masked, one line');
  const everything = logged.map((l) => l.msg).join('\n');
  for (const digits of ['6.524379', '3.379206', '17.25', 'Failing row']) assert.ok(!everything.includes(digits), digits);
  // A Sheets error never held a row: its message is printed as it is.
  logged.length = 0;
  failWrite = new Error('Invalid requests[0].updateCells: GridRange exceeds grid limits: max rows 1000');
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'failed' });
  assert.deepEqual(warns(), ['shopTagSheet: Invalid requests[0].updateCells: GridRange exceeds grid limits: max rows 1000']);
});

test('names are decoration: when nobody can be named, the ids stand alone and the tab is still written', async () => {
  store.rows = ROWS();
  const real = approvalCards.lookupUser;
  approvalCards.lookupUser = async () => { throw new Error('names are down'); };
  try {
    assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { wrote: 3 });
  } finally { approvalCards.lookupUser = real; }
  assert.deepEqual(tabNow().slice(1).map((r) => [r[8], r[11]]), [['4242', '777'], ['4343', ''], ['4242', '888']]);
  assert.deepEqual(warns(), []);
});

test('each person is looked up once, with no bot (Telegram is not asked for a snapshot)', async () => {
  store.rows = ROWS();
  const real = approvalCards.lookupUser;
  const asked = [];
  approvalCards.lookupUser = async (...args) => { asked.push(args); return real(...args); };
  try { await sheet.flush({ force: true, now: NOW }); } finally { approvalCards.lookupUser = real; }
  assert.deepEqual(asked, [['4242'], ['777'], ['4343'], ['888']]);
});

/* ── 6. the mark, the timer, one flush at a time ────────────────────── */

test('markDirty arms ONE timer, however often it is called; the timer rewrites the tab once', async () => {
  store.rows = ROWS();
  assert.deepEqual(state(), { dirty: false, armed: false, running: false, marks: 0, timers: 0, delayMs: 60000, toldDay: '' });
  assert.equal(sheet._internals.setDelay(5), 5);
  assert.equal(sheet.markDirty(), undefined, 'synchronous, and it answers nothing');
  sheet.markDirty();
  sheet.markDirty();
  assert.equal(state().timers, 1, 'ONE timer for three marks');
  assert.equal(state().armed, true);
  assert.equal(state().dirty, true);
  assert.equal(writes.length, 0, 'nothing is written at the mark itself');
  await waitFor(() => writes.length === 1 && !state().running, 'the timer\'s write');
  await sleep(30);
  assert.equal(writes.length, 1, 'ONE write');
  assert.equal(state().timers, 1);
  assert.equal(state().armed, false);
  assert.equal(state().dirty, false);
  assert.equal(tabNow().length, 4);
  sheet.markDirty();
  assert.equal(state().timers, 2, 'a mark after the timer fired arms the next one');
  await waitFor(() => writes.length === 2 && !state().running, 'the second write');
});

test('markDirty never throws, and the timer waits DELAY_MS unless a test says otherwise', () => {
  const realSetTimeout = global.setTimeout;
  const waits = [];
  global.setTimeout = (fn, ms) => { waits.push(ms); return { unref() { waits.push('unref'); } }; };
  try {
    sheet.markDirty();
    sheet.markDirty();
  } finally { global.setTimeout = realSetTimeout; }
  assert.deepEqual(waits, [60000, 'unref'], 'one timer of a minute, and it does not keep the process alive');
  sheet._internals.reset();
  global.setTimeout = () => { throw new Error('no timers today'); };
  try { assert.doesNotThrow(() => sheet.markDirty()); } finally { global.setTimeout = realSetTimeout; }
  assert.equal(state().dirty, true, 'the mark is kept all the same');
  assert.equal(sheet._internals.setDelay(), 60000);
  assert.equal(sheet._internals.setDelay('soon'), 60000);
});

test('two flushes at once: the second is skipped as running, the tab stays marked, and ONE write is made', async () => {
  store.rows = ROWS();
  let release;
  store.hold = new Promise((r) => { release = r; });
  sheet.markDirty();
  const first = sheet.flush({ now: NOW });
  assert.equal(state().running, true);
  assert.deepEqual(await sheet.flush({ now: NOW }), { skipped: 'running' });
  assert.deepEqual(await sheet.flush({ force: true, now: NOW }), { skipped: 'running' }, 'forced or not');
  assert.equal(state().dirty, true, 'the tab stays marked while the first one runs');
  assert.equal(writes.length, 0);
  release();
  assert.deepEqual(await first, { wrote: 3 });
  assert.equal(writes.length, 1);
  assert.equal(store.asked.length, 1, 'the store was read once');
  assert.equal(state().running, false);
  assert.equal(state().dirty, false);
});

test('a mark that arrives WHILE a flush runs is kept: the tab is written again afterwards', async () => {
  store.rows = ROWS();
  let release;
  store.hold = new Promise((r) => { release = r; });
  sheet.markDirty();
  const first = sheet.flush({ now: NOW });
  sheet.markDirty(); // a tag changed after the rows were asked for
  release();
  assert.deepEqual(await first, { wrote: 3 });
  assert.equal(state().dirty, true, 'the write may not hold that change');
  store.hold = null;
  assert.deepEqual(await sheet.flush({ now: NOW }), { wrote: 3 });
  assert.equal(state().dirty, false);
  assert.equal(writes.length, 2);
});

test('the timer\'s flush that finds another one running comes round again: the mark is not lost', async () => {
  store.rows = ROWS();
  sheet._internals.setDelay(5);
  let release;
  store.hold = new Promise((r) => { release = r; });
  const first = sheet.flush({ force: true, now: NOW }); // a long flush that began BEFORE the mark
  sheet.markDirty();                                    // arms the timer
  await waitFor(() => state().timers >= 2, 'the timer to fire into the running flush and arm again');
  assert.equal(writes.length, 0);
  store.hold = null;
  release();
  assert.deepEqual(await first, { wrote: 3 });
  assert.equal(state().dirty, true, 'the first flush began before the mark, so it does not clear it');
  await waitFor(() => writes.length === 2 && !state().running, 'the timer\'s own write');
  assert.equal(state().dirty, false);
});

test('reset() forgets a flush that is still running: what it does afterwards changes nothing', async () => {
  store.rows = ROWS();
  let release;
  store.hold = new Promise((r) => { release = r; });
  sheet.markDirty();
  const old = sheet.flush({ now: NOW });
  sheet._internals.reset();
  assert.deepEqual(state(), { dirty: false, armed: false, running: false, marks: 0, timers: 0, delayMs: 60000, toldDay: '' });
  sheet.markDirty();
  release();
  await old;
  assert.equal(state().dirty, true, 'the mark made after the reset is not cleared by the older flush');
  assert.equal(sheet.lastWrite(), null);
});

/* ── 7. the seam to the store ───────────────────────────────────────── */

test('the repository in the tree offers the three functions the snapshot reads', (t) => {
  if (!seam.real) { t.skip('src/repositories/shopTagsRepository.js is not in the tree (or does not load) yet: a stub module stood in'); return; }
  for (const k of REPO_FUNCTIONS) assert.equal(typeof REPO_ORIGINAL[k], 'function', `shopTagsRepository.${k}`);
});
