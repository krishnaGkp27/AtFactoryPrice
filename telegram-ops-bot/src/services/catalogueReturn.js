'use strict';

/**
 * FIX-CATRETURN (04-Dec-2026) — what an approved ↩️ Return Catalog writes.
 *
 * A review of the catalogue entry door (CAT-E1) found three faults in the
 * return, all older than that door, all reachable from it (a catalogue
 * entered through the door is taken back through here):
 *
 *   - a sheet that could not be read in the MIDDLE of a return passed as
 *     "nothing to do": the request was closed as approved with one catalogue
 *     returned and the next one not, or with a ledger row marked returned
 *     that was never added back to the stock;
 *   - a catalogue returned to ANOTHER place than the one it was given from
 *     was marked returned while no number moved (no row at that place), or
 *     the "with customers" count of the return place went BELOW ZERO while
 *     the place it was given from still counted it out;
 *   - the ledger row and the stock numbers were written one after the other,
 *     so a failure between them left the two sheets disagreeing for good.
 *
 * Now: one fresh read of both sheets inside the one catalogue lock, the
 * whole return worked out from that read ({@link plan}, pure), and ONE write
 * (sheetsClient.atomicWrite) for every ledger row and every number: all of
 * it is saved, or none of it.
 *
 *   - "with customers" (a marketer's loan: "with marketers") is lowered at
 *     the place the catalogue was GIVEN FROM: the ledger row's own place;
 *   - "with us" is raised at the place it CAME BACK TO; a row is added there
 *     when that place has none for the design and size;
 *   - a count is never written below zero: when the stock sheet counts fewer
 *     out than came back, it becomes 0 and the approving admin is told;
 *   - a ledger row already marked returned is passed over, so a second ✅
 *     Approve after an unclear answer writes nothing twice.
 */

const { withCatalogueLock } = require('./catalogueLock');
const sheets = require('../repositories/sheetsClient');
const stockRepo = require('../repositories/catalogStockRepository');
const ledgerRepo = require('../repositories/catalogLedgerRepository');

const AGAIN = 'Tap ✅ Approve again in a minute, from 🛂 Approvals.';

const text = (v) => String(v == null ? '' : v).trim();
const low = (v) => text(v).toLowerCase();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const why = (e) => String((e && e.message) || e || 'no reason given').replace(/\s+/g, ' ').slice(0, 120);
const refuse = (message) => ({ ok: false, message });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The return, worked out from one read of the two sheets. Pure.
 *
 * @param {object} aj the request: `returnItems: [{ledgerId}]`, `returnWarehouse?`
 * @param {{stock: Array<object>, ledger: Array<object>}} now catalogStockRepository /
 *   catalogLedgerRepository rows, read afresh
 * @returns {{
 *   done: Array<object>,      ledger rows to mark returned
 *   updates: Array<{rowIndex: number, inOffice: number, withCustomers: number, withMarketers: number}>,
 *   missing: Array<object>,   new CatalogStock records (the place it came back to had no row)
 *   returned: number,         items already marked returned (passed over)
 *   gone: number,             items no longer on the ledger (passed over)
 *   short: Array<object>,     counts the stock sheet held lower than what came back
 *   copies: number            catalogues this return brings back
 * }}
 */
function plan(aj, now) {
  const byId = new Map(((now && now.ledger) || []).map((r) => [text(r.ledger_id), r]));
  const stock = (now && now.stock) || [];
  const rows = new Map();
  // The house reading of "the row of a design + size + place" (catalogStockRepository.find): the first that matches.
  const rowFor = (design, size, place) => {
    const key = `${low(design)}|${low(size)}|${low(place)}`;
    if (!rows.has(key)) {
      const found = stock.find((r) => low(r.design) === low(design) && low(r.catalog_size) === low(size) && low(r.warehouse) === low(place));
      rows.set(key, {
        found: found || null, design: text(design), size: text(size), place: text(place),
        inOffice: found ? num(found.in_office_qty) : 0,
        withCustomers: found ? num(found.with_customers_qty) : 0,
        withMarketers: found ? num(found.with_marketers_qty) : 0,
        touched: false,
      });
    }
    return rows.get(key);
  };

  const out = { done: [], updates: [], missing: [], returned: 0, gone: 0, short: [], copies: 0 };
  const seen = new Set();
  for (const ri of (aj && aj.returnItems) || []) {
    const id = text(ri && ri.ledgerId);
    if (!id || seen.has(id)) continue; // the same ledger row named twice is one return
    seen.add(id);
    const lr = byId.get(id);
    if (!lr) { out.gone += 1; continue; }
    if (low(lr.status) !== 'active') { out.returned += 1; continue; }
    const qty = num(lr.quantity);
    const field = low(lr.recipient_type) === 'marketer' ? 'withMarketers' : 'withCustomers';
    const from = rowFor(lr.design, lr.catalog_size, lr.warehouse);
    const back = rowFor(lr.design, lr.catalog_size, text(aj.returnWarehouse) || lr.warehouse);
    const take = Math.min(qty, from[field]);
    if (take < qty) {
      out.short.push({
        design: from.design, size: from.size, place: from.place,
        what: field === 'withMarketers' ? 'with marketers' : 'with customers',
        counted: from[field], came: qty, noRow: !from.found,
      });
    }
    if (take > 0) { from[field] -= take; from.touched = true; }
    if (qty > 0) { back.inOffice += qty; back.touched = true; }
    out.copies += qty;
    out.done.push(lr);
  }
  for (const r of rows.values()) {
    if (!r.touched) continue;
    if (r.found) {
      out.updates.push({ rowIndex: r.found.rowIndex, inOffice: r.inOffice, withCustomers: r.withCustomers, withMarketers: r.withMarketers });
    } else if (r.inOffice > 0) {
      out.missing.push({
        design: r.design, catalog_size: r.size, warehouse: r.place,
        in_office_qty: r.inOffice, with_customers_qty: 0, with_marketers_qty: 0,
      });
    }
  }
  return out;
}

