'use strict';

/**
 * RET-9 — the saleWorld with its real books: ledger, invoices and payments are
 * rows of the in-memory sheets, written by the real services, and one run can be
 * cut off at the one door to Google (`cut`). Require it instead of saleWorld.
 */

const path = require('path');
const { SRC } = require('./controllerHarness');
const w = require('./saleWorld');

/** A module's own function, behind saleWorld's stand-in for it. */
function real(rel, name) {
  const file = require.resolve(path.join(SRC, rel));
  const standIn = require.cache[file];
  delete require.cache[file];
  const fn = require(file)[name];
  require.cache[file] = standIn;
  return fn;
}
const accounting = w.req('services/accountingService');
['recordSale', 'recordReturn'].forEach((name) => { accounting[name] = real('services/accountingService', name); });
w.req('services/invoiceService').createForSale = real('services/invoiceService', 'createForSale');

const LEDGER = ['entry_id', 'txn_id', 'date', 'account_code', 'ledger_name', 'debit', 'credit', 'narration', 'created_by', 'created_at', 'customer_id', 'bank_account'];
const INVOICES = w.req('repositories/invoicesRepository').HEADERS;
function reset(rows) {
  w.reset(rows);
  w.fake._store.set('Ledger_Entries', [LEDGER]);
  w.fake._store.set('Invoices', [INVOICES]);
}

const ids = { 'Buyer One': 'CUS-1', 'Buyer Two': 'CUS-2', 'Buyer Three': 'CUS-3' };
/** The receivable entries of the ledger: `{ txn, amount }`, a debit positive. */
const entries = (customer) => w.fake._store.get('Ledger_Entries').slice(1)
  .filter((r) => r[4] === 'Customer Receivable' && (!customer || r[10] === ids[customer]))
  .map((r) => ({ txn: r[1], amount: (Number(r[5]) || 0) - (Number(r[6]) || 0) }));
/** What a customer owes by his statement. */
const owes = (customer) => entries(customer).reduce((sum, e) => sum + e.amount, 0);
/** What this request put on the ledger: its part of the transaction id → the amount. */
const booked = (id) => Object.fromEntries(entries().filter((e) => e.txn.startsWith(`${id}-`)).map((e) => [e.txn.slice(id.length + 1), e.amount]));
const rowsOf = (id) => w.fake._store.get('Transactions').slice(1).filter((r) => r[14] === id);
const invoicesOf = (id) => w.fake._store.get('Invoices').slice(1).filter((r) => r[2] === id).map((r) => Number(r[11]));

/** What a write to a sheet is about, in the order a sale makes them. */
function nameOf(method, sheet, a) {
  if (sheet !== 'ApprovalQueue' && sheet !== 'Ledger_Entries') return sheet;
  if (sheet === 'Ledger_Entries') return `ledger ${String(a[0][1]).replace(/^.{36}-/, '')}`;
  if (method === 'batchUpdateRanges' && a.some((u) => /^E\d+$/.test(u.range))) return 'closed';
  return 'details';
}
const sheets = w.req('repositories/sheetsClient');
/**
 * Run `work` while Google refuses the writes `stops(name, number)` picks and
 * all after the first of them. `landed`: that first one lands, its answer is lost.
 * @returns {Promise<{res:object, writes:Array<string>}>} `res.threw` when the run threw
 */
async function cut(stops, work, { landed = false } = {}) {
  const methods = ['appendRows', 'updateRange', 'batchUpdateRanges', 'atomicWrite'];
  const own = Object.fromEntries(methods.map((m) => [m, sheets[m]]));
  const writes = [];
  let off = false;
  methods.forEach((m) => {
    sheets[m] = async (...args) => {
      const name = m === 'atomicWrite' ? m : nameOf(m, ...args);
      const first = !off && stops(name, writes.length);
      off = off || first;
      writes.push(name);
      if (first && landed) await own[m](...args);
      if (off) throw first && landed ? new Error('socket hang up') : Object.assign(new Error('Google Sheets is rate-limiting writes right now'), { code: 'SHEETS_QUOTA' });
      return own[m](...args);
    };
  });
  let res;
  try { res = await work(); } catch (e) { res = { threw: e.message }; } finally { Object.assign(sheets, own); }
  await w.tick();
  w.inventoryRepository.invalidateCache();
  return { res, writes };
}

module.exports = { ...w, reset, entries, owes, booked, rowsOf, invoicesOf, cut };
