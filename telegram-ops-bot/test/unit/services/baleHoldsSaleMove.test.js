'use strict';

/**
 * EDB-4 — the freeze, widened: while a sale correction (`move_bale_sales`)
 * waits, both of its bales are held exactly as a waiting bale switch holds
 * its two (baleSwitch.freezeProblem / frozenProblem / frozenNumbers), in its
 * own words. A switch and a correction never hold each other through the
 * freeze: each stops the other through its own rule (a waiting request names
 * the bale).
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
  pkg, 'ST/1400', '', o.design || '9043-B', o.shade === undefined ? '9' : o.shade, String(than), String(yards),
  o.status || 'available', o.wh || 'Kano office', '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const sold = (pkg, than, buyer, day) => inv(pkg, than, 30, { status: 'sold', soldTo: buyer, soldDate: day });

// 6147 holds the sales that belong to 6148; 6200 and 6201 are two untouched bales (6201 another shade, for a switch).
const INVENTORY = () => [
  sold('6147', 1, 'Buyer One', '2026-02-27'), sold('6147', 2, 'Buyer Two', '2026-08-06'), inv('6147', 3, 30),
  inv('6148', 1, 30), inv('6148', 2, 30), inv('6148', 3, 30),
  inv('6200', 1, 30, { shade: '4' }), inv('6200', 2, 30, { shade: '4' }),
  inv('6201', 1, 30, { shade: '7' }), inv('6201', 2, 30, { shade: '7' }), inv('6201', 3, 22, { shade: '7' }),
];

let restore = null;
function world() {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [INV_HEADER, ...INVENTORY()],
    BaleMovements: [MOVE_HEADER],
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
    bs: src('services/baleSwitch'),
    sm: src('services/baleSaleMove'),
    queueRepo: src('repositories/approvalQueueRepository'),
    inventoryService: src('services/inventoryService'),
    push: (id, aj, by = '4242') => fake._store.get('ApprovalQueue').push([id, by, JSON.stringify(aj), '', 'pending', '2026-12-20T09:00:00.000Z', '', '']),
  };
}

src('repositories/usersRepository').getAll = async () => [];
src('services/usageTracker').track = () => {};

const SELF = (w, number) => {
  const row = w.fake._store.get('Inventory').slice(1).map((r, i) => w.inventoryRepository.parseRow(r, i + 2)).find((r) => r.packageNo === number);
  return { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) };
};

/** A waiting sale correction of 6147 → 6148 (R-4F72). */
async function raiseMove(w, id = '4F72-MOVE') {
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.sm.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '6148', self: SELF(w, '6147'), loadMoves: async () => [] });
  assert.equal(j.ok, true, JSON.stringify(j));
  w.push(id, w.sm.payloadFor({ a: j.a, b: j.b, photos: [{ bale: '6147', file_id: 'P', kind: 'photo' }], userId: '777' }), '777');
}
/** A waiting switch of 6200 and 6201 (R-9C11). */
async function raiseSwitch(w, id = '9C11-SWCH') {
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.bs.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '6201', self: SELF(w, '6200'), loadMoves: async () => [] });
  assert.equal(j.ok, true, JSON.stringify(j));
  w.push(id, w.bs.payloadFor({ a: j.a, b: j.b, photos: [], userId: '777' }), '777');
}

const sale = (pkg, wh = 'Kano office') => ({ action: 'sell_package', packageNo: pkg, warehouse: wh, customer: 'Buyer One' });

test('a waiting sale correction holds both its bales against every other approval, in its own words', async () => {
  const w = world();
  await raiseMove(w);
  w.push('AB12-1', sale('6148'));
  w.push('AB12-2', sale('6200'));
  w.push('AB12-3', sale('6147', 'Lagos'));
  w.push('AB12-4', { action: 'receive_goods', warehouse: 'Kano office', bales: [{ packageNo: '6148' }] });
  const pending = await w.queueRepo.getAllPending();
  const of = (id) => w.bs.freezeProblem({ pending, requestId: id, aj: pending.find((p) => p.requestId === id).actionJSON });
  assert.deepEqual(of('AB12-1'), {
    requestId: '4F72-MOVE',
    message: 'Nothing was changed: bale 6148 is in a sale correction that is still waiting (R-4F72). Decide the correction first, then approve this again.',
  });
  assert.equal(of('AB12-2'), null, 'another bale is free');
  assert.equal(of('AB12-3'), null, 'the same number in another store is another bale');
  assert.equal(of('AB12-4'), null, 'a receipt is not held');
  assert.equal(of('4F72-MOVE'), null, 'a correction does not hold itself');
  // through the executor: refused before anything is written
  const before = JSON.stringify(w.fake._store.get('Inventory'));
  const res = await w.inventoryService.executeApprovedAction('AB12-1', '888', { customer: 'Buyer One' });
  assert.deepEqual([res.ok, res.message], [false, of('AB12-1').message]);
  assert.equal(JSON.stringify(w.fake._store.get('Inventory')), before);
});

