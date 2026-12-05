'use strict';

/**
 * MIX-1 pkg R — the report and audit SCREENS with a no-shade group, driven
 * through the REAL controller (owner, 04-Dec-2026: a bale of mixed colours
 * keeps an EMPTY shade cell; screens call the group "Mixed").
 *
 * Pinned first, on the code before the change: every real-shade line
 * prints byte for byte as before. Then the no-shade group on each screen:
 *  - 🎨 Stock by shade: chip `Mixed (3B · 1 sold)`, card header `*Mixed*`;
 *  - 🔍 Warehouse Audit → 🔬 Deep inspect: design chip `· Mixed` (was
 *    `· 0sh`), shade tile `🎨 Mixed (3b · 15t)`, bale-list header and bale
 *    card `· Mixed`;
 *  - 🏬 Store Sales / 📒 Customer Supplies day cards: `• Mixed ×1B (…)`,
 *    the full details `· Mixed`;
 *  - 📦 Supply Details by design: header `· Mixed`, row `• Mixed ×1B`;
 *  - 🚚 Pending Supply (a STORED cart): `/ Mixed ×` for a DEFAULT line, an
 *    empty shade still omitted;
 *  - 📈 Sales Browser supply detail: `90253-A Mixed × 2`, an empty shade
 *    still omitted.
 * Keys and callbacks do not change (the session keys '—' are asserted).
 *
 * Offline: fake sheets, fake bot, stub intent. Made-up names and numbers.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
function than(pkg, design, shade, thanNo, wh, { status = 'available', batch = 'Dec26B', soldTo = '', soldDate = '', price = 0 } = {}) {
  return [pkg, 'SA/2521', '', design, shade, thanNo, 30, status, wh, price, '2026-12-02', soldTo, soldDate, 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-02', '', '', batch, ''];
}
function bale(pkg, design, shade, wh, opts = {}) {
  return [1, 2, 3, 4, 5].map((n) => than(pkg, design, shade, n, wh, opts));
}
const INVENTORY = [INV_HEADER,
  // no-shade stock
  ...bale('2001', '90253-A', '', 'IDUMOTA'), ...bale('2002', '90253-A', '', 'IDUMOTA'), ...bale('2003', '90253-A', '', 'IDUMOTA'),
  // real shades
  ...bale('9001', '9006', '3', 'IDUMOTA', { batch: 'Jul26', price: 1500 }), ...bale('9002', '9006', '3', 'IDUMOTA', { batch: 'Jul26', price: 1500 }),
  ...bale('9003', '9006', 'Navy Blue', 'IDUMOTA', { batch: 'Jul26', price: 1500 }),
  // one design holding a no-shade bale and a shade-3 bale
  ...bale('7701', '77014', '', 'IDUMOTA'), ...bale('7702', '77014', '3', 'IDUMOTA'),
  // sold
  ...bale('2005', '90253-A', '', 'IDUMOTA', { status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-01', price: 1400 }),
  ...bale('9005', '9006', '3', 'IDUMOTA', { status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-01', batch: 'Jul26', price: 1500 }),
];
const USERS = [
  ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'],
  ['777', 'Krishna', 'admin', '', 'all', 'active', '', 'Sales', 'IDUMOTA', '', '', ''],
];
const CUSTOMERS = [
  ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
  ['C-1', 'ABBA', '0800', 'Kano', 'Retail', 0, 0, 'COD', '', 'active', '', '', '', '', ''],
];

installFakeSheets(createFakeSheets({ Inventory: INVENTORY, Users: USERS, Customers: CUSTOMERS }));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
require(path.join(SRC, 'utils/typedRouter')).forceMode('0');
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));

const ADMIN = '777';

function screens(bot) {
  return bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
}
function lastText(bot) {
  const s = screens(bot).pop();
  return (s && s.args.text) || '';
}
function lastKb(bot) {
  const s = screens(bot).filter((c) => c.args.opts && c.args.opts.reply_markup).pop();
  return s ? s.args.opts.reply_markup.inline_keyboard.flat() : [];
}
function driver() {
  const bot = createFakeBot();
  const lastId = () => 1000 + bot.calls.filter((c) => c.method === 'sendMessage').length;
  const tap = (data) => controller.handleCallbackQuery(bot, cb(data, ADMIN, lastId()));
  const tapBtn = async (pred, what) => {
    const btn = lastKb(bot).find(pred);
    assert.ok(btn, `no button for ${what}; have: ${lastKb(bot).map((b) => `${b.text}|${b.callback_data}`).join(' , ')}`);
    await tap(btn.callback_data);
    return btn;
  };
  return { bot, tap, tapBtn };
}

/* ───────────────────────── 🎨 Stock by shade ───────────────────────── */

