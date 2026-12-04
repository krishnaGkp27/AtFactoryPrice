'use strict';

/**
 * PGN-1 package S (owner, 04-Dec-2026) — no picker list of the two sale
 * doors is silently cut. Four lists get pages in the owner's grammar
 * (CRM-R1): a `◀ Back` / `Next ▶` row directly under the items and
 * `page 2 of 4` as the card's last line.
 *
 *   💰 Sell Bale        — designs (24 a page) · bales of a design (12)
 *   🧵 Sell Bundles     — designs (12 a page) · bales of one shade (20)
 *
 * Pinned FIRST, on the code as it was: a list that fits one page draws
 * byte for byte as before (no nav row, no page line). Then, for each list:
 * page 1 / page 2 content and callbacks, an index or value on page 2 that
 * resolves to the right item, a stale page clamped, the page reset when
 * the list's scope changes, the page kept when coming back from a deeper
 * step, and exactly ONE message edited per page tap. The dead chips
 * ("…N more — narrow by design", "… N more designs (refine via search
 * next round)") are gone. The Sell Bundles bale list, which had no cap at
 * all, never passes Telegram's 100 buttons.
 */

process.env.ADMIN_IDS = '777';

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
const inv = [INV_HEADER];
let seq = 1000;
const pkgsOf = {};
/** One bale of one than (30 yd). No received / added date: no age drift. */
function bale(batch, wh, design, shade) {
  seq += 1;
  const pkg = String(seq);
  inv.push([pkg, '', '', design, shade, 1, 30, 'available', wh, 0, '', '', '', 0, 0, '',
    'fabric', `U-${pkg}`, '', '', '', batch, '']);
  (pkgsOf[design] = pkgsOf[design] || []).push(pkg);
  return pkg;
}
const two = (n) => String(n).padStart(2, '0');

// Sm26 — one store, everything fits one page.
for (let i = 0; i < 12; i += 1) bale('Sm26', 'Lagos', 'S1', '1');
for (let i = 0; i < 20; i += 1) bale('Sm26', 'Lagos', 'S2', '5');
for (const d of ['S3', 'S4', 'S5']) bale('Sm26', 'Lagos', d, '1');
// Mid26 — one store, 24 designs of one bale: one Sell Bale page, two Sell Bundles pages.
for (let i = 1; i <= 24; i += 1) bale('Mid26', 'Lagos', `M${two(i)}`, '1');
// Big26 — two stores; Lagos holds 27 designs, one of 60 no-shade bales.
for (let i = 0; i < 60; i += 1) bale('Big26', 'Lagos', 'B01', '');
for (let i = 0; i < 13; i += 1) bale('Big26', 'Lagos', 'B02', '2');
for (let i = 1; i <= 25; i += 1) bale('Big26', 'Lagos', `X${two(i)}`, '1');
bale('Big26', 'Kano office', 'K01', '1');

installFakeSheets(createFakeSheets({ Inventory: inv }));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const shadesRepository = require(path.join(SRC, 'repositories/shadesRepository'));
const designAssetsRepository = require(path.join(SRC, 'repositories/designAssetsRepository'));
const designAssetsService = require(path.join(SRC, 'services/designAssetsService'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));

shadesRepository.getAll = async () => [];
designAssetsRepository.findActive = async () => null;
designAssetsService.sendDesignPhoto = async () => null;
auditLogRepository.append = async () => {};

const ADMIN = '777';
const cb = (data) => ({ id: `cb-${data}`, data, from: { id: ADMIN }, message: { chat: { id: ADMIN }, message_id: 10 } });
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data));
const say = (bot, text) => controller.handleMessage(bot, { from: { id: ADMIN }, chat: { id: ADMIN, type: 'private' }, text, message_id: 50 });
const SCREEN = ['sendMessage', 'editMessageText'];
const screens = (bot) => bot.calls.filter((c) => SCREEN.includes(c.method));
const lastText = (bot) => { const s = screens(bot).pop(); return String((s && s.args.text) || ''); };
const lastKb = (bot) => {
  const s = screens(bot).filter((c) => c.args.opts && c.args.opts.reply_markup).pop();
  return s ? s.args.opts.reply_markup.inline_keyboard : [];
};
const lastRows = (bot) => lastKb(bot).map((r) => r.map((b) => `${b.text} => ${b.callback_data}`));
const flat = (bot) => lastRows(bot).flat();
const cbOf = (bot, re) => {
  const b = lastKb(bot).flat().find((x) => re.test(x.text));
  assert.ok(b, `no button ${re} in:\n${flat(bot).join('\n')}`);
  return b.callback_data;
};
const buttons = (bot) => lastKb(bot).reduce((n, r) => n + r.length, 0);

