'use strict';

/**
 * EDB-4 — while a sale correction (a sale entered on the wrong bale,
 * `move_bale_sales`) waits, both of its bales are held exactly as a waiting
 * bale switch holds its two (spec specs/EDB-4_SALE_ON_WRONG_BALE.md), through
 * the real doors on the fakes: a sale, a return, a plain Edit Bale and a
 * number correction approved on the executor, a switch and a second
 * correction raised against it, the dispatcher's two pickers and an admin's
 * direct dispatch. Then the same after the correction is rejected, and after
 * it is approved on the admins' own button.
 *
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 4242 an
 * employee. Made-up buyers. Offline.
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
/** One Inventory row (one than), as test/unit/services/baleSaleMove.test.js builds them. */
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1400', '', o.design || '9043-B', o.shade === undefined ? '9' : o.shade, String(than), String(yards),
  o.status || 'available', o.wh || KANO, '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', `BAL-20260201-${pkg}-${than}${o.wh ? `-${o.wh}` : ''}`,
  '2026-02-01', 'GRN-7', '', o.batch || 'Feb26', '',
];
const sold = (pkg, than, buyer, day) => inv(pkg, than, 30, { status: 'sold', soldTo: buyer, soldDate: day });
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', o.on || '2026-02-02', baleNo, '9043-B', '9', 'Feb26',
  o.thans || 1, 'available @ Kano office', o.to || 'available @ Kano office', kind, '', 'system', o.current ? 'YES' : '',
];

/**
 * The owner's pair: 6147 (W) thans 1 to 4 sold, than 5 on the shelf; 6148 (R)
 * five thans on the shelf. 6149 is an ordinary bale of the same design and
 * shade; 6201 another shade of the design (a partner for a switch).
 */
const STOCK = () => [
  sold('6147', 1, 'Buyer One', '2026-02-27'),
  sold('6147', 2, 'Buyer Two', '2026-08-06'),
  sold('6147', 3, 'Buyer Two', '2026-07-13'),
  sold('6147', 4, 'Buyer Two', '2026-08-18'),
  inv('6147', 5, 30),
  ...[1, 2, 3, 4, 5].map((k) => inv('6148', k, 30)),
  ...[1, 2, 3, 4, 5].map((k) => inv('6149', k, 30)),
  ...[1, 2, 3].map((k) => inv('6201', k, 30, { shade: '7' })),
];
const HISTORY = () => [
  move('6147', 'receive', { thans: 5 }),
  move('6148', 'receive', { thans: 5, current: true }),
  move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-07-13T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-08-06T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-08-18T10:00:00.000Z', to: 'sold @ Kano office', current: true }),
];

let fake;
let restore;
function world(inventory = STOCK()) {
  if (restore) restore();
  fake = createFakeSheets({
    Inventory: [INV_HEADER, ...inventory],
    BaleMovements: [MOVE_HEADER, ...HISTORY()],
    ApprovalQueue: [QUEUE_HEADER],
    AuditLog: [AUDIT_HEADER],
  });
  restore = installFakeSheets(fake);
  src('repositories/inventoryRepository').invalidateCache();
  src('services/adminNotice').bind(null);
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
const transferFlow = src('flows/transferFlow');
const approvalGate = src('services/approvalGate');
const baleSwitch = src('services/baleSwitch');
const baleSaleMove = src('services/baleSaleMove');
const baleIdentity = src('services/baleIdentity');

const NAMES = { 777: 'Krishna', 888: 'Musa', 999: 'Office', 4242: 'Abdul' };
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: NAMES[id] || `User${id}` });
usersRepository.getAll = async () => [];
settingsRepository.getAll = async () => ({});
src('services/usageTracker').track = () => {};
src('services/invoiceService').createForSale = async () => null;
src('services/accountingService').recordSale = async () => true;

