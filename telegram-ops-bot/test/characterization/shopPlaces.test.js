'use strict';

/**
 * TAG-1 step 2 — what can be done with an APPROVED place, through the REAL
 * controller (specs/TAG-1_SHOP_TAG.md section 6; BUSINESS_RULES 30): the
 * lines and the map on 👤 Customer Details, 🗂 Tagged shops, 🗑 Remove this
 * place, and 🔔 Remind admins on the tagger's own waiting tag.
 *
 * Every screen is asserted whole and every button is tapped by its label,
 * with the callback the drawn keyboard carries. The positions are made up;
 * `afterEach` looks for them in every message but the map, in every session
 * and in every log line.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545';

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

const ABDUL = '4242'; // Sales, Kano office
const BALA = '4343'; // a marketer, with a store on the row
const CHIDI = '4444'; // an employee with no store
const LARA = '4545'; // Sales, Lagos
const KRISHNA = '777';
const MUSA = '888';
const PEOPLE = [ABDUL, BALA, CHIDI, LARA, KRISHNA, MUSA];

const user = (id, name, role, dept, store) => [id, name, role, '', role === 'admin' ? 'full' : 'basic', 'active', '', dept, store, '', ''];
const customer = (id, name, store = 'Kano office') => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', store, '2026-01-01'];
const CUSTOMERS = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const SEED = {
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'],
    user(KRISHNA, 'Krishna', 'admin', 'Admin', ''), user(MUSA, 'Musa', 'admin', 'Admin', ''),
    user(ABDUL, 'Abdul', 'employee', 'Sales', 'Kano office'), user(BALA, 'Bala', 'marketer', 'Marketing', 'Kano office'),
    user(CHIDI, 'Chidi', 'employee', 'Sales', ''), user(LARA, 'Lara', 'employee', 'Sales', 'Lagos')],
  Departments: [['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'],
    ['D1', 'Sales', 'supply_request,customer_details', 'active', '', '', '']],
  Customers: [CUSTOMERS, customer('c1', 'Bello Fabrics'), customer('c2', 'Danjuma Stores'), customer('c3', 'Okoro_Clothing', 'Lagos')],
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
const logs = [];
src('utils/logger').addSink((l) => logs.push(l.msg));
repo._internals.useMemory(true);
repo._internals.setNow(() => { now += 1; return now; });

let bot; let chats; let toasts; let seq = 0;
const chat = (id) => { if (!chats.has(String(id))) chats.set(String(id), new Map()); return chats.get(String(id)); };
const draw = (m) => [m.text, ...m.rows.map((r) => r.map((b) => `[${b.text}]`).join(' '))].join('\n');
const sees = (uid) => [...chat(uid).values()].map(draw);
const last = (uid) => sees(uid).at(-1);
const inline = (o) => clone((o && o.reply_markup && o.reply_markup.inline_keyboard) || []);

/** A phone that answers as Telegram does; a map is drawn as its two lines and its button. */
function newPhone() {
  bot = strict(createFakeBot()); chats = new Map(); toasts = [];
  const refuse = (why) => { throw new Error(`ETELEGRAM: 400 Bad Request: ${why}`); };
  const there = (c, id, what) => { if (!chat(c).has(id)) refuse(`message to ${what} not found`); };
  const wrap = (name, before, after) => {
    const orig = bot[name].bind(bot);
    bot[name] = async (...a) => { before(...a); const out = await orig(...a); after(out, ...a); return out; };
  };
  wrap('sendMessage', () => {}, (m, c, text, o) => chat(c).set(m.message_id, { id: m.message_id, text, rows: inline(o) }));
  wrap('sendLocation', () => {}, (m, c) => chat(c).set(m.message_id, { id: m.message_id, text: '(map)', rows: [] }));
  wrap('sendVenue', () => {}, (m, c, lat, lng, title, address, o) => chat(c).set(m.message_id, { id: m.message_id, text: `(map)\n${title}\n${address}`, rows: inline(o) }));
  wrap('editMessageText', (text, o) => there(o.chat_id, o.message_id, 'edit'), (_, text, o) => Object.assign(chat(o.chat_id).get(o.message_id), { text, rows: inline(o) }));
  wrap('editMessageReplyMarkup', (_, o) => there(o.chat_id, o.message_id, 'edit'), (_, rm, o) => { chat(o.chat_id).get(o.message_id).rows = inline({ reply_markup: rm }); });
  wrap('deleteMessage', (c, id) => there(c, id, 'delete'), (_, c, id) => chat(c).delete(id));
  wrap('answerCallbackQuery', () => {}, (_, id, o) => { if (o && o.text) toasts.push(o.text); });
}

