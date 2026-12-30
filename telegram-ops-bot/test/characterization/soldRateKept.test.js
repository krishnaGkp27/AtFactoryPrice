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
  assert.deepEqual(writes[0], ['H4:P4', 'H5:P5', 'C4'], 'the sale itself, and on its own request what it sold');
  assert.deepEqual(writes.slice(1), [['J6', 'P6']], 'then the one than still on the road');
  assert.deepEqual(w.book.debits.map((d) => d.pricePerYard), [1450, 1500, 1600]);
  // With no rate typed a than keeps the price it had.
  reset(bale());
  await snapSale('8801', '44200', 0);
  assert.equal(rateCell('8801/1'), 1000);
  assert.equal(statusOf('8801/1'), 'sold');
  assert.equal(w.cellsOf('8801/1')[11], 'Buyer One');
  reset(bale());
  await sellOneThan('8801/1', '44200', 0);
  assert.deepEqual([rateCell('8801/1'), statusOf('8801/1')], [1000, 'sold']);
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
  const on = (day, price) => ({ ...row('sold', price), soldDate: day });
  assert.deepEqual(pricing.resolveSalePrice([on('2026-12-20', 1800), on('2026-07-01', 1200), on('', 900)], '44200'), { price: 1800, mixed: true }, 'the latest sale, wherever it sits in the sheet');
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
  // Another bale under the same number is not the one the card's heading names.
  reset([than('8801', 1, { batch: 'Mar26', uid: 'A', rate: 1500 }), than('8801', 1, { uid: 'B', rate: 1900 })]);
  await sellThans(['8801/1'], 1450);
  w.fake._store.get('Inventory')[2][9] = '1900'; // the sale stamps every unsold row of that number in the store
  w.inventoryRepository.invalidateCache();
  const card = await w.inventoryService.getPackageSummary('8801');
  assert.deepEqual([card.thans.length, card.pricePerYard], [2, 1450]);
  assert.equal(pricing.balePriceOf([undefined, { status: 'sold', pricePerYard: 5 }]), 5);
  assert.equal(pricing.balePriceOf([{ status: 'sold', pricePerYard: 1450 }, { status: 'available', pricePerYard: 0 }, { status: 'available', pricePerYard: 1700 }]), 1700, 'the first unsold than has no price');
  assert.equal(pricing.balePriceOf([]), 0);
  const row = (status, pricePerYard, shade) => ({ status, pricePerYard, shade });
  assert.equal(pricing.balePriceOf([row('sold', 1450, '3'), row('available', 1400, '5'), row('available', 1600, '3')]), 1600, 'the first than\'s own shade before another\'s');
  assert.equal(pricing.balePriceOf([row('sold', 1450, '3'), row('available', 1400, '5'), row('available', 1300, '6')]), 1400, 'else the first unsold than');
});

test('the shelf price of a than, as a table', () => {
  const at = (packageNo, pricePerYard, o = {}) => ({ packageNo, pricePerYard, design: '44200', shade: '1', warehouse: 'Lagos', arrivalBatch: 'Jul26', status: 'available', ...o });
  const back = at('8801', 1450, { status: 'sold', addedAt: '2026-07-01T08:00:00.000Z' });
  const shelf = (...rows) => pricing.shelfPriceOf(back, rows);
  assert.equal(shelf(at('8802', 1000), at('8803', 1700), at('8804', 1700), at('8805', 1200)), 1700, 'the price most of them carry, wherever it stands');
  assert.equal(shelf(at('8802', 1000), at('8803', 1700)), 1700, 'two that are level: the one lower in the sheet');
  assert.equal(shelf(at('8802', 1900, { shade: '2' })), 1450, 'another shade says nothing about this one');
  assert.equal(shelf(at('8801', 1500), at('8802', 1700), at('8803', 1700)), 1500, 'the rest of its bale first');
  assert.equal(shelf(at('8802', 1700, { status: 'sold' }), at('8803', 0), at('8804', 1700, { design: '9006' })), 1450, 'sold goods, goods with no price, another design: no answer');
  // The last price approved for its design and shade goes before the other bales, not before the rest of its own.
  const set = (price, filters, on = '2026-11-01', o = {}) => ({ status: 'approved', resolvedAt: `${on}T10:00:00.000Z`, actionJSON: { action: 'update_price', filters: { design: '44200', ...filters }, price }, ...o });
  const priced = (decided, ...rows) => pricing.shelfPriceOf(back, rows, decided);
  assert.equal(priced([set(1700), set(1300, {}, '2026-10-01')], at('8802', 1000)), 1700, 'the last one, wherever it stands in the queue');
  assert.equal(priced([set(1700)], at('8801', 1500)), 1500);
  assert.equal(priced([set(1700, { shade: '1' }), set(1900, { shade: '2' }, '2026-12-01')]), 1700, 'for this shade');
  assert.equal(priced([set(1700, { shade: '1' }), set(1900, {}, '2026-12-01')]), 1900, 'for the whole design since');
  const none = [set(1700, { design: '9006' }), set(1700, { packageNo: '8801' }), set(1700, { warehouse: 'Lagos' }), set(1700, {}, '2026-06-30'), set(0), set(1700, {}, '2026-11-01', { status: 'rejected' }),
    { status: 'approved', actionJSON: { action: 'update_price', price: 1700 } }, { status: 'approved', actionJSON: null }, { status: 'approved', resolvedAt: '2026-11-01', actionJSON: { action: 'sale_bundle' } }];
  assert.equal(priced(none), 1450, 'another design, one bale or store only, before the goods came, no price, rejected, unreadable: none of them');
  assert.equal(priced(none, at('8802', 1600)), 1600);
});

