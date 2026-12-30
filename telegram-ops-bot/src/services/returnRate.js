'use strict';

/**
 * returnRate — RET-8 (owner, 20-Nov-2026): a return whose sale record
 * carries no rate.
 *
 * An approved return credits the buyer at the rate each than was charged —
 * the rate on the sold Inventory row. Some sold rows carry none. Before
 * RET-8 such a return was approved anyway, the stock came back and NO
 * credit reached the ledger. Now the admin who approves first types the
 * missing rate (or says, on purpose, that nothing is credited), the fills
 * are frozen on the request's own actionJSON, every signature names the
 * fills it was given for, and the executor credits the gap at the fill.
 *
 * This module is the pure half: what a gap is, what a fill is, the
 * canonical print every signature carries, the credit a fill makes. The
 * screens live in `flows/returnRateStep.js`; the seam that calls them sits
 * in `approvalEvents.handleApprovalCallback`.
 *
 *   gap  = one (buyer, design) pair on the request with at least one than
 *          whose stored rate is not above zero. RET-9 — one the approved sale
 *          charged NOTHING for (`chargedNothing`) is a gap too: the admin is
 *          asked, and told so (`whyNoRate`)
 *   fill = { key, customer, customerId, design, thans, yards, rate } or
 *          { …, noCredit: true }; saved as `actionJSON.rateFill` with
 *          `actionJSON.rateFillBy = { id, name, at }`
 *
 * A fill never replaces a recorded rate: a than with its own rate is
 * credited at it, always.
 */

const crypto = require('crypto');
const money = require('../utils/money');

const RETURN_ACTIONS = ['return_bundle', 'return_thans'];

const up = (v) => String(v == null ? '' : v).trim().toUpperCase();

/** The buyer key the return cards use (approvalCards.buyerKey). */
const buyerKey = (it) => String((it && it.customerId) || '').trim()
  || up((it && (it.customer || it.soldTo)) || '');

const gapKey = (buyer, design) => `${buyer}|${up(design)}`;

function isReturn(aj) {
  return !!aj && RETURN_ACTIONS.includes(aj.action);
}

/**
 * Every returned than of the request as { customer, customerId, design,
 * yards, rate, thans }. `return_bundle` carries one item per than;
 * `return_thans` carries `thanRates` since RET-8 (one bale, one buyer). A
 * `return_thans` row raised before RET-8 carries only the set's average:
 * above zero it is read as rated (the executor re-prices from the live rows
 * anyway), zero means every than of it has no rate.
 */
function thansOf(aj) {
  const a = aj || {};
  if (a.action === 'return_bundle') {
    return (Array.isArray(a.items) ? a.items : []).map((it) => ({
      customer: String(it.customer || it.soldTo || ''),
      customerId: String(it.customerId || ''),
      design: String(it.design || ''),
      yards: Number(it.yards) || 0,
      rate: Number(it.pricePerYard) || 0,
      thans: 1,
      chargedNothing: !!it.chargedNothing,
    }));
  }
  if (a.action === 'return_thans') {
    const base = { customer: String(a.customer || ''), customerId: String(a.customerId || ''), design: String(a.design || '') };
    if (Array.isArray(a.thanRates) && a.thanRates.length) {
      return a.thanRates.map((t) => ({ ...base, yards: Number(t.yards) || 0, rate: Number(t.rate) || 0, thans: 1, chargedNothing: !!t.chargedNothing }));
    }
    const count = Array.isArray(a.thanNos) ? a.thanNos.length : 0;
    if (!count) return [];
    return [{ ...base, yards: Number(a.yards) || 0, rate: Number(a.pricePerYard) || 0, thans: count }];
  }
  return [];
}

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * A credit as the return cards print it: whole units bare (`87,000`), a
 * figure with kobo to two places (`30,199.80`) — the exact amount that
 * posts, never a rounded stand-in for it.
 */
function amountText(n) {
  const v = round2(n);
  return money.sale(v, { fraction: Number.isInteger(v) ? 0 : 2 });
}

/**
 * RET-9 — ` × 1,450/yd` behind the yards of a credit, when every than carries
 * that one rate. Several rates have an average nobody was charged: it is not
 * printed.
 */
function perYard(rates, rate) {
  return new Set((rates || []).map((r) => Number(r) || 0)).size > 1 ? ', at the rates charged' : ` × ${money.saleRate(rate)}`;
}

