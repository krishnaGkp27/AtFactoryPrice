'use strict';

/**
 * EDB-4 — the owner's route, end to end on the REAL code over fake sheets,
 * with transfers in complete bales and loose thans switched ON (TRF-26):
 *
 *   Step 1. 6147 has four thans sold at Kano office and than 5 on the shelf
 *           at Lagos: "6147 to 6148" is refused, nothing is raised.
 *   Step 2. Than 5 comes back from Lagos to Kano office as ONE loose than
 *           through the real transfer door (raise, load, admin approval of the
 *           dispatch, receipt report, admin confirmation). While it is open
 *           the correction is refused.
 *   Step 3. "6147 to 6148" opens the card the owner signed off (spec section
 *           13), photo, Send, a second admin approves: only column A (and the
 *           updated-at stamp) of the eight paired rows changes.
 *   Step 4. 6147, now whole, goes Kano office → Lagos as ONE complete bale.
 *
 * After each step: the bale cards of 6147 and 6148 and the 16 Data Health
 * checks. Also: the Step 4 dispatch while the correction still waits (both
 * bales held, nothing loads).
 *
 * Nothing here pins a date: transfer references come from the same helper the
 * bot uses (approvalCards.shortTransferRef); the sale days are fixed in the
 * seed. Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), kk Abdul
 * (dispatch, Kano office), ll Yarima (dispatch, Lagos). Made-up buyers: Buyer
 * One, Buyer Two. Offline, zero credentials.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = 'kk,ll';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const md = require('../helpers/telegramMarkdown');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const src = (p) => require(path.join(SRC, p));
const KANO = 'Kano office';
const LAGOS = 'Lagos';

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const CUST_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const cust = (id, name, first) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '2026-01-10', '', '[]', KANO, first];

/** One Inventory row (one than). Design 9043-B, shade 9, container Feb26, one receipt. */
const inv = (pkg, than, o = {}) => [
  pkg, 'ST/1400', '', o.design || '9043-B', o.shade || '9', String(than), '30',
  o.status || 'available', o.wh || KANO, '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', o.container || 'Feb26', '',
];
const sold = (pkg, than, buyer, day) => inv(pkg, than, { status: 'sold', soldTo: buyer, soldDate: day });
/** The start: 6147 thans 1 to 4 sold at Kano office, than 5 on the shelf at Lagos; 6148 whole at Kano office. */
const START = () => [
  sold('6147', 1, 'Buyer One', '2026-02-27'),
  sold('6147', 2, 'Buyer Two', '2026-08-06'),
  sold('6147', 3, 'Buyer Two', '2026-07-13'),
  sold('6147', 4, 'Buyer Two', '2026-08-18'),
  inv('6147', 5, { wh: LAGOS }),
  ...[1, 2, 3, 4, 5].map((k) => inv('6148', k)),
  // another bale of another design, so Lagos is a store with stock of its own
  ...[1, 2, 3, 4, 5].map((k) => inv('900', k, { wh: LAGOS, design: '9006', shade: '3', container: 'Jul26', uid: `BAL-X-900-${k}` })),
];
const move = (at, baleNo, kind, o = {}) => [
  at, at.slice(0, 10), baleNo, '9043-B', '9', 'Feb26', o.thans || 1,
  o.from || `available @ ${KANO}`, o.to || `available @ ${KANO}`, kind, o.ref || '', 'system', o.current ? 'YES' : '',
];
/** The history: received, the four sales, than 5 moved to Lagos on 16-Dec. */
const HISTORY = () => [
  move('2026-02-02T09:00:00.000Z', '6147', 'receive', { thans: 5 }),
  move('2026-02-02T09:00:00.000Z', '6148', 'receive', { thans: 5, current: true }),
  move('2026-02-27T10:00:00.000Z', '6147', 'sale', { to: `sold @ ${KANO}`, ref: 'Buyer One' }),
  move('2026-07-13T10:00:00.000Z', '6147', 'sale', { to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('2026-08-06T10:00:00.000Z', '6147', 'sale', { to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('2026-08-18T10:00:00.000Z', '6147', 'sale', { to: `sold @ ${KANO}`, ref: 'Buyer Two' }),
  move('2026-12-16T09:00:00.000Z', '6147', 'dispatch', { to: `in_transit @ ${LAGOS}`, ref: 'TR-20261216-001' }),
  move('2026-12-16T15:00:00.000Z', '6147', 'receive', { from: `in_transit @ ${KANO}`, to: `available @ ${LAGOS}`, ref: 'TR-20261216-001', current: true }),
];

const PEOPLE = [
  { user_id: '777', name: 'Krishna', role: 'admin', status: 'active', warehouses: [] },
  { user_id: '888', name: 'Musa', role: 'admin', status: 'active', warehouses: [] },
  { user_id: '999', name: 'Office', role: 'admin', status: 'active', warehouses: [] },
  { user_id: 'kk', name: 'Abdul', role: 'employee', status: 'active', department: 'Dispatch', warehouses: [KANO] },
  { user_id: 'll', name: 'Yarima', role: 'employee', status: 'active', department: 'Dispatch', warehouses: [LAGOS] },
];
const SETTINGS = { TRANSFER_RECEIPT_REVIEW: '1' };

let fake;
let restore;
function world() {
  if (restore) restore();
  fake = createFakeSheets({
    Inventory: [INV_HEADER, ...START()],
    BaleMovements: [MOVE_HEADER, ...HISTORY()],
    ApprovalQueue: [QUEUE_HEADER],
    AuditLog: [['Timestamp', 'EventType', 'Payload', 'User']],
    Settings: [['key', 'value']],
    Customers: [CUST_HEADER, cust('c1', 'Buyer One', '2026-02-27'), cust('c2', 'Buyer Two', '2026-07-13')],
    Transactions: [['timestamp', 'user', 'action', 'packageNo', 'thanNo', 'yards', 'customer', 'warehouse', 'status', 'saleRefId']],
  });
  restore = installFakeSheets(fake);
  src('repositories/inventoryRepository').invalidateCache();
  for (const u of PEOPLE) src('utils/sessionStore').clear(u.user_id);
  src('flows/transferFlow')._internals.looseThans.force(true);
}
world();
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = src('utils/sessionStore');
const inventoryRepository = src('repositories/inventoryRepository');
const movesRepo = src('repositories/baleMovementsRepository');
const approvalQueueRepository = src('repositories/approvalQueueRepository');
const usersRepository = src('repositories/usersRepository');
const settingsRepository = src('repositories/settingsRepository');
const adminNotice = src('services/adminNotice');
const sentinel = src('services/consistencySentinel');
const transferFlow = src('flows/transferFlow');
const { shortTransferRef, shortRequestRef } = src('services/approvalCards');

usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;
usersRepository.findByDepartment = async (d) => PEOPLE.filter((u) => String(u.department || '').toLowerCase() === String(d).toLowerCase());
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });
src('repositories/customersRepository').getAll = async () => [
  { customer_id: 'c1', name: 'Buyer One', status: 'Active', aliases: [], stores: [KANO], first_sale_at: '2026-02-27' },
  { customer_id: 'c2', name: 'Buyer Two', status: 'Active', aliases: [], stores: [KANO], first_sale_at: '2026-07-13' },
];
src('utils/telegramFiles').downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
src('services/vision/driveBackup').archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });
src('services/usageTracker').track = () => {};

