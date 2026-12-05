'use strict';

/**
 * CAT-L1 (owner, 05-Dec-2026) — what an approved 📦 Supply Catalog or
 * 📋 Loan to Marketer writes.
 *
 * Stock is kept per LOAD (utils/catalogueLoad): every approved catalogue
 * entry is one load, and the rows of earlier stock are a load of their own.
 * A hand-out is taken from ONE load, the one the person chose on the
 * "Which load?" step (or the only one there was):
 *
 *   - the row is design + size + place + load (utils/catalogueKey), found
 *     on a fresh read inside the one catalogue lock (services/catalogueLock);
 *     two rows of that key are written by nobody;
 *   - "with us" goes down and "with customers" (a loan: "with marketers")
 *     goes up on that row, and the CatalogLedger row is added with the same
 *     load in column Q, so a return goes back to it;
 *   - the numbers and the ledger row are ONE write (sheetsClient.atomicWrite):
 *     both are saved, or neither. (Before, two writes: a failure between them
 *     moved the count with no ledger row, and the catalogue could never be
 *     taken back.)
 *   - when Google's answer is unclear the ledger is read back: the request's
 *     own ledger row says whether the write landed. A second ✅ Approve that
 *     finds it writes nothing again.
 *
 * A request raised before loads existed carries no `load`. It is served from
 * the only load of that design + size + place with catalogues in the office;
 * when two or more have some, it is refused and waits: the bot never chooses
 * the load (BUSINESS_RULES §23).
 */

const { withCatalogueLock } = require('./catalogueLock');
const catalogueKey = require('../utils/catalogueKey');
const sheets = require('../repositories/sheetsClient');
const stockRepo = require('../repositories/catalogStockRepository');
const ledgerRepo = require('../repositories/catalogLedgerRepository');

const { text, norm, loadOf, rowsOf, rowsAtPlace, doubledText, MAKE_ONE } = catalogueKey;

const AGAIN = 'Tap ✅ Approve again in a minute, from 🛂 Approvals.';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const why = (e) => String((e && e.message) || e || 'no reason given').replace(/\s+/g, ' ').slice(0, 120);
const refuse = (message) => ({ ok: false, message });

/** Did an approval of this request already write its ledger row? */
const ownRow = (ledger, requestId) => (ledger || [])
  .find((r) => text(r.approval_request_id) === text(requestId)) || null;

/** Does the request say which load (CAT-L1)? A request raised before loads does not. */
const namesLoad = (aj) => !!aj && Object.prototype.hasOwnProperty.call(aj, 'load') && aj.load !== undefined && aj.load !== null;

/**
 * The hand-out, worked out from one read of the stock. Pure.
 *
 * @param {object} aj the request: design, catalogSize, warehouse, quantity, load?
 * @param {Array<object>} stock catalogStockRepository rows, read afresh
 * @returns {{ok: true, row: object, load: string, qty: number, chosen: boolean}|{ok: false, message: string}}
 *   `load`: the load as the row holds it; `chosen`: true when the request
 *   named no load and the only load with catalogues in the office was taken
 */
function plan(aj, stock) {
  const design = aj.design;
  const size = aj.catalogSize;
  const place = aj.warehouse;
  // A request with no quantity or no recipient is never served: before, a
  // missing quantity counted as 1 and the catalogue went to an unnamed holder
  // that Return Catalog could never bring back.
  const qty = Number(aj.quantity);
  if (!Number.isInteger(qty) || qty < 1) {
    return refuse('Nothing was changed: this request names no quantity. Reject it and raise it again.');
  }
  if (!text(aj.recipientName)) {
    return refuse(`Nothing was changed: this request names no ${aj.action === 'catalog_loan' ? 'marketer' : 'customer'}. Reject it and raise it again.`);
  }
  let load;
  let chosen = false;
  if (namesLoad(aj)) {
    load = text(aj.load);
  } else {
    // Raised before loads: the only load with catalogues in the office, never a guess between two.
    const byLoad = new Map();
    for (const r of rowsAtPlace(stock, design, size, place)) {
      const k = norm(loadOf(r));
      if (!byLoad.has(k)) byLoad.set(k, { load: loadOf(r), inOffice: 0 });
      byLoad.get(k).inOffice += num(r.in_office_qty);
    }
    const withCopies = [...byLoad.values()].filter((l) => l.inOffice > 0);
    if (withCopies.length > 1) {
      return refuse(`Nothing was changed: ${text(design)} ${text(size)} at ${text(place)} is now held in ${withCopies.length} loads with catalogues in the office, and this request was raised before loads, so it does not say which. Reject it and raise it again to choose the load.`);
    }
    if (withCopies.length === 1) {
      load = withCopies[0].load;
      chosen = !!load;
    } else if (byLoad.size === 1) {
      load = [...byLoad.values()][0].load; // one load and nothing in the office: the count below says so
    } else if (!byLoad.size) {
      load = '';
    } else {
      return refuse('Insufficient stock: only 0 available.');
    }
  }
  const named = load ? ` in load ${load}` : '';
  const held = rowsOf(stock, design, size, place, load);
  if (held.length > 1) {
    return refuse(`Nothing was changed: ${doubledText(design, size, place, held, load)}. ${MAKE_ONE} Then tap ✅ Approve again, from 🛂 Approvals.`);
  }
  const row = held[0] || null;
  if (!row) return refuse(`No catalog stock found for ${design} ${size} at ${place}${named}.`);
  // CAT-F1 (03-Oct-2026) — the stock row is snake_case (catalogStockRepository.parseRow).
  if (num(row.in_office_qty) < qty) return refuse(`Insufficient stock: only ${num(row.in_office_qty)} available${named}.`);
  return { ok: true, row, load: loadOf(row), qty, chosen };
}

