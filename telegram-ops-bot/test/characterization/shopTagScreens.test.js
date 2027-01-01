'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop: the PERSON WHO TAGS, through the REAL controller. The layout is the
 * owner's (sign-off of 31-Dec-2026, specs/TAG-1_SHOP_TAG.md, sections 3 and 4), so every screen is
 * asserted WHOLE: `sees(uid)` is that person's chat, top to bottom, each message with its words and
 * its button rows, written the way the spec draws them (`[Bello Fabrics] [Danjuma Stores]`). A
 * button is tapped by its label, with the callback the drawn keyboard carries. `walk` runs the same
 * steps twice, the second time with the bot restarted before every tap. Screen 2 has two buttons
 * more than the spec's drawing: 🗑 Delete, and ✏️ Type the name for a person with no customer list.
 * The positions are made up; no test name and no message prints one, and `afterEach` looks for them.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545,4646,4747';

// The layout carries a day and a time: the clock stands at 31-Dec-2026, 10:41 in Lagos.
const RealDate = Date;
const LAGOS_1041 = RealDate.UTC(2026, 11, 31, 9, 41);
let now = LAGOS_1041;
global.Date = class extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(now); }
  static now() { return now; }
};

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { strict } = require('../helpers/telegramMarkdown');

const KRISHNA = '777'; // the two admins of Railway ADMIN_IDS
const MUSA = '888';
const ABDUL = '4242'; // Sales, Kano office
const BALA = '4343'; // a marketer, with a store on his row
const CHIDI = '4444'; // an employee with no store
const DELE = '4545'; // an admin on the Users sheet only: here an employee
const EMEKA = '4646'; // Dispatch: his department does not list Add Prospect
const FEMI = '4747'; // a salesman, with a store on his row
const PEOPLE = [KRISHNA, MUSA, ABDUL, BALA, CHIDI, DELE, EMEKA, FEMI];

const user = (id, name, role, dept, store) => [id, name, role, '', role === 'admin' ? 'full' : 'basic', 'active', '', dept, store, '', ''];
const customer = (id, name, store = 'Kano office') => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', store, ''];
const CUSTOMERS = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const SEED = {
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'],
    user(KRISHNA, 'Krishna', 'admin', 'Admin', ''), user(MUSA, 'Musa', 'admin', 'Admin', ''), user(ABDUL, 'Abdul', 'employee', 'Sales', 'Kano office'),
    user(BALA, 'Bala', 'marketer', 'Marketing', 'Kano office'), user(CHIDI, 'Chidi', 'employee', 'Sales', ''), user(DELE, 'Dele', 'admin', 'Sales', 'Kano office'),
    user(EMEKA, 'Emeka', 'employee', 'Dispatch', 'Kano office'), user(FEMI, 'Femi', 'salesman', 'Marketing', 'Kano office')],
  Departments: [['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'],
    ['D1', 'Sales', 'supply_request', 'active', '', '', ''], ['D2', 'Dispatch', 'my_orders', 'active', '', '', '']],
  Customers: [CUSTOMERS, customer('c2', 'Danjuma Stores'), customer('c1', 'Bello Fabrics')],
  Settings: [['Key', 'Value', 'UpdatedAt']],
};
const clone = (x) => JSON.parse(JSON.stringify(x));
const fake = createFakeSheets(clone(SEED));
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const src = (rel) => require(path.join(SRC, rel));
const repo = src('repositories/shopTagsRepository');
const sessionStore = src('utils/sessionStore');
const flow = src('flows/shopTagFlow')._internals;
const logs = [];
src('utils/logger').addSink((l) => logs.push(l.msg));
repo._internals.useMemory(true);
repo._internals.setNow(() => { now += 1; return now; }); // a statement takes a millisecond: they keep their order

/* ── the chats, as the people see them ─────────────────────────────── */

let bot; let chats; let toasts; let shareUp; let taps = 0; let seq = 0; let restarts = false;
const chat = (id) => { if (!chats.has(String(id))) chats.set(String(id), new Map()); return chats.get(String(id)); };
const sees = (uid) => [...chat(uid).values()].map((m) => [m.text, ...m.rows.map((r) => r.map((b) => `[${b.text}]`).join(' '))].join('\n'));
const last = (uid) => sees(uid).at(-1);
const shown = (uid, card) => assert.ok(sees(uid).includes(card), `not in the chat:\n${card}\n\nthe chat:\n${sees(uid).join('\n——\n')}`);

/** A phone that answers as Telegram does: what was deleted cannot be edited, what is unchanged is refused. */
function newPhone() {
  bot = strict(createFakeBot()); chats = new Map(); toasts = []; shareUp = new Set();
  const inline = (o) => clone((o && o.reply_markup && o.reply_markup.inline_keyboard) || []);
  const refuse = (why) => { throw new Error(`ETELEGRAM: 400 Bad Request: ${why}`); };
  const there = (c, id) => chat(c).get(id) || refuse('message not found');
  const wrap = (name, before, after) => {
    const orig = bot[name].bind(bot);
    bot[name] = async (...a) => { before(...a); const out = await orig(...a); after(out, ...a); return out; };
  };
  wrap('sendMessage', () => {}, (m, c, text, o) => {
    const rm = (o && o.reply_markup) || {};
    if (rm.keyboard && rm.keyboard.flat().some((b) => b.request_location)) shareUp.add(String(c));
    if (rm.remove_keyboard) shareUp.delete(String(c));
    chat(c).set(m.message_id, { id: m.message_id, text, rows: rm.keyboard || inline(o) });
  });
  wrap('sendLocation', () => {}, (m, c) => chat(c).set(m.message_id, { id: m.message_id, text: '(map)', rows: [] }));
  wrap('editMessageText', (text, o) => {
    const on = there(o.chat_id, o.message_id);
    if (on.text === text && JSON.stringify(on.rows) === JSON.stringify(inline(o))) refuse('message is not modified');
  }, (_, text, o) => Object.assign(there(o.chat_id, o.message_id), { text, rows: inline(o) }));
  wrap('editMessageReplyMarkup', (_, o) => there(o.chat_id, o.message_id), (_, rm, o) => { there(o.chat_id, o.message_id).rows = inline({ reply_markup: rm }); });
  wrap('deleteMessage', (c, id) => there(c, id), (_, c, id) => chat(c).delete(id));
  wrap('answerCallbackQuery', () => {}, (_, id, o) => { if (o && o.text) toasts.push(o.text); });
}

/** The bot restarts: the sessions and all the flow remembers are gone; the chats and the database stay. */
function restart() {
  PEOPLE.forEach((u) => sessionStore.clear(u));
  for (const memory of Object.values(flow)) if (memory instanceof Map) memory.clear();
}

/** The newest button of that label in the chat, as it is drawn now: { uid, data, id }. */
function button(uid, label) {
  const on = [...chat(uid).values()].reverse().find((m) => m.rows.flat().some((b) => b.text === label && b.callback_data));
  assert.ok(on, `no button ${label} in the chat:\n${sees(uid).join('\n——\n')}`);
  return { uid, data: on.rows.flat().find((b) => b.text === label).callback_data, id: on.id };
}
/** Tap it. Answers with the toast the person was shown, if any. */
async function press({ uid, data, id }) {
  if (restarts) restart();
  const from = toasts.length;
  taps += 1;
  await controller.handleCallbackQuery(bot, { id: `q${seq += 1}`, data, from: { id: Number(uid) }, message: { chat: { id: Number(uid), type: 'private' }, message_id: id } });
  return toasts.slice(from).join(' | ');
}
const tap = (uid, label) => press(button(uid, label));
const say = (uid, text) => controller.handleMessage(bot, { message_id: seq += 1, text, from: { id: Number(uid), first_name: 'X' }, chat: { id: Number(uid), type: 'private' } });

const HERE = { latitude: 12.345678, longitude: 8.765432 };
const TWELVE_M_AWAY = { latitude: 12.345786, longitude: 8.765432 };
const FAR = { latitude: 12.348765, longitude: 8.765432 }; // some 340 m
const deliver = (uid, { at = HERE, accuracy = 18, age = 0, messageId = seq += 1, ...more } = {}) => controller.handleLocationMessage(bot, {
  message_id: messageId, date: Math.floor((now - age) / 1000), from: { id: Number(uid) }, chat: { id: Number(uid), type: 'private' }, location: { ...at, horizontal_accuracy: accuracy }, ...more });
/** 📡 Share my position, tapped on the phone. */
async function share(uid, where) {
  assert.ok(shareUp.has(uid), 'the Share button is not on the screen');
  if (restarts) restart();
  taps += 1;
  await deliver(uid, where);
}
/** Open the tile from the real menu: on the first screen, or inside 👥 CRM. The taps are counted from here. */
async function tile(uid) {
  await say(uid, '/menu');
  if (!last(uid).includes('[🏪 Tag a Shop]')) await tap(uid, '👥 CRM');
  await tap(uid, '🏪 Tag a Shop');
  taps = 0;
}
/** From the tile to the check card of a picked customer. */
async function tagged(uid, chip = 'Bello Fabrics', where = {}) { await tile(uid); await share(uid, where); await tap(uid, chip); }
/** An admin opens the newest waiting tag from its card, ticks and approves. */
async function approve(admin, names = ['Cashmere']) {
  await tap(admin, '📍 Open to approve');
  for (const n of names) await tap(admin, `☐ ${n}`);
  await tap(admin, `✅ Approve under ${names.join(', ')}`);
}
/** All the database holds. A position only as "it is HERE", so that a failing comparison prints none. */
const stored = () => repo._internals.rows().map(({ lat, lng, ...r }) => ({ ...r, here: lat === HERE.latitude && lng === HERE.longitude }));
function row(id) {
  const r = stored().find((x) => x.id === id);
  return r && { status: r.status, customer: r.customer_name, shop: r.shop_name, place: r.place_name, ticks: r.hint, here: r.here };
}
const tags = () => stored().filter((r) => r.status !== 'open').length;
const customers = (rows) => { fake._store.set('Customers', clone([CUSTOMERS, ...rows])); src('repositories/customersRepository').invalidateCache(); };

