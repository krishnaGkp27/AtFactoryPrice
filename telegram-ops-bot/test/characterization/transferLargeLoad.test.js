'use strict';
/**
 * TRF-25 — a LARGE transfer goes all the way, and every message of it is
 * delivered.
 *
 * A request may hold up to 40 lines. A message past Telegram's 4,096
 * characters (a photo caption past 1,024) reaches nobody, and most sends in
 * the transfer flow are best-effort, so such a failure is silent: the admins'
 * approval card of a large load could not be delivered and nobody could
 * approve the dispatch. This file drives whole transfers of several hundred
 * bales through the real controller on a bot that refuses what Telegram
 * refuses AND keeps a list of every refusal, the swallowed ones included:
 * raise, dispatch (every bale ticked), the admins' approval, a receipt in
 * parts, the admin's confirmation, the rest, the bale list. Nothing may be
 * refused, with the receipt review on and off.
 *
 * People, stores, designs and bale numbers are made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,abdul,musa';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const telegramMarkdown = require('../helpers/telegramMarkdown');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const fake = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], Settings: [['key', 'value']] });
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const customersRepository = S('repositories/customersRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const transactionsRepository = S('repositories/transactionsRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const telegramFiles = S('utils/telegramFiles');
const driveBackup = S('services/vision/driveBackup');
const saleDocReconcile = S('services/saleDocReconcile');
const transferFlow = S('flows/transferFlow');
transferFlow._internals.purposeSteps.force(null);
const transferService = S('services/transferService');
const transferReminder = S('services/transferReminder');
const dates = S('utils/dates');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
transactionsRepository.append = async () => {};
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'application/pdf', ext: 'pdf' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: 'https://drive.example/xyz' }, readableName: 'file.pdf' });
const PEOPLE = [
  { user_id: '4242', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '777', name: 'Ajeet', role: 'admin', status: 'active' },
  { user_id: '888', name: 'John', role: 'admin', status: 'active' },
];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;
customersRepository.getAll = async () => [{ customer_id: 'CUST-0042', name: 'Sample Buyer Ltd', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' }];
let settings = {};
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...settings });

const STORE = [];
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));
inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
  const set = new Set((pkgs || []).map(String));
  const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const rows = STORE.filter((r) => r.status === from && (uidSet ? uidSet.has(r.baleUid) : (set.has(r.packageNo) && (!opts.warehouse || low(r.warehouse) === low(opts.warehouse)))));
  rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
  return rows.map((r) => ({ ...r }));
};

/** A bot that refuses what Telegram refuses and keeps every refusal, also the ones the flow swallows. */
function recordingBot() {
  const bot = telegramMarkdown.strict(createFakeBot());
  bot.refused = [];
  for (const m of ['sendMessage', 'editMessageText', 'editMessageCaption', 'sendPhoto', 'sendDocument']) {
    const f = bot[m].bind(bot);
    bot[m] = async (...a) => {
      // A document's caption has the same 1,024 limit as a photo's.
      if (m === 'sendDocument' && a[2] && a[2].caption && [...String(a[2].caption)].length > 1024) {
        bot.refused.push(`${m} to ${a[0]}: caption is too long (${String(a[2].caption).length})`);
        throw new Error('ETELEGRAM: 400 Bad Request: message caption is too long');
      }
      try {
        const r = await f(...a);
        if (m === 'sendMessage') bot.lastSentId = r && r.message_id;
        return r;
      } catch (e) {
        const edit = m === 'editMessageText' || m === 'editMessageCaption';
        const head = String(edit ? a[0] : a[1]).split('\n')[0].slice(0, 70);
        bot.refused.push(`${m} to ${edit ? 'an edit' : a[0]}: ${e.message} «${head}»`);
        throw e;
      }
    };
  }
  return bot;
}
const tap = (bot, uid, data, messageId = 5) => controller.handleCallbackQuery(bot, cb(data, uid, messageId));
const photo = (bot, uid, fid) => controller.handleFileMessage(bot, { chat: { id: uid }, from: { id: uid, first_name: 'T' }, photo: [{ file_id: fid }] });
const pdf = (bot, uid, fid) => controller.handleFileMessage(bot, { chat: { id: uid }, from: { id: uid, first_name: 'T' }, document: { file_id: fid, mime_type: 'application/pdf', file_name: `${fid}.pdf` } });
const textOf = (c) => String((c && (c.args.text || (c.args.opts && c.args.opts.caption))) || '');
const sentTo = (bot, uid) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === String(uid));
const lastScreen = (bot, uid) => bot.calls.filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(uid))
  || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === String(uid))).at(-1);
