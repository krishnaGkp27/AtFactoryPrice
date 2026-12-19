'use strict';

/**
 * TRF-26 — a transfer carries COMPLETE BALES (`B`) and LOOSE THANS (`t`).
 * Spec: specs/TRF-26_BALES_AND_LOOSE_THANS.md (section 5b).
 *
 * The one place that knows the new fields a transfer row may carry
 * (`unitMode`, line `thans` / `looseFrom` / `shadeName`, `openedBales`,
 * `units`, `dispatched[i].thans` …) and the `t#<i>` receipt token. A row
 * with none of them (a legacy row) reads exactly as before through every
 * function here.
 *
 * Pure: no I/O, writes nothing (it is not a stock writer). Helpers from
 * other modules are required lazily, so the scripts that load
 * transferGhosts do not pull the stock services in.
 *
 *   complete bale  every than of the bale (every status, the whole sheet)
 *                  is `available` in that one store. Judged on the WHOLE bale
 *                  (design + number + container), never on one shade of it.
 *   loose than     an available than at the store whose bale is not complete
 *                  there. A loose than is moved by its row id only.
 */

const { isNoShade, sameShade, shadeLabel } = require('../utils/shadeWords');

const AVAILABLE = 'available';
const LEGACY_UID = /^BAL-LEGACY-/i;

const str = (v) => String(v == null ? '' : v).trim();
const upper = (v) => str(v).toUpperCase();
const lower = (v) => str(v).toLowerCase();
const statusOf = (r) => lower(r && r.status) || AVAILABLE;
const intOf = (v) => Math.max(0, parseInt(v, 10) || 0);

function numKey(v) {
  return require('./stockImportService').baleKey(v);
}

function formatCounts(c, empty = '') {
  return require('./unitDisplayService').formatCounts({ bales: c && c.bales, thans: c && c.thans, empty });
}

/* ── the bale key ──────────────────────────────────────────────────────── */

/**
 * THE bale key of this build: `UPPER(design) | baleKey(number) | UPPER(container)`.
 * `0746` and `746` are one bale. Takes a stock row or `{design, n, c}`.
 * @param {object} x
 * @returns {string}
 */
function bKey(x) {
  const o = x || {};
  const design = o.design;
  const n = o.n !== undefined ? o.n : o.packageNo;
  const c = o.c !== undefined ? o.c : o.arrivalBatch;
  return `${upper(design)}|${numKey(str(n))}|${upper(c)}`;
}

/* ── the receipt token ─────────────────────────────────────────────────── */

/** The receipt unit of the loose thans of dispatched line `i`: `t#<i>`. */
const looseToken = (i) => `t#${i}`;
/** Is this a loose-than token (never a printed bale number)? */
const isLooseToken = (u) => /^t#\d+$/i.test(str(u));
/** The dispatched-line index of a token, else -1. */
const tokenIndex = (u) => (isLooseToken(u) ? parseInt(str(u).slice(2), 10) : -1);
/** The printed numbers of a unit list: tokens left out (TRF-26: a token never reaches a number comparison). */
const numbersOnly = (units) => (units || []).map(str).filter((u) => u && !isLooseToken(u));

/* ── the holding of a store ────────────────────────────────────────────── */

/**
 * TRF-26 (review, B6) — how many times the whole-sheet roster was built; a
 * test reads it to hold every screen to a fixed number of builds.
 */
const _stats = { rosterBuilds: 0 };

/** Rows of the whole sheet with a bale number, by bale key. */
function rosterOf(allRows) {
  _stats.rosterBuilds += 1;
  const roster = new Map();
  for (const r of allRows || []) {
    if (!r || !str(r.packageNo)) continue;
    const k = bKey(r);
    if (!roster.has(k)) roster.set(k, []);
    roster.get(k).push(r);
  }
  return roster;
}

/** Is the bale of this key complete in `store` (every row available there)? */
function completeIn(roster, key, store) {
  const rows = roster.get(key) || [];
  return rows.length > 0 && rows.every((r) => statusOf(r) === AVAILABLE && lower(r.warehouse) === lower(store));
}

/**
 * Is the bale of this key complete in `store` on this read (every row of the
 * key, any status, `available` there)? For the write's own check (F3).
 * @param {Array<object>} allRows
 * @param {string} key
 * @param {string} store
 */
function completeOn(allRows, key, store, roster = null) {
  // Review B6 — a caller that checks many keys on one read passes the roster
  // it built once (rosterOf), never a rebuild per key.
  return completeIn(roster || rosterOf(allRows), key, store);
}

/**
 * What a store holds of a design (and, when given, one shade of it).
 * @param {Array<object>} allRows EVERY Inventory row, every status
 * @param {string} store
 * @param {string} design
 * @param {string} [shade] undefined = every shade
 * @returns {{complete:Array<{n:string,c:string,key:string,uids:string[],thans:number,shades:string[],mixed:boolean}>,
 *   opened:Array<{n:string,c:string,key:string,rows:Array<{r:number,u:string,th:string,y:number}>}>,
 *   loose:Array<object>, unnumbered:number, counts:{bales:number,thans:number}}}
 */
function holdingOf(allRows, store, design, shade, opts = {}) {
  // Review B6 — `opts.roster`: the roster of the WHOLE sheet, built once by a
  // caller that asks for many designs or lines; `allRows` may then be any
  // subset holding the rows of this design (completeness is read on the roster).
  const roster = opts.roster || rosterOf(allRows);
  const wantShade = shade !== undefined;
  const complete = new Map();
  const opened = new Map();
  const loose = [];
  let unnumbered = 0;
  for (const r of allRows || []) {
    if (!r || statusOf(r) !== AVAILABLE || lower(r.warehouse) !== lower(store)) continue;
    if (upper(r.design) !== upper(design)) continue;
    if (!str(r.packageNo)) {
      if (!wantShade || sameShade(r.shade, shade)) unnumbered += 1;
      continue;
    }
    const key = bKey(r);
    if (completeIn(roster, key, store)) {
      if (complete.has(key)) continue;
      const rows = roster.get(key);
      if (wantShade && !rows.some((x) => sameShade(x.shade, shade))) continue;
      const shades = [...new Set(rows.map((x) => (isNoShade(x.shade) ? '' : str(x.shade))))];
      complete.set(key, {
        n: str(r.packageNo), c: str(r.arrivalBatch), key,
        uids: rows.map((x) => str(x.baleUid)), thans: rows.length, shades,
        mixed: wantShade ? rows.some((x) => !sameShade(x.shade, shade)) : shades.length > 1,
      });
      continue;
    }
    if (wantShade && !sameShade(r.shade, shade)) continue;
    loose.push(r);
    if (!opened.has(key)) opened.set(key, { n: str(r.packageNo), c: str(r.arrivalBatch), key, rows: [] });
    opened.get(key).rows.push({ r: r.rowIndex, u: str(r.baleUid), th: str(r.thanNo), y: Number(r.yards) || 0 });
  }
  return {
    complete: [...complete.values()],
    opened: [...opened.values()],
    loose,
    unnumbered,
    counts: { bales: complete.size, thans: loose.length },
  };
}

