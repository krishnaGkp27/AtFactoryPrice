'use strict';

/**
 * TRF-26 — the transfer service with complete bales and loose thans, driven
 * through the REAL inventoryRepository / stockEngine on a fake Inventory
 * sheet (sheetsClient stubbed): the guards of the write itself are part of
 * what is tested. Spec: specs/TRF-26_BALES_AND_LOOSE_THANS.md §5c, §5i.
 * Made-up names and numbers; no credentials, no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const sheets = require('../../../src/repositories/sheetsClient');
const inventoryRepository = require('../../../src/repositories/inventoryRepository');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const transactionsRepository = require('../../../src/repositories/transactionsRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const baleMovementLog = require('../../../src/services/baleMovementLog');
const idGenerator = require('../../../src/utils/idGenerator');
const mutex = require('../../../src/utils/asyncMutex');
const transferService = require('../../../src/services/transferService');
const U = require('../../../src/services/transferUnits');

const COL = { A: 0, D: 3, E: 4, F: 5, G: 6, H: 7, I: 8, P: 15, R: 17, S: 18, V: 21 };
const colIndex = (letters) => letters.split('').reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;

/** One sheet row: [A pkg … D design, E shade, F than, G yards, H status, I store … R uid, S added … V container]. */
function cells(pkg, than, o = {}) {
  const r = new Array(23).fill('');
  r[COL.A] = pkg; r[COL.D] = o.design || '9031-C'; r[COL.E] = o.shade !== undefined ? o.shade : '3';
  r[COL.F] = String(than); r[COL.G] = '30'; r[COL.H] = o.status || 'available'; r[COL.I] = o.wh || 'Store A';
  r[COL.R] = o.uid !== undefined ? o.uid : `U-${pkg}-${than}`; r[COL.S] = '2026-01-01'; r[COL.V] = o.c || 'Dec26';
  return r;
}

/** The fake world: a sheet, a queue row, recorders. */
function world(sheetRows, row) {
  const store = sheetRows.map((r) => [...r]);
  const calls = { transitions: [], batches: [], ajPatches: [], statusUpdates: [], txns: [], audits: [], order: [] };
  let current = row ? JSON.parse(JSON.stringify(row)) : null;
  let extraPending = [];
  sheets.readRange = async (sheet) => (sheet === 'Inventory' ? store.map((r) => [...r]) : []);
  sheets.updateRange = async () => {};
  sheets.appendRows = async () => {};
  sheets.batchUpdateRanges = async (sheet, updates) => {
    calls.batches.push({ sheet, updates });
    if (sheet !== 'Inventory') return;
    for (const u of updates) {
      const m = /^([A-Z]+)(\d+)(?::([A-Z]+)\d+)?$/.exec(u.range);
      const rowAt = store[Number(m[2]) - 2];
      u.values[0].forEach((v, k) => { rowAt[colIndex(m[1]) + k] = v; });
    }
  };
  baleMovementLog.record = async (moved) => moved.length;
  const realTransition = world.realTransition;
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    calls.transitions.push({ pkgs: [...(pkgs || [])], from, to, wh, opts });
    calls.order.push('flip');
    return realTransition(pkgs, from, to, wh, opts);
  };
  approvalQueueRepository.getByRequestId = async () => (current ? JSON.parse(JSON.stringify(current)) : null);
  approvalQueueRepository.getAllPending = async () => [...(current && current.status === 'pending' ? [JSON.parse(JSON.stringify(current))] : []), ...extraPending];
  approvalQueueRepository.updateStatus = async (id, status) => { calls.statusUpdates.push({ id, status }); current.status = status; return true; };
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    calls.ajPatches.push({ id, patch: JSON.parse(JSON.stringify(patch)) });
    calls.order.push(patch.pendingDispatch ? 'park' : 'patch');
    current.actionJSON = { ...current.actionJSON, ...patch };
    return true;
  };
  transactionsRepository.append = async (t) => { calls.txns.push(t); };
  auditLogRepository.append = async (event, meta) => { calls.audits.push({ event, meta }); };
  inventoryRepository.invalidateCache();
  return {
    store, calls,
    get row() { return current; },
    set pending(list) { extraPending = list; },
    statusOf: (uid) => (store.find((r) => r[COL.R] === uid) || [])[COL.H],
    whOf: (uid) => (store.find((r) => r[COL.R] === uid) || [])[COL.I],
  };
}
world.realTransition = inventoryRepository.transitionBales;

const ROW = (lines, extra = {}) => ({
  requestId: 'TR-20261219-001', user: 'req1', status: 'pending',
  actionJSON: {
    action: 'transfer_stock', from: 'Store A', to: 'Store B', unitMode: 'bt', lines,
    dispatcher: 'disp1', receiver: 'recv1', stage: 'requested', ...extra,
  },
});

/** 8801 / 8802 complete (2 thans each), 8803 opened (2 left + 1 sold), 8804 opened with two LEGACY thans. */
const SHEET = () => [
  cells('8801', 1), cells('8801', 2),
  cells('8802', 1), cells('8802', 2),
  cells('8803', 1), cells('8803', 2), cells('8803', 3, { status: 'sold' }),
  cells('8804', 1, { uid: '' }), cells('8804', 2, { uid: '' }), cells('8804', 3, { status: 'sold', uid: 'U-8804-3' }),
];
const LINES = [{ design: '9031-C', shade: '3', qty: 2, thans: 3 }];
const PICKS = () => ({ v: 2, lines: [{
  b: [{ n: '8801', c: 'Dec26' }, { n: '8802', c: 'Dec26' }],
  t: [{ u: 'U-8803-1', r: 6, n: '8803', th: '1', c: 'Dec26' }, { u: 'U-8803-2', r: 7, n: '8803', th: '2', c: 'Dec26' },
    // the first legacy than of 8804, picked before any id was written (row 9)
    { u: 'BAL-LEGACY-9', r: 9, n: '8804', th: '1', c: 'Dec26' }],
}] });

function mintSame() {
  // The generator repeats itself (the 4-char tail is not collision-proof):
  // the dispatch must still give two legacy thans two ids.
  const orig = idGenerator.baleUid;
  // Its first answer is an id already on the sheet (8801's first than).
  const queue = ['U-8801-1', 'BAL-SAME', 'BAL-SAME', 'BAL-NEXT', 'BAL-LAST'];
  idGenerator.baleUid = () => queue.shift() || `BAL-${Math.random()}`;
  return () => { idGenerator.baleUid = orig; };
}

