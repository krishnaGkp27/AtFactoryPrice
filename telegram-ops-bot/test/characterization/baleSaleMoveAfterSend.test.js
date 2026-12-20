'use strict';

/**
 * EDB-4 — a sale entered on the wrong bale, AFTER ✅ Send, through the real
 * doors: the approval and the rejection on the admins' own buttons
 * (approve:/reject: through the real controller and approvalEvents), the
 * 🛂 Approvals inbox, 📨 My Requests, the hourly reminder, 🔔 Remind
 * approvers, and the readers and nightly checks after the move. Spec
 * specs/EDB-4_SALE_ON_WRONG_BALE.md sections 5, 7, 8 and 13.
 *
 * The request is raised the way the door raises it (approvalGate.raise with
 * baleSaleMove.payloadFor), without the Edit Bale door itself, which has its
 * own tests.
 *
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 31 Abdul
 * (dispatch, Kano office), 33 Bello (warehouse, Kano office), 32 Sani
 * (warehouse, Lagos). Made-up buyers: Buyer One, Buyer Two. Offline.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const src = (p) => require(path.join(SRC, p));

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];
const CUST_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const cust = (id, name) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '2026-01-10', '', '[]', 'Kano office', '2026-02-27'];

const KANO = 'Kano office';
/** One Inventory row (one than), as test/unit/services/baleSaleMove.test.js builds them. */
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1400', '', '9043-B', '9', String(than), String(yards),
  o.status || 'available', KANO, '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const sold = (pkg, than, buyer, day) => inv(pkg, than, 30, { status: 'sold', soldTo: buyer, soldDate: day });
/** The owner's pair (spec section 13): 6147 thans 1 to 4 sold, than 5 on the shelf; 6148 whole. */
const PAIR = () => [
  sold('6147', 1, 'Buyer One', '2026-02-27'),
  sold('6147', 2, 'Buyer Two', '2026-08-06'),
  sold('6147', 3, 'Buyer Two', '2026-07-13'),
  sold('6147', 4, 'Buyer Two', '2026-08-18'),
  inv('6147', 5, 30),
  ...[1, 2, 3, 4, 5].map((k) => inv('6148', k, 30)),
];
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', (o.at || '2026-02-02').slice(0, 10), baleNo, '9043-B', '9', 'Feb26',
  o.thans || 1, o.from || `available @ ${KANO}`, o.to || `available @ ${KANO}`, kind, o.ref || '', o.user || 'system', o.current ? 'YES' : '',
];
/** The bale history as the sales wrote it: every sale of 6147 logged under 6147. */
const HISTORY = () => [
  move('6147', 'receive', { thans: 5 }),
  move('6148', 'receive', { thans: 5, current: true }),
  move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer One' }),
  move('6147', 'sale', { at: '2026-07-13T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('6147', 'sale', { at: '2026-08-06T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('6147', 'sale', { at: '2026-08-18T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer Two', current: true }),
];

let fake;
let restore;
function world() {
  if (restore) restore();
  fake = createFakeSheets({
    Inventory: [INV_HEADER, ...PAIR()],
    BaleMovements: [MOVE_HEADER, ...HISTORY()],
    ApprovalQueue: [QUEUE_HEADER],
    AuditLog: [AUDIT_HEADER],
    Customers: [CUST_HEADER, cust('c1', 'Buyer One'), cust('c2', 'Buyer Two')],
  });
  restore = installFakeSheets(fake);
  src('repositories/inventoryRepository').invalidateCache();
}
world();
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = src('utils/sessionStore');
const config = src('config');
const usersRepository = src('repositories/usersRepository');
const settingsRepository = src('repositories/settingsRepository');
const approvalQueueRepository = src('repositories/approvalQueueRepository');
const inventoryRepository = src('repositories/inventoryRepository');
const movesRepo = src('repositories/baleMovementsRepository');
const adminNotice = src('services/adminNotice');
const approvalGate = src('services/approvalGate');
const baleSaleMove = src('services/baleSaleMove');
const baleSwitch = src('services/baleSwitch');
const baleRenumber = src('services/baleRenumber');
const sentinel = src('services/consistencySentinel');
const inbox = src('flows/approvalsInboxFlow');
const reminder = src('services/approvalReminder');

const RID = '4f72aaaa-0000-4000-8000-000000000001';
src('utils/idGenerator').requestId = () => RID;
const NAMES = { 777: 'Krishna', 888: 'Musa', 999: 'Office' };
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: NAMES[id] || `User${id}` });
const STAFF = () => [
  { user_id: '31', name: 'Abdul', status: 'active', department: 'Dispatch', warehouses: [KANO] },
  { user_id: '33', name: 'Bello', status: 'active', department: 'Warehouse', warehouses: [KANO] },
  { user_id: '32', name: 'Sani', status: 'active', department: 'Warehouse', warehouses: ['Lagos'] },
  { user_id: '888', name: 'Musa', status: 'active', department: 'Dispatch', warehouses: [KANO] },
];
usersRepository.getAll = async () => STAFF();
settingsRepository.getAll = async () => ({});
src('services/usageTracker').track = () => {};

