'use strict';

/**
 * APR-OLD (owner, 19-Dec-2026) — an old request asks before it is approved.
 * The pure half and the two entry points of services/oldRequestGate.js, on
 * stand-ins (the real controller run is
 * test/characterization/oldRequestConfirm.test.js).
 */

process.env.ADMIN_IDS = '777,888';

const test = require('node:test');
const assert = require('node:assert/strict');

const gate = require('../../../src/services/oldRequestGate');
const settingsRepository = require('../../../src/repositories/settingsRepository');
const approvalCards = require('../../../src/services/approvalCards');
const approvalEvents = require('../../../src/events/approvalEvents');
const inboxFlow = require('../../../src/flows/approvalsInboxFlow');
const sessionStore = require('../../../src/utils/sessionStore');
const fmtDate = require('../../../src/utils/formatDate');
const { createFakeBot } = require('../../helpers/fakeBot');

const { daysFrom, carried, remember, recall, carries, headline, CONFIRM_TTL_MS, MEMORY_MAX, TRIAGE_OPS, DAY_MS } = gate._internals;

const MUSA = '888';
const KRISHNA = '777';
const R1 = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-19T09:26:00.000Z');
const ago = (days, extraMs = 0) => new Date(NOW - days * DAY_MS - extraMs).toISOString();
const row = (createdAt, extra = {}) => ({
  requestId: R1, user: KRISHNA, status: 'pending', createdAt,
  actionJSON: { action: 'add_warehouse', name: 'Cashmere' }, ...extra,
});

const realGetAll = settingsRepository.getAll;
const realLabel = approvalCards.resolveUserLabel;
const realHAC = approvalEvents.handleApprovalCallback;
const realTriage = approvalEvents.handleContactTriageCallback;
const realDelegate = inboxFlow.delegateDecision;
let SETTINGS = {};
let handed = [];

test.beforeEach(() => {
  SETTINGS = {};
  handed = [];
  gate._reset();
  gate.forceDays(null);
  sessionStore.clear(MUSA);
  settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
  approvalCards.resolveUserLabel = async (id) => ({ [KRISHNA]: 'Krishna', [MUSA]: 'Musa' }[String(id)] || String(id));
  approvalEvents.handleApprovalCallback = async (bot, cq, action, opts) => { handed.push({ to: 'handler', cq, action, opts }); };
  approvalEvents.handleContactTriageCallback = async (bot, cq) => { handed.push({ to: 'triage', cq }); };
  inboxFlow.delegateDecision = async (bot, cq, uid, ref, decision, opts) => { handed.push({ to: 'inbox', cq, uid, ref, decision, opts }); };
});
test.after(() => {
  settingsRepository.getAll = realGetAll;
  approvalCards.resolveUserLabel = realLabel;
  approvalEvents.handleApprovalCallback = realHAC;
  approvalEvents.handleContactTriageCallback = realTriage;
  inboxFlow.delegateDecision = realDelegate;
  gate.forceDays(null);
});

/* ── the limit ─────────────────────────────────────────────────────────── */

test('the default is 14 days, and it is a Settings key with that default', () => {
  assert.equal(gate.KEY, 'APPROVAL_OLD_DAYS');
  assert.equal(settingsRepository.DEFAULTS.APPROVAL_OLD_DAYS, 14);
});

test('daysFrom: only an exact 0 switches the question off', () => {
  assert.equal(daysFrom(0, 14), 0);
  assert.equal(daysFrom('0', 14), 0);
  assert.equal(daysFrom(' 0 ', 14), 0);
  assert.equal(daysFrom('0.0', 14), 0);
  assert.equal(daysFrom(0.5, 14), 1, 'a fraction below one day is one day, never "off"');
  assert.equal(daysFrom('0.01', 14), 1);
  assert.equal(daysFrom('14', 7), 14);
  assert.equal(daysFrom(30.9, 14), 30, 'whole days');
  assert.equal(daysFrom('', 14), 14, 'an empty cell is the default, never 0');
  assert.equal(daysFrom('   ', 14), 14);
  assert.equal(daysFrom(null, 14), 14);
  assert.equal(daysFrom(undefined, 14), 14);
  assert.equal(daysFrom('two weeks', 14), 14, 'not a number: the default');
  assert.equal(daysFrom('14 days', 14), 14);
  assert.equal(daysFrom(-3, 14), 14, 'a negative number is not a limit');
  assert.equal(daysFrom(Infinity, 14), 14);
  assert.equal(daysFrom(NaN, 14), 14);
  assert.equal(daysFrom(true, 14), 14);
});