function assertFlipsClean(calls) {
  for (const t of calls.transitions) {
    assert.ok(Array.isArray(t.opts.uids) && t.opts.uids.length > 0, 'a flip never runs without row ids');
    assert.ok(!t.pkgs.some((p) => U.isLooseToken(p)), `no token in a number list: ${t.pkgs}`);
  }
}

test('park (non-admin): picks stored with real ids, the goods named, nothing flipped', async () => {
  const restore = mintSame();
  try {
    const w = world(SHEET(), ROW(LINES));
    const res = await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
    assert.equal(res.ok, true);
    assert.equal(res.review, true);
    assert.equal(w.calls.transitions.length, 0, 'nothing flips at review');
    const pd = w.row.actionJSON.pendingDispatch;
    assert.equal(w.row.actionJSON.stage, 'admin_review');
    assert.equal(pd.mode, 'bt');
    assert.deepEqual(pd.bales, ['8801', '8802']);
    assert.deepEqual(pd.openedBales, ['8803', '8804']);
    assert.equal(pd.baleUids.length, 7);
    const legacyPick = pd.picks.lines[0].t[2];
    assert.equal(legacyPick.u, 'BAL-SAME', 'the legacy pick carries the id minted for it');
    // ensureRowUids minted unique ids: the repeat was refused.
    assert.equal(w.store[7][COL.R], 'BAL-SAME');
    assert.equal(w.store[8][COL.R], '', 'the unticked legacy than gets no id');
    assert.deepEqual(pd.dispatched[0].looseFrom, [{ packageNo: '8803', thans: 2 }, { packageNo: '8804', thans: 1 }]);
    assert.equal(pd.dispatched[0].thans, 3);
  } finally { restore(); }
});

test('replay (admin approves): exactly the picked rows move; units, opened bales, totals recorded', async () => {
  const restore = mintSame();
  try {
    const w = world(SHEET(), ROW(LINES));
    await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
    const res = await transferService.approveDispatch('TR-20261219-001', 'admin9');
    assert.equal(res.ok, true, res.message);
    const aj = w.row.actionJSON;
    assert.equal(aj.stage, 'in_transit');
    assert.deepEqual(aj.units, ['8801', '8802', 't#0']);
    assert.deepEqual(aj.bales, ['8801', '8802']);
    assert.deepEqual(aj.openedBales, ['8803', '8804']);
    assert.equal(aj.baleUids.length, 7);
    assert.equal(aj.pendingDispatch, null);
    assert.equal(aj.differs, false);
    assert.equal(aj.approvedBy, 'admin9');
    assert.equal(w.statusOf('BAL-SAME'), 'in_transit', 'the ticked legacy than moved');
    assert.equal(w.store[8][COL.H], 'available', 'its untouched sibling stayed');
    assert.equal(w.statusOf('U-8801-1'), 'in_transit');
    assert.equal(w.whOf('U-8801-1'), 'Store B');
    const t = w.calls.transitions[0];
    assert.equal(t.opts.uniqueUids, true);
    assert.equal(t.opts.wholeGroups.length, 2);
    // Review of step 1 (F3): a loose than's expectation also names the line's shade and its container.
    assert.deepEqual(t.opts.expect.get('U-8803-1'), { n: '8803', design: '9031-C', warehouse: 'Store A', shade: '3', container: 'Dec26' });
    assertFlipsClean(w.calls);
    assert.equal(U.totalLine(aj), 'Total thans: 7 (4 in 2 bales + 3 loose)');
  } finally { restore(); }
});

test('two legacy thans of one bale picked together get two ids, even when the generator repeats', async () => {
  const restore = mintSame();
  try {
    const w = world(SHEET(), ROW([{ design: '9031-C', shade: '3', qty: 0, thans: 2 }]));
    const res = await transferService.dispatch('TR-20261219-001', 'admin9', { v: 2, lines: [{ t: [
      { u: 'BAL-LEGACY-9', r: 9, n: '8804', th: '1', c: 'Dec26' }, { u: 'BAL-LEGACY-10', r: 10, n: '8804', th: '2', c: 'Dec26' }] }] });
    assert.equal(res.ok, true, res.message);
    assert.equal(w.store[7][COL.R], 'BAL-SAME');
    assert.equal(w.store[8][COL.R], 'BAL-NEXT');
    assert.equal(w.row.actionJSON.dispatched[0].thans, 2);
  } finally { restore(); }
});

test('a bale switch raised between the first freeze and the park stops the flip and takes the park off', async () => {
  const w = world(SHEET(), ROW(LINES));
  const origEnsure = inventoryRepository.ensureRowUids;
  inventoryRepository.ensureRowUids = async (rows, opts) => {
    w.pending = [{ requestId: 'R-SW2', status: 'pending', actionJSON: { action: 'switch_bales', warehouse: 'Store A', a: { packageNo: '8804' }, b: { packageNo: '9998' } } }];
    return origEnsure(rows, opts);
  };
  try {
    const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
    assert.equal(res.ok, false);
    assert.match(res.message, /bale switch/);
    assert.equal(w.calls.transitions.length, 0);
    assert.equal(w.row.actionJSON.pendingDispatch, null, 'the park is taken off again');
  } finally { inventoryRepository.ensureRowUids = origEnsure; }
});

test('admin direct dispatch: freeze → ids → park (naming opened bales) → freeze → flip', async () => {
  const w = world(SHEET(), ROW(LINES));
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(w.calls.order.slice(0, 3), ['park', 'flip', 'patch']);
  const park = w.calls.ajPatches[0].patch.pendingDispatch;
  assert.equal(park.direct, true);
  assert.deepEqual(park.openedBales, ['8803', '8804']);
  assert.ok(w.calls.batches.findIndex((b) => b.updates.some((u) => u.range.startsWith('R'))) >= 0, 'ids written');
  assert.equal(w.row.actionJSON.pendingDispatch, null);
});

test('replay refused by a waiting bale switch leaves pendingDispatch untouched', async () => {
  const w = world(SHEET(), ROW(LINES));
  await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
  const before = JSON.stringify(w.row.actionJSON.pendingDispatch);
  // A waiting switch of 8803 (an OPENED bale of the load) in the source store.
  w.pending = [{ requestId: 'R-SW1', status: 'pending', actionJSON: { action: 'switch_bales', warehouse: 'Store A', a: { packageNo: '8803' }, b: { packageNo: '9999' } } }];
  const patches = w.calls.ajPatches.length;
  const res = await transferService.approveDispatch('TR-20261219-001', 'admin9');
  assert.equal(res.ok, false);
  assert.match(res.message, /bale switch/);
  assert.equal(w.calls.transitions.length, 0);
  assert.equal(w.calls.ajPatches.length, patches, 'no write to the row');
  assert.equal(JSON.stringify(w.row.actionJSON.pendingDispatch), before);
});