/** Tap, and say how many messages that one tap sent and edited. */
async function tapCounting(bot, data) {
  const before = bot.calls.length;
  await tap(bot, data);
  const fresh = bot.calls.slice(before);
  return {
    sent: fresh.filter((c) => c.method === 'sendMessage' || c.method === 'sendPhoto').length,
    edited: fresh.filter((c) => c.method === 'editMessageText').length,
  };
}

/* ═══ 💰 Sell Bale ══════════════════════════════════════════════════════ */

async function sbDesigns(bot, batch, wh) {
  sessionStore.clear(ADMIN);
  await tap(bot, 'act:sell_bale');
  await tap(bot, cbOf(bot, new RegExp(`^🚢 ${batch} `)));
  await tap(bot, cbOf(bot, new RegExp(`^🏭 ${wh}$`)));
}

const sbChips = (bot) => flat(bot).filter((c) => c.includes(' => sb:dg:'));

test('Sell Bale pin: 24 designs fit one page, drawn as before', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Mid26', 'Lagos');
  assert.equal(lastText(bot), '💰 *Sell Bale*  ·  🚢 Mid26  ·  🏭 Lagos\n\nSelect design:');
  const want = [];
  for (let i = 0; i < 24; i += 2) want.push([`M${two(i + 1)} (1 bls) => sb:dg:${i}`, `M${two(i + 2)} (1 bls) => sb:dg:${i + 1}`]);
  want.push(['❌ Cancel => sb:x']);
  assert.deepEqual(lastRows(bot), want);
});

test('Sell Bale pin: 12 bales fit one page, drawn as before', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Sm26', 'Lagos');
  await tap(bot, cbOf(bot, /^S1 /));
  assert.equal(lastText(bot), '💰 *Sell Bale*  ·  🚢 Sm26  ·  🏭 Lagos\n\n*S1* — tap a bale to add it to the sale:');
  const want = pkgsOf.S1.map((p, i) => [`📦 Bale ${p} — 1 thans · 30 yds => sb:bl:${i}`]);
  want.push(['⬅️ Designs => sb:more'], ['❌ Cancel => sb:x']);
  assert.deepEqual(lastRows(bot), want);
});

test('Sell Bale designs: 24 a page, Next ▶ / ◀ Back under the chips, page line, absolute indexes', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Big26', 'Lagos');
  assert.equal(lastText(bot), '💰 *Sell Bale*  ·  🚢 Big26  ·  🏭 Lagos\n\nSelect design:\n\npage 1 of 2');
  let rows = lastRows(bot);
  assert.equal(sbChips(bot).length, 24);
  assert.deepEqual(rows.slice(12), [['Next ▶ => sb:dgpg:1'], ['❌ Cancel => sb:x']]);

  const n = await tapCounting(bot, 'sb:dgpg:1');
  assert.deepEqual(n, { sent: 0, edited: 1 }, 'the page is redrawn in place');
  assert.equal(lastText(bot), '💰 *Sell Bale*  ·  🚢 Big26  ·  🏭 Lagos\n\nSelect design:\n\npage 2 of 2');
  rows = lastRows(bot);
  assert.deepEqual(rows, [
    ['X23 (1 bls) => sb:dg:24', 'X24 (1 bls) => sb:dg:25'],
    ['X25 (1 bls) => sb:dg:26'],
    ['◀ Back => sb:dgpg:0'],
    ['❌ Cancel => sb:x'],
  ]);
  assert.equal(sessionStore.get(ADMIN).dgPage, 1);

  // An index from page 2 opens that design; ⬅️ Designs comes back to page 2.
  await tap(bot, 'sb:dg:26');
  assert.match(lastText(bot), /\*X25\* — tap a bale/);
  await tap(bot, 'sb:more');
  assert.match(lastText(bot), /page 2 of 2$/);
  assert.ok(sbChips(bot).includes('X25 (1 bls) => sb:dg:26'));
});

test('Sell Bale designs: a stale page is clamped; a store or container pick starts at page 1', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Big26', 'Lagos');
  await tap(bot, 'sb:dgpg:9');
  assert.match(lastText(bot), /page 2 of 2$/);
  assert.equal(sessionStore.get(ADMIN).dgPage, 1);
  await tap(bot, 'sb:dgpg:abc');
  assert.match(lastText(bot), /page 1 of 2$/);

  await tap(bot, 'sb:dgpg:1');
  const s = sessionStore.get(ADMIN);
  const lagos = s._warehouses.indexOf('Lagos');
  await tap(bot, `sb:wh:${lagos}`);
  assert.match(lastText(bot), /page 1 of 2$/, 'a store pick resets the page');

  await tap(bot, 'sb:dgpg:1');
  const big = sessionStore.get(ADMIN)._containers.indexOf('Big26');
  await tap(bot, `sb:ct:${big}`);
  assert.equal(sessionStore.get(ADMIN).dgPage, 0, 'a container pick resets the page');
});

