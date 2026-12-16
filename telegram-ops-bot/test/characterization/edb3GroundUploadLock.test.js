'use strict';

/**
 * EDB-3 (ground) — every ✏️ Edit Bale approval and the single 📥 Receive
 * Goods approval run under the `bulk_receive_goods` lock a container upload
 * holds (a bale switch writes Inventory column A by row number, so nothing
 * may add or rewrite rows while it writes).
 *
 * Each test holds the lock itself, starts the approval, checks that nothing
 * is written while the lock is held, releases it, and waits for the approval
 * with a deadline: the lock is not re-entrant, so a path that took it twice
 * would hang for ever and fails the deadline instead.
 */

process.env.ADMIN_IDS = '777,888';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../helpers/controllerHarness');

const mutex = require(path.join(SRC, 'utils/asyncMutex'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const baleEditService = require(path.join(SRC, 'services/baleEditService'));
const baleIdentity = require(path.join(SRC, 'services/baleIdentity'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const stockEngine = require(path.join(SRC, 'services/stockEngine'));

auditLogRepository.append = async () => {};

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const than = (pkg, n, yards = 30) => [pkg, 'ST/1', '', '9006', '3', String(n), String(yards), 'available', 'Lagos',
  '1500', '2026-12-01', '', '', '', '', '', 'fabric', `U-${pkg}-${n}`, '2026-12-01', '', '', 'Dec26', ''];

let restore = null;
function sheetsWith(queue = []) {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [HEADER, than('801', 1), than('801', 2, 25), than('802', 1)],
    ApprovalQueue: [QUEUE_HEADER, ...queue],
    BaleMovements: [MOVE_HEADER],
  });
  restore = installFakeSheets(fake);
  inventoryRepository.invalidateCache();
  return fake;
}

/** Hold the lock until the returned `release` is called. */
function holdLock() {
  let release;
  const gate = new Promise((r) => { release = r; });
  let entered;
  const inside = new Promise((r) => { entered = r; });
  const done = mutex.runExclusive('bulk_receive_goods', async () => { entered(); await gate; });
  return { inside, release: () => { release(); return done; } };
}

/** `p` within `ms`, or a rejection naming the hang. */
function within(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: still waiting after ${ms} ms (a nested take of the lock?)`)), ms); })])
    .finally(() => clearTimeout(t));
}
const tick = () => new Promise((r) => setTimeout(r, 30));

async function editAj(edits) {
  const rows = (await inventoryRepository.getAll(true)).filter((r) => String(r.packageNo) === '801');
  return {
    action: 'edit_bale', packageNo: '801', warehouse: 'Lagos', baleKey: baleIdentity.baleKey(rows[0]),
    snapshot: baleEditService.snapshotOf(rows), edits, requestedBy: '777',
  };
}

test('7a. a plain bale edit waits for the upload lock, and finishes once it is free', async () => {
  const fake = sheetsWith();
  const aj = await editAj({ yards: { 3: 30 } });
  const lock = holdLock();
  await lock.inside;
  const run = baleEditService.apply(aj, '888', { requestId: 'R-ED1' });
  await tick();
  const row = fake._store.get('Inventory').find((r) => r[0] === '801' && r[5] === '2');
  assert.equal(row[6], '25', 'nothing written while the lock is held');
  await lock.release();
  const res = await within(run, 3000, 'plain edit');
  assert.equal(res.ok, true, res.message);
  assert.equal(String(fake._store.get('Inventory').find((r) => r[0] === '801' && r[5] === '2')[6]), '30');
});

test('7b. a number edit takes the lock once (never twice) and finishes', async () => {
  const fake = sheetsWith();
  const aj = await editAj({ number: '809' });
  const lock = holdLock();
  await lock.inside;
  const run = baleEditService.apply(aj, '888', { requestId: 'R-ED2' });
  await tick();
  assert.equal(fake._store.get('Inventory').filter((r) => r[0] === '809').length, 0, 'nothing written while the lock is held');
  await lock.release();
  const res = await within(run, 3000, 'number edit');
  assert.equal(res.ok, true, res.message);
  assert.equal(fake._store.get('Inventory').filter((r) => r[0] === '809').length, 2);
});

test('7c. the single Receive Goods approval waits for the upload lock, and finishes once it is free', async () => {
  const aj = {
    action: 'receive_goods', warehouse: 'Lagos', design: '9010', shade: '1', supplier: 'S',
    bales: [{ packageNo: '901', yards: 30, thanNo: 1 }], dateReceived: '2026-12-15', arrivalBatch: 'Dec26',
  };
  const fake = sheetsWith([['R-RCV', '4242', JSON.stringify(aj), 'receive', 'pending', '2026-12-15T10:00:00.000Z', '']]);
  const origIntake = stockEngine.intakeBale;
  let intakes = 0;
  stockEngine.intakeBale = async (...args) => { intakes += 1; return origIntake(...args); };
  try {
    const lock = holdLock();
    await lock.inside;
    const run = inventoryService.executeApprovedAction('R-RCV', '888');
    await tick();
    assert.equal(intakes, 0, 'no bale added while the lock is held');
    await lock.release();
    const res = await within(run, 3000, 'single receive');
    assert.notEqual(res && res.ok, false, res && res.message);
    assert.equal(intakes, 1);
    assert.equal(fake._store.get('Inventory').filter((r) => r[0] === '901').length, 1);
  } finally { stockEngine.intakeBale = origIntake; }
});

test.after(() => { if (restore) restore(); });