test('a complete bale opened between review and approval is dropped as no longer complete, never recorded loose', async () => {
  const w = world(SHEET(), ROW(LINES));
  await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
  w.store[0][COL.H] = 'sold'; // 8801/1 sold in between
  const res = await transferService.approveDispatch('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  const aj = w.row.actionJSON;
  assert.deepEqual(aj.bales, ['8802']);
  assert.ok(!aj.openedBales.includes('8801'));
  assert.equal(w.statusOf('U-8801-2'), 'available', 'nothing of 8801 moved');
  assert.deepEqual(res.dropped.filter((d) => d.n === '8801').map((d) => d.why), ['no longer complete']);
  assert.deepEqual(res.conflicts, ['8801']);
  assert.equal(aj.differs, true);
  assert.equal(aj.short, true);
});

test('a sale inside the window (after the read, before the write): the write leaves the whole group', async () => {
  const w = world(SHEET(), ROW(LINES));
  const origEnsure = inventoryRepository.ensureRowUids;
  inventoryRepository.ensureRowUids = async (rows, opts) => {
    const out = await origEnsure(rows, opts);
    w.store[2][COL.H] = 'sold'; // 8802/1 sold while the dispatch is between its read and its flip
    return out;
  };
  try {
    const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
    assert.equal(res.ok, true, res.message);
    assert.equal(w.statusOf('U-8802-2'), 'available', 'the other than of 8802 did not go');
    assert.equal(w.calls.transitions.length, 1, 'left by the write itself: nothing had to be put back');
    assert.equal(w.calls.transitions[0].opts.wholeGroups.length, 2);
    assert.deepEqual(w.row.actionJSON.bales, ['8801']);
    assert.ok(!w.row.actionJSON.openedBales.includes('8802'));
    assert.deepEqual(res.dropped.filter((d) => d.n === '8802').map((d) => d.why), ['no longer complete']);
  } finally { inventoryRepository.ensureRowUids = origEnsure; }
});

test('a loose than sold before the replay is dropped; a loose row renumbered by a switch is dropped as moved', async () => {
  const w = world(SHEET(), ROW(LINES));
  await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
  w.store[4][COL.H] = 'sold'; // 8803/1
  w.store[5][COL.A] = '7777'; // 8803/2 now carries another number (same id)
  const res = await transferService.approveDispatch('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.deepEqual(res.dropped.filter((d) => d.th !== undefined).map((d) => [d.n, d.why]), [['8803', 'gone'], ['8803', 'moved']]);
  assert.equal(w.statusOf('U-8803-2'), 'available');
  assert.deepEqual(w.row.actionJSON.openedBales, ['8804']);
  assert.equal(w.row.actionJSON.dispatched[0].thans, 1);
});

test('the legacy body refuses array picks on a row with loose thans or a qty-0 line', async () => {
  const w = world(SHEET(), ROW([{ design: '9031-C', shade: '3', qty: 0, thans: 2 }]));
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', [['8803']]);
  assert.equal(res.ok, false);
  assert.equal(res.message, 'This load must be picked again.');
  assert.equal(w.calls.transitions.length, 0);
  assert.equal(w.calls.ajPatches.length, 0);
  const w2 = world(SHEET(), ROW([{ design: '9031-C', shade: '3', qty: 2, thans: 1 }]));
  const res2 = await transferService.submitForAdminReview('TR-20261219-001', 'disp1', [['8801', '8802']]);
  assert.equal(res2.ok, false);
  assert.equal(w2.calls.ajPatches.length, 0);
});

test('legacy array picks on a legacy row: today\'s path, today\'s write (no new options, no new fields)', async () => {
  const legacyRow = ROW([{ design: '9031-C', shade: '3', qty: 2 }]);
  delete legacyRow.actionJSON.unitMode;
  const w = world(SHEET(), legacyRow);
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', [['8801', '8803']], { leftOn: '2026-12-19' });
  assert.equal(res.ok, true);
  const t = w.calls.transitions[0];
  assert.deepEqual(t.pkgs, ['8801', '8803']);
  assert.deepEqual(Object.keys(t.opts).sort(), ['expect', 'fromWarehouse', 'kind', 'on', 'ref', 'uids', 'user']);
  const aj = w.row.actionJSON;
  assert.equal(aj.units, undefined);
  assert.equal(aj.openedBales, undefined);
  assert.deepEqual(aj.dispatched, [{ design: '9031-C', shade: '3', requested: 2, sent: 2, bales: ['8801', '8803'] }]);
  assert.equal(w.statusOf('U-8803-1'), 'in_transit', 'the legacy path still moves a number whole');
});

async function dispatched(lines = LINES, picks = PICKS()) {
  const w = world(SHEET(), ROW(lines));
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', picks, { leftOn: '2026-12-19' });
  assert.equal(res.ok, true, res.message);
  w.calls.transitions.length = 0;
  return w;
}

test('partial receipt by token: only the loose thans of that line move; the bales stay on the road', async () => {
  const w = await dispatched();
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['t#0'] });
  assert.equal(res.ok, true);
  assert.equal(res.closed, false);
  assert.deepEqual(res.received, ['t#0']);
  assert.deepEqual(res.remaining, ['8801', '8802']);
  assert.equal(res.mismatch, null);
  assert.equal(w.statusOf('U-8803-1'), 'available');
  assert.equal(w.whOf('U-8803-1'), 'Store B');
  assert.equal(w.statusOf('U-8801-1'), 'in_transit');
  assert.deepEqual(w.calls.transitions[0].pkgs, [], 'the number list carries no token');
  assert.equal(w.calls.txns[0].qty, 3, 'Transactions counts the thans of the delivery');
  assertFlipsClean(w.calls);
  // The rest arrives: the row closes, the complete bales flip.
  const res2 = await transferService.confirmReceipt('TR-20261219-001', 'recv1');
  assert.equal(res2.closed, true);
  assert.deepEqual(w.calls.transitions[1].pkgs, ['8801', '8802']);
  // Review of step 1 (F6): a delivery of complete bales only counts bales (it was 4 thans).
  assert.equal(w.calls.txns[1].qty, 2);
  assert.equal(w.row.status, 'approved');
  assertFlipsClean(w.calls);
});

test('whole receipt in one go: every unit, numbers only in the number list, one Transactions row in thans', async () => {
  const w = await dispatched();
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1');
  assert.equal(res.ok, true);
  assert.equal(res.closed, true);
  assert.equal(res.mismatch, null);
  assert.deepEqual(w.calls.transitions[0].pkgs, ['8801', '8802']);
  assert.equal(w.calls.transitions[0].opts.uids.length, 7);
  assert.equal(w.calls.txns[0].qty, 7);
  assertFlipsClean(w.calls);
});

