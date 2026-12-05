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
 *   - a row is found by the one reading of "the same design, size and
 *     place" every catalogue writer uses (utils/catalogueKey): letter case,
 *     doubled spaces and characters that cannot be seen do not hide it;
 *   - a design + size + place the stock sheet holds in MORE THAN ONE row is
 *     written by nobody: the return changes nothing, names the rows and
 *     waits until an admin has made them one row (review, round 3: the first
 *     of the rows was taken, whichever of them really counted the copies);
 *   - a count is never written below zero: when the stock sheet counts fewer
 *     out than came back, it becomes 0 and the approving admin is told;
 *   - a row ADDED at the place a catalogue came back to is named in the
 *     reply, so nobody corrects another row for the same copies;
 *   - a ledger row already marked returned is passed over, so a second ✅
 *     Approve after an unclear answer writes nothing twice.
 *
 * CAT-L1 (owner, 05-Dec-2026: "make sure that you can differentiate between
 * the new catalogue and the old catalogue") — a returned catalogue goes back
 * to the LOAD it came from: the ledger row's column Q (empty = earlier
 * stock). The count out is lowered on that load's row at the place it was
 * given from; "with us" is raised on that load's row at the place it came
 * back to, a row of that load being added there when there is none (and
 * named in the reply). No other load's row is ever taken on a guess.
 */

const { withCatalogueLock } = require('./catalogueLock');
const { text, norm, keyOf, loadOf, rowsOf, doubledText, MAKE_ONE } = require('../utils/catalogueKey');
const sheets = require('../repositories/sheetsClient');
const stockRepo = require('../repositories/catalogStockRepository');
const ledgerRepo = require('../repositories/catalogLedgerRepository');

const AGAIN = 'Tap ✅ Approve again in a minute, from 🛂 Approvals.';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const why = (e) => String((e && e.message) || e || 'no reason given').replace(/\s+/g, ' ').slice(0, 120);
const refuse = (message) => ({ ok: false, message });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const WORDS = { withCustomers: 'with customers', withMarketers: 'with marketers' };
/** `7001 Big at Store One, earlier stock` · `7001 Big at Store One, load 05-Dec-2026 · R-4F72A1C3`. */
const where = (design, size, place, load) => `${design} ${size} at ${place}, ${load ? `load ${load}` : 'earlier stock'}`;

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
 *   other: Array<string>,     the status of items that are neither active nor returned (passed over)
 *   short: Array<object>,     counts the stock sheet held lower than what came back, one per row and count
 *   doubled: Array<{design: string, size: string, place: string, load: string, rows: Array<object>}>,
 *                             a design + size + place + load this return would read or write that
 *                             the sheet holds in more than one row: the return then writes NOTHING
 *   copies: number            catalogues this return brings back
 * }}
 */
