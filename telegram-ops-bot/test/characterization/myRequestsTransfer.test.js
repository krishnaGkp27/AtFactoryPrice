'use strict';

/**
 * TRF-25 §5 / §16 F4 — a transfer's own row in 📨 My Requests, through the
 * REAL controller.
 *
 *   · the row reads `Transfer · LAG▸KAN · 7B · Sample Buyer Ltd` (the route
 *     and the count as the chips write them, then whom it is for);
 *   · its reference is the transfer's own (`11Dec·01`), never `R-TR20`;
 *   · its number opens the transfer's own view (transferFlow.showActionCard)
 *     with ⬅ Back to the same list — never the approval status card with
 *     "Waiting on approval · 0 of 1 signed" and 🔔 Remind approvers.
 *
 * Made-up people, stores and customers only.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,d1,r1';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

installFakeSheets(createFakeSheets({}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const myRequests = require(path.join(SRC, 'services/myRequests'));
const transferFlow = require(path.join(SRC, 'flows/transferFlow'));

const NOW = Date.now();
const ago = (hours) => new Date(NOW - hours * 3600000).toISOString();
const AMINA = '4242';
const NGOZI = '777';

const LINES = [{ design: '9006', shade: '3', qty: 3 }, { design: '9006', shade: '5', qty: 2 }, { design: '44200', shade: '', qty: 2 }];
const facts = { purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: '2026-12-14' };
const trf = (id, extra = {}, row = {}) => ({
  requestId: id, user: AMINA, status: 'pending', createdAt: ago(2),
  actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines: LINES, dispatcher: 'd1', receiver: 'r1', stage: 'requested', ...extra },
  ...row,
});

let QUEUE;
let settings;
approvalQueueRepository.getAllWithRowIndex = async () => QUEUE.map((q, i) => ({ ...q, rowIndex: i + 2 }));
approvalQueueRepository.getByRequestId = async (id) => { const r = QUEUE.find((q) => q.requestId === id); return r ? JSON.parse(JSON.stringify(r)) : null; };
approvalQueueRepository.getAllPending = async () => QUEUE.filter((q) => q.status === 'pending');
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...settings });
usersRepository.getAll = async () => [
  { user_id: AMINA, name: 'Amina', role: 'employee', status: 'active' },
  { user_id: 'd1', name: 'Bello', role: 'employee', status: 'active' },
  { user_id: 'r1', name: 'Tunde', role: 'employee', status: 'active' },
];
approvalCards.resolveUserLabel = async (id) => ({ 777: 'Ngozi', 888: 'Kemi', 4242: 'Amina', d1: 'Bello', r1: 'Tunde' }[String(id)] || 'Unknown');

const cq = (uid, data) => ({ id: `cq-${data}`, data, from: { id: Number(uid) || uid }, message: { chat: { id: Number(uid) || uid }, message_id: 77 } });
const card = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').at(-1);
const text = (bot) => String(card(bot).args.text || '');
const rowsOf = (bot) => card(bot).args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));

test.beforeEach(() => { settings = {}; QUEUE = []; });

test('a waiting transfer for a customer: its own name, route, count, customer and reference', async () => {
  QUEUE = [trf('TR-20261211-001', facts)];
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cq(AMINA, 'act:my_requests'));
  assert.equal(text(bot), [
    '📨 My requests · ⏳ Waiting',
    '',
    '1. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd',
    '    11Dec·01 · 2h · ⏳ with the dispatcher',
  ].join('\n'));
  assert.ok(!text(bot).includes('R-TR20') && !text(bot).includes('Transfer stock'));
  assert.deepEqual(rowsOf(bot), [
    ['⏳ Waiting · 1 ✓|myr:l:m:w:0', '✅ Approved · 0|myr:l:m:a:0', '❌ Rejected · 0|myr:l:m:r:0'],
    ['1|myr:o:m:w:0:TR-20261211-001'],
    ['🏠 Menu|act:__back__'],
  ]);
});

test('the other stages keep their waiting words', async () => {
  QUEUE = [
    trf('TR-20261211-002', { ...facts, stage: 'admin_review' }, { createdAt: ago(6) }),
    trf('TR-20261211-003', { ...facts, stage: 'in_transit', bales: ['801', '802', '803', '821', '822', '901', '902'] }, { createdAt: ago(30) }),
  ];
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cq(AMINA, 'act:my_requests'));
  assert.equal(text(bot), [
    '📨 My requests · ⏳ Waiting',
    '',
    '1. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd',
    '    11Dec·02 · 6h · 🛂 with an admin to approve',
    '2. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd',
    '    11Dec·03 · 1d · 🚚 on the road, with the receiver',
  ].join('\n'));
});

test('decided: received / closed with who, under the transfer\'s own reference', async () => {
  QUEUE = [
    trf('TR-20261211-004', { ...facts, stage: 'in_transit', bales: ['801', '802', '803', '821', '822', '901', '902'] },
      { status: 'approved', resolvedAt: ago(1), approver: 'Ngozi' }),
    trf('TR-20261211-005', facts, { status: 'rejected', resolvedAt: ago(1), approver: 'Bello' }),
  ];
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cq(AMINA, 'myr:l:m:a:0'));
  assert.match(text(bot), /\n1\. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd\n {4}11Dec·04 · ✅ received \d{2}-[A-Z][a-z]{2} \d{2}:\d{2} · Ngozi$/);
  await controller.handleCallbackQuery(bot, cq(AMINA, 'myr:l:m:r:0'));
  assert.match(text(bot), /\n1\. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd\n {4}11Dec·05 · ❌ closed \d{2}-[A-Z][a-z]{2} \d{2}:\d{2} · Bello$/);
});

test('the customer words: to be named, a new customer waiting, not approved, store stock, no facts', () => {
  const words = (extra) => myRequests.transferWords(trf('TR-20261211-006', extra));
  assert.equal(words({ purpose: { code: 'customer' } }), 'Transfer · LAG▸KAN · 7B · customer to be named');
  assert.equal(words({ purpose: { code: 'customer' }, customerPending: { name: 'Arewa Stores', state: 'waiting' } }), 'Transfer · LAG▸KAN · 7B · Arewa Stores 🆕');
  assert.equal(words({ purpose: { code: 'customer' }, customerPending: { name: 'Arewa Stores', state: 'refused' } }), 'Transfer · LAG▸KAN · 7B · Arewa Stores · ⚠️ not approved');
  assert.equal(words({ purpose: { code: 'stock' }, expectedOn: '2026-12-18' }), 'Transfer · LAG▸KAN · 7B');
  assert.equal(words({}), 'Transfer · LAG▸KAN · 7B', 'a transfer raised before TRF-25');
  // part of the load received: the chips' own fraction
  assert.equal(myRequests.transferWords(trf('TR-20261211-007', { ...facts, stage: 'in_transit', bales: ['1', '2', '3'], receivedBales: ['1'] })),
    'Transfer · LAG▸KAN · 1/3B · Sample Buyer Ltd');
});

test('a name with Markdown signs is printed as typed: the list is plain text', async () => {
  QUEUE = [trf('TR-20261211-008', { ...facts, customer: 'A_B *Stores*' })];
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cq(AMINA, 'act:my_requests'));
  assert.ok(text(bot).includes('1. Transfer · LAG▸KAN · 7B · A_B *Stores*'));
  assert.equal(card(bot).args.opts.parse_mode, undefined, 'no parse mode: nothing to escape, nothing refused');
});

test('another request type keeps its R-XXXX reference and its own line', () => {
  const [l1, l2] = myRequests.rowLines({ requestId: 'bbbb2222-0000-4000-8000-000000000002', status: 'pending', createdAt: ago(3), actionJSON: { action: 'return_bundle', customer: 'CJE' } }, 1, { now: NOW });
  assert.equal(l1, '1. Return goods · CJE');
  assert.match(l2, /^ {4}R-BBBB · 3h · /);
});

test('a number opens the transfer\'s own view, with ⬅ Back to the same list — never the approval status card', async () => {
  QUEUE = [trf('TR-20261211-009', facts)];
  const seen = [];
  const orig = transferFlow.showActionCard;
  transferFlow.showActionCard = async (bot, query, requestId, opts) => { seen.push({ from: String(query.from.id), requestId, opts }); return true; };
  try {
    const bot = createFakeBot();
    await controller.handleCallbackQuery(bot, cq(AMINA, 'myr:o:m:w:0:TR-20261211-009'));
    assert.deepEqual(seen, [{ from: AMINA, requestId: 'TR-20261211-009', opts: { backCb: 'myr:l:m:w:0' } }]);
    const sent = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => String(c.args.text));
    assert.ok(!sent.some((t) => /Waiting on approval|0 of 1 signed|📋 Request/.test(t)), 'no status card');
    assert.ok(!bot.calls.some((c) => JSON.stringify(c.args).includes('apg:nudge')), 'no Remind approvers');

    // an admin, from 👥 Everyone, page and group kept on the way back
    seen.length = 0;
    await controller.handleCallbackQuery(createFakeBot(), cq(NGOZI, 'myr:o:e:w:0:TR-20261211-009'));
    assert.deepEqual(seen[0].opts, { backCb: 'myr:l:e:w:0' });
  } finally { transferFlow.showActionCard = orig; }
});

test('the real transfer view, opened by an admin from My Requests, carries ⬅ Back to that list', async () => {
  QUEUE = [trf('TR-20261211-010', facts, { status: 'approved', resolvedAt: ago(1), approver: 'Ngozi' })];
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cq(NGOZI, 'myr:o:e:a:0:TR-20261211-010'));
  assert.match(text(bot), /^🚚 \*11Dec·10\*/);
  assert.ok(rowsOf(bot).at(-1).includes('⬅ Back|myr:l:e:a:0'), JSON.stringify(rowsOf(bot)));
});

test('an employee still cannot open someone else\'s transfer from My Requests', async () => {
  QUEUE = [trf('TR-20261211-011', facts, { user: 'r1' })];
  let called = false;
  const orig = transferFlow.showActionCard;
  transferFlow.showActionCard = async () => { called = true; return true; };
  try {
    const bot = createFakeBot();
    await controller.handleCallbackQuery(bot, cq(AMINA, 'myr:o:m:w:0:TR-20261211-011'));
    assert.equal(called, false);
    assert.match(text(bot), /That request is no longer on this list\.$/);
  } finally { transferFlow.showActionCard = orig; }
});