test('limitDays reads Settings: a number, 0, an empty cell, a word, a missing row, an unreadable sheet', async () => {
  assert.equal(await gate.limitDays(), 14, 'no row: the default');
  SETTINGS = { APPROVAL_OLD_DAYS: '30' };
  assert.equal(await gate.limitDays(), 30);
  SETTINGS = { APPROVAL_OLD_DAYS: 0 };
  assert.equal(await gate.limitDays(), 0);
  SETTINGS = { APPROVAL_OLD_DAYS: '0' };
  assert.equal(await gate.limitDays(), 0);
  SETTINGS = { APPROVAL_OLD_DAYS: '' };
  assert.equal(await gate.limitDays(), 14, 'an empty cell is the default');
  SETTINGS = { APPROVAL_OLD_DAYS: 'off' };
  assert.equal(await gate.limitDays(), 14, 'a word keeps the question on');
  SETTINGS = { APPROVAL_OLD_DAYS: '-5' };
  assert.equal(await gate.limitDays(), 14);
  settingsRepository.getAll = async () => { throw new Error('quota'); };
  assert.equal(await gate.limitDays(), 14, 'an unreadable sheet keeps the default: the question stays on');
  settingsRepository.getAll = async () => null;
  assert.equal(await gate.limitDays(), 14);
});

test('forceDays pins the limit for a test and null hands it back to Settings', async () => {
  SETTINGS = { APPROVAL_OLD_DAYS: '30' };
  gate.forceDays(0);
  assert.equal(await gate.limitDays(), 0);
  gate.forceDays(5);
  assert.equal(await gate.limitDays(), 5);
  gate.forceDays(null);
  assert.equal(await gate.limitDays(), 30);
});

/* ── the date ──────────────────────────────────────────────────────────── */

test('instantOf reads what the queue stores and what the card prints, and guesses at nothing else', () => {
  assert.equal(gate.instantOf('2026-07-15T09:12:44.000Z'), Date.parse('2026-07-15T09:12:44.000Z'));
  assert.equal(gate.instantOf('2026-07-15T09:12:44Z'), Date.parse('2026-07-15T09:12:44Z'));
  assert.equal(gate.instantOf('2026-07-15T10:12+01:00'), Date.parse('2026-07-15T09:12:00Z'));
  assert.equal(gate.instantOf(' 2026-07-15T09:12:44.000Z '), Date.parse('2026-07-15T09:12:44.000Z'));
  assert.equal(gate.instantOf('2026-07-15'), Date.UTC(2026, 6, 15));
  assert.equal(gate.instantOf('2026-07-15 09:12'), Date.UTC(2026, 6, 15, 9, 12));
  assert.equal(gate.instantOf('2026/7/5'), Date.UTC(2026, 6, 5));
  assert.equal(gate.instantOf('15/07/2026'), Date.UTC(2026, 6, 15), 'day first, as the card reads it');
  assert.equal(gate.instantOf('12/06/2026'), Date.UTC(2026, 5, 12), 'the 12th of June, never the 6th of December');
  assert.equal(gate.instantOf('15-07-2026 09:12:44'), Date.UTC(2026, 6, 15, 9, 12, 44));
  for (const bad of ['', '   ', null, undefined, 'sometime in July', '45853', '31/02/2026', '2026-13-01', '2026-02-30', '00/00/0000',
    '2026-07-15T25:00:00Z', '2026-07-15 24:00', 'Jul 15, 2026', '15 July 2026', '2026-07', 'NaN', '[object Object]']) {
    assert.equal(gate.instantOf(bad), null, `not a date: ${JSON.stringify(bad)}`);
  }
});

test('the printed day and the age come from one reading of the date', () => {
  for (const s of ['2026-07-15T09:12:44.000Z', '2026-07-15', '15/07/2026', '2026-07-15 09:12']) {
    assert.equal(fmtDate(s), '15-Jul-2026', `the card prints ${s} as that day`);
    assert.equal(gate.ageDaysOf(s, Date.UTC(2026, 11, 19, 12)), 157, `and ${s} is 157 days before 19-Dec`);
  }
});

test('ageDaysOf: whole days, never negative, null when the date cannot be read', () => {
  assert.equal(gate.ageDaysOf(ago(157), NOW), 157);
  assert.equal(gate.ageDaysOf(ago(13, DAY_MS - 1000), NOW), 13, '13 days and 23:59:59 is 13 days');
  assert.equal(gate.ageDaysOf(ago(14), NOW), 14);
  assert.equal(gate.ageDaysOf(new Date(NOW + 3600 * 1000).toISOString(), NOW), 0, 'an hour ahead (clock skew) is today');
  assert.equal(gate.ageDaysOf('nonsense', NOW), null);
  assert.equal(gate.ageDaysOf('', NOW), null);
});

/* ── the verdict ───────────────────────────────────────────────────────── */

