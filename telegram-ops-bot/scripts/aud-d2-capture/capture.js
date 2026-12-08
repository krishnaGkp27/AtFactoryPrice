'use strict';

/**
 * AUD-D2 DEPLOY NOTE — the cards the one-page note shows, captured from the
 * bot's REAL code.
 *
 * Run (from telegram-ops-bot/):
 *   node scripts/aud-d2-capture/capture.js > aud-d2.json
 *
 * Scenes (one process, one workbook, in this order):
 *   lagos   Abdul sends one AUDIT batch for IDUMOTA (a sealed design one bale
 *           short, a design with loose thans, a bale opened since the last
 *           count, one design that matches). The admins' delta card as it
 *           ARRIVES, its chip, and what the auditor is told.
 *   kano    The same for Kano office: the card still arrives in thans.
 *   switch  Krishna opens the store, taps the admins' row, asks to change
 *           IDUMOTA to thans. Musa is sent the request. Krishna's own Approve
 *           is refused. Musa approves: the Settings row, the notice.
 *   after   The next IDUMOTA audit (a design not counted yet today, and a
 *           count that matches the book) arrives in thans.
 *   back    Musa asks IDUMOTA back to bales, Krishna approves: the same
 *           Settings row says bales.
 *
 * Prints ONE JSON document on stdout. Every log line goes to stderr.
 *
 * What is real: the controller (handleMessage / handleCallbackQuery), the
 * audit flow, auditUnit, auditDeltaViews, the approval gate, approvalEvents,
 * the executor, every repository.
 * What is faked: the Sheets client (in-memory rows: the project's own
 * test/helpers/fakeSheets), the Telegram bot (the project's own recording
 * test/helpers/fakeBot), the intent parser (never reached), the clock
 * (08-Dec-2026, Lagos) and the random ids. Nothing in the repository is
 * written. The stock, the people and the counts are made up.
 */

/* ── 0. stdout is for the JSON only ─────────────────────────────────────── */
const util = require('util');
const toErr = (...a) => { process.stderr.write(`${a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: 3 }))).join(' ')}\n`); };
console.log = toErr; console.info = toErr; console.warn = toErr; console.error = toErr; console.debug = toErr;

/* ── 1. fixed clock: 08-Dec-2026, 10:00 Lagos (UTC+1, no DST) ───────────── */
const RealDate = Date;
let NOW = RealDate.UTC(2026, 11, 8, 9, 0, 0);
class FixedDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(NOW); else super(...args); }
  static now() { return NOW; }
}
global.Date = FixedDate;
const tick = (seconds = 60) => { NOW += seconds * 1000; };

/* ── 2. deterministic ids ───────────────────────────────────────────────── */
const crypto = require('crypto');
const FIXED_UUIDS = ['4f72a9c5-2b4d-4f86-a1c0-5d9e8b7f6a24'];
let uuidN = 0;
crypto.randomUUID = () => {
  const u = FIXED_UUIDS[uuidN] || `00000000-0000-4000-8000-${String(uuidN).padStart(12, '0')}`;
  uuidN += 1;
  return u;
};

/* ── 3. the cast, as environment (BEFORE the harness is required) ───────── */
process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242';
process.env.WAREHOUSE_AUDIT_ENABLED = 'true';
const KRISHNA = '777';
const MUSA = '888';
const OFFICE = '999';
const ABDUL = '4242';

