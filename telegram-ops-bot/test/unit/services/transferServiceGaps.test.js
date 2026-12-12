'use strict';
/**
 * TRF-25 — two rules of the transfer service that each stood alone:
 *
 *   - setExpected refuses a CLOSED transfer on its own, whoever asks;
 *   - a new customer's decision and a Send in flight never miss each other:
 *     the decision looks for waiting transfers only under the lock every
 *     Send takes ('transfer-create').
 *
 * A small in-memory queue stands in for the ApprovalQueue sheet; people,
 * stores and customers are made up; days are counted from today.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const transferService = require('../../../src/services/transferService');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const customersRepository = require('../../../src/repositories/customersRepository');
const usersRepository = require('../../../src/repositories/usersRepository');
const locationService = require('../../../src/services/locationService');
const settingsRepository = require('../../../src/repositories/settingsRepository');
const auth = require('../../../src/middlewares/auth');
const dates = require('../../../src/utils/dates');

const ADMINS = ['777'];
const LINES = [{ design: '9006', shade: '3', qty: 3 }];
const d = (n) => dates.lagosDayPlus(n);
const copy = (r) => JSON.parse(JSON.stringify(r));

function world(rows = []) {
  const store = rows.map(copy);
  const hooks = { beforeAppend: null, scans: [] };
  approvalQueueRepository.getAllPending = async () => store.filter((r) => r.status === 'pending').map(copy);
  approvalQueueRepository.getAllWithRowIndex = async () => {
    hooks.scans.push(store.map((r) => r.requestId));
    return store.map((r, i) => ({ ...copy(r), rowIndex: i + 2 }));
  };
  approvalQueueRepository.getByRequestId = async (id) => {
    const r = store.find((x) => String(x.requestId) === String(id));
    return r ? copy(r) : null;
  };
  approvalQueueRepository.append = async (rec) => {
    if (hooks.beforeAppend) await hooks.beforeAppend();
    store.push({ ...copy(rec), status: 'pending', createdAt: new Date().toISOString() });
    return rec;
  };
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const r = store.find((x) => String(x.requestId) === String(id));
    if (!r) return false;
    r.actionJSON = { ...r.actionJSON, ...patch };
    return true;
  };
  auditLogRepository.append = async () => {};
  customersRepository.getAll = async () => [];
  usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: 'Someone', warehouses: ['Lagos'] });
  locationService.allPlaces = async () => [];
  settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });
  auth.isAdmin = (id) => ADMINS.includes(String(id));
  return { store, hooks };
}

const transferRow = (requestId, status, extra = {}) => ({
  requestId, user: '4242', status, createdAt: new Date().toISOString(),
  actionJSON: {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines: LINES, dispatcher: 'd1', receiver: 'r1',
    stage: 'requested', purpose: { code: 'stock' }, expectedOn: d(3), ...extra,
  },
});

test('setExpected refuses a closed transfer with its own words, for an admin as for the person who raised it', async () => {
  for (const status of ['approved', 'rejected']) {
    const w = world([transferRow('TR-CLOSED', status)]);
    for (const who of ['777', '4242']) {
      const res = await transferService.setExpected('TR-CLOSED', who, d(5));
      assert.deepEqual(res, { ok: false, message: 'This transfer is closed: its date can no longer be moved.' }, `${status} · ${who}`);
    }
    assert.equal(w.store[0].actionJSON.expectedOn, d(3), 'nothing was written');
  }
});

test('a customer decision that runs while a Send is being written still reaches the new transfer', async () => {
  const w = world([{
    requestId: 'REQ-NEW', user: '4242', status: 'pending', createdAt: new Date().toISOString(),
    actionJSON: { action: 'add_contact', name: 'New Trader Ltd', forTransfer: true },
  }]);
  let release;
  const held = new Promise((r) => { release = r; });
  let reached;
  const atAppend = new Promise((r) => { reached = r; });
  w.hooks.beforeAppend = async () => { reached(); await held; };

  const sending = transferService.createTransferRequest({
    from: 'Lagos', to: 'Kano office', lines: LINES, requestedBy: '4242', dispatcher: 'd1', receiver: 'r1',
    purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' },
    customerRequestId: 'REQ-NEW', expectedOn: d(3),
  });
  await atAppend; // the Send has read the request (no decision yet) and is writing its row
  const scansBefore = w.hooks.scans.length;
  const deciding = transferService.applyCustomerDecision('REQ-NEW', { state: 'refused' }, '777');
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  assert.equal(w.hooks.scans.length, scansBefore, 'the decision does not look for waiting transfers while a Send holds the lock');
  release();
  const made = await sending;
  const changed = await deciding;

  const row = w.store.find((r) => r.requestId === made.requestId);
  assert.deepEqual(row.actionJSON.customerPending, { name: 'New Trader Ltd', state: 'refused' });
  assert.deepEqual(changed.map((c) => c.row.requestId), [made.requestId], 'named exactly once');
  assert.equal(w.store[0].actionJSON.transferOutcome.state, 'refused');
});
