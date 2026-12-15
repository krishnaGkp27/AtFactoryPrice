'use strict';

/**
 * EDB-3 — a bale switch AFTER ✅ Send, through the real doors: the approval
 * and the rejection on the admins' own buttons (approve:/reject: through the
 * real controller and approvalEvents), the 🛂 Approvals inbox, the hourly
 * reminder and 📨 My Requests. Spec specs/EDB-3_BALE_SWITCH.md sections 4
 * (steps 6 and 7) and 5. The freeze while a switch waits is in
 * baleSwitchFreeze.test.js.
 *
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 31 Abdul
 * (dispatch, the store), 32 Sani (warehouse, another store). Offline.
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
const telegramMarkdown = require('../helpers/telegramMarkdown');

const src = (p) => require(path.join(SRC, p));

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];

const KANO = 'Kano office';
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1', '', '9059', o.shade, String(than), String(yards), 'available', o.wh || KANO, '1450', '2026-12-01',
  '', '', '', '', '2026-12-01T08:00:00.000Z', 'fabric', `BAL-20261201-${pkg}-${than}`, '2026-12-01', 'GRN-7', '', 'Dec26', '',
];
const bale = (pkg, lengths, o) => lengths.map((y, i) => inv(pkg, i + 1, y, o));
const PAIR = (wh = KANO) => [...bale('759', [30, 30, 30, 30, 30], { shade: '7', wh }), ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4', wh })];

let fake;
let restore;
function world(inventory = PAIR()) {
  if (restore) restore();
  fake = createFakeSheets({
    Inventory: [INV_HEADER, ...inventory],
    BaleMovements: [MOVE_HEADER],
    ApprovalQueue: [QUEUE_HEADER],
    AuditLog: [AUDIT_HEADER],
  });
  restore = installFakeSheets(fake);
  src('repositories/inventoryRepository').invalidateCache();
}
world();
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = src('utils/sessionStore');
const usersRepository = src('repositories/usersRepository');
const settingsRepository = src('repositories/settingsRepository');
const approvalQueueRepository = src('repositories/approvalQueueRepository');
const adminNotice = src('services/adminNotice');
const baleSwitch = src('services/baleSwitch');
const inbox = src('flows/approvalsInboxFlow');
const reminder = src('services/approvalReminder');

const RID = '4f72aaaa-0000-4000-8000-000000000001';
src('utils/idGenerator').requestId = () => RID;
const NAMES = { 777: 'Krishna', 888: 'Musa', 999: 'Office' };
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: NAMES[id] || `User${id}` });
const STAFF = (wh = KANO) => [
  { user_id: '31', name: 'Abdul', status: 'active', department: 'Dispatch', warehouses: [wh] },
  { user_id: '32', name: 'Sani', status: 'active', department: 'Warehouse', warehouses: ['Lagos'] },
  { user_id: '888', name: 'Musa', status: 'active', department: 'Dispatch', warehouses: [wh] },
];
usersRepository.getAll = async () => STAFF();
settingsRepository.getAll = async () => ({});
src('services/usageTracker').track = () => {};

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const invRows = () => fake._store.get('Inventory').slice(1).map((r) => [...r]);
const colA = () => fake._store.get('Inventory').slice(1).map((r) => String(r[0]));
const withoutAandP = (rows) => rows.map((r) => r.filter((_, i) => i !== 0 && i !== 15));
const queueRow = () => fake._store.get('ApprovalQueue')[1];
const textsTo = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.text);
const lastRendered = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const kbRows = (c) => c.args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const STAMP = '\\d{2}-[A-Z][a-z]{2} \\d{2}:\\d{2}';

/** A bot that refuses what Telegram refuses, and keeps every refusal. */
function strictBot() {
  const bot = telegramMarkdown.strict(createFakeBot());
  bot.refused = [];
  for (const m of ['sendMessage', 'editMessageText', 'editMessageCaption', 'sendPhoto']) {
    const f = bot[m];
    bot[m] = async (...a) => { try { return await f(...a); } catch (e) { bot.refused.push(`${m}: ${e.message}`); throw e; } };
  }
  return bot;
}

/** The admins' notices go to this bot (an executor holds no bot of its own). */
function bound(bot) { adminNotice.bind(bot); return bot; }
test.afterEach(() => { adminNotice.bind(null); usersRepository.getAll = async () => STAFF(); });

