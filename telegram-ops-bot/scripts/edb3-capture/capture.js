'use strict';

/**
 * EDB-3 GUIDE — the cards the one-page admins' guide "Switching two bales"
 * shows, captured from the bot's REAL code.
 *
 * Run (from telegram-ops-bot/):
 *   node scripts/edb3-capture/capture.js > switch.json
 *
 * Used by scripts/build-bale-switch-guide.py (docs/EDB-3_BALE_SWITCH_GUIDE.pdf).
 *
 * The worked example (spec specs/EDB-3_BALE_SWITCH.md, sections 3 and 4):
 * at Kano office, container Dec26, the record lists under 759 what is really
 * in bale 756 and the other way round. Krishna (admin) opens ✏️ Edit Bale,
 * types `759 to 756`, sends a photo of each bale, taps ✅ Send for approval;
 * Musa (admin) approves; Office (admin) is told; Abdul (dispatch at Kano
 * office) gets the one line for the store. Then two refusals: a than of 756
 * was sold; a waiting sale names bale 756.
 *
 * Prints ONE JSON document on stdout. Every log line goes to stderr.
 *
 * What is real: the controller (handleMessage / handleCallbackQuery /
 * handleFileMessage), editBaleFlow, baleSwitch, baleEditService, the approval
 * gate, approvalEvents, inventoryService's executor, the repositories over
 * the fake sheets. What is faked, exactly as the project's own
 * characterization tests fake it (test/characterization/editBaleSwitch.test.js,
 * baleSwitchAfterSend.test.js): the Sheets client (test/helpers/fakeSheets),
 * the Telegram bot (test/helpers/fakeBot, strict about Markdown), the intent
 * parser (never reached), the Users list, the clock (Tuesday 15-Dec-2026,
 * 10:00 Lagos) and random ids. Nothing in the repository is written. Every
 * person and bale is made up.
 */

/* ── 0. stdout is for the JSON only ─────────────────────────────────────── */
const util = require('util');
const toErr = (...a) => { process.stderr.write(`${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 3 }))).join(' ')}\n`); };
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr; console.debug = toErr;

/* ── 1. fixed clock: Tuesday 15-Dec-2026, 10:00 Lagos (UTC+1, no DST) ───── */
const RealDate = Date;
let NOW = RealDate.UTC(2026, 11, 15, 9, 0, 0);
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
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];

const KANO = 'Kano office';
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1', '', '9059', o.shade, String(than), String(yards), o.status || 'available', KANO, '1450', '2026-12-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-12-01T08:00:00.000Z', 'fabric', `BAL-20261201-${pkg}-${than}`,
  '2026-12-01', 'GRN-7', '', 'Dec26', '',
];
const bale = (pkg, lengths, o) => lengths.map((y, i) => inv(pkg, i + 1, y, o));
// The record lists 5 thans of shade 7 under 759 and 6 thans of shade 4 under 756.
const PAIR = () => [...bale('759', [30, 30, 30, 30, 30], { shade: '7' }), ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' })];

const sheets = createFakeSheets({
  Inventory: [INV_HEADER, ...PAIR()],
  BaleMovements: [MOVE_HEADER],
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
  sheets._store.set('BaleMovements', [MOVE_HEADER]);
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

/* ── 5. the worked example ──────────────────────────────────────────────── */
const out = {};
async function run() {
  seed();
  // 1 · open Edit Bale and type the other bale's number
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, 'act:edit_bale');
  keep('entry', last(KRISHNA));
  await say(KRISHNA, '759 to 756');
  keep('switchOpen', last(KRISHNA));
  out.typed = '759 to 756';
  // 2 · one photo per bale
  await photo(KRISHNA, 'PH-759');
  keep('afterPhoto1', last(KRISHNA));
  await photo(KRISHNA, 'PH-756');
  keep('afterPhoto2', last(KRISHNA));
  // 3 · Send for approval
  let m0 = mark();
  await tap(KRISHNA, /Send for approval/);
  keep('submitted', last(KRISHNA));
  if (queue().length !== 1) die(`expected one request, got ${queue().length}`);
  out.requestAction = JSON.parse(queue()[0][2]).action;
  const toMusa = said(MUSA, m0);
  const pics = toMusa.filter((x) => ['sendPhoto', 'sendDocument'].includes(x.method));
  if (pics.length !== 2) die(`Musa should receive two pictures, got ${pics.length}`);
  keep('musaPhoto1', pics[0]);
  keep('musaPhoto2', pics[1]);
  const approvalCard = toMusa.filter((x) => x.method === 'sendMessage' && /Approval required/.test(x.text)).pop();
  keep('musaCard', approvalCard);
  out.askerGotCard = said(KRISHNA, m0).some((x) => /Approval required/.test(x.text));
  out.colABefore = colA();
  // 4 · another admin approves
  m0 = mark();
  await tap(MUSA, /Approve/, { on: approvalCard });
  out.colAAfter = colA();
  out.status = queue()[0][4];
  const one = (uid, what) => {
    const s = said(uid, m0).filter((x) => x.method === 'sendMessage');
    if (s.length !== 1) die(`${what}: expected one message to ${uid}, got ${s.length}: ${JSON.stringify(s.map((x) => x.text))}`);
    return s[0];
  };
  keep('approverReply', one(MUSA, 'approver'));
  keep('askerClosing', one(KRISHNA, 'asker'));
  keep('officeNotice', one(OFFICE, 'third admin'));
  keep('storeLine', one(ABDUL, 'store'));

  // 5 · refusal: a than of 756 was sold
  seed({
    inventory: PAIR().map((r) => (r[0] === '756' && r[5] === '3'
      ? inv('756', 3, 30, { shade: '4', status: 'sold', soldTo: 'Sample Buyer Ltd', soldDate: '2026-12-05' }) : r)),
  });
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, 'act:edit_bale');
  await say(KRISHNA, '759 to 756');
  keep('refuseSold', last(KRISHNA));

  // 6 · refusal: a waiting sale names bale 756
  const sale = { action: 'sale_bundle', items: [{ packageNo: '756', warehouse: KANO }] };
  seed({ queue: [['9b31cccc-0000-4000-8000-000000000001', ABDUL, JSON.stringify(sale), 'x', 'pending', '2026-12-15T08:00:00.000Z', '', '']] });
  sessionStore.clear(KRISHNA);
  await tapData(KRISHNA, 'act:edit_bale');
  await say(KRISHNA, '759 to 756');
  keep('refuseWaiting', last(KRISHNA));
}

(async () => {
  await run();
  out.cards = CARDS;
  out.intentCalls = intentCalls;
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`capture failed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
