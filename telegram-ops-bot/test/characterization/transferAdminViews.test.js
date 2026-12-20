'use strict';
/**
 * TRF-26 (spec 3.4, 5d, 5h step 3 part B) — the admin reads a load logged in
 * complete bales (B) and loose thans (t), driven through the real controller
 * with the B + t screens switched on by the test seam:
 *
 *   the dispatch approval card of spec 3.4 word for word; the view switch
 *   (bales + thans → in thans → bale numbers → back), admins only, an
 *   out-of-date card refused; the back button and the reader's own rows kept
 *   when the card was opened from 📋 Transfers, 🛂 Approvals and 📨 My
 *   Requests; a 36-character request id within 64 bytes; reconcile on a load
 *   with loose thans; the bale list for an admin (`Loose from:`) and for
 *   anyone else (no loose than's number, D6); a load with no loose thans
 *   reads today's words; the settled card an admin opens.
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
const saleDocReconcile = require(path.join(SRC, 'services/saleDocReconcile'));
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

/** The warehouse person loads the spec order exactly (4B + 19t) and sends the photo: the package waits for an admin. */
async function logSpecLoad(bot, id) {
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  for (const d of ['trf:bl:c:0', 'trf:bl:c:1', 'trf:bl:la', // 3 - Gray: 2B + 6t
    'trf:bl:c:0', 'trf:bl:o:0', // 6 - Black: 1B + 4t
    'trf:bl:la', 'trf:bl:la', 'trf:bl:la', // White, Off White, Navy: 3t each
    'trf:bl:c:0']) await tap(d); // 9043-B: 1B → the review
  assert.match(F.shownLines(F.screen(bot, 'dd'))[0], /— dispatch 4B \+ 19t\?$/);
  await tap('trf:bl:go');
  await sendPhoto(bot, 'dd');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.actionJSON.stage, 'admin_review');
  return row;
}

const tokOf = (row) => (Date.parse(row.actionJSON.pendingDispatch.submittedAt) || 0).toString(36);
const reviewCardTo = (bot, uid) => F.sentTo(bot, uid).filter((c) => /awaiting your approval/.test(F.textOf(c))).pop();

/** Tap a button of `call` as `uid`, the query carrying the tapped message's own keyboard (as Telegram sends it). */
async function tapOn(bot, call, uid, re) {
  const b = F.kbRows(call).flat().find((x) => re.test(x.text));
  assert.ok(b, `a button ${re} on the card`);
  const q = F.cb(b.callback_data, uid);
  q.message.reply_markup = { inline_keyboard: F.kbRows(call) };
  await F.controller.handleCallbackQuery(bot, q);
  return b;
}
const lastEdit = (bot) => bot.callsTo('editMessageText').pop();
const alerts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts || c.args.options || {}).text || (c.args && c.args.text)).filter(Boolean);

const HEAD = (id) => [
  `🛂 Transfer ${F.shortTransferRef(id)} — awaiting your approval`,
  `📅 Left the store: ${F.fmtDate(TODAY)}`,
  '🙋 Logged by Dispatcher D',
  'Kano office → Lagos · 4B + 19t',
  'Total thans: 39 (20 in 4 bales + 19 loose)',
];

const VIEW_B = [
  '🧵 9031-C',
  ' • 3 - Gray · 2B + 6t',
  ' • 6 - Black · 1B + 4t',
  ' • 1 - White · 3t',
  ' • 2 - Off White · 3t',
  ' • 5 - Navy · 3t',
  '🧵 9043-B',
  ' • Shade 9 · 1B',
];
const VIEW_T = [
  '🧵 9031-C',
  ' • 3 - Gray · 16 thans (10 in 2 bales + 6 loose)',
  ' • 6 - Black · 9 thans (5 in 1 bale + 4 loose)',
  ' • 1 - White · 3 thans (3 loose)',
  ' • 2 - Off White · 3 thans (3 loose)',
  ' • 5 - Navy · 3 thans (3 loose)',
  '🧵 9043-B',
  ' • Shade 9 · 5 thans (5 in 1 bale)',
];
const VIEW_N = [
  '🧵 9031-C',
  ' • 3 - Gray · 2B + 6t',
  '    Bales: 8801, 8802',
  '    Loose from: 8803 (4), 8810 (2)',
  ' • 6 - Black · 1B + 4t',
  '    Bales: 8805',
  '    Loose from: 8806 (4)',
  ' • 1 - White · 3t',
  '    Loose from: 8815 (3)',
  ' • 2 - Off White · 3t',
  '    Loose from: 8816 (3)',
  ' • 5 - Navy · 3t',
  '    Loose from: 8817 (3)',
  '🧵 9043-B',
  ' • Shade 9 · 1B',
  '    Bales: 8830',
];
const PURPOSE = ['👤 For customer Customer A', `📅 Needed by ${F.fmtDate(DUE)} · in 3d`];
const LOOSE_NUMBERS = /\b(8803|8810|8806|8815|8816|8817)\b/;

