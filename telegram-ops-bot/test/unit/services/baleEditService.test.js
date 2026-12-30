'use strict';

/**
 * EDB-1 — the plan is pure and the executor is exact: cell updates on the
 * rows that changed, appended rows for new thans (uid generated, intake
 * fields copied), and a refusal when the bale moved since the proposal.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const row = (than, yards, status = 'available', soldTo = '', soldDate = '') => ['6061', 'ST/1321', '', '9043-A', '6', String(than), String(yards), status, 'Kano office',
  '3500', '2026-02-10', soldTo, soldDate, '', '', '', 'fabric', `BAL-20260210-6061-${than}`, '2026-02-10', 'GRN-7', 'A3', 'Feb26', 'Senator'];

const sheets = createFakeSheets({ Inventory: [HEADER, row(1, 60, 'sold', 'Qaribullah', '2026-08-18'), row(2, 30, 'sold', 'Ahmad', '2026-02-27'), row(3, 25), row(4, 24), row(5, 27, 'sold', 'Qaribullah', '2026-08-06')] });
installFakeSheets(sheets);

const svc = require(path.join(SRC, 'services/baleEditService'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const { baleKey } = require(path.join(SRC, 'services/baleIdentity'));
require(path.join(SRC, 'repositories/auditLogRepository')).append = async () => {};

async function bale() {
  inventoryRepository.invalidateCache();
  return (await inventoryRepository.getAll(true)).filter((r) => r.packageNo === '6061');
}

test('buildPlan: yards, header and adds, pure and honest about sold rows', async () => {
  const snap = svc.snapshotOf(await bale());
  assert.equal(snap.length, 5);
  assert.equal(snap[0].thanNo, 1);
  const plan = svc.buildPlan(snap, { yards: { [snap[0].rowIndex]: '30', [snap[2].rowIndex]: 25 }, add: [{ yards: '30' }], header: { design: '9043-A', shade: ' 6 ', indent: 'ST/1321-B' } });
  assert.deepEqual(plan.header, { indent: 'ST/1321-B' }, 'unchanged header values are not changes');
  assert.equal(plan.yardChanges.length, 1, 'a same-value yards edit is not a change');
  assert.equal(plan.yardChanges[0].from, 60);
  assert.equal(plan.yardChanges[0].to, 30);
  assert.equal(plan.yardChanges[0].status, 'sold');
  assert.deepEqual(plan.adds, [{ thanNo: 6, yards: 30 }], 'the next free than number');
  assert.deepEqual(plan.before, { thans: 5, yards: 166 });
  assert.deepEqual(plan.after, { thans: 6, yards: 166 }, '60 → 30 + a new 30 keeps the label total');
  assert.equal(plan.soldYardsChanged, true);
  assert.equal(plan.changeCount, 3);
  assert.equal(svc.buildPlan(snap, {}).changeCount, 0);
  assert.deepEqual(svc.describePlan(plan), ['indent: → ST/1321-B', '#1: 60 → 30 yd (sold → Qaribullah)', '+ #6: 30 yd (new, available)']);
});

test('parseYards accepts what the sheet can hold and nothing else', () => {
  assert.equal(svc.parseYards('30'), 30);
  assert.equal(svc.parseYards('27.55'), 27.6);
  assert.equal(svc.parseYards('1,200'), 1200);
  assert.equal(svc.parseYards('0'), null);
  assert.equal(svc.parseYards('-5'), null);
  assert.equal(svc.parseYards('abc'), null);
  assert.equal(svc.parseYards(String(svc.MAX_YARDS + 1)), null);
});

test('groupPhysical tells two physical bales with one number apart (store + container)', () => {
  const rows = [
    { packageNo: '77', design: 'A', warehouse: 'Kano office', arrivalBatch: 'Feb26', thanNo: 1 },
    { packageNo: '77', design: 'A', warehouse: 'Kano office', arrivalBatch: 'Feb26', thanNo: 2 },
    { packageNo: '77', design: 'B', warehouse: 'IDUMOTA', arrivalBatch: '', thanNo: 1 },
  ];
  assert.equal(svc.groupPhysical(rows).size, 2);
});

test('apply: cells updated on the changed rows, a new than appended with uid + copied intake fields', async () => {
  const rows = await bale();
  const snap = svc.snapshotOf(rows);
  const aj = {
    action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]),
    snapshot: snap, edits: { yards: { [snap[0].rowIndex]: 30 }, add: [{ yards: 30 }], header: {} },
  };
  const r = await svc.apply(aj, '888');
  assert.equal(r.ok, true, r.message);
  assert.equal(r.updated, 1);
  assert.equal(r.appended, 1);
  const sheet = sheets._store.get('Inventory');
  const than1 = sheet.find((x) => x[0] === '6061' && x[5] === '1');
  assert.equal(String(than1[6]), '30', 'yards cell (G) rewritten');
  assert.equal(than1[7], 'sold', 'status untouched');
  assert.equal(than1[11], 'Qaribullah', 'customer untouched');
  assert.ok(than1[15], 'UpdatedAt stamped');
  const than6 = sheet.find((x) => x[0] === '6061' && String(x[5]) === '6');
  assert.ok(than6, 'than 6 appended at the bottom');
  assert.equal(than6[7], 'available');
  assert.equal(String(than6[6]), '30');
  assert.equal(than6[3], '9043-A'); assert.equal(than6[4], '6'); assert.equal(than6[1], 'ST/1321');
  assert.equal(than6[8], 'Kano office'); assert.equal(String(than6[9]), '3500');
  assert.equal(than6[19], 'GRN-7'); assert.equal(than6[21], 'Feb26'); assert.equal(than6[22], 'Senator');
  // ISC-1 R9 — Q (ProductType) and U (bin_location) are retired: the new than
  // does NOT copy the bale-mates' 'fabric' / 'A3'; the cells stay blank.
  assert.equal(than6[16], '', 'Q ProductType never written');
  assert.equal(than6[20], '', 'U bin_location never written');
  assert.match(than6[17], /^BAL-\d{8}-6061-/, 'a generated uid in the bot’s own format');
  assert.equal(sheet.indexOf(than6), sheet.length - 1, 'appended, never inserted');
  const after = await bale();
  assert.equal(after.length, 6);
  assert.equal(after.reduce((s, x) => s + x.yards, 0), 166, 'label total holds');
});

test('apply refuses when the bale moved since the edit was proposed', async () => {
  const rows = await bale();
  const snap = svc.snapshotOf(rows);
  const aj = { action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]), snapshot: snap, edits: { yards: { [snap[2].rowIndex]: 26 } } };
  // Someone sold than 3 in between.
  const sheet = sheets._store.get('Inventory');
  const than3 = sheet.find((x) => x[0] === '6061' && x[5] === '3');
  than3[7] = 'sold'; than3[11] = 'Musa';
  inventoryRepository.invalidateCache();
  const r = await svc.apply(aj, '888');
  assert.equal(r.ok, false);
  assert.match(r.message, /changed since this edit was proposed/);
  assert.match(r.message, /than 3 changed \(available 25 yd → sold 25 yd\)/);
  assert.equal(String(than3[6]), '25', 'nothing written');
});

test('RET-9: a row from before ids that got its id since (a than of the bale was sold and came back) is still the row the edit named', async () => {
  const sheet = sheets._store.get('Inventory');
  await bale();
  sheet.filter((x) => x[0] === '6061').forEach((x) => { x[17] = ''; }); // no ids: each row is read under its place on the sheet
  inventoryRepository.invalidateCache();
  const rows = (await inventoryRepository.getAll()).filter((r) => r.packageNo === '6061');
  const snap = svc.snapshotOf(rows);
  assert.match(String(snap[0].baleUid), /^BAL-LEGACY-/);
  const aj = { action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]), snapshot: snap, edits: { yards: { [snap[2].rowIndex]: 26 } } };
  sheet.find((x) => x[0] === '6061' && x[5] === '1')[17] = 'BAL-20261201-6061-AB12';
  inventoryRepository.invalidateCache();
  const r = await svc.apply(aj, '888');
  assert.equal(r.ok, true, r.message);
  // Another row under that place is not it.
  sheet.find((x) => x[0] === '6061' && x[5] === '2')[17] = 'BAL-20261201-6061-CD34';
  inventoryRepository.invalidateCache();
  const other = await svc.apply({ ...aj, snapshot: snap.map((x, i) => (i === 1 ? { ...x, baleUid: 'BAL-20261201-6061-ZZ99' } : x)) }, '888');
  assert.equal(other.ok, false);
});

/* ── EDB-2: the bale number itself ───────────────────────────────────── */