async function press(uid, data, id) {
  const from = toasts.length;
  await controller.handleCallbackQuery(bot, { id: `q${seq += 1}`, data, from: { id: Number(uid) }, message: { chat: { id: Number(uid), type: 'private' }, message_id: id } });
  return toasts.slice(from).join(' | ');
}
/** Tap the newest button of that label in the chat. Answers with the toast, if any. */
function tap(uid, label) {
  const on = [...chat(uid).values()].reverse().find((m) => m.rows.flat().some((b) => b.text === label && b.callback_data));
  assert.ok(on, `no button ${label} in the chat:\n${sees(uid).join('\n——\n')}`);
  return press(uid, on.rows.flat().find((b) => b.text === label).callback_data, on.id);
}
/** A card of the bot in that chat to tap from (the menu's own message in real life). */
async function card(uid) { const m = await bot.sendMessage(uid, 'menu'); return m.message_id; }
const open = async (uid, data) => press(uid, data, await card(uid));

const HERE = { lat: 12.345678, lng: 8.765432 };
/** A tag as the flow leaves it after an approval (or waiting, with `by2` null). */
async function place(by, [customerId, customerName], { categories = ['Cashmere'], placeName = null, admin = KRISHNA, lat = HERE.lat } = {}) {
  await repo.openWait(by);
  const t = await repo.takePosition({ by, lat, lng: HERE.lng, accuracy: 12, messageId: seq += 1, at: new Date() });
  await repo.setCustomer(t.id, by, { customerId, customerName });
  if (placeName) await repo.setPlaceName(t.id, by, placeName);
  const options = [...new Set([...categories, 'Cashmere', 'TR'])];
  await repo.setOptions(t.id, by, options);
  await repo.send(t.id, by, options);
  if (!admin) return repo.get(t.id);
  const g = await repo.get(t.id);
  assert.equal(await repo.approve(t.id, admin, { rev: g.rev, categories }), true);
  return repo.get(t.id);
}
const BELLO = ['c1', 'Bello Fabrics'];
const DANJUMA = ['c2', 'Danjuma Stores'];
const OKORO = ['c3', 'Okoro_Clothing'];

test.beforeEach(() => {
  now = LAGOS_1041; logs.length = 0;
  repo._internals.reset();
  for (const [name, rows] of Object.entries(SEED)) fake._store.set(name, clone(rows));
  ['customers', 'users', 'settings', 'departments'].forEach((n) => src(`repositories/${n}Repository`).invalidateCache());
  src('services/shopTags')._internals.resetEnabled();
  newPhone();
  PEOPLE.forEach((u) => sessionStore.clear(u));
  src('flows/shopTagFlow')._internals.screen1.clear();
});

test.afterEach(() => {
  const said = bot.calls.filter((c) => !['sendLocation', 'sendVenue'].includes(c.method)).map((c) => JSON.stringify(c.args));
  const under = bot.calls.filter((c) => c.method === 'sendVenue').map((c) => JSON.stringify([c.args.title, c.args.address, c.args.opts]));
  const kept = PEOPLE.map((u) => JSON.stringify(sessionStore.get(u) || {}));
  const leaks = [...said, ...under, ...kept, ...logs].filter((t) => /12\.34|8\.76|34567|76543/.test(t));
  assert.deepEqual(leaks, [], 'a position was printed outside the map');
});

/* ── 🗂 Tagged shops ───────────────────────────────────────────────── */

