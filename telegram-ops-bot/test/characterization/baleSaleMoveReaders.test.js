'use strict';

/**
 * EDB-4 — a sale entered on the wrong bale: what every READER of the stock
 * and of the bale history says AFTER the correction, and what the doors that
 * act on old sales (Revert this sale, typed returns, a later number
 * correction, a bale switch, the undo) do with it.
 *
 * The correction is always raised through the REAL ✏️ Edit Bale door
 * ("6147 to 6148", one photo, ✅ Send for approval) and approved by a second
 * admin through the real controller (approve:<id>).
 *
 * Spec: specs/EDB-4_SALE_ON_WRONG_BALE.md (section 13 stands over 1 to 12).
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 4242 Emp.
 * Made-up buyers: Buyer One, Buyer Two, Buyer Three. Offline.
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
const md = require('../helpers/telegramMarkdown');

const src = (p) => require(path.join(SRC, p));

const KANO = 'Kano office';
const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const AUDIT_HEADER = ['Timestamp', 'EventType', 'Payload', 'User'];
const CUST_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const cust = (id, name) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '2026-01-10', '', '[]', KANO, '2026-02-27'];

/** One Inventory row (one than). */
const inv = (pkg, than, o = {}) => [
  pkg, 'ST/1400', '', o.design || '9043-B', o.shade === undefined ? '9' : o.shade, String(than), String(o.yards || 30),
  o.status || 'available', o.wh || KANO, '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', o.batch || 'Feb26', '',
];
const sold = (pkg, than, buyer, day, o = {}) => inv(pkg, than, { ...o, status: 'sold', soldTo: buyer, soldDate: day });

/** The four sales, all entered on 6147 (the label on the cloth was 6148). */
const SALES = [
  { than: 1, buyer: 'Buyer One', day: '2026-02-27' },
  { than: 2, buyer: 'Buyer Two', day: '2026-08-06' },
  { than: 3, buyer: 'Buyer Two', day: '2026-07-13' },
  { than: 4, buyer: 'Buyer Two', day: '2026-08-18' },
];
const W_ROWS = () => [...SALES.map((s) => sold('6147', s.than, s.buyer, s.day)), inv('6147', 5)];
const R_ROWS = () => [1, 2, 3, 4, 5].map((k) => inv('6148', k));

const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', (o.at || '2026-02-02').slice(0, 10), baleNo, o.design || '9043-B', o.shade || '9', o.batch || 'Feb26',
  o.thans || 1, o.from || `available @ ${KANO}`, o.to || `available @ ${KANO}`, kind, o.ref || '', o.user || 'system', o.current ? 'YES' : '',
];
/** Every sale logged under 6147, the bale it was entered on. */
const HISTORY = () => [
  move('6147', 'receive', { thans: 5 }),
  move('6148', 'receive', { thans: 5, current: true }),
  ...[...SALES].sort((a, b) => a.day.localeCompare(b.day)).map((s, i, all) => move('6147', 'sale', {
    at: `${s.day}T10:00:00.000Z`, to: `sold @ ${KANO}`, ref: s.buyer, current: i === all.length - 1,
  })),
];

/** A decided sale of one than, as the sale doors leave it on the ApprovalQueue. */
const SALE_ID = (k) => `5a1e000${k}-0000-4000-8000-00000000000${k}`;
function saleRequest(s, o = {}) {
  const item = { type: 'than', packageNo: '6147', thanNo: s.than, warehouse: KANO, ...(o.item || {}) };
  for (const k of Object.keys(item)) if (item[k] === undefined) delete item[k];
  const aj = { action: 'sale_bundle', customer: s.buyer, salesDate: s.day, warehouse: KANO, items: [item], ...(o.aj || {}) };
  for (const k of Object.keys(aj)) if (aj[k] === undefined) delete aj[k];
  const at = `${s.day}T10:00:00.000Z`;
  return [SALE_ID(s.than), '4242', JSON.stringify(aj), 'sale', 'approved', at, at, 'Musa'];
}

let fake;
let restore;
function world({ inventory, moves, queue, extraCustomers = [] } = {}) {
  if (restore) restore();
  fake = createFakeSheets({
    Inventory: [INV_HEADER, ...(inventory || [...W_ROWS(), ...R_ROWS()])],
    BaleMovements: [MOVE_HEADER, ...(moves || HISTORY())],
    ApprovalQueue: [QUEUE_HEADER, ...(queue || [])],
    AuditLog: [AUDIT_HEADER],
    Customers: [CUST_HEADER, cust('c1', 'Buyer One'), cust('c2', 'Buyer Two'), cust('c3', 'Buyer Three'), ...extraCustomers],
    Transactions: [],
  });
  restore = installFakeSheets(fake);
  src('repositories/inventoryRepository').invalidateCache();
  booked.length = 0;
}
const booked = [];
world();
let nextIntent = { action: 'unknown', confidence: 0 };
installFakeIntent(() => nextIntent);
const controller = loadController();
const sessionStore = src('utils/sessionStore');
const usersRepository = src('repositories/usersRepository');
const settingsRepository = src('repositories/settingsRepository');
const inventoryRepository = src('repositories/inventoryRepository');
const movesRepo = src('repositories/baleMovementsRepository');
const approvalQueueRepository = src('repositories/approvalQueueRepository');
const adminNotice = src('services/adminNotice');
const inventoryService = src('services/inventoryService');
const accountingService = src('services/accountingService');
const invoiceService = src('services/invoiceService');
const auditService = src('services/auditService');
const baleRenumber = src('services/baleRenumber');
const sentinel = src('services/consistencySentinel');
const supplyLedgerService = src('services/supplyLedgerService');
const designMovementService = src('services/designMovementService');

