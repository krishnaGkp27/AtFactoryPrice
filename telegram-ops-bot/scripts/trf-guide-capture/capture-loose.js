'use strict';

/**
 * TRF-26 GUIDE — the cards of the one-page-plus-one guide "Loading a
 * transfer: complete bales and loose thans", captured from the bot's REAL
 * code (docs/TRF-26_LOOSE_THANS_GUIDE.pdf, built by
 * scripts/build-loose-thans-guide.py).
 *
 * Run (from telegram-ops-bot/):
 *   node scripts/trf-guide-capture/capture-loose.js > loose.json
 *
 * The worked example (every person, customer and bale number is made up;
 * each person is named by their role):
 *   Kano office holds 9031-C · 3 Gray: 8801, 8802 complete (5 thans each)
 *   and 8803 opened (6 thans left); 9031-C · 1 White: 8815 opened (3 thans
 *   left); 9043-B · 9: 8830 complete. Admin One orders everything of those
 *   three lines to Lagos for Customer A, needed in 3 days (3B + 9t).
 *   Dispatcher D (Kano office) loads it the shortest way and sends the load
 *   photo; Admin Two approves; Receiver R (Lagos) reports a part delivery
 *   (8801 and the Gray loose thans), Admin One confirms it, then the rest.
 *   A second run of the same order shows single thans ticked inside an
 *   opened bale and a load that differs from the order.
 *
 * What is real: the controller, transferFlow, transferService, transferUnits,
 * the approval gate, inventoryRepository and stockEngine (the stock write) —
 * over a fake Google Sheet (test/helpers/fakeSheets). What is faked, as the
 * project's own characterization tests fake it: the Sheets client, the
 * Telegram bot (strict: it refuses what Telegram refuses), the users and
 * customers lists, file downloads and the Drive archive, the clock (Monday
 * 14-Dec-2026, 09:40 Lagos) and random ids. Nothing in the repository is
 * written.
 *
 * Prints ONE JSON document on stdout; every log line goes to stderr. Exits
 * non-zero when a step cannot be made, a message was refused, or the stock
 * did not move exactly as ticked.
 */

/* ── 0. stdout is for the JSON only ─────────────────────────────────────── */
const util = require('util');
const toErr = (...a) => { process.stderr.write(`${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 3 }))).join(' ')}\n`); };
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr; console.debug = toErr;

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
process.env.EMPLOYEE_IDS = 'dd,rr';
const ADMIN1 = '777';
const ADMIN2 = '888';
const DISP = 'dd';
const RECV = 'rr';

const path = require('path');
const BOT_ROOT = process.env.BOT_ROOT || path.join(__dirname, '..', '..');
const H = (p) => require(path.join(BOT_ROOT, 'test', 'helpers', p));
const { createFakeBot } = H('fakeBot');
const { createFakeSheets } = H('fakeSheets');
const telegramMarkdown = H('telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = H('controllerHarness');

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const sheets = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], Settings: [['key', 'value']] });
installFakeSheets(sheets);
let intentCalls = 0;
installFakeIntent(() => { intentCalls += 1; return { action: 'unknown', confidence: 0 }; });
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
S('utils/typedRouter').forceMode('0');
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const customersRepository = S('repositories/customersRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const designCategoriesRepository = S('repositories/designCategoriesRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const telegramFiles = S('utils/telegramFiles');
const driveBackup = S('services/vision/driveBackup');
const transferNotice = S('services/transferNotice');
const transferFlow = S('flows/transferFlow');
const dates = S('utils/dates');
const fmtDate = S('utils/formatDate');
const { shortTransferRef } = S('services/approvalCards');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
productTypesRepo.pluralize = (label, n) => (n === 1 ? label : `${label}s`);
auditLogRepository.append = async () => {};
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });
// The live defaults of every Settings key: TRANSFER_LOOSE_THANS = 1, the receipt gate on, the TRF-25 steps on.
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });

/* ── 4. people, customer, colour names, stock (made up) ─────────────────── */
const PEOPLE = [
  { user_id: DISP, name: 'Dispatcher D', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: RECV, name: 'Receiver R', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: ADMIN1, name: 'Admin One', role: 'admin', status: 'active' },
  { user_id: ADMIN2, name: 'Admin Two', role: 'admin', status: 'active' },
];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;
const CUSTOMERS = [{ customer_id: 'CUST-0001', name: 'Customer A', status: 'Active', stores: ['Lagos'], first_sale_at: '2026-01-05' }];
customersRepository.getAll = async () => CUSTOMERS.map((c) => ({ ...c, stores: [...c.stores] }));
const NAMES = { '9031-C': [{ number: 1, name: 'White' }, { number: 3, name: 'Gray' }] };
const assetOf = async (design) => (NAMES[String(design).toUpperCase()] ? { shades: NAMES[String(design).toUpperCase()] } : null);
designAssetsRepo.findActive = assetOf;
designAssetsRepo.findLatest = assetOf;
designCategoriesRepository.getMap = async () => new Map([['9031-C', 'Cashmere']]);

