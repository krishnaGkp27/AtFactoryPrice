'use strict';

/**
 * APR-OLD through the real controller (owner, 19-Dec-2026).
 *
 * That morning one admin approved, in six minutes, everything waiting in
 * three groups of the 🛂 Approvals list; fourteen of the requests were 99 to
 * 222 days old, and each was carried out against the records of the day.
 *
 * The rule: before an admin's ✅ Approve on a request older than Settings
 * APPROVAL_OLD_DAYS (14; 0 = off) is taken, the bot shows the confirm card
 *
 *   ⚠️ This request is 157 days old
 *   Add warehouse · Cashmere
 *   Raised by Krishna · 15-Jul-2026
 *   [✅ Approve anyway]  [❌ Reject]
 *
 * and nothing is signed, written or started until ✅ Approve anyway.
 *
 * Pinned here, on real repositories over fake sheets:
 *  - a young request is approved as before; an old one records NOTHING;
 *  - ✅ Approve anyway approves, ❌ Reject rejects, each through the ordinary
 *    handler, with the request's own card sealed;
 *  - the refusals that existed before still come first;
 *  - one answer per admin and request: a second admin is asked for
 *    themselves, a second request is asked about on its own;
 *  - the 🛂 inbox, the contact routing chips and a sale wizard picked up
 *    again all pass the same gate, and a routing chip writes nothing first;
 *  - the Settings cell: 0 switches it off, another number moves the limit,
 *    a cell that is no number keeps it on;
 *  - a fault in the gate itself never stops an approval.
 */

