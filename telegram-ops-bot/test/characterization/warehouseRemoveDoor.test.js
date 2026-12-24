'use strict';

/**
 * WH-R1 — the ➖ Remove Warehouse / ↩️ Restore door, through the REAL
 * controller, flow, approval gate, approval handler and executor, on fake
 * sheets (specs/WH-R1_REMOVE_WAREHOUSE.md §3: the screens are word for word).
 *
 * Admins 777 Krishna, 888 Musa, 999 Bello (Railway ADMIN_IDS for the test);
 * employees 4242 Abdul, 4343 Sani. Made-up names and stores only.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242,4343,5151';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { strict } = require('../helpers/telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const fake = createFakeSheets({});
const failing = new Set();
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  // Yield first, so two taps started together really interleave.
  await new Promise((r) => setImmediate(r));
  if (failing.has(name)) throw new Error(`read refused (test): ${name}`);
  return realRead(name, range);
};
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const navGuard = require(path.join(SRC, 'utils/navGuard'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const departmentsRepository = require(path.join(SRC, 'repositories/departmentsRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const oldRequestGate = require(path.join(SRC, 'services/oldRequestGate'));
const auth = require(path.join(SRC, 'middlewares/auth'));
const flow = require(path.join(SRC, 'flows/warehouseRemoveFlow'));
const inboxFlow = require(path.join(SRC, 'flows/approvalsInboxFlow'));

const KRISHNA = '777';
const MUSA = '888';
const BELLO = '999';
const ABDUL = '4242';
const SANI = '4343';
const BOSS = '5151'; // admin role on the Users sheet, NOT in ADMIN_IDS

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const USERS_H = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'departments', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'];
const CUS_H = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const DEP_H = ['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'];
const LOC_H = ['name', 'location', 'kind', 'status', 'notes', 'updated_by', 'updated_at'];
const AQ_H = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];

const inv = (pkg, than, wh, status = 'available') => [String(pkg), 'IND1', '', '9006', '1', than, 30, status, wh, 1500, '2026-03-01',
  status === 'sold' ? 'ABBA' : '', '', '', '', '', 'fabric', `BAL-${pkg}-${than}`, '2026-03-01', '', '', 'Mar26', 'TR'];
const bales = (from, count, wh, status = 'available') => Array.from({ length: count }, (_, i) => inv(from + i, 1, wh, status));
const user = (id, name, role, dept, stores) => [id, name, role, '', '', 'active', '2026-01-01', dept, stores, '', '', ''];
const customer = (i, name, stores) => [`AFP-C-${i}`, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '', stores, ''];

const USERS = [
  user(KRISHNA, 'Krishna', 'admin', '', ''),
  user(MUSA, 'Musa', 'admin', '', ''),
  user(BELLO, 'Bello', 'admin', '', ''),
  user(ABDUL, 'Abdul', 'employee', 'Stores', 'Lagos,Chinos'),
  user(SANI, 'Sani', 'employee', 'Stores', 'Kano office,Chinos'),
  user(BOSS, 'Boss', 'admin', 'Stores', ''),
];
const DEPTS = [['D1', 'Stores', 'add_warehouse,manage_warehouses,remove_warehouse,display_units', 'active', '', '', '']];

/** The four places of the spec's pick screen, plus one removed name. */
function specInventory() {
  return [
    ...bales(10000, 730, 'Cashmere Store'),
    ...bales(20000, 201, 'IDUMOTA'),
    inv(20500, 1, 'IDUMOTA'), inv(20500, 2, 'IDUMOTA'), inv(20500, 3, 'IDUMOTA'), inv(20500, 4, 'IDUMOTA'), inv(20500, 5, 'IDUMOTA', 'sold'),
  ];
}

function seed({ inventory = specInventory(), list = 'Cashmere,Chinos,Cashmere Store,IDUMOTA', removed = 'Old Depot', customers = [], queue = [], users = USERS, locations = [] } = {}) {
  fake._store.set('Inventory', [INV_H, ...inventory]);
  fake._store.set('Settings', [['key', 'value', 'updated_at'],
    ['WAREHOUSE_LIST', list, '2026-12-01T00:00:00Z'],
    ['WAREHOUSES_REMOVED', removed, '2026-12-01T00:00:00Z']]);
  fake._store.set('Users', [USERS_H, ...users]);
  fake._store.set('Customers', [CUS_H, ...customers]);
  fake._store.set('Departments', [DEP_H, ...DEPTS]);
  fake._store.set('Locations', [LOC_H, ...locations]);
  fake._store.set('CatalogStock', [['h']]);
  fake._store.set('PendingUsers', [['h']]);
  fake._store.set('ApprovalQueue', [AQ_H, ...queue]);
  fake._store.set('AuditLog', [['Timestamp', 'EventType', 'Payload', 'User']]);
  failing.clear();
  for (const r of [settingsRepository, usersRepository, customersRepository, departmentsRepository, inventoryRepository]) {
    if (typeof r.invalidateCache === 'function') r.invalidateCache();
  }
  flow._internals.closedOn.clear();
  for (const id of [KRISHNA, MUSA, BELLO, ABDUL, SANI, BOSS]) { sessionStore.clear(id); navGuard.rememberHub(id, null); }
  oldRequestGate.forceDays(0);
}

async function refresh() { if (typeof auth.refresh === 'function') await auth.refresh(); }

function makeBot() {
  const bot = strict(createFakeBot());
  bot.refused = [];
  for (const m of ['sendMessage', 'editMessageText']) {
    const f = bot[m].bind(bot);
    bot[m] = async (...a) => { try { return await f(...a); } catch (e) { bot.refused.push(`${m}: ${e.message}`); throw e; } };
  }
  adminNotice.bind(bot);
  return bot;
}

const cb = (data, uid, mid = 5, chat = uid) => ({ id: `q-${Math.random()}`, data, from: { id: uid }, message: { chat: { id: chat }, message_id: mid } });
const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
const rowsOf = (kb) => kb.map((r) => r.map((b) => `${b.text} <${b.callback_data}>`).join(' | '));
const chatOf = (c) => String(c.method === 'sendMessage' ? c.args.chatId : (c.args.opts && c.args.opts.chat_id));
const screens = (bot, chat) => bot.calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && chatOf(c) === String(chat));
const last = (bot, chat) => { const s = screens(bot, chat); return s[s.length - 1]; };
/** The last text drawn on one message of the door (its own card). */
const onCard = (bot, chat, mid) => { const s = screens(bot, chat).filter((c) => c.method === 'editMessageText' && Number(c.args.opts.message_id) === mid); return s[s.length - 1]; };
const answers = (bot) => bot.calls.filter((c) => c.method === 'answerCallbackQuery');
const tap = (bot, uid, data, mid = 5, chat) => controller.handleCallbackQuery(bot, cb(data, uid, mid, chat));
const queueRows = () => fake._store.get('ApprovalQueue').slice(1);
const cell = (key) => { const r = fake._store.get('Settings').find((x) => x[0] === key); return r ? String(r[1]).replace(/^'/, '') : undefined; };
const snapshot = () => JSON.stringify(['Inventory', 'Users', 'Customers', 'Locations', 'Departments'].map((n) => fake._store.get(n)));

const FOOTER = '⬅ Back to Warehouses <act:__hub__:warehouses> | 🏠 Menu <act:__back__>';

/** Telegram's cap: every callback_data drawn is at most 64 bytes. */
function callbacksFit(bot) {
  const all = bot.calls.flatMap((c) => kbOf(c).flat()).map((b) => String(b.callback_data || ''));
  assert.ok(all.length, 'some buttons were drawn');
  for (const d of all) assert.ok(Buffer.byteLength(d, 'utf8') <= 64, `callback over 64 bytes: ${d}`);
}

/** One answer per tap: every callback answered exactly once. */
function onceEach(bot) {
  const ids = answers(bot).map((c) => c.args.callbackQueryId);
  assert.equal(new Set(ids).size, ids.length, `a callback was answered twice: ${ids}`);
}

// ── the hub and the menus ───────────────────────────────────────────────

test('hub: an admin sees the four Warehouses tiles, two a row; an employee and a sheet-role admin never see Remove', async () => {
  seed();
  await refresh();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:__hub__:warehouses');
  const rows = rowsOf(kbOf(last(bot, KRISHNA)));
  assert.deepEqual(rows.slice(0, 2), [
    '🏭 Add Warehouse <act:add_warehouse> | 🏭 Manage Warehouses <act:manage_wh>',
    '➖ Remove Warehouse <act:remove_warehouse> | 📐 Display Units <act:display_units>',
  ]);

  const emp = makeBot();
  await tap(emp, ABDUL, 'act:__hub__:warehouses');
  await controller.handleMessage(emp, { chat: { id: ABDUL }, from: { id: ABDUL, first_name: 'A' }, text: '/menu' });
  const all = screens(emp, ABDUL).flatMap((c) => rowsOf(kbOf(c))).join('\n');
  assert.doesNotMatch(all, /remove_warehouse|Remove Warehouse/, 'a department list never draws the admin-only tile');
  assert.deepEqual(emp.refused, []);
});

test('the door refuses anyone not in ADMIN_IDS (employee, sheet-role admin), and a group chat', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, ABDUL, 'act:remove_warehouse');
  assert.equal(last(bot, ABDUL).args.text, 'Admin only.');
  await tap(bot, BOSS, 'act:remove_warehouse');
  assert.equal(last(bot, BOSS).args.text, 'Admin only.');
  for (const uid of [ABDUL, BOSS]) {
    await tap(bot, uid, 'whr:p:0');
    assert.deepEqual(answers(bot).pop().args.opts, { text: 'Admin only.', show_alert: true });
  }
  await tap(bot, KRISHNA, 'whr:start', 5, '-100123');
  assert.deepEqual(answers(bot).pop().args.opts, { text: flow._internals.PRIVATE_ONLY, show_alert: true });
  assert.equal(queueRows().length, 0);
  onceEach(bot);
});