/** The same walk twice: as it is, and with the bot restarted before every single tap (the shared position too). */
function walk(name, fn) {
  test(name, fn);
  test(`${name} (the bot restarts before every tap)`, () => { restarts = true; return fn(); });
}

test.beforeEach(() => {
  now = LAGOS_1041; restarts = false; logs.length = 0;
  repo._internals.reset();
  for (const [name, rows] of Object.entries(SEED)) fake._store.set(name, clone(rows));
  ['customers', 'users', 'settings', 'departments'].forEach((n) => src(`repositories/${n}Repository`).invalidateCache());
  src('services/shopTags')._internals.resetEnabled();
  newPhone();
  restart();
});

test.afterEach(() => {
  const said = bot.calls.filter((c) => c.method !== 'sendLocation').map((c) => JSON.stringify(c.args));
  const kept = PEOPLE.map((u) => JSON.stringify(sessionStore.get(u) || {}));
  const leaks = [...said, ...kept, ...logs].filter((t) => /12\.34|8\.76|34567|76543/.test(t)).length;
  assert.equal(leaks, 0, 'a position was printed in a message, a toast, a session or a log line');
});

/* ── the three screens (spec, section 3) ───────────────────────────── */

const HOME = `🏪 Tag a shop
Stand at the shop, then tap 📡 Share my position.
[🏠 Menu]`;
const SHARE = `👇 This button sends where you are standing.
[📡 Share my position]`;
const ACK = '📍 Position saved · 10:41. Not sent yet.';
const WHO = `👤 Whose shop is this?
Tap the customer, or type part of the name.
[Bello Fabrics] [Danjuma Stores]
[🆕 New customer] [⏳ Add customer later]
[🗑 Delete] [🏠 Menu]`;
const NEXT = `Another shop?
[🏪 Tag another shop] [🏠 Menu]`;

walk('three taps on the bot\'s buttons: share, the customer, send', async () => {
  await tile(ABDUL);
  assert.deepEqual(sees(ABDUL), [HOME, SHARE]);

  await share(ABDUL);
  assert.deepEqual(sees(ABDUL), [ACK, WHO], 'both messages of screen 1 came down');
  assert.ok(!shareUp.has(ABDUL), 'and the Share button with them');

  await tap(ABDUL, 'Bello Fabrics');
  assert.deepEqual(sees(ABDUL), [ACK, `🏪 Check and send · T-0001
👤 Bello Fabrics
🕙 31-Dec-2026 10:41
What does it sell? Optional.
[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]
[☐ Senator] [☐ TR]
[✅ Send for approval]
[➕ Save this, tag another]
[✏️ Name this place] [⬅ Change customer]
[🗑 Delete]`]);

  await tap(ABDUL, '✅ Send for approval');
  assert.deepEqual(sees(ABDUL), [`📨 Sent for approval · T-0001
👤 Bello Fabrics · 🕙 31-Dec-2026 10:41
One admin approves it. You will be told.`, NEXT], 'the 📍 line came down; the receipt has no button');
  assert.equal(taps, 3);
  assert.deepEqual([row(1).status, row(1).customer], ['waiting', 'Bello Fabrics']);
  for (const admin of [KRISHNA, MUSA]) {
    assert.deepEqual(sees(admin), [`🏪 Shop tag to approve · T-0001
From: Abdul · 31-Dec-2026 10:41
👤 Bello Fabrics
[📍 Open to approve]`]);
  }
});

/* From here the screens are written with these, one row a word list: */
const T = (...lines) => lines.filter(Boolean).join('\n');
const TYPE = 'Tap the customer, or type part of the name.';
const who = (...lines) => T('👤 Whose shop is this?', ...lines, '[🆕 New customer] [⏳ Add customer later]', '[🗑 Delete] [🏠 Menu]');
const ticks = (on, ...names) => names.map((c) => `[${on.includes(c) ? '☑' : '☐'} ${c}]`).join(' ');
const check = ({ no = 'T-0001', is = '👤 Bello Fabrics', place, warn, on = [], again } = {}) => T(`🏪 Check and send · ${no}`, is, place && `📍 ${place}`,
  '🕙 31-Dec-2026 10:41', warn, 'What does it sell? Optional.', ticks(on, 'Cashmere', 'Chinos', 'Gaberdine'), ticks(on, 'Senator', 'TR'), '[✅ Send for approval]',
  '[➕ Save this, tag another]', '[✏️ Name this place] [⬅ Change customer]', again && '[📡 Share again]', '[🗑 Delete]');
const homeWith = (...lines) => T('🏪 Tag a shop', 'Stand at the shop, then tap 📡 Share my position.', ...lines, '[🏠 Menu]');
const RECEIPT = T('📨 Sent for approval · T-0001', '👤 Bello Fabrics · 🕙 31-Dec-2026 10:41', 'One admin approves it. You will be told.');
const SAVED_ROW = (no, whose) => `${no} · ${whose} · 31-Dec-26 10:41`;

walk('the position is stored when it arrives, before any customer is picked, and each answer as it is given', async () => {
  await tile(ABDUL);
  assert.equal(tags(), 0);
  await share(ABDUL);
  let want = { status: 'saved', customer: null, shop: null, place: null, ticks: [], here: true };
  assert.deepEqual(row(1), want);
  const holds = (more) => { want = { ...want, ...more }; assert.deepEqual(row(1), want); };
  await tap(ABDUL, 'Danjuma Stores'); holds({ customer: 'Danjuma Stores' });
  await tap(ABDUL, '☐ TR'); holds({ ticks: ['TR'] });
  await tap(ABDUL, '✏️ Name this place'); await say(ABDUL, 'Kwari shop'); holds({ place: 'Kwari shop' });
  await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, '🆕 New customer'); await say(ABDUL, 'Blue gate, Kwari'); holds({ customer: null, shop: 'Blue gate, Kwari' });
  assert.equal(tags(), 1);
});

walk('🏠 Menu on "Whose shop is this?" loses nothing: the tag is under My saved tags and opens where it stopped', async () => {
  await tile(ABDUL); await share(ABDUL);
  await tap(ABDUL, '🏠 Menu');
  assert.match(last(ABDUL), /^👋 Hi \*Abdul\* \(Sales\)! What would you like to do\?\n/, 'the card became the menu');
  await tile(ABDUL); shown(ABDUL, homeWith('🗂 1 saved, not sent', '[🗂 My saved tags (1)]'));
  await tap(ABDUL, '🗂 My saved tags (1)'); await tap(ABDUL, SAVED_ROW('T-0001', 'no customer yet')); shown(ABDUL, WHO);
  await tap(ABDUL, 'Bello Fabrics'); shown(ABDUL, check());
  assert.equal(tags(), 1);
});

walk('a receipt drawn on the tile\'s own message stays in the chat when the tile is opened again', async () => {
  await tagged(ABDUL); await tap(ABDUL, '➕ Save this, tag another');
  await tap(ABDUL, '🗂 My saved tags (1)'); await tap(ABDUL, SAVED_ROW('T-0001', 'Bello Fabrics')); await tap(ABDUL, '✅ Send for approval');
  await tap(ABDUL, '🏪 Tag another shop');
  assert.deepEqual(sees(ABDUL), ['📨 Sent · T-0001 · Bello Fabrics', RECEIPT, homeWith('[📨 My sent tags]'), SHARE]);
});

test('a card that became the menu stays the menu when its tag is sent later', async () => {
  await tagged(ABDUL); await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, '🏠 Menu');
  await tile(ABDUL); await tap(ABDUL, '✅ Send all (1)');
  assert.match(sees(ABDUL)[0], /^👋 Hi /);
  assert.equal(row(1).status, 'waiting');
});

walk('screen 1, and the line under a receipt, say what is saved and not sent', async () => {
  await tagged(ABDUL); await tap(ABDUL, '➕ Save this, tag another');
  assert.deepEqual(sees(ABDUL), ['🗂 Saved, not sent · T-0001 · Bello Fabrics', homeWith('🗂 1 saved, not sent', '[🗂 My saved tags (1)] [✅ Send all (1)]'), SHARE]);
  await share(ABDUL); await tap(ABDUL, 'Danjuma Stores'); await tap(ABDUL, '➕ Save this, tag another');
  await share(ABDUL); await tap(ABDUL, 'Danjuma Stores'); await tap(ABDUL, '✅ Send for approval');
  assert.equal(last(ABDUL), T('🗂 2 saved, not sent.', '[🗂 My saved tags (2)] [✅ Send all (2)]', '[🏪 Tag another shop] [🏠 Menu]'));
  await tap(ABDUL, '🏪 Tag another shop');
  assert.deepEqual(sees(ABDUL).slice(-2), [homeWith('🗂 2 saved, not sent', '[🗂 My saved tags (2)] [✅ Send all (2)]', '[📨 My sent tags]'), SHARE]);
});