process.env.ADMIN_IDS = '777,888,555';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const fake = createFakeSheets({});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const fmtDate = require(path.join(SRC, 'utils/formatDate'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const pendingUsersRepository = require(path.join(SRC, 'repositories/pendingUsersRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const contactsRepository = require(path.join(SRC, 'repositories/contactsRepository'));
const contactLinksRepository = require(path.join(SRC, 'repositories/contactLinksRepository'));
const crmService = require(path.join(SRC, 'services/crmService'));
const customerEntity = require(path.join(SRC, 'services/customerEntity'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const approvalEvents = require(path.join(SRC, 'events/approvalEvents'));
const inboxFlow = require(path.join(SRC, 'flows/approvalsInboxFlow'));
const gate = require(path.join(SRC, 'services/oldRequestGate'));

// The harness switches the gate off for the tests written before it: this
// file is the test of the gate, so Settings decides here.
gate.forceDays(null);

const KRISHNA = '777';
const MUSA = '888';
const OFFICE = '555';
const ABDUL = '4242';
const NAMES = { [KRISHNA]: 'Krishna', [MUSA]: 'Musa', [OFFICE]: 'Office', [ABDUL]: 'Abdul' };
const USERS = Object.entries(NAMES).map(([user_id, name]) => ({
  user_id, name, role: user_id === ABDUL ? 'employee' : 'admin', departments: ['Sales'], department: 'Sales', warehouses: [], status: 'active',
}));

let SETTINGS = {};
const settingsWrites = [];
const audit = [];
let contactsAdded = [];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
pendingUsersRepository.getAll = async () => [];
const realGetAll = settingsRepository.getAll;
const realGetAllStrict = settingsRepository.getAllStrict;
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
settingsRepository.getAllStrict = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
settingsRepository.set = async (key, value) => { settingsWrites.push([key, value]); SETTINGS = { ...SETTINGS, [key]: value }; return true; };
inventoryRepository.getWarehouses = async () => ['IDUMOTA'];
auditLogRepository.append = async (event, payload, by) => { audit.push({ event, payload, by }); };
approvalCards.resolveUserLabel = async (id) => NAMES[String(id)] || String(id);
contactsRepository.getAll = async () => [];
contactsRepository.append = async (c) => { const row = { ...c, contact_id: `CON-${contactsAdded.length + 1}` }; contactsAdded.push(row); return row; };
contactLinksRepository.append = async (l) => ({ ...l, link_id: 'CL-1' });
crmService.addCustomer = async (c) => ({ status: 'created', customer: { ...c, customer_id: 'AFP-C-1' } });
customerEntity.resolve = async () => null;
test.after(() => { settingsRepository.getAll = realGetAll; settingsRepository.getAllStrict = realGetAllStrict; gate.forceDays(null); });

const QUEUE_HEADERS = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (d) => new Date(Date.now() - d * DAY - 60 * 1000).toISOString();
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';

function reset(rows, settings = {}) {
  fake._store.set('ApprovalQueue', [[...QUEUE_HEADERS], ...rows]);
  SETTINGS = settings;
  settingsWrites.length = 0;
  audit.length = 0;
  contactsAdded = [];
  gate._reset();
  [KRISHNA, MUSA, OFFICE, ABDUL].forEach((id) => sessionStore.clear(id));
}
const queued = (id, user, aj, createdAt, status = 'pending', approver = '') =>
  [id, user, JSON.stringify(aj), 'needs approval', status, createdAt, status === 'pending' ? '' : daysAgo(0), approver];
const warehouse = (id, createdAt, user = KRISHNA, name = 'Cashmere') => queued(id, user, { action: 'add_warehouse', name }, createdAt);

const rowOf = (id) => fake._store.get('ApprovalQueue').find((r) => r[0] === id);
const jsonOf = (id) => JSON.parse(rowOf(id)[2]);
const statusOf = (id) => rowOf(id)[4];
const sends = (bot, from = 0) => bot.calls.slice(from).filter((c) => c.method === 'sendMessage');
const textsTo = (bot, id, from = 0) => sends(bot, from).filter((c) => String(c.args.chatId) === String(id)).map((c) => String(c.args.text));
const toasts = (bot, from = 0) => bot.calls.slice(from).filter((c) => c.method === 'answerCallbackQuery').map((c) => String((c.args.opts && c.args.opts.text) || ''));
const confirmCards = (bot, from = 0) => sends(bot, from).filter((c) => /^⚠️ (This request is \d+ days? old|The date of this request cannot be read)/.test(String(c.args.text)));
const wipes = (bot, from = 0) => bot.calls.slice(from).filter((c) => c.method === 'editMessageReplyMarkup').map((c) => c.args.opts.message_id);

/** A bot that refuses what Telegram refuses (bad Markdown, 4,096 characters, 64-byte callback data). */
const newBot = () => telegramMarkdown.strict(createFakeBot());

/** The request's own card as Telegram hands it back under a reply: its decision buttons. */
const ownCard = (id, msgId, uid, buttons) => ({
  message_id: msgId, chat: { id: uid },
  reply_markup: { inline_keyboard: [(buttons || [`approve:${id}`, `reject:${id}`]).map((d) => ({ text: 'x', callback_data: d }))] },
});
/** A tap on a button of the confirm card `confirmId`, which answers `original`. */
const onConfirm = (data, uid, confirmId, original) => ({
  id: 'cq', data, from: { id: uid },
  message: { message_id: confirmId, chat: { id: uid }, ...(original ? { reply_to_message: original } : {}) },
});

test('a young request is approved at once, as before', async () => {
  reset([warehouse(R1, daysAgo(2))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(confirmCards(bot).length, 0, 'no confirm card');
  assert.deepEqual(settingsWrites.map((w) => w[0]), ['WAREHOUSE_LIST']);
});

test('an old request: the tap records nothing and draws the confirm card', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const before = JSON.stringify(fake._store.get('ApprovalQueue'));
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));

  assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before, 'the queue row is untouched: no status, no signature');
  assert.deepEqual(settingsWrites, [], 'nothing was carried out');
  assert.deepEqual(audit.filter((a) => /approv/i.test(a.event)), [], 'no approval is logged');
  assert.deepEqual(wipes(bot), [], 'the request\'s own card keeps its buttons');
  assert.deepEqual(textsTo(bot, KRISHNA), [], 'the requester is told nothing');

  const cards = confirmCards(bot);
  assert.equal(cards.length, 1);
  assert.equal(String(cards[0].args.chatId), MUSA);
  assert.deepEqual(cards[0].args.text.split('\n'), [
    '⚠️ This request is 157 days old',
    'Add warehouse · Cashmere',
    `Raised by Krishna · ${fmtDate(rowOf(R1)[5])}`,
  ]);
  assert.equal(cards[0].args.opts.reply_to_message_id, 9, 'a reply to the card that was tapped');
  const kb = cards[0].args.opts.reply_markup.inline_keyboard;
  assert.deepEqual(kb.map((r) => r.map((b) => `${b.text}|${b.callback_data}`)), [
    [`✅ Approve anyway|apg:oy:${R1}`, `❌ Reject|apg:on:${R1}`],
  ], 'exactly the two buttons, no footer row');
  assert.deepEqual(toasts(bot), ['This request is 157 days old. Confirm on the card below.']);
});

test('✅ Approve anyway approves through the ordinary handler and seals the request\'s own card', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  const confirmId = 1001; // the fake bot numbers its first message 1001
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, confirmId, ownCard(R1, 9, MUSA)));

  assert.equal(statusOf(R1), 'approved');
  assert.equal(rowOf(R1)[7], 'Musa', 'the approver is stamped');
  assert.deepEqual(settingsWrites.map((w) => w[0]), ['WAREHOUSE_LIST'], 'carried out once');
  assert.equal(confirmCards(bot, from).length, 0, 'not asked a second time');
  assert.ok(wipes(bot, from).includes(9), 'the request\'s own card lost its buttons');
  const edited = bot.calls.slice(from).filter((c) => c.method === 'editMessageText' && c.args.opts.message_id === confirmId);
  assert.equal(edited.length, 1, 'the confirm card is closed');
  assert.equal(edited[0].args.text, '⚠️ Old request: you chose to approve it.');
  assert.deepEqual(edited[0].args.opts.reply_markup, { inline_keyboard: [] });
  assert.ok(textsTo(bot, KRISHNA, from).some((t) => t.startsWith('✅ Approved · 1 of 1')), 'the requester is told');
  assert.ok(textsTo(bot, MUSA, from).some((t) => t.includes('approved by Musa')), 'the approver gets the usual reply');
});

test('✅ Approve anyway when the request\'s own card is gone: the confirm card stands in for it', async () => {
  reset([warehouse(R1, daysAgo(40))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, null));
  assert.equal(statusOf(R1), 'approved');
  assert.ok(wipes(bot, from).includes(1001), 'the confirm card itself loses its buttons');
  assert.equal(bot.calls.slice(from).filter((c) => c.method === 'editMessageText').length, 0, 'and is not rewritten');
});

test('❌ Reject on the confirm card rejects through the ordinary handler', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:on:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'rejected');
  assert.deepEqual(settingsWrites, [], 'nothing was carried out');
  assert.ok(wipes(bot, from).includes(9), 'the request\'s own card lost its buttons');
  const edited = bot.calls.slice(from).filter((c) => c.method === 'editMessageText' && c.args.opts.message_id === 1001);
  assert.equal(edited[0].args.text, '⚠️ Old request: you chose to reject it.');
  assert.ok(textsTo(bot, KRISHNA, from).some((t) => t.startsWith('❌ Rejected')), `the requester is told, got: ${textsTo(bot, KRISHNA, from).join(' | ')}`);
  assert.equal(gate.isConfirmed(MUSA, R1), false, 'a reject is not an "approve anyway"');
});

