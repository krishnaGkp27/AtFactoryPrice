'use strict';

/**
 * pricingService — Phase 1 foundation for layered price visibility.
 *
 * Two independent predicates so we can move sale-price and base-price
 * visibility on different schedules. Phase 1 keeps both admin-only and
 * matches the owner rule "right now only admin can see the price set".
 *
 *   canSeeSalePrice(userId) — should this user see the SELLING price?
 *     (PricePerYard in Check Stock, package detail, free-text stock
 *      summary, etc.) Phase 1: admin only. Phase 2 will widen via
 *      Departments.permissions (`see_sale_price` capability) so
 *      Sales/Marketing departments can be granted with 2nd-admin
 *      approval.
 *
 *   canSeeBasePrice(userId) — should this user see the BASE / LANDED
 *     cost (lc_ngn_per_yard, the import cost shown in Inventory
 *     Details to Design Wise)? Phase 1: admin only. Stays restrictive
 *     forever; Phase 3 may grant finance/management dept only.
 *
 * No external dependencies beyond `auth`. Importing this service has
 * effectively zero cost and the helpers are sync; safe to call inside
 * tight rendering loops.
 *
 * Phase 2 / Phase 3 — both functions accept an optional `ctx` arg
 * (reserved) so callers can pass {department, surface, design} once we
 * need fine-grained gating without churning every callsite again.
 */

const { CAP, can } = require('../access/capabilities');
const { sameShade } = require('../utils/shadeWords');

function canSeeSalePrice(userId /* , ctx */) {
  // CAP-1: admin-only today; widening later = edit the ROLE_GRANTS table.
  return can({ userId }, CAP.SEE_SALE_PRICE);
}

function canSeeBasePrice(userId /* , ctx */) {
  return can({ userId }, CAP.SEE_BASE_PRICE);
}

// ---------------------------------------------------------------------------
// Pure data helpers (no I/O, smoke-testable)
// ---------------------------------------------------------------------------

/**
 * RET-9 (owner, 29-Dec-2026) — goods already sold keep the rate their own
 * customer was charged, so a sold row says nothing about today's price while
 * anything of the same goods is left unsold.
 */
const isSold = (r) => String((r && r.status) || '').trim().toLowerCase() === 'sold';

/**
 * Resolve latest non-zero PricePerYard for a (design, shade?) view.
 *
 * Convention: take the inventory rows in repository order, drop zeros,
 * return the LAST non-zero. Rows NOT sold decide (update_price rewrites them
 * uniformly, so in the common case every non-zero is identical; `mixed` is
 * the flag for when they aren't). Only when no unsold row has a price — the
 * design is sold out, or its new container carries none — the rate of its
 * latest sale (by sold date) stands in.
 *
 * @returns {{price:number, mixed:boolean}}
 */
function resolveSalePrice(rows, design, shade /* optional — when omitted matches any shade */) {
  const designUC = String(design || '').trim().toUpperCase();
  const shadeUC = (shade == null || shade === '') ? null : String(shade).trim().toUpperCase();
  const unsold = [];
  const sold = [];
  for (const r of rows) {
    if (String(r.design || '').trim().toUpperCase() !== designUC) continue;
    if (shadeUC != null && String(r.shade || '').trim().toUpperCase() !== shadeUC) continue;
    const p = Number(r.pricePerYard);
    if (Number.isFinite(p) && p > 0) (isSold(r) ? sold : unsold).push({ p, day: isSold(r) ? String(r.soldDate || '') : '' });
  }
  const priced = unsold.length ? unsold : sold;
  if (!priced.length) return { price: 0, mixed: false };
  const last = priced.reduce((a, b) => (b.day >= a.day ? b : a));
  return { price: last.p, mixed: new Set(priced.map((x) => x.p)).size > 1 };
}

/**
 * RET-9 — the price of ONE bale: its first than that is not sold and has a
 * price (of the first than's shade before another's), else its first than as
 * it reads (a bale sold out keeps the rate it was sold at; a bale with no
 * price has none).
 * @param {Array<object>} thans the bale's rows, in the caller's order
 */
function balePriceOf(thans) {
  const rows = (Array.isArray(thans) ? thans : []).filter(Boolean);
  const live = rows.filter((r) => !isSold(r) && Number(r.pricePerYard) > 0);
  const row = live.find((r) => sameShade(r.shade, rows[0].shade)) || live[0] || rows[0];
  return row ? row.pricePerYard : 0;
}

/** The price most of these goods carry; of two that are level, the one lower in the sheet. */
function usualPrice(rows) {
  const count = new Map();
  for (const r of rows) count.set(r.pricePerYard, (count.get(r.pricePerYard) || 0) + 1);
  return rows.map((r) => r.pricePerYard).reduce((a, b) => (count.get(b) >= count.get(a) ? b : a));
}

/**
 * RET-9 — the price a than goes on the shelf at when it comes back, or is added
 * to a bale: the unsold thans of its shade in its bale decide, else the unsold
 * goods of its design and shade, else the whole design when all that is left of
 * it reads one price. The rate on the row given (what a customer was charged)
 * says nothing about today, and stands only when none of them answers.
 * @param {object} than the row (its bale number, store, design, shade and rate)
 * @param {Array<object>} all every Inventory row
 */
function shelfPriceOf(than, all) {
  const up = (v) => String(v == null ? '' : v).trim().toUpperCase();
  const { baleKey } = require('./baleIdentity');
  const priced = (all || []).filter((r) => !isSold(r) && Number(r.pricePerYard) > 0 && up(r.design) === up(than.design));
  const alike = priced.filter((r) => sameShade(r.shade, than.shade));
  const mates = alike.filter((r) => baleKey(r) === baleKey(than) && up(r.warehouse) === up(than.warehouse));
  if (alike.length) return usualPrice(mates.length ? mates : alike);
  return new Set(priced.map((r) => r.pricePerYard)).size === 1 ? priced[0].pricePerYard : than.pricePerYard;
}

/**
 * For each design, resolve the BASE (= landed cost) NGN/yard from the
 * most-recent FINALIZED GRN attached to that design's inventory rows.
 *
 * @param {Array<{design:string, grn_id?:string}>} items   inventory rows
 * @param {Array<{grn_id:string, lc_status:string, lc_ngn_per_yard:number, received_at:string}>} grns
 * @returns {Map<string, {lcNgn:number, receivedAt:string, grnId:string}|null>}  keyed by UPPER(design)
 */
function resolveBasePriceByDesign(items, grns) {
  const finalizedById = new Map();
  for (const g of grns) {
    if (g.lc_status !== 'finalized') continue;
    const lc = Number(g.lc_ngn_per_yard);
    if (!(lc > 0)) continue;
    finalizedById.set(g.grn_id, {
      lcNgn: lc,
      receivedAt: g.received_at || '',
      grnId: g.grn_id,
    });
  }
  const byDesign = new Map();
  for (const r of items) {
    const key = String(r.design || 'Unknown').toUpperCase();
    if (!byDesign.has(key)) byDesign.set(key, null);
    const fg = r.grn_id ? finalizedById.get(r.grn_id) : null;
    if (!fg) continue;
    const cur = byDesign.get(key);
    if (!cur || (fg.receivedAt && fg.receivedAt > cur.receivedAt)) {
      byDesign.set(key, fg);
    }
  }
  return byDesign;
}

module.exports = {
  canSeeSalePrice,
  canSeeBasePrice,
  resolveSalePrice,
  balePriceOf,
  shelfPriceOf,
  resolveBasePriceByDesign,
};