test('the dispatch approval card of spec 3.4 word for word, and the view switch cycles b → t → n → b in place', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const row = await logSpecLoad(bot, id);
  const tok = tokOf(row);
  const card = reviewCardTo(bot, '777');
  assert.ok(reviewCardTo(bot, '888'), 'every admin gets the card');
  assert.deepEqual(F.shownLines(card), [...HEAD(id), ...PURPOSE, ...VIEW_B]);
  assert.deepEqual(F.labels(card), [
    ['✅ Approve dispatch', '↩️ Send back'],
    ['🔁 Show in thans'],
    ['📄 Dispatch doc', '🧮 Reconcile dispatch doc'],
  ]);
  assert.deepEqual(F.datas(card), [
    `trf:adok:${id}:${tok}`, `trf:adrj:${id}:${tok}`, `trf:vw:${id}:t:${tok}`, `trf:vd:d:${id}`, `trf:adrc:${id}`,
  ]);
  // b → t
  await tapOn(bot, card, '777', /^🔁 Show in thans$/);
  let drawn = lastEdit(bot);
  assert.equal(drawn.args.opts.message_id, 5, 'the tapped message is edited in place');
  assert.deepEqual(F.shownLines(drawn), [...HEAD(id), ...PURPOSE, ...VIEW_T]);
  assert.deepEqual(F.labels(drawn)[1], ['🔁 Show bale numbers']);
  assert.equal(F.datas(drawn)[2], `trf:vw:${id}:n:${tok}`);
  assert.equal(F.kbRows(drawn).length, 3, 'a DM copy gains no rows of a list it was never opened from');
  // t → n
  await tapOn(bot, drawn, '777', /^🔁 Show bale numbers$/);
  drawn = lastEdit(bot);
  assert.deepEqual(F.shownLines(drawn), [...HEAD(id), ...PURPOSE, ...VIEW_N]);
  assert.deepEqual(F.labels(drawn)[1], ['🔁 Show bales + thans']);
  assert.equal(F.datas(drawn)[2], `trf:vw:${id}:b:${tok}`);
  // n → b: the card it started as.
  await tapOn(bot, drawn, '888', /^🔁 Show bales \+ thans$/);
  drawn = lastEdit(bot);
  assert.equal(F.textOf(drawn), F.textOf(card));
  assert.deepEqual(F.kbRows(drawn), F.kbRows(card));
  // The view changes nothing: the package still waits, and Approve still works from a redrawn card.
  assert.equal((await F.approvalQueueRepository.getByRequestId(id)).actionJSON.stage, 'admin_review');
  await tapOn(bot, drawn, '777', /^✅ Approve dispatch$/);
  const done = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
  assert.equal(done.stage, 'in_transit');
  assert.equal(done.baleUids.length, 39);
  F.checkKeyboards(bot);
});

test('the approval answer of a loose load reads B + t, and the warehouse person is told in B + t', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await logSpecLoad(bot, id);
  await tapOn(bot, reviewCardTo(bot, '777'), '777', /^✅ Approve dispatch$/);
  const answer = lastEdit(bot);
  assert.deepEqual(F.shownLines(answer), [
    `🚚 ${F.shortTransferRef(id)} — approved by you, dispatched`,
    'Kano office → Lagos · 4B + 19t',
    ' • 9031-C / 3 - Gray: 2B (8801, 8802) + 6t',
    ' • 9031-C / 6 - Black: 1B (8805) + 4t',
    ' • 9031-C / 1 - White: 3t',
    ' • 9031-C / 2 - Off White: 3t',
    ' • 9031-C / 5 - Navy: 3t',
    ' • 9043-B / Shade 9: 1B (8830)',
    'Total thans: 39 (20 in 4 bales + 19 loose)',
  ]);
  const toDd = F.sentTo(bot, 'dd').filter((c) => /approved\*? — the goods/.test(F.textOf(c))).pop();
  assert.ok(toDd, 'the warehouse person is told');
  assert.match(F.visible(toDd), /\nTotal thans: 39 \(20 in 4 bales \+ 19 loose\)$/);
  assert.doesNotMatch(F.visible(toDd), LOOSE_NUMBERS, 'D6');
  F.checkKeyboards(bot);
});

