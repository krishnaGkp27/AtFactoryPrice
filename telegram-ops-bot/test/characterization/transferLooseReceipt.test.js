'use strict';
/**
 * TRF-26 (spec 3.5, 5d, 5h step 4 part A) — the receiver and the receipt of a
 * load in complete bales (B) and loose thans (t), driven through the real
 * controller with the B + t screens switched on by the test seam:
 *
 *   the receiver's card of spec 3.5 word for word; a full receipt in one go;
 *   a part delivery of one complete bale and one line's loose thans, then the
 *   rest, with the receipt gate ON (report, the admin's card, confirm; a
 *   cancel with a reason, then a new report) and OFF; a line whose count is
 *   short left unticked and still on the road; a reject after a part delivery
 *   (only what is on the road goes home); the admins' mismatch warning for a
 *   row whose number changed on the road; the receiver's bale list with no
 *   opened bale's number; the view switch for an admin and not for the
 *   receiver; names with _ * [ and a backtick; a 36-character request id; and
 *   no receipt token (t#<i>) in any message, caption or button.
 *
 * Every bot refuses what Telegram refuses (test/helpers/telegramMarkdown).
 * Every name and number is made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../helpers/transferLooseFixture').setup();
const { SRC } = require('../helpers/controllerHarness');

const transferService = require(path.join(SRC, 'services/transferService'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));

const TODAY = F.dates.todayInLagos();
const DUE = F.dates.lagosDayPlus(3);

telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });

/** A faithful stock write over the fixture's sheet (rows by id; a complete bale whole or not at all). */
F.inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
F.inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const uidSet = new Set((opts.uids || []).map(String));
  let rows = F.STORE.filter((r) => r.status === from && uidSet.has(String(r.baleUid)));
  const groupDrops = [];
  for (const g of opts.wholeGroups || []) {
    const ok = g.uids.every((u) => F.STORE.some((r) => String(r.baleUid) === u && r.status === from && low(r.warehouse) === low(g.store)));
    if (!ok) {
      groupDrops.push({ key: g.key });
      const drop = new Set(g.uids);
      rows = rows.filter((r) => !drop.has(String(r.baleUid)));
    }
  }
  rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
  const out = rows.map((r) => ({ ...r }));
  out.groupDrops = groupDrops;
  out.dropped = [];
  return out;
};

/** The order of spec 3.2 (Kano office → Lagos, Customer A). */
const SPEC_LINES = [
  { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 },
  { design: '9031-C', shade: '6', shadeName: 'Black', qty: 1, thans: 4 },
  { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '2', shadeName: 'Off White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '5', shadeName: 'Navy', qty: 0, thans: 3 },
  { design: '9043-B', shade: '9', qty: 1 },
];
const FOR_CUSTOMER = { purpose: { code: 'customer' }, customer: 'Customer A', customerId: 'CUST-0001', expectedOn: DUE };
const LOOSE_NUMBERS = /\b(8803|8810|8806|8815|8816|8817)\b/;

async function raise(lines, extra = {}) {
  const made = await transferService.createTransferRequest({
    from: 'Kano office', to: 'Lagos', lines, requestedBy: '777', dispatcher: 'dd', receiver: 'rr',
    unitMode: 'bt', ...FOR_CUSTOMER, ...extra,
  });
  return made.requestId;
}

/** A row raised before request ids were short: a 36-character id. */
async function raiseLongId(lines) {
  const id = '0d3a6f2e-5b7c-4e1a-9f80-1234567890ab';
  await F.approvalQueueRepository.append({
    requestId: id, user: '777', status: 'pending', riskReason: 'transfer',
    actionJSON: {
      action: 'transfer_stock', from: 'Kano office', to: 'Lagos', lines, unitMode: 'bt',
      dispatcher: 'dd', receiver: 'rr', requestedBy: '777', stage: 'requested', ...FOR_CUSTOMER,
    },
  });
  return id;
}

async function sendPhoto(bot, uid) {
  await F.controller.handleFileMessage(bot, {
    chat: { id: uid }, from: { id: uid, first_name: uid }, photo: [{ file_id: `F-${uid}` }],
  });
}

const tokOf = (row) => (Date.parse(row.actionJSON.pendingDispatch.submittedAt) || 0).toString(36);

/** The warehouse person loads the spec order exactly (4B + 19t), sends the photo, an admin approves: on the road. */
async function onTheRoad(bot, id) {
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  for (const d of ['trf:bl:c:0', 'trf:bl:c:1', 'trf:bl:la', // 3 - Gray: 2B + 6t
    'trf:bl:c:0', 'trf:bl:o:0', // 6 - Black: 1B + 4t
    'trf:bl:la', 'trf:bl:la', 'trf:bl:la', // White, Off White, Navy: 3t each
    'trf:bl:c:0']) await tap(d); // 9043-B: 1B → the review
  await tap('trf:bl:go');
  await sendPhoto(bot, 'dd');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.actionJSON.stage, 'admin_review');
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  const live = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(live.actionJSON.stage, 'in_transit');
  return live;
}