async function sdsTo(design) {
  sessionStore.clear(ADMIN);
  const d = driver();
  await d.tap('sds:start');
  await d.tapBtn((b) => /IDUMOTA/.test(b.text), 'IDUMOTA');
  await d.tapBtn((b) => b.callback_data.startsWith('sds:d:') && b.text.includes(` ${design} `), design);
  return d;
}

test('stock by shade: a real shade chip and card header print as before (pin)', async () => {
  const d = await sdsTo('9006');
  const chips = lastKb(d.bot).filter((b) => b.callback_data.startsWith('sds:s:')).map((b) => b.text);
  assert.deepEqual(chips, ['3 (2B · 1 sold)', 'Navy Blue (1B · 0 sold)']);
  await d.tapBtn((b) => b.text === '3 (2B · 1 sold)', 'shade 3');
  assert.ok(lastText(d.bot).startsWith('📦 *9006 — IDUMOTA*\nShade *3*\n'), lastText(d.bot));
});

test('stock by shade: the no-shade chip reads Mixed, the card header reads *Mixed* alone; the key stays —', async () => {
  const d = await sdsTo('90253-A');
  const chips = lastKb(d.bot).filter((b) => b.callback_data.startsWith('sds:s:'));
  assert.deepEqual(chips.map((b) => `${b.text}|${b.callback_data}`), ['Mixed (3B · 1 sold)|sds:s:0']);
  assert.deepEqual(sessionStore.get(ADMIN)._shades, ['—'], 'the session key is unchanged');
  await d.tapBtn((b) => b.callback_data === 'sds:s:0', 'Mixed');
  const text = lastText(d.bot);
  assert.ok(text.startsWith('📦 *90253-A — IDUMOTA*\n*Mixed*\n'), text);
  assert.match(text, /2001, 2002, 2003/, 'the no-shade rows are still found');
});

/* ───────────────────────── 🔍 Warehouse Audit → 🔬 Deep inspect ───────────────────────── */

async function waiInspect() {
  sessionStore.clear(ADMIN);
  const d = driver();
  await d.tap('act:warehouse_audit');
  // The location step is skipped once a location is remembered.
  if (lastKb(d.bot).some((b) => b.callback_data.startsWith('wai:loc:'))) {
    await d.tapBtn((b) => b.callback_data.startsWith('wai:loc:') && /Lagos/.test(b.text), 'Lagos');
  }
  await d.tapBtn((b) => b.callback_data.startsWith('wai:wh:') && /IDUMOTA/.test(b.text), 'IDUMOTA');
  await d.tapBtn((b) => b.callback_data === 'wai:inspect', 'Deep inspect');
  return d;
}

test('deep inspect: real-shade design chip, shade tile, bale list and bale card print as before (pin)', async () => {
  const d = await waiInspect();
  const chips = lastKb(d.bot).filter((b) => b.callback_data.startsWith('wai:design:')).map((b) => b.text);
  assert.ok(chips.includes('🎨 9006 · 3b · 2sh'), chips.join(' , '));
  assert.ok(chips.includes('🎨 77014 · 2b · 1sh'), chips.join(' , '));
  await d.tapBtn((b) => b.text === '🎨 9006 · 3b · 2sh', '9006');
  const tiles = lastKb(d.bot).filter((b) => b.callback_data.startsWith('wai:shade:')).map((b) => b.text);
  assert.deepEqual(tiles, ['🎨 3 (2b · 10t)', '🎨 Navy Blue (1b · 5t)']);
  await d.tapBtn((b) => b.text === '🎨 3 (2b · 10t)', 'shade 3');
  assert.ok(lastText(d.bot).startsWith('🔍 9006 · 3 — IDUMOTA · bale-mode\n'), lastText(d.bot));
  await d.tapBtn((b) => b.callback_data === 'wai:bale:0', 'bale 0');
  assert.ok(lastText(d.bot).startsWith('📦 Bale 9001 — 9006 · 3\n'), lastText(d.bot));
  await d.tapBtn((b) => b.callback_data === 'wai:open', 'Open');
  assert.ok(lastText(d.bot).startsWith('📦 Bale 9001 — 9006 · 3\n'), lastText(d.bot));
});

