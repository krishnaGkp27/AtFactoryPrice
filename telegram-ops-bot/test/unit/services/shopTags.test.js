'use strict';

/**
 * TAG-1 — src/services/shopTags.js: who may tag and who decides, the customers a person is shown, the settings,
 * the categories, and the messages that follow a move (BUSINESS_RULES 30; specs/TAG-1_SHOP_TAG.md, 3, 5, 7, 11).
 *
 * The store is the repository's in-memory twin and the sheets are the harness fakes: no credentials, no network,
 * no database, no controller. Every test runs as if it were 31-Dec-2026 10:41 in Lagos; after each one every
 * message and log line is searched for the made-up position, which every error of the fake Telegram carries too.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545,4747,4848'; // 4747 is switched off on the Users sheet, 4848 has no row there
process.env.DATABASE_URL = ''; // never a real database, whatever the machine has set

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../../helpers/fakeBot');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

/* ── the sheets ── */

const USERS = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs'];
const CUSTOMERS = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const LOCATIONS = ['name', 'location', 'kind', 'status', 'notes', 'updated_by', 'updated_at'];
const SETTINGS = ['Key', 'Value', 'UpdatedAt'];
const user = (id, name, role, stores = '', status = 'active') => [id, name, role, '', 'basic', status, '', 'Sales', stores, '', ''];
const customer = (id, name, stores, status = 'Active', aliases = '[]') => [id, name, '', '', 'Retail', 0, 0, 'COD', '', status, '', '', aliases, stores, ''];
const SEED = {
  Users: [USERS,
    user('777', 'Krishna', 'admin'), user('888', 'Musa', 'admin'),
    user('4545', 'Dele', 'admin', 'Kano office'), // an admin on the Users sheet only
    user('4242', 'Abdul', 'employee', 'Kano office'), user('4444', 'Chidi', 'employee'), user('4747', 'Femi', 'employee', 'Kano office', 'inactive'),
    user('4343', 'Bala', 'marketer', 'Kano office'), user('4646', 'Efe', 'salesman', 'Kano office')],
  Customers: [CUSTOMERS,
    customer('c1', 'Bello Fabrics', 'Kano office'), customer('c2', 'Danjuma Stores', 'Kano office', 'Active', '["Dan Kwari"]'),
    customer('c3', 'Garba & Sons', 'Lagos, Kano office'), customer('c4', 'Halima Textiles', 'Lagos'),
    customer('c5', 'Ibrahim Tex', ''), // no store on record: offered everywhere
    customer('c6', 'Lawal Stores', 'Kano office', 'inactive'), customer('c7', 'Nasiru Fabrics', 'Kano office', 'Merged'),
    customer('c8', 'Okoro Clothing', 'Kano depot')],
  Settings: [SETTINGS], Locations: [LOCATIONS], Inventory: [[]], PendingUsers: [[]],
};

const failing = new Set(); // the tabs whose read is refused
const fake = createFakeSheets(SEED);
const readRange = fake.readRange.bind(fake);
fake.readRange = async (tab, range) => {
  if (failing.has(tab)) throw new Error('read refused (test)');
  return readRange(tab, range);
};
installFakeSheets(fake); // binds the wrapper above

const src = (file) => require(path.join(SRC, file));
const config = src('config');
const auth = src('middlewares/auth');
const repo = src('repositories/shopTagsRepository');
const categoriesRepository = src('repositories/designCategoriesRepository');
const approvalCards = src('services/approvalCards');
const snapshot = src('services/shopTagSheet')._internals;
const tick = src('services/shopTagTick');
const shopTags = src('services/shopTags');
const caches = ['users', 'customers', 'settings', 'locations', 'inventory', 'designCategories'].map((n) => src(`repositories/${n}Repository`));
const dropCaches = () => caches.forEach((c) => c.invalidateCache());

const put = (tab, rows) => { fake._store.set(tab, rows.map((r) => [...r])); dropCaches(); };
/** The Settings tab holds these SHOP_TAG_ cells and nothing else. */
const cells = (values) => put('Settings', [SETTINGS, ...Object.entries(values).map(([key, v]) => [`SHOP_TAG_${key}`, v, ''])]);
const unreadable = (tab) => { failing.add(tab); dropCaches(); };
/** One cell changed by hand in the sheet: no cache of the bot is told. */
function edit(tab, id, column, value) {
  const [header, ...rows] = fake._store.get(tab);
  rows.find((r) => r[0] === id)[header.indexOf(column)] = value;
}

/* ── tags ── */

const LAT = 12.345678;
const LNG = 8.765432;
const TWELVE_METRES = 0.000108; // to the north
const NOW = new Date('2026-12-31T09:41:00Z'); // 10:41 in Lagos
const OPTIONS = ['Cashmere', 'Chinos', 'Gaberdine', 'Senator', 'TR'];
const BELLO = { customerId: 'c1', customerName: 'Bello Fabrics' };
const DANJUMA = { customerId: 'c2', customerName: 'Danjuma Stores' };
const clock = (at) => repo._internals.setNow(() => at);
let shared = 0; // the number of the last position message

/** A tag as the flow saves it: the tile opened, a position shared, every answer stored. */
async function savedTag(by, { who = BELLO, shop = null, place = '', ticks = [], north = 0, at = NOW } = {}) {
  clock(at);
  await repo.openWait(by);
  const { id } = await repo.takePosition({ by, lat: LAT + north, lng: LNG, accuracy: 18, messageId: shared += 1, at });
  if (shop) await repo.setShop(id, by, shop); else await repo.setCustomer(id, by, who);
  if (place) await repo.setPlaceName(id, by, place);
  await repo.setOptions(id, by, OPTIONS);
  for (const name of ticks) await repo.toggleHint(id, by, name);
  return id;
}
async function waitingTag(by, o) {
  const id = await savedTag(by, o);
  await repo.send(id, by, OPTIONS);
  return repo.get(id);
}
/** An admin's own save: a place at once. */
async function ownPlace(admin, o) {
  const id = await savedTag(admin, o);
  await repo.ownSave(id, admin, ['Cashmere']);
  clock(NOW);
  return repo.get(id);
}
async function decided(tag, by, reason) {
  if (reason) await repo.reject(tag.id, by, reason);
  else await repo.approve(tag.id, by, { rev: tag.rev, categories: ['Cashmere', 'TR'] });
  return repo.get(tag.id);
}
/** What the tick finds five minutes later: `waiting` (admins not told) · `own` · `decided` (tagger not told). */
async function owed(list) {
  clock(new Date(NOW.getTime() + 300000));
  const ids = (await repo.owed({ graceSec: 120 }))[list].map((t) => t.id);
  clock(NOW);
  return ids;
}

/* ── what the bot said ── */

const bots = [];
const logged = [];
src('utils/logger').addSink(({ level, msg }) => logged.push(`${level} ${msg}`));

