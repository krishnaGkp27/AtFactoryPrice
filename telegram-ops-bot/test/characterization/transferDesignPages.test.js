'use strict';

/**
 * PGN-1 (04-Dec-2026) — the 🚚 Transfer Stock design list is paged, never
 * cut. It used to show the first 30 designs of a store and drop the rest
 * without a word. Pages of 30 in the owner's grammar (CRM-R1): `◀ Back` /
 * `Next ▶` under the chips, `page 2 of 2` on the card; a list that fits one
 * page is drawn exactly as before.
 *
 * Driven through the REAL controller on the in-memory sheets.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = 'musa';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const row = (pkg, design, wh, shade = '3') => [pkg, 'SA/1', '', design, shade, 1, 30, 'available', wh, 0, '2026-12-03', '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-03', '', '', 'Dec26', ''];
const D = (i) => `D${String(i).padStart(2, '0')}`;

const inv = [INV_HEADER];
// IDUMOTA: five designs, 5 … 1 bales (fits one page).
let pkg = 100;
for (let i = 1; i <= 5; i += 1) for (let b = 0; b <= 5 - i; b += 1) inv.push(row(String(pkg += 1), `S${i}`, 'IDUMOTA'));
// Lagos: 35 designs, one bale each, in sheet order D01 … D35.
for (let i = 1; i <= 35; i += 1) inv.push(row(String(5000 + i), D(i), 'Lagos'));
inv.push(row('9101', '9006', 'Kano office'));

installFakeSheets(createFakeSheets({
  Inventory: inv,
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'],
    ['musa', 'Musa', 'employee', '', '', 'active', '', 'Dispatch', 'Kano office', '', '', '']],
}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));

let bot;
const tap = async (data) => {
  const s = sessionStore.get('777');
  await controller.handleCallbackQuery(bot, cb(data, '777', (s && s.flowMessageId) || 5));
};
const draws = () => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method));
const lastDraw = () => {
  const c = draws().pop();
  return { method: c.method, text: c.args.text, kb: c.args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text} «${b.callback_data}»`)) };
};

async function openStore(name) {
  sessionStore.clear('777');
  bot = createFakeBot();
  await tap('act:transfer_stock');
  const src = lastDraw();
  const chip = src.kb.flat().find((x) => x.startsWith(`📦 ${name} `));
  await tap(chip.slice(chip.lastIndexOf('«') + 1, -1));
  return lastDraw();
}
const chips = (screen) => screen.kb.flat().filter((x) => / \(\d+ bls\) «trf:dg:\d+»$/.test(x));

test('PGN-1: a store whose designs fit one page draws exactly as before', async () => {
  const s = await openStore('IDUMOTA');
  assert.equal(s.text, '🚚 *Transfer from IDUMOTA*\n\nPick a design:');
  assert.deepEqual(s.kb, [
    ['S1 (5 bls) «trf:dg:0»', 'S2 (4 bls) «trf:dg:1»'],
    ['S3 (3 bls) «trf:dg:2»', 'S4 (2 bls) «trf:dg:3»'],
    ['S5 (1 bls) «trf:dg:4»'],
    ['⬅ Back «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
});

test('PGN-1: 35 designs — page 1 holds 30 chips, Next ▶, the page line, and Back names the warehouses', async () => {
  const s = await openStore('Lagos');
  assert.equal(s.text, '🚚 *Transfer from Lagos*\n\nPick a design:\n\npage 1 of 2');
  const c = chips(s);
  assert.equal(c.length, 30);
  assert.equal(c[0], 'D01 (1 bls) «trf:dg:0»');
  assert.equal(c[29], 'D30 (1 bls) «trf:dg:29»');
  assert.deepEqual(s.kb.slice(-2), [
    ['Next ▶ «trf:dgpg:1»'],
    ['⬅ Back to warehouses «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  assert.equal(sessionStore.get('777')._designs.length, 35, 'the session keeps the whole list');
});

test('PGN-1: page 2 holds the last 5 with absolute indexes; a tap opens the right design; Back reopens page 2', async () => {
  await openStore('Lagos');
  const before = bot.calls.filter((x) => x.method === 'sendMessage').length;
  await tap('trf:dgpg:1');
  const p2 = lastDraw();
  assert.equal(p2.method, 'editMessageText', 'redrawn in place');
  assert.equal(bot.calls.filter((x) => x.method === 'sendMessage').length, before, 'no second card');
  assert.equal(p2.text, '🚚 *Transfer from Lagos*\n\nPick a design:\n\npage 2 of 2');
  assert.deepEqual(chips(p2), [
    'D31 (1 bls) «trf:dg:30»', 'D32 (1 bls) «trf:dg:31»', 'D33 (1 bls) «trf:dg:32»',
    'D34 (1 bls) «trf:dg:33»', 'D35 (1 bls) «trf:dg:34»',
  ]);
  assert.deepEqual(p2.kb.slice(-2), [
    ['◀ Back «trf:dgpg:0»'],
    ['⬅ Back to warehouses «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  await tap('trf:dg:32');
  assert.equal(sessionStore.get('777').design, 'D33');
  assert.match(lastDraw().text, /^🚚 \*D33\* — pick a shade:/);
  await tap('trf:back');
  const back = lastDraw();
  assert.equal(back.text, '🚚 *Transfer from Lagos*\n\nPick a design:\n\npage 2 of 2', 'the page the person left');
  // …and from the quantity step too.
  await tap('trf:dg:33');
  await tap('trf:sh:0');
  assert.equal(sessionStore.get('777').step, 'qty');
  await tap('trf:back');
  await tap('trf:back');
  assert.equal(lastDraw().text, '🚚 *Transfer from Lagos*\n\nPick a design:\n\npage 2 of 2');
});

test('PGN-1: a stale page number is clamped, never an error', async () => {
  await openStore('Lagos');
  await tap('trf:dgpg:99');
  assert.match(lastDraw().text, /page 2 of 2$/);
  await tap('trf:dgpg:-3');
  assert.match(lastDraw().text, /page 1 of 2$/);
  await tap('trf:dgpg:1');
  await tap('trf:dgpg:abc');
  assert.match(lastDraw().text, /page 1 of 2$/);
  assert.equal(sessionStore.get('777')._dgPage, 0);
});

test('PGN-1: a page tap outside the design step does nothing', async () => {
  await openStore('Lagos');
  await tap('trf:dg:0');
  const n = draws().length;
  await tap('trf:dgpg:1');
  assert.equal(draws().length, n, 'nothing redrawn');
  assert.equal(sessionStore.get('777').step, 'shade');
});

test('PGN-1: choosing another source store starts on page 1', async () => {
  await openStore('Lagos');
  await tap('trf:dgpg:1');
  await tap('trf:back'); // design → source
  const src = lastDraw();
  assert.match(src.text, /From which warehouse\?/);
  const chip = src.kb.flat().find((x) => x.startsWith('📦 Lagos '));
  await tap(chip.slice(chip.lastIndexOf('«') + 1, -1));
  assert.match(lastDraw().text, /page 1 of 2$/);
  assert.equal(sessionStore.get('777')._dgPage, 0);
});
