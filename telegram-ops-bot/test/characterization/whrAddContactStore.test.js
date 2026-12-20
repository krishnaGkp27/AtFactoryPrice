'use strict';

/**
 * WH-R1 — ➕ Add Contact's store step (the CRM tile, the typed customer line
 * and the prospect door share it) and 🏙 Change store never give a customer
 * a removed store: a one-store employee whose other store was removed is
 * stamped with the live one; an employee whose only store was removed is
 * placed later (never offered every store); an admin picks from the live
 * stores; 🏙 Change store chips keep their index when a store is removed
 * after they were drawn; a chip drawn before the removal asks
 * the store again; Submit checks the store once more (strict) and sends
 * nothing for a removed one. Nothing removed = the steps of before.
 *
 * Driven through the real controller on the strict bot. Every name is made up.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242,4343,4444';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const CUST_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const USERS_HEADER = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'];
const LOC_HEADER = ['name', 'location', 'kind', 'status', 'notes', 'updated_by', 'updated_at'];

const sheets = createFakeSheets({
  Customers: [CUST_HEADER, ['c1', 'Prospect Shop', '', '', 'Retail', 0, 0, 'COD', '', 'Active', '2026-10-12', '', '[]', 'Testhouse', '']],
  Users: [USERS_HEADER,
    ['777', 'Admin One', 'admin', '', 'full', 'active', '', 'Admin', '', '', ''],
    ['4242', 'Two Stores', 'employee', '', 'basic', 'active', '', 'Sales', 'Chinos,Testhouse', '', ''],
    ['4343', 'Only Chinos', 'employee', '', 'basic', 'active', '', 'Sales', 'Chinos', '', ''],
    ['4444', 'Only Testhouse', 'employee', '', 'basic', 'active', '', 'Sales', 'Testhouse', '', ''],
  ],
  Locations: [LOC_HEADER,
    ['Chinos', 'Kano', 'store', 'active', '', '', ''],
    ['Northyard', 'Kano', 'store', 'active', '', '', ''],
    ['Testhouse', 'Kano', 'store', 'active', '', '', ''],
  ],
});
let settingsFail = false;
const realRead = sheets.readRange.bind(sheets);
sheets.readRange = async (name, ...rest) => {
  if (settingsFail && name === 'Settings') throw new Error('quota');
  return realRead(name, ...rest);
};
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const approvalEvents = require(path.join(SRC, 'events/approvalEvents'));
const approvalGate = require(path.join(SRC, 'services/approvalGate'));

inventoryRepository.getAll = async () => [];
inventoryRepository.getWarehouses = async () => [];
inventoryRepository.getSoldRows = async () => [];
auditLogRepository.append = async () => {};
approvalEvents.notifyAdminsApprovalRequest = async () => ({ sent: 1, failed: 0 });
approvalQueueRepository.getResolved = async () => [];
let queued = [];
approvalQueueRepository.append = async (row) => { queued.push(row); return row; };
approvalQueueRepository.getAllPending = async () => queued;

const ADMIN = '777';
function reset(removed) {
  settingsFail = false;
  queued = [];
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, '']]);
  settingsRepository.invalidateCache();
  for (const u of [ADMIN, '4242', '4343', '4444']) sessionStore.clear(u);
  approvalGate._internals.recent.clear();
}
function last(bot) {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method)).pop();
  return { text: String((c && c.args.text) || ''), kb: (c && c.args.opts && c.args.opts.reply_markup) ? c.args.opts.reply_markup.inline_keyboard : [] };
}
const storeChips = (bot) => last(bot).kb.flat().filter((b) => /^acst:\d/.test(b.callback_data)).map((b) => b.text);
const said = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => c.args.text);
const base = { type: 'add_customer_flow', step: 'notes', personType: 'customer', name: 'New Shop', phone: '0801', address: '', category: 'Retail', credit_limit: 0, payment_terms: 'COD', flowMessageId: 5 };
async function toStoreStep(uid) {
  sessionStore.set(uid, { ...base });
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('acskip:notes', uid, 5));
  return bot;
}

test('blank mark: a two-store employee and an admin pick, as before', async () => {
  reset('');
  let bot = await toStoreStep('4242');
  assert.deepEqual(storeChips(bot), ['🏙 Chinos', '🏙 Testhouse']);
  bot = await toStoreStep(ADMIN);
  assert.deepEqual(storeChips(bot), ['🏙 Chinos', '🏙 Northyard', '🏙 Testhouse']);
});

test('an employee with a removed store and one live store is stamped with the live one', async () => {
  reset('chinos');
  const bot = await toStoreStep('4242');
  assert.match(last(bot).text, /✓ Store: \*Testhouse\* _\(provisional\)_/);
  await controller.handleCallbackQuery(bot, cb('acconf:1', '4242', 5));
  assert.deepEqual(queued.pop().actionJSON.stores, ['Testhouse']);
});

test('an employee whose only store was removed is placed later (never offered the whole company); an admin picks from the live stores', async () => {
  reset('Chinos');
  let bot = await toStoreStep('4343');
  assert.deepEqual(storeChips(bot), [], 'no store chips for someone else\'s region');
  assert.equal(sessionStore.get('4343').step, 'confirm');
  assert.deepEqual(sessionStore.get('4343').stores, []);
  assert.doesNotMatch(last(bot).text, /✓ Store:/);
  await controller.handleCallbackQuery(bot, cb('acconf:1', '4343', 5));
  assert.deepEqual(queued.pop().actionJSON.stores || [], [], 'raised with no store');
  bot = await toStoreStep(ADMIN);
  assert.deepEqual(storeChips(bot), ['🏙 Northyard', '🏙 Testhouse']);
});

test('a chip of a store removed since it was drawn asks the store again', async () => {
  reset('');
  const bot = await toStoreStep(ADMIN);
  assert.deepEqual(storeChips(bot), ['🏙 Chinos', '🏙 Northyard', '🏙 Testhouse']);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Chinos', '']]);
  settingsRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('acst:0', ADMIN, 5));
  assert.deepEqual(storeChips(bot), ['🏙 Northyard', '🏙 Testhouse']);
  assert.equal(sessionStore.get(ADMIN).stores, undefined);
});

test('Submit with a store removed after it was chosen sends nothing and asks the store again', async () => {
  reset('');
  const bot = await toStoreStep(ADMIN);
  await controller.handleCallbackQuery(bot, cb('acst:0', ADMIN, 5));
  assert.match(last(bot).text, /✓ Store: \*Chinos\*/);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Chinos', '']]);
  settingsRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('acconf:1', ADMIN, 5));
  assert.equal(queued.length, 0, 'nothing raised');
  assert.ok(said(bot).includes('🏙 That store was removed. Pick another one, or place later.'));
  assert.deepEqual(storeChips(bot), ['🏙 Northyard', '🏙 Testhouse']);
});