/** An error that repeats Telegram's whole answer, as an unreadable one does: the card of an opened tag is a reply to its map. */
const refusal = () => new Error(`refused (test): {"reply_to_message":{"location":{"latitude":${LAT},"longitude":${LNG}}}}`);
/** A recording bot. `refuses(method, chat, text)` = the calls Telegram turns down. */
function newBot(refuses = () => false) {
  const bot = createFakeBot();
  for (const method of ['sendMessage', 'editMessageText', 'deleteMessage']) {
    const real = bot[method].bind(bot);
    bot[method] = async (a, b, c) => {
      const [chat, text] = method === 'editMessageText' ? [b.chat_id, a] : [a, b];
      if (refuses(method, String(chat), String(text))) throw refusal();
      return real(a, b, c);
    };
  }
  // one person the Users sheet does not know, by the name they gave Telegram
  bot.getChat = async (chat) => { if (String(chat) !== '9999') throw new Error('no such chat'); return { first_name: 'Tunde', last_name: 'K' }; };
  bots.push(bot);
  return bot;
}
const sent = (bot) => bot.callsTo('sendMessage').map((c) => [String(c.args.chatId), c.args.text]);
const edits = (bot) => bot.callsTo('editMessageText').map((c) => [String(c.args.opts.chat_id), c.args.opts.message_id, c.args.text]);
const deletes = (bot) => bot.callsTo('deleteMessage').map((c) => [String(c.args.chatId), c.args.messageId]);
/** The labels under every message sent or edited: [] = no button. */
const buttons = (bot) => bot.calls.filter((c) => c.args.opts).map((c) => c.args.opts.reply_markup.inline_keyboard.flat().map((b) => b.text));

test.beforeEach(async () => {
  failing.clear();
  for (const [tab, rows] of Object.entries(SEED)) put(tab, rows);
  config.access.adminIds = ['777', '888'];
  repo._internals.useMemory(true);
  repo._internals.reset();
  clock(NOW);
  shopTags._internals.resetEnabled();
  for (const ids of Object.values(shopTags._internals.unsure)) ids.clear();
  shopTags._internals.resetMissed();
  snapshot.reset();
  approvalCards._resetNameCacheForTests();
  await auth.invalidate(); // the Users-sheet admins are known, as in the running bot
  bots.length = 0;
  logged.length = 0;
});
test.afterEach(() => {
  snapshot.reset(); // its one-minute timer
  const said = JSON.stringify([bots.map((b) => b.calls), logged]);
  for (const digits of ['12.345', '8.7654', '345678', '345786', '765432']) assert.ok(!said.includes(digits), 'a position was written into a message or a log line');
});

/* ── who ── */

test('an admin is an id of ADMIN_IDS, as text or as a number; the admin role on the Users sheet makes none', () => {
  for (const id of ['777', 777, '888']) assert.equal(shopTags.isRailwayAdmin(id), true, String(id));
  for (const id of ['4242', '77', '7770', ' 777', '', null, undefined]) assert.equal(shopTags.isRailwayAdmin(id), false, `"${id}"`);
  assert.equal(auth.isAdmin('4545'), true, 'the rest of the bot takes Dele for an admin');
  assert.equal(shopTags.isRailwayAdmin('4545'), false);
  config.access.adminIds = [777];
  assert.equal(shopTags.isRailwayAdmin('777'), true, 'the list itself may hold a number');
});

test('adminsExcept: every Railway admin but the ids given, always as text', () => {
  const both = ['777', '888'];
  for (const [except, want] of [[undefined, both], [null, both], [[777], ['888']], [['888', '4242'], ['777']], [['777', 888], []]]) {
    assert.deepEqual(shopTags.adminsExcept(except), want);
  }
  config.access.adminIds = [777, '888'];
  assert.deepEqual(shopTags.adminsExcept(['888']), ['777']);
});

for (const [who, id, name, isAdmin, allowed, fieldRole] of [
  ['an admin', '777', 'Krishna', true, true, false],
  ['an employee', '4242', 'Abdul', false, true, false],
  ['a marketer', '4343', 'Bala', false, true, true],
  ['a salesman', '4646', 'Efe', false, true, true],
  ['an employee with no store', '4444', 'Chidi', false, true, false],
  ['an admin on the Users sheet only is an employee', '4545', 'Dele', false, true, false],
  ['staff of Railway EMPLOYEE_IDS with no Users row', '4848', null, false, true, false],
  ['a person whose row is inactive may not tag, also when on EMPLOYEE_IDS', '4747', 'Femi', false, false, false],
  ['an id nobody knows may not tag', '9998', null, false, false, false],
]) {
  test(`person: ${who}`, async () => {
    const { user: row, ...rest } = await shopTags.person(id);
    assert.deepEqual(rest, { id, isAdmin, allowed, fieldRole });
    assert.equal(row && row.name, name);
  });
}

test('person: an id given as a number and a status typed " ACTIVE " count; no row changes an admin of ADMIN_IDS', async () => {
  edit('Users', '4242', 'status', ' ACTIVE ');
  edit('Users', '777', 'status', 'inactive');
  edit('Users', '888', 'role', 'marketer');
  dropCaches();
  config.access.adminIds = ['777', '888', '9998']; // the last has no Users row
  const flags = async (id) => { const p = await shopTags.person(id); return [p.id, p.isAdmin, p.allowed, p.fieldRole]; };
  assert.deepEqual(await flags(4242), ['4242', false, true, false]);
  for (const id of ['777', '888', '9998']) assert.deepEqual(await flags(id), [id, true, true, false]);
});

test('person: a Users sheet that cannot be read is an error, never "not allowed"; an admin gets in', async () => {
  unreadable('Users');
  await assert.rejects(shopTags.person('4242'), /read refused/);
  assert.deepEqual(await shopTags.person('777'), { id: '777', isAdmin: true, user: null, allowed: true, fieldRole: false });
});

test('still staff: no for a person who left, and not known while the Users sheet cannot be read', async () => {
  for (const [id, want] of [['4242', true], ['777', true], ['4848', true], ['4747', false], ['9998', false]]) assert.equal(await shopTags.stillStaff(id), want, id);
  unreadable('Users');
  assert.deepEqual([await shopTags.stillStaff('4242'), await shopTags.stillStaff('777')], [null, true]);
});

test('a reason for the log is the words before any data, never the answer that came with them', () => {
  for (const [e, want] of [
    [refusal(), 'refused (test):'], [new Error(`not read [${LAT}, ${LNG}]`), 'not read'], [new Error(`first line\n${LAT}`), 'first line'],
    [new Error('x'.repeat(500)), 'x'.repeat(160)], [new Error(`{"latitude":${LAT}}`), 'failed'], [new Error(''), 'failed'], [null, 'failed'], [{}, 'failed'],
  ]) assert.equal(shopTags.reasonOf(e), want);
});

/* ── settings ── */

test('the switch: on with no row, an empty cell, a 1, or a word that is not "off"; off with a 0 or a word for off', async () => {
  assert.equal(await shopTags.enabled(), true, 'no row');
  const on = ['', '   ', '1', '2', 'on', 'yes', 'TRUE', 'open'];
  const off = ['0', ' 0 ', '0.0', 'off', 'OFF', ' No ', 'none', 'False', 'zero', 'disabled'];
  for (const v of [...on, ...off]) {
    cells({ ENABLED: v });
    assert.equal(await shopTags.enabled(), on.includes(v), `a cell reading "${v}"`);
  }
});

