'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop, the ADMIN'S side, through the REAL controller
 * (specs/TAG-1_SHOP_TAG.md, section 5; BUSINESS_RULES 30).
 *
 * Abdul sends tags from his own screens; the two admins of Railway ADMIN_IDS open, approve or
 * reject them. Every chat is kept the way Telegram keeps it (`chatBot`): `see(uid)` is what is on
 * that person's screen NOW, as the spec draws it. A button is found by its label and sends the
 * callback the drawn keyboard carries; only an old or a forged tap is made by hand. The clock
 * stands at 31-Dec-2026, 10:41 in Lagos, until a test moves it. The position is made up, no
 * assertion prints it, and after every test all that was shown, logged, kept in a session or
 * written to a sheet is searched for it.
 */

process.env.ADMIN_IDS = '777,888'; // Railway: the only admins of this feature
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545';

const path = require('path');
const { test, mock, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { strict } = require('../helpers/telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const NOW = '2026-12-31T09:41:00Z'; // 10:41 in Lagos
const LATER = '2026-12-31T10:05:00Z'; // 11:05 in Lagos
const [MIN, HOUR, DAY] = [60000, 3600000, 86400000];
mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) });
const clock = (iso) => mock.timers.setTime(Date.parse(iso));

/* ── the people and the sheets ─────────────────────────────────────── */

const [KRISHNA, MUSA] = ['777', '888']; // the two admins
const ABDUL = '4242'; // Sales, Kano office: he tags
const [BALA, CHIDI] = ['4343', '4444']; // a marketer · an employee with no store
const DELE = '4545'; // an admin on the Users sheet only: an employee here
const PEOPLE = [KRISHNA, MUSA, ABDUL, BALA, CHIDI, DELE];
const KANO = ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Halima Textiles', 'Ibrahim Tex', 'Lawal Stores', 'Nasiru Fabrics', 'Okoro Clothing']; // c1 … c8

const user = (id, name, role, department, store) => [id, name, role, '', role === 'admin' ? 'full' : 'basic', 'active', '', department, store, '', ''];
const customer = (id, name, store) => [id, name, '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '[]', store, ''];
const sheets = () => ({
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'],
    user(KRISHNA, 'Krishna', 'admin', 'Admin', ''), user(MUSA, 'Musa', 'admin', 'Admin', ''), user(ABDUL, 'Abdul', 'employee', 'Sales', 'Kano office'),
    user(BALA, 'Bala', 'marketer', 'Marketing', 'Kano office'), user(CHIDI, 'Chidi', 'employee', 'Sales', ''), user(DELE, 'Dele', 'admin', 'Sales', 'Kano office')],
  Departments: [['dept_id', 'dept_name', 'allowed_activities', 'status', 'created_at', 'parent_department', 'warehouses'], ['D1', 'Sales', 'supply_request', 'active', '', '', '']],
  Customers: [['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'],
    ...KANO.map((name, i) => customer(`c${i + 1}`, name, 'Kano office')), customer('c9', 'Zebra Traders', 'Lagos')],
  Settings: [['Key', 'Value', 'UpdatedAt']],
});

const fake = createFakeSheets();
const unreadable = new Set(); // the sheets that cannot be read just now
const readRange = fake.readRange.bind(fake);
fake.readRange = async (name, range) => { if (unreadable.has(name)) throw new Error('read refused (test)'); return readRange(name, range); };
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const src = (rel) => require(path.join(SRC, rel));
const repo = src('repositories/shopTagsRepository');
const sessionStore = src('utils/sessionStore');
const tab = src('services/shopTagSheet'); // the snapshot tab
const gate = src('services/oldRequestGate');
const logs = [];
src('utils/logger').addSink((l) => logs.push(l.msg));
repo._internals.useMemory(true);
let statements = 0;
repo._internals.setNow(() => Date.now() + (statements += 1)); // the test's clock; a millisecond a statement keeps their order

/* ── what each person sees ─────────────────────────────────────────── */

/** A bot whose chats can be read back. It refuses what Telegram refuses, and never gives one message id twice. */
function chatBot() {
  const b = strict(createFakeBot());
  let chats = {};
  const chat = (id) => { chats[id] = chats[id] || new Map(); return chats[id]; };
  const inline = (o) => (o && o.reply_markup && o.reply_markup.inline_keyboard) || [];
  const refuse = (why) => { throw new Error(`ETELEGRAM: 400 Bad Request: ${why}`); };
  const { sendMessage, editMessageText, deleteMessage, sendLocation } = b;
  b.screen = (id) => [...chat(id).values()];
  b.empty = () => { chats = {}; b.calls.length = 0; b.mapsFail = false; b.afterMap = null; b.getChat = async () => null; };
  const keep = (c, m, what) => { chat(c).set(m.message_id, { id: m.message_id, ...what }); return m; };
  b.sendMessage = async (c, text, o) => {
    const replyTo = (o && o.reply_to_message_id) || null;
    if (replyTo && !chat(c).has(replyTo)) refuse('message to be replied not found');
    return keep(c, await sendMessage(c, text, o), { text, rows: inline(o), replyTo });
  };
  b.editMessageText = async (text, o) => {
    const on = chat(o.chat_id).get(o.message_id);
    if (!on || on.isMap) refuse('message to edit not found');
    if (on.text === text && JSON.stringify(on.rows) === JSON.stringify(inline(o))) refuse('message is not modified');
    await editMessageText(text, o);
    return Object.assign(on, { text, rows: inline(o), message_id: on.id });
  };
  b.deleteMessage = async (c, id) => { if (!chat(c).delete(id)) refuse('message to delete not found'); return deleteMessage(c, id); };
  b.sendLocation = async (c, lat, lng, o) => {
    if (b.mapsFail) refuse(`the map of ${lat}, ${lng} was not sent`);
    const m = keep(c, await sendLocation(c, lat, lng, o), { isMap: true, text: '(map)', rows: [] });
    if (b.afterMap) await b.afterMap();
    return m;
  };
  return b;
}

const bot = chatBot();
let seq = 0;
const T = (id) => `T-${String(id).padStart(4, '0')}`;
const card = (...lines) => lines.join('\n');
const draw = (m) => card(m.text, ...m.rows.map((r) => r.map((b) => `[${b.text}]`).join(' ')));
const see = (uid) => bot.screen(uid).map(draw);
const last = (uid) => see(uid).at(-1);
const heads = (uid) => see(uid).map((m) => m.split('\n')[0]);
const maps = () => bot.callsTo('sendLocation').length;
/** What the person who tagged was told about a decision, ever. */
const told = (uid) => bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === uid && /^(✅ Approved|❌ Rejected)/.test(c.args.text)).map((c) => c.args.text);
const row = (id = 1) => repo._internals.rows().find((r) => Number(r.id) === id);
const trail = (id = 1) => repo._internals.events().filter((e) => e.tagId === id).map((e) => e.event);
const state = () => JSON.stringify([repo._internals.rows(), repo._internals.events()]);
/** No tag changed and nothing happened to one (said without printing a row: a row holds its position). */
const unchanged = (before) => assert.ok(state() === before, 'a tag or its trail changed');