test('a plain ❌ Reject on an old request is not asked about', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`reject:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'rejected');
  assert.equal(confirmCards(bot).length, 0);
});

test('the refusals that existed before still come first, and none of them draws the card', async () => {
  // the admin's own request
  reset([warehouse(R1, daysAgo(157), MUSA)]);
  let bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending');
  assert.match(toasts(bot).join('|'), /You cannot approve your own request/);
  assert.equal(confirmCards(bot).length, 0);

  // a request already decided
  reset([queued(R1, KRISHNA, { action: 'add_warehouse', name: 'Cashmere' }, daysAgo(157), 'approved', 'Office')]);
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.match(toasts(bot).join('|'), /Already approved/);
  assert.equal(confirmCards(bot).length, 0);

  // someone who is not an admin
  reset([warehouse(R1, daysAgo(157))]);
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, ABDUL, 9));
  assert.equal(statusOf(R1), 'pending');
  assert.equal(confirmCards(bot).length, 0);
  // and the confirm card's own buttons are no way round that
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, ABDUL, 1001, ownCard(R1, 9, ABDUL)));
  assert.equal(statusOf(R1), 'pending', 'a non-admin cannot approve through the confirm button');
  assert.equal(gate.isConfirmed(ABDUL, R1), false);
});

test('the confirm button cannot approve the admin\'s own old request either', async () => {
  reset([warehouse(R1, daysAgo(157), MUSA)]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'pending');
  assert.match(toasts(bot).join('|'), /You cannot approve your own request/);
});

test('one answer per request: a second old request is asked about on its own', async () => {
  reset([warehouse(R1, daysAgo(157)), warehouse(R2, daysAgo(160), KRISHNA, 'Chinos')]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'approved');
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb(`approve:${R2}`, MUSA, 10));
  assert.equal(statusOf(R2), 'pending');
  const cards = confirmCards(bot, from);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].args.text.split('\n')[1], 'Add warehouse · Chinos');
});

test('two admins on one old request: each is asked for themselves, and nothing is signed before the answer', async () => {
  reset([queued(R1, ABDUL, { action: 'add_bank', bank_name: 'Opay' }, daysAgo(60))], { BANK_LIST: 'GTBank' });
  const bot = newBot();
  // first admin
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.deepEqual(jsonOf(R1).approvals || [], [], 'no signature yet');
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'pending', 'one of two');
  assert.deepEqual(jsonOf(R1).approvals, [MUSA]);
  assert.deepEqual(settingsWrites, [], 'not carried out on one signature');
  // the same admin on another copy of the card is not asked again (and cannot sign twice)
  let from = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 12));
  assert.equal(confirmCards(bot, from).length, 0);
  assert.deepEqual(jsonOf(R1).approvals, [MUSA]);
  // second admin: asked for themselves
  from = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, KRISHNA, 20));
  assert.equal(confirmCards(bot, from).length, 1, 'the second admin gets their own confirm card');
  assert.equal(statusOf(R1), 'pending');
  assert.deepEqual(jsonOf(R1).approvals, [MUSA], 'the second signature is not recorded by the tap');
  const second = confirmCards(bot, from)[0];
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, KRISHNA, 2000, ownCard(R1, 20, KRISHNA)));
  assert.equal(statusOf(R1), 'approved');
  assert.deepEqual(settingsWrites, [['BANK_LIST', 'GTBank,Opay']]);
  assert.equal(rowOf(R1)[7], 'Musa + Krishna');
  assert.ok(second.args.text.startsWith('⚠️ This request is 60 days old\n'));
});

test('an answer already given carries the approval through a later re-entry of the handler', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  gate.confirm(MUSA, R1); // what ✅ Approve anyway records
  const bot = newBot();
  // a step chip (paying account, typed amount, typed rate) re-enters the handler like this
  await approvalEvents.handleApprovalCallback(bot, cb(`approve:${R1}`, MUSA, 9), 'approve', { payFromKey: undefined });
  assert.equal(statusOf(R1), 'approved');
  assert.equal(confirmCards(bot).length, 0);
});

test('🛂 inbox: the card stays as it is while the question is open, and the answer ends as an inbox decision does', async () => {
  reset([warehouse(R1, daysAgo(157)), warehouse(R2, daysAgo(3), KRISHNA, 'Chinos')]);
  const bot = newBot();
  await inboxFlow.start(bot, MUSA, MUSA, null);
  await controller.handleCallbackQuery(bot, cb('abx:cat:warehouse', MUSA, sessionStore.get(MUSA).flowMessageId));
  const list = sessionStore.get(MUSA)._items.map((i) => i.requestId);
  await controller.handleCallbackQuery(bot, cb(`abx:i:${list.indexOf(R1)}`, MUSA, sessionStore.get(MUSA).flowMessageId));
  const inboxCard = sessionStore.get(MUSA).flowMessageId;

  let from = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb(`abx:ok:${R1}`, MUSA, inboxCard));
  assert.equal(statusOf(R1), 'pending');
  assert.equal(confirmCards(bot, from).length, 1);
  assert.equal(confirmCards(bot, from)[0].args.opts.reply_to_message_id, inboxCard);
  assert.deepEqual(wipes(bot, from), [], 'the inbox card keeps its buttons');
  assert.ok(!sends(bot, from).some((c) => /still pending/.test(String(c.args.text))), 'no "still pending" line yet');
  assert.equal(sessionStore.get(MUSA).flowMessageId, inboxCard, 'the inbox is still on that card');

  from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 5000,
    ownCard(R1, inboxCard, MUSA, [`abx:ok:${R1}`, `abx:no:${R1}`])));
  assert.equal(statusOf(R1), 'approved');
  assert.ok(wipes(bot, from).includes(inboxCard), 'the inbox card is sealed');
  const footer = bot.calls.slice(from).filter((c) => ['sendMessage', 'editMessageText'].includes(c.method))
    .map((c) => String(c.args.text)).find((t) => /still pending/.test(t));
  assert.ok(footer && footer.includes('*1* still pending'), `the inbox carries on with what is left, got: ${footer}`);
  sessionStore.clear(MUSA);
});

test('🛂 inbox: ❌ Reject on the confirm card ends as an inbox decision too', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  await inboxFlow.start(bot, MUSA, MUSA, null);
  await controller.handleCallbackQuery(bot, cb('abx:cat:warehouse', MUSA, sessionStore.get(MUSA).flowMessageId));
  await controller.handleCallbackQuery(bot, cb('abx:i:0', MUSA, sessionStore.get(MUSA).flowMessageId));
  const inboxCard = sessionStore.get(MUSA).flowMessageId;
  await controller.handleCallbackQuery(bot, cb(`abx:ok:${R1}`, MUSA, inboxCard));
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:on:${R1}`, MUSA, 5000,
    ownCard(R1, inboxCard, MUSA, [`abx:ok:${R1}`, `abx:no:${R1}`])));
  assert.equal(statusOf(R1), 'rejected');
  assert.ok(bot.calls.slice(from).some((c) => /still pending/.test(String(c.args.text || ''))), 'the "still pending" line follows');
  sessionStore.clear(MUSA);
});

