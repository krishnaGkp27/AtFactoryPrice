'use strict';

/**
 * EDB-4 GUIDE — the cards the one-page admins' guide "A sale entered on the
 * wrong bale" shows, captured from the bot's REAL code.
 *
 * Run (from telegram-ops-bot/):
 *   node scripts/edb4-capture/capture.js > salemove.json
 *
 * Used by scripts/build-sale-correction-guide.py
 * (docs/EDB-4_SALE_CORRECTION_GUIDE.pdf).
 *
 * The worked example (spec specs/EDB-4_SALE_ON_WRONG_BALE.md, section 13):
 * at Kano office, container Feb26, design 9043-B shade 9, staff opened bale
 * 6148 and sold from it, and each sale was entered on 6147. Krishna (admin)
 * opens ✏️ Edit Bale, types `6147 to 6148`, sends one photo of bale 6147 and
 * taps ✅ Send for approval; Musa (admin) approves; Office (admin) is told;
 * Abdul (dispatch at Kano office) gets the store's line. Then one refusal:
 * the same pair typed while than 5 of 6147 sits in Lagos.
 *
 * Prints ONE JSON document on stdout. Every log line goes to stderr. Stops
 * (exit 2) when the bot did not do what the guide says it does.
 *
 * What is real: the controller (handleMessage / handleCallbackQuery /
 * handleFileMessage), editBaleFlow, baleSaleMove, the approval gate,
 * approvalEvents, inventoryService's executor, the repositories over the
 * fake sheets. What is faked, exactly as the project's own characterization
 * tests fake it (test/characterization/editBaleSaleMove.test.js,
 * baleSaleMoveAfterSend.test.js): the Sheets client (test/helpers/fakeSheets),
 * the Telegram bot (test/helpers/fakeBot, strict about Markdown), the intent
 * parser (never reached), the Users list, the clock (Sunday 20-Dec-2026,
 * 10:00 Lagos) and random ids. Nothing in the repository is written. Every
 * person, buyer and bale is made up.
 */

/* ── 0. stdout is for the JSON only ─────────────────────────────────────── */
const util = require('util');
const toErr = (...a) => { process.stderr.write(`${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 3 }))).join(' ')}\n`); };
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr; console.debug = toErr;

/* ── 1. fixed clock: Sunday 20-Dec-2026, 10:00 Lagos (UTC+1, no DST) ────── */
const RealDate = Date;
let NOW = RealDate.UTC(2026, 11, 20, 9, 0, 0);
class FixedDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(NOW); else super(...args); }
  static now() { return NOW; }
}
global.Date = FixedDate;
const tick = (minutes = 1) => { NOW += minutes * 60 * 1000; };

/* ── 2. deterministic ids ───────────────────────────────────────────────── */
const crypto = require('crypto');
let uuidN = 0;
crypto.randomUUID = () => { uuidN += 1; return `4f72aaaa-0000-4000-8000-${String(uuidN).padStart(12, '0')}`; };

/* ── 3. the cast, as environment (BEFORE the harness is required) ───────── */
process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '31';
const KRISHNA = '777';
const MUSA = '888';
const OFFICE = '999';
const ABDUL = '31';

const path = require('path');
const BOT_ROOT = process.env.BOT_ROOT || path.join(__dirname, '..', '..');
const H = (p) => require(path.join(BOT_ROOT, 'test', 'helpers', p));
const { createFakeBot } = H('fakeBot');
const { createFakeSheets } = H('fakeSheets');
const telegramMarkdown = H('telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = H('controllerHarness');

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const UPDATED_AT = INV_HEADER.indexOf('UpdatedAt');
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];

