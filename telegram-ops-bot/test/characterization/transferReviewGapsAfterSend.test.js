'use strict';
/**
 * TRF-25 — the gaps a mutation run found AFTER Send, driven through the real
 * controller:
 *
 *   - the dispatcher's seat names nobody, even a dispatcher whose own stores
 *     hold the destination (the tap is refused, a forged Yes writes nothing);
 *   - a notice reaches the dispatcher and a requester outside the
 *     destination's area with 🔍 View details only, never 👤 Name the customer;
 *   - a closed transfer's own view offers no 📅 date button;
 *   - the receiver who is also the requester, or also an admin, is told of a
 *     Send or a decline once, never twice;
 *   - the Name picker leaves out a customer whose id would make a button
 *     Telegram refuses, and a redraw Telegram answers with "message is not
 *     modified" sends no second message.
 *
 * Every bot refuses what Telegram refuses (test/helpers/telegramMarkdown).
 * People, customers, designs and stores are made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,abdul,musa,x9';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const telegramMarkdown = require('../helpers/telegramMarkdown');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const fakeSheets = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], Settings: [['key', 'value']] });
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const customersRepository = S('repositories/customersRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const transactionsRepository = S('repositories/transactionsRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const telegramFiles = S('utils/telegramFiles');
const driveBackup = S('services/vision/driveBackup');
const transferFlow = S('flows/transferFlow');
const transferService = S('services/transferService');
const dates = S('utils/dates');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
transactionsRepository.append = async () => {};
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'application/pdf', ext: 'pdf' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: 'https://drive/xyz' }, readableName: 'file.pdf' });
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });

// Abdul dispatches from Lagos, and his own stores hold Kano office too.
const PEOPLE = [
  { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos', 'Kano office'] },
  { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '4242', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: 'x9', name: 'Chidi', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: '777', name: 'Ajeet', role: 'admin', status: 'active' },
  { user_id: '888', name: 'John', role: 'admin', status: 'active' },
];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;

let seq = 1;
const STORE = [];
const invRow = (pkg, wh = 'Lagos') => { seq += 1; return { rowIndex: seq, baleUid: `U-${pkg}`, packageNo: pkg, design: '9006', shade: '3', warehouse: wh, status: 'available', productType: 'fabric', yards: 100, pricePerYard: 0 }; };
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));
inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
  const set = new Set((pkgs || []).map(String));
  const rows = STORE.filter((r) => r.status === from && (uidSet ? uidSet.has(r.baleUid) : set.has(r.packageNo)));
  rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
  return rows.map((r) => ({ ...r }));
};

const SAMPLE = 'CUST-20260301-042';
const LONG_ID = `CUST-${'L'.repeat(40)}`; // 45 characters: a button carrying it is over 64 bytes
const CUSTOMERS = [];
customersRepository.getAll = async () => CUSTOMERS.map((c) => ({ ...c, stores: [...c.stores] }));

const DUE = dates.lagosDayPlus(3);

const newBot = () => telegramMarkdown.strict(createFakeBot());
const kbOf = (call) => (((call.args.opts || {}).reply_markup || {}).inline_keyboard || []).map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const sentTo = (bot, id) => bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === String(id));
const toasts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);
const rowOf = (id) => approvalQueueRepository.getByRequestId(id);

function reset() {
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  STORE.length = 0;
  for (let i = 1; i <= 3; i += 1) STORE.push(invRow(`80${i}`));
  STORE.push(invRow('700', 'Kano office'));
  CUSTOMERS.length = 0;
  CUSTOMERS.push(
    { customer_id: 'CUST-20260301-007', name: 'Arewa Stores', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' },
    { customer_id: SAMPLE, name: 'Sample Buyer Ltd', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' },
  );
  transferFlow._internals.purposeSteps.force(null);
  transferFlow.setNewCustomerDoor(null);
}

/**
 * Raise Lagos → Kano office, 3 bales, as `uid`, through the real wizard, for
 * a customer to be named (📨 Name later). Abdul dispatches, Musa receives.
 */
