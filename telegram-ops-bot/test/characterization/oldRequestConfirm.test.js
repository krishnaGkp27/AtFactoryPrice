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
 *    handler, with the request's own card sealed and the confirm card closed
 *    with what was answered;
 *  - the refusals that existed before still come first, and a request that
 *    cannot be READ approves nothing;
 *  - one answer per admin and request: a second admin is asked for
 *    themselves, a second request is asked about on its own;
 *  - the 🛂 inbox, the three contact routing chips, a sale wizard picked up
 *    again and the supplier picker all pass the same gate, and a routing
 *    chip writes nothing first;
 *  - the Settings cell: 0 switches it off, another number moves the limit,
 *    a cell that is no number keeps it on;
 *  - a date that cannot be read, or lies in the future, is asked about;
 *  - a fault in the gate itself never stops an approval.
 *
 * The steps an approval may open (a typed amount, an entered rate, the
 * paying account) are pinned in their own files, on an old request:
 * paymentReceivedAskAdmin, returnRateStep, paymentPayFrom.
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
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));

// The harness switches the gate off for the tests written before it: this
// file is the test of the gate, so Settings decides here.
gate.forceDays(null);

const KRISHNA = '777';
const MUSA = '888';
const OFFICE = '555';
const ABDUL = '4242';
const NAMES = { [KRISHNA]: 'Krishna', [MUSA]: 'Musa', [OFFICE]: 'Office', [ABDUL]: 'Abdul' };
const BELLO = '4343';
const USERS = Object.entries(NAMES).map(([user_id, name]) => ({
  user_id, name, role: user_id === ABDUL ? 'employee' : 'admin', departments: ['Sales'], department: 'Sales', warehouses: [], status: 'active',
})).concat([{ user_id: BELLO, name: 'Bello', role: 'employee', departments: ['Dispatch'], department: 'Dispatch', warehouses: ['IDUMOTA'], status: 'active' }]);

let SETTINGS = {};
const settingsWrites = [];
const audit = [];
let contactsAdded = [];
let linksAdded = [];
let customersAdded = [];
let existingContacts = [];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
pendingUsersRepository.getAll = async () => [];
const realGetAll = settingsRepository.getAll;
const realGetAllStrict = settingsRepository.getAllStrict;
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
settingsRepository.getAllStrict = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
const realGetAllFresh = settingsRepository.getAllFresh;
settingsRepository.getAllFresh = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
settingsRepository.set = async (key, value) => { settingsWrites.push([key, value]); SETTINGS = { ...SETTINGS, [key]: value }; return true; };
inventoryRepository.getWarehouses = async () => ['IDUMOTA'];
auditLogRepository.append = async (event, payload, by) => { audit.push({ event, payload, by }); };
approvalCards.resolveUserLabel = async (id) => NAMES[String(id)] || String(id);
contactsRepository.getAll = async () => existingContacts;
contactsRepository.append = async (c) => { const row = { ...c, contact_id: `CON-${contactsAdded.length + 1}` }; contactsAdded.push(row); return row; };
contactLinksRepository.append = async (l) => { linksAdded.push(l); return { ...l, link_id: 'CL-1' }; };
crmService.addCustomer = async (c) => { const customer = { ...c, customer_id: 'AFP-C-1' }; customersAdded.push(customer); return { status: 'created', customer }; };
customerEntity.resolve = async () => null;
test.after(() => { settingsRepository.getAll = realGetAll; settingsRepository.getAllStrict = realGetAllStrict; settingsRepository.getAllFresh = realGetAllFresh; gate.forceDays(null); });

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
  linksAdded = [];
  customersAdded = [];
  existingContacts = [];
  gate._reset();
  gate.forceDays(null);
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
const confirmCards = (bot, from = 0) => sends(bot, from).filter((c) => /^⚠️ (This request is \d+ days? old|The date of this request (cannot be read|is in the future))/.test(String(c.args.text)));
const edits = (bot, from = 0, msgId) => bot.calls.slice(from).filter((c) => c.method === 'editMessageText' && (msgId === undefined || c.args.opts.message_id === msgId));
const wipes = (bot, from = 0) => bot.calls.slice(from).filter((c) => c.method === 'editMessageReplyMarkup').map((c) => c.args.opts.message_id);

/** A bot that refuses what Telegram refuses (bad Markdown, 4,096 characters, 64-byte callback data). */
const newBot = () => telegramMarkdown.strict(createFakeBot());

/** The request's own card as Telegram hands it back under a reply: its decision buttons. */
const ownCard = (id, msgId, uid, buttons) => ({
  message_id: msgId, chat: { id: uid },
  reply_markup: { inline_keyboard: [(buttons || [`approve:${id}`, `reject:${id}`]).map((d) => ({ text: 'x', callback_data: d }))] },
});
/**
 * A tap on a button of the confirm card `confirmId`, which answers
 * `original` (the replied-to message as Telegram shows it at the tap).
 * `text` is the card's own text, as Telegram hands it back.
 */
const onConfirm = (data, uid, confirmId, original, text) => ({
  id: 'cq', data, from: { id: uid },
  message: { message_id: confirmId, chat: { id: uid }, text: text || '⚠️ This request is 157 days old', ...(original ? { reply_to_message: original } : {}) },
});

/** The text of the confirm card last sent to `uid`, as Telegram hands it back on a tap. */
const cardTextOf = (bot, uid, from = 0) => {
  const mine = confirmCards(bot, from).filter((c) => String(c.args.chatId) === String(uid));
  return mine.length ? String(mine[mine.length - 1].args.text) : undefined;
};