test('a returned bale of a shade priced apart, and one whose shade is left only in a bale sold at a special price: the last approved price', async () => {
  // Two shades priced apart; the only white bale was sold and comes back.
  reset([than('8801', 1, { shade: 'WHITE' }), than('8801', 2, { shade: 'WHITE' }), than('8802', 1, { shade: 'BLACK' })]);
  await newPrice('44200', 2100, 'WHITE');
  await newPrice('44200', 1500, 'BLACK');
  await sellBales(['8801'], { 44200: 2000 });
  const back = async (line) => { const r = await w.typedReturn(line); await w.approve(r.id, '777'); await w.approve(r.id, '888'); };
  await back('Return 8801');
  assert.deepEqual([rateCell('8801/1'), rateCell('8801/2'), w.credited()], [2100, 2100, 120000]);
  // One than of 8801 went at a special price, which the sale stamps on the rest of that bale.
  reset([...[1, 2, 3].map((t) => than('8801', t)), than('8802', 1)]);
  await newPrice('44200', 1700);
  await sellBales(['8802'], { 44200: 1700 });
  await sellThans(['8801/1'], 1300, { to: 'Buyer Two' });
  await back('Return 8802');
  assert.deepEqual([rateCell('8801/2'), rateCell('8802/1'), w.credited()], [1300, 1700, 51000]);
  // A price approved while the design was sold out is today's price of what comes back.
  reset([than('8801', 1)]);
  await sellBales(['8801'], { 44200: 1450 });
  await newPrice('44200', 1800);
  await back('Return 8801');
  assert.deepEqual([rateCell('8801/1'), w.credited()], [1800, 43500]);
});

test('…also when another request was closed in the middle of the return, and for goods put back by /revert_packages', async () => {
  const queue = w.req('repositories/approvalQueueRepository');
  const soldOut = async () => {
    reset([than('8801', 1), than('8802', 1, { shade: '2' })]);
    await sellBales(['8801', '8802'], { 44200: 1450 });
    await newPrice('44200', 1700);
  };
  await soldOut();
  const other = w.request({ action: 'add_contact', name: 'X' });
  const r = await w.typedReturn('Return 8801, 8802');
  await w.approve(r.id, '777');
  const put = w.inventoryRepository.markThanAvailable;
  w.inventoryRepository.markThanAvailable = async (...a) => { const back = await put(...a); await queue.updateStatus(other, 'rejected'); return back; };
  try { await w.approve(r.id, '888'); } finally { w.inventoryRepository.markThanAvailable = put; }
  assert.deepEqual([rateCell('8801/1'), rateCell('8802/1'), w.credited()], [1700, 1700, 87000]);
  // The typed correction reads the requests before it moves anything; when they cannot be read nothing moves.
  for (const [readable, after] of [[true, ['available', 1700]], [false, ['sold', 1450]]]) {
    await soldOut();
    const read = queue.getAllWithRowIndex;
    if (!readable) queue.getAllWithRowIndex = async () => { throw new Error('socket hang up'); };
    const bot = w.createFakeBot();
    try { await w.controller.handleMessage(bot, w.message('/revert_packages 8801', '777')); } finally { queue.getAllWithRowIndex = read; }
    assert.deepEqual([statusOf('8801/1'), rateCell('8801/1')], after);
    assert.match(w.textsTo(bot, '777').pop(), readable ? /✅ 8801: 1 thans restored/ : /⚠️ 8801: socket hang up/);
  }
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
  // What is left of the bale has no price yet: the price of its design.
  reset([than('8801', 1, { rate: 0 }), than('8802', 1, { rate: 1600 })]);
  assert.equal((await edit.apply(await addThan(), '777')).ok, true);
  assert.equal(rateCell('8801/2'), 1600);
});

