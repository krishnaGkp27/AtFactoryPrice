'use strict';

/**
 * PL-3b (02-Dec-2026) — an append that may not be re-sent blindly.
 *
 * `appendRows(sheet, rows, { retry503: false })` sends the rows to Google
 * once when Google answers 503: that answer does not say whether the rows
 * were written, and a second send could write a whole container twice. The
 * caller (inventoryRepository.appendBale, `confirm`) looks at the sheet
 * instead. Every other append keeps the retry it always had.
 *
 * googleapis is stubbed at the module boundary before sheetsClient loads —
 * no credentials, no network.
 */

process.env.GOOGLE_CREDENTIALS_JSON = JSON.stringify({ client_email: 'append@test', private_key: 'not-a-key' });
process.env.GOOGLE_SHEET_ID = 'sheet-under-test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');

const calls = [];
let answer = async () => ({ data: {} });
google.auth.GoogleAuth = class FakeGoogleAuth { async getClient() { return {}; } };
google.sheets = () => ({
  spreadsheets: { values: { append: async (params) => { calls.push(params); return answer(params); } } },
});

const sheetsClient = require('../../../src/repositories/sheetsClient');
const { governor } = sheetsClient._internals;
governor.sleep = async () => {}; // the retry waits against this; no real seconds in a test

const unavailable = () => { const e = new Error('The service is currently unavailable.'); e.code = 503; return e; };

test('an append goes to the table that starts at A1, as typed values, inserting rows', async () => {
  calls.length = 0;
  answer = async () => ({ data: {} });
  await sheetsClient.appendRows('Inventory', [['746', 'SA/2521']]);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    [calls[0].spreadsheetId, calls[0].range, calls[0].valueInputOption, calls[0].insertDataOption, calls[0].requestBody.values],
    ['sheet-under-test', 'Inventory!A1', 'USER_ENTERED', 'INSERT_ROWS', [['746', 'SA/2521']]]);
});

test('retry503: false — a 503 is sent once and handed to the caller as it is', async () => {
  calls.length = 0;
  const err = unavailable();
  answer = async () => { throw err; };
  await assert.rejects(sheetsClient.appendRows('Inventory', [['746']], { retry503: false }), (e) => e === err);
  assert.equal(calls.length, 1, 'not sent a second time');
});

test('without the option a 503 is retried as before, and a quota refusal is retried either way', async () => {
  calls.length = 0;
  let n = 0;
  answer = async () => { n += 1; if (n < 3) throw unavailable(); return { data: {} }; };
  await sheetsClient.appendRows('AuditLog', [['x']]);
  assert.equal(calls.length, 3);

  calls.length = 0;
  n = 0;
  answer = async () => { n += 1; if (n < 2) { const e = new Error('Quota exceeded'); e.code = 429; throw e; } return { data: {} }; };
  await sheetsClient.appendRows('Inventory', [['746']], { retry503: false });
  assert.equal(calls.length, 2, 'Google refused the first one outright, so nothing was written');
});

test('raw: true — the cells are stored exactly as given: nothing is parsed, no apostrophe is added', async () => {
  calls.length = 0;
  answer = async () => ({ data: {} });
  const rows = [['0746', '10/11', '=SUM(A1)', '+2348000000000', 77019, '2026-07-15T12:00:00.000Z']];
  await sheetsClient.appendRows('CatalogStock', rows, { raw: true, retry503: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].valueInputOption, 'RAW');
  assert.deepEqual(calls[0].requestBody.values, rows, 'a formula-looking string is plain text under RAW, so it is not escaped');

  // Without the option the same cells go out typed in, formulas and phones escaped, as before.
  calls.length = 0;
  await sheetsClient.appendRows('CatalogStock', rows);
  assert.equal(calls[0].valueInputOption, 'USER_ENTERED');
  assert.deepEqual(calls[0].requestBody.values, [['0746', '10/11', "'=SUM(A1)", "'+2348000000000", 77019, '2026-07-15T12:00:00.000Z']]);
});