test('a young request is approved at once, as before', async () => {
  reset([warehouse(R1, daysAgo(2))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(confirmCards(bot).length, 0, 'no confirm card');
  assert.deepEqual(settingsWrites.map((w) => w[0]), ['WAREHOUSE_LIST']);
});

test('the limit itself: 13 days passes, 14 days asks', async () => {
  reset([warehouse(R1, daysAgo(13)), warehouse(R2, daysAgo(14), KRISHNA, 'Chinos')]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'approved');
  await controller.handleCallbackQuery(bot, cb(`approve:${R2}`, MUSA, 10));
  assert.equal(statusOf(R2), 'pending');
  assert.equal(confirmCards(bot)[0].args.text.split('\n')[0], '⚠️ This request is 14 days old');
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
  assert.equal(cards[0].args.opts.parse_mode, undefined, 'plain text');
  assert.equal(cards[0].args.opts.reply_to_message_id, 9, 'a reply to the card that was tapped');
  const kb = cards[0].args.opts.reply_markup.inline_keyboard;
  assert.deepEqual(kb.map((r) => r.map((b) => `${b.text}|${b.callback_data}`)), [
    [`✅ Approve anyway|apg:oy:${R1}`, `❌ Reject|apg:on:${R1}`],
  ], 'exactly the two buttons, no footer row');
  assert.deepEqual(toasts(bot), ['This request is 157 days old. Confirm on the card below.']);
  assert.equal(sends(bot).length, 1, 'and nothing else is sent to anyone');
});

test('✅ Approve anyway approves through the ordinary handler, seals the request\'s own card and closes the confirm card', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  const confirmId = 1001; // the fake bot numbers its first message 1001
  const text = cardTextOf(bot, MUSA);
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, confirmId, ownCard(R1, 9, MUSA), text));

  assert.equal(statusOf(R1), 'approved');
  assert.equal(rowOf(R1)[7], 'Musa', 'the approver is stamped');
  assert.deepEqual(settingsWrites.map((w) => w[0]), ['WAREHOUSE_LIST'], 'carried out once');
  assert.equal(confirmCards(bot, from).length, 0, 'not asked a second time');
  assert.ok(wipes(bot, from).includes(9), 'the request\'s own card lost its buttons');
  const closed = edits(bot, from, confirmId);
  assert.equal(closed.length, 1, 'the confirm card is closed once');
  assert.equal(closed[0].args.text, `${text}\n\n✅ You answered: approve anyway`);
  assert.deepEqual(closed[0].args.opts.reply_markup, { inline_keyboard: [] });
  assert.equal(closed[0].args.opts.parse_mode, undefined);
  assert.ok(bot.calls.indexOf(closed[0]) < bot.calls.findIndex((c, i) => i >= from && c.method === 'editMessageReplyMarkup'),
    'closed before the handler runs');
  assert.ok(textsTo(bot, KRISHNA, from).some((t) => t.startsWith('✅ Approved · 1 of 1')), 'the requester is told');
  assert.ok(textsTo(bot, MUSA, from).some((t) => t.includes('approved by Musa')), 'the approver gets the usual reply');
});

test('✅ Approve anyway when the request\'s own card is gone: the confirm card stands in for it', async () => {
  reset([warehouse(R1, daysAgo(40))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  const text = cardTextOf(bot, MUSA);
  let from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, null, text));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(edits(bot, from, 1001)[0].args.text, `${text}\n\n✅ You answered: approve anyway`);
  assert.ok(!wipes(bot, from).includes(9), 'a card that is gone is not touched');

  // the tapped message has since become something else (the menu): left alone
  reset([warehouse(R1, daysAgo(40))]);
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1002, ownCard(R1, 9, MUSA, ['act:__back__', 'abx:back']), text));
  assert.equal(statusOf(R1), 'approved');
  assert.ok(!wipes(bot, from).includes(9), 'the menu keeps its buttons');
});

test('❌ Reject on the confirm card rejects through the ordinary handler', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  const text = cardTextOf(bot, MUSA);
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:on:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA), text));
  assert.equal(statusOf(R1), 'rejected');
  assert.deepEqual(settingsWrites, [], 'nothing was carried out');
  assert.ok(wipes(bot, from).includes(9), 'the request\'s own card lost its buttons');
  assert.equal(edits(bot, from, 1001)[0].args.text, `${text}\n\n❌ You answered: reject`);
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
  await controller.handleCallbackQuery(bot, onConfirm(`apg:on:${R1}`, ABDUL, 1001, ownCard(R1, 9, ABDUL)));
  assert.equal(statusOf(R1), 'pending', 'nor reject through it');
});

test('the confirm button cannot approve the admin\'s own old request either', async () => {
  reset([warehouse(R1, daysAgo(157), MUSA)]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'pending');
  assert.match(toasts(bot).join('|'), /You cannot approve your own request/);
});

