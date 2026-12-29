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

const { than, reset, sellThans, sellBales, run, rates, approve, request, queueRow, statusOf, cellsOf, credited, book, asOlderSales } = w;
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

/* ── two sales to one customer on one day (the independent check, 29-Dec-2026) ── */

const redraw = () => w.inventoryRepository.invalidateCache();
const older = (tokens, rate) => { asOlderSales(); tokens.forEach((t) => { cellsOf(t)[9] = String(rate); }); redraw(); };

test('the same customer, the same day: undoing one sale leaves and names what the other sold, and credits its own rate', async () => {
  for (const before of [false, true]) { // sales from before the repair, their cells written over since
    reset([...bale('8801', 3), ...bale('8802', 2)]);
    await sellThans(['8801/1', '8801/2'], 1450);
    const second = await sellBales(['8801', '8802'], { 44200: 1500 }); // the rest of the opened bale, and one more
    if (before) older(['8801/1', '8801/2', '8801/3', '8802/1', '8802/2'], 1900);
    const { res } = await revert(second);
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(states('8801/1', '8801/2', '8801/3', '8802/2'), ['8801/1 sold', '8801/2 sold', '8801/3 available', '8802/2 available']);
    assert.equal(res.creditNote, '⚠️ Left as they are: 8801/1+2 (sold by another sale).');
    assert.equal(credited(), 135000, 'three thans at 1,500');
  }
});

test('…a list sent twice: undoing the second puts back only what the second sold', async () => {
  reset([...bale('8801', 1), ...bale('8803', 1, { design: '9006' })]);
  await sellThans(['8801/1'], 1450);
  const again = await sellThans(['8801/1', '8803/1'], { 44200: 1600, 9006: 1200 });
  assert.match(again.res.bundleReport.failedItems[0].reason, /a duplicate, not sold again/);
  const { res } = await revert(again);
  assert.deepEqual(states('8801/1', '8803/1'), ['8801/1 sold', '8803/1 available']);
  assert.equal(res.creditNote, '⚠️ Left as they are: 8801/1 (sold by another sale).');
  assert.equal(credited(), 36000);
});

test('…two sales name the same thans and each sold only one of them: the rate on the row tells; at one rate nothing does, and they stay and are named', async () => {
  const world = async (rate) => {
    reset([...bale('8801', 2), ...bale('8802', 1)]);
    cellsOf('8801/2')[7] = 'in_transit';
    redraw();
    await sellThans(['8801/1', '8801/2'], 1450); // sold /1 alone: /2 was on the road
    cellsOf('8801/2')[7] = 'available';
    redraw();
    const second = await sellThans(['8801/1', '8801/2', '8802/1'], rate); // sold /2 and 8802/1
    return (await revert(second)).res;
  };
  const told = await world(1500);
  assert.deepEqual(states('8801/1', '8801/2', '8802/1'), ['8801/1 sold', '8801/2 available', '8802/1 available']);
  assert.equal(told.creditNote, '⚠️ Left as they are: 8801/1 (sold by another sale).');
  assert.equal(credited(), 90000);
  const untold = await world(1450);
  assert.deepEqual(states('8801/1', '8801/2', '8802/1'), ['8801/1 sold', '8801/2 sold', '8802/1 available']);
  assert.equal(untold.creditNote, '⚠️ Left as they are: 8801/1+2 (the records do not say which sale sold them, use ↩️ Return goods).');
  assert.equal(credited(), 43500);
});

/* ── a sold date, a store, a customer that changed on the sheet ───────── */

test('a sold date put right by hand does not make goods another sale\'s; a than sold before the bot kept requests stays', async () => {
  reset([...bale('8801', 2), than('8801', 3, { status: 'sold', to: 'Buyer One', on: '2026-02-07', rate: 1300 })]);
  const sale = await sellBales(['8801'], { 44200: 1450 });
  cellsOf('8801/2')[12] = '2026-12-03';
  redraw();
  const { res } = await revert(sale);
  assert.deepEqual(states('8801/1', '8801/2', '8801/3'), ['8801/1 available', '8801/2 available', '8801/3 sold']);
  assert.equal(res.creditNote, '⚠️ Left as they are: 8801/3 (sold on another day).');
  assert.equal(credited(), 87000);
  // From before the repair a price update wrote on every sold row, so a row's last change says nothing: only its day does.
  reset(bale('8801', 2));
  const old = await sellBales(['8801'], { 44200: 1450 });
  asOlderSales();
  cellsOf('8801/2')[12] = '2026-12-03';
  redraw();
  assert.equal((await revert(old)).res.creditNote, '⚠️ Left as they are: 8801/2 (sold on another day).');
  assert.equal(credited(), 43500);
});

test('a customer renamed since the sale: the id on the request finds the goods', async () => {
  reset(bale('8801', 2));
  const sale = await sellBales(['8801'], { 44200: 1450 }, { to: 'Buyer Three' });
  const rename = (name) => { w.fake._store.get('Customers').find((r) => r[0] === 'CUS-3')[1] = name; w.req('repositories/customersRepository').invalidateCache(); };
  rename('Buyer Drei'); // no old spelling kept
  ['8801/1', '8801/2'].forEach((t) => { cellsOf(t)[11] = 'Buyer Drei'; });
  redraw();
  try {
    const { res } = await revert(sale, 'Buyer Three');
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(states('8801/1', '8801/2'), ['8801/1 available', '8801/2 available']);
    assert.equal(credited(), 87000);
  } finally { rename('Buyer Three'); }
});

test('goods it cannot find sold are named, never passed over in silence', async () => {
  reset([...bale('8801', 1), ...bale('8802', 2)]);
  const sale = await sellBales(['8801', '8802'], { 44200: 1450 });
  ['8802/1', '8802/2'].forEach((t) => { cellsOf(t)[8] = 'Lagos Island'; });
  redraw();
  const { res } = await revert(sale);
  assert.equal(res.creditNote, '⚠️ Left as they are: 8802 (not found sold to Buyer One).');
  assert.equal(credited(), 43500);
  const none = await revert(sale);
  assert.equal(none.res.ok, false);
  assert.equal(none.res.message, 'Nothing was reverted: 8801, 8802 (not found sold to Buyer One).');
});

test('customers, or approved sales, that cannot be read: nothing goes back, and the next Approve does it', async () => {
  for (const [repo, fn] of [['customersRepository', 'getAll'], ['approvalQueueRepository', 'getResolved']]) {
    reset(bale('8801', 2));
    const sale = await sellBales(['8801'], { 44200: 1450 }, { to: 'Buyer Two' });
    cellsOf('8801/2')[11] = 'Byer Two'; // its other registered spelling
    redraw();
    const id = request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer Two' });
    await approve(id, '777');
    const holder = w.req(`repositories/${repo}`);
    const orig = holder[fn];
    holder[fn] = async () => { throw new Error('read refused'); };
    let said;
    try { said = (await approve(id, '888')).reply; } finally { holder[fn] = orig; }
    assert.match(said, /Could not read the approved sales or the customer list just now\. Nothing was reverted\. Tap again in a minute\./, fn);
    assert.deepEqual([states('8801/1', '8801/2'), queueRow(id)[4], credited()], [['8801/1 sold', '8801/2 sold'], 'pending', 0], fn);
    await approve(id, '888');
    assert.deepEqual([states('8801/1', '8801/2'), queueRow(id)[4], credited()], [['8801/1 available', '8801/2 available'], 'approved', 87000], fn);
  }
});
