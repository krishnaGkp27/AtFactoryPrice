'use strict';

/**
 * TRF-26 — the three opt-in guards of inventoryRepository.transitionBales,
 * checked on the function's OWN fresh read: `expect` objects (number +
 * design + store), `uniqueUids` (an id held by two rows moves nothing) and
 * `wholeGroups` (a complete bale moves whole or not at all). Without any of
 * them the function behaves exactly as before — the write is captured.
 * Made-up rows; sheets client stubbed; no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const sheets = require('../../../src/repositories/sheetsClient');
const inventoryRepo = require('../../../src/repositories/inventoryRepository');
const baleMovementLog = require('../../../src/services/baleMovementLog');
const transferUnits = require('../../../src/services/transferUnits');

// A PackageNo … D Design, E Shade, F ThanNo, G Yards, H Status, I Warehouse … R uid … V container.
function invRow(pkg, thanNo, status, opts = {}) {
  return [pkg, '', '', opts.design || 'D100', opts.shade || '3', String(thanNo), '30', status,
    opts.wh || 'Store A', '100', '2026-01-01', '', '', '', '', '', 'fabric',
    opts.uid !== undefined ? opts.uid : `U-${pkg}-${thanNo}`, '2026-01-01', '', '', opts.c || 'Dec26'];
}

function withInventory(rows, fn) {
  const orig = { read: sheets.readRange, batch: sheets.batchUpdateRanges, record: baleMovementLog.record };
  const calls = { batch: [], record: [] };
  sheets.readRange = async () => rows.map((r) => [...r]);
  sheets.batchUpdateRanges = async (sheet, updates) => { calls.batch.push({ sheet, updates }); };
  baleMovementLog.record = async (moved, m) => { calls.record.push({ moved, m }); return moved.length; };
  inventoryRepo.invalidateCache();
  return Promise.resolve(fn(calls)).finally(() => {
    sheets.readRange = orig.read; sheets.batchUpdateRanges = orig.batch; baleMovementLog.record = orig.record;
    inventoryRepo.invalidateCache();
  });
}

const SHEET = () => [
  invRow('801', 1, 'available'), invRow('801', 2, 'available'),
  invRow('802', 1, 'available'), invRow('802', 2, 'sold'),
  invRow('803', 1, 'available', { uid: 'U-DUP' }), invRow('804', 1, 'available', { uid: 'U-DUP' }),
];

test('no new options: the write is exactly the write of before (by uid and by number)', async () => {
  await withInventory(SHEET(), async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801'], 'available', 'in_transit', 'Store B',
      { uids: ['U-801-1', 'U-801-2'], expect: new Map([['U-801-1', '801']]), on: '2026-12-19', ref: 'TR-1' });
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H2', 'I2', 'P2', 'H3', 'I3', 'P3']);
    assert.deepEqual(calls.batch[0].updates.filter((u) => u.range.startsWith('H')).map((u) => u.values[0][0]), ['in_transit', 'in_transit']);
    assert.equal(moved.length, 2);
    assert.deepEqual(Object.keys(moved), ['0', '1'], 'the plain array: no extra property');
    assert.equal(moved.dropped, undefined);
    assert.equal(moved.groupDrops, undefined);
  });
  await withInventory(SHEET(), async (calls) => {
    // A uid held twice is flipped twice without the new option (today).
    const moved = await inventoryRepo.transitionBales([], 'available', 'in_transit', null, { uids: ['U-DUP'] });
    assert.equal(moved.length, 2);
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H6', 'P6', 'H7', 'P7']);
  });
  await withInventory(SHEET(), async (calls) => {
    // The by-number path with a store scope (pre-uid transfers), unchanged.
    const moved = await inventoryRepo.transitionBales(['802'], 'available', 'in_transit', 'Store B', { warehouse: 'Store A' });
    assert.deepEqual(moved.map((r) => r.rowIndex), [4]);
    assert.equal(calls.batch.length, 1);
  });
});

test('uniqueUids: an id held by two rows of the read moves nothing and is named', async () => {
  await withInventory(SHEET(), async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801', '803'], 'available', 'in_transit', 'Store B',
      { uids: ['U-801-1', 'U-DUP'], uniqueUids: true });
    assert.deepEqual(moved.map((r) => r.baleUid), ['U-801-1']);
    assert.deepEqual(moved.dropped, ['U-DUP']);
    assert.deepEqual(moved.groupDrops, []);
    assert.deepEqual(calls.batch[0].updates.map((u) => u.range), ['H2', 'I2', 'P2']);
  });
});

test('wholeGroups: a complete bale flips whole; one whose rows are not exactly the group is left whole', async () => {
  const key801 = transferUnits.bKey({ design: 'D100', n: '801', c: 'Dec26' });
  const key802 = transferUnits.bKey({ design: 'D100', n: '802', c: 'Dec26' });
  await withInventory(SHEET(), async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801', '802'], 'available', 'in_transit', 'Store B', {
      uids: ['U-801-1', 'U-801-2', 'U-802-1'], uniqueUids: true,
      wholeGroups: [{ key: key801, uids: ['U-801-1', 'U-801-2'], store: 'Store A' },
        // 802 has a sold than on the sheet: its rows are not the group.
        { key: key802, uids: ['U-802-1'], store: 'Store A' }],
    });
    assert.deepEqual(moved.map((r) => r.baleUid), ['U-801-1', 'U-801-2']);
    assert.deepEqual(moved.groupDrops.map((g) => g.key), [key802]);
    assert.equal(calls.batch.length, 1);
  });
  // One row of the group no longer flips (moved to another store since):
  // the WHOLE group is left, nothing of it written.
  const moved = SHEET();
  moved[1][8] = 'Store C';
  await withInventory(moved, async (calls) => {
    const out = await inventoryRepo.transitionBales(['801'], 'available', 'in_transit', 'Store B', {
      uids: ['U-801-1', 'U-801-2'], uniqueUids: true,
      wholeGroups: [{ key: key801, uids: ['U-801-1', 'U-801-2'], store: 'Store A' }],
    });
    assert.equal(out.length, 0);
    assert.equal(calls.batch.length, 0, 'nothing written');
    assert.equal(out.groupDrops.length, 1);
  });
});

test('wholeGroups: a than appended to the bale since (one row more than the group) leaves it whole', async () => {
  const key = transferUnits.bKey({ design: 'D100', n: '801', c: 'Dec26' });
  const rows = [...SHEET(), invRow('0801', 3, 'available')];
  await withInventory(rows, async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801'], 'available', 'in_transit', 'Store B', {
      uids: ['U-801-1', 'U-801-2'], uniqueUids: true,
      wholeGroups: [{ key, uids: ['U-801-1', 'U-801-2'], store: 'Store A' }],
    });
    assert.equal(moved.length, 0);
    assert.equal(calls.batch.length, 0);
  });
});

test('expect objects: number, design and store are compared on the write\'s read', async () => {
  await withInventory(SHEET(), async (calls) => {
    const expect = new Map([
      ['U-801-1', { n: '0801', design: 'd100', warehouse: 'store a' }], // 0801 = 801, case ignored
      ['U-801-2', { n: '801', design: 'OTHER', warehouse: 'Store A' }],
      ['U-802-1', { n: '802', design: 'D100', warehouse: 'Store Z' }],
    ]);
    const moved = await inventoryRepo.transitionBales(['801', '802'], 'available', 'in_transit', 'Store B',
      { uids: ['U-801-1', 'U-801-2', 'U-802-1'], expect, uniqueUids: true });
    assert.deepEqual(moved.map((r) => r.baleUid), ['U-801-1']);
    assert.equal(calls.batch.length, 1);
  });
  await withInventory(SHEET(), async () => {
    // A string expectation still means the number alone (EDB-3).
    const moved = await inventoryRepo.transitionBales([], 'available', 'in_transit', null,
      { uids: ['U-801-1'], expect: { 'U-801-1': '999' } });
    assert.equal(moved.length, 0);
  });
});

test('a guarded flip with no ids moves nothing (never the by-number fallback)', async () => {
  await withInventory(SHEET(), async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801'], 'available', 'in_transit', 'Store B', { uids: [], uniqueUids: true, wholeGroups: [] });
    assert.equal(moved.length, 0);
    assert.equal(calls.batch.length, 0);
    assert.deepEqual(moved.dropped, []);
  });
});

/* ── Review of step 1 (19-Dec-2026) ─────────────────────────────────────── */

