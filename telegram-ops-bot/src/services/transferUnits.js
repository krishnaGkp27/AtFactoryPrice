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

/** Rows of the whole sheet with a bale number, by bale key. */
function rosterOf(allRows) {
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
 * What a store holds of a design (and, when given, one shade of it).
 * @param {Array<object>} allRows EVERY Inventory row, every status
 * @param {string} store
 * @param {string} design
 * @param {string} [shade] undefined = every shade
 * @returns {{complete:Array<{n:string,c:string,key:string,uids:string[],thans:number,shades:string[],mixed:boolean}>,
 *   opened:Array<{n:string,c:string,key:string,rows:Array<{r:number,u:string,th:string,y:number}>}>,
 *   loose:Array<object>, unnumbered:number, counts:{bales:number,thans:number}}}
 */
function holdingOf(allRows, store, design, shade) {
  const roster = rosterOf(allRows);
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
  const designs = new Map();
  for (const r of allRows || []) {
    if (!r || statusOf(r) !== AVAILABLE || lower(r.warehouse) !== lower(store) || !str(r.design)) continue;
    if (!designs.has(upper(r.design))) designs.set(upper(r.design), str(r.design));
  }
  return [...designs.values()].map((design) => {
    const h = holdingOf(allRows, store, design);
    return { design, bales: h.counts.bales, thans: h.counts.thans, unnumbered: h.unnumbered };
  });
}

/** The chip figures of every shade of one design in a store: `[{shade, bales, thans, unnumbered}]`. */
function shadeHoldings(allRows, store, design) {
  const shades = new Map();
  for (const r of allRows || []) {
    if (!r || statusOf(r) !== AVAILABLE || lower(r.warehouse) !== lower(store)) continue;
    if (upper(r.design) !== upper(design)) continue;
    const k = isNoShade(r.shade) ? '' : lower(r.shade);
    if (!shades.has(k)) shades.set(k, isNoShade(r.shade) ? '' : str(r.shade));
  }
  return [...shades.values()].map((shade) => {
    const h = holdingOf(allRows, store, design, shade);
    return { shade, bales: h.counts.bales, thans: h.counts.thans, unnumbered: h.unnumbered };
  });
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

/** One line for the whole load when it differs from the order; '' otherwise. */
function loadDiffLine(aj) {
  if (!aj || !aj.differs) return '';
  return `⚠️ The load differs from the order: sent ${qtyText(loadCounts(aj), { empty: '0B' })} of ${qtyText(requestCounts(aj), { empty: '0B' })} ordered`;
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

/**
 * The rows a receipt (or a return home) of these units moves: a token is its
 * line's `thanUids` still on the road; a number is the rows on the road that
 * carry it and ride as no loose than. Units that resolve to nothing are
 * listed in `empty`.
 * @param {object} aj
 * @param {string[]} units
 * @param {Array<object>} rows a fresh read of the Inventory sheet
 * @param {string[]} remainingUids the transfer's uids not received yet
 * @returns {{uids:string[], empty:string[]}}
 */
function uidsOfUnits(aj, units, rows, remainingUids) {
  const remaining = new Set((remainingUids || []).map(String));
  const ds = dispatchedOf(aj);
  const loose = new Set();
  for (const d of ds) for (const u of (d && d.thanUids) || []) loose.add(String(u));
  const uids = [];
  const seen = new Set();
  const empty = [];
  const add = (u) => { if (!seen.has(u)) { seen.add(u); uids.push(u); } };
  for (const unit of units || []) {
    const i = tokenIndex(unit);
    let hit;
    if (i >= 0) {
      hit = ((ds[i] && ds[i].thanUids) || []).map(String).filter((u) => remaining.has(u));
    } else {
      const k = numKey(str(unit));
      hit = (rows || []).filter((r) => r && remaining.has(String(r.baleUid)) && !loose.has(String(r.baleUid))
        && str(r.packageNo) && numKey(str(r.packageNo)) === k).map((r) => String(r.baleUid));
    }
    if (!hit.length) empty.push(String(unit));
    hit.forEach(add);
  }
  return { uids, empty };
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
    for (const p of Array.isArray(pl.b) ? pl.b : []) {
      const n = str(p && p.n);
      const c = str(p && p.c);
      // TRF-26 — a token is a receipt unit, never a bale: it must not reach a flip.
      if (!n || isLooseToken(n)) { dropped.push({ line: i, n, why: 'not a bale number' }); continue; }
      const key = bKey({ design: l.design, n, c });
      const rows = roster.get(key) || [];
      if (!rows.length) { dropped.push({ line: i, n, why: 'gone' }); continue; }
      if (takenKeys.has(key)) { dropped.push({ line: i, n, why: 'twice' }); continue; }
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
    let baleThans = 0;
    const mixed = [];
    const looseRows = [];
    for (const b of pl.complete) {
      const all = b.rows.every((r) => done.has(str(r.baleUid)));
      if (all && !left.has(b.key)) {
        kept.push(b.n);
        baleThans += b.rows.length;
        b.rows.forEach((r) => uids.push(str(r.baleUid)));
        if (b.rows.some((r) => !sameShade(r.shade, l.shade))) mixed.push(b.n);
        continue;
      }
      dropped.push({ line: i, n: b.n, why: 'no longer complete' });
      for (const r of b.rows) if (stuck.has(str(r.baleUid))) looseRows.push(r);
    }
    for (const r of pl.loose) {
      if (done.has(str(r.baleUid))) looseRows.push(r);
      else dropped.push({ line: i, n: str(r.packageNo), th: str(r.thanNo), why: 'taken' });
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
      requested: intOf(l.qty), sent: kept.length, bales: kept, baleThans,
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
 * The words for goods that were loaded but not recorded at an admin's
 * replay (spec 5c "replay drops"): one line per bale of loose thans.
 * @param {Array<{n:string, th?:string, why:string}>} dropped
 * @returns {string[]}
 */
function replayNotes(dropped) {
  const byNum = new Map();
  for (const d of dropped || []) {
    if (!d || d.th === undefined) continue;
    const k = `${numKey(d.n)}|${d.why}`;
    if (!byNum.has(k)) byNum.set(k, { n: d.n, why: d.why, count: 0 });
    byNum.get(k).count += 1;
  }
  return [...byNum.values()].map((x) => `🚫 not recorded: ${x.n} · ${x.count}t (${x.why}). Take them off the truck, or send the transfer back and pick ${x.n} as a complete bale.`);
}

module.exports = {
  bKey,
  holdingOf,
  designHoldings,
  shadeHoldings,
  normaliseLine,
  lineCounts,
  requestCounts,
  loadCounts,
  carriesLoose,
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
  receiptItems,
  linesKeyPart,
  isV2Picks,
  resolvePicks,
  uniqueAfterMint,
  settle,
  replayNotes,
};
