'use strict';

/**
 * CAT-F2 (05-Dec-2026) — 📚 Manage Catalog Stock → ➕ Add Catalog Stock
 * through the REAL controller on fake sheets. A new design + size + place is
 * written as ONE correct CatalogStock row; adding again to the same design +
 * size + place adds to that row (one row, not two). Before CAT-F2 the new row
 * had a blank size and zero quantities, so find() never matched it and every
 * Add wrote another broken row.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, design, than, wh) => [pkg, 'IND1', '', design, '1', than, 30, 'available', wh, 1500, '2026-12-01', '', '', '', '', '', 'fabric', `BAL-${pkg}-${than}`, '2026-12-01', '', '', 'Dec26', 'TR'];

const stockRepoHeaders = require(path.join(SRC, 'repositories/catalogStockRepository')).HEADERS;
const fake = createFakeSheets({
  Inventory: [INV_H, inv('100', '9006', 1, 'Lagos'), inv('101', '44200', 1, 'Kano office')],
  CatalogStock: [stockRepoHeaders],
});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const pool = require(path.join(SRC, 'db/postgresPool'));
pool.isEnabled = () => false;
const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const ADMINS = [{ user_id: '777', name: 'Admin One', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] }];
usersRepository.getAll = async () => ADMINS;
usersRepository.findByUserId = async (id) => ADMINS.find((u) => u.user_id === String(id)) || null;

const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
async function tap(data, uid = '777', mid = 5) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, { id: `q-${data}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: mid } });
  return bot;
}
const offered = (bot) => bot.calls.flatMap((c) => kbOf(c).flat()).map((b) => b && b.callback_data);
const stockRows = () => fake._store.get('CatalogStock').slice(1);

async function addThroughTheDoor(design, size, place, qty) {
  const open = await tap('act:manage_catalog_stock');
  assert.ok(offered(open).includes('cms:add'), 'the door offers ➕ Add Catalog Stock');
  const designs = await tap('cms:add');
  assert.ok(offered(designs).includes(`cms:adg:${design}`), `design ${design} is offered`);
  const sizes = await tap(`cms:adg:${design}`);
  assert.ok(offered(sizes).includes(`cms:asz:${size}`));
  const places = await tap(`cms:asz:${size}`);
  assert.ok(offered(places).includes(`cms:awh:${place}`), `${place} is offered`);
  const qtys = await tap(`cms:awh:${place}`);
  assert.ok(offered(qtys).includes(`cms:aqt:${qty}`));
  return tap(`cms:aqt:${qty}`);
}

test('a new design + size + place is written as one correct row', async () => {
  await addThroughTheDoor('9006', 'Big', 'Lagos', 10);
  const rows = stockRows();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(0, 7), ['9006', 'Big', 'Lagos', 10, 10, 0, 0]);
  assert.match(String(rows[0][7]), /^\d{4}-\d{2}-\d{2}T/);
});

test('adding again to the same design + size + place adds to that row — one row, not two', async () => {
  await addThroughTheDoor('9006', 'Big', 'Lagos', 5);
  const rows = stockRows();
  assert.equal(rows.length, 1, 'still one row');
  assert.deepEqual(rows[0].slice(0, 7), ['9006', 'Big', 'Lagos', 15, 15, 0, 0]);
});

test('another size or place is its own row', async () => {
  await addThroughTheDoor('9006', 'Small', 'Lagos', 20);
  await addThroughTheDoor('44200', 'Big', 'Kano office', 50);
  const rows = stockRows().map((r) => r.slice(0, 7));
  assert.deepEqual(rows, [
    ['9006', 'Big', 'Lagos', 15, 15, 0, 0],
    ['9006', 'Small', 'Lagos', 20, 20, 0, 0],
    ['44200', 'Big', 'Kano office', 50, 50, 0, 0],
  ]);
});