/** ✏️ Edit Bale adds one than to bale 8801; `o`: a new number, a new design. */
async function addThan(o = {}) {
  const edit = w.req('services/baleEditService');
  const rows = (await w.inventoryRepository.getAll(true)).filter((r) => r.packageNo === '8801');
  const { baleKey } = w.req('services/baleIdentity');
  return {
    action: 'edit_bale', baleKey: baleKey(rows[0]), packageNo: '8801', warehouse: 'Lagos', snapshot: edit.snapshotOf(rows),
    ...(o.number ? { numberRows: [], packageNos: ['8801', o.number] } : {}),
    edits: { header: o.design ? { design: o.design } : {}, yards: {}, add: [{ yards: 30 }], ...(o.number ? { number: o.number } : {}) },
  };
}

test('…also with a new number in the same edit, and when the than is added by the second Approve', async () => {
  const setUp = async () => { reset([1, 2, 3].map((t) => than('8801', t))); await sellThans(['8801/1'], 1450); await newPrice('44200', 1700); };
  await setUp();
  const once = await w.run(await addThan({ number: '8810' }));
  assert.equal(once.res.ok, true, once.res.message);
  assert.deepEqual([1, 2, 3, 4].map((t) => rateCell(`8810/${t}`)), [1450, 1700, 1700, 1700]);
  await setUp();
  const id = w.request(await addThan({ number: '8810' }));
  const orig = w.inventoryRepository.applyBaleEdit;
  w.inventoryRepository.applyBaleEdit = async (p) => { if (p.appends && p.appends.length) throw new Error('quota'); return orig(p); };
  let first;
  try { first = await w.inventoryService.executeApprovedAction(id, '777'); } catch (e) { first = { ok: false, message: e.message }; } finally { w.inventoryRepository.applyBaleEdit = orig; }
  assert.equal(first.ok, false);
  assert.equal(rateCell('8810/4'), undefined);
  const again = await w.inventoryService.executeApprovedAction(id, '888');
  assert.equal(again.ok, true, again.message);
  assert.deepEqual([1, 2, 3, 4].map((t) => rateCell(`8810/${t}`)), [1450, 1700, 1700, 1700]);
});

test('…and when the bale is sold out: the price of the unsold goods of its design and shade, else the rate it was sold at', async () => {
  reset([than('8801', 1), than('8802', 1), than('8803', 1, { shade: '2' }), than('8804', 1, { design: '9006' })]);
  await sellThans(['8801/1'], 1450);
  await newPrice('44200', 1700, '1');
  await newPrice('44200', 1900, '2');
  await newPrice('9006', 1300);
  await w.run(await addThan());
  assert.equal(rateCell('8801/2'), 1700);
  // The same edit re-describes the bale: the price of the design it now is.
  reset([than('8801', 1), than('8802', 1), than('8804', 1, { design: '9006' })]);
  await sellThans(['8801/1'], 1450);
  await newPrice('44200', 1700);
  await newPrice('9006', 1300);
  const both = await w.run(await addThan({ design: '9006' }));
  assert.equal(both.res.ok, true, both.res.message);
  assert.deepEqual([rateCell('8801/1'), rateCell('8801/2')], [1450, 1300]);
  reset([than('8801', 1), than('8804', 1, { design: '9006' })]);
  await sellThans(['8801/1'], 1450);
  await w.run(await addThan());
  assert.equal(rateCell('8801/2'), 1450);
});

test('a price change that finds nothing unsold says so to the admin; one that does says nothing more', async () => {
  reset([than('8801', 1), than('8802', 1, { design: '9006' })]);
  await sellThans(['8801/1'], 1450);
  const reply = async (design) => {
    const id = w.request({ action: 'update_price', filters: { design }, price: 1900 });
    await w.approve(id, '777');
    return (await w.approve(id, '888')).reply;
  };
  assert.match(await reply('44200'), /ℹ️ No price was changed: none of these goods is unsold\. Goods already sold keep the rate they were charged\./);
  assert.doesNotMatch(await reply('9006'), /No price was changed/);
  assert.deepEqual([rateCell('8801/1'), rateCell('8802/1')], [1450, 1900]);
});