test('reject after a partial delivery: only the units still on the road go home', async () => {
  const w = await dispatched();
  await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8801'] });
  const res = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.equal(res.kind, 'rejected');
  assert.deepEqual(res.returned, ['8802', 't#0']);
  assert.equal(res.mismatch, null);
  assert.equal(w.statusOf('U-8801-1'), 'available');
  assert.equal(w.whOf('U-8801-1'), 'Store B', 'a received bale stays where it arrived');
  assert.equal(w.whOf('U-8802-1'), 'Store A');
  assert.equal(w.whOf('U-8803-1'), 'Store A');
  assert.deepEqual(w.calls.transitions[1].pkgs, ['8802']);
  assertFlipsClean(w.calls);
});

test('reject of the whole load: every row home, the number list without tokens', async () => {
  const w = await dispatched();
  const res = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.deepEqual(w.calls.transitions[0].pkgs, ['8801', '8802']);
  assert.equal(w.calls.transitions[0].opts.uids.length, 7);
  assert.equal(w.statusOf('BAL-LEGACY-9') || w.store[7][COL.H], 'available');
  assertFlipsClean(w.calls);
});

test('a token received earlier is never flipped again; a token with no rows on the road reads as a mismatch, flips nothing of it', async () => {
  const w = await dispatched();
  // A hand edit set 8803's loose thans available before the receipt.
  w.store[4][COL.H] = 'available'; w.store[5][COL.H] = 'available'; w.store[7][COL.H] = 'available';
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['t#0'] });
  assert.ok(res.mismatch, 'never silent');
  assertFlipsClean(w.calls);
});

test('a unit whose rows are no longer on the record as on the road never reaches a flip with no ids', async () => {
  const w = await dispatched();
  // An inconsistent record: t#0's rows counted received, the token not.
  w.row.actionJSON.receivedUids = [...w.row.actionJSON.dispatched[0].thanUids];
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['t#0'] });
  assert.equal(res.ok, true);
  assert.ok(res.mismatch, 'never silent');
  assert.equal(w.calls.transitions.length, 0, 'no flip with an empty id list');
  const res2 = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res2.ok, true);
  assertFlipsClean(w.calls);
});

test('report → confirm by another admin: the reported units are received', async () => {
  const w = await dispatched();
  const rep = await transferService.reportReceipt('TR-20261219-001', 'recv1', { bales: ['8802', 't#0'] });
  assert.equal(rep.ok, true);
  assert.deepEqual(rep.bales, ['8802', 't#0']);
  assert.equal(w.calls.transitions.length, 0, 'a report moves nothing');
  const res = await transferService.confirmReportedReceipt('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.deepEqual(res.received, ['8802', 't#0']);
  assert.equal(w.statusOf('U-8802-1'), 'available');
  assert.equal(w.statusOf('U-8801-1'), 'in_transit');
  assertFlipsClean(w.calls);
});

test('report → cancel (send back): nothing moves, the units stay on the road', async () => {
  const w = await dispatched();
  await transferService.reportReceipt('TR-20261219-001', 'recv1', { bales: ['t#0'] });
  const res = await transferService.sendBackReceipt('TR-20261219-001', 'admin9', 'all in one');
  assert.equal(res.ok, true);
  assert.equal(w.calls.transitions.length, 0);
  assert.equal(w.statusOf('U-8803-1'), 'in_transit');
  assert.deepEqual(transferService.receiptState(w.row.actionJSON).remaining, ['8801', '8802', 't#0']);
});

test('receiptState of a units row: bt, units as the list', () => {
  const st = transferService.receiptState({ units: ['8801', 't#0'], baleUids: ['a'], receivedBales: ['t#0'] });
  assert.equal(st.bt, true);
  assert.deepEqual(st.remaining, ['8801']);
  assert.equal(transferService.receiptState({ bales: ['1'] }).bt, false);
});

test('safety net: a complete bale that went in part is put back and reported; if it cannot be, its rows are named loose', async () => {
  const w = world(SHEET(), ROW(LINES));
  // A write that (against its own rule) flipped only one row of 8801.
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    w.calls.transitions.push({ pkgs: [...pkgs], from, to, wh, opts });
    if (to === 'in_transit') {
      const ids = opts.uids.filter((u) => u !== 'U-8801-2');
      return world.realTransition(pkgs, from, to, wh, { uids: ids });
    }
    return world.realTransition(pkgs, from, to, wh, opts);
  };
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, true);
  const back = w.calls.transitions[1];
  assert.equal(back.to, 'available');
  assert.deepEqual(back.opts.uids, ['U-8801-1']);
  assert.equal(w.statusOf('U-8801-1'), 'available');
  assert.equal(w.whOf('U-8801-1'), 'Store A');
  assert.deepEqual(w.row.actionJSON.bales, ['8802']);
  assert.ok(!w.row.actionJSON.openedBales.includes('8801'));
  assertFlipsClean(w.calls);

  const w2 = world(SHEET(), ROW(LINES));
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    if (to === 'in_transit') return world.realTransition(pkgs, from, to, wh, { uids: opts.uids.filter((u) => u !== 'U-8801-2') });
    throw new Error('sheet refused');
  };
  const res2 = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res2.ok, true);
  assert.deepEqual(w2.row.actionJSON.bales, ['8802']);
  assert.ok(w2.row.actionJSON.openedBales.includes('8801'), 'never silent: the stuck row is named');
  assert.ok(w2.row.actionJSON.baleUids.includes('U-8801-1'));
});

test('a loose-only line: thans picked, no complete bale; nothing picked at all → refused, nothing written', async () => {
  const w = world(SHEET(), ROW([{ design: '9031-C', shade: '3', qty: 0, thans: 2 }]));
  const none = await transferService.dispatch('TR-20261219-001', 'admin9', { v: 2, lines: [{ b: [], t: [] }] });
  assert.equal(none.ok, false);
  assert.equal(w.calls.ajPatches.length, 0);
  assert.equal(w.calls.transitions.length, 0);
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', { v: 2, lines: [{ t: PICKS().lines[0].t.slice(0, 2) }] });
  assert.equal(res.ok, true);
  assert.deepEqual(w.row.actionJSON.units, ['t#0']);
  assert.deepEqual(w.row.actionJSON.bales, []);
  assert.deepEqual(w.row.actionJSON.openedBales, ['8803']);
  assertFlipsClean(w.calls);
});

