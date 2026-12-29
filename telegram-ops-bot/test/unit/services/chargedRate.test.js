'use strict';

/**
 * RET-9 — `chargedRate`: the rate per yard a sold than was CHARGED at, read
 * from the approved sale that sold it.
 *
 * Every case sells through the real executors over in-memory sheets, then
 * writes another figure over the stock row's rate cell — what a later sale of
 * the same bale and every price update did until 29-Dec-2026 — and asks for
 * the charged rates. The answer must be the rate of the sale, or, where the
 * records do not say, the cell as it stands: never a guess.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../../helpers/saleWorld');

const { than, reset, sellThans, sellBales, snapSale, sellOneThan, overwriteRate, rates, run, request } = w;
const { atChargedRates, rateOnSale } = w.req('services/chargedRate');
const queueRepo = w.req('repositories/approvalQueueRepository');
const movesRepo = w.req('repositories/baleMovementsRepository');
const baleRenumber = w.req('services/baleRenumber');
const WRONG = 9999;

/** token -> the rate `atChargedRates` answers for it, read from the sheet afresh. */
async function charged(...tokens) {
  const rows = await atChargedRates(await w.inventoryRepository.getAll(true));
  return tokens.map((t) => {
    const [p, no] = t.split('/');
    return rows.find((r) => r.packageNo === p && r.thanNo === Number(no)).pricePerYard;
  });
}
const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));

test('every sale door: the rate comes from the sale, whatever was written over the cell since', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 3), ...bale('8804', 2)]);
  await sellThans(['8801/1', '8801/2', '8802/1'], { 44200: 1450, 9006: 1200 });
  await sellBales(['8804'], { 44200: 1500 }, { to: 'Buyer Two' });
  await snapSale('8803', '44200', 1600, { to: 'Buyer Three' });
  await sellOneThan('8801/3', '44200', 1700, { to: 'Buyer Two' });
  const all = ['8801/1', '8801/2', '8802/1', '8804/1', '8804/2', '8803/1', '8803/3', '8801/3'];
  overwriteRate(all, WRONG);
  assert.deepEqual(await charged(...all), [1450, 1450, 1200, 1500, 1500, 1600, 1600, 1700]);
  assert.deepEqual(await charged('8802/2'), [1200], 'a than on the shelf keeps its cell (the sale\'s stamp)');
});

test('the same list in the same order; a row that changes is a copy; nothing sold means nothing is read', async () => {
  reset([...bale('8801', 2), than('8802', 1)]);
  await sellThans(['8801/1'], 1450);
  overwriteRate(['8801/1'], WRONG);
  const rows = await w.inventoryRepository.getAll(true);
  const before = JSON.stringify(rows);
  const out = await atChargedRates(rows);
  assert.deepEqual(out.map((r) => `${r.packageNo}/${r.thanNo}`), rows.map((r) => `${r.packageNo}/${r.thanNo}`));
  assert.equal(JSON.stringify(rows), before, 'the input is the shared cache and is never touched');
  assert.notEqual(out[0], rows[0]);
  assert.deepEqual({ ...out[0], pricePerYard: WRONG }, rows[0], 'only the rate differs');
  assert.equal(out[1], rows[1]);
  const reads = [];
  const orig = [queueRepo.getResolved, movesRepo.getAllStrict];
  queueRepo.getResolved = async () => { reads.push('queue'); return []; };
  movesRepo.getAllStrict = async () => { reads.push('history'); return []; };
  try {
    assert.deepEqual(await atChargedRates(rows.slice(1)), rows.slice(1));
    assert.deepEqual(await atChargedRates(null), []);
    assert.deepEqual(reads, []);
    await atChargedRates(rows);
    assert.deepEqual(reads, ['queue', 'history'], 'one read of each, however many rows');
  } finally { [queueRepo.getResolved, movesRepo.getAllStrict] = orig; }
});

test('a record that cannot be read is said, never read as "no sale"', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  const customers = w.req('repositories/customersRepository');
  for (const [repo, fn] of [[queueRepo, 'getResolved'], [movesRepo, 'getAllStrict']]) {
    const orig = repo[fn];
    repo[fn] = async () => { throw new Error('quota'); };
    try { await assert.rejects(charged('8801/1'), /quota/); } finally { repo[fn] = orig; }
  }
  // The buyer's spellings are only needed when the two names differ.
  w.cellsOf('8801/1')[11] = 'Buyer 1';
  const orig = customers.getAll;
  customers.getAll = async () => { throw new Error('customers'); };
  try { await assert.rejects(charged('8801/1'), /customers/); } finally { customers.getAll = orig; }
});

