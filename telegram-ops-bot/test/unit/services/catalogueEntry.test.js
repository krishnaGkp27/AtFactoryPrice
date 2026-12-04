'use strict';

/**
 * CAT-E1 — the pure half of 📥 Catalogue Entry: what a person typed or sent
 * becomes counts and customer lines, a line that breaks a rule is not read
 * and says why, and the approval's decision is frozen once and applied
 * without ever writing a number twice.
 *
 * Owner's rules (04-Dec-2026): a line with no customer is a COUNT (it
 * replaces the recorded number); a customer who is not on the customer list
 * is not read. Every name below is made up.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const ce = require('../../../src/services/catalogueEntry');

const stockRow = (rowIndex, design, size, place, inOffice, withCustomers = 0, withMarketers = 0) => ({
  rowIndex, design, catalog_size: size, warehouse: place,
  in_office_qty: inOffice, with_customers_qty: withCustomers, with_marketers_qty: withMarketers,
  total_qty: inOffice + withCustomers + withMarketers,
});

function ctx(over = {}) {
  return {
    designs: ['77019', '90252', '90253-A', '202/201'],
    places: ['IDUMOTA', 'Kano office', 'Kano annex', 'Lagos'],
    customers: [
      { customer_id: 'C1', name: 'Bello Fabrics', aliases: ['Bello'], status: 'Active' },
      { customer_id: 'C2', name: 'Amina Stores', aliases: [], status: 'active' },
      { customer_id: 'C3', name: 'Gone Trader', aliases: [], status: 'Inactive' },
      { customer_id: 'C4', name: 'Twin Name', aliases: [], status: 'Active' },
      { customer_id: 'C5', name: 'twin name', aliases: [], status: 'Active' },
    ],
    stock: [stockRow(2, '77019', 'Big', 'IDUMOTA', 1, 2), stockRow(3, '90252', 'Big', 'Kano office', 9)],
    held: [{ design: '77019', size: 'Small', place: 'IDUMOTA', recipientType: 'customer', recipientName: 'Amina Stores', qty: 1, since: '2026-08-06', source: 'ledger' }],
    today: '2026-12-04',
    ...over,
  };
}
const readText = (message, c = ctx()) => ce.read(ce.rowsFromText(message), c);
const why = (entry) => entry.notRead.map((x) => `${x.line}: ${x.why}`);

/* ── what was sent → rows ─────────────────────────────────────────────── */

test('typed lines: commas or tabs, blank lines passed over, the person\'s own line numbers kept', () => {
  const laid = ce.rowsFromText('77019, Big, IDUMOTA, 3\n\n90252\tBig\tKano office\t9\t\t\n  \n77019 , small ,idumota, 1');
  assert.equal(laid.unit, 'Line');
  assert.deepEqual(laid.rows.map((r) => [r.n, r.design, r.size, r.place, r.quantity, r.customer]), [
    [1, '77019', 'Big', 'IDUMOTA', '3', ''],
    [3, '90252', 'Big', 'Kano office', '9', ''],
    [5, '77019', 'small', 'idumota', '1', ''],
  ]);
});

test('a first line that names the columns is the map, in any order, and is passed over', () => {
  const laid = ce.rowsFromText('Qty, Design, Store, Size, Customer, Given on\n3, 77019, IDUMOTA, Big,,\n2, 77019, IDUMOTA, Big, Bello Fabrics, 15-Jul-2026');
  assert.equal(laid.fatal, '');
  assert.deepEqual(laid.rows.map((r) => [r.n, r.design, r.size, r.place, r.quantity, r.customer, r.since]), [
    [2, '77019', 'Big', 'IDUMOTA', '3', '', ''],
    [3, '77019', 'Big', 'IDUMOTA', '2', 'Bello Fabrics', '15-Jul-2026'],
  ]);
});

test('a header row that lacks a needed column stops the whole entry and names the column', () => {
  const laid = ce.rowsFromSheet([['Design', 'Size', 'Place'], ['77019', 'Big', 'IDUMOTA']]);
  assert.equal(laid.fatal, 'The first row names the columns, but there is no column called Quantity.');
  const entry = ce.read(laid, ctx());
  assert.equal(ce.hasLines(entry), false);
  assert.equal(ce.checkCard(entry), '📥 *Catalogue entry*\n\n⚠️ The first row names the columns, but there is no column called Quantity.\n\nNothing was read.');
});

test('a sheet: a number cell is its code, a date cell is its day, row numbers are the sheet\'s own', () => {
  const laid = ce.rowsFromSheet([
    ['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'],
    [77019, 'Big', 'IDUMOTA', 3, null, null],
    [],
    [77019, 'Big', 'IDUMOTA', 2, 'Bello Fabrics', new Date('2026-07-15T12:00:00Z')],
    [90252, 'Big', 'Kano office', 1, 'Amina Stores', 46218], // the spreadsheet's day number of 15-Jul-2026
  ]);
  assert.equal(laid.unit, 'Row');
  const entry = ce.read(laid, ctx());
  assert.deepEqual(entry.counts, [{ line: 2, design: '77019', size: 'Big', place: 'IDUMOTA', qty: 3, was: 1 }]);
  assert.deepEqual(entry.holdings, [
    { line: 4, design: '77019', size: 'Big', place: 'IDUMOTA', qty: 2, customer: 'Bello Fabrics', since: '2026-07-15' },
    { line: 5, design: '90252', size: 'Big', place: 'Kano office', qty: 1, customer: 'Amina Stores', since: '2026-07-15' },
  ]);
  assert.match(ce.checkCard(entry), /^📥 \*Catalogue entry\* · 3 rows read\n/);
});

test('a sheet whose used cells start lower down keeps the sheet\'s own row numbers', () => {
  const laid = ce.rowsFromSheet([
    ['Design', 'Size', 'Place', 'Quantity'],
    [77019, 'Big', 'IDUMOTA', 3],
    ['', '', '', ''],
    [77019, 'Large', 'IDUMOTA', 3],
  ], { firstRow: 3 });
  const entry = ce.read(laid, ctx());
  assert.deepEqual(entry.counts.map((c) => c.line), [4], 'the first array is sheet row 3: its header; the count is row 4');
  assert.deepEqual(entry.notRead.map((x) => x.line), [6]);
  assert.match(ce.checkCard(entry), /Row 6: the size is Big or Small, not "Large"/);
});

test('a sheet with no header row is read by position', () => {
  const entry = ce.read(ce.rowsFromSheet([[77019, 'Big', 'IDUMOTA', 3], ['90253-A', 'small', 'lagos', 0]]), ctx());
  assert.deepEqual(entry.counts.map((c) => [c.line, c.design, c.size, c.place, c.qty, c.was]), [
    [1, '77019', 'Big', 'IDUMOTA', 3, 1], [2, '90253-A', 'Small', 'Lagos', 0, 0],
  ]);
});

/* ── a day ────────────────────────────────────────────────────────────── */

test('dayFrom reads the ways a day is written here, day first, and refuses what is not a day', () => {
  for (const s of ['15-Jul-2026', '15 Jul 2026', '15 July 2026', '15-jul-26', '15/07/2026', '15-07-2026', '15.07.26', '2026-07-15', '2026/7/15', '2026-07-15T09:00:00.000Z']) {
    assert.equal(ce.dayFrom(s), '2026-07-15', s);
  }
  for (const s of ['31-Feb-2026', '15-Jux-2026', '2026-13-01', 'yesterday', '15/07', '46218', '', null, undefined, NaN, 12]) {
    assert.equal(ce.dayFrom(s), '', String(s));
  }
  assert.equal(ce.dayFrom(46218), '2026-07-15');
  assert.equal(ce.dayFrom(new Date('2026-07-15T23:30:00Z')), '2026-07-16', 'a moment is the Lagos day it falls on');
});

