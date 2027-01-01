'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop: corners closed after the first reading of the build,
 * through the REAL controller: a call that never answers, a lone map, a tag
 * of a person with no customer list, long names in the lists.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343,4444';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const ABDUL = '4242'; // Sales, Kano office
const BALA = '4343'; // a marketer
const KRISHNA = '777';
const MUSA = '888';
const PEOPLE = [ABDUL, BALA, '4444', KRISHNA, MUSA];
const user = (id, name, role, dept, store) => [id, name, role, '', 'basic', 'active', '', dept, store, '', ''];
const customer = (id, name) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', 'Kano office', ''];
const LONG = 'Alhaji Bello Fabrics and Textiles Limited, Kano branch';
const seed = () => ({
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'],
    user(KRISHNA, 'Krishna', 'admin', 'Admin', ''), user(MUSA, 'Musa', 'admin', 'Admin', ''), user(ABDUL, 'Abdul', 'employee', 'Sales', 'Kano office'),
    user(BALA, 'Bala', 'marketer', 'Marketing', 'Kano office'), user('4444', 'Chidi', 'employee', 'Sales', 'Empty store')],
  Departments: [['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'], ['D1', 'Sales', 'supply_request', 'active', '', '', '']],
  Customers: [['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
    customer('c1', 'Bello Fabrics'), customer('c2', LONG)],
  Settings: [['Key', 'Value', 'UpdatedAt']],
});
const fake = createFakeSheets();
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const src = (rel) => require(path.join(SRC, rel));
const repo = src('repositories/shopTagsRepository');
const shopTags = src('services/shopTags');
const ticker = src('services/shopTagTick');
const flow = src('flows/shopTagFlow');
const sessionStore = src('utils/sessionStore');

let bot; let phones; let n = 0;
/** Messages that were deleted: Telegram edits none of them. */
const dead = new Set();
/** What is on each phone: the message, its text, its buttons. */
function newPhones() {
  bot = createFakeBot(); phones = new Map(PEOPLE.map((u) => [u, new Map()])); dead.clear();
  const edit = bot.editMessageText.bind(bot);
  bot.editMessageText = async (text, o) => { if (dead.has(`${o.chat_id}:${o.message_id}`)) throw new Error('ETELEGRAM: 400 Bad Request: message to edit not found'); return edit(text, o); };
  const of = (chat) => phones.get(String(chat)) || new Map();
  const rows = (o) => (o && o.reply_markup && o.reply_markup.inline_keyboard) || [];
  const wrap = (m, then) => { const real = bot[m].bind(bot); bot[m] = async (...a) => { const out = await real(...a); then(out, ...a); return out; }; };
  wrap('sendMessage', (m, chat, text, o) => of(chat).set(m.message_id, { id: m.message_id, text, rows: rows(o) }));
  wrap('sendLocation', (m, chat) => of(chat).set(m.message_id, { id: m.message_id, text: '<map>', rows: [] }));
  wrap('editMessageText', (_, text, o) => of(o.chat_id).set(o.message_id, { id: o.message_id, text, rows: rows(o) }));
  wrap('deleteMessage', (_, chat, id) => { of(chat).delete(id); dead.add(`${chat}:${id}`); });
}
const reads = (uid) => [...phones.get(uid).values()].map((m) => m.text);
const chipOf = (m, label) => m.rows.flat().find((b) => b.text === label).callback_data;
const labels = (uid) => [...phones.get(uid).values()].at(-1).rows.flat().map((b) => b.text);
const press = (uid, data, id) => controller.handleCallbackQuery(bot, { id: `q${n += 1}`, data, from: { id: Number(uid) }, message: { chat: { id: Number(uid) }, message_id: id } });
function tap(uid, label) {
  const on = [...phones.get(uid).values()].reverse().find((m) => m.rows.flat().some((b) => b.text === label));
  assert.ok(on, `no button ${label}:\n${reads(uid).join('\n--\n')}`);
  return press(uid, on.rows.flat().find((b) => b.text === label).callback_data, on.id);
}
const tile = (uid) => { dead.delete(`${uid}:500`); return press(uid, 'act:tag_shop', 500); }; // from a menu that is on the phone
const share = (uid) => controller.handleLocationMessage(bot, {
  message_id: 7000 + (n += 1), date: Math.floor(Date.now() / 1000), from: { id: Number(uid) }, chat: { id: Number(uid), type: 'private' },
  location: { latitude: 12.345678, longitude: 8.765432, horizontal_accuracy: 18 },
});
const say = (uid, text) => controller.handleMessage(bot, { message_id: 7000 + (n += 1), text, from: { id: Number(uid), first_name: 'X' }, chat: { id: Number(uid), type: 'private' } });
const never = () => new Promise(() => {});
/** A look of the five-minute job in the evening (no morning line goes out), whatever the hour of this run. */
const look = () => ticker.tick(bot, { now: new Date(`${new Date().toISOString().slice(0, 10)}T21:00:00Z`) });

test.beforeEach(() => {
  for (const [name, rows] of Object.entries(seed())) fake._store.set(name, rows);
  for (const r of ['users', 'customers', 'settings', 'departments']) src(`repositories/${r}Repository`).invalidateCache();
  repo._internals.useMemory(true); repo._internals.reset(); repo._internals.setNow(null);
  shopTags._internals.resetEnabled(); shopTags._internals.resetMissed(); ticker._reset();
  for (const id of PEOPLE) sessionStore.clear(id);
  flow._internals.screen1.clear(); flow._internals.ended.clear(); flow._internals.drawn.clear(); flow._internals.setTurnMs(90000);
  newPhones();
});
const alive = setInterval(() => {}, 1000); // the flow's own timers do not keep a process alive: a server does
test.after(() => { clearInterval(alive); flow._internals.setTurnMs(90000); ticker._reset(); });

test('a Telegram call that never answers holds that person for a while, never until the next restart', async () => {
  flow._internals.setTurnMs(40);
  await tile(ABDUL);
  const real = bot.sendMessage;
  let hung = 0;
  bot.sendMessage = (chat, text, o) => (String(text).startsWith('👤 Whose shop') && !hung ? ((hung += 1), never()) : real(chat, text, o));
  await share(ABDUL); // the card never comes back
  assert.equal(hung, 1);
  assert.equal(repo._internals.rows()[0].status, 'saved', 'the position was saved before it');
  await tile(ABDUL);
  await tap(ABDUL, '🗂 My saved tags (1)');
  assert.match(reads(ABDUL).join('\n'), /🗂 My saved tags · 1/);
});

test('the tick: a message that never answers stops it for a quarter of an hour, not for ever', async (t) => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '✅ Send for approval');
  repo._internals.rows(); // both admins have their cards: nothing is owed
  const real = shopTags.settleClaims;
  let hang = true;
  t.mock.method(shopTags, 'settleClaims', () => (hang ? never() : real()));
  look();
  await new Promise((r) => { setImmediate(r); });
  assert.equal((await look()).skipped, 'running');
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 16 * 60 * 1000);
  hang = false;
  assert.equal((await look()).skipped, undefined);
});

test('the card of an opened tag cannot be sent: its map does not stay alone in the chat', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '✅ Send for approval');
  const real = bot.sendMessage;
  bot.sendMessage = async (chat, text, o) => { if (String(text).includes('Which category?')) throw new Error('ETELEGRAM: 400 Bad Request'); return real(chat, text, o); };
  await tap(KRISHNA, '📍 Open to approve');
  bot.sendMessage = real;
  assert.ok(!reads(KRISHNA).includes('<map>'));
  await tap(KRISHNA, '📍 Open to approve');
  assert.deepEqual(reads(KRISHNA).filter((t) => t === '<map>').length, 1);
});

