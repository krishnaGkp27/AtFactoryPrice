'use strict';
/**
 * CAT-F1 (03-Oct-2026) — the catalogue executors read the stock and ledger
 * rows under the repositories' own (snake_case) field names. Before this
 * test the camelCase reads saw `undefined`: the "insufficient stock" guard
 * never fired, every approved supply/loan rewrote the CatalogStock row with
 * zeros, and a return never found its ledger row.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const inventoryService = require('../../../src/services/inventoryService');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const catalogStockRepo = require('../../../src/repositories/catalogStockRepository');
const catalogLedgerRepo = require('../../../src/repositories/catalogLedgerRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const transactionsRepository = require('../../../src/repositories/transactionsRepository');
const sheetsClient = require('../../../src/repositories/sheetsClient');

function arm(aj, stockRow, ledgerRows = []) {
  const calls = { updateQty: [], ledgerAppend: [], markReturned: [], status: [], atomic: [] };
  // FIX-CATRETURN — a return is ONE all-or-nothing write; its parts are kept here.
  sheetsClient.atomicWrite = async (ops) => { calls.atomic.push((ops || []).filter(Boolean)); };
  const item = { requestId: 'R-CAT-1', user: 'abdul', status: 'pending', actionJSON: aj };
  approvalQueueRepository.getAllPending = async () => [item];
  approvalQueueRepository.getByRequestId = async () => item;
  approvalQueueRepository.updateStatus = async (id, status) => { calls.status.push(status); return true; };
  approvalQueueRepository.updateActionJSON = async () => true;
  catalogStockRepo.find = async () => (stockRow ? { ...stockRow } : null);
  // CAT-E1 — the executors read the sheets afresh inside the catalogue lock
  // before they touch a row; an unreadable sheet stops them (see below).
  catalogStockRepo.getAllStrict = async () => (stockRow ? [{ ...stockRow }] : []);
  catalogLedgerRepo.getAllStrict = async () => ledgerRows;
  catalogStockRepo.updateQty = async (...a) => { calls.updateQty.push(a); };
  catalogStockRepo.invalidateCache = () => {};
  catalogLedgerRepo.append = async (r) => { calls.ledgerAppend.push(r); };
  catalogLedgerRepo.getAll = async () => ledgerRows;
  catalogLedgerRepo.markReturned = async (...a) => { calls.markReturned.push(a); };
  catalogLedgerRepo.invalidateCache = () => {};
  auditLogRepository.append = async () => {};
  transactionsRepository.append = async () => {};
  return calls;
}
/**
 * CAT-L1 — a supply or a loan is ONE write: the stock row's numbers (D..H)
 * and the ledger row together. What that write carried, as
 * `{stock: [row, [total, office, customers, marketers]], ledger: cells}`.
 */
function handout(calls, i = 0) {
  const ops = calls.atomic[i] || [];
  const s = ops.find((o) => o.sheet === 'CatalogStock');
  const l = ops.find((o) => o.sheet === 'CatalogLedger');
  return { stock: s ? [s.row, s.values[0].slice(0, 4)] : null, ledger: l ? l.append[0] : null, parts: ops.length };
}
const STOCK = { rowIndex: 7, design: '9006', catalog_size: 'Big', warehouse: 'Lagos', total_qty: 12, in_office_qty: 9, with_customers_qty: 1, with_marketers_qty: 2 };

test('catalog_supply debits in-office and credits with-customers by the approved quantity', async () => {
  const calls = arm({ action: 'catalog_supply', design: '9006', catalogSize: 'Big', warehouse: 'Lagos', quantity: 2, recipientName: 'ABBA' }, STOCK);
  const res = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(res.ok, true, res.message);
  const w = handout(calls);
  assert.equal(calls.atomic.length, 1, 'ONE write for the numbers and the ledger row (CAT-L1)');
  assert.equal(w.parts, 2);
  assert.deepEqual(w.stock, [7, [12, 7, 3, 2]], 'office 9→7, customers 1→3, marketers unchanged');
  assert.equal(w.ledger[5], 'supply');
  assert.equal(w.ledger[6], 'customer');
  assert.equal(w.ledger[4], 2);
  assert.equal(w.ledger[13], 'R-CAT-1', 'the request id: the witness a second tap looks for');
  assert.equal(w.ledger[16], '', 'the load the copies were taken from: earlier stock');
  assert.equal(calls.updateQty.length + calls.ledgerAppend.length, 0, 'nothing is written one after the other any more');
  assert.deepEqual(calls.status, ['approved']);
});