const RID = '4f72aaaa-0000-4000-8000-000000000001';
const SWID = '9c11aaaa-0000-4000-8000-000000000002';
const TRID = 'TR-20261220-003';
const REF = 'R-4F72';
const RATES = { ratePerUnitByDesign: { '9043-B': 1450 }, paymentMode: 'Not yet paid', amountPaid: 0 };

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const invSnap = () => JSON.stringify(fake._store.get('Inventory'));
const invRows = () => fake._store.get('Inventory').slice(1);
const queue = () => fake._store.get('ApprovalQueue').slice(1);
const rowById = (id) => queue().find((r) => r[0] === id);
const statusOf = (id) => rowById(id)[4];
const rowOf = (pkg, than) => fake._store.get('Inventory').findIndex((x) => x[0] === pkg && x[5] === String(than)) + 1;
const textsTo = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.text);
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const buttons = (call) => ((call.args.opts && call.args.opts.reply_markup && call.args.opts.reply_markup.inline_keyboard) || []).flat();

const HELD = (n) => `Nothing was changed: bale ${n} is in a sale correction that is still waiting (${REF}). Decide the correction first, then approve this again.`;
const FROZEN_MOVE = (n) => `Nothing was moved: bale ${n} is in a sale correction that is still waiting (${REF}). It is free once an admin has approved or rejected the correction.`;
const NOTE_MOVE = (list) => `🔒 ${list}: in a sale correction that waits for an admin (${REF}). It cannot be loaded until the correction is decided.`;

const selfOf = (all, number) => {
  const row = all.find((r) => r.packageNo === number);
  return { packageNo: row.packageNo, warehouse: row.warehouse, baleKey: baleIdentity.baleKey(row) };
};

/** The waiting correction 6147 → 6148, raised by Krishna through the gate, as the door raises it. */
async function raiseCorrection() {
  const all = await inventoryRepository.getAll(true);
  const j = await baleSaleMove.judge({ all, pending: await approvalQueueRepository.getAllPending(), typed: '6148', self: selfOf(all, '6147'), askerId: '777' });
  assert.equal(j.ok, true, JSON.stringify(j));
  const aj = baleSaleMove.payloadFor({ a: j.a, b: j.b, photos: [{ bale: '6147', file_id: 'PH-6147', kind: 'photo' }], userId: '777' });
  const res = await approvalGate.raise({ userId: '777', actionJSON: aj, requestId: RID, riskReason: 'dual_admin_required', guard: false });
  assert.equal(res.ok && res.created, true, JSON.stringify(res));
  return aj;
}

/** A waiting switch of 6149 and 6201, raised by Musa straight through the gate. */
async function raiseSwitch() {
  const all = await inventoryRepository.getAll(true);
  const j = await baleSwitch.judge({ all, pending: await approvalQueueRepository.getAllPending(), typed: '6201', self: selfOf(all, '6149'), loadMoves: async () => [] });
  assert.equal(j.ok, true, JSON.stringify(j));
  const aj = baleSwitch.payloadFor({ a: j.a, b: j.b, photos: [], userId: '888' });
  const res = await approvalGate.raise({ userId: '888', actionJSON: aj, requestId: SWID, guard: false });
  assert.equal(res.ok && res.created, true, JSON.stringify(res));
}

/** Any other request, raised through the gate by the employee. */
async function raiseOther(id, aj, by = '4242') {
  const res = await approvalGate.raise({ userId: by, actionJSON: aj, requestId: id, guard: false, twin: false });
  assert.equal(res.ok && res.created, true, JSON.stringify(res));
}

const saleOf = (items, customer = 'Buyer Three', wh = KANO) => ({
  action: 'sale_bundle', customer, warehouse: wh, salesDate: '2026-12-20',
  items: items.map(([pkg, than]) => (than ? { type: 'than', packageNo: pkg, thanNo: than, warehouse: wh } : { type: 'package', packageNo: pkg, warehouse: wh })),
});
const RETURN = { action: 'return_bundle', items: [{ packageNo: '6147', thanNo: 1, warehouse: KANO, soldTo: 'Buyer One' }], wholeBales: [], stores: [KANO] };
const PLAIN_EDIT = { action: 'edit_bale', packageNo: '6148', warehouse: KANO, edits: { yards: { 1: 25 } } };
const NUMBER_EDIT = { action: 'edit_bale', packageNo: '6147', warehouse: KANO, edits: { number: '7000' } };