test('a request that cannot be read approves nothing, old or young, and says to try again', async () => {
  const realGet = approvalQueueRepository.getByRequestId;
  const realPending = approvalQueueRepository.getAllPending;
  try {
    for (const age of [2, 157]) {
      reset([warehouse(R1, daysAgo(age))]);
      const before = JSON.stringify(fake._store.get('ApprovalQueue'));
      let reads = 0;
      approvalQueueRepository.getByRequestId = async () => { reads += 1; throw new Error('Quota exceeded'); };
      approvalQueueRepository.getAllPending = async () => { reads += 1; throw new Error('Quota exceeded'); };
      const bot = newBot();
      await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
      approvalQueueRepository.getByRequestId = realGet;
      approvalQueueRepository.getAllPending = realPending;
      assert.equal(reads, 2, 'both reads were tried');
      assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before, `nothing written (${age}d)`);
      assert.deepEqual(settingsWrites, [], 'nothing carried out');
      assert.deepEqual(wipes(bot), [], 'the card keeps its buttons');
      assert.equal(sends(bot).length, 0);
      const alert = bot.calls.find((c) => c.method === 'answerCallbackQuery');
      assert.deepEqual(alert.args.opts, {
        text: 'Could not read this request just now. Nothing was approved. Tap ✅ Approve again in a moment.', show_alert: true,
      });
    }

    // one read failing is not "unreadable": the second finds the row and the rule applies as ever
    reset([warehouse(R1, daysAgo(157))]);
    approvalQueueRepository.getByRequestId = async () => { throw new Error('Quota exceeded'); };
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
    approvalQueueRepository.getByRequestId = realGet;
    assert.equal(statusOf(R1), 'pending');
    assert.equal(confirmCards(bot).length, 1, 'found by the second read, and asked about');

    // a request that is simply not there is not "unreadable" either
    reset([]);
    const bot2 = newBot();
    await controller.handleCallbackQuery(bot2, cb(`approve:${R1}`, MUSA, 9));
    assert.ok(!toasts(bot2).some((t) => /Could not read this request/.test(t)));
  } finally {
    approvalQueueRepository.getByRequestId = realGet;
    approvalQueueRepository.getAllPending = realPending;
  }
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

test('an answer already given carries the approval through a later re-entry of the handler; after the hour it is asked again', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  gate.confirm(MUSA, R1); // what ✅ Approve anyway records
  let bot = newBot();
  // a step chip (paying account, typed amount, typed rate) re-enters the handler like this
  await approvalEvents.handleApprovalCallback(bot, cb(`approve:${R1}`, MUSA, 9), 'approve', { payFromKey: undefined });
  assert.equal(statusOf(R1), 'approved');
  assert.equal(confirmCards(bot).length, 0);

  reset([warehouse(R1, daysAgo(157))]);
  gate.confirm(MUSA, R1, Date.now() - gate._internals.CONFIRM_TTL_MS - 1000); // an answer of more than an hour ago
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending');
  assert.equal(confirmCards(bot).length, 1, 'asked again');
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

test('🛂 inbox: a request that cannot be read keeps its card for another try', async () => {
  reset([warehouse(R1, daysAgo(3))]);
  const bot = newBot();
  await inboxFlow.start(bot, MUSA, MUSA, null);
  await controller.handleCallbackQuery(bot, cb('abx:cat:warehouse', MUSA, sessionStore.get(MUSA).flowMessageId));
  await controller.handleCallbackQuery(bot, cb('abx:i:0', MUSA, sessionStore.get(MUSA).flowMessageId));
  const inboxCard = sessionStore.get(MUSA).flowMessageId;
  const realGet = approvalQueueRepository.getByRequestId;
  const realPending = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getByRequestId = async () => { throw new Error('Quota exceeded'); };
  approvalQueueRepository.getAllPending = async () => { throw new Error('Quota exceeded'); };
  const from = bot.calls.length;
  try {
    await controller.handleCallbackQuery(bot, cb(`abx:ok:${R1}`, MUSA, inboxCard));
  } finally {
    approvalQueueRepository.getByRequestId = realGet;
    approvalQueueRepository.getAllPending = realPending;
  }
  assert.equal(statusOf(R1), 'pending');
  assert.ok(toasts(bot, from).some((t) => /Could not read this request just now/.test(t)));
  assert.ok(!bot.calls.slice(from).some((c) => /still pending/.test(String(c.args.text || ''))), 'no "still pending" line: nothing was decided');
  assert.equal(sessionStore.get(MUSA).flowMessageId, inboxCard, 'the inbox is still on that card');
  // the next tap, with the sheet readable again, approves
  await controller.handleCallbackQuery(bot, cb(`abx:ok:${R1}`, MUSA, inboxCard));
  assert.equal(statusOf(R1), 'approved');
  sessionStore.clear(MUSA);
});

const PERSON = { action: 'add_contact', name: 'Amib International', type: 'customer', phone: '+2348062562752', address: 'Kano', notes: '', category: 'Retail', credit_limit: 0, payment_terms: 'COD' };
const triageCard = (id, msgId, uid) => ownCard(id, msgId, uid, [`ctg:${id}:c`, `ctg:${id}:p`, `ctg:${id}:n`, `reject:${id}`]);

test('a routing chip on an old person request writes nothing before the answer, and the answer keeps the choice (📒 Contact)', async () => {
  reset([queued(R1, ABDUL, PERSON, daysAgo(184))]);
  const before = JSON.stringify(fake._store.get('ApprovalQueue'));
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:p`, MUSA, 9)); // 📒 Contact
  assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before, 'the routing is NOT on the row: not one cell changed');
  assert.deepEqual(contactsAdded, []);
  const card = confirmCards(bot)[0];
  assert.deepEqual(card.args.text.split('\n').slice(0, 1), ['⚠️ This request is 184 days old']);
  assert.equal(card.args.text.split('\n')[3], 'You chose: 📒 Contact');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:p`);
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][1].callback_data, `apg:on:${R1}`);

  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:p`, MUSA, 1001, triageCard(R1, 9, MUSA), card.args.text));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(jsonOf(R1).destination, 'contact', 'filed as the admin chose');
  assert.equal(contactsAdded.length, 1, 'the contact was created once');
  assert.deepEqual(customersAdded, [], 'and no customer');
});

test('🛒 Customer on an old person request: asked first, then the customer and its node are created once', async () => {
  reset([queued(R1, ABDUL, PERSON, daysAgo(184))]);
  const before = JSON.stringify(fake._store.get('ApprovalQueue'));
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:c`, MUSA, 9));
  assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before);
  assert.deepEqual(customersAdded, []);
  const card = confirmCards(bot)[0];
  assert.equal(card.args.text.split('\n')[3], 'You chose: 🛒 Customer');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:c`);
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:c`, MUSA, 1001, triageCard(R1, 9, MUSA), card.args.text));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(jsonOf(R1).destination, 'customer');
  assert.equal(customersAdded.length, 1);
  assert.equal(contactsAdded.length, 1, 'the network node, bound to the customer');
  assert.equal(confirmCards(bot).length, 1, 'asked once in all');
});

