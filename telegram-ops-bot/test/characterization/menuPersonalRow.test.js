'use strict';
/**
 * MNU-2 (owner, 24-Dec-2026: "are you still rearranging the tiles on the basis
 * of usage, personalised to that particular user?" … "Go with your
 * recommendation and deploy").
 *
 * Drives the REAL controller. The main menu's grid is fixed (BUSINESS_RULES
 * 15); ONE row of up to two of the person's own most-opened tiles is drawn
 * UNDER it, above More Options, on the first screen of their own chat.
 */
process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = 'o1,s1,m1,x1,n1';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'received_at', 'grn_id', 'arrival_batch'];
const inv = (pkg, than, wh) => [pkg, 'IND1', '', '9006', '3', than, 30, 'available', wh, 1500, '2026-03-01', '', '', '', '', '', 'fabric', `BAL-${pkg}-${than}`, '2026-03-01', '', 'Mar26'];
const SETTINGS = [['key', 'value', 'notes']];
installFakeSheets(createFakeSheets({
  Inventory: [INV_H, inv('5801', 1, 'Lagos'), inv('5801', 2, 'Lagos'), inv('5901', 1, 'Kano office')],
  Settings: SETTINGS,
}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const logger = require(path.join(SRC, 'utils/logger')); for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const navGuard = require(path.join(SRC, 'utils/navGuard'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const departmentsRepo = require(path.join(SRC, 'repositories/departmentsRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const menuFavourites = require(path.join(SRC, 'services/menuFavourites'));

const person = (user_id, name, role, dept, warehouses = []) => ({ user_id, name, role, departments: dept ? [dept] : [], department: dept, status: 'active', warehouses });
const USERS = [
  person('777', 'Krishna', 'admin', '', ['Lagos', 'Kano office']),
  person('o1', 'Abdul', 'employee', 'Operations', ['Lagos']),
  person('s1', 'Sani', 'employee', 'Sales', ['Lagos']),
  person('x1', 'Xavier', 'employee', 'Operations', ['Lagos']),
  person('m1', 'Mark', 'marketer', 'Sales', ['Lagos']),
  person('n1', 'Nuhu', 'salesman', 'Sales', ['Lagos']),
];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
const DEPTS = {
  Operations: ['supply_request', 'bundle_sale', 'sell_bale', 'check_stock', 'list_packages', 'transfer_stock', 'transfers_view', 'return_than', 'customer_details', 'add_customer', 'payment_received', 'office_expense', 'upload_receipt', 'my_orders'],
  Sales: ['supply_request', 'my_orders', 'give_sample', 'customer_details', 'upload_receipt', 'create_order'],
};
departmentsRepo.findByName = async (n) => (DEPTS[n] ? { dept_name: n, status: 'active', allowed_activities: DEPTS[n] } : null);

// The recorded taps of the last four weeks, as the database would hand them over.
let TAPS = {};
const rows = () => Object.entries(TAPS).flatMap(([uid, f]) => Object.entries(f).map(([feature, days]) => ({ user_id: uid, feature, days, taps: days * 3 })));
let tilesCell = null;
const origGetAll = settingsRepository.getAll;
const origStrict = settingsRepository.getAllStrict;
const withCell = (s) => (tilesCell === null ? s : { ...s, MENU_PERSONAL_TILES: tilesCell });
settingsRepository.getAll = async () => withCell(await origGetAll());
settingsRepository.getAllStrict = async () => withCell(await origStrict());

const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || c.args.replyMarkup || {}).inline_keyboard;
const rowsOf = (kb) => (kb || []).map((r) => r.map((b) => `${b.text} <${b.callback_data}>`).join(' | '));
const screens = (bot) => bot.calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && kbOf(c));
const lastScreen = (bot) => { const s = screens(bot); return s[s.length - 1]; };
async function menu(uid, chatId = uid, text = '/menu') {
  const bot = createFakeBot();
  await controller.handleMessage(bot, { chat: { id: chatId }, from: { id: uid, first_name: 'X' }, text });
  return bot;
}
async function tap(uid, data, mid = 5, chatId = uid) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, { id: 'q', data, from: { id: uid }, message: { chat: { id: chatId }, message_id: mid } });
  return bot;
}
const menuRows = async (uid, chatId) => rowsOf(kbOf(lastScreen(await menu(uid, chatId))));

function use(taps, { on = true } = {}) {
  TAPS = taps;
  menuFavourites._internals.reset();
  menuFavourites._internals.install({ reader: async () => rows(), enabled: on });
}

test.beforeEach(() => { tilesCell = null; });
test.afterEach(() => {
  for (const u of USERS) { sessionStore.clear(u.user_id); navGuard.rememberHub(u.user_id, null); }
  menuFavourites._internals.reset();
});

const ADMIN_GRID = [
  '🛒 Sales & Marketing <act:supply_request> | 📦 Inventory <act:__hub__:inventory>',
  '👥 CRM <act:__hub__:crm> | 💰 Finance <act:__hub__:finance>',
  '🗓 Human Resources <act:__hub__:hr> | 📊 Reporting <act:__hub__:reporting>',
];
const MORE9 = '📋 More Options (9) <act:__more__>';
// An Operations employee here: six entries on the first screen, one more behind More Options.
const OPS_GRID = [
  '🛒 Sales & Marketing <act:supply_request> | 📦 Inventory <act:__hub__:inventory>',
  '👥 CRM <act:__hub__:crm> | 💰 Finance <act:__hub__:finance>',
  '📍 Mark Attendance <act:mark_attendance> | 📋 Tasks & Planning <act:__hub__:planning>',
];
const MORE1 = '📋 More Options (1) <act:__more__>';

test('recording off (as in every other test of the suite): the menu is exactly as before', async () => {
  use({ 777: { bundle_sale: 20, approvals_inbox: 18 } }, { on: false });
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
  menuFavourites._internals.reset(); // no seam at all: the tracker itself says off (no database in tests)
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
});

test('admin: the row sits UNDER the grid and above More Options; no grid tile has moved', async () => {
  use({ 777: { bundle_sale: 20, approvals_inbox: 18, check_stock: 9 }, o1: { transfer_stock: 22 } });
  const bot = await menu('777');
  const s = lastScreen(bot);
  assert.equal(s.args.text, '👋 Hi *Krishna* (Admin)! What would you like to do?', 'the text is unchanged');
  assert.deepEqual(rowsOf(kbOf(s)), [
    ...ADMIN_GRID,
    '🧵 Sell Bundles / Than <act:__fav__:bundle_sale> | 🛂 Approvals <act:__fav__:approvals_inbox>',
    MORE9,
  ]);
});

test('after More Options the whole grid is drawn as before, without the row; Back brings the first screen with it', async () => {
  use({ 777: { bundle_sale: 20, approvals_inbox: 18 } });
  const all = rowsOf(kbOf(lastScreen(await tap('777', 'act:__more__'))));
  assert.equal(all.length, 8);
  assert.ok(!all.some((r) => r.includes('act:__fav__:')), 'no starred row on the full screen');
  assert.equal(all[6], '🛂 Approvals <act:approvals_inbox> | 📈 Business Glance <act:business_glance>', 'Approvals once, in its own place');
  const back = rowsOf(kbOf(lastScreen(await tap('777', 'act:__back__'))));
  assert.deepEqual(back, [...ADMIN_GRID, '🧵 Sell Bundles / Than <act:__fav__:bundle_sale> | 🛂 Approvals <act:__fav__:approvals_inbox>', MORE9]);
});

test('an employee: their own two, only from tiles they may open, never a tile already on their first screen', async () => {
  use({
    777: { approvals_inbox: 25 },
    o1: { transfer_stock: 22, bundle_sale: 15, approvals_inbox: 28, stock_value: 27, supply_request: 26, payments: 9, __more__: 28 },
  });
  assert.deepEqual(await menuRows('o1'), [
    ...OPS_GRID,
    '🧵 Sell Bundles / Than <act:__fav__:bundle_sale> | 🚚 Transfer Stock <act:__fav__:transfer_stock>',
    MORE1,
  ], 'Approvals and Stock Value are not theirs to open; the Supply Request is the first-screen door; More Options is no tile');
});

test('one qualifying tile is one wide button; fewer than five days is no row at all', async () => {
  use({ o1: { transfer_stock: 5, bundle_sale: 4 }, x1: { transfer_stock: 4, bundle_sale: 4 } });
  assert.deepEqual(await menuRows('o1'), [...OPS_GRID, '🚚 Transfer Stock <act:__fav__:transfer_stock>', MORE1]);
  assert.deepEqual(await menuRows('x1'), [...OPS_GRID, MORE1], 'byte for byte the menu of before');
});

test('a person whose every tap is on first-screen entries gets no row', async () => {
  use({ s1: { supply_request: 28, payments: 20, upload_receipt: 12, mark_attendance: 24 } });
  const got = await menuRows('s1');
  assert.ok(!got.some((r) => r.includes('act:__fav__:')), JSON.stringify(got));
});

test('a tile whose access was removed leaves the row at the very next draw (the counts are kept, never the row)', async () => {
  use({ o1: { transfer_stock: 22, bundle_sale: 15 } });
  assert.match((await menuRows('o1'))[3], /Transfer Stock/);
  const saved = DEPTS.Operations;
  DEPTS.Operations = saved.filter((c) => c !== 'transfer_stock');
  try {
    assert.deepEqual(await menuRows('o1'), [...OPS_GRID, '🧵 Sell Bundles / Than <act:__fav__:bundle_sale>', MORE1]);
  } finally { DEPTS.Operations = saved; }
  assert.match((await menuRows('o1'))[3], /Transfer Stock/, 'and back when it is theirs again');
});

test('never in a group chat: the menu drawn there is the grid alone', async () => {
  use({ 777: { bundle_sale: 20, approvals_inbox: 18 } });
  assert.deepEqual(await menuRows('777', '-100123'), [...ADMIN_GRID, MORE9]);
  const back = rowsOf(kbOf(lastScreen(await tap('777', 'act:__back__', 5, '-100123'))));
  assert.deepEqual(back, [...ADMIN_GRID, MORE9], 'nor when the menu is redrawn there by a tap');
});

test('a marketer keeps the one-tile menu, whatever was recorded', async () => {
  use({ m1: { my_products: 28, transfer_stock: 20, bundle_sale: 20 } });
  const got = await menuRows('m1');
  assert.ok(!got.some((r) => r.includes('act:__fav__:')), JSON.stringify(got));
  assert.ok(got.some((r) => r.includes('act:my_products')));
});

test('Settings MENU_PERSONAL_TILES: 0 switches the row off, 1 shows one tile, an empty cell is the default two', async () => {
  use({ 777: { bundle_sale: 20, approvals_inbox: 18 } });
  tilesCell = 0;
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
  tilesCell = 1;
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, '🧵 Sell Bundles / Than <act:__fav__:bundle_sale>', MORE9]);
  tilesCell = null;
  assert.equal((await origGetAll()).MENU_PERSONAL_TILES, 2, 'the in-code default');
  assert.equal((await menuRows('777'))[3], '🧵 Sell Bundles / Than <act:__fav__:bundle_sale> | 🛂 Approvals <act:__fav__:approvals_inbox>');
});

