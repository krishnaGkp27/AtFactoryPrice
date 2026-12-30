'use strict';

/**
 * FIX-RETURNBOOKS — a ledger entry whose ANSWER was lost, or was a 503, is
 * looked for on the sheet by its own id before it is sent again and before it
 * counts as failed: written twice, or named as missing and posted by hand, the
 * customer would be credited twice. A write Google refused, or one that is not
 * on the sheet, still throws.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '../../../src');
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const ledger = require(path.join(SRC, 'repositories/ledgerRepository'));

const entry = { entry_id: 'E-1', txn_id: 'T-1', date: '2026-12-29', account_code: '1200', ledger_name: 'Accounts Receivable', debit: 0, credit: 43500, narration: 'Return', customer_id: 'CUS-1' };
const lost = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const refused = () => Object.assign(new Error('Invalid value'), { code: 400, response: { status: 400 } });
const unavailable = () => Object.assign(new Error('The service is currently unavailable.'), { code: 503, response: { status: 503 } });
sheets._internals.governor.sleep = async () => {}; // a sheet that cannot be read is asked again at once

/**
 * One write on a sheet that takes the rows or not, answers or not, and can or
 * cannot be read: what came of it, the rows on the sheet, the reads. `lands` and
 * `error` by send when they are lists; `unreadable`: how many reads fail.
 */
async function append(it, { lands, error, unreadable = 0 }, write = () => ledger.append(it)) {
  const orig = { append: sheets.appendRows, read: sheets.readRange };
  const rows = [];
  let sent = 0;
  let reads = 0;
  const nth = (v) => (Array.isArray(v) ? v[sent - 1] : v);
  sheets.appendRows = async (_sheet, list, opts) => {
    sent += 1;
    assert.deepEqual(opts, { retry503: false }, 'the client never repeats it by itself');
    if (nth(lands)) rows.push(...list.map((r) => r.map(String)));
    if (nth(error)) throw nth(error);
  };
  sheets.readRange = async () => { reads += 1; if (reads <= unreadable) throw new Error('read refused'); return rows; };
  try {
    const result = await write().then(() => 'saved', (e) => e.message);
    return [result, rows.length, reads];
  } finally { sheets.appendRows = orig.append; sheets.readRange = orig.read; }
}

test('the row an entry is written as, column by column', async () => {
  const orig = sheets.appendRows;
  const rows = [];
  sheets.appendRows = async (sheet, list) => { rows.push([sheet, ...list]); };
  try {
    await ledger.append({ ...entry, bank_account: 'Bank A', created_by: '777', created_at: '2026-12-29T10:00:00.000Z' });
    await ledger.append({ entry_id: 'E-2', txn_id: 'T-2', date: '2026-12-29', account_code: '1002', ledger_name: 'Bank', debit: 500 });
  } finally { sheets.appendRows = orig; }
  assert.deepEqual(rows[0], [ledger.SHEET, ['E-1', 'T-1', '2026-12-29', '1200', 'Accounts Receivable', 0, 43500, 'Return', '777', '2026-12-29T10:00:00.000Z', 'CUS-1', 'Bank A']]);
  assert.match(rows[1][1][9], /^\d{4}-\d\d-\d\dT/, 'stamped now when it brings no time');
  rows[1][1][9] = 'now';
  assert.deepEqual(rows[1], [ledger.SHEET, ['E-2', 'T-2', '2026-12-29', '1002', 'Bank', 500, 0, '', '', 'now', '', '']]);
});

test('an entry that landed although its answer was lost counts as saved', async () => {
  assert.deepEqual(await append(entry, { lands: true, error: lost() }), ['saved', 1, 1]);
});

test('one that did not land, or that Google refused, fails as before', async () => {
  assert.deepEqual(await append(entry, { lands: false, error: lost() }), ['socket hang up', 0, 1]);
  assert.deepEqual(await append(entry, { lands: false, error: refused() }), ['Invalid value', 0, 0], 'nothing to look for');
});

test('the sheet is read again while the connection is down; when it stays down the error says that it is not known', async () => {
  assert.deepEqual(await append(entry, { lands: true, error: lost(), unreadable: 3 }), ['saved', 1, 4]);
  const [told, , reads] = await append(entry, { lands: true, error: lost(), unreadable: 99 });
  assert.match(told, /^Google did not say whether the entry was written.*Look at the statement first; post it only if it is not there$/);
  assert.equal(reads, 4);
});

test('a 503 is sent again only when the entry is not there: never two rows for one entry', async () => {
  assert.deepEqual(await append(entry, { lands: true, error: unavailable() }), ['saved', 1, 1], 'it had landed');
  assert.deepEqual(await append(entry, { lands: [false, false, true], error: [unavailable(), unavailable(), null] }), ['saved', 1, 2]);
  assert.deepEqual(await append(entry, { lands: false, error: unavailable() }), ['The service is currently unavailable.', 0, 3], 'three sends');
  assert.deepEqual(await append(entry, { lands: [false, true], error: [unavailable(), lost()] }), ['saved', 1, 2]);
  const byStatus = Object.assign(new Error('unavailable'), { response: { status: 503 } });
  assert.deepEqual(await append(entry, { lands: [false, true], error: [byStatus, null] }), ['saved', 1, 1], 'known by the answer\'s status alone');
  assert.deepEqual(await append(entry, { lands: false, error: new Error('no answer at all') }), ['no answer at all', 0, 1]);
});

test('the two rows of a payment are written once in the same way', async () => {
  const pair = () => ledger.appendPair({ ...entry, entry_id: 'E-7', debit: 500, credit: 0 }, { ...entry, entry_id: 'E-8', credit: 500 });
  assert.deepEqual(await append(null, { lands: true, error: unavailable() }, pair), ['saved', 2, 1]);
  assert.deepEqual(await append(null, { lands: true, error: lost() }, pair), ['saved', 2, 1]);
  assert.deepEqual(await append(null, { lands: false, error: refused() }, pair), ['Invalid value', 0, 0]);
});

test('an ordinary write reads nothing back; an entry with no id of its own is never taken for another', async () => {
  assert.deepEqual(await append(entry, { lands: true }), ['saved', 1, 0]);
  assert.deepEqual(await append({ ...entry, entry_id: '' }, { lands: true, error: lost() }), ['socket hang up', 1, 0]);
});