test('verdict: young passes, the limit itself asks, older asks', () => {
  assert.deepEqual(gate.verdict(row(ago(2)), 14, NOW), { ask: false, ageDays: 2, unreadable: false, future: false });
  assert.deepEqual(gate.verdict(row(ago(13, DAY_MS - 1000)), 14, NOW), { ask: false, ageDays: 13, unreadable: false, future: false });
  assert.deepEqual(gate.verdict(row(ago(14)), 14, NOW), { ask: true, ageDays: 14, unreadable: false, future: false });
  assert.deepEqual(gate.verdict(row(ago(157)), 14, NOW), { ask: true, ageDays: 157, unreadable: false, future: false });
  assert.equal(gate.verdict(row(ago(1)), 1, NOW).ask, true, 'a limit of one day');
  assert.equal(gate.verdict(row(ago(0)), 1, NOW).ask, false);
});

test('verdict: the limit 0 never asks, whatever the date', () => {
  for (const created of [ago(999), 'nonsense', '', new Date(NOW + 90 * DAY_MS).toISOString()]) {
    assert.deepEqual(gate.verdict(row(created), 0, NOW), { ask: false, ageDays: null, unreadable: false, future: false });
  }
  assert.equal(gate.verdict(row(ago(999)), -1, NOW).ask, false);
  assert.equal(gate.verdict(row(ago(999)), NaN, NOW).ask, false);
  assert.equal(gate.verdict(null, 14, NOW).ask, false, 'no row: nothing to ask about');
});

test('verdict: a date that cannot be read, or lies in the future, is asked about', () => {
  assert.deepEqual(gate.verdict(row('sometime in July'), 14, NOW), { ask: true, ageDays: null, unreadable: true, future: false });
  assert.deepEqual(gate.verdict(row(''), 14, NOW), { ask: true, ageDays: null, unreadable: true, future: false });
  assert.deepEqual(gate.verdict(row(undefined), 14, NOW), { ask: true, ageDays: null, unreadable: true, future: false });
  assert.deepEqual(gate.verdict(row(new Date(NOW + 3 * DAY_MS).toISOString()), 14, NOW), { ask: true, ageDays: null, unreadable: false, future: true });
  assert.deepEqual(gate.verdict(row(new Date(NOW + DAY_MS - 1000).toISOString()), 14, NOW),
    { ask: false, ageDays: 0, unreadable: false, future: false }, 'less than a day ahead is the clock, not the future');
});

/* ── the card ──────────────────────────────────────────────────────────── */

test('the card: the owner\'s three lines, in plain text', () => {
  const created = '2026-07-15T08:00:00.000Z';
  assert.deepEqual(gate.cardText({ item: row(created), ageDays: 157, raisedByName: 'Krishna' }).split('\n'), [
    '⚠️ This request is 157 days old',
    'Add warehouse · Cashmere',
    'Raised by Krishna · 15-Jul-2026',
  ]);
  assert.equal(gate.cardText({ item: row(created), ageDays: 1, raisedByName: 'Krishna' }).split('\n')[0], '⚠️ This request is 1 day old');
  assert.equal(headline({ ageDays: 14 }), 'This request is 14 days old');
});

test('the card: a date that cannot be read and a date in the future say so in their own words', () => {
  assert.deepEqual(gate.cardText({ item: row('sometime'), ageDays: null, unreadable: true, raisedByName: 'Krishna' }).split('\n'), [
    '⚠️ The date of this request cannot be read',
    'Add warehouse · Cashmere',
    'Raised by Krishna · date not readable',
  ]);
  assert.deepEqual(gate.cardText({ item: row('2027-03-01T08:00:00.000Z'), ageDays: null, future: true, raisedByName: 'Krishna' }).split('\n'), [
    '⚠️ The date of this request is in the future',
    'Add warehouse · Cashmere',
    'Raised by Krishna · 01-Mar-2027',
  ]);
});

test('the card: a routing chip adds what the admin chose; anything else adds nothing', () => {
  const base = { item: row(ago(20)), ageDays: 20, raisedByName: 'Krishna' };
  assert.equal(gate.cardText({ ...base, via: 'c' }).split('\n')[3], 'You chose: 🛒 Customer');
  assert.equal(gate.cardText({ ...base, via: 'p' }).split('\n')[3], 'You chose: 📒 Contact');
  assert.equal(gate.cardText({ ...base, via: 'ok' }).split('\n')[3], 'You chose: 🕸 Network');
  for (const via of ['n', 'x', 'pg:1', 'b:2', '', undefined, '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(gate.cardText({ ...base, via }).split('\n').length, 3, `no fourth line for ${String(via)}`);
  }
  assert.deepEqual([...TRIAGE_OPS.keys()], ['c', 'p', 'ok']);
});

test('the card: a request that names nobody and describes nothing still reads', () => {
  const text = gate.cardText({ item: { requestId: R1, createdAt: ago(20), actionJSON: {} }, ageDays: 20 });
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '⚠️ This request is 20 days old');
  assert.ok(lines[1].length > 0, 'a second line, never an empty one');
  assert.match(lines[2], /^Raised by — · \d{2}-[A-Z][a-z]{2}-\d{4}$/);
  assert.doesNotThrow(() => gate.cardText());
  assert.doesNotThrow(() => gate.cardText({ item: null, ageDays: 3 }));
});

