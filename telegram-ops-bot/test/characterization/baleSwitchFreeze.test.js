'use strict';

/**
 * EDB-3 — while a bale switch waits, both its bales are frozen (spec
 * specs/EDB-3_BALE_SWITCH.md section 6), and the forced orders of section 8,
 * through the real doors: ✏️ Edit Bale (a plain edit, a number correction),
 * a sale approved on the admins' own button and walked through the wizard,
 * and the transfer service (a dispatcher's package, an admin's direct
 * dispatch, the approval of a package). The approval itself is in
 * baleSwitchAfterSend.test.js.
 *
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 4242 an
 * employee. Offline.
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

const KANO = 'Kano office';
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1', '', o.design || '9059', o.shade, String(than), String(yards), 'available', o.wh || KANO, '1450', '2026-12-01',
  '', '', '', '', '2026-12-01T08:00:00.000Z', 'fabric', `BAL-20261201-${pkg}-${than}${o.wh ? `-${o.wh}` : ''}`, '2026-12-01', 'GRN-7', '', o.batch || 'Dec26', '',
];
const bale = (pkg, lengths, o) => lengths.map((y, i) => inv(pkg, i + 1, y, o));
const STOCK = () => [
  ...bale('759', [30, 30, 30, 30, 30], { shade: '7' }),
  ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' }),
  ...bale('760', [30, 30], { shade: '9' }),
];

let fake;
let restore;
function world(inventory = STOCK()) {
  if (restore) restore();
  fake = createFakeSheets({
    Inventory: [INV_HEADER, ...inventory],
    BaleMovements: [MOVE_HEADER],
    ApprovalQueue: [QUEUE_HEADER],
    AuditLog: [AUDIT_HEADER],
  });
  restore = installFakeSheets(fake);
  src('repositories/inventoryRepository').invalidateCache();
}
world();
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = src('utils/sessionStore');
const usersRepository = src('repositories/usersRepository');
const settingsRepository = src('repositories/settingsRepository');
const inventoryRepository = src('repositories/inventoryRepository');
const approvalQueueRepository = src('repositories/approvalQueueRepository');
const inventoryService = src('services/inventoryService');
const transferService = src('services/transferService');
const baleSwitch = src('services/baleSwitch');

const NAMES = { 777: 'Krishna', 888: 'Musa', 999: 'Office', 4242: 'Abdul' };
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: NAMES[id] || `User${id}` });
usersRepository.getAll = async () => [];
settingsRepository.getAll = async () => ({});
src('services/usageTracker').track = () => {};

const RID = '4f72aaaa-0000-4000-8000-000000000001';
const SALE = '9bf6aaaa-0000-4000-8000-000000000002';
const TRID = 'TR-20261212-003';
const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const invRows = () => fake._store.get('Inventory').slice(1).map((r) => [...r]);
const colA = () => fake._store.get('Inventory').slice(1).map((r) => String(r[0]));
const statuses = () => fake._store.get('Inventory').slice(1).map((r) => r[7]);
const queue = () => fake._store.get('ApprovalQueue').slice(1);
const rowById = (id) => queue().find((r) => r[0] === id);
const ajOf = (id) => JSON.parse(rowById(id)[2]);
const rowOf = (pkg, than) => fake._store.get('Inventory').findIndex((x) => x[0] === pkg && x[5] === String(than)) + 1;
const lastText = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop().args.text;
const textsTo = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.text);
const allButtons = (bot) => bot.calls.flatMap((c) => ((c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard) || []).flat());

/** A waiting switch of 759 and 756 at Kano office, raised by Krishna (straight onto the queue). */
async function raiseSwitch() {
  const all = await inventoryRepository.getAll(true);
  const a = baleSwitch.baleFor(all, '759', null);
  const b = baleSwitch.baleFor(all, '756', null);
  assert.ok(a.ok && b.ok);
  const aj = baleSwitch.payloadFor({
    a: { label: a.label, rows: a.rows }, b: { label: b.label, rows: b.rows },
    photos: [{ bale: '759', file_id: 'PH-759', kind: 'photo' }, { bale: '756', file_id: 'DOC-756', kind: 'document' }], userId: '777',
  });
  fake._store.get('ApprovalQueue').push([RID, '777', JSON.stringify(aj), 'All bale switch operations require 2nd admin approval.', 'pending', new Date(Date.now() - 3600e3).toISOString(), '', '']);
  return aj;
}

