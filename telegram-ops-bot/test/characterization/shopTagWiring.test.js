'use strict';

/**
 * TAG-1 (specs/TAG-1_SHOP_TAG.md, BUSINESS_RULES 30) — how 🏪 Tag a Shop is WIRED into the bot,
 * through the REAL controller: who is offered the tile and where, the one entry every shared
 * position comes through (what attendance keeps, and what ends the tile's wait), the two typed
 * hand-offs, the row in 🛂 Approvals, the merge hook, the usage name. The screens: shopTagScreens.
 *
 * Every tap is the callback the DRAWN button carries (`press`). A callback written by hand
 * (`forge`) is a stale or forged tap, on purpose.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545,4646,4747,4949,5151';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const KRISHNA = '777'; const MUSA = '888'; // the admins of Railway ADMIN_IDS
const ABDUL = '4242'; // Sales: one CRM tile of the department's, and 🆕 Add Prospect
const BALA = '4343'; // a marketer
const CHIDI = '4444'; // Dispatch: no CRM tile, and no store on his Users row
const DELE = '4545'; // an admin on the Users sheet only: an employee for this feature
const SADIQ = '4646'; // a salesman
const ENE = '4747'; // Accounts: two CRM tiles
const FARIDA = '4949'; // her department lists the tile itself
const GODWIN = '5151'; // on EMPLOYEE_IDS only: no row on the Users sheet
const STAFF = [KRISHNA, MUSA, ABDUL, BALA, CHIDI, DELE, SADIQ, ENE, FARIDA, GODWIN];
const HAUWA = '9001'; const ILIYA = '9002'; // a linked customer, a linked marketer
const GROUP = '-100500';

const USERS = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'];
const DEPTS = ['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'];
const CUSTOMERS = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const PENDING = ['telegram_id', 'username', 'first_name', 'last_name', 'arrived_at', 'status', 'last_notified_msg_id', 'handled_by', 'handled_at', 'link_type', 'link_id', 'link_name', 'linked_by', 'linked_at', 'pinned_warehouse'];
const ATTENDANCE = ['date', 'telegram_id', 'employee_name', 'status', 'location', 'logged_at', 'logged_via', 'marked_by', 'reason', 'geo', 'distance_m', 'photo_file_id', 'photo_sha256'];
const person = (id, name, role, dept, store = '') => [id, name, role, '', 'basic', 'active', '', dept, store, '', ''];
const dept = (name, tiles) => [`D-${name}`, name, tiles, 'active', '', '', ''];
const customer = (id, name) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', 'Kano office', ''];
const linked = (id, name, kind, linkId) => [id, '', name, '', '', 'linked', '', '', '', kind, linkId, name, '', '', ''];
const SEED = {
  Users: [USERS, person(KRISHNA, 'Krishna', 'admin', 'Admin'), person(MUSA, 'Musa', 'admin', 'Admin'),
    person(ABDUL, 'Abdul', 'employee', 'Sales', 'Kano office'), person(BALA, 'Bala', 'marketer', 'Marketing', 'Kano office'),
    person(CHIDI, 'Chidi', 'employee', 'Dispatch'), person(DELE, 'Dele', 'admin', 'Dispatch', 'Kano office'),
    person(SADIQ, 'Sadiq', 'salesman', 'Sales', 'Kano office'), person(ENE, 'Ene', 'employee', 'Accounts', 'Kano office'),
    person(FARIDA, 'Farida', 'employee', 'Field', 'Kano office')],
  Departments: [DEPTS, dept('Sales', 'supply_request,customer_details'), dept('Marketing', 'my_products'),
    dept('Dispatch', 'mark_order_delivered,my_orders'), dept('Accounts', 'customer_details,supply_statement'), dept('Field', 'tag_shop')],
  Customers: [CUSTOMERS, customer('c1', 'Bello Fabrics'), customer('c2', 'Danjuma Stores'), customer('c9', 'Belo Fabric')],
  PendingUsers: [PENDING, linked(HAUWA, 'Hauwa', 'customer', 'c1'), linked(ILIYA, 'Iliya', 'marketer', 'MK-1')],
  Attendance: [ATTENDANCE],
  Settings: [['Key', 'Value', 'UpdatedAt']],
};

const fake = createFakeSheets(SEED);
installFakeSheets(fake);
let asked = 0; // how many typed lines went on to the bot's own reading of words
installFakeIntent(() => { asked += 1; return { action: 'unknown', confidence: 0 }; });
const controller = loadController();
const src = (rel) => require(path.join(SRC, rel));
for (const k of ['error', 'warn', 'info', 'debug']) src('utils/logger')[k] = () => {};
const auth = src('middlewares/auth');
const sheetsClient = src('repositories/sheetsClient');
const sessionStore = src('utils/sessionStore');
const navGuard = src('utils/navGuard');
const repo = src('repositories/shopTagsRepository');
const approvalQueue = src('repositories/approvalQueueRepository');
const usersRepository = src('repositories/usersRepository');
const shopTags = src('services/shopTags');
const customerEntity = src('services/customerEntity');
const caches = ['settings', 'customers', 'users', 'departments'].map((n) => src(`repositories/${n}Repository`));

const TILE = '🏪 Tag a Shop';
const SCREEN_1 = ['🏪 Tag a shop\nStand at the shop, then tap 📡 Share my position.', '👇 This button sends where you are standing.'];
const NOT_AVAILABLE = '🏪 Tagging is not available right now. Try again in a few minutes.';
const SWITCHED_OFF = '🏪 Tag a Shop is switched off for now.';
const NOT_USED = '📍 That position was not used. Open 🏪 Tag a Shop or 📍 Mark Attendance first, then share.';
const ONLY_PRIVATE = '🏪 Tag a Shop works in your own chat with the bot.';
const WHOSE = '👤 Whose shop is this?\nTap the customer, or type part of the name.';
const SHOP_NAME = "👤 Whose shop is this?\nType the name on the shop's signboard.";
const USUAL = /^Type \*hi\* to see your personalized activity menu\./; // what an unknown line has always been answered
const VIEW_ONLY = '👋 Tap *🧵 My Collection* to see the designs and quantities available in your warehouse.';

let bot; let seq = 0; let requests; let decisions;

/** A bot that also writes the message id Telegram gave onto each recorded send. */
function newBot() {
  const b = createFakeBot();
  const send = b.sendMessage.bind(b);
  b.sendMessage = (...a) => { const p = send(...a); const c = b.calls[b.calls.length - 1]; return p.then((m) => { c.id = m.message_id; return m; }); };
  return b;
}

