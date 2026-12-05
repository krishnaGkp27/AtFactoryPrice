'use strict';

/**
 * CAT-E1 — 📥 Catalogue Entry, through the REAL controller: the tile, the
 * typed lines, a sheet, the template, ✅ Submit, the admin's card, ✅ Approve,
 * what lands in the two catalogue sheets, and an approval whose one write
 * fails (nothing is saved, the request waits).
 *
 * Owner, 04-Dec-2026: "There will be entries made for this through one admin
 * approval, entered by one of the employees in the company as a sheet or in
 * the typing." His five choices (specs/CAT-E1_CATALOGUE_ENTRY.md §2): a line
 * with no customer is a COUNT; the door is for the departments that list the
 * tile, and for admins; a customer who is not on the list is not read.
 *
 * Every design, place and name below is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const A1 = '777';
const A2 = '888';
const EMP = '4242';

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, design, wh) => [pkg, 'SA/1', '', design, '3', 1, 30, 'available', wh, 0, '2026-12-03', '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-03', '', '', 'Dec26', ''];
// CAT-L1 — the live headers end in `Load` (CatalogStock I, CatalogLedger Q).
const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt', 'Load'];
const LEDGER_H = ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt', 'Load'];
const QUEUE_H = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const CUST_H = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];

const INVENTORY = [inv('101', '7001', 'Store One'), inv('102', '7002', 'Office Two'), inv('103', '7003', 'Store One'), inv('104', '0746', 'Store One')];
/** 7001 Big at Store One: 1 with us, 2 with customers. 7002 Big at Office Two: 9 with us. */
const STOCK = [['7001', 'Big', 'Store One', 3, 1, 2, 0, ''], ['7002', 'Big', 'Office Two', 9, 9, 0, 0, '']];
const CUSTOMERS = [
  ['C1', 'First Buyer', '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '', '', ''],
  ['C2', 'Second Buyer', '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '', '', ''],
  ['C3', 'Gone Buyer', '', '', 'Retail', 0, 0, 'COD', '', 'Inactive', '', '', '', '', ''],
];

const sheets = createFakeSheets({
  Inventory: [INV_H, ...INVENTORY], CatalogStock: [STOCK_H, ...STOCK], CatalogLedger: [LEDGER_H],
  ApprovalQueue: [QUEUE_H], Customers: [CUST_H, ...CUSTOMERS], Settings: [['key', 'value', 'notes']],
});
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

// The door downloads a sheet from Telegram; the test hands it the bytes.
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
let FILE = Buffer.alloc(0);
telegramFiles.downloadTelegramFile = async () => ({ buffer: FILE, ext: 'xlsx', mimeType: 'x' });

const controller = loadController();
const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const departmentsRepo = require(path.join(SRC, 'repositories/departmentsRepository'));
const catalogStockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const catalogLedgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const flow = require(path.join(SRC, 'flows/catalogueEntryFlow'));

const person = (user_id, name, role, dept) => ({ user_id, name, role, departments: dept ? [dept] : [], department: dept, status: 'active', warehouses: ['Store One'] });
const USERS = [
  person(A1, 'Admin One', 'admin', ''), person(A2, 'Admin Two', 'admin', ''),
  person(EMP, 'Abdul', 'employee', 'Catalogue'), person('4545', 'Yarima', 'employee', 'Catalogue'),
  person('4343', 'Bola', 'employee', 'Sales'), person('4444', 'Musa', 'marketer', 'Catalogue'),
];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
let DEPTS = {};
departmentsRepo.findByName = async (n) => (DEPTS[n] ? { dept_name: n, status: 'active', allowed_activities: DEPTS[n] } : null);

let failingOriginals = null;
function reset({ stock = STOCK, ledger = [], queue = [] } = {}) {
  if (failingOriginals) { Object.assign(sheetsClient, failingOriginals); failingOriginals = null; }
  DEPTS = { Catalogue: ['catalog_tracker', 'catalog_entry'], Sales: ['supply_request'] };
  sheets._store.set('CatalogStock', [STOCK_H, ...stock.map((r) => [...r])]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger.map((r) => [...r])]);
  sheets._store.set('ApprovalQueue', [QUEUE_H, ...queue.map((r) => [...r])]);
  sheets._store.set('Customers', [CUST_H, ...CUSTOMERS.map((r) => [...r])]);
  catalogStockRepo.invalidateCache();
  catalogLedgerRepo.invalidateCache();
  customersRepository.invalidateCache();
  for (const u of USERS) sessionStore.clear(u.user_id);
}
/**
 * Make the n-th call of one client method on one sheet fail (the write is
 * not made). `sheetName` null: the n-th call whatever its first argument
 * (the one all-or-nothing write names no single sheet).
 */
function failing(method, sheetName, nth = 1) {
  if (!failingOriginals) failingOriginals = {};
  if (!failingOriginals[method]) failingOriginals[method] = sheetsClient[method];
  const real = failingOriginals[method];
  let seen = 0;
  sheetsClient[method] = async (name, ...rest) => {
    if (sheetName === null || name === sheetName) { seen += 1; if (seen === nth) throw new Error('The service is currently unavailable.'); }
    return real(name, ...rest);
  };
}
function mended() { if (failingOriginals) { Object.assign(sheetsClient, failingOriginals); failingOriginals = null; } }
/**
 * Hold the next call of one client method on one sheet until `release()` is
 * called. `entered` resolves when the call has arrived (and is waiting).
 */
function holding(method, sheetName) {
  if (!failingOriginals) failingOriginals = {};
  if (!failingOriginals[method]) failingOriginals[method] = sheetsClient[method];
  const real = failingOriginals[method];
  let arrived;
  let release;
  const entered = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  let held = false;
  sheetsClient[method] = async (name, ...rest) => {
    if (!held && name === sheetName) { held = true; arrived(); await gate; }
    return real(name, ...rest);
  };
  return { entered, release };
}

let mid = 2000;
const kbOf = (c) => (((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || []).map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const cards = (bot, uid) => bot.calls.filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(uid))
  || (c.method === 'editMessageText' && String(c.args.opts.chat_id) === String(uid)));
const lastCard = (bot, uid) => { const c = cards(bot, uid).pop(); return { method: c.method, text: c.args.text, rows: kbOf(c), messageId: c.method === 'editMessageText' ? c.args.opts.message_id : null }; };
const tap = (bot, uid, data) => {
  const s = sessionStore.get(uid);
  return controller.handleCallbackQuery(bot, cb(data, uid, (s && s.flowMessageId) || 5));
};
const type = (bot, uid, text) => controller.handleMessage(bot, { message_id: (mid += 1), from: { id: uid, first_name: 'X' }, chat: { id: uid, type: 'private' }, text });
const sendFile = (bot, uid, buffer, name = 'count.xlsx', size) => {
  FILE = buffer;
  return controller.handleFileMessage(bot, { message_id: (mid += 1), from: { id: uid }, chat: { id: uid, type: 'private' }, document: { file_id: 'DOC', file_name: name, file_size: size == null ? buffer.length : size } });
};
const workbook = (rows) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Entries');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
};
const queueRows = () => sheets._store.get('ApprovalQueue').slice(1).map((r) => ({ requestId: r[0], user: r[1], aj: JSON.parse(r[2]), status: r[4], approver: r[7] || '' }));
/** Design … with marketers, and the Load (column I; '' = earlier stock). */
const stockCells = () => sheets._store.get('CatalogStock').slice(1).map((r) => [...r.slice(0, 7), r[8] || '']);
const ledgerCells = () => sheets._store.get('CatalogLedger').slice(1).map((r) => [r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[11], r[12], r[14], r[16] || '']);
/** The stock sheet as it was before any approval. */
const BEFORE = () => STOCK.map((r) => [...r.slice(0, 7), '']);
const catalogueLoad = require(path.join(SRC, 'utils/catalogueLoad'));
/** The load an approval made today names for a request. */
const loadOf = (requestId) => catalogueLoad.nameFor(requestId, new Date());
const plainOf = (c) => String(c.args.text).replace(/\\/g, '');

const LINES = '7001, Big, Store One, 3\n7001, Small, Store One, 1\n7002, Big, Office Two, 9\n7001, Big, Store One, 2, First Buyer, 15-Jul-2026\n7001, Large, Store One, 2';
const CHECK_CARD = '📥 *Catalogue entry* · 4 lines read, 1 not read\n\n'
  + 'This makes a new load, named on the day it is approved.\n\n'
  + '📥 *Came in*\n'
  + '1. 7001 · 📘 Big · Store One · +3 · with us now 1\n'
  + '2. 7001 · 📗 Small · Store One · +1 · with us now 0\n'
  + '3. 7002 · 📘 Big · Office Two · +9 · with us now 9\n\n'
  + '👤 *With customers*\n'
  + '4. 7001 · 📘 Big ×2 · First Buyer · since 15-Jul-26 · from Store One\n\n'
  + '⚠️ *Not read*\n'
  + 'Line 5: the size is Big or Small, not "Large"';
const TYPED_FOOT = '\n\n_More lines you send are added. ✏️ Send again starts over._';
const CHECK_ROWS = [['✅ Submit for approval|cen:submit'], ['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']];
const SUMMARY = '📥 Catalogue entry · new load · 4 lines\n'
  + '📥 Came in\n'
  + '1. 7001 · 📘 Big · Store One · +3 · was 1\n'
  + '2. 7001 · 📗 Small · Store One · +1 · was 0\n'
  + '3. 7002 · 📘 Big · Office Two · +9 · was 9\n'
  + '👤 With customers\n'
  + '4. 7001 · 📘 Big ×2 · First Buyer · since 15-Jul-26 · from Store One';

async function entered(uid = EMP, lines = LINES) {
  const bot = createFakeBot();
  await tap(bot, uid, 'act:catalog_entry');
  await type(bot, uid, lines);
  return bot;
}
async function submitted(uid = EMP, lines = LINES) {
  const bot = await entered(uid, lines);
  await tap(bot, uid, 'cen:submit');
  return { bot, row: queueRows().at(-1) };
}

/* ── the door ─────────────────────────────────────────────────────────── */

test('the tile: in CRM › Marketers beside the tracker, for a department that lists it and for admins; the door opens in the menu message', async () => {
  reset();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:__hub__:marketers', EMP, 5));
  assert.deepEqual(lastCard(bot, EMP).rows, [
    ['📊 Catalog Tracker|act:catalog_tracker', '📥 Catalogue Entry|act:catalog_entry'],
    ['⬅ CRM|act:__hub__:crm', '🏠 Menu|act:__back__'],
  ]);
  await controller.handleCallbackQuery(bot, cb('act:catalog_entry', EMP, 5));
  const door = lastCard(bot, EMP);
  assert.equal(door.method, 'editMessageText');
  assert.equal(door.messageId, 5, 'the tapped menu message becomes the door');
  assert.equal(door.text,
    '📥 *Catalogue entry*\n\n'
    + 'Send the catalogues that came in, one line each:\n'
    + '`design, size, place, quantity`\n\n'
    + 'A catalogue a customer already holds? Add the name and the day it was given.\n\n'
    + '`7001, Big, Office Two, 3`\n'
    + '`7001, Big, Office Two, 2, Customer name, 15-Jul-2026`\n\n'
    + 'Or send a sheet (.xlsx or .csv) with the columns Place, Design, Big, Small. 📄 gives you one.\n'
    + 'What comes in is added as a new load. Nothing is replaced.\n'
    + 'Places: Office Two · Store One');
  assert.deepEqual(door.rows, [['📄 Get the sheet template|cen:tpl'], ['❌ Cancel|cen:cancel']]);
  assert.equal(sessionStore.get(EMP).type, 'catalogue_entry_flow');
});

