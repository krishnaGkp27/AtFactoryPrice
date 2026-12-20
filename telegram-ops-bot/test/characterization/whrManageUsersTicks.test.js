'use strict';

/**
 * WH-R1 — 👥 Manage Users store ticks (adm_wu / adm_wt / adm_ws). A removal
 * never changes a person's record: a removed store the person already holds
 * is shown ticked and marked and stays in their cell unless the admin
 * unticks it; a removed store is not offered to anyone who does not hold it;
 * Save with an ADDED removed store writes nothing (strict read). With
 * nothing removed the screen and the saved cell are what they were.
 *
 * Driven through the real controller on the strict bot. Every name is made up.
 * (The Save message is Markdown and prints store names raw, as before WH-R1:
 * the names here hold no Markdown mark.)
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
const inv = (pkg, warehouse) => [
  pkg, 'SA/8000', '', '9006', '3', 1, 30, 'available', warehouse, 1500, '2026-07-27',
  '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-07-27', '', '', 'Jul26', '',
];
const STOCK = [inv('8101', 'Testhouse'), inv('8201', 'Shedwell'), inv('8301', 'Northyard')];
const USERS_HEADER = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at',
  'departments', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'];
const person = (id, name, whs) => [id, name, 'employee', '', 'branch_only', 'active', '2026-07-01', 'Sales', whs, '', '', ''];

const sheets = createFakeSheets({ Inventory: [INV_HEADER, ...STOCK] });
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
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));

function reset(removed, { holderCell = 'Testhouse,Shedwell', otherCell = 'Northyard' } = {}) {
  settingsFail = false;
  sheets._store.set('Inventory', [INV_HEADER, ...STOCK]);
  sheets._store.set('Users', [USERS_HEADER, person('5001', 'Holder One', holderCell), person('5002', 'Other Two', otherCell)]);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, '']]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  usersRepository.invalidateCache();
  sessionStore.clear('777');
}
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data, 777));
const kb = (bot) => {
  const c = bot.calls.filter((x) => (['sendMessage', 'editMessageText'].includes(x.method) && x.args.opts && x.args.opts.reply_markup)
    || x.method === 'editMessageReplyMarkup').pop();
  if (!c) return [];
  const markup = c.method === 'editMessageReplyMarkup' ? c.args.replyMarkup : c.args.opts.reply_markup;
  return (markup && markup.inline_keyboard ? markup.inline_keyboard : []).flat()
    .map((b) => `${b.text}|${b.callback_data}`).filter((b) => /\|adm_/.test(b));
};
const cellOf = (id) => (sheets._store.get('Users').find((r) => r[0] === id) || [])[8];
const said = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => c.args.text);
const toasts = (bot) => bot.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);

async function open(id) {
  const bot = telegramMarkdown.strict(createFakeBot());
  await tap(bot, `adm_wu:${id}`);
  return bot;
}

test('pinned before WH-R1: Save keeps a held store the list does not offer (a Settings-only store)', async () => {
  reset('', { holderCell: 'Testhouse,Annexe' });
  const bot = await open('5001');
  assert.deepEqual(kb(bot), ['⬜ Northyard|adm_wt:5001|Northyard', '⬜ Shedwell|adm_wt:5001|Shedwell',
    '✅ Testhouse|adm_wt:5001|Testhouse', '💾 Save|adm_ws:5001'], 'blank mark: the list of before');
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Testhouse,Annexe', 'the store not offered is written back unchanged');
});

test('blank mark: toggling and saving write what they wrote before', async () => {
  reset('');
  const bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Shedwell');
  assert.deepEqual(kb(bot), ['✅ Northyard|adm_wt:5002|Northyard', '✅ Shedwell|adm_wt:5002|Shedwell',
    '⬜ Testhouse|adm_wt:5002|Testhouse', '💾 Save|adm_ws:5002']);
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard,Shedwell');
});

test('a removed store the person holds is shown ticked and marked, last, and kept on Save', async () => {
  reset('shedwell');
  const bot = await open('5001');
  assert.deepEqual(kb(bot), ['⬜ Northyard|adm_wt:5001|Northyard', '✅ Testhouse|adm_wt:5001|Testhouse',
    '✅ Shedwell · removed|adm_wt:5001|Shedwell', '💾 Save|adm_ws:5001']);
  await tap(bot, 'adm_wt:5001|Northyard');
  assert.ok(kb(bot).includes('✅ Shedwell · removed|adm_wt:5001|Shedwell'), 'still drawn after a toggle');
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Testhouse,Shedwell,Northyard', 'never dropped silently');
});

test('unticking a held removed store drops it; it may be ticked back before Save', async () => {
  reset('Shedwell');
  let bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Shedwell');
  assert.ok(kb(bot).includes('⬜ Shedwell · removed|adm_wt:5001|Shedwell'));
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Testhouse');

  reset('Shedwell');
  bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Shedwell');
  await tap(bot, 'adm_wt:5001|Shedwell');
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Testhouse,Shedwell');
});

test('a removed store is not offered to a person who does not hold it; a stale tick tap is refused', async () => {
  reset('SHEDWELL');
  const bot = await open('5002');
  assert.deepEqual(kb(bot), ['✅ Northyard|adm_wt:5002|Northyard', '⬜ Testhouse|adm_wt:5002|Testhouse', '💾 Save|adm_ws:5002']);
  await tap(bot, 'adm_wt:5002|Shedwell');
  assert.ok(toasts(bot).includes('Shedwell was removed. It cannot be given to anyone.'));
  assert.deepEqual(sessionStore.get('777').pendingWarehouses, ['Northyard'], 'nothing ticked');
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard');
});

test('Save with a store ADDED after it was removed writes nothing', async () => {
  reset('');
  const bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Shedwell');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Shedwell', '']]);
  settingsRepository.invalidateCache();
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard', 'nothing written');
  assert.ok(said(bot).includes('⚠️ Nothing was saved: Shedwell was removed. Open the list again.'));
});

test('Save with an added store and an unreadable mark writes nothing and keeps the Save button', async () => {
  reset('');
  const bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Testhouse');
  settingsRepository.invalidateCache();
  settingsFail = true;
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard');
  assert.ok(said(bot).includes('⚠️ Nothing was saved: the warehouse list could not be checked just now. Tap 💾 Save again.'));
  assert.ok(sessionStore.get('777'), 'the session stays for Save again');
  settingsFail = false;
  settingsRepository.invalidateCache();
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard,Testhouse');
});

test('Save with nothing added writes even when the mark cannot be read', async () => {
  reset('Shedwell');
  const bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Testhouse');
  settingsRepository.invalidateCache();
  settingsFail = true;
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Shedwell');
});

// ── fix round: the assign lock (W3) and a list of removed stores only (C5) ──

const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
const tick = () => new Promise((r) => setImmediate(r));
function holdAssignLock() {
  let release;
  const gate = new Promise((r) => { release = r; });
  const held = whReg.withAssignLock(() => gate);
  return { release: async () => { release(); await held; } };
}

test('Save waits for the assign lock, and a store removed meanwhile is refused with nothing written', async () => {
  reset('');
  const bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Shedwell');
  const lock = holdAssignLock();
  const saving = tap(bot, 'adm_ws:5002');
  for (let i = 0; i < 20; i += 1) await tick();
  assert.equal(cellOf('5002'), 'Northyard', 'nothing written while the lock is held');
  assert.ok(!said(bot).some((t) => /Nothing was saved|updated/.test(t)), 'nothing decided yet');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Shedwell', '']]);
  settingsRepository.invalidateCache();
  await lock.release();
  await saving;
  assert.equal(cellOf('5002'), 'Northyard');
  assert.ok(said(bot).includes('⚠️ Nothing was saved: Shedwell was removed. Open the list again.'));
});

test('Save of a list in which every store left is removed is refused; session and Save button stay', async () => {
  reset('Shedwell');
  const bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Testhouse');
  const mark = bot.calls.length;
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Testhouse,Shedwell', 'nothing written');
  assert.ok(said(bot).includes('⚠️ Nothing was saved: every store left on this list was removed. Tick a store that is in use, or untick the removed one as well.'));
  assert.ok(sessionStore.get('777'), 'the session stays');
  assert.ok(!bot.calls.slice(mark).some((c) => c.method === 'editMessageReplyMarkup' && c.args.replyMarkup && c.args.replyMarkup.inline_keyboard.length === 0),
    'the keyboard is not taken off');
  await tap(bot, 'adm_wt:5001|Northyard');
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Shedwell,Northyard', 'corrected: a live store beside the removed one is saved');
});

test('Save of a removed store beside a live one, and of an empty list, is as before', async () => {
  reset('Shedwell');
  let bot = await open('5001');
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), 'Testhouse,Shedwell');
  assert.ok(said(bot).includes('✅ Warehouses for 5001 updated: Testhouse, Shedwell'));

  reset('Shedwell');
  bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Testhouse');
  await tap(bot, 'adm_wt:5001|Shedwell');
  await tap(bot, 'adm_ws:5001');
  assert.equal(cellOf('5001'), '');
  assert.ok(said(bot).includes('✅ Warehouses for 5001 updated: none'));
});

test('with an empty mark and nothing added: no strict read, the messages of before', async () => {
  reset('');
  const bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Testhouse');
  const strict = settingsRepository.getAllStrict;
  let strictReads = 0;
  settingsRepository.getAllStrict = async (...a) => { strictReads += 1; return strict(...a); };
  try {
    await tap(bot, 'adm_ws:5001');
  } finally { settingsRepository.getAllStrict = strict; }
  assert.equal(strictReads, 0);
  assert.equal(cellOf('5001'), 'Shedwell');
  assert.deepEqual(said(bot).slice(1), ['✅ Warehouses for 5001 updated: Shedwell'], 'after the list itself, only the saved line');
});

test('only removed stores left and the strict confirmation unreadable: nothing saved, the could-not-check words', async () => {
  reset('Shedwell');
  const bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Testhouse');
  const strict = settingsRepository.getAllStrict;
  settingsRepository.getAllStrict = async () => { throw new Error('quota'); };
  try {
    await tap(bot, 'adm_ws:5001');
  } finally { settingsRepository.getAllStrict = strict; }
  assert.equal(cellOf('5001'), 'Testhouse,Shedwell');
  assert.ok(said(bot).includes('⚠️ Nothing was saved: the warehouse list could not be checked just now. Tap 💾 Save again.'));
});

/** Every bot call first takes the assign lock itself: a call made INSIDE the lock would wait for ever. */
function lockTakingBot(bot) {
  for (const m of ['sendMessage', 'editMessageReplyMarkup', 'editMessageText', 'answerCallbackQuery', 'deleteMessage']) {
    const real = bot[m].bind(bot);
    bot[m] = async (...a) => { await whReg.withAssignLock(async () => {}); return real(...a); };
  }
  return bot;
}
async function finishes(promise, ms = 3000) {
  let timer;
  const out = await Promise.race([promise.then(() => 'done'), new Promise((r) => { timer = setTimeout(() => r('hung'), ms); })]);
  clearTimeout(timer);
  return out;
}