/** What a chat shows now, in the order it was last drawn: sent or edited, and not deleted. */
function chat(id) {
  const shown = new Map();
  for (const { method, args, id: sentId } of bot.calls) {
    const o = args.opts || {};
    if (String(args.chatId ?? o.chat_id) !== String(id)) continue;
    const markup = o.reply_markup || args.replyMarkup || {};
    const kb = markup.inline_keyboard || [];
    const mid = method === 'sendMessage' ? sentId : o.message_id;
    if (method === 'sendMessage' || method === 'editMessageText') { shown.delete(mid); shown.set(mid, { mid, text: args.text, markup, kb }); }
    else if (method === 'editMessageReplyMarkup' && shown.has(mid)) shown.get(mid).kb = kb;
    else if (method === 'deleteMessage') shown.delete(args.messageId);
  }
  return [...shown.values()];
}
const last = (id) => chat(id).at(-1);
const reads = (id) => chat(id).map((m) => m.text);
const rowsOf = (m) => m.kb.map((r) => r.map((b) => `${b.text} <${b.callback_data}>`).join(' | '));
const button = (id, label) => chat(id).reverse().flatMap((m) => m.kb.flat().filter((b) => b.text === label).map((b) => ({ data: b.callback_data, mid: m.mid })))[0];
const where = (id, uid) => ({ id: Number(id), type: id === uid ? 'private' : 'supergroup' });

const forge = (uid, data, mid = 5, id = uid) => controller.handleCallbackQuery(bot, { id: `q${seq += 1}`, data, from: { id: Number(uid) }, message: { message_id: mid, chat: where(id, uid) } });
async function press(uid, label, id = uid) {
  const b = button(id, label);
  assert.ok(b, `no button "${label}" on the screen: ${JSON.stringify(chat(id).map(rowsOf))}`);
  await forge(uid, b.data, b.mid, id);
}
const type = (uid, text, id = uid) => controller.handleMessage(bot, { message_id: 5000 + (seq += 1), text, from: { id: Number(uid), first_name: 'X' }, chat: where(id, uid) });
/** A plain position, shared now. */
const share = (uid, id = uid) => controller.handleLocationMessage(bot, {
  message_id: 6000 + (seq += 1), date: Math.floor(Date.now() / 1000), from: { id: Number(uid) }, chat: where(id, uid),
  location: { latitude: 12.345678, longitude: 8.765432, horizontal_accuracy: 18 },
});
const MORE = '📋 More Options'; // drawn with the number of entries behind it, which is not this file's business
/** The main menu, then the buttons named, one after the other. */
async function open(uid, ...labels) {
  await type(uid, '/menu');
  for (const l of labels) await press(uid, l === MORE ? last(uid).kb.flat().find((b) => b.text.startsWith(MORE)).text : l);
}
/** Everything the bot did while `fn` ran. */
async function during(fn) { const n = bot.calls.length; await fn(); return bot.calls.slice(n); }
const nothing = async (fn, why) => assert.deepEqual(await during(fn), [], why);

function settings(values) {
  fake._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ...Object.entries(values).map(([k, v]) => [k, v, ''])]);
  src('repositories/settingsRepository').invalidateCache();
}
const tags = () => repo._internals.rows().map((r) => `${r.id} ${r.status} ${r.tagged_by}`);
const marked = () => fake._store.get('Attendance').slice(1).map((r) => `${r[1]} ${r[3]} ${r[4]}`);
/** A tag made in the store itself, as far as `upTo` (the screens are another file's). */
async function makeTag(by, upTo = 'waiting', [customerId, customerName] = ['c1', 'Bello Fabrics']) {
  await repo.openWait(by);
  const { id } = await repo.takePosition({ by, lat: 12.345678, lng: 8.765432, accuracy: 18, messageId: 300 + (seq += 1), at: new Date(), replaceWindowMin: 30, openMaxHours: 12 });
  await repo.setCustomer(id, by, { customerId, customerName });
  if (upTo !== 'saved') await repo.send(id, by, ['Cashmere', 'Chinos']);
  if (upTo === 'approved') await repo.approve(id, MUSA, { rev: (await repo.get(id)).rev, categories: ['Cashmere'] });
  return id;
}

test.before(() => auth.refresh());
test.beforeEach(() => {
  bot = newBot(); asked = 0; requests = []; decisions = [];
  approvalQueue.getAllPending = async () => requests;
  approvalQueue.getResolved = async () => decisions;
  for (const [name, rows] of Object.entries(SEED)) fake._store.set(name, rows.map((r) => [...r]));
  for (const c of caches) c.invalidateCache();
  src('services/linkedAccessService').invalidate();
  repo._internals.useMemory(true);
  repo._internals.reset();
  shopTags._internals.resetEnabled();
  src('flows/shopTagFlow')._internals.screen1.clear(); src('flows/shopTagFlow')._internals.drawn.clear();
  for (const uid of [...STAFF, HAUWA, ILIYA]) { sessionStore.clear(uid); navGuard.rememberHub(uid, null); }
});

/* ───────────────────────── 1. the menu ───────────────────────── */

test('an admin has the tile inside 👥 CRM, once: not on the main menu and not behind More Options', async () => {
  for (const way of [[], [MORE]]) {
    await open(KRISHNA, ...way);
    assert.equal(button(KRISHNA, TILE), undefined);
  }
  await open(KRISHNA, '👥 CRM');
  assert.equal(last(KRISHNA).text, '👥 *CRM*\n\nPick an action:');
  assert.deepEqual(rowsOf(last(KRISHNA)).filter((r) => r.includes(TILE)), ['🏪 Tag a Shop <act:tag_shop> | 🔀 Merge Customers <act:merge_customers>']);
});

// A marketer's and a salesman's menu has no section screens: there it is a tile of its own.
const FIELD_MENU = ['🆕 Add Prospect <act:add_prospect> | 💳 Payments <act:payments>',
  '📨 My Requests <act:my_requests> | 🧵 My Collection <act:my_products>', '🏪 Tag a Shop <act:tag_shop>'];
