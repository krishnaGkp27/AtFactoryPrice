'use strict';

/**
 * CAT-L1 (05-Dec-2026) — what an approved 📦 Supply Catalog / 📋 Loan to
 * Marketer writes, against in-memory sheets: the row of design + size +
 * place + LOAD, the numbers and the ledger row (with its load) as ONE
 * write, and a request raised before loads served only when one load has
 * catalogues in the office.
 *
 * Every design, place and name below is made up.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt', 'Load'];
const LEDGER_H = ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt', 'Load'];

const sheets = createFakeSheets({ CatalogStock: [STOCK_H], CatalogLedger: [LEDGER_H] });
installFakeSheets(sheets);

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));
const handout = require(path.join(SRC, 'services/catalogueHandout'));

const DEC = '05-Dec-2026 · R-4F72A1C3';
const NOV = '20-Nov-2026 · R-99AA00BB';

let originals = null;
function mended() { if (originals) { Object.assign(sheetsClient, originals); originals = null; } }
function wrap(method, impl) {
  if (!originals) originals = {};
  if (!originals[method]) originals[method] = sheetsClient[method];
  const real = sheetsClient[method];
  sheetsClient[method] = (...args) => impl(real, ...args);
}
/** Stock rows: [design, size, place, inOffice, withCustomers, withMarketers, load]. */
function reset(stock, ledger = []) {
  mended();
  sheets._store.set('CatalogStock', [STOCK_H, ...stock.map(([d, s, p, i, c, m, l]) => [d, s, p, i + c + m, i, c, m, '', l || ''])]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger.map((r) => [...r])]);
  stockRepo.invalidateCache();
  ledgerRepo.invalidateCache();
}
/** [place, inOffice, withCustomers, withMarketers, load] per stock row. */
const stockCells = () => sheets._store.get('CatalogStock').slice(1).map((r) => [r[2], r[4], r[5], r[6], r[8]]);
const ledgerRows = () => sheets._store.get('CatalogLedger').slice(1);
const approve = (aj, requestId = 'REQ-OUT') => handout.apply({
  requestId, approvedBy: '777', requestedBy: '4242',
  aj: { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 2, recipientName: 'First Buyer', ...aj },
});

