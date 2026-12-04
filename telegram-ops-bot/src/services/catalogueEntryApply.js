'use strict';

/**
 * CAT-E1 (04-Dec-2026) — what an approved catalogue entry WRITES, and when a
 * waiting entry may still be rejected. The reading-and-writing half of
 * services/catalogueEntry.js (that file decides; this one reads and writes).
 *
 * THE ORDER, and why a second ✅ Approve is always safe:
 *
 *   1. The decision (`catalogueEntry.decide`) is made ONCE, against the
 *      sheets as they are at the first tap, and written onto the request
 *      (`apply`) BEFORE anything else is written. Every later tap applies
 *      that same decision; nothing is decided twice.
 *   2. The customer lines' ledger rows: one append. A row this request
 *      already wrote is found by the request's id and never written again.
 *   3. A design + size + place that had no row: one append, with its numbers.
 *   4. Every other changed number: ONE update (all of it lands, or none).
 *      A number is written only while the sheet still holds the number it
 *      was; the new number already there means done; any other number means
 *      something else moved it, and that row is left and named.
 *   5. `apply.doneAt`: a later tap changes nothing and says the same again.
 *
 * A step that fails leaves the request WAITING, and the next ✅ Approve goes
 * on from there. A write that answers with an error is looked for in the
 * sheet before anything is said about it. A read that fails stops the
 * approval: nothing is written on a guess.
 *
 * A rejection is refused once any of it has landed (`rejectable`): an entry
 * that is partly saved can only be finished.
 *
 * All of it runs inside the one catalogue lock (services/catalogueLock), so
 * a supply, a loan, a return or the admin's own tool cannot write the same
 * rows in between.
 */

const logger = require('../utils/logger');
const entry = require('./catalogueEntry');
const holdings = require('./catalogueHoldings');
const { withCatalogueLock } = require('./catalogueLock');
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

/**
 * Write the decision onto the request and read it back. True only when the
 * request now carries exactly this decision.
 */
async function keepPlan(requestId, plan) {
  try {
    const written = await approvalQueueRepository.updateActionJSON(requestId, { apply: plan });
    if (!written) return false;
    const back = await approvalQueueRepository.getByRequestId(requestId);
    return !!back && JSON.stringify((back.actionJSON || {}).apply) === JSON.stringify(plan);
  } catch (e) {
    logger.warn(`catalogueEntryApply: the decision of ${requestId} was not kept: ${why(e)}`);
    return false;
  }
}

