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
 *   (Ref = `was 6061 | 9006` when the same request also changed the design;
 *    `was 6061 [IDUMOTA; Lagos]` names the home stores of a bale in two or
 *    more stores; `was 6061 @ IDUMOTA; Lagos` is a store-scoped correction)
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
/** How far a sale's movement rows may sit from its approval's resolved time. */
const SALE_RUN_WINDOW_MS = 5 * 60 * 1000;

const str = (v) => String(v == null ? '' : v).trim();

/** The distinct store names of a list, in the order first met. */
function distinctStores(stores) {
  const out = [];
  const seen = new Set();
  for (const w of Array.isArray(stores) ? stores : []) {
    const v = str(w);
    if (!v || seen.has(v.toUpperCase())) continue;
    seen.add(v.toUpperCase());
    out.push(v);
  }
  return out;
}

/**
 * The Ref cell of a renumber row. With `stores` (an array) the correction
 * is STORE-SCOPED: another bale with the same design | number | container
 * kept the old number, so only history written in these stores follows the
 * correction — `was 6061 @ IDUMOTA; Lagos` (`was 6061 @ -` with no store).
 *
 * Unscoped, `home` (the stores the corrected bale's rows sit in) is written
 * when it names more than one store — `was 6061 [IDUMOTA; Lagos]`. The
 * bracket list does NOT scope the correction (it reaches every row): it
 * records the bale's home stores, which its single state label cannot.
 * A bale in one store keeps exactly `was 6061`.
 */
function refFor(from, fromDesign, stores, home) {
  const d = str(fromDesign);
  const base = d ? `was ${str(from)} | ${d}` : `was ${str(from)}`;
  if (Array.isArray(stores)) {
    const list = distinctStores(stores);
    return `${base} @ ${list.length ? list.join('; ') : '-'}`;
  }
  const h = distinctStores(home);
  return h.length > 1 ? `${base} [${h.join('; ')}]` : base;
}

/**
 * Read a Ref cell back. Null when it is not a renumber reference. Tolerant
 * of a hand-edited cell: `Was 6061`, `was 6061|9006`, `was 6061 |`,
 * `was 6061 @ IDUMOTA; Lagos`, `was 6061 | 9006 [IDUMOTA; Lagos]`.
 * `scoped` is true when the Ref names stores after `@` (`@ -` names none:
 * the correction then follows no row). `home` is the corrected bale's own
 * stores: the bracket list, else the scoped list, else [] (unknown).
 */
function parseRef(ref) {
  const m = /^was\s+([^\s|@[\]]+)\s*(?:\|\s*([^@[\]]*?))?\s*(?:\[([^\]]*)\])?\s*(?:@\s*(.*))?$/i.exec(str(ref));
  if (!m) return null;
  const scoped = m[4] !== undefined;
  const tail = str(m[4]);
  const stores = scoped && tail !== '-' ? distinctStores(tail.split(/[;,]/)) : [];
  const bracket = m[3] !== undefined ? distinctStores(str(m[3]).split(/[;,]/)) : [];
  const home = bracket.length ? bracket : stores;
  return { from: m[1], fromDesign: str(m[2]), scoped, stores, home };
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
 * @param {boolean} [c.shared]   another bale with the same design | number |
 *        container keeps the old number: the correction is scoped to `stores`
 * @param {Array<string>} [c.stores] the stores the corrected bale's rows sit in —
 *        passed on EVERY correction: unscoped, two or more are written as the
 *        bale's home stores (`was 6061 [IDUMOTA; Lagos]`)
 */
function entryFor(c = {}) {
  const design = str(c.design);
  const scoped = !!c.shared;
  const all = distinctStores(c.stores);
  const stores = scoped ? all : [];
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
    ref: refFor(c.from, changedDesign ? fromDesign : '', scoped ? stores : undefined, scoped ? undefined : all),
    user: str(c.user) || 'system',
    // The old number's `Current` flag comes down with this append: the bale
    // has ONE current row, and it is this one. Store-scoped: only the rows
    // in these stores (another bale keeps the old number elsewhere).
    supersedes: {
      design: changedDesign ? fromDesign : design, baleNo: str(c.from), container: str(c.container),
      ...(scoped ? { stores } : {}),
    },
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
    // An out-of-range part is never rolled over into another day.
    const plain = utc(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0),
      +String(m[7] || '0').slice(0, 3).padEnd(3, '0'));
    if (m[8]) return Number.isFinite(plain) ? Date.parse(s.replace(' ', 'T')) : NaN;
    return plain;
  }
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (m) return utc(+m[3], +m[2], +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), 0);
  if (/^\d+(\.\d+)?$/.test(s)) return (Number(s) - 25569) * 86400000;
  return Date.parse(s);
}