const NOT_USED = '📍 That position was not used. Open 🏪 Tag a Shop or 📍 Mark Attendance first, then share.';

walk('screen 1 and its Share button come down: the tile opened again, 🏠 Menu, a list; a position is then not used', async () => {
  await tile(ABDUL); await tile(ABDUL); assert.deepEqual(sees(ABDUL), [HOME, SHARE], 'one first screen');
  await tap(ABDUL, '🏠 Menu');
  assert.deepEqual([sees(ABDUL).length, last(ABDUL).startsWith('👋 Hi '), shareUp.has(ABDUL)], [1, true, false]);
  await deliver(ABDUL); assert.deepEqual([tags(), last(ABDUL)], [0, NOT_USED]);
  await tagged(ABDUL); await tap(ABDUL, '✅ Send for approval'); await tap(ABDUL, '🏪 Tag another shop'); await tap(ABDUL, '📨 My sent tags');
  assert.equal(last(ABDUL), T('📨 My sent tags · 1', '⏳ T-0001 · Bello Fabrics · waiting 0 min', '[⏳ T-0001]', '[🏪 Tag a shop] [🏠 Menu]'));
  assert.ok(!shareUp.has(ABDUL));
});

test('a second position right after the first makes no second tag and is called saved; minutes later it may be the next shop, and is called not used', async () => {
  await tile(ABDUL); await share(ABDUL); await deliver(ABDUL, { at: FAR });
  assert.deepEqual([tags(), row(1).here, ...sees(ABDUL)], [1, true, ACK, WHO, '📍 Your position is saved already (T-0001).']);
  now += 3 * 60000; await deliver(ABDUL, { at: FAR }); assert.deepEqual([tags(), last(ABDUL)], [1, NOT_USED]);
});

test('a position that is not where the person stands now is not taken, with one sentence why, and the tile goes on waiting', async () => {
  await tile(ABDUL);
  for (const [position, why] of [
    [{ forward_origin: { type: 'user' } }, 'A forwarded position is not taken. Tap 📡 Share my position while you stand at the shop.'],
    [{ venue: { title: 'Kwari' } }, 'A place picked from the map search is not taken. Tap 📡 Share my position while you stand at the shop.'],
    [{ at: { ...HERE, live_period: 900 } }, 'A live position is not taken. Tap 📡 Share my position instead.'],
    [{ age: 11 * 60000 }, 'That position is not fresh. Tap 📡 Share my position again.'],
    [{ at: {} }, 'That position could not be read. Tap 📡 Share my position again.'],
  ]) {
    await deliver(ABDUL, position);
    assert.deepEqual([tags(), last(ABDUL), shareUp.has(ABDUL)], [0, `📍 ${why}`, true]);
  }
  await share(ABDUL, { age: 9 * 60000 });
  assert.deepEqual([tags(), sees(ABDUL).at(-2)], [1, '📍 Position saved · 10:32. Not sent yet.'], 'nine minutes old is taken, at its own time');
});

/* ── "Whose shop is this?": pages, a typed search, who is tagged already ── */

const NAMES = ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Halima Textiles', 'Ibrahim Tex', 'Lawal Stores', 'Nasiru Fabrics', 'Okoro Clothing',
  ...Array.from({ length: 12 }, (_, i) => `Zaria Tex ${String(i + 1).padStart(2, '0')}`)];
const many = (n) => NAMES.slice(0, n).map((name, i) => customer(`c${i + 1}`, name)).reverse(); // the sheet's order is not the list's
const PAGE_2 = who(TYPE, 'page 2 of 3', '[Zaria Tex 01] [Zaria Tex 02]', '[Zaria Tex 03] [Zaria Tex 04]', '[Zaria Tex 05] [Zaria Tex 06]', '[Zaria Tex 07] [Zaria Tex 08]', '[◀ Back] [Next ▶]');
const PAGE_3 = who(TYPE, 'page 3 of 3', '[Zaria Tex 09] [Zaria Tex 10]', '[Zaria Tex 11] [Zaria Tex 12]', '[◀ Back]');

walk('20 customers: eight a page, A to Z, with ◀ Back and Next ▶', async () => {
  customers(many(20));
  await tile(ABDUL); await share(ABDUL);
  assert.deepEqual(sees(ABDUL), [ACK, who(TYPE, 'page 1 of 3', '[Bello Fabrics] [Danjuma Stores]', '[Garba & Sons] [Halima Textiles]', '[Ibrahim Tex] [Lawal Stores]', '[Nasiru Fabrics] [Okoro Clothing]', '[Next ▶]')]);
  await tap(ABDUL, 'Next ▶'); assert.deepEqual(sees(ABDUL), [ACK, PAGE_2]);
  await tap(ABDUL, 'Next ▶'); assert.deepEqual(sees(ABDUL), [ACK, PAGE_3]);
  await tap(ABDUL, '◀ Back'); assert.deepEqual(sees(ABDUL), [ACK, PAGE_2]);
  await tap(ABDUL, 'Zaria Tex 08'); assert.deepEqual(sees(ABDUL), [ACK, check({ is: '👤 Zaria Tex 08' })]);
});

test('a page number past the end shows the last page', async () => {
  customers(many(20));
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Next ▶');
  customers(many(10)); // the list became shorter while page 2 of 3 was on the screen
  await tap(ABDUL, 'Next ▶');
  assert.deepEqual(sees(ABDUL), [ACK, who(TYPE, 'page 2 of 2', '[Zaria Tex 01] [Zaria Tex 02]', '[◀ Back]')]);
});

test('a typed part of a name narrows the list: hits, their pages, nobody, ✖ Clear search, cancel', async () => {
  customers(many(20));
  await tile(ABDUL); await share(ABDUL);
  const whole = last(ABDUL);
  const shows = (card, why) => assert.deepEqual(sees(ABDUL), [ACK, card], why);
  await say(ABDUL, 'danj');
  shows(who('🔎 "danj": 1 found. Tap the customer, or type again.', '[Danjuma Stores]', '[✖ Clear search]'), 'one new card at the bottom; the old one came down');
  await say(ABDUL, 'ZARIA'); await tap(ABDUL, 'Next ▶');
  shows(who('🔎 "ZARIA": 12 found. Tap the customer, or type again.', 'page 2 of 2', '[Zaria Tex 09] [Zaria Tex 10]', '[Zaria Tex 11] [Zaria Tex 12]', '[◀ Back]', '[✖ Clear search]'));
  await say(ABDUL, 'zzzz');
  shows(who('🔎 "zzzz": nobody found. Type again, or add the customer later.', '[✖ Clear search]'));
  await tap(ABDUL, '✖ Clear search'); shows(whole);
  await say(ABDUL, 'zaria'); await say(ABDUL, '/cancel'); shows(whole, 'a typed cancel keeps the tag and its card');
  await say(ABDUL, 'zaria'); restart(); await tap(ABDUL, 'Next ▶'); shows(PAGE_2, 'the search is forgotten by a restart: the card says so and pages the whole list');
});

test('customers tagged already come last, each with the number of their places', async () => {
  customers(many(4));
  for (const [chip, at] of [['Halima Textiles', HERE], ['Bello Fabrics', HERE], ['Bello Fabrics 📍1', FAR]]) {
    await tagged(ABDUL, chip, { at }); await tap(ABDUL, '✅ Send for approval'); await approve(KRISHNA);
  }
  await tile(ABDUL); await share(ABDUL);
  assert.equal(last(ABDUL), who(TYPE, '[Danjuma Stores] [Garba & Sons]', '[Bello Fabrics 📍2] [Halima Textiles 📍1]'));
});

/* ── a shop whose customer is not on the list ──────────────────────── */

const prompt = (title) => T(`${title} · T-0001`, 'Type the name on the shop\'s signboard.', '[⬅ Back]');
const NEW = prompt('🆕 New customer');
const LATER = prompt('⏳ Customer to add later');
const TOLD_ONCE_NAMED = 'One admin approves it once the customer is named. You will be told.';
const OFFER = (shop, then) => T(`🆕 "${shop}" is not on the customer list yet.`, `Add it as a prospect. Once an admin has approved that, ${then}`, '[🆕 Add Prospect]');

walk('🆕 New customer: three taps and one typed line; 🆕 Add Prospect is offered under the receipt and opens that door', async () => {
  await tile(EMEKA); await share(EMEKA); // his department does not list Add Prospect
  await tap(EMEKA, '🆕 New customer'); assert.deepEqual(sees(EMEKA), [ACK, NEW]);
  await say(EMEKA, 'Blue gate, Kwari'); assert.deepEqual(sees(EMEKA), [ACK, check({ is: '👤 New customer: "Blue gate, Kwari"' })]);
  await tap(EMEKA, '✅ Send for approval');
  assert.equal(taps, 3);
  assert.deepEqual(sees(EMEKA), [T('📨 Sent for approval · T-0001', '👤 New customer: "Blue gate, Kwari" · 🕙 31-Dec-2026 10:41', TOLD_ONCE_NAMED), NEXT,
    OFFER('Blue gate, Kwari', 'name the customer on T-0001 under 📨 My sent tags.')]);
  assert.deepEqual([row(1).status, row(1).customer, row(1).shop], ['waiting', null, 'Blue gate, Kwari']);
  assert.equal(last(KRISHNA), T('🏪 Shop tag to approve · T-0001', 'From: Emeka · 31-Dec-2026 10:41', '👤 New customer: "Blue gate, Kwari"', '[📍 Open to approve]'));
  await tap(EMEKA, '🆕 Add Prospect');
  assert.equal(last(EMEKA), T('🆕 *Add prospect*', '✓ Type: *🛒 Customer* · no sale yet\n', 'Enter the *name* of the shop or the person (reply in chat):', '[❌ Cancel]'));
  await say(EMEKA, 'Blue Gate Ltd');
  assert.match(last(EMEKA), /\n✓ Name: \*Blue Gate Ltd\*\n/, 'the door takes the name');
});

