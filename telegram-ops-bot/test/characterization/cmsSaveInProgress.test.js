'use strict';

/**
 * FIX-CMSSNAP — an ➕ Add Catalog Stock that is being saved writes what its
 * card showed when it was tapped.
 *
 * The session store hands out the session object itself, and a chip handler
 * writes onto that object before it saves. A Submit that was waiting (for
 * the catalogue lock, or for the removal's lock) still held that object, so
 * ONE tap on a design, size or place chip of an older card changed the row
 * that was then written: the person tapped 5 for Northyard and the 5 went to
 * another place, or to another design. On the code before WH-R1 the same
 * happened (shown by a probe on that code). The place that was checked
 * against the removed list was then not the place that was written.
 *
 * Driven through the real controller on the strict bot. Every name is made up.
 */

process.env.ADMIN_IDS = '777';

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
const STOCK = () => [STOCK_H, ['7001', 'Big', 'Testhouse', 4, 4, 0, 0, ''], ['7002', 'Small', 'Testhouse', 9, 9, 0, 0, '']];
const USERS_H = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'];

const sheets = createFakeSheets({
  Inventory: [INV_H, inv('102', 'Northyard'), inv('103', 'Testhouse')],
  CatalogStock: STOCK(),
  Users: [USERS_H, ['777', 'Admin One', 'admin', '', 'full', 'active', '', 'Admin', '', '', '']],
  Settings: [['Key', 'Value', 'UpdatedAt']],
});
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const catalogStockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
const whReg = require(path.join(SRC, 'services/warehouseRegistry'));

const A = '777';
function reset() {
  sheets._store.set('CatalogStock', STOCK());
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt']]);
  settingsRepository.invalidateCache();
  catalogStockRepo.invalidateCache();
  sessionStore.clear(A);
}
const fresh = () => telegramMarkdown.strict(createFakeBot());
const tap = (bot, data, mid = 1001) => controller.handleCallbackQuery(bot, cb(data, A, mid));
const ticks = async (n = 20) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const rows = () => sheets._store.get('CatalogStock').slice(1).map((r) => `${r[0]}/${r[1]}/${r[2]}:${Number(r[3])}`).sort();
const said = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.args.text));
const ADDED = '✅ *Added Catalog Stock*\n\nDesign: *7001*\nSize: *Big*\nWarehouse: *Northyard*\nAdded: *5*\nNew in-office total: *5*';
/** An Add walked to its quantity card: 7001, Big, Northyard. */
async function addToQuantity(bot) {
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add');
  await tap(bot, 'cms:adg:7001');
  await tap(bot, 'cms:asz:Big');
  await tap(bot, 'cms:awh:Northyard');
}
/** The chips of an older card (message 900): each writes one field onto the session that is open. */
const OLDER_CHIPS = [
  ['a design chip', 'cms:adg:7002'],
  ['a size chip', 'cms:asz:Small'],
  ['a place chip', 'cms:awh:Testhouse'],
  ['another quantity chip', 'cms:aqt:10'],
];

test('one tap on a chip of an older card while the row is being saved does not change what is saved', async () => {
  for (const [name, chip] of OLDER_CHIPS) {
    reset();
    const bot = fresh();
    await addToQuantity(bot);
    let release;
    const held = withCatalogueLock(() => new Promise((r) => { release = r; }));
    const adding = tap(bot, 'cms:aqt:5');
    await ticks();
    // The row is being saved (it waits for the catalogue lock). A chip of an older card is tapped.
    const stray = tap(bot, chip, 900);
    await ticks();
    release(); await held; await adding; await stray;
    assert.deepEqual(rows(), ['7001/Big/Northyard:5', '7001/Big/Testhouse:4', '7002/Small/Testhouse:9'], `${name}: the row the card showed, and no other`);
    assert.deepEqual(said(bot).filter((t) => /Catalog Stock\*\n/.test(t)), [ADDED], `${name}: the result names what was saved`);
  }
});

test('the same while the tap waits for the removal lock: the place its card showed is the place that is checked and written', async () => {
  for (const removedMeanwhile of [false, true]) {
    reset();
    const bot = fresh();
    await addToQuantity(bot);
    let release;
    const held = whReg.withAssignLock(() => new Promise((r) => { release = r; }));
    const adding = tap(bot, 'cms:aqt:5');
    await ticks();
    // The tap waits (a removal is being approved). A place chip of an older card is tapped.
    await tap(bot, 'cms:awh:Testhouse', 900);
    if (removedMeanwhile) {
      // That other place is removed before the tap goes on. The tap was for Northyard: it is added.
      sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Testhouse', '']]);
      settingsRepository.invalidateCache();
    }
    release(); await held; await adding;
    assert.deepEqual(rows(), ['7001/Big/Northyard:5', '7001/Big/Testhouse:4', '7002/Small/Testhouse:9'], `removed meanwhile: ${removedMeanwhile}`);
    assert.deepEqual(said(bot).filter((t) => /Catalog Stock\*\n|Nothing was added/.test(t)), [ADDED]);
  }
});

test('a place removed while the tap waited is still refused: the check is made on the place the card showed', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  const before = JSON.stringify(sheets._store.get('CatalogStock'));
  let release;
  const held = whReg.withAssignLock(() => new Promise((r) => { release = r; }));
  const adding = tap(bot, 'cms:aqt:5');
  await ticks();
  // The card's own place is removed while the tap waits; an older place chip then points the session elsewhere.
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', 'Northyard', '']]);
  settingsRepository.invalidateCache();
  await tap(bot, 'cms:awh:Testhouse', 900);
  release(); await held; await adding;
  assert.equal(JSON.stringify(sheets._store.get('CatalogStock')), before, 'nothing is written: not at the removed place, and not at the other one');
  assert.ok(said(bot).includes('⚠️ Nothing was added: Northyard was removed.'));
});

test('an Add nobody interrupts is what it was', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  await tap(bot, 'cms:aqt:5');
  assert.deepEqual(rows(), ['7001/Big/Northyard:5', '7001/Big/Testhouse:4', '7002/Small/Testhouse:9']);
  assert.equal(said(bot).pop(), ADDED);
  assert.equal(sessionStore.get(A), null);
  assert.deepEqual(bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => String(c.args.messageId)), ['1001']);
});
