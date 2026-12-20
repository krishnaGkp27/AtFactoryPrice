'use strict';

/**
 * EDB-4 — services/baleSaleMove.applyApproved runs under the stock locks the
 * bale switch uses: `bulk_receive_goods`, then `dispatch-wh:<store>`. While
 * another writer holds either lock the approval reads and writes nothing;
 * once it is released the approval goes on and writes. Offline, on the
 * repository's own stand-ins.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const src = (p) => require(path.join(SRC, p));

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];

const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1400', '', '9043-B', '9', String(than), String(yards),
  o.status || 'available', 'Kano office', '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const sold = (pkg, than, buyer, day) => inv(pkg, than, 30, { status: 'sold', soldTo: buyer, soldDate: day });
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', '2026-02-02', baleNo, '9043-B', '9', 'Feb26',
  o.thans || 1, 'available @ Kano office', o.to || 'available @ Kano office', kind, '', 'system', o.current ? 'YES' : '',
];

let restore = null;
function world() {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [INV_HEADER,
      sold('6147', 1, 'Buyer One', '2026-02-27'),
      sold('6147', 2, 'Buyer Two', '2026-08-06'),
      inv('6147', 3, 30),
      ...[1, 2, 3].map((k) => inv('6148', k, 30))],
    BaleMovements: [MOVE_HEADER,
      move('6147', 'receive', { thans: 3 }),
      move('6148', 'receive', { thans: 3, current: true }),
      move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: 'sold @ Kano office' }),
      move('6147', 'sale', { at: '2026-08-06T10:00:00.000Z', to: 'sold @ Kano office', current: true })],
    ApprovalQueue: [QUEUE_HEADER],
    AuditLog: [AUDIT_HEADER],
  });
  restore = installFakeSheets(fake);
  const inventoryRepository = src('repositories/inventoryRepository');
  inventoryRepository.invalidateCache();
  src('services/adminNotice').bind(null);
  return {
    fake,
    inventoryRepository,
    sm: src('services/baleSaleMove'),
    queueRepo: src('repositories/approvalQueueRepository'),
    colA: () => fake._store.get('Inventory').slice(1).map((r) => String(r[0])),
    queueRows: () => fake._store.get('ApprovalQueue').slice(1),
  };
}

const usersRepository = src('repositories/usersRepository');
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: { 777: 'Krishna', 888: 'Musa', 999: 'Office' }[id] || `User${id}` });
src('services/usageTracker').track = () => {};

async function raise(w) {
  const all = await w.inventoryRepository.getAll(true);
  const row = all.find((r) => r.packageNo === '6147');
  const self = { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) };
  const j = await w.sm.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '6148', self });
  assert.equal(j.ok, true, JSON.stringify(j));
  const aj = w.sm.payloadFor({ a: j.a, b: j.b, photos: [{ bale: '6147', file_id: 'PH-6147', kind: 'photo' }], userId: '777' });
  w.fake._store.get('ApprovalQueue').push(['4F72-AAAA', '777', JSON.stringify(aj), 'dual_admin_required', 'pending', '2026-12-20T10:00:00.000Z', '', '']);
  return aj;
}

const ORIGINAL = ['6147', '6147', '6147', '6148', '6148', '6148'];
const MOVED = ['6148', '6148', '6147', '6147', '6147', '6148'];
const tick = () => new Promise((r) => setTimeout(r, 30));

async function heldBy(lockKey) {
  const w = world();
  const aj = await raise(w);
  const mutex = src('utils/asyncMutex');
  const sheetsClient = src('repositories/sheetsClient');
  const wrapped = sheetsClient.atomicWrite;
  let writes = 0;
  sheetsClient.atomicWrite = async (ops) => { writes += 1; return wrapped(ops); };
  let release;
  const gate = new Promise((r) => { release = r; });
  let held;
  const holder = mutex.runExclusive(lockKey, () => { held = true; return gate; });
  try {
    await tick();
    assert.equal(held, true, 'the test holds the lock');
    let settled = false;
    const running = w.sm.applyApproved({ requestId: '4F72-AAAA', aj, requestedBy: '777', approvedBy: '888' })
      .then((x) => { settled = true; return x; });
    for (let i = 0; i < 5; i += 1) await tick();
    assert.equal(settled, false, 'the approval waits for the lock');
    assert.equal(writes, 0, 'nothing is written while the lock is held');
    assert.deepEqual(w.colA(), ORIGINAL, 'the Inventory sheet is unchanged while the lock is held');
    release();
    await holder;
    const res = await running;
    assert.equal(res.ok, true, res.message);
    assert.equal(writes, 1, 'once released it writes, once');
    assert.deepEqual(w.colA(), MOVED);
  } finally {
    release();
    sheetsClient.atomicWrite = wrapped;
  }
}

test('applyApproved waits for the lock bulk_receive_goods: nothing written while it is held, then it writes', async () => {
  await heldBy('bulk_receive_goods');
});

test('applyApproved waits for the lock dispatch-wh:<store> (lower-cased): nothing written while it is held, then it writes', async () => {
  await heldBy('dispatch-wh:kano office');
});