walk('⏳ Add customer later: the same one line, and nothing is offered under the receipt', async () => {
  await tile(ABDUL); await share(ABDUL);
  await tap(ABDUL, '⏳ Add customer later'); assert.deepEqual(sees(ABDUL), [ACK, LATER]);
  await tap(ABDUL, '⬅ Back'); assert.deepEqual(sees(ABDUL), [ACK, WHO]);
  await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari');
  assert.deepEqual(sees(ABDUL), [ACK, check({ is: '👤 Customer to add later: "Blue gate, Kwari"' })]);
  await tap(ABDUL, '✅ Send for approval');
  assert.deepEqual(sees(ABDUL), [T('📨 Sent for approval · T-0001', '👤 Customer to add later: "Blue gate, Kwari" · 🕙 31-Dec-2026 10:41', TOLD_ONCE_NAMED), NEXT]);
});

test('a "new" customer who is on the list already is said so, with the way to name it; one of another area an admin names', async () => {
  customers([customer('c1', 'Bello Fabrics'), customer('c2', 'Danjuma Stores'), customer('c3', 'Lagos Traders', 'Lagos')]);
  for (const name of ['bello fabrics', 'Lagos Traders']) { await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '🆕 New customer'); await say(ABDUL, name); await tap(ABDUL, '✅ Send for approval'); }
  shown(ABDUL, T('👤 "bello fabrics" is on the customer list already. Name it on T-0001 under 📨 My sent tags, or an admin does.', '[👤 Name T-0001]', '[⬅ Back to CRM] [🏠 Menu]'));
  assert.equal(last(ABDUL), '👤 "Lagos Traders" is on the customer list already. An admin names it on T-0002.');
  assert.ok(!sees(ABDUL).some((t) => t.includes('Add Prospect')));
  await tap(ABDUL, '👤 Name T-0001'); await tap(ABDUL, '👤 Name the customer'); await tap(ABDUL, 'Bello Fabrics');
  assert.equal(row(1).customer, 'Bello Fabrics');
  await tile(BALA); await share(BALA); await say(BALA, 'Danjuma Stores'); await tap(BALA, '✅ Send for approval'); // a marketer has no list to name it from
  assert.equal(last(BALA), '👤 "Danjuma Stores" is on the customer list already. An admin names it on T-0003.');
});

test('a signboard that starts with a word of the bot\'s script is a name, on two lines too; "Stock 9006" and a bare number go to their own doors', async () => {
  await tile(ABDUL); await share(ABDUL);
  for (const [chip, kind, typed] of [['🆕 New customer', 'New customer', 'Order Point Fabrics'], ['⏳ Add customer later', 'Customer to add later', 'Stock  House'], ['🆕 New customer', 'New customer', 'Customer\nPlaza']]) {
    await tap(ABDUL, chip); await say(ABDUL, typed);
    assert.deepEqual(sees(ABDUL), [ACK, check({ is: `👤 ${kind}: "${typed.replace(/\s+/g, ' ')}"` })]);
    await tap(ABDUL, '⬅ Change customer');
  }
  await tap(ABDUL, '⏳ Add customer later');
  await say(ABDUL, 'Stock 9006'); assert.match(last(ABDUL), /^📦 \*Design: 9006\*\n/, 'the stock door answers');
  await say(ABDUL, '6061'); assert.match(last(ABDUL), /^Bale 6061 not found\./, 'the bale card answers');
  assert.equal(row(1).shop, 'Customer Plaza', 'and neither is somebody\'s shop');
  await say(ABDUL, 'Nasiru Fabrics');
  assert.equal(last(ABDUL), check({ is: '👤 Customer to add later: "Nasiru Fabrics"' }), 'the step still waited for the name');
});

test('in a search "Stock 9006" goes to its own door too, but a customer on the list who is called like that is found', async () => {
  customers([customer('c1', 'Order Point'), customer('c2', 'Danjuma Stores')]);
  await tile(ABDUL); await share(ABDUL);
  await say(ABDUL, 'Stock 9006'); assert.match(last(ABDUL), /^📦 \*Design: 9006\*\n/);
  await say(ABDUL, 'order point'); assert.equal(last(ABDUL), who('🔎 "order point": 1 found. Tap the customer, or type again.', '[Order Point]', '[✖ Clear search]'));
});

for (const [what, longest] of [['80 is taken', 'B'.repeat(80)], ['a sign counts as one character', `${'B'.repeat(79)}🧵`]]) {
  test(`a name over 80 characters is refused in words and the step waits; ${what}`, async () => {
    await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '🆕 New customer');
    await say(ABDUL, `${longest}B`);
    assert.deepEqual(sees(ABDUL), [ACK, NEW, 'That is too long: 80 characters at most. Type it again.']);
    assert.equal(row(1).shop, null);
    await say(ABDUL, longest);
    assert.equal(last(ABDUL), check({ is: `👤 New customer: "${longest}"` }));
  });
}

/* ── on the check card ─────────────────────────────────────────────── */

walk('✏️ Name this place: typed, over 60 characters, changed, cancel, ⬅ Back, 🧹 No name', async () => {
  const ask = (...lines) => T('✏️ Name this place · T-0001', 'Type a short name that tells it from the customer\'s other places, for example: Kwari shop.', ...lines, '[⬅ Back]');
  const named = check({ place: 'Kwari shop' });
  await tagged(ABDUL);
  await tap(ABDUL, '✏️ Name this place'); assert.deepEqual(sees(ABDUL), [ACK, ask()]);
  await say(ABDUL, 'K'.repeat(61)); assert.deepEqual(sees(ABDUL), [ACK, ask(), 'That is too long: 60 characters at most. Type it again.']);
  await say(ABDUL, `${'K'.repeat(59)}🧵`); assert.equal(last(ABDUL), check({ place: `${'K'.repeat(59)}🧵` }), 'a sign counts as one character');
  await tap(ABDUL, '✏️ Name this place'); await say(ABDUL, 'Kwari shop'); assert.equal(last(ABDUL), named);
  await tap(ABDUL, '✏️ Name this place'); assert.equal(last(ABDUL), ask('Now: Kwari shop', '[🧹 No name]'));
  await say(ABDUL, 'cancel'); assert.equal(last(ABDUL), named, 'a typed cancel changes nothing');
  await tap(ABDUL, '✏️ Name this place'); await tap(ABDUL, '⬅ Back'); assert.equal(last(ABDUL), named, '⬅ Back changes nothing');
  await tap(ABDUL, '✏️ Name this place'); await tap(ABDUL, '🧹 No name'); assert.equal(last(ABDUL), check());
  assert.equal(row(1).place, null);
});

test('a line typed on the check card, or after the tile was opened again, is no part of the tag', async () => {
  await tagged(ABDUL); await say(ABDUL, 'Kwari'); shown(ABDUL, check());
  await say(ABDUL, '/menu'); await tap(ABDUL, '👥 CRM');
  await tap(ABDUL, '✏️ Name this place'); await tap(ABDUL, '🏪 Tag a Shop'); await say(ABDUL, 'Kwari'); // the step above waited
  assert.deepEqual(row(1), { status: 'saved', customer: 'Bello Fabrics', shop: null, place: null, ticks: [], here: true });
  assert.ok(!sees(ABDUL).some((t) => t.includes('Kwari"') || t.includes('📍 Kwari')));
});

test('while another screen of the bot waits for a typed line the tag works by taps alone, and takes that screen down only to ask for a typed line itself', async () => {
  await tagged(ABDUL); await say(ABDUL, '/menu'); await tap(ABDUL, '👥 CRM'); await tap(ABDUL, '🆕 Add Prospect');
  await tap(ABDUL, '⬅ Change customer'); assert.deepEqual(sees(ABDUL).slice(0, 2), [ACK, who('Tap the customer.', '[Bello Fabrics] [Danjuma Stores]')]);
  await say(ABDUL, 'Blue Gate Ltd'); assert.match(last(ABDUL), /\n✓ Name: \*Blue Gate Ltd\*\n/, 'the typed line is the other screen\'s');
  await tap(ABDUL, 'Danjuma Stores'); assert.match(last(ABDUL), /\n✓ Name: \*Blue Gate Ltd\*\n/, 'which still stands');
  await tap(ABDUL, '✏️ Name this place'); await say(ABDUL, 'Kwari shop');
  assert.deepEqual(sees(ABDUL), [ACK, check({ is: '👤 Danjuma Stores', place: 'Kwari shop' })]);
});