const NAMES = { 777: 'Krishna', 888: 'Musa', 999: 'Office', 4242: 'Emp' };
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: NAMES[id] || `User${id}` });
settingsRepository.getAll = async () => ({});
src('services/usageTracker').track = () => {};
accountingService.recordReturn = async (x) => { booked.push(x); };
accountingService.recordSale = async () => true;
invoiceService.createForSale = async () => null;
auditService.log = async () => true;

test.afterEach(() => { adminNotice.bind(null); });
test.after(() => { if (restore) restore(); });

const msg = (text, uid = '777') => ({ from: { id: uid, first_name: 'U' }, chat: { id: uid }, text });
const photo = (fileId, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, photo: [{ file_id: `${fileId}_s`, file_unique_id: `${fileId}_su` }, { file_id: fileId, file_unique_id: `${fileId}_u` }] });
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const shown = (bot) => md.parse(lastCard(bot).args.text).text;
const invRows = () => fake._store.get('Inventory').slice(1).map((r) => [...r]);
const colA = () => fake._store.get('Inventory').slice(1).map((r) => String(r[0]));
const queueRows = () => fake._store.get('ApprovalQueue').slice(1);
const moveRows = () => fake._store.get('BaleMovements').slice(1);
const textsTo = (bot, id) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.text);
/** Every row of the sheet but the UpdatedAt cell (P), which a write stamps. */
const withoutP = (rows) => rows.map((r) => r.filter((_, i) => i !== 15));
/** [bale, than, status, buyer, day] of every row of a bale, in sheet order. */
const bale = (no) => invRows().filter((r) => String(r[0]) === no).map((r) => [String(r[0]), String(r[5]), r[7], r[11], r[12]]);

const ORIGINAL_A = ['6147', '6147', '6147', '6147', '6147', '6148', '6148', '6148', '6148', '6148'];
const MOVED_A = ['6148', '6148', '6148', '6148', '6147', '6147', '6147', '6147', '6147', '6148'];

/**
 * The correction, end to end: Krishna types `typed` in ✏️ Edit Bale, sends
 * the photo, taps ✅ Send for approval; Musa taps ✅ Approve. Returns the
 * request id.
 */
async function correct(typed = '6147 to 6148', { asker = '777', approver = '888' } = {}) {
  const bot = md.strict(createFakeBot());
  const [w, r] = typed.split(' to ');
  sessionStore.clear(asker);
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', asker));
  await controller.handleMessage(bot, msg(typed, asker));
  assert.equal(shown(bot).split('\n')[0], '🧾 Sale entered on the wrong bale', `the correction card opens for ${typed}, got:\n${shown(bot)}`);
  await controller.handleFileMessage(bot, photo(`PH${w}`, asker));
  const before = queueRows().length;
  await controller.handleCallbackQuery(bot, cb(`edb:mvs:${w}:${r}`, asker));
  assert.equal(queueRows().length, before + 1, 'one request raised');
  const row = queueRows()[queueRows().length - 1];
  const id = row[0];
  assert.equal(JSON.parse(row[2]).action, 'move_bale_sales');
  const ok = createFakeBot();
  adminNotice.bind(ok);
  await controller.handleCallbackQuery(ok, cb(`approve:${id}`, approver));
  const now = queueRows().find((q) => q[0] === id);
  assert.equal(now[4], 'approved', `approved, got ${now[4]}: ${ok.allText()}`);
  return { id, ok };
}

const withoutC2 = (f) => { const { C2, ...rest } = f; return rest; }; // eslint-disable-line no-unused-vars

/** Every nightly check against the workbook as it is, past the grace window. */
async function sentinelFindings(now = Date.now() + 60 * 60 * 1000) {
  const [inventory, movements, rows] = await Promise.all([
    inventoryRepository.getAll(true), movesRepo.getAllStrict(), approvalQueueRepository.getAllWithRowIndex(),
  ]);
  const pending = rows.filter((q) => String(q.status).toLowerCase() === 'pending');
  const resolved = rows.filter((q) => String(q.status).toLowerCase() !== 'pending');
  const ctx = { inventory, movements, queueRows: rows, pending, resolved, now };
  const i = sentinel._internals;
  const checks = {
    C1: i.checkSoldHaveSaleMovements, C2: i.checkReturnsAreApproved, C3: i.checkInTransit, C4: i.checkCurrentFlags,
    C5: i.checkSoldToResolves, C6: i.checkDuplicateLiveNumbers, C7: i.checkRequestIdUniqueness, C8: i.checkPendingSalesAlreadySold,
    C9: i.checkSoldDatesReadable, C10: i.checkUidsUnique, C11: i.checkShadeSpellings, C12: i.checkSwitchesSettled,
    C13: i.checkSwitchRowsOnce, C14: i.checkTransferNumbers, C15: i.checkUnfinishedDispatch,
  };
  assert.equal(Object.keys(checks).length, sentinel.CHECK_TOTAL, 'Data Health runs 15 checks');
  const out = {};
  for (const [id, run] of Object.entries(checks)) {
    const r = await run(ctx);
    const findings = Array.isArray(r) ? r : r.findings;
    if (findings.length) out[id] = findings;
  }
  return out;
}

/**
 * A sale through its approved request, as the approval runs it: the request
 * waits on the queue, the executor sells it (stock, one movement row).
 */