const AQ_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'];
// row(): one than of a bale. Lagos rows share the Kano bale's received day
// (2026-02-10) — they are thans of the SAME bale sold from Lagos.
const r2 = (pkg, than, yards, status, wh, date = '2026-02-10', design = '9043-A', batch = 'Feb26', soldTo = '') => [pkg, 'ST/1321', '', design, '6', String(than), String(yards), status, wh,
  '3500', date, soldTo, soldTo ? '2026-08-18' : '', '', '', '', '', `BAL-20260210-${pkg}-${than}-${wh.length}`, '2026-02-10', 'GRN-7', '', batch, 'Senator'];
function seed(extraInventory = [], queue = []) {
  sheets._store.set('Inventory', [HEADER,
    r2('6061', 1, 30, 'sold', 'Kano office', '2026-02-10', '9043-A', 'Feb26', 'Qaribullah'),
    r2('6061', 2, 30, 'available', 'Kano office'),
    r2('6061', 3, 25, 'available', 'Kano office'),
    r2('6061', 4, 24, 'sold', 'Lagos', '2026-02-10', '9043-A', 'Feb26', 'Ahmad'),
    r2('6061', 5, 27, 'sold', 'Lagos', '2026-02-10', '9043-A', 'Feb26', 'Ahmad'),
    // ANOTHER bale 6061 of the same design and container, received another day.
    r2('6061', 1, 30, 'available', 'IDUMOTA', '2026-03-01'),
    r2('9006', 1, 30, 'available', 'Lagos', '2026-03-01', '9006', 'Jul26'),
    ...extraInventory]);
  sheets._store.set('ApprovalQueue', [AQ_HEADER, ...queue.map((q) => [q.requestId, '555', JSON.stringify(q.aj), 'x', q.status || 'pending', '2026-12-01T00:00:00Z', ''])]);
  sheets._store.set('BaleMovements', []);
  inventoryRepository.invalidateCache();
}
async function kanoBale() {
  inventoryRepository.invalidateCache();
  return (await inventoryRepository.getAll(true)).filter((r) => r.packageNo === '6061' && r.warehouse === 'Kano office');
}
async function ajFor(edits, extra = {}) {
  const rows = await kanoBale();
  const snap = svc.snapshotOf(rows);
  const all = await inventoryRepository.getAll(true);
  const aj = { action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office', arrivalBatch: 'Feb26', baleKey: baleKey(rows[0]), snapshot: snap, edits: { header: {}, yards: {}, add: [], ...edits }, ...extra };
  const scope = svc.numberScope(all, aj);
  const mine = new Set(snap.map((r) => String(r.rowIndex)));
  aj.numberRows = scope.rows.filter((r) => !mine.has(String(r.rowIndex)))
    .map((r) => ({ rowIndex: r.rowIndex, baleUid: r.baleUid, thanNo: r.thanNo, status: r.status, warehouse: r.warehouse, packageNo: r.packageNo }));
  return aj;
}

test('normaliseNumber: digits only, 2 to 7, # and leading zeros dropped', () => {
  const cases = [['6016', '6016'], [' 6 016 ', '6016'], ['#6016', '6016'], ['06016', '6016'], ['0746', '746'], ['12', '12'], ['1234567', '1234567']];
  for (const [raw, want] of cases) assert.deepEqual(svc.normaliseNumber(raw), { ok: true, value: want }, raw);
  for (const raw of ['', '7', '0', '000', '12345678', 'A6016', '6016a', '60-16', '60.16', '##6016', null]) {
    assert.deepEqual(svc.normaliseNumber(raw), { ok: false }, String(raw));
  }
});

test('buildPlan / describePlan carry the number; 0746 is the bale’s own 746', () => {
  const snap = [{ rowIndex: 2, packageNo: '6061', thanNo: 1, yards: 30, status: 'available', design: 'A', shade: '1', indent: 'X' }];
  const plan = svc.buildPlan(snap, { number: '6016', yards: {}, add: [] });
  assert.deepEqual(plan.number, { from: '6061', to: '6016' });
  assert.equal(plan.changeCount, 1);
  assert.deepEqual(svc.describePlan(plan), ['bale number: 6061 → 6016']);
  const withYards = svc.buildPlan(snap, { number: '6016', yards: { 2: 25 } });
  assert.equal(svc.describePlan(withYards)[0], 'bale number: 6061 → 6016', 'the number line comes first');
  const same = svc.buildPlan([{ ...snap[0], packageNo: '746' }], { number: '0746' });
  assert.equal(same.number, null);
  assert.equal(same.changeCount, 0);
  assert.equal(svc.buildPlan(snap, { number: 'abc' }).number, null, 'an invalid number is no change');
  assert.equal(svc.buildPlan(snap, {}).number, null);
});

test('numberScope: the bale in its store + its thans sold elsewhere on the same day; another bale is left', async () => {
  seed();
  const all = await inventoryRepository.getAll(true);
  const rows = await kanoBale();
  const sc = svc.numberScope(all, { packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]) });
  assert.deepEqual(sc.rows.map((r) => `${r.warehouse}#${r.thanNo}`).sort(), ['Kano office#1', 'Kano office#2', 'Kano office#3', 'Lagos#4', 'Lagos#5']);
  assert.deepEqual(sc.left.map((r) => `${r.warehouse}#${r.thanNo}`), ['IDUMOTA#1']);
});