/** The gaps of a request, in the cards' order (buyer A–Z, then design). */
function gapsOf(aj) {
  if (!isReturn(aj)) return [];
  const map = new Map();
  for (const t of thansOf(aj)) {
    if (t.rate > 0) continue;
    const key = gapKey(buyerKey(t), t.design);
    if (!map.has(key)) {
      map.set(key, { key, customer: t.customer, customerId: t.customerId, design: t.design, thans: 0, yards: 0, soldAtNothing: 0 });
    }
    const g = map.get(key);
    g.thans += t.thans;
    g.yards += t.yards;
    if (t.chargedNothing) g.soldAtNothing += t.thans;
  }
  return [...map.values()].sort((a, b) => String(a.customer).localeCompare(String(b.customer))
    || String(a.design).localeCompare(String(b.design), 'en', { numeric: true }));
}

/** Why a gap has no rate, as its card and its question say it. */
function whyNoRate(gap) {
  if (!gap.soldAtNothing) return 'No rate on the sale record';
  return gap.soldAtNothing >= gap.thans ? 'Sold at 0' : `No rate on the sale record (${gap.soldAtNothing} sold at 0)`;
}

/** What a gap's own line adds when its goods were sold at 0: every admin who signs reads it. */
function atNothing(gap) {
  if (!gap.soldAtNothing) return '';
  return gap.soldAtNothing >= gap.thans ? ' · sold at 0' : ` (${gap.soldAtNothing} sold at 0)`;
}

/** The fills saved on the request (frozen), or []. */
function fillsOf(aj) {
  return Array.isArray(aj && aj.rateFill) ? aj.rateFill.filter((f) => f && f.key) : [];
}

/** The fill saved for one gap key, or null. */
function fillFor(aj, key) {
  return fillsOf(aj).find((f) => f.key === key) || null;
}