test('a store rename waits for a sale correction, or a bale switch, that names the store (the hold is read by store)', async () => {
  const rename = (oldName, newName = 'Kano HQ') => ({ action: 'rename_warehouse', oldName, newName });
  let w = world();
  await raiseMove(w);
  w.push('AB12-7', rename('Kano office'), '777');
  let pending = await w.queueRepo.getAllPending();
  assert.deepEqual(w.bs.freezeProblem({ pending, requestId: 'AB12-7', aj: rename('Kano office') }), {
    requestId: '4F72-MOVE',
    message: 'Nothing was changed: a sale correction at Kano office is still waiting (R-4F72), and it names the store. Decide the correction first, then approve this again.',
  });
  assert.ok(w.bs.freezeProblem({ pending, requestId: 'AB12-7', aj: rename('KANO OFFICE ') }), 'the store is compared without case or spaces');
  assert.equal(w.bs.freezeProblem({ pending, requestId: 'AB12-7', aj: rename('Lagos') }), null, 'another store is renamed freely');
  assert.equal(w.bs.freezeProblem({ pending, requestId: 'AB12-7', aj: rename('Lagos', 'Kano office') }), null, 'only the store that is renamed AWAY is held');
  // Through the executor: the rename is refused before a row is touched, and stays waiting.
  const before = JSON.stringify(w.fake._store.get('Inventory'));
  const res = await w.inventoryService.executeApprovedAction('AB12-7', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /a sale correction at Kano office is still waiting \(R-4F72\)/);
  assert.equal(JSON.stringify(w.fake._store.get('Inventory')), before, 'no row was renamed');
  assert.equal(w.fake._store.get('ApprovalQueue').find((r) => r[0] === 'AB12-7')[4], 'pending');

  w = world();
  await raiseSwitch(w);
  pending = await w.queueRepo.getAllPending();
  assert.equal(w.bs.freezeProblem({ pending, requestId: 'AB12-7', aj: rename('Kano office') }).message,
    'Nothing was changed: a bale switch at Kano office is still waiting (R-9C11), and it names the store. Decide the switch first, then approve this again.');
  // With nothing waiting a rename is not held.
  w = world();
  assert.equal(w.bs.freezeProblem({ pending: await w.queueRepo.getAllPending(), requestId: 'AB12-7', aj: rename('Kano office') }), null);
});

test('a waiting switch keeps its own words, unchanged', async () => {
  const w = world();
  await raiseSwitch(w);
  w.push('AB12-1', sale('6201'));
  const pending = await w.queueRepo.getAllPending();
  assert.equal(w.bs.freezeProblem({ pending, requestId: 'AB12-1', aj: sale('6201') }).message,
    'Nothing was changed: bale 6201 is in a bale switch that is still waiting (R-9C11). Decide the switch first, then approve this again.');
  assert.deepEqual(await w.bs.frozenProblem(['6200'], 'Kano office'), {
    requestId: '9C11-SWCH',
    message: 'Nothing was moved: bale 6200 is in a bale switch that is still waiting (R-9C11). It is free once an admin has approved or rejected the switch.',
  });
});

test('both waiting: each names what holds its own bale', async () => {
  const w = world();
  await raiseMove(w);
  await raiseSwitch(w);
  const pending = await w.queueRepo.getAllPending();
  assert.match(w.bs.freezeProblem({ pending, requestId: 'S1', aj: sale('6147') }).message, /bale 6147 is in a sale correction that is still waiting \(R-4F72\)/);
  assert.match(w.bs.freezeProblem({ pending, requestId: 'S2', aj: sale('6200') }).message, /bale 6200 is in a bale switch that is still waiting \(R-9C11\)/);
  assert.match((await w.bs.frozenProblem(['6148'], 'Kano office', { verb: 'received' })).message,
    /^Nothing was received: bale 6148 is in a sale correction that is still waiting \(R-4F72\)\. It is free once an admin has approved or rejected the correction\.$/);
  const held = await w.bs.frozenNumbers('Kano office');
  assert.deepEqual(['6147', '6148', '6200', '6201', '6300'].map((n) => w.bs.heldRef(held, n)), ['R-4F72', 'R-4F72', 'R-9C11', 'R-9C11', '']);
  assert.deepEqual(await w.bs.frozenNumbers('Lagos'), {}, 'another store');
  assert.equal(w.bs.waitingSwitches(pending, null).length, 2);
  assert.equal(w.bs.waitingSwitches(pending, '4F72-MOVE').length, 1);
});