test('the two buttons, and nothing else; a routing chip rides the approve button only', () => {
  assert.deepEqual(gate.keyboard(R1), { inline_keyboard: [[
    { text: '✅ Approve anyway', callback_data: `apg:oy:${R1}` },
    { text: '❌ Reject', callback_data: `apg:on:${R1}` },
  ]] });
  assert.equal(gate.keyboard(R1, 'ok').inline_keyboard[0][0].callback_data, `apg:oy:${R1}:ok`);
  assert.equal(gate.keyboard(R1, 'ok').inline_keyboard[0][1].callback_data, `apg:on:${R1}`);
  assert.equal(gate.keyboard(R1, 'pg:3').inline_keyboard[0][0].callback_data, `apg:oy:${R1}`, 'only a real choice is carried');
  for (const via of [undefined, 'c', 'p', 'ok']) {
    for (const b of gate.keyboard(R1, via).inline_keyboard.flat()) {
      assert.ok(Buffer.byteLength(b.callback_data) <= 64, `${b.callback_data} fits Telegram's 64 bytes`);
    }
  }
});

/* ── the memory ────────────────────────────────────────────────────────── */

test('an answer stands for one admin and one request, for an hour', () => {
  assert.equal(gate.isConfirmed(MUSA, R1, NOW), false);
  gate.confirm(MUSA, R1, NOW);
  assert.equal(gate.isConfirmed(MUSA, R1, NOW + CONFIRM_TTL_MS - 1), true);
  assert.equal(gate.isConfirmed(KRISHNA, R1, NOW), false, 'another admin is asked for themselves');
  assert.equal(gate.isConfirmed(MUSA, 'another-request', NOW), false, 'another request is asked about on its own');
  assert.equal(gate.isConfirmed(MUSA, R1, NOW + CONFIRM_TTL_MS), false, 'after the hour it is asked again');
  assert.equal(gate.isConfirmed(MUSA, R1, NOW), false, 'and the lapsed answer is gone');
  assert.equal(CONFIRM_TTL_MS, 60 * 60 * 1000);
});

test('what a tap carried is kept for the answer, without the handler\'s own marks', () => {
  assert.deepEqual(carried({ amount: 50000, _prcLocked: true, _via: 'c', amountChecked: undefined }), { amount: 50000 });
  assert.deepEqual(carried({ payFromKey: '1.ab12' }), { payFromKey: '1.ab12' });
  assert.equal(carried({ _retLocked: true }), null);
  assert.equal(carried({}), null);
  assert.equal(carried(null), null);
  assert.equal(carried('x'), null);

  remember(MUSA, R1, { opts: { amount: 50000 }, message: { message_id: 9 } }, NOW);
  assert.deepEqual(recall(MUSA, R1, NOW + 1000), { at: NOW, opts: { amount: 50000 }, message: { message_id: 9 } });
  assert.equal(recall(KRISHNA, R1, NOW), null);
  assert.equal(recall(MUSA, R1, NOW + CONFIRM_TTL_MS), null, 'kept for the hour only');
});

test('the memory is bounded: lapsed entries go first, and a full memory only asks again', () => {
  for (let i = 0; i < MEMORY_MAX; i += 1) gate.confirm(`a${i}`, R1, NOW - CONFIRM_TTL_MS - 1);
  gate.confirm(MUSA, R1, NOW);
  assert.equal(gate.isConfirmed(MUSA, R1, NOW), true, 'the lapsed ones made room');
  gate._reset();
  for (let i = 0; i < MEMORY_MAX; i += 1) gate.confirm(`a${i}`, R1, NOW);
  gate.confirm(MUSA, R1, NOW);
  assert.equal(gate.isConfirmed(MUSA, R1, NOW), true);
  assert.equal(gate.isConfirmed('a0', R1, NOW), false, 'a full memory was emptied: those admins are asked again');
});

/* ── check ─────────────────────────────────────────────────────────────── */

const tap = (uid, msgId, extra = {}) => ({ id: 'cq1', data: `approve:${R1}`, from: { id: uid }, message: { message_id: msgId, chat: { id: uid }, ...extra } });
const oldRow = () => row(new Date(Date.now() - 157 * DAY_MS - 60000).toISOString());
const youngRow = () => row(new Date(Date.now() - 2 * DAY_MS).toISOString());

