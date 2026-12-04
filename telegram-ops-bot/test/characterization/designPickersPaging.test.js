'use strict';

/**
 * PGN-1 (owner, 04-Dec-2026: no picker list is silently cut) — two design
 * pickers of the controller, driven through the REAL controller:
 *
 *   💲 Update Price      45 designs a page (15 rows of 3, the old cap), `uppg:<n>`
 *   📷 Upload Product Photo  24 designs a page (the old cap), `dap:dpg:<n>`
 *
 * A list that fits one page is drawn byte for byte as before (pinned first).
 * A longer one gets the `◀ Back` / `Next ▶` row right under the chips and a
 * `page 2 of 3` line; a page tap redraws the same message; a chip keeps its
 * value callback; Back from the next step reopens the page the person left.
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
const row = (pkg, design, shade = '3') => [pkg, 'SA/1', '', design, shade, 1, 30, 'available', 'IDUMOTA', 1500, '2026-12-02', '', '', 0, 0, '', 'fabric', `U-${pkg}`, '2026-12-02', '', '', 'Dec26B', ''];

const sheets = createFakeSheets({ Inventory: [INV_HEADER] });
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const designAssetsRepo = require(path.join(SRC, 'repositories/designAssetsRepository'));

const ADMIN = '777';
const MENU_MSG = 500;

/** `n` designs D1000…, one than each. */
function designs(n) {
  return Array.from({ length: n }, (_, i) => `D${1000 + i}`);
}
function stock(list) {
  sheets._store.set('Inventory', [INV_HEADER, ...list.map((d, i) => row(String(9000 + i), d))]);
  inventoryRepository.invalidateCache();
  sessionStore.clear(ADMIN);
}
const tap = (bot, data, msgId = MENU_MSG) => controller.handleCallbackQuery(bot, cb(data, ADMIN, msgId));
const screens = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method));
const last = (bot) => { const s = screens(bot); return s[s.length - 1]; };
const kb = (c) => c.args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const rowsOf3 = (list, cbOf) => {
  const out = [];
  for (let i = 0; i < list.length; i += 3) out.push(list.slice(i, i + 3).map((d) => `${d}|${cbOf(d)}`));
  return out;
};

/* ── 💲 Update Price ──────────────────────────────────────────────────── */

const UP_TEXT = '💲 *Update Price*\n\nSelect the design:';

test('pin: Update Price with 10 designs is drawn exactly as before', async () => {
  const list = designs(10);
  stock(list);
  const bot = createFakeBot();
  await tap(bot, 'act:update_price');
  const s = last(bot);
  assert.equal(s.method, 'editMessageText');
  assert.equal(s.args.opts.message_id, MENU_MSG);
  assert.equal(s.args.text, UP_TEXT);
  assert.deepEqual(kb(s), [...rowsOf3(list, (d) => `upd:${d}`), ['❌ Cancel|upcanc:0']]);
});

test('Update Price with 60 designs: 45 a page, Next / Back, page line, redrawn in place', async () => {
  const list = designs(60);
  stock(list);
  const bot = createFakeBot();
  await tap(bot, 'act:update_price');
  let s = last(bot);
  assert.equal(s.args.text, `${UP_TEXT}\n\npage 1 of 2`);
  assert.deepEqual(kb(s), [...rowsOf3(list.slice(0, 45), (d) => `upd:${d}`), ['Next ▶|uppg:1'], ['❌ Cancel|upcanc:0']]);

  const before = screens(bot).length;
  await tap(bot, 'uppg:1');
  s = last(bot);
  assert.equal(screens(bot).length, before + 1);
  assert.equal(s.method, 'editMessageText', 'the page is redrawn in place');
  assert.equal(s.args.opts.message_id, MENU_MSG);
  assert.equal(s.args.text, `${UP_TEXT}\n\npage 2 of 2`);
  assert.deepEqual(kb(s), [...rowsOf3(list.slice(45), (d) => `upd:${d}`), ['◀ Back|uppg:0'], ['❌ Cancel|upcanc:0']]);
  assert.equal(sessionStore.get(ADMIN).page, 1);

  // A design from page 2 goes on to the shade screen.
  await tap(bot, 'upd:D1050');
  s = last(bot);
  assert.match(s.args.text, /✓ Design: \*D1050\*/);
  assert.ok(kb(s).flat().includes('⬅️ Back|upb:design'));

  // Back from the shade screen reopens page 2.
  await tap(bot, 'upb:design');
  s = last(bot);
  assert.equal(s.args.text, `${UP_TEXT}\n\npage 2 of 2`);
  assert.equal(kb(s)[0][0], 'D1045|upd:D1045');

  // A stale page is clamped, never an error.
  await tap(bot, 'uppg:7');
  s = last(bot);
  assert.equal(s.args.text, `${UP_TEXT}\n\npage 2 of 2`);
  assert.equal(sessionStore.get(ADMIN).page, 1);

  assert.equal(bot.calls.filter((c) => c.method === 'sendMessage').length, 0, 'one message, edited throughout');
});

