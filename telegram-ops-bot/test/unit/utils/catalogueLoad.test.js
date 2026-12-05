'use strict';

/**
 * CAT-L1 (05-Dec-2026) — the name of a catalogue load, and the key a
 * catalogue row is found by (design + size + place + load).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const load = require('../../../src/utils/catalogueLoad');
const key = require('../../../src/utils/catalogueKey');
const { shortRequestRef } = require('../../../src/services/approvalCards');

const ID = '4f72a1c3-9b2e-4d1a-8c3f-0a1b2c3d4e5f';

test('a load is named by the Lagos day it is approved and the first eight characters of its request', () => {
  assert.equal(load.nameFor(ID, '2026-12-05'), '05-Dec-2026 · R-4F72A1C3');
  // 23:30 UTC on 04-Dec is already 05-Dec in Lagos.
  assert.equal(load.nameFor(ID, new Date('2026-12-04T23:30:00.000Z')), '05-Dec-2026 · R-4F72A1C3');
  assert.equal(load.nameFor(ID, '2026-12-04T23:30:00.000Z'), '05-Dec-2026 · R-4F72A1C3');
  assert.equal(load.refOf(ID), 'R-4F72A1C3');
});

test('a load is never named on a guess: no request id, or no day, is refused', () => {
  assert.throws(() => load.nameFor('', '2026-12-05'), /no request id/);
  assert.throws(() => load.nameFor(ID, ''), /no day/);
  assert.throws(() => load.nameFor(ID, 'not a day'), /no day/);
});

test('parse reads the name back; an empty cell is earlier stock; a hand-typed name is kept as it is', () => {
  assert.deepEqual(load.parse('05-Dec-2026 · R-4F72A1C3'),
    { earlier: false, day: '2026-12-05', ref: 'R-4F72A1C3', short: 'R-4F72', name: '05-Dec-2026 · R-4F72A1C3' });
  assert.deepEqual(load.parse('  05-dec-2026  ·  r-4f72a1c3 '),
    { earlier: false, day: '2026-12-05', ref: 'R-4F72A1C3', short: 'R-4F72', name: '05-dec-2026 · r-4f72a1c3' });
  assert.equal(load.parse('').earlier, true);
  assert.equal(load.parse(null).earlier, true);
  assert.equal(load.parse('​').earlier, true, 'a character that cannot be seen is no load');
  assert.deepEqual(load.parse('March box'), { earlier: false, day: '', ref: '', short: '', name: 'March box' });
});

test('the short reference is the house one (approvalCards.shortRequestRef)', () => {
  assert.equal(load.shortOf(ID), shortRequestRef(ID));
  assert.equal(load.parse(load.nameFor(ID, '2026-12-05')).short, shortRequestRef(ID));
});

test('label: the date, the date with its reference, or earlier stock', () => {
  const name = '05-Dec-2026 · R-4F72A1C3';
  assert.equal(load.label(name), '05-Dec-2026');
  assert.equal(load.label(name, { withRef: true }), '05-Dec-2026 · R-4F72');
  assert.equal(load.label(''), 'earlier stock');
  assert.equal(load.label('', { withRef: true }), 'earlier stock');
  assert.equal(load.label('March box'), 'March box');
});

test('sameRequest: only the load this request made', () => {
  assert.equal(load.sameRequest('05-Dec-2026 · R-4F72A1C3', ID), true);
  assert.equal(load.sameRequest('06-Dec-2026 · r-4f72a1c3', ID), true, 'the reference decides, not the day');
  assert.equal(load.sameRequest('05-Dec-2026 · R-4F72A1C4', ID), false);
  assert.equal(load.sameRequest('05-Dec-2026 · R-4F72', ID), false, 'four characters are not the eight a load carries');
  assert.equal(load.sameRequest('', ID), false);
  assert.equal(load.sameRequest('05-Dec-2026 · R-4F72A1C3', ''), false);
});

test('order: newest first, loads of one day by reference, a hand-typed name next, earlier stock last', () => {
  const names = ['', '03-Dec-2026 · R-AAAA0001', 'March box', '05-Dec-2026 · R-BBBB0002', '05-Dec-2026 · R-AAAA0003'];
  assert.deepEqual(names.slice().sort(load.compare),
    ['05-Dec-2026 · R-AAAA0003', '05-Dec-2026 · R-BBBB0002', '03-Dec-2026 · R-AAAA0001', 'March box', '']);
});

/* ── the key ── */

const row = (rowIndex, place, l) => ({ rowIndex, design: '7001', catalog_size: 'Big', warehouse: place, load: l, in_office_qty: 1 });

test('the key is design + size + place + load; two loads of one place are two rows, not a doubled row', () => {
  const rows = [row(2, 'Store One', ''), row(3, 'Store  one', '05-Dec-2026 · R-4F72A1C3'), row(4, 'Office Two', '')];
  assert.deepEqual(key.rowsOf(rows, '7001', 'big', 'store one', '').map((r) => r.rowIndex), [2]);
  assert.deepEqual(key.rowsOf(rows, '7001', 'Big', 'Store One', '05-dec-2026  · r-4f72a1c3').map((r) => r.rowIndex), [3]);
  assert.deepEqual(key.rowsAtPlace(rows, '7001', 'Big', 'Store One').map((r) => r.rowIndex), [2, 3], 'every load of the place');
  assert.equal(key.isRow(rows[0], '7001', 'Big', 'Store One', ''), true);
  assert.equal(key.isRow(rows[0], '7001', 'Big', 'Store One', '05-Dec-2026 · R-4F72A1C3'), false);
  assert.equal(key.isRow({ design: '7001', catalog_size: 'Big', warehouse: 'Store One' }, '7001', 'Big', 'Store One', ''), true, 'a row with no load cell is earlier stock');
});

test('a row is never looked for without its load: leaving it out throws, it never means earlier stock', () => {
  assert.throws(() => key.rowsOf([row(2, 'Store One', '')], '7001', 'Big', 'Store One'), /load/);
  assert.throws(() => key.keyOf('7001', 'Big', 'Store One'), /load/);
  assert.throws(() => key.isRow(row(2, 'Store One', ''), '7001', 'Big', 'Store One'), /load/);
});

test('two rows of one key: the sentence names the load', () => {
  assert.equal(key.doubledText('7001', 'Big', 'Store One', [row(2, 'Store One', ''), row(5, 'Store One', '')]),
    'the CatalogStock sheet holds 7001 Big at Store One, earlier stock, in 2 rows (rows 2 and 5)');
  const l = '05-Dec-2026 · R-4F72A1C3';
  assert.equal(key.doubledText('7001', 'Big', 'Store One', [row(2, 'Store One', l), row(5, 'Store One', l)]),
    'the CatalogStock sheet holds 7001 Big at Store One, load 05-Dec-2026 · R-4F72A1C3, in 2 rows (rows 2 and 5)');
  assert.equal(key.doubledText('7001', 'Big', 'Store One', [row(2, 'Store One', ''), row(5, 'Store One', '')], l),
    'the CatalogStock sheet holds 7001 Big at Store One, load 05-Dec-2026 · R-4F72A1C3, in 2 rows (rows 2 and 5)', 'a load handed in is the one named');
});