test('who may use it: an admin and a listed department yes; another department, a marketer, and a department that dropped the tile no', async () => {
  reset();
  for (const [uid, open] of [[A1, true], [EMP, true], ['4343', false], ['4444', false]]) {
    const bot = createFakeBot();
    await controller.handleCallbackQuery(bot, cb('act:catalog_entry', uid, 5));
    const card = lastCard(bot, uid);
    if (open) assert.match(card.text, /^📥 \*Catalogue entry\*\n\nSend the catalogues that came in/, uid);
    else {
      assert.equal(card.text, '📥 Catalogue Entry is not open to you. An admin can add it to your department.', uid);
      assert.equal(sessionStore.get(uid), null, `${uid}: no session`);
    }
    sessionStore.clear(uid);
  }
  // The tile is hidden by the menu; the door itself is what refuses. A person
  // whose department drops the tile while the door is open is shut out at the next step.
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  DEPTS.Catalogue = ['catalog_tracker'];
  await type(bot, EMP, '7001, Big, Store One, 3');
  assert.equal(lastCard(bot, EMP).text, '📥 Catalogue Entry is not open to you. An admin can add it to your department.');
  assert.equal(sessionStore.get(EMP), null);
  assert.equal(queueRows().length, 0);
});

/* ── typed lines ──────────────────────────────────────────────────────── */

test('typed lines: the card the owner approved, drawn UNDER what was typed; the door card above comes down', async () => {
  reset();
  const bot = await entered();
  const card = lastCard(bot, EMP);
  assert.equal(card.method, 'sendMessage', 'a new message, below the person\'s own');
  assert.equal(card.text, CHECK_CARD + TYPED_FOOT);
  assert.deepEqual(card.rows, CHECK_ROWS);
  assert.deepEqual(bot.callsTo('deleteMessage').map((c) => c.args.messageId), [5], 'the door card is taken down');
  assert.equal(sessionStore.get(EMP).flowMessageId, 1001, 'the new card is the one the next tap edits');
  assert.equal(queueRows().length, 0, 'nothing is raised by typing');
  assert.deepEqual(stockCells(), BEFORE(), 'nothing is saved by typing');
});

test('typed lines ADD UP across messages (Telegram cuts a long message), numbered in the order they were sent', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  await type(bot, EMP, '7001, Big, Store One, 3\n7001, Small, Store One, 1');
  await type(bot, EMP, '7002, Big, Office Two, 9');
  const card = lastCard(bot, EMP);
  assert.match(card.text, /^📥 \*Catalogue entry\* · 3 lines read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n1\. 7001 · 📘 Big · Store One · \+3 · with us now 1\n2\. 7001 · 📗 Small · Store One · \+1 · with us now 0\n3\. 7002 · 📘 Big · Office Two · \+9 · with us now 9\n\n_More lines/);
  // A line already in the entry is not read a second time.
  await type(bot, EMP, '7001, Big, Store One, 4');
  assert.match(lastCard(bot, EMP).text, /3 lines read, 1 not read[\s\S]*Line 4: the same design, size and place as line 1/);
});

test('two parts of one paste arriving together: ONE card, with the lines of both', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  const before = cards(bot, EMP).length;
  await Promise.all([type(bot, EMP, '7001, Big, Store One, 3'), type(bot, EMP, '7002, Big, Office Two, 5')]);
  const drawn = cards(bot, EMP).slice(before);
  assert.equal(drawn.length, 1, 'one card, not one per part');
  assert.match(drawn[0].args.text, /2 lines read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n1\. 7001 · 📘 Big · Store One · \+3 · with us now 1\n2\. 7002 · 📘 Big · Office Two · \+5 · with us now 9/);
});

test('✏️ Send again starts over; typed "cancel" and ❌ Cancel close the door with nothing sent', async () => {
  reset();
  const bot = await entered();
  await tap(bot, EMP, 'cen:again');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\*\n\nSend the catalogues that came in/);
  await type(bot, EMP, '7002, Big, Office Two, 4');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 1 line read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n1\. 7002 · 📘 Big · Office Two · \+4 · with us now 9/, 'the earlier lines are gone');
  await type(bot, EMP, 'Cancel');
  assert.equal(lastCard(bot, EMP).text, '❌ Catalogue entry cancelled. Nothing was sent.');
  assert.equal(sessionStore.get(EMP), null);

  const bot2 = await entered();
  await tap(bot2, EMP, 'cen:cancel');
  assert.equal(lastCard(bot2, EMP).text, '❌ Catalogue entry cancelled. Nothing was sent.');
  assert.deepEqual(lastCard(bot2, EMP).rows, [['🏠 Back to menu|act:__back__']]);
  assert.equal(queueRows().length, 0);
});

test('a customer who is not on the list, one who is no longer a customer, and a catalogue already on record are not read', async () => {
  const held = [['CLG-OLD', '7002', 'Big', 'Office Two', 1, 'supply', 'customer', 'Second Buyer', 'active', '2026-08-06T10:00:00.000Z', '', '4242', '777', 'R-OLD', '', '2026-08-06T10:00:00.000Z']];
  reset({ ledger: held });
  const bot = await entered(EMP, '7001, Big, Store One, 1, Nobody Known\n7001, Big, Store One, 1, Gone Buyer\n7002, Big, Office Two, 1, second buyer\n7003, Big, Store One, 2, First Buyer');
  const card = lastCard(bot, EMP);
  assert.match(card.text, /^📥 \*Catalogue entry\* · 1 line read, 3 not read/);
  assert.match(card.text, /Line 1: customer "Nobody Known" is not on the customer list\. Add them through ➕ Add Contact first/);
  assert.match(card.text, /Line 2: customer "Gone Buyer" is not on the customer list\./);
  assert.match(card.text, /Line 3: Second Buyer already holds 7002 Big on record \(1, since 06-Aug-26\)/);
  assert.match(card.text, /4\. 7003 · 📘 Big ×2 · First Buyer · day not given · from Store One/);
});

test('nothing could be read: no Submit button; too long for one approval card: no Submit button either', async () => {
  reset();
  const bot = await entered(EMP, 'how do I do this?');
  const card = lastCard(bot, EMP);
  assert.match(card.text, /0 lines read, 1 not read[\s\S]*Line 1: size, place, quantity are missing[\s\S]*_Nothing could be read\. Correct the lines and send them again\._/);
  assert.deepEqual(card.rows, [['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']]);

  // Many counts for one design are refused as repeats, so the long entry is customer lines… of one customer: also repeats.
  // A long entry needs many designs: add them to the stock sheet.
  const many = Array.from({ length: 120 }, (_, i) => inv(String(500 + i), `D${1000 + i}`, 'Store One'));
  sheets._store.set('Inventory', [INV_H, ...INVENTORY, ...many]);
  require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  try {
    const bot2 = createFakeBot();
    await tap(bot2, EMP, 'cen:again');
    await type(bot2, EMP, many.map((r) => `${r[3]}, Big, Store One, 12`).join('\n'));
    const long = lastCard(bot2, EMP);
    assert.match(long.text, /^📥 \*Catalogue entry\* · 120 lines read\n\n⚠️ This is too long for one approval card: an admin must be able to read every line\.\nSend it in parts of about \d+ lines\./);
    assert.deepEqual(long.rows, [['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']]);
    await tap(bot2, EMP, 'cen:submit');
    assert.equal(queueRows().length, 0, 'a tap on a Submit button it never had raises nothing');

    // REVIEW — a card that CAN be sent is never spoiled by what is sent after
    // it: lines that would make the entry too long are not added, and the
    // card with its ✅ Submit stays.
    const bot3 = createFakeBot();
    await tap(bot3, EMP, 'cen:again');
    await type(bot3, EMP, many.slice(0, 60).map((r) => `${r[3]}, Big, Store One, 12`).join('\n'));
    assert.deepEqual(lastCard(bot3, EMP).rows, CHECK_ROWS);
    await type(bot3, EMP, many.slice(60).map((r) => `${r[3]}, Big, Store One, 12`).join('\n'));
    const kept = lastCard(bot3, EMP);
    assert.match(kept.text, /^⚠️ With those lines the entry would be too long for one approval card, so they were not added\.\nSubmit what is on the card, then send the rest as a new entry\.\n\n📥 \*Catalogue entry\* · 60 lines read\n/);
    assert.deepEqual(kept.rows, CHECK_ROWS);
    await tap(bot3, EMP, 'cen:submit');
    assert.equal(queueRows().at(-1).aj.inbound.length, 60, 'the 60 lines on the card are what is sent');
  } finally {
    sheets._store.set('Inventory', [INV_H, ...INVENTORY]);
    require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  }
});

test('the catalogue records cannot be read: nothing is shown as "recorded 0"; what was sent is kept; 🔄 Try again reads it', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  failing('readRange', 'CatalogLedger');
  catalogLedgerRepo.invalidateCache();
  await type(bot, EMP, LINES);
  const card = lastCard(bot, EMP);
  assert.equal(card.text, '📥 *Catalogue entry*\n\n⚠️ The catalogue records could not be read just now, so nothing is shown.\nWhat you sent is kept. Tap 🔄 Try again in a minute.');
  assert.deepEqual(card.rows, [['🔄 Try again|cen:retry'], ['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']]);
  await tap(bot, EMP, 'cen:submit');
  assert.equal(queueRows().length, 0, 'nothing can be sent from a card that shows nothing');
  mended();
  catalogLedgerRepo.invalidateCache();
  await tap(bot, EMP, 'cen:retry');
  assert.equal(lastCard(bot, EMP).text, CHECK_CARD + TYPED_FOOT);
});

/* ── a sheet ──────────────────────────────────────────────────────────── */

test('a sheet (.xlsx): read by its column names, each row under its own row number; it replaces what was typed', async () => {
  reset();
  const bot = await entered(EMP, '7002, Big, Office Two, 4');
  await sendFile(bot, EMP, workbook([
    ['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'],
    [7001, 'Big', 'Store One', 3, '', ''],
    [],
    [7001, 'Big', 'Store One', 2, 'First Buyer', new Date(Date.UTC(2026, 6, 15))],
    [7003, 'Huge', 'Store One', 1, '', ''],
  ]), 'stock count.xlsx');
  const card = lastCard(bot, EMP);
  assert.equal(card.method, 'sendMessage');
  assert.equal(card.text,
    '📥 *Catalogue entry* · 2 rows read, 1 not read\n\n'
    + 'This makes a new load, named on the day it is approved.\n\n'
    + '📥 *Came in*\n2. 7001 · 📘 Big · Store One · +3 · with us now 1\n\n'
    + '👤 *With customers*\n4. 7001 · 📘 Big ×2 · First Buyer · since 15-Jul-26 · from Store One\n\n'
    + '⚠️ *Not read*\nRow 5: the size is Big or Small, not "Huge"\n\n'
    + '⚠️ 1 row of the sheet was not read, so nothing can be sent. Correct the sheet and send it again.\n\n'
    + '📎 stock count.xlsx\n_Send the corrected sheet to replace it._');
  // CAT-L1 L7 — a sheet with a row that is not read is not sent: no ✅ Submit.
  assert.deepEqual(card.rows, [['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']]);
  await tap(bot, EMP, 'cen:submit');
  assert.equal(queueRows().length, 0, 'a tap on a Submit button the card does not carry raises nothing');

  // Typed lines are not mixed into a sheet's entry.
  await type(bot, EMP, '7002, Big, Office Two, 4');
  const mixed = lastCard(bot, EMP);
  assert.match(mixed.text, /^📎 This entry came from the sheet stock count\.xlsx, so typed lines are not added to it\.\nCorrect the sheet and send it again, or tap ✏️ Send again to type the lines instead\.\n\n📥 \*Catalogue entry\* · 2 rows read, 1 not read/);

  // The corrected sheet replaces the first one.
  await sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'fixed.xlsx');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 1 row read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n2\. 7003 · 📘 Big · Store One · \+1 · with us now 0\n\n📎 fixed\.xlsx\n_Send the corrected sheet to replace it\._$/);

  await tap(bot, EMP, 'cen:submit');
  const row = queueRows().at(-1);
  assert.deepEqual([row.aj.source, row.aj.fileName, row.aj.inbound.length], ['sheet', 'fixed.xlsx', 1]);
});