test('a failed read of the taps: the menu is drawn at once, without the row', async () => {
  menuFavourites._internals.reset();
  menuFavourites._internals.install({ reader: async () => { throw new Error('connection refused'); }, enabled: true });
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
  const t0 = Date.now();
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
  assert.ok(Date.now() - t0 < 300, `the second draw took ${Date.now() - t0} ms`);
});

test('a database that does not answer: ONE menu waits a moment, every other is drawn at once', async () => {
  menuFavourites._internals.reset();
  menuFavourites._internals.install({ reader: () => new Promise(() => {}), enabled: true });
  const keep = setTimeout(() => {}, 10000);
  try {
    assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
    const t0 = Date.now();
    assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
    assert.deepEqual((await menuRows('o1')).slice(0, 3), OPS_GRID);
    rowsOf(kbOf(lastScreen(await tap('777', 'act:__back__'))));
    assert.ok(Date.now() - t0 < 1000, `three more draws took ${Date.now() - t0} ms`);
  } finally { clearTimeout(keep); }
});

test('Settings 0 holds through a Settings sheet that cannot be read', async () => {
  use({ 777: { bundle_sale: 20, approvals_inbox: 18 } });
  tilesCell = 0;
  assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9]);
  const saved = settingsRepository.getAllStrict;
  settingsRepository.getAllStrict = async () => { throw new Error('Quota exceeded'); };
  tilesCell = null; // the plain read now answers the default 2, as it does in an outage
  try {
    assert.deepEqual(await menuRows('777'), [...ADMIN_GRID, MORE9], 'still no row');
  } finally { settingsRepository.getAllStrict = saved; }
});