const ADMINS = [...config.access.adminIds];
test.afterEach(() => { adminNotice.bind(null); config.access.adminIds = [...ADMINS]; });

const invRows = () => fake._store.get('Inventory').slice(1).map((r) => [...r]);
const colA = () => fake._store.get('Inventory').slice(1).map((r) => String(r[0]));
const withoutAandP = (rows) => rows.map((r) => r.filter((_, i) => i !== 0 && i !== 15));
const queueRow = () => fake._store.get('ApprovalQueue')[1];
const moveRows = () => fake._store.get('BaleMovements').slice(1);
const textsTo = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.text);
const lastRendered = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const kbRows = (c) => c.args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const STAMP = '\\d{2}-[A-Z][a-z]{2} \\d{2}:\\d{2}';
/** The admins' notices go to this bot (an executor holds no bot of its own). */
function bound(bot) { adminNotice.bind(bot); return bot; }

const ORIGINAL_A = ['6147', '6147', '6147', '6147', '6147', '6148', '6148', '6148', '6148', '6148'];
const MOVED_A = ['6148', '6148', '6148', '6148', '6147', '6147', '6147', '6147', '6147', '6148'];
const DONE_LINES = '6148 · 4 thans sold · 1 on the shelf\n6147 · 5 thans on the shelf · 150 yd';
const NOTICE = '🧾 Sales of 6147 are now on 6148 · R-4F72\nAsked by Krishna · approved by Musa\n4 thans · Buyer One 1 · Buyer Two 3';
const STORE_LINE = '📦 9043-B shade 9 · Kano office\nBale 6147 is whole: 5 thans.\nBale 6148 is the opened one: 1 than left.';

/** Raise the correction as the door does: the judge, the payload, the approval gate. */
async function raise({ by = '777', createdAt = new Date(Date.now() - 3 * 3600e3).toISOString() } = {}) {
  const all = await inventoryRepository.getAll(true);
  const row = all.find((r) => r.packageNo === '6147');
  const self = { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: src('services/baleIdentity').baleKey(row) };
  const j = await baleSaleMove.judge({
    all, pending: await approvalQueueRepository.getAllPending(), typed: '6148', self,
    loadMoves: () => movesRepo.getAllStrict(), askerId: by,
  });
  assert.equal(j.ok, true, `the pair must be movable in this test, got ${JSON.stringify(j)}`);
  const aj = baleSaleMove.payloadFor({ a: j.a, b: j.b, photos: [{ bale: '6147', file_id: 'PH-6147', kind: 'photo' }], userId: by });
  const raised = await approvalGate.raise({ userId: by, action: baleSaleMove.ACTION, actionJSON: aj, fresh: true });
  assert.equal(raised.ok, true, JSON.stringify(raised));
  assert.equal(raised.requestId, RID);
  const q = queueRow();
  assert.ok(q && q[0] === RID && q[4] === 'pending', 'the correction is waiting');
  q[5] = createdAt;
  return JSON.parse(q[2]);
}

