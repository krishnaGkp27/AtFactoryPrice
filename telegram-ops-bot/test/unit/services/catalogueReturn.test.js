'use strict';

/**
 * FIX-CATRETURN (04-Dec-2026) — what an approved ↩️ Return Catalog writes,
 * against in-memory sheets.
 *
 * The review of the catalogue entry door found the return wrong in three
 * ways (each pinned below as it now behaves):
 *   - a catalogue returned to ANOTHER place than it was given from moved no
 *     number at all, or wrote a count below zero at the return place;
 *   - a sheet that failed to read in the middle of a return closed the
 *     request with part of it done;
 *   - the ledger row and the numbers were two writes, so one could land
 *     without the other.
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

const sheets = createFakeSheets({ CatalogStock: [STOCK_H], CatalogLedger: [LEDGER_H] });
installFakeSheets(sheets);

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const stockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const ledgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));
const cr = require(path.join(SRC, 'services/catalogueReturn'));

const out = (id, design, size, place, qty, type, who, status = 'active') =>
  [id, design, size, place, qty, type === 'marketer' ? 'loan' : 'supply', type, who, status, '2026-08-06T10:00:00.000Z', '', '4242', '888', `R-${id}`, '', '2026-08-06T10:00:00.000Z'];

let originals = null;
function mended() { if (originals) { Object.assign(sheetsClient, originals); originals = null; } }
function wrap(method, impl) {
  if (!originals) originals = {};
  if (!originals[method]) originals[method] = sheetsClient[method];
  const real = sheetsClient[method];
  sheetsClient[method] = (...args) => impl(real, ...args);
}
function reset(stock, ledger) {
  mended();
  sheets._store.set('CatalogStock', [STOCK_H, ...stock.map((r) => [...r, ''])]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger.map((r) => [...r])]);
  stockRepo.invalidateCache();
  ledgerRepo.invalidateCache();
}
const stockCells = () => sheets._store.get('CatalogStock').slice(1).map((r) => r.slice(0, 7));
const ledgerState = () => sheets._store.get('CatalogLedger').slice(1).map((r) => [r[0], r[8], r[12]]);
const approve = (aj) => cr.apply({ requestId: 'REQ-RET', approvedBy: '777', aj: { action: 'catalog_return', ...aj } });

test('back to the place it was given from: the count out goes down, "with us" goes up, the ledger row is returned; the plain case says nothing extra', async () => {
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.deepEqual(res, { ok: true, note: '' });
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 3, 0, 0]]);
  assert.deepEqual(ledgerState(), [['L1', 'returned', '777']]);
  assert.match(sheets._store.get('CatalogLedger')[1][10], /^\d{4}-\d{2}-\d{2}T/, 'the day it came back is written');
});

test('REVIEW: back to ANOTHER place that has no row: the place it was given from stops counting it out, and the return place gets a row with it', async () => {
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }], returnWarehouse: 'Office Two' });
  // REVIEW 3 — a row the return ADDED is named, so the same copies are not also counted on another row by hand.
  assert.deepEqual(res, { ok: true, note: 'ℹ️ A new row was added to the stock sheet: 7001 Big at Office Two, earlier stock · 2 with us.' });
  assert.deepEqual(stockCells(), [
    ['7001', 'Big', 'Store One', 1, 1, 0, 0],
    [7001, 'Big', 'Office Two', 2, 2, 0, 0],
  ], 'before the fix nothing moved: 2 stayed "with customers" at Store One with nobody named, and the 2 that came back were on no row');
  assert.deepEqual(ledgerState(), [['L1', 'returned', '777']]);
});

test('REVIEW: back to another place that HAS a row: no count goes below zero there, and the place it was given from is the one lowered', async () => {
  reset(
    [['7001', 'Big', 'Store One', 3, 1, 2, 0], ['7001', 'Big', 'Office Two', 1, 1, 0, 0]],
    [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  await approve({ returnItems: [{ ledgerId: 'L1' }], returnWarehouse: 'Office Two' });
  assert.deepEqual(stockCells(), [
    ['7001', 'Big', 'Store One', 1, 1, 0, 0],
    ['7001', 'Big', 'Office Two', 3, 3, 0, 0],
  ], 'before the fix: Office Two read 3 with us and -2 with customers, Store One still 2 with customers');
});

test('a marketer\'s loan lowers "with marketers"; two lines on the same rows add up in one write', async () => {
  reset(
    [['7001', 'Big', 'Store One', 6, 1, 2, 3]],
    [out('L1', '7001', 'Big', 'Store One', 2, 'marketer', 'Field One'), out('L2', '7001', 'Big', 'Store One', 1, 'marketer', 'Field One'), out('L3', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer')]);
  let writes = 0;
  wrap('atomicWrite', (real, ops) => { writes += 1; return real(ops); });
  await approve({ returnItems: [{ ledgerId: 'L1' }, { ledgerId: 'L2' }, { ledgerId: 'L3' }, { ledgerId: 'L1' }] });
  mended();
  assert.equal(writes, 1);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 6, 5, 1, 0]], 'a ledger row named twice in one request comes back once');
  assert.deepEqual(ledgerState().map((r) => r[1]), ['returned', 'returned', 'returned']);
});

test('a count is never written below zero: the stock sheet counted fewer out than came back, so it becomes 0 and the admin is told', async () => {
  reset([['7001', 'Big', 'Store One', 2, 1, 1, 0]], [out('L1', '7001', 'Big', 'Store One', 3, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.equal(res.note, '⚠️ The stock sheet counted 1 with customers for 7001 Big at Store One, earlier stock, and 3 came back: that count is 0 now.');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 4, 0, 0]], 'all 3 are back with us; "with customers" is 0, not -2');

  // The place it was given from has no row at all (deleted by hand, or spelled another way).
  reset([], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  const none = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.equal(none.note,
    '⚠️ The stock sheet has no row for 7001 Big at Store One, earlier stock, the place these catalogues were given from, so no count was lowered there. If another row still counts them out, lower that count in the sheet. This return has counted them with us already.\n'
    + 'ℹ️ A new row was added to the stock sheet: 7001 Big at Store One, earlier stock · 2 with us.');
  assert.deepEqual(stockCells(), [[7001, 'Big', 'Store One', 2, 2, 0, 0]], 'the catalogues that came back are counted with us');
});

test('REVIEW: a sheet that cannot be read stops the whole return before anything is written (it used to close the request part-done)', async () => {
  const ledger = [out('L1', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer'), out('L2', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer')];
  for (const sheet of ['CatalogStock', 'CatalogLedger']) {
    reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], ledger);
    wrap('readRange', async (real, name, ...rest) => { if (name === sheet) throw new Error('The service is currently unavailable.'); return real(name, ...rest); });
    const res = await approve({ returnItems: [{ ledgerId: 'L1' }, { ledgerId: 'L2' }] });
    mended();
    assert.deepEqual(res, { ok: false, message: 'Nothing was changed: the catalogue sheets could not be read right now (The service is currently unavailable.). Tap ✅ Approve again in a minute, from 🛂 Approvals.' }, sheet);
    assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 1, 2, 0]], sheet);
    assert.deepEqual(ledgerState().map((r) => r[1]), ['active', 'active'], sheet);
  }
});

test('REVIEW: the one write fails: NOTHING is changed (no ledger row returned without its numbers), and the next ✅ Approve does all of it once', async () => {
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  let failed = false;
  wrap('atomicWrite', async (real, ops) => { if (!failed) { failed = true; throw new Error('The service is currently unavailable.'); } return real(ops); });
  const first = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  // The answer did not say whether the write was applied: the reply keeps to what the sheets show.
  assert.deepEqual(first, { ok: false, message: 'Nothing is changed as far as the sheets show right now (The service is currently unavailable.). Wait a minute, then tap ✅ Approve again from 🛂 Approvals: a line that did arrive late is not written again.' });
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 1, 2, 0]]);
  assert.deepEqual(ledgerState().map((r) => r[1]), ['active']);
  const second = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  mended();
  assert.equal(second.ok, true);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 3, 0, 0]]);
});

test('the write answered with an error but DID land: it is recognised, and a second tap writes nothing again', async () => {
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  let first = true;
  wrap('atomicWrite', async (real, ops) => { await real(ops); if (first) { first = false; throw new Error('The service is currently unavailable.'); } });
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.deepEqual(res, { ok: true, note: '' });
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 3, 0, 0]]);
  const again = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  mended();
  assert.deepEqual(again, { ok: true, note: 'ℹ️ Nothing was written: no catalogue of this request is still out on the ledger.' });
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 3, 0, 0]], 'not added a second time');

  // The answer was not clear AND the ledger cannot be read back: the request waits, and says why.
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  let reads = 0;
  wrap('atomicWrite', async () => { throw new Error('socket hang up'); });
  wrap('readRange', async (real, name, ...rest) => {
    if (name === 'CatalogLedger') { reads += 1; if (reads > 1) throw new Error('The service is currently unavailable.'); }
    return real(name, ...rest);
  });
  const unclear = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  mended();
  assert.equal(unclear.ok, false);
  assert.match(unclear.message, /^The return was sent to the sheets, the answer was not clear, and the ledger could not be read back to see \(.*\)\. Tap ✅ Approve again in a minute, from 🛂 Approvals\. Nothing is written twice\.$/);
});

test('one line already returned and one no longer on the ledger: the rest is done, and the reply says which were passed over', async () => {
  reset(
    [['7001', 'Big', 'Store One', 4, 1, 3, 0]],
    [out('L1', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer', 'returned'), out('L2', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }, { ledgerId: 'L2' }, { ledgerId: 'L-GONE' }] });
  assert.equal(res.ok, true);
  assert.equal(res.note, 'ℹ️ 1 catalogue line was already marked returned. Nothing was written for it.\n⚠️ 1 catalogue line is no longer on the ledger. Nothing was written for it.');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 3, 1, 0]]);
});

test('the plan is pure: the same read gives the same writes, and a return with nothing to do writes nothing', () => {
  const stock = [{ rowIndex: 2, design: '7001', catalog_size: 'Big', warehouse: 'Store One', in_office_qty: 1, with_customers_qty: 2, with_marketers_qty: 0 }];
  const ledger = [{ rowIndex: 2, ledger_id: 'L1', design: '7001', catalog_size: 'big', warehouse: 'store one', quantity: 2, recipient_type: 'customer', status: 'active' }];
  const p = cr.plan({ returnItems: [{ ledgerId: 'L1' }] }, { stock, ledger });
  assert.deepEqual(p.updates, [{ rowIndex: 2, inOffice: 3, withCustomers: 0, withMarketers: 0 }], 'the row is found whatever the letter case');
  assert.deepEqual([p.done.length, p.missing.length, p.copies, p.short.length], [1, 0, 2, 0]);
  const none = cr.plan({ returnItems: [] }, { stock, ledger });
  assert.deepEqual([none.done.length, none.updates.length, none.missing.length], [0, 0, 0]);
  assert.equal(cr.note(none), '');
});

/* ── the second review of 04-Dec-2026 ─────────────────────────────────── */