const TR = (extra = {}) => ({
  action: 'transfer_stock', from: KANO, to: 'Lagos', lines: [{ design: '9043-B', shade: '9', qty: 1 }],
  dispatcher: '777', receiver: '888', stage: 'requested', ...extra,
});
const addTransfer = (aj = TR()) => fake._store.get('ApprovalQueue').push([TRID, '4242', JSON.stringify(aj), 'transfer', 'pending', new Date().toISOString(), '', '']);
const onRoad = () => invRows().filter((r) => r[7] === 'in_transit').map((r) => `${r[0]}#${r[5]}`);

/** Open the dispatcher's picker as Krishna; returns the bot. */
async function openPicker() {
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${TRID}`, '777'));
  return bot;
}

/* ── while the correction waits ──────────────────────────────────────── */

test('a. a bundle sale of a than of 6148 is refused on approval, nothing is written, the sale still waits', async () => {
  world();
  await raiseCorrection();
  await raiseOther('ab120000-0000-4000-8000-000000000001', saleOf([['6148', 2]]));
  const before = invSnap();
  const res = await inventoryService.executeApprovedAction('ab120000-0000-4000-8000-000000000001', '888', RATES);
  assert.deepEqual([res.ok, res.message], [false, HELD('6148')]);
  assert.equal(invSnap(), before, 'nothing written');
  assert.equal(statusOf('ab120000-0000-4000-8000-000000000001'), 'pending');
  assert.equal(statusOf(RID), 'pending');
});

test('a. the same refusal on the admins\' own ✅ Approve button', async () => {
  world();
  await raiseCorrection();
  await raiseOther('ab120000-0000-4000-8000-000000000002', { ...saleOf([['6148', 2]]), enrichDraft: { ...RATES } });
  const before = invSnap();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('approve:ab120000-0000-4000-8000-000000000002', '888'));
  // the sale wizard asks what is not yet answered; walk to its end
  await controller.handleMessage(bot, msg('0', '888'));
  await controller.handleCallbackQuery(bot, cb('enr:q:ab120000-0000-4000-8000-000000000002:mult:none', '888'));
  const told = textsTo(bot, '888');
  assert.ok(told.some((t) => t.includes(HELD('6148'))), told.join('\n---\n'));
  assert.equal(invSnap(), before, 'nothing sold');
  assert.equal(statusOf('ab120000-0000-4000-8000-000000000002'), 'pending');
});

test('b. a return of a sold than of 6147, a plain edit of 6148 and a number correction of 6147: each approval refused, nothing written', async () => {
  world();
  await raiseCorrection();
  const cases = [
    ['cd340000-0000-4000-8000-000000000001', RETURN, '6147'],
    ['cd340000-0000-4000-8000-000000000002', PLAIN_EDIT, '6148'],
    ['cd340000-0000-4000-8000-000000000003', NUMBER_EDIT, '6147'],
    ['cd340000-0000-4000-8000-000000000004', { action: 'revert_sale_bundle', customer: 'Buyer One', items: [{ packageNo: '6147', thanNo: 1, warehouse: KANO }] }, '6147'],
  ];
  for (const [id, aj] of cases) await raiseOther(id, aj, aj.action === 'edit_bale' ? '999' : '4242');
  for (const [id, , n] of cases) {
    const before = invSnap();
    const res = await inventoryService.executeApprovedAction(id, '888');
    assert.deepEqual([res.ok, res.message], [false, HELD(n)], id);
    assert.equal(invSnap(), before, `${id}: nothing written`);
    assert.equal(statusOf(id), 'pending');
  }
});

test('b. the Edit Bale door itself refuses to send a plain edit of 6148 while the correction waits', async () => {
  world();
  await raiseCorrection();
  const bot = createFakeBot();
  sessionStore.clear('999');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '999'));
  await controller.handleMessage(bot, msg('6148', '999'));
  const r1 = rowOf('6148', 1);
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r1}`, '999'));
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r1}:25`, '999'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '999'));
  await controller.handleFileMessage(bot, { from: { id: '999' }, chat: { id: '999' }, photo: [{ file_id: 'LBL-6148' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '999'));
  assert.match(lastCard(bot).args.text, new RegExp(`⚠️ Request ${REF} \\(sale correction\\) is waiting and names bale 6148\\. Decide it first\\.$`));
  assert.equal(queue().length, 1, 'nothing raised');
  sessionStore.clear('999');
});

test('c. a switch of 6148 cannot be raised, and a second correction of the same pair cannot be raised', async () => {
  world();
  const aj = await raiseCorrection();
  const all = await inventoryRepository.getAll(true);
  const pending = await approvalQueueRepository.getAllPending();
  const sw = await baleSwitch.judge({ all, pending, typed: '6201', self: selfOf(all, '6148'), loadMoves: async () => [] });
  assert.equal(sw.ok, false);
  assert.match(sw.line, new RegExp(`request ${REF} \\(sale correction\\) is waiting and names bale 6148`));
  const again = await baleSaleMove.judge({ all, pending, typed: '6148', self: selfOf(all, '6147'), askerId: '888' });
  assert.equal(again.ok, false);
  assert.match(again.line, new RegExp(`${REF}`));
  // the registry's twin rule: the same pair raised at the same instant is refused, whoever asks
  const twin = await approvalGate.raise({ userId: '888', actionJSON: { ...aj, requestedBy: '888' }, guard: false });
  assert.equal(twin.ok, false);
  assert.equal(twin.refused, 'twin');
  assert.equal(twin.twin.requestId, RID);
  assert.equal(queue().length, 1, 'nothing raised');
});

test('d. the legacy picker marks 6147 and 6148 🔒, says why in the correction\'s words, and does not tick them', async () => {
  world();
  await raiseCorrection();
  addTransfer();
  const bot = await openPicker();
  const chips = () => buttons(lastCard(bot)).filter((b) => /^trf:bl:t:/.test(b.callback_data));
  assert.deepEqual(chips().map((b) => b.text).sort(), ['6149', '🔒 6147', '🔒 6148']);
  const text = lastCard(bot).args.text;
  assert.ok(text.endsWith(`\n${NOTE_MOVE('6147, 6148')}`) || text.includes(`\n${NOTE_MOVE('6147, 6148')}\n`), text);
  assert.match(text, /🔒 6147, 6148: in a sale correction that waits for an admin \(R-4F72\)\. It cannot be loaded until the correction is decided\./);
  assert.doesNotMatch(text, /bale switch/);
  const held = chips().find((b) => b.text === '🔒 6148');
  await controller.handleCallbackQuery(bot, cb(held.callback_data, '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, [], 'the held bale is not ticked');
  const free = chips().find((b) => b.text === '6149');
  await controller.handleCallbackQuery(bot, cb(free.callback_data, '777'));
  assert.deepEqual(sessionStore.get('777').pl[0].sel, ['6149'], 'a free bale ticks');
  sessionStore.clear('777');
});

test('d. the TRF-26 picker: complete bale 6148 is 🔒, the loose than of 6147 is held, the correction\'s words', async () => {
  world();
  await raiseCorrection();
  addTransfer(TR({ unitMode: 'bt', lines: [{ design: '9043-B', shade: '9', qty: 1, thans: 1 }] }));
  transferFlow._internals.looseThans.force(true);
  try {
    const bot = await openPicker();
    const card = lastCard(bot);
    const labels = buttons(card).map((b) => b.text);
    assert.ok(labels.includes('🔒 📦 6148'), labels.join(' | '));
    assert.ok(labels.includes('⬜ 📦 6149'), labels.join(' | '));
    assert.ok(labels.includes('🔒 🧵 1 loose than held'), labels.join(' | '));
    assert.ok(labels.some((t) => /^🔒 🧵 6147 · /.test(t)), labels.join(' | '));
    assert.match(card.args.text, /🔒 6148, 6147: in a sale correction that waits for an admin \(R-4F72\)\. It cannot be loaded until the correction is decided\./);
    assert.doesNotMatch(card.args.text, /bale switch/);
    // tapping the held complete bale and the held loose thans ticks nothing
    const tap = async (re) => {
      const b = buttons(lastCard(bot)).find((x) => re.test(x.text));
      await controller.handleCallbackQuery(bot, cb(b.callback_data, '777'));
    };
    await tap(/^🔒 📦 6148$/);
    await tap(/^🔒 🧵 1 loose than held$/);
    const line = sessionStore.get('777').pl[0];
    assert.deepEqual([line.selB, line.selT], [[], []]);
    await tap(/^⬜ 📦 6149$/);
    assert.equal(sessionStore.get('777').pl[0].selB.length, 1, 'a free complete bale ticks');
  } finally {
    transferFlow._internals.looseThans.force(false);
    sessionStore.clear('777');
  }
});

test('d. an admin\'s direct dispatch and a dispatcher\'s package naming 6148 are refused; nothing moves', async () => {
  world();
  await raiseCorrection();
  addTransfer();
  const before = invSnap();
  assert.deepEqual(await transferService.dispatch(TRID, '777', [['6148']]), { ok: false, message: FROZEN_MOVE('6148') });
  assert.deepEqual(await transferService.submitForAdminReview(TRID, '4242', [['6148']]), { ok: false, message: FROZEN_MOVE('6148') });
  assert.deepEqual(onRoad(), []);
  assert.equal(invSnap(), before);
  const aj = JSON.parse(rowById(TRID)[2]);
  assert.equal(aj.stage, 'requested');
  assert.equal(aj.pendingDispatch, undefined, 'nothing parked');
});

test('e. a waiting switch on other bales beside the correction: the picker says both kinds hold bales', async () => {
  world();
  await raiseCorrection();
  await raiseSwitch();
  addTransfer();
  const bot = await openPicker();
  const card = lastCard(bot);
  assert.deepEqual(buttons(card).filter((b) => /^trf:bl:t:/.test(b.callback_data)).map((b) => b.text).sort(), ['🔒 6147', '🔒 6148', '🔒 6149']);
  assert.match(card.args.text, /🔒 6147, 6148, 6149: held by requests that wait for an admin \(R-4F72, R-9C11\)\. They cannot be loaded until those are decided\./);
  // and the switch alone keeps its own words, byte for byte
  rowById(RID)[4] = 'rejected';
  const alone = await openPicker();
  assert.match(lastCard(alone).args.text, /\n🔒 6149: in a bale switch that waits for an admin \(R-9C11\)\. It cannot be loaded until the switch is decided\.$/m);
  sessionStore.clear('777');
});

test('f. a request of another store that names 6148 is not held', async () => {
  world();
  await raiseCorrection();
  // a bale 6148 of another design in Lagos, added after the correction was raised
  fake._store.get('Inventory').push(inv('6148', 1, 25, { wh: 'Lagos', design: '9100', shade: '2', batch: 'Jul26' }), inv('6148', 2, 25, { wh: 'Lagos', design: '9100', shade: '2', batch: 'Jul26' }));
  inventoryRepository.invalidateCache();
  const id = 'ef560000-0000-4000-8000-000000000001';
  await raiseOther(id, saleOf([['6148']], 'Buyer Three', 'Lagos'));
  const pending = await approvalQueueRepository.getAllPending();
  assert.equal(baleSwitch.freezeProblem({ pending, requestId: id, aj: pending.find((p) => p.requestId === id).actionJSON }), null);
  assert.deepEqual(await baleSwitch.frozenNumbers('Lagos'), {});
  assert.equal(await baleSwitch.frozenProblem(['6148'], 'Lagos'), null);
  const res = await inventoryService.executeApprovedAction(id, '888', { ...RATES, ratePerUnitByDesign: { 9100: 1450 } });
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(invRows().filter((r) => r[8] === 'Lagos').map((r) => r[7]), ['sold', 'sold']);
  assert.deepEqual(invRows().filter((r) => r[0] === '6148' && r[8] === KANO).map((r) => r[7]), Array(5).fill('available'), 'Kano\'s 6148 untouched');
});

/* ── after the correction is rejected ────────────────────────────────── */

test('after a rejection: the sale, the Edit Bale and the dispatch go through, and no 🔒 is left', async () => {
  world();
  await raiseCorrection();
  const SALE = 'ab120000-0000-4000-8000-000000000009';
  await raiseOther(SALE, saleOf([['6148', 2]]));
  addTransfer();
  const rej = createFakeBot();
  await controller.handleCallbackQuery(rej, cb(`reject:${RID}`, '888'));
  assert.equal(statusOf(RID), 'rejected');

  const res = await inventoryService.executeApprovedAction(SALE, '888', RATES);
  assert.equal(res.ok, true, res.message);
  assert.equal(invRows()[rowOf('6148', 2) - 2][7], 'sold');

  // the Edit Bale door raises a plain edit of 6148, and it is approved
  const bot = createFakeBot();
  sessionStore.clear('999');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '999'));
  await controller.handleMessage(bot, msg('6148', '999'));
  const r1 = rowOf('6148', 1);
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r1}`, '999'));
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r1}:25`, '999'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '999'));
  await controller.handleFileMessage(bot, { from: { id: '999' }, chat: { id: '999' }, photo: [{ file_id: 'LBL-6148' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '999'));
  const edit = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON.action === 'edit_bale');
  assert.ok(edit, 'the plain edit was raised');
  const ed = await inventoryService.executeApprovedAction(edit.requestId, '888');
  assert.equal(ed.ok, true, ed.message);
  assert.equal(String(invRows()[r1 - 2][6]), '25');
  sessionStore.clear('999');

  const picker = await openPicker();
  const card = lastCard(picker);
  assert.doesNotMatch(card.args.text, /🔒/);
  assert.ok(!buttons(card).some((b) => /🔒/.test(b.text)));
  sessionStore.clear('777');
  const dis = await transferService.dispatch(TRID, '777', [['6148']]);
  assert.equal(dis.ok, true, dis.message);
  assert.deepEqual(onRoad(), ['6148#1', '6148#3', '6148#4', '6148#5']);
});

/* ── after the correction is approved ────────────────────────────────── */

test('after approval on the admins\' button: no 🔒; than 5 of 6148 sells that one row; the whole of 6147 sells five rows none of which was sold before', async () => {
  world();
  await raiseCorrection();
  const ap = createFakeBot();
  await controller.handleCallbackQuery(ap, cb(`approve:${RID}`, '888'));
  assert.equal(statusOf(RID), 'approved', textsTo(ap, '888').join('\n---\n'));
  // W/k and R/k exchanged column A for the four sold thans
  assert.deepEqual(invRows().slice(0, 10).map((r) => String(r[0])), ['6148', '6148', '6148', '6148', '6147', '6147', '6147', '6147', '6147', '6148']);

  addTransfer();
  const picker = await openPicker();
  assert.doesNotMatch(lastCard(picker).args.text, /🔒/);
  assert.ok(!buttons(lastCard(picker)).some((b) => /🔒/.test(b.text)));
  sessionStore.clear('777');

  const wasSold = invRows().map((r) => r[7] === 'sold');
  const S5 = 'ab120000-0000-4000-8000-00000000000a';
  await raiseOther(S5, saleOf([['6148', 5]], 'Buyer Four'));
  const r5 = await inventoryService.executeApprovedAction(S5, '888', RATES);
  assert.equal(r5.ok, true, r5.message);
  const nowSold = invRows().map((r, i) => (r[7] === 'sold' && !wasSold[i] ? `${r[0]}#${r[5]}@${r[17]}` : null)).filter(Boolean);
  assert.deepEqual(nowSold, ['6148#5@BAL-20260201-6148-5'], 'exactly that row');

  const before = invRows().map((r) => r[7] === 'sold');
  const SW = 'ab120000-0000-4000-8000-00000000000b';
  await raiseOther(SW, saleOf([['6147']], 'Buyer Four'));
  const rw = await inventoryService.executeApprovedAction(SW, '888', RATES);
  assert.equal(rw.ok, true, rw.message);
  const newly = invRows().map((r, i) => (r[7] === 'sold' && !before[i] ? `${r[0]}#${r[5]}@${r[17]}` : null)).filter(Boolean);
  assert.deepEqual(newly.sort(), ['6147#1@BAL-20260201-6148-1', '6147#2@BAL-20260201-6148-2', '6147#3@BAL-20260201-6148-3', '6147#4@BAL-20260201-6148-4', '6147#5@BAL-20260201-6147-5']);
  // the four sales that were entered on 6147 keep their buyers, now under 6148
  assert.deepEqual(invRows().filter((r) => r[11] === 'Buyer One' || r[11] === 'Buyer Two').map((r) => `${r[0]}#${r[5]}:${r[11]}`),
    ['6148#1:Buyer One', '6148#2:Buyer Two', '6148#3:Buyer Two', '6148#4:Buyer Two']);
});