test('requestNamesBale reads the real request shapes', () => {
  // sale_bundle (bundleSaleService.buildApprovalPayload)
  const sale = { action: 'sale_bundle', warehouse: 'Kano office', items: [{ type: 'than', packageNo: '6061', thanNo: 2, baleUid: 'u', yards: 30, design: '9043-A', shade: '6' }], wholeBales: ['6061'] };
  assert.deepEqual(svc.requestNamesBale(sale, '6061'), { warehouses: ['Kano office'] });
  assert.equal(svc.requestNamesBale(sale, '06061') !== false, true, '0-padded is the same number');
  assert.equal(svc.requestNamesBale(sale, '6016'), false);
  // sell_package / sell_batch (sellBaleFlow: items of type package, warehouse on the item)
  const sell = { action: 'sell_batch', items: [{ type: 'package', packageNo: '6061', warehouse: 'Lagos' }] };
  assert.deepEqual(svc.requestNamesBale(sell, '6061'), { warehouses: ['Lagos'] });
  // return_bundle (returnBundleFlow.buildActionJSON)
  const ret = { action: 'return_bundle', items: [{ packageNo: '6061', thanNo: 4, warehouse: 'Lagos', soldTo: 'Ahmad' }], wholeBales: [], stores: ['Lagos'] };
  assert.deepEqual(svc.requestNamesBale(ret, '6061'), { warehouses: ['Lagos'] });
  // transfer_stock at each stage (transferService)
  assert.ok(svc.requestNamesBale({ action: 'transfer_stock', from: 'Kano office', lines: [{ design: '9043-A', shade: '6', qty: 1, bales: ['6061'] }] }, '6061'));
  assert.ok(svc.requestNamesBale({ action: 'transfer_stock', from: 'Kano office', pendingDispatch: { bales: ['6061'], baleUids: [] } }, '6061'));
  assert.ok(svc.requestNamesBale({ action: 'transfer_stock', from: 'Kano office', bales: ['6061'], dispatched: [{ bales: ['6061'] }] }, '6061'));
  assert.ok(svc.requestNamesBale({ action: 'transfer_stock', receivedBales: ['6061'] }, '6061'));
  assert.ok(svc.requestNamesBale({ action: 'transfer_stock', receiptReports: [{ n: 1, bales: ['6061'] }] }, '6061'));
  assert.deepEqual(svc.requestNamesBale({ action: 'transfer_stock', from: 'Kano office', lines: [{ bales: ['6061'] }] }, '6061'), { warehouses: ['Kano office'] });
  // A transfer's bales sit at its source until received and at its destination after: both are its stores.
  assert.deepEqual(svc.requestNamesBale({ action: 'transfer_stock', from: 'Lagos', to: 'Kano office', bales: ['6061', '800'], receivedBales: ['6061'] }, '6061'), { warehouses: ['Lagos', 'Kano office'] });
  assert.equal(svc.requestNamesBale({ action: 'transfer_stock', from: 'Lagos', to: 'Kano office', bales: ['800'] }, '6061'), false, 'a transfer that does not name the bale names no store');
  assert.deepEqual(svc.requestNamesBale({ action: 'sale_bundle', warehouse: 'Lagos', to: 'Kano office', items: [{ packageNo: '6061' }] }, '6061'), { warehouses: ['Lagos'] }, 'only a transfer has a destination');
  // receive_goods (goodsReceiptFlow: bales are objects)
  assert.ok(svc.requestNamesBale({ action: 'receive_goods', warehouse: 'Lagos', bales: [{ packageNo: '6061', thanNo: 1 }] }, '6061'));
  // a single-number request, and packageNos
  assert.ok(svc.requestNamesBale({ action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office' }, '6061'));
  assert.ok(svc.requestNamesBale({ action: 'x', packageNos: ['1', '6061'] }, '6061'));
  assert.equal(svc.requestNamesBale({ action: 'x' }, '6061'), false);
  assert.equal(svc.requestNamesBale(null, '6061'), false);
});

test('numberProblem: the rule first, then a request asking for the number, then the two holds', async () => {
  seed([r2('6016', 1, 30, 'sold', 'Lagos', '2026-01-01', '9006', 'Jul26', 'Musa')]);
  const all = await inventoryRepository.getAll(true);
  const rows = await kanoBale();
  const sc = svc.numberScope(all, { packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]) });
  const base = { from: '6061', scopeRows: sc.rows, allRows: all, pending: [] };

  const taken = svc.numberProblem({ ...base, to: '6016' });
  assert.equal(taken.code, 'taken');
  assert.equal(taken.message, '6016 is already in the sheet: Lagos, design 9006, shade 6, container Jul26, sold. A bale number is used once.');
  assert.equal(svc.numberProblem({ ...base, to: '9006' }).message, '9006 is already in the sheet: Lagos, design 9006, shade 6, container Jul26, on the shelf. A bale number is used once.');
  assert.equal(svc.numberProblem({ ...base, to: '6061' }).code, 'taken', 'the other bale 6061 (IDUMOTA) holds the old number');
  // The status word says where ALL the rows under the number are, not the best of them.
  const part = (statuses) => svc.numberProblem({ ...base, to: '8800', allRows: [...all, ...statuses.map((status, i) => ({ rowIndex: 200 + i, packageNo: '8800', warehouse: 'Lagos', design: 'Z', status }))] }).message;
  assert.equal(part(['available', 'sold']), '8800 is already in the sheet: Lagos, design Z, partly sold. A bale number is used once.');
  assert.equal(part(['available', 'in_transit']), '8800 is already in the sheet: Lagos, design Z, partly on the road. A bale number is used once.');
  assert.equal(part(['in_transit', 'sold']), '8800 is already in the sheet: Lagos, design Z, on the road. A bale number is used once.');
  assert.equal(part(['available', '']), '8800 is already in the sheet: Lagos, design Z, on the shelf. A bale number is used once.');
  // Two bales of one number in one store: the status is said of the bale the sentence names, not of both.
  const two = (rowsOf8800) => svc.numberProblem({ ...base, to: '8800', allRows: [...all, ...rowsOf8800.map((r, i) => ({ rowIndex: 300 + i, packageNo: '8800', warehouse: 'Lagos', ...r }))] }).message;
  const oldZ = [{ design: 'Z', arrivalBatch: 'Mar26', status: 'sold' }, { design: 'Z', arrivalBatch: 'Mar26', status: 'sold' }];
  const liveY = [{ design: 'Y', arrivalBatch: 'Dec26', status: 'available' }];
  assert.equal(two([...oldZ, ...liveY]), '8800 is already in the sheet: Lagos, design Z, container Mar26, sold. A bale number is used once.');
  assert.equal(two([...liveY, ...oldZ]), '8800 is already in the sheet: Lagos, design Y, container Dec26, on the shelf. A bale number is used once.');
  assert.equal(svc.numberProblem({ ...base, to: '7777' }), null);
  // P7777 in the sheet counts: the typed doors compare digits only.
  const withP = [...all, { rowIndex: 99, packageNo: 'P7777', warehouse: 'Lagos', design: 'Z', status: 'available' }];
  assert.equal(svc.numberProblem({ ...base, allRows: withP, to: '7777' }).code, 'taken');

  const recv = { requestId: 'RCV12345', actionJSON: { action: 'receive_goods', warehouse: 'Lagos', bales: [{ packageNo: '7777' }] } };
  const inc = svc.numberProblem({ ...base, to: '7777', pending: [recv] });
  assert.equal(inc.code, 'incoming');
  assert.equal(inc.message, '7777 is already asked for in request R-RCV1 (waiting). Decide that one first.');
  const otherEdit = { requestId: 'ED990000', actionJSON: { action: 'edit_bale', packageNo: '1234', warehouse: 'Lagos', edits: { number: '07777' } } };
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [otherEdit] }).code, 'incoming');
  const bulkStaged = { requestId: 'BLK10000', actionJSON: { action: 'bulk_receive_goods', balesStagedPath: '/tmp/x.json' } };
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [bulkStaged] }), null, 'a staged file that is gone reads as none');

  const trf = { requestId: 'TRF00001', actionJSON: { action: 'transfer_stock', from: 'Kano office', stage: 'in_transit', lines: [{ bales: ['6061'] }] } };
  const tr = svc.numberProblem({ ...base, to: '7777', pending: [trf] });
  assert.equal(tr.code, 'transit');
  assert.equal(tr.message, 'Bale 6061 is on the road (transfer R-TRF0). Correct its number after it is received.');
  // Finding 24 — a transfer only ordered (or the bale already received) is not "on the road".
  const ordered = { requestId: 'TRF00003', actionJSON: { action: 'transfer_stock', from: 'Kano office', stage: 'requested', lines: [{ bales: ['6061'] }] } };
  const ord = svc.numberProblem({ ...base, to: '7777', pending: [ordered] });
  assert.equal(ord.code, 'transit');
  assert.equal(ord.message, 'Transfer R-TRF0 is open and names bale 6061. Correct its number once that transfer is closed.');
  const got = { requestId: 'TRF00004', actionJSON: { action: 'transfer_stock', from: 'Kano office', stage: 'in_transit', bales: ['6061'], receivedBales: ['6061'] } };
  assert.match(svc.numberProblem({ ...base, to: '7777', pending: [got] }).message, /^Transfer R-TRF0 is open and names bale 6061\./);
  const trElsewhere = { requestId: 'TRF00002', actionJSON: { action: 'transfer_stock', from: 'IDUMOTA', lines: [{ bales: ['6061'] }] } };
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [trElsewhere] }), null, 'the IDUMOTA 6061 is another bale');
  const onRoad = sc.rows.map((r, i) => (i === 1 ? { ...r, status: 'in_transit' } : r));
  assert.equal(svc.numberProblem({ ...base, scopeRows: onRoad, to: '7777' }).message, 'Bale 6061 is on the road. Correct its number after it is received.');

  const sale = { requestId: 'SAL00001', actionJSON: { action: 'sale_bundle', warehouse: 'Lagos', items: [{ type: 'than', packageNo: '6061', thanNo: 4, warehouse: 'Lagos' }] } };
  const op = svc.numberProblem({ ...base, to: '7777', pending: [sale] });
  assert.equal(op.code, 'open_request');
  assert.match(op.message, /^Request R-SAL0 \(.+\) is waiting and names bale 6061\. Approve or reject it first, then correct the number\.$/);
  const saleIdumota = { requestId: 'SAL00002', actionJSON: { action: 'sale_bundle', warehouse: 'IDUMOTA', items: [{ type: 'than', packageNo: '6061', thanNo: 1 }] } };
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [saleIdumota] }), null, 'a sale of the IDUMOTA 6061 is another bale');
  const selfEdit = { requestId: 'SELF0001', actionJSON: { action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office', edits: { number: '7777' } } };
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [selfEdit], selfRequestId: 'SELF0001' }), null, 'its own request is not counted');

  // Order: the rule wins over every hold.
  assert.equal(svc.numberProblem({ ...base, scopeRows: onRoad, to: '6016', pending: [sale, trf] }).code, 'taken');
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [sale, trf, recv] }).code, 'incoming');
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [sale, trf] }).code, 'transit');
});

