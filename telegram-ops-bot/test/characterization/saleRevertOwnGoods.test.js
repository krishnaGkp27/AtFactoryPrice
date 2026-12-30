'use strict';

/**
 * FIX-REVERTGOODS — ↩️ Revert this sale puts back only the goods THAT sale
 * sold.
 *
 * A bale can leave in two parts: one than to one customer, the rest to
 * another. Undoing the second sale put the first customer's than back on the
 * shelf too, with its credit on the wrong statement. A sale approved since
 * RET-9 lists what it sold (services/saleGoods) and that goes back; an older one
 * (`asOlderSales`) is read item by item, and what is not its own is named. Real
 * executors over in-memory sheets; made-up names and numbers.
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
/** ✏️ Edit Bale gave a bale another number. */
const renumber = async (from, to) => {
  await w.req('services/baleRenumber').record({ from, to, design: '44200', container: 'Jul26', shade: '1', thans: 2, state: 'sold @ Lagos', user: 'admin:777', stores: ['Lagos'] });
  w.fake._store.get('Inventory').slice(1).filter((r) => r[0] === from).forEach((r) => { r[0] = to; });
  w.inventoryRepository.invalidateCache();
  await w.tick();
};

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
  const undone = async (sale) => {
    const id = request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
    await approve(id, '777');
    return (await approve(id, '888')).reply;
  };
  // A than that had come back before: it was credited then.
  reset(bale('8801', 2));
  const sale = await sellBales(['8801'], { 44200: 1450 });
  assert.equal((await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' })).res.ok, true);
  assert.match(await undone(sale), /Left as they are: 8801\/1 \(already returned\)/);
  assert.equal(credited(), 87000, 'each of the two once');
  // Of an older sale, what another sale has of its bale.
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1400, { to: 'Buyer Two' });
  const before = await sellBales(['8801'], { 44200: 1450 });
  asOlderSales();
  assert.match(await undone(before), /Left as they are: 8801\/1 \(sold by another sale\)/);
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

test('…also when the rows have no id of their own: the one that is still sold, of the item\'s design', async () => {
  // Two older bales carry the number 8801, one of 44200 (rows 2 and 3), one of 9037 (rows 4 and 5).
  const sell = (row, thanNo, design, rate) => run({
    action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos',
    items: [{ type: 'than', packageNo: '8801', thanNo, baleUid: `BAL-LEGACY-${row}`, yards: 30, design, shade: '1' }],
  }, rates({ [design]: rate }));
  const sheet = () => w.fake._store.get('Inventory').slice(1).map((r) => `${r[3]}/${r[5]} ${r[7]}`);
  const world = () => reset([...bale('8801', 2, { uid: '' }), ...bale('8801', 2, { uid: '', design: '9037' })]);
  world();
  await revert(await sell(5, 2, '9037', 1700));
  assert.deepEqual(sheet(), ['44200/1 available', '44200/2 available', '9037/1 available', '9037/2 available']);
  assert.equal(credited(), 51000);
  world();
  await sell(3, 2, '44200', 1450);
  await revert(await sell(5, 2, '9037', 1700));
  assert.deepEqual(sheet(), ['44200/1 available', '44200/2 sold', '9037/1 available', '9037/2 available']);
  assert.equal(credited(), 51000);
});

test('…and when the number was corrected since: of a bale sold in two parts, the than this sale named', async () => {
  for (const uid of ['', undefined]) {
    reset(bale('8801', 3, { uid }));
    const item = (thanNo) => ({ type: 'than', packageNo: '8801', thanNo, yards: 30, design: '44200', shade: '1' });
    const sell = (no, rate) => run({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items: [item(no)] }, rates({ 44200: rate }));
    await sell(1, 1450);
    const second = await sell(2, 1500);
    await renumber('8801', '9621');
    const { res } = await revert(second);
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(states('9621/1', '9621/2', '9621/3'), ['9621/1 sold', '9621/2 available', '9621/3 available']);
    assert.equal(credited(), 45000);
  }
});

test('the undo of an older sale that Google stops half way: a bale is named by the number it carries today, and one that had come back, or a than bought before the bot kept requests, is not for a return', async () => {
  reset([...['8801', '8802', '8803', '8804'].flatMap((no) => bale(no, 2)), than('8805', 1, { status: 'sold', to: 'Buyer One', on: '2026-02-07' }), than('8805', 2)]);
  const sale = await sellBales(['8801', '8802', '8803', '8804', '8805'], { 44200: 1450 });
  asOlderSales(); // one that lists its goods puts them back in one write: returnBooksRefused
  await renumber('8803', '9603');
  assert.equal((await run({ action: 'return_package', packageNo: '8804', warehouse: 'Lagos' })).res.ok, true);
  const sheets = w.req('repositories/sheetsClient');
  const write = sheets.batchUpdateRanges;
  let n = 0;
  sheets.batchUpdateRanges = async (sheet, ...rest) => {
    if (sheet === 'Inventory') { n += 1; if (n > 1) throw new Error('Google Sheets is rate-limiting writes right now'); }
    return write(sheet, ...rest);
  };
  let res;
  try { ({ res } = await revert(sale)); } finally { sheets.batchUpdateRanges = write; }
  assert.equal(res.creditNote, '⚠️ Left as they are: 8802, 9603/1+2, 8805/2 (not saved, use ↩️ Return goods for them); 8804 (not found sold to Buyer One); 8805/1 (sold on another day).');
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
const older = w.overwriteRate; // sold before the repair, and written over since

test('the same customer, the same day: undoing one sale leaves what the other sold, and credits its own rate', async () => {
  for (const before of [false, true]) { // sales from before the repair, their cells written over since
    reset([...bale('8801', 3), ...bale('8802', 2)]);
    await sellThans(['8801/1', '8801/2'], 1450);
    const second = await sellBales(['8801', '8802'], { 44200: 1500 }); // the rest of the opened bale, and one more
    if (before) older(['8801/1', '8801/2', '8801/3', '8802/1', '8802/2'], 1900);
    const { res } = await revert(second);
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(states('8801/1', '8801/2', '8801/3', '8802/2'), ['8801/1 sold', '8801/2 sold', '8801/3 available', '8802/2 available']);
    assert.equal(res.creditNote, before ? '⚠️ Left as they are: 8801/1+2 (sold by another sale).' : null, 'not on its list: nothing to say');
    assert.equal(credited(), 135000, 'three thans at 1,500');
  }
});

test('…a list sent twice: undoing the second puts back only what the second sold', async () => {
  for (const before of [false, true]) {
    reset([...bale('8801', 1), ...bale('8803', 1, { design: '9006' })]);
    await sellThans(['8801/1'], 1450);
    const again = await sellThans(['8801/1', '8803/1'], { 44200: 1600, 9006: 1200 });
    assert.match(again.res.bundleReport.failedItems[0].reason, /a duplicate, not sold again/);
    if (before) asOlderSales();
    const { res } = await revert(again);
    assert.deepEqual(states('8801/1', '8803/1'), ['8801/1 sold', '8803/1 available']);
    assert.equal(res.creditNote, before ? '⚠️ Left as they are: 8801/1 (sold by another sale).' : null);
    assert.equal(credited(), 36000);
  }
});

test('…two sales name the same thans and each sold only one of them: each says which; of older ones nothing does, and they stay and are named', async () => {
  const world = async (rate, before) => {
    reset([...bale('8801', 2), ...bale('8802', 1)]);
    cellsOf('8801/2')[7] = 'in_transit';
    redraw();
    await sellThans(['8801/1', '8801/2'], 1450); // sold /1 alone: /2 was on the road
    cellsOf('8801/2')[7] = 'available';
    redraw();
    const second = await sellThans(['8801/1', '8801/2', '8802/1'], rate); // sold /2 and 8802/1
    if (before) asOlderSales();
    return (await revert(second)).res;
  };
  for (const [rate, credit] of [[1500, 90000], [1450, 87000]]) {
    const said = await world(rate);
    assert.deepEqual(states('8801/1', '8801/2', '8802/1'), ['8801/1 sold', '8801/2 available', '8802/1 available']);
    assert.deepEqual([said.creditNote, credited()], [null, credit]);
  }
  for (const rate of [1500, 1450]) {
    const untold = await world(rate, true);
    assert.deepEqual(states('8801/1', '8801/2', '8802/1'), ['8801/1 sold', '8801/2 sold', '8802/1 available']);
    assert.equal(untold.creditNote, '⚠️ Left as they are: 8801/1+2 (the records do not say which sale sold them: if they came back, use ↩️ Return goods).');
    assert.equal(credited(), 30 * rate);
  }
});

/* ── a sold date, a store, a customer that changed on the sheet ───────── */

test('a sold date put right by hand does not make goods another sale\'s; a than sold before the bot kept requests stays', async () => {
  reset([...bale('8801', 2), than('8801', 3, { status: 'sold', to: 'Buyer One', on: '2026-02-07', rate: 1300 })]);
  const sale = await sellBales(['8801'], { 44200: 1450 });
  cellsOf('8801/2')[12] = '2026-12-03';
  redraw();
  const { res } = await revert(sale);
  assert.deepEqual(states('8801/1', '8801/2', '8801/3'), ['8801/1 available', '8801/2 available', '8801/3 sold']);
  assert.equal(res.creditNote, null);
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
  const world = async (o = {}) => {
    reset([...bale('8801', 1, o), ...bale('8802', 2, o)]);
    const sale = await sellBales(['8801', '8802'], { 44200: 1450 });
    if (o.before) asOlderSales();
    ['8802/1', '8802/2'].forEach((t) => { cellsOf(t)[8] = 'Lagos Island'; }); // another store typed on the sheet
    redraw();
    return sale;
  };
  // An older sale goes by the store it names.
  assert.equal((await revert(await world({ before: true }))).res.creditNote, '⚠️ Left as they are: 8802 (not found sold to Buyer One).');
  assert.equal(credited(), 43500);
  // By their own ids they are found, and go back where they are: also those that had none before they were sold.
  await revert(await world({ uid: '' }));
  assert.equal(credited(), 130500);
  const sale = await world();
  const { res } = await revert(sale);
  assert.deepEqual([res.creditNote, credited()], [null, 130500]);
  assert.deepEqual(['8802/1', '8802/2'].map((t) => statusOf(t, 'Lagos Island')), ['available', 'available']);
  // Undone once more: nothing is left of it.
  const none = await revert(sale);
  assert.equal(none.res.ok, false);
  assert.equal(none.res.message, 'Nothing was reverted: 8801/1, 8802/1+2 (already returned).');
  assert.equal(credited(), 130500);
  // Somebody typed over the ids on the sheet: the rows are not known for its goods any more.
  const lost = await world();
  ['8802/1', '8802/2'].forEach((t) => { cellsOf(t, 'Lagos Island')[17] = `typed-${t}`; });
  redraw();
  assert.equal((await revert(lost)).res.creditNote, '⚠️ Left as they are: 8802 (not found sold to Buyer One).');
  assert.equal(credited(), 43500);
});

test('customers, or approved sales, that cannot be read: nothing goes back, and the next Approve does it', async () => {
  for (const [repo, fn] of [['customersRepository', 'getAll'], ['approvalQueueRepository', 'getAllWithRowIndex']]) {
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