/** Drive the door: 759 → 756, a photo for 759, a FILE for 756, ✅ Send. */
async function raiseThroughDoor(bot) {
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('759 to 756'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'small' }, { file_id: 'PH-759', file_unique_id: 'U759' }] });
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, document: { file_id: 'DOC-756', file_unique_id: 'U756', mime_type: 'image/jpeg' } });
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  const row = queueRow();
  assert.ok(row && row[0] === RID && row[4] === 'pending', 'the switch is waiting');
  return JSON.parse(row[2]);
}

/** The same request, pushed straight onto the queue (as the unit test does). */
async function raiseDirect({ createdAt = new Date(Date.now() - 3 * 3600e3).toISOString() } = {}) {
  const all = await src('repositories/inventoryRepository').getAll(true);
  const a = baleSwitch.baleFor(all, '759', null);
  const b = baleSwitch.baleFor(all, '756', null);
  const aj = baleSwitch.payloadFor({
    a: { label: a.label, rows: a.rows }, b: { label: b.label, rows: b.rows },
    photos: [{ bale: '759', file_id: 'PH-759', kind: 'photo' }, { bale: '756', file_id: 'DOC-756', kind: 'document' }], userId: '777',
  });
  fake._store.get('ApprovalQueue').push([RID, '777', JSON.stringify(aj), 'All bale switch operations require 2nd admin approval.', 'pending', createdAt, '', '']);
  return aj;
}

const NOW_LINES = '759 is now 9059 · shade 4 · 6 thans · 172 yd\n756 is now 9059 · shade 7 · 5 thans · 150 yd';
const NOTICE = `🔁 Bales 759 and 756 were switched on the sheet · R-4F72\n${NOW_LINES}\nAsked by Krishna · approved by Musa`;
const STORE_LINE = '🔁 Bales 759 and 756: the records were corrected.\n759 is 9059 · shade 4 · 6 thans · 172 yd\n756 is 9059 · shade 7 · 5 thans · 150 yd\nThe labels on the bales stay as they are.';
const SWITCHED_A = ['756', '756', '756', '756', '756', '759', '759', '759', '759', '759', '759'];
const UNTOUCHED_A = ['759', '759', '759', '759', '759', '756', '756', '756', '756', '756', '756'];

/* ── 1 · the approval, on the admins' own buttons ────────────────────── */

test('1. Approve: the asker is refused by the queue\'s own guard; another admin switches the bales, and everyone is told', async () => {
  world();
  const door = createFakeBot();
  await raiseThroughDoor(door);
  // The admins' card carries the button this test taps; the asker holds none.
  const card = door.calls.find((c) => c.method === 'sendMessage' && String(c.args.chatId) === '888');
  assert.deepEqual(card.args.opts.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`approve:${RID}`, `reject:${RID}`]);
  assert.ok(!door.calls.some((c) => c.method === 'sendMessage' && String(c.args.chatId) === '777'), 'the asker gets no card');
  const before = invRows();
  const audits = fake._store.get('AuditLog').length;

  // the asker: refused by the queue's own guard, nothing changes
  const own = bound(createFakeBot());
  await controller.handleCallbackQuery(own, cb(`approve:${RID}`, '777'));
  assert.deepEqual(own.calls.map((c) => [c.method, c.args.opts && c.args.opts.text]), [
    ['answerCallbackQuery', '🔒 You cannot approve your own request — a second admin must review it.'],
  ]);
  assert.deepEqual(colA(), UNTOUCHED_A);
  assert.deepEqual(invRows(), before);
  assert.equal(queueRow()[4], 'pending');
  assert.equal(fake._store.get('AuditLog').length, audits, 'no audit line');

  // another admin: switched
  const bot = bound(createFakeBot());
  await controller.handleCallbackQuery(bot, cb(`approve:${RID}`, '888'));
  assert.deepEqual(colA(), SWITCHED_A, 'column A exchanged, row by row');
  assert.deepEqual(withoutAandP(invRows()), withoutAandP(before), 'no other cell of any row changed');
  assert.ok(invRows().every((r, i) => r[15] !== before[i][15]), 'the updated-at cell is stamped on every row of both bales');
  assert.equal(queueRow()[4], 'approved');
  assert.equal(queueRow()[7], 'Musa');

  // the approver's reply carries the note of spec section 5
  assert.deepEqual(textsTo(bot, '888'), [`✅ Request ${RID} approved by Musa. Changes applied.\n🔁 Bales 759 and 756 are switched.\n${NOW_LINES}`]);
  // the requester's closing card
  const closing = textsTo(bot, '777');
  assert.equal(closing.length, 1);
  assert.match(closing[0], new RegExp(`^✅ Approved · 1 of 1\\n🔁 Bale switch · 759 ⇄ 756 · Kano office\\n✅ Musa · ${STAMP}\\n🔁 Bales 759 and 756 are switched\\.\\n`));
  assert.ok(closing[0].endsWith(`\n${NOW_LINES}\nRef R-4F72`));
  // every OTHER admin: the notice of step 7
  assert.deepEqual(textsTo(bot, '999'), [NOTICE]);
  // the store's dispatch and warehouse people (admins left out, another store left out)
  assert.deepEqual(textsTo(bot, '31'), [STORE_LINE]);
  assert.doesNotMatch(STORE_LINE, /sheet/i);
  assert.deepEqual(textsTo(bot, '32'), [], 'a person of another store is not told');
  assert.deepEqual([...new Set(bot.calls.filter((c) => c.method === 'sendMessage').map((c) => String(c.args.chatId)))].sort(), ['31', '777', '888', '999']);

  // a later tap on a decided request is dead
  const late = bound(createFakeBot());
  await controller.handleCallbackQuery(late, cb(`approve:${RID}`, '999'));
  assert.deepEqual(colA(), SWITCHED_A);
  assert.match(textsTo(late, '999')[0], new RegExp(`^ℹ️ Request ${RID} was already approved on .+ — no change made\\.$`));
});