test('a .csv keeps every cell as the text it is: a design written 0746 is still 0746', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  await sendFile(bot, EMP, Buffer.from(String.fromCharCode(0xfeff) + 'Design,Size,Place,Quantity,Customer,Given on\r\n0746,Big,Store One,2,,\r\n7001,Small,"Store One",1,First Buyer,15/07/2026\r\n', 'utf8'), 'count.csv');
  assert.equal(lastCard(bot, EMP).text,
    '📥 *Catalogue entry* · 2 rows read\n\n'
    + 'This makes a new load, named on the day it is approved.\n\n'
    + '📥 *Came in*\n2. 0746 · 📘 Big · Store One · +2 · with us now 0\n\n'
    + '👤 *With customers*\n3. 7001 · 📗 Small ×1 · First Buyer · since 15-Jul-26 · from Store One\n\n'
    + '📎 count.csv\n_Send the corrected sheet to replace it._');
});

test('what is not a sheet is answered, never guessed at: a photo, another file type, a file too large, bytes that are no workbook', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  await controller.handleFileMessage(bot, { message_id: (mid += 1), from: { id: EMP }, chat: { id: EMP, type: 'private' }, photo: [{ file_id: 'P1' }] });
  assert.match(lastCard(bot, EMP).text, /^🖼 A photo cannot be read\. Send the sheet as a file \(\.xlsx or \.csv\), or type the lines\.\n\n📥 \*Catalogue entry\*\n\nSend the catalogues that came in/);
  await sendFile(bot, EMP, Buffer.from('x'), 'count.pdf');
  assert.match(lastCard(bot, EMP).text, /^📎 count\.pdf was not read: only \.xlsx and \.csv sheets are\.\n\n/);
  await sendFile(bot, EMP, Buffer.from('x'), 'old.xls');
  assert.match(lastCard(bot, EMP).text, /^📎 old\.xls was not read: only \.xlsx and \.csv sheets are\. Save it as \.xlsx and send it again\.\n\n/);
  await sendFile(bot, EMP, Buffer.from('x'), 'big.xlsx', 3 * 1024 * 1024);
  assert.match(lastCard(bot, EMP).text, /^📎 big\.xlsx was not read: it is larger than 1 MB\./);
  await sendFile(bot, EMP, Buffer.from('this is not a workbook'), 'fake.xlsx');
  assert.match(lastCard(bot, EMP).text, /^📎 fake\.xlsx was not read\. This file is not an Excel workbook\. Save it as \.xlsx or \.csv and send it again\.\n\n/);
  assert.equal(sessionStore.get(EMP).step, 'door', 'the door is still open, with nothing in it');
  assert.equal(queueRows().length, 0);
});

test('📄 Get the sheet template: a ready .xlsx whose first sheet holds the column names and nothing else', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  const before = cards(bot, EMP).length;
  await tap(bot, EMP, 'cen:tpl');
  const doc = bot.callsTo('sendDocument').at(-1).args;
  assert.equal(String(doc.chatId), EMP);
  assert.deepEqual(doc.fileOptions, { filename: 'catalogue-entry.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  assert.match(doc.opts.caption, /^📄 Catalogue entry sheet\. In the sheet "Entries" write one row per place and design: how many Big and Small came in\./);
  const wb = XLSX.read(doc.doc, { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Entries', 'How to fill']);
  assert.deepEqual(XLSX.utils.sheet_to_json(wb.Sheets.Entries, { header: 1 }), [['Place', 'Design', 'Big', 'Small']]);
  assert.match(JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets['How to fill'], { header: 1 })), /one of: Office Two, Store One/);
  assert.equal(cards(bot, EMP).length, before, 'the door card stays as it is');
  // The template sent straight back is an empty entry, not an error.
  await sendFile(bot, EMP, doc.doc, 'catalogue-entry.xlsx');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 0 rows read\n\n_Nothing was found in what you sent\._/);
});

/* ── submit ───────────────────────────────────────────────────────────── */

test('✅ Submit: ONE request, every other admin gets the card with every line, the person gets a receipt, nothing is saved yet', async () => {
  reset();
  const { bot, row } = await submitted();
  assert.equal(queueRows().length, 1);
  assert.deepEqual([row.user, row.status, row.aj.action, row.aj.source, row.aj.requestedBy], [EMP, 'pending', 'catalog_entry', 'typed', EMP]);
  assert.deepEqual(row.aj.inbound.map((c) => [c.line, c.design, c.size, c.place, c.qty, c.withUs]), [[1, '7001', 'Big', 'Store One', 3, 1], [2, '7001', 'Small', 'Store One', 1, 0], [3, '7002', 'Big', 'Office Two', 9, 9]]);
  assert.deepEqual(row.aj.holdings, [{ line: 4, design: '7001', size: 'Big', place: 'Store One', qty: 2, customer: 'First Buyer', since: '2026-07-15' }]);
  const ref = approvalCards.shortRequestRef(row.requestId);
  for (const admin of [A1, A2]) {
    const msg = cards(bot, admin).at(-1);
    assert.equal(plainOf(msg), `🔔 *Approval required* · ${ref}\nFrom: Abdul\n\n${SUMMARY}`, admin);
    assert.deepEqual(kbOf(msg), [[`✅ Approve|approve:${row.requestId}`, `❌ Reject|reject:${row.requestId}`]]);
  }
  const receipt = lastCard(bot, EMP);
  assert.equal(receipt.method, 'editMessageText', 'the check card becomes the receipt');
  assert.equal(receipt.text, `📥 *Catalogue entry* · sent for approval\n${ref} · 4 lines (3 came in · 1 with customers)\n\nOne admin approves it. Nothing is saved before that.`);
  assert.deepEqual(receipt.rows, [[`🔔 Remind approvers|apg:nudge:${row.requestId}`, `📋 Status|apg:st:${row.requestId}`], ['🏠 Back to menu|act:__back__']]);
  assert.equal(sessionStore.get(EMP), null);
  assert.deepEqual(stockCells(), BEFORE());
  assert.equal(ledgerCells().length, 0);
});

test('two taps of one Submit are one request; the same lines sent again by anyone are refused while the first waits', async () => {
  reset();
  const bot = await entered();
  await Promise.all([tap(bot, EMP, 'cen:submit'), tap(bot, EMP, 'cen:submit')]);
  assert.equal(queueRows().length, 1);
  const first = queueRows()[0];

  // Another person sends the same lines, in another order.
  const other = await entered('4545', '7001, Big, Store One, 2, First Buyer, 15-Jul-2026\n7002, Big, Office Two, 9\n7001, Small, Store One, 1\n7001, Big, Store One, 3');
  await tap(other, '4545', 'cen:submit');
  assert.equal(queueRows().length, 1, 'no second request');
  const card = lastCard(other, '4545');
  assert.match(card.text, new RegExp(`^⚠️ The same entry is already waiting for approval \\(${approvalCards.shortRequestRef(first.requestId)}, sent by Abdul\\)\\. Nothing was sent\\.\\n\\n📥 \\*Catalogue entry\\* · 4 lines read`));
  assert.ok(sessionStore.get('4545'), 'the door stays open: the lines are not lost');
});

/* ── the approval ─────────────────────────────────────────────────────── */

/** CAT-L1 — the earlier stock untouched, and ONE new load: a row per design + size + place of the entry. */
const SAVED_STOCK = (requestId) => [
  ...BEFORE(),
  [7001, 'Big', 'Store One', 5, 3, 2, 0, loadOf(requestId)],
  [7001, 'Small', 'Store One', 1, 1, 0, 0, loadOf(requestId)],
  [7002, 'Big', 'Office Two', 9, 9, 0, 0, loadOf(requestId)],
];
const NOTE = (requestId) => `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(loadOf(requestId), { withRef: true })}\n3 lines came in · 1 customer line added`;

test('CAT-L1 one admin approves: the entry is ONE new load beside the earlier stock, the customer is on the ledger in it, both people are told the load', async () => {
  reset();
  const { bot, row } = await submitted();
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  const note = NOTE(row.requestId);
  assert.deepEqual(stockCells(), SAVED_STOCK(row.requestId), 'what came in ADDS: the earlier rows keep their numbers');
  assert.deepEqual(ledgerCells(), [[7001, 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active', '2026-07-15T12:00:00.000Z', EMP, A1, 'catalogue entry', loadOf(row.requestId)]]);
  assert.equal(sheets._store.get('CatalogLedger')[1][13], row.requestId, 'the ledger row names its request');
  const decided = queueRows()[0];
  assert.deepEqual([decided.status, decided.approver], ['approved', 'Admin One']);
  assert.ok(decided.aj.apply.doneAt);
  const adminReply = cards(bot, A1).at(-1).args.text;
  assert.ok(adminReply.endsWith(`\n${note}`), adminReply);
  const told = cards(bot, EMP).at(-1).args.text;
  assert.match(told, /✅ Approved · 1 of 1/);
  assert.ok(told.includes(note), told);

  // The catalogue screens show the customer, and the tracker can take the catalogue back.
  const view = createFakeBot();
  await controller.handleCallbackQuery(view, cb('act:catalog_tracker', A1, 5));
  await controller.handleCallbackQuery(view, cb('ctr:dv:c:0:7001', A1, 5));
  assert.match(lastCard(view, A1).text, /15-Jul-26 — First Buyer \(2\)\n📘 Big ×2/);
});

test('the person who entered it cannot approve it; a second admin can; an admin\'s own entry goes to the other admin only', async () => {
  reset();
  const bot = await entered(A1, '7002, Big, Office Two, 4');
  await tap(bot, A1, 'cen:submit');
  const row = queueRows()[0];
  assert.match(lastCard(bot, A1).text, /Another admin approves it\. Nothing is saved before that\.$/);
  assert.equal(cards(bot, A1).filter((c) => /Approval required/.test(c.args.text)).length, 0, 'no approval card of their own entry');
  assert.equal(cards(bot, A2).filter((c) => /Approval required/.test(c.args.text)).length, 1);

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  assert.match(bot.callsTo('answerCallbackQuery').at(-1).args.opts.text, /You cannot approve your own request/);
  assert.equal(queueRows()[0].status, 'pending');
  assert.deepEqual(stockCells(), BEFORE());

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A2, 3002));
  assert.equal(queueRows()[0].status, 'approved');
  assert.deepEqual(stockCells().slice(2), [[7002, 'Big', 'Office Two', 4, 4, 0, 0, loadOf(row.requestId)]]);
});

test('an approval is ONE write: when it fails NOTHING is saved, the request waits, and the next ✅ Approve saves all of it once', async () => {
  reset();
  const { bot, row } = await submitted();
  failing('atomicWrite', null);
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  mended();
  const failed = cards(bot, A1).at(-1).args.text;
  assert.match(failed, /Nothing is saved as far as the sheets show right now \(The service is currently unavailable\.\)\. Wait a minute, then tap ✅ Approve again from 🛂 Approvals/);
  assert.equal(queueRows()[0].status, 'pending');
  assert.equal(queueRows()[0].aj.apply, undefined, 'the request carries no mark of an approval');
  assert.equal(ledgerCells().length, 0, 'no customer line was written');
  assert.deepEqual(stockCells(), BEFORE(), 'no number moved and no row was added');

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A2, 3003));
  assert.equal(queueRows()[0].status, 'approved');
  assert.deepEqual(stockCells(), SAVED_STOCK(row.requestId));
  assert.equal(ledgerCells().length, 1);
});

