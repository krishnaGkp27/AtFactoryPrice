'use strict';

/**
 * MIX-1 package S (owner, 04-Dec-2026) — a bale of mixed colours keeps an
 * EMPTY shade cell, and every screen of 🧵 Sell Bundles / Than says
 * "Mixed" for it (the owner's word). Keys and callbacks do not change.
 *
 * Pinned FIRST, on the code as it was: every screen of a design with a
 * real shade (3), byte for byte — the design chip, the shade chip, the
 * bale list, the bale card, the cart, Expand / Collapse / Remove all, the
 * confirm card, and the typed-sell review card. Then the no-shade walk:
 *
 *  - the design chip reads `· Mixed ·` (was `· 0 shades ·`); a design with
 *    a named shade AND no-shade bales counts the no-shade group, so the
 *    number equals the chips on the next screen;
 *  - the shade chip reads `Mixed (15 thans)` with `bs:shade:(NO-SHADE)`;
 *  - the bale list and the bale card headers read `Mixed` (were `—`);
 *  - the cart line, its Expand / Collapse / Remove all buttons and the
 *    confirm card read `Mixed` (were `—`) — and 🗑 Remove all ACTUALLY
 *    removes the no-shade group (it compared `''` with `(NO-SHADE)` and
 *    removed nothing);
 *  - the typed-sell review card reads `Mixed` for a no-shade bale (was
 *    `Shade —`).
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
// No received / added date: the age chip is then 🟢 whatever the day.
const row = (pkg, design, shade, thanNo) => [
  pkg, '', '', design, shade, thanNo, 30, 'available', 'Lagos', 0, '', '', '', 0, 0, '',
  'fabric', `U-${pkg}`, '', '', '', 'Dec26B', '',
];
const inv = [INV_HEADER];
for (const p of ['2001', '2002', '2003']) for (let t = 1; t <= 5; t += 1) inv.push(row(p, '90253-A', '', t));
for (let t = 1; t <= 4; t += 1) inv.push(row('3001', '77014', '3', t));
inv.push(row('4001', '90266-H', '3', 1));
inv.push(row('4001', '90266-H', '3', 2));
for (let t = 1; t <= 3; t += 1) inv.push(row('4002', '90266-H', '', t));

installFakeSheets(createFakeSheets({ Inventory: inv }));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const shadesRepository = require(path.join(SRC, 'repositories/shadesRepository'));
const designAssetsRepository = require(path.join(SRC, 'repositories/designAssetsRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));

shadesRepository.getAll = async () => [];
designAssetsRepository.findActive = async () => null;
auditLogRepository.append = async () => {};
usersRepository.getAll = async () => ([{ user_id: '777', name: 'Krishna', status: 'active' }]);
usersRepository.findByUserId = async (id) => (String(id) === '777' ? { user_id: '777', name: 'Krishna', status: 'active' } : null);

const ADMIN = '777';
const cb = (data) => ({ id: `cb-${data}`, data, from: { id: ADMIN }, message: { chat: { id: ADMIN }, message_id: 10 } });
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data));
const say = (bot, text) => controller.handleMessage(bot, { from: { id: ADMIN }, chat: { id: ADMIN, type: 'private' }, text, message_id: 50 });
const screens = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method));
const lastText = (bot) => { const s = screens(bot).pop(); return String((s && s.args.text) || ''); };
const lastRows = (bot) => {
  const s = screens(bot).filter((c) => c.args.opts && c.args.opts.reply_markup).pop();
  return s ? s.args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text} => ${b.callback_data}`)) : [];
};
const flat = (bot) => lastRows(bot).flat();
const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });

/** Tile → Dec26B (one store, the warehouse step is skipped) → design list. */
async function toDesigns(bot) {
  sessionStore.clear(ADMIN);
  await tap(bot, 'act:bundle_sale');
  await tap(bot, 'bs:ct:Dec26B');
}