test('deep inspect: a design with no named shade ends "· Mixed"; a design with one keeps its count', async () => {
  const d = await waiInspect();
  const chips = lastKb(d.bot).filter((b) => b.callback_data.startsWith('wai:design:')).map((b) => b.text);
  assert.ok(chips.includes('🎨 90253-A · 3b · Mixed'), chips.join(' , '));
  assert.ok(!chips.some((t) => /0sh/.test(t)), chips.join(' , '));
});

test('deep inspect: the no-shade tile, bale list and bale card read Mixed; the key stays —', async () => {
  const d = await waiInspect();
  await d.tapBtn((b) => b.text.startsWith('🎨 90253-A'), '90253-A');
  const tiles = lastKb(d.bot).filter((b) => b.callback_data.startsWith('wai:shade:'));
  assert.deepEqual(tiles.map((b) => `${b.text}|${b.callback_data}`), ['🎨 Mixed (3b · 15t)|wai:shade:0']);
  assert.deepEqual(sessionStore.get(ADMIN)._shades, [{ shade: '—' }], 'the session key is unchanged');
  await d.tapBtn((b) => b.callback_data === 'wai:shade:0', 'Mixed');
  assert.equal(sessionStore.get(ADMIN).shade, '—');
  assert.ok(lastText(d.bot).startsWith('🔍 90253-A · Mixed — IDUMOTA · bale-mode\n3 bales · 15 thans · 450 yds available\n'), lastText(d.bot));
  await d.tapBtn((b) => b.callback_data === 'wai:bale:0', 'bale 0');
  assert.ok(lastText(d.bot).startsWith('📦 Bale 2001 — 90253-A · Mixed\n'), lastText(d.bot));
  await d.tapBtn((b) => b.callback_data === 'wai:open', 'Open');
  assert.ok(lastText(d.bot).startsWith('📦 Bale 2001 — 90253-A · Mixed\n'), lastText(d.bot));
});

test('deep inspect: a design with both groups lists the shade tile and the Mixed tile', async () => {
  const d = await waiInspect();
  await d.tapBtn((b) => b.text.startsWith('🎨 77014'), '77014');
  const tiles = lastKb(d.bot).filter((b) => b.callback_data.startsWith('wai:shade:')).map((b) => b.text);
  assert.deepEqual(tiles.sort(), ['🎨 3 (1b · 5t)', '🎨 Mixed (1b · 5t)']);
});

/* ───────────────────────── 🏬 Store Sales + 📒 Customer Supplies ───────────────────────── */

test('store sales day card: Shade 3 as before; the no-shade line reads • Mixed', async () => {
  sessionStore.clear(ADMIN);
  const d = driver();
  await d.tap('act:store_sales');
  await d.tapBtn((b) => /IDUMOTA/.test(b.text), 'IDUMOTA');
  await d.tapBtn((b) => b.callback_data.startsWith('sfs:d:'), 'the day');
  const text = lastText(d.bot);
  assert.match(text, /\n {2}• Shade 3 ×1B \(9005\)/, 'pin');
  assert.match(text, /\n {2}• Mixed ×1B \(2005\)/);
  assert.doesNotMatch(text, /Shade —/);
});

test('customer supplies: summary and full details print Shade 3 as before and Mixed for no shade', async () => {
  sessionStore.clear(ADMIN);
  const d = driver();
  await d.tap('act:sold_bales_lookup');
  await d.tapBtn((b) => /ABBA/.test(b.text), 'ABBA');
  await d.tapBtn((b) => b.callback_data.startsWith('sbl:d:'), 'the day');
  let text = lastText(d.bot);
  assert.match(text, /\n • Shade 3 ×1B \(9005\)\n/, 'pin');
  assert.match(text, /\n • Mixed ×1B \(2005\)\n/);
  await d.tapBtn((b) => b.callback_data === 'sbl:full', 'Full details');
  text = lastText(d.bot);
  assert.match(text, /📦 \*Bale 9005\* — 9006 · 3\n/, 'pin');
  assert.match(text, /📦 \*Bale 2005\* — 90253-A · Mixed\n/);
  assert.doesNotMatch(text, /· —/);
});

/* ───────────────────────── 📦 Supply Details by design ───────────────────────── */

