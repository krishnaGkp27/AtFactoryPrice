'use strict';

/**
 * PL-3 (owner, 02-Dec-2026) — what the strict Add Stock door finds in the
 * stock sheet, and what stops a file.
 *
 * The owner: "I want only the bale number as primary key to address the bale
 * and it's items inside. There shouldn't be any new bale number in the sheet
 * with duplicates."
 *
 * So a bale number that is on any row of the sheet stops the file, whatever
 * the warehouse and whatever is sold; a design never does. Before that day
 * the door stopped a file for a design that was already in the chosen
 * warehouse, which refused every container after the first (44200 came in
 * March, in July and again in December).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  baleKey, findExistingBaleNumbers, detectInventoryConflicts, foldBaleNumbers, receiptStanding, spellingClashes,
  receiptNote, receiptRequestId, receiptStock,
  ORPHAN_RECEIPT_DAYS, SETTLE_MINUTES,
} = require('../../../src/services/stockImportService');

const row = (packageNo, design, warehouse, status = 'available', extra = {}) => ({
  packageNo, design, shade: '1', warehouse, status, dateReceived: '2026-07-27', arrivalBatch: 'Jul26', ...extra,
});
const than = (packageNo, design, rowNum) => ({ packageNo, thanNo: 1, design, shade: '1', _rowNum: rowNum });

/* ── the form in which two numbers are compared ───────────────────────── */

test('two spellings of one number are one bale: spaces, letter case, leading zeros', () => {
  assert.equal(baleKey(' 746 '), '746');
  assert.equal(baleKey(746), '746');
  assert.equal(baleKey('0746'), '746', 'the sheet stores 0746 as the number 746');
  assert.equal(baleKey('000'), '0');
  assert.equal(baleKey('SE-746'), 'se-746');
  assert.equal(baleKey('se-746 '), 'se-746');
  assert.equal(baleKey('A007'), 'a007', 'zeros inside a lettered number are part of it');
  assert.equal(baleKey(''), '');
  assert.equal(baleKey(null), '');
  assert.equal(baleKey(undefined), '');
});

test('what the sheet would type as one number is one bale: 746.0, 7.46E2, +746', () => {
  for (const spelling of ['746.0', '746.', '7.46E2', '7.46e2', '+746', ' 0746 ', '746.000']) {
    assert.equal(baleKey(spelling), '746', spelling);
  }
  assert.equal(baleKey('746.5'), '746.5', 'a different number stays different');
  assert.equal(baleKey('1e3'), '1000');
  assert.equal(baleKey('.5'), '0.5');
  assert.equal(baleKey('-746'), '-746');
  // Not numbers: left as written.
  assert.equal(baleKey('7E'), '7e');
  assert.equal(baleKey('1.2.3'), '1.2.3');
  assert.equal(baleKey('746/1'), '746/1');
  assert.equal(baleKey('12345678901234567890'), '12345678901234567890', 'too long to be told apart as a number');
  assert.equal(baleKey('1e400'), '1e400');
  // …and the scan uses it both ways.
  assert.equal(findExistingBaleNumbers(['746.0'], [row('746', 'X', 'Lagos')]).length, 1);
  assert.equal(findExistingBaleNumbers(['746'], [row('7.46E2', 'X', 'Lagos')]).length, 1);
});

test('one number written in more than one way inside a file is named with its spellings', () => {
  assert.deepEqual(spellingClashes(['746', '0746', 746, 'A12', 'a12', '9', '746.0', '', null]), [
    { key: '746', spellings: ['746', '0746', '746.0'] },
    { key: 'a12', spellings: ['A12', 'a12'] },
  ]);
  assert.deepEqual(spellingClashes(['746', '746', 746, ' 746 ']), [], 'the same spelling many times is not a clash (thans of one bale)');
  assert.deepEqual(spellingClashes([]), []);
  assert.deepEqual(spellingClashes(null), []);
});

/* ── which numbers are already in the sheet ───────────────────────────── */

test('a number is found on any row of the sheet: any warehouse, any status', () => {
  const stock = [
    row('746', '9059-C', 'Lagos', 'sold'),
    row('747', '9059-C', 'IDUMOTA', 'available'),
    row('748', '9059-C', 'Kano office', 'in_transit'),
    row('749', '9059-C', 'Lagos', 'damaged'),
    row('750', '9059-C', '', 'available'),
  ];
  const found = findExistingBaleNumbers(['746', '747', '748', '749', '750', '751'], stock);
  assert.deepEqual(found.map((d) => d.packageNo), ['746', '747', '748', '749', '750']);
  assert.deepEqual(found.map((d) => d.places[0].warehouse), ['Lagos', 'IDUMOTA', 'Kano office', 'Lagos', '']);
});

