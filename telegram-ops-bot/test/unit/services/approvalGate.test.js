'use strict';
/**
 * APG-1 — the approval gate, the registry behind it and the duplicate
 * detector's registry awareness. No sheet, no network: the queue is an
 * in-memory array.
 *
 * Pinned, in the order the risks bite:
 *  - the duplicate key of a payment is account number + name + amount
 *    (owner, 11-Nov-2026); the SAME person's repeat is REFUSED while one is
 *    open and writes NOTHING (the door's own record is prepared only after
 *    the check passes); ANOTHER person's (on behalf) is raised and FLAGGED
 *    — "you don't have to refuse it on your own, but the admin will be
 *    notified";
 *  - an admin's force raises it marked ⧉ (twinOf, sentAnywayBy);
 *  - one request id is one row — a retry never runs `prepare` twice;
 *  - a type with no declared rule is never refused (flag is the default);
 *  - the valve APPROVAL_TWIN_GUARD = 0 stops the refusal;
 *  - 🔔 Remind approvers: only the requester (or an admin), only while
 *    pending, once per REQUEST_NUDGE_HOURS, only to admins who have not
 *    signed;
 *  - ⧉ Reject as duplicate stamps the reason and hands over to the ordinary
 *    reject path, and declines when the twin is gone.
 */
process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '555,556';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const approvalEvents = require(path.join(SRC, 'events/approvalEvents'));
const registry = require(path.join(SRC, 'services/approvalRegistry'));
const gate = require(path.join(SRC, 'services/approvalGate'));
const { findDuplicateGroups } = require(path.join(SRC, 'utils/duplicateApprovals'));
const { createFakeBot } = require('../../helpers/fakeBot');

let QUEUE = [];
let AUDIT = [];
let SETTINGS = {};
let NOTIFIED = [];
let REJECTED = [];
approvalQueueRepository.getAllPending = async () => QUEUE.filter((q) => q.status === 'pending');
approvalQueueRepository.getByRequestId = async (id) => QUEUE.find((q) => String(q.requestId) === String(id)) || null;
approvalQueueRepository.append = async (rec) => { QUEUE.push({ createdAt: new Date().toISOString(), ...rec }); };
approvalQueueRepository.appendOnce = async (rec) => {
  if (QUEUE.some((q) => q.requestId === rec.requestId)) return { created: false, existing: QUEUE.find((q) => q.requestId === rec.requestId) };
  QUEUE.push({ createdAt: new Date().toISOString(), ...rec });
  return { created: true, existing: null };
};
approvalQueueRepository.updateActionJSON = async (id, patch) => {
  const row = QUEUE.find((q) => q.requestId === id);
  if (row) row.actionJSON = { ...row.actionJSON, ...patch };
  return true;
};
auditLogRepository.append = async (kind, meta, by) => { AUDIT.push({ kind, meta, by }); };
settingsRepository.getAll = async () => SETTINGS;
const NAMES = { 555: 'Muhammad', 556: 'Abdul', 777: 'Musa', 888: 'Krishna', 999: 'John' };
approvalCards.resolveUserLabel = async (id) => NAMES[String(id)] || String(id);
approvalEvents.notifyAdminsApprovalRequest = async (...a) => { NOTIFIED.push(a); return { sent: 1, failed: 0 }; };
approvalEvents.handleApprovalCallback = async (bot, cq, action) => { REJECTED.push({ data: cq.data, action }); };

const PAY = { payee_name: 'Muhammad', payee_type: 'employee', amount_ngn: 70000, account_number: '7044196792', bank: 'OPAY', reason: 'Salary' };
function reset() { QUEUE = []; AUDIT = []; SETTINGS = {}; NOTIFIED = []; REJECTED = []; gate._internals.twinSources.clear(); gate._internals.recent.clear(); }
const cq = (from, data) => ({ id: 'q1', data, from: { id: Number(from) }, message: { chat: { id: Number(from) }, message_id: 9 } });