test('apply (number): every row of the bale renamed — sold ones and the other store too — and the history row written', async () => {
  seed();
  const aj = await ajFor({ number: '6016', add: [{ yards: 30 }] }, { label_file_id: 'L' });
  assert.equal(aj.numberRows.length, 2, 'two thans of the bale sit in Lagos');
  const r = await svc.apply(aj, '888', { requestId: 'REQ1' });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.number, { from: '6061', to: '6016' });
  assert.equal(r.renamed, 5);
  assert.equal(r.left, 1);
  assert.equal(r.appended, 1);
  assert.equal(r.updated, 0, 'no other cell changed');
  assert.equal(r.historyMissing, false);
  const sheet = sheets._store.get('Inventory');
  const renamed = sheet.filter((x) => x[0] === '6016');
  assert.equal(renamed.length, 6, '5 renamed + the new than');
  assert.ok(renamed.some((x) => x[8] === 'Lagos' && x[7] === 'sold' && x[11] === 'Ahmad'), 'the sold Lagos thans carry the new number, sale untouched');
  const added = sheet[sheet.length - 1];
  assert.equal(added[0], '6016');
  assert.match(added[17], /^BAL-\d{8}-6016-/, 'the new than’s uid is minted from the new number');
  assert.deepEqual(sheet.filter((x) => x[0] === '6061').map((x) => x[8]), ['IDUMOTA'], 'the other bale 6061 keeps its number');
  const moves = sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber');
  assert.equal(moves.length, 1);
  assert.equal(moves[0][2], '6016');
  assert.equal(moves[0][9], 'renumber');
  // C2 — the IDUMOTA bale 6061 keeps the number, so the row is store-scoped.
  assert.equal(moves[0][10], 'was 6061 @ Kano office; Lagos');
  assert.equal(moves[0][7], 'available @ Kano office');
  assert.equal(moves[0][8], 'available @ Kano office');
});

test('apply (number, review 4 finding A): an unscoped bale in two stores records both as its home stores', async () => {
  seed();
  // No other bale keeps 6061: drop the IDUMOTA one.
  sheets._store.set('Inventory', sheets._store.get('Inventory').filter((x) => !(x[0] === '6061' && x[8] === 'IDUMOTA')));
  inventoryRepository.invalidateCache();
  const aj = await ajFor({ number: '6016' }, { label_file_id: 'L' });
  const r = await svc.apply(aj, '888', { requestId: 'REQ-A4' });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.left, 0, 'nothing keeps the old number');
  const moves = sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber');
  assert.equal(moves.length, 1);
  assert.equal(moves[0][10], 'was 6061 [Kano office; Lagos]', 'the home stores, not a scope');
  assert.equal(moves[0][7], 'available @ Kano office');
});