test('check: a young request, a confirmed one, no row and a switched-off question all pass in silence', async () => {
  const bot = createFakeBot();
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), youngRow(), MUSA, { requestId: R1 }), { ask: false });
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), null, MUSA, { requestId: R1 }), { ask: false });
  gate.confirm(MUSA, R1);
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA, { requestId: R1 }), { ask: false });
  gate._reset();
  SETTINGS = { APPROVAL_OLD_DAYS: 0 };
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA, { requestId: R1 }), { ask: false });
  assert.deepEqual(bot.calls, [], 'nothing was sent or answered');
});

test('check: an old request draws the card as a reply to the tapped message and answers the tap', async () => {
  const bot = createFakeBot();
  const item = oldRow();
  const out = await gate.check(bot, tap(MUSA, 9), item, MUSA, { requestId: R1, opts: { amount: 50000, _prcLocked: true } });
  assert.deepEqual(out, { ask: true });
  const sends = bot.calls.filter((c) => c.method === 'sendMessage');
  assert.equal(sends.length, 1);
  assert.equal(String(sends[0].args.chatId), MUSA);
  assert.deepEqual(sends[0].args.text.split('\n'), [
    '⚠️ This request is 157 days old', 'Add warehouse · Cashmere', `Raised by Krishna · ${fmtDate(item.createdAt)}`,
  ]);
  assert.equal(sends[0].args.opts.parse_mode, undefined, 'plain text: a name can hold anything');
  assert.equal(sends[0].args.opts.reply_to_message_id, 9);
  assert.equal(sends[0].args.opts.allow_sending_without_reply, true);
  assert.deepEqual(sends[0].args.opts.reply_markup, gate.keyboard(R1));
  const answers = bot.calls.filter((c) => c.method === 'answerCallbackQuery');
  assert.deepEqual(answers.map((c) => c.args.opts), [{ text: 'This request is 157 days old. Confirm on the card below.' }]);
  assert.deepEqual(recall(MUSA, R1).opts, { amount: 50000 }, 'what the tap carried is kept, without the handler\'s marks');
  assert.equal(recall(MUSA, R1).message.message_id, 9);
  assert.equal(gate.isConfirmed(MUSA, R1), false, 'being asked is not an answer');
});

test('check: the request id comes from the row when the caller names none; with neither there is nothing to ask', async () => {
  const bot = createFakeBot();
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA), { ask: true });
  assert.ok(recall(MUSA, R1));
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), { ...oldRow(), requestId: '' }, MUSA, {}), { ask: false });
});

test('check: a routing chip is named on the card and rides the approve button', async () => {
  const bot = createFakeBot();
  await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA, { requestId: R1, via: 'p' });
  const sent = bot.calls.find((c) => c.method === 'sendMessage');
  assert.equal(sent.args.text.split('\n')[3], 'You chose: 📒 Contact');
  assert.equal(sent.args.opts.reply_markup.inline_keyboard[0][0].callback_data, `apg:oy:${R1}:p`);
});

test('check: a tap with no message of its own is answered in the admin\'s own chat, as no reply', async () => {
  const bot = createFakeBot();
  const out = await gate.check(bot, { id: 'cq1', from: { id: MUSA } }, oldRow(), MUSA, { requestId: R1 });
  assert.deepEqual(out, { ask: true });
  const sent = bot.calls.find((c) => c.method === 'sendMessage');
  assert.equal(String(sent.args.chatId), MUSA);
  assert.equal(sent.args.opts.reply_to_message_id, undefined);
  assert.equal(recall(MUSA, R1).message, null);
});

test('check: a card that cannot be sent still stops the approval, says so, and keeps nothing', async () => {
  const bot = createFakeBot();
  bot.sendMessage = async () => { throw new Error('Forbidden: bot was blocked by the user'); };
  const out = await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA, { requestId: R1, opts: { amount: 1 } });
  assert.deepEqual(out, { ask: true }, 'nothing is approved without the question');
  const answer = bot.calls.find((c) => c.method === 'answerCallbackQuery');
  assert.deepEqual(answer.args.opts, {
    text: 'This request is 157 days old. The confirmation could not be shown, so nothing was approved. Tap again in a moment.', show_alert: true,
  });
  assert.equal(recall(MUSA, R1), null);
});

test('check: a failed answer to the tap changes nothing; a name that cannot be found prints the id', async () => {
  const bot = createFakeBot();
  bot.answerCallbackQuery = async () => { throw new Error('query is too old'); };
  approvalCards.resolveUserLabel = async () => { throw new Error('users unreadable'); };
  const sent = [];
  bot.sendMessage = async (chatId, text, opts) => { sent.push({ chatId, text, opts }); return { message_id: 1 }; };
  assert.deepEqual(await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA, { requestId: R1 }), { ask: true });
  assert.equal(sent[0].text.split('\n')[2].startsWith(`Raised by ${KRISHNA} · `), true);
  approvalCards.resolveUserLabel = async () => 'Unknown';
  gate._reset();
  await gate.check(bot, tap(MUSA, 9), oldRow(), MUSA, { requestId: R1 });
  assert.equal(sent[1].text.split('\n')[2].startsWith(`Raised by ${KRISHNA} · `), true, '"Unknown" is not a name');
});

