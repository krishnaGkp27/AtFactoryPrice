'use strict';

/**
 * RET-9 — one small offline business for the tests of what a sold than was
 * CHARGED: the real repositories, executors and controller over in-memory
 * sheets, sales and returns as rows of the real ApprovalQueue sheet, the
 * ledger's debits and credits captured. Made-up names and numbers only.
 *
 * Set ADMIN_IDS ('777,888') and EMPLOYEE_IDS ('555') BEFORE requiring this.
 */

const path = require('path');
const { createFakeBot } = require('./fakeBot');
const { createFakeSheets } = require('./fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('./controllerHarness');
const { cb, lastKb } = require('./charFixture');

const INV = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const CUS = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance',
  'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases'];
const QUEUE = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const MOVES = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];

const fake = createFakeSheets({
  Inventory: [INV],
  Customers: [CUS,
    ['CUS-1', 'Buyer One', '080', '', '', 0, 0, '', '', 'Active', '', '', '[]'],
    ['CUS-2', 'Buyer Two', '081', '', '', 0, 0, '', '', 'Active', '', '', '["Byer Two"]'],
    ['CUS-3', 'Buyer Three', '082', '', '', 0, 0, '', '', 'Active', '', '', '[]']],
  ApprovalQueue: [QUEUE],
  BaleMovements: [MOVES],
  Transactions: [['Timestamp']],
});
installFakeSheets(fake);
require(path.join(SRC, 'repositories/sheetsClient'))._internals.governor.sleep = async () => {}; // a sheet that cannot be read is asked again at once
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const req = (p) => require(path.join(SRC, p));

const NAMES = { 777: 'Admin A', 888: 'Admin B', 555: 'Seller' };
req('repositories/usersRepository').getAll = async () => [];
req('repositories/usersRepository').findByUserId = async (id) => ({
  user_id: String(id), name: NAMES[id] || String(id), role: String(id) === '555' ? 'employee' : 'admin',
});
req('services/approvalCards').resolveUserLabel = async (id) => NAMES[String(id)] || String(id);
req('services/auditService').log = async () => true;
req('services/invoiceService').createForSale = async () => null;
const stockEngine = req('services/stockEngine');
if (stockEngine._internals && stockEngine._internals.shadow) stockEngine._internals.shadow = async () => {};
const inventoryRepository = req('repositories/inventoryRepository');
const inventoryService = req('services/inventoryService');
const sessionStore = req('utils/sessionStore');

/** What reached the ledger, the audit log, since the last reset. */
const book = { debits: [], credits: [], audit: [] };
const writtenAt = new WeakMap(); // a debit → when it was written
/** The debits noted so far as rows of the Ledger sheet, worded as `recordSale` words them; the note starts afresh. */
function postDebits() {
  if (!fake._store.has('Ledger_Entries')) fake._store.set('Ledger_Entries', [['entry_id']]);
  for (const d of book.debits.splice(0)) {
    fake._store.get('Ledger_Entries').push([`LE-${fake._store.get('Ledger_Entries').length}`, d.txnId, '2026-12-01', '1100', 'Customer Receivable', d.yards * d.pricePerYard, 0,
      `Sale: ${d.yards} yds ${d.design || ''}  pkg  to ${d.customer} | Not yet paid`, '555', writtenAt.get(d) || '', d.customerId]);
  }
}
const accounting = req('services/accountingService');
accounting.recordSale = async (d) => { writtenAt.set(d, new Date().toISOString()); book.debits.push(d); return {}; };
accounting.recordReturn = async (d) => { if (d.yards * d.pricePerYard > 0) book.credits.push(d); };
accounting.recordPayment = async () => ({});
accounting.getCustomerLedger = async () => ({ outstandingAsOfToday: 1000000 });
req('repositories/auditLogRepository').append = async (event, payload, by) => { book.audit.push({ event, payload, by }); };

/** A stock row; `o` overrides any of design, shade, yards, status, wh, rate, to, on, uid, batch, added. */
function than(pkg, no, o = {}) {
  const sold = (o.status || 'available') === 'sold';
  return [String(pkg), '', '', o.design || '44200', o.shade == null ? '1' : o.shade, String(no), String(o.yards || 30),
    o.status || 'available', o.wh || 'Lagos', String(o.rate == null ? 1000 : o.rate), '2026-07-01',
    sold ? (o.to || 'Buyer One') : '', sold ? (o.on || '2026-12-01') : '', '', '', '', 'fabric',
    o.uid == null ? `UID-${pkg}-${no}` : o.uid, o.added || '2026-07-01T08:00:00.000Z', '', '', o.batch || 'Jul26', ''];
}

let idsAtFirst = []; // column R of each row as the world began
let n = 0;
const newId = () => { n += 1; return `c0de0000-0000-4000-8000-${String(n).padStart(12, '0')}`; };

