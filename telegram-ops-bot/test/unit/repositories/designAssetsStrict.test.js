'use strict';

require('../../helpers/noNetwork');

/**
 * DRV-1 — designAssetsRepository.getAllStrict: a DesignAssets read that
 * FAILS throws, so 📥 Photos from Drive never takes "could not be read" for
 * "nothing was sent yet". getAll keeps its old answer (an empty list).
 * Real repository over fake sheets — no Sheets API.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets } = require('../../helpers/controllerHarness');
const repo = require('../../../src/repositories/designAssetsRepository');

function row(design, status, notes) {
  return [design, 'fabric', '2', '[{"n":1,"t":"Black"},{"n":2,"t":"Navy"}]',
    'RAW1', '', 'LAB1', '', '', status, '111', '2026-12-01T00:00:00Z', 'R-1', '', notes, 'Dec26'];
}

let fake;
let restore;
let failing = false;
test.before(() => {
  fake = createFakeSheets({ DesignAssets: [
    [...repo.HEADERS],
    row('9121', 'active', 'drive:FAKEID1 · 9121-1.jpg'),
    row('77032', 'pending', ''),
  ] });
  const read = fake.readRange.bind(fake);
  fake.readRange = async (sheet, range) => {
    if (failing && sheet === repo.SHEET && String(range).startsWith('A2')) throw new Error('quota');
    return read(sheet, range);
  };
  restore = installFakeSheets(fake);
});
test.after(() => { restore(); repo.invalidateCache(); });
test.beforeEach(() => { failing = false; repo.invalidateCache(); });

test('a readable sheet: getAllStrict answers the same rows as getAll', async () => {
  const strict = await repo.getAllStrict();
  const loose = await repo.getAll();
  assert.equal(strict.length, 2);
  assert.deepEqual(strict.map((r) => r.design), ['9121', '77032']);
  assert.deepEqual(loose.map((r) => r.design), ['9121', '77032']);
  assert.equal(strict[0].notes, 'drive:FAKEID1 · 9121-1.jpg');
  assert.equal(strict[0].shades.length, 2);
});

test('a failed read: getAllStrict throws, getAll still answers []', async () => {
  failing = true;
  await assert.rejects(repo.getAllStrict(), /quota/);
  repo.invalidateCache();
  assert.deepEqual(await repo.getAll(), [], 'the older readers keep their empty list');
});

test('a failed read is not cached for the strict reader: the next read recovers', async () => {
  failing = true;
  await assert.rejects(repo.getAllStrict(), /quota/);
  failing = false;
  const rows = await repo.getAllStrict();
  assert.equal(rows.length, 2);
});