/** Every text, caption and button the bot drew. */
function everything(bot) {
  const out = [];
  for (const c of bot.calls) {
    const a = c.args || {};
    if (typeof a.text === 'string') out.push(a.text);
    if (a.opts && typeof a.opts.caption === 'string') out.push(a.opts.caption);
    if (typeof a.caption === 'string') out.push(a.caption);
    if (a.opts && typeof a.opts.text === 'string') out.push(a.opts.text);
    for (const b of F.kbRows(c).flat()) out.push(String(b.text));
  }
  return out;
}
/** D6 / spec 5i — no receipt token reaches anyone. */
function noTokens(bot) {
  for (const t of everything(bot)) assert.doesNotMatch(t, /t#\d/, `a token reached a person: ${t}`);
}
/** Everything the bot sent to `uid` (messages, edits in their chat, captions). */
function toPerson(bot, uid, from = 0) {
  const out = [];
  for (const c of bot.calls.slice(from)) {
    const a = c.args || {};
    const chat = String(a.chatId !== undefined ? a.chatId : ((a.opts || {}).chat_id));
    if (chat !== String(uid)) continue;
    if (typeof a.text === 'string') out.push(F.visible(c));
    if (a.opts && typeof a.opts.caption === 'string') out.push(a.opts.caption);
    for (const b of F.kbRows(c).flat()) out.push(String(b.text));
  }
  return out;
}
const lastEdit = (bot) => bot.callsTo('editMessageText').pop();
const alerts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);
const status = (pkg) => F.STORE.filter((r) => r.packageNo === String(pkg)).map((r) => `${r.status}@${r.warehouse}`);
const card = (bot, uid, re) => F.sentTo(bot, uid).filter((c) => re.test(F.textOf(c))).pop();

const SPEC_BODY = [
  '🧵 9031-C',
  ' • 3 - Gray · 2B (8801, 8802) + 6t',
  ' • 6 - Black · 1B (8805) + 4t',
  ' • 1 - White · 3t',
  ' • 2 - Off White · 3t',
  ' • 5 - Navy · 3t',
  '🧵 9043-B',
  ' • Shade 9 · 1B (8830)',
];
const ROUTE = ['Kano office → Lagos · 4B + 19t', 'Total thans: 39 (20 in 4 bales + 19 loose)'];
const PURPOSE = ['👤 For customer Customer A', `📅 Needed by ${F.fmtDate(DUE)} · in 3d`, `📅 Left Kano office: ${F.fmtDate(TODAY)}`];

/** A tap on the receiver's arrival picker (its own message), on the chip whose label matches. */
async function pickerTap(bot, re) {
  const b = F.kbRows(F.screen(bot, 'rr')).flat().find((x) => re.test(x.text));
  if (!b) return false;
  const pid = F.sessionStore.get('rr').flowMessageId;
  await F.controller.handleCallbackQuery(bot, F.cb(b.callback_data, 'rr', pid));
  return true;
}