test.afterEach(() => { adminNotice.bind(null); });
test.after(() => { transferFlow._internals.looseThans.force(null); if (restore) restore(); });

/* ── the bot, taps, words ────────────────────────────────────────────── */

/** A bot that refuses what Telegram refuses and remembers the id of every message it sent. */
function newBot() {
  const b = createFakeBot();
  for (const m of ['sendMessage', 'sendPhoto', 'sendDocument']) {
    const orig = b[m].bind(b);
    b[m] = async (...a) => { const res = await orig(...a); b.calls[b.calls.length - 1].mid = res.message_id; return res; };
  }
  const bot = md.strict(b);
  adminNotice.bind(bot);
  return bot;
}
const kb = (c) => ((((c || {}).args || {}).opts || {}).reply_markup || {}).inline_keyboard || [];
const inChat = (c, uid) => String(c.args.chatId) === String(uid) || String((c.args.opts || {}).chat_id) === String(uid);
function screen(bot, uid) {
  const mine = bot.calls.filter((c) => ['editMessageText', 'sendMessage', 'sendPhoto'].includes(c.method) && inChat(c, uid));
  return mine[mine.length - 1];
}
const shown = (c) => md.parse((c && c.args && c.args.text) || '').text;
const labels = (c) => kb(c).map((r) => r.map((b) => b.text));
/** Tap the button whose label matches `re`: on the last screen in uid's chat, or (any) on the newest message that carries one. */
async function tap(bot, uid, re, { any = false } = {}) {
  const calls = any ? bot.calls.filter((c) => kb(c).length && inChat(c, uid)) : [screen(bot, uid)];
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const b = kb(calls[i]).flat().find((x) => re.test(x.text));
    if (b) {
      const mid = calls[i].method === 'editMessageText' ? (calls[i].args.opts || {}).message_id : (calls[i].mid || 5);
      await controller.handleCallbackQuery(bot, cb(b.callback_data, uid, mid));
      return b;
    }
  }
  throw new Error(`no button ${re} for ${uid}; last screen:\n${shown(screen(bot, uid))}`);
}
const say = (bot, uid, text) => controller.handleMessage(bot, { from: { id: uid, first_name: uid }, chat: { id: uid }, text });
const photo = (bot, uid, id) => controller.handleFileMessage(bot, {
  from: { id: uid, first_name: uid }, chat: { id: uid }, photo: [{ file_id: `${id}_s`, file_unique_id: `${id}_us` }, { file_id: id, file_unique_id: `${id}_u` }],
});
const textsTo = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.text);

/* ── what is checked after each step ─────────────────────────────────── */

const invRows = () => fake._store.get('Inventory').slice(1).map((r) => [...r]);
const colA = () => fake._store.get('Inventory').slice(1).map((r) => String(r[0]));
const moveRows = () => fake._store.get('BaleMovements').slice(1).map((r) => [...r]);
const queueRows = () => fake._store.get('ApprovalQueue').slice(1);
const pairOf = (rows) => rows.filter((r) => ['6147', '6148'].includes(String(r[0])))
  .map((r) => `${r[0]}/${r[5]} ${r[7]} ${r[8]}${r[11] ? ` ${r[11]}` : ''}`);

/** The bale card of `n`, typed by an admin, as a person reads it. */
async function baleCard(bot, n) {
  sessionStore.clear('777');
  inventoryRepository.invalidateCache();
  await say(bot, '777', String(n));
  return shown(screen(bot, '777'));
}
const BALE_CARD = (n, where, thans, foot) => [`📦 Bale ${n}`, 'Design: 9043-B | Shade: 9', ...where, 'Price: 1,450/yd', '', ...thans, '', foot].join('\n');
const KANO_LINE = `Indent: ST/1400 | Warehouse: ${KANO}`;
const SOLD_LINES = [
  '🔴 Than 1: 30 yds → Buyer One (27-Feb-2026)',
  '🔴 Than 2: 30 yds → Buyer Two (06-Aug-2026)',
  '🔴 Than 3: 30 yds → Buyer Two (13-Jul-2026)',
  '🔴 Than 4: 30 yds → Buyer Two (18-Aug-2026)',
];
const CARDS = {
  '6147 two stores': BALE_CARD('6147', ['Indent: ST/1400', 'Stores: Kano office (4 sold) · Lagos (1 on the shelf)'], [
    'Thans (1/5 available):', ...SOLD_LINES.map((l) => `${l} · ${KANO}`), '🟢 Than 5: 30 yds · Lagos',
  ], 'Available: 1 thans, 30 yds | Sold: 4 thans, 120 yds'),
  '6147 on the road to Kano': BALE_CARD('6147', ['Indent: ST/1400', 'Stores: Kano office (4 sold) · on the road to Kano office (1)'], [
    'Thans (0/5 available):', ...SOLD_LINES.map((l) => `${l} · ${KANO}`), '🚚 Than 5: 30 yds · on the road to Kano office',
  ], 'Available: 0 thans, 0 yds | Sold: 4 thans, 120 yds | On the road: 1 thans, 30 yds'),
  '6147 4 sold + 1 Kano': BALE_CARD('6147', [KANO_LINE], ['Thans (1/5 available):', ...SOLD_LINES, '🟢 Than 5: 30 yds'],
    'Available: 1 thans, 30 yds | Sold: 4 thans, 120 yds'),
  '6148 whole Kano': BALE_CARD('6148', [KANO_LINE], ['Thans (5/5 available):', ...[1, 2, 3, 4, 5].map((k) => `🟢 Than ${k}: 30 yds`)],
    'Available: 5 thans, 150 yds | Sold: 0 thans, 0 yds'),
  // After the correction than 5 of 6147 keeps its own row, above the four rows that came from 6148: the card lists thans in row order.
  '6147 whole Kano': BALE_CARD('6147', [KANO_LINE], ['Thans (5/5 available):', ...[5, 1, 2, 3, 4].map((k) => `🟢 Than ${k}: 30 yds`)],
    'Available: 5 thans, 150 yds | Sold: 0 thans, 0 yds'),
  '6148 4 sold + 1 Kano': BALE_CARD('6148', [KANO_LINE], ['Thans (1/5 available):', ...SOLD_LINES, '🟢 Than 5: 30 yds'],
    'Available: 1 thans, 30 yds | Sold: 4 thans, 120 yds'),
  '6147 on the road to Lagos': BALE_CARD('6147', ['Indent: ST/1400', 'Stores: on the road to Lagos (5)'], [
    'Thans (0/5 available):', ...[5, 1, 2, 3, 4].map((k) => `🚚 Than ${k}: 30 yds · on the road to Lagos`),
  ], 'Available: 0 thans, 0 yds | Sold: 0 thans, 0 yds | On the road: 5 thans, 150 yds'),
  '6147 whole Lagos': BALE_CARD('6147', ['Indent: ST/1400 | Warehouse: Lagos'], ['Thans (5/5 available):', ...[5, 1, 2, 3, 4].map((k) => `🟢 Than ${k}: 30 yds`)],
    'Available: 5 thans, 150 yds | Sold: 0 thans, 0 yds'),
};
async function cardsAre(bot, a, b, what) {
  assert.equal(await baleCard(bot, 6147), CARDS[a], `${what}: the bale card of 6147`);
  assert.equal(await baleCard(bot, 6148), CARDS[b], `${what}: the bale card of 6148`);
}