test('two writes that cross: neither takes the other\'s goods for unsold', async () => {
  const sheets = w.req('repositories/sheetsClient');
  // A screen was reading the stock while a sale was written; a price change follows within seconds.
  reset([than('8801', 1), than('8801', 2), than('8802', 1)]);
  const read = sheets.readRange;
  let open;
  const gate = new Promise((r) => { open = r; });
  let first = true;
  sheets.readRange = async (sheet, range) => {
    const rows = JSON.parse(JSON.stringify(await read(sheet, range))); // what Google answered at that moment
    if (sheet === 'Inventory' && first) { first = false; await gate; }
    return rows;
  };
  try {
    const screen = w.inventoryRepository.getAll(true);
    await w.tick();
    await sellThans(['8801/1'], 1450);
    open();
    await screen;
    assert.equal((await w.inventoryRepository.getAll()).find((r) => r.packageNo === '8801' && r.thanNo === 1).status, 'sold', 'a copy read before the sale is not handed out');
    await newPrice('44200', 1600);
  } finally { sheets.readRange = read; }
  assert.deepEqual(['8801/1', '8801/2', '8802/1'].map((t) => rateCell(t)), [1450, 1600, 1600]);

  // Two sales of one bale approved in the same moment, the first one's write still on its way.
  reset([1, 2, 3].map((t) => than('8801', t)));
  const rows = await w.inventoryRepository.getAll(true);
  const sale = (r, customer, customerId) => w.request({
    action: 'sale_bundle', customer, customerId, salesDate: '2026-12-01', warehouse: 'Lagos',
    items: [{ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: r.yards, design: r.design, shade: r.shade }],
  });
  const [a, b] = [sale(rows[0], 'Buyer One', 'CUS-1'), sale(rows[1], 'Buyer Two', 'CUS-2')];
  const write = sheets.batchUpdateRanges;
  let slow = true;
  sheets.batchUpdateRanges = async (sheet, ...x) => { if (sheet === 'Inventory' && slow) { slow = false; await new Promise((r) => { setTimeout(r, 40); }); } return write(sheet, ...x); };
  let done;
  try {
    done = await Promise.all([w.inventoryService.executeApprovedAction(a, '777', w.rates({ 44200: 1450 })),
      w.tick().then(() => w.inventoryService.executeApprovedAction(b, '888', w.rates({ 44200: 1600 })))]);
  } finally { sheets.batchUpdateRanges = write; }
  assert.deepEqual(done.map((r) => r.ok), [true, true]);
  assert.deepEqual(['8801/1', '8801/2', '8801/3'].map((t) => rateCell(t)), [1450, 1600, 1600]);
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
  // …else, the shade sold out, the last price approved for it.
  reset([than('8801', 1), than('8803', 1, { shade: '2' }), than('8804', 1, { shade: '3' }), than('8805', 1, { rate: 0 })]);
  await sellThans(['8801/1'], 1450);
  await newPrice('44200', 1700);
  w.cellsOf('8805/1')[9] = '0';
  w.inventoryRepository.invalidateCache();
  await back('8801/1');
  assert.deepEqual([rateCell('8801/1'), w.credited()], [1700, 43500]);
  // …and with the other shades priced apart, or nothing priced, the rate it was sold at.
  for (const rest of [[than('8803', 1, { shade: '2', rate: 1900 }), than('8804', 1, { shade: '3', rate: 1700 })], [than('8804', 1, { rate: 0 })], []]) {
    reset([than('8801', 1), ...rest]);
    await sellThans(['8801/1'], 1450);
    await back('8801/1');
    assert.deepEqual([rateCell('8801/1'), w.credited()], [1450, 43500]);
  }
  // The rest of a bale sold at a special price says nothing about another bale: most of the goods decide.
  reset([than('8801', 1, { rate: 1700 }), than('8802', 1, { rate: 1700 }), than('8803', 1, { rate: 1700 }), than('8805', 1, { rate: 1700 }), than('8805', 2, { rate: 1700 })]);
  await sellThans(['8801/1'], 1700);
  await sellThans(['8805/1'], 1000, { to: 'Buyer Two' });
  assert.equal(rateCell('8805/2'), 1000);
  await back('8801/1');
  assert.equal(rateCell('8801/1'), 1700);
  // The same number at another store is not the rest of its bale.
  reset([than('8801', 1), than('8801', 2, { rate: 1700 }), than('8801', 3, { wh: 'Kano office', rate: 1500 })]);
  await sellThans(['8801/1'], 1450);
  w.cellsOf('8801/2')[9] = '1700';
  w.inventoryRepository.invalidateCache();
  await back('8801/1');
  assert.equal(rateCell('8801/1'), 1700);
  // A bale with no shade follows the no-shade goods only.
  reset([than('8801', 1, { shade: '' }), than('8802', 1, { shade: 'DEFAULT', rate: 1700 }), than('8803', 1, { rate: 1900 })]);
  await sellThans(['8801/1'], 1450);
  await back('8801/1');
  assert.equal(rateCell('8801/1'), 1700);
});

