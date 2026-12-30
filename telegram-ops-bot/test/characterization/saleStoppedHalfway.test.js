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

const { than, reset, request, requestOf, rates, tick, book, rateCell, run, sellThans, sellBales, cellsOf, queueRow, statusOf, postDebits } = w;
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
  [1, 2].forEach((n) => { cellsOf(`8801/${n}`)[9] = '1500'; }); // nor is a cell somebody changed in between
  w.inventoryRepository.invalidateCache();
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

const { req } = w;
const queueRepo = req('repositories/approvalQueueRepository');
const inventoryRepo = w.inventoryRepository;
const stockEngine = w.req('services/stockEngine');
/** Let `obj[fn]` fail from its `from`-th call on, while `work` runs. */
async function refusing(obj, fn, from, work) {
  const orig = obj[fn];
  let n = 0;
  obj[fn] = async (...a) => { n += 1; if (n >= from) throw new Error('Google Sheets is rate-limiting writes right now'); return orig(...a); };
  try { return await work(); } finally { obj[fn] = orig; }
}
/** A sale's first run, stopped at the write that closes it. Its debits are noted in `book`: `postDebits()` puts them on the Ledger sheet, `book.debits = []` is a run whose ledger writes were refused too. */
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

/** Approve it again; the invoices it asks for are noted. */
async function again(id, map) {
  const invoices = req('services/invoiceService');
  const orig = invoices.createForSale;
  const asked = [];
  invoices.createForSale = async ({ item }) => { asked.push(item.actionJSON.yardsByDesign); return null; };
  try {
    const res = await w.inventoryService.executeApprovedAction(id, '888', rates(map));
    await tick();
    assert.equal(res.ok, true, res.message);
    assert.equal(queueRow(id)[4], 'approved');
    return { res, asked, failures: (res.erpFailures || []).map((f) => f.stage), notApplied: res.bundleReport.failedItems.map((f) => `${f.packageNo}: ${f.reason}`) };
  } finally { invoices.createForSale = orig; }
}
const comesBack = async (packageNo, thanNos) => {
  const { res } = await run({ action: 'return_thans', packageNo, thanNos, warehouse: 'Lagos', customer: 'Buyer One', customerId: 'CUS-1' });
  assert.equal(res.ok, true, res.message);
};
const onTheRoad = (t, away) => { cellsOf(t)[7] = away ? 'in_transit' : 'available'; inventoryRepo.invalidateCache(); };

test('what it sold is what its own Transactions row says, whatever came back since: nothing is missing, or all of it is written', async () => {
  for (const ledger of [true, false]) {
    reset(bale('8801', 3));
    const id = await closingRefused([whole('8801')], { 44200: 1450 });
    if (ledger) postDebits(); else book.debits = [];
    await comesBack('8801', [3]);
    const { failures, asked, notApplied } = await again(id, { 44200: 1450 });
    assert.deepEqual(debits(), ledger ? [] : [['44200', 90, 1450]], 'three thans were sold; one of them is credited by its return');
    assert.deepEqual([failures, asked, notApplied], [[], [{ 44200: 90 }], []]);
  }
});

test('…also when every than of it came back: nothing is sold or charged again', async () => {
  for (const ledger of [true, false]) {
    reset(bale('8801', 2));
    const id = await closingRefused([whole('8801')], { 44200: 1450 });
    if (ledger) postDebits(); else book.debits = [];
    await comesBack('8801', [1, 2]);
    const { failures, notApplied } = await again(id, { 44200: 1450 });
    assert.deepEqual([statusOf('8801/1'), statusOf('8801/2')], ['available', 'available']);
    assert.deepEqual(debits(), ledger ? [] : [['44200', 60, 1450]]);
    assert.deepEqual([failures, notApplied], [[], ['8801: not sold to Buyer One now: it came back since, or was never part of the sale booked under this request']]);
  }
});

test('…and when his two sales of that day both name one bale and each took a part of it', async () => {
  for (const ledger of [true, false]) {
    reset(bale('8801', 3));
    onTheRoad('8801/3', true);
    await sellBales(['8801'], { 44200: 1450 }); // 1 and 2
    onTheRoad('8801/3', false);
    const id = await closingRefused([whole('8801')], { 44200: 1700 }); // 3
    if (ledger) postDebits(); else book.debits = [];
    const { failures, asked, notApplied } = await again(id, { 44200: 1700 });
    assert.deepEqual(debits(), ledger ? [] : [['44200', 30, 1700]]);
    assert.deepEqual([failures, asked, notApplied], [[], [{ 44200: 30 }], []]);
  }
});

test('…and when another sale that is booked but still waits sold goods it names', async () => {
  reset([...bale('8801', 2), ...bale('8802', 2)]);
  ['8801/1', '8801/2'].forEach((t) => onTheRoad(t, true));
  const id = await closingRefused([whole('8801'), whole('8802')], { 44200: 1450 }); // 8802 alone
  ['8801/1', '8801/2'].forEach((t) => onTheRoad(t, false));
  book.debits = [];
  const other = await closingRefused([whole('8801')], { 44200: 1700 });
  postDebits();
  const { failures, notApplied } = await again(id, { 44200: 1450 });
  assert.deepEqual([debits(), failures], [[['44200', 60, 1450]], []]);
  assert.match(notApplied.join(), new RegExp(`^8801: already sold to Buyer One on 2026-12-01 under request R-${other.slice(0, 4).toUpperCase()}`));
  postDebits();
  await again(other, { 44200: 1700 });
  assert.deepEqual(debits(), []);
});

