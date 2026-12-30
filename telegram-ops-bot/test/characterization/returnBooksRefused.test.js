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
async function answerLost(fn, work, { landed = true, code, sentBefore } = {}) {
  const sheets = w.req('repositories/sheetsClient');
  const orig = sheets[fn];
  sheets[fn] = async (sheet, ...rest) => {
    if (sheet !== 'Inventory') return orig(sheet, ...rest);
    if (landed) await orig(sheet, ...rest);
    throw Object.assign(new Error('socket hang up'), code ? { code } : {}, sentBefore ? { sentBefore } : {});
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
    let last;
    try { last = await approve(r.id, '888'); } finally { sheets.updateRange = orig; }
    assert.deepEqual([queueRow(r.id)[4], credited()], ['pending', 0]);
    // Rows that moved while it looked say nothing about the goods.
    if (statusOf('8801/1') === undefined) assert.match(last.reply, /Google did not say whether 8801\/1 is back on the shelf/);
    else assert.doesNotMatch(last.reply, /did not say whether/);
  }
});

/** Write number `at` to the stock sheet lands, its answer is lost, and the next `dark` reads of the sheet fail as well. */
async function connectionDown(fn, at, dark, work) {
  const sheets = w.req('repositories/sheetsClient');
  const { [fn]: write, readRange: read } = sheets;
  let writes = 0;
  let left = 0;
  sheets[fn] = async (sheet, ...rest) => {
    await write(sheet, ...rest);
    if (sheet !== 'Inventory') return;
    writes += 1;
    if (writes === at) { left = dark; throw new Error('socket hang up'); }
  };
  sheets.readRange = async (sheet, ...rest) => {
    if (sheet === 'Inventory' && left > 0) { left -= 1; throw new Error('socket hang up'); }
    return read(sheet, ...rest);
  };
  try { return await work(); } finally { Object.assign(sheets, { [fn]: write, readRange: read }); }
}

/** "Google did not say whether … is back": what the admin reads, told once here. */
const notSaid = (goods, then) => `Google did not say whether ${goods} is back on the shelf, and the stock sheet cannot be read now. Look there first: ${then}`;

test('…also when the sheet cannot be read for a moment; when it stays unreadable the admin is told that it is not known, what is owed and what to do', async () => {
  for (const [name, raise, named] of DOORS) {
    const down = async (at, dark, n = 3) => {
      reset(bale('8801', n));
      await sellThans(Array.from({ length: n }, (_, i) => `8801/${i + 1}`), 1450);
      const r = await raise();
      await approve(r.id, '777');
      const { reply } = await connectionDown('updateRange', at, dark, () => approve(r.id, '888'));
      return { r, reply, state: [queueRow(r.id)[4], credited()] };
    };
    assert.deepEqual((await down(1, 3)).state, ['approved', 130500], name);
    // The first of three: the request waits. Credited by hand and approved again, it takes the other two and no more.
    const first = await down(1, 99);
    assert.deepEqual(first.state, ['pending', 0], name);
    assert.ok(first.reply.includes(notSaid('8801/1', 'if it is back, credit Buyer One 43,500 by hand and tap ✅ Approve again for the rest; if it is not, tap ✅ Approve again')), first.reply);
    await approve(first.r.id, '888');
    assert.deepEqual([queueRow(first.r.id)[4], credited()], ['approved', 87000], name);
    // Alone on its request: there is no rest to approve.
    const alone = await down(1, 99, 1);
    assert.ok(alone.reply.includes(notSaid('8801/1', 'if it is back, credit Buyer One 43,500 by hand and ❌ Reject this request; if it is not, tap ✅ Approve again')), alone.reply);
    // In the middle: that than by itself, the one after it as not saved.
    const second = await down(2, 4);
    assert.deepEqual(second.state, ['approved', 43500], name);
    assert.ok(second.reply.includes(`⚠️ Skipped: ${named([3])} (not saved, send another return for them) — nothing flipped, nothing credited for them.\n⚠️ ${notSaid('8801/2', 'if it is back, credit Buyer One 43,500 by hand; if it is not, send another return for it.')}`), second.reply);
    const last = await down(3, 4);
    assert.ok(last.reply.includes(`\n⚠️ ${notSaid('8801/3', 'if it is back, credit Buyer One 43,500 by hand; if it is not, send another return for it.')}`) && !/Skipped/.test(last.reply), last.reply);
  }
  // The two older request types: one than, and a whole bale in one write.
  const still = async (raw, fn) => {
    const id = w.request({ warehouse: 'Lagos', ...raw });
    return connectionDown(fn, 1, 99, () => w.inventoryService.executeApprovedAction(id, '777')).then(() => 'went through', (e) => [e.message, e.code, queueRow(id)[4]]);
  };
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  assert.deepEqual(await still({ action: 'return_than', packageNo: '8801', thanNo: 1 }, 'updateRange'),
    [notSaid('8801/1', 'if it is back, credit Buyer One 43,500 by hand and ❌ Reject this request; if it is not, tap ✅ Approve again'), 'SHEETS_UNKNOWN', 'pending']);
  reset(bale('8802', 2));
  await sellBales(['8802'], { 44200: 1450 });
  assert.deepEqual(await still({ action: 'return_package', packageNo: '8802' }, 'batchUpdateRanges'),
    [notSaid('8802/1+2', 'if it is back, credit Buyer One 87,000 by hand and ❌ Reject this request; if it is not, tap ✅ Approve again'), 'SHEETS_UNKNOWN', 'pending']);
});

