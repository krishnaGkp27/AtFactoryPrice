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
const sent = [];
let signIn = null;
const RealAuth = google.auth.GoogleAuth;
google.auth.GoogleAuth = class {
  constructor(o) { signIn = o; }

  async getClient() { return { request: async (o) => { asked.push([o.method, o.timeout]); sent.push(o.data); return { data: { values: [], sheets: [] } }; } }; }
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

test('one request can change two tabs: a range names its own, else it is the tab asked for', async () => {
  sent.length = 0;
  await sheets.batchUpdateRanges('Inventory', [{ range: 'H7:P7', values: [['sold']] }, { sheet: 'ApprovalQueue', range: 'C5', values: [['{}']] }]);
  assert.deepEqual(sent, [{ valueInputOption: 'USER_ENTERED', data: [
    { range: 'Inventory!H7:P7', values: [['sold']] }, { range: 'ApprovalQueue!C5', values: [['{}']] },
  ] }], 'a sale\'s goods and its request\'s own list of them are there together, or neither is');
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
    // "Not there" counts only from the last look, and only when that one could read.
    const looks = (...answers) => async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; };
    const down = new Error('socket hang up');
    waits.length = 0;
    assert.equal(await sheets.lookAgain(looks(false, false, false, false)), false);
    assert.deepEqual(waits, [0, 2000, 5000, 15000]);
    assert.equal(await sheets.lookAgain(looks(false, false, true)), true, 'it landed a moment later');
    assert.equal(await sheets.lookAgain(looks(false, false, false, down)), null, 'nobody knows what happened since');
    assert.equal(await sheets.lookAgain(looks(false, down, down, down)), null);
    assert.equal(await sheets.lookAgain(looks(down, down, down, false)), false);
    // A write that is sent again anyway: the first look that can be read decides.
    waits.length = 0;
    assert.equal(await sheets.lookAgain(looks(false, true), 4000), false);
    assert.equal(await sheets.lookAgain(looks(down, false, true), 4000), false);
    assert.deepEqual(waits, [4000, 4000, 2000]);
    waits.length = 0;
    assert.equal(await sheets.lookAgain(async () => { throw new Error('socket hang up'); }), null);
    assert.deepEqual(waits, [0, 2000, 5000, 15000]);
    waits.length = 0;
    assert.equal(await sheets.lookAgain(async () => { clock += 600000; throw new Error('no answer'); }), null);
    assert.deepEqual(waits, [0], 'a read that itself took minutes is not repeated');
    waits.length = 0;
    assert.equal(await sheets.lookAgain(async () => { clock += 600000; return false; }), false, 'and what it read by then is final');
    assert.deepEqual(waits, [0]);
  } finally { Object.assign(governor, { sleep, now }); }
});

test('pauseBefore: as long as the client itself waits before it sends a busy call again; nothing for another error, or after the last try', () => {
  const busy = Object.assign(new Error('unavailable'), { code: 503 });
  const seconds = [0, 1, 2, 3, 4, 5].map((n) => Math.floor(sheets.pauseBefore(busy, n) / 1000));
  assert.deepEqual(seconds, [2, 4, 8, 16, 32, 0]);
  assert.equal(sheets.pauseBefore(new Error('socket hang up'), 0), 0);
  assert.equal(sheets.pauseBefore(Object.assign(new Error('Invalid value'), { code: 400 }), 0), 0);
});
