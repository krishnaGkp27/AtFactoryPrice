'use strict';

/**
 * TAG-1: every word and every button of 🏪 Tag a Shop, as the pure builders of
 * src/services/shopTagCards.js draw them (specs/TAG-1_SHOP_TAG.md, sections 3, 4 and 5; rule 30).
 * A card is compared WHOLE: its lines, then each row of buttons as `label <callback>` joined by ` | `.
 * Every tag here WRONGLY carries a position, so each whole comparison also proves that none is printed.
 * The last part holds what is true of every card there is, in its largest form.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const cards = require(path.join(SRC, 'services/shopTagCards'));
const { paginate } = require(path.join(SRC, 'utils/listPager'));

const FIVE = ['Cashmere', 'Chinos', 'Gaberdine', 'Senator', 'TR'];
const NAMES = { 4242: 'Abdul', 777: 'Krishna', 888: 'Musa' };
const AT = '2026-12-31T09:41:00.000Z'; // 10:41 in Lagos
const NOW = Date.parse('2026-12-31T12:41:00.000Z');
const HOUR = 3600000;
const DAY = 24 * HOUR;
const earlier = (ms) => new Date(NOW - ms).toISOString();
const STRAY = { lat: 12.345678, lng: 8.765432, latitude: 12.345678, longitude: 8.765432, position: { lat: 12.345678, lng: 8.765432 } };

/** A tag as the repository gives it, and with a position it must never carry. */
const tag = (over = {}) => ({
  id: 42, status: 'saved', rev: 3, by: '4242', at: AT, accuracy: 18, awaitingPosition: false,
  customerId: 'c1', customerName: 'Bello Fabrics', shopName: null, shopKind: null, placeName: null,
  hint: [], options: FIVE, categories: [], sentAt: null, decidedBy: null, decidedAt: null, rejectReason: null,
  ownAdmin: false, removedAt: null, ...STRAY, ...over,
});
const nobody = { customerId: null, customerName: null };
const typedNew = { ...nobody, shopName: 'Blue gate, Kwari', shopKind: 'new' };
const typedLater = { ...nobody, shopName: 'Blue gate, Kwari', shopKind: 'later' };
const decided = { decidedBy: '888', decidedAt: '2026-12-31T10:05:00.000Z' };
const approved = { ...decided, status: 'approved', categories: ['Cashmere', 'TR'] };
const rejected = { ...decided, status: 'rejected', rejectReason: 'Not relevant' };
const near = (over = {}) => ({ id: 31, m: 12, status: 'approved', by: '888', at: '2026-12-12T09:00:00.000Z', placeName: '', ...STRAY, ...over });

/** One page of a list, as the repository hands it over. */
const pageOf = (items, { page = 0, pages = 1, total = items.length } = {}) => ({ items, page, pages, total });
const linesOf = (card) => card.text.split('\n');
const buttonsOf = (card) => (card.keyboard.inline_keyboard || card.keyboard.keyboard).flat();
const rowsOf = (card) => card.keyboard.inline_keyboard.map((row) => row.map((b) => `${b.text} <${b.callback_data}>`).join(' | '));
const drawn = (card) => [...linesOf(card), ...rowsOf(card)];
const is = (card, lines) => assert.deepEqual(drawn(card), lines);

const MENU = '🏠 Menu <act:__back__>';
const DROP_OR_MENU = '🗑 Delete <tgs:d:42> | 🏠 Menu <tgs:menu:42>'; // screen 2: the tag forgets the message that becomes the menu
const CHIPS = ['☐ Cashmere <tgs:h:42:0> | ☐ Chinos <tgs:h:42:1> | ☐ Gaberdine <tgs:h:42:2>', '☐ Senator <tgs:h:42:3> | ☐ TR <tgs:h:42:4>'];
const SEND = '✅ Send for approval <tgs:s:42>';
const KEEP = ['➕ Save this, tag another <tgs:sv:42>', '✏️ Name this place <tgs:pn:42> | ⬅ Change customer <tgs:cc:42>'];
const DELETE = '🗑 Delete <tgs:d:42>';

/* ─────────────────────────────── the small readers ─────────────────────────────── */
test('the number of a tag: four digits, and a longer one is never cut', () => {
  assert.deepEqual([7, 42, '42', 123, 9999, 10000, 9999999].map(cards.label), ['T-0007', 'T-0042', 'T-0042', 'T-0123', 'T-9999', 'T-10000', 'T-9999999']);
});

test('times are the Lagos clock, also while UTC is still on the day before', () => {
  const lagos = { '2026-12-31T09:41:00.000Z': '31-Dec-2026 10:41', '2026-12-31T22:59:59.000Z': '31-Dec-2026 23:59', '2026-12-31T23:00:00.000Z': '01-Jan-2027 00:00',
    '2027-01-01T00:05:00.000Z': '01-Jan-2027 01:05', '2026-09-04T12:00:00.000Z': '04-Sep-2026 13:00' }; // midnight is never 24:00, September never "Sept"
  for (const [at, read] of Object.entries(lagos)) {
    for (const given of [at, new Date(at)]) assert.deepEqual([cards.when(given), cards.day(given), cards.clock(given)], [read, ...read.split(' ')]);
  }
});

test('a time that is not there prints nothing', () => {
  for (const nothing of [null, undefined, '']) assert.deepEqual([cards.when(nothing), cards.day(nothing)], ['', '']);
  assert.deepEqual([cards.clock(undefined), cards.clock('never'), cards.ago('never', NOW)], ['', '', '']);
});

test('how long ago: minutes, then hours up to two days, then days; never less than nothing', () => {
  const min = 60000;
  const spans = [0, min - 1, min, 59 * min, HOUR, 2 * HOUR - min, 2 * DAY - min, 2 * DAY, 3 * DAY - min, 3 * DAY, 20 * DAY];
  assert.deepEqual(spans.map((ms) => cards.ago(earlier(ms), NOW)), ['0 min', '0 min', '1 min', '59 min', '1h', '1h', '47h', '2d', '2d', '3d', '20d']);
  assert.equal(cards.ago(earlier(-5 * min), NOW), '0 min', 'a clock that runs behind');
  assert.equal(cards.ago(new Date(Date.now() - 3 * DAY - min)), '3d', 'with no clock given it is now');
});

test('a text is cut with … only when it is too long, by whole characters', () => {
  assert.deepEqual(['abcd', 'abcde', '', null, undefined, 12345].map((s) => cards.cut(s, 4)), ['abcd', 'abc…', '', '', '', '123…']);
  assert.deepEqual(['🧵🧵🧵🧵', '🧵🧵🧵🧵🧵', 'ab🧵cd'].map((s) => cards.cut(s, 4)), ['🧵🧵🧵🧵', '🧵🧵🧵…', 'ab🧵…']);
});

test('the ticks on a button: one mark for each category, there and back, for 24 of them', () => {
  const options = Array.from({ length: 24 }, (_, i) => `Category ${i + 1}`);
  const all = 2 ** 24 - 1;
  for (const mask of [0, 1, 2, 17, 2 ** 23, all, ...options.map((_, i) => all ^ (1 << i))]) assert.equal(cards.textToMask(cards.maskToText(mask)), mask);
  options.forEach((name, i) => assert.deepEqual(cards.ticksOf(options, 1 << i), [name]));
  assert.deepEqual([cards.ticksOf(options, all), cards.ticksOf(FIVE, 0b10001)], [options, ['Cashmere', 'TR']], 'in the order of the list');
});

test('a mask that points beyond the list ticks nothing at all, and neither does text that is no mask', () => {
  for (const mask of [2 ** 24 - 1, 0b1100000, 0b100001, -1, 0, NaN, null, undefined]) assert.deepEqual(cards.ticksOf(FIVE, mask), [], `${mask}`);
  assert.deepEqual([cards.ticksOf(FIVE, 0b11111), cards.ticksOf([], 7), cards.ticksOf(null, 7)], [FIVE, [], []]);
  for (const garbage of ['', undefined, '!!', '-5', '-zz', ' ', '…', 'ABC', '1.5', '12:34', 'zzzzzzz']) assert.equal(cards.textToMask(garbage), 0, `"${garbage}"`);
  assert.deepEqual([0, null, undefined, NaN].map(cards.maskToText), ['0', '0', '0', '0']);
});