test('a tile that stands alone behind More Options can be starred; one on the first screen cannot', async () => {
  const saved = DEPTS.Sales;
  DEPTS.Sales = [...saved, 'snap_sale'];
  try {
    use({ s1: { snap_sale: 9, supply_request: 28 } });
    const got = await menuRows('s1');
    const star = got.findIndex((r) => r.includes('act:__fav__:'));
    assert.equal(got[star], '📸 Snap Sale <act:__fav__:snap_sale>');
    assert.match(got[star + 1], /^📋 More Options \(\d+\) <act:__more__>$/, 'directly above More Options');
    assert.ok(!got.slice(0, star).some((r) => r.includes('act:snap_sale')), 'Snap Sale itself is behind More Options');
  } finally { DEPTS.Sales = saved; }
});

test('hidden tiles and tiles a person holds no grant for are never starred, whatever was recorded', async () => {
  use({
    777: { customer_history: 28, customer_pattern: 28, customer_notes: 28, customer_ranking: 28, bundle_sale: 6 },
    o1: { store_sales: 28, customer_supplies: 28, drive_photos: 28, remove_warehouse: 28, agent_data: 28, transfer_stock: 6 },
  });
  assert.deepEqual((await menuRows('777')).filter((r) => r.includes('act:__fav__:')), ['🧵 Sell Bundles / Than <act:__fav__:bundle_sale>']);
  assert.deepEqual((await menuRows('o1')).filter((r) => r.includes('act:__fav__:')), ['🚚 Transfer Stock <act:__fav__:transfer_stock>']);
});