walk('⬅ Change customer: back to the list, another pick, a typed name, and the ticks stay', async () => {
  await tagged(ABDUL); await tap(ABDUL, '☐ Senator');
  await tap(ABDUL, '⬅ Change customer'); assert.deepEqual(sees(ABDUL), [ACK, WHO]);
  await tap(ABDUL, 'Danjuma Stores'); assert.deepEqual(sees(ABDUL), [ACK, check({ is: '👤 Danjuma Stores', on: ['Senator'] })]);
  await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari');
  assert.deepEqual(sees(ABDUL), [ACK, check({ is: '👤 Customer to add later: "Blue gate, Kwari"', on: ['Senator'] })]);
  await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, 'Bello Fabrics'); assert.deepEqual(sees(ABDUL), [ACK, check({ on: ['Senator'] })]);
});

walk('the ticks go on and off, two are kept in the database, and they go with the tag as a hint', async () => {
  await tagged(ABDUL);
  await tap(ABDUL, '☐ Cashmere'); await tap(ABDUL, '☐ Chinos'); await tap(ABDUL, '☐ TR'); await tap(ABDUL, '☑ Chinos');
  assert.deepEqual(sees(ABDUL), [ACK, check({ on: ['Cashmere', 'TR'] })]);
  await tap(ABDUL, '✏️ Name this place'); await say(ABDUL, 'Kwari shop'); await tap(ABDUL, '✅ Send for approval');
  assert.deepEqual(row(1), { status: 'waiting', customer: 'Bello Fabrics', shop: null, place: 'Kwari shop', ticks: ['Cashmere', 'TR'], here: true });
  assert.equal(last(MUSA), T('🏪 Shop tag to approve · T-0001', 'From: Abdul · 31-Dec-2026 10:41', '👤 Bello Fabrics · Kwari shop', '🏷 Abdul ticked: Cashmere, TR', '[📍 Open to approve]'));
});

const AGAIN = T('👇 Tap the button to share the position again.', '[📡 Share my position]');
const ROUGH = { warn: '⚠️ The phone gave a rough position (within 250 m). 📡 Share again is better.', again: true };

walk('a rough position says so; 📡 Share again replaces it and never makes a second tag', async () => {
  const is = '👤 Customer to add later: "Blue gate, Kwari"';
  await tile(ABDUL); await share(ABDUL, { accuracy: 250 }); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari');
  assert.deepEqual(sees(ABDUL), [ACK, check({ is, ...ROUGH })]);
  await tap(ABDUL, '📡 Share again'); assert.deepEqual(sees(ABDUL), [ACK, check({ is, ...ROUGH }), AGAIN]);
  await share(ABDUL, { at: FAR, accuracy: 12 });
  assert.deepEqual(sees(ABDUL), ['📍 New position saved · 10:41.', check({ is })]);
  assert.ok(!shareUp.has(ABDUL));
  assert.deepEqual([tags(), row(1).here], [1, false], 'one tag, at the new position');
});

for (const [label, left] of [['✅ Send for approval', [RECEIPT, NEXT]], ['🗑 Delete', [T('🗑 T-0001 deleted. Nothing was sent.', '[🏪 Tag another shop] [🏠 Menu]')]],
  ['➕ Save this, tag another', ['🗂 Saved, not sent · T-0001 · Bello Fabrics', homeWith('🗂 1 saved, not sent', '[🗂 My saved tags (1)] [✅ Send all (1)]'), SHARE]]]) {
  test(`📡 Share again and then ${label} without sharing: the line and its button come down`, async () => {
    await tagged(ABDUL, 'Bello Fabrics', { accuracy: 250 }); await tap(ABDUL, '📡 Share again'); await tap(ABDUL, label);
    if (label === '🗑 Delete') await tap(ABDUL, '🗑 Yes, delete');
    assert.deepEqual([shareUp.has(ABDUL), ...sees(ABDUL)], [left.includes(SHARE), ...left]);
  });
}

test('the tile waits twelve hours for a position, 📡 Share again half an hour; a later one changes nothing and is answered in words', async () => {
  await tile(ABDUL); now += 11.9 * 3600000; await share(ABDUL); assert.equal(tags(), 1);
  await tap(ABDUL, '🗑 Delete'); await tap(ABDUL, '🗑 Yes, delete');
  await tile(ABDUL); now += 12.5 * 3600000; await share(ABDUL); assert.deepEqual([tags(), last(ABDUL)], [0, NOT_USED]);
  await tagged(ABDUL, 'Bello Fabrics', { accuracy: 250 }); await tap(ABDUL, '📡 Share again'); now += 31 * 60000; await share(ABDUL, { at: FAR });
  const tag = stored().find((r) => r.status === 'saved');
  assert.equal(last(ABDUL), `📍 That came too late for T-000${tag.id}: it keeps its first position. Open it under 🗂 My saved tags and tap 📡 Share again.`);
  assert.deepEqual([tags(), tag.here], [1, true]);
});

test('a place of the same customer within 50 m is flagged before sending, with who and when; another customer\'s is not', async () => {
  now = RealDate.UTC(2026, 11, 12, 9, 0);
  await tagged(MUSA, 'Bello Fabrics', { at: TWELVE_M_AWAY }); await tap(MUSA, '☐ TR'); await tap(MUSA, '✅ Save');
  now = LAGOS_1041;
  await tagged(ABDUL, 'Bello Fabrics 📍1');
  const near = check({ no: 'T-0002', warn: '⚠️ 12 m from a place of Bello Fabrics already tagged (Musa, 12-Dec-2026)' });
  assert.deepEqual(sees(ABDUL), [ACK, near]);
  await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, 'Danjuma Stores'); assert.equal(last(ABDUL), check({ no: 'T-0002', is: '👤 Danjuma Stores' }));
  await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, 'Bello Fabrics 📍1'); await tap(ABDUL, '✅ Send for approval');
  assert.equal(row(2).status, 'waiting', 'flagged, never refused');
});

test('another tag of the same customer that still waits nearby is flagged too; one 340 m away is not', async () => {
  await tagged(ABDUL, 'Bello Fabrics', { at: TWELVE_M_AWAY }); await tap(ABDUL, '✅ Send for approval');
  await tagged(DELE); // an admin on the Users sheet only: he sends his tags like any employee
  assert.equal(last(DELE), check({ no: 'T-0002', warn: '⚠️ 12 m from another tag of Bello Fabrics that waits for approval (Abdul, 31-Dec-2026)' }));
  await tap(DELE, '➕ Save this, tag another'); await share(DELE, { at: FAR }); await tap(DELE, 'Bello Fabrics');
  assert.equal(last(DELE), check({ no: 'T-0003' }));
});

/* ── saved tags (spec, section 4) ──────────────────────────────────── */

walk('🗂 My saved tags opens each where it stopped; ✅ Send all leaves the one with no customer, in words', async () => {
  await tagged(ABDUL); await tap(ABDUL, '☐ TR'); await tap(ABDUL, '➕ Save this, tag another');
  await share(ABDUL); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari'); await tap(ABDUL, '➕ Save this, tag another');
  await share(ABDUL); // T-0003 stops at "Whose shop is this?"
  const list = async () => { await tile(ABDUL); await tap(ABDUL, '🗂 My saved tags (3)'); };
  const [BELLO, GATE] = [SAVED_ROW('T-0001', 'Bello Fabrics'), SAVED_ROW('T-0002', '"Blue gate, Kwari"')];
  await list();
  shown(ABDUL, T('🗂 My saved tags · 3', 'Not sent yet. Tap one to open it.', `[${SAVED_ROW('T-0003', 'no customer yet')}]`, `[${GATE}]`, `[${BELLO}]`, '[✅ Send all (2)]', '[🏪 Tag a shop] [🏠 Menu]'));
  await tap(ABDUL, BELLO); shown(ABDUL, check({ on: ['TR'] }));
  await list(); await tap(ABDUL, GATE); shown(ABDUL, check({ no: 'T-0002', is: '👤 Customer to add later: "Blue gate, Kwari"' }));
  await tile(ABDUL); await tap(ABDUL, '✅ Send all (2)');
  assert.deepEqual(sees(ABDUL).slice(0, 2), ['📨 Sent · T-0001 · Bello Fabrics', '📨 Sent · T-0002 · "Blue gate, Kwari"'], 'what stood in the chat of each says so now');
  shown(ABDUL, T('📨 Sent 2 for approval: T-0001, T-0002.', 'One admin approves each. You will be told.', 'T-0002 needs its customer named first: 📨 My sent tags.', '1 stays saved: it has no customer yet.'));
  assert.equal(last(ABDUL), T('🗂 1 saved, not sent.', '[🗂 My saved tags (1)]', '[🏪 Tag another shop] [🏠 Menu]'));
  assert.deepEqual([1, 2, 3].map((id) => row(id).status), ['waiting', 'waiting', 'saved']);
  for (const admin of [KRISHNA, MUSA]) assert.deepEqual(sees(admin).map((t) => t.split('\n')[0]), ['🏪 Shop tag to approve · T-0001', '🏪 Shop tag to approve · T-0002']);
});

test('✅ Send all with new customers: one offer names them all, and the one who is on the list already is said so', async () => {
  for (const name of ['Blue gate', 'Red door', 'danjuma stores']) { await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '🆕 New customer'); await say(ABDUL, name); }
  await tile(ABDUL); await tap(ABDUL, '✅ Send all (3)');
  assert.deepEqual(sees(ABDUL).slice(3), [
    T('📨 Sent 3 for approval: T-0001, T-0002, T-0003.', 'One admin approves each. You will be told.', 'T-0001, T-0002, T-0003 need their customer named first: 📨 My sent tags.'), NEXT,
    T('👤 "danjuma stores" is on the customer list already. Name it on T-0003 under 📨 My sent tags, or an admin does.', '[👤 Name T-0003]', '[⬅ Back to CRM] [🏠 Menu]'),
    T('🆕 "Blue gate", "Red door" are not on the customer list yet.', 'Add each as a prospect. Once an admin has approved that, name the customer on its tag under 📨 My sent tags.', '[🆕 Add Prospect]')]);
});

