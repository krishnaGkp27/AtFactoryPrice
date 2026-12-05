'use strict';

/**
 * FIX-CATSTOCK (04-Dec-2026) — 🗂 Manage Catalog Stock → ➕ Add Catalog Stock,
 * through the REAL controller.
 *
 * For a design + size + place that had no row yet, the tool told the admin
 * "Added: 5 · New in-office total: 5" and wrote a row with NO size and ZERO
 * quantity (it handed the row over in one spelling, the writer read the
 * other). The next add could not find that row and wrote another one.
 *
 * Every design and place below is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const A = '777';
const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, design, wh) => [pkg, 'SA/1', '', design, '3', 1, 30, 'available', wh, 0, '2026-12-03', '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-03', '', '', 'Dec26', ''];
const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'];

const sheets = createFakeSheets({
  Inventory: [INV_H, inv('101', '7001', 'Store One'), inv('102', '7002', 'Office Two')],
  CatalogStock: [STOCK_H],
});
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const catalogStockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const holdings = require(path.join(SRC, 'services/catalogueHoldings'));

function reset(stock = []) {
  sheets._store.set('CatalogStock', [STOCK_H, ...stock]);
  catalogStockRepo.invalidateCache();
  sessionStore.clear(A);
}
const tap = (bot, data) => {
  const s = sessionStore.get(A);
  return controller.handleCallbackQuery(bot, cb(data, A, (s && s.flowMessageId) || 1001));
};
const lastText = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).pop().args.text;
const stockCells = () => sheets._store.get('CatalogStock').slice(1).map((r) => r.slice(0, 7));

async function add(bot, design, size, place, qty) {
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add');
  await tap(bot, `cms:adg:${design}`);
  await tap(bot, `cms:asz:${size}`);
  await tap(bot, `cms:awh:${place}`);
  await tap(bot, `cms:aqt:${qty}`);
}

test('a NEW design + size + place is saved with its size and its quantity', async () => {
  reset();
  const bot = createFakeBot();
  await add(bot, '7001', 'Big', 'Store One', 5);
  // (A design that is a plain whole number is stored as that number, as the sheet holds every row typed in the usual way.)
  assert.deepEqual(stockCells(), [[7001, 'Big', 'Store One', 5, 5, 0, 0]], 'before the fix this row was ["7001", "", "Store One", 0, 0, 0, 0]');
  assert.equal(lastText(bot),
    '✅ *Added Catalog Stock*\n\nDesign: *7001*\nSize: *Big*\nWarehouse: *Store One*\nAdded: *5*\nNew in-office total: *5*');
  // CAT-L1 — a row is found by its load too; the admin's tool keeps earlier stock ('').
  const row = await catalogStockRepo.find('7001', 'Big', 'Store One', '');
  assert.equal(row.in_office_qty, 5, 'the row can be found by its design, size and place');
});

test('adding again to the same design + size + place raises the SAME row (no second row)', async () => {
  reset();
  const bot = createFakeBot();
  await add(bot, '7001', 'Big', 'Store One', 5);
  await add(bot, '7001', 'Big', 'Store One', 10);
  assert.deepEqual(stockCells(), [[7001, 'Big', 'Store One', 15, 15, 0, 0]]);
  assert.match(lastText(bot), /^✅ \*Updated Catalog Stock\*[\s\S]*Added: \*10\*\nNew in-office total: \*15\*$/);
});

test('the other size and another place get rows of their own', async () => {
  reset();
  const bot = createFakeBot();
  await add(bot, '7001', 'Big', 'Store One', 5);
  await add(bot, '7001', 'Small', 'Store One', 20);
  await add(bot, '7002', 'Big', 'Office Two', 50);
  assert.deepEqual(stockCells(), [
    [7001, 'Big', 'Store One', 5, 5, 0, 0],
    [7001, 'Small', 'Store One', 20, 20, 0, 0],
    [7002, 'Big', 'Office Two', 50, 50, 0, 0],
  ]);
});

test('a row the old fault left behind (no size, nothing on it) does not swallow a new add, and shows no design on the catalogue list', async () => {
  reset([['7001', '', 'Store One', 0, 0, 0, 0, '']]);
  const bot = createFakeBot();
  assert.deepEqual(holdings.designs(await catalogStockRepo.getAll()), [], 'the leftover row alone lists no design');
  await add(bot, '7001', 'Big', 'Store One', 5);
  assert.deepEqual(stockCells(), [
    ['7001', '', 'Store One', 0, 0, 0, 0],
    [7001, 'Big', 'Store One', 5, 5, 0, 0],
  ]);
  const list = holdings.designs(await catalogStockRepo.getAll());
  assert.deepEqual(list.map((d) => [d.design, d.withUs, d.total]), [['7001', 5, 5]]);
});

test('a row with a size and no copies left is a real catalogue: it stays on the list', async () => {
  const list = holdings.designs([
    { design: '7003', catalog_size: 'Big', warehouse: 'Store One', in_office_qty: 0, with_customers_qty: 0, with_marketers_qty: 0 },
    { design: '7004', catalog_size: '', warehouse: 'Store One', in_office_qty: 2, with_customers_qty: 0, with_marketers_qty: 0 },
  ]);
  assert.deepEqual(list.map((d) => d.design).sort(), ['7003', '7004'], 'only a row with NO size AND nothing on it is a leftover');
});

/* ── the review of 04-Dec-2026: a sheet that could not be read ─────────── */

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
/** The CatalogStock sheet cannot be read while `fn` runs. */
async function unreadable(fn) {
  const real = sheetsClient.readRange;
  sheetsClient.readRange = async (name, ...rest) => {
    if (name === 'CatalogStock') throw new Error('The service is currently unavailable.');
    return real(name, ...rest);
  };
  catalogStockRepo.invalidateCache();
  try { return await fn(); } finally { sheetsClient.readRange = real; catalogStockRepo.invalidateCache(); }
}
const UNREAD = '⚠️ The catalogue stock could not be read right now, so nothing was changed. Try again in a minute.';