function reset(rows) {
  fake._store.set('Inventory', [INV, ...rows]);
  idsAtFirst = rows.map((r) => r[17]);
  fake._store.set('ApprovalQueue', [QUEUE]);
  fake._store.set('BaleMovements', [MOVES]);
  fake._store.set('Transactions', [['Timestamp']]);
  fake._store.set('Ledger_Entries', [['entry_id']]);
  ['555', '777', '888'].forEach((id) => sessionStore.clear(id));
  try { req('services/approvalGate')._internals.recent.clear(); } catch (_) { /* no memory to clear */ }
  Object.assign(book, { debits: [], credits: [], audit: [] });
  inventoryRepository.invalidateCache();
  req('repositories/approvalQueueRepository')._internals.forget();
}

const queue = () => fake._store.get('ApprovalQueue');
const queueRow = (id) => queue().slice(1).find((r) => r[0] === id);
const requestOf = (id) => JSON.parse(queueRow(id)[2]);
/** Put a request in the queue without a door. */
function request(aj, { status = 'pending', at = new Date().toISOString(), id = newId() } = {}) {
  queue().push([id, '555', JSON.stringify(aj), '', status, at, status === 'pending' ? '' : at, status === 'pending' ? '' : 'Admin A']);
  return id;
}
/** Two moments of the queue and the history never share a millisecond. */
const tick = () => new Promise((r) => { setTimeout(r, 3); });

/** Raise a request and run its approved executor. */
async function run(aj, enrichment) {
  const id = request(aj);
  const res = await inventoryService.executeApprovedAction(id, '777', enrichment);
  await tick();
  return { id, res };
}
const rates = (map, o = {}) => ({ unit: 'yard', ratePerUnitByDesign: map, paymentMode: 'Not yet paid', amountPaid: 0, ...o });
const CUS_ID = { 'Buyer One': 'CUS-1', 'Buyer Two': 'CUS-2', 'Buyer Three': 'CUS-3' };
const saleBase = (o) => ({
  customer: o.to || 'Buyer One', customerId: CUS_ID[o.to || 'Buyer One'] || '', salesDate: o.on || '2026-12-01', warehouse: o.wh || 'Lagos',
});

/** The than-by-than door (🧵 Sell Bundles, the typed sell line): `['8801/1', …]`, a rate or a map by design. */
async function sellThans(tokens, rate, o = {}) {
  const live = await inventoryRepository.getAll(true);
  const items = tokens.map((t) => {
    const [p, no] = t.split('/');
    const r = live.find((x) => x.packageNo === p && Number(x.thanNo) === Number(no) && x.warehouse === (o.wh || 'Lagos')) || {};
    return { type: 'than', packageNo: p, thanNo: Number(no), baleUid: r.baleUid, yards: r.yards, design: r.design, shade: r.shade, warehouse: o.wh || 'Lagos' };
  });
  const designs = [...new Set(items.map((i) => i.design))];
  const map = typeof rate === 'object' ? rate : Object.fromEntries(designs.map((d) => [d, rate]));
  return run({
    action: 'sale_bundle', ...saleBase(o), items,
    enrichment: { ratePerUnitByDesign: { [designs[0]]: 0 }, paymentMode: '', amountPaid: 0 }, // the door's own placeholder
  }, rates(map));
}
/** 💰 Sell Bale / a scanned PDF: whole bales, numbers only. */
async function sellBales(numbers, map, o = {}) {
  return run({
    action: 'sale_bundle', ...saleBase(o), items: numbers.map((p) => ({ type: 'package', packageNo: String(p), warehouse: o.wh || 'Lagos' })),
    ...(o.yardsByDesign ? { yardsByDesign: o.yardsByDesign } : {}),
  }, rates(map));
}
/** 📸 Snap Sale of one bale. */
async function snapSale(number, design, rate, o = {}) {
  return run({ action: 'sell_package', ...saleBase(o), packageNo: String(number), design, shade: '1', yards: o.yards || 90, thans: o.thans || 3 }, rates({ [design]: rate }));
}
/** The single-than sale of old requests. */
async function sellOneThan(token, design, rate, o = {}) {
  const [p, no] = token.split('/');
  return run({ action: 'sell_than', ...saleBase(o), packageNo: p, thanNo: Number(no), design, shade: '1', yards: 30 }, rates({ [design]: rate }));
}
/** 💲 Update Price, approved. */
const newPrice = (design, price, shade) => run({ action: 'update_price', filters: { design, ...(shade ? { shade } : {}) }, price });

/** A than's row, as the sheet holds it. */
const cellsOf = (token, wh = 'Lagos') => {
  const [p, no] = token.split('/');
  return fake._store.get('Inventory').slice(1).find((x) => String(x[0]) === p && String(x[5]) === no && x[8] === wh);
};
const rateCell = (token, wh) => { const r = cellsOf(token, wh); return r ? Number(r[9]) : undefined; };
const statusOf = (token, wh) => { const r = cellsOf(token, wh); return r ? r[7] : undefined; };
/**
 * Every sale approved so far becomes one from before RET-9: its request does
 * not say what it sold, and a row without an id of its own did not get one.
 */
