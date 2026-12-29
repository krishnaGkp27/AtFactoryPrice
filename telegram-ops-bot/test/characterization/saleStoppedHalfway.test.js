'use strict';

/**
 * A bundle sale that stopped half-way (a redeploy, a refused write) and is
 * approved again (QTA-2): what the second Approve books, and whose goods it
 * takes back. Real executors over in-memory sheets; made-up names and numbers.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');

const { than, reset, request, requestOf, rates, tick, book, rateCell, run, sellThans, sellBales, cellsOf, queueRow, statusOf } = w;
const baleRenumber = w.req('services/baleRenumber');
const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));
const debits = () => book.debits.map((d) => [d.design, d.yards, d.pricePerYard]).sort();

/** 🧵 Sell Bundles sold 8801 and 8802 and wrote its Transactions row; nothing after it. */
async function stopped(saved) {
  reset([...bale('8801', 2), ...bale('8802', 2, { design: '9006' })]);
  const items = (await w.inventoryRepository.getAll(true)).map((r) => ({ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: r.yards, design: r.design, shade: r.shade }));
  const id = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items, ...(saved ? { enrichment: saved } : {}) });
  await w.req('services/stockEngine').sellItems(items.map((i) => ({ ...i, warehouse: 'Lagos' })), 'Buyer One', '2026-12-01',
    { rateFor: (r) => (r.design === '9006' ? 1200 : 1450) }, { event: 'sale', approvalId: id, adminId: '777' });
  await w.req('repositories/transactionsRepository').append({
    user: '555', action: 'sale_bundle', design: '', color: '', qty: 120, before: '4 thans', after: 'sold', status: 'approved',
    salesDate: '2026-12-01', customerName: 'Buyer One', saleRefId: id, pricePerYard: 1450, amountPaid: 0, customerId: 'CUS-1',
  });
  return id;
}

test('FIX-HALFBOOKED: approved again, the ledger is debited at the rates typed now, never at the door\'s placeholder of 0', async () => {
  const placeholder = { ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 };
  for (const saved of [placeholder, undefined]) {
    const id = await stopped(saved);
    const res = await w.inventoryService.executeApprovedAction(id, '777', rates({ 44200: 1450, 9006: 1200 }));
    await tick();
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(debits(), [['44200', 60, 1450], ['9006', 60, 1200]]);
    assert.deepEqual([rateCell('8801/1'), rateCell('8802/1')], [1450, 1200]);
  }
});

test('…and at the rates that run saved, when it got that far: what is typed now is not the record', async () => {
  const id = await stopped(rates({ 44200: 1450, 9006: 1200 }));
  const res = await w.inventoryService.executeApprovedAction(id, '777', rates({ 44200: 9, 9006: 9 }));
  await tick();
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(debits(), [['44200', 60, 1450], ['9006', 60, 1200]]);
  assert.deepEqual(requestOf(id).enrichment.ratePerUnitByDesign, { 44200: 1450, 9006: 1200 });
});

test('FIX-COVERSROW: a than another approved sale sold is not taken back and sold again because its label changed', async () => {
  const item = (no, uid) => ({ type: 'than', packageNo: no, thanNo: 1, baleUid: uid, yards: 30, design: '44200', shade: '1' });
  const base = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01' };
  const changes = {
    'the bale number was corrected': async () => {
      await baleRenumber.record({ from: '8801', to: '8810', design: '44200', container: 'Jul26', shade: '1', thans: 1, state: 'sold @ Lagos', user: 'admin:777', stores: ['Lagos'] });
      cellsOf('8801/1')[0] = '8810';
      return { ...base, warehouse: 'Lagos', items: [item('8810', 'UID-8801-1'), item('8802', 'UID-8802-1')] };
    },
    'the store was renamed': async () => {
      w.fake._store.get('Inventory').slice(1).forEach((r) => { r[8] = 'Lagos Island'; });
      return { ...base, warehouse: 'Lagos Island', items: [item('8801', 'UID-8801-1'), item('8802', 'UID-8802-1')] };
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    reset([...bale('8801', 1), ...bale('8802', 1)]);
    await sellThans(['8801/1'], 1450);
    const twin = await change();
    w.inventoryRepository.invalidateCache();
    const { res } = await run(twin, rates({ 44200: 1600 }));
    assert.equal(res.ok, true, `${name}: ${res.message}`);
    assert.deepEqual(debits(), [['44200', 30, 1450], ['44200', 30, 1600]], `${name}: 8801/1 is charged once`);
    assert.match(res.bundleReport.failedItems.map((f) => f.reason).join(), /already sold to Buyer One on 2026-12-01 under request/, name);
    assert.deepEqual(w.fake._store.get('Inventory').slice(1).map((r) => [r[17], Number(r[9])]), [['UID-8801-1', 1450], ['UID-8802-1', 1600]], name);
  }
});

test('…another than of the same bale is still this sale\'s own, and a whole-bale sale is matched by its number as before', async () => {
  reset(bale('8801', 2));
  const sale = await sellThans(['8801/1'], 1450);
  // The other than, sold by a run of its own that stopped before its books.
  const id = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items: [{ type: 'than', packageNo: '8801', thanNo: 2, baleUid: 'UID-8801-2', yards: 30, design: '44200', shade: '1' }] });
  await w.req('services/stockEngine').sellItems([{ type: 'than', packageNo: '8801', thanNo: 2, baleUid: 'UID-8801-2', warehouse: 'Lagos' }], 'Buyer One', '2026-12-01', { rateFor: () => 1500 }, { event: 'sale', approvalId: id, adminId: '777' });
  const res = await w.inventoryService.executeApprovedAction(id, '777', rates({ 44200: 1500 }));
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(debits(), [['44200', 30, 1450], ['44200', 30, 1500]]);
  assert.equal(w.queueRow(sale.id)[4], 'approved');
  // A whole-bale sale names no row.
  reset(bale('8801', 1));
  await sellBales(['8801'], { 44200: 1450 });
  const twin = await sellThans(['8801/1'], 1600);
  assert.equal(twin.res.ok, false);
  assert.deepEqual(debits(), [['44200', 30, 1450]]);
});