// ── pick ────────────────────────────────────────────────────────────────

test('pick: the spec screen word for word (empty first, then holdings, restore count, footer); no extra footer', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  const s = last(bot, KRISHNA);
  assert.equal(s.method, 'editMessageText', 'drawn in place of the hub');
  assert.equal(s.args.text, '➖ Remove a warehouse\nNothing is deleted. Goods, sales and reports stay as they are.');
  assert.equal(s.args.opts.parse_mode, undefined, 'plain text');
  assert.deepEqual(rowsOf(kbOf(s)), [
    'Cashmere · empty <whr:p:0> | Chinos · empty <whr:p:1>',
    'Cashmere Store · 730B <whr:p:2> | IDUMOTA · 201B + 4t <whr:p:3>',
    '↩️ Restore a removed warehouse (1) <whr:rs>',
    FOOTER,
  ]);
  assert.deepEqual(bot.refused, []);
});

test('pick: eleven places page eight a page; a removed name is not offered', async () => {
  const list = ['A1', 'B2', 'C3', 'D4', 'E5', 'F6', 'G7', 'H8', 'I9', 'J10', 'K11', 'Old Depot'].join(',');
  seed({ inventory: [], list });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  let s = last(bot, KRISHNA);
  assert.match(s.args.text, /\npage 1 of 2$/);
  assert.equal(rowsOf(kbOf(s))[4], 'Next ▶ <whr:pg:1>');
  await tap(bot, KRISHNA, 'whr:pg:1');
  s = last(bot, KRISHNA);
  assert.match(s.args.text, /\npage 2 of 2$/);
  const all = rowsOf(kbOf(s)).join('\n');
  assert.match(all, /I9 · empty <whr:p:8>/);
  assert.match(all, /K11 · empty <whr:p:10>/);
  assert.doesNotMatch(all, /Old Depot/);
});

// ── refused ─────────────────────────────────────────────────────────────

test('refused: the spec Lagos card word for word', async () => {
  const transfer = ['TR-20261218-002', ABDUL, JSON.stringify({ action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'in_transit' }), '', 'pending', '2026-12-18T09:00:00Z', '', ''];
  const r1 = ['4f72aaaa-1111-4111-8111-111111111111', ABDUL, JSON.stringify({ action: 'receive_goods', warehouse: 'Lagos' }), '', 'pending', '2026-12-19T09:00:00Z', '', ''];
  const r2 = ['9a01bbbb-2222-4222-8222-222222222222', SANI, JSON.stringify({ action: 'set_unit_display', warehouse: 'Lagos', mode: 'thans' }), '', 'pending', '2026-12-19T10:00:00Z', '', ''];
  seed({ inventory: [...bales(30000, 102, 'Lagos'), ...bales(31000, 3, 'Lagos', 'in_transit')], list: 'Lagos', removed: '', queue: [transfer, r1, r2] });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  assert.deepEqual(rowsOf(kbOf(last(bot, KRISHNA)))[0], 'Lagos · 102B <whr:p:0>');
  await tap(bot, KRISHNA, 'whr:p:0');
  const s = last(bot, KRISHNA);
  assert.equal(s.args.text, [
    '➖ Remove Lagos: not possible yet',
    '🔒 102B on the shelf',
    '🔒 3B on the road (transfer 18Dec·02)',
    '🔒 2 waiting requests name it: R-4F72, R-9A01',
    'Move the goods out with 🚚 Transfer Stock and finish these first.',
  ].join('\n'));
  assert.deepEqual(rowsOf(kbOf(s)), ['⬅ Back <whr:back> | 🏠 Menu <act:__back__>']);
  assert.equal(queueRows().length, 3, 'nothing raised');
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 3, 'Send is not on this card and raises nothing');
  onceEach(bot);
});

// ── check → reason → send → approval ────────────────────────────────────

const CHINOS_CUSTOMERS = [1, 2, 3, 4, 5].map((i) => customer(i, `Buyer ${i}`, i === 1 ? 'Chinos' : 'Lagos,Chinos'));

test('check, reason, send, approval: the spec cards; only WAREHOUSES_REMOVED changes', async () => {
  // Kano office sits in the Locations register only (it sorts after Chinos).
  seed({ customers: CHINOS_CUSTOMERS, locations: [['Kano office', 'Kano', 'store', 'active', '', '', '']] });
  const before = snapshot();
  const list = cell('WAREHOUSE_LIST');
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:1');
  let s = last(bot, KRISHNA);
  assert.equal(s.args.text, [
    '➖ Remove Chinos?',
    '✅ No goods on the shelf or on the road',
    '✅ No waiting request names it',
    '✅ No catalogue books',
    '📒 Past sales from it stay in every report',
    '👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)',
    '',
    'Why?',
  ].join('\n'));
  assert.deepEqual(rowsOf(kbOf(s)), [
    'Added by mistake <whr:why:m> | Closed <whr:why:c> | Duplicate name <whr:why:d>',
    '⬅ Back <whr:back> | ❌ Cancel <whr:cancel>',
  ]);

  await tap(bot, KRISHNA, 'whr:why:m');
  s = last(bot, KRISHNA);
  assert.match(s.args.text, /\n\nReason: Added by mistake$/);
  assert.doesNotMatch(s.args.text, /Why\?/);
  assert.deepEqual(rowsOf(kbOf(s)), ['✅ Send for approval <whr:send>', '⬅ Back <whr:back> | ❌ Cancel <whr:cancel>']);

  // Back from the send card: the check card again, nothing raised.
  await tap(bot, KRISHNA, 'whr:back');
  assert.match(last(bot, KRISHNA).args.text, /\n\nWhy\?$/);
  await tap(bot, KRISHNA, 'whr:why:m');
  assert.equal(queueRows().length, 0);

  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 1, 'one request');
  const [row] = queueRows();
  const rid = row[0];
  const aj = JSON.parse(row[2]);
  assert.equal(aj.action, 'remove_warehouse');
  assert.equal(aj.name, 'Chinos');
  assert.equal(aj.key, 'chinos');
  assert.equal(aj.reason, 'Added by mistake');
  assert.equal(aj.reasonCode, 'mistake');
  assert.equal(aj.facts.customers, 5);
  assert.equal(row[1], KRISHNA);
  s = last(bot, KRISHNA);
  const ref = `R-${rid.slice(0, 4).toUpperCase()}`;
  assert.equal(s.args.text, [
    `⏳ Sent for approval · ${ref}`,
    '➖ Remove Chinos · Added by mistake',
    'One other admin approves. Nothing changes until then, and the checks run again at approval.',
  ].join('\n'));
  assert.deepEqual(rowsOf(kbOf(s)), [`🔔 Remind approvers <apg:nudge:${rid}> | 📋 Status <apg:st:${rid}>`, '🏠 Menu <act:__back__>']);
  // the other two admins got the card; the asker did not
  const card = (uid) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === uid && /Remove warehouse — Chinos/.test(String(c.args.text)));
  assert.equal(card(MUSA).length, 1);
  assert.equal(card(BELLO).length, 1);
  assert.equal(card(KRISHNA).length, 0);

  // a second Send on the closed card adds no row; the receipt keeps its buttons
  const edits = bot.calls.filter((c) => c.method === 'editMessageReplyMarkup').length;
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 1);
  assert.equal(answers(bot).pop().args.opts.text, `Already sent for approval (${ref}).`);
  assert.equal(bot.calls.filter((c) => c.method === 'editMessageReplyMarkup').length, edits);
  assert.equal(cell('WAREHOUSES_REMOVED'), 'Old Depot', 'nothing is marked before approval');

  // the asker cannot approve their own; Musa approves
  await tap(bot, KRISHNA, `approve:${rid}`, 77);
  assert.equal(queueRows()[0][4], 'pending');
  await tap(bot, MUSA, `approve:${rid}`, 78);
  assert.equal(queueRows()[0][4], 'approved');
  assert.deepEqual(cell('WAREHOUSES_REMOVED').split(',').sort(), ['Chinos', 'Old Depot']);
  assert.equal(snapshot(), before, 'Inventory, Users, Customers, Locations, Departments untouched');
  assert.equal(cell('WAREHOUSE_LIST'), list, 'WAREHOUSE_LIST untouched');
  // adminNotice tells every admin but the asker and the approver (the sheet-role admin too: the house rule).
  const notices = bot.calls.filter((c) => c.method === 'sendMessage' && /^➖ Warehouse Chinos removed/.test(String(c.args.text)))
    .map((c) => String(c.args.chatId));
  assert.equal(notices.filter((id) => id === BELLO).length, 1, 'the third admin is told once');
  assert.ok(!notices.includes(KRISHNA) && !notices.includes(MUSA));
  // Musa's approve reply and Krishna's closing card both end with the executor's closing note.
  const note = '🏭 Chinos is removed. It is hidden where goods arrive or a store is assigned; its goods, sales and records stay as they were. ↩️ Restore brings it back.';
  const sentTo = (uid) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === uid).map((c) => String(c.args.text));
  assert.ok(sentTo(MUSA).some((t) => t.endsWith(note)), 'the approving admin\'s reply ends with the closing note');
  assert.ok(sentTo(KRISHNA).some((t) => t.includes(note)), 'the asker\'s closing card carries the closing note');
  assert.deepEqual(bot.refused, []);
  callbacksFit(bot);
  onceEach(bot);
});