async function sdgDetail(design) {
  sessionStore.clear(ADMIN);
  const d = driver();
  await d.tap('act:supply_details');
  await d.tap('sd:design');
  await d.tap('sdv:design_datewise');
  await d.tapBtn((b) => b.callback_data === 'sdg:ct:all', 'All containers');
  await d.tapBtn((b) => b.callback_data.startsWith('sdg:d:') && b.text.includes(design), design);
  const header = lastText(d.bot);
  await d.tapBtn((b) => b.callback_data.startsWith('sdg:t:'), 'the day');
  await d.tapBtn((b) => b.callback_data.startsWith('sdg:c:'), 'the customer');
  return { header, detail: lastText(d.bot) };
}

test('supply details by design: a real shade prints · Shade 3 and • Shade 3 as before (pin)', async () => {
  const { header, detail } = await sdgDetail('9006');
  assert.match(header, /📦 \*9006\* · Shade 3\n/);
  assert.match(detail, /\n • Shade 3 ×1B \(9005\)\n/);
});

test('supply details by design: the no-shade header and row read Mixed', async () => {
  const { header, detail } = await sdgDetail('90253-A');
  assert.match(header, /📦 \*90253-A\* · Mixed\n/);
  assert.match(detail, /\n • Mixed ×1B \(2005\)\n/);
  assert.doesNotMatch(header + detail, /Shade —/);
});

/* ───────────────────────── 🚚 Pending Supply + 📈 Sales Browser ───────────────────────── */

const CART = [
  { design: '90253-A', shade: 'DEFAULT', shadeName: '', quantity: 2 },
  { design: '9006', shade: '3', shadeName: 'Navy Blue', quantity: 1 },
  { design: '77014', shade: '', shadeName: '', quantity: 1 },
  { design: '9006', shade: '3', shadeName: '', quantity: 1 },
];

test('pending supply card: a named or real shade as before, DEFAULT reads Mixed, an empty shade stays omitted', async () => {
  sessionStore.clear(ADMIN);
  await approvalQueueRepository.append({
    requestId: 'REQ-MIX-1', user: ADMIN, riskReason: 'x', status: 'pending',
    actionJSON: { action: 'supply_request', warehouse: 'IDUMOTA', customer: 'ABBA', salesperson: 'Krishna', salesDate: '2026-12-04', stage: 'admin_review', cart: CART },
  });
  const d = driver();
  await d.tap('act:sales_workflow');
  await d.tapBtn((b) => b.callback_data === 'swv:s:REQ-MIX-1', 'the request');
  const text = lastText(d.bot);
  assert.match(text, /\n {3}• 9006 \/ Navy Blue × 1B\n/, 'pin: the name wins');
  assert.match(text, /\n {3}• 9006 \/ 3 × 1B\n/, 'pin: a real shade');
  assert.match(text, /\n {3}• 77014 × 1B\n/, 'pin: an empty request shade is omitted');
  assert.match(text, /\n {3}• 90253-A \/ Mixed × 2B\n/);
  assert.doesNotMatch(text, /DEFAULT/);
});

test('sales browser supply detail: sh 3 as before, a stand-in reads Mixed, an empty shade stays omitted', async () => {
  sessionStore.clear(ADMIN);
  const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
  const orig = approvalQueueRepository.getResolved;
  approvalQueueRepository.getResolved = async () => [{
    requestId: 'SUP-MIX', user: '4242', status: 'approved', createdAt: `${TODAY}T10:00:00Z`, resolvedAt: '',
    actionJSON: { action: 'supply_request', customer: 'ABBA', warehouse: 'IDUMOTA', salesperson: 'Abdul', salesDate: TODAY, stage: 'completed', cart: CART },
  }];
  try {
    const d = driver();
    await d.tap('act:sales_browser');
    await d.tap('sbr:tab:supplies');
    await d.tap(`sbr:day:${TODAY}`);
    await d.tapBtn((b) => b.callback_data.startsWith('sbr:itm:'), 'the supply');
    const text = lastText(d.bot).replace(/\\/g, '');
    assert.match(text, /\n {2}• 9006 sh 3 × 1\n/, 'pin');
    assert.match(text, /\n {2}• 77014 × 1\n/, 'pin: an empty shade is omitted');
    assert.match(text, /\n {2}• 90253-A Mixed × 2\n/);
    assert.doesNotMatch(text, /DEFAULT/);
  } finally {
    approvalQueueRepository.getResolved = orig;
  }
});