test('admins only: anyone else tapping the view switch is refused and nothing is drawn', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const row = await logSpecLoad(bot, id);
  for (const uid of ['dd', 'rr']) {
    const edits = bot.callsTo('editMessageText').length;
    await F.tapper(bot, uid)(`trf:vw:${id}:n:${tokOf(row)}`);
    assert.equal(bot.callsTo('editMessageText').length, edits, `${uid}: nothing drawn`);
    assert.equal(alerts(bot).pop(), 'Admin only.');
  }
});

test('an out-of-date card cannot be redrawn: a wrong token, a re-logged package, an approved one', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const row = await logSpecLoad(bot, id);
  const card = reviewCardTo(bot, '777');
  const edits = () => bot.callsTo('editMessageText').length;
  let n = edits();
  await F.tapper(bot, '777')(`trf:vw:${id}:t:zzzz`);
  await F.tapper(bot, '777')(`trf:vw:${id}:t:-`);
  assert.equal(edits(), n);
  assert.deepEqual(alerts(bot).slice(-2), [
    'This card is out of date — open the transfer again from 📋 Transfers.',
    'This card is out of date — open the transfer again from 📋 Transfers.',
  ]);
  // Approved: the old card's view chip must never bring back a live ✅ Approve.
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  n = edits();
  await tapOn(bot, card, '888', /^🔁 Show in thans$/);
  assert.equal(edits(), n, 'nothing is drawn');
  assert.equal(alerts(bot).pop(), 'This card is out of date — open the transfer again from 📋 Transfers.');
  assert.ok(!bot.callsTo('editMessageText').slice(-1).some((c) => F.datas(c).some((d) => /^trf:adok:/.test(d))));
});

/** Open the card the way each list opens it, then switch the view on that message. */
async function openAndSwitch(bot, id, open) {
  await open();
  const opened = F.screen(bot, '777');
  assert.match(F.visible(opened), /awaiting your approval/);
  const nav = F.kbRows(opened).at(-1);
  assert.ok(nav.some((b) => b.callback_data === 'trf:list'), 'the card carries its navigation row');
  assert.ok(F.labels(opened).some((r) => r[0] === '📅 Change needed-by date'), 'and the reader\'s own row');
  await tapOn(bot, opened, '777', /^🔁 Show in thans$/);
  const drawn = lastEdit(bot);
  assert.deepEqual(F.shownLines(drawn), [...HEAD(id), ...PURPOSE, ...VIEW_T]);
  assert.deepEqual(F.kbRows(drawn).at(-1), nav, 'the back button the card was opened with is kept');
  assert.deepEqual(F.labels(drawn).slice(0, 2), [['✅ Approve dispatch', '↩️ Send back'], ['🔁 Show bale numbers']]);
  assert.ok(F.labels(drawn).some((r) => r[0] === '📅 Change needed-by date'), 'the reader\'s own row is kept');
  assert.equal(F.labels(drawn).flat().filter((t) => t === '📅 Change needed-by date').length, 1);
  return nav;
}

test('opened from 📋 Transfers, 🛂 Approvals and 📨 My Requests: the back button and the reader\'s own rows are kept', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await logSpecLoad(bot, id);
  const tap = F.tapper(bot, '777');
  let nav = await openAndSwitch(bot, id, () => tap(`trf:lcard:${id}`));
  assert.deepEqual(nav[0], { text: '⬅ Back', callback_data: 'trf:list' });
  nav = await openAndSwitch(bot, id, () => F.transferFlow.showActionCard(bot, F.cb(`abx:trf:0`, '777'), id, { backCb: 'abx:cat:transfers' }));
  assert.deepEqual(nav[0], { text: '⬅ Back', callback_data: 'abx:cat:transfers' });
  nav = await openAndSwitch(bot, id, () => tap(`myr:o:m:w:0:${id}`));
  assert.deepEqual(nav[0], { text: '⬅ Back', callback_data: 'myr:l:m:w:0' });
  F.checkKeyboards(bot);
});