/** Tags saved straight into the store, for a long list. */
async function seedSaved(uid, n) {
  for (let i = 0; i < n; i += 1) {
    await repo.openWait(uid);
    const { id } = await repo.takePosition({ by: uid, lat: HERE.latitude, lng: HERE.longitude, accuracy: 18, messageId: 9000 + i, at: new Date(now), openMaxHours: 12, replaceWindowMin: 30 });
    await repo.setCustomer(id, uid, { customerId: 'c1', customerName: 'Bello Fabrics' });
  }
}

test('more than eight tags: pages of My saved tags and of My sent tags, a page past the end, and one message an admin for the whole Send all', async () => {
  await seedSaved(ABDUL, 11);
  const no = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => `T-${String(from - i).padStart(4, '0')}`);
  const saved = (n, line, ids, ...nav) => T(`🗂 My saved tags · ${n}`, 'Not sent yet. Tap one to open it.', line, ...ids.map((t) => `[${SAVED_ROW(t, 'Bello Fabrics')}]`), ...nav, `[✅ Send all (${n})]`, '[🏪 Tag a shop] [🏠 Menu]');
  await tile(ABDUL); await tap(ABDUL, '🗂 My saved tags (11)');
  const next = button(ABDUL, 'Next ▶');
  await press(next); assert.deepEqual(sees(ABDUL), [saved(11, 'page 2 of 2', no(3, 1), '[◀ Back]')]);
  await repo.del(11, ABDUL); await tap(ABDUL, '◀ Back'); assert.deepEqual(sees(ABDUL), [saved(10, 'page 1 of 2', no(10, 3), '[Next ▶]')]);
  await press({ ...next, data: 'tgs:ms:7' }); assert.deepEqual(sees(ABDUL), [saved(10, 'page 2 of 2', no(2, 1), '[◀ Back]')], 'past the end: the last page');

  await tap(ABDUL, '✅ Send all (10)');
  assert.equal(sees(ABDUL)[0], T(`📨 Sent 10 for approval: ${no(10, 1).reverse().join(', ')}.`, 'One admin approves each. You will be told.'));
  for (const admin of [KRISHNA, MUSA]) assert.deepEqual(sees(admin), [T('🏪 Abdul sent 10 shop tags for approval.', '[⏳ Open the waiting tags]')]);

  const sent = (line, ids, chips, nav) => T('📨 My sent tags · 10', ...ids.map((t) => `⏳ ${t} · Bello Fabrics · waiting 0 min`), line, ...chips, nav, '[🏪 Tag a shop] [🏠 Menu]');
  await tile(ABDUL); await tap(ABDUL, '📨 My sent tags');
  assert.equal(last(ABDUL), sent('page 1 of 2', no(10, 3), ['[⏳ T-0010] [⏳ T-0009] [⏳ T-0008]', '[⏳ T-0007] [⏳ T-0006] [⏳ T-0005]', '[⏳ T-0004] [⏳ T-0003]'], '[Next ▶]'));
  await tap(ABDUL, 'Next ▶'); assert.equal(last(ABDUL), sent('page 2 of 2', no(2, 1), ['[⏳ T-0002] [⏳ T-0001]'], '[◀ Back]'));
});

const DELETED = T('🗑 T-0001 deleted. Nothing was sent.', '[🏪 Tag another shop] [🏠 Menu]');

walk('🗑 Delete asks once, on screen 2 and on the check card: ⬅ Keep it keeps it, 🗑 Yes deletes the tag and nothing is sent', async () => {
  const ask = (whose) => T('🗑 Delete T-0001?', `${whose} · 🕙 31-Dec-2026 10:41`, 'The saved position is deleted with it.', '[🗑 Yes, delete] [⬅ Keep it]');
  await tile(ABDUL); await share(ABDUL);
  await tap(ABDUL, '🗑 Delete'); assert.deepEqual(sees(ABDUL), [ACK, ask('no customer yet')]);
  await tap(ABDUL, '⬅ Keep it'); assert.deepEqual(sees(ABDUL), [ACK, WHO]);
  await tap(ABDUL, 'Bello Fabrics');
  await tap(ABDUL, '🗑 Delete'); assert.deepEqual(sees(ABDUL), [ACK, ask('Bello Fabrics')]);
  await tap(ABDUL, '⬅ Keep it'); assert.deepEqual(sees(ABDUL), [ACK, check()]);
  await tap(ABDUL, '🗑 Delete'); await tap(ABDUL, '🗑 Yes, delete'); assert.deepEqual(sees(ABDUL), [DELETED]);
  assert.deepEqual([tags(), sees(KRISHNA).length, sees(MUSA).length], [0, 0, 0]);
});

test('the line of a saved tag and a card left open say what became of it: sent with ✅ Send all, or deleted', async () => {
  const openAgain = async (no) => { await tagged(ABDUL); await tap(ABDUL, '➕ Save this, tag another'); await tap(ABDUL, '🗂 My saved tags (1)'); await tap(ABDUL, SAVED_ROW(no, 'Bello Fabrics')); };
  await openAgain('T-0001'); await tile(ABDUL); await tap(ABDUL, '✅ Send all (1)');
  const SENT = '📨 Sent · T-0001 · Bello Fabrics';
  assert.deepEqual(sees(ABDUL), [SENT, SENT, T('📨 Sent 1 for approval: T-0001.', 'One admin approves each. You will be told.'), NEXT]);
  await openAgain('T-0002'); await tap(ABDUL, '🗑 Delete'); await tap(ABDUL, '🗑 Yes, delete');
  assert.deepEqual(sees(ABDUL).slice(4), ['🗑 T-0002 deleted.', DELETED.replace('T-0001', 'T-0002')]);
});

test('the card of a deleted tag goes on: 🏪 Tag another shop, and ✅ Send all on that same message', async () => {
  await tagged(ABDUL); await tap(ABDUL, '➕ Save this, tag another'); await share(ABDUL); await tap(ABDUL, 'Danjuma Stores');
  await tap(ABDUL, '🗑 Delete'); await tap(ABDUL, '🗑 Yes, delete'); await tap(ABDUL, '🏪 Tag another shop'); await tap(ABDUL, '✅ Send all (1)');
  assert.deepEqual([row(1).status, row(2), sees(MUSA).length], ['waiting', undefined, 1]);
});

/* ── sent tags ─────────────────────────────────────────────────────── */

const waits = (no, is, ...more) => T(`⏳ Waiting for an admin · ${no}`, is, ...more, '[⬅ My sent tags]');

walk('📨 My sent tags says what became of each; the customer of an own waiting tag is named from it', async () => {
  await tagged(ABDUL); await tap(ABDUL, '✅ Send for approval'); await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '❌ Reject'); await tap(KRISHNA, 'Not relevant');
  assert.equal(last(ABDUL), '❌ Rejected by Krishna · T-0001 · Not relevant');
  await tagged(ABDUL); await tap(ABDUL, '✅ Send for approval'); await approve(MUSA, ['Cashmere', 'TR']);
  assert.equal(last(ABDUL), '✅ Approved by Musa · T-0002 · Bello Fabrics · Cashmere, TR');
  await tagged(ABDUL, 'Danjuma Stores'); await tap(ABDUL, '✅ Send for approval');
  now += 3 * 3600 * 1000;
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari'); await tap(ABDUL, '✅ Send for approval');
  await tile(ABDUL); await tap(ABDUL, '📨 My sent tags');
  const list = (t4, chip) => T('📨 My sent tags · 4', t4, '⏳ T-0003 · Danjuma Stores · waiting 3h', '✅ T-0002 · Bello Fabrics · Cashmere, TR · approved by Musa 31-Dec-2026',
    '❌ T-0001 · Bello Fabrics · rejected by Krishna: Not relevant', `${chip} [⏳ T-0003]`, '[🏪 Tag a shop] [🏠 Menu]');
  shown(ABDUL, list('⏳ T-0004 · "Blue gate, Kwari" · waiting 0 min · needs its customer', '[👤 Name T-0004]'));

  const at = '🕙 31-Dec-2026 13:41 · sent 0 min ago';
  await tap(ABDUL, '👤 Name T-0004');
  shown(ABDUL, waits('T-0004', '👤 Customer to add later: "Blue gate, Kwari"', at, 'It can be approved once its customer is named.', '[👤 Name the customer]'));
  await tap(ABDUL, '👤 Name the customer');
  shown(ABDUL, T('👤 Name the customer · T-0004', 'Typed at the shop: "Blue gate, Kwari"', TYPE, '[Bello Fabrics] [Danjuma Stores]', '[⬅ Back to the tag]'));
  await tap(ABDUL, 'Danjuma Stores'); shown(ABDUL, waits('T-0004', '👤 Danjuma Stores', 'Typed at the shop: "Blue gate, Kwari"', at));
  assert.deepEqual([row(4).status, row(4).customer], ['waiting', 'Danjuma Stores']);
  assert.equal(last(KRISHNA), T('🏪 Shop tag to approve · T-0004', 'From: Abdul · 31-Dec-2026 13:41', '👤 Danjuma Stores', 'Typed at the shop: "Blue gate, Kwari"', '⚠️ 0 m from another tag of Danjuma Stores that waits for approval (Abdul, 31-Dec-2026)', '[📍 Open to approve]'));
  await tap(ABDUL, '⬅ My sent tags'); shown(ABDUL, list('⏳ T-0004 · Danjuma Stores · waiting 0 min', '[⏳ T-0004]'));
});