test('registry: an unknown type gets the safe default; payments declare account number + name + amount, while open, refused for the same person only', () => {
  const d = registry.entryFor('some_new_action');
  assert.deepEqual(d.twin, { key: null, policy: 'flag', scope: 'window', anyRequester: false });
  assert.equal(d.nudge, true);
  const p = registry.entryFor('request_payment');
  assert.equal(p.twin.policy, 'refuse');
  assert.equal(p.twin.scope, 'open');
  assert.equal(p.twin.anyRequester, true);
  assert.equal(p.twin.refuse, 'same_requester');
  assert.equal(registry.twinKeyOf({ action: 'request_payment', ...PAY }), 'acct:7044196792|name:muhammad|amt:70000');
  assert.equal(registry.twinKeyOf({ action: 'request_payment', ...PAY, account_number: '704-419 6792', payee_name: '  MUHAMMAD ', bank: 'Kuda' }),
    'acct:7044196792|name:muhammad|amt:70000', 'formatting never splits one account + name');
  assert.notEqual(registry.twinKeyOf({ action: 'request_payment', ...PAY, payee_name: 'Abdul' }), registry.twinKeyOf({ action: 'request_payment', ...PAY }), 'another name is another payment');
  assert.equal(registry.twinKeyOf({ action: 'request_payment', payee_name: 'x' }), null, 'a thin payload declares nothing');
  assert.equal(registry.twinKeyOf({ action: 'sale_bundle', items: [] }), null);
  assert.equal(registry.describe({ action: 'request_payment', ...PAY, reason: 'Salary · Nov-2026' }), '💳 Payment request · ₦70,000 → Muhammad · Salary · Nov-2026');
  assert.equal(registry.describe({ action: 'request_payment', payment_id: 'PAY-1' }), '💳 Payment request');
});

test('detector: two payment requests with their own payment ids ARE twins now — any requester, any gap; a different amount is not', () => {
  const row = (id, user, at, extra = {}) => ({ requestId: id, user, createdAt: at, actionJSON: { action: 'request_payment', payment_id: `PAY-${id}`, ...PAY, ...extra } });
  const groups = findDuplicateGroups([
    row('a', '555', '2026-11-10T09:04:00Z'), row('b', '555', '2026-11-10T09:04:02Z'),
    row('c', '777', '2026-11-14T12:00:00Z'), row('d', '555', '2026-11-10T09:04:00Z', { amount_ngn: 50000 }),
  ]);
  assert.deepEqual(groups.map((g) => g.map((r) => r.requestId)), [['a', 'b', 'c']]);
  // a type with no declared key keeps the window: a repeat hours later stands alone
  const sale = (id, at) => ({ requestId: id, user: '555', createdAt: at, actionJSON: { action: 'sale_bundle', items: [{ packageNo: '1' }] } });
  assert.deepEqual(findDuplicateGroups([sale('x', '2026-11-10T09:00:00Z'), sale('y', '2026-11-10T09:05:00Z'), sale('z', '2026-11-10T13:00:00Z')])
    .map((g) => g.map((r) => r.requestId)), [['x', 'y']]);
  // the signature trail and the reminders never break a match
  const s2 = { ...sale('y2', '2026-11-10T09:03:00Z') };
  s2.actionJSON = { ...s2.actionJSON, signoffs: [{ id: '777' }], nudges: [{ by: '555' }], approvals: ['777'] };
  assert.equal(findDuplicateGroups([sale('x', '2026-11-10T09:00:00Z'), s2]).length, 1);
});

test('raise: the first payment is queued once, with its audit line and the door\'s record', async () => {
  reset();
  let prepared = 0;
  const r = await gate.raise({
    userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1', riskReason: 'dual_admin_required',
    auditMeta: (aj) => ({ payment_id: aj.payment_id }),
    prepare: async () => { prepared += 1; return { payment_id: 'PAY-1' }; },
  });
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  assert.equal(prepared, 1);
  assert.equal(QUEUE.length, 1);
  assert.equal(QUEUE[0].actionJSON.action, 'request_payment');
  assert.equal(QUEUE[0].actionJSON.payment_id, 'PAY-1');
  assert.equal(QUEUE[0].user, '555');
  assert.deepEqual(AUDIT, [{ kind: 'approval_queued', meta: { requestId: 'REQ-1', action: 'request_payment', payment_id: 'PAY-1' }, by: '555' }]);
  // the same confirm again (same id) is that request — nothing runs twice
  const again = await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1', prepare: async () => { prepared += 1; return {}; } });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(prepared, 1, 'prepare is never run for a request that is already queued');
  assert.equal(QUEUE.length, 1);
});