/** Design → its shade chip → the bale list. */
async function toBales(bot, design, shadeKey) {
  await toDesigns(bot);
  await tap(bot, `bs:design:${design}`);
  await tap(bot, `bs:shade:${shadeKey}`);
}

/* ── pins: a real shade, byte for byte as before ──────────────────────── */

test('pin: the design chip of a design with named shades only is unchanged', async () => {
  const bot = createFakeBot();
  await toDesigns(bot);
  assert.equal(lastText(bot), '🧵 *Bundle Sale — Lagos*\n🚢 Container: *Dec26B*\n\nPick a design to drill into:');
  assert.ok(flat(bot).includes('🎨 77014 · 1 shade · 120 yd => bs:design:77014'), flat(bot).join('\n'));
});

test('pin: a real shade walks design → shade → bales → bale card exactly as before', async () => {
  const bot = createFakeBot();
  await toDesigns(bot);
  await tap(bot, 'bs:design:77014');
  assert.equal(lastText(bot), '🧵 *77014* @ *Lagos*\n\nPick a shade to open its bales:');
  assert.deepEqual(lastRows(bot), [
    ['3 (4 thans) => bs:shade:3'],
    ['✅ Take ALL 1 shade (4 thans) => bs:all_shades'],
    ['⬅️ Back to designs => bs:back'],
    ['❌ Cancel => bs:cancel'],
  ]);

  await tap(bot, 'bs:shade:3');
  assert.equal(lastText(bot), '🧵 *77014*  🎨 *3*  @ Lagos\n\n'
    + 'Tap a *bale number* to take the whole bale, or *➡️* to pick thans inside it.\n'
    + '⬜ none · ◪ some · ✅ whole bale.');
  const baleRows = lastRows(bot);
  assert.equal(baleRows.length, 3);
  assert.match(baleRows[0][0], /^⬜ 🟢 3001 · 4 than => bs:wholebale:/);
  assert.match(baleRows[0][1], /^➡️ => bs:bale:/);
  assert.deepEqual(baleRows.slice(1), [['🎨 Change shade => bs:back'], ['❌ Cancel => bs:cancel']]);

  await tap(bot, baleRows[0][1].split(' => ')[1]);
  assert.equal(lastText(bot), '📦 *Bale 3001*  ·  4 than · 120 yd\n🎨 *3* · 77014 @ Lagos\n\n'
    + 'Selected: *0/4* than. Tap a than to toggle it.');
});

test('pin: the cart, Expand, Remove all and the confirm card of a real shade', async () => {
  const bot = createFakeBot();
  await toBales(bot, '77014', '3');
  await tap(bot, lastRows(bot)[0][0].split(' => ')[1]); // take the whole bale
  await tap(bot, 'bs:cart');
  assert.equal(lastText(bot), '🛒 *Cart · 4 than · 120 yd · 1 bale(s)*\n\n🎨 *3* — 120 yd · 4 than · 1 bale(s)\n');
  assert.ok(flat(bot).includes('🔽 Expand 3 => bs:expand:3'));

  await tap(bot, 'bs:expand:3');
  assert.ok(flat(bot).includes('🔼 Collapse 3 => bs:expand:'));
  assert.ok(flat(bot).includes('🗑 Remove all 3 => bs:rm_shade:3'));

  await tap(bot, 'bs:proceed');
  await tap(bot, 'bs:sp:0');
  await tap(bot, `bs:dd:${todayIso()}`);
  assert.match(lastText(bot), /^🧾 \*Confirm sale\*\n\n\*77014\* @ \*Lagos\*\n🎨 3 — 120 yd · 4 than\n\n/);

  await tap(bot, 'bs:cart');
  await tap(bot, 'bs:expand:3');
  await tap(bot, 'bs:rm_shade:3');
  assert.equal(sessionStore.get(ADMIN).cart.lines.length, 0, 'a real shade group is removed, as before');
  assert.match(lastText(bot), /^🛒 \*Cart is empty\*/);
});

