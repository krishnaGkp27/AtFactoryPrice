'use strict';
/**
 * TRF-26 (the Supply Request cart) — transferUnits.cartLineRead / cartRead:
 * the ONE reading of a supply cart (a count of bale numbers, an opened bale
 * as one) as a transfer in complete bales and loose thans. The transfer's
 * cart door and the cart's own preview both go through it.
 *
 * Pure; made-up stock.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../../../src/services/transferUnits');

let seq = 0;
/** `thans` rows of one bale in `wh`, the first `sold` of them sold. */
function bale(pkg, design, shade, wh, thans = 5, sold = 0, container = 'Dec26') {
  const rows = [];
  for (let t = 1; t <= thans; t += 1) {
    seq += 1;
    rows.push({
      rowIndex: seq, baleUid: `U-${pkg}-${t}`, packageNo: String(pkg), thanNo: String(t), design, shade,
      warehouse: wh, status: t <= sold ? 'sold' : 'available', arrivalBatch: container,
    });
  }
  return rows;
}
// Gray: 8801, 8802 complete · 8803 (4 left) · 8810 (2 left) → 2B + 6t, 4 packages.
// Black: 8805 complete → 1B. White: 8815 (3 left) → 3t, 1 package.
const STOCK = [
  ...bale(8801, 'D1', '3', 'Kano'), ...bale(8802, 'D1', '3', 'Kano'),
  ...bale(8803, 'D1', '3', 'Kano', 5, 1), ...bale(8810, 'D1', '3', 'Kano', 5, 3),
  ...bale(8805, 'D1', '6', 'Kano'),
  ...bale(8815, 'D1', '1', 'Kano', 5, 2),
  ...bale(9001, 'D1', '3', 'Lagos'),
];
const hold = (shade) => U.holdingOf(STOCK, 'Kano', 'D1', shade);

test('cartLineRead: every package the store holds is its complete bales and all its loose thans', () => {
  assert.deepEqual(U.cartLineRead(hold('3'), 4), { kind: 'read', qty: 2, thans: 6 });
  assert.deepEqual(U.cartLineRead(hold('1'), 1), { kind: 'read', qty: 0, thans: 3 }, 'one opened bale and nothing else: its thans');
  assert.deepEqual(U.cartLineRead(hold('6'), 1), { kind: 'read', qty: 1, thans: 0 }, 'no opened bale: everything is bales');
});

test('cartLineRead: a quantity the complete bales cover is complete bales only', () => {
  assert.deepEqual(U.cartLineRead(hold('3'), 1), { kind: 'read', qty: 1, thans: 0 });
  assert.deepEqual(U.cartLineRead(hold('3'), 2), { kind: 'read', qty: 2, thans: 0 });
  assert.deepEqual(U.cartLineRead(hold('3'), '2'), { kind: 'read', qty: 2, thans: 0 }, 'a quantity written as text');
});

test('cartLineRead: between the complete bales and the packages, or above them, is asked', () => {
  assert.deepEqual(U.cartLineRead(hold('3'), 3), { kind: 'ask', qty: 3, thans: 0 });
  assert.deepEqual(U.cartLineRead(hold('3'), 9), { kind: 'ask', qty: 9, thans: 0 });
  assert.deepEqual(U.cartLineRead(hold('6'), 2), { kind: 'ask', qty: 2, thans: 0 }, 'more than a shade with no opened bale holds');
});

test('cartLineRead: nothing held is gone; rows with no bale number are bare', () => {
  assert.deepEqual(U.cartLineRead(hold('99'), 1), { kind: 'gone', qty: 0, thans: 0 });
  const bare = [{ rowIndex: 1, baleUid: 'X', packageNo: '', thanNo: '1', design: 'D9', shade: '1', warehouse: 'Kano', status: 'available' }];
  assert.deepEqual(U.cartLineRead(U.holdingOf(bare, 'Kano', 'D9', '1'), 1), { kind: 'bare', qty: 0, thans: 0 });
  assert.deepEqual(U.cartLineRead(null, 1), { kind: 'gone', qty: 0, thans: 0 }, 'no holding at all');
});

