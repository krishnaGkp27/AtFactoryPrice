'use strict';

/**
 * CAT-E1 — what an approved catalogue entry writes, against in-memory sheets
 * with the write made to fail in every way it can.
 *
 * CAT-L1 (05-Dec-2026): an entry is an INBOUND that adds, and every approved
 * entry is ONE new load (`05-Dec-2026 · R-XXXXXXXX`, CatalogStock column I,
 * CatalogLedger column Q). Nothing on the sheet is changed: a load's rows
 * are new rows, and earlier stock is never touched.
 *
 * The promise under test: an entry is saved WHOLE or NOT AT ALL. Everything
 * an approval changes (the customer lines on the ledger, the load's stock
 * rows, the request's own mark) is one request to Google. So
 * after a failure nothing is in the sheets, the next ✅ Approve decides
 * afresh on the sheets as they are then, and a write that answered with an
 * error but DID land is recognised by the mark on the request.
 *
 * The first build wrote in three steps and guessed, on a second tap, from
 * the numbers in the sheet whether its own step had landed. A review showed
 * the guess to be wrong when another catalogue request moved the same row in
 * between; that case is pinned below.
 *
 * Every design, place and name below is made up.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

// CAT-L1 — the live headers end in `Load` (CatalogStock I, CatalogLedger Q).
const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt', 'Load'];
const LEDGER_H = ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt', 'Load'];
const QUEUE_H = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const CUST_H = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];

const sheets = createFakeSheets({ CatalogStock: [STOCK_H], CatalogLedger: [LEDGER_H], ApprovalQueue: [QUEUE_H], Customers: [CUST_H] });
installFakeSheets(sheets);

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));
const queueRepo = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const ce = require(path.join(SRC, 'services/catalogueEntry'));
const applyService = require(path.join(SRC, 'services/catalogueEntryApply'));
const { withCatalogueLock } = require(path.join(SRC, 'services/catalogueLock'));
const catalogueLoad = require(path.join(SRC, 'utils/catalogueLoad'));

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
/** Three lines that came in (one where earlier stock is, one beside it, one new) and two customer lines. */
const LINES = [
  '7001, Big, Store One, 3',
  '7002, Big, Office Two, 9',
  '7003, Small, Store One, 4',
  '7001, Big, Store One, 2, First Buyer, 15-Jul-2026',
  '7003, Big, Office Two, 1, Second Buyer',
].join('\n');

let originals = null;
function mended() { if (originals) { Object.assign(sheetsClient, originals); originals = null; } }

function reset({ stock = STOCK, ledger = [], lines = LINES, aj: given = null, queue = [] } = {}) {
  mended();
  const aj = given || ce.toActionJSON(ce.read(ce.rowsFromText(lines), CTX()), { userId: '4242', source: 'typed', date: '2026-12-04' });
  sheets._store.set('CatalogStock', [STOCK_H, ...stock.map((r) => [...r])]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger.map((r) => [...r])]);
  sheets._store.set('ApprovalQueue', [QUEUE_H, [R, '4242', JSON.stringify(aj), 'x', 'pending', '2026-12-04T09:00:00.000Z', '', ''], ...queue.map((r) => [...r])]);
  sheets._store.set('Customers', [CUST_H, ...CUSTOMERS.map((r) => [...r])]);
  stockRepo.invalidateCache();
  ledgerRepo.invalidateCache();
  customersRepository.invalidateCache();
}
/** The request as the executor reads it at each tap. */
const requestNow = () => JSON.parse(sheets._store.get('ApprovalQueue')[1][2]);
const tapApprove = () => applyService.apply({ requestId: R, approvedBy: '777', requestedBy: '4242', aj: requestNow() });
/** Design … with marketers, and the Load (column I; '' = earlier stock). */
const stockCells = () => sheets._store.get('CatalogStock').slice(1).map((r) => [...r.slice(0, 7), r[8] || '']);
const ledgerCells = () => sheets._store.get('CatalogLedger').slice(1).map((r) => [r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[11], r[12], r[13], r[14], r[16] || '']);
const BEFORE = () => STOCK.map((r) => [...r.slice(0, 7), '']);
/** The name an approval made today gives the load of request `id`. */
const loadOf = (id = R) => catalogueLoad.nameFor(id, new Date());
const untouched = () => {
  assert.deepEqual(stockCells(), BEFORE(), 'no number was written');
  assert.equal(ledgerCells().length, 0, 'no ledger row was written');
  assert.equal(requestNow().apply, undefined, 'the request carries no mark');
};

