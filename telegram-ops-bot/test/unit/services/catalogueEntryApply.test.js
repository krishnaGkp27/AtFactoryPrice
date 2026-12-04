'use strict';

/**
 * CAT-E1 — what an approved catalogue entry writes, against in-memory sheets
 * with a write made to fail at every step.
 *
 * The promise under test: a step that fails leaves the request waiting, the
 * next ✅ Approve goes on from there, and nothing is ever written twice. A
 * write that answers with an error but DID land is found in the sheet and
 * counted as done.
 *
 * Every design, place and name below is made up.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'];
const LEDGER_H = ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt'];
const QUEUE_H = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const CUST_H = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];

const sheets = createFakeSheets({ CatalogStock: [STOCK_H], CatalogLedger: [LEDGER_H], ApprovalQueue: [QUEUE_H], Customers: [CUST_H] });
installFakeSheets(sheets);

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const ce = require(path.join(SRC, 'services/catalogueEntry'));
const applyService = require(path.join(SRC, 'services/catalogueEntryApply'));

const R = 'REQ-1';
const CUSTOMERS = [
  ['C1', 'First Buyer', '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '', '', ''],
  ['C2', 'Second Buyer', '', '', 'Retail', 0, 0, 'COD', '', 'Active', '', '', '', '', ''],
];
/** 7001 Big at Store One: 1 with us, 2 with customers, 1 with a marketer. 7002 Big at Office Two: 9 with us. */
const STOCK = [
  ['7001', 'Big', 'Store One', 4, 1, 2, 1, ''],
  ['7002', 'Big', 'Office Two', 9, 9, 0, 0, ''],
];
const CTX = () => ({
  designs: ['7001', '7002', '7003'], places: ['Store One', 'Office Two'],
  customers: [{ name: 'First Buyer', aliases: [], status: 'Active' }, { name: 'Second Buyer', aliases: [], status: 'Active' }],
  stock: [
    { rowIndex: 2, design: '7001', catalog_size: 'Big', warehouse: 'Store One', in_office_qty: 1, with_customers_qty: 2, with_marketers_qty: 1 },
    { rowIndex: 3, design: '7002', catalog_size: 'Big', warehouse: 'Office Two', in_office_qty: 9, with_customers_qty: 0, with_marketers_qty: 0 },
  ],
  held: [], today: '2026-12-04',
});
/** A count that sets (1 → 3), one already so (9), a new row (7003 Small), a customer line on an old row and one on a new row. */
const LINES = [
  '7001, Big, Store One, 3',
  '7002, Big, Office Two, 9',
  '7003, Small, Store One, 4',
  '7001, Big, Store One, 2, First Buyer, 15-Jul-2026',
  '7003, Big, Office Two, 1, Second Buyer',
].join('\n');

let aj;
let originals = null;

function reset({ stock = STOCK, ledger = [], lines = LINES } = {}) {
  if (originals) { Object.assign(sheetsClient, originals); originals = null; }
  aj = ce.toActionJSON(ce.read(ce.rowsFromText(lines), CTX()), { userId: '4242', source: 'typed', date: '2026-12-04' });
  sheets._store.set('CatalogStock', [STOCK_H, ...stock.map((r) => [...r])]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger.map((r) => [...r])]);
  sheets._store.set('ApprovalQueue', [QUEUE_H, [R, '4242', JSON.stringify(aj), 'x', 'pending', '2026-12-04T09:00:00.000Z', '', '']]);
  sheets._store.set('Customers', [CUST_H, ...CUSTOMERS.map((r) => [...r])]);
  stockRepo.invalidateCache();
  ledgerRepo.invalidateCache();
  customersRepository.invalidateCache();
}
/** The request as the executor reads it at each tap. */
const requestNow = () => JSON.parse(sheets._store.get('ApprovalQueue')[1][2]);
const tapApprove = () => applyService.apply({ requestId: R, approvedBy: '777', requestedBy: '4242', aj: requestNow() });
const stockCells = () => sheets._store.get('CatalogStock').slice(1).map((r) => r.slice(0, 7));
const ledgerCells = () => sheets._store.get('CatalogLedger').slice(1).map((r) => [r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[11], r[12], r[13], r[14]]);

/**
 * Make the n-th call of one client method on one sheet fail. `landed: true`
 * performs the write first (Google answered with an error, the rows arrived).
 * Returns the list of calls made.
 */