test('a marketer\'s waiting tag: no button that cannot work, and the card says who names the customer', async () => {
  await tile(BALA); await share(BALA);
  await say(BALA, 'Blue gate, Kwari');
  await tap(BALA, '✅ Send for approval');
  await tile(BALA);
  await tap(BALA, '📨 My sent tags');
  await tap(BALA, '⏳ T-0001');
  assert.match([...phones.get(BALA).values()].find((m) => m.text.startsWith('⏳ Waiting')).text, /\nAn admin names its customer, then it can be approved\.$/);
  const card = [...phones.get(BALA).values()].find((m) => m.text.startsWith('⏳ Waiting'));
  assert.deepEqual(card.rows.flat().map((b) => b.text), ['⬅ My sent tags']);
});

test('a tile tapped in a group: screen 1 goes in the person\'s own chat, and no message of the group is touched', async () => {
  await tile(ABDUL);
  const up = [...phones.get(ABDUL).keys()];
  assert.equal(up.length, 2);
  const before = bot.calls.length;
  await controller.handleCallbackQuery(bot, { id: 'g1', data: 'act:my_requests', from: { id: Number(ABDUL) }, message: { chat: { id: -1001, type: 'supergroup' }, message_id: up[1] } });
  const after = bot.calls.slice(before);
  const gone = after.filter((c) => c.method === 'deleteMessage').map((c) => [String(c.args.chatId), c.args.messageId]);
  assert.deepEqual(gone.slice(0, 2), up.map((m) => [ABDUL, m]));
  assert.ok(!gone.some(([chat]) => chat === '-1001'), JSON.stringify(gone));
  assert.deepEqual(reads(ABDUL), []);
  await share(ABDUL);
  assert.equal(repo._internals.rows().filter((r) => r.status === 'saved').length, 0, 'the tile was left');
});

test('the tagger looks for the customer while an admin names it: the tag is shown, not a list that only refuses', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate'); await tap(ABDUL, '✅ Send for approval');
  await tile(ABDUL); await tap(ABDUL, '📨 My sent tags'); await tap(ABDUL, '👤 Name T-0001');
  await tap(ABDUL, '👤 Name the customer');
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '👤 Name the customer'); await tap(KRISHNA, 'Bello Fabrics');
  await say(ABDUL, 'limited');
  const card = [...phones.get(ABDUL).values()].at(-1);
  assert.match(card.text, /^⏳ Waiting for an admin · T-0001\n👤 Bello Fabrics\nTyped at the shop: "Blue gate"\n/);
  assert.ok(!card.rows.flat().some((b) => /Limited/.test(b.text)));
  await say(ABDUL, 'limited'); // the search is over: the line is the bot's own again
  assert.equal([...phones.get(ABDUL).values()].filter((m) => m.text.startsWith('⏳ Waiting for an admin')).length, 1);
});

test('a marketer types a shop nobody has on the list: 🆕 Add Prospect is offered; a name that is on it: an admin names it', async () => {
  await tile(BALA); await share(BALA); await say(BALA, 'Blue gate, Kwari'); await tap(BALA, '✅ Send for approval');
  assert.ok(reads(BALA).includes('🆕 "Blue gate, Kwari" is not on the customer list yet.\nAdd it as a prospect. Once an admin has approved that, an admin names the customer on T-0001.'));
  const before = phones.get(BALA).size;
  await tap(BALA, '🏪 Tag another shop'); await share(BALA); await say(BALA, 'bello fabrics'); await tap(BALA, '✅ Send for approval');
  assert.ok(reads(BALA).includes('👤 "bello fabrics" is on the customer list already. An admin names it on T-0002.'));
  assert.equal(reads(BALA).filter((x) => x.startsWith('🆕 "')).length, 1);
  assert.ok(before > 0);
});

test('a second position: within two minutes it is the same shop, later it was not taken', async (t) => {
  await tile(ABDUL); await share(ABDUL);
  await share(ABDUL);
  assert.ok(reads(ABDUL).includes('📍 Your position is saved already (T-0001).'));
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 3 * 60 * 1000);
  await share(ABDUL);
  assert.ok(reads(ABDUL).includes('📍 That position was not used. Open 🏪 Tag a Shop or 📍 Mark Attendance first, then share.'));
  assert.equal(repo._internals.rows().length, 1);
});

test('an employee whose store has no customer yet is not told to tap one', async () => {
  fake._store.get('Customers').splice(1, 2, customer('c9', 'Okoro Clothing').map((v, i) => (i === 13 ? 'Lagos' : v)));
  src('repositories/customersRepository').invalidateCache();
  await tile('4444'); await share('4444');
  assert.ok(reads('4444').includes('👤 Whose shop is this?\nNo customer is listed for your store yet.'));
  assert.deepEqual(labels('4444'), ['🆕 New customer', '⏳ Add customer later', '🗑 Delete', '🏠 Menu']);
});

test('a long name is shortened in the lists; the number, the day and the age stay', async () => {
  await tile(ABDUL); await share(ABDUL); await say(ABDUL, 'limited'); await tap(ABDUL, labels(ABDUL)[0]);
  await tile(ABDUL);
  await tap(ABDUL, '🗂 My saved tags (1)');
  const saved = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('🗂 My saved')).rows[0][0].text;
  assert.match(saved, /^T-0001 · Alhaji Bello .*… · \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}$/);
  assert.ok([...saved].length <= 58, saved);
  await tap(ABDUL, '✅ Send all (1)');
  await press(KRISHNA, 'tgs:wl', 901);
  const waits = [...phones.get(KRISHNA).values()].find((m) => m.text.startsWith('⏳ Shop tags waiting')).rows[0][0].text;
  assert.match(waits, /^T-0001 · Abdul · Alhaji Bello .*… · 0 min$/);
  assert.ok([...waits].length <= 58, waits);
});

test('a claim that could not be given back is settled by the next tick, and the admins are told then', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics');
  const real = bot.sendMessage;
  bot.sendMessage = async (chat, text, o) => { if (PEOPLE.slice(3).includes(String(chat))) throw new Error('ETELEGRAM: 502 Bad Gateway'); return real(chat, text, o); };
  repo._internals.failNext('not_saved', { op: 'releaseAdminsTold' });
  await tap(ABDUL, '✅ Send for approval'); // nobody is reached, and the mark cannot be taken back
  bot.sendMessage = real;
  assert.deepEqual([...shopTags._internals.unsure.admins], [1]);
  repo._internals.age(1, 'sent_at', 5 * 60 * 1000);
  await look();
  assert.deepEqual([reads(KRISHNA).length, reads(MUSA).length, shopTags._internals.unsure.admins.size], [1, 1, 0]);
});

const SHARE_AGAIN = '👇 Tap the button to share the position again.';
/** A saved tag on its check card, its position too rough, 📡 Share again tapped. */
async function shareAgain() {
  await tile(ABDUL);
  await controller.handleLocationMessage(bot, { message_id: 7000 + (n += 1), date: Math.floor(Date.now() / 1000), from: { id: Number(ABDUL) }, chat: { id: Number(ABDUL), type: 'private' },
    location: { latitude: 12.3, longitude: 8.7, horizontal_accuracy: 400 } });
  await tap(ABDUL, 'Bello Fabrics');
  await tap(ABDUL, '📡 Share again');
  assert.ok(reads(ABDUL).includes(SHARE_AGAIN));
}
const keyboards = (uid) => bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === uid && c.args.opts && c.args.opts.reply_markup)
  .map((c) => c.args.opts.reply_markup).filter((m) => m.keyboard || m.remove_keyboard).map((m) => (m.keyboard ? 'share button' : 'button gone'));

for (const [what, data] of [['another tile', 'act:my_requests'], ['📍 Mark Attendance', 'act:mark_attendance']]) {
  test(`📡 Share again and then ${what}: the line and its button go, and the next position moves no tag`, async () => {
    await shareAgain();
    await press(ABDUL, data, 501);
    assert.ok(!reads(ABDUL).includes(SHARE_AGAIN));
    assert.equal(keyboards(ABDUL).at(-1), 'button gone');
    await share(ABDUL);
    const row = repo._internals.rows()[0];
    assert.deepEqual([row.lat, row.lng, row.status, row.await_position_at], [12.3, 8.7, 'saved', null]);
    assert.ok(!reads(ABDUL).some((x) => x.startsWith('📍 New position saved')));
  });
}