function wrap(method, impl) {
  if (!originals) originals = {};
  if (!originals[method]) originals[method] = sheetsClient[method];
  const real = sheetsClient[method];
  sheetsClient[method] = (...args) => impl(real, ...args);
}
/**
 * The one write fails. `landed: true`: Google answered with an error, yet
 * all of it was written. `error`: what Google answered (by default an
 * answer that does not say whether the write was applied).
 */
function writeFails({ landed = false, error = new Error('The service is currently unavailable.') } = {}) {
  let done = false;
  wrap('atomicWrite', async (real, ops) => {
    if (done) return real(ops);
    done = true;
    if (landed) await real(ops);
    throw error;
  });
}
/** What a tap answers when the entry was saved by an EARLIER tap: the same report, and a line that says so. */
const CLOSED = (note) => new RegExp(`^${note.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\nℹ️ It was saved by an earlier approval on \\d{2}-[A-Z][a-z]{2}-\\d{2}\\. This tap closed the request and wrote nothing again\\.$`);
const UNCLEAR = 'Nothing is saved as far as the sheets show right now (The service is currently unavailable.). Wait a minute, then tap ✅ Approve again from 🛂 Approvals: if the write did arrive late, that tap finds it and writes nothing again.';
/** One read of one sheet fails, the n-th from now. */
function readFails(sheetName, nth = 1) {
  let seen = 0;
  wrap('readRange', async (real, name, range) => {
    if (name === sheetName) { seen += 1; if (seen === nth) throw new Error('The service is currently unavailable.'); }
    return real(name, range);
  });
}
/** Count every write the client is asked for from now on. */
function countWrites() {
  const n = { atomicWrite: 0, appendRows: 0, updateRange: 0, batchUpdateRanges: 0 };
  for (const m of Object.keys(n)) wrap(m, async (real, ...args) => { n[m] += 1; return real(...args); });
  return n;
}