/* ── the admin's direct un-sell asks the freeze too ──────────────────── */

test('an admin\'s /revert_packages of 6147 or 6148 is held while the correction waits; once it is rejected the revert goes through', async () => {
  // /revert_packages (controller, no approval) flips sold rows back to the
  // shelf. A waiting switch has no sold rows; a waiting correction's bale W
  // has, so the engine asks the freeze before a direct un-sell
  // (stockEngine.assertNotHeld): the sales stay as the correction was sent.
  world();
  await raiseCorrection();
  const before = invSnap();
  const HELD = (n) => `⚠️ ${n}: Nothing was reverted: bale ${n} is in a sale correction that is still waiting (R-4F72). It is free once an admin has approved or rejected the correction.`;
  let bot = createFakeBot();
  await controller.handleMessage(bot, msg('/revert_packages 6147 @Kano office'));
  assert.ok(bot.allText().includes(HELD('6147')), bot.allText());
  assert.equal(invSnap(), before, 'nothing un-sold');
  // with no store named the hold is found in any store
  bot = createFakeBot();
  await controller.handleMessage(bot, msg('/revert_packages 6147 6148'));
  assert.ok(bot.allText().includes(HELD('6147')), bot.allText());
  assert.ok(bot.allText().includes(HELD('6148')), bot.allText());
  assert.ok(bot.allText().includes('Total: 0 thans restored to available.'), bot.allText());
  assert.equal(invSnap(), before, 'nothing un-sold');
  // another store's bale of the same number is not held
  bot = createFakeBot();
  await controller.handleMessage(bot, msg('/revert_packages 6147 @Lagos'));
  assert.ok(!bot.allText().includes('still waiting'), bot.allText());
  assert.equal(invSnap(), before, 'no row of 6147 in Lagos');
  // the correction still stands exactly as it was sent
  assert.equal(statusOf(RID), 'pending');
  // rejected: the bale is free and the revert goes through
  await controller.handleCallbackQuery(createFakeBot(), cb(`reject:${RID}`, '888'));
  assert.equal(statusOf(RID), 'rejected');
  bot = createFakeBot();
  await controller.handleMessage(bot, msg('/revert_packages 6147 @Kano office'));
  assert.ok(bot.allText().includes('✅ 6147: 4 thans restored'), bot.allText());
  assert.deepEqual(invRows().filter((r) => r[0] === '6147').map((r) => r[7]), Array(5).fill('available'));
});