test('🕸 Network on an old person request: the place picked is kept across the question', async () => {
  reset([queued(R1, ABDUL, { ...PERSON, type: 'other' }, daysAgo(184))]);
  existingContacts = [{ contact_id: 'CON-B1', name: 'KARIBULLAH', type: 'customer', customer_id: 'AFP-C-7', status: 'active' }];
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:n`, MUSA, 9));    // the picker: not an approval, never asked about
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:b:0`, MUSA, 9));  // KARIBULLAH
  assert.equal(confirmCards(bot).length, 0, 'choosing a place is not approving');
  const before = JSON.stringify(fake._store.get('ApprovalQueue'));
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:ok`, MUSA, 9));   // ✅ Place & approve
  assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before, 'nothing written');
  assert.deepEqual(linksAdded, []);
  const card = confirmCards(bot)[0];
  assert.equal(card.args.text.split('\n')[3], 'You chose: 🕸 Network');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:ok`);

  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:ok`, MUSA, 1001,
    ownCard(R1, 9, MUSA, [`ctg:${R1}:ok`, `ctg:${R1}:n`]), card.args.text));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(jsonOf(R1).destination, 'network');
  assert.equal(jsonOf(R1).boss_contact_id, 'CON-B1', 'under the buyer picked before the question');
  assert.equal(linksAdded.length, 1, 'the edge was created once');
});

test('❌ Reject on the confirm card of a routing chip rejects, and files the person nowhere', async () => {
  reset([queued(R1, ABDUL, PERSON, daysAgo(184))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:c`, MUSA, 9));
  await controller.handleCallbackQuery(bot, onConfirm(`apg:on:${R1}`, MUSA, 1001, triageCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'rejected');
  assert.ok(!jsonOf(R1).destination, 'no routing on the row');
  assert.deepEqual(customersAdded, []);
  assert.deepEqual(contactsAdded, []);
});

test('an admin\'s own customer entry (one admin is enough): asked before the routing is saved, like anyone else\'s', async () => {
  reset([queued(R1, MUSA, PERSON, daysAgo(30))], { ADD_CUSTOMER_APPROVALS: '1' });
  const before = JSON.stringify(fake._store.get('ApprovalQueue'));
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:c`, MUSA, 9));
  assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before, 'not one cell changed: nothing was saved and taken off again');
  assert.deepEqual(customersAdded, []);
  const card = confirmCards(bot)[0];
  assert.ok(card, 'asked (the admin may approve this one)');
  assert.equal(card.args.text.split('\n')[3], 'You chose: 🛒 Customer');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:c`);

  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:c`, MUSA, 1001, triageCard(R1, 9, MUSA), card.args.text));
  assert.equal(statusOf(R1), 'approved');
  assert.equal(jsonOf(R1).destination, 'customer');
  assert.equal(customersAdded.length, 1);
});

test('the backstop: should the handler ask after a routing was saved, the routing comes off the row again', async () => {
  // The chips ask first only where they expect the handler to let the tap
  // through. Here the two disagree (the first reading says no, the handler's
  // own says yes): the routing is saved, the handler asks, and it is undone.
  reset([queued(R1, MUSA, PERSON, daysAgo(30))], { ADD_CUSTOMER_APPROVALS: '1' });
  const customerApprovals = require(path.join(SRC, 'services/customerApprovals'));
  const real = customerApprovals.ownApprovalAllowed;
  let calls = 0;
  customerApprovals.ownApprovalAllowed = async (aj) => { calls += 1; return calls === 1 ? false : real(aj); };
  try {
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:c`, MUSA, 9));
    assert.ok(calls >= 2, 'the chip asked, then the handler');
    assert.equal(statusOf(R1), 'pending');
    assert.ok(!jsonOf(R1).destination, 'the routing is off the row again: the next plain Approve files the person as requested');
    assert.deepEqual(customersAdded, []);
    assert.equal(confirmCards(bot).length, 1, 'asked, by the handler');
  } finally {
    customerApprovals.ownApprovalAllowed = real;
  }
});