test('a 36-character request id: every button within 64 bytes, at most 100 on a keyboard, and the switch works', async () => {
  F.reset();
  const id = await raiseLongId(SPEC_LINES);
  assert.equal(id.length, 36);
  const bot = F.newBot();
  const row = await logSpecLoad(bot, id);
  const card = reviewCardTo(bot, '777');
  const vw = F.datas(card).find((d) => d.startsWith('trf:vw:'));
  assert.equal(vw, `trf:vw:${id}:t:${tokOf(row)}`);
  assert.ok(Buffer.byteLength(vw) <= 64, `${Buffer.byteLength(vw)} bytes`);
  await tapOn(bot, card, '777', /^🔁 Show in thans$/);
  await tapOn(bot, lastEdit(bot), '777', /^🔁 Show bale numbers$/);
  assert.deepEqual(F.shownLines(lastEdit(bot)).slice(-VIEW_N.length), VIEW_N);
  await F.tapper(bot, '777')(`trf:lcard:${id}`);
  await tapOn(bot, F.screen(bot, '777'), '777', /^🔁 Show in thans$/);
  for (const c of bot.calls) assert.ok(F.kbRows(c).flat().length <= 100);
  F.checkKeyboards(bot);
});

test('reconcile on a load with loose thans: the complete bales\' numbers are read, the loose thans are counted and said', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await logSpecLoad(bot, id);
  const realRead = saleDocReconcile.readBaleDigits;
  saleDocReconcile.readBaleDigits = async () => ({ digits: new Set(['8801', '8805', '8830']), error: null });
  try {
    const card = reviewCardTo(bot, '777');
    await tapOn(bot, card, '777', /^🧮 Reconcile dispatch doc$/);
    const drawn = lastEdit(bot);
    assert.deepEqual(F.shownLines(drawn), [
      ...HEAD(id), ...PURPOSE,
      '📑 Doc check: 3/4 matched',
      '⚠️ Not in doc: 8802',
      '🧵 9031-C',
      ' • 3 - Gray · 2B + 6t',
      '    Bales: 🟢8801, 8802',
      '    Loose from: 8803 (4), 8810 (2)',
      ' • 6 - Black · 1B + 4t',
      '    Bales: 🟢8805',
      '    Loose from: 8806 (4)',
      ...VIEW_N.slice(7, 15),
      '    Bales: 🟢8830',
      '19 loose thans are counted, not read from the document.',
    ]);
    assert.deepEqual(F.labels(drawn), [
      ['✅ Approve dispatch', '↩️ Send back'],
      ['🔁 Show bales + thans'],
      ['📄 Dispatch doc', '🔁 Re-check dispatch doc'],
    ]);
    // A view tap clears the marks (a reading is not part of a view).
    await tapOn(bot, drawn, '777', /^🔁 Show bales \+ thans$/);
    assert.deepEqual(F.shownLines(lastEdit(bot)), [...HEAD(id), ...PURPOSE, ...VIEW_B]);
    assert.equal(F.labels(lastEdit(bot))[2][1], '🧮 Reconcile dispatch doc');
    // 🧮 on the bale list: the same reading, the same sentence.
    await F.tapper(bot, '777')(`trf:bn:${id}`);
    const list = F.sentTo(bot, '777').pop();
    const q = F.cb(`trf:bnr:${id}`, '777', list.args.opts.message_id || 5);
    await F.controller.handleCallbackQuery(bot, q);
    const relisted = F.visible(lastEdit(bot));
    assert.match(relisted, /📑 Doc check: 3\/4 matched/);
    assert.match(relisted, /\n19 loose thans are counted, not read from the document\./);
  } finally {
    saleDocReconcile.readBaleDigits = realRead;
  }
});