test('whose shop it is, long and short; a place with no name reads by its number and day', () => {
  const both = (over) => [cards.whoLine(tag(over)), cards.whoShort(tag(over)), cards.whoAndPlace(tag({ ...over, placeName: 'Kwari shop' }))];
  assert.deepEqual(both({}), ['👤 Bello Fabrics', 'Bello Fabrics', 'Bello Fabrics · Kwari shop']);
  assert.deepEqual(both(typedNew), ['👤 New customer: "Blue gate, Kwari"', '"Blue gate, Kwari"', '"Blue gate, Kwari" · Kwari shop']);
  assert.deepEqual(both(typedLater), ['👤 Customer to add later: "Blue gate, Kwari"', '"Blue gate, Kwari"', '"Blue gate, Kwari" · Kwari shop']);
  assert.deepEqual(both(nobody), ['👤 No customer yet', 'no customer yet', 'no customer yet · Kwari shop']);
  assert.deepEqual(both({ customerName: null }), ['👤 Customer', 'Customer', 'Customer · Kwari shop'], 'never "null"');
  assert.equal(cards.whoLine(tag({ shopName: 'Blue gate, Kwari', shopKind: 'new' })), '👤 Bello Fabrics', 'once named, the signboard no longer speaks');
  assert.deepEqual([cards.whoAndPlace(tag()), cards.placeLabel(tag({ placeName: 'Kwari shop' })), cards.placeLabel(tag())], ['Bello Fabrics', 'Kwari shop', 'T-0042 · 31-Dec-2026']);
});

test('a position is rough only when the phone says it is worse than the limit', () => {
  const cases = [[101, 100, true], [250, '100', true], [250, 1, true], [100, 100, false], [18, 100, false], [null, 100, false], [undefined, 100, false], [250, 0, false], [250, undefined, false]];
  for (const [accuracy, limit, rough] of cases) assert.equal(cards.isRough(tag({ accuracy }), limit), rough, `${accuracy} m with a limit of ${limit}`);
});

/* ─────────────────────────────── screen 1 ─────────────────────────────── */
const FIRST = ['🏪 Tag a shop', 'Stand at the shop, then tap 📡 Share my position.'];
const TILE_MENU = '🏠 Menu <tgs:menu>';

test('screen 1: the card, and under it the line that carries the Share button', () => {
  is(cards.home(), [...FIRST, TILE_MENU]);
  is(cards.home({ saved: 0, sendable: 0, sent: 0, waitingAll: 0, savedByOthers: '', places: 0 }), [...FIRST, TILE_MENU]);
  const keyboard = { keyboard: [[{ text: '📡 Share my position', request_location: true }]], resize_keyboard: true, one_time_keyboard: true };
  assert.deepEqual(cards.keyboardLine(), { text: '👇 This button sends where you are standing.', keyboard });
  assert.deepEqual(cards.keyboardLine(true), { text: '👇 Tap the button to share the position again.', keyboard });
});

test('screen 1 with saved and sent tags: how many, and where they are', () => {
  is(cards.home({ saved: 2, sendable: 2, sent: 5 }), [...FIRST, '🗂 2 saved, not sent',
    '🗂 My saved tags (2) <tgs:ms> | ✅ Send all (2) <tgs:sa>', '📨 My sent tags <tgs:mt>', TILE_MENU]);
  is(cards.home({ saved: 1, sendable: 1, sent: 1 }), [...FIRST, '🗂 1 saved, not sent',
    '🗂 My saved tags (1) <tgs:ms> | ✅ Send all (1) <tgs:sa>', '📨 My sent tags <tgs:mt>', TILE_MENU]);
  assert.deepEqual(rowsOf(cards.home({ saved: 3, sendable: 0 })), ['🗂 My saved tags (3) <tgs:ms>', TILE_MENU], 'none says whose shop it is: nothing can go');
});

test('screen 1 of an admin: what waits, what others saved, and no Send all', () => {
  is(cards.home({ isAdmin: true, saved: 2, sendable: 2, sent: 1, waitingAll: 3, savedByOthers: 'Abdul 2 · Chidi 1' }), [
    ...FIRST, '🗂 2 not finished', '⏳ 3 tags wait for an admin', '🗂 Saved by others, not sent: Abdul 2 · Chidi 1',
    '🗂 My saved tags (2) <tgs:ms>', '📨 My sent tags <tgs:mt> | ⏳ Waiting tags (3) <tgs:wl>', TILE_MENU]);
  is(cards.home({ isAdmin: true, waitingAll: 1, places: 1 }), [...FIRST, '⏳ 1 tag waits for an admin', '⏳ Waiting tags (1) <tgs:wl>', '🗂 Tagged shops (1) <tgs:pl>', TILE_MENU]);
  is(cards.home({ isAdmin: true, saved: 0, sent: 0, waitingAll: 0, savedByOthers: '', places: 0 }), [...FIRST, TILE_MENU]);
  is(cards.home({ waitingAll: 3, savedByOthers: 'Chidi 1', places: 4 }), [...FIRST, TILE_MENU]); // an employee is never told, whatever is handed in
});

test('a plain card has the way back to the menu; the words for "not now" are the signed-off ones', () => {
  is(cards.notice(cards.NOT_AVAILABLE), ['🏪 Tagging is not available right now. Try again in a few minutes.', MENU]);
});

/* ─────────────────────────────── screen 2 ─────────────────────────────── */
const SHOPS = ['Bello Fabrics', 'Danjuma Stores', 'Garba & Sons', 'Halima Textiles', 'Ibrahim Tex', 'Lawal Stores', 'Nasiru Fabrics', 'Okoro Clothing'];
const REGISTER = [...SHOPS, ...Array.from({ length: 18 }, (_, i) => `Shop ${i + 9}`)].map((name, i) => ({ customer_id: `c${i + 1}`, name, status: 'Active' }));
const NEW_OR_LATER = '🆕 New customer <tgs:nc:42> | ⏳ Add customer later <tgs:lt:42>';
const ASK = ['👤 Whose shop is this?', 'Tap the customer, or type part of the name.'];
const whoOf = (items, { page = 0, ...more } = {}) => cards.who(tag(), { pg: paginate(items, page, cards.PER_PAGE), counts: {}, q: '', ...more });
const turning = (card, verb) => rowsOf(card).filter((row) => row.includes(`<tgs:${verb}:42:`));

test('the line that answers a position', () => {
  assert.equal(cards.ackLine(new Date(AT)), '📍 Position saved · 10:41. Not sent yet.');
  assert.equal(cards.ackLine(new Date(AT), { replaced: true }), '📍 New position saved · 10:41.');
});

test('screen 2: eight customers a page, how many places a tagged one has, each chip by the customer\'s id', () => {
  is(whoOf(REGISTER, { counts: { c4: 1, c30: 9 } }), [...ASK, 'page 1 of 4',
    'Bello Fabrics <tgs:c:42:c1> | Danjuma Stores <tgs:c:42:c2>', 'Garba & Sons <tgs:c:42:c3> | Halima Textiles 📍1 <tgs:c:42:c4>',
    'Ibrahim Tex <tgs:c:42:c5> | Lawal Stores <tgs:c:42:c6>', 'Nasiru Fabrics <tgs:c:42:c7> | Okoro Clothing <tgs:c:42:c8>',
    'Next ▶ <tgs:cp:42:1>', NEW_OR_LATER, DROP_OR_MENU]);
});

test('screen 2 on a middle page, on the last page, and with one page only', () => {
  const at = (page) => { const card = whoOf(REGISTER, { page }); return [linesOf(card)[2], ...turning(card, 'cp')]; };
  assert.deepEqual([at(2), at(3)], [['page 3 of 4', '◀ Back <tgs:cp:42:1> | Next ▶ <tgs:cp:42:3>'], ['page 4 of 4', '◀ Back <tgs:cp:42:2>']]);
  is(whoOf(REGISTER.slice(0, 3)), [...ASK, 'Bello Fabrics <tgs:c:42:c1> | Danjuma Stores <tgs:c:42:c2>', 'Garba & Sons <tgs:c:42:c3>', NEW_OR_LATER, DROP_OR_MENU]);
});

test('a customer list of more than one page that is for tapping only offers 🔎 Search by name; a short one, or one that takes a typed name, does not', () => {
  const search = (card) => rowsOf(card).filter((r) => r.includes('🔎'));
  const whom = (n, typed) => cards.who(tag(), { pg: paginate(REGISTER.slice(0, n), 0, cards.PER_PAGE), counts: {} }, { typed });
  const named = (n, typed, verbs) => cards.namePicker(tag(), { pg: paginate(REGISTER.slice(0, n), 0, cards.PER_PAGE), q: '' }, verbs, { typed });
  assert.deepEqual(search(whom(9, false)), ['🔎 Search by name <tgs:cs:42>']);
  assert.deepEqual([search(named(9, false, BY_ADMIN)), search(named(9, false, BY_TAGGER))], [['🔎 Search by name <tgs:an:42:0:s>'], ['🔎 Search by name <tgs:tn:42:0:s>']]);
  assert.deepEqual([whom(8, false), whom(9, true), named(8, false, BY_ADMIN), named(9, true, BY_ADMIN)].map(search), [[], [], [], []]);
});

test('screen 2 while another screen of the bot is open: for tapping only, and it does not ask to type', () => {
  const list = { pg: pageOf(REGISTER.slice(0, 1)), counts: {} };
  assert.deepEqual(linesOf(cards.who(tag(), list, { typed: false })), [ASK[0], 'Tap the customer.']);
  assert.deepEqual(rowsOf(cards.who(tag(), list, { typed: false })), rowsOf(cards.who(tag(), list)));
  // the same for a person with no customer list: the words name the button that takes the typed line
  assert.deepEqual(linesOf(cards.who(tag(), null, { typed: false })), [ASK[0], "Tap ✏️ Type the name, then type the name on the shop's signboard."]);
  assert.deepEqual(rowsOf(cards.who(tag(), null, { typed: false })), rowsOf(cards.who(tag(), null)));
});