/* ── the rules ────────────────────────────────────────────────────────── */

test('the card the owner approved: counts with the recorded number, a customer line, and what was not read', () => {
  const entry = readText('77019, Big, IDUMOTA, 3\n77019, Small, IDUMOTA, 1\n90252, Big, Kano office, 9\n77019, Big, IDUMOTA, 2, Bello Fabrics, 15-Jul-2026\n77019, Large, IDUMOTA, 2');
  assert.equal(ce.checkCard(entry),
    '📥 *Catalogue entry* · 4 lines read, 1 not read\n\n'
    + '🏬 *With us*\n'
    + '1. 77019 · 📘 Big · IDUMOTA · 3 _(recorded 1)_\n'
    + '2. 77019 · 📗 Small · IDUMOTA · 1 _(recorded 0)_\n'
    + '3. 90252 · 📘 Big · Kano office · 9 _(recorded 9)_\n\n'
    + '👤 *With customers*\n'
    + '4. 77019 · 📘 Big ×2 · Bello Fabrics · since 15-Jul-26 · from IDUMOTA\n\n'
    + '⚠️ *Not read*\n'
    + 'Line 5: the size is Big or Small, not "Large"');
  assert.equal(ce.hasLines(entry), true);
});

test('a design, a place and a customer come back as the sheets spell them', () => {
  const entry = readText('90253-a, BIG, kano office, 2\n202/201, small, LAGOS, 4, bello, 01/12/2026');
  assert.deepEqual(entry.notRead, []);
  assert.deepEqual(entry.counts, [{ line: 1, design: '90253-A', size: 'Big', place: 'Kano office', qty: 2, was: 0 }]);
  assert.deepEqual(entry.holdings, [{ line: 2, design: '202/201', size: 'Small', place: 'Lagos', qty: 4, customer: 'Bello Fabrics', since: '2026-12-01' }]);
});

test('a place: a beginning that fits ONE place is taken; one that fits two, or none, is not', () => {
  assert.equal(readText('77019, Big, idum, 1').counts[0].place, 'IDUMOTA');
  assert.deepEqual(why(readText('77019, Big, kano, 1')), ['1: place "kano" is not known']);
  assert.deepEqual(why(readText('77019, Big, Abuja, 1')), ['1: place "Abuja" is not known']);
  assert.deepEqual(why(readText('77019, Big, id, 1')), ['1: place "id" is not known'], 'two letters are not a place');
  // The places are named ONCE under the lines not read, not on every line.
  assert.match(ce.checkCard(readText('77019, Big, kano, 1\n77019, Big, Abuja, 1')),
    /⚠️ \*Not read\*\nLine 1: place "kano" is not known\nLine 2: place "Abuja" is not known\nPlaces: IDUMOTA · Kano office · Kano annex · Lagos\n\n/);
  assert.doesNotMatch(ce.checkCard(readText('77019, Large, IDUMOTA, 1')), /Places:/, 'only when a place was not known');
});

test('a cell written inside quotes keeps its commas; what was sent is quoted back short', () => {
  const c = ctx({ customers: [{ name: 'Bello, Sons & Co', aliases: [], status: 'Active' }], held: [] });
  const entry = readText('77019, Big, IDUMOTA, 2, "Bello, Sons & Co", 15-Jul-2026', c);
  assert.deepEqual(entry.notRead, []);
  assert.equal(entry.holdings[0].customer, 'Bello, Sons & Co');
  const long = `77019, Big, IDUMOTA, 1, ${'x'.repeat(300)}`;
  const reason = why(readText(long))[0];
  assert.match(reason, /^1: customer "x{39}…" is not on the customer list\./);
  assert.ok(reason.length < 130, 'a long cell is never echoed whole');
});

test('every broken rule is named, and nothing is guessed', () => {
  const entry = readText([
    '77019, Big, IDUMOTA',                               // 1 a cell missing
    '12345, Big, IDUMOTA, 1',                            // 2 unknown design
    'Mixed, Big, IDUMOTA, 1',                            // 3 a screen word is not a design
    '77019, B, IDUMOTA, 1',                              // 4 size
    '77019, Big, IDUMOTA, three',                        // 5 quantity
    '77019, Big, IDUMOTA, 2.5',                          // 6 quantity
    '77019, Big, IDUMOTA, 10000',                        // 7 too large
    '77019, Big, IDUMOTA, 1, Nobody Known',              // 8 not a customer
    '77019, Big, IDUMOTA, 1, Gone Trader',               // 9 removed customer
    '77019, Big, IDUMOTA, 1, Twin Name',                 // 10 two customers
    '77019, Big, IDUMOTA, 0, Bello Fabrics',             // 11 a customer line needs 1
    '77019, Big, IDUMOTA, 1, Bello Fabrics, 31-Feb-2026', // 12 not a day
    '77019, Big, IDUMOTA, 1, Bello Fabrics, 05-Dec-2026', // 13 the future
    '77019, Small, Lagos, 1, Amina Stores',              // 14 already on record
    '-5, Big, IDUMOTA, 1',                               // 15 unknown design
  ].join('\n'));
  assert.deepEqual(entry.counts, []);
  assert.deepEqual(entry.holdings, []);
  assert.deepEqual(why(entry), [
    '1: quantity is missing',
    '2: design "12345" is not in the stock sheet',
    '3: design "Mixed" is not in the stock sheet',
    '4: the size is Big or Small, not "B"',
    '5: the quantity is a whole number, not "three"',
    '6: the quantity is a whole number, not "2.5"',
    '7: the quantity 10000 is too large',
    '8: customer "Nobody Known" is not on the customer list. Add them through ➕ Add Contact first',
    '9: customer "Gone Trader" is not on the customer list. Add them through ➕ Add Contact first',
    '10: 2 customers are called "Twin Name"',
    '11: a customer line needs a quantity of 1 or more',
    '12: the day "31-Feb-2026" is not a date. Write it like 15-Jul-2026',
    '13: the day 05-Dec-2026 is in the future',
    '14: Amina Stores already holds 77019 Small on record (1, since 06-Aug-26)',
    '15: design "-5" is not in the stock sheet',
  ]);
  assert.equal(ce.hasLines(entry), false);
  assert.match(ce.checkCard(entry), /\n\n_Nothing could be read\. Correct the lines and send them again\._$/);
});

test('a count of 0 is a count; a customer line may leave the day out; today is not the future', () => {
  const entry = readText('77019, Big, IDUMOTA, 0\n90252, Big, Lagos, 1, Bello, \n90252, Small, Lagos, 1, Amina Stores, 04-Dec-2026');
  assert.deepEqual(entry.notRead, []);
  assert.deepEqual(entry.counts, [{ line: 1, design: '77019', size: 'Big', place: 'IDUMOTA', qty: 0, was: 1 }]);
  assert.deepEqual(entry.holdings.map((h) => [h.line, h.customer, h.since]), [[2, 'Bello Fabrics', ''], [3, 'Amina Stores', '2026-12-04']]);
  assert.match(ce.checkCard(entry), /\n2\. 90252 · 📘 Big ×1 · Bello Fabrics · day not given · from Lagos\n/);
});

test('the same count twice, or the same customer holding twice, in one entry: the second is not read', () => {
  const entry = readText('77019, Big, IDUMOTA, 3\n77019, big, idumota, 4\n90252, Big, Lagos, 1, Bello Fabrics\n90252, Big, IDUMOTA, 2, bello');
  assert.deepEqual(entry.counts.map((c) => c.line), [1]);
  assert.deepEqual(entry.holdings.map((h) => h.line), [3]);
  assert.deepEqual(why(entry), ['2: the same design, size and place as line 1', '4: the same customer, design and size as line 3']);
});