test('cartRead: the lines in the cart\'s order, the total of what was read, and what is asked or missing', () => {
  const r = U.cartRead(STOCK, 'Kano', [
    { design: 'D1', shade: '3', qty: 4, shadeName: ' Gray ' },
    { design: 'D1', shade: '6', qty: 1 },
    { design: 'D1', shade: '1', qty: 1, shadeName: 'White' },
    { design: 'D1', shade: '99', qty: 2 },
  ]);
  assert.deepEqual(r.lines, [
    { design: 'D1', shade: '3', shadeName: 'Gray', asked: 4, kind: 'read', qty: 2, thans: 6 },
    { design: 'D1', shade: '6', shadeName: '', asked: 1, kind: 'read', qty: 1, thans: 0 },
    { design: 'D1', shade: '1', shadeName: 'White', asked: 1, kind: 'read', qty: 0, thans: 3 },
    { design: 'D1', shade: '99', shadeName: '', asked: 2, kind: 'gone', qty: 0, thans: 0 },
  ]);
  assert.deepEqual(r.total, { bales: 3, thans: 9 });
  assert.equal(r.asks, 0);
  assert.equal(r.packages, 0);
  assert.equal(r.out, 1);
  assert.equal(r.plain, false);
});

test('cartRead: plain only when every line is complete bales, none asked, none missing', () => {
  const plain = U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '3', qty: 2 }, { design: 'D1', shade: '6', qty: 1 }]);
  assert.equal(plain.plain, true);
  assert.deepEqual(plain.total, { bales: 3, thans: 0 });

  assert.equal(U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '3', qty: 4 }]).plain, false, 'loose thans ride');
  const asked = U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '3', qty: 3 }, { design: 'D1', shade: '6', qty: 1 }]);
  assert.equal(asked.plain, false);
  assert.equal(asked.asks, 1);
  assert.equal(asked.packages, 3, 'the packages still to be chosen');
  assert.deepEqual(asked.total, { bales: 1, thans: 0 }, 'an asked line is not counted before it is chosen');
  assert.equal(U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '99', qty: 1 }]).plain, false, 'a missing line is said');
});

test('cartRead: a line with no design or no quantity is passed over; an empty cart is not plain', () => {
  const r = U.cartRead(STOCK, 'Kano', [{ design: '', shade: '3', qty: 2 }, { design: 'D1', shade: '3', qty: 0 }, null, { design: 'D1', shade: '6', qty: 1 }]);
  assert.equal(r.lines.length, 1);
  assert.equal(r.plain, true);
  const none = U.cartRead(STOCK, 'Kano', []);
  assert.deepEqual(none, { lines: [], total: { bales: 0, thans: 0 }, asks: 0, packages: 0, out: 0, plain: false });
  assert.equal(U.cartRead(STOCK, 'Kano', null).lines.length, 0);
});

test('cartRead: a no-shade line reads the bales with an empty shade cell (MIX-1), and the store is its own', () => {
  const mixed = [...bale(700, 'D7', '', 'Kano'), ...bale(701, 'D7', '', 'Kano', 5, 2)];
  const r = U.cartRead(mixed, 'Kano', [{ design: 'D7', shade: 'DEFAULT', qty: 2 }]);
  assert.deepEqual(r.lines, [{ design: 'D7', shade: '', shadeName: '', asked: 2, kind: 'read', qty: 1, thans: 3 }]);
  // Lagos holds one complete bale of D1 / 3: Kano's stock is not counted there.
  assert.deepEqual(U.cartRead(STOCK, 'Lagos', [{ design: 'D1', shade: '3', qty: 1 }]).total, { bales: 1, thans: 0 });
  assert.equal(U.cartRead(STOCK, 'Lagos', [{ design: 'D1', shade: '3', qty: 4 }]).asks, 1, 'four is more than Lagos holds: asked');
});

test('cartRead: a bale complete in the store is complete whatever the shade asked sees of it (judged on the whole bale)', () => {
  // One bale with two colours, every than on the shelf: complete under each of its shades.
  const two = [
    { rowIndex: 1, baleUid: 'A1', packageNo: '500', thanNo: '1', design: 'D5', shade: '1', warehouse: 'Kano', status: 'available', arrivalBatch: 'Dec26' },
    { rowIndex: 2, baleUid: 'A2', packageNo: '500', thanNo: '2', design: 'D5', shade: '2', warehouse: 'Kano', status: 'available', arrivalBatch: 'Dec26' },
  ];
  assert.deepEqual(U.cartRead(two, 'Kano', [{ design: 'D5', shade: '1', qty: 1 }]).total, { bales: 1, thans: 0 });
  // The same bale with one than sold: its remaining than is a loose than of its own shade.
  const opened = [two[0], { ...two[1], status: 'sold' }];
  assert.deepEqual(U.cartRead(opened, 'Kano', [{ design: 'D5', shade: '1', qty: 1 }]).total, { bales: 0, thans: 1 });
});