const path = require('path');
const BOT_ROOT = process.env.BOT_ROOT || path.join(__dirname, '..', '..');
const H = (p) => require(path.join(BOT_ROOT, 'test', 'helpers', p));
const { createFakeBot } = H('fakeBot');
const { createFakeSheets } = H('fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = H('controllerHarness');
const { cb } = H('charFixture');

/* ── 4. the workbook (made up) ──────────────────────────────────────────── */
const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const invRow = (pkg, design, than, wh, status = 'available') => {
  const r = new Array(23).fill('');
  r[0] = String(pkg); r[3] = design; r[4] = '1'; r[5] = String(than); r[6] = '30';
  r[7] = status; r[8] = wh;
  return r;
};
/** `n` sealed bales of 5 thans each, numbered from `first`. */
const sealed = (first, n, design, wh) => Array.from({ length: n }, (_, b) =>
  Array.from({ length: 5 }, (_, t) => invRow(first + b, design, t + 1, wh))).flat();
/** One opened bale: `loose` thans still on the shelf, the rest sold. */
const opened = (pkg, design, loose, wh) => Array.from({ length: 5 }, (_, t) =>
  invRow(pkg, design, t + 1, wh, t < loose ? 'available' : 'sold'));

const seed = {
  Inventory: [
    INV_HEADER,
    // IDUMOTA (Lagos)
    ...sealed(1001, 10, '9060', 'IDUMOTA'),                                   // 10 sealed bales
    ...sealed(2001, 12, '9045', 'IDUMOTA'),                                   // 12 sealed bales
    ...sealed(3001, 6, '44200', 'IDUMOTA'), ...opened(3090, '44200', 4, 'IDUMOTA'), // 6 sealed + 4 loose thans
    ...sealed(4001, 3, '9121', 'IDUMOTA'),                                    // 3 sealed bales
    ...sealed(4101, 2, '9122', 'IDUMOTA'),                                    // 2 sealed bales, not counted in the first batch
    // Kano office
    ...sealed(5001, 2, '9060', 'Kano office'), ...opened(5090, '9060', 3, 'Kano office'),
  ],
  Settings: [['Key', 'Value', 'UpdatedAt']],
  StockTakes: [[
    'stocktake_id', 'location', 'warehouse', 'design',
    'sheet_bales', 'sheet_bundles', 'sheet_yards', 'result', 'auditor',
    'audited_at', 'counted_bales', 'counted_bundles', 'note',
  ]],
  AuditLog: [['timestamp', 'action', 'details', 'user']],
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status'],
    [KRISHNA, 'Krishna', 'admin', '', '', 'active'], [MUSA, 'Musa', 'admin', '', '', 'active'],
    [OFFICE, 'Office', 'admin', '', '', 'active'], [ABDUL, 'Abdul', 'employee', '', '', 'active']],
};

const sheets = createFakeSheets(seed);
installFakeSheets(sheets);
let intentCalls = 0;
installFakeIntent(() => { intentCalls += 1; return { action: 'unknown', confidence: 0 }; });
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));

/* ── 5. reading what the bot sent ───────────────────────────────────────── */
const kbOf = (opts) => ((opts && opts.reply_markup && opts.reply_markup.inline_keyboard) || [])
  .map((row) => row.map((b) => ({ text: b.text, data: b.callback_data || '' })));