test('the switch: while Settings cannot be read the last value stands; before the first read it is "not known", never on', async () => {
  unreadable('Settings');
  assert.equal(await shopTags.enabled(), null);
  for (const [v, want] of [['0', false], ['1', true], ['0', false]]) {
    failing.clear();
    cells({ ENABLED: v });
    assert.equal(await shopTags.enabled(), want);
    unreadable('Settings');
    assert.equal(await shopTags.enabled(), want, `read as "${v}", then an outage`);
  }
});

const DEFAULTS = { nearM: 50, roughM: 100, draftDays: 14, decidedDays: 30, reminderHour: 9 };

test('settings: the defaults stand for empty cells, cells that are no number, and a sheet that cannot be read', async () => {
  assert.deepEqual(await shopTags.settings(), DEFAULTS, 'no rows');
  for (const v of ['', '  ', 'two weeks', '9:00']) {
    cells({ NEAR_M: v, ROUGH_M: v, DRAFT_DAYS: v, DECIDED_DAYS: v, REMINDER_HOUR: v });
    assert.deepEqual(await shopTags.settings(), DEFAULTS, `cells reading "${v}"`);
  }
  shopTags._internals.resetEnabled();
  unreadable('Settings');
  assert.deepEqual(await shopTags.settings(), DEFAULTS, 'never read in this process: still no error');
});

for (const [what, typed, want] of [
  ['changed cells are taken', { NEAR_M: '80', ROUGH_M: '250', DRAFT_DAYS: '60', DECIDED_DAYS: '7', REMINDER_HOUR: '11' }, { nearM: 80, roughM: 250, draftDays: 60, decidedDays: 7, reminderHour: 11 }],
  ['a typed 0 is a 0 where that means something', { NEAR_M: '0', ROUGH_M: '0', DECIDED_DAYS: '0' }, { nearM: 0, roughM: 0, decidedDays: 0 }],
  ['numbers too small are held at their limits, and 0 days means a saved tag is never deleted', { NEAR_M: '-5', ROUGH_M: '-1', DRAFT_DAYS: '0', DECIDED_DAYS: '-30', REMINDER_HOUR: '0' }, { nearM: 0, roughM: 0, draftDays: 0, decidedDays: 0, reminderHour: 6 }],
  ['a saved tag is kept three days at least, so that a morning line comes first', { DRAFT_DAYS: '1' }, { draftDays: 3 }],
  ['a part of a day counts as a day', { DRAFT_DAYS: '20.2' }, { draftDays: 21 }],
  ['numbers too large are held at ones the store takes', { NEAR_M: '9999999', DRAFT_DAYS: '200000', DECIDED_DAYS: '200000', REMINDER_HOUR: '23' }, { nearM: 100000, draftDays: 3650, decidedDays: 3650, reminderHour: 17 }],
]) {
  test(`settings: ${what}`, async () => {
    cells(typed);
    const s = await shopTags.settings();
    assert.deepEqual(s, { ...DEFAULTS, ...want });
    await repo.sweep({ draftDays: s.draftDays || 100000, openHours: 24 }); // the store refuses a number outside its own limits
    await repo.snapshotRows(s);
    await repo.near(1, s.nearM);
  });
}

test('settings: while the sheet cannot be read the numbers last read stand, so an outage deletes no saved tag', async () => {
  cells({ DRAFT_DAYS: '60', NEAR_M: '80' });
  const id = await savedTag('4242');
  repo._internals.age(id, 'tagged_at', 20 * 86400000); // over the 14 days of the code, under the 60 of the cell
  await shopTags.settings();
  unreadable('Settings');
  assert.deepEqual(await shopTags.settings(), { ...DEFAULTS, nearM: 80, draftDays: 60 });
  tick._reset();
  await tick.tick(newBot(), { now: NOW }); // the morning sweep
  tick._reset();
  assert.equal((await repo.get(id)).status, 'saved');
});

/* ── customers ── */

const listFor = async (id) => shopTags.customerList(await shopTags.person(id));
const namesIn = async (id) => (await listFor(id)).customers.map((c) => c.name).sort();
const AT_KANO_OFFICE = ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Ibrahim Tex']; // the last has no store on record

