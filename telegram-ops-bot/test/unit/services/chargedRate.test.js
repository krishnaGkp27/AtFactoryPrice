'use strict';

/**
 * RET-9 — `chargedRate`: the rate per yard a sold than was CHARGED at.
 *
 * A sale approved since then writes its rate on its rows and says so on its
 * request: the cell is the answer. An older one is read from the approved
 * sale: every such case sells through the real executors over in-memory
 * sheets, then writes another figure over the rate cell — what a later sale
 * of the same bale and every price update did until 29-Dec-2026 — and asks for
 * the charged rates. The answer must be the rate of the sale, or, where the
 * records do not say, the cell as it stands: never a guess.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../../helpers/saleWorld');

const { than, reset, sellThans, sellBales, snapSale, sellOneThan, overwriteRate, rates, run, request, requestOf } = w;
const { atChargedRates, _internals: { rateOnSale } } = w.req('services/chargedRate');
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
/** Every sold row's charged rate, by the row's own id. */
const byId = async () => Object.fromEntries((await atChargedRates(await w.inventoryRepository.getAll(true)))
  .filter((r) => r.status === 'sold').map((r) => [r.baleUid, r.pricePerYard]));
/** Every sold row's rate written over. */
const spoil = () => {
  w.asOlderSales();
  w.fake._store.get('Inventory').slice(1).forEach((r) => { if (r[7] === 'sold') w.writtenOver(r, WRONG); });
  w.inventoryRepository.invalidateCache();
};

test('a sale whose rows carry the rate it charged says so, and its rows are the answer: nothing is looked up', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 2), ...bale('8804', 2)]);
  const sold = [
    await sellThans(['8801/1', '8802/1'], { 44200: 1450, 9006: 1200 }),
    await sellBales(['8803'], { 44200: 1500 }),
    await snapSale('8804', '44200', 1600),
    await sellOneThan('8801/2', '44200', 1700),
  ];
  assert.deepEqual(sold.map((s) => requestOf(s.id).chargedOnRows), [true, true, true, true]);
  // Such a row is never written over by the bot: a figure put there by hand is the owner's.
  w.cellsOf('8801/1')[9] = '1111';
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(await charged('8801/1', '8802/1', '8803/1', '8804/2', '8801/2'), [1111, 1200, 1500, 1600, 1700]);
});

test('the mark is only given when every row carries exactly what the ledger was debited at', async () => {
  // At no rate the rows keep their list price.
  reset([...bale('8801', 2), ...bale('8802', 1)]);
  const free = await sellThans(['8801/1'], 0);
  assert.equal(requestOf(free.id).chargedOnRows, undefined);
  const freeBale = await snapSale('8802', '44200', 0);
  assert.equal(requestOf(freeBale.id).chargedOnRows, undefined);
  assert.equal(requestOf((await sellOneThan('8801/2', '44200', 0)).id).chargedOnRows, undefined);
  // One bale number over two designs: the whole item is debited at the first row's design, each row carries its own.
  reset([than('746', 1), than('746', 2, { design: '9006' })]);
  const mixed = await sellBales(['746'], { 44200: 1450, 9006: 1200 });
  assert.deepEqual(w.book.debits.map((d) => [d.design, d.yards, d.pricePerYard]), [['44200', 60, 1450]]);
  assert.deepEqual([w.rateCell('746/1'), w.rateCell('746/2')], [1450, 1200]);
  assert.equal(requestOf(mixed.id).chargedOnRows, undefined);
  assert.deepEqual(await charged('746/1', '746/2'), [1450, 1450], 'the credit is what the ledger was debited');
  reset([than('8801', 1), than('746', 1), than('746', 2, { design: '9006' })]);
  assert.equal(requestOf((await sellBales(['8801', '746'], { 44200: 1450, 9006: 1200 })).id).chargedOnRows, undefined);
  // A row with no design is debited nothing by name.
  reset([than('8801', 1, { design: ' ' })]);
  assert.equal(requestOf((await sellBales(['8801'], { 44200: 1450 })).id).chargedOnRows, undefined);
  // Applied in part, the rows it did sell carry their rate.
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450);
  const part = await sellThans(['8801/1', '8801/2'], 1500);
  assert.equal(requestOf(part.id).chargedOnRows, true);
  assert.deepEqual(await charged('8801/1', '8801/2'), [1450, 1500]);
  // Nothing sold at all: no mark.
  const none = await sellThans(['8801/1'], 1500);
  assert.equal(requestOf(none.id).chargedOnRows, undefined);
});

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
  const orig = [queueRepo.getAllWithRowIndex, movesRepo.getAllStrict];
  queueRepo.getAllWithRowIndex = async () => { reads.push('queue'); return []; };
  movesRepo.getAllStrict = async () => { reads.push('history'); return []; };
  try {
    assert.deepEqual(await atChargedRates(rows.slice(1)), rows.slice(1));
    assert.deepEqual(await atChargedRates(null), []);
    assert.deepEqual(reads, []);
    await atChargedRates(rows);
    assert.deepEqual(reads, ['queue', 'history'], 'one read of each, however many rows');
  } finally { [queueRepo.getAllWithRowIndex, movesRepo.getAllStrict] = orig; }
});