test('a holding on record under another spelling of the customer still counts as on record', () => {
  const c = ctx({ held: [{ design: '77019', size: 'Big', recipientType: 'customer', recipientName: 'BELLO', qty: 2, since: '' }] });
  assert.deepEqual(why(readText('77019, Big, IDUMOTA, 2, Bello Fabrics', c)), ['1: Bello Fabrics already holds 77019 Big on record (2)']);
  // A marketer's loan of the same design is not a customer's holding.
  const m = ctx({ held: [{ design: '77019', size: 'Big', recipientType: 'marketer', recipientName: 'Bello Fabrics', qty: 2, since: '' }] });
  assert.deepEqual(readText('77019, Big, IDUMOTA, 2, Bello Fabrics', m).notRead, []);
});

test('more than 150 lines is one refusal for the whole entry, never a silent cut', () => {
  const lines = Array.from({ length: 151 }, () => '77019, Big, IDUMOTA, 1').join('\n');
  const entry = readText(lines);
  assert.equal(entry.fatal, 'This entry has 151 lines. One entry takes up to 150: send it in parts.');
  assert.equal(ce.hasLines(entry), false);
});

test('an entry must fit ONE approval card: every line whole for the admin, or it is not sent', () => {
  const designs = Array.from({ length: 150 }, (_, i) => `D${1000 + i}`);
  const make = (n) => readText(designs.slice(0, n).map((d) => `${d}, Big, Kano office, 12`).join('\n'), ctx({ designs }));

  const fitsOne = make(60);
  assert.equal(ce.fits(fitsOne), true);
  assert.equal(ce.sendable(fitsOne), true);
  const summary = ce.approvalSummary(ce.toActionJSON(fitsOne, { userId: '1', source: 'typed', date: '2026-12-04' }));
  assert.equal(summary.split('\n').length, 62, 'the header, the block title, and all 60 lines');
  assert.doesNotMatch(summary, /…and/, 'nothing is left out of a card that is sent');
  assert.ok(summary.length <= ce.CARD_ROOM, `summary is ${summary.length} characters`);

  const tooLong = make(150);
  assert.equal(tooLong.counts.length, 150);
  assert.equal(ce.fits(tooLong), false);
  assert.equal(ce.hasLines(tooLong), true);
  assert.equal(ce.sendable(tooLong), false, 'read, but not sendable');
  const card = ce.checkCard(tooLong);
  assert.equal(card,
    '📥 *Catalogue entry* · 150 lines read\n\n'
    + `⚠️ This is too long for one approval card: an admin must be able to read every line.\nSend it in parts of about ${ce.partSize(tooLong)} lines.`);
  assert.ok(ce.partSize(tooLong) >= 60 && ce.partSize(tooLong) % 5 === 0, `a round number: ${ce.partSize(tooLong)}`);
  // A part of that size does fit.
  assert.equal(ce.fits(make(ce.partSize(tooLong))), true);
});

test('the person\'s own card never passes what one message holds, however many lines were not read', () => {
  const designs = Array.from({ length: 80 }, (_, i) => `D${1000 + i}`);
  const good = designs.slice(0, 70).map((d) => `${d}, Big, Kano office, 12`);
  const bad = Array.from({ length: 70 }, (_, i) => `${designs[i]}, Huge, Kano office, 12`);
  const entry = readText([...good, ...bad].join('\n'), ctx({ designs }));
  assert.equal(entry.counts.length, 70);
  assert.equal(entry.notRead.length, 70);
  const card = ce.checkCard(entry);
  assert.ok(card.length <= 3900, `card is ${card.length} characters`);
  assert.match(card, /\n {2}…and \d+ more: \d+, \d+/, 'the lines that did not fit are named by number');
});

test('a request that did not come through the door (too many lines) still draws a card Telegram takes', () => {
  const designs = Array.from({ length: 150 }, (_, i) => `D${1000 + i}`);
  const entry = readText(designs.map((d) => `${d}, Big, Kano office, 12`).join('\n'), ctx({ designs }));
  const summary = ce.approvalSummary(ce.toActionJSON(entry, { userId: '1', source: 'typed', date: '2026-12-04' }));
  assert.ok(summary.length < 3400, `summary is ${summary.length} characters`);
  assert.match(summary, /\n {2}…and \d+ more: \d+, \d+/);
});

test('names with Markdown characters are escaped on the cards', () => {
  const c = ctx({ customers: [{ name: 'A_B *Stores*', aliases: [], status: 'Active' }], places: ['Shop_1'], designs: ['77_019'], stock: [], held: [] });
  const entry = readText('77_019, Big, shop_1, 1, a_b *stores*', c);
  assert.equal(entry.notRead.length, 0);
  assert.match(ce.checkCard(entry), /77\\_019 · 📘 Big ×1 · A\\_B \\\*Stores\\\* · day not given · from Shop\\_1$/);
});

/* ── the request ──────────────────────────────────────────────────────── */

test('the request carries every line, and the same lines in any order have one fingerprint', () => {
  const a = readText('77019, Big, IDUMOTA, 3\n90252, Big, Lagos, 1, Bello Fabrics, 15-Jul-2026');
  const b = readText('90252, Big, Lagos, 1, bello, 15/07/2026\n77019, big, idumota, 3');
  const aj = ce.toActionJSON(a, { userId: 4242, source: 'sheet', fileName: 'count.xlsx', date: '2026-12-04' });
  assert.deepEqual(aj, {
    action: 'catalog_entry', source: 'sheet', fileName: 'count.xlsx', entryHash: ce.entryHash(b),
    counts: [{ line: 1, design: '77019', size: 'Big', place: 'IDUMOTA', qty: 3, was: 1 }],
    holdings: [{ line: 2, design: '90252', size: 'Big', place: 'Lagos', qty: 1, customer: 'Bello Fabrics', since: '2026-07-15' }],
    requestedBy: '4242', date: '2026-12-04',
  });
  assert.notEqual(ce.entryHash(a), ce.entryHash(readText('77019, Big, IDUMOTA, 4')));
  assert.equal(ce.oneLine(aj), 'Catalogue entry · 2 lines (1 with us · 1 with customers)');
  assert.equal(ce.detail(aj), '2 lines (1 with us · 1 with customers)');
  // Plain text: each screen escapes it for its own markup.
  assert.equal(ce.approvalSummary(aj),
    '📥 Catalogue entry · 2 lines\n🏬 With us\n1. 77019 · 📘 Big · IDUMOTA · 1 → 3\n'
    + '👤 With customers\n2. 90252 · 📘 Big ×1 · Bello Fabrics · since 15-Jul-26 · from Lagos\n'
    + 'Sent as a sheet: count.xlsx');
  const typed = ce.toActionJSON(a, { userId: 4242, source: 'typed', date: '2026-12-04' });
  assert.doesNotMatch(ce.approvalSummary(typed), /Sent as a sheet/);
  assert.equal('fileName' in typed, false);
});

/* ── the approval ─────────────────────────────────────────────────────── */

const requestOf = (message, c = ctx()) => ce.toActionJSON(readText(message, c), { userId: '4242', source: 'typed', date: '2026-12-04' });

test('decide: a count is set while the record is what the card showed, left when it changed, nothing when already so', () => {
  const aj = requestOf('77019, Big, IDUMOTA, 3\n90252, Big, Kano office, 9\n90252, Small, Lagos, 2');
  // Since the entry: a supply took one 77019 Big out of IDUMOTA (1 → 0).
  const stock = [stockRow(2, '77019', 'Big', 'IDUMOTA', 0, 3), stockRow(3, '90252', 'Big', 'Kano office', 9)];
  const apply = ce.decide(aj, { stock, held: [], customers: ctx().customers });
  assert.deepEqual(apply.counts, [
    { line: 1, verdict: 'changed', now: 0 },
    { line: 2, verdict: 'same', now: 9 },
    { line: 3, verdict: 'set', now: 0 },
  ]);
  assert.deepEqual(apply.rows, [{ design: '90252', size: 'Small', place: 'Lagos', inOffice: { from: 0, to: 2 }, withCustomers: null }]);
});