test('the dispatch waits for bulk_receive_goods (an Edit Bale or a container upload in progress)', async () => {
  world(SHEET(), ROW(LINES));
  let release;
  const held = mutex.runExclusive('bulk_receive_goods', () => new Promise((r) => { release = r; }));
  let done = false;
  const p = transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' }).then((x) => { done = true; return x; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(done, false, 'not before the lock is free');
  release();
  await held;
  const res = await p;
  assert.equal(res.ok, true);
});

test('createTransferRequest: lines of loose thans kept, the mark stored; a line with no thans exactly as before', async () => {
  world(SHEET(), null);
  approvalQueueRepository.getAllWithRowIndex = async () => [];
  approvalQueueRepository.append = async () => true;
  approvalQueueRepository.appendOnce = async (rec) => ({ created: true, existing: null, rec });
  const out = await transferService.createTransferRequest({
    from: 'Store A', to: 'Store B', requestedBy: 'req1', dispatcher: 'disp1', receiver: 'recv1', unitMode: 'bt',
    lines: [{ design: '9031-C', shade: '3', qty: 0, thans: 6, shadeName: 'Gray' }, { design: '9043-B', shade: '9', qty: 1 }, { design: 'X', shade: '1', qty: 0 }],
  });
  assert.equal(out.aj.unitMode, 'bt');
  assert.deepEqual(out.aj.lines, [
    { design: '9031-C', shade: '3', qty: 0, thans: 6, shadeName: 'Gray' },
    { design: '9043-B', shade: '9', qty: 1 },
  ]);
  const plain = await transferService.createTransferRequest({
    from: 'Store A', to: 'Store C', requestedBy: 'req1', dispatcher: 'disp1', receiver: 'recv1', unitMode: 'other',
    lines: [{ design: '9043-B', shade: '9', qty: 1 }],
  });
  assert.equal(plain.aj.unitMode, undefined, 'only "bt" is a mark');
});

/* ── Review of step 1 (19-Dec-2026) ─────────────────────────────────────
   Each test below was written against the step-1 code and seen to fail
   there before the fix it covers. */

const transfersPg = require('../../../src/repositories/transfersPgRepository');

function pgEvents() {
  const events = [];
  transfersPg.upsert = async () => true;
  transfersPg.event = async (ref, kind, actor, detail) => { events.push({ kind, detail: JSON.parse(JSON.stringify(detail)) }); return true; };
  return events;
}

/** Two complete bales whose numbers differ only by a leading zero (two containers). */
const ZERO_SHEET = () => [
  cells('746', 1), cells('746', 2),
  cells('0746', 1, { c: 'Jan27' }), cells('0746', 2, { c: 'Jan27' }),
];
const ZERO_PICKS = () => ({ v: 2, lines: [{ b: [{ n: '746', c: 'Dec26' }, { n: '0746', c: 'Jan27' }] }] });

// TRF-26 (last check, R1) — `qty` 2 is an ORDINARY load (recorded as the
// legacy dispatch records it); `qty` 1 loads beyond its order (a units row).
async function zeroLoad(qty = 2) {
  const w = world(ZERO_SHEET(), ROW([{ design: '9031-C', shade: '3', qty }]));
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', ZERO_PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, true, res.message);
  w.calls.transitions.length = 0;
  return w;
}

test('review F1: the load records where each complete bale sits in baleUids (baleAt), the park too, and no second copy of the ids', async () => {
  const w = world(SHEET(), ROW(LINES));
  await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
  const pd = w.row.actionJSON.pendingDispatch;
  assert.deepEqual(pd.dispatched[0].baleAt, [[0, 2], [2, 2]]);
  assert.deepEqual(pd.baleUids.slice(0, 2), ['U-8801-1', 'U-8801-2']);
  await transferService.approveDispatch('TR-20261219-001', 'admin9');
  const aj = w.row.actionJSON;
  assert.deepEqual(aj.dispatched[0].baleAt, [[0, 2], [2, 2]]);
  assert.deepEqual(aj.baleUids.slice(2, 4), ['U-8802-1', 'U-8802-2']);
  assert.equal(JSON.stringify(aj).split('U-8801-1').length - 1, 1, 'each id is stored once');
});

test('review F1: receiving bale 746 does not receive bale 0746 of the same load; 0746 arrives later on its own', async () => {
  for (const qty of [2, 1]) await receive746(qty);
});
async function receive746(qty) {
  const w = await zeroLoad(qty);
  // Last check (R1) — an ordinary load keeps the legacy record (no units);
  // a load beyond its order is a units row. Either way 746 is not 0746.
  if (qty === 2) assert.equal(w.row.actionJSON.units, undefined);
  else assert.deepEqual(w.row.actionJSON.units, ['746', '0746']);
  assert.deepEqual(w.row.actionJSON.bales, ['746', '0746']);
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['746'] });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.mismatch, null);
  assert.equal(w.statusOf('U-746-1'), 'available');
  assert.equal(w.statusOf('U-0746-1'), 'in_transit', 'the other bale is still on the road');
  assert.equal(w.statusOf('U-0746-2'), 'in_transit');
  assert.deepEqual(w.row.actionJSON.receivedUids, ['U-746-1', 'U-746-2']);
  const res2 = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['0746'] });
  assert.equal(res2.ok, true);
  assert.equal(res2.mismatch, null);
  assert.equal(w.statusOf('U-0746-2'), 'available');
}

test('review F1: a reject after receiving 746 sends 0746 home', async () => {
  const w = await zeroLoad();
  await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['746'] });
  const res = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.equal(res.mismatch, null);
  assert.equal(w.whOf('U-0746-1'), 'Store A');
  assert.equal(w.statusOf('U-0746-1'), 'available');
  assert.equal(w.whOf('U-746-1'), 'Store B');
});

test('review F2: the closing receipt flips every remaining row by id; a row whose number changed on the road is moved and reported', async () => {
  for (const to of ['8822', '8803']) {
    const w = await dispatched();
    w.store[3][COL.A] = to; // 8802/2 renumbered by hand while on the road
    const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1');
    assert.equal(res.ok, true);
    assert.equal(res.closed, true);
    assert.equal(w.statusOf('U-8802-2'), 'available', `${to}: no row is left on the road`);
    assert.equal(w.whOf('U-8802-2'), 'Store B');
    assert.ok(res.mismatch, `${to}: never silent`);
    assert.deepEqual(res.mismatch.stale, [{ unit: '8802', uid: 'U-8802-2' }]);
    assert.ok(w.calls.audits.some((a) => a.event === 'transfer.receive_mismatch'));
    assertFlipsClean(w.calls);
  }
});