test('a record that cannot be read is said, never read as "no sale"', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  const customers = w.req('repositories/customersRepository');
  for (const [repo, fn] of [[queueRepo, 'getAllWithRowIndex'], [movesRepo, 'getAllStrict']]) {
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
  w.queueRow(twin.id)[6] = 'some day'; // when it closed cannot be read: which lines it wrote cannot be told
  assert.deepEqual(await charged('8801/1', '8801/3'), [1450, WRONG]);
});

test('two sales closed within minutes of each other: each bale\'s history line belongs to the sale that wrote it', async () => {
  // Than 1 and the rest of the bale, one buyer, one day, moments apart — by the row's id and by the number alone.
  for (const uid of [undefined, '']) {
    reset(bale('8801', 3, uid === undefined ? {} : { uid }));
    await sellThans(['8801/1'], 1450);
    await sellBales(['8801'], { 44200: 1500 });
    spoil();
    assert.deepEqual(await charged('8801/1', '8801/2', '8801/3'), [1450, 1500, 1500]);
  }
});

test('a sale that only NAMED a than (another had sold it) says nothing about its rate', async () => {
  // The than went to another store before the first sale was approved, and was sold there.
  reset([...bale('8801', 1), ...bale('8802', 1)]);
  const live = await w.inventoryRepository.getAll(true);
  const items = live.map((r) => ({ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: 30, design: '44200', shade: '1' }));
  const head = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01' };
  w.cellsOf('8801/1')[8] = 'IDUMOTA';
  w.inventoryRepository.invalidateCache();
  const first = await run({ ...head, warehouse: 'Lagos', items }, rates({ 44200: 1450 }));
  assert.equal(first.res.ok, true);
  await run({ ...head, warehouse: 'IDUMOTA', items: [items[0]] }, rates({ 44200: 1600 }));
  spoil();
  assert.deepEqual(await byId(), { 'UID-8801-1': 1600, 'UID-8802-1': 1450 });
});

test('several sales at several rates and none that sold all it named of the bale: nothing is guessed', async () => {
  // Than 3 was at another store when the bale left whole; it came over and left whole too.
  reset([than('8801', 1), than('8801', 2), than('8801', 3, { wh: 'IDUMOTA' })]);
  await sellBales(['8801'], { 44200: 1450 });
  w.cellsOf('8801/3', 'IDUMOTA')[8] = 'Lagos';
  w.inventoryRepository.invalidateCache();
  await sellBales(['8801'], { 44200: 1500 });
  assert.deepEqual([w.rateCell('8801/1'), w.rateCell('8801/3')], [1450, 1500]);
  assert.deepEqual(await charged('8801/1', '8801/3'), [1450, 1500], 'the cells as the two sales left them');
  spoil();
  assert.deepEqual(await charged('8801/1', '8801/3'), [WRONG, WRONG]);
  // At one rate there is nothing to tell apart.
  reset([than('8801', 1), than('8801', 2), than('8801', 3, { wh: 'IDUMOTA' })]);
  await sellBales(['8801'], { 44200: 1450 });
  w.cellsOf('8801/3', 'IDUMOTA')[8] = 'Lagos';
  w.inventoryRepository.invalidateCache();
  await sellBales(['8801'], { 44200: 1450 });
  spoil();
  assert.deepEqual(await charged('8801/1', '8801/3'), [1450, 1450]);
});