/* ── 2 · Reject ──────────────────────────────────────────────────────── */

test('2a. Reject before any approval: the request is rejected and nothing changed', async () => {
  world();
  await raiseDirect();
  const before = invRows();
  const bot = bound(createFakeBot());
  await controller.handleCallbackQuery(bot, cb(`reject:${RID}`, '888'));
  assert.equal(queueRow()[4], 'rejected');
  assert.deepEqual(invRows(), before);
  assert.equal(fake._store.get('BaleMovements').length, 1, 'no history row');
  assert.deepEqual(textsTo(bot, '888'), [`❌ Request ${RID} rejected.`]);
  assert.match(textsTo(bot, '777')[0], new RegExp(`^❌ Rejected by Musa · ${STAMP}\\n🔁 Bale switch · 759 ⇄ 756 · Kano office\\nRef R-4F72$`));
  assert.deepEqual(textsTo(bot, '999'), []);
});

test('2b. a switch written by an Approve that could not close the request: Reject is refused, the next Approve closes it and changes nothing', async () => {
  world();
  await raiseDirect();
  const realStatus = approvalQueueRepository.updateStatus;
  let fail = true;
  approvalQueueRepository.updateStatus = async (...a) => { if (fail) { fail = false; throw new Error('socket hang up'); } return realStatus(...a); };
  try {
    const first = bound(createFakeBot());
    await controller.handleCallbackQuery(first, cb(`approve:${RID}`, '888'));
    assert.deepEqual(colA(), SWITCHED_A, 'the switch is written');
    assert.equal(queueRow()[4], 'pending', 'only the request stayed open');
    assert.deepEqual(textsTo(first, '888'), [`⚠️ Error processing request ${RID}: Applied. Only the request could not be marked approved (socket hang up). Tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.`]);
    assert.deepEqual(textsTo(first, '999'), [], 'nobody is told of a switch whose request is not closed');
    const after = invRows();
    const moves = fake._store.get('BaleMovements').length;

    const rej = bound(createFakeBot());
    await controller.handleCallbackQuery(rej, cb(`reject:${RID}`, '999'));
    assert.deepEqual(textsTo(rej, '999'), ['⚠️ Rejection failed: this switch is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.']);
    assert.equal(queueRow()[4], 'pending');
    assert.deepEqual(invRows(), after);

    const close = bound(createFakeBot());
    await controller.handleCallbackQuery(close, cb(`approve:${RID}`, '999'));
    assert.deepEqual(invRows(), after, 'the bales are not switched back');
    assert.equal(fake._store.get('BaleMovements').length, moves, 'no second history row');
    assert.equal(queueRow()[4], 'approved');
    // The Approver cell and the reply name both: the admin whose Approve wrote
    // the switch, then the one whose tap closed the request.
    assert.deepEqual(textsTo(close, '999'), [`✅ Request ${RID} approved by Musa + Office. Changes applied.\n🔁 Bales 759 and 756 were already switched by an earlier approval. This tap closed the request and changed nothing again.`]);
    assert.deepEqual(textsTo(close, '888'), [`🔁 Bales 759 and 756 were switched on the sheet · R-4F72\n${NOW_LINES}\nAsked by Krishna · approved by Musa · closed by Office`]);
    assert.deepEqual(textsTo(close, '31'), [STORE_LINE]);
    assert.equal(queueRow()[7], 'Musa + Office', 'the Approver cell names who wrote it and who closed it');
    assert.equal(fake._store.get('AuditLog').slice(1).filter((r) => r[1] === 'switch_bales').length, 1);
  } finally { approvalQueueRepository.updateStatus = realStatus; }
});

