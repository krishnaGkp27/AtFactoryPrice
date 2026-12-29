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

const { than, reset, request, requestOf, rates, tick, book, rateCell, run, sellThans, sellBales, cellsOf } = w;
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
