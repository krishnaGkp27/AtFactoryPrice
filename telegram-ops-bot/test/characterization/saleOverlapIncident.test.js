'use strict';

/**
 * HLD-1 (PROPOSAL, 09-Dec-2026 — nothing built) — the R-E767 incident, pinned.
 *
 * Owner's screenshot: "Request R-E767 approved, but applied only 6 of 8 Bales
 * … Bale 768 Than 2: already sold to ABBA on 2026-12-08 under request R-9E9B —
 * a duplicate, not sold again".
 *
 * This file pins what the bot does TODAY, through the real controller, the
 * real bundle door, gate, approval wizard, executor, ledger and invoice code:
 *
 *   1. FAULT  — two waiting sale requests can name one than; the second
 *               approval applies partially, the ledger books what applied and
 *               the invoice bills what was requested.
 *   2. SOUND  — once the first is approved, the door refuses the than. So the
 *               incident needs both requests waiting together. Stays true.
 *   3. FAULT  — reverting the partial sale puts back the OTHER request's than
 *               and credits the customer for every requested item.
 *
 * The HLD-1 build inverts the assertions marked FAULT, on purpose, in the
 * same commit that changes the behaviour (specs/HLD-1_STOCK_HOLD.md).
 * Made-up stock, people and customer. No network, no credentials.
 */

require('../helpers/noNetwork');

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,5151';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const SALE_DAY = '2026-12-08';
const WH = 'Kano office';
const ABDUL = '4242';
const YARIMA = '5151';
const ADMIN = '777';

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const DESIGN = { 761: '9006', 762: '9006', 763: '77019', 764: '77019', 765: '9037', 766: '9037', 768: '9037' };

/** Seven bales of three 30-yard thans each, all on the shelf in one store. */
function seedInventory() {
  const rows = [];
  for (const pkg of [761, 762, 763, 764, 765, 766, 768]) {
    for (let t = 1; t <= 3; t += 1) {
      rows.push([String(pkg), '', '', DESIGN[pkg], '1', t, 30, 'available', WH, 0, '2026-11-01', '', '',
        0, 0, '', 'fabric', `U-${pkg}`, '2026-11-01', '', '', 'Dec26', '']);
    }
  }
  return [INV_HEADER, ...rows];
}

function freshSheets() {
  return createFakeSheets({
    Inventory: seedInventory(),
    BaleMovements: [],
    Transactions: [],
    ApprovalQueue: [['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver']],
    Ledger_Entries: [['entry_id', 'txn_id', 'date', 'account_code', 'ledger_name', 'debit', 'credit', 'narration', 'created_by', 'created_at', 'customer_id', 'bank_account']],
    Chart_of_Accounts: [
      ['account_code', 'account_name', 'account_type', 'parent_code', 'is_active'],
      ['1001', 'Cash', 'Asset', '1000', 'TRUE'],
      ['1002', 'Bank', 'Asset', '1000', 'TRUE'],
      ['1100', 'Customer Receivable', 'Asset', '1000', 'TRUE'],
      ['4000', 'Sales', 'Income', '4000', 'TRUE'],
    ],
    Customers: [
      ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
      ['CUST-1', 'ABBA', '0801', '', 'Retail', '0', '0', 'COD', '', 'Active', '2026-01-01', '2026-01-01', '', 'Kano office', '2026-01-01'],
    ],
    Settings: [['Key', 'Value', 'UpdatedAt'], ['INVOICE_MULTIPLIER_ASK', '1', '2026-01-01']],
    AuditLog: [],
  });
}

const fake = freshSheets();
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const shadesRepository = require(path.join(SRC, 'repositories/shadesRepository'));
const designAssetsRepository = require(path.join(SRC, 'repositories/designAssetsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const approvalEvents = require(path.join(SRC, 'events/approvalEvents'));

shadesRepository.getAll = async () => [];
designAssetsRepository.findActive = async () => null;
const PEOPLE = {
  4242: { user_id: '4242', name: 'Abdul', status: 'active', role: 'employee', department: 'Sales', warehouses: WH },
  5151: { user_id: '5151', name: 'Yarima', status: 'active', role: 'employee', department: 'Sales', warehouses: WH },
  777: { user_id: '777', name: 'Krishna', status: 'active', role: 'admin' },
  888: { user_id: '888', name: 'Musa', status: 'active', role: 'admin' },
};
usersRepository.getAll = async () => Object.values(PEOPLE).map((p) => ({ ...p }));
usersRepository.findByUserId = async (id) => (PEOPLE[String(id)] ? { ...PEOPLE[String(id)] } : null);

const msg = (text, uid) => ({ from: { id: uid, first_name: PEOPLE[uid].name }, chat: { id: uid }, text });
let mid = 1000;
function cb(data, uid, messageId) {
  mid += 1;
  return { id: `cb-${mid}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: messageId || mid } };
}
const unesc = (t) => String(t).replace(/\\([_*[\]()~`>#+\-=|{}.!])/g, '$1');
function lastText(bot) {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method)).pop();
  return String((c && c.args.text) || '');
}
/** Every text the bot drew into one chat since call index `from`. */
function textsTo(bot, from, chat) {
  return bot.calls.slice(from)
    .filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)
      && String(c.args.chatId || (c.args.opts && c.args.opts.chat_id)) === String(chat))
    .map((c) => unesc(c.args.text || ''));
}