function failing(method, sheetName, { nth = 1, landed = false } = {}) {
  if (!originals) originals = {};
  if (!originals[method]) originals[method] = sheetsClient[method];
  const real = originals[method];
  let seen = 0;
  sheetsClient[method] = async (name, ...rest) => {
    if (name !== sheetName) return real(name, ...rest);
    seen += 1;
    if (seen !== nth) return real(name, ...rest);
    if (landed) await real(name, ...rest);
    throw new Error('The service is currently unavailable.');
  };
}
/** Count every write the client is asked for from now on. */
function countWrites() {
  if (!originals) originals = {};
  const n = { appendRows: 0, updateRange: 0, batchUpdateRanges: 0 };
  for (const m of Object.keys(n)) {
    if (!originals[m]) originals[m] = sheetsClient[m];
    const real = sheetsClient[m];
    sheetsClient[m] = async (...args) => { n[m] += 1; return real(...args); };
  }
  return n;
}

const DONE_STOCK = [
  ['7001', 'Big', 'Store One', 8, 3, 4, 1],
  ['7002', 'Big', 'Office Two', 9, 9, 0, 0],
  [7003, 'Small', 'Store One', 4, 4, 0, 0],
  [7003, 'Big', 'Office Two', 1, 0, 1, 0],
];
const DONE_LEDGER = [
  [7001, 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active', '2026-07-15T12:00:00.000Z', '4242', '777', R, 'catalogue entry'],
  [7003, 'Big', 'Office Two', 1, 'supply', 'customer', 'Second Buyer', 'active', '', '4242', '777', R, 'catalogue entry'],
];
const NOTE = '📥 Catalogue entry saved.\n2 counts set · 1 already as counted · 2 customer lines added';

test('one tap: counts set, new rows added with their numbers, customer lines on the ledger, and the request marked done', async () => {
  reset();
  const res = await tapApprove();
  assert.deepEqual(res, { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK, 'the marketer\'s copy on the first row is untouched; the total is the three numbers added up');
  assert.deepEqual(ledgerCells(), DONE_LEDGER);
  const ids = sheets._store.get('CatalogLedger').slice(1).map((r) => r[0]);
  assert.ok(ids.every((id) => /^CLG-\d{8}-[0-9A-F]{8}$/.test(id)) && new Set(ids).size === 2, 'each ledger row has an id of its own');
  const plan = requestNow().apply;
  assert.equal(plan.by, '777');
  assert.ok(plan.at && plan.doneAt);
  assert.deepEqual(plan.moved, []);
  assert.deepEqual(plan.counts.map((c) => c.verdict), ['set', 'same', 'set']);
  assert.deepEqual(plan.holdings.map((h) => h.verdict), ['add', 'add']);
});

test('the whole entry takes at most three writes to the catalogue sheets, whatever its size', async () => {
  reset();
  const n = countWrites();
  await tapApprove();
  assert.deepEqual(n, { appendRows: 2, updateRange: 2, batchUpdateRanges: 1 },
    'one ledger append, one stock append, ONE update for every other number; the two single-cell writes are the decision and the done mark on the request');
});

test('a second tap after everything is saved writes nothing and says the same again', async () => {
  reset();
  await tapApprove();
  const n = countWrites();
  const again = await tapApprove();
  assert.deepEqual(again, { ok: true, note: NOTE });
  assert.deepEqual(n, { appendRows: 0, updateRange: 0, batchUpdateRanges: 0 });
  assert.deepEqual(stockCells(), DONE_STOCK);
  assert.equal(ledgerCells().length, 2);
});

test('the catalogue sheets cannot be read: nothing is decided and nothing is written', async () => {
  reset();
  failing('readRange', 'CatalogStock');
  const n = countWrites();
  const res = await tapApprove();
  assert.equal(res.ok, false);
  assert.equal(res.message, 'Nothing was saved: the catalogue sheets could not be read right now (The service is currently unavailable.). Tap ✅ Approve again in a minute, from 🛂 Approvals.');
  assert.deepEqual(n, { appendRows: 0, updateRange: 0, batchUpdateRanges: 0 });
  assert.equal(requestNow().apply, undefined, 'no decision was kept');
});

test('the customer list cannot be read: nothing is decided and nothing is written', async () => {
  reset();
  failing('readRange', 'Customers');
  const res = await tapApprove();
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was saved: the requests and the customer list could not be read right now/);
  assert.deepEqual(stockCells(), STOCK.map((r) => r.slice(0, 7)));
  assert.equal(ledgerCells().length, 0);
});

test('the decision cannot be written on the request: nothing else is written', async () => {
  reset();
  failing('updateRange', 'ApprovalQueue');
  const res = await tapApprove();
  assert.deepEqual(res, { ok: false, message: 'Nothing was saved: the decision could not be written on the request. Tap ✅ Approve again in a minute, from 🛂 Approvals.' });
  assert.deepEqual(stockCells(), STOCK.map((r) => r.slice(0, 7)));
  assert.equal(ledgerCells().length, 0);
  // The next tap decides and saves everything.
  Object.assign(sheetsClient, originals); originals = null;
  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK);
});