test('decide: customer lines add up on their row, on top of a count on the same row; a holding on record by now is left', () => {
  const c = ctx();
  const aj = requestOf('77019, Big, IDUMOTA, 3\n77019, Big, IDUMOTA, 2, Bello Fabrics, 15-Jul-2026\n77019, Big, IDUMOTA, 1, Amina Stores', c);
  const held = [...c.held, { design: '77019', size: 'Big', recipientType: 'customer', recipientName: 'Amina Stores', qty: 1, since: '2026-12-02' }];
  const apply = ce.decide(aj, { stock: c.stock, held, customers: c.customers });
  assert.deepEqual(apply.holdings, [{ line: 2, verdict: 'add' }, { line: 3, verdict: 'on_record' }]);
  assert.deepEqual(apply.rows, [{ design: '77019', size: 'Big', place: 'IDUMOTA', inOffice: { from: 1, to: 3 }, withCustomers: { from: 2, to: 4 } }]);

  const both = ce.decide(aj, { stock: c.stock, held: c.held, customers: c.customers });
  assert.deepEqual(both.rows[0].withCustomers, { from: 2, to: 5 }, 'two customer lines on one row add up');
  const gone = ce.decide(aj, { stock: c.stock, held: c.held, customers: c.customers.filter((x) => x.name !== 'Amina Stores') });
  assert.deepEqual(gone.holdings[1], { line: 3, verdict: 'no_customer' });
});

test('settle: a number is written only while the sheet still holds the number it was; a second run writes nothing', () => {
  const apply = { rows: [
    { design: '77019', size: 'Big', place: 'IDUMOTA', inOffice: { from: 1, to: 3 }, withCustomers: { from: 2, to: 4 } },
    { design: '90252', size: 'Small', place: 'Lagos', inOffice: { from: 0, to: 2 }, withCustomers: { from: 0, to: 1 } },
  ] };
  const before = [stockRow(2, '77019', 'Big', 'IDUMOTA', 1, 2, 1), stockRow(3, '90252', 'Big', 'Kano office', 9)];
  const first = ce.settle(apply, before);
  assert.deepEqual(first.missing, [{ design: '90252', size: 'Small', place: 'Lagos', inOffice: 2, withCustomers: 1 }], 'a row that was never there is added WITH its numbers');
  assert.deepEqual(first.updates, [{ rowIndex: 2, inOffice: 3, withCustomers: 4, withMarketers: 1 }]);
  assert.deepEqual(first.moved, []);

  // Both writes landed: a second run finds every number where it should be.
  const done = [stockRow(2, '77019', 'Big', 'IDUMOTA', 3, 4, 1), stockRow(3, '90252', 'Big', 'Kano office', 9), stockRow(4, '90252', 'Small', 'Lagos', 2, 1)];
  assert.deepEqual(ce.settle(apply, done), { missing: [], updates: [], moved: [] }, 'everything is there: nothing is written twice');

  // Only the new row landed: the second run writes the other row and adds nothing.
  const half = [before[0], before[1], stockRow(4, '90252', 'Small', 'Lagos', 2, 1)];
  assert.deepEqual(ce.settle(apply, half), { missing: [], updates: [{ rowIndex: 2, inOffice: 3, withCustomers: 4, withMarketers: 1 }], moved: [] });
});

test('settle: a row that was there when the decision was made and is gone now is not put back on a guess', () => {
  const apply = { rows: [{ design: '77019', size: 'Big', place: 'IDUMOTA', inOffice: { from: 1, to: 3 }, withCustomers: null }] };
  const out = ce.settle(apply, []);
  assert.deepEqual(out, { missing: [], updates: [], moved: [{ design: '77019', size: 'Big', place: 'IDUMOTA', gone: true }] });
});

test('settle: a row somebody else created in between (another number on it) is left and named', () => {
  const apply = { rows: [{ design: '90252', size: 'Small', place: 'Lagos', inOffice: { from: 0, to: 2 }, withCustomers: null }] };
  const out = ce.settle(apply, [stockRow(7, '90252', 'Small', 'Lagos', 5)]);
  assert.deepEqual(out.updates, []);
  assert.deepEqual(out.missing, []);
  assert.deepEqual([out.moved[0].field, out.moved[0].expected, out.moved[0].found], ['with us', { from: 0, to: 2 }, 5]);
});

test('settle: a number something else moved is left alone and named; the other number of that row is still written', () => {
  const apply = { rows: [{ design: '77019', size: 'Big', place: 'IDUMOTA', inOffice: { from: 1, to: 3 }, withCustomers: { from: 2, to: 4 } }] };
  const out = ce.settle(apply, [stockRow(2, '77019', 'Big', 'IDUMOTA', 1, 3)]);
  assert.deepEqual(out.updates, [{ rowIndex: 2, inOffice: 3, withCustomers: 3, withMarketers: 0 }]);
  assert.equal(out.moved.length, 1);
  assert.deepEqual([out.moved[0].field, out.moved[0].expected, out.moved[0].found], ['with customers', { from: 2, to: 4 }, 3]);
});

test('ledgerRowsOwed: one row per customer line to add, and never one this request already wrote', () => {
  const c = ctx();
  const aj = requestOf('77019, Big, IDUMOTA, 2, Bello Fabrics, 15-Jul-2026\n90252, Big, Lagos, 1, Amina Stores', c);
  aj.apply = ce.decide(aj, { stock: c.stock, held: c.held, customers: c.customers });
  const who = { requestId: 'R-1', approvedBy: '777', requestedBy: '4242' };
  const owed = ce.ledgerRowsOwed(aj, [], who);
  assert.deepEqual(owed, [
    { design: '77019', catalog_size: 'Big', warehouse: 'IDUMOTA', quantity: 2, action: 'supply', recipient_type: 'customer', recipient_name: 'Bello Fabrics', status: 'active', date_out: '2026-07-15T12:00:00.000Z', requested_by: '4242', approved_by: '777', approval_request_id: 'R-1', notes: 'catalogue entry' },
    { design: '90252', catalog_size: 'Big', warehouse: 'Lagos', quantity: 1, action: 'supply', recipient_type: 'customer', recipient_name: 'Amina Stores', status: 'active', date_out: '', requested_by: '4242', approved_by: '777', approval_request_id: 'R-1', notes: 'catalogue entry' },
  ]);
  // A second tap: the first row is in the ledger already, under this request.
  const again = ce.ledgerRowsOwed(aj, [{ approval_request_id: 'R-1', recipient_name: 'bello fabrics', design: '77019', catalog_size: 'big', warehouse: 'Idumota' }], who);
  assert.deepEqual(again.map((r) => r.recipient_name), ['Amina Stores']);
  // Another request's row for the same customer does not answer for this one.
  assert.equal(ce.ledgerRowsOwed(aj, [{ approval_request_id: 'R-9', recipient_name: 'Bello Fabrics', design: '77019', catalog_size: 'Big', warehouse: 'IDUMOTA' }], who).length, 2);
});