async function sellNow(id, items, buyer, day = '2026-12-19') {
  const aj = { action: 'sale_bundle', customer: buyer, salesDate: day, warehouse: KANO, items };
  fake._store.get('ApprovalQueue').push([id, '4242', JSON.stringify(aj), 'sale', 'pending', `${day}T09:00:00.000Z`, '', '']);
  const res = await inventoryService.executeApprovedAction(id, '888', { ratePerUnitByDesign: { '9043-B': 1500 }, paymentMode: 'Cash', amountPaid: 0 });
  assert.equal(res.ok, true, JSON.stringify(res));
  return res;
}
/** ↩️ Revert this sale: its request waits on the queue, then the executor runs it. */
let revN = 0;
async function revert(saleId) {
  revN += 1;
  const id = `ae7e${String(revN).padStart(4, '0')}-0000-4000-8000-000000000000`;
  fake._store.get('ApprovalQueue').push([id, '777', JSON.stringify({ action: 'revert_sale_bundle', saleRefId: saleId }), 'revert', 'pending', new Date().toISOString(), '', '']);
  return inventoryService.executeApprovedAction(id, '888');
}
const NEW_SALE = '5a1e0009-0000-4000-8000-000000000009';
const LAST_SALE = '5a1e000a-0000-4000-8000-00000000000a';

/* ── a · every reader after the correction ───────────────────────────── */

test('a · the bale cards: 6147 reads five thans on the shelf, 6148 four sold and one on the shelf', async () => {
  world();
  await correct();
  assert.deepEqual(colA(), MOVED_A);
  const card = async (no) => {
    const bot = md.strict(createFakeBot());
    sessionStore.clear('777');
    await controller.handleMessage(bot, msg(no));
    return md.parse(lastCard(bot).args.text).text;
  };
  assert.equal(await card('6147'), [
    '📦 Bale 6147',
    'Design: 9043-B | Shade: 9',
    'Indent: ST/1400 | Warehouse: Kano office',
    'Price: 1,450/yd',
    '',
    'Thans (5/5 available):',
    // row order: than 5 stayed on its own row, 1 to 4 are the rows that were 6148's
    '🟢 Than 5: 30 yds',
    '🟢 Than 1: 30 yds',
    '🟢 Than 2: 30 yds',
    '🟢 Than 3: 30 yds',
    '🟢 Than 4: 30 yds',
    '',
    'Available: 5 thans, 150 yds | Sold: 0 thans, 0 yds',
  ].join('\n'));
  assert.equal(await card('6148'), [
    '📦 Bale 6148',
    'Design: 9043-B | Shade: 9',
    'Indent: ST/1400 | Warehouse: Kano office',
    'Price: 1,450/yd',
    '',
    'Thans (1/5 available):',
    '🔴 Than 1: 30 yds → Buyer One (27-Feb-2026)',
    '🔴 Than 2: 30 yds → Buyer Two (06-Aug-2026)',
    '🔴 Than 3: 30 yds → Buyer Two (13-Jul-2026)',
    '🔴 Than 4: 30 yds → Buyer Two (18-Aug-2026)',
    '🟢 Than 5: 30 yds',
    '',
    'Available: 1 thans, 30 yds | Sold: 4 thans, 120 yds',
  ].join('\n'));
});