test('a routing chip on an old person request writes nothing before the answer, and the answer keeps the choice', async () => {
  const person = { action: 'add_contact', name: 'Amib International', type: 'customer', phone: '+2348062562752', address: 'Kano', notes: '', category: 'Retail', credit_limit: 0, payment_terms: 'COD' };
  reset([queued(R1, ABDUL, person, daysAgo(184))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:p`, MUSA, 9)); // 📒 Contact
  assert.equal(statusOf(R1), 'pending');
  assert.equal(jsonOf(R1).destination, undefined, 'the routing is NOT on the row');
  assert.deepEqual(contactsAdded, []);
  const card = confirmCards(bot)[0];
  assert.deepEqual(card.args.text.split('\n').slice(0, 1), ['⚠️ This request is 184 days old']);
  assert.equal(card.args.text.split('\n')[3], 'You chose: 📒 Contact');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:p`);

  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:p`, MUSA, 1001,
    ownCard(R1, 9, MUSA, [`ctg:${R1}:c`, `ctg:${R1}:p`, `ctg:${R1}:n`])));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(jsonOf(R1).destination, 'contact', 'filed as the admin chose');
  assert.equal(contactsAdded.length, 1, 'the contact was created once');
});

test('a sale wizard picked up again on an old request asks first', async () => {
  const sale = { action: 'sale_bundle', customer: 'OKSON', salesDate: '2026-08-04', items: [{ packageNo: '516', type: 'package' }] };
  reset([queued(R1, ABDUL, sale, daysAgo(120))]);
  const bot = newBot();
  // a chip of a wizard card from before a restart: no wizard is in memory
  await controller.handleCallbackQuery(bot, cb(`enr:q:${R1}:cust:all:0`, MUSA, 9));
  assert.equal(confirmCards(bot).length, 1, 'the question comes before the wizard');
  assert.equal(sends(bot).length, 1, 'and nothing else is drawn');
  assert.equal(bot.calls.filter((c) => c.method === 'editMessageText').length, 0);
  assert.equal(statusOf(R1), 'pending');
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, null));
  assert.equal(confirmCards(bot, from).length, 0, 'answered: not asked again');
  assert.ok(bot.calls.slice(from).some((c) => ['sendMessage', 'editMessageText'].includes(c.method)), 'the approval goes on from there');
});

test('Settings: 0 switches the question off; another number moves the limit; a cell that is no number keeps it on', async () => {
  reset([warehouse(R1, daysAgo(157))], { APPROVAL_OLD_DAYS: '0' });
  let bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'approved', '0 = never ask');
  assert.equal(confirmCards(bot).length, 0);

  reset([warehouse(R1, daysAgo(20)), warehouse(R2, daysAgo(31), KRISHNA, 'Chinos')], { APPROVAL_OLD_DAYS: '30' });
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'approved', '20 days is young under a limit of 30');
  await controller.handleCallbackQuery(bot, cb(`approve:${R2}`, MUSA, 10));
  assert.equal(statusOf(R2), 'pending', '31 days asks');

  reset([warehouse(R1, daysAgo(20))], { APPROVAL_OLD_DAYS: 'two weeks' });
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending', 'not a number: the default of 14 stands');
  assert.equal(confirmCards(bot).length, 1);

  reset([warehouse(R1, daysAgo(20))], { APPROVAL_OLD_DAYS: '' });
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending', 'an empty cell is the default, never 0');
});

test('a request whose date cannot be read is asked about, in its own words', async () => {
  reset([warehouse(R1, 'sometime in July')]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending');
  assert.deepEqual(confirmCards(bot)[0].args.text.split('\n'), [
    '⚠️ The date of this request cannot be read',
    'Add warehouse · Cashmere',
    'Raised by Krishna · date not readable',
  ]);
});

test('a fault in the gate itself never stops an approval', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const real = gate.check;
  gate.check = async () => { throw new Error('boom'); };
  try {
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
    assert.equal(statusOf(R1), 'approved');
  } finally {
    gate.check = real;
  }
});

test('a confirm button for a request that was decided meanwhile says so and changes nothing', async () => {
  reset([queued(R1, KRISHNA, { action: 'add_warehouse', name: 'Cashmere' }, daysAgo(157), 'rejected', 'Office')]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, null));
  assert.equal(statusOf(R1), 'rejected');
  assert.match(toasts(bot).join('|'), /Already rejected/);
  assert.deepEqual(settingsWrites, []);
});