/** Every nightly check against the workbook as it is, past the grace window. */
async function sentinelFindings(now = Date.now() + 60 * 60 * 1000) {
  const [inventory, movements, queueRows] = await Promise.all([
    inventoryRepository.getAll(true), movesRepo.getAllStrict(), approvalQueueRepository.getAllWithRowIndex(),
  ]);
  const pending = queueRows.filter((q) => String(q.status).toLowerCase() === 'pending');
  const resolved = queueRows.filter((q) => String(q.status).toLowerCase() !== 'pending');
  const ctx = { inventory, movements, queueRows, pending, resolved, now, removed: new Set() };
  const i = sentinel._internals;
  const checks = {
    C1: i.checkSoldHaveSaleMovements, C2: i.checkReturnsAreApproved, C3: i.checkInTransit, C4: i.checkCurrentFlags,
    C5: i.checkSoldToResolves, C6: i.checkDuplicateLiveNumbers, C7: i.checkRequestIdUniqueness, C8: i.checkPendingSalesAlreadySold,
    C9: i.checkSoldDatesReadable, C10: i.checkUidsUnique, C11: i.checkShadeSpellings, C12: i.checkSwitchesSettled,
    C13: i.checkSwitchRowsOnce, C14: i.checkTransferNumbers, C15: i.checkUnfinishedDispatch,
    C16: i.checkRemovedWarehouseStock, // WH-R1 — no warehouse is removed in this story
  };
  assert.equal(Object.keys(checks).length, sentinel.CHECK_TOTAL, 'Data Health runs 16 checks');
  const out = {};
  for (const [id, run] of Object.entries(checks)) {
    const r = await run(ctx);
    const findings = Array.isArray(r) ? r : r.findings;
    if (findings.length) out[id] = findings;
  }
  return out;
}

/* ── a · b · the approval, on the admins' own buttons ────────────────── */