const KANO = 'Kano office';
const BUYERS = ['Buyer One', 'Buyer Two'];
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1400', '', '9043-B', '9', String(than), String(yards), o.status || 'available', o.wh || KANO, '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const sold = (pkg, than, buyer, day) => inv(pkg, than, 30, { status: 'sold', soldTo: buyer, soldDate: day });
// 6147: thans 1 to 4 sold (entered on 6147, really cut from 6148), than 5 on the shelf. 6148: five thans on the shelf.
const PAIR = ({ w5 = KANO } = {}) => [
  sold('6147', 1, 'Buyer One', '2026-02-27'),
  sold('6147', 2, 'Buyer Two', '2026-08-06'),
  sold('6147', 3, 'Buyer Two', '2026-07-13'),
  sold('6147', 4, 'Buyer Two', '2026-08-18'),
  inv('6147', 5, 30, { wh: w5 }),
  ...[1, 2, 3, 4, 5].map((k) => inv('6148', k, 30)),
];
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', (o.at || '2026-02-02').slice(0, 10), baleNo, '9043-B', '9', 'Feb26',
  o.thans || 1, `available @ ${KANO}`, o.to || `available @ ${KANO}`, kind, o.ref || '', 'system', o.current ? 'YES' : '',
];
// The bale history as the sales wrote it: every sale logged under 6147.
const HISTORY = () => [
  move('6147', 'receive', { thans: 5 }),
  move('6148', 'receive', { thans: 5, current: true }),
  move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer One' }),
  move('6147', 'sale', { at: '2026-07-13T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('6147', 'sale', { at: '2026-08-06T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('6147', 'sale', { at: '2026-08-18T10:00:00.000Z', to: `sold @ ${KANO}`, ref: 'Buyer Two', current: true }),
];

const sheets = createFakeSheets({
  Inventory: [INV_HEADER, ...PAIR()],
  BaleMovements: [MOVE_HEADER, ...HISTORY()],
  ApprovalQueue: [QUEUE_HEADER],
  AuditLog: [AUDIT_HEADER],
  Settings: [['key', 'value']],
});
installFakeSheets(sheets);
let intentCalls = 0;
installFakeIntent(() => { intentCalls += 1; return { action: 'unknown', confidence: 0 }; });
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
S('utils/typedRouter').forceMode('0');
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const settingsRepository = S('repositories/settingsRepository');
const adminNotice = S('services/adminNotice');
let ridN = 0;
S('utils/idGenerator').requestId = () => { ridN += 1; return `4f72aaaa-0000-4000-8000-${String(ridN).padStart(12, '0')}`; };
S('services/usageTracker').track = () => {};

const PEOPLE = [
  { user_id: KRISHNA, name: 'Krishna', role: 'admin', status: 'active' },
  { user_id: MUSA, name: 'Musa', role: 'admin', status: 'active' },
  { user_id: OFFICE, name: 'Office', role: 'admin', status: 'active' },
  { user_id: ABDUL, name: 'Abdul', role: 'employee', status: 'active', department: 'Dispatch', warehouses: [KANO] },
];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });

function seed({ inventory = PAIR(), queue = [] } = {}) {
  sheets._store.set('Inventory', [INV_HEADER, ...inventory]);
  sheets._store.set('BaleMovements', [MOVE_HEADER, ...HISTORY()]);
  sheets._store.set('ApprovalQueue', [QUEUE_HEADER, ...queue]);
  inventoryRepository.invalidateCache();
}

/* ── 4. reading what the bot sent ───────────────────────────────────────── */
const bot = telegramMarkdown.strict(createFakeBot());
adminNotice.bind(bot);
for (const m of ['sendMessage', 'sendPhoto', 'sendDocument']) {
  const orig = bot[m].bind(bot);
  bot[m] = async (...args) => { const r = await orig(...args); bot.calls[bot.calls.length - 1].sentId = r && r.message_id; return r; };
}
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
const strip = (m) => ({ text: m.text, buttons: m.buttons.map((r) => r.map((b) => b.text)), mode: m.mode, method: m.method });
const CARDS = {};
function die(what) { process.stderr.write(`capture: ${what}\n`); process.exit(2); }
function keep(name, m) {
  if (!m || !m.text) die(`${name}: nothing to keep`);
  const chk = m.mode === 'Markdown' ? telegramMarkdown.check(m.text) : { ok: true };
  if (!chk.ok) die(`${name}: Telegram would refuse this card (${chk.why})`);
  CARDS[name] = strip(m);
  return m;
}
const tapData = async (uid, data, msgId) => {
  tick();
  await controller.handleCallbackQuery(bot, { id: `cq${bot.calls.length}`, data, from: { id: uid, first_name: uid }, message: { chat: { id: uid }, message_id: msgId || last(uid).id || 5 } });
};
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
  await controller.handleFileMessage(bot, { message_id: bot.calls.length, chat: { id: uid, type: 'private' }, from: { id: uid, first_name: uid },
    photo: [{ file_id: `${fileId}-s`, file_unique_id: `${fileId}-us` }, { file_id: fileId, file_unique_id: `U-${fileId}` }] });
}
const queue = () => sheets._store.get('ApprovalQueue').slice(1);
const colA = () => sheets._store.get('Inventory').slice(1).map((r) => String(r[0]));