test('check: the unreadable and the future date are told in the toast too', async () => {
  let bot = createFakeBot();
  await gate.check(bot, tap(MUSA, 9), row('sometime'), MUSA, { requestId: R1 });
  assert.equal(bot.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text,
    'The date of this request cannot be read. Confirm on the card below.');
  gate._reset();
  bot = createFakeBot();
  await gate.check(bot, tap(MUSA, 9), row(new Date(Date.now() + 40 * DAY_MS).toISOString()), MUSA, { requestId: R1 });
  assert.equal(bot.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text,
    'The date of this request is in the future. Confirm on the card below.');
});

/* ── which message the answer is handed on with ────────────────────────── */

const withButtons = (id, data, extra = {}) => ({
  message_id: id, chat: { id: MUSA }, reply_markup: { inline_keyboard: [data.map((d) => ({ text: 'x', callback_data: d }))] }, ...extra,
});
const confirmTap = (data, uid, original, text) => ({
  id: 'cq2', data, from: { id: uid },
  message: { message_id: 500, chat: { id: uid }, text: text || '⚠️ This request is 157 days old\nAdd warehouse · Cashmere\nRaised by Krishna · 15-Jul-2026', ...(original ? { reply_to_message: original } : {}) },
});

test('carries: a message still carries a request while one of its buttons names it', () => {
  assert.equal(carries(withButtons(9, [`approve:${R1}`, `reject:${R1}`]), R1), true);
  assert.equal(carries(withButtons(9, [`abx:ok:${R1}`]), R1), true);
  assert.equal(carries(withButtons(9, [`pay:from:${R1}:1.ab`]), R1), true);
  assert.equal(carries(withButtons(9, ['act:__back__', 'abx:back']), R1), false);
  assert.equal(carries({ message_id: 9 }, R1), false);
  assert.equal(carries(null, R1), false);
  assert.equal(carries({ reply_markup: { inline_keyboard: [[null, {}]] } }, R1), false);
});

test('targetMessage: the tapped card while it still carries the request, else the confirm card itself', () => {
  const card = withButtons(9, [`approve:${R1}`, `reject:${R1}`]);
  let t = gate.targetMessage(confirmTap(`apg:oy:${R1}`, MUSA, card), R1, null);
  assert.equal(t.original, true);
  assert.equal(t.message.message_id, 9);
  assert.deepEqual(t.message.chat, { id: MUSA });

  t = gate.targetMessage(confirmTap(`apg:oy:${R1}`, MUSA, { message_id: 9, chat: { id: MUSA } }), R1, null);
  assert.equal(t.original, false, 'the card has lost its buttons: it is left alone');
  assert.equal(t.message.message_id, 500);

  t = gate.targetMessage(confirmTap(`apg:oy:${R1}`, MUSA, withButtons(9, ['act:__back__'])), R1, null);
  assert.equal(t.original, false, 'the message became the menu: it is left alone');

  t = gate.targetMessage(confirmTap(`apg:oy:${R1}`, MUSA, null), R1, null);
  assert.equal(t.original, false);
  assert.equal(t.message.message_id, 500);

  assert.equal(gate.targetMessage({ from: { id: MUSA } }, R1, null).original, false, 'a tap with no message at all');
});

test('targetMessage: what the picker was answering is put back from the remembered tap', () => {
  const approvalCard = withButtons(9, [`approve:${R1}`, `reject:${R1}`]);
  const pickerThen = withButtons(40, [`pay:from:${R1}:0.aa`, `pay:fromx:${R1}`], { reply_to_message: approvalCard });
  const pickerNow = withButtons(40, [`pay:from:${R1}:0.aa`, `pay:fromx:${R1}`]); // Telegram nests one level only
  const t = gate.targetMessage(confirmTap(`apg:oy:${R1}`, MUSA, pickerNow), R1, { message: pickerThen });
  assert.equal(t.original, true);
  assert.equal(t.message.message_id, 40);
  assert.equal(t.message.reply_to_message.message_id, 9, 'the card under the picker is known again');

  const other = gate.targetMessage(confirmTap(`apg:oy:${R1}`, MUSA, pickerNow), R1, { message: withButtons(41, ['x'], { reply_to_message: approvalCard }) });
  assert.equal(other.message.reply_to_message, undefined, 'a remembered tap on another message lends nothing');
});

/* ── decide ────────────────────────────────────────────────────────────── */

