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
  assert.equal(svc.numberProblem({ ...base, to: '7777', pending: [bulkStaged] }), null, 'a staged file is not read here');

  const trf = { requestId: 'TRF00001', actionJSON: { action: 'transfer_stock', from: 'Kano office', lines: [{ bales: ['6061'] }] } };
  const tr = svc.numberProblem({ ...base, to: '7777', pending: [trf] });
  assert.equal(tr.code, 'transit');
  assert.equal(tr.message, 'Bale 6061 is on the road (transfer R-TRF0). Correct its number after it is received.');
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
  assert.equal(moves[0][10], 'was 6061');
  assert.equal(moves[0][7], 'available @ Kano office');
  assert.equal(moves[0][8], 'available @ Kano office');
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
  assert.equal(moves[0][10], 'was 6061 | 9043-A');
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

test('apply (number): a history line that cannot be written leaves the rename standing, flagged', async () => {
  seed();
  const aj = await ajFor({ number: '6016' });
  const repo = require(path.join(SRC, 'repositories/baleMovementsRepository'));
  const orig = repo.append;
  repo.append = async () => { throw new Error('quota'); };
  try {
    const r = await svc.apply(aj, '888', { requestId: 'REQ7' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.historyMissing, true);
    assert.equal(sheets._store.get('Inventory').filter((x) => x[0] === '6016').length, 5);
  } finally { repo.append = orig; }
});
