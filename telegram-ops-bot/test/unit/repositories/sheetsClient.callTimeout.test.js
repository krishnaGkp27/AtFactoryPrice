'use strict';

/**
 * RET-9 — every call to Google Sheets carries a time limit, the sign-in as well.
 *
 * The writers of the stock rates take turns; a call Google never answers would
 * have held every later sale and price change until a restart. The limit lies
 * above Google's own (180 seconds a request): what the sheet reads after a call
 * was cut off is final. The real googleapis client is built here; only the
 * sign-in is a stand-in, which gets each finished request instead of the network.
 */

process.env.GOOGLE_CREDENTIALS_JSON = JSON.stringify({ client_email: 'limit@test', private_key: 'not-a-key' });
process.env.GOOGLE_SHEET_ID = 'sheet-under-test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');

const asked = [];
let signIn = null;
const RealAuth = google.auth.GoogleAuth;
google.auth.GoogleAuth = class {
  constructor(o) { signIn = o; }

  async getClient() { return { request: async (o) => { asked.push([o.method, o.timeout]); return { data: { values: [], sheets: [] } }; } }; }
};
const sheets = require('../../../src/repositories/sheetsClient');

test('reads and writes alike end when Google has not answered after its own limit', async () => {
  await sheets.readRange('Inventory', 'A2:W');
  await sheets.updateRange('Inventory', 'A2', [['x']]);
  await sheets.appendRows('Inventory', [['x']]);
  await sheets.batchUpdateRanges('Inventory', [{ range: 'A2', values: [['x']] }]);
  await sheets.getSheetNames();
  assert.deepEqual(asked, [['GET', 200000], ['PUT', 200000], ['POST', 200000], ['POST', 200000], ['GET', 200000]]);
});

test('…and so does the sign-in every call waits for: the real client takes the limit from these options', async () => {
  const client = await new RealAuth(signIn).getClient();
  assert.equal(client.transporter.defaults.timeout, 200000);
});

test('a call without an answer is told in words: the library names the workbook and nothing else', async () => {
  const { withRetry } = sheets._internals;
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/sheet-under-test/values/x';
  const lost = Object.assign(new Error(`request to ${url} failed, reason: read ECONNRESET`), { code: 'ECONNRESET', config: { url } });
  await assert.rejects(withRetry(async () => { throw lost; }, 'updateRange(Inventory)'), (e) => {
    assert.deepEqual([e.message, e.code, e.cause === lost, sheets.wasRefused(e)], ['Google Sheets did not answer (updateRange(Inventory))', 'ECONNRESET', true, false]);
    return true;
  });
  // An answer keeps its own words.
  const refused = Object.assign(new Error('Unable to parse range: X!A1'), { code: 400, config: { url }, response: { status: 400 } });
  await assert.rejects(withRetry(async () => { throw refused; }, 'x'), refused);
});

test('lookAgain: the sheet is read again while the connection is down; null when it stays down', async () => {
  const { governor } = sheets._internals;
  const { sleep, now } = governor;
  const waits = [];
  let clock = 0;
  governor.sleep = async (ms) => { waits.push(ms); clock += ms; };
  governor.now = () => clock;
  try {
    let fails = 2;
    assert.equal(await sheets.lookAgain(async () => { if (fails) { fails -= 1; throw new Error('socket hang up'); } return 'read'; }), 'read');
    assert.deepEqual(waits, [0, 2000, 5000]);
    assert.equal(await sheets.lookAgain(async () => false), false, 'what was read, also when it says no');
    waits.length = 0;
    assert.equal(await sheets.lookAgain(async () => { throw new Error('socket hang up'); }), null);
    assert.deepEqual(waits, [0, 2000, 5000, 15000]);
    waits.length = 0;
    assert.equal(await sheets.lookAgain(async () => { clock += 600000; throw new Error('no answer'); }), null);
    assert.deepEqual(waits, [0], 'a read that itself took minutes is not repeated');
  } finally { Object.assign(governor, { sleep, now }); }
});