/** The end of a wait stays on its way until `release`: a database that answers late. */
function slowEnd() {
  const real = repo.endWait;
  let release;
  const gate = new Promise((r) => { release = r; });
  repo.endWait = async (...a) => { await gate; return real(...a); };
  return { release, back: () => { repo.endWait = real; } };
}
const moment = () => new Promise((r) => { setTimeout(r, 20); });

test('the end of a wait that is slow never falls on the wait opened after it: the tile, and 📡 Share again', async () => {
  let slow = slowEnd();
  try {
    await tile(ABDUL);
    await press(ABDUL, 'act:my_requests', 501); // on to another tile: the end is on its way
    const again = tile(ABDUL); // and back at once
    await moment(); slow.release(); await again;
  } finally { slow.back(); }
  await share(ABDUL);
  assert.deepEqual(repo._internals.rows().map((r) => [r.id, r.status, r.lat]), [[1, 'saved', 12.345678]], 'the position is taken');

  repo._internals.reset(); flow._internals.screen1.clear(); newPhones();
  await shareAgain(); await tap(ABDUL, '✏️ Name this place'); await tap(ABDUL, '⬅ Back'); // the check card, no wait
  slow = slowEnd();
  try {
    await press(ABDUL, 'act:mark_attendance', 501);
    const again = tap(ABDUL, '📡 Share again');
    await moment(); slow.release(); await again;
  } finally { slow.back(); }
  await share(ABDUL);
  assert.deepEqual(repo._internals.rows().map((r) => [r.id, r.status, r.lat]), [[1, 'saved', 12.345678]], 'the tag has its new position');
});

/** That call stays on its way until the returned function is called. `only` = the calls that are held. */
function held(where, name, only = () => true) {
  const real = where[name];
  let go;
  const gate = new Promise((r) => { go = r; });
  where[name] = async (...a) => { if (only(...a)) await gate; return real.apply(where, a); };
  return () => { where[name] = real; go(); };
}

for (const [what, hold] of [
  ['while the tag is being read', () => held(repo, 'get')],
  ['while its wait is being written', () => held(repo, 'armPosition')],
  ['while its line is on the way', () => held(bot, 'sendMessage', (chat, text) => text === SHARE_AGAIN)],
]) {
  test(`📍 Mark Attendance is tapped after 📡 Share again, ${what}: the later tap wins, and the tag keeps its position`, async () => {
    await shareAgain(); await tap(ABDUL, '✏️ Name this place'); await tap(ABDUL, '⬅ Back'); // the check card, no wait
    const go = hold();
    const again = tap(ABDUL, '📡 Share again');
    await moment();
    await press(ABDUL, 'act:mark_attendance', 501);
    go(); await again;
    assert.ok(!reads(ABDUL).includes(SHARE_AGAIN), reads(ABDUL).join(' | '));
    assert.equal(sessionStore.get(ABDUL).type, 'attendance_flow');
    await share(ABDUL);
    const row = repo._internals.rows()[0];
    assert.deepEqual([row.lat, row.lng, row.await_position_at], [12.3, 8.7, null]);
  });
}

for (const [where, op, open] of [
  ['"Whose shop is this?"', 'get', async () => { await tile(ABDUL); await share(ABDUL); }],
  ['the tile', 'endWait', () => tile(ABDUL)],
  ['the tile, after a restart', 'endWait', async () => { await tile(ABDUL); flow._internals.screen1.clear(); }],
]) {
  test(`🏠 Menu on ${where} does not wait for a database that does not answer`, async (t) => {
    flow._internals.setMenuMs(30);
    await open();
    const go = held(repo, op);
    t.after(() => { go(); flow._internals.setMenuMs(1500); });
    const menu = await Promise.race([tap(ABDUL, '🏠 Menu').then(() => 'the menu'), new Promise((r) => { setTimeout(r, 2000, 'nothing'); })]);
    assert.equal(menu, 'the menu');
    assert.ok(reads(ABDUL).some((x) => x.startsWith('👋 Hi ')), reads(ABDUL).join(' | '));
  });
}

for (const [when, hold] of [['before its card came', () => held(repo, 'get')], ['while its card was on the way', () => held(bot, 'editMessageText', (text) => text.startsWith('🏪 Check'))], ['right after its card', () => () => {}]]) {
  test(`a saved tag is tapped in the list and then the list's 🏠 Menu, ${when}: that message is the menu's, and the tag opened later takes nothing down`, async () => {
    await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '➕ Save this, tag another');
    await tap(ABDUL, '🗂 My saved tags (1)');
    const list = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('🗂 My saved tags · 1'));
    const go = hold();
    const row = press(ABDUL, 'tgs:o:1', list.id);
    await moment();
    await press(ABDUL, 'act:__back__', list.id);
    go(); await row;
    if (when !== 'right after its card') assert.equal(repo._internals.rows()[0].ui.card || null, null, 'nor does the record say that the tag stands there');
    await bot.editMessageText('👋 the menu', { chat_id: ABDUL, message_id: list.id }); // its edit lands last
    await tile(ABDUL); await tap(ABDUL, '🗂 My saved tags (1)');
    const again = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('🗂 My saved tags · 1'));
    await press(ABDUL, 'tgs:o:1', again.id);
    assert.equal(reads(ABDUL).filter((x) => x.startsWith('🏪 Check and send')).length, 1);
    assert.ok(phones.get(ABDUL).has(list.id), 'the menu stands');
  });
}

test('a saved tag with no customer yet is tapped in the list and then the list\'s 🏠 Menu: what is typed is no search, and the record knows no card there', async () => {
  await tile(ABDUL); await share(ABDUL); await tile(ABDUL); await tap(ABDUL, '🗂 My saved tags (1)');
  const list = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('🗂 My saved tags · 1'));
  const go = held(repo, 'placeCounts');
  const row = press(ABDUL, 'tgs:o:1', list.id);
  await moment();
  await press(ABDUL, 'act:__back__', list.id);
  go(); await row;
  assert.deepEqual([sessionStore.get(ABDUL), repo._internals.rows()[0].ui.card || null], [null, null]);
  await say(ABDUL, 'bello');
  assert.ok(!reads(ABDUL).some((x) => x.includes('🔎 "bello"')), reads(ABDUL).join(' | '));
});

test('🆕 New customer is tapped and then 📍 Mark Attendance: attendance stays open', async () => {
  await tile(ABDUL); await share(ABDUL);
  const go = held(repo, 'get');
  const asked = tap(ABDUL, '🆕 New customer');
  await moment();
  await press(ABDUL, 'act:mark_attendance', 501);
  go(); await asked;
  assert.equal((sessionStore.get(ABDUL) || {}).type, 'attendance_flow');
});

for (const [what, op, before, after] of [
  ['a tick', 'toggleHint', async () => {}, '☐ Chinos'],
  ['🧹 No name', 'setPlaceName', async () => { await tap(ABDUL, '✏️ Name this place'); await say(ABDUL, 'Kwari shop'); await tap(ABDUL, '✏️ Name this place'); }, '🧹 No name'],
]) {
  test(`${what} whose answer was lost and that never arrived is never called done`, async (t) => {
    await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics');
    await before();
    const real = { [op]: repo[op], get: repo.get };
    t.after(() => Object.assign(repo, real));
    const kept = async () => { const tag = await real.get.call(repo, 1); return [tag.hint, tag.placeName, tag.rev]; };
    const was = await kept();
    const fails = (kind) => async () => { throw new repo.ShopTagError(kind); };
    repo[op] = async () => { repo.get = fails('read_failed'); throw new repo.ShopTagError('unknown'); }; // it never arrived, and then nothing can be asked
    await tap(ABDUL, after);
    assert.deepEqual(await kept(), was);
    const said = reads(ABDUL).join(' | ');
    assert.ok(!/That is done/.test(said) && /It could not be checked just now whether that was saved/.test(said), said);
    Object.assign(repo, real);
    // and with an answer: the card shows what is stored, no more
    repo._internals.failNext('unknown', { op, landed: false });
    await tap(ABDUL, after);
    const card = [...phones.get(ABDUL).values()].reverse().find((m) => m.text.startsWith('🏪 Check and send') || m.text.startsWith('✏️ Name this place'));
    assert.deepEqual([await kept(), card.text.includes('📍 Kwari shop') || card.rows.flat().some((b) => b.text === after)], [was, true], card.text);
  });
}