test('raise: the SAME person\'s repeat is refused and writes nothing; ANOTHER person\'s is raised and flagged for the admin', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1' });
  let prepared = 0;
  const twin = await gate.raise({ userId: '555', action: 'request_payment', payload: { ...PAY, reason: 'salary again' }, requestId: 'REQ-2', prepare: async () => { prepared += 1; return {}; } });
  assert.equal(twin.ok, false);
  assert.equal(twin.refused, 'twin');
  assert.equal(twin.twin.requestId, 'REQ-1');
  assert.equal(twin.twin.sameRequester, true);
  assert.equal(twin.twin.state, 'pending');
  assert.equal(prepared, 0, 'a refused request never reaches the door\'s own record');
  assert.equal(QUEUE.length, 1);
  assert.equal(AUDIT.length, 1);

  // Owner, 11-Nov-2026 — raised by another person on his behalf: never
  // refused by the bot; the row says what it repeats and the admin decides.
  const onBehalf = await gate.raise({ userId: '777', action: 'request_payment', payload: PAY, requestId: 'REQ-3', prepare: async () => { prepared += 1; return { payment_id: 'PAY-3' }; } });
  assert.equal(onBehalf.ok, true);
  assert.equal(prepared, 1);
  assert.deepEqual(onBehalf.actionJSON.twinFlag, { requestId: 'REQ-1', raisedBy: '555', raisedByName: 'Muhammad', state: 'pending', kind: 'same_request' });
  assert.equal(onBehalf.actionJSON.twinOf, undefined, 'flagged is not "sent anyway"');
  assert.equal(QUEUE.length, 2);

  // a different amount, or another name on the same number, is a different payment
  const other = await gate.raise({ userId: '555', action: 'request_payment', payload: { ...PAY, amount_ngn: 20000 }, requestId: 'REQ-4' });
  assert.equal(other.ok, true);
  assert.equal(other.actionJSON.twinFlag, undefined);
  const otherName = await gate.raise({ userId: '555', action: 'request_payment', payload: { ...PAY, payee_name: 'Abdul' }, requestId: 'REQ-5' });
  assert.equal(otherName.ok, true);
  assert.equal(otherName.actionJSON.twinFlag, undefined);

  // once HIS first is decided, his next one is no longer refused — but it
  // still repeats the admin's open one, so it is flagged
  QUEUE[0].status = 'approved';
  const later = await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-6' });
  assert.equal(later.ok, true);
  assert.equal(later.actionJSON.twinFlag.requestId, 'REQ-3');
});