test('review F2: a part delivery leaves a renumbered row on the road and reports its unit', async () => {
  const w = await dispatched();
  w.store[3][COL.A] = '8822';
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8802'] });
  assert.equal(res.ok, true);
  assert.equal(w.statusOf('U-8802-1'), 'available');
  assert.equal(w.statusOf('U-8802-2'), 'in_transit', 'the stale row is not flipped');
  assert.ok(res.mismatch);
  assert.deepEqual(res.mismatch.stale, [{ unit: '8802', uid: 'U-8802-2' }]);
  assert.deepEqual(res.mismatch.expected, { bales: 1, thans: 0 });
  assert.deepEqual(res.mismatch.flipped, { bales: 0, thans: 0 });
  assert.ok(!w.row.actionJSON.receivedUids.includes('U-8802-2'), 'still on the road on the record');
  assert.ok(w.calls.audits.some((a) => a.event === 'transfer.receive_mismatch'));
});

test('review F2: a reject with nothing received sends every remaining row home by id, a renumbered one too', async () => {
  const w = await dispatched();
  w.store[0][COL.A] = '9999'; // 8801/1
  const res = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.equal(res.mismatch, null);
  assert.equal(w.statusOf('U-8801-1'), 'available');
  assert.equal(w.whOf('U-8801-1'), 'Store A');
  assert.equal(w.calls.transitions[0].opts.uids.length, 7);
  assertFlipsClean(w.calls);
});

test('review F2: a reject after a part delivery keeps the rows of a received unit where they are, whatever number they carry now', async () => {
  const w = await dispatched();
  w.store[1][COL.A] = '8802'; // 8801/2 now reads 8802
  const rec = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8801'] });
  assert.ok(rec.mismatch, 'the stale row was reported at the receipt');
  const res = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.equal(w.statusOf('U-8801-2'), 'in_transit', 'a row of the received bale is not sent home as 8802');
  assert.equal(w.whOf('U-8802-1'), 'Store A');
  assert.equal(w.whOf('U-8803-1'), 'Store A');
  assertFlipsClean(w.calls);
});

test('review F2: a reject after a part delivery records the mismatch when a remaining unit resolves no row', async () => {
  const w = await dispatched();
  await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8801'] });
  // An inconsistent record: t#0's rows counted received, the token not.
  w.row.actionJSON.receivedUids = [...w.row.actionJSON.receivedUids, ...w.row.actionJSON.dispatched[0].thanUids];
  const res = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(res.ok, true);
  assert.ok(res.mismatch, 'never silent');
  assert.deepEqual(res.mismatch.empty, ['t#0']);
  assert.ok(w.calls.audits.some((a) => a.event === 'transfer.reject_mismatch'));
  assertFlipsClean(w.calls);
});

test('review F2: the mismatch, the audit and the mirror count B + t, never a token as a bale', async () => {
  const events = pgEvents();
  const w = await dispatched();
  // t#0's rows hand-set available before the receipt.
  w.store[4][COL.H] = 'available'; w.store[5][COL.H] = 'available'; w.store[7][COL.H] = 'available';
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8801', 't#0'] });
  assert.ok(res.mismatch);
  assert.equal(res.mismatch.expectedBales, 1, 'the token is not a bale');
  assert.deepEqual(res.mismatch.expected, { bales: 1, thans: 3 });
  assert.deepEqual(res.mismatch.flipped, { bales: 1, thans: 0 });
  const part = events.find((e) => e.kind === 'partly_received');
  assert.equal(part.detail.bales, 1);
  assert.deepEqual(part.detail.remaining, { bales: 1, thans: 0 });
  const audit = w.calls.audits.find((a) => a.event === 'transfer.partly_received');
  assert.deepEqual(audit.meta.bales, ['8801']);
  w.row.actionJSON.receivedBales = ['8801']; // the token back on the road for the report
  await transferService.reportReceipt('TR-20261219-001', 'recv1', { bales: ['8802', 't#0'] });
  assert.equal(events.find((e) => e.kind === 'receipt_reported').detail.bales, 1, 'the token is not a bale');
});

test('review F3: an opened bale that becomes complete again inside the window is not opened by the write', async () => {
  const sheet = [cells('8803', 1), cells('8803', 2), cells('8803', 3, { status: 'in_transit', wh: 'Store B' })];
  const w = world(sheet, ROW([{ design: '9031-C', shade: '3', qty: 0, thans: 2 }]));
  const orig = inventoryRepository.ensureRowUids;
  inventoryRepository.ensureRowUids = async (rows, opts) => {
    const out = await orig(rows, opts);
    w.store[2][COL.H] = 'available'; w.store[2][COL.I] = 'Store A'; // another transfer's reject brings 8803/3 home
    return out;
  };
  try {
    const res = await transferService.dispatch('TR-20261219-001', 'admin9',
      { v: 2, lines: [{ t: [{ u: 'U-8803-1', r: 2, n: '8803', th: '1', c: 'Dec26' }, { u: 'U-8803-2', r: 3, n: '8803', th: '2', c: 'Dec26' }] }] },
      { leftOn: '2026-12-19' });
    assert.equal(res.ok, false, 'nothing moved');
    assert.equal(w.statusOf('U-8803-1'), 'available');
    assert.equal(w.statusOf('U-8803-2'), 'available');
    assert.deepEqual(res.dropped.map((d) => d.why), ['bale complete again', 'bale complete again']);
    assert.equal(w.row.actionJSON.pendingDispatch, null);
  } finally { inventoryRepository.ensureRowUids = orig; }
});

test('review F3: the loose expectation carries the line\'s shade and the row\'s container; the write is told the loose bales', async () => {
  const w2 = world(SHEET(), ROW(LINES));
  await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
  const t = w2.calls.transitions[0];
  assert.deepEqual(t.opts.expect.get('U-8803-1'), { n: '8803', design: '9031-C', warehouse: 'Store A', shade: '3', container: 'Dec26' });
  assert.deepEqual(t.opts.looseBales.map((g) => g.uids.length), [2, 1]);
});

test('review F4: a pick refused as "twice" or "not a bale number" is no conflict; a than the write dropped for a shared id reads "shared id"', async () => {
  const w = world(SHEET(), ROW(LINES));
  const picks = PICKS();
  picks.lines[0].b.push({ n: '08801', c: 'Dec26' }, { n: 't#0', c: '' });
  const origT = inventoryRepository.transitionBales;
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    // A hand edit inside the window gives 8803/1's id to a sold row as well.
    if (to === 'in_transit') w.store[6][COL.R] = 'U-8803-1';
    return origT(pkgs, from, to, wh, opts);
  };
  try {
    const res = await transferService.dispatch('TR-20261219-001', 'admin9', picks, { leftOn: '2026-12-19' });
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(res.conflicts, [], 'twice / not a bale number are not goods lost to another action');
    assert.deepEqual(res.dropped.filter((d) => d.th !== undefined).map((d) => [d.n, d.why]), [['8803', 'shared id']]);
  } finally { inventoryRepository.transitionBales = origT; }
});