test('the list: an admin is shown every active customer, whatever store is on their own row', async () => {
  edit('Users', '777', 'warehouses', 'Lagos');
  dropCaches();
  assert.deepEqual(await namesIn('777'), ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Halima Textiles', 'Ibrahim Tex', 'Okoro Clothing']);
});

test('the list: an employee is shown their own area: every store on the row, and its city once Locations places it', async () => {
  for (const id of ['4242', '4545']) assert.deepEqual(await namesIn(id), AT_KANO_OFFICE, `${id}: an admin on the Users sheet only is an employee`);
  put('Locations', [LOCATIONS, ['Kano office', 'Kano', 'store'], ['Kano depot', 'Kano', 'store'], ['Lagos', 'Lagos', 'warehouse']]);
  assert.deepEqual(await namesIn('4242'), [...AT_KANO_OFFICE, 'Okoro Clothing']);
  unreadable('Locations');
  assert.deepEqual(await namesIn('4242'), AT_KANO_OFFICE, 'the register adds, it is never a condition');
  edit('Users', '4242', 'warehouses', 'KANO OFFICE, Lagos');
  dropCaches();
  assert.deepEqual(await namesIn('4242'), ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Halima Textiles', 'Ibrahim Tex']);
});

test('the list: none for a marketer or a salesman also with a store on the row, none with no store; hasCustomerList agrees', async () => {
  for (const [id, kind] of [['777', 'list'], ['4242', 'list'], ['4545', 'list'], ['4343', 'none'], ['4646', 'none'], ['4444', 'none'], ['9998', 'none']]) {
    assert.equal((await listFor(id)).kind, kind, id);
    assert.equal(shopTags.hasCustomerList(await shopTags.person(id)), kind === 'list', id);
  }
  assert.deepEqual(await shopTags.customerList(null), { kind: 'none' });
  assert.equal(shopTags.hasCustomerList(null), false);
});

test('the list: a Customers sheet that cannot be read is an error, never an empty list; a marketer needs no read', async () => {
  const people = await Promise.all(['777', '4242', '4343'].map((id) => shopTags.person(id)));
  unreadable('Customers');
  await assert.rejects(shopTags.customerList(people[0]), /read refused/);
  await assert.rejects(shopTags.customerList(people[1]), /read refused/);
  assert.deepEqual(await shopTags.customerList(people[2]), { kind: 'none' });
});

test('the list: an id too long for a button is not offered, and the log does not say whose', async () => {
  put('Customers', [CUSTOMERS,
    customer('K'.repeat(40), 'Bello Fabrics', 'Kano office'), customer('L'.repeat(41), 'Danjuma Stores', 'Kano office'),
    customer('é'.repeat(20), 'Garba & Sons', 'Kano office'), customer('é'.repeat(21), 'Ibrahim Tex', 'Kano office'), // 40 and 42 bytes
    customer('', 'Lawal Stores', 'Kano office'), customer('c9', '', 'Kano office')]);
  assert.deepEqual(await namesIn('4242'), ['Bello Fabrics', 'Garba & Sons']);
  const line = 'WARN shopTags: a customer id is longer than a button can carry; that customer is not offered';
  assert.deepEqual(logged, [line, line]);
});

const C = (customer_id, name, aliases = []) => ({ customer_id, name, aliases });
const FIVE = [C('a', 'Okoro Clothing'), C('b', 'halima textiles'), C('c', 'Danjuma Stores', ['Dan Kwari']), C('d', 'Garba & Sons'), C('e', 'Bello Fabrics')];

test('the order: customers with no place yet first, then the tagged ones, A to Z in each group', () => {
  const list = [...FIVE];
  const order = (counts) => shopTags.orderCustomers(list, counts).map((c) => c.name);
  assert.deepEqual(order({ a: 1, e: 3, d: 0 }), ['Danjuma Stores', 'Garba & Sons', 'halima textiles', 'Bello Fabrics', 'Okoro Clothing']);
  assert.deepEqual(order(), ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'halima textiles', 'Okoro Clothing']);
  assert.deepEqual(list, FIVE, 'the list handed in is not moved about');
  assert.deepEqual(shopTags.orderCustomers(null, {}), []);
});

test('the search: capitals and spaces around it do not matter; part of a word, an alias and a sign are found', () => {
  const found = (q) => shopTags.searchCustomers(FIVE, q).map((c) => c.name);
  for (const [q, want] of [['BELLO FAB', 'Bello Fabrics'], ['  Halima ', 'halima textiles'], ['lothi', 'Okoro Clothing'], ['kwari', 'Danjuma Stores'], ['&', 'Garba & Sons']]) {
    assert.deepEqual(found(q), [want], `"${q}"`);
  }
  for (const q of ['zainab', '.*', 'bello danjuma']) assert.deepEqual(found(q), [], `no hit for "${q}"`);
  for (const q of ['', '   ', null, undefined]) assert.equal(found(q).length, 5, 'nothing typed is everyone');
  assert.deepEqual(shopTags.searchCustomers(null, 'bello'), []);
});

const GONE = { ok: false, why: 'gone' };

test('the customer now: an active row is handed over; inactive, merged, rejected, pending or missing is gone', async () => {
  const r = await shopTags.liveCustomer(' c1 ');
  assert.deepEqual([r.ok, r.customer.customer_id, r.customer.name], [true, 'c1', 'Bello Fabrics']);
  for (const id of ['c6', 'c7', 'c99', '', null, undefined]) assert.deepEqual(await shopTags.liveCustomer(id), GONE, String(id));
  for (const status of ['Rejected', 'Pending']) {
    edit('Customers', 'c1', 'status', status);
    assert.deepEqual(await shopTags.liveCustomer('c1'), GONE, status);
  }
});

test('the customer now: read afresh, so a row changed behind the cache is seen, and a failed read is "unread"', async () => {
  assert.equal((await shopTags.liveCustomer('c2')).customer.name, 'Danjuma Stores');
  edit('Customers', 'c2', 'name', 'Danjuma & Sons');
  assert.equal((await shopTags.liveCustomer('c2')).customer.name, 'Danjuma & Sons');
  edit('Customers', 'c2', 'status', 'inactive');
  assert.deepEqual(await shopTags.liveCustomer('c2'), GONE);
  assert.equal((await shopTags.liveCustomer('c1')).ok, true);
  failing.add('Customers');
  assert.deepEqual(await shopTags.liveCustomer('c1'), { ok: false, why: 'unread' }, 'also when it was read a moment ago');
});

/* ── categories ── */

test('categories: the house list, then the labels the stock carries; never empty, whatever the stock sheet answers', async (t) => {
  put('Inventory', [[], Object.assign(Array(23).fill(''), { 0: '5801', 3: '9006', 22: 'Brocade' })]);
  assert.deepEqual(await shopTags.categories(), [...OPTIONS, 'Brocade']);
  for (const answer of [async () => [], async () => ['', ' '], async () => { throw new Error('read refused (test)'); }]) {
    t.mock.method(categoriesRepository, 'listCategories', answer);
    assert.deepEqual(await shopTags.categories(), OPTIONS);
  }
});

test('categories: at most 24, none over 24 characters, none twice, and the store takes the list as it is', async (t) => {
  const fits = 'A label of 24 characters';
  const many = Array.from({ length: 30 }, (_, i) => `Cloth ${i + 1}`);
  t.mock.method(categoriesRepository, 'listCategories', async () => [' Cashmere ', 'CASHMERE', '', null, `${fits}s`, fits, ...many]);
  const list = await shopTags.categories();
  assert.deepEqual(list, ['Cashmere', fits, ...many.slice(0, 22)]);
  await repo.openWait('4242');
  const { id } = await repo.takePosition({ by: '4242', lat: LAT, lng: LNG, accuracy: 18, messageId: 1, at: NOW });
  assert.equal(await repo.setOptions(id, '4242', list), true);
});

/* ── names, near, the count, a merge ── */

test('names: the Users sheet, else the Telegram name, else the number; a decider\'s Telegram name carries the number', async () => {
  const bot = newBot();
  assert.deepEqual(await shopTags.namesFor(['4242', 4242, '9999', '9998', null], bot), { 4242: 'Abdul', 9999: 'Tunde K', 9998: '9998' });
  assert.deepEqual(await shopTags.namesFor(['888', '9999', '9998'], bot, { approver: true }), { 888: 'Musa', 9999: 'Tunde K (9999)', 9998: '9998' });
  assert.deepEqual(await shopTags.namesFor(null), {});
});

test('near: another place or waiting tag of the same customer within the limit, with its distance', async () => {
  const there = await ownPlace('888', { place: 'Kwari shop', north: TWELVE_METRES });
  await ownPlace('888', { who: DANJUMA }); // another customer on the same spot
  await savedTag('4242'); // not sent: nobody's place
  const tag = await waitingTag('4242');
  assert.deepEqual((await shopTags.nearOf(tag, 50)).map((n) => [n.id, n.m, n.status, n.by]), [[there.id, 12, 'approved', '888']]);
  assert.deepEqual(await shopTags.nearOf(tag, 11), []);
});

test('near: no limit, no customer or no tag asks nothing; a store that fails flags nothing', async (t) => {
  await ownPlace('888');
  const tag = await waitingTag('4242');
  const asked = t.mock.method(repo, 'near');
  for (const [about, limit] of [[tag, 0], [tag, -1], [tag, undefined], [{ ...tag, customerId: null }, 50], [null, 50]]) {
    assert.deepEqual(await shopTags.nearOf(about, limit), []);
  }
  assert.equal(asked.mock.callCount(), 0);
  repo._internals.failNext('read_failed', { op: 'near' });
  assert.deepEqual(await shopTags.nearOf(tag, 50), []);
  assert.deepEqual(logged, ['WARN shopTags: near T-0002: shop tags: read_failed']);
});

test('the count of waiting tags: a number, null when the store fails, 0 when there is no store', async () => {
  assert.equal(await shopTags.waitingCountWithin(500), 0);
  await waitingTag('4242');
  await waitingTag('4343', { shop: { shopName: 'Blue gate', shopKind: 'later' } });
  await savedTag('4242'); // not sent: not counted
  assert.equal(await shopTags.waitingCountWithin(500), 2);
  repo._internals.failNext('read_failed', { op: 'waitingCount' });
  assert.equal(await shopTags.waitingCountWithin(500), null);
  repo._internals.useMemory(false);
  assert.equal(await shopTags.waitingCountWithin(500), 0);
});

test('the count of waiting tags: no answer in time is null, and a failure that comes late harms nothing', async (t) => {
  const store = { answered: false };
  t.mock.method(repo, 'waitingCount', () => new Promise((_, reject) => {
    setTimeout(() => { store.answered = true; reject(new Error('late (test)')); }, 120);
  }));
  assert.equal(await shopTags.waitingCountWithin(20), null);
  assert.equal(store.answered, false, 'the screen did not wait for the store');
  await new Promise((resolve) => { setTimeout(resolve, 140); });
});

test('a merged customer: waiting tags and places follow the one that stays, and nothing else changes', async () => {
  const waiting = await waitingTag('4242', { place: 'Kwari shop', ticks: ['TR'] });
  const place = await ownPlace('888');
  const other = await waitingTag('4242', { who: { customerId: 'c3', customerName: 'Garba & Sons' } });
  assert.equal(await shopTags.onCustomersMerged('c1', 'c2', 'Danjuma Stores'), 2);
  assert.deepEqual(await Promise.all([1, 2, 3].map((id) => repo.get(id))), [{ ...waiting, ...DANJUMA }, { ...place, ...DANJUMA }, other]);
  const trail = repo._internals.events().filter((e) => e.event === 'merged').map((e) => [e.tagId, e.detail]);
  assert.deepEqual(trail, [[1, { from: 'c1', to: 'c2' }], [2, { from: 'c1', to: 'c2' }]]);
  assert.equal(snapshot.state().dirty, true, 'the tab is rewritten');
});

test('a merged customer: nothing to move marks nothing; a store that fails, or is not there, fails no merge', async () => {
  await waitingTag('4242');
  assert.equal(await shopTags.onCustomersMerged('c2', 'c3', 'Garba & Sons'), 0);
  repo._internals.failNext('not_saved', { op: 'reassignCustomer' });
  assert.equal(await shopTags.onCustomersMerged('c1', 'c2', 'Danjuma Stores'), 0);
  assert.equal((await repo.get(1)).customerId, 'c1');
  assert.equal(snapshot.state().dirty, false);
  await shopTags.settleMerges(); // the tick
  assert.deepEqual([(await repo.get(1)).customerId, snapshot.state().dirty], ['c2', true]);
  snapshot.reset();
  await shopTags.settleMerges();
  assert.equal(snapshot.state().dirty, false, 'done once');
  repo._internals.useMemory(false);
  assert.equal(await shopTags.onCustomersMerged('c1', 'c2', 'Danjuma Stores'), 0);
  assert.deepEqual(logged.filter((line) => !line.startsWith('INFO')), ["WARN shopTags: a merged customer's tags were not moved yet: shop tags: not_saved"], 'no store is no news');
});

test('a merge whose tags were left behind is found in the sheet, also after a restart: by the id in the note, through a second merge', async () => {
  await waitingTag('4242'); // of c1
  await waitingTag('4242', { who: DANJUMA });
  await waitingTag('4242', { who: { customerId: 'c3', customerName: 'Garba & Sons' } });
  assert.equal(await shopTags.repairMerged(), 0, 'nobody of theirs is merged');
  edit('Customers', 'c1', 'status', 'Merged');
  edit('Customers', 'c1', 'notes', 'Cash only · Merged into Danjuma (Kwari) Stores (c2)'); // brackets in the name too
  edit('Customers', 'c2', 'status', 'merged');
  edit('Customers', 'c2', 'notes', 'Merged into Halima Textiles (c4) · called on 2-Dec');
  dropCaches();
  assert.equal(await shopTags.repairMerged(), 2);
  assert.deepEqual(await Promise.all([1, 2, 3].map(async (id) => (await repo.get(id)).customerName)), ['Halima Textiles', 'Halima Textiles', 'Garba & Sons']);
  assert.equal(snapshot.state().dirty, true);
  assert.equal(await shopTags.repairMerged(), 0);
  edit('Customers', 'c4', 'status', 'Merged');
  edit('Customers', 'c4', 'notes', 'Merged into nobody we know (c99)');
  dropCaches();
  assert.equal(await shopTags.repairMerged(), 0, 'no customer to hand them to: they stay');
  unreadable('Customers');
  await assert.rejects(shopTags.repairMerged());
});

test('a name sent as new: on the list already (the name or an alias, whatever the letters), or not; unread says neither', async () => {
  const as = (id, shopName) => ({ id, shopName });
  const split = async (...tags) => { const r = await shopTags.splitListed(tags); return [r.listed.map((x) => [x.tag.id, x.customer.customer_id]), r.unlisted.map((t) => t.id)]; };
  assert.deepEqual(await split(as(1, 'bello fabrics'), as(2, 'DAN KWARI'), as(3, 'Blue gate'), as(4, 'Lawal Stores')), [[[1, 'c1'], [2, 'c2']], [3, 4]]); // c6 is switched off
  assert.deepEqual(await split(), [[], []]);
  unreadable('Customers');
  assert.deepEqual(await split(as(1, 'Bello Fabrics')), [[], []]);
});

test('adding customers: open unless Settings says so', async () => {
  const settings = (rows) => put('Settings', [SETTINGS, ...rows]);
  assert.equal(await shopTags.mayAddCustomers(), true);
  settings([['CUSTOMER_CREATION_ENABLED', '0', '']]);
  assert.equal(await shopTags.mayAddCustomers(), false);
});

/* ── the admins are told ── */

const notice = (id, who = 'Bello Fabrics') => `🏪 Shop tag to approve · T-000${id}\nFrom: Abdul · 31-Dec-2026 10:41\n👤 ${who}`;
const NOTHING = { claimed: 0, reached: 0 };

test('a sent tag: every admin gets one card with one button, and each card is kept on the tag', async () => {
  const tag = await waitingTag('4242', { place: 'Kwari shop', ticks: ['Cashmere', 'TR'] });
  const bot = newBot();
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, [tag]), { claimed: 1, reached: 2 });
  const card = `${notice(1, 'Bello Fabrics · Kwari shop')}\n🏷 Abdul ticked: Cashmere, TR`;
  assert.deepEqual(sent(bot), [['777', card], ['888', card]]);
  assert.deepEqual(buttons(bot), [['📍 Open to approve'], ['📍 Open to approve']]);
  assert.ok(bot.calls.every((c) => c.args.opts.parse_mode === undefined), 'plain text: a name needs no escaping');
  const now = await repo.get(tag.id);
  assert.deepEqual(now.adminCards, [{ a: '777', m: 1001, k: 'n' }, { a: '888', m: 1002, k: 'n' }]);
  assert.equal(now.adminsToldAt, NOW.toISOString());
  const next = newBot();
  assert.deepEqual(await shopTags.tellAdminsWaiting(next, [await waitingTag('777')]), { claimed: 1, reached: 1 });
  assert.deepEqual(sent(next).map(([chat]) => chat), ['888'], 'never the person who tagged');
});