/** The receiver ticks `chips` on the arrival picker (by their labels) and confirms, then sends the photo. */
async function partDelivery(bot, id, chips, { photo = true } = {}) {
  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  for (const label of chips) {
    const ok = await pickerTap(bot, new RegExp(`^⬜ ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    assert.ok(ok, `a chip ⬜ ${label}`);
  }
  await pickerTap(bot, /^✅ Confirm /);
  if (photo) await sendPhoto(bot, 'rr');
}

test('the receiver\'s card of spec 3.5 word for word; nothing on the picker is ticked before a tap; a tick is undone', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  const rc = card(bot, 'rr', /incoming/);
  assert.deepEqual(F.shownLines(rc), [
    `📦 Transfer ${F.shortTransferRef(id)} incoming`,
    `🚚 With Receiver R to confirm arrival · left ${F.fmtDate(TODAY)} · today`,
    ...ROUTE, ...PURPOSE, ...SPEC_BODY,
    'Confirm when the goods arrive and match — a photo/PDF of the received goods is required:',
  ]);
  assert.deepEqual(F.labels(rc), [['✅ Received', '⚠️ Reject'], ['📦 Only some arrived — tick them'], ['📦 4B + 19t — view all'], ['📄 Dispatch doc']]);
  assert.ok(!F.datas(rc).some((d) => /^trf:vw:/.test(d)), 'the receiver has no view switch');

  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  const picker = F.screen(bot, 'rr');
  assert.deepEqual(F.shownLines(picker), [
    `📦 ${F.shortTransferRef(id)} — what is here now?`,
    'Kano office → Lagos · 4B + 19t still on the road',
    ' • 9031-C / 3 - Gray: 8801, 8802 + 🧵 Gray · 6 loose',
    ' • 9031-C / 6 - Black: 8805 + 🧵 Black · 4 loose',
    // Review B5 — the lines in the order of the card above.
    ' • 9031-C / 1 - White: 🧵 White · 3 loose',
    ' • 9031-C / 2 - Off White: 🧵 Off White · 3 loose',
    ' • 9031-C / 5 - Navy: 🧵 Navy · 3 loose',
    ' • 9043-B / Shade 9: 8830',
    'Tick only what is physically in front of you. A line\'s loose thans are one tick: tick it only when every one of them is here. The rest stay in transit for the next delivery.',
    'Ticked: 0 of 4B + 19t',
  ]);
  assert.deepEqual(F.labels(picker), [
    ['⬜ 8801', '⬜ 8802', '⬜ 🧵 Gray · 6 loose'],
    ['⬜ 8805', '⬜ 🧵 Black · 4 loose', '⬜ 🧵 White · 3 loose'],
    ['⬜ 🧵 Off White · 3 loose', '⬜ 🧵 Navy · 3 loose', '⬜ 8830'],
    ['↩ Not now'],
  ]);
  // A tick, then the confirm counts in B + t; a second tap undoes it.
  await pickerTap(bot, /^⬜ 8801$/);
  await pickerTap(bot, /^⬜ 🧵 Gray · 6 loose$/);
  let now = F.screen(bot, 'rr');
  assert.ok(F.labels(now).flat().includes('✅ Confirm 1B + 6t of 4B + 19t arrived'));
  assert.equal(F.shownLines(now).at(-1), 'Ticked: 1B + 6t of 4B + 19t');
  await pickerTap(bot, /^✅ 🧵 Gray · 6 loose$/);
  now = F.screen(bot, 'rr');
  assert.ok(F.labels(now).flat().includes('✅ Confirm 1B of 4B + 19t arrived'));
  assert.ok(F.labels(now).flat().includes('⬜ 🧵 Gray · 6 loose'), 'the tick is undone');
  F.checkKeyboards(bot);
  noTokens(bot);
});

test('a full receipt in one go, with the receipt gate OFF: every row live at Lagos, the transfer closed, words in B + t', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'approved');
  const moved = F.STORE.filter((r) => row.actionJSON.baleUids.includes(r.baleUid));
  assert.equal(moved.length, 39);
  assert.ok(moved.every((r) => r.status === 'available' && r.warehouse === 'Lagos'));
  const seal = lastEdit(bot);
  assert.deepEqual(F.shownLines(seal).slice(0, 3), [
    `✅ ${F.shortTransferRef(id)} received — the goods are now live at Lagos.`,
    'Kano office → Lagos · 4B + 19t',
    '🧵 9031-C',
  ]);
  assert.ok(F.shownLines(seal).includes(' • 3 - Gray · 2B (8801, 8802) + 6t'), 'one receipt in one go is not a series: no marks');
  const toAdmin = F.sentTo(bot, '777').filter((c) => /received ✅/.test(F.textOf(c))).pop();
  assert.ok(toAdmin, 'the admins are told');
  assert.match(F.visible(toAdmin), /^🚚 .* received ✅ — 4B \+ 19t · Kano office → Lagos/);
  noTokens(bot);
});

test('a full receipt in one go, with the receipt gate ON: reported, the admin\'s card in B + t, confirmed, closed', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '1';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  const seal = lastEdit(bot);
  assert.deepEqual(F.shownLines(seal).slice(0, 2), [
    `📦 ${F.shortTransferRef(id)} — receipt 1 reported`,
    '4B + 19t: 8801, 8802, 8805, 8830 + 🧵 Gray · 6 loose + 🧵 Black · 4 loose + 🧵 White · 3 loose + 🧵 Off White · 3 loose + 🧵 Navy · 3 loose',
  ]);
  assert.ok(F.STORE.filter((r) => r.packageNo === '8801').every((r) => r.status === 'in_transit'), 'nothing moves before an admin');
  const rv = card(bot, '777', /^📥 \*Receipt 1 to confirm\*/);
  assert.ok(rv, 'the admins get the receipt card');
  const lines = F.shownLines(rv);
  assert.equal(lines[1], `🚚 ${F.shortTransferRef(id)} · Kano office → Lagos · 4B + 19t`);
  assert.equal(lines[2], 'Total thans: 39 (20 in 4 bales + 19 loose)');
  assert.ok(lines.includes('🟡 0/4B + 0/19t received · 🚚 4B + 19t still on the road'));
  assert.ok(lines.includes(' • 3 - Gray · 2B (8801 🛂, 8802 🛂) + 6t 🛂'));
  assert.ok(lines.includes(`📎 Receipt 1 · Receiver R · ${F.fmtDate(TODAY)} · 8801, 8802, 8805, 8830 + 🧵 Gray · 6 loose + 🧵 Black · 4 loose + 🧵 White · 3 loose + 🧵 Off White · 3 loose + 🧵 Navy · 3 loose · 🛂 awaiting an admin`));
  assert.deepEqual(F.labels(rv).slice(0, 3), [['🛂 Confirm Receipt 1'], ['✖ Cancel Receipt 1'], ['🔁 Show in thans']]);
  // The drill-down, then the confirmation.
  const q = F.cb(`trf:rcok:${id}:1`, '777');
  await F.controller.handleCallbackQuery(bot, q);
  const drill = lastEdit(bot);
  assert.deepEqual(F.shownLines(drill).slice(3, 15), [
    'This delivery (4B + 19t):',
    ' • 8801 · 9031-C · 3 - Gray',
    ' • 8802 · 9031-C · 3 - Gray',
    ' • 8805 · 9031-C · 6 - Black',
    ' • 8830 · 9043-B · Shade 9',
    ' • 6 loose thans · 9031-C · 3 - Gray',
    ' • 4 loose thans · 9031-C · 6 - Black',
    ' • 3 loose thans · 9031-C · 1 - White',
    ' • 3 loose thans · 9031-C · 2 - Off White',
    ' • 3 loose thans · 9031-C · 5 - Navy',
    '→ flips to available at Lagos',
    'After this: 4/4B + 19/19t received — the transfer closes ✅',
  ]);
  await F.tapper(bot, '777')(`trf:rcyes:${id}:1`);
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'approved');
  assert.ok(F.STORE.filter((r) => row.actionJSON.baleUids.includes(r.baleUid)).every((r) => r.status === 'available' && r.warehouse === 'Lagos'));
  const told = F.sentTo(bot, 'rr').filter((c) => /receipt 1 confirmed by/.test(F.textOf(c))).pop();
  assert.ok(told, 'the receiver is told');
  assert.match(F.visible(told), /Everything is received — the transfer is closed\./);
  assert.doesNotMatch(F.visible(told), LOOSE_NUMBERS);
  F.checkKeyboards(bot);
  noTokens(bot);
});

test('gate ON: a part delivery of one complete bale and one line\'s loose thans, a cancelled report, a new report, then the rest', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '1';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  const onRoad = bot.calls.length;
  await partDelivery(bot, id, ['8801', '🧵 Gray · 6 loose']);
  const prompt = F.sentTo(bot, 'rr').filter((c) => /Photo required/.test(F.textOf(c))).pop();
  assert.match(F.visible(prompt), /Send a photo or PDF of the 1B \+ 6t received now \(8801 \+ 🧵 Gray · 6 loose\)\.\nThey go live at Lagos when it arrives; the other 3B \+ 13t stay on the road\./);
  assert.ok(toPerson(bot, 'rr').some((t) => /1B \+ 6t ticked ✔ · receipt pending 📸/.test(t)), 'the picker is sealed in B + t');
  const sealed = toPerson(bot, 'rr').filter((t) => /receipt 1 reported/.test(t)).pop();
  assert.match(sealed, /\n1B \+ 6t: 8801 \+ 🧵 Gray · 6 loose\n/);
  // The receiver's card now waits on the admins, its units named.
  await F.tapper(bot, 'rr')(`trf:lcard:${id}`);
  const frozen = F.screen(bot, 'rr');
  assert.ok(F.shownLines(frozen).includes(' • 3 - Gray · 2B (8801 🛂, 8802) + 6t 🛂'));
  assert.ok(F.shownLines(frozen).includes('🛂 Receipt 1 (8801 + 🧵 Gray · 6 loose) is with the admins to confirm — nothing to do until they decide. You will be told.'));
  // The admin's card: the receipt in B + t.
  const rv = card(bot, '777', /^📥 \*Receipt 1 to confirm\*/);
  assert.ok(F.shownLines(rv).includes('🟡 0/4B + 0/19t received · 🚚 4B + 19t still on the road'));
  assert.ok(F.shownLines(rv).some((l) => l.startsWith('📎 Receipt 1 · Receiver R · ') && l.endsWith(' · 8801 + 🧵 Gray · 6 loose · 🛂 awaiting an admin')));
  await F.tapper(bot, '777')(`trf:rcok:${id}:1`);
  assert.deepEqual(F.shownLines(lastEdit(bot)).slice(3, 8), [
    'This delivery (1B + 6t):',
    ' • 8801 · 9031-C · 3 - Gray',
    ' • 6 loose thans · 9031-C · 3 - Gray',
    '→ flips to available at Lagos',
    'After this: 1/4B + 6/19t received — 3B + 13t still on the road',
  ]);
  await F.tapper(bot, '777')(`trf:rcyes:${id}:1`);
  let row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'pending');
  assert.deepEqual(row.actionJSON.receivedBales, ['8801', 't#0']);
  assert.deepEqual([...new Set(status(8801))], ['available@Lagos']);
  assert.deepEqual([...new Set([...status(8803), ...status(8810)].filter((s) => !s.startsWith('sold')))], ['available@Lagos']);
  assert.deepEqual([...new Set(status(8802))], ['in_transit@Lagos']);
  // Everyone hears it in B + t; the receiver gets the card back with the marks.
  const toRr = F.sentTo(bot, 'rr').filter((c) => /receipt 1 confirmed by Admin One/.test(F.textOf(c))).pop();
  assert.ok(toRr);
  const rrLines = F.shownLines(toRr);
  assert.equal(rrLines[1], '8801 + 🧵 Gray · 6 loose now live at Lagos · 3B + 13t still on the road (8802, 8805, 8830 + 🧵 Black · 4 loose + 🧵 White · 3 loose + 🧵 Off White · 3 loose + 🧵 Navy · 3 loose).');
  assert.ok(rrLines.includes(' • 3 - Gray · 2B (8801 ✅, 8802) + 6t ✅'));
  assert.ok(rrLines.includes('✅ 1/4B + 6/19t received · 🚚 3B + 13t still on the road (8802, 8805, 8830 + 🧵 Black · 4 loose + 🧵 White · 3 loose + 🧵 Off White · 3 loose + 🧵 Navy · 3 loose)'));
  assert.ok(rrLines.includes('✅ Received confirms the remaining 3B + 13t — a photo/PDF of the goods is required:'));
  const toDd = F.sentTo(bot, 'dd').filter((c) => /receipt 1 confirmed by/.test(F.textOf(c))).pop();
  assert.ok(toDd, 'the dispatcher is told');
  const toAdmin = F.sentTo(bot, '888').filter((c) => /partly received 📦 \(1\/4B \+ 6\/19t\) · receipt 1 confirmed by Admin One/.test(F.textOf(c))).pop();
  assert.ok(toAdmin, 'the other admin is told in B + t');
  assert.match(F.visible(toAdmin), /🚚 With Receiver R to confirm the rest · 1\/4B \+ 6\/19t received/);

  // The rest is reported; an admin cancels it with a reason; it is reported again.
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  const rv2 = card(bot, '777', /^📥 \*Receipt 2 to confirm\*/);
  assert.ok(F.shownLines(rv2).includes('🟡 1/4B + 6/19t received · 🚚 3B + 13t still on the road'));
  assert.ok(F.shownLines(rv2).includes(' • 3 - Gray · 2B (8801 ✅, 8802 🛂) + 6t ✅'));
  await F.tapper(bot, '888')(`trf:rcno:${id}:2`);
  await F.tapChip(bot, '888', /^📦 Report everything in one receipt$/); // review B5: goods, not bales
  row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.actionJSON.receiptReports[1].status, 'sent_back');
  assert.deepEqual([...new Set(status(8802))], ['in_transit@Lagos'], 'nothing moved');
  const back = F.sentTo(bot, 'rr').filter((c) => /Receipt 2 of .* cancelled by Admin Two/.test(F.textOf(c))).pop();
  assert.ok(back, 'the receiver gets the card back');
  assert.ok(F.labels(back).flat().includes('✅ Received'));
  assert.ok(F.shownLines(back).includes('✅ 1/4B + 6/19t received · 🚚 3B + 13t still on the road (8802, 8805, 8830 + 🧵 Black · 4 loose + 🧵 White · 3 loose + 🧵 Off White · 3 loose + 🧵 Navy · 3 loose)'));
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  await F.tapper(bot, '888')(`trf:rcyes:${id}:3`);
  row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'approved');
  assert.ok(F.STORE.filter((r) => row.actionJSON.baleUids.includes(r.baleUid)).every((r) => r.status === 'available' && r.warehouse === 'Lagos'));
  const closed = F.sentTo(bot, '777').filter((c) => /received ✅ \(all 4B \+ 19t, in 2 deliveries\)/.test(F.textOf(c))).pop();
  assert.ok(closed, 'the closing notice counts in B + t');
  // The detail card's deliveries.
  await F.tapper(bot, '777')(`trf:info:${id}`);
  const detail = F.shownLines(lastEdit(bot));
  assert.ok(detail.some((l) => /^📦 Delivery 1: 1B \+ 6t · /.test(l)));
  assert.ok(detail.some((l) => /^📦 Delivery 2: 3B \+ 13t · /.test(l)));
  assert.ok(detail.includes('Total thans: 39 (20 in 4 bales + 19 loose)'));
  // D6 — from the load onward nobody who is not an admin reads a loose than's bale number.
  for (const uid of ['rr', 'dd']) {
    for (const t of toPerson(bot, uid, onRoad)) assert.doesNotMatch(t, LOOSE_NUMBERS, `${uid}: D6 — ${t}`);
  }
  F.checkKeyboards(bot);
  noTokens(bot);
});

test('gate OFF: a part delivery moves at once, a line whose count is short stays unticked and on the road, then the rest closes it', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  // Two of the three White thans arrived: the White line is left unticked.
  await partDelivery(bot, id, ['8802', '🧵 Black · 4 loose', '🧵 Navy · 3 loose']);
  let row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'pending');
  assert.equal(row.actionJSON.stage, 'in_transit');
  assert.deepEqual(row.actionJSON.receivedBales, ['8802', 't#1', 't#4']);
  assert.deepEqual([...new Set(status(8802))], ['available@Lagos']);
  assert.deepEqual([...new Set(status(8815).filter((s) => !s.startsWith('sold')))], ['in_transit@Lagos'], 'the short White line is still on the road');
  const seal = toPerson(bot, 'rr').filter((t) => /received — /.test(t) && /still on the road/.test(t)).pop();
  assert.match(seal, /^📦 .* — 1\/4B \+ 7\/19t received — 8802 \+ 🧵 Black · 4 loose \+ 🧵 Navy · 3 loose now live at Lagos; 3B \+ 12t still on the road\./);
  const caption = bot.callsTo('sendPhoto').map((c) => c.args.opts.caption).filter((c) => /Receipt photo/.test(c)).pop();
  assert.match(caption, / — delivery 1: 8802 \+ 🧵 Black · 4 loose \+ 🧵 Navy · 3 loose$/);
  const toDd = F.sentTo(bot, 'dd').filter((c) => /partly received 📦 \(1\/4B \+ 7\/19t\)/.test(F.textOf(c))).pop();
  assert.ok(toDd, 'the dispatcher is told');
  assert.match(F.visible(toDd), /📦 This delivery: 8802 \+ 🧵 Black · 4 loose \+ 🧵 Navy · 3 loose/);
  // The card, redrawn: the marks, the progress, the part door still there.
  const rcard = F.screen(bot, 'rr');
  assert.ok(F.shownLines(rcard).includes(' • 1 - White · 3t'));
  assert.ok(F.shownLines(rcard).includes(' • 5 - Navy · 3t ✅'));
  assert.ok(F.labels(rcard).flat().includes('📦 Only some arrived — tick them'));
  // The picker offers what is still on the road only.
  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  assert.deepEqual(F.labels(F.screen(bot, 'rr')).flat().filter((t) => t.startsWith('⬜')),
    ['⬜ 8801', '⬜ 🧵 Gray · 6 loose', '⬜ 8805', '⬜ 🧵 White · 3 loose', '⬜ 🧵 Off White · 3 loose', '⬜ 8830']); // review B5: the card's order
  await pickerTap(bot, /^↩ Not now$/);
  // The rest: ✅ Received closes it.
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  const p2 = F.sentTo(bot, 'rr').filter((c) => /Photo required/.test(F.textOf(c))).pop();
  assert.match(F.visible(p2), /Send a photo or PDF of the remaining 3B \+ 12t now/);
  await sendPhoto(bot, 'rr');
  row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'approved');
  const closed = F.sentTo(bot, '777').filter((c) => /received ✅ \(all 4B \+ 19t, in 2 deliveries\)/.test(F.textOf(c))).pop();
  assert.ok(closed);
  for (const t of toPerson(bot, 'rr')) assert.doesNotMatch(t, LOOSE_NUMBERS, `D6 — ${t}`);
  F.checkKeyboards(bot);
  noTokens(bot);
});

test('a reject after a part delivery: only what is still on the road goes home, said in B + t', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  await partDelivery(bot, id, ['8801', '🧵 Gray · 6 loose']);
  await F.tapper(bot, 'rr')(`trf:rej:${id}`);
  const ask = lastEdit(bot);
  assert.deepEqual(F.shownLines(ask), [
    `⚠️ Reject ${F.shortTransferRef(id)}?`,
    'The records will return 3B + 13t to Kano office — only do this if the goods are NOT being accepted at Lagos. The 1B + 6t already received stay at Lagos.',
  ]);
  await F.tapper(bot, 'rr')(`trf:rejc:${id}`);
  const done = lastEdit(bot);
  assert.equal(F.shownLines(done)[0], `❌ ${F.shortTransferRef(id)} rejected — 3B + 13t reverted to Kano office. 1B + 6t received earlier stay at Lagos.`);
  assert.ok(F.shownLines(done).includes(' • 3 - Gray · 2B (8801 ✅, 8802) + 6t ✅'));
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.status, 'rejected');
  assert.deepEqual([...new Set(status(8801))], ['available@Lagos']);
  assert.deepEqual([...new Set([...status(8803), ...status(8810)].filter((s) => !s.startsWith('sold')))], ['available@Lagos'], 'the received loose thans stay');
  for (const n of [8802, 8805, 8830]) assert.deepEqual([...new Set(status(n))], ['available@Kano office'], `${n} goes home`);
  for (const n of [8806, 8815, 8816, 8817]) assert.deepEqual([...new Set(status(n).filter((s) => !s.startsWith('sold')))], ['available@Kano office'], `${n}'s loose thans go home`);
  // The closed transfer's own line, as an admin reads it.
  await F.tapper(bot, '777')(`trf:lcard:${id}`);
  assert.match(F.visible(F.screen(bot, '777')), /3B \+ 13t back at Kano office · 1B \+ 6t kept at Lagos/);
  for (const t of toPerson(bot, 'rr')) assert.doesNotMatch(t, LOOSE_NUMBERS, `D6 — ${t}`);
  noTokens(bot);
});

test('the admins\' warning when a row\'s number changed on the road: counted in B + t, the goods named', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  // Hand edits on the road: one row of 8802 and one of the Gray loose thans now carry other numbers.
  F.STORE.find((r) => r.packageNo === '8802' && r.thanNo === '2').packageNo = '9902';
  F.STORE.find((r) => r.packageNo === '8803' && r.status === 'in_transit').packageNo = '9903';
  await partDelivery(bot, id, ['8802', '🧵 Gray · 6 loose']);
  const warn = F.sentTo(bot, '888').filter((c) => /receive mismatch/.test(F.textOf(c))).pop();
  assert.ok(warn, 'the admins are warned');
  assert.equal(F.visible(warn), `⚠️ ${F.shortTransferRef(id)} receive mismatch — expected 1B + 6t, records matched 5t; number changed on the road: 8802 + 🧵 Gray · 6 loose. The Inventory sheet was changed outside the transfer pipeline; check the AuditLog (transfer.receive_mismatch).`);
  assert.ok(F.STORE.filter((r) => ['9902', '9903'].includes(r.packageNo)).every((r) => r.status === 'in_transit'), 'a stale row stays on the road');
  assert.ok(toPerson(bot, 'rr').some((t) => /Stock records did not fully match this transfer — admins notified\./.test(t)));
  noTokens(bot);
});

test('the bale list on the road: the receiver reads no opened bale\'s number; an admin reads where the loose thans came from', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  await F.tapper(bot, 'rr')(`trf:bn:${id}`);
  const theirs = F.sentTo(bot, 'rr').pop();
  assert.doesNotMatch(F.visible(theirs), LOOSE_NUMBERS);
  assert.match(F.visible(theirs), /\n19 loose thans \(counted, no numbers\)\n?$/);
  assert.match(F.visible(theirs), / {4}Bales: 8801, 8802/);
  await F.tapper(bot, '777')(`trf:bn:${id}`);
  const admins = F.sentTo(bot, '777').pop();
  assert.match(F.visible(admins), / {4}Loose from: 8803 \(4\), 8810 \(2\)/);
  noTokens(bot);
});