test('an approval whose write failed left nothing behind, so the request can be rejected', async () => {
  reset();
  const { bot, row } = await submitted();
  failing('atomicWrite', null);
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  mended();
  await controller.handleCallbackQuery(bot, cb(`reject:${row.requestId}`, A2, 3002));
  await controller.handleMessage(bot, { message_id: (mid += 1), text: 'not needed', from: { id: Number(A2) }, chat: { id: Number(A2), type: 'private' } });
  assert.equal(queueRows()[0].status, 'rejected');
  assert.deepEqual(stockCells(), BEFORE());
  assert.equal(ledgerCells().length, 0);
});

test('saved, and only the request itself stayed open: it cannot be rejected, and ✅ Approve closes it without writing anything again', async () => {
  reset();
  const { bot, row } = await submitted();
  // Everything is written; marking the request approved is what fails.
  failing('batchUpdateRanges', 'ApprovalQueue');
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  mended();
  assert.equal(queueRows()[0].status, 'pending');
  assert.ok(queueRows()[0].aj.apply.doneAt, 'the request itself says the entry is saved');
  assert.deepEqual(stockCells(), SAVED_STOCK(row.requestId));
  assert.equal(ledgerCells().length, 1);

  await controller.handleCallbackQuery(bot, cb(`reject:${row.requestId}`, A2, 3002));
  await controller.handleMessage(bot, { message_id: (mid += 1), text: 'not needed', from: { id: Number(A2) }, chat: { id: Number(A2), type: 'private' } });
  assert.equal(queueRows()[0].status, 'pending', 'not rejected');
  assert.ok(cards(bot, A2).some((c) => /Rejection failed: this entry is already saved: an approval wrote it, and only the request stayed open\. Tap ✅ Approve to close it\./.test(c.args.text)));

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A2, 3003));
  assert.equal(queueRows()[0].status, 'approved');
  assert.deepEqual(stockCells(), SAVED_STOCK(row.requestId), 'no number was written a second time');
  assert.equal(ledgerCells().length, 1, 'the customer line was not written a second time');
  assert.ok(cards(bot, A2).at(-1).args.text.includes('📥 Catalogue entry saved.'));
});

test('CAT-L1: earlier stock that moved between the entry and the approval does not matter: the load ADDS, and nothing earlier is overwritten', async () => {
  reset();
  const { bot, row } = await submitted(EMP, '7001, Big, Store One, 3\n7002, Big, Office Two, 5');
  // Meanwhile a supply took the one copy that was with us.
  sheets._store.get('CatalogStock')[1][4] = 0;
  sheets._store.get('CatalogStock')[1][5] = 3;
  catalogStockRepo.invalidateCache();
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  const note = `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(loadOf(row.requestId), { withRef: true })}\n2 lines came in`;
  assert.ok(cards(bot, A1).at(-1).args.text.endsWith(note));
  assert.ok(cards(bot, EMP).at(-1).args.text.includes(note));
  assert.deepEqual(stockCells(), [
    ['7001', 'Big', 'Store One', 3, 0, 3, 0, ''],
    ['7002', 'Big', 'Office Two', 9, 9, 0, 0, ''],
    [7001, 'Big', 'Store One', 3, 3, 0, 0, loadOf(row.requestId)],
    [7002, 'Big', 'Office Two', 5, 5, 0, 0, loadOf(row.requestId)],
  ]);
});

test('rejected: nothing is saved, and the person is told', async () => {
  reset();
  const { bot, row } = await submitted();
  await controller.handleCallbackQuery(bot, cb(`reject:${row.requestId}`, A2, 3002));
  await controller.handleMessage(bot, { message_id: (mid += 1), text: 'counted wrongly', from: { id: Number(A2) }, chat: { id: Number(A2), type: 'private' } });
  assert.equal(queueRows()[0].status, 'rejected');
  assert.deepEqual(stockCells(), BEFORE());
  assert.equal(ledgerCells().length, 0);
  assert.ok(cards(bot, EMP).some((c) => /❌ Rejected by Admin Two/.test(c.args.text)));
});

test('🛂 Approvals: the entry sits with the catalogue requests and its card lists every line; the record of a decided one names its load', async () => {
  reset();
  const { bot, row } = await submitted(EMP, '7001, Big, Store One, 3\n7002, Big, Office Two, 5');
  const inbox = require(path.join(SRC, 'flows/approvalsInboxFlow'));
  assert.equal(inbox._internals.categoryOf({ actionJSON: { action: 'catalog_entry' } }), 'samples');
  const card = await approvalCards.buildCardFromActionJSON(row.aj, { requester: 'Abdul' });
  assert.equal(card, '📥 Catalogue entry · new load · 2 lines\n📥 Came in\n1. 7001 · 📘 Big · Store One · +3 · was 1\n2. 7002 · 📘 Big · Office Two · +5 · was 9');
  assert.equal(approvalCards.actionLabel('catalog_entry'), '📥 catalogue entry');
  assert.equal(require(path.join(SRC, 'services/approvalRegistry')).describe(row.aj), '📥 Catalogue entry · 2 lines (2 came in)');
  // Typed: no file to open.
  assert.equal(inbox._internals.docPeek(row.aj), null);

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  const decided = await approvalCards.buildCardFromActionJSON(queueRows()[0].aj, { decided: true });
  assert.match(decided, new RegExp(`^📥 Catalogue entry · new load · 2 lines\\nLoad ${catalogueLoad.label(loadOf(row.requestId), { withRef: true })}\\n📥 Came in\\n`));
});

/* ── the review of 04-Dec-2026: the door ──────────────────────────────── */

const stripped = (bot, messageId) => bot.callsTo('editMessageReplyMarkup')
  .some((c) => Number(c.args.opts.message_id) === Number(messageId) && c.args.replyMarkup.inline_keyboard.length === 0);
const toast = (bot) => { const o = bot.callsTo('answerCallbackQuery').at(-1).args.opts; return (o && o.text) || ''; };

test('REVIEW: only the card at the bottom is the entry: an older card sends nothing, cancels nothing, and loses its buttons', async () => {
  reset();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:catalog_entry', EMP, 50));
  await type(bot, EMP, '7001, Big, Store One, 3\n7002, Big, Office Two, 5');
  const cardA = sessionStore.get(EMP).flowMessageId;
  // The tile is opened again from another menu message, and one line is typed.
  await controller.handleCallbackQuery(bot, cb('act:catalog_entry', EMP, 60));
  await type(bot, EMP, '7001, Small, Store One, 8');
  const cardB = sessionStore.get(EMP).flowMessageId;
  assert.notEqual(cardA, cardB);

  await controller.handleCallbackQuery(bot, cb('cen:submit', EMP, cardA));
  assert.equal(queueRows().length, 0, 'the older card sends nothing');
  assert.ok(stripped(bot, cardA), 'and its buttons are taken off');
  await controller.handleCallbackQuery(bot, cb('cen:cancel', EMP, cardA));
  assert.ok(sessionStore.get(EMP), 'nor does it cancel the entry below');

  await controller.handleCallbackQuery(bot, cb('cen:submit', EMP, cardB));
  assert.deepEqual(queueRows()[0].aj.inbound.map((c) => [c.design, c.size, c.qty]), [['7001', 'Small', 8]]);

  // REVIEW 3 — a second tap on the card that became the receipt is told the entry was sent, and the receipt keeps its buttons.
  await controller.handleCallbackQuery(bot, cb('cen:submit', EMP, cardB));
  assert.equal(toast(bot), `Already sent for approval (${approvalCards.shortRequestRef(queueRows()[0].requestId)}).`);
  assert.equal(stripped(bot, cardB), false);
  assert.equal(queueRows().length, 1);

  // A card of a door that is closed (it ran out, another screen took its place) says so, and loses its buttons too.
  await controller.handleCallbackQuery(bot, cb('act:catalog_entry', EMP, 70));
  await type(bot, EMP, '7002, Big, Office Two, 4');
  const cardC = sessionStore.get(EMP).flowMessageId;
  sessionStore.clear(EMP);
  await controller.handleCallbackQuery(bot, cb('cen:submit', EMP, cardC));
  assert.equal(toast(bot), 'That catalogue entry is closed. Open 📥 Catalogue Entry again.');
  assert.ok(stripped(bot, cardC));
  assert.equal(queueRows().length, 1);
});

test('REVIEW: what the person writes in a GROUP while the door is open is not the entry, and no card goes to the group', async () => {
  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 2, First Buyer');
  const GROUP = -100555;
  const before = sessionStore.get(EMP).flowMessageId;
  await controller.handleMessage(bot, { message_id: (mid += 1), from: { id: EMP, first_name: 'X' }, chat: { id: GROUP, type: 'group' }, text: 'ok thanks everyone' });
  FILE = workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]);
  await controller.handleFileMessage(bot, { message_id: (mid += 1), from: { id: EMP }, chat: { id: GROUP, type: 'group' }, document: { file_id: 'DOC', file_name: 'count.xlsx', file_size: FILE.length } });
  const inGroup = bot.calls.filter((c) => String(c.args.chatId) === String(GROUP) || String((c.args.opts || {}).chat_id) === String(GROUP));
  assert.equal(inGroup.filter((c) => /Catalogue entry/.test(String(c.args.text || ''))).length, 0, 'no card in the group');
  assert.equal(bot.callsTo('deleteMessage').filter((c) => String(c.args.chatId) === String(GROUP)).length, 0, 'nothing of the group is deleted');
  const s = sessionStore.get(EMP);
  assert.equal(s.flowMessageId, before, 'the card in the private chat is still the entry');
  assert.equal(s.chunks.length, 1);
  assert.equal(s.file, null);

  // The door does not open in a group at all.
  reset();
  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, { id: 'cb', data: 'act:catalog_entry', from: { id: EMP }, message: { chat: { id: GROUP, type: 'group' }, message_id: 9 } });
  const s2 = sessionStore.get(EMP);
  assert.ok(!s2 || s2.type !== 'catalogue_entry_flow');
});

test('REVIEW: one line per message, as the door invites: every message is taken (the 13th was refused)', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  const lines = [];
  for (const d of ['7001', '7002', '7003', '0746']) for (const size of ['Big', 'Small']) for (const place of ['Store One', 'Office Two']) lines.push(`${d}, ${size}, ${place}, 1`);
  for (const line of lines) await type(bot, EMP, line);
  assert.equal(lines.length, 16);
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 16 lines read\n/);
  assert.deepEqual(lastCard(bot, EMP).rows, CHECK_ROWS);
});

test('REVIEW: a sheet sent just before ✅ Submit is tapped: the tap waits its turn, then finds its card is an older one; the sheet is what is sent', async () => {
  reset();
  const bot = await entered(EMP, '7002, Big, Office Two, 4');
  const typedCard = sessionStore.get(EMP).flowMessageId;
  const realDownload = telegramFiles.downloadTelegramFile;
  let arrived;
  let release;
  const inDownload = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  telegramFiles.downloadTelegramFile = async (...a) => { arrived(); await gate; return realDownload(...a); };
  try {
    const sending = sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'late.xlsx');
    await inDownload;
    // The tap on the typed card comes while the sheet is being fetched.
    const tapping = controller.handleCallbackQuery(bot, cb('cen:submit', EMP, typedCard));
    await new Promise((r) => setImmediate(r));
    assert.equal(queueRows().length, 0, 'nothing is sent while the sheet is on its way');
    release();
    await sending;
    await tapping;
  } finally { telegramFiles.downloadTelegramFile = realDownload; }
  assert.equal(queueRows().length, 0, 'the typed line the sheet replaces is not sent');
  assert.equal(toast(bot), 'That card is an older one. Use the card at the bottom.');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 1 row read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n2\. 7003 · 📘 Big · Store One · \+1 · with us now 0\n\n📎 late\.xlsx\n/);
  await tap(bot, EMP, 'cen:submit');
  assert.deepEqual(queueRows()[0].aj.inbound.map((c) => c.design), ['7003']);
});