test('raise: a double tap is ONE request — the second tap is handed the first one\'s, whatever the type', async () => {
  reset();
  // two taps of one Submit, both past the door's session check, each with its own freshly minted id
  const [a, b] = await Promise.all([
    gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006', shade: '3', customer: 'Abba' }, requestId: 'S-1' }),
    gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006', shade: '3', customer: 'Abba' }, requestId: 'S-2' }),
  ]);
  assert.equal(QUEUE.length, 1, 'one row');
  assert.equal(AUDIT.length, 1, 'one audit line');
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.duplicate, true);
  assert.equal(b.doubleTap, true);
  assert.equal(b.requestId, 'S-1', 'the second tap carries on with the first request');

  // the door's actionJSON form is the same call
  const c = await gate.raise({ userId: '555', actionJSON: { action: 'give_sample', design: '9006', shade: '3', customer: 'Abba' } });
  assert.equal(c.doubleTap, true);
  assert.equal(QUEUE.length, 1);

  // another person, another payload, a door with its own reference, or the window over: a new request each
  assert.equal((await gate.raise({ userId: '556', action: 'give_sample', payload: { design: '9006', shade: '3', customer: 'Abba' } })).created, true);
  assert.equal((await gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006', shade: '4', customer: 'Abba' } })).created, true);
  assert.equal((await gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006', shade: '3', customer: 'Abba' }, guard: false })).created, true);
  for (const v of gate._internals.recent.values()) v.at -= 21 * 1000;
  assert.equal((await gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006', shade: '3', customer: 'Abba' } })).created, true);
  assert.equal(QUEUE.length, 5);

  // once the first is decided, the same thing asked again seconds later is a new request
  QUEUE.forEach((q) => { q.status = 'approved'; });
  assert.equal((await gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006', shade: '3', customer: 'Abba' } })).created, true);

  // the switch: 0 seconds = no merge
  reset();
  SETTINGS = { APPROVAL_DOUBLE_TAP_SECONDS: 0 };
  await gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006' } });
  await gate.raise({ userId: '555', action: 'give_sample', payload: { design: '9006' } });
  assert.equal(QUEUE.length, 2);
});

test('raise: the door may keep its own audit line, or name the event and its fields', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'edit_bale', payload: { packageNo: '6061' }, audit: false });
  assert.equal(AUDIT.length, 0);
  await gate.raise({ userId: '555', action: 'catalog_supply', payload: { design: '9037' }, auditEvent: 'catalog_supply_request', auditMeta: { design: '9037' } });
  assert.equal(AUDIT[0].kind, 'catalog_supply_request');
  assert.equal(AUDIT[0].meta.design, '9037');
  assert.equal(AUDIT[0].meta.action, 'catalog_supply');
});

test('raise: an admin may send a refused twin anyway — marked ⧉ on the row and in the audit', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1' });
  const forced = await gate.raise({ userId: '777', action: 'request_payment', payload: PAY, requestId: 'REQ-2', force: true, forcedBy: '777' });
  assert.equal(forced.ok, true);
  assert.equal(forced.actionJSON.twinOf, 'REQ-1');
  assert.equal(forced.actionJSON.sentAnywayBy, '777');
  assert.equal(AUDIT[1].meta.twinOf, 'REQ-1');
});

test('raise: a type\'s own twin source sees what the queue cannot (approved, not yet paid)', async () => {
  reset();
  gate.registerTwinSource('request_payment', async ({ payload }) => (payload.amount_ngn === 70000
    ? { requestId: 'REQ-OLD', raisedBy: '555', createdAt: '2026-11-01T08:00:00Z', state: 'approved', aj: { action: 'request_payment', ...PAY } } : null));
  const r = await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-9' });
  assert.equal(r.ok, false);
  assert.equal(r.twin.state, 'approved');
  assert.equal(r.twin.requestId, 'REQ-OLD');
  assert.equal(QUEUE.length, 0);
});

test('raise: an undeclared type is never refused, and the valve switches the refusal off', async () => {
  reset();
  const a = await gate.raise({ userId: '555', action: 'edit_bale', payload: { packageNo: '6061' }, requestId: 'E-1' });
  for (const v of gate._internals.recent.values()) v.at -= 60 * 1000; // a minute later — not a double tap
  const b = await gate.raise({ userId: '555', action: 'edit_bale', payload: { packageNo: '6061' }, requestId: 'E-2' });
  assert.equal(a.ok && b.ok, true, 'flag is the default: both queue, the admin card warns');
  assert.equal(QUEUE.length, 2);
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1' });
  SETTINGS = { APPROVAL_TWIN_GUARD: 0 };
  for (const v of gate._internals.recent.values()) v.at -= 60 * 1000; // not a double tap
  const open = await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-2' });
  assert.equal(open.ok, true, 'APPROVAL_TWIN_GUARD = 0 → nothing is refused');
  assert.equal(open.actionJSON.twinFlag.requestId, 'REQ-1', '…but it is still raised FLAGGED, so the admin can refuse it');
});

test('🔔 Remind approvers: the same card to the admins who have NOT signed, once per window, by the requester only', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1', riskReason: 'dual_admin_required' });
  QUEUE[0].createdAt = '2026-11-09T08:00:00.000Z';
  QUEUE[0].actionJSON.approvals = ['777'];
  const bot = createFakeBot();
  const t0 = Date.parse('2026-11-10T09:00:00Z');

  assert.equal((await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '556', now: t0 })).reason, 'not_yours');
  const r = await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '555', now: t0 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.reminded, ['Krishna', 'John'], 'Musa already signed');
  assert.equal(r.count, 1);
  assert.equal(NOTIFIED.length, 1);
  const [, id, label, , , excludeId, opts] = NOTIFIED[0];
  assert.equal(id, 'REQ-1');
  assert.equal(label, 'Muhammad');
  assert.equal(excludeId, undefined);
  assert.deepEqual(opts.excludeIds, ['777']);
  assert.match(opts.prependNote, /^🔔 Muhammad asks for a decision · waiting 1d · reminder 1$/);
  assert.equal(QUEUE[0].actionJSON.nudges.length, 1);
  assert.equal(QUEUE.length, 1, 'a reminder raises nothing');

  const soon = await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '555', now: t0 + 3 * 3600e3 });
  assert.equal(soon.ok, false);
  assert.equal(soon.reason, 'too_soon');
  assert.equal(soon.waitHours, 21);
  assert.equal(gate._internals.nudgeToast(soon), 'Already reminded 3h ago. You can remind again in 21h.');
  const nextDay = await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '555', now: t0 + 24 * 3600e3 });
  assert.equal(nextDay.ok, true);
  assert.equal(nextDay.count, 2);
  assert.match(NOTIFIED[1][6].prependNote, /reminder 2$/);

  SETTINGS = { REQUEST_NUDGE_HOURS: 0 };
  assert.equal((await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '555', now: t0 + 72 * 3600e3 })).reason, 'off');
  SETTINGS = {};
  QUEUE[0].actionJSON.approvals = ['777', '888', '999'];
  assert.equal((await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '555', now: t0 + 72 * 3600e3 })).reason, 'nobody');
  QUEUE[0].status = 'approved';
  assert.equal((await gate.nudge({ bot, requestId: 'REQ-1', byUserId: '555', now: t0 + 72 * 3600e3 })).reason, 'resolved');
  assert.equal((await gate.nudge({ bot, requestId: 'NOPE', byUserId: '555' })).reason, 'not_found');
});

