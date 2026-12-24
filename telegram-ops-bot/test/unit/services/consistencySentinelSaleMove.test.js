'use strict';

/**
 * EDB-4 — the nightly checks after a sale entered on the wrong bale was moved
 * to the right one (`salemove` history rows). Pinned here: C2 (every return
 * row has an approved return) takes the old number of the row written for
 * the bale that took the sales as one of that bale's numbers, as it does for
 * a `renumber` row; the row written for the old bale names no alias.
 */

process.env.ADMIN_IDS = '777';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const sentinel = require(path.join(SRC, 'services/consistencySentinel'));
const { refFor } = require(path.join(SRC, 'services/baleRenumber'));

const { checkReturnsAreApproved } = sentinel._internals;

const WH = 'Kano office';
const W = '6147'; // the bale the sales were entered on
const R = '6148'; // the bale that was really opened
/** A fixed clock, well after every row: no row is "too fresh to judge". */
const NOW = Date.parse('2027-01-31T12:00:00.000Z');

/** One history row as baleMovementsRepository reads it. */
function mv(rowIndex, day, baleNo, kind, over = {}) {
  return {
    rowIndex, timestamp: `${day}T09:00:00.000Z`, movedOn: day, baleNo, design: '9043-B', shade: '9',
    container: 'Feb26', thans: 1, fromState: `available @ ${WH}`, toState: `sold @ ${WH}`,
    kind, ref: 'Buyer One', user: '777', current: false, ...over,
  };
}

/** The two rows one approved move writes. */
const salemoves = (rowIndex, day, n = 1) => [
  mv(rowIndex, day, R, 'salemove', { ref: refFor(W, '', [WH]), fromState: `sold @ ${WH}`, toState: `sold @ ${WH}`, thans: n }),
  mv(rowIndex + 1, day, W, 'salemove', { ref: `sales to ${R} | ${n}t`, fromState: `available @ ${WH}`, toState: `available @ ${WH}`, thans: n }),
];

/** A return row, as the revert writes it. */
const returned = (rowIndex, day, baleNo) => mv(rowIndex, day, baleNo, 'return', {
  fromState: `sold @ ${WH}`, toState: `available @ ${WH}`,
});

/** An approved sale and its approved revert, both naming `pkg`. */
const revertOf = (pkg, day) => [
  { requestId: 'S1', status: 'approved', resolvedAt: '2026-09-01T10:00:00.000Z', actionJSON: { action: 'sale_bundle', items: [{ packageNo: pkg }] } },
  { requestId: 'V1', status: 'approved', resolvedAt: `${day}T10:00:00.000Z`, actionJSON: { action: 'revert_sale_bundle', saleRefId: 'S1' } },
];

/* ── C2 ── */
test('C2: a revert of a moved sale names the old number and its return is written under the new one: clean', () => {
  // Sold on 6147 in September, moved to 6148 in December, reverted after the
  // move: the sale request names 6147, the return row reads 6148.
  const movements = [mv(2, '2026-09-01', W, 'sale'), ...salemoves(3, '2026-12-20'), returned(5, '2026-12-21', R)];
  assert.deepEqual(checkReturnsAreApproved({ movements, resolved: revertOf(W, '2026-12-21'), now: NOW }), []);
  // Without the salemove row the old number is no alias: the same return is
  // flagged (what the check did before EDB-4).
  const without = movements.filter((m) => m.kind !== 'salemove');
  const drift = checkReturnsAreApproved({ movements: without, resolved: revertOf(W, '2026-12-21'), now: NOW });
  assert.equal(drift.length, 1);
  assert.match(drift[0], new RegExp(`Return of Bale ${R}`));
});

test('C2: a return logged on 6147 BEFORE the move reads as 6148 and is still matched by its own request', () => {
  const movements = [mv(2, '2026-09-01', W, 'sale'), returned(3, '2026-09-05', W), ...salemoves(4, '2026-12-20')];
  assert.deepEqual(checkReturnsAreApproved({ movements, resolved: revertOf(W, '2026-09-05'), now: NOW }), []);
});

test('C2: the row written for the old bale (`sales to …`) gives it no alias', () => {
  // A later return under 6147 matched by nothing but a request naming 6148
  // stays flagged: 6148 is not one of 6147's numbers.
  const movements = [mv(2, '2026-09-01', W, 'sale'), ...salemoves(3, '2026-12-20'), returned(5, '2026-12-22', W)];
  const drift = checkReturnsAreApproved({ movements, resolved: revertOf(R, '2026-12-22'), now: NOW });
  assert.equal(drift.length, 1);
  assert.match(drift[0], new RegExp(`Return of Bale ${W}`));
});

