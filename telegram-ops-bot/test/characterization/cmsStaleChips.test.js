'use strict';

/**
 * FIX-CMSSTALE — a chip of an earlier ➕ Add Catalog Stock card never writes
 * on another screen's session.
 *
 * The Add's chips (`cms:asz:` size, `cms:awh:` place, `cms:aqt:` quantity)
 * took whatever session was in the store. An old quantity chip tapped while
 * 📦 Supply Catalog was open added a CatalogStock row with NO design and NO
 * size from that screen's fields, answered `Design: undefined`, and closed
 * that screen. Now a chip acts only on an Add session that already holds
 * the fields of the steps before it; a design chip tapped while another
 * screen's session is open starts a new Add of its own; and the write
 * itself refuses a session that is not a complete Add.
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
const catalogStockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));

const A = '777';
function reset() {
  sheets._store.set('CatalogStock', STOCK());
  catalogStockRepo.invalidateCache();
  sessionStore.clear(A);
}
const fresh = () => telegramMarkdown.strict(createFakeBot());
const tap = (bot, data, mid = 1001) => controller.handleCallbackQuery(bot, cb(data, A, mid));
const typed = (bot, text) => controller.handleMessage(bot, { message_id: 50, chat: { id: A, type: 'private' }, from: { id: A }, text });
const stock = () => JSON.stringify(sheets._store.get('CatalogStock'));
const said = (bot) => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.args.text));
const drawn = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).length;
/** An Add walked to its quantity card: its chips stay on screen. */
async function addToQuantity(bot) {
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add');
  await tap(bot, 'cms:adg:7001');
  await tap(bot, 'cms:asz:Big');
  await tap(bot, 'cms:awh:Northyard');
}

test('an old quantity chip tapped while Supply Catalog is open adds nothing and leaves that screen as it was', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  await tap(bot, 'act:supply_catalog');
  await tap(bot, 'csf:wh:Northyard');
  const open = JSON.stringify(sessionStore.get(A));
  assert.match(open, /"type":"catalog_supply_flow"/);
  const before = stock();
  const shown = drawn(bot);
  await tap(bot, 'cms:aqt:5');
  assert.equal(stock(), before, 'no row was added (before: a row with no design and no size)');
  assert.equal(JSON.stringify(sessionStore.get(A)), open, 'the Supply Catalog session is untouched');
  assert.equal(drawn(bot), shown, 'nothing was drawn or said');
  assert.ok(!said(bot).some((t) => /Catalog Stock\*\n/.test(t)));
});

test('an old quantity chip adds nothing even when the other screen\'s session holds a design, a size and a place', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  // Supply Catalog walked to its own quantity step: its session now has all three fields the Add reads.
  await tap(bot, 'act:supply_catalog');
  const chipsNow = () => {
    const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method)).pop();
    return (((c.args.opts || {}).reply_markup || {}).inline_keyboard || []).flat().map((b) => b.callback_data);
  };
  await tap(bot, 'csf:wh:Testhouse');
  for (let i = 0; i < 4; i += 1) {
    const s = sessionStore.get(A);
    if (s.design && s.catalogSize && s.warehouse) break;
    const next = chipsNow().find((d) => /^csf:/.test(d) && !/^csf:(back|cancel|noop|pg|page)/.test(d));
    assert.ok(next, `a chip to go on from ${JSON.stringify(chipsNow())}`);
    await tap(bot, next);
  }
  const open = sessionStore.get(A);
  assert.equal(open.type, 'catalog_supply_flow');
  assert.ok(open.design && open.catalogSize && open.warehouse, 'the other screen holds a design, a size and a place');
  const snapshot = JSON.stringify(open);
  const before = stock();
  await tap(bot, 'cms:aqt:5');
  assert.equal(stock(), before, 'nothing was added to that design');
  assert.equal(JSON.stringify(sessionStore.get(A)), snapshot);
});

test('old size and place chips do not write on another screen\'s session, nor draw over its card', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  await tap(bot, 'act:supply_catalog');
  await tap(bot, 'csf:wh:Northyard');
  const open = JSON.stringify(sessionStore.get(A));
  const shown = drawn(bot);
  await tap(bot, 'cms:asz:Small');
  await tap(bot, 'cms:awh:Testhouse');
  await tap(bot, 'cms:aqt:__custom__');
  assert.equal(JSON.stringify(sessionStore.get(A)), open);
  assert.equal(drawn(bot), shown);
});

test('an old chip of a LATER step does nothing inside an Add that has not reached that step', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot); // an earlier Add: its size, place and quantity chips are still on screen
  await tap(bot, 'cms:aback:design'); // a new Add, at its design step: no design yet
  const open = JSON.stringify(sessionStore.get(A));
  assert.match(open, /"step":"design"/);
  const before = stock();
  await tap(bot, 'cms:aqt:5');
  await tap(bot, 'cms:awh:Testhouse');
  await tap(bot, 'cms:asz:Small');
  assert.equal(stock(), before);
  assert.equal(JSON.stringify(sessionStore.get(A)), open, 'the new Add is where it was');
  // The size chip acts once the design is chosen; the place chip only after the size.
  await tap(bot, 'cms:adg:7002');
  await tap(bot, 'cms:awh:Testhouse');
  assert.equal(sessionStore.get(A).warehouse, undefined, 'no place before the size');
  await tap(bot, 'cms:asz:Small');
  assert.equal(sessionStore.get(A).catalogSize, 'Small');
  // Design and size, no place yet: the quantity chip still does nothing.
  await tap(bot, 'cms:aqt:5');
  assert.equal(stock(), before, 'nothing is added for an Add with no place');
  assert.equal(sessionStore.get(A).quantity, undefined);
  await tap(bot, 'cms:awh:Testhouse');
  assert.equal(sessionStore.get(A).warehouse, 'Testhouse');
});

