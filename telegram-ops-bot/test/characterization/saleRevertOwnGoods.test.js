'use strict';

/**
 * FIX-REVERTGOODS — ↩️ Revert this sale puts back only the goods THAT sale
 * sold.
 *
 * A bale can leave in two parts: one than to one customer, the rest to
 * another. Undoing the second sale put the first customer's than back on the
 * shelf too, with its credit on the wrong statement. Real executors over
 * in-memory sheets; made-up names and numbers.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');

const { than, reset, sellThans, sellBales, run, rates, approve, request, statusOf, cellsOf, credited, book } = w;
const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));
const revert = (sale, customer = 'Buyer One') => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer });
const states = (...tokens) => tokens.map((t) => `${t} ${statusOf(t)}`);

test('a whole bale sold after one than of it had gone to somebody else: that than stays sold, and is named', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2)]);
  await sellThans(['8801/1'], 1400, { to: 'Buyer Two' });
  const sale = await sellBales(['8801', '8802'], { 44200: 1450 });
  const { res } = await revert(sale);
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(states('8801/1', '8801/2', '8801/3', '8802/1'), ['8801/1 sold', '8801/2 available', '8801/3 available', '8802/1 available']);
  assert.equal(cellsOf('8801/1')[11], 'Buyer Two');
  assert.deepEqual(book.credits.map((c) => [c.customer, c.yards, c.pricePerYard]), [['Buyer One', 120, 1450]]);
});

test('the approving admin is told which goods were left', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1400, { to: 'Buyer Two' });
  const sale = await sellBales(['8801'], { 44200: 1450 });
  const id = request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  await approve(id, '777');
  const last = await approve(id, '888');
  assert.match(last.reply, /Left as they are: 8801\/1 \(sold by another sale\)/);
  assert.equal(credited(), 43500);
});

test('a than the same customer bought on another day is another sale\'s too; under another registered spelling it is this one\'s', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1'], 1400, { to: 'Buyer Two', on: '2026-11-20' });
  const sale = await sellBales(['8801'], { 44200: 1450 }, { to: 'Buyer Two' });
  cellsOf('8801/2')[11] = 'Byer Two'; // re-typed on the sheet since
  w.inventoryRepository.invalidateCache();
  await revert(sale, 'Buyer Two');
  assert.deepEqual(states('8801/1', '8801/2', '8801/3'), ['8801/1 sold', '8801/2 available', '8801/3 available']);
  assert.equal(credited(), 87000);
});

test('a sale that named a than somebody else already had: it stays theirs', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1400, { to: 'Buyer Two' });
  const sale = await sellThans(['8801/1', '8801/2'], 1450);
  await revert(sale);
  assert.deepEqual(states('8801/1', '8801/2'), ['8801/1 sold', '8801/2 available']);
  assert.equal(credited(), 43500);
  // Nothing of it was sold by this sale at all: refused, and said why.
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1400, { to: 'Buyer Two' });
  const none = await sellBales(['8801'], { 44200: 1450 });
  w.queueRow(none.id)[4] = 'approved';
  const { res } = await revert(none);
  assert.equal(res.ok, false);
  assert.match(res.message, /Nothing was reverted: 8801\/1 \(sold by another sale\)\./);
  assert.equal(statusOf('8801/1'), 'sold');
});

test('one number on bales of two containers: the row the sale\'s item names goes back, not the first one of that number', async () => {
  reset([than('8801', 1, { uid: 'A', batch: 'Mar26' }), than('8801', 1, { uid: 'B' })]);
  const row = (uid) => ({ type: 'than', packageNo: '8801', thanNo: 1, baleUid: uid, yards: 30, design: '44200', shade: '1' });
  const base = { action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos' };
  await run({ ...base, items: [row('A')] }, rates({ 44200: 1400 }));
  const second = await run({ ...base, items: [row('B')] }, rates({ 44200: 1450 }));
  await revert(second);
  assert.deepEqual(w.fake._store.get('Inventory').slice(1).map((r) => [r[17], r[7]]), [['A', 'sold'], ['B', 'available']]);
  assert.equal(credited(), 43500);
});

test('a sold row with no buyer on it goes back, as before', async () => {
  reset(bale('8801', 2));
  const sale = await sellBales(['8801'], { 44200: 1450 });
  cellsOf('8801/1')[11] = '';
  w.inventoryRepository.invalidateCache();
  await revert(sale);
  assert.deepEqual(states('8801/1', '8801/2'), ['8801/1 available', '8801/2 available']);
  assert.equal(credited(), 87000);
});