/** Send a tap. → what the phone pops up ('' = nothing). */
async function tap(uid, data, messageId, chat = { id: Number(uid), type: 'private' }) {
  const id = `q${seq += 1}`;
  await controller.handleCallbackQuery(bot, { id, data, from: { id: Number(uid), first_name: 'X' }, message: { chat, message_id: messageId } });
  const answers = bot.callsTo('answerCallbackQuery').filter((c) => c.args.callbackQueryId === id);
  assert.ok(answers.length, `the tap ${data} was answered`);
  return (answers[0].args.opts && answers[0].args.opts.text) || '';
}
/** The newest button with this label on a person's screen: what it sends, and from which message. */
function button(uid, label) {
  const is = (b) => (label instanceof RegExp ? label.test(b.text) : b.text === label);
  const on = bot.screen(uid).reverse().find((m) => m.rows.flat().some(is));
  assert.ok(on, `no button ${label} on the screen:\n${see(uid).join('\n--\n')}`);
  return { data: on.rows.flat().find(is).callback_data, from: on.id };
}
/** Tap these buttons one after another. → what the phone pops up at the last one. */
async function press(uid, ...labels) {
  let popup = '';
  for (const label of labels) { const b = button(uid, label); popup = await tap(uid, b.data, b.from); }
  return popup;
}
/** A tap made by hand, from the newest message on that person's screen. */
const forge = (uid, verb) => tap(uid, `tgs:${verb}`, bot.screen(uid).at(-1).id);
const from = (uid) => ({ message_id: 50000 + (seq += 1), date: Date.now() / 1000, from: { id: Number(uid), first_name: 'X' }, chat: { id: Number(uid), type: 'private' } });
const say = (uid, text) => controller.handleMessage(bot, { ...from(uid), text });
const tile = async (uid, ...labels) => {
  await bot.sendMessage(uid, 'The menu', { reply_markup: { inline_keyboard: [[{ text: '🏪 Tag a Shop', callback_data: 'act:tag_shop' }]] } });
  return press(uid, '🏪 Tag a Shop', ...labels);
};

const HERE = { lat: 12.345678, lng: 8.765432 };
const METRE = 1 / 111194.93; // of latitude, in degrees
/**
 * One tag, through the tagger's own screens. → its number. `shop` / `later` = a name typed in place
 * of a customer; `north` = metres from the spot; `keep` = saved, not sent. An admin saves an own tag.
 */
async function sendTag({ by = ABDUL, name = 'Bello Fabrics', shop = '', later = '', ticks = [], place = '', north = 0, accuracy = 18, keep = false } = {}) {
  await tile(by);
  await controller.handleLocationMessage(bot, { ...from(by), location: { latitude: HERE.lat + north * METRE, longitude: HERE.lng, horizontal_accuracy: accuracy } });
  if (shop || later) { await press(by, shop ? '🆕 New customer' : '⏳ Add customer later'); await say(by, shop || later); } else await press(by, new RegExp(`^${name}( 📍\\d+)?$`));
  await press(by, ...ticks.map((t) => `☐ ${t}`));
  if (place) { await press(by, '✏️ Name this place'); await say(by, place); }
  const id = Math.max(...repo._internals.rows().filter((r) => r.status === 'saved').map((r) => Number(r.id)));
  await press(by, keep ? '➕ Save this, tag another' : (by === ABDUL ? '✅ Send for approval' : '✅ Save'));
  return id;
}
/** An admin opens the newest waiting tag from the card they were sent, and ticks. */
const open = (uid, ...ticks) => press(uid, '📍 Open to approve', ...ticks.map((t) => `☐ ${t}`));
/** … and approves it under those categories (named in the order of the list). */
const approve = async (uid, ...ticks) => { await open(uid, ...ticks); return press(uid, `✅ Approve under ${ticks.join(', ')}`); };

beforeEach(() => {
  clock(NOW);
  bot.empty();
  fake._store.clear();
  for (const [name, rows] of Object.entries(sheets())) fake._store.set(name, rows);
  for (const r of ['users', 'customers', 'settings']) src(`repositories/${r}Repository`).invalidateCache();
  for (const seam of [repo, tab]) seam._internals.reset();
  src('services/approvalCards')._resetNameCacheForTests();
  src('services/shopTags')._internals.resetEnabled();
  src('flows/shopTagFlow')._internals.screen1.clear();
  PEOPLE.forEach((uid) => sessionStore.clear(uid));
  unreadable.clear();
  gate.forceDays(0);
  logs.length = 0;
  statements = 0;
});

afterEach(() => {
  const shown = JSON.stringify([bot.calls.filter((c) => c.method !== 'sendLocation'), logs, PEOPLE.map((uid) => sessionStore.get(uid)), [...fake._store.values()]]);
  assert.ok(!/12\.34|8\.76/.test(shown), 'a position was shown, logged or kept outside the tag and its map');
});

/* ── who is sent what ──────────────────────────────────────────────── */

const FROM = 'From: Abdul · 31-Dec-2026 10:41';
const OPEN = '[📍 Open to approve]';

test('each admin is sent the tag, word for word; the person who tagged and an admin of the Users sheet only are not', async () => {
  clock('2026-12-12T08:00:00Z');
  await sendTag({ by: MUSA, ticks: ['Senator'] }); // a place of the same customer, tagged by Musa himself
  clock(NOW);
  const id = await sendTag({ ticks: ['Cashmere', 'TR'], place: 'Kwari shop', north: 12 });
  const sent = card(`🏪 Shop tag to approve · ${T(id)}`, FROM, '👤 Bello Fabrics · Kwari shop', '🏷 Abdul ticked: Cashmere, TR', '⚠️ 12 m from another place of Bello Fabrics (Musa, 12-Dec-2026)', OPEN);
  assert.equal(last(KRISHNA), sent);
  assert.equal(last(MUSA), sent);
  assert.ok(!see(ABDUL).join('\n').includes('to approve'), 'the person who tagged is sent no admin card');
  assert.deepEqual(see(DELE), []);
});

test('a tag with no customer: the card says what was typed at the shop, as it was typed', async () => {
  await sendTag({ shop: 'Blue gate, Kwari' });
  assert.equal(last(KRISHNA), card('🏪 Shop tag to approve · T-0001', FROM, '👤 New customer: "Blue gate, Kwari"', OPEN));
  const id = await sendTag({ later: 'Green_door *2*', place: 'Gate [4' });
  assert.equal(last(MUSA), card(`🏪 Shop tag to approve · ${T(id)}`, FROM, '👤 Customer to add later: "Green_door *2*" · Gate [4', OPEN));
});

test('two tags in one Send are two cards an admin; three are ONE message, whose button opens the waiting list', async () => {
  for (const name of KANO.slice(0, 2)) await sendTag({ name, keep: true });
  await press(ABDUL, '✅ Send all (2)');
  for (const admin of [KRISHNA, MUSA]) assert.deepEqual(see(admin).map((m) => m.split('\n')[2]), ['👤 Bello Fabrics', '👤 Danjuma Stores']);
  for (const name of KANO.slice(2, 5)) await sendTag({ name, keep: true });
  await press(ABDUL, '✅ Send all (3)');
  for (const admin of [KRISHNA, MUSA]) assert.deepEqual(see(admin).slice(2), ['🏪 Abdul sent 3 shop tags for approval.\n[⏳ Open the waiting tags]']);
  await press(KRISHNA, '⏳ Open the waiting tags');
  const waiting = repo._internals.rows().filter((r) => r.status === 'waiting');
  const list = card('⏳ Shop tags waiting · 5', 'Oldest first. Tap one to open it.', ...waiting.map((r, i) => `[${T(r.id)} · Abdul · ${KANO[i]} · 0 min]`), '[⬅ Approvals] [🏠 Menu]');
  assert.deepEqual(see(KRISHNA).slice(2), [list]);
  await press(MUSA, '⏳ Open the waiting tags', /^T-0003/, '☐ TR', '✅ Approve under TR');
  assert.deepEqual([row(3).status, last(KRISHNA)], ['approved', list], 'no decision is written over the list that his one message became');
});

/* ── opening a tag ─────────────────────────────────────────────────── */

const AT = 'Abdul · 31-Dec-2026 10:41 · within 18 m';
const UNTICKED = card('Which category?', '[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]', '[☐ Senator] [☐ TR]', '[👤 Change customer] [❌ Reject]', '[⬅ Waiting tags]');

