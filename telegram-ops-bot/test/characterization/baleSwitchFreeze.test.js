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

const FROZEN_MOVE = 'Nothing was moved: bale 759 is in a bale switch that is still waiting (R-4F72). It is free once an admin has approved or rejected the switch.';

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

test('6a. a switch that waits in ANOTHER store does not hold a plain edit of this store\'s bale of the same number', async () => {
  // Lagos holds its own 759 and 756 (another design); the switch waits there. Kano's 759 is edited.
  const lagos = (pkg, lengths, shade) => bale(pkg, lengths, { shade, wh: 'Lagos', design: '9100', batch: 'Jul26' });
  world([...STOCK(), ...lagos('759', [20, 20], '1'), ...lagos('756', [20, 20, 20], '2')]);
  const all = await inventoryRepository.getAll(true);
  const pick = (pkg) => ({ label: pkg, rows: all.filter((r) => r.packageNo === pkg && r.warehouse === 'Lagos') });
  const aj = baleSwitch.payloadFor({ a: pick('759'), b: pick('756'), photos: [{ bale: '759', file_id: 'P1', kind: 'photo' }, { bale: '756', file_id: 'P2', kind: 'photo' }], userId: '888' });
  assert.equal(aj.warehouse, 'Lagos');
  fake._store.get('ApprovalQueue').push([RID, '888', JSON.stringify(aj), 'dual', 'pending', new Date().toISOString(), '', '']);
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('759'));
  // two bales carry 759: the door asks which store; Kano office is the one being edited
  const pickStore = allButtons(bot).filter((b) => /Kano office/.test(b.text)).pop();
  if (pickStore) await controller.handleCallbackQuery(bot, cb(pickStore.callback_data, '777'));
  const r1 = rowOf('759', 1);
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r1}`, '777'));
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r1}:25`, '777'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL-759' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  assert.doesNotMatch(lastText(bot), /bale switch\) is waiting and names bale 759/);
  assert.deepEqual(queue().map((r) => JSON.parse(r[2]).action), ['switch_bales', 'edit_bale'], 'the plain edit was raised');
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
  assert.equal(ajOf(TRID).pendingDispatch, undefined, 'the freeze is asked first: nothing was parked');
});

test('6d. bales with no id of their own: a refused dispatch writes nothing to their rows, and the switch is still approved', async () => {
  // Legacy rows hold no bale_uid; a dispatch gives its picked rows a real id
  // BEFORE it moves them. A dispatch the freeze refuses must not do that to
  // a frozen bale, or the waiting switch would find it "not as it was sent".
  world(STOCK().map((r) => { const x = [...r]; x[17] = ''; return x; }));
  const idCells = () => fake._store.get('Inventory').slice(1).map((r) => String(r[17] || ''));
  await raiseSwitch();
  addTransfer();
  assert.deepEqual(await transferService.dispatch(TRID, '777', [['759']]), { ok: false, message: FROZEN_MOVE });
  assert.deepEqual(await transferService.submitForAdminReview(TRID, '4242', [['759']]), { ok: false, message: FROZEN_MOVE });
  assert.ok(idCells().every((c) => c === ''), 'no id was written to any row');
  const res = await inventoryService.executeApprovedAction(RID, '888');
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(colA().slice(0, 11), ['756', '756', '756', '756', '756', '759', '759', '759', '759', '759', '759']);
});

test('6d. bales with no id of their own that are given one while the switch waits (the back-fill script) are still the same rows', async () => {
  world(STOCK().map((r) => { const x = [...r]; x[17] = ''; return x; }));
  await raiseSwitch();
  fake._store.get('Inventory').slice(1).forEach((r, i) => { r[17] = `BAL-BACKFILL-${i}`; });
  inventoryRepository.invalidateCache();
  const res = await inventoryService.executeApprovedAction(RID, '888');
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(colA().slice(0, 11), ['756', '756', '756', '756', '756', '759', '759', '759', '759', '759', '759']);
  // a row that really changed is still caught
  world(STOCK().map((r) => { const x = [...r]; x[17] = ''; return x; }));
  await raiseSwitch();
  fake._store.get('Inventory')[2][6] = '28';
  inventoryRepository.invalidateCache();
  const no = await inventoryService.executeApprovedAction(RID, '888');
  assert.deepEqual([no.ok, no.message], [false, 'Nothing was changed: bale 759 is not as it was when this was sent (than 2 on row 3 changed). Reject this request. A new switch shows the bales as they are now.']);
});