async function raiseToName(uid) {
  const bot = newBot();
  const t = (data) => controller.handleCallbackQuery(bot, cb(data, uid));
  const pick = async (re) => {
    const calls = bot.calls.filter((c) => ['editMessageText', 'sendMessage'].includes(c.method) && String(c.args.chatId ?? (c.args.opts || {}).chat_id) === String(uid));
    const kb = (((calls[calls.length - 1] || {}).args || {}).opts || {}).reply_markup;
    const b = ((kb && kb.inline_keyboard) || []).flat().find((x) => re.test(x.text));
    if (b) await t(b.callback_data);
  };
  for (const data of ['act:transfer_stock', 'trf:wh:1', 'trf:dg:0', 'trf:sh:0', 'trf:qty:3', 'trf:dest:0']) await t(data);
  await pick(/Abdul/);
  await pick(/Musa/);
  await t('trf:u:later');
  await t(`trf:u:dd:${DUE}`);
  await t('trf:send');
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock').pop();
  assert.ok(row, 'the transfer was raised');
  assert.deepEqual([row.actionJSON.dispatcher, row.actionJSON.receiver, row.user], ['abdul', 'musa', uid]);
  return { requestId: row.requestId, bot };
}

/** Abdul ticks every bale and sends the load photo; an admin approves; Musa reports all; John confirms. */
async function deliver(requestId) {
  const out = {};
  let bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${requestId}`, 'abdul'));
  for (let i = 0; i < 3; i += 1) await controller.handleCallbackQuery(bot, cb(`trf:bl:t:${i}`, 'abdul'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:nx', 'abdul'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:go', 'abdul'));
  await controller.handleFileMessage(bot, { chat: { id: 'abdul' }, from: { id: 'abdul', first_name: 'Abdul' }, photo: [{ file_id: 'LOAD' }] });
  out.logged = bot;
  const r = await approvalQueueRepository.getByRequestId(requestId);
  const tok = (Date.parse(((r.actionJSON || {}).pendingDispatch || {}).submittedAt || '') || 0).toString(36);
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:adok:${requestId}:${tok}`, 777));
  out.approved = bot;
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:rcv:${requestId}`, 'musa', 50));
  await controller.handleFileMessage(bot, { chat: { id: 'musa' }, from: { id: 'musa', first_name: 'Musa' }, document: { file_id: 'RCPT', mime_type: 'application/pdf', file_name: 'r.pdf' } });
  out.reported = bot;
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:rcyes:${requestId}:1`, 888, 60));
  out.confirmed = bot;
  return out;
}

/* ── the dispatcher's seat names nobody ───────────────────────────────── */

test('the dispatcher names nobody, even when his own stores hold the destination', async () => {
  reset();
  const { requestId } = await raiseToName('4242');
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:nc:${requestId}`, 'abdul'));
  assert.deepEqual(toasts(bot), ['An admin, or the receiving store\'s own people, name the customer of this transfer.']);
  assert.equal(bot.callsTo('editMessageText').length, 0, 'no picker is drawn');

  const forged = newBot();
  await controller.handleCallbackQuery(forged, cb(`trf:ncy:${requestId}:${SAMPLE}`, 'abdul'));
  const aj = (await rowOf(requestId)).actionJSON;
  assert.equal(aj.customerId, undefined, 'a forged Yes names nobody');
  assert.equal(aj.customer, undefined);
  assert.equal(forged.callsTo('sendMessage').length, 0, 'nobody is told');

  // The receiver, from the same store, may: the fixture itself is sound.
  const ok = newBot();
  await controller.handleCallbackQuery(ok, cb(`trf:ncy:${requestId}:${SAMPLE}`, 'musa'));
  assert.equal((await rowOf(requestId)).actionJSON.customerId, SAMPLE);
});

/* ── who gets 👤 Name the customer on a notice ─────────────────────────── */

test('notices to the dispatcher and to a requester outside the area carry 🔍 View details only; a closed view offers no date button', async () => {
  reset();
  // Chidi (Lagos) raised it: Kano office is outside his area.
  const { requestId } = await raiseToName('x9');
  const view = [`🔍 View details|trf:info:${requestId}`];
  const name = [`👤 Name the customer|trf:nc:${requestId}`];
  const steps = await deliver(requestId);
  assert.equal((await rowOf(requestId)).status, 'approved', 'the goods arrived');

  const toChidi = [...sentTo(steps.approved, 'x9'), ...sentTo(steps.confirmed, 'x9')];
  assert.ok(toChidi.length >= 2, 'the requester was told of the dispatch and of the arrival');
  for (const n of toChidi) assert.deepEqual(kbOf(n), [view], n.args.text.split('\n')[0]);

  const toAbdul = sentTo(steps.confirmed, 'abdul');
  assert.equal(toAbdul.length, 1, 'the dispatcher is told of the receipt');
  assert.deepEqual(kbOf(toAbdul[0]), [view]);

  // An admin's copy of the same notice carries the button: the transfer can still be named.
  const toAjeet = sentTo(steps.confirmed, '777');
  assert.ok(toAjeet.length >= 1);
  for (const n of toAjeet) assert.deepEqual(kbOf(n), [name, view]);

  // The transfer is closed: its own view offers no 📅 date button, to an admin either.
  const b = newBot();
  await controller.handleCallbackQuery(b, cb(`trf:info:${requestId}`, 777, 9004));
  const v = b.callsTo('editMessageText').pop();
  assert.ok(v, 'the view was drawn');
  assert.ok(!kbOf(v).flat().some((x) => x.includes('trf:cd:')), 'no 📅 date button on a closed transfer');
  assert.ok(kbOf(v).flat().includes(`👤 Name the customer|trf:nc:${requestId}`), 'the name can still be given');
});

/* ── told once, never twice ───────────────────────────────────────────── */

/** A transfer for a named customer, written by the service itself (the wizard does not offer these seats). */
async function rowFor(requestedBy, receiver) {
  const made = await transferService.createTransferRequest({
    from: 'Lagos', to: 'Kano office', lines: [{ design: '9006', shade: '3', qty: 2 }],
    requestedBy, dispatcher: 'abdul', receiver,
    purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: SAMPLE, expectedOn: DUE,
  });
  assert.ok(made.requestId);
  return rowOf(made.requestId);
}

test('the receiver who raised the transfer is told of a decline once', async () => {
  reset();
  const row = await rowFor('musa', 'musa');
  const hu = newBot();
  await transferFlow._internals.sendReceiverHeadsUp(hu, row, 'musa');
  assert.equal(hu.callsTo('sendMessage').length, 0, 'no heads-up to the person who raised it');

  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:dec:${row.requestId}`, 'abdul', 70));
  const told = sentTo(bot, 'musa');
  assert.equal(told.length, 1, 'one notice');
  assert.match(told[0].args.text, /declined ❌/);
});