test('review F6: a delivery of complete bales only counts bales, even on a load that carries loose thans', async () => {
  const w = await dispatched();
  await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8801', '8802'] });
  assert.equal(w.calls.txns[0].qty, 2);
  await transferService.confirmReceipt('TR-20261219-001', 'recv1');
  assert.equal(w.calls.txns[1].qty, 3, 'the delivery of the loose thans counts thans');
});

test('review F6: a delivery of one line\'s loose thans names that line alone on the Transactions row', async () => {
  const lines = [{ design: '9031-C', shade: '3', qty: 1, thans: 1 }, { design: '9031-C', shade: '3', qty: 0, thans: 1 }];
  const picks = { v: 2, lines: [
    { b: [{ n: '8801', c: 'Dec26' }], t: [{ u: 'U-8803-1', r: 6, n: '8803', th: '1', c: 'Dec26' }] },
    { t: [{ u: 'U-8803-2', r: 7, n: '8803', th: '2', c: 'Dec26' }] },
  ] };
  const w = world([...SHEET(), cells('5501', 1, { design: '7000-A', shade: '9' }), cells('5501', 2, { design: '7000-A', shade: '9', status: 'sold' })],
    ROW([lines[0], { design: '7000-A', shade: '9', qty: 0, thans: 1 }]));
  picks.lines[1] = { t: [{ u: 'U-5501-1', r: 12, n: '5501', th: '1', c: 'Dec26' }] };
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', picks, { leftOn: '2026-12-19' });
  assert.equal(res.ok, true, res.message);
  await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['t#1'] });
  assert.equal(w.calls.txns[0].design, '7000-A');
  assert.equal(w.calls.txns[0].color, '9');
  assert.equal(w.calls.txns[0].qty, 1);
});

/* ── Review of step 1: tests for planted faults no test caught ─────────── */

test('survivor: a replay whose write flips nothing keeps the dispatcher\'s package and the stage', async () => {
  const w = world(SHEET(), ROW(LINES));
  await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
  const before = JSON.stringify(w.row.actionJSON.pendingDispatch);
  const origT = inventoryRepository.transitionBales;
  inventoryRepository.transitionBales = async () => []; // every picked row taken between the read and the write
  try {
    const res = await transferService.approveDispatch('TR-20261219-001', 'admin9');
    assert.equal(res.ok, false);
    assert.equal(w.row.actionJSON.stage, 'admin_review');
    assert.equal(JSON.stringify(w.row.actionJSON.pendingDispatch), before, 'the package is not erased');
    assert.ok(!w.calls.ajPatches.some((p) => p.patch.pendingDispatch && p.patch.pendingDispatch.direct), 'a replay never parks');
  } finally { inventoryRepository.transitionBales = origT; }
});

test('survivor: a replay refused by a switch raised between the two freezes keeps the package', async () => {
  const w = world(SHEET(), ROW(LINES));
  await transferService.submitForAdminReview('TR-20261219-001', 'disp1', PICKS(), { leftOn: '2026-12-19' });
  const before = JSON.stringify(w.row.actionJSON.pendingDispatch);
  const origEnsure = inventoryRepository.ensureRowUids;
  inventoryRepository.ensureRowUids = async (rows, opts) => {
    w.pending = [{ requestId: 'R-SW3', status: 'pending', actionJSON: { action: 'switch_bales', warehouse: 'Store A', a: { packageNo: '8801' }, b: { packageNo: '9997' } } }];
    return origEnsure(rows, opts);
  };
  try {
    const res = await transferService.approveDispatch('TR-20261219-001', 'admin9');
    assert.equal(res.ok, false);
    assert.match(res.message, /bale switch/);
    assert.equal(JSON.stringify(w.row.actionJSON.pendingDispatch), before);
    assert.equal(w.row.actionJSON.stage, 'admin_review');
  } finally { inventoryRepository.ensureRowUids = origEnsure; }
});

test('survivor: a direct dispatch whose park cannot be written moves nothing', async () => {
  const w = world(SHEET(), ROW(LINES));
  approvalQueueRepository.updateActionJSON = async () => { throw new Error('sheet refused'); };
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, false);
  assert.equal(res.message, 'Nothing was moved: the transfer could not be updated. Try again in a minute.');
  assert.equal(w.calls.transitions.length, 0, 'no flip');
});

test('survivor: the first freeze stops a dispatch before any id is written or the row is parked', async () => {
  const w = world(SHEET(), ROW(LINES));
  w.pending = [{ requestId: 'R-SW4', status: 'pending', actionJSON: { action: 'switch_bales', warehouse: 'Store A', a: { packageNo: '8804' }, b: { packageNo: '9996' } } }];
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, false);
  assert.match(res.message, /bale switch/);
  assert.equal(w.calls.batches.length, 0, 'no id written');
  assert.equal(w.calls.ajPatches.length, 0, 'not parked');
  assert.equal(w.store[7][COL.R], '');
});

test('survivor: a package whose every row could not be told apart is not parked', async () => {
  const w = world(SHEET(), ROW([{ design: '9031-C', shade: '3', qty: 0, thans: 1 }]));
  const origEnsure = inventoryRepository.ensureRowUids;
  inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, 'U-8801-1'])); // an id already on the sheet
  try {
    const res = await transferService.submitForAdminReview('TR-20261219-001', 'disp1',
      { v: 2, lines: [{ t: [{ u: 'BAL-LEGACY-9', r: 9, n: '8804', th: '1', c: 'Dec26' }] }] }, { leftOn: '2026-12-19' });
    assert.equal(res.ok, false);
    assert.match(res.message, /could not be told apart/);
    assert.equal(w.calls.ajPatches.length, 0);
    assert.equal(w.row.actionJSON.stage, 'requested');
  } finally { inventoryRepository.ensureRowUids = origEnsure; }
});

test('survivor: nothing resolves → the exact refusal, with what was left out', async () => {
  const w = world(SHEET(), ROW(LINES));
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', { v: 2, lines: [{ b: [{ n: '9999', c: 'Dec26' }] }] });
  assert.equal(res.ok, false);
  assert.equal(res.message, 'No stock left for any line — decline the transfer instead.');
  assert.deepEqual(res.dropped.map((d) => [d.n, d.why]), [['9999', 'gone']]);
  assert.equal(w.calls.ajPatches.length, 0);
});