test('6d. the dispatcher\'s picker marks a bale a waiting switch holds, says why, and does not tick it', async () => {
  world();
  await raiseSwitch();
  addTransfer(TR({ lines: [{ design: '9059', shade: '7', qty: 1 }, { design: '9059', shade: '9', qty: 1 }] }));
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  let card = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const chips = () => card.args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text);
  assert.deepEqual(chips(), ['🔒 759']);
  assert.match(card.args.text, /\n🔒 759: in a bale switch that waits for an admin \(R-4F72\)\. It cannot be loaded until the switch is decided\.$/m);
  const before = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'the held bale is not ticked');
  assert.equal(bot.calls.filter((c, i) => i >= before && (c.method === 'sendMessage' || c.method === 'editMessageText')).length, 0, 'the card already says why');
  // the next line holds a free bale: no mark, no note, and it ticks
  await controller.handleCallbackQuery(bot, cb('trf:bl:nx', '777'));
  card = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  assert.deepEqual(chips(), ['760']);
  assert.doesNotMatch(card.args.text, /🔒/);
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[1].sel, ['760']);
  sessionStore.clear('777');
});

test('6d. a held bale tapped after the switch was decided: the picker is read again and the tap ticks nothing; while it still waits, or when the queue cannot be read, nothing changes', async () => {
  const open = async () => {
    world();
    await raiseSwitch();
    addTransfer();
    const bot = createFakeBot();
    sessionStore.clear('777');
    await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
    return bot;
  };
  const card = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const chips = (bot) => card(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text);

  // The switch is rejected while the picker is open: the next tap reads the holds
  // again, and (EDB-4 review) the picker with them. The tap itself ticks nothing.
  let bot = await open();
  assert.deepEqual(chips(bot), ['🔒 759']);
  rowById(RID)[4] = 'rejected';
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'free again, and nothing ticked by this tap');
  assert.deepEqual(chips(bot), ['759']);
  assert.doesNotMatch(card(bot).args.text, /🔒/, 'the hold note is gone');
  assert.ok(card(bot).args.text.includes('🔓 R-4F72 was decided: the bales here were read again. Check what is ticked.'), card(bot).args.text);
  // The chips of the picker that was read again carry its revision. A late second tap of the
  // chip he pressed before (the old callback) is answered and ticks nothing: by its position
  // it would mean whatever bale stands there NOW.
  const fresh = card(bot).args.opts.reply_markup.inline_keyboard.flat().find((b) => b.text === '759');
  assert.equal(fresh.callback_data, 'trf:bl:t:0:r1');
  const answered = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'the old chip ticks nothing');
  assert.deepEqual(bot.calls.slice(answered).filter((c) => c.method === 'answerCallbackQuery').map((c) => c.args.opts && c.args.opts.text),
    ['The bales were read again — use the card on screen.']);
  // His next tap, on the chip that is on screen, is an ordinary one, and the one-time line is not repeated.
  await controller.handleCallbackQuery(bot, cb(fresh.callback_data, '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['759']);
  assert.deepEqual(chips(bot), ['✅ 759']);
  assert.doesNotMatch(card(bot).args.text, /was decided/);

  // The switch is APPROVED while the picker is open: 759 now reads shade 4 and 756
  // reads shade 7, so the chip he still sees is not a bale of this line any more.
  bot = await open();
  assert.deepEqual(chips(bot), ['🔒 759']);
  const approved = await inventoryService.executeApprovedAction(RID, '888');
  assert.equal(rowById(RID)[4], 'approved', JSON.stringify(approved));
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(chips(bot), ['756'], 'the line lists the bale that is shade 7 NOW');
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'the stale chip ticked nothing');
  assert.deepEqual(sessionStore.get('777').pl[0].cands, ['756']);
  assert.ok(card(bot).args.text.includes('🔓 R-4F72 was decided'), card(bot).args.text);

  // still waiting: the tap changes nothing
  bot = await open();
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, []);
  assert.deepEqual(chips(bot), ['🔒 759']);

  // the waiting requests cannot be read at the tap: a failed read lifts nothing
  bot = await open();
  rowById(RID)[4] = 'rejected';
  const real = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => { throw new Error('quota'); };
  try { await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777')); } finally { approvalQueueRepository.getAllPending = real; }
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'not ticked on a read that failed');
  assert.equal(baleSwitch.heldRef(sessionStore.get('777').held, '759'), 'R-4F72', 'the hold as last read is kept');
  sessionStore.clear('777');
});