test('screen 2 for an employee whose store has no customer yet: nothing to tap, and it says so', () => {
  is(whoOf([]), [ASK[0], 'No customer is listed for your store yet.', NEW_OR_LATER, DROP_OR_MENU]);
});

test('screen 2 after a search: what was typed, how many were found, and the way to clear it', () => {
  is(whoOf(REGISTER.slice(0, 1), { q: 'bel' }), [ASK[0], '🔎 "bel": 1 found. Tap the customer, or type again.', 'Bello Fabrics <tgs:c:42:c1>', '✖ Clear search <tgs:cx:42>', NEW_OR_LATER, DROP_OR_MENU]);
  is(whoOf([], { q: 'zzz' }), [ASK[0], '🔎 "zzz": nobody found. Type again, or add the customer later.', '✖ Clear search <tgs:cx:42>', NEW_OR_LATER, DROP_OR_MENU]);
  const many = whoOf(REGISTER.slice(8, 20), { q: 'shop', page: 1 });
  assert.deepEqual(linesOf(many).slice(1), ['🔎 "shop": 12 found. Tap the customer, or type again.', 'page 2 of 2']);
  assert.deepEqual(turning(many, 'cp'), ['◀ Back <tgs:cp:42:0>']);
  const echo = (q, items) => linesOf(whoOf(items, { q }))[1].split('": ')[0];
  for (const items of [REGISTER, []]) assert.deepEqual([echo('a'.repeat(30), items), echo('a'.repeat(31), items)], [`🔎 "${'a'.repeat(30)}`, `🔎 "${'a'.repeat(29)}…`]);
});

test('screen 2 for a person with no customer list, and when the list could not be read', () => {
  for (const none of [null, undefined, {}]) is(cards.who(tag(), none), [ASK[0], 'Type the name on the shop\'s signboard.', '✏️ Type the name <tgs:lt:42>', DROP_OR_MENU]);
  is(cards.who(tag(), { failed: true }), [ASK[0], 'The customer list could not be read just now.', '🔄 Try again <tgs:cr:42> | ⏳ Add customer later <tgs:lt:42>', DROP_OR_MENU]);
});

test('a long name on a chip is shortened, and its number of places stays', () => {
  const long = [{ customer_id: 'c1', name: 'Alhaji Bello Fabrics and Textiles Limited' }];
  assert.equal(rowsOf(whoOf(long))[0], 'Alhaji Bello Fabrics and Te… <tgs:c:42:c1>');
  assert.equal(rowsOf(whoOf(long, { counts: { c1: 12 } }))[0], 'Alhaji Bello Fabrics an… 📍12 <tgs:c:42:c1>');
});

test('the two typed lines: the shop\'s name, and a place\'s name', () => {
  for (const [kind, head] of [['new', '🆕 New customer · T-0042'], ['later', '⏳ Customer to add later · T-0042']]) {
    is(cards.shopPrompt(tag(), kind), [head, 'Type the name on the shop\'s signboard.', '⬅ Back <tgs:cc:42>']);
  }
  const ask = ['✏️ Name this place · T-0042', 'Type a short name that tells it from the customer\'s other places, for example: Kwari shop.'];
  is(cards.placePrompt(tag()), [...ask, '⬅ Back <tgs:v:42>']);
  is(cards.placePrompt(tag({ placeName: 'Gate 2' })), [...ask, 'Now: Gate 2', '🧹 No name <tgs:px:42>', '⬅ Back <tgs:v:42>']);
});

/* ─────────────────────────────── screen 3 ─────────────────────────────── */
test('screen 3, an employee: the check card of the signed-off layout', () => {
  is(cards.check(tag()), ['🏪 Check and send · T-0042', '👤 Bello Fabrics', '🕙 31-Dec-2026 10:41', 'What does it sell? Optional.', ...CHIPS, SEND, ...KEEP, DELETE]);
});

test('screen 3: a tick shows on its chip, a place on its own line, a typed name by what it is', () => {
  const ticked = cards.check(tag({ hint: ['TR', 'Cashmere'], placeName: 'Kwari shop' }));
  assert.deepEqual(linesOf(ticked), ['🏪 Check and send · T-0042', '👤 Bello Fabrics', '📍 Kwari shop', '🕙 31-Dec-2026 10:41', 'What does it sell? Optional.']);
  assert.deepEqual(rowsOf(ticked), ['☑ Cashmere <tgs:h:42:0> | ☐ Chinos <tgs:h:42:1> | ☐ Gaberdine <tgs:h:42:2>', '☐ Senator <tgs:h:42:3> | ☑ TR <tgs:h:42:4>', SEND, ...KEEP, DELETE]);
  assert.equal(linesOf(cards.check(tag(typedNew)))[1], '👤 New customer: "Blue gate, Kwari"');
  assert.equal(linesOf(cards.check(tag(typedLater)))[1], '👤 Customer to add later: "Blue gate, Kwari"');
  assert.deepEqual(rowsOf(cards.check(tag(typedNew))), rowsOf(cards.check(tag())), 'a typed name is sent the same way');
});

test('screen 3 near another place of the customer: it says so before sending, two at most, and never refuses', () => {
  const warned = (list, names, over) => linesOf(cards.check(tag(over), { near: list, names })).slice(3, -1);
  assert.deepEqual(warned([near()], NAMES), ['⚠️ 12 m from a place of Bello Fabrics already tagged (Musa, 12-Dec-2026)']);
  assert.deepEqual(warned([near({ m: 0 }), near({ m: 30, status: 'waiting', by: '4242', at: '2026-12-30T23:30:00.000Z' }), near({ m: 41 })], NAMES), [
    '⚠️ 0 m from a place of Bello Fabrics already tagged (Musa, 12-Dec-2026)', '⚠️ 30 m from another tag of Bello Fabrics that waits for approval (Abdul, 31-Dec-2026)']);
  assert.deepEqual(warned([near()], {}, { customerName: null }), ['⚠️ 12 m from a place of this customer already tagged (someone, 12-Dec-2026)']);
  assert.deepEqual(rowsOf(cards.check(tag(), { near: [near()], names: NAMES })), rowsOf(cards.check(tag())));
});

test('screen 3 with a rough position: it says so and offers to share again', () => {
  const rough = cards.check(tag({ accuracy: 250.4 }), { roughM: 100 });
  assert.equal(linesOf(rough)[3], '⚠️ The phone gave a rough position (within 250 m). 📡 Share again is better.');
  assert.deepEqual(rowsOf(rough), [...CHIPS, SEND, ...KEEP, '📡 Share again <tgs:ps:42>', DELETE]);
  assert.deepEqual(cards.check(tag({ accuracy: 100 }), { roughM: 100 }), cards.check(tag()), 'at the limit nothing is said');
});

test('screen 3 of an admin: a category is needed, and the admin saves it', () => {
  const head = ['🏪 Check and save · T-0042', '👤 Bello Fabrics', '🕙 31-Dec-2026 10:41', 'Which category?'];
  is(cards.check(tag(), { isAdmin: true }), [...head, ...CHIPS, ...KEEP, DELETE]);
  is(cards.check(tag({ hint: ['Chinos'] }), { isAdmin: true }), [...head, '☐ Cashmere <tgs:h:42:0> | ☑ Chinos <tgs:h:42:1> | ☐ Gaberdine <tgs:h:42:2>', CHIPS[1], '✅ Save <tgs:os:42>', ...KEEP, DELETE]);
});

test('screen 3 of an admin with no customer: it stays saved until the customer is picked', () => {
  is(cards.check(tag({ ...typedNew, hint: ['TR'] }), { isAdmin: true }), ['🏪 Check and save · T-0042', '👤 New customer: "Blue gate, Kwari"', '🕙 31-Dec-2026 10:41',
    'An admin saves a tag under its customer: tap ⬅ Change customer and pick one.', ...KEEP, DELETE]);
});

test('Delete asks once, and names what goes', () => {
  for (const [over, whose] of [[{}, 'Bello Fabrics'], [nobody, 'no customer yet']]) {
    is(cards.deleteAsk(tag(over)), ['🗑 Delete T-0042?', `${whose} · 🕙 31-Dec-2026 10:41`, 'The saved position is deleted with it.', '🗑 Yes, delete <tgs:dy:42> | ⬅ Keep it <tgs:v:42>']);
  }
});

