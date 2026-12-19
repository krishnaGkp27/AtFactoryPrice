'use strict';

/**
 * TRF-26 — the holds see an OPENED bale whose loose thans ride a transfer:
 * the bale-switch freeze and the bale-number edit hold name it (at both
 * stores) while the transfer is open, and let it go once the transfer is
 * closed or rejected; Data Health C14 is clean and C15 names its loose
 * thans; the hold's wording is not "on the road" once its token arrived.
 * Made-up rows; no I/O.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const baleEdit = require('../../../src/services/baleEditService');
const baleSwitch = require('../../../src/services/baleSwitch');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const sentinel = require('../../../src/services/consistencySentinel');

const DISPATCHED = {
  action: 'transfer_stock', from: 'Store A', to: 'Store B', stage: 'in_transit', unitMode: 'bt',
  lines: [{ design: '9031-C', shade: '3', qty: 1, thans: 2 }],
  bales: ['8801'], openedBales: ['8803'], units: ['8801', 't#0'],
  baleUids: ['C1', 'C2', 'L1', 'L2'],
  dispatched: [{ design: '9031-C', shade: '3', requested: 1, sent: 1, bales: ['8801'], baleThans: 2, reqThans: 2, thans: 2, thanUids: ['L1', 'L2'], looseFrom: [{ packageNo: '8803', thans: 2 }] }],
};

test('requestNamesBale: an opened bale is named by the load, the park and a typed pin; a token never is', () => {
  assert.deepEqual(baleEdit.requestNamesBale(DISPATCHED, '08803'), { warehouses: ['Store A', 'Store B'] });
  const parked = { action: 'transfer_stock', from: 'Store A', to: 'Store B', lines: [{ design: 'D', qty: 0, thans: 2 }], pendingDispatch: { bales: [], openedBales: ['8810'], dispatched: [] } };
  assert.ok(baleEdit.requestNamesBale(parked, '8810'));
  const pinned = { action: 'transfer_stock', from: 'Store A', to: 'Store B', lines: [{ design: 'D', qty: 0, thans: 3, looseFrom: [{ packageNo: '8815', thans: 3 }] }] };
  assert.ok(baleEdit.requestNamesBale(pinned, '8815'));
  assert.equal(baleEdit.requestNamesBale({ ...DISPATCHED, receivedBales: ['t#0'] }, '0'), false, 't#0 is not bale 0');
  assert.equal(baleEdit.requestNamesBale({ action: 'transfer_stock', units: ['t#0'], receivedBales: ['t#0'] }, 't#0'), false);
});

function sw(n) {
  return { requestId: 'R-SW', status: 'pending', actionJSON: { action: 'switch_bales', warehouse: 'Store A', a: { packageNo: n }, b: { packageNo: '9999' } } };
}

test('a bale switch is refused while the opened bale rides an open transfer, and free once it closes', () => {
  const rowsOf = (n, from) => [1, 2].map((t) => ({ rowIndex: from + t, packageNo: n, thanNo: t, design: '9031-C', shade: '3', status: 'available', warehouse: 'Store A', arrivalBatch: 'Dec26', baleUid: `${n}-${t}` }));
  const a = { label: '8803', rows: rowsOf('8803', 10) };
  const b = { label: '8804', rows: rowsOf('8804', 20).map((r) => ({ ...r, shade: '6' })) };
  const ask = (pending) => baleSwitch.ruleProblem({ a, b, pending, moves: [], all: [...a.rows, ...b.rows] });
  const open = ask([{ requestId: 'TR-20261219-001', status: 'pending', actionJSON: { ...DISPATCHED, receivedBales: ['8801', 't#0'] } }]);
  assert.equal(open && open.code, 'transfer');
  assert.match(open.reason, /names bale 8803/);
  assert.equal(ask([]), null, 'the transfer closed or rejected: the switch is possible');
  // The executor's freeze: a waiting switch holds the transfer that names its opened bale.
  assert.ok(baleSwitch.freezeProblem({ pending: [sw('8803')], requestId: 'TR-9', aj: DISPATCHED }));
  assert.equal(baleSwitch.freezeProblem({ pending: [sw('8803')], requestId: 'TR-9', aj: { ...DISPATCHED, openedBales: [], dispatched: [], lines: [] } }), null);
});

test('frozenProblem: a waiting switch of an opened bale holds the dispatch of its loose thans', async () => {
  const orig = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => [sw('8803')];
  try {
    const held = await baleSwitch.frozenProblem(['8801', '8803'], 'Store A');
    assert.ok(held);
    assert.match(held.message, /8803/);
  } finally { approvalQueueRepository.getAllPending = orig; }
});

test('the number-edit hold: on the road while the token travels, "open and names" once it arrived, free once closed', () => {
  const scope = [{ rowIndex: 4, packageNo: '8803', thanNo: 3, status: 'available', warehouse: 'Store A' }];
  const ask = (pending) => baleEdit.numberProblem({ to: '12345', from: '8803', scopeRows: scope, allRows: scope, pending });
  const onRoad = ask([{ requestId: 'TR-20261219-001', status: 'pending', actionJSON: DISPATCHED }]);
  assert.equal(onRoad.code, 'transit');
  assert.match(onRoad.message, /is on the road/);
  const arrived = ask([{ requestId: 'TR-20261219-001', status: 'pending', actionJSON: { ...DISPATCHED, receivedBales: ['t#0'] } }]);
  assert.equal(arrived.code, 'transit');
  assert.match(arrived.message, /is open and names bale 8803/);
  assert.doesNotMatch(arrived.message, /on the road/);
  assert.equal(ask([]), null, 'the transfer closed or rejected: no hold');
});

test('C14: an open load of complete bales and loose thans is clean; a loose row renumbered under it is named', () => {
  const inventory = [
    { rowIndex: 2, baleUid: 'C1', packageNo: '8801' }, { rowIndex: 3, baleUid: 'C2', packageNo: '8801' },
    { rowIndex: 4, baleUid: 'L1', packageNo: '8803' }, { rowIndex: 5, baleUid: 'L2', packageNo: '8803' },
  ];
  const pending = [{ requestId: 'TR-9', actionJSON: DISPATCHED }];
  const now = Date.parse('2026-12-19T12:00:00Z');
  assert.deepEqual(sentinel._internals.checkTransferNumbers({ inventory, pending, now }), []);
  const moved = inventory.map((r) => (r.baleUid === 'L2' ? { ...r, packageNo: '7777' } : r));
  const f = sentinel._internals.checkTransferNumbers({ inventory: moved, pending, now });
  assert.equal(f.length, 1);
  assert.match(f[0], /7777/);
  const parked = [{ requestId: 'TR-9', actionJSON: { action: 'transfer_stock', from: 'Store A', to: 'Store B', pendingDispatch: { bales: [], openedBales: ['8803'], baleUids: ['L1', 'L2'] } } }];
  assert.deepEqual(sentinel._internals.checkTransferNumbers({ inventory, pending: parked, now }), [], 'a loose-only park is clean');
});

test('C15: a stalled direct dispatch names its bales and the loose thans of its opened bales', () => {
  const inventory = [
    { rowIndex: 2, baleUid: 'C1', packageNo: '8801', status: 'available', warehouse: 'Store A' },
    { rowIndex: 4, baleUid: 'L1', packageNo: '8803', status: 'available', warehouse: 'Store A' },
  ];
  const pd = { direct: true, submittedAt: '2026-12-18T00:00:00Z', bales: ['8801'], openedBales: ['8803'], baleUids: ['C1', 'L1'] };
  const now = Date.parse('2026-12-19T12:00:00Z');
  const f = sentinel._internals.checkUnfinishedDispatch({ inventory, pending: [{ requestId: 'TR-9', actionJSON: { action: 'transfer_stock', from: 'Store A', to: 'Store B', pendingDispatch: pd } }], now });
  assert.equal(f.length, 1);
  assert.match(f[0], /carries a dispatch of bale\(s\) 8801 and loose thans of 8803 that was started/);
  assert.match(f[0], /still on the shelf/);
  const only = sentinel._internals.checkUnfinishedDispatch({ inventory, pending: [{ requestId: 'TR-9', actionJSON: { action: 'transfer_stock', from: 'Store A', to: 'Store B', pendingDispatch: { ...pd, bales: [], baleUids: ['L1'] } } }], now });
  assert.match(only[0], /carries a dispatch of loose thans of 8803 that was started/);
  const legacy = sentinel._internals.checkUnfinishedDispatch({ inventory, pending: [{ requestId: 'TR-9', actionJSON: { action: 'transfer_stock', from: 'Store A', to: 'Store B', pendingDispatch: { direct: true, submittedAt: pd.submittedAt, bales: ['8801'], baleUids: ['C1'] } } }], now });
  assert.match(legacy[0], /carries a dispatch of bale\(s\) 8801 that was started/, 'a legacy park reads as before');
});