test('6d. a tap on a held bale that is overtaken by another tap during the re-read changes nothing (no cancelled picker comes back, no line is turned back)', async () => {
  const card = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const chips = (bot) => card(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text);
  const real = approvalQueueRepository.getAllPending;
  /** Hold the FIRST read of the waiting requests until `release()`; later reads go straight through. */
  const gateFirstRead = () => {
    let release;
    let reached;
    const wait = new Promise((r) => { release = r; });
    const atRead = new Promise((r) => { reached = r; });
    let first = true;
    approvalQueueRepository.getAllPending = async (...a) => {
      if (first) { first = false; reached(); await wait; }
      return real(...a);
    };
    return { release, atRead };
  };
  const open = async () => {
    world();
    await raiseSwitch();
    addTransfer(TR({ lines: [{ design: '9059', shade: '7', qty: 1 }, { design: '9059', shade: '9', qty: 1 }] }));
    const bot = createFakeBot();
    sessionStore.clear('777');
    await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
    assert.deepEqual(chips(bot), ['🔒 759']);
    rowById(RID)[4] = 'rejected'; // the re-read would find 759 free again
    return bot;
  };
  try {
    // the picker is left while the read is on its way: it stays left
    let bot = await open();
    let gate = gateFirstRead();
    let tap = controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
    await gate.atRead;
    sessionStore.clear('777');
    const drawn = bot.calls.length;
    gate.release();
    await tap;
    assert.equal(sessionStore.get('777'), null, 'the session that was cleared is not written back');
    assert.equal(bot.calls.filter((c, i) => i >= drawn && (c.method === 'sendMessage' || c.method === 'editMessageText')).length, 0, 'no picker is drawn again');

    // the next line is opened while the read is on its way: the old line is not ticked, the picker stays on the new line
    approvalQueueRepository.getAllPending = real;
    bot = await open();
    gate = gateFirstRead();
    tap = controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
    await gate.atRead;
    await controller.handleCallbackQuery(bot, cb('trf:bl:nx', '777'));
    assert.deepEqual(chips(bot), ['760']);
    gate.release();
    await tap;
    const after = sessionStore.get('777');
    assert.deepEqual([after.idx, after.pl[0].sel, after.pl[1].sel], [1, [], []]);
    assert.deepEqual(chips(bot), ['760'], 'the card is still the second line');
    // the picker is as live as before: the free bale ticks
    await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
    assert.deepEqual(sessionStore.get('777').pl[1].sel, ['760']);
  } finally {
    approvalQueueRepository.getAllPending = real;
    sessionStore.clear('777');
  }
});