const MAIN_MENU = ['🏪 Tag a Shop <act:tag_shop> | 💳 Payments <act:payments>', '📍 Mark Attendance <act:mark_attendance> | 📋 Tasks & Planning <act:__hub__:planning>'];
const SHORT_MENU = ['🏪 Tag a Shop <act:tag_shop> | 💳 Payments <act:payments>', '📋 Tasks & Planning <act:__hub__:planning>'];
const MENUS = [
  ['an employee whose department lists no CRM tile has it on the main menu', CHIDI, null, MAIN_MENU],
  ['a department that lists the tile itself shows it once', FARIDA, null, MAIN_MENU],
  ['an admin of the Users sheet only has it like an employee', DELE, null, SHORT_MENU],
  ['an employee with no row on the Users sheet has it', GODWIN, null, SHORT_MENU],
  ['an employee with one other CRM tile and 🆕 Add Prospect has it inside 👥 CRM', ABDUL, '👥 CRM',
    ['👤 Customer Details <act:customer_details> | 🆕 Add Prospect <act:add_prospect>', '🏪 Tag a Shop <act:tag_shop>', '⬅ Back <act:__back__>']],
  ['an employee with two other CRM tiles has it inside 👥 CRM', ENE, '👥 CRM',
    ['👤 Customer Details <act:customer_details> | 📄 Supply Statement <act:supply_statement>', '🏪 Tag a Shop <act:tag_shop>', '⬅ Back <act:__back__>']],
  ['a marketer has it as a tile of its own, and 🆕 Add Prospect is still there', BALA, null, FIELD_MENU],
  ['a salesman has it as a tile of its own, and 🆕 Add Prospect is still there', SADIQ, null, FIELD_MENU],
];
for (const [name, uid, section, rows] of MENUS) {
  test(name, async () => {
    await open(uid);
    if (section) {
      assert.equal(button(uid, TILE), undefined, 'not on the main menu');
      await press(uid, section);
    }
    assert.deepEqual(rowsOf(last(uid)), rows);
  });
}

test('in their own chat the tile opens screen 1 for everybody on the staff, and the wait is stored', async () => {
  const way = { [KRISHNA]: ['👥 CRM'], [MUSA]: ['👥 CRM'], [ABDUL]: ['👥 CRM'], [ENE]: ['👥 CRM'] };
  for (const uid of STAFF) {
    repo._internals.reset();
    await open(uid, ...(way[uid] || []), TILE);
    assert.deepEqual(reads(uid), SCREEN_1, uid);
    assert.deepEqual(rowsOf(chat(uid)[0]), ['🏠 Menu <tgs:menu>']);
    assert.deepEqual(last(uid).markup.keyboard, [[{ text: '📡 Share my position', request_location: true }]]);
    assert.deepEqual(tags(), [`1 open ${uid}`]);
    assert.equal(sessionStore.get(uid), null, 'no typed step waits');
  }
});

test('the button on a person\'s own row under the menu (a tile opened on five different days) opens it too', async (t) => {
  const row = src('services/menuFavourites')._internals;
  t.after(() => row.reset());
  row.install({ enabled: true, reader: async () => [{ user_id: ABDUL, feature: 'tag_shop', days: 5, taps: 5 }] });
  await open(ABDUL);
  assert.equal(button(ABDUL, TILE).data, 'act:__fav__:tag_shop');
  await press(ABDUL, TILE);
  assert.deepEqual([reads(ABDUL), tags()], [SCREEN_1, [`1 open ${ABDUL}`]]);
});

test('in a group the tile says it works in the person\'s own chat, and nothing is opened', async () => {
  await type(CHIDI, '/menu', GROUP);
  await press(CHIDI, TILE, GROUP);
  assert.equal(last(GROUP).text, ONLY_PRIVATE);
  assert.deepEqual(last(GROUP).kb, []);
  await forge(CHIDI, 'tgs:home', 5, GROUP);
  assert.equal(last(GROUP).text, ONLY_PRIVATE);
  assert.deepEqual([chat(CHIDI), tags()], [[], []]);
});

test('a linked customer and a linked marketer are never offered it', async () => {
  for (const [uid, name] of [[HAUWA, 'Hauwa'], [ILIYA, 'Iliya']]) {
    await open(uid);
    assert.equal(last(uid).text, `👋 Hello ${name}! Tap below to open your collection.`);
    assert.deepEqual(rowsOf(last(uid)), ['🧵 My Collection <act:my_products>']);
    for (const old of ['act:__back__', 'act:__more__', 'act:__hub__:crm']) await forge(uid, old, last(uid).mid);
    assert.equal(button(uid, TILE), undefined);
  }
});

test('a linked person\'s forged tap, position or typed name opens nothing and writes nothing', async () => {
  for (const uid of [HAUWA, ILIYA]) {
    for (const data of ['act:tag_shop', 'act:__fav__:tag_shop', 'tgs:home', 'tgs:ms', 'tgs:wl', 'tgs:ao:1']) {
      const calls = await during(() => forge(uid, data));
      assert.deepEqual(calls.map((c) => [c.method, c.args.opts]), [['answerCallbackQuery', { text: 'Your access is view-only.', show_alert: true }]], `${uid} ${data}`);
    }
    await nothing(() => share(uid));
    await type(uid, 'Nasiru Fabrics');
    assert.deepEqual(rowsOf(last(uid)), ['🧵 My Collection <act:my_products>']); // their own screen, as ever
    assert.equal(sessionStore.get(uid), null);
  }
  assert.deepEqual([tags(), repo._internals.events()], [[], []]);
});

const CLOSED = [
  ['the store is not available', NOT_AVAILABLE, () => repo._internals.useMemory(false)],
  ['SHOP_TAG_ENABLED = 0', SWITCHED_OFF, () => settings({ SHOP_TAG_ENABLED: '0' })],
  ['Settings cannot be read since the start (never "on" by guess)', NOT_AVAILABLE, (t) => t.mock.method(sheetsClient, 'readRange', async (sheet, range) => {
    if (sheet === 'Settings') throw new Error('the sheet does not answer');
    return fake.readRange(sheet, range);
  })],
];
for (const [name, sentence, close] of CLOSED) {
  test(`${name}: the tile says so, takes no position and writes nothing`, async (t) => {
    close(t);
    await open(ABDUL, '👥 CRM', TILE);
    assert.deepEqual(chat(ABDUL).map((m) => [m.text, rowsOf(m)]), [
      ['👥 *CRM*\n\nPick an action:', []], // the tapped menu, its buttons off
      [sentence, ['🏠 Menu <act:__back__>']],
    ]);
    assert.equal(last(ABDUL).markup.keyboard, undefined, 'no Share button');
    await nothing(() => share(ABDUL));
    repo._internals.useMemory(true);
    assert.deepEqual([tags(), repo._internals.events(), sessionStore.get(ABDUL)], [[], [], null]);
  });
}