test('a marketer and a salesman: the row is not even asked for', async () => {
  use({ m1: { transfer_stock: 28 }, n1: { transfer_stock: 28 }, o1: { transfer_stock: 28 } });
  const orig = menuFavourites.rowFor;
  const asked = [];
  menuFavourites.rowFor = async (uid) => { asked.push(String(uid)); return [{ text: '🚚 Forced', callback_data: 'act:__fav__:transfer_stock' }]; };
  try {
    for (const uid of ['m1', 'n1']) {
      const got = await menuRows(uid);
      assert.ok(!got.some((r) => r.includes('act:__fav__:')), `${uid}: ${JSON.stringify(got)}`);
    }
    assert.deepEqual(asked, []);
    assert.ok((await menuRows('o1')).some((r) => r.includes('🚚 Forced')), 'an employee\'s menu does ask');
    assert.deepEqual(asked, ['o1']);
    await menu('o1', '-100123');
    await tap('o1', 'act:__more__');
    assert.deepEqual(asked, ['o1'], 'not asked in a group, nor for the full screen');
  } finally { menuFavourites.rowFor = orig; }
});

test('a starred tap opens the tile exactly as its own button does', async () => {
  use({ o1: { transfer_stock: 22, check_stock: 9 } });
  const viaStar = await tap('o1', 'act:__fav__:transfer_stock', 5);
  const starSession = sessionStore.get('o1');
  assert.ok(starSession && /transfer/.test(starSession.type), `the transfer wizard is open (${starSession && starSession.type})`);
  sessionStore.clear('o1');
  const viaTile = await tap('o1', 'act:transfer_stock', 5);
  const shape = (bot) => bot.calls.filter((c) => c.method !== 'answerCallbackQuery').map((c) => [c.method, c.args.text || '', rowsOf(kbOf(c) || [])]);
  assert.deepEqual(shape(viaStar), shape(viaTile));
  assert.deepEqual(navGuard.footerFor('o1'), [[
    { text: '⬅ Back to Move Stock', callback_data: 'act:__hub__:stock_move' }, { text: '🏠 Menu', callback_data: 'act:__back__' },
  ]], 'the Back footer names the tile\'s own section');
});

test('a starred tap over a live flow ends that flow first: its card comes down, as after a section tap', async () => {
  use({ 777: { check_stock: 9 } });
  sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', flowMessageId: 1002, previewMessageId: 1001, cart: [{ design: '9006', shade: '3', bales: 1 }] });
  const bot = await tap('777', 'act:__fav__:check_stock', 1003);
  const deleted = bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => Number(c.args.messageId ?? c.args.message_id ?? c.args[1]));
  assert.ok(deleted.includes(1002) && deleted.includes(1001), `the old request's card and photo are deleted (${JSON.stringify(deleted)})`);
  assert.ok(!deleted.includes(1003), 'the tapped menu message is kept');
  const s = sessionStore.get('777');
  assert.ok(!s || s.type !== 'supply_req_flow', 'the old request is over');
  // The tile's own button, tapped inside a flow, ends nothing (unchanged).
  sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', flowMessageId: 1002, cart: [] });
  const plain = await tap('777', 'act:check_stock', 1003);
  assert.equal(plain.calls.filter((c) => c.method === 'deleteMessage').length, 0);
});

