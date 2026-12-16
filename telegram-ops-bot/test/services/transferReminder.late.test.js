'use strict';
/**
 * TRF-25 §6 — the late notice. ONE notice per transfer, once, at the first
 * hourly check after its needed-by day has passed (Lagos), to the person who
 * raised it and to every admin, whatever the stage. It runs on every hourly
 * call by itself: not gated by the reminder window, by reminders being on,
 * or by the ten-oldest cap. Told once: memory, plus the Postgres
 * `late_told` events across restarts.
 *
 * Made-up people, stores and customers only; `today` is passed in, so no
 * assertion depends on the day the suite runs.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,d1,r1,x9';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const SRC = path.join(__dirname, '../../src');
const { createFakeBot } = require('../helpers/fakeBot');
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const pg = require(path.join(SRC, 'repositories/transfersPgRepository'));
const customerRegion = require(path.join(SRC, 'services/customerRegion'));
const reminder = require(path.join(SRC, 'services/transferReminder'));

const TODAY = '2026-12-15';                       // the day after 14-Dec
const NOW = Date.parse('2026-12-15T00:10:00Z');
const ago = (h) => new Date(NOW - h * 3600000).toISOString();

let rows = [];
approvalQueueRepository.getAllPending = async () => rows.map((r) => JSON.parse(JSON.stringify(r)));
approvalQueueRepository.getByRequestId = async (id) => { const r = rows.find((x) => x.requestId === id); return r ? JSON.parse(JSON.stringify(r)) : null; };
let settings = { APPROVAL_REMINDER_HOURS: 6, TRANSFER_STALE_DAYS: 0 };
settingsRepository.getAll = async () => ({ ...settings });
const USERS = [
  { user_id: '4242', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: 'd1', name: 'Bello', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'r1', name: 'Tunde', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: 'x9', name: 'Chidi', role: 'employee', status: 'active', warehouses: ['Lagos'] },
];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
customerRegion.regionMap = async () => ({ regions: [], placeRegion: new Map() });

// The Postgres transfer events: null = no database.
let pgTold = null;
let pgEvents = [];
pg.refsWithEvent = async (kind) => (kind === 'late_told' && pgTold ? new Set(pgTold) : pgTold);
pg.event = async (ref, kind, actor, detail) => { pgEvents.push({ ref, kind, actor, detail }); return true; };

const lines = [{ design: '9006', shade: '3', qty: 3 }, { design: '9006', shade: '5', qty: 2 }, { design: '44200', shade: '', qty: 2 }];
const trf = (id, stage, extra = {}) => ({
  requestId: id, user: '4242', status: 'pending', createdAt: ago(3 * 24),
  actionJSON: {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines, dispatcher: 'd1', receiver: 'r1', stage,
    purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: '2026-12-14',
    ...extra,
  },
});
const to = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === String(id));
const lateTo = (bot, id) => to(bot, id).filter((c) => / is late/.test(c.args.text));
const allLate = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' && / is late/.test(c.args.text));
const buttons = (m) => m.args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));

function reset() {
  reminder._resetForTests();
  pgTold = null;
  pgEvents = [];
  settings = { APPROVAL_REMINDER_HOURS: 6, TRANSFER_STALE_DAYS: 0 };
}

test('a late transfer: one notice to the requester and to each admin, in the layout of §6', async () => {
  reset();
  rows = [trf('TR-20261211-001', 'requested')];
  const bot = createFakeBot();
  assert.equal(await reminder.sweepLate(bot, { today: TODAY }), 1);
  for (const who of ['4242', '777', '888']) {
    const m = lateTo(bot, who);
    assert.equal(m.length, 1, `${who} told once`);
    const t = m[0].args.text.split('\n');
    assert.equal(t[0], '⚠️ *11Dec·01 · 🔴 LAG▸KAN · 7B* is late');
    assert.equal(t[1], '👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 1d late');
    assert.match(t[2], /^⏳ \*With Bello to dispatch\* · raised by Amina/);
    assert.equal(t.length, 3);
    assert.equal(m[0].args.opts.parse_mode, 'Markdown');
    assert.deepEqual(buttons(m[0]), [['🔍 View details|trf:info:TR-20261211-001']]);
  }
  assert.equal(lateTo(bot, 'd1').length, 0, 'the dispatcher is not told late');
  assert.equal(lateTo(bot, 'r1').length, 0, 'the receiver is not told late');
  assert.equal(lateTo(bot, 'x9').length, 0, 'a bystander is not told');
});

test('told once: a second pass, an hour later, says nothing', async () => {
  reset();
  rows = [trf('TR-20261211-001', 'requested')];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  assert.equal(await reminder.sweepLate(bot, { today: TODAY }), 0);
  assert.equal(await reminder.sweepLate(bot, { today: '2026-12-16' }), 0, 'nor the next day');
  assert.equal(allLate(bot).length, 3);
});

test('not told again after the date was moved — even when it becomes late again', async () => {
  reset();
  rows = [trf('TR-20261211-001', 'requested')];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  rows = [trf('TR-20261211-001', 'requested', { expectedOn: '2026-12-16' })];
  assert.equal(await reminder.sweepLate(bot, { today: '2026-12-15' }), 0, 'not late any more');
  assert.equal(await reminder.sweepLate(bot, { today: '2026-12-18' }), 0, 'late again: still not told twice');
  assert.equal(allLate(bot).length, 3);
});

test('a requester who is an admin is told once, not twice', async () => {
  reset();
  rows = [{ ...trf('TR-20261211-001', 'requested'), user: '777' }];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  assert.equal(lateTo(bot, '777').length, 1);
  assert.equal(lateTo(bot, '888').length, 1);
  assert.equal(allLate(bot).length, 2);
});

test('nothing for a transfer that is not late, has no date, is closed, has no facts, or whose goods are all reported', async () => {
  reset();
  rows = [
    trf('TR-20261211-002', 'requested', { expectedOn: '2026-12-15' }),           // today: not late yet
    trf('TR-20261211-003', 'requested', { expectedOn: undefined }),              // no date
    { ...trf('TR-20261211-004', 'in_transit', { bales: ['801'] }), status: 'approved' }, // closed
    (() => { const r = trf('TR-20261211-005', 'requested'); delete r.actionJSON.purpose; delete r.actionJSON.expectedOn; return r; })(),
    trf('TR-20261211-006', 'in_transit', {                                        // every bale reported
      bales: ['801', '802'], pendingReceipt: 1,
      receiptReports: [{ n: 1, status: 'pending', bales: ['801', '802'], on: '2026-12-14' }],
    }),
  ];
  const bot = createFakeBot();
  assert.equal(await reminder.sweepLate(bot, { today: TODAY }), 0);
  assert.equal(allLate(bot).length, 0);
});

test('late whatever the stage — also while it waits on an admin — and with part of the load still to come', async () => {
  reset();
  rows = [
    trf('TR-20261211-007', 'admin_review', { pendingDispatch: { submittedBy: 'd1', submittedAt: ago(48), bales: ['801'] } }),
    trf('TR-20261211-008', 'in_transit', { bales: ['801', '802', '803'], receivedBales: ['801'] }),
  ];
  const bot = createFakeBot();
  assert.equal(await reminder.sweepLate(bot, { today: '2026-12-16' }), 2);
  const amina = lateTo(bot, '4242').map((m) => m.args.text);
  assert.ok(amina.some((t) => t.startsWith('⚠️ *11Dec·07 · 🛂 LAG▸KAN · ') && t.includes('⚠️ 2d late')));
  assert.ok(amina.some((t) => t.includes('11Dec·08') && t.includes('📅 14-Dec · 2 of 3 still to come · ⚠️ 2d late')), amina.join('\n---\n'));
});

test('a customer still to be named: 👤 Name the customer above View details, for a reader who may name', async () => {
  reset();
  const row = trf('TR-20261211-009', 'requested');
  delete row.actionJSON.customer; delete row.actionJSON.customerId;
  rows = [row];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  for (const who of ['4242', '777']) {
    const m = lateTo(bot, who)[0];
    assert.equal(m.args.text.split('\n')[1], '👤 customer to be named · 📅 14-Dec · ⚠️ 1d late');
    assert.deepEqual(buttons(m), [['👤 Name the customer|trf:nc:TR-20261211-009'], ['🔍 View details|trf:info:TR-20261211-009']], who);
  }
  // A requester whose own area does not hold the destination may not name.
  reset();
  rows = [{ ...row, actionJSON: { ...row.actionJSON, to: 'Port Harcourt' } }];
  const bot2 = createFakeBot();
  await reminder.sweepLate(bot2, { today: TODAY });
  assert.deepEqual(buttons(lateTo(bot2, '4242')[0]), [['🔍 View details|trf:info:TR-20261211-009']]);
  assert.equal(buttons(lateTo(bot2, '777')[0]).length, 2, 'an admin may name anywhere');
});

test('a customer name with Markdown signs is escaped (Telegram would refuse the card)', async () => {
  reset();
  rows = [trf('TR-20261211-010', 'requested', { customer: 'A_B *Stores*' })];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  assert.match(lateTo(bot, '777')[0].args.text, /👤 A\\_B \\\*Stores\\\* · 📅 14-Dec/);
});

test('every open transfer is looked at, not only the ten oldest', async () => {
  reset();
  rows = Array.from({ length: 14 }, (_, i) => trf(`TR-20261211-${String(i + 1).padStart(3, '0')}`, 'requested'));
  const bot = createFakeBot();
  assert.equal(await reminder.sweepLate(bot, { today: TODAY }), 14);
});

test('the pass runs on every hourly sweep: inside the reminder window, and with reminders switched off', async () => {
  reset();
  rows = [];
  const bot = createFakeBot();
  await reminder.sweep(bot, { now: NOW, today: TODAY });               // opens the holder window
  rows = [trf('TR-20261211-011', 'requested')];
  assert.equal(await reminder.sweep(bot, { now: NOW + 3600000, today: TODAY }), 0, 'no holder card inside the window');
  assert.equal(allLate(bot).length, 3, 'but the late notice went out');

  reset();
  settings = { APPROVAL_REMINDER_HOURS: 0, REMINDER_HOURS_ADMIN: 0 };
  rows = [trf('TR-20261211-012', 'requested')];
  const bot2 = createFakeBot();
  assert.equal(await reminder.sweep(bot2, { now: NOW, today: TODAY }), 0);
  assert.equal(allLate(bot2).length, 3, 'reminders off: the late notice still goes out');
});

test('with a database: the event is kept, and a notice told before a restart is not repeated', async () => {
  reset();
  pgTold = [];
  rows = [trf('TR-20261211-013', 'requested')];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  assert.equal(pgEvents.length, 1);
  assert.equal(pgEvents[0].ref, 'TR-20261211-013');
  assert.equal(pgEvents[0].kind, 'late_told');
  assert.deepEqual(pgEvents[0].detail.to.sort(), ['4242', '777', '888']);

  // a restart: memory is gone, the database remembers
  reminder._resetForTests();
  pgTold = ['TR-20261211-013'];
  const bot2 = createFakeBot();
  assert.equal(await reminder.sweepLate(bot2, { today: TODAY }), 0);
  assert.equal(allLate(bot2).length, 0);
});

test('without a database: memory alone keeps it once (a restart may repeat once — accepted)', async () => {
  reset();
  pgTold = null;
  rows = [trf('TR-20261211-014', 'requested')];
  const bot = createFakeBot();
  await reminder.sweepLate(bot, { today: TODAY });
  await reminder.sweepLate(bot, { today: TODAY });
  assert.equal(allLate(bot).length, 3);
});

test('a notice that reached nobody is not recorded, and is tried again at the next tick', async () => {
  reset();
  pgTold = [];
  rows = [trf('TR-20261211-015', 'requested')];
  const dead = createFakeBot();
  dead.sendMessage = async () => { throw new Error('Forbidden: bot was blocked by the user'); };
  assert.equal(await reminder.sweepLate(dead, { today: TODAY }), 0);
  assert.equal(pgEvents.length, 0, 'nothing recorded');
  const bot = createFakeBot();
  assert.equal(await reminder.sweepLate(bot, { today: TODAY }), 1);
  assert.equal(allLate(bot).length, 3);
});

test('a queue that cannot be read: nothing is sent and nothing throws', async () => {
  reset();
  const orig = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => { throw new Error('quota'); };
  try {
    const bot = createFakeBot();
    assert.equal(await reminder.sweepLate(bot, { today: TODAY }), 0);
    assert.equal(allLate(bot).length, 0);
  } finally { approvalQueueRepository.getAllPending = orig; }
});

test('the stale warning and the holder card stay as they were beside a late notice', async () => {
  reset();
  settings = { APPROVAL_REMINDER_HOURS: 6 };                    // TRANSFER_STALE_DAYS default 3
  rows = [{ ...trf('TR-20261211-016', 'requested'), createdAt: ago(5 * 24) }];
  const bot = createFakeBot();
  await reminder.sweep(bot, { now: NOW, today: TODAY });
  const stale = to(bot, '777').filter((m) => /has waited/.test(m.args.text));
  assert.equal(stale.length, 1);
  assert.equal(stale[0].args.text, '⚠️ *11Dec·16 · 🔴 LAG▸KAN · 7B* has waited *5d* on Bello to dispatch.');
  assert.equal(to(bot, 'd1').filter((m) => /Reminder — this transfer is still waiting/.test(m.args.text)).length, 1);
});