test('…a refusal after a try that Google answered as busy: the goods may be back all the same, so the sheet is looked at', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  const r = await typedReturn('Return 8801');
  await approve(r.id, '777');
  const last = await answerLost('updateRange', () => approve(r.id, '888'), { code: 'SHEETS_QUOTA', sentBefore: true });
  assert.deepEqual([statusOf('8801/2'), queueRow(r.id)[4], credited()], ['available', 'approved', 87000], last.reply);
});

test('…"for the rest" is said only while something of the rest is still his', async () => {
  reset([...bale('8801', 1), ...bale('8802', 2)]);
  await sellThans(['8801/1'], 1450);
  await sellThans(['8802/1', '8802/2'], 1450, { to: 'Buyer Two' });
  const both = await typedReturn('Return 8801, 8802');
  await approve(both.id, '777');
  const other = await typedReturn('Return 8802');
  await approve(other.id, '777');
  await approve(other.id, '888');
  const { reply } = await connectionDown('updateRange', 1, 99, () => approve(both.id, '888'));
  assert.ok(reply.includes(notSaid('8801/1', 'if it is back, credit Buyer One 43,500 by hand and ❌ Reject this request; if it is not, tap ✅ Approve again')), reply);
});

test('…the credit named is what the sale charged, also when a later sale has written over the rate on the row', async () => {
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 2));
    await sellThans(['8801/1'], 1450);
    await sellThans(['8801/2'], 1600);
    w.overwriteRate(['8801/1', '8801/2'], 1600);
    const r = await raise();
    await approve(r.id, '777');
    const { reply } = await connectionDown('updateRange', 1, 99, () => approve(r.id, '888'));
    assert.match(reply, /if it is back, credit Buyer One 43,500 by hand and tap ✅ Approve again for the rest/, name);
  }
});

test('…goods with no rate on record: a credit is still named, without a figure; none for goods the sale charged nothing for', async () => {
  const waits = async (raw, fn, charge) => {
    reset([1, 2].map((n) => than('8801', n, charge ? {} : { status: 'sold', rate: 0, on: '2026-02-07' })));
    if (charge) await charge();
    const id = w.request({ warehouse: 'Lagos', packageNo: '8801', ...raw });
    return connectionDown(fn, 1, 99, () => w.inventoryService.executeApprovedAction(id, '777')).then(() => 'went through', (e) => e.message);
  };
  const then = (what) => `${what}❌ Reject this request; if it is not, tap ✅ Approve again`;
  const by = 'if it is back, credit Buyer One by hand (no rate is on record for it) and ';
  assert.equal(await waits({ action: 'return_than', thanNo: 1 }, 'updateRange'), notSaid('8801/1', then(by)));
  assert.equal(await waits({ action: 'return_package' }, 'batchUpdateRanges'), notSaid('8801/1+2', then(by)));
  const gift = () => sellThans(['8801/1', '8801/2'], 0);
  assert.equal(await waits({ action: 'return_than', thanNo: 1 }, 'updateRange', gift), notSaid('8801/1', then('if it is back, ')));
});

