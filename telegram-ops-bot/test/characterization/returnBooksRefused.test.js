'use strict';

/**
 * FIX-RETURNBOOKS — a write Google refuses in the middle of a return no longer
 * costs the customer the credit.
 *
 * The goods go back one than at a time, then the books are written. A refusal
 * on the way used to throw the executor away: the thans already back stayed on
 * the shelf, the request stayed open, and the next Approve skipped them as
 * "not sold", so nobody was ever credited. Real doors, real executors; one
 * write is made to fail.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');

const { than, reset, sellThans, sellBales, typedReturn, tileReturn, approve, credited, book, queueRow, statusOf, run } = w;
const transactions = w.req('repositories/transactionsRepository');
const audit = w.req('repositories/auditLogRepository');
const inventory = w.inventoryRepository;
const bale = (pkg, n) => Array.from({ length: n }, (_, i) => than(pkg, i + 1));

/** Let `obj[fn]` fail on the calls `when(n, args)` names, while `work` runs. */
async function refusing(obj, fn, when, work) {
  const orig = obj[fn];
  let n = 0;
  obj[fn] = async (...args) => { n += 1; if (when(n, args)) throw new Error('Google Sheets is rate-limiting writes right now'); return orig(...args); };
  try { return await work(); } finally { obj[fn] = orig; }
}
/** Each door, and how it names the thans that did not go back: the typed line as that line reads them, one entry a bale. */
const DOORS = [
  ['typed line', () => typedReturn('Return 8801'), (thans) => `8801/${thans.join('+')}`],
  ['tile', () => tileReturn('Buyer One', '8801'), (thans) => `#${thans.join(', ')}`],
];