test('a sent tag near another place of the customer is flagged, within the metres of Settings', async () => {
  await ownPlace('888', { north: TWELVE_METRES, at: new Date('2026-12-12T09:00:00Z') });
  for (const [metres, flag] of [['50', '\n⚠️ 12 m from another place of Bello Fabrics (Musa, 12-Dec-2026)'], ['11', ''], ['0', '']]) {
    cells({ NEAR_M: metres });
    const tag = await waitingTag('4242');
    const bot = newBot();
    await shopTags.tellAdminsWaiting(bot, [tag]);
    assert.equal(sent(bot)[0][1], `${notice(tag.id)}${flag}`, `${metres} m`);
    await repo.reject(tag.id, '777', 'Not relevant'); // out of the way of the next one
  }
});

test('two tags of one Send are a card each; three are ONE message an admin, with the way to the list', async () => {
  const bot = newBot();
  const two = [await waitingTag('4242'), await waitingTag('4242', { who: DANJUMA })];
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, two), { claimed: 2, reached: 4 });
  assert.deepEqual(sent(bot), [['777', notice(1)], ['888', notice(1)], ['777', notice(2, 'Danjuma Stores')], ['888', notice(2, 'Danjuma Stores')]]);
  assert.deepEqual((await repo.get(2)).adminCards.map((c) => c.m), [1003, 1004]);
  const next = newBot();
  const three = [await waitingTag('4242'), await waitingTag('4242'), await waitingTag('4242')];
  assert.deepEqual(await shopTags.tellAdminsWaiting(next, three), { claimed: 3, reached: 2 });
  assert.deepEqual(sent(next), [['777', '🏪 Abdul sent 3 shop tags for approval.'], ['888', '🏪 Abdul sent 3 shop tags for approval.']]);
  assert.deepEqual(buttons(next), [['⏳ Open the waiting tags'], ['⏳ Open the waiting tags']]);
  assert.deepEqual(await owed('waiting'), [], 'all of them are told');
});