test('…the credit named is the one the return would have posted: the rate typed at approval, or none', async () => {
  const gap = async (answer) => {
    reset([1, 2].map((n) => than('8801', n, { status: 'sold', rate: 0 })));
    const r = await typedReturn('Return 8801');
    const aj = w.requestOf(r.id);
    const rr = w.req('services/returnRate');
    aj.rateFill = rr.buildFills(rr.gapsOf(aj), [answer]);
    aj.rateFillBy = { id: '777', name: 'Admin A' };
    aj.approvals = ['777'];
    aj.signoffs = [{ id: '777', name: 'Admin A', ratePrint: rr.printOf(aj.rateFill) }];
    queueRow(r.id)[2] = JSON.stringify(aj);
    const err = await connectionDown('updateRange', 2, 4, () => w.inventoryService.executeApprovedAction(r.id, '888'));
    return err.creditNote;
  };
  assert.ok((await gap({ rate: 1200 })).endsWith(notSaid('8801/2', 'if it is back, credit Buyer One 36,000 by hand; if it is not, send another return for it.')));
  assert.ok((await gap({ noCredit: true })).endsWith(notSaid('8801/2', 'if it is not, send another return for it.')));
});

test('…and an undone sale says the same: the bale in doubt by itself, the ones after it as not saved', async () => {
  const undo = async (numbers, at) => {
    const sale = await olderSale(numbers);
    const id = w.request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
    const res = await connectionDown('batchUpdateRanges', at, 4, () => w.inventoryService.executeApprovedAction(id, '777')).catch((e) => ({ threw: e.message }));
    return { id, res };
  };
  const middle = await undo(['8801', '8802', '8803'], 2);
  assert.equal(middle.res.creditNote, `⚠️ Left as they are: 8803 (not saved, use ↩️ Return goods for them).\n⚠️ ${notSaid('8802/1+2', 'if it is back, credit Buyer One 87,000 by hand; if it is not, bring it back with ↩️ Return goods.')}`);
  assert.equal(credited(), 87000);
  assert.equal((await undo(['8801', '8802'], 2)).res.creditNote, `⚠️ ${notSaid('8802/1+2', 'if it is back, credit Buyer One 87,000 by hand; if it is not, bring it back with ↩️ Return goods.')}`);
  // The first: the request waits, for the other bale or for this one alone.
  const first = await undo(['8801', '8802'], 1);
  assert.equal(first.res.threw, notSaid('8801/1+2', 'if it is back, credit Buyer One 87,000 by hand and tap ✅ Approve again for the rest; if it is not, tap ✅ Approve again'));
  await w.inventoryService.executeApprovedAction(first.id, '777');
  assert.deepEqual([queueRow(first.id)[4], credited(), statusOf('8802/1')], ['approved', 87000, 'available']);
  assert.equal((await undo(['8801'], 1)).res.threw, notSaid('8801/1+2', 'if it is back, credit Buyer One 87,000 by hand and ❌ Reject this request; if it is not, tap ✅ Approve again'));
  // A bale that goes back than by than, because another customer holds one of its thans.
  const parted = await olderSale(['8801', '8802']);
  const row = w.fake._store.get('Inventory').find((x) => x[0] === '8802' && x[5] === '2');
  row[11] = 'Buyer Two';
  const one = await connectionDown('updateRange', 1, 4, () => run({ action: 'revert_sale_bundle', saleRefId: parted.id, customer: 'Buyer One' }));
  assert.equal(one.res.creditNote, `⚠️ Left as they are: 8802/2 (sold by another sale).\n⚠️ ${notSaid('8802/1', 'if it is back, credit Buyer One 43,500 by hand; if it is not, bring it back with ↩️ Return goods.')}`);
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
    const { reply } = await refusing(audit, 'append', (n, [event]) => /^return_|^approval_approved/.test(event), () => approve(r.id, '888'));
    assert.deepEqual([queueRow(r.id)[4], credited()], ['approved', 87000], name);
    assert.match(reply, /Credited/, `${name}: and it is told as done`);
    assert.doesNotMatch(reply, /failed|rate-limiting/i, name);
  }
});

/* ── ↩️ Revert this sale: the same three refusals ── */