test('REVIEW: while an entry is being sent, typed "cancel" does not claim that nothing was sent, and another flow opened meanwhile is not wiped', async () => {
  reset();
  const bot = await entered();
  const hold = holding('appendRows', 'ApprovalQueue');
  const sending = tap(bot, EMP, 'cen:submit');
  await hold.entered;
  await type(bot, EMP, 'cancel');
  assert.equal(lastCard(bot, EMP).text, '⏳ This entry is being sent. Nothing was added.');
  assert.ok(!bot.allText().includes('Catalogue entry cancelled'));
  // The person opens something else before the request is on the sheet.
  sessionStore.set(EMP, { type: 'another_flow', step: 'x' });
  hold.release();
  await sending;
  mended();
  assert.equal(queueRows().length, 1, 'the request was raised');
  assert.equal(sessionStore.get(EMP).type, 'another_flow', 'the other flow is still there');
  assert.ok(cards(bot, EMP).some((c) => /^📥 \*Catalogue entry\* · sent for approval\n/.test(c.args.text)), 'and the receipt was shown');
});

const UNKNOWN_CARD = '📥 *Catalogue entry*\n\n⚠️ It could not be checked just now whether Catalogue Entry is open to you.\nWhat you sent is kept. Tap 🔄 Try again in a minute.';
const KEPT_ROWS = [['🔄 Try again|cen:retry'], ['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']];
/** The Departments sheet does not answer while `fn` runs. */
async function departmentsDown(fn) {
  const real = departmentsRepo.findByName;
  departmentsRepo.findByName = async () => { throw new Error('The service is currently unavailable.'); };
  try { return await fn(); } finally { departmentsRepo.findByName = real; }
}

test('REVIEW: a check that cannot be made is not a "no": the entry is kept on a card with 🔄 Try again, never a dead end', async () => {
  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 3');
  await departmentsDown(() => type(bot, EMP, '7002, Big, Office Two, 5'));
  const card = lastCard(bot, EMP);
  assert.equal(card.text, UNKNOWN_CARD);
  assert.deepEqual(card.rows, KEPT_ROWS, 'a way on, and no ✅ Submit on a card that shows nothing');
  assert.equal(sessionStore.get(EMP).chunks.length, 2, 'both messages are kept');
  // The sheet answers again: 🔄 Try again shows both lines.
  await tap(bot, EMP, 'cen:retry');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 2 lines read\n/);
  assert.deepEqual(lastCard(bot, EMP).rows, CHECK_ROWS);

  // A tap while the check cannot be made changes nothing and says why.
  await departmentsDown(() => tap(bot, EMP, 'cen:submit'));
  assert.equal(queueRows().length, 0);
  assert.equal(toast(bot), 'It could not be checked just now whether Catalogue Entry is open to you. Nothing was lost: tap again in a minute.');
  assert.match(lastCard(bot, EMP).text, /2 lines read/, 'the card is as it was');
  // A sheet sent then is said to be not read (it is not "kept"); what was there before is.
  await departmentsDown(() => sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'x.xlsx'));
  assert.equal(lastCard(bot, EMP).text, '📥 *Catalogue entry*\n\n⚠️ It could not be checked just now whether Catalogue Entry is open to you.\nWhat you just sent was not read: send it again in a minute. What was here before is kept.');
  assert.equal(sessionStore.get(EMP).file, null);
  assert.equal(sessionStore.get(EMP).chunks.length, 2);
  // Leaving needs no permission: ❌ Cancel works even then.
  await departmentsDown(() => tap(bot, EMP, 'cen:cancel'));
  assert.equal(lastCard(bot, EMP).text, '❌ Catalogue entry cancelled. Nothing was sent.');
  assert.equal(sessionStore.get(EMP), null);
});

test('REVIEW: once the request is raised the person is never told that nothing was saved, even when the receipt cannot be drawn', async () => {
  reset();
  const bot = await entered();
  const realEdit = bot.editMessageText;
  const realSend = bot.sendMessage;
  const isReceipt = (text) => /sent for approval/.test(String(text));
  bot.editMessageText = async (text, opts) => { if (isReceipt(text)) throw new Error('message to edit not found'); return realEdit.call(bot, text, opts); };
  bot.sendMessage = async (chatId, text, opts) => {
    if (isReceipt(text) && opts && opts.parse_mode) throw new Error("can't parse entities");
    return realSend.call(bot, chatId, text, opts);
  };
  await tap(bot, EMP, 'cen:submit');
  assert.equal(queueRows().length, 1);
  const last = cards(bot, EMP).at(-1);
  assert.match(last.args.text, /^📥 Catalogue entry · sent for approval\nR-[0-9A-F]{4} · 4 lines \(3 came in · 1 with customers\)\n\nOne admin approves it\. Nothing is saved before that\.$/);
  assert.equal(last.args.opts.parse_mode, undefined, 'as plain text');
  assert.ok(!cards(bot, EMP).some((c) => /could not be sent|Something went wrong/.test(c.args.text)));
  assert.equal(sessionStore.get(EMP), null);
});

test('REVIEW: a long card with a notice above it and a line below it is still ONE message Telegram takes', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  // A name longer than the card shows: it is still read as the .xlsx it is.
  const name = `${'a very long file name '.repeat(5).trim()}.xlsx`;
  assert.ok(name.length > 100);
  const rows = [['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'], [7001, 'Big', 'Store One', 3, '', '']];
  for (let i = 0; i < 140; i += 1) rows.push([`NOT-A-DESIGN-WITH-A-LONG-CODE-${i}`, 'Big', 'Store One', 1, '', '']);
  await sendFile(bot, EMP, workbook(rows), name);
  await type(bot, EMP, '7002, Big, Office Two, 4');
  const card = cards(bot, EMP).at(-1);
  assert.match(card.args.text, /^📎 This entry came from the sheet a very long file name a very long file name a very long file…long file name\.xlsx, so typed lines are not added to it\./);
  assert.match(card.args.text, /📥 \*Catalogue entry\* · 1 row read, 140 not read/);
  assert.match(card.args.text, /⚠️ 140 rows of the sheet were not read, so nothing can be sent\. Correct the sheet and send it again\./);
  assert.ok(flow._internals.plainOf(card.args.text).length <= 4096, `one message: ${flow._internals.plainOf(card.args.text).length}`);
  // CAT-L1 L7 — a sheet with rows that were not read has no ✅ Submit.
  assert.deepEqual(kbOf(card), [['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']]);
});

test('REVIEW: the record of a decided entry that Telegram refuses is never shown as a waiting card with ✅ Approve', async () => {
  reset();
  const { bot, row } = await submitted(EMP, '7001, Big, Store One, 3');
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  assert.equal(queueRows()[0].status, 'approved');
  const inbox = require(path.join(SRC, 'flows/approvalsInboxFlow'));
  const realBuild = approvalCards.buildCardFromActionJSON;
  const view = createFakeBot();
  const tooLong = (text) => String(text).length > 4096;
  const realEdit = view.editMessageText;
  const realSend = view.sendMessage;
  view.editMessageText = async (text, opts) => { if (tooLong(text)) throw new Error('message is too long'); return realEdit.call(view, text, opts); };
  view.sendMessage = async (chatId, text, opts) => { if (tooLong(text)) throw new Error('message is too long'); return realSend.call(view, chatId, text, opts); };
  approvalCards.buildCardFromActionJSON = async (aj, opts) => (opts && opts.decided ? 'x'.repeat(5000) : realBuild(aj, opts));
  try {
    await inbox.start(view, A2, A2, null);
    await controller.handleCallbackQuery(view, cb('abx:cat:decided', A2, sessionStore.get(A2).flowMessageId));
    await controller.handleCallbackQuery(view, cb('abx:i:0', A2, sessionStore.get(A2).flowMessageId));
  } finally { approvalCards.buildCardFromActionJSON = realBuild; }
  const shown = cards(view, A2).at(-1);
  assert.match(shown.args.text, /^✅ _Already approved — no action needed\._\n_Its full record could not be shown here\._$/);
  assert.ok(!kbOf(shown).flat().some((b) => /abx:ok|abx:no/.test(b)), 'no Approve / Reject on a decided request');
  sessionStore.clear(A2);
});

/* ── the second review of 04-Dec-2026: the door ───────────────────────── */

/** Many designs, so a long entry can be typed without repeating a line. */
async function withManyDesigns(n, fn) {
  const many = Array.from({ length: n }, (_, i) => inv(String(500 + i), `D${1000 + i}`, 'Store One'));
  sheets._store.set('Inventory', [INV_H, ...INVENTORY, ...many]);
  require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  try { return await fn(many.map((r) => `${r[3]}, Big, Store One, 12`)); } finally {
    sheets._store.set('Inventory', [INV_H, ...INVENTORY]);
    require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  }
}
const NOT_ADDED = '⚠️ With those lines the entry would be too long for one approval card, so they were not added.\nSubmit what is on the card, then send the rest as a new entry.';
const FULL = '⚠️ This entry takes no more lines: an earlier message would have made it too long for one approval card and was not added.\nSubmit what is on the card, then send the rest as a new entry.';

test('REVIEW 2: ✅ Submit sends what the tapped card SHOWS: a tap while a new card is on its way waits, then finds its card is an older one', async () => {
  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 3');
  const cardA = sessionStore.get(EMP).flowMessageId;
  // The second line's card is held on its way to Telegram.
  const realSend = bot.sendMessage;
  let arrived;
  let release;
  const onItsWay = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  let held = false;
  bot.sendMessage = async (chatId, text, opts) => {
    if (!held && /2 lines read/.test(String(text))) { held = true; arrived(); await gate; }
    return realSend.call(bot, chatId, text, opts);
  };
  const typing = type(bot, EMP, '7002, Big, Office Two, 5');
  await onItsWay;
  const tapping = controller.handleCallbackQuery(bot, cb('cen:submit', EMP, cardA));
  await new Promise((r) => setImmediate(r));
  assert.equal(queueRows().length, 0, 'before the fix the tap raised BOTH lines although card A showed one');
  release();
  await typing;
  await tapping;
  bot.sendMessage = realSend;
  assert.equal(queueRows().length, 0);
  assert.equal(toast(bot), 'That card is an older one. Use the card at the bottom.');
  const cardB = sessionStore.get(EMP).flowMessageId;
  assert.notEqual(cardA, cardB);
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 2 lines read\n/);
  await controller.handleCallbackQuery(bot, cb('cen:submit', EMP, cardB));
  assert.deepEqual(queueRows()[0].aj.inbound.map((c) => c.design), ['7001', '7002']);
  // The receipt is on the card that was tapped, and it is still there.
  assert.ok(!bot.callsTo('deleteMessage').some((c) => Number(c.args.messageId) === Number(cardB)));
});

test('REVIEW 2: a card that arrives after the door was closed is taken down again; the card it would have replaced is left alone', async () => {
  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 3');
  const cardA = sessionStore.get(EMP).flowMessageId;
  const realSend = bot.sendMessage;
  let arrived;
  let release;
  const onItsWay = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  let held = false;
  bot.sendMessage = async (chatId, text, opts) => {
    if (!held && /2 lines read/.test(String(text))) { held = true; arrived(); await gate; }
    return realSend.call(bot, chatId, text, opts);
  };
  const typing = type(bot, EMP, '7002, Big, Office Two, 5');
  await onItsWay;
  // The person leaves through the menu while the card is on its way (not one of the door's own taps).
  sessionStore.clear(EMP);
  release();
  await typing;
  bot.sendMessage = realSend;
  const orphan = bot.calls.filter((c) => c.method === 'sendMessage' && /2 lines read/.test(String(c.args.text))).length;
  assert.equal(orphan, 1);
  const deleted = bot.callsTo('deleteMessage').map((c) => Number(c.args.messageId));
  // Message ids are handed out in order: the card that was on its way is the one after card A.
  assert.equal(deleted.at(-1), Number(cardA) + 1, 'the new card is taken down');
  assert.ok(!deleted.includes(Number(cardA)), 'card A is not this door\'s to remove any more');
  assert.equal(sessionStore.get(EMP), null);
});