/* ── 3 · 🛂 Approvals ────────────────────────────────────────────────── */

const BLOCKS = (before, after) => [
  '🔁 Switch two bales',
  '🏭 Kano office · 🚢 Dec26',
  '',
  before,
  '759 · 9059 · shade 7 · 5 thans · 150 yd',
  '756 · 9059 · shade 4 · 6 thans · 172 yd',
  '',
  after,
  '759 · 9059 · shade 4 · 6 thans · 172 yd',
  '756 · 9059 · shade 7 · 5 thans · 150 yd',
].join('\n');

test('3. the inbox: listed in Stock intake with the dual badge; the card is the approval summary with one chip per photo; the decided record too', async () => {
  world();
  const aj = await raiseDirect({ createdAt: new Date().toISOString() });
  const bot = createFakeBot();
  sessionStore.clear('888');
  await inbox.start(bot, '888', '888', null);
  assert.equal(kbRows(lastRendered(bot))[0][0], '📦 Stock intake — 1 ⚠️ 🟢today|abx:cat:intake', 'the dual badge');
  await inbox.handleCallback(bot, cb('abx:cat:intake', '888'));
  const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short' });
  assert.deepEqual(kbRows(lastRendered(bot))[0], [`🟢 ${today} · bale switch · Krishna|abx:i:0`]);
  await inbox.handleCallback(bot, cb('abx:i:0', '888'));
  const item = lastRendered(bot);
  // In 🛂 Approvals the two photos open from the chips under the card: "below".
  assert.equal(item.args.text, `${baleSwitch.approvalSummary(aj, { chips: true })}\n\n_Requested by Krishna · today · R-4F72_`);
  assert.match(item.args.text, /📷 Two photos below: bale 759, bale 756\./);
  assert.equal(baleSwitch.approvalSummary(aj), `${BLOCKS('On the sheet now', 'After the switch')}\n\n📷 Two photos above: bale 759, bale 756.\nChecked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.`);
  assert.deepEqual(kbRows(item), [
    [`✅ Approve|abx:ok:${RID}`, `❌ Reject|abx:no:${RID}`],
    ['📷 Bale 759|abx:doc:0', '📷 Bale 756|abx:doc:0:1'],
    ['⬅ Back to list|abx:back'],
    ['❌ Close|abx:close'],
  ]);
  await inbox.handleCallback(bot, cb('abx:doc:0', '888'));
  await inbox.handleCallback(bot, cb('abx:doc:0:1', '888'));
  const files = bot.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendDocument');
  assert.deepEqual(files.map((c) => [c.method, c.args.photo || c.args.doc, c.args.opts.caption]), [
    ['sendPhoto', 'PH-759', '📷 Bale 759 — R-4F72'],
    ['sendDocument', 'DOC-756', '📷 Bale 756 — R-4F72'],
  ], 'each in the form it was sent, no refused attempt first');
  // Both pictures stay on screen together: the second chip does not take the first one down.
  assert.equal(bot.callsTo('deleteMessage').length, 0, 'the first photo is still there when the second arrives');
  // The same chip again replaces only its own earlier copy.
  await inbox.handleCallback(bot, cb('abx:doc:0:1', '888'));
  assert.equal(bot.callsTo('deleteMessage').length, 1, 'only the earlier copy of bale 756 comes down');
  assert.equal(bot.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendDocument').length, 3);
  // Any other inbox tap sweeps every peek, as before.
  await inbox.handleCallback(bot, cb('abx:back', '888'));
  assert.equal(bot.callsTo('deleteMessage').length, 3, 'both pictures come down when the admin leaves the card');
  await inbox.handleCallback(bot, cb('abx:i:0', '888'));

  // approved → the decided record
  const ok = bound(createFakeBot());
  await controller.handleCallbackQuery(ok, cb(`approve:${RID}`, '888'));
  assert.equal(queueRow()[4], 'approved');
  const rec = createFakeBot();
  sessionStore.clear('888');
  await inbox.start(rec, '888', '888', null);
  await inbox.handleCallback(rec, cb('abx:cat:decided', '888'));
  assert.deepEqual(kbRows(lastRendered(rec))[0], [`✅ ${today} · bale switch · Krishna|abx:i:0`]);
  await inbox.handleCallback(rec, cb('abx:i:0', '888'));
  const record = lastRendered(rec);
  const day = record.args.text.match(/ · (\d{2}-[A-Z][a-z]{2}-\d{4}) — no action needed\._$/);
  assert.ok(day, record.args.text);
  assert.equal(record.args.text, `${BLOCKS('When it was sent', 'The switch asked for')}\n\n✅ _Already approved by Musa · ${day[1]} — no action needed._`);
  assert.deepEqual(kbRows(record), [
    ['📷 Bale 759|abx:doc:0', '📷 Bale 756|abx:doc:0:1'],
    ['⬅ Back to list|abx:back'],
    ['❌ Close|abx:close'],
  ]);
  await inbox.handleCallback(rec, cb('abx:doc:0:1', '888'));
  assert.equal(rec.calls.filter((c) => c.method === 'sendDocument').pop().args.doc, 'DOC-756');
  await inbox.handleCallback(rec, cb('abx:doc:0', '888'));
  assert.equal(rec.calls.filter((c) => c.method === 'sendPhoto').pop().args.photo, 'PH-759');
});

/* ── 4 · the hourly reminder ─────────────────────────────────────────── */

test('4. the reminder: both pictures, then the card, to the admins who have not signed; never the asker', async () => {
  world();
  await raiseDirect();
  const saved = settingsRepository.getAll;
  settingsRepository.getAll = async () => ({ APPROVAL_REMINDER_HOURS: 6 });
  try {
    reminder._resetForTests();
    const bot = createFakeBot();
    const sent = await reminder.sweep(bot, { now: Date.now() });
    assert.equal(sent, 1);
    const seen = bot.calls.filter((c) => ['sendMessage', 'sendPhoto', 'sendDocument'].includes(c.method))
      .map((c) => [c.method, String(c.args.chatId), c.args.photo || c.args.doc || (/Approval required/.test(c.args.text) ? 'CARD' : c.args.text)]);
    assert.deepEqual(seen, [
      ['sendPhoto', '888', 'PH-759'],
      ['sendPhoto', '999', 'PH-759'],
      ['sendDocument', '888', 'DOC-756'],
      ['sendDocument', '999', 'DOC-756'],
      ['sendMessage', '888', 'CARD'],
      ['sendMessage', '999', 'CARD'],
    ], 'the pictures come first: the card says "Two photos above"');
    assert.deepEqual(bot.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendDocument').map((c) => c.args.opts.caption), [
      '📷 Bale 759: its label and the cloth, for the switch of 759 and 756',
      '📷 Bale 759: its label and the cloth, for the switch of 759 and 756',
      '📷 Bale 756: its label and the cloth, for the switch of 759 and 756',
      '📷 Bale 756: its label and the cloth, for the switch of 759 and 756',
    ]);
    const card = bot.calls.find((c) => c.method === 'sendMessage');
    assert.ok(card.args.text.startsWith('⏰ Reminder — this approval is still waiting\n\n🔔 *Approval required* · R\\-4F72\nFrom: Krishna\n\n🔁 Switch two bales\n🏭 Kano office · 🚢 Dec26\n'), card.args.text);
    assert.deepEqual(card.args.opts.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`approve:${RID}`, `reject:${RID}`]);
  } finally { settingsRepository.getAll = saved; }
});

