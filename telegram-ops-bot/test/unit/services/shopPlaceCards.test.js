'use strict';

/**
 * TAG-1 step 2 — src/services/shopPlaceCards.js: the words and the buttons of APPROVED places
 * (BUSINESS_RULES 30). Pure builders: no store, no bot. Every builder is drawn in its largest form
 * too: a button never carries over 64 bytes, a card never prints a position.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const cards = require(path.join(__dirname, '../../../src/services/shopPlaceCards'));

const NAMES = { 4242: 'Abdul', 777: 'Krishna', 888: 'Musa' };
const STRAY = { lat: 12.345678, lng: 8.765432, position: { lat: 12.345678, lng: 8.765432 } };
/** An approved place as the repository gives it, and with a position it must never carry. */
const place = (over = {}) => ({
  id: 42, status: 'approved', rev: 4, by: '4242', at: '2026-12-31T09:41:00.000Z', accuracy: 18,
  customerId: 'c1', customerName: 'Bello Fabrics', shopName: null, shopKind: null, placeName: 'Kwari shop',
  hint: [], options: [], categories: ['Cashmere', 'TR'], sentAt: '2026-12-31T09:42:00.000Z',
  decidedBy: '888', decidedAt: '2026-12-31T10:05:00.000Z', ownAdmin: false, removedBy: null, removedAt: null, removeReason: null,
  ...STRAY, ...over,
});
const unnamed = { placeName: null };
const gone = { status: 'removed', removedBy: '777', removedAt: '2027-01-02T08:00:00.000Z', removeReason: 'Shop closed' };
const pageOf = (items, { page = 0, pages = 1, total = items.length } = {}) => ({ items, page, pages, total });
const rowsOf = (card) => card.keyboard.inline_keyboard.map((row) => row.map((b) => `${b.text} <${b.callback_data}>`).join(' | '));
const is = (card, lines) => assert.deepEqual([...card.text.split('\n'), ...rowsOf(card)], lines);
const MENU = '🏠 Menu <act:__back__>';

test('one line a place on the customer\'s card: by its name, or by its number', () => {
  assert.equal(cards.placeLine(place(), NAMES), 'Kwari shop · Cashmere, TR · tagged 31-Dec-2026 by Abdul');
  assert.equal(cards.placeLine(place(unnamed), {}), 'T-0042 · Cashmere, TR · tagged 31-Dec-2026 by an employee');
  assert.equal(cards.placeLine(place({ categories: ['Cashmere', 'Chinos', 'Gaberdine', 'Senator', 'TR'] }), NAMES), 'Kwari shop · Cashmere, Chinos, Gaberdine +2 more · tagged 31-Dec-2026 by Abdul', 'one short line');
  assert.deepEqual([cards.placeName(place()), cards.placeName(place(unnamed))], ['Kwari shop', 'T-0042 · 31-Dec-2026']);
});

test('the figures: three ways in; with nothing on the list one sentence', () => {
  const s = { total: 3, byCustomer: [{}, {}], byCategory: [{}], byPerson: [{}] };
  is(cards.summary(s), ['🗂 Tagged shops · 3', '2 customers · 1 category · tagged by 1 person',
    '👤 By customer <tgs:pg:c:0> | 🏷 By category <tgs:pg:k:0>', '🧑 By person <tgs:pg:p:0>', `⬅ Tag a shop <tgs:home> | ${MENU}`]);
  is(cards.summary({ total: 0, byCustomer: [], byCategory: [], byPerson: [] }), ['🗂 Tagged shops · 0', 'No shop is on the list.', `⬅ Tag a shop <tgs:home> | ${MENU}`]);
});

test('by customer, by category, by person: the words, the counts, the pages', () => {
  const two = [{ key: 'c1', name: 'Bello Fabrics', n: 3 }, { key: 'c2', name: 'Danjuma Stores', n: 1 }];
  is(cards.groups('c', pageOf(two)), ['🗂 Tagged shops · by customer', '2 customers, the most places first. Tap one.',
    'Bello Fabrics · 3 <tgs:pf:c:c1:0> | Danjuma Stores · 1 <tgs:pf:c:c2:0>', `⬅ Tagged shops <tgs:pl> | ${MENU}`]);
  const middle = cards.groups('p', pageOf(two, { page: 1, pages: 3, total: 20 }));
  assert.equal(middle.text, '🗂 Tagged shops · by person\n20 people, the most places first. Tap one.\npage 2 of 3');
  assert.equal(rowsOf(middle)[1], '◀ Back <tgs:pg:p:0> | Next ▶ <tgs:pg:p:2>');
  assert.equal(cards.groups('k', pageOf(two.slice(0, 1))).text.split('\n')[1], '1 category, the most places first. Tap one.');
});