test('report: what was saved, and each line that was left with its reason', () => {
  const c = ctx();
  const aj = requestOf('77019, Big, IDUMOTA, 3\n90252, Big, Kano office, 9\n90252, Small, Lagos, 2\n77019, Big, IDUMOTA, 2, Bello Fabrics\n90252, Big, Lagos, 1, Amina Stores', c);
  const stock = [stockRow(2, '77019', 'Big', 'IDUMOTA', 0, 3), stockRow(3, '90252', 'Big', 'Kano office', 9)];
  const held = [...c.held, { design: '90252', size: 'Big', recipientType: 'customer', recipientName: 'Amina Stores', qty: 1, since: '' }];
  aj.apply = ce.decide(aj, { stock, held, customers: c.customers });
  assert.equal(ce.report(aj),
    '📥 Catalogue entry saved.\n1 count set · 1 already as counted · 1 customer line added\n\n'
    + '⚠️ Left as they were (2):\n'
    + '1. 77019 Big at IDUMOTA: the recorded number changed from 1 to 0 since this was entered. Count again.\n'
    + '5. Amina Stores already holds 90252 Big on record.');
  const clean = requestOf('90252, Big, Kano office, 9', c);
  clean.apply = ce.decide(clean, { stock: c.stock, held: c.held, customers: c.customers });
  assert.equal(ce.report(clean), '📥 Catalogue entry closed.\n1 already as counted', 'nothing was written: it is closed, not saved');
});

test('the record of a decided request lists what the approval left; a waiting request shows no outcome', () => {
  const c = ctx();
  const aj = requestOf('77019, Big, IDUMOTA, 3\n90252, Big, Kano office, 5', c);
  // By the approval the first recorded number had moved from 1 to 0.
  aj.apply = ce.decide(aj, { stock: [stockRow(2, '77019', 'Big', 'IDUMOTA', 0, 3), stockRow(3, '90252', 'Big', 'Kano office', 9)], held: c.held, customers: c.customers });
  assert.match(ce.approvalSummary(aj, { decided: true }),
    /\n⚠️ Left as they were:\n1\. 77019 Big at IDUMOTA: the recorded number changed from 1 to 0 since this was entered\. Count again\.$/);
  assert.doesNotMatch(ce.approvalSummary(aj), /Left as they were/);
});

test('a design + size + place the stock sheet holds in TWO rows: not counted at the door, left alone at the approval', () => {
  const twice = [stockRow(2, '77019', 'Big', 'IDUMOTA', 1, 2), stockRow(9, '77019', 'big', 'idumota', 4)];
  const c = ctx({ stock: twice });
  const entry = readText('77019, Big, IDUMOTA, 3\n77019, Big, IDUMOTA, 2, Bello Fabrics', c);
  // REVIEW 3 — a customer line is not read either: its "with customers" number would go to one of the two rows, and no row is chosen.
  assert.deepEqual(why(entry), [
    '1: the catalogue stock sheet holds 2 rows for 77019 Big at IDUMOTA. An admin must make them one row before it can be counted',
    '2: the catalogue stock sheet holds 2 rows for 77019 Big at IDUMOTA. An admin must make them one row before a catalogue given from there can be recorded',
  ]);
  assert.equal(entry.holdings.length, 0);
  // The other size at that place, and the same design elsewhere, are read as ever.
  const beside = readText('77019, Small, IDUMOTA, 3\n77019, Big, Lagos, 2, Bello Fabrics', c);
  assert.deepEqual([beside.counts.length, beside.holdings.length, why(beside)], [1, 1, []]);

  // The second row appeared between the entry and the approval.
  const aj = requestOf('77019, Big, IDUMOTA, 3\n77019, Big, IDUMOTA, 2, Bello Fabrics\n90252, Big, Kano office, 4');
  aj.apply = ce.decide(aj, { stock: [...twice, stockRow(3, '90252', 'Big', 'Kano office', 9)], held: [], customers: c.customers });
  assert.deepEqual(aj.apply.counts, [{ line: 1, verdict: 'doubled', now: 1 }, { line: 3, verdict: 'set', now: 9 }]);
  assert.deepEqual(aj.apply.holdings, [{ line: 2, verdict: 'doubled' }]);
  assert.deepEqual(aj.apply.rows.map((r) => [r.design, r.place]), [['90252', 'Kano office']], 'no number of the doubled place is written; the rest of the entry is');
  assert.deepEqual(ce.ledgerRowsOwed(aj, [], { requestId: 'R-1', approvedBy: '777', requestedBy: '4242' }), [], 'and no ledger row for the customer line');
  assert.equal(ce.report(aj),
    '📥 Catalogue entry saved.\n1 count set\n\n⚠️ Left as they were (2):\n'
    + '1. 77019 Big at IDUMOTA: the catalogue stock sheet holds more than one row for it. An admin must make them one row; then count again.\n'
    + '2. Bello Fabrics, 77019 Big from IDUMOTA: the catalogue stock sheet holds more than one row for that design, size and place. An admin must make them one row; then enter it again.');
});

test('report: however many lines were left, it stays well inside one message', () => {
  const designs = Array.from({ length: 60 }, (_, i) => `D${1000 + i}`);
  const c = ctx({ designs, stock: designs.map((d, i) => stockRow(i + 2, d, 'Big', 'Kano office', 1)) });
  const aj = requestOf(designs.map((d) => `${d}, Big, Kano office, 4`).join('\n'), c);
  // Every recorded number moved to 2 before the approval.
  aj.apply = ce.decide(aj, { stock: designs.map((d, i) => stockRow(i + 2, d, 'Big', 'Kano office', 2)), held: [], customers: [] });
  const text = ce.report(aj);
  assert.ok(text.length < 2000, `report is ${text.length} characters`);
  assert.match(text, /^📥 Catalogue entry closed\.\nNothing needed changing\.\n\n⚠️ Left as they were \(60\):\n/);
  assert.match(text, /\n {2}…and \d+ more: \d+, \d+/);
});

test('a customer renamed since the entry was made is written under the name the list gives them now, once', () => {
  const c = ctx();
  const aj = requestOf('77019, Big, IDUMOTA, 2, Bello Fabrics, 15-Jul-2026', c);
  // By the approval, "Bello Fabrics" is another spelling of the customer now called "Bello & Sons".
  const customers = [{ customer_id: 'C1', name: 'Bello & Sons', aliases: ['Bello Fabrics', 'Bello'], status: 'Active' }];
  aj.apply = ce.decide(aj, { stock: c.stock, held: [], customers });
  assert.deepEqual(aj.apply.holdings, [{ line: 1, verdict: 'add', as: 'Bello & Sons' }]);
  const who = { requestId: 'R-1', approvedBy: '777', requestedBy: '4242' };
  const owed = ce.ledgerRowsOwed(aj, [], who);
  assert.deepEqual(owed.map((r) => r.recipient_name), ['Bello & Sons']);
  // A second tap finds the row it wrote under that name.
  assert.deepEqual(ce.ledgerRowsOwed(aj, [{ approval_request_id: 'R-1', recipient_name: 'Bello & Sons', design: '77019', catalog_size: 'Big', warehouse: 'IDUMOTA' }], who), []);
  // An unchanged name carries no extra field.
  const same = requestOf('77019, Big, IDUMOTA, 2, Bello Fabrics', c);
  assert.deepEqual(ce.decide(same, { stock: c.stock, held: [], customers: c.customers }).holdings, [{ line: 1, verdict: 'add' }]);
});

/* ── the review of 04-Dec-2026: inputs that were read wrongly ─────────── */

test('REVIEW: a day with nobody named is a customer line that lost its customer: NEVER a count', () => {
  // One comma too many puts the name in the day's place.
  assert.deepEqual(why(readText('77019, Big, IDUMOTA, 2,, Bello Fabrics')),
    ['1: a day is given ("Bello Fabrics") but no customer. A count has neither; a customer line has the name before the day']);
  // A sheet row whose Customer cell is empty and whose day is filled.
  const sheet = ce.read(ce.rowsFromSheet([['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'], [77019, 'Big', 'IDUMOTA', 2, '', 46218]]), ctx());
  assert.equal(sheet.counts.length, 0);
  // The day is quoted as the day it is, never as the sheet's day number.
  assert.match(why(sheet)[0], /^2: a day is given \(15-Jul-2026\) but no customer\./);
});