test('a sale sent twice: the first approval sold the goods', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1', '8801/2'], 1450);
  // The twin names a third than, so it is applied in part.
  const twin = await sellThans(['8801/1', '8801/2', '8801/3'], 1500);
  assert.equal(twin.res.ok, true);
  overwriteRate(['8801/1', '8801/2', '8801/3'], WRONG);
  assert.deepEqual(await charged('8801/1', '8801/2', '8801/3'), [1450, 1450, 1500]);
  w.queueRow(twin.id)[6] = 'some day'; // which came first cannot be read
  assert.deepEqual(await charged('8801/1', '8801/3'), [WRONG, 1500]);
});

test('sold, returned and sold again to the same buyer on one day: no telling between the two sales, so the cell stands', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450);
  const back = await run({
    action: 'return_bundle', returnedOn: '2026-12-01', groups: [],
    items: [{ packageNo: '8801', thanNo: '1', warehouse: 'Lagos', design: '44200', yards: 30, pricePerYard: 1450, soldTo: 'Buyer One', customer: 'Buyer One', customerId: 'CUS-1' }],
  });
  assert.equal(back.res.ok, true, back.res.message);
  await sellThans(['8801/1'], 1500);
  assert.deepEqual(await charged('8801/1'), [1500], 'the cell the second sale wrote');
  overwriteRate(['8801/1'], WRONG);
  assert.deepEqual(await charged('8801/1'), [WRONG], 'kept, not guessed');
  // The same when it left again with its whole bale (that sale names no than).
  reset(bale('8801', 2));
  const single = await sellThans(['8801/1'], 1450);
  await run({ ...w.requestOf(single.id), action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos', items: undefined });
  await sellBales(['8801'], { 44200: 1500 });
  assert.deepEqual(await charged('8801/1', '8801/2'), [1500, 1500]);
  // Sold again on another day, or to another buyer, there is only one sale to find.
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450);
  await run({ action: 'revert_sale_bundle', saleRefId: w.fake._store.get('ApprovalQueue')[1][0], customer: 'Buyer One' });
  await sellThans(['8801/1'], 1500, { on: '2026-12-01' });
  overwriteRate(['8801/1'], WRONG);
  assert.deepEqual(await charged('8801/1'), [1500], 'a reverted sale answers nothing');
});

test('only an approved sale that really charged answers: a rejected, waiting or closed-by-hand twin does not', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  overwriteRate(['8801/1'], WRONG);
  const item = { type: 'than', packageNo: '8801', thanNo: 1, baleUid: 'UID-8801-1', design: '44200', yards: 30, warehouse: 'Lagos' };
  const sale = { action: 'sale_bundle', customer: 'Buyer One', salesDate: '2026-12-01', warehouse: 'Lagos', items: [item] };
  const at = '2026-01-01T00:00:00.000Z'; // earlier than the real one: it would win if it counted
  request({ ...sale, enrichment: rates({ 44200: 700 }) }, { status: 'rejected', at });
  request({ ...sale, enrichment: rates({ 44200: 701 }) }, { status: 'pending', at });
  request({ ...sale, enrichment: { ratePerUnitByDesign: { 44200: 0 } }, enrichDraft: { ratePerUnitByDesign: { 44200: 702 } } }, { status: 'approved', at });
  request({ ...sale, enrichment: rates({ 44200: 703 }, { unit: 'metre' }) }, { status: 'approved', at });
  request({ ...sale, action: 'transfer_stock', enrichment: rates({ 44200: 704 }) }, { status: 'approved', at });
  assert.deepEqual(await charged('8801/1'), [1450]);
});

test('a sale at no rate charged nothing: 0, so the approving admin is asked', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 0);
  assert.equal(w.rateCell('8801/1'), 1000, 'the row kept its list price');
  assert.deepEqual(await charged('8801/1'), [0]);
});

test('the buyer under another registered spelling; an unknown spelling keeps the cell', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450, { to: 'Buyer Two' });
  await sellThans(['8801/2'], 1500, { to: 'Byer Two' });
  overwriteRate(['8801/1', '8801/2'], WRONG);
  w.cellsOf('8801/1')[11] = 'byer two ';
  w.cellsOf('8801/2')[11] = 'Buyer Two';
  assert.deepEqual(await charged('8801/1', '8801/2'), [1450, 1500]);
  w.cellsOf('8801/2')[11] = 'Somebody Else';
  assert.deepEqual(await charged('8801/2'), [WRONG]);
});

