'use strict';

/**
 * APR-NAME through the real controller (owner, 19-Dec-2026, on his own
 * closing cards: `✅ <a ten-digit number> · 19-Dec 09:26`).
 *
 * An admin who is in Railway ADMIN_IDS but has no row on the Users sheet
 * approves a request. Pinned:
 *  - the Approver cell (column H), the requester's closing card and the
 *    approver's own reply carry "Telegram name (number)";
 *  - with no bot bound (a script, a test) the cell holds the number, and the
 *    card built with the bot STILL finds the name (the old cache fault);
 *  - a record that was stored as a bare number is looked up again on the
 *    screens that show it: 🛂 Approvals → ✅❌ Decided, 📨 My Requests
 *    (list and status card), the 📋 Status chip, a closed transfer's card,
 *    the requester's closing and rejected cards; the sheet is not rewritten;
 *  - a name that holds a Markdown character never costs the record its card.
 *
 * Every id and name here is made up.
 */

process.env.ADMIN_IDS = '777,8794000000';
process.env.EMPLOYEE_IDS = '888';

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
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const pendingUsersRepository = require(path.join(SRC, 'repositories/pendingUsersRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const inboxFlow = require(path.join(SRC, 'flows/approvalsInboxFlow'));

const KRISHNA = '777';        // admin, on the Users sheet
const MUSA = '8794000000';    // admin by ADMIN_IDS only: no row on any sheet
const EMPLOYEE = '888';
const NAMED = `Musa K (${MUSA})`;
const REQ = '11111111-1111-4111-8111-111111111111';

const USERS = [
  { user_id: KRISHNA, name: 'Krishna', role: 'admin', departments: ['Admin'], department: 'Admin', status: 'active' },
  { user_id: EMPLOYEE, name: 'Abdul', role: 'employee', departments: ['Sales'], department: 'Sales', status: 'active' },
];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
pendingUsersRepository.getAll = async () => [];
inventoryRepository.getWarehouses = async () => ['IDUMOTA'];
const settingsWrites = [];
settingsRepository.set = async (key, value) => { settingsWrites.push([key, value]); return true; };
auditLogRepository.append = async () => {};

const QUEUE_HEADERS = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();

/** A bot whose Telegram knows the one admin the sheets do not. */
function botWithTelegram(profile = { first_name: 'Musa', last_name: 'K' }) {
  const bot = createFakeBot();
  bot.asked = [];
  bot.getChat = async (id) => {
    bot.asked.push(String(id));
    if (String(id) === MUSA) return { id: Number(MUSA), ...profile };
    throw new Error('ETELEGRAM: 400 Bad Request: chat not found');
  };
  return bot;
}

function seed(rows) {
  fake._store.set('ApprovalQueue', [[...QUEUE_HEADERS], ...rows]);
  approvalCards._resetNameCacheForTests();
  settingsWrites.length = 0;
  [KRISHNA, MUSA, EMPLOYEE].forEach((id) => sessionStore.clear(id));
}
const waiting = (by = KRISHNA) => [REQ, by, JSON.stringify({ action: 'add_warehouse', name: 'Cashmere' }),
  'New warehouse requires admin approval', 'pending', hoursAgo(2), '', ''];
const decided = (approver, status = 'approved') => [REQ, KRISHNA, JSON.stringify({ action: 'add_warehouse', name: 'Cashmere' }),
  'New warehouse requires admin approval', status, hoursAgo(30), hoursAgo(1), approver];

const queueRow = () => fake._store.get('ApprovalQueue')[1];
const textsTo = (bot, id) => bot.calls
  .filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === String(id)).map((c) => String(c.args.text));
const lastScreen = (bot, from = 0) => bot.calls.slice(from)
  .filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).map((c) => String(c.args.text)).pop() || '';

async function openDecided(bot, viewer = KRISHNA) {
  await inboxFlow.start(bot, viewer, viewer, null);
  await controller.handleCallbackQuery(bot, cb('abx:cat:decided', viewer));
  await controller.handleCallbackQuery(bot, cb('abx:i:0', viewer));
  return lastScreen(bot);
}

test.after(() => adminNotice.bind(null));

// ───────────────────────── an approval made now ─────────────────────────