/** The earlier rows are untouched; the load's rows are added (a plain-integer design is stored as a number). */
const DONE_STOCK = () => [
  ...BEFORE(),
  [7001, 'Big', 'Store One', 5, 3, 2, 0, loadOf()],
  [7002, 'Big', 'Office Two', 9, 9, 0, 0, loadOf()],
  [7003, 'Small', 'Store One', 4, 4, 0, 0, loadOf()],
  [7003, 'Big', 'Office Two', 1, 0, 1, 0, loadOf()],
];
const DONE_LEDGER = () => [
  [7001, 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active', '2026-07-15T12:00:00.000Z', '4242', '777', R, 'catalogue entry', loadOf()],
  [7003, 'Big', 'Office Two', 1, 'supply', 'customer', 'Second Buyer', 'active', '', '4242', '777', R, 'catalogue entry', loadOf()],
];
const NOTE = () => `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(loadOf(), { withRef: true })}\n3 lines came in · 2 customer lines added`;

test('one tap, ONE write: the load\'s rows added, the customers on the ledger in that load, the request marked with the load', async () => {
  reset();
  const n = countWrites();
  const res = await tapApprove();
  assert.deepEqual(res, { ok: true, note: NOTE() });
  assert.deepEqual(n, { atomicWrite: 1, appendRows: 0, updateRange: 0, batchUpdateRanges: 0 }, 'everything went to the sheets as one request');
  assert.deepEqual(stockCells(), DONE_STOCK(), 'earlier stock is untouched; the total is the three numbers added up');
  assert.deepEqual(ledgerCells(), DONE_LEDGER());
  const ids = sheets._store.get('CatalogLedger').slice(1).map((r) => r[0]);
  assert.ok(ids.every((id) => /^CLG-\d{8}-[0-9A-F]{8}$/.test(id)) && new Set(ids).size === 2, 'each ledger row has an id of its own');
  const mark = requestNow().apply;
  assert.equal(mark.by, '777');
  assert.ok(mark.doneAt && /^[0-9a-f]{16}$/.test(mark.token));
  assert.deepEqual(mark.load, { name: loadOf(), day: ce.dayFrom(new Date(mark.doneAt)) });
  assert.deepEqual(mark.inbound.map((c) => c.verdict), ['add', 'add', 'add']);
  assert.deepEqual(mark.holdings.map((h) => h.verdict), ['add', 'add']);
  assert.equal(requestNow().inbound.length, 3, 'the rest of the request is kept as it was');
  assert.match(ce.approvalSummary(requestNow(), { decided: true }), new RegExp(`\nLoad ${catalogueLoad.label(loadOf(), { withRef: true })}\n`), 'the decided record names the load');
});

test('the one write is exactly three parts: ledger rows, the load\'s stock rows, the request\'s mark', async () => {
  reset();
  let sent = null;
  wrap('atomicWrite', async (real, ops) => { sent = ops.filter(Boolean); return real(ops); });
  await tapApprove();
  assert.deepEqual(sent.map((op) => [op.sheet, op.append ? `append ${op.append.length}` : `row ${op.row} col ${op.col}`]), [
    ['CatalogLedger', 'append 2'],
    ['CatalogStock', 'append 4'],
    ['ApprovalQueue', 'row 2 col 3'],
  ]);
  assert.equal(sent[1].append[0][8], loadOf(), 'column I carries the load');
});

test('a second tap after everything is saved writes nothing and says the same again', async () => {
  reset();
  await tapApprove();
  const n = countWrites();
  const again = await tapApprove();
  assert.equal(again.ok, true);
  assert.match(again.note, CLOSED(NOTE()), 'the reply says the entry was saved by an earlier approval');
  assert.deepEqual(n, { atomicWrite: 0, appendRows: 0, updateRange: 0, batchUpdateRanges: 0 });
  assert.deepEqual(stockCells(), DONE_STOCK());
  assert.equal(ledgerCells().length, 2);
});

test('a sheet that cannot be read stops the approval: nothing is decided and nothing is written', async () => {
  for (const name of ['CatalogStock', 'CatalogLedger', 'Customers']) {
    reset();
    readFails(name);
    const n = countWrites();
    const res = await tapApprove();
    assert.equal(res.ok, false, name);
    assert.equal(res.message, 'Nothing was saved: the catalogue sheets, the requests or the customer list could not be read right now (The service is currently unavailable.). Tap ✅ Approve again in a minute, from 🛂 Approvals.', name);
    assert.equal(n.atomicWrite, 0, name);
    mended();
    untouched();
  }
  // The decided requests are part of the reading too (who already holds what).
  reset();
  readFails('ApprovalQueue');
  assert.equal((await tapApprove()).ok, false);
  mended();
  untouched();
});

test('the write fails: NOTHING is in the sheets, on any of the three; the next tap saves all of it, once', async () => {
  reset();
  writeFails();
  const first = await tapApprove();
  // The answer did not say whether the write was applied: the reply keeps to what the sheets show.
  assert.deepEqual(first, { ok: false, message: UNCLEAR });
  untouched();

  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE() });
  assert.deepEqual(stockCells(), DONE_STOCK());
  assert.deepEqual(ledgerCells(), DONE_LEDGER());
});

test('the write answers with an error but landed: the request\'s own mark says so, and nothing is written again', async () => {
  reset();
  writeFails({ landed: true });
  const n = countWrites();
  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE() });
  assert.deepEqual(stockCells(), DONE_STOCK());
  assert.deepEqual(ledgerCells(), DONE_LEDGER());
  assert.equal(n.atomicWrite, 1, 'sent once');
  // …and a later tap finds it done.
  assert.match((await tapApprove()).note, CLOSED(NOTE()));
  assert.equal(ledgerCells().length, 2);
});