/** A usable fill rate (above zero, not "no credit"), or 0. */
function fillRate(fill) {
  if (!fill || fill.noCredit) return 0;
  const n = Number(fill.rate);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * The fill entries to save for a set of answers, one per gap in order.
 * @param {Array<object>} gaps gapsOf(aj)
 * @param {Array<{rate?:number, noCredit?:boolean}>} answers one per gap
 * @returns {Array<object>|null} null when an answer is missing or unusable
 */
function buildFills(gaps, answers) {
  if (!Array.isArray(gaps) || !gaps.length || !Array.isArray(answers) || answers.length !== gaps.length) return null;
  const out = [];
  for (let i = 0; i < gaps.length; i += 1) {
    const g = gaps[i];
    const a = answers[i] || {};
    const base = { key: g.key, customer: g.customer, customerId: g.customerId, design: g.design, thans: g.thans, yards: g.yards };
    if (a.noCredit) out.push({ ...base, noCredit: true });
    // Review 3 (R3-8) — kept to two decimals, as every card prints it, so
    // the printed rate × yards is the credit that posts.
    else if (round2(a.rate) > 0) out.push({ ...base, rate: round2(a.rate) });
    else return null;
  }
  return out;
}

/**
 * The short canonical print of a set of fills — what a signature is given
 * for. Order-free (sorted by gap key); a rate is kept to 4 decimals.
 */
function printOf(fills) {
  return (Array.isArray(fills) ? fills : [])
    .map((f) => `${f.key}=${f.noCredit ? 'none' : String(Math.round(Number(f.rate) * 10000) / 10000)}`)
    .sort()
    .join(';');
}

/** A 10-character fingerprint of a print, small enough for a button. */
function hashOf(print) {
  return crypto.createHash('sha1').update(String(print || '')).digest('hex').slice(0, 10);
}

/** Do the saved fills answer exactly the request's gaps? */
function fillsMatchGaps(aj, fills) {
  const gaps = gapsOf(aj).map((g) => g.key).sort();
  const keys = (fills || []).map((f) => f.key).sort();
  return gaps.length > 0 && gaps.length === keys.length && gaps.every((k, i) => k === keys[i]);
}

/**
 * RET-8 §3 — every signature on a return with fills must carry the print
 * the row now has. '' when they agree (or the row has no fills), else why
 * not. Fail-closed: a signature with no print on a row with fills is a
 * disagreement (it may have been given on a card that showed no credit).
 */
function signedPrintProblem(aj) {
  const fills = fillsOf(aj);
  if (!fills.length) return '';
  const print = printOf(fills);
  const trail = require('./approvalProgress').trailOf(aj);
  for (const s of trail) {
    const who = (s && (s.name || s.id)) || 'an admin';
    if (!s || !s.ratePrint) return `the approval of ${who} names no rate`;
    if (s.ratePrint !== print) return `${who} approved a different rate`;
  }
  return '';
}

/**
 * The credit each buyer gets from this return with the fills applied:
 * [{ key, customer, customerId, rated, filled, total, gaps:[{gap, fill}] }]
 * `rated` = thans with their own rate, `filled` = gap thans at their fill.
 * @param {object} aj the request
 * @param {Array<object>} [fills] fills to apply (default: the saved ones)
 */
function creditByBuyer(aj, fills) {
  const use = Array.isArray(fills) ? fills : fillsOf(aj);
  const byKey = new Map(use.map((f) => [f.key, f]));
  const buyers = new Map();
  const touch = (t) => {
    const k = buyerKey(t);
    if (!buyers.has(k)) buyers.set(k, { key: k, customer: t.customer, customerId: t.customerId, rated: 0, filled: 0, total: 0, gaps: [] });
    return buyers.get(k);
  };
  for (const t of thansOf(aj)) {
    const b = touch(t);
    if (t.rate > 0) b.rated += t.yards * t.rate;
  }
  for (const g of gapsOf(aj)) {
    const b = touch(g);
    const f = byKey.get(g.key) || null;
    b.filled += g.yards * fillRate(f);
    b.gaps.push({ gap: g, fill: f });
  }
  const out = [...buyers.values()];
  // Review 1 (R1-5) — kept to the kobo, never rounded part by part: the
  // ledger posts yards × rate unrounded, so the figure a signature is given
  // for is the figure that posts (`amountText` prints the decimals when
  // there are any).
  for (const b of out) {
    // Final review — the total from the UNROUNDED parts (as the executor
    // sums them), so rounding the parts first never opens a 1-kobo gap.
    b.total = round2(b.rated + b.filled);
    b.rated = round2(b.rated);
    b.filled = round2(b.filled);
  }
  return out.sort((a, b) => String(a.customer).localeCompare(String(b.customer)));
}

/**
 * The executor's half: the rows it flipped, with a than that has no rate of
 * its own priced at the fill for its buyer and design. A recorded rate is
 * never replaced. Returns the priced rows and the fills that were used.
 * @param {object} aj the request
 * @param {Array<object>} rows flipped Inventory rows (pricePerYard, design, yards)
 * @param {{customer?:string, customerId?:string, design?:string}} buyer the request's buyer
 *   (and design, as the request recorded it) for these rows
 * @param {(row:object)=>number} [onCard] the rate the card named for a row. RET-9 —
 *   one it priced, whose sale charged nothing, was no part of the question a
 *   fill answers: it stays at nothing
 */
function priceRows(aj, rows, buyer, onCard = () => 0) {
  const used = new Map();
  const bk = buyerKey(buyer || {});
  let noCredit = 0;
  let unpriced = 0;
  let soldAtNothing = 0;
  const priced = (rows || []).map((r) => {
    if (Number(r && r.pricePerYard) > 0) return r;
    const asked = !(r && r.chargedNothing && onCard(r) > 0);
    const f = asked ? fillFor(aj, gapKey(bk, (buyer && buyer.design) || (r && r.design))) : null;
    const rate = fillRate(f);
    if (f) used.set(f.key, f);
    if (rate > 0) return { ...r, pricePerYard: rate };
    // Review 2 (R2-2) — a than left at nothing ON PURPOSE (`⏭ No credit for
    // these`, signed by the admins) is not a books failure; one with no
    // fill at all still is.
    if (f && f.noCredit) noCredit += 1;
    else if (r && r.chargedNothing) soldAtNothing += 1;
    else unpriced += 1;
    return r;
  });
  return { rows: priced, used: [...used.values()], noCredit, unpriced, soldAtNothing };
}

/**
 * Review 2 (R2-2) — true when a buyer's credit is rightly zero: every than
 * left without a rate is covered by a `noCredit` fill (the admins chose it)
 * or was charged nothing by its own sale (RET-9).
 * @param {Array<{noCredit:number, unpriced:number, soldAtNothing:number}>} parts priceRows results
 */
function noCreditChosen(parts) {
  const list = (Array.isArray(parts) ? parts : [parts]).filter(Boolean);
  const count = (k) => list.reduce((s, p) => s + (p[k] || 0), 0);
  return count('noCredit') + count('soldAtNothing') > 0 && count('unpriced') === 0;
}

/**
 * Review 2 (R2-4) — the credit the executor booked for one buyer, as stored
 * on the request at execution (`actionJSON.creditBooked`), or null when the
 * request carries none (not executed, or executed before the field).
 *
 * Review 3 (R3-1) — the list is written once, for the whole execution, and
 * names every buyer that was credited. A buyer missing from a list that
 * exists was credited nothing (every than of theirs was skipped): 0, never
 * "not stored".
 */
function bookedFor(aj, key) {
  if (!Array.isArray(aj && aj.creditBooked)) return null;
  const hit = aj.creditBooked.find((b) => b && String(b.key) === String(key));
  if (!hit) return 0;
  return Number.isFinite(Number(hit.amount)) ? round2(hit.amount) : 0;
}

/**
 * Review 3 (R3-6) — what a record says of this buyer's credit when the
 * executor's ledger entry did not go through (stored as `failed: true`,
 * amount 0), or when Google did not say (`unknown: true` beside it); '' when
 * it did.
 */
function bookFailedFor(aj, key) {
  if (!Array.isArray(aj && aj.creditBooked)) return '';
  const hit = aj.creditBooked.find((b) => b && String(b.key) === String(key));
  if (!hit || !hit.failed) return '';
  return hit.unknown ? 'credit not known to be on the ledger — look at the statement' : 'credit not posted — the ledger entry failed';
}

/**
 * Review 1 (R1-2) — the admins' line when a buyer's posted credit is not
 * the credit the signatures were given for. A fill never replaces a
 * recorded rate (§6d), so a gap than whose sale row has GAINED a rate
 * since the raise is credited at that rate; a than skipped by the
 * executor posts nothing. Either way the signed figure and the booked
 * figure differ, and the admins are told by name. RET-9 — so is the card of
 * a return raised before that day, priced from a stock cell that a later sale
 * or a price update had written over. '' when they agree, or when the request
 * carries no fills and no such than (a skipped than has its own line).
 * @param {object} aj the request
 * @param {{customer?:string, customerId?:string}} buyer
 * @param {number} posted the credit the executor booked for this buyer
 * @param {Array<{tok:string, rate:number}>} [ownRate] gap thans credited at
 *   a rate their sale row carries now
 * @param {Array<number>} [soldAt] the rates the sale charged for the thans the
 *   card priced at another one
 */
function driftNote(aj, buyer, posted, ownRate = [], soldAt = []) {
  if (!fillsOf(aj).length && !soldAt.length) return '';
  const b = creditByBuyer(aj).find((x) => x.key === buyerKey(buyer || {}));
  if (!b) return '';
  // Final review — float sums in another order may round a kobo apart.
  if (Math.abs(round2(posted) - b.total) <= 0.01 + 1e-9) return '';
  const who = (buyer && (buyer.customer || buyer.soldTo)) || b.customer || 'the buyer';
  const rateText = (n) => money.saleRate(n, { fraction: Number.isInteger(Number(n)) ? 0 : 2 });
  const reasons = [];
  if ((ownRate || []).length) reasons.push(`${ownRate.map((o) => `${o.tok} now carries its own rate on the sale record (${rateText(o.rate)})`).join(', ')}, and a recorded rate is always used`);
  if (soldAt.length) reasons.push(`the sale charged ${[...new Set(soldAt)].map((n) => (n > 0 ? rateText(n) : 'nothing')).join(' and ')}`);
  const why = reasons.length ? ` — ${reasons.join('; ')}` : '';
  return `⚠️ ${who}: credited ${amountText(posted)}, not the ${amountText(b.total)} the approvals were given for${why}.`;
}

/**
 * RET-9 — did the executor post something else than the card named, for any
 * buyer? (A refused ledger entry did.)
 * @param {object} aj the request
 * @param {Array<{key:string, amount:number, failed?:boolean}>} list as stored in `creditBooked`
 */
function bookedDiffers(aj, list) {
  const byKey = new Map((list || []).map((b) => [String(b.key), b]));
  return creditByBuyer(aj).some((b) => {
    const hit = byKey.get(String(b.key));
    return !hit || !!hit.failed || Math.abs(round2(hit.amount) - b.total) > 0.01 + 1e-9;
  });
}

/** What the next tap on a pending return does about its rate. */
function stepState(aj) {
  const gaps = gapsOf(aj);
  if (!gaps.length) return 'none';
  if (fillsOf(aj).length) return 'filled';
  const signed = Array.isArray(aj && aj.approvals) ? aj.approvals.length : 0;
  return signed ? 'legacy' : 'ask';
}

module.exports = {
  RETURN_ACTIONS,
  isReturn,
  thansOf,
  gapsOf,
  whyNoRate,
  atNothing,
  fillsOf,
  fillFor,
  fillRate,
  buildFills,
  printOf,
  hashOf,
  fillsMatchGaps,
  signedPrintProblem,
  creditByBuyer,
  priceRows,
  noCreditChosen,
  bookedFor,
  bookFailedFor,
  bookedDiffers,
  stepState,
  amountText,
  perYard,
  round2,
  driftNote,
  buyerKey,
  gapKey,
};