/**
 * What the approving admin and the person who asked are told beyond
 * "approved": only what was NOT the plain case. Plain text; '' when the
 * return was the plain case.
 * @param {ReturnType<typeof plan>} p
 * @returns {string}
 */
function note(p) {
  const lines = [];
  if (!p.done.length && (p.returned || p.gone)) lines.push('ℹ️ Nothing was written: the catalogues of this request were already marked returned or are no longer on the ledger.');
  else {
    if (p.returned) lines.push(`ℹ️ ${plural(p.returned, 'catalogue line was', 'catalogue lines were')} already marked returned. Nothing was written for ${p.returned === 1 ? 'it' : 'them'}.`);
    if (p.gone) lines.push(`⚠️ ${plural(p.gone, 'catalogue line is', 'catalogue lines are')} no longer on the ledger. Nothing was written for ${p.gone === 1 ? 'it' : 'them'}.`);
  }
  for (const s of p.short.slice(0, 6)) {
    lines.push(s.noRow
      ? `⚠️ The stock sheet has no row for ${s.design} ${s.size} at ${s.place}, so no count was lowered there.`
      : `⚠️ The stock sheet counted ${s.counted} ${s.what} for ${s.design} ${s.size} at ${s.place}, and ${s.came} came back: that count is 0 now.`);
  }
  if (p.short.length > 6) lines.push(`…and ${p.short.length - 6} more counts that did not match.`);
  return lines.join('\n');
}

/**
 * Apply an approved catalogue return.
 * @param {{requestId: string, approvedBy: string, aj: object}} p
 * @returns {Promise<{ok: true, note: string}|{ok: false, message: string}>}
 */
function apply({ approvedBy, aj }) {
  return withCatalogueLock(async () => {
    let stock;
    let ledger;
    try {
      stockRepo.invalidateCache();
      ledgerRepo.invalidateCache();
      stock = await stockRepo.getAllStrict();
      ledger = await ledgerRepo.getAllStrict();
    } catch (e) {
      return refuse(`Nothing was changed: the catalogue sheets could not be read right now (${why(e)}). ${AGAIN}`);
    }
    const p = plan(aj, { stock, ledger });
    if (!p.done.length) return { ok: true, note: note(p) };
    try {
      await sheets.atomicWrite([
        ...ledgerRepo.returnedOps(p.done.map((r) => r.rowIndex), approvedBy, new Date().toISOString()),
        stockRepo.appendOp(p.missing),
        ...stockRepo.quantityOps(p.updates),
      ]);
    } catch (e) {
      // One write: all of it landed, or none of it. The ledger says which.
      let back;
      try {
        ledgerRepo.invalidateCache();
        back = await ledgerRepo.getAllStrict();
      } catch (e2) {
        return refuse(`The return was sent to the sheets, the answer was not clear, and the ledger could not be read back to see (${why(e2)}). ${AGAIN} Nothing is written twice.`);
      }
      const ids = new Set(p.done.map((r) => text(r.ledger_id)));
      if (back.some((r) => ids.has(text(r.ledger_id)) && low(r.status) === 'active')) {
        return refuse(`Nothing was changed (${why(e)}). ${AGAIN}`);
      }
    } finally {
      stockRepo.invalidateCache();
      ledgerRepo.invalidateCache();
    }
    return { ok: true, note: note(p) };
  });
}

module.exports = { apply, plan, note };