test('REVIEW: a first row that names a column the bot does not read stops the whole entry (its cells would be dropped unseen)', () => {
  for (const name of ['Given to', 'Client', 'Buyer', 'Name', 'Number', 'S/N']) {
    const laid = ce.rowsFromSheet([['Design', 'Size', 'Place', 'Qty', name, 'Given on'], [77019, 'Big', 'IDUMOTA', 2, 'Bello Fabrics', '15-Jul-2026']]);
    assert.equal(laid.fatal, `The first row names a column the bot does not read: "${name}". The columns are Design, Size, Place, Quantity, Customer, Given on.`, name);
    assert.equal(ce.read(laid, ctx()).counts.length, 0, name);
  }
});

test('REVIEW: a first row that names one field twice stops the whole entry (which column would it be?)', () => {
  const laid = ce.rowsFromSheet([['Qty', 'Design', 'Size', 'Place', 'Quantity'], [1, 77019, 'Big', 'IDUMOTA', 5]]);
  assert.equal(laid.fatal, 'The first row names the quantity column twice ("Qty" and "Quantity"). Keep one.');
  assert.equal(ce.rowsFromText('Design, Size, Store, Place, Qty\n77019, Big, x, IDUMOTA, 5').fatal,
    'The first line names the place column twice ("Store" and "Place"). Keep one.');
});

test('REVIEW: a serial-number column with no name the bot knows is never read as the quantity', () => {
  // "Number" is no longer a word for the quantity.
  const laid = ce.rowsFromSheet([['Number', 'Design', 'Size', 'Place', 'Quantity'], [1, 77019, 'Big', 'IDUMOTA', 5]]);
  assert.match(laid.fatal, /^The first row names a column the bot does not read: "Number"\./);
});

test('REVIEW: cells beyond the columns are never dropped unseen: the line is not read', () => {
  assert.deepEqual(why(readText('77019, Big, IDUMOTA, 2, Bello Fabrics, 15-Jul-2026, 3')),
    ['1: there are more cells than columns ("3"). A name with a comma in it goes inside "quotes"']);
  assert.match(why(readText('77019, Big, IDUMOTA, 2, , , 5'))[0], /^1: there are more cells than columns \("5"\)/);
  // A name with a comma, unquoted, is exactly this case.
  const c = ctx({ customers: [{ name: 'Bello, Sons', aliases: [], status: 'Active' }], held: [] });
  assert.match(why(readText('77019, Big, IDUMOTA, 2, Bello, Sons, 15-Jul-2026', c))[0], /^1: there are more cells than columns \("15-Jul-2026"\)/);
  assert.equal(readText('77019, Big, IDUMOTA, 2, "Bello, Sons", 15-Jul-2026', c).holdings.length, 1);
  // With named columns, a cell under no name.
  const sheet = ce.read(ce.rowsFromSheet([['Design', 'Size', 'Place', 'Quantity'], [77019, 'Big', 'IDUMOTA', 3, 'Bello Fabrics']]), ctx());
  // A sheet row is not told to use quotes: that advice is for a typed line.
  assert.equal(why(sheet)[0], '2: there is something outside the six columns ("Bello Fabrics"). Remove it, or give it one of the column names');
});

test('REVIEW: a customer who was never approved (Pending) is not on the customer list', () => {
  const c = ctx({ customers: [{ name: 'Old Reg', aliases: [], status: 'Pending' }] });
  assert.match(why(readText('77019, Big, IDUMOTA, 2, Old Reg', c))[0], /^1: customer "Old Reg" is not on the customer list\./);
});

test('REVIEW: a customer\'s own name wins over another customer\'s other spelling (the house rule of the customer list)', () => {
  const c = ctx({ customers: [{ name: 'Bello Fabrics', aliases: ['Bello'], status: 'Active' }, { name: 'Bello', aliases: [], status: 'Active' }], held: [] });
  // The same reading as customersRepository.findByName: the exact name is the customer.
  assert.equal(readText('77019, Big, IDUMOTA, 2, Bello', c).holdings[0].customer, 'Bello');
  assert.equal(readText('77019, Big, IDUMOTA, 2, Bello Fabrics', c).holdings[0].customer, 'Bello Fabrics');
  // A customer whose own other spelling repeats their name is still themselves.
  const own = ctx({ customers: [{ name: 'Bello', aliases: ['bello'], status: 'Active' }], held: [] });
  assert.equal(readText('77019, Big, IDUMOTA, 2, Bello', own).holdings.length, 1);
});

test('REVIEW: characters that cannot be seen (pasted from a chat) do not make a right line wrong', () => {
  const zw = String.fromCharCode(0x200b);
  const rlm = String.fromCharCode(0x200f);
  const bom = String.fromCharCode(0xfeff);
  const entry = readText(`${bom}77019${zw}, Big, IDUMOTA${rlm}, 2\n77019, Sm${zw}all, IDUMOTA, 1`);
  assert.deepEqual(entry.notRead, []);
  assert.deepEqual(entry.counts.map((c) => [c.design, c.size, c.place, c.qty]), [['77019', 'Big', 'IDUMOTA', 2], ['77019', 'Small', 'IDUMOTA', 1]]);
});

test('REVIEW: a day is a day: a real month, a year from 2000 on, nothing after it but a time', () => {
  for (const [input, want] of [
    ['15-Jul-2026', '2026-07-15'], ['15 July 2026', '2026-07-15'], ['15-Sept-2026', '2026-09-15'], ['1 May 26', '2026-05-01'],
    ['2026-07-15 09:30', '2026-07-15'], ['2026-07-15T12:00:00.000Z', '2026-07-15'],
    ['15-Junk-2026', ''], ['1-Decade-2025', ''], ['15-Ju-2026', ''], ['2026-07-15 garbage', ''], ['2026-07-15T', ''],
    ['15-07-1899', ''], ['15-Jul-1995', ''], ['1999-12-31', ''],
  ]) assert.equal(ce.dayFrom(input), want, input);
  assert.equal(ce.dayFrom(36525), '', 'a day number before 2000');
  assert.equal(ce.dayFrom(36526), '2000-01-01');
});

test('REVIEW: a quantity is digits only: "1.000" is not one, and not one thousand', () => {
  for (const q of ['1.000', '2.0', '3.', '1,000', '1e3', '+3', '-1', '0x10', '٣']) {
    const line = q.includes(',') ? `77019, Big, IDUMOTA, "${q}"` : `77019, Big, IDUMOTA, ${q}`;
    assert.match(why(readText(line))[0] || '', /^1: the quantity is a whole number, not /, q);
  }
  // A sheet's number cell arrives as a number.
  assert.equal(ce.read(ce.rowsFromSheet([[77019, 'Big', 'IDUMOTA', 3]]), ctx()).counts[0].qty, 3);
  assert.match(why(ce.read(ce.rowsFromSheet([[77019, 'Big', 'IDUMOTA', 2.5]]), ctx()))[0], /^1: the quantity is a whole number, not "2\.5"/);
});

test('REVIEW: the check card keeps inside the room it is given (a notice above it, a line below it)', () => {
  const designs = Array.from({ length: 80 }, (_, i) => `D${1000 + i}`);
  const customers = Array.from({ length: 30 }, (_, i) => ({ name: `Customer With A Long Name Number ${i + 1}`, aliases: [], status: 'Active' }));
  const lines = [
    ...designs.slice(0, 20).map((d) => `${d}, Big, Kano office, 12`),
    ...customers.slice(0, 18).map((c, i) => `${designs[20 + i]}, Small, Kano office, 2, ${c.name}, 15-Jul-2026`),
    ...Array.from({ length: 110 }, (_, i) => `${designs[i % 80]}, Huge, Kano office, 12`),
  ];
  const entry = readText(lines.join('\n'), ctx({ designs, customers, held: [] }));
  assert.equal(entry.notRead.length, 110);
  for (const room of [3900, 3400, 3000, 2000]) {
    const card = ce.checkCard(entry, room);
    assert.ok(card.length <= room, `asked for ${room}, got ${card.length}`);
    assert.match(card, /^📥 \*Catalogue entry\* · 38 lines read, 110 not read/);
  }
  assert.ok(ce.checkCard(entry).length <= ce.CHECK_CARD_MAX);
});

