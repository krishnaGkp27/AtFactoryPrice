'use strict';

/**
 * EDB-3 — the three nightly checks of a bale switch (C12–C14), on the
 * repository's own stand-ins. A real switch is raised and approved through
 * inventoryService, then the sentinel reads the same workbook.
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
  pkg, 'ST/1', '', '9059', o.shade || '7', String(than), String(yards), 'available', 'Kano office', '1450', '2026-12-01',
  '', '', '', '', '2026-12-01T08:00:00.000Z', 'fabric', `BAL-20261201-${pkg}-${than}`, '2026-12-01', 'GRN-7', '', 'Dec26', '',
];
const bale = (pkg, lengths, o = {}) => lengths.map((y, i) => inv(pkg, i + 1, y, o));

let restore = null;
function world() {
  if (restore) restore();
  const fake = createFakeSheets({
    Inventory: [INV_HEADER, ...bale('759', [30, 30, 30, 30, 30], { shade: '7' }), ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' })],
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
    baleSwitch: src('services/baleSwitch'),
    inventoryService: src('services/inventoryService'),
    queueRepo: src('repositories/approvalQueueRepository'),
    movesRepo: src('repositories/baleMovementsRepository'),
    queueRows: () => fake._store.get('ApprovalQueue').slice(1),
    moveRows: () => fake._store.get('BaleMovements').slice(1),
  };
}

const usersRepository = src('repositories/usersRepository');
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: { 777: 'Krishna', 888: 'Musa', 999: 'Office' }[id] || `User${id}` });
src('services/usageTracker').track = () => {};

const sentinel = src('services/consistencySentinel');
const { checkSwitchesSettled, checkSwitchRowsOnce, checkTransferNumbers, checkUnfinishedDispatch } = sentinel._internals;
const PHOTOS = [{ bale: '759', file_id: 'PH-759', kind: 'photo' }, { bale: '756', file_id: 'PH-756', kind: 'photo' }];

/** Raise a waiting switch of 759 and 756 straight onto the queue. */
async function raise(w, requestId = '4F72AAAA', status = 'pending') {
  const all = await w.inventoryRepository.getAll(true);
  const row = all.find((r) => r.packageNo === '759');
  const self = { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) };
  const j = await w.baleSwitch.judge({ all, pending: await w.queueRepo.getAllPending(), typed: '756', self });
  assert.equal(j.ok, true, JSON.stringify(j));
  const aj = w.baleSwitch.payloadFor({ a: j.a, b: j.b, photos: PHOTOS, userId: '777' });
  w.fake._store.get('ApprovalQueue').push([requestId, '777', JSON.stringify(aj), 'dual_admin_required', status, '2026-12-15T10:00:00.000Z', '', '']);
  return aj;
}

/** The sentinel's context, read from the workbook as it is. */
async function ctxOf(w, now = Date.now() + 60 * 60 * 1000) {
  const [inventory, movements, queueRows] = await Promise.all([
    w.inventoryRepository.getAll(true), w.movesRepo.getAllStrict(), w.queueRepo.getAllWithRowIndex(),
  ]);
  const pending = queueRows.filter((q) => String(q.status).toLowerCase() === 'pending');
  return { inventory, movements, queueRows, pending, resolved: queueRows.filter((q) => String(q.status).toLowerCase() !== 'pending'), now };
}

const setStatus = (w, requestId, status) => {
  const row = w.queueRows().find((r) => r[0] === requestId);
  row[4] = status;
};

/* ── C12 ── */

test('C12: a waiting switch not yet written, and an approved switch, are clean', async () => {
  const w = world();
  await raise(w);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), []);
  const res = await w.inventoryService.executeApprovedAction('4F72AAAA', '888');
  assert.equal(res.ok, true, res.message);
  assert.equal(w.queueRows()[0][4], 'approved');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), []);
});

