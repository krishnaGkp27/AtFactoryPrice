'use strict';

/**
 * RET-9, first half (owner, 29-Dec-2026): goods already sold keep the rate
 * their own customer was charged.
 *
 * Until that day a later sale of another than of the same bale, and an
 * approved 💲 Update Price, wrote over the rate cell of thans sold earlier — and
 * a return is credited at that cell. These tests run the real executors over
 * in-memory sheets and read the cells back, for every sale door; then the
 * screens that read TODAY's price, which must not mistake an old sale's rate
 * for it.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');

const { than, reset, sellThans, sellBales, snapSale, sellOneThan, newPrice, rateCell, statusOf } = w;
const pricing = w.req('services/pricingService');
/** Bale 8801: four thans on the shelf at 1,000, one on the road. */
const bale = () => [...[1, 2, 3, 4].map((t) => than('8801', t)), than('8801', 5, { status: 'in_transit' })];

test('a later sale of the same bale leaves the earlier customer\'s rate alone; the unsold rest takes the new one as before', async () => {
  reset(bale());
  await sellThans(['8801/1'], 1450);
  assert.deepEqual([1, 2, 3, 4, 5].map((t) => rateCell(`8801/${t}`)), [1450, 1450, 1450, 1450, 1450]);
  await sellThans(['8801/2'], 1600, { to: 'Buyer Two', on: '2026-12-05' });
  assert.deepEqual([1, 2, 3, 4, 5].map((t) => rateCell(`8801/${t}`)), [1450, 1600, 1600, 1600, 1600]);
});

test('a new price changes the shelf and the road, never goods already sold; a design sold out changes nothing', async () => {
  reset([...bale(), than('9901', 1, { design: '9006' })]);
  await sellThans(['8801/1'], 1450);
  const { res } = await newPrice('44200', 1700);
  assert.equal(res.ok, true);
  assert.deepEqual([1, 2, 3, 4, 5].map((t) => rateCell(`8801/${t}`)), [1450, 1700, 1700, 1700, 1700]);
  assert.equal(rateCell('9901/1'), 1000, 'another design');
  await sellThans(['9901/1'], 1200);
  const sold = await newPrice('9006', 1900);
  assert.equal(sold.res.ok, true);
  assert.equal(rateCell('9901/1'), 1200);
  assert.equal(await w.inventoryRepository.updatePrice({ design: '9006' }, 1900), 0, 'nothing of it is left to price');
});

test('Snap Sale and the single-than sale write the charged rate in the write that sells, and leave earlier thans alone', async () => {
  reset(bale());
  await sellOneThan('8801/1', '44200', 1450);
  await sellOneThan('8801/2', '44200', 1500, { to: 'Buyer Two' });
  assert.deepEqual([1, 2, 3, 4].map((t) => rateCell(`8801/${t}`)), [1450, 1500, 1500, 1500]);
  // Snap Sale takes what is left of the bale at its own rate.
  const sheets = w.req('repositories/sheetsClient');
  const writes = [];
  const orig = sheets.batchUpdateRanges;
  sheets.batchUpdateRanges = async (s, u) => { if (s === 'Inventory') writes.push(u.map((x) => x.range)); return orig(s, u); };
  try { await snapSale('8801', '44200', 1600, { to: 'Buyer Three', yards: 60, thans: 2 }); } finally { sheets.batchUpdateRanges = orig; }
  assert.deepEqual([1, 2, 3, 4, 5].map((t) => rateCell(`8801/${t}`)), [1450, 1500, 1600, 1600, 1600]);
  assert.deepEqual(writes[0], ['H4:P4', 'H5:P5'], 'the sale itself');
  assert.deepEqual(writes.slice(1), [['J6', 'P6']], 'then the one than still on the road');
  assert.deepEqual(w.book.debits.map((d) => d.pricePerYard), [1450, 1500, 1600]);
  // With no rate typed a than keeps the price it had.
  reset(bale());
  await snapSale('8801', '44200', 0);
  assert.equal(rateCell('8801/1'), 1000);
  assert.equal(statusOf('8801/1'), 'sold');
});

test('a whole-bale sale of two bales: each keeps its rate through later sales and price updates', async () => {
  reset([than('8801', 1), than('8801', 2), than('8802', 1), than('8802', 2)]);
  await sellBales(['8801'], { 44200: 1450 });
  await sellBales(['8802'], { 44200: 1550 }, { to: 'Buyer Two' });
  await newPrice('44200', 1900);
  assert.deepEqual(['8801/1', '8801/2', '8802/1', '8802/2'].map((t) => rateCell(t)), [1450, 1450, 1550, 1550]);
});