/** The chip figures of every design a store holds: `[{design, bales, thans, unnumbered}]`. */
function designHoldings(allRows, store) {
  // Review B6 — one roster and one pass for every design (it was one roster
  // per design: seconds on a large sheet, on every draw of the list).
  const roster = rosterOf(allRows);
  const designs = new Map();
  for (const r of allRows || []) {
    if (!r || statusOf(r) !== AVAILABLE || lower(r.warehouse) !== lower(store) || !str(r.design)) continue;
    const k = upper(r.design);
    if (!designs.has(k)) designs.set(k, { design: str(r.design), rows: [] });
    designs.get(k).rows.push(r);
  }
  return [...designs.values()].map(({ design, rows }) => {
    const h = holdingOf(rows, store, design, undefined, { roster });
    return { design, bales: h.counts.bales, thans: h.counts.thans, unnumbered: h.unnumbered };
  });
}

/** The chip figures of every shade of one design in a store: `[{shade, bales, thans, unnumbered}]`. */
function shadeHoldings(allRows, store, design) {
  // Review B6 — one roster for every shade, over this design's rows only.
  const roster = rosterOf(allRows);
  const shades = new Map();
  const mine = [];
  for (const r of allRows || []) {
    if (!r || statusOf(r) !== AVAILABLE || lower(r.warehouse) !== lower(store)) continue;
    if (upper(r.design) !== upper(design)) continue;
    mine.push(r);
    const k = isNoShade(r.shade) ? '' : lower(r.shade);
    if (!shades.has(k)) shades.set(k, isNoShade(r.shade) ? '' : str(r.shade));
  }
  return [...shades.values()].map((shade) => {
    const h = holdingOf(mine, store, design, shade, { roster });
    return { shade, bales: h.counts.bales, thans: h.counts.thans, unnumbered: h.unnumbered };
  });
}

/* ── a Supply Request cart, read as a transfer ─────────────────────────── */

/**
 * What ONE Supply Request cart line is as a transfer line (spec 3.1, 5d).
 * A supply cart counts PACKAGES (bale numbers, an opened bale as one); `h` is
 * the store's holding of that design and shade ({@link holdingOf}), and
 * P = its complete bales + its opened bales.
 *
 *   qty = P          → everything: all complete bales and all loose thans;
 *   qty ≤ complete   → complete bales only;
 *   anything else    → `ask`: chosen on the quantity screen, never guessed;
 *   nothing held     → `gone`, or `bare` when the only rows there carry no
 *                      bale number (a transfer does not offer those, 5j).
 *
 * THE one reading: the transfer's cart door and the cart's own preview of
 * the transfer both go through it, so the two cannot say different things.
 * @param {object} h a {@link holdingOf} result
 * @param {number|string} qty the cart's package count
 * @returns {{kind:'read'|'ask'|'gone'|'bare', qty:number, thans:number}}
 */
function cartLineRead(h, qty) {
  const n = intOf(qty);
  const B = intOf(h && h.counts && h.counts.bales);
  const T = intOf(h && h.counts && h.counts.thans);
  const P = B + ((h && h.opened) || []).length;
  if (B + T <= 0) return { kind: h && h.unnumbered > 0 ? 'bare' : 'gone', qty: 0, thans: 0 };
  if (n === P) return { kind: 'read', qty: B, thans: T };
  if (n <= B) return { kind: 'read', qty: n, thans: 0 };
  return { kind: 'ask', qty: n, thans: 0 };
}

/**
 * A whole Supply Request cart read as a transfer. Lines keep the cart's
 * order; a line with no design or no quantity is passed over (as the door
 * passes it over).
 *
 * Two things a cart can hold that one reading per line would get wrong:
 *
 *  - ONE shade written two ways. The Supply Request keeps `3` and `3 `, or
 *    `Black` and `BLACK`, as two shades (two chips, two cart lines); to a
 *    transfer they are one shade (`sameShade`, as {@link holdingOf} reads
 *    it). Read apart, each line would be read against the whole holding and
 *    the store's goods would ride twice. They are added up first: the first
 *    line keeps its place, its spelling and its colour name.
 *
 *  - A CONTAINER VIEW (`opts.view`: the rows of the container the Supply
 *    Request was filtered to). The cart then counted the packages of that
 *    container only, while a transfer is read on the whole store: `All (3)`
 *    of a container holding 2 complete bales and an opened one must not turn
 *    into 3 complete bales because another container holds more. A line is
 *    read only when the view and the whole store read it THE SAME; when they
 *    differ it is asked, never guessed.
 *
 * `plain` = every line is read as complete bales only: the transfer counts
 * exactly what the cart counts, and the cart has nothing more to say.
 * `packages` = the packages of the lines that will be asked.
 * @param {Array<object>} allRows the whole stock sheet
 * @param {string} store the cart's store
 * @param {Array<{design:string, shade:string, qty:number, shadeName?:string}>} cart
 * @param {{roster?:Map, view?:Array<object>}} [opts] `roster` of the WHOLE sheet
 * @returns {{lines:Array<{design:string, shade:string, shadeName:string, asked:number,
 *   kind:string, qty:number, thans:number}>, total:{bales:number, thans:number},
 *   asks:number, packages:number, out:number, plain:boolean}}
 */
function cartRead(allRows, store, cart, opts = {}) {
  const roster = opts.roster || rosterOf(allRows);
  const view = Array.isArray(opts.view) ? opts.view : null;
  const merged = [];
  for (const c of cart || []) {
    const asked = intOf(c && c.qty);
    if (!c || !c.design || asked <= 0) continue;
    const shade = isNoShade(c.shade) ? '' : c.shade;
    const name = String(c.shadeName || '').trim();
    const same = merged.find((m) => upper(m.design) === upper(c.design) && sameShade(m.shade, shade));
    if (same) {
      same.asked += asked;
      if (!same.shadeName && name) same.shadeName = name;
      continue;
    }
    merged.push({ design: c.design, shade, shadeName: name, asked });
  }
  const lines = [];
  const total = { bales: 0, thans: 0 };
  let asks = 0;
  let packages = 0;
  let out = 0;
  for (const m of merged) {
    let r = cartLineRead(holdingOf(allRows, store, m.design, m.shade, { roster }), m.asked);
    if (view && (r.kind === 'read' || r.kind === 'ask')) {
      const v = cartLineRead(holdingOf(view, store, m.design, m.shade, { roster }), m.asked);
      if (v.kind !== r.kind || v.qty !== r.qty || v.thans !== r.thans) r = { kind: 'ask', qty: m.asked, thans: 0 };
    }
    lines.push({ design: m.design, shade: m.shade, shadeName: m.shadeName, asked: m.asked, kind: r.kind, qty: r.qty, thans: r.thans });
    if (r.kind === 'read') { total.bales += r.qty; total.thans += r.thans; }
    else if (r.kind === 'ask') { asks += 1; packages += m.asked; }
    else out += 1;
  }
  return { lines, total, asks, packages, out, plain: lines.length > 0 && asks === 0 && out === 0 && total.thans === 0 };
}