test('📍 Open to approve: the map first, not forwardable, then the card as a reply to it, no category ticked', async () => {
  await sendTag({ ticks: ['Cashmere', 'TR'], place: 'Kwari shop' });
  const notice = last(KRISHNA);
  await open(KRISHNA);
  assert.deepEqual(see(KRISHNA), [notice, '(map)', card('🏪 T-0001 · Bello Fabrics · Kwari shop', AT, '🏷 Abdul ticked: Cashmere, TR', UNTICKED)]);
  const [, map, opened] = bot.screen(KRISHNA);
  assert.equal(opened.replyTo, map.id);
  const [sent] = bot.callsTo('sendLocation').map((c) => c.args);
  assert.deepEqual([maps(), String(sent.chatId), sent.opts], [1, KRISHNA, { protect_content: true, horizontal_accuracy: 18 }]);
  assert.ok(sent.latitude === HERE.lat && sent.longitude === HERE.lng, 'the map shows the position that was shared');
  assert.equal(see(MUSA).length, 1, 'the other admin is sent nothing');
});

test('the opened card says how rough the position is, and that another waiting tag of the customer is near', async () => {
  await sendTag();
  const id = await sendTag({ north: 12, accuracy: 2600 });
  await open(KRISHNA);
  assert.equal(last(KRISHNA), card(`🏪 ${T(id)} · Bello Fabrics`, 'Abdul · 31-Dec-2026 10:41 · within 2600 m',
    '⚠️ 12 m from another tag of Bello Fabrics that waits for approval (Abdul, 31-Dec-2026)', UNTICKED));
  assert.equal(bot.callsTo('sendLocation')[0].args.opts.horizontal_accuracy, 1500, 'the most Telegram takes: a rough position is no reason for no map');
});

test('ticking and unticking redraw the card in place; ✅ Approve names what is ticked and is not there without a tick', async () => {
  await sendTag({ ticks: ['Senator'] });
  await open(KRISHNA);
  const { id } = bot.screen(KRISHNA).at(-1);
  await press(KRISHNA, '☐ TR');
  assert.equal(last(KRISHNA), card('🏪 T-0001 · Bello Fabrics', AT, '🏷 Abdul ticked: Senator', 'Which category?', '[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]', '[☐ Senator] [☑ TR]',
    '[✅ Approve under TR]', '[👤 Change customer] [❌ Reject]', '[⬅ Waiting tags]'));
  await press(KRISHNA, '☐ Cashmere');
  assert.ok(last(KRISHNA).includes('\n[✅ Approve under Cashmere, TR]\n'));
  await press(KRISHNA, '☑ TR');
  assert.ok(last(KRISHNA).includes('\n[✅ Approve under Cashmere]\n'));
  await press(KRISHNA, '☑ Cashmere');
  assert.ok(last(KRISHNA).endsWith(UNTICKED), 'nothing ticked, nothing to approve under');
  assert.deepEqual([see(KRISHNA).length, bot.screen(KRISHNA).at(-1).id, row().status], [3, id, 'waiting']);
});

test('opening the same tag again, a double tap too, leaves one map and one card', async () => {
  await sendTag();
  await open(KRISHNA, 'TR');
  const before = bot.screen(KRISHNA).map((m) => m.id);
  await Promise.all([open(KRISHNA), open(KRISHNA)]);
  assert.deepEqual(heads(KRISHNA), ['🏪 Shop tag to approve · T-0001', '(map)', '🏪 T-0001 · Bello Fabrics']);
  const [notice, map, opened] = bot.screen(KRISHNA);
  assert.deepEqual([notice.id, opened.replyTo], [before[0], map.id], 'the card the admin was sent stays');
  assert.ok(map.id > before[2] && draw(opened).endsWith(UNTICKED), 'the map and the card are new ones, and nothing is ticked');
});

test('a map that was taken down is off the record: with no map the next time no category is offered, not by ❌ Reject and ⬅ Back either', async () => {
  await sendTag();
  for (let i = 0; i < 4; i += 1) { await open(KRISHNA); await press(KRISHNA, '⬅ Waiting tags', /^T-0001|^Open T-0001/); }
  assert.equal(row().admin_cards.filter((c) => c.a === KRISHNA && c.k === 'm').length, 1, 'one map on the phone, one on record');
  await press(KRISHNA, '⬅ Waiting tags');
  bot.mapsFail = true;
  await press(KRISHNA, /^T-0001|^Open T-0001/);
  await press(KRISHNA, '❌ Reject', '⬅ Back');
  assert.ok(!last(KRISHNA).includes('☐ ') && last(KRISHNA).includes('The map could not be sent'), last(KRISHNA));
});

/* ── approving ─────────────────────────────────────────────────────── */

const byMusa = card('🏪 T-0001 · Bello Fabrics', '✅ Approved by Musa · Chinos · 31-Dec-2026 10:41');

test('✅ Approve: the admin\'s own ticks count, every other card says who decided, the maps go, the person who tagged is told once', async () => {
  await sendTag({ ticks: ['Senator'] });
  await open(KRISHNA, 'Chinos');
  await open(MUSA, 'Cashmere', 'TR');
  clock(LATER);
  assert.equal(await press(MUSA, '✅ Approve under Cashmere, TR'), '');
  assert.deepEqual([row().status, row().categories, String(row().decided_by)], ['approved', ['Cashmere', 'TR'], MUSA]);
  const record = card('🏪 T-0001 · Bello Fabrics', '✅ Approved by Musa · Cashmere, TR · 31-Dec-2026 11:05');
  assert.deepEqual(see(MUSA), [record, `${record}\n[⬅ Waiting tags]`]);
  assert.deepEqual(see(KRISHNA), [record, record]);
  assert.deepEqual(told(ABDUL), ['✅ Approved by Musa · T-0001 · Bello Fabrics · Cashmere, TR']);
  assert.deepEqual(trail(), ['saved', 'sent', 'approved']);
});

test('an admin who is not on the Users sheet is named with the number beside the name (rule 27)', async () => {
  fake._store.set('Users', sheets().Users.filter((r) => r[0] !== MUSA));
  src('repositories/usersRepository').invalidateCache();
  bot.getChat = async () => ({ first_name: 'Musa', last_name: 'K' });
  await sendTag();
  await approve(MUSA, 'TR');
  assert.deepEqual(see(KRISHNA), [card('🏪 T-0001 · Bello Fabrics', '✅ Approved by Musa K (888) · TR · 31-Dec-2026 10:41')]);
  assert.deepEqual(told(ABDUL), ['✅ Approved by Musa K (888) · T-0001 · Bello Fabrics · TR']);
});

test('the chips are the categories the tag was SENT with, whatever the list reads today', async (t) => {
  await sendTag();
  t.mock.method(src('repositories/designCategoriesRepository'), 'listCategories', async () => ['Atiku', 'Cashmere']);
  await approve(MUSA, 'Chinos');
  assert.deepEqual([row().status, row().categories], ['approved', ['Chinos']]);
});

for (const second of ['approves', 'rejects']) {
  test(`one admin approves and the other ${second} at the same moment: one decision, and everyone reads it`, async () => {
    await sendTag();
    await open(KRISHNA, 'TR');
    await open(MUSA, 'Chinos');
    if (second === 'rejects') await press(MUSA, '❌ Reject');
    await Promise.all([press(KRISHNA, '✅ Approve under TR'), press(MUSA, second === 'rejects' ? 'Wrong customer' : '✅ Approve under Chinos')]);
    const r = row();
    const name = String(r.decided_by) === KRISHNA ? 'Krishna' : 'Musa';
    const [what, why] = r.status === 'rejected' ? [`❌ Rejected by ${name}`, 'Wrong customer'] : [`✅ Approved by ${name}`, name === 'Krishna' ? 'TR' : 'Chinos'];
    for (const admin of [KRISHNA, MUSA]) {
      assert.deepEqual(see(admin).map((m) => m.replace('\n[⬅ Waiting tags]', '')), Array(2).fill(card('🏪 T-0001 · Bello Fabrics', `${what} · ${why} · 31-Dec-2026 10:41`)));
    }
    assert.deepEqual(told(ABDUL), [`${what} · T-0001 · ${r.status === 'rejected' ? why : `Bello Fabrics · ${why}`}`]);
    assert.deepEqual(trail(), ['saved', 'sent', r.status]);
    assert.equal(r.lat === null, r.status === 'rejected', 'the position is kept with an approval and deleted with a rejection');
  });
}