test('Sell Bale designs: the nav row sits above Done — review sale', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Big26', 'Lagos');
  await tap(bot, cbOf(bot, /^X01 /));
  await tap(bot, 'sb:bl:0');
  await tap(bot, 'sb:more');
  const rows = lastRows(bot);
  assert.deepEqual(rows.slice(-3), [['Next ▶ => sb:dgpg:1'], ['🛒 Done — review sale (1) => sb:rev'], ['❌ Cancel => sb:x']]);
});

test('Sell Bale bales: 12 a page, the nav row replaces the dead chip, and the list shrinking clamps the page', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Big26', 'Lagos');
  await tap(bot, cbOf(bot, /^B02 /));
  const b = pkgsOf.B02;
  assert.equal(lastText(bot), '💰 *Sell Bale*  ·  🚢 Big26  ·  🏭 Lagos\n\n*B02* — tap a bale to add it to the sale:\n\npage 1 of 2');
  let rows = lastRows(bot);
  assert.equal(rows.length, 15);
  assert.deepEqual(rows[0], [`📦 Bale ${b[0]} — 1 thans · 30 yds => sb:bl:0`]);
  assert.deepEqual(rows.slice(12), [['Next ▶ => sb:blpg:1'], ['⬅️ Designs => sb:more'], ['❌ Cancel => sb:x']]);
  assert.ok(!flat(bot).some((c) => /narrow by design/.test(c)), 'no dead chip');

  const n = await tapCounting(bot, 'sb:blpg:1');
  assert.deepEqual(n, { sent: 0, edited: 1 });
  rows = lastRows(bot);
  assert.deepEqual(rows, [
    [`📦 Bale ${b[12]} — 1 thans · 30 yds => sb:bl:12`],
    ['◀ Back => sb:blpg:0'],
    ['⬅️ Designs => sb:more'],
    ['❌ Cancel => sb:x'],
  ]);
  assert.match(lastText(bot), /page 2 of 2$/);

  // Take the only bale of page 2: 12 are left, one page, no nav row.
  await tap(bot, 'sb:bl:12');
  assert.deepEqual(sessionStore.get(ADMIN).cart.map((c) => c.packageNo), [b[12]]);
  assert.equal(sessionStore.get(ADMIN).blPage, 0);
  assert.ok(!flat(bot).some((c) => / => sb:blpg:/.test(c)), 'no nav row');
  assert.doesNotMatch(lastText(bot), /page \d of/);
  assert.equal(flat(bot).filter((c) => / => sb:bl:/.test(c)).length, 12);
});

test('Sell Bale bales: a take keeps the page; another design starts at page 1', async () => {
  const bot = createFakeBot();
  await sbDesigns(bot, 'Big26', 'Lagos');
  await tap(bot, cbOf(bot, /^B01 /));
  await tap(bot, 'sb:blpg:1');
  assert.match(lastText(bot), /page 2 of 5$/);
  await tap(bot, 'sb:bl:12');
  assert.equal(sessionStore.get(ADMIN).cart[0].packageNo, pkgsOf.B01[12], 'the absolute index took the right bale');
  assert.match(lastText(bot), /page 2 of 5$/, 'the page is kept after a take');

  await tap(bot, 'sb:more');
  await tap(bot, cbOf(bot, /^B01 /));
  assert.match(lastText(bot), /page 1 of 5$/, 'opening a design starts at page 1');
  await tap(bot, 'sb:blpg:99');
  assert.match(lastText(bot), /page 5 of 5$/, 'a stale page is clamped');
});

/* ═══ 🧵 Sell Bundles ═══════════════════════════════════════════════════ */

async function bsDesigns(bot, batch, wh) {
  sessionStore.clear(ADMIN);
  await tap(bot, 'act:bundle_sale');
  await tap(bot, `bs:ct:${batch}`);
  if (wh) await tap(bot, `bs:wh:${wh}`);
}
const bsChips = (bot) => flat(bot).filter((c) => c.includes(' => bs:design:'));

