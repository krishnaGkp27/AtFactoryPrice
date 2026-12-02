'use strict';

/**
 * PL-3b (02-Dec-2026) — the write of a whole container.
 *
 * 2,865 rows go to the stock sheet in one append. Three things could go
 * wrong with it without anybody being told:
 *   - a 503 was re-sent blindly, and a 503 does not say whether Google had
 *     applied the rows: the container could land twice;
 *   - two thans of one bale could be given the same id (the generator's
 *     four-character tail repeats now and then; it did in July);
 *   - one empty row inside the stock, and Google inserts the new rows at
 *     that gap instead of at the bottom.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const sheets = createFakeSheets({ Inventory: [] });
installFakeSheets(sheets);
const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const idGenerator = require(path.join(SRC, 'utils/idGenerator'));

const bale = (packageNo, thanNo) => ({ packageNo, design: '7001', shade: '1', thanNo, yards: 30, warehouse: 'Lagos', dateReceived: '2026-12-02', grnId: 'GRN-1', arrivalBatch: 'Dec26' });
const stock = () => sheets._store.get('Inventory').slice(1);
function reset() {
  sheets._store.set('Inventory', [inventoryRepository.HEADERS || []]);
  inventoryRepository.invalidateCache();
}
/** Replace the append for one test; returns what it was called with. */
function withAppend(impl) {
  const real = sheetsClient.appendRows;
  const calls = [];
  sheetsClient.appendRows = async (...args) => { calls.push(args); return impl(real, ...args); };
  return { calls, restore: () => { sheetsClient.appendRows = real; } };
}

test('ids minted for one batch are all different, even when the generator repeats itself', async () => {
  reset();
  const real = idGenerator.baleUid;
  const tails = ['aaaa', 'aaaa', 'aaaa', 'bbbb', 'bbbb', 'cccc', 'dddd', 'eeee'];
  let i = 0;
  idGenerator.baleUid = (pkg) => `BAL-20261202-${pkg}-${tails[Math.min(i++, tails.length - 1)]}`;
  try {
    const out = await inventoryRepository.appendBale([1, 2, 3, 4].map((t) => bale('5001', t)));
    const ids = out.map((r) => r.baleUid);
    assert.equal(new Set(ids).size, 4, ids.join(' '));
    assert.deepEqual(ids, ['BAL-20261202-5001-aaaa', 'BAL-20261202-5001-bbbb', 'BAL-20261202-5001-cccc', 'BAL-20261202-5001-dddd']);
    assert.deepEqual(stock().map((r) => r[17]), ids, 'and those are the ids in the sheet');
  } finally { idGenerator.baleUid = real; }
});

test('an id the caller gives is kept, and a minted one never repeats it', async () => {
  reset();
  const real = idGenerator.baleUid;
  let n = 0;
  idGenerator.baleUid = () => (n++ === 0 ? 'KEEP-ME' : `MINTED-${n}`);
  try {
    const out = await inventoryRepository.appendBale([{ ...bale('5001', 1), baleUid: 'KEEP-ME' }, bale('5001', 2)]);
    assert.deepEqual(out.map((r) => r.baleUid), ['KEEP-ME', 'MINTED-2']);
  } finally { idGenerator.baleUid = real; }
});

test('without confirm the append is the plain call it always was', async () => {
  reset();
  const a = withAppend((real, ...args) => real(...args));
  try {
    await inventoryRepository.appendBale([bale('5001', 1)]);
    assert.equal(a.calls.length, 1);
    assert.equal(a.calls[0].length, 2, 'no options: the 503 retry stays as it was for every other caller');
  } finally { a.restore(); }
  const boom = withAppend(async () => { throw new Error('plain failure'); });
  try {
    await assert.rejects(inventoryRepository.appendBale([bale('5002', 1)]), (e) => e.message === 'plain failure' && e.code === undefined);
  } finally { boom.restore(); }
});