/** Every one of the 15 nightly checks against the workbook as it is, past the grace window. */
async function dataHealth(now = Date.now() + 60 * 60 * 1000) {
  inventoryRepository.invalidateCache();
  const [inventory, movements, rows] = await Promise.all([
    inventoryRepository.getAll(true), movesRepo.getAllStrict(), approvalQueueRepository.getAllWithRowIndex(),
  ]);
  const pending = rows.filter((q) => String(q.status).toLowerCase() === 'pending');
  const resolved = rows.filter((q) => String(q.status).toLowerCase() !== 'pending');
  const ctx = { inventory, movements, queueRows: rows, pending, resolved, now, removed: new Set() };
  const i = sentinel._internals;
  const checks = {
    C1: i.checkSoldHaveSaleMovements, C2: i.checkReturnsAreApproved, C3: i.checkInTransit, C4: i.checkCurrentFlags,
    C5: i.checkSoldToResolves, C6: i.checkDuplicateLiveNumbers, C7: i.checkRequestIdUniqueness, C8: i.checkPendingSalesAlreadySold,
    C9: i.checkSoldDatesReadable, C10: i.checkUidsUnique, C11: i.checkShadeSpellings, C12: i.checkSwitchesSettled,
    C13: i.checkSwitchRowsOnce, C14: i.checkTransferNumbers, C15: i.checkUnfinishedDispatch,
    C16: i.checkRemovedWarehouseStock, // WH-R1 — no warehouse is removed in this story
  };
  assert.equal(Object.keys(checks).length, sentinel.CHECK_TOTAL, 'Data Health runs 16 checks');
  const out = {};
  for (const [id, run] of Object.entries(checks)) {
    const r = await run(ctx);
    const findings = Array.isArray(r) ? r : r.findings;
    if (findings.length) out[id] = findings;
  }
  return out;
}
async function healthy(what) { assert.deepEqual(await dataHealth(), {}, `${what}: all 16 Data Health checks clean`); }

/* ── the Edit Bale door ──────────────────────────────────────────────── */

const PROMPT = '✏️ Bale 6147 — bale number\nNow: 6147\n\nType the number printed on the bale.';
const TWO_STORES = '6147 has thans in two stores (Kano office, Lagos).\nBoth bales must be wholly in one store.';
const onTheRoad = (id) => `Not possible yet: bale 6147 is on the road (transfer ${shortTransferRef(id)}).\nDo it after the transfer is received.`;
/** Open ✏️ Edit Bale as Krishna and type the pair. */
async function typePair(bot, typed = '6147 to 6148') {
  sessionStore.clear('777');
  inventoryRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await say(bot, '777', typed);
  return screen(bot, '777');
}
/** The pair is refused with `line`: the warning, the prompt under it, nothing raised, no card. */
async function refused(bot, line, what) {
  const before = queueRows().length;
  const c = await typePair(bot);
  assert.equal(shown(c), `⚠️ ${line}\n\n${PROMPT}`, what);
  assert.deepEqual(labels(c), [['⬅ Back to card']], what);
  assert.equal(sessionStore.get('777').step, 'number', what);
  assert.equal(sessionStore.get('777').mv, undefined, `${what}: no correction held`);
  assert.equal(queueRows().length, before, `${what}: nothing raised`);
  assert.ok(!queueRows().some((q) => JSON.parse(q[2]).action === 'move_bale_sales'), `${what}: no correction request`);
}

/** The card the owner signed off (spec section 13), for this seed. */
function card({ have = false } = {}) {
  return [
    '🧾 Sale entered on the wrong bale',
    '🏭 Kano office · 🚢 Feb26',
    '9043-B · Shade 9',
    '',
    'Now',
    '6147 · 4 thans sold · 1 on the shelf',
    '6148 · 5 thans on the shelf · 150 yd',
    '',
    'After',
    '6148 · 4 thans sold · 1 on the shelf',
    '6147 · 5 thans on the shelf · 150 yd',
    '',
    'Sales that move to 6148',
    '1. 27-Feb-2026 · Buyer One · than 1 · 30 yd',
    '2. 06-Aug-2026 · Buyer Two · than 2 · 30 yd',
    '3. 13-Jul-2026 · Buyer Two · than 3 · 30 yd',
    '4. 18-Aug-2026 · Buyer Two · than 4 · 30 yd',
    '',
    'Customers, dates, rates and invoices stay as they are.',
    'Stock totals do not change.',
    '',
    `📷 6147 ${have ? '✅' : '❗'}`,
    ...(have ? [] : ['Send a photo of bale 6147: still packed, with its label.']),
  ].join('\n');
}