test('the 🛂 inbox lists the request under Warehouse & labels and opens its card', async () => {
  seed({ customers: CHINOS_CUSTOMERS });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:1');
  await tap(bot, KRISHNA, 'whr:why:c');
  await tap(bot, KRISHNA, 'whr:send');
  const rid = queueRows()[0][0];
  const from = bot.calls.length;
  await inboxFlow.start(bot, MUSA, MUSA, null);
  const mid = (sessionStore.get(MUSA) || {}).flowMessageId;
  assert.match(rowsOf(kbOf(last(bot, MUSA))).join('\n'), /🏭 Warehouse & labels/);
  await tap(bot, MUSA, 'abx:cat:warehouse', mid);
  await tap(bot, MUSA, 'abx:i:0', mid);
  const inbox = bot.calls.slice(from).filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && chatOf(c) === MUSA)
    .map((c) => String(c.args.text)).join('\n---\n');
  assert.match(inbox, /Remove warehouse — Chinos/);
  assert.match(inbox, /Reason: Closed/);
  assert.ok(rid);
  assert.deepEqual(bot.refused, []);
});

test('Manage Warehouses: removed names listed apart and escaped; the Remove button only for an ADMIN_IDS admin', async () => {
  seed({ inventory: [], list: 'Chinos,Main_Store,Old_Depot', removed: 'Old_Depot' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:manage_wh');
  const s = last(bot, KRISHNA);
  assert.equal(s.args.opts.parse_mode, 'Markdown');
  assert.match(s.args.text, /• Main\\_Store\n/);
  assert.match(s.args.text, /\n\n➖ Removed \(1\): Old\\_Depot\n_Hidden where goods arrive or a store is assigned\. Their sales stay in every report\._$/);
  assert.doesNotMatch(s.args.text, /• Old/);
  assert.deepEqual(rowsOf(kbOf(s)), ['➕ Add Warehouse <act:add_warehouse> | ➖ Remove Warehouse <act:remove_warehouse>', '🏠 Back to menu <act:__back__>']);

  // no removed name: today's screen
  seed({ inventory: [], list: 'Chinos', removed: '' });
  await tap(bot, KRISHNA, 'act:manage_wh');
  const t = last(bot, KRISHNA);
  assert.doesNotMatch(t.args.text, /Removed/);
  assert.equal(t.args.text, '🏭 *Warehouses*\n\n• Chinos\n\nTo assign a warehouse to a user, use 👥 Manage Users.');

  // a sheet-role admin is not let in (unchanged) and gets no button
  await tap(bot, BOSS, 'act:manage_wh');
  assert.equal(last(bot, BOSS).args.text, 'Admin only.');
  assert.doesNotMatch(rowsOf(kbOf(last(bot, BOSS))).join('\n'), /remove_warehouse/);
  assert.deepEqual(bot.refused, []);
});

// ── restore ─────────────────────────────────────────────────────────────

test('restore: list, check, send, approval brings the name back', async () => {
  seed();
  const before = snapshot();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:rs');
  let s = last(bot, KRISHNA);
  assert.equal(s.args.text, '↩️ Restore a removed warehouse\nIt comes back where goods arrive and where a store is assigned.');
  assert.deepEqual(rowsOf(kbOf(s)), ['Old Depot <whr:rp:0>', '➖ Remove a warehouse <whr:start>', FOOTER]);
  await tap(bot, KRISHNA, 'whr:rp:0');
  s = last(bot, KRISHNA);
  assert.equal(s.args.text, '↩️ Restore Old Depot?\nIt comes back where goods arrive and where a store is assigned.\nNothing else changes: its goods, sales and records were never touched.');
  assert.deepEqual(rowsOf(kbOf(s)), ['✅ Send for approval <whr:rsend>', '⬅ Back <whr:back> | ❌ Cancel <whr:cancel>']);
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 0, 'the remove Send does not act on a restore card');
  await tap(bot, KRISHNA, 'whr:rsend');
  assert.equal(queueRows().length, 1);
  const rid = queueRows()[0][0];
  assert.deepEqual(JSON.parse(queueRows()[0][2]), { action: 'restore_warehouse', name: 'Old Depot', key: 'old depot' });
  assert.match(last(bot, KRISHNA).args.text, /^⏳ Sent for approval · R-[0-9A-F]{4}\n↩️ Restore Old Depot\n/);
  await tap(bot, MUSA, `approve:${rid}`, 78);
  assert.equal(queueRows()[0][4], 'approved');
  assert.equal(cell('WAREHOUSES_REMOVED'), '');
  assert.equal(snapshot(), before);
  assert.deepEqual(bot.refused, []);
});

// ── one request per name ────────────────────────────────────────────────

test('one open request per name: a second admin sees the waiting card with Approve / Reject; the asker sees the gate chips', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:1');
  await tap(bot, KRISHNA, 'whr:why:d');
  await tap(bot, KRISHNA, 'whr:send');
  const rid = queueRows()[0][0];
  const ref = `R-${rid.slice(0, 4).toUpperCase()}`;

  await tap(bot, MUSA, 'act:remove_warehouse', 6);
  await tap(bot, MUSA, 'whr:p:1', 6);
  const s = last(bot, MUSA);
  assert.equal(s.args.text, `⏳ A request for Chinos is already waiting · ${ref}\n➖ Remove · asked by Krishna · under an hour ago\nOne request at a time for one warehouse.`);
  assert.deepEqual(rowsOf(kbOf(s)), [`✅ Approve <approve:${rid}> | ❌ Reject <reject:${rid}>`, '⬅ Back <whr:back> | 🏠 Menu <act:__back__>']);

  await tap(bot, KRISHNA, 'act:remove_warehouse', 7);
  await tap(bot, KRISHNA, 'whr:p:1', 7);
  assert.deepEqual(rowsOf(kbOf(last(bot, KRISHNA)))[0], `🔔 Remind approvers <apg:nudge:${rid}> | 📋 Status <apg:st:${rid}>`);
  assert.equal(queueRows().length, 1);
});