test('pin: the typed-sell review card prints a real shade as before', async () => {
  const bot = createFakeBot();
  sessionStore.clear(ADMIN);
  await say(bot, 'sell 3001/1+2 lagos');
  assert.match(lastText(bot), /📦 3001 · 77014 · Shade 3 — than 1, 2 · 60 yd\n/);
});

/* ── MIX-1: the no-shade group reads Mixed ────────────────────────────── */

test('the design chip of a design with no named shade reads Mixed; a design with both counts the no-shade group', async () => {
  const bot = createFakeBot();
  await toDesigns(bot);
  const chips = flat(bot);
  assert.ok(chips.includes('🎨 90253-A · Mixed · 450 yd => bs:design:90253-A'), chips.join('\n'));
  assert.ok(chips.includes('🎨 90266-H · 2 shades · 150 yd => bs:design:90266-H'), chips.join('\n'));
  assert.ok(!chips.some((c) => /0 shades/.test(c)));

  // The number on the chip is the number of shade chips on the next screen.
  await tap(bot, 'bs:design:90266-H');
  const shadeChips = flat(bot).filter((c) => c.includes(' => bs:shade:'));
  assert.deepEqual(shadeChips.sort(), ['3 (2 thans) => bs:shade:3', 'Mixed (3 thans) => bs:shade:(NO-SHADE)'].sort());
});

test('a no-shade design walks Sell Bundles reading Mixed everywhere, and Remove all removes it', async () => {
  const bot = createFakeBot();
  await toDesigns(bot);
  await tap(bot, 'bs:design:90253-A');
  assert.deepEqual(lastRows(bot)[0], ['Mixed (15 thans) => bs:shade:(NO-SHADE)']);
  assert.ok(flat(bot).includes('✅ Take ALL 1 shade (15 thans) => bs:all_shades'), 'the Take ALL wording is left as it is');

  await tap(bot, 'bs:shade:(NO-SHADE)');
  assert.equal(sessionStore.get(ADMIN).shadeKey, '(NO-SHADE)', 'the key is unchanged');
  assert.match(lastText(bot), /^🧵 \*90253-A\* {2}🎨 \*Mixed\* {2}@ Lagos\n\n/);
  const rows = lastRows(bot);
  assert.equal(rows.filter((r) => r.length === 2).length, 3, 'three bales');

  await tap(bot, rows[0][1].split(' => ')[1]);
  assert.match(lastText(bot), /^📦 \*Bale 2001\* {2}· {2}5 than · 150 yd\n🎨 \*Mixed\* · 90253-A @ Lagos\n\n/);
  await tap(bot, 'bs:back');
  await tap(bot, rows[0][0].split(' => ')[1]); // take bale 2001 whole
  await tap(bot, rows[1][0].split(' => ')[1]); // and 2002

  await tap(bot, 'bs:cart');
  assert.equal(lastText(bot), '🛒 *Cart · 10 than · 300 yd · 2 bale(s)*\n\n🎨 *Mixed* — 300 yd · 10 than · 2 bale(s)\n');
  assert.ok(flat(bot).includes('🔽 Expand Mixed => bs:expand:(NO-SHADE)'), flat(bot).join('\n'));

  await tap(bot, 'bs:expand:(NO-SHADE)');
  assert.ok(flat(bot).includes('🔼 Collapse Mixed => bs:expand:'));
  assert.ok(flat(bot).includes('🗑 Remove all Mixed => bs:rm_shade:(NO-SHADE)'));

  await tap(bot, 'bs:proceed');
  await tap(bot, 'bs:sp:0');
  await tap(bot, `bs:dd:${todayIso()}`);
  assert.match(lastText(bot), /^🧾 \*Confirm sale\*\n\n\*90253-A\* @ \*Lagos\*\n🎨 Mixed — 300 yd · 10 than\n\n/);
  assert.ok(!/—\s—/.test(lastText(bot)));

  await tap(bot, 'bs:cart');
  await tap(bot, 'bs:expand:(NO-SHADE)');
  await tap(bot, 'bs:rm_shade:(NO-SHADE)');
  assert.equal(sessionStore.get(ADMIN).cart.lines.length, 0, 'Remove all removed the no-shade group');
  assert.match(lastText(bot), /^🛒 \*Cart is empty\*/);
});