test('6d. the picker is being read again after a hold ended, and another tap comes first (during the read of the transfer, or of the stock): nothing comes back', async () => {
  const card = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const chips = (bot) => card(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text);
  /** Hold the NEXT call of `obj[name]` until `release()`; later calls go straight through. */
  const gateNext = (obj, name) => {
    const real = obj[name];
    let release;
    let reached;
    const wait = new Promise((r) => { release = r; });
    const atRead = new Promise((r) => { reached = r; });
    let first = true;
    obj[name] = async (...a) => {
      if (first) { first = false; reached(); await wait; }
      return real.apply(obj, a);
    };
    return { release, atRead, undo: () => { obj[name] = real; } };
  };
  const open = async () => {
    world();
    await raiseSwitch();
    addTransfer(TR({ lines: [{ design: '9059', shade: '7', qty: 1 }, { design: '9059', shade: '9', qty: 1 }] }));
    const bot = createFakeBot();
    sessionStore.clear('777');
    await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
    assert.deepEqual(chips(bot), ['🔒 759']);
    rowById(RID)[4] = 'rejected'; // the hold has ended: the tap will read the picker again
    return bot;
  };
  for (const [obj, name] of [[approvalQueueRepository, 'getByRequestId'], [inventoryRepository, 'getAll']]) {
    // The picker is left while that read is on its way: it stays left.
    let bot = await open();
    let gate = gateNext(obj, name);
    try {
      const tap = controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
      await gate.atRead;
      sessionStore.clear('777');
      const drawn = bot.calls.length;
      gate.release();
      await tap;
      assert.equal(sessionStore.get('777'), null, `${name}: the session that was cleared is not written back`);
      assert.equal(bot.calls.filter((c, i) => i >= drawn && (c.method === 'sendMessage' || c.method === 'editMessageText')).length, 0, `${name}: no picker is drawn again`);
    } finally { gate.undo(); }

    // The next line is opened while that read is on its way: the picker stays on it, with its own ticks.
    bot = await open();
    gate = gateNext(obj, name);
    try {
      const tap = controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
      await gate.atRead;
      await controller.handleCallbackQuery(bot, cb('trf:bl:nx', '777'));
      assert.deepEqual(chips(bot), ['760']);
      await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
      assert.deepEqual(chips(bot), ['✅ 760']);
      const drawn = bot.calls.length;
      gate.release();
      await tap;
      const after = sessionStore.get('777');
      assert.deepEqual([after.idx, after.pl[0].sel, after.pl[1].sel], [1, [], ['760']], `${name}: the newer taps stand`);
      assert.equal(bot.calls.filter((c, i) => i >= drawn && (c.method === 'sendMessage' || c.method === 'editMessageText')).length, 0, `${name}: the older tap draws nothing over them`);
    } finally { gate.undo(); }
  }
  sessionStore.clear('777');
});