/**
 * Date.UTC for a month counted from 1, or NaN when a part is out of range
 * (`31/02/2026`, a month-first `12/25/2026`, `25:00`): an unreadable time
 * leaves the order to the sheet row, never to a rolled-over date.
 */
function utc(y, mo, d, h, mi, sec, ms) {
  if (!(mo >= 1 && mo <= 12)) return NaN;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (!(d >= 1 && d <= days) || h > 23 || mi > 59 || sec > 59) return NaN;
  return Date.UTC(y, mo - 1, d, h, mi, sec, ms);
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

/**
 * The corrections in a movement list, indexed by the identity they replace.
 * `seen` keeps, per design | number, every non-blank container a row of the
 * log names (a correction's old identity included), with the row's stamp:
 * the evidence that two bales share a design and a number.
 */
function indexOf(moves) {
  const exact = new Map();
  const loose = new Map();
  const seen = new Map();
  const see = (design, baleNo, container, stamp) => {
    const c = str(container).toUpperCase();
    if (!c || !str(baleNo)) return;
    const lk = looseId(design, baleNo);
    if (!seen.has(lk)) seen.set(lk, []);
    seen.get(lk).push({ c, stamp });
  };
  for (const m of moves || []) {
    if (!m) continue;
    see(m.design, m.baleNo, m.container, stampOf(m.timestamp, m.rowIndex));
    if (!isRenumber(m)) continue;
    const p = parseRef(m.ref);
    if (!p || !str(m.baleNo)) continue;
    const fromDesign = p.fromDesign || str(m.design);
    see(fromDesign, p.from, m.container, stampOf(m.timestamp, m.rowIndex));
    // A row that names the same bale on both sides changes nothing.
    if (looseId(fromDesign, p.from) === looseId(m.design, m.baleNo)) continue;
    const step = {
      design: str(m.design), baleNo: str(m.baleNo), container: str(m.container),
      fromDesign, from: p.from, stamp: stampOf(m.timestamp, m.rowIndex),
      // Store-scoped (another bale kept the old number): the stores, upper-cased.
      scoped: !!p.scoped, stores: p.stores.map((w) => w.toUpperCase()),
      // The corrected bale's own stores: the Ref's list (`[…]` or the scoped
      // `@ …`), else the store its FromState / ToState names (review 3,
      // finding 3). Empty = unknown.
      home: p.home.length ? p.home.map((w) => w.toUpperCase()) : storesOfRow(m),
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
  return { exact, loose, seen, size: exact.size };
}

/**
 * The corrections of one identity. When the container is blank on one side
 * only (legacy rows written before the container backfill), the corrections
 * of that design and number are taken when they all belong to ONE container
 * and the log shows no bale of that design and number in another container;
 * two containers are two bales and nothing is guessed.
 *
 *   - a row WITH a container C follows a correction written with none only
 *     when every container the log names for that design and number is C,
 *     and no row naming a container was written before the correction (the
 *     corrected bale had no container then: such a row is another bale's);
 *   - a row with NO container follows the corrections of one container C
 *     only when the log names no other container for that design and number
 *     — a container first named AFTER the earliest correction excepted, and
 *     only for a row in one of the corrected bale's own stores (`rowStores`).
 */
function stepsFor(idx, id, rowStores = []) {
  const hit = idx.exact.get(idKey(id.design, id.baleNo, id.container));
  if (hit) return hit;
  const lk = looseId(id.design, id.baleNo);
  const all = idx.loose.get(lk);
  if (!all) return null;
  const seen = idx.seen.get(lk) || [];
  const C = str(id.container).toUpperCase();
  if (!C) {
    const containers = new Set(all.map((s) => s.container.toUpperCase()));
    if (containers.size !== 1) return null;
    const only = [...containers][0];
    // A container first seen AFTER the earliest correction does not make a
    // row in the corrected bale's OWN store ambiguous: a bale that came later
    // under the freed number (review 2, finding 10). In any other store the
    // later container may be an older bale whose first container-bearing row
    // came late (intake writes no row — review 3, finding 3): the strict rule
    // stands there. A correction whose home stores are not known (its Ref
    // names none and its state label no store) excuses as before: the
    // strict rule needs to know the home. `all` is sorted by stamp.
    const first = all[0].stamp;
    const unknown = all.some((s) => !(s.home || []).length);
    const home = new Set(all.flatMap((s) => s.home || []));
    const own = unknown || (rowStores || []).some((w) => home.has(w));
    return seen.every((x) => x.c === only || (own && compareStamps(x.stamp, first) > 0)) ? all : null;
  }
  if (!seen.every((x) => x.c === C)) return null;
  const list = all.filter((s) => !s.container
    && !seen.some((x) => compareStamps(x.stamp, s.stamp) < 0));
  return list.length ? list : null;
}

/** The stores a movement row (or a looked-up number) sits in, upper-cased. */
function storesOfRow(m) {
  if (!m) return [];
  return [warehouseOf(m.fromState), warehouseOf(m.toState), str(m.warehouse)]
    .filter(Boolean).map((w) => w.toUpperCase());
}

/**
 * Does correction `s` reach a row in these stores? An unscoped correction
 * reaches every row; a store-scoped one only a row known to sit in one of
 * its stores (a row whose store is unknown is never guessed into it).
 */
const reaches = (s, rowStores) => !s.scoped || rowStores.some((w) => s.stores.includes(w));

/**
 * Build the lookup from the movement rows.
 *
 * @param {Array<object>} moves  baleMovementsRepository rows
 * @returns {(m:{design?:string, baleNo?:string, container?:string, timestamp?:string, rowIndex?:number,
 *            fromState?:string, toState?:string, warehouse?:string}) =>
 *            {design:string, baleNo:string, container:string}}
 *   the identity TODAY of the bale a row was written about. Rows of a bale
 *   that was never corrected come back unchanged. A correction applies only
 *   to rows written before it, so a chain (A→B, later B→C) is followed, a
 *   number corrected back (A→B, later B→A) ends where it should, and a
 *   number freed and later given to another bale stays with each bale's own
 *   rows. A store-scoped correction (`was 6061 @ IDUMOTA`) reaches only rows
 *   whose FromState / ToState (or `warehouse`) names one of its stores.
 */
function resolver(moves) {
  const idx = indexOf(moves);
  const same = (m) => ({ design: str(m && m.design), baleNo: str(m && m.baleNo), container: str(m && m.container) });
  if (!idx.size) return same;
  return function current(m) {
    const out = same(m);
    const rowStores = storesOfRow(m);
    let st = stampOf(m && m.timestamp, m && m.rowIndex);
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      const list = stepsFor(idx, out, rowStores);
      if (!list) break;
      const next = list.find((s) => reaches(s, rowStores) && writtenAfter(s, st));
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
 * @param {{design?:string, baleNo:string, container?:string, at?:string, warehouse?:string}} was
 *        `at` — ISO time the number was written down; without it every
 *        correction of that number is followed. `warehouse` — the store it
 *        was written in (a store-scoped correction needs it).
 * @returns {{design:string, baleNo:string, container:string, changed:boolean}}
 */
function currentNumber(moves, was = {}) {
  const cur = resolver(moves)({
    design: was.design, baleNo: was.baleNo, container: was.container, timestamp: was.at, warehouse: was.warehouse,
  });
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
 * `ctx.customerNames` — every registered spelling of the sale's customer.
 * When given, a sale row of another customer (or another day, when the
 * day is known) is never taken for this sale. With `ctx.customer` alone the
 * name cannot tell an alias from another buyer, so the rows of the number
 * in that store are still read when none names the customer.
 *
 * `touched` — some correction on record replaced this number (any design,
 * any container, any store): the caller then checks the goods before it
 * acts on either number.
 *
 * `ambiguity: 'sales'` (with `bales`, the count) — several bales of this
 * number were sold to this customer in this store that day, and the sale's
 * own approval time (`ctx.at`) does not single one out: the caller must not
 * pick between them.
 *
 * `ambiguity: 'run'` (with `identities`: [{design, baleNo, container, day, thans}],
 * each bale under the number it carries TODAY) — several bales of this
 * number fit, and ONE run inside the sale's window sold them all (one
 * timestamp): every one of them is this sale's own goods.
 *
 * @param {Array<object>} moves
 * @param {{packageNo:string, design?:string, arrivalBatch?:string, container?:string, warehouse?:string}} item
 * @param {{design?:string, container?:string, warehouse?:string, customer?:string, customerNames?:Array<string>,
 *          salesDate?:string, at?:string}} [ctx]
 * @returns {{baleNo:string, design:string, container:string, changed:boolean, ambiguous:boolean, touched:boolean,
 *            ambiguity?:string, bales?:number}}
 */
function locate(moves, item = {}, ctx = {}) {
  const baleNo = str(item.packageNo != null ? item.packageNo : item.baleNo);
  let touched = false;
  const unchanged = (ambiguous = false, why = '', extra = {}) => ({
    baleNo, design: str(item.design || ctx.design), container: str(item.arrivalBatch || item.container || ctx.container),
    changed: false, ambiguous, touched, ...(why ? { ambiguity: why, ...extra } : {}),
  });
  const idx = indexOf(moves);
  if (!baleNo || !idx.size) return unchanged();
  // Nothing about this number was ever corrected: nothing to look up.
  const nk = numKey(baleNo);
  touched = [...idx.loose.values()].some((l) => l.some((s) => numKey(s.from) === nk));
  if (!touched) return unchanged();

  let design = str(item.design || ctx.design);
  let container = str(item.arrivalBatch || item.container || ctx.container);
  let at = str(ctx.at);
  let row = 0;
  const whName = str(item.warehouse || ctx.warehouse);
  let where = { warehouse: whName };
  if (!design || !container) {
    const wh = lower(whName);
    const names = new Set((Array.isArray(ctx.customerNames) ? ctx.customerNames : []).map(lower).filter(Boolean));
    const strict = names.size > 0;
    if (lower(ctx.customer)) names.add(lower(ctx.customer));
    const day = ctx.salesDate ? dayOf(ctx.salesDate) : '';
    const bale = (moves || []).filter((m) => lower(m.kind) === 'sale'
      && numKey(m.baleNo) === nk
      && (!design || lower(m.design) === lower(design))
      && (!container || lower(m.container) === lower(container))
      && (!wh || lower(warehouseOf(m.fromState)) === wh));
    // The customer and the day narrow it down. With every spelling of the
    // customer known, a row of another customer or day is not this sale;
    // with one name only, an alias or a day in another shape must not lose
    // the sale.
    const exact = bale.filter((m) => (!names.size || names.has(lower(m.ref))) && (!day || dayOf(m.movedOn) === day));
    let sales = exact.length || strict ? exact : bale;
    const idOf = (m) => `${lower(m.design)}|${lower(m.container)}`;
    let ids = new Set(sales.map(idOf));
    if (ids.size > 1) {
      // Review 3, finding 2 — several bales of this number fit the sale. The
      // executor writes a sale's movement rows during its own approval run,
      // and `ctx.at` is that run's resolved time: keep the rows written
      // within a few minutes of it. Still more than one: nothing is guessed.
      const t = instantOf(ctx.at);
      const near = Number.isFinite(t) ? sales.filter((m) => Math.abs(instantOf(m.timestamp) - t) <= SALE_RUN_WINDOW_MS) : [];
      const nearIds = new Set(near.map(idOf));
      if (nearIds.size > 1) {
        // Review 4, finding C — every fitting row inside the window was
        // written by ONE run (one append batch shares one timestamp): that
        // run sold all those bales, so each is this sale's own goods. Each
        // comes back under the number it carries today, with the run's day.
        const stamps = new Set(near.map((m) => instantOf(m.timestamp)));
        const one = [...stamps][0];
        if (stamps.size === 1 && Number.isFinite(one)) {
          const cur = resolver(moves);
          const identities = [...nearIds].map((id) => {
            const own = near.filter((m) => idOf(m) === id);
            const s = own[own.length - 1];
            const now = cur(s);
            // `thans` — how many thans of this bale THIS run sold (its own
            // movement rows' count): the revert takes the bale only when
            // exactly that many are sold to the customer that day.
            const thans = own.reduce((n, m) => n + (Number(m.thans) || 0), 0);
            return { design: now.design, baleNo: now.baleNo, container: now.container, day: dayOf(s.movedOn), thans };
          });
          return { ...unchanged(true, 'run', { bales: nearIds.size }), identities };
        }
      }
      if (nearIds.size !== 1) return unchanged(true, 'sales', { bales: ids.size });
      sales = near;
      ids = nearIds;
    }
    if (ids.size === 1) {
      const s = sales[sales.length - 1];
      design = str(s.design);
      container = str(s.container);
      where = { fromState: s.fromState, toState: s.toState, warehouse: whName };
      if (!at) { at = str(s.timestamp); row = Number(s.rowIndex) || 0; }
    } else if (design) {
      // No sale row (written before the movement log): the corrections of
      // this design and number decide, when they are of one container and
      // the log shows no bale of this design and number in another one.
      const steps = stepsFor(idx, { design, baleNo, container: '' }, wh ? [wh.toUpperCase()] : []);
      if (!steps) {
        const cs = new Set((idx.loose.get(looseId(design, baleNo)) || []).map((st) => st.container.toUpperCase()));
        return unchanged(cs.size > 0);
      }
      container = steps[0].container;
    } else {
      return unchanged(true);
    }
  }
  const cur = resolver(moves)({ design, baleNo, container, timestamp: at, rowIndex: row, ...where });
  return { ...cur, changed: numKey(cur.baleNo) !== nk || lower(cur.design) !== lower(design), ambiguous: false, touched };
}

/**
 * Every number a correction on record moved this number to, each followed to
 * the number that bale carries today, in the order of the log. For a sale
 * whose bale `locate` cannot single out (written before the movement log,
 * no design): the caller checks each against the goods sold to the sale's
 * own customer. A store-scoped correction counts only for an item of one
 * of its stores; a design on the item narrows it to that design.
 *
 * @param {Array<object>} moves
 * @param {{packageNo:string, design?:string, warehouse?:string}} item
 * @returns {Array<string>}
 */
function successors(moves, item = {}) {
  const nk = numKey(item.packageNo != null ? item.packageNo : item.baleNo);
  if (!nk) return [];
  const design = str(item.design).toUpperCase();
  const wh = str(item.warehouse).toUpperCase();
  const cur = resolver(moves);
  const out = [];
  for (const m of moves || []) {
    if (!isRenumber(m)) continue;
    const p = parseRef(m.ref);
    if (!p || numKey(p.from) !== nk || !str(m.baleNo)) continue;
    if (design && (p.fromDesign || str(m.design)).toUpperCase() !== design) continue;
    if (p.scoped && !(wh && p.stores.some((w) => w.toUpperCase() === wh))) continue;
    const now = cur(m).baleNo || str(m.baleNo);
    if (numKey(now) !== nk && !out.includes(now)) out.push(now);
  }
  return out;
}

/**
 * `locate`, reading the movement rows itself. For an executor acting on a
 * decided record (the sale revert): pass `ctx.moves` to read once for many
 * items. Never throws: an unreadable log hands the number back unchanged,
 * which is exactly what the caller did before EDB-2.
 *
 * @returns {Promise<{baleNo:string, design:string, container:string, changed:boolean, ambiguous:boolean, touched:boolean}>}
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
    return { baleNo, design: str(item && item.design), container: '', changed: false, ambiguous: true, touched: true };
  }
}

module.exports = {
  KIND, refFor, parseRef, isRenumber, entryFor, record, resolver, currentNumber, locate, currentNumberFor, successors,
  _internals: { numKey, instantOf, compareStamps, stepsFor, indexOf },
};