/** Krishna types the pair, sends the photo of 6147 and taps Send; returns the waiting request's id. */
async function sendCorrection(bot) {
  const c = await typePair(bot);
  assert.equal(shown(c), card(), 'the card, word for word, with nothing above it');
  assert.deepEqual(labels(c), [['⬅ Back to card', '❌ Cancel']]);
  await photo(bot, '777', 'PH6147');
  assert.equal(shown(screen(bot, '777')), card({ have: true }));
  assert.deepEqual(labels(screen(bot, '777')), [['✅ Send for approval'], ['📷 Replace photo', '❌ Cancel']]);
  await tap(bot, '777', /Send for approval/);
  const req = queueRows().find((q) => JSON.parse(q[2]).action === 'move_bale_sales' && q[4] === 'pending');
  assert.ok(req, 'one correction waits');
  return req[0];
}

/* ── the transfers ───────────────────────────────────────────────────── */

const transferId = (from) => queueRows().filter((q) => {
  const aj = JSON.parse(q[2]);
  return aj.action === 'transfer_stock' && aj.from === from;
}).map((q) => q[0]).pop();
const transferRow = (id) => queueRows().find((q) => q[0] === id);

/**
 * Step 2, through the real door: Krishna raises than 5 of 6147 Lagos → Kano
 * office; Yarima loads its one loose than; Musa approves the dispatch; Abdul
 * reports the receipt; Krishna confirms it. `at(stage, id)` runs at each stop.
 */