test('an admin names the customer while the tagger\'s own list is open: the tagger is told who it is, and does not change it', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari'); await tap(ABDUL, '✅ Send for approval');
  await tile(ABDUL); await tap(ABDUL, '📨 My sent tags'); await tap(ABDUL, '👤 Name T-0001'); await tap(ABDUL, '👤 Name the customer');
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '👤 Name the customer'); await tap(KRISHNA, 'Danjuma Stores');
  assert.equal(await tap(ABDUL, 'Bello Fabrics'), 'Its customer is named already: Danjuma Stores.');
  shown(ABDUL, waits('T-0001', '👤 Danjuma Stores', 'Typed at the shop: "Blue gate, Kwari"', '🕙 31-Dec-2026 10:41 · sent 0 min ago'));
  assert.equal(row(1).customer, 'Danjuma Stores');
});

/* ── who gets no customer chip ─────────────────────────────────────── */

const ASKS = T('👤 Whose shop is this?', 'Type the name on the shop\'s signboard.', '[✏️ Type the name]', '[🗑 Delete] [🏠 Menu]');

for (const [what, uid] of [['a marketer with a store on his row', BALA], ['a salesman with a store on his row', FEMI], ['an employee with no store', CHIDI]]) {
  walk(`${what} gets no customer chip and types the shop's name`, async () => {
    await tile(uid); assert.deepEqual(sees(uid), [HOME, SHARE]);
    await share(uid); assert.deepEqual(sees(uid), [ACK, ASKS]);
    await say(uid, 'Nasiru Fabrics'); assert.deepEqual(sees(uid), [ACK, check({ is: '👤 Customer to add later: "Nasiru Fabrics"' })]);
    await tap(uid, '⬅ Change customer'); assert.deepEqual(sees(uid), [ACK, ASKS]);
    await say(uid, 'Okoro Clothing'); await tap(uid, '✅ Send for approval');
    assert.deepEqual(sees(uid), [T('📨 Sent for approval · T-0001', '👤 Customer to add later: "Okoro Clothing" · 🕙 31-Dec-2026 10:41', TOLD_ONCE_NAMED), NEXT,
      OFFER('Okoro Clothing', 'an admin names the customer on T-0001.')], 'nobody asked whether the shop is new, so the offer comes here too');
    assert.deepEqual([row(1).status, row(1).customer, row(1).shop], ['waiting', null, 'Okoro Clothing']);
  });
}

for (const [when, pause] of [['a restart', restart], ['half an hour', () => { now += 31 * 60000; }]]) {
  test(`a name typed after ${when} is not taken and nothing is lost: ✏️ Type the name asks for it again, and so does My saved tags`, async () => {
    await tile(BALA); await share(BALA); pause(); await say(BALA, 'Nasiru Fabrics');
    assert.deepEqual([row(1).shop, ...sees(BALA).slice(0, 2)], [null, ACK, ASKS]);
    await tap(BALA, '✏️ Type the name'); shown(BALA, LATER); await say(BALA, 'Nasiru Fabrics');
    assert.equal(last(BALA), check({ is: '👤 Customer to add later: "Nasiru Fabrics"' }));
    await tap(BALA, '⬅ Change customer'); pause();
    await tile(BALA); await tap(BALA, '🗂 My saved tags (1)'); await tap(BALA, SAVED_ROW('T-0001', '"Nasiru Fabrics"')); await tap(BALA, '⬅ Change customer'); await say(BALA, 'Okoro Clothing');
    shown(BALA, check({ is: '👤 Customer to add later: "Okoro Clothing"' }));
  });
}

/* ── an admin's own tag ────────────────────────────────────────────── */

const own = ({ no = 'T-0001', is = '👤 Bello Fabrics', on = [], asks = 'Which category?', chips = true } = {}) => T(`🏪 Check and save · ${no}`, is, '🕙 31-Dec-2026 10:41', asks,
  chips && ticks(on, 'Cashmere', 'Chinos', 'Gaberdine'), chips && ticks(on, 'Senator', 'TR'), on.length && '[✅ Save]', '[➕ Save this, tag another]', '[✏️ Name this place] [⬅ Change customer]', '[🗑 Delete]');
const OWN_RECEIPT = (...names) => T('✅ Saved · T-0001', '👤 Bello Fabrics', `🏷 ${names.join(', ')} · 🕙 31-Dec-2026 10:41`, 'The other admins are told.');

const OWN_ACK = '📍 Position saved · 10:41. Not finished yet.';

walk('an admin\'s own tag: no ✅ Save before a tick, saved at once, the other admin told once', async () => {
  await tagged(KRISHNA); assert.deepEqual(sees(KRISHNA), [OWN_ACK, own()]);
  await tap(KRISHNA, '☐ TR'); assert.deepEqual(sees(KRISHNA), [OWN_ACK, own({ on: ['TR'] })]);
  await tap(KRISHNA, '☑ TR'); assert.deepEqual(sees(KRISHNA), [OWN_ACK, own()]);
  await tap(KRISHNA, '☐ Cashmere'); await tap(KRISHNA, '☐ TR'); await tap(KRISHNA, '✅ Save');
  assert.deepEqual(sees(KRISHNA), [OWN_RECEIPT('Cashmere', 'TR'), NEXT]);
  assert.deepEqual(sees(MUSA), ['🏪 Krishna tagged a shop of Bello Fabrics and saved it · T-0001 · Cashmere, TR']);
  assert.equal(row(1).status, 'approved');
});

walk('an admin\'s ➕ Save this, tag another saves the place when it is ticked, and keeps the tag when it is not', async () => {
  await tagged(KRISHNA); await tap(KRISHNA, '☐ TR'); await tap(KRISHNA, '➕ Save this, tag another');
  assert.deepEqual(sees(KRISHNA), [OWN_RECEIPT('TR'), homeWith('[📨 My sent tags]', '[🗂 Tagged shops (1)]'), SHARE]);
  assert.deepEqual([row(1).status, ...sees(MUSA)], ['approved', '🏪 Krishna tagged a shop of Bello Fabrics and saved it · T-0001 · TR']);
  await share(KRISHNA); await tap(KRISHNA, 'Danjuma Stores'); await tap(KRISHNA, '➕ Save this, tag another');
  assert.deepEqual(sees(KRISHNA).slice(1), ['🗂 Not finished · T-0002 · Danjuma Stores', homeWith('🗂 1 not finished', '[🗂 My saved tags (1)]', '[📨 My sent tags]', '[🗂 Tagged shops (1)]'), SHARE]);
  assert.deepEqual([row(2).status, sees(MUSA).length], ['saved', 1]);
});

test('an admin has no ✅ Send all, and a tag with no customer cannot be saved: the card says what to do', async () => {
  await tile(KRISHNA); await share(KRISHNA); await tap(KRISHNA, '⏳ Add customer later'); await say(KRISHNA, 'Blue gate, Kwari');
  assert.equal(last(KRISHNA), own({ is: '👤 Customer to add later: "Blue gate, Kwari"', chips: false, asks: 'An admin saves a tag under its customer: tap ⬅ Change customer and pick one.' }));
  await tap(KRISHNA, '➕ Save this, tag another');
  assert.deepEqual(sees(KRISHNA).slice(-2), [homeWith('🗂 1 not finished', '[🗂 My saved tags (1)]'), SHARE]);
  await share(KRISHNA); await tap(KRISHNA, 'Bello Fabrics'); await tap(KRISHNA, '☐ TR'); await tap(KRISHNA, '✅ Save');
  assert.equal(last(KRISHNA), T('🗂 1 not finished.', '[🗂 My saved tags (1)]', '[🏪 Tag another shop] [🏠 Menu]'));
  await tap(KRISHNA, '🗂 My saved tags (1)');
  assert.equal(last(KRISHNA), T('🗂 My saved tags · 1', 'Not finished yet. Tap one to open it.', `[${SAVED_ROW('T-0001', '"Blue gate, Kwari"')}]`, '[🏪 Tag a shop] [🏠 Menu]'));
  const { id } = button(KRISHNA, '🏠 Menu');
  assert.equal(await press({ uid: KRISHNA, data: 'tgs:sa', id }), 'An admin saves each own tag from its own card.', 'a forged tap');
  assert.equal(row(1).status, 'saved');
});

test('an admin\'s first screen says how many tags wait and who has saved some, and names no shop', async () => {
  await tagged(ABDUL); await tap(ABDUL, '✅ Send for approval'); await tagged(ABDUL); await tile(CHIDI); await share(CHIDI);
  await tile(KRISHNA);
  assert.deepEqual(sees(KRISHNA).slice(-2), [homeWith('⏳ 1 tag waits for an admin', '🗂 Saved by others, not sent: Abdul 1 · Chidi 1', '[⏳ Waiting tags (1)]'), SHARE]);
});

/* ── taps that come twice, late, or from somebody else ─────────────── */