/** Every than row of the stock, as written to the Inventory sheet. */
function stockRows() {
  const rows = [];
  const bale = (pkg, design, shade, wh, thans, sold = 0) => {
    for (let t = 1; t <= thans; t += 1) {
      rows.push({ packageNo: String(pkg), thanNo: String(t), design, shade, warehouse: wh, status: t <= sold ? 'sold' : 'available', uid: `U-${pkg}-${t}`, container: 'Dec26' });
    }
  };
  bale(8801, '9031-C', '3', 'Kano office', 5);
  bale(8802, '9031-C', '3', 'Kano office', 5);
  bale(8803, '9031-C', '3', 'Kano office', 8, 2); // opened: 6 thans left
  bale(8815, '9031-C', '1', 'Kano office', 5, 2); // opened: 3 thans left
  bale(8830, '9043-B', '9', 'Kano office', 5);
  bale(900, '9006', '3', 'Lagos', 5);
  return rows;
}
function writeSheet() {
  const rows = stockRows().map((o) => {
    const r = new Array(23).fill('');
    r[0] = o.packageNo; r[3] = o.design; r[4] = o.shade; r[5] = o.thanNo; r[6] = 30; r[7] = o.status;
    r[8] = o.warehouse; r[10] = '2026-01-01'; r[17] = o.uid; r[18] = '2026-01-01'; r[21] = o.container;
    return r;
  });
  sheets._store.set('Inventory', [inventoryRepository.HEADERS, ...rows]);
  sheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  inventoryRepository.invalidateCache();
}
/** The sheet as it stands: uid → `status@store`. */
function cells() {
  const out = {};
  for (const r of sheets._store.get('Inventory').slice(1)) out[r[17]] = `${r[7]}@${r[8]}`;
  return out;
}
function reset() {
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  writeSheet();
  transferFlow._internals.purposeSteps.force(null);
  transferFlow._internals.looseThans.force(true);
}

/* ── 5. the bot, and reading what it sent ───────────────────────────────── */
const bot = telegramMarkdown.strict(createFakeBot());
const refused = [];
for (const m of ['sendMessage', 'editMessageText', 'editMessageCaption', 'sendPhoto', 'sendDocument']) {
  if (typeof bot[m] !== 'function') continue;
  const orig = bot[m].bind(bot);
  bot[m] = async (...args) => {
    try {
      const r = await orig(...args);
      if (['sendMessage', 'sendPhoto', 'sendDocument'].includes(m)) bot.calls[bot.calls.length - 1].sentId = r && r.message_id;
      return r;
    } catch (e) {
      refused.push(`${m}: ${e && e.message}`);
      throw e;
    }
  };
}
transferNotice.bind(bot);
const chatOf = (c) => String(c.args.chatId != null ? c.args.chatId : ((c.args.opts || {}).chat_id));
const kbOf = (opts) => (((opts || {}).reply_markup || {}).inline_keyboard || [])
  .map((row) => row.map((b) => ({ text: b.text, data: b.callback_data || b.url || '' })));
const SCREEN = ['sendMessage', 'editMessageText', 'sendPhoto', 'sendDocument', 'editMessageCaption', 'editMessageReplyMarkup'];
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
function last(uid) {
  const all = said(uid).filter((m) => ['sendMessage', 'editMessageText'].includes(m.method));
  return all[all.length - 1] || { text: '', buttons: [], mode: '', id: 5 };
}
const mark = () => bot.calls.length;
const strip = (m) => ({ text: m.text, buttons: m.buttons.map((r) => r.map((b) => b.text)), mode: m.mode });
const CARDS = {};
function die(what) { process.stderr.write(`capture-loose: ${what}\n`); process.exit(2); }
function need(v, what) { if (!v) die(`${what} was not found`); return v; }
function keep(name, m) {
  if (!m || !m.text) die(`${name}: nothing to keep`);
  const chk = m.mode === 'Markdown' ? telegramMarkdown.check(m.text) : { ok: true };
  if (!chk.ok) die(`${name}: Telegram would refuse this card (${chk.why})`);
  CARDS[name] = strip(m);
  return m;
}
const show = (m) => `${m.text}\n${JSON.stringify(m.buttons.map((r) => r.map((x) => x.text)))}`;