/* ── an order line ─────────────────────────────────────────────────────── */

/**
 * One order line as it is stored. A line with no thans is byte-identical to
 * the line createTransferRequest stored before TRF-26. New keys are written
 * only when set. The caller keeps a line when `design && (qty > 0 || thans > 0)`.
 * @param {object} l
 * @returns {{design:string, shade:string, qty:number, bales?:string[], thans?:number,
 *   looseFrom?:Array<{packageNo:string,thans:number}>, shadeName?:string}}
 */
function normaliseLine(l) {
  const src = l || {};
  // MIX-1 — a no-shade line is stored as the cell itself ('').
  const line = { design: src.design, shade: isNoShade(src.shade) ? '' : src.shade, qty: intOf(src.qty) };
  // TRF-14 — typed pins, capped to the complete bales ordered.
  const req = Array.isArray(src.bales)
    ? [...new Set(src.bales.map((b) => String(b).trim()).filter(Boolean))].slice(0, line.qty)
    : [];
  if (req.length) line.bales = req;
  const thans = intOf(src.thans);
  if (thans > 0) line.thans = thans;
  const from = (Array.isArray(src.looseFrom) ? src.looseFrom : [])
    .map((x) => ({ packageNo: str(x && x.packageNo), thans: intOf(x && x.thans) }))
    .filter((x) => x.packageNo && !isLooseToken(x.packageNo) && x.thans > 0);
  if (from.length) line.looseFrom = from;
  const name = str(src.shadeName);
  if (name) line.shadeName = name;
  return line;
}

/* ── counts and words ──────────────────────────────────────────────────── */

const lineCounts = (l) => ({ bales: intOf(l && l.qty), thans: intOf(l && l.thans) });

/** What the order asks for: `{bales, thans}` over `lines`. */
function requestCounts(aj) {
  const out = { bales: 0, thans: 0 };
  for (const l of (aj && aj.lines) || []) {
    const c = lineCounts(l);
    out.bales += c.bales;
    out.thans += c.thans;
  }
  return out;
}

/** The dispatched lines: the logged load, else the package waiting for an admin. */
function dispatchedOf(aj) {
  const a = aj || {};
  if (Array.isArray(a.dispatched)) return a.dispatched;
  if (a.pendingDispatch && Array.isArray(a.pendingDispatch.dispatched)) return a.pendingDispatch.dispatched;
  return [];
}

/** What the load carries: `{bales, thans, baleThans}`. */
function loadCounts(aj) {
  const out = { bales: 0, thans: 0, baleThans: 0 };
  for (const d of dispatchedOf(aj)) {
    out.bales += intOf(d && d.sent);
    out.thans += intOf(d && d.thans);
    out.baleThans += intOf(d && d.baleThans);
  }
  return out;
}

/** Does the order or the load carry loose thans? A legacy row never does. */
function carriesLoose(aj) {
  const a = aj || {};
  if ((a.lines || []).some((l) => intOf(l && l.thans) > 0)) return true;
  if (Array.isArray(a.dispatched) && a.dispatched.some((d) => intOf(d && d.thans) > 0)) return true;
  const pd = a.pendingDispatch;
  return !!(pd && Array.isArray(pd.dispatched) && pd.dispatched.some((d) => intOf(d && d.thans) > 0));
}

/**
 * TRF-26 (review, B1) — is some line of the load (logged, or the package
 * waiting for an admin) MORE than its order? Option A (D4) lets the warehouse
 * person load beyond the order; before TRF-26 a load never could.
 */
function loadOverOrder(aj) {
  return dispatchedOf(aj).some((d) => isBtLine(d)
    && (intOf(d.sent) > intOf(d.requested) || intOf(d.thans) > intOf(d.reqThans)));
}

/**
 * TRF-26 (review, B1) — THE rule for every card that prints a logged load:
 * it is drawn in B + t with its difference from the order in words when it
 * carries loose thans OR some line went beyond its order. Only a load with no
 * loose thans that is at most its order keeps today's words (section 6).
 */
function loadInBt(aj) {
  return carriesLoose(aj) || loadOverOrder(aj);
}

/**
 * TRF-26 (last check, R1) — THE rule for what a dispatch WRITES: an ORDINARY
 * load (the order carries no loose thans, the load carries none, and no line
 * went beyond its order) keeps exactly the record a legacy dispatch writes,
 * so everything after it runs today's code. `dispatched` = the load about to
 * be recorded (else the row's own). The negation of loadInBt, in one place.
 */
function ordinaryLoad(aj, dispatched) {
  const a = { ...(aj || {}) };
  if (Array.isArray(dispatched)) { a.dispatched = dispatched; a.pendingDispatch = null; }
  return !loadInBt(a);
}

/** TRF-26 (last check, R1) — a dispatched line in the shape the legacy dispatch writes. */
function legacyDispatched(ds) {
  return (ds || []).map((d) => ({ design: d.design, shade: d.shade, requested: d.requested, sent: d.sent, bales: d.bales }));
}

/**
 * TRF-26 (final check) — does every row of each complete bale of a plan carry
 * the very text the record will name the bale by? The legacy receipt and
 * reject find a bale's rows by that text (trimmed, without letter case), so a
 * bale written `0746` on some rows and `746` on others must NOT be recorded
 * the legacy way: its other rows would stay on the road with no warning. Such
 * a load is recorded by its row ids (the units record).
 * @param {{lines:Array<{complete:Array<{n:string, rows:object[]}>}>}} plan
 * @returns {boolean}
 */
function plainSpelling(plan) {
  return ((plan && plan.lines) || []).every((l) => (l.complete || [])
    .every((b) => (b.rows || []).every((r) => lower(r.packageNo) === lower(b.n))));
}

/**
 * TRF-26 (last check, R1) — the v2 picks of an ordinary load, stored as
 * compactly as they can be: a line's bale numbers once, its container once
 * (`{n:['8801','8802'], c:'Dec26'}`; containers that differ ride a parallel
 * list). resolvePicks reads both forms.
 */
function compactPicks(picks) {
  return {
    v: 2,
    lines: (picks && Array.isArray(picks.lines) ? picks.lines : []).map((l) => {
      const b = Array.isArray(l && l.b) ? l.b : [];
      if (!b.length) return {};
      const cs = b.map((x) => str(x && x.c));
      return { n: b.map((x) => str(x && x.n)), c: cs.every((c) => c === cs[0]) ? cs[0] : cs };
    }),
  };
}

