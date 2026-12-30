'use strict';

/** RET-9 — the id of a stock row, and the stand-in of a row that has none. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { uidOf, isRow } = require('../../../src/utils/rowId');

test('a stand-in is no id; it names the row at that place, whatever id that row got since', () => {
  assert.deepEqual(['BAL-8801-20260701-AB12', ' U1 ', 'BAL-LEGACY-7', '', null, undefined].map(uidOf), ['BAL-8801-20260701-AB12', 'U1', '', '', '', '']);
  const row = { rowIndex: 7, baleUid: 'BAL-8801-20261230-CD34' };
  assert.equal(isRow(row, 'BAL-8801-20261230-CD34'), true);
  assert.equal(isRow(row, 'BAL-LEGACY-7'), true, 'it had none when the request was raised');
  assert.equal(isRow({ rowIndex: 7, baleUid: 'BAL-LEGACY-7' }, 'BAL-LEGACY-7'), true);
  for (const id of ['BAL-LEGACY-70', 'BAL-LEGACY-8', 'U9', '', undefined]) assert.equal(isRow(row, id), false, String(id));
});