const taps = {}; // uid → number of taps
const tapLog = {}; // uid → the labels tapped, in order
const tapData = async (uid, data, msgId) => {
  tick();
  taps[uid] = (taps[uid] || 0) + 1;
  await controller.handleCallbackQuery(bot, { id: `cq${bot.calls.length}`, data, from: { id: uid, first_name: uid }, message: { chat: { id: uid }, message_id: msgId || last(uid).id || 5 } });
};
async function tap(uid, re, { on } = {}) {
  const screen = on || last(uid);
  const b = screen.buttons.flat().find((x) => (re instanceof RegExp ? re.test(x.text) : x.text === re));
  if (!b) die(`no button ${re} for ${uid} on:\n${show(screen)}`);
  await tapData(uid, b.data, screen.id);
  (tapLog[uid] = tapLog[uid] || []).push(b.text);
  return b;
}
const has = (uid, re) => last(uid).buttons.flat().some((x) => re.test(x.text));
let photos = 0;
async function photo(uid, fileId) {
  tick();
  photos += 1;
  await controller.handleFileMessage(bot, { message_id: bot.calls.length, chat: { id: uid, type: 'private' }, from: { id: uid, first_name: uid }, photo: [{ file_id: fileId }] });
}
function sentMatching(uid, re, from = 0) {
  const all = said(uid, from).filter((m) => re.test(m.text));
  return all[all.length - 1] || null;
}
const transfers = async () => (await approvalQueueRepository.getAllWithRowIndex()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock');
const newestTransfer = async () => (await transfers()).pop();

const out = { guide: 'loose', today: fmtDate(dates.todayInLagos()), due: fmtDate(dates.lagosDayPlus(3)) };

/* ══════════════════════════════════════════════════════════════════════════
 * The order: Admin One, everything of the three lines, for Customer A
 * ══════════════════════════════════════════════════════════════════════════ */
async function everything(uid) {
  if (has(uid, /^✅ Everything/)) await tap(uid, /^✅ Everything/);
  else die(`no ✅ Everything on:\n${show(last(uid))}`);
}
async function raiseOrder(keepCards) {
  sessionStore.clear(ADMIN1);
  await tapData(ADMIN1, 'act:transfer_stock');
  if (has(ADMIN1, /Kano office/)) await tap(ADMIN1, /Kano office/);
  await tap(ADMIN1, /^9031-C/);
  if (keepCards) keep('orderShades', last(ADMIN1));
  await tap(ADMIN1, /^3 - Gray/);
  if (keepCards) keep('orderQty', last(ADMIN1));
  await everything(ADMIN1);
  if (keepCards) keep('orderGoods1', last(ADMIN1));
  await tap(ADMIN1, /Add more goods/);
  await tap(ADMIN1, /^1 - White/);
  await everything(ADMIN1);
  await tap(ADMIN1, /Add more goods/);
  if (has(ADMIN1, /Another design/)) await tap(ADMIN1, /Another design/);
  await tap(ADMIN1, /^9043-B/);
  if (!/9043-B/.test(last(ADMIN1).text) || has(ADMIN1, /^9 /)) await tap(ADMIN1, /^(Shade )?9\b/);
  await everything(ADMIN1);
  if (keepCards) keep('orderGoods', last(ADMIN1));
  await tap(ADMIN1, /Lagos/);
  if (/Who dispatches/.test(last(ADMIN1).text)) await tap(ADMIN1, /Dispatcher D/);
  if (/Who receives/.test(last(ADMIN1).text)) await tap(ADMIN1, /Receiver R/);
  await tap(ADMIN1, /Customer A/);
  await tap(ADMIN1, /3 days/i);
  if (keepCards) keep('orderConfirm', last(ADMIN1));
  const m0 = mark();
  await tap(ADMIN1, /✅ Send/);
  const t = await newestTransfer();
  if (!t) die('the order was not raised');
  if (keepCards) {
    keep('orderReceipt', last(ADMIN1));
    keep('dispatcherCard', need(sentMatching(DISP, /dispatch/i, m0), "the warehouse person's card"));
  }
  return { t, m0 };
}

async function main() {
  /* — run 1: the shortest way — */
  reset();
  const before = cells();
  const { t, m0 } = await raiseOrder(true);
  out.ref = shortTransferRef(t.requestId);
  out.orderLines = t.actionJSON.lines;
  const disp = need(said(DISP, m0).filter((m) => m.buttons.flat().some((b) => /Accept/.test(b.text))).pop(), "the warehouse person's card with Accept");
  keep('dispatcherCard', disp);
  const tapsBefore = taps[DISP] || 0;
  const logBefore = (tapLog[DISP] || []).length;
  await tap(DISP, /Accept/, { on: disp });
  keep('pick1', last(DISP));
  // Line 1 (Gray): every complete bale, then All loose thans; the next line opens by itself.
  for (const n of ['8801', '8802']) await tap(DISP, new RegExp(`📦 ${n}`));
  keep('pick1Bales', last(DISP));
  await tap(DISP, /All \d+ loose thans/);
  keep('pick2', last(DISP));
  if (!/1 - White/.test(last(DISP).text)) die(`line 2 did not open by itself:\n${show(last(DISP))}`);
  await tap(DISP, /All \d+ loose thans/);
  keep('pick3', last(DISP));
  if (!/9043-B/.test(last(DISP).text)) die(`line 3 did not open by itself:\n${show(last(DISP))}`);
  await tap(DISP, /📦 8830/);
  keep('pickAfterLast', last(DISP));
  if (!/dispatch .*\?/.test(last(DISP).text)) {
    await tap(DISP, /Review|Next/);
  }
  keep('review', last(DISP));
  await tap(DISP, /🚚 Dispatch/);
  keep('photoPrompt', last(DISP));
  out.dispatcherTaps = (taps[DISP] || 0) - tapsBefore;
  out.dispatcherTapLabels = (tapLog[DISP] || []).slice(logBefore);
  if (out.dispatcherTapLabels.length !== out.dispatcherTaps) die('a tap of the warehouse person was not made through a drawn button');
  out.dispatcherPhotos = 1;
  let m1 = mark();
  await photo(DISP, `LOAD-${t.requestId}`);
  keep('seal', last(DISP));
  if (JSON.stringify(cells()) !== JSON.stringify(before)) die('the warehouse person\'s load moved stock before an admin approved');

  // The admins' approval card, its three views, and the approval (Admin Two).
  const adminCard = need(said(ADMIN2, m1).filter((m) => /awaiting your approval/.test(m.text)).pop(), "the admins' approval card");
  keep('adminCardB', adminCard);
  await tap(ADMIN2, /Show in thans/, { on: adminCard });
  keep('adminCardT', last(ADMIN2));
  await tap(ADMIN2, /Show bale numbers/);
  keep('adminCardN', last(ADMIN2));
  await tap(ADMIN2, /Show bales \+ thans/);
  m1 = mark();
  await tap(ADMIN2, /Approve dispatch/);
  keep('adminApproved', last(ADMIN2));

  // What moved: exactly the ticked units, on the road to Lagos.
  const loaded = [
    ...[1, 2, 3, 4, 5].map((n) => `U-8801-${n}`), ...[1, 2, 3, 4, 5].map((n) => `U-8802-${n}`),
    ...[3, 4, 5, 6, 7, 8].map((n) => `U-8803-${n}`), ...[3, 4, 5].map((n) => `U-8815-${n}`),
    ...[1, 2, 3, 4, 5].map((n) => `U-8830-${n}`),
  ];
  const expect = (status) => {
    const now = cells();
    const bad = Object.keys(before).filter((u) => (loaded.includes(u) ? now[u] !== status : now[u] !== before[u]));
    return bad.map((u) => `${u}: ${before[u]} → ${now[u]}`);
  };
  out.stockOnRoad = expect('in_transit@Lagos');
  if (out.stockOnRoad.length) die(`the stock did not move as ticked: ${out.stockOnRoad.join('; ')}`);
  out.loadedThans = loaded.length;

  // The receiver: the incoming card, the part-delivery tick list.
  const rc = need(said(RECV, m1).filter((m) => /incoming/.test(m.text)).pop(), "the receiver's incoming card");
  keep('receiverCard', rc);
  await tap(RECV, /Only some arrived/, { on: rc });
  keep('tickList0', last(RECV));
  await tap(RECV, /^⬜ 8801$/);
  await tap(RECV, /^⬜ 🧵 Gray/);
  keep('tickList', last(RECV));
  await tap(RECV, /^✅ Confirm /);
  keep('receiptPhotoPrompt', last(RECV));
  m1 = mark();
  await photo(RECV, 'RCPT-1');
  const rcard = need(sentMatching(ADMIN1, /Receipt 1 to confirm/, m1), "the admins' 'Receipt 1 to confirm' card");
  keep('adminReceipt', rcard);
  if (JSON.stringify(expect('in_transit@Lagos')) !== '[]') die('a report moved stock before an admin confirmed it');
  await tap(ADMIN1, /Confirm Receipt 1/, { on: rcard });
  keep('adminReceiptDrill', last(ADMIN1));
  await tap(ADMIN1, /Confirm receipt/);
  const part = cells();
  const firstPart = loaded.filter((u) => /^U-880[13]-/.test(u));
  out.stockAfterPart = Object.keys(before).filter((u) => (firstPart.includes(u) ? part[u] !== 'available@Lagos'
    : (loaded.includes(u) ? part[u] !== 'in_transit@Lagos' : part[u] !== before[u]))).map((u) => `${u}: ${part[u]}`);
  if (out.stockAfterPart.length) die(`the part delivery did not move exactly 8801 and the Gray loose thans: ${out.stockAfterPart.join('; ')}`);

  // The rest arrives: ✅ Received, the photo, an admin confirms; the transfer closes.
  sessionStore.clear(RECV);
  await tapData(RECV, `trf:lcard:${t.requestId}`);
  keep('receiverCardAfter', last(RECV));
  await tap(RECV, /✅ Received/);
  m1 = mark();
  await photo(RECV, 'RCPT-2');
  const rcard2 = need(sentMatching(ADMIN1, /Receipt 2 to confirm/, m1), "the admins' 'Receipt 2 to confirm' card");
  await tap(ADMIN1, /Confirm Receipt 2/, { on: rcard2 });
  await tap(ADMIN1, /Confirm receipt/);
  out.stockReceived = expect('available@Lagos');
  if (out.stockReceived.length) die(`the receipt did not land exactly the loaded thans at Lagos: ${out.stockReceived.join('; ')}`);
  out.finalStatus = (await approvalQueueRepository.getByRequestId(t.requestId)).status;
  if (out.finalStatus !== 'approved') die(`the transfer did not close: ${out.finalStatus}`);
  out.stockMovedAsTicked = true;

  /* — run 2: the same order, single thans ticked, a load that differs — */
  reset();
  const r2 = await raiseOrder(false);
  const disp2 = need(said(DISP, r2.m0).filter((m) => m.buttons.flat().some((b) => /Accept/.test(b.text))).pop(), 'the second card with Accept');
  await tap(DISP, /Accept/, { on: disp2 });
  await tap(DISP, /📦 8801/);
  // Open the opened bale 8803 with its arrow, tick two single thans.
  const row = last(DISP).buttons.find((r) => r.some((b) => /8803/.test(b.text)));
  if (!row || row.length < 2) die(`no arrow beside 8803:\n${show(last(DISP))}`);
  await tapData(DISP, row[row.length - 1].data, last(DISP).id);
  keep('openedBale0', last(DISP));
  await tap(DISP, /^⬜ #3/);
  await tap(DISP, /^⬜ #4/);
  keep('openedBale', last(DISP));
  await tap(DISP, /⬅ Back/);
  keep('pickDiffers', last(DISP));
  await tap(DISP, /➡ Next/);
  await tap(DISP, /All \d+ loose thans/);
  await tap(DISP, /📦 8830/);
  if (!/dispatch .*\?/.test(last(DISP).text)) await tap(DISP, /Review|Next/);
  keep('reviewDiffers', last(DISP));

  /* — run 3: the same order while a bale switch that waits for an admin holds 8802 — */
  reset();
  const r3 = await raiseOrder(false);
  const q = sheets._store.get('ApprovalQueue');
  q.push(['4f72a1c3-0000-4000-8000-000000000001', ADMIN2, JSON.stringify({ action: 'switch_bales', warehouse: 'Kano office', a: { packageNo: '8802' }, b: { packageNo: '8899' } }),
    '', 'pending', new Date(NOW).toISOString(), '', '']);
  const disp3 = need(said(DISP, r3.m0).filter((m) => m.buttons.flat().some((b) => /Accept/.test(b.text))).pop(), 'the third card with Accept');
  await tap(DISP, /Accept/, { on: disp3 });
  keep('pickHeld', last(DISP));
  if (!last(DISP).buttons.flat().some((b) => /^🔒 📦 8802$/.test(b.text))) die(`the held bale is not drawn locked:\n${show(last(DISP))}`);
  // A second tap unticks: 8801 on, then off again.
  await tap(DISP, /📦 8801/);
  await tap(DISP, /📦 8801/);
  keep('pickUntick', last(DISP));
  if (!last(DISP).buttons.flat().some((b) => b.text === '⬜ 📦 8801')) die('a second tap did not untick 8801');
}

(async () => {
  await main();
  out.refused = refused;
  if (refused.length) die(`the strict bot refused ${refused.length} message(s): ${refused.join(' | ')}`);
  out.cards = CARDS;
  out.intentCalls = intentCalls;
  out.photos = photos;
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`capture failed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