async function bringThan5Back(bot, at = async () => {}) {
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:transfer_stock', '777'));
  await tap(bot, '777', /Lagos/);
  assert.deepEqual(labels(screen(bot, '777'))[0], ['9006 (1B)', '9043-B (1t)'], 'Lagos holds one loose than of 9043-B');
  await tap(bot, '777', /^9043-B/);
  await tap(bot, '777', /^9 \(/);
  assert.equal(shown(screen(bot, '777')), '🚚 9043-B · 9\nLagos holds 1t');
  await tap(bot, '777', /Everything/);
  await tap(bot, '777', /Kano office/);
  await tap(bot, '777', /Store stock/);
  await tap(bot, '777', /✅ Send/);
  const id = transferId(LAGOS);
  assert.ok(id, 'the transfer is raised');
  const line = JSON.parse(transferRow(id)[2]).lines;
  assert.deepEqual(line.map((l) => [l.design, l.shade, l.qty, l.thans]), [['9043-B', '9', 0, 1]], 'the order is one loose than');
  await at('requested', id);

  await tap(bot, 'll', /Accept/, { any: true });
  const picker = screen(bot, 'll');
  assert.deepEqual(labels(picker).slice(0, 2), [['⬜ 🧵 All 1 loose than'], ['⬜ 🧵 6147 · 1 than', '➡️']]);
  await tap(bot, 'll', /All 1 loose/);
  assert.equal(shown(screen(bot, 'll')).split('\n').slice(1, 3).join('\n'), ' • 9043-B / Shade 9: 1t\nTotal thans: 1 (1 loose)');
  await tap(bot, 'll', /🚚 Dispatch/);
  await photo(bot, 'll', 'LOAD1');
  assert.equal(JSON.parse(transferRow(id)[2]).stage, 'admin_review', 'a warehouse person\'s load waits for an admin');
  await at('admin_review', id);

  await tap(bot, '888', /Approve dispatch/, { any: true });
  assert.equal(JSON.parse(transferRow(id)[2]).stage, 'in_transit');
  await at('in_transit', id);

  await tap(bot, 'kk', /✅ Received/, { any: true });
  await photo(bot, 'kk', 'RCPT1');
  await at('reported', id);

  await tap(bot, '777', /🛂 Confirm Receipt 1/, { any: true });
  await tap(bot, '777', /✅ Confirm receipt/, { any: true });
  assert.equal(transferRow(id)[4], 'approved', 'received and closed');
  await at('received', id);
  return id;
}

/** Step 4's order, raised by Krishna: one complete bale of 9043-B shade 9, Kano office → Lagos. */
async function orderOneBale(bot) {
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:transfer_stock', '777'));
  await tap(bot, '777', /Kano office/);
  assert.deepEqual(labels(screen(bot, '777'))[0], ['9043-B (1B + 1t)']);
  await tap(bot, '777', /^9043-B/);
  await tap(bot, '777', /^9 \(/);
  assert.equal(shown(screen(bot, '777')), '🚚 9043-B · 9\nKano office holds 1B + 1t\nChosen: 0B + 0t');
  await tap(bot, '777', /^1B$/);
  await tap(bot, '777', /Add to transfer/);
  await tap(bot, '777', /Lagos/);
  await tap(bot, '777', /Store stock/);
  const confirm = shown(screen(bot, '777'));
  // An ordinary order (complete bales only) keeps the words of before TRF-26.
  assert.ok(confirm.startsWith('🚚 Confirm transfer · 1 bale(s)\n\n🧵 9043-B\n • Shade 9 ×1\n\nKano office → Lagos\n'), confirm);
  await tap(bot, '777', /✅ Send/);
  const id = transferId(KANO);
  assert.ok(id);
  assert.equal(JSON.parse(transferRow(id)[2]).lines[0].qty, 1);
  assert.ok(!JSON.parse(transferRow(id)[2]).lines[0].thans, 'no loose than ordered');
  return id;
}

/* ── tests ───────────────────────────────────────────────────────────── */

test('Step 1 · than 5 of 6147 in Lagos: "6147 to 6148" is refused in two sentences, nothing raised; cards and Data Health', async () => {
  world();
  const bot = newBot();
  await healthy('the start');
  await cardsAre(bot, '6147 two stores', '6148 whole Kano', 'the start');
  const before = invRows();
  await refused(bot, TWO_STORES, 'Step 1');
  assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'), 'no card');
  assert.deepEqual(invRows(), before, 'nothing written');
  assert.equal(queueRows().length, 0);
  await healthy('after Step 1');
});

test('Step 2 · than 5 back as ONE loose than: refused at every open stage; after the receipt 6147 reads 4 sold + 1 on the shelf in Kano office', async () => {
  world();
  const bot = newBot();
  const seen = [];
  const id = await bringThan5Back(bot, async (stage, tid) => {
    seen.push(stage);
    await healthy(`Step 2, ${stage}`);
    if (stage === 'requested' || stage === 'admin_review') {
      // Than 5 is still on the shelf in Lagos: the store check answers first.
      await refused(bot, TWO_STORES, `Step 2, ${stage}`);
      await cardsAre(bot, '6147 two stores', '6148 whole Kano', `Step 2, ${stage}`);
    } else if (stage === 'in_transit' || stage === 'reported') {
      // On the road (also while the receipt waits for an admin's confirmation).
      await refused(bot, onTheRoad(tid), `Step 2, ${stage}`);
      await cardsAre(bot, '6147 on the road to Kano', '6148 whole Kano', `Step 2, ${stage}`);
    } else {
      await cardsAre(bot, '6147 4 sold + 1 Kano', '6148 whole Kano', `Step 2, ${stage}`);
    }
  });
  assert.deepEqual(seen, ['requested', 'admin_review', 'in_transit', 'reported', 'received']);
  assert.deepEqual(pairOf(invRows()), [
    '6147/1 sold Kano office Buyer One', '6147/2 sold Kano office Buyer Two', '6147/3 sold Kano office Buyer Two', '6147/4 sold Kano office Buyer Two',
    '6147/5 available Kano office',
    ...[1, 2, 3, 4, 5].map((k) => `6148/${k} available Kano office`),
  ]);
  // The receipt flipped the one loose than by its row id, nothing else.
  const aj = JSON.parse(transferRow(id)[2]);
  assert.equal(aj.unitMode, 'bt');
  assert.deepEqual(aj.baleUids, ['BAL-20260201-6147-5']);
  assert.deepEqual(aj.bales || [], [], 'no complete bale in this transfer');
  assert.deepEqual(moveRows().slice(-2).map((r) => [r[2], r[6], r[7], r[8], r[9], r[10], r[12]]), [
    ['6147', 1, `available @ ${LAGOS}`, `in_transit @ ${KANO}`, 'dispatch', id, ''],
    ['6147', 1, `in_transit @ ${LAGOS}`, `available @ ${KANO}`, 'receive', id, 'YES'],
  ]);
});

test('Step 3 · the card word for word, photo, Send, a second admin approves: only column A and updated-at of the eight paired rows change', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  await cardsAre(bot, '6147 4 sold + 1 Kano', '6148 whole Kano', 'before Step 3');
  const before = invRows();
  const movesBefore = moveRows();
  const RID = await sendCorrection(bot);
  await healthy('Step 3, the correction waits');
  assert.deepEqual(invRows(), before, 'Send writes nothing to stock');

  // Musa approves on his own button.
  const ok = newBot();
  await controller.handleCallbackQuery(ok, cb(`approve:${RID}`, '888'));
  const q = queueRows().find((r) => r[0] === RID);
  assert.equal(q[4], 'approved');
  assert.equal(q[7], 'Musa');

  // Inventory, cell for cell: column A of the eight paired rows exchanged, their
  // updated-at stamped; than 5 of each bale and the Lagos bale untouched.
  const after = invRows();
  assert.equal(after.length, before.length, 'no row added or removed');
  const paired = [0, 1, 2, 3, 5, 6, 7, 8];
  for (let i = 0; i < before.length; i += 1) {
    if (!paired.includes(i)) { assert.deepEqual(after[i], before[i], `row ${i + 2} untouched`); continue; }
    assert.deepEqual(after[i].filter((_, c) => c !== 0 && c !== 15), before[i].filter((_, c) => c !== 0 && c !== 15), `row ${i + 2}: only A and P change`);
    assert.notEqual(after[i][15], before[i][15], `row ${i + 2}: updated-at stamped`);
    assert.ok(!Number.isNaN(Date.parse(after[i][15])));
  }
  assert.deepEqual(colA().slice(0, 10), ['6148', '6148', '6148', '6148', '6147', '6147', '6147', '6147', '6147', '6148']);
  assert.deepEqual(pairOf(after), [
    '6148/1 sold Kano office Buyer One', '6148/2 sold Kano office Buyer Two', '6148/3 sold Kano office Buyer Two', '6148/4 sold Kano office Buyer Two',
    '6147/5 available Kano office',
    ...[1, 2, 3, 4].map((k) => `6147/${k} available Kano office`),
    '6148/5 available Kano office',
  ]);

  // The history: two salemove rows; every earlier Current flag down.
  const moves = moveRows();
  assert.equal(moves.length, movesBefore.length + 2);
  assert.deepEqual(moves.slice(0, movesBefore.length).map((r) => r[12]), movesBefore.map(() => ''), 'the older Current flags come down');
  assert.deepEqual(moves.slice(movesBefore.length).map((r) => r.slice(2)), [
    [6147, '9043-B', 9, 'Feb26', 4, `available @ ${KANO}`, `available @ ${KANO}`, 'salemove', 'sales to 6148 | 4t', `approval:${RID}`, 'YES'],
    [6148, '9043-B', 9, 'Feb26', 4, `available @ ${KANO}`, `available @ ${KANO}`, 'salemove', `was 6147 @ ${KANO}`, `approval:${RID}`, 'YES'],
  ]);

  // The notices.
  const ref = shortRequestRef(RID);
  const DONE = '6148 · 4 thans sold · 1 on the shelf\n6147 · 5 thans on the shelf · 150 yd';
  assert.deepEqual(textsTo(ok, '888'), [`✅ Request ${RID} approved by Musa. Changes applied.\n🧾 The sales of 6147 are now on 6148.\n${DONE}`]);
  const closing = textsTo(ok, '777');
  assert.equal(closing.length, 1);
  assert.match(closing[0], /^✅ Approved · 1 of 1\n🧾 Sale on wrong bale · 6147 → 6148 · 4 thans · Kano office\n✅ Musa · \d{2}-[A-Z][a-z]{2} \d{2}:\d{2}\n🧾 The sales of 6147 are now on 6148\.\n/);
  assert.ok(closing[0].endsWith(`\n${DONE}\nRef ${ref}`), closing[0]);
  assert.deepEqual(textsTo(ok, '999'), [`🧾 Sales of 6147 are now on 6148 · ${ref}\nAsked by Krishna · approved by Musa\n4 thans · Buyer One 1 · Buyer Two 3`]);
  assert.deepEqual(textsTo(ok, 'kk'), ['📦 9043-B shade 9 · Kano office\nBale 6147 is whole: 5 thans.\nBale 6148 is the opened one: 1 than left.']);
  assert.deepEqual(textsTo(ok, 'll'), [], 'Lagos is not told');

  await cardsAre(bot, '6147 whole Kano', '6148 4 sold + 1 Kano', 'after Step 3');
  await healthy('after Step 3');
});

test('Step 3 tried while the Step 2 receipt waits for the admin\'s confirmation: "Not possible yet", the card does not open', async () => {
  world();
  const bot = newBot();
  let checked = false;
  await bringThan5Back(bot, async (stage, id) => {
    if (stage !== 'reported') return;
    const c = await typePair(bot);
    assert.equal(shown(c), `⚠️ ${onTheRoad(id)}\n\n${PROMPT}`);
    assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'));
    // A photo sent now is not a correction's photo, and nothing is raised.
    await photo(bot, '777', 'PH6147');
    assert.ok(!queueRows().some((q) => JSON.parse(q[2]).action === 'move_bale_sales'));
    checked = true;
  });
  assert.ok(checked);
  // Once the receipt is confirmed the same line opens the card.
  assert.equal(shown(await typePair(bot)), card());
});

test('Step 4 · 6147, whole again, goes Kano office → Lagos as ONE complete bale: 6147 whole in Lagos, 6148 at Kano office with 4 sold + 1', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  const RID = await sendCorrection(bot);
  await controller.handleCallbackQuery(newBot(), cb(`approve:${RID}`, '888'));
  assert.equal(queueRows().find((r) => r[0] === RID)[4], 'approved');

  const id = await orderOneBale(bot);
  await healthy('Step 4, requested');
  await tap(bot, 'kk', /Accept/, { any: true });
  const picker = screen(bot, 'kk');
  assert.equal(shown(picker), `🚚 ${shortTransferRef(id)} — line 1 of 1\n9043-B · Shade 9\nOrdered 1B · in store 1B + 1t\nLoaded: 0B + 0t\n📦 complete bale · 🧵 loose thans`);
  assert.deepEqual(labels(picker).slice(0, 3), [['⬜ 📦 6147'], ['⬜ 🧵 All 1 loose than'], ['⬜ 🧵 6148 · 1 than', '➡️']],
    '6147 is the complete bale now; 6148 is the opened one');
  await tap(bot, 'kk', /📦 6147/);
  assert.ok(shown(screen(bot, 'kk')).includes(' • 9043-B / Shade 9: 1B (6147)'), shown(screen(bot, 'kk')));
  await tap(bot, 'kk', /🚚 Dispatch/);
  await photo(bot, 'kk', 'LOAD2');
  assert.equal(JSON.parse(transferRow(id)[2]).stage, 'admin_review');
  await healthy('Step 4, admin_review');
  await tap(bot, '888', /Approve dispatch/, { any: true });
  assert.equal(JSON.parse(transferRow(id)[2]).stage, 'in_transit');
  assert.deepEqual(JSON.parse(transferRow(id)[2]).bales, ['6147'], 'the complete bale');
  await healthy('Step 4, on the road');
  assert.equal(await baleCard(bot, 6147), CARDS['6147 on the road to Lagos']);
  await tap(bot, 'll', /✅ Received/, { any: true });
  await photo(bot, 'll', 'RCPT2');
  await healthy('Step 4, receipt reported');
  await tap(bot, '777', /🛂 Confirm Receipt 1/, { any: true });
  await tap(bot, '777', /✅ Confirm receipt/, { any: true });
  assert.equal(transferRow(id)[4], 'approved');

  assert.deepEqual(pairOf(invRows()), [
    '6148/1 sold Kano office Buyer One', '6148/2 sold Kano office Buyer Two', '6148/3 sold Kano office Buyer Two', '6148/4 sold Kano office Buyer Two',
    '6147/5 available Lagos',
    ...[1, 2, 3, 4].map((k) => `6147/${k} available Lagos`),
    '6148/5 available Kano office',
  ]);
  assert.deepEqual(moveRows().slice(-2).map((r) => [r[2], r[6], r[7], r[8], r[9], r[10], r[12]]), [
    ['6147', 5, `available @ ${KANO}`, `in_transit @ ${LAGOS}`, 'dispatch', id, ''],
    ['6147', 5, `in_transit @ ${KANO}`, `available @ ${LAGOS}`, 'receive', id, 'YES'],
  ]);
  await cardsAre(bot, '6147 whole Lagos', '6148 4 sold + 1 Kano', 'the end');
  await healthy('the end');
});