test('two admins removing one name at the same moment raise one request', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  // Krishna's remove card at the send step
  await tap(bot, KRISHNA, 'act:remove_warehouse', 5);
  await tap(bot, KRISHNA, 'whr:p:0', 5);
  await tap(bot, KRISHNA, 'whr:why:m', 5);
  // Musa's remove card too
  await tap(bot, MUSA, 'act:remove_warehouse', 6);
  await tap(bot, MUSA, 'whr:p:0', 6);
  await tap(bot, MUSA, 'whr:why:c', 6);
  await Promise.all([tap(bot, KRISHNA, 'whr:send', 5), tap(bot, MUSA, 'whr:send', 6)]);
  assert.equal(queueRows().length, 1, 'one request for one name');
  const asker = queueRows()[0][1];
  const other = asker === KRISHNA ? MUSA : KRISHNA;
  assert.match(onCard(bot, other, other === KRISHNA ? 5 : 6).args.text, /^⏳ A request for Chinos is already waiting · R-/);
  assert.deepEqual(bot.refused, []);
});

test('a double tap of ✅ Send for approval on a restore is one request', async () => {
  seed({ list: 'Chinos', removed: 'Chinos' });
  const bot = makeBot();
  await tap(bot, MUSA, 'act:remove_warehouse', 6);
  await tap(bot, MUSA, 'whr:rs', 6);
  await tap(bot, MUSA, 'whr:rp:0', 6);
  await Promise.all([tap(bot, MUSA, 'whr:rsend', 6), tap(bot, MUSA, 'whr:rsend', 6)]);
  assert.equal(queueRows().length, 1, 'a double tap of Send is one request');
});

test('a remove and a restore of one name sent together raise one request', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  // Krishna's remove card reaches the send step while Chinos is live …
  await tap(bot, KRISHNA, 'act:remove_warehouse', 5);
  await tap(bot, KRISHNA, 'whr:p:0', 5);
  await tap(bot, KRISHNA, 'whr:why:m', 5);
  // … then the mark is written elsewhere and Musa's restore card is ready.
  fake._store.get('Settings').find((r) => r[0] === 'WAREHOUSES_REMOVED')[1] = 'Chinos';
  settingsRepository.invalidateCache();
  await tap(bot, MUSA, 'act:remove_warehouse', 6);
  await tap(bot, MUSA, 'whr:rs', 6);
  await tap(bot, MUSA, 'whr:rp:0', 6);
  await Promise.all([tap(bot, KRISHNA, 'whr:send', 5), tap(bot, MUSA, 'whr:rsend', 6)]);
  assert.equal(queueRows().length, 1);
  assert.equal(JSON.parse(queueRows()[0][2]).action, 'restore_warehouse');
  // Krishna's remove finds the restore waiting, or the mark already there: never a second request.
  assert.match(onCard(bot, KRISHNA, 5).args.text, /^(⏳ A request for Chinos is already waiting · R-[0-9A-F]{4}\n↩️ Restore · asked by Musa|➖ Remove Chinos\nℹ️ Chinos is already removed\. Nothing to do\.$)/);
  assert.deepEqual(bot.refused, []);
});

// ── gone, re-check at Send, failed reads ────────────────────────────────

test('re-check at Send: goods that arrived after the check refuse the Send, nothing raised', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:0');
  await tap(bot, KRISHNA, 'whr:why:m');
  fake._store.get('Inventory').push(inv(40000, 1, 'Chinos'));
  inventoryRepository.invalidateCache && inventoryRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 0);
  assert.equal(last(bot, KRISHNA).args.text, '➖ Remove Chinos: not possible yet\n🔒 1B on the shelf\nMove the goods out with 🚚 Transfer Stock first.');
});

test('gone: removed by someone else while the card was open', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:0');
  await tap(bot, KRISHNA, 'whr:why:m');
  fake._store.get('Settings').find((r) => r[0] === 'WAREHOUSES_REMOVED')[1] = 'Chinos';
  settingsRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 0);
  const s = last(bot, KRISHNA);
  assert.equal(s.args.text, '➖ Remove Chinos\nℹ️ Chinos is already removed. Nothing to do.');
  assert.deepEqual(rowsOf(kbOf(s)), ['⬅ Back <whr:back> | 🏠 Menu <act:__back__>']);
});

for (const sheet of ['Inventory', 'Settings', 'ApprovalQueue']) {
  test(`a failed ${sheet} read is never "nothing there": Try again, nothing raised`, async () => {
    seed({ list: 'Chinos', removed: '' });
    const bot = makeBot();
    if (sheet === 'ApprovalQueue') {
      await tap(bot, KRISHNA, 'act:remove_warehouse');
      failing.add(sheet);
      await tap(bot, KRISHNA, 'whr:p:0');
    } else {
      failing.add(sheet);
      await tap(bot, KRISHNA, 'act:remove_warehouse');
    }
    const s = last(bot, KRISHNA);
    assert.equal(s.args.text, `➖ Remove a warehouse\n⚠️ Could not read the ${sheet} sheet just now. Nothing was changed.\nTap 🔄 Try again in a minute.`);
    assert.deepEqual(rowsOf(kbOf(s)), ['🔄 Try again <whr:retry>', FOOTER]);
    failing.clear();
    settingsRepository.invalidateCache();
    await tap(bot, KRISHNA, 'whr:retry');
    assert.match(last(bot, KRISHNA).args.text, sheet === 'ApprovalQueue' ? /^➖ Remove Chinos\?/ : /^➖ Remove a warehouse\nNothing is deleted/);
    assert.equal(queueRows().length, 0);
    assert.deepEqual(bot.refused, []);
  });
}

test('restore: a Settings read that fails after the list was drawn is never "not removed any more" (the tap and the Send)', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:rs');
  failing.add('Settings');
  settingsRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:rp:0');
  let s = last(bot, KRISHNA);
  assert.match(s.args.text, /⚠️ Could not read the Settings sheet just now\. Nothing was changed\.\nTap 🔄 Try again in a minute\.$/);
  assert.doesNotMatch(s.args.text, /not removed any more/);
  assert.equal(rowsOf(kbOf(s))[0], '🔄 Try again <whr:retry>');
  failing.clear();
  settingsRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:retry');
  assert.match(last(bot, KRISHNA).args.text, /^↩️ Restore Old Depot\?/, 'Try again goes on where the read failed');
  // The same at Send: the card is open, the read fails, nothing is raised and nothing is called restored.
  failing.add('Settings');
  settingsRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:rsend');
  s = last(bot, KRISHNA);
  assert.match(s.args.text, /Could not read the Settings sheet just now/);
  assert.doesNotMatch(s.args.text, /not removed any more|for approval/);
  assert.equal(queueRows().length, 0);
  failing.clear();
  settingsRepository.invalidateCache();
  assert.deepEqual(bot.refused, []);
});

test('the gate refuses the Send as a twin of a waiting request: the waiting card, never a receipt for a request this person did not raise', async () => {
  seed({ list: 'Chinos', removed: '' });
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const realRaise = gate.raise;
  gate.raise = async () => ({ ok: false, twin: { requestId: 'abcd1234-0000-4000-8000-000000000001', raisedBy: MUSA, createdAt: new Date().toISOString() } });
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    const s = last(bot, KRISHNA);
    assert.equal(s.args.text, '⏳ A request for Chinos is already waiting · R-ABCD\n➖ Remove · asked by Musa · under an hour ago\nOne request at a time for one warehouse.');
    assert.doesNotMatch(s.args.text, /for approval/);
    assert.equal(rowsOf(kbOf(s))[0], '✅ Approve <approve:abcd1234-0000-4000-8000-000000000001> | ❌ Reject <reject:abcd1234-0000-4000-8000-000000000001>');
    assert.equal(queueRows().length, 0, 'nothing was raised by this Send');
  } finally { gate.raise = realRaise; }
});

// ── taps: older card, expired, earlier list, cancel, sole admin ─────────