test('6d. the hold ended but the transfer is no longer waiting for its load: the tap reads no picker again and writes nothing', async () => {
  const card = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const chips = (bot) => card(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text);
  for (const close of [(r) => { r[4] = 'rejected'; }, (r) => { const aj = JSON.parse(r[2]); aj.stage = 'in_transit'; r[2] = JSON.stringify(aj); }]) {
    world();
    await raiseSwitch();
    addTransfer();
    const bot = createFakeBot();
    sessionStore.clear('777');
    await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
    assert.deepEqual(chips(bot), ['🔒 759']);
    rowById(RID)[4] = 'rejected';
    close(rowById(TRID));
    const before = sessionStore.get('777');
    const drawn = bot.calls.length;
    await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
    assert.equal(bot.calls.slice(drawn).filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').length, 0, 'nothing is drawn');
    assert.equal(sessionStore.get('777'), before, 'the session is the one that was there');
    assert.deepEqual(before.pl[0].sel, []);
    sessionStore.clear('777');
  }
});

test('6d. a picker read again keeps the ticks that still stand: another line\'s tick, the day the goods left, the line on screen', async () => {
  const card = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const chips = (bot) => card(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text);
  world();
  await raiseSwitch();
  addTransfer(TR({ lines: [{ design: '9059', shade: '9', qty: 1 }, { design: '9059', shade: '7', qty: 1 }] }));
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  // Line 1 (shade 9): 760 is free and is ticked. Line 2 (shade 7): 759 is held.
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['760']);
  await controller.handleCallbackQuery(bot, cb('trf:bl:nx', '777'));
  assert.deepEqual(chips(bot), ['🔒 759']);
  const s0 = sessionStore.get('777');
  s0.leftOn = '2026-12-10';
  sessionStore.set('777', s0);
  rowById(RID)[4] = 'rejected';
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  const after = sessionStore.get('777');
  assert.equal(after.idx, 1, 'still on the line he was on');
  assert.deepEqual([after.pl[0].sel, after.pl[1].sel], [['760'], []], 'the tick on the other line stands; the tap ticked nothing');
  assert.equal(after.leftOn, '2026-12-10', 'the day the goods left is kept');
  assert.deepEqual(chips(bot), ['759']);
  // A tick whose bale is no longer offered is dropped: 760 is sold out meanwhile, 759 held again by a new switch.
  const s1 = sessionStore.get('777');
  s1.held = { '759': 'R-4F72' };
  sessionStore.set('777', s1);
  fake._store.get('Inventory').forEach((r) => { if (r[0] === '760') r[7] = 'sold'; });
  inventoryRepository.invalidateCache();
  const onScreen = card(bot).args.opts.reply_markup.inline_keyboard.flat().find((b) => b.text === '759');
  assert.equal(onScreen.callback_data, 'trf:bl:t:0:r1', 'the chip on screen names the picker\'s revision');
  await controller.handleCallbackQuery(bot, cb(onScreen.callback_data, '777'));
  const again = sessionStore.get('777');
  assert.deepEqual([again.pl[0].cands, again.pl[0].sel], [[], []], 'the tick of a bale that is gone is dropped');
  assert.equal(again._rev, 2, 'read again a second time: another revision');
  sessionStore.clear('777');
});

/* EDB-4 (second review) — the picker read again: any hold that ended, the revision, a draw that fails, the form. */

/** Two waiting requests in one store: the switch of 759 and 756 (RID), and a second one that names 761 and 762. */
const RID2 = '9b1caaaa-0000-4000-8000-000000000009';
const TWO_HOLDS = () => [
  ...bale('759', [30, 30, 30, 30, 30], { shade: '7' }),
  ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' }),
  ...bale('761', [30, 30], { shade: '7' }),
  ...bale('762', [30, 30, 30], { shade: '4' }),
  ...bale('760', [30, 30], { shade: '9' }),
];
const addSecondHold = (a = '761', b = '762') => fake._store.get('ApprovalQueue').push([RID2, '888',
  JSON.stringify({ action: 'switch_bales', warehouse: KANO, arrivalBatch: 'Dec26', a: { packageNo: a, rows: [] }, b: { packageNo: b, rows: [] }, packageNos: [a, b], requestedBy: '888' }),
  'x', 'pending', new Date(Date.now() - 1800e3).toISOString(), '', '']);
const pickerCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const pickerChips = (bot) => pickerCard(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data));
const chipOf = (bot, text) => pickerChips(bot).find((b) => b.text === text);