/** The complete-bale picks of one stored line, in either form. */
function bPicksOf(pl) {
  if (Array.isArray(pl && pl.b)) return pl.b;
  if (!Array.isArray(pl && pl.n)) return [];
  return pl.n.map((n, k) => ({ n, c: Array.isArray(pl.c) ? pl.c[k] : pl.c }));
}

/** `2B + 6t`, `3t`, `2B` (empty → `opts.empty`). */
const qtyText = (counts, { empty = '' } = {}) => formatCounts(counts, empty);

/** The quantity of one line: `· 2B + 6t` when it carries thans, else `×3` (today's words). */
function lineQtyText(l) {
  if (intOf(l && l.thans) > 0) return `· ${qtyText(lineCounts(l))}`;
  return `×${intOf(l && l.qty)}`;
}

/** The shade of a line: `3 - Gray` when the catalogue name is stored, else `Shade 3` / `Mixed`. */
function shadeText(l) {
  const s = str(l && l.shade);
  const name = str(l && l.shadeName);
  if (s && name && !isNoShade(s)) return require('../utils/shadeButtons').formatShadeRef(s, name);
  return shadeLabel(l && l.shade);
}

/** Is this a dispatched line of the TRF-26 shape? */
const isBtLine = (d) => !!d && (d.thans !== undefined || d.reqThans !== undefined);

/** `⚠️ ordered 2B + 6t` when one dispatched line's load differs from its order; '' otherwise and for a legacy line. */
function diffWords(d) {
  if (!isBtLine(d)) return '';
  const sentB = intOf(d.sent);
  const reqB = intOf(d.requested);
  if (sentB === reqB && intOf(d.thans) === intOf(d.reqThans)) return '';
  return `⚠️ ordered ${qtyText({ bales: reqB, thans: intOf(d.reqThans) }, { empty: '0B' })}`;
}

/**
 * One line for the whole load when it differs from the order; '' otherwise.
 * TRF-26 (review, A2) — `opts.verb` 'logged' while a package waits for an
 * admin: nothing has been sent yet.
 */
function loadDiffLine(aj, opts = {}) {
  if (!aj || !aj.differs) return '';
  const verb = opts.verb === 'logged' ? 'logged' : 'sent';
  return `⚠️ The load differs from the order: ${verb} ${qtyText(loadCounts(aj), { empty: '0B' })} of ${qtyText(requestCounts(aj), { empty: '0B' })} ordered`;
}

/** `Total thans: 39 (20 in 4 bales + 19 loose)` when the load carries loose thans; '' otherwise. */
function totalLine(aj) {
  const ds = dispatchedOf(aj);
  if (!ds.some((d) => intOf(d && d.thans) > 0)) return '';
  const c = loadCounts(aj);
  const total = c.baleThans + c.thans;
  if (!c.bales) return `Total thans: ${total} (${c.thans} loose)`;
  return `Total thans: ${total} (${c.baleThans} in ${c.bales} bale${c.bales === 1 ? '' : 's'} + ${c.thans} loose)`;
}

/* ── the admin's view switch ───────────────────────────────────────────── */

const VIEWS = Object.freeze(['b', 't', 'n']);
const VIEW_NAMES = { b: 'bales + thans', t: 'in thans', n: 'bale numbers' };
const nextView = (v) => VIEWS[(Math.max(0, VIEWS.indexOf(v)) + 1) % VIEWS.length];
/** The button of the CURRENT view names the NEXT one. */
const viewChip = (v) => `🔁 Show ${VIEW_NAMES[nextView(v)]}`;

function capped(list, cap = Infinity, noun = 'item(s)') {
  const arr = (list || []).map(String);
  if (arr.length <= cap) return arr.join(', ');
  if (cap <= 0) return `${arr.length} ${noun}`;
  return `${arr.slice(0, cap).join(', ')} … (+${arr.length - cap})`;
}

/**
 * One dispatched line in an admin's view: `b` bales + thans · `t` in thans ·
 * `n` with the bale numbers.
 * @returns {string[]}
 */
function adminLines(d, view = 'b', { cap = Infinity, esc = (s) => s, loose = true, mark = null } = {}) {
  const sent = intOf(d && d.sent);
  const thans = intOf(d && d.thans);
  const baleThans = intOf(d && d.baleThans);
  // TRF-26 — `esc` lets a Markdown card escape the shade and the numbers;
  // `mark` dots a number a reconcile read; `loose: false` leaves out the
  // `Loose from:` line (a reader who is not an admin, D6).
  const head = ` • ${esc(shadeText(d))}`;
  const bt = qtyText({ bales: sent, thans }, { empty: '0B' });
  if (view === 't') {
    // A part that is zero is left out (`3 thans (3 loose)`), as totalLine does.
    const total = baleThans + thans;
    const parts = [];
    if (sent) parts.push(`${baleThans} in ${sent} bale${sent === 1 ? '' : 's'}`);
    if (thans) parts.push(`${thans} loose`);
    return [`${head} · ${total} than${total === 1 ? '' : 's'}${parts.length ? ` (${parts.join(' + ')})` : ''}`];
  }
  const out = [`${head} · ${bt}`];
  if (view === 'n') {
    const bales = (d && Array.isArray(d.bales)) ? d.bales : [];
    if (bales.length) out.push(`    Bales: ${capped(bales.map((n) => esc(typeof mark === 'function' ? mark(String(n)) : String(n))), cap, 'bale(s)')}`);
    const from = loose && d && Array.isArray(d.looseFrom) ? d.looseFrom : [];
    if (from.length) out.push(`    Loose from: ${capped(from.map((x) => `${esc(String(x.packageNo))} (${intOf(x.thans)})`), cap, 'bale(s)')}`);
  }
  return out;
}

/* ── receipt units ─────────────────────────────────────────────────────── */

/** The receipt units of a row: `units` when it is a TRF-26 row, else today's `bales`. */
function unitsOf(aj) {
  const a = aj || {};
  if (Array.isArray(a.units)) return a.units.map(String);
  return (Array.isArray(a.bales) ? a.bales : []).map(String);
}

function tokenBase(d) {
  const name = str(d && d.shadeName);
  return name || shadeLabel(d && d.shade);
}

/**
 * How a unit is named: a bale number, or `🧵 Gray · 6 loose`. When two units
 * of one load would read the same, the design is added (`🧵 9043-B Gray · 3 loose`).
 */
function unitLabel(aj, u) {
  const i = tokenIndex(u);
  if (i < 0) return str(u);
  const ds = dispatchedOf(aj);
  const d = ds[i];
  if (!d) return '🧵 loose thans';
  const count = intOf(d.thans);
  const tokens = unitsOf(aj).filter(isLooseToken).map(tokenIndex).filter((j) => ds[j]);
  const clash = (fn) => tokens.some((j) => j !== i && fn(ds[j]) === fn(d));
  let base = tokenBase(d);
  if (clash(tokenBase)) {
    const withDesign = (x) => `${str(x.design)} ${tokenBase(x)}`;
    base = withDesign(d);
    if (clash(withDesign)) base = `${base} (line ${i + 1})`;
  }
  return `🧵 ${base} · ${count} loose`;
}

