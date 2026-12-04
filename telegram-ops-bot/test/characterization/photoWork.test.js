'use strict';

/**
 * PWK-1 — 📷 Photo Work through the REAL controller: the tile and who sees
 * it, the admins' card, Show all, Assign (who → which → how often), the
 * employee's card and its chips into the 📷 Upload Product Photo door, the
 * reminder tick closing the work, Remind now and Stop.
 *
 * The tests run in order and share one memory store (photo_work rows).
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'a1,y1,x1,m1';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, design, than, status = 'available') => [pkg, 'IND1', '', design, '1', than, 30, status, 'Lagos', 1500, '2026-12-01', '', '', '', '', '', 'fabric', `BAL-${pkg}-${than}`, '2026-12-01', '', '', 'Dec26', 'TR'];
const bale = (pkg, design, n, status) => Array.from({ length: n }, (_, i) => inv(pkg, design, i + 1, status));

// 15 designs without a photo: 44200 (5 thans), 9059 (3), 9060 (2), 12 singles.
const SINGLES = Array.from({ length: 12 }, (_, i) => String(7001 + i));
const INVENTORY = [
  INV_H,
  ...bale('100', '44200', 5),
  ...bale('101', '9059', 3),
  ...bale('102', '9060', 2),
  ...SINGLES.map((d, i) => inv(String(200 + i), d, 1)),
  ...bale('300', '9006', 2),          // has its photo
  ...bale('301', '1234', 2, 'sold'),  // sold out: not chased
];
const ASSET_H = ['design', 'product_type', 'shade_count', 'shades', 'drive_file_id', 'telegram_file_id', 'uploaded_by', 'approved_by', 'created_at', 'status'];
const asset = (design, status) => [design, 'fabric', '1', '[]', '', '', '', '', '', status];

const fake = createFakeSheets({
  Inventory: INVENTORY,
  DesignAssets: [ASSET_H, asset('9006', 'active')],
  Settings: [['key', 'value', 'notes'], ['PHOTO_WORK_ADMIN_CARD', '0', '']],
});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const pool = require(path.join(SRC, 'db/postgresPool'));
pool.isEnabled = () => false;
const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const departmentsRepo = require(path.join(SRC, 'repositories/departmentsRepository'));
const repo = require(path.join(SRC, 'repositories/photoWorkRepository'));
const reminder = require(path.join(SRC, 'services/photoWorkReminder'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));

const person = (user_id, name, role, dept) => ({ user_id, name, role, departments: dept ? [dept] : [], department: dept || '', status: 'active', warehouses: ['Lagos'] });
const USERS = [
  person('777', 'Krishna', 'admin', ''),
  person('888', 'Musa', 'admin', ''),
  person('a1', 'Abdul', 'employee', 'Photo'),
  person('y1', 'Yarima', 'employee', 'Sales'),
  person('x1', 'Xavier', 'employee', 'Accounts'),
  person('m1', 'Mark', 'marketer', 'Sales'),
];
usersRepository.getAll = async () => USERS;
usersRepository.findByUserId = async (id) => USERS.find((u) => u.user_id === String(id)) || null;
const DEPTS = {
  Photo: ['upload_design_photo'],
  Sales: ['supply_request', 'photo_work'],
  Accounts: ['check_stock'],
};
departmentsRepo.findByName = async (n) => (DEPTS[n] ? { dept_name: n, status: 'active', allowed_activities: DEPTS[n] } : null);

repo._reset();
reminder._reset();

/* ── helpers ── */

