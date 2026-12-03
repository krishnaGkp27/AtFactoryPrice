'use strict';

/**
 * baleRenumber — EDB-2 (owner, 03-Dec-2026): the link between a bale's old
 * number and its new one.
 *
 *   "Can you make a rule where an admin can change the bale number, making
 *    sure that the … final bale number which they are going to change shall
 *    not exist in the existing sheet?"
 *
 * ✏️ Edit Bale may correct the number a bale is recorded under. Inventory is
 * rewritten (every row of the bale takes the new number), but the bale's
 * HISTORY is not: BaleMovements is append-only, so the sale, the transfers
 * and the returns written before the correction keep the old number for
 * ever. Three screens join that history to today's stock by
 * design | number | container, and would lose the bale at the correction.
 *
 * So the correction itself is one more history row:
 *
 *   BaleNo = the NEW number · Kind = `renumber` · Ref = `was 6061`
 *   (Ref = `was 6061 | 9006` when the same request also changed the design)
 *
 * and `resolver(moves)` reads those rows back: given any movement row, it
 * answers which bale that row is about TODAY. A reader maps every row
 * through it before it builds a key, and nothing else in the reader changes.
 *
 * A correction applies only to rows written BEFORE it. A number that was
 * freed and later given to another bale (the swap: A 6061→6016, then
 * B 6099→6061) therefore stays with each bale's own rows.
 */

const logger = require('../utils/logger');

const KIND = 'renumber';
const MAX_HOPS = 25;

const str = (v) => String(v == null ? '' : v).trim();

/** The Ref cell of a renumber row. */
function refFor(from, fromDesign) {
  const d = str(fromDesign);
  return d ? `was ${str(from)} | ${d}` : `was ${str(from)}`;
}

/**
 * Read a Ref cell back. Null when it is not a renumber reference. Tolerant
 * of a hand-edited cell: `Was 6061`, `was 6061|9006`, `was 6061 |`.
 */
function parseRef(ref) {
  const m = /^was\s+([^\s|]+)\s*(?:\|\s*(.*))?$/i.exec(str(ref));
  return m ? { from: m[1], fromDesign: str(m[2]) } : null;
}

const isRenumber = (m) => !!m && str(m.kind).toLowerCase() === KIND;

/**
 * The BaleMovements entry for one corrected bale.
 * @param {object} c
 * @param {string} c.from        the number the bale was recorded under
 * @param {string} c.to          the corrected number
 * @param {string} c.design      the bale's design AFTER the request
 * @param {string} [c.fromDesign] its design before, when the request changed it
 * @param {string} [c.container] arrival batch
 * @param {string} [c.shade]
 * @param {number} [c.thans]     rows renamed
 * @param {string} [c.state]     the bale's state label, e.g. "available @ IDUMOTA"
 * @param {string} [c.user]      who approved
 * @param {string} [c.on]        business day (YYYY-MM-DD); default today in Lagos
 */
function entryFor(c = {}) {
  const design = str(c.design);
  const fromDesign = str(c.fromDesign);
  const changedDesign = fromDesign && fromDesign.toUpperCase() !== design.toUpperCase();
  const state = str(c.state);
  return {
    movedOn: str(c.on) || require('../utils/dates').todayInLagos(),
    baleNo: str(c.to),
    design,
    shade: str(c.shade),
    container: str(c.container),
    thans: Number(c.thans) || 0,
    // A correction is not a move: the bale is where it was.
    fromState: state,
    toState: state,
    kind: KIND,
    ref: refFor(c.from, changedDesign ? fromDesign : ''),
    user: str(c.user) || 'system',
    // The old number's `Current` flag comes down with this append: the bale
    // has ONE current row, and it is this one.
    supersedes: { design: changedDesign ? fromDesign : design, baleNo: str(c.from), container: str(c.container) },
  };
}

/**
 * Write the history row. Never throws: the sheet is already corrected, and
 * a failed log line must not undo it. Returns the rows appended (0 = the
 * line is missing — the caller says so).
 */
