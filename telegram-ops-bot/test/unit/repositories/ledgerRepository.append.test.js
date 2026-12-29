'use strict';

/**
 * FIX-RETURNBOOKS — a ledger entry whose ANSWER was lost is looked for on the
 * sheet by its own id before it counts as failed: named as missing it would be
 * posted by hand, and the customer credited twice. A write Google refused, or
 * one that is not on the sheet, still throws.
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

/** One `append` on a sheet that takes the row or not, answers or not, and can or cannot be read: what came of it. */
async function append(it, { lands, error, unreadable = false }) {
  const orig = { append: sheets.appendRows, read: sheets.readRange };
  const rows = [];
  let reads = 0;
  sheets.appendRows = async (_sheet, list) => { if (lands) rows.push(...list.map((r) => r.map(String))); if (error) throw error; };
  sheets.readRange = async () => { reads += 1; if (unreadable) throw new Error('read refused'); return rows; };
  try {
    const result = await ledger.append(it).then(() => 'saved', (e) => e.message);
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

test('one that did not land, that Google refused, or that cannot be looked for, fails as before', async () => {
  assert.deepEqual(await append(entry, { lands: false, error: lost() }), ['socket hang up', 0, 1]);
  assert.deepEqual(await append(entry, { lands: true, error: lost(), unreadable: true }), ['socket hang up', 1, 1]);
  assert.deepEqual(await append(entry, { lands: false, error: refused() }), ['Invalid value', 0, 0], 'nothing to look for');
});

test('an ordinary write reads nothing back; an entry with no id of its own is never taken for another', async () => {
  assert.deepEqual(await append(entry, { lands: true }), ['saved', 1, 0]);
  assert.deepEqual(await append({ ...entry, entry_id: '' }, { lands: true, error: lost() }), ['socket hang up', 1, 0]);
});