test('🔔 the chip: a toast either way, and one line in the chat when it went out', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1' });
  const bot = createFakeBot();
  assert.equal(await gate.handleCallback(bot, cq('555', 'apg:nudge:REQ-1')), true);
  const toast = bot.calls.find((c) => c.method === 'answerCallbackQuery');
  assert.equal(toast.args.opts.text, '🔔 Reminder sent to Musa, Krishna and John.');
  const line = bot.calls.find((c) => c.method === 'sendMessage');
  assert.match(line.args.text, /^🔔 Reminder 1 sent to Musa, Krishna and John for R-REQ1\.\nYou can remind again in 24h\.$/);
  const bot2 = createFakeBot();
  await gate.handleCallback(bot2, cq('555', 'apg:nudge:REQ-1'));
  const t2 = bot2.calls.find((c) => c.method === 'answerCallbackQuery');
  assert.match(t2.args.opts.text, /^Already reminded less than an hour ago\. You can remind again in 24h\.$/);
  assert.equal(t2.args.opts.show_alert, true);
  assert.equal(bot2.calls.filter((c) => c.method === 'sendMessage').length, 0);
});

test('📋 Status: the requester (or an admin) sees where it stands; a stranger does not', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: { ...PAY, reason: 'Salary · Nov-2026' }, requestId: 'REQ-1' });
  QUEUE[0].actionJSON.signoffs = [{ id: '777', name: 'Musa', at: '2026-11-10T09:20:00Z' }];
  QUEUE[0].actionJSON.approvals = ['777'];
  const bot = createFakeBot();
  await gate.handleCallback(bot, cq('555', 'apg:st:REQ-1'));
  const card = bot.calls.find((c) => c.method === 'sendMessage');
  assert.match(card.args.text, /^📋 Request R-REQ1\n💳 Payment request · ₦70,000 → Muhammad · Salary · Nov-2026\nRaised by Muhammad · /);
  assert.match(card.args.text, /\n🛂 Waiting on approval · 1 of 2 signed\n✅ Musa · 10-Nov 10:20$/);
  const kb = card.args.opts.reply_markup.inline_keyboard.flat();
  assert.ok(kb.some((b) => b.callback_data === 'apg:nudge:REQ-1'), 'the requester can remind from here');
  const stranger = createFakeBot();
  await gate.handleCallback(stranger, cq('556', 'apg:st:REQ-1'));
  assert.equal(stranger.calls.find((c) => c.method === 'sendMessage').args.text, 'That request was not found.');
});