/* ─────────────────────────────── sent ─────────────────────────────── */
test('the receipt is the person\'s record: the signed-off words and no button', () => {
  is(cards.receipt(tag()), ['📨 Sent for approval · T-0042', '👤 Bello Fabrics · 🕙 31-Dec-2026 10:41', 'One admin approves it. You will be told.']);
  is(cards.receipt(tag({ placeName: 'Kwari shop' })), ['📨 Sent for approval · T-0042', '👤 Bello Fabrics · Kwari shop · 🕙 31-Dec-2026 10:41', 'One admin approves it. You will be told.']);
  for (const [over, whose] of [[typedNew, 'New customer'], [typedLater, 'Customer to add later']]) {
    is(cards.receipt(tag(over)), ['📨 Sent for approval · T-0042', `👤 ${whose}: "Blue gate, Kwari" · 🕙 31-Dec-2026 10:41`, 'One admin approves it once the customer is named. You will be told.']);
  }
});

test('an admin\'s own tag: saved under its categories, no button', () => {
  const own = { ...approved, ownAdmin: true, by: '777' };
  is(cards.ownReceipt(tag({ ...own, placeName: 'Kwari shop' })), ['✅ Saved · T-0042', '👤 Bello Fabrics · Kwari shop', '🏷 Cashmere, TR · 🕙 31-Dec-2026 10:41', 'The other admins are told.']);
  assert.equal(linesOf(cards.ownReceipt(tag(own)))[1], '👤 Bello Fabrics');
});

test('under a receipt: another shop or the menu, what is still saved, and ✅ Send all when something can go', () => {
  const again = '🏪 Tag another shop <tgs:home> | 🏠 Menu <act:__back__>';
  for (const facts of [undefined, {}, { saved: 0, sendable: 0 }]) is(cards.nextLine(facts), ['Another shop?', again]);
  for (const n of [1, 2]) is(cards.nextLine({ saved: n, sendable: n }), [`🗂 ${n} saved, not sent.`, `🗂 My saved tags (${n}) <tgs:ms> | ✅ Send all (${n}) <tgs:sa>`, again]);
  for (const facts of [{}, { sendable: 0 }]) is(cards.nextLine({ saved: 3, ...facts }), ['🗂 3 saved, not sent.', '🗂 My saved tags (3) <tgs:ms>', again]);
  is(cards.nextLine({ saved: 3, sendable: 3, isAdmin: true }), ['🗂 3 not finished.', '🗂 My saved tags (3) <tgs:ms>', again]); // an admin sends nothing
});

test('something did not work: one line, and a way on for who reads it', () => {
  is(cards.failed('⚠️ No.'), ['⚠️ No.', '🏪 Tag a shop <tgs:home> | 🏠 Menu <act:__back__>']);
  is(cards.failed('⚠️ No.', { admin: true }), ['⚠️ No.', '⏳ Waiting tags <tgs:wl> | 🏠 Menu <act:__back__>']);
});

test('an admin finishes a tag, an employee sends it: every line says the one that is meant', () => {
  assert.deepEqual([cards.ackLine(AT), cards.ackLine(AT, { isAdmin: true })], ['📍 Position saved · 10:41. Not sent yet.', '📍 Position saved · 10:41. Not finished yet.']);
  assert.equal(linesOf(cards.savedList(pageOf([tag()]), { isAdmin: true }))[1], 'Not finished yet. Tap one to open it.');
  const line = (o) => drawn(cards.unsentReminder({ n: 1, oldestId: 42, daysLeft: 12, ...o }));
  assert.deepEqual(line({ isAdmin: true }), ['🗂 1 shop tag is not finished. T-0042 is deleted in 12 days.', '🗂 My saved tags <tgs:ms>']);
  assert.deepEqual(line({ sendable: 0 }), ['🗂 1 shop tag is saved and not sent. T-0042 is deleted in 12 days.', '🗂 My saved tags <tgs:ms>'], 'nothing can be sent: no button that only refuses');
  assert.match(cards.sweptNotice(tag(), 14, { isAdmin: true }), /was not finished in 14 days and was deleted\.$/);
  assert.equal(linesOf(cards.ownReceipt(tag(approved), { others: 0 })).includes('The other admins are told.'), false, 'the only admin: nobody is told');
});

test('a tag on the person\'s own screen, in one line: kept, not finished, sent', () => {
  assert.equal(cards.keptLine(tag({ placeName: 'Kwari shop' })), '🗂 Saved, not sent · T-0042 · Bello Fabrics · Kwari shop');
  assert.equal(cards.keptLine(tag(nobody), { isAdmin: true }), '🗂 Not finished · T-0042 · no customer yet');
  assert.equal(cards.keptLine(tag(typedNew), { sent: true }), '📨 Sent · T-0042 · "Blue gate, Kwari"');
});

test('a new customer: the offer to add it as a prospect, through the one door, and what has to follow', () => {
  const ADD = '🆕 Add Prospect <act:add_prospect>';
  const mine = (n) => `Add it as a prospect. Once an admin has approved that, name the customer on ${n} under 📨 My sent tags.`;
  is(cards.prospectOffer(tag(typedNew)), ['🆕 "Blue gate, Kwari" is not on the customer list yet.', mine('T-0042'), ADD]);
  is(cards.prospectOffer([tag(typedNew)], { canName: false }), ['🆕 "Blue gate, Kwari" is not on the customer list yet.', 'Add it as a prospect. Once an admin has approved that, an admin names the customer on T-0042.', ADD]);
  const many = Array.from({ length: 8 }, (_, i) => tag({ ...typedNew, id: i + 1, shopName: `Shop ${i + 1}` }));
  is(cards.prospectOffer(many.slice(0, 2)), ['🆕 "Shop 1", "Shop 2" are not on the customer list yet.', 'Add each as a prospect. Once an admin has approved that, name the customer on its tag under 📨 My sent tags.', ADD]);
  assert.equal(linesOf(cards.prospectOffer(many))[0], '🆕 "Shop 1", "Shop 2", "Shop 3", "Shop 4", "Shop 5", "Shop 6" and 2 more are not on the customer list yet.');
});

test('a "new" customer who is on the list already: nobody has to be added', () => {
  const t = tag({ ...typedNew, shopName: 'Bello Fabrics' });
  is(cards.alreadyListed(t), ['👤 "Bello Fabrics" is on the customer list already. Name it on T-0042 under 📨 My sent tags, or an admin does.', '👤 Name T-0042 <tgs:tw:42>']);
  is(cards.alreadyListed(t, { canName: false }), ['👤 "Bello Fabrics" is on the customer list already. An admin names it on T-0042.']);
});

test('Send all: what went, and what stays saved', () => {
  const ids = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
  const twelve = 'T-0001, T-0002, T-0003, T-0004, T-0005, T-0006, T-0007, T-0008, T-0009, T-0010, T-0011, T-0012';
  is(cards.sentAll([{ id: 41 }, { id: 42 }], 0), ['📨 Sent 2 for approval: T-0041, T-0042.', 'One admin approves each. You will be told.']);
  is(cards.sentAll([{ id: 41 }, { id: 42 }], 1), ['📨 Sent 2 for approval: T-0041, T-0042.', 'One admin approves each. You will be told.', '1 stays saved: it has no customer yet.']);
  assert.equal(linesOf(cards.sentAll(ids(1), 3)).at(-1), '3 stay saved: they have no customer yet.');
  const some = [{ id: 41, customerId: 'c1' }, { id: 42, customerId: null }, { id: 43, customerId: null }];
  assert.equal(linesOf(cards.sentAll(some.slice(0, 2), 0))[2], 'T-0042 needs its customer named first: 📨 My sent tags.');
  assert.equal(linesOf(cards.sentAll(some, 0, { canName: false }))[2], 'T-0042, T-0043 need their customer named first: an admin does that.');
  assert.deepEqual([12, 13, 15].map((n) => linesOf(cards.sentAll(ids(n), 0))[0]), [`📨 Sent 12 for approval: ${twelve}.`, `📨 Sent 13 for approval: ${twelve} and 1 more.`, `📨 Sent 15 for approval: ${twelve} and 3 more.`]);
});

test('Send all when nothing could go says why', () => {
  is(cards.sentAll([], 1), ['Nothing was sent: 1 saved tag has no customer yet. Open it and say whose shop it is.']);
  is(cards.sentAll([], 2), ['Nothing was sent: 2 saved tags have no customer yet. Open each and say whose shop it is.']);
  is(cards.sentAll([], 0), ['Nothing is saved, so nothing was sent.']);
});

/* ─────────────────────────────── the tagger's lists ─────────────────────────────── */
const AGAIN = '🏪 Tag a shop <tgs:home> | 🏠 Menu <act:__back__>';

