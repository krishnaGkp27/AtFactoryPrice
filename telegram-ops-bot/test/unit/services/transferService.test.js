'use strict';

/**
 * TRF-3 — transferService (queue-carried, dispatch-time logging): pure
 * selection helpers + create / dispatch / confirmReceipt / abort. The
 * request is an ORDER (lines) — bales are picked & flipped only when the
 * dispatcher accepts. Repos stubbed.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const transferService = require('../../../src/services/transferService');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const inventoryRepository = require('../../../src/repositories/inventoryRepository');
const transactionsRepository = require('../../../src/repositories/transactionsRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');

// TRF-INT1 — rows carry rowIndex + baleUid like real parsed rows: dispatch
// resolves picks to exact rows and stores uids on the transfer.
const INV = [
  { rowIndex: 2, baleUid: 'U-P1a', packageNo: 'P1', design: 'Rose', shade: 'Red', warehouse: 'Lagos', status: 'available' },
  { rowIndex: 3, baleUid: 'U-P2a', packageNo: 'P2', design: 'Rose', shade: 'Red', warehouse: 'Lagos', status: 'available' },
  { rowIndex: 4, baleUid: 'U-P3a', packageNo: 'P3', design: 'Rose', shade: 'Red', warehouse: 'Lagos', status: 'sold' },
  { rowIndex: 5, baleUid: 'U-P4a', packageNo: 'P4', design: 'Lily', shade: 'Blue', warehouse: 'Lagos', status: 'available' },
  // P5 spans two thans — must count once.
  { rowIndex: 6, baleUid: 'U-P5a', packageNo: 'P5', design: 'Rose', shade: 'Red', warehouse: 'Lagos', status: 'available' },
  { rowIndex: 7, baleUid: 'U-P5b', packageNo: 'P5', design: 'Rose', shade: 'Red', warehouse: 'Lagos', status: 'available' },
];

test('availableBales: distinct + filtered by status/warehouse/design/shade', () => {
  assert.deepEqual(transferService.availableBales(INV, 'Lagos', 'rose', 'RED'), ['P1', 'P2', 'P5']);
});

test('selectByQuantity: first-N in sheet order; short still returns what exists', () => {
  const ok = transferService.selectByQuantity(INV, 'Lagos', 'Rose', 'Red', 2);
  assert.deepEqual(ok, { ok: true, bales: ['P1', 'P2'], available: 3 });
  const short = transferService.selectByQuantity(INV, 'Lagos', 'Rose', 'Red', 9);
  assert.equal(short.ok, false);
  assert.deepEqual(short.bales, ['P1', 'P2', 'P5'], 'partial pick still returned');
});

/** Stub all repos; returns recorder + a mutable queue row. */
function stub(row, inventorySeed = INV) {
  const calls = { transitions: [], appends: [], statusUpdates: [], ajPatches: [], txns: [], audits: [] };
  let current = row ? JSON.parse(JSON.stringify(row)) : null;
  // Faithful sheet model: getAll hands out FRESH row objects per read (a
  // caller's snapshot never mutates under it — exactly like a re-fetch),
  // while transitionBales mutates the backing store and returns what it
  // actually flipped — TRF-INT1 dispatch/receive/abort check this result.
  const store = JSON.parse(JSON.stringify(inventorySeed));
  inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(store));
  inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    calls.transitions.push({ pkgs, from, to, wh, opts });
    const set = new Set((pkgs || []).map(String));
    const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
    const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
    const rows = store.filter((r) => r.status === from
      && (uidSet ? uidSet.has(String(r.baleUid))
        : (set.has(String(r.packageNo)) && (!opts.warehouse || low(r.warehouse) === low(opts.warehouse)))));
    rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
    return rows.map((r) => ({ ...r }));
  };
  approvalQueueRepository.append = async (rec) => { calls.appends.push(rec); current = { ...rec, status: 'pending' }; return rec; };
  // TRF-20 — createTransferRequest writes through appendOnce, whose internal
  // call binds to the module's own append; mirror it here so the stub sees it.
  approvalQueueRepository.appendOnce = async (rec) => {
    const existing = await approvalQueueRepository.getByRequestId(rec.requestId);
    if (existing) return { created: false, existing };
    await approvalQueueRepository.append(rec);
    return { created: true, existing: null };
  };
  approvalQueueRepository.getByRequestId = async () => (current ? JSON.parse(JSON.stringify(current)) : null);
  approvalQueueRepository.getAllPending = async () => (current && current.status === 'pending' ? [current] : []);
  approvalQueueRepository.updateStatus = async (id, status) => { calls.statusUpdates.push({ id, status }); current.status = status; return true; };
  approvalQueueRepository.updateActionJSON = async (id, patch) => { calls.ajPatches.push({ id, patch }); current.actionJSON = { ...current.actionJSON, ...patch }; return true; };
  transactionsRepository.append = async (t) => { calls.txns.push(t); };
  auditLogRepository.append = async (event, meta, user) => { calls.audits.push({ event, user }); };
  return calls;
}