test('Step 4 dispatched while the correction still waits: both bales show 🔒, a tap loads nothing, the review is empty; nothing moves', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  const RID = await sendCorrection(bot);
  const id = await orderOneBale(bot);
  await healthy('order raised while the correction waits');
  const before = invRows();
  await tap(bot, 'kk', /Accept/, { any: true });
  const picker = screen(bot, 'kk');
  assert.equal(shown(picker), [
    `🚚 ${shortTransferRef(id)} — line 1 of 1`, '9043-B · Shade 9', 'Ordered 1B · in store 1B + 1t', 'Loaded: 0B + 0t', '📦 complete bale · 🧵 loose thans',
    `🔒 6148, 6147: in a sale correction that waits for an admin (${shortRequestRef(RID)}). It cannot be loaded until the correction is decided.`,
  ].join('\n'));
  assert.deepEqual(labels(picker).slice(0, 3), [['🔒 📦 6148'], ['🔒 🧵 1 loose than held'], ['🔒 🧵 6147 · 1 than', '➡️']]);
  for (const re of [/📦 6148/, /loose than held/, /6147 · 1 than/]) {
    const n = bot.calls.length;
    await tap(bot, 'kk', re);
    assert.ok(!bot.calls.slice(n).some((c) => c.method === 'answerCallbackQuery' && c.args.opts && c.args.opts.text), `${re}: no toast`);
    assert.equal(shown(screen(bot, 'kk')), shown(picker), `${re}: the screen is unchanged`);
    assert.deepEqual(labels(screen(bot, 'kk')), labels(picker), `${re}: nothing ticked`);
  }
  // The opened bale's own screen: its than is held too, Take all takes nothing.
  await tap(bot, 'kk', /➡️/);
  const own = `🧵 Bale 6147 · 1 than left\nLoaded: 0 of 1\n🔒 6147: in a sale correction that waits for an admin (${shortRequestRef(RID)}). It cannot be loaded until the correction is decided.`;
  assert.equal(shown(screen(bot, 'kk')), own);
  assert.deepEqual(labels(screen(bot, 'kk')), [['🔒 #5 · 30y'], ['📦 Take all 1', '🧹 Clear'], ['⬅ Back']]);
  for (const re of [/#5/, /Take all/]) {
    await tap(bot, 'kk', re);
    assert.equal(shown(screen(bot, 'kk')), own, `${re}: nothing loaded`);
  }
  await tap(bot, 'kk', /⬅ Back/);
  await tap(bot, 'kk', /Review/);
  assert.ok(shown(screen(bot, 'kk')).startsWith(`🚚 ${shortTransferRef(id)} — nothing loaded yet\n • 9043-B / Shade 9: nothing loaded  ⚠️ ordered 1B`), shown(screen(bot, 'kk')));
  assert.deepEqual(labels(screen(bot, 'kk')), [['◀ Back to bales'], ['❌ Decline']], 'no Dispatch button');
  assert.deepEqual(invRows(), before, 'nothing moves');
  assert.equal(JSON.parse(transferRow(id)[2]).stage, 'requested');
  assert.equal(JSON.parse(transferRow(id)[2]).pendingDispatch, undefined, 'nothing parked');
  await healthy('the held dispatch');

  // The correction is approved: the order does not name a bale, so it does not hold it.
  await controller.handleCallbackQuery(newBot(), cb(`approve:${RID}`, '888'));
  assert.equal(queueRows().find((r) => r[0] === RID)[4], 'approved');
  // Accept & dispatch again draws the picker from the sheet: 6147 is the complete bale.
  await tap(bot, 'kk', /Accept & dispatch/, { any: true });
  assert.deepEqual(labels(screen(bot, 'kk')).slice(0, 3), [['⬜ 📦 6147'], ['⬜ 🧵 All 1 loose than'], ['⬜ 🧵 6148 · 1 than', '➡️']]);
  await healthy('after the approval');
});