test('confirm: the rows are sent once, with the blind 503 re-send switched off', async () => {
  reset();
  const a = withAppend((real, ...args) => real(...args));
  try {
    const out = await inventoryRepository.appendBale([bale('5001', 1), bale('5001', 2)], { confirm: true });
    assert.equal(out.length, 2);
    assert.equal(a.calls.length, 1);
    assert.deepEqual(a.calls[0][2], { retry503: false });
    assert.equal(stock().length, 2);
  } finally { a.restore(); }
});

test('confirm: the call fails and no row is in the sheet — an error that says so', async () => {
  reset();
  const a = withAppend(async () => { const e = new Error('socket hang up'); e.code = 'ECONNRESET'; throw e; });
  try {
    await assert.rejects(
      inventoryRepository.appendBale([bale('5001', 1), bale('5001', 2)], { confirm: true }),
      (e) => e.code === 'INVENTORY_APPEND' && e.landed === 0 && e.expected === 2
        && e.message === 'Inventory append failed: socket hang up' && e.cause.code === 'ECONNRESET');
    assert.equal(stock().length, 0);
  } finally { a.restore(); }
});

test('confirm: the call fails but every row is in the sheet — it went through, and that is what comes back', async () => {
  reset();
  const a = withAppend(async (real, ...args) => { await real(...args); const e = new Error('The service is currently unavailable.'); e.code = 503; throw e; });
  try {
    const out = await inventoryRepository.appendBale([bale('5001', 1), bale('5001', 2)], { confirm: true });
    assert.equal(out.length, 2);
    assert.equal(stock().length, 2, 'once');
    assert.equal(a.calls.length, 1, 'and not sent again');
  } finally { a.restore(); }
});

test('confirm: only some rows are in the sheet, or the sheet cannot be read — the count, or null', async () => {
  reset();
  const part = withAppend(async (real, name, rows) => { await real(name, rows.slice(0, 1)); throw new Error('cut off'); });
  try {
    await assert.rejects(inventoryRepository.appendBale([bale('5001', 1), bale('5001', 2), bale('5001', 3)], { confirm: true }),
      (e) => e.code === 'INVENTORY_APPEND' && e.landed === 1 && e.expected === 3);
  } finally { part.restore(); }

  reset();
  const none = withAppend(async () => { throw new Error('cut off'); });
  const realRead = sheetsClient.readRange;
  sheetsClient.readRange = async (name, range) => { if (range === 'R2:R') throw new Error('read timed out'); return realRead(name, range); };
  try {
    await assert.rejects(inventoryRepository.appendBale([bale('5001', 1)], { confirm: true }),
      (e) => e.code === 'INVENTORY_APPEND' && e.landed === null && e.expected === 1);
  } finally { none.restore(); sheetsClient.readRange = realRead; }
});

test('the first empty row with stock below it is found; empty rows at the end are not a gap', async () => {
  const row = (pkg) => inventoryRepository.toRow({ ...bale(pkg, 1), status: 'available' });
  const set = (rows) => { sheets._store.set('Inventory', [inventoryRepository.HEADERS || [], ...rows]); };
  set([row('1'), row('2'), row('3')]);
  assert.equal(await inventoryRepository.firstGapRow(), null);
  set([row('1'), [], row('3')]);
  assert.equal(await inventoryRepository.firstGapRow(), 3, 'sheet row 3 (row 1 is the header)');
  set([row('1'), ['', '', '   '], row('3'), [], row('5')]);
  assert.equal(await inventoryRepository.firstGapRow(), 3, 'cells of spaces are empty; the first gap is named');
  set([row('1'), row('2'), [], ['']]);
  assert.equal(await inventoryRepository.firstGapRow(), null);
  set([[], row('2')]);
  assert.equal(await inventoryRepository.firstGapRow(), 2, 'a gap right under the header');
  // A row with a single cell somewhere keeps the table whole.
  const stray = new Array(23).fill(''); stray[16] = 'x';
  set([row('1'), stray, row('3')]);
  assert.equal(await inventoryRepository.firstGapRow(), null);
  set([]);
  assert.equal(await inventoryRepository.firstGapRow(), null);
});