/* ── another sale of the same customer and day (the independent check, 29-Dec-2026) ── */

const queueRepo = w.req('repositories/approvalQueueRepository');
const inventoryRepo = w.inventoryRepository;
const stockEngine = w.req('services/stockEngine');
/** Let `obj[fn]` fail from its `from`-th call on, while `work` runs. */
async function refusing(obj, fn, from, work) {
  const orig = obj[fn];
  let n = 0;
  obj[fn] = async (...a) => { n += 1; if (n >= from) throw new Error('Google Sheets is rate-limiting writes right now'); return orig(...a); };
  try { return await work(); } finally { obj[fn] = orig; }
}
/** A sale's first run, its ledger rows on the Ledger sheet too (the offline world only notes them), stopped at the write that closes it. */
async function closingRefused(items, map, enrichment = rates(map)) {
  const id = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items, enrichment: { ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 } });
  await assert.rejects(refusing(queueRepo, 'updateStatus', 1, () => w.inventoryService.executeApprovedAction(id, '777', enrichment)));
  await tick();
  assert.equal(queueRow(id)[4], 'pending');
  return id;
}
const whole = (packageNo) => ({ type: 'package', packageNo, warehouse: 'Lagos' });

test('a sale finished by its second Approve is not charged for goods his OTHER sale of that day sold', async () => {
  // The first sale: bale 8801 of 9006. The second names it again beside 8802
  // of 44200, sells 8802 alone, writes its Transactions row and stops.
  reset([...bale('8801', 2, { design: '9006' }), ...bale('8802', 2)]);
  const first = await sellBales(['8801'], { 9006: 2000 });
  const id = await closingRefused([whole('8801'), whole('8802')], { 9006: 2000, 44200: 1450 });
  book.debits = []; // what the first run debited never reached the Ledger sheet here
  const res = await w.inventoryService.executeApprovedAction(id, '888', rates({ 9006: 2000, 44200: 1450 }));
  await tick();
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(debits(), [['44200', 60, 1450]], 'its own bale, and nothing of the first sale\'s');
  assert.match(res.bundleReport.failedItems.map((f) => `${f.packageNo}: ${f.reason}`).join(), new RegExp(`^8801: already sold to Buyer One on 2026-12-01 under request R-${first.id.slice(0, 4).toUpperCase()} — a duplicate, not sold again$`));
  assert.equal(res.bundleReport.appliedYards, 60);
});