test('an admin: the figures, by customer, one place, the map, back', async () => {
  await place(ABDUL, BELLO, { categories: ['Cashmere', 'TR'], placeName: 'Kwari shop' });
  now += 1000;
  await place(ABDUL, BELLO, { categories: ['TR'], lat: 12.349 });
  await place(BALA, DANJUMA, { categories: ['TR'], admin: MUSA });
  await open(KRISHNA, 'act:tag_shop');
  const home = sees(KRISHNA).find((m) => m.startsWith('🏪 Tag a shop'));
  assert.match(home, /\n\[🗂 Tagged shops \(3\)\]\n/);

  await tap(KRISHNA, '🗂 Tagged shops (3)');
  assert.equal(last(KRISHNA), `🗂 Tagged shops · 3
2 customers · 2 categories · tagged by 2 people
[👤 By customer] [🏷 By category]
[🧑 By person]
[⬅ Tag a shop] [🏠 Menu]`);
  assert.ok(!sees(KRISHNA).some((m) => m.startsWith('👇')), 'the Share line does not stay under the list');

  await tap(KRISHNA, '👤 By customer');
  assert.equal(last(KRISHNA), `🗂 Tagged shops · by customer
2 customers, the most places first. Tap one.
[Bello Fabrics · 2] [Danjuma Stores · 1]
[⬅ Tagged shops] [🏠 Menu]`);

  await tap(KRISHNA, 'Bello Fabrics · 2');
  assert.equal(last(KRISHNA), `👤 Bello Fabrics · 2 places
Tap one to open it.
[Kwari shop · Cashmere, TR]
[T-0002 · 31-Dec-2026 · TR]
[⬅ By customer] [🏠 Menu]`);

  await tap(KRISHNA, 'Kwari shop · Cashmere, TR');
  assert.equal(last(KRISHNA), `📍 Bello Fabrics · Kwari shop
T-0001
🏷 Cashmere, TR
Tagged by Abdul · 31-Dec-2026 10:41
✅ Approved by Krishna · 31-Dec-2026 10:41
[🗺 Show on map] [🗑 Remove this place]
[⬅ Back] [🏠 Menu]`);

  await tap(KRISHNA, '🗺 Show on map');
  assert.equal(last(KRISHNA), `(map)
Bello Fabrics · Kwari shop
Cashmere, TR · tagged 31-Dec-2026 by Abdul
[✖ Close]`);
  const venue = bot.calls.filter((c) => c.method === 'sendVenue').at(-1).args;
  assert.deepEqual([venue.latitude, venue.longitude], [HERE.lat, HERE.lng]);
  assert.equal(venue.opts.protect_content, true, 'a map cannot be forwarded or saved');
  await tap(KRISHNA, '✖ Close');
  assert.ok(!last(KRISHNA).startsWith('(map)'), 'the map is gone');

  await tap(KRISHNA, '⬅ Back');
  assert.match(last(KRISHNA), /^👤 Bello Fabrics · 2 places\n/);
});

test('by category and by person: the same places, cut two other ways', async () => {
  await place(ABDUL, BELLO, { categories: ['Cashmere', 'TR'], placeName: 'Kwari shop' });
  await place(BALA, DANJUMA, { categories: ['TR'] });
  await open(KRISHNA, 'tgs:pl');
  await tap(KRISHNA, '🏷 By category');
  assert.equal(last(KRISHNA), `🗂 Tagged shops · by category
2 categories, the most places first. Tap one.
[TR · 2] [Cashmere · 1]
[⬅ Tagged shops] [🏠 Menu]`);
  await tap(KRISHNA, 'TR · 2');
  assert.match(last(KRISHNA), /^🏷 TR · 2 places\nTap one to open it\.\n/);
  assert.match(last(KRISHNA), /\[Bello Fabrics · Kwari shop\]/);
  assert.match(last(KRISHNA), /\[Danjuma Stores · T-0002 · 31-Dec-2026\]/);
  await tap(KRISHNA, '⬅ By category');
  await tap(KRISHNA, '⬅ Tagged shops');
  await tap(KRISHNA, '🧑 By person');
  assert.match(last(KRISHNA), /\[Abdul · 1\] \[Bala · 1\]/);
  await tap(KRISHNA, 'Bala · 1');
  assert.match(last(KRISHNA), /^🧑 Bala · 1 place\n/);
});

test('a category with a colon and spaces is opened by its own button', async () => {
  const long = 'Suiting: navy · charcoal'; // 24 characters, the longest a category may be
  await place(ABDUL, BELLO, { categories: [long] });
  await open(KRISHNA, 'tgs:pg:k:0');
  const data = [...chat(KRISHNA).values()].at(-1).rows.flat().map((b) => b.callback_data);
  assert.ok(data.every((d) => Buffer.byteLength(d) <= 64), data.join(' '));
  await press(KRISHNA, data[0], [...chat(KRISHNA).keys()].at(-1));
  assert.ok(last(KRISHNA).startsWith(`🏷 ${long} · 1 place`), last(KRISHNA));
});