test('a + b. Approve: the asker is refused and nothing is written; another admin moves the sales in ONE write, and everyone is told', async () => {
  world();
  await raise();
  const before = invRows();
  const movesBefore = moveRows().map((r) => [...r]);
  const audits = fake._store.get('AuditLog').length; // the gate's own line of the raise

  // a · the asker's own Approve: refused by the queue's own guard
  const own = bound(createFakeBot());
  await controller.handleCallbackQuery(own, cb(`approve:${RID}`, '777'));
  assert.deepEqual(own.calls.map((c) => [c.method, c.args.opts && c.args.opts.text]), [
    ['answerCallbackQuery', '🔒 You cannot approve your own request — a second admin must review it.'],
  ]);
  assert.deepEqual(colA(), ORIGINAL_A);
  assert.deepEqual(invRows(), before);
  assert.deepEqual(moveRows(), movesBefore);
  assert.equal(queueRow()[4], 'pending');
  assert.equal(fake._store.get('AuditLog').length, audits, 'no audit line');

  // b · another admin: ONE write
  const sheetsClient = src('repositories/sheetsClient');
  const wrapped = sheetsClient.atomicWrite;
  let writes = 0;
  sheetsClient.atomicWrite = async (ops) => { writes += 1; return wrapped(ops); };
  const bot = bound(createFakeBot());
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${RID}`, '888'));
  } finally { sheetsClient.atomicWrite = wrapped; }
  assert.equal(writes, 1, 'ONE all-or-nothing write');
  assert.deepEqual(colA(), MOVED_A, 'only the pairs exchange their bale number');
  assert.deepEqual(withoutAandP(invRows()), withoutAandP(before), 'buyers, sale days, rates, ids, thans, lengths and stores untouched');
  assert.deepEqual(invRows().map((r, i) => r[15] !== before[i][15]), [true, true, true, true, false, true, true, true, true, false],
    'only the paired rows are stamped');
  assert.deepEqual(invRows()[4], before[4], 'than 5 of 6147 is not written');
  assert.deepEqual(invRows()[9], before[9], 'than 5 of 6148 is not written');

  // the history: two salemove rows; the older Current flags down
  const moves = moveRows();
  assert.equal(moves.length, movesBefore.length + 2);
  assert.deepEqual(moves.slice(0, movesBefore.length).map((r) => r[12]), movesBefore.map(() => ''), 'the older Current flags come down');
  const added = moves.slice(movesBefore.length);
  for (const r of added) {
    assert.ok(r[0] && !Number.isNaN(Date.parse(r[0])), 'a timestamp');
    assert.match(String(r[1]), /^\d{4}-\d{2}-\d{2}$/, 'the day it was moved');
  }
  assert.deepEqual(added.map((r) => r.slice(2)), [
    [6147, '9043-B', 9, 'Feb26', 4, `available @ ${KANO}`, `available @ ${KANO}`, 'salemove', 'sales to 6148 | 4t', `approval:${RID}`, 'YES'],
    [6148, '9043-B', 9, 'Feb26', 4, `available @ ${KANO}`, `available @ ${KANO}`, 'salemove', `was 6147 @ ${KANO}`, `approval:${RID}`, 'YES'],
  ]);

  // one audit line; the request approved, with its mark
  const audit = fake._store.get('AuditLog').slice(audits).filter((r) => r[1] === 'move_bale_sales');
  assert.equal(audit.length, 1, 'one audit line for the move');
  const payload = JSON.parse(audit[0][2]);
  assert.deepEqual([payload.requestId, payload.from, payload.to, payload.requestedBy, payload.approvedBy], [RID, '6147', '6148', '777', '888']);
  assert.equal(queueRow()[4], 'approved');
  assert.equal(queueRow()[7], 'Musa');
  const stored = JSON.parse(queueRow()[2]);
  assert.ok(stored.apply && stored.apply.token && stored.apply.doneAt, 'the request carries its done mark');
  assert.equal(stored.apply.by, '888');

  // the approving admin's reply
  assert.deepEqual(textsTo(bot, '888'), [`✅ Request ${RID} approved by Musa. Changes applied.\n🧾 The sales of 6147 are now on 6148.\n${DONE_LINES}`]);
  // the requester's closing card
  const closing = textsTo(bot, '777');
  assert.equal(closing.length, 1);
  assert.match(closing[0], new RegExp(`^✅ Approved · 1 of 1\\n🧾 Sale on wrong bale · 6147 → 6148 · 4 thans · Kano office\\n✅ Musa · ${STAMP}\\n🧾 The sales of 6147 are now on 6148\\.\\n`));
  assert.ok(closing[0].endsWith(`\n${DONE_LINES}\nRef R-4F72`), closing[0]);
  // every OTHER admin: the notice, word for word
  assert.deepEqual(textsTo(bot, '999'), [NOTICE]);
  // the store's dispatch and warehouse people (admins left out, another store left out)
  assert.deepEqual(textsTo(bot, '31'), [STORE_LINE]);
  assert.deepEqual(textsTo(bot, '33'), [STORE_LINE]);
  assert.doesNotMatch(STORE_LINE, /sheet/i);
  assert.deepEqual(textsTo(bot, '32'), [], 'a person of another store is not told');
  assert.deepEqual([...new Set(bot.calls.filter((c) => ['sendMessage', 'sendPhoto', 'sendDocument'].includes(c.method)).map((c) => String(c.args.chatId)))].sort(),
    ['31', '33', '777', '888', '999'], 'nobody else gets anything');

  // a later tap on a decided request is dead
  const late = bound(createFakeBot());
  await controller.handleCallbackQuery(late, cb(`approve:${RID}`, '999'));
  assert.deepEqual(colA(), MOVED_A);
  assert.match(textsTo(late, '999')[0], new RegExp(`^ℹ️ Request ${RID} was already approved on .+ — no change made\\.$`));
});

/* ── c · the only admin approves their own request ───────────────────── */

test('c. the asker is the ONLY admin on the list and approves their own request: nothing is written, a second admin is needed', async () => {
  world();
  await raise();
  const before = invRows();
  const movesBefore = moveRows().map((r) => [...r]);
  const audits = fake._store.get('AuditLog').length;
  config.access.adminIds = ['777'];
  const bot = bound(createFakeBot());
  await controller.handleCallbackQuery(bot, cb(`approve:${RID}`, '777'));
  assert.deepEqual(invRows(), before, 'nothing is written');
  assert.deepEqual(moveRows(), movesBefore);
  assert.equal(fake._store.get('AuditLog').length, audits, 'no audit line');
  assert.equal(queueRow()[4], 'pending', 'the request still waits');
  const said = textsTo(bot, '777');
  // The two lines after the first are approvalEvents' generic wording of any
  // executor refusal (an ask-first file, older than this door): the request
  // still waits, as the queue row says.
  assert.deepEqual(said, [
    '⚠️ Approved but execution failed: Nothing was changed: a sale correction needs a second admin.',
    `⚠️ Your request (${RID}) was approved but could not be completed. Admin has been notified. Please follow up.`,
  ]);
});

/* ── d · Reject before any approval ──────────────────────────────────── */

test('d. Reject before any approval: rejected, nothing written, both bales free again', async () => {
  world();
  await raise();
  const before = invRows();
  const movesBefore = moveRows().map((r) => [...r]);
  // while it waits both bales are held
  const saleOf6148 = { action: 'sale_bundle', items: [{ packageNo: '6148', thanNo: 5 }], packageNos: ['6148'] };
  const pendingNow = await approvalQueueRepository.getAllPending();
  assert.ok(baleSwitch.freezeProblem({ pending: pendingNow, requestId: 'SALE-1', aj: saleOf6148 }), 'a sale of 6148 is held while it waits');
  assert.ok(await baleSwitch.frozenProblem(['6147'], KANO), 'a dispatch of 6147 is held while it waits');

  const bot = bound(createFakeBot());
  await controller.handleCallbackQuery(bot, cb(`reject:${RID}`, '888'));
  assert.equal(queueRow()[4], 'rejected');
  assert.deepEqual(invRows(), before);
  assert.deepEqual(moveRows(), movesBefore, 'no history row');
  assert.equal(fake._store.get('AuditLog').slice(1).filter((r) => r[1] === 'move_bale_sales').length, 0);
  assert.deepEqual(textsTo(bot, '888'), [`❌ Request ${RID} rejected.`]);
  assert.match(textsTo(bot, '777')[0], new RegExp(`^❌ Rejected by Musa · ${STAMP}\\n🧾 Sale on wrong bale · 6147 → 6148 · 4 thans · Kano office\\nRef R-4F72$`));
  assert.deepEqual(textsTo(bot, '999'), []);
  assert.deepEqual(textsTo(bot, '31'), [], 'the store is told nothing: nothing changed');

  // both bales free again
  const pendingAfter = await approvalQueueRepository.getAllPending();
  assert.equal(baleSwitch.freezeProblem({ pending: pendingAfter, requestId: 'SALE-1', aj: saleOf6148 }), null);
  assert.equal(await baleSwitch.frozenProblem(['6147', '6148'], KANO), null);
  assert.deepEqual(await baleSwitch.frozenNumbers(KANO), {});
});

/* ── e · written, but the request stayed open ────────────────────────── */

test('e. a move written by an Approve that could not close the request: Reject is refused, the next Approve closes it and writes nothing', async () => {
  world();
  await raise();
  const realStatus = approvalQueueRepository.updateStatus;
  let fail = true;
  approvalQueueRepository.updateStatus = async (...a) => { if (fail) { fail = false; throw new Error('socket hang up'); } return realStatus(...a); };
  try {
    const first = bound(createFakeBot());
    await controller.handleCallbackQuery(first, cb(`approve:${RID}`, '888'));
    assert.deepEqual(colA(), MOVED_A, 'the move is written');
    assert.equal(queueRow()[4], 'pending', 'only the request stayed open');
    assert.deepEqual(textsTo(first, '888'), [`⚠️ Error processing request ${RID}: Applied. Only the request could not be marked approved (socket hang up). ${baleSaleMove.AFTER_APPLY_HINT}`]);
    assert.deepEqual(textsTo(first, '999'), [], 'nobody is told of a move whose request is not closed');
    assert.deepEqual(textsTo(first, '31'), []);
    const after = invRows();
    const moves = moveRows().length;

    const rej = bound(createFakeBot());
    await controller.handleCallbackQuery(rej, cb(`reject:${RID}`, '999'));
    assert.deepEqual(textsTo(rej, '999'), ['⚠️ Rejection failed: this correction is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.']);
    assert.equal(queueRow()[4], 'pending');
    assert.deepEqual(invRows(), after);

    const sheetsClient = src('repositories/sheetsClient');
    const wrapped = sheetsClient.atomicWrite;
    let writes = 0;
    sheetsClient.atomicWrite = async (ops) => { writes += 1; return wrapped(ops); };
    const close = bound(createFakeBot());
    try {
      await controller.handleCallbackQuery(close, cb(`approve:${RID}`, '999'));
    } finally { sheetsClient.atomicWrite = wrapped; }
    assert.equal(writes, 0, 'nothing is written to stock (the mark is already there)');
    assert.deepEqual(invRows(), after, 'the sales are not moved back');
    assert.equal(moveRows().length, moves, 'no second history row');
    assert.equal(queueRow()[4], 'approved');
    assert.deepEqual(textsTo(close, '999'), [`✅ Request ${RID} approved by Musa + Office. Changes applied.\n🧾 The sales of 6147 were already moved to 6148 by an earlier approval. This tap closed the request and changed nothing again.`]);
    assert.deepEqual(textsTo(close, '888'), ['🧾 Sales of 6147 are now on 6148 · R-4F72\nAsked by Krishna · approved by Musa · closed by Office\n4 thans · Buyer One 1 · Buyer Two 3']);
    assert.deepEqual(textsTo(close, '31'), [STORE_LINE]);
    assert.equal(queueRow()[7], 'Musa + Office', 'the Approver cell names who wrote it and who closed it');
    assert.equal(fake._store.get('AuditLog').slice(1).filter((r) => r[1] === 'move_bale_sales').length, 1);
  } finally { approvalQueueRepository.updateStatus = realStatus; }
});

/* ── f · 🛂 Approvals ────────────────────────────────────────────────── */

test('f. the inbox: listed in Stock intake; the card is the approval summary with "Photo below"; the chip opens the photo; the decided record after approval', async () => {
  world();
  const aj = await raise({ createdAt: new Date().toISOString() });
  const bot = createFakeBot();
  sessionStore.clear('888');
  await inbox.start(bot, '888', '888', null);
  assert.equal(kbRows(lastRendered(bot))[0][0], '📦 Stock intake — 1 ⚠️ 🟢today|abx:cat:intake', 'the dual badge');
  await inbox.handleCallback(bot, cb('abx:cat:intake', '888'));
  const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short' });
  assert.deepEqual(kbRows(lastRendered(bot))[0], [`🟢 ${today} · sale correction · Krishna|abx:i:0`]);
  await inbox.handleCallback(bot, cb('abx:i:0', '888'));
  const item = lastRendered(bot);
  assert.equal(item.args.text, `${baleSaleMove.approvalSummary(aj, { chips: true })}\n\n_Requested by Krishna · today · R-4F72_`);
  assert.match(item.args.text, /📷 Photo below: bale 6147, still packed\./);
  assert.deepEqual(kbRows(item), [
    [`✅ Approve|abx:ok:${RID}`, `❌ Reject|abx:no:${RID}`],
    ['📷 Bale 6147|abx:doc:0'],
    ['⬅ Back to list|abx:back'],
    ['❌ Close|abx:close'],
  ]);
  await inbox.handleCallback(bot, cb('abx:doc:0', '888'));
  const files = bot.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendDocument');
  assert.deepEqual(files.map((c) => [c.method, c.args.photo || c.args.doc, c.args.opts.caption]), [
    ['sendPhoto', 'PH-6147', '📷 Bale 6147 — R-4F72'],
  ]);

  // approved: the decided record
  const ok = bound(createFakeBot());
  await controller.handleCallbackQuery(ok, cb(`approve:${RID}`, '888'));
  assert.equal(queueRow()[4], 'approved');
  const rec = createFakeBot();
  sessionStore.clear('888');
  await inbox.start(rec, '888', '888', null);
  await inbox.handleCallback(rec, cb('abx:cat:decided', '888'));
  assert.deepEqual(kbRows(lastRendered(rec))[0], [`✅ ${today} · sale correction · Krishna|abx:i:0`]);
  await inbox.handleCallback(rec, cb('abx:i:0', '888'));
  const record = lastRendered(rec);
  const day = record.args.text.match(/ · (\d{2}-[A-Z][a-z]{2}-\d{4}) — no action needed\._$/);
  assert.ok(day, record.args.text);
  assert.equal(record.args.text, `${baleSaleMove.approvalSummary(aj, { decided: true })}\n\n✅ _Already approved by Musa · ${day[1]} — no action needed._`);
  assert.match(record.args.text, /\nWhen it was sent\n6147 · 4 thans sold · 1 on the shelf\n/);
  assert.match(record.args.text, /\nThe correction asked for\n6148 · 4 thans sold · 1 on the shelf\n/);
  assert.deepEqual(kbRows(record), [
    ['📷 Bale 6147|abx:doc:0'],
    ['⬅ Back to list|abx:back'],
    ['❌ Close|abx:close'],
  ]);
  await inbox.handleCallback(rec, cb('abx:doc:0', '888'));
  assert.equal(rec.calls.filter((c) => c.method === 'sendPhoto').pop().args.photo, 'PH-6147');
});

/* ── g · 📨 My Requests ──────────────────────────────────────────────── */

test('g. My Requests: the asker\'s waiting row names the correction in one line and opens its status card', async () => {
  world();
  await raise();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:my_requests', '777'));
  const list = lastRendered(bot);
  assert.equal(list.args.text, '📨 My requests · ⏳ Waiting\n\n1. 🧾 Sale on wrong bale · 6147 → 6148 · 4 thans · Kano office\n    R-4F72 · 3h · 🛂 with an admin');
  assert.ok(kbRows(list).flat().includes(`1|myr:o:m:w:0:${RID}`));
  await controller.handleCallbackQuery(bot, cb(`myr:o:m:w:0:${RID}`, '777'));
  const status = lastRendered(bot);
  assert.match(status.args.text, new RegExp(`^📋 Request R-4F72\\n🧾 Sale on wrong bale · 6147 → 6148 · 4 thans · Kano office\\nRaised by Krishna · ${STAMP} · 3h waiting\\n🛂 Waiting on approval · 0 of 1 signed$`));
  assert.deepEqual(kbRows(status), [[`🔔 Remind approvers|apg:nudge:${RID}`], ['⬅ Back to list|myr:l:m:w:0', '🏠 Menu|act:__back__']]);
});

/* ── h · the hourly reminder and 🔔 Remind approvers ─────────────────── */

test('h. the hourly reminder: the photo, then the card, to the admins who have not signed; never the asker', async () => {
  world();
  await raise();
  const saved = settingsRepository.getAll;
  settingsRepository.getAll = async () => ({ APPROVAL_REMINDER_HOURS: 6 });
  try {
    reminder._resetForTests();
    const bot = createFakeBot();
    assert.equal(await reminder.sweep(bot, { now: Date.now() }), 1);
    const seen = bot.calls.filter((c) => ['sendMessage', 'sendPhoto', 'sendDocument'].includes(c.method))
      .map((c) => [c.method, String(c.args.chatId), c.args.photo || c.args.doc || (/Approval required/.test(c.args.text) ? 'CARD' : c.args.text)]);
    assert.deepEqual(seen, [
      ['sendPhoto', '888', 'PH-6147'],
      ['sendPhoto', '999', 'PH-6147'],
      ['sendMessage', '888', 'CARD'],
      ['sendMessage', '999', 'CARD'],
    ], 'the picture comes first: the card says "Photo above"');
    assert.deepEqual(bot.calls.filter((c) => c.method === 'sendPhoto').map((c) => c.args.opts.caption), [
      '📷 Bale 6147, still packed: for the sales of 6147 that move to 6148',
      '📷 Bale 6147, still packed: for the sales of 6147 that move to 6148',
    ]);
    const card = bot.calls.find((c) => c.method === 'sendMessage');
    assert.ok(card.args.text.startsWith('⏰ Reminder — this approval is still waiting\n\n🔔 *Approval required* · R\\-4F72\nFrom: Krishna\n\n🧾 Sale entered on the wrong bale\n'), card.args.text);
    assert.match(card.args.text, /📷 Photo above: bale 6147, still packed\\\./);
    assert.deepEqual(card.args.opts.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`approve:${RID}`, `reject:${RID}`]);
  } finally { settingsRepository.getAll = saved; }
});

test('h. 🔔 Remind approvers: the photo goes before the card here too, to the admins who have not signed', async () => {
  world();
  await raise();
  const bot = createFakeBot();
  const res = await approvalGate.nudge({ bot, requestId: RID, byUserId: '777' });
  assert.equal(res.ok, true, JSON.stringify(res));
  const to = (id) => bot.calls.filter((c) => String(c.args.chatId) === id);
  for (const admin of ['888', '999']) {
    assert.deepEqual(to(admin).map((c) => c.method), ['sendPhoto', 'sendMessage'], `${admin}: the picture, then the card that says "above"`);
    assert.equal(to(admin)[0].args.photo, 'PH-6147');
    assert.match(to(admin)[1].args.text, /📷 Photo above: bale 6147, still packed\\\./);
  }
  assert.equal(to('777').length, 0, 'never the asker');
});

/* ── i · the readers and the nightly checks after the move ───────────── */

test('i. after the approval: the old sale history of 6147 reads as 6148\'s, and every nightly check is clean for both bales', async () => {
  world();
  assert.deepEqual(await sentinelFindings(), {}, 'clean before the move');
  await raise();
  assert.deepEqual(await sentinelFindings(), {}, 'clean while it waits');
  const bot = bound(createFakeBot());
  await controller.handleCallbackQuery(bot, cb(`approve:${RID}`, '888'));
  assert.equal(queueRow()[4], 'approved');
  assert.deepEqual(colA(), MOVED_A);

  const moves = await movesRepo.getAllStrict();
  const now = baleRenumber.resolver(moves);
  const sales = moves.filter((m) => m.kind === 'sale');
  assert.equal(sales.length, 4);
  assert.deepEqual(sales.map((m) => String(now(m).baleNo)), ['6148', '6148', '6148', '6148'], 'the sale history follows the sales');
  const receives = moves.filter((m) => m.kind === 'receive');
  assert.deepEqual(receives.map((m) => String(now(m).baleNo)), ['6147', '6148'], 'every other row stays with its own bale');

  // the sold rows now read under 6148, with their buyers
  const all = await inventoryRepository.getAll(true);
  assert.deepEqual(all.filter((r) => r.packageNo === '6148').map((r) => [r.thanNo, r.status, r.soldTo]), [
    [1, 'sold', 'Buyer One'], [2, 'sold', 'Buyer Two'], [3, 'sold', 'Buyer Two'], [4, 'sold', 'Buyer Two'], [5, 'available', ''],
  ]);
  assert.ok(all.filter((r) => r.packageNo === '6147').every((r) => r.status === 'available'));

  assert.deepEqual(await sentinelFindings(), {}, 'all 16 checks clean after the move');
});