test('only the newest card answers; an expired session strips; a chip of an earlier list redraws', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse', 5);
  await tap(bot, KRISHNA, 'whr:p:0', 9);
  assert.equal(answers(bot).pop().args.opts.text, flow._internals.OLDER);
  await tap(bot, KRISHNA, 'whr:p:42', 5);
  assert.equal(answers(bot).pop().args.opts.text, flow._internals.EARLIER);
  assert.match(last(bot, KRISHNA).args.text, /^➖ Remove a warehouse\n/);
  sessionStore.clear(KRISHNA);
  await tap(bot, KRISHNA, 'whr:p:0', 5);
  assert.equal(answers(bot).pop().args.opts.text, flow._internals.EXPIRED);
  assert.ok(bot.calls.some((c) => c.method === 'editMessageReplyMarkup' && c.args.opts.message_id === 5));
  onceEach(bot);
});

test('cancel: the card says nothing was changed; a late tap on it is answered', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:1');
  await tap(bot, KRISHNA, 'whr:cancel');
  const s = last(bot, KRISHNA);
  assert.equal(s.args.text, '❌ Cancelled. Nothing was changed.');
  assert.deepEqual(rowsOf(kbOf(s)), ['🏠 Back to menu <act:__back__>']);
  await tap(bot, KRISHNA, 'whr:why:m');
  assert.equal(answers(bot).pop().args.opts.text, 'Cancelled. Nothing was changed.');
  assert.equal(queueRows().length, 0);
  onceEach(bot);
});

// ── names Telegram would read as Markdown ───────────────────────────────

test('a name holding _ * [ and a backtick: pick, check, send, the admins\' card and the inbox stay plain and are delivered', async () => {
  const odd = 'Store_1 *A* [B] `C`';
  seed({ inventory: [inv(50000, 1, odd, 'sold')], list: '', removed: '' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  assert.deepEqual(rowsOf(kbOf(last(bot, KRISHNA)))[0], `${odd} · empty <whr:p:0>`);
  await tap(bot, KRISHNA, 'whr:p:0');
  assert.match(last(bot, KRISHNA).args.text, /^➖ Remove Store_1 \*A\* \[B\] `C`\?\n/);
  await tap(bot, KRISHNA, 'whr:why:m');
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 1);
  assert.match(last(bot, KRISHNA).args.text, /\n➖ Remove Store_1 \*A\* \[B\] `C` · Added by mistake\n/);
  const rid = queueRows()[0][0];
  assert.ok(bot.calls.some((c) => c.method === 'sendMessage' && String(c.args.chatId) === MUSA && String(c.args.text).includes('Remove warehouse')));
  const from = bot.calls.length;
  await inboxFlow.start(bot, MUSA, MUSA, null);
  const mid = (sessionStore.get(MUSA) || {}).flowMessageId;
  await tap(bot, MUSA, 'abx:cat:warehouse', mid);
  await tap(bot, MUSA, 'abx:i:0', mid);
  const inbox = bot.calls.slice(from).filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && chatOf(c) === MUSA)
    .map((c) => String(c.args.text)).join('\n---\n');
  assert.ok(inbox.includes('➖ Remove warehouse — Store\\_1 \\*A\\* \\[B\\] \\`C\\`'), 'the inbox card names the store, escaped for its Markdown');
  await tap(bot, MUSA, `approve:${rid}`, 78);
  assert.equal(queueRows()[0][4], 'approved');
  assert.equal(cell('WAREHOUSES_REMOVED'), odd);
  await tap(bot, KRISHNA, 'act:manage_wh', 12);
  // Legacy Markdown: `_ * \` [` are escaped; `]` is NOT (its backslash would be printed).
  assert.match(last(bot, KRISHNA).args.text, /➖ Removed \(1\): Store\\_1 \\\*A\\\* \\\[B\] \\`C\\`/);
  assert.equal(require('../helpers/telegramMarkdown').parse(last(bot, KRISHNA).args.text).text.includes('Store_1 *A* [B] `C`'), true, 'the name reads exactly as it is written');
  assert.deepEqual(bot.refused, []);
});

// ── an old request ──────────────────────────────────────────────────────

test('APR-OLD: a 15-day-old removal asks first; Approve anyway runs the guard again', async () => {
  const old = new Date(Date.now() - 15 * 24 * 3600e3).toISOString();
  const rid = '7c3e0000-1111-4111-8111-111111111111';
  seed({
    list: 'Chinos', removed: '',
    queue: [[rid, KRISHNA, JSON.stringify({ action: 'remove_warehouse', name: 'Chinos', key: 'chinos', reason: 'Closed', reasonCode: 'closed' }), 'dual_admin_required', 'pending', old, '', '']],
  });
  oldRequestGate.forceDays(14);
  try {
    fake._store.get('Inventory').push(inv(41000, 1, 'Chinos'));
    const bot = makeBot();
    await tap(bot, MUSA, `approve:${rid}`, 78);
    assert.equal(queueRows()[0][4], 'pending');
    const ask = last(bot, MUSA);
    assert.match(String(ask.args.text), /15 days old/);
    assert.match(rowsOf(kbOf(ask)).join('\n'), new RegExp(`apg:oy:${rid}`));
    await tap(bot, MUSA, `apg:oy:${rid}`, ask.args.opts && ask.args.opts.message_id ? ask.args.opts.message_id : 1001);
    assert.equal(queueRows()[0][4], 'pending', 'the guard ran again and refused');
    const said = bot.calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && String(c.args.text).includes('still in use'));
    assert.ok(said.length, 'the admin is told why');
    assert.equal(cell('WAREHOUSES_REMOVED'), '');
  } finally { oldRequestGate.forceDays(0); }
});

// ── the sole admin ──────────────────────────────────────────────────────

test('the only admin sees the card but no Send and no reason chips', async () => {
  const config = require(path.join(SRC, 'config'));
  const keep = config.access.adminIds;
  config.access.adminIds = [KRISHNA];
  try {
    seed({ list: 'Chinos', removed: '' });
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    const s = last(bot, KRISHNA);
    assert.match(s.args.text, /\n\n🔒 A second admin must approve this, and you are the only admin\. Nothing can be sent\.$/);
    assert.deepEqual(rowsOf(kbOf(s)), ['⬅ Back <whr:back> | ❌ Cancel <whr:cancel>']);
    await tap(bot, KRISHNA, 'whr:why:m');
    assert.equal(answers(bot).pop().args.opts.show_alert, true);
    assert.equal(queueRows().length, 0);
  } finally { config.access.adminIds = keep; }
});

// ── fixer additions: spellings, restore halves, failed Send, pick-time checks ──