test('⧉ Reject as duplicate: stamps which request stays open and hands over to the ordinary reject; declines when the twin is gone', async () => {
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1' });
  QUEUE[0].createdAt = '2026-11-10T09:04:00.000Z';
  QUEUE.push({ requestId: 'REQ-2', user: '555', status: 'pending', createdAt: '2026-11-10T09:04:02.000Z', actionJSON: { action: 'request_payment', payment_id: 'PAY-2', ...PAY } });
  const bot = createFakeBot();
  await gate.handleCallback(bot, cq('555', 'apg:dup:REQ-2'));
  assert.equal(REJECTED.length, 0, 'not an admin');
  await gate.handleCallback(bot, cq('888', 'apg:dup:REQ-2'));
  assert.deepEqual(REJECTED, [{ data: 'reject:REQ-2', action: 'reject' }]);
  assert.equal(QUEUE[1].actionJSON.rejectNote, 'Duplicate of R-REQ1, which is still open');
  // the twin was decided meanwhile → this one is no longer a duplicate
  REJECTED = [];
  QUEUE[0].status = 'rejected';
  const bot2 = createFakeBot();
  await gate.handleCallback(bot2, cq('888', 'apg:dup:REQ-2'));
  assert.equal(REJECTED.length, 0);
  assert.match(bot2.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text, /no longer open/);

  // a row FLAGGED against a twin that has since been approved is still a
  // duplicate (the detector only sees pending rows; the flag remembers)…
  QUEUE[0].status = 'approved';
  QUEUE[1].actionJSON = { ...QUEUE[1].actionJSON, rejectNote: undefined, twinFlag: { requestId: 'REQ-1', raisedBy: '555', state: 'pending' } };
  await gate.handleCallback(createFakeBot(), cq('888', 'apg:dup:REQ-2'));
  assert.deepEqual(REJECTED, [{ data: 'reject:REQ-2', action: 'reject' }]);
  assert.equal(QUEUE[1].actionJSON.rejectNote, 'Duplicate of R-REQ1, which was already approved');
  // …and stops being one only when that twin was rejected
  REJECTED = [];
  QUEUE[0].status = 'rejected';
  await gate.handleCallback(createFakeBot(), cq('888', 'apg:dup:REQ-2'));
  assert.equal(REJECTED.length, 0);
});

test('⧉ Reject as duplicate asks the question the reject itself asks: an admin by the Users sheet alone writes nothing', async () => {
  // The reject this chip hands over to takes only an id in ADMIN_IDS. A
  // person with the admin role on the Users sheet, who is not on that list,
  // used to get past this chip's own check, stamp the reason on the row, and
  // then be refused by the reject: the request stayed open carrying it.
  reset();
  await gate.raise({ userId: '555', action: 'request_payment', payload: PAY, requestId: 'REQ-1' });
  QUEUE[0].createdAt = '2026-11-10T09:04:00.000Z';
  QUEUE.push({ requestId: 'REQ-2', user: '555', status: 'pending', createdAt: '2026-11-10T09:04:02.000Z', actionJSON: { action: 'request_payment', payment_id: 'PAY-2', ...PAY } });
  const auth = require('../../../src/middlewares/auth');
  const realIsAdmin = auth.isAdmin;
  auth.isAdmin = (id) => String(id) === '4444' || realIsAdmin(id); // 4444: admin on the Users sheet only
  try {
    const bot = createFakeBot();
    await gate.handleCallback(bot, cq('4444', 'apg:dup:REQ-2'));
    assert.equal(REJECTED.length, 0, 'the reject is not reached');
    assert.equal(QUEUE[1].actionJSON.rejectNote, undefined, 'and no reason is left on the row');
    const said = bot.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => c.args.opts);
    assert.deepEqual(said, [{ text: 'Admins only.', show_alert: true }]);
    // an admin of ADMIN_IDS is taken as before
    await gate.handleCallback(createFakeBot(), cq('888', 'apg:dup:REQ-2'));
    assert.deepEqual(REJECTED, [{ data: 'reject:REQ-2', action: 'reject' }]);
    assert.equal(QUEUE[1].actionJSON.rejectNote, 'Duplicate of R-REQ1, which is still open');
  } finally {
    auth.isAdmin = realIsAdmin;
    REJECTED = [];
  }
});