const kbTakenOff = (bot, from) => bot.calls.slice(from).some((c) => c.method === 'editMessageReplyMarkup'
  && c.args.replyMarkup && Array.isArray(c.args.replyMarkup.inline_keyboard) && c.args.replyMarkup.inline_keyboard.length === 0);

test('Save ends the screen after a write and after a "was removed" refusal: the keyboard is taken off and the session closed', async () => {
  reset('');
  let bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Shedwell');
  let from = bot.calls.length;
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard,Shedwell');
  assert.ok(kbTakenOff(bot, from), 'after a write the Save keyboard is gone');
  assert.equal(sessionStore.get('777'), null, 'after a write the session is closed');
  // The keyboard goes only AFTER the write: the saved line follows it.
  const order = bot.calls.slice(from).map((c) => c.method).filter((m) => m !== 'answerCallbackQuery');
  assert.deepEqual(order, ['editMessageReplyMarkup', 'sendMessage']);

  reset('');
  bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Shedwell');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Shedwell', '']]);
  settingsRepository.invalidateCache();
  from = bot.calls.length;
  await tap(bot, 'adm_ws:5002');
  assert.equal(cellOf('5002'), 'Northyard', 'nothing written');
  assert.ok(kbTakenOff(bot, from), 'after the refusal the stale list is closed');
  assert.equal(sessionStore.get('777'), null);
});