test('🏠 Menu under an older card of a tag does not make the tag forget its newer one', async () => {
  await tile(ABDUL); await share(ABDUL);
  const older = [...phones.get(ABDUL).values()].at(-1);
  await repo.setUi(1, { card: 9999 }); // the newer card
  await press(ABDUL, chipOf(older, '🏠 Menu'), older.id);
  assert.equal(repo._internals.rows()[0].ui.card, 9999);
});

test('the tile opened in the evening, a restart, and the share next morning: the person is told that it was not used', async () => {
  await tile(ABDUL);
  flow._internals.screen1.clear(); flow._internals.drawn.clear();
  repo._internals.age(1, 'tagged_at', 13 * 3600 * 1000);
  await share(ABDUL);
  assert.ok(reads(ABDUL).at(-1).startsWith('📍 That position was not used.'), reads(ABDUL).join(' | '));
  assert.deepEqual(repo._internals.rows().map((r) => [r.status, r.lat]), [['open', null]]);
});

test('the end of a wait that did not get through is done before the next position is looked at', async () => {
  await tile(ABDUL);
  repo._internals.failNext('not_saved', { op: 'endWait' });
  await press(ABDUL, 'act:my_requests', 501);
  await moment();
  const wait = () => repo._internals.rows().map((r) => [r.status, r.ui.left === true]);
  assert.deepEqual(wait(), [['open', false]], 'the database still waits');
  await share(ABDUL); // meant for something else
  assert.deepEqual(wait(), [['open', true]], 'the wait is ended, and no tag was made of it');
});

test('another screen opened while the customer list is still being read: its work stays, and the card is for tapping', async (t) => {
  const real = shopTags.customerList;
  let release;
  const gate = new Promise((r) => { release = r; });
  t.mock.method(shopTags, 'customerList', async (...a) => { await gate; return real(...a); });
  await tile(ABDUL);
  const sharing = share(ABDUL);
  await moment();
  sessionStore.set(ABDUL, { type: 'supply_req_flow', step: 'warehouse', cart: ['801'] }); // 🛒 was tapped meanwhile
  release(); await sharing;
  assert.equal(reads(ABDUL).at(-1), '👤 Whose shop is this?\nTap the customer.');
  assert.deepEqual([sessionStore.get(ABDUL).type, sessionStore.get(ABDUL).cart], ['supply_req_flow', ['801']]);
  // …and when it opens in the very moment the card is being sent
  await tap(ABDUL, 'Bello Fabrics'); sessionStore.clear(ABDUL);
  const edit = bot.editMessageText;
  bot.editMessageText = async (text, o) => { if (/^👤 Whose shop/.test(text)) sessionStore.set(ABDUL, { type: 'supply_req_flow', step: 'warehouse', cart: ['802'] }); return edit(text, o); };
  await tap(ABDUL, '⬅ Change customer');
  bot.editMessageText = edit;
  assert.deepEqual(sessionStore.get(ABDUL).cart, ['802']);
});

const sessionJanitor = src('services/sessionJanitor');
/** Open a saved tag again the long way: the tile, 🗂 My saved tags, its row. */
async function reopen(uid, tag) {
  await press(uid, 'act:tag_shop', 600 + (n += 1)); // from a menu drawn since
  const find = (part) => [...phones.get(uid).values()].reverse().flatMap((m) => m.rows.flat()).find((b) => b.text.includes(part)).text;
  await tap(uid, find('🗂 My saved tags'));
  await tap(uid, find(tag));
}
for (const [what, go] of [
  ['opened again', async () => { await reopen(ABDUL, 'T-0001'); await tap(ABDUL, '✅ Send for approval'); }],
  ['sent with ✅ Send all', async () => { await press(ABDUL, 'act:tag_shop', 600 + (n += 1)); await tap(ABDUL, '✅ Send all (1)'); }],
]) test(`two rows of 🗂 My saved tags are tapped before the first card came, and the other one is ${what}: the receipt of the first stays`, async () => {
  for (const shop of ['Blue gate', 'Red gate']) { await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, shop); await tap(ABDUL, '➕ Save this, tag another'); }
  await tap(ABDUL, '🗂 My saved tags (2)');
  const list = [...phones.get(ABDUL).values()].at(-1);
  const [first, second] = ['T-0001', 'T-0002'].map((t) => list.rows.flat().find((b) => b.text.includes(t)).callback_data);
  await Promise.all([press(ABDUL, first, list.id), press(ABDUL, second, list.id)]);
  assert.deepEqual(repo._internals.rows().filter((r) => r.status === 'saved').map((r) => r.ui.card), [list.id, list.id], 'both hold the same number');
  await tap(ABDUL, '✅ Send for approval');
  await go();
  assert.deepEqual(repo._internals.rows().filter((r) => r.status !== 'open').map((r) => r.status), ['waiting', 'waiting']);
  assert.match(phones.get(ABDUL).get(list.id).text, /^📨 Sent for approval · T-0002/);
});

for (const [what, prompt] of [['✏️ Name this place', '✏️ Name this place · T-0001'], ['🆕 New customer', '🆕 New customer · T-0001']]) {
  test(`a saved tag stands at ${what} and is opened again from the list: that older card goes too`, async () => {
    await tile(ABDUL); await share(ABDUL);
    if (what.startsWith('✏️')) await tap(ABDUL, 'Bello Fabrics');
    await tap(ABDUL, what);
    assert.ok(reads(ABDUL).some((x) => x.startsWith(prompt)));
    await reopen(ABDUL, 'T-0001');
    assert.ok(!reads(ABDUL).some((x) => x.startsWith(prompt)), reads(ABDUL).join(' | '));
  });
}

for (const [what, op, toCard] of [
  ['a saved tag\'s card', 'setUi', () => share(ABDUL)],
  ['the tile\'s own card', 'endWait', () => {}],
]) {
  test(`🏠 Menu on ${what} while the database refuses once: the menu is not taken down later as that card`, async () => {
    await tile(ABDUL); await toCard();
    const at = [...phones.get(ABDUL).values()].reverse().find((m) => m.rows.flat().some((b) => b.text === '🏠 Menu')).id;
    repo._internals.failNext('not_saved', { op });
    await tap(ABDUL, '🏠 Menu');
    assert.match(phones.get(ABDUL).get(at).text, /What would you like to do\?/);
    if (op === 'setUi') await reopen(ABDUL, 'T-0001'); else await press(ABDUL, 'act:tag_shop', 600 + (n += 1));
    assert.ok(phones.get(ABDUL).has(at), 'the menu still stands');
    assert.match(phones.get(ABDUL).get(at).text, /What would you like to do\?/);
  });
}

/** Another screen of the bot whose half hour ended seconds ago: the minutely look has not seen it yet. */
async function ranOut(uid, session) { sessionStore.set(uid, { type: 'supply_req_flow', step: 'design', ...session, ttlMs: 1 }); await new Promise((r) => { setTimeout(r, 5); }); }
const deleted = (uid) => bot.calls.filter((c) => c.method === 'deleteMessage' && String(c.args.chatId) === uid).map((c) => c.args.messageId);