test('My saved tags: one row a tag, by its number, whose shop, day and time', () => {
  const three = [tag({ id: 44, ...nobody, at: '2026-12-31T23:30:00.000Z' }), tag({ id: 43, ...typedNew }), tag()];
  is(cards.savedList(pageOf(three), { sendable: 2 }), ['🗂 My saved tags · 3', 'Not sent yet. Tap one to open it.',
    'T-0044 · no customer yet · 01-Jan-27 00:30 <tgs:o:44>', 'T-0043 · "Blue gate, Kwari" · 31-Dec-26 10:41 <tgs:o:43>', 'T-0042 · Bello Fabrics · 31-Dec-26 10:41 <tgs:o:42>', '✅ Send all (2) <tgs:sa>', AGAIN]);
  is(cards.savedList(pageOf([])), ['🗂 My saved tags · 0', 'Nothing is saved.', AGAIN]);
  const sendAll = (c) => buttonsOf(cards.savedList(pageOf(three), c)).some((b) => b.callback_data === 'tgs:sa');
  assert.deepEqual([sendAll({ sendable: 1 }), sendAll({ sendable: 0 }), sendAll(), sendAll({ sendable: 2, isAdmin: true })], [true, false, false, false], 'nothing that can go, or an admin');
});

test('one line of My sent tags for each thing that can have happened', () => {
  const line = (over, names = NAMES) => cards.sentLine(tag(over), names, NOW);
  const waiting = { status: 'waiting', sentAt: earlier(2 * HOUR) };
  assert.equal(line({ ...waiting, placeName: 'Kwari shop' }), '⏳ T-0042 · Bello Fabrics · Kwari shop · waiting 2h');
  assert.equal(line({ ...waiting, ...typedLater }), '⏳ T-0042 · "Blue gate, Kwari" · waiting 2h · needs its customer');
  assert.equal(line(approved), '✅ T-0042 · Bello Fabrics · Cashmere, TR · approved by Musa 31-Dec-2026');
  assert.equal(line({ ...approved, by: '777', decidedBy: '777', ownAdmin: true }), '✅ T-0042 · Bello Fabrics · Cashmere, TR · saved 31-Dec-2026');
  assert.equal(line(rejected), '❌ T-0042 · Bello Fabrics · rejected by Musa: Not relevant');
  assert.equal(line(rejected, {}), '❌ T-0042 · Bello Fabrics · rejected by an admin: Not relevant', 'never a bare number');
  assert.equal(line({ ...approved, status: 'removed', removedAt: '2027-01-02T23:30:00.000Z' }), '🗑 T-0042 · Bello Fabrics · removed 03-Jan-2027');
  assert.equal(line({ status: 'saved' }), 'T-0042 · Bello Fabrics', 'nothing happened, nothing said');
});

test('an approved tag in the list names its categories whole while they fit, then how many more', () => {
  const read = (categories) => cards.sentLine(tag({ ...approved, categories }), NAMES, NOW).split(' · ')[2];
  assert.equal(read(FIVE), 'Cashmere, Chinos, Gaberdine, Senator, TR');
  const many = Array.from({ length: 24 }, (_, i) => `Category ${i + 1} `.padEnd(24, 'x'));
  const [shown, more] = read(many).split(' +');
  const names = shown.split(', ');
  assert.deepEqual([names, more], [many.slice(0, names.length), `${24 - names.length} more`]);
});

test('My sent tags: a waiting one opens, and says when it needs its customer', () => {
  const waiting = { status: 'waiting', sentAt: earlier(5 * 60000) };
  const list = [tag({ id: 46, ...waiting }), tag({ id: 45, ...waiting, ...typedNew }), tag({ id: 44, ...waiting }), tag({ id: 43, ...waiting }), tag(approved)];
  is(cards.sentList(pageOf(list), NAMES, NOW), ['📨 My sent tags · 5', '⏳ T-0046 · Bello Fabrics · waiting 5 min', '⏳ T-0045 · "Blue gate, Kwari" · waiting 5 min · needs its customer',
    '⏳ T-0044 · Bello Fabrics · waiting 5 min', '⏳ T-0043 · Bello Fabrics · waiting 5 min', '✅ T-0042 · Bello Fabrics · Cashmere, TR · approved by Musa 31-Dec-2026',
    '⏳ T-0046 <tgs:tw:46> | 👤 Name T-0045 <tgs:tw:45> | ⏳ T-0044 <tgs:tw:44>', '⏳ T-0043 <tgs:tw:43>', AGAIN]);
  is(cards.sentList(pageOf([]), {}, NOW), ['📨 My sent tags · 0', 'Nothing was sent yet.', AGAIN]);
});

const LISTS = { ms: (pg) => cards.savedList(pg), mt: (pg) => cards.sentList(pg, NAMES, NOW), wl: (pg) => cards.waitingList(pg, NAMES, NOW) };

test('the three lists turn their pages: the page line, and ◀ Back and Next ▶ where there is one', () => {
  for (const [verb, build] of Object.entries(LISTS)) {
    const at = (page, pages) => {
      const card = build(pageOf([tag({ status: 'waiting', sentAt: AT })], { page, pages, total: pages * 8 }));
      return [...linesOf(card).filter((l) => l.startsWith('page ')), ...rowsOf(card).filter((r) => new RegExp(`<tgs:${verb}:\\d+>`).test(r))];
    };
    assert.deepEqual([at(0, 1), at(0, 2), at(1, 2)], [[], ['page 1 of 2', `Next ▶ <tgs:${verb}:1>`], ['page 2 of 2', `◀ Back <tgs:${verb}:0>`]]);
    assert.deepEqual(at(1, 3), ['page 2 of 3', `◀ Back <tgs:${verb}:0> | Next ▶ <tgs:${verb}:2>`]);
  }
});

test('a row of My saved tags and of Waiting tags holds 58 characters, and is never longer', () => {
  const row = (verb, length) => buttonsOf(LISTS[verb](pageOf([tag({ customerName: 'n'.repeat(length), sentAt: earlier(2 * HOUR) })])))[0].text;
  assert.deepEqual([row('ms', 31), row('wl', 36)], [`T-0042 · ${'n'.repeat(31)} · 31-Dec-26 10:41`, `T-0042 · Abdul · ${'n'.repeat(36)} · 2h`]);
  for (const long of [row('ms', 32), row('wl', 37), row('ms', 200), row('wl', 200)]) assert.ok(long.length <= 58 && long.startsWith('T-0042 · ') && long.includes('…'), long);
});

test('the tagger\'s own waiting tag: name its customer when it has none, remind when that is open', () => {
  const sent = { status: 'waiting', sentAt: earlier(3 * DAY) };
  is(cards.waitingMine(tag({ ...sent, placeName: 'Kwari shop' }), { now: NOW }), ['⏳ Waiting for an admin · T-0042', '👤 Bello Fabrics · Kwari shop', '🕙 31-Dec-2026 10:41 · sent 3d ago', '⬅ My sent tags <tgs:mt>']);
  is(cards.waitingMine(tag({ ...sent, ...typedNew }), { now: NOW, canRemind: true }), ['⏳ Waiting for an admin · T-0042', '👤 New customer: "Blue gate, Kwari"', '🕙 31-Dec-2026 10:41 · sent 3d ago',
    'It can be approved once its customer is named.', '👤 Name the customer <tgs:tn:42>', '🔔 Remind admins <tgs:rn:42>', '⬅ My sent tags <tgs:mt>']);
});

/* ─────────────────────────────── the admin ─────────────────────────────── */
const spoken = { status: 'waiting', sentAt: AT, placeName: 'Kwari shop', hint: ['Cashmere', 'TR'] };
const OPENED = ['🏪 T-0042 · Bello Fabrics · Kwari shop', 'Abdul · 31-Dec-2026 10:41 · within 18 m', '🏷 Abdul ticked: Cashmere, TR'];
const DECIDE = ['👤 Change customer <tgs:an:42> | ❌ Reject <tgs:ar:42>', '⬅ Waiting tags <tgs:wb:42>'];

test('the message an admin is sent for one tag: the signed-off layout', () => {
  is(cards.adminNotice(tag(spoken), { names: NAMES, near: [near()] }), ['🏪 Shop tag to approve · T-0042', 'From: Abdul · 31-Dec-2026 10:41', '👤 Bello Fabrics · Kwari shop', '🏷 Abdul ticked: Cashmere, TR',
    '⚠️ 12 m from another place of Bello Fabrics (Musa, 12-Dec-2026)', '📍 Open to approve <tgs:ao:42>']);
});

test('the same message for a tag with no customer, no tick and an unknown sender', () => {
  is(cards.adminNotice(tag({ ...typedNew, placeName: 'Kwari shop' }), {}), ['🏪 Shop tag to approve · T-0042', 'From: An employee · 31-Dec-2026 10:41', '👤 New customer: "Blue gate, Kwari" · Kwari shop', '📍 Open to approve <tgs:ao:42>']);
  assert.equal(linesOf(cards.adminNotice(tag(typedLater)))[2], '👤 Customer to add later: "Blue gate, Kwari"');
  assert.equal(linesOf(cards.adminNotice(tag(), { names: NAMES, near: [near({ status: 'waiting' })] })).at(-1), '⚠️ 12 m from another tag of Bello Fabrics that waits for approval (Musa, 12-Dec-2026)');
});

test('three tags or more from one Send are one message', () => {
  is(cards.adminBundle(5, 'Abdul'), ['🏪 Abdul sent 5 shop tags for approval.', '⏳ Open the waiting tags <tgs:wl>']);
  assert.equal(cards.adminBundle(3).text, '🏪 An employee sent 3 shop tags for approval.');
});