const ROW = (stage, extra = {}) => ({
  requestId: 'TR-1', user: 'admin1', status: 'pending',
  actionJSON: {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office',
    lines: [{ design: 'Rose', shade: 'Red', qty: 2 }, { design: 'Lily', shade: 'Blue', qty: 2 }],
    dispatcher: 'abdul', receiver: 'musa', stage, ...extra,
  },
});

test('createTransferRequest: ORDER only — queue row, NO inventory change', async () => {
  const calls = stub();
  const { requestId, aj } = await transferService.createTransferRequest({
    from: 'Lagos', to: 'Kano office',
    lines: [{ design: 'Rose', shade: 'Red', qty: 2 }, { design: 'Bad', shade: 'X', qty: 0 }],
    requestedBy: 'admin1', dispatcher: 'abdul', receiver: 'musa',
  });
  assert.match(requestId, /^TR-/);
  assert.equal(aj.stage, 'requested');
  assert.deepEqual(aj.lines, [{ design: 'Rose', shade: 'Red', qty: 2 }], 'zero-qty lines dropped');
  assert.equal(calls.transitions.length, 0, 'nothing locked at request time');
  assert.equal(calls.audits[0].event, 'transfer.requested');
});

test('createTransferRequest: refuses an empty order', async () => {
  stub();
  await assert.rejects(() => transferService.createTransferRequest({
    from: 'Lagos', to: 'Kano', lines: [], requestedBy: 'a', dispatcher: 'b', receiver: 'c',
  }), /at least one line/);
});

test('dispatch: logs actual bales per line, flips in_transit @ dest', async () => {
  const calls = stub(ROW('requested'));
  // TRF-15 — picks are always explicit (Rose: P1,P2 · Lily: P4; P5 gone).
  const res = await transferService.dispatch('TR-1', 'abdul', [['P1', 'P2'], ['P4', 'P5']]);
  assert.equal(res.ok, true);
  // Rose: P1,P2 (full) · Lily: only P4 exists → short 1/2.
  const t0 = calls.transitions[0];
  assert.deepEqual(t0.pkgs, ['P1', 'P2', 'P4']);
  assert.equal(t0.from, 'available');
  assert.equal(t0.to, 'in_transit');
  assert.equal(t0.wh, 'Kano office');
  // TRF-INT1 — the exact resolved rows ride the transition and the transfer.
  assert.deepEqual(t0.opts.uids, ['U-P1a', 'U-P2a', 'U-P4a']);
  assert.deepEqual(res.aj.baleUids, ['U-P1a', 'U-P2a', 'U-P4a']);
  assert.equal(res.short, true);
  assert.deepEqual(res.conflicts, [], 'nothing lost to a concurrent transaction');
  // TRF-12 — the per-line bale numbers are stored so cards can print them
  // in brackets on each row.
  assert.deepEqual(res.aj.dispatched, [
    { design: 'Rose', shade: 'Red', requested: 2, sent: 2, bales: ['P1', 'P2'] },
    { design: 'Lily', shade: 'Blue', requested: 2, sent: 1, bales: ['P4'] },
  ]);
  // EDB-3 — an admin's direct dispatch first names its bales on its row
  // (pendingDispatch, direct, stage unchanged); the flip's patch follows.
  assert.equal(calls.ajPatches[0].patch.pendingDispatch.direct, true);
  assert.equal(calls.ajPatches[0].patch.stage, undefined);
  assert.equal(calls.ajPatches[1].patch.stage, 'in_transit');
  assert.deepEqual(calls.ajPatches[1].patch.bales, ['P1', 'P2', 'P4']);
  assert.equal(calls.ajPatches[1].patch.pendingDispatch, null);
});

