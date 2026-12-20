'use strict';

/**
 * WH-R1 — two screens of the main controller, fix round:
 *   - 🏙 Change store (cd:css) writes a customer's store directly: the mark is
 *     read STRICTLY before the write; a failed read writes nothing and says so.
 *   - 🏭 Manage Warehouses with every store removed says `No active warehouse.`
 *     (not "No warehouses registered yet"); with nothing removed it is unchanged.
 *
 * Driven through the real controller on the strict bot. Every name is made up.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242';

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
const CUSTOMER = ['c1', 'Prospect Shop', '', '', 'Retail', 0, 0, 'COD', '', 'Active', '2026-10-12', '', '[]', 'Testhouse', ''];

const sheets = createFakeSheets({
  Customers: [CUST_HEADER, CUSTOMER],
  Users: [USERS_HEADER, ['777', 'Admin One', 'admin', '', 'full', 'active', '', 'Admin', '', '', '']],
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
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));

inventoryRepository.getAll = async () => [];
inventoryRepository.getWarehouses = async () => [];
inventoryRepository.getSoldRows = async () => [];
auditLogRepository.append = async () => {};
approvalQueueRepository.getResolved = async () => [];
approvalQueueRepository.getAllPending = async () => [];

const ADMIN = '777';
function reset(removed, list = '') {
  settingsFail = false;
  sheets._store.set('Customers', [CUST_HEADER, [...CUSTOMER]]);
  const settings = [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, '']];
  if (list) settings.push(['WAREHOUSE_LIST', list, '']);
  sheets._store.set('Settings', settings);
  settingsRepository.invalidateCache();
  if (typeof customersRepository.invalidateCache === 'function') customersRepository.invalidateCache();
  sessionStore.clear(ADMIN);
}
function last(bot) {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method)).pop();
  return { text: String((c && c.args.text) || ''), kb: (c && c.args.opts && c.args.opts.reply_markup) ? c.args.opts.reply_markup.inline_keyboard : [] };
}
const said = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => c.args.text);
const storesCell = () => sheets._store.get('Customers')[1][13];

test('🏙 Change store: with the strict read failing a chip writes nothing and says so', async () => {
  reset('');
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('cd:cs:Prospect Shop', ADMIN, 5));
  const drawn = last(bot).kb.flat().filter((x) => /^cd:css:/.test(x.callback_data));
  assert.deepEqual(drawn.map((x) => x.text), ['🏙 Chinos', '🏙 Northyard', '🏙 Testhouse']);
  settingsRepository.invalidateCache();
  settingsFail = true; // a lenient read answers DEFAULTS (nothing removed); the strict one throws
  await controller.handleCallbackQuery(bot, cb(drawn[0].callback_data, ADMIN, 5));
  assert.equal(storesCell(), 'Testhouse', 'column N unchanged');
  assert.ok(said(bot).includes('Nothing was changed: the warehouse list could not be checked just now.'));
  assert.deepEqual(bot.refused || [], []);
});

test('🏙 Change store: a readable mark writes the picked store as before', async () => {
  reset('');
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('cd:cs:Prospect Shop', ADMIN, 5));
  const drawn = last(bot).kb.flat().filter((x) => /^cd:css:/.test(x.callback_data));
  await controller.handleCallbackQuery(bot, cb(drawn[1].callback_data, ADMIN, 5));
  assert.equal(storesCell(), 'Northyard');
  assert.ok(!said(bot).some((t) => /could not be checked/.test(t)));
});

test('🏭 Manage Warehouses: every store removed reads "No active warehouse."', async () => {
  reset('Chinos,Northyard', 'Chinos,Northyard');
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('act:manage_wh', ADMIN, 5));
  const t = last(bot).text;
  assert.equal(t, '🏭 *Warehouses*\n\n_No active warehouse._\n\n➖ Removed (2): Chinos · Northyard\n_Hidden where goods arrive or a store is assigned. Their sales stay in every report._');
  assert.doesNotMatch(t, /No warehouses registered yet/);
  assert.deepEqual(bot.refused || [], []);
});

test('🏭 Manage Warehouses: nothing registered and nothing removed reads as before', async () => {
  reset('', '');
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('act:manage_wh', ADMIN, 5));
  assert.equal(last(bot).text, '🏭 *Warehouses*\n\n_No warehouses registered yet._\nTap below to add one.\n');
});
