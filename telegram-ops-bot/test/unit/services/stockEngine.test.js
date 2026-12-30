'use strict';

/**
 * STK-E1 — stockEngine: THE one door to stock state. Every mutation must
 * name its event and its authority; the movement kind derives from the
 * event so a correction can never pose as a customer return again.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const engine = require(path.join(SRC, 'services/stockEngine'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));

// EDB-4, RET-9 — an admin's direct un-sell asks the requests first (a bale in a
// waiting bale switch or sale correction, or of a sale that still waits, is held):
// these tests run on an empty queue.
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const real = { queue: { ...approvalQueueRepository }, findByPackage: inventoryRepository.findByPackage };
test.before(() => {
  Object.assign(approvalQueueRepository, { getAllPending: async () => [], getAllWithRowIndex: async () => [] });
  inventoryRepository.findByPackage = async () => [];
});
test.after(() => { Object.assign(approvalQueueRepository, real.queue); inventoryRepository.findByPackage = real.findByPackage; });

test('a mutation without event or authority is refused before any write', async () => {
  const calls = [];
  const orig = inventoryRepository.markPackageAvailable;
  inventoryRepository.markPackageAvailable = async (...a) => { calls.push(a); return []; };
  try {
    await assert.rejects(() => engine.returnPackage('869', {}, null), /authority required/);
    await assert.rejects(() => engine.returnPackage('869', {}, { event: 'party', adminId: '7' }), /unknown event/);
    await assert.rejects(() => engine.returnPackage('869', {}, { event: 'return' }), /no authority/);
    await assert.rejects(() => engine.returnPackage('869', {}, { event: 'sale', adminId: '7' }), /must be 'return' or 'correction'/);
    assert.equal(calls.length, 0, 'nothing reached the repository');
  } finally {
    inventoryRepository.markPackageAvailable = orig;
  }
});

test('the movement kind derives from the EVENT — RET-2 is structural now', async () => {
  const seen = [];
  const orig = inventoryRepository.markPackageAvailable;
  inventoryRepository.markPackageAvailable = async (pkg, opts) => { seen.push(opts); return []; };
  try {
    await engine.returnPackage('869', { warehouse: 'IDUMOTA' }, { event: 'return', approvalId: 'REQ-1' });
    await engine.returnPackage('869', {}, { event: 'correction', adminId: '777' });
    assert.equal(seen[0].kind, 'return');
    assert.equal(seen[0].warehouse, 'IDUMOTA', 'caller opts ride through');
    assert.equal(seen[0].user, 'approval:REQ-1', 'the authority is the actor on the movement row');
    assert.equal(seen[1].kind, 'correction');
    assert.equal(seen[1].user, '777');
  } finally {
    inventoryRepository.markPackageAvailable = orig;
  }
});

test('transitions accept only transfer events and stamp their kind', async () => {
  const seen = [];
  const orig = inventoryRepository.transitionBales;
  inventoryRepository.transitionBales = async (p, f, t, w, opts) => { seen.push(opts); return []; };
  try {
    await engine.transition(['869'], 'available', 'in_transit', 'Kano office',
      { uids: ['U1'], ref: 'TR-1' }, { event: 'dispatch', adminId: '888' });
    assert.equal(seen[0].kind, 'dispatch');
    assert.equal(seen[0].ref, 'TR-1');
    await engine.transition(['869'], 'in_transit', 'available', null,
      {}, { event: 'repair', system: 'transferRepair' });
    assert.equal(seen[1].kind, 'transfer', 'repair logs as the neutral transfer kind');
    await assert.rejects(
      () => engine.transition(['869'], 'available', 'sold', null, {}, { event: 'sale', adminId: '7' }),
      /transfer event/);
  } finally {
    inventoryRepository.transitionBales = orig;
  }
});

test('births demand the intake event; renames demand rename', async () => {
  const origB = inventoryRepository.appendBale;
  const origR = inventoryRepository.renameWarehouse;
  inventoryRepository.appendBale = async (rows) => rows.length;
  inventoryRepository.renameWarehouse = async () => 3;
  try {
    assert.equal(await engine.intakeBale([{}, {}], { event: 'intake', approvalId: 'R' }), 2);
    await assert.rejects(() => engine.intakeBale([{}], { event: 'sale', adminId: '7' }), /must be 'intake'/);
    assert.equal(await engine.renameWarehouse('Lagos', 'Lagos Main', { event: 'rename', approvalId: 'R' }), 3);
    await assert.rejects(() => engine.renameWarehouse('a', 'b', { event: 'intake', adminId: '7' }), /must be 'rename'/);
  } finally {
    inventoryRepository.appendBale = origB;
    inventoryRepository.renameWarehouse = origR;
  }
});

test('QTA-2 restartSaleRows: authority event correction only, movement kind restart, one shadow per warehouse naming the buyer the flip cleared', async () => {
  const stockEventsRepository = require(path.join(SRC, 'repositories/stockEventsRepository'));
  const orig = { mark: inventoryRepository.markRowsAvailable, rec: stockEventsRepository.record };
  const seen = []; const events = [];
  inventoryRepository.markRowsAvailable = async (rows, opts) => {
    seen.push(opts);
    return { restored: rows.map((r) => ({ ...r, status: 'available', soldTo: '', soldToPrior: r.soldTo })), skipped: [] };
  };
  stockEventsRepository.record = async (rows, meta) => { events.push({ n: rows.length, meta }); return rows.length; };
  try {
    const rows = [{ packageNo: '771', thanNo: 1, warehouse: 'KANO OFFICE', soldTo: 'AYUBAL' }, { packageNo: '779', thanNo: 1, warehouse: 'IDUMOTA', soldTo: 'AYUBAL' }];
    await assert.rejects(() => engine.restartSaleRows(rows, {}, { event: 'sale', approvalId: 'R-1' }), /must be 'correction'/);
    await assert.rejects(() => engine.restartSaleRows(rows, {}, { event: 'return', approvalId: 'R-1' }), /must be 'correction'/);
    assert.equal(seen.length, 0);
    const r = await engine.restartSaleRows(rows, { ref: 'Ayubal Ansari' }, { event: 'correction', approvalId: 'R-1', adminId: '777' });
    assert.equal(r.restored.length, 2);
    assert.deepEqual({ kind: seen[0].kind, user: seen[0].user, ref: seen[0].ref }, { kind: 'restart', user: '777', ref: 'Ayubal Ansari' });
    assert.deepEqual(events.map((e) => [e.n, e.meta.event, e.meta.authority, e.meta.approvalId, e.meta.customer]), [[1, 'correction', 'approval', 'R-1', 'AYUBAL'], [1, 'correction', 'approval', 'R-1', 'AYUBAL']]);
  } finally {
    inventoryRepository.markRowsAvailable = orig.mark; stockEventsRepository.record = orig.rec;
  }
});

test('RET-9: a direct un-sell leaves the goods of a bundle sale that still waits; its own next Approve finishes it', async () => {
  const at = '2026-12-01T10:00:00.000Z';
  const sale = (status, action = 'sale_bundle') => ({ requestId: '4f72aaaa-0000-4000-8000-000000000001', status,
    actionJSON: { action, sold: { at, to: 'Buyer One', goods: [['44200', 1450, [['U1#1', 30], ['U2#2', 30]]]] } } });
  const row = (o) => ({ packageNo: '8801', thanNo: 1, baleUid: 'U1', status: 'sold', soldTo: 'Buyer One', updatedAt: at, warehouse: 'Lagos', ...o });
  const calls = [];
  const saved = { pkg: inventoryRepository.markPackageAvailable, one: inventoryRepository.markThanAvailable, find: inventoryRepository.findByPackage, queue: approvalQueueRepository.getAllWithRowIndex };
  inventoryRepository.markPackageAvailable = async (...a) => { calls.push(a); return []; };
  inventoryRepository.markThanAvailable = async (...a) => { calls.push(a); return null; };
  const ask = async (requests, rows, auth = { event: 'correction', adminId: '777' }) => {
    approvalQueueRepository.getAllWithRowIndex = async () => requests;
    inventoryRepository.findByPackage = async (no, opts) => rows.filter((r) => r.packageNo === no && (!opts.warehouse || r.warehouse === opts.warehouse));
    calls.length = 0;
    try { await engine.returnPackage('8801', { warehouse: 'Lagos' }, auth); } catch (e) { return e.message; }
    return calls.length;
  };
  try {
    const held = 'Nothing was reverted: R-4F72 sold bale 8801 and still waits. ✅ Approve finishes it; ↩️ Revert this sale undoes it after that.';
    assert.equal(await ask([sale('pending')], [row(), row({ thanNo: 2, baleUid: 'U2' })]), held);
    await assert.rejects(() => engine.returnThan('8801', 1, {}, { event: 'return', adminId: '777' }), (e) => e.message === held);
    // Closed, or of a door without a second run, or not its goods (any more): free.
    assert.equal(await ask([sale('approved')], [row()]), 1);
    assert.equal(await ask([sale('pending', 'sell_package')], [row()]), 1);
    assert.equal(await ask([sale('pending')], [row({ baleUid: 'U9' })]), 1);
    assert.equal(await ask([sale('pending')], [row({ status: 'available', soldTo: '' })]), 1);
    assert.equal(await ask([sale('pending')], [row({ soldTo: 'Buyer Two', updatedAt: '2026-12-02T10:00:00.000Z' })]), 1);
    assert.equal(await ask([sale('pending')], [row()], { event: 'return', approvalId: 'REQ-1' }), 1, 'an approved request is not asked');
  } finally {
    Object.assign(inventoryRepository, { markPackageAvailable: saved.pkg, markThanAvailable: saved.one, findByPackage: saved.find });
    approvalQueueRepository.getAllWithRowIndex = saved.queue;
  }
});

test('EDB-4: a direct un-sell asks the freeze first; an approved one was asked by the executor', async () => {
  const waiting = (action) => [{ requestId: '4f72aaaa-0000-4000-8000-000000000001', status: 'pending',
    actionJSON: { action, warehouse: 'Kano office', a: { packageNo: '6147', rows: [] }, b: { packageNo: '6148', rows: [] } } }];
  const calls = [];
  const origPkg = inventoryRepository.markPackageAvailable;
  const origThan = inventoryRepository.markThanAvailable;
  const origQueue = approvalQueueRepository.getAllPending;
  inventoryRepository.markPackageAvailable = async (...a) => { calls.push(['pkg', ...a]); return []; };
  inventoryRepository.markThanAvailable = async (...a) => { calls.push(['than', ...a]); return null; };
  try {
    for (const action of ['move_bale_sales', 'switch_bales']) {
      approvalQueueRepository.getAllPending = async () => waiting(action);
      const what = action === 'switch_bales' ? 'a bale switch' : 'a sale correction';
      const short = action === 'switch_bales' ? 'the switch' : 'the correction';
      const held = (n) => new RegExp(`^Nothing was reverted: bale ${n} is in ${what} that is still waiting \\(R-4F72\\)\\. It is free once an admin has approved or rejected ${short}\\.$`);
      await assert.rejects(() => engine.returnPackage('6147', { warehouse: 'Kano office' }, { event: 'correction', adminId: '777' }), (e) => held('6147').test(e.message));
      await assert.rejects(() => engine.returnPackage('06148', {}, { event: 'correction', adminId: '777' }), (e) => held('6148').test(e.message), 'no store named: any store; leading zeros are the same number');
      await assert.rejects(() => engine.returnThan('6148', 2, { warehouse: 'Kano office' }, { event: 'return', adminId: '777' }), (e) => held('6148').test(e.message));
      assert.equal(calls.length, 0, 'nothing reached the repository');
      // another store's bale of the same number, and another number, are free
      await engine.returnPackage('6147', { warehouse: 'Lagos' }, { event: 'correction', adminId: '777' });
      await engine.returnPackage('6149', { warehouse: 'Kano office' }, { event: 'correction', adminId: '777' });
      assert.equal(calls.length, 2);
      // an approved request is not asked here: its executor asked before it ran
      await engine.returnPackage('6147', { warehouse: 'Kano office' }, { event: 'return', approvalId: 'REQ-1' });
      await engine.returnThan('6147', 1, { warehouse: 'Kano office' }, { event: 'return', approvalId: 'REQ-1', adminId: '888' });
      assert.equal(calls.length, 4);
      calls.length = 0;
    }
    // the open requests cannot be read: nothing is un-sold on a guess
    approvalQueueRepository.getAllPending = async () => { throw new Error('quota'); };
    await assert.rejects(() => engine.returnPackage('6147', {}, { event: 'correction', adminId: '777' }),
      /^Error: Nothing was reverted: the open requests could not be checked just now\. Try again in a minute\.$/);
    assert.equal(calls.length, 0);
    await engine.returnPackage('6147', {}, { event: 'return', approvalId: 'REQ-1' });
    assert.equal(calls.length, 1, 'an approved request does not read the queue here');
  } finally {
    inventoryRepository.markPackageAvailable = origPkg;
    inventoryRepository.markThanAvailable = origThan;
    approvalQueueRepository.getAllPending = origQueue;
  }
});