test('a picker opened BEFORE the correction was raised, then a stale 📦 6148 tick dispatched: nothing moves, the order stays open', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  const id = await orderOneBale(bot);
  // The picker is drawn while nothing is held: 6148 is the complete bale.
  await tap(bot, 'kk', /Accept/, { any: true });
  assert.deepEqual(labels(screen(bot, 'kk'))[0], ['⬜ 📦 6148']);
  const RID = await sendCorrection(bot);
  await controller.handleCallbackQuery(newBot(), cb(`approve:${RID}`, '888'));
  const before = invRows();
  const movesBefore = moveRows();
  await tap(bot, 'kk', /📦 6148/, { any: true });
  await tap(bot, 'kk', /🚚 Dispatch/, { any: true });
  await photo(bot, 'kk', 'LOAD-STALE');
  assert.deepEqual(invRows(), before, 'the whole-bale check inside the write refuses the opened 6148');
  assert.deepEqual(moveRows(), movesBefore);
  assert.equal(transferRow(id)[4], 'pending');
  assert.equal(JSON.parse(transferRow(id)[2]).stage, 'requested');
  await healthy('after the refused stale dispatch');
});

test('a picker left open over the approval offers the bales as they read NOW', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  const RID = await sendCorrection(bot);
  const id = await orderOneBale(bot);
  await tap(bot, 'kk', /Accept/, { any: true });
  assert.deepEqual(labels(screen(bot, 'kk'))[0], ['🔒 📦 6148']);
  await controller.handleCallbackQuery(newBot(), cb(`approve:${RID}`, '888'));
  const before = invRows();
  // The dispatcher taps the chip he still sees.
  await tap(bot, 'kk', /📦 6148/, { any: true });
  const now = screen(bot, 'kk');
  assert.ok(!shown(now).includes('1B (6148)'), `6148 is no longer a complete bale and must not be loaded as one:\n${shown(now)}`);
  assert.deepEqual(labels(now).slice(0, 3), [['⬜ 📦 6147'], ['⬜ 🧵 All 1 loose than'], ['⬜ 🧵 6148 · 1 than', '➡️']],
    'the picker is drawn again from the stock, and the tap ticked nothing');
  // One line says what happened; the screen is the line's own, word for word.
  assert.equal(shown(now), [
    `🚚 ${shortTransferRef(id)} — line 1 of 1`, '9043-B · Shade 9', 'Ordered 1B · in store 1B + 1t', 'Loaded: 0B + 0t', '📦 complete bale · 🧵 loose thans',
    `🔓 ${shortRequestRef(RID)} was decided: the bales here were read again. Check what is ticked.`,
  ].join('\n'));
  assert.deepEqual(invRows(), before, 'a tap moves nothing');
  // The chips of the picker that was read again name its revision; the chip he pressed before
  // (the old callback) is answered and ticks nothing: by its position it would mean 6147 now.
  const kbNow = kb(now).flat();
  assert.deepEqual(kbNow.slice(0, 4).map((b) => b.callback_data), ['trf:bl:c:0r1:0', 'trf:bl:la:0r1', 'trf:bl:o:0r1:0', 'trf:bl:od:0r1:0']);
  const answers = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('trf:bl:c:0:0', 'kk', (now.args.opts || {}).message_id || now.mid || 5));
  assert.deepEqual(sessionStore.get('kk').pl[0].selB, [], 'the old chip ticks nothing');
  assert.deepEqual(bot.calls.slice(answers).map((c) => [c.method, c.args.opts && c.args.opts.text]),
    [['answerCallbackQuery', 'The bales were read again — use the card on screen.']]);
  // The line is shown once: the next draw of the picker does not repeat it.
  await tap(bot, 'kk', /📦 6147/);
  assert.ok(!shown(screen(bot, 'kk')).includes('was decided'), shown(screen(bot, 'kk')));
  // What he ticks now is what the stock holds: 6147, the complete bale, travels.
  await tap(bot, 'kk', /🚚 Dispatch/, { any: true });
  await photo(bot, 'kk', 'LOAD-NOW');
  const aj = JSON.parse(transferRow(id)[2]);
  assert.ok(aj.stage === 'admin_review' || aj.stage === 'in_transit' || aj.pendingDispatch, `the load of 6147 was logged: ${JSON.stringify({ stage: aj.stage, pd: !!aj.pendingDispatch })}`);
});

test('a hold that ended with a REJECTED correction: the picker is read again, the bales are as they were', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  const RID = await sendCorrection(bot);
  const id = await orderOneBale(bot);
  await tap(bot, 'kk', /Accept/, { any: true });
  assert.deepEqual(labels(screen(bot, 'kk')).slice(0, 3), [['🔒 📦 6148'], ['🔒 🧵 1 loose than held'], ['🔒 🧵 6147 · 1 than', '➡️']]);
  await controller.handleCallbackQuery(newBot(), cb(`reject:${RID}`, '888'));
  assert.equal(queueRows().find((r) => r[0] === RID)[4], 'rejected');
  await tap(bot, 'kk', /📦 6148/, { any: true });
  const now = screen(bot, 'kk');
  assert.deepEqual(labels(now).slice(0, 3), [['⬜ 📦 6148'], ['⬜ 🧵 All 1 loose than'], ['⬜ 🧵 6147 · 1 than', '➡️']],
    'free again, as they were, and nothing ticked by the tap');
  assert.ok(shown(now).endsWith(`🔓 ${shortRequestRef(RID)} was decided: the bales here were read again. Check what is ticked.`), shown(now));
  assert.ok(id);
});