test('the opened tag: every chip unticked, what the tagger ticked only printed, no Approve yet', () => {
  is(cards.adminOpen(tag(spoken), { names: NAMES }), [...OPENED, 'Which category?',
    '☐ Cashmere <tgs:av:42:1:3> | ☐ Chinos <tgs:av:42:2:3> | ☐ Gaberdine <tgs:av:42:4:3>', '☐ Senator <tgs:av:42:8:3> | ☐ TR <tgs:av:42:g:3>', ...DECIDE]);
});

test('the name typed at the shop stays on every admin\'s card once a customer was picked, and on the tagger\'s', () => {
  const named = tag({ ...spoken, shopName: 'Blue gate', shopKind: 'later', sentAt: AT });
  const line = 'Typed at the shop: "Blue gate"';
  for (const card of [cards.adminNotice(named, { names: NAMES }), cards.adminOpen(named, { names: NAMES }), cards.waitingMine(named, { now: NOW }),
    cards.namePicker(named, { pg: pageOf([]), q: '' }, BY_ADMIN)]) assert.equal(linesOf(card).filter((l) => l === line).length, 1);
  for (const card of [cards.adminNotice(tag(spoken), { names: NAMES }), cards.adminOpen(tag(spoken), { names: NAMES })]) assert.equal(card.text.includes('Typed at the shop'), false);
  assert.equal(cards.adminNotice(tag(typedLater)).text.includes('Typed at the shop'), false, 'without a customer the name is on the card already');
});

test('the opened tag once a category is ticked: Approve names it and carries the tag\'s rev', () => {
  is(cards.adminOpen(tag(spoken), { names: NAMES, mask: 0b10001 }), [...OPENED, 'Which category?',
    '☑ Cashmere <tgs:av:42:g:3> | ☐ Chinos <tgs:av:42:j:3> | ☐ Gaberdine <tgs:av:42:l:3>', '☐ Senator <tgs:av:42:p:3> | ☑ TR <tgs:av:42:1:3>', '✅ Approve under Cashmere, TR <tgs:ok:42:3:h>', ...DECIDE]);
  assert.deepEqual(cards.adminOpen(tag(spoken), { mask: 0b1100001 }), cards.adminOpen(tag(spoken)), 'a mask of another list opens it unticked');
});

test('24 categories: each has its chip, ticked and unticked one by one with the buttons as they are drawn', () => {
  const options = Array.from({ length: 24 }, (_, i) => `Category ${i + 1}`);
  const open = tag({ ...spoken, options });
  const find = (mask, start) => buttonsOf(cards.adminOpen(open, { mask })).find((b) => `${b.text} `.startsWith(`${start} `));
  const maskIn = (b) => cards.textToMask(b.callback_data.split(':').at(b.callback_data.startsWith('tgs:av:') ? 3 : -1));
  let mask = 0;
  options.forEach((name, i) => {
    mask = maskIn(find(mask, `☐ ${name}`));
    assert.deepEqual(cards.ticksOf(options, maskIn(find(mask, '✅ Approve under'))), options.slice(0, i + 1));
  });
  options.forEach((name) => { mask = maskIn(find(mask, `☑ ${name}`)); });
  assert.deepEqual([mask, find(mask, '✅ Approve under')], [0, undefined]);
  assert.deepEqual(buttonsOf(cards.check(open)).slice(0, 24).map((b) => b.callback_data), options.map((_, i) => `tgs:h:42:${i}`));
});

test('a long category is shortened on its chip and on Approve', () => {
  const [whole, long] = ['c'.repeat(18), 'd'.repeat(19)];
  const chips = ['☐ cccccccccccccccccc', '☐ ddddddddddddddddd…'];
  for (const card of [cards.check(tag({ options: [whole, long] })), cards.adminOpen(tag({ options: [whole, long] }))]) assert.deepEqual(buttonsOf(card).slice(0, 2).map((b) => b.text), chips);
  const approve = (...options) => buttonsOf(cards.adminOpen(tag({ options }), { mask: 3 })).find((b) => b.callback_data.startsWith('tgs:ok:')).text;
  assert.equal(approve('a'.repeat(21), 'b'.repeat(21)), `✅ Approve under ${'a'.repeat(21)}, ${'b'.repeat(21)}`); // 60 characters
  assert.equal(approve('a'.repeat(21), 'b'.repeat(22)), `✅ Approve under ${'a'.repeat(21)}, ${'b'.repeat(20)}…`);
});

test('an opened tag with no customer: name it first, no category and no Approve', () => {
  const rest = ['It needs its customer before it can be approved.', '👤 Name the customer <tgs:an:42> | ❌ Reject <tgs:ar:42>', DECIDE[1]];
  is(cards.adminOpen(tag({ ...typedNew, placeName: 'Kwari shop', accuracy: null }), { names: NAMES, mask: 1 }), ['🏪 T-0042 · New customer: "Blue gate, Kwari"', 'Abdul · 31-Dec-2026 10:41', '📍 Kwari shop', ...rest]);
  is(cards.adminOpen(tag(typedLater)), ['🏪 T-0042 · Customer to add later: "Blue gate, Kwari"', 'An employee · 31-Dec-2026 10:41 · within 18 m', ...rest]);
});

test('no map, no approval: an opened tag whose map was not sent can only be rejected', () => {
  const words = '🗺 The map could not be sent just now. Tap ⬅ Waiting tags and open it again.';
  is(cards.adminOpen(tag(spoken), { names: NAMES, mask: 1, mapFailed: true }), [...OPENED, words, '❌ Reject <tgs:ar:42>', DECIDE[1]]);
  assert.deepEqual(rowsOf(cards.adminOpen(tag(typedNew), { mapFailed: true })), ['❌ Reject <tgs:ar:42>', DECIDE[1]]);
});

test('an opened tag near other places of the customer says so, two at most', () => {
  const list = [near(), near({ m: 33, status: 'waiting', by: '4242' }), near({ m: 40 })];
  assert.deepEqual(linesOf(cards.adminOpen(tag(spoken), { names: NAMES, near: list })).slice(3), ['⚠️ 12 m from another place of Bello Fabrics (Musa, 12-Dec-2026)', '⚠️ 33 m from another tag of Bello Fabrics that waits for approval (Abdul, 12-Dec-2026)', 'Which category?']);
});

test('a tag that waited too long says its age, and keeps the ticks on both buttons', () => {
  is(cards.adminOld(tag({ ...spoken, sentAt: '2026-12-11T23:30:00.000Z' }), { names: NAMES, ageDays: 20, mask: 0b10001 }), ['⚠️ This tag has waited 20 days', 'T-0042 · Bello Fabrics · Kwari shop', 'From Abdul · sent 12-Dec-2026',
    '✅ Approve anyway <tgs:oy:42:3:h> | ⬅ Back <tgs:av:42:h:3>']);
  assert.deepEqual(linesOf(cards.adminOld(tag(spoken), { ageDays: 1 })), ['⚠️ This tag has waited 1 day', 'T-0042 · Bello Fabrics · Kwari shop', 'From An employee · sent 31-Dec-2026']);
});

test('Reject asks one of four reasons, each by its position', () => {
  assert.deepEqual([cards.REJECT_REASONS, cards.REMOVE_REASONS], [['Not relevant', 'Wrong customer', 'Already tagged', 'Wrong position'], ['Shop closed', 'Wrong position', 'Wrong customer', 'Tagged twice']]);
  is(cards.adminRejectAsk(tag(spoken)), ['❌ Reject T-0042 · Bello Fabrics · Kwari shop?', 'Pick the reason. The person who tagged is told.',
    'Not relevant <tgs:ax:42:0:3> | Wrong customer <tgs:ax:42:1:3>', 'Already tagged <tgs:ax:42:2:3> | Wrong position <tgs:ax:42:3:3>', '⬅ Back <tgs:av:42:0>']);
});

test('after the decision: every admin\'s card says who decided, and the tagger is told', () => {
  assert.equal(cards.decidedText(tag({ ...spoken, ...approved }), NAMES), '🏪 T-0042 · Bello Fabrics · Kwari shop\n✅ Approved by Musa · Cashmere, TR · 31-Dec-2026 11:05');
  assert.equal(cards.decidedText(tag(rejected), NAMES), '🏪 T-0042 · Bello Fabrics\n❌ Rejected by Musa · Not relevant · 31-Dec-2026 11:05');
  const removed = { ...approved, status: 'removed', removedBy: '777', removeReason: 'Shop closed', removedAt: '2027-01-02T08:00:00.000Z' };
  assert.equal(cards.decidedText(tag(removed), NAMES), '🏪 T-0042 · Bello Fabrics\n✅ Approved by Musa · Cashmere, TR · 31-Dec-2026 11:05\n🗑 Removed by Krishna · Shop closed · 02-Jan-2027 09:00', 'a place that was removed since says both');
  assert.equal(cards.taggerNotice(tag(removed), NAMES), '✅ Approved by Musa · T-0042 · Bello Fabrics · Cashmere, TR\n🗑 Removed since then · Shop closed');
  assert.equal(cards.decidedText(tag({ status: 'waiting' }), NAMES), '🏪 T-0042 · Bello Fabrics', 'nothing decided, nothing said');
  assert.equal(cards.taggerNotice(tag(approved), NAMES), '✅ Approved by Musa · T-0042 · Bello Fabrics · Cashmere, TR');
  assert.equal(cards.taggerNotice(tag({ ...rejected, placeName: 'Kwari shop' }), NAMES), '❌ Rejected by Musa · T-0042 · Not relevant');
  assert.equal(cards.taggerNotice(tag(approved)), '✅ Approved by an admin · T-0042 · Bello Fabrics · Cashmere, TR');
});

