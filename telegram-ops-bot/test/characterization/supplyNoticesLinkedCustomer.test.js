'use strict';
/**
 * WA-1 — the pin that must exist BEFORE `src/events/approvalEvents.js` is
 * touched for the customer's answer (spec section 9, D13 item 5).
 *
 * A supply request can send the person who raised it seven notices: Dispatch
 * confirmed, Dispatch rejected, approved and assigned, the supplier declined,
 * the supplier accepted, an admin rejected, and "something failed". Five of
 * them are pinned for a STAFF requester in `supplyDecidedGuards.test.js`.
 *
 * This file pins all seven as a LINKED CUSTOMER receives them today, for a
 * request raised from My Collection (`linkedSupplyService.raise`, the request
 * that carries the `raisedByLinked` stamp). Today the customer is told the
 * same staff-worded lines, one per stage, with the names of the staff in
 * them. The WA-1 change will route these through `customerNotices` for a
 * stamped request: this test then fails on purpose, line by line, and is
 * rewritten with the new wording in the same change.
 *
 * Nothing here is a rule. It records what IS.
 */
process.env.ADMIN_IDS = '777,778';
process.env.EMPLOYEE_IDS = '4343,4444';
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const USERS_HEADER = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'departments', 'warehouses', 'manages', 'notification_prefs'];
const userRow = (id, name, dept, whs) => [id, name, 'employee', 'Lagos', 'branch_only', 'active', '', dept, whs, '', ''];
installFakeSheets(createFakeSheets({
  Users: [
    USERS_HEADER,
    userRow('777', 'Owner', '', ''),
    userRow('778', 'Krishna', '', ''),
    userRow('4343', 'Musa', 'Dispatch', 'IDUMOTA,Lagos'),
    userRow('4444', 'Bello', 'Dispatch', 'IDUMOTA'),
  ],
}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const linkedSupplyService = require(path.join(SRC, 'services/linkedSupplyService'));
auditLogRepository.append = async () => {};

/** The linked customer: a Telegram account that is NOT staff (made-up data). */
const CUSTOMER = '9001';
const LINKED = {
  telegramId: CUSTOMER, type: 'customer', linkId: 'CUST-0007',
  linkName: 'Sample Textiles Ltd', pinnedWarehouse: 'IDUMOTA',
};
const ADMIN = '777';
const MUSA = '4343';
const LINES = [{ design: '44200', shade: 'BLACK', quantity: 3 }];

const toChat = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === String(id));
const msg = (text, uid) => ({ from: { id: uid }, chat: { id: uid }, text });
const short = (id) => `R-${String(id).replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4)}`;

function armQueue() {
  const rows = new Map();
  approvalQueueRepository.append = async (rec) => { rows.set(rec.requestId, { ...rec, status: 'pending' }); return rec; };
  approvalQueueRepository.getByRequestId = async (id) => (rows.has(id) ? JSON.parse(JSON.stringify(rows.get(id))) : null);
  approvalQueueRepository.getAllPending = async () => [...rows.values()].filter((r) => r.status === 'pending').map((r) => JSON.parse(JSON.stringify(r)));
  approvalQueueRepository.updateStatus = async (id, status) => { rows.get(id).status = status; return true; };
  approvalQueueRepository.updateActionJSON = async (id, patch) => { const r = rows.get(id); r.actionJSON = { ...r.actionJSON, ...patch }; return true; };
  return rows;
}

/** The customer taps "Request this shade" in My Collection. */
async function raise(rows, lines = LINES) {
  const bot = createFakeBot();
  const res = await linkedSupplyService.raise(bot, LINKED, lines);
  assert.equal(res.ok, true, `the request was raised (${res.reason || 'ok'})`);
  const row = rows.get(res.requestId);
  assert.equal(String(row.user), CUSTOMER, 'the queue row names the customer\'s own account as the raiser');
  assert.equal(row.actionJSON.action, 'supply_request');
  assert.equal(row.actionJSON.stage, 'dispatch_review');
  assert.deepEqual(row.actionJSON.raisedByLinked,
    { telegramId: CUSTOMER, type: 'customer', linkId: 'CUST-0007', linkName: 'Sample Textiles Ltd' },
    'the stamp the WA-1 change will decide on');
  assert.equal(toChat(bot, CUSTOMER).length, 0, 'raising sends the customer nothing through this path');
  return res.requestId;
}

/** One notice, to the customer alone, as plain text (no parse mode). */
function onlyNotice(bot, why) {
  const sent = toChat(bot, CUSTOMER);
  assert.equal(sent.length, 1, `${why}: exactly one message to the customer`);
  assert.ok(!(sent[0].args.opts && sent[0].args.opts.parse_mode), `${why}: sent with no parse mode`);
  assert.ok(!(sent[0].args.opts && sent[0].args.opts.reply_markup), `${why}: no buttons`);
  return sent[0].args.text;
}

/** Walk a fresh request to the admin stage and assign Musa. Returns the bot of the assignment. */
async function approveAndAssign(requestId) {
  await approvalQueueRepository.updateActionJSON(requestId, { stage: 'admin_review' });
  const abot = createFakeBot();
  await controller.handleCallbackQuery(abot, cb(`approve:${requestId}`, ADMIN, 60));
  // A linked customer names no supplier: the admin is shown the picker.
  const picker = toChat(abot, ADMIN).find((c) => /Assign to a warehouse boy:$/.test(c.args.text));
  assert.ok(picker, 'the admin got the supplier picker');
  assert.equal(toChat(abot, CUSTOMER).length, 0, 'the picker itself tells the customer nothing');
  const pick = createFakeBot();
  await controller.handleCallbackQuery(pick, cb(`srf_assign:${requestId}|${MUSA}`, ADMIN, 61));
  return pick;
}

test('1 of 7 — Dispatch confirmed: the customer is told who confirmed and that an admin is next', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`smc:c:${requestId}`, MUSA, 70));
  assert.equal(rows.get(requestId).actionJSON.stage, 'admin_review');
  assert.equal(onlyNotice(bot, 'Dispatch confirmed'),
    `✅ Dispatch confirmed your supply request ${short(requestId)} (by Musa). Waiting for admin approval.`);
});