/** `8801, 8802 + 🧵 Gray · 6 loose`; a legacy list is today's list of numbers. */
function unitList(aj, units, cap = Infinity) {
  const list = (units || []).map(String);
  const nums = list.filter((u) => !isLooseToken(u));
  const toks = list.filter(isLooseToken).map((u) => unitLabel(aj, u));
  const parts = [];
  if (nums.length) parts.push(capped(nums, cap, 'bale(s)'));
  parts.push(...toks);
  return parts.join(' + ');
}

/** `{bales, thans}` of some units: a number is one bale, a token its line's thans. */
function unitCounts(aj, units) {
  const ds = dispatchedOf(aj);
  const out = { bales: 0, thans: 0 };
  for (const u of units || []) {
    const i = tokenIndex(u);
    if (i < 0) { if (str(u)) out.bales += 1; continue; }
    out.thans += intOf(ds[i] && ds[i].thans);
  }
  return out;
}

/** `2/4B + 6/19t` (a part whose total is zero is left out); a legacy row reads `6/10B`. */
function fractionText(aj, receivedUnits) {
  const total = unitCounts(aj, unitsOf(aj));
  const got = unitCounts(aj, receivedUnits);
  const parts = [];
  if (total.bales || !total.thans) parts.push(`${got.bales}/${total.bales}B`);
  if (total.thans) parts.push(`${got.thans}/${total.thans}t`);
  return parts.join(' + ');
}

/** The ids a load moved: the logged load's, else the package waiting for an admin. */
function baleUidsOf(aj) {
  const a = aj || {};
  if (Array.isArray(a.dispatched)) return (Array.isArray(a.baleUids) ? a.baleUids : []).map(String);
  const pd = a.pendingDispatch;
  return (pd && Array.isArray(pd.baleUids) ? pd.baleUids : []).map(String);
}

/** Does the record say where each complete bale sits in baleUids (`baleAt`, review of step 1)? */
const hasBaleAt = (aj) => dispatchedOf(aj).some((d) => d && Array.isArray(d.baleAt));

/** `[start, count]` of one complete bale, checked against the length of baleUids; null when unusable. */
function spanOf(at, total) {
  if (!Array.isArray(at) || at.length !== 2) return null;
  const s = Number(at[0]);
  const c = Number(at[1]);
  if (!Number.isInteger(s) || !Number.isInteger(c) || s < 0 || c < 1 || s + c > total) return null;
  return [s, c];
}

/**
 * The ids a unit names ON THE RECORD, whatever number the rows carry now: a
 * token is its line's `thanUids`; a number is the `baleAt` slice of every
 * dispatched bale written with that SAME literal text (`746` is not `0746`).
 * Null for a number on a record with no `baleAt` (the caller falls back).
 */
function recordedUidsOf(aj, unit) {
  const ds = dispatchedOf(aj);
  const i = tokenIndex(unit);
  if (i >= 0) return ((ds[i] && ds[i].thanUids) || []).map(String);
  // TRF-26 (review of step 1) — a number is resolved through the place its
  // bale's rows hold in baleUids, never by the number the rows carry now:
  // two bales of one load whose numbers are equal after normalising (746 and
  // 0746 in two containers) are two units.
  if (!hasBaleAt(aj)) return null;
  const all = baleUidsOf(aj);
  const want = str(unit);
  const out = [];
  for (const d of ds) {
    const bales = Array.isArray(d && d.bales) ? d.bales : [];
    const at = Array.isArray(d && d.baleAt) ? d.baleAt : [];
    bales.forEach((b, j) => {
      if (str(b) !== want) return;
      const span = spanOf(at[j], all.length);
      if (span) out.push(...all.slice(span[0], span[0] + span[1]));
    });
  }
  return out;
}

/** The numbers (numKey) the rows of a unit must still carry: its own, or its line's `looseFrom`. */
function wantedNumbers(aj, unit) {
  const i = tokenIndex(unit);
  if (i < 0) return new Set([numKey(str(unit))]);
  const d = dispatchedOf(aj)[i];
  return new Set(((d && d.looseFrom) || []).map((x) => numKey(str(x && x.packageNo))).filter(Boolean));
}

/**
 * The rows a receipt (or a return home) of these units moves: a token is its
 * line's `thanUids` still on the road; a number is its complete bale's rows
 * (`baleAt`) still on the road. A row found on the record that no longer
 * carries the unit's number (hand-edited on the road) is `stale`: reported,
 * never resolved. Units with no row on the road at all are in `empty`. A
 * record with no `baleAt` falls back to the number match of step 1.
 * @param {object} aj
 * @param {string[]} units
 * @param {Array<object>} rows a fresh read of the Inventory sheet
 * @param {string[]} remainingUids the transfer's uids not received yet
 * @returns {{uids:string[], empty:string[], stale:Array<{unit:string, uid:string}>, all:string[]}}
 */
function uidsOfUnits(aj, units, rows, remainingUids) {
  const remaining = new Set((remainingUids || []).map(String));
  const ds = dispatchedOf(aj);
  const loose = new Set();
  for (const d of ds) for (const u of (d && d.thanUids) || []) loose.add(String(u));
  const byUid = new Map();
  for (const r of rows || []) if (r && !byUid.has(String(r.baleUid))) byUid.set(String(r.baleUid), r);
  const uids = [];
  const all = [];
  const seen = new Set();
  const seenAll = new Set();
  const empty = [];
  const stale = [];
  for (const unit of units || []) {
    const rec = recordedUidsOf(aj, unit);
    let hit;
    if (rec) {
      hit = [...new Set(rec)].filter((u) => remaining.has(u));
    } else {
      const k = numKey(str(unit));
      hit = (rows || []).filter((r) => r && remaining.has(String(r.baleUid)) && !loose.has(String(r.baleUid))
        && str(r.packageNo) && numKey(str(r.packageNo)) === k).map((r) => String(r.baleUid));
    }
    if (!hit.length) empty.push(String(unit));
    const want = rec ? wantedNumbers(aj, unit) : null;
    for (const u of hit) {
      if (!seenAll.has(u)) { seenAll.add(u); all.push(u); }
      const r = byUid.get(u);
      // TRF-26 (review of step 1) — a row that no longer carries its unit's
      // number is not moved by a part delivery: it is named, never silent.
      if (want && want.size && r && !want.has(numKey(str(r.packageNo)))) { stale.push({ unit: String(unit), uid: u }); continue; }
      if (!seen.has(u)) { seen.add(u); uids.push(u); }
    }
  }
  return { uids, empty, stale, all };
}

