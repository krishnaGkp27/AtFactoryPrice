'use strict';

/**
 * FIX-SETLIST — a failed Settings read never rewrites a Settings list.
 *
 * Before: the executors that rewrite a CSV list in Settings (add_bank,
 * remove_bank, add_warehouse, the rename_warehouse mirror, set_unit_display)
 * read it with settingsRepository.getAll(), which answers the in-code
 * DEFAULTS when the sheet read fails — and then wrote the whole list back,
 * replacing every entry with the one new name. Pinned here: an unreadable
 * sheet writes nothing and leaves the request waiting; the read is fresh (a
 * hand edit inside the 30 s cache is kept); two approvals at once keep both
 * changes; the happy paths read as before.
 */

process.env.ADMIN_IDS = '777,888';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

// WH-R1: the removed-warehouse check of the approval executor reads Settings
// strictly; this file runs without a Settings sheet, so nothing is removed here.
const warehouseRegistryWH = require(path.join(SRC, 'services/warehouseRegistry'));
warehouseRegistryWH._force(new Set());
test.after(() => warehouseRegistryWH._force(null));

const fake = createFakeSheets({});
// Fail the next N data reads of a sheet (a transient outage). The header
// read of settingsRepository.set (A1:C1) is never failed.
const failing = new Map();
let failWith = null; // the error the next failed read throws (default: a plain refusal)
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  // Yield first, so two approvals started together really interleave
  // their read → change → write (the per-key lock is what keeps both).
  await new Promise((r) => setImmediate(r));
  const left = failing.get(name) || 0;
  if (left > 0 && range !== 'A1:C1') {
    failing.set(name, left - 1);
    throw failWith || new Error('read refused (test)');
  }
  return realRead(name, range);
};
installFakeSheets(fake);

const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const stockEngine = require(path.join(SRC, 'services/stockEngine'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));

auditLogRepository.append = async () => {};
const realGetWarehouses = inventoryRepository.getWarehouses;
const realRename = stockEngine.renameWarehouse;

let pending = [];
let marked = [];
approvalQueueRepository.getAllPending = async () => pending.map((r) => ({ ...r }));
approvalQueueRepository.updateStatus = async (id, status) => { marked.push({ id, status }); return true; };

function seed(settings) {
  fake._store.set('Settings', [
    ['key', 'value', 'updated_at'],
    ...Object.entries(settings).map(([k, v]) => [k, v, '2026-12-01T00:00:00Z']),
  ]);
  settingsRepository.invalidateCache();
  failing.clear();
  failWith = null;
  marked = [];
  inventoryRepository.getWarehouses = realGetWarehouses;
  stockEngine.renameWarehouse = realRename;
}

function queue(...rows) {
  pending = rows.map(([requestId, actionJSON]) => ({ requestId, user: '777', status: 'pending', actionJSON }));
}

/** The stored value of a Settings key, as the sheet holds it (quote stripped). */
function cell(key) {
  const rows = fake._store.get('Settings') || [];
  let v;
  rows.slice(1).forEach((r) => { if (r[0] === key) v = String(r[1]); });
  return v === undefined ? undefined : v.replace(/^'/, '');
}

const ADMIN = '888';

test('add_bank with Settings unreadable writes nothing and stays pending', async () => {
  seed({ BANK_LIST: 'GTBank,Zenith' });
  queue(['R-1', { action: 'add_bank', bank_name: 'Wema' }]);
  failing.set('Settings', 1);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /Settings sheet could not be read/);
  assert.equal(cell('BANK_LIST'), 'GTBank,Zenith', 'the list is untouched');
  assert.deepEqual(marked, [], 'the request stays waiting');
});

test('add_bank reads fresh: a hand edit inside the cache window is kept', async () => {
  seed({ BANK_LIST: 'GTBank' });
  await settingsRepository.getAll();              // warm the 30 s cache
  fake._store.get('Settings')[1][1] = 'GTBank,Zenith'; // a human edits the cell
  queue(['R-1', { action: 'add_bank', bank_name: 'Wema' }]);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, true);
  assert.equal(cell('BANK_LIST'), 'GTBank,Zenith,Wema');
});

test('remove_bank with Settings unreadable → "could not be read", nothing written', async () => {
  seed({ BANK_LIST: 'GTBank,Zenith' });
  queue(['R-1', { action: 'remove_bank', bank_name: 'Zenith' }]);
  failing.set('Settings', 1);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /could not be read/);
  assert.equal(cell('BANK_LIST'), 'GTBank,Zenith');
  assert.deepEqual(marked, []);
});