test('review F3: looseBales — a loose than whose bale is complete again on the write\'s read is not flipped and is named', async () => {
  const key = transferUnits.bKey({ design: 'D100', n: '802', c: 'Dec26' });
  const rows = SHEET();
  rows[3][7] = 'available'; // 802/2 came home: 802 is complete in Store A
  await withInventory(rows, async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801', '802'], 'available', 'in_transit', 'Store B', {
      uids: ['U-801-1', 'U-802-1'], uniqueUids: true,
      looseBales: [{ key, store: 'Store A', uids: ['U-802-1'] }],
    });
    assert.deepEqual(moved.map((r) => r.baleUid), ['U-801-1']);
    assert.deepEqual(moved.completeAgain, [{ key, uids: ['U-802-1'] }]);
    assert.deepEqual(Object.keys(moved), ['0']);
    assert.equal(calls.batch.length, 1);
  });
  await withInventory(SHEET(), async () => {
    // 802 still has a sold than: the loose than goes.
    const moved = await inventoryRepo.transitionBales(['802'], 'available', 'in_transit', 'Store B', {
      uids: ['U-802-1'], looseBales: [{ key, store: 'Store A', uids: ['U-802-1'] }],
    });
    assert.deepEqual(moved.map((r) => r.baleUid), ['U-802-1']);
    assert.deepEqual(moved.completeAgain, []);
  });
});