test('C12: a switch written while its request still waits is named; inside the grace window it is not', async () => {
  const w = world();
  await raise(w);
  const realStatus = w.queueRepo.updateStatus;
  w.queueRepo.updateStatus = async () => { throw new Error('socket hang up'); };
  try {
    await assert.rejects(() => w.inventoryService.executeApprovedAction('4F72AAAA', '888'));
  } finally { w.queueRepo.updateStatus = realStatus; }
  assert.equal(w.queueRows()[0][4], 'pending');
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w, Date.now())), [], 'just written: the request may still be closing');
  const out = checkSwitchesSettled(await ctxOf(w));
  assert.equal(out.length, 1);
  assert.equal(out[0], 'Bale switch 4F72AAAA (759 ⇄ 756 @ Kano office) is still waiting, but it is already written (its done mark, its history rows, the rows carry the switched numbers). Open it and tap ✅ Approve once: it closes the request and changes nothing twice.');
});

test('C12: a REJECTED switch whose write is on the sheet is named', async () => {
  const w = world();
  await raise(w);
  assert.equal((await w.inventoryService.executeApprovedAction('4F72AAAA', '888')).ok, true);
  setStatus(w, '4F72AAAA', 'rejected');
  const out = checkSwitchesSettled(await ctxOf(w));
  assert.equal(out.length, 1);
  assert.match(out[0], /^Bale switch 4F72AAAA \(759 ⇄ 756 @ Kano office\) was REJECTED, but the switch is written \(its done mark, its history rows, the rows carry the switched numbers\)\./);
});

test('C12: a rejected twin of an APPROVED switch of the same pair is not accused by the rows alone', async () => {
  const w = world();
  await raise(w, '9B11AAAA', 'rejected');
  await raise(w, '4F72AAAA');
  assert.equal((await w.inventoryService.executeApprovedAction('4F72AAAA', '888')).ok, true);
  assert.deepEqual(checkSwitchesSettled(await ctxOf(w)), [], 'the rows are the approved request\'s, not the twin\'s');
  // A rejected request is accused only on its OWN mark or history rows. The
  // rows alone cannot tell its write from any other way the numbers were
  // exchanged (three number corrections do the same), so the twin stays clean.
  setStatus(w, '4F72AAAA', 'rejected');
  const out = checkSwitchesSettled(await ctxOf(w));
  assert.equal(out.length, 1);
  assert.match(out[0], /^Bale switch 4F72AAAA .* was REJECTED, but the switch is written \(its done mark, its history rows, the rows carry the switched numbers\)/);
});

test('C12: the numbers exchanged another way (no mark, no history row of the request): a rejected switch is clean, a waiting one is named', async () => {
  const w = world();
  await raise(w, '9B11AAAA', 'rejected');
  await raise(w, '4F72AAAA');
  // three number corrections by hand: every row keeps its id and now carries the partner's number
  for (const r of w.fake._store.get('Inventory').slice(1)) r[0] = r[0] === '759' ? '756' : '759';
  w.inventoryRepository.invalidateCache();
  const out = checkSwitchesSettled(await ctxOf(w));
  assert.equal(out.length, 1, 'the rejected request is not accused; the waiting one is (its Approve would only close it)');
  assert.match(out[0], /^Bale switch 4F72AAAA \(759 ⇄ 756 @ Kano office\) is still waiting, but it is already written \(the rows carry the switched numbers\)\./);
});

test('C12–C14 tolerate an empty snapshot', () => {
  assert.deepEqual(checkSwitchesSettled({ inventory: [], movements: [], queueRows: [], now: Date.now() }), []);
  assert.deepEqual(checkSwitchesSettled({}), []);
  assert.deepEqual(checkSwitchRowsOnce({}), []);
  assert.deepEqual(checkTransferNumbers({}), []);
});

/* ── C13 ── */