test('C2: an unapproved return under 6148 after the move is still flagged', () => {
  const movements = [mv(2, '2026-09-01', W, 'sale'), ...salemoves(3, '2026-12-20'), returned(5, '2026-12-21', R)];
  const drift = checkReturnsAreApproved({ movements, resolved: [], now: NOW });
  assert.equal(drift.length, 1);
});

/* ── C12 / C13, widened to the sale correction (on the repository's own
 * stand-ins: a real correction is raised and approved through
 * baleSaleMove, then the sentinel reads the same workbook) ── */

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets } = require('../../helpers/controllerHarness');

const src = (p) => require(path.join(SRC, p));
const config = src('config');
const { checkSwitchesSettled, checkSwitchRowsOnce } = sentinel._internals;

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];

const row = (pkg, than, o = {}) => [
  pkg, 'ST/1400', '', '9043-B', '9', String(than), '30', o.soldTo ? 'sold' : 'available', WH, '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const PAIR = () => [
  row(W, 1, { soldTo: 'Buyer One', soldDate: '2026-02-27' }),
  row(W, 2, { soldTo: 'Buyer Two', soldDate: '2026-08-06' }),
  row(W, 3, { soldTo: 'Buyer Two', soldDate: '2026-07-13' }),
  row(W, 4, { soldTo: 'Buyer Two', soldDate: '2026-08-18' }),
  row(W, 5),
  ...[1, 2, 3, 4, 5].map((k) => row(R, k)),
];

let restore = null;
function world() {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [INV_HEADER, ...PAIR()],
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
    sm: src('services/baleSaleMove'),
    queueRepo: src('repositories/approvalQueueRepository'),
    movesRepo: src('repositories/baleMovementsRepository'),
    queueRows: () => fake._store.get('ApprovalQueue').slice(1),
    moveRows: () => fake._store.get('BaleMovements').slice(1),
  };
}

const usersRepository = src('repositories/usersRepository');
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: { 777: 'Krishna', 888: 'Musa' }[id] || `User${id}` });
src('services/usageTracker').track = () => {};

/** This file's admin list is 777 alone; a correction needs a second admin. */
const ADMINS = [...config.access.adminIds];
test.afterEach(() => { config.access.adminIds = [...ADMINS]; });
const twoAdmins = () => { config.access.adminIds = ['777', '888']; };

/** A waiting correction of 6147 → 6148 straight onto the queue (the door is tested elsewhere). */
async function raise(w, requestId = '4F72AAAA', status = 'pending') {
  const all = await w.inventoryRepository.getAll(true);
  const r = all.find((x) => x.packageNo === W);
  const self = { packageNo: r.packageNo, warehouse: r.warehouse, baleKey: src('services/baleIdentity').baleKey(r) };
  const j = await w.sm.judge({ all, pending: await w.queueRepo.getAllPending(), typed: R, self });
  assert.equal(j.ok, true, JSON.stringify(j));
  const aj = w.sm.payloadFor({ a: j.a, b: j.b, photos: [{ bale: W, file_id: 'PH-6147', kind: 'photo' }], userId: '777' });
  w.fake._store.get('ApprovalQueue').push([requestId, '777', JSON.stringify(aj), 'dual_admin_required', status, '2026-12-20T10:00:00.000Z', '', '']);
  return aj;
}

/** The approval's own write, as the executor runs it (the request stays as it is). */
async function write(w, requestId = '4F72AAAA') {
  twoAdmins();
  const q = w.queueRows().find((r) => r[0] === requestId);
  const res = await w.sm.applyApproved({ requestId, aj: JSON.parse(q[2]), requestedBy: '777', approvedBy: '888' });
  assert.equal(res.ok, true, res.message);
  w.inventoryRepository.invalidateCache();
}

async function ctxOf(w, now = Date.now() + 60 * 60 * 1000) {
  const [inventory, movements, queueRows] = await Promise.all([
    w.inventoryRepository.getAll(true), w.movesRepo.getAllStrict(), w.queueRepo.getAllWithRowIndex(),
  ]);
  return { inventory, movements, queueRows, now };
}