/* ── 5 · 📨 My Requests ──────────────────────────────────────────────── */

test('4b. 🔔 Remind approvers: the two pictures go before the card here too, to the admins who have not signed', async () => {
  world();
  await raiseDirect();
  const bot = createFakeBot();
  const res = await src('services/approvalGate').nudge({ bot, requestId: RID, byUserId: '777' });
  assert.equal(res.ok, true, JSON.stringify(res));
  const to = (id) => bot.calls.filter((c) => String(c.args.chatId) === id);
  for (const admin of ['888', '999']) {
    const seq = to(admin).map((c) => c.method);
    assert.deepEqual(seq, ['sendPhoto', 'sendDocument', 'sendMessage'], `${admin}: both pictures, then the card that says "above"`);
    assert.match(to(admin)[2].args.text, /📷 Two photos above: bale 759, bale 756/);
  }
  assert.equal(to('777').length, 0, 'never the asker');
});

test('5. My Requests: the asker\'s waiting row names the switch in one line and opens its status card', async () => {
  world();
  await raiseDirect();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:my_requests', '777'));
  const list = lastRendered(bot);
  assert.equal(list.args.text, '📨 My requests · ⏳ Waiting\n\n1. 🔁 Bale switch · 759 ⇄ 756 · Kano office\n    R-4F72 · 3h · 🛂 with an admin');
  assert.ok(kbRows(list).flat().includes(`1|myr:o:m:w:0:${RID}`));
  await controller.handleCallbackQuery(bot, cb(`myr:o:m:w:0:${RID}`, '777'));
  const status = lastRendered(bot);
  assert.match(status.args.text, new RegExp(`^📋 Request R-4F72\\n🔁 Bale switch · 759 ⇄ 756 · Kano office\\nRaised by Krishna · ${STAMP} · 3h waiting\\n🛂 Waiting on approval · 0 of 1 signed$`));
  assert.deepEqual(kbRows(status), [[`🔔 Remind approvers|apg:nudge:${RID}`], ['⬅ Back to list|myr:l:m:w:0', '🏠 Menu|act:__back__']]);
});

