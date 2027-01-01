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
/** What is on each phone: the message, its text, its buttons. */
function newPhones() {
  bot = createFakeBot(); phones = new Map(PEOPLE.map((u) => [u, new Map()]));
  const of = (chat) => phones.get(String(chat)) || new Map();
  const rows = (o) => (o && o.reply_markup && o.reply_markup.inline_keyboard) || [];
  const wrap = (m, then) => { const real = bot[m].bind(bot); bot[m] = async (...a) => { const out = await real(...a); then(out, ...a); return out; }; };
  wrap('sendMessage', (m, chat, text, o) => of(chat).set(m.message_id, { id: m.message_id, text, rows: rows(o) }));
  wrap('sendLocation', (m, chat) => of(chat).set(m.message_id, { id: m.message_id, text: '<map>', rows: [] }));
  wrap('editMessageText', (_, text, o) => of(o.chat_id).set(o.message_id, { id: o.message_id, text, rows: rows(o) }));
  wrap('deleteMessage', (_, chat, id) => of(chat).delete(id));
}
const reads = (uid) => [...phones.get(uid).values()].map((m) => m.text);
const labels = (uid) => [...phones.get(uid).values()].at(-1).rows.flat().map((b) => b.text);
const press = (uid, data, id) => controller.handleCallbackQuery(bot, { id: `q${n += 1}`, data, from: { id: Number(uid) }, message: { chat: { id: Number(uid) }, message_id: id } });
function tap(uid, label) {
  const on = [...phones.get(uid).values()].reverse().find((m) => m.rows.flat().some((b) => b.text === label));
  assert.ok(on, `no button ${label}:\n${reads(uid).join('\n--\n')}`);
  return press(uid, on.rows.flat().find((b) => b.text === label).callback_data, on.id);
}
const tile = (uid) => press(uid, 'act:tag_shop', 500);
const share = (uid) => controller.handleLocationMessage(bot, {
  message_id: 7000 + (n += 1), date: Math.floor(Date.now() / 1000), from: { id: Number(uid) }, chat: { id: Number(uid), type: 'private' },
  location: { latitude: 12.345678, longitude: 8.765432, horizontal_accuracy: 18 },
});
const say = (uid, text) => controller.handleMessage(bot, { message_id: 7000 + (n += 1), text, from: { id: Number(uid), first_name: 'X' }, chat: { id: Number(uid), type: 'private' } });
const never = () => new Promise(() => {});

test.beforeEach(() => {
  for (const [name, rows] of Object.entries(seed())) fake._store.set(name, rows);
  for (const r of ['users', 'customers', 'settings', 'departments']) src(`repositories/${r}Repository`).invalidateCache();
  repo._internals.useMemory(true); repo._internals.reset(); repo._internals.setNow(null);
  shopTags._internals.resetEnabled(); ticker._reset();
  for (const id of PEOPLE) sessionStore.clear(id);
  flow._internals.screen1.clear(); flow._internals.ended.clear(); flow._internals.setTurnMs(90000);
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
  ticker.tick(bot);
  await new Promise((r) => { setImmediate(r); });
  assert.equal((await ticker.tick(bot)).skipped, 'running');
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 16 * 60 * 1000);
  hang = false;
  assert.equal((await ticker.tick(bot)).skipped, undefined);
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
  await ticker.tick(bot);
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
/** Another screen of the bot whose half hour ended seconds ago: the minutely look has not seen it yet. */
async function ranOut(uid, session) { sessionStore.set(uid, { type: 'supply_req_flow', step: 'design', ...session, ttlMs: 1 }); await new Promise((r) => { setTimeout(r, 5); }); }
const deleted = (uid) => bot.calls.filter((c) => c.method === 'deleteMessage' && String(c.args.chatId) === uid).map((c) => c.args.messageId);

test('a tile tapped on the card of a screen that ran out a moment ago: what is drawn there stays', async (t) => {
  sessionJanitor.start(bot);
  try {
    for (const [uid, data, head] of [[ABDUL, 'act:my_requests', '📨'], [KRISHNA, 'act:approvals_inbox', '🛂'], [ABDUL, 'act:tag_shop', '🏪 Tag a shop'], [KRISHNA, 'tgs:wl', '⏳ Shop tags waiting']]) {
      bot.calls.length = 0;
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
  await ticker.tick(bot); // the admins are told by the next look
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
