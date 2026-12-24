'use strict';

/**
 * WH-R1 — the arrival check (warehouseRemoval.arrivalProblem) and its hook in
 * the approval executor: an approval that would land goods at, or assign, a
 * removed store is refused; any other action passes with no Settings read.
 * Fake sheets, no credentials, no network; made-up names only.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

const fake = createFakeSheets({});
let settingsReads = 0;
let settingsFail = false;
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  if (name === 'Settings') {
    settingsReads += 1;
    if (settingsFail) throw new Error('read refused (test)');
  }
  return realRead(name, range);
};
const restoreSheets = installFakeSheets(fake);
test.after(() => restoreSheets());

const removal = require(path.join(SRC, 'services/warehouseRemoval'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));

function seed(removed) {
  fake._store.set('Settings', [['key', 'value', 'updated_at'], ['WAREHOUSES_REMOVED', removed, '2026-12-20T00:00:00Z']]);
  settingsRepository.invalidateCache();
  settingsReads = 0;
  settingsFail = false;
}

const RESTORE = '🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse';
const CASES = [
  ['receive_goods', { warehouse: 'cHinos ' }, `🔒 cHinos was removed, so nothing was received. ❌ Reject this request, or restore the warehouse first (${RESTORE}) and approve again.`],
  ['bulk_receive_goods', { warehouse: 'Chinos' }, `🔒 Chinos was removed, so nothing was received. ❌ Reject this request, or restore the warehouse first (${RESTORE}) and approve again.`],
  ['set_unit_display', { warehouse: 'Chinos' }, '🔒 Chinos was removed, so its display unit is not changed. ❌ Reject this request, or restore the warehouse first.'],
  ['add_user', { warehouses: ['Store One', 'Chinos'] }, 'Nothing was changed: Chinos was removed as a warehouse. ❌ Reject this request and add the person again without it.'],
  ['add_contact', { type: 'customer', stores: ['Chinos'] }, 'Nothing was created: the store on this request, Chinos, was removed. ❌ Reject it and add the customer again with another store, or place them later.'],
  ['catalog_return', { returnWarehouse: 'Chinos' }, 'Nothing was changed: the catalogues would return to Chinos, which was removed. ❌ Reject this return and raise it again to another place.'],
  // A blank return place falls back to each ledger row's own place, carried on the items.
  ['catalog_return', { returnWarehouse: '', returnItems: [{ ledgerId: 'L1', warehouse: 'Lagos' }, { ledgerId: 'L2', warehouse: 'chinos' }] }, 'Nothing was changed: the catalogues would return to chinos, which was removed. ❌ Reject this return and raise it again to another place.'],
  ['add_warehouse', { name: 'CHINOS' }, 'Nothing was changed: CHINOS was removed as a warehouse. ❌ Reject this request and use ↩️ Restore a removed warehouse (🏭 Warehouses → ➖ Remove Warehouse).'],
  ['rename_warehouse', { oldName: 'Store One', newName: 'Chinos' }, 'Nothing was changed: Chinos was removed as a warehouse, so nothing is renamed. ❌ Reject this request.'],
];

for (const [action, fields, words] of CASES) {
  test(`${action}: refused when it names a removed store, passes when not`, async () => {
    seed('Chinos');
    const hit = await removal.arrivalProblem({ action, ...fields });
    assert.deepEqual(hit, { message: words });
    seed('Store Two');
    assert.equal(await removal.arrivalProblem({ action, ...fields }), null);
  });
}

test('catalog_return: a return place that is filled is the only place named (the items\' places are not)', async () => {
  seed('Chinos');
  assert.equal(await removal.arrivalProblem({ action: 'catalog_return', returnWarehouse: 'Lagos', returnItems: [{ ledgerId: 'L1', warehouse: 'Chinos' }] }), null);
});

test('rename_warehouse is refused only when it names a removed store (R1)', async () => {
  seed('Chinos');
  assert.equal(await removal.arrivalProblem({ action: 'rename_warehouse', oldName: 'Store One', newName: 'Store Two' }), null);
  const out = await removal.arrivalProblem({ action: 'rename_warehouse', oldName: 'chinos', newName: 'Store Two' });
  assert.match(out.message, /^Nothing was changed: chinos was removed/);
});

test('add_contact routed to a contact or the network creates no customer: passes', async () => {
  seed('Chinos');
  assert.equal(await removal.arrivalProblem({ action: 'add_contact', type: 'customer', destination: 'contact', stores: ['Chinos'] }), null);
  assert.equal(await removal.arrivalProblem({ action: 'add_contact', type: 'customer', destination: 'network', stores: ['Chinos'] }), null);
  assert.equal(await removal.arrivalProblem({ action: 'add_contact', type: 'contact', stores: ['Chinos'] }), null);
  const routed = await removal.arrivalProblem({ action: 'add_contact', type: 'contact', destination: 'customer', stores: ['Chinos'] });
  assert.match(routed.message, /^Nothing was created: the store on this request, Chinos/);
});

test('catalog_entry names its lines at a removed place', async () => {
  seed('Chinos');
  const out = await removal.arrivalProblem({
    action: 'catalog_entry',
    counts: [{ place: 'Chinos', line: 2 }, { place: 'Store One', line: 3 }],
    holdings: [{ place: 'CHINOS', line: 5 }],
  });
  assert.equal(out.message, 'Nothing was saved: Chinos was removed (lines 2, 5). ❌ Reject this entry and send it again without those lines.');
  seed('Store Two');
  assert.equal(await removal.arrivalProblem({ action: 'catalog_entry', counts: [{ place: 'Chinos', line: 2 }] }), null);
});

for (const action of ['return_thans', 'revert_sale_bundle', 'sale_bundle', 'sell_than', 'request_payment', 'catalog_supply', 'transfer_stock']) {
  test(`${action}: no Settings read, never refused (Settings failing)`, async () => {
    seed('Chinos');
    settingsFail = true;
    assert.equal(await removal.arrivalProblem({ action, warehouse: 'Chinos', stores: ['Chinos'] }), null);
    assert.equal(settingsReads, 0);
    assert.deepEqual(removal.arrivalNames({ action, warehouse: 'Chinos' }), []);
  });
}

test('a request naming no store makes no read', async () => {
  seed('Chinos');
  settingsFail = true;
  assert.equal(await removal.arrivalProblem({ action: 'receive_goods', warehouse: '  ' }), null);
  assert.equal(await removal.arrivalProblem({ action: 'add_user', warehouses: [] }), null);
  assert.equal(settingsReads, 0);
});

test('the removed list cannot be read + receive_goods → the unreadable words', async () => {
  seed('Chinos');
  settingsFail = true;
  const out = await removal.arrivalProblem({ action: 'receive_goods', warehouse: 'Store One' });
  assert.deepEqual(out, { message: 'Nothing was changed: the list of removed warehouses could not be read just now. Tap ✅ Approve again in a minute.' });
});

test('the executor hook: an approved receive_goods into a removed store writes nothing and stays pending', async () => {
  seed('Chinos');
  const inventoryService = require(path.join(SRC, 'services/inventoryService'));
  fake._store.set('Inventory', [['h']]);
  fake._store.set('ApprovalQueue', [['h'], ['R-RCV00001', '4242', JSON.stringify({
    action: 'receive_goods', warehouse: 'Chinos', design: '9006', shade: '1',
    bales: [{ packageNo: '801', yards: 30, thanNo: 1 }],
  }), '', 'pending', '2026-12-20T08:00:00Z', '', '']]);
  const res = await inventoryService.executeApprovedAction('R-RCV00001', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /^🔒 Chinos was removed, so nothing was received/);
  assert.equal(fake._store.get('Inventory').length, 1);
  assert.equal(fake._store.get('ApprovalQueue')[1][4], 'pending');
});
