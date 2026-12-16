'use strict';

/**
 * TRANSFER GUIDES — the cards the two printed staff guides show, captured
 * from the bot's REAL code.
 *
 * Run (from telegram-ops-bot/):
 *   node scripts/trf-guide-capture/capture.js request > request.json
 *   node scripts/trf-guide-capture/capture.js receipt > receipt.json
 *
 *   request  docs/TRF_TRANSFER_REQUEST_GUIDE.pdf ("Sending bales to another
 *            store"). Amina (Kano office) asks for 3 bales of 9006 · Shade 3
 *            from Lagos, bale numbers 869, 843 and 874, for the customer
 *            Sample Buyer Ltd, needed in 3 days. Abdul sends (Lagos), Musa
 *            receives (Kano office). Way A (the typed line), way B (tap
 *            through), store stock, rule 19, the customer not listed (Name
 *            later, New customer), after Send (View details, the date, name
 *            the customer), the same goods twice, the 📋 list, the late
 *            notice.
 *   receipt  docs/TRF-21_PARTIAL_RECEIPT_GUIDE.pdf. The guide's own example,
 *            raised now for a customer with a needed-by date: Krishna (admin)
 *            asks for 3 bales of 9006 · Shade 3 from Lagos to Kano office
 *            (5801, 5802, 5803) for Sample Buyer Ltd; Musa dispatches,
 *            Abdul receives; one bale arrives, then the other two; a second
 *            load is rejected after one bale arrived.
 *
 * Prints ONE JSON document on stdout. Every log line goes to stderr.
 *
 * What is real: the controller (handleMessage / handleCallbackQuery /
 * handleFileMessage), transferFlow and its steps, transferService,
 * transferPurpose, transferAudience, transferReminder, the approval gate,
 * the ➕ Add Contact door, approvalQueueRepository and customersRepository
 * over the fake sheets.
 * What is faked, exactly as the project's own characterization tests fake
 * it: the Sheets client (test/helpers/fakeSheets), the Telegram bot
 * (test/helpers/fakeBot), the intent parser (never reached), the Inventory
 * reads and the bale status flips (an in-memory stock list), the Users list,
 * Transactions / AuditLog appends, file downloads and the Drive archive, the
 * clock (Monday 14-Dec-2026, 09:40 Lagos) and random ids. Nothing in the
 * repository is written. Every person, customer and bale is made up.
 */

/* ── 0. stdout is for the JSON only ─────────────────────────────────────── */
const util = require('util');
const toErr = (...a) => { process.stderr.write(`${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 3 }))).join(' ')}\n`); };
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr; console.debug = toErr;

const GUIDE = process.argv[2];
if (!['request', 'receipt'].includes(GUIDE)) {
  process.stderr.write('usage: node scripts/trf-guide-capture/capture.js request|receipt\n');
  process.exit(2);
}

/* ── 1. fixed clock: Monday 14-Dec-2026, 09:40 Lagos (UTC+1, no DST) ────── */
const RealDate = Date;
let NOW = RealDate.UTC(2026, 11, 14, 8, 40, 0);
class FixedDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(NOW); else super(...args); }
  static now() { return NOW; }
}
global.Date = FixedDate;
const tick = (minutes = 1) => { NOW += minutes * 60 * 1000; };

/* ── 2. deterministic ids ───────────────────────────────────────────────── */
const crypto = require('crypto');
let uuidN = 0;
crypto.randomUUID = () => { uuidN += 1; return `00000000-0000-4000-8000-${String(uuidN).padStart(12, '0')}`; };

/* ── 3. the cast, as environment (BEFORE the harness is required) ───────── */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'abdul,musa,amina,chidi,bola';
const KRISHNA = '777';
const OFFICE = '888';

