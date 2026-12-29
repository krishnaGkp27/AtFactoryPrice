'use strict';

/**
 * RET-9 — every call to Google Sheets carries a time limit.
 *
 * The writers of the stock rates take turns; a call Google never answers would
 * have held every later sale and price change until a restart. The real
 * googleapis client is built here; only the sign-in is a stand-in, which gets
 * each finished request instead of the network.
 */

process.env.GOOGLE_CREDENTIALS_JSON = JSON.stringify({ client_email: 'limit@test', private_key: 'not-a-key' });
process.env.GOOGLE_SHEET_ID = 'sheet-under-test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');

const asked = [];
google.auth.GoogleAuth = class { async getClient() { return { request: async (o) => { asked.push([o.method, o.timeout]); return { data: { values: [], sheets: [] } }; } }; } };
const sheets = require('../../../src/repositories/sheetsClient');

test('reads and writes alike end after two minutes without an answer', async () => {
  await sheets.readRange('Inventory', 'A2:W');
  await sheets.updateRange('Inventory', 'A2', [['x']]);
  await sheets.appendRows('Inventory', [['x']]);
  await sheets.batchUpdateRanges('Inventory', [{ range: 'A2', values: [['x']] }]);
  await sheets.getSheetNames();
  assert.deepEqual(asked, [['GET', 120000], ['PUT', 120000], ['POST', 120000], ['POST', 120000], ['GET', 120000]]);
});