test('REVIEW 2: the return finds the SAME row the entry door wrote to: doubled spaces, letter case and characters that cannot be seen do not hide it', async () => {
  // A stock row typed by hand with two spaces; the ledger carries the place as the register spells it.
  const zw = String.fromCharCode(0x200b);
  for (const place of ['Store  One', `Store${zw} One`, 'STORE ONE']) {
    reset([['7001', 'Big', place, 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
    const res = await approve({ returnItems: [{ ledgerId: 'L1' }], returnWarehouse: 'Store One' });
    assert.deepEqual(res, { ok: true, note: '' }, JSON.stringify(place));
    assert.deepEqual(stockCells(), [['7001', 'Big', place, 3, 3, 0, 0]],
      'before the fix a SECOND row "Store One" was added and the old row kept 2 with customers');
  }
});

test('REVIEW 2: two lines against one short count say the count as the sheet held it, once (it read "counted 0 … 1 came back")', async () => {
  reset([['7001', 'Big', 'Store One', 3, 2, 1, 0]],
    [out('L1', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer'), out('L2', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }, { ledgerId: 'L2' }] });
  assert.equal(res.note, '⚠️ The stock sheet counted 1 with customers for 7001 Big at Store One, earlier stock, and 2 came back: that count is 0 now.');
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 4, 4, 0, 0]]);

  // No row at the place they were given from: said once for both lines.
  reset([], [out('L1', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer'), out('L2', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer')]);
  const none = await approve({ returnItems: [{ ledgerId: 'L1' }, { ledgerId: 'L2' }] });
  const said = none.note.split('\n');
  assert.equal(said.length, 2, 'once for both lines, and the one row that was added');
  assert.match(said[0], /^⚠️ The stock sheet has no row for 7001 Big at Store One, earlier stock, the place these catalogues were given from/);
  assert.match(said[1], /A new row was added to the stock sheet: 7001 Big at Store One, earlier stock · 2 with us\.$/);
});

test('REVIEW 2: a ledger line that is neither active nor returned is named by its own status, not called "already returned"', async () => {
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]],
    [out('L1', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer', 'lost'), out('L2', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }, { ledgerId: 'L2' }] });
  assert.equal(res.note, '⚠️ 1 catalogue line is marked "lost" on the ledger, not active. Nothing was written for it.');
  assert.deepEqual(ledgerState().map((r) => r[1]), ['lost', 'returned']);
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 2, 1, 0]]);
  // Only such a line on the request: nothing is written, and the reply does not claim it came back.
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 1, 'customer', 'First Buyer', 'lost')]);
  const only = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.equal(only.note, 'ℹ️ Nothing was written: no catalogue of this request is still out on the ledger.\n⚠️ 1 catalogue line is marked "lost" on the ledger, not active. Nothing was written for it.');
});