test('REVIEW 2: once a message was not added for length, the entry takes no more lines (a long text Telegram cut in two is not half added)', async () => {
  reset();
  await withManyDesigns(120, async (lines) => {
    const bot = await entered(EMP, lines[0]);
    assert.deepEqual(lastCard(bot, EMP).rows, CHECK_ROWS);
    // Part 1 of a long paste: too long, not added.
    await type(bot, EMP, lines.slice(1, 110).join('\n'));
    assert.ok(lastCard(bot, EMP).text.startsWith(`${NOT_ADDED}\n\n📥 *Catalogue entry* · 1 line read\n`));
    // Part 2 arrives after part 1 was answered: alone it would fit, but it is the end of a paste that was not added.
    await type(bot, EMP, lines.slice(110, 114).join('\n'));
    const card = lastCard(bot, EMP);
    assert.ok(card.text.startsWith(`${FULL}\n\n📥 *Catalogue entry* · 1 line read\n`), card.text.slice(0, 200));
    assert.match(card.text, /_✏️ Send again starts over\._$/);
    assert.deepEqual(card.rows, CHECK_ROWS);
    assert.equal(sessionStore.get(EMP).chunks.length, 1, 'before the fix the last four lines were added on their own, with no word about the 109 before them');
    // ✏️ Send again opens the entry to lines again.
    await tap(bot, EMP, 'cen:again');
    await type(bot, EMP, lines.slice(110, 114).join('\n'));
    assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 4 lines read\n/);
    // What is on a card is what is sent.
    await tap(bot, EMP, 'cen:submit');
    assert.equal(queueRows().at(-1).aj.inbound.length, 4);
  });
});

test('REVIEW 2: lines that arrive while the records cannot be read are judged once they can: a card that could be sent is not lost to them', async () => {
  reset();
  await withManyDesigns(130, async (lines) => {
    const bot = await entered(EMP, lines.slice(0, 60).join('\n'));
    assert.deepEqual(lastCard(bot, EMP).rows, CHECK_ROWS);
    failing('readRange', 'CatalogStock');
    catalogStockRepo.invalidateCache();
    await type(bot, EMP, lines.slice(60, 130).join('\n'));
    mended();
    catalogStockRepo.invalidateCache();
    assert.match(lastCard(bot, EMP).text, /The catalogue records could not be read just now, so nothing is shown\.\nWhat you sent is kept\./);
    await tap(bot, EMP, 'cen:retry');
    const card = lastCard(bot, EMP);
    assert.ok(card.text.startsWith(`${NOT_ADDED}\n\n📥 *Catalogue entry* · 60 lines read\n`), 'before the fix: 130 lines, no Submit, and only ✏️ Send again (which wipes the 60)');
    assert.deepEqual(card.rows, CHECK_ROWS);
  });
});

test('REVIEW 2: a line typed while a sheet is on its way is answered, not dropped in silence', async () => {
  reset();
  const bot = await entered(EMP, '7002, Big, Office Two, 4');
  const realDownload = telegramFiles.downloadTelegramFile;
  let arrived;
  let release;
  const inDownload = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  telegramFiles.downloadTelegramFile = async (...a) => { arrived(); await gate; return realDownload(...a); };
  try {
    const sending = sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'count.xlsx');
    await inDownload;
    const typing = type(bot, EMP, '7003, Small, Store One, 5');
    release();
    await sending;
    await typing;
  } finally { telegramFiles.downloadTelegramFile = realDownload; }
  const card = lastCard(bot, EMP);
  assert.match(card.text, /^📎 This entry came from the sheet count\.xlsx, so typed lines are not added to it\.\n[^\n]+\n\n📥 \*Catalogue entry\* · 1 row read\n/);
  assert.equal(sessionStore.get(EMP).chunks.length, 0);
});

test('REVIEW 2: a file name with Markdown characters is drawn outside bold and italics, with no stray backslash; typed "cancel" never throws', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  await sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'kano_count[1]*.xlsx');
  assert.match(lastCard(bot, EMP).text, /\n\n📎 kano\\_count\\\[1]\\\*\.xlsx\n_Send the corrected sheet to replace it\._$/);
  // Telegram refuses the cancel answer: the door is closed all the same and nothing is thrown at the controller.
  const realSend = bot.sendMessage;
  bot.sendMessage = async () => { throw new Error('429 Too Many Requests'); };
  await assert.doesNotReject(() => type(bot, EMP, 'cancel'));
  bot.sendMessage = realSend;
  assert.equal(sessionStore.get(EMP), null);
});

test('REVIEW 2: a text Telegram cut in the middle of a line: neither half is read as a line (a count of 12 must not arrive as 1)', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  const part1 = `${'x'.repeat(4000)}\n7001, Big, Store One, 1`;
  await type(bot, EMP, part1);
  await type(bot, EMP, '2\n7002, Big, Office Two, 5');
  const card = lastCard(bot, EMP);
  assert.match(card.text, /^📥 \*Catalogue entry\* · 1 line read, 3 not read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n4\. 7002 · 📘 Big · Office Two · \+5 · with us now 9\n/);
  assert.match(card.text, /Line 2: a long message was cut in two here, and this line or the one beside it may have lost a part\. Send both lines again\nLine 3: size, place, quantity are missing\. This line also sits where a long message was cut in two: send it again together with the line beside it/);
});

test('FIX-CATRETURN: a catalogue entered through the door is taken back with ↩️ Return Catalog, to ANOTHER place: both places end up right', async () => {
  reset();
  const { bot, row } = await submitted();
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  const load = loadOf(row.requestId);
  assert.deepEqual(stockCells()[2], [7001, 'Big', 'Store One', 5, 3, 2, 0, load], 'First Buyer holds 2 of the new load from Store One');

  // An admin raises the return of what First Buyer holds, to Office Two.
  const back = createFakeBot();
  for (const data of ['act:return_catalog', 'crf:type:customer', 'crf:person:First Buyer', 'crf:select_all', 'crf:confirm_items', 'crf:rtwh:Office Two', 'crf:submit']) {
    await tap(back, A1, data);
  }
  const ret = queueRows().at(-1);
  assert.deepEqual([ret.aj.action, ret.aj.returnWarehouse, ret.aj.returnItems.length, ret.status], ['catalog_return', 'Office Two', 1, 'pending']);
  await controller.handleCallbackQuery(back, cb(`approve:${ret.requestId}`, A2, 3005));
  assert.equal(queueRows().at(-1).status, 'approved');
  assert.deepEqual(stockCells(), [
    ...BEFORE(),                                        // the earlier stock is never touched
    [7001, 'Big', 'Store One', 3, 3, 0, 0, load],       // the load no longer counts the 2 out at Store One
    [7001, 'Small', 'Store One', 1, 1, 0, 0, load],
    [7002, 'Big', 'Office Two', 9, 9, 0, 0, load],
    [7001, 'Big', 'Office Two', 2, 2, 0, 0, load],      // CAT-L1 L6 — back with us at Office Two, in the load they came from
  ], 'Store One no longer counts the 2 out; Office Two has them with us (before the fix: nothing moved at all)');
  assert.equal(sheets._store.get('CatalogLedger')[1][8], 'returned');
  assert.equal(sheets._store.get('CatalogLedger')[1][16], load, 'the ledger row names the load it was given from');
  // The catalogue screens: nobody is named for 7001 any more.
  const view = createFakeBot();
  await controller.handleCallbackQuery(view, cb('act:catalog_tracker', A1, 5));
  await controller.handleCallbackQuery(view, cb('ctr:dv:c:0:7001', A1, 5));
  assert.doesNotMatch(lastCard(view, A1).text, /First Buyer/);
});

test('the door\'s own helpers: a card Telegram refuses for its marks still reaches the screen as plain text', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  const realSend = bot.sendMessage;
  let refusedOnce = false;
  bot.sendMessage = async (chatId, text, opts) => {
    if (opts && opts.parse_mode === 'Markdown' && !refusedOnce) { refusedOnce = true; throw new Error("can't parse entities"); }
    return realSend.call(bot, chatId, text, opts);
  };
  await type(bot, EMP, '7001, Big, Store One, 3');
  const card = cards(bot, EMP).at(-1);
  assert.equal(card.args.opts.parse_mode, undefined);
  assert.match(card.args.text, /^📥 Catalogue entry · 1 line read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 Came in\n1\. 7001 · 📘 Big · Store One · \+3 · with us now 1/);
  assert.deepEqual(kbOf(card), [['✅ Submit for approval|cen:submit'], ['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']]);
  assert.equal(flow.SESSION_TYPE, 'catalogue_entry_flow');
});

/* ── the third review of 04-Dec-2026: the door ─────────────────────────── */

test('REVIEW 3: a double tap of ✅ Submit sends ONE request; the second tap is told so, and the receipt keeps its buttons', async () => {
  reset();
  const bot = await entered();
  const card = sessionStore.get(EMP).flowMessageId;
  // Both taps are in before the first is finished: taps wait their turn.
  await Promise.all([
    controller.handleCallbackQuery(bot, cb('cen:submit', EMP, card)),
    controller.handleCallbackQuery(bot, cb('cen:submit', EMP, card)),
  ]);
  assert.equal(queueRows().length, 1);
  const ref = approvalCards.shortRequestRef(queueRows()[0].requestId);
  assert.equal(toast(bot), `Already sent for approval (${ref}).`, 'before: "That catalogue entry is closed. Open 📥 Catalogue Entry again."');
  assert.equal(stripped(bot, card), false, 'before: 🔔 Remind approvers · 📋 Status · 🏠 were taken off the receipt');
  const receipt = lastCard(bot, EMP);
  assert.match(receipt.text, /^📥 \*Catalogue entry\* · sent for approval\n/);
  assert.equal(receipt.messageId, card, 'the tapped card IS the receipt');
  // ❌ Cancel tapped on it while it was being sent: the entry WAS sent, and that is what is said.
  await controller.handleCallbackQuery(bot, cb('cen:cancel', EMP, card));
  assert.equal(toast(bot), `Already sent for approval (${ref}).`);
  assert.equal(stripped(bot, card), false);
  assert.equal(queueRows().length, 1);

  // The door opened again ON that message (receipt → menu → tile): its taps are the new door's taps.
  await controller.handleCallbackQuery(bot, cb('act:catalog_entry', EMP, card));
  assert.equal(sessionStore.get(EMP).flowMessageId, card);
  await controller.handleCallbackQuery(bot, cb('cen:cancel', EMP, card));
  assert.equal(lastCard(bot, EMP).text, '❌ Catalogue entry cancelled. Nothing was sent.');
  // …and a second tap of that ❌ Cancel is answered for what it is.
  const strips = bot.callsTo('editMessageReplyMarkup').length;
  await controller.handleCallbackQuery(bot, cb('cen:cancel', EMP, card));
  assert.equal(toast(bot), 'Already cancelled. Nothing was sent.');
  assert.equal(bot.callsTo('editMessageReplyMarkup').length, strips, 'the cancel notice keeps its 🏠 button');
});