const TR = (extra = {}) => ({
  action: 'transfer_stock', from: KANO, to: 'Lagos', lines: [{ design: '9059', shade: '7', qty: 1 }],
  dispatcher: '777', receiver: '888', stage: 'requested', ...extra,
});
const addTransfer = (aj = TR()) => fake._store.get('ApprovalQueue').push([TRID, '4242', JSON.stringify(aj), 'transfer', 'pending', new Date().toISOString(), '', '']);
const onRoad = () => fake._store.get('Inventory').slice(1).filter((r) => r[7] === 'in_transit').map((r) => `${r[0]}#${r[5]}@${r[17]}`);

const FROZEN_MOVE = 'Nothing was moved: bale 759 is in a bale switch that is still waiting (R-4F72). Decide the switch first.';

/* ── 6a · a plain Edit Bale of a frozen bale ─────────────────────────── */

test('6a. a plain Edit Bale of 759 while the switch waits: Send is refused with the request\'s reference, nothing raised', async () => {
  world();
  await raiseSwitch();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('759'));
  const r1 = rowOf('759', 1);
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r1}`, '777'));
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r1}:25`, '777'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL-759' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  const card = lastText(bot);
  assert.ok(card.endsWith('\n_1 change(s) pending_\n⚠️ Request R-4F72 (bale switch) is waiting and names bale 759. Decide it first.'), card);
  assert.equal(queue().length, 1, 'nothing raised');
  assert.ok(!bot.calls.some((c) => c.method === 'sendMessage' && /Approval required/.test(c.args.text || '')));
});

/* ── 6b · number corrections ─────────────────────────────────────────── */

test('6b. a number correction of 759 is held by the waiting switch; another bale cannot take 756 or 759, and no switch card opens', async () => {
  world();
  await raiseSwitch();
  const typed = async (line) => {
    const bot = createFakeBot();
    sessionStore.clear('777');
    await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
    await controller.handleMessage(bot, msg(line));
    assert.ok(!bot.calls.some((c) => /Switch two bales/.test(c.args.text || '')), `${line}: no switch card`);
    assert.ok(!allButtons(bot).some((b) => /^edb:sws:/.test(b.callback_data)), `${line}: no switch button`);
    return lastText(bot);
  };
  assert.equal(await typed('759 to 800'),
    '⚠️ Request R-4F72 (bale switch) is waiting and names bale 759. Approve or reject it first, then correct the number.\n\n✏️ *Bale 759* — bale number\nNow: *759*\n\nType the number printed on the bale.');
  assert.equal(await typed('760 to 756'),
    '⚠️ 756 is already in the sheet: Kano office, design 9059, shade 4, container Dec26, on the shelf. A bale number is used once.\nA switch is not possible: request R-4F72 (bale switch) is waiting and names bale 756. Decide it first.\n\n✏️ *Bale 760* — bale number\nNow: *760*\n\nType the number printed on the bale.');
  assert.equal(await typed('760 to 759'),
    '⚠️ 759 is already in the sheet: Kano office, design 9059, shade 7, container Dec26, on the shelf. A bale number is used once.\nA switch is not possible: request R-4F72 (bale switch) is waiting and names bale 759. Decide it first.\n\n✏️ *Bale 760* — bale number\nNow: *760*\n\nType the number printed on the bale.');
  assert.equal(queue().length, 1, 'nothing raised');
  assert.deepEqual(colA(), ['759', '759', '759', '759', '759', '756', '756', '756', '756', '756', '756', '760', '760']);
});

/* ── 6c · a sale approved on the admins' own button ──────────────────── */

/** Approve a waiting sale as Musa and walk the wizard to its end (rate and payment already answered on the row). */
async function approveSale(bot) {
  await controller.handleCallbackQuery(bot, cb(`approve:${SALE}`, '888'));
  await controller.handleMessage(bot, msg('0', '888'));
  await controller.handleCallbackQuery(bot, cb(`enr:q:${SALE}:mult:none`, '888'));
}
const saleOf = (warehouse) => ({
  action: 'sell_package', packageNo: '756', design: '9059', shade: '4', warehouse, customer: 'ABBA', salesDate: '2026-12-15',
  enrichDraft: { ratePerUnitByDesign: { 9059: 1450 }, paymentMode: 'Not yet paid' },
});