test('a sale moved to the bale its goods left from, whose last than the same buyer then bought: that than at its own rate', async () => {
  // 8801 (one than) was entered, 8804 had left: the sale is moved there (✏️ Edit Bale), and 8804/3 is sold later.
  reset([than('8801', 1), ...bale('8804', 3)]);
  await sellBales(['8801'], { 44200: 1367 });
  await movesRepo.append([{
    movedOn: '2026-12-02', baleNo: '8804', design: '44200', shade: '1', container: 'Jul26', thans: 1,
    fromState: 'available @ Lagos', toState: 'sold @ Lagos', kind: 'salemove', ref: 'was 8801 @ Lagos', user: 'admin:777',
  }]);
  const [a, b] = [w.cellsOf('8801/1'), w.cellsOf('8804/1')];
  [a[0], b[0]] = ['8804', '8801'];
  w.inventoryRepository.invalidateCache();
  await w.tick();
  await sellThans(['8804/3'], 1495);
  spoil();
  assert.deepEqual(await charged('8804/3'), [1495]);
});

test('a sale that sold its goods and was then rejected: its own rate, never its twin\'s', async () => {
  reset([...bale('8801', 1), ...bale('8802', 1)]);
  const orig = queueRepo.updateStatus;
  queueRepo.updateStatus = async () => { throw new Error('sheet busy'); };
  try { await assert.rejects(sellThans(['8801/1'], 1450), /sheet busy/); } finally { queueRepo.updateStatus = orig; }
  const first = w.fake._store.get('ApprovalQueue')[1];
  assert.deepEqual([first[4], w.statusOf('8801/1')], ['pending', 'sold']);
  await w.inventoryService.rejectApproval(first[0], '888');
  assert.equal(first[4], 'rejected');
  await w.tick();
  const twin = await sellThans(['8801/1', '8802/1'], 1600);
  assert.equal(twin.res.ok, true);
  assert.deepEqual(w.book.debits.map((d) => [d.yards, d.pricePerYard]), [[30, 1450], [30, 1600]]);
  spoil();
  assert.deepEqual(await charged('8801/1', '8802/1'), [1450, 1600]);
});

test('a sale whose rates were never saved is no answer, and its twin is not one either', async () => {
  reset([...bale('8801', 1), ...bale('8802', 1)]);
  const first = await sellThans(['8801/1'], 1450);
  const row = w.queueRow(first.id);
  row[2] = JSON.stringify({ ...JSON.parse(row[2]), enrichment: { ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 } });
  await sellThans(['8801/1', '8802/1'], 1600);
  spoil();
  assert.deepEqual(await charged('8801/1', '8802/1'), [WRONG, 1600]);
});