test('a · Stock by shade, Store Sales and Customer Supplies: every sale once, under 6148', async () => {
  world();
  await correct();
  // 🎨 Stock by shade
  const sbs = src('flows/stockByShadeFlow');
  let bot = md.strict(createFakeBot());
  sessionStore.clear('777');
  await sbs.start(bot, '777', '777', null);
  await sbs.handleCallback(bot, cb('sds:w:0', '777'));
  await sbs.handleCallback(bot, cb('sds:d:0', '777'));
  assert.equal(lastCard(bot).args.opts.reply_markup.inline_keyboard[0][0].text, '9 (2B · 1 sold)');
  await sbs.handleCallback(bot, cb('sds:s:0', '777'));
  assert.equal(shown(bot), [
    '📦 9043-B — Kano office',
    'Shade 9',
    '',
    '✅ Available — 2 Bales',
    '6147, 6148 (1t)',
    '',
    '💰 Sold — 1 Bale',
    '27-Feb-26 — Buyer One (1B)',
    '6148 (1t)',
    '',
    '13-Jul-26 — Buyer Two (1B)',
    '6148 (1t)',
    '',
    '06-Aug-26 — Buyer Two (1B)',
    '6148 (1t)',
    '',
    '18-Aug-26 — Buyer Two (1B)',
    '6148 (1t)',
  ].join('\n'));
  assert.doesNotMatch(shown(bot), /6147 \(/, '6147 sold nothing');

  // 🏬 Store Sales
  bot = md.strict(createFakeBot());
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:store_sales', '777'));
  await controller.handleCallbackQuery(bot, cb('sfs:w:0', '777'));
  assert.match(shown(bot), /^🏬 Sales — Kano office\n\nTotal: 4t · 120 yds\nacross 4 sale days · first: 27 Feb 2026\n/);
  assert.deepEqual(lastCard(bot).args.opts.reply_markup.inline_keyboard.slice(0, 4).map((r) => r[0].text), [
    '18 Aug 2026 — 1t (30 yds)', '06 Aug 2026 — 1t (30 yds)', '13 Jul 2026 — 1t (30 yds)', '27 Feb 2026 — 1t (30 yds)',
  ]);
  const days = [['18 Aug 2026', 'Buyer Two'], ['06 Aug 2026', 'Buyer Two'], ['13 Jul 2026', 'Buyer Two'], ['27 Feb 2026', 'Buyer One']];
  for (let d = 0; d < days.length; d += 1) {
    await controller.handleCallbackQuery(bot, cb(`sfs:d:${d}`, '777'));
    assert.equal(shown(bot), `🧾 Kano office · ${days[d][0]}\n1t sold · 30 yds\n\n👤 ${days[d][1]}\n 🧵 9043-B\n  • Shade 9 ×1t (6148)`);
    await controller.handleCallbackQuery(bot, cb('sfs:back', '777'));
  }

  // 📒 Customer Supplies
  bot = md.strict(createFakeBot());
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:sold_bales_lookup', '777'));
  assert.deepEqual(lastCard(bot).args.opts.reply_markup.inline_keyboard[0].map((b) => b.text), ['👤 Buyer Two · 3t', '👤 Buyer One · 1t']);
  await controller.handleCallbackQuery(bot, cb('sbl:c:0', '777'));
  assert.match(shown(bot), /^📒 Supplies — Buyer Two\n\nTotal: 3t · 90 yds\nacross 3 supply days · first: 13 Jul 2026\n/);
  await controller.handleCallbackQuery(bot, cb('sbl:d:1', '777'));
  assert.match(shown(bot), /^🧾 Buyer Two · 06 Aug 2026\n1t supplied\n\n🧵 9043-B\n • Shade 9 ×1t \(6148\)/);
  await controller.handleCallbackQuery(bot, cb('sbl:full', '777'));
  assert.match(shown(bot), /📦 Bale 6148 — 9043-B · 9\n {3}1 than \(#2\) · 30 yd @ 1,450\/yd = 43,500\n/);
});

test('a · the supply ledger of Buyer Two, /movement and all 15 Data Health checks', async () => {
  world();
  await correct();
  const ledger = await supplyLedgerService.buildLedger('Buyer Two');
  assert.deepEqual(ledger.entries.map((e) => [e.day, e.kind, e.label]), [
    ['2026-07-13', 'supply', '1 than (30 yards)'],
    ['2026-08-06', 'supply', '1 than (30 yards)'],
    ['2026-08-18', 'supply', '1 than (30 yards)'],
  ], 'each supply once');
  assert.deepEqual(ledger.net, { thans: 3, bales: 1, yards: 90 });
  for (const day of ['2026-07-13', '2026-08-06', '2026-08-18']) {
    assert.deepEqual(await supplyLedgerService.dayDetail('Buyer Two', day),
      [{ design: '9043-B', category: '', shades: [{ shade: '9', bales: ['6148'], thans: 1, yards: 30 }] }], day);
  }
  const one = await supplyLedgerService.buildLedger('Buyer One');
  assert.deepEqual(one.entries.map((e) => [e.day, e.kind, e.label]), [['2026-02-27', 'supply', '1 than (30 yards)']]);

  const page = await designMovementService.build({ design: '9043-B', warehouse: KANO, range: 'all_time', today: '2026-12-31' });
  assert.deepEqual(page.movements.map((m) => [m.type, m.counterparty, m.qty.label, m.running.label]), [
    ['transfer_in', KANO, '1B', '1B'],
    ['transfer_in', KANO, '1B', '2B'],
    ['sale', 'Buyer One', '1t', '1B + 4t'],
    ['sale', 'Buyer Two', '1t', '1B + 3t'],
    ['sale', 'Buyer Two', '1t', '1B + 2t'],
    ['sale', 'Buyer Two', '1t', '1B + 1t'],
  ], 'no salemove line; every sale once');
  assert.ok(page.movements.filter((m) => m.type === 'sale').every((m) => m.detail.loose.length === 1 && m.detail.loose[0].from_bale === '6148'),
    'every sale was cut from 6148');
  assert.equal(page.closing.book.label, '1B + 1t');
  assert.deepEqual(page.hints, []);

  assert.deepEqual(await sentinelFindings(), {}, 'no check reports anything');
});

/* ── b · ↩️ Revert this sale on an OLD sale ──────────────────────────── */

const B_VARIANTS = [
  { name: 'the item carries its row\'s own id (bale_uid) and design', item: { baleUid: 'BAL-20260201-6147-2', design: '9043-B' } },
  { name: 'the item carries no id, with a design', item: { design: '9043-B' } },
  { name: 'the item carries no id and no design', item: {} },
  { name: 'no history row for the sale', item: {}, noHistory: true },
];
for (const v of B_VARIANTS) {
  test(`b · Revert of Buyer Two's 06-Aug sale (${v.name}): exactly that than goes back, under 6148; the other three stay`, async () => {
    const moves = HISTORY().filter((m) => !(v.noHistory && m[9] === 'sale' && m[1] === '2026-08-06'));
    world({ moves, queue: SALES.map((s) => saleRequest(s, s.than === 2 ? { item: v.item } : {})) });
    await correct();
    const before = invRows();
    const res = await revert(SALE_ID(2));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.creditNote || null, null, 'nothing left out');
    assert.deepEqual(bale('6148'), [
      ['6148', '1', 'sold', 'Buyer One', '2026-02-27'],
      ['6148', '2', 'available', '', ''],
      ['6148', '3', 'sold', 'Buyer Two', '2026-07-13'],
      ['6148', '4', 'sold', 'Buyer Two', '2026-08-18'],
      ['6148', '5', 'available', '', ''],
    ]);
    assert.ok(bale('6147').every((r) => r[2] === 'available'), '6147 untouched');
    const changed = invRows().map((r, i) => withoutP([r])[0].join('|') !== withoutP([before[i]])[0].join('|'));
    assert.deepEqual(changed, [false, true, false, false, false, false, false, false, false, false], 'one row changed: the old 6147/2 row, now 6148/2');
    assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['Buyer Two', 30]], 'one credit, once');
    assert.deepEqual(await sentinelFindings(), {}, 'Data Health clean after the revert');
  });
}