const setStatus = (w, requestId, status) => { w.queueRows().find((r) => r[0] === requestId)[4] = status; };
const setAj = (w, requestId, patch) => {
  const q = w.queueRows().find((r) => r[0] === requestId);
  q[2] = JSON.stringify({ ...JSON.parse(q[2]), ...patch });
};
/** Column A of every paired row exchanged by hand: no mark, no history row. */
const exchangeByHand = (w) => {
  for (const r of w.fake._store.get('Inventory').slice(1)) {
    if (Number(r[5]) <= 4) r[0] = String(r[0]) === W ? R : W;
  }
  w.inventoryRepository.invalidateCache();
};
const OLD = '2026-12-20T10:00:00.000Z';
const PENDING = (rid, how) => `Sale correction ${rid} (6147 → 6148 @ Kano office) is still waiting, but it is already written (${how}). Open it and tap ✅ Approve once: it closes the request and changes nothing again.`;
const REJECTED = (rid, how) => `Sale correction ${rid} (6147 → 6148 @ Kano office) was REJECTED, but it is written (${how}). Check bales 6147 and 6148 on the sheet; it is undone by the same door typed the other way (6148 to 6147).`;
const BY_HAND = (rid) => `Sale correction ${rid} (6147 → 6148 @ Kano office) is still waiting, and the sheet already shows the numbers of its sales exchanged: no approval of this request wrote that (changed by hand). Open it and tap ✅ Approve: when both bales are otherwise as sent it records the change (bale history, audit line) and writes no stock cell. To drop the request instead, put the two numbers back in the sheet first.`;

test('C12 · correction: a waiting one not yet written is clean; written and approved is clean', async () => {
  const w = world();
  await raise(w);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), []);
  await write(w);
  setStatus(w, '4F72AAAA', 'approved');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), []);
});

test('C12 · correction: written while its request still waits is named, with all three witnesses; inside the grace window it is not', async () => {
  const w = world();
  await raise(w);
  await write(w);
  assert.equal(w.queueRows()[0][4], 'pending');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w, Date.now())), [], 'just written: the request may still be closing');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [
    PENDING('4F72AAAA', 'its done mark, its history rows, the rows carry the exchanged numbers'),
  ]);
});

test('C12 · correction: each witness alone names a waiting request', async () => {
  // the done mark alone
  let w = world();
  await raise(w);
  setAj(w, '4F72AAAA', { apply: { token: 't', by: '888', at: OLD, doneAt: OLD } });
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [PENDING('4F72AAAA', 'its done mark')]);
  // a history row of its own alone
  w = world();
  await raise(w);
  w.fake._store.get('BaleMovements').push([OLD, '2026-12-20', R, '9043-B', '9', 'Feb26', 4, `available @ ${WH}`, `available @ ${WH}`, 'salemove', refFor(W, '', [WH]), 'approval:4F72AAAA', 'YES']);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [PENDING('4F72AAAA', 'its history rows')]);
  // the rows alone: no approval of this request wrote that. Its Approve RECORDS the change, and it
  // cannot be rejected while the numbers stay exchanged, so the line says that, not "changes nothing again"
  w = world();
  await raise(w);
  exchangeByHand(w);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [BY_HAND('4F72AAAA')]);
});

test('C12 · correction: a REJECTED one is named by its mark or its history rows, never by the rows alone', async () => {
  let w = world();
  await raise(w);
  await write(w);
  setStatus(w, '4F72AAAA', 'rejected');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [
    REJECTED('4F72AAAA', 'its done mark, its history rows, the rows carry the exchanged numbers'),
  ]);
  // the mark alone
  w = world();
  await raise(w, '4F72AAAA', 'rejected');
  setAj(w, '4F72AAAA', { apply: { token: 't', by: '888', at: OLD, doneAt: OLD } });
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [REJECTED('4F72AAAA', 'its done mark')]);
  // the history alone
  w = world();
  await raise(w, '4F72AAAA', 'rejected');
  w.fake._store.get('BaleMovements').push([OLD, '2026-12-20', W, '9043-B', '9', 'Feb26', 4, `available @ ${WH}`, `available @ ${WH}`, 'salemove', `sales to ${R} | 4t`, 'approval:4F72AAAA', 'YES']);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [REJECTED('4F72AAAA', 'its history rows')]);
  // the rows alone: another way the numbers were exchanged, not this request
  w = world();
  await raise(w, '4F72AAAA', 'rejected');
  exchangeByHand(w);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), []);
});

