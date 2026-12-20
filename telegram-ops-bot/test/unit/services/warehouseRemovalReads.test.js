'use strict';

/**
 * WH-R1 — the guard's eight reads (warehouseRemoval.judge / readAll): each is
 * strict (a sheet that cannot be read makes the verdict "unreadable", never
 * "nothing there") and fresh (a row written between two calls is seen).
 * Fake sheets, no credentials, no network; made-up names only.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

const fake = createFakeSheets({});
const failing = new Set();
const order = [];
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  order.push(name);
  if (failing.has(name)) throw new Error(`read refused (test): ${name}`);
  return realRead(name, range);
};
const restoreSheets = installFakeSheets(fake);
test.after(() => restoreSheets());

const removal = require(path.join(SRC, 'services/warehouseRemoval'));

function reset() {
  for (const n of removal.SHEETS) fake._store.set(n, [['h']]);
  fake._store.set('Settings', [['key', 'value', 'updated_at']]);
  failing.clear();
  order.length = 0;
}
const add = (sheet, row) => fake._store.get(sheet).push(row);
/** One Inventory than row (columns A–I as inventoryRepository.parseRow reads them). */
const invRow = (pkg, wh, status = 'available') => [String(pkg), 'IND', '', '9006', '1', 1, 30, status, wh];

test('the eight sheets the guard reads are named once each', () => {
  assert.deepEqual(removal.SHEETS, ['ApprovalQueue', 'Inventory', 'CatalogStock', 'Users', 'Departments', 'Customers', 'Settings', 'PendingUsers']);
});

test('empty sheets: readable, not blocked', async () => {
  reset();
  const v = await removal.judge('Chinos');
  assert.equal(v.unreadable, false);
  assert.equal(v.blocked, false);
});

for (const sheet of ['ApprovalQueue', 'Inventory', 'CatalogStock', 'Users', 'Departments', 'Customers', 'Settings', 'PendingUsers']) {
  test(`${sheet} cannot be read → unreadable, never "nothing there"`, async () => {
    reset();
    // Prime every cache first, so a cached answer cannot hide the failure.
    await removal.judge('Chinos');
    failing.add(sheet);
    const v = await removal.judge('Chinos');
    assert.equal(v.unreadable, true, `${sheet} failure was not noticed`);
    assert.equal(v.blocked, true);
    assert.deepEqual(v.failed, [sheet]);
    assert.equal(v.facts, null);
  });
}

test('two sheets failing are both named', async () => {
  reset();
  failing.add('Users');
  failing.add('PendingUsers');
  const v = await removal.judge('Chinos');
  assert.equal(v.unreadable, true);
  assert.deepEqual([...v.failed].sort(), ['PendingUsers', 'Users']);
});

test('ApprovalQueue is read before every other sheet', async () => {
  reset();
  await removal.judge('Chinos');
  assert.equal(order[0], 'ApprovalQueue');
});

test('every read is fresh: rows written between two calls are seen', async () => {
  reset();
  const first = await removal.judge('Chinos');
  assert.equal(first.blocked, false);
  // Users: an active employee whose only store is Chinos (columns A–I).
  add('Users', ['4242', 'Musa Demo', 'employee', '', '', 'active', '', 'Sales', 'Chinos']);
  // Departments: an active department attached to Chinos (columns A–G).
  add('Departments', ['D1', 'Sales', '', 'active', '', '', 'Chinos']);
  // Customers: a live customer who buys at Chinos (column N = stores).
  add('Customers', ['C1', 'ABBA Demo', '', '', '', 0, 0, '', '', 'Active', '', '', '', 'Chinos', '']);
  // CatalogStock: two books in the office at Chinos.
  add('CatalogStock', ['9006', 'Big', 'Chinos', 2, 2, 0, 0, '']);
  // PendingUsers: a linked person pinned to Chinos (column O).
  add('PendingUsers', ['5151', '', 'Demo', '', '', 'linked', '', '', '', '', '', '', '', '', 'Chinos']);
  // Settings: a branch that lists Chinos.
  add('Settings', ['BRANCH_WAREHOUSES.lagos', 'Chinos', '']);
  const v = await removal.judge('Chinos');
  assert.equal(v.unreadable, false);
  assert.deepEqual(v.facts.onlyStore, ['Musa Demo']);
  assert.equal(v.facts.departments, 1);
  assert.equal(v.facts.customers, 1);
  assert.equal(v.facts.booksInOffice, 2);
  assert.equal(v.facts.linkedPinned, 1);
  assert.deepEqual(v.facts.branchKeys, ['BRANCH_WAREHOUSES.lagos']);
  assert.deepEqual(v.blockers.map((b) => b.code), ['books', 'only_store']);
});

test('a waiting request written between two calls is seen', async () => {
  reset();
  await removal.judge('Chinos');
  add('ApprovalQueue', ['R-AB12CD34', '4242', JSON.stringify({ action: 'receive_goods', warehouse: 'Chinos' }), '', 'pending', '2026-12-20T08:00:00Z', '', '']);
  const v = await removal.judge('Chinos');
  assert.deepEqual(v.blockers.map((b) => b.code), ['requests']);
});

test('end to end: a row on the shelf blocks; a sold row does not', async () => {
  reset();
  add('Inventory', invRow(801, 'Chinos', 'sold'));
  const sold = await removal.judge('Chinos');
  assert.equal(sold.blocked, false);
  assert.equal(sold.facts.soldRows, 1);
  add('Inventory', invRow(802, 'CHINOS ', 'available'));
  const v = await removal.judge('Chinos');
  assert.equal(v.blocked, true);
  assert.deepEqual(v.blockers[0], { code: 'shelf', line: '🔒 1B on the shelf' });
});

test('an admin of Railway ADMIN_IDS whose only store it is does not block; an employee does (the guard reads the admin list from config)', async () => {
  const config = require(path.join(SRC, 'config'));
  const keep = config.access.adminIds;
  // Users columns A–I: user_id, name, role, branch, access_level, status, created_at, department, warehouses.
  const userRow = (id, name) => [id, name, 'employee', '', 'basic', 'active', '', 'Sales', 'Chinos'];
  try {
    config.access.adminIds = ['777'];
    reset();
    add('Users', userRow('777', 'Admin Seven'));
    const admin = await removal.judge('Chinos');
    assert.equal(admin.blocked, false, 'the admin is never scoped to a store');

    reset();
    add('Users', userRow('4242', 'Emp Two'));
    const emp = await removal.judge('Chinos');
    assert.deepEqual(emp.blockers.map((b) => b.code), ['only_store']);
    assert.match(emp.blockers[0].line, /^🔒 Emp Two's only store is Chinos$/);

    // The same person, once on the admin list, no longer blocks.
    config.access.adminIds = ['777', '4242'];
    const now = await removal.judge('Chinos');
    assert.equal(now.blocked, false);
  } finally { config.access.adminIds = keep; }
});