test('a starred button that names no tile draws the first screen again and opens nothing', async () => {
  use({ 777: { bundle_sale: 20 } });
  for (const bad of ['act:__fav__:no_such_tile', 'act:__fav__:', 'act:__fav__:__more__']) {
    const bot = await tap('777', bad, 5);
    const s = lastScreen(bot);
    assert.match(s.args.text, /What would you like to do\?/, bad);
    assert.deepEqual(rowsOf(kbOf(s)), [...ADMIN_GRID, '🧵 Sell Bundles / Than <act:__fav__:bundle_sale>', MORE9], bad);
    assert.equal(sessionStore.get('777'), null, bad);
  }
  // Over a live flow it ends nothing: the request and its cards stay.
  sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', flowMessageId: 1002, previewMessageId: 1001, cart: [] });
  const bot = await tap('777', 'act:__fav__:no_such_tile', 1003);
  assert.equal(bot.calls.filter((c) => c.method === 'deleteMessage').length, 0);
  assert.equal(sessionStore.get('777').type, 'supply_req_flow');
});

test('a starred tile whose button name differs from its code opens that tile, with its own section for Back', async () => {
  use({ 777: { mark_delivered: 9, manage_wh: 9 } });
  const shape = (bot) => bot.calls.filter((c) => c.method !== 'answerCallbackQuery').map((c) => [c.method, c.args.text || '', rowsOf(kbOf(c) || [])]);
  for (const [tail, hub, back] of [['mark_delivered', 'orders', '⬅ Back to Orders'], ['manage_wh', 'warehouses', '⬅ Back to Warehouses']]) {
    navGuard.rememberHub('777', 'crm'); // the section the person was in before
    const viaStar = await tap('777', `act:__fav__:${tail}`, 5);
    assert.ok(!viaStar.calls.some((c) => /Feature coming soon/.test(String(c.args.text || ''))), tail);
    assert.deepEqual(navGuard.footerFor('777')[0][0], { text: back, callback_data: `act:__hub__:${hub}` }, tail);
    sessionStore.clear('777');
    navGuard.rememberHub('777', hub);
    const viaTile = await tap('777', `act:${tail}`, 5);
    assert.deepEqual(shape(viaStar), shape(viaTile), tail);
    sessionStore.clear('777');
  }
});

test('a starred tap on the very message a live flow drew on keeps that message', async () => {
  use({ 777: { check_stock: 9 } });
  sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', flowMessageId: 1003, previewMessageId: 1001, cart: [] });
  const bot = await tap('777', 'act:__fav__:check_stock', 1003);
  const deleted = bot.calls.filter((c) => c.method === 'deleteMessage').map((c) => Number(c.args.messageId ?? c.args.message_id ?? c.args[1]));
  assert.deepEqual(deleted, [1001]);
});

test('every starred button fits Telegram\'s 64 bytes and the row never repeats a first-screen entry', async () => {
  const all = {};
  const registry = require(path.join(SRC, 'services/activityRegistry'));
  for (const a of registry.getAll()) if (menuFavourites.featureOf(a)) all[menuFavourites.featureOf(a)] = 28;
  use({ 777: all, o1: all });
  for (const uid of ['777', 'o1']) {
    const kb = kbOf(lastScreen(await menu(uid)));
    const flat = kb.flat();
    const stars = flat.filter((b) => String(b.callback_data).startsWith('act:__fav__:'));
    assert.equal(stars.length, 2, uid);
    for (const b of stars) {
      assert.ok(Buffer.byteLength(b.callback_data) <= 64);
      const own = `act:${b.callback_data.slice('act:__fav__:'.length)}`;
      const tile = registry.getByCallback(own);
      assert.equal(b.text, `${tile.icon} ${tile.label}`, 'the button reads as the tile reads in its section: its own icon, no star');
      assert.ok(!b.text.includes('⭐'), 'no star');
      assert.ok(!flat.some((x) => x.callback_data === own), `${own} is not also an entry of the first screen`);
    }
  }
});