test('another admin decides while the map is on its way: no map is left, and the card says who decided', async () => {
  await sendTag();
  await open(MUSA, 'Chinos');
  bot.afterMap = () => press(MUSA, '✅ Approve under Chinos');
  await open(KRISHNA);
  assert.deepEqual(see(KRISHNA), [byMusa, `${byMusa}\n[⬅ Waiting tags]`]);
});

test('the old buttons of a tag another admin decided: each one shows who decided and changes nothing', async () => {
  await sendTag();
  const old = [button(KRISHNA, '📍 Open to approve')];
  const keep = (...labels) => old.push(...labels.map((l) => button(KRISHNA, l)));
  await open(KRISHNA, 'TR');
  keep('☑ TR', '✅ Approve under TR', '👤 Change customer', '❌ Reject');
  await press(KRISHNA, '👤 Change customer');
  keep('Danjuma Stores', 'Next ▶', '⬅ Back to the tag');
  await press(KRISHNA, '⬅ Back to the tag', '❌ Reject');
  keep('Wrong position');
  await approve(MUSA, 'Chinos');
  const before = state();
  const sent = maps();
  for (const b of old) {
    assert.equal(await tap(KRISHNA, b.data, b.from), '');
    assert.equal(draw(bot.screen(KRISHNA).find((m) => m.id === b.from)), `${byMusa}\n[⬅ Waiting tags]`);
  }
  assert.deepEqual([see(KRISHNA).length, maps() - sent, told(ABDUL).length], [2, 0, 1], 'the two cards he had; no map of a decided tag; no second notice');
  unchanged(before);
});

test('another admin decides while the customer list is open: the card says so, and a typed name is no longer taken', async () => {
  await sendTag();
  await open(KRISHNA);
  await press(KRISHNA, '👤 Change customer');
  await approve(MUSA, 'Chinos');
  assert.equal(last(KRISHNA), byMusa);
  const before = state();
  await say(KRISHNA, 'danj');
  assert.equal(last(KRISHNA), 'That tag is no longer waiting for its customer.');
  unchanged(before);
});

test('the customer was changed after the card was drawn: nothing is approved, rejected or ticked, and the card is drawn again', async () => {
  await sendTag();
  await open(KRISHNA, 'TR');
  const old = ['✅ Approve under TR', '☐ Chinos'].map((label) => button(KRISHNA, label));
  await press(KRISHNA, '❌ Reject');
  old.push(button(KRISHNA, 'Wrong customer'));
  await open(MUSA);
  await press(MUSA, '👤 Change customer', 'Danjuma Stores');
  const before = state();
  for (const b of old) {
    assert.equal(await tap(KRISHNA, b.data, b.from), 'This tag changed since the card was drawn. Check it again.');
    assert.equal(last(KRISHNA), card('🏪 T-0001 · Danjuma Stores', AT, UNTICKED));
  }
  unchanged(before);
  await press(KRISHNA, '☐ TR', '✅ Approve under TR');
  assert.deepEqual([row().status, row().customer_id], ['approved', 'c2']);
});

for (const [op, label] of [['approve', '✅ Approve under TR'], ['reject', 'Wrong customer']]) {
  test(`the customer is changed in the very moment an admin's ${op} is written: nothing is decided, and the card is drawn again`, async (t) => {
    await sendTag();
    await open(KRISHNA, 'TR');
    if (op === 'reject') await press(KRISHNA, '❌ Reject');
    await open(MUSA);
    await press(MUSA, '👤 Change customer');
    const write = repo[op];
    const during = [() => press(MUSA, 'Danjuma Stores')]; // once, between what Krishna's tap read and what it writes
    t.mock.method(repo, op, async (...args) => { if (during.length) await during.pop()(); return write(...args); });
    assert.equal(await press(KRISHNA, label), 'This tag changed meanwhile. Check it again.');
    assert.deepEqual([row().status, row().customer_id, last(KRISHNA)], ['waiting', 'c2', card('🏪 T-0001 · Danjuma Stores', AT, UNTICKED)]);
  });
}

/* ── a tag's customer ──────────────────────────────────────────────── */

test('a tag with no customer has no Approve: 👤 Name the customer, page by page, then it can be approved', async () => {
  await sendTag({ shop: 'Blue gate, Kwari', place: 'Gate 4', ticks: ['TR'] });
  await open(KRISHNA);
  assert.equal(last(KRISHNA), card('🏪 T-0001 · New customer: "Blue gate, Kwari"', AT, '📍 Gate 4', '🏷 Abdul ticked: TR', 'It needs its customer before it can be approved.', '[👤 Name the customer] [❌ Reject]', '[⬅ Waiting tags]'));
  assert.equal(await forge(KRISHNA, `ok:1:${row().rev}:1`), 'It needs its customer first.');
  assert.equal(row().status, 'waiting');
  await press(KRISHNA, '👤 Name the customer');
  const picker = (...rest) => card('👤 Name the customer · T-0001', 'Typed at the shop: "Blue gate, Kwari"', 'Tap the customer, or type part of the name.', ...rest, '[⬅ Back to the tag]');
  assert.equal(last(KRISHNA), picker('page 1 of 2', '[Bello Fabrics] [Danjuma Stores]', '[Garba & Sons] [Halima Textiles]', '[Ibrahim Tex] [Lawal Stores]', '[Nasiru Fabrics] [Okoro Clothing]', '[Next ▶]'));
  await press(KRISHNA, 'Next ▶');
  assert.equal(last(KRISHNA), picker('page 2 of 2', '[Zebra Traders]', '[◀ Back]')); // of Lagos: an admin is shown everyone
  await press(KRISHNA, 'Zebra Traders');
  const typed = 'Typed at the shop: "Blue gate, Kwari"'; // stays beside the customer: a wrong match is noticed
  assert.equal(last(KRISHNA), card('🏪 T-0001 · Zebra Traders · Gate 4', AT, typed, '🏷 Abdul ticked: TR', UNTICKED));
  assert.equal(last(MUSA), card('🏪 Shop tag to approve · T-0001', FROM, '👤 Zebra Traders · Gate 4', typed, '🏷 Abdul ticked: TR', OPEN));
  await press(KRISHNA, '☐ Gaberdine', '✅ Approve under Gaberdine');
  assert.deepEqual([row().status, row().customer_id, String(row().named_by)], ['approved', 'c9', KRISHNA]);
  assert.deepEqual(told(ABDUL), ['✅ Approved by Krishna · T-0001 · Zebra Traders · Gate 4 · Gaberdine']);
  assert.deepEqual(trail(), ['saved', 'sent', 'named', 'approved']);
});

test('the customer can be found by typing: each answer is a new list at the bottom, and there is one on the screen', async () => {
  await sendTag({ later: 'Blue gate' });
  await open(KRISHNA);
  await press(KRISHNA, '👤 Name the customer');
  const all = last(KRISHNA);
  const found = (...rest) => card('👤 Name the customer · T-0001', 'Typed at the shop: "Blue gate"', ...rest, '[✖ Clear search]', '[⬅ Back to the tag]');
  await say(KRISHNA, 'zzzz');
  assert.equal(last(KRISHNA), found('🔎 "zzzz": nobody found. Type again.'));
  await say(KRISHNA, 'DANJ');
  assert.equal(last(KRISHNA), found('🔎 "DANJ": 1 found.', '[Danjuma Stores]'));
  await press(KRISHNA, '✖ Clear search');
  assert.equal(last(KRISHNA), all);
  await say(KRISHNA, 'cancel');
  assert.equal(heads(KRISHNA).at(-1), '🏪 T-0001 · Customer to add later: "Blue gate"');
  await press(KRISHNA, '👤 Name the customer');
  await say(KRISHNA, 'danj');
  await press(KRISHNA, 'Danjuma Stores');
  assert.deepEqual(heads(KRISHNA), ['🏪 Shop tag to approve · T-0001', '(map)', '🏪 T-0001 · Danjuma Stores']);
  assert.deepEqual([row().status, row().customer_id, row().customer_name], ['waiting', 'c2', 'Danjuma Stores']);
});