test('REVIEW 3: a line typed while the door card is still being drawn gets its OWN card (it joined the entry and no card showed it)', async () => {
  // Just after the tile.
  reset();
  const bot = createFakeBot();
  const hold = holding('readRange', 'CatalogStock');
  const opening = tap(bot, EMP, 'act:catalog_entry');
  await hold.entered;
  const typing = type(bot, EMP, '7001, Big, Store One, 3');
  hold.release();
  await Promise.all([opening, typing]);
  mended();
  let card = lastCard(bot, EMP);
  assert.match(card.text, /^📥 \*Catalogue entry\* · 1 line read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n1\. 7001 · 📘 Big · Store One · \+3 · with us now 1/);
  assert.deepEqual(card.rows, CHECK_ROWS);
  assert.equal(sessionStore.get(EMP).shownRev, sessionStore.get(EMP).rev);

  // Just after ✏️ Send again.
  catalogStockRepo.invalidateCache();
  const hold2 = holding('readRange', 'CatalogStock');
  const again = tap(bot, EMP, 'cen:again');
  await hold2.entered;
  const typing2 = type(bot, EMP, '7002, Big, Office Two, 5');
  hold2.release();
  await Promise.all([again, typing2]);
  mended();
  card = lastCard(bot, EMP);
  assert.match(card.text, /^📥 \*Catalogue entry\* · 1 line read\n\nThis makes a new load, named on the day it is approved\.\n\n📥 \*Came in\*\n1\. 7002 · 📘 Big · Office Two · \+5 · with us now 9/);
  assert.deepEqual(card.rows, CHECK_ROWS);
  // What that card shows is what ✅ Submit sends.
  await tap(bot, EMP, 'cen:submit');
  assert.deepEqual(queueRows()[0].aj.inbound.map((c) => [c.design, c.qty]), [['7002', 5]]);
});

test('REVIEW 3: a sheet sent while ✅ Submit (or ❌ Cancel) is on its way is told it was not added (it was dropped without a word)', async () => {
  const AFTER = '📎 What you sent arrived after the catalogue entry was closed. Nothing was added: open 📥 Catalogue Entry and send it again.';
  /** The door's own check of who may use it waits until `release()`; `arrived` resolves once it is waiting. */
  const heldCheck = () => {
    const real = departmentsRepo.findByName;
    let release;
    let arrive;
    const arrived = new Promise((r) => { arrive = r; });
    const gate = new Promise((r) => { release = r; });
    let held = false;
    departmentsRepo.findByName = async (n) => { if (!held) { held = true; arrive(); await gate; } return real(n); };
    return { arrived, release: () => { departmentsRepo.findByName = real; release(); } };
  };
  const sheet = workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]);

  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 3');
  const check = heldCheck();
  const sending = tap(bot, EMP, 'cen:submit');
  await check.arrived;
  const file = sendFile(bot, EMP, sheet, 'late.xlsx');
  check.release();
  await Promise.all([sending, file]);
  assert.equal(queueRows().length, 1, 'the typed entry was sent');
  assert.deepEqual(queueRows()[0].aj.inbound.map((c) => c.design), ['7001']);
  assert.equal(lastCard(bot, EMP).text, AFTER);
  assert.equal(sessionStore.get(EMP), null);

  // The same after ❌ Cancel… which needs no check, so the sheet is simply sent right behind it.
  reset();
  const bot2 = await entered(EMP, '7001, Big, Store One, 3');
  const cancelling = tap(bot2, EMP, 'cen:cancel');
  const file2 = sendFile(bot2, EMP, sheet, 'late.xlsx');
  await Promise.all([cancelling, file2]);
  assert.equal(queueRows().length, 0);
  assert.equal(lastCard(bot2, EMP).text, AFTER);
});

test('REVIEW 3: 🔄 Try again with nothing kept shows the door, not an empty check card', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, EMP, 'act:catalog_entry');
  const door = lastCard(bot, EMP);
  // A sheet is sent while the check of who may use the door cannot be made: nothing of it is kept.
  await departmentsDown(() => sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'x.xlsx'));
  assert.deepEqual(lastCard(bot, EMP).rows, KEPT_ROWS);
  assert.deepEqual([sessionStore.get(EMP).file, sessionStore.get(EMP).chunks.length], [null, 0]);
  await tap(bot, EMP, 'cen:retry');
  const card = lastCard(bot, EMP);
  assert.equal(card.text, door.text, 'before: "0 lines read · Nothing was found in what you sent"');
  assert.deepEqual(card.rows, door.rows, 'with the 📄 sheet button');
});

test('REVIEW 3: ✅ Submit on a card that is behind the entry sends nothing and brings the card up to date; the next tap sends what it then shows', async () => {
  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 3');
  // A line joined the entry and its own card never came (its turn broke).
  const s = sessionStore.get(EMP);
  s.chunks.push({ id: 9999, mark: 'feedf00d', text: '7002, Big, Office Two, 5' });
  s.rev += 1;
  sessionStore.set(EMP, s);
  const behind = sessionStore.get(EMP).flowMessageId;
  await tap(bot, EMP, 'cen:submit');
  assert.equal(queueRows().length, 0, 'nothing is sent by a tap on a card that does not show the whole entry');
  const said = bot.callsTo('answerCallbackQuery').at(-1).args.opts;
  assert.deepEqual([said.text, said.show_alert], ['More came in after this card was drawn. It is updated now: check it, then tap ✅ Submit again.', true]);
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 2 lines read\n/);
  // REVIEW 4 — what the card did not show was typed after it: the updated card is drawn UNDER it, and the old one comes down.
  assert.equal(lastCard(bot, EMP).method, 'sendMessage');
  assert.notEqual(sessionStore.get(EMP).flowMessageId, behind);
  assert.ok(bot.callsTo('deleteMessage').some((c) => Number(c.args.messageId) === Number(behind)), 'the card that was behind is taken down');
  await tap(bot, EMP, 'cen:submit');
  assert.deepEqual(queueRows()[0].aj.inbound.map((c) => [c.design, c.qty]), [['7001', 3], ['7002', 5]]);
});

test('CAT-L1: earlier stock held on TWO rows of one place no longer stops a line at the door: a new load is a row of its own', async () => {
  reset({ stock: [...STOCK, ['7001', 'Big', 'Store  One', 5, 5, 0, 0, '']] });
  const bot = await entered(EMP, '7001, Big, Store One, 3\n7001, Big, Store One, 2, First Buyer\n7002, Big, Office Two, 4');
  const card = lastCard(bot, EMP);
  assert.match(card.text, /^📥 \*Catalogue entry\* · 3 lines read\n/);
  assert.match(card.text, /\n1\. 7001 · 📘 Big · Store One · \+3 · with us now 6\n/, 'with us now: both earlier rows added up');
  assert.doesNotMatch(card.text, /holds 2 rows/);
});

/* ── the last narrow check of 04-Dec-2026 (four small points) ──────────── */

test('REVIEW 4: the receipt could not be drawn on the tapped card: a second tap of ✅ Submit is still told the entry was sent, and the old card loses its buttons', async () => {
  reset();
  const bot = await entered();
  const card = sessionStore.get(EMP).flowMessageId;
  const realEdit = bot.editMessageText;
  bot.editMessageText = async (text, opts) => {
    if (/sent for approval/.test(String(text))) throw new Error('Bad Request: message to edit not found');
    return realEdit.call(bot, text, opts);
  };
  await Promise.all([
    controller.handleCallbackQuery(bot, cb('cen:submit', EMP, card)),
    controller.handleCallbackQuery(bot, cb('cen:submit', EMP, card)),
  ]);
  assert.equal(queueRows().length, 1);
  const receipt = cards(bot, EMP).filter((c) => /sent for approval/.test(String(c.args.text))).pop();
  assert.equal(receipt.method, 'sendMessage', 'the receipt went out as a message of its own');
  assert.equal(toast(bot), `Already sent for approval (${approvalCards.shortRequestRef(queueRows()[0].requestId)}).`,
    'before: "That catalogue entry is closed. Open 📥 Catalogue Entry again."');
  assert.ok(stripped(bot, card), 'the tapped card is still the old check card: its ✅ Submit is taken off');
});

test('REVIEW 4: a sheet or a line whose turn comes just after the tile was tapped again is told the entry was opened again, not to open it', async () => {
  reset();
  const bot = await entered(EMP, '7001, Big, Store One, 3');
  const oldSid = sessionStore.get(EMP).sid;
  // A typed line is being read (its records are on their way) when the person taps the tile again and sends at once.
  catalogStockRepo.invalidateCache();
  const hold = holding('readRange', 'CatalogStock');
  const typing = type(bot, EMP, '7002, Big, Office Two, 5');
  await hold.entered;
  // The tile's own turn is waiting (behind the line that is being read) before the sheet and the next line are sent.
  const realStart = flow.start;
  let waiting;
  const tileWaiting = new Promise((r) => { waiting = r; });
  flow.start = (...args) => { const p = realStart(...args); waiting(); return p; };
  let reopening;
  let file;
  let typing2;
  try {
    reopening = controller.handleCallbackQuery(bot, cb('act:catalog_entry', EMP, 77));
    await tileWaiting;
    file = sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'late.xlsx');
    typing2 = type(bot, EMP, '7003, Big, Store One, 1');
    hold.release();
    await Promise.all([typing, reopening, file, typing2]);
  } finally {
    flow.start = realStart;
    mended();
  }
  const now = sessionStore.get(EMP);
  assert.notEqual(now.sid, oldSid, 'a new entry is open');
  assert.deepEqual([now.chunks.length, now.file], [0, null], 'and nothing of the old one is in it');
  const said = cards(bot, EMP).map((c) => String(c.args.text));
  assert.ok(said.includes('📎 What you sent arrived just as the catalogue entry was opened again. Nothing was added: send it again.'), said.slice(-3).join(' | '));
  assert.ok(said.includes('📥 Those lines arrived just as the catalogue entry was opened again. Nothing was added: send them again.'));
  assert.ok(!said.some((t) => /open 📥 Catalogue Entry and send it again/.test(t)), 'the person is not sent to a door that is already open');
  // Sent again, the sheet is read into the open entry.
  await sendFile(bot, EMP, workbook([['Design', 'Size', 'Place', 'Quantity'], [7003, 'Big', 'Store One', 1]]), 'late.xlsx');
  assert.match(lastCard(bot, EMP).text, /^📥 \*Catalogue entry\* · 1 row read\n/);
});

/* ── CAT-L1 (05-Dec-2026): an entry is an inbound load ────────────────── */

const WIDE = [['Place', 'Design', 'Big', 'Small'], ['Store One', 7001, 3, 2], ['Office Two', 7002, 4, ''], ['Store One', 7003, 1, 0]];
const queueRepo = require(path.join(SRC, 'repositories/approvalQueueRepository'));

async function wideSubmitted(uid = EMP, rows = WIDE, name = 'came in.xlsx') {
  const bot = createFakeBot();
  await tap(bot, uid, 'act:catalog_entry');
  await sendFile(bot, uid, workbook(rows), name);
  const card = lastCard(bot, uid);
  await tap(bot, uid, 'cen:submit');
  return { bot, card, row: queueRows().at(-1) };
}