test('the lists have pages: eight a page, the page past the end shows the last one', async () => {
  for (let i = 0; i < 9; i += 1) await place(ABDUL, BELLO, { lat: 12 + i / 1000 });
  await open(KRISHNA, 'tgs:pf:c:c1:0');
  assert.match(last(KRISHNA), /^👤 Bello Fabrics · 9 places\nTap one to open it\.\npage 1 of 2\n/);
  await tap(KRISHNA, 'Next ▶');
  assert.match(last(KRISHNA), /\npage 2 of 2\n/);
  assert.equal(last(KRISHNA).split('\n').filter((l) => /^\[T-/.test(l)).length, 1);
  await press(KRISHNA, 'tgs:pf:c:c1:7', [...chat(KRISHNA).keys()].at(-1));
  assert.match(last(KRISHNA), /\npage 2 of 2\n/);
});

test('nothing approved yet: the tile has no such button, and an old button says so', async () => {
  await open(KRISHNA, 'act:tag_shop');
  assert.ok(!sees(KRISHNA).join('\n').includes('Tagged shops'));
  await open(KRISHNA, 'tgs:pl');
  assert.equal(last(KRISHNA), `🗂 Tagged shops · 0
No shop is approved yet.
[⬅ Tag a shop] [🏠 Menu]`);
});

/* ── 🗑 Remove this place ──────────────────────────────────────────── */

test('remove asks the reason once; the row is kept, the other admins are told, the lists follow', async () => {
  const t = await place(ABDUL, BELLO, { placeName: 'Kwari shop' });
  await open(KRISHNA, 'tgs:pf:c:c1:0');
  await tap(KRISHNA, 'Kwari shop · Cashmere');
  await tap(KRISHNA, '🗑 Remove this place');
  assert.equal(last(KRISHNA), `🗑 Remove Bello Fabrics · Kwari shop?
Pick the reason. It is no longer shown as a place; who tagged and approved it stays on record. The other admins are told.
[Shop closed] [Wrong position]
[Wrong customer] [Tagged twice]
[⬅ Keep it]`);
  await tap(KRISHNA, '⬅ Keep it');
  assert.equal((await repo.get(t.id)).status, 'approved');
  await tap(KRISHNA, '🗑 Remove this place');
  await tap(KRISHNA, 'Shop closed');
  assert.equal(last(KRISHNA), `📍 Bello Fabrics · Kwari shop
🗑 Removed by Krishna · Shop closed · 31-Dec-2026 10:41
[⬅ Back] [🏠 Menu]`);
  assert.deepEqual(sees(MUSA), ['🗑 Krishna removed a shop of Bello Fabrics · Kwari shop · T-0001 · Shop closed']);
  const after = await repo.get(t.id);
  assert.deepEqual([after.status, after.removedBy, after.removeReason], ['removed', KRISHNA, 'Shop closed']);
  await tap(KRISHNA, '⬅ Back');
  assert.match(last(KRISHNA), /^👤 This customer · 0 places\nNo place is left here\.\n/);
});

test('two admins remove one place: the first decides, the second is shown who did; nobody is told twice', async () => {
  const t = await place(ABDUL, BELLO, { placeName: 'Kwari shop' });
  await open(KRISHNA, `tgs:pr:${t.id}:c:c1:0`);
  await open(MUSA, `tgs:pr:${t.id}:c:c1:0`);
  await tap(KRISHNA, 'Tagged twice');
  await tap(MUSA, 'Shop closed');
  const musa = sees(MUSA).filter((m) => m.startsWith('📍'));
  assert.deepEqual(musa, [`📍 Bello Fabrics · Kwari shop
🗑 Removed by Krishna · Tagged twice · 31-Dec-2026 10:41
[⬅ Back] [🏠 Menu]`]);
  assert.equal((await repo.get(t.id)).removeReason, 'Tagged twice');
  assert.ok(!sees(KRISHNA).some((m) => m.startsWith('🗑 Musa')), 'no second notice');
});

test('a place removed meanwhile cannot be opened on the map from an old list', async () => {
  const t = await place(ABDUL, BELLO);
  await open(KRISHNA, `tgs:pi:${t.id}:c:c1:0`);
  await repo.remove(t.id, MUSA, 'Shop closed');
  assert.equal(await tap(KRISHNA, '🗺 Show on map'), 'This place is no longer there.');
  assert.ok(!bot.calls.some((c) => c.method === 'sendVenue'));
});

/* ── who may do and see what ───────────────────────────────────────── */

test('the admins\' lists and Remove are closed to everyone else, by an old or a made-up button too', async () => {
  const t = await place(BALA, BELLO);
  for (const who of [ABDUL, BALA, CHIDI]) {
    for (const data of ['tgs:pl', 'tgs:pg:c:0', 'tgs:pf:c:c1:0', `tgs:pi:${t.id}:c:c1:0`, `tgs:pr:${t.id}:c:c1:0`, `tgs:pd:${t.id}:0:c:c1:0`]) {
      assert.equal(await open(who, data), 'Only an admin can do this.', `${who} ${data}`);
    }
    assert.deepEqual([...new Set(sees(who))], ['menu'], 'nothing is drawn');
  }
  assert.equal((await repo.get(t.id)).status, 'approved');
});

test('the map: an admin and the staff of the customer\'s stores; nobody else', async () => {
  const kano = await place(ABDUL, BELLO);
  const lagos = await place(LARA, OKORO);
  const maps = (uid) => bot.calls.filter((c) => c.method === 'sendVenue' && String(c.args.chatId) === uid).length;
  for (const [who, id, sees1] of [
    [KRISHNA, kano.id, 1], [ABDUL, kano.id, 1], [LARA, lagos.id, 1],
    [ABDUL, lagos.id, 0], [LARA, kano.id, 0], [CHIDI, kano.id, 0], [BALA, kano.id, 0],
  ]) {
    const was = maps(who);
    const said = await open(who, `tgs:pm:${id}`);
    assert.equal(maps(who) - was, sees1, `${who} on ${id}`);
    if (!sees1) assert.equal(said, 'That customer is not in your region.');
  }
  // the tagger of the place too: Bala tagged it, and may still not open the map
  const own = await place(BALA, DANJUMA);
  assert.equal(await open(BALA, `tgs:pm:${own.id}`), 'That customer is not in your region.');
});

test('a person who may not use the bot any more, and a stranger, get nothing', async () => {
  const t = await place(ABDUL, BELLO);
  fake._store.set('Users', clone(SEED.Users).map((r) => (r[0] === LARA ? r.map((v, i) => (i === 5 ? 'inactive' : v)) : r)));
  src('repositories/usersRepository').invalidateCache();
  await open(LARA, `tgs:pm:${t.id}`);
  await press('999999', `tgs:pm:${t.id}`, 5);
  assert.ok(!bot.calls.some((c) => c.method === 'sendVenue'));
});

/* ── 👤 Customer Details ───────────────────────────────────────────── */

test('the customer\'s card: one line a place, and the map button for who may open it', async () => {
  await place(ABDUL, BELLO, { categories: ['Cashmere', 'TR'], placeName: 'Kwari_shop' });
  now += 1000;
  await place(ABDUL, BELLO, { categories: ['TR'] });
  await open(ABDUL, 'cd:c:Bello Fabrics');
  const lines = last(ABDUL).split('\n');
  assert.ok(lines.includes('📍 Kwari shop · Cashmere, TR · tagged 31-Dec-2026 by Abdul'), last(ABDUL));
  assert.ok(lines.includes('📍 T-0002 · TR · tagged 31-Dec-2026 by Abdul'), last(ABDUL));
  assert.ok(lines.includes('[🗺 Places on map]'));
  await tap(ABDUL, '🗺 Places on map');
  assert.equal(last(ABDUL), `📍 Bello Fabrics · 2 places
Tap one to see it on the map.
[Kwari_shop · Cashmere, TR]
[T-0002 · 31-Dec-2026 · TR]
[✖ Close]`);
  await tap(ABDUL, 'Kwari_shop · Cashmere, TR');
  assert.match(last(ABDUL), /^\(map\)\nBello Fabrics · Kwari_shop\n/);

  await open(CHIDI, 'cd:c:Bello Fabrics');
  assert.ok(last(CHIDI).includes('📍 Kwari shop'), 'the line names no position');
  assert.ok(!last(CHIDI).includes('Places on map'), 'an employee with no store is not offered the map');
});

test('one place: the button opens its map at once', async () => {
  await place(ABDUL, DANJUMA);
  await open(ABDUL, 'cd:c:Danjuma Stores');
  await tap(ABDUL, '🗺 Places on map');
  assert.match(last(ABDUL), /^\(map\)\nDanjuma Stores · T-0001 · 31-Dec-2026\n/);
});

test('more than five places: five lines and the rest counted', async () => {
  for (let i = 0; i < 7; i += 1) await place(ABDUL, BELLO, { lat: 12 + i / 1000 });
  await open(KRISHNA, 'cd:c:Bello Fabrics');
  const lines = last(KRISHNA).split('\n').filter((l) => l.startsWith('📍'));
  assert.equal(lines.length, 6);
  assert.equal(lines.at(-1), '📍 …and 2 more');
});

test('no place, the switch off, or the database away: the card is as it always was', async () => {
  await open(ABDUL, 'cd:c:Bello Fabrics');
  const plain = last(ABDUL);
  assert.ok(!plain.includes('📍') && !plain.includes('Places on map'));
  await place(ABDUL, BELLO);
  repo._internals.failNext('read_failed', { op: 'placesOf' });
  await open(ABDUL, 'cd:c:Bello Fabrics');
  assert.equal(last(ABDUL), plain);
  fake._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['SHOP_TAG_ENABLED', '0', '']]);
  src('repositories/settingsRepository').invalidateCache();
  src('services/shopTags')._internals.resetEnabled();
  await open(ABDUL, 'cd:c:Bello Fabrics');
  assert.equal(last(ABDUL), plain);
});

