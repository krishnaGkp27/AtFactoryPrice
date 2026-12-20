'use strict';

/**
 * WH-R1 — a removed store keeps the goods it holds, and they may still be
 * sold or sent out: the pickers that choose WHERE stock comes from keep the
 * store, its label gains ` · removed`, and its callback data is unchanged.
 * A removed store with nothing available is not listed (as today). Blank
 * mark = the labels of before, byte for byte; a Settings read that fails
 * marks nothing and hides nothing.
 *
 * Driven through the real controller on the strict bot. Every store and bale
 * is made up.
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

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const row = (pkg, than, warehouse, status = 'available') => [
  pkg, 'SA/8000', '', '9006', '3', than, 30, status, warehouse, 1500, '2026-07-27',
  status === 'sold' ? 'Sample Buyer' : '', status === 'sold' ? '2026-08-20' : '', 0, 0, '', 'fabric',
  `U-${pkg}`, '2026-07-27', '', '', 'Jul26', '',
];
const STOCK = [
  row('8101', 1, 'Lagos'), row('8101', 2, 'Lagos'),
  row('8201', 1, 'Shedwell'), row('8201', 2, 'Shedwell'),
  row('8301', 1, 'Oldhouse', 'sold'), // removed, nothing available: never listed
];

const sheets = createFakeSheets({ Inventory: [INV_HEADER, ...STOCK] });
// A Settings read that fails (the harness binds the methods when installed).
let settingsFail = false;
const realRead = sheets.readRange.bind(sheets);
sheets.readRange = async (name, ...rest) => {
  if (settingsFail && name === 'Settings') throw new Error('quota');
  return realRead(name, ...rest);
};
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
require(path.join(SRC, 'flows/transferFlow'))._internals.purposeSteps.force(false);
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));

function reset(removed) {
  settingsFail = false;
  sheets._store.set('Inventory', [INV_HEADER, ...STOCK]);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, '']]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  sessionStore.clear('777');
}
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data, 777));
const buttons = (bot) => {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method) && x.args.opts && x.args.opts.reply_markup).pop();
  return c ? c.args.opts.reply_markup.inline_keyboard.flat().map((b) => `${b.text}|${b.callback_data}`) : [];
};
const storeChips = (bot, re) => buttons(bot).filter((b) => re.test(b));

async function transferSource(removed, { fail = false } = {}) {
  reset(removed);
  settingsFail = fail;
  const bot = telegramMarkdown.strict(createFakeBot());
  await tap(bot, 'act:transfer_stock');
  return storeChips(bot, /^📦 /);
}
async function sellBale(removed, { fail = false } = {}) {
  reset(removed);
  settingsFail = fail;
  const bot = telegramMarkdown.strict(createFakeBot());
  await tap(bot, 'act:sell_bale');
  const ct = buttons(bot).find((b) => /\|sb:ct:/.test(b));
  if (ct) await tap(bot, ct.split('|')[1]);
  return storeChips(bot, /\|sb:wh:/);
}
async function sellBundles(removed, { fail = false } = {}) {
  reset(removed);
  settingsFail = fail;
  const bot = telegramMarkdown.strict(createFakeBot());
  await tap(bot, 'act:bundle_sale');
  const ct = buttons(bot).find((b) => /\|bs:ct:/.test(b));
  if (ct) await tap(bot, ct.split('|')[1]);
  return storeChips(bot, /\|bs:wh:/);
}

test('Transfer source: the removed store is listed and marked, its callback unchanged; blank = as before', async () => {
  assert.deepEqual(await transferSource(''), ['📦 Lagos|trf:wh:0', '📦 Shedwell|trf:wh:1']);
  assert.deepEqual(await transferSource('Shedwell,Oldhouse'), ['📦 Lagos|trf:wh:0', '📦 Shedwell · removed|trf:wh:1']);
  assert.deepEqual(await transferSource('Shedwell', { fail: true }), ['📦 Lagos|trf:wh:0', '📦 Shedwell|trf:wh:1'],
    'a failed read marks nothing and hides nothing');
});

test('Sell Bale: the removed store is listed and marked, sb:wh:<i> unchanged; blank = as before', async () => {
  assert.deepEqual(await sellBale(''), ['🏭 Lagos|sb:wh:0', '🏭 Shedwell|sb:wh:1']);
  assert.deepEqual(await sellBale('SHEDWELL ,Oldhouse'), ['🏭 Lagos|sb:wh:0', '🏭 Shedwell · removed|sb:wh:1']);
  assert.deepEqual(await sellBale('Shedwell', { fail: true }), ['🏭 Lagos|sb:wh:0', '🏭 Shedwell|sb:wh:1']);
});

test('Sell Bundles: the removed store is listed and marked, bs:wh:<name> unchanged; blank = as before', async () => {
  assert.deepEqual(await sellBundles(''), ['🏬 Lagos|bs:wh:Lagos', '🏬 Shedwell|bs:wh:Shedwell']);
  assert.deepEqual(await sellBundles('Shedwell,Oldhouse'), ['🏬 Lagos|bs:wh:Lagos', '🏬 Shedwell · removed|bs:wh:Shedwell']);
  assert.deepEqual(await sellBundles('Shedwell', { fail: true }), ['🏬 Lagos|bs:wh:Lagos', '🏬 Shedwell|bs:wh:Shedwell']);
});

async function supplyRequest(removed, { fail = false } = {}) {
  reset(removed);
  settingsFail = fail;
  const bot = telegramMarkdown.strict(createFakeBot());
  await tap(bot, 'act:supply_request');
  return storeChips(bot, /\|srf_wh:/);
}

test('Supply Request: the removed store chip is marked, srf_wh:<name> unchanged; blank = as before', async () => {
  const blank = await supplyRequest('');
  assert.deepEqual(blank, ['🏭 Lagos · 1B|srf_wh:Lagos', '🏭 Shedwell · 1B|srf_wh:Shedwell']);
  assert.deepEqual(await supplyRequest('shedwell,Oldhouse'), ['🏭 Lagos · 1B|srf_wh:Lagos', '🏭 Shedwell · 1B · removed|srf_wh:Shedwell']);
  assert.deepEqual(await supplyRequest('Shedwell', { fail: true }), blank, 'a failed read marks nothing and hides nothing');
});