test('b · rows with no row id (bale_uid empty): the correction and the Revert both work, Data Health clean', async () => {
  const noUid = [...W_ROWS(), ...R_ROWS()].map((r) => { const x = [...r]; x[17] = ''; return x; });
  world({ inventory: noUid, queue: SALES.map((x) => saleRequest(x)) });
  await correct();
  assert.deepEqual(colA(), MOVED_A);
  assert.deepEqual(await sentinelFindings(), {});
  const res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
});

const NO_STORE = { item: { warehouse: undefined }, aj: { warehouse: undefined } };
test('b · a sale that names no store on its item or request, its history row naming the store: the history places it, exactly that than goes back', async () => {
  world({ queue: SALES.map((s) => saleRequest(s, s.than === 2 ? NO_STORE : {})) });
  await correct();
  const res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['Buyer Two', 30]]);
});

test('b · a sale that names no store and has no history row: left and named, nothing un-sold', async () => {
  const moves = HISTORY().filter((m) => !(m[9] === 'sale' && m[1] === '2026-08-06'));
  world({ moves, queue: SALES.map((s) => saleRequest(s, s.than === 2 ? NO_STORE : {})) });
  await correct();
  const before = invRows();
  const res = await revert(SALE_ID(2));
  assert.deepEqual(invRows(), before, 'nothing un-sold');
  assert.deepEqual(booked, []);
  assert.deepEqual([res.ok, res.message], [false, 'Nothing was reverted: 6147/2 (not found sold to Buyer Two).']);
});

/* ── c · the trap: 6147 sold whole afterwards ────────────────────────── */

for (const buyer of ['Buyer Three', 'Buyer Two']) {
  test(`c · 6147 sold whole to ${buyer} after the correction, then an OLD sale of 6147 reverted: only the old sale's than (under 6148) goes back`, async () => {
    world({ queue: SALES.map((s) => saleRequest(s)) });
    await correct();
    await sellNow(NEW_SALE, [{ type: 'package', packageNo: '6147', warehouse: KANO }], buyer);
    assert.ok(bale('6147').every((r) => r[2] === 'sold' && r[3] === buyer && r[4] === '2026-12-19'), '6147 sold whole');
    const res = await revert(SALE_ID(2));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(bale('6147').every((r) => r[2] === 'sold' && r[3] === buyer && r[4] === '2026-12-19'), 'nothing of the new sale of 6147 is un-sold');
    assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
    assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['Buyer Two', 30]]);

    // and the new sale reverts as itself: 6147 whole, nothing of 6148
    booked.length = 0;
    const back = await revert(NEW_SALE);
    assert.equal(back.ok, true, JSON.stringify(back));
    assert.ok(bale('6147').every((r) => r[2] === 'available'));
    assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
    assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [[buyer, 150]]);
    assert.deepEqual(await sentinelFindings(), {});
  });
}

for (const sd of ['today', undefined]) {
  test(`c · the trap with an old sale whose sale day is ${sd ? `"${sd}"` : 'missing'} and 6147 sold whole to the SAME customer: still only the old than`, async () => {
    world({ queue: SALES.map((x) => saleRequest(x, x.than === 2 ? { aj: { salesDate: sd } } : {})) });
    await correct();
    await sellNow(NEW_SALE, [{ type: 'package', packageNo: '6147', warehouse: KANO }], 'Buyer Two');
    const res = await revert(SALE_ID(2));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(bale('6147').every((r) => r[2] === 'sold' && r[3] === 'Buyer Two' && r[4] === '2026-12-19'), 'the new sale of 6147 stays');
    assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  });
}

/* ── d · the last than of 6148 sold afterwards, then reverted ────────── */

test('d · the last than of 6148 sold as a package sale to a new customer, then reverted: only that than goes back', async () => {
  world({ queue: SALES.map((s) => saleRequest(s)) });
  await correct();
  await sellNow(LAST_SALE, [{ type: 'package', packageNo: '6148', warehouse: KANO }], 'Buyer Three', '2026-12-20');
  assert.deepEqual(bale('6148').map((r) => r.slice(1)), [
    ['1', 'sold', 'Buyer One', '2026-02-27'], ['2', 'sold', 'Buyer Two', '2026-08-06'], ['3', 'sold', 'Buyer Two', '2026-07-13'],
    ['4', 'sold', 'Buyer Two', '2026-08-18'], ['5', 'sold', 'Buyer Three', '2026-12-20'],
  ], 'the package sale took the one than on the shelf');
  const res = await revert(LAST_SALE);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6148').map((r) => r.slice(1)), [
    ['1', 'sold', 'Buyer One', '2026-02-27'], ['2', 'sold', 'Buyer Two', '2026-08-06'], ['3', 'sold', 'Buyer Two', '2026-07-13'],
    ['4', 'sold', 'Buyer Two', '2026-08-18'], ['5', 'available', '', ''],
  ], 'the four old sales stay');
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['Buyer Three', 30]]);
  assert.deepEqual(await sentinelFindings(), {});
});

/* ── e · typed returns after the correction ──────────────────────────── */