test('one entry per number, one place per warehouse, with the than counts', () => {
  const stock = [
    row('746', '9059-C', 'Lagos', 'sold', { shade: '2', arrivalBatch: 'Jul26' }),
    row('746', '9059-C', 'Lagos', 'available'),
    row('746', '9059-C', 'lagos ', 'sold'),
    row('746', 'OTHER', 'IDUMOTA', 'available', { arrivalBatch: '' }),
  ];
  const [d, ...rest] = findExistingBaleNumbers([746, '746', ' 746 '], stock);
  assert.deepEqual(rest, [], 'the same number given three times is one finding');
  assert.equal(d.packageNo, '746');
  assert.deepEqual(d.places, [
    { warehouse: 'Lagos', design: '9059-C', shade: '2', arrivalBatch: 'Jul26', dateReceived: '2026-07-27', totalThans: 3, availableThans: 1 },
    { warehouse: 'IDUMOTA', design: 'OTHER', shade: '1', arrivalBatch: '', dateReceived: '2026-07-27', totalThans: 1, availableThans: 1 },
  ]);
});

test('a number written with leading zeros meets the number without them, both ways', () => {
  assert.equal(findExistingBaleNumbers(['0746'], [row('746', 'X', 'Lagos')]).length, 1);
  assert.equal(findExistingBaleNumbers(['746'], [row('0746', 'X', 'Lagos')]).length, 1);
  assert.equal(findExistingBaleNumbers(['se-746'], [row('SE-746', 'X', 'Lagos')]).length, 1);
  assert.equal(findExistingBaleNumbers(['7460'], [row('746', 'X', 'Lagos')]).length, 0, 'a longer number is another bale');
  assert.equal(findExistingBaleNumbers(['74'], [row('746', 'X', 'Lagos')]).length, 0);
});

test('nothing asked, or nothing in the sheet: nothing found', () => {
  assert.deepEqual(findExistingBaleNumbers([], [row('1', 'X', 'Lagos')]), []);
  assert.deepEqual(findExistingBaleNumbers(null, null), []);
  assert.deepEqual(findExistingBaleNumbers(['', null, '  '], [row('', 'X', 'Lagos')]), [], 'a row with no number matches nothing');
  assert.deepEqual(findExistingBaleNumbers(['5'], []), []);
});

/* ── the scan of a file ───────────────────────────────────────────────── */

test('a clean file: nothing found, nothing stopped, no notes', () => {
  const scan = detectInventoryConflicts('Lagos', [than('5001', '7001', 2)], [row('9001', '9006', 'Lagos')]);
  assert.deepEqual(scan, { ok: true, duplicates: [], repeatDesigns: [] });
});

test('a bale number that is in the sheet stops the file, whatever its status and wherever it is', () => {
  const cases = [
    ['available', 'Lagos'], ['in_transit', 'Lagos'], ['sold', 'Lagos'], ['returned', 'Lagos'],
    ['available', 'IDUMOTA'], ['sold', 'Kano office'],
  ];
  for (const [status, warehouse] of cases) {
    const scan = detectInventoryConflicts('Lagos', [than('746', '9059', 2)], [row('746', '9059-C', warehouse, status)]);
    assert.equal(scan.ok, false, `${status} in ${warehouse}`);
    assert.deepEqual(scan.duplicates.map((d) => [d.packageNo, d.csvLine, d.places[0].warehouse]), [['746', 2, warehouse]], `${status} in ${warehouse}`);
  }
});

test('one finding per bale, not per than, and it names the first line of the file', () => {
  const stock = [row('746', '9059-C', 'Lagos', 'sold'), row('746', '9059-C', 'Lagos', 'sold')];
  const file = [than('746', '9059', 9), than('746', '9059', 7), than('746', '9059', 8), than('747', '9059', 10)];
  const scan = detectInventoryConflicts('Lagos', file, stock);
  assert.equal(scan.duplicates.length, 1);
  assert.equal(scan.duplicates[0].csvLine, 7);
  assert.equal(scan.duplicates[0].places[0].totalThans, 2);
});

