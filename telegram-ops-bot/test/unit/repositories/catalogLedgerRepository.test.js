'use strict';

/**
 * FIX-CATLEDGER — the ledger row is complete whichever spelling the caller
 * uses. The approval executor hands the row over in camelCase and with no
 * id; before the fix every such row was written with no id, size,
 * recipient or date, and the bot (which reads only rows with an id) could
 * never read it back.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const repo = require('../../../src/repositories/catalogLedgerRepository');
const { toRow, mintId } = repo._internals;

test('the executor\'s own record (camelCase, no id) becomes a complete row', () => {
  const row = toRow({
    design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 2, action: 'supply',
    recipientType: 'customer', recipientName: 'First Buyer', status: 'active',
    dateOut: '2026-12-04T10:00:00.000Z', requestedBy: '4242', approvedBy: '777', approvalRequestId: 'R-1', notes: 'n',
  });
  assert.match(row[0], /^CLG-\d{8}-[0-9A-F]{8}$/, 'an id is minted');
  assert.deepEqual(row.slice(1, 15), ['7001', 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active',
    '2026-12-04T10:00:00.000Z', '', '4242', '777', 'R-1', 'n']);
  assert.ok(row[15], 'CreatedAt is stamped');
  assert.equal(row.length, repo.HEADERS.length);
});

test('a record in the sheet\'s own spelling is written exactly as before, and keeps its id', () => {
  const row = toRow({
    ledger_id: 'L-KEEP', design: '7001', catalog_size: 'Small', warehouse: 'Store One', quantity: 1, action: 'loan',
    recipient_type: 'marketer', recipient_name: 'Field One', status: 'returned', date_out: '2026-11-01',
    date_returned: '2026-11-20', requested_by: 'a', approved_by: 'b', approval_request_id: 'R-2', notes: '', created_at: '2026-11-01T08:00:00.000Z',
  });
  assert.deepEqual(row, ['L-KEEP', '7001', 'Small', 'Store One', 1, 'loan', 'marketer', 'Field One', 'returned',
    '2026-11-01', '2026-11-20', 'a', 'b', 'R-2', '', '2026-11-01T08:00:00.000Z', '']);
});

test('the sheet\'s spelling wins when both are given; an empty one falls back to the other', () => {
  const row = toRow({ design: 'D', catalog_size: 'Big', catalogSize: 'Small', recipient_name: '', recipientName: 'Named' });
  assert.equal(row[2], 'Big');
  assert.equal(row[7], 'Named');
});

test('ids do not repeat', () => {
  const ids = new Set(Array.from({ length: 500 }, () => mintId()));
  assert.equal(ids.size, 500);
});