const soldAsOne = async (numbers) => {
  reset(numbers.flatMap((n) => bale(n, 2)));
  return sellBales(numbers, { 44200: 1450 });
};
/** One from before RET-9: its request does not say what it sold, and it is undone bale by bale. */
const olderSale = async (numbers) => {
  const sale = await soldAsOne(numbers);
  w.asOlderSales();
  return sale;
};
const revert = (sale) => run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });

test('a sale that says what it sold is undone in one write: refused, nothing moved and the request waits; approved again, all of it once', async () => {
  const undo = (sale) => w.request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  const states = () => ['8801/1', '8801/2', '8802/1', '8802/2'].map((t) => statusOf(t));
  const all = (s) => [s, s, s, s];
  let id = undo(await soldAsOne(['8801', '8802']));
  await assert.rejects(refusing(inventory, 'markRowsAvailable', () => true, () => w.inventoryService.executeApprovedAction(id, '777')), /rate-limiting/);
  assert.deepEqual([states(), queueRow(id)[4], credited()], [all('sold'), 'pending', 0]);
  await w.inventoryService.executeApprovedAction(id, '777');
  assert.deepEqual([states(), queueRow(id)[4], credited()], [all('available'), 'approved', 174000]);
  const lines = w.fake._store.get('BaleMovements').slice(1).filter((r) => /^sold/.test(r[7]));
  assert.deepEqual(lines.map((r) => [r[2], Number(r[6]), r[8], r[9], r[10]]), [['8801', 2, 'available @ Lagos', 'return', 'Buyer One'], ['8802', 2, 'available @ Lagos', 'return', 'Buyer One']], 'the history reads as before: goods back from him');
  // It landed, its answer was lost and the sheet cannot be read: one line for all of it.
  id = undo(await soldAsOne(['8801', '8802']));
  await assert.rejects(connectionDown('batchUpdateRanges', 1, 4, () => w.inventoryService.executeApprovedAction(id, '777')),
    (e) => e.message === notSaid('8801/1+2, 8802/1+2', 'if it is back, credit Buyer One 174,000 by hand and ❌ Reject this request; if it is not, tap ✅ Approve again'));
  assert.deepEqual([states(), queueRow(id)[4], credited()], [all('available'), 'pending', 0]);
  // One of its thans changed in that very moment: nothing goes back on a guess.
  const sale = await soldAsOne(['8801', '8802']);
  const put = inventory.markRowsAvailable;
  inventory.markRowsAvailable = async (...a) => { w.cellsOf('8802/2')[11] = 'Buyer Two'; return put(...a); };
  let res;
  try { ({ res } = await revert(sale)); } finally { inventory.markRowsAvailable = put; }
  assert.deepEqual([res.ok, res.message], [false, 'Its goods changed while this was approved. Nothing was reverted. Tap again.']);
  assert.deepEqual([states(), credited()], [all('sold'), 0]);
});

test('…and is reversed at what it charged, whatever figure its rows show; goods another sale sold since stay, and are named so', async () => {
  reset(bale('8801', 2));
  const sale = await sellBales(['8801'], { 44200: 3.26 });
  ['8801/1', '8801/2'].forEach((t) => { w.cellsOf(t)[9] = '3'; }); // the column shows whole figures…
  const sheets = w.req('repositories/sheetsClient');
  const { readRangeUnformatted } = sheets;
  sheets.readRangeUnformatted = async () => [[3.26], [3.26]]; // …of the rate that is stored
  inventory.invalidateCache();
  try { assert.equal((await revert(sale)).res.ok, true); } finally { sheets.readRangeUnformatted = readRangeUnformatted; }
  assert.equal(Number(credited().toFixed(2)), 195.6);
  // Put back in the sheet by hand and sold to him again: that sale's.
  reset([...bale('8801', 1), ...bale('8802', 1)]);
  const first = await sellBales(['8801', '8802'], { 44200: 1450 });
  Object.assign(w.cellsOf('8801/1'), { 7: 'available', 11: '', 12: '' });
  inventory.invalidateCache();
  await sellBales(['8801'], { 44200: 1500 });
  const id = w.request({ action: 'revert_sale_bundle', saleRefId: first.id, customer: 'Buyer One' });
  await approve(id, '777');
  assert.match((await approve(id, '888')).reply, /Left as they are: 8801\/1 \(sold by another sale\)/);
  assert.deepEqual([statusOf('8801/1'), statusOf('8802/1'), credited()], ['sold', 'available', 43500]);
});