test('6c. a waiting sale of 756 at the store is not sold while the switch waits: the admin is told the freeze sentence', async () => {
  world();
  await raiseSwitch();
  fake._store.get('ApprovalQueue').push([SALE, '4242', JSON.stringify(saleOf(KANO)), 'sale', 'pending', new Date().toISOString(), '', '']);
  const before = invRows();
  const bot = createFakeBot();
  await approveSale(bot);
  assert.deepEqual(textsTo(bot, '888').slice(-1), ['⚠️ Approved but execution failed: Nothing was changed: bale 756 is in a bale switch that is still waiting (R-4F72). Decide the switch first, then approve this again.']);
  assert.deepEqual(textsTo(bot, '4242'), [`⚠️ Your request (${SALE}) was approved but could not be completed. Admin has been notified. Please follow up.`]);
  assert.deepEqual(invRows(), before, 'nothing sold');
  assert.equal(rowById(SALE)[4], 'pending');
  assert.equal(rowById(RID)[4], 'pending');
});

test('6c. the same sale naming 756 in ANOTHER store is not held by the switch', async () => {
  // a bale 756 of another design and container in Lagos (added after the switch was raised)
  world();
  await raiseSwitch();
  fake._store.get('Inventory').push(...bale('756', [25, 25], { shade: '2', design: '9100', wh: 'Lagos', batch: 'Jul26' }));
  inventoryRepository.invalidateCache();
  const sale = { ...saleOf('Lagos'), design: '9100', shade: '2', enrichDraft: { ratePerUnitByDesign: { 9100: 1450 }, paymentMode: 'Not yet paid' } };
  fake._store.get('ApprovalQueue').push([SALE, '4242', JSON.stringify(sale), 'sale', 'pending', new Date().toISOString(), '', '']);
  const pending = await approvalQueueRepository.getAllPending();
  assert.equal(baleSwitch.freezeProblem({ pending, requestId: SALE, aj: sale }), null, 'not frozen');
  const bot = createFakeBot();
  await approveSale(bot);
  const told = textsTo(bot, '888');
  assert.ok(!told.some((t) => /bale switch/.test(t)), told.join('\n'));
  const lagos = fake._store.get('Inventory').slice(1).filter((r) => r[8] === 'Lagos');
  assert.deepEqual(lagos.map((r) => r[7]), ['sold', 'sold'], 'the Lagos bale was sold');
  assert.deepEqual(statuses().slice(0, 13), Array(13).fill('available'), 'the Kano bales are untouched');
});

/* ── 6d · transfers ──────────────────────────────────────────────────── */

test('6d. a dispatcher\'s package and an admin\'s direct dispatch picking 759 are refused; nothing goes on the road, nothing is parked', async () => {
  world();
  await raiseSwitch();
  addTransfer();
  const review = await transferService.submitForAdminReview(TRID, '4242', [['759']]);
  assert.deepEqual(review, { ok: false, message: FROZEN_MOVE });
  assert.equal(ajOf(TRID).stage, 'requested');
  assert.equal(ajOf(TRID).pendingDispatch, undefined, 'the package is not parked');

  const direct = await transferService.dispatch(TRID, '777', [['759']]);
  assert.deepEqual(direct, { ok: false, message: FROZEN_MOVE });
  assert.deepEqual(onRoad(), []);
  assert.equal(ajOf(TRID).stage, 'requested');
  assert.equal(ajOf(TRID).pendingDispatch, null, 'the direct park was taken off again');
});

test('6d. a package parked BEFORE the switch: its approval is refused and the package stays; the switch is refused while it waits', async () => {
  world();
  addTransfer();
  const review = await transferService.submitForAdminReview(TRID, '4242', [['759']]);
  assert.equal(review.ok, true, review.message);
  await raiseSwitch();
  const parked = ajOf(TRID).pendingDispatch;

  const res = await transferService.approveDispatch(TRID, '888');
  assert.deepEqual(res, { ok: false, message: FROZEN_MOVE });
  assert.deepEqual(onRoad(), []);
  assert.equal(ajOf(TRID).stage, 'admin_review');
  assert.deepEqual(ajOf(TRID).pendingDispatch, parked, 'the package stays for the admin');

  const before = invRows();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${RID}`, '888'));
  assert.deepEqual(textsTo(bot, '888'), ['⚠️ Approved but execution failed: Nothing was changed: transfer 12Dec·03 is open and names bale 759. Then tap ✅ Approve here again, or reject this request.']);
  assert.deepEqual(invRows(), before);
  assert.equal(rowById(RID)[4], 'pending');
});

test('6d. after the switch is approved, a dispatch of "759" moves exactly the rows that carry 759 now', async () => {
  world();
  await raiseSwitch();
  const ok = await inventoryService.executeApprovedAction(RID, '888');
  assert.equal(ok.ok, true, ok.message);
  // 759 now reads what was under 756: shade 4, six thans (rows 7–12)
  addTransfer(TR({ lines: [{ design: '9059', shade: '4', qty: 1 }] }));
  const res = await transferService.dispatch(TRID, '777', [['759']]);
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(onRoad(), [1, 2, 3, 4, 5, 6].map((n) => `759#${n}@BAL-20261201-756-${n}`));
  assert.deepEqual(ajOf(TRID).bales, ['759']);
  assert.deepEqual(ajOf(TRID).baleUids, [1, 2, 3, 4, 5, 6].map((n) => `BAL-20261201-756-${n}`));
  // the old description of 759 (shade 7) is not on the shelf under 759 any more
  addTransfer(TR());
  fake._store.get('ApprovalQueue').slice(-1)[0][0] = 'TR-20261212-004';
  const old = await transferService.dispatch('TR-20261212-004', '777', [['759']]);
  assert.deepEqual(old, { ok: false, message: 'No stock left for any line — decline the transfer instead.' });
});