for (const typed of ['bell', 'cancel']) {
  test(`the card that follows a typed "${typed}" is the tag's card: opened again it goes, and it says who decided`, async () => {
    await sendTag();
    for (let i = 0; i < 2; i += 1) {
      await open(KRISHNA);
      await press(KRISHNA, '👤 Change customer');
      await say(KRISHNA, typed);
    }
    assert.equal(see(KRISHNA).length, 3, 'the card he was sent, one map, one card');
    await approve(MUSA, 'Chinos');
    assert.deepEqual(see(KRISHNA), [byMusa, byMusa]);
  });
}

/** 🛂 Approvals is open on that person's phone: what they type is not a customer's name. */
const inbox = async (uid) => {
  await bot.sendMessage(uid, 'The menu', { reply_markup: { inline_keyboard: [[{ text: '🛂 Approvals', callback_data: 'act:approvals_inbox' }]] } });
  await press(uid, '🛂 Approvals');
  assert.equal(sessionStore.get(uid).type, 'approvals_inbox_flow');
};
const SEARCH = '[🔎 Search by name]';

test('with 🛂 Approvals open the customer list is for tapping; 🔎 Search by name closes that screen, and the typed name finds the customer', async () => {
  await sendTag({ shop: 'Blue gate' });
  await inbox(KRISHNA);
  const inboxCard = bot.screen(KRISHNA).at(-1).id;
  await open(KRISHNA);
  await press(KRISHNA, '👤 Name the customer');
  assert.ok(last(KRISHNA).includes('\nTap the customer.\n') && last(KRISHNA).includes(`\n${SEARCH}\n`), last(KRISHNA));
  await say(KRISHNA, 'zebra');
  assert.ok(!see(KRISHNA).some((m) => m.includes('"zebra"')), 'typed for something else');
  assert.equal(await press(KRISHNA, '🔎 Search by name'), 'Type part of the name.');
  const list = bot.screen(KRISHNA).find((m) => m.text.startsWith('👤 Name the customer'));
  assert.ok(draw(list).includes('\nTap the customer, or type part of the name.\n') && !draw(list).includes(SEARCH), draw(list));
  assert.ok(!bot.screen(KRISHNA).some((m) => m.id === inboxCard), 'the other screen is closed, not left with dead buttons');
  await say(KRISHNA, 'zebra');
  assert.ok(last(KRISHNA).includes('\n🔎 "zebra": 1 found.\n[Zebra Traders]\n'), last(KRISHNA));
  await press(KRISHNA, 'Zebra Traders');
  assert.deepEqual([row().customer_id, String(row().named_by)], ['c9', KRISHNA]);
});

test('🔎 Search by name for the person who tags: on "Whose shop is this?", and on an own waiting tag', async () => {
  fake._store.get('Customers').push(customer('c10', 'Yusuf Textiles', 'Kano office'));
  src('repositories/customersRepository').invalidateCache();
  const busy = () => sessionStore.set(ABDUL, { type: 'supply_req_flow', step: 'design' });
  const searched = async (pick) => {
    assert.equal(await press(ABDUL, '🔎 Search by name'), 'Type part of the name.');
    assert.ok(!see(ABDUL).some((m) => m.includes(SEARCH)));
    await say(ABDUL, 'yus');
    await press(ABDUL, pick);
  };
  await tile(ABDUL);
  busy();
  await controller.handleLocationMessage(bot, { ...from(ABDUL), location: { latitude: HERE.lat, longitude: HERE.lng, horizontal_accuracy: 18 } });
  assert.equal(sessionStore.get(ABDUL).type, 'supply_req_flow', 'the other screen stands until the button is tapped');
  await searched('Yusuf Textiles');
  assert.equal(row().customer_id, 'c10');

  const id = await sendTag({ shop: 'Blue gate' });
  await tile(ABDUL, '📨 My sent tags');
  busy();
  await press(ABDUL, `👤 Name ${T(id)}`, '👤 Name the customer');
  await searched('Yusuf Textiles');
  assert.deepEqual([row(id).status, row(id).customer_id], ['waiting', 'c10']);
});

test('once the customer list is left, by ⬅ Back, by a pick or by opening the tag again, a typed line is no search of it', async () => {
  await sendTag();
  await open(KRISHNA);
  for (const way of ['⬅ Back to the tag', 'Danjuma Stores', '📍 Open to approve']) {
    await press(KRISHNA, '👤 Change customer', way);
    await say(KRISHNA, 'garb');
    assert.ok(!heads(KRISHNA).some((h) => h.startsWith('👤')), way);
  }
});

test('a line that is no name goes to its own door, and the customer list stays as it is', async () => {
  await sendTag();
  await open(KRISHNA);
  await press(KRISHNA, '👤 Change customer');
  const list = last(KRISHNA);
  for (const line of ['1112', '12,500', 'Stock 9006', 'AUDIT Kano office\n9006: 3']) {
    await say(KRISHNA, line);
    assert.ok(!/^(👤|That tag)/.test(last(KRISHNA)) && see(KRISHNA).includes(list), line);
  }
  await say(KRISHNA, 'danj');
  assert.ok(last(KRISHNA).includes('\n🔎 "danj": 1 found.\n'), 'a name is still the search');
});

test('what is typed belongs to what the admin touched last: a sale that waits for its payment, or the customer list', async (t) => {
  const events = src('events/approvalEvents');
  const { pendingEnrichment, lastTouchedWizard } = events._internals;
  t.after(() => { pendingEnrichment.clear(); lastTouchedWizard.clear(); });
  t.mock.method(src('repositories/approvalQueueRepository'), 'updateActionJSON', async () => true);
  await sendTag();
  await open(KRISHNA);
  await press(KRISHNA, '👤 Change customer');
  const list = last(KRISHNA);
  clock('2026-12-31T09:41:01Z');
  const sale = { requestId: 'R-A', user: ABDUL, status: 'pending', actionJSON: { action: 'sell_package', packageNo: '101', design: '9006', warehouse: 'Kano office', yards: 60, customer: 'Bello Fabrics' } };
  await events.startApprovalEnrichment(bot, KRISHNA, KRISHNA, 'R-A', sale, ABDUL, (await bot.sendMessage(KRISHNA, 'A sale', {})).message_id);
  await say(KRISHNA, '1500');
  await say(KRISHNA, 'Cash');
  const [wizard] = pendingEnrichment.values();
  assert.deepEqual([wizard.ratePerUnitByDesign, wizard.paymentMode], [{ 9006: 1500 }, 'Cash']);
  assert.ok(see(KRISHNA).includes(list), 'no search of the customers for "Cash"');
  clock('2026-12-31T09:41:02Z');
  await press(KRISHNA, '⬅ Back to the tag', '👤 Change customer');
  await say(KRISHNA, 'danj');
  assert.ok(last(KRISHNA).includes('\n🔎 "danj": 1 found.\n'));
});

test('an old customer list changes nothing, in words: a customer who is gone, one who is not listed, a tag that changed since', async () => {
  await sendTag();
  await open(KRISHNA);
  await press(KRISHNA, '👤 Change customer');
  const before = state();
  const halima = button(KRISHNA, 'Halima Textiles');
  const garba = button(KRISHNA, 'Garba & Sons');
  fake._store.get('Customers').splice(4, 1); // Halima Textiles
  assert.equal(await tap(KRISHNA, halima.data, halima.from), 'That customer is no longer on the customer list.');
  assert.equal(await forge(KRISHNA, `ay:1:${row().rev}:c99`), 'That customer is not on your list.');
  unchanged(before);
  await open(MUSA);
  await press(MUSA, '👤 Change customer', 'Danjuma Stores');
  assert.equal(await tap(KRISHNA, garba.data, garba.from), 'This tag changed since that list was drawn. Open it again.');
  assert.equal(row().customer_id, 'c2');
});