test('the view switch: an admin opening the receiver\'s card and the receipt card cycles the views; the receiver gets none; out of date refused', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '1';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await onTheRoad(bot, id);
  // An admin opens the receiver's card from 📋 Transfers.
  await F.tapper(bot, '777')(`trf:lcard:${id}`);
  const opened = F.screen(bot, '777');
  assert.ok(F.shownLines(opened).includes('👤 You are acting for Receiver R — this is their card.'));
  assert.ok(F.datas(opened).includes(`trf:vw:${id}:t:i0x0`));
  const tapOn = async (call, uid, re) => {
    const b = F.kbRows(call).flat().find((x) => re.test(x.text));
    assert.ok(b, `a button ${re}`);
    const q = F.cb(b.callback_data, uid);
    q.message.reply_markup = { inline_keyboard: F.kbRows(call) };
    q.message.text = F.visible(call);
    await F.controller.handleCallbackQuery(bot, q);
  };
  await tapOn(opened, '777', /^🔁 Show in thans$/);
  let drawn = lastEdit(bot);
  assert.ok(F.shownLines(drawn).includes(' • 3 - Gray · 16 thans (10 in 2 bales + 6 loose)'));
  assert.ok(F.labels(drawn).flat().includes('✅ Received'), 'the receiver\'s buttons stay');
  assert.deepEqual(F.kbRows(drawn).at(-1), F.kbRows(opened).at(-1), 'the navigation row is kept');
  await tapOn(drawn, '777', /^🔁 Show bale numbers$/);
  drawn = lastEdit(bot);
  assert.ok(F.shownLines(drawn).includes('    Loose from: 8803 (4), 8810 (2)'));
  await tapOn(drawn, '777', /^🔁 Show bales \+ thans$/);
  assert.equal(F.textOf(lastEdit(bot)), F.textOf(opened));
  // The receiver: no switch on their card, and a tap of one is refused.
  await F.tapper(bot, 'rr')(`trf:lcard:${id}`);
  assert.ok(!F.datas(F.screen(bot, 'rr')).some((d) => /^trf:vw:/.test(d)));
  const edits = bot.callsTo('editMessageText').length;
  await F.tapper(bot, 'rr')(`trf:vw:${id}:t:i0x0`);
  assert.equal(bot.callsTo('editMessageText').length, edits);
  assert.equal(alerts(bot).pop(), 'Admin only.');
  // A part report: the receipt card's switch (DM copy keeps its heading and View details).
  await partDelivery(bot, id, ['8801', '🧵 Gray · 6 loose']);
  const rv = card(bot, '777', /^📥 \*Receipt 1 to confirm\*/);
  assert.ok(F.datas(rv).includes(`trf:vw:${id}:t:r1`));
  await tapOn(rv, '777', /^🔁 Show in thans$/);
  drawn = lastEdit(bot);
  assert.equal(F.shownLines(drawn)[0], '📥 Receipt 1 to confirm');
  assert.ok(F.shownLines(drawn).includes(' • 6 - Black · 9 thans (5 in 1 bale + 4 loose)'));
  assert.deepEqual(F.labels(drawn).slice(0, 3), [['🛂 Confirm Receipt 1'], ['✖ Cancel Receipt 1'], ['🔁 Show bale numbers']]);
  assert.deepEqual(F.labels(drawn).at(-1), ['🔎 View details']);
  // The old receiver-card token is out of date now; after the confirm, the receipt card's is too.
  await F.tapper(bot, '777')(`trf:vw:${id}:t:i0x0`);
  assert.equal(alerts(bot).pop(), 'This card is out of date — open the transfer again from 📋 Transfers.');
  await F.tapper(bot, '888')(`trf:rcyes:${id}:1`);
  const n = bot.callsTo('editMessageText').length;
  await tapOn(rv, '777', /^🔁 Show in thans$/);
  assert.equal(bot.callsTo('editMessageText').length, n, 'nothing is drawn');
  assert.equal(alerts(bot).pop(), 'This card is out of date — open the transfer again from 📋 Transfers.');
  F.checkKeyboards(bot);
  noTokens(bot);
});