/* ── 7 · the forced orders of spec section 8 ─────────────────────────── */

for (const first of ['dispatch', 'switch']) {
  test(`7i. an admin's dispatch of 759 and the switch's approval started at the same moment (${first} first): never both, nothing on the road under a number not picked`, async () => {
    world();
    await raiseSwitch();
    addTransfer();
    const run = {
      dispatch: () => transferService.dispatch(TRID, '777', [['759']]),
      switch: () => inventoryService.executeApprovedAction(RID, '888'),
    };
    const second = first === 'dispatch' ? 'switch' : 'dispatch';
    const p1 = run[first]();
    const p2 = run[second]();
    const [r1, r2] = await Promise.all([p1, p2]);
    const out = { [first]: r1, [second]: r2 };
    assert.ok(!(out.dispatch.ok && out.switch.ok), 'the two never both succeed on one bale');
    for (const r of fake._store.get('Inventory').slice(1).filter((x) => x[7] === 'in_transit')) {
      assert.equal(String(r[0]), '759', 'every row on the road carries the number picked');
      assert.equal(r[4], '7', 'and is the cloth that was under 759 when it was picked');
    }
    if (out.switch.ok) assert.deepEqual(onRoad(), []);
    if (!out.dispatch.ok) {
      assert.deepEqual(onRoad(), []);
      assert.ok(!ajOf(TRID).pendingDispatch, 'no park left on the transfer');
      assert.equal(ajOf(TRID).stage, 'requested');
    }
    // The order these doors run in today: whichever starts first holds the store's dispatch lock.
    if (first === 'dispatch') {
      assert.deepEqual(out.dispatch, { ok: false, message: FROZEN_MOVE });
      assert.equal(out.switch.ok, true, out.switch.message);
    } else {
      assert.equal(out.switch.ok, true, out.switch.message);
      // 759 now reads shade 4: the line (shade 7) finds no 759 on the shelf.
      assert.deepEqual(out.dispatch, { ok: false, message: 'No stock left for any line — decline the transfer instead.' });
    }
    assert.deepEqual(colA().slice(0, 11), ['756', '756', '756', '756', '756', '759', '759', '759', '759', '759', '759'], 'the switch landed once');
  });
}

test('7ii. the dispatch has picked and parked, another process exchanges the numbers, then the flip runs: nothing goes on the road under the wrong number', async () => {
  world();
  addTransfer();
  const orig = inventoryRepository.transitionBales;
  let parkedSeen = null;
  inventoryRepository.transitionBales = async (...args) => {
    parkedSeen = ajOf(TRID).pendingDispatch;
    // another bot process writes the switch between the pick and the flip
    const rows = fake._store.get('Inventory');
    for (let i = 1; i < rows.length; i += 1) {
      if (rows[i][0] === '759') rows[i][0] = '756';
      else if (rows[i][0] === '756') rows[i][0] = '759';
    }
    inventoryRepository.invalidateCache();
    return orig(...args);
  };
  let res;
  try { res = await transferService.dispatch(TRID, '777', [['759']]); } finally { inventoryRepository.transitionBales = orig; }
  assert.ok(parkedSeen && parkedSeen.direct === true, 'the bales were named on the row before the flip');
  assert.deepEqual(parkedSeen.bales, ['759']);
  assert.deepEqual(res, { ok: false, message: 'Stock changed while dispatching — every picked bale was taken by another transaction. Open dispatch again and re-pick.' });
  assert.deepEqual(onRoad(), [], 'neither the picked rows (now 756) nor the rows now carrying 759 went on the road');
  assert.equal(ajOf(TRID).pendingDispatch, null);
  assert.equal(ajOf(TRID).stage, 'requested');
});
