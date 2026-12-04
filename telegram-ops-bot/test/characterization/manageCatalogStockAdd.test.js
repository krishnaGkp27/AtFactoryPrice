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
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 5, 5, 0, 0]], 'before the fix this row was ["7001", "", "Store One", 0, 0, 0, 0]');
  assert.equal(lastText(bot),
    '✅ *Added Catalog Stock*\n\nDesign: *7001*\nSize: *Big*\nWarehouse: *Store One*\nAdded: *5*\nNew in-office total: *5*');
  const row = await catalogStockRepo.find('7001', 'Big', 'Store One');
  assert.equal(row.in_office_qty, 5, 'the row can be found by its design, size and place');
});

test('adding again to the same design + size + place raises the SAME row (no second row)', async () => {
  reset();
  const bot = createFakeBot();
  await add(bot, '7001', 'Big', 'Store One', 5);
  await add(bot, '7001', 'Big', 'Store One', 10);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 15, 15, 0, 0]]);
  assert.match(lastText(bot), /^✅ \*Updated Catalog Stock\*[\s\S]*Added: \*10\*\nNew in-office total: \*15\*$/);
});

test('the other size and another place get rows of their own', async () => {
  reset();
  const bot = createFakeBot();
  await add(bot, '7001', 'Big', 'Store One', 5);
  await add(bot, '7001', 'Small', 'Store One', 20);
  await add(bot, '7002', 'Big', 'Office Two', 50);
  assert.deepEqual(stockCells(), [
    ['7001', 'Big', 'Store One', 5, 5, 0, 0],
    ['7001', 'Small', 'Store One', 20, 20, 0, 0],
    ['7002', 'Big', 'Office Two', 50, 50, 0, 0],
  ]);
});

test('a row the old fault left behind (no size, nothing on it) does not swallow a new add, and shows no design on the catalogue list', async () => {
  reset([['7001', '', 'Store One', 0, 0, 0, 0, '']]);
  const bot = createFakeBot();
  assert.deepEqual(holdings.designs(await catalogStockRepo.getAll()), [], 'the leftover row alone lists no design');
  await add(bot, '7001', 'Big', 'Store One', 5);
  assert.deepEqual(stockCells(), [
    ['7001', '', 'Store One', 0, 0, 0, 0],
    ['7001', 'Big', 'Store One', 5, 5, 0, 0],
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