test('6d. a tap on a bale that is STILL held, after another hold of the picker ended: the picker is read again all the same', async () => {
  world(TWO_HOLDS());
  await raiseSwitch();
  addSecondHold();
  addTransfer();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  assert.deepEqual(pickerChips(bot).map((b) => b.text), ['🔒 759', '🔒 761']);
  // The switch of 759 and 756 is APPROVED: 759 now reads shade 4, 756 shade 7. He taps 761, which is still held.
  const approved = await inventoryService.executeApprovedAction(RID, '888');
  assert.equal(rowById(RID)[4], 'approved', JSON.stringify(approved));
  await controller.handleCallbackQuery(bot, cb(chipOf(bot, '🔒 761').callback_data, '777'));
  const after = sessionStore.get('777');
  assert.deepEqual(after.pl[0].cands, ['756', '761'], 'the line lists what is shade 7 NOW');
  assert.deepEqual(after.pl[0].sel, [], 'nothing ticked by the tap');
  assert.deepEqual(pickerChips(bot).map((b) => [b.text, b.callback_data]), [['756', 'trf:bl:t:0:r1'], ['🔒 761', 'trf:bl:t:1:r1']]);
  assert.ok(pickerCard(bot).args.text.includes('🔓 R-4F72 was decided: the bales here were read again. Check what is ticked.'), pickerCard(bot).args.text);
  assert.equal(baleSwitch.heldRef(after.held, '761'), 'R-9B1C', 'the hold that still waits is kept');
  // The chip he saw before at position 0 was 759: a late tap of it is answered and ticks nothing (it would mean 756 now).
  const n = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, []);
  assert.deepEqual(bot.calls.slice(n).map((c) => [c.method, c.args.opts && c.args.opts.text]), [['answerCallbackQuery', 'The bales were read again — use the card on screen.']]);
  // Both holds decided at once are named together.
  world(TWO_HOLDS());
  await raiseSwitch();
  addSecondHold();
  addTransfer();
  const bot2 = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot2, cb(`trf:acc:${TRID}`, '777'));
  rowById(RID)[4] = 'rejected';
  rowById(RID2)[4] = 'rejected';
  await controller.handleCallbackQuery(bot2, cb(chipOf(bot2, '🔒 759').callback_data, '777'));
  assert.ok(pickerCard(bot2).args.text.includes('🔓 R-4F72, R-9B1C were decided: the bales here were read again. Check what is ticked.'), pickerCard(bot2).args.text);
  sessionStore.clear('777');
});

