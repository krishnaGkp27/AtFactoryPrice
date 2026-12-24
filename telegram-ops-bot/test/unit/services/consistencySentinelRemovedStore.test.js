'use strict';

/**
 * WH-R1 — Data Health C16: live stock (any row that is not sold) at a
 * warehouse Settings WAREHOUSES_REMOVED marks removed. Pure over the
 * snapshot; an unreadable mark is one line saying the check did not run and
 * never aborts the other checks.
 */

process.env.ADMIN_IDS = '777';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const sentinel = require(path.join(SRC, 'services/consistencySentinel'));
const warehouseRegistry = require(path.join(SRC, 'services/warehouseRegistry'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const baleMovementsRepository = require(path.join(SRC, 'repositories/baleMovementsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const customerEntity = require(path.join(SRC, 'services/customerEntity'));

const { checkRemovedWarehouseStock: c16, readRemovedMark } = sentinel._internals;
const removed = (...names) => ({ ok: true, set: new Set(names.map(warehouseRegistry.key)) });

let n = 10;
/** One Inventory row = one than; a bale of `of` thans is `of` rows sharing pkg. */
function row(pkg, than, { status = 'available', wh = 'Chinos', design = '9006' } = {}) {
  n += 1;
  return { rowIndex: n, packageNo: pkg, thanNo: than, design, shade: '3', yards: 30, status, warehouse: wh, arrivalBatch: 'Dec26', baleUid: `U-${pkg}-${than}-${n}` };
}
const bale = (pkg, count, opts) => Array.from({ length: count }, (_, i) => row(pkg, i + 1, opts));

const TAIL = 'Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore).';

test('nothing removed, or a removed store with no rows at all: no finding', () => {
  const inventory = [...bale('801', 5)];
  assert.deepEqual(c16({ inventory, removed: { ok: true, set: new Set() } }), []);
  assert.deepEqual(c16({ inventory, removed: new Set() }), [], 'a bare Set is read too');
  assert.deepEqual(c16({ inventory, removed: removed('Cashmere') }), [], 'a removed store that holds nothing');
});

test('a removed store with a closed bale and three loose thans on the shelf: one line, in bales and thans', () => {
  n = 10;
  const opened = bale('802', 5).map((r, i) => (i < 2 ? { ...r, status: 'sold' } : r));
  const inventory = [...bale('801', 5), ...opened, ...bale('900', 5, { wh: 'Lagos' })];
  const out = c16({ inventory, removed: removed('Chinos') });
  assert.deepEqual(out, [`Chinos is removed but holds 1B + 3t on the shelf — rows 13, 14, 15, 16, 17, …. ${TAIL}`]);
});

test('every spelling of the store is named; letter case and spaces are one store', () => {
  const inventory = [row('1', 1, { wh: 'CHINOS' }), row('2', 1, { wh: ' chinos ' }), row('3', 1, { wh: 'Chinos' }), row('4', 1, { wh: 'Chinos' })];
  const out = c16({ inventory, removed: removed('chinos') });
  assert.equal(out.length, 1, 'one line for one store');
  assert.match(out[0], /^Chinos \(written "Chinos", "chinos" and "CHINOS"\) is removed but holds 4B on the shelf — rows /);
});

test('only sold rows at a removed store: no finding (history keeps the name)', () => {
  assert.deepEqual(c16({ inventory: bale('5', 3, { status: 'sold' }), removed: removed('Chinos') }), []);
});

test('blank status is on the shelf; in_transit is on the road to it; anything else is named', () => {
  n = 40;
  const inventory = [row('7', 1, { status: '' }), row('8', 1, { status: 'in_transit' }), row('9', 1, { status: 'damaged' })];
  const out = c16({ inventory, removed: removed('Chinos') });
  assert.deepEqual(out, [`Chinos is removed but holds 1B on the shelf · 1B on the road to it · 1 row with an unusual status ("damaged") — rows 41, 42, 43. ${TAIL}`]);
});

test('a store that is NOT removed is never reported, whatever it holds', () => {
  assert.deepEqual(c16({ inventory: [...bale('801', 5, { wh: 'Lagos' })], removed: removed('Chinos') }), []);
});

test('two removed stores: one line each, by name', () => {
  const out = c16({ inventory: [row('1', 1, { wh: 'Zinc store' }), row('2', 1, { wh: 'Chinos' })], removed: removed('Zinc store', 'Chinos') });
  assert.equal(out.length, 2);
  assert.match(out[0], /^Chinos is removed/);
  assert.match(out[1], /^Zinc store is removed/);
});

test('an unreadable mark: one line that says the check did not run, naming no store', () => {
  const out = c16({ inventory: bale('801', 5), removed: { ok: false, why: 'quota' } });
  assert.deepEqual(out, ['The list of removed warehouses (Settings WAREHOUSES_REMOVED) could not be read just now (quota), so this check did not run. Run 🩺 Data Health again in a minute.']);
});

test('readRemovedMark settles: a throwing read is { ok: false, why }', async () => {
  const orig = settingsRepository.getAllStrict;
  settingsRepository.getAllStrict = async () => { throw new Error('quota'); };
  try {
    assert.deepEqual(await readRemovedMark(), { ok: false, why: 'quota' });
    settingsRepository.getAllStrict = async () => ({ WAREHOUSES_REMOVED: 'Chinos, Zinc store' });
    const ok = await readRemovedMark();
    assert.equal(ok.ok, true);
    assert.deepEqual([...ok.set].sort(), ['chinos', 'zinc store']);
  } finally { settingsRepository.getAllStrict = orig; }
});

/** Stubs the three snapshot reads; returns a restore function. */
function stubSnapshot(inventory, settings) {
  const origs = {
    inv: inventoryRepository.getAll, mov: baleMovementsRepository.getAllStrict,
    rows: approvalQueueRepository.getAllWithRowIndex, strict: settingsRepository.getAllStrict,
    set: settingsRepository.getAll, audit: auditLogRepository.append, resolve: customerEntity.resolve,
  };
  inventoryRepository.getAll = async () => inventory;
  baleMovementsRepository.getAllStrict = async () => [];
  approvalQueueRepository.getAllWithRowIndex = async () => [];
  settingsRepository.getAllStrict = settings;
  settingsRepository.getAll = async () => ({});
  auditLogRepository.append = async () => {};
  customerEntity.resolve = async () => ({ name: 'OKSON' });
  return () => {
    inventoryRepository.getAll = origs.inv;
    baleMovementsRepository.getAllStrict = origs.mov;
    approvalQueueRepository.getAllWithRowIndex = origs.rows;
    settingsRepository.getAllStrict = origs.strict;
    settingsRepository.getAll = origs.set;
    auditLogRepository.append = origs.audit;
    customerEntity.resolve = origs.resolve;
  };
}

test('runAll: C16 runs last of sixteen; a throwing mark read does not reject runAll and the others still report', async () => {
  // A C1 drift (a sold row with no sale movement after the log began) beside
  // the unreadable mark: both must be reported.
  const sold = { ...row('869', 1, { status: 'sold', wh: 'IDUMOTA' }), soldTo: 'OKSON', soldDate: '2026-08-05' };
  const restore = stubSnapshot([sold], async () => { throw new Error('quota'); });
  try {
    const out = await sentinel.runAll();
    const ids = out.checks.map((c) => c.id);
    assert.equal(sentinel.CHECK_TOTAL, 16);
    assert.equal(ids.length, 16);
    assert.equal(ids[15], 'C16');
    const byId = Object.fromEntries(out.checks.map((c) => [c.id, c]));
    assert.equal(byId.C16.title, 'No stock at a removed warehouse');
    assert.equal(byId.C16.findings.length, 1);
    assert.match(byId.C16.findings[0], /could not be read just now \(quota\), so this check did not run/);
    assert.equal(byId.C1.findings.length, 1, 'C1 still reports');
    assert.equal(out.totalFindings, 2);
  } finally { restore(); }
});

test('sweep: live stock at a removed store sends one DM that names C16 and the store', async () => {
  const restore = stubSnapshot(bale('801', 5), async () => ({ WAREHOUSES_REMOVED: 'Chinos' }));
  try {
    const sent = [];
    const bot = { sendMessage: async (to, text) => { sent.push({ to: String(to), text }); } };
    const out = await sentinel.sweep(bot);
    assert.equal(out.ok, true);
    assert.equal(out.totalFindings, 1);
    assert.equal(sent.length, 1, 'one DM per admin');
    assert.match(sent[0].text, /⚠️ C16 No stock at a removed warehouse — 1:\n {3}• Chinos is removed but holds 1B on the shelf/);
    assert.match(sent[0].text, /✅ 15 other checks clean/);
  } finally { restore(); }
});