test('the backstop keeps the place picked in the network: ✅ Approve anyway files the person under it', async () => {
  // As above (the chip's first reading says no, the handler's own says yes),
  // on 🕸 Network: the routing is saved, the handler asks, the routing is
  // undone, and the buyer that was picked must still be known at the answer.
  reset([queued(R1, MUSA, { ...PERSON, type: 'other' }, daysAgo(30))], { ADD_CUSTOMER_APPROVALS: '1' });
  existingContacts = [{ contact_id: 'CON-B1', name: 'KARIBULLAH', type: 'customer', customer_id: 'AFP-C-7', status: 'active' }];
  const customerApprovals = require(path.join(SRC, 'services/customerApprovals'));
  const real = customerApprovals.ownApprovalAllowed;
  let calls = 0;
  customerApprovals.ownApprovalAllowed = async () => { calls += 1; return calls !== 1; };
  try {
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:n`, MUSA, 9));
    await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:b:0`, MUSA, 9));  // KARIBULLAH
    await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:ok`, MUSA, 9));   // ✅ Place & approve
    assert.equal(statusOf(R1), 'pending');
    assert.ok(!jsonOf(R1).destination && !jsonOf(R1).boss_contact_id, 'the routing is off the row again');
    const card = confirmCards(bot)[0];
    assert.ok(card, 'asked, by the handler');
    assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:ok`);

    const from = bot.calls.length;
    await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:ok`, MUSA, 1001,
      ownCard(R1, 9, MUSA, [`ctg:${R1}:ok`, `ctg:${R1}:n`]), card.args.text));
    assert.equal(statusOf(R1), 'approved', 'approved at the answer, not sent back to the picker');
    assert.equal(jsonOf(R1).destination, 'network');
    assert.equal(jsonOf(R1).boss_contact_id, 'CON-B1', 'under the buyer picked before the question');
    assert.equal(linksAdded.length, 1);
    assert.equal(edits(bot, from).filter((c) => /Where in the network\?/.test(String(c.args.text))).length, 0, 'the picker is not drawn again');
  } finally {
    customerApprovals.ownApprovalAllowed = real;
  }
});

test('the only admin\'s own old request on a routing chip: asked before anything is saved', async () => {
  const config = require(path.join(SRC, 'config'));
  const auth = require(path.join(SRC, 'middlewares/auth'));
  const realIds = config.access.adminIds;
  const realSnap = auth._internals.snapshotAdmins;
  config.access.adminIds = [MUSA];
  auth._internals.snapshotAdmins = () => [];
  try {
    reset([queued(R1, MUSA, { ...PERSON, type: 'other' }, daysAgo(30))]);
    const before = JSON.stringify(fake._store.get('ApprovalQueue'));
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:p`, MUSA, 9));
    assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before, 'nothing saved before the answer');
    assert.equal(confirmCards(bot).length, 1);
  } finally {
    config.access.adminIds = realIds;
    auth._internals.snapshotAdmins = realSnap;
  }
});