test('catalog_loan credits with-marketers; a short office count is refused BEFORE any write', async () => {
  const calls = arm({ action: 'catalog_loan', design: '9006', catalogSize: 'Big', warehouse: 'Lagos', quantity: 3, recipientName: 'Musa' }, STOCK);
  const res = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(res.ok, true);
  assert.deepEqual(handout(calls).stock, [7, [12, 6, 1, 5]]);
  assert.equal(handout(calls).ledger[6], 'marketer');
  const short = arm({ action: 'catalog_loan', design: '9006', catalogSize: 'Big', warehouse: 'Lagos', quantity: 10, recipientName: 'Musa' }, STOCK);
  const refused = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(refused.ok, false);
  assert.match(refused.message, /Insufficient stock: only 9 available/);
  assert.equal(short.atomic.length, 0, 'nothing written');
  assert.equal(short.status.length, 0, 'row stays pending');
});

test('catalog_return finds the ledger row by its own id, marks it returned and credits the office, in ONE write', async () => {
  const ledger = [{ rowIndex: 4, ledger_id: 'L1', design: '9006', catalog_size: 'Big', warehouse: 'Lagos', quantity: 2, action: 'loan', recipient_type: 'marketer', recipient_name: 'Musa', status: 'active' }];
  const calls = arm({ action: 'catalog_return', recipientType: 'marketer', recipientName: 'Musa', returnItems: [{ ledgerId: 'L1' }] }, STOCK, ledger);
  const res = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(res.ok, true, res.message);
  assert.equal(calls.atomic.length, 1, 'one write for the ledger row and the numbers together');
  const ops = calls.atomic[0];
  // The ledger row (sheet row 4): status, the day it came back, who approved the return.
  assert.deepEqual(ops.filter((o) => o.sheet === 'CatalogLedger').map((o) => [o.row, o.col, o.col === 11 ? 'when' : o.values[0][0]]),
    [[4, 9, 'returned'], [4, 11, 'when'], [4, 13, '777']]);
  // The stock row (sheet row 7): office 9→11, customers unchanged, marketers 2→0; the total follows.
  const stock = ops.filter((o) => o.sheet === 'CatalogStock');
  assert.deepEqual(stock.map((o) => [o.row, o.col, o.values[0].slice(0, 4)]), [[7, 4, [12, 11, 1, 0]]]);
  assert.equal(calls.markReturned.length + calls.updateQty.length, 0, 'nothing is written one cell range after the other any more');
  assert.equal(res.note, null, 'the plain case adds no line to the reply');
  assert.deepEqual(calls.status, ['approved']);
});

test('CAT-E1: a catalogue sheet that cannot be read stops a supply and a return; nothing is written and the request waits', async () => {
  const supply = arm({ action: 'catalog_supply', design: '9006', catalogSize: 'Big', warehouse: 'Lagos', quantity: 2, recipientName: 'ABBA' }, STOCK);
  catalogStockRepo.getAllStrict = async () => { throw new Error('sheet unavailable'); };
  const a = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(a.ok, false);
  assert.equal(a.message, 'Nothing was changed: the catalogue stock could not be read right now (sheet unavailable). Tap ✅ Approve again in a minute, from 🛂 Approvals.');
  assert.deepEqual([supply.atomic.length, supply.status.length], [0, 0]);

  // Before: a ledger that could not be read passed as "nothing to return" and the request was closed with nothing done.
  const ledger = [{ rowIndex: 4, ledger_id: 'L1', design: '9006', catalog_size: 'Big', warehouse: 'Lagos', quantity: 2, action: 'loan', recipient_type: 'marketer', recipient_name: 'Musa', status: 'active' }];
  const back = arm({ action: 'catalog_return', recipientType: 'marketer', recipientName: 'Musa', returnItems: [{ ledgerId: 'L1' }] }, STOCK, ledger);
  catalogLedgerRepo.getAllStrict = async () => { throw new Error('sheet unavailable'); };
  const b = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(b.ok, false);
  assert.match(b.message, /^Nothing was changed: the catalogue sheets could not be read right now \(sheet unavailable\)\./);
  assert.deepEqual([back.atomic.length, back.markReturned.length, back.updateQty.length, back.status.length], [0, 0, 0, 0]);
});