test('an older sale beside one that wrote its rate on its rows: the row\'s cell tells which of the two sold it', async () => {
  // The bale left whole; than 1 came back, and what was on the shelf left again to the same buyer on the same day.
  for (const second of [1450, 1600]) {
    reset(bale('8801', 2));
    await sellBales(['8801'], { 44200: 1450 });
    overwriteRate(['8801/1', '8801/2'], WRONG);
    assert.equal((await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' })).res.ok, true);
    const again = await sellBales(['8801'], { 44200: second });
    assert.equal(requestOf(again.id).chargedOnRows, true);
    assert.deepEqual([w.rateCell('8801/1'), w.rateCell('8801/2')], [second, WRONG]);
    assert.deepEqual(await charged('8801/1', '8801/2'), [second, 1450]);
  }
});

test('a sale undone since keeps its own history lines: they are not the next sale\'s', async () => {
  reset([...bale('8801', 1, { design: '9037' }), ...bale('8804', 1)]);
  const first = await sellThans(['8801/1'], 1311);
  await run({ action: 'revert_sale_bundle', saleRefId: first.id, customer: 'Buyer One' });
  w.cellsOf('8801/1')[3] = '44200'; // re-described on the shelf
  w.inventoryRepository.invalidateCache();
  await sellBales(['8804', '8801'], { 44200: 1363, 9037: 1100 });
  spoil();
  assert.deepEqual(await charged('8801/1', '8804/1'), [1363, 1363]);
});

test('sold, returned and sold again to the same buyer on one day: the second sale\'s rate when it sold all it named, else the cell stands', async () => {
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
  assert.deepEqual(await charged('8801/1'), [1500], 'it named one than and sold one: this one');
  // The same when it left again with its whole bale (that sale names no than).
  reset(bale('8801', 2));
  const single = await sellThans(['8801/1'], 1450);
  await run({ ...w.requestOf(single.id), action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos', items: undefined });
  await sellBales(['8801'], { 44200: 1500 });
  assert.deepEqual(await charged('8801/1', '8801/2'), [1500, 1500]);
  overwriteRate(['8801/1', '8801/2'], WRONG);
  assert.deepEqual(await charged('8801/1', '8801/2'), [1500, 1500], 'the return names than 1: the first sale did not sell it this time');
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

test('without a line in the bale history only an approved sale with real rates stands', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  w.fake._store.set('BaleMovements', [w.MOVES]); // sold before the history was kept
  spoil();
  const sale = { ...w.requestOf(w.fake._store.get('ApprovalQueue')[1][0]) };
  const at = '2026-01-01T00:00:00.000Z';
  request({ ...sale, enrichment: rates({ 44200: 700 }) }, { status: 'rejected', at });
  request({ ...sale, enrichment: { ratePerUnitByDesign: { 44200: 0 } } }, { status: 'approved', at });
  assert.deepEqual(await charged('8801/1'), [1450]);
});

test('a twin rejected while the sale was running does not take the sale\'s line', async () => {
  reset(bale('8801', 2));
  const sale = await sellThans(['8801/1'], 1450);
  const T = Date.parse('2026-12-01T10:00:00.000Z');
  const iso = (seconds) => new Date(T + seconds * 1000).toISOString();
  w.fake._store.get('BaleMovements')[1][0] = iso(0);
  w.cellsOf('8801/1')[15] = iso(0);
  w.queueRow(sale.id)[6] = iso(20);
  request({ ...requestOf(sale.id), enrichment: { ratePerUnitByDesign: { 44200: 0 } } }, { status: 'rejected', at: iso(5) });
  // Nor does a return of the same buyer and day that names another than of the bale.
  request({ ...requestOf(sale.id), action: 'return_bundle', items: [{ packageNo: '8801', thanNo: 2 }], enrichment: undefined }, { status: 'approved', at: iso(6) });
  spoil();
  assert.deepEqual(await charged('8801/1'), [1450]);
});

test('lines of the same bale for another buyer, or for another day, do not hide a sale from before the history was kept', async () => {
  for (const later of [{ to: 'Buyer Two' }, { on: '2026-12-09' }]) {
    reset(bale('8801', 2));
    await sellThans(['8801/1'], 1450);
    w.fake._store.set('BaleMovements', [w.MOVES]);
    await sellThans(['8801/2'], 1500, later);
    spoil();
    assert.deepEqual(await charged('8801/1', '8801/2'), [1450, 1500]);
  }
});

test('a sale from before the history was kept, whose goods were moved to the bale they left from', async () => {
  reset([than('6147', 1, { uid: '' }), than('6148', 1, { uid: '' })]);
  await sellThans(['6147/1'], 1500);
  w.fake._store.set('BaleMovements', [w.MOVES]);
  await movesRepo.append([{
    movedOn: '2026-12-02', baleNo: '6148', design: '44200', shade: '1', container: 'Jul26', thans: 1,
    fromState: 'available @ Lagos', toState: 'sold @ Lagos', kind: 'salemove', ref: 'was 6147 @ Lagos', user: 'admin:777',
  }]);
  const [a, b] = [w.cellsOf('6147/1'), w.cellsOf('6148/1')];
  [a[0], b[0]] = ['6148', '6147'];
  spoil();
  assert.deepEqual(await charged('6148/1'), [1500]);
});

test('goods of a design with no price, sold at 0: said to be sold at 0, not "no rate on record"', async () => {
  reset(bale('8801', 1, { rate: 0 }));
  await sellThans(['8801/1'], 0);
  const [row] = await atChargedRates(await w.inventoryRepository.getAll(true));
  assert.deepEqual([row.pricePerYard, row.chargedNothing], [0, true]);
});

test('one sale of bales in two stores, each item with its own store', async () => {
  reset([...bale('8801', 1), ...bale('8802', 1, { wh: 'Kano office' })]);
  const row = (p, store) => ({ type: 'package', packageNo: p, warehouse: store });
  await run({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos',
    items: [row('8801', 'Lagos'), row('8802', 'Kano office')], yardsByDesign: { 44200: 60 } }, rates({ 44200: 1450 }));
  spoil();
  assert.deepEqual(await charged('8801/1', '8802/1'), [1450, 1450]);
});

test('a whole bale of two designs, the number of one part corrected since: both parts at what the ledger was debited', async () => {
  reset([than('8801', 1), than('8801', 2, { design: '9006' })]);
  await run({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos',
    items: [{ type: 'package', packageNo: '8801', design: '44200' }], yardsByDesign: { 44200: 60 } }, rates({ 44200: 1450, 9006: 1200 }));
  assert.deepEqual(w.book.debits.map((d) => [d.design, d.yards, d.pricePerYard]), [['44200', 60, 1450]]);
  await movesRepo.append([{
    movedOn: '2026-12-05', baleNo: '8810', design: '9006', shade: '1', container: 'Jul26', thans: 1,
    fromState: 'sold @ Lagos', toState: 'sold @ Lagos', kind: 'renumber', ref: 'was 8801', user: 'admin:777',
  }]);
  w.cellsOf('8801/2')[0] = '8810';
  spoil();
  assert.deepEqual(await charged('8801/1', '8810/2'), [1450, 1450]);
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
  const rows = await atChargedRates(await w.inventoryRepository.getAll(true));
  assert.deepEqual(rows.map((r) => [r.warehouse, r.pricePerYard]), [['Lagos', 1450], ['IDUMOTA', 1500]]);
  // Two containers in one store: the row's own id decides.
  reset([than('8801', 1, { uid: 'A' }), than('8801', 1, { uid: 'B', batch: 'Dec26' })]);
  const row = (uid) => ({ type: 'than', packageNo: '8801', thanNo: 1, baleUid: uid, yards: 30, design: '44200', shade: '1' });
  const base = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos' };
  await run({ ...base, items: [row('B')] }, rates({ 44200: 1500 }));
  await run({ ...base, items: [row('A')] }, rates({ 44200: 1450 }));
  spoil();
  assert.deepEqual(await byId(), { A: 1450, B: 1500 });
  // The older of the two carries no id of its own.
  for (const order of [['', 'B'], ['B', '']]) {
    reset([than('8801', 1, { uid: '', batch: 'Mar26' }), than('8801', 1, { uid: 'B' })]);
    for (const uid of order) await run({ ...base, items: [row(uid)] }, rates({ 44200: uid ? 1500 : 1450 }));
    spoil();
    assert.deepEqual(await byId(), { 'BAL-LEGACY-2': 1450, B: 1500 });
  }
  // One sale took the than of both, one design: at its rate, though its lines name two containers.
  reset([than('8801', 1, { uid: 'A', batch: 'Mar26' }), than('8801', 1, { uid: 'B' })]);
  await run({ ...base, items: [row('A'), row('B')] }, rates({ 44200: 1450 }));
  spoil();
  assert.deepEqual(await byId(), { A: 1450, B: 1450 });
  // One sale of both, the two of different designs: each at its own.
  reset([than('746', 1, { uid: 'A', batch: 'Mar26' }), than('746', 1, { uid: 'B', design: '9006' }), than('746', 2, { uid: 'C', design: '9006' })]);
  const item = (uid, no, design) => ({ ...row(uid), packageNo: '746', thanNo: no, design });
  await run({ ...base, items: [item('C', 2, '9006'), item('A', 1, '44200'), item('B', 1, '9006')] }, rates({ 44200: 1450, 9006: 1200 }));
  spoil();
  assert.deepEqual(await byId(), { A: 1450, B: 1200, C: 1200 });
  // The same with no container on record: the item's own design says which line is about it, and how many it named.
  reset([than('746', 1, { uid: 'A', batch: ' ' }), than('746', 2, { uid: 'A2', batch: ' ' }), than('746', 3, { uid: 'A3', batch: ' ' }), than('746', 1, { uid: 'B', batch: ' ', design: '9006' })]);
  await run({ ...base, items: [item('B', 1, '9006'), item('A', 1, '44200'), item('A2', 2, '44200')] }, rates({ 44200: 1450, 9006: 1200 }));
  await run({ ...base, items: [item('A', 1, '44200'), item('A3', 3, '44200')] }, rates({ 44200: 1500 })); // names A, sells A3
  spoil();
  assert.deepEqual(await byId(), { A: 1450, A2: 1450, A3: 1500, B: 1200 });
});

test('two old bales of one number and no ids: two sales whose lines name two designs are never told apart by guessing', async () => {
  const old = (design) => than('746', 1, { uid: '', batch: ' ', design });
  // What the doors send for a row without an id: its place in the sheet.
  const item = (design, place) => ({ type: 'than', packageNo: '746', thanNo: 1, baleUid: `BAL-LEGACY-${place}`, yards: 30, design, shade: '1' });
  const base = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos' };
  reset([old('44200'), old('9006')]);
  await run({ ...base, items: [item('44200', 2)] }, rates({ 44200: 1450 }));
  await run({ ...base, items: [item('9006', 3)] }, rates({ 9006: 1200 }));
  assert.deepEqual(w.book.debits.map((d) => [d.design, d.pricePerYard]), [['44200', 1450], ['9006', 1200]]);
  assert.deepEqual(Object.values(await byId()), [1450, 1200], 'the cells as sold');
  spoil();
  assert.deepEqual(Object.values(await byId()), [WRONG, WRONG]);
});

test('a bale re-described between two sales: the than that names itself by its id at its own rate, the rest at theirs', async () => {
  reset(bale('8801', 2));
  await sellBales(['8801'], { 44200: 1450 });
  await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  w.fake._store.get('Inventory').slice(1).forEach((r) => { r[3] = '9037'; });
  w.inventoryRepository.invalidateCache();
  await sellThans(['8801/1'], 1700);
  spoil();
  assert.deepEqual(await charged('8801/1', '8801/2'), [1700, 1450]);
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
  // A whole-bale item names no design: the line the sale wrote in the bale history does.
  reset([...bale('8804', 1), ...bale('8805', 1, { design: '9006' })]);
  await sellBales(['8804', '8805'], { 44200: 1450, 9006: 1200 }, { yardsByDesign: { 44200: 30, 9006: 30 } });
  overwriteRate(['8804/1', '8805/1'], WRONG);
  for (const now of ['44200', '7777', '9006']) { // as sold, a design the sale does not name, the OTHER design of the sale
    w.cellsOf('8804/1')[3] = now;
    w.inventoryRepository.invalidateCache();
    assert.deepEqual(await charged('8804/1', '8805/1'), [1450, 1200], now);
  }
  // With no line on record and a design the sale does not name, nobody can tell.
  w.fake._store.set('BaleMovements', [w.MOVES]);
  w.cellsOf('8804/1')[3] = '7777';
  w.inventoryRepository.invalidateCache();
  assert.deepEqual(await charged('8804/1', '8805/1'), [WRONG, 1200]);
});

test('a design corrected while the sale waited: the rate it was approved and debited at', async () => {
  reset([...bale('8801', 1), ...bale('8802', 1, { design: '9006' })]);
  const live = await w.inventoryRepository.getAll(true);
  const items = live.map((r) => ({ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: 30, design: r.design, shade: '1' }));
  w.cellsOf('8801/1')[3] = '9037'; // the items still say 44200
  w.inventoryRepository.invalidateCache();
  await run({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items }, rates({ 9006: 1200, 9037: 1700 }));
  assert.deepEqual(w.book.debits.map((d) => [d.design, d.pricePerYard]).sort(), [['9006', 1200], ['9037', 1700]]);
  spoil();
  assert.deepEqual(await charged('8801/1', '8802/1'), [1700, 1200]);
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
  const row = { design: '44200', arrivalBatch: 'Jul26' };
  const bundle = (map, o = {}) => ({ action: 'sale_bundle', enrichment: rates(map), ...o });
  const two = bundle({ 44200: 1450, 9006: 1200 });
  const line = (design, container = 'Jul26') => ({ design, container });
  const T = { type: 'than', design: '9006' };
  const ask = (aj, item, lines) => rateOnSale({ aj, item, lines }, row);
  assert.equal(ask(two), 1450);
  assert.equal(ask(two, T), 1200, 'the item says what it was sold as');
  assert.equal(ask(two, T, [line('44200')]), 1450, 'the history line goes before the item');
  assert.equal(ask(two, T, [line('44200', 'Mar26'), line('9006')]), 1200, 'the line of the row\'s own container');
  assert.equal(ask(two, T, [line('44200', ''), line('9006')]), null, 'two designs that could both be this row');
  assert.equal(ask(two, { type: 'package' }, [line('9006'), line('44200')]), 1200, 'a whole-bale item is debited at its first row\'s design');
  assert.equal(ask(two, T, [line('')]), null, 'a line that names no design');
  assert.equal(rateOnSale({ aj: two, item: T, lines: [line('44200')] }, { design: '9006' }), 1450, 'a row with no container on it');
  assert.equal(ask(bundle({ 9006: 1200 })), 1200, 'one rate for everything');
  assert.equal(ask(bundle({ 9006: 1200, 9037: 1200 })), 1200);
  assert.equal(ask(bundle({ 9006: 1200, 9037: 1300 })), null);
  assert.equal(ask({ action: 'sell_package', design: '9037', enrichment: rates({ 9037: 1300, 44200: 5 }) }), 1300);
  assert.equal(ask(bundle({ 44200: 0 })), 0, 'executed at no rate');
  assert.equal(ask({ action: 'sale_bundle', enrichment: { ratePerUnitByDesign: { 44200: 1450, 9006: 0 } } }, T, [line('44200')]), 1450, 'an old request without a unit');
  for (const none of [{}, { action: 'sale_bundle' }, { action: 'sale_bundle', enrichment: null }, { action: 'sale_bundle', enrichment: { ratePerUnitByDesign: { 44200: 0 } } }, bundle({})]) {
    assert.equal(ask(none), null);
    assert.equal(ask(none, { design: '44200' }), null);
    assert.equal(ask(none, T, [line('44200')]), null);
  }
});

/* ── a sale from before RET-9: whose goods came back since ── */

const older = w.req('services/chargedRate')._internals;

test('returnedThans: every than an approved return names, by the moment it was closed; whole bales as than 0', () => {
  const at = '2026-12-05T10:00:00.000Z';
  const r = (actionJSON, o = {}) => ({ requestId: 'x', status: 'approved', createdAt: '2026-12-01T10:00:00.000Z', resolvedAt: at, actionJSON, ...o });
  const T = Date.parse(at);
  const got = older.returnedThans([
    r({ action: 'return_than', packageNo: '771', thanNo: '2', warehouse: 'Lagos' }),
    r({ action: 'return_package', packageNo: 772, warehouse: 'Lagos' }),
    r({ action: 'return_thans', packageNo: '773', thanNos: [1, 3], warehouse: 'Lagos' }),
    r({ action: 'return_bundle', items: [{ packageNo: '774', thanNo: 1, warehouse: 'IDUMOTA', baleUid: 'U1' }, null] }),
    r({ action: 'return_thans', packageNo: '775' }), r({ action: 'return_bundle' }), // nothing named
    r({ action: 'return_than', packageNo: '776', thanNo: 1 }, { status: 'rejected' }),
    r({ action: 'sell_than', packageNo: '777', thanNo: 1 }), r({ action: 'return_thans_note', packageNo: '778' }),
  ]);
  const named = { baleUid: '', at: T, listed: false };
  assert.deepEqual(got, [
    { packageNo: '771', thanNo: 2, warehouse: 'Lagos', ...named },
    { packageNo: '772', thanNo: 0, warehouse: 'Lagos', ...named },
    { packageNo: '773', thanNo: 1, warehouse: 'Lagos', ...named },
    { packageNo: '773', thanNo: 3, warehouse: 'Lagos', ...named },
    { packageNo: '774', thanNo: 1, warehouse: 'IDUMOTA', ...named, baleUid: 'U1' },
  ]);
  assert.deepEqual([...older.undoneSales([r({ action: 'revert_sale_bundle', saleRefId: 'S1' })])], [['S1', T]], 'an undo by the moment it was closed too');
});

test('…a return or an undo that lists what came back is read by its list, whatever it names', () => {
  const at = '2026-12-05T10:00:00.000Z';
  const T = Date.parse(at);
  const r = (actionJSON) => ({ requestId: 'x', status: 'approved', createdAt: at, resolvedAt: at, actionJSON });
  const cameBack = [{ packageNo: '773', thanNo: 1, warehouse: 'Lagos', baleUid: 'U1' }, { packageNo: '773', thanNo: 2, warehouse: 'Lagos', baleUid: 'BAL-LEGACY-9' }];
  const listed = { warehouse: 'Lagos', at: T, listed: true };
  const want = [{ packageNo: '773', thanNo: 1, baleUid: 'U1', ...listed }, { packageNo: '773', thanNo: 2, baleUid: '', ...listed }];
  assert.deepEqual(older.returnedThans([r({ action: 'return_thans', packageNo: '773', thanNos: [1, 2, 3], warehouse: 'Lagos', cameBack })]), want);
  assert.deepEqual(older.returnedThans([r({ action: 'return_thans', cameBack: [{ packageNo: '773', thanNo: 2, warehouse: 'Lagos', container: 'Mar26' }] })]),
    [{ packageNo: '773', thanNo: 2, baleUid: '', ...listed, container: 'Mar26' }], 'one with no id of its own, by its container');
  const undo = r({ action: 'revert_sale_bundle', saleRefId: 'S1', cameBack });
  assert.deepEqual(older.returnedThans([undo]), want);
  assert.deepEqual([...older.undoneSales([undo])], [], 'it did not undo the sale as a whole');
  assert.deepEqual(older.returnedThans([r({ action: 'return_thans', packageNo: '773', thanNos: [1], cameBack: [] })]), [], 'nothing came back');
  assert.deepEqual(older.returnedThans([r({ action: 'revert_sale_bundle', saleRefId: 'S1' })]), [], 'an older undo is read by undoneSales');
});

test('cameBackAfter: this than, in this store, after the sale, and written again since', () => {
  const day = (n) => Date.parse(`2026-12-0${n}T10:00:00.000Z`);
  const r = { packageNo: '801', thanNo: 1, warehouse: 'Lagos', baleUid: 'U1', updatedAt: '2026-12-08T10:00:00.000Z' };
  const back = { packageNo: '771', thanNo: 1, warehouse: 'lagos', baleUid: '', at: day(5) };
  const ask = (x, o = {}, since = day(3)) => older.cameBackAfter(since, { ...r, ...o }, ['801', '771'], [{ ...back, ...x }]);
  assert.equal(ask({}), true, 'under a number the bale went by then');
  assert.equal(ask({ thanNo: 0 }), true, 'the whole bale');
  assert.equal(ask({ warehouse: '' }), true, 'a request that names no store');
  assert.equal(ask({ thanNo: 2 }), false, 'another than');
  assert.equal(ask({ packageNo: '900' }), false, 'another bale');
  assert.equal(ask({ packageNo: '900', warehouse: '' }), false);
  assert.equal(ask({ warehouse: 'IDUMOTA' }), false, 'the same number in another store');
  assert.equal(ask({}, {}, day(6)), false, 'before the sale');
  assert.equal(ask({}, { updatedAt: '2026-12-04T10:00:00.000Z' }), false, 'named, and left where it was');
  assert.equal(ask({}, { updatedAt: '' }), false, 'only named, and the row does not say when it was written');
  assert.equal(ask({ listed: true }, { updatedAt: '' }), true, 'listed: it came back, whatever wrote the row since');
  assert.equal(ask({ listed: true }, {}, day(6)), false, '…but before the sale');
  assert.equal(ask({ listed: true }, { updatedAt: '2026-12-04T10:00:00.000Z' }), false, 'a than that is back and sold was written again: this is another bale\'s');
  const inContainer = (theirs, his) => ask({ listed: true, container: theirs }, { arrivalBatch: his });
  assert.deepEqual([inContainer('Mar26', 'Jul26'), inContainer('Mar26', 'mar26 '), inContainer('Mar26', ''), inContainer('', 'Jul26')], [false, true, true, true]);
  assert.equal(ask({ baleUid: 'U1', packageNo: '900' }), true, 'one id is one row, whatever its number');
  assert.equal(ask({ baleUid: 'U2' }), false, 'and two ids are two');
  assert.equal(ask({ baleUid: 'U2' }, { baleUid: 'BAL-LEGACY-7' }), true, 'a sheet position is no id');
  assert.equal(older.cameBackAfter(day(3), r, ['801'], undefined), false);
});