test('…and when the design was corrected since: the entry under the old one is this sale\'s', async () => {
  reset(bale('8801', 2));
  const id = await closingRefused([whole('8801')], { 44200: 1450 });
  postDebits();
  ['8801/1', '8801/2'].forEach((t) => { cellsOf(t)[3] = '44201'; });
  inventoryRepo.invalidateCache();
  const { failures, asked } = await again(id, { 44200: 1450, 44201: 1450 });
  assert.deepEqual([debits(), failures, asked], [[], [], [{ 44200: 60 }]]);
});

test('…but of two designs whose debits are both missing nothing is guessed: the missing entries are named', async () => {
  const world = async (names) => {
    reset([...bale('8801', 2), ...bale('8802', 2, { design: '9006' })]);
    const id = await closingRefused(names.map(whole), { 44200: 1450, 9006: 1200 });
    book.debits = [];
    return id;
  };
  // Both bales are still sold: the rows say it.
  await again(await world(['8801', '8802']), { 44200: 1450, 9006: 1200 });
  assert.deepEqual(debits(), [['44200', 60, 1450], ['9006', 60, 1200]]);
  // One came back; its row still says that the request names a second design.
  const id = await world(['8801', '8802']);
  await comesBack('8802', [1, 2]);
  const { res, failures, asked } = await again(id, { 44200: 1450, 9006: 1200 });
  assert.deepEqual([debits(), failures, asked], [[], ['sale ledger and invoice (bundle)'], []]);
  assert.match(res.erpFailures[0].error, /^not written — this request sold 120 yds by its own Transactions row.*Compare Buyer One's statement with that row and post what is missing$/);
  // The bale is not in that store any more: that it is of another design is not known.
  const gone = await world(['8801', '8802']);
  await comesBack('8802', [1, 2]);
  ['8802/1', '8802/2'].forEach((t) => { cellsOf(t)[8] = 'IDUMOTA'; });
  inventoryRepo.invalidateCache();
  assert.deepEqual([(await again(gone, { 44200: 1450, 9006: 1200 })).failures, debits()], [['sale ledger and invoice (bundle)'], []]);
});

test('…and when that row itself was refused: it is written from what is on the ledger and what is still owed to it', async () => {
  reset([...bale('8801', 2), ...bale('8802', 2, { design: '9006' })]);
  const id = await closingRefused([whole('8801'), whole('8802')], { 44200: 1450, 9006: 1200 });
  // Of its books only the entry of 44200 is there.
  book.debits = book.debits.filter((d) => d.design === '44200');
  postDebits();
  const rows = w.fake._store.get('Transactions');
  rows.splice(1);
  const { failures, asked } = await again(id, { 44200: 1450, 9006: 1200 });
  assert.deepEqual(book.debits.map((d) => [d.design, d.yards, d.pricePerYard, d.customerId]), [['9006', 60, 1200, 'CUS-1']]);
  assert.deepEqual(rows.slice(1).map((r) => [r[2], Number(r[5]), r[8]]), [['sale_bundle', 120, 'approved']]);
  assert.deepEqual([failures, asked], [[], [{ 44200: 60, 9006: 60 }]]);
  // Both entries are there and one bale came back since: the row says what was sold, not what is left.
  reset([...bale('8801', 2), ...bale('8802', 2, { design: '9006' })]);
  const other = await closingRefused([whole('8801'), whole('8802')], { 44200: 1450, 9006: 1200 });
  postDebits();
  w.fake._store.get('Transactions').splice(1);
  await comesBack('8802', [1, 2]);
  await again(other, { 44200: 1450, 9006: 1200 });
  assert.deepEqual([debits(), w.fake._store.get('Transactions').slice(1).filter((r) => r[2] === 'sale_bundle').map((r) => Number(r[5]))], [[], [120]]);
});

test('his own thans are told from the other sale\'s where they can be: the first sale only names some of them', async () => {
  // The first sale sold 8801 and 8803; 8801 came back with no request on
  // record, and this one sold it again beside 8802.
  reset([...bale('8801', 2), ...bale('8802', 2), ...bale('8803', 2)]);
  await sellBales(['8801', '8803'], { 44200: 1450 });
  await stockEngine.returnPackage('8801', { warehouse: 'Lagos' }, { event: 'return', adminId: '777' });
  await tick();
  const id = await closingRefused(['8801', '8802', '8803'].map(whole), { 44200: 1450 });
  book.debits = [];
  assert.deepEqual([(await again(id, { 44200: 1450 })).failures, debits()], [[], [['44200', 120, 1450]]], 'four thans, by its own Transactions row');
});

test('a missing book entry is written at the rates the first run stamped on its rows, whatever is typed the second time', async () => {
  const notice = w.req('services/adminNotice');
  const again = async (map, saved = { ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 }, charged = 1450) => {
    const id = await stopped(saved);
    const bot = w.createFakeBot();
    notice.bind(bot);
    try {
      const res = await w.inventoryService.executeApprovedAction(id, '888', rates(map));
      await tick();
      assert.equal(res.ok, true, res.message);
    } finally { notice.bind(null); }
    assert.deepEqual(debits(), [['44200', 60, charged], ['9006', 60, 1200]]);
    assert.deepEqual(w.textsTo(bot, '777'), [], 'nobody else is told');
    return w.textsTo(bot, '888').map((t) => t.replace(/R-\w+/, 'R'));
  };
  // Whoever typed another rate now is told that it was not used.
  const kept = (what) => [`ℹ️ R keeps the rates of its first Approve: ${what}. To charge another rate, ↩️ Revert this sale and sell again.`];
  assert.deepEqual(await again({ 44200: 1500, 9006: 1300 }), kept('9006 at 1,200/yd, not the 1,300/yd typed now · 44200 at 1,450/yd, not the 1,500/yd typed now'));
  assert.deepEqual(await again({ 44200: 1500.5, 9006: 1200 }), kept('44200 at 1,450/yd, not the 1,500.50/yd typed now'));
  assert.deepEqual(await again({ 44200: 1450, 9006: 1200 }), []);
  // Also when the first Approve charged nothing for a design; and one the sale never had is nobody's business.
  assert.deepEqual(await again({ 44200: 1450, 9006: 1200, 9037: 5 }, rates({ 44200: 0, 9006: 1200 }), 0), kept('44200 at 0/yd, not the 1,450/yd typed now'));
});

test('…but the stamp is not the rate charged when the first run charged nothing, or the rows of a design carry two rates', async () => {
  const stamped = async (first, map) => {
    const id = await stopped({ ratePerUnitByDesign: { 44200: 0 }, paymentMode: '', amountPaid: 0 });
    Object.entries(first).forEach(([t, rate]) => { cellsOf(t)[9] = String(rate); });
    inventoryRepo.invalidateCache();
    const res = await w.inventoryService.executeApprovedAction(id, '888', rates(map));
    await tick();
    assert.equal(res.ok, true, res.message);
    return debits().map(([design, , rate]) => [design, rate]);
  };
  // Approved at 0 both times: the cells still read the list price, and nobody is charged it.
  assert.deepEqual(await stamped({ '8801/1': 1000, '8801/2': 1000 }, { 44200: 0, 9006: 1200 }), [['44200', 0], ['9006', 1200]]);
  // No price on the rows: the rate typed now.
  assert.deepEqual(await stamped({ '8801/1': 0, '8801/2': 0 }, { 44200: 1500, 9006: 1200 }), [['44200', 1500], ['9006', 1200]]);
  // Two rates on one design's rows: neither is taken for the design's.
  assert.deepEqual(await stamped({ '8801/1': 1450, '8801/2': 1300 }, { 44200: 1500, 9006: 1200 }), [['44200', 1500], ['9006', 1200]]);
});

/* ── the fourth look, 30-Dec-2026: the request keeps no rates either, and its goods have moved on ── */

/** A first run that got to its books and could save nothing on its request, neither the rates it charged nor that it is closed. */
const savedNothing = (items, map) => refusing(queueRepo, 'updateActionJSON', 1, () => closingRefused(items, map));

test('a booked sale whose goods all came back is not sold again, also when its request does not say that it ran', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2)]);
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450 });
  assert.equal(requestOf(id).enrichment.ratePerUnitByDesign[44200], 0, 'the door\'s placeholder is all it holds');
  postDebits();
  await comesBack('8801', [1, 2, 3]);
  await comesBack('8802', [1, 2]);
  assert.deepEqual([(await again(id, { 44200: 1450 })).failures, debits()], [[], []]);
  assert.deepEqual([statusOf('8801/1'), statusOf('8802/1')], ['available', 'available']);
  assert.equal(w.fake._store.get('Transactions').filter((r) => r[2] === 'sale_bundle').length, 1);
});