test('REVIEW 2: a refusal Google states (a quota, a request it would not take) reads "Nothing was saved"; any other error keeps to what the sheets show', async () => {
  const refused = Object.assign(new Error('Google Sheets is rate-limiting writes right now — wait one minute, then tap again.'), { code: 'SHEETS_QUOTA' });
  reset();
  writeFails({ error: refused });
  assert.deepEqual(await tapApprove(), { ok: false, message: 'Nothing was saved (Google Sheets is rate-limiting writes right now — wait one minute, then tap again.). Tap ✅ Approve again in a minute, from 🛂 Approvals.' });
  untouched();
  reset();
  writeFails({ error: Object.assign(new Error('Invalid requests[0].appendCells'), { code: 400 }) });
  assert.match((await tapApprove()).message, /^Nothing was saved \(Invalid requests\[0\]\.appendCells\)\. Tap ✅ Approve again/);
  untouched();
  reset();
  writeFails({ error: new Error('socket hang up') });
  assert.match((await tapApprove()).message, /^Nothing is saved as far as the sheets show right now \(socket hang up\)\. Wait a minute, then tap ✅ Approve again/);
  untouched();
});

test('the write errors and the request cannot be read back: the admin is told to tap again, and that tap never writes twice', async () => {
  // It had landed.
  reset();
  writeFails({ landed: true });
  readFails('ApprovalQueue', 3); // 1: the decided requests · 2: the request's own cell · 3: the read-back
  const first = await tapApprove();
  assert.equal(first.ok, false);
  assert.match(first.message, /^The entry was sent to the sheets, the answer was not clear, and the request could not be read back to see \(The service is currently unavailable\.\)\. Tap ✅ Approve again in a minute, from 🛂 Approvals\. Nothing is written twice\.$/);
  mended();
  const n = countWrites();
  assert.match((await tapApprove()).note, CLOSED(NOTE()));
  assert.equal(n.atomicWrite, 0, 'it was saved: the mark is there');
  assert.deepEqual(stockCells(), DONE_STOCK());
  assert.equal(ledgerCells().length, 2);

  // It had not landed.
  reset();
  writeFails();
  readFails('ApprovalQueue', 3);
  assert.equal((await tapApprove()).ok, false);
  mended();
  untouched();
  assert.deepEqual(await tapApprove(), { ok: true, note: NOTE() });
  assert.deepEqual(stockCells(), DONE_STOCK());
  assert.deepEqual(ledgerCells(), DONE_LEDGER());
});

test('REVIEW: another catalogue request moves the same row between a failed tap and the next: no copy is lost, none is counted twice', async () => {
  // 7001 Big at Store One: 5 with us, nobody holds one. The entry: First Buyer holds 1.
  reset({ stock: [['7001', 'Big', 'Store One', 5, 5, 0, 0, '']], lines: '7001, Big, Store One, 1, First Buyer' });
  writeFails();
  assert.equal((await tapApprove()).ok, false);
  // Before the second tap a supply of 1 to Second Buyer is approved on the same row (with customers 0 → 1).
  await withCatalogueLock(async () => {
    const row = await stockRepo.find('7001', 'Big', 'Store One', '');
    await stockRepo.updateQty(row.rowIndex, row.in_office_qty - 1, row.with_customers_qty + 1, row.with_marketers_qty);
    await ledgerRepo.append({ design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 1, action: 'supply', recipientType: 'customer', recipientName: 'Second Buyer', status: 'active', dateOut: '2026-12-04T10:00:00.000Z', approvalRequestId: 'REQ-SUPPLY' });
  });
  // The three-step build read "with customers = 1 = my new number" as its own
  // write having landed, wrote nothing, and reported "1 customer line added".
  assert.deepEqual(await tapApprove(), { ok: true, note: `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(loadOf(), { withRef: true })}\n1 customer line added` });
  assert.deepEqual(stockCells(), [
    ['7001', 'Big', 'Store One', 5, 4, 1, 0, ''],        // the supply's copy, on earlier stock
    [7001, 'Big', 'Store One', 1, 0, 1, 0, loadOf()],     // this entry's, on its own load
  ]);
  assert.deepEqual(ledgerCells().map((r) => r[6]).sort(), ['First Buyer', 'Second Buyer'], 'one ledger row each');
});

