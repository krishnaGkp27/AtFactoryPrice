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
// A clock of its own: every wait is noted, in seconds, and passes at once.
const { governor } = sheets._internals;
let clock = 0;
let waits = [];
governor.now = () => clock;
governor.sleep = async (ms) => { waits.push(Math.floor(ms / 1000)); clock += ms; };

/**
 * One write on a sheet that takes the rows or not, answers or not, and can or
 * cannot be read: what came of it, the rows on the sheet, the reads. `lands` and
 * `error` by send when they are lists; `unreadable`: how many reads fail;
 * `after`: the rows are on the sheet only so many seconds later.
 */
async function append(it, { lands, error, unreadable = 0, after = 0 }, write = () => ledger.append(it)) {
  const orig = { append: sheets.appendRows, read: sheets.readRange };
  const rows = [];
  let due = 0;
  let sent = 0;
  let reads = 0;
  waits = [];
  const nth = (v) => (Array.isArray(v) ? v[sent - 1] : v);
  sheets.appendRows = async (_sheet, list, opts) => {
    sent += 1;
    assert.deepEqual(opts, { retry503: false }, 'the client never repeats it by itself');
    if (nth(lands)) { rows.push(...list.map((r) => r.map(String))); due = clock + after * 1000; }
    if (nth(error)) throw nth(error);
  };
  sheets.readRange = async () => { reads += 1; if (reads <= unreadable) throw new Error('read refused'); return clock >= due ? rows : []; };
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

test('…also when it lands a moment after the connection was cut: "there" counts at once, "not there" only from the last look', async () => {
  assert.deepEqual(await append(entry, { lands: true, error: lost(), after: 1 }), ['saved', 1, 2]);
  assert.deepEqual(await append(entry, { lands: true, error: lost(), after: 20 }), ['saved', 1, 4]);
  assert.deepEqual(waits, [0, 2, 5, 15]);
});

test('one that did not land, or that Google refused, fails as before', async () => {
  assert.deepEqual(await append(entry, { lands: false, error: lost() }), ['socket hang up', 0, 4], 'looked for until the last look');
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
  assert.deepEqual(await append(entry, { lands: [true, true], error: [unavailable(), null], after: 1 }), ['saved', 1, 1], 'it landed a second later');
  assert.deepEqual(await append(entry, { lands: [false, true], error: [unavailable(), lost()] }), ['saved', 1, 2]);
  const byStatus = Object.assign(new Error('unavailable'), { response: { status: 503 } });
  assert.deepEqual(await append(entry, { lands: [false, true], error: [byStatus, null] }), ['saved', 1, 1], 'known by the answer\'s status alone');
  assert.deepEqual(await append(entry, { lands: false, error: new Error('no answer at all') }), ['no answer at all', 0, 4]);
});

test('…and is waited for as long as the client itself waits for a busy Google: six sends in a minute', async () => {
  assert.deepEqual(await append(entry, { lands: [false, false, false, false, false, true], error: [...Array(5).fill(unavailable()), null] }), ['saved', 1, 5]);
  assert.deepEqual(waits, [2, 4, 8, 16, 32]);
  assert.deepEqual(await append(entry, { lands: false, error: unavailable() }), ['The service is currently unavailable.', 0, 9], 'the sixth is the last');
  assert.deepEqual(waits, [2, 4, 8, 16, 32, 0, 2, 5, 15]);
  // While it is busy the ledger may not be readable either: read again, and sent again only once it was read.
  assert.deepEqual(await append(entry, { lands: [false, true], error: [unavailable(), null], unreadable: 2 }), ['saved', 1, 3]);
  assert.deepEqual(waits, [2, 2, 5]);
});

test('refused after a send that was answered 503: that send is looked for before the entry counts as missing', async () => {
  assert.deepEqual(await append(entry, { lands: [true, false], error: [unavailable(), refused()], after: 6 }), ['saved', 1, 4], 'it landed six seconds later');
  assert.deepEqual(await append(entry, { lands: false, error: [unavailable(), refused()] }), ['Invalid value', 0, 5]);
  const [told] = await append(entry, { lands: false, error: [unavailable(), refused()], unreadable: 99 });
  assert.match(told, /^Google did not say whether the entry was written/);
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