test('switched off while the tile waits: the position is not taken, and the person is told', async () => {
  await open(ABDUL, '👥 CRM', TILE);
  settings({ SHOP_TAG_ENABLED: '0' });
  await share(ABDUL);
  assert.equal(last(ABDUL).text, SWITCHED_OFF);
  assert.deepEqual(tags(), [`1 open ${ABDUL}`]);
});

/* ───────────────────────── 2. a shared position ───────────────────────── */

const KANO = { ATTENDANCE_VERIFY_MODE: 'location', ATTENDANCE_LOCATIONS: 'Kano Office' };
const ATTENDED = ['📡 Position received ✅', '📍 *Attendance Recorded*'];
/** Does a Share button stand under the person's keyboard? The last message that said anything about it decides. */
const shareButton = (id) => { const k = bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === id).map((c) => c.args.opts?.reply_markup || {}).filter((r) => r.keyboard || r.remove_keyboard).at(-1); return !!k?.keyboard; };
/** The first lines Abdul read while the bot did `calls`. */
const told = (calls) => calls.filter((c) => c.args.text && String(c.args.chatId ?? c.args.opts.chat_id) === ABDUL).map((c) => c.args.text.split('\n')[0]);

test('📍 Mark Attendance waiting for a position gets it, and no shop tag is made', async () => {
  settings(KANO);
  await open(ABDUL, '📍 Mark Attendance', '📍 Kano Office');
  assert.deepEqual(told(await during(() => share(ABDUL))), ATTENDED);
  assert.deepEqual([marked(), tags()], [[`${ABDUL} present Kano Office`], []]);
});

const BEFOREHAND = [
  ['the person had opened 🏪 Tag a Shop before', () => open(ABDUL, '👥 CRM', TILE)],
  ['the tile was opened before a restart, so only the database knows', () => repo.openWait(ABDUL)],
];
for (const [name, tile] of BEFOREHAND) {
  test(`attendance gets it also when ${name}; the tile and its Share button go, and nothing of it waits any more`, async () => {
    settings(KANO);
    await tile();
    await open(ABDUL, '📍 Mark Attendance');
    assert.deepEqual([reads(ABDUL).filter((t) => SCREEN_1.includes(t)), shareButton(ABDUL)], [[], false]);
    await press(ABDUL, '📍 Kano Office');
    assert.deepEqual(told(await during(() => share(ABDUL))), ATTENDED);
    await nothing(() => share(ABDUL), 'the same button once more, on a slow network: attendance has said what it had to say');
    assert.deepEqual([marked(), tags()], [[`${ABDUL} present Kano Office`], [`1 open ${ABDUL}`]]);
  });
}

test('a tag saved, then Mark Attendance, and its Share button tapped twice within two minutes: the second share is attendance\'s, and nothing is said of the tag', async () => {
  settings(KANO);
  await open(ABDUL, '👥 CRM', TILE); await share(ABDUL); await press(ABDUL, 'Bello Fabrics');
  await open(ABDUL, '📍 Mark Attendance', '📍 Kano Office');
  await share(ABDUL);
  assert.deepEqual(marked(), [`${ABDUL} present Kano Office`]);
  await nothing(() => share(ABDUL), 'attendance has said what it had to say');
  // attendance first, then the tile: there the second share is the shop's
  await open(ABDUL, '👥 CRM', TILE); await share(ABDUL); await share(ABDUL);
  assert.equal(last(ABDUL).text, '📍 Your position is saved already (T-0002).');
});

test('anything else opened from a menu takes the tile and its Share button down and ends the wait; the tile opens again as ever', async () => {
  await open(CHIDI, TILE);
  assert.equal(shareButton(CHIDI), true);
  await open(CHIDI, '📋 Tasks & Planning');
  assert.deepEqual([reads(CHIDI).filter((t) => SCREEN_1.includes(t)), shareButton(CHIDI)], [[], false]);
  await share(CHIDI);
  assert.deepEqual([last(CHIDI).text, tags()], [NOT_USED, [`1 open ${CHIDI}`]]);
  await open(CHIDI, TILE);
  await share(CHIDI);
  assert.deepEqual([last(CHIDI).text, tags()], [SHOP_NAME, [`1 saved ${CHIDI}`]]);
});

test('a menu tapped in a group takes the tile down in the person\'s own chat, and deletes and sends nothing in the group', async () => {
  await open(CHIDI, TILE);
  await type(CHIDI, '/menu', GROUP);
  const calls = await during(() => press(CHIDI, '📋 Tasks & Planning', GROUP));
  assert.deepEqual(calls.filter((c) => String(c.args.chatId) === GROUP).map((c) => [c.method, c.args.text ?? c.args.messageId]), [], 'only the tapped menu is redrawn');
  assert.deepEqual([chat(CHIDI), shareButton(CHIDI)], [[], false]);
});