test('REVIEW: Add with the stock sheet unreadable adds NO second row for a design + size + place that has one; the quantity can be tapped again', async () => {
  reset([['7001', 'Big', 'Store One', 4, 4, 0, 0, '']]);
  const bot = createFakeBot();
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add');
  await tap(bot, 'cms:adg:7001');
  await tap(bot, 'cms:asz:Big');
  await tap(bot, 'cms:awh:Store One');
  await unreadable(() => tap(bot, 'cms:aqt:5'));
  assert.equal(lastText(bot), UNREAD);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 4, 0, 0]], 'before the fix a second row 7001 / Big / Store One = 5 was added');
  assert.ok(sessionStore.get(A), 'the add is still open');
  // The same tap once the sheet answers again raises the one row.
  await tap(bot, 'cms:aqt:5');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 9, 9, 0, 0]]);
});

test('REVIEW: ± and "set exact" with the stock sheet unreadable say so (not "not found"), change nothing, and the typed number can be sent again', async () => {
  reset([['7001', 'Big', 'Store One', 4, 4, 0, 0, '']]);
  const bot = createFakeBot();
  await unreadable(() => tap(bot, 'cms:adj:5|7001|Big|Store One'));
  assert.equal(lastText(bot), UNREAD);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 4, 0, 0]]);

  await tap(bot, 'cms:setqt|7001|Big|Store One');
  const typed = (text) => controller.handleMessage(bot, { message_id: 9001, from: { id: A, first_name: 'X' }, chat: { id: A, type: 'private' }, text });
  await unreadable(() => typed('9'));
  assert.equal(lastText(bot), `${UNREAD} Then type the number again.`);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 4, 0, 0]]);
  assert.equal(sessionStore.get(A).step, 'set_qty', 'the step is still open');
  await typed('9');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 9, 9, 0, 0]]);
});

/* ── the second review of 04-Dec-2026: a new row is sent ONCE, exactly as given ── */

test('REVIEW 2: a new row keeps its design as the text it is (0746 is not 746), so the next Add finds it and raises it', async () => {
  sheets._store.get('Inventory').push(inv('103', '0746', 'Store One'));
  require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  reset();
  const bot = createFakeBot();
  await add(bot, '0746', 'Big', 'Store One', 5);
  assert.deepEqual(stockCells(), [['0746', 'Big', 'Store One', 5, 5, 0, 0]]);
  await add(bot, '0746', 'Big', 'Store One', 2);
  assert.deepEqual(stockCells(), [['0746', 'Big', 'Store One', 7, 7, 0, 0]], 'typed into the sheet as 746 it could not be found again, and a second row was added');
});