test('the ledger append fails outright: the request waits, and the next tap finishes it with every row written once', async () => {
  reset();
  failing('appendRows', 'CatalogLedger');
  const first = await tapApprove();
  assert.equal(first.ok, false);
  assert.match(first.message, /^Nothing was saved: the customer lines could not be written \(The service is currently unavailable\.\)/);
  assert.equal(ledgerCells().length, 0);
  assert.deepEqual(stockCells(), STOCK.map((r) => r.slice(0, 7)), 'no number moved before the customer lines were on record');
  assert.ok(requestNow().apply && !requestNow().apply.doneAt, 'the decision is kept; the request is not done');

  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK);
  assert.deepEqual(ledgerCells(), DONE_LEDGER);
});

test('the ledger append answers with an error but the rows arrived: they are found, and the approval goes on', async () => {
  reset();
  failing('appendRows', 'CatalogLedger', { landed: true });
  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(ledgerCells(), DONE_LEDGER, 'not written a second time');
  assert.deepEqual(stockCells(), DONE_STOCK);
});

test('the new rows cannot be added: the customer lines are on record, and the next tap adds the rows and the numbers, once', async () => {
  reset();
  failing('appendRows', 'CatalogStock');
  const first = await tapApprove();
  assert.equal(first.ok, false);
  assert.match(first.message, /^The numbers were not saved: new catalogue rows could not be added \(The service is currently unavailable\.\)/);
  assert.deepEqual(ledgerCells(), DONE_LEDGER);
  assert.deepEqual(stockCells(), STOCK.map((r) => r.slice(0, 7)));

  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK);
  assert.deepEqual(ledgerCells(), DONE_LEDGER, 'the customer lines were not written again');
});

test('the new rows arrive although the append answered with an error: no second copy is added', async () => {
  reset();
  failing('appendRows', 'CatalogStock', { landed: true });
  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK);
});

test('the one update of the numbers fails: nothing of it lands, and the next tap writes it without adding a row twice', async () => {
  reset();
  failing('batchUpdateRanges', 'CatalogStock');
  const first = await tapApprove();
  assert.equal(first.ok, false);
  assert.match(first.message, /^The numbers were not saved \(The service is currently unavailable\.\)/);
  assert.deepEqual(stockCells(), [
    ['7001', 'Big', 'Store One', 4, 1, 2, 1],
    ['7002', 'Big', 'Office Two', 9, 9, 0, 0],
    [7003, 'Small', 'Store One', 4, 4, 0, 0],
    [7003, 'Big', 'Office Two', 1, 0, 1, 0],
  ], 'the new rows are there, the old row is as it was');

  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK);
  assert.deepEqual(ledgerCells(), DONE_LEDGER);
});

test('the update lands although it answered with an error: it is read back and counted as done', async () => {
  reset();
  failing('batchUpdateRanges', 'CatalogStock', { landed: true });
  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE });
  assert.deepEqual(stockCells(), DONE_STOCK);
});

test('a recorded number that changed since the entry was made is left alone and named', async () => {
  // Between the entry (recorded 1) and the approval, a supply took one copy: recorded 0.
  reset({ stock: [['7001', 'Big', 'Store One', 4, 0, 3, 1, ''], STOCK[1]], lines: '7001, Big, Store One, 3\n7002, Big, Office Two, 5' });
  const res = await tapApprove();
  assert.equal(res.ok, true);
  assert.equal(res.note,
    '📥 Catalogue entry saved.\n1 count set\n\n⚠️ Left as they were (1):\n'
    + '1. 7001 Big at Store One: the recorded number changed from 1 to 0 since this was entered. Count again.');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 0, 3, 1], ['7002', 'Big', 'Office Two', 5, 5, 0, 0]]);
});