test('CAT-L1: an entry made under the old rule (a count) is not applied; it may be rejected', async () => {
  const old = {
    action: 'catalog_entry', source: 'typed', entryHash: 'h-old',
    counts: [{ line: 1, design: '7001', size: 'Big', place: 'Store One', qty: 3, was: 1 }], holdings: [], requestedBy: '4242', date: '2026-12-04',
  };
  reset({ aj: old });
  const n = countWrites();
  assert.deepEqual(await tapApprove(), { ok: false, message: 'Nothing was saved: this entry was made under the old rule (its lines replace a count). A catalogue entry now adds a new load. Tap ❌ Reject, then enter it again.' });
  assert.equal(n.atomicWrite, 0);
  mended();
  untouched();
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }), { ok: true });
});

test('CAT-L1: the same lines approved already are refused at the approval too (the backstop), naming the load they made', async () => {
  reset({ lines: '7002, Big, Office Two, 5' });
  const mine = requestNow();
  const earlier = { ...mine, apply: { doneAt: new Date().toISOString(), load: { name: loadOf('7A31B2C4-0000'), day: '2026-12-05' } } };
  reset({ lines: '7002, Big, Office Two, 5', queue: [['7A31B2C4-0000', '4343', JSON.stringify(earlier), 'x', 'approved', '2026-12-05T09:00:00.000Z', new Date().toISOString(), '777']] });
  const n = countWrites();
  const res = await tapApprove();
  assert.deepEqual(res, { ok: false, message: 'These lines were already loaded on 05-Dec-2026 (R-7A31). Nothing was added. Tap ❌ Reject to close this request.' });
  assert.equal(n.atomicWrite, 0);
  mended();
  untouched();
});

test('CAT-L1 F2: lines approved under the old rule (a CAT-E1 count) in the window are refused at the approval too', async () => {
  reset({ lines: '7002, Big, Office Two, 5' });
  const mine = requestNow();
  // The CAT-E1 request of the day before: the same line as a count, its old fingerprint.
  const oldAj = {
    action: 'catalog_entry', source: 'typed', entryHash: ce.legacyHash(mine),
    counts: [{ line: 1, design: '7002', size: 'Big', place: 'Office Two', qty: 5, was: 9 }], holdings: [],
    apply: { doneAt: new Date().toISOString(), counts: [{ line: 1, verdict: 'set' }], holdings: [] },
  };
  reset({ lines: '7002, Big, Office Two, 5', queue: [['6C2D3E4F-0000', '4343', JSON.stringify(oldAj), 'x', 'approved', '2026-12-04T09:00:00.000Z', new Date().toISOString(), '777']] });
  const n = countWrites();
  const res = await tapApprove();
  assert.equal(res.ok, false);
  assert.match(res.message, /^These lines were already loaded on .+ \(R-6C2D\)\. Nothing was added\. Tap ❌ Reject to close this request\.$/);
  assert.equal(n.atomicWrite, 0);
  mended();
  untouched();
});

test('CAT-L1 F1: an approved entry that added nothing does not block the same lines at the approval', async () => {
  reset({ lines: '7002, Big, Office Two, 5' });
  const mine = requestNow();
  const earlier = { ...mine, apply: { doneAt: new Date().toISOString(), load: { name: loadOf('7A31B2C4-0000'), day: '2026-12-05' }, inbound: [], holdings: [] } };
  reset({ lines: '7002, Big, Office Two, 5', queue: [['7A31B2C4-0000', '4343', JSON.stringify(earlier), 'x', 'approved', '2026-12-05T09:00:00.000Z', new Date().toISOString(), '777']] });
  const res = await tapApprove();
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(stockCells().slice(-1), [[7002, 'Big', 'Office Two', 5, 5, 0, 0, loadOf()]]);
});

test('a customer who holds that catalogue on record by the time of approval is not added again; the request is still closed', async () => {
  const held = [['CLG-OLD', '7001', 'Big', 'Store One', 2, 'supply', 'customer', 'First Buyer', 'active', '2026-07-15T10:00:00.000Z', '', '4242', '777', 'R-OLD', '', '2026-07-15T10:00:00.000Z']];
  reset({ ledger: held, lines: '7001, Big, Store One, 2, First Buyer, 15-Jul-2026' });
  const res = await tapApprove();
  assert.equal(res.note, '📥 Catalogue entry closed.\nNothing was added.\n\n⚠️ Left as they were (1):\n1. First Buyer already holds 7001 Big on record.');
  assert.equal(ledgerCells().length, 1, 'no second ledger row');
  assert.deepEqual(stockCells(), BEFORE());
  assert.ok(requestNow().apply.doneAt, 'the request is marked: what was left is on its record');
});