test('…nor when it never got all it asked for', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2)]);
  await sellThans(['8801/3', '8802/1', '8802/2'], 1450, { to: 'Buyer Two', on: '2026-11-20' });
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450 });
  postDebits();
  await comesBack('8801', [1, 2]);
  assert.deepEqual([(await again(id, { 44200: 1450 })).failures, debits()], [[], []]);
  assert.deepEqual([1, 2, 3].map((n) => statusOf(`8801/${n}`)), ['available', 'available', 'sold']);
});

test('…and goods that are all another sale\'s are left to it, also when its own Transactions row is missing', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2)]);
  await sellBales(['8801'], { 44200: 1450 });
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450 });
  w.fake._store.get('Transactions').splice(2);
  postDebits();
  await comesBack('8802', [1, 2]);
  const { notApplied } = await again(id, { 44200: 1450 });
  assert.match(notApplied.join('; '), /8801: already sold to Buyer One .* a duplicate.*8802: not sold to Buyer One now: it came back since/);
  assert.deepEqual(debits(), []);
});

test('…nor when one of its bales was sold to somebody else since: that is his, and the other stays on the shelf', async () => {
  for (const stop of [savedNothing, closingRefused]) {
    reset([...bale('8801', 3), ...bale('8802', 2)]);
    const id = await stop([whole('8801'), whole('8802')], { 44200: 1450 });
    postDebits();
    await comesBack('8801', [1, 2, 3]);
    await comesBack('8802', [1, 2]);
    await sellBales(['8801'], { 44200: 1700 }, { to: 'Buyer Two' });
    postDebits();
    assert.deepEqual([(await again(id, { 44200: 1450 })).failures, debits()], [[], []]);
    assert.deepEqual([cellsOf('8801/1')[11], statusOf('8802/1')], ['Buyer Two', 'available']);
  }
});