test('decide: only an admin in ADMIN_IDS; nothing is handed on, confirmed or edited otherwise', async () => {
  const bot = createFakeBot();
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, '4242', withButtons(9, [`approve:${R1}`])), 'approve', R1);
  assert.deepEqual(handed, []);
  assert.equal(gate.isConfirmed('4242', R1), false);
  assert.deepEqual(bot.calls.map((c) => c.method), ['answerCallbackQuery']);
  assert.equal(bot.calls[0].args.opts.text, 'Only admins can approve.');
});

test('decide: an empty payload does nothing', async () => {
  const bot = createFakeBot();
  await gate.decide(bot, confirmTap('apg:oy:', MUSA, null), 'approve', '');
  assert.deepEqual(handed, []);
  assert.deepEqual(bot.calls.map((c) => c.method), ['answerCallbackQuery']);
});

test('decide ✅: the answer is recorded, the confirm card is closed, and the tap goes to the ordinary handler on the request\'s own card', async () => {
  const bot = createFakeBot();
  const card = withButtons(9, [`approve:${R1}`, `reject:${R1}`]);
  remember(MUSA, R1, { opts: { amount: 50000 }, message: card });
  const cq = confirmTap(`apg:oy:${R1}`, MUSA, card);
  await gate.decide(bot, cq, 'approve', R1);

  assert.equal(gate.isConfirmed(MUSA, R1), true);
  assert.equal(recall(MUSA, R1), null, 'the question is used up');
  const edit = bot.calls.find((c) => c.method === 'editMessageText');
  assert.equal(edit.args.text, `${cq.message.text}\n\n✅ You answered: approve anyway`);
  assert.deepEqual(edit.args.opts, { chat_id: MUSA, message_id: 500, reply_markup: { inline_keyboard: [] } });
  assert.equal(handed.length, 1);
  assert.equal(handed[0].to, 'handler');
  assert.equal(handed[0].action, 'approve');
  assert.equal(handed[0].cq.data, `approve:${R1}`);
  assert.equal(handed[0].cq.message.message_id, 9);
  assert.equal(String(handed[0].cq.from.id), MUSA);
  assert.equal(handed[0].cq.id, 'cq2', 'the same tap, so the handler answers it');
  assert.deepEqual(handed[0].opts, { amount: 50000 }, 'what the first tap carried goes with it');
});

test('decide ❌: a reject is no "approve anyway", carries nothing, and goes to the ordinary handler as a reject', async () => {
  const bot = createFakeBot();
  const card = withButtons(9, [`approve:${R1}`, `reject:${R1}`]);
  remember(MUSA, R1, { opts: { amount: 50000 }, message: card });
  const cq = confirmTap(`apg:on:${R1}`, MUSA, card);
  await gate.decide(bot, cq, 'reject', R1);
  assert.equal(gate.isConfirmed(MUSA, R1), false);
  assert.equal(recall(MUSA, R1), null);
  assert.equal(bot.calls.find((c) => c.method === 'editMessageText').args.text, `${cq.message.text}\n\n❌ You answered: reject`);
  assert.equal(handed.length, 1);
  assert.equal(handed[0].to, 'handler');
  assert.equal(handed[0].action, 'reject');
  assert.equal(handed[0].cq.data, `reject:${R1}`);
  assert.equal(handed[0].opts, undefined, 'an amount typed for an approval is not part of a reject');
});

test('decide ❌ with a routing chip in the payload still rejects, and routes nothing', async () => {
  const bot = createFakeBot();
  await gate.decide(bot, confirmTap(`apg:on:${R1}:p`, MUSA, withButtons(9, [`ctg:${R1}:p`])), 'reject', `${R1}:p`);
  assert.equal(handed.length, 1);
  assert.equal(handed[0].to, 'handler');
  assert.equal(handed[0].cq.data, `reject:${R1}`);
});

test('decide ✅ with a routing chip goes back through the routing handler with the same chip', async () => {
  const bot = createFakeBot();
  const card = withButtons(9, [`ctg:${R1}:c`, `ctg:${R1}:p`, `ctg:${R1}:n`]);
  for (const via of ['c', 'p', 'ok']) {
    handed = [];
    gate._reset();
    await gate.decide(bot, confirmTap(`apg:oy:${R1}:${via}`, MUSA, card), 'approve', `${R1}:${via}`);
    assert.equal(handed.length, 1);
    assert.equal(handed[0].to, 'triage');
    assert.equal(handed[0].cq.data, `ctg:${R1}:${via}`);
    assert.equal(handed[0].cq.message.message_id, 9);
    assert.equal(gate.isConfirmed(MUSA, R1), true, 'so the routing handler is not asked again');
  }
});

test('decide ✅ with something that is no routing chip is a plain approve', async () => {
  const bot = createFakeBot();
  for (const via of ['n', 'x', 'pg:2', 'b:1', 'constructor', '']) {
    handed = [];
    gate._reset();
    await gate.decide(bot, confirmTap(`apg:oy:${R1}:${via}`, MUSA, withButtons(9, [`approve:${R1}`])), 'approve', `${R1}:${via}`);
    assert.equal(handed.length, 1, via);
    assert.equal(handed[0].to, 'handler', via);
    assert.equal(handed[0].cq.data, `approve:${R1}`, via);
  }
});