/**
 * Every id the record gives these units (no remaining filter): for a reject,
 * the rows that belong to a unit already received. A record with no
 * `baleAt` falls back to the rows of the load carrying the number.
 */
function unitRecordUids(aj, units, rows) {
  const loose = new Set();
  for (const d of dispatchedOf(aj)) for (const u of (d && d.thanUids) || []) loose.add(String(u));
  const own = new Set(baleUidsOf(aj));
  const out = new Set();
  for (const unit of units || []) {
    const rec = recordedUidsOf(aj, unit);
    if (rec) { rec.forEach((u) => out.add(u)); continue; }
    const k = numKey(str(unit));
    for (const r of rows || []) {
      if (r && own.has(String(r.baleUid)) && !loose.has(String(r.baleUid)) && str(r.packageNo) && numKey(str(r.packageNo)) === k) out.add(String(r.baleUid));
    }
  }
  return [...out];
}

/**
 * `{expected, flipped}` in B + t for a receipt or a return of these units:
 * a complete bale counts when every row the record gives it (still on the
 * road) flipped; a loose than counts once per flipped row of its line.
 */
function unitFlipCounts(aj, units, rows, remainingUids, flippedUids) {
  const remaining = new Set((remainingUids || []).map(String));
  const flipped = new Set((flippedUids || []).map(String));
  const expected = unitCounts(aj, units);
  const got = { bales: 0, thans: 0 };
  for (const unit of units || []) {
    const ids = unitRecordUids(aj, [unit], rows).filter((u) => remaining.has(u));
    if (isLooseToken(unit)) got.thans += ids.filter((u) => flipped.has(u)).length;
    else if (ids.length && ids.every((u) => flipped.has(u))) got.bales += 1;
  }
  return { expected, flipped: got };
}

/**
 * Data Health C14 (review of step 1): for a load (or a park) whose lines say
 * where each complete bale sits (`baleAt`) and which bales its loose thans
 * came from (`looseFrom`), the numbers each id must carry. An id that is not
 * in the map is checked against the load's numbers as before.
 * @returns {Map<string, Set<string>>} uid → the numKeys it may carry
 */
function expectedNumbersByUid(x) {
  const out = new Map();
  const ds = Array.isArray(x && x.dispatched) ? x.dispatched : [];
  const all = (Array.isArray(x && x.baleUids) ? x.baleUids : []).map(String);
  for (const d of ds) {
    if (!d) continue;
    const bales = Array.isArray(d.bales) ? d.bales : [];
    const at = Array.isArray(d.baleAt) ? d.baleAt : [];
    bales.forEach((b, j) => {
      const span = spanOf(at[j], all.length);
      if (!span || isLooseToken(b)) return;
      for (const u of all.slice(span[0], span[0] + span[1])) out.set(u, new Set([numKey(str(b))]));
    });
    const from = new Set(((d.looseFrom) || []).map((y) => numKey(str(y && y.packageNo))).filter(Boolean));
    if (from.size) for (const u of (d.thanUids || []).map(String)) out.set(u, from);
  }
  return out;
}

/** The receive picker's items: `{unit, label, group}` per unit still on the road. */
function receiptItems(aj, remaining) {
  const ds = dispatchedOf(aj);
  const groupOf = (d) => (d ? `${str(d.design)} / ${shadeText(d)}` : '');
  return (remaining || []).map((u) => {
    const i = tokenIndex(u);
    if (i >= 0) return { unit: String(u), label: unitLabel(aj, u), group: groupOf(ds[i]) };
    const d = ds.find((x) => Array.isArray(x && x.bales) && x.bales.map(String).includes(String(u)));
    return { unit: String(u), label: String(u), group: groupOf(d) };
  });
}

/** The part a line adds to the load key: `|t6` when it carries loose thans, else ''. */
const linesKeyPart = (l) => (intOf(l && l.thans) > 0 ? `|t${intOf(l.thans)}` : '');

/* ── the dispatch (v2 picks) ───────────────────────────────────────────── */

/** Is this the TRF-26 pick shape `{v:2, lines:[{b:[…], t:[…]}]}`? */
function isV2Picks(p) {
  return !!p && typeof p === 'object' && !Array.isArray(p) && p.v === 2 && Array.isArray(p.lines);
}

const realUid = (u) => !!str(u) && !LEGACY_UID.test(str(u));

/**
 * The flip rules (spec 5c) on a FRESH read of the whole sheet.
 * @param {Array<object>} inv every Inventory row
 * @param {object} aj the transfer
 * @param {{v:2, lines:Array<{b?:Array<{n,c}>, t?:Array<{u,r,n,th,c}>}>}} picks
 * @returns {{lines:Array<{complete:Array<{n:string,c:string,key:string,rows:object[]}>, loose:object[], loosePicks:object[]}>,
 *   dropped:Array<{line:number,n:string,th?:string,why:string}>, rows:object[], numbers:string[],
 *   groups:Array<{key:string, rows:object[], store:string}>}}
 */
function resolvePicks(inv, aj, picks) {
  const from = str(aj && aj.from);
  const lines = (aj && aj.lines) || [];
  const roster = rosterOf(inv);
  const takenKeys = new Set();
  const takenRows = new Set();
  const dropped = [];
  const outLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i] || {};
    const pl = (isV2Picks(picks) && picks.lines[i]) || {};
    const complete = [];
    const loose = [];
    const loosePicks = [];
    for (const p of bPicksOf(pl)) {
      const n = str(p && p.n);
      const c = str(p && p.c);
      // TRF-26 — a token is a receipt unit, never a bale: it must not reach a flip.
      if (!n || isLooseToken(n)) { dropped.push({ line: i, n, why: 'not a bale number' }); continue; }
      const key = bKey({ design: l.design, n, c });
      const rows = roster.get(key) || [];
      if (!rows.length) { dropped.push({ line: i, n, why: 'gone' }); continue; }
      if (takenKeys.has(key)) { dropped.push({ line: i, n, why: 'twice' }); continue; }
      // TRF-26 (final check) — nothing of it left in the store (sold whole, or
      // moved away) is "gone", not "no longer complete": its thans cannot be
      // sent as loose thans, and the words must not say so.
      if (!rows.some((r) => statusOf(r) === AVAILABLE && lower(r.warehouse) === lower(from))) {
        dropped.push({ line: i, n, why: 'gone' });
        continue;
      }
      if (!completeIn(roster, key, from)) { dropped.push({ line: i, n, why: 'no longer complete' }); continue; }
      if (!rows.some((r) => sameShade(r.shade, l.shade))) { dropped.push({ line: i, n, why: 'not this shade' }); continue; }
      takenKeys.add(key);
      rows.forEach((r) => takenRows.add(r.rowIndex));
      complete.push({ n, c, key, rows });
    }
    for (const p of Array.isArray(pl.t) ? pl.t : []) {
      const n = str(p && p.n);
      const th = str(p && p.th);
      let row = null;
      if (realUid(p && p.u)) {
        const hits = (inv || []).filter((r) => str(r.baleUid) === str(p.u));
        if (hits.length > 1) { dropped.push({ line: i, n, th, why: 'shared id' }); continue; }
        row = hits[0] || null;
      } else {
        // A pick made before the park: found by its row, and only while that
        // row still carries the same number, than and container and no id.
        const r = (inv || []).find((x) => x.rowIndex === Number(p && p.r));
        if (r && !realUid(r.baleUid) && numKey(str(r.packageNo)) === numKey(n)
          && str(r.thanNo) === th && upper(r.arrivalBatch) === upper(p && p.c)) row = r;
      }
      if (!row) { dropped.push({ line: i, n, th, why: 'gone' }); continue; }
      if (statusOf(row) !== AVAILABLE) { dropped.push({ line: i, n, th, why: 'gone' }); continue; }
      if (lower(row.warehouse) !== lower(from) || upper(row.design) !== upper(l.design)
        || !sameShade(row.shade, l.shade) || !str(row.packageNo)
        // TRF-26 — the row must still carry the number the pick named.
        || numKey(str(row.packageNo)) !== numKey(n)) {
        dropped.push({ line: i, n, th, why: 'moved' });
        continue;
      }
      if (takenRows.has(row.rowIndex)) { dropped.push({ line: i, n, th, why: 'twice' }); continue; }
      // TRF-26 (D2) — a complete bale is never opened by a transfer.
      if (completeIn(roster, bKey(row), from)) { dropped.push({ line: i, n, th, why: 'bale complete again' }); continue; }
      takenRows.add(row.rowIndex);
      loose.push(row);
      loosePicks.push({ ...p, n });
    }
    outLines.push({ complete, loose, loosePicks });
  }
  return planOf(outLines, dropped, from, lines);
}