test('a tile tapped on the card of a screen that ran out a moment ago: what is drawn there stays', async (t) => {
  sessionJanitor.start(bot);
  try {
    for (const [uid, data, head] of [[ABDUL, 'act:my_requests', '📨'], [KRISHNA, 'act:approvals_inbox', '🛂'], [ABDUL, 'act:tag_shop', '🏪 Tag a shop'], [KRISHNA, 'tgs:wl', '⏳ Shop tags waiting']]) {
      bot.calls.length = 0; dead.clear();
      for (const u of PEOPLE) sessionStore.clear(u);
      await ranOut(uid, { flowMessageId: 500, previewMessageId: 499 });
      await press(uid, data, 500);
      const at = Date.now();
      const later = t.mock.method(Date, 'now', () => at + 61 * 60 * 1000); // its time of grace is over too
      if (data.startsWith('tgs:') || data === 'act:tag_shop') await sessionJanitor.tick(bot);
      later.mock.restore();
      assert.ok(phones.get(uid).get(500).text.includes(head), `${data}: ${phones.get(uid).get(500).text}`);
      assert.ok(!deleted(uid).includes(500), `${data}: the card is not taken down as the old screen's`);
      if (data === 'act:tag_shop') assert.ok(deleted(uid).includes(499), 'its picture goes, as when the screen was still open');
    }
  } finally { sessionJanitor.stop(); }
});

test('a saved tag opened again from the list: one card of it stands, so none can send it under an older name', async () => {
  await tile(ABDUL); await share(ABDUL);
  const first = [...phones.get(ABDUL).keys()].at(-1);
  await reopen(ABDUL, 'T-0001');
  assert.deepEqual([phones.get(ABDUL).has(first), reads(ABDUL).filter((x) => x.startsWith('👤 Whose shop')).length], [false, 1]);
  await tap(ABDUL, 'Bello Fabrics');
  const older = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('🏪 Check and send')).id;
  await reopen(ABDUL, 'T-0001');
  const cardsOf = () => [...phones.get(ABDUL).values()].filter((m) => m.text.startsWith('🏪 Check and send · T-0001'));
  assert.equal(cardsOf().length, 1);
  assert.ok(!phones.get(ABDUL).has(older));
  await tap(ABDUL, '⬅ Change customer'); await tap(ABDUL, [...phones.get(ABDUL).values()].flatMap((m) => m.rows.flat()).find((b) => b.text.startsWith('Alhaji')).text);
  assert.deepEqual(cardsOf().map((m) => m.text.split('\n')[1]), [`👤 ${LONG}`]);
  // the customer list is a card of the tag too
  await tap(ABDUL, '⬅ Change customer');
  const who = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('👤 Whose shop')).id;
  await reopen(ABDUL, 'T-0001');
  assert.ok(!phones.get(ABDUL).has(who));
  assert.equal(cardsOf().length, 1);
});

test('the database stops answering right after it saved: the person is told it is done, never that tagging is not available', async (t) => {
  let gone = false; let after = null; // the call that saves, and after which nothing answers
  const { get } = repo;
  t.mock.method(repo, 'get', async (...a) => { if (gone) throw new repo.ShopTagError('read_failed', { down: true }); return get(...a); });
  for (const op of ['takePosition', 'setCustomer', 'send', 'approve']) {
    const real = repo[op];
    t.mock.method(repo, op, async (...a) => { const out = await real(...a); if (op === after) gone = true; return out; });
  }
  const DONE = '⚠️ That is done, but the screen could not be drawn. Open 🏪 Tag a Shop again.';
  const lost = async (uid, op, step, words = DONE) => { after = op; await step(); assert.equal(reads(uid).at(-1), words, op); gone = false; after = null; };
  await tile(ABDUL);
  await lost(ABDUL, 'takePosition', () => share(ABDUL));
  await reopen(ABDUL, 'T-0001');
  await lost(ABDUL, 'setCustomer', () => tap(ABDUL, 'Bello Fabrics'));
  await reopen(ABDUL, 'T-0001');
  await lost(ABDUL, 'send', () => tap(ABDUL, '✅ Send for approval'));
  assert.equal(repo._internals.rows()[0].status, 'waiting');
  repo._internals.age(1, 'sent_at', 5 * 60 * 1000);
  await look(); // the admins are told by the next look
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '☐ TR');
  await lost(KRISHNA, 'approve', () => tap(KRISHNA, '✅ Approve under TR'), DONE.replace('🏪 Tag a Shop', '⏳ Waiting tags'));
  assert.equal(repo._internals.rows()[0].status, 'approved');
});

test('screen 1 drawn on a message too old to be deleted: once the position is shared it says it is closed, with no button', async () => {
  const { deleteMessage } = bot;
  bot.deleteMessage = async (c, id) => { if (id === 500) throw new Error("ETELEGRAM: 400 Bad Request: message can't be deleted for everyone"); return deleteMessage(c, id); };
  await tile(ABDUL); await share(ABDUL);
  assert.deepEqual([phones.get(ABDUL).get(500).text, phones.get(ABDUL).get(500).rows], ['🏪 This card is closed.', []]);
});

/* ── two admins in the same seconds ── */

/** Tags sent and waiting, each with its customer (or its typed name). */
async function sentTags(...names) {
  for (const name of names) {
    await tile(ABDUL); await share(ABDUL);
    if (name === 'Blue gate') { await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, name); } else await tap(ABDUL, name);
    await tap(ABDUL, '✅ Send for approval');
  }
}
/** Telegram is slow with the edits `which` names, until `go()`. */
function slowEdits(which) {
  const { editMessageText } = bot;
  let go; const gate = new Promise((r) => { go = r; });
  bot.editMessageText = async (text, o) => { if (which(text, o)) await gate; return editMessageText(text, o); };
  return () => { go(); bot.editMessageText = editMessageText; };
}
const openedCard = (uid, tag) => [...phones.get(uid).values()].reverse().find((m) => m.text.startsWith(`🏪 ${tag} · `)); // the newest: the notice stands above it
const chips = (m) => m.rows.flat().map((b) => b.text);

test('an admin went on from a decided card to ⏳ Waiting tags while its clean-up was still on its way: the list stays a list', async () => {
  await sentTags('Bello Fabrics', 'Blue gate');
  const notice = [...phones.get(MUSA).values()].find((m) => m.text.includes('T-0001')).id;
  for (const a of [KRISHNA, MUSA]) await tap(a, '📍 Open to approve'); // the newest notice: T-0002
  for (const a of [KRISHNA, MUSA]) await press(a, 'tgs:ao:1', [...phones.get(a).values()].find((m) => m.text.startsWith('🏪 Shop tag to approve · T-0001')).id);
  await tap(KRISHNA, '☐ TR');
  const go = slowEdits((text, o) => String(o.chat_id) === MUSA && o.message_id === notice && text.includes('Approved by Krishna'));
  const approving = tap(KRISHNA, '✅ Approve under TR');
  await moment();
  await press(MUSA, `tgs:av:1:1:${repo._internals.rows()[0].rev}`, openedCard(MUSA, 'T-0001').id);
  assert.match(openedCard(MUSA, 'T-0001').text, /\n✅ Approved by Krishna · TR · /);
  await press(MUSA, chipOf(openedCard(MUSA, 'T-0001'), '⬅ Waiting tags'), openedCard(MUSA, 'T-0001').id);
  go(); await approving;
  const list = [...phones.get(MUSA).values()].at(-1);
  assert.match(list.text, /^⏳ Shop tags waiting · 1\n/);
  assert.ok(chips(list).some((x) => x.startsWith('T-0002 · ')), chips(list).join(' | '));
});

test('an admin\'s tap is drawn after another admin decided and closed his card: the card says who decided, with no category left', async () => {
  await sentTags('Bello Fabrics');
  for (const a of [KRISHNA, MUSA]) await tap(a, '📍 Open to approve');
  const go = slowEdits((text, o) => String(o.chat_id) === MUSA && JSON.stringify(o.reply_markup).includes('✅ Approve under'));
  const ticking = tap(MUSA, '☐ TR');
  await moment();
  await tap(KRISHNA, '☐ TR'); await tap(KRISHNA, '✅ Approve under TR');
  go(); await ticking;
  const card = openedCard(MUSA, 'T-0001');
  assert.match(card.text, /\n✅ Approved by Krishna · TR · /);
  assert.deepEqual(chips(card), ['⬅ Waiting tags']);
});