test('cartRead: a colour name that is not text is no name (as the door always read it)', () => {
  const r = U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '6', qty: 1, shadeName: 0 }, { design: 'D1', shade: '1', qty: 1, shadeName: null }]);
  assert.deepEqual(r.lines.map((l) => l.shadeName), ['', '']);
});

test('cartRead: one shade written two ways is ONE line, added up before it is read', () => {
  // The Supply Request keeps "3" and "3 " apart (two chips, two cart lines); a transfer reads them as one shade.
  const r = U.cartRead(STOCK, 'Kano', [
    { design: 'D1', shade: '3', qty: 2, shadeName: '' },
    { design: 'D1', shade: '6', qty: 1 },
    { design: 'd1', shade: ' 3 ', qty: 2, shadeName: 'Gray' },
  ]);
  assert.deepEqual(r.lines, [
    { design: 'D1', shade: '3', shadeName: 'Gray', asked: 4, kind: 'read', qty: 2, thans: 6 },
    { design: 'D1', shade: '6', shadeName: '', asked: 1, kind: 'read', qty: 1, thans: 0 },
  ], 'the first line keeps its place and its spelling, and takes the name the second one carried');
  assert.deepEqual(r.total, { bales: 3, thans: 6 }, 'read apart, each line would have been 2B: 4B where the store holds 2B + 6t');

  // Added up they may be more than the store holds: asked, never counted twice.
  const over = U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '3', qty: 4 }, { design: 'D1', shade: '3 ', qty: 1 }]);
  assert.deepEqual(over.lines.map((l) => [l.asked, l.kind]), [[5, 'ask']]);
  assert.equal(over.packages, 5);

  // The no-shade spellings are one shade too.
  const mixed = [...bale(700, 'D7', '', 'Kano'), ...bale(701, 'D7', '', 'Kano', 5, 2)];
  const m = U.cartRead(mixed, 'Kano', [{ design: 'D7', shade: 'DEFAULT', qty: 1 }, { design: 'D7', shade: '(NO-SHADE)', qty: 1 }]);
  assert.deepEqual(m.lines, [{ design: 'D7', shade: '', shadeName: '', asked: 2, kind: 'read', qty: 1, thans: 3 }]);

  // Two different shades stay two lines.
  assert.equal(U.cartRead(STOCK, 'Kano', [{ design: 'D1', shade: '3', qty: 1 }, { design: 'D1', shade: '03', qty: 1 }]).lines.length, 2);
});

test('cartRead: under a container view a line is read only when the view and the whole store read it the same', () => {
  // Shade 3 of D2: Jul26 holds 2 complete bales and an opened one (3 left); Dec26 holds 3 more complete bales.
  const two = [
    ...bale(5001, 'D2', '3', 'Kano', 5, 0, 'Jul26'), ...bale(5002, 'D2', '3', 'Kano', 5, 0, 'Jul26'), ...bale(5003, 'D2', '3', 'Kano', 5, 2, 'Jul26'),
    ...bale(6001, 'D2', '3', 'Kano', 5, 0, 'Dec26'), ...bale(6002, 'D2', '3', 'Kano', 5, 0, 'Dec26'), ...bale(6003, 'D2', '3', 'Kano', 5, 0, 'Dec26'),
    // Shade 6 lives in Jul26 only.
    ...bale(5010, 'D2', '6', 'Kano', 5, 0, 'Jul26'), ...bale(5011, 'D2', '6', 'Kano', 5, 1, 'Jul26'),
  ];
  const jul = two.filter((r) => r.arrivalBatch === 'Jul26');
  const roster = U.rosterOf(two);

  // No view: the whole store. "3" is covered by its 5 complete bales.
  assert.deepEqual(U.cartRead(two, 'Kano', [{ design: 'D2', shade: '3', qty: 3 }]).lines[0], { design: 'D2', shade: '3', shadeName: '', asked: 3, kind: 'read', qty: 3, thans: 0 });

  // The cart took "All (3)" of Jul26 (2B + 3t there): the store says 3B, the view says 2B + 3t. Asked, never guessed.
  const r = U.cartRead(two, 'Kano', [{ design: 'D2', shade: '3', qty: 3 }, { design: 'D2', shade: '6', qty: 2 }], { roster, view: jul });
  assert.deepEqual(r.lines, [
    { design: 'D2', shade: '3', shadeName: '', asked: 3, kind: 'ask', qty: 3, thans: 0 },
    { design: 'D2', shade: '6', shadeName: '', asked: 2, kind: 'read', qty: 1, thans: 4 }, // only in Jul26: both read it the same
  ]);
  assert.equal(r.packages, 3);
  assert.deepEqual(r.total, { bales: 1, thans: 4 });
  assert.equal(r.plain, false);

  // A quantity both read the same is read (2 complete bales either way).
  assert.deepEqual(U.cartRead(two, 'Kano', [{ design: 'D2', shade: '3', qty: 2 }], { roster, view: jul }).lines[0].kind, 'read');
  // A line the view does not hold at all (added before the filter was set) is asked, not read from elsewhere.
  const dec = two.filter((r) => r.arrivalBatch === 'Dec26');
  assert.deepEqual(U.cartRead(two, 'Kano', [{ design: 'D2', shade: '6', qty: 2 }], { roster, view: dec }).lines[0],
    { design: 'D2', shade: '6', shadeName: '', asked: 2, kind: 'ask', qty: 2, thans: 0 });
  // A line the whole store asks about is asked under any view too, with the same figures.
  assert.deepEqual(U.cartRead(two, 'Kano', [{ design: 'D2', shade: '3', qty: 7 }], { roster, view: jul }).lines[0],
    U.cartRead(two, 'Kano', [{ design: 'D2', shade: '3', qty: 7 }]).lines[0]);
  // A line the store does not hold stays gone: there is nothing to ask.
  assert.equal(U.cartRead(two, 'Kano', [{ design: 'D2', shade: '99', qty: 1 }], { roster, view: jul }).lines[0].kind, 'gone');
  // An empty view list is a view (a container with nothing in it), not "no view".
  assert.equal(U.cartRead(two, 'Kano', [{ design: 'D2', shade: '3', qty: 3 }], { roster, view: [] }).lines[0].kind, 'ask');
});