test('Sell Bundles pin: 5 designs fit one page, drawn as before', async () => {
  const bot = createFakeBot();
  await bsDesigns(bot, 'Sm26');
  assert.equal(lastText(bot), '🧵 *Bundle Sale — Lagos*\n🚢 Container: *Sm26*\n\nPick a design to drill into:');
  assert.deepEqual(lastRows(bot), [
    ['🎨 S2 · 1 shade · 600 yd => bs:design:S2'],
    ['🎨 S1 · 1 shade · 360 yd => bs:design:S1'],
    ['🎨 S3 · 1 shade · 30 yd => bs:design:S3'],
    ['🎨 S4 · 1 shade · 30 yd => bs:design:S4'],
    ['🎨 S5 · 1 shade · 30 yd => bs:design:S5'],
    ['⬅ Back => bs:back'],
    ['❌ Cancel => bs:cancel'],
  ]);
});

test('Sell Bundles designs: 12 a page; one store → the step back is named "Back to containers" and goes there', async () => {
  const bot = createFakeBot();
  await bsDesigns(bot, 'Mid26');
  assert.equal(lastText(bot), '🧵 *Bundle Sale — Lagos*\n🚢 Container: *Mid26*\n\nPick a design to drill into:\n\npage 1 of 2');
  let rows = lastRows(bot);
  assert.equal(bsChips(bot).length, 12);
  assert.deepEqual(rows.slice(12), [['Next ▶ => bs:dgpg:1'], ['⬅ Back to containers => bs:back'], ['❌ Cancel => bs:cancel']]);
  assert.ok(!flat(bot).some((c) => /refine via search/.test(c)), 'no dead chip');

  const n = await tapCounting(bot, 'bs:dgpg:1');
  assert.deepEqual(n, { sent: 0, edited: 1 });
  rows = lastRows(bot);
  assert.deepEqual(bsChips(bot), Array.from({ length: 12 }, (_, i) => `🎨 M${two(i + 13)} · 1 shade · 30 yd => bs:design:M${two(i + 13)}`));
  assert.deepEqual(rows.slice(12), [['◀ Back => bs:dgpg:0'], ['⬅ Back to containers => bs:back'], ['❌ Cancel => bs:cancel']]);
  assert.match(lastText(bot), /page 2 of 2$/);

  // A design from page 2 opens; ⬅️ Back to designs returns to page 2.
  await tap(bot, 'bs:design:M20');
  assert.match(lastText(bot), /^🧵 \*M20\* @ \*Lagos\*/);
  await tap(bot, 'bs:back');
  assert.match(lastText(bot), /page 2 of 2$/, 'the page is kept coming back from the shade step');

  await tap(bot, 'bs:back');
  assert.match(lastText(bot), /pick container/, 'Back to containers leads to the containers');
});

test('Sell Bundles designs: several stores → "Back to warehouses"; stale clamp; a store or container pick resets', async () => {
  const bot = createFakeBot();
  await bsDesigns(bot, 'Big26', 'Lagos');
  assert.match(lastText(bot), /page 1 of 3$/);
  assert.ok(flat(bot).includes('⬅ Back to warehouses => bs:back'));

  await tap(bot, 'bs:dgpg:7');
  assert.match(lastText(bot), /page 3 of 3$/);
  assert.equal(sessionStore.get(ADMIN)._dgPage, 2);
  assert.deepEqual(lastRows(bot).slice(-3), [['◀ Back => bs:dgpg:1'], ['⬅ Back to warehouses => bs:back'], ['❌ Cancel => bs:cancel']]);

  await tap(bot, 'bs:wh:Lagos');
  assert.match(lastText(bot), /page 1 of 3$/, 'a store pick starts at page 1');

  await tap(bot, 'bs:dgpg:2');
  await tap(bot, 'bs:back');
  assert.match(lastText(bot), /pick warehouse/, 'Back to warehouses leads to the warehouses');
  await tap(bot, 'bs:ct:Big26');
  assert.equal(sessionStore.get(ADMIN)._dgPage, 0, 'a container pick resets the page');
});

test('Sell Bundles designs: ➕ Add more from the typed review starts at page 1 of the whole store', async () => {
  const bot = createFakeBot();
  sessionStore.clear(ADMIN);
  await say(bot, `sell ${pkgsOf.X01[0]}`);
  assert.match(lastText(bot), /Sell Thans/);
  sessionStore.get(ADMIN)._dgPage = 3;
  await tap(bot, 'bs:pl:more');
  // Every Lagos design of every container: 5 + 24 + 27 = 56 → 5 pages.
  assert.match(lastText(bot), /page 1 of 5$/);
  assert.ok(flat(bot).includes('⬅ Back to containers => bs:back'));
});