for (const [what, act, sent] of [
  ['tapped', () => tap(MUSA, '👤 Change customer'), 'editMessageText'],
  ['searched in', async () => { await tap(MUSA, '👤 Change customer'); return () => say(MUSA, 'danjuma'); }, 'sendMessage'],
  ['left with a typed cancel', async () => { await tap(MUSA, '👤 Change customer'); return () => say(MUSA, 'cancel'); }, 'sendMessage'],
]) {
  test(`👤 Change customer is ${what} in the second another admin approves: the card says who decided, and nothing typed is taken for it`, async () => {
    await sentTags('Bello Fabrics');
    for (const a of [KRISHNA, MUSA]) await tap(a, '📍 Open to approve');
    await tap(KRISHNA, '☐ TR');
    const then = sent === 'sendMessage' ? await act() : act;
    const real = bot[sent];
    let go;
    const slow = new Promise((r) => { go = r; });
    bot[sent] = async (...a) => {
      const chat = sent === 'sendMessage' ? String(a[0]) : String((a[1] || {}).chat_id);
      if (chat === MUSA && /Bello Fabrics/.test(a[sent === 'sendMessage' ? 1 : 0])) { bot[sent] = real; await slow; }
      return real(...a);
    };
    const drawing = then();
    await moment();
    await tap(KRISHNA, '✅ Approve under TR');
    go(); await drawing;
    const live = [...phones.get(MUSA).values()].filter((m) => m.rows.flat().length);
    assert.deepEqual(live.map((m) => [m.text.split('\n')[1].replace(/ · \d.*$/, ''), chips(m)]), [['✅ Approved by Krishna · TR', ['⬅ Waiting tags']]]);
    assert.equal(sessionStore.peek(MUSA), null, 'no typed step is left');
  });
}

test('a tag is approved while the notices are redrawn after its customer was named: no notice asks for approval again', async () => {
  await sentTags('Blue gate');
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '👤 Name the customer');
  const go = slowEdits((text, o) => String(o.chat_id) === KRISHNA && text.startsWith('🏪 Shop tag to approve'));
  const naming = tap(KRISHNA, 'Bello Fabrics');
  await moment();
  await tap(MUSA, '📍 Open to approve'); await tap(MUSA, '☐ TR'); await tap(MUSA, '✅ Approve under TR');
  go(); await naming;
  for (const a of [KRISHNA, MUSA]) {
    assert.deepEqual(reads(a).filter((x) => x.startsWith('🏪 Shop tag to approve')), [], a);
    assert.ok(![...phones.get(a).values()].some((m) => chips(m).some((x) => x.includes('Open to approve') || x.startsWith('☐'))), a);
  }
  assert.deepEqual(repo._internals.rows()[0].admin_cards, []);
});

for (const [what, first] of [
  ['its card was refused the first time', () => { const { sendMessage } = bot; bot.sendMessage = async (c, text, o) => { if (String(text).includes('Which category?')) { bot.sendMessage = sendMessage; throw new Error('EFATAL: socket hang up'); } return sendMessage(c, text, o); }; }],
  ['the answer of its record was lost', () => repo._internals.failNext('unknown', { op: 'addAdminCard', landed: true })],
  ['its record was refused', () => repo._internals.failNext('not_saved', { op: 'addAdminCard' })],
]) {
  test(`a map went out and was taken back, because ${what}: with no map on the phone ❌ Reject and ⬅ Back offer no category either`, async () => {
    await sentTags('Bello Fabrics');
    first();
    await tap(KRISHNA, '📍 Open to approve');
    assert.ok(!reads(KRISHNA).includes('<map>'));
    if (!openedCard(KRISHNA, 'T-0001')) { // opened again, and the map is refused
      const { sendLocation } = bot;
      bot.sendLocation = async () => { bot.sendLocation = sendLocation; throw new Error('EFATAL: socket hang up'); };
      await tap(KRISHNA, '📍 Open to approve');
    }
    await look(); // what could not be put on record is now: never a map that is gone
    await tap(KRISHNA, '❌ Reject'); await tap(KRISHNA, '⬅ Back');
    assert.deepEqual(chips(openedCard(KRISHNA, 'T-0001')), ['❌ Reject', '⬅ Waiting tags']);
  });
}

test('an old tag\'s question, and another admin changes its customer: ⬅ Back shows the new customer with nothing ticked, and says so', async (t) => {
  await sentTags('Bello Fabrics');
  repo._internals.age(1, 'sent_at', 20 * 24 * 3600 * 1000);
  t.mock.method(src('services/oldRequestGate'), 'limitDays', async () => 14);
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '☐ TR'); await tap(KRISHNA, '✅ Approve under TR');
  assert.match(reads(KRISHNA).at(-1), /^⚠️ This tag has waited \d+ days\n/);
  await tap(MUSA, '📍 Open to approve'); await tap(MUSA, '👤 Change customer');
  await tap(MUSA, [...phones.get(MUSA).values()].flatMap(chips).find((x) => x.startsWith('Alhaji')));
  await tap(KRISHNA, '⬅ Back');
  assert.ok(chips(openedCard(KRISHNA, 'T-0001')).includes('☐ TR'));
  assert.ok(bot.calls.some((c) => c.method === 'answerCallbackQuery' && (c.args.opts || {}).text === 'This tag changed since the card was drawn. Check it again.'));
});

test('a notice that could not be closed is tapped, and Telegram answers with a new message: the notice stays on record, and the next look closes it', async () => {
  await sentTags('Bello Fabrics');
  const notice = [...phones.get(MUSA).keys()][0];
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '☐ TR');
  const { editMessageText } = bot;
  bot.editMessageText = async (text, o) => { if (o.message_id === notice && String(o.chat_id) === MUSA) throw new Error('EFATAL: socket hang up'); return editMessageText(text, o); };
  await tap(KRISHNA, '✅ Approve under TR');
  await tap(MUSA, '📍 Open to approve');
  bot.editMessageText = editMessageText;
  assert.ok(chips(phones.get(MUSA).get(notice)).includes('📍 Open to approve'));
  repo._internals.age(1, 'decided_at', 5 * 60 * 1000);
  await look();
  assert.match(phones.get(MUSA).get(notice).text, /\n✅ Approved by Krishna · TR · /);
});

for (const [what, when] of [['the card of a new tag', 'notice'], ['an opened card', 'opened']]) {
  test(`${what} could not be put on record when it was sent: another admin's decision closes it all the same, at the next look`, async () => {
    if (when === 'notice') repo._internals.failNext('not_saved', { op: 'addAdminCard' });
    await sentTags('Bello Fabrics'); // the first card goes to Krishna
    if (when === 'opened') {
      const { addAdminCard } = repo;
      repo.addAdminCard = async (id, c) => { if (c.k === 'o') { repo.addAdminCard = addAdminCard; throw new repo.ShopTagError('not_saved', { down: true }); } return addAdminCard(id, c); };
      await tap(KRISHNA, '📍 Open to approve');
      assert.equal(repo.addAdminCard, addAdminCard, 'the record was refused once');
    }
    await tap(MUSA, '📍 Open to approve'); await tap(MUSA, '☐ TR'); await tap(MUSA, '✅ Approve under TR');
    const live = () => [...phones.get(KRISHNA).values()].filter((m) => chips(m).some((x) => x === '📍 Open to approve' || x.startsWith('☐'))).length;
    assert.equal(live(), 1, 'nobody knew of it');
    repo._internals.failNext('not_saved', { op: 'addAdminCard' }); // and it is refused once more
    await look();
    assert.equal(live(), 1);
    await look();
    assert.equal(live(), 0);
    assert.ok(reads(KRISHNA).some((x) => x.includes('✅ Approved by Musa · TR')));
    assert.deepEqual(repo._internals.rows()[0].admin_cards, []);
  });
}