function resetWorld() {
  const f = freshSheets();
  fake._store.clear();
  for (const [k, v] of f._store) fake._store.set(k, v);
  for (const u of Object.keys(PEOPLE)) sessionStore.clear(u);
  approvalEvents._internals.pendingEnrichment.clear();
  if (approvalEvents._internals.lastTouchedWizard) approvalEvents._internals.lastTouchedWizard.clear();
  inventoryRepository.invalidateCache();
}

/** Typed sell line → review card → seller → date → bill photo → Submit. */
async function raiseTyped(bot, uid, line, billId) {
  const before = fake._store.get('ApprovalQueue').length;
  sessionStore.clear(uid);
  await controller.handleMessage(bot, msg(line, uid));
  const preload = unesc(lastText(bot));
  await controller.handleCallbackQuery(bot, cb('bs:proceed', uid));
  await controller.handleCallbackQuery(bot, cb('bs:sp:0', uid));
  await controller.handleCallbackQuery(bot, cb(`bs:dd:${SALE_DAY}`, uid));
  await controller.handleCallbackQuery(bot, cb('bs:fin', uid));
  await controller.handleFileMessage(bot, { from: { id: uid }, chat: { id: uid }, photo: [{ file_id: billId }] });
  const q = fake._store.get('ApprovalQueue');
  return { requestId: q.length > before ? q[q.length - 1][0] : null, preload };
}

/** ✅ Approve → the whole sale wizard: ABBA, 1,500 a yard, cash, the amount, no multiplier. */
async function approve(bot, id, amount) {
  const from = bot.calls.length;
  mid += 1;
  const anchor = mid + 5000;
  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN, anchor));
  for (let i = 0; i < 14; i += 1) {
    const last = bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)
      && String(c.args.chatId || (c.args.opts && c.args.opts.chat_id)) === ADMIN).pop();
    const text = String((last && last.args.text) || '');
    const kb = ((last && last.args.opts && last.args.opts.reply_markup && last.args.opts.reply_markup.inline_keyboard) || []).flat();
    const pick = (re) => kb.find((b) => re.test(b.text) && String(b.callback_data || '').includes(id));
    const cust = kb.find((x) => /ABBA/.test(x.text) && /:cust:a:|:cust:r:/.test(x.callback_data || ''));
    if (/Step 2/.test(text)) { await controller.handleMessage(bot, msg('1500', ADMIN)); continue; }
    if (/Step 4/.test(text)) { await controller.handleMessage(bot, msg(String(amount), ADMIN)); continue; }
    let b;
    if (/Step 3/.test(text)) b = pick(/Cash/);
    else if (/Step 5/.test(text)) b = pick(/No multiplier/);
    else if (cust) b = cust;
    else b = kb.find((x) => /:cust:all:/.test(x.callback_data || '')) || null;
    if (!b) break;
    await controller.handleCallbackQuery(bot, cb(b.callback_data, ADMIN, anchor));
  }
  return { admin: textsTo(bot, from, ADMIN).join('\n'), from };
}

const col = (name) => INV_HEADER.indexOf(name);
function thanRow(pkg, than) {
  return fake._store.get('Inventory').find((r) => String(r[0]) === String(pkg) && String(r[col('ThanNo')]) === String(than));
}
const statusOf = (pkg, than) => thanRow(pkg, than)[col('Status')];
const ledgerOf = (requestId) => fake._store.get('Ledger_Entries').slice(1).filter((r) => String(r[1]).includes(requestId));
const sum = (rows, i) => rows.reduce((n, r) => n + Number(r[i] || 0), 0);

const A_LINE = 'Sell 768/2, 768/1 kano';
const B_LINE = 'Sell 768/2, 761/1, 761/2, 762/1, 763/1, 764/1, 765/1, 766/1 kano';