test('REVIEW 2: a row another writer typed with doubled spaces is the same row: Add raises it, never adds one beside it', async () => {
  reset([['7001', 'Big', 'Store  One', 4, 4, 0, 0, '']]);
  const bot = createFakeBot();
  await add(bot, '7001', 'Big', 'Store One', 5);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store  One', 9, 9, 0, 0]]);
});

test('REVIEW 2: the new row is sent once. An error with the row in the sheet is "Added"; an error with no row adds nothing and keeps the step open', async () => {
  // The write answered with an error, yet the row is there.
  reset();
  const bot = createFakeBot();
  const real = sheetsClient.atomicWrite;
  let sent = 0;
  sheetsClient.atomicWrite = async (ops) => { sent += 1; await real(ops); throw new Error('The service is currently unavailable.'); };
  try { await add(bot, '7001', 'Big', 'Store One', 5); } finally { sheetsClient.atomicWrite = real; }
  assert.equal(sent, 1, 'never sent a second time on a guess');
  assert.deepEqual(stockCells(), [[7001, 'Big', 'Store One', 5, 5, 0, 0]]);
  assert.match(lastText(bot), /^✅ \*Added Catalog Stock\*/);

  // Google REFUSED the write (a quota, a request it would not take): nothing was written, and that is said as a fact.
  reset();
  const bot2 = createFakeBot();
  sheetsClient.atomicWrite = async () => { throw Object.assign(new Error('Quota exceeded for quota metric'), { code: 429 }); };
  try { await add(bot2, '7001', 'Big', 'Store One', 5); } finally { sheetsClient.atomicWrite = real; }
  assert.deepEqual(stockCells(), []);
  assert.equal(lastText(bot2), '⚠️ The catalogue stock could not be saved right now. Nothing was added. Try again in a minute.');
  assert.ok(sessionStore.get(A), 'the add is still open');
  await tap(bot2, 'cms:aqt:5');
  assert.deepEqual(stockCells(), [[7001, 'Big', 'Store One', 5, 5, 0, 0]]);
});

test('REVIEW 3: an error that does not say whether the row was written never reads "Nothing was added" (a row that lands late would be raised twice)', async () => {
  reset();
  const bot = createFakeBot();
  const real = sheetsClient.atomicWrite;
  // The connection broke; the row is not in the sheet at the moment it is looked for.
  sheetsClient.atomicWrite = async () => { throw new Error('The service is currently unavailable.'); };
  try { await add(bot, '7001', 'Big', 'Store One', 5); } finally { sheetsClient.atomicWrite = real; }
  assert.deepEqual(stockCells(), []);
  assert.equal(lastText(bot),
    '⚠️ The row was sent and the answer was not clear. The sheet does not show it right now. Open 📋 View stock in a minute BEFORE adding again: the row may still arrive.');
  assert.ok(sessionStore.get(A), 'the add is still open');
});

/* ── the third review of 04-Dec-2026: two rows of ONE design + size + place ── */

const DOUBLED = '⚠️ Nothing was changed: the CatalogStock sheet holds 7001 Big at Store One, earlier stock, in 2 rows (rows 2 and 3). Make them one row in the sheet first. Until then the bot changes neither.';
const typed = (bot, text) => controller.handleMessage(bot, { message_id: 9101, from: { id: A, first_name: 'X' }, chat: { id: A, type: 'private' }, text });
const lastRows = (bot) => {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method)).pop();
  return (((c.args.opts || {}).reply_markup || {}).inline_keyboard || []).map((r) => r.map((b) => b.callback_data));
};