test('one name written two ways is one chip; the check card says how else it is written', async () => {
  seed({ inventory: [inv(60000, 1, 'LAGOS', 'sold'), inv(60001, 1, 'LAGOS', 'sold')], list: 'Lagos', removed: '' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  const chips = kbOf(last(bot, KRISHNA)).flat().filter((b) => /^whr:p:/.test(b.callback_data));
  assert.equal(chips.length, 1, 'one chip for Lagos / LAGOS');
  await tap(bot, KRISHNA, 'whr:p:0');
  const text = last(bot, KRISHNA).args.text;
  assert.match(text, /^➖ Remove (Lagos|LAGOS)\?\n/);
  assert.match(text, /\n✏️ Also written as: (Lagos|LAGOS)\n/);
  assert.deepEqual(bot.refused, []);
});

test('restore: the mark cleared after the restore card opened → not removed any more, nothing raised', async () => {
  seed();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:rs');
  await tap(bot, KRISHNA, 'whr:rp:0');
  fake._store.get('Settings').find((r) => r[0] === 'WAREHOUSES_REMOVED')[1] = '';
  settingsRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:rsend');
  assert.equal(queueRows().length, 0);
  const s = last(bot, KRISHNA);
  assert.equal(s.args.text, '↩️ Restore Old Depot\nℹ️ Old Depot is not removed any more. Nothing to do.');
  assert.deepEqual(rowsOf(kbOf(s)), ['⬅ Back <whr:back> | 🏠 Menu <act:__back__>']);
});

test('restore: the only admin sees the restore card with no Send', async () => {
  const config = require(path.join(SRC, 'config'));
  const keep = config.access.adminIds;
  config.access.adminIds = [KRISHNA];
  try {
    seed();
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:rs');
    await tap(bot, KRISHNA, 'whr:rp:0');
    const s = last(bot, KRISHNA);
    assert.match(s.args.text, /^↩️ Restore Old Depot\?\n[\s\S]*🔒 A second admin must approve this, and you are the only admin\. Nothing can be sent\.$/);
    assert.deepEqual(rowsOf(kbOf(s)), ['⬅ Back <whr:back> | ❌ Cancel <whr:cancel>']);
    await tap(bot, KRISHNA, 'whr:rsend');
    assert.equal(queueRows().length, 0);
  } finally { config.access.adminIds = keep; }
});

test('the request is listed in 📨 My Requests and 📋 Status', async () => {
  seed({ customers: CHINOS_CUSTOMERS });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:1');
  await tap(bot, KRISHNA, 'whr:why:c');
  await tap(bot, KRISHNA, 'whr:send');
  const rid = queueRows()[0][0];
  const ref = `R-${rid.slice(0, 4).toUpperCase()}`;
  await tap(bot, KRISHNA, 'myr:l:e:w:0', 30);
  const list = screens(bot, KRISHNA).slice(-1).map((c) => String(c.args.text)).join('\n');
  assert.match(list, /Remove warehouse/);
  assert.ok(list.includes(ref), 'My Requests names the request');
  await tap(bot, KRISHNA, `apg:st:${rid}`, 31);
  const status = screens(bot, KRISHNA).slice(-1).map((c) => String(c.args.text)).join('\n');
  assert.match(status, /Remove warehouse/);
  assert.match(status, /Chinos/);
  assert.deepEqual(bot.refused, []);
});

test('a Send whose raise wrote the row and then threw: the card says it is not known, keeps the id, and Send again tells the other admins once', async () => {
  seed({ list: 'Chinos', removed: '' });
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const realRaise = gate.raise;
  let failOnce = true;
  gate.raise = async (...a) => {
    const r = await realRaise.apply(gate, a);
    if (failOnce) { failOnce = false; throw new Error('the answer was lost (test)'); }
    return r;
  };
  try {
    const bot = makeBot();
    const toAdmin = (who) => screens(bot, who).filter((c) => c.method === 'sendMessage' && /Chinos/.test(String(c.args.text))).length;
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    const rid = sessionStore.get(KRISHNA).requestId;
    await tap(bot, KRISHNA, 'whr:send');
    let s = last(bot, KRISHNA);
    assert.match(s.args.text, /\n⚠️ It is not known whether it was sent \(the answer was lost \(test\)\)\. Tap ✅ Send for approval again: it will not be sent twice\.\nReason: Added by mistake$/);
    assert.doesNotMatch(s.args.text, /Nothing was sent/);
    assert.deepEqual(rowsOf(kbOf(s)), ['✅ Send for approval <whr:send>', '⬅ Back <whr:back> | ❌ Cancel <whr:cancel>']);
    assert.equal(sessionStore.get(KRISHNA).requestId, rid, 'the same request id is kept');
    assert.equal(queueRows().length, 1);
    assert.equal(toAdmin(MUSA) + toAdmin(BELLO), 0, 'nobody was told on the lost send');
    await tap(bot, KRISHNA, 'whr:send');
    assert.equal(queueRows().length, 1, 'still one row');
    s = last(bot, KRISHNA);
    assert.match(s.args.text, /^⏳ Sent for approval · R-[0-9A-F]{4}\n➖ Remove Chinos · Added by mistake\nOne other admin approves\./);
    assert.doesNotMatch(s.args.text, /reached no other admin/);
    assert.equal(queueRows()[0][0], rid);
    assert.equal(toAdmin(MUSA), 1, 'Musa is sent the card once on the retry');
    assert.equal(toAdmin(BELLO), 1, 'Bello is sent the card once on the retry');
    assert.equal(toAdmin(KRISHNA), 0, 'the asker is not sent the admin card');
    // A third tap lands on the closed receipt: nothing more is sent.
    await tap(bot, KRISHNA, 'whr:send');
    assert.equal(toAdmin(MUSA), 1);
    assert.equal(toAdmin(BELLO), 1);
    assert.equal(queueRows().length, 1);
    assert.deepEqual(bot.refused, []);
  } finally { gate.raise = realRaise; }
});

test('a Send that told the admins and then threw: the retry does not tell them again', async () => {
  seed({ list: 'Chinos', removed: '' });
  const events = require(path.join(SRC, 'events/approvalEvents'));
  const realNotify = events.notifyAdminsApprovalRequest;
  let failOnce = true;
  events.notifyAdminsApprovalRequest = async (...a) => {
    const r = await realNotify.apply(events, a);
    if (failOnce) { failOnce = false; throw new Error('the answer was lost (test)'); }
    return r;
  };
  try {
    const bot = makeBot();
    const toAdmin = (who) => screens(bot, who).filter((c) => c.method === 'sendMessage' && /Chinos/.test(String(c.args.text))).length;
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    assert.match(last(bot, KRISHNA).args.text, /It is not known whether it was sent/);
    assert.equal(toAdmin(MUSA), 1);
    await tap(bot, KRISHNA, 'whr:send');
    assert.match(last(bot, KRISHNA).args.text, /^⏳ Already sent for approval · R-[0-9A-F]{4}\n/);
    assert.equal(toAdmin(MUSA), 1, 'Musa is not sent the card twice');
    assert.equal(toAdmin(BELLO), 1, 'Bello is not sent the card twice');
    assert.equal(queueRows().length, 1);
  } finally { events.notifyAdminsApprovalRequest = realNotify; }
});

test('a lost Send whose retry reaches no other admin: the receipt warns, as on a first send', async () => {
  seed({ list: 'Chinos', removed: '' });
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const realRaise = gate.raise;
  let failOnce = true;
  gate.raise = async (...a) => {
    const r = await realRaise.apply(gate, a);
    if (failOnce) { failOnce = false; throw new Error('the answer was lost (test)'); }
    return r;
  };
  try {
    const bot = makeBot();
    const send = bot.sendMessage;
    bot.sendMessage = async (chatId, ...rest) => {
      if (String(chatId) !== KRISHNA) throw new Error('Forbidden: bot was blocked by the user (test)');
      return send(chatId, ...rest);
    };
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    await tap(bot, KRISHNA, 'whr:send');
    assert.equal(queueRows().length, 1);
    assert.match(last(bot, KRISHNA).args.text, /^⏳ Sent for approval · [\s\S]*\n⚠️ The card reached no other admin\. They can approve it in 🛂 Approvals → 🏭 Warehouse & labels\.$/);
  } finally { gate.raise = realRaise; }
});

test('a lost restore Send: not "Nothing was sent", and the retry tells the other admins once', async () => {
  seed();
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const realRaise = gate.raise;
  let failOnce = true;
  gate.raise = async (...a) => {
    const r = await realRaise.apply(gate, a);
    if (failOnce) { failOnce = false; throw new Error('the answer was lost (test)'); }
    return r;
  };
  try {
    const bot = makeBot();
    const toAdmin = (who) => screens(bot, who).filter((c) => c.method === 'sendMessage' && /Old Depot/.test(String(c.args.text))).length;
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:rs');
    await tap(bot, KRISHNA, 'whr:rp:0');
    await tap(bot, KRISHNA, 'whr:rsend');
    let s = last(bot, KRISHNA);
    assert.match(s.args.text, /^↩️ Restore Old Depot\?\n[\s\S]*\n⚠️ It is not known whether it was sent \(the answer was lost \(test\)\)\. Tap ✅ Send for approval again: it will not be sent twice\.$/);
    assert.doesNotMatch(s.args.text, /Nothing was sent/);
    assert.equal(queueRows().length, 1);
    assert.equal(toAdmin(MUSA) + toAdmin(BELLO), 0);
    await tap(bot, KRISHNA, 'whr:rsend');
    s = last(bot, KRISHNA);
    assert.match(s.args.text, /^⏳ Sent for approval · R-[0-9A-F]{4}\n↩️ Restore Old Depot\n/);
    assert.equal(queueRows().length, 1);
    assert.equal(toAdmin(MUSA), 1);
    assert.equal(toAdmin(BELLO), 1);
    await tap(bot, KRISHNA, 'whr:rsend');
    assert.equal(toAdmin(MUSA), 1);
    assert.equal(toAdmin(BELLO), 1);
    assert.deepEqual(bot.refused, []);
  } finally { gate.raise = realRaise; }
});

test('a card that reached no other admin says so on the receipt', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  const send = bot.sendMessage;
  bot.sendMessage = async (chatId, ...rest) => {
    if (String(chatId) !== KRISHNA) throw new Error('Forbidden: bot was blocked by the user (test)');
    return send(chatId, ...rest);
  };
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:0');
  await tap(bot, KRISHNA, 'whr:why:m');
  await tap(bot, KRISHNA, 'whr:send');
  assert.equal(queueRows().length, 1);
  assert.match(last(bot, KRISHNA).args.text, /\n⚠️ The card reached no other admin\. They can approve it in 🛂 Approvals → 🏭 Warehouse & labels\.$/);
});

test('restore pick while a removal of that name waits: the waiting card, nothing raised', async () => {
  const rid = '5d2e0000-1111-4111-8111-111111111111';
  seed({ queue: [[rid, MUSA, JSON.stringify({ action: 'remove_warehouse', name: 'Old Depot', key: 'old depot', reason: 'Closed', reasonCode: 'closed' }), 'dual_admin_required', 'pending', new Date().toISOString(), '', '']] });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:rs');
  await tap(bot, KRISHNA, 'whr:rp:0');
  const s = last(bot, KRISHNA);
  assert.equal(s.args.text, '⏳ A request for Old Depot is already waiting · R-5D2E\n➖ Remove · asked by Musa · under an hour ago\nOne request at a time for one warehouse.');
  assert.deepEqual(rowsOf(kbOf(s)), [`✅ Approve <approve:${rid}> | ❌ Reject <reject:${rid}>`, '⬅ Back <whr:back> | 🏠 Menu <act:__back__>']);
  assert.equal(queueRows().length, 1);
});

test('a name removed after the pick list was drawn: the chip says it is already removed', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  fake._store.get('Settings').find((r) => r[0] === 'WAREHOUSES_REMOVED')[1] = 'Chinos';
  settingsRepository.invalidateCache();
  await tap(bot, KRISHNA, 'whr:p:0');
  assert.equal(last(bot, KRISHNA).args.text, '➖ Remove Chinos\nℹ️ Chinos is already removed. Nothing to do.');
  assert.equal(queueRows().length, 0);
});