test('rejecting: allowed while nothing is saved (also after a failed write), refused once it is saved', async () => {
  reset();
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }), { ok: true }, 'no approval was ever started');

  writeFails();
  await tapApprove();
  mended();
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }), { ok: true }, 'a failed write left nothing behind');

  await tapApprove();
  assert.deepEqual(await applyService.rejectable({ requestId: R, aj: requestNow() }),
    { ok: false, message: 'this entry is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.' });
});

test('the request\'s mark written over by another write of the same cell: the ledger rows still say it was saved', async () => {
  reset();
  await tapApprove();
  // Another writer read the cell before the approval and wrote it back after: the mark is gone.
  const row = sheets._store.get('ApprovalQueue')[1];
  const without = JSON.parse(row[2]);
  delete without.apply;
  row[2] = JSON.stringify(without);

  assert.equal((await applyService.rejectable({ requestId: R, aj: requestNow() })).ok, false, 'not rejectable: its customer lines are on the ledger');
  const n = countWrites();
  assert.deepEqual(await tapApprove(), { ok: true, note: '📥 Catalogue entry saved by an earlier approval. Nothing was written again.' });
  assert.equal(n.atomicWrite, 0);
  assert.deepEqual(stockCells(), DONE_STOCK());
  assert.equal(ledgerCells().length, 2);

  // With a catalogue sheet unreadable, an entry is not assumed unsaved.
  for (const name of ['CatalogLedger', 'CatalogStock']) {
    readFails(name);
    const res = await applyService.rejectable({ requestId: R, aj: requestNow() });
    assert.equal(res.ok, false, name);
    assert.match(res.message, /^the catalogue sheets could not be read to see whether this entry was saved/, name);
    mended();
  }
});

test('CAT-L1: an entry with no customer lines whose mark was written over: its load\'s stock rows say it was saved (no second load)', async () => {
  reset({ lines: '7002, Big, Office Two, 5\n7003, Small, Store One, 2' });
  await tapApprove();
  const row = sheets._store.get('ApprovalQueue')[1];
  const without = JSON.parse(row[2]);
  delete without.apply;
  row[2] = JSON.stringify(without);
  assert.equal(ledgerCells().length, 0, 'no ledger row to witness it');
  assert.equal((await applyService.rejectable({ requestId: R, aj: requestNow() })).ok, false, 'not rejectable: its load is on the stock sheet');
  const n = countWrites();
  assert.deepEqual(await tapApprove(), { ok: true, note: '📥 Catalogue entry saved by an earlier approval. Nothing was written again.' });
  assert.equal(n.atomicWrite, 0);
  assert.equal(stockCells().filter((r) => r[7] === loadOf()).length, 2, 'one load, written once');
});

test('a request whose cell cannot be read as JSON is never written over', async () => {
  reset({ lines: '7002, Big, Office Two, 5' });
  const aj = requestNow();
  sheets._store.get('ApprovalQueue')[1][2] = '{"action":"catalog_entry", broken';
  const res = await applyService.apply({ requestId: R, approvedBy: '777', requestedBy: '4242', aj });
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was saved: the request could not be read right now/);
  assert.equal(sheets._store.get('ApprovalQueue')[1][2], '{"action":"catalog_entry", broken');
  assert.deepEqual(stockCells(), BEFORE());
  // A request that is gone from the sheet: nothing is written either.
  sheets._store.set('ApprovalQueue', [QUEUE_H]);
  assert.deepEqual(await applyService.apply({ requestId: R, approvedBy: '777', requestedBy: '4242', aj }),
    { ok: false, message: 'Nothing was saved: the request is no longer on the approvals sheet.' });
  assert.equal(await queueRepo.actionJSONOp('NOPE', { x: 1 }), null);
});