test('C12 · correction: an approved twin of the SAME direction explains the rows; an approved one of the OTHER direction does not', async () => {
  // same direction: 9B11 approved and written; 4F72 waits for the same move
  let w = world();
  const twin = await raise(w, '9B11AAAA');
  await write(w, '9B11AAAA');
  setStatus(w, '9B11AAAA', 'approved');
  // the same move asked a second time, as it was sent (the door would refuse
  // it now: it is put on the queue by hand)
  w.fake._store.get('ApprovalQueue').push(['4F72AAAA', '777', JSON.stringify(twin), 'dual_admin_required', 'pending', OLD, '', '']);
  const lone = await ctxOf(w);
  assert.equal(w.sm.witnesses({ aj: twin, fresh: lone.inventory, moves: lone.movements, requestId: '4F72AAAA' }).rows, true, 'the rows witness the waiting twin');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [], 'the rows are the approved request\'s');
  // with that approval gone the same rows name the waiting twin
  w.queueRows().find((r) => r[0] === '9B11AAAA')[2] = JSON.stringify(twin);
  setStatus(w, '9B11AAAA', 'approved');
  w.moveRows().filter((r) => r[9] === 'salemove').forEach((r) => { r[11] = 'approval:SOMEONE'; });
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [BY_HAND('4F72AAAA')],
    'an approved request with no mark and no history row of its own explains nothing');

  // the other direction: an approved undo (6148 → 6147) with its own mark
  // is another exchange; the rows of the waiting 6147 → 6148 are not its own.
  w = world();
  const aj = await raise(w, '4F72AAAA');
  const undo = {
    ...aj, a: aj.b, b: aj.a, packageNos: [R, W],
    pairs: aj.pairs.map((p) => ({ than: p.than, a: p.b, b: p.a })),
    apply: { token: 'u', by: '888', at: OLD, doneAt: OLD },
  };
  w.fake._store.get('ApprovalQueue').push(['9B11AAAA', '777', JSON.stringify(undo), 'dual_admin_required', 'approved', OLD, OLD, 'Musa']);
  exchangeByHand(w);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [BY_HAND('4F72AAAA')]);
});

test('C12 · a switch and a correction in one run: each is worded as its own kind, the switch first', () => {
  const swAj = { action: 'switch_bales', warehouse: WH, a: { packageNo: '759', rows: [] }, b: { packageNo: '756', rows: [] }, apply: { doneAt: OLD } };
  const mvAj = { action: 'move_bale_sales', warehouse: WH, a: { packageNo: W, rows: [] }, b: { packageNo: R, rows: [] }, pairs: [], apply: { doneAt: OLD } };
  const out = checkSwitchesSettled({
    inventory: [], movements: [], now: NOW,
    queueRows: [{ requestId: 'MV1', status: 'pending', actionJSON: mvAj }, { requestId: 'SW1', status: 'pending', actionJSON: swAj }],
  });
  assert.deepEqual(out, [
    'Bale switch SW1 (759 ⇄ 756 @ Kano office) is still waiting, but it is already written (its done mark). Open it and tap ✅ Approve once: it closes the request and changes nothing twice.',
    PENDING('MV1', 'its done mark'),
  ]);
});

test('C13 · correction: one row per bale is clean; logged twice is named per bale, with its request and rows', async () => {
  const w = world();
  await raise(w);
  await write(w);
  setStatus(w, '4F72AAAA', 'approved');
  assert.deepEqual(checkSwitchRowsOnce(await ctxOf(w)), []);
  const written = w.moveRows().filter((r) => r[9] === 'salemove');
  assert.equal(written.length, 2);
  for (const r of written) w.fake._store.get('BaleMovements').push([...r]);
  const out = checkSwitchRowsOnce(await ctxOf(w));
  assert.equal(out.length, 2);
  assert.match(out[0], /^Bale 6147 \(9043-B · Feb26\) has 2 sale-correction rows of request 4F72AAAA \(rows \d+, \d+\): it was logged twice; the correction itself was written once\.$/);
  assert.match(out[1], /^Bale 6148 \(9043-B · Feb26\) has 2 sale-correction rows of request 4F72AAAA \(rows \d+, \d+\)/);
});

test('C13 · a switch row and a correction row of one request and bale are two kinds, never counted together; each kind keeps its own words', () => {
  const m = (rowIndex, kind, user = 'approval:4F72AAAA') => ({ rowIndex, kind, baleNo: W, design: '9043-B', container: 'Feb26', user });
  assert.deepEqual(checkSwitchRowsOnce({ movements: [m(2, 'switch'), m(3, 'salemove')] }), []);
  assert.deepEqual(checkSwitchRowsOnce({ movements: [m(2, 'salemove'), m(3, 'salemove', 'approval:9B11AAAA')] }), [], 'two requests: there and back');
  assert.deepEqual(checkSwitchRowsOnce({ movements: [m(2, 'switch'), m(3, 'switch'), m(4, 'salemove'), m(5, 'salemove')] }), [
    'Bale 6147 (9043-B · Feb26) has 2 switch rows of request 4F72AAAA (rows 2, 3) — the switch was logged twice; it happened once. Keep Current on one of them.',
    'Bale 6147 (9043-B · Feb26) has 2 sale-correction rows of request 4F72AAAA (rows 4, 5): it was logged twice; the correction itself was written once.',
  ]);
});

test('Data Health runs 16 checks: the sale correction added none (C16 is the removed-warehouse check, WH-R1)', () => {
  assert.equal(sentinel.CHECK_TOTAL, 16);
});