/**
 * Apply an approved supply or loan.
 * @param {{requestId: string, approvedBy: string, requestedBy: string, aj: object}} p
 * @returns {Promise<{ok: true, note: string}|{ok: false, message: string}>}
 */
function apply({ requestId, approvedBy, requestedBy, aj }) {
  return withCatalogueLock(async () => {
    let stock;
    try {
      stockRepo.invalidateCache();
      stock = await stockRepo.getAllStrict();
    } catch (e) {
      return refuse(`Nothing was changed: the catalogue stock could not be read right now (${e.message}). ${AGAIN}`);
    }
    let ledger;
    try {
      ledgerRepo.invalidateCache();
      ledger = await ledgerRepo.getAllStrict();
    } catch (e) {
      return refuse(`Nothing was changed: the catalogue ledger could not be read right now (${why(e)}). ${AGAIN}`);
    }
    // An earlier tap wrote everything; only the request itself stayed open.
    if (ownRow(ledger, requestId)) {
      return { ok: true, note: 'ℹ️ This hand-out was saved by an earlier approval. This tap closed the request and wrote nothing again.' };
    }

    const p = plan(aj, stock);
    if (!p.ok) return p;
    const isLoan = aj.action === 'catalog_loan';
    const { row, qty } = p;
    const record = {
      ledger_id: ledgerRepo._internals.mintId(),
      design: aj.design,
      catalogSize: aj.catalogSize,
      warehouse: aj.warehouse,
      quantity: qty,
      action: isLoan ? 'loan' : 'supply',
      recipientType: isLoan ? 'marketer' : 'customer',
      recipientName: aj.recipientName,
      status: 'active',
      dateOut: new Date().toISOString(),
      requestedBy,
      approvedBy,
      approvalRequestId: requestId,
      notes: aj.notes || '',
      load: p.load,
    };
    try {
      await sheets.atomicWrite([
        ...stockRepo.quantityOps([{
          rowIndex: row.rowIndex,
          inOffice: num(row.in_office_qty) - qty,
          withCustomers: isLoan ? num(row.with_customers_qty) : num(row.with_customers_qty) + qty,
          withMarketers: isLoan ? num(row.with_marketers_qty) + qty : num(row.with_marketers_qty),
        }]),
        ledgerRepo.appendOp([record]),
      ]);
    } catch (e) {
      // One write: all of it landed, or none of it. The ledger says which.
      let back;
      try {
        ledgerRepo.invalidateCache();
        back = await ledgerRepo.getAllStrict();
      } catch (e2) {
        return refuse(`The hand-out was sent to the sheets, the answer was not clear, and the ledger could not be read back to see (${why(e2)}). ${AGAIN} Nothing is written twice.`);
      }
      if (!ownRow(back, requestId)) {
        return refuse(sheets.wasRefused(e)
          ? `Nothing was changed (${why(e)}). ${AGAIN}`
          : `Nothing is changed as far as the sheets show right now (${why(e)}). Wait a minute, then tap ✅ Approve again from 🛂 Approvals: a hand-out that did arrive late is not written again.`);
      }
    } finally {
      stockRepo.invalidateCache();
      ledgerRepo.invalidateCache();
    }
    return { ok: true, note: p.chosen ? `ℹ️ Taken from load ${p.load}, the only load with catalogues in the office.` : '' };
  });
}

module.exports = { apply, plan };