const send = () => tap(ABDUL, '✅ Send for approval');
const savedLine = (no, whose) => `🗂 Saved, not sent · ${no} · ${whose}`;
const sentLine = (no, whose) => `📨 Sent · ${no} · ${whose}`;
const DONE = ['That is done already.'];
for (const [uid, label, before, left, told, toast] of [
  [ABDUL, '✅ Send for approval', () => tagged(ABDUL), [RECEIPT, NEXT], 1, DONE],
  [ABDUL, '✅ Send all (2)', async () => { await tagged(ABDUL); await tap(ABDUL, '➕ Save this, tag another'); await share(ABDUL); await tap(ABDUL, 'Danjuma Stores'); await tap(ABDUL, '➕ Save this, tag another'); },
    [sentLine('T-0001', 'Bello Fabrics'), sentLine('T-0002', 'Danjuma Stores'), T('📨 Sent 2 for approval: T-0001, T-0002.', 'One admin approves each. You will be told.'), NEXT], 2, DONE],
  [ABDUL, '🗑 Yes, delete', async () => { await tagged(ABDUL); await tap(ABDUL, '🗑 Delete'); }, [DELETED], 0, DONE],
  [KRISHNA, '✅ Save', async () => { await tagged(KRISHNA); await tap(KRISHNA, '☐ TR'); }, [OWN_RECEIPT('TR'), NEXT], 1, DONE],
  [ABDUL, '➕ Save this, tag another', () => tagged(ABDUL), [savedLine('T-0001', 'Bello Fabrics'), homeWith('🗂 1 saved, not sent', '[🗂 My saved tags (1)] [✅ Send all (1)]'), SHARE], 0, DONE],
  [KRISHNA, '➕ Save this, tag another', async () => { await tagged(KRISHNA); await tap(KRISHNA, '☐ TR'); }, [OWN_RECEIPT('TR'), homeWith('[📨 My sent tags]', '[🗂 Tagged shops (1)]'), SHARE], 1, DONE],
  [ABDUL, '🏪 Tag another shop', async () => { await tagged(ABDUL); await send(); }, [RECEIPT, homeWith('[📨 My sent tags]'), SHARE], 1, []],
]) {
  for (const [how, twice] of [['one after the other', async (b) => { await press(b); await press(b); }], ['at the same moment', (b) => Promise.all([press(b), press(b)])]]) {
    test(`${label} tapped twice${uid === KRISHNA ? ' by an admin' : ''}, ${how}: done once, and the screen stays as one tap leaves it`, async () => {
      await before(); await twice(button(uid, label));
      assert.deepEqual(sees(uid), left);
      for (const admin of [KRISHNA, MUSA]) if (admin !== uid) assert.equal(sees(admin).length, told, 'what each other admin was sent');
      assert.deepEqual(toasts, toast);
      assert.equal(shareUp.has(uid), left.includes(SHARE));
    });
  }
}

const GONE = T('This tag is no longer there.', '[🏪 Tag another shop] [🏠 Menu]');
for (const [fate, act, says] of [
  ['was sent', send, waits('T-0001', '👤 Bello Fabrics', '🕙 31-Dec-2026 10:41 · sent 0 min ago')],
  ['was approved', async () => { await send(); await approve(KRISHNA); }, T('✅ T-0001 · Bello Fabrics · Cashmere · approved by Krishna 31-Dec-2026', '[⬅ My sent tags]')],
  ['was deleted', async () => { await tap(ABDUL, '🗑 Delete'); await tap(ABDUL, '🗑 Yes, delete'); }, GONE],
]) {
  test(`the old buttons of a tag that ${fate} from another card say what became of it, and change nothing`, async () => {
    const old = []; const keep = (...labels) => old.push(...labels.map((label) => button(ABDUL, label)));
    await tile(ABDUL); await share(ABDUL); keep('Danjuma Stores', '🆕 New customer', '⏳ Add customer later');
    await tap(ABDUL, 'Bello Fabrics'); keep('☐ TR', '✅ Send for approval', '➕ Save this, tag another', '✏️ Name this place', '⬅ Change customer', '🗑 Delete');
    await tap(ABDUL, '🗑 Delete'); keep('🗑 Yes, delete', '⬅ Keep it');
    // the same tag, from a second card; the first one is too old for Telegram to take down
    const { deleteMessage } = bot;
    bot.deleteMessage = async (c, id) => { if (id === old[0].id) throw new Error("ETELEGRAM: 400 Bad Request: message can't be deleted for everyone"); return deleteMessage(c, id); };
    await tile(ABDUL); await tap(ABDUL, '🗂 My saved tags (1)'); await tap(ABDUL, SAVED_ROW('T-0001', 'Bello Fabrics'));
    shown(ABDUL, '🏪 T-0001 is open on a newer card.'); // and it has no button left
    await act();
    const was = [stored(), sees(MUSA), sees(ABDUL).slice(1)];
    for (const b of old) {
      await press(b);
      assert.deepEqual([sees(ABDUL)[0], stored(), sees(MUSA), sees(ABDUL).slice(1)], [says, ...was]);
    }
  });
}

test('✅ Send all on an old first screen, when nothing is saved any more, says so and sends nothing', async () => {
  await tagged(ABDUL); const old = button(ABDUL, '✅ Send for approval'); await tile(ABDUL); await press(old); const was = row(1);
  await tap(ABDUL, '✅ Send all (1)'); shown(ABDUL, 'Nothing is saved, so nothing was sent.');
  assert.deepEqual([tags(), row(1), sees(MUSA).length], [1, was, 1]);
});

test('a customer who left the list cannot be picked any more, for a saved tag and for an own waiting one', async () => {
  const without = () => customers([customer('c1', 'Bello Fabrics')]);
  await tile(ABDUL); await share(ABDUL); let gone = button(ABDUL, 'Danjuma Stores'); without();
  assert.equal(await press(gone), 'That customer is not on your list any more.');
  assert.deepEqual(sees(ABDUL), [ACK, who(TYPE, '[Bello Fabrics]')]);
  await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate, Kwari'); await send();
  customers([customer('c1', 'Bello Fabrics'), customer('c2', 'Danjuma Stores')]);
  await tile(ABDUL); await tap(ABDUL, '📨 My sent tags'); await tap(ABDUL, '👤 Name T-0001'); await tap(ABDUL, '👤 Name the customer');
  gone = button(ABDUL, 'Danjuma Stores'); without();
  assert.equal(await press(gone), 'That customer is not on your list.');
  assert.equal(row(1).customer, null);
});

test('another person\'s tag id on a forged tap: nothing of that tag is shown and nothing changes', async () => {
  await tagged(ABDUL); await tap(ABDUL, '✏️ Name this place'); await say(ABDUL, 'Kwari shop');
  await tile(EMEKA); const { id } = button(EMEKA, '🏠 Menu');
  for (const sent of [false, true]) {
    if (sent) await send();
    const was = stored();
    for (const verb of ['o:1', 'v:1', 'c:1:c2', 'cp:1:1', 'cx:1', 'cr:1', 'cc:1', 'nc:1', 'lt:1', 'h:1:0', 's:1', 'os:1', 'sv:1', 'pn:1', 'px:1', 'ps:1', 'd:1', 'dy:1', 'tw:1', 'tn:1', `ty:1:${sent ? 1 : 0}:c2`]) {
      const toast = await press({ uid: EMEKA, data: `tgs:${verb}`, id });
      assert.deepEqual([verb, toast, ...sees(EMEKA)], [verb, '', GONE, SHARE]);
    }
    assert.deepEqual(stored(), was);
  }
});

test('a forged tap never skips the approval: only an admin of ADMIN_IDS saves an own tag, and an admin never sends one', async () => {
  const forged = (uid, data) => press({ ...button(uid, '🗑 Delete'), data });
  for (const [uid, id] of [[ABDUL, 1], [DELE, 2]]) { // Dele is an admin on the Users sheet only
    await tagged(uid); await tap(uid, '☐ TR');
    assert.equal(await forged(uid, `tgs:os:${id}`), 'Only an admin can do this.');
    assert.equal(row(id).status, 'saved');
  }
  await tagged(KRISHNA); assert.equal(await forged(KRISHNA, 'tgs:s:3'), 'An admin saves an own tag with ✅ Save.');
  assert.deepEqual([row(3).status, sees(MUSA).length], ['saved', 0]);
});

test('one position message delivered twice makes one tag and says nothing the second time', async () => {
  await tile(ABDUL); await share(ABDUL, { messageId: 500 }); await deliver(ABDUL, { messageId: 500 });
  assert.deepEqual([tags(), ...sees(ABDUL)], [1, ACK, WHO]);
});

for (const [how, steps] of [
  ['used after its half hour', async () => { await tap(ABDUL, '📡 Share again'); now += 31 * 60000; }],
  ['left for the tile', async () => { await tap(ABDUL, '📡 Share again'); await tile(ABDUL); }],
  ['tapped while the tile is open', async () => { await tile(ABDUL); await tap(ABDUL, '📡 Share again'); }],
]) {
  test(`📡 Share again ${how}: once the position is shared no line says to tap a button that is gone`, async () => {
    await tagged(ABDUL, 'Bello Fabrics', { accuracy: 250 }); await steps(); await share(ABDUL);
    assert.deepEqual([shareUp.has(ABDUL), sees(ABDUL).filter((t) => t.startsWith('👇'))], [false, []]);
  });
}