test('the bale list: an admin reads where the loose thans came from; anyone else reads no loose than\'s number (D6)', async () => {
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await logSpecLoad(bot, id);
  const head = [`📦 ${F.shortTransferRef(id)} — 4B + 19t`, 'Kano office → Lagos', 'Total thans: 39 (20 in 4 bales + 19 loose)'];
  await F.tapper(bot, '777')(`trf:bn:${id}`);
  let list = F.sentTo(bot, '777').pop();
  assert.deepEqual(F.shownLines(list), [...head, ...VIEW_N]);
  assert.deepEqual(F.labels(list), [['📄 Dispatch doc'], ['🧮 Reconcile dispatch doc'], ['⬅ Back']]);
  // The warehouse person: the passive card's chip says B + t, the list has no loose numbers.
  await F.tapper(bot, 'dd')(`trf:lcard:${id}`);
  const passive = F.screen(bot, 'dd');
  assert.ok(F.labels(passive).some((r) => r[0] === '📦 4B + 19t — view all'));
  await F.tapper(bot, 'dd')(`trf:bn:${id}`);
  list = F.sentTo(bot, 'dd').pop();
  assert.deepEqual(F.shownLines(list), [
    ...head,
    '🧵 9031-C',
    ' • 3 - Gray · 2B + 6t', '    Bales: 8801, 8802',
    ' • 6 - Black · 1B + 4t', '    Bales: 8805',
    ' • 1 - White · 3t',
    ' • 2 - Off White · 3t',
    ' • 5 - Navy · 3t',
    '🧵 9043-B',
    ' • Shade 9 · 1B', '    Bales: 8830',
    '19 loose thans (counted, no numbers)',
  ]);
  assert.doesNotMatch(F.visible(list), LOOSE_NUMBERS);
  // After approval the receiver's list reads the same, and has no loose number either.
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(await F.approvalQueueRepository.getByRequestId(id))}`);
  await F.tapper(bot, 'rr')(`trf:bn:${id}`);
  list = F.sentTo(bot, 'rr').pop();
  assert.match(F.visible(list), /\n19 loose thans \(counted, no numbers\)\n?$/);
  assert.doesNotMatch(F.visible(list), LOOSE_NUMBERS);
});

test('a load of loose thans only has a list too, and a bale list longer than one message is split with nothing dropped', async () => {
  // Loose thans alone: no complete bale number, and still a chip and a list.
  F.reset();
  const small = await raise([{ design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }]);
  const sb = F.newBot();
  await F.tapper(sb, 'dd')(`trf:acc:${small}`);
  await F.tapper(sb, 'dd')('trf:bl:la'); // 3t = the order: the review opens
  await F.tapper(sb, 'dd')('trf:bl:go');
  await sendPhoto(sb, 'dd');
  await F.tapper(sb, 'dd')(`trf:lcard:${small}`);
  assert.ok(F.labels(F.screen(sb, 'dd')).some((r) => r[0] === '📦 3t — view all'));
  await F.tapper(sb, 'dd')(`trf:bn:${small}`);
  assert.deepEqual(F.shownLines(F.sentTo(sb, 'dd').pop()), [
    `📦 ${F.shortTransferRef(small)} — 3t`, 'Kano office → Lagos', 'Total thans: 3 (3 loose)',
    '🧵 9031-C', ' • 1 - White · 3t', '3 loose thans (counted, no numbers)',
  ]);

  F.reset();
  F.STORE.length = 0;
  // 400 complete bales of one than and 10 opened bales with one than left, all 8 digits.
  // (Review of the whole feature, A3: the 900B + 260t this test once parked does not
  // fit the request's one sheet cell and is now refused at the dispatch; 400
  // eight-digit numbers fit the cell and still need two messages.)
  for (let i = 0; i < 400; i += 1) F.bale(20000000 + i, '9300', '2', 'Kano office', 1);
  for (let i = 0; i < 10; i += 1) F.bale(40000000 + i, '9300', '2', 'Kano office', 2, 1);
  F.bale(900, '9006', '3', 'Lagos', 1);
  const id = await raise([{ design: '9300', shade: '2', qty: 400, thans: 10 }]);
  // The warehouse person's picks, through the service (500 taps are not the point here).
  const all = await F.inventoryRepository.getAll();
  const complete = all.filter((r) => r.design === '9300' && Number(r.packageNo) < 40000000);
  const loose = all.filter((r) => r.design === '9300' && Number(r.packageNo) >= 40000000 && r.status === 'available');
  const sub = await transferService.submitForAdminReview(id, 'dd', {
    v: 2,
    lines: [{
      b: complete.map((r) => ({ n: r.packageNo, c: r.arrivalBatch })),
      t: loose.map((r) => ({ u: r.baleUid, r: r.rowIndex, n: r.packageNo, th: r.thanNo, c: r.arrivalBatch })),
    }],
  }, { leftOn: TODAY });
  assert.ok(sub.ok, sub.message);
  const bot = F.newBot();
  for (const [uid, admin] of [['777', true], ['dd', false]]) {
    await F.tapper(bot, uid)(`trf:bn:${id}`);
    const pieces = F.sentTo(bot, uid);
    assert.ok(pieces.length >= 2, `${uid}: the list goes out in pieces`);
    const shownAll = pieces.map(F.visible).join('\n');
    const nums = (re) => (shownAll.match(re) || []);
    assert.equal(new Set(nums(/\b2\d{7}\b/g)).size, 400, `${uid}: every complete bale's number`);
    if (admin) assert.equal(new Set(nums(/\b4\d{7}\b/g)).size, 10, 'the admin: every bale a loose than came from');
    else {
      assert.equal(nums(/\b4\d{7}\b/g).length, 0, 'anyone else: none (D6)');
      assert.match(shownAll, /\n10 loose thans \(counted, no numbers\)\n?/);
    }
    assert.match(shownAll, / {4}Bales, continued: /);
    for (const p of pieces) assert.ok(F.visible(p).length <= 4096);
  }
  // The admin card in the bale-numbers view: as many numbers as fit, and the 📦 chip lists them all.
  const row = await F.approvalQueueRepository.getByRequestId(id);
  await F.transferFlow.handleCallback(bot, F.cb(`trf:vw:${id}:n:${tokOf(row)}`, '777'));
  const drawn = lastEdit(bot);
  assert.ok(F.visible(drawn).length <= 4096);
  assert.match(F.visible(drawn), /Not every bale number is printed here: 📦 view all lists them\./);
  assert.ok(F.labels(drawn).some((r) => r[0] === '📦 400B + 10t — view all'));
  F.checkKeyboards(bot);
});