test('add_warehouse with Settings unreadable leaves WAREHOUSE_LIST untouched', async () => {
  seed({ WAREHOUSE_LIST: 'Depot One,Depot Two' });
  queue(['R-1', { action: 'add_warehouse', name: 'Depot Three' }]);
  failing.set('Settings', 1);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /Settings sheet could not be read/);
  assert.equal(cell('WAREHOUSE_LIST'), 'Depot One,Depot Two');
  assert.deepEqual(marked, []);
});

test('add_warehouse with the stock sheet unreadable is refused', async () => {
  seed({ WAREHOUSE_LIST: 'Depot One' });
  inventoryRepository.getWarehouses = async () => { throw new Error('stock read refused (test)'); };
  queue(['R-1', { action: 'add_warehouse', name: 'Depot Three' }]);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /stock sheet could not be read/);
  assert.equal(cell('WAREHOUSE_LIST'), 'Depot One');
  assert.deepEqual(marked, []);
});

test('rename_warehouse with Settings unreadable renames no stock row', async () => {
  seed({ WAREHOUSE_LIST: 'Depot One' });
  const calls = [];
  stockEngine.renameWarehouse = async (...a) => { calls.push(a); return 3; };
  queue(['R-1', { action: 'rename_warehouse', oldName: 'Depot One', newName: 'Depot Main' }]);
  failing.set('Settings', 1);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /Settings sheet could not be read/);
  assert.equal(calls.length, 0, 'Inventory column I is not touched');
  assert.equal(cell('WAREHOUSE_LIST'), 'Depot One');
  assert.deepEqual(marked, []);
});

test('rename_warehouse happy path renames and mirrors the list', async () => {
  seed({ WAREHOUSE_LIST: 'Depot One,Depot Two' });
  stockEngine.renameWarehouse = async () => 3;
  queue(['R-1', { action: 'rename_warehouse', oldName: 'depot one', newName: 'Depot Main' }]);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, true);
  assert.equal(cell('WAREHOUSE_LIST'), 'Depot Main,Depot Two');
});

test('set_unit_display with Settings unreadable leaves THAN_VISIBILITY_WAREHOUSES unchanged', async () => {
  seed({ THAN_VISIBILITY_WAREHOUSES: 'Depot One,Depot Two' });
  queue(['R-1', { action: 'set_unit_display', warehouse: 'Depot Three', mode: 'thans' }]);
  failing.set('Settings', 1);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /display unit could not be saved/);
  assert.equal(cell('THAN_VISIBILITY_WAREHOUSES'), 'Depot One,Depot Two');
  assert.deepEqual(marked, []);
});

test('set_unit_display happy path adds the store to the list', async () => {
  seed({ THAN_VISIBILITY_WAREHOUSES: 'Depot One' });
  queue(['R-1', { action: 'set_unit_display', warehouse: 'Depot Two', mode: 'thans' }]);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, true);
  assert.equal(cell('THAN_VISIBILITY_WAREHOUSES'), 'Depot One, Depot Two');
});