test('the sale day in any spelling, a relative word, or none at all', async () => {
  const { todayInLagos, lagosDayPlus } = w.req('utils/dates');
  for (const [said, day] of [['01/12/2026', '2026-12-01'], ['1-Dec-2026', '2026-12-01'], ['today', todayInLagos()], ['yesterday', lagosDayPlus(-1)], ['', todayInLagos()]]) {
    reset(bale('8801', 1));
    await sellBales(['8801'], { 44200: 1450 }, { on: said || ' ' });
    assert.equal(w.cellsOf('8801/1')[12], day, said);
    overwriteRate(['8801/1'], WRONG);
    assert.deepEqual(await charged('8801/1'), [1450], `salesDate "${said}"`);
    w.cellsOf('8801/1')[12] = day.split('-').reverse().join('/'); // as the sheet hands a date back
    w.inventoryRepository.invalidateCache();
    assert.deepEqual(await charged('8801/1'), [1450]);
    w.cellsOf('8801/1')[12] = '2026-11-30'; // sold on another day: not this sale
    w.inventoryRepository.invalidateCache();
    assert.deepEqual(await charged('8801/1'), [WRONG]);
  }
});

test('one number in two stores, and one number twice in one store: each row finds its own sale', async () => {
  // The same bale number in Lagos and in IDUMOTA, both sold to one buyer on one day.
  reset([than('8801', 1), than('8801', 1, { wh: 'IDUMOTA', uid: 'UID-X' })]);
  await sellBales(['8801'], { 44200: 1450 });
  await sellBales(['8801'], { 44200: 1500 }, { wh: 'IDUMOTA' });
  overwriteRate(['8801/1'], WRONG);
  overwriteRate(['8801/1'], WRONG, 'IDUMOTA');
  let rows = await atChargedRates(await w.inventoryRepository.getAll(true));
  assert.deepEqual(rows.map((r) => [r.warehouse, r.pricePerYard]), [['Lagos', 1450], ['IDUMOTA', 1500]]);
  // Two containers in one store: the row's own id decides.
  reset([than('8801', 1, { uid: 'A' }), than('8801', 1, { uid: 'B', batch: 'Dec26' })]);
  const row = (uid) => ({ type: 'than', packageNo: '8801', thanNo: 1, baleUid: uid, yards: 30, design: '44200', shade: '1' });
  const base = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos' };
  await run({ ...base, items: [row('B')] }, rates({ 44200: 1500 }));
  await run({ ...base, items: [row('A')] }, rates({ 44200: 1450 }));
  w.fake._store.get('Inventory').slice(1).forEach((r) => { r[9] = String(WRONG); });
  w.inventoryRepository.invalidateCache();
  rows = await atChargedRates(await w.inventoryRepository.getAll(true));
  assert.deepEqual(rows.map((r) => [r.baleUid, r.pricePerYard]), [['A', 1450], ['B', 1500]]);
});

test('an old row with no id of its own is found by store, number and than', async () => {
  reset([than('8801', 1, { uid: '' }), than('8801', 2, { uid: '' })]);
  await sellThans(['8801/1'], 1450);
  await sellThans(['8801/2'], 1500);
  overwriteRate(['8801/1', '8801/2'], WRONG);
  assert.deepEqual(await charged('8801/1', '8801/2'), [1450, 1500]);
  w.cellsOf('8801/1')[17] = 'BAL-NEW-1'; // an id written since (the clean-up script)
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(await charged('8801/1'), [1450]);
  // A row that came into stock after that sale is not the one it sold.
  w.cellsOf('8801/2')[18] = '2099-01-01T00:00:00.000Z';
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(await charged('8801/2'), [WRONG]);
});

test('a design corrected since the sale: the rate of the design it was sold under', async () => {
  reset([...bale('8801', 2), ...bale('8802', 1, { design: '9006' }), ...bale('8803', 1, { design: '9037' })]);
  await sellThans(['8801/1', '8802/1'], { 44200: 1450, 9006: 1200 });
  await sellBales(['8803'], { 9037: 1700 });
  overwriteRate(['8801/1', '8802/1', '8803/1'], WRONG);
  w.cellsOf('8801/1')[3] = '9006'; // re-described as the other design of the same sale
  w.cellsOf('8803/1')[3] = '9038';
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(await charged('8801/1', '8802/1', '8803/1'), [1450, 1200, 1700]);
  // A whole-bale item names no design: with several rates on the sale and a design it does not name, nobody can tell.
  reset([...bale('8804', 1), ...bale('8805', 1, { design: '9006' })]);
  await sellBales(['8804', '8805'], { 44200: 1450, 9006: 1200 }, { yardsByDesign: { 44200: 30, 9006: 30 } });
  overwriteRate(['8804/1', '8805/1'], WRONG);
  assert.deepEqual(await charged('8804/1', '8805/1'), [1450, 1200]);
  w.cellsOf('8804/1')[3] = '7777';
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(await charged('8804/1', '8805/1'), [WRONG, 1200]);
});