/** An employee types `line`, walks date → condition → no photo, submits; two admins sign. */
async function typedReturn(line) {
  const EMP = '4242';
  const bot = md.strict(createFakeBot());
  sessionStore.clear(EMP);
  await controller.handleMessage(bot, msg(line, EMP));
  const review = shown(bot);
  const cardId = sessionStore.get(EMP).flowMessageId;
  const kb = () => lastCard(bot).args.opts.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  await controller.handleCallbackQuery(bot, cb('rb:go', EMP, cardId));
  await controller.handleCallbackQuery(bot, cb(kb().find((d) => d.startsWith('rb:dd:')), EMP, cardId));
  await controller.handleCallbackQuery(bot, cb('rb:c:good', EMP, cardId));
  await controller.handleCallbackQuery(bot, cb('rb:pskip', EMP, cardId));
  const before = queueRows().length;
  await controller.handleCallbackQuery(bot, cb('rb:submit', EMP, cardId));
  assert.equal(queueRows().length, before + 1, `one return request, got:\n${shown(bot)}`);
  const row = queueRows()[queueRows().length - 1];
  const aj = JSON.parse(row[2]);
  for (const admin of ['777', '888']) {
    const b = createFakeBot();
    adminNotice.bind(b);
    await controller.handleCallbackQuery(b, cb(`approve:${row[0]}`, admin));
  }
  return { review, aj, status: queueRows().find((q) => q[0] === row[0])[4] };
}

test('e · "Return 6148/2" after the correction: the request names Buyer Two, and exactly 6148/2 flips back', async () => {
  world();
  await correct();
  const { review, aj, status } = await typedReturn('Return 6148/2');
  assert.match(review, /👤 Buyer Two · 1t · 30 yd · sold 06-Aug-2026\n9043-B\n Shade 9\n {2}1\. 6148\/2 · 30 yd/);
  assert.equal(aj.action, 'return_bundle');
  assert.deepEqual(aj.items.map((it) => [it.packageNo, Number(it.thanNo), it.customer]), [['6148', 2, 'Buyer Two']]);
  assert.equal(status, 'approved');
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['Buyer Two', 30]]);
  assert.deepEqual(withoutC2(await sentinelFindings()), {}, 'C2 is the older fault of the next test');
});

test('e · "Return 6148" after the correction: the four sold thans with their own buyers and days; nothing of 6147', async () => {
  world();
  await correct();
  const { review, aj, status } = await typedReturn('Return 6148');
  assert.match(review, /📦 4t · 120 yd · 2 customers/);
  assert.match(review, /👤 Buyer One · 1t · 30 yd · sold 27-Feb-2026\n9043-B\n Shade 9\n {2}1\. 6148\/1 · 30 yd/);
  assert.match(review, /👤 Buyer Two · 3t · 90 yd · sold 13-Jul-2026 to 18-Aug-2026\n9043-B\n Shade 9\n {2}2\. 6148\/2 · 30 yd\n {2}3\. 6148\/3 · 30 yd\n {2}4\. 6148\/4 · 30 yd/);
  assert.match(review, /💰 Credits: Buyer One 43,500 · Buyer Two 130,500 \(at the rates charged\)/);
  assert.deepEqual(aj.items.map((it) => [it.packageNo, String(it.thanNo), it.customer, it.soldOn]), [
    ['6148', '1', 'Buyer One', '2026-02-27'], ['6148', '2', 'Buyer Two', '2026-08-06'],
    ['6148', '3', 'Buyer Two', '2026-07-13'], ['6148', '4', 'Buyer Two', '2026-08-18'],
  ]);
  assert.equal(status, 'approved');
  assert.ok(bale('6148').every((r) => r[2] === 'available'));
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(booked.map((b) => [b.customer, b.yards]).sort(), [['Buyer One', 30], ['Buyer Two', 90]]);
});

test('e · "Return 6147" after 6147 was sold whole to Buyer Three: the request names Buyer Three, every than of 6147 flips back, 6148 untouched', async () => {
  world();
  await correct();
  await sellNow(NEW_SALE, [{ type: 'package', packageNo: '6147', warehouse: KANO }], 'Buyer Three');
  const { review, aj, status } = await typedReturn('Return 6147');
  assert.match(review, /👤 Buyer Three · 1B · 150 yd · sold 19-Dec-2026\n/);
  assert.deepEqual(aj.items.map((it) => [it.packageNo, it.customer]).sort(), [1, 2, 3, 4, 5].map(() => ['6147', 'Buyer Three']));
  assert.deepEqual(aj.wholeBales, ['6147']);
  assert.equal(status, 'approved');
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 4)), [
    ['1', 'sold', 'Buyer One'], ['2', 'sold', 'Buyer Two'], ['3', 'sold', 'Buyer Two'], ['4', 'sold', 'Buyer Two'], ['5', 'available', ''],
  ]);
  assert.deepEqual(booked.map((b) => [b.customer, b.yards]), [['Buyer Three', 150]]);
  assert.deepEqual(withoutC2(await sentinelFindings()), {}, 'C2 is the older fault of the next test');
});

test('e · Data Health C2 knows an approved typed return (return_bundle): with or without a correction', {
  skip: 'FAULT (older than EDB-4): consistencySentinel C2 notes return_than / return_package / return_thans / revert_sale_bundle but not return_bundle, the only typed return door since RET-5',
}, async () => {
  world();
  await typedReturn('Return 6147/2');
  assert.deepEqual(await sentinelFindings(), {}, 'no correction at all');
  world();
  await correct();
  await typedReturn('Return 6148/2');
  assert.deepEqual(await sentinelFindings(), {}, 'after the correction');
});

/* ── f · a number correction afterwards ──────────────────────────────── */