test('a cart with shade 3 AND a no-shade group: Remove all Mixed removes only the Mixed lines', async () => {
  const bot = createFakeBot();
  await toBales(bot, '90266-H', '3');
  await tap(bot, lastRows(bot)[0][0].split(' => ')[1]); // 4001, shade 3
  await tap(bot, 'bs:back');                         // back to the shades
  await tap(bot, 'bs:shade:(NO-SHADE)');
  assert.match(lastText(bot), /^🧵 \*90266-H\* {2}🎨 \*Mixed\* {2}@ Lagos/);
  await tap(bot, lastRows(bot)[0][0].split(' => ')[1]); // 4002, no shade
  await tap(bot, 'bs:cart');
  const text = lastText(bot);
  assert.match(text, /🎨 \*Mixed\* — 90 yd · 3 than · 1 bale\(s\)/);
  assert.match(text, /🎨 \*3\* — 60 yd · 2 than · 1 bale\(s\)/);
  await tap(bot, 'bs:expand:(NO-SHADE)');
  await tap(bot, 'bs:rm_shade:(NO-SHADE)');
  const left = sessionStore.get(ADMIN).cart.lines;
  assert.deepEqual(left.map((l) => `${l.packageNo}/${l.thanNo}`), ['4001/1', '4001/2'], 'shade 3 stays');
});

test('no-shade bales of TWO designs are one Mixed group that says so: the designs counted, each bale named, the reach on Remove all', async () => {
  const bot = createFakeBot();
  await toBales(bot, '90253-A', '(NO-SHADE)');
  await tap(bot, lastRows(bot)[0][0].split(' => ')[1]); // 2001, design 90253-A
  await tap(bot, 'bs:back');                            // the shades
  await tap(bot, 'bs:back');                            // the designs
  await tap(bot, 'bs:design:90266-H');
  await tap(bot, 'bs:shade:(NO-SHADE)');
  await tap(bot, lastRows(bot)[0][0].split(' => ')[1]); // 4002, design 90266-H

  await tap(bot, 'bs:cart');
  assert.equal(lastText(bot), '🛒 *Cart · 8 than · 240 yd · 2 bale(s)*\n\n🎨 *Mixed* · 2 designs — 240 yd · 8 than · 2 bale(s)\n');
  assert.ok(flat(bot).includes('🔽 Expand Mixed => bs:expand:(NO-SHADE)'));

  await tap(bot, 'bs:expand:(NO-SHADE)');
  const t = lastText(bot);
  assert.match(t, / {3}· Bale 2001 · 90253-A — #1, #2, #3, #4, #5 = 150 yd\n/);
  assert.match(t, / {3}· Bale 4002 · 90266-H — #1, #2, #3 = 90 yd\n/);
  assert.ok(flat(bot).includes('🗑 Remove all Mixed (2 designs) => bs:rm_shade:(NO-SHADE)'), flat(bot).join('\n'));

  await tap(bot, 'bs:rm_shade:(NO-SHADE)');
  assert.equal(sessionStore.get(ADMIN).cart.lines.length, 0, 'it removes what it says: both designs');
});

test('the typed-sell review card prints Mixed for a bale with no shade', async () => {
  const bot = createFakeBot();
  sessionStore.clear(ADMIN);
  await say(bot, 'sell 3001/1, 2001/1+2 lagos');
  const t = lastText(bot);
  assert.match(t, /📦 3001 · 77014 · Shade 3 — than 1 · 30 yd\n/);
  assert.match(t, /📦 2001 · 90253-A · Mixed — than 1, 2 · 60 yd\n/);
  assert.ok(!/Shade —/.test(t));
});