async function record(c) {
  const entry = entryFor(c);
  if (!entry.baleNo || !str(c && c.from)) return 0;
  const repo = require('../repositories/baleMovementsRepository');
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await repo.append([entry]);
    } catch (e) {
      logger.warn(`baleRenumber.record: attempt ${attempt} failed (${entry.ref} → ${entry.baleNo}): ${e.message}`);
    }
  }
  return 0;
}

/**
 * One bale number as a lookup key: `0746`, `746` and `746.0` are one number
 * (the PL-3 rule, stockImportService.baleKey). Sheets may also hand a typed
 * `0746` back as `746`, while the Ref cell keeps the text as written.
 */
function numKey(n) {
  const s = str(n);
  if (!s) return '';
  try {
    return require('./stockImportService').baleKey(s);
  } catch (_) {
    return s.toLowerCase();
  }
}

const idKey = (design, baleNo, container) =>
  `${str(design).toUpperCase()}|${numKey(baleNo)}|${str(container).toUpperCase()}`;
const looseId = (design, baleNo) => `${str(design).toUpperCase()}|${numKey(baleNo)}`;

/**
 * A movement row's write time as milliseconds, or NaN. The bot writes an ISO
 * instant, but the sheet may hand back whatever it shows: an ISO string, a
 * `2026-12-03 10:00:00`, a `03/12/2026 10:00:00` (day first, as everywhere
 * else in this workbook) or a date serial number.
 */
function instantOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? (v - 25569) * 86400000 : NaN;
  const s = str(v);
  if (!s) return NaN;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s);
  if (m) {
    if (m[8]) return Date.parse(s.replace(' ', 'T'));
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0),
      +String(m[7] || '0').slice(0, 3).padEnd(3, '0'));
  }
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  if (/^\d+(\.\d+)?$/.test(s)) return (Number(s) - 25569) * 86400000;
  return Date.parse(s);
}

/** The order stamp of a row: its write time and its sheet row. */
const stampOf = (at, row) => ({ ms: instantOf(at), row: Number(row) || 0 });

/**
 * Compare two stamps: > 0 when `a` was written after `b`, < 0 before, 0 when
 * nothing tells them apart. The write time decides; the sheet row (the log
 * is append-only) decides a tie or a time that cannot be read.
 */
function compareStamps(a, b) {
  if (Number.isFinite(a.ms) && Number.isFinite(b.ms) && a.ms !== b.ms) return a.ms - b.ms;
  if (a.row && b.row && a.row !== b.row) return a.row - b.row;
  return 0;
}

const hasStamp = (st) => Number.isFinite(st.ms) || st.row > 0;

/**
 * Was correction `s` written after the row stamped `st`? A row with no stamp
 * at all (a number looked up with no time) follows every correction; a row
 * that cannot be ordered against the correction does not follow it.
 */
function writtenAfter(s, st) {
  const c = compareStamps(s.stamp, st);
  if (c !== 0) return c > 0;
  return !hasStamp(st);
}

/** The corrections in a movement list, indexed by the identity they replace. */
function indexOf(moves) {
  const exact = new Map();
  const loose = new Map();
  for (const m of moves || []) {
    if (!isRenumber(m)) continue;
    const p = parseRef(m.ref);
    if (!p || !str(m.baleNo)) continue;
    const fromDesign = p.fromDesign || str(m.design);
    // A row that names the same bale on both sides changes nothing.
    if (looseId(fromDesign, p.from) === looseId(m.design, m.baleNo)) continue;
    const step = {
      design: str(m.design), baleNo: str(m.baleNo), container: str(m.container),
      fromDesign, from: p.from, stamp: stampOf(m.timestamp, m.rowIndex),
    };
    const k = idKey(fromDesign, p.from, m.container);
    if (!exact.has(k)) exact.set(k, []);
    exact.get(k).push(step);
    const lk = looseId(fromDesign, p.from);
    if (!loose.has(lk)) loose.set(lk, []);
    loose.get(lk).push(step);
  }
  const byStamp = (a, b) => compareStamps(a.stamp, b.stamp);
  for (const list of exact.values()) list.sort(byStamp);
  for (const list of loose.values()) list.sort(byStamp);
  return { exact, loose, size: exact.size };
}

