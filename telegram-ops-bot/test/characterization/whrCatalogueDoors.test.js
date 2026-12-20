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
  assert.ok(sessionStore.get('777'), 'the session stays: the quantity can be sent again');
  assert.equal(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard').length, 0, 'nothing reached the sheet');
});

test('Manage Catalog Stock ➕ Add: a flow opened while the row was being written keeps its session', async () => {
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
  // The Add is waiting for the catalogue lock. The person opens another flow.
  await tap(bot, '777', 'act:supply_catalog');
  const other = sessionStore.get('777');
  assert.ok(other && other.type !== 'cms_add_flow', 'another flow is open now');
  release(); await held; await adding;
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1, 'the Add itself was written');
  assert.equal(Number(rows[0][3]), 5);
  const after = sessionStore.get('777');
  assert.ok(after, 'the other flow still has its session');
  assert.equal(after.type, other.type);
  // That flow is drawn on the message the Add's card was: it is not taken down under it.
  assert.equal(String(after.flowMessageId), '1001');
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), [], 'the card the kept session is drawn on stays');
  assert.equal(said(bot).filter((t) => /Added Catalog Stock\*\n/.test(t)).length, 1, 'the Add still says what it added');
});

test('Manage Catalog Stock ➕ Add: a NEW Add opened on the same card while the first was being written keeps its card and its session', async () => {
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
  // ⬅ Back to the design step opens a new Add (a new id) on the same message; the person chooses to type the design.
  await tap(bot, '777', 'cms:aback:design');
  await tap(bot, '777', 'cms:adtype');
  const open = sessionStore.get('777');
  assert.equal(open.step, 'design_typing');
  release(); await held; await adding;
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1, 'the first Add was written, once');
  assert.equal(Number(rows[0][3]), 5);
  const after = sessionStore.get('777');
  assert.ok(after && after.step === 'design_typing', 'the new Add is still open');
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), [], 'and its card is still on screen');
});

test('Manage Catalog Stock ➕ Add: a flow opened on ANOTHER message keeps its session, and the Add\'s own card comes down as before', async () => {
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
  // The other flow is opened from an older menu message, not from the Add's card.
  await controller.handleCallbackQuery(bot, cb('act:supply_catalog', '777', 2002));
  assert.equal(String(sessionStore.get('777').flowMessageId), '2002');
  release(); await held; await adding;
  assert.equal(String((sessionStore.get('777') || {}).flowMessageId), '2002', 'the other flow keeps its session');
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), ['1001'], 'only the Add\'s own card is taken down');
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

test('Manage Catalog Stock ➕ Add: a flow that does not record which message it is drawn on keeps the card too (it may be this one)', async () => {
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
  sessionStore.set('777', { type: 'made_up_older_flow', step: 'one' }); // an older flow: no flowMessageId
  release(); await held; await adding;
  assert.equal((sessionStore.get('777') || {}).type, 'made_up_older_flow');
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage'), []);
  assert.equal(sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard').length, 1, 'the Add was written');
  sessionStore.clear('777');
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