/** The CatalogStock record of a design + size + place that had no row. */
const newStockRow = (m) => ({
  design: m.design, catalog_size: m.size, warehouse: m.place,
  in_office_qty: m.inOffice, with_customers_qty: m.withCustomers, with_marketers_qty: 0,
});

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
  // An earlier tap finished everything; only the request was left open.
  if (aj && aj.apply && aj.apply.doneAt) return { ok: true, note: entry.report(aj) };

  let stock;
  let ledger;
  try {
    stock = await freshStock();
    ledger = await freshLedger();
  } catch (e) {
    return refuse(`Nothing was saved: the catalogue sheets could not be read right now (${why(e)}). ${AGAIN}`);
  }

  // 1. The decision: made once, kept on the request before anything is written.
  let plan = aj && aj.apply;
  if (!plan) {
    let decided;
    let customers;
    try {
      decided = await approvalQueueRepository.getResolved();
      customers = await customersRepository.getAll();
    } catch (e) {
      return refuse(`Nothing was saved: the requests and the customer list could not be read right now (${why(e)}). ${AGAIN}`);
    }
    plan = entry.decide(aj, { stock, held: holdings.outstanding(ledger, decided), customers });
    plan.by = String(approvedBy || '');
    plan.at = new Date().toISOString();
    if (!await keepPlan(requestId, plan)) {
      return refuse(`Nothing was saved: the decision could not be written on the request. ${AGAIN}`);
    }
  }
  const request = { ...aj, apply: plan };
  const who = { requestId, approvedBy, requestedBy };

  // 2. Who holds what: the customer lines, in ONE append.
  const owed = entry.ledgerRowsOwed(request, ledger, who);
  if (owed.length) {
    let failed = null;
    try { await ledgerRepo.appendMany(owed); } catch (e) { failed = e; }
    if (failed) {
      // The rows of a write that answered with an error may still have arrived.
      let after;
      try { after = await freshLedger(); } catch (e) {
        return refuse(`The customer lines were sent and the sheet could not be read to see whether they arrived (${why(e)}). ${AGAIN} Nothing is written twice.`);
      }
      if (entry.ledgerRowsOwed(request, after, who).length) {
        return refuse(`Nothing was saved: the customer lines could not be written (${why(failed)}). ${AGAIN}`);
      }
    }
  }

  // 3. A design + size + place with no row yet: ONE append, with its numbers.
  let step = entry.settle(plan, stock);
  if (step.missing.length) {
    let failed = null;
    try { await stockRepo.appendMany(step.missing.map(newStockRow)); } catch (e) { failed = e; }
    try { stock = await freshStock(); } catch (e) {
      return refuse(`New catalogue rows were sent and the sheet could not be read to see whether they arrived (${why(e)}). ${AGAIN} Nothing is written twice.`);
    }
    step = entry.settle(plan, stock);
    if (step.missing.length) {
      return refuse(`The numbers were not saved: new catalogue rows could not be added (${why(failed)}). ${AGAIN}`);
    }
  }

  // 4. Every other number, in ONE update.
  if (step.updates.length) {
    let failed = null;
    try { await stockRepo.applyQuantities(step.updates); } catch (e) { failed = e; }
    if (failed) {
      let after;
      try { after = await freshStock(); } catch (e) {
        return refuse(`The numbers were sent and the sheet could not be read to see whether they arrived (${why(e)}). ${AGAIN} Nothing is written twice.`);
      }
      const again = entry.settle(plan, after);
      if (again.updates.length || again.missing.length) {
        return refuse(`The numbers were not saved (${why(failed)}). ${AGAIN}`);
      }
      step = again;
    }
  }

  // 5. Done: kept on the request, so a later tap changes nothing.
  const done = { ...plan, moved: step.moved, doneAt: new Date().toISOString() };
  try {
    await approvalQueueRepository.updateActionJSON(requestId, { apply: done });
  } catch (e) {
    // Everything is saved; a later tap works it out again from the sheets.
    logger.warn(`catalogueEntryApply: ${requestId} is applied, its "done" mark was not written: ${why(e)}`);
  }
  return { ok: true, note: entry.report({ ...aj, apply: done }) };
}

/** Has any write of this request's decision reached the sheets? */
function landed(requestId, plan, stock, ledger) {
  if ((ledger || []).some((r) => String(r.approval_request_id || '').trim() === String(requestId))) return true;
  for (const r of plan.rows || []) {
    const row = entry._internals.stockRow(stock, r.design, r.size, r.place);
    if (!row) continue;
    if (r.inOffice && r.inOffice.from !== r.inOffice.to && Number(row.in_office_qty) === r.inOffice.to) return true;
    if (r.withCustomers && r.withCustomers.from !== r.withCustomers.to && Number(row.with_customers_qty) === r.withCustomers.to) return true;
  }
  return false;
}

/**
 * May a waiting catalogue entry be rejected? Yes, unless an approval of it
 * was started and part of it is saved: such an entry can only be finished.
 *
 * @param {{requestId: string, aj: object}} p
 * @returns {Promise<{ok: true}|{ok: false, message: string}>}
 */
async function rejectable({ requestId, aj }) {
  const plan = aj && aj.apply;
  if (!plan) return { ok: true }; // no approval was ever started: nothing is written
  if (plan.doneAt) return refuse('this entry is already saved. Tap ✅ Approve to close it.');
  return withCatalogueLock(async () => {
    let stock;
    let ledger;
    try {
      stock = await freshStock();
      ledger = await freshLedger();
    } catch (e) {
      return refuse(`an approval of this entry was started, and the catalogue sheets could not be read to see what it saved (${why(e)}). Try again in a minute.`);
    }
    if (landed(requestId, plan, stock, ledger)) {
      return refuse('an approval of this entry stopped half-way and part of it is saved. It cannot be rejected: tap ✅ Approve to finish it.');
    }
    return { ok: true };
  });
}

module.exports = { apply, rejectable, _internals: { landed, keepPlan } };