for (const [what, between] of [
  ['the tile opened after it', () => open(ABDUL, '👥 CRM', TILE)],
  ['a shop\'s name asked for after it', async () => { await open(ABDUL, '👥 CRM', TILE); await share(ABDUL); await press(ABDUL, '⏳ Add customer later'); }],
  ['another screen of the bot open after it', async () => {
    const { message_id: id } = await bot.sendMessage(ABDUL, 'Select design', {});
    sessionStore.set(ABDUL, { type: 'supply_req_flow', step: 'design', cart: [], flowMessageId: id });
  }],
]) {
  test(`an older card of Mark Attendance, ${what}: its place still takes the position for attendance, and no tag does`, async () => {
    settings(KANO);
    await open(ABDUL, '📍 Mark Attendance');
    const card = last(ABDUL);
    sessionStore.clear(ABDUL); // a restart: nobody remembers that card
    await between();
    const before = tags().length;
    const place = card.markup.inline_keyboard.flat().find((b) => b.text === '📍 Kano Office');
    await controller.handleCallbackQuery(bot, { id: 'old', data: place.callback_data, from: { id: Number(ABDUL) }, message: { chat: { id: Number(ABDUL), type: 'private' }, message_id: card.id } });
    assert.deepEqual([sessionStore.get(ABDUL).type, sessionStore.get(ABDUL).step], ['attendance_flow', 'await_gps']);
    assert.ok(!reads(ABDUL).some((t) => SCREEN_1.includes(t) || t === 'Select design'), 'that other screen is gone, as after a tap on the tile');
    await share(ABDUL);
    assert.deepEqual([marked(), tags().length], [[`${ABDUL} present Kano Office`], before]);
  });

  test(`the same with no verification asked for, ${what}: the tap on the place marks at once`, async () => {
    settings({ ATTENDANCE_VERIFY_MODE: 'none', ATTENDANCE_LOCATIONS: 'Kano Office,Lagos Office' });
    await open(ABDUL, '📍 Mark Attendance');
    const card = last(ABDUL);
    sessionStore.clear(ABDUL);
    await between();
    const place = card.markup.inline_keyboard.flat().find((b) => b.text === '📍 Kano Office');
    const calls = await during(() => controller.handleCallbackQuery(bot, { id: 'old', data: place.callback_data, from: { id: Number(ABDUL) }, message: { chat: { id: Number(ABDUL), type: 'private' }, message_id: card.id } }));
    assert.deepEqual(marked(), [`${ABDUL} present Kano Office`]);
    assert.ok(!calls.some((c) => /NOT saving|Could not mark/.test(String(c.args.text))), 'no false alarm to the admins');
  });
}

/** Hold one step of a tap until `go()`. */
function held(object, name, when = () => true) {
  const real = object[name];
  let go; const gate = new Promise((r) => { go = r; });
  object[name] = async (...a) => { if (!when(...a)) return real.apply(object, a); object[name] = real; const out = await real.apply(object, a); await gate; return out; };
  return go;
}
for (const [what, hold] of [
  ['while the tile still asks the database', () => held(repo, 'openWait')],
  ['while an earlier Share line of the tile is taken down', () => held(src('services/sessionJanitor'), 'leaveFlow')],
  ['while the tile\'s card is being drawn', () => held(bot, 'sendMessage', (chatId, text) => text === SCREEN_1[1])],
]) {
  for (const where of ['on the same menu', 'on a menu typed meanwhile']) {
    test(`📍 Mark Attendance is tapped ${what}, ${where}: the later tap wins, its card stands, and the position marks attendance`, async () => {
      settings(KANO);
      await type(ABDUL, '/menu');
      const menu = last(ABDUL);
      const go = hold();
      const tile = forge(ABDUL, 'act:tag_shop', menu.mid);
      for (let i = 0; i < 40; i += 1) await new Promise((r) => { setImmediate(r); });
      if (where === 'on the same menu') await forge(ABDUL, 'act:mark_attendance', menu.mid); else await open(ABDUL, '📍 Mark Attendance');
      go(); await tile;
      assert.ok(!reads(ABDUL).some((t) => SCREEN_1.includes(t)), reads(ABDUL).join(' | '));
      await press(ABDUL, '📍 Kano Office');
      assert.equal(shareButton(ABDUL), true);
      await share(ABDUL);
      assert.deepEqual([marked(), tags().filter((t) => !t.includes(' open '))], [[`${ABDUL} present Kano Office`], []]);
    });
  }
}

test('an older place of Mark Attendance is tapped while the tile\'s card is being drawn: the Share button of attendance stays', async () => {
  settings(KANO);
  await open(ABDUL, '📍 Mark Attendance');
  const card = last(ABDUL); const place = button(ABDUL, '📍 Kano Office');
  sessionStore.clear(ABDUL); // a restart
  const go = held(bot, 'sendMessage', (chatId, text) => text === SCREEN_1[1]);
  const tile = forge(ABDUL, 'act:tag_shop', 900);
  for (let i = 0; i < 40; i += 1) await new Promise((r) => { setImmediate(r); });
  await forge(ABDUL, place.data, card.mid);
  go(); await tile;
  assert.deepEqual([shareButton(ABDUL), reads(ABDUL).some((t) => SCREEN_1.includes(t))], [true, false]);
  await share(ABDUL);
  assert.deepEqual([marked(), tags().filter((t) => !t.includes(' open '))], [[`${ABDUL} present Kano Office`], []]);
});

test('an older card of Mark Attendance with nothing open after it marks too, with no verification asked for', async () => {
  settings({ ATTENDANCE_VERIFY_MODE: 'none', ATTENDANCE_LOCATIONS: 'Kano Office,Lagos Office' });
  await open(ABDUL, '📍 Mark Attendance');
  const card = last(ABDUL);
  sessionStore.clear(ABDUL); // half an hour later, or after a restart
  const place = card.markup.inline_keyboard.flat().find((b) => b.text === '📍 Kano Office');
  await controller.handleCallbackQuery(bot, { id: 'old', data: place.callback_data, from: { id: Number(ABDUL) }, message: { chat: { id: Number(ABDUL), type: 'private' }, message_id: card.id } });
  assert.deepEqual(marked(), [`${ABDUL} present Kano Office`]);
});

test('an admin setting an attendance site gets the position there, also with a tile opened before; the next one is nobody\'s', async () => {
  settings(KANO);
  await repo.openWait(KRISHNA); // opened before a restart
  await open(KRISHNA, '🗓 Human Resources', '🗓 Attendance', '🗺 GPS Anchors', '▫️ Kano Office — not set');
  await share(KRISHNA);
  assert.ok(reads(KRISHNA).includes('✅ GPS anchor saved for *Kano Office* (radius 200 m).'));
  assert.equal(fake._store.get('Settings').filter((r) => r[0] === 'ATTENDANCE_LOCATION_COORDS').length, 1);
  await nothing(() => share(KRISHNA), 'the panel is still open');
  await open(KRISHNA, '👥 CRM');
  await nothing(() => share(KRISHNA), 'minutes after it');
  assert.deepEqual(tags(), [`1 open ${KRISHNA}`]);
});