const asOlderSales = () => {
  queue().slice(1).forEach((r) => {
    const aj = JSON.parse(r[2]);
    delete aj.sold;
    r[2] = JSON.stringify(aj);
  });
  idsAtFirst.forEach((id, i) => { fake._store.get('Inventory')[i + 1][17] = id; });
  inventoryRepository.invalidateCache();
};
/** What a later sale and a price update did to a sold row until RET-9: another rate, and the row stamped. */
const writtenOver = (cells, rate) => Object.assign(cells, { 9: String(rate), 15: new Date().toISOString() });
/** The same for these thans, sold before RET-9. */
const overwriteRate = (tokens, rate, wh) => {
  asOlderSales();
  tokens.forEach((t) => writtenOver(cellsOf(t, wh), rate));
  inventoryRepository.invalidateCache();
};
const credited = () => book.credits.reduce((s, c) => s + c.yards * c.pricePerYard, 0);

/* ── the two return doors and the approvals, through the real controller ── */

const plain = (t) => String(t).replace(/\\/g, '');
const chatOf = (c) => String(c.args.chatId || (c.args.opts && c.args.opts.chat_id));
const textsTo = (bot, uid) => bot.calls
  .filter((c) => ['sendMessage', 'editMessageText'].includes(c.method) && chatOf(c) === String(uid)).map((c) => plain(c.args.text));
const data = (bot) => lastKb(bot).map((b) => b.callback_data);
const message = (text, uid = '555') => ({ message_id: 9, chat: { id: uid, type: 'private' }, from: { id: uid, first_name: 'Test' }, text });

/** Type a return line and walk it to Submit. */
async function typedReturn(line) {
  const bot = createFakeBot();
  await controller.handleMessage(bot, message(line));
  const review = textsTo(bot, '555').pop();
  const s = sessionStore.get('555');
  if (!s) return { bot, review };
  const tap = (d) => controller.handleCallbackQuery(bot, cb(d, '555', s.flowMessageId));
  await tap('rb:go');
  await tap(data(bot).find((d) => d.startsWith('rb:dd:')));
  await tap('rb:c:good');
  await tap('rb:pskip');
  const confirm = textsTo(bot, '555').pop();
  await tap('rb:submit');
  return { bot, review, confirm, id: queue()[queue().length - 1][0], adminCard: textsTo(bot, '777').filter((t) => /Approval required/.test(t)).pop() || '' };
}
/** ↩️ Return goods: the customer, the bale, every than of it (or the one bale number asked for). */
async function tileReturn(customer, bale) {
  const bot = createFakeBot();
  await req('flows/returnFlow').start(bot, '555', '555', null);
  const s = sessionStore.get('555');
  if (!s) return { bot, first: textsTo(bot, '555').pop() };
  const tap = (d) => controller.handleCallbackQuery(bot, cb(d, '555', s.flowMessageId));
  const chip = (re, words) => (lastKb(bot).find((b) => re.test(b.callback_data) && b.text.includes(words)) || {}).callback_data;
  await tap(chip(/^rn:cust:/, customer));
  await tap(chip(/^rn:bale:/, bale));
  if (data(bot).includes('rn:tall')) await tap('rn:tall');
  await tap(data(bot).find((d) => /^rn:tnext/.test(d)) || 'rn:tnext');
  await tap(data(bot).find((d) => d.startsWith('rn:dd:')));
  await tap(data(bot).find((d) => /^rn:c:good/.test(d)));
  await tap('rn:pskip');
  const confirm = textsTo(bot, '555').pop();
  await tap('rn:submit');
  return { bot, confirm, id: queue()[queue().length - 1][0], adminCard: textsTo(bot, '777').filter((t) => /Approval required/.test(t)).pop() || '' };
}
/** One admin's ✅ Approve on the request's own card; returns what they were told. */
async function approve(id, uid) {
  const bot = createFakeBot();
  const tapped = cb(`approve:${id}`, uid, 51);
  tapped.message.reply_markup = { inline_keyboard: [[{ text: '✅ Approve', callback_data: `approve:${id}` }, { text: '❌ Reject', callback_data: `reject:${id}` }]] };
  await controller.handleCallbackQuery(bot, tapped);
  await tick();
  return { bot, reply: textsTo(bot, uid).join('\n---\n') };
}

module.exports = {
  fake, req, controller, inventoryRepository, inventoryService, sessionStore, book, INV, MOVES, createFakeBot, cb,
  than, reset, request, run, rates, queueRow, requestOf, tick, newId,
  sellThans, sellBales, snapSale, sellOneThan, newPrice, cellsOf, rateCell, statusOf, asOlderSales, writtenOver, overwriteRate, credited,
  typedReturn, tileReturn, approve, message, textsTo, plain, postDebits,
};