test('REVIEW 3: two rows of one design + size + place (one typed with a doubled space): the list shows both, and the tool changes NEITHER, whichever is tapped', async () => {
  // Before: 📋 View stock listed both rows, and ➖ / ✏️ on the second one changed the FIRST.
  const TWO = [['7001', 'Big', 'Store One', 4, 4, 0, 0, ''], ['7001', 'Big', 'Store  One', 3, 3, 0, 0, '']];
  const same = [['7001', 'Big', 'Store One', 4, 4, 0, 0], ['7001', 'Big', 'Store  One', 3, 3, 0, 0]];
  reset(TWO);
  const bot = createFakeBot();
  await tap(bot, 'cms:list');
  // CAT-L1 — a row is named by its sheet row and a fingerprint of its key (the old `cms:edit:<d>|<s>|<p>` still works below).
  const listed = lastRows(bot).slice(0, 2).map((r) => r[0]);
  assert.equal(listed.length, 2, 'both rows are listed');
  assert.match(listed[0], /^cms:e:3:[0-9a-f]{8}$/);
  assert.match(listed[1], /^cms:e:2:[0-9a-f]{8}$/);
  // Tapped from the list, either row shows the card of neither.
  for (const data of listed) {
    await tap(bot, data);
    assert.match(lastText(bot), /^⚠️ 7001 Big · 🏭 Store {1,2}One\n\nThe CatalogStock sheet holds this design, size and place in 2 rows \(rows 2 and 3\)/);
    assert.deepEqual(lastRows(bot), [['cms:list']], 'no ± and no Set exact');
  }

  // The card of either row: no numbers of one row with buttons that change the other.
  for (const place of ['Store  One', 'Store One']) {
    await tap(bot, `cms:edit:7001|Big|${place}`);
    assert.equal(lastText(bot),
      `⚠️ 7001 Big · 🏭 ${place}\n\n`
      + 'The CatalogStock sheet holds this design, size and place in 2 rows (rows 2 and 3):\n'
      + '• row 2: 4 in office · 0 with customers · 0 with marketers\n'
      + '• row 3: 3 in office · 0 with customers · 0 with marketers\n\n'
      + 'Make them one row in the sheet first. Until then the bot changes neither.');
    assert.deepEqual(lastRows(bot), [['cms:list']], 'no ± and no Set exact');
  }

  // A button of an older card, for either spelling.
  for (const place of ['Store  One', 'Store One']) {
    await tap(bot, `cms:adj:-1|7001|Big|${place}`);
    assert.equal(lastText(bot), DOUBLED);
    await tap(bot, `cms:adj:+5|7001|Big|${place}`);
    assert.equal(lastText(bot), DOUBLED);
    assert.deepEqual(stockCells(), same);
  }

  // Set exact: the typed number changes nothing, and the step is closed with the rows named.
  await tap(bot, 'cms:setqt|7001|Big|Store  One');
  await typed(bot, '0');
  assert.equal(lastText(bot), DOUBLED);
  assert.deepEqual(stockCells(), same);
  assert.equal(sessionStore.get(A), null, 'the step is closed');

  // Add: said on the quantity screen, refused at the tap, and no third row.
  await tap(bot, 'act:manage_catalog_stock');
  await tap(bot, 'cms:add');
  await tap(bot, 'cms:adg:7001');
  await tap(bot, 'cms:asz:Big');
  await tap(bot, 'cms:awh:Store One');
  assert.match(lastText(bot), /⚠️ The sheet holds this design, size and place in 2 rows \(rows 2 and 3\)\. Nothing can be added until they are one row\.$/);
  await tap(bot, 'cms:aqt:5');
  assert.equal(lastText(bot), DOUBLED);
  assert.deepEqual(stockCells(), same);

  // Another design at the same place, and the other size, are not held up.
  await tap(bot, 'cms:adj:+5|7001|Small|Store One');
  assert.equal(lastText(bot), '⚠️ Stock entry not found.');
});

test('REVIEW 3: once the two rows are one row in the sheet, the tool works on it again', async () => {
  reset([['7001', 'Big', 'Store One', 7, 7, 0, 0, '']]);
  const bot = createFakeBot();
  await tap(bot, 'cms:adj:-1|7001|Big|Store  One');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 6, 6, 0, 0]], 'a doubled space in the button of an old card still finds the one row');
  await tap(bot, 'cms:edit:7001|Big|Store One');
  assert.match(lastText(bot), /In office: \*6\*/);
});