test('a load with no loose thans logged the new way: today\'s words and today\'s buttons, no view row (last check, R1)', async () => {
  const run = async (loose) => {
    F.reset({ loose });
    const id = await raise([{ design: '9043-B', shade: '9', qty: 2 }]);
    const bot = F.newBot();
    const tap = F.tapper(bot, 'dd');
    await tap(`trf:acc:${id}`);
    if (loose) { await tap('trf:bl:c:0'); await tap('trf:bl:c:1'); } else { await tap('trf:bl:t:0'); await tap('trf:bl:t:1'); await tap('trf:bl:nx'); }
    await tap('trf:bl:go');
    await sendPhoto(bot, 'dd');
    const row = await F.approvalQueueRepository.getByRequestId(id);
    await F.tapper(bot, 'dd')(`trf:bn:${id}`);
    return { id, bot, row, card: reviewCardTo(bot, '777'), list: F.sentTo(bot, 'dd').pop() };
  };
  const off = await run(false);
  const on = await run(true);
  const plain = (c, id) => F.textOf(c).split(id).join('<id>').split(F.shortTransferRef(id)).join('<ref>');
  assert.equal(plain(on.card, on.id), plain(off.card, off.id), 'the same words as a legacy package');
  assert.doesNotMatch(F.visible(on.card), /Total thans/);
  assert.ok(!F.labels(off.card).flat().some((t) => /^🔁 Show/.test(t)), 'a legacy package has no switch');
  // TRF-26 (last check, R1) — an ordinary package is today's package: the
  // same buttons as a legacy one, and no view switch (section 6).
  assert.ok(!F.labels(on.card).flat().some((t) => /^🔁 Show/.test(t)), 'an ordinary package has no switch');
  assert.deepEqual(F.labels(on.card), F.labels(off.card));
  // The bale list is today's too.
  assert.match(F.visible(on.list), /^📦 .* — 2 bales\n/);
  assert.equal(plain(on.list, on.id), plain(off.list, off.id));
});