test('apply (number + design): the design goes on every row, the history row names the old design', async () => {
  seed();
  const aj = await ajFor({ number: '6016', header: { design: '9043-B' } });
  const r = await svc.apply(aj, '888', { requestId: 'REQ2' });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.updated, 5);
  const renamed = sheets._store.get('Inventory').filter((x) => x[0] === '6016');
  assert.equal(renamed.length, 5);
  assert.ok(renamed.every((x) => x[3] === '9043-B'), 'one bale, one identity');
  const moves = sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber');
  assert.equal(moves[0][3], '9043-B');
  assert.equal(moves[0][10], 'was 6061 | 9043-A @ Kano office; Lagos');
});

test('apply (number) refuses and writes nothing: taken by now, on the road, a waiting sale, a changed bale', async () => {
  const untouched = () => sheets._store.get('Inventory').filter((x) => x[0] === '6061').length === 6;

  seed();
  let aj = await ajFor({ number: '6016' });
  sheets._store.get('Inventory').push(r2('06016', 1, 30, 'available', 'Lagos', '2026-12-02', '9006', 'Dec26'));
  inventoryRepository.invalidateCache();
  let r = await svc.apply(aj, '888', { requestId: 'REQ3' });
  assert.equal(r.ok, false);
  assert.match(r.message, /^6016 is already in the sheet: Lagos, design 9006/);
  assert.ok(untouched(), 'nothing renamed');
  assert.equal(sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber').length, 0, 'no history line');

  seed();
  aj = await ajFor({ number: '6016' });
  sheets._store.get('Inventory').find((x) => x[0] === '6061' && x[8] === 'Lagos' && x[5] === '4')[7] = 'in_transit';
  inventoryRepository.invalidateCache();
  r = await svc.apply(aj, '888', { requestId: 'REQ4' });
  assert.equal(r.ok, false);
  assert.match(r.message, /on the road/);
  assert.ok(untouched());

  seed([], [{ requestId: 'SALE7777', aj: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ type: 'than', packageNo: '6061', thanNo: 2 }] } }]);
  aj = await ajFor({ number: '6016' });
  r = await svc.apply(aj, '888', { requestId: 'REQ5' });
  assert.equal(r.ok, false);
  assert.match(r.message, /^Request R-SALE \(.+\) is waiting and names bale 6061/);
  assert.ok(untouched());

  seed();
  aj = await ajFor({ number: '6016' });
  sheets._store.get('Inventory').push(r2('6061', 6, 30, 'sold', 'Lagos', '2026-02-10', '9043-A', 'Feb26', 'Ahmad'));
  inventoryRepository.invalidateCache();
  r = await svc.apply(aj, '888', { requestId: 'REQ6' });
  assert.equal(r.ok, false);
  assert.match(r.message, /changed since this edit was proposed — it had 5 thans in all, now 6/);
  assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 0);
});

test('RET-9: a number correction that stopped before its history line is finished also when rows from before ids got their ids since', async () => {
  seed();
  sheets._store.get('Inventory').slice(1).forEach((x) => { x[17] = ''; }); // rows from before ids
  sheets._store.set('BaleMovements', [MOVE_HEADER]);
  inventoryRepository.invalidateCache();
  const aj = await ajFor({ number: '6016' });
  const repo = require(path.join(SRC, 'repositories/baleMovementsRepository'));
  const orig = repo.append;
  repo.append = async () => { throw new Error('quota'); };
  let r;
  try { r = await svc.apply(aj, '888', { requestId: 'REQ8' }); } finally { repo.append = orig; }
  assert.match(r.message, /its history line was not written/);
  // A than of the bale is sold meanwhile: the write that sells it gives the row an id of its own.
  sheets._store.get('Inventory').filter((x) => x[0] === '6016').forEach((x, i) => { x[17] = `BAL-20261201-6016-AB${i}`; });
  inventoryRepository.invalidateCache();
  r = await svc.apply(aj, '888', { requestId: 'REQ8' });
  assert.equal(r.ok, true, r.message);
  assert.equal(sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber').length, 1);
});

test('apply (number, review 2 findings 1 / 13): a history line that cannot be written keeps the request open; the next Approve writes it', async () => {
  seed();
  sheets._store.set('BaleMovements', [MOVE_HEADER]);
  const aj = await ajFor({ number: '6016', add: [{ yards: 30 }] });
  const repo = require(path.join(SRC, 'repositories/baleMovementsRepository'));
  const audit = [];
  const auditRepo = require(path.join(SRC, 'repositories/auditLogRepository'));
  const origAudit = auditRepo.append;
  auditRepo.append = async (...a) => { audit.push(a); };
  const orig = repo.append;
  repo.append = async () => { throw new Error('quota'); };
  let r;
  try {
    r = await svc.apply(aj, '888', { requestId: 'REQ7' });
  } finally { repo.append = orig; }
  try {
    assert.equal(r.ok, false, 'not closed: the history must follow the bale');
    assert.equal(r.message, 'Bale 6061 is now 6016 in the sheet, but its history line was not written. Tap ✅ Approve again to finish.');
    assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 6, 'the rename and the new than stand');
    assert.equal(audit.length, 0, 'the run that finishes writes the audit line');
    inventoryRepository.invalidateCache();
    r = await svc.apply(aj, '888', { requestId: 'REQ7' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.resumed, true);
    assert.equal(r.appended, 0, 'the than is not added twice');
    assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 6);
    assert.deepEqual(sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber').map((x) => x[10]), ['was 6061 @ Kano office; Lagos']);
    assert.equal(audit.length, 1);
    assert.equal(audit[0][1].historyWritten, true);
    assert.equal(audit[0][1].appended, 0);
  } finally { auditRepo.append = origAudit; }
});


/* ── EDB-2 review: what the review found, closed ─────────────────────── */

const fs = require('fs');
const os = require('os');
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const mutex = require(path.join(SRC, 'utils/asyncMutex'));
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];

// one than of a bale anywhere: (number, than, warehouse, date, grn)
const t = (pkg, than, wh, date = '2026-02-10', grn = 'GRN-7', status = 'available') => [pkg, 'ST/1321', '', '9043-A', '6', String(than), '30', status, wh,
  '3500', date, '', '', '', '', '', '', `BAL-X-${pkg}-${than}-${wh}`, '2026-02-10', grn, '', 'Feb26', ''];
async function scopeOf(rowsAfterHeader, wh = 'Kano office') {
  sheets._store.set('Inventory', [HEADER, ...rowsAfterHeader]);
  inventoryRepository.invalidateCache();
  const all = await inventoryRepository.getAll(true);
  const card = all.find((r) => r.warehouse === wh);
  const sc = svc.numberScope(all, { packageNo: card.packageNo, warehouse: wh, baleKey: baleKey(card) });
  const label = (r) => `${r.warehouse}#${r.thanNo}`;
  return { rows: sc.rows.map(label).sort(), left: sc.left.map(label).sort() };
}