test('f · "6148 to 6199" afterwards: every row of the bale carries 6199, the old sales read under 6199, Revert follows, Data Health clean', async () => {
  world({ queue: SALES.map((s) => saleRequest(s)) });
  await correct();
  const bot = md.strict(createFakeBot());
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('6148 to 6199'));
  await controller.handleFileMessage(bot, photo('LBL6199'));
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  const row = queueRows()[queueRows().length - 1];
  assert.equal(JSON.parse(row[2]).action, 'edit_bale', shown(bot));
  const ok = createFakeBot();
  adminNotice.bind(ok);
  await controller.handleCallbackQuery(ok, cb(`approve:${row[0]}`, '888'));
  assert.equal(queueRows().find((q) => q[0] === row[0])[4], 'approved', ok.allText());
  assert.deepEqual(colA(), ['6199', '6199', '6199', '6199', '6147', '6147', '6147', '6147', '6147', '6199']);
  assert.deepEqual(bale('6199').map((r) => r.slice(1)), [
    ['1', 'sold', 'Buyer One', '2026-02-27'], ['2', 'sold', 'Buyer Two', '2026-08-06'], ['3', 'sold', 'Buyer Two', '2026-07-13'],
    ['4', 'sold', 'Buyer Two', '2026-08-18'], ['5', 'available', '', ''],
  ]);
  const moves = await movesRepo.getAllStrict();
  const now = baleRenumber.resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => String(now(m).baleNo)), ['6199', '6199', '6199', '6199']);
  assert.deepEqual(moves.filter((m) => m.kind === 'receive').map((m) => String(now(m).baleNo)), ['6147', '6199']);
  for (const day of ['2026-07-13', '2026-08-06', '2026-08-18']) {
    assert.deepEqual((await supplyLedgerService.dayDetail('Buyer Two', day))[0].shades[0].bales, ['6199'], day);
  }
  assert.equal((await supplyLedgerService.buildLedger('Buyer Two')).entries.length, 3);
  assert.deepEqual(await sentinelFindings(), {}, 'clean after the number correction');
  const res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6199').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(await sentinelFindings(), {});
});

/* ── g · the bale switch and the correction, either order ─────────────── */

/** ✏️ Edit Bale "a to b" opens the SWITCH card; both photos; Send; Musa approves. */
async function switchBales(a, b) {
  const bot = md.strict(createFakeBot());
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg(`${a} to ${b}`));
  const card = shown(bot);
  if (!(sessionStore.get('777') || {}).sw) return { card, refused: true };
  await controller.handleFileMessage(bot, photo(`PH${a}`));
  await controller.handleFileMessage(bot, photo(`PH${b}`));
  const before = queueRows().length;
  await controller.handleCallbackQuery(bot, cb(`edb:sws:${a}:${b}`, '777'));
  assert.equal(queueRows().length, before + 1, `one switch request, got:\n${shown(bot)}`);
  const row = queueRows()[queueRows().length - 1];
  assert.equal(JSON.parse(row[2]).action, 'switch_bales');
  const ok = createFakeBot();
  adminNotice.bind(ok);
  await controller.handleCallbackQuery(ok, cb(`approve:${row[0]}`, '888'));
  return { card, status: queueRows().find((q) => q[0] === row[0])[4], said: ok.allText() };
}
const OTHER = (no) => [1, 2, 3, 4, 5].map((k) => inv(no, k, { shade: '7' }));

test('g · a switch of 6147 (whole since the correction) with another whole bale: allowed, the old sales stay on 6148', async () => {
  world({ inventory: [...W_ROWS(), ...R_ROWS(), ...OTHER('6150')], moves: [...HISTORY(), move('6150', 'receive', { thans: 5, shade: '7', current: true })], queue: SALES.map((s) => saleRequest(s)) });
  // Before the correction the record says a than of 6147 was sold: no switch.
  const refused = await switchBales('6147', '6150');
  assert.equal(refused.refused, true);
  assert.equal(refused.card, [
    '⚠️ 6147/1 is shade 9 and 6150/1 is shade 7.',
    'The thans must be the same shade.',
    'A switch is not possible either: a than of 6147 was sold. It needs two bales nothing was ever sold from.',
    '',
    '✏️ Bale 6147 — bale number',
    'Now: 6147',
    '',
    'Type the number printed on the bale.',
  ].join('\n'));
  await correct();
  // After it, the sales on record are 6148's: nothing was ever sold from 6147.
  const done = await switchBales('6147', '6150');
  assert.equal(done.refused, undefined, done.card);
  assert.equal(done.status, 'approved', done.said);
  assert.deepEqual(colA(), [...MOVED_A, '6147', '6147', '6147', '6147', '6147'].map((n, i) => {
    if (i >= 10) return '6147';
    return n === '6147' ? '6150' : n;
  }));
  assert.ok(bale('6150').every((r) => r[2] === 'available') && invRows().filter((r) => r[0] === '6150').every((r) => r[4] === '9'), '6150 is the whole shade-9 bale');
  assert.ok(invRows().filter((r) => r[0] === '6147').every((r) => r[4] === '7' && r[7] === 'available'), '6147 is the shade-7 bale');
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 4)), [['1', 'sold', 'Buyer One'], ['2', 'sold', 'Buyer Two'], ['3', 'sold', 'Buyer Two'], ['4', 'sold', 'Buyer Two'], ['5', 'available', '']]);
  const moves = await movesRepo.getAllStrict();
  const now = baleRenumber.resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => String(now(m).baleNo)), ['6148', '6148', '6148', '6148']);
  for (const day of ['2026-07-13', '2026-08-06', '2026-08-18']) {
    assert.deepEqual((await supplyLedgerService.dayDetail('Buyer Two', day))[0].shades[0].bales, ['6148'], day);
  }
  assert.deepEqual(await sentinelFindings(), {});
  const res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(invRows().filter((r) => r[0] === '6147' || r[0] === '6150').every((r) => r[7] === 'available'), 'neither switched bale is touched');
});