test('a bale of two shades priced apart: what comes back or is added takes the price of its own shade', async () => {
  const edit = w.req('services/baleEditService');
  const setUp = async () => {
    reset([than('8801', 1, { shade: '3' }), than('8801', 2, { shade: '5' }), than('8802', 1, { shade: '3' })]);
    await sellThans(['8801/1'], 1500);
    await newPrice('44200', 1600, '3');
    await newPrice('44200', 1400, '5');
  };
  await setUp();
  await w.run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  assert.deepEqual([rateCell('8801/1'), w.credited()], [1600, 45000]);
  assert.equal((await w.inventoryService.getPackageSummary('8801')).pricePerYard, 1600, 'the card names the first than\'s shade');
  await setUp();
  assert.equal((await edit.apply(await addThan(), '777')).ok, true);
  assert.deepEqual([w.cellsOf('8801/3')[4], rateCell('8801/3')], ['3', 1600]);
  // A corrected shade is the whole bale's: its own unsold thans decide.
  await setUp();
  const aj = await addThan();
  aj.edits.header.shade = '5';
  assert.equal((await edit.apply(aj, '777')).ok, true);
  assert.deepEqual([w.cellsOf('8801/3')[4], rateCell('8801/3')], ['5', 1400]);
});

test('a price change that crosses a sale or a return: the sold goods keep their rate, the returned ones take the new price', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const base = { customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', packageNo: '8801', design: '44200', shade: '1' };
  /** The price change has read the sheet; its write waits until the other one has written, or 100 ms when that one waits its turn. */
  const cross = async (other, enrichment) => {
    const raw = { batchUpdateRanges: sheets.batchUpdateRanges, updateRange: sheets.updateRange };
    let landed;
    const written = new Promise((r) => { landed = r; });
    let held = false;
    for (const fn of Object.keys(raw)) {
      sheets[fn] = async (sheet, ...a) => {
        const isPrice = sheet === 'Inventory' && !held && JSON.stringify(a[0]).includes('[[1700]]');
        if (isPrice) { held = true; await Promise.race([written, wait(100)]); }
        const x = await raw[fn](sheet, ...a);
        if (sheet === 'Inventory' && !isPrice) landed();
        return x;
      };
    }
    try {
      const price = w.inventoryService.executeApprovedAction(w.request({ action: 'update_price', filters: { design: '44200' }, price: 1700 }), '777', {});
      await wait(5);
      const done = await Promise.all([price, w.inventoryService.executeApprovedAction(w.request(other), '888', enrichment)]);
      assert.deepEqual(done.map((d) => d.ok), [true, true]);
      assert.equal(held, true);
    } finally { Object.assign(sheets, raw); }
  };
  const goods = () => reset([than('8801', 1), than('8801', 2), than('8802', 1)]);
  goods();
  await cross({ action: 'sell_than', ...base, thanNo: 1, yards: 30 }, w.rates({ 44200: 1450 }));
  assert.deepEqual([statusOf('8801/1'), rateCell('8801/1')], ['sold', 1450]);
  goods();
  await cross({ action: 'sell_package', ...base, thans: 2, yards: 60 }, w.rates({ 44200: 1450 }));
  assert.deepEqual(['8801/1', '8801/2'].map((t) => rateCell(t)), [1450, 1450]);
  for (const back of [{ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' }, { action: 'return_package', packageNo: '8801', warehouse: 'Lagos' }]) {
    goods();
    await sellThans(['8801/1'], 1450);
    await cross(back, {});
    assert.deepEqual([statusOf('8801/1'), rateCell('8801/1'), w.credited()], ['available', 1700, 43500], back.action);
  }
});

test('…also when a whole sale is undone from cells: the reversal reads what was charged, not the shelf price', async () => {
  reset([than('8801', 1), than('8801', 2), than('8802', 1, { rate: 1700 })]);
  const sale = await sellBales(['8801'], { 44200: 1450 });
  const row = w.queueRow(sale.id); // a sale from before its rates were kept
  row[2] = JSON.stringify({ ...JSON.parse(row[2]), enrichment: undefined });
  await w.run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  assert.deepEqual([rateCell('8801/1'), rateCell('8801/2'), w.credited()], [1700, 1700, 87000]);
});
