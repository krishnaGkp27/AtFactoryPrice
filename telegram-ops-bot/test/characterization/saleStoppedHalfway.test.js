'use strict';

/**
 * RET-9 — a bundle sale Google cut off half-way (a redeploy, a refused write)
 * and approved again.
 *
 * The write that sells the goods also lists them on the request, with their
 * rates (services/saleGoods). So wherever the first ✅ Approve stopped, and
 * whatever happened to the goods since, the next one ends with ONE sale,
 * charged once. The yardstick everywhere: a customer owes exactly what the
 * goods he has now were sold to him at, less what he paid. Real executors and
 * real books over in-memory sheets; made-up names and numbers.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/realBooks');

const { than, reset, request, requestOf, rates, tick, run, sellBales, sellThans, cellsOf, queueRow, statusOf, owes, booked, rowsOf, invoicesOf, cut } = w;
const { executeApprovedAction, rejectApproval } = w.inventoryService;
const queue = w.req('repositories/approvalQueueRepository');
const notice = w.req('services/adminNotice');

const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));
const whole = (packageNo) => ({ type: 'package', packageNo, warehouse: 'Lagos' });
const RATES = { 44200: 1450, 9006: 2000, 9007: 2000 };
const PAID = { paymentMode: 'Cash', amountPaid: 50000 };
const DAY = '2026-12-01';
/** Buyer One's request: bale 8801 (three thans of 44200) and 8802 (two of 9006). */
const list = (o = {}) => ({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: DAY, warehouse: 'Lagos', items: [whole('8801'), whole('8802')], yardsByDesign: { 44200: 90, 9006: 60 }, ...o });
const stock = () => reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8810', 2)]);
const goods = 90 * 1450 + 60 * 2000;
const states = (...tokens) => tokens.map((t) => `${statusOf(t)}${cellsOf(t)[11] ? ` ${cellsOf(t)[11]}` : ''}`);
const all = ['8801/1', '8801/2', '8801/3', '8802/1', '8802/2'];
const his = (who = 'Buyer One') => all.map(() => `sold ${who}`);
const redraw = () => w.inventoryRepository.invalidateCache();
/** Thans put back on the shelf in the sheet itself. */
const byHand = (...tokens) => { tokens.forEach((t) => Object.assign(cellsOf(t), { 7: 'available', 11: '', 12: '', 15: new Date().toISOString() })); redraw(); };

/** The writes of an uncut first Approve, in their order. */
const writesOfASale = async () => {
  stock();
  const id = request(list());
  return (await cut(() => false, () => executeApprovedAction(id, '777', rates(RATES, PAID)))).writes;
};
/** A first Approve that stops at write number `at` (or at the first write of that name). */
async function stopped(at, { landed, aj, entered = rates(RATES, PAID) } = {}) {
  const id = request(list(aj));
  const { res } = await cut((name, n) => (typeof at === 'number' ? n === at : name === at), () => executeApprovedAction(id, '777', entered), { landed });
  return { id, res };
}
/** The next Approve, by the other admin; what he alone is told. */
async function again(id, entered = rates(RATES, PAID)) {
  const bot = w.createFakeBot();
  notice.bind(bot);
  try {
    const res = await executeApprovedAction(id, '888', entered);
    await tick();
    assert.deepEqual(w.textsTo(bot, '777'), [], 'nobody else is told');
    return { res, told: w.textsTo(bot, '888').map((t) => t.replace(/R-\w+/g, 'R')) };
  } finally { notice.bind(null); }
}
/** One sale on every book, each entry once, and nothing left to do. */
function closedOnce(id, name, { rate = RATES, sold = { 44200: 90, 9006: 60 }, paid = 50000 } = {}) {
  const entries = Object.fromEntries(Object.entries(sold).map(([design, yards]) => [design, yards * rate[design]]));
  assert.equal(queueRow(id)[4], 'approved', name);
  assert.deepEqual(booked(id), { ...entries, ...(paid ? { PAY: -paid } : {}) }, `${name}: the ledger`);
  assert.equal(w.entries().filter((e) => e.txn.startsWith(`${id}-`)).length, Object.keys(booked(id)).length, `${name}: each entry once`);
  assert.deepEqual(rowsOf(id).map((r) => Number(r[5])), [Object.values(sold).reduce((a, b) => a + b, 0)], `${name}: the Transactions row`);
  assert.deepEqual(invoicesOf(id), [Object.values(entries).reduce((a, b) => a + b, 0)], `${name}: the invoice`);
}