test('a return of goods from before ids: the closed request names the container; one that got its id meanwhile comes back all the same', async () => {
  const older = () => { reset([than('8801', 1, { uid: '', batch: 'Mar26' }), than('8801', 1, { uid: '', batch: 'Jul26', status: 'sold', to: 'Buyer Two', on: '2026-07-10' })]); };
  older();
  await sellThans(['8801/1'], 1450);
  w.asOlderSales();
  const back = await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos', customer: 'Buyer One' });
  const { at, ...named } = w.requestOf(back.id).cameBack[0];
  assert.deepEqual([w.requestOf(back.id).cameBack.length, named, !!at], [1, { packageNo: '8801', thanNo: 1, warehouse: 'Lagos', container: 'Mar26', from: 'Buyer One' }, true]);
  // scripts/backfill-legacy-uids.js ran between the typed line and the second signature.
  reset([than('8801', 1, { uid: '' })]);
  await sellThans(['8801/1'], 1450);
  w.asOlderSales();
  const r = await typedReturn('Return 8801/1');
  w.cellsOf('8801/1')[17] = 'U-GIVEN';
  inventory.invalidateCache();
  await approve(r.id, '777');
  await approve(r.id, '888');
  assert.deepEqual([statusOf('8801/1'), queueRow(r.id)[4], credited()], ['available', 'approved', 43500]);
});