/**
 * The corrections of one identity. When the container is blank on one side
 * only (legacy rows written before the container backfill), the corrections
 * of that design and number are taken when they all belong to ONE container;
 * two containers are two bales and nothing is guessed.
 */
function stepsFor(idx, id) {
  const hit = idx.exact.get(idKey(id.design, id.baleNo, id.container));
  if (hit) return hit;
  const all = idx.loose.get(looseId(id.design, id.baleNo));
  if (!all) return null;
  const blank = !str(id.container);
  const list = all.filter((s) => (blank ? true : !s.container));
  if (!list.length) return null;
  const containers = new Set(list.map((s) => s.container.toUpperCase()));
  return containers.size === 1 ? list : null;
}

/**
 * Build the lookup from the movement rows.
 *
 * @param {Array<object>} moves  baleMovementsRepository rows
 * @returns {(m:{design?:string, baleNo?:string, container?:string, timestamp?:string, rowIndex?:number}) =>
 *            {design:string, baleNo:string, container:string}}
 *   the identity TODAY of the bale a row was written about. Rows of a bale
 *   that was never corrected come back unchanged. A correction applies only
 *   to rows written before it, so a chain (A→B, later B→C) is followed, a
 *   number corrected back (A→B, later B→A) ends where it should, and a
 *   number freed and later given to another bale stays with each bale's own
 *   rows.
 */
function resolver(moves) {
  const idx = indexOf(moves);
  const same = (m) => ({ design: str(m && m.design), baleNo: str(m && m.baleNo), container: str(m && m.container) });
  if (!idx.size) return same;
  return function current(m) {
    const out = same(m);
    let st = stampOf(m && m.timestamp, m && m.rowIndex);
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      const list = stepsFor(idx, out);
      if (!list) break;
      const next = list.find((s) => writtenAfter(s, st));
      if (!next) break;
      out.design = next.design;
      out.baleNo = next.baleNo;
      st = next.stamp;
    }
    return out;
  };
}

/**
 * The number a bale carries today, for a number that was written down at
 * some earlier moment (a sale request's items, a decided record).
 *
 * @param {Array<object>} moves
 * @param {{design?:string, baleNo:string, container?:string, at?:string}} was
 *        `at` — ISO time the number was written down; without it every
 *        correction of that number is followed.
 * @returns {{design:string, baleNo:string, container:string, changed:boolean}}
 */
function currentNumber(moves, was = {}) {
  const cur = resolver(moves)({ design: was.design, baleNo: was.baleNo, container: was.container, timestamp: was.at });
  return { ...cur, changed: numKey(cur.baleNo) !== numKey(was.baleNo) };
}

const lower = (v) => str(v).toLowerCase();
const warehouseOf = (state) => {
  const s = str(state);
  const at = s.indexOf('@');
  return at < 0 ? '' : str(s.slice(at + 1));
};
const dayOf = (v) => {
  try { return require('../utils/dates').normDay(v); } catch (_) { return str(v).slice(0, 10); }
};

/**
 * `currentNumber` for a number on a decided SALE record, whose item may not
 * carry its design or container (a Sell Bale / Snap Sale item carries the
 * number and the store only). The bale is found through the sale's own
 * `sale` movement row (same number, same store, same customer, same day);
 * when that names more than one bale, or none and the design is unknown,
 * nothing is guessed and the number comes back unchanged (`ambiguous` says
 * why). Pure: the caller passes the movement rows.
 *
 * @param {Array<object>} moves
 * @param {{packageNo:string, design?:string, arrivalBatch?:string, container?:string, warehouse?:string}} item
 * @param {{design?:string, container?:string, warehouse?:string, customer?:string, salesDate?:string, at?:string}} [ctx]
 * @returns {{baleNo:string, design:string, container:string, changed:boolean, ambiguous:boolean}}
 */