test('…an ordinary sale whose goods were written since it was raised is sold as always, and waits when the books cannot be read', async () => {
  reset(bale('8801', 2));
  const id = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items: [whole('8801')] });
  await tick();
  await run({ action: 'update_price', filters: { design: '44200' }, price: 1500 });
  const blocked = await refusing(req('repositories/transactionsRepository'), 'getAll', 1, () => w.inventoryService.executeApprovedAction(id, '888', rates({ 44200: 1450 })));
  assert.match(blocked.message, /^its goods were written since this request was raised, and the records needed to finish it safely could not be read .*Nothing was changed/);
  assert.equal(statusOf('8801/1'), 'available');
  assert.deepEqual([(await again(id, { 44200: 1450 })).failures, debits(), statusOf('8801/1')], [[], [['44200', 60, 1450]], 'sold']);
});

test('a missing entry is never written at the rate another sale stamped on the same goods', async () => {
  // Both bales came back and he bought them again the same day, dearer.
  reset([...bale('8801', 3), ...bale('8802', 2)]);
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450 });
  book.debits = [];
  await comesBack('8801', [1, 2, 3]);
  await comesBack('8802', [1, 2]);
  await sellBales(['8801', '8802'], { 44200: 1700 });
  postDebits();
  assert.deepEqual([(await again(id, { 44200: 1450 })).failures, debits()], [[], [['44200', 150, 1450]]]);
  // An earlier sale of the bale is all that is left of it here.
  reset(bale('8801', 3));
  await sellThans(['8801/1'], 1450);
  const rest = await savedNothing([whole('8801')], { 44200: 2000 });
  book.debits = [];
  await comesBack('8801', [2, 3]);
  assert.deepEqual([(await again(rest, { 44200: 2000 })).failures, debits()], [[], [['44200', 60, 2000]]]);
});

test('…and a than of another sale is not taken for one of its own that came back: what is missing is named', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 2)]);
  await sellBales(['8803'], { 44200: 1300 });
  const id = await savedNothing(['8801', '8802', '8803'].map(whole), { 44200: 2000, 9006: 1450 });
  book.debits = [];
  await comesBack('8802', [1, 2]);
  const { failures, notApplied } = await again(id, { 44200: 2000, 9006: 1450 });
  assert.deepEqual([failures, debits()], [['sale ledger and invoice (bundle)'], []]);
  assert.match(notApplied.join('; '), /8803: already sold to Buyer One .* a duplicate/);
  // The same when one than of a bale came back, and the other sale's one than makes up the number.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 1)]);
  await sellBales(['8803'], { 44200: 1300 });
  const other = await savedNothing(['8801', '8802', '8803'].map(whole), { 44200: 2000, 9006: 1450 });
  book.debits = [];
  await comesBack('8802', [2]);
  assert.deepEqual([(await again(other, { 44200: 2000, 9006: 1450 })).failures, debits()], [['sale ledger and invoice (bundle)'], []]);
});

test('the yards of its Transactions row are read as the sheet shows them: with a thousands sign, or rounded', async () => {
  const shown = async (rows, figure) => {
    reset(rows);
    const id = await closingRefused([whole('8801')], { 44200: 1450 });
    book.debits = [];
    w.fake._store.get('Transactions')[1][5] = figure;
    await again(id, { 44200: 1450 });
    return debits();
  };
  assert.deepEqual(await shown(bale('8801', 34), '1,020'), [['44200', 1020, 1450]]);
  assert.deepEqual(await shown(bale('8801', 34), '1,020.00'), [['44200', 1020, 1450]]);
  const odd = () => [than('8801', 1), than('8801', 2), than('8801', 3, { yards: 30.5 })];
  assert.deepEqual(await shown(odd(), '91'), [['44200', 90.5, 1450]]);
  assert.deepEqual(await shown(odd(), '90.5'), [['44200', 90.5, 1450]]);
  assert.deepEqual(await shown(odd(), '95'), [['44200', 95, 1450]], 'not what rounding makes of it: the row stands');
});

test('a design corrected since takes the rate stamped on its own goods, never the first one of the list; without any the missing entry is named', async () => {
  const corrected = async (comeBack, charged = { 44200: 1450, 9006: 2000 }) => {
    reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
    const id = await closingRefused([whole('8801'), whole('8802')], charged);
    book.debits = book.debits.filter((d) => d.design === '9006');
    postDebits();
    if (comeBack) await comesBack('8801', [1, 2, 3]);
    [1, 2, 3].forEach((n) => { cellsOf(`8801/${n}`)[3] = '44201'; });
    inventoryRepo.invalidateCache();
    const { failures } = await again(id, charged);
    return [failures, debits()];
  };
  assert.deepEqual(await corrected(false), [[], [['44201', 90, 1450]]]);
  assert.deepEqual(await corrected(true), [['sale ledger and invoice (bundle)'], []]);
  // It charged nothing for one of its designs: the list price on those goods is no rate of this sale.
  assert.deepEqual(await corrected(false, { 44200: 0, 9006: 2000 }), [['sale ledger and invoice (bundle)'], []]);
  // One rate for all of it: there is nothing to tell apart.
  assert.deepEqual(await corrected(true, { 44200: 1450, 9006: 1450 }), [[], [['44201', 90, 1450]]]);
});