test('…and when its own thans cannot be told from the other sale\'s, nothing is debited: the missing entries are named', async () => {
  // The first sale sold 8801 and 8803; 8801 came back with no request on
  // record, and this one sold it again beside 8802. Its Transactions row says
  // four thans; without what looks like the first sale's, two are left.
  const world = async (names) => {
    reset([...bale('8801', 2), ...bale('8802', 2), ...bale('8803', 2)]);
    await sellBales(['8801', '8803'], { 44200: 1450 });
    await stockEngine.returnPackage('8801', { warehouse: 'Lagos' }, { event: 'return', adminId: '777' });
    await tick();
    const stoppedAt = await closingRefused(names.map(whole), { 44200: 1450 });
    book.debits = [];
    return stoppedAt;
  };
  // It names nothing the first sale still has: every than it sold is there, and all are its own.
  const plain = await w.inventoryService.executeApprovedAction(await world(['8801', '8802']), '888', rates({ 44200: 1450 }));
  assert.deepEqual([plain.ok, debits()], [true, [['44200', 120, 1450]]]);
  const id = await world(['8801', '8802', '8803']);
  const res = await w.inventoryService.executeApprovedAction(id, '888', rates({ 44200: 1450 }));
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(debits(), []);
  assert.deepEqual(res.erpFailures.map((f) => f.stage), ['sale ledger and invoice (bundle)']);
  assert.match(res.erpFailures[0].error, /this request sold 4 than\(s\).*Compare Buyer One's statement with this request's Transactions row and post what is missing/);
});

test('a missing book entry is written at the rates the first run stamped on its rows, whatever is typed the second time', async () => {
  const id = await stopped({ ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 });
  const res = await w.inventoryService.executeApprovedAction(id, '888', rates({ 44200: 1500, 9006: 1300 }));
  await tick();
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(debits(), [['44200', 60, 1450], ['9006', 60, 1200]]);
});

test('…but the stamp is not the rate charged when the first run charged nothing, or the rows of a design carry two rates', async () => {
  const again = async (first, map) => {
    const id = await stopped({ ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 });
    Object.entries(first).forEach(([t, rate]) => { cellsOf(t)[9] = String(rate); });
    inventoryRepo.invalidateCache();
    const res = await w.inventoryService.executeApprovedAction(id, '888', rates(map));
    await tick();
    assert.equal(res.ok, true, res.message);
    return debits().map(([design, , rate]) => [design, rate]);
  };
  // Approved at 0 both times: the cells still read the list price, and nobody is charged it.
  assert.deepEqual(await again({ '8801/1': 1000, '8801/2': 1000 }, { 44200: 0, 9006: 1200 }), [['44200', 0], ['9006', 1200]]);
  // No price on the rows: the rate typed now.
  assert.deepEqual(await again({ '8801/1': 0, '8801/2': 0 }, { 44200: 1500, 9006: 1200 }), [['44200', 1500], ['9006', 1200]]);
  // Two rates on one design's rows: neither is taken for the design's.
  assert.deepEqual(await again({ '8801/1': 1450, '8801/2': 1300 }, { 44200: 1500, 9006: 1200 }), [['44200', 1500], ['9006', 1200]]);
});

test('sold, brought back and sold again on one day, and the second sale stopped before its books: the next Approve books it', async () => {
  const back = {
    'an approved return': () => run({ action: 'return_package', packageNo: '8801', warehouse: 'Lagos' }),
    'the first sale undone': (first) => run({ action: 'revert_sale_bundle', saleRefId: first.id, customer: 'Buyer One' }),
  };
  for (const [how, comeBack] of Object.entries(back)) {
    reset(bale('8801', 2));
    const first = await sellBales(['8801'], { 44200: 1450 });
    await comeBack(first);
    const id = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items: [whole('8801')] });
    await stockEngine.sellItems([whole('8801')], 'Buyer One', '2026-12-01', { rateFor: () => 1500 }, { event: 'sale', approvalId: id, adminId: '777' });
    await tick();
    book.debits = [];
    const res = await w.inventoryService.executeApprovedAction(id, '888', rates({ 44200: 1500 }));
    assert.equal(res.ok, true, `${how}: ${res.message}`);
    assert.deepEqual(debits(), [['44200', 60, 1500]], how);
    assert.equal(rateCell('8801/1'), 1500, how);
  }
});

test('goods an undo left sold stay on the undone sale\'s books: a waiting twin does not take them and charge them again', async () => {
  reset([...bale('8801', 2), ...bale('8802', 2), ...bale('8803', 2)]);
  const first = await sellBales(['8801', '8802'], { 44200: 1450 });
  await refusing(inventoryRepo, 'markPackageAvailable', 2, () => run({ action: 'revert_sale_bundle', saleRefId: first.id, customer: 'Buyer One' }));
  assert.deepEqual([statusOf('8801/1'), statusOf('8802/1')], ['available', 'sold']);
  book.debits = [];
  const twin = await sellBales(['8802', '8803'], { 44200: 1450 });
  assert.equal(twin.res.ok, true, twin.res.message);
  assert.deepEqual(debits(), [['44200', 60, 1450]], '8803 alone');
  assert.match(twin.res.bundleReport.failedItems[0].reason, /already sold to Buyer One .* a duplicate, not sold again/);
});