function plan(aj, now) {
  const byId = new Map(((now && now.ledger) || []).map((r) => [text(r.ledger_id), r]));
  const stock = (now && now.stock) || [];
  const rows = new Map();
  // CAT-L1 — a row is design + size + place + LOAD; '' = earlier stock.
  const rowFor = (design, size, place, load) => {
    const key = keyOf(design, size, place, load);
    if (!rows.has(key)) {
      const held = rowsOf(stock, design, size, place, load);
      const found = held[0] || null;
      const was = {
        withCustomers: found ? num(found.with_customers_qty) : 0,
        withMarketers: found ? num(found.with_marketers_qty) : 0,
      };
      rows.set(key, {
        found, twins: held.length > 1 ? held : null, design: text(design), size: text(size), place: text(place), load: text(load),
        inOffice: found ? num(found.in_office_qty) : 0,
        withCustomers: was.withCustomers, withMarketers: was.withMarketers,
        was, came: { withCustomers: 0, withMarketers: 0 }, touched: false,
      });
    }
    return rows.get(key);
  };

  const out = { done: [], updates: [], missing: [], returned: 0, gone: 0, other: [], short: [], doubled: [], copies: 0 };
  const seen = new Set();
  for (const ri of (aj && aj.returnItems) || []) {
    const id = text(ri && ri.ledgerId);
    if (!id || seen.has(id)) continue; // the same ledger row named twice is one return
    seen.add(id);
    const lr = byId.get(id);
    if (!lr) { out.gone += 1; continue; }
    const status = norm(lr.status);
    if (status === 'returned') { out.returned += 1; continue; }
    if (status !== 'active') { out.other.push(text(lr.status)); continue; }
    const qty = num(lr.quantity);
    const field = norm(lr.recipient_type) === 'marketer' ? 'withMarketers' : 'withCustomers';
    // CAT-L1 — back to the load it came from, at both places.
    const load = loadOf(lr);
    const from = rowFor(lr.design, lr.catalog_size, lr.warehouse, load);
    const back = rowFor(lr.design, lr.catalog_size, text(aj.returnWarehouse) || lr.warehouse, load);
    from.came[field] += qty;
    const take = Math.min(qty, from[field]);
    if (take > 0) { from[field] -= take; from.touched = true; }
    if (qty > 0) { back.inOffice += qty; back.touched = true; }
    out.copies += qty;
    out.done.push(lr);
  }
  for (const r of rows.values()) {
    // The place a copy was given from, or came back to, is on two rows: no row is chosen.
    if (r.twins) out.doubled.push({ design: r.design, size: r.size, place: r.place, load: r.load, rows: r.twins });
  }
  for (const r of rows.values()) {
    // One line per row and count, with the number as the sheet held it and all that came back against it.
    for (const field of ['withCustomers', 'withMarketers']) {
      if (r.came[field] > r.was[field]) {
        out.short.push({ design: r.design, size: r.size, place: r.place, load: r.load, what: WORDS[field], counted: r.was[field], came: r.came[field], noRow: !r.found });
      }
    }
    if (!r.touched) continue;
    if (r.found) {
      out.updates.push({ rowIndex: r.found.rowIndex, inOffice: r.inOffice, withCustomers: r.withCustomers, withMarketers: r.withMarketers });
    } else if (r.inOffice > 0) {
      out.missing.push({
        design: r.design, catalog_size: r.size, warehouse: r.place,
        in_office_qty: r.inOffice, with_customers_qty: 0, with_marketers_qty: 0,
        load: r.load,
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
  const itThem = (n) => (n === 1 ? 'it' : 'them');
  if (!p.done.length && (p.returned || p.gone || p.other.length)) lines.push('ℹ️ Nothing was written: no catalogue of this request is still out on the ledger.');
  if (p.returned && p.done.length) lines.push(`ℹ️ ${plural(p.returned, 'catalogue line was', 'catalogue lines were')} already marked returned. Nothing was written for ${itThem(p.returned)}.`);
  if (p.gone && p.done.length) lines.push(`⚠️ ${plural(p.gone, 'catalogue line is', 'catalogue lines are')} no longer on the ledger. Nothing was written for ${itThem(p.gone)}.`);
  if (p.other.length) {
    const statuses = [...new Set(p.other.map((s) => `"${s || 'no status'}"`))].join(', ');
    lines.push(`⚠️ ${plural(p.other.length, 'catalogue line is', 'catalogue lines are')} marked ${statuses} on the ledger, not active. Nothing was written for ${itThem(p.other.length)}.`);
  }
  for (const s of p.short.slice(0, 6)) {
    lines.push(s.noRow
      ? `⚠️ The stock sheet has no row for ${where(s.design, s.size, s.place, s.load)}, the place ${s.came === 1 ? 'this catalogue was' : 'these catalogues were'} given from, so no count was lowered there. If another row still counts ${itThem(s.came)} out, lower that count in the sheet. This return has counted ${itThem(s.came)} with us already.`
      : `⚠️ The stock sheet counted ${s.counted} ${s.what} for ${where(s.design, s.size, s.place, s.load)}, and ${s.came} came back: that count is 0 now.`);
  }
  if (p.short.length > 6) lines.push(`…and ${p.short.length - 6} more counts that did not match.`);
  // A row this return ADDED (the place the copies came back to had none):
  // said, so the same copies are not also counted on another row by hand.
  for (const m of p.missing.slice(0, 6)) {
    lines.push(`ℹ️ A new row was added to the stock sheet: ${where(m.design, m.catalog_size, m.warehouse, m.load)} · ${m.in_office_qty} with us.`);
  }
  if (p.missing.length > 6) lines.push(`…and ${p.missing.length - 6} more new rows.`);
  return lines.join('\n');
}

/**
 * Why a return that touches a doubled design + size + place writes nothing.
 * Plain text. '' when no row it touches is doubled.
 * @param {ReturnType<typeof plan>} p
 * @returns {string}
 */
function doubledRefusal(p) {
  const d = (p && p.doubled) || [];
  if (!d.length) return '';
  const first = d.slice(0, 3).map((x) => doubledText(x.design, x.size, x.place, x.rows, x.load));
  const more = d.length > 3 ? `, and ${d.length - 3} more` : '';
  const them = d.length === 1 ? MAKE_ONE : 'Make each of them one row in the sheet first.';
  return `Nothing was changed: ${first.join('; ')}${more}. ${them} Then tap ✅ Approve again, from 🛂 Approvals.`;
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
    // No row is chosen between two of the same design + size + place.
    if (p.doubled.length) return refuse(doubledRefusal(p));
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
      if (back.some((r) => ids.has(text(r.ledger_id)) && norm(r.status) === 'active')) {
        // Refused by Google: nothing was written. Any other error does not
        // say; the wording keeps to what the sheets show, and a line that
        // did get marked returned is passed over by the next tap.
        return refuse(sheets.wasRefused(e)
          ? `Nothing was changed (${why(e)}). ${AGAIN}`
          : `Nothing is changed as far as the sheets show right now (${why(e)}). Wait a minute, then tap ✅ Approve again from 🛂 Approvals: a line that did arrive late is not written again.`);
      }
    } finally {
      stockRepo.invalidateCache();
      ledgerRepo.invalidateCache();
    }
    return { ok: true, note: note(p) };
  });
}

module.exports = { apply, plan, note, doubledRefusal };