test('twin card: names the open request, who raised it, where it stands, and that nothing new was raised', () => {
  const text = gate.twinCardText({ requestId: 'REQ-1', raisedBy: '555', createdAt: '2026-11-09T15:20:00Z', state: 'pending', signed: 1, aj: { action: 'request_payment', ...PAY } },
    { raisedByName: 'Muhammad', required: 2 });
  assert.equal(text, [
    '⏳ This request is already open',
    '💳 Payment request · ₦70,000 → Muhammad · Salary',
    'Raised by Muhammad · 09-Nov 16:20',
    '🛂 Waiting on approval · 1 of 2 signed',
    '', 'Nothing new was raised.',
  ].join('\n'));
  assert.match(gate.twinCardText({ state: 'approved', aj: { action: 'request_payment', ...PAY } }), /🏦 Approved — waiting to be paid/);
  assert.match(gate.twinCardText({ state: 'done', aj: { action: 'request_payment', ...PAY } }, { heading: '💼 Salary for Nov-2026 is already on record' }), /^💼 Salary for Nov-2026 is already on record\n[\s\S]*✅ Already paid/);
});

test('registry: every request type describes itself in one line, from the fields its door already stores', () => {
  const d = (aj) => registry.describe(aj);
  // a sale: who and how much — whole bales once, loose thans as thans
  assert.equal(d({ action: 'sale_bundle', customer: 'ABBA', totalYards: 1500,
    items: [{ type: 'package', packageNo: '481' }, { type: 'than', packageNo: '1100', thanNo: 1 }, { type: 'than', packageNo: '9', thanNo: 1 }, { type: 'than', packageNo: '9', thanNo: 2 }],
    wholeBales: ['9'] }), 'Sale bale · ABBA · 2B + 1t · 1,500 yd');
  assert.equal(d({ action: 'sell_package', customer: 'Musa', packageNo: '5801', design: '9006', shade: '3', warehouse: 'Kano office' }),
    'Sell bale · Musa · 9006 / 3 · bale 5801 · Kano office');
  assert.equal(d({ action: 'update_price', filters: { design: '9006', shade: 'BLACK' }, price: 1500 }), 'Update price · 9006 / BLACK · 1,500/yd');
  assert.equal(d({ action: 'give_sample', customer: 'Abba', design: '77019', shade: '2', sample_type: 'swatch', quantity: 3 }), 'Give sample · Abba · 77019 / 2 · 3 pcs');
  assert.equal(d({ action: 'edit_bale', packageNo: '6061', design: '9037', shade: 'D', warehouse: 'Lagos' }), 'Edit bale · 9037 / D · bale 6061 · Lagos');
  assert.equal(d({ action: 'add_bank', bank_name: 'Zenith — Main' }), 'Add bank · Zenith — Main');
  assert.equal(d({ action: 'return_thans', packageNo: '5804', thans: 2, yards: 60, warehouse: 'IDUMOTA' }), 'Return goods · bale 5804 · 2t · 60 yd · IDUMOTA');
  // a supply request's cart lines are not counted as bales
  assert.equal(d({ action: 'supply_request', customer: 'Kafaya', items: [{ design: '9006', shade: '3', quantity: 4 }], warehouse: 'IDUMOTA' }), 'Supply request · Kafaya · IDUMOTA');
  // a type with its own line keeps it; an empty payload is just the label
  assert.equal(d({ action: 'record_payment', customer: 'ABBA', amount: 50000, method: 'Bank — Zenith' }), '💵 Payment received · ABBA · 50,000 · Bank — Zenith');
  assert.equal(d({ action: 'set_unit_display' }), 'Set unit display');
});
