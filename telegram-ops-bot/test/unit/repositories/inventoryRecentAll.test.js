'use strict';

/**
 * TRF-26 (the Supply Request cart) — inventoryRepository.recentAll: the last
 * getAll() snapshot while it is younger than the age asked, else null. It
 * never reads the sheet, and every write through the file drops the snapshot.
 * For a hint only (the cart's preview of a transfer). Sheets client stubbed;
 * no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const sheets = require('../../../src/repositories/sheetsClient');
const inventoryRepo = require('../../../src/repositories/inventoryRepository');

/** One stock row as the sheet returns it: 23 cells, bale number first, design in the column parseRow reads. */
function withSheet(fn) {
  const orig = { read: sheets.readRange };
  const state = { reads: 0 };
  sheets.readRange = async () => {
    state.reads += 1;
    // A row built by the repository's own writer shape, so parseRow keeps it.
    return [inventoryRepo.toRow({ packageNo: '8801', design: '9031-C', shade: '3', thanNo: '1', yards: 30, status: 'available', warehouse: 'Kano office' })];
  };
  inventoryRepo.invalidateCache();
  return Promise.resolve(fn(state)).finally(() => {
    sheets.readRange = orig.read;
    inventoryRepo.invalidateCache();
  });
}

test('nothing read yet: no snapshot, and asking for one reads nothing', async () => {
  await withSheet(async (state) => {
    assert.equal(inventoryRepo.recentAll(60000), null);
    assert.equal(state.reads, 0);
  });
});

test('after a read the snapshot is handed back while it is young enough, without another read', async () => {
  await withSheet(async (state) => {
    const all = await inventoryRepo.getAll();
    assert.equal(state.reads, 1);
    assert.equal(all.length, 1);
    assert.equal(inventoryRepo.recentAll(60000), all, 'the very rows getAll gave');
    assert.equal(state.reads, 1, 'no sheet read');
    // An age that is not a positive number never matches.
    assert.equal(inventoryRepo.recentAll(0), null);
    assert.equal(inventoryRepo.recentAll(-5), null);
    assert.equal(inventoryRepo.recentAll(undefined), null);
    assert.equal(inventoryRepo.recentAll('x'), null);
  });
});

test('a snapshot older than the age asked is not handed back', async () => {
  await withSheet(async () => {
    await inventoryRepo.getAll();
    const realNow = Date.now;
    try {
      const t0 = realNow();
      Date.now = () => t0 + 59000;
      assert.ok(inventoryRepo.recentAll(60000), 'still young at 59 s');
      Date.now = () => t0 + 61000;
      assert.equal(inventoryRepo.recentAll(60000), null, 'too old at 61 s');
    } finally {
      Date.now = realNow;
    }
  });
});

test('a write drops the snapshot (invalidateCache): the hint is never older than the last write', async () => {
  await withSheet(async () => {
    await inventoryRepo.getAll();
    assert.ok(inventoryRepo.recentAll(60000));
    inventoryRepo.invalidateCache();
    assert.equal(inventoryRepo.recentAll(60000), null);
  });
});

test('a read that was on its way while a write ran is not handed out as the snapshot', async () => {
  // Re-check P1: the read begins, a write of this process lands and drops the
  // cache, then the read comes back with the rows of BEFORE the write and
  // fills the cache again. The hint must not serve those rows for a minute.
  const orig = sheets.readRange;
  let release;
  let status = 'available';
  sheets.readRange = () => {
    const seen = status; // what the sheet held when the read began
    return new Promise((resolve) => {
      release = () => resolve([inventoryRepo.toRow({ packageNo: '8801', design: '9031-C', shade: '3', thanNo: '1', yards: 30, status: seen, warehouse: 'Kano office' })]);
    });
  };
  inventoryRepo.invalidateCache();
  try {
    const reading = inventoryRepo.getAll(true);
    status = 'sold'; // the write…
    inventoryRepo.invalidateCache(); // …and what every writer of the file does after it
    release();
    const stale = await reading;
    assert.equal(stale[0].status, 'available', 'the read itself answers with what it read');
    assert.equal(inventoryRepo.recentAll(60000), null, 'but it is not a snapshot the hint may use');

    // The next complete read is a snapshot again.
    const next = inventoryRepo.getAll(true);
    release();
    const fresh = await next;
    assert.equal(fresh[0].status, 'sold');
    assert.equal(inventoryRepo.recentAll(60000), fresh);
  } finally {
    sheets.readRange = orig;
    inventoryRepo.invalidateCache();
  }
});

test('getAll keeps its own five-second cache exactly as before', async () => {
  await withSheet(async (state) => {
    const a = await inventoryRepo.getAll();
    const b = await inventoryRepo.getAll();
    assert.equal(b, a, 'the second call is the cached rows');
    assert.equal(state.reads, 1);
    await inventoryRepo.getAll(true);
    assert.equal(state.reads, 2, 'fresh = a read');
    inventoryRepo.invalidateCache();
    await inventoryRepo.getAll();
    assert.equal(state.reads, 3, 'after a write = a read');
  });
});
