/**
 * Data access for Ledger_Entries sheet (append-only journal).
 * Sales/returns: single entry (Customer Receivable). Payments: pair (Cash/Bank DR, Receivable CR).
 */

const sheets = require('./sheetsClient');
const { normDay } = require('../utils/dates');

const SHEET = 'Ledger_Entries';

function parse(r) {
  return {
    entry_id: (r[0] || '').toString().trim(),
    txn_id: (r[1] || '').toString().trim(),
    // DATE-N1 — normalise the coerced sheet date to ISO (see ATT-DATE1).
    date: normDay((r[2] || '').toString()),
    account_code: (r[3] || '').toString().trim(),
    ledger_name: (r[4] || '').toString().trim(),
    debit: parseFloat(r[5]) || 0,
    credit: parseFloat(r[6]) || 0,
    narration: (r[7] || '').toString().trim(),
    created_by: (r[8] || '').toString().trim(),
    created_at: (r[9] || '').toString().trim(),
    customer_id: (r[10] || '').toString().trim(),
    // BANK-4 — column L: the bank account a received payment landed in
    // (`Zenith — AFP`), on the Bank debit row only. Blank on every other row.
    bank_account: (r[11] || '').toString().trim(),
  };
}

async function getAll() {
  // CUS-2 — K holds customer_id (written by append/appendPair since Phase C);
  // the old 'A2:J' read truncated it to '' on every row, so the stamp was
  // written but unreadable.
  // BANK-4 — L holds bank_account (the one trailing column after customer_id).
  const rows = await sheets.readRange(SHEET, 'A2:L');
  return rows.map(parse).filter((r) => r.entry_id);
}

/**
 * FIX-RETURNBOOKS — entries that are written once. A lost answer, or a 503, does
 * not say whether Google wrote them: they are looked for by the first one's id
 * before they are sent again, and before the write counts as failed. An entry
 * named as missing is posted by hand, and the customer got it twice. A busy
 * Google is waited for as the client itself does.
 */
async function writeOnce(rows) {
  const there = async () => (await getAll()).some((x) => x.entry_id === String(rows[0][0]));
  for (let sent = 0; ; sent += 1) {
    try { return await sheets.appendRows(SHEET, rows, { retry503: false }); } catch (e) {
      if ((sheets.wasRefused(e) && !sent) || !rows[0][0]) throw e; // refused after a send that was answered 503: that one may be there
      const pause = sheets.pauseBefore(e, sent);
      const landed = await sheets.lookAgain(there, pause);
      if (landed) return undefined;
      if (landed === null) {
        throw Object.assign(new Error('Google did not say whether the entry was written, and the ledger cannot be read now. Look at the statement first; post it only if it is not there'), { code: 'SHEETS_UNKNOWN', cause: e });
      }
      if (!pause) throw e;
    }
  }
}

async function append(entry) {
  await writeOnce([[
    entry.entry_id, entry.txn_id, entry.date, entry.account_code, entry.ledger_name,
    entry.debit || 0, entry.credit || 0, entry.narration || '',
    entry.created_by || '', entry.created_at || new Date().toISOString(),
    entry.customer_id || '', entry.bank_account || '',
  ]]);
}

async function appendPair(debitEntry, creditEntry) {
  await writeOnce([
    [debitEntry.entry_id, debitEntry.txn_id, debitEntry.date, debitEntry.account_code, debitEntry.ledger_name,
     debitEntry.debit || 0, 0, debitEntry.narration || '', debitEntry.created_by || '', debitEntry.created_at || new Date().toISOString(),
     debitEntry.customer_id || '', debitEntry.bank_account || ''],
    [creditEntry.entry_id, creditEntry.txn_id, creditEntry.date, creditEntry.account_code, creditEntry.ledger_name,
     0, creditEntry.credit || 0, creditEntry.narration || '', creditEntry.created_by || '', creditEntry.created_at || new Date().toISOString(),
     creditEntry.customer_id || '', creditEntry.bank_account || ''],
  ]);
}

async function findByTxnId(txnId) {
  const all = await getAll();
  return all.filter((e) => e.txn_id === txnId);
}

async function findByAccount(accountCode) {
  const all = await getAll();
  return all.filter((e) => e.account_code === accountCode);
}

async function findByDateRange(from, to) {
  const all = await getAll();
  const f = normDay(from);
  const t = normDay(to);
  return all.filter((e) => e.date >= f && e.date <= t);
}

async function findByNarrationContaining(customerName) {
  const all = await getAll();
  const q = (customerName || '').toLowerCase();
  if (!q) return [];
  return all.filter((e) => (e.narration || '').toLowerCase().includes(q));
}

module.exports = { getAll, append, appendPair, findByTxnId, findByAccount, findByDateRange, findByNarrationContaining, SHEET };
