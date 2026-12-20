'use strict';

/**
 * FIX-SETLIST — settingsRepository.getAllFresh: the Settings map with no
 * cache, for a caller that rewrites a list (a hand edit inside the 30 s
 * cache must not be lost) and must tell "could not be read" from "not set".
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

const fake = createFakeSheets({
  Settings: [['key', 'value', 'updated_at'], ['BANK_LIST', 'GTBank', '2026-12-01T00:00:00Z']],
});
let reads = 0;
let fail = false;
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  if (name === 'Settings') {
    reads += 1;
    if (fail) throw new Error('read refused (test)');
  }
  return realRead(name, range);
};
installFakeSheets(fake);

const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));

function reset() { reads = 0; fail = false; settingsRepository.invalidateCache(); }

test('getAllFresh reads the sheet even with a warm cache', async () => {
  reset();
  await settingsRepository.getAllStrict();
  await settingsRepository.getAllStrict();
  assert.equal(reads, 1, 'getAllStrict is cached');
  fake._store.get('Settings')[1][1] = 'GTBank,Zenith';
  const fresh = await settingsRepository.getAllFresh();
  assert.equal(reads, 2, 'getAllFresh read the sheet');
  assert.equal(fresh.BANK_LIST, 'GTBank,Zenith');
});

test('getAllFresh throws when the read fails (no DEFAULTS)', async () => {
  reset();
  fail = true;
  await assert.rejects(() => settingsRepository.getAllFresh(), /read refused/);
});

test('getAllFresh refreshes the cache', async () => {
  reset();
  await settingsRepository.getAllFresh();
  const n = reads;
  await settingsRepository.getAll();
  assert.equal(reads, n, 'a following getAll() makes no read');
});