test('👤 Change customer on a tag that has one: no tick is carried over, and the cards the admins were sent follow', async () => {
  await sendTag({ by: MUSA, name: 'Garba & Sons', ticks: ['Senator'] });
  const id = await sendTag({ place: 'Kwari shop', north: 30 });
  await open(KRISHNA, 'TR');
  await press(KRISHNA, '👤 Change customer');
  assert.ok(last(KRISHNA).startsWith(card(`👤 Change the customer · ${T(id)}`, 'Now: Bello Fabrics', 'Tap the customer, or type part of the name.', 'page 1 of 2', '[Bello Fabrics] ')));
  await tab.flush();
  await press(KRISHNA, 'Garba & Sons');
  assert.ok(tab._internals.state().dirty, 'the ShopTags tab is marked for writing');
  assert.deepEqual([row(id).customer_id, String(row(id).named_by), row(id).status], ['c3', KRISHNA, 'waiting']);
  const near = '⚠️ 30 m from another place of Garba & Sons (Musa, 31-Dec-2026)';
  assert.equal(last(KRISHNA), card(`🏪 ${T(id)} · Garba & Sons · Kwari shop`, AT, near, UNTICKED));
  const notice = card(`🏪 Shop tag to approve · ${T(id)}`, FROM, '👤 Garba & Sons · Kwari shop', near, OPEN);
  assert.equal(see(MUSA).at(-1), notice);
  assert.equal(see(KRISHNA).at(-3), notice, 'his own too, with no way to the menu on it: a decision is written there later');
});

for (const [what, change] of [
  ['switched off', (rows) => { rows[1][9] = 'inactive'; }],
  ['merged into another', (rows) => { rows[1][9] = 'Merged'; }],
  ['whose own request was rejected', (rows) => { rows[1][9] = 'Rejected'; }],
  ['no longer on the sheet', (rows) => { rows.splice(1, 1); }],
]) {
  test(`a customer ${what}: nothing is approved, in words, until the customer is changed`, async () => {
    await sendTag();
    await open(KRISHNA, 'TR');
    change(fake._store.get('Customers')); // on the sheet, by hand: the bot is not told
    const before = state();
    const shown = last(KRISHNA);
    assert.equal(await press(KRISHNA, '✅ Approve under TR'), 'That customer is no longer on the customer list. Tap 👤 Change customer.');
    unchanged(before);
    assert.equal(last(KRISHNA), shown);
    await press(KRISHNA, '👤 Change customer');
    assert.ok(!last(KRISHNA).includes('[Bello Fabrics]'), 'that customer is not offered');
    await press(KRISHNA, 'Danjuma Stores', '☐ TR', '✅ Approve under TR');
    assert.deepEqual([row().status, row().customer_id], ['approved', 'c2']);
  });
}

test('while the customer list cannot be read nothing is approved, in words; afterwards the same button approves', async () => {
  await sendTag();
  await open(KRISHNA, 'TR');
  const before = state();
  const approveIt = button(KRISHNA, '✅ Approve under TR');
  unreadable.add('Customers');
  assert.equal(await press(KRISHNA, '✅ Approve under TR'), 'The customer list could not be read just now. Nothing was approved. Tap again in a moment.');
  await press(KRISHNA, '👤 Change customer');
  assert.equal(last(KRISHNA), card('👤 Change the customer · T-0001', 'Now: Bello Fabrics', 'The customer list could not be read just now.', '[🔄 Try again]', '[⬅ Back to the tag]'));
  assert.equal(await press(KRISHNA, '🔄 Try again'), 'The customer list could not be read just now. Try again in a minute.');
  unchanged(before);
  unreadable.clear();
  await press(KRISHNA, '🔄 Try again');
  assert.ok(last(KRISHNA).includes('\n[Bello Fabrics] [Danjuma Stores]\n'));
  await tap(KRISHNA, approveIt.data, approveIt.from);
  assert.deepEqual([row().status, row().categories], ['approved', ['TR']]);
});

/* ── a tag that waited long (rule 27), and a map that cannot be sent ── */

/** A tag that Abdul sent on that day, opened by Krishna on 31-Dec with these ticks. */
async function openOld(sentOn, ...ticks) {
  clock(sentOn);
  await sendTag();
  clock(NOW);
  await open(KRISHNA, ...ticks);
}

test('a tag that waited 20 days asks first: ⬅ Back keeps the ticks, ✅ Approve anyway approves under them', async () => {
  gate.forceDays(14);
  await openOld('2026-12-11T09:00:00Z', 'Cashmere', 'TR');
  const opened = last(KRISHNA);
  const before = state();
  await press(KRISHNA, '✅ Approve under Cashmere, TR');
  assert.equal(last(KRISHNA), card('⚠️ This tag has waited 20 days', 'T-0001 · Bello Fabrics', 'From Abdul · sent 11-Dec-2026', '[✅ Approve anyway] [⬅ Back]'));
  await press(KRISHNA, '⬅ Back');
  assert.equal(last(KRISHNA), opened);
  unchanged(before);
  await press(KRISHNA, '✅ Approve under Cashmere, TR', '✅ Approve anyway');
  assert.deepEqual([row().status, row().categories], ['approved', ['Cashmere', 'TR']]);
  assert.deepEqual(told(ABDUL), ['✅ Approved by Krishna · T-0001 · Bello Fabrics · Cashmere, TR']);
});

test('✅ Approve anyway is no way round the other checks: a customer who is gone, a tag that changed', async () => {
  gate.forceDays(14);
  await openOld('2026-12-11T09:00:00Z', 'TR');
  const opened = last(KRISHNA);
  fake._store.get('Customers')[1][9] = 'inactive';
  assert.equal(await press(KRISHNA, '✅ Approve under TR', '✅ Approve anyway'), 'That customer is no longer on the customer list. Tap 👤 Change customer.');
  assert.equal(last(KRISHNA), opened, 'the tag again, where 👤 Change customer is');
  await press(KRISHNA, '✅ Approve under TR');
  await open(MUSA);
  await press(MUSA, '👤 Change customer', 'Danjuma Stores');
  assert.equal(await press(KRISHNA, '✅ Approve anyway'), 'This tag changed since the card was drawn. Check it again.');
  assert.deepEqual([row().status, heads(KRISHNA).at(-1)], ['waiting', '🏪 T-0001 · Danjuma Stores']);
});

for (const [days, sentOn, asks] of [[13, '2026-12-18T09:00:00Z', false], [14, '2026-12-17T09:00:00Z', true]]) {
  test(`a tag that waited ${days} days is ${asks ? 'asked about' : 'approved at once'} (the limit is Settings APPROVAL_OLD_DAYS, 14)`, async () => {
    gate.forceDays(null);
    await openOld(sentOn, 'TR');
    repo._internals.age(1, 'tagged_at', 5 * DAY); // it was saved five days before it was sent: the Send counts
    await press(KRISHNA, '✅ Approve under TR');
    assert.deepEqual([row().status, heads(KRISHNA).at(-1)], asks ? ['waiting', '⚠️ This tag has waited 14 days'] : ['approved', '🏪 T-0001 · Bello Fabrics']);
  });
}

test('the map cannot be sent: only ❌ Reject is offered, no approve is possible; opened again with its map it is', async () => {
  await sendTag();
  bot.mapsFail = true;
  await open(KRISHNA);
  const noMap = card('🏪 T-0001 · Bello Fabrics', AT, '🗺 The map could not be sent just now. Tap ⬅ Waiting tags and open it again.', '[❌ Reject]', '[⬅ Waiting tags]');
  assert.equal(last(KRISHNA), noMap);
  assert.ok(logs.some((l) => l.includes('the map of T-0001 could not be sent')));
  const before = state();
  await press(KRISHNA, '❌ Reject', '⬅ Back');
  assert.equal(last(KRISHNA), noMap, 'no category comes back without the map');
  for (const verb of ['ok', 'oy']) assert.equal(await forge(KRISHNA, `${verb}:1:${row().rev}:1`), 'Its map was not shown to you yet. Open the tag again.');
  assert.equal(last(KRISHNA), noMap);
  unchanged(before);
  bot.mapsFail = false;
  await press(KRISHNA, '⬅ Waiting tags', /^T-0001/);
  assert.deepEqual(heads(KRISHNA), ['🏪 Shop tag to approve · T-0001', '(map)', '🏪 T-0001 · Bello Fabrics']);
  await press(KRISHNA, '☐ TR', '✅ Approve under TR');
  assert.equal(row().status, 'approved');
});