test('the other admins are told of an admin\'s own saved tag in one line', () => {
  const own = tag({ ...approved, by: '777', ownAdmin: true, placeName: 'Kwari shop' });
  assert.equal(cards.ownSavedNotice(own, NAMES), '🏪 Krishna tagged a shop of Bello Fabrics · Kwari shop and saved it · T-0042 · Cashmere, TR');
  assert.equal(cards.ownSavedNotice({ ...own, placeName: null }), '🏪 An admin tagged a shop of Bello Fabrics and saved it · T-0042 · Cashmere, TR');
});

test('Waiting tags: oldest first as given, who tagged, whose shop and how long', () => {
  const back = '⬅ Approvals <abx:back> | 🏠 Menu <act:__back__>';
  const two = [tag({ id: 41, sentAt: earlier(3 * DAY) }), tag({ by: '4343', sentAt: earlier(2 * HOUR), ...typedNew })];
  is(cards.waitingList(pageOf(two), NAMES, NOW), ['⏳ Shop tags waiting · 2', 'Oldest first. Tap one to open it.', 'T-0041 · Abdul · Bello Fabrics · 3d <tgs:ao:41>', 'T-0042 · employee · "Blue gate, Kwari" · 2h <tgs:ao:42>', back]);
  is(cards.waitingList(pageOf([]), {}, NOW), ['⏳ Shop tags waiting · 0', 'Nothing waits.', back]);
});

/* ─────────────────────────────── naming the customer of a waiting tag ─────────────────────────────── */
const BY_ADMIN = { page: 'an', pick: 'ay', back: 'tgs:av:42:0' };
const BY_TAGGER = { page: 'tn', pick: 'ty', back: 'tgs:tw:42' };
const CHANGE = ['👤 Change the customer · T-0042', 'Now: Bello Fabrics'];
const TO_TAG = '⬅ Back to the tag <tgs:av:42:0>';
const pick = (items, { page = 0, q = '', over = {}, verbs = BY_ADMIN } = {}) => cards.namePicker(tag(over), { pg: paginate(items, page, cards.PER_PAGE), q }, verbs);

test('the customer picker of an admin and of the tagger: by id, with the tag\'s rev on each chip', () => {
  is(pick(REGISTER.slice(0, 3), { over: typedNew, verbs: BY_TAGGER }), ['👤 Name the customer · T-0042', 'Typed at the shop: "Blue gate, Kwari"', ASK[1],
    'Bello Fabrics <tgs:ty:42:3:c1> | Danjuma Stores <tgs:ty:42:3:c2>', 'Garba & Sons <tgs:ty:42:3:c3>', '⬅ Back to the tag <tgs:tw:42>']);
  is(pick(REGISTER.slice(0, 10), { page: 1 }), [...CHANGE, ASK[1], 'page 2 of 2', 'Shop 9 <tgs:ay:42:3:c9> | Shop 10 <tgs:ay:42:3:c10>', '◀ Back <tgs:an:42:0>', TO_TAG]);
  assert.deepEqual([turning(pick(REGISTER.slice(0, 10)), 'an'), turning(pick(REGISTER, { page: 1 }), 'an')], [['Next ▶ <tgs:an:42:1>'], ['◀ Back <tgs:an:42:0> | Next ▶ <tgs:an:42:2>']]);
});

test('the same picker after a search, with a long name, and when the list could not be read', () => {
  is(pick([REGISTER[1]], { q: 'danj' }), [...CHANGE, '🔎 "danj": 1 found.', 'Danjuma Stores <tgs:ay:42:3:c2>', '✖ Clear search <tgs:an:42:0:x>', TO_TAG]);
  is(pick([], { q: 'zzz' }), [...CHANGE, '🔎 "zzz": nobody found. Type again.', '✖ Clear search <tgs:an:42:0:x>', TO_TAG]);
  is(cards.namePicker(tag(), { failed: true }, BY_ADMIN), [...CHANGE, 'The customer list could not be read just now.', '🔄 Try again <tgs:an:42:0>', TO_TAG]);
  const echo = (q, items) => linesOf(pick(items, { q }))[2].split('": ')[0];
  for (const items of [REGISTER, []]) assert.deepEqual([echo('a'.repeat(30), items), echo('a'.repeat(31), items)], [`🔎 "${'a'.repeat(30)}`, `🔎 "${'a'.repeat(29)}…`]);
  assert.equal(rowsOf(pick([{ customer_id: 'c1', name: 'Alhaji Bello Fabrics and Textiles Limited' }]))[0], 'Alhaji Bello Fabrics and Te… <tgs:ay:42:3:c1>');
});

/* ─────────────────────────────── what the bot sends by itself ─────────────────────────────── */
test('the morning line of a person with unsent tags: how many, and when the oldest goes', () => {
  const both = '🗂 My saved tags <tgs:ms> | ✅ Send all <tgs:sa>';
  is(cards.unsentReminder({ n: 2, oldestId: 42, daysLeft: 3 }), ['🗂 2 shop tags are saved and not sent. T-0042 is deleted in 3 days.', both]);
  is(cards.unsentReminder({ n: 1, oldestId: 42, daysLeft: 1 }), ['🗂 1 shop tag is saved and not sent. T-0042 is deleted tomorrow.', both]);
  for (const daysLeft of [0, -2]) assert.equal(cards.unsentReminder({ n: 1, oldestId: 42, daysLeft }).text, '🗂 1 shop tag is saved and not sent. T-0042 is deleted today.');
  is(cards.unsentReminder({ n: 5, oldestId: 42, daysLeft: 1, due: 5 }), ['🗂 5 shop tags are saved and not sent. T-0042 and 4 more are deleted tomorrow.', both]);
  is(cards.unsentReminder({ n: 2, oldestId: 42, daysLeft: null }), ['🗂 2 shop tags are saved and not sent.', both]); // a saved tag is never deleted
  assert.deepEqual(rowsOf(cards.unsentReminder({ n: 2, oldestId: 42, daysLeft: 3, isAdmin: true })), ['🗂 My saved tags <tgs:ms>'], 'an admin has no Send all');
});

test('the morning line of the admins while tags wait', () => {
  is(cards.waitingReminder(2, earlier(3 * DAY), NOW), ['🏪 2 shop tags wait for approval. The oldest has waited 3d.', '⏳ Waiting tags <tgs:wl>']);
  assert.equal(cards.waitingReminder(1, earlier(5 * HOUR), NOW).text, '🏪 1 shop tag waits for approval. The oldest has waited 5h.');
});

test('a saved tag that was deleted unsent: the person is told which', () => {
  for (const [over, whose] of [[{}, 'Bello Fabrics'], [typedLater, '"Blue gate, Kwari"'], [nobody, 'no customer yet']]) {
    assert.equal(cards.sweptNotice(tag(over), 14), `🗂 Your saved shop tag T-0042 (${whose}, 31-Dec-2026) was not sent in 14 days and was deleted.`);
  }
});

/* ─────────────────────────────── what holds for every card, in its largest form ─────────────────────────────── */
const CATS = Array.from({ length: 24 }, (_, i) => `Category ${i + 1} `.padEnd(24, 'x')); // 24 names of 24 characters
const ALL = 2 ** 24 - 1;
const ID40 = (i) => `${i}-${'é'.repeat(19)}`; // 40 BYTES in 21 characters
const NAME60 = (i) => [...`🏬 Shop ${i} 🧵 ${'Fabrics and Textiles '.repeat(4)}`].slice(0, 60).join('');
const LONG = Array.from({ length: 8 }, (_, i) => ({ customer_id: ID40(i), name: NAME60(i), status: 'Active' }));
const big = (over = {}) => tag({ id: 9999999, rev: 999, customerId: ID40(1), customerName: NAME60(1), placeName: NAME60(9), options: CATS, hint: CATS, categories: CATS,
  sentAt: AT, decidedBy: '888', decidedAt: AT, rejectReason: 'Wrong position', removedAt: AT, accuracy: 1499.5, ...over });