test('review F3: an expectation object may carry the shade and the container; each compared when given', async () => {
  await withInventory(SHEET(), async () => {
    const expect = new Map([
      ['U-801-1', { n: '801', design: 'D100', warehouse: 'Store A', shade: '3', container: 'dec26' }],
      ['U-801-2', { n: '801', design: 'D100', warehouse: 'Store A', shade: '6' }],
      ['U-802-1', { n: '802', design: 'D100', warehouse: 'Store A', container: 'Jul26' }],
    ]);
    const moved = await inventoryRepo.transitionBales(['801', '802'], 'available', 'in_transit', 'Store B',
      { uids: ['U-801-1', 'U-801-2', 'U-802-1'], expect, uniqueUids: true });
    assert.deepEqual(moved.map((r) => r.baleUid), ['U-801-1']);
  });
});

test('review (survivors): an object expectation compares the bale number', async () => {
  await withInventory(SHEET(), async () => {
    const moved = await inventoryRepo.transitionBales([], 'available', 'in_transit', 'Store B',
      { uids: ['U-801-1'], expect: new Map([['U-801-1', { n: '802', design: 'D100', warehouse: 'Store A' }]]), uniqueUids: true });
    assert.equal(moved.length, 0);
  });
});

test('review (survivors): uniqueUids counts ids over the whole sheet (a sold row sharing the id counts)', async () => {
  const rows = [...SHEET(), invRow('805', 1, 'sold', { uid: 'U-801-1' })];
  await withInventory(rows, async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801'], 'available', 'in_transit', 'Store B', { uids: ['U-801-1'], uniqueUids: true });
    assert.equal(moved.length, 0);
    assert.deepEqual(moved.dropped, ['U-801-1']);
    assert.equal(calls.batch.length, 0);
  });
});

test('review (survivors): wholeGroups — a group id now on a row of another bale leaves the whole group', async () => {
  const key = transferUnits.bKey({ design: 'D100', n: '801', c: 'Dec26' });
  const rows = SHEET();
  rows[1][0] = '899'; // 801/2 renumbered: its id left the bale key
  await withInventory(rows, async (calls) => {
    const moved = await inventoryRepo.transitionBales(['801'], 'available', 'in_transit', 'Store B', {
      uids: ['U-801-1', 'U-801-2'], uniqueUids: true,
      wholeGroups: [{ key, uids: ['U-801-1', 'U-801-2'], store: 'Store A' }],
    });
    assert.equal(moved.length, 0);
    assert.deepEqual(moved.groupDrops.map((g) => g.key), [key]);
    assert.equal(calls.batch.length, 0);
  });
});

test('review (survivors): wholeGroups guards on its own (no uniqueUids)', async () => {
  const key802 = transferUnits.bKey({ design: 'D100', n: '802', c: 'Dec26' });
  await withInventory(SHEET(), async (calls) => {
    const moved = await inventoryRepo.transitionBales(['802'], 'available', 'in_transit', 'Store B', {
      uids: ['U-802-1'], wholeGroups: [{ key: key802, uids: ['U-802-1'], store: 'Store A' }],
    });
    assert.equal(moved.length, 0);
    assert.equal(moved.groupDrops.length, 1);
    assert.equal(calls.batch.length, 0);
    // …and with no ids at all it moves nothing (never by number).
    const none = await inventoryRepo.transitionBales(['802'], 'available', 'in_transit', 'Store B', { wholeGroups: [] });
    assert.equal(none.length, 0);
    assert.equal(calls.batch.length, 0);
  });
});