test('opening 🏪 Tag a Shop while attendance waits for a position ends that step, and the next position makes a tag', async () => {
  settings(KANO);
  const card = () => reads(CHIDI).some((t) => t.startsWith('📍 *Mark Attendance'));
  await open(CHIDI, '📍 Mark Attendance', '📍 Kano Office');
  assert.deepEqual([card(), sessionStore.get(CHIDI).step], [true, 'await_gps']);
  await open(CHIDI, TILE); // from his main menu: no section tap in between that would have ended it
  assert.deepEqual([card(), sessionStore.get(CHIDI)], [false, null]);
  const calls = await during(() => share(CHIDI));
  assert.match(calls.find((c) => c.method === 'sendMessage').args.text, /^📍 Position saved · \d\d:\d\d\. Not sent yet\.$/);
  assert.equal(last(CHIDI).text, SHOP_NAME);
  assert.deepEqual([marked(), tags()], [[], [`1 saved ${CHIDI}`]]);
});

test('a tile that cannot open ends nothing: attendance goes on waiting and gets the position', async () => {
  settings({ ...KANO, SHOP_TAG_ENABLED: '0' });
  await open(CHIDI, '📍 Mark Attendance', '📍 Kano Office');
  await open(CHIDI, TILE);
  assert.equal(last(CHIDI).text, SWITCHED_OFF);
  await share(CHIDI);
  assert.deepEqual([marked(), tags()], [[`${CHIDI} present Kano Office`], []]);
});

test('a position shared while another screen is open (a typed line opened it) makes a tag and leaves that screen as it was', async () => {
  await open(ABDUL, '👥 CRM', TILE);
  await type(ABDUL, 'Nasiru Fabrics, 0800 000 1234, Kano'); // ➕ Add Contact's card, filled in
  const other = structuredClone(sessionStore.get(ABDUL)); // a copy: the store may hand out its own object
  assert.equal(other.type, 'add_customer_flow');
  await share(ABDUL);
  assert.equal(last(ABDUL).text, '👤 Whose shop is this?\nTap the customer.'); // typed words are the other screen's
  assert.deepEqual([tags(), sessionStore.get(ABDUL)], [[`1 saved ${ABDUL}`], other]);
  await press(ABDUL, 'Bello Fabrics');
  assert.equal(last(ABDUL).text.split('\n')[1], '👤 Bello Fabrics');
  assert.deepEqual(sessionStore.get(ABDUL), other);
});

test('with nothing open a position is answered with nothing at all', async () => {
  for (const uid of STAFF) await nothing(() => share(uid), uid);
  await nothing(() => share('5555'), 'somebody the bot does not know');
  assert.deepEqual(tags(), []);
});

test('a position in a group is answered with nothing, also while the tile waits in the person\'s own chat', async () => {
  await nothing(() => share(ABDUL, GROUP));
  await open(ABDUL, '👥 CRM', TILE);
  await nothing(() => share(ABDUL, GROUP));
  assert.deepEqual(tags(), [`1 open ${ABDUL}`]);
});

test('right after a restart the staff list is not read yet: the entry waits for it and the position is taken', async (t) => {
  const GARBA = '4848'; // on the Users sheet only, so nobody knows him before it is read
  fake._store.get('Users').push(person(GARBA, 'Garba', 'employee', 'Sales', 'Kano office'));
  const unread = t.mock.method(usersRepository, 'getAll', async () => { throw new Error('not read yet'); });
  await auth.invalidate();
  unread.mock.restore();
  assert.deepEqual([auth._internals.lastRefresh(), auth._internals.snapshot().includes(GARBA)], [0, false]);
  await repo.openWait(GARBA); // he had opened the tile before the restart
  await share(GARBA);
  assert.equal(last(GARBA).text, WHOSE);
  assert.deepEqual(tags(), [`1 saved ${GARBA}`]);
});

test('📍 Mark Attendance open at its list of places or at its photo: a position there is nobody\'s, and attendance goes on', async () => {
  settings({ ...KANO, ATTENDANCE_VERIFY_MODE: 'location+photo' });
  const step = () => { const s = sessionStore.get(ABDUL); return `${s.type} ${s.step}`; };
  await open(ABDUL, '👥 CRM', TILE);
  await open(ABDUL, '📍 Mark Attendance');
  await nothing(() => share(ABDUL), 'a position sent from the paperclip, before a place was tapped');
  await press(ABDUL, '📍 Kano Office');
  assert.equal(step(), 'attendance_flow await_gps');
  await share(ABDUL);
  await nothing(() => share(ABDUL), 'the same button, tapped twice on a slow network');
  assert.deepEqual([step(), tags()], ['attendance_flow await_photo', [`1 open ${ABDUL}`]]);
});

/* ───────────────────────── 3. a typed line ───────────────────────── */

test('an employee\'s typed line reaches the tag only while one of its typed steps is open', async () => {
  await open(ABDUL, '👥 CRM', TILE);
  await type(ABDUL, 'bello'); // screen 1 waits for a position, not for words
  assert.match(last(ABDUL).text, USUAL);
  assert.deepEqual([asked, tags()], [1, [`1 open ${ABDUL}`]]);

  await share(ABDUL);
  await type(ABDUL, 'bello'); // "Whose shop is this?": a search
  assert.equal(last(ABDUL).text, '👤 Whose shop is this?\n🔎 "bello": 1 found. Tap the customer, or type again.');
  assert.equal(asked, 1, 'nobody else read it');

  await press(ABDUL, 'Bello Fabrics'); // the check card: no typed step
  await type(ABDUL, 'bello');
  assert.match(last(ABDUL).text, USUAL);
  assert.equal(asked, 2);
});

test('a line typed in a group is not the open step\'s', async () => {
  await open(ABDUL, '👥 CRM', TILE);
  await share(ABDUL);
  await type(ABDUL, 'bello', GROUP);
  assert.match(last(GROUP).text, USUAL);
  assert.equal(last(ABDUL).text, WHOSE);
  assert.equal(sessionStore.get(ABDUL).step, 'who');
});