test('numberScope (findings 2, 21): two full bales with one identity, two stores, the same day — only the card’s bale', async () => {
  const sc = await scopeOf([t('6061', 1, 'Kano office'), t('6061', 2, 'Kano office'), t('6061', 3, 'Kano office'),
    t('6061', 1, 'Lagos'), t('6061', 2, 'Lagos'), t('6061', 3, 'Lagos')]);
  assert.deepEqual(sc.rows, ['Kano office#1', 'Kano office#2', 'Kano office#3']);
  assert.deepEqual(sc.left, ['Lagos#1', 'Lagos#2', 'Lagos#3'], 'a store that repeats a than number is another bale');
});

test('numberScope (finding 5): thans sold from another store with blank dates join the bale', async () => {
  const sc = await scopeOf([t('6061', 1, 'Kano office', ''), t('6061', 2, 'Kano office', ''),
    t('6061', 3, 'Lagos', '', '', 'sold'), t('6061', 4, 'Lagos', '', '', 'sold')]);
  assert.deepEqual(sc.rows, ['Kano office#1', 'Kano office#2', 'Lagos#3', 'Lagos#4']);
  assert.deepEqual(sc.left, []);
  // A blank date on one side only contradicts nothing either.
  const sc2 = await scopeOf([t('6061', 1, 'Kano office'), t('6061', 2, 'Lagos', '')]);
  assert.deepEqual(sc2.rows, ['Kano office#1', 'Lagos#2']);
});

test('numberScope: another receipt, a repeated or missing than number, and two outside stores that clash are left', async () => {
  let sc = await scopeOf([t('6061', 1, 'Kano office'), t('6061', 2, 'Lagos', '2026-02-10', 'GRN-9')]);
  assert.deepEqual(sc.left, ['Lagos#2'], 'another receipt is another bale');
  sc = await scopeOf([t('6061', 1, 'Kano office'), t('6061', 2, 'Lagos'), t('6061', 2, 'Lagos')]);
  assert.deepEqual(sc.left, ['Lagos#2', 'Lagos#2'], 'a store repeating its own than number');
  sc = await scopeOf([t('6061', 1, 'Kano office'), t('6061', 0, 'Lagos')]);
  assert.deepEqual(sc.left, ['Lagos#0'], 'a blank than number counts as a repeat');
  sc = await scopeOf([t('6061', 1, 'Kano office'), t('6061', 2, 'Lagos'), t('6061', 2, 'IDUMOTA'), t('6061', 3, 'Abuja')]);
  assert.deepEqual(sc.rows, ['Abuja#3', 'Kano office#1']);
  assert.deepEqual(sc.left, ['IDUMOTA#2', 'Lagos#2'], 'each fits the card, they clash with each other: both left');
});

test('buildPlan (finding 6): with a number change a new than is numbered after the bale’s rows in other stores', () => {
  const snap = [{ rowIndex: 2, packageNo: '6061', thanNo: 1, yards: 30, status: 'sold', design: 'A', shade: '1', indent: 'X' },
    { rowIndex: 3, packageNo: '6061', thanNo: 2, yards: 30, status: 'available', design: 'A', shade: '1', indent: 'X' }];
  const others = [{ rowIndex: 9, thanNo: 3, warehouse: 'Lagos' }];
  assert.deepEqual(svc.buildPlan(snap, { number: '6016', add: [{ yards: 30 }] }, others).adds, [{ thanNo: 4, yards: 30 }]);
  // Review 2 finding 4: without a number change too — one bale holds each than number once.
  assert.deepEqual(svc.buildPlan(snap, { add: [{ yards: 30 }] }, others).adds, [{ thanNo: 4, yards: 30 }], 'without a number change: after the whole bale too');
  assert.deepEqual(svc.buildPlan(snap, { add: [{ yards: 30 }] }).adds, [{ thanNo: 3, yards: 30 }], 'no rows elsewhere: as before');
});

test('apply (number + add, finding 6 / C5): the new than follows the Lagos thans; the reply’s figures are the whole bale', async () => {
  seed();
  const aj = await ajFor({ number: '6016', add: [{ yards: 30 }] }, { label_file_id: 'L' });
  const r = await svc.apply(aj, '888', { requestId: 'REQ-W' });
  assert.equal(r.ok, true, r.message);
  const added = sheets._store.get('Inventory').slice(-1)[0];
  assert.equal(String(added[5]), '6', 'Kano 1–3 + Lagos 4–5: the new than is 6');
  assert.deepEqual(r.whole, { thans: 6, yards: 166 }, '30+30+25+24+27 + 30');
});

test('apply (number, findings 1 / 19): a failed append is finished by the next Approve — once renamed, once recorded', async () => {
  seed();
  sheets._store.set('BaleMovements', [MOVE_HEADER]);
  const aj = await ajFor({ number: '6016', add: [{ yards: 30 }] });
  const orig = inventoryRepository.applyBaleEdit;
  inventoryRepository.applyBaleEdit = async (o) => {
    if (o.appends && o.appends.length) throw new Error('quota 429');
    return orig(o);
  };
  let r;
  try { r = await svc.apply(aj, '888', { requestId: 'REQ-P' }); } finally { inventoryRepository.applyBaleEdit = orig; }
  assert.equal(r.ok, false);
  assert.equal(r.message, 'Bale 6061 is now 6016 in the sheet, but the new than(s) were not added. Tap ✅ Approve again to add them.');
  assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 5, 'renamed');
  assert.equal(sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber').length, 1, 'the history follows the rename at once');

  inventoryRepository.invalidateCache();
  r = await svc.apply(aj, '888', { requestId: 'REQ-P' });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.resumed, true);
  assert.equal(r.appended, 1);
  assert.deepEqual(r.number, { from: '6061', to: '6016' });
  assert.deepEqual(r.whole, { thans: 6, yards: 166 });
  const inv = sheets._store.get('Inventory');
  assert.equal(inv.filter((x) => x[0] === '6016').length, 6);
  assert.equal(inv.filter((x) => x[0] === '6016' && String(x[5]) === '6').length, 1);
  assert.equal(sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber').length, 1, 'never written twice');

  // A third Approve (a lost status write) adds nothing more.
  inventoryRepository.invalidateCache();
  r = await svc.apply(aj, '888', { requestId: 'REQ-P' });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.appended, 0);
  assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 6);
  assert.equal(sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber').length, 1);
});

test('apply (number): a rename whose history row is missing is finished by the next Approve', async () => {
  seed();
  sheets._store.set('BaleMovements', [MOVE_HEADER]);
  const aj = await ajFor({ number: '6016' });
  // A run stopped right after the rename: every row of the bale reads 6016, no history.
  const idx = new Set([...aj.snapshot, ...aj.numberRows].map((x) => x.rowIndex));
  sheets._store.get('Inventory').forEach((x, i) => { if (idx.has(i + 1)) x[0] = '6016'; });
  inventoryRepository.invalidateCache();
  const audit = [];
  const ar = require(path.join(SRC, 'repositories/auditLogRepository'));
  const origA = ar.append;
  ar.append = async (...a) => { audit.push(a); };
  let r;
  try { r = await svc.apply(aj, '888', { requestId: 'REQ-H' }); } finally { ar.append = origA; }
  assert.equal(r.ok, true, r.message);
  assert.equal(r.resumed, true);
  assert.equal(r.appended, 0);
  const ren = sheets._store.get('BaleMovements').filter((x) => x[9] === 'renumber');
  assert.equal(ren.length, 1, 'the history row is written now');
  assert.equal(ren[0][2], '6016');
  assert.match(ren[0][10], /^was 6061/);
  assert.equal(audit.length, 1);
  assert.equal(audit[0][1].resumed, true);
});

