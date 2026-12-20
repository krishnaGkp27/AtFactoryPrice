'use strict';

/**
 * EDB-4 — the nightly checks after a sale entered on the wrong bale was moved
 * to the right one (`salemove` history rows). Pinned here: C2 (every return
 * row has an approved return) takes the old number of the row written for
 * the bale that took the sales as one of that bale's numbers, as it does for
 * a `renumber` row; the row written for the old bale names no alias.
 */

process.env.ADMIN_IDS = '777';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const sentinel = require(path.join(SRC, 'services/consistencySentinel'));
const { refFor } = require(path.join(SRC, 'services/baleRenumber'));

const { checkReturnsAreApproved } = sentinel._internals;

const WH = 'Kano office';
const W = '6147'; // the bale the sales were entered on
const R = '6148'; // the bale that was really opened
/** A fixed clock, well after every row: no row is "too fresh to judge". */
const NOW = Date.parse('2027-01-31T12:00:00.000Z');

/** One history row as baleMovementsRepository reads it. */
function mv(rowIndex, day, baleNo, kind, over = {}) {
  return {
    rowIndex, timestamp: `${day}T09:00:00.000Z`, movedOn: day, baleNo, design: '9043-B', shade: '9',
    container: 'Feb26', thans: 1, fromState: `available @ ${WH}`, toState: `sold @ ${WH}`,
    kind, ref: 'Buyer One', user: '777', current: false, ...over,
  };
}

/** The two rows one approved move writes. */
const salemoves = (rowIndex, day, n = 1) => [
  mv(rowIndex, day, R, 'salemove', { ref: refFor(W, '', [WH]), fromState: `sold @ ${WH}`, toState: `sold @ ${WH}`, thans: n }),
  mv(rowIndex + 1, day, W, 'salemove', { ref: `sales to ${R} | ${n}t`, fromState: `available @ ${WH}`, toState: `available @ ${WH}`, thans: n }),
];

/** A return row, as the revert writes it. */
const returned = (rowIndex, day, baleNo) => mv(rowIndex, day, baleNo, 'return', {
  fromState: `sold @ ${WH}`, toState: `available @ ${WH}`,
});

/** An approved sale and its approved revert, both naming `pkg`. */
const revertOf = (pkg, day) => [
  { requestId: 'S1', status: 'approved', resolvedAt: '2026-09-01T10:00:00.000Z', actionJSON: { action: 'sale_bundle', items: [{ packageNo: pkg }] } },
  { requestId: 'V1', status: 'approved', resolvedAt: `${day}T10:00:00.000Z`, actionJSON: { action: 'revert_sale_bundle', saleRefId: 'S1' } },
];

/* ── C2 ── */
test('C2: a revert of a moved sale names the old number and its return is written under the new one: clean', () => {
  // Sold on 6147 in September, moved to 6148 in December, reverted after the
  // move: the sale request names 6147, the return row reads 6148.
  const movements = [mv(2, '2026-09-01', W, 'sale'), ...salemoves(3, '2026-12-20'), returned(5, '2026-12-21', R)];
  assert.deepEqual(checkReturnsAreApproved({ movements, resolved: revertOf(W, '2026-12-21'), now: NOW }), []);
  // Without the salemove row the old number is no alias: the same return is
  // flagged (what the check did before EDB-4).
  const without = movements.filter((m) => m.kind !== 'salemove');
  const drift = checkReturnsAreApproved({ movements: without, resolved: revertOf(W, '2026-12-21'), now: NOW });
  assert.equal(drift.length, 1);
  assert.match(drift[0], new RegExp(`Return of Bale ${R}`));
});

test('C2: a return logged on 6147 BEFORE the move reads as 6148 and is still matched by its own request', () => {
  const movements = [mv(2, '2026-09-01', W, 'sale'), returned(3, '2026-09-05', W), ...salemoves(4, '2026-12-20')];
  assert.deepEqual(checkReturnsAreApproved({ movements, resolved: revertOf(W, '2026-09-05'), now: NOW }), []);
});

test('C2: the row written for the old bale (`sales to …`) gives it no alias', () => {
  // A later return under 6147 matched by nothing but a request naming 6148
  // stays flagged: 6148 is not one of 6147's numbers.
  const movements = [mv(2, '2026-09-01', W, 'sale'), ...salemoves(3, '2026-12-20'), returned(5, '2026-12-22', W)];
  const drift = checkReturnsAreApproved({ movements, resolved: revertOf(R, '2026-12-22'), now: NOW });
  assert.equal(drift.length, 1);
  assert.match(drift[0], new RegExp(`Return of Bale ${W}`));
});

test('C2: an unapproved return under 6148 after the move is still flagged', () => {
  const movements = [mv(2, '2026-09-01', W, 'sale'), ...salemoves(3, '2026-12-20'), returned(5, '2026-12-21', R)];
  const drift = checkReturnsAreApproved({ movements, resolved: [], now: NOW });
  assert.equal(drift.length, 1);
});