test('Submit with a store and an unreadable mark sends nothing; with no store it reads nothing', async () => {
  reset('');
  let bot = await toStoreStep('4444');
  settingsRepository.invalidateCache();
  settingsFail = true;
  await controller.handleCallbackQuery(bot, cb('acconf:1', '4444', 5));
  assert.equal(queued.length, 0);
  assert.ok(said(bot).includes('⚠️ The warehouse list could not be checked just now. Nothing was sent. Tap ✅ Submit for Approval again.'));
  assert.ok(sessionStore.get('4444'), 'the card stays for Submit again');
  settingsFail = false;
  settingsRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('acconf:1', '4444', 5));
  assert.deepEqual(queued.pop().actionJSON.stores, ['Testhouse']);

  reset('');
  bot = await toStoreStep(ADMIN);
  await controller.handleCallbackQuery(bot, cb('acst:__later__', ADMIN, 5));
  settingsFail = true;
  settingsRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('acconf:1', ADMIN, 5));
  assert.equal(queued.length, 1, 'placed later: raised with no read');
});

test('the typed customer line follows the same step', async () => {
  reset('Chinos');
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleMessage(bot, { from: { id: '4242' }, chat: { id: '4242' }, text: 'Customer Sample Ltd, 0806 256 2752, Kano' });
  assert.match(last(bot).text, /✓ Store: \*Testhouse\* _\(provisional\)_/);
});

test('🏙 Change store does not offer a removed store', async () => {
  reset('');
  let bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('cd:cs:Prospect Shop', ADMIN, 5));
  const chips = (b) => last(b).kb.flat().filter((x) => /^cd:css:/.test(x.callback_data)).map((x) => x.text);
  assert.deepEqual(chips(bot), ['🏙 Chinos', '🏙 Northyard', '🏙 Testhouse']);
  reset('Chinos');
  bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('cd:cs:Prospect Shop', ADMIN, 5));
  assert.deepEqual(chips(bot), ['🏙 Northyard', '🏙 Testhouse']);
});

test('🏙 Change store: a store removed after the chips were drawn never shifts a tap onto another store', async () => {
  reset('');
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('cd:cs:Prospect Shop', ADMIN, 5));
  const drawn = last(bot).kb.flat().filter((x) => /^cd:css:/.test(x.callback_data));
  assert.deepEqual(drawn.map((x) => x.text), ['🏙 Chinos', '🏙 Northyard', '🏙 Testhouse']);
  const tapNorthyard = drawn[1].callback_data;
  const tapChinos = drawn[0].callback_data;
  const writes = [];
  const customersRepo = require(path.join(SRC, 'repositories/customersRepository'));
  const realSet = customersRepo.setStores;
  customersRepo.setStores = async (id, stores) => { writes.push(stores); };
  try {
    sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Chinos', '']]);
    settingsRepository.invalidateCache();
    await controller.handleCallbackQuery(bot, cb(tapNorthyard, ADMIN, 5));
    assert.deepEqual(writes, [['Northyard']], 'the store under that chip at draw time');
    await controller.handleCallbackQuery(bot, cb(tapChinos, ADMIN, 5));
    assert.deepEqual(writes, [['Northyard']], 'the removed store is not written');
    const redrawn = last(bot).kb.flat().filter((x) => /^cd:css:/.test(x.callback_data));
    assert.deepEqual(redrawn.map((x) => x.text), ['🏙 Northyard', '🏙 Testhouse']);
    assert.equal(redrawn[0].callback_data, tapNorthyard, 'indexes are not renumbered');
  } finally { customersRepo.setStores = realSet; }
});
