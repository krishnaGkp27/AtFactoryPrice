'use strict';

/**
 * CAT-E1 — reading an uploaded sheet for 📥 Catalogue Entry, and the
 * template the door sends.
 *
 * What matters: a row keeps the SHEET's own row number (the card says
 * "Row 7", and the person looks at row 7), a CSV cell stays the text it is,
 * and a file that is not a short sheet is refused before it is read.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const flow = require('../../../src/flows/catalogueEntryFlow');
const ce = require('../../../src/services/catalogueEntry');
const { readSheetFile, buildTemplate, declaredUnpackedBytes, doorText, plainOf, nameShown } = flow._internals;

function workbook(build) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([]);
  build(ws);
  XLSX.utils.book_append_sheet(wb, ws, 'Entries');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['a second sheet is never read']]), 'Other');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const H = ['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'];

test('rows keep the sheet\'s own row numbers, blank rows and all; only the first sheet is read', () => {
  const buf = workbook((ws) => XLSX.utils.sheet_add_aoa(ws, [H, [77019, 'Big', 'Store One', 3], [], ['0746', 'Small', 'Store One', '2', 'Buyer One', new Date(Date.UTC(2026, 6, 15))]], { origin: 'A1' }));
  const out = readSheetFile(buf, 'xlsx');
  assert.equal(out.ok, true);
  assert.equal(out.firstRow, 1);
  assert.deepEqual(out.aoa.map((r) => r.slice(0, 5)), [
    ['Design', 'Size', 'Place', 'Quantity', 'Customer'],
    [77019, 'Big', 'Store One', 3, ''],
    ['', '', '', '', ''],
    ['0746', 'Small', 'Store One', '2', 'Buyer One'],
  ]);
  assert.equal(typeof out.aoa[3][5], 'number', 'a date cell is the sheet\'s day number');
  const laid = ce.rowsFromSheet(out.aoa, { firstRow: out.firstRow });
  assert.deepEqual(laid.rows.map((r) => [r.n, r.design]), [[2, '77019'], [4, '0746']]);
  assert.equal(ce.dayFrom(out.aoa[3][5]), '2026-07-15');
});

test('a table that starts lower down and further right: the row numbers are still the sheet\'s, the empty columns are dropped', () => {
  const buf = workbook((ws) => XLSX.utils.sheet_add_aoa(ws, [[77019, 'Big', 'Store One', 3], [77020, 'Small', 'Store One', 1]], { origin: 'C5' }));
  const out = readSheetFile(buf, 'xlsx');
  assert.equal(out.ok, true);
  const laid = ce.rowsFromSheet(out.aoa, { firstRow: out.firstRow });
  assert.deepEqual(laid.rows.map((r) => [r.n, r.design, r.size, r.place, r.quantity]), [
    [5, '77019', 'Big', 'Store One', '3'], [6, '77020', 'Small', 'Store One', '1'],
  ], 'read by position from the first column that holds anything');
});

test('a CSV: every cell is the text it is (a leading zero, a slash, a day), with or without a byte-order mark, comma or semicolon', () => {
  const csv = 'Design,Size,Place,Quantity,Customer,Given on\r\n0746,Big,"Store, One",3,,\r\n\r\n10/11,Small,Store One,2,Buyer One,15-Jul-2026\r\n';
  for (const [label, buf] of [
    ['utf-8', Buffer.from(csv, 'utf8')],
    ['utf-8 with a mark', Buffer.from(String.fromCharCode(0xfeff) + csv, 'utf8')],
    ['utf-16', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csv, 'utf16le')])],
    ['semicolons', Buffer.from(csv.replace(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/g, ';'), 'utf8')],
  ]) {
    const out = readSheetFile(buf, 'csv');
    assert.equal(out.ok, true, label);
    assert.deepEqual(out.aoa, [
      ['Design', 'Size', 'Place', 'Quantity', 'Customer', 'Given on'],
      ['0746', 'Big', 'Store, One', '3', '', ''],
      ['', '', '', '', '', ''],
      ['10/11', 'Small', 'Store One', '2', 'Buyer One', '15-Jul-2026'],
    ], label);
  }
});

test('what is not a short sheet is refused with a reason, before or instead of being read', () => {
  assert.deepEqual(readSheetFile(Buffer.alloc(0), 'xlsx'), { ok: false, error: 'The file is empty.' });
  assert.deepEqual(readSheetFile(Buffer.from('just some words'), 'xlsx'),
    { ok: false, error: 'This file is not an Excel workbook. Save it as .xlsx or .csv and send it again.' });
  assert.deepEqual(readSheetFile(Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), Buffer.alloc(80, 7)]), 'xlsx'),
    { ok: false, error: 'The file could not be opened. Save it again as .xlsx or .csv and send it.' });
  assert.deepEqual(readSheetFile(workbook(() => {}), 'xlsx'), { ok: false, error: 'The first sheet of the file is empty.' });

  const long = workbook((ws) => XLSX.utils.sheet_add_aoa(ws, Array.from({ length: 1200 }, (_, i) => [7000 + i, 'Big', 'Store One', 1]), { origin: 'A1' }));
  assert.deepEqual(readSheetFile(long, 'xlsx'),
    { ok: false, error: 'The sheet holds something in row 1200, more than 1000 rows below its first filled row (row 1). One entry takes up to 150 lines: clear what is far below the entries, or send it in parts.' });

  // A workbook whose own directory says it unpacks to more than 25 MB is not unpacked.
  const small = workbook((ws) => XLSX.utils.sheet_add_aoa(ws, [[77019, 'Big', 'Store One', 3]], { origin: 'A1' }));
  assert.ok(declaredUnpackedBytes(small) > 0 && declaredUnpackedBytes(small) < 200000);
  const lying = Buffer.from(small);
  lying.writeUInt32LE(900 * 1024 * 1024, lying.indexOf('PK\u0001\u0002', 0, 'latin1') + 24);
  assert.deepEqual(readSheetFile(lying, 'xlsx'), { ok: false, error: 'This workbook is too large. An entry is a short sheet: up to 150 rows.' });
});

test('REVIEW: the rows that HOLD something are the sheet, not the area it declares (formatting down to row 1,500 is not 1,500 rows)', () => {
  // Two rows of entries; the sheet's own dimension reaches far below them.
  const formatted = workbook((ws) => {
    XLSX.utils.sheet_add_aoa(ws, [H, [77019, 'Big', 'Store One', 3]], { origin: 'A1' });
    ws['!ref'] = 'A1:F1500';
  });
  const out = readSheetFile(formatted, 'xlsx');
  assert.equal(out.ok, true);
  assert.equal(out.aoa.length, 2);
  assert.deepEqual(ce.rowsFromSheet(out.aoa, { firstRow: out.firstRow }).rows.map((r) => [r.n, r.design, r.quantity]), [[2, '77019', '3']]);

  // A cell that holds only spaces is not content either.
  const spaces = workbook((ws) => {
    XLSX.utils.sheet_add_aoa(ws, [H, [77019, 'Big', 'Store One', 3]], { origin: 'A1' });
    XLSX.utils.sheet_add_aoa(ws, [['   ']], { origin: 'A1400' });
  });
  assert.equal(readSheetFile(spaces, 'xlsx').aoa.length, 2);

  // Rows really filled more than 1,000 apart are too long a sheet.
  const apart = workbook((ws) => {
    XLSX.utils.sheet_add_aoa(ws, [[77019, 'Big', 'Store One', 3]], { origin: 'A1' });
    XLSX.utils.sheet_add_aoa(ws, [[77020, 'Big', 'Store One', 1]], { origin: 'A1400' });
  });
  assert.equal(readSheetFile(apart, 'xlsx').ok, false);
  // A lone value far below (a total, a formula filled down) is named by its row, so it can be found.
  const zero = workbook((ws) => {
    XLSX.utils.sheet_add_aoa(ws, [H, [77019, 'Big', 'Store One', 3]], { origin: 'A1' });
    XLSX.utils.sheet_add_aoa(ws, [[0]], { origin: 'A1500' });
  });
  assert.match(readSheetFile(zero, 'xlsx').error, /^The sheet holds something in row 1500, more than 1000 rows below its first filled row \(row 1\)\./);
});

test('REVIEW: a hidden first tab is not the sheet the person filled in: the first one they can SEE is read', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['lookup', 'values'], [1, 2]]), 'Lists');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, [77019, 'Big', 'Store One', 3]]), 'Entries');
  wb.Workbook = { Sheets: [{ Hidden: 1 }, { Hidden: 0 }] };
  const out = readSheetFile(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'xlsx');
  assert.equal(out.ok, true);
  assert.deepEqual(out.aoa[0].slice(0, 4), ['Design', 'Size', 'Place', 'Quantity']);
  // Every tab hidden: the first one is read rather than nothing.
  wb.Workbook = { Sheets: [{ Hidden: 1 }, { Hidden: 1 }] };
  assert.deepEqual(readSheetFile(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'xlsx').aoa[0], ['lookup', 'values']);
});

test('REVIEW 2: a sheet wider than 26 columns is refused, never cut (a column the reader does not see could be the customers)', () => {
  // Design … Quantity in A–D and the customer far to the right: cut at column Z, the row was read as a COUNT.
  const far = workbook((ws) => {
    XLSX.utils.sheet_add_aoa(ws, [['Design', 'Size', 'Place', 'Quantity'], [77019, 'Big', 'Store One', 2]], { origin: 'A1' });
    XLSX.utils.sheet_add_aoa(ws, [['Customer'], ['Buyer One']], { origin: 'AB1' });
  });
  assert.deepEqual(readSheetFile(far, 'xlsx'),
    { ok: false, error: 'The sheet holds something in column AB. An entry uses six columns side by side: remove what is beyond them and send it again.' });
  // 26 columns are still read whole.
  const wide = workbook((ws) => XLSX.utils.sheet_add_aoa(ws, [Array.from({ length: 26 }, (_, i) => `c${i}`)], { origin: 'A1' }));
  assert.equal(readSheetFile(wide, 'xlsx').aoa[0].length, 26);
});

test('REVIEW 2: a CSV in UTF-8 with no mark at its start (what Google Sheets writes) keeps its names as they are', () => {
  const csv = 'Design,Size,Place,Quantity,Customer,Given on\r\n77019,Big,Store One,2,Adébáyọ̀ Ltd,15-Jul-2026\r\n77019,Small,Store One,1,O’Neil,15-Jul-2026\r\n';
  const plain = readSheetFile(Buffer.from(csv, 'utf8'), 'csv');
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.aoa.slice(1).map((r) => r[4]), ['Adébáyọ̀ Ltd', 'O’Neil'], 'read byte by byte these came out garbled and were refused as unknown customers');
  assert.equal(plain.csv, true);
  // A CSV in a PC's own alphabet (not UTF-8) is still opened.
  const latin = Buffer.concat([Buffer.from('Design,Size,Place,Quantity,Customer\r\n77019,Big,Store One,2,Ad', 'latin1'), Buffer.from([0xe9]), Buffer.from('le\r\n', 'latin1')]);
  const old = readSheetFile(latin, 'csv');
  assert.equal(old.ok, true);
  assert.equal(old.aoa[1][4], 'Adéle');
});

test('REVIEW 2: the reader says when a workbook counts its days from 1904, and that a file is a CSV', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([H, [77019, 'Big', 'Store One', 2, 'Buyer One', 44756]]), 'Entries');
  wb.Workbook = { WBProps: { date1904: true } };
  const mac = readSheetFile(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'xlsx');
  assert.deepEqual([mac.ok, mac.date1904, mac.csv], [true, true, false]);
  const laid = ce.rowsFromSheet(mac.aoa, { firstRow: mac.firstRow, date1904: mac.date1904, csv: mac.csv });
  assert.equal(ce.dayFrom(laid.rows[0].since), '2026-07-15');
  const usual = readSheetFile(workbook((ws) => XLSX.utils.sheet_add_aoa(ws, [H], { origin: 'A1' })), 'xlsx');
  assert.equal(usual.date1904, false);
});

test('REVIEW 2: a long file name is cut in the middle by whole characters, and keeps what it ends in', () => {
  assert.equal(nameShown('count.xlsx'), 'count.xlsx');
  const long = `${'a very long file name '.repeat(5).trim()}.xlsx`;
  assert.equal(nameShown(long), 'a very long file name a very long file name a very long file…long file name.xlsx');
  // An emoji that falls on the cut is never left as half a character.
  const withEmoji = `${'x'.repeat(59)}📦${'y'.repeat(40)}.xlsx`;
  const shown = nameShown(withEmoji);
  assert.equal(Array.from(shown).length, 80);
  assert.equal(shown.isWellFormed ? shown.isWellFormed() : true, true);
  assert.ok(shown.includes('📦'));
});

test('CAT-L1 the template: the four columns only on the sheet that is read; the places and the rules of an inbound on the second', () => {
  const wb = XLSX.read(buildTemplate(['Store One', 'Office Two']), { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['Entries', 'How to fill']);
  assert.deepEqual(XLSX.utils.sheet_to_json(wb.Sheets.Entries, { header: 1 }), [['Place', 'Design', 'Big', 'Small']]);
  const how = XLSX.utils.sheet_to_json(wb.Sheets['How to fill'], { header: 1 }).map((r) => r.join(' | '));
  assert.ok(how.includes('Place | one of: Store One, Office Two'));
  assert.ok(how.includes('Big | how many Big catalogues came in (empty or 0: none)'));
  assert.ok(how.includes('Small | how many Small catalogues came in (empty or 0: none)'));
  assert.ok(how.includes('The sheet ADDS to the catalogues with us. It never replaces a number.'));
  assert.ok(how.includes('Once an admin approves it, the sheet is one load, named by the day it is approved.'));
  assert.ok(how.includes('Customers are not written on this sheet.'));
  assert.ok(!how.some((l) => /COUNT|count/.test(l)), 'nothing speaks of a count');
  // Filled in and sent back, it reads as an entry of what came in.
  const ws = wb.Sheets.Entries;
  XLSX.utils.sheet_add_aoa(ws, [['Store One', 77019, 3, 2]], { origin: 'A2' });
  const out = readSheetFile(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'xlsx');
  const entry = ce.read(ce.rowsFromSheet(out.aoa, { firstRow: out.firstRow }), { designs: ['77019'], places: ['Store One'], customers: [], stock: [], held: [] });
  assert.deepEqual(entry.inbound.map((c) => [c.line, c.design, c.size, c.place, c.qty]), [[2, '77019', 'Big', 'Store One', 3], [2, '77019', 'Small', 'Store One', 2]]);
  assert.equal(ce.sendable(entry), true);
});

test('the door card: the example is written with a real design and place when there is one; no Places line when none is known', () => {
  assert.match(doorText(['Store One', 'Shop_2'], '7001'), /`7001, Big, Store One, 3`\n`7001, Big, Store One, 2, Customer name, 15-Jul-2026`[\s\S]*\nPlaces: Store One · Shop\\_2$/);
  // CAT-L1 — catalogues that came in, the four-column sheet, and no word of a count.
  assert.match(doorText([], ''), /^📥 \*Catalogue entry\*\n\nSend the catalogues that came in, one line each:\n/);
  assert.match(doorText([], ''), /\nOr send a sheet \(\.xlsx or \.csv\) with the columns Place, Design, Big, Small\. 📄 gives you one\.\nWhat comes in is added as a new load\. Nothing is replaced\.$/);
  assert.doesNotMatch(doorText(['Store One'], '7001'), /count/i);
  assert.doesNotMatch(doorText([], ''), /Places:/);
  assert.match(doorText([], ''), /`77019, Big, IDUMOTA, 3`/);
});

test('plain text of a card: the marks go, an escaped character stays', () => {
  assert.equal(plainOf('📥 *Catalogue entry* · 1 line read\n1. 77\\_019 · 3 _(recorded 1)_ `x` A\\*B \\[1\\]'),
    '📥 Catalogue entry · 1 line read\n1. 77_019 · 3 (recorded 1) x A*B [1]');
});