test('a refused Transactions row: the credit is booked, the request closes, the reply names the row', async () => {
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2', '8801/3'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    const last = await refusing(transactions, 'append', () => true, () => approve(r.id, '888'));
    assert.equal(credited(), 130500, name);
    assert.equal(queueRow(r.id)[4], 'approved', name);
    assert.match(last.reply, /Transactions row \(return_(bundle|thans)\)/, name);
    assert.match(last.reply, /Credited/, name);
  }
  // The two older request types, straight through their executors.
  reset([...bale('8801', 1), ...bale('8802', 2)]);
  await sellThans(['8801/1'], 1450);
  await sellBales(['8802'], { 44200: 1500 });
  await refusing(transactions, 'append', () => true, async () => {
    const one = await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
    const two = await run({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos' });
    assert.deepEqual([one, two].map((x) => [x.res.ok, queueRow(x.id)[4], x.res.erpFailures.map((f) => f.stage)]),
      [[true, 'approved', ['Transactions row (return_than)']], [true, 'approved', ['Transactions row (return_package)']]]);
  });
  assert.deepEqual(book.credits.map((c) => c.yards * c.pricePerYard), [43500, 90000]);
});

test('refused at the third than: the two that are back are credited, the rest are named and can be returned again', async () => {
  for (const [name, raise, named] of DOORS) {
    reset(bale('8801', 5));
    await sellThans([1, 2, 3, 4, 5].map((n) => `8801/${n}`), 1450);
    const r = await raise();
    await approve(r.id, '777');
    const last = await refusing(inventory, 'markThanAvailable', (n) => n >= 3, () => approve(r.id, '888'));
    assert.deepEqual([1, 2, 3, 4, 5].map((n) => statusOf(`8801/${n}`)), ['available', 'available', 'sold', 'sold', 'sold'], name);
    assert.equal(credited(), 87000, name);
    assert.equal(queueRow(r.id)[4], 'approved', name);
    assert.ok(last.reply.includes(`Skipped: ${named([3, 4, 5])} (not saved, send another return for them) — nothing flipped, nothing credited for them.`), `${name}: ${last.reply}`);
    const again = await (name === 'tile' ? raise() : typedReturn(`Return ${named([3, 4, 5])}`));
    await approve(again.id, '777');
    await approve(again.id, '888');
    assert.equal(credited(), 217500, `${name}: the other three, once`);
    assert.equal(statusOf('8801/5'), 'available', name);
  }
});

test('refused in the second of three bales: each bale left is one entry of the line that returns it', async () => {
  reset(['8801', '8802', '8803'].flatMap((p) => bale(p, 2)));
  await sellThans(['8801/1', '8801/2', '8802/1', '8802/2', '8803/1', '8803/2'], 1450);
  const r = await typedReturn('Return 8801, 8802, 8803');
  await approve(r.id, '777');
  const last = await refusing(inventory, 'markThanAvailable', (n) => n >= 4, () => approve(r.id, '888'));
  assert.ok(last.reply.includes('Skipped: 8802/2, 8803/1+2 (not saved, send another return for them)'), last.reply);
  const again = await typedReturn('Return 8802/2, 8803/1+2');
  await approve(again.id, '777');
  await approve(again.id, '888');
  assert.equal(credited(), 6 * 43500);
});

/** Let every write of this kind to the stock sheet land and lose its answer (`landed` false: it never got there). */
async function answerLost(fn, work, { landed = true, code } = {}) {
  const sheets = w.req('repositories/sheetsClient');
  const orig = sheets[fn];
  sheets[fn] = async (sheet, ...rest) => {
    if (sheet !== 'Inventory') return orig(sheet, ...rest);
    if (landed) await orig(sheet, ...rest);
    throw Object.assign(new Error('socket hang up'), code ? { code } : {});
  };
  try { return await work(); } finally { sheets[fn] = orig; }
}

test('a write that landed although its answer was lost: the goods are back, so they are credited, and the history has them', async () => {
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2', '8801/3'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    const last = await answerLost('updateRange', () => approve(r.id, '888'));
    assert.deepEqual([statusOf('8801/3'), queueRow(r.id)[4], credited()], ['available', 'approved', 130500], name);
    assert.doesNotMatch(last.reply, /not saved/, name);
    assert.equal(w.fake._store.get('BaleMovements').filter((m) => m[9] === 'return').length, 3, name);
  }
  // A whole bale in one write: a sale undone.
  const sale = await soldAsOne(['8801', '8802']);
  const undone = await answerLost('batchUpdateRanges', () => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' }));
  assert.equal(undone.res.ok, true);
  assert.deepEqual([statusOf('8801/1'), statusOf('8802/2'), credited()], ['available', 'available', 4 * 43500]);
  // One that never got there, or that Google refused, moved nothing: the request waits.
  for (const how of [{ landed: false }, { landed: true, code: 400 }]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 1450);
    const r = await typedReturn('Return 8801');
    await approve(r.id, '777');
    await answerLost('updateRange', () => approve(r.id, '888'), how);
    assert.deepEqual([queueRow(r.id)[4], credited()], ['pending', 0]);
  }
  // Nor is a row that somebody else wrote in that moment, or another bale's row in its place, a proof that it landed.
  for (const meanwhile of [(row) => { row[15] = '2026-12-29T23:59:59.000Z'; }, (row) => { row[0] = '8899'; row[7] = 'available'; row[15] = '2026-12-29T23:59:59.000Z'; }]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 1450);
    const r = await typedReturn('Return 8801');
    await approve(r.id, '777');
    const sheets = w.req('repositories/sheetsClient');
    const orig = sheets.updateRange;
    sheets.updateRange = async (sheet, ...rest) => {
      if (sheet !== 'Inventory') return orig(sheet, ...rest);
      meanwhile(w.fake._store.get('Inventory')[1]);
      throw new Error('socket hang up');
    };
    try { await approve(r.id, '888'); } finally { sheets.updateRange = orig; }
    assert.deepEqual([queueRow(r.id)[4], credited()], ['pending', 0]);
  }
});

test('refused at the first than: nothing moved, the request waits, the next Approve does it all', async () => {
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2', '8801/3'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    await refusing(inventory, 'markThanAvailable', () => true, () => approve(r.id, '888'));
    assert.deepEqual([statusOf('8801/1'), queueRow(r.id)[4], credited()], ['sold', 'pending', 0], name);
    await approve(r.id, '888');
    assert.deepEqual([statusOf('8801/3'), queueRow(r.id)[4], credited()], ['available', 'approved', 130500], name);
  }
});

test('a refused audit line does not leave a booked return waiting', async () => {
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 2));
    await sellThans(['8801/1', '8801/2'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    await refusing(audit, 'append', (n, [event]) => /^return_/.test(event), () => approve(r.id, '888'));
    assert.deepEqual([queueRow(r.id)[4], credited()], ['approved', 87000], name);
  }
});

/* ── ↩️ Revert this sale: the same three refusals ── */

const soldAsOne = async (numbers) => {
  reset(numbers.flatMap((n) => bale(n, 2)));
  return sellBales(numbers, { 44200: 1450 });
};
const revert = (sale) => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });

