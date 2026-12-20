'use strict';

/**
 * EDB-4 — the nightly return check (C2) after a sale entered on the wrong
 * bale was moved to the right one, and that sale was later reverted. The
 * revert names the number written on the decided sale (6147); its return row
 * is written under the number the sold than carries after the move (6148).
 * The `salemove` row of 6148 (`was 6147 @ <store>`) is what makes 6147 one of
 * 6148's numbers: here there is no `sale` history row of 6147 to lend that
 * number (the sale was logged before the bale history, or its row is gone),
 * so the Ref alone must carry it. Offline, pure.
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
const W = '6147'; // the bale the sale was entered on
const R = '6148'; // the bale that was really opened
/** A clock weeks after every row: no row is inside the recency window. */
const NOW = Date.parse('2027-02-28T12:00:00.000Z');

function mv(rowIndex, day, baleNo, kind, over = {}) {
  return {
    rowIndex, timestamp: `${day}T09:00:00.000Z`, movedOn: day, baleNo, design: '9043-B', shade: '9',
    container: 'Feb26', thans: 1, fromState: `available @ ${WH}`, toState: `sold @ ${WH}`,
    kind, ref: 'Buyer One', user: '777', current: false, ...over,
  };
}

const salemoves = (rowIndex, day) => [
  mv(rowIndex, day, R, 'salemove', { ref: refFor(W, '', [WH]), fromState: `sold @ ${WH}`, toState: `sold @ ${WH}` }),
  mv(rowIndex + 1, day, W, 'salemove', { ref: `sales to ${R} | 1t`, fromState: `available @ ${WH}`, toState: `available @ ${WH}` }),
];

const returned = (rowIndex, day, baleNo) => mv(rowIndex, day, baleNo, 'return', {
  fromState: `sold @ ${WH}`, toState: `available @ ${WH}`,
});

/** The decided sale names 6147; the approved revert's own items still name 6147. */
const resolved = (day) => [
  { requestId: 'S1', status: 'approved', resolvedAt: '2026-09-01T10:00:00.000Z', actionJSON: { action: 'sale_bundle', items: [{ packageNo: W }] } },
  { requestId: 'V1', status: 'approved', resolvedAt: `${day}T10:00:00.000Z`, actionJSON: { action: 'revert_sale_bundle', saleRefId: 'S1', items: [{ packageNo: W }] } },
];

test('C2: a moved sale reverted later, its return under 6148, the revert naming 6147, no sale row of 6147 on record: nothing is reported', () => {
  const movements = [
    mv(2, '2026-02-02', W, 'receive', { thans: 5, toState: `available @ ${WH}` }),
    mv(3, '2026-02-02', R, 'receive', { thans: 5, toState: `available @ ${WH}` }),
    ...salemoves(4, '2026-12-20'),
    returned(6, '2026-12-28', R),
  ];
  assert.ok(NOW - Date.parse('2026-12-28T09:00:00.000Z') > 7 * 86400000, 'the return row is well outside the recency window');
  assert.deepEqual(checkReturnsAreApproved({ movements, resolved: resolved('2026-12-28'), now: NOW }), []);
});

test('C2: the same return with no salemove row on record is reported (the Ref is what links the two numbers)', () => {
  const movements = [
    mv(2, '2026-02-02', W, 'receive', { thans: 5, toState: `available @ ${WH}` }),
    mv(3, '2026-02-02', R, 'receive', { thans: 5, toState: `available @ ${WH}` }),
    returned(6, '2026-12-28', R),
  ];
  const drift = checkReturnsAreApproved({ movements, resolved: resolved('2026-12-28'), now: NOW });
  assert.equal(drift.length, 1);
  assert.match(drift[0], new RegExp(`^Return of Bale ${R} `));
});