test('…and when its Transactions row was refused as well, goods that are not what they were are no measure: nothing is written, and it is told', async () => {
  const noRow = async (change) => {
    reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
    const id = await closingRefused([whole('8801'), whole('8802')], { 44200: 1450, 9006: 2000 });
    w.fake._store.get('Transactions').splice(1);
    await change();
    inventoryRepo.invalidateCache();
    const { failures, res } = await again(id, { 44200: 1450, 9006: 2000 });
    return [failures, debits(), w.fake._store.get('Transactions').slice(1).filter((r) => r[2] === 'sale_bundle').length, (res.erpFailures[0] || {}).error];
  };
  const told = /^not written — this request has no Transactions row and its goods have changed since.*Compare Buyer One's statement with this request and post what is missing$/;
  // Both entries are on the ledger; one design was corrected: nothing is charged a second time.
  const both = await noRow(async () => { postDebits(); [1, 2].forEach((n) => { cellsOf(`8802/${n}`)[3] = '9007'; }); });
  assert.deepEqual(both.slice(0, 3), [['sale ledger and invoice (bundle)'], [], 0]);
  assert.match(both[3], told);
  // One than of a bale came back, whose entry is missing: how many it sold is not known.
  const part = await noRow(async () => { book.debits = book.debits.filter((d) => d.design === '9006'); postDebits(); await comesBack('8801', [3]); });
  assert.deepEqual(part.slice(0, 3), [['sale ledger and invoice (bundle)'], [], 0]);
  // A bale whose entry is missing is not found any more: its number was corrected.
  const gone = await noRow(async () => { book.debits = book.debits.filter((d) => d.design === '9006'); postDebits(); [1, 2, 3].forEach((n) => { cellsOf(`8801/${n}`)[0] = '8810'; }); });
  assert.deepEqual(gone.slice(0, 3), [['sale ledger and invoice (bundle)'], [], 0]);
  // Nothing changed: the goods say it all.
  assert.deepEqual((await noRow(async () => { book.debits = book.debits.filter((d) => d.design === '9006'); postDebits(); })).slice(0, 3), [[], [['44200', 90, 1450]], 1]);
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

/* ── the last look, 30-Dec-2026: a first Approve that got only a part of the list ── */

/** Approve it again and note what the invoice is asked for: yards and rates by design. */
async function finish(id, map) {
  const invoices = req('services/invoiceService');
  const orig = invoices.createForSale;
  const bills = [];
  invoices.createForSale = async ({ item, enrichment }) => {
    bills.push(Object.entries(item.actionJSON.yardsByDesign).map(([design, yards]) => [design, yards, enrichment.ratePerUnitByDesign[design]]).sort());
    return null;
  };
  try {
    const { res } = { res: await w.inventoryService.executeApprovedAction(id, '888', rates(map)) };
    await tick();
    assert.equal(res.ok, true, res.message);
    return { told: res.erpFailures.map((f) => f.error), debits: debits(), bills, rows: w.fake._store.get('Transactions').slice(1).filter((r) => r[14] === id).map((r) => Number(r[5])) };
  } finally { invoices.createForSale = orig; }
}
const onlyDebited = (...designs) => { book.debits = book.debits.filter((d) => designs.includes(d.design)); postDebits(); };
const noTransactionsRow = (id) => { const t = w.fake._store.get('Transactions'); t.splice(0, t.length, ...t.filter((r) => r[14] !== id)); };

test('a bale that was gone before the first Approve was never part of the sale: what is missing is written, without its Transactions row too', async () => {
  const map = { 44200: 1700, 9006: 1450 };
  for (const owner of ['Buyer Two', 'Buyer One']) { // his own earlier sale of the day: a list sent again with more bales
    for (const row of [true, false]) {
      reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 2)]);
      await sellBales(['8803'], { 44200: 1700 }, { to: owner });
      book.debits = [];
      const id = await savedNothing(['8801', '8802', '8803'].map(whole), map);
      if (!row) noTransactionsRow(id);
      onlyDebited('9006');
      const done = await finish(id, map);
      assert.deepEqual(done, { told: [], debits: [['44200', 90, 1700]], bills: [[['44200', 90, 1700], ['9006', 60, 1450]]], rows: [150] }, `${owner}, row ${row}`);
    }
  }
  // The bale that was gone is of a third design, and the one nobody debited came back since: its yards are what the row holds more.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8804', 1, { design: '9010' })]);
  await sellBales(['8804'], { 9010: 2500 }, { to: 'Buyer Two' });
  const third = await savedNothing(['8801', '8802', '8804'].map(whole), { ...map, 9010: 2500 });
  onlyDebited('9006');
  await comesBack('8801', [1, 2, 3]);
  assert.deepEqual((({ told, debits: written }) => [told, written])(await finish(third, { ...map, 9010: 2500 })), [[], [['44200', 90, 1700]]]);
  // It was the only goods of its design: nothing is missing, and nobody is sent to look for it.
  reset([...bale('8802', 2, { design: '9006' }), ...bale('8803', 1)]);
  await sellBales(['8803'], { 44200: 1700 }, { to: 'Buyer Two' });
  const id = await savedNothing([whole('8802'), whole('8803')], map);
  noTransactionsRow(id);
  book.debits = book.debits.filter((d) => d.customer === 'Buyer One');
  postDebits();
  assert.deepEqual(await finish(id, map), { told: [], debits: [], bills: [[['9006', 60, 1450]]], rows: [60] });
});