test('an admin\'s own old request of another kind is refused on a routing chip before any question', async () => {
  reset([queued(R1, MUSA, { ...PERSON, type: 'other' }, daysAgo(30))], { ADD_CUSTOMER_APPROVALS: '1' });
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:p`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending');
  assert.match(toasts(bot).join('|'), /You cannot approve your own request/);
  assert.equal(confirmCards(bot).length, 0, 'refused, never asked');
  assert.ok(!jsonOf(R1).destination, 'and the routing is undone');
});

test('a routing chip on an OLD person request that was decided meanwhile says so and is never asked about', async () => {
  reset([queued(R1, ABDUL, PERSON, daysAgo(184), 'approved', 'Office')]);
  const before = JSON.stringify(fake._store.get('ApprovalQueue'));
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`ctg:${R1}:c`, MUSA, 9));
  assert.equal(confirmCards(bot).length, 0);
  assert.deepEqual(toasts(bot), ['Already resolved — nothing to do.']);
  assert.equal(JSON.stringify(fake._store.get('ApprovalQueue')), before);
});

const INV_HEADERS = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];

test('a sale wizard picked up again on an old request asks first; the answer starts the wizard', async () => {
  const sale = { action: 'sale_bundle', customer: 'OKSON', salesDate: '2026-08-04', warehouse: 'IDUMOTA', items: [{ packageNo: '516', type: 'package', warehouse: 'IDUMOTA' }] };
  reset([queued(R1, ABDUL, sale, daysAgo(120))]);
  fake._store.set('Inventory', [INV_HEADERS,
    ['516', '', '', '9006', '01', '1', '30', 'available', 'IDUMOTA', '0', '2026-07-01', '', '', '', '', '', 'fabric', 'UID-516-1', '2026-07-01', '', '', 'Jul26', '']]);
  if (typeof inventoryRepository.invalidateCache === 'function') inventoryRepository.invalidateCache();
  const bot = newBot();
  // a chip of a wizard card from before a restart: no wizard is in memory
  await controller.handleCallbackQuery(bot, cb(`enr:q:${R1}:cust:all:0`, MUSA, 9));
  assert.equal(confirmCards(bot).length, 1, 'the question comes before the wizard');
  assert.equal(sends(bot).length, 1, 'and nothing else is drawn');
  assert.equal(edits(bot).length, 0);
  assert.deepEqual(toasts(bot), ['This request is 120 days old. Confirm on the card below.'], 'never "Resuming…"');
  assert.equal(statusOf(R1), 'pending');
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA, [`enr:q:${R1}:cust:all:0`])));
  assert.equal(confirmCards(bot, from).length, 0, 'answered: not asked again');
  const drawn = bot.calls.slice(from).filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).map((c) => String(c.args.text));
  assert.ok(drawn.some((t) => t.startsWith('📋 *Confirm sale — R-1111*')), `the wizard is on screen, got: ${drawn.join(' | ').slice(0, 300)}`);
  assert.equal(statusOf(R1), 'pending', 'the wizard approves at its end, as ever');
  fake._store.delete('Inventory');
  if (typeof inventoryRepository.invalidateCache === 'function') inventoryRepository.invalidateCache();
});

test('a wizard chip of an OLD sale that was decided meanwhile says so and is never asked about', async () => {
  const sale = { action: 'sale_bundle', customer: 'OKSON', salesDate: '2026-08-04', warehouse: 'IDUMOTA', items: [{ packageNo: '516', type: 'package', warehouse: 'IDUMOTA' }] };
  // R2: the test above left its wizard for R1 in memory, and this one is about a chip with none
  reset([queued(R2, ABDUL, sale, daysAgo(120), 'approved', 'Office')]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`enr:q:${R2}:cust:all:0`, MUSA, 9));
  assert.equal(confirmCards(bot).length, 0);
  assert.deepEqual(toasts(bot), ['That request is no longer open.']);
  assert.equal(sends(bot).length, 0, 'no wizard either');
});

const SUPPLY = {
  action: 'supply_request', stage: 'admin_review', warehouse: 'IDUMOTA', productType: 'fabric',
  cart: [{ design: '44200', shade: 'BLACK', shadeName: '', quantity: 3 }], customer: 'Ketu madam',
  salesperson: 'Office', paymentMode: 'Zenith', salesDate: '2026-09-11',
};
const pickerMsg = (id, msgId, uid, withButtons) => ({
  message_id: msgId, chat: { id: uid },
  ...(withButtons ? { reply_markup: { inline_keyboard: [[{ text: '🧑 Bello', callback_data: `srf_assign:${id}|${BELLO}` }]] } } : {}),
});

test('the supplier picker of an old supply request asks before it assigns, and the question is the tap\'s one answer', async () => {
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
  const bot = newBot();
  // a picker card that has sat in the chat: its pick is the admin's approval
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  assert.equal(jsonOf(R1).stage, 'admin_review', 'nothing was assigned');
  assert.equal(jsonOf(R1).assignedDispatch, undefined);
  assert.deepEqual(textsTo(bot, BELLO), [], 'the supplier is sent nothing');
  const card = confirmCards(bot)[0];
  assert.ok(card, 'asked');
  assert.equal(card.args.text.split('\n')[0], '⚠️ This request is 50 days old');
  assert.equal(card.args.text.split('\n')[3], 'You chose: 🧑 Bello', 'the card names the person who was picked');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:s${BELLO}`, 'and its button carries them');
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][1].callback_data, `apg:on:${R1}`);
  assert.equal(card.args.opts.reply_to_message_id, 30, 'the card answers the picker');
  // Telegram shows only the FIRST answer to a tap: it must be the question's
  assert.deepEqual(toasts(bot), ['This request is 50 days old. Confirm on the card below.'], 'never "Assigning..."');
  assert.deepEqual(wipes(bot), [], 'the picker keeps its buttons while the question is open');

  // ✅ Approve anyway: the person who was picked is assigned, through the picker's own handler
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:s${BELLO}`, MUSA, 1001, pickerMsg(R1, 30, MUSA, true), card.args.text));
  assert.equal(confirmCards(bot, from).length, 0, 'answered: not asked again');
  assert.equal(jsonOf(R1).stage, 'dispatch_acceptance');
  assert.equal(jsonOf(R1).assignedDispatch.user_id, BELLO);
  assert.equal(jsonOf(R1).approvedByAdmin.user_id, MUSA);
  assert.equal(textsTo(bot, BELLO, from).length, 1, 'the supplier gets the Accept card, once');
  assert.equal(toasts(bot, from)[0], 'Assigning...');
  assert.ok(wipes(bot, from).includes(30), 'and the picker is sealed now');
  assert.equal(sends(bot, from).filter((c) => /Assign to a warehouse boy/.test(String(c.args.text))).length, 0, 'no second picker');
});

const AMINU = '4545';
const withAminu = async (fn) => {
  USERS.push({ user_id: AMINU, name: 'Aminu', role: 'employee', departments: ['Dispatch'], department: 'Dispatch', warehouses: ['IDUMOTA'], status: 'active' });
  try { await fn(); } finally { USERS.splice(USERS.findIndex((u) => u.user_id === AMINU), 1); }
};

test('✅ Approve anyway after a pick assigns the person who was PICKED, not the one the request names', async () => {
  // the row names Aminu (✎ Assign someone else, or a person active again); the admin tapped Bello
  await withAminu(async () => {
    reset([queued(R1, ABDUL, { ...SUPPLY, requestedAssignee: { user_id: AMINU, name: 'Aminu' } }, daysAgo(50))]);
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
    const card = confirmCards(bot)[0];
    const from = bot.calls.length;
    await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:s${BELLO}`, MUSA, 1001, pickerMsg(R1, 30, MUSA, true), card.args.text));
    assert.equal(jsonOf(R1).assignedDispatch.user_id, BELLO, 'the admin\'s own pick');
    assert.deepEqual(textsTo(bot, AMINU, from), [], 'the named person is sent nothing');
    assert.equal(textsTo(bot, BELLO, from).length, 1);
  });
});