test('FAULT (HLD-1) — two waiting sales may name one than; the second approval applies partially and the invoice bills the than that did not apply', async () => {
  resetWorld();
  const bot = createFakeBot();

  const A = await raiseTyped(bot, ABDUL, A_LINE, 'bill-A');
  const B = await raiseTyped(bot, YARIMA, B_LINE, 'bill-B');
  assert.ok(A.requestId && B.requestId, 'both requests were raised');

  // The gap: both wait together, the second one loaded 768/2 with no word about the first.
  const waiting = await approvalQueueRepository.getAllPending();
  assert.deepEqual(waiting.map((r) => r.requestId).sort(), [A.requestId, B.requestId].sort());
  assert.match(B.preload, /8 of 8 typed than\(s\) loaded/);
  const bRow = waiting.find((r) => r.requestId === B.requestId);
  assert.equal(bRow.actionJSON.items.length, 8);
  assert.equal(bRow.actionJSON.twinFlag, undefined, 'no duplicate flag: the two payloads differ');

  await approve(bot, A.requestId, 30000);
  assert.equal(statusOf(768, 2), 'sold');

  const second = await approve(bot, B.requestId, 50000);
  // The owner's screenshot, part by part.
  assert.match(second.admin, /approved, but applied only 6 of 8 Bales\. Ledger updated for what was applied\./);
  assert.match(second.admin, /Partial apply — 1 of 8 item\(s\) did NOT apply \(6 Bales \/ 7 thans \/ 210 yds were recorded\)/);
  assert.match(second.admin, /Bale 768 Than 2: already sold to ABBA on 2026-12-08 under request R-[0-9A-F]{4} — a duplicate, not sold again/);

  // Stock: every than is sold once; B is closed as approved.
  for (const [p, t] of [[761, 1], [761, 2], [762, 1], [763, 1], [764, 1], [765, 1], [766, 1], [768, 1], [768, 2]]) {
    assert.equal(statusOf(p, t), 'sold', `${p}/${t}`);
  }
  assert.deepEqual(await approvalQueueRepository.getAllPending(), []);

  // The books of B: the receivable is debited for the 7 thans that applied …
  const debits = ledgerOf(B.requestId).filter((r) => !/-PAY$/.test(r[1]) && Number(r[5]) > 0 && r[4] === 'Customer Receivable');
  assert.equal(sum(debits, 5), 315000, '210 yd at 1,500');
  // … the payment typed at approval is recorded in full …
  const paid = ledgerOf(B.requestId).filter((r) => /-PAY$/.test(r[1]) && Number(r[6]) > 0);
  assert.equal(sum(paid, 6), 50000);
  // … the Transactions row carries what applied …
  const tx = fake._store.get('Transactions').find((r) => r.includes(B.requestId));
  assert.ok(tx.includes('7 thans'), 'Transactions row says 7 thans');
  // … and the invoice bills all 8 requested thans (FAULT: 240 yd against 210 on the ledger).
  const invoice = fake._store.get('Invoices').find((r) => r[2] === B.requestId);
  assert.equal(Number(invoice[8]), 360000, 'invoice subtotal counts the than that did not apply');
});

test('SOUND — once the first sale is approved the door refuses the than, so the incident needs both requests waiting together', async () => {
  resetWorld();
  const bot = createFakeBot();

  const A = await raiseTyped(bot, ABDUL, A_LINE, 'bill-A');
  await approve(bot, A.requestId, 30000);

  const B = await raiseTyped(bot, YARIMA, B_LINE, 'bill-B');
  assert.match(B.preload, /7 of 8 typed than\(s\) loaded/);
  assert.match(B.preload, /Not loaded \(1\)/);
  assert.match(B.preload, /768 — than 2 is already sold to ABBA/);
  const row = (await approvalQueueRepository.getAllPending()).find((r) => r.requestId === B.requestId);
  assert.equal(row.actionJSON.items.length, 7, 'the request is raised without 768/2');
});

test('FAULT (HLD-1) — reverting the partial sale puts back the OTHER request\'s than and credits every requested item', async () => {
  resetWorld();
  const bot = createFakeBot();

  const A = await raiseTyped(bot, ABDUL, A_LINE, 'bill-A');
  const B = await raiseTyped(bot, YARIMA, B_LINE, 'bill-B');
  await approve(bot, A.requestId, 30000);
  await approve(bot, B.requestId, 50000);

  const res = await inventoryService.revertSaleBundle(B.requestId, ADMIN);
  inventoryRepository.invalidateCache();

  assert.equal(res.ok, true);
  assert.equal(res.revertedThans, 8, 'B sold 7 thans; its revert takes 8 back');
  assert.equal(statusOf(768, 2), 'available', '768/2 was sold under A, and A is still approved and booked');
  assert.equal(statusOf(768, 1), 'sold', 'A\'s other than is untouched');
  const credits = fake._store.get('Ledger_Entries').slice(1).filter((r) => String(r[1]).startsWith(`REVERT-${B.requestId}`));
  assert.equal(sum(credits, 6), 360000, 'the customer is credited for 8 thans; B charged 7 (315,000)');
});