test('a page tap with no Update Price open says the session expired', async () => {
  stock(designs(60));
  const bot = createFakeBot();
  await tap(bot, 'uppg:1');
  const toast = bot.calls.filter((c) => c.method === 'answerCallbackQuery').pop();
  assert.equal(toast.args.opts.text, 'Session expired.');
  assert.equal(screens(bot).length, 0);
});

/* ── 📷 Upload Product Photo ──────────────────────────────────────────── */

const PH_TEXT = '📷 *Upload Product Photo*\n\nStep 1 / 4 — Pick a design number.\n_(✓ = photo already exists; submitting again will replace it after admin approval)_';
const PH_TAIL = [['✏️ Type a design number|dap:dtype'], ['❌ Cancel|dap:cancel']];
const tick = (d) => (d === 'D1001' ? `✓ ${d}` : d);
designAssetsRepo.list = async () => [{ design: 'D1001' }];
const phRows = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i += 3) out.push(list.slice(i, i + 3).map((d) => `${tick(d)}|dap:dpick:${d}`));
  return out;
};

test('pin: the photo picker with 10 designs is sent exactly as before', async () => {
  const list = designs(10);
  stock(list);
  const bot = createFakeBot();
  await tap(bot, 'act:upload_design_photo');
  const s = last(bot);
  assert.equal(s.method, 'sendMessage');
  assert.equal(s.args.text, PH_TEXT);
  assert.equal(s.args.opts.parse_mode, 'Markdown');
  assert.deepEqual(kb(s), [...phRows(list), ...PH_TAIL]);
  assert.equal(sessionStore.get(ADMIN).flowMessageId, 1001);
});

test('the photo picker with 40 designs: 24 a page, the second page edits the first message', async () => {
  const list = designs(40);
  stock(list);
  const bot = createFakeBot();
  await tap(bot, 'act:upload_design_photo');
  let s = last(bot);
  assert.equal(s.method, 'sendMessage');
  assert.equal(s.args.text, `${PH_TEXT}\n\npage 1 of 2`);
  assert.deepEqual(kb(s), [...phRows(list.slice(0, 24)), ['Next ▶|dap:dpg:1'], ...PH_TAIL]);
  const cardId = sessionStore.get(ADMIN).flowMessageId;

  await tap(bot, 'dap:dpg:1', cardId);
  s = last(bot);
  assert.equal(s.method, 'editMessageText', 'redrawn in place, not sent again');
  assert.equal(s.args.opts.message_id, cardId);
  assert.equal(s.args.text, `${PH_TEXT}\n\npage 2 of 2`);
  assert.deepEqual(kb(s), [...phRows(list.slice(24)), ['◀ Back|dap:dpg:0'], ...PH_TAIL]);
  assert.equal(sessionStore.get(ADMIN).designPage, 1);
  assert.equal(bot.calls.filter((c) => c.method === 'sendMessage').length, 1);

  // A stale page is clamped.
  await tap(bot, 'dap:dpg:9', cardId);
  assert.equal(last(bot).args.text, `${PH_TEXT}\n\npage 2 of 2`);
  assert.equal(sessionStore.get(ADMIN).designPage, 1);

  // A design picked from page 2 goes on to the container step.
  await tap(bot, 'dap:dpick:D1030', cardId);
  assert.equal(sessionStore.get(ADMIN).design, 'D1030');
});