for (const [uid, role, name, team] of [[BALA, 'a marketer', 'Bala', 'Marketing'], [SADIQ, 'a salesman', 'Sadiq', 'Sales']]) {
  /** Today's answer to any other typed line of a field role: the sentence, then the menu. */
  const ignored = (calls) => assert.deepEqual(calls.map((c) => [c.method, c.args.text]),
    [['sendMessage', VIEW_ONLY], ['sendMessage', `👋 Hi *${name}* (${team})! What would you like to do?`]]);

  test(`${role}'s typed shop name reaches the open step`, async () => {
    await open(uid, TILE);
    await share(uid);
    assert.equal(last(uid).text, SHOP_NAME);
    await type(uid, 'Nasiru Fabrics');
    assert.deepEqual(last(uid).text.split('\n').slice(0, 2), ['🏪 Check and send · T-0001', '👤 Customer to add later: "Nasiru Fabrics"']);
    assert.equal((await repo.get(1)).shopName, 'Nasiru Fabrics');
    assert.equal(asked, 0);
  });

  test(`${role}'s typed line with no open tag step gets the answer it got before`, async () => {
    ignored(await during(() => type(uid, 'Nasiru Fabrics'))); // nothing open
    await open(uid, TILE);
    ignored(await during(() => type(uid, 'Nasiru Fabrics'))); // screen 1
    await share(uid);
    ignored(await during(() => type(uid, '/help'))); // a command, at the name step
    assert.equal(sessionStore.get(uid).step, 'shop_later', 'the step goes on waiting');
    await type(uid, 'Stock House 2'); // reads like a line of the bot's script, which these roles do not have: it is the signboard
    ignored(await during(() => type(uid, 'Okoro Clothing'))); // the check card
    assert.equal((await repo.get(1)).shopName, 'Stock House 2');
    assert.equal(asked, 0);
  });
}

/* ───────────────────────── 4. 🛂 Approvals ───────────────────────── */

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const TWO_REQUESTS = () => [
  { requestId: 'C-1', user: ABDUL, status: 'pending', createdAt: daysAgo(0), actionJSON: { action: 'add_contact', name: 'Halima Textiles' } },
  { requestId: 'S-1', user: ABDUL, status: 'pending', createdAt: daysAgo(1), actionJSON: { action: 'sale_bundle', customer: 'Danjuma Stores', items: [] } },
];
const ONE_DECISION = () => [{ requestId: 'D-1', user: ABDUL, status: 'approved', createdAt: daysAgo(3), resolvedAt: daysAgo(1), approver: 'Musa', actionJSON: { action: 'add_contact', name: 'Garba & Sons' } }];
const DECIDED = '✅❌ Decided — 1 (1 ✅ · 0 ❌) <abx:cat:decided>';
const PENDING_TWO = '🛂 *Approvals — 2 pending*\n_Newest first inside each group._';
const GROUPS = ['💰 Sales — 1 🟢1d <abx:cat:sales>', '👤 Customers & contacts — 1 🟢today <abx:cat:crm>'];
const WAYS_OUT = ['❌ Close <abx:close>', '🏠 Back to menu <act:__back__>'];
const TAGS_WAIT = '🛂 *Approvals*\n\n✅ _No request is waiting._\n🏪 _Shop tags wait for approval below._';
const approvals = () => open(KRISHNA, MORE, '🛂 Approvals');
const home = () => [last(KRISHNA).text, ...rowsOf(last(KRISHNA))];

// The screens of before this feature, to the byte: each was compared with main's own file when this was written.
const CLEAR = '🛂 *Approvals*\n\n✅ _Queue is clear — nothing waiting._';
const BEFORE = [
  ['nothing at all', () => {}, CLEAR, [['🏠 Menu', 'act:__back__']]],
  ['one decision', () => { decisions = ONE_DECISION(); }, `${CLEAR}\n\n_1 recent decision below._`,
    [['✅❌ Decided — 1 (1 ✅ · 0 ❌)', 'abx:cat:decided'], ['🏠 Menu', 'act:__back__']]],
  ['two requests', () => { requests = TWO_REQUESTS(); }, PENDING_TWO, [['💰 Sales — 1 🟢1d', 'abx:cat:sales'],
    ['👤 Customers & contacts — 1 🟢today', 'abx:cat:crm'], ['❌ Close', 'abx:close'], ['🏠 Back to menu', 'act:__back__']]],
];
for (const [name, queue, text, buttons] of BEFORE) {
  for (const [store, on] of [['no tag waits', true], ['no store', false]]) {
    test(`🛂 Approvals with ${name} and ${store}: the screen is what it was before the feature`, async () => {
      queue();
      repo._internals.useMemory(on);
      await approvals();
      const inline_keyboard = buttons.map(([label, data]) => [{ text: label, callback_data: data }]);
      assert.deepEqual(bot.calls.at(-1), { method: 'editMessageText',
        args: { text, opts: { chat_id: 777, message_id: last(KRISHNA).mid, reply_markup: { inline_keyboard }, parse_mode: 'Markdown' } } });
    });
  }
}

test('a saved tag and an approved place are not "waiting": no row', async () => {
  await makeTag(ABDUL, 'saved');
  await makeTag(ABDUL, 'approved');
  await approvals();
  assert.deepEqual(home(), [CLEAR, '🏠 Menu <act:__back__>']);
});

test('switched off: no row, also when a tag waits (its button could only refuse)', async () => {
  await makeTag(ABDUL);
  settings({ SHOP_TAG_ENABLED: '0' });
  await approvals();
  assert.deepEqual(home(), [CLEAR, '🏠 Menu <act:__back__>']);
});

test('no request waits and a tag waits: the screen says so and shows 🏪 Shop tags (1)', async () => {
  await makeTag(ABDUL);
  await approvals();
  assert.deepEqual(home(), [TAGS_WAIT, '🏪 Shop tags (1) <tgs:wl>', '🏠 Menu <act:__back__>']);
  decisions = ONE_DECISION();
  await approvals();
  assert.deepEqual(home(), [`${TAGS_WAIT}\n\n_1 recent decision below._`, '🏪 Shop tags (1) <tgs:wl>', DECIDED, '🏠 Menu <act:__back__>']);
});

test('requests and tags wait: the row is there with its count, before Decided', async () => {
  requests = TWO_REQUESTS(); decisions = ONE_DECISION();
  await makeTag(ABDUL);
  await makeTag(BALA);
  await approvals();
  assert.deepEqual(home(), [PENDING_TWO, ...GROUPS, '🏪 Shop tags (2) <tgs:wl>', DECIDED, ...WAYS_OUT]);
});

test('a count that cannot be asked draws the row without a number, with and without requests', async (t) => {
  t.mock.method(repo, 'waitingCount', async () => { throw new Error('the database does not answer'); });
  await approvals();
  assert.deepEqual(home(), ['🛂 *Approvals*\n\n✅ _No request is waiting._\n🏪 _Shop tags could not be counted just now._', '🏪 Shop tags <tgs:wl>', '🏠 Menu <act:__back__>']);
  requests = TWO_REQUESTS();
  await approvals();
  assert.deepEqual(home(), [PENDING_TWO, ...GROUPS, '🏪 Shop tags <tgs:wl>', ...WAYS_OUT]);
});