function locate(moves, item = {}, ctx = {}) {
  const baleNo = str(item.packageNo != null ? item.packageNo : item.baleNo);
  const unchanged = (ambiguous = false) => ({
    baleNo, design: str(item.design || ctx.design), container: str(item.arrivalBatch || item.container || ctx.container),
    changed: false, ambiguous,
  });
  const idx = indexOf(moves);
  if (!baleNo || !idx.size) return unchanged();
  // Nothing about this number was ever corrected: nothing to look up.
  const nk = numKey(baleNo);
  const anyStep = [...idx.loose.values()].some((l) => l.some((s) => numKey(s.from) === nk));
  if (!anyStep) return unchanged();

  let design = str(item.design || ctx.design);
  let container = str(item.arrivalBatch || item.container || ctx.container);
  let at = str(ctx.at);
  let row = 0;
  if (!design || !container) {
    const wh = lower(item.warehouse || ctx.warehouse);
    const cust = lower(ctx.customer);
    const day = ctx.salesDate ? dayOf(ctx.salesDate) : '';
    const bale = (moves || []).filter((m) => lower(m.kind) === 'sale'
      && numKey(m.baleNo) === nk
      && (!design || lower(m.design) === lower(design))
      && (!container || lower(m.container) === lower(container))
      && (!wh || lower(warehouseOf(m.fromState)) === wh));
    // The customer and the day narrow it down; a name written another way
    // (an alias) or a day written in another shape must not lose the sale.
    const exact = bale.filter((m) => (!cust || lower(m.ref) === cust) && (!day || dayOf(m.movedOn) === day));
    const sales = exact.length ? exact : bale;
    const ids = new Set(sales.map((m) => `${lower(m.design)}|${lower(m.container)}`));
    if (ids.size === 1) {
      const s = sales[sales.length - 1];
      design = str(s.design);
      container = str(s.container);
      if (!at) { at = str(s.timestamp); row = Number(s.rowIndex) || 0; }
    } else if (ids.size > 1) {
      return unchanged(true);
    } else if (design) {
      // No sale row (written before the movement log): the corrections of
      // this design and number decide, when they are of one container.
      const steps = idx.loose.get(looseId(design, baleNo)) || [];
      const cs = new Set(steps.map((s) => s.container.toUpperCase()));
      if (cs.size !== 1) return unchanged(cs.size > 1);
      container = steps[0].container;
    } else {
      return unchanged(true);
    }
  }
  const cur = resolver(moves)({ design, baleNo, container, timestamp: at, rowIndex: row });
  return { ...cur, changed: numKey(cur.baleNo) !== nk || lower(cur.design) !== lower(design), ambiguous: false };
}

/**
 * `locate`, reading the movement rows itself. For an executor acting on a
 * decided record (the sale revert): pass `ctx.moves` to read once for many
 * items. Never throws: an unreadable log hands the number back unchanged,
 * which is exactly what the caller did before EDB-2.
 *
 * @returns {Promise<{baleNo:string, design:string, container:string, changed:boolean, ambiguous:boolean}>}
 */
async function currentNumberFor(item, ctx = {}) {
  let moves = ctx.moves;
  if (!Array.isArray(moves)) {
    try {
      moves = await require('../repositories/baleMovementsRepository').getAll();
    } catch (e) {
      logger.warn(`baleRenumber.currentNumberFor: movement read failed: ${e.message}`);
      moves = [];
    }
  }
  try {
    return locate(moves, item, ctx);
  } catch (e) {
    logger.warn(`baleRenumber.currentNumberFor: ${e.message}`);
    const baleNo = str(item && item.packageNo);
    return { baleNo, design: str(item && item.design), container: '', changed: false, ambiguous: true };
  }
}

module.exports = {
  KIND, refFor, parseRef, isRenumber, entryFor, record, resolver, currentNumber, locate, currentNumberFor,
  _internals: { numKey, instantOf, compareStamps },
};