test('dispatch: fails when NO line has stock; refuses wrong stage', async () => {
  stub(ROW('requested'), [] /* empty warehouse */);
  const res = await transferService.dispatch('TR-1', 'abdul', [['P1', 'P2'], ['P4']]);
  assert.equal(res.ok, false);
  assert.match(res.message, /No stock left/);
  // TRF-15 — a dispatch without explicit picks is refused outright.
  stub(ROW('requested'));
  const noPicks = await transferService.dispatch('TR-1', 'abdul');
  assert.equal(noPicks.ok, false);
  assert.match(noPicks.message, /explicitly picked/);
  stub(ROW('in_transit'));
  assert.equal((await transferService.dispatch('TR-1', 'abdul')).ok, false);
});

// In-transit fixture: the bales sit at the DESTINATION (dispatch stamped it).
const IN_TRANSIT_INV = [
  { rowIndex: 2, baleUid: 'U-P1a', packageNo: 'P1', design: 'Rose', shade: 'Red', warehouse: 'Kano office', status: 'in_transit' },
  { rowIndex: 3, baleUid: 'U-P2a', packageNo: 'P2', design: 'Rose', shade: 'Red', warehouse: 'Kano office', status: 'in_transit' },
  { rowIndex: 5, baleUid: 'U-P4a', packageNo: 'P4', design: 'Lily', shade: 'Blue', warehouse: 'Kano office', status: 'in_transit' },
  // Same printed number ELSEWHERE, also in transit — must never be touched.
  { rowIndex: 9, baleUid: 'U-P1x', packageNo: 'P1', design: 'Other', shade: '1', warehouse: 'PH', status: 'in_transit' },
];

test('confirmReceipt: unlocks the LOGGED bales (uid-exact), closes row, logs transaction', async () => {
  const calls = stub(ROW('in_transit', {
    bales: ['P1', 'P2', 'P4'], baleUids: ['U-P1a', 'U-P2a', 'U-P4a'],
    dispatched: [{ design: 'Rose', shade: 'Red', requested: 2, sent: 2 }, { design: 'Lily', shade: 'Blue', requested: 2, sent: 1 }],
  }), IN_TRANSIT_INV);
  const res = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(res.ok, true);
  assert.equal(res.mismatch, null, 'all logged rows matched');
  const t0 = calls.transitions[0];
  assert.deepEqual(t0.opts.uids, ['U-P1a', 'U-P2a', 'U-P4a'], 'uid-exact — the PH P1 is untouchable');
  assert.equal(t0.from, 'in_transit');
  assert.equal(t0.to, 'available');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'approved' });
  assert.equal(calls.txns[0].qty, 3, 'transaction logs actually-sent count');
  assert.equal(calls.txns[0].before, 'Lagos');
  assert.equal(calls.txns[0].after, 'Kano office');
});