test('REVIEW 2: a refusal Google states reads "Nothing was changed"; any other error keeps to what the sheets show', async () => {
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  wrap('atomicWrite', async () => { throw Object.assign(new Error('Google Sheets is rate-limiting writes right now'), { code: 'SHEETS_QUOTA' }); });
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  mended();
  assert.deepEqual(res, { ok: false, message: 'Nothing was changed (Google Sheets is rate-limiting writes right now). Tap ✅ Approve again in a minute, from 🛂 Approvals.' });
});

/* ── the third review of 04-Dec-2026 ───────────────────────────────────── */

const TWICE = 'Nothing was changed: the CatalogStock sheet holds 7001 Big at Store One, earlier stock, in 2 rows (rows 2 and 3). Make them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.';

test('REVIEW 3: the place a catalogue was given from is on TWO rows of the stock sheet: the return chooses neither, writes nothing, names the rows and waits', async () => {
  // `Store One` and `Store  One` (a doubled space typed by hand). Before: the first of them was lowered,
  // whichever of the two really counted the copies out.
  const two = [['7001', 'Big', 'Store One', 4, 4, 0, 0], ['7001', 'Big', 'Store  One', 5, 3, 2, 0]];
  reset(two, [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  let writes = 0;
  wrap('atomicWrite', (real, ops) => { writes += 1; return real(ops); });
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.deepEqual(res, { ok: false, message: TWICE });
  assert.equal(writes, 0);
  assert.deepEqual(stockCells(), two);
  assert.deepEqual(ledgerState(), [['L1', 'active', '888']], 'the catalogue is still out on the ledger');

  // The place it comes BACK to is the one on two rows: the same.
  reset([['7001', 'Big', 'Office Two', 3, 1, 2, 0], ...two], [out('L1', '7001', 'Big', 'Office Two', 2, 'customer', 'First Buyer')]);
  const back = await approve({ returnItems: [{ ledgerId: 'L1' }], returnWarehouse: 'store one' });
  assert.equal(back.ok, false);
  assert.equal(back.message, 'Nothing was changed: the CatalogStock sheet holds 7001 Big at store one, earlier stock, in 2 rows (rows 3 and 4). Make them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.');
  assert.equal(writes, 0);
  mended();

  // An admin makes them one row: the same ✅ Approve now does all of it.
  reset([['7001', 'Big', 'Store One', 9, 7, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  assert.deepEqual(await approve({ returnItems: [{ ledgerId: 'L1' }] }), { ok: true, note: '' });
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 9, 9, 0, 0]]);
});

test('REVIEW 3: two rows of a design + size + place this return does not touch hold nothing up; a return with nothing left to do is not refused for them either', async () => {
  const other = [['7002', 'Big', 'Store One', 4, 4, 0, 0], ['7002', 'Big', 'STORE ONE', 1, 1, 0, 0]];
  reset([['7001', 'Big', 'Store One', 3, 1, 2, 0], ...other], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  assert.deepEqual(await approve({ returnItems: [{ ledgerId: 'L1' }] }), { ok: true, note: '' });
  assert.deepEqual(stockCells(), [['7001', 'Big', 'Store One', 3, 3, 0, 0], ...other]);

  // Everything already returned, at a place that is on two rows: nothing to write, so nothing to refuse.
  reset([['7001', 'Big', 'Store One', 4, 4, 0, 0], ['7001', 'Big', 'Store  One', 5, 3, 2, 0]], [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer', 'returned')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.equal(res.ok, true);
  assert.match(res.note, /^ℹ️ Nothing was written: no catalogue of this request is still out on the ledger\./);
});

test('REVIEW 3: the plan names every doubled place it would read or write, once; the refusal stays one short message', () => {
  const row = (rowIndex, design, place, inOffice, out_) => ({ rowIndex, design, catalog_size: 'Big', warehouse: place, in_office_qty: inOffice, with_customers_qty: out_, with_marketers_qty: 0 });
  const led = (id, design, place) => ({ rowIndex: 2, ledger_id: id, design, catalog_size: 'Big', warehouse: place, quantity: 1, recipient_type: 'customer', status: 'active' });
  const stock = [];
  const ledger = [];
  for (let i = 0; i < 5; i += 1) {
    stock.push(row(2 + i * 2, `70${i}`, 'Store One', 1, 1), row(3 + i * 2, `70${i}`, 'store one', 1, 1));
    ledger.push(led(`L${i}`, `70${i}`, 'Store One'), led(`M${i}`, `70${i}`, 'Store One'));
  }
  const p = cr.plan({ returnItems: ledger.map((l) => ({ ledgerId: l.ledger_id })) }, { stock, ledger });
  assert.deepEqual(p.doubled.map((d) => [d.design, d.rows.map((r) => r.rowIndex)]), [['700', [2, 3]], ['701', [4, 5]], ['702', [6, 7]], ['703', [8, 9]], ['704', [10, 11]]]);
  const text = cr.doubledRefusal(p);
  assert.equal(text,
    'Nothing was changed: the CatalogStock sheet holds 700 Big at Store One, earlier stock, in 2 rows (rows 2 and 3); '
    + 'the CatalogStock sheet holds 701 Big at Store One, earlier stock, in 2 rows (rows 4 and 5); '
    + 'the CatalogStock sheet holds 702 Big at Store One, earlier stock, in 2 rows (rows 6 and 7), and 2 more. '
    + 'Make each of them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.');
  assert.equal(cr.doubledRefusal(cr.plan({ returnItems: [] }, { stock, ledger })), '');
});

/* ── CAT-L1 (05-Dec-2026): a returned catalogue goes back to the load it came from ── */

const DEC = '05-Dec-2026 · R-4F72A1C3';
/** Stock rows with their load (column I): [design, size, place, total, office, customers, marketers, load]. */
function resetLoads(stock, ledger) {
  mended();
  sheets._store.set('CatalogStock', [STOCK_H, ...stock.map((r) => [...r.slice(0, 7), '', r[7] || ''])]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger.map((r) => [...r])]);
  stockRepo.invalidateCache();
  ledgerRepo.invalidateCache();
}
/** A ledger line taken from a load (column Q). */
const outOf = (load, ...a) => [...out(...a), load];
const withLoads = () => sheets._store.get('CatalogStock').slice(1).map((r) => [String(r[2]), r[4], r[5], r[6], r[8] || '']);

test('CAT-L1: back to the same place: the load\'s own row, never the earlier-stock row beside it', async () => {
  resetLoads([['7001', 'Big', 'Store One', 4, 4, 0, 0, ''], ['7001', 'Big', 'Store One', 6, 4, 2, 0, DEC]],
    [outOf(DEC, 'L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  assert.deepEqual(await approve({ returnItems: [{ ledgerId: 'L1' }] }), { ok: true, note: '' });
  assert.deepEqual(withLoads(), [['Store One', 4, 0, 0, ''], ['Store One', 6, 0, 0, DEC]]);
  assert.deepEqual(ledgerState(), [['L1', 'returned', '777']]);
});

test('CAT-L1: a line of earlier stock goes back to earlier stock, though the place also holds a load', async () => {
  resetLoads([['7001', 'Big', 'Store One', 5, 3, 2, 0, ''], ['7001', 'Big', 'Store One', 6, 6, 0, 0, DEC]],
    [out('L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  assert.deepEqual(await approve({ returnItems: [{ ledgerId: 'L1' }] }), { ok: true, note: '' });
  assert.deepEqual(withLoads(), [['Store One', 5, 0, 0, ''], ['Store One', 6, 0, 0, DEC]]);
});

test('CAT-L1: back to ANOTHER place that holds that load: its row there; another load\'s row there is left alone', async () => {
  resetLoads([
    ['7001', 'Big', 'Store One', 2, 0, 2, 0, DEC],
    ['7001', 'Big', 'Office Two', 3, 3, 0, 0, ''],
    ['7001', 'Big', 'Office Two', 1, 1, 0, 0, DEC],
  ], [outOf(DEC, 'L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  assert.deepEqual(await approve({ returnItems: [{ ledgerId: 'L1' }], returnWarehouse: 'Office Two' }), { ok: true, note: '' });
  assert.deepEqual(withLoads(), [['Store One', 0, 0, 0, DEC], ['Office Two', 3, 0, 0, ''], ['Office Two', 3, 0, 0, DEC]]);
});

test('CAT-L1: back to another place with no row of that load: a row of THAT load is added there and named; the earlier-stock row there is not taken', async () => {
  resetLoads([['7001', 'Big', 'Store One', 2, 0, 2, 0, DEC], ['7001', 'Big', 'Office Two', 3, 3, 0, 0, '']],
    [outOf(DEC, 'L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }], returnWarehouse: 'Office Two' });
  assert.deepEqual(res, { ok: true, note: `ℹ️ A new row was added to the stock sheet: 7001 Big at Office Two, load ${DEC} · 2 with us.` });
  assert.deepEqual(withLoads(), [['Store One', 0, 0, 0, DEC], ['Office Two', 3, 0, 0, ''], ['Office Two', 2, 0, 0, DEC]]);
});

test('CAT-L1: the load\'s row is missing at the place it was given from: no other load\'s count is lowered on a guess, and the reply names the load', async () => {
  resetLoads([['7001', 'Big', 'Store One', 5, 3, 2, 0, '']],
    [outOf(DEC, 'L1', '7001', 'Big', 'Store One', 2, 'customer', 'First Buyer')]);
  const res = await approve({ returnItems: [{ ledgerId: 'L1' }] });
  assert.equal(res.ok, true);
  assert.match(res.note, new RegExp(`^⚠️ The stock sheet has no row for 7001 Big at Store One, load ${DEC}, the place`));
  assert.deepEqual(withLoads(), [['Store One', 3, 2, 0, ''], ['Store One', 2, 0, 0, DEC]], 'the earlier-stock row keeps its count out');
});