test('a whole sale undone, refused at the second bale: the first is reversed, the rest is named and can be returned', async () => {
  for (const fn of ['markPackageAvailable', 'findByPackage']) { // the write, or the read before it
    const sale = await olderSale(['8801', '8802', '8803']);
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

test('…a bale the sale lists whole, and by one of its thans as well, is named whole', async () => {
  for (const twice of [[{}, { thanNo: 2 }], [{ thanNo: 2 }, {}]]) {
    const sale = await olderSale(['8801', '8802']);
    const aj = JSON.parse(queueRow(sale.id)[2]);
    aj.items = [{ type: 'package', packageNo: '8801', warehouse: 'Lagos' }, ...twice.map((x) => ({ type: x.thanNo ? 'than' : 'package', packageNo: '8802', warehouse: 'Lagos', ...x }))];
    queueRow(sale.id)[2] = JSON.stringify(aj);
    const undone = await refusing(inventory, 'findByPackage', (n) => n >= 2, () => refusing(inventory, 'markThanAvailable', () => true, () => revert(sale)));
    assert.equal(undone.res.creditNote, '⚠️ Left as they are: 8802 (not saved, use ↩️ Return goods for them).');
  }
});

test('…refused at the first bale: nothing moved and the request waits', async () => {
  const sale = await olderSale(['8801', '8802']);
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
    assert.match(reply, /The goods are back\. ❌ Reject closes the request\./, name);
    assert.doesNotMatch(reply, /Mark as done|Approve again/, `${name}: a return is never offered the one; the other would take the goods back from his next sale`);
  }
  // A whole sale undone says the same.
  const sale = await soldAsOne(['8801']);
  const id = w.request({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  await approve(id, '777');
  const { reply } = await outage(() => approve(id, '888'));
  assert.match(reply, /post it by hand: .*sale reversal 44200, 87,000 not credited/);
  assert.match(reply, /The goods are back\. ❌ Reject/);
});

test('…and when it is not known whether the credit reached the ledger, it is not called missing', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const ledger = w.req('repositories/ledgerRepository');
  for (const [name, raise] of DOORS) {
    reset(bale('8801', 2));
    await sellThans(['8801/1', '8801/2'], 1450);
    const r = await raise();
    await approve(r.id, '777');
    // The real ledger writer: its append is not answered and the ledger cannot be read; nor can the request be closed.
    const { appendRows, readRange } = sheets;
    const { recordReturn } = books;
    books.recordReturn = (d) => ledger.append({ entry_id: 'LE-9', txn_id: d.txnId, credit: d.yards * d.pricePerYard });
    sheets.appendRows = async (sheet, ...x) => { if (sheet === 'Ledger_Entries') throw new Error('socket hang up'); return appendRows(sheet, ...x); };
    sheets.readRange = async (sheet, ...x) => { if (sheet === 'Ledger_Entries') throw new Error('socket hang up'); return readRange(sheet, ...x); };
    let reply;
    try { ({ reply } = await refusing(queueRepo, 'updateStatus', () => true, () => approve(r.id, '888'))); } finally { Object.assign(sheets, { appendRows, readRange }); books.recordReturn = recordReturn; }
    assert.match(reply, /It is not known whether this is on the books: .*not known whether 87,000 for Buyer One \(2 thans, 60 yd\) is on the ledger: Google did not say.*Look at the statement first; post it only if it is not there\./, name);
    assert.doesNotMatch(reply, /NOT on the books|is owed/, name);
    // Nor does the record of the return, once it is decided, or the undo of a sale.
    const record = await w.req('services/approvalCards').buildCardFromActionJSON(w.requestOf(r.id), { decided: true });
    assert.match(record, /Buyer One credit not known to be on the ledger — look at the statement \(approved for 87,000\)/, name);
  }
});

test('…nor by the undo of a sale', async () => {
  const sale = await soldAsOne(['8801']);
  const { recordReturn } = books;
  // It lands, its answer is lost, and the ledger cannot be read.
  books.recordReturn = async () => { throw Object.assign(new Error('Google did not say'), { code: 'SHEETS_UNKNOWN' }); };
  try {
    const undone = await revert(sale);
    assert.deepEqual(undone.res.erpFailures.map((f) => [f.stage, f.unknown]), [['sale reversal 44200, 87,000 may not be credited', true]]);
  } finally { books.recordReturn = recordReturn; }
});

test('a customer\'s payment approved again after an outage is booked once, wherever the first Approve stopped', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const pair = () => w.fake._store.get('Ledger_Entries').filter((r) => /-PAY$/.test(r[1])).map((r) => [Number(r[5]) || 0, Number(r[6]) || 0]);
  const once = async (broken, said, there) => {
    reset([]);
    const id = w.request({ action: 'record_payment', customer: 'Buyer One', customerId: 'CUS-1', amount: 50000, method: 'Cash' });
    await approve(id, '777');
    const saved = { appendRows: sheets.appendRows, readRange: sheets.readRange, updateRange: sheets.updateRange };
    Object.assign(sheets, broken(saved));
    try { assert.match((await approve(id, '888')).reply, said); } finally { Object.assign(sheets, saved); }
    assert.deepEqual([queueRow(id)[4], pair()], ['pending', there]);
    await approve(id, '888');
    assert.deepEqual([queueRow(id)[4], pair()], ['approved', BOTH]);
  };
  const BOTH = [[50000, 0], [0, 50000]];
  const cut = () => { throw new Error('socket hang up'); };
  // It landed, its answer was lost, and the ledger cannot be read.
  let dark = false;
  await once(({ appendRows, readRange }) => ({
    appendRows: async (sheet, ...x) => { await appendRows(sheet, ...x); if (sheet === 'Ledger_Entries') { dark = true; cut(); } },
    readRange: async (sheet, ...x) => (dark && sheet === 'Ledger_Entries' ? cut() : readRange(sheet, ...x)),
  }), /Google did not say whether the payment was recorded\. Tap ✅ Approve again in a minute: a payment is booked once/, BOTH);
  // Somebody who is not on the customer list: nothing is written, the request waits.
  reset([]);
  const stranger = w.request({ action: 'record_payment', customer: 'Nobody Known', customerId: '', amount: 50000, method: 'Cash' });
  await approve(stranger, '777');
  assert.match((await approve(stranger, '888')).reply, /Customer "Nobody Known" not found/);
  assert.deepEqual([queueRow(stranger)[4], pair()], ['pending', []]);
  // The ledger cannot be read before anything is written.
  await once(({ readRange }) => ({ readRange: async (sheet, ...x) => (sheet === 'Ledger_Entries' ? cut() : readRange(sheet, ...x)) }), /the ledger cannot be read now, so nothing was recorded this time\. Tap ✅ Approve again/, []);
});

test('…a payment that is on the ledger: a balance cell that is not written never makes it read as failed, and it is not rejected', async () => {
  const sheets = w.req('repositories/sheetsClient');
  const pay = async () => {
    reset([]);
    const id = w.request({ action: 'record_payment', customer: 'Buyer One', customerId: 'CUS-1', amount: 50000, method: 'Cash' });
    await approve(id, '777');
    return id;
  };
  const cell = /ℹ️ The payment is on the ledger\. The balance cell on the Customers sheet may still read 50,000 too much: look at it once\./;
  const paid = () => w.fake._store.get('Ledger_Entries').filter((r) => /-PAY$/.test(r[1])).length / 2;
  const reject = (id) => w.inventoryService.rejectApproval(id, '888');
  // The cell is refused: the payment is recorded and closed, and only the approving admin reads of the cell.
  const { updateRange, readRange } = sheets;
  const first = await pay();
  sheets.updateRange = async (sheet, ...x) => { if (sheet === 'Customers') throw new Error('socket hang up'); return updateRange(sheet, ...x); };
  let said;
  try { said = await approve(first, '888'); } finally { sheets.updateRange = updateRange; }
  assert.match(said.reply, cell);
  assert.ok(!w.textsTo(said.bot, '555').some((t) => /balance cell|sheet/.test(t)), 'the one who asked is told nothing about the sheets');
  assert.deepEqual([queueRow(first)[4], paid()], ['approved', 1]);
  const plain = await pay();
  assert.doesNotMatch((await approve(plain, '888')).reply, /balance cell/, 'nothing to say when it was written');
  // Only the request could not be closed: what to do is said, a rejection is refused, and Approve closes it.
  const open = await pay();
  const { reply } = await refusing(queueRepo, 'updateStatus', () => true, () => approve(open, '888'));
  assert.match(reply, /Only the request could not be marked approved \([^]*The payment is on the ledger\. ✅ Approve again closes the request; do not reject it\./);
  assert.doesNotMatch(reply, /Mark as done/);
  assert.deepEqual(await reject(open), { ok: false, message: 'This payment is already on the ledger, so it cannot be rejected. ✅ Approve closes the request.' });
  sheets.readRange = async (sheet, ...x) => { if (sheet === 'Ledger_Entries') throw new Error('socket hang up'); return readRange(sheet, ...x); };
  try { assert.match((await reject(open)).message, /^Nothing was rejected: the ledger cannot be read now/); } finally { sheets.readRange = readRange; }
  assert.match((await approve(open, '888')).reply, cell, 'an earlier Approve can have stopped before the cell');
  assert.deepEqual([queueRow(open)[4], paid()], ['approved', 1]);
  // One nobody has booked is rejected as before.
  const never = await pay();
  assert.deepEqual([(await reject(never)).ok, queueRow(never)[4], paid()], [true, 'rejected', 0]);
});

test('a bale edit whose closing write is refused says what it changed and how the request is closed, nothing about goods', async () => {
  const edits = w.req('services/baleEditService');
  const edit = async (change) => {
    reset(bale('8801', 2));
    const rows = await inventory.getAll(true);
    const id = w.request({
      action: 'edit_bale', packageNo: '8801', warehouse: 'Lagos', baleKey: w.req('services/baleIdentity').baleKey(rows[0]),
      snapshot: edits.snapshotOf(rows), numberRows: [], edits: { header: {}, yards: {}, ...change }, label_file_id: 'LBL',
    });
    await approve(id, '777');
    const { reply } = await refusing(queueRepo, 'updateStatus', () => true, () => approve(id, '888'));
    assert.doesNotMatch(reply, /goods are back|Mark as done/);
    assert.equal(queueRow(id)[4], 'pending');
    return { id, reply };
  };
  const added = await edit({ add: [{ yards: 25 }] });
  assert.match(added.reply, /Bale 8801 corrected — 0 row\(s\) updated, 1 than\(s\) added\.[^]*❌ Reject closes the request\./);
  assert.match((await approve(added.id, '888')).reply, /changed since this edit was proposed/, 'a second run changes nothing');
  assert.equal(statusOf('8801/3'), 'available');
  const renumbered = await edit({ number: '8810' });
  assert.match(renumbered.reply, /Bale 8801 is now 8810[^]*✅ Approve again closes the request\./);
  await approve(renumbered.id, '888');
  assert.equal(queueRow(renumbered.id)[4], 'approved');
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