test('…nor is a than sold weeks ago out of a bale that is now sold whole', async () => {
  const map = { 44200: 1700, 9006: 1450 };
  const opened = async () => {
    reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8810', 1)]);
    await sellThans(['8801/1'], 1700, { to: 'Buyer Two', on: '2026-11-20' });
    book.debits = [];
  };
  await opened();
  const id = await savedNothing([whole('8801'), whole('8802')], map);
  noTransactionsRow(id);
  onlyDebited('9006');
  assert.deepEqual(await finish(id, map), { told: [], debits: [['44200', 60, 1700]], bills: [[['44200', 60, 1700], ['9006', 60, 1450]]], rows: [120] });
  // Beside goods another sale of the day names too, and never sold: they are this sale's.
  await opened();
  onTheRoad('8802/1', true);
  await sellThans(['8810/1', '8802/1'], map);
  onTheRoad('8802/1', false);
  book.debits = [];
  const other = await savedNothing([whole('8801'), whole('8802')], map);
  book.debits = [];
  assert.deepEqual(await finish(other, map), { told: [], debits: [['44200', 60, 1700], ['9006', 60, 1450]], bills: [[['44200', 60, 1700], ['9006', 60, 1450]]], rows: [120] });
});

test('…but goods that were written since are not taken for such: they are told, also when another sale names all that is left', async () => {
  const map = { 44200: 1700, 9006: 1450 };
  const told = /^not written — this request has no Transactions row and its goods have changed since/;
  // The bale nobody debited came back since.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
  const id = await savedNothing([whole('8801'), whole('8802')], map);
  noTransactionsRow(id);
  onlyDebited('9006');
  await comesBack('8801', [1, 2, 3]);
  const back = await finish(id, map);
  assert.match(back.told[0], told);
  assert.deepEqual([back.debits, back.rows], [[], []]);
  // Every row of it is named by an older approved sale that found them on the road.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8810', 1)]);
  const all = ['8801/1', '8801/2', '8801/3', '8802/1', '8802/2'];
  all.forEach((t) => onTheRoad(t, true));
  await sellBales(['8810', '8801', '8802'], map);
  all.forEach((t) => onTheRoad(t, false));
  book.debits = [];
  const named = await savedNothing([whole('8801'), whole('8802')], map);
  noTransactionsRow(named);
  onlyDebited('9006');
  const left = await finish(named, map);
  assert.match(left.told[0], told);
  assert.deepEqual([left.debits, left.rows], [[], []]);
  // A row that does not say when it was written: it may have been this sale's.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 2)]);
  await sellBales(['8803'], { 44200: 1700 }, { to: 'Buyer Two' });
  const unclear = await savedNothing(['8801', '8802', '8803'].map(whole), map);
  noTransactionsRow(unclear);
  onlyDebited('9006');
  cellsOf('8803/1')[15] = 'n/a';
  inventoryRepo.invalidateCache();
  assert.match((await finish(unclear, map)).told[0], told);
});

test('goods written again after that run for another reason say nothing about when it began', async () => {
  const map = { 44200: 1700, 9006: 1450 };
  const editedSince = (...tokens) => { tokens.forEach((t) => { cellsOf(t)[15] = new Date().toISOString(); }); inventoryRepo.invalidateCache(); };
  // One bale came back, then the shade of the other was corrected: of which design the missing yards are is not known.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
  const id = await savedNothing([whole('8801'), whole('8802')], map);
  book.debits = [];
  await comesBack('8802', [1, 2]);
  await tick();
  editedSince('8801/1', '8801/2', '8801/3');
  const { told, debits: written } = await finish(id, map);
  assert.match(told[0], /^not written — this request sold 150 yds by its own Transactions row/);
  assert.deepEqual(written, []);
  // Every bale of it edited, one gone before the first Approve, no Transactions row: the debit that landed says when it ran.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8803', 2)]);
  await sellBales(['8803'], { 44200: 1700 }, { to: 'Buyer Two' });
  cellsOf('8803/1')[15] = '2026-12-01T08:00:00.000Z'; cellsOf('8803/2')[15] = '2026-12-01T08:00:00.000Z';
  const all = await savedNothing(['8801', '8802', '8803'].map(whole), map);
  noTransactionsRow(all);
  onlyDebited('9006');
  editedSince('8801/1', '8801/2', '8801/3', '8802/1', '8802/2');
  assert.deepEqual((await finish(all, map)).debits, [['44200', 90, 1700]]);
  // One came back and the other was edited after that, whichever single book of it landed: goods are missing, and that is told.
  const onlyBook = {
    'one debit': () => onlyDebited('9006'),
    'the invoice': (ref) => {
      book.debits = [];
      const row = Object.fromEntries(req('repositories/invoicesRepository').HEADERS.map((h) => [h, '']));
      w.fake._store.set('Invoices', [Object.keys(row), Object.values({ ...row, invoice_no: 'INV-1', token: 't', request_id: ref, created_at: new Date().toISOString() })]);
    },
  };
  for (const [name, landed] of Object.entries(onlyBook)) {
    reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
    const one = await savedNothing([whole('8801'), whole('8802')], map);
    noTransactionsRow(one);
    landed(one);
    await new Promise((r) => { setTimeout(r, 5); });
    await comesBack('8801', [1, 2, 3]);
    await new Promise((r) => { setTimeout(r, 5); });
    editedSince('8802/1', '8802/2');
    const done = await finish(one, map);
    assert.match(done.told[0] || '', /^not written — this request has no Transactions row and its goods have changed since/, name);
    assert.deepEqual(done.debits, [], name);
    w.fake._store.delete('Invoices');
  }
});