test('2 of 7 — Dispatch rejected: the customer is told the typed reason and who gave it', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`smc:r:${requestId}`, MUSA, 71));
  assert.equal(toChat(bot, CUSTOMER).length, 0, 'nothing until the reason is typed');
  await controller.handleMessage(bot, msg('Not enough black in the store', MUSA));
  assert.equal(rows.get(requestId).status, 'rejected');
  assert.equal(rows.get(requestId).actionJSON.stage, 'rejected_by_dispatch');
  assert.equal(onlyNotice(bot, 'Dispatch rejected'),
    `❌ Dispatch rejected your supply request ${short(requestId)}.\n\nReason: Not enough black in the store\n\nReason given by: Musa\n\nYou can edit and resubmit if you want to retry.`);
});

test('3 of 7 — approved and assigned: the customer is told the supplier\'s name', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  const pick = await approveAndAssign(requestId);
  assert.equal(rows.get(requestId).actionJSON.stage, 'dispatch_acceptance');
  assert.equal(rows.get(requestId).status, 'pending', 'still open: it waits on the supplier');
  assert.equal(onlyNotice(pick, 'approved and assigned'),
    `✅ Your supply request ${short(requestId)} was approved and assigned to Musa.\n\n⏳ Waiting for Musa to Accept the dispatch.`);
});

test('4 of 7 — the supplier declined: the customer is told the reason and that an admin will reassign', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  await approveAndAssign(requestId);
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`srf_dec:${requestId}`, MUSA, 80));
  assert.equal(toChat(bot, CUSTOMER).length, 0, 'nothing until the reason is typed');
  await controller.handleMessage(bot, msg('Out today', MUSA));
  assert.equal(rows.get(requestId).actionJSON.stage, 'admin_repick');
  assert.equal(onlyNotice(bot, 'supplier declined'),
    `⚠️ Musa declined the dispatch assignment for ${short(requestId)}.\n\nReason: Out today\n\nAdmin will reassign shortly.`);
});

