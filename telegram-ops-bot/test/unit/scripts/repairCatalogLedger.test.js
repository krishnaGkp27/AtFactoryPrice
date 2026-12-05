'use strict';

/**
 * FIX-CATLEDGER — the one-off that fills in the CatalogLedger rows written
 * without their id, size, recipient and date: which request a blank row is
 * matched to, and which cells are written. Made-up names and numbers.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { planRepair, writesFor, MATCH_WINDOW_MS } = require('../../../scripts/repair-catalog-ledger');

/** A raw ledger row (A..P) as the bot wrote it before the fix. */
const blank = (design, place, qty, action, createdAt) => ['', design, '', place, qty, action, '', '', 'active', '', '', '', '', '', '', createdAt];
const req = (id, aj, resolvedAt, status = 'approved') => ({
  requestId: id, user: '4242', status, createdAt: resolvedAt, resolvedAt, approver: 'Admin One',
  actionJSON: { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 2, recipientName: 'First Buyer', ...aj },
});
let n = 0;
const mintId = () => `CLG-TEST-${++n}`;

test('a blank row takes the request approved at the same moment: same design, place, quantity and kind', () => {
  n = 0;
  const { fill, unmatched } = planRepair({
    mintId,
    ledgerRows: [blank('7001', 'Store One', 2, 'supply', '2026-07-15T10:00:01.000Z')],
    decided: [req('R-1', {}, '2026-07-15T10:00:03.000Z')],
  });
  assert.deepEqual(unmatched, []);
  assert.equal(fill.length, 1);
  assert.equal(fill[0].rowIndex, 2);
  assert.deepEqual(fill[0].cells, {
    ledger_id: 'CLG-TEST-1', catalog_size: 'Big', recipient_type: 'customer', recipient_name: 'First Buyer',
    date_out: '2026-07-15T10:00:03.000Z', requested_by: '4242', approved_by: 'Admin One', approval_request_id: 'R-1',
  });
  assert.deepEqual(writesFor(fill[0]), [
    { range: 'A2', values: [['CLG-TEST-1']] },
    { range: 'C2', values: [['Big']] },
    { range: 'G2:H2', values: [['customer', 'First Buyer']] },
    { range: 'J2', values: [['2026-07-15T10:00:03.000Z']] },
    { range: 'L2:N2', values: [['4242', 'Admin One', 'R-1']] },
  ], 'design, place, quantity, action, status, notes and CreatedAt are never written');
});

test('a loan fills in a marketer; a request is used for one row only; two rows of the same shape each take the nearer request', () => {
  n = 0;
  const { fill, unmatched } = planRepair({
    mintId,
    ledgerRows: [
      blank('7001', 'Store One', 1, 'supply', '2026-07-15T10:00:00.000Z'),
      blank('7001', 'Store One', 1, 'supply', '2026-07-15T10:02:00.000Z'),
      blank('7001', 'Office Two', 1, 'loan', '2026-08-01T09:00:00.000Z'),
    ],
    decided: [
      req('R-B', { quantity: 1, recipientName: 'Second Buyer' }, '2026-07-15T10:02:02.000Z'),
      req('R-A', { quantity: 1, recipientName: 'First Buyer' }, '2026-07-15T10:00:02.000Z'),
      req('R-L', { action: 'catalog_loan', warehouse: 'Office Two', quantity: 1, recipientName: 'Field One' }, '2026-08-01T09:00:01.000Z'),
    ],
  });
  assert.deepEqual(unmatched, []);
  assert.deepEqual(fill.map((f) => [f.rowIndex, f.cells.recipient_type, f.cells.recipient_name, f.cells.approval_request_id]), [
    [2, 'customer', 'First Buyer', 'R-A'],
    [3, 'customer', 'Second Buyer', 'R-B'],
    [4, 'marketer', 'Field One', 'R-L'],
  ]);
});

test('a row that already has an id is never touched, and its request is not offered to a blank row', () => {
  n = 0;
  const good = ['CLG-1', '7001', 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active', '2026-07-15', '', '4242', '777', 'R-1', '', '2026-07-15T10:00:00.000Z'];
  const { fill, unmatched } = planRepair({
    mintId,
    ledgerRows: [good, blank('7001', 'Store One', 2, 'supply', '2026-07-15T10:00:01.000Z')],
    decided: [req('R-1', {}, '2026-07-15T10:00:02.000Z')],
  });
  assert.deepEqual(fill, []);
  assert.equal(unmatched.length, 1);
  assert.equal(unmatched[0].rowIndex, 3);
  assert.match(unmatched[0].why, /no approved request fits/);
});

test('no match is forced: a request outside five minutes, a rejected one, another quantity or place are all left for a person to look at', () => {
  n = 0;
  const at = '2026-07-15T10:00:00.000Z';
  const late = new Date(Date.parse(at) + MATCH_WINDOW_MS + 1000).toISOString();
  const { fill, unmatched } = planRepair({
    mintId,
    ledgerRows: [
      blank('7001', 'Store One', 2, 'supply', at),
      blank('7002', 'Store One', 1, 'supply', at),
      blank('7003', 'Store One', 1, 'return', at),
      blank('7004', 'Store One', 1, 'supply', ''),
      ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''], // an empty line is not a row
    ],
    decided: [
      req('R-LATE', {}, late),
      req('R-REJ', { design: '7002', quantity: 1 }, at, 'rejected'),
      req('R-QTY', { design: '7002', quantity: 3 }, at),
      req('R-PLACE', { design: '7002', quantity: 1, warehouse: 'Office Two' }, at),
      req('R-NODATE', { design: '7004', quantity: 1 }, at),
    ],
  });
  assert.deepEqual(fill, []);
  assert.deepEqual(unmatched.map((u) => u.rowIndex), [2, 3, 4, 5]);
  assert.match(unmatched[0].why, /1 approved request\(s\) fit the design, place and quantity, but none was approved within five minutes/);
  assert.match(unmatched[1].why, /no approved request fits the design, place and quantity/);
  assert.match(unmatched[2].why, /the action is "return", not a supply or a loan/);
  assert.match(unmatched[3].why, /none was approved within five minutes/, 'a row with no CreatedAt cannot be placed in time');
});

test('nothing to do on an empty or healthy sheet', () => {
  assert.deepEqual(planRepair({ ledgerRows: [], decided: [], mintId }), { fill: [], unmatched: [] });
  assert.deepEqual(planRepair({ ledgerRows: null, decided: null, mintId }), { fill: [], unmatched: [] });
});