test('CAT-L1: two entries approved on one day for the same design make TWO loads that do not touch each other', async () => {
  reset({ lines: '7001, Big, Store One, 3' });
  const other = ce.toActionJSON(ce.read(ce.rowsFromText('7001, Big, Store One, 5'), CTX()), { userId: '4343', source: 'typed', date: '2026-12-04' });
  sheets._store.get('ApprovalQueue').push(['REQ-2', '4343', JSON.stringify(other), 'x', 'pending', '2026-12-04T09:01:00.000Z', '', '']);
  const [a, b] = await Promise.all([
    tapApprove(),
    applyService.apply({ requestId: 'REQ-2', approvedBy: '777', requestedBy: '4343', aj: other }),
  ]);
  assert.equal(a.note, `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(loadOf(R), { withRef: true })}\n1 line came in`);
  assert.equal(b.note, `📥 Catalogue entry saved.\nLoad ${catalogueLoad.label(loadOf('REQ-2'), { withRef: true })}\n1 line came in`);
  assert.notEqual(loadOf(R), loadOf('REQ-2'));
  assert.deepEqual(stockCells(), [
    ...BEFORE(),
    [7001, 'Big', 'Store One', 3, 3, 0, 0, loadOf(R)],
    [7001, 'Big', 'Store One', 5, 5, 0, 0, loadOf('REQ-2')],
  ], 'each load is a row of its own; the earlier stock is not touched');
});

test('REVIEW: another write of the request\'s own cell (a 🔔 reminder\'s mark) waits for the approval\'s write: neither writes over the other', async () => {
  reset();
  let arrived;
  let release;
  const inWrite = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  wrap('atomicWrite', async (real, ops) => { arrived(); await gate; return real(ops); });
  const approving = tapApprove();
  await inWrite;
  // The approval has read the request and is sending its write. A reminder's
  // mark is asked for now: it must not read the cell before the write lands.
  const nudging = queueRepo.updateActionJSON(R, { nudges: [{ by: '4242', at: '2026-12-04T10:00:00.000Z' }] });
  await new Promise((r) => setImmediate(r));
  assert.equal(requestNow().nudges, undefined, 'the reminder\'s mark waits');
  release();
  const res = await approving;
  await nudging;
  mended();
  assert.equal(res.ok, true);
  const cell = requestNow();
  assert.ok(cell.apply && cell.apply.doneAt, 'the approval\'s mark is there');
  assert.deepEqual(cell.nudges, [{ by: '4242', at: '2026-12-04T10:00:00.000Z' }], 'and so is the reminder\'s');
  // The other order: a reminder first, the approval after it.
  reset();
  await queueRepo.updateActionJSON(R, { nudges: [{ by: '4242', at: '2026-12-04T10:00:00.000Z' }] });
  assert.equal((await tapApprove()).ok, true);
  assert.ok(requestNow().apply.doneAt);
  assert.equal(requestNow().nudges.length, 1);
});

/* ── the third review of 04-Dec-2026 ───────────────────────────────────── */

test('CAT-L1: earlier stock held on TWO rows no longer stops a line: the load is a row of its own, and neither earlier row is touched', async () => {
  // A second row for 7001 Big at Store One was typed in by hand after the entry was made.
  reset({ stock: [...STOCK, ['7001', 'Big', 'STORE  ONE', 5, 5, 0, 0, '']] });
  const res = await tapApprove();
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(stockCells().slice(0, 3), [...BEFORE(), ['7001', 'Big', 'STORE  ONE', 5, 5, 0, 0, '']]);
  assert.deepEqual(stockCells().slice(3), DONE_STOCK().slice(2));
  assert.deepEqual(ledgerCells(), DONE_LEDGER());
});

test('REVIEW 3: "saved by an earlier approval on <day>" names the day in LAGOS', async () => {
  reset();
  await tapApprove();
  // The write was made at 23:30 UTC on 04-Dec: 00:30 on 05-Dec in Lagos.
  const cell = requestNow();
  cell.apply.doneAt = '2026-12-04T23:30:00.000Z';
  sheets._store.get('ApprovalQueue')[1][2] = JSON.stringify(cell);
  const again = await tapApprove();
  assert.equal(again.ok, true);
  assert.match(again.note, /\nℹ️ It was saved by an earlier approval on 05-Dec-26\. This tap closed the request and wrote nothing again\.$/);
});