test('a 36-character request id: the receipt\'s buttons within 64 bytes; names with _ * [ and a backtick on every receipt card', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '1';
  const odd = 'Gr_ay *[x`';
  const id = await raiseLongId([
    { design: '9031-C', shade: '3', shadeName: odd, qty: 1, thans: 4 },
    { design: '9031-C', shade: '6', shadeName: odd, qty: 0, thans: 4 },
  ]);
  assert.equal(id.length, 36);
  const bot = F.newBot();
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  await tap('trf:bl:c:0');
  await tap('trf:bl:o:0'); // 1B + 4t
  await tap('trf:bl:o:0'); // 8806 · 4 thans → the review
  await tap('trf:bl:go');
  await sendPhoto(bot, 'dd');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  const rc = card(bot, 'rr', /incoming/);
  assert.ok(rc, 'the receiver\'s card reaches them');
  assert.ok(F.shownLines(rc).includes(` • 3 - ${odd} · 1B (8801) + 4t`));
  // Two lines whose loose thans would read the same: the design is not enough, the line is said.
  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  const chips = F.labels(F.screen(bot, 'rr')).flat();
  assert.ok(chips.includes(`⬜ 🧵 9031-C ${odd} (line 1) · 4 loose`), chips.join(' | '));
  assert.ok(chips.includes(`⬜ 🧵 9031-C ${odd} (line 2) · 4 loose`));
  await pickerTap(bot, /\(line 1\) · 4 loose$/);
  await pickerTap(bot, /^✅ Confirm /);
  await sendPhoto(bot, 'rr');
  const rv = card(bot, '777', /^📥 \*Receipt 1 to confirm\*/);
  assert.ok(rv, 'the admins\' receipt card reaches them');
  assert.ok(F.shownLines(rv).some((l) => l.includes(`🧵 9031-C ${odd} (line 1) · 4 loose · 🛂 awaiting an admin`)));
  await F.tapper(bot, '777')(`trf:rcok:${id}:1`);
  assert.ok(F.shownLines(lastEdit(bot)).includes(` • 4 loose thans · 9031-C · 3 - ${odd}`));
  await F.tapper(bot, '777')(`trf:rcyes:${id}:1`);
  assert.ok(F.sentTo(bot, 'rr').some((c) => /receipt 1 confirmed by/.test(F.textOf(c))), 'the receiver\'s notice reaches them');
  for (const c of bot.calls) for (const b of F.kbRows(c).flat()) assert.ok(Buffer.byteLength(String(b.callback_data || '')) <= 64, b.callback_data);
  F.checkKeyboards(bot);
  noTokens(bot);
});

test('a load with no loose thans: the receiver\'s card and the receipt read today\'s words', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise([{ design: '9043-B', shade: '9', qty: 2 }]);
  const bot = F.newBot();
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  await tap('trf:bl:c:0');
  await tap('trf:bl:c:1');
  await tap('trf:bl:go');
  await sendPhoto(bot, 'dd');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  const rc = card(bot, 'rr', /incoming/);
  assert.ok(F.shownLines(rc).includes(' • Shade 9 ×2 (8830, 8831)'));
  assert.ok(F.shownLines(rc).includes('Kano office → Lagos · 2 bale(s)'));
  assert.doesNotMatch(F.visible(rc), /Total thans/);
  await partDelivery(bot, id, ['8830']);
  assert.ok(toPerson(bot, 'rr').some((t) => /1 of 2 received — 8830 now live at Lagos; 1 still on the road\./.test(t)));
  noTokens(bot);
});