/* ── rejecting ─────────────────────────────────────────────────────── */

test('❌ Reject asks for one reason and rejects nothing by itself; ⬅ Back goes back to the tag', async () => {
  await sendTag({ place: 'Kwari shop' });
  await open(KRISHNA);
  const opened = last(KRISHNA);
  const before = state();
  await press(KRISHNA, '❌ Reject');
  assert.equal(last(KRISHNA), card('❌ Reject T-0001 · Bello Fabrics · Kwari shop?', 'Pick the reason. The person who tagged is told.', '[Not relevant] [Wrong customer]', '[Already tagged] [Wrong position]', '[⬅ Back]'));
  const first = button(KRISHNA, 'Not relevant').data;
  for (const k of ['4', '-1', 'x', '']) assert.equal(await forge(KRISHNA, first.replace('tgs:ax:1:0', `ax:1:${k}`)), 'Pick one of the reasons.', k);
  await press(KRISHNA, '⬅ Back');
  assert.equal(last(KRISHNA), opened);
  unchanged(before);
});

for (const [reason, tag, whose] of [['Not relevant', { later: 'Blue gate' }, '"Blue gate"'], ['Wrong customer', {}, 'Bello Fabrics'],
  ['Already tagged', { place: 'Kwari shop' }, 'Bello Fabrics · Kwari shop'], ['Wrong position', {}, 'Bello Fabrics']]) {
  test(`❌ Reject · ${reason}: the stored position is gone, every card says who and why, the maps go, the person who tagged is told`, async () => {
    await sendTag(tag);
    await open(MUSA);
    await open(KRISHNA);
    unreadable.add('Customers'); // a rejection asks nothing of the customer list
    clock(LATER);
    await press(KRISHNA, '❌ Reject', reason);
    assert.deepEqual([row().status, row().reject_reason, String(row().decided_by)], ['rejected', reason, KRISHNA]);
    assert.ok(row().lat === null && row().lng === null && row().accuracy_m === null && (await repo.positionOf(1)) === null, 'the stored position is gone');
    const record = card(`🏪 T-0001 · ${whose}`, `❌ Rejected by Krishna · ${reason} · 31-Dec-2026 11:05`);
    assert.deepEqual(see(KRISHNA), [record, `${record}\n[⬅ Waiting tags]`]);
    assert.deepEqual(see(MUSA), [record, record]);
    assert.deepEqual(told(ABDUL), [`❌ Rejected by Krishna · T-0001 · ${reason}`]);
  });
}

test('the bot stops right after a decision was written: the next tick closes the cards and the maps too', async () => {
  await sendTag();
  await open(MUSA);
  await repo.reject(1, KRISHNA, 'Wrong position'); // written; the bot is replaced before anybody is told
  clock(LATER);
  await src('services/shopTagTick').tick(bot);
  assert.deepEqual(told(ABDUL), ['❌ Rejected by Krishna · T-0001 · Wrong position']);
  const record = card('🏪 T-0001 · Bello Fabrics', '❌ Rejected by Krishna · Wrong position · 31-Dec-2026 10:41');
  assert.deepEqual([see(MUSA), see(KRISHNA)], [[record, record], [record]]);
});

/* ── the waiting list ──────────────────────────────────────────────── */

test('⬅ Waiting tags: the card and its map go, the list is a new message, and another admin\'s decision never writes over it', async () => {
  await sendTag();
  await open(KRISHNA);
  const opened = bot.screen(KRISHNA).at(-1).id;
  const back = button(KRISHNA, '⬅ Waiting tags');
  await Promise.all([1, 2].map(() => tap(KRISHNA, back.data, back.from))); // a double tap draws one list
  const list = card('⏳ Shop tags waiting · 1', 'Oldest first. Tap one to open it.', '[T-0001 · Abdul · Bello Fabrics · 0 min]', '[⬅ Approvals] [🏠 Menu]');
  assert.deepEqual(see(KRISHNA).slice(1), [list], 'under the card he was sent: the list alone');
  assert.ok(bot.screen(KRISHNA).at(-1).id > opened);
  await approve(MUSA, 'Chinos');
  assert.deepEqual(see(KRISHNA), [byMusa, list]);
  await press(KRISHNA, /^T-0001/); // the old list still names it
  assert.deepEqual(see(KRISHNA), [byMusa, `${byMusa}\n[⬅ Waiting tags]`]);
  await press(KRISHNA, '⬅ Waiting tags');
  assert.equal(last(KRISHNA), card('⏳ Shop tags waiting · 0', 'Nothing waits.', '[⬅ Approvals] [🏠 Menu]'));
});

test('Telegram was not reached when another admin decided: the card that he then turned into the list is not written over', async (t) => {
  await sendTag();
  await open(KRISHNA);
  const { editMessageText } = bot;
  const cut = t.mock.method(bot, 'editMessageText', async (text, o) => { if (String(o.chat_id) === KRISHNA) throw new Error('read ECONNRESET'); return editMessageText(text, o); });
  await approve(MUSA, 'Chinos');
  cut.mock.restore();
  await press(KRISHNA, '☐ TR', '⬅ Waiting tags'); // the old chip: who decided; then the list, in place
  const list = last(KRISHNA);
  clock(LATER);
  await src('services/shopTagTick').tick(bot);
  assert.deepEqual(see(KRISHNA), [byMusa, list]);
});

test('the waiting list: oldest first whatever the numbers, eight a page; a tag opened from it takes the list down', async () => {
  const waited = [[5 * MIN, '5 min'], [3 * DAY, '3d'], [59 * MIN, '59 min'], [47 * HOUR, '47h'], [49 * HOUR, '2d'], [60 * MIN, '1h'], [26 * HOUR, '26h'], [8 * DAY, '8d'], [0, '0 min'], [5 * DAY, '5d']];
  const tags = [];
  for (const [i, [ms, age]] of waited.entries()) {
    const whose = { 1: 'Danjuma Stores · Kwari shop', 5: '"Blue gate"' }[i] || KANO[i % 8]; // a place with a name · no customer yet
    const id = await sendTag(i === 5 ? { shop: 'Blue gate' } : { name: KANO[i % 8], place: i === 1 ? 'Kwari shop' : '' });
    repo._internals.age(id, 'sent_at', ms);
    tags.push({ id, ms, line: `[${T(id)} · Abdul · ${whose} · ${age}]` });
  }
  clock('2026-12-31T09:41:01Z');
  const lines = tags.slice().sort((a, b) => b.ms - a.ms).map((t) => t.line);
  const list = (n, ...rest) => card(`⏳ Shop tags waiting · ${n}`, 'Oldest first. Tap one to open it.', ...rest, '[⬅ Approvals] [🏠 Menu]');
  await tile(KRISHNA, '⏳ Waiting tags (10)');
  assert.equal(last(KRISHNA), list(10, 'page 1 of 2', ...lines.slice(0, 8), '[Next ▶]'));
  const next = button(KRISHNA, 'Next ▶');
  await press(KRISHNA, 'Next ▶');
  const page2 = list(10, 'page 2 of 2', ...lines.slice(8), '[◀ Back]');
  assert.equal(last(KRISHNA), page2);
  await press(KRISHNA, lines[8].slice(1, -1), '⬅ Waiting tags');
  assert.equal(last(KRISHNA), page2, 'back on the page the tag was opened from');
  next.from = bot.screen(KRISHNA).at(-1).id;
  await approve(MUSA, 'TR'); // the two tags he was sent last: waiting 5 days and 0 min
  await approve(MUSA, 'TR');
  await tap(KRISHNA, next.data, next.from); // a page that is no longer there
  assert.equal(last(KRISHNA), list(8, ...lines.filter((l) => !/ · (5d|0 min)\]$/.test(l))));
  await press(KRISHNA, lines[0].slice(1, -1)); // the oldest
  assert.deepEqual(heads(KRISHNA).slice(-2), ['(map)', `🏪 ${T(tags[7].id)} · Okoro Clothing`]);
  assert.ok(!heads(KRISHNA).some((h) => /^(⏳|👇)/.test(h)), 'neither the list nor the line of the Share button is left behind');
});

