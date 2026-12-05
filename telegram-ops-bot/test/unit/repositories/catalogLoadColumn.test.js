'use strict';

/**
 * CAT-L1 (05-Dec-2026) — the two new LAST columns: CatalogStock I `Load`
 * and CatalogLedger Q `Load`. A live sheet gains the header cell and
 * nothing else: no data row is touched, no named header cell is rewritten.
 * A row written before the column existed reads as earlier stock.
 *
 * Every design, place and name below is made up.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

const fake = createFakeSheets({});
installFakeSheets(fake);
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const schemaMapper = require(path.join(SRC, 'services/schemaMapper'));
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));

const OLD_STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'];
const OLD_LEDGER_H = ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt'];

test('the column lists: the old ones unchanged, `Load` added last (I and Q)', () => {
  assert.deepEqual(stockRepo.HEADERS, [...OLD_STOCK_H, 'Load']);
  assert.deepEqual(ledgerRepo.HEADERS, [...OLD_LEDGER_H, 'Load']);
});

/** schemaMapper.initialize() with one sheet present, recording the header writes it makes. */
async function healWith(sheetName, headerRow) {
  const writes = [];
  const real = { readRange: sheets.readRange, updateRange: sheets.updateRange, getSheetNames: sheets.getSheetNames, appendRows: sheets.appendRows, addSheet: sheets.addSheet };
  sheets.getSheetNames = async () => [sheetName];
  sheets.readRange = async (name, range) => (name === sheetName && /1$/.test(range) ? [headerRow] : []);
  sheets.updateRange = async (name, range, values) => { writes.push({ name, range, values }); };
  sheets.appendRows = async () => {};
  sheets.addSheet = async () => {};
  try { await schemaMapper.initialize(); } finally { Object.assign(sheets, real); }
  return writes.filter((w) => w.name === sheetName);
}

test('the boot heal names I1 on a live CatalogStock and Q1 on a live CatalogLedger, and writes nothing else there', async () => {
  assert.deepEqual(await healWith('CatalogStock', OLD_STOCK_H), [{ name: 'CatalogStock', range: 'I1:I1', values: [['Load']] }]);
  assert.deepEqual(await healWith('CatalogLedger', OLD_LEDGER_H), [{ name: 'CatalogLedger', range: 'Q1:Q1', values: [['Load']] }]);
  assert.deepEqual(await healWith('CatalogStock', [...OLD_STOCK_H, 'Load']), [], 'a sheet already at full width is left alone');
});

test('the repositories WIDEN the header too: only the missing cell, never the named ones, no data row', async () => {
  const stockRow = ['7001', 'Big', 'Store One', 3, 3, 0, 0, '2026-10-01T09:00:00.000Z'];
  // A header a person renamed (`Size` for `CatalogSize`) keeps that name.
  fake._store.set('CatalogStock', [['Design', 'Size', ...OLD_STOCK_H.slice(2)], stockRow.slice()]);
  fake._store.set('CatalogLedger', [OLD_LEDGER_H.slice(), ['L1', '7001', 'Big', 'Store One', 1, 'supply', 'customer', 'First Buyer', 'active', '', '', '', '', 'R-1', '', '']]);
  const writes = [];
  const realUpdate = sheets.updateRange;
  sheets.updateRange = async (name, range, values) => { writes.push({ name, range, values }); return realUpdate(name, range, values); };
  try {
    stockRepo.invalidateCache();
    ledgerRepo.invalidateCache();
    const [s] = await stockRepo.getAllStrict();
    const [l] = await ledgerRepo.getAllStrict();
    assert.equal(s.load, '', 'a row written before column I is earlier stock');
    assert.equal(l.load, '', 'a ledger row written before column Q is earlier stock');
  } finally { sheets.updateRange = realUpdate; }
  assert.deepEqual(writes.map((w) => [w.name, w.range, w.values[0]]), [['CatalogStock', 'I1:I1', ['Load']], ['CatalogLedger', 'Q1:Q1', ['Load']]]);
  assert.deepEqual(fake._store.get('CatalogStock')[0].slice(0, 2), ['Design', 'Size'], 'the renamed cell is not rewritten');
  assert.deepEqual(fake._store.get('CatalogStock')[1], stockRow, 'no data row is touched');
});

test('a load is read from column I and written there; the place-wide reading takes every load, the sum of a size is the sum of its loads', async () => {
  const DEC = '05-Dec-2026 · R-4F72A1C3';
  fake._store.set('CatalogStock', [[...OLD_STOCK_H, 'Load'],
    ['7001', 'Big', 'Store One', 4, 4, 0, 0, '', ''],
    ['7001', 'Big', 'store one', 6, 6, 0, 0, '', DEC],
    ['7001', 'Small', 'Store One', 2, 2, 0, 0, '', DEC],
    ['7001', 'Big', 'Office Two', 9, 9, 0, 0, '', ''],
  ]);
  stockRepo.invalidateCache();
  assert.equal((await stockRepo.find('7001', 'Big', 'Store One', DEC)).in_office_qty, 6);
  assert.equal((await stockRepo.find('7001', 'Big', 'Store One', '')).in_office_qty, 4);
  assert.deepEqual((await stockRepo.findAllFresh('7001', 'Big', 'Store One', DEC)).map((r) => r.rowIndex), [3]);
  assert.deepEqual((await stockRepo.findAtPlaceFresh('7001', 'Big', 'Store One')).map((r) => [r.rowIndex, r.load]), [[2, ''], [3, DEC]]);
  await assert.rejects(() => stockRepo.findAllFresh('7001', 'Big', 'Store One'), /load/, 'a writer always names the load');
  // Before: the last row's number replaced the first (`sizes[size] = …`).
  assert.deepEqual(await stockRepo.getDesignsWithStock('Store One'), [{ design: '7001', sizes: { Big: 10, Small: 2 } }]);
  assert.equal(stockRepo._internals.toRow({ design: '7001', catalog_size: 'Big', warehouse: 'Store One', load: DEC })[8], DEC);
  assert.equal(ledgerRepo._internals.toRow({ design: '7001', load: DEC })[16], DEC);
});