test('the tile tapped in a group opens nothing; a sheet-role admin\'s menu and hub never draw Remove', async () => {
  seed();
  await refresh();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse', 5, '-100123');
  const said = bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === '-100123').map((c) => String(c.args.text));
  assert.ok(said.includes(flow._internals.PRIVATE_ONLY), 'the group is told to use the private chat');
  assert.equal(sessionStore.get(KRISHNA), null, 'no session');
  assert.equal(queueRows().length, 0);

  const boss = makeBot();
  await controller.handleMessage(boss, { chat: { id: BOSS }, from: { id: BOSS, first_name: 'B' }, text: '/menu' });
  await tap(boss, BOSS, 'act:__hub__:warehouses');
  const all = screens(boss, BOSS).flatMap((c) => rowsOf(kbOf(c))).join('\n');
  assert.ok(all.length, 'something was drawn for the sheet-role admin');
  assert.doesNotMatch(all, /remove_warehouse|Remove Warehouse/);
});

test('the name lock alone: with the gate\'s twin refusal switched off, two removes of one name are still one request', async () => {
  seed({ list: 'Chinos', removed: '' });
  fake._store.get('Settings').push(['APPROVAL_TWIN_GUARD', '0', '2026-12-01T00:00:00Z']);
  settingsRepository.invalidateCache();
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse', 5);
  await tap(bot, KRISHNA, 'whr:p:0', 5);
  await tap(bot, KRISHNA, 'whr:why:m', 5);
  await tap(bot, MUSA, 'act:remove_warehouse', 6);
  await tap(bot, MUSA, 'whr:p:0', 6);
  await tap(bot, MUSA, 'whr:why:c', 6);
  await Promise.all([tap(bot, KRISHNA, 'whr:send', 5), tap(bot, MUSA, 'whr:send', 6)]);
  assert.equal(queueRows().length, 1, 'one request for one name');
  const other = queueRows()[0][1] === KRISHNA ? MUSA : KRISHNA;
  assert.match(onCard(bot, other, other === KRISHNA ? 5 : 6).args.text, /^⏳ A request for Chinos is already waiting · R-/);
});

// ── checker round: Cancel and a new reason after a lost Send ──

/** The gate's raise writes the row, then throws once (the answer was lost). */
function loseOneRaise() {
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const realRaise = gate.raise;
  let failOnce = true;
  gate.raise = async (...a) => {
    const r = await realRaise.apply(gate, a);
    if (failOnce) { failOnce = false; throw new Error('the answer was lost (test)'); }
    return r;
  };
  return () => { gate.raise = realRaise; };
}

test('❌ Cancel after a lost Send: the card names the waiting request and who can withdraw it; another admin\'s Reject does', async () => {
  seed({ list: 'Chinos', removed: '' });
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    const rid = sessionStore.get(KRISHNA).requestId;
    await tap(bot, KRISHNA, 'whr:send');
    await tap(bot, KRISHNA, 'whr:cancel');
    const s = last(bot, KRISHNA);
    const ref = `R-${rid.slice(0, 4).toUpperCase()}`;
    assert.equal(s.args.text, `❌ Cancelled here, but the request ${ref} was already sent and is waiting for approval.\nTo withdraw it, ask another admin to reject it in 🛂 Approvals → 🏭 Warehouse & labels.`);
    assert.doesNotMatch(s.args.text, /Nothing was changed/);
    assert.deepEqual(rowsOf(kbOf(s)), [`🔔 Remind approvers <apg:nudge:${rid}> | 📋 Status <apg:st:${rid}>`, '🏠 Menu <act:__back__>']);
    assert.equal(queueRows().length, 1);
    assert.equal(String(queueRows()[0][4]).toLowerCase(), 'pending');
    await tap(bot, MUSA, `reject:${rid}`, 40);
    assert.equal(String(queueRows()[0][4]).toLowerCase(), 'rejected', 'another admin\'s Reject withdraws it');
    assert.equal(cell('WAREHOUSES_REMOVED'), '', 'nothing removed');
    assert.deepEqual(bot.refused, []);
  } finally { undo(); }
});

test('❌ Cancel with no Send tried still says nothing was changed', async () => {
  seed({ list: 'Chinos', removed: '' });
  const bot = makeBot();
  await tap(bot, KRISHNA, 'act:remove_warehouse');
  await tap(bot, KRISHNA, 'whr:p:0');
  await tap(bot, KRISHNA, 'whr:why:m');
  await tap(bot, KRISHNA, 'whr:cancel');
  assert.equal(last(bot, KRISHNA).args.text, '❌ Cancelled. Nothing was changed.');
});

test('❌ Cancel after a lost restore Send: the waiting request is named, not "Nothing was changed"', async () => {
  seed();
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:rs');
    await tap(bot, KRISHNA, 'whr:rp:0');
    await tap(bot, KRISHNA, 'whr:rsend');
    await tap(bot, KRISHNA, 'whr:cancel');
    assert.match(last(bot, KRISHNA).args.text, /^❌ Cancelled here, but the request R-[0-9A-F]{4} was already sent and is waiting for approval\./);
  } finally { undo(); }
});

test('a Send again after the lost Send\'s request was rejected meanwhile: the card says so, nobody is told, nothing new is raised', async () => {
  seed({ list: 'Chinos', removed: '' });
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    const toAdmin = (who) => screens(bot, who).filter((c) => c.method === 'sendMessage' && /Chinos/.test(String(c.args.text))).length;
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    const rid = sessionStore.get(KRISHNA).requestId;
    await tap(bot, KRISHNA, 'whr:send');
    assert.match(last(bot, KRISHNA).args.text, /It is not known whether it was sent/);
    // Another admin finds it in 🛂 Approvals and rejects it before the asker taps again.
    await tap(bot, MUSA, `reject:${rid}`, 41);
    assert.equal(String(queueRows()[0][4]).toLowerCase(), 'rejected');
    const before = [toAdmin(MUSA), toAdmin(BELLO)];
    await tap(bot, KRISHNA, 'whr:send');
    const ref = `R-${rid.slice(0, 4).toUpperCase()}`;
    assert.equal(last(bot, KRISHNA).args.text, `ℹ️ ${ref} was already sent and is rejected.\n➖ Remove Chinos · Added by mistake\nNothing new was sent.`);
    assert.doesNotMatch(last(bot, KRISHNA).args.text, /for approval/);
    assert.deepEqual([toAdmin(MUSA), toAdmin(BELLO)], before, 'no admin is sent a card for a decided request');
    assert.equal(queueRows().length, 1, 'no second request');
    assert.equal(cell('WAREHOUSES_REMOVED'), '');
    assert.deepEqual(bot.refused, []);
  } finally { undo(); }
});