/** Everything the bot sent or redrew in one chat, oldest first. */
function said(bot, uid) {
  return bot.calls
    .filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(uid))
      || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === String(uid)))
    .map((c) => ({ text: String(c.args.text || ''), buttons: kbOf(c.args.opts), mode: (c.args.opts && c.args.opts.parse_mode) || '' }));
}
const last = (bot, uid) => said(bot, uid).pop() || { text: '', buttons: [], mode: '' };
const toasts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '').filter(Boolean);
const flat = (card) => card.buttons.flat();
const labels = (card) => card.buttons.map((row) => row.map((b) => b.text));
const strip = (card) => ({ text: card.text, buttons: labels(card), mode: card.mode });
function need(value, what) {
  if (!value) { process.stderr.write(`capture: ${what} was not found\n`); process.exit(2); }
  return value;
}
/** Settings rows that are a store's audit unit: [[key, value], …]. */
const unitRows = () => (sheets._store.get('Settings') || []).slice(1)
  .filter((r) => /^audit_unit\./i.test(String(r[0] || '')))
  .map((r) => [String(r[0]), String(r[1]).replace(/^'/, '')]);
/** The action names of the AuditLog lines written so far. */
const auditActions = () => (sheets._store.get('AuditLog') || []).slice(1).map((r) => String(r[1] || ''));
const sheetShape = () => Object.fromEntries([...sheets._store.entries()].map(([name, rows]) => [name, (rows[0] || []).length]));

/** Walk 🔍 Warehouse Audit → the city → the store; the label of the admins' row there. */
async function rowOf(bot, uid, city, store) {
  sessionStore.clear(uid);
  await controller.handleCallbackQuery(bot, cb('act:warehouse_audit', uid));
  const loc = need(flat(last(bot, uid)).find((b) => /^wai:loc:/.test(b.data) && b.text.includes(city)), `the ${city} chip`);
  await controller.handleCallbackQuery(bot, cb(loc.data, uid));
  // A city with one store opens that store at once (one option is navigation): no store chip then.
  const wh = flat(last(bot, uid)).find((b) => /^wai:wh:/.test(b.data) && b.text === `🏬 ${store}`);
  if (wh) await controller.handleCallbackQuery(bot, cb(wh.data, uid));
  need(last(bot, uid).text.includes(store), `the ${store} screen`);
  return need(flat(last(bot, uid)).find((b) => b.data === 'wai:au'), `the admins' row for ${store}`).text;
}

/** One AUDIT batch from Abdul: the admins' card, its chip, the auditor's reply. */
async function audit(store, lines) {
  const bot = createFakeBot();
  adminNotice.bind(bot);
  sessionStore.clear(ABDUL);
  tick();
  await controller.handleMessage(bot, { from: { id: ABDUL }, chat: { id: ABDUL }, text: `AUDIT ${store}\n${lines.join('\n')}` });
  const card = need(said(bot, KRISHNA).find((m) => /Audit delta/.test(m.text)), `the admins' delta card for ${store}`);
  for (const uid of [MUSA, OFFICE]) need(said(bot, uid).some((m) => m.text === card.text), `the same card on admin ${uid}'s phone`);
  if (said(bot, ABDUL).some((m) => /Audit delta|book \d/.test(m.text))) { process.stderr.write('capture: the auditor was shown book figures\n'); process.exit(2); }
  return { sent: `AUDIT ${store}\n${lines.join('\n')}`, card: strip(card), auditor: said(bot, ABDUL).map((m) => m.text) };
}

(async () => {
  const out = { date: '08-Dec-2026', cast: { asker: 'Krishna', approver: 'Musa', third: 'Office', auditor: 'Abdul' } };
  out.shapeBefore = sheetShape();

  /* lagos + kano: the arriving card */
  out.lagos = await audit('IDUMOTA', ['9045 = 11+4', '9060 = 9', '44200 = 6+6', '9121 = 3']);
  out.kano = await audit('Kano office', ['9060 = 2+2']);

  /* switch */
  const bot = createFakeBot();
  adminNotice.bind(bot);
  tick();
  out.kanoRow = await rowOf(createFakeBot(), KRISHNA, 'Kano', 'Kano office');
  out.row = await rowOf(bot, KRISHNA, 'Lagos', 'IDUMOTA');

  // An employee's store screen has no such row.
  const empBot = createFakeBot();
  sessionStore.clear(ABDUL);
  await controller.handleCallbackQuery(empBot, cb('act:warehouse_audit', ABDUL));
  const eLoc = flat(last(empBot, ABDUL)).find((b) => /^wai:loc:/.test(b.data) && /Lagos/.test(b.text));
  if (eLoc) await controller.handleCallbackQuery(empBot, cb(eLoc.data, ABDUL));
  const eWh = flat(last(empBot, ABDUL)).find((b) => /^wai:wh:/.test(b.data) && b.text === '🏬 IDUMOTA');
  if (eWh) await controller.handleCallbackQuery(empBot, cb(eWh.data, ABDUL));
  out.employeeHasRow = said(empBot, ABDUL).some((m) => flat(m).some((b) => b.data === 'wai:au' || /Audit report/.test(b.text)));
  sessionStore.clear(ABDUL);

  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  out.unitCard = strip(last(bot, KRISHNA));
  const ask = need(flat(last(bot, KRISHNA)).find((b) => /^wai:auask:/.test(b.data)), 'the Ask button');
  out.rowsBeforeAsk = unitRows();
  tick();
  const logBeforeAsk = auditActions().length;
  await controller.handleCallbackQuery(bot, cb(ask.data, KRISHNA));
  out.askerCard = strip(last(bot, KRISHNA));
  out.rowsAfterAsk = unitRows();
  out.logAtAsk = auditActions().slice(logBeforeAsk);
  const pending = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'set_audit_unit');
  if (pending.length !== 1) { process.stderr.write(`capture: ${pending.length} requests after one Ask\n`); process.exit(2); }
  const req = pending[0];
  out.request = strip(need(said(bot, MUSA).find((m) => /Approval required/.test(m.text)), "Musa's approval message"));
  out.requestMode = need(said(bot, MUSA).find((m) => /Approval required/.test(m.text)), 'x').mode;
  out.thirdGotRequest = said(bot, OFFICE).some((m) => /Approval required/.test(m.text));
  out.askerGotRequest = said(bot, KRISHNA).some((m) => /Approval required/.test(m.text));

  // The asker's own Approve is refused; nothing is written.
  const toastsBefore = toasts(bot).length;
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, KRISHNA, 60));
  out.ownApprove = { toast: toasts(bot).slice(toastsBefore).join(' | '), status: (await approvalQueueRepository.getByRequestId(req.requestId)).status, rows: unitRows() };

  // A different admin approves.
  tick();
  const musaBefore = said(bot, MUSA).length;
  const krishnaBefore = said(bot, KRISHNA).length;
  const officeBefore = said(bot, OFFICE).length;
  const logBeforeApprove = auditActions().length;
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 61));
  out.approved = {
    status: (await approvalQueueRepository.getByRequestId(req.requestId)).status,
    rows: unitRows(),
    log: auditActions().slice(logBeforeApprove),
    approver: said(bot, MUSA).slice(musaBefore).map((m) => m.text),
    asker: said(bot, KRISHNA).slice(krishnaBefore).map((m) => m.text),
    third: said(bot, OFFICE).slice(officeBefore).map((m) => m.text),
  };
  out.shapeAfter = sheetShape();
  sessionStore.clear(KRISHNA);

  /* after: the next audit of the store, and its row on the store screen */
  out.after = await audit('IDUMOTA', ['9122 = 2']);
  out.rowAfter = await rowOf(createFakeBot(), KRISHNA, 'Lagos', 'IDUMOTA');
  sessionStore.clear(KRISHNA);

  /* back: the other admin asks it back to bales, the first one approves */
  const bot2 = createFakeBot();
  adminNotice.bind(bot2);
  tick();
  await rowOf(bot2, MUSA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot2, cb('wai:au', MUSA));
  out.unitCardAfter = strip(last(bot2, MUSA));
  const askBack = need(flat(last(bot2, MUSA)).find((b) => /^wai:auask:b:/.test(b.data)), 'the Ask-back button');
  await controller.handleCallbackQuery(bot2, cb(askBack.data, MUSA));
  const pendingBack = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'set_audit_unit');
  if (pendingBack.length !== 1) { process.stderr.write(`capture: ${pendingBack.length} requests after the Ask back\n`); process.exit(2); }
  tick();
  await controller.handleCallbackQuery(bot2, cb(`approve:${pendingBack[0].requestId}`, KRISHNA, 62));
  out.back = { status: (await approvalQueueRepository.getByRequestId(pendingBack[0].requestId)).status, rows: unitRows() };
  sessionStore.clear(MUSA);
  out.rowBack = await rowOf(createFakeBot(), KRISHNA, 'Lagos', 'IDUMOTA');
  sessionStore.clear(KRISHNA);

  out.intentCalls = intentCalls;
  process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
  process.exit(0);
})().catch((e) => { process.stderr.write(`capture failed: ${e && e.stack ? e.stack : e}\n`); process.exit(1); });