test('C13: one switch row per bale is clean; the switch logged twice is named per bale, with its request and rows', async () => {
  const w = world();
  await raise(w);
  assert.equal((await w.inventoryService.executeApprovedAction('4F72AAAA', '888')).ok, true);
  assert.deepEqual(checkSwitchRowsOnce(await ctxOf(w)), []);
  // a second bot process wrote the same history again (spec §9)
  const written = w.moveRows().filter((r) => r[9] === 'switch');
  assert.equal(written.length, 2);
  for (const r of written) w.fake._store.get('BaleMovements').push([...r]);
  const out = checkSwitchRowsOnce(await ctxOf(w));
  assert.equal(out.length, 2);
  assert.match(out[0], /^Bale 759 \(9059 · Dec26\) has 2 switch rows of request 4F72AAAA \(rows \d+, \d+\) — the switch was logged twice; it happened once\. Keep Current on one of them\.$/);
  assert.match(out[1], /^Bale 756 \(9059 · Dec26\) has 2 switch rows of request 4F72AAAA/);
  // C4 sees the two Current rows as well — the two checks tell one story
  assert.ok(sentinel._internals.checkCurrentFlags(await ctxOf(w)).some((f) => /759 .* has 2 Current rows/.test(f)));
});

test('C13: two switches of one bale under two requests (there and back) are clean', () => {
  const row = (rowIndex, user) => ({ rowIndex, kind: 'switch', baleNo: '759', design: '9059', container: 'Dec26', user, ref: 'with 756 | was 5t' });
  assert.deepEqual(checkSwitchRowsOnce({ movements: [row(2, 'approval:4F72AAAA'), row(3, 'approval:9B11AAAA')] }), []);
  assert.deepEqual(checkSwitchRowsOnce({ movements: [row(2, ''), row(3, '')] }), [], 'a row with no request cannot be told apart');
});

/* ── C14 ── */

const uidRow = (uid, packageNo, o = {}) => ({ rowIndex: o.rowIndex || 10, baleUid: uid, packageNo, design: '9059', status: o.status || 'in_transit', warehouse: 'Lagos', updatedAt: o.updatedAt || '2026-12-01T08:00:00.000Z' });
const transfer = (aj, requestId = 'TR-4F72') => ({ requestId, status: 'pending', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'in_transit', ...aj } });

test('C14: an open transfer whose rows carry the numbers it names is clean (0759 and 759 are one number)', () => {
  const inventory = [uidRow('U1', '759', { rowIndex: 2 }), uidRow('U2', '0759', { rowIndex: 3 })];
  assert.deepEqual(checkTransferNumbers({ inventory, pending: [transfer({ bales: ['759'], baleUids: ['U1', 'U2'] })], now: Date.now() }), []);
});

test('C14: a row of the load that now carries another number is named, with the transfer, the numbers and the rows', () => {
  const inventory = [uidRow('U1', '756', { rowIndex: 2 }), uidRow('U2', '756', { rowIndex: 3 }), uidRow('U3', '880', { rowIndex: 4 })];
  const out = checkTransferNumbers({ inventory, pending: [transfer({ bales: ['759', '880'], baleUids: ['U1', 'U2', 'U3'] })], now: Date.now() });
  assert.deepEqual(out, ['Transfer TR-4F72 (Kano office → Lagos) names bale(s) 759, 880, but rows it moves now carry 756 (rows 2, 3) — a bale number changed under an open transfer. Check those rows before the load is received.']);
});

test('C14: the park of a dispatch in progress is checked too; a row just written, a row gone, and a closed transfer are not', () => {
  const now = Date.now();
  const parked = transfer({ stage: 'requested', pendingDispatch: { direct: true, bales: ['759'], baleUids: ['U1'] } });
  assert.equal(checkTransferNumbers({ inventory: [uidRow('U1', '756', { status: 'available' })], pending: [parked], now }).length, 1);
  assert.deepEqual(checkTransferNumbers({ inventory: [uidRow('U1', '756', { updatedAt: new Date(now - 1000).toISOString() })], pending: [parked], now }), [], 'grace');
  assert.deepEqual(checkTransferNumbers({ inventory: [], pending: [parked], now }), [], 'a row not found is C3\'s business');
  assert.deepEqual(checkTransferNumbers({ inventory: [uidRow('U1', '756')], pending: [transfer({ bales: [], baleUids: ['U1'] })], now }), [], 'a legacy transfer names no number');
  assert.deepEqual(checkTransferNumbers({ inventory: [uidRow('U1', '756')], pending: [{ requestId: 'X', actionJSON: { action: 'sale_bundle', bales: ['759'], baleUids: ['U1'] } }], now }), []);
});