test('two add_warehouse approvals at once keep both names', async () => {
  seed({ WAREHOUSE_LIST: 'Depot One' });
  queue(['R-1', { action: 'add_warehouse', name: 'Depot Two' }],
    ['R-2', { action: 'add_warehouse', name: 'Depot Three' }]);
  const [a, b] = await Promise.all([
    inventoryService.executeApprovedAction('R-1', ADMIN),
    inventoryService.executeApprovedAction('R-2', ADMIN),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const list = cell('WAREHOUSE_LIST').split(',');
  assert.deepEqual(list.sort(), ['Depot One', 'Depot Three', 'Depot Two']);
});

test('happy paths unchanged: add appends, a duplicate is refused, remove drops', async () => {
  seed({ BANK_LIST: 'GTBank', WAREHOUSE_LIST: 'Depot One' });
  queue(['R-1', { action: 'add_bank', bank_name: 'Zenith' }]);
  assert.equal((await inventoryService.executeApprovedAction('R-1', ADMIN)).ok, true);
  assert.equal(cell('BANK_LIST'), 'GTBank,Zenith');

  queue(['R-2', { action: 'add_bank', bank_name: 'zenith' }]);
  const dup = await inventoryService.executeApprovedAction('R-2', ADMIN);
  assert.equal(dup.ok, false);
  assert.match(dup.message, /already exists/);

  queue(['R-3', { action: 'remove_bank', bank_name: 'GTBank' }]);
  assert.equal((await inventoryService.executeApprovedAction('R-3', ADMIN)).ok, true);
  assert.equal(cell('BANK_LIST'), 'Zenith');

  queue(['R-4', { action: 'remove_bank', bank_name: 'Nobank' }]);
  const nf = await inventoryService.executeApprovedAction('R-4', ADMIN);
  assert.equal(nf.ok, false);
  assert.match(nf.message, /not found/);

  queue(['R-5', { action: 'add_warehouse', name: 'Depot Two' }]);
  assert.equal((await inventoryService.executeApprovedAction('R-5', ADMIN)).ok, true);
  assert.equal(cell('WAREHOUSE_LIST'), 'Depot One,Depot Two');

  queue(['R-6', { action: 'add_warehouse', name: 'depot one' }]);
  const dupW = await inventoryService.executeApprovedAction('R-6', ADMIN);
  assert.equal(dupW.ok, false);
  assert.match(dupW.message, /already exists/);
});

test('two bank approvals at once keep both changes (add + add, add + remove)', async () => {
  seed({ BANK_LIST: 'GTBank,Zenith' });
  queue(['R-1', { action: 'add_bank', bank_name: 'Wema' }],
    ['R-2', { action: 'add_bank', bank_name: 'Access' }]);
  const [a, b] = await Promise.all([
    inventoryService.executeApprovedAction('R-1', ADMIN),
    inventoryService.executeApprovedAction('R-2', ADMIN),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(cell('BANK_LIST').split(',').sort(), ['Access', 'GTBank', 'Wema', 'Zenith']);

  queue(['R-3', { action: 'add_bank', bank_name: 'Polaris' }],
    ['R-4', { action: 'remove_bank', bank_name: 'GTBank' }]);
  const [c, d] = await Promise.all([
    inventoryService.executeApprovedAction('R-3', ADMIN),
    inventoryService.executeApprovedAction('R-4', ADMIN),
  ]);
  assert.equal(c.ok, true);
  assert.equal(d.ok, true);
  assert.deepEqual(cell('BANK_LIST').split(',').sort(), ['Access', 'Polaris', 'Wema', 'Zenith']);
});

test('two set_unit_display approvals at once keep both stores', async () => {
  seed({ THAN_VISIBILITY_WAREHOUSES: 'Depot One' });
  queue(['R-1', { action: 'set_unit_display', warehouse: 'Depot Two', mode: 'thans' }],
    ['R-2', { action: 'set_unit_display', warehouse: 'Depot Three', mode: 'thans' }]);
  const [a, b] = await Promise.all([
    inventoryService.executeApprovedAction('R-1', ADMIN),
    inventoryService.executeApprovedAction('R-2', ADMIN),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const list = cell('THAN_VISIBILITY_WAREHOUSES').split(',').map((s) => s.trim()).sort();
  assert.deepEqual(list, ['Depot One', 'Depot Three', 'Depot Two']);
});

test('a Settings read refused for quota says Google is rate-limiting, nothing written', async () => {
  seed({ BANK_LIST: 'GTBank' });
  queue(['R-1', { action: 'add_bank', bank_name: 'Wema' }]);
  failWith = Object.assign(new Error('Quota exceeded (test)'), { code: 'SHEETS_QUOTA' });
  failing.set('Settings', 1);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(res.ok, false);
  assert.match(res.message, /rate-limiting/);
  assert.equal(cell('BANK_LIST'), 'GTBank');
  assert.deepEqual(marked, []);
});

test('rename_warehouse: the mirror read failing AFTER the rename leaves WAREHOUSE_LIST as it was (pins today)', async () => {
  seed({ WAREHOUSE_LIST: 'Depot One,Depot Two' });
  const calls = [];
  stockEngine.renameWarehouse = async (...a) => {
    calls.push(a);
    failing.set('Settings', 1); // the next Settings read (the mirror's) fails
    return 3;
  };
  queue(['R-1', { action: 'rename_warehouse', oldName: 'Depot One', newName: 'Depot Main' }]);
  const res = await inventoryService.executeApprovedAction('R-1', ADMIN);
  assert.equal(calls.length, 1, 'the stock rows were renamed');
  assert.equal(res.ok, true, 'today the approval still succeeds');
  assert.equal(cell('WAREHOUSE_LIST'), 'Depot One,Depot Two', 'the list is not rewritten from a failed read');
  assert.equal(failing.get('Settings'), 0, 'the mirror did attempt its read');
});