test('survivor: a write that flips nothing is never recorded as dispatched; the direct park comes off', async () => {
  const w = world(SHEET(), ROW(LINES));
  const origT = inventoryRepository.transitionBales;
  inventoryRepository.transitionBales = async () => [];
  try {
    const res = await transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' });
    assert.equal(res.ok, false);
    assert.equal(w.row.actionJSON.stage, 'requested');
    assert.equal(w.row.actionJSON.pendingDispatch, null);
    assert.equal(w.row.actionJSON.units, undefined);
  } finally { inventoryRepository.transitionBales = origT; }
});

test('survivor: a flip that throws after its rows landed keeps the direct park; one that moved nothing takes it off', async () => {
  const w = world(SHEET(), ROW(LINES));
  const origT = inventoryRepository.transitionBales;
  inventoryRepository.transitionBales = async (...args) => { await origT(...args); throw new Error('answer lost'); };
  try {
    await assert.rejects(transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' }), /answer lost/);
    assert.ok(w.row.actionJSON.pendingDispatch && w.row.actionJSON.pendingDispatch.direct, 'goods on the road stay named');
  } finally { inventoryRepository.transitionBales = origT; }
  const w2 = world(SHEET(), ROW(LINES));
  inventoryRepository.transitionBales = async () => { throw new Error('refused'); };
  try {
    await assert.rejects(transferService.dispatch('TR-20261219-001', 'admin9', PICKS(), { leftOn: '2026-12-19' }), /refused/);
    assert.equal(w2.row.actionJSON.pendingDispatch, null, 'nothing moved: the park comes off');
  } finally { inventoryRepository.transitionBales = origT; }
});

test('survivor: the reject audit counts what went home and what stayed in B + t', async () => {
  const w = await dispatched();
  await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['8801'] });
  await transferService.abort('TR-20261219-001', 'admin9');
  const a = w.calls.audits.find((x) => x.event === 'transfer.rejected');
  assert.deepEqual(a.meta.returned, { bales: 1, thans: 3 });
  assert.deepEqual(a.meta.kept, { bales: 1, thans: 0 });
});

test('survivor: a legacy row with a qty-0 line and no thans refuses array picks', async () => {
  const legacyRow = ROW([{ design: '9031-C', shade: '3', qty: 0 }]);
  delete legacyRow.actionJSON.unitMode;
  const w = world(SHEET(), legacyRow);
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', [['8801']]);
  assert.equal(res.ok, false);
  assert.equal(res.message, 'This load must be picked again.');
  assert.equal(w.calls.transitions.length, 0);
});

test('review F1: a units row recorded before baleAt cannot be received in part when two of its numbers are one after normalising', async () => {
  const w = await zeroLoad(1); // last check (R1): beyond its order, so a units row
  for (const d of w.row.actionJSON.dispatched) delete d.baleAt; // a row written by step 1
  const res = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['746'] });
  assert.equal(res.ok, false);
  assert.match(res.message, /receive it in one go/);
  assert.equal(w.calls.transitions.length, 0);
});

/* ── Final narrow check — a bale whose rows spell its number two ways ── */

/** Bale 746 of 9050: rows 1-2 written 0746, rows 3-5 written 746 (one bale by the bale key); bale 747 beside it. */
function mixedSpellingWorld() {
  const r = (pkg, than) => cells(pkg, than, { design: '9050', shade: '1' });
  const sheet = [r('0746', 1), r('0746', 2), r('746', 3), r('746', 4), r('746', 5), r('747', 1), r('747', 2)];
  return world(sheet, ROW([{ design: '9050', shade: '1', qty: 2 }]));
}
const SPELT = ['U-0746-1', 'U-0746-2', 'U-746-3', 'U-746-4', 'U-746-5'];
const SPELT_PICKS = () => ({ v: 2, lines: [{ b: [{ n: '746', c: 'Dec26' }, { n: '747', c: 'Dec26' }], t: [] }] });

test('final check: a complete bale written 0746 on some rows and 746 on others is recorded by its row ids, so a part receipt moves every row of it', async () => {
  const w = mixedSpellingWorld();
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', SPELT_PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, true, res.message);
  for (const u of SPELT) assert.equal(w.statusOf(u), 'in_transit', `${u} left with its bale`);
  // The old receipt and reject match a bale's rows by the TEXT of its number:
  // such a bale must not be recorded the old way.
  assert.ok(Array.isArray(w.row.actionJSON.units), 'recorded as a units row (row ids), not the legacy record');
  const part = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['746'] });
  assert.equal(part.ok, true, part.message);
  assert.equal(part.mismatch, null);
  for (const u of SPELT) {
    assert.equal(w.statusOf(u), 'available', `${u} arrived with its bale`);
    assert.equal(w.whOf(u), 'Store B');
  }
  assert.equal(w.statusOf('U-747-1'), 'in_transit', 'the other bale is still on the road');
});

test('final check: a reject after a part delivery leaves no row of a two-spelling bale on the road', async () => {
  const w = mixedSpellingWorld();
  await transferService.dispatch('TR-20261219-001', 'admin9', SPELT_PICKS(), { leftOn: '2026-12-19' });
  const part = await transferService.confirmReceipt('TR-20261219-001', 'recv1', { bales: ['747'] });
  assert.equal(part.ok, true, part.message);
  const rej = await transferService.abort('TR-20261219-001', 'admin9');
  assert.equal(rej.ok, true, rej.message);
  assert.equal(rej.mismatch, null);
  for (const u of SPELT) {
    assert.equal(w.statusOf(u), 'available', `${u} went home`);
    assert.equal(w.whOf(u), 'Store A');
  }
  assert.equal(w.whOf('U-747-1'), 'Store B', 'the received bale stays');
  assert.equal(w.store.filter((r) => r[COL.H] === 'in_transit').length, 0, 'nothing is left on the road');
});

test('final check: a bale spelt one way on every row is still an ordinary load (the legacy record)', async () => {
  const r = (pkg, than) => cells(pkg, than, { design: '9050', shade: '1' });
  const w = world([r('746', 1), r('746', 2), r('747', 1), r('747', 2)], ROW([{ design: '9050', shade: '1', qty: 2 }]));
  const res = await transferService.dispatch('TR-20261219-001', 'admin9', SPELT_PICKS(), { leftOn: '2026-12-19' });
  assert.equal(res.ok, true, res.message);
  assert.equal(w.row.actionJSON.units, undefined, 'the legacy record, as before the feature');
  assert.deepEqual(w.row.actionJSON.bales, ['746', '747']);
});