test('a receiver who is an admin gets no heads-up at Send and is told of a decline once', async () => {
  reset();
  const row = await rowFor('4242', '888');
  const hu = newBot();
  await transferFlow._internals.sendReceiverHeadsUp(hu, row, '4242');
  assert.equal(hu.callsTo('sendMessage').length, 0, 'the admin already has the admins\' notice');

  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:dec:${row.requestId}`, 'abdul', 70));
  const told = sentTo(bot, '888');
  assert.equal(told.length, 1, 'one notice');
  assert.match(told[0].args.text, /declined ❌/);
  assert.equal(sentTo(bot, '4242').length, 1, 'the requester is told once too');
});

/* ── the Name picker ──────────────────────────────────────────────────── */

test('the Name picker leaves out a customer whose id would make a button too long, and Telegram accepts it', async () => {
  reset();
  CUSTOMERS.push({ customer_id: LONG_ID, name: 'Long Id Traders', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' });
  const { requestId } = await raiseToName('4242');
  assert.ok(Buffer.byteLength(`trf:ncy:${requestId}:${LONG_ID}`) > 64, 'the fixture id is long enough');
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`trf:nc:${requestId}`, 'musa'));
  const picker = bot.callsTo('editMessageText').pop();
  assert.ok(picker, 'the picker was drawn and accepted');
  assert.deepEqual(kbOf(picker), [
    [`👤 Arewa Stores|trf:ncc:${requestId}:CUST-20260301-007`, `👤 Sample Buyer Ltd|trf:ncc:${requestId}:${SAMPLE}`],
    [`🌐 All customers|trf:ncl:${requestId}:a:0`],
    [`⬅ Back|trf:info:${requestId}`],
  ]);
  assert.equal(bot.callsTo('sendMessage').length, 0, 'no second message');
});

test('a picker redraw that Telegram answers with "message is not modified" sends no second message', async () => {
  reset();
  const { requestId } = await raiseToName('4242');
  const bot = newBot();
  let tried = 0;
  bot.editMessageText = async () => { tried += 1; throw new Error('ETELEGRAM: 400 Bad Request: message is not modified: specified new message content and reply markup are exactly the same'); };
  await controller.handleCallbackQuery(bot, cb(`trf:nc:${requestId}`, 'musa'));
  assert.equal(tried, 1, 'the redraw was tried');
  assert.equal(bot.callsTo('sendMessage').length, 0, 'no second message');
});