test('a design never stops a file: one that is already in the warehouse is a note', () => {
  const stock = [row('5989', '44200', 'Lagos', 'sold'), row('6001', '44200', 'Lagos'), row('6001', '44200', 'Lagos', 'sold')];
  const scan = detectInventoryConflicts('Lagos', [than('4141', '44200', 2), than('4141', '44200', 3)], stock);
  assert.equal(scan.ok, true);
  assert.deepEqual(scan.duplicates, []);
  assert.deepEqual(scan.repeatDesigns, [{
    csvLine: 2, design: '44200',
    existing: { baleCount: 2, totalThans: 3, availableThans: 1, dateRange: '2026-07-27' },
  }]);
});

test('the design note looks at the chosen warehouse only, letter case and spaces ignored', () => {
  const stock = [row('1', ' ab-12 ', 'lagos ', 'sold'), row('2', 'AB-12', 'IDUMOTA')];
  assert.equal(detectInventoryConflicts('Lagos', [than('9', 'AB-12', 2)], stock).repeatDesigns.length, 1);
  assert.equal(detectInventoryConflicts('Kano office', [than('9', 'AB-12', 2)], stock).repeatDesigns.length, 0);
  assert.equal(detectInventoryConflicts('Kano office', [than('9', 'AB-12', 2)], stock).ok, true);
});

test('a file with both: the number stops it, the design is still only a note', () => {
  const stock = [row('746', '44200', 'IDUMOTA', 'sold')];
  const scan = detectInventoryConflicts('IDUMOTA', [than('746', '44200', 2), than('4141', '44200', 3)], stock);
  assert.equal(scan.ok, false);
  assert.deepEqual(scan.duplicates.map((d) => d.packageNo), ['746']);
  assert.deepEqual(scan.repeatDesigns.map((d) => d.design), ['44200']);
});

test('thans with no bale number, and an empty file, find nothing', () => {
  assert.deepEqual(detectInventoryConflicts('Lagos', [than('', '7001', 2)], [row('', '7001', 'IDUMOTA')]).duplicates, []);
  assert.deepEqual(detectInventoryConflicts('Lagos', [], [row('1', 'X', 'Lagos')]), { ok: true, duplicates: [], repeatDesigns: [] });
  assert.deepEqual(detectInventoryConflicts('Lagos', null, null), { ok: true, duplicates: [], repeatDesigns: [] });
});

/* ── a short list of numbers for a card ───────────────────────────────── */

test('consecutive numbers are folded into runs, in order, each number once', () => {
  assert.equal(foldBaleNumbers([748, 746, '747', 761, 1216, '746']), '746–748, 761, 1216');
  assert.equal(foldBaleNumbers(['0746', '747']), '746–747');
  assert.equal(foldBaleNumbers([5]), '5');
  assert.equal(foldBaleNumbers([]), '');
  assert.equal(foldBaleNumbers(['SE-9', 3, 'A1']), '3, SE-9, A1', 'lettered numbers are listed as they are, after the plain ones');
});

test('a long list is cut, and says how many numbers it left out', () => {
  const odd = Array.from({ length: 10 }, (_, i) => 1 + i * 2); // 1, 3, … 19: ten runs of one
  assert.equal(foldBaleNumbers(odd, 3), '1, 3, 5 +7 more');
  assert.equal(foldBaleNumbers([1, 2, 3, 10, 11, 20, 21, 22, 23], 2), '1–3, 10–11 +4 more');
});

/* ── PL-3b: a receipt that already carries the file's hash ────────────── */

test('a receipt with stock rows under it is in the sheet; one with none is a failed attempt while it is fresh, and left alone when it is old', () => {
  const NOW = Date.parse('2026-12-02T12:00:00Z');
  const grn = (received_at) => ({ grn_id: 'GRN-1', received_at });
  const rows = [{ grnId: 'GRN-1' }, { grnId: ' GRN-1 ' }, { grnId: 'GRN-2' }, { grnId: '' }];
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:00:00Z'), rows, NOW), { state: 'landed', rows: 2 });
  assert.deepEqual(receiptStanding(grn('2020-01-01T00:00:00Z'), rows, NOW), { state: 'landed', rows: 2 }, 'stock under it decides, whatever its age');
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:00:00Z'), [{ grnId: 'GRN-2' }], NOW), { state: 'orphan', rows: 0 });
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:00:00Z'), [], NOW), { state: 'orphan', rows: 0 });
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:00:00Z'), null, NOW), { state: 'orphan', rows: 0 });
  assert.equal(ORPHAN_RECEIPT_DAYS, 7);
  assert.equal(receiptStanding(grn('2026-11-25T12:00:01Z'), [], NOW).state, 'orphan', 'just inside seven days');
  assert.equal(receiptStanding(grn('2026-11-25T11:59:59Z'), [], NOW).state, 'old', 'just outside');
  assert.equal(receiptStanding(grn(''), [], NOW).state, 'old', 'no date: not second-guessed');
  assert.equal(receiptStanding(grn('not a date'), [], NOW).state, 'old');
  assert.equal(receiptStanding(grn('2026-12-05T12:00:00Z'), [], NOW).state, 'old', 'a date days ahead is not trusted');
  assert.equal(receiptStanding({ grn_id: '', received_at: '2026-12-02T11:00:00Z' }, [{ grnId: '' }], NOW).state, 'orphan', 'a receipt with no id matches no row');
});