test('the rate of its only design is read off its own Transactions row when no goods of it can tell', async () => {
  const typed = { 44200: 1500 };
  // Everything came back.
  reset([...bale('8801', 3), ...bale('8802', 2)]);
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450 });
  book.debits = [];
  await comesBack('8801', [1, 2, 3]);
  await comesBack('8802', [1, 2]);
  w.fake._store.get('Transactions').find((r) => r[14] === id)[15] = '1,450'; // as the sheet can show it
  assert.deepEqual((await finish(id, typed)).debits, [['44200', 150, 1450]]);
  // The goods are his, but an older sale of the day names them too.
  reset([...bale('8801', 2), ...bale('8810', 1)]);
  ['8801/1', '8801/2'].forEach((t) => onTheRoad(t, true));
  await sellBales(['8810', '8801'], { 44200: 1300 });
  ['8801/1', '8801/2'].forEach((t) => onTheRoad(t, false));
  book.debits = [];
  const other = await savedNothing([whole('8801')], { 44200: 1450 });
  book.debits = [];
  assert.deepEqual((await finish(other, typed)).debits, [['44200', 60, 1450]]);
  // Two designs, one of them named by that older sale: the stamp is this sale's, which wrote the rows.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8810', 1)]);
  ['8802/1', '8802/2'].forEach((t) => onTheRoad(t, true));
  await sellBales(['8810', '8802'], { 44200: 1300, 9006: 1900 });
  ['8802/1', '8802/2'].forEach((t) => onTheRoad(t, false));
  const both = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450, 9006: 2000 });
  book.debits = [];
  assert.deepEqual((await finish(both, { 44200: 1450, 9006: 2050 })).debits, [['44200', 90, 1450], ['9006', 60, 2000]]);
  // …also when it names both of them, and only the Transactions row is there to say when this one ran.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8810', 1)]);
  const theirs = ['8801/1', '8801/2', '8801/3', '8802/1', '8802/2'];
  theirs.forEach((t) => onTheRoad(t, true));
  await sellBales(['8810', '8801', '8802'], { 44200: 1300, 9006: 1900 });
  theirs.forEach((t) => onTheRoad(t, false));
  const wholly = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450, 9006: 2000 });
  book.debits = [];
  const row = w.fake._store.get('Transactions').find((r) => r[14] === wholly);
  row[0] = new Date(Date.parse(row[0]) + 30000).toISOString(); // Google was slow: half a minute after the goods
  assert.deepEqual((await finish(wholly, { 44200: 1500, 9006: 2050 })).debits, [['44200', 90, 1450], ['9006', 60, 2000]]);
  // …but not the stamp of goods that older sale did sell, before this one ran.
  reset([...bale('8801', 3), ...bale('8802', 2), ...bale('8803', 2), ...bale('8810', 1)]);
  ['8802/1', '8802/2'].forEach((t) => onTheRoad(t, true));
  await sellBales(['8810', '8802', '8803'], { 44200: 1300 });
  ['8802/1', '8802/2'].forEach((t) => onTheRoad(t, false));
  await new Promise((r) => { setTimeout(r, 5); });
  const part = await savedNothing(['8801', '8802', '8803'].map(whole), { 44200: 1450 });
  book.debits = [];
  assert.deepEqual((await finish(part, { 44200: 1500 })).debits, [['44200', 150, 1450]]);
  // Of two designs the row carries one rate and does not say whose: the ones typed now.
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
  const two = await savedNothing([whole('8801'), whole('8802')], { 44200: 1450, 9006: 2000 });
  onlyDebited('9006');
  await comesBack('8801', [1, 2, 3]);
  assert.deepEqual((await finish(two, { 44200: 1500, 9006: 2000 })).debits, [['44200', 90, 1500]]);
});

test('an invoice issued by the second Approve carries the rates its ledger entries were written at', async () => {
  const sold = async (change, typed, first = { 44200: 1700, 9006: 2000 }) => {
    reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
    const id = await savedNothing([whole('8801'), whole('8802')], first);
    postDebits();
    await change();
    inventoryRepo.invalidateCache();
    const { told, debits: written, bills } = await finish(id, typed);
    assert.deepEqual([told, written], [[], []]);
    return bills[0];
  };
  assert.deepEqual(await sold(() => comesBack('8802', [1, 2]), { 44200: 1700, 9006: 2100 }), [['44200', 90, 1700], ['9006', 60, 2000]]);
  assert.deepEqual(await sold(() => [1, 2].forEach((n) => { cellsOf(`8802/${n}`)[3] = '9007'; }), { 44200: 1700, 9007: 2000 }), [['44200', 90, 1700], ['9006', 60, 2000]]);
  assert.deepEqual(await sold(() => {}, { 44200: 1700, 9006: 2000 }, { 44200: 1234.56, 9006: 3.2 }), [['44200', 90, 1234.56], ['9006', 60, 3.2]]);
  assert.deepEqual(await sold(() => [1, 2].forEach((n) => w.writtenOver(cellsOf(`8802/${n}`), 2500)), { 44200: 1700, 9006: 2000 }), [['44200', 90, 1700], ['9006', 60, 2000]], 'whatever the cell reads today');
});

test('a debited design none of its goods carries any more was corrected: its yards never make up for those that are missing', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1700, 9006: 2000 });
  onlyDebited('9006');
  [1, 2].forEach((n) => { cellsOf(`8802/${n}`)[3] = '9007'; cellsOf(`8802/${n}`)[15] = new Date().toISOString(); });
  await comesBack('8801', [1, 2]); // as many yards as the corrected bale holds
  const { told, debits: written } = await finish(id, { 44200: 1700, 9007: 2000 });
  assert.match(told[0], /^not written — this request sold 150 yds by its own Transactions row, they are not all on the ledger/);
  assert.deepEqual(written, []);
});