/** What can happen to the goods between two Approves, and what Buyer One then owes for goods. */
const BETWEEN = {
  nothing: [async () => {}, goods],
  'one than came back': [() => run({ action: 'return_than', packageNo: '8801', thanNo: 3, warehouse: 'Lagos', customer: 'Buyer One' }), goods - 30 * 1450],
  'a bale came back': [() => run({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos', customer: 'Buyer One' }), goods - 60 * 2000],
  'all of it came back': [async () => { for (const p of ['8801', '8802']) await run({ action: 'return_package', packageNo: p, warehouse: 'Lagos', customer: 'Buyer One' }); }, 0],
  'a bale came back and somebody else has it': [async () => {
    await run({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos', customer: 'Buyer One' });
    await sellBales(['8802'], { 9006: 2300 }, { to: 'Buyer Two' });
  }, goods - 60 * 2000],
  'a bale came back and he bought it again that day, dearer': [async () => {
    await run({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos', customer: 'Buyer One' });
    await sellBales(['8802'], { 9006: 2300 });
  }, goods - 60 * 2000 + 60 * 2300],
  'the design of a bale was corrected': [async () => { ['8802/1', '8802/2'].forEach((t) => { cellsOf(t)[3] = '9007'; cellsOf(t)[15] = new Date().toISOString(); }); redraw(); }, goods, { 9006: '9007' }],
  'an admin tried to put a bale back by hand': [async () => {
    const bot = w.createFakeBot();
    await w.controller.handleMessage(bot, w.message('/revert_packages 8802', '777'));
    assert.match(w.textsTo(bot, '777').pop(), /⚠️ 8802: Nothing was reverted: R-\w+ sold bale 8802 and still waits\. ✅ Approve finishes it; ↩️ Revert this sale undoes it after that\./);
  }, goods],
  'the same list was sent and approved again': [async () => {
    const twin = request(list());
    const res = await executeApprovedAction(twin, '777', rates(RATES, PAID));
    assert.equal(res.allItemsFailed, true);
    assert.match(res.message, /Bale 8801: already sold to Buyer One on 2026-12-01 under request R-\w+ — a duplicate, not sold again/);
    assert.equal((await rejectApproval(twin, '777')).ok, true);
  }, goods],
};

test('wherever the first Approve stopped, and whatever happened since: one sale, charged once', async () => {
  const writes = await writesOfASale();
  assert.deepEqual(writes, ['Inventory', 'BaleMovements', 'Customers', 'Customers', 'Transactions', 'Transactions', 'ledger 9006', 'ledger 44200', 'ledger PAY', 'Customers', 'Customers', 'Invoices', 'closed'], 'the goods first, the request last');
  for (let at = 1; at < writes.length; at += 1) {
    for (const landed of [false, true]) {
      for (const [event, [happens, owed, corrected = {}]] of Object.entries(BETWEEN)) {
        const name = `${event}, after ${landed ? 'an unanswered' : 'a refused'} ${writes[at]} (${at})`;
        stock();
        const { id } = await stopped(at, { landed });
        if (queueRow(id)[4] === 'approved') continue; // the last write landed: closed, and nothing waits
        assert.deepEqual(states(...all), his(), name);
        await happens();
        const { res } = await again(id);
        assert.equal(res.ok, true, `${name}: ${res.message}`);
        assert.deepEqual(res.erpFailures, [], `${name}: nothing is left for a hand posting`);
        const onBooks = Object.keys(booked(id)).filter((k) => k !== 'PAY');
        const design = onBooks.includes('9006') ? '9006' : corrected[9006] || '9006'; // sold afresh, it is the corrected one
        closedOnce(id, name, { sold: { 44200: 90, [design]: 60 } });
        assert.equal(owes('Buyer One'), owed - 50000, `${name}: his statement`);
        assert.equal(owes('Buyer Two'), event.includes('somebody else') ? 60 * 2300 : 0, name);
        assert.deepEqual(await executeApprovedAction(id, '888', rates(RATES, PAID)).then((r) => r.ok), false, `${name}: a third tap does nothing`);
        assert.equal(owes('Buyer One'), owed - 50000, name);
      }
    }
  }
});

test('…also when the second Approve is cut off as well, and the third', async () => {
  const writes = await writesOfASale();
  for (let first = 1; first < writes.length; first += 1) {
    for (let second = 0; second < writes.length; second += 1) {
      stock();
      const { id } = await stopped(first);
      await cut((name, n) => n === second, () => executeApprovedAction(id, '888', rates(RATES, PAID)));
      if (queueRow(id)[4] === 'pending') await cut((name) => name === 'closed', () => executeApprovedAction(id, '777', rates(RATES, PAID)));
      if (queueRow(id)[4] === 'pending') assert.equal((await again(id)).res.ok, true);
      closedOnce(id, `${writes[first]}, then ${second}`);
      assert.deepEqual([owes('Buyer One'), states(...all)], [goods - 50000, his()], `${writes[first]}, then ${second}`);
    }
  }
});

test('the write that sells it is refused: nothing is sold and nothing is on the request; its answer is lost: both are there', async () => {
  stock();
  const no = await stopped('Inventory');
  assert.match(no.res.threw, /rate-limiting/);
  assert.deepEqual([states(...all), requestOf(no.id).sold, requestOf(no.id).enrichment], [all.map(() => 'available'), undefined, undefined]);
  stock();
  const { id } = await stopped('Inventory', { landed: true });
  assert.deepEqual(states(...all), his());
  const { at, ...sold } = requestOf(id).sold;
  assert.equal(at, cellsOf('8801/1')[15], 'the stamp of that write');
  assert.deepEqual(sold, { to: 'Buyer One', goods: [
    ['44200', 1450, [['UID-8801-1#1', 30], ['UID-8801-2#2', 30], ['UID-8801-3#3', 30]]],
    ['9006', 2000, [['UID-8802-1#1', 30], ['UID-8802-2#2', 30]]],
  ] });
  assert.equal(requestOf(id).enrichment.amountPaid, 50000, 'and what was entered');
  await again(id);
  closedOnce(id, 'its answer was lost');
});

test('other figures entered the second time: used while nothing is on the books, else not, and whoever entered them is told once', async () => {
  const other = rates({ 44200: 1500, 9006: 2000 }, { paymentMode: 'Paid to Zenith', amountPaid: 70000 });
  stock();
  const fresh = await stopped('BaleMovements');
  assert.deepEqual((await again(fresh.id, other)).told, []);
  closedOnce(fresh.id, 'sold afresh', { rate: { 44200: 1500, 9006: 2000 }, paid: 70000 });
  // The Transactions row is there: its rates stand. No payment is, so that is the one entered now.
  stock();
  const booking = await stopped('ledger 9006');
  const keeps = 'keeps the rates of its first Approve: 44200 at 1,450/yd, not the 1,500/yd typed now. To charge another rate, ↩️ Revert this sale and sell again.';
  assert.deepEqual((await again(booking.id, other)).told, [`ℹ️ R ${keeps}`]);
  closedOnce(booking.id, 'its rates stand', { paid: 70000 });
  assert.equal(requestOf(booking.id).enrichment.paymentMode, 'Paid to Zenith', 'and the request says how it was paid');
  assert.deepEqual(requestOf(booking.id).enrichment.ratePerUnitByDesign, { 44200: 1450, 9006: 2000 });
  // So is the payment.
  stock();
  const paid = await stopped('closed');
  assert.deepEqual((await again(paid.id, other)).told, [`ℹ️ R ${keeps} It has its payment of 50,000 on the ledger already: the 70,000 entered now was not recorded.`]);
  closedOnce(paid.id, 'its payment stands');
  assert.equal(requestOf(paid.id).enrichment.amountPaid, 50000);
  // No rate entered the second time: nothing to tell. None the first time: those entered now.
  stock();
  const bare = await stopped('ledger 9006');
  assert.deepEqual((await again(bare.id, { ...PAID })).told, []);
  closedOnce(bare.id, 'no rate typed now');
  stock();
  const none = await stopped('Invoices', { entered: null });
  assert.deepEqual([requestOf(none.id).sold.goods.map((g) => g[1]), owes('Buyer One')], [[null, null], 0], 'it says that it had none');
  assert.deepEqual((await again(none.id)).told, []);
  assert.deepEqual([requestOf(none.id).enrichment.ratePerUnitByDesign, queueRow(none.id)[4]], [{ 44200: 1450, 9006: 2000 }, 'approved']);
});

test('another customer picked the second time: sold to him while nothing is on the books, else refused by name', async () => {
  const pick = (id, customer, customerId) => queue.updateActionJSON(id, { customer, customerId });
  stock();
  const fresh = await stopped('BaleMovements');
  await pick(fresh.id, 'Buyer Two', 'CUS-2');
  assert.equal((await again(fresh.id)).res.ok, true);
  assert.deepEqual([states(...all), owes('Buyer One'), owes('Buyer Two')], [his('Buyer Two'), 0, goods - 50000]);
  const restarts = w.fake._store.get('BaleMovements').slice(1).filter((r) => r[9] === 'restart');
  assert.deepEqual([...new Set(restarts.map((r) => r[10]))], ['Buyer One'], 'the history says from whom they were taken back');
  // Another of his own names is the same customer, on the request and on the rows.
  for (const at of ['BaleMovements', 'ledger 9006']) {
    stock();
    const { id } = await stopped(at, { aj: { customer: 'Byer Two', customerId: 'CUS-2' } });
    await pick(id, 'Buyer Two', 'CUS-2');
    ['8801/1', '8802/1'].forEach((t) => { cellsOf(t)[11] = 'Buyer Two'; });
    redraw();
    const { res } = await again(id);
    assert.equal(res.ok, true, res.message);
    closedOnce(id, at);
    assert.equal(owes('Buyer Two'), goods - 50000, at);
  }
  // A book row of the first customer is there; or his payment alone.
  for (const books of ['the Transactions row', 'his payment alone']) {
    stock();
    const { id } = books === 'his payment alone' ? await stopped('Transactions') : await stopped('ledger 9006');
    if (books === 'his payment alone') await w.req('services/crmService').recordPayment({ customer: 'Buyer One', amount: 50000, method: 'Cash', userId: '777', txnId: `${id}-PAY` });
    await pick(id, 'Buyer Two', 'CUS-2');
    const { res } = await again(id);
    assert.deepEqual([res.ok, res.message], [false, 'The goods of this request left the shelf at an earlier ✅ Approve, sold to Buyer One, and part of that is on record already. Set the customer back to Buyer One and approve again; to sell to Buyer Two instead, ↩️ Revert that sale and raise a fresh one. Nothing was changed.'], books);
    assert.deepEqual([states(...all), owes('Buyer Two')], [his(), 0], books);
    await pick(id, 'Buyer One', 'CUS-1');
    await again(id);
    closedOnce(id, books);
  }
});

test('a list of which another sale has a part: that part is not charged, and is named', async () => {
  for (const at of ['BaleMovements', 'ledger 9006', 'closed']) {
    stock();
    await sellBales(['8801'], { 44200: 1300 }); // his other sale of the day
    const before = owes('Buyer One');
    const { id } = await stopped(at);
    const { res } = await again(id);
    assert.equal(res.ok, true, res.message);
    assert.deepEqual([booked(id), owes('Buyer One') - before], [{ 9006: 120000, PAY: -50000 }, 70000], at);
    assert.deepEqual(res.bundleReport.failedItems.map((f) => f.packageNo), ['8801'], at);
  }
  // Two lists that share goods, the first one still waiting: they stay with it.
  stock();
  const { id } = await stopped('Transactions');
  const wider = await sellBales(['8802', '8810'], RATES);
  assert.equal(wider.res.ok, true, wider.res.message);
  assert.deepEqual(booked(wider.id), { 44200: 87000 });
  assert.match(wider.res.bundleReport.failedItems[0].reason, /^already sold to Buyer One on 2026-12-01 under request R-\w+ — a duplicate, not sold again$/);
  await again(id);
  closedOnce(id, 'the first list');
  assert.equal(owes('Buyer One'), goods - 50000 + 87000);
});

test('it cannot be rejected while its goods are out or were credited; put back by hand in the sheet, it can', async () => {
  stock();
  const { id } = await stopped('BaleMovements');
  const refused = { ok: false, message: 'The goods of this sale left the shelf at an earlier ✅ Approve, so it cannot be rejected. ✅ Approve finishes it; ↩️ Revert this sale undoes it after that.' };
  assert.deepEqual(await rejectApproval(id, '777'), refused);
  await BETWEEN['all of it came back'][0]();
  assert.deepEqual(await rejectApproval(id, '777'), refused, 'it was credited: the debit is still to be written');
  await again(id);
  assert.equal(owes('Buyer One'), -50000);
  stock();
  const other = await stopped('BaleMovements');
  byHand(...all);
  const read = queue.getAllWithRowIndex;
  queue.getAllWithRowIndex = async () => { throw new Error('socket hang up'); };
  try { assert.match((await rejectApproval(other.id, '777')).message, /^Nothing was rejected: the stock or the approved requests cannot be read now/); } finally { queue.getAllWithRowIndex = read; }
  assert.deepEqual(await rejectApproval(other.id, '777'), { ok: true });
  // Or it is approved: nothing was ever charged, so it is sold afresh, also when its Transactions row had landed.
  for (const at of ['BaleMovements', 'ledger 9006']) {
    stock();
    const { id: next } = await stopped(at);
    byHand(...all);
    assert.equal((await again(next)).res.ok, true);
    assert.deepEqual([states(...all), owes('Buyer One')], [his(), goods - 50000], at);
  }
  // …and not when they are charged already: they stay on this sale's books.
  stock();
  const { id: charged } = await stopped('ledger 44200');
  byHand('8802/1', '8802/2');
  await again(charged);
  closedOnce(charged, 'charged already');
  assert.deepEqual(states('8801/1', '8802/1'), ['sold Buyer One', 'available']);
  // Somebody else has a bale of it by then, by a sale or by hand: it is not taken from him.
  for (const other of ['a sale', 'by hand']) {
    stock();
    const { id: rest } = await stopped('BaleMovements');
    byHand('8802/1', '8802/2');
    if (other === 'a sale') await sellBales(['8802'], { 9006: 2300 }, { to: 'Buyer Two' });
    else { ['8802/1', '8802/2'].forEach((t) => Object.assign(cellsOf(t), { 7: 'sold', 11: 'Buyer Two', 12: DAY })); redraw(); }
    await again(rest);
    assert.deepEqual([booked(rest), states('8802/1'), owes('Buyer Two')], [{ 44200: 130500, PAY: -50000 }, ['sold Buyer Two'], other === 'a sale' ? 138000 : 0], other);
  }
});

test('a row of its goods taken off the sheet by hand: it is finished as it was sold', async () => {
  for (const at of ['BaleMovements', 'ledger 9006', 'closed']) {
    stock();
    const { id } = await stopped(at);
    const rows = w.fake._store.get('Inventory');
    rows.splice(rows.indexOf(cellsOf('8802/2')), 1);
    redraw();
    const { res } = await again(id);
    assert.equal(res.ok, true, res.message);
    closedOnce(id, at);
  }
});

test('its goods change again between the look and the write of the second Approve: nothing is changed, the next tap does it all', async () => {
  const engine = w.req('services/stockEngine');
  const real = engine.restartSaleRows;
  stock();
  const { id } = await stopped('BaleMovements');
  engine.restartSaleRows = async (...a) => { engine.restartSaleRows = real; byHand('8802/1'); return real(...a); };
  try {
    const { res } = await again(id);
    assert.deepEqual([res.ok, res.message], [false, 'The goods of this request left the shelf at an earlier ✅ Approve, and they changed again while this was approved. Nothing was changed — tap ✅ Approve again.']);
  } finally { engine.restartSaleRows = real; }
  assert.deepEqual([states(...all), owes('Buyer One')], [['sold Buyer One', 'sold Buyer One', 'sold Buyer One', 'available', 'sold Buyer One'], 0]);
  await again(id);
  closedOnce(id, 'the next tap');
});

test('what another admin writes on the request while it is approved stays on it', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const second = { docVerify: { seen: 2 } };
  // While its goods are sold: he waits for that write, and adds to what it left.
  stock();
  const id = request(list({ docVerify: { seen: 1 } }));
  const write = sheets.batchUpdateRanges;
  let other;
  sheets.batchUpdateRanges = async (sheet, updates) => {
    if (sheet === 'Inventory' && !other) { other = queue.updateActionJSON(id, second); await tick(); }
    return write(sheet, updates);
  };
  try { assert.equal((await executeApprovedAction(id, '777', rates(RATES, PAID))).ok, true); await other; } finally { sheets.batchUpdateRanges = write; }
  assert.deepEqual([requestOf(id).docVerify, requestOf(id).sold.goods.length, requestOf(id).enrichment.amountPaid], [{ seen: 2 }, 2, 50000]);
  // While a second Approve finishes it.
  stock();
  const { id: next } = await stopped('ledger 44200', { aj: { docVerify: { seen: 1 } } });
  const append = sheets.appendRows;
  sheets.appendRows = async (sheet, rows) => { if (sheet === 'Invoices') await queue.updateActionJSON(next, second); return append(sheet, rows); };
  try { await again(next); } finally { sheets.appendRows = append; }
  closedOnce(next, 'finished');
  assert.deepEqual(requestOf(next).docVerify, { seen: 2 });
});

test('goods put back by hand, sold by a later sale and brought back from THAT: the first sale was never credited', async () => {
  for (const comesBack of [(sale) => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' }), BETWEEN['all of it came back'][0]]) {
    stock();
    const { id } = await stopped('BaleMovements');
    all.forEach((t) => Object.assign(cellsOf(t), { 7: 'available', 11: '', 12: '' }));
    redraw();
    const later = await sellBales(['8801', '8802'], RATES);
    assert.equal(later.res.ok, true);
    await tick();
    await comesBack(later);
    assert.equal(owes('Buyer One'), 0);
    assert.equal((await again(id)).res.ok, true);
    assert.deepEqual([states(...all), owes('Buyer One')], [his(), goods - 50000]);
  }
});

test('goods on the shelf again, sold to ANOTHER customer by a sale that could not list them, and back from him: the first sale was never credited', async () => {
  for (const comesBack of [(sale) => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer Two' }),
    async () => { for (const packageNo of ['8801', '8802']) await run({ action: 'return_package', packageNo, warehouse: 'Lagos', customer: 'Buyer Two' }); }]) {
    stock();
    const { id } = await stopped('BaleMovements');
    byHand(...all);
    const details = queue.detailsWriter;
    queue.detailsWriter = async () => () => null; // no room on that request for its list
    const later = await sellBales(['8801', '8802'], RATES, { to: 'Buyer Two' }).finally(() => { queue.detailsWriter = details; });
    assert.deepEqual([later.res.ok, requestOf(later.id).sold], [true, undefined]);
    await tick();
    await comesBack(later);
    assert.deepEqual([owes('Buyer One'), owes('Buyer Two'), states(...all)], [0, 0, all.map(() => 'available')]);
    // Nothing of the first sale is with its customer, nor was credited to him: it can go.
    assert.equal((await rejectApproval(id, '777')).ok, true);
    assert.deepEqual([queueRow(id)[4], owes('Buyer One')], ['rejected', 0]);
  }
});

test('decided while a return of its goods is still running: the sale waits its turn, and then knows what came back', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const one = { items: [whole('8802')], yardsByDesign: { 9006: 60 } };
  for (const decide of ['approve', 'reject']) {
    stock();
    const { id } = await stopped('BaleMovements', { aj: one });
    const back = request({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos', customer: 'Buyer One' });
    // The other admin taps while the return has put the goods back and has not written its books yet.
    const { appendRows } = sheets;
    let crossing = null;
    sheets.appendRows = async (...a) => {
      if (a[0] === 'Transactions' && !crossing) {
        crossing = (decide === 'approve' ? executeApprovedAction(id, '888', rates(RATES, PAID)) : rejectApproval(id, '888')).catch((e) => ({ threw: e.message }));
        await new Promise((r) => { setTimeout(r, 150); });
        assert.equal(queueRow(id)[4], 'pending', 'it waits for the return');
      }
      return appendRows(...a);
    };
    let res;
    try { assert.equal((await executeApprovedAction(back, '777')).ok, true); res = await crossing; } finally { sheets.appendRows = appendRows; }
    redraw();
    if (decide === 'reject') {
      assert.match(res.message, /left the shelf at an earlier ✅ Approve, so it cannot be rejected/);
      assert.equal(queueRow(id)[4], 'pending');
    } else {
      // Finished from its list: debited once against the credit, the goods stay on the shelf.
      assert.equal(res.ok, true, res.message || res.threw);
      assert.deepEqual([states('8802/1', '8802/2'), booked(id), owes('Buyer One'), queueRow(id)[4]], [['available', 'available'], { 9006: 120000, PAY: -50000 }, -50000, 'approved']);
    }
  }
});

test('a store renamed between the two Approves: its goods are sold again from where they stand now', async () => {
  stock();
  const { id } = await stopped('BaleMovements');
  assert.equal((await run({ action: 'rename_warehouse', oldName: 'Lagos', newName: 'Lagos Main' })).res.ok, true);
  const { res } = await again(id);
  assert.equal(res.ok, true, res.message);
  assert.deepEqual([res.bundleReport.failedItems, res.bundleReport.restartedThans, all.map((t) => `${statusOf(t, 'Lagos Main')} ${cellsOf(t, 'Lagos Main')[11]}`), owes('Buyer One')], [[], 5, his(), goods - 50000]);
  closedOnce(id, 'after the rename');
});

test('a payment that is on the ledger, another figure entered when the sale is sold afresh: the papers keep the first, and he is told', async () => {
  for (const [typed, told] of [[70000, ['ℹ️ R has its payment of 50,000 on the ledger already: the 70,000 entered now was not recorded.']], [50000, []]]) {
    stock();
    const id = request(list());
    // Google refuses the Transactions row, the debits, the invoice and the closing write; the payment pair lands.
    const sheets = w.req('repositories/sheetsClient');
    const own = { appendRows: sheets.appendRows, batchUpdateRanges: sheets.batchUpdateRanges };
    const refused = (a) => { const t = JSON.stringify(a); return a[0] === 'Transactions' || a[0] === 'Invoices' || (a[0] === 'Ledger_Entries' && !/-PAY/.test(t)) || (a[0] === 'ApprovalQueue' && /"approved"/.test(t)); };
    for (const m of Object.keys(own)) sheets[m] = async (...a) => { if (refused(a)) throw Object.assign(new Error('Google Sheets is rate-limiting writes right now'), { code: 'SHEETS_QUOTA' }); return own[m](...a); };
    try { await executeApprovedAction(id, '777', rates(RATES, PAID)); } catch (_) { /* it says what is missing */ } finally { Object.assign(sheets, own); }
    redraw();
    assert.deepEqual(booked(id), { PAY: -50000 });
    const second = await again(id, rates(RATES, { paymentMode: 'Paid to Zenith', amountPaid: typed }));
    assert.deepEqual([second.res.ok, second.told], [true, told]);
    closedOnce(id, `typed ${typed}`);
    assert.deepEqual([requestOf(id).enrichment.amountPaid, requestOf(id).enrichment.paymentMode, rowsOf(id)[0].includes('Paid to Zenith')], [50000, 'Cash', false]);
  }
});

test('undone after a second card picked another customer: for the one it was sold to', async () => {
  stock();
  const sale = await sellBales(['8801'], { 44200: 1450 });
  await queue.updateActionJSON(sale.id, { customer: 'Buyer Two', customerId: 'CUS-2' });
  const undone = await run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer Two' });
  assert.equal(undone.res.ok, true, undone.res.message);
  assert.deepEqual([states('8801/1'), owes('Buyer One'), owes('Buyer Two')], [['available'], 0, 0]);
});

test('a row without an id of its own, or with the id of another row, gets one as it is sold: a corrected number changes nothing', async () => {
  const world = (uid) => reset([...bale('8801', 3, { uid }), ...bale('8802', 2, { uid, design: '9006' })]);
  const renumbered = () => { ['8802/1', '8802/2'].map((t) => cellsOf(t)).forEach((r) => { r[0] = '8899'; }); redraw(); };
  for (const [what, uid] of [['no ids', ''], ['one id on all of them', 'COPIED']]) {
    world(uid);
    const { id } = await stopped('BaleMovements');
    const named = requestOf(id).sold.goods.flatMap((g) => g[2].map(([name]) => name));
    assert.deepEqual([new Set(named).size, named.every((x) => /^.+#\d$/.test(x) && !/^BAL-LEGACY-/.test(x))], [5, true], what);
    assert.deepEqual(named, all.map((t) => `${cellsOf(t)[17]}#${t.slice(-1)}`), `${what}: each row carries it`);
    renumbered();
    await again(id);
    // A restart sells what the list names, so the bale that has another number now waits for a list of its own.
    assert.equal(owes('Buyer One'), 90 * 1450 - 50000, what);
    assert.equal(statusOf('8899/1'), 'available', what);
  }
  // On the books already, it is finished as it was sold.
  world('');
  const { id } = await stopped('ledger 9006');
  renumbered();
  await again(id);
  closedOnce(id, 'finished');
  assert.equal((await run({ action: 'revert_sale_bundle', saleRefId: id, customer: 'Buyer One' })).res.ok, true);
  assert.deepEqual([statusOf('8899/1'), owes('Buyer One')], ['available', -50000]);
});

test('a list too long for its request to say what it sold is sold as before, and found by its goods when it stops', async () => {
  const numbers = Array.from({ length: 70 }, (_, i) => String(3000 + i));
  reset(numbers.flatMap((p) => bale(p, 5)));
  const items = (await w.inventoryRepository.getAll(true)).map((r) => ({ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: r.yards, design: r.design, shade: r.shade, warehouse: r.warehouse }));
  const { id } = await stopped('BaleMovements', { aj: { items, yardsByDesign: { 44200: 10500 } } });
  assert.equal(requestOf(id).sold, undefined);
  assert.equal(requestOf(id).enrichment.amountPaid, 50000, 'the rates still fit');
  assert.equal(statusOf('3069/5'), 'sold');
  assert.equal((await again(id)).res.ok, true);
  assert.deepEqual([booked(id), queueRow(id)[4]], [{ 44200: 15225000, PAY: -50000 }, 'approved']);
});

test('…one that only just fits is left out: what is written on the request later needs room; and when it does not fit the second time, the first one goes', async () => {
  const LIMIT = queue.ACTION_JSON_MAX - 2000;
  const length = (id) => queueRow(id)[2].length;
  const padded = (n) => ({ aj: { note: 'x'.repeat(n) } });
  stock();
  const base = length((await stopped('BaleMovements', padded(0))).id);
  stock();
  const { id: over } = await stopped('BaleMovements', padded(LIMIT - base + 1));
  assert.deepEqual([requestOf(over).sold, requestOf(over).enrichment.amountPaid], [undefined, 50000]);
  await again(over);
  closedOnce(over, 'found by its goods');
  stock();
  const { id } = await stopped('BaleMovements', padded(LIMIT - base));
  assert.deepEqual([length(id), requestOf(id).sold.goods.length], [LIMIT, 2]);
  await again(id, rates({ ...RATES, 44200: 1500 }, { ...PAID, paymentMode: 'Paid to Zenith' }));
  assert.equal(requestOf(id).sold, undefined, 'it said 1,450');
  closedOnce(id, 'at the rates of the second', { rate: { 44200: 1500, 9006: 2000 } });
  await run({ action: 'return_package', packageNo: '8801', warehouse: 'Lagos', customer: 'Buyer One' });
  assert.equal(owes('Buyer One'), 60 * 2000 - 50000, 'and what comes back is credited at them');
  // No room for the rates either: they are saved by themselves, and a refusal of that is told.
  stock();
  const { res } = await cut((name) => name === 'details', () => executeApprovedAction(request(list({ note: 'x'.repeat(queue.ACTION_JSON_MAX - 300) })), '777', rates(RATES, PAID)));
  assert.match(JSON.stringify(res.erpFailures || res.threw), /enrichment persist/);
});

test('a single door says what it sold as well, at the rate its own debit uses', async () => {
  reset([...bale('8801', 2), than('8805', 1)]);
  const snap = await w.snapSale('8801', '44200', 1450, { yards: 60, thans: 2 });
  assert.deepEqual(requestOf(snap.id).sold.goods, [['44200', 1450, [['UID-8801-1#1', 30], ['UID-8801-2#2', 30]]]]);
  // Its design was corrected on the sheet after the request was raised: it is charged as the card said.
  const one = await run({ action: 'sell_than', customer: 'Buyer One', customerId: 'CUS-1', salesDate: DAY, warehouse: 'Lagos', packageNo: '8805', thanNo: 1, design: '9006', shade: '1', yards: 30 }, rates(RATES));
  assert.deepEqual([requestOf(one.id).sold.goods, owes('Buyer One')], [[['44200', 2000, [['UID-8805-1#1', 30]]]], 60 * 1450 + 30 * 2000]);
  await run({ action: 'return_than', packageNo: '8805', thanNo: 1, warehouse: 'Lagos', customer: 'Buyer One' });
  assert.equal(owes('Buyer One'), 60 * 1450);
});

test('📸 Snap Sale has no second run: it is offered Mark as done or Reject, and rejected its goods are nobody\'s duplicate', async () => {
  const { allItemsGone } = w.req('services/saleStockCheck');
  reset(bale('8801', 3));
  const id = request({ action: 'sell_package', customer: 'Buyer One', customerId: 'CUS-1', salesDate: DAY, warehouse: 'Lagos', packageNo: '8801', design: '44200', shade: '1', yards: 90, thans: 3 });
  await cut((name) => name === 'BaleMovements', () => executeApprovedAction(id, '777', rates(RATES)));
  assert.equal(queueRow(id)[4], 'pending');
  assert.equal(allItemsGone(requestOf(id), await w.inventoryRepository.getAll(true)), true);
  assert.equal((await rejectApproval(id, '777')).ok, true);
  assert.deepEqual([statusOf('8801/1'), owes('Buyer One')], ['sold', 0]);
  const { id: sale, res } = await sellBales(['8801'], { 44200: 1450 });
  assert.equal(res.ok, true, res.message);
  assert.deepEqual([booked(sale), owes('Buyer One')], [{ 44200: 130500 }, 130500]);
});

test('what the admins read about it while it waits, wherever its goods are; nothing of the kind once it is approved', async () => {
  const cards = w.req('services/approvalCards');
  const { _internals } = w.req('services/consistencySentinel');
  const FINISHES = /⚠️ The goods of this request left the shelf at an earlier ✅ Approve that stopped half-way\. Tap ✅ Approve: the bot finishes it, or says what is left to do\. Nothing is sold or charged twice\.$/;
  const reads = async (id) => {
    const nightly = _internals.checkPendingSalesAlreadySold({ inventory: await w.inventoryRepository.getAll(true), pending: await queue.getAllPending(), now: Date.now() + 2 * 3600000 });
    assert.deepEqual(nightly, [`Request ${id} is pending although its goods left the shelf at an earlier Approve that stopped half-way. Open it and tap Approve once: the bot finishes it, or says what is left to do. Nothing is sold or charged twice.`]);
    const card = await cards.buildCardFromActionJSON(requestOf(id), {});
    assert.match(card, FINISHES);
    assert.doesNotMatch(card, /NOTHING|check before approving|restarts/);
    // Its Approve goes the ordinary way: it is not offered "Mark as done".
    assert.equal(w.req('services/saleStockCheck').allItemsGone(requestOf(id), await w.inventoryRepository.getAll(true)), false);
  };
  stock();
  const { id } = await stopped('ledger 44200');
  await reads(id);
  await BETWEEN['all of it came back'][0]();
  await reads(id); // on the shelf: it looks like a sale nobody approved yet
  await sellBales(['8801', '8802'], RATES, { to: 'Buyer Two' });
  await reads(id); // all of it with somebody else
  await again(id);
  closedOnce(id, 'its goods are elsewhere');
  assert.deepEqual([owes('Buyer One'), owes('Buyer Two')], [-50000, goods]);
  assert.doesNotMatch(await cards.buildCardFromActionJSON(requestOf(id), { decided: true }), /⚠️/);
});

/* ── a request that was stopped before this repair does not say what it sold ── */

/** 🧵 Sell Bundles sold 8801 and 8802 and wrote its Transactions row; nothing after it. */
async function stoppedBefore(saved) {
  reset([...bale('8801', 2), ...bale('8802', 2, { design: '9006' })]);
  const items = (await w.inventoryRepository.getAll(true)).map((r) => ({ type: 'than', packageNo: r.packageNo, thanNo: r.thanNo, baleUid: r.baleUid, yards: r.yards, design: r.design, shade: r.shade }));
  const id = request(list({ items, ...(saved ? { enrichment: saved } : {}) }));
  await w.req('services/stockEngine').sellItems(items.map((i) => ({ ...i, warehouse: 'Lagos' })), 'Buyer One', DAY,
    { rateFor: (r) => RATES[r.design] }, { event: 'sale', approvalId: id, adminId: '777' });
  await w.req('repositories/transactionsRepository').append({
    user: '555', action: 'sale_bundle', design: '', color: '', qty: 120, before: '4 thans', after: 'sold', status: 'approved',
    salesDate: DAY, customerName: 'Buyer One', saleRefId: id, pricePerYard: 1450, amountPaid: 0, customerId: 'CUS-1',
  });
  return id;
}

test('…its missing debits are written at the rates it saved, else those entered now: never at the door\'s placeholder of 0', async () => {
  const placeholder = { ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 };
  for (const [saved, typed] of [[placeholder, RATES], [undefined, RATES], [rates(RATES), { 44200: 9, 9006: 9 }]]) {
    const id = await stoppedBefore(saved);
    const { res } = await again(id, rates(typed));
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(booked(id), { 44200: 87000, 9006: 120000 });
    assert.equal(queueRow(id)[4], 'approved');
  }
});

test('…and it does not take the goods another sale says it sold, whatever their label reads now', async () => {
  const items = (no) => [no, '8802'].map((packageNo) => ({ type: 'than', packageNo, thanNo: 1, baleUid: `UID-${packageNo === '8802' ? '8802' : '8801'}-1`, yards: 30, design: '44200', shade: '1' }));
  for (const [what, change] of Object.entries({
    'its number was corrected': () => { cellsOf('8801/1')[0] = '8810'; return { items: items('8810') }; },
    'its store was renamed': () => { w.fake._store.get('Inventory').slice(1).forEach((r) => { r[8] = 'Lagos Island'; }); return { warehouse: 'Lagos Island', items: items('8801') }; },
  })) {
    reset([...bale('8801', 1), ...bale('8802', 1)]);
    await sellThans(['8801/1'], 1450);
    const twin = list(change());
    redraw();
    const { id, res } = await run(twin, rates({ 44200: 1600 }));
    assert.equal(res.ok, true, `${what}: ${res.message}`);
    assert.deepEqual([booked(id), owes('Buyer One')], [{ 44200: 48000 }, 91500], `${what}: 8801/1 is charged once`);
    assert.match(res.bundleReport.failedItems.map((f) => f.reason).join(), /already sold to Buyer One on 2026-12-01 under request/, what);
  }
});

test('…nor is it finished with goods another request lists: those are that sale\'s', async () => {
  // It named 8801 and 8802; only 8801 was there. 8802 came in later and was sold to the same customer that day by another request.
  reset([...bale('8801', 2), ...bale('8802', 2, { design: '9006', status: 'in_transit' })]);
  const id = request(list());
  const details = queue.detailsWriter;
  queue.detailsWriter = async () => () => null; // as a sale from before the lists
  await cut((name) => name === 'closed', () => executeApprovedAction(id, '777', rates(RATES))).finally(() => { queue.detailsWriter = details; });
  assert.deepEqual([queueRow(id)[4], requestOf(id).sold, booked(id)], ['pending', undefined, { 44200: 87000 }]);
  ['8802/1', '8802/2'].forEach((t) => { cellsOf(t)[7] = 'available'; });
  redraw();
  const other = await sellBales(['8802'], { 9006: 1600 });
  assert.equal(other.res.ok, true);
  const { res } = await again(id, rates(RATES));
  assert.equal(res.ok, true, res.message);
  assert.deepEqual([booked(id), owes('Buyer One'), queueRow(id)[4]], [{ 44200: 87000 }, 87000 + 96000, 'approved']);
});

test('…and a debit it wrote before its goods had a design is not written again under that design', async () => {
  const id = await stoppedBefore(rates(RATES));
  await w.req('services/accountingService').recordSale({ customer: 'Buyer One', customerId: 'CUS-1', yards: 120, pricePerYard: 1450, design: '', userId: '555', txnId: `${id}-sale` });
  await again(id);
  assert.deepEqual([booked(id), queueRow(id)[4]], [{ sale: 174000 }, 'approved']);
});