test('a receipt of the last ten minutes with no stock under it may still be on its way: settling, with the minutes left', () => {
  const NOW = Date.parse('2026-12-02T12:00:00Z');
  const grn = (received_at) => ({ grn_id: 'GRN-1', received_at });
  assert.equal(SETTLE_MINUTES, 10);
  assert.deepEqual(receiptStanding(grn('2026-12-02T12:00:00Z'), [], NOW), { state: 'settling', rows: 0, waitMinutes: 10 });
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:56:30Z'), [], NOW), { state: 'settling', rows: 0, waitMinutes: 7 });
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:50:01Z'), [], NOW), { state: 'settling', rows: 0, waitMinutes: 1 });
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:50:00Z'), [], NOW), { state: 'orphan', rows: 0 }, 'ten minutes old: the wait is over');
  // A clock a little ahead (the bot and the sheet's writer are one machine, but a restart can step it): still settling, never "old".
  assert.deepEqual(receiptStanding(grn('2026-12-02T12:00:30Z'), [], NOW), { state: 'settling', rows: 0, waitMinutes: 10 });
  // Stock under it decides before any clock.
  assert.deepEqual(receiptStanding(grn('2026-12-02T11:59:00Z'), [{ grnId: 'GRN-1' }], NOW), { state: 'landed', rows: 1 });
});

/* ── PL-3c: whose receipt, and is its stock all there ─────────────────── */

test('a receipt\'s note names its request, and the request is read back from it', () => {
  assert.equal(receiptNote({ fileName: 'list.xlsx' }, 2865, 'ab12cd34-ef56'), 'bulk: list.xlsx · 2865 thans · req ab12cd34-ef56');
  assert.equal(receiptNote({}, 13, 'ab12'), 'bulk: 13 thans · req ab12');
  assert.equal(receiptNote({ fileName: 'list.xlsx' }, 13, ''), 'bulk: list.xlsx · 13 thans');
  assert.equal(receiptRequestId({ notes: 'bulk: list.xlsx · 2865 thans · req ab12cd34-ef56' }), 'ab12cd34-ef56');
  assert.equal(receiptRequestId({ notes: 'bulk: list.xlsx · 2865 thans · req ab12cd34-ef56 ' }), 'ab12cd34-ef56');
  // A receipt written before receipts named their request, or by another door: nobody's.
  assert.equal(receiptRequestId({ notes: 'bulk: list.xlsx · 2865 thans' }), '');
  assert.equal(receiptRequestId({ notes: 'a file called · req.xlsx · 5 thans' }), '');
  assert.equal(receiptRequestId({ notes: '' }), '');
  assert.equal(receiptRequestId(null), '');
});

test('the stock under a receipt is whole when its bales and yards are what the header says', () => {
  const under = [
    { packageNo: '5001', yards: 30 }, { packageNo: '5001', yards: 30 }, { packageNo: ' 5002', yards: 28.5 },
  ];
  assert.deepEqual(receiptStock({ total_bales: 2, total_yards: 88.5 }, under), { whole: true, bales: 2, yards: 88.5 });
  assert.deepEqual(receiptStock({ total_bales: 3, total_yards: 88.5 }, under), { whole: false, bales: 2, yards: 88.5 }, 'a bale is missing');
  assert.deepEqual(receiptStock({ total_bales: 2, total_yards: 118.5 }, under), { whole: false, bales: 2, yards: 88.5 }, 'a than is missing');
  assert.deepEqual(receiptStock({ total_bales: 0, total_yards: 0 }, []), { whole: false, bales: 0, yards: 0 }, 'nothing under it is never whole');
  assert.equal(receiptStock({ total_bales: '2', total_yards: '88.50' }, under).whole, true, 'the header comes back from the sheet as text');
  assert.equal(receiptStock(null, under).whole, false);
});