/** The flat parts of a plan from its lines. */
function planOf(lines, dropped, store, order) {
  const rows = [];
  const numbers = [];
  const seenNum = new Set();
  const groups = [];
  const addNum = (n) => { const k = numKey(n); if (!seenNum.has(k)) { seenNum.add(k); numbers.push(n); } };
  for (const l of lines) {
    for (const b of l.complete) {
      rows.push(...b.rows);
      addNum(b.n);
      groups.push({ key: b.key, n: b.n, rows: b.rows, store, uids: b.rows.map((r) => str(r.baleUid)) });
    }
    for (const r of l.loose) { rows.push(r); addNum(str(r.packageNo)); }
  }
  return { lines, dropped, rows, numbers, groups, store, order };
}

/**
 * The plan with every row carrying its FINAL id (after ensureRowUids). A row
 * whose id is empty, or held by more than one row of the read, is dropped
 * early (`shared id`); a complete bale with such a row is dropped whole. The
 * binding check is the write's own (`uniqueUids`).
 * @param {Array<object>} inv the read the plan was made from
 * @param {Map<number,string>} uidByRow ensureRowUids' answer
 * @param {object} plan resolvePicks' answer
 */
function uniqueAfterMint(inv, uidByRow, plan) {
  const own = new Set(plan.rows.map((r) => r.rowIndex));
  const finalOf = (r) => str(uidByRow && uidByRow.get(r.rowIndex)) || (r._legacy ? '' : str(r.baleUid));
  const count = new Map();
  const bump = (u) => { if (u) count.set(u, (count.get(u) || 0) + 1); };
  for (const r of inv || []) if (!own.has(r.rowIndex) && !r._legacy) bump(str(r.baleUid));
  for (const r of plan.rows) bump(finalOf(r));
  const ok = (r) => { const u = finalOf(r); return !!u && !LEGACY_UID.test(u) && count.get(u) === 1; };
  const re = (r) => ({ ...r, baleUid: finalOf(r), _legacy: false });
  const dropped = [...plan.dropped];
  const lines = plan.lines.map((l, i) => {
    const complete = [];
    for (const b of l.complete) {
      if (b.rows.every(ok)) complete.push({ ...b, rows: b.rows.map(re) });
      else dropped.push({ line: i, n: b.n, why: 'shared id' });
    }
    const loose = [];
    const loosePicks = [];
    l.loose.forEach((r, j) => {
      if (ok(r)) { loose.push(re(r)); loosePicks.push({ ...l.loosePicks[j], u: finalOf(r) }); } else dropped.push({ line: i, n: str(r.packageNo), th: str(r.thanNo), why: 'shared id' });
    });
    return { complete, loose, loosePicks };
  });
  return planOf(lines, dropped, plan.store, plan.order);
}

/**
 * What a dispatch recorded, from what the write ACTUALLY flipped.
 * A complete bale is kept only if every row of it flipped and the write did
 * not leave its group; it is never recorded as loose thans — unless a
 * part-flip could not be put back (`opts.stuck`), then its rows on the road
 * are loose thans and its number joins `openedBales` (never silent).
 * @param {object} plan uniqueAfterMint's answer (final ids)
 * @param {Array<object>} flipped the rows the write flipped
 * @param {Array<{key:string}>} [groupDrops] the groups the write left whole
 * @param {{stuck?:Iterable<string>}} [opts]
 */