test('confirmReceipt: pre-uid transfer falls back to printed numbers SCOPED to its destination', async () => {
  const calls = stub(ROW('in_transit', { bales: ['P1', 'P2', 'P4'] }), IN_TRANSIT_INV);
  const res = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(res.ok, true);
  assert.equal(res.mismatch, null);
  assert.equal(calls.transitions[0].opts.warehouse, 'Kano office', 'legacy fallback stays inside aj.to');
});

test('confirmReceipt: fewer rows than logged closes WITH a mismatch flag, never silently', async () => {
  const calls = stub(ROW('in_transit', {
    bales: ['P1', 'P2', 'P4'], baleUids: ['U-P1a', 'U-P2a', 'U-P4a'],
  }), IN_TRANSIT_INV.filter((r) => r.baleUid !== 'U-P2a')); // P2 hand-edited away
  const res = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(res.ok, true, 'goods physically arrived — still closes');
  assert.ok(res.mismatch, 'mismatch surfaced');
  assert.equal(res.mismatch.flippedRows, 2);
  assert.ok(calls.audits.some((a) => a.event === 'transfer.receive_mismatch'), 'audited');
});

test('confirmReceipt: refuses before dispatch', async () => {
  stub(ROW('requested'));
  assert.equal((await transferService.confirmReceipt('TR-1', 'musa')).ok, false);
});

test('abort pre-dispatch = declined, NOTHING reverted (nothing was moved)', async () => {
  const calls = stub(ROW('requested'));
  const res = await transferService.abort('TR-1', 'abdul');
  assert.equal(res.kind, 'declined');
  assert.equal(calls.transitions.length, 0, 'no inventory touch');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'rejected' });
  assert.equal(calls.audits[0].event, 'transfer.declined');
});

test('abort post-dispatch = rejected, logged bales revert to source', async () => {
  const calls = stub(ROW('in_transit', { bales: ['P1', 'P2'], baleUids: ['U-P1a', 'U-P2a'] }), IN_TRANSIT_INV);
  const res = await transferService.abort('TR-1', 'musa');
  assert.equal(res.kind, 'rejected');
  const t0 = calls.transitions[0];
  assert.deepEqual(t0.pkgs, ['P1', 'P2']);
  assert.equal(t0.from, 'in_transit');
  assert.equal(t0.to, 'available');
  assert.equal(t0.wh, 'Lagos');
  assert.deepEqual(t0.opts.uids, ['U-P1a', 'U-P2a'], 'uid-exact revert');
  assert.equal(res.mismatch, null);
  const again = await transferService.abort('TR-1', 'musa');
  assert.equal(again.ok, false, 'terminal rows refuse further aborts');
});

test('getOpenTransfers filters to pending transfer_stock rows', async () => {
  stub(ROW('requested'));
  assert.equal((await transferService.getOpenTransfers()).length, 1);
  approvalQueueRepository.getAllPending = async () => [
    { requestId: 'X', status: 'pending', actionJSON: { action: 'update_price' } },
  ];
  assert.equal((await transferService.getOpenTransfers()).length, 0);
});

test('SEC-P2 H3: concurrent double-dispatch transitions bales only once', async () => {
  const calls = stub(ROW('requested'));
  // Both taps fire "at once"; the per-request lock must serialize them so the
  // second sees stage=in_transit and bails instead of re-transitioning.
  const [r1, r2] = await Promise.all([
    transferService.dispatch('TR-1', 'abdul', [['P1', 'P2'], ['P4']]),
    transferService.dispatch('TR-1', 'abdul', [['P1', 'P2'], ['P4']]),
  ]);
  const okCount = [r1, r2].filter((r) => r.ok).length;
  assert.equal(okCount, 1, 'exactly one dispatch succeeds');
  assert.equal(calls.transitions.length, 1, 'bales transitioned exactly once');
  const loser = [r1, r2].find((r) => !r.ok);
  assert.match(loser.message, /cannot dispatch/);
});