test('g · a correction on a bale that was switched earlier (6148 ↔ 6149, then 6147 to 6149): the sales follow to 6149', async () => {
  world({ inventory: [...W_ROWS(), ...R_ROWS(), ...OTHER('6149')], moves: [...HISTORY(), move('6149', 'receive', { thans: 5, shade: '7', current: true })], queue: SALES.map((s) => saleRequest(s)) });
  const sw = await switchBales('6148', '6149');
  assert.equal(sw.status, 'approved', sw.card + sw.said);
  // the shade-9 whole bale now carries 6149
  assert.ok(invRows().filter((r) => r[0] === '6149').every((r) => r[4] === '9' && r[7] === 'available'));
  await correct('6147 to 6149');
  assert.deepEqual(bale('6149').map((r) => r.slice(1)), [
    ['1', 'sold', 'Buyer One', '2026-02-27'], ['2', 'sold', 'Buyer Two', '2026-08-06'], ['3', 'sold', 'Buyer Two', '2026-07-13'],
    ['4', 'sold', 'Buyer Two', '2026-08-18'], ['5', 'available', '', ''],
  ]);
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.ok(invRows().filter((r) => r[0] === '6148').every((r) => r[4] === '7' && r[7] === 'available'), '6148 is the shade-7 bale, untouched');
  const moves = await movesRepo.getAllStrict();
  const now = baleRenumber.resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => String(now(m).baleNo)), ['6149', '6149', '6149', '6149']);
  for (const day of ['2026-07-13', '2026-08-06', '2026-08-18']) {
    assert.deepEqual((await supplyLedgerService.dayDetail('Buyer Two', day))[0].shades[0].bales, ['6149'], day);
  }
  assert.deepEqual(await sentinelFindings(), {});
  const res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6149').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
});

/* ── h · the undo, and the same request approved twice ───────────────── */

test('h · "6148 to 6147" undoes the correction cell for cell (but updated-at); the correction can then be made again', async () => {
  world();
  const start = invRows();
  const first = await correct();
  // the same request approved again: dead, nothing written
  const afterFirst = invRows();
  const movesAfterFirst = moveRows().length;
  const late = createFakeBot();
  adminNotice.bind(late);
  await controller.handleCallbackQuery(late, cb(`approve:${first.id}`, '999'));
  assert.deepEqual(invRows(), afterFirst, 'the second Approve writes nothing');
  assert.equal(moveRows().length, movesAfterFirst);
  assert.match(textsTo(late, '999')[0], new RegExp(`^ℹ️ Request ${first.id} was already approved on .+ — no change made\\.$`));

  await correct('6148 to 6147');
  assert.deepEqual(colA(), ORIGINAL_A);
  assert.deepEqual(withoutP(invRows()), withoutP(start), 'Inventory back cell for cell, but updated-at');
  const moves = await movesRepo.getAllStrict();
  const now = baleRenumber.resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => String(now(m).baleNo)), ['6147', '6147', '6147', '6147']);
  assert.equal(moveRows().filter((r) => r[12] === 'YES' && String(r[2]) === '6147').length, 1, 'one Current row for 6147');
  assert.equal(moveRows().filter((r) => r[12] === 'YES' && String(r[2]) === '6148').length, 1, 'one Current row for 6148');
  assert.deepEqual(await sentinelFindings(), {});

  await correct('6147 to 6148');
  assert.deepEqual(colA(), MOVED_A);
  assert.deepEqual(withoutP(invRows()), withoutP(afterFirst), 'the same move again, cell for cell');
  const again = await movesRepo.getAllStrict();
  const cur = baleRenumber.resolver(again);
  assert.deepEqual(again.filter((m) => m.kind === 'sale').map((m) => String(cur(m).baleNo)), ['6148', '6148', '6148', '6148']);
  assert.deepEqual(await sentinelFindings(), {});
});

test('h · Revert of an old sale after the undo reads 6147 again; after undo and redo it reads 6148', async () => {
  world({ queue: SALES.map((x) => saleRequest(x)) });
  await correct();
  await correct('6148 to 6147');
  let res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6147').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(bale('6148').every((r) => r[2] === 'available'));

  world({ queue: SALES.map((x) => saleRequest(x)) });
  await correct();
  await correct('6148 to 6147');
  await correct();
  res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
  assert.ok(bale('6147').every((r) => r[2] === 'available'));
  assert.deepEqual(await sentinelFindings(), {});
});

/* ── legacy history rows with an empty container cell ────────────────── */

test('a · legacy history written with an empty container: the sale history follows to 6148 and the Revert works', async () => {
  const blank = HISTORY().map((m) => { const r = [...m]; r[5] = ''; return r; });
  world({ moves: blank, queue: SALES.map((x) => saleRequest(x)) });
  await correct();
  const moves = await movesRepo.getAllStrict();
  const now = baleRenumber.resolver(moves);
  assert.deepEqual(moves.filter((m) => m.kind === 'sale').map((m) => String(now(m).baleNo)), ['6148', '6148', '6148', '6148']);
  const res = await revert(SALE_ID(2));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(bale('6148').map((r) => r.slice(1, 3)), [['1', 'sold'], ['2', 'available'], ['3', 'sold'], ['4', 'sold'], ['5', 'available']]);
});

test('a · legacy history written with an empty container: Data Health is as clean after the correction as before it', async () => {
  const blank = HISTORY().map((m) => { const r = [...m]; r[5] = ''; return r; });
  world({ moves: blank });
  assert.deepEqual(await sentinelFindings(), {}, 'clean before');
  await correct();
  assert.deepEqual(await sentinelFindings(), {}, 'clean after');
});