test('apply (number, finding 25b): the audit line carries the identity the history row needs', async () => {
  seed();
  const aj = await ajFor({ number: '6016', header: { design: '9043-B' } });
  const audit = [];
  const ar = require(path.join(SRC, 'repositories/auditLogRepository'));
  const origA = ar.append;
  ar.append = async (...a) => { audit.push(a); };
  try { assert.equal((await svc.apply(aj, '888', { requestId: 'REQ-A' })).ok, true); } finally { ar.append = origA; }
  const d = audit[0][1];
  assert.equal(d.design, '9043-B');
  assert.equal(d.fromDesign, '9043-A');
  assert.equal(d.container, 'Feb26');
  assert.equal(d.numberFrom, '6061');
  assert.equal(d.numberTo, '6016');
});

test('apply (number, findings 8 / 20): a refusal that can never pass says to reject; a hold does not', async () => {
  seed();
  let aj = await ajFor({ number: '6016' });
  sheets._store.get('Inventory').push(r2('6016', 1, 30, 'available', 'Lagos', '2026-12-02', '9006', 'Dec26'));
  inventoryRepository.invalidateCache();
  let r = await svc.apply(aj, '888', { requestId: 'REQ-T' });
  assert.equal(r.ok, false);
  assert.match(r.message, /^6016 is already in the sheet: .+\. A bale number is used once\.\nThis request cannot go through now\. Reject it in 🛂 Approvals and raise the correction again with another number\.$/);

  seed([], [{ requestId: 'RCV77770', aj: { action: 'receive_goods', warehouse: 'Lagos', bales: [{ packageNo: '6016' }] } }]);
  aj = await ajFor({ number: '6016' });
  r = await svc.apply(aj, '888', { requestId: 'REQ-I' });
  assert.equal(r.code, 'incoming');
  // Review 2 findings 6 / 14: this one CAN pass once the other is rejected.
  assert.match(r.message, /^6016 is already asked for in request .+ \(waiting\)\.\nDecide that one first, then tap ✅ Approve here again, or reject this one\.$/);
  assert.doesNotMatch(r.message, /cannot go through/);

  seed([], [{ requestId: 'SALE7777', aj: { action: 'sale_bundle', warehouse: 'Kano office', items: [{ type: 'than', packageNo: '6061', thanNo: 2 }] } }]);
  aj = await ajFor({ number: '6016' });
  r = await svc.apply(aj, '888', { requestId: 'REQ-O' });
  assert.equal(r.code, 'open_request');
  assert.doesNotMatch(r.message, /cannot go through/, 'a hold passes by itself: Approve again later is right');
});

test('apply (number, finding 23): the queue unreadable at approval writes nothing', async () => {
  seed();
  const aj = await ajFor({ number: '6016' });
  const orig = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => { throw new Error('503'); };
  let r;
  try { r = await svc.apply(aj, '888', { requestId: 'REQ-Q' }); } finally { approvalQueueRepository.getAllPending = orig; }
  assert.equal(r.ok, false);
  assert.equal(r.message, 'Could not check the open requests just now. Try again in a minute.');
  assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 0);
});

test('apply (number, finding 3): the queue is read BEFORE the sheet', async () => {
  seed();
  const aj = await ajFor({ number: '6016' });
  const order = [];
  const origQ = approvalQueueRepository.getAllPending;
  const origS = inventoryRepository.getAll;
  approvalQueueRepository.getAllPending = async (...a) => { order.push('queue'); return origQ(...a); };
  inventoryRepository.getAll = async (...a) => { order.push('sheet'); return origS(...a); };
  try { assert.equal((await svc.apply(aj, '888', { requestId: 'REQ-R' })).ok, true); } finally {
    approvalQueueRepository.getAllPending = origQ; inventoryRepository.getAll = origS;
  }
  assert.equal(order[0], 'queue');
  assert.ok(order.indexOf('sheet') > 0);
});

test('apply (number, finding 23): it waits for the container upload’s lock before it writes', async () => {
  seed();
  const aj = await ajFor({ number: '6016' });
  let release;
  const gate = new Promise((res) => { release = res; });
  const held = mutex.runExclusive('bulk_receive_goods', () => gate);
  const run = svc.apply(aj, '888', { requestId: 'REQ-L' });
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 0, 'nothing written while the lock is held');
  release();
  await held;
  const r = await run;
  assert.equal(r.ok, true, r.message);
  assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 5);
});

test('numberProblem (findings 4 / 22): a waiting receipt staged to a file is read, both ways of writing the number', async () => {
  seed();
  const all = await inventoryRepository.getAll(true);
  const rows = await kanoBale();
  const sc = svc.numberScope(all, { packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]) });
  const base = { from: '6061', scopeRows: sc.rows, allRows: all };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edb2-'));
  const file = path.join(dir, 'staged.json');
  fs.writeFileSync(file, JSON.stringify([{ packageNo: '5001', thanNo: 1 }, { packageNo: 'P7777', thanNo: 1 }]));
  try {
    const staged = { requestId: 'BLK20000', actionJSON: { action: 'bulk_receive_goods', bales: [], balesStagedPath: file } };
    const p = svc.numberProblem({ ...base, to: '7777', pending: [staged] });
    assert.equal(p && p.code, 'incoming');
    assert.equal(p.message, '7777 is already asked for in request R-BLK2 (waiting). Decide that one first.');
    assert.equal(svc.numberProblem({ ...base, to: '05001', pending: [staged] }).code, 'incoming');
    assert.equal(svc.numberProblem({ ...base, to: '7778', pending: [staged] }), null);
    fs.writeFileSync(file, '{not json');
    assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [staged] }), null, 'an unreadable file reads as none');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('requestNamesBale (finding 18): a typed price change keeps its bale in filters', async () => {
  const price = { action: 'update_price', filters: { design: '9043-A', packageNo: '6061' }, price: 1500 };
  assert.ok(svc.requestNamesBale(price, '6061'));
  assert.deepEqual(svc.requestNamesBale({ ...price, filters: { ...price.filters, warehouse: 'Lagos' } }, '6061'), { warehouses: ['Lagos'] });
  seed();
  const all = await inventoryRepository.getAll(true);
  const rows = await kanoBale();
  const sc = svc.numberScope(all, { packageNo: '6061', warehouse: 'Kano office', baleKey: baleKey(rows[0]) });
  const p = svc.numberProblem({ from: '6061', to: '7777', scopeRows: sc.rows, allRows: all, pending: [{ requestId: 'PRC10000', actionJSON: price }] });
  assert.equal(p && p.code, 'open_request');
  const elsewhere = { requestId: 'PRC20000', actionJSON: { ...price, filters: { ...price.filters, warehouse: 'IDUMOTA' } } };
  assert.equal(svc.numberProblem({ from: '6061', to: '7777', scopeRows: sc.rows, allRows: all, pending: [elsewhere] }), null, 'the IDUMOTA 6061 is another bale');
});