test('SEC-P2 H3: dispatch racing abort — bales are not both moved and reverted', async () => {
  const calls = stub(ROW('requested'));
  const [d, a] = await Promise.all([
    transferService.dispatch('TR-1', 'abdul'),
    transferService.abort('TR-1', 'admin1'),
  ]);
  // Whichever wins the lock first: if dispatch wins, abort then sees
  // stage=in_transit and reverts (rejected); if abort wins (declined),
  // dispatch sees status=rejected and bails. Either way the row ends
  // terminal and inventory nets out — never a half-applied double move.
  assert.ok(d.ok || a.ok, 'at least one op resolves the row');
  assert.deepEqual(calls.statusUpdates.map((s) => s.status).filter(Boolean).slice(-1), ['rejected']);
});

/* ── TRF-21 — partial receipt (owner, 30-Sep-2026) ─────────────────────── */

const PARTIAL_ROW = () => ROW('in_transit', {
  bales: ['P1', 'P2', 'P4'], baleUids: ['U-P1a', 'U-P2a', 'U-P4a'],
  dispatched: [
    { design: 'Rose', shade: 'Red', requested: 2, sent: 2, bales: ['P1', 'P2'] },
    { design: 'Lily', shade: 'Blue', requested: 2, sent: 1, bales: ['P4'] },
  ],
});

test('TRF-21 receiptState: nothing received → not partial; a stray number is ignored', () => {
  const none = transferService.receiptState(PARTIAL_ROW().actionJSON);
  assert.deepEqual(none.remaining, ['P1', 'P2', 'P4']);
  assert.equal(none.partial, false);
  const some = transferService.receiptState({ ...PARTIAL_ROW().actionJSON, receivedBales: ['P1', 'ZZ', 'P1'], receivedUids: ['U-P1a'] });
  assert.deepEqual(some.received, ['P1'], 'dedup + only numbers the transfer carries');
  assert.deepEqual(some.remaining, ['P2', 'P4']);
  assert.deepEqual(some.remainingUids, ['U-P2a', 'U-P4a']);
  assert.equal(some.partial, true);
  const all = transferService.receiptState({ ...PARTIAL_ROW().actionJSON, receivedBales: ['P1', 'P2', 'P4'] });
  assert.equal(all.partial, false, 'everything received is not "partial"');
});

test('TRF-21 a delivery of ONE bale flips only its rows, keeps the row open, books one Transactions row', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  const res = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(res.ok, true);
  assert.equal(res.closed, false);
  assert.deepEqual(res.received, ['P1']);
  assert.deepEqual(res.remaining, ['P2', 'P4']);
  assert.equal(res.mismatch, null);
  const t0 = calls.transitions[0];
  assert.deepEqual(t0.pkgs, ['P1']);
  assert.deepEqual(t0.opts.uids, ['U-P1a'], 'uid-exact subset: the PH P1 is untouchable');
  assert.equal(t0.from, 'in_transit');
  assert.equal(t0.to, 'available');
  assert.equal(calls.statusUpdates.length, 0, 'the row stays pending / in_transit');
  const patch = calls.ajPatches[0].patch;
  assert.deepEqual(patch.receivedBales, ['P1']);
  assert.deepEqual(patch.receivedUids, ['U-P1a']);
  assert.equal(patch.receipts.length, 1);
  assert.deepEqual(patch.receipts[0].bales, ['P1']);
  assert.equal(patch.receipts[0].by, 'musa');
  assert.ok(patch.lastReceivedAt);
  assert.equal(calls.txns.length, 1);
  assert.equal(calls.txns[0].qty, 1, 'one Transactions row per delivery, the bales of that day');
  assert.equal(calls.txns[0].design, 'Rose', 'the delivery names its own design');
  assert.ok(calls.audits.some((a) => a.event === 'transfer.partly_received'));
  assert.ok(!calls.audits.some((a) => a.event === 'transfer.received'));
  const row = await approvalQueueRepository.getByRequestId('TR-1');
  assert.equal(row.status, 'pending');
  assert.equal(row.actionJSON.stage, 'in_transit');
  const inv = await inventoryRepository.getAll();
  assert.equal(inv.find((r) => r.baleUid === 'U-P1a').status, 'available');
  assert.equal(inv.find((r) => r.baleUid === 'U-P2a').status, 'in_transit', 'the rest stay on the road');
  assert.equal(inv.find((r) => r.baleUid === 'U-P1x').status, 'in_transit', 'same number elsewhere untouched');
});