test('the admins are told once: a second call, and two calls at the same moment, send nothing more', async () => {
  const tag = await waitingTag('4242');
  const bot = newBot();
  const both = await Promise.all([shopTags.tellAdminsWaiting(bot, [tag]), shopTags.tellAdminsWaiting(bot, [tag])]);
  assert.deepEqual(both.map((r) => r.claimed).sort(), [0, 1]);
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, [tag]), NOTHING);
  assert.equal(bot.calls.length, 2);
});

test('only the tags nobody was told about are sent: two left of three are two cards', async () => {
  const tags = [await waitingTag('4242'), await waitingTag('4242', { who: DANJUMA }), await waitingTag('4242', { shop: { shopName: 'Blue gate', shopKind: 'new' } })];
  await repo.claimAdminsTold([1]);
  const bot = newBot();
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, tags), { claimed: 2, reached: 4 });
  assert.deepEqual([sent(bot)[0][1], sent(bot)[2][1]], [notice(2, 'Danjuma Stores'), notice(3, 'New customer: "Blue gate"')]);
});

for (const [n, what] of [[1, 'a card'], [3, 'the one message of three tags']]) {
  test(`${what} that reaches nobody gives the claim back; one that reaches one admin of two is told`, async () => {
    const tags = [];
    for (let i = 0; i < n; i += 1) tags.push(await waitingTag('4242'));
    assert.deepEqual(await shopTags.tellAdminsWaiting(newBot(() => true), tags), { claimed: n, reached: 0 });
    assert.deepEqual(await owed('waiting'), tags.map((t) => t.id));
    const bot = newBot((method, chat) => chat === '777');
    assert.deepEqual(await shopTags.tellAdminsWaiting(bot, tags), { claimed: n, reached: 1 });
    assert.deepEqual(sent(bot).map(([chat]) => chat), ['888']);
    assert.deepEqual((await repo.get(1)).adminCards, [{ a: '888', m: 1001, k: n === 1 ? 'n' : 'b' }]);
    assert.deepEqual(await owed('waiting'), []);
    // the admin it did not reach is tried again, alone, and only until it worked
    const next = newBot();
    assert.deepEqual([await shopTags.retryMissed(next), await shopTags.retryMissed(next)], [1, 0]);
    assert.deepEqual(sent(next).map(([chat]) => chat), ['777']);
    assert.deepEqual((await repo.get(n)).adminCards.map((c) => c.a), ['888', '777']);
  });

  test(`${what}, an admin never reached: tried for an hour of ticks, and not for a tag decided meanwhile`, async () => {
    const tags = [];
    for (let i = 0; i < n; i += 1) tags.push(await waitingTag('4242'));
    let tries = 0;
    const deaf = newBot((method, chat) => { if (chat === '777') tries += 1; return chat === '777'; });
    await shopTags.tellAdminsWaiting(deaf, tags);
    for (let i = 0; i < 20; i += 1) await shopTags.retryMissed(deaf);
    assert.equal(tries, 1 + 12);
    await shopTags.tellAdminsWaiting(deaf, [await waitingTag('4242')]);
    await decided(await repo.get(n + 1), '888');
    const before = tries;
    await shopTags.retryMissed(deaf);
    assert.equal(tries, before);
  });
}

test('marked as told and nothing sent (the bot stopped in between): owed again after ten minutes, and then sent once', async () => {
  const tag = await waitingTag('4242');
  await repo.claimAdminsTold([tag.id]);
  const found = async (minutes) => { clock(new Date(NOW.getTime() + minutes * 60000)); const r = (await repo.owed({ graceSec: 120 })).waiting; return r; };
  assert.deepEqual((await found(9)).map((t) => t.id), []);
  const late = await found(11);
  assert.deepEqual(late.map((t) => t.id), [1]);
  await shopTags.settleClaims(late.map((t) => t.id));
  const bot = newBot();
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, late), { claimed: 1, reached: 2 });
  assert.deepEqual(await found(40), [], 'its cards are on record');
});

test('a store that does not take the claim, or fails right after it: nothing is sent and the tag stays owed', async () => {
  const tag = await waitingTag('4242');
  const bot = newBot();
  repo._internals.failNext('not_saved', { op: 'claimAdminsTold' });
  for (const [b, tags] of [[bot, [tag]], [null, [tag]], [bot, []]]) assert.deepEqual(await shopTags.tellAdminsWaiting(b, tags), NOTHING);
  repo._internals.failNext('read_failed', { op: 'get' });
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, [tag]), { claimed: 1, reached: 0 });
  assert.equal(bot.calls.length, 0);
  assert.deepEqual(await owed('waiting'), [1]);
});

