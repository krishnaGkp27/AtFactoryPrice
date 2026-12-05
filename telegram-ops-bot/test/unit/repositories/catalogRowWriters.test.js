'use strict';
/**
 * CAT-F2 (05-Dec-2026) — the CatalogStock and CatalogLedger writers take the
 * field names their callers pass. Before this the two `toRow` functions read
 * snake_case only, while their only callers pass camelCase:
 *   - ➕ Add Catalog Stock wrote a NEW row with a blank size and zero
 *     quantities, which `find()` could never match again;
 *   - an approved catalogue supply / loan wrote a ledger row with no
 *     LedgerId (and blank size, recipient, dates, approvers), which `getAll()`
 *     drops — invisible to the tracker and impossible to return.
 * Runs the REAL repositories on fake sheets.
 */
delete process.env.DATABASE_URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets } = require('../../helpers/controllerHarness');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));

const ISO = /^\d{4}-\d{2}-\d{2}T/;
let fake;
let restore;

test.beforeEach(() => {
  fake = createFakeSheets({
    CatalogStock: [stockRepo.HEADERS],
    CatalogLedger: [ledgerRepo.HEADERS],
  });
  restore = installFakeSheets(fake);
  stockRepo.invalidateCache();
  ledgerRepo.invalidateCache();
});
test.afterEach(() => restore());

const stockRows = () => fake._store.get('CatalogStock').slice(1);
const ledgerRows = () => fake._store.get('CatalogLedger').slice(1);

test('stock append with the camelCase object ➕ Add Catalog Stock passes → a full row find() returns', async () => {
  await stockRepo.append({
    design: '9006', catalogSize: 'Big', warehouse: 'Lagos',
    totalQty: 999, // never trusted: the total is the sum of the three counts
    inOfficeQty: 12, withCustomersQty: 0, withMarketersQty: 0,
  });
  const rows = stockRows();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].slice(0, 7), ['9006', 'Big', 'Lagos', 12, 12, 0, 0]);
  assert.match(String(rows[0][7]), ISO);
  const found = await stockRepo.find('9006', 'Big', 'Lagos');
  assert.ok(found, 'find() matches the new row');
  assert.equal(found.in_office_qty, 12);
  assert.equal(found.total_qty, 12);
});

test('stock append still takes snake_case, trims text and sums the total', async () => {
  await stockRepo.append({
    design: ' 44200 ', catalog_size: ' Small ', warehouse: ' Kano office ',
    in_office_qty: 3, with_customers_qty: 2, with_marketers_qty: 1, updated_at: '2026-12-05T10:00:00.000Z',
  });
  assert.deepEqual(stockRows()[0], ['44200', 'Small', 'Kano office', 6, 3, 2, 1, '2026-12-05T10:00:00.000Z']);
  assert.ok(await stockRepo.find('44200', 'Small', 'Kano office'));
});

const EXECUTOR_OBJECT = () => ({
  design: '9006',
  catalogSize: 'Big',
  warehouse: 'Lagos',
  quantity: 2,
  action: 'supply',
  recipientType: 'customer',
  recipientName: 'EXAMPLE CUSTOMER',
  status: 'active',
  dateOut: '2026-12-05T09:00:00.000Z',
  requestedBy: '111',
  approvedBy: '777',
  approvalRequestId: 'R-CAT-EX',
  notes: 'sample',
});

test('ledger append with the executor\'s camelCase object → every column filled, id minted and returned', async () => {
  const id = await ledgerRepo.append(EXECUTOR_OBJECT());
  assert.equal(typeof id, 'string');
  assert.ok(id.length > 0);
  assert.ok(!/^\d+$/.test(id), 'never all digits (the sheet would turn it into a number)');
  const row = ledgerRows()[0];
  assert.equal(row.length, ledgerRepo.HEADERS.length);
  assert.deepEqual(row.slice(0, 15), [
    id, '9006', 'Big', 'Lagos', 2, 'supply', 'customer', 'EXAMPLE CUSTOMER', 'active',
    '2026-12-05T09:00:00.000Z', '', '111', '777', 'R-CAT-EX', 'sample',
  ]);
  assert.match(String(row[15]), ISO);
  for (const i of [0, 1, 2, 3, 6, 7, 9, 11, 12, 13]) assert.notEqual(row[i], '', `column ${ledgerRepo.HEADERS[i]} filled`);

  const all = await ledgerRepo.getAll();
  assert.equal(all.length, 1, 'getAll() keeps the row');
  assert.equal(all[0].ledger_id, id);
  const active = await ledgerRepo.findActive('EXAMPLE CUSTOMER', 'customer');
  assert.equal(active.length, 1);
  assert.equal(active[0].catalog_size, 'Big');
  assert.equal(active[0].date_out, '2026-12-05T09:00:00.000Z');
  assert.equal((await ledgerRepo.findByApprovalRequestId('R-CAT-EX')).ledger_id, id);
});

test('ledger append: snake_case and a given id are kept; two appends get two different ids', async () => {
  const kept = await ledgerRepo.append({
    ledger_id: 'CLG-GIVEN', design: '9006', catalog_size: 'Small', warehouse: 'Lagos', quantity: 1,
    action: 'loan', recipient_type: 'marketer', recipient_name: 'EXAMPLE MARKETER', date_out: '2026-12-01',
  });
  assert.equal(kept, 'CLG-GIVEN');
  const a = await ledgerRepo.append(EXECUTOR_OBJECT());
  const b = await ledgerRepo.append(EXECUTOR_OBJECT());
  assert.notEqual(a, b);
  const rows = ledgerRows();
  assert.deepEqual(rows.map((r) => r[0]), ['CLG-GIVEN', a, b]);
  assert.deepEqual(rows[0].slice(0, 10), ['CLG-GIVEN', '9006', 'Small', 'Lagos', 1, 'loan', 'marketer', 'EXAMPLE MARKETER', 'active', '2026-12-01']);
  assert.equal((await ledgerRepo.getAll()).length, 3);
  assert.equal((await ledgerRepo.findActive('EXAMPLE MARKETER', 'marketer')).length, 1);
});