test('approvalRegistry: the one line of a number change (finding 23)', () => {
  const reg = require(path.join(SRC, 'services/approvalRegistry'));
  const e = reg.entryFor('edit_bale');
  assert.equal(e.oneLine({ action: 'edit_bale', packageNo: '6061', design: '9043-A', warehouse: 'Kano office', edits: { number: '06016' } }), 'bale 6061 → 6016 · 9043-A · Kano office');
  assert.equal(e.oneLine({ action: 'edit_bale', packageNo: '6061', design: '9043-A', warehouse: 'Kano office', edits: { yards: {} } }), '');
});

/* ── EDB-2 review 2 ─────────────────────────────────────────────────── */

test('numberScope (review 2 finding 3): two outside stores must fit each other too — dates and receipts as well as thans', async () => {
  // Kano's legacy rows carry no received date and no receipt.
  const blank = (than) => t('6061', than, 'Kano office', '', '');
  let sc = await scopeOf([blank(1), blank(2), t('6061', 3, 'Lagos', '2026-07-10'), t('6061', 4, 'Lagos', '2026-07-10'),
    t('6061', 6, 'IDUMOTA', '2026-08-20', 'GRN-7', 'sold'), t('6061', 7, 'IDUMOTA', '2026-08-20', 'GRN-7', 'sold')]);
  assert.deepEqual(sc.rows, ['Kano office#1', 'Kano office#2']);
  assert.deepEqual(sc.left, ['IDUMOTA#6', 'IDUMOTA#7', 'Lagos#3', 'Lagos#4'], 'different received days: neither is guessed');
  sc = await scopeOf([blank(1), t('6061', 3, 'Lagos', '2026-07-10', 'GRN-1'), t('6061', 6, 'IDUMOTA', '2026-07-10', 'GRN-2')]);
  assert.deepEqual(sc.left, ['IDUMOTA#6', 'Lagos#3'], 'different receipts: neither joins');
  sc = await scopeOf([blank(1), t('6061', 3, 'Lagos', '2026-07-10'), t('6061', 6, 'IDUMOTA', '2026-07-10')]);
  assert.deepEqual(sc.rows, ['IDUMOTA#6', 'Kano office#1', 'Lagos#3'], 'the same day and receipt: one bale, as before');
  sc = await scopeOf([blank(1), t('6061', 3, 'Lagos', '', ''), t('6061', 6, 'IDUMOTA', '2026-07-10', '')]);
  assert.deepEqual(sc.left, [], 'a blank on either side contradicts nothing');
});

test('numberProblem (review 2 finding 2): a waiting number edit holds the number it gives the bale', () => {
  const renamed = [{ rowIndex: 2, packageNo: '6016', thanNo: 1, warehouse: 'Kano office', status: 'available' }];
  const X = { requestId: 'XXXX0001', actionJSON: { action: 'edit_bale', packageNo: '6061', warehouse: 'Kano office', edits: { number: '6016', add: [{ yards: 30 }] } } };
  const p = svc.numberProblem({ to: '7000', from: '6016', scopeRows: renamed, allRows: renamed, pending: [X], self: { packageNo: '6016', warehouse: 'Kano office' } });
  assert.equal(p && p.code, 'open_request');
  assert.match(p.message, /names bale 6016/);
  assert.deepEqual(svc.requestNamesBale(X.actionJSON, '06016'), { warehouses: ['Kano office'] });
  assert.deepEqual(svc.requestNamesBale(X.actionJSON, '6061'), { warehouses: ['Kano office'] }, 'and still the number it stands on');
  assert.equal(svc.requestNamesBale({ action: 'edit_bale', packageNo: '6061', edits: { add: [] } }, '6016'), false);
});

test('apply (plain add, review 2 finding 4): the new than follows the bale’s thans in other stores, read fresh', async () => {
  seed();
  // A request raised before the fix carries no numberRows: the executor reads the whole bale.
  const aj = await ajFor({ add: [{ yards: 30 }] });
  delete aj.numberRows;
  const r = await svc.apply(aj, '888', { requestId: 'REQ-PA' });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.plan.adds, [{ thanNo: 6, yards: 30 }]);
  const kano = sheets._store.get('Inventory').filter((x) => x[0] === '6061' && x[8] === 'Kano office').map((x) => String(x[5]));
  assert.deepEqual(kano, ['1', '2', '3', '6']);
});

test('apply (plain add, review 2 finding 4): the whole-bale read failing keeps the approved numbering', async () => {
  seed();
  const aj = await ajFor({ add: [{ yards: 30 }] });
  const orig = inventoryRepository.getAll;
  let n = 0;
  inventoryRepository.getAll = async (...a) => { n += 1; if (n === 2) throw new Error('503'); return orig(...a); };
  let r;
  try { r = await svc.apply(aj, '888', { requestId: 'REQ-PB' }); } finally { inventoryRepository.getAll = orig; }
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(r.plan.adds, [{ thanNo: 6, yards: 30 }], 'as the request carries it (Lagos 4–5 recorded)');
});

test('apply (number, review 2 finding 8): a resume reports only what THIS approval did', async () => {
  seed();
  sheets._store.set('BaleMovements', [MOVE_HEADER]);
  const aj = await ajFor({ number: '6016', header: { shade: '7' }, add: [{ yards: 30 }] });
  const audit = [];
  const auditRepo = require(path.join(SRC, 'repositories/auditLogRepository'));
  const origAudit = auditRepo.append;
  auditRepo.append = async (...a) => { audit.push(a); };
  const orig = inventoryRepository.applyBaleEdit;
  inventoryRepository.applyBaleEdit = async (o) => {
    if (o.appends && o.appends.length) throw new Error('quota 429');
    return orig(o);
  };
  let r;
  try {
    try { r = await svc.apply(aj, '888', { requestId: 'REQ-U' }); } finally { inventoryRepository.applyBaleEdit = orig; }
    assert.equal(r.ok, false);
    inventoryRepository.invalidateCache();
    r = await svc.apply(aj, '888', { requestId: 'REQ-U' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.resumed, true);
    assert.equal(r.updated, 0, 'the shade cells were written by the first run');
    assert.equal(r.appended, 1);
    assert.equal(audit.length, 1);
    assert.equal(audit[0][1].resumed, true);
    assert.equal(audit[0][1].appended, 1);
    assert.equal(audit[0][1].historyWritten, false, 'the first run wrote the history line');
  } finally { auditRepo.append = origAudit; }
});