test('the bot as it runs live: the cell, the requester card and the reply carry "Telegram name (number)"', async () => {
  seed([waiting()]);
  const bot = botWithTelegram();
  adminNotice.bind(bot); // server.js binds the bot at boot
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${REQ}`, MUSA, 9));
  } finally {
    adminNotice.bind(null);
  }
  assert.equal(queueRow()[4], 'approved');
  assert.equal(queueRow()[7], NAMED, 'column H names the approver, with the number beside a Telegram name');

  const reply = textsTo(bot, MUSA).find((t) => t.includes('approved'));
  assert.ok(reply && reply.includes(`approved by ${NAMED}.`), `the approver's own reply: ${reply}`);

  const card = textsTo(bot, KRISHNA).find((t) => t.startsWith('✅ Approved · 1 of 1'));
  assert.ok(card, `the closing card reached the requester: ${textsTo(bot, KRISHNA).join(' | ')}`);
  assert.match(card, new RegExp(`^✅ Musa K \\(${MUSA}\\) · \\d{2}-[A-Z][a-z]{2} \\d{2}:\\d{2}$`, 'm'), card);
  assert.ok(!new RegExp(`^✅ ${MUSA} ·`, 'm').test(card), 'never the bare number');
});

test('no bot bound: the cell holds the number, and the card built with the bot still finds the name', async () => {
  seed([waiting()]);
  const bot = botWithTelegram();
  adminNotice.bind(null);
  await controller.handleCallbackQuery(bot, cb(`approve:${REQ}`, MUSA, 9));
  assert.equal(queueRow()[4], 'approved');
  assert.equal(queueRow()[7], MUSA, 'the executor could ask nobody: the number is stamped');
  // The fault of 19-Dec: the executor's "no name" was cached and served to
  // the card built a moment later WITH the bot.
  const card = textsTo(bot, KRISHNA).find((t) => t.startsWith('✅ Approved · 1 of 1'));
  assert.ok(card, textsTo(bot, KRISHNA).join(' | '));
  assert.match(card, new RegExp(`^✅ Musa K \\(${MUSA}\\) · `, 'm'), card);
});

test('an admin who IS on the Users sheet reads as before: the name alone, Telegram never asked about them', async () => {
  seed([waiting(MUSA)]);
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${REQ}`, KRISHNA, 9));
  } finally {
    adminNotice.bind(null);
  }
  assert.equal(queueRow()[4], 'approved');
  assert.equal(queueRow()[7], 'Krishna');
  const reply = textsTo(bot, KRISHNA).find((t) => t.includes('approved'));
  assert.ok(reply && reply.includes('approved by Krishna.'), reply);
  const card = textsTo(bot, MUSA).find((t) => t.startsWith('✅ Approved · 1 of 1'));
  assert.ok(card, textsTo(bot, MUSA).join(' | '));
  assert.match(card, /^✅ Krishna · /m);
  assert.ok(!bot.asked.includes(KRISHNA), 'a person the Users sheet names is never put to Telegram');
});

test('a rejection names the rejecter the same way: the cell and the requester\'s card', async () => {
  seed([waiting()]);
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    await controller.handleCallbackQuery(bot, cb(`reject:${REQ}`, MUSA, 9));
  } finally {
    adminNotice.bind(null);
  }
  assert.equal(queueRow()[4], 'rejected');
  assert.equal(queueRow()[7], NAMED);
  const card = textsTo(bot, KRISHNA).find((t) => t.startsWith('❌ Rejected by'));
  assert.ok(card, textsTo(bot, KRISHNA).join(' | '));
  assert.ok(card.startsWith(`❌ Rejected by ${NAMED} · `), card);
});

test('two admins: the first signature is stored by name, and the closing card lists both', async () => {
  const aj = { action: 'add_bank', bank_name: 'Opay' };
  seed([[REQ, EMPLOYEE, JSON.stringify(aj), 'Bank list change requires two admins', 'pending', hoursAgo(5), '', '']]);
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${REQ}`, MUSA, 9));
    assert.equal(queueRow()[4], 'pending', 'one signature is not enough');
    const stored = JSON.parse(queueRow()[2]);
    assert.deepEqual(stored.approvals, [MUSA]);
    assert.equal(stored.signoffs[0].name, NAMED, 'the signature carries the name with the number');
    const first = textsTo(bot, EMPLOYEE).find((t) => t.startsWith('🔏 Approval 1 of 2'));
    assert.ok(first, textsTo(bot, EMPLOYEE).join(' | '));
    assert.match(first, new RegExp(`^✅ Musa K \\(${MUSA}\\) · `, 'm'), first);

    await controller.handleCallbackQuery(bot, cb(`approve:${REQ}`, KRISHNA, 10));
  } finally {
    adminNotice.bind(null);
  }
  assert.equal(queueRow()[4], 'approved');
  assert.equal(queueRow()[7], `${NAMED} + Krishna`);
  const card = textsTo(bot, EMPLOYEE).find((t) => t.startsWith('✅ Approved · 2 of 2'));
  assert.ok(card, textsTo(bot, EMPLOYEE).join(' | '));
  assert.match(card, new RegExp(`^✅ Musa K \\(${MUSA}\\) · `, 'm'), card);
  assert.match(card, /^✅ Krishna · /m);
});