test('a Send that failed BEFORE anything was written: another reason may be picked, and the request carries it', async () => {
  seed({ list: 'Chinos', removed: '' });
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const realRaise = gate.raise;
  let failOnce = true;
  gate.raise = async (...a) => {
    if (failOnce) { failOnce = false; throw new Error('refused before the write (test)'); }
    return realRaise.apply(gate, a);
  };
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    assert.match(last(bot, KRISHNA).args.text, /It is not known whether it was sent/);
    assert.equal(queueRows().length, 0, 'nothing was written');
    await tap(bot, KRISHNA, 'whr:back');
    await tap(bot, KRISHNA, 'whr:why:c');
    const toast = answers(bot).pop().args.opts || {};
    assert.ok(!toast.show_alert && !toast.text, 'no alert: there is no request whose reason could stand');
    assert.match(last(bot, KRISHNA).args.text, /\nReason: Closed$/);
    await tap(bot, KRISHNA, 'whr:send');
    assert.match(last(bot, KRISHNA).args.text, /^⏳ Sent for approval · R-[0-9A-F]{4}\n➖ Remove Chinos · Closed\n/);
    assert.equal(queueRows().length, 1);
    assert.equal(JSON.parse(queueRows()[0][2]).reason, 'Closed');
    onceEach(bot);
  } finally { gate.raise = realRaise; }
});

test('after a lost Send, a new reason while the queue cannot be read: nothing changes and the alert says it could not be checked', async () => {
  seed({ list: 'Chinos', removed: '' });
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    await tap(bot, KRISHNA, 'whr:back');
    failing.add('ApprovalQueue');
    await tap(bot, KRISHNA, 'whr:why:c');
    failing.clear();
    const alert = answers(bot).pop().args.opts;
    assert.equal(alert.show_alert, true);
    assert.equal(alert.text, 'It could not be checked just now whether the earlier Send went through with the reason "Added by mistake". Tap the reason again in a minute.');
    assert.ok(alert.text.length <= 200);
    assert.match(last(bot, KRISHNA).args.text, /\nReason: Added by mistake$/);
    assert.equal(queueRows().length, 1);
  } finally { undo(); failing.clear(); }
});

test('❌ Cancel after a lost Send while the queue cannot be read: the card says it is not known, never "Nothing was changed"', async () => {
  seed({ list: 'Chinos', removed: '' });
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    failing.add('ApprovalQueue');
    await tap(bot, KRISHNA, 'whr:cancel');
    failing.clear();
    const text = last(bot, KRISHNA).args.text;
    assert.match(text, /^❌ Cancelled here\. It is not known whether the request was sent \(/);
    assert.match(text, /\nLook in 🛂 Approvals → 🏭 Warehouse & labels; if it is waiting, another admin can reject it there\.$/);
    assert.doesNotMatch(text, /Nothing was changed/);
    assert.equal(queueRows().length, 1, 'the request is in fact waiting');
  } finally { undo(); failing.clear(); }
});

test('❌ Cancel after a lost Send that another admin has approved meanwhile: the card says the request is approved', async () => {
  seed({ list: 'Chinos', removed: '' });
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    const rid = sessionStore.get(KRISHNA).requestId;
    await tap(bot, KRISHNA, 'whr:send');
    await tap(bot, MUSA, `approve:${rid}`, 42);
    assert.equal(String(queueRows()[0][4]).toLowerCase(), 'approved');
    assert.equal(cell('WAREHOUSES_REMOVED'), 'Chinos');
    await tap(bot, KRISHNA, 'whr:cancel');
    const ref = `R-${rid.slice(0, 4).toUpperCase()}`;
    assert.equal(last(bot, KRISHNA).args.text, `❌ Cancelled here. The request ${ref} was already sent and is approved.`);
    assert.equal(cell('WAREHOUSES_REMOVED'), 'Chinos', 'the Cancel undid nothing');
  } finally { undo(); }
});

test('after a lost Send, a new reason via ⬅ Back is not dropped in silence: the stored reason stays and the person is told', async () => {
  seed({ list: 'Chinos', removed: '' });
  const undo = loseOneRaise();
  try {
    const bot = makeBot();
    await tap(bot, KRISHNA, 'act:remove_warehouse');
    await tap(bot, KRISHNA, 'whr:p:0');
    await tap(bot, KRISHNA, 'whr:why:m');
    await tap(bot, KRISHNA, 'whr:send');
    await tap(bot, KRISHNA, 'whr:back');
    await tap(bot, KRISHNA, 'whr:why:c');
    const alert = answers(bot).pop().args.opts;
    assert.equal(alert.show_alert, true);
    assert.equal(alert.text, 'The request already sent carries the reason "Added by mistake". To change it, ask another admin to reject it in 🛂 Approvals, then send again.');
    assert.ok(alert.text.length <= 200, 'a tap answer holds 200 characters');
    assert.match(last(bot, KRISHNA).args.text, /\nReason: Added by mistake$/);
    await tap(bot, KRISHNA, 'whr:send');
    assert.match(last(bot, KRISHNA).args.text, /\n➖ Remove Chinos · Added by mistake\n/);
    assert.equal(queueRows().length, 1);
    onceEach(bot);
  } finally { undo(); }
});

test('after a lost Send whose request was DECIDED meanwhile, a new reason is answered with what happened, never with "ask another admin to reject it"', async () => {
  for (const decision of ['reject', 'approve']) {
    seed({ list: 'Chinos', removed: '' });
    const undo = loseOneRaise();
    try {
      const bot = makeBot();
      await tap(bot, KRISHNA, 'act:remove_warehouse');
      await tap(bot, KRISHNA, 'whr:p:0');
      await tap(bot, KRISHNA, 'whr:why:m');
      const rid = sessionStore.get(KRISHNA).requestId;
      await tap(bot, KRISHNA, 'whr:send');
      await tap(bot, MUSA, `${decision}:${rid}`, 43);
      const status = decision === 'reject' ? 'rejected' : 'approved';
      assert.equal(String(queueRows()[0][4]).toLowerCase(), status);
      await tap(bot, KRISHNA, 'whr:back');
      await tap(bot, KRISHNA, 'whr:why:c');
      const alert = answers(bot).pop().args.opts;
      const ref = `R-${rid.slice(0, 4).toUpperCase()}`;
      assert.equal(alert.show_alert, true);
      assert.equal(alert.text, decision === 'reject'
        ? `${ref} was already sent with the reason "Added by mistake" and is rejected. To ask again, tap ❌ Cancel and open ➖ Remove Warehouse again.`
        : `${ref} was already sent with the reason "Added by mistake" and is approved. Nothing more to send: tap ❌ Cancel.`);
      assert.ok(alert.text.length <= 200, 'a tap answer holds 200 characters');
      assert.match(last(bot, KRISHNA).args.text, /\nReason: Added by mistake$/, 'the card keeps the stored reason');
      assert.equal(queueRows().length, 1, 'nothing new was raised');
      assert.deepEqual(bot.refused, []);
    } finally { undo(); }
  }
});

test('the reason alert reads the status cell as the queue wrote it or as a hand left it: capitals and spaces folded, an empty cell is waiting', async () => {
  for (const [cellText, expect] of [[' Rejected ', /and is rejected\. To ask again, tap ❌ Cancel/], ['APPROVED', /and is approved\. Nothing more to send: tap ❌ Cancel\.$/], ['', /^The request already sent carries the reason "Added by mistake"\. To change it, ask another admin to reject it/]]) {
    seed({ list: 'Chinos', removed: '' });
    const undo = loseOneRaise();
    try {
      const bot = makeBot();
      await tap(bot, KRISHNA, 'act:remove_warehouse');
      await tap(bot, KRISHNA, 'whr:p:0');
      await tap(bot, KRISHNA, 'whr:why:m');
      await tap(bot, KRISHNA, 'whr:send');
      fake._store.get('ApprovalQueue')[1][4] = cellText;
      await tap(bot, KRISHNA, 'whr:back');
      await tap(bot, KRISHNA, 'whr:why:c');
      const alert = answers(bot).pop().args.opts;
      assert.equal(alert.show_alert, true);
      assert.match(alert.text, expect, `status cell ${JSON.stringify(cellText)}`);
      assert.match(last(bot, KRISHNA).args.text, /\nReason: Added by mistake$/);
    } finally { undo(); }
  }
});