test('TRF-21 the last delivery closes the transfer; the record shows both deliveries', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  const res = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P2', 'P4'] });
  assert.equal(res.ok, true);
  assert.equal(res.closed, true);
  assert.deepEqual(res.remaining, []);
  assert.deepEqual(calls.transitions[1].opts.uids, ['U-P2a', 'U-P4a'], 'all outstanding uids, no sheet lookup needed');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'approved' });
  const patch = calls.ajPatches[1].patch;
  assert.deepEqual(patch.receivedBales, ['P1', 'P2', 'P4']);
  assert.equal(patch.receipts.length, 2);
  assert.equal(calls.txns.length, 2);
  assert.equal(calls.txns[1].qty, 2);
  assert.equal(calls.txns[1].design, 'Rose+Lily');
  assert.ok(calls.audits.some((a) => a.event === 'transfer.received'));
  const again = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(again.ok, false, 'a closed transfer takes no more deliveries');
});

test('TRF-21 an already-received bale is dropped from a later delivery; nothing new = refused', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  const dup = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(dup.ok, false, 'a stale picker card cannot count a bale twice');
  assert.match(dup.message, /none of those bales is still on the road/);
  assert.equal(calls.transitions.length, 1);
  const mixed = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1', 'P2', 'ZZ'] });
  assert.equal(mixed.ok, true);
  assert.deepEqual(mixed.received, ['P2'], 'only the outstanding number counts');
  assert.deepEqual(mixed.remaining, ['P4']);
});

test('TRF-21 ticking EVERY outstanding bale at once is the pre-TRF-21 receipt, byte for byte', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  const res = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1', 'P2', 'P4'] });
  assert.equal(res.ok, true);
  assert.equal(res.closed, true);
  assert.deepEqual(calls.transitions[0].opts.uids, ['U-P1a', 'U-P2a', 'U-P4a']);
  assert.equal(calls.ajPatches.length, 0, 'a single all-at-once receipt writes no delivery record');
  assert.equal(calls.txns[0].qty, 3, 'transaction logs the whole sent count as before');
  assert.equal(calls.txns[0].design, 'Rose+Lily');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'approved' });
});

test('TRF-21 reject after a partial delivery returns ONLY the bales still on the road', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  const res = await transferService.abort('TR-1', 'musa');
  assert.equal(res.ok, true);
  assert.equal(res.kind, 'rejected');
  assert.deepEqual(res.returned, ['P2', 'P4']);
  assert.deepEqual(res.kept, ['P1']);
  const t1 = calls.transitions[1];
  assert.deepEqual(t1.pkgs, ['P2', 'P4']);
  assert.deepEqual(t1.opts.uids, ['U-P2a', 'U-P4a'], 'the received row is never sent home');
  assert.equal(t1.wh, 'Lagos');
  assert.equal(res.mismatch, null);
  const inv = await inventoryRepository.getAll();
  assert.equal(inv.find((r) => r.baleUid === 'U-P1a').status, 'available');
  assert.equal(inv.find((r) => r.baleUid === 'U-P1a').warehouse, 'Kano office', 'P1 stays live at the destination');
  assert.equal(inv.find((r) => r.baleUid === 'U-P2a').warehouse, 'Lagos');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'rejected' });
});

