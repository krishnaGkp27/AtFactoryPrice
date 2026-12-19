'use strict';

/**
 * TRF-26 — ensureRowUids with `opts.taken`: two legacy thans of one bale
 * given ids in one call never share one (a loose than is moved by its id
 * alone), and no id already on the sheet is minted again. Without the
 * option it writes exactly as before. Sheets client and the id generator
 * stubbed; no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const sheets = require('../../../src/repositories/sheetsClient');
const inventoryRepo = require('../../../src/repositories/inventoryRepository');
const idGenerator = require('../../../src/utils/idGenerator');

function withStubs(ids, fn) {
  const orig = { batch: sheets.batchUpdateRanges, mint: idGenerator.baleUid };
  const calls = { batch: [] };
  const queue = [...ids];
  sheets.batchUpdateRanges = async (sheet, updates) => { calls.batch.push({ sheet, updates }); };
  idGenerator.baleUid = () => queue.shift();
  return Promise.resolve(fn(calls)).finally(() => {
    sheets.batchUpdateRanges = orig.batch; idGenerator.baleUid = orig.mint;
  });
}

const legacy = (rowIndex) => ({ rowIndex, packageNo: '8803', _legacy: true, baleUid: `BAL-LEGACY-${rowIndex}`, addedAt: '2026-01-01' });

test('without taken: the write of before (the generator answer used as is, even twice)', async () => {
  await withStubs(['BAL-X', 'BAL-X'], async (calls) => {
    const out = await inventoryRepo.ensureRowUids([legacy(5), legacy(6), { rowIndex: 7, baleUid: 'U-7', _legacy: false }]);
    assert.deepEqual([...out], [[5, 'BAL-X'], [6, 'BAL-X'], [7, 'U-7']]);
    assert.deepEqual(calls.batch[0].updates, [
      { range: 'R5:S5', values: [['BAL-X', '2026-01-01']] },
      { range: 'R6:S6', values: [['BAL-X', '2026-01-01']] },
    ]);
  });
});

test('with taken: minted unique against the sheet and against each other', async () => {
  await withStubs(['BAL-ON-SHEET', 'BAL-A', 'BAL-A', 'BAL-B'], async (calls) => {
    const taken = new Set(['BAL-ON-SHEET']);
    const out = await inventoryRepo.ensureRowUids([legacy(5), legacy(6)], { taken });
    assert.deepEqual([...out], [[5, 'BAL-A'], [6, 'BAL-B']]);
    assert.equal(calls.batch.length, 1);
    assert.deepEqual(calls.batch[0].updates.map((u) => u.values[0][0]), ['BAL-A', 'BAL-B']);
    assert.deepEqual([...taken], ['BAL-ON-SHEET'], "the caller's set is not changed");
  });
});

test('with taken and no legacy row: nothing written', async () => {
  await withStubs([], async (calls) => {
    const out = await inventoryRepo.ensureRowUids([{ rowIndex: 3, baleUid: 'U-3' }], { taken: [] });
    assert.deepEqual([...out], [[3, 'U-3']]);
    assert.equal(calls.batch.length, 0);
  });
});