function settle(plan, flipped, groupDrops = [], opts = {}) {
  const lines = plan.order || [];
  const done = new Set((flipped || []).map((r) => str(r.baleUid)));
  const stuck = new Set([...(opts.stuck || [])].map(str));
  // TRF-26 (review of step 1) — what the write itself left out is worded as
  // the write saw it: an id shared on its read, a bale complete again there.
  const shared = new Set([...(opts.shared || [])].map(str));
  const completeAgain = new Set([...(opts.completeAgain || [])].map(str));
  const left = new Set((groupDrops || []).map((g) => str(g && g.key)));
  const dropped = [...plan.dropped];
  const dispatched = [];
  const bales = [];
  const opened = [];
  const openedSeen = new Set();
  const uids = [];
  const addOpened = (n) => { const k = numKey(n); if (!openedSeen.has(k)) { openedSeen.add(k); opened.push(n); } };
  plan.lines.forEach((pl, i) => {
    const l = lines[i] || {};
    const kept = [];
    const keptAt = [];
    let baleThans = 0;
    const mixed = [];
    const looseRows = [];
    for (const b of pl.complete) {
      const all = b.rows.every((r) => done.has(str(r.baleUid)));
      if (all && !left.has(b.key)) {
        kept.push(b.n);
        // TRF-26 (review of step 1) — where this bale's rows sit in baleUids:
        // a receipt or a reject resolves the bale through it, never by number.
        keptAt.push([uids.length, b.rows.length]);
        baleThans += b.rows.length;
        b.rows.forEach((r) => uids.push(str(r.baleUid)));
        if (b.rows.some((r) => !sameShade(r.shade, l.shade))) mixed.push(b.n);
        continue;
      }
      dropped.push({ line: i, n: b.n, why: b.rows.some((r) => shared.has(str(r.baleUid))) ? 'shared id' : 'no longer complete' });
      for (const r of b.rows) if (stuck.has(str(r.baleUid))) looseRows.push(r);
    }
    for (const r of pl.loose) {
      if (done.has(str(r.baleUid))) looseRows.push(r);
      else {
        const u = str(r.baleUid);
        const why = shared.has(u) ? 'shared id' : (completeAgain.has(u) ? 'bale complete again' : 'taken');
        dropped.push({ line: i, n: str(r.packageNo), th: str(r.thanNo), why });
      }
    }
    const from = new Map();
    for (const r of looseRows) {
      uids.push(str(r.baleUid));
      const n = str(r.packageNo);
      addOpened(n);
      const k = numKey(n);
      if (!from.has(k)) from.set(k, { packageNo: n, thans: 0 });
      from.get(k).thans += 1;
    }
    bales.push(...kept);
    const d = {
      design: l.design, shade: l.shade,
      ...(str(l.shadeName) ? { shadeName: str(l.shadeName) } : {}),
      requested: intOf(l.qty), sent: kept.length, bales: kept, baleAt: keptAt, baleThans,
      reqThans: intOf(l.thans), thans: looseRows.length, thanUids: looseRows.map((r) => str(r.baleUid)),
      looseFrom: [...from.values()],
    };
    if (mixed.length) d.mixedBales = mixed;
    dispatched.push(d);
  });
  const units = [...bales, ...dispatched.map((d, i) => (d.thans > 0 ? looseToken(i) : null)).filter(Boolean)];
  return {
    dispatched, bales, openedBales: opened, units, uids, dropped,
    short: dispatched.some((d) => d.sent < d.requested || d.thans < d.reqThans),
    differs: dispatched.some((d) => d.sent !== d.requested || d.thans !== d.reqThans),
  };
}

/**
 * TRF-26 (review, A2) — the moment the words of what was left out are read:
 * `review` (the package waits for an admin: nothing has moved and the
 * transfer can still be sent back), `done` (stock moved: an admin's own
 * dispatch or the approval — it can no longer be sent back), `refused`
 * (nothing was recorded: the refusal itself says what to do).
 */
const momentOf = (opts) => (['done', 'refused'].includes(opts && opts.moment) ? opts.moment : 'review');

/**
 * The words for loose thans that were loaded but not recorded (spec 5c
 * "replay drops"): one line per bale and reason. TRF-26 (review, A2) — the
 * instruction is true for its reason: only a bale complete again can be
 * picked as a complete bale; a than gone, taken, moved or sharing an id must
 * come off the truck; a than picked twice is recorded once and says nothing.
 * @param {Array<{n:string, th?:string, why:string}>} dropped
 * @param {{moment?:'review'|'done'|'refused'}} [opts]
 * @returns {string[]}
 */
function replayNotes(dropped, opts = {}) {
  const moment = momentOf(opts);
  const byNum = new Map();
  for (const d of dropped || []) {
    if (!d || d.th === undefined || d.why === 'twice') continue;
    const k = `${numKey(d.n)}|${d.why}`;
    if (!byNum.has(k)) byNum.set(k, { n: d.n, why: d.why, count: 0 });
    byNum.get(k).count += 1;
  }
  return [...byNum.values()].map((x) => {
    const head = `🚫 not recorded: ${x.n} · ${x.count}t (${x.why}).`;
    if (moment === 'refused') return head;
    if (x.why !== 'bale complete again') return `${head} They are not on this transfer: take them off the truck.`;
    return moment === 'done'
      ? `${head} Take them off the truck; to send them, raise a new transfer and pick ${x.n} as a complete bale.`
      : `${head} Take them off the truck, or send the transfer back and pick ${x.n} as a complete bale.`;
  });
}

/**
 * TRF-26 (review, A2) — the words for complete bales that were loaded but
 * not recorded: one line per reason. A bale that is no longer complete goes
 * again as loose thans; any other comes off the truck or goes again. A bale
 * left out as `twice` is recorded once (on its other line): nothing is said.
 * @param {Array<{n:string, th?:string, why:string}>} dropped
 * @param {{moment?:string, list?:(ns:string[])=>string}} [opts] `list` prints the numbers (fitBalesAt)
 * @returns {string[]}
 */
function leftOutBales(dropped, opts = {}) {
  const moment = momentOf(opts);
  const list = typeof opts.list === 'function' ? opts.list : (ns) => ns.join(', ');
  const byWhy = new Map();
  for (const d of dropped || []) {
    if (!d || d.th !== undefined || d.why === 'twice') continue;
    if (!byWhy.has(d.why)) byWhy.set(d.why, []);
    if (!byWhy.get(d.why).includes(d.n)) byWhy.get(d.why).push(d.n);
  }
  return [...byWhy].map(([why, ns]) => {
    const head = `🚫 not recorded: ${list(ns)} (${why}).`;
    if (moment === 'refused') return head;
    const one = ns.length === 1;
    // TRF-26 (final check) — a bale that is gone has nothing left in the
    // store's stock (sold or moved since): there is nothing to send again.
    if (why === 'gone') {
      return `${head} ${one ? 'It is' : 'They are'} not on this transfer and no longer in the store's stock: take ${one ? 'it' : 'them'} off the truck.`;
    }
    const again = why === 'no longer complete'
      ? `send ${one ? 'its' : 'their'} thans in a new transfer as loose thans`
      : `send ${one ? 'it' : 'them'} again in a new transfer`;
    return `${head} ${one ? 'It is' : 'They are'} not on this transfer: take ${one ? 'it' : 'them'} off the truck, or ${again}.`;
  });
}

module.exports = {
  bKey,
  holdingOf,
  designHoldings,
  shadeHoldings,
  cartLineRead,
  cartRead,
  normaliseLine,
  lineCounts,
  requestCounts,
  loadCounts,
  carriesLoose,
  loadOverOrder,
  loadInBt,
  ordinaryLoad,
  plainSpelling,
  legacyDispatched,
  compactPicks,
  qtyText,
  lineQtyText,
  shadeText,
  diffWords,
  loadDiffLine,
  totalLine,
  VIEWS,
  nextView,
  viewChip,
  adminLines,
  looseToken,
  isLooseToken,
  tokenIndex,
  numbersOnly,
  unitsOf,
  unitLabel,
  unitList,
  unitCounts,
  fractionText,
  uidsOfUnits,
  hasBaleAt,
  unitRecordUids,
  unitFlipCounts,
  expectedNumbersByUid,
  completeOn,
  rosterOf,
  _stats,
  numKey,
  receiptItems,
  linesKeyPart,
  isV2Picks,
  resolvePicks,
  uniqueAfterMint,
  settle,
  replayNotes,
  leftOutBales,
};
