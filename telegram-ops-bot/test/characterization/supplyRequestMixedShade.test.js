'use strict';

/**
 * MIX-1 (owner, 04-Dec-2026) — the 📦 Supply Request for a design whose
 * bales have an EMPTY shade cell (a bale of mixed colours). Driven through
 * the REAL controller, store → design → shade → quantity → cart → checkout →
 * submit → Dispatch → admin → supplier.
 *
 * Pinned: every screen reads `Mixed` for the no-shade line (the shade chip,
 * the quantity card header, the cart, the confirmation, the receipt, the
 * Dispatch card, the admins' message, the 🛂 card rebuilt from the stored
 * row, the assignment card, the 🗑️ Remove toast); the stored cart line still
 * carries the key `DEFAULT`; every callback is unchanged; a real shade next
 * to it prints exactly as before.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,abdul,musa';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
function than(pkg, design, shade, thanNo, wh, { batch = 'Dec26B', price = 0 } = {}) {
  return [pkg, 'SA/2521', '', design, shade, thanNo, 30, 'available', wh, price, '2026-12-02', '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-02', '', '', batch, ''];
}
function bale(pkg, design, shade, wh, opts) {
  return [1, 2, 3, 4, 5].map((i) => than(pkg, design, shade, i, wh, opts));
}
const INVENTORY = [INV_HEADER,
  ...bale('2001', '90253-A', '', 'IDUMOTA'), ...bale('2002', '90253-A', '', 'IDUMOTA'), ...bale('2003', '90253-A', '', 'IDUMOTA'),
  ...bale('9001', '9006', '3', 'IDUMOTA', { batch: 'Jul26', price: 1500 }), ...bale('9002', '9006', '3', 'IDUMOTA', { batch: 'Jul26', price: 1500 }),
  ...bale('9003', '9006', 'Navy Blue', 'IDUMOTA', { batch: 'Jul26', price: 1500 }),
  ...bale('7701', '77014', '', 'IDUMOTA'), ...bale('7702', '77014', '3', 'IDUMOTA'),
];
const USERS = [
  ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'],
  ['777', 'Krishna', 'admin', '', 'all', 'active', '', 'Sales', 'IDUMOTA', '', '', ''],
  ['888', 'Musa', 'admin', '', 'all', 'active', '', 'Sales', 'IDUMOTA', '', '', ''],
  ['abdul', 'Abdul', 'employee', '', 'branch_only', 'active', '', 'Dispatch', 'IDUMOTA', '', '', ''],
];
const CUSTOMERS = [
  ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
  ['C-1', 'ABBA', '0800', 'Kano', 'Retail', 0, 0, 'COD', '', 'active', '', '', '', '', ''],
];

const fake = createFakeSheets({ Inventory: INVENTORY, Users: USERS, Customers: CUSTOMERS });
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
require(path.join(SRC, 'utils/typedRouter')).forceMode('0');
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));

const bot = createFakeBot();
let cursor = 0;
/** What the bot did since the last call: texts, toasts and keyboards. */
function fresh() {
  const out = bot.calls.slice(cursor);
  cursor = bot.calls.length;
  return out;
}
const lastSentId = () => 1000 + bot.calls.filter((c) => ['sendMessage', 'sendPhoto', 'sendDocument'].includes(c.method)
  || c.method === 'sendMediaGroup').length;
const tap = (data, uid = '777') => controller.handleCallbackQuery(bot, cb(data, uid, lastSentId()));
const textOf = (c) => c.args.text || c.args.caption || (c.args.opts && c.args.opts.caption) || '';
const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard) || [])
  .map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const screens = (calls) => calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method));
const lastScreen = (calls) => { const s = screens(calls); return s[s.length - 1]; };
const toasts = (calls) => calls.filter((c) => c.method === 'answerCallbackQuery' && c.args.opts && c.args.opts.text)
  .map((c) => c.args.opts.text);
const toChat = (calls, chat) => screens(calls).filter((c) => String(c.method === 'sendMessage' ? c.args.chatId : c.args.opts.chat_id) === chat);

const CART_BLOCK = '🧵 90253-A\n  • Mixed · 2B\n🧵 77014\n  • Mixed · 1B\n🧵 9006\n  • 3 · 1B\n\nΣ 4B';