test('the B + t picker is being read again after the hold ended and another tap comes first: nothing comes back; with ticks kept where they still stand', async () => {
  /** Hold the NEXT call of `obj[name]` until `release()`; later calls go straight through. */
  const gateNext = (obj, name) => {
    const real = obj[name];
    let release;
    let reached;
    const wait = new Promise((r) => { release = r; });
    const atRead = new Promise((r) => { reached = r; });
    let first = true;
    obj[name] = async (...a) => {
      if (first) { first = false; reached(); await wait; }
      return real.apply(obj, a);
    };
    return { release, atRead, undo: () => { obj[name] = real; } };
  };
  const open = async () => {
    world();
    const bot = newBot();
    await bringThan5Back(bot);
    const RID = await sendCorrection(bot);
    const id = await orderOneBale(bot);
    await tap(bot, 'kk', /Accept/, { any: true });
    assert.deepEqual(labels(screen(bot, 'kk'))[0], ['🔒 📦 6148']);
    await controller.handleCallbackQuery(newBot(), cb(`reject:${RID}`, '888'));
    return { bot, id, RID };
  };
  for (const [obj, name] of [[approvalQueueRepository, 'getByRequestId'], [inventoryRepository, 'getAll']]) {
    const { bot } = await open();
    const chip = kb(screen(bot, 'kk')).flat().find((b) => /📦 6148/.test(b.text));
    const mid = (screen(bot, 'kk').args.opts || {}).message_id || screen(bot, 'kk').mid || 5;
    const gate = gateNext(obj, name);
    try {
      const pending = controller.handleCallbackQuery(bot, cb(chip.callback_data, 'kk', mid));
      await gate.atRead;
      sessionStore.clear('kk'); // he left the picker while the read was on its way
      const drawn = bot.calls.length;
      gate.release();
      await pending;
      assert.equal(sessionStore.get('kk'), null, `${name}: the picker that was left is not written back`);
      assert.equal(bot.calls.slice(drawn).filter((c) => ['sendMessage', 'editMessageText'].includes(c.method) && inChat(c, 'kk')).length, 0, `${name}: nothing is drawn again`);
    } finally { gate.undo(); }
  }
  // Ticks that still stand are kept: the loose than of 6147 is held with 6148, so
  // tick nothing first, lift the hold, then tick 6148 and check a second re-read keeps it.
  const { bot, RID } = await open();
  await tap(bot, 'kk', /📦 6148/);
  assert.deepEqual(labels(screen(bot, 'kk')).slice(0, 3), [['⬜ 📦 6148'], ['⬜ 🧵 All 1 loose than'], ['⬜ 🧵 6147 · 1 than', '➡️']]);
  await tap(bot, 'kk', /🧵 6147 · 1 than/);
  const s = sessionStore.get('kk');
  assert.equal(s.pl[0].selT.length, 1, 'the loose than of 6147 is ticked');
  // A new hold is put on the session by hand and ends at once (nothing waits): the picker is read again.
  s.held = { 6148: shortRequestRef(RID) };
  sessionStore.set('kk', s);
  await tap(bot, 'kk', /📦 6148/);
  const after = sessionStore.get('kk');
  assert.equal(after.pl[0].selT.length, 1, 'the tick of the loose than still stands after the picker was read again');
  assert.deepEqual(after.pl[0].selB, [], 'and the tap on the held chip ticked nothing');
  assert.deepEqual(labels(screen(bot, 'kk')).slice(0, 3), [['⬜ 📦 6148'], ['✅ 🧵 All 1 loose than'], ['✅ 🧵 6147 · 1 than', '➡️']]);
  sessionStore.clear('kk');
});

test('the B + t picker read again drops exactly the ticks that no longer stand, and keeps the day the goods left', async () => {
  world();
  const bot = newBot();
  await bringThan5Back(bot);
  const RID = await sendCorrection(bot);
  const id = await orderOneBale(bot);
  // More stock of the same design and shade arrives on the sheet: 6200 whole, 6201 opened (three thans left).
  const sheet = fake._store.get('Inventory');
  sheet.push(...[1, 2, 3, 4, 5].map((k) => inv('6200', k)), inv('6201', 1), inv('6201', 2), inv('6201', 3), sold('6201', 4, 'Buyer One', '2026-03-01'));
  inventoryRepository.invalidateCache();
  const rowNo = (pkg, than) => sheet.findIndex((r) => String(r[0]) === pkg && String(r[5]) === String(than)) + 1;
  await tap(bot, 'kk', /Accept/, { any: true });
  assert.deepEqual(labels(screen(bot, 'kk')).slice(0, 4), [['🔒 📦 6148', '⬜ 📦 6200'], ['⬜ 🧵 All 3 loose thans · 1 held'], ['🔒 🧵 6147 · 1 than', '➡️'], ['⬜ 🧵 6201 · 3 thans', '➡️']]);
  await tap(bot, 'kk', /🧵 6201 · 3 thans/);
  await tap(bot, 'kk', /📦 6200/);
  let s = sessionStore.get('kk');
  assert.equal(s.step, 'dispatch_pick', 'a load beyond the order does not leave the line by itself');
  assert.deepEqual([s.pl[0].selB.length, s.pl[0].selT.slice().sort()], [1, [rowNo('6201', 1), rowNo('6201', 2), rowNo('6201', 3)].map(String).sort()]);
  s.leftOn = '2026-12-10';
  sessionStore.set('kk', s);
  // Under the open picker: 6200 is opened (a than sold), 6201/3 is sold, and the row of 6201/1 now carries another number.
  sheet[rowNo('6200', 2) - 1][7] = 'sold';
  sheet[rowNo('6201', 3) - 1][7] = 'sold';
  const moved = rowNo('6201', 1);
  sheet[moved - 1][0] = '6999';
  inventoryRepository.invalidateCache();
  await controller.handleCallbackQuery(newBot(), cb(`reject:${RID}`, '888'));
  await tap(bot, 'kk', /📦 6148/);
  s = sessionStore.get('kk');
  assert.deepEqual(s.pl[0].selB, [], '6200 is no longer a complete bale: its tick is dropped');
  assert.deepEqual(s.pl[0].selT, [String(rowNo('6201', 2))], 'only the than that is still a loose than of 6201 keeps its tick');
  assert.equal(s.leftOn, '2026-12-10', 'the day the goods left is kept');
  assert.equal(s.idx, 0);
  assert.ok(shown(screen(bot, 'kk')).endsWith(`🔓 ${shortRequestRef(RID)} was decided: the bales here were read again. Check what is ticked.`), shown(screen(bot, 'kk')));
  assert.ok(id);
  sessionStore.clear('kk');
});