test('the places of a customer name the place; of a category or a person the customer first', () => {
  is(cards.places('c', 'c1', 'Bello Fabrics', pageOf([place()])), ['👤 Bello Fabrics · 1 place', 'Tap one to open it.',
    'Kwari shop · Cashmere, TR <tgs:pi:42:c:c1:0>', `⬅ By customer <tgs:pg:c:@c1> | ${MENU}`]);
  const byWho = cards.places('p', '4242', 'Abdul', pageOf([place(unnamed)], { page: 1, pages: 2, total: 9 }));
  is(byWho, ['🧑 Abdul · 9 places', 'Tap one to open it.', 'page 2 of 2', 'Bello Fabrics · T-0042 · 31-Dec-2026 <tgs:pi:42:p:4242:1>',
    '◀ Back <tgs:pf:p:4242:0>', `⬅ By person <tgs:pg:p:@4242> | ${MENU}`]);
  assert.equal(cards.places('k', 'abcd1234', 'TR', pageOf([])).text, '🏷 TR · 0 places\nNo place is left here.');
});

test('one place: who tagged it, who approved or saved it, the map, Remove, and back to its list', () => {
  is(cards.place(place(), NAMES, 'c:c1:2'), ['📍 Bello Fabrics · Kwari shop', 'T-0042', '🏷 Cashmere, TR', 'Tagged by Abdul · 31-Dec-2026 10:41', '✅ Approved by Musa · 31-Dec-2026 11:05',
    '🗺 Show on map <tgs:pm:42>', `⬅ Back <tgs:pf:c:c1:2> | ${MENU}`, '🗑 Remove this place <tgs:pr:42:c:c1:2>']);
  const own = cards.place(place({ ...unnamed, by: '888', ownAdmin: true }), NAMES, '');
  assert.equal(own.text, '📍 Bello Fabrics · T-0042 · 31-Dec-2026\n🏷 Cashmere, TR\nTagged by Musa · 31-Dec-2026 10:41\n✅ Saved by Musa · 31-Dec-2026 11:05');
  assert.equal(rowsOf(own)[1], `⬅ Back <tgs:pl> | ${MENU}`);
});

test('Remove asks the reason once; then the card and the other admins read who removed it and why', () => {
  const ask = cards.removeAsk(place(), 'c:c1:0');
  assert.deepEqual(ask.text.split('\n'), ['🗑 Remove Bello Fabrics · Kwari shop?', 'Pick the reason. It is no longer shown as a place; who tagged and approved it stays on record. The other admins are told.']);
  assert.equal(cards.removeAsk(place(), '', { others: false }).text.split('\n')[1], 'Pick the reason. It is no longer shown as a place; who tagged and approved it stays on record.', 'the only admin is promised nothing');
  assert.deepEqual(rowsOf(ask), ['Shop closed <tgs:pd:42:0:c:c1:0> | Wrong position <tgs:pd:42:1:c:c1:0>', 'Wrong customer <tgs:pd:42:2:c:c1:0> | Tagged twice <tgs:pd:42:3:c:c1:0>', '⬅ Keep it <tgs:pi:42:c:c1:0>']);
  is(cards.removed(place(gone), NAMES, 'c:c1:0'), ['📍 Bello Fabrics · Kwari shop', '🗑 Removed by Krishna · Shop closed · 02-Jan-2027 09:00', `⬅ Back <tgs:pf:c:c1:0> | ${MENU}`]);
  assert.equal(cards.removedNotice(place(gone), NAMES), '🗑 Krishna removed a shop of Bello Fabrics · Kwari shop · T-0042 · Shop closed');
  assert.equal(cards.removedNotice(place({ ...gone, ...unnamed }), {}), '🗑 An admin removed a shop of Bello Fabrics · T-0042 · Shop closed', 'its number once, and no day beside the reason');
});