const bsBales = (bot) => lastRows(bot).filter((r) => r.length === 2 && r[0].includes(' => bs:wholebale:'));

test('Sell Bundles pin: a shade of 20 bales fits one page, drawn as before', async () => {
  const bot = createFakeBot();
  await bsDesigns(bot, 'Sm26');
  await tap(bot, 'bs:design:S2');
  await tap(bot, 'bs:shade:5');
  assert.equal(lastText(bot), '🧵 *S2*  🎨 *5*  @ Lagos\n\n'
    + 'Tap a *bale number* to take the whole bale, or *➡️* to pick thans inside it.\n'
    + '⬜ none · ◪ some · ✅ whole bale.');
  const want = pkgsOf.S2.map((p) => [`⬜ 🟢 ${p} · 1 than => bs:wholebale:pkg:S2|${p}|SM26`, `➡️ => bs:bale:pkg:S2|${p}|SM26`]);
  want.push(['🎨 Change shade => bs:back'], ['❌ Cancel => bs:cancel']);
  assert.deepEqual(lastRows(bot), want);
});

test('Sell Bundles bales: 20 a page under 100 buttons; a take, the bale card and a stale page keep or clamp the page', async () => {
  const bot = createFakeBot();
  await bsDesigns(bot, 'Big26', 'Lagos');
  await tap(bot, 'bs:design:B01');
  await tap(bot, 'bs:shade:(NO-SHADE)');
  const b = pkgsOf.B01;
  assert.match(lastText(bot), /⬜ none · ◪ some · ✅ whole bale\.\n\npage 1 of 3$/);
  assert.equal(bsBales(bot).length, 20);
  assert.ok(buttons(bot) <= 100);
  assert.deepEqual(lastRows(bot).slice(20), [['Next ▶ => bs:blpg:1'], ['🎨 Change shade => bs:back'], ['❌ Cancel => bs:cancel']]);

  const n = await tapCounting(bot, 'bs:blpg:1');
  assert.deepEqual(n, { sent: 0, edited: 1 });
  assert.match(lastText(bot), /page 2 of 3$/);
  assert.deepEqual(bsBales(bot).map((r) => r[0].split(' => ')[0]), b.slice(20, 40).map((p) => `⬜ 🟢 ${p} · 1 than`));
  assert.deepEqual(lastRows(bot)[20], ['◀ Back => bs:blpg:0', 'Next ▶ => bs:blpg:2']);
  assert.ok(buttons(bot) <= 100);

  // Take the first bale of page 2: same page, the bale ticked, the cart row after the nav row.
  await tap(bot, bsBales(bot)[0][0].split(' => ')[1]);
  assert.match(lastText(bot), /page 2 of 3$/);
  assert.equal(bsBales(bot)[0][0].split(' => ')[0], `✅ 🟢 ${b[20]} · 1/1 than`);
  assert.deepEqual(lastRows(bot)[20], ['◀ Back => bs:blpg:0', 'Next ▶ => bs:blpg:2']);
  assert.match(lastRows(bot)[21][0], /^🛒 Cart · 1 than\(s\) · 30 yd => bs:cart$/);

  // The bale card and back: page 2 again.
  await tap(bot, bsBales(bot)[3][1].split(' => ')[1]);
  assert.match(lastText(bot), new RegExp(`^📦 \\*Bale ${b[23]}\\*`));
  await tap(bot, 'bs:back');
  assert.match(lastText(bot), /page 2 of 3$/, 'back from the bale card keeps the page');

  await tap(bot, 'bs:blpg:99');
  assert.match(lastText(bot), /page 3 of 3$/);
  assert.equal(bsBales(bot).length, 20);
  assert.ok(buttons(bot) <= 100);
});

test('Sell Bundles bales: another shade or another design starts at page 1', async () => {
  const bot = createFakeBot();
  await bsDesigns(bot, 'Big26', 'Lagos');
  await tap(bot, 'bs:design:B01');
  await tap(bot, 'bs:shade:(NO-SHADE)');
  await tap(bot, 'bs:blpg:2');
  assert.match(lastText(bot), /page 3 of 3$/);
  await tap(bot, 'bs:back');                 // to the shades
  await tap(bot, 'bs:shade:(NO-SHADE)');
  assert.match(lastText(bot), /page 1 of 3$/, 'a shade pick starts at page 1');

  await tap(bot, 'bs:blpg:2');
  await tap(bot, 'bs:back');
  await tap(bot, 'bs:back');                 // to the designs
  await tap(bot, 'bs:design:B01');
  assert.equal(sessionStore.get(ADMIN)._blPage, 0, 'a design pick resets the page');
});
