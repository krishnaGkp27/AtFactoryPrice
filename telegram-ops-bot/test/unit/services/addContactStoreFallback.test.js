'use strict';

/**
 * WH-R1 — the add_contact executor's store fallback (a request that names no
 * store takes the requester's single store, read at approval): a store that
 * was removed is never stamped silently; the customer is created with no
 * store (❔ Not placed yet). A live single store is stamped as before.
 *
 * Drives the real executor by request id with stubbed repositories. Every
 * name is made up.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.ADMIN_IDS = '777,888';

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

installFakeSheets(createFakeSheets({}));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const crmService = require(path.join(SRC, 'services/crmService'));
const reg = require(path.join(SRC, 'services/warehouseRegistry'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));

auditLogRepository.append = async () => {};
approvalQueueRepository.updateStatus = async () => true;
approvalQueueRepository.setStatus = async () => true;
let added = [];
crmService.addCustomer = async (c) => { added.push(c); return { status: 'created', customer: { customer_id: 'CUST-1', name: c.name } }; };
let held = [];
usersRepository.findByUserId = async () => ({ user_id: '900', name: 'Field One', warehouses: [...held] });

async function execute(requestId, aj) {
  approvalQueueRepository.getAllPending = async () => ([{ requestId, user: '900', status: 'pending', actionJSON: aj }]);
  return inventoryService.executeApprovedAction(requestId, '777');
}
const customer = { action: 'add_contact', type: 'customer', name: 'Sample Buyer', phone: '080' };

test.afterEach(() => { reg._force(null); added = []; });

test('the requester\'s single live store is stamped as before', async () => {
  reg._force(new Set());
  held = ['Northyard'];
  const res = await execute('R-A1', customer);
  assert.equal(res.ok, true);
  assert.deepEqual(added[0].stores, ['Northyard']);
});

test('the requester\'s single store removed: the customer is created with no store', async () => {
  reg._force(new Set(['NORTHYARD']));
  held = ['Northyard'];
  const res = await execute('R-A2', customer);
  assert.equal(res.ok, true);
  assert.deepEqual(added[0].stores, []);
});

test('a store the request names is not touched by the fallback', async () => {
  reg._force(new Set(['Northyard']));
  held = ['Northyard'];
  const res = await execute('R-A3', { ...customer, stores: ['Testhouse'] });
  assert.equal(res.ok, true);
  assert.deepEqual(added[0].stores, ['Testhouse']);
});