test('frozenProblem for a sale correction: the number in any stored form, another store free, a failed read refuses', async () => {
  const w = world();
  await raiseMove(w);
  assert.deepEqual(await w.bs.frozenProblem(['06147'], 'Kano office'), {
    requestId: '4F72-MOVE',
    message: 'Nothing was moved: bale 6147 is in a sale correction that is still waiting (R-4F72). It is free once an admin has approved or rejected the correction.',
  });
  assert.equal(await w.bs.frozenProblem(['6147'], 'Lagos'), null);
  assert.equal(await w.bs.frozenProblem(['6200'], 'Kano office'), null);
  const saved = w.queueRepo.getAllPending;
  w.queueRepo.getAllPending = async () => { throw new Error('down'); };
  try {
    assert.deepEqual(await w.bs.frozenProblem(['6147'], 'Kano office'), { message: 'Nothing was moved: the open requests could not be checked just now. Try again in a minute.' });
  } finally { w.queueRepo.getAllPending = saved; }
});

test('the two actions never hold each other through the freeze: each has its own rule for that', async () => {
  const w = world();
  await raiseMove(w);
  await raiseSwitch(w);
  const pending = await w.queueRepo.getAllPending();
  const switchOf = (a, b) => ({ action: 'switch_bales', warehouse: 'Kano office', a: { packageNo: a, rows: [] }, b: { packageNo: b, rows: [] }, packageNos: [a, b] });
  const moveOf = (a, b) => ({ action: 'move_bale_sales', warehouse: 'Kano office', a: { packageNo: a, rows: [] }, b: { packageNo: b, rows: [] }, packageNos: [a, b] });
  assert.equal(w.bs.freezeProblem({ pending, requestId: 'X1', aj: switchOf('6148', '6300') }), null);
  assert.equal(w.bs.freezeProblem({ pending, requestId: 'X2', aj: moveOf('6200', '6300') }), null);
});

test('a waiting sale correction stops a switch of the same bale (the switch\'s own rule)', async () => {
  const w = world();
  await raiseMove(w);
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.bs.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '6200', self: SELF(w, '6148'), loadMoves: async () => [] });
  assert.equal(j.ok, false);
  assert.equal(j.code, 'open_request');
  assert.match(j.line, /^A switch is not possible: request R-4F72 \(.+\) is waiting and names bale 6148\. Decide it first\.$/);
});

test('a waiting switch stops a sale correction of the same bale (the correction\'s own rule)', async () => {
  const w = world();
  // a switch of 6148 and 6200 waits
  const all0 = await w.inventoryRepository.getAll(true);
  const sj = await w.bs.judge({ all: all0, pending: [], typed: '6200', self: SELF(w, '6148'), loadMoves: async () => [] });
  assert.equal(sj.ok, true, JSON.stringify(sj));
  w.push('9C11-SWCH', w.bs.payloadFor({ a: sj.a, b: sj.b, photos: [], userId: '777' }), '777');
  const all = await w.inventoryRepository.getAll(true);
  const j = await w.sm.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '6148', self: SELF(w, '6147'), loadMoves: async () => [] });
  assert.deepEqual(j, { ok: false, code: 'open_request', line: 'Not possible yet: request R-9C11 (bale switch) is waiting and names bale 6148.\nDecide it first.' });
  // and a second waiting correction of the same pair stops a new one
  w.fake._store.get('ApprovalQueue').splice(1, 1);
  await raiseMove(w);
  const again = await w.sm.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '6148', self: SELF(w, '6147'), loadMoves: async () => [] });
  assert.equal(again.code, 'open_request');
  assert.match(again.line, /^Not possible yet: request R-4F72 \(.+\) is waiting and names bale 6147\.\nDecide it first\.$/);
});
