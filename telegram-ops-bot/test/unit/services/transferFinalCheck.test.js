'use strict';

/**
 * TRF-26 — the final narrow check: a complete bale with nothing left in the
 * store is "gone" (never "no longer complete": its thans cannot be sent as
 * loose thans), the words for it, and the spelling rule of an ordinary load.
 * Made-up names and numbers; no credentials, no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../../../src/services/transferUnits');

let seq = 1;
const row = (packageNo, thanNo, o = {}) => ({
  rowIndex: seq++, packageNo: String(packageNo), thanNo: String(thanNo), design: o.design || '9031-C', shade: o.shade || '3',
  status: o.status || 'available', warehouse: o.wh || 'Store A', arrivalBatch: o.c || 'Dec26', baleUid: `U-${packageNo}-${thanNo}`, yards: 30,
});
const AJ = { from: 'Store A', to: 'Store B', lines: [{ design: '9031-C', shade: '3', qty: 3 }] };
const picks = (...ns) => ({ v: 2, lines: [{ b: ns.map((n) => ({ n: String(n), c: 'Dec26' })), t: [] }] });

test('a picked complete bale with no than left in the store is gone; one with some left is no longer complete', () => {
  const inv = [
    row(8801, 1), row(8801, 2),
    row(8802, 1, { status: 'sold' }), row(8802, 2, { status: 'sold' }),          // sold whole
    row(8803, 1, { status: 'sold' }), row(8803, 2),                              // one than sold
    row(8804, 1, { wh: 'Store C' }), row(8804, 2, { wh: 'Store C' }),            // moved to another store
  ];
  const plan = U.resolvePicks(inv, AJ, picks(8801, 8802, 8803, 8804));
  const why = Object.fromEntries(plan.dropped.map((d) => [d.n, d.why]));
  assert.deepEqual(why, { 8802: 'gone', 8803: 'no longer complete', 8804: 'gone' });
  assert.deepEqual(plan.lines[0].complete.map((b) => b.n), ['8801']);
});

test('the words for a bale that is gone never advise sending it again', () => {
  const done = U.leftOutBales([{ n: '8802', why: 'gone' }], { moment: 'done' });
  assert.deepEqual(done, ['🚫 not recorded: 8802 (gone). It is not on this transfer and no longer in the store\'s stock: take it off the truck.']);
  const two = U.leftOutBales([{ n: '8802', why: 'gone' }, { n: '8804', why: 'gone' }], { moment: 'review' });
  assert.deepEqual(two, ['🚫 not recorded: 8802, 8804 (gone). They are not on this transfer and no longer in the store\'s stock: take them off the truck.']);
  // The other reasons keep their words.
  assert.match(U.leftOutBales([{ n: '8803', why: 'no longer complete' }], { moment: 'done' })[0], /send its thans in a new transfer as loose thans\.$/);
  assert.equal(U.leftOutBales([{ n: '8802', why: 'gone' }], { moment: 'refused' })[0], '🚫 not recorded: 8802 (gone).');
});

test('plainSpelling: every row of each complete bale carries the text the record names it by', () => {
  const same = { lines: [{ complete: [{ n: '746', rows: [{ packageNo: '746' }, { packageNo: ' 746 ' }] }] }] };
  const mixed = { lines: [{ complete: [{ n: '746', rows: [{ packageNo: '0746' }, { packageNo: '746' }] }] }] };
  const cased = { lines: [{ complete: [{ n: 'p7', rows: [{ packageNo: 'P7' }] }] }] };
  assert.equal(U.plainSpelling(same), true);
  assert.equal(U.plainSpelling(mixed), false);
  assert.equal(U.plainSpelling(cased), true, 'the old receipt compares without letter case');
  assert.equal(U.plainSpelling({ lines: [{ complete: [] }] }), true);
});