const kbOf = (c) => (((c && c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || []).flat();
const shown = (c) => telegramMarkdown.parse(textOf(c)).text;
const numbersIn = (text) => (String(text).match(/\b\d{5}\b/g) || []);

/** `nLines` designs of `per` bales each, available in Lagos. @returns {{lines, all}} */
function stock(nLines, per) {
  STORE.length = 0;
  const lines = []; const all = [];
  let n = 10000; let rowIndex = 1;
  for (let i = 0; i < nLines; i += 1) {
    const design = `9${String(100 + i)}`;
    for (let k = 0; k < per; k += 1) {
      n += 1; rowIndex += 1;
      STORE.push({ rowIndex, baleUid: `U-${n}`, packageNo: String(n), design, shade: String((i % 7) + 1), warehouse: 'Lagos', status: 'available', productType: 'fabric', yards: 150, pricePerYard: 0 });
      all.push(String(n));
    }
    lines.push({ design, shade: String((i % 7) + 1), qty: per });
  }
  return { lines, all };
}

function reset(extra = {}) {
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  settings = { ...extra };
  cellLimit = false; // review A3 — only the loose cases run on the cell-limited sheet
  fake._store.set('ApprovalQueue', [QUEUE_HEADER]);
}

/**
 * One large transfer, end to end. Every bot used is a recordingBot; the
 * caller reads `refused` over all of them.
 */
async function lifecycle(nLines, per, { review }) {
  reset(review ? {} : { TRANSFER_RECEIPT_REVIEW: '0' });
  const { lines, all } = stock(nLines, per);
  const bots = [];
  const nb = () => { const b = recordingBot(); bots.push(b); return b; };
  const refused = () => bots.flatMap((b) => b.refused);

  // 1. Amina's confirm card → ✅ Send.
  const raise = nb();
  sessionStore.set('4242', {
    type: 'transfer_flow', step: 'confirm', pSteps: true, flowMessageId: 5, ttlMs: 30 * 60 * 1000,
    from: 'Lagos', to: 'Kano office', lines,
    dispatcher: { user_id: 'abdul', name: 'Abdul' }, receiver: { user_id: 'musa', name: 'Musa' },
    purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: dates.lagosDayPlus(3),
    idemKey: `card-${nLines}-${per}-${review}`,
  });
  await tap(raise, '4242', 'trf:send');
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock').at(-1);
  assert.ok(row, 'the transfer was raised');
  const id = row.requestId;
  assert.equal(sentTo(raise, 'abdul').length, 1, 'the dispatcher got the card');
  assert.equal(sentTo(raise, '777').length, 1);
  assert.equal(sentTo(raise, 'musa').length, 1, 'the receiving store was told');

  // 2. Abdul ticks every bale of every line, reviews, dispatches, sends the photo.
  const disp = nb();
  await tap(disp, 'abdul', `trf:acc:${id}`);
  for (let i = 0; i < nLines; i += 1) {
    for (let k = 0; k < per; k += 1) await tap(disp, 'abdul', `trf:bl:t:${k}`);
    await tap(disp, 'abdul', 'trf:bl:nx');
  }
  const review1 = lastScreen(disp, 'abdul');
  assert.match(shown(review1), new RegExp(`dispatch ${all.length} bale\\(s\\)\\?`), 'the dispatcher\'s confirm card was drawn');
  assert.ok(kbOf(review1).some((b) => b.callback_data === 'trf:bl:go'));
  await tap(disp, 'abdul', 'trf:bl:go');
  await photo(disp, 'abdul', 'LOAD1');
  const r1 = await approvalQueueRepository.getByRequestId(id);
  assert.equal(r1.actionJSON.stage, 'admin_review');
  // His own card is sealed with one more line (the photo and the file's
  // link): the seal and that line are fitted as one message.
  const seal = disp.callsTo('editMessageText').map(textOf).filter((t) => /photo attached\*/.test(t)).at(-1);
  assert.ok(seal, 'the dispatcher\'s card was sealed with the photo line');
  assert.ok(telegramMarkdown.parse(seal).text.length <= 4096);
  assert.match(seal, /\n📸 \*Dispatch photo attached\*\n🔗 https:\/\/drive\.example\/xyz$/, 'the photo line is the last line, whole');

  // 3. Both admins got the approval card, with every line on it.
  for (const a of ['777', '888']) {
    const card = sentTo(disp, a).find((c) => /awaiting your approval/.test(textOf(c)));
    assert.ok(card, `${a} got the approval card`);
    assert.equal((shown(card).match(/^ • /gm) || []).length, nLines, 'no line is dropped');
    assert.ok(kbOf(card).some((b) => /^trf:adok:/.test(b.callback_data)), 'with ✅ Approve dispatch');
  }
  const tok = (Date.parse(((r1.actionJSON || {}).pendingDispatch || {}).submittedAt || '') || 0).toString(36);
  const adm = nb();
  await tap(adm, '777', `trf:adok:${id}:${tok}`);
  assert.equal(STORE.filter((r) => r.status === 'in_transit').length, all.length, 'the load is on the road');
  assert.ok(sentTo(adm, 'musa').some((c) => /incoming/.test(textOf(c))), 'the receiver got the card');

  // 4. The whole list: 📦 view all prints every number, in order, in as many messages as it takes.
  const peek = nb();
  await tap(peek, '888', `trf:bn:${id}`);
  const pieces = sentTo(peek, '888');
  assert.deepEqual(numbersIn(pieces.map(shown).join('\n')), all, 'every bale number, once, in order');
  assert.ok(kbOf(pieces.at(-1)).some((b) => b.callback_data === `trf:bnx:${id}`), 'the buttons ride the last message');

  // 5. Musa: most of the load arrived, ticks those bales, sends the PDF.
  const part = Math.max(2, Math.floor(all.length * 0.72));
  const rcv = nb();
  await tap(rcv, 'musa', `trf:rcvp:${id}`);
  const pid = sessionStore.get('musa').flowMessageId;
  assert.match(shown(lastScreen(rcv, 'musa')), /which bales are here now\?/, 'the arrival list was drawn');
  for (let i = 0; i < part; i += 1) await tap(rcv, 'musa', `trf:rp:t:${i}`, pid);
  await tap(rcv, 'musa', 'trf:rp:go', pid);
  await pdf(rcv, 'musa', 'RCPT1');

  if (review) {
    // 6a. The admins confirm receipt 1: the receiver gets the confirmation WITH the card.
    assert.ok(sentTo(rcv, '777').some((c) => /Receipt 1 to confirm/.test(textOf(c))), 'the admins got receipt 1');
    const conf = nb();
    await tap(conf, '777', `trf:rcok:${id}:1`);
    const drill = lastScreen(conf, '777');
    assert.match(shown(drill), /^📥 Receipt 1 of .+ — to confirm\n/, 'the card with ✅ Confirm receipt was drawn');
    assert.ok(kbOf(drill).some((b) => b.callback_data === `trf:rcyes:${id}:1`));
    assert.match(shown(drill), new RegExp(`This delivery \\(${part}\\):`));
    await tap(conf, '777', `trf:rcyes:${id}:1`);
    assert.equal(STORE.filter((r) => r.status === 'available' && r.warehouse === 'Kano office').length, part);
    const got = sentTo(conf, 'musa').find((c) => /receipt 1 confirmed by/.test(textOf(c)));
    assert.ok(got, 'the receiver was told, in the message that carries the card');
    assert.ok(kbOf(got).some((b) => b.callback_data === `trf:rcv:${id}`), 'with ✅ Received for the rest');
    assert.ok(sentTo(conf, 'abdul').some((c) => /receipt 1 confirmed by/.test(textOf(c))), 'and the dispatcher');
    // 7a. The rest arrives: ✅ Received → PDF → the other admin confirms → closed.
    const last = nb();
    await tap(last, 'musa', `trf:rcv:${id}`);
    await pdf(last, 'musa', 'RCPT2');
    await tap(last, '888', `trf:rcyes:${id}:2`);
  } else {
    // 6b. No review: the delivery applies at once; the dispatcher hears of it.
    assert.equal(STORE.filter((r) => r.status === 'available' && r.warehouse === 'Kano office').length, part);
    assert.ok(sentTo(rcv, 'abdul').some((c) => /This delivery:/.test(textOf(c))), 'the dispatcher was told of the delivery');
    const last = nb();
    await tap(last, 'musa', `trf:rcv:${id}`);
    await pdf(last, 'musa', 'RCPT2');
  }
  const done = await approvalQueueRepository.getByRequestId(id);
  assert.equal(done.status, 'approved', 'the transfer is received');
  assert.equal(STORE.filter((r) => r.status === 'available' && r.warehouse === 'Kano office').length, all.length);

  // 8. Opened afterwards by the person who raised it.
  const view = nb();
  await tap(view, '4242', `trf:info:${id}`);
  assert.match(shown(lastScreen(view, '4242')), /Sample Buyer Ltd/);
  return { refused: refused(), bots, id, all };
}

for (const [nLines, per] of [[40, 21], [40, 12], [12, 21], [3, 5]]) {
  for (const review of [true, false]) {
    test(`${nLines} lines of ${per} bales (${nLines * per} bales), receipt review ${review ? 'on' : 'off'}: every message of the transfer is delivered`, async () => {
      const { refused } = await lifecycle(nLines, per, { review });
      assert.deepEqual(refused, [], 'nothing was refused by Telegram');
    });
  }
}

test('a seal is fitted with the photo line added under it: one that fits with that line lists every bale, a larger one gives numbers up and keeps the line', async () => {
  // An admin dispatches (no review of the dispatch): his own card is sealed
  // `dispatched, bales logged` with every bale, then the photo line and the
  // file's link are added. 24 lines of 20 bales is just inside one message
  // WITH that line; 40 lines of 21 is far over.
  for (const [nLines, per, whole] of [[24, 20, true], [40, 21, false]]) {
    reset();
    const { lines, all } = stock(nLines, per);
    const bot = recordingBot();
    sessionStore.set('4242', {
      type: 'transfer_flow', step: 'confirm', pSteps: true, flowMessageId: 5, ttlMs: 30 * 60 * 1000,
      from: 'Lagos', to: 'Kano office', lines,
      dispatcher: { user_id: '777', name: 'Ajeet' }, receiver: { user_id: 'musa', name: 'Musa' },
      purpose: { code: 'stock' }, idemKey: `seal-${nLines}-${per}`,
    });
    await tap(bot, '4242', 'trf:send');
    const id = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock').at(-1).requestId;
    await tap(bot, '777', `trf:acc:${id}`);
    for (let i = 0; i < nLines; i += 1) {
      for (let k = 0; k < per; k += 1) await tap(bot, '777', `trf:bl:t:${k}`);
      await tap(bot, '777', 'trf:bl:nx');
    }
    await tap(bot, '777', 'trf:bl:go');
    await photo(bot, '777', 'LOAD1');
    assert.equal((await approvalQueueRepository.getByRequestId(id)).actionJSON.stage, 'in_transit', 'an admin\'s dispatch needs no second admin');
    const seal = bot.callsTo('editMessageText').map(textOf).filter((t) => /dispatched\* — bales logged/.test(t)).at(-1);
    assert.ok(seal, 'the admin\'s card was sealed');
    assert.match(seal, /\n📸 \*Dispatch photo attached\*\n🔗 https:\/\/drive\.example\/xyz$/, 'the photo line is the last line, whole');
    assert.ok(telegramMarkdown.parse(seal).text.length <= 4096);
    const listed = numbersIn(seal.split('\n📸 *')[0]);
    if (whole) {
      assert.ok(telegramMarkdown.parse(seal).text.length > 4096 - 260, 'this load is the case a fixed margin would cut');
      assert.deepEqual(listed, all, 'every bale is on the seal');
    } else {
      assert.ok(listed.length < all.length && listed.length >= nLines, 'the most numbers that fit, and no line dropped');
      assert.match(seal, /Not every bale number is printed here/);
    }
    assert.deepEqual(bot.refused, []);
  }
});

test('a small transfer reads exactly as before: every bale number on every card, and no note about a list', async () => {
  const { bots, all } = await lifecycle(3, 5, { review: true });
  const texts = bots.flatMap((b) => b.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map(textOf));
  assert.ok(!texts.some((t) => /Not every (bale )?number/.test(t)), 'no card left a number out');
  assert.ok(!texts.some((t) => /^ • .* … \+\d+\)$/m.test(t)), 'no line of a card was shortened');
  const approval = texts.find((t) => /awaiting your approval/.test(t));
  assert.deepEqual(numbersIn(approval), all);
});

test('a large card shows as many numbers as fit: one more on every line would not fit one message', async () => {
  const { fitBalesAt } = transferFlow._internals;
  const lists = Array.from({ length: 40 }, (_, i) => Array.from({ length: 16 }, (_x, k) => String(10001 + i * 16 + k)));
  const build = ({ cap }) => lists.map((l, i) => ` • Shade ${i} ×${l.length} (${l.length <= cap ? l.join(', ') : `${l.slice(0, cap).join(', ')} … +${l.length - cap}`})`).join('\n');
  const fitted = fitBalesAt(build);
  assert.ok(fitted.cap > 0 && fitted.cap < 16, `the cap is ${fitted.cap}`);
  assert.ok(telegramMarkdown.parse(fitted.text).text.length <= 4096);
  assert.ok(telegramMarkdown.parse(build({ cap: fitted.cap + 1 })).text.length > 4096, 'the next cap is over the limit');
  // What fits whole is returned whole, whatever its raw length: marks are not counted.
  const marked = `${'*bold* '.repeat(585)}x`;                       // 4,096 raw characters, 2,926 shown
  assert.equal(marked.length, 4096);
  assert.deepEqual(fitBalesAt(() => marked), { text: marked, cap: Infinity });
  const wide = ({ cap }) => (cap === Infinity ? `${'*b*'.repeat(1365)}x` : 'short');   // 4,096 raw, 1,366 shown
  assert.equal(fitBalesAt(wide).cap, Infinity, 'a card over 3,900 raw characters that Telegram would show in full is not cut');
  const over = ({ cap }) => (cap === Infinity ? 'y'.repeat(4097) : `y${'z'.repeat(Math.min(cap, 50))}`);
  assert.equal(fitBalesAt(over).text.length <= 4096, true);
  // Nothing helps a text that is too long without one number: it is returned as it is.
  assert.equal(fitBalesAt(() => 'q'.repeat(5000)).cap, 0);
  // A caption has its own limit.
  assert.equal(fitBalesAt(({ cap }) => 'c'.repeat(cap === Infinity ? 2000 : Math.min(cap, 2000)), 1024).text.length, 1024);
});

test('🧮 Reconcile on the bale list redraws that list in place: the tap no longer takes its own message down', async () => {
  reset();
  const { all } = stock(2, 3);
  const aj = {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'in_transit', dispatcher: 'abdul', receiver: 'musa',
    lines: [{ design: '9100', shade: '1', qty: 3 }, { design: '9101', shade: '2', qty: 3 }],
    dispatched: [{ design: '9100', shade: '1', requested: 3, sent: 3, bales: all.slice(0, 3) }, { design: '9101', shade: '2', requested: 3, sent: 3, bales: all.slice(3) }],
    bales: all, baleUids: all.map((n) => `U-${n}`), dispatchDoc: { fileId: 'LOAD1', kind: 'photo' },
  };
  STORE.forEach((r) => { r.status = 'in_transit'; r.warehouse = 'Kano office'; });
  const realFind = transferService.findTransfer;
  const realRead = saleDocReconcile.readBaleDigits;
  transferService.findTransfer = async () => ({ requestId: 'TR-20261212-009', user: '4242', status: 'pending', createdAt: '2026-12-12T08:00:00.000Z', actionJSON: JSON.parse(JSON.stringify(aj)) });
  saleDocReconcile.readBaleDigits = async () => ({ digits: new Set(all.slice(0, 5)), error: null });
  try {
    const bot = recordingBot();
    await tap(bot, '777', 'trf:bn:TR-20261212-009', 40);
    const list = sentTo(bot, '777').at(-1);
    const listId = bot.lastSentId;
    assert.ok(kbOf(list).some((b) => b.callback_data === 'trf:bnr:TR-20261212-009'));
    const before = bot.callsTo('deleteMessage').length;
    await tap(bot, '777', 'trf:bnr:TR-20261212-009', listId);
    assert.equal(bot.callsTo('deleteMessage').length, before, 'the list was not deleted by its own button');
    const edits = bot.callsTo('editMessageText').filter((c) => c.args.opts && c.args.opts.message_id === listId);
    assert.ok(edits.length >= 1, 'it was redrawn in place');
    assert.match(textOf(edits.at(-1)), /🟢/, 'with the matches marked');
    assert.deepEqual(bot.refused, []);
    // Any other transfer tap still closes the list.
    await tap(bot, '777', 'trf:bnx:TR-20261212-009', listId);
    assert.ok(bot.callsTo('deleteMessage').some((c) => c.args.messageId === listId));
  } finally {
    transferService.findTransfer = realFind;
    saleDocReconcile.readBaleDigits = realRead;
  }
});

/* ── the other turns of a large transfer ───────────────────────────────── */

/** Raise a large transfer from Amina's confirm card. @returns {Promise<{id, all, lines}>} */
async function raiseLarge(bot, nLines, per, key) {
  const { lines, all } = stock(nLines, per);
  sessionStore.set('4242', {
    type: 'transfer_flow', step: 'confirm', pSteps: true, flowMessageId: 5, ttlMs: 30 * 60 * 1000,
    from: 'Lagos', to: 'Kano office', lines,
    dispatcher: { user_id: 'abdul', name: 'Abdul' }, receiver: { user_id: 'musa', name: 'Musa' },
    purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: dates.lagosDayPlus(3),
    idemKey: `turn-${key}`,
  });
  await tap(bot, '4242', 'trf:send');
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock').at(-1);
  return { id: row.requestId, all, lines };
}
/** Abdul ticks every bale and dispatches with a photo; an admin approves when `approve`. */
async function dispatchLarge(bot, id, nLines, per, { approve = true } = {}) {
  await tap(bot, 'abdul', `trf:acc:${id}`);
  for (let i = 0; i < nLines; i += 1) {
    for (let k = 0; k < per; k += 1) await tap(bot, 'abdul', `trf:bl:t:${k}`);
    await tap(bot, 'abdul', 'trf:bl:nx');
  }
  await tap(bot, 'abdul', 'trf:bl:go');
  await photo(bot, 'abdul', 'LOAD1');
  const r1 = await approvalQueueRepository.getByRequestId(id);
  const tok = (Date.parse(((r1.actionJSON || {}).pendingDispatch || {}).submittedAt || '') || 0).toString(36);
  if (approve) await tap(bot, '777', `trf:adok:${id}:${tok}`);
  return tok;
}
/** Musa reports (or, with the review off, receives) the first `n` bales with a PDF. */
async function receiveSome(bot, id, n) {
  await tap(bot, 'musa', `trf:rcvp:${id}`);
  const pid = sessionStore.get('musa').flowMessageId;
  for (let i = 0; i < n; i += 1) await tap(bot, 'musa', `trf:rp:t:${i}`, pid);
  await tap(bot, 'musa', 'trf:rp:go', pid);
  await pdf(bot, 'musa', 'RCPT1');
}
const statusOf = async (id) => (await approvalQueueRepository.getByRequestId(id)).status;
const stageOf = async (id) => (await approvalQueueRepository.getByRequestId(id)).actionJSON.stage;
const N = 40; const PER = 12;

test('a large transfer that is declined, sent back at review, rejected after a part, or whose receipt is cancelled: every message is delivered', async () => {
  // Declined by the dispatcher before dispatch.
  reset();
  let bot = recordingBot();
  let { id } = await raiseLarge(bot, N, PER, 'dec');
  await tap(bot, 'abdul', `trf:dec:${id}`);
  const confirmDecline = kbOf(lastScreen(bot, 'abdul')).find((b) => /^trf:dec[a-z]+:/.test(b.callback_data || ''));
  if (confirmDecline) await tap(bot, 'abdul', confirmDecline.callback_data);
  assert.equal(await statusOf(id), 'rejected', 'declined');
  assert.deepEqual(bot.refused, [], 'declined: nothing refused');

  // Sent back by an admin at the dispatch review.
  reset();
  bot = recordingBot();
  ({ id } = await raiseLarge(bot, N, PER, 'adrj'));
  const tok = await dispatchLarge(bot, id, N, PER, { approve: false });
  assert.equal(await stageOf(id), 'admin_review');
  await tap(bot, '888', `trf:adrj:${id}:${tok}`);
  assert.equal(await stageOf(id), 'requested', 'back with the dispatcher');
  assert.deepEqual(bot.refused, [], 'sent back: nothing refused');

  // Rejected by the receiver after a part was received (review off: the part applied at once).
  reset({ TRANSFER_RECEIPT_REVIEW: '0' });
  bot = recordingBot();
  ({ id } = await raiseLarge(bot, N, PER, 'rej'));
  await dispatchLarge(bot, id, N, PER);
  await receiveSome(bot, id, 100);
  await tap(bot, 'musa', `trf:rej:${id}`);
  await tap(bot, 'musa', `trf:rejc:${id}`);
  assert.equal(await statusOf(id), 'rejected', 'rejected after a part');
  assert.equal(STORE.filter((r) => r.status === 'available' && r.warehouse === 'Lagos').length, N * PER - 100, 'the rest went home');
  assert.deepEqual(bot.refused, [], 'rejected: nothing refused');

  // A waiting receipt cancelled by an admin: the receiver has the card back.
  reset();
  bot = recordingBot();
  ({ id } = await raiseLarge(bot, N, PER, 'rcno'));
  await dispatchLarge(bot, id, N, PER);
  await receiveSome(bot, id, 200);
  await tap(bot, '888', `trf:rcno:${id}:1`);
  await tap(bot, '888', `trf:rcnr:${id}:1:0`);
  const back = sentTo(bot, 'musa').at(-1);
  assert.match(shown(back), /Receipt 1 of .+ cancelled by John/);
  assert.ok(kbOf(back).some((b) => b.callback_data === `trf:rcv:${id}`), 'with his card back');
  assert.deepEqual(bot.refused, [], 'receipt cancelled: nothing refused');
});

test('a large transfer on the lists, on its own cards for every reader, and in the reminders: every message is delivered', async () => {
  for (const stage of ['requested', 'admin_review', 'in_transit']) {
    reset({ TRANSFER_STALE_DAYS: '1' });
    transferReminder._resetForTests();
    const bot = recordingBot();
    const { id } = await raiseLarge(bot, N, PER, `list-${stage}`);
    if (stage !== 'requested') await dispatchLarge(bot, id, N, PER, { approve: stage === 'in_transit' });
    assert.equal(await stageOf(id), stage);
    // Every reader opens it every way a list or a notice offers.
    for (const uid of ['4242', 'abdul', 'musa', '777', '888']) {
      const b = recordingBot();
      await tap(b, uid, 'trf:list');
      await tap(b, uid, `trf:lcard:${id}`);
      await tap(b, uid, `trf:card:${id}`);
      await tap(b, uid, `trf:info:${id}`);
      await tap(b, uid, `trf:less:${id}`);
      await tap(b, uid, `trf:bn:${id}`);
      await tap(b, uid, 'act:my_requests');
      assert.deepEqual(b.refused, [], `${stage}: ${uid} opens the transfer`);
    }
    // The holder's own card comes again after the reminder window; the admins are told of a stale one; then the late notice.
    const rem = recordingBot();
    const created = Date.parse((await approvalQueueRepository.getByRequestId(id)).createdAt);
    const sent = await transferReminder.sweep(rem, { now: created + 3 * 24 * 3600 * 1000, today: dates.lagosDayPlus(5) });
    assert.ok(sent >= 1, `${stage}: the holder was reminded`);
    assert.ok(rem.callsTo('sendMessage').some((c) => /is late/.test(textOf(c))), `${stage}: the late notice went out`);
    assert.deepEqual(rem.refused, [], `${stage}: the reminders`);
    assert.deepEqual(bot.refused, [], stage);
  }
});

test('a bale list longer than one message is sent in pieces that say what they continue', () => {
  const { splitForMessages, balesWithin } = transferFlow._internals;
  const nums = (a, n) => Array.from({ length: n }, (_x, i) => String(a + i));
  let text = '📦 *12Dec·01* — 1800 bales\n_Lagos → Kano office_\n';
  for (const [d, a] of [['9100', 10000], ['9101', 20000], ['9102', 30000]]) text += `\n🧵 *${d}*\n • Shade 1 ×600B (${nums(a, 600).join(', ')})\n`;
  const parts = splitForMessages(text);
  assert.equal(parts.length, 4, 'four messages hold 1,800 numbers');
  for (const part of parts) {
    assert.ok(part.length <= 3900, `a piece of ${part.length} characters`);
    telegramMarkdown.parse(part); // no piece is left with an open mark
  }
  assert.deepEqual(numbersIn(parts.join('\n')), [...nums(10000, 600), ...nums(20000, 600), ...nums(30000, 600)], 'every number, once, in order');
  assert.match(parts[0], /^📦 \*12Dec·01\* — 1800 bales\n_Lagos → Kano office_\n\n🧵 \*9100\*\n • Shade 1 ×600B \(10000, /, 'the first piece is filled, not left with the title alone');
  assert.match(parts[1], /^🧵 \*9100\* \(continued\)\n • Shade 1, continued: \d{5}, /, 'a piece that starts inside a design names the design and the line');
  assert.match(parts[3], /^🧵 \*9102\* \(continued\)\n • Shade 1, continued: /);
  assert.deepEqual(splitForMessages('one\ntwo'), ['one\ntwo']);
  assert.deepEqual(splitForMessages(''), []);
  // A line with no comma at all is cut where it must be.
  assert.deepEqual(splitForMessages('x'.repeat(9000)).map((p) => p.length <= 3900), [true, true, true]);

  assert.equal(balesWithin(['801', '802', '803']), '801, 802, 803');
  assert.equal(balesWithin(['801', '802', '803'], 3), '801, 802, 803');
  assert.equal(balesWithin(['801', '802', '803'], 2), '801, 802 … (+1)');
  assert.equal(balesWithin(['801', '802', '803'], 0), '3 bale(s)');
  assert.equal(balesWithin([], 0), '');
  assert.equal(balesWithin(null), '');
});

test('the words in front of a card are counted with the card: a reminder, a confirmation and a cancellation each stay one message', async () => {
  const { receiverCard, receiptReviewCard } = transferFlow._internals;
  const load = (per) => {
    const lists = Array.from({ length: 40 }, (_x, i) => Array.from({ length: per }, (_y, k) => String(10001 + i * per + k)));
    return {
      lists,
      aj: {
        action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'in_transit', dispatcher: 'abdul', receiver: 'musa',
        lines: lists.map((l, i) => ({ design: `9${100 + i}`, shade: String((i % 7) + 1), qty: l.length })),
        dispatched: lists.map((l, i) => ({ design: `9${100 + i}`, shade: String((i % 7) + 1), requested: l.length, sent: l.length, bales: l })),
        bales: lists.flat(), dispatchedOn: '2026-12-10',
      },
    };
  };
  const len = (t) => telegramMarkdown.parse(t).text.length;
  const whole = (t) => !/ … \+\d+\)/.test(t);
  const head = `⏰ *Reminder — this transfer is still waiting*\n${'It has waited on the receiving store for several days. '.repeat(5)}\n`;
  // Find the load whose card alone is printed whole and is one message, while
  // the same card with the words in front of it would be too long.
  let hit = null;
  for (let per = 1; per <= 12 && !hit; per += 1) {
    const { aj, lists } = load(per);
    const alone = receiverCard('TR-20261212-001', aj).text;
    if (whole(alone) && len(alone) <= 4096 && len(`${head}${alone}`) > 4096) hit = { aj, lists, alone };
  }
  assert.ok(hit, 'such a load exists among 40 lines of 1 to 12 bales');
  const withHead = receiverCard('TR-20261212-001', hit.aj, '', { prefix: () => head }).text;
  assert.ok(withHead.startsWith(head));
  assert.ok(len(withHead) <= 4096, 'the words in front and the card are one message');
  assert.equal(whole(withHead), false, 'so the card under them gives up some numbers');
  assert.equal((telegramMarkdown.parse(withHead).text.match(/^ • /gm) || []).length, 40, 'and no line');
  // A small transfer keeps every number, with or without words in front.
  const { aj: small, lists: smallLists } = load(2);
  small.lines = small.lines.slice(0, 2); small.dispatched = small.dispatched.slice(0, 2); small.bales = smallLists.slice(0, 2).flat();
  assert.deepEqual(numbersIn(receiverCard('TR-20261212-001', small, '', { prefix: () => head }).text), smallLists.slice(0, 2).flat());
  // The admins' card of a waiting receipt, with its heading.
  const { aj, lists } = load(12);
  const reported = { ...aj, receiptReports: [{ n: 1, by: 'musa', bales: lists.flat().slice(0, 100), status: 'pending', on: '2026-12-11', at: '2026-12-11T09:00:00.000Z' }], pendingReceipt: 1 };
  const rv = await receiptReviewCard('TR-20261212-001', { requestId: 'TR-20261212-001', user: '4242', status: 'pending', createdAt: '2026-12-10T08:00:00.000Z', actionJSON: reported },
    { musa: 'Musa', abdul: 'Abdul', 4242: 'Amina' }, '777', { prefix: '📥 *Receipt 1 to confirm*\n' });
  assert.ok(rv.text.startsWith('📥 *Receipt 1 to confirm*\n🚚 *'));
  assert.ok(len(rv.text) <= 4096);
});

test('a photo caption lists every bale while the whole caption fits 1,024, its opening words included', () => {
  const { captionBales, captionLead, balesWithin } = transferFlow._internals;
  const lead = captionLead('receive', 'TR-20261201-011');
  assert.equal(lead, '📸 Receipt photo — TR-20261201-011');
  assert.equal(captionLead('dispatch', 'TR-1'), '📸 Dispatch photo — TR-1');
  const nums = (n) => Array.from({ length: n }, (_x, i) => String(10001 + i));
  const note = (list) => captionBales(lead, (cap) => ` — delivery 2: ${balesWithin(list, cap)}`);
  // 136 bales: the caption is just inside the limit and is printed whole.
  const whole = note(nums(136));
  assert.equal(whole, ` — delivery 2: ${nums(136).join(', ')}`);
  assert.ok(`${lead}${whole}`.length > 1024 - 80 && [...`${lead}${whole}`].length <= 1024);
  // 150 bales: the most that fit, and how many more.
  const cut = note(nums(150));
  assert.match(cut, / … \(\+\d+\)$/);
  assert.ok([...`${lead}${cut}`].length <= 1024);
  assert.ok([...`${lead}${cut}`].length > 1024 - 12, 'one more number would not fit');
  assert.equal(note([]), ' — delivery 2: ');
});

test('a card too long even with no bale number is not refused: its first lines go out, and a line that says so', () => {
  const { fitBalesAt, receiverCard } = transferFlow._internals;
  const len = (t) => telegramMarkdown.parse(t).text.length;
  // 40 lines of 45-character design codes and 45-character shade names.
  const aj = {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'in_transit', dispatcher: 'abdul', receiver: 'musa', dispatchedOn: '2026-12-10',
    lines: [], dispatched: [], bales: [],
  };
  for (let i = 0; i < 40; i += 1) {
    const design = `${'D'.repeat(42)}${100 + i}`; const shade = `${'S'.repeat(42)}${100 + i}`;
    aj.lines.push({ design, shade, qty: 2 });
    aj.dispatched.push({ design, shade, requested: 2, sent: 2, bales: [String(20001 + i * 2), String(20002 + i * 2)] });
    aj.bales.push(String(20001 + i * 2), String(20002 + i * 2));
  }
  const card = receiverCard('TR-20261212-001', aj);
  assert.ok(len(card.text) <= 4096, `the card shows ${len(card.text)} characters`);
  assert.ok(card.text.startsWith('📦 *Transfer 12Dec·01 incoming*\n'));
  assert.ok(card.text.endsWith("\n…\n_This card is too long to show in full. 📦 view all on the transfer's card lists every bale._"));
  assert.ok(card.kb.inline_keyboard.flat().some((b) => b.callback_data === 'trf:rcv:TR-20261212-001'), 'the buttons are all there');
  // The rule itself: whole lines only, the note last, and still one message.
  const tall = Array.from({ length: 300 }, (_x, i) => `line ${i} *bold* _slant_`).join('\n');
  const clipped = fitBalesAt(() => tall).text;
  assert.ok(len(clipped) <= 4096 && len(clipped) > 4096 - 40);
  assert.match(clipped, /^line 0 \*bold\* _slant_\nline 1 /);
  assert.match(clipped, /\nline \d+ \*bold\* _slant_\n…\n_This card is too long/);
  // A mark that runs over a line break would be left open by the cut: the lines go out as plain words.
  const spanning = `_${Array.from({ length: 300 }, (_x, i) => `row ${i} of an italic that never closes on its own line`).join('\n')}_`;
  const plainCut = fitBalesAt(() => spanning).text;
  assert.ok(len(plainCut) <= 4096, 'it parses and it fits');
  assert.ok(telegramMarkdown.parse(plainCut).text.startsWith('_row 0 of an italic'), 'the mark that no longer ends is printed as a character');
  // One single line longer than a message: its beginning.
  const one = fitBalesAt(() => 'w'.repeat(6000)).text;
  assert.ok(len(one) <= 4096 && one.startsWith('wwww'));
});


/* ── TRF-26 — loose loads: complete bales and loose thans, up to 40 lines and 30 loose thans a line ── */

/**
 * TRF-26 (review, A3) — a request's details are ONE sheet cell, and Google
 * refuses a cell of more than 50,000 characters. The loose cases run on a
 * sheet that refuses so, with row ids of their real length: they show which
 * loads are recorded, and that a larger one is refused at the dispatch in
 * true words with nothing moved. (The legacy cases above run as before.)
 */
const sheetsClient = S('repositories/sheetsClient');
let cellLimit = false;
const realUpdateRange = sheetsClient.updateRange;
sheetsClient.updateRange = async (sheet, range, values) => {
  if (cellLimit) {
    for (const r of values || []) for (const v of r || []) {
      if (String(v).length > 50000) throw new Error('Your input contains more than the maximum of 50000 characters in a single cell.');
    }
  }
  return realUpdateRange(sheet, range, values);
};
const realId = (num, t) => `BAL-20261219-${num}-${((Number(num) * 31 + t * 7919) % 65536).toString(16).padStart(4, '0')}`;

/**
 * `nLines` designs in Lagos, each with `complete` complete bales of 5 thans and
 * `opened` opened bales with 3 thans left (2 sold) — the loose thans of the line.
 * @returns {{lines, completeNums:string[], openedNums:string[], loose:number}}
 */
function looseStock(nLines, complete, opened) {
  STORE.length = 0;
  const lines = []; const completeNums = []; const openedNums = [];
  let n = 30000; let rowIndex = 1;
  const add = (design, shade, num, sold) => {
    for (let t = 1; t <= 5; t += 1) {
      rowIndex += 1;
      STORE.push({ rowIndex, baleUid: realId(num, t), packageNo: String(num), thanNo: String(t), design, shade, warehouse: 'Lagos', status: t <= sold ? 'sold' : 'available', productType: 'fabric', yards: 30, pricePerYard: 0, arrivalBatch: 'Dec26' });
    }
  };
  for (let i = 0; i < nLines; i += 1) {
    const design = `9${String(100 + i)}`;
    const shade = String((i % 7) + 1);
    for (let k = 0; k < complete; k += 1) { n += 1; add(design, shade, n, 0); completeNums.push(String(n)); }
    for (let k = 0; k < opened; k += 1) { n += 1; add(design, shade, n, 2); openedNums.push(String(n)); }
    // A long colour name on every line: the widest card a line can make.
    lines.push({ design, shade, shadeName: `Deep Ocean Blue Variant ${i}`, qty: complete, thans: opened * 3 });
  }
  return { lines, completeNums, openedNums, loose: nLines * opened * 3 };
}

/** Tap the button whose label matches, as the last screen of `uid` draws it. */
async function tapDrawn(bot, uid, re) {
  const b = kbOf(lastScreen(bot, uid)).find((x) => re.test(x.text));
  assert.ok(b, `no button ${re} on the screen`);
  await tap(bot, uid, b.callback_data);
}

/**
 * One loose transfer, raised on the confirm card, loaded line by line in the
 * warehouse person's picker (every complete bale, then `All N loose thans`),
 * reviewed, parked for an admin, read by both admins in all three views, and
 * approved. Every bot is a recordingBot.
 */
async function looseLifecycle(nLines, complete, opened, { refused: tooLarge = false } = {}) {
  reset();
  cellLimit = true;
  const { lines, completeNums, openedNums, loose } = looseStock(nLines, complete, opened);
  const bots = [];
  const nb = () => { const b = recordingBot(); bots.push(b); return b; };

  // 1. The order (B + t), sent from the confirm card.
  const raise = nb();
  sessionStore.set('4242', {
    type: 'transfer_flow', step: 'confirm', pSteps: true, bt: true, flowMessageId: 5, ttlMs: 30 * 60 * 1000,
    from: 'Lagos', to: 'Kano office', lines,
    dispatcher: { user_id: 'abdul', name: 'Abdul' }, receiver: { user_id: 'musa', name: 'Musa' },
    purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: dates.lagosDayPlus(3),
    idemKey: `loose-${nLines}-${complete}-${opened}`,
  });
  await tap(raise, '4242', 'trf:send');
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock').at(-1);
  assert.ok(row, 'the transfer was raised');
  const id = row.requestId;
  assert.equal(row.actionJSON.unitMode, 'bt');
  assert.equal(row.actionJSON.lines.length, nLines, 'every line is on the order');
  assert.ok(sentTo(raise, 'abdul').length === 1, 'the dispatcher got the card');

  // 2. Abdul loads every line: each complete bale, then all its loose thans (the next line opens by itself).
  const disp = nb();
  await tap(disp, 'abdul', `trf:acc:${id}`);
  for (let i = 0; i < nLines; i += 1) {
    assert.match(shown(lastScreen(disp, 'abdul')), new RegExp(`— line ${i + 1} of ${nLines}\\n`));
    // Review A1 — the callbacks the drawn keyboard really carries (they name the line).
    for (let k = 0; k < complete; k += 1) await tapDrawn(disp, 'abdul', new RegExp(` 📦 ${completeNums[i * complete + k]}$`));
    await tapDrawn(disp, 'abdul', /🧵 All \d+ loose thans?$/);
  }
  const review = lastScreen(disp, 'abdul');
  const total = { bales: nLines * complete, thans: loose };
  const bt = total.bales ? `${total.bales}B \\+ ${total.thans}t` : `${total.thans}t`;
  assert.match(shown(review), new RegExp(`— dispatch ${bt}\\?\\n`), 'the review was drawn');
  assert.equal((shown(review).match(/^ • /gm) || []).length, nLines, 'no line is dropped from the review');
  await tap(disp, 'abdul', 'trf:bl:go');
  await photo(disp, 'abdul', 'LOAD-LOOSE');
  if (tooLarge) {
    // Review A3 — refused at the dispatch, in true words: nothing written, nothing moved.
    const said = shown(lastScreen(disp, 'abdul'));
    const what = total.bales ? `${total.bales}B \\+ ${total.thans}t \\(${total.bales * 5 + total.thans} thans\\)` : `${total.thans} loose thans`;
    assert.match(said, new RegExp(`This load is too large to record in one transfer: ${what}\\. Send at most about \\d+ (loose )?thans in one transfer, and the rest in a second one\\.`));
    assert.doesNotMatch(said, /try again/i);
    const left = await approvalQueueRepository.getByRequestId(id);
    assert.equal(left.actionJSON.stage, 'requested');
    assert.ok(!left.actionJSON.pendingDispatch, 'nothing parked');
    assert.equal(STORE.filter((r) => r.status === 'in_transit').length, 0, 'nothing moved');
    return { refused: bots.flatMap((b) => b.refused), bots, id, tooLarge: true };
  }
  const parked = await approvalQueueRepository.getByRequestId(id);
  assert.equal(parked.actionJSON.stage, 'admin_review', 'the package waits for an admin');
  assert.equal(parked.actionJSON.pendingDispatch.baleUids.length, nLines * complete * 5 + loose);
  assert.equal(STORE.filter((r) => r.status === 'in_transit').length, 0, 'nothing moves before approval');

  // 3. Both admins' cards, in all three views, each drawn in place.
  const tok = (Date.parse(parked.actionJSON.pendingDispatch.submittedAt) || 0).toString(36);
  const made = total.bales ? `${total.bales * 5} in ${total.bales} bale${total.bales === 1 ? '' : 's'} \\+ ${total.thans} loose` : `${total.thans} loose`;
  const head = new RegExp(`\\nLagos → Kano office · ${bt}\\nTotal thans: ${total.bales * 5 + total.thans} \\(${made}\\)\\n`);
  for (const a of ['777', '888']) {
    const card = sentTo(disp, a).find((c) => /awaiting your approval/.test(textOf(c)));
    assert.ok(card, `${a} got the approval card`);
    assert.match(shown(card), head);
    assert.equal((shown(card).match(/^ • /gm) || []).length, nLines, 'no line is dropped');
    let on = card;
    const viewer = nb();
    for (const [chip, next] of [['🔁 Show in thans', 'n'], ['🔁 Show bale numbers', 'b'], ['🔁 Show bales + thans', 't']]) {
      const b = kbOf(on).find((x) => x.text === chip);
      assert.ok(b, `the chip ${chip}`);
      const q = cb(b.callback_data, a);
      q.message.reply_markup = { inline_keyboard: on.args.opts.reply_markup.inline_keyboard };
      await controller.handleCallbackQuery(viewer, q);
      on = viewer.callsTo('editMessageText').at(-1);
      assert.ok(on, `${chip} redrew the card`);
      const text = shown(on);
      assert.ok(text.length <= 4096);
      assert.equal((text.match(/^ • /gm) || []).length, nLines, `${chip}: no line is dropped`);
      assert.ok(kbOf(on).some((x) => x.callback_data === `trf:adok:${id}:${tok}`), 'Approve stays on the card');
      assert.ok(kbOf(on).some((x) => x.callback_data === `trf:vw:${id}:${next}:${tok}`));
      if (chip === '🔁 Show bale numbers') {
        // The bale-numbers view: every number while it fits; else the most that fit, said, and the 📦 chip lists them all.
        const printed = numbersIn(text.split('\n').filter((l) => /^ {4}(Bales|Loose from):/.test(l)).join('\n'));
        if (printed.length < completeNums.length + openedNums.length) {
          assert.match(text, /Not every bale number is printed here: 📦 view all lists them\./, 'a cut list says so');
          assert.ok(kbOf(on).some((x) => x.callback_data === `trf:bn:${id}`), 'and offers the whole list');
        } else {
          assert.deepEqual([...new Set(printed)].sort(), [...completeNums, ...openedNums].sort(), 'every number is printed');
        }
      }
    }
    assert.equal(textOf(on), textOf(card), 'three taps bring the card back to where it started');
  }

  // 4. The whole list for an admin: every complete number and every bale a loose than came from.
  const peek = nb();
  await tap(peek, '888', `trf:bn:${id}`);
  const listed = numbersIn(sentTo(peek, '888').map(shown).join('\n'));
  assert.deepEqual([...new Set(listed)].sort(), [...completeNums, ...openedNums].sort(), 'every number, once');
  // …and for the warehouse person: the complete numbers, no loose than's number (D6).
  await tap(peek, 'abdul', `trf:bn:${id}`);
  const his = sentTo(peek, 'abdul').map(shown).join('\n');
  assert.deepEqual([...new Set(numbersIn(his))].sort(), [...completeNums].sort());
  assert.match(his, new RegExp(`\\n${loose} loose thans \\(counted, no numbers\\)`));

  // 5. The approval.
  const adm = nb();
  await tap(adm, '777', `trf:adok:${id}:${tok}`);
  assert.equal(STORE.filter((r) => r.status === 'in_transit').length, nLines * complete * 5 + loose, 'the load is on the road');
  const answer = adm.callsTo('editMessageText').at(-1);
  assert.match(shown(answer), /approved by you, dispatched\n/);
  assert.equal((shown(answer).match(/^ • /gm) || []).length, nLines, 'no line is dropped from the answer');
  assert.ok(sentTo(adm, 'musa').some((c) => /incoming/.test(textOf(c))), 'the receiver got the card');
  return { refused: bots.flatMap((b) => b.refused), bots, id };
}

// Review A3 — what one request cell records, with ids of their real length:
// 40 lines of 6 loose thans, 12 lines of 2 complete bales and 18 loose thans,
// two lines of 165 loose thans. TRF-26 (last check, R1 b) — the check now
// measures only what the dispatch writes (the parked package), so one line of
// 420 loose thans is recorded too (one receipt unit: no part delivery, so it
// is not in the receipt runs below); refused at the dispatch: 40 lines of 9
// loose thans with these long colour names (360), one line of 450 loose
// thans, and the loads of 1,200 to 1,620 thans this file once claimed.
const LOOSE_RECORDED = [[40, 0, 2], [12, 2, 6], [3, 1, 2], [2, 0, 55]];
const LOOSE_RECORDED_ONE_UNIT = [[1, 0, 140]];
const LOOSE_TOO_LARGE = [[40, 0, 3], [1, 0, 150], [40, 2, 10], [40, 0, 10], [12, 21, 10]];
for (const [nLines, complete, opened] of LOOSE_TOO_LARGE) {
  test(`TRF-26 (review A3) — a loose load of ${nLines} lines, ${complete} complete bale(s) and ${opened * 3} loose thans a line is too large for one request: refused at the dispatch in true words, nothing written or moved`, async () => {
    const { refused, tooLarge } = await looseLifecycle(nLines, complete, opened, { refused: true });
    assert.equal(tooLarge, true);
    assert.deepEqual(refused, [], 'nothing was refused by Telegram');
  });
}
for (const [nLines, complete, opened] of [...LOOSE_RECORDED, ...LOOSE_RECORDED_ONE_UNIT]) {
  test(`TRF-26 — a loose load of ${nLines} lines, ${complete} complete bale(s) and ${opened * 3} loose thans a line: order, picker, review, package, the admin card in three views and the approval — nothing refused`, async () => {
    const { refused, bots } = await looseLifecycle(nLines, complete, opened);
    assert.deepEqual(refused, [], 'nothing was refused by Telegram');
    for (const b of bots) {
      for (const c of b.calls) {
        const flat = ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
        assert.ok(flat.flat().length <= 100, 'at most 100 buttons');
        for (const x of flat.flat()) assert.ok(Buffer.byteLength(String(x.callback_data || '')) <= 64);
      }
    }
  });
}

/* ── TRF-26 (step 4) — the receipt side of the loose loads ─────────────── */

/**
 * A loose load on the road (looseLifecycle), then received: the receiver's
 * card, the part-delivery picker page by page (one tick on every page), the
 * admins' receipt card in its three views, the lists, the confirmation, the
 * rest. Every bot keeps every refusal; nothing may be refused or cut in
 * silence, and no receipt token may reach anyone.
 */
async function looseReceipt(nLines, complete, opened) {
  const { bots, id } = await looseLifecycle(nLines, complete, opened);
  const nb = () => { const b = recordingBot(); bots.push(b); return b; };
  const loose = nLines * opened * 3;
  const units = nLines * complete + (opened ? nLines : 0);
  const total = { bales: nLines * complete, thans: loose };
  const btQ = (c) => (c.bales ? `${c.bales}B${c.thans ? ` + ${c.thans}t` : ''}` : `${c.thans}t`);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 1. The receiver's card: every line, in B + t, no loose than's number.
  const incoming = bots.flatMap((b) => sentTo(b, 'musa')).filter((c) => /incoming/.test(textOf(c))).at(-1);
  assert.ok(incoming, 'the receiver got the card');
  const card = shown(incoming);
  assert.match(card, new RegExp(`Lagos → Kano office · ${esc(btQ(total))}\\n`));
  const cardLines = (card.match(/^ • /gm) || []).length;
  assert.ok(cardLines === nLines || /📦 view all|not every/i.test(card), `every line, or the card says it is cut (${cardLines} of ${nLines})`);
  assert.ok(kbOf(incoming).some((x) => x.callback_data === `trf:rcvp:${id}`), 'the part-delivery door');

  // 2. The part-delivery picker: page by page, nothing ticked before a tap, every unit once.
  const rcv = nb();
  await tap(rcv, 'musa', `trf:rcvp:${id}`);
  const pid = () => sessionStore.get('musa').flowMessageId;
  const seen = [];
  let ticked = 0;
  for (let page = 0; page < 20; page += 1) {
    const screen = lastScreen(rcv, 'musa');
    assert.ok([...shown(screen)].length <= 4096);
    const chips = kbOf(screen).filter((x) => /^trf:rp:t:/.test(x.callback_data));
    assert.ok(chips.length <= 24, 'a page holds at most 24 chips');
    assert.ok(chips.every((x) => x.text.startsWith('⬜')), `nothing ticked before a tap (page ${page + 1})`);
    seen.push(...chips.map((x) => x.text.slice(2)));
    await tap(rcv, 'musa', chips[0].callback_data, pid());
    ticked += 1;
    const next = kbOf(lastScreen(rcv, 'musa')).find((x) => x.text === 'Next ▶');
    if (!next) break;
    await tap(rcv, 'musa', next.callback_data, pid());
  }
  assert.equal(seen.length, units, 'every unit has a chip, once');
  assert.equal(new Set(seen).size, units, 'no two chips read the same');
  assert.ok(!seen.some((t) => /\b3\d{4} ·|loose.*\b3\d{4}\b/.test(t) && /🧵/.test(t)), 'a loose chip names no bale number');
  const go = kbOf(lastScreen(rcv, 'musa')).find((x) => x.callback_data === 'trf:rp:go');
  assert.ok(go, 'the confirm');
  await tap(rcv, 'musa', 'trf:rp:go', pid());
  await photo(rcv, 'musa', 'RCV-1');
  const r1 = await approvalQueueRepository.getByRequestId(id);
  assert.equal(r1.actionJSON.pendingReceipt, 1, 'reported, waiting for an admin');
  assert.equal(r1.actionJSON.receiptReports[0].bales.length, ticked);

  // 3. The admins' receipt card in its three views, each drawn in place.
  const rv = bots.flatMap((b) => sentTo(b, '777')).filter((c) => /Receipt 1 to confirm/.test(textOf(c))).at(-1);
  assert.ok(rv, 'the admins got the receipt card');
  assert.match(shown(rv), new RegExp(`🟡 0/${total.bales}B \\+ 0/${total.thans}t received|🟡 0/${total.thans}t received`));
  let on = rv;
  const viewer = nb();
  for (const chip of ['🔁 Show in thans', '🔁 Show bale numbers', '🔁 Show bales + thans']) {
    const b = kbOf(on).find((x) => x.text === chip);
    assert.ok(b, `the chip ${chip}`);
    const q = cb(b.callback_data, '777');
    q.message.reply_markup = { inline_keyboard: on.args.opts.reply_markup.inline_keyboard };
    q.message.text = shown(on); // Telegram hands back the text as shown
    await controller.handleCallbackQuery(viewer, q);
    on = viewer.callsTo('editMessageText').at(-1);
    assert.ok(on, `${chip} redrew the card`);
    assert.ok([...shown(on)].length <= 4096);
    const n = (shown(on).match(/^ • /gm) || []).length;
    assert.ok(n === nLines || /📦 view all|not every/i.test(shown(on)), `${chip}: every line or a said cut (${n})`);
    assert.ok(kbOf(on).some((x) => x.callback_data === `trf:rcyes:${id}:1` || x.callback_data === `trf:rcok:${id}:1`), 'the confirm stays on the card');
  }
  assert.equal(textOf(on), textOf(rv), 'three taps bring the card back');

  // 4. An admin confirms: part delivery; the lists count it in B + t.
  const adm = nb();
  await tap(adm, '888', `trf:rcyes:${id}:1`);
  const r2 = await approvalQueueRepository.getByRequestId(id);
  assert.equal(r2.status, 'pending');
  assert.equal(r2.actionJSON.receivedBales.length, ticked);
  const lst = nb();
  await tap(lst, '777', 'trf:list');
  const list = lastScreen(lst, '777');
  const fraction = /\d+\/\d+B \+ \d+\/\d+t|\d+\/\d+t/;
  assert.ok(kbOf(list).some((x) => fraction.test(x.text)), '📋 Transfers row in B + t');
  assert.match(shown(list), /📦 .*received/);
  await tap(lst, '888', 'act:approvals_inbox');
  await tap(lst, '888', 'abx:cat:transfers');
  const inbox = lastScreen(lst, '888');
  assert.ok(kbOf(inbox).some((x) => fraction.test(x.text)), 'the inbox row in B + t');
  assert.match(shown(inbox), /B complete bales · t loose thans/);
  await tap(lst, '4242', 'myr:l:m:w:0');
  assert.match(shown(lastScreen(lst, '4242')), /Transfer · LAG▸KAN · \d+\/\d+/);
  const q = await transferFlow.myQueueSection('musa');
  assert.ok(q.rows.flat().some((x) => /^📦 Receive · .* · (\d+\/\d+B \+ )?\d+\/\d+t$/.test(x.text)), 'My Tasks in B + t');
  assert.ok(q.lines.some((l) => /received — confirm the rest as it arrives/.test(l)));
  for (const uid of ['777', '888', '4242']) sessionStore.clear(uid);

  // 5. The rest arrives: reported and confirmed: closed, every row live at the destination.
  const rest = nb();
  await tap(rest, 'musa', `trf:rcv:${id}`);
  await photo(rest, 'musa', 'RCV-2');
  await tap(rest, '777', `trf:rcyes:${id}:2`);
  const r3 = await approvalQueueRepository.getByRequestId(id);
  assert.equal(r3.status, 'approved');
  assert.equal(STORE.filter((x) => x.status === 'in_transit').length, 0, 'nothing left on the road');
  assert.equal(STORE.filter((x) => x.status === 'available' && x.warehouse === 'Kano office').length, nLines * complete * 5 + loose);
  return { refused: bots.flatMap((b) => b.refused), bots };
}

for (const [nLines, complete, opened] of LOOSE_RECORDED) {
  test(`TRF-26 (step 4) — the receipt of a loose load of ${nLines} lines, ${complete} complete bale(s) and ${opened * 3} loose thans a line: the receiver's card, the picker page by page, the admins' card in three views, the lists — nothing refused, nothing cut in silence`, async () => {
    const { refused, bots } = await looseReceipt(nLines, complete, opened);
    assert.deepEqual(refused, [], 'nothing was refused by Telegram');
    for (const b of bots) {
      for (const c of b.calls) {
        const a = c.args || {};
        for (const t of [a.text, a.opts && a.opts.caption, a.opts && a.opts.text]) {
          if (typeof t === 'string') assert.doesNotMatch(t, /t#\d/, 'no receipt token reaches anyone');
        }
        const flat = ((a.opts && a.opts.reply_markup) || {}).inline_keyboard || [];
        assert.ok(flat.flat().length <= 100, 'at most 100 buttons');
        for (const x of flat.flat()) {
          assert.ok(Buffer.byteLength(String(x.callback_data || '')) <= 64);
          assert.doesNotMatch(String(x.text), /t#\d/);
        }
      }
    }
  });
}
