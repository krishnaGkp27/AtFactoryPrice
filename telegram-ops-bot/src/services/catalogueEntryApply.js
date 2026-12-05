'use strict';

/**
 * CAT-E1 (04-Dec-2026) — what an approved catalogue entry WRITES, and when a
 * waiting entry may still be rejected. The reading-and-writing half of
 * services/catalogueEntry.js (that file decides; this one reads and writes).
 *
 * ONE WRITE. Everything an approval changes goes to Google as a single
 * request (sheetsClient.atomicWrite), and Google applies it whole or not at
 * all:
 *
 *   - the customer lines' rows on the CatalogLedger sheet;
 *   - the rows of a design + size + place that had none, on CatalogStock;
 *   - every other changed number on CatalogStock;
 *   - the request's own cell on ApprovalQueue, with `apply.doneAt` and a
 *     token made for this attempt.
 *
 * So an entry is never half saved. There is nothing to finish and nothing
 * to undo: either none of it is in the sheets and the request waits, or all
 * of it is and the request itself says so.
 *
 * (The first build wrote in three steps and, on a second tap, worked out
 * from the numbers in the sheet whether its own step had landed. A review
 * showed that reading to be wrong whenever another catalogue request moved
 * the same row between the two taps: a customer's copy could be counted as
 * saved when it was not. One write removes the question.)
 *
 * The decision is made on a fresh read, inside the one catalogue lock
 * (services/catalogueLock), so the numbers written are worked out from the
 * numbers that are there and no supply, loan, return or admin correction
 * can slip in between.
 *
 * When Google answers the write with an error, the request is read back:
 * its cell carries this attempt's token only if the whole write landed. A
 * read that fails stops the approval; nothing is written on a guess.
 */

const crypto = require('crypto');
const logger = require('../utils/logger');
const fmtDate = require('../utils/formatDate');
const entry = require('./catalogueEntry');
const holdings = require('./catalogueHoldings');
const { withCatalogueLock } = require('./catalogueLock');
const sheets = require('../repositories/sheetsClient');
const stockRepo = require('../repositories/catalogStockRepository');
const ledgerRepo = require('../repositories/catalogLedgerRepository');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const customersRepository = require('../repositories/customersRepository');

const AGAIN = 'Tap ✅ Approve again in a minute, from 🛂 Approvals.';

const why = (e) => String((e && e.message) || e || 'no reason given').replace(/\s+/g, ' ').slice(0, 120);
const refuse = (message) => ({ ok: false, message });

async function freshStock() {
  stockRepo.invalidateCache();
  return stockRepo.getAllStrict();
}
async function freshLedger() {
  ledgerRepo.invalidateCache();
  return ledgerRepo.getAllStrict();
}

/** The CatalogStock record of a design + size + place that had no row. */
const newStockRow = (m) => ({
  design: m.design, catalog_size: m.size, warehouse: m.place,
  in_office_qty: m.inOffice, with_customers_qty: m.withCustomers, with_marketers_qty: 0,
});

/** Did an earlier approval of this request reach the sheets? Its own ledger rows say so. */
const wroteLedger = (ledger, requestId) => (ledger || [])
  .some((r) => String(r.approval_request_id || '').trim() === String(requestId));

/**
 * Apply an approved catalogue entry.
 *
 * @param {object} p
 * @param {string} p.requestId
 * @param {string} p.approvedBy   the approving admin's id
 * @param {string} p.requestedBy  the id of the person who entered it
 * @param {object} p.aj           the request's actionJSON, as read at this tap
 * @returns {Promise<{ok: true, note: string}|{ok: false, message: string}>}
 */
function apply(p) {
  return withCatalogueLock(() => applyLocked(p));
}