test('the settled card an admin opens carries the view switch; the receiver\'s does not, and reads as today', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const row = await logSpecLoad(bot, id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  assert.equal((await F.approvalQueueRepository.getByRequestId(id)).status, 'approved', 'received');
  await F.tapper(bot, '777')(`trf:lcard:${id}`);
  const card = F.screen(bot, '777');
  const lines = F.shownLines(card);
  assert.equal(lines[0], `🚚 ${F.shortTransferRef(id)}`);
  assert.deepEqual(lines.slice(-(VIEW_B.length + 1)), ['Total thans: 39 (20 in 4 bales + 19 loose)', ...VIEW_B]);
  assert.ok(F.datas(card).includes(`trf:vw:${id}:t:-`));
  assert.deepEqual(F.kbRows(card).at(-1)[0], { text: '⬅ Back', callback_data: 'trf:list' });
  await tapOn(bot, card, '777', /^🔁 Show in thans$/);
  const drawn = lastEdit(bot);
  assert.deepEqual(F.shownLines(drawn).slice(-VIEW_T.length), VIEW_T);
  assert.deepEqual(F.kbRows(drawn).at(-1), F.kbRows(card).at(-1));
  // A token on a settled card is out of date.
  await F.tapper(bot, '777')(`trf:vw:${id}:n:${tokOf(row)}`);
  assert.equal(alerts(bot).pop(), 'This card is out of date — open the transfer again from 📋 Transfers.');
  // The receiver: today's settled card, no switch, no loose number.
  await F.tapper(bot, 'rr')(`trf:lcard:${id}`);
  const theirs = F.screen(bot, 'rr');
  assert.ok(!F.datas(theirs).some((d) => /^trf:vw:/.test(d)));
  assert.doesNotMatch(F.visible(theirs), /Total thans|Loose from/);
  F.checkKeyboards(bot);
});

test('a closed load names who closed it in every view, also when the closer is stored as a bare number', async () => {
  // APR-NAME (19-Dec-2026) looks a closer stored as a bare number up again when
  // a transfer card is drawn. The view switch redraws the card: it must do the
  // same, or the name the admin just read turns into a number at the tap.
  F.reset();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const row = await logSpecLoad(bot, id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  await F.approvalQueueRepository.updateStatus(id, 'rejected', null, '87940000001');
  const approvalCards = require(path.join(SRC, 'services/approvalCards'));
  const realLabel = approvalCards.resolveUserLabel;
  approvalCards.resolveUserLabel = async (uid, b, o) => (String(uid) === '87940000001' ? 'Closer C (87940000001)' : realLabel(uid, b, o));
  try {
    await F.tapper(bot, '777')(`trf:lcard:${id}`);
    const card = F.screen(bot, '777');
    const closedLine = (call) => F.shownLines(call).find((l) => /Closed by/.test(l));
    const opened = closedLine(card);
    assert.match(opened, /^❌ Closed by Closer C \(87940000001\) · /, 'the opened card names the closer');
    let shown = card;
    for (const label of [/^🔁 Show in thans$/, /^🔁 Show bale numbers$/, /^🔁 Show bales \+ thans$/]) {
      await tapOn(bot, shown, '777', label);
      shown = lastEdit(bot);
      assert.equal(closedLine(shown), opened, `the same closed line after ${label}`);
    }
    assert.deepEqual(F.shownLines(shown).slice(-VIEW_B.length), VIEW_B, 'and the card is back on its first view');
  } finally {
    approvalCards.resolveUserLabel = realLabel;
  }
  F.checkKeyboards(bot);
});

test('names with _ * [ and a backtick on the admin card, in every view, and on the bale list', async () => {
  F.reset();
  const odd = 'Gr_ay *[x`';
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: odd, qty: 1, thans: 4 }]);
  const bot = F.newBot();
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  await tap('trf:bl:c:0');
  await tap('trf:bl:o:0'); // 1B + 4t → the review
  await tap('trf:bl:go');
  await sendPhoto(bot, 'dd');
  const card = reviewCardTo(bot, '777');
  assert.ok(F.shownLines(card).includes(` • 3 - ${odd} · 1B + 4t`));
  await tapOn(bot, card, '777', /^🔁 Show in thans$/);
  assert.ok(F.shownLines(lastEdit(bot)).includes(` • 3 - ${odd} · 9 thans (5 in 1 bale + 4 loose)`));
  await tapOn(bot, lastEdit(bot), '777', /^🔁 Show bale numbers$/);
  assert.ok(F.shownLines(lastEdit(bot)).includes(` • 3 - ${odd} · 1B + 4t`));
  await F.tapper(bot, '777')(`trf:bn:${id}`);
  assert.ok(F.shownLines(F.sentTo(bot, '777').pop()).includes(` • 3 - ${odd} · 1B + 4t`));
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(await F.approvalQueueRepository.getByRequestId(id))}`);
  assert.ok(F.shownLines(lastEdit(bot)).includes(` • 9031-C / 3 - ${odd}: 1B (8801) + 4t`));
});