test('a design chip does nothing while another screen\'s session is open; with no session it starts an Add, as before', async () => {
  reset();
  const bot = fresh();
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add'); // the design card, with its chips
  await tap(bot, 'act:supply_catalog');
  await tap(bot, 'csf:wh:Northyard');
  const open = JSON.stringify(sessionStore.get(A));
  assert.match(open, /"type":"catalog_supply_flow"/);
  const shown = drawn(bot);
  await tap(bot, 'cms:adg:7001');
  assert.equal(JSON.stringify(sessionStore.get(A)), open, 'no design is written onto the other screen\'s session, and it is not replaced');
  assert.equal(drawn(bot), shown, 'no Add is drawn: no new card is left on screen');
  // No session at all (it ran out): the chip starts an Add, as it always has.
  sessionStore.clear(A);
  await tap(bot, 'cms:adg:7001');
  const s = sessionStore.get(A);
  assert.equal(s.type, 'cms_add_flow');
  assert.equal(s.design, '7001');
  assert.ok(s.addId);
});

test('an old ◀️ Back of an Add card does nothing while another screen\'s session is open', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot); // the Add's cards, each with its ◀️ Back, were on screen
  await tap(bot, 'act:supply_catalog');
  await tap(bot, 'csf:wh:Testhouse');
  const open = JSON.stringify(sessionStore.get(A));
  assert.match(open, /"type":"catalog_supply_flow"/);
  const shown = drawn(bot);
  for (const back of ['cms:aback:warehouse', 'cms:aback:size', 'cms:aback:design']) {
    await tap(bot, back);
    assert.equal(JSON.stringify(sessionStore.get(A)), open, `${back}: the other screen's session is as it was (before: its step was changed, or it was closed)`);
    assert.equal(drawn(bot), shown, `${back}: nothing is drawn over its card`);
  }
});

test('◀️ Back inside an Add goes where it went: place, size, and a new Add at the design step; never to a step not reached', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  const first = sessionStore.get(A).addId;
  await tap(bot, 'cms:aback:warehouse');
  assert.equal(sessionStore.get(A).step, 'warehouse');
  await tap(bot, 'cms:aback:size');
  assert.equal(sessionStore.get(A).step, 'size');
  assert.equal(sessionStore.get(A).addId, first, 'the same Add');
  await tap(bot, 'cms:aback:design');
  const fresh2 = sessionStore.get(A);
  assert.equal(fresh2.step, 'design');
  assert.notEqual(fresh2.addId, first, 'Back to the design step is a new Add');
  // The new Add has no design yet: a Back chip of the earlier cards to a later step does nothing.
  const open = JSON.stringify(fresh2);
  const shown = drawn(bot);
  await tap(bot, 'cms:aback:warehouse');
  await tap(bot, 'cms:aback:size');
  assert.equal(JSON.stringify(sessionStore.get(A)), open);
  assert.equal(drawn(bot), shown);
  // A design chosen, no size yet: Back to the place step is still a step not reached.
  await tap(bot, 'cms:adg:7002');
  const atSize = JSON.stringify(sessionStore.get(A));
  const shownAtSize = drawn(bot);
  await tap(bot, 'cms:aback:warehouse');
  assert.equal(JSON.stringify(sessionStore.get(A)), atSize);
  assert.equal(drawn(bot), shownAtSize);
  // With no session at all, ◀️ Back opens the tool's menu, as before.
  sessionStore.clear(A);
  await tap(bot, 'cms:aback:size');
  assert.equal(drawn(bot), shownAtSize + 1);
});

test('the write itself refuses a session that is not a complete Add, and says so', async () => {
  reset();
  const bot = fresh();
  // A typed quantity reaches the write for an Add that somehow lacks its size and place.
  sessionStore.set(A, { type: 'cms_add_flow', step: 'custom_qty', addId: 'made-up', design: '7001' });
  const before = stock();
  await typed(bot, '5');
  assert.equal(stock(), before);
  assert.deepEqual(said(bot).slice(-1), ['⚠️ Nothing was added: that button is from an earlier screen. Open ➕ Add Catalog Stock again.']);
  sessionStore.clear(A);
});

test('an ordinary Add is what it was: one row, the same card, the session closed', async () => {
  reset();
  const bot = fresh();
  await addToQuantity(bot);
  await tap(bot, 'cms:aqt:5');
  const rows = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(0, 7).map(String), ['7001', 'Big', 'Northyard', '5', '5', '0', '0']);
  assert.equal(said(bot).pop(), '✅ *Added Catalog Stock*\n\nDesign: *7001*\nSize: *Big*\nWarehouse: *Northyard*\nAdded: *5*\nNew in-office total: *5*');
  assert.equal(sessionStore.get(A), null);
  // And by a typed quantity, onto the row that is there now.
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add');
  await tap(bot, 'cms:adg:7001');
  await tap(bot, 'cms:asz:Big');
  await tap(bot, 'cms:awh:Northyard');
  await tap(bot, 'cms:aqt:__custom__');
  await typed(bot, '7');
  const again = sheets._store.get('CatalogStock').filter((r) => r[2] === 'Northyard');
  assert.equal(again.length, 1);
  assert.equal(Number(again[0][4]), 12, 'five and seven in the office');
  assert.match(said(bot).pop(), /^✅ \*Updated Catalog Stock\*\n\nDesign: \*7001\*\nSize: \*Big\*\nWarehouse: \*Northyard\*\nAdded: \*7\*\nNew in-office total: \*12\*$/);
});