async function applyLocked({ requestId, approvedBy, requestedBy, aj }) {
  // An earlier tap saved everything; only the request itself stayed open.
  // The reply says so: the admin closing it now is not the one whose
  // approval wrote the entry.
  if (aj && aj.apply && aj.apply.doneAt) {
    const day = entry.dayFrom(new Date(aj.apply.doneAt)); // the Lagos day of the write, not the UTC one
    return { ok: true, note: `${entry.report(aj)}\nℹ️ It was saved by an earlier approval${day ? ` on ${fmtDate.short(day)}` : ''}. This tap closed the request and wrote nothing again.` };
  }

  let stock;
  let ledger;
  let decided;
  let customers;
  try {
    stock = await freshStock();
    ledger = await freshLedger();
    decided = await approvalQueueRepository.getResolved();
    customers = await customersRepository.getAll();
  } catch (e) {
    return refuse(`Nothing was saved: the catalogue sheets, the requests or the customer list could not be read right now (${why(e)}). ${AGAIN}`);
  }

  // The request's mark was written over by another write of the same cell
  // after an earlier tap had saved everything: its ledger rows are the proof.
  if (wroteLedger(ledger, requestId)) {
    return { ok: true, note: '📥 Catalogue entry saved by an earlier approval. Nothing was written again.' };
  }

  // The decision, on this very read. Nothing can move between here and the
  // write: every writer of these numbers waits on the lock this runs under.
  const plan = entry.decide(aj, { stock, held: holdings.outstanding(ledger, decided), customers });
  const step = entry.settle(plan, stock);
  if (step.moved.length) {
    // A guard: decided and settled on one read, this cannot happen. Never write on a contradiction.
    logger.error(`catalogueEntryApply: ${requestId} decided and settled differently on one read`);
    return refuse(`Nothing was saved: the catalogue stock could not be worked out consistently. ${AGAIN}`);
  }
  const now = new Date().toISOString();
  const done = {
    counts: plan.counts, holdings: plan.holdings,
    by: String(approvedBy || ''), at: now, doneAt: now, token: crypto.randomBytes(8).toString('hex'),
  };
  const request = { ...aj, apply: done };
  const owed = entry.ledgerRowsOwed(request, ledger, { requestId, approvedBy, requestedBy });

  // The request's own cell is part of the write. From reading it to the end
  // of the write no other writer of that cell runs (a 🔔 reminder's mark, a
  // note): neither can write over the other.
  const failed = await approvalQueueRepository.withDetails(requestId, async () => {
    let mark;
    try {
      mark = await approvalQueueRepository.actionJSONOp(requestId, { apply: done });
    } catch (e) {
      return refuse(`Nothing was saved: the request could not be read right now (${why(e)}). ${AGAIN}`);
    }
    if (!mark) return refuse('Nothing was saved: the request is no longer on the approvals sheet.');

    try {
      await sheets.atomicWrite([
        ledgerRepo.appendOp(owed),
        stockRepo.appendOp(step.missing.map(newStockRow)),
        ...stockRepo.quantityOps(step.updates),
        mark,
      ]);
    } catch (e) {
      // One request: all of it landed, or none of it. The request says which.
      let back;
      try {
        back = await approvalQueueRepository.getByRequestId(requestId);
      } catch (e2) {
        return refuse(`The entry was sent to the sheets, the answer was not clear, and the request could not be read back to see (${why(e2)}). ${AGAIN} Nothing is written twice.`);
      }
      const kept = back && back.actionJSON && back.actionJSON.apply;
      if (!kept || kept.token !== done.token) {
        // Google refused it (a quota, a request it would not take): nothing
        // was written. Any other error does not say, and a write can land a
        // moment after its connection broke: the wording keeps to what the
        // sheets show, and the next tap finds a write that did arrive.
        return refuse(sheets.wasRefused(e)
          ? `Nothing was saved (${why(e)}). ${AGAIN}`
          : `Nothing is saved as far as the sheets show right now (${why(e)}). Wait a minute, then tap ✅ Approve again from 🛂 Approvals: if the write did arrive late, that tap finds it and writes nothing again.`);
      }
    } finally {
      stockRepo.invalidateCache();
      ledgerRepo.invalidateCache();
    }
    return null;
  });
  if (failed) return failed;
  return { ok: true, note: entry.report(request) };
}

/**
 * May a waiting catalogue entry be rejected? Yes, unless an approval of it
 * has saved it: then only the request is still open, and ✅ Approve closes
 * it. (An entry is saved whole or not at all, so there is no in-between.)
 *
 * @param {{requestId: string, aj: object}} p
 * @returns {Promise<{ok: true}|{ok: false, message: string}>}
 */
async function rejectable({ requestId, aj }) {
  const saved = refuse('this entry is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.');
  if (aj && aj.apply && aj.apply.doneAt) return saved;
  // The mark on the request can be written over by another write of the same
  // cell. An entry with customer lines has a second witness: its ledger rows.
  if (!aj || !Array.isArray(aj.holdings) || !aj.holdings.length) return { ok: true };
  let ledger;
  try { ledger = await freshLedger(); } catch (e) {
    return refuse(`the catalogue ledger could not be read to see whether this entry was saved (${why(e)}). Try again in a minute.`);
  }
  return wroteLedger(ledger, requestId) ? saved : { ok: true };
}

module.exports = { apply, rejectable };