test('cartRead: lines of one shade that carry two colour names keep the FIRST name', () => {
  const r = U.cartRead(STOCK, 'Kano', [
    { design: 'D1', shade: '3', qty: 2, shadeName: 'Gray' },
    { design: 'D1', shade: '3 ', qty: 2, shadeName: 'Grey' },
  ]);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].shadeName, 'Gray');
});

test('cartRead: the view rule compares the KIND of the two readings, not only their figures', () => {
  // Jul26 holds 1 complete bale and 2 opened ones of shade 3; Dec26 holds 3 more complete bales.
  const rows = [
    ...bale(5001, 'D3', '3', 'Kano', 5, 0, 'Jul26'), ...bale(5002, 'D3', '3', 'Kano', 5, 2, 'Jul26'), ...bale(5003, 'D3', '3', 'Kano', 5, 3, 'Jul26'),
    ...bale(6001, 'D3', '3', 'Kano', 5, 0, 'Dec26'), ...bale(6002, 'D3', '3', 'Kano', 5, 0, 'Dec26'), ...bale(6003, 'D3', '3', 'Kano', 5, 0, 'Dec26'),
  ];
  const jul = rows.filter((r) => r.arrivalBatch === 'Jul26');
  // "2" of Jul26 is neither everything there (3 packages) nor covered by its 1 complete bale: the
  // view ASKS. The whole store covers 2 with its 4 complete bales and READS 2B. Same figures
  // (2, 0), different kind: it must be asked, never read as two complete bales of another container.
  assert.equal(U.cartRead(rows, 'Kano', [{ design: 'D3', shade: '3', qty: 2 }]).lines[0].kind, 'read');
  const line = U.cartRead(rows, 'Kano', [{ design: 'D3', shade: '3', qty: 2 }], { view: jul }).lines[0];
  assert.deepEqual(line, { design: 'D3', shade: '3', shadeName: '', asked: 2, kind: 'ask', qty: 2, thans: 0 });
});

test('cartRead: a line with only thans that have no bale number stays "bare" under a view that does not hold them', () => {
  // The store's only rows of the line carry no bale number, and sit in another container than the view.
  const bare = { rowIndex: 99001, baleUid: 'B-1', packageNo: '', thanNo: '1', design: 'D4', shade: '2', warehouse: 'Kano', status: 'available', arrivalBatch: 'Dec26' };
  const rows = [bare, ...bale(5001, 'D4', '9', 'Kano', 5, 0, 'Jul26')];
  const jul = rows.filter((r) => r.arrivalBatch === 'Jul26');
  assert.equal(U.cartRead(rows, 'Kano', [{ design: 'D4', shade: '2', qty: 1 }]).lines[0].kind, 'bare');
  const line = U.cartRead(rows, 'Kano', [{ design: 'D4', shade: '2', qty: 1 }], { view: jul }).lines[0];
  assert.equal(line.kind, 'bare', 'left out and named, never sent to a question with nothing to choose');
});