test('a rate typed under another spelling of the design: what the ledger charged, the first rate of the list', async () => {
  reset([...bale('8801', 1, { design: '90253-A' }), ...bale('8802', 1)]);
  await sellBales(['8802', '8801'], { 44200: 1000, '90253-a': 1500 }, { yardsByDesign: { 44200: 30, '90253-A': 30 } });
  assert.deepEqual(w.book.debits.map((d) => [d.design, d.pricePerYard]), [['44200', 1000], ['90253-A', 1000]]);
  overwriteRate(['8801/1'], WRONG);
  assert.deepEqual(await charged('8801/1'), [1000]);
});

test('a bale number corrected since, and a sale moved to the bale the goods left from', async () => {
  // Whole-bale sales carry no id, so the number is followed (✏️ Edit Bale).
  reset([...bale('6061', 1), ...bale('6147', 1), ...bale('6148', 1)]);
  await sellBales(['6061'], { 44200: 1450 });
  await baleRenumber.record({ from: '6061', to: '6016', design: '44200', container: 'Jul26', shade: '1', thans: 1, state: 'sold @ Lagos', user: 'admin:777', stores: ['Lagos'] });
  w.cellsOf('6061/1')[0] = '6016';
  await sellBales(['6147'], { 44200: 1500 });
  await movesRepo.append([{
    movedOn: '2026-12-02', baleNo: '6148', design: '44200', shade: '1', container: 'Jul26', thans: 1,
    fromState: 'available @ Lagos', toState: 'sold @ Lagos', kind: 'salemove', ref: 'was 6147 @ Lagos', user: 'admin:777',
  }]);
  const [a, b] = [w.cellsOf('6147/1'), w.cellsOf('6148/1')];
  [a[0], b[0]] = ['6148', '6147']; // the numbers are exchanged, the sale stays on its row
  overwriteRate(['6016/1', '6148/1'], WRONG);
  assert.deepEqual(await charged('6016/1', '6148/1'), [1450, 1500]);
  // The freed number on another bale, sold to the same buyer the same day by its own sale.
  reset([...bale('6061', 1), ...bale('6099', 1)]);
  await sellBales(['6061'], { 44200: 1450 });
  await baleRenumber.record({ from: '6061', to: '6016', design: '44200', container: 'Jul26', shade: '1', thans: 1, state: 'sold @ Lagos', user: 'admin:777', stores: ['Lagos'] });
  w.cellsOf('6061/1')[0] = '6016';
  w.cellsOf('6099/1')[0] = '6061';
  w.inventoryRepository.invalidateCache();
  await w.tick();
  await sellBales(['6061'], { 44200: 1500 });
  overwriteRate(['6016/1', '6061/1'], WRONG);
  assert.deepEqual(await charged('6016/1', '6061/1'), [1450, 1500]);
});

test('rateOnSale: what one known sale charged for a row', () => {
  const row = { design: '44200' };
  const bundle = (map, o = {}) => ({ action: 'sale_bundle', enrichment: rates(map), ...o });
  assert.equal(rateOnSale(bundle({ 44200: 1450, 9006: 1200 }), null, row), 1450);
  assert.equal(rateOnSale(bundle({ 44200: 1450, 9006: 1200 }), { design: '9006' }, row), 1200, 'the item says what it was sold as');
  assert.equal(rateOnSale(bundle({ 9006: 1200 }), null, row), 1200, 'one rate for everything');
  assert.equal(rateOnSale(bundle({ 9006: 1200, 9037: 1300 }), null, row), null);
  assert.equal(rateOnSale({ action: 'sell_package', design: '9037', enrichment: rates({ 9037: 1300, 44200: 5 }) }, null, row), 1300);
  assert.equal(rateOnSale(bundle({ 44200: 0 }), null, row), 0, 'executed at no rate');
  for (const none of [{}, null, { action: 'sale_bundle' }, { action: 'sale_bundle', enrichment: { ratePerUnitByDesign: { 44200: 0 } } }, bundle({})]) {
    assert.equal(rateOnSale(none || {}, null, row), null);
  }
});