test('⬅ Waiting tags on an opened card too old to be deleted: the card keeps its words and has no button left', async () => {
  await sentTags('Bello Fabrics');
  await tap(KRISHNA, '📍 Open to approve');
  const card = openedCard(KRISHNA, 'T-0001').id;
  const { deleteMessage } = bot; const edited = [];
  bot.deleteMessage = async (c, id) => { if (id === card) throw new Error("ETELEGRAM: 400 Bad Request: message can't be deleted for everyone"); return deleteMessage(c, id); };
  const { editMessageReplyMarkup } = bot;
  bot.editMessageReplyMarkup = async (rm, o) => { edited.push([o.message_id, rm.inline_keyboard.length]); return editMessageReplyMarkup(rm, o); };
  await tap(KRISHNA, '⬅ Waiting tags');
  assert.deepEqual(edited, [[card, 0]]);
  assert.match(reads(KRISHNA).at(-1), /^⏳ Shop tags waiting · 1/);
  // Telegram does neither just then: the card's buttons still work at the next tap
  await press(KRISHNA, 'tgs:ao:1', [...phones.get(KRISHNA).keys()].at(-1));
  const again = openedCard(KRISHNA, 'T-0001');
  for (const call of ['deleteMessage', 'editMessageReplyMarkup']) bot[call] = async () => { throw new Error('EFATAL: socket hang up'); };
  const lists = () => reads(KRISHNA).filter((x) => x.startsWith('⏳ Shop tags waiting')).length;
  const before = lists();
  for (const k of [1, 2]) { await press(KRISHNA, chipOf(again, '⬅ Waiting tags'), again.id); assert.equal(lists(), before + k); }
});

test('a map that could not be taken back stays on record: the decision takes it down', async () => {
  await sentTags('Bello Fabrics');
  const { deleteMessage } = bot; const { sendMessage } = bot;
  bot.sendMessage = async (c, text, o) => { if (String(c) === KRISHNA && String(text).includes('Which category?')) throw new Error('EFATAL: socket hang up'); return sendMessage(c, text, o); };
  bot.deleteMessage = async () => { throw new Error('EFATAL: socket hang up'); };
  await tap(KRISHNA, '📍 Open to approve');
  bot.sendMessage = sendMessage; bot.deleteMessage = deleteMessage;
  assert.ok(reads(KRISHNA).includes('<map>'));
  await tap(MUSA, '📍 Open to approve'); await tap(MUSA, '☐ TR'); await tap(MUSA, '✅ Approve under TR');
  assert.ok(!reads(KRISHNA).includes('<map>'));
});

test('two lines typed one right after the other at a name step: the first is the name, the second gets the bot\'s usual answer', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '⏳ Add customer later');
  const before = bot.calls.length;
  const prompt = [...phones.get(ABDUL).keys()].at(-1);
  await Promise.all([say(ABDUL, 'Blue gate'), say(ABDUL, 'Kwari market')]);
  assert.equal(deleted(ABDUL).filter((m) => m === prompt).length, 1, 'the step\'s own card goes once');
  assert.equal(repo._internals.rows()[0].shop_name, 'Blue gate');
  const sent = bot.calls.slice(before).filter((c) => c.method === 'sendMessage').map((c) => c.args.text.split('\n')[0]);
  assert.equal(sent.length, 2, sent.join(' | '));
  assert.equal(sent[0], '🏪 Check and send · T-0001');
  assert.ok(!sent[1].startsWith('🏪'), sent[1]);
});

test('a restart, and the database does not answer for the tile\'s messages: its list opens all the same', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '➕ Save this, tag another');
  flow._internals.screen1.clear();
  repo._internals.failNext('not_saved', { op: 'endWait' });
  await tap(ABDUL, '🗂 My saved tags (1)');
  assert.ok(reads(ABDUL).some((x) => x.startsWith('🗂 My saved tags · 1\n')), reads(ABDUL).join(' | '));
});

test('📡 Share again, the tile opened, and the older card sent: the tile\'s own Share button stays', async () => {
  await shareAgain();
  await tile(ABDUL);
  assert.equal(keyboards(ABDUL).at(-1), 'share button');
  await tap(ABDUL, '✅ Send for approval');
  assert.equal(keyboards(ABDUL).at(-1), 'share button');
  await share(ABDUL);
  assert.deepEqual(repo._internals.rows().map((r) => [r.id, r.status, r.lat]), [[1, 'waiting', 12.3], [2, 'saved', 12.345678]]);
});

test('📡 Share again, then 🏪 Tag another shop under an older receipt: the older line goes, one Share button stands', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '✅ Send for approval');
  const another = [...phones.get(ABDUL).values()].find((m) => m.rows.flat().some((b) => b.text === '🏪 Tag another shop'));
  await shareAgain();
  await press(ABDUL, 'tgs:home', another.id);
  assert.ok(!reads(ABDUL).includes(SHARE_AGAIN), reads(ABDUL).join('\n--\n'));
  assert.equal(reads(ABDUL).filter((x) => x.startsWith('👇')).length, 1);
  assert.equal(keyboards(ABDUL).at(-1), 'share button');
});

test('📡 Share again whose answer is lost asks for the same tap once more: nothing was to be saved by it', async () => {
  await tile(ABDUL);
  await controller.handleLocationMessage(bot, { message_id: 9001, date: Math.floor(Date.now() / 1000), from: { id: Number(ABDUL) }, chat: { id: Number(ABDUL), type: 'private' },
    location: { latitude: 12.3, longitude: 8.7, horizontal_accuracy: 400 } });
  await tap(ABDUL, 'Bello Fabrics');
  const before = reads(ABDUL);
  repo._internals.failNext('unknown', { op: 'armPosition' });
  await tap(ABDUL, '📡 Share again');
  assert.deepEqual([bot.calls.at(-1).method, bot.calls.at(-1).args.opts.text, reads(ABDUL)], ['answerCallbackQuery', 'That did not go through. Tap 📡 Share again once more.', before]);
  await tap(ABDUL, '📡 Share again');
  assert.ok(reads(ABDUL).includes(SHARE_AGAIN));
});

test('📡 Share again while the database is down says so; the card stays', async () => {
  await tile(ABDUL);
  await controller.handleLocationMessage(bot, { message_id: 9002, date: Math.floor(Date.now() / 1000), from: { id: Number(ABDUL) }, chat: { id: Number(ABDUL), type: 'private' },
    location: { latitude: 12.3, longitude: 8.7, horizontal_accuracy: 400 } });
  await tap(ABDUL, 'Bello Fabrics');
  repo._internals.failNext('not_saved', { op: 'armPosition', down: true });
  await tap(ABDUL, '📡 Share again');
  assert.equal(reads(ABDUL).at(-1), '🏪 Tagging is not available right now. Try again in a few minutes.');
  assert.ok(reads(ABDUL).some((x) => x.startsWith('🏪 Check and send · T-0001')));
});

test('the wait ended in the very moment the position came: it is said, and the Share button goes', async (t) => {
  await tile(ABDUL);
  t.mock.method(repo, 'takePosition', async () => ({ outcome: 'none' }));
  await share(ABDUL);
  assert.equal(reads(ABDUL).at(-1), '📍 That position was not used. Open 🏪 Tag a Shop or 📍 Mark Attendance first, then share.');
  assert.equal(keyboards(ABDUL).at(-1), 'button gone');
});