test('more lines than one entry takes is flagged, so the door can refuse the last message instead of the whole entry', () => {
  const designs = Array.from({ length: 160 }, (_, i) => `D${1000 + i}`);
  const entry = readText(designs.map((d) => `${d}, Big, Kano office, 1`).join('\n'), ctx({ designs }));
  assert.equal(entry.tooMany, true);
  assert.equal(readText('77019, Big, IDUMOTA, 1').tooMany, undefined);
});

test('REVIEW: the record of a decided entry is ONE message however many of its lines the approval left', () => {
  const designs = Array.from({ length: 150 }, (_, i) => `D${1000 + i}`);
  const make = (n) => readText(designs.slice(0, n).map((d) => `${d}, Big, Kano office, 12`).join('\n'), ctx({ designs, stock: [] }));
  // The longest entry the door still sends.
  let n = 60;
  while (ce.fits(make(n + 1))) n += 1;
  const aj = ce.toActionJSON(make(n), { userId: '1', source: 'sheet', fileName: 'x'.repeat(80), date: '2026-12-04' });
  // By the approval every recorded number has moved: every line is left as it was.
  const stock = designs.slice(0, n).map((d, i) => stockRow(i + 2, d, 'Big', 'Kano office', 40));
  aj.apply = ce.decide(aj, { stock, held: [], customers: [] });
  assert.equal(ce.leftLines(aj).length, n);
  const record = ce.approvalSummary(aj, { decided: true });
  assert.ok(record.length <= ce.RECORD_ROOM, `the record is ${record.length} characters`);
  assert.match(record, /\n⚠️ Left as they were:\n/);
  assert.match(record, /\n {2}…and \d+ more: \d+(, \d+)* …\+\d+ more$/, 'the lines that do not fit are named by number');
  // The waiting card of the same request is untouched by the record's budget.
  assert.doesNotMatch(ce.approvalSummary(aj), /Left as they were/);

  // A short entry keeps every left line whole.
  const short = ce.toActionJSON(make(2), { userId: '1', source: 'typed', date: '2026-12-04' });
  short.apply = ce.decide(short, { stock, held: [], customers: [] });
  assert.match(ce.approvalSummary(short, { decided: true }),
    /\n⚠️ Left as they were:\n1\. D1000 Big at Kano office: the recorded number changed from 0 to 40 since this was entered\. Count again\.\n2\. D1001 Big at Kano office: .*Count again\.$/);
});

/* ── the second review of 04-Dec-2026 ─────────────────────────────────── */

const H = ['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'];

test('REVIEW 2: a long text Telegram cut in two: the line before the cut and the line after it are refused TOGETHER (a cut never leaves two whole lines)', () => {
  // The first message is one full-size part; its last line lost the end of its quantity.
  const filler = Array.from({ length: 200 }, () => '').join('\n');
  const pad = 'x'.repeat(ce._internals.SPLIT_PART);
  const part1 = `77019, Big, IDUMOTA, 1`;
  const long1 = `${pad}\n${part1}`;            // a part as long as Telegram's limit, ending in "…, 1"
  const part2 = '2\n90252, Big, Kano office, 9';   // the rest of the cut line, then a whole line
  const laid = ce.rowsFromMessages([long1, part2]);
  assert.deepEqual(laid.seams, [[2, 3]]);
  const entry = ce.read(laid, ctx());
  assert.deepEqual(entry.counts.map((c) => [c.line, c.design, c.qty]), [[4, '90252', 9]], 'the count of 1 is NOT read: its number may be 12');
  const reasons = why(entry);
  assert.ok(reasons.includes('2: a long message was cut in two here, and this line or the one beside it may have lost a part. Send both lines again'), reasons.join(' | '));
  // REVIEW 3 — the line that was not read on its own says why, and that it sits at the cut.
  assert.ok(reasons.includes('3: size, place, quantity are missing. This line also sits where a long message was cut in two: send it again together with the line beside it'), reasons.join(' | '));

  // Cut exactly between two lines: both are whole and valid, both are read.
  const clean = ce.read(ce.rowsFromMessages([`${pad}\n77019, Big, IDUMOTA, 12`, '90252, Big, Kano office, 9']), ctx());
  assert.deepEqual(clean.counts.map((c) => [c.design, c.qty]), [['77019', 12], ['90252', 9]]);
  // Short messages (one line each, as the door invites) have no seam.
  assert.deepEqual(ce.rowsFromMessages(['77019, Big, IDUMOTA, 1', 'not a line']).seams, []);
  assert.equal(filler.length > 0, true);
});

test('REVIEW 3: a line beside a cut that has a fault of its OWN keeps that reason (it used to be told only "send both lines again", and failed again)', () => {
  const pad = 'x'.repeat(ce._internals.SPLIT_PART);
  // The cut fell exactly between two whole lines; the second names a customer who is not on the list.
  const laid = ce.rowsFromMessages([`${pad}\n77019, Big, IDUMOTA, 12`, '90252, Big, Kano office, 2, Nobody Known\n77019, Small, IDUMOTA, 4']);
  assert.deepEqual(laid.seams, [[2, 3]]);
  const entry = ce.read(laid, ctx());
  const reasons = why(entry);
  assert.ok(reasons.some((r) => /^3: .*Nobody Known.*\. This line also sits where a long message was cut in two: send it again together with the line beside it$/.test(r)), reasons.join(' | '));
  assert.ok(reasons.includes('2: a long message was cut in two here, and this line or the one beside it may have lost a part. Send both lines again'), 'the whole line beside it is still not read: it may be a part');
  assert.deepEqual(entry.counts.map((c) => [c.line, c.design]), [[4, '77019']]);
});

test('REVIEW 4: a line beside a cut that names an unknown place still gets the list of places (the kind of its own reason is kept)', () => {
  const pad = 'x'.repeat(ce._internals.SPLIT_PART);
  const laid = ce.rowsFromMessages([`${pad}\n77019, Big, IDUMOTA, 12`, '90252, Big, Nowhere Town, 2\n77019, Small, IDUMOTA, 4']);
  const entry = ce.read(laid, ctx());
  const beside = entry.notRead.find((x) => x.line === 3);
  assert.equal(beside.why, 'place "Nowhere Town" is not known. This line also sits where a long message was cut in two: send it again together with the line beside it');
  assert.equal(beside.kind, 'place');
  assert.match(ce.checkCard(entry), /\nPlaces: IDUMOTA · Kano office · Kano annex · Lagos/, 'as the same fault prints anywhere else on the card');
  // The whole line on the other side of the cut has no kind of its own.
  assert.equal(entry.notRead.find((x) => x.line === 2).kind, undefined);
});

test('REVIEW 3: a sheet name is cut by whole characters in the request too (an emoji cut in half reached the admin as another character)', () => {
  const name = `a${'📊'.repeat(100)}.xlsx`;
  const aj = ce.toActionJSON(readText('77019, Big, IDUMOTA, 3'), { userId: '1', source: 'sheet', fileName: name, date: '2026-12-04' });
  assert.equal(Array.from(aj.fileName).length, 80);
  assert.equal(aj.fileName, `a${'📊'.repeat(79)}`);
  assert.doesNotMatch(aj.fileName, /[\uD800-\uDBFF]$/, 'no half of a character at the end');
  assert.equal(JSON.parse(JSON.stringify(aj)).fileName, aj.fileName, 'and it survives the request cell');
});

