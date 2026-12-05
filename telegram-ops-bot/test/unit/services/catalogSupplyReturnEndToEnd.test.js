'use strict';
/**
 * CAT-F2 (05-Dec-2026) — a catalogue hand-out end to end with the REAL
 * CatalogStock / CatalogLedger repositories on fake sheets and the real
 * executor: an approved catalog_supply debits the stock row and writes a
 * ledger row WITH an id; a catalog_return for that id then marks the row
 * returned and puts the catalogue back in the office. Before CAT-F2 the
 * ledger row was written with no LedgerId, so the return never found it.
 * Only the approval queue (the request itself) is stubbed, as in
 * catalogExecutorFields.test.js.
 */
delete process.env.DATABASE_URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets } = require('../../helpers/controllerHarness');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const transactionsRepository = require(path.join(SRC, 'repositories/transactionsRepository'));
const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};

const fake = createFakeSheets({
  CatalogStock: [stockRepo.HEADERS, ['9006', 'Big', 'Lagos', 12, 9, 1, 2, '2026-12-01T00:00:00.000Z']],
  CatalogLedger: [ledgerRepo.HEADERS],
});
installFakeSheets(fake);
auditLogRepository.append = async () => {};
transactionsRepository.append = async () => {};

const statuses = [];
function queue(requestId, actionJSON) {
  const item = { requestId, user: '111', status: 'pending', actionJSON };
  approvalQueueRepository.getAllPending = async () => [item];
  approvalQueueRepository.getByRequestId = async () => item;
  approvalQueueRepository.updateStatus = async (id, status) => { statuses.push([id, status]); return true; };
  approvalQueueRepository.updateActionJSON = async () => true;
}
const stock = () => fake._store.get('CatalogStock')[1].slice(0, 7);
const ledger = () => fake._store.get('CatalogLedger').slice(1);

test('supply approved → stock debited, ledger row with an id; return of that id approved → returned, stock back', async () => {
  queue('R-SUP-1', {
    action: 'catalog_supply', design: '9006', catalogSize: 'Big', warehouse: 'Lagos',
    quantity: 2, recipientName: 'EXAMPLE CUSTOMER',
  });
  const sup = await inventoryService.executeApprovedAction('R-SUP-1', '777', {});
  assert.equal(sup.ok, true, sup.message);
  assert.deepEqual(stock(), ['9006', 'Big', 'Lagos', 12, 7, 3, 2], 'office 9→7, customers 1→3');

  assert.equal(ledger().length, 1);
  const row = ledger()[0];
  const ledgerId = row[0];
  assert.ok(ledgerId && !/^\d+$/.test(ledgerId), 'a non-empty, non-numeric id');
  assert.deepEqual(row.slice(1, 9), ['9006', 'Big', 'Lagos', 2, 'supply', 'customer', 'EXAMPLE CUSTOMER', 'active']);
  assert.equal(row[11], '111', 'requested by');
  assert.equal(row[12], '777', 'approved by');
  assert.equal(row[13], 'R-SUP-1', 'approval request id');

  ledgerRepo.invalidateCache();
  const active = await ledgerRepo.findActive('EXAMPLE CUSTOMER', 'customer');
  assert.equal(active.length, 1, 'the tracker / Return Catalog door sees the hand-out');
  assert.equal(active[0].ledger_id, ledgerId);

  // What the Return Catalog door puts on the request (renderReturnItems → submitReturn).
  queue('R-RET-1', {
    action: 'catalog_return', recipientType: 'customer', recipientName: 'EXAMPLE CUSTOMER',
    returnItems: [{ ledgerId, design: '9006', catalogSize: 'Big', quantity: 2, warehouse: 'Lagos' }],
    returnWarehouse: 'Lagos',
  });
  const ret = await inventoryService.executeApprovedAction('R-RET-1', '888', {});
  assert.equal(ret.ok, true, ret.message);
  const after = ledger()[0];
  assert.equal(after[8], 'returned');
  assert.ok(after[10], 'date returned written');
  assert.equal(after[12], '888');
  assert.deepEqual(stock(), ['9006', 'Big', 'Lagos', 12, 9, 1, 2], 'back where it started');
  ledgerRepo.invalidateCache();
  assert.equal((await ledgerRepo.findActive('EXAMPLE CUSTOMER', 'customer')).length, 0);
  assert.deepEqual(statuses.map((s) => s[1]), ['approved', 'approved']);
});