test('6d. a picker read again keeps no tick on a bale that is held NOW', async () => {
  world(TWO_HOLDS());
  await raiseSwitch();
  addTransfer(TR({ lines: [{ design: '9059', shade: '7', qty: 2 }] }));
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  // 761 is free and ticked; 759 is held. Then a second request names 761, and the first is rejected.
  await controller.handleCallbackQuery(bot, cb(chipOf(bot, '761').callback_data, '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['761']);
  addSecondHold();
  rowById(RID)[4] = 'rejected';
  await controller.handleCallbackQuery(bot, cb(chipOf(bot, '🔒 759').callback_data, '777'));
  const after = sessionStore.get('777');
  assert.deepEqual(after.pl[0].sel, [], 'the tick of a bale that is held now is dropped');
  assert.deepEqual(pickerChips(bot).map((b) => b.text), ['759', '🔒 761']);
  sessionStore.clear('777');
});

test('6d. the new card of a picker read again cannot be drawn: his next tap is answered and draws it, with its one-time line', async () => {
  world();
  await raiseSwitch();
  addTransfer();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  rowById(RID)[4] = 'rejected';
  // Telegram refuses both the edit and the fresh message of the new card.
  const realEdit = bot.editMessageText;
  const realSend = bot.sendMessage;
  bot.editMessageText = async () => { throw new Error('ETELEGRAM: 500'); };
  bot.sendMessage = async () => { throw new Error('ETELEGRAM: 500'); };
  try { await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777')); } finally { bot.editMessageText = realEdit; bot.sendMessage = realSend; }
  // The picker that was read again is the session (nothing is put back over it); its card is still owed.
  const now = sessionStore.get('777');
  assert.equal(now._rev, 1);
  assert.equal(baleSwitch.heldRef(now.held, '759'), '', 'the hold is over');
  assert.deepEqual(now.pl[0].sel, []);
  assert.ok(now._note && now._note.includes('R-4F72 was decided'), 'the one-time line is kept until its card is drawn');
  // He still sees the old card. Its chip is of the earlier lists: answered, nothing ticked, and the card is drawn now.
  const n = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(bot.calls.slice(n).filter((c) => c.method === 'answerCallbackQuery').map((c) => c.args.opts && c.args.opts.text),
    ['The bales were read again — use the card on screen.']);
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'the old chip ticked nothing');
  assert.deepEqual(pickerChips(bot).map((b) => [b.text, b.callback_data]), [['759', 'trf:bl:t:0:r1']]);
  assert.ok(pickerCard(bot).args.text.includes('🔓 R-4F72 was decided'), 'the one-time line is not lost');
  assert.equal(sessionStore.get('777')._note, undefined, 'shown once');
  // Once the card is on screen a late old tap draws nothing more.
  const m = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  assert.deepEqual(bot.calls.slice(m).map((c) => c.method), ['answerCallbackQuery']);
  sessionStore.clear('777');
});

test('6d. a chip of the legacy picker ticks only on the screen it was drawn for: not from the review, not in another shape', async () => {
  world([
    ...bale('759', [30, 30, 30, 30, 30], { shade: '7' }),
    ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' }),
    ...bale('761', [30, 30], { shade: '7' }),
    ...bale('763', [30, 30], { shade: '7' }),
  ]);
  await raiseSwitch();
  addTransfer();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  rowById(RID)[4] = 'rejected';
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));           // the picker is read again (revision 1)
  await controller.handleCallbackQuery(bot, cb(chipOf(bot, '761').callback_data, '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['761']);
  await controller.handleCallbackQuery(bot, cb('trf:bl:nx', '777'));            // ✅ Review
  assert.equal(sessionStore.get('777').step, 'dispatch_confirm');
  const answers = (from) => bot.calls.slice(from).filter((c) => c.method === 'answerCallbackQuery').map((c) => c.args.opts && c.args.opts.text);
  // A late tap of a chip of the EARLIER lists, with the review on screen: nothing ticked, nothing swapped out.
  let n = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:2', '777'));
  assert.deepEqual(answers(n), ['The bales were read again — use the card on screen.']);
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['761']);
  assert.equal(sessionStore.get('777').step, 'dispatch_confirm');
  // A late tap of a chip of the CURRENT lists, with the review on screen: the same (the grid is no longer on screen).
  n = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:2:r1', '777'));
  assert.deepEqual(answers(n), ['That card is out of date — use the card on screen.']);
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['761']);
  assert.equal(bot.calls.slice(n).filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage').length, 0, 'the review stays on screen');

  // A search-result callback in the other picker's shape is never read as a position.
  world();
  addTransfer();
  const bot2 = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot2, cb(`trf:acc:${TRID}`, '777'));
  await controller.handleCallbackQuery(bot2, cb('trf:bl:sr', '777'));
  await controller.handleMessage(bot2, msg('75'));
  assert.equal(sessionStore.get('777').step, 'dispatch_search');
  n = bot2.calls.length;
  await controller.handleCallbackQuery(bot2, { ...cb('trf:bl:m:0s9r4:2', '777'), message: { chat: { id: '777' }, message_id: 99999 } });
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'nothing ticked');
  assert.deepEqual(bot2.calls.slice(n).filter((c) => c.method === 'answerCallbackQuery').map((c) => c.args.opts && c.args.opts.text), ['That card is out of date — use the card on screen.']);
  // The search's own chip still ticks.
  await controller.handleCallbackQuery(bot2, cb('trf:bl:m:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['759']);
  sessionStore.clear('777');
});

test('6d. a request decided elsewhere in the store does not have this picker read again', async () => {
  world(TWO_HOLDS());
  await raiseSwitch();
  // A second waiting request names two bales of ANOTHER shade (762) and one that is not in this store's lines at all.
  addSecondHold('762', '760');
  addTransfer();   // one line: design 9059 shade 7 → 759 (held by the switch) and 761
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  assert.deepEqual(pickerChips(bot).map((b) => b.text), ['🔒 759', '761']);
  // The OTHER request is decided; the switch that holds 759 still waits. A tap on 759 changes nothing.
  rowById(RID2)[4] = 'rejected';
  const n = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb(chipOf(bot, '🔒 759').callback_data, '777'));
  const after = sessionStore.get('777');
  assert.equal(after._rev, undefined, 'not read again');
  assert.equal(bot.calls.slice(n).filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage').length, 0, 'nothing drawn');
  assert.equal(baleSwitch.heldRef(after.held, '759'), 'R-4F72');
  sessionStore.clear('777');
});

test('6d. a picker read again keeps the form it was opened in, whatever the valve says by then', async () => {
  const looseThans = src('flows/transferFlow')._internals.looseThans;
  world();
  await raiseSwitch();
  // A row raised in bales and thans, opened while the valve is OFF: the legacy picker.
  addTransfer(TR({ unitMode: 'bt', lines: [{ design: '9059', shade: '7', qty: 1, thans: 0 }] }));
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  assert.equal(!!sessionStore.get('777').bt, false);
  rowById(RID)[4] = 'rejected';
  looseThans.force(true);
  try {
    await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', '777'));
  } finally { looseThans.force(false); }
  const after = sessionStore.get('777');
  assert.equal(!!after.bt, false, 'still the picker he opened');
  assert.deepEqual(pickerChips(bot).map((b) => b.callback_data), ['trf:bl:t:0:r1']);
  sessionStore.clear('777');
});

test('6d. the search results of a picker read again carry its revision, and older results are refused', async () => {
  world();
  await raiseSwitch();
  addTransfer();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:sr', '777'));
  await controller.handleMessage(bot, msg('75'));
  const result = () => pickerCard(bot).args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:m:/.test(b.callback_data));
  assert.deepEqual(result().map((b) => [b.text, b.callback_data]), [['🔒 759', 'trf:bl:m:0']]);
  // The switch is rejected; the held match is tapped: the picker is read again (the grid, revision 1).
  rowById(RID)[4] = 'rejected';
  await controller.handleCallbackQuery(bot, cb('trf:bl:m:0', '777'));
  assert.equal(sessionStore.get('777').step, 'dispatch_pick');
  assert.deepEqual(pickerChips(bot).map((b) => b.callback_data), ['trf:bl:t:0:r1']);
  // A new search names the revision; the old result does not answer.
  await controller.handleCallbackQuery(bot, cb('trf:bl:sr', '777'));
  await controller.handleMessage(bot, msg('75'));
  assert.deepEqual(result().map((b) => [b.text, b.callback_data]), [['⬜ 759', 'trf:bl:m:0:r1']]);
  const n = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:m:0', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'the older result ticks nothing');
  assert.deepEqual(bot.calls.slice(n).map((c) => [c.method, c.args.opts && c.args.opts.text]), [['answerCallbackQuery', 'The bales were read again — use the card on screen.']]);
  await controller.handleCallbackQuery(bot, cb('trf:bl:m:0:r1', '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['759']);
  sessionStore.clear('777');
});

test('6d. the picker\'s search marks a held bale too and does not tick it', async () => {
  world();
  await raiseSwitch();
  addTransfer();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:sr', '777'));
  await controller.handleMessage(bot, msg('75'));
  const results = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const matches = results.args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:m:/.test(b.callback_data));
  assert.deepEqual(matches.map((b) => b.text), ['🔒 759']);
  assert.match(results.args.text, /🔒 759: in a bale switch that waits for an admin \(R-4F72\)\. It cannot be loaded until the switch is decided\./);
  await controller.handleCallbackQuery(bot, cb(matches[0].callback_data, '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'not ticked from the search either');
  sessionStore.clear('777');
});

test('6d. with no switch waiting the picker reads as before (no mark, no note)', async () => {
  world();
  addTransfer();
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  const card = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  assert.deepEqual(card.args.opts.reply_markup.inline_keyboard.flat().filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text), ['759']);
  assert.doesNotMatch(card.args.text, /🔒/);
  assert.deepEqual(sessionStore.get('777').held, {});
  sessionStore.clear('777');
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