test('decide: with no card left the confirm card stands in for it', async () => {
  const bot = createFakeBot();
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, null), 'approve', R1);
  assert.equal(handed[0].to, 'handler');
  assert.equal(handed[0].cq.message.message_id, 500);
  assert.equal(handed[0].opts, undefined, 'nothing was remembered: nothing is carried');
});

test('decide: the admin\'s open 🛂 inbox card ends as an inbox decision does, for approve and for reject', async () => {
  const bot = createFakeBot();
  const inboxCard = withButtons(77, [`abx:ok:${R1}`, `abx:no:${R1}`]);
  for (const decision of ['approve', 'reject']) {
    handed = [];
    gate._reset();
    sessionStore.set(MUSA, { type: inboxFlow.SESSION_TYPE, step: 'item', flowMessageId: 77 });
    remember(MUSA, R1, { opts: { payFromKey: '0.aa' }, message: inboxCard });
    await gate.decide(bot, confirmTap(decision === 'approve' ? `apg:oy:${R1}` : `apg:on:${R1}`, MUSA, inboxCard), decision, R1);
    assert.equal(handed.length, 1);
    assert.equal(handed[0].to, 'inbox');
    assert.equal(handed[0].uid, MUSA);
    assert.equal(handed[0].ref, R1);
    assert.equal(handed[0].decision, decision);
    assert.equal(handed[0].cq.message.message_id, 77);
    assert.deepEqual(handed[0].opts, decision === 'approve' ? { payFromKey: '0.aa' } : undefined);
  }
  sessionStore.clear(MUSA);
});

test('decide: a picker that answers the open inbox card goes through the inbox too', async () => {
  const bot = createFakeBot();
  const inboxCard = withButtons(77, [`abx:ok:${R1}`, `abx:no:${R1}`]);
  const pickerThen = withButtons(90, [`pay:from:${R1}:0.aa`], { reply_to_message: inboxCard });
  const pickerNow = withButtons(90, [`pay:from:${R1}:0.aa`]);
  sessionStore.set(MUSA, { type: inboxFlow.SESSION_TYPE, step: 'item', flowMessageId: 77 });
  remember(MUSA, R1, { opts: { payFromKey: '0.aa' }, message: pickerThen });
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, pickerNow), 'approve', R1);
  assert.equal(handed[0].to, 'inbox');
  assert.equal(handed[0].cq.message.message_id, 90);
  assert.equal(handed[0].cq.message.reply_to_message.message_id, 77);
  assert.deepEqual(handed[0].opts, { payFromKey: '0.aa' });
  sessionStore.clear(MUSA);
});

test('decide: an inbox that has moved on to another card, or another flow, is not touched', async () => {
  const bot = createFakeBot();
  const card = withButtons(77, [`abx:ok:${R1}`, `abx:no:${R1}`]);
  sessionStore.set(MUSA, { type: inboxFlow.SESSION_TYPE, step: 'item', flowMessageId: 99 });
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, card), 'approve', R1);
  assert.equal(handed[0].to, 'handler', 'the inbox is on another card');
  handed = [];
  gate._reset();
  sessionStore.set(MUSA, { type: 'transfer_flow', flowMessageId: 77 });
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, card), 'approve', R1);
  assert.equal(handed[0].to, 'handler', 'another flow owns that message id');
  handed = [];
  gate._reset();
  sessionStore.set(MUSA, { type: inboxFlow.SESSION_TYPE, step: 'item', flowMessageId: 500 });
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, null), 'approve', R1);
  assert.equal(handed[0].to, 'handler', 'the confirm card standing in is never the inbox card');
  sessionStore.clear(MUSA);
});

test('decide: a confirm card too old to edit does not stop the decision', async () => {
  const bot = createFakeBot();
  bot.editMessageText = async () => { throw new Error('message can\'t be edited'); };
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, withButtons(9, [`approve:${R1}`])), 'approve', R1);
  assert.equal(handed.length, 1);
  assert.equal(handed[0].to, 'handler');
});

test('decide: after the hour the remembered tap is gone, and the approval goes on without it', async () => {
  const bot = createFakeBot();
  const card = withButtons(9, [`approve:${R1}`]);
  remember(MUSA, R1, { opts: { amount: 50000 }, message: card }, Date.now() - CONFIRM_TTL_MS - 1);
  await gate.decide(bot, confirmTap(`apg:oy:${R1}`, MUSA, card), 'approve', R1);
  assert.equal(handed[0].opts, undefined, 'the step asks for its figure again');
  assert.equal(gate.isConfirmed(MUSA, R1), true);
});