/* ── who may not ───────────────────────────────────────────────────── */

const everyVerb = (id, rev) => [`ao:${id}`, `av:${id}:1:${rev}`, `ok:${id}:${rev}:1`, `oy:${id}:${rev}:1`, `ar:${id}`, `ax:${id}:0:${rev}`, `an:${id}`, `an:${id}:0:x`, `ay:${id}:${rev}:c2`];

test('an admin never decides a tag of their own (sent before they were an admin); another admin does', async () => {
  await repo.openWait(KRISHNA);
  const { id } = await repo.takePosition({ by: KRISHNA, ...HERE, accuracy: 18, messageId: 1, at: new Date() });
  await repo.setCustomer(id, KRISHNA, { customerId: 'c1', customerName: 'Bello Fabrics' });
  await repo.send(id, KRISHNA, ['Cashmere', 'Chinos', 'Gaberdine', 'Senator', 'TR']);
  await tile(KRISHNA, '⏳ Waiting tags (1)');
  const before = state();
  const shown = see(KRISHNA);
  assert.equal(await press(KRISHNA, /^T-0001/), 'Your own tag is decided by another admin.');
  for (const v of everyVerb(id, row().rev)) assert.equal(await forge(KRISHNA, v), 'Your own tag is decided by another admin.', v);
  assert.deepEqual([see(KRISHNA), maps()], [shown, 0]);
  unchanged(before);
  await tile(MUSA, '⏳ Waiting tags (1)', /^T-0001/, '☐ TR', '✅ Approve under TR');
  assert.deepEqual(told(KRISHNA), ['✅ Approved by Musa · T-0001 · Bello Fabrics · TR']);
});

test('an employee, a marketer and an admin of the Users sheet only get nothing from any admin button: no list, no map, no change', async () => {
  const id = await sendTag();
  const before = state();
  for (const uid of [ABDUL, BALA, CHIDI, DELE]) {
    const shown = see(uid);
    for (const v of ['wl', 'wl:1', `wb:${id}`, ...everyVerb(id, row().rev)]) assert.equal(await tap(uid, `tgs:${v}`, 1001), 'Only an admin can do this.', `${uid} ${v}`);
    assert.deepEqual(see(uid), shown);
  }
  unchanged(before);
  assert.equal(maps(), 0);
});

test('a tag that was saved and not sent is not there for an admin: no list names it, no map, no change', async () => {
  const id = await sendTag({ keep: true });
  await bot.sendMessage(KRISHNA, 'An earlier message', {});
  const before = state();
  for (const v of everyVerb(id, row().rev)) assert.equal(await forge(KRISHNA, v), 'This tag is no longer there.', v);
  assert.deepEqual([see(KRISHNA), maps()], [['An earlier message'], 0]);
  await forge(KRISHNA, 'wl');
  assert.ok(last(KRISHNA).startsWith('⏳ Shop tags waiting · 0\nNothing waits.'));
  unchanged(before);
});

test('a forged tap approves nothing: no category, one beyond the list, a word, another state of the tag, a number that is no tag', async () => {
  await sendTag();
  await open(KRISHNA, 'TR');
  const before = state();
  const rev = Number(row().rev);
  for (const verb of ['ok', 'oy']) { // w = a sixth category, where there are five; x = the first one and that one
    for (const mask of ['', ':', ':0', ':w', ':x', ':hello', ':zzzzzzzz', ':!!', ':-1', ':1.5', ': 1']) assert.equal(await forge(KRISHNA, `${verb}:1:${rev}${mask}`), 'Tick a category first.', `${verb}${mask}`);
    for (const r of [rev - 1, rev + 1, 0, 'x', '']) assert.equal(await forge(KRISHNA, `${verb}:1:${r}:1`), 'This tag changed since the card was drawn. Check it again.', `${verb} ${r}`);
    for (const t of ['99', 'x', '']) assert.equal(await forge(KRISHNA, `${verb}:${t}:${rev}:1`), 'This tag is no longer there.', `${verb} ${t}`);
  }
  unchanged(before);
});

test('nothing is decided from a group, nor while 🏪 Tag a Shop is switched off', async () => {
  await sendTag();
  await open(KRISHNA, 'TR');
  const before = state();
  const approveIt = button(KRISHNA, '✅ Approve under TR');
  assert.equal(await tap(KRISHNA, approveIt.data, approveIt.from, { id: -100777, type: 'group' }), '🏪 Tag a Shop works in your own chat with the bot.');
  fake._store.get('Settings').push(['SHOP_TAG_ENABLED', '0', '']);
  src('repositories/settingsRepository').invalidateCache();
  for (const label of ['✅ Approve under TR', '❌ Reject', '📍 Open to approve']) assert.equal(await press(KRISHNA, label), '🏪 Tag a Shop is switched off for now.');
  unchanged(before);
});

test('a decision leaves another open flow alone: ➕ Add Contact still waits for the name it asked for', async () => {
  await sendTag();
  sessionStore.set(KRISHNA, { type: 'add_customer_flow', step: 'name', flowMessageId: 1 });
  await open(KRISHNA);
  await press(KRISHNA, '👤 Change customer');
  assert.ok(last(KRISHNA).includes('\nTap the customer.\n'), 'no word of typing: a typed name is the other flow\'s');
  await press(KRISHNA, 'Danjuma Stores', '⬅ Waiting tags', /^T-0001/, '☐ TR', '✅ Approve under TR', '⬅ Waiting tags');
  assert.deepEqual([row().status, row().customer_id, (sessionStore.get(KRISHNA) || {}).type], ['approved', 'c2', 'add_customer_flow']);
});

/* ── the snapshot tab ──────────────────────────────────────────────── */

test('a decision marks the ShopTags tab: its next rewrite has the status and who decided, and no position', async () => {
  await sendTag({ place: 'Kwari shop' });
  await sendTag({ name: 'Danjuma Stores', ticks: ['Senator'] });
  await tab.flush();
  const onTab = () => { const [head, ...rows] = fake._store.get('ShopTags'); return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]]))); };
  assert.deepEqual(onTab().map((r) => [r.tag, r.status, r.decided_by]), [['T-0001', 'waiting', ''], ['T-0002', 'waiting', '']]);
  clock(LATER);
  await approve(MUSA, 'Cashmere', 'TR'); // the newer one
  assert.ok(tab._internals.state().dirty && tab._internals.state().armed, 'the approval marks the tab, and its rewrite is on its way');
  await tab.flush();
  await open(KRISHNA);
  await press(KRISHNA, '❌ Reject', 'Wrong position');
  assert.ok(tab._internals.state().dirty, 'the rejection marks the tab');
  assert.deepEqual(await tab.flush(), { wrote: 2 });
  const both = { shop_name: '', tagged_by: 'Abdul (4242)', tagged_at: '31-Dec-2026 10:41', sent_at: '31-Dec-2026 10:41', decided_at: '31-Dec-2026 11:05', near: '', written_at: '31-Dec-2026 11:05', removed_by: '', removed_at: '' };
  assert.deepEqual(onTab(), [
    { tag: 'T-0001', status: 'rejected', customer_id: 'c1', customer: 'Bello Fabrics', place_name: 'Kwari shop', categories: '', tagger_ticks: '', decided_by: 'Krishna (777)', reason: 'Wrong position', ...both },
    { tag: 'T-0002', status: 'approved', customer_id: 'c2', customer: 'Danjuma Stores', place_name: '', categories: 'Cashmere, TR', tagger_ticks: 'Senator', decided_by: 'Musa (888)', reason: '', ...both },
  ]); // afterEach searches every cell of every sheet for the position
});