test('TRF-21 a pre-uid transfer receives a subset by printed number, scoped to its destination', async () => {
  const calls = stub(ROW('in_transit', { bales: ['P1', 'P2', 'P4'] }), IN_TRANSIT_INV);
  const res = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(res.ok, true);
  assert.equal(res.closed, false);
  assert.equal(res.mismatch, null);
  const t0 = calls.transitions[0];
  assert.deepEqual(t0.pkgs, ['P1']);
  assert.equal(t0.opts.warehouse, 'Kano office', 'legacy fallback stays inside aj.to');
  assert.equal(t0.opts.uids, undefined);
  const inv = await inventoryRepository.getAll();
  assert.equal(inv.find((r) => r.baleUid === 'U-P1x').status, 'in_transit', 'PH P1 untouched');
});

test('TRF-21 a picked bale whose rows were hand-edited away is a mismatch, recorded received, never an unscoped flip', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV.filter((r) => r.baleUid !== 'U-P1a'));
  const res = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(res.ok, true, 'goods physically arrived — the delivery still records');
  assert.ok(res.mismatch);
  assert.equal(res.mismatch.expectedBales, 1);
  assert.equal(res.mismatch.flippedBales, 0);
  assert.equal(calls.transitions.length, 0, 'no uid resolved → nothing flipped (the PH P1 must not be touched)');
  assert.ok(calls.audits.some((a) => a.event === 'transfer.receive_mismatch'));
  assert.deepEqual(calls.ajPatches[0].patch.receivedBales, ['P1']);
  assert.deepEqual(calls.ajPatches[0].patch.receivedUids, [], 'no row claimed');
});

test('TRF-21 the receipt photo is stamped on ITS delivery, so the next delivery\'s photo does not erase it', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  const d1 = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(d1.delivery, 1);
  const d2 = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P2', 'P4'] });
  assert.equal(d2.delivery, 2);
  // The photos land in the OTHER order (the first archive was slow): each is
  // stamped on the delivery it names, never on "the newest".
  await transferService.attachDoc('TR-1', 'receive', { url: 'https://drive/two', fileId: 'F2', mime: 'image/jpeg', by: 'musa', delivery: 2 });
  await transferService.attachDoc('TR-1', 'receive', { url: 'https://drive/one', fileId: 'F1', mime: 'image/jpeg', by: 'musa', delivery: 1 });
  const row = await approvalQueueRepository.getByRequestId('TR-1');
  assert.equal(row.actionJSON.receiveDoc.url, 'https://drive/one', 'receiveDoc is the latest attach, as before');
  assert.equal(row.actionJSON.receipts[0].doc.url, 'https://drive/one');
  assert.equal(row.actionJSON.receipts[1].doc.url, 'https://drive/two');
  // A post-hoc attach (legacy Attach button) names no delivery: receiveDoc only.
  await transferService.attachDoc('TR-1', 'receive', { url: 'https://drive/three', fileId: 'F3', mime: 'image/jpeg', by: 'musa' });
  const row2 = await approvalQueueRepository.getByRequestId('TR-1');
  assert.equal(row2.actionJSON.receiveDoc.url, 'https://drive/three');
  assert.equal(row2.actionJSON.receipts[1].doc.url, 'https://drive/two', 'no delivery named — no entry touched');
  assert.ok(calls.ajPatches.length >= 4);
});

test('TRF-21 review: a row whose record says every bale arrived but is still open is closed, nothing flipped or booked twice', async () => {
  const calls = stub(ROW('in_transit', {
    bales: ['P1', 'P2', 'P4'], baleUids: ['U-P1a', 'U-P2a', 'U-P4a'],
    receivedBales: ['P1', 'P2', 'P4'], receivedUids: ['U-P1a', 'U-P2a', 'U-P4a'],
    receipts: [{ bales: ['P1'] }, { bales: ['P2', 'P4'] }],
  }), IN_TRANSIT_INV.map((r) => (r.warehouse === 'Kano office' ? { ...r, status: 'available' } : r)));
  const res = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(res.ok, true);
  assert.equal(res.closed, true);
  assert.equal(res.recovered, true);
  assert.equal(calls.transitions.length, 0, 'nothing flipped');
  assert.equal(calls.txns.length, 0, 'nothing booked again');
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'approved' });
  assert.ok(calls.audits.some((a) => a.event === 'transfer.received'));
  const viaTicks = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.equal(viaTicks.ok, false, 'closed now');
});