// Kept last: a Save that did call Telegram inside the lock would hold it for the rest of the file.
test('Save makes no Telegram call while it holds the assign lock (saved, refused, or unreadable)', async () => {
  reset('');
  let bot = lockTakingBot(await open('5002'));
  await tap(bot, 'adm_wt:5002|Shedwell');
  assert.equal(await finishes(tap(bot, 'adm_ws:5002')), 'done');
  assert.equal(cellOf('5002'), 'Northyard,Shedwell');
  assert.ok(said(bot).includes('✅ Warehouses for 5002 updated: Northyard, Shedwell'));

  reset('');
  bot = await open('5002');
  await tap(bot, 'adm_wt:5002|Shedwell');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Shedwell', '']]);
  settingsRepository.invalidateCache();
  assert.equal(await finishes(tap(lockTakingBot(bot), 'adm_ws:5002')), 'done');
  assert.equal(cellOf('5002'), 'Northyard');
  assert.ok(said(bot).includes('⚠️ Nothing was saved: Shedwell was removed. Open the list again.'));

  reset('Shedwell');
  bot = await open('5001');
  await tap(bot, 'adm_wt:5001|Testhouse');
  assert.equal(await finishes(tap(lockTakingBot(bot), 'adm_ws:5001')), 'done');
  assert.equal(cellOf('5001'), 'Testhouse,Shedwell');
  assert.ok(said(bot).some((t) => /every store left on this list was removed/.test(t)));
});