test('CAT-E1: the catalogue executors run one at a time (the one catalogue lock), each on a fresh read', async () => {
  const { withCatalogueLock } = require('../../../src/services/catalogueLock');
  const calls = arm({ action: 'catalog_supply', design: '9006', catalogSize: 'Big', warehouse: 'Lagos', quantity: 2, recipientName: 'ABBA' }, STOCK);
  const order = [];
  let invalidated = 0;
  catalogStockRepo.invalidateCache = () => { invalidated += 1; };
  catalogStockRepo.getAllStrict = async () => { order.push('executor reads'); return [{ ...STOCK }]; };
  let release;
  const held = withCatalogueLock(() => new Promise((resolve) => { release = () => { order.push('another writer done'); resolve(); }; }));
  const run = inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, [], 'the executor waits while another catalogue writer holds the lock');
  release();
  await held;
  const res = await run;
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(order, ['another writer done', 'executor reads']);
  assert.ok(invalidated >= 1, 'the cached copy is dropped before the read');
  assert.equal(calls.atomic.length, 1);
});

/* ── the third review of 04-Dec-2026: two rows of ONE design + size + place ── */

test('REVIEW 3: a supply or a loan from a design + size + place the sheet holds in TWO rows is refused: neither row is chosen, nothing is written, the request waits', async () => {
  // One row typed by hand with a doubled space. Before: the first row was taken, whichever of the two the request screen had shown.
  const TWIN = { ...STOCK, rowIndex: 8, warehouse: 'Lagos ' + ' Store', in_office_qty: 30 };
  const FIRST = { ...STOCK, warehouse: 'Lagos Store' };
  for (const action of ['catalog_supply', 'catalog_loan']) {
    const calls = arm({ action, design: '9006', catalogSize: 'Big', warehouse: 'Lagos Store', quantity: 2, recipientName: 'ABBA' }, FIRST);
    catalogStockRepo.getAllStrict = async () => [{ ...FIRST }, { ...TWIN }];
    const res = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
    assert.equal(res.ok, false, action);
    assert.equal(res.message,
      'Nothing was changed: the CatalogStock sheet holds 9006 Big at Lagos Store, earlier stock, in 2 rows (rows 7 and 8). Make them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.');
    assert.deepEqual([calls.atomic.length, calls.status.length], [0, 0], 'no number, no ledger row, the request stays pending');
  }
  // A row of ANOTHER size or place beside it is no twin.
  const calls = arm({ action: 'catalog_supply', design: '9006', catalogSize: 'Big', warehouse: 'Lagos Store', quantity: 2, recipientName: 'ABBA' }, FIRST);
  catalogStockRepo.getAllStrict = async () => [{ ...FIRST }, { ...FIRST, rowIndex: 8, catalog_size: 'Small' }, { ...FIRST, rowIndex: 9, warehouse: 'Kano office' }];
  const ok = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(ok.ok, true, ok.message);
  assert.deepEqual(handout(calls).stock, [7, [12, 7, 3, 2]]);
});

test('REVIEW 3: a return whose place is on two rows is refused through the executor as well; the request waits', async () => {
  const ledger = [{ rowIndex: 4, ledger_id: 'L1', design: '9006', catalog_size: 'Big', warehouse: 'Lagos', quantity: 2, action: 'supply', recipient_type: 'customer', recipient_name: 'ABBA', status: 'active' }];
  const calls = arm({ action: 'catalog_return', recipientType: 'customer', recipientName: 'ABBA', returnItems: [{ ledgerId: 'L1' }] }, STOCK, ledger);
  catalogStockRepo.getAllStrict = async () => [{ ...STOCK }, { ...STOCK, rowIndex: 12, warehouse: 'LAGOS' }];
  const res = await inventoryService.executeApprovedAction('R-CAT-1', '777', {});
  assert.equal(res.ok, false);
  assert.equal(res.message,
    'Nothing was changed: the CatalogStock sheet holds 9006 Big at Lagos, earlier stock, in 2 rows (rows 7 and 12). Make them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.');
  assert.deepEqual([calls.atomic.length, calls.status.length], [0, 0]);
});