test('TRF-21 review: the closing delivery writes the status BEFORE the record patch', async () => {
  const calls = stub(PARTIAL_ROW(), IN_TRANSIT_INV);
  await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  const order = [];
  const origStatus = approvalQueueRepository.updateStatus;
  const origPatch = approvalQueueRepository.updateActionJSON;
  approvalQueueRepository.updateStatus = async (...a) => { order.push('status'); return origStatus(...a); };
  approvalQueueRepository.updateActionJSON = async (...a) => { order.push('patch'); return origPatch(...a); };
  const res = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P2', 'P4'] });
  assert.equal(res.closed, true);
  assert.deepEqual(order, ['status', 'patch']);
  assert.equal(calls.txns.length, 2);
});

test('TRF-21 review: a load carrying the same printed number twice is received in one go only', async () => {
  const twoTwelves = [
    { rowIndex: 2, baleUid: 'U-12a', packageNo: '12', design: 'Rose', shade: 'Red', warehouse: 'Kano office', status: 'in_transit' },
    { rowIndex: 3, baleUid: 'U-12b', packageNo: '12', design: 'Lily', shade: 'Blue', warehouse: 'Kano office', status: 'in_transit' },
  ];
  const calls = stub(ROW('in_transit', {
    bales: ['12', '12'], baleUids: ['U-12a', 'U-12b'],
    dispatched: [{ design: 'Rose', shade: 'Red', requested: 1, sent: 1, bales: ['12'] }, { design: 'Lily', shade: 'Blue', requested: 1, sent: 1, bales: ['12'] }],
  }), twoTwelves);
  const sub = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['12'] });
  assert.equal(sub.ok, false, 'a number-keyed subset cannot tell the two bales apart');
  assert.match(sub.message, /same bale number more than once/);
  assert.equal(calls.transitions.length, 0);
  const all = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(all.ok, true);
  assert.equal(all.closed, true);
  assert.equal(all.mismatch, null, 'two rows flipped for two uids — no false mismatch on the whole-load path');
  assert.equal(calls.txns[0].qty, 2);
});

test('TRF-21 review: reject after a mismatch delivery keeps the bale the card said stays', async () => {
  // P1's row lost its number by hand (uid intact, still in_transit): the
  // delivery of P1 matched no row, so U-P1a stayed in the outstanding uids.
  const inv = IN_TRANSIT_INV.map((r) => (r.baleUid === 'U-P1a' ? { ...r, packageNo: 'P1x' } : r));
  const calls = stub(PARTIAL_ROW(), inv);
  const d = await transferService.confirmReceipt('TR-1', 'musa', { bales: ['P1'] });
  assert.ok(d.mismatch, 'delivery recorded with a mismatch');
  const res = await transferService.abort('TR-1', 'musa');
  assert.equal(res.kind, 'rejected');
  const t = calls.transitions[calls.transitions.length - 1];
  assert.ok(!t.opts.uids.includes('U-P1a'), `U-P1a must not go home, got ${t.opts.uids}`);
  assert.deepEqual(t.opts.uids, ['U-P2a', 'U-P4a']);
});

test('TRF-21 a row that logged no bales at dispatch still settles on ✅ Received (pre-TRF-21 close)', async () => {
  const calls = stub(ROW('in_transit', { bales: [] }), IN_TRANSIT_INV);
  const res = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(res.ok, true);
  assert.equal(res.closed, true);
  assert.equal(res.mismatch, null);
  assert.deepEqual(calls.statusUpdates[0], { id: 'TR-1', status: 'approved' });
  assert.equal(calls.ajPatches.length, 0);
});