test('REVIEW 3: "already saved … on <day>" is the day in LAGOS, not the day in UTC', () => {
  const aj = ce.toActionJSON(readText('77019, Big, IDUMOTA, 3'), { userId: '1', source: 'typed', date: '2026-12-04' });
  // 23:30 UTC on 04-Dec is 00:30 on 05-Dec in Lagos.
  aj.apply = { counts: [{ line: 1, verdict: 'set', now: 1 }], holdings: [], doneAt: '2026-12-04T23:30:00.000Z', by: '777' };
  assert.match(ce.approvalSummary(aj), /Already saved by an approval on 05-Dec-26\./);
  aj.apply.doneAt = 'not a time';
  assert.match(ce.approvalSummary(aj), /Already saved by an approval\. Only the request is still open/, 'a mark that is not a time names no day');
});

test('REVIEW 2: a workbook that counts its days from 1904 is read to the right day (it was read 4 years and a day early)', () => {
  // 15-Jul-2026 is day 44756 in the 1904 system and 46218 in the usual one.
  const usual = ce.read(ce.rowsFromSheet([H, [77019, 'Big', 'IDUMOTA', 2, 'Bello Fabrics', 46218]]), ctx({ held: [] }));
  const mac = ce.read(ce.rowsFromSheet([H, [77019, 'Big', 'IDUMOTA', 2, 'Bello Fabrics', 44756]], { date1904: true }), ctx({ held: [] }));
  assert.equal(usual.holdings[0].since, '2026-07-15');
  assert.equal(mac.holdings[0].since, '2026-07-15');
  // A day written as text is not shifted.
  const typed = ce.read(ce.rowsFromSheet([H, [77019, 'Big', 'IDUMOTA', 2, 'Bello Fabrics', '15-Jul-2026']], { date1904: true }), ctx({ held: [] }));
  assert.equal(typed.holdings[0].since, '2026-07-15');
});

test('REVIEW 2: in a CSV file a day that reads two ways is not guessed; typed lines and unambiguous days stay day first', () => {
  const csv = (day) => ce.read(ce.rowsFromSheet([H, ['77019', 'Big', 'IDUMOTA', '2', 'Bello Fabrics', day]], { csv: true }), ctx({ held: [] }));
  assert.deepEqual(why(csv('7/5/2026')), ['2: the day "7/5/2026" can be read two ways in a CSV file (day first or month first). Write the month as a word, like 05-Jul-2026']);
  assert.equal(csv('15/07/2026').holdings[0].since, '2026-07-15', 'the 15th can only be a day');
  assert.equal(csv('5/5/2026').holdings[0].since, '2026-05-05', 'the same either way');
  assert.equal(csv('05-Jul-2026').holdings[0].since, '2026-07-05');
  assert.equal(csv('2026-07-05').holdings[0].since, '2026-07-05');
  // Typed in the door, day first is the documented reading, and the card shows the month as a word.
  assert.equal(readText('77019, Big, IDUMOTA, 2, Bello Fabrics, 7/5/2026', ctx({ held: [] })).holdings[0].since, '2026-05-07');
});

test('REVIEW 2: a column called Date is not "given on" (on a count sheet it is the day of the count): the card names it instead of refusing every row', () => {
  const laid = ce.rowsFromSheet([['Date', 'Design', 'Size', 'Place', 'Quantity'], [46360, 77019, 'Big', 'IDUMOTA', 3]]);
  assert.equal(laid.fatal, 'The first row names a column the bot does not read: "Date". The columns are Design, Size, Place, Quantity, Customer, Given on.');
  for (const name of ['Given on', 'given', 'Date given', 'Given date', 'Since']) {
    assert.equal(ce.rowsFromSheet([['Design', 'Size', 'Place', 'Quantity', 'Customer', name], [77019, 'Big', 'IDUMOTA', 2, 'Bello Fabrics', '15-Jul-2026']]).fatal, '', name);
  }
});

test('REVIEW 2: a two-digit year that has not come yet is not a day (99 is not 2099)', () => {
  assert.equal(ce.dayFrom('15-07-99'), '');
  assert.equal(ce.dayFrom('15-Jul-95'), '');
  assert.equal(ce.dayFrom('15-07-26'), '2026-07-15');
  assert.deepEqual(why(readText('77019, Big, IDUMOTA, 2, Bello Fabrics, 15-07-99', ctx({ held: [] }))), ['1: the day "15-07-99" is not a date. Write it like 15-Jul-2026']);
});

test('REVIEW 2: a stray tab on a comma line is a space, not a column; a row copied from a spreadsheet is still read by its tabs', () => {
  const entry = readText('77019,Big,IDUMOTA,2,Bello Fabrics,15-Jul-2026\t', ctx({ held: [] }));
  assert.deepEqual(why(entry), []);
  assert.equal(entry.holdings.length, 1);
  assert.deepEqual(ce._internals.cellsOfLine('90252\tBig\tKano office\t9'), ['90252', 'Big', 'Kano office', '9']);
  assert.deepEqual(ce._internals.cellsOfLine('90252, Big,\tKano office, 9'), ['90252', 'Big', 'Kano office', '9']);
});

test('REVIEW 2: a column with a name the bot does not read and NOTHING under it is passed over; a title above the column names is reported, not misread', () => {
  // An empty Notes column loses nothing.
  const empty = ce.read(ce.rowsFromSheet([[...H, 'Notes'], [77019, 'Big', 'IDUMOTA', 3, '', '', '']]), ctx());
  assert.equal(empty.fatal, '');
  assert.deepEqual(empty.counts.map((c) => [c.line, c.qty]), [[2, 3]]);
  // With something under it, the entry stops.
  assert.match(ce.rowsFromSheet([[...H, 'Notes'], [77019, 'Big', 'IDUMOTA', 3, '', '', 'checked']]).fatal, /^The first row names a column the bot does not read: "Notes"\./);

  // A title row, then the column names in another order than the bot's own.
  const titled = ce.read(ce.rowsFromSheet([['Catalogue count, December'], [], ['Quantity', 'Design', 'Place', 'Size'], [3, 77019, 'IDUMOTA', 'Big']]), ctx());
  assert.equal(titled.fatal, '');
  assert.deepEqual(titled.counts.map((c) => [c.line, c.design, c.size, c.place, c.qty]), [[4, '77019', 'Big', 'IDUMOTA', 3]], 'read by the names in row 3');
  assert.deepEqual(why(titled), ['1: it is above the row that names the columns']);
  // A fault in a header that is not the first row names its row.
  assert.equal(ce.rowsFromSheet([['Count'], ['Design', 'Size', 'Place']]).fatal, 'Row 2 names the columns, but there is no column called Quantity.');
});

test('REVIEW 2: an entry that is saved while only its request stayed open says so on the waiting card', () => {
  const aj = ce.toActionJSON(readText('77019, Big, IDUMOTA, 3'), { userId: '1', source: 'typed', date: '2026-12-04' });
  assert.doesNotMatch(ce.approvalSummary(aj), /Already saved/);
  aj.apply = { counts: [{ line: 1, verdict: 'set', now: 1 }], holdings: [], doneAt: '2026-12-04T10:00:00.000Z', by: '777' };
  assert.match(ce.approvalSummary(aj), /\n✅ Already saved by an approval on 04-Dec-26\. Only the request is still open: ✅ Approve closes it \(❌ Reject is refused\)\.$/);
  // The record of a decided request does not carry the line.
  assert.doesNotMatch(ce.approvalSummary(aj, { decided: true }), /Already saved/);
});