test('today\'s price is read from goods that are not sold; only a sold-out design falls back to its last rate', () => {
  const row = (status, price, design = '44200', shade = '1') => ({ status, pricePerYard: price, design, shade });
  const rows = [row('available', 1700), row('in_transit', 1700), row('sold', 1450)];
  assert.deepEqual(pricing.resolveSalePrice(rows, '44200'), { price: 1700, mixed: false });
  assert.deepEqual(pricing.resolveSalePrice([row('available', 1600), row('available', 1700), row('sold', 900)], '44200'), { price: 1700, mixed: true });
  assert.deepEqual(pricing.resolveSalePrice([row('sold', 1450), row('SOLD', 1500)], '44200'), { price: 1500, mixed: true });
  assert.deepEqual(pricing.resolveSalePrice([row('available', 0), row('sold', 1450)], '44200', '1'), { price: 1450, mixed: false }, 'a new container with no price yet');
  assert.deepEqual(pricing.resolveSalePrice([], '44200'), { price: 0, mixed: false });
});

test('the bale card reads the price of what is left of the bale, not the rate a than of it was sold at', async () => {
  reset(bale());
  await sellThans(['8801/1'], 1450);
  await newPrice('44200', 1700);
  assert.equal((await w.inventoryService.getPackageSummary('8801')).pricePerYard, 1700);
  await sellThans(['8801/2', '8801/3', '8801/4'], 1650);
  w.fake._store.get('Inventory')[5][7] = 'sold'; // the one on the road, arrived and sold
  w.inventoryRepository.invalidateCache();
  assert.equal((await w.inventoryService.getPackageSummary('8801')).pricePerYard, 1450, 'sold out: the first than, as before');
  assert.equal(pricing.balePriceOf([undefined, { status: 'sold', pricePerYard: 5 }]), 5);
  assert.equal(pricing.balePriceOf([]), 0);
});

test('a than added with Edit Bale takes the bale\'s price, not the rate of a than sold earlier', async () => {
  reset(bale());
  await sellThans(['8801/1'], 1450);
  await newPrice('44200', 1700);
  const edit = w.req('services/baleEditService');
  const rows = (await w.inventoryRepository.getAll(true)).filter((r) => r.packageNo === '8801');
  const { baleKey } = w.req('services/baleIdentity');
  const res = await edit.apply({
    action: 'edit_bale', baleKey: baleKey(rows[0]), packageNo: '8801', warehouse: 'Lagos',
    snapshot: edit.snapshotOf(rows), edits: { header: {}, yards: {}, add: [{ yards: 30 }] },
  }, '777');
  assert.equal(res.ok, true, res.message);
  assert.equal(rateCell('8801/6'), 1700);
  assert.equal(statusOf('8801/6'), 'available');
});

test('goods that come back take today\'s price on the shelf; the credit stays the sale\'s own', async () => {
  const back = async (...tokens) => { for (const t of tokens) { const [p, n] = t.split('/'); await w.run({ action: 'return_than', packageNo: p, thanNo: Number(n), warehouse: 'Lagos' }); } };
  // The rest of its bale decides…
  reset([than('8801', 1), than('8801', 2), than('8809', 1, { rate: 1200 })]);
  await sellThans(['8801/1'], 1450);
  await newPrice('44200', 1700);
  w.cellsOf('8809/1')[9] = '1200';
  w.inventoryRepository.invalidateCache();
  await back('8801/1');
  assert.deepEqual([rateCell('8801/1'), w.credited()], [1700, 43500]);
  // …else the unsold goods of the same design and shade, in any store; never another shade's.
  reset([than('8801', 1), than('8801', 2), than('8802', 1, { wh: 'Kano office', rate: 1700 }), than('8803', 1, { shade: '2', rate: 1900 }), than('8804', 1, { shade: '', rate: 1950 })]);
  await sellBales(['8801'], { 44200: 1450 });
  const whole = await w.run({ action: 'return_package', packageNo: '8801', warehouse: 'Lagos' });
  assert.equal(whole.res.ok, true);
  assert.deepEqual([rateCell('8801/1'), rateCell('8801/2'), w.credited()], [1700, 1700, 87000]);
  // …and with nothing unsold priced, the rate it was sold at.
  reset([than('8801', 1), than('8803', 1, { shade: '2', rate: 1900 }), than('8804', 1, { rate: 0 })]);
  await sellThans(['8801/1'], 1450);
  await back('8801/1');
  assert.deepEqual([rateCell('8801/1'), w.credited()], [1450, 43500]);
  // A bale with no shade follows the no-shade goods only.
  reset([than('8801', 1, { shade: '' }), than('8802', 1, { shade: 'DEFAULT', rate: 1700 }), than('8803', 1, { rate: 1900 })]);
  await sellThans(['8801/1'], 1450);
  await back('8801/1');
  assert.equal(rateCell('8801/1'), 1700);
});

test('…also when a whole sale is undone from cells: the reversal reads what was charged, not the shelf price', async () => {
  reset([than('8801', 1), than('8801', 2), than('8802', 1, { rate: 1700 })]);
  const sale = await sellBales(['8801'], { 44200: 1450 });
  const row = w.queueRow(sale.id); // a sale from before its rates were kept
  row[2] = JSON.stringify({ ...JSON.parse(row[2]), enrichment: undefined });
  await w.run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  assert.deepEqual([rateCell('8801/1'), rateCell('8801/2'), w.credited()], [1700, 1700, 87000]);
});
