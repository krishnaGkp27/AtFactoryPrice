'use strict';

/**
 * FIX-CATSTOCK (04-Dec-2026) — the CatalogStock row writer reads both
 * spellings. 🗂 Manage Catalog Stock hands a new row over in camelCase; the
 * writer read snake_case only, so a new design + size + place was saved with
 * NO size and ZERO quantity while the admin was told "Added: 5".
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const repo = require('../../../src/repositories/catalogStockRepository');
const { toRow } = repo._internals;

test('the admin tool\'s own spelling (camelCase) is written whole: size and quantities', () => {
  const row = toRow({ design: '77019', catalogSize: 'Big', warehouse: 'Store One', totalQty: 5, inOfficeQty: 5, withCustomersQty: 0, withMarketersQty: 0, updatedAt: 'T' });
  assert.deepEqual(row, ['77019', 'Big', 'Store One', 5, 5, 0, 0, 'T', ''], 'no load given: earlier stock (CAT-L1)');
});

test('the sheet\'s own spelling (snake_case) is written exactly as before', () => {
  const row = toRow({ design: '77019', catalog_size: 'Small', warehouse: 'Store One', in_office_qty: 2, with_customers_qty: 3, with_marketers_qty: 1, updated_at: 'T' });
  assert.deepEqual(row, ['77019', 'Small', 'Store One', 6, 2, 3, 1, 'T', '']);
});

test('the total is always the three numbers added up, never a number handed in', () => {
  assert.equal(toRow({ design: 'X', catalogSize: 'Big', warehouse: 'W', totalQty: 99, inOfficeQty: 1, withCustomersQty: 2, withMarketersQty: 3 })[3], 6);
  assert.equal(toRow({ design: 'X', catalog_size: 'Big', warehouse: 'W', in_office_qty: 0, with_customers_qty: 0, with_marketers_qty: 0 })[3], 0, 'a real zero stays zero');
});

test('when both spellings are given, the sheet\'s own wins', () => {
  assert.equal(toRow({ design: 'X', catalog_size: 'Small', catalogSize: 'Big', warehouse: 'W', in_office_qty: 4, inOfficeQty: 9 })[1], 'Small');
  assert.equal(toRow({ design: 'X', catalog_size: 'Small', catalogSize: 'Big', warehouse: 'W', in_office_qty: 4, inOfficeQty: 9 })[4], 4);
});

test('the listing script names only the rows the fault left behind', () => {
  const { unsaved } = require('../../../scripts/list-unsaved-catalog-stock');
  const rows = [
    ['7001', 'Big', 'Store One', 5, 5, 0, 0, '2026-10-01T09:00:00.000Z'], // a real row
    ['7001', '', 'Store One', 0, 0, 0, 0, '2026-10-02T09:00:00.000Z'], // left behind
    ['7002', '', 'Office Two', '0', '', '0', 0, ''], // left behind (cells as the sheet returns them)
    ['7003', '', 'Store One', 2, 2, 0, 0, ''], // no size but something on it: not listed here
    ['7004', 'Small', 'Store One', 0, 0, 0, 0, ''], // a size and nothing left: a real catalogue
    ['', '', '', '', '', '', '', ''],
  ];
  assert.deepEqual(unsaved(rows), [
    { rowIndex: 3, design: '7001', place: 'Store One', day: '2026-10-02' },
    { rowIndex: 4, design: '7002', place: 'Office Two', day: '' },
  ]);
});
