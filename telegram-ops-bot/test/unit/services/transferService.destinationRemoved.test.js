'use strict';

/**
 * WH-R1 — a transfer to a REMOVED warehouse (Settings WAREHOUSES_REMOVED).
 * Creation is refused inside the transfer-create lock; every dispatch path
 * refuses to move stock toward it; a receipt into it and a reject home to a
 * removed source are never refused. The mark is read leniently: a failed
 * Settings read refuses nothing. Repositories stubbed; made-up names only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const transferService = require('../../../src/services/transferService');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const inventoryRepository = require('../../../src/repositories/inventoryRepository');
const transactionsRepository = require('../../../src/repositories/transactionsRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const settingsRepository = require('../../../src/repositories/settingsRepository');

const realGetAll = settingsRepository.getAll;
let settings = { WAREHOUSES_REMOVED: '' };
let settingsThrows = false;
settingsRepository.getAll = async () => {
  if (settingsThrows) throw new Error('read refused (test)');
  return { ...settings };
};
test.after(() => { settingsRepository.getAll = realGetAll; });

const AVAIL = [
  { rowIndex: 2, baleUid: 'U-P1a', packageNo: 'P1', design: 'Rose', shade: 'Red', warehouse: 'Testhouse', status: 'available' },
  { rowIndex: 3, baleUid: 'U-P2a', packageNo: 'P2', design: 'Rose', shade: 'Red', warehouse: 'Testhouse', status: 'available' },
];
const ON_ROAD = AVAIL.map((r) => ({ ...r, status: 'in_transit', warehouse: 'Shed_well' }));

function stub(row, inventorySeed = AVAIL) {
  const calls = { transitions: [], appends: [], statusUpdates: [], ajPatches: [], txns: [], audits: [] };
  let current = row ? JSON.parse(JSON.stringify(row)) : null;
  const store = JSON.parse(JSON.stringify(inventorySeed));
  inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(store));
  inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    calls.transitions.push({ pkgs, from, to, wh, opts });
    const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
    const set = new Set((pkgs || []).map(String));
    const rows = store.filter((r) => r.status === from && (uidSet ? uidSet.has(String(r.baleUid)) : set.has(String(r.packageNo))));
    rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
    return rows.map((r) => ({ ...r }));
  };
  approvalQueueRepository.append = async (rec) => { calls.appends.push(rec); current = { ...rec, status: 'pending' }; return rec; };
  approvalQueueRepository.appendOnce = async (rec) => {
    if (current && current.requestId === rec.requestId) return { created: false, existing: current };
    await approvalQueueRepository.append(rec);
    return { created: true, existing: null };
  };
  approvalQueueRepository.getByRequestId = async () => (current ? JSON.parse(JSON.stringify(current)) : null);
  approvalQueueRepository.getAllPending = async () => (current && current.status === 'pending' ? [JSON.parse(JSON.stringify(current))] : []);
  approvalQueueRepository.getAllWithRowIndex = async () => (current ? [{ rowIndex: 2, ...JSON.parse(JSON.stringify(current)) }] : []);
  approvalQueueRepository.updateStatus = async (id, status) => { calls.statusUpdates.push({ id, status }); current.status = status; return true; };
  approvalQueueRepository.updateActionJSON = async (id, patch) => { calls.ajPatches.push({ id, patch }); current.actionJSON = { ...current.actionJSON, ...patch }; return true; };
  transactionsRepository.append = async (t) => { calls.txns.push(t); };
  auditLogRepository.append = async (event) => { calls.audits.push({ event }); };
  return calls;
}

const ROW = (stage, extra = {}, to = 'Shed_well', from = 'Testhouse') => ({
  requestId: 'TR-20261220-001', user: 'admin1', status: 'pending',
  actionJSON: {
    action: 'transfer_stock', from, to,
    lines: [{ design: 'Rose', shade: 'Red', qty: 2 }],
    dispatcher: 'abdul', receiver: 'musa', stage, ...extra,
  },
});
const create = (to, extra = {}) => transferService.createTransferRequest({
  from: 'Testhouse', to, lines: [{ design: 'Rose', shade: 'Red', qty: 2 }],
  requestedBy: 'admin1', dispatcher: 'abdul', receiver: 'musa', ...extra,
});
const REFUSED = '🔒 Shed_well was removed. This transfer cannot be dispatched: ❌ Decline it, or restore Shed_well first.';

test('creation to a removed store answers { destinationRemoved } and writes nothing, whatever the spelling', async () => {
  settings = { WAREHOUSES_REMOVED: 'Northyard,Shed_well' };
  settingsThrows = false;
  for (const to of ['Shed_well', 'SHED_WELL', 'Shed_well  ', ' shed_WELL']) {
    const calls = stub();
    const made = await create(to);
    assert.deepEqual(made, { destinationRemoved: to }, to);
    assert.equal(calls.appends.length, 0, 'no queue row');
    assert.equal(calls.audits.length, 0, 'no audit line');
    assert.equal(calls.transitions.length, 0);
  }
});

test('creation to a live store is unchanged while another store is removed', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const calls = stub();
  const made = await create('Northyard');
  assert.match(made.requestId, /^TR-/);
  assert.equal(calls.appends.length, 1);
  assert.equal(calls.audits[0].event, 'transfer.requested');
});

test('a Settings read that fails refuses nothing (lenient): the order is raised', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  settingsThrows = true;
  try {
    const calls = stub();
    const made = await create('Shed_well');
    assert.match(made.requestId, /^TR-/);
    assert.equal(calls.appends.length, 1);
  } finally { settingsThrows = false; }
});

test('a retry of a card whose transfer landed before the removal is still "already sent"', async () => {
  settings = { WAREHOUSES_REMOVED: '' };
  const calls = stub();
  const first = await create('Shed_well', { idemKey: 'card-1' });
  assert.match(first.requestId, /^TR-/);
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const again = await create('Shed_well', { idemKey: 'card-1' });
  assert.equal(again.existing, true);
  assert.equal(again.requestId, first.requestId);
  assert.equal(calls.appends.length, 1, 'nothing new written');
});

test('dispatch (direct) to a removed destination moves nothing', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const calls = stub(ROW('requested'));
  const res = await transferService.dispatch('TR-20261220-001', 'abdul', [['P1', 'P2']]);
  assert.equal(res.ok, false);
  assert.equal(res.message, REFUSED);
  assert.equal(res.destinationRemoved, 'Shed_well');
  assert.equal(calls.transitions.length, 0);
  assert.equal(calls.ajPatches.length, 0, 'nothing parked on the row');
});

test('dispatch with complete bales and loose thans (v2 picks) to a removed destination moves nothing', async () => {
  settings = { WAREHOUSES_REMOVED: 'SHED_WELL' };
  const calls = stub(ROW('requested', { unitMode: 'bt' }));
  const res = await transferService.dispatch('TR-20261220-001', 'abdul', { v: 2, lines: [{ bales: ['P1'], thans: [] }] });
  assert.equal(res.ok, false);
  assert.equal(res.message, REFUSED);
  assert.equal(calls.transitions.length, 0);
  assert.equal(calls.ajPatches.length, 0);
});

test('a package sent for admin review to a removed destination is not parked', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const calls = stub(ROW('requested'));
  const res = await transferService.submitForAdminReview('TR-20261220-001', 'abdul', [['P1', 'P2']]);
  assert.equal(res.ok, false);
  assert.equal(res.message, REFUSED);
  assert.equal(calls.ajPatches.length, 0);
  assert.equal(calls.transitions.length, 0);
});

test('an admin approving a parked package (bales, and B + t) toward a removed destination moves nothing', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  for (const picks of [[['P1', 'P2']], { v: 2, lines: [{ bales: ['P1'], thans: [] }] }]) {
    const calls = stub(ROW('admin_review', { pendingDispatch: { picks, submittedBy: 'abdul', bales: ['P1', 'P2'] } }));
    const res = await transferService.approveDispatch('TR-20261220-001', 'admin1');
    assert.equal(res.ok, false);
    assert.equal(res.message, REFUSED);
    assert.equal(calls.transitions.length, 0);
    assert.equal(calls.ajPatches.length, 0);
  }
});

test('a live destination still dispatches while another store is removed', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const calls = stub(ROW('requested', {}, 'Northyard'));
  const res = await transferService.dispatch('TR-20261220-001', 'abdul', [['P1', 'P2']]);
  assert.equal(res.ok, true, res.message);
  assert.equal(calls.transitions[0].wh, 'Northyard');
});

test('goods already on the road to a removed store are received there (never refused)', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const calls = stub(ROW('in_transit', { bales: ['P1', 'P2'], baleUids: ['U-P1a', 'U-P2a'] }), ON_ROAD);
  const res = await transferService.confirmReceipt('TR-20261220-001', 'musa');
  assert.equal(res.ok, true, res.message);
  assert.equal(calls.transitions[0].to, 'available');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-20261220-001', status: 'approved' });
});

test('a reject sends the goods home to a removed source (never refused)', async () => {
  settings = { WAREHOUSES_REMOVED: 'Shed_well' };
  const home = AVAIL.map((r) => ({ ...r, status: 'in_transit', warehouse: 'Northyard' }));
  const calls = stub(ROW('in_transit', { bales: ['P1', 'P2'], baleUids: ['U-P1a', 'U-P2a'] }, 'Northyard', 'Shed_well'), home);
  const res = await transferService.abort('TR-20261220-001', 'musa');
  assert.equal(res.ok, true, res.message);
  assert.equal(res.kind, 'rejected');
  assert.equal(calls.transitions[0].wh, 'Shed_well', 'home to the removed source');
});