// ───────────────────────── records stored as a bare number ─────────────────────────

test('🛂 Approvals → ✅❌ Decided: a record stored as a bare number names the admin', async () => {
  seed([decided(MUSA)]);
  const bot = botWithTelegram();
  const record = await openDecided(bot);
  assert.match(record, new RegExp(`✅ _Already approved by Musa K \\(${MUSA}\\) · .+ — no action needed\\._`), record);
  assert.equal(queueRow()[7], MUSA, 'the sheet is not rewritten');
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: a pair with one bare number names that part and keeps the other', async () => {
  seed([decided(`Krishna + ${MUSA}`)]);
  const bot = botWithTelegram();
  const record = await openDecided(bot);
  assert.ok(record.includes(`Already approved by Krishna + ${NAMED} · `), record);
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: a record that already carries a name reads exactly as stored', async () => {
  seed([decided('Emin')]);
  const bot = botWithTelegram();
  const record = await openDecided(bot);
  assert.match(record, /✅ _Already approved by Emin · .+ — no action needed\._/, record);
  assert.deepEqual(bot.asked, [], 'nothing is looked up for a stored name');
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: a rejected record names its rejecter too', async () => {
  seed([decided(MUSA, 'rejected')]);
  const bot = botWithTelegram();
  const record = await openDecided(bot);
  assert.match(record, new RegExp(`❌ _Already rejected by Musa K \\(${MUSA}\\) · .+ — no action needed\\._`), record);
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: a profile name that holds an underscore does not cost the record its card', async () => {
  seed([decided(MUSA)]);
  const bot = telegramMarkdown.strict(botWithTelegram({ first_name: 'Musa_K' }));
  const record = await openDecided(bot);
  assert.ok(record.includes('Already approved by Musa'), `the record was drawn: ${record}`);
  // What a person sees, read the way Telegram reads it.
  const seen = telegramMarkdown.parse(record).text;
  assert.ok(seen.includes(`✅ Already approved by Musa_K (${MUSA}) · `), seen);
  assert.ok(seen.includes('— no action needed.'), seen);
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: a stored name with a star or a bracket is printed as it is, with no backslash', async () => {
  seed([decided('Ali *Sons* [Kano]')]);
  const bot = telegramMarkdown.strict(botWithTelegram());
  const record = await openDecided(bot);
  const seen = telegramMarkdown.parse(record).text;
  assert.ok(seen.includes('✅ Already approved by Ali *Sons* [Kano] · '), seen);
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: a rejected payment\'s record names the admin who rejected it, stored as a bare number', async () => {
  const pay = { action: 'request_payment', payment_id: 'PAY-1', payee_name: 'Abdul', payee_type: 'employee', amount_ngn: 4000, account_number: '7048940378', bank: 'OPAY', reason: 'Transport' };
  seed([[REQ, KRISHNA, JSON.stringify(pay), 'Payment requires approval', 'rejected', hoursAgo(30), hoursAgo(1), MUSA]]);
  const bot = botWithTelegram();
  const record = await openDecided(bot);
  assert.ok(record.includes(`❌ Rejected by Musa K (${MUSA})`), record);
  sessionStore.clear(KRISHNA);
});

test('🛂 Decided: the finance seat who paid is not an approver, and is named plainly, as on the Paid notice', async () => {
  const pay = { action: 'request_payment', payment_id: 'PAY-1', payee_name: 'Abdul', payee_type: 'employee', amount_ngn: 4000, account_number: '7048940378', bank: 'OPAY', reason: 'Transport' };
  seed([[REQ, EMPLOYEE, JSON.stringify(pay), 'Payment requires approval', 'approved', hoursAgo(30), hoursAgo(1), 'Krishna ‖ Ajeet']]);
  const paymentRequestsRepository = require(path.join(SRC, 'repositories/paymentRequestsRepository'));
  const real = paymentRequestsRepository.findByApprovalRequestId;
  // paid by a person the sheets do not name: Telegram does
  paymentRequestsRepository.findByApprovalRequestId = async () => ({ payment_id: 'PAY-1', status: 'done', done_by: MUSA, done_at: '19-Dec-2026, 15:10' });
  try {
    const bot = botWithTelegram();
    const record = (await openDecided(bot)).replace(/\\/g, '');
    assert.ok(record.includes('💸 Paid by Musa K · 19-Dec-2026, 15:10 · PAY-1'), record);
    assert.ok(!record.includes(`Paid by Musa K (${MUSA})`), 'the number beside a name is for a record of who APPROVED');

    paymentRequestsRepository.findByApprovalRequestId = async () => ({ payment_id: 'PAY-1', status: 'declined', done_by: MUSA, decline_reason: 'Account name does not match' });
    sessionStore.clear(KRISHNA);
    const declined = (await openDecided(botWithTelegram())).replace(/\\/g, '');
    assert.ok(declined.includes('✖ Declined by Musa K · Account name does not match'), declined);
  } finally {
    paymentRequestsRepository.findByApprovalRequestId = real;
    sessionStore.clear(KRISHNA);
  }
});

test('📨 My Requests: the list row and the status card name the admin of a bare-number record', async () => {
  seed([decided(MUSA)]);
  const bot = botWithTelegram();
  await controller.handleCallbackQuery(bot, cb('myr:l:e:a:0', KRISHNA));
  const list = lastScreen(bot);
  assert.match(list, new RegExp(`✅ \\d{2}-[A-Z][a-z]{2} \\d{2}:\\d{2} · Musa K \\(${MUSA}\\)`), list);
  assert.ok(!list.includes(`· ${MUSA}`), 'never the bare number');

  await controller.handleCallbackQuery(bot, cb(`myr:o:e:a:0:${REQ}`, KRISHNA));
  const status = lastScreen(bot);
  assert.match(status, new RegExp(`^✅ Approved by Musa K \\(${MUSA}\\) · `, 'm'), status);
  assert.match(status, /^Raised by Krishna · /m);
  assert.equal(queueRow()[7], MUSA, 'the sheet is not rewritten');
});

test('📨 My Requests: eight rows decided by the same admin ask Telegram once', async () => {
  const rows = Array.from({ length: 8 }, (_, i) => [
    `1111111${i}-1111-4111-8111-111111111111`, KRISHNA, JSON.stringify({ action: 'add_warehouse', name: `Store ${i}` }),
    'r', 'approved', hoursAgo(40 + i), hoursAgo(1 + i), MUSA,
  ]);
  seed(rows);
  const bot = botWithTelegram();
  await controller.handleCallbackQuery(bot, cb('myr:l:e:a:0', KRISHNA));
  const list = lastScreen(bot);
  assert.equal((list.match(new RegExp(`Musa K \\(${MUSA}\\)`, 'g')) || []).length, 8, list);
  assert.deepEqual(bot.asked, [MUSA], 'one question for the whole page');
});

test('📋 Status chip: the same record, the same name; a stored signer number is named too', async () => {
  const aj = { action: 'add_warehouse', name: 'Cashmere', approvals: [MUSA], signoffs: [{ id: MUSA, name: MUSA, at: hoursAgo(1) }] };
  seed([[REQ, KRISHNA, JSON.stringify(aj), 'r', 'approved', hoursAgo(30), hoursAgo(1), MUSA]]);
  const bot = botWithTelegram();
  await controller.handleCallbackQuery(bot, cb(`apg:st:${REQ}`, KRISHNA));
  const status = textsTo(bot, KRISHNA).pop();
  assert.match(status, new RegExp(`^✅ Approved by Musa K \\(${MUSA}\\) · `, 'm'), status);
  assert.match(status, new RegExp(`^✅ Musa K \\(${MUSA}\\) · \\d{2}-[A-Z][a-z]{2} \\d{2}:\\d{2}$`, 'm'), status);
  assert.ok(!new RegExp(`✅ ${MUSA} ·`).test(status), 'the signer line no longer shows the bare number');
});

test('the requester\'s closing card names a first signer whose signature was stored as a bare number', async () => {
  const aj = { action: 'add_bank', bank_name: 'Opay', approvals: [MUSA], signoffs: [{ id: MUSA, name: MUSA, at: hoursAgo(3) }] };
  seed([[REQ, EMPLOYEE, JSON.stringify(aj), 'Bank list change requires two admins', 'pending', hoursAgo(5), '', '']]);
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${REQ}`, KRISHNA, 9));
  } finally {
    adminNotice.bind(null);
  }
  assert.equal(queueRow()[4], 'approved');
  const card = textsTo(bot, EMPLOYEE).find((t) => t.startsWith('✅ Approved · 2 of 2'));
  assert.ok(card, `the closing card reached the requester: ${textsTo(bot, EMPLOYEE).join(' | ')}`);
  assert.match(card, new RegExp(`^✅ Musa K \\(${MUSA}\\) · `, 'm'), card);
  assert.ok(!new RegExp(`^✅ ${MUSA} ·`, 'm').test(card), 'never the bare number');
  assert.match(card, /^✅ Krishna · /m);
  assert.equal(queueRow()[7], `${NAMED} + Krishna`, 'and the cell carries both by name');
});

test('the requester\'s rejected card names an earlier signer stored as a bare number', async () => {
  const aj = { action: 'add_bank', bank_name: 'Opay', approvals: [MUSA], signoffs: [{ id: MUSA, name: '', at: hoursAgo(3) }] };
  seed([[REQ, EMPLOYEE, JSON.stringify(aj), 'Bank list change requires two admins', 'pending', hoursAgo(5), '', '']]);
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    await controller.handleCallbackQuery(bot, cb(`reject:${REQ}`, KRISHNA, 9));
  } finally {
    adminNotice.bind(null);
  }
  assert.equal(queueRow()[4], 'rejected');
  const card = textsTo(bot, EMPLOYEE).find((t) => t.startsWith('❌ Rejected by Krishna'));
  assert.ok(card, textsTo(bot, EMPLOYEE).join(' | '));
  assert.match(card, new RegExp(`^✅ Musa K \\(${MUSA}\\) · `, 'm'), card);
});

test('a closed transfer names who closed it, stored as a bare number', async () => {
  const transferFlow = require(path.join(SRC, 'flows/transferFlow'));
  const row = {
    requestId: 'TR-20261201-001', user: KRISHNA, status: 'rejected', createdAt: hoursAgo(60), resolvedAt: hoursAgo(1), approver: MUSA,
    actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'requested', dispatcher: KRISHNA, receiver: KRISHNA, lines: [{ design: '9006', shade: '3', qty: 1 }] },
  };
  approvalCards._resetNameCacheForTests();
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    const card = await transferFlow._internals.detailCard(row);
    assert.ok(card.includes(`Closed by Musa K (${MUSA})`), card);
    assert.equal(row.approver, MUSA, 'the row handed in is not changed');
    const named = await transferFlow._internals.detailCard({ ...row, approver: 'Emin' });
    assert.ok(named.includes('Closed by Emin'), 'a stored name is shown as stored');
    telegramMarkdown.parse(card); // and Telegram accepts it
  } finally {
    adminNotice.bind(null);
  }
});

test('a transfer that is not closed is handed back untouched (no lookup)', async () => {
  const transferFlow = require(path.join(SRC, 'flows/transferFlow'));
  approvalCards._resetNameCacheForTests();
  const bot = botWithTelegram();
  adminNotice.bind(bot);
  try {
    const row = {
      requestId: 'TR-20261201-002', user: KRISHNA, status: 'pending', createdAt: hoursAgo(6), resolvedAt: '', approver: MUSA,
      actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'requested', dispatcher: KRISHNA, receiver: KRISHNA, lines: [{ design: '9006', shade: '3', qty: 1 }] },
    };
    const card = await transferFlow._internals.detailCard(row);
    assert.ok(!card.includes('Musa K'), card);
    assert.ok(!bot.asked.includes(MUSA), 'an open transfer has no closer to look up');
  } finally {
    adminNotice.bind(null);
  }
});