test('a customer who holds that catalogue on record by the time of approval is not added again', async () => {
  const held = [['CLG-OLD', '7001', 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active', '2026-07-15T10:00:00.000Z', '', '4242', '777', 'R-OLD', '', '2026-07-15T10:00:00.000Z']];
  reset({ ledger: held, lines: '7001, Big, Store One, 2, First Buyer, 15-Jul-2026' });
  const res = await tapApprove();
  assert.equal(res.note, '📥 Catalogue entry closed.\nNothing needed changing.\n\n⚠️ Left as they were (1):\n1. First Buyer already holds 7001 Big on record.');
  assert.equal(ledgerCells().length, 1, 'no second ledger row');
  assert.deepEqual(stockCells(), STOCK.map((r) => r.slice(0, 7)));
});

test('a number something else moved between a failed tap and the next one is left and named; the rest is written', async () => {
  reset({ lines: '7001, Big, Store One, 3\n7002, Big, Office Two, 5' });
  failing('batchUpdateRanges', 'CatalogStock');
  assert.equal((await tapApprove()).ok, false);
  // Meanwhile the admin's own tool set 7002 to 7.
  sheets._store.get('CatalogStock')[2][4] = 7;
  sheets._store.get('CatalogStock')[2][3] = 7;
  const res = await tapApprove();
  assert.equal(res.ok, true);
  assert.equal(res.note,
    '📥 Catalogue entry saved.\n2 counts set\n\n⚠️ Left as they were (1):\n'
    + '7002 Big at Office Two: the number with us is 7, not 9 or 5. Nothing was written for it. Check it in 🗂 Manage Catalog Stock.');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 6, 3, 2, 1], ['7002', 'Big', 'Office Two', 7, 7, 0, 0]]);
  assert.equal(requestNow().apply.moved.length, 1, 'what was left is kept on the request for its record');
});

test('rejecting: allowed while nothing is saved, refused once any of it has landed', async () => {
  reset();
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }), { ok: true }, 'no approval was ever started');

  // An approval started and failed before any catalogue write.
  failing('appendRows', 'CatalogLedger');
  await tapApprove();
  Object.assign(sheetsClient, originals); originals = null;
  assert.ok(requestNow().apply);
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }), { ok: true }, 'a decision alone is nothing saved');

  // The customer lines landed, the numbers did not.
  reset();
  failing('appendRows', 'CatalogStock');
  await tapApprove();
  Object.assign(sheetsClient, originals); originals = null;
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }),
    { ok: false, message: 'an approval of this entry stopped half-way and part of it is saved. It cannot be rejected: tap ✅ Approve to finish it.' });

  // Only numbers landed (an entry with no customer line).
  reset({ lines: '7003, Small, Store One, 4\n7001, Big, Store One, 3' });
  failing('batchUpdateRanges', 'CatalogStock');
  await tapApprove();
  Object.assign(sheetsClient, originals); originals = null;
  assert.equal((await applyService.rejectable({ requestId: R, aj: requestNow() })).ok, false, 'the new row is in the sheet');

  // Everything landed; only the request stayed open.
  reset();
  await tapApprove();
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }),
    { ok: false, message: 'this entry is already saved. Tap ✅ Approve to close it.' });
});

test('rejecting after a started approval, with the sheets unreadable: refused, never assumed clean', async () => {
  reset();
  failing('appendRows', 'CatalogLedger');
  await tapApprove();
  Object.assign(sheetsClient, originals); originals = null;
  failing('readRange', 'CatalogLedger');
  const res = await applyService.rejectable({ requestId: R, aj: requestNow() });
  assert.equal(res.ok, false);
  assert.match(res.message, /^an approval of this entry was started, and the catalogue sheets could not be read to see what it saved/);
});

test('two approvals of two entries for the same row run one after the other: the second sees the first one\'s numbers', async () => {
  reset({ lines: '7001, Big, Store One, 3' });
  const other = ce.toActionJSON(ce.read(ce.rowsFromText('7001, Big, Store One, 5'), CTX()), { userId: '4343', source: 'typed', date: '2026-12-04' });
  sheets._store.get('ApprovalQueue').push(['REQ-2', '4343', JSON.stringify(other), 'x', 'pending', '2026-12-04T09:01:00.000Z', '', '']);
  const [a, b] = await Promise.all([
    tapApprove(),
    applyService.apply({ requestId: 'REQ-2', approvedBy: '777', requestedBy: '4343', aj: other }),
  ]);
  assert.equal(a.note, '📥 Catalogue entry saved.\n1 count set');
  assert.equal(b.note,
    '📥 Catalogue entry closed.\nNothing needed changing.\n\n⚠️ Left as they were (1):\n'
    + '1. 7001 Big at Store One: the recorded number changed from 1 to 3 since this was entered. Count again.',
  'the second entry was counted against 1; by its turn the record says 3, so it is not written over');
  assert.deepEqual(stockCells()[0], ['7001', 'Big', 'Store One', 6, 3, 2, 1]);
});