test('two picks on one picker draw two cards, each naming its person; the answer assigns the person of the card that was answered', async () => {
  await withAminu(async () => {
    reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
    await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${AMINU}`, MUSA, 30)); // changed his mind, or a slip
    const cards = confirmCards(bot);
    assert.equal(cards.length, 2);
    assert.deepEqual(cards.map((c) => c.args.text.split('\n')[3]), ['You chose: 🧑 Bello', 'You chose: 🧑 Aminu']);
    assert.deepEqual(cards.map((c) => c.args.opts.reply_markup.inline_keyboard[0][0].callback_data),
      [`apg:oy:${R1}:s${BELLO}`, `apg:oy:${R1}:s${AMINU}`]);
    // he answers the FIRST card, the one that says Bello
    const from = bot.calls.length;
    await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:s${BELLO}`, MUSA, 1001, pickerMsg(R1, 30, MUSA, true), cards[0].args.text));
    assert.equal(jsonOf(R1).assignedDispatch.user_id, BELLO, 'Bello, as that card says');
    assert.deepEqual(textsTo(bot, AMINU, from), []);
    // the other card, answered afterwards, re-assigns nobody
    const from2 = bot.calls.length;
    await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:s${AMINU}`, MUSA, 1002, pickerMsg(R1, 30, MUSA, false), cards[1].args.text));
    assert.equal(jsonOf(R1).assignedDispatch.user_id, BELLO);
    assert.ok(textsTo(bot, MUSA, from2).some((t) => /Already assigned to Bello/.test(t)));
    assert.deepEqual(textsTo(bot, AMINU, from2), []);
  });
});

test('a plain Approve asked about, then a pick: the plain card\'s answer does not assign the person who was picked', async () => {
  await withAminu(async () => {
    reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));               // card 1: the request's own card
    await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));  // card 2: a pick on an older picker
    const cards = confirmCards(bot);
    assert.equal(cards.length, 2);
    assert.equal(cards[0].args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}`, 'the plain card carries nobody');
    assert.equal(cards[0].args.text.split('\n').length, 3, 'and names nobody');
    const from = bot.calls.length;
    await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA), cards[0].args.text));
    assert.equal(jsonOf(R1).assignedDispatch, undefined, 'nobody is assigned by the plain card');
    assert.ok(sends(bot, from).some((c) => /Assign to a warehouse boy/.test(String(c.args.text))), 'the ordinary approval draws its picker');
    assert.deepEqual(textsTo(bot, BELLO, from), []);
  });
});

test('❌ Reject on the confirm card of a pick rejects the request and assigns nobody', async () => {
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  const card = confirmCards(bot)[0];
  const from = bot.calls.length;
  await controller.handleCallbackQuery(bot, onConfirm(`apg:on:${R1}`, MUSA, 1001, pickerMsg(R1, 30, MUSA, true), card.args.text));
  assert.equal(statusOf(R1), 'rejected');
  assert.equal(jsonOf(R1).assignedDispatch, undefined, 'the person who was picked is not assigned');
  assert.notEqual(jsonOf(R1).stage, 'dispatch_acceptance');
  assert.deepEqual(textsTo(bot, BELLO, from), [], 'and is sent nothing');

  // a Reject that carries a pick (no card of the bot's has one) is a Reject all the same
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
  const bot2 = newBot();
  await controller.handleCallbackQuery(bot2, onConfirm(`apg:on:${R1}:s${BELLO}`, MUSA, 1001, pickerMsg(R1, 30, MUSA, true)));
  assert.equal(statusOf(R1), 'rejected');
  assert.equal(jsonOf(R1).assignedDispatch, undefined);
  assert.deepEqual(textsTo(bot2, BELLO), []);
});