test('CAT-L1 the four-column sheet through the door to an approved load: two places, a design with Big only, read back cell by cell', async () => {
  reset();
  const { bot, card, row } = await wideSubmitted();
  assert.equal(card.text,
    '📥 *Catalogue entry* · 3 rows read\n\n'
    + 'This makes a new load, named on the day it is approved.\n\n'
    + '📥 *Came in*\n'
    + '2. 7001 · 📘 Big · Store One · +3 · with us now 1\n'
    + '2. 7001 · 📗 Small · Store One · +2 · with us now 0\n'
    + '3. 7002 · 📘 Big · Office Two · +4 · with us now 9\n'
    + '4. 7003 · 📘 Big · Store One · +1 · with us now 0\n\n'
    + '📎 came in.xlsx\n_Send the corrected sheet to replace it._');
  assert.deepEqual(card.rows, CHECK_ROWS);
  // The request: what came in, the sheet's name AND its Telegram file id.
  assert.deepEqual([row.aj.kind, row.aj.source, row.aj.fileName, row.aj.sheet_file_id], ['load', 'sheet', 'came in.xlsx', 'DOC']);
  assert.deepEqual(row.aj.inbound.map((c) => [c.line, c.part, c.design, c.size, c.place, c.qty]), [
    [2, 'Big', '7001', 'Big', 'Store One', 3], [2, 'Small', '7001', 'Small', 'Store One', 2],
    [3, 'Big', '7002', 'Big', 'Office Two', 4], [4, 'Big', '7003', 'Big', 'Store One', 1],
  ]);
  const ref = approvalCards.shortRequestRef(row.requestId);
  assert.equal(plainOf(cards(bot, A1).at(-1)), `🔔 *Approval required* · ${ref}\nFrom: Abdul\n\n📥 Catalogue entry · new load · 4 lines\n📥 Came in\n`
    + '2. 7001 · 📘 Big · Store One · +3 · was 1\n2. 7001 · 📗 Small · Store One · +2 · was 0\n'
    + '3. 7002 · 📘 Big · Office Two · +4 · was 9\n4. 7003 · 📘 Big · Store One · +1 · was 0\n'
    + 'Sent as a sheet: came in.xlsx');

  // 🛂 Approvals offers the very file.
  const inbox = require(path.join(SRC, 'flows/approvalsInboxFlow'));
  const view = createFakeBot();
  await inbox.start(view, A1, A1, null);
  await inbox.handleCallback(view, cb('abx:cat:samples', A1, 5));
  const item = kbOf(cards(view, A1).at(-1)).flat().find((b) => /\|abx:i:/.test(b));
  await inbox.handleCallback(view, cb(item.split('|')[1], A1, 5));
  const chip = kbOf(cards(view, A1).at(-1)).flat().find((b) => /\|abx:doc:/.test(b));
  assert.match(chip, /^📄 The file\|abx:doc:\d+$/);
  await inbox.handleCallback(view, cb(chip.split('|')[1], A1, 5));
  const sent = view.callsTo('sendDocument').at(-1);
  assert.ok(sent, 'the sheet is sent as a document');
  assert.equal(sent.args.doc, 'DOC');

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  const load = loadOf(row.requestId);
  assert.match(load, /^\d{2}-[A-Z][a-z]{2}-\d{4} · R-[0-9A-F]{8}$/);
  const raw = sheets._store.get('CatalogStock').slice(1);
  assert.deepEqual(raw.slice(0, 2).map((r) => r.slice(0, 7)), STOCK.map((r) => r.slice(0, 7)), 'the earlier rows: not one cell changed');
  assert.deepEqual(raw.slice(2).map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[8]]), [
    [7001, 'Big', 'Store One', 3, 3, 0, 0, load],
    [7001, 'Small', 'Store One', 2, 2, 0, 0, load],
    [7002, 'Big', 'Office Two', 4, 4, 0, 0, load],
    [7003, 'Big', 'Store One', 1, 1, 0, 0, load],
  ]);
  for (const r of raw.slice(2)) assert.ok(!Number.isNaN(Date.parse(r[7])), `column H holds when it was written: ${r[7]}`);
  assert.equal(raw.slice(2).length, 4, 'no row for a size that was empty or 0');
  assert.equal(ledgerCells().length, 0, 'a sheet carries no customer');
  const decided = queueRows()[0];
  assert.deepEqual([decided.status, decided.aj.apply.load], ['approved', { name: load, day: decided.aj.apply.load.day }]);
  assert.equal(catalogueLoad.nameFor(row.requestId, decided.aj.apply.load.day), load, 'the load is named by its own day and request');
  const note = `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(load, { withRef: true })}\n4 lines came in`;
  assert.ok(cards(bot, A1).at(-1).args.text.endsWith(note), cards(bot, A1).at(-1).args.text);
  assert.ok(cards(bot, EMP).at(-1).args.text.includes(note));
  const record = await approvalCards.buildCardFromActionJSON(decided.aj, { decided: true });
  assert.match(record, new RegExp(`\\nLoad ${catalogueLoad.label(load, { withRef: true })}\\n`));
});

test('CAT-L1 the same sheet again, by anyone: refused at the door with the load it made; when the approvals cannot be read, nothing is sent', async () => {
  reset();
  const { bot, row } = await wideSubmitted();
  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  const day = queueRows()[0].aj.apply.load.day;
  const said = `This sheet was already loaded on ${require(path.join(SRC, 'services/catalogueEntry')).longDay(day)} (${approvalCards.shortRequestRef(row.requestId)}). Nothing was added.`;

  // Another person sends the same lines (rows in another order).
  const again = await wideSubmitted('4545', [WIDE[0], WIDE[3], WIDE[1], WIDE[2]], 'again.xlsx');
  assert.ok(again.card.text.endsWith(`⚠️ ${said}\n\n📎 again.xlsx\n_Send the corrected sheet to replace it._`), again.card.text);
  assert.deepEqual(again.card.rows, [['✏️ Send again|cen:again', '❌ Cancel|cen:cancel']], 'no ✅ Submit');
  assert.equal(queueRows().length, 1, 'nothing was raised');
  // Typed, the same lines are named as lines.
  const typed = await entered('4545', '7001, Big, Store One, 3\n7001, Small, Store One, 2\n7002, Big, Office Two, 4\n7003, Big, Store One, 1');
  assert.match(lastCard(typed, '4545').text, /⚠️ These lines were already loaded on \d{2}-[A-Z][a-z]{2}-\d{4} \(R-[0-9A-F]{4}\)\. Nothing was added\./);
  sessionStore.clear('4545');

  // Fail closed: a card drawn before the approvals became unreadable sends nothing at ✅ Submit.
  reset();
  const b2 = await entered(EMP, '7002, Big, Office Two, 6');
  failing('readRange', 'ApprovalQueue');
  await tap(b2, EMP, 'cen:submit');
  mended();
  assert.equal(queueRows().length, 0, 'nothing was sent');
  assert.ok(cards(b2, EMP).some((c) => /The approvals could not be read just now, so it could not be checked whether these lines were already loaded\. Nothing was sent\./.test(c.args.text)));
  assert.ok(sessionStore.get(EMP), 'the entry is kept');
  // And a card cannot even be drawn while they cannot be read.
  failing('readRange', 'ApprovalQueue');
  await type(b2, EMP, '7001, Big, Store One, 1');
  mended();
  assert.match(lastCard(b2, EMP).text, /The catalogue records could not be read just now, so nothing is shown\./);
});

test('CAT-L1 a second ✅ Approve after an unclear write: the load is found by its own mark and nothing is written twice', async () => {
  reset();
  const { bot, row } = await wideSubmitted();
  // The write lands, Google answers with an error, and the request cannot be read back.
  if (!failingOriginals) failingOriginals = {};
  if (!failingOriginals.atomicWrite) failingOriginals.atomicWrite = sheetsClient.atomicWrite;
  const realWrite = failingOriginals.atomicWrite;
  sheetsClient.atomicWrite = async (ops) => { await realWrite(ops); throw new Error('The service is currently unavailable.'); };
  const realBack = queueRepo.getByRequestId;
  queueRepo.getByRequestId = async () => { throw new Error('The service is currently unavailable.'); };
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A1, 3001));
  } finally {
    queueRepo.getByRequestId = realBack;
    mended();
  }
  assert.match(cards(bot, A1).at(-1).args.text, /the answer was not clear, and the request could not be read back to see/);
  assert.equal(queueRows()[0].status, 'pending');
  const after = stockCells();
  assert.equal(after.filter((r) => r[7] === loadOf(row.requestId)).length, 4, 'the write did land');

  await controller.handleCallbackQuery(bot, cb(`approve:${row.requestId}`, A2, 3002));
  assert.equal(queueRows()[0].status, 'approved');
  assert.deepEqual(stockCells(), after, 'not one row was added again');
  assert.match(cards(bot, A2).at(-1).args.text, /It was saved by an earlier approval on \d{2}-[A-Z][a-z]{2}-\d{2}\. This tap closed the request and wrote nothing again\./);
});

test('CAT-L1 two entries approved on one day for the same design make two loads that do not touch each other', async () => {
  reset();
  const first = await submitted(EMP, '7001, Big, Store One, 3');
  await controller.handleCallbackQuery(first.bot, cb(`approve:${first.row.requestId}`, A1, 3001));
  const second = await submitted('4545', '7001, Big, Store One, 5');
  await controller.handleCallbackQuery(second.bot, cb(`approve:${second.row.requestId}`, A2, 3002));
  const a = loadOf(first.row.requestId);
  const b = loadOf(second.row.requestId);
  assert.notEqual(a, b, 'two names: the same day, two requests');
  assert.deepEqual(stockCells(), [
    ...BEFORE(),
    [7001, 'Big', 'Store One', 3, 3, 0, 0, a],
    [7001, 'Big', 'Store One', 5, 5, 0, 0, b],
  ]);
  // The first load's numbers did not move when the second was written.
  assert.deepEqual(queueRows().map((r) => r.status), ['approved', 'approved']);
});

test('CAT-L1 a waiting entry made under the old rule (a count): its card says so, ✅ Approve refuses it, ❌ Reject closes it', async () => {
  const old = {
    action: 'catalog_entry', source: 'typed', entryHash: 'h-old',
    counts: [{ line: 1, design: '7001', size: 'Big', place: 'Store One', qty: 3, was: 1 }], holdings: [], requestedBy: EMP, date: '2026-12-04',
  };
  reset({ queue: [['REQ-OLD', EMP, JSON.stringify(old), 'Catalogue entry requires approval', 'pending', '2026-12-04T09:00:00.000Z', '', '']] });
  const card = await approvalCards.buildCardFromActionJSON(old, {});
  assert.match(card, /^📥 Catalogue entry · 1 line\n🏬 Counted \(old rule\)\n1\. 7001 · 📘 Big · Store One · 1 → 3\n⚠️ Entered under the old rule/);
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('approve:REQ-OLD', A1, 3001));
  assert.match(cards(bot, A1).at(-1).args.text, /this entry was made under the old rule \(its lines replace a count\)\. A catalogue entry now adds a new load\. Tap ❌ Reject, then enter it again\./);
  assert.equal(queueRows()[0].status, 'pending');
  assert.deepEqual(stockCells(), BEFORE());
  await controller.handleCallbackQuery(bot, cb('reject:REQ-OLD', A2, 3002));
  await controller.handleMessage(bot, { message_id: (mid += 1), text: 'old rule', from: { id: Number(A2) }, chat: { id: Number(A2), type: 'private' } });
  assert.equal(queueRows()[0].status, 'rejected');
});

test('CAT-L1 F7: a sheet follows its request: every admin but the sender gets the very file, captioned with the reference and the file name; a failed send never fails the Submit', async () => {
  reset();
  const { bot, row } = await wideSubmitted();
  const ref = approvalCards.shortRequestRef(row.requestId);
  const docs = bot.callsTo('sendDocument').map((c) => [String(c.args.chatId), c.args.doc, c.args.opts && c.args.opts.caption]);
  assert.deepEqual(docs, [[A1, 'DOC', `📄 ${ref} · came in.xlsx`], [A2, 'DOC', `📄 ${ref} · came in.xlsx`]]);

  // An admin's own sheet goes to the other admin only; a send Telegram refuses changes nothing for the person.
  reset();
  const b = createFakeBot();
  const real = b.sendDocument.bind(b);
  b.sendDocument = async (chatId, ...rest) => { if (String(chatId) === A2) throw new Error('ETELEGRAM: 403 Forbidden: bot was blocked by the user'); return real(chatId, ...rest); };
  await tap(b, A1, 'act:catalog_entry');
  await sendFile(b, A1, workbook(WIDE), 'came in.xlsx');
  await tap(b, A1, 'cen:submit');
  assert.equal(queueRows().length, 1, 'the request is raised');
  assert.equal(b.callsTo('sendDocument').length, 0, 'not to the sender; the one to the other admin was refused');
  assert.match(lastCard(b, A1).text, /sent for approval/);

  // Typed lines carry no file: nothing is sent.
  reset();
  const t = await submitted();
  assert.equal(t.bot.callsTo('sendDocument').length, 0);
});