const ALL_CALLBACKS = [];
const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
function collect(bot) {
  for (const c of bot.calls) for (const b of kbOf(c).flat()) if (b && b.callback_data) ALL_CALLBACKS.push(b.callback_data);
  return bot;
}
async function tap(uid, data, mid = 5) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, { id: `q-${data}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: mid } });
  return collect(bot);
}
const screens = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
const last = (bot) => { const s = screens(bot); return s[s.length - 1]; };
const lastText = (bot) => String((last(bot) && last(bot).args.text) || '');
const buttons = (call) => kbOf(call).flat().map((b) => `${b.text}|${b.callback_data}`);
const NAV_FOOTER = /act:__back__|act:__hub__:/;
const sentTo = (bot, chat) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === chat);
const toast = (bot) => {
  const a = bot.calls.find((c) => c.method === 'answerCallbackQuery');
  return (a && a.args.opts && a.args.opts.text) || '';
};
function setAsset(design, status) {
  const rows = fake._store.get('DesignAssets');
  const row = rows.find((r) => r[0] === design);
  if (row) row[9] = status; else rows.push(asset(design, status));
}
async function menuButtons(uid) {
  const out = [];
  const bot = createFakeBot();
  await controller.handleMessage(bot, { chat: { id: uid }, from: { id: uid, first_name: 'X' }, text: '/menu' });
  for (const c of bot.calls) out.push(...buttons(c));
  for (const hub of ['inventory', 'designs']) {
    const b = await tap(uid, `act:__hub__:${hub}`);
    for (const c of b.calls) out.push(...buttons(c));
  }
  return out;
}

// Lagos = UTC+1. 07-Dec-2026 is a Monday, 06-Dec a Sunday.
const MON_0800 = new Date('2026-12-07T07:00:00Z');
const MON_1500 = new Date('2026-12-07T14:00:00Z');
const MON_1900 = new Date('2026-12-07T18:00:00Z');
const SUN_1000 = new Date('2026-12-06T09:00:00Z');

let abdulId;
let yarimaId;

/* ── the tile ── */

test('who sees the tile: an admin, a department listing photo_work — not anyone else', async () => {
  assert.ok((await menuButtons('777')).some((b) => b.endsWith('|act:photo_work')), 'admin');
  // Finding 9: a department whose ONLY Inventory tile is Upload Product Photo
  // keeps that tile promoted onto its main menu (one tap); no Photo Work tile
  // is added beside it. Abdul still reaches his card (the tile code and the
  // pwk: taps are authorised by the assignment, below).
  const abdul = await menuButtons('a1');
  assert.ok(abdul.includes('📷 Upload Product Photo|act:upload_design_photo'), 'the one tile stays one tap');
  assert.ok(!abdul.some((b) => b.endsWith('|act:photo_work')), 'no Photo Work tile beside a lone upload tile');
  assert.ok((await menuButtons('y1')).some((b) => b.endsWith('|act:photo_work')), 'photo_work listed');
  assert.ok(!(await menuButtons('x1')).some((b) => b.endsWith('|act:photo_work')), 'Accounts: no tile');
});

test('an admin opens the tile: the admins\' card, nobody assigned yet', async () => {
  const bot = await tap('777', 'act:photo_work');
  const edit = last(bot);
  assert.equal(edit.method, 'editMessageText', 'drawn in place of the menu');
  assert.equal(edit.args.text, '📷 Photos needed · 15 designs\n44200 · 9059 · 9060 · 7001 · 7002 …and 10 more');
  assert.ok(!edit.args.opts.parse_mode, 'plain text');
  assert.deepEqual(buttons(edit).slice(0, 2), ['👤 Assign|pwk:as', '📋 Show all|pwk:list:0']);
});

test('📋 Show all pages twelve designs with their stock and who holds them', async () => {
  let bot = await tap('777', 'pwk:list:0');
  const lines = lastText(bot).split('\n');
  assert.equal(lines[0], '📋 Designs without a photo · 15');
  assert.equal(lines[1], 'page 1 of 2');
  assert.match(lines[2], /^44200 · \S.* · not assigned$/);
  assert.equal(lines.length, 14);
  assert.deepEqual(buttons(last(bot)), ['Next ▶|pwk:list:1', '⬅ Photo Work|pwk:home']);
  bot = await tap('777', 'pwk:list:1');
  assert.equal(lastText(bot).split('\n')[1], 'page 2 of 2');
  assert.deepEqual(buttons(last(bot)), ['◀ Back|pwk:list:0', '⬅ Photo Work|pwk:home']);
});

/* ── Assign ── */

test('Assign: who → pick two → every 6 hours; Abdul\'s card arrives at once', async () => {
  let bot = await tap('777', 'pwk:as');
  assert.match(lastText(bot), /^📷 Photo Work · Assign\nWho takes the photos\?/);
  const who = buttons(last(bot));
  assert.deepEqual(who.filter((b) => /pwk:w:/.test(b)), ['👤 Abdul|pwk:w:0', '🔒 Xavier|pwk:w:1', '🔒 Yarima|pwk:w:2']);
  assert.ok(!who.some((b) => /Krishna|Musa|Mark/.test(b)), 'admins and marketers are not offered');

  bot = await tap('777', 'pwk:w:0');
  assert.equal(lastText(bot), '📷 Assign to Abdul\nWhich designs?');
  assert.deepEqual(buttons(last(bot)), ['✅ All 15 not assigned|pwk:all', '☑ Pick designs|pwk:pick', '⬅ Back|pwk:wp:0']);

  bot = await tap('777', 'pwk:pick');
  assert.match(lastText(bot), /Tick the designs, then Continue\.\npage 1 of 2$/);
  await tap('777', 'pwk:t:0');
  bot = await tap('777', 'pwk:t:1');
  assert.ok(buttons(last(bot)).includes('☑ 44200|pwk:t:0'));
  assert.ok(buttons(last(bot)).includes('✅ Continue (2)|pwk:go'));
  // Finding 11: the page chip is ◀ Prev, so the screen has ONE Back (the step exit).
  bot = await tap('777', 'pwk:tp:1');
  assert.ok(buttons(last(bot)).includes('◀ Prev|pwk:tp:0'));
  assert.equal(buttons(last(bot)).filter((b) => /Back/.test(b)).length, 1, 'one Back button');
  await tap('777', 'pwk:tp:0');

  bot = await tap('777', 'pwk:go');
  assert.equal(lastText(bot), '📷 Assign to Abdul · 2 designs\nHow often should the reminder come?');
  assert.ok(buttons(last(bot)).includes('⬅ Back|pwk:ob'));
  // Finding 11: ⬅ Back from How often returns to the tick screen with the ticks kept.
  bot = await tap('777', 'pwk:ob');
  assert.match(lastText(bot), /Tick the designs, then Continue\./);
  assert.ok(buttons(last(bot)).includes('☑ 44200|pwk:t:0'));
  assert.ok(buttons(last(bot)).includes('☑ 9059|pwk:t:1'));
  assert.ok(buttons(last(bot)).includes('✅ Continue (2)|pwk:go'));
  bot = await tap('777', 'pwk:go');
  assert.equal(lastText(bot), '📷 Assign to Abdul · 2 designs\nHow often should the reminder come?');
  assert.deepEqual(buttons(last(bot)).slice(0, 5), ['🔔 Once|pwk:c:0', '🔁 Every 6 hours|pwk:c:360', '🔁 Every 12 hours|pwk:c:720', '🔁 Daily|pwk:c:1440', '🔁 Every 2 days|pwk:c:2880']);

  bot = await tap('777', 'pwk:c:360');
  const card = sentTo(bot, 'a1');
  assert.equal(card.length, 1, 'the card goes out at once');
  assert.equal(card[0].args.text, '📷 Photos to upload · 2 left\nFrom Krishna · every 6 hours');
  abdulId = (await repo.getActiveFor('a1')).id;
  assert.deepEqual(buttons(card[0]), [`📷 44200|pwk:u:${abdulId}:0`, `📷 9059|pwk:u:${abdulId}:1`]);
  assert.match(lastText(bot), /^✅ 2 designs given to Abdul · every 6 hours\n\n📷 Photos needed · 15 designs/);
  assert.match(lastText(bot), /With Abdul: 2 · Not assigned: 13/);
  assert.match(lastText(bot), /👤 Abdul · 2 left · every 6 hours/);
  assert.equal(sessionStore.get('777'), null, 'the Assign session is over');
});

test('assigning again to the same person ADDS designs; a locked person gets the one-line warning', async () => {
  await tap('777', 'pwk:as');
  await tap('777', 'pwk:w:0');
  let bot = await tap('777', 'pwk:pick');
  assert.ok(buttons(last(bot)).includes('☐ 9060|pwk:t:0'), 'designs Abdul holds are not offered again');
  await tap('777', 'pwk:t:0');
  await tap('777', 'pwk:go');
  bot = await tap('777', 'pwk:c:360');
  assert.ok(bot.calls.some((c) => c.method === 'deleteMessage'), 'the previous card is taken down');
  const card = sentTo(bot, 'a1')[0];
  assert.equal(card.args.text, '📷 Photos to upload · 3 left\nFrom Krishna · every 6 hours');
  assert.equal((await repo.getActiveFor('a1')).id, abdulId, 'still one assignment');
  assert.match(lastText(bot), /^✅ 1 design given to Abdul · every 6 hours/);

  // Yarima's department cannot open the upload door: marked and warned, still assignable.
  await tap('888', 'pwk:as');
  bot = await tap('888', 'pwk:w:2');
  assert.equal(lastText(bot), '📷 Assign to Yarima\n⚠️ Yarima cannot open 📷 Upload Product Photo yet — add upload_design_photo to their department.\nWhich designs?');
  assert.equal(buttons(last(bot))[0], '✅ All 12 not assigned|pwk:all');
  await tap('888', 'pwk:all');
  // Finding 11: ⬅ Back from How often after All returns to Which.
  bot = await tap('888', 'pwk:ob');
  assert.match(lastText(bot), /Which designs\?$/);
  await tap('888', 'pwk:all');
  // Finding 10: two taps on the interval chip at once give ONE card and no
  // "Nothing new was given" screen.
  const [b1, b2] = await Promise.all([tap('888', 'pwk:c:720'), tap('888', 'pwk:c:720')]);
  yarimaId = (await repo.getActiveFor('y1')).id;
  const cardsSent = [...sentTo(b1, 'y1'), ...sentTo(b2, 'y1')];
  assert.equal(cardsSent.length, 1, 'one card to Yarima');
  for (const b of [b1, b2]) assert.ok(!/Nothing new was given/.test(lastText(b)), lastText(b));
  assert.equal((await repo.getById(yarimaId)).sentCount, 1);
  const yc = cardsSent[0];
  assert.equal(yc.args.text, '📷 Photos to upload · 12 left\nFrom Musa · every 12 hours');
  assert.equal(buttons(yc).length, 12);
  assert.ok([b1, b2].some((b) => /^✅ 12 designs given to Yarima · every 12 hours/.test(lastText(b))));
  assert.equal(sessionStore.get('888'), null, 'the Assign session is over');
});

test('an employee cannot run the admin screens', async () => {
  const bot = await tap('a1', 'pwk:as');
  assert.equal(toast(bot), 'Admins only.');
  assert.equal(sessionStore.get('a1'), null);
});

/* ── the employee ── */

test('the employee opens the tile and sees the same card', async () => {
  const bot = await tap('a1', 'act:photo_work');
  assert.equal(lastText(bot), '📷 Photos to upload · 3 left\nFrom Krishna · every 6 hours');
  assert.deepEqual(buttons(last(bot)).filter((b) => b.includes('pwk:u:')), [
    `📷 44200|pwk:u:${abdulId}:0`, `📷 9059|pwk:u:${abdulId}:1`, `📷 9060|pwk:u:${abdulId}:2`,
  ]);
  const none = await tap('x1', 'act:photo_work');
  assert.equal(lastText(none), '📷 No photo work is assigned to you.');
});

test('a chip opens the upload door at THAT design — its container step', async () => {
  const bot = await tap('a1', `pwk:u:${abdulId}:1`);
  assert.match(lastText(bot), /Step 2 \/ 4 — Which container \(shipment\) does \*9059\* look like in this photo\?/);
  assert.deepEqual(buttons(last(bot))[0], '🚢 Dec26|dap:ct:0');
  const s = sessionStore.get('a1');
  assert.equal(s.type, 'design_asset_flow');
  assert.equal(s.design, '9059');
  // Finding 8: the door opened from a chip is anchored on its picker, so the
  // next step edits that one message in place (as from the tile).
  const picker = last(bot);
  assert.equal(picker.method, 'sendMessage');
  assert.equal(s.flowMessageId, 1001, 'the picker is the flow message');
  const next = await tap('a1', 'dap:ct:0', s.flowMessageId);
  const prompt = last(next);
  assert.equal(prompt.method, 'editMessageText', 'the photo prompt edits the picker');
  assert.equal(prompt.args.opts.message_id, 1001);
  assert.match(prompt.args.text, /Step 3 \/ 4 — \*Send the product photo\*/);
  assert.equal(next.calls.filter((c) => c.method === 'sendMessage').length, 0, 'nothing sent under it');
  sessionStore.clear('a1');
});

test('a person without upload access gets the lock line; a chip tapped by somebody else is refused', async () => {
  let bot = await tap('y1', `pwk:u:${yarimaId}:0`);
  assert.equal(lastText(bot), '🔒 You cannot upload photos yet. Ask an admin to add upload_design_photo to your department.');
  assert.equal(sessionStore.get('y1'), null, 'no upload door opened');
  bot = await tap('y1', `pwk:u:${abdulId}:0`);
  assert.equal(toast(bot), 'This card is not yours.');
  assert.equal(screens(bot).length, 0);
});

/* ── the reminder ── */

test('outside the window the tick sends nothing', async () => {
  await repo.update(abdulId, { lastSentAt: MON_0800.toISOString() });
  await repo.update(yarimaId, { lastSentAt: MON_0800.toISOString() });
  for (const at of [SUN_1000, MON_1900]) {
    const bot = createFakeBot();
    const r = await reminder.tick(bot, { now: at });
    assert.equal(r.sent, 0, at.toISOString());
    assert.equal(sentTo(bot, 'a1').length, 0);
  }
});

test('a photo approved for one design: the next tick\'s card has one design fewer', async () => {
  setAsset('9059', 'active');
  const bot = createFakeBot();
  await reminder.tick(bot, { now: MON_1500 });
  const card = sentTo(collect(bot), 'a1');
  assert.equal(card.length, 1);
  assert.equal(card[0].args.text, '📷 Photos to upload · 2 left\nFrom Krishna · every 6 hours');
  assert.deepEqual(buttons(card[0]), [`📷 44200|pwk:u:${abdulId}:0`, `📷 9060|pwk:u:${abdulId}:2`]);
});

test('a chip whose design got its photo meanwhile answers so and redraws the card', async () => {
  const bot = await tap('a1', `pwk:u:${abdulId}:1`);
  assert.equal(toast(bot), '✅ 9059 has its photo now.');
  assert.equal(lastText(bot), '📷 Photos to upload · 2 left\nFrom Krishna · every 6 hours');
});

test('the standing reminder card is redrawn without the menu footer; a later reminder still replaces it', async () => {
  const cardId = (await repo.getById(abdulId)).cardMessageId;
  assert.ok(cardId, 'the card is on record');
  // Finding 7: a tap on the REMINDER card that changes nothing redraws it
  // without ⬅ Back / 🏠 Menu, so the card can never become the menu.
  let bot = await tap('a1', `pwk:u:${abdulId}:1`, cardId);
  const redraw = last(bot);
  assert.equal(redraw.method, 'editMessageText');
  assert.equal(redraw.args.opts.message_id, cardId);
  assert.ok(!buttons(redraw).some((b) => NAV_FOOTER.test(b)), buttons(redraw).join(' ; '));
  // A forged admin tap on the card is drawn without the footer too.
  bot = await tap('a1', `pwk:now:${abdulId}`, cardId);
  assert.ok(!buttons(last(bot)).some((b) => NAV_FOOTER.test(b)), buttons(last(bot)).join(' ; '));
  // The same card opened from the tile is a flow screen: it keeps its way back.
  bot = await tap('a1', `pwk:u:${abdulId}:1`, 5);
  assert.ok(buttons(last(bot)).some((b) => NAV_FOOTER.test(b)), 'the tile view keeps the footer');

  bot = createFakeBot();
  const r = await reminder.sendCard(bot, await repo.getById(abdulId));
  assert.equal(r.sent, true);
  assert.ok(bot.calls.some((c) => c.method === 'deleteMessage' && c.args.messageId === cardId), 'the old card is taken down');
  assert.equal(sentTo(bot, 'a1').length, 1, 'a new card');
});

test('a chip whose design has no stock left says so (not "has its photo")', async () => {
  const rows = fake._store.get('Inventory');
  const saved = rows.filter((r) => r[3] === '9060').map((r) => r[7]);
  for (const r of rows) if (r[3] === '9060') r[7] = 'sold';
  inventoryRepository.invalidateCache();
  try {
    const bot = await tap('a1', `pwk:u:${abdulId}:2`);
    assert.equal(toast(bot), '9060 has no stock on the shelf now — no photo needed.');
    assert.equal(lastText(bot), '📷 Photos to upload · 1 left\nFrom Krishna · every 6 hours');
  } finally {
    let i = 0;
    for (const r of rows) if (r[3] === '9060') r[7] = saved[i++];
    inventoryRepository.invalidateCache();
  }
});

test('all done: the card becomes the done text and the assigner is told', async () => {
  setAsset('44200', 'active');
  setAsset('9060', 'active');
  const bot = createFakeBot();
  const r = await reminder.tick(bot, { now: MON_1500 });
  assert.equal(r.finished, 1);
  const done = bot.calls.find((c) => c.method === 'editMessageText' && String(c.args.opts.chat_id) === 'a1');
  assert.equal(done.args.text, '✅ All photos done — thank you.');
  assert.equal(sentTo(bot, '777')[0].args.text, '✅ Abdul finished the photo work · 3 designs.');
  assert.equal(await repo.getActiveFor('a1'), null);
  const tile = await tap('a1', 'act:photo_work');
  assert.equal(lastText(tile), '📷 No photo work is assigned to you.');
});

/* ── Remind now · Stop ── */

test('🔔 Remind now re-sends the employee\'s card (the old one taken down)', async () => {
  const before = await repo.getById(yarimaId);
  const bot = await tap('777', `pwk:now:${yarimaId}`);
  assert.equal(toast(bot), '🔔 Card sent to Yarima.');
  assert.ok(bot.calls.some((c) => c.method === 'deleteMessage'));
  assert.equal(sentTo(bot, 'y1').length, 1);
  assert.equal((await repo.getById(yarimaId)).sentCount, before.sentCount + 1);
  assert.match(lastText(bot), /👤 Yarima · 12 left · every 12 hours/);
});

test('🔔 Remind now: an unreachable person and an unplaced failure are worded as such', async () => {
  const real = reminder.sendCard;
  try {
    reminder.sendCard = async () => ({ sent: false, undeliverable: true });
    let bot = await tap('777', `pwk:now:${yarimaId}`);
    assert.equal(toast(bot), 'Could not reach Yarima — they must open the bot once (press Start).');
    reminder.sendCard = async () => { throw new Error('ETIMEDOUT'); };
    bot = await tap('777', `pwk:now:${yarimaId}`);
    assert.equal(toast(bot), 'Could not read the sheets just now — try again in a minute.');
    // Remind now answers by what happened.
    reminder.sendCard = async () => ({ sent: false, ended: true });
    bot = await tap('777', `pwk:now:${yarimaId}`);
    assert.equal(toast(bot), 'That photo work has already ended.');
    reminder.sendCard = async () => ({ sent: false, busy: true });
    bot = await tap('777', `pwk:now:${yarimaId}`);
    assert.equal(toast(bot), 'A card is being sent to Yarima right now.');
    // The assigner (Musa) sees the line on the toast: no separate message to him; another admin's tap leaves it.
    const seen = [];
    reminder.sendCard = async (b, row, opts) => { seen.push(opts && opts.tellAssigner); return { sent: false, undeliverable: true }; };
    await tap('888', `pwk:now:${yarimaId}`);
    await tap('777', `pwk:now:${yarimaId}`);
    assert.deepEqual(seen, [false, true]);
  } finally {
    reminder.sendCard = real;
  }
});

test('⏹ Stop asks first, then stops and redraws the employee\'s card', async () => {
  let bot = await tap('888', `pwk:stop:${yarimaId}`);
  assert.equal(lastText(bot), '⏹ Stop Yarima\'s photo work?');
  assert.deepEqual(buttons(last(bot)), [`✅ Yes, stop|pwk:stopx:${yarimaId}`, '✖ No|pwk:home']);
  assert.equal((await repo.getById(yarimaId)).status, 'active', 'nothing stopped yet');

  bot = await tap('888', `pwk:stopx:${yarimaId}`);
  assert.equal((await repo.getById(yarimaId)).status, 'stopped');
  const redraw = bot.calls.find((c) => c.method === 'editMessageText' && String(c.args.opts.chat_id) === 'y1');
  assert.equal(redraw.args.text, '⏹ Photo work stopped by Musa.');
  assert.match(lastText(bot), /^⏹ Yarima's photo work is stopped\./);

  bot = await tap('888', `pwk:stopx:${yarimaId}`);
  assert.equal(toast(bot), 'That photo work has already ended.');
});

test('Assign to a person Telegram cannot reach: the screen says so instead of the card line', async () => {
  const real = reminder.sendCard;
  try {
    const seen = [];
    reminder.sendCard = async (b, row, opts) => { seen.push(opts && opts.tellAssigner); return { sent: false, undeliverable: true }; };
    await tap('777', 'pwk:as');
    await tap('777', 'pwk:w:2');
    await tap('777', 'pwk:pick');
    await tap('777', 'pwk:t:0');
    await tap('777', 'pwk:go');
    const bot = await tap('777', 'pwk:c:0');
    assert.match(lastText(bot), /^✅ 1 design given to Yarima · once\n⚠️ Could not reach Yarima — they must open the bot once \(press Start\)\./);
    assert.deepEqual(seen, [false], 'shown on this screen: no separate message to the assigner');
  } finally {
    reminder.sendCard = real;
  }
});

test('an assignment that cannot be saved is worded as the sheets, not the stock sheet', async () => {
  const photoWork = require(path.join(SRC, 'services/photoWork'));
  const real = photoWork.assign;
  try {
    photoWork.assign = async () => { throw new Error('db down'); };
    await tap('777', 'pwk:as');
    await tap('777', 'pwk:w:2');
    await tap('777', 'pwk:pick');
    await tap('777', 'pwk:t:0');
    await tap('777', 'pwk:go');
    const bot = await tap('777', 'pwk:c:0');
    assert.equal(lastText(bot), '⚠️ Could not read the sheets just now — try again in a minute.\nNothing was given.');
    assert.ok(buttons(last(bot)).includes('🔁 Try again|pwk:c:0'));
    assert.equal(sessionStore.get('777').step, 'often', 'Try again still works');
  } finally {
    photoWork.assign = real;
    sessionStore.clear('777');
  }
});

test('every callback drawn stays under Telegram\'s 64 bytes', () => {
  assert.ok(ALL_CALLBACKS.length > 20);
  for (const cb of ALL_CALLBACKS) assert.ok(Buffer.byteLength(cb, 'utf8') <= 64, cb);
});