/* ── 8 · every message on a bot that refuses what Telegram refuses ──── */

test('8. a store named with an underscore and a star: every message of the switch is delivered', async () => {
  const STORE = 'Kano_off*ce';
  world(PAIR(STORE));
  usersRepository.getAll = async () => STAFF(STORE);
  const door = strictBot();
  const aj = await raiseThroughDoor(door);
  assert.equal(aj.warehouse, STORE);
  const mine = door.calls.filter((c) => c.method === 'editMessageText').map((c) => c.args.text);
  assert.ok(mine.some((t) => t.startsWith('⏳ *Submitted for approval*\n\n🔁 Switch bales *759* and *756* · Kano\\_off\\*ce\n')), mine.join('\n---\n'));
  assert.ok(mine.some((t) => telegramMarkdown.parse(t).text.startsWith('🔁 Switch two bales\n🏭 Kano_off*ce · 🚢 Dec26\n')), 'the switch card shows the name as it is');
  assert.equal(door.calls.filter((c) => c.method === 'sendMessage' && /Approval required/.test(c.args.text)).length, 2, 'both other admins get the card');

  // the inbox
  const box = strictBot();
  sessionStore.clear('888');
  await inbox.start(box, '888', '888', null);
  await inbox.handleCallback(box, cb('abx:cat:intake', '888'));
  await inbox.handleCallback(box, cb('abx:i:0', '888'));
  assert.ok(telegramMarkdown.parse(lastRendered(box).args.text).text.startsWith('🔁 Switch two bales\n🏭 Kano_off*ce · 🚢 Dec26\n'));

  // the reminder
  const saved = settingsRepository.getAll;
  settingsRepository.getAll = async () => ({ APPROVAL_REMINDER_HOURS: 6 });
  const rem = strictBot();
  try {
    reminder._resetForTests();
    fake._store.get('ApprovalQueue')[1][5] = new Date(Date.now() - 3600e3).toISOString();
    assert.equal(await reminder.sweep(rem, { now: Date.now() }), 1);
  } finally { settingsRepository.getAll = saved; }

  // the approval and its notices
  const bot = bound(strictBot());
  await controller.handleCallbackQuery(bot, cb(`approve:${RID}`, '888'));
  assert.equal(queueRow()[4], 'approved');
  assert.deepEqual(colA(), SWITCHED_A);
  assert.deepEqual(textsTo(bot, '999'), [NOTICE.replace('Kano office', STORE)]);
  assert.deepEqual(textsTo(bot, '31'), [STORE_LINE]);

  // the decided record
  sessionStore.clear('888');
  const rec = strictBot();
  await inbox.start(rec, '888', '888', null);
  await inbox.handleCallback(rec, cb('abx:cat:decided', '888'));
  await inbox.handleCallback(rec, cb('abx:i:0', '888'));
  assert.ok(telegramMarkdown.parse(lastRendered(rec).args.text).text.startsWith('🔁 Switch two bales\n🏭 Kano_off*ce · 🚢 Dec26\n'));

  for (const b of [door, box, rem, bot, rec]) assert.deepEqual(b.refused, [], 'Telegram would have refused nothing');
});