const bigShop = { ...nobody, shopName: NAME60(2) + NAME60(3).slice(0, 20), shopKind: 'later' };
const whoever = [big(), big(bigShop)]; // with a customer, and with a typed name
const bigPage = (items) => pageOf(items, { page: 50, pages: 99, total: 792 });
const bigList = (over) => bigPage(LONG.map((c, i) => big({ id: 9999990 + i, customerId: c.customer_id, customerName: c.name, ...over })));
const people = { 4242: NAME60(4), 777: NAME60(5), 888: NAME60(6) };
const around = { near: [near({ m: 999 }), near({ m: 999, status: 'waiting' })], names: people, roughM: 100 };
const eight = { pg: bigPage(LONG), counts: Object.fromEntries(LONG.map((c) => [c.customer_id, 99])), q: NAME60(7) };
const plain = (text) => ({ text, keyboard: { inline_keyboard: [] } }); // a builder that answers with words only
const inEach = (build) => ['waiting', 'approved', 'rejected', 'removed'].map((status) => plain(build(big({ status }))));

/** Every builder in its largest forms. A new builder is added here. */
const EVERY = {
  home: [cards.home({ saved: 999, sendable: 999, sent: 999 }), cards.home({ isAdmin: true, saved: 999, sent: 999, waitingAll: 999, places: 999, savedByOthers: LONG.slice(0, 6).map((c) => `${c.name} 99`).join(' · ') })],
  keyboardLine: [cards.keyboardLine(), cards.keyboardLine(true)], notice: [cards.notice(cards.NOT_AVAILABLE)], failed: [cards.failed(cards.NOT_AVAILABLE), cards.failed(cards.NOT_AVAILABLE, { admin: true })], ackLine: [plain(cards.ackLine(AT)), plain(cards.ackLine(AT, { replaced: true }))],
  who: [cards.who(big(), eight), cards.who(big(), { pg: eight.pg }), cards.who(big(), { failed: true }), cards.who(big(), null)],
  shopPrompt: [cards.shopPrompt(big(), 'new'), cards.shopPrompt(big(), 'later')], placePrompt: [cards.placePrompt(big())],
  check: whoever.flatMap((t) => [cards.check(t, around), cards.check(t, { ...around, isAdmin: true })]), deleteAsk: whoever.map(cards.deleteAsk),
  receipt: whoever.map(cards.receipt), ownReceipt: [cards.ownReceipt(big())], nextLine: [cards.nextLine({ saved: 999, sendable: 999 })], prospectOffer: [cards.prospectOffer(whoever[1]), cards.prospectOffer(Array.from({ length: 9 }, () => whoever[1]))],
  keptLine: whoever.map((t) => plain(cards.keptLine(t))), alreadyListed: [cards.alreadyListed(whoever[1])],
  sentAll: [cards.sentAll(Array.from({ length: 200 }, (_, i) => ({ id: 9999000 + i })), 99), cards.sentAll([], 99)],
  savedList: [cards.savedList(bigList(), { sendable: 999 }), cards.savedList(bigList(bigShop), { isAdmin: true })],
  sentLine: inEach((t) => cards.sentLine(t, people, NOW)),
  sentList: [{ status: 'waiting' }, { status: 'approved' }, { status: 'rejected' }].map((over) => cards.sentList(bigList(over), people, NOW)),
  waitingMine: whoever.map((t) => cards.waitingMine(t, { now: NOW, canRemind: true })),
  adminNotice: whoever.map((t) => cards.adminNotice(t, around)), adminBundle: [cards.adminBundle(200, NAME60(1))],
  adminOpen: [{}, { mask: ALL }, { mapFailed: true }].flatMap((c) => whoever.map((t) => cards.adminOpen(t, { ...around, ...c }))),
  adminOld: [cards.adminOld(big(), { ...around, ageDays: 999, mask: ALL })], adminRejectAsk: whoever.map(cards.adminRejectAsk),
  decidedText: inEach((t) => cards.decidedText(t, people)), taggerNotice: inEach((t) => cards.taggerNotice(t, people)), ownSavedNotice: [plain(cards.ownSavedNotice(big(), people))],
  waitingList: [{}, bigShop].map((over) => cards.waitingList(bigList(over), people, NOW)),
  namePicker: [cards.namePicker(big(), eight, { ...BY_ADMIN, back: 'tgs:av:9999999:0' }), cards.namePicker(whoever[1], { pg: eight.pg }, { ...BY_TAGGER, back: 'tgs:tw:9999999' }), cards.namePicker(big(), { failed: true }, BY_ADMIN)],
  unsentReminder: [cards.unsentReminder({ n: 999, oldestId: 9999999, daysLeft: 99 })], waitingReminder: [cards.waitingReminder(999, AT, NOW)], sweptNotice: whoever.map((t) => plain(cards.sweptNotice(t, 99))),
};
const HELPERS = ['label', 'when', 'day', 'clock', 'ago', 'cut', 'someCategories', 'whoLine', 'whoShort', 'whoAndPlace', 'placeLabel', 'nearLines', 'isRough', 'maskToText', 'textToMask', 'ticksOf'];
const FORMS = Object.entries(EVERY).flatMap(([builder, list]) => list.map((card, i) => ({ where: `${builder} #${i + 1}`, card, text: card.text, buttons: buttonsOf(card) })));
/** The forms that break a rule, by name: a rule holds when there is none. */
const breaking = (rule) => FORMS.filter(rule).map((f) => f.where);

test('every builder is in this part: a new one is added to EVERY in its largest form', () => {
  assert.deepEqual(Object.keys(cards).filter((k) => typeof cards[k] === 'function' && !HELPERS.includes(k)).sort(), Object.keys(EVERY).sort());
});

test('every button carries at most 64 bytes, with the longest number, rev, ticks, page and customer id', () => {
  const carried = FORMS.flatMap((f) => f.buttons).filter((b) => !b.request_location).map((b) => b.callback_data);
  for (const longest of [`tgs:c:9999999:${ID40(1)}`, `tgs:ay:9999999:999:${ID40(1)}`, 'tgs:ok:9999999:999:9zldr', 'tgs:oy:9999999:999:9zldr', 'tgs:cp:9999999:51']) assert.ok(carried.includes(longest), `${longest} is among them`);
  assert.equal(Buffer.byteLength(ID40(1)), 40);
  assert.deepEqual(carried.filter((data) => typeof data !== 'string' || !data || Buffer.byteLength(data) > 64), []);
});

test('no button and no card is empty, and nothing reads undefined, null or NaN', () => {
  assert.deepEqual(breaking((f) => !f.text.trim() || f.buttons.some((b) => typeof b.text !== 'string' || !b.text.trim())), []);
  assert.deepEqual(breaking((f) => /undefined|null|NaN|\[object/.test([f.text, ...f.buttons.map((b) => b.text)].join('\n'))), []);
});

test('no card is over one Telegram message, with 8 customer names of 60 characters or 24 categories of 24', () => {
  assert.ok(LONG.every((c) => [...c.name].length === 60 && /\p{Extended_Pictographic}/u.test(c.name)) && new Set(CATS).size === 24 && CATS.every((c) => c.length === 24));
  assert.deepEqual(breaking((f) => f.text.length > 4096), []);
});

// Half an emoji on one button is no valid text: Telegram would refuse the whole message.
test('a name cut at an emoji never leaves half of it on the button or in the text', () => {
  for (const lead of ['', 'x']) {
    const name = lead + '🧵'.repeat(59);
    const list = { pg: pageOf([{ customer_id: 'c1', name }]), q: name };
    const t = tag({ customerName: name, sentAt: AT, options: [name] });
    const shown = [cards.who(t, list), cards.namePicker(t, list, BY_ADMIN), cards.savedList(pageOf([t])), cards.waitingList(pageOf([t]), NAMES, NOW), cards.check(t), cards.adminOpen(t, { mask: 1 })];
    assert.deepEqual(shown.flatMap(drawn).filter((line) => !line.isWellFormed()), []);
  }
});

test('no card prints a position, although every tag given here wrongly carries one', () => {
  const seen = (f) => JSON.stringify([f.text, f.buttons]);
  assert.deepEqual(breaking((f) => /12[.,]34|345678|8[.,]76|765432/.test(seen(f))), []);
  assert.deepEqual(breaking((f) => /\d[.,]\d{2}/.test(seen(f))), [], 'no number with decimals at all: a distance and a radius are whole metres');
});

test('no card speaks of a sheet or a database', () => {
  const said = [...FORMS.flatMap((f) => [f.text, ...f.buttons.map((b) => b.text)]), cards.NOT_AVAILABLE, ...cards.REJECT_REASONS, ...cards.REMOVE_REASONS];
  assert.deepEqual(said.filter((line) => /sheet|database|postgres/i.test(line)), []);
});

test('every card is plain text: no parse mode asked for, and a name is printed as it was typed', () => {
  assert.deepEqual(breaking((f) => Object.keys(f.card).sort().join() !== 'keyboard,text'), []);
  assert.equal(linesOf(cards.check(tag({ customerName: 'A*B_C [D](e) `F`' })))[1], '👤 A*B_C [D](e) `F`');
});