const path = require('path');
const BOT_ROOT = process.env.BOT_ROOT || path.join(__dirname, '..', '..');
const H = (p) => require(path.join(BOT_ROOT, 'test', 'helpers', p));
const { createFakeBot } = H('fakeBot');
const { createFakeSheets } = H('fakeSheets');
const telegramMarkdown = H('telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = H('controllerHarness');

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const CUSTOMER_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const CONTACT_HEADER = ['contact_id', 'name', 'phone', 'type', 'address', 'notes', 'created_at', 'whatsapp', 'customer_id', 'status', 'updated_by', 'updated_at'];
const custRow = (id, name, store, bought = true) => [id, name, '0800 000 0000', '', 'Retail', '0', '0', 'COD', '', 'Active', '', '', '', store, bought ? '2026-01-05' : ''];
const sheets = createFakeSheets({
  ApprovalQueue: [QUEUE_HEADER],
  Settings: [['key', 'value']],
  Contacts: [CONTACT_HEADER],
  Customers: [CUSTOMER_HEADER,
    custRow('CUST-20260301-007', 'Arewa Stores', 'Kano office'),
    custRow('CUST-20260301-013', 'Dala Fabrics', 'Kano office'),
    custRow('CUST-20260301-015', 'Garki Textiles', 'Kano office'),
    custRow('CUST-20260301-042', 'Sample Buyer Ltd', 'Kano office'),
    custRow('CUST-20260301-070', 'Northern Styles', 'Kano office', false),
    custRow('CUST-20260301-090', 'Marina Cloth House', 'Lagos'),
  ],
});
installFakeSheets(sheets);
let intentCalls = 0;
installFakeIntent(() => { intentCalls += 1; return { action: 'unknown', confidence: 0 }; });
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
// The live default (TXT-1): typed sentences never reach the AI.
S('utils/typedRouter').forceMode('0');
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const transactionsRepository = S('repositories/transactionsRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const telegramFiles = S('utils/telegramFiles');
const driveBackup = S('services/vision/driveBackup');
const transferNotice = S('services/transferNotice');
const transferReminder = S('services/transferReminder');
const dates = S('utils/dates');
const fmtDate = S('utils/formatDate');
const { shortTransferRef } = S('services/approvalCards');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
const txns = [];
transactionsRepository.append = async (t) => { txns.push(t); };
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: 'https://drive.example/file' }, readableName: 'file.jpg' });
// The live defaults of every Settings key (the receipt gate on, the TRF-25 steps on).
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });

