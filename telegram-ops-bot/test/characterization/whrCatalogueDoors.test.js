'use strict';

/**
 * WH-R1 — the catalogue doors and a removed place:
 *   - 📦 Supply Catalog / 📋 Loan to Marketer (books leave a place): a
 *     removed place is not offered and a one-store person whose store was
 *     removed is not taken there by itself, nor offered every other place
 *     (the card says no place of theirs is open; the guard refuses a removal
 *     while books are counted in the office there, so nothing could be
 *     handed out from it); a chip drawn before the removal draws the
 *     picker again;
 *   - ↩️ Return Catalog (books arrive): a removed place is not offered,
 *     not even as the place the books were given from; with none left the
 *     card says so; a stale chip draws the picker again;
 *   - 🗂 Manage Catalog Stock ➕ Add (a direct write): not offered, a
 *     stale chip draws the picker again, and the write itself checks the
 *     place (strict) and adds nothing for a removed one.
 * Nothing removed = the screens of before.
 *
 * Driven through the real controller on the strict bot. Every name is made up.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242,4343';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, wh) => [pkg, 'SA/1', '', '7001', '3', 1, 30, 'available', wh, 0, '2026-12-03', '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-03', '', '', 'Dec26', ''];
const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'];
const USERS_H = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'];

const sheets = createFakeSheets({
  Inventory: [INV_H, inv('101', 'Chinos'), inv('102', 'Northyard'), inv('103', 'Testhouse')],
  CatalogStock: [STOCK_H, ['7001', 'Big', 'Testhouse', 4, 4, 0, 0, '']],
  Users: [USERS_H,
    ['777', 'Admin One', 'admin', '', 'full', 'active', '', 'Admin', '', '', ''],
    ['4242', 'Only Chinos', 'employee', '', 'basic', 'active', '', 'Sales', 'Chinos', '', ''],
    ['4343', 'Two Stores', 'employee', '', 'basic', 'active', '', 'Sales', 'Chinos,Testhouse', '', ''],
  ],
});
let settingsFail = false;
const realRead = sheets.readRange.bind(sheets);
sheets.readRange = async (name, ...rest) => {
  if (settingsFail && name === 'Settings') throw new Error('quota');
  return realRead(name, ...rest);
};
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const catalogStockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));

function reset(removed) {
  settingsFail = false;
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, '']]);
  sheets._store.set('CatalogStock', [STOCK_H, ['7001', 'Big', 'Testhouse', 4, 4, 0, 0, '']]);
  settingsRepository.invalidateCache();
  catalogStockRepo.invalidateCache();
  inventoryRepository.invalidateCache();
  for (const u of ['777', '4242', '4343']) sessionStore.clear(u);
}
const tap = (bot, uid, data) => {
  const s = sessionStore.get(uid);
  return controller.handleCallbackQuery(bot, cb(data, uid, (s && s.flowMessageId) || 1001));
};
const lastShown = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).pop();
const chips = (bot, re) => {
  const c = lastShown(bot);
  const kb = c && c.args.opts && c.args.opts.reply_markup ? c.args.opts.reply_markup.inline_keyboard : [];
  return kb.flat().filter((b) => re.test(b.callback_data)).map((b) => b.text);
};
const said = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => c.args.text);
const fresh = () => telegramMarkdown.strict(createFakeBot());

test('Supply Catalog: blank mark offers what it offered; a removed place is not offered', async () => {
  reset('');
  let bot = fresh();
  await tap(bot, '4343', 'act:supply_catalog');
  assert.deepEqual(chips(bot, /^csf:wh:/), ['🏭 Chinos', '🏭 Testhouse']);
  reset('CHINOS');
  bot = fresh();
  await tap(bot, '4343', 'act:supply_catalog');
  assert.equal(sessionStore.get('4343').warehouse, 'Testhouse', 'the one live store is taken, as for a one-store person');
});

test('Supply Catalog: a one-store person whose store was removed is not taken there, and is never offered the whole company', async () => {
  reset('');
  let bot = fresh();
  await tap(bot, '4242', 'act:supply_catalog');
  assert.equal(sessionStore.get('4242').warehouse, 'Chinos', 'blank mark: taken there, as before');
  reset('Chinos');
  bot = fresh();
  await tap(bot, '4242', 'act:supply_catalog');
  assert.equal(sessionStore.get('4242').warehouse, undefined);
  assert.deepEqual(chips(bot, /^csf:wh:/), []);
  const lastCall = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  assert.match(String(lastCall.args.text), /No place of yours is open\.\nAsk an admin to give you a store in 👥 Manage Users\.$/);
  assert.ok(lastCall.args.opts.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'csf:cancel'));
});

test('Loan to Marketer: a chip of a place removed since it was drawn draws the picker again', async () => {
  reset('');
  const bot = fresh();
  await tap(bot, '4343', 'act:loan_catalog');
  assert.deepEqual(chips(bot, /^clf:wh:/), ['🏭 Chinos', '🏭 Testhouse']);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Chinos', '']]);
  settingsRepository.invalidateCache();
  await tap(bot, '4343', 'clf:wh:Chinos');
  const s = sessionStore.get('4343');
  assert.equal(s.warehouse, undefined);
  assert.equal(s.step, 'warehouse');
});

function seedReturn(uid, givenFrom) {
  sessionStore.set(uid, {
    type: 'catalog_return_flow', step: 'items', flowMessageId: 1001,
    returnRecipientType: 'customer', returnPersonName: 'Sample Buyer',
    availableReturnItems: [{ ledgerId: 'CLG-1', design: '7001', catalogSize: 'Big', quantity: 1, warehouse: givenFrom }],
    selectedItemIds: ['CLG-1'],
  });
}

test('Return Catalog: a removed place is not offered, not even as the place it was given from', async () => {
  reset('');
  let bot = fresh();
  seedReturn('777', 'Chinos');
  await tap(bot, '777', 'crf:confirm_items');
  assert.deepEqual(chips(bot, /^crf:rtwh:/), ['🏭 Chinos (original)', '🏭 Northyard', '🏭 Testhouse']);
  reset('chinos');
  bot = fresh();
  seedReturn('777', 'Chinos');
  await tap(bot, '777', 'crf:confirm_items');
  assert.deepEqual(chips(bot, /^crf:rtwh:/), ['🏭 Northyard', '🏭 Testhouse']);
  await tap(bot, '777', 'crf:rtwh:Chinos');
  assert.equal(sessionStore.get('777').returnWarehouse, undefined, 'a stale chip chooses nothing');
  assert.deepEqual(chips(bot, /^crf:rtwh:/), ['🏭 Northyard', '🏭 Testhouse']);
});

test('Return Catalog: with every place removed the card says so', async () => {
  reset('Chinos,Northyard,Testhouse');
  const bot = fresh();
  seedReturn('777', 'Chinos');
  await tap(bot, '777', 'crf:confirm_items');
  assert.equal(lastShown(bot).args.text, 'No place to return to is open. Restore one first.');
  assert.deepEqual(chips(bot, /^crf:/), ['◀️ Back', '❌ Cancel']);
});

async function cmsTo(bot, uid) {
  await tap(bot, uid, 'act:manage_catalog_stock');
  await tap(bot, uid, 'cms:add');
  await tap(bot, uid, 'cms:adg:7001');
  await tap(bot, uid, 'cms:asz:Big');
}

test('Manage Catalog Stock ➕ Add: not offered; a stale chip draws the picker again', async () => {
  reset('');
  let bot = fresh();
  await cmsTo(bot, '777');
  assert.deepEqual(chips(bot, /^cms:awh:/), ['🏭 Chinos', '🏭 Northyard', '🏭 Testhouse']);
  reset('Chinos');
  bot = fresh();
  await cmsTo(bot, '777');
  assert.deepEqual(chips(bot, /^cms:awh:/), ['🏭 Northyard', '🏭 Testhouse']);
  await tap(bot, '777', 'cms:awh:Chinos');
  assert.equal(sessionStore.get('777').warehouse, undefined);
  assert.deepEqual(chips(bot, /^cms:awh:/), ['🏭 Northyard', '🏭 Testhouse']);
});

test('Manage Catalog Stock ➕ Add: the write checks the place; a removed one or an unreadable mark adds nothing', async () => {
  reset('');
  let bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Chinos');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Chinos', '']]);
  settingsRepository.invalidateCache();
  const before = JSON.stringify(sheets._store.get('CatalogStock'));
  await tap(bot, '777', 'cms:aqt:5');
  assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), before, 'nothing written');
  assert.ok(said(bot).includes('⚠️ Nothing was added: Chinos was removed.'));

  reset('');
  bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  settingsRepository.invalidateCache();
  settingsFail = true;
  await tap(bot, '777', 'cms:aqt:5');
  assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), before);
  assert.ok(said(bot).includes('⚠️ Nothing was added: the warehouse list could not be checked just now. Try again.'));

  reset('');
  bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  await tap(bot, '777', 'cms:aqt:5');
  assert.equal(sheets._store.get('CatalogStock').length, 3, 'blank mark: added as before');
});

test('Manage Catalog Stock ➕ Add waits for the assign lock; a place removed meanwhile is refused and nothing is added', async () => {
  const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
  const tick = () => new Promise((r) => setImmediate(r));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const before = JSON.stringify(sheets._store.get('CatalogStock'));
  let release;
  const gate = new Promise((r) => { release = r; });
  const held = whReg.withAssignLock(() => gate);
  const adding = tap(bot, '777', 'cms:aqt:5');
  for (let i = 0; i < 20; i += 1) await tick();
  assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), before, 'nothing written while the lock is held');
  assert.ok(!said(bot).some((t) => /Nothing was added|Catalog Stock/.test(t)), 'nothing decided yet');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Northyard', '']]);
  settingsRepository.invalidateCache();
  release();
  await held;
  await adding;
  assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), before);
  assert.ok(said(bot).includes('⚠️ Nothing was added: Northyard was removed.'));
});

test('Manage Catalog Stock ➕ Add: two taps of the same quantity at once add ONE row', async () => {
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:5')]);
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1, 'one row for the place');
  assert.equal(Number(rows[0][3]), 5, 'five in the office, not ten');
  assert.equal(said(bot).filter((t) => /Catalog Stock/.test(t)).length, 1, 'one result card');
});

test('Manage Catalog Stock ➕ Add: the two taps send ONE message in all (the tap that is dropped says nothing)', async () => {
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const before = said(bot).length;
  await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:5')]);
  assert.equal(said(bot).length - before, 1);
  assert.ok(!said(bot).some((t) => /^⚠️ Not added/.test(t)), 'the same Submit tapped twice is not told anything');
});

test('Manage Catalog Stock ➕ Add: a tap that waited while a NEW Add was opened adds nothing and leaves the new one alone', async () => {
  const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
  const tick = () => new Promise((r) => setImmediate(r));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  // Two other holders of the lock (two removals being approved) stand between tap A and tap B.
  let rel1; let rel2;
  const g1 = whReg.withAssignLock(() => new Promise((r) => { rel1 = r; }));
  const a = tap(bot, '777', 'cms:aqt:5');
  for (let i = 0; i < 5; i += 1) await tick();
  const g2 = whReg.withAssignLock(() => new Promise((r) => { rel2 = r; }));
  const b = tap(bot, '777', 'cms:aqt:5');
  for (let i = 0; i < 10; i += 1) await tick();
  rel1(); await g1; await a;
  // Whichever of the two taps went on, the place holds five once the first holder is gone or the second is.
  // The person opens a new Add for another design while tap B still waits.
  await tap(bot, '777', 'cms:add');
  await tap(bot, '777', 'cms:adg:7002');
  const mine = sessionStore.get('777');
  assert.equal(mine.design, '7002');
  rel2(); await g2; await b;
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0][3]), 5, 'five, not ten');
  assert.equal(sessionStore.get('777').design, '7002', 'the new Add is still open');
  assert.equal(said(bot).filter((t) => /Catalog Stock\*\n/.test(t)).length, 1, 'one result card');
  assert.ok(!said(bot).some((t) => /^⚠️ Not added/.test(t)), 'tap B is the same Submit tapped twice: it is told nothing, whatever is open now');
});

test('Manage Catalog Stock ➕ Add: after an unclear write a tap already waiting sends nothing; a tap made after the warning adds', async () => {
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const realAtomic = sheetsClient.atomicWrite;
  const realFindFresh = catalogStockRepo.findFresh;
  let sent = 0; let late = null;
  // The first write answers with an error and lands a moment AFTER the bot looked for it.
  sheetsClient.atomicWrite = async (ops) => { sent += 1; if (sent === 1) { late = ops; throw new Error('socket hang up'); } return realAtomic(ops); };
  catalogStockRepo.findFresh = async (...a) => {
    const r = await realFindFresh.apply(catalogStockRepo, a);
    if (late) { const l = late; late = null; setImmediate(() => realAtomic(l)); return null; }
    return r;
  };
  try {
    await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:5')]);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  } finally { sheetsClient.atomicWrite = realAtomic; catalogStockRepo.findFresh = realFindFresh; }
  assert.equal(sent, 1, 'the row was sent once');
  catalogStockRepo.invalidateCache();
  let rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1, 'one row, not two');
  assert.equal(said(bot).filter((t) => /The row was sent and the answer was not clear/.test(t)).length, 1, 'the warning, once');
  assert.ok(!said(bot).some((t) => /Catalog Stock\*\n/.test(t)), 'no result card for a tap nobody made after the warning');
  assert.ok(!said(bot).some((t) => /^⚠️ Not added/.test(t)), 'the same Submit tapped twice is not told anything more');
  assert.ok(sessionStore.get('777'), 'the session stays: the quantity can be sent again');
  // The person reads the warning and taps again: that tap adds (the documented behaviour).
  await tap(bot, '777', 'cms:aqt:5');
  rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0][3]), 10);
});

test('Manage Catalog Stock ➕ Add: after a write that is unclear AND cannot be looked for, a tap already waiting sends nothing either', async () => {
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const realAtomic = sheetsClient.atomicWrite;
  const realFindFresh = catalogStockRepo.findFresh;
  let sent = 0; let looked = 0;
  // The first write answers with an error, and the read that looks for it fails too.
  sheetsClient.atomicWrite = async (ops) => { sent += 1; if (sent === 1) throw new Error('socket hang up'); return realAtomic(ops); };
  catalogStockRepo.findFresh = async (...a) => { looked += 1; if (looked === 1) throw new Error('quota'); return realFindFresh.apply(catalogStockRepo, a); };
  try {
    await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:5')]);
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  } finally { sheetsClient.atomicWrite = realAtomic; catalogStockRepo.findFresh = realFindFresh; }
  assert.equal(sent, 1, 'the row was sent once');
  assert.equal(said(bot).filter((t) => /the answer was not clear, and the sheet could not be read to see/.test(t)).length, 1, 'the warning, once');
  assert.ok(!said(bot).some((t) => /Catalog Stock\*\n/.test(t)), 'no result card for a tap nobody made after the warning');
  assert.ok(!said(bot).some((t) => /^⚠️ Not added/.test(t)), 'the same Submit tapped twice is not told anything more');
  assert.ok(sessionStore.get('777'), 'the session stays: the quantity can be sent again');
  assert.equal(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard').length, 0, 'nothing reached the sheet');
});

test('Manage Catalog Stock ➕ Add: when its row is written the Add ends as on the live bot, also over a screen opened meanwhile', async () => {
  // Known limit (the same on the live code): a screen opened while the row was being
  // written is closed with the Add. The Add's chips carry no mark of their Add, so a kept
  // screen would mean either a session with no card or a card with live chips.
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  const tick = () => new Promise((r) => setImmediate(r));
  for (const otherCard of [1001, 2002]) {
    reset('');
    const bot = fresh();
    await cmsTo(bot, '777');
    await tap(bot, '777', 'cms:awh:Northyard');
    let release;
    const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
    const adding = tap(bot, '777', 'cms:aqt:5');
    for (let i = 0; i < 10; i += 1) await tick();
    // The Add is waiting for the catalogue lock. The person opens another screen, on the Add's card or on another message.
    await controller.handleCallbackQuery(bot, cb('act:supply_catalog', '777', otherCard));
    assert.equal(String(sessionStore.get('777').flowMessageId), String(otherCard));
    release(); await held; await adding;
    const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
    assert.equal(rows.length, 1, 'the Add itself was written');
    assert.equal(Number(rows[0][3]), 5);
    assert.equal(sessionStore.get('777'), null, 'no session is left: never one whose card is gone');
    assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), ['1001'], 'the Add\'s card comes down, with no live chips left on it');
    assert.equal(said(bot).filter((t) => /Added Catalog Stock\*\n/.test(t)).length, 1, 'the Add says what it added');
  }
});

test('Manage Catalog Stock ➕ Add: a new Add opened while the first was being written is closed with it, and a typed line is not taken as its design', async () => {
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  const tick = () => new Promise((r) => setImmediate(r));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  let release;
  const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
  const adding = tap(bot, '777', 'cms:aqt:5');
  for (let i = 0; i < 10; i += 1) await tick();
  await tap(bot, '777', 'cms:aback:design');
  await tap(bot, '777', 'cms:adtype');
  assert.equal(sessionStore.get('777').step, 'design_typing');
  release(); await held; await adding;
  assert.equal(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard').length, 1, 'the first Add was written, once');
  assert.equal(sessionStore.get('777'), null);
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), ['1001']);
  const before = bot.calls.length;
  await controller.handleMessage(bot, { message_id: 60, chat: { id: '777', type: 'private' }, from: { id: '777' }, text: 'Stock 7001' });
  const after = bot.calls.slice(before).map((c) => String((c.args && c.args.text) || ''));
  assert.ok(!after.some((t) => /Add Catalog Stock/.test(t)), 'the typed line went to its own door, not to an Add with no card');
  assert.equal(sessionStore.get('777'), null);
});

test('Manage Catalog Stock ➕ Add: with no session left when the write finishes, the card comes down and the result is said, as before', async () => {
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  const tick = () => new Promise((r) => setImmediate(r));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  let release;
  const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
  const adding = tap(bot, '777', 'cms:aqt:5');
  for (let i = 0; i < 10; i += 1) await tick();
  sessionStore.clear('777'); // the session ran out while the row was being written
  release(); await held; await adding;
  assert.equal(sessionStore.get('777'), null);
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), ['1001']);
  assert.equal(said(bot).filter((t) => /Added Catalog Stock\*\n/.test(t)).length, 1);
});

test('Manage Catalog Stock ➕ Add: an unclear write leaves another flow\'s session exactly as it was', async () => {
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  const tick = () => new Promise((r) => setImmediate(r));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const realAtomic = sheetsClient.atomicWrite;
  const realFindFresh = catalogStockRepo.findFresh;
  sheetsClient.atomicWrite = async () => { throw new Error('socket hang up'); };
  catalogStockRepo.findFresh = async () => null;
  let release;
  const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
  try {
    const adding = tap(bot, '777', 'cms:aqt:5');
    for (let i = 0; i < 10; i += 1) await tick();
    await tap(bot, '777', 'act:supply_catalog');
    const other = JSON.stringify(sessionStore.get('777'));
    assert.doesNotMatch(other, /cms_add_flow/);
    release(); await held; await adding;
    assert.equal(JSON.stringify(sessionStore.get('777')), other, 'not re-saved, no id of the Add put on it');
    assert.equal(said(bot).filter((t) => /The row was sent and the answer was not clear/.test(t)).length, 1, 'the person is still warned');
  } finally { sheetsClient.atomicWrite = realAtomic; catalogStockRepo.findFresh = realFindFresh; }
});

// ── A tap that is not taken says so ──────────────────────────────────────────
// A Submit that had to wait and then finds its Add gone writes nothing. When it
// is a Submit that was already answered, tapped again, it says nothing (the
// tests above). Any other such tap is told, once: the live code wrote those,
// and the first form of this guard passed them over in silence (found by the
// last independent check). The words say only what is true in every case, and
// never "add it again" without looking: an earlier entry may be in the sheet.
const notAdded = (design, size, qty, place) =>
  `⚠️ Not added: ${design} · ${size} · ${qty} at ${place}. It had to wait and was not saved. Open 📋 View stock before you add it again.`;
const notAddedSaid = (bot) => said(bot).filter((t) => /^⚠️ Not added/.test(t));
const ticks = async (n = 10) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };

test('Manage Catalog Stock ➕ Add: another quantity tapped while the first is being saved is not added, and says so in plain text', async () => {
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:10')]);
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1, 'one row for the place');
  assert.equal(Number(rows[0][3]), 5, 'the first tap alone was saved: five, not fifteen');
  assert.equal(said(bot).filter((t) => /Catalog Stock\*\n/.test(t)).length, 1, 'one result card');
  assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 10, 'Northyard')]);
  const call = bot.calls.find((c) => c.method === 'sendMessage' && /^⚠️ Not added/.test(c.args.text));
  assert.ok(!(call.args.opts && call.args.opts.parse_mode), 'plain text: a design or a place may hold a Markdown character');

  // A design with an underscore: sent as Markdown, Telegram would refuse the message (the strict bot does).
  reset('');
  const bot2 = fresh();
  await tap(bot2, '777', 'act:manage_catalog_stock');
  await tap(bot2, '777', 'cms:add');
  await tap(bot2, '777', 'cms:adg:AB_1');
  await tap(bot2, '777', 'cms:asz:Big');
  await tap(bot2, '777', 'cms:awh:Northyard');
  await Promise.all([tap(bot2, '777', 'cms:aqt:5'), tap(bot2, '777', 'cms:aqt:10')]);
  assert.deepEqual(notAddedSaid(bot2), [notAdded('AB_1', 'Big', 10, 'Northyard')]);
});

test('Manage Catalog Stock ➕ Add: one answer for one entry, however often it is tapped', async () => {
  const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
  // Three taps of the same Submit: one row, one result card, nothing more.
  reset('');
  let bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  let before = said(bot).length;
  await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:5')]);
  assert.equal(Number(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard')[0][3]), 5);
  assert.equal(said(bot).length - before, 1, 'three taps, one message');

  // 5, 10 and 20, then each of them again: the 5 is saved, the 10 and the 20 are told once each,
  // and every repeated tap is an entry that was already answered.
  reset('');
  bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  before = said(bot).length;
  await Promise.all([5, 10, 20, 5, 10, 20].map((n) => tap(bot, '777', `cms:aqt:${n}`)));
  assert.equal(Number(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard')[0][3]), 5);
  assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 10, 'Northyard'), notAdded('7001', 'Big', 20, 'Northyard')], 'told once for the 10 and once for the 20, nothing for the repeated taps');
  assert.equal(said(bot).length - before, 3, 'the result card and two refusals');

  // Two taps that waited for the removal's lock while the person left: nothing is saved, and it is said ONCE.
  reset('');
  bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const stock = JSON.stringify(sheets._store.get('CatalogStock'));
  let release;
  const held = whReg.withAssignLock(() => new Promise((r) => { release = r; }));
  const a = tap(bot, '777', 'cms:aqt:5');
  const b = tap(bot, '777', 'cms:aqt:5');
  await ticks();
  sessionStore.clear('777');
  release(); await held; await a; await b;
  assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), stock, 'nothing written');
  assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 5, 'Northyard')], 'one refusal for the two taps');
});

test('Manage Catalog Stock ➕ Add: a chip of an older card tapped while two entries wait changes neither what is said nor who is told', async () => {
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  const older = (bot, data) => controller.handleCallbackQuery(bot, cb(data, '777', 900));
  // 5, then 10, then an older SIZE chip: the 10 is told, and the words name the card it was tapped on (Big).
  reset('');
  let bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  let release;
  let held = withCatalogueLock(() => new Promise((r) => { release = r; }));
  let first = tap(bot, '777', 'cms:aqt:5');
  await ticks();
  let second = tap(bot, '777', 'cms:aqt:10');
  await ticks();
  let stray = older(bot, 'cms:asz:Small');
  await ticks();
  release(); await held; await first; await second; await stray;
  assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 10, 'Northyard')], 'the words are those of the entry that was not saved');

  // 5 and 5 again, then an older DESIGN chip: the second 5 is still the first one tapped again, and is told nothing.
  reset('');
  bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  held = withCatalogueLock(() => new Promise((r) => { release = r; }));
  first = tap(bot, '777', 'cms:aqt:5');
  await ticks();
  second = tap(bot, '777', 'cms:aqt:5');
  await ticks();
  stray = older(bot, 'cms:adg:7002');
  await ticks();
  release(); await held; await first; await second; await stray;
  assert.equal(Number(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard')[0][3]), 5, 'saved once');
  assert.deepEqual(notAddedSaid(bot), [], 'the same Submit tapped twice is told nothing, whatever was tapped after it');
  assert.equal(said(bot).filter((t) => /Catalog Stock\*\n/.test(t)).length, 1, 'one result card');
});

test('Manage Catalog Stock ➕ Add: Back to another design, size or place with the SAME quantity while the first is being saved: not added, and told', async () => {
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  const cases = [
    // Back to the design step opens the Add anew (a new id). A design chip of an older card keeps the Add
    // that is open, with its size and place: then the design is the ONLY thing that differs.
    { name: 'another design after Back', steps: ['cms:aback:design', 'cms:adg:7002', 'cms:asz:Big', 'cms:awh:Northyard'], told: ['7002', 'Big', 5, 'Northyard'] },
    { name: 'another design from an older card', steps: ['cms:adg:7002', 'cms:asz:Big', 'cms:awh:Northyard'], told: ['7002', 'Big', 5, 'Northyard'] },
    { name: 'another size', steps: ['cms:aback:size', 'cms:asz:Small', 'cms:awh:Northyard'], told: ['7001', 'Small', 5, 'Northyard'] },
    { name: 'another place', steps: ['cms:aback:warehouse', 'cms:awh:Testhouse'], told: ['7001', 'Big', 5, 'Testhouse'] },
    { name: 'another place, typed', steps: ['cms:aback:warehouse', 'cms:awh:Testhouse', 'cms:aqt:__custom__'], typed: '5', told: ['7001', 'Big', 5, 'Testhouse'] },
  ];
  for (const c of cases) {
    reset('');
    const bot = fresh();
    await cmsTo(bot, '777');
    await tap(bot, '777', 'cms:awh:Northyard');
    let release;
    const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
    const adding = tap(bot, '777', 'cms:aqt:5');
    await ticks();
    for (const step of c.steps) await tap(bot, '777', step);
    const second = c.typed
      ? controller.handleMessage(bot, { message_id: 61, chat: { id: '777', type: 'private' }, from: { id: '777' }, text: c.typed })
      : tap(bot, '777', 'cms:aqt:5');
    await ticks();
    assert.deepEqual(notAddedSaid(bot), [], `${c.name}: nothing is said before the first save is over`);
    release(); await held; await adding; await second;
    const stock = sheets._store.get('CatalogStock').slice(1).map((r) => `${r[0]}/${r[1]}/${r[2]}:${Number(r[3])}`).sort();
    assert.deepEqual(stock, ['7001/Big/Northyard:5', '7001/Big/Testhouse:4'], `${c.name}: the first was saved, nothing else changed`);
    assert.deepEqual(notAddedSaid(bot), [notAdded(...c.told)], c.name);
    assert.equal(said(bot).filter((t) => /Catalog Stock\*\n/.test(t)).length, 1, `${c.name}: one result card`);
  }
});

test('Manage Catalog Stock ➕ Add: a second Add finished on another message while the first is being saved is not added and is told; its card is not touched', async () => {
  const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  const on2 = (data) => controller.handleCallbackQuery(bot, cb(data, '777', 2002));
  let release;
  const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
  const adding = tap(bot, '777', 'cms:aqt:5');
  await ticks();
  await on2('cms:add'); await on2('cms:adg:7002'); await on2('cms:asz:Small'); await on2('cms:awh:Testhouse');
  const second = on2('cms:aqt:10');
  await ticks();
  const drawn = bot.calls.length;
  release(); await held; await adding; await second;
  const stock = sheets._store.get('CatalogStock').slice(1).map((r) => `${r[0]}/${r[1]}/${r[2]}:${Number(r[3])}`).sort();
  assert.deepEqual(stock, ['7001/Big/Northyard:5', '7001/Big/Testhouse:4'], 'no row for the second Add');
  assert.deepEqual(notAddedSaid(bot), [notAdded('7002', 'Small', 10, 'Testhouse')]);
  const later = bot.calls.slice(drawn);
  assert.deepEqual(later.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), ['1001'], 'only the first Add\'s card comes down');
  assert.equal(later.filter((c) => c.method === 'editMessageText' || c.method === 'editMessageReplyMarkup').length, 0, 'no card is redrawn by the tap that was not taken');
});

test('Manage Catalog Stock ➕ Add: a tap that waited for the assign lock and found its Add closed is not added and says so; whatever is open now is left exactly as it is', async () => {
  const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
  for (const leave of ['another screen', 'nothing open']) {
    reset('');
    const bot = fresh();
    await cmsTo(bot, '777');
    await tap(bot, '777', 'cms:awh:Northyard');
    const before = JSON.stringify(sheets._store.get('CatalogStock'));
    let release;
    const held = whReg.withAssignLock(() => new Promise((r) => { release = r; }));
    const adding = tap(bot, '777', 'cms:aqt:5');
    await ticks();
    // The tap waits (a removal is being approved, or another admin is adding). The person leaves the Add.
    if (leave === 'another screen') await tap(bot, '777', 'act:supply_catalog');
    else sessionStore.clear('777');
    const open = JSON.stringify(sessionStore.get('777'));
    const drawn = bot.calls.length;
    release(); await held; await adding;
    assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), before, `${leave}: nothing written`);
    assert.equal(JSON.stringify(sessionStore.get('777')), open, `${leave}: the session in the store is as it was`);
    assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 5, 'Northyard')], leave);
    const later = bot.calls.slice(drawn);
    assert.equal(later.filter((c) => ['deleteMessage', 'editMessageText', 'editMessageReplyMarkup'].includes(c.method)).length, 0, `${leave}: no card is taken down or redrawn`);
    assert.equal(later.filter((c) => c.method === 'sendMessage').length, 1, `${leave}: one message, the refusal`);
  }
});

test('Manage Catalog Stock ➕ Add: the same values in a NEW Add are not taken for the earlier Submit tapped twice', async () => {
  const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
  reset('');
  const bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  await tap(bot, '777', 'cms:aqt:5'); // the first Add: saved
  assert.equal(sessionStore.get('777'), null);
  await cmsTo(bot, '777'); // a second Add, the same design, size, place and quantity
  await tap(bot, '777', 'cms:awh:Northyard');
  let release;
  const held = whReg.withAssignLock(() => new Promise((r) => { release = r; }));
  const adding = tap(bot, '777', 'cms:aqt:5');
  await ticks();
  sessionStore.clear('777'); // the person leaves while it waits
  release(); await held; await adding;
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(Number(rows[0][3]), 5, 'the second Add was not written');
  assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 5, 'Northyard')], 'and it is told: this is another Add, not a double tap of the first');
});

test('Manage Catalog Stock ➕ Add: after an unclear write a waiting tap of ANOTHER quantity is told once and sends nothing', async () => {
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  for (const kind of ['not seen', 'cannot be looked for']) {
    reset('');
    const bot = fresh();
    await cmsTo(bot, '777');
    await tap(bot, '777', 'cms:awh:Northyard');
    const realAtomic = sheetsClient.atomicWrite;
    const realFindFresh = catalogStockRepo.findFresh;
    let sent = 0;
    sheetsClient.atomicWrite = async () => { sent += 1; throw new Error('socket hang up'); };
    catalogStockRepo.findFresh = async () => { if (kind === 'cannot be looked for') throw new Error('quota'); return null; };
    try {
      await Promise.all([tap(bot, '777', 'cms:aqt:5'), tap(bot, '777', 'cms:aqt:10')]);
      await ticks(5);
    } finally { sheetsClient.atomicWrite = realAtomic; catalogStockRepo.findFresh = realFindFresh; }
    assert.equal(sent, 1, `${kind}: the row was sent once`);
    assert.equal(said(bot).filter((t) => /^⚠️ The row was sent/.test(t)).length, 1, `${kind}: the warning, once`);
    assert.deepEqual(notAddedSaid(bot), [notAdded('7001', 'Big', 10, 'Northyard')], kind);
    assert.ok(sessionStore.get('777'), 'the session stays');
  }
});

// Kept last: an Add that did call Telegram inside the lock would hold it for the rest of the file.
test('Manage Catalog Stock ➕ Add makes no Telegram call while it holds the assign lock (added, or refused)', async () => {
  const whReg = require(path.join(SRC, 'services/warehouseRegistry'));
  const lockTaking = (bot) => {
    for (const m of ['sendMessage', 'editMessageReplyMarkup', 'editMessageText', 'answerCallbackQuery', 'deleteMessage']) {
      const real = bot[m].bind(bot);
      bot[m] = async (...a) => { await whReg.withAssignLock(async () => {}); return real(...a); };
    }
    return bot;
  };
  const finishes = async (promise) => {
    let timer;
    const out = await Promise.race([promise.then(() => 'done'), new Promise((r) => { timer = setTimeout(() => r('hung'), 3000); })]);
    clearTimeout(timer);
    return out;
  };
  reset('');
  let bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Northyard');
  assert.equal(await finishes(tap(lockTaking(bot), '777', 'cms:aqt:5')), 'done');
  assert.equal(sheets._store.get('CatalogStock').length, 3, 'added');

  reset('');
  bot = fresh();
  await cmsTo(bot, '777');
  await tap(bot, '777', 'cms:awh:Chinos');
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Chinos', '']]);
  settingsRepository.invalidateCache();
  assert.equal(await finishes(tap(lockTaking(bot), '777', 'cms:aqt:5')), 'done');
  assert.ok(said(bot).includes('⚠️ Nothing was added: Chinos was removed.'));
  assert.equal(sheets._store.get('CatalogStock').length, 2, 'nothing added');
});