test('the pick rides the card\'s own button: it is taken after a restart and after the hour, and never guessed', async () => {
  await withAminu(async () => {
    // the row names Aminu; the admin picked Bello; then the bot restarted
    reset([queued(R1, ABDUL, { ...SUPPLY, requestedAssignee: { user_id: AMINU, name: 'Aminu' } }, daysAgo(50))]);
    const bot = newBot();
    await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
    const card = confirmCards(bot)[0];
    gate._reset(); // a restart: everything the question remembered is gone
    const from = bot.calls.length;
    await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}:s${BELLO}`, MUSA, 1001, pickerMsg(R1, 30, MUSA, true), card.args.text));
    assert.equal(jsonOf(R1).assignedDispatch.user_id, BELLO, 'the person the card names, not the one the request names');
    assert.deepEqual(textsTo(bot, AMINU, from), []);
    assert.equal(confirmCards(bot, from).length, 0, 'the answer itself is the confirmation');
  });
});

test('a pick that is not a Telegram id carries no tag: the answer is a plain Approve', async () => {
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|someone`, MUSA, 30));
  const card = confirmCards(bot)[0];
  assert.equal(card.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}`);
  assert.equal(card.args.text.split('\n').length, 3, 'nobody is named');
});

test('a pick whose answer Telegram refuses (the request was read first, and the read was slow) is still taken', async () => {
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(2))]); // a young request: the pick is an ordinary one
  const bot = newBot();
  const realAnswer = bot.answerCallbackQuery;
  bot.answerCallbackQuery = async () => { throw new Error('ETELEGRAM: 400 Bad Request: query is too old and response timeout expired or query ID is invalid'); };
  try {
    await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  } finally {
    bot.answerCallbackQuery = realAnswer;
  }
  assert.equal(jsonOf(R1).stage, 'dispatch_acceptance', 'the pick is the admin\'s decision: a refused toast does not drop it');
  assert.equal(jsonOf(R1).assignedDispatch.user_id, BELLO);
  assert.equal(textsTo(bot, BELLO).length, 1);
});

test('a pick whose confirm card could not be sent: the alert is the tap\'s one answer, the picker keeps its buttons, nothing is assigned', async () => {
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(50))]);
  const bot = newBot();
  const realSend = bot.sendMessage;
  bot.sendMessage = async () => { throw new Error('ETELEGRAM: 429 Too Many Requests'); };
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  bot.sendMessage = realSend;
  assert.deepEqual(toasts(bot), ['This request is 50 days old. The confirmation could not be shown, so nothing was approved. Tap again in a moment.']);
  assert.deepEqual(wipes(bot), [], 'the picker can be tapped again');
  assert.equal(jsonOf(R1).stage, 'admin_review');
  // the next tap asks properly
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  assert.equal(confirmCards(bot).length, 1);
});

test('a stale picker of an OLD supply request says so and is never asked about', async () => {
  // somebody is assigned already
  reset([queued(R1, ABDUL, { ...SUPPLY, stage: 'dispatch_acceptance', assignedDispatch: { user_id: BELLO, name: 'Bello' } }, daysAgo(50))]);
  let bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  assert.equal(confirmCards(bot).length, 0);
  assert.ok(textsTo(bot, MUSA).some((t) => /Already assigned to Bello/.test(t)));
  assert.equal(toasts(bot)[0], 'Assigning...', 'the older answer, as before');

  // the request was decided
  reset([queued(R1, ABDUL, SUPPLY, daysAgo(50), 'rejected', 'Office')]);
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  assert.equal(confirmCards(bot).length, 0);
  assert.ok(textsTo(bot, MUSA).some((t) => /is rejected — this picker card is stale/.test(t)));

  // the request is gone
  reset([]);
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  assert.equal(confirmCards(bot).length, 0);
  assert.ok(textsTo(bot, MUSA).some((t) => /not found/.test(t)));
});

test('a re-pick after the supplier declined is not asked about: the request was approved already', async () => {
  reset([queued(R1, ABDUL, { ...SUPPLY, stage: 'admin_repick' }, daysAgo(50))]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`srf_assign:${R1}|${BELLO}`, MUSA, 30));
  assert.equal(confirmCards(bot).length, 0);
  assert.equal(jsonOf(R1).stage, 'dispatch_acceptance');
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

  reset([warehouse(R1, daysAgo(1))], { APPROVAL_OLD_DAYS: '0.5' });
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending', 'a fraction of a day is one day, never "off"');
  assert.equal(confirmCards(bot)[0].args.text.split('\n')[0], '⚠️ This request is 1 day old');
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
  assert.deepEqual(toasts(bot), ['The date of this request cannot be read. Confirm on the card below.']);
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, ownCard(R1, 9, MUSA)));
  assert.equal(statusOf(R1), 'approved', 'and the answer approves it');
});

test('a request dated in the future is asked about; one written day-first is read as the card prints it', async () => {
  const ahead = new Date(Date.now() + 40 * DAY).toISOString();
  reset([warehouse(R1, ahead)]);
  let bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending');
  assert.deepEqual(confirmCards(bot)[0].args.text.split('\n'), [
    '⚠️ The date of this request is in the future',
    'Add warehouse · Cashmere',
    `Raised by Krishna · ${fmtDate(ahead)}`,
  ]);

  // 12/06/2026 is the 12th of June (as the card prints it), never the 6th of December
  reset([warehouse(R1, '12/06/2026')]);
  bot = newBot();
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(statusOf(R1), 'pending');
  const lines = confirmCards(bot)[0].args.text.split('\n');
  assert.equal(lines[0], `⚠️ This request is ${gate.ageDaysOf('12/06/2026')} days old`);
  assert.ok(gate.ageDaysOf('12/06/2026') > 150, 'months old, not days');
  assert.equal(lines[2], 'Raised by Krishna · 12-Jun-2026');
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

test('a confirm card that could not be sent approves nothing', async () => {
  reset([warehouse(R1, daysAgo(157))]);
  const bot = newBot();
  const realSend = bot.sendMessage;
  bot.sendMessage = async () => { throw new Error('ETELEGRAM: 429 Too Many Requests'); };
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  bot.sendMessage = realSend;
  assert.equal(statusOf(R1), 'pending');
  assert.deepEqual(settingsWrites, []);
  assert.deepEqual(toasts(bot), ['This request is 157 days old. The confirmation could not be shown, so nothing was approved. Tap again in a moment.']);
  // the next tap asks properly
  await controller.handleCallbackQuery(bot, cb(`approve:${R1}`, MUSA, 9));
  assert.equal(confirmCards(bot).length, 1);
});

test('a confirm button for a request that was decided meanwhile says so and changes nothing', async () => {
  reset([queued(R1, KRISHNA, { action: 'add_warehouse', name: 'Cashmere' }, daysAgo(157), 'rejected', 'Office')]);
  const bot = newBot();
  await controller.handleCallbackQuery(bot, onConfirm(`apg:oy:${R1}`, MUSA, 1001, null));
  assert.equal(statusOf(R1), 'rejected');
  assert.match(toasts(bot).join('|'), /Already rejected/);
  assert.deepEqual(settingsWrites, []);
});

test('the two confirm buttons fit Telegram\'s 64 bytes with a real request id, with and without a routing chip or a pick', () => {
  for (const via of [undefined, 'c', 'p', 'ok', `s${BELLO}`, 's4503599627370495']) { // the last: the longest id Telegram promises
    for (const b of gate.keyboard(R1, via).inline_keyboard.flat()) {
      assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
    }
  }
  assert.equal(gate.keyboard(R1, 's4503599627370495').inline_keyboard[0][0].callback_data, `apg:oy:${R1}:s4503599627370495`, 'a sixteen-digit pick still fits');
  // a tail that would not fit is left off (the answer is then a plain Approve), and a tag that is no tag is never printed
  const long = `${R1}-${R1}`;
  assert.equal(gate.keyboard(long, `s${BELLO}`).inline_keyboard[0][0].callback_data, `apg:oy:${long}`);
  assert.equal(gate.keyboard(R1, 'sabc').inline_keyboard[0][0].callback_data, `apg:oy:${R1}`);
  assert.equal(gate.keyboard(R1, 'x').inline_keyboard[0][0].callback_data, `apg:oy:${R1}`);
  assert.equal(gate.pickTag(BELLO), `s${BELLO}`);
  assert.equal(gate.pickTag('someone'), '');
  assert.equal(gate.pickTag(''), '');
  assert.equal(gate.pickTag(null), '');
});