test('MIX-1 — a no-shade design walks the whole supply request reading Mixed', async () => {
  await tap('act:supply_request'); fresh();
  await tap('srf_wh:IDUMOTA'); fresh();

  // A design whose only shade is blank jumps straight to the quantity card.
  await tap('srf_dg:90253-A');
  let calls = fresh();
  let s = lastScreen(calls);
  assert.equal(textOf(s), '🧵 *90253-A* · *Mixed*\n🏭 IDUMOTA · 3B available\n\nHow many bales?');
  assert.deepEqual(kbOf(s), [
    ['1|srf_qty:1', '2|srf_qty:2', 'All (3)|srf_qty:3'],
    ['✏️ Custom Quantity|srf_qty:__custom__'],
    ['⬅️ Back to designs|srf_back:design'],
  ]);

  await tap('srf_qty:2');
  calls = fresh();
  assert.deepEqual(toasts(calls), ['2 added: 90253-A Mixed']);
  assert.equal(textOf(lastScreen(calls)), '🛒 *Supply Cart* · 🏭 IDUMOTA\n\n🧵 90253-A\n  • Mixed · 2B\n\nΣ 2B');

  // A design holding a blank-shade bale AND a shade-3 bale → the shade picker.
  await tap('srf_cart:add'); fresh();
  await tap('srf_dg:77014');
  calls = fresh();
  s = lastScreen(calls);
  assert.deepEqual(kbOf(s), [
    ['Mixed (1B / 1B)|srf_sh:77014|DEFAULT|1'],
    ['3 (1B / 1B)|srf_sh:77014|3|1'],
    ['✅ Take ALL 2 shades (2 bales)|srf_all:77014'],
    ['⬅️ Back to designs|srf_back:design', '🛒 Back to cart|srf_back:cart'],
  ]);
  assert.ok(textOf(s).includes('🧵 90253-A\n  • Mixed · 2B'), textOf(s));

  await tap('srf_sh:77014|DEFAULT|1');
  calls = fresh();
  assert.ok(textOf(lastScreen(calls)).startsWith('🧵 *77014* · *Mixed*\n🏭 IDUMOTA · 1B available'), textOf(lastScreen(calls)));
  await tap('srf_qty:1');
  calls = fresh();
  assert.deepEqual(toasts(calls), ['1 added: 77014 Mixed']);

  // A real shade next to it prints exactly as before.
  await tap('srf_cart:add'); fresh();
  await tap('srf_dg:9006');
  calls = fresh();
  assert.deepEqual(kbOf(lastScreen(calls)).slice(0, 2), [
    ['3 (2B / 2B)|srf_sh:9006|3|2'],
    ['Navy Blue (1B / 1B)|srf_sh:9006|Navy Blue|1'],
  ]);
  await tap('srf_sh:9006|3|2');
  calls = fresh();
  assert.ok(textOf(lastScreen(calls)).startsWith('🧵 *9006* · *3*\n🏭 IDUMOTA · 2B available'));
  await tap('srf_qty:1');
  calls = fresh();
  assert.deepEqual(toasts(calls), ['1 added: 9006 3']);
  s = lastScreen(calls);
  assert.equal(textOf(s), `🛒 *Supply Cart* · 🏭 IDUMOTA\n\n${CART_BLOCK}`);
  assert.deepEqual(kbOf(s), [
    ['➕ Add More|srf_cart:add', '🗑️ Remove|srf_cart:remove'],
    ['🚚 Transfer|srf_cart:transfer'],
    ['➡️ Checkout|srf_cart:proceed', '❌ Cancel|srf_cart:cancel'],
  ]);

  // 🗑️ Remove chips: labels read Mixed, callbacks are indexes as before.
  await tap('srf_cart:remove');
  calls = fresh();
  assert.deepEqual(kbOf(lastScreen(calls)), [
    ['🗑️ 90253-A Mixed × 2|srf_rm:0'],
    ['🗑️ 77014 Mixed × 1|srf_rm:1'],
    ['🗑️ 9006 3 × 1|srf_rm:2'],
    ['⬅️ Back|srf_cart:back'],
  ]);
  await tap('srf_cart:back'); fresh();

  // The stored cart keeps its key.
  assert.deepEqual(sessionStore.get('777').cart.map((l) => [l.design, l.shade, l.quantity]), [
    ['90253-A', 'DEFAULT', 2], ['77014', 'DEFAULT', 1], ['9006', '3', 1],
  ]);

  await tap('srf_cart:proceed'); fresh();
  await tap('srf_cu:ABBA'); fresh();
  await tap('srf_sp:Krishna'); fresh();
  await tap('srf_su:abdul'); fresh();
  await tap('srf_pm:Cash');
  calls = fresh();
  const datePick = kbOf(lastScreen(calls)).flat().find((b) => b.split('|')[1].startsWith('srf_dtpick:'));
  await tap(datePick.split('|')[1]); fresh();
  await tap('srf_doc:skip');
  calls = fresh();
  s = lastScreen(calls);
  assert.ok(textOf(s).startsWith(`✅ *Confirm supply request* · 🏭 IDUMOTA\n\n${CART_BLOCK}\n👤 ABBA`), textOf(s));

  await tap('srf_conf:yes');
  calls = fresh();
  const receipt = toChat(calls, '777').pop();
  assert.ok(textOf(receipt).startsWith(`✅ Supply request submitted\n🏭 IDUMOTA\n\n${CART_BLOCK}\n👤 ABBA`), textOf(receipt));

  const q = await fake.readRange('ApprovalQueue', 'A2:Z');
  const row = q[q.length - 1];
  const requestId = row[0];
  const aj = JSON.parse(row[2]);
  assert.deepEqual(aj.cart.map((l) => [l.design, l.shade]), [['90253-A', 'DEFAULT'], ['77014', 'DEFAULT'], ['9006', '3']]);

  // The 🛂 card rebuilt from the stored row.
  const inbox = approvalCards.buildSupplyRequestCard(aj);
  assert.ok(inbox.includes(`\n${CART_BLOCK}\n`), inbox);

  // Dispatch → Show details.
  await tap(`smc:d:${requestId}`, 'abdul');
  calls = fresh();
  s = toChat(calls, 'abdul').pop();
  assert.ok(textOf(s).startsWith(`📦 *Supply request · full details*\n🏭 *IDUMOTA*\n\n${CART_BLOCK}\n`), textOf(s));
  assert.deepEqual(kbOf(s), [[`✅ Confirm|smc:c:${requestId}`, `❌ Reject|smc:r:${requestId}`]]);

  // Dispatch confirms → the admins' message (MarkdownV2-escaped).
  await tap(`smc:c:${requestId}`, 'abdul');
  calls = fresh();
  s = toChat(calls, '888').pop();
  assert.ok(textOf(s).includes('🧵 90253\\-A\n  • Mixed · 2B\n🧵 77014\n  • Mixed · 1B\n🧵 9006\n  • 3 · 1B'), textOf(s));
  assert.deepEqual(kbOf(s), [[`✅ Approve|approve:${requestId}`, `❌ Reject|reject:${requestId}`]]);

  // The second admin approves → the named supplier's assignment card.
  await tap(`approve:${requestId}`, '888');
  calls = fresh();
  s = toChat(calls, 'abdul').pop();
  assert.ok(textOf(s).startsWith(`📦 *New supply assignment*\n🏭 *IDUMOTA*\n\n${CART_BLOCK}\n`), textOf(s));
  assert.deepEqual(kbOf(s), [[`✅ Accept|srf_acc:${requestId}`, `❌ Decline|srf_dec:${requestId}`]]);
});

test('MIX-1 — the 🗑️ Remove toast reads Mixed for a no-shade line; a real shade as before', async () => {
  fresh();
  await tap('act:supply_request', '888');
  await tap('srf_wh:IDUMOTA', '888');
  await tap('srf_dg:90253-A', '888');
  await tap('srf_qty:1', '888');
  await tap('srf_cart:add', '888');
  await tap('srf_dg:9006', '888');
  await tap('srf_sh:9006|3|2', '888');
  await tap('srf_qty:1', '888');
  fresh();
  await tap('srf_cart:remove', '888'); fresh();
  await tap('srf_rm:1', '888');
  assert.deepEqual(toasts(fresh()), ['Removed 9006 3.']);
  await tap('srf_cart:remove', '888'); fresh();
  await tap('srf_rm:0', '888');
  assert.deepEqual(toasts(fresh()), ['Removed 90253-A Mixed.']);
  assert.deepEqual(sessionStore.get('888').cart, []);
});