test('a supply from the load the person chose: only that load\'s row moves, and the ledger row carries the load (column Q)', async () => {
  reset([['7001', 'Big', 'Store One', 4, 0, 0, ''], ['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  let writes = 0;
  wrap('atomicWrite', (real, ops) => { writes += 1; return real(ops); });
  const res = await approve({ load: DEC });
  assert.deepEqual(res, { ok: true, note: '' });
  assert.equal(writes, 1, 'the numbers and the ledger row are ONE write');
  assert.deepEqual(stockCells(), [['Store One', 4, 0, 0, ''], ['Store One', 4, 2, 0, DEC]], 'two loads of one place are no doubled row');
  const [l] = ledgerRows();
  assert.match(l[0], /^CLG-\d{8}-[0-9A-F]{8}$/);
  assert.deepEqual([l[5], l[6], l[7], l[4], l[8], l[11], l[12], l[13], l[16]],
    ['supply', 'customer', 'First Buyer', 2, 'active', '4242', '777', 'REQ-OUT', DEC]);
});

test('earlier stock is a load of its own (\'\'): a loan from it leaves the named load alone', async () => {
  reset([['7001', 'Big', 'Store One', 4, 0, 0, ''], ['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  const res = await approve({ action: 'catalog_loan', recipientName: 'Field One', load: '', quantity: 3 });
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(stockCells(), [['Store One', 1, 0, 3, ''], ['Store One', 6, 0, 0, DEC]]);
  assert.deepEqual([ledgerRows()[0][5], ledgerRows()[0][6], ledgerRows()[0][16]], ['loan', 'marketer', '']);
});

test('the load\'s own count is the limit; a load that is not at that place is no stock', async () => {
  reset([['7001', 'Big', 'Store One', 9, 0, 0, ''], ['7001', 'Big', 'Store One', 1, 0, 0, DEC], ['7001', 'Big', 'Office Two', 5, 0, 0, NOV]]);
  assert.deepEqual(await approve({ load: DEC }), { ok: false, message: `Insufficient stock: only 1 available in load ${DEC}.` });
  assert.deepEqual(await approve({ load: NOV }), { ok: false, message: `No catalog stock found for 7001 Big at Store One in load ${NOV}.` });
  assert.equal(ledgerRows().length, 0, 'nothing written');
});

test('two rows of ONE load at one place are written by nobody, and the sentence names the load', async () => {
  reset([['7001', 'Big', 'Store One', 4, 0, 0, DEC], ['7001', 'Big', 'Store  One', 6, 0, 0, DEC], ['7001', 'Big', 'Store One', 6, 0, 0, '']]);
  const res = await approve({ load: DEC });
  assert.deepEqual(res, { ok: false, message: `Nothing was changed: the CatalogStock sheet holds 7001 Big at Store One, load ${DEC}, in 2 rows (rows 2 and 3). Make them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.` });
  assert.equal(ledgerRows().length, 0);
});

test('a request raised BEFORE loads (no `load`): served from the only load with catalogues in the office', async () => {
  // Earlier stock is empty in the office; the December load has some: that one, and the reply says so.
  reset([['7001', 'Big', 'Store One', 0, 3, 0, ''], ['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  const res = await approve({});
  assert.deepEqual(res, { ok: true, note: `ℹ️ Taken from load ${DEC}, the only load with catalogues in the office.` });
  assert.deepEqual(stockCells(), [['Store One', 0, 3, 0, ''], ['Store One', 4, 2, 0, DEC]]);
  assert.equal(ledgerRows()[0][16], DEC);

  // Only earlier stock: as before loads, and nothing extra is said.
  reset([['7001', 'Big', 'Store One', 6, 0, 0, '']]);
  assert.deepEqual(await approve({}), { ok: true, note: '' });
  assert.deepEqual(stockCells(), [['Store One', 4, 2, 0, '']]);
});

test('a request raised before loads, with TWO loads holding catalogues in the office: refused, nothing written, the request waits', async () => {
  reset([['7001', 'Big', 'Store One', 4, 0, 0, ''], ['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  let writes = 0;
  wrap('atomicWrite', (real, ops) => { writes += 1; return real(ops); });
  const res = await approve({});
  assert.deepEqual(res, { ok: false, message: 'Nothing was changed: 7001 Big at Store One is now held in 2 loads with catalogues in the office, and this request was raised before loads, so it does not say which. Reject it and raise it again to choose the load.' });
  assert.equal(writes, 0);
  // Nothing in the office anywhere: the count says so.
  reset([['7001', 'Big', 'Store One', 0, 4, 0, ''], ['7001', 'Big', 'Store One', 0, 6, 0, DEC]]);
  assert.deepEqual(await approve({}), { ok: false, message: 'Insufficient stock: only 0 available.' });
});

test('a sheet that cannot be read is not "no stock": nothing is written and the request waits', async () => {
  reset([['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  wrap('readRange', async (real, name, range, ...rest) => {
    if (name === 'CatalogLedger' && /^A2/.test(range)) throw new Error('quota');
    return real(name, range, ...rest);
  });
  const res = await approve({ load: DEC });
  mended();
  assert.deepEqual(res, { ok: false, message: 'Nothing was changed: the catalogue ledger could not be read right now (quota). Tap ✅ Approve again in a minute, from 🛂 Approvals.' });
  assert.deepEqual(stockCells(), [['Store One', 6, 0, 0, DEC]]);
});

test('Google refuses the write: nothing was written, and the reply says so', async () => {
  reset([['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  wrap('atomicWrite', async () => { throw Object.assign(new Error('Google Sheets is rate-limiting writes right now'), { code: 'SHEETS_QUOTA' }); });
  const res = await approve({ load: DEC });
  mended();
  assert.deepEqual(res, { ok: false, message: 'Nothing was changed (Google Sheets is rate-limiting writes right now). Tap ✅ Approve again in a minute, from 🛂 Approvals.' });
  assert.deepEqual(stockCells(), [['Store One', 6, 0, 0, DEC]]);
  assert.equal(ledgerRows().length, 0);
});

test('an unclear answer: the ledger is read back; a write that landed is success, and the next tap writes nothing again', async () => {
  reset([['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  wrap('atomicWrite', async (real, ops) => { await real(ops); throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
  const res = await approve({ load: DEC });
  mended();
  assert.deepEqual(res, { ok: true, note: '' });
  assert.deepEqual(stockCells(), [['Store One', 4, 2, 0, DEC]]);

  // The request stayed open (the reply was lost): a second ✅ Approve finds the ledger row and writes nothing.
  const again = await approve({ load: DEC });
  assert.deepEqual(again, { ok: true, note: 'ℹ️ This hand-out was saved by an earlier approval. This tap closed the request and wrote nothing again.' });
  assert.deepEqual(stockCells(), [['Store One', 4, 2, 0, DEC]]);
  assert.equal(ledgerRows().length, 1);
});

test('an unclear answer that did not land: nothing is claimed; the ledger read back failing stops it as well', async () => {
  reset([['7001', 'Big', 'Store One', 6, 0, 0, DEC]]);
  wrap('atomicWrite', async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); });
  const res = await approve({ load: DEC });
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing is changed as far as the sheets show right now \(socket hang up\)\. Wait a minute, then tap ✅ Approve again/);

  wrap('readRange', async (real, name, range, ...rest) => {
    if (name === 'CatalogLedger' && /^A2/.test(range)) throw new Error('quota');
    return real(name, range, ...rest);
  });
  // The first read succeeds (cached), the read back after the failed write does not.
  let reads = 0;
  ledgerRepo.invalidateCache();
  const realStrict = ledgerRepo.getAllStrict;
  ledgerRepo.getAllStrict = async () => { reads += 1; if (reads === 1) return []; return realStrict(); };
  const unclear = await approve({ load: DEC });
  ledgerRepo.getAllStrict = realStrict;
  mended();
  assert.equal(unclear.ok, false);
  assert.match(unclear.message, /^The hand-out was sent to the sheets, the answer was not clear, and the ledger could not be read back to see \(quota\)\./);
  assert.deepEqual(stockCells(), [['Store One', 6, 0, 0, DEC]]);
});

test('the plan is pure and never chooses between two loads', () => {
  const stock = [
    { rowIndex: 2, design: '7001', catalog_size: 'Big', warehouse: 'Store One', load: '', in_office_qty: 3 },
    { rowIndex: 3, design: '7001', catalog_size: 'Big', warehouse: 'Store One', load: DEC, in_office_qty: 3 },
  ];
  const aj = { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 1, recipientName: 'First Buyer' };
  assert.equal(handout.plan(aj, stock).ok, false);
  assert.equal(handout.plan({ ...aj, load: DEC }, stock).row.rowIndex, 3);
  assert.equal(handout.plan({ ...aj, load: '' }, stock).row.rowIndex, 2);
  assert.equal(handout.plan({ ...aj, load: null }, stock).ok, false, 'a null load is no load: the request names none');
});

test('a request with no quantity or no recipient is never served (a missing quantity used to count as 1, for nobody)', () => {
  const stock = [{ rowIndex: 2, design: '7001', catalog_size: 'Big', warehouse: 'Store One', load: '', in_office_qty: 3 }];
  const base = { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', load: '', quantity: 1, recipientName: 'First Buyer' };
  assert.equal(handout.plan(base, stock).ok, true);
  for (const quantity of [undefined, null, '', 0, -1, 1.5, 'two']) {
    const out = handout.plan({ ...base, quantity }, stock);
    assert.equal(out.ok, false, `quantity ${JSON.stringify(quantity)}`);
    assert.match(out.message, /names no quantity\. Reject it and raise it again\./);
  }
  assert.equal(handout.plan({ ...base, quantity: '2' }, stock).qty, 2, 'a whole number written as text is that number');
  for (const recipientName of [undefined, '', '   ']) {
    const out = handout.plan({ ...base, recipientName }, stock);
    assert.equal(out.ok, false);
    assert.match(out.message, /names no customer\. Reject it and raise it again\./);
  }
  assert.match(handout.plan({ ...base, action: 'catalog_loan', recipientName: '' }, stock).message, /names no marketer\./);
});