test('Telegram refuses the map: a plain line, and no position in the log', async () => {
  const t = await place(ABDUL, BELLO);
  bot.sendVenue = async (chatId, lat, lng) => { throw Object.assign(new Error(`ETELEGRAM: 400 latitude=${lat}&longitude=${lng}`), { response: { request: { body: `latitude=${lat}` } } }); };
  await open(KRISHNA, `tgs:pm:${t.id}`);
  assert.equal(last(KRISHNA), 'The map could not be shown just now. Try again in a minute.');
  assert.ok(logs.some((l) => /the map of T-0001 could not be sent/.test(l)));
});

/* ── 🔔 Remind admins ──────────────────────────────────────────────── */

test('the tagger reminds the admins: not in the first hour, then once a day, and the new cards close with the tag', async () => {
  const t = await place(ABDUL, BELLO, { admin: null });
  await open(ABDUL, `tgs:tw:${t.id}`);
  assert.ok(!last(ABDUL).includes('🔔'), 'not in the first hour');
  now += 2 * 3600000;
  await open(ABDUL, `tgs:tw:${t.id}`);
  assert.match(last(ABDUL), /\[🔔 Remind admins\]/);
  assert.equal(await tap(ABDUL, '🔔 Remind admins'), 'The admins are reminded.');
  assert.ok(!last(ABDUL).includes('🔔'));
  for (const a of [KRISHNA, MUSA]) {
    assert.deepEqual(sees(a), [`🔔 Abdul asks again · waiting 2h
🏪 Shop tag to approve · T-0001
From: Abdul · 31-Dec-2026 10:41
👤 Bello Fabrics
[📍 Open to approve]`]);
  }
  assert.equal(await open(ABDUL, `tgs:rn:${t.id}`), 'The admins were reminded of this tag already today.');
  assert.equal(sees(KRISHNA).length, 1);
  now += 21 * 3600000;
  await open(ABDUL, `tgs:tw:${t.id}`);
  assert.match(last(ABDUL), /\[🔔 Remind admins\]/, 'the next day it is offered again');

  await tap(KRISHNA, '📍 Open to approve');
  await tap(KRISHNA, '☐ Cashmere');
  await tap(KRISHNA, '✅ Approve under Cashmere');
  assert.ok(!sees(MUSA).some((m) => m.includes('Open to approve')), 'the reminder\'s card lost its button');
});

test('nobody reminds of another person\'s tag, or of one that is decided', async () => {
  const t = await place(ABDUL, BELLO, { admin: null });
  now += 2 * 3600000;
  assert.equal(await open(CHIDI, `tgs:rn:${t.id}`), 'This tag no longer waits for an admin.');
  await repo.reject(t.id, MUSA, 'Not relevant');
  assert.equal(await open(ABDUL, `tgs:rn:${t.id}`), 'This tag no longer waits for an admin.');
  assert.deepEqual([sees(KRISHNA), sees(MUSA)], [[], []]);
});