/* ── the run ── */

test('C15: a dispatch an admin started and that did not finish is named once the grace window is over, with what to do for where the bales are', () => {
  const now = Date.parse('2026-12-15T12:00:00.000Z');
  const old = '2026-12-15T09:00:00.000Z';
  const tr = (pendingDispatch, extra = {}) => ({ requestId: 'TR-20261212-003', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'requested', pendingDispatch, ...extra } });
  const park = { direct: true, bales: ['759', '760'], baleUids: ['U1', 'U2', 'U3'], submittedAt: old };
  const row = (uid, status, warehouse) => ({ baleUid: uid, status, warehouse, packageNo: '759' });
  const HEAD = 'Transfer TR-20261212-003 (Kano office → Lagos) carries a dispatch of bale(s) 759, 760 that was started and did not finish.';
  // still on the shelf at the source: dispatch again or decline
  assert.deepEqual(checkUnfinishedDispatch({ inventory: [row('U1', 'available', 'Kano office'), row('U2', '', 'kano office'), row('U3', 'available', 'Kano office')], pending: [tr(park)], now }), [
    `${HEAD} The bales are still on the shelf at Kano office. Dispatch the transfer again or decline it: until then they cannot be switched or renumbered.`,
  ]);
  // the move landed (its answer was lost): a second dispatch or a decline would leave rows on the road that nothing names
  const road = checkUnfinishedDispatch({ inventory: [row('U1', 'in_transit', 'Lagos'), row('U2', 'in_transit', 'Lagos'), row('U3', 'available', 'Kano office')], pending: [tr(park)], now });
  assert.deepEqual(road, [`${HEAD} The bales ARE on the road, but the transfer still reads "waiting for dispatch". Do not dispatch it again and do not decline it: tell the developer, the transfer needs a repair.`]);
  assert.doesNotMatch(road[0], /or decline it:/);
  // a row is not where it should be, or cannot be found: nothing is advised but to ask
  for (const inventory of [[row('U1', 'available', 'Kano office')], [row('U1', 'sold', 'Kano office'), row('U2', 'available', 'Kano office'), row('U3', 'available', 'Kano office')], [row('U1', 'available', 'Lagos'), row('U2', 'available', 'Kano office'), row('U3', 'available', 'Kano office')], []]) {
    assert.deepEqual(checkUnfinishedDispatch({ inventory, pending: [tr(park)], now }), [
      `${HEAD} Where those bales are could not be told from the sheet. Do not decline the transfer before that is known: tell the developer.`,
    ]);
  }
  // ANOTHER open transfer picked the same bales since (a stalled note stops no dispatcher): they are on the road
  // for that transfer, this one's move never landed, and the ordinary way out is open.
  const other = (extra = {}) => ({ requestId: 'TR-20261213-001', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Abuja', stage: 'in_transit', bales: ['759', '760'], baleUids: ['U1', 'U2', 'U3'], ...extra } });
  const allRoad = [row('U1', 'in_transit', 'Abuja'), row('U2', 'in_transit', 'Abuja'), row('U3', 'in_transit', 'Abuja')];
  const taken = checkUnfinishedDispatch({ inventory: allRoad, pending: [tr(park), other()], now });
  assert.deepEqual(taken, [`${HEAD} Its bales went on the road with transfer TR-20261213-001 since. Dispatch this transfer again or decline it: until then the bales it names cannot be switched or renumbered.`]);
  assert.doesNotMatch(taken[0], /Do not dispatch it again/);
  // part of the load went with the other transfer, the rest is still on the shelf
  assert.deepEqual(checkUnfinishedDispatch({ inventory: [row('U1', 'in_transit', 'Abuja'), row('U2', 'available', 'Kano office'), row('U3', 'available', 'Kano office')], pending: [tr(park), other({ baleUids: ['U1'] })], now }), [
    `${HEAD} Bale(s) 759 went on the road with transfer TR-20261213-001 since, the others are still on the shelf. Dispatch this transfer again or decline it: until then the bales it names cannot be switched or renumbered.`,
  ]);
  // a row on the road that the other transfer does NOT carry is this transfer's own: the repair sentence stands
  for (const o of [other({ baleUids: ['U1'] }), other({ receivedUids: ['U1', 'U2', 'U3'] }), other({ stage: 'requested' }), { ...other(), actionJSON: { ...other().actionJSON, action: 'sale_bundle' } }]) {
    const mine = checkUnfinishedDispatch({ inventory: allRoad, pending: [tr(park), o], now });
    assert.match(mine[0], /The bales ARE on the road, but the transfer still reads "waiting for dispatch"\. Do not dispatch it again and do not decline it/, JSON.stringify(o.actionJSON));
    assert.equal(mine.length, 1);
  }
  // with the other transfer carrying some rows, a row that is neither on the shelf nor on the road still cannot be told
  assert.match(checkUnfinishedDispatch({ inventory: [row('U1', 'in_transit', 'Abuja'), row('U2', 'sold', 'Kano office'), row('U3', 'available', 'Kano office')], pending: [tr(park), other({ baleUids: ['U1'] })], now })[0],
    /Where those bales are could not be told from the sheet/);
  // the transfer's own id on the road list is not "another transfer"
  const self = { requestId: 'TR-20261212-003', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'in_transit', baleUids: ['U1', 'U2', 'U3'], pendingDispatch: park } };
  assert.match(checkUnfinishedDispatch({ inventory: allRoad, pending: [self], now })[0], /The bales ARE on the road/);
  // not a leftover: a dispatch in progress, a dispatcher's package waiting for an admin, another request type
  assert.deepEqual(checkUnfinishedDispatch({ inventory: [], pending: [tr({ ...park, submittedAt: '2026-12-15T11:58:00.000Z' })], now }), [], 'a dispatch in progress');
  assert.deepEqual(checkUnfinishedDispatch({ inventory: [], pending: [tr({ bales: ['759'], submittedAt: old }, { stage: 'admin_review' })], now }), [], 'a dispatcher\'s package waits for an admin: that is a card, not a leftover');
  assert.deepEqual(checkUnfinishedDispatch({ inventory: [], pending: [tr(null), { requestId: 'X', actionJSON: { action: 'sale_bundle', pendingDispatch: { direct: true } } }], now }), []);
  assert.deepEqual(checkUnfinishedDispatch({}), []);
});