test('…but goods that are not found any more can be of that design: a bale whose number was corrected stops nothing', async () => {
  reset([...bale('8801', 3), ...bale('8802', 2, { design: '9006' })]);
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1700, 9006: 2000 });
  onlyDebited('9006');
  [1, 2].forEach((n) => { cellsOf(`8802/${n}`)[0] = '8892'; });
  inventoryRepo.invalidateCache();
  assert.deepEqual((({ told, debits: written }) => [told, written])(await finish(id, { 44200: 1700, 9006: 2000 })), [[], [['44200', 90, 1700]]]);
  // A than that is not found names its design on the list itself.
  reset([...bale('8801', 2, { uid: '' }), ...bale('8802', 2, { design: '9006' })]);
  const thans = [1, 2].map((thanNo) => ({ type: 'than', packageNo: '8801', thanNo, yards: 30, design: '44200', shade: '1', warehouse: 'Lagos' }));
  const lost = await savedNothing([...thans, whole('8802')], { 44200: 1700, 9006: 2000 });
  onlyDebited('9006');
  ['8801/1', '8801/2'].map((t) => cellsOf(t)).forEach((r) => { r[0] = '8891'; });
  inventoryRepo.invalidateCache();
  assert.deepEqual((({ told, debits: written }) => [told, written])(await finish(lost, { 44200: 1700, 9006: 2000 })), [[], [['44200', 60, 1700]]]);
});

test('a figure the sheet shows without decimals leaves a rest that is its rounding, not goods', async () => {
  const shownAs = async (third) => {
    reset([than('8801', 1, { yards: 30.5 }), than('8801', 2), than('8801', 3), ...bale('8802', 2, { design: '9006' }), ...bale('8804', 1, { design: '9010' })]);
    if (third) await sellBales(['8804'], { 9010: 2500 }, { to: 'Buyer Two' });
    book.debits = [];
    const id = await savedNothing(['8801', '8802', ...(third ? ['8804'] : [])].map(whole), { 44200: 1700, 9006: 2000, 9010: 2500 });
    postDebits();
    w.fake._store.get('Transactions').find((r) => r[14] === id)[5] = '151';
    await comesBack('8802', [1, 2]);
    const { told, debits: written } = await finish(id, { 44200: 1700, 9006: 2000, 9010: 2500 });
    return [told, written];
  };
  assert.deepEqual(await shownAs(false), [[], []]);
  assert.deepEqual(await shownAs(true), [[], []], 'nor is it debited as a design he never got');
  // …nor does it make goods that are here longer than they are.
  reset([than('8801', 1, { yards: 30.5 }), than('8801', 2), than('8801', 3), ...bale('8802', 2, { design: '9006' })]);
  const id = await savedNothing([whole('8801'), whole('8802')], { 44200: 1700, 9006: 2000 });
  onlyDebited('9006');
  w.fake._store.get('Transactions').find((r) => r[14] === id)[5] = '151';
  await comesBack('8802', [1, 2]);
  assert.deepEqual((await finish(id, { 44200: 1700, 9006: 2000 })).debits, [['44200', 90.5, 1700]]);
});

test('a whole bale sold but for one than that is left to another request: that than is named', async () => {
  reset([...bale('8803', 3), ...bale('8804', 2)]);
  onTheRoad('8803/1', true);
  const first = await sellThans(['8804/2', '8803/1'], 1700);
  onTheRoad('8803/1', false);
  const id = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items: [whole('8803')] });
  await stockEngine.sellItems([whole('8803')], 'Buyer One', '2026-12-01', { rateFor: () => 1700 }, { event: 'sale', approvalId: id, adminId: '777' });
  await tick();
  book.debits = [];
  const res = await w.inventoryService.executeApprovedAction(id, '888', rates({ 44200: 1700 }));
  assert.deepEqual(debits(), [['44200', 60, 1700]]);
  assert.deepEqual(res.bundleReport.failedItems, [{ packageNo: '8803', thanNo: 1, type: 'than', reason: `already sold to Buyer One on 2026-12-01 under request R-${first.id.slice(0, 4).toUpperCase()} — a duplicate, not sold again` }]);
  // The rest of a bale sold whole, after one than of it went to him the same day: nothing is wrong, and nothing is said.
  reset(bale('8803', 3));
  await sellThans(['8803/1'], 1450);
  const rest = await sellBales(['8803'], { 44200: 1450 });
  assert.deepEqual([rest.res.bundleReport.appliedThans, rest.res.bundleReport.failedItems], [2, []]);
  // A list of thans names it once, as the item it is.
  reset([...bale('8803', 3), ...bale('8804', 2)]);
  onTheRoad('8803/1', true);
  await sellThans(['8804/2', '8803/1'], 1700);
  onTheRoad('8803/1', false);
  const thans = [1, 2].map((thanNo) => ({ type: 'than', packageNo: '8803', thanNo, warehouse: 'Lagos' }));
  const listed = request({ action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos', items: thans });
  await stockEngine.sellItems(thans, 'Buyer One', '2026-12-01', { rateFor: () => 1700 }, { event: 'sale', approvalId: listed, adminId: '777' });
  const again2 = await w.inventoryService.executeApprovedAction(listed, '888', rates({ 44200: 1700 }));
  assert.deepEqual([again2.bundleReport.restartedThans, again2.bundleReport.failedItems.map((f) => `${f.packageNo}/${f.thanNo}`)], [1, ['8803/1']]);
});
