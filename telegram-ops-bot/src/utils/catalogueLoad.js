'use strict';

/**
 * CAT-L1 (owner, 05-Dec-2026) — the NAME of a catalogue load.
 *
 * "Since it acts as an inbound of catalogues, definitely it will add to it
 * rather than replacing it … differentiate between the new catalogue and
 * the old catalogue [which] have same design number, attached to the time it
 * is loaded." Every approved 📥 Catalogue Entry is ONE load, named by the
 * Lagos day it was approved and its request:
 *
 *   `05-Dec-2026 · R-4F72A1C3`   (the first eight letters and digits of the id)
 *
 * That text is what column I of CatalogStock and column Q of CatalogLedger
 * hold. An EMPTY cell is `earlier stock`: every row written before loads
 * existed, and every row the admin's own tool keeps.
 *
 * The ` · R-` part also keeps a sheet from reading the cell as a date.
 *
 * Screens show the date; they add the short reference `R-4F72` (the house
 * reference, approvalCards.shortRequestRef) only where two loads on one
 * screen share a date.
 *
 * Pure: no I/O.
 */

const fmtDate = require('./formatDate');

const SEP = ' · ';
const EARLIER = 'earlier stock';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** The text of a cell: characters that cannot be seen are dropped, spaces at the ends and doubled inside are not counted. */
const text = (v) => String(v == null ? '' : v).replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
/** The letters and digits of a request id, upper case. */
const clean = (requestId) => String(requestId || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();

/**
 * `R-4F72A1C3`: the reference a load's name carries (the first eight letters
 * and digits of the request id). '' when there is no id.
 * @param {string} requestId
 * @returns {string}
 */
function refOf(requestId) {
  const c = clean(requestId);
  return c ? `R-${c.slice(0, 8)}` : '';
}

/**
 * `R-4F72`: the house short reference (the same as approvalCards.shortRequestRef).
 * Takes a request id or a load's reference.
 * @param {string} idOrRef
 * @returns {string} '' when there is nothing to shorten
 */
function shortOf(idOrRef) {
  const c = clean(String(idOrRef || '').replace(/^\s*R-/i, ''));
  return c ? `R-${c.slice(0, 4)}` : '';
}

/** A day as YYYY-MM-DD in Lagos: a Date or an instant is turned into its Lagos day; a YYYY-MM-DD stays as it is. */
function lagosDayOf(day) {
  if (day instanceof Date) return fmtDate.lagosDay(day);
  const s = String(day == null ? '' : day).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return fmtDate.lagosDay(s);
}

/**
 * The name of the load an approved entry makes.
 * @param {string} requestId the entry's request id
 * @param {Date|string} day when it was approved: a Date, an instant, or a Lagos day (YYYY-MM-DD)
 * @returns {string} `05-Dec-2026 · R-4F72A1C3`
 * @throws when the id or the day is missing: a load is never named on a guess
 */
function nameFor(requestId, day) {
  const ref = refOf(requestId);
  if (!ref) throw new Error('catalogueLoad.nameFor: a load is named by its request, and there is no request id.');
  const d = lagosDayOf(day);
  if (!d) throw new Error('catalogueLoad.nameFor: a load is named by the day it is approved, and there is no day.');
  return `${fmtDate(d)}${SEP}${ref}`;
}

/**
 * What a load's name says.
 * @param {string} name the cell as stored
 * @returns {{earlier: boolean, day: string, ref: string, short: string, name: string}}
 *   `earlier`: an empty cell (earlier stock); `day`: YYYY-MM-DD, '' when the
 *   name does not carry one in the load's own form; `ref` / `short`: the
 *   references, '' likewise; `name`: the text as read.
 */
function parse(name) {
  const t = text(name);
  if (!t) return { earlier: true, day: '', ref: '', short: '', name: '' };
  const m = t.match(/^(\d{2})-([a-z]{3})-(\d{4})\s*·\s*r-([a-z0-9]{1,32})$/i);
  if (!m) return { earlier: false, day: '', ref: '', short: '', name: t };
  const month = MONTHS.indexOf(m[2].toLowerCase());
  if (month < 0) return { earlier: false, day: '', ref: '', short: '', name: t };
  const ref = `R-${m[4].toUpperCase()}`;
  return { earlier: false, day: `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[1]}`, ref, short: shortOf(ref), name: t };
}

/**
 * The load as a screen shows it: `05-Dec-2026`, `05-Dec-2026 · R-4F72` with
 * `withRef`, `earlier stock` for an empty cell. A name not in the load's own
 * form (typed by hand) is shown as it is.
 * @param {string} name
 * @param {{withRef?: boolean}} [opts]
 * @returns {string}
 */
function label(name, opts = {}) {
  const p = parse(name);
  if (p.earlier) return EARLIER;
  if (!p.day) return p.name;
  return opts.withRef ? `${fmtDate(p.day)}${SEP}${p.short}` : fmtDate(p.day);
}

/**
 * Is this load the one this request made? Its name ends ` · R-<the
 * request's eight characters>`.
 * @param {string} name @param {string} requestId
 * @returns {boolean}
 */
function sameRequest(name, requestId) {
  const ref = refOf(requestId);
  const p = parse(name);
  return !!ref && !!p.ref && p.ref === ref;
}

/** Two names of one load: compared as text, letter case and spaces aside. */
const sameName = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();

/**
 * The order loads are listed in: newest first, earlier stock last. Loads of
 * one day by reference; a name not in the load's own form after every dated
 * load, before earlier stock. For Array.prototype.sort.
 * @param {string} a @param {string} b load names
 * @returns {number}
 */
function compare(a, b) {
  const pa = parse(a);
  const pb = parse(b);
  const rank = (p) => (p.earlier ? 2 : (p.day ? 0 : 1));
  if (rank(pa) !== rank(pb)) return rank(pa) - rank(pb);
  if (pa.day !== pb.day) return pa.day < pb.day ? 1 : -1;
  const ka = pa.ref || pa.name;
  const kb = pb.ref || pb.name;
  return ka < kb ? -1 : (ka > kb ? 1 : 0);
}

module.exports = { EARLIER, refOf, shortOf, nameFor, parse, label, sameRequest, sameName, compare, text };