test('two tags of one Send: only the one whose card reached nobody stays owed', async () => {
  const bot = newBot((method, chat, text) => text.includes('T-0002'));
  const two = [await waitingTag('4242'), await waitingTag('4242', { who: DANJUMA })];
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, two), { claimed: 2, reached: 2 });
  assert.deepEqual(sent(bot), [['777', notice(1)], ['888', notice(1)]]);
  assert.deepEqual(await owed('waiting'), [2]);
});

test('a tag decided since it was read is not sent for approval, and does not hold back the other one', async () => {
  const two = [await waitingTag('4242'), await waitingTag('4242', { who: DANJUMA })];
  await decided(two[0], '888');
  const bot = newBot();
  assert.deepEqual(await shopTags.tellAdminsWaiting(bot, two), { claimed: 2, reached: 2 });
  assert.deepEqual(sent(bot), [['777', notice(2, 'Danjuma Stores')], ['888', notice(2, 'Danjuma Stores')]]);
});

test('a tag decided while its cards go out leaves no card open: each one sent is changed to who decided', async () => {
  const tag = await waitingTag('4242');
  const bot = newBot();
  const send = bot.sendMessage;
  bot.sendMessage = async (chat, text, opts) => {
    if (chat === '888') await decided(tag, '777'); // Krishna decides while Musa's card is on its way
    return send(chat, text, opts);
  };
  await shopTags.tellAdminsWaiting(bot, [tag]);
  const text = '🏪 T-0001 · Bello Fabrics\n✅ Approved by Krishna · Cashmere, TR · 31-Dec-2026 10:41';
  assert.deepEqual(edits(bot), [['777', 1001, text], ['888', 1002, text]]);
  assert.deepEqual(buttons(bot).slice(2), [[], []]);
});

/* ── the tagger is told ── */

test('the tagger is told who decided, once, with no button; a Telegram name carries the number (rule 27)', async () => {
  const yes = await decided(await waitingTag('4242', { place: 'Kwari shop' }), '888');
  const no = await decided(await waitingTag('4343'), '777', 'Not relevant');
  const byTunde = await decided(await waitingTag('4242'), '9999'); // an admin with no Users row
  const bot = newBot();
  for (const [tag, want] of [[yes, true], [no, true], [byTunde, true], [yes, false]]) assert.equal(await shopTags.tellTagger(bot, tag), want);
  assert.deepEqual(sent(bot), [
    ['4242', '✅ Approved by Musa · T-0001 · Bello Fabrics · Kwari shop · Cashmere, TR'],
    ['4343', '❌ Rejected by Krishna · T-0002 · Not relevant'],
    ['4242', '✅ Approved by Tunde K (9999) · T-0003 · Bello Fabrics · Cashmere, TR'],
  ]);
  assert.deepEqual(buttons(bot), [[], [], []]);
});

test('the tagger: a refused message gives the claim back, and the next try delivers it', async () => {
  const tag = await decided(await waitingTag('4242'), '888');
  assert.equal(await shopTags.tellTagger(newBot(() => true), tag), false);
  assert.deepEqual(await owed('decided'), [1]);
  assert.equal(await shopTags.tellTagger(newBot(), tag), true);
  assert.deepEqual(await owed('decided'), []);
});

test('the tagger: one who left is told nothing and not tried again; while the staff list cannot be read it stays owed', async () => {
  const tag = await decided(await waitingTag('4242'), '888');
  const bot = newBot();
  unreadable('Users');
  assert.equal(await shopTags.tellTagger(bot, tag), false);
  assert.deepEqual(await owed('decided'), [1]);
  failing.clear();
  edit('Users', '4242', 'status', 'inactive');
  dropCaches();
  assert.equal(await shopTags.tellTagger(bot, tag), false);
  assert.equal(bot.calls.length, 0);
  assert.deepEqual(await owed('decided'), []);
});

test('the tagger: nothing for an own save, for no bot and no tag, or while the store takes no claim', async () => {
  const own = await ownPlace('777');
  const tag = await decided(await waitingTag('4242'), '888');
  const bot = newBot();
  repo._internals.failNext('not_saved', { op: 'claimTaggerTold' });
  for (const [b, about] of [[bot, tag], [bot, own], [bot, null], [null, tag]]) assert.equal(await shopTags.tellTagger(b, about), false);
  assert.equal(bot.calls.length, 0);
  assert.deepEqual(await owed('decided'), [2]);
});

/* ── a claim that must be given back (the tick asks settleClaims first, then what is owed) ── */

for (const landed of [true, false]) {
  test(`a claim whose answer was lost, ${landed ? 'written' : 'not written'}: nothing is sent then, and it is owed once settled`, async () => {
    const waiting = await waitingTag('4242');
    const done = await decided(await waitingTag('4343'), '888');
    const own = await ownPlace('777');
    const bot = newBot();
    const lost = (op) => repo._internals.failNext('unknown', { landed, op });
    lost('claimAdminsTold');
    assert.deepEqual(await shopTags.tellAdminsWaiting(bot, [waiting]), NOTHING);
    lost('claimTaggerTold');
    assert.equal(await shopTags.tellTagger(bot, done), false);
    lost('claimAdminsTold');
    assert.equal(await shopTags.tellAdminsOwnSave(bot, own), 0);
    assert.equal(bot.calls.length, 0);
    if (landed) assert.deepEqual(await owed('waiting'), [], 'not given back at once: a claim may land late');
    await shopTags.settleClaims();
    assert.deepEqual([await owed('waiting'), await owed('decided'), await owed('own')], [[1], [2], [3]]);
  });
}

test('a claim that could not be given back is given back later, however long the store is away, and then left alone', async () => {
  const waiting = await waitingTag('4242');
  const done = await decided(await waitingTag('4343'), '888');
  const away = (op) => repo._internals.failNext('not_saved', { op });
  away('releaseAdminsTold');
  await shopTags.tellAdminsWaiting(newBot(() => true), [waiting]);
  away('releaseTaggerTold');
  await shopTags.tellTagger(newBot(() => true), done);
  away('releaseAdminsTold');
  await shopTags.settleClaims(); // the tagger's claim goes back, the admins' does not: no error
  assert.deepEqual([await owed('waiting'), await owed('decided')], [[], [2]]);
  await shopTags.settleClaims();
  assert.deepEqual(await owed('waiting'), [1]);
  assert.deepEqual(await shopTags.tellAdminsWaiting(newBot(), [waiting]), { claimed: 1, reached: 2 });
  await shopTags.settleClaims();
  assert.deepEqual(await owed('waiting'), [], 'told is told');
});

// FINDING (small): a claim given back whose answer was lost stays on the list of claims to give back even when the
// admins were told since: the next tick gives it back once more, and every admin gets the same card a second time.
test('a claim given back, its answer lost, is not given back again once the admins were told', async () => {
  const tag = await waitingTag('4242');
  repo._internals.failNext('unknown', { landed: true, op: 'releaseAdminsTold' });
  await shopTags.tellAdminsWaiting(newBot(() => true), [tag]); // nobody was reached
  assert.deepEqual(await shopTags.tellAdminsWaiting(newBot(), [tag]), { claimed: 1, reached: 2 });
  await shopTags.settleClaims();
  assert.deepEqual(await owed('waiting'), []);
});