test('from the customer\'s card: a row a place, and the map with two lines under it', () => {
  is(cards.customerPlaces('c1', 'Bello Fabrics', pageOf([place(), place({ id: 43, ...unnamed })], { page: 0, pages: 2, total: 9 })), ['📍 Bello Fabrics · 9 places', 'Tap one to see it on the map.', 'page 1 of 2',
    'Kwari shop · Cashmere, TR <tgs:pm:42>', 'T-0043 · 31-Dec-2026 · Cashmere, TR <tgs:pm:43>', 'Next ▶ <tgs:pc:c1:1>', '✖ Close <tgs:pz>']);
  const cap = cards.mapCaption(place(), NAMES);
  assert.deepEqual([cap.title, cap.address, rowsOf(cap)], ['Bello Fabrics · Kwari shop', 'Cashmere, TR · tagged 31-Dec-2026 by Abdul', ['✖ Close <tgs:pz>']]);
});

test('a category is named on a button by a short key of the name as it is stored: two spellings are two lists', () => {
  assert.equal(cards.categoryKey('Cashmere'), cards.categoryKey('Cashmere'));
  for (const other of ['cashmere', 'CASHMERE', 'Cashmere ', 'Chinos']) assert.notEqual(cards.categoryKey('Cashmere'), cards.categoryKey(other), other);
  assert.match(cards.categoryKey('Gaberdine: 2 × 3'), /^[0-9a-f]{8}$/);
});

test('a customer is named on a button by the id, or by a short key when the id is too long for one', () => {
  assert.deepEqual([cards.customerKey('CUS-20261231-AB12CD34'), cards.customerKey('x'.repeat(40))], ['CUS-20261231-AB12CD34', 'x'.repeat(40)]);
  for (const id of ['x'.repeat(41), 'ü'.repeat(21), '#12345678']) assert.match(cards.customerKey(id), /^#[0-9a-f]{8}$/, id);
  assert.notEqual(cards.customerKey('x'.repeat(41)), cards.customerKey('x'.repeat(42)));
  assert.deepEqual([cards.fitsButton('x'.repeat(40)), cards.fitsButton('ü'.repeat(21))], [true, false]);
});

/* ── the largest forms ── */

const ID40 = 'CUS-20261231-ABCDEFGH-1111111111-ABCDEFG'; // 40 bytes, the longest a chip is drawn for
const big = (over = {}) => place({ id: 9999999, customerId: ID40, customerName: '🧵'.repeat(60), placeName: 'P'.repeat(60), categories: Array.from({ length: 24 }, (_, i) => `Category number ${i}`), ...over });
const full = { page: 51, pages: 60, total: 480 };
const eight = Array.from({ length: 8 }, () => big());
const key8 = cards.categoryKey('x');
const EVERY = [
  cards.groups('c', pageOf(eight.map(() => ({ key: ID40, name: 'N'.repeat(60), n: 999 })), full)),
  cards.places('c', ID40, 'N'.repeat(60), pageOf(eight, full)), cards.places('k', key8, 'K'.repeat(24), pageOf(eight, full)), cards.places('p', '9999999999999999', 'N'.repeat(60), pageOf(eight, full)),
  cards.place(big(), NAMES, `c:${ID40}:51`), cards.removeAsk(big(), `c:${ID40}:51`), cards.removed(big(gone), NAMES, `c:${ID40}:51`),
  cards.customerPlaces(ID40, 'N'.repeat(60), pageOf(eight, full)),
];

test('in the largest form: every button within 64 bytes, every card within one message, no half emoji', () => {
  assert.equal(Buffer.byteLength(ID40), 40);
  const cap = cards.mapCaption(big(), NAMES);
  for (const card of [...EVERY, { text: `${cap.title}\n${cap.address}`, keyboard: cap.keyboard }]) {
    assert.ok(card.text.length <= 4096 && card.text.isWellFormed());
    for (const b of card.keyboard.inline_keyboard.flat()) {
      assert.ok(Buffer.byteLength(b.callback_data) <= 64, `${Buffer.byteLength(b.callback_data)}: ${b.callback_data}`);
      assert.ok(b.text.isWellFormed() && b.text.trim(), b.text);
    }
  }
});

test('no card prints a position, although every place given here wrongly carries one', () => {
  const all = JSON.stringify([...EVERY, cards.placeLine(place(), NAMES), cards.removedNotice(place(gone), NAMES), cards.mapCaption(place(), NAMES)]);
  assert.ok(!/12[.,]34|8[.,]76|345678|765432/.test(all));
});