test('a count that never answers holds the screen two seconds at most', { timeout: 10000 }, async (t) => {
  t.mock.method(repo, 'waitingCount', () => new Promise(() => {}));
  requests = TWO_REQUESTS();
  const alive = setInterval(() => {}, 500); // the bot's own process is kept alive by its server
  const from = Date.now();
  try { await approvals(); } finally { clearInterval(alive); }
  assert.ok(Date.now() - from < 4000, `${Date.now() - from} ms`);
  assert.deepEqual(home(), [PENDING_TWO, ...GROUPS, '🏪 Shop tags <tgs:wl>', ...WAYS_OUT]);
});

test('the row opens the waiting list on the same message, and ⬅ Approvals brings the home screen back', async () => {
  await makeTag(ABDUL);
  await approvals();
  const [before, { mid }] = [home(), last(KRISHNA)];
  assert.equal(sessionStore.get(KRISHNA).type, 'approvals_inbox_flow');
  await press(KRISHNA, '🏪 Shop tags (1)');
  assert.deepEqual(home(), ['⏳ Shop tags waiting · 1\nOldest first. Tap one to open it.', 'T-0001 · Abdul · Bello Fabrics · 0 min <tgs:ao:1>', '⬅ Approvals <abx:back> | 🏠 Menu <act:__back__>']);
  assert.equal(last(KRISHNA).mid, mid);
  assert.equal(sessionStore.get(KRISHNA), null, 'the inbox\'s own session is gone');
  await press(KRISHNA, '⬅ Approvals');
  assert.deepEqual([home(), last(KRISHNA).mid], [before, mid]);
  requests = TWO_REQUESTS(); // ... and its other buttons work from there
  await approvals();
  await press(KRISHNA, '🏪 Shop tags (1)');
  await press(KRISHNA, '⬅ Approvals');
  await press(KRISHNA, '💰 Sales — 1 🟢1d');
  assert.match(last(KRISHNA).text, /^💰 Sales — \*1\* pending/);
});

test('a person who is not on ADMIN_IDS gets no waiting list and opens no tag from a forged tap', async () => {
  await makeTag(ABDUL);
  for (const uid of [ABDUL, CHIDI, DELE, BALA]) {
    for (const data of ['tgs:wl', 'tgs:wb:1', 'tgs:ao:1']) {
      const calls = await during(() => forge(uid, data));
      assert.deepEqual(calls.map((c) => [c.method, c.args.opts]), [['answerCallbackQuery', { text: 'Only an admin can do this.', show_alert: true }]], `${uid} ${data}`);
    }
  }
  assert.deepEqual(tags(), [`1 waiting ${ABDUL}`]);
});

/* ───────────────────────── 5. 🔀 Merge Customers ───────────────────────── */

const whose = async (id) => { const t = await repo.get(id); return [t.status, t.customerId, t.customerName]; };
const mergedRow = () => fake._store.get('Customers').find((r) => r[0] === 'c9')[9];

test('after a merge a waiting tag and an approved place carry the customer that stays; another customer\'s are left alone', async () => {
  const OLD = ['c9', 'Belo Fabric'];
  const ids = [await makeTag(ABDUL, 'waiting', OLD), await makeTag(ABDUL, 'approved', OLD), await makeTag(BALA, 'saved', OLD), await makeTag(ENE, 'waiting', ['c2', 'Danjuma Stores'])];
  assert.equal((await customerEntity.mergeInto('c1', 'c9')).ok, true);
  assert.deepEqual(await Promise.all(ids.map(whose)), [
    ['waiting', 'c1', 'Bello Fabrics'], ['approved', 'c1', 'Bello Fabrics'], ['saved', 'c1', 'Bello Fabrics'], ['waiting', 'c2', 'Danjuma Stores'],
  ]);
  const counts = await repo.placeCounts();
  assert.deepEqual([counts.c1, counts.c9], [1, undefined], 'the place is counted under the customer that stays');
});

test('a store that refuses the write, or is not there at all, does not fail the merge', async () => {
  const id = await makeTag(ABDUL, 'waiting', ['c9', 'Belo Fabric']);
  repo._internals.failNext('not_saved', { op: 'reassignCustomer' });
  assert.equal((await customerEntity.mergeInto('c1', 'c9')).ok, true);
  assert.equal(mergedRow(), 'Merged');
  assert.deepEqual(await whose(id), ['waiting', 'c9', 'Belo Fabric'], 'the tag keeps what it had');
  await shopTags.settleMerges(); // the tick repeats it
  assert.deepEqual(await whose(id), ['waiting', 'c1', 'Bello Fabrics']);

  fake._store.set('Customers', SEED.Customers.map((r) => [...r]));
  src('repositories/customersRepository').invalidateCache();
  repo._internals.useMemory(false);
  assert.equal((await customerEntity.mergeInto('c1', 'c9')).ok, true);
  assert.equal(mergedRow(), 'Merged');
});

/* ───────────────────────── 6. the register and the usage name ───────────────────────── */

test('the tile stands in 👥 CRM of the menu register, for everyone, and its buttons are recorded under its own name', () => {
  const tile = src('services/activityRegistry').getByCallback('act:tag_shop');
  assert.deepEqual([tile.code, tile.label, tile.icon, tile.hub, !!tile.adminOnly], ['tag_shop', 'Tag a Shop', '🏪', 'crm', false]);
  const { PREFIX_FEATURES, classifyCallback } = src('services/usageTracker')._internals;
  assert.equal(PREFIX_FEATURES['tgs:'], 'tag_shop');
  assert.deepEqual(classifyCallback('tgs:home'), { surface: 'flow', feature: 'tag_shop', event: 'callback' });
  assert.deepEqual(classifyCallback('act:tag_shop'), { surface: 'tap', feature: 'tag_shop', event: 'tile_tapped' });
});

test('the controller offers it in both menu builders and nowhere else, and the server starts its tick', () => {
  const ctl = fs.readFileSync(path.join(SRC, 'controllers/telegramController.js'), 'utf8');
  assert.equal(ctl.split("filterByCodes(['tag_shop'])").length - 1, 2);
  assert.match(fs.readFileSync(path.join(SRC, '../server.js'), 'utf8'), /require\('\.\/src\/services\/shopTagTick'\)\.start\(bot\)/);
});