test('a whole sale undone, refused at the second bale: the first is reversed, the rest is named and can be returned', async () => {
  for (const fn of ['markPackageAvailable', 'findByPackage']) { // the write, or the read before it
    const sale = await soldAsOne(['8801', '8802', '8803']);
    const undone = await refusing(inventory, fn, (n) => n >= 2, () => revert(sale));
    assert.equal(undone.res.ok, true, fn);
    assert.equal(queueRow(undone.id)[4], 'approved', fn);
    assert.deepEqual(['8801/2', '8802/1', '8803/1'].map((t) => statusOf(t)), ['available', 'sold', 'sold'], fn);
    assert.equal(credited(), 87000, fn);
    assert.equal(undone.res.creditNote, '⚠️ Left as they are: 8802, 8803 (not saved, use ↩️ Return goods for them).', fn);
    const rest = await typedReturn('Return 8802, 8803');
    await approve(rest.id, '777');
    await approve(rest.id, '888');
    assert.equal(credited(), 261000, `${fn}: the whole sale, once`);
  }
});

test('…refused at the first bale: nothing moved and the request waits', async () => {
  const sale = await soldAsOne(['8801', '8802']);
  const id = w.request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  await assert.rejects(refusing(inventory, 'markPackageAvailable', () => true, () => w.inventoryService.executeApprovedAction(id, '777')));
  assert.deepEqual([statusOf('8801/1'), queueRow(id)[4], credited()], ['sold', 'pending', 0]);
  await w.inventoryService.executeApprovedAction(id, '777');
  assert.deepEqual([statusOf('8802/2'), queueRow(id)[4], credited()], ['available', 'approved', 174000]);
});

test('…a refused ledger entry is told with its amount, and a refused Transactions row leaves nothing waiting', async () => {
  const sale = await soldAsOne(['8801', '8802']);
  const undone = await refusing(w.req('services/accountingService'), 'recordReturn', () => true, () => revert(sale));
  assert.equal(statusOf('8801/1'), 'available');
  assert.deepEqual(undone.res.erpFailures.map((f) => f.stage), ['sale reversal 44200, 174,000 not credited']);
  const again = await soldAsOne(['8801', '8802']);
  const row = await refusing(transactions, 'append', () => true, () => revert(again));
  assert.deepEqual([queueRow(row.id)[4], credited(), row.res.erpFailures.map((f) => f.stage)], ['approved', 174000, ['Transactions row (revert_sale_bundle)']]);
});

/* ── Google cannot be reached until the end: the request itself is not closed either ── */

const queueRepo = w.req('repositories/approvalQueueRepository');
const books = w.req('services/accountingService');
/** Everything after the goods is refused: the Transactions row, the ledger, the write that closes the request. */
const outage = (work) => refusing(transactions, 'append', () => true, () => refusing(books, 'recordReturn', () => true, () => refusing(queueRepo, 'updateStatus', () => true, work)));

test('goods back, nothing else written: the approving admin is told who is owed what, and that the request can be closed', async () => {
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2', '8801/3'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    const { reply } = await outage(() => approve(r.id, '888'));
    assert.deepEqual([statusOf('8801/3'), queueRow(r.id)[4], credited()], ['available', 'pending', 0], name);
    assert.match(reply, /Applied\. Only the request could not be marked approved \(/, name);
    assert.match(reply, /NOT on the books, post it by hand: .*Buyer One is owed 130,500 \(3 thans, 90 yd\)/, name);
    assert.match(reply, /The goods are back: ✅ Approve again takes only what is still sold, ❌ Reject closes the request\./, name);
    assert.doesNotMatch(reply, /Mark as done/, `${name}: a return is never offered it`);
  }
  // A whole sale undone says the same.
  const sale = await soldAsOne(['8801']);
  const id = w.request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  await approve(id, '777');
  const { reply } = await outage(() => approve(id, '888'));
  assert.match(reply, /post it by hand: .*sale reversal 44200, 87,000 not credited/);
  assert.match(reply, /The goods are back:/);
});

test('…and when the credit did reach the ledger, the message says so and names nothing as missing', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  const r = await typedReturn('Return 8801');
  await approve(r.id, '777');
  const { reply } = await refusing(queueRepo, 'updateStatus', () => true, () => approve(r.id, '888'));
  assert.equal(credited(), 87000);
  assert.match(reply, /Credited Buyer One 87,000 \(2 thans, 60 yd\)/);
  assert.doesNotMatch(reply, /NOT on the books/);
});