test('C12: an approved switch with no mark and no history row of its own does not explain another request\'s rows', async () => {
  const w = world();
  await raise(w, '9B11AAAA', 'approved'); // approved by hand on the sheet: nothing was ever written for it
  await raise(w, '4F72AAAA');
  for (const r of w.fake._store.get('Inventory').slice(1)) r[0] = r[0] === '759' ? '756' : '759';
  w.inventoryRepository.invalidateCache();
  const out = checkSwitchesSettled(await ctxOf(w));
  assert.equal(out.length, 1);
  assert.match(out[0], /^Bale switch 4F72AAAA \(759 ⇄ 756 @ Kano office\) is still waiting, but it is already written \(the rows carry the switched numbers\)\./);
});

test('runAll: a failed read still aborts the whole run (no check reads a sheet of its own)', async () => {
  const w = world();
  await raise(w);
  const real = w.movesRepo.getAllStrict;
  w.movesRepo.getAllStrict = async () => { throw new Error('quota'); };
  try {
    await assert.rejects(() => sentinel.runAll(), /quota/);
    const settingsRepository = src('repositories/settingsRepository');
    const realSettings = settingsRepository.getAll;
    settingsRepository.getAll = async () => ({});
    try {
      assert.deepEqual(await sentinel.sweep(null), { ok: false });
    } finally { settingsRepository.getAll = realSettings; }
  } finally { w.movesRepo.getAllStrict = real; }
});