/* ── an admin's own save ── */

test('an own save: every other admin is told in one line, once; a Telegram name carries the number (rule 27)', async () => {
  config.access.adminIds = ['777', '888', '9999']; // 9999 has no Users row
  const tag = await ownPlace('777', { place: 'Kwari shop' });
  const bot = newBot();
  assert.deepEqual([await shopTags.tellAdminsOwnSave(bot, tag), await shopTags.tellAdminsOwnSave(bot, tag)], [2, 0]);
  await shopTags.tellAdminsOwnSave(bot, await ownPlace('9999'));
  const byKrishna = '🏪 Krishna tagged a shop of Bello Fabrics · Kwari shop and saved it · T-0001 · Cashmere';
  const byTunde = '🏪 Tunde K (9999) tagged a shop of Bello Fabrics and saved it · T-0002 · Cashmere';
  assert.deepEqual(sent(bot), [['888', byKrishna], ['9999', byKrishna], ['777', byTunde], ['888', byTunde]]);
  assert.deepEqual(buttons(bot), [[], [], [], []]);
});

test('an own save: one admin not reached does not stop the other; nobody reached is owed again; nobody to tell is done', async () => {
  config.access.adminIds = ['777', '888', '9999'];
  assert.equal(await shopTags.tellAdminsOwnSave(newBot((method, chat) => chat === '888'), await ownPlace('777')), 1);
  assert.deepEqual(await owed('own'), []);
  assert.equal(await shopTags.tellAdminsOwnSave(newBot(() => true), await ownPlace('777')), 0);
  assert.deepEqual(await owed('own'), [2]);
  const bot = newBot();
  repo._internals.failNext('not_saved', { op: 'claimAdminsTold' });
  assert.equal(await shopTags.tellAdminsOwnSave(bot, await repo.get(2)), 0, 'the store takes no claim');
  config.access.adminIds = ['777']; // the only admin there is
  for (const tag of [await ownPlace('777'), null]) assert.equal(await shopTags.tellAdminsOwnSave(bot, tag), 0);
  assert.equal(bot.calls.length, 0);
  assert.deepEqual(await owed('own'), [2], 'with nobody to tell it is not tried again');
});

/* ── after a decision ── */

/** Both admins had the notice and both had opened the tag: notice, map, opened card (the same number in two chats). */
async function openedByBoth(by, reason) {
  const tag = await waitingTag('4242');
  for (const [a, m, k] of [['777', 11, 'n'], ['888', 21, 'n'], ['777', 12, 'm'], ['777', 23, 'o'], ['888', 22, 'm'], ['888', 23, 'o']]) await repo.addAdminCard(tag.id, { a, m, k });
  return decided(tag, by, reason);
}
const APPROVED = '🏪 T-0001 · Bello Fabrics\n✅ Approved by Musa · Cashmere, TR · 31-Dec-2026 10:41';

test('a decision: every other card says who decided and loses its buttons, the maps come down, the tagger is told', async () => {
  const bot = newBot();
  await shopTags.afterDecision(bot, await openedByBoth('888'), { chat: 888, message: '23' }); // the card Musa tapped
  assert.deepEqual(edits(bot), [['777', 11, APPROVED], ['888', 21, APPROVED], ['777', 23, APPROVED]]);
  assert.deepEqual(deletes(bot), [['777', 12], ['888', 22]]);
  assert.deepEqual(sent(bot), [['4242', '✅ Approved by Musa · T-0001 · Bello Fabrics · Cashmere, TR']]);
  assert.deepEqual(buttons(bot), [[], [], [], []]);
  assert.equal(snapshot.state().dirty, true, 'the tab is rewritten');
});

test('a decision: a rejection reads its reason; with no tapped card every card says it', async () => {
  const bot = newBot();
  await shopTags.afterDecision(bot, await openedByBoth('777', 'Wrong position'));
  const text = '🏪 T-0001 · Bello Fabrics\n❌ Rejected by Krishna · Wrong position · 31-Dec-2026 10:41';
  assert.deepEqual(edits(bot), [['777', 11, text], ['888', 21, text], ['777', 23, text], ['888', 23, text]]);
  assert.deepEqual(sent(bot), [['4242', '❌ Rejected by Krishna · T-0001 · Wrong position']]);
});

test('a decision: a card that cannot be changed and a map that cannot be deleted stop nothing', async () => {
  const bot = newBot((method, chat) => method !== 'sendMessage' && chat === '777');
  await shopTags.afterDecision(bot, await openedByBoth('888'), { chat: '888', message: 23 });
  assert.deepEqual(edits(bot), [['888', 21, APPROVED]]);
  assert.deepEqual(deletes(bot), [['888', 22]]);
  assert.deepEqual(sent(bot).map(([chat]) => chat), ['4242']);
});

test('a decision: what Telegram could not do just now stays on record for the next try; what is gone for good leaves it', async () => {
  const left = async () => (await repo.get(1)).adminCards.map((c) => `${c.a}:${c.m}${c.k}`);
  const tag = await openedByBoth('888');
  await shopTags.afterDecision(newBot((method, chat) => method !== 'sendMessage' && chat === '777'), tag, { chat: '888', message: 23 });
  assert.deepEqual(await left(), ['777:11n', '777:12m', '777:23o']);
  assert.deepEqual(await owed('cardsLeft'), [1]);
  const bot = newBot();
  for (const method of ['editMessageText', 'deleteMessage']) {
    const real = bot[method].bind(bot);
    bot[method] = async (a, b) => {
      if ((method === 'deleteMessage' ? b : b.message_id) !== 11) return real(a, b);
      throw Object.assign(new Error('ETELEGRAM: 400 Bad Request: message to edit not found'), { response: { body: { error_code: 400 } } });
    };
  }
  await shopTags.closeCards(bot, await repo.get(1));
  assert.deepEqual([edits(bot).map((e) => e.slice(0, 2)), deletes(bot)], [[['777', 23]], [['777', 12]]], 'only what was left');
  assert.deepEqual([await left(), await owed('cardsLeft')], [[], []]);
});

test('a decision leaves the one message about several tags alone: it opens the list', async () => {
  const tag = await waitingTag('4242');
  await repo.addAdminCard(tag.id, { a: '777', m: 31, k: 'b' });
  const bot = newBot();
  await shopTags.afterDecision(bot, await decided(tag, '888'));
  assert.deepEqual([edits(bot), deletes(bot), (await repo.get(1)).adminCards], [[], [], []]);
});

test('a decision finished twice tells the tagger once; a refused notice stays owed; no tag is nothing', async () => {
  const tag = await openedByBoth('888');
  await shopTags.afterDecision(newBot((method) => method === 'sendMessage'), tag);
  assert.deepEqual(await owed('decided'), [1]);
  const bot = newBot();
  await shopTags.afterDecision(bot, tag);
  await shopTags.afterDecision(bot, tag);
  assert.equal(sent(bot).length, 1);
  snapshot.reset();
  await shopTags.afterDecision(bot, null);
  assert.equal(snapshot.state().dirty, false);
});