/* ── 4. people and stock (made up) ──────────────────────────────────────── */
const PEOPLE = GUIDE === 'request'
  ? [
    { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
    { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
    { user_id: 'amina', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
    { user_id: 'bola', name: 'Bola', role: 'employee', status: 'active', warehouses: ['Kano office'] },
    { user_id: 'chidi', name: 'Chidi', role: 'employee', status: 'active', warehouses: ['IDUMOTA'] },
    { user_id: KRISHNA, name: 'Krishna', role: 'admin', status: 'active' },
    { user_id: OFFICE, name: 'Office', role: 'admin', status: 'active' },
  ]
  : [
    { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Lagos'] },
    { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Kano office'] },
    { user_id: 'chidi', name: 'Chidi', role: 'employee', status: 'active', warehouses: ['IDUMOTA'] },
    { user_id: KRISHNA, name: 'Krishna', role: 'admin', status: 'active' },
    { user_id: OFFICE, name: 'Office', role: 'admin', status: 'active' },
  ];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;

let seq = 1;
const STORE = [];
const bale = (pkg, design, shade, wh) => {
  seq += 1;
  return { rowIndex: seq, baleUid: `U-${pkg}`, packageNo: String(pkg), design, shade, warehouse: wh, status: 'available', productType: 'fabric', yards: 150, pricePerYard: 0 };
};
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));
inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
  const set = new Set((pkgs || []).map(String));
  const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const rows = STORE.filter((r) => r.status === from && (uidSet ? uidSet.has(r.baleUid)
    : (set.has(r.packageNo) && (!opts.warehouse || low(r.warehouse) === low(opts.warehouse)))));
  rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
  return rows.map((r) => ({ ...r }));
};
const statusOf = (pkg) => STORE.filter((r) => r.packageNo === String(pkg)).map((r) => `${r.status} · ${r.warehouse}`)[0] || '';

if (GUIDE === 'request') {
  // Lagos: 9006 shade 3 ×12 (869, 843 and 874 among them), 9006 shade 5 ×5, 44200 shade 2 ×6.
  for (const n of [869, 843, 874, 851, 857, 862, 880, 884, 891, 895, 898, 899]) STORE.push(bale(n, '9006', '3', 'Lagos'));
  for (const n of [901, 902, 903, 904, 905]) STORE.push(bale(n, '9006', '5', 'Lagos'));
  for (const n of [951, 952, 953, 954, 955, 956]) STORE.push(bale(n, '44200', '2', 'Lagos'));
  for (const n of [700, 701]) STORE.push(bale(n, '9006', '3', 'Kano office'));
  for (const n of [610, 611, 612]) STORE.push(bale(n, '44200', '2', 'IDUMOTA'));
} else {
  for (const n of [5801, 5802, 5803, 5804, 5805, 5806]) STORE.push(bale(n, '9006', '3', 'Lagos'));
  for (const n of [700]) STORE.push(bale(n, '9006', '3', 'Kano office'));
}

/* ── 5. reading what the bot sent ───────────────────────────────────────── */
// One bot for the whole run; every message it sends gets an id, kept on the call.
const bot = telegramMarkdown.strict(createFakeBot());
transferNotice.bind(bot);
for (const m of ['sendMessage', 'sendPhoto', 'sendDocument']) {
  const orig = bot[m].bind(bot);
  bot[m] = async (...args) => { const r = await orig(...args); bot.calls[bot.calls.length - 1].sentId = r && r.message_id; return r; };
}
const chatOf = (c) => String(c.args.chatId != null ? c.args.chatId : ((c.args.opts || {}).chat_id));
const kbOf = (opts) => (((opts || {}).reply_markup || {}).inline_keyboard || [])
  .map((row) => row.map((b) => ({ text: b.text, data: b.callback_data || b.url || '' })));
const SCREEN = ['sendMessage', 'editMessageText', 'sendPhoto', 'sendDocument', 'editMessageCaption', 'editMessageReplyMarkup'];
/** Every screen drawn in one chat from call index `from` on, oldest first. */
function said(uid, from = 0) {
  return bot.calls.slice(from).filter((c) => SCREEN.includes(c.method) && chatOf(c) === String(uid))
    .map((c) => ({
      method: c.method,
      text: String(c.args.text != null ? c.args.text : (c.args.caption != null ? c.args.caption : ((c.args.opts || {}).caption || ''))),
      buttons: kbOf(c.method === 'editMessageReplyMarkup' ? { reply_markup: c.args.replyMarkup } : c.args.opts),
      mode: (c.args.opts || {}).parse_mode || '',
      id: c.sentId || ((c.args.opts || {}).message_id),
    }));
}
/** The last screen in a chat that carries text (a message or an edit). */
function last(uid) {
  const all = said(uid).filter((m) => ['sendMessage', 'editMessageText'].includes(m.method));
  return all[all.length - 1] || { text: '', buttons: [], mode: '', id: 5 };
}
const mark = () => bot.calls.length;
const toastsFrom = (from) => bot.calls.slice(from).filter((c) => c.method === 'answerCallbackQuery')
  .map((c) => (c.args.opts && c.args.opts.text) || '').filter(Boolean);
const strip = (m) => ({ text: m.text, buttons: m.buttons.map((r) => r.map((b) => b.text)), mode: m.mode });
const CARDS = {};
function keep(name, m) {
  if (!m || !m.text) die(`${name}: nothing to keep`);
  const chk = m.mode === 'Markdown' ? telegramMarkdown.check(m.text) : { ok: true };
  if (!chk.ok) die(`${name}: Telegram would refuse this card (${chk.why})`);
  CARDS[name] = strip(m);
  return m;
}
function die(what) { process.stderr.write(`capture: ${what}\n`); process.exit(2); }

const tapData = async (uid, data, msgId) => {
  tick();
  await controller.handleCallbackQuery(bot, { id: `cq${bot.calls.length}`, data, from: { id: uid, first_name: uid }, message: { chat: { id: uid }, message_id: msgId || last(uid).id || 5 } });
};
/** Tap the button whose label matches `re` on the last screen in `uid`'s chat. */
async function tap(uid, re, { on } = {}) {
  const screen = on || last(uid);
  const b = screen.buttons.flat().find((x) => (re instanceof RegExp ? re.test(x.text) : x.text === re));
  if (!b) die(`no button ${re} for ${uid} on:\n${screen.text}\n${JSON.stringify(screen.buttons.map((r) => r.map((x) => x.text)))}`);
  await tapData(uid, b.data, screen.id);
  return b;
}
async function say(uid, text) {
  tick();
  await controller.handleMessage(bot, { message_id: bot.calls.length, text, from: { id: uid, first_name: uid }, chat: { id: uid, type: 'private' } });
}
async function photo(uid, fileId) {
  tick();
  await controller.handleFileMessage(bot, { message_id: bot.calls.length, chat: { id: uid, type: 'private' }, from: { id: uid, first_name: uid }, photo: [{ file_id: fileId }] });
}
/** The newest message `uid` was sent from call index `from` on whose text matches `re`. */
function sentMatching(uid, re, from = 0) {
  const all = said(uid, from).filter((m) => re.test(m.text));
  return all[all.length - 1] || null;
}
const transfers = async () => (await approvalQueueRepository.getAllWithRowIndex()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock');
const newestTransfer = async () => (await transfers()).pop();

const DUE = dates.lagosDayPlus(3);
const DUE_WEEK = dates.lagosDayPlus(7);
const out = {
  guide: GUIDE,
  today: fmtDate(dates.todayInLagos()),
  weekday: new Date(NOW).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'Africa/Lagos' }),
  due: fmtDate(DUE),
  dueWeek: fmtDate(DUE_WEEK),
};

/* ══════════════════════════════════════════════════════════════════════════
 * GUIDE 1 — sending bales to another store
 * ══════════════════════════════════════════════════════════════════════════ */
/** Tile → Lagos → design → shade → qty for `uid`: the goods screen. */
async function toGoods(uid, qty = '3', shade = /^3 \(/) {
  sessionStore.clear(uid);
  await tapData(uid, 'act:transfer_stock');
  await tap(uid, /Lagos/);
  await tap(uid, /^9006/);
  await tap(uid, shade);
  await tap(uid, qty);
}
/** Goods → Kano office → the people → "Who is it for?". */
async function toWhoFor(uid, qty = '3') {
  await toGoods(uid, qty);
  await tap(uid, /Kano office/);
  if (/Who dispatches/.test(last(uid).text)) await tap(uid, /Abdul/);
  if (/Who receives/.test(last(uid).text)) await tap(uid, /Musa/);
  if (!/Who is it for\?/.test(last(uid).text)) die(`${uid} is not at "Who is it for?":\n${last(uid).text}`);
}
const quickDay = async (uid, re) => tap(uid, re);

async function guideRequest() {
  /* — way A: the typed line — */
  let m0;
  await say('amina', 'Transfer 869, 843, 874 to Kano office');
  out.typedLine = 'Transfer 869, 843, 874 to Kano office';
  keep('typedReview', last('amina'));
  await tap('amina', /Continue/);
  if (/Who dispatches/.test(last('amina').text)) die('Lagos has one person: the dispatcher should be filled in');
  keep('receiverPick', last('amina'));
  await tap('amina', /Musa/);
  keep('whoFor', last('amina'));
  await tap('amina', /Sample Buyer Ltd/);
  keep('date', last('amina'));
  await quickDay('amina', /3 days/i);
  keep('confirmA', last('amina'));
  m0 = mark();
  await tap('amina', /✅ Send/);
  const t1 = await newestTransfer();
  if (!t1 || t1.actionJSON.customerId !== 'CUST-20260301-042' || t1.actionJSON.expectedOn !== DUE) die('the typed transfer was not raised for the customer and day');
  out.t1 = { ref: shortTransferRef(t1.requestId), lines: t1.actionJSON.lines, expectedOn: t1.actionJSON.expectedOn };
  keep('receiptA', last('amina'));
  keep('dispatcherCard', need(sentMatching('abdul', /please dispatch/, m0), "Abdul's dispatch card"));
  keep('adminNotice', need(sentMatching(KRISHNA, /requested/, m0), "the admins' notice"));
  keep('headsUp', need(sentMatching('musa', /is coming to/, m0), "Musa's heads-up"));
  out.typedChipsCardSentence = 'Please send three bales to Kano';
  await say('amina', 'Please send three bales to Kano');
  keep('sendHint', last('amina'));
  out.typedNoNumber = 'Transfer to Kano office';
  await say('amina', 'Transfer to Kano office');
  keep('transferHint', last('amina'));
  out.typedSentence = 'Bales for Kano please';
  await say('amina', 'Bales for Kano please');
  keep('chipsCard', last('amina'));

  /* — after Send: View details, the 📋 list — */
  await tap('amina', /View details/, { on: said('amina').filter((x) => x.text === CARDS.receiptA.text).pop() });
  keep('ownView', last('amina'));
  sessionStore.clear('amina');
  await tapData('amina', 'act:transfers_view');
  keep('list', last('amina'));
  out.listHasName = /Sample Buyer/.test(last('amina').text);

  /* — the same goods for another customer (Bola) and for the same customer (an admin's view is not shown) — */
  await say('bola', 'Transfer 869, 843, 874 to Kano office');
  out.bolaReview = strip(last('bola'));
  await tap('bola', /Continue/);
  if (/Who receives/.test(last('bola').text)) await tap('bola', /Musa/);
  await tap('bola', /Arewa Stores/);
  await quickDay('bola', /1 week/i);
  await tap('bola', /✅ Send/);
  keep('alreadyOpen', last('bola'));
  sessionStore.clear('bola');

  /* — way B: tap through (several lines), store stock, back, customer — */
  sessionStore.clear('amina');
  await tapData('amina', 'act:transfer_stock');
  keep('w1Stores', last('amina'));
  await tap('amina', /Lagos/);
  keep('w2Designs', last('amina'));
  await tap('amina', /^9006/);
  keep('w2Shades', last('amina'));
  await tap('amina', /^3 \(/);
  keep('w3Qty', last('amina'));
  await tap('amina', '3');
  keep('w4Goods1', last('amina'));
  await tap('amina', /Add more goods/);
  keep('w5MoreShades', last('amina'));
  await tap('amina', /^5 \(/);
  keep('w5Qty', last('amina'));
  await tap('amina', '2');
  keep('w6Goods2', last('amina'));
  await tap('amina', /Remove a line/);
  keep('w6Remove', last('amina'));
  await tap('amina', /Back/);
  if (!/To which warehouse\?/.test(last('amina').text)) await tap('amina', /Back to goods|⬅ Back/);
  await tap('amina', /Kano office/);
  if (/Who receives/.test(last('amina').text)) await tap('amina', /Musa/);
  await tap('amina', /Store stock/);
  keep('confirmStock', last('amina'));
  await tap('amina', /^⬅ Back$/);
  if (!/Who is it for\?/.test(last('amina').text)) die(`Back from the store-stock confirm card did not return to "Who is it for?":\n${last('amina').text}`);
  await tap('amina', /Sample Buyer Ltd/);
  await quickDay('amina', /3 days/i);
  keep('confirmB', last('amina'));
  await tap('amina', /Cancel/);
  keep('cancelled', last('amina'));
  sessionStore.clear('amina');

  /* — other spellings of the typed line (nothing is sent) — */
  out.typedMove = 'Move 869 843 874 to Kano';
  await say('chidi', out.typedMove);
  keep('typedMove', last('chidi'));
  sessionStore.clear('chidi');
  out.typedNoStore = 'Transfer 869, 843, 874';
  await say('chidi', out.typedNoStore);
  keep('typedNoStore', last('chidi'));
  sessionStore.clear('chidi');

  /* — rule 19: Chidi (IDUMOTA) asks for Lagos → Kano office — */
  await toWhoFor('chidi', '1');
  keep('whoForOutside', last('chidi'));
  sessionStore.clear('chidi');

  /* — the customer is not listed: ❔ Not listed → the two ways — */
  await toWhoFor('amina', '1');
  await tap('amina', /Not listed/);
  keep('notListed', last('amina'));
  await tap('amina', /New customer/);
  keep('doorName', last('amina'));
  out.newCustomer = 'Tudun Traders';
  await say('amina', 'Tudun Traders');
  keep('doorPhone', last('amina'));
  await say('amina', '0803 555 7777');
  keep('doorCard', last('amina'));
  await tap('amina', /Skip/);
  keep('doorConfirm', last('amina'));
  m0 = mark();
  await tap('amina', /Submit/);
  out.doorAfterSubmit = said('amina', m0).map(strip);
  keep('afterDoorDate', last('amina'));
  await quickDay('amina', /3 days/i);
  keep('confirmNew', last('amina'));
  m0 = mark();
  await tap('amina', /✅ Send/);
  keep('receiptNew', last('amina'));
  out.newCustomerAdmin = said(KRISHNA, m0).map(strip);
  sessionStore.clear('amina');

  /* — 📨 Name later, then 👤 Name the customer after Send — */
  await toWhoFor('amina', '2');
  await tap('amina', /Not listed/);
  await tap('amina', /Name later/);
  await quickDay('amina', /3 days/i);
  keep('confirmLater', last('amina'));
  await tap('amina', /✅ Send/);
  keep('receiptLater', last('amina'));
  const tLater = await newestTransfer();
  out.tLater = { ref: shortTransferRef(tLater.requestId) };
  await tap('amina', /Name the customer/);
  keep('nameList', last('amina'));
  await tap('amina', /Garki Textiles/);
  keep('nameAsk', last('amina'));
  m0 = mark();
  await tap('amina', /Yes, name/);
  keep('namedView', last('amina'));
  keep('namedLine', need(sentMatching('abdul', /named by/, m0), "the 'named' line to Abdul"));

  /* — 📅 Change needed-by date (on the typed transfer, from its own view) — */
  sessionStore.clear('amina');
  await tapData('amina', `trf:info:${t1.requestId}`);
  await tap('amina', /Change needed-by date/);
  keep('changeDate', last('amina'));
  m0 = mark();
  await tap('amina', /1 week/i);
  keep('changedView', last('amina'));
  keep('changedLine', need(sentMatching('abdul', /Needed by|needed by|📅/, m0), "the 'date moved' line to Abdul"));
  out.t1After = (await approvalQueueRepository.getByRequestId(t1.requestId)).actionJSON.expectedOn;

  /* — the late notice: the first hourly check after the day (Name later transfer, due +3) — */
  NOW = RealDate.parse(`${DUE}T00:10:00+01:00`) + 86400000;
  if (Number.isNaN(NOW)) die('could not move the clock');
  m0 = mark();
  await transferReminder.sweepLate(bot);
  out.lateTo = [...new Set(bot.calls.slice(m0).filter((c) => c.method === 'sendMessage').map(chatOf))];
  keep('lateNotice', need(sentMatching('amina', /late/i, m0), 'the late notice to Amina'));
  out.lateDay = fmtDate(dates.todayInLagos());

  /* — Abdul opens the typed transfer: Amina's numbers are shown to him as ordered — */
  const disp = said('abdul').filter((m) => /please dispatch/.test(m.text) && m.text.includes(out.t1.ref)).pop();
  await tap('abdul', /Accept/, { on: disp });
  keep('pickPinned', last('abdul'));
}
function need(v, what) { if (!v) die(`${what} was not found`); return v; }

/* ══════════════════════════════════════════════════════════════════════════
 * GUIDE 2 — receiving a transfer in parts
 * ══════════════════════════════════════════════════════════════════════════ */
/** Krishna raises 3 bales Lagos → Kano office for Sample Buyer Ltd, due +3. */
async function raiseForCustomer(prefix, qty = 3) {
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, 'act:transfer_stock');
  await tap(KRISHNA, /Lagos/);
  await tap(KRISHNA, /^9006/);
  if (/pick a shade/.test(last(KRISHNA).text)) await tap(KRISHNA, /^3 \(/);
  await tap(KRISHNA, new RegExp(`^(All )?${qty}$`));
  await tap(KRISHNA, /Kano office/);
  await tap(KRISHNA, /Sample Buyer Ltd/);
  await tap(KRISHNA, /3 days/i);
  if (prefix) keep(`${prefix}Confirm`, last(KRISHNA));
  const m0 = mark();
  await tap(KRISHNA, /✅ Send/);
  const t = await newestTransfer();
  if (prefix) {
    keep(`${prefix}Receipt`, last(KRISHNA));
    keep(`${prefix}Disp`, need(sentMatching('musa', /please dispatch/, m0), "Musa's dispatch card"));
    keep(`${prefix}HeadsUp`, need(sentMatching('abdul', /is coming to/, m0), "Abdul's heads-up"));
  }
  return t;
}
/** Musa ticks the three bales loaded, dispatches, sends the load photo; Krishna approves. */
async function dispatch(t, prefix) {
  const disp = said('musa').filter((m) => /please dispatch/.test(m.text)).pop();
  await tap('musa', /Accept/, { on: disp });
  for (const n of t.bales) await tap('musa', new RegExp(n));
  if (prefix) keep(`${prefix}Pick`, last('musa'));
  await tap('musa', /Review/);
  if (prefix) keep(`${prefix}Review`, last('musa'));
  await tap('musa', /🚚 Dispatch/);
  if (prefix) keep(`${prefix}LoadPhoto`, last('musa'));
  let m0 = mark();
  await photo('musa', `LOAD-${t.requestId}`);
  if (prefix) {
    keep(`${prefix}Parked`, last('musa'));
    keep(`${prefix}Admin`, need(sentMatching(OFFICE, /awaiting your approval/, m0), "the admins' dispatch approval card"));
  }
  const card = said(OFFICE, m0).filter((m) => /awaiting your approval/.test(m.text)).pop();
  m0 = mark();
  await tap(OFFICE, /Approve dispatch/, { on: card });
  const rc = need(sentMatching('abdul', /incoming/, m0), "Abdul's incoming card");
  if (prefix) {
    keep(`${prefix}RCard`, rc);
    const w = (uid) => bot.calls.slice(m0).filter((c) => SCREEN.includes(c.method) && chatOf(c) === String(uid))
      .map((c) => ({ method: c.method, text: String(c.args.text || (c.args.opts || {}).caption || '') }));
    out[`${prefix}AfterApprove`] = { admin: w(OFFICE), otherAdmin: w(KRISHNA), dispatcher: w('musa'), receiver: w('abdul') };
  }
  return rc;
}

async function guideReceipt() {
  /* — load 1: Part A — */
  const t1 = await raiseForCustomer('a');
  out.t1 = { ref: shortTransferRef(t1.requestId), id: t1.requestId };
  t1.bales = ['5801', '5802', '5803'];
  let rc = await dispatch(t1, 'a');

  /* — Part B: one bale arrives — */
  await tap('abdul', /Only some arrived/, { on: rc });
  keep('bPicker0', last('abdul'));
  await tap('abdul', /5801/);
  keep('bPicker1', last('abdul'));
  let m0 = mark();
  await tap('abdul', /Confirm 1 of 3/);
  out.bAfterConfirm = said('abdul', m0).map(strip);
  keep('bPhotoPrompt', last('abdul'));
  m0 = mark();
  await photo('abdul', 'RCPT-1');
  out.bAfterPhoto = said('abdul', m0).map(strip);
  out.bAfterPhotoDeletes = bot.calls.slice(m0).filter((c) => c.method === 'deleteMessage' && String(c.args.chatId) === 'abdul').length;
  out.bAfterPhotoAdmin = said(KRISHNA, m0).map(strip);
  out.bAfterPhotoDisp = said('musa', m0).map(strip);
  out.statusAfterReport1 = { 5801: statusOf(5801), 5802: statusOf(5802), 5803: statusOf(5803) };
  const adminCard1 = need(sentMatching(KRISHNA, /Receipt 1 to confirm/, m0), "the admins' 'Receipt 1 to confirm' card");
  keep('bAdminReceipt1', adminCard1);
  m0 = mark();
  await tap(KRISHNA, /Confirm Receipt 1/, { on: adminCard1 });
  keep('bAdminDrill1', last(KRISHNA));
  await tap(KRISHNA, /Confirm receipt/);
  out.bAfterConfirmAdmin = said(KRISHNA, m0).map(strip);
  out.bAfterConfirmAbdul = said('abdul', m0).map(strip);
  out.bAfterConfirmMusa = said('musa', m0).map(strip);
  out.bAfterConfirmOffice = said(OFFICE, m0).map(strip);
  out.statusAfterConfirm1 = { 5801: statusOf(5801), 5802: statusOf(5802), 5803: statusOf(5803) };
  out.txnsAfter1 = txns.length;
  out.t1StatusAfter1 = (await approvalQueueRepository.getByRequestId(t1.requestId)).status;
  // The receiver's card, as he finds it now.
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:transfers_view');
  keep('bList1', last('abdul'));
  await tap('abdul', new RegExp(out.t1.ref));
  keep('bRCard1', last('abdul'));
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:my_tasks');
  out.bTasks1 = said('abdul').filter((m) => /Transfers waiting on you/.test(m.text)).map(strip).pop() || null;

  /* — Part C: the other two arrive — */
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:transfers_view');
  await tap('abdul', new RegExp(out.t1.ref));
  m0 = mark();
  await tap('abdul', /✅ Received/);
  out.cAfterReceived = said('abdul', m0).map(strip);
  keep('cPhotoPrompt', last('abdul'));
  m0 = mark();
  await photo('abdul', 'RCPT-2');
  out.cAfterPhoto = said('abdul', m0).map(strip);
  const adminCard2 = need(sentMatching(KRISHNA, /Receipt 2 to confirm/, m0), "the admins' 'Receipt 2 to confirm' card");
  keep('cAdminReceipt2', adminCard2);
  m0 = mark();
  await tap(KRISHNA, /Confirm Receipt 2/, { on: adminCard2 });
  await tap(KRISHNA, /Confirm receipt/);
  out.cAfterConfirmAdmin = said(KRISHNA, m0).map(strip);
  out.cAfterConfirmOffice = said(OFFICE, m0).map(strip);
  out.cAfterConfirmAbdul = said('abdul', m0).map(strip);
  out.cAfterConfirmMusa = said('musa', m0).map(strip);
  out.statusAfterConfirm2 = { 5801: statusOf(5801), 5802: statusOf(5802), 5803: statusOf(5803) };
  { const r = await approvalQueueRepository.getByRequestId(t1.requestId); out.t1Status = r.status; out.t1Row = { status: r.status, resolvedAt: r.resolvedAt, approver: r.approver }; }
  out.txnsAfter2 = txns.length;
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:transfers_view');
  keep('cListEmpty', last('abdul'));
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, `trf:info:${t1.requestId}`);
  keep('cDetail', last(KRISHNA));

  /* — Part D: load 2, one bale arrives, the rest is rejected — */
  for (const n of ['5801', '5802', '5803']) { const r = STORE.find((x) => x.packageNo === n); r.packageNo = `${n}-done`; }
  const t2 = await raiseForCustomer(null);
  out.t2 = { ref: shortTransferRef(t2.requestId), id: t2.requestId };
  t2.bales = ['5804', '5805', '5806'];
  rc = await dispatch(t2, null);
  // Part E (any load on the road): someone who is not on the transfer opens its row.
  sessionStore.clear('chidi');
  await tapData('chidi', 'act:transfers_view');
  out.strangerList = strip(last('chidi'));
  m0 = mark();
  await tap('chidi', new RegExp(out.t2.ref));
  out.strangerToasts = toastsFrom(m0);
  out.strangerScreens = said('chidi', m0).map(strip);
  // Part E: an older copy of the picker cannot tick into the live one.
  await tap('abdul', /Only some arrived/, { on: rc });
  const older = last('abdul');
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:transfers_view');
  await tap('abdul', new RegExp(out.t2.ref));
  await tap('abdul', /Only some arrived/);
  const newer = last('abdul');
  m0 = mark();
  await tap('abdul', /5805/, { on: older });
  out.staleToasts = toastsFrom(m0);
  out.staleScreens = said('abdul', m0).map(strip);
  out.staleNewerUnchanged = last('abdul').text === newer.text;
  // ↩ Not now on the live picker: the ticks are dropped, nothing moves.
  await tap('abdul', /5805/, { on: newer });
  m0 = mark();
  await tap('abdul', /Not now/);
  out.notNowScreens = said('abdul', m0).map(strip);
  out.notNowDeletes = bot.calls.slice(m0).filter((c) => c.method === 'deleteMessage' && String(c.args.chatId) === 'abdul').length;
  out.notNowStatus = { 5804: statusOf(5804), 5805: statusOf(5805), 5806: statusOf(5806) };
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:transfers_view');
  await tap('abdul', new RegExp(out.t2.ref));
  rc = last('abdul');
  await tap('abdul', /Only some arrived/, { on: rc });
  out.pickerAfterNotNow = strip(last('abdul'));
  await tap('abdul', /5804/);
  await tap('abdul', /Confirm 1 of 3/);
  m0 = mark();
  await photo('abdul', 'RCPT-3');
  const adminCard3 = need(sentMatching(KRISHNA, /Receipt 1 to confirm/, m0), "load 2's receipt card");
  await tap(KRISHNA, /Confirm Receipt 1/, { on: adminCard3 });
  await tap(KRISHNA, /Confirm receipt/);
  sessionStore.clear('abdul');
  await tapData('abdul', 'act:transfers_view');
  await tap('abdul', new RegExp(out.t2.ref));
  await tap('abdul', /Reject/);
  keep('dRejectAsk', last('abdul'));
  m0 = mark();
  await tap('abdul', /Yes — reject/);
  keep('dRejected', last('abdul'));
  out.dAfterRejectAdmin = said(KRISHNA, m0).map(strip);
  out.dAfterRejectMusa = said('musa', m0).map(strip);
  out.statusAfterReject = { 5804: statusOf(5804), 5805: statusOf(5805), 5806: statusOf(5806) };
  { const r = await approvalQueueRepository.getByRequestId(t2.requestId); out.t2Status = r.status; out.t2Row = { status: r.status, resolvedAt: r.resolvedAt, approver: r.approver }; }
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, `trf:info:${t2.requestId}`);
  keep('dDetail', last(KRISHNA));

  /* — test 20 (optional): every bale ticked is the ordinary receipt — */
  for (const n of ['5804']) { const r = STORE.find((x) => x.packageNo === n); r.packageNo = `${n}-done`; }
  const txnsBeforeT3 = txns.length;
  const t3 = await raiseForCustomer(null, 2);
  out.t3 = { ref: shortTransferRef(t3.requestId), id: t3.requestId };
  t3.bales = ['5805', '5806'];
  rc = await dispatch(t3, null);
  await tap('abdul', /Only some arrived/, { on: rc });
  await tap('abdul', /5805/);
  await tap('abdul', /5806/);
  out.allTickedPicker = strip(last('abdul'));
  await tap('abdul', /Confirm 2 of 2/);
  m0 = mark();
  await photo('abdul', 'RCPT-4');
  out.allTickedReported = said('abdul', m0).map(strip);
  const adminCard4 = need(sentMatching(KRISHNA, /Receipt 1 to confirm/, m0), "load 3's receipt card");
  m0 = mark();
  await tap(KRISHNA, /Confirm Receipt 1/, { on: adminCard4 });
  await tap(KRISHNA, /Confirm receipt/);
  out.allTickedAbdul = said('abdul', m0).map(strip);
  out.allTickedOffice = said(OFFICE, m0).map(strip);
  out.t3Status = (await approvalQueueRepository.getByRequestId(t3.requestId)).status;
  out.txnsT3 = txns.length - txnsBeforeT3;
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, `trf:info:${t3.requestId}`);
  out.allTickedDetail = strip(last(KRISHNA));
}

(async () => {
  if (GUIDE === 'request') await guideRequest(); else await guideReceipt();
  out.transactions = txns.map((t) => JSON.parse(JSON.stringify(t)));
  out.sheetRows = Object.fromEntries([...sheets._store.entries()].map(([k, rows]) => [k, rows.length - 1]));
  out.baleMovements = (sheets._store.get('BaleMovements') || []).map((r) => r.join(' | '));
  out.cards = CARDS;
  out.intentCalls = intentCalls;
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`capture failed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