test('➕ Save this, tag another: the tag is saved and the tile cannot be drawn. The line says so, never "nothing was changed"', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics');
  const real = bot.sendMessage;
  bot.sendMessage = async (chat, text, o) => { if (String(text).startsWith('🏪 Tag a shop\n')) throw new Error('ETELEGRAM: 502 Bad Gateway'); return real(chat, text, o); };
  await tap(ABDUL, '➕ Save this, tag another');
  bot.sendMessage = real;
  assert.deepEqual(reads(ABDUL), ['🗂 Saved, not sent · T-0001 · Bello Fabrics', '⚠️ 🏪 Tag a Shop could not be opened just now. Try again.']);
  await tap(ABDUL, '🏪 Tag a shop');
  assert.ok(reads(ABDUL).some((x) => x.startsWith('🏪 Tag a shop\n')));
});

test('an admin\'s decision was saved and its card could not be drawn: the line leads to the waiting tags', async () => {
  for (const to of ['one', 'two']) { await tile(ABDUL); await share(ABDUL); await tap(ABDUL, to === 'one' ? 'Bello Fabrics' : labels(ABDUL)[0]); await tap(ABDUL, '✅ Send for approval'); }
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '☐ TR');
  const { editMessageText } = bot; const { sendMessage } = bot;
  const refuse = (real) => async (...a) => { if (a.slice(0, 2).some((x) => String(x).includes('✅ Approved by Krishna'))) throw new Error('ETELEGRAM: 502 Bad Gateway'); return real(...a); };
  bot.editMessageText = refuse(editMessageText); bot.sendMessage = refuse(sendMessage);
  await tap(KRISHNA, '✅ Approve under TR');
  bot.editMessageText = editMessageText; bot.sendMessage = sendMessage;
  const line = [...phones.get(KRISHNA).values()].at(-1);
  assert.equal(line.text, '⚠️ That is done, but the screen could not be drawn. Open ⏳ Waiting tags again.');
  assert.deepEqual(line.rows.flat().map((b) => b.text), ['⏳ Waiting tags', '🏠 Menu']);
  assert.equal(repo._internals.rows().filter((r) => r.status === 'approved').length, 1);
  await tap(KRISHNA, '⏳ Waiting tags');
  assert.match(reads(KRISHNA).at(-1), /^⏳ Shop tags waiting/);
});

test('an admin names the customer, it is saved and the card is not drawn: the same tap again draws it', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, '⏳ Add customer later'); await say(ABDUL, 'Blue gate'); await tap(ABDUL, '✅ Send for approval');
  await tap(KRISHNA, '📍 Open to approve'); await tap(KRISHNA, '👤 Name the customer');
  const { editMessageText } = bot; const { sendMessage } = bot;
  const refuse = (real) => async (...a) => { if (a.slice(0, 2).some((x) => String(x).includes('Which category?'))) throw new Error('ETELEGRAM: 502 Bad Gateway'); return real(...a); };
  bot.editMessageText = refuse(editMessageText); bot.sendMessage = refuse(sendMessage);
  await tap(KRISHNA, 'Bello Fabrics');
  bot.editMessageText = editMessageText; bot.sendMessage = sendMessage;
  assert.equal(repo._internals.rows()[0].customer_id, 'c1');
  await tap(KRISHNA, 'Bello Fabrics');
  const card = [...phones.get(KRISHNA).values()].find((m) => m.text.includes('Which category?'));
  assert.ok(card && card.text.startsWith('🏪 T-0001 · Bello Fabrics\n'), reads(KRISHNA).join('\n--\n'));
  assert.ok(reads(MUSA)[0].includes('👤 Bello Fabrics'), 'the other admin\'s notice says it too');
});

test('a typed cancel on "Whose shop is this?": the tag stays saved, and the next words are not its customer', async () => {
  await tile(ABDUL); await share(ABDUL);
  await say(ABDUL, 'cancel');
  assert.deepEqual(reads(ABDUL).slice(0, 2), ['🗂 Saved, not sent · T-0001 · no customer yet', '🗂 1 saved, not sent.']);
  assert.equal(sessionStore.get(ABDUL), null);
  await say(ABDUL, 'bello');
  assert.ok(!reads(ABDUL).some((x) => x.startsWith('👤 Whose shop')));
  await tap(ABDUL, '🗂 My saved tags (1)'); // and it goes on from there
  assert.match(reads(ABDUL).join('\n'), /🗂 My saved tags · 1/);
});

test('a typed cancel goes back to the check card when a customer was picked, and the kept line says later that the tag was sent', async () => {
  await tile(ABDUL); await share(ABDUL); await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '⬅ Change customer');
  await say(ABDUL, 'cancel');
  assert.match(reads(ABDUL).at(-1), /^🏪 Check and send · T-0001\n👤 Bello Fabrics\n/);
  await tap(ABDUL, '🗑 Delete'); await tap(ABDUL, '🗑 Yes, delete');
  await tile(ABDUL); await share(ABDUL); await say(ABDUL, 'cancel');
  const kept = [...phones.get(ABDUL).values()].find((m) => m.text === '🗂 Saved, not sent · T-0002 · no customer yet');
  await tap(ABDUL, '🗂 My saved tags (1)');
  await press(ABDUL, 'tgs:o:2', [...phones.get(ABDUL).keys()].at(-1));
  await tap(ABDUL, 'Bello Fabrics'); await tap(ABDUL, '✅ Send for approval');
  assert.equal(phones.get(ABDUL).get(kept.id).text, '📨 Sent · T-0002 · Bello Fabrics');
});

test('📡 Share again on a second tag: the first one\'s line goes, and only the second takes the position', async () => {
  await shareAgain();
  await tile(ABDUL);
  await controller.handleLocationMessage(bot, { message_id: 9003, date: Math.floor(Date.now() / 1000), from: { id: Number(ABDUL) }, chat: { id: Number(ABDUL), type: 'private' },
    location: { latitude: 11.5, longitude: 8.1, horizontal_accuracy: 300 } });
  await tap(ABDUL, labels(ABDUL)[0]);
  const second = [...phones.get(ABDUL).values()].at(-1);
  const first = [...phones.get(ABDUL).values()].find((m) => m.text.startsWith('🏪 Check and send · T-0001'));
  await press(ABDUL, 'tgs:ps:1', first.id);
  await press(ABDUL, 'tgs:ps:2', second.id);
  assert.equal(reads(ABDUL).filter((x) => x === SHARE_AGAIN).length, 1);
  await share(ABDUL);
  assert.deepEqual(repo._internals.rows().map((r) => [r.id, r.lat]), [[1, 12.3], [2, 12.345678]]);
});

test('a bot with no database settings at all: every other tile and a typed menu open as ever', async () => {
  const config = src('config');
  const kept = config.postgres;
  repo._internals.useMemory(false);
  config.postgres = undefined; // the offline smoke check runs the controller on such a stand-in
  try {
    await flow.leaveTile(bot, ABDUL, ABDUL, null, { sure: true });
    await flow.leaveTile(bot, ABDUL, ABDUL);
    await say(ABDUL, '/menu');
  } finally {
    config.postgres = kept;
    repo._internals.useMemory(true);
  }
  assert.match(reads(ABDUL).at(-1), /What would you like to do\?/);
});

test('a typed menu leaves the tile as a tap on any tile does', async () => {
  for (const typed of ['hi', 'menu', '/menu', '/start', '/home']) {
    await tile(ABDUL);
    assert.equal(keyboards(ABDUL).at(-1), 'share button');
    await say(ABDUL, typed);
    assert.ok(!reads(ABDUL).some((x) => x.startsWith('🏪 Tag a shop\n') || x.startsWith('👇')), `${typed}: ${reads(ABDUL).join(' | ')}`);
    assert.equal(keyboards(ABDUL).at(-1), 'button gone', typed);
  }
  await share(ABDUL);
  assert.equal(repo._internals.rows().filter((r) => r.status === 'saved').length, 0);
});

test('a marketer\'s shop is called like a line of the bot\'s script, or "Menu": it is the shop\'s name', async () => {
  for (const [i, name] of [[1, 'Report House'], [2, 'Stock 9006']]) {
    await tile(BALA); await share(BALA); await say(BALA, name);
    assert.equal(repo._internals.rows().find((r) => r.id === i).shop_name, name);
  }
});
