'use strict';

/**
 * FIX-SETLIST — schemaMapper seeds BANK_LIST only when the Settings sheet
 * was READ and holds none. A failed read at boot used to answer the in-code
 * DEFAULTS (no BANK_LIST) and the seed then replaced the owner's list.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

installFakeSheets(createFakeSheets({}));
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const schemaMapper = require(path.join(SRC, 'services/schemaMapper'));

/** Run initialize() with only a Settings tab whose first data read is (or is not) refused. */
async function bootWith({ failData }) {
  const writes = [];
  let failLeft = failData ? 1 : 0;   // a transient outage: the NEXT data read fails
  const real = {
    readRange: sheets.readRange, updateRange: sheets.updateRange, appendRows: sheets.appendRows,
    getSheetNames: sheets.getSheetNames, addSheet: sheets.addSheet,
  };
  sheets.getSheetNames = async () => ['Settings'];
  sheets.readRange = async (name, range) => {
    if (name !== 'Settings') return [];
    if (/1$/.test(range)) return [['key', 'value', 'updated_at']];
    if (failLeft > 0) { failLeft -= 1; throw new Error('read refused (test)'); }
    return [['OTHER_KEY', 'x', '']];
  };
  sheets.updateRange = async (name, range, values) => { writes.push({ name, range, values }); };
  sheets.appendRows = async (name, rows) => { writes.push({ name, rows }); };
  sheets.addSheet = async () => {};
  settingsRepository.invalidateCache();
  try { await schemaMapper.initialize(); } finally { Object.assign(sheets, real); }
  return writes.filter((w) => JSON.stringify(w).includes('BANK_LIST'));
}

test('a failed Settings read at boot writes no BANK_LIST', async () => {
  assert.deepEqual(await bootWith({ failData: true }), []);
});

test('a readable Settings sheet with no BANK_LIST is seeded as before', async () => {
  const w = await bootWith({ failData: false });
  assert.equal(w.length, 1, 'one seed write');
});