const invRows = () => sheets._store.get('Inventory').slice(1).map((r) => r.map((x) => String(x)));

/* ── 5. the worked example ──────────────────────────────────────────────── */
const out = {};
async function run() {
  seed();
  // 1 · open Edit Bale and type the two numbers, the bale the sale was entered on first
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, 'act:edit_bale');
  keep('entry', last(KRISHNA));
  out.typed = '6147 to 6148';
  await say(KRISHNA, out.typed);
  keep('moveOpen', last(KRISHNA));
  if (queue().length !== 0) die('typing the pair raised a request');
  // 2 · one photo of 6147, still packed
  await photo(KRISHNA, 'PH-6147');
  keep('afterPhoto', last(KRISHNA));
  // 3 · Send for approval
  let m0 = mark();
  await tap(KRISHNA, /Send for approval/);
  keep('submitted', last(KRISHNA));
  if (queue().length !== 1) die(`expected one request, got ${queue().length}`);
  out.requestCount = queue().length;
  out.requestAction = JSON.parse(queue()[0][2]).action;
  const toMusa = said(MUSA, m0);
  const pics = toMusa.filter((x) => ['sendPhoto', 'sendDocument'].includes(x.method));
  if (pics.length !== 1) die(`Musa should receive one picture, got ${pics.length}`);
  keep('musaPhoto', pics[0]);
  const approvalCard = toMusa.filter((x) => x.method === 'sendMessage' && /Approval required/.test(x.text)).pop();
  keep('musaCard', approvalCard);
  const toKrishna = said(KRISHNA, m0);
  out.askerGotCard = toKrishna.some((x) => /Approval required/.test(x.text))
    || toKrishna.some((x) => x.buttons.flat().some((b) => /^approve:/.test(b.data)));
  out.colABefore = colA();
  const before = invRows();
  // 4 · another admin approves
  m0 = mark();
  await tap(MUSA, /Approve/, { on: approvalCard });
  out.colAAfter = colA();
  out.status = queue()[0][4];
  const after = invRows();
  // every changed cell, as [row, column]
  out.changedCells = [];
  for (let r = 0; r < Math.max(before.length, after.length); r += 1) {
    const a = before[r] || [];
    const b = after[r] || [];
    for (let c = 0; c < Math.max(a.length, b.length); c += 1) {
      if (String(a[c] == null ? '' : a[c]) !== String(b[c] == null ? '' : b[c])) out.changedCells.push([r, INV_HEADER[c] || String(c)]);
    }
  }
  out.rowsBefore = before.map((r) => [r[0], r[5], r[7]]);
  out.rowsAfter = after.map((r) => [r[0], r[5], r[7]]);
  out.updatedAtColumn = INV_HEADER[UPDATED_AT];
  const one = (uid, what) => {
    const s = said(uid, m0).filter((x) => x.method === 'sendMessage');
    if (s.length !== 1) die(`${what}: expected one message to ${uid}, got ${s.length}: ${JSON.stringify(s.map((x) => x.text))}`);
    return s[0];
  };
  keep('approverReply', one(MUSA, 'approver'));
  keep('askerClosing', one(KRISHNA, 'asker'));
  keep('officeNotice', one(OFFICE, 'third admin'));
  keep('storeLine', one(ABDUL, 'store'));
  out.buyers = BUYERS;

  // 5 · refusal: than 5 of 6147 sits in Lagos
  seed({ inventory: PAIR({ w5: 'Lagos' }) });
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, 'act:edit_bale');
  await say(KRISHNA, out.typed);
  keep('refuseStores', last(KRISHNA));
  if (queue().length !== 0) die('the refusal raised a request');
}

(async () => {
  await run();
  out.cards = CARDS;
  out.intentCalls = intentCalls;
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`capture failed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