test('5 of 7 — the supplier accepted: the request closes as approved and the customer is told', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  await approveAndAssign(requestId);
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`srf_acc:${requestId}`, MUSA, 81));
  assert.equal(rows.get(requestId).status, 'approved');
  assert.equal(rows.get(requestId).actionJSON.stage, 'completed');
  assert.equal(onlyNotice(bot, 'supplier accepted'),
    `✅ Musa has accepted dispatch for your supply request ${short(requestId)}. Stock is being prepared.`);
});

test('6 of 7 — an admin rejected: the customer gets the requester\'s card, naming the admin', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  await approvalQueueRepository.updateActionJSON(requestId, { stage: 'admin_review' });
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`reject:${requestId}`, ADMIN, 62));
  assert.equal(rows.get(requestId).status, 'rejected');
  const lines = onlyNotice(bot, 'admin rejected').split('\n');
  assert.equal(lines.length, 3, `three lines: ${JSON.stringify(lines)}`);
  // Line 1 names the rejecting admin and the time (Lagos); the time itself is not pinned.
  assert.match(lines[0], /^❌ Rejected by Owner · \d{2}-[A-Z][a-z]{2} \d{2}:\d{2}$/);
  // Line 2 is the request in one line. Today it names the STORE to the customer.
  assert.equal(lines[1], 'Supply request · Sample Textiles Ltd · IDUMOTA');
  assert.equal(lines[2], `Ref ${short(requestId)}`);
});

test('7 of 7 — something failed while an admin approved: the customer gets the generic failure line, with the long id', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  await approvalQueueRepository.updateActionJSON(requestId, { stage: 'admin_review' });
  const realGetAll = usersRepository.getAll;
  usersRepository.getAll = async () => { throw new Error('simulated sheet outage'); };
  const bot = createFakeBot();
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${requestId}`, ADMIN, 63));
  } finally {
    usersRepository.getAll = realGetAll;
  }
  assert.equal(rows.get(requestId).status, 'pending', 'nothing was decided');
  assert.equal(onlyNotice(bot, 'failed'),
    `⚠️ Your request (${requestId}) encountered an error during processing. Admin has been notified. Please follow up.`);
});

test('across one whole request with one decline, the customer gets five messages: one per stage, staff names in each', async () => {
  const rows = armQueue();
  const requestId = await raise(rows);
  const heard = [];
  const step = async (run) => {
    const bot = createFakeBot();
    await run(bot);
    heard.push(...toChat(bot, CUSTOMER).map((c) => c.args.text));
  };
  await step((bot) => controller.handleCallbackQuery(bot, cb(`smc:c:${requestId}`, MUSA, 70)));
  await step((bot) => controller.handleCallbackQuery(bot, cb(`approve:${requestId}`, ADMIN, 60)));
  await step((bot) => controller.handleCallbackQuery(bot, cb(`srf_assign:${requestId}|${MUSA}`, ADMIN, 61)));
  await step(async (bot) => {
    await controller.handleCallbackQuery(bot, cb(`srf_dec:${requestId}`, MUSA, 80));
    await controller.handleMessage(bot, msg('Out today', MUSA));
  });
  await step((bot) => controller.handleCallbackQuery(bot, cb(`srf_assign:${requestId}|4444`, ADMIN, 64)));
  await step((bot) => controller.handleCallbackQuery(bot, cb(`srf_acc:${requestId}`, '4444', 82)));
  assert.equal(rows.get(requestId).status, 'approved');
  assert.deepEqual(heard.map((t) => t.split('\n')[0]), [
    `✅ Dispatch confirmed your supply request ${short(requestId)} (by Musa). Waiting for admin approval.`,
    `✅ Your supply request ${short(requestId)} was approved and assigned to Musa.`,
    `⚠️ Musa declined the dispatch assignment for ${short(requestId)}.`,
    `✅ Your supply request ${short(requestId)} was approved and assigned to Bello.`,
    `✅ Bello has accepted dispatch for your supply request ${short(requestId)}. Stock is being prepared.`,
  ], 'today: one message per stage');
  assert.ok(heard.every((t) => /Musa|Bello/.test(t)), 'today: every one of them names a member of staff');
});
