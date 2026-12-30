'use strict';

/**
 * baleEditService — EDB-1 (owner, 02-Sep-2026): the bale card, edited in
 * place, dual-admin approved, applied as CRUD on the Inventory sheet.
 *
 * "The small quantum of change that could happen would be a bale's details
 *  having a difference of physical attributes from the sheet." — the sheet
 * stays the single source of truth; an admin corrects the CARD until it
 * matches the goods on the floor, two admins sign, the bot writes the rows.
 *
 * What is editable here — the physical attributes a label carries:
 *   design · shade · indent (the bale header, stamped on every row)
 *   yards of each than · adding a than (the pieces)
 * What is NOT — status, customer, sale date, price (sales / returns /
 * financial reconciliation), warehouse (a transfer), removing a than
 * (deferred: a deleted row shifts every row beneath it, and a 'removed'
 * status would leak into every "all statuses" reader — the owner rules on
 * the shape; until then a bale with too many rows is reported, not edited).
 *
 * Identity (BUSINESS_RULES §1/§1b): than numbers are never renumbered; a
 * new piece takes the next free number and a generated uid; every other
 * intake field is copied from its bale-mates so the row is indistinguishable
 * from one the owner typed.
 *
 * Concurrency (APC-1): the proposal carries a SNAPSHOT of the rows it saw;
 * the executor re-reads the bale and refuses if any of them moved (sold,
 * transferred, edited) in between.
 */

const inventoryRepository = require('../repositories/inventoryRepository');
const { baleKey } = require('./baleIdentity');
const idGenerator = require('../utils/idGenerator');
const logger = require('../utils/logger');
const { upper } = require('../utils/text');
const { isRow } = require('../utils/rowId');
const mutex = require('../utils/asyncMutex');
const stockImport = require('./stockImportService');
const { shelfPriceOf } = require('./pricingService');
const { sameShade } = require('../utils/shadeWords');

const EDITABLE_HEADER = ['design', 'shade', 'indent'];
const MAX_YARDS = 2000;
const str = (v) => String(v == null ? '' : v).trim();

/* ── EDB-2: the bale number itself ───────────────────────────────────── */

/** How two bale numbers are compared (the PL-3 test: 0746 = 746 = 746.0). */
const numKey = (v) => stockImport.baleKey(v);
/** Digits only, leading zeros dropped — how the typed doors compare (P6016 is 6016). */
const digitsKey = (v) => String(v == null ? '' : v).replace(/\D/g, '').replace(/^0+/, '');

/**
 * A typed bale number, cleaned: spaces and one leading `#` dropped, leading
 * zeros stripped. Digits only, 2 to 7 of them.
 * @param {*} raw
 * @returns {{ok:true, value:string}|{ok:false}}
 */
function normaliseNumber(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
  if (s.startsWith('#')) s = s.slice(1);
  s = s.replace(/^0+/, '');
  return /^[1-9]\d{1,6}$/.test(s) ? { ok: true, value: s } : { ok: false };
}

/** The rows of ONE physical bale, in than order, reduced to what the edit needs. */
function snapshotOf(rows) {
  return [...(rows || [])]
    .sort((a, b) => (Number(a.thanNo) || 0) - (Number(b.thanNo) || 0))
    .map((r) => ({
      rowIndex: r.rowIndex, packageNo: str(r.packageNo), thanNo: Number(r.thanNo) || 0,
      yards: Number(r.yards) || 0, status: str(r.status).toLowerCase() || 'available',
      soldTo: str(r.soldTo), soldDate: str(r.soldDate), baleUid: str(r.baleUid),
      design: str(r.design), shade: str(r.shade), indent: str(r.indent),
      warehouse: str(r.warehouse), arrivalBatch: str(r.arrivalBatch),
    }));
}

/** Group a printed number's rows into physical bales: warehouse + design|number|container. */
function groupPhysical(rows) {
  const groups = new Map();
  for (const r of rows || []) {
    const k = `${upper(r.warehouse)}||${baleKey(r)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return groups;
}

/** A yards figure the sheet will accept: a positive number, at most one decimal, ≤ MAX_YARDS. */
function parseYards(v) {
  const n = Number(String(v == null ? '' : v).trim().replace(/,/g, ''));
  if (!Number.isFinite(n) || n <= 0 || n > MAX_YARDS) return null;
  return Math.round(n * 10) / 10;
}

/**
 * The plan from a snapshot + edits. PURE — the card, the approval card and
 * the executor all read the same plan, so they can never disagree.
 * @param {Array<object>} snapshot  snapshotOf(rows)
 * @param {{header?:object, yards?:object, add?:Array<{yards:number}>, number?:string}} edits
 * @param {Array<object>} [others] EDB-2 — the bale's rows outside the card
 *   (the request's numberRows): a new than takes a number none of them has
 */
function buildPlan(snapshot, edits = {}, others = []) {
  const snap = Array.isArray(snapshot) ? snapshot : [];
  const first = snap[0] || {};
  // EDB-2 — the bale number itself (column A). 0746 is 746: no change.
  let number = null;
  if (edits.number != null && str(edits.number) !== '') {
    const n = normaliseNumber(edits.number);
    if (n.ok && numKey(n.value) !== numKey(first.packageNo)) number = { from: str(first.packageNo), to: n.value };
  }
  const header = {};
  for (const f of EDITABLE_HEADER) {
    const v = edits.header && edits.header[f];
    if (v == null || str(v) === '') continue;
    if (upper(v) !== upper(first[f])) header[f] = str(v);
  }
  const yardChanges = [];
  for (const [ri, raw] of Object.entries(edits.yards || {})) {
    const row = snap.find((r) => String(r.rowIndex) === String(ri));
    if (!row) continue;
    const to = parseYards(raw);
    if (to == null || to === row.yards) continue;
    yardChanges.push({ rowIndex: row.rowIndex, thanNo: row.thanNo, from: row.yards, to, status: row.status, soldTo: row.soldTo, soldDate: row.soldDate });
  }
  // The bale's rows in other stores (`others`, the request's numberRows):
  // a new than takes a number none of them has, whatever else changes.
  const numbered = [...snap, ...(Array.isArray(others) ? others : [])];
  const maxThan = numbered.reduce((m, r) => Math.max(m, Number(r && r.thanNo) || 0), 0);
  const adds = (edits.add || []).map((a) => parseYards(a && a.yards)).filter((y) => y != null)
    .map((yards, i) => ({ thanNo: maxThan + 1 + i, yards }));
  const beforeYards = snap.reduce((s, r) => s + r.yards, 0);
  const afterYards = beforeYards
    - yardChanges.reduce((s, c) => s + c.from, 0) + yardChanges.reduce((s, c) => s + c.to, 0)
    + adds.reduce((s, a) => s + a.yards, 0);
  const round = (n) => Math.round(n * 10) / 10;
  return {
    header, yardChanges, adds, number,
    before: { thans: snap.length, yards: round(beforeYards) },
    after: { thans: snap.length + adds.length, yards: round(afterYards) },
    soldYardsChanged: yardChanges.some((c) => c.status === 'sold'),
    changeCount: Object.keys(header).length + yardChanges.length + adds.length + (number ? 1 : 0),
  };
}

/** One-line-per-change description, plain text (no Markdown). */
function describePlan(plan) {
  const lines = [];
  if (plan.number) lines.push(`bale number: ${plan.number.from} → ${plan.number.to}`);
  for (const [f, v] of Object.entries(plan.header || {})) lines.push(`${f}: → ${v}`);
  for (const c of plan.yardChanges || []) lines.push(`#${c.thanNo}: ${c.from} → ${c.to} yd${c.status === 'sold' ? ` (sold → ${c.soldTo})` : ''}`);
  for (const a of plan.adds || []) lines.push(`+ #${a.thanNo}: ${a.yards} yd (new, available)`);
  return lines;
}

/** Live rows of the physical bale the proposal described. */
async function liveRowsFor(aj, rows = null) {
  const all = rows || await inventoryRepository.getAll(true);
  return all.filter((r) => upper(r.packageNo) === upper(aj.packageNo)
    && upper(r.warehouse) === upper(aj.warehouse)
    && baleKey(r) === aj.baleKey);
}

/**
 * Nothing moved since the edit was proposed? Same rows, same numbers, same
 * status, same uids — else the approval must be redone on fresh rows.
 */
async function verifySnapshot(aj, rows = null) {
  const live = snapshotOf(await liveRowsFor(aj, rows));
  const snap = Array.isArray(aj.snapshot) ? aj.snapshot : [];
  if (live.length !== snap.length) return { ok: false, reason: `it had ${snap.length} thans, now ${live.length}`, live };
  for (const s of snap) {
    const l = live.find((r) => String(r.rowIndex) === String(s.rowIndex));
    if (!l) return { ok: false, reason: `than ${s.thanNo} is no longer on row ${s.rowIndex}`, live };
    if (l.thanNo !== s.thanNo || l.yards !== s.yards || l.status !== s.status || upper(l.packageNo) !== upper(s.packageNo)
      || (s.baleUid && !isRow(l, s.baleUid))) { // RET-9 — a row from before ids got one when a than of it was sold
      return { ok: false, reason: `than ${s.thanNo} changed (${s.status} ${s.yards} yd → ${l.status} ${l.yards} yd)`, live };
    }
  }
  return { ok: true, live };
}

/**
 * Executor (inventoryService, action edit_bale, dual-admin): apply the plan
 * to the sheet — cell updates on the existing rows, appended rows for new
 * thans. Returns {ok, message?, plan, updated, appended}.
 */
async function apply(aj, approvedBy, opts = {}) {
  // EDB-2 — a change of the bale number runs under the same lock as a
  // container upload: the two can never both read a number as free and both
  // write it. EDB-3 — a plain edit takes it too: a bale switch writes
  // Inventory column A by row number, so no edit may add a than row (or
  // rewrite a row) while it writes. The lock is NOT re-entrant: it is taken
  // here, once, and nothing below takes it again.
  return mutex.runExclusive('bulk_receive_goods', () => applyLocked(aj, approvedBy, opts));
}

/** `apply` with the `bulk_receive_goods` lock already held. */
async function applyLocked(aj, approvedBy, opts = {}) {
  if (buildPlan(aj.snapshot, aj.edits).number) return applyNumber(aj, approvedBy, opts);
  const v = await verifySnapshot(aj);
  if (!v.ok) {
    return { ok: false, message: `Bale ${aj.packageNo} changed since this edit was proposed — ${v.reason}. Open ✏️ Edit Bale again and re-check it against the label.` };
  }
  const plan = buildPlan(aj.snapshot, aj.edits, aj.numberRows);
  if (!plan.changeCount) return { ok: false, message: 'Nothing to change.' };
  // EDB-2 — a new than takes the next than number of the WHOLE bale, its
  // thans in other stores included, as the sheet is now. A failed read
  // keeps the numbering the request carries: a plain edit never waits on it.
  if (plan.adds.length) {
    try {
      const scope = numberScope(await inventoryRepository.getAll(true), aj);
      const base = Math.max(
        scope.rows.reduce((m, r) => Math.max(m, Number(r.thanNo) || 0), 0),
        ...(aj.snapshot || []).map((r) => Number(r.thanNo) || 0), 0);
      plan.adds.forEach((x, i) => { x.thanNo = base + 1 + i; });
    } catch (e) { logger.warn(`baleEditService.apply: whole-bale read failed, than numbers as approved — ${e.message}`); }
  }
  const now = new Date().toISOString();
  const liveRows = await liveRowsFor(aj);
  const byIndex = new Map(liveRows.map((r) => [String(r.rowIndex), r]));

  const updates = [];
  for (const r of liveRows) {
    const cells = {};
    if (plan.header.design) cells.design = plan.header.design;
    if (plan.header.shade) cells.shade = plan.header.shade;
    if (plan.header.indent) cells.indent = plan.header.indent;
    const yc = plan.yardChanges.find((c) => String(c.rowIndex) === String(r.rowIndex));
    if (yc) cells.yards = yc.to;
    if (Object.keys(cells).length) { cells.updatedAt = now; updates.push({ rowIndex: r.rowIndex, cells }); }
  }
  const tpl = byIndex.get(String((aj.snapshot[0] || {}).rowIndex)) || liveRows[0];
  const pricePerYard = await priceOfAdded(tpl, plan, liveRows);
  const appends = plan.adds.map((a) => ({
    packageNo: tpl.packageNo, indent: plan.header.indent || tpl.indent, csNo: tpl.csNo,
    design: plan.header.design || tpl.design, shade: plan.header.shade || tpl.shade,
    thanNo: a.thanNo, yards: a.yards, status: 'available',
    warehouse: tpl.warehouse, pricePerYard, dateReceived: tpl.dateReceived,
    soldTo: '', soldDate: '', netMtrs: '', netWeight: '', updatedAt: now,
    // ISC-1 R9 — Q (ProductType) and U (bin_location) are retired: the new
    // than never copies the bale-mates' cells; readers default at parse time.
    productType: '',
    baleUid: idGenerator.baleUid(tpl.packageNo), addedAt: now,
    grnId: tpl.grnId || '', binLocation: '', arrivalBatch: tpl.arrivalBatch || '',
    designCategory: tpl.designCategory || '',
  }));
  await inventoryRepository.applyBaleEdit({ updates, appends });
  try {
    await require('../repositories/auditLogRepository').append('edit_bale', {
      packageNo: aj.packageNo, warehouse: aj.warehouse, changes: describePlan(plan),
      label_file_id: aj.label_file_id || '', requestedBy: aj.requestedBy || '',
    }, approvedBy);
  } catch (e) { logger.warn(`baleEditService.apply: audit append failed — ${e.message}`); }
  logger.info(`edit_bale: ${aj.packageNo} @ ${aj.warehouse} — ${updates.length} row(s) updated, ${appends.length} appended, by ${approvedBy}`);
  return { ok: true, plan, updated: updates.length, appended: appends.length };
}


/**
 * EDB-2 — the rows that are this ONE physical bale in the whole sheet.
 * The card's rows (its store) are always the bale. A than sold from another
 * store (or moved there) keeps the bale's design | number | container, so
 * the same-key rows of every OTHER store are decided store by store, the
 * whole store's group at once. It joins only when it can be thans of the
 * same bale:
 *   - none of its than numbers repeats one of the card's rows, one of
 *     another joining store, or one of its own (one bale holds each than
 *     number once; a than number of 0 or blank counts as a repeat);
 *   - its received dates and receipts do not contradict the card's (a blank
 *     on either side contradicts nothing).
 * Otherwise it is ANOTHER bale that shares the number — the mistyped-number
 * case itself — and it keeps its number (`left`). Two outside stores that
 * each fit the card but not each other (a than number in both, received
 * dates with none in common, receipts with none in common) are both left:
 * the bot does not guess which is the bale. Every status counts.
 * @param {Array<object>} allRows inventoryRepository.getAll()
 * @param {{packageNo:string, warehouse:string, baleKey:string}} aj
 * @returns {{rows:Array<object>, left:Array<object>}}
 */
function numberScope(allRows, aj) {
  const all = allRows || [];
  const a = aj || {};
  const home = upper(a.warehouse);
  const same = all.filter((r) => baleKey(r) === a.baleKey);
  const mine = same.filter((r) => upper(r.warehouse) === home);
  const thanOf = (r) => Number(r.thanNo) || 0;
  const mineThans = new Set(mine.map(thanOf).filter(Boolean));
  const dates = new Set(mine.map((r) => str(r.dateReceived)).filter(Boolean));
  const grns = new Set(mine.map((r) => str(r.grnId)).filter(Boolean));
  const groups = new Map();
  for (const r of same) {
    const w = upper(r.warehouse);
    if (w === home) continue;
    if (!groups.has(w)) groups.set(w, []);
    groups.get(w).push(r);
  }
  const fits = (g) => {
    const ts = g.map(thanOf);
    if (ts.some((t) => !t) || new Set(ts).size !== ts.length) return false;
    if (ts.some((t) => mineThans.has(t))) return false;
    if (dates.size && g.some((r) => str(r.dateReceived) && !dates.has(str(r.dateReceived)))) return false;
    if (grns.size && g.some((r) => str(r.grnId) && !grns.has(str(r.grnId)))) return false;
    return true;
  };
  const candidates = [...groups.keys()].sort().filter((w) => fits(groups.get(w)));
  const setOf = (w, f) => new Set(groups.get(w).map(f).filter(Boolean));
  const facts = new Map(candidates.map((w) => [w, {
    thans: setOf(w, thanOf),
    dates: setOf(w, (r) => str(r.dateReceived)),
    grns: setOf(w, (r) => str(r.grnId)),
  }]));
  const apart = (x, y) => x.size > 0 && y.size > 0 && ![...x].some((v) => y.has(v));
  const clashes = (w, o) => {
    const a1 = facts.get(w);
    const a2 = facts.get(o);
    return [...a1.thans].some((t) => a2.thans.has(t)) || apart(a1.dates, a2.dates) || apart(a1.grns, a2.grns);
  };
  const joined = new Set();
  for (const w of candidates) {
    if (!candidates.some((o) => o !== w && clashes(w, o))) joined.add(w);
  }
  const rows = [];
  const left = [];
  for (const r of same) {
    const w = upper(r.warehouse);
    if (w === home || joined.has(w)) rows.push(r);
    else left.push(r);
  }
  return { rows, left };
}

/**
 * Does a pending request name this bale number? Reads every place a request
 * keeps bale numbers (sale and return items, a sell batch, whole bales, a
 * transfer's lines, dispatch, receipts and reports, a receipt's bales, and
 * the NEW number of a waiting bale-number edit).
 * Numbers are compared the PL-3 way (0746 = 746).
 * @param {object} aj actionJSON
 * @param {string|number} number
 * @returns {false|{warehouses:string[]}} the warehouses the request states
 *   next to the number (empty = none stated)
 */
function requestNamesBale(aj, number) {
  const a = aj || {};
  const want = numKey(number);
  if (!want) return false;
  const whs = new Set();
  let hit = false;
  const reqWh = str(a.warehouse || a.from);
  const see = (v, wh) => {
    if (v == null || typeof v === 'object') return;
    // TRF-26 — a `t#<i>` receipt token is a line of loose thans, not a bale.
    if (/^t#\d+$/i.test(str(v))) return;
    if (numKey(v) !== want) return;
    hit = true;
    const w = str(wh || reqWh);
    if (w) whs.add(w);
  };
  const seeList = (list, wh) => {
    for (const b of Array.isArray(list) ? list : []) {
      if (b && typeof b === 'object') see(b.packageNo, b.warehouse || wh);
      else see(b, wh);
    }
  };
  see(a.packageNo);
  // A typed one-bale price change keeps its bale in `filters` (update_price).
  if (a.filters && typeof a.filters === 'object') see(a.filters.packageNo, a.filters.warehouse);
  for (const it of Array.isArray(a.items) ? a.items : []) if (it) see(it.packageNo, it.warehouse);
  seeList(a.packageNos);
  seeList(a.wholeBales);
  seeList(a.bales);
  for (const l of Array.isArray(a.lines) ? a.lines : []) if (l) seeList(l.bales);
  if (a.pendingDispatch) seeList(a.pendingDispatch.bales);
  for (const d of Array.isArray(a.dispatched) ? a.dispatched : []) if (d) seeList(d.bales);
  // TRF-26 — an opened bale whose loose thans ride a transfer is named by it
  // (row and park), and so is a bale a line's loose thans are ordered from.
  seeList(a.openedBales);
  if (a.pendingDispatch) {
    seeList(a.pendingDispatch.openedBales);
    for (const d of Array.isArray(a.pendingDispatch.dispatched) ? a.pendingDispatch.dispatched : []) if (d) seeList(d.looseFrom);
  }
  for (const l of Array.isArray(a.lines) ? a.lines : []) if (l) seeList(l.looseFrom);
  for (const d of Array.isArray(a.dispatched) ? a.dispatched : []) if (d) seeList(d.looseFrom);
  seeList(a.receivedBales);
  for (const r of Array.isArray(a.receiptReports) ? a.receiptReports : []) if (r) seeList(r.bales);
  // A waiting number edit holds both the number it stands on and the one it gives.
  if (a.action === 'edit_bale' && a.edits && a.edits.number != null) {
    const n = normaliseNumber(a.edits.number);
    if (n.ok) see(n.value, a.warehouse);
  }
  // A transfer's bales sit at its source until they are received and at its
  // destination after (a row on the road already carries the destination):
  // both are the transfer's stores, so a bale an open transfer has already
  // delivered is still named by it.
  if (hit && a.action === 'transfer_stock' && str(a.to)) whs.add(str(a.to));
  return hit ? { warehouses: [...whs] } : false;
}

const RECEIVE_ACTIONS = new Set(['receive_goods', 'bulk_receive_goods']);

/**
 * The bales a waiting receipt asks for: on the row, or — a large upload —
 * in its staged file, read the way its executor reads it. A file that is
 * gone or unreadable reads as none: its executor refuses that request anyway.
 */
function receiptBales(aj) {
  if (Array.isArray(aj.bales) && aj.bales.length) return aj.bales;
  if (!aj.balesStagedPath) return [];
  try {
    const list = JSON.parse(require('fs').readFileSync(aj.balesStagedPath, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

/** Where the rows that carry a number are: `on the shelf`, `partly sold`, `partly on the road`, `on the road`, `sold`. */
function statusWord(rows) {
  const st = new Set((rows || []).map((r) => str(r.status).toLowerCase() || 'available'));
  if (st.has('available')) {
    if (st.has('sold')) return 'partly sold';
    if (st.has('in_transit')) return 'partly on the road';
    return 'on the shelf';
  }
  if (st.has('in_transit')) return 'on the road';
  if (st.has('sold')) return 'sold';
  return '';
}

/**
 * EDB-2 — may this bale take the number `to`? ONE rule (the new number is on
 * no row of the sheet), then the requests waiting on either number, then two
 * holds that pass by themselves (the bale is on the road; another request
 * still names it). Pure: the caller reads the sheet and the queue.
 *
 * @param {object} p
 * @param {string} p.to            the new number (normalised)
 * @param {string} p.from          the number the bale has now
 * @param {Array<object>} p.scopeRows numberScope(...).rows
 * @param {Array<object>} p.allRows   every Inventory row
 * @param {Array<object>} p.pending   approvalQueueRepository.getAllPending()
 * @param {string} [p.selfRequestId]  the edit's own request (at approval)
 * @param {object} [p.self]          {packageNo, warehouse} — the edit's own bale,
 *   so its own pending edit is not counted when the request id is unknown
 * @returns {null|{code:string, message:string, requestId?:string}}
 */
function numberProblem({ to, from, scopeRows, allRows, pending, selfRequestId, self } = {}) {
  const { shortRequestRef } = require('./approvalCards');
  const inScope = new Set((scopeRows || []).map((r) => String(r.rowIndex)));
  const outside = (allRows || []).filter((r) => !inScope.has(String(r.rowIndex)));

  // a. THE rule — the new number is on no row of the sheet.
  const k = numKey(to);
  const d = digitsKey(to);
  const hits = outside.filter((r) => str(r.packageNo) && (numKey(r.packageNo) === k || (d && digitsKey(r.packageNo) === d)));
  const found = stockImport.findExistingBaleNumbers([to], outside);
  if (found.length || hits.length) {
    const place = found.length ? found[0].places[0] : {
      warehouse: str(hits[0].warehouse), design: str(hits[0].design), shade: str(hits[0].shade), arrivalBatch: str(hits[0].arrivalBatch),
    };
    const atPlace = hits.filter((r) => upper(r.warehouse) === upper(place.warehouse));
    // The status is said of the ONE bale the sentence names: two bales of a
    // number in one store (an old sold one, a live one) are not "partly sold".
    const named = atPlace.filter((r) => upper(r.design) === upper(place.design)
      && upper(r.arrivalBatch) === upper(place.arrivalBatch));
    const parts = [place.warehouse || '',
      place.design ? `design ${place.design}` : '',
      place.shade ? `shade ${place.shade}` : '',
      place.arrivalBatch ? `container ${place.arrivalBatch}` : '',
      statusWord(named.length ? named : atPlace)].filter(Boolean);
    return { code: 'taken', message: `${to} is already in the sheet${parts.length ? `: ${parts.join(', ')}` : ''}. A bale number is used once.` };
  }

  const others = (pending || []).filter((p) => {
    if (!p || !p.actionJSON) return false;
    if (selfRequestId && String(p.requestId) === String(selfRequestId)) return false;
    if (!selfRequestId && self && p.actionJSON.action === 'edit_bale'
      && upper(p.actionJSON.packageNo) === upper(self.packageNo) && upper(p.actionJSON.warehouse) === upper(self.warehouse)) return false;
    return true;
  });

  // b. A request on its way in already carries the new number.
  for (const p of others) {
    const aj = p.actionJSON;
    let asks = false;
    if (RECEIVE_ACTIONS.has(aj.action)) {
      asks = receiptBales(aj).some((b) => {
        const v = b && typeof b === 'object' ? b.packageNo : b;
        return v != null && str(v) !== '' && (numKey(v) === k || (d && digitsKey(v) === d));
      });
    } else if (aj.action === 'edit_bale' && aj.edits && aj.edits.number != null) {
      const n = normaliseNumber(aj.edits.number);
      asks = n.ok && numKey(n.value) === k;
    }
    if (asks) {
      return { code: 'incoming', requestId: p.requestId, message: `${to} is already asked for in request ${shortRequestRef(p.requestId)} (waiting). Decide that one first.` };
    }
  }

  // The holds name the OLD number; a request that states a store where this
  // bale has no row is about another bale.
  const scopeWhs = new Set((scopeRows || []).map((r) => upper(r.warehouse)));
  const namesThisBale = (aj) => {
    const n = requestNamesBale(aj, from);
    if (!n) return false;
    if (!n.warehouses.length) return true;
    return n.warehouses.some((w) => scopeWhs.has(upper(w)));
  };

  // c. Hold — the bale is on the road.
  if ((scopeRows || []).some((r) => str(r.status).toLowerCase() === 'in_transit')) {
    return { code: 'transit', message: `Bale ${from} is on the road. Correct its number after it is received.` };
  }
  for (const p of others) {
    if (p.actionJSON.action !== 'transfer_stock') continue;
    if (namesThisBale(p.actionJSON)) {
      // The wording follows the transfer: only a dispatched load is on the road.
      const t = p.actionJSON;
      const ref = shortRequestRef(p.requestId);
      const got = Array.isArray(t.receivedBales) ? t.receivedBales : [];
      // TRF-26 — an opened bale has arrived when every line its loose thans
      // ride has its `t#<i>` token received (no false "on the road").
      const looseLines = (Array.isArray(t.dispatched) ? t.dispatched : [])
        .map((d, i) => ((d && Array.isArray(d.looseFrom) ? d.looseFrom : [])
          .some((x) => numKey(x && x.packageNo) === numKey(from)) ? `t#${i}` : null))
        .filter(Boolean);
      const received = got.some((b) => numKey(b && typeof b === 'object' ? b.packageNo : b) === numKey(from))
        || (looseLines.length > 0 && looseLines.every((tok) => got.map(String).includes(tok)));
      const onRoad = str(t.stage).toLowerCase() === 'in_transit' && !received;
      return {
        code: 'transit', requestId: p.requestId,
        message: onRoad
          ? `Bale ${from} is on the road (transfer ${ref}). Correct its number after it is received.`
          : `Transfer ${ref} is open and names bale ${from}. Correct its number once that transfer is closed.`,
      };
    }
  }

  // d. Hold — another request still names the bale.
  for (const p of others) {
    const aj = p.actionJSON;
    if (aj.action === 'transfer_stock' || RECEIVE_ACTIONS.has(aj.action)) continue;
    if (namesThisBale(aj)) {
      const label = String(require('./approvalCards').actionLabel(aj.action) || 'request');
      return { code: 'open_request', requestId: p.requestId, message: `Request ${shortRequestRef(p.requestId)} (${label}) is waiting and names bale ${from}. Approve or reject it first, then correct the number.` };
    }
  }
  return null;
}

/**
 * RET-9 — the price of a than an edit adds to the shelf: what the bale's unsold
 * thans of its shade carry, else what a than that comes back would take
 * (pricingService.shelfPriceOf), never the rate an earlier than was sold at.
 */
async function priceOfAdded(tpl, plan, mates) {
  if (!plan.adds.length) return 0;
  const live = mates.find((r) => str(r.status).toLowerCase() !== 'sold' && Number(r.pricePerYard) > 0
    && (plan.header.shade || sameShade(r.shade, tpl.shade))); // a corrected shade is the whole bale's
  if (live) return live.pricePerYard;
  const as = { ...tpl, design: plan.header.design || tpl.design, shade: plan.header.shade || tpl.shade };
  const decided = await require('../repositories/approvalQueueRepository').getResolved().catch(() => null); // unread: the goods on the shelf say it
  return shelfPriceOf(as, await inventoryRepository.getAll(), decided);
}

/** A than appended by an edit: intake fields copied from its bale-mates; the price is `priceOfAdded`'s. */
function newThanRow(tpl, plan, a, now, packageNo, pricePerYard) {
  return {
    packageNo, indent: plan.header.indent || tpl.indent, csNo: tpl.csNo,
    design: plan.header.design || tpl.design, shade: plan.header.shade || tpl.shade,
    thanNo: a.thanNo, yards: a.yards, status: 'available',
    warehouse: tpl.warehouse, pricePerYard, dateReceived: tpl.dateReceived,
    soldTo: '', soldDate: '', netMtrs: '', netWeight: '', updatedAt: now,
    productType: '',
    baleUid: idGenerator.baleUid(packageNo), addedAt: now,
    grnId: tpl.grnId || '', binLocation: '', arrivalBatch: tpl.arrivalBatch || '',
    designCategory: tpl.designCategory || '',
  };
}

/** The message a refusal at approval carries when the request can never pass. */
const DEAD_END = '\nThis request cannot go through now. Reject it in 🛂 Approvals and raise the correction again with another number.';
/** … and when it waits on another request that is still open. */
const WAIT_INCOMING = '\nDecide that one first, then tap ✅ Approve here again, or reject this one.';
/** A history row that could not be written: the request stays open. */
const historyNotWritten = (from, to) => `Bale ${from} is now ${to} in the sheet, but its history line was not written. Tap ✅ Approve again to finish.`;

/**
 * EDB-2 — has this request already renamed the bale (a run that stopped
 * half-way)? Every row it recorded (the snapshot and numberRows) now carries
 * the NEW number with the same uid and than number, and none the old one.
 * @returns {null|Array<object>} the live rows of the bale, in the recorded order
 */
function alreadyRenamed(aj, fresh, from, to) {
  const recorded = [...(Array.isArray(aj.snapshot) ? aj.snapshot : []), ...(Array.isArray(aj.numberRows) ? aj.numberRows : [])];
  if (!recorded.length) return null;
  const byIndex = new Map((fresh || []).map((r) => [String(r.rowIndex), r]));
  const live = [];
  for (const rec of recorded) {
    const l = byIndex.get(String(rec.rowIndex));
    if (!l || numKey(l.packageNo) === numKey(from) || numKey(l.packageNo) !== numKey(to)) return null;
    if ((Number(l.thanNo) || 0) !== (Number(rec.thanNo) || 0)) return null;
    if (str(rec.baleUid) && !isRow(l, rec.baleUid)) return null;
    live.push(l);
  }
  return live;
}

/**
 * C2 — the history row is store-scoped when another bale keeps the old
 * number. The stores of the bale's rows go with EVERY correction, shared or
 * not: unscoped, a bale in two or more stores records them as its home
 * stores (`was 6061 [IDUMOTA; Lagos]`, review 4 finding A) — its one state
 * label names only one.
 */
function scopeOfRecord(rows, left) {
  const seen = new Map();
  for (const r of rows || []) {
    const w = str(r.warehouse);
    if (w && !seen.has(upper(w))) seen.set(upper(w), w);
  }
  return { shared: (left || []).length > 0, stores: [...seen.values()] };
}

/** The whole bale after the edit: its renamed rows (yards as written) and the added thans. */
function wholeOf(rows, plan, adds) {
  const yards = (rows || []).reduce((s, r) => {
    const yc = (plan.yardChanges || []).find((c) => String(c.rowIndex) === String(r.rowIndex));
    return s + (yc ? yc.to : Number(r.yards) || 0);
  }, 0) + (adds || []).reduce((s, x) => s + (Number(x.yards) || 0), 0);
  return { thans: (rows || []).length + (adds || []).length, yards: Math.round(yards * 10) / 10 };
}

async function auditNumber(aj, approvedBy, plan, from, to, renamed, ident, extra = {}) {
  try {
    await require('../repositories/auditLogRepository').append('edit_bale', {
      packageNo: aj.packageNo, warehouse: aj.warehouse, changes: describePlan(plan),
      label_file_id: aj.label_file_id || '', requestedBy: aj.requestedBy || '',
      numberFrom: from, numberTo: to, rowsRenumbered: renamed,
      design: ident.design, fromDesign: ident.fromDesign, container: ident.container,
      ...extra,
    }, approvedBy);
  } catch (e) { logger.warn(`baleEditService.applyNumber: audit append failed — ${e.message}`); }
}

/**
 * EDB-2 — apply an edit that changes the bale number. Runs under the
 * `bulk_receive_goods` lock, taken by `apply` (never here: it is not
 * re-entrant). Reads the queue, then the sheet
 * (a request that finishes between the two reads is seen by one of them),
 * re-checks the rule and the holds, renames every row of the bale in ONE
 * write, records the correction in the bale's history, then adds the new
 * thans. A run that stopped half-way is FINISHED by the next Approve of the
 * same request: it never renames twice and never writes the history twice.
 */
async function applyNumber(aj, approvedBy, opts = {}) {
  const from = str(aj.packageNo);
  let pending;
  try {
    pending = await require('../repositories/approvalQueueRepository').getAllPending();
  } catch (e) {
    logger.warn(`baleEditService.applyNumber: queue read failed — ${e.message}`);
    return { ok: false, message: 'Could not check the open requests just now. Try again in a minute.' };
  }
  const fresh = await inventoryRepository.getAll(true);
  const plan = buildPlan(aj.snapshot, aj.edits, aj.numberRows);
  const to = plan.number.to;
  const baleRenumber = require('./baleRenumber');

  // b. A run of this request already renamed the bale: finish it.
  const done = alreadyRenamed(aj, fresh, from, to);
  if (done) return resumeNumber(aj, approvedBy, { fresh, plan, from, to, live: done, baleRenumber });

  const v = await verifySnapshot(aj, fresh);
  if (!v.ok) {
    return { ok: false, message: `Bale ${aj.packageNo} changed since this edit was proposed — ${v.reason}. Open ✏️ Edit Bale again and re-check it against the label.` };
  }
  const scope = numberScope(fresh, aj);
  const snapIdx = new Set((aj.snapshot || []).map((r) => String(r.rowIndex)));
  const extra = scope.rows.filter((r) => !snapIdx.has(String(r.rowIndex)));
  const recorded = Array.isArray(aj.numberRows) ? aj.numberRows : [];
  let scopeReason = '';
  if (extra.length !== recorded.length) scopeReason = `it had ${snapIdx.size + recorded.length} thans in all, now ${scope.rows.length}`;
  else {
    for (const rec of recorded) {
      const l = extra.find((r) => String(r.rowIndex) === String(rec.rowIndex));
      if (!l || upper(l.packageNo) !== upper(rec.packageNo) || (str(rec.baleUid) && !isRow(l, rec.baleUid))) {
        scopeReason = `the than on row ${rec.rowIndex} is no longer the one it was`;
        break;
      }
    }
  }
  if (scopeReason) {
    return { ok: false, message: `Bale ${from} changed since this edit was proposed — ${scopeReason}. Open ✏️ Edit Bale again and re-check it against the label.` };
  }
  const problem = numberProblem({
    to, from, scopeRows: scope.rows, allRows: fresh, pending,
    selfRequestId: opts.requestId || '', self: { packageNo: aj.packageNo, warehouse: aj.warehouse },
  });
  if (problem) {
    if (problem.code === 'incoming') {
      // At approval the way on is longer than at the door: say it once, in full.
      return { ok: false, message: problem.message.replace(/ Decide that one first\.$/, '') + WAIT_INCOMING, code: problem.code };
    }
    return { ok: false, message: problem.message + (problem.code === 'taken' ? DEAD_END : ''), code: problem.code };
  }

  // The new thans take the next than numbers of the WHOLE bale, as it is now.
  const base = scope.rows.reduce((m, r) => Math.max(m, Number(r.thanNo) || 0), 0);
  plan.adds.forEach((x, i) => { x.thanNo = base + 1 + i; });

  const now = new Date().toISOString();
  const updates = [];
  let changedRows = 0;
  for (const r of scope.rows) {
    const cells = { packageNo: to };
    // One bale, one identity: the header goes on every row of it.
    if (plan.header.design) cells.design = plan.header.design;
    if (plan.header.shade) cells.shade = plan.header.shade;
    if (plan.header.indent) cells.indent = plan.header.indent;
    const yc = plan.yardChanges.find((c) => String(c.rowIndex) === String(r.rowIndex));
    if (yc) cells.yards = yc.to;
    if (Object.keys(cells).length > 1) changedRows += 1;
    cells.updatedAt = now;
    updates.push({ rowIndex: r.rowIndex, cells });
  }
  const mineRows = scope.rows.filter((r) => snapIdx.has(String(r.rowIndex)));
  const tpl = mineRows.find((r) => String(r.rowIndex) === String((aj.snapshot[0] || {}).rowIndex)) || mineRows[0] || scope.rows[0];
  const price = await priceOfAdded(tpl, plan, mineRows);
  const appends = plan.adds.map((x) => newThanRow(tpl, plan, x, now, to, price));

  // 1. The rename — one write.
  await inventoryRepository.applyBaleEdit({ updates, appends: [] });

  // 2. The history, at once: the bale is renamed, its past must follow it.
  const first = tpl || {};
  const ident = {
    design: plan.header.design || first.design, fromDesign: first.design,
    container: str(aj.arrivalBatch || first.arrivalBatch),
  };
  const available = scope.rows.find((r) => str(r.status).toLowerCase() === 'available');
  const at = available || scope.rows[0] || {};
  const state = require('./baleMovementLog').stateLabel(available ? 'available' : at.status, at.warehouse);
  const written = await baleRenumber.record({
    from, to, ...ident,
    shade: plan.header.shade || first.shade,
    thans: scope.rows.length + appends.length, state, user: approvedBy,
    ...scopeOfRecord(scope.rows, scope.left),
  });
  const historyMissing = !written;

  // 3. The new thans. A failure here is finished by the next Approve.
  if (appends.length) {
    try {
      await inventoryRepository.applyBaleEdit({ updates: [], appends });
    } catch (e) {
      logger.error(`edit_bale: ${from} → ${to} renamed, but the new than(s) were not added — ${e.message}`);
      return { ok: false, message: `Bale ${from} is now ${to} in the sheet, but the new than(s) were not added. Tap ✅ Approve again to add them.` };
    }
  }
  // The past must follow the bale: without its history line the request
  // stays open, and the next Approve writes it (resumeNumber).
  if (historyMissing) {
    logger.error(`edit_bale: ${from} → ${to} renamed, but the history line was not written — waits for the next Approve`);
    return { ok: false, message: historyNotWritten(from, to) };
  }

  await auditNumber(aj, approvedBy, plan, from, to, scope.rows.length, ident);
  logger.info(`edit_bale: bale ${from} is now ${to} @ ${aj.warehouse} — ${scope.rows.length} row(s) renumbered, ${changedRows} updated, ${appends.length} appended, by ${approvedBy}`);
  return {
    ok: true, plan, updated: changedRows, appended: appends.length,
    number: { from, to }, renamed: scope.rows.length, left: scope.left.length, historyMissing,
    whole: wholeOf(scope.rows, plan, plan.adds),
  };
}

/**
 * Finish a correction a run of this same request began: the rows already
 * carry the new number (it is this bale's), so the rule is not checked
 * again. Adds the planned thans still missing, writes the history row if
 * it is not there, the audit line, and reports as a normal run.
 */
async function resumeNumber(aj, approvedBy, { fresh, plan, from, to, live, baleRenumber }) {
  const recordedIdx = new Set(live.map((r) => String(r.rowIndex)));
  // The other bale that kept the old identity, if any.
  const left = (fresh || []).filter((r) => !recordedIdx.has(String(r.rowIndex)) && baleKey(r) === aj.baleKey);
  const snapIdx = new Set((aj.snapshot || []).map((r) => String(r.rowIndex)));
  const mineRows = live.filter((r) => snapIdx.has(String(r.rowIndex)));
  const tpl = mineRows.find((r) => String(r.rowIndex) === String(((aj.snapshot || [])[0] || {}).rowIndex)) || mineRows[0] || live[0];
  const first = tpl || {};
  const ident = {
    design: plan.header.design || first.design,
    fromDesign: str(((aj.snapshot || [])[0] || {}).design) || first.design,
    container: str(aj.arrivalBatch || first.arrivalBatch),
  };

  // The new thans: numbered after the bale's recorded rows, as the first run did.
  const base = live.reduce((m, r) => Math.max(m, Number(r.thanNo) || 0), 0);
  plan.adds.forEach((x, i) => { x.thanNo = base + 1 + i; });
  const have = new Set((fresh || [])
    .filter((r) => numKey(r.packageNo) === numKey(to) && upper(r.warehouse) === upper(first.warehouse))
    .map((r) => Number(r.thanNo) || 0));
  const now = new Date().toISOString();
  const missing = plan.adds.filter((x) => !have.has(x.thanNo));

  // The history row, unless the first run wrote it.
  let moves;
  try {
    moves = await require('../repositories/baleMovementsRepository').getAllStrict();
  } catch (e) {
    logger.warn(`baleEditService.resumeNumber: history read failed — ${e.message}`);
    return { ok: false, message: `Bale ${from} is already ${to} in the sheet. Could not read its history just now. Tap ✅ Approve again in a minute.` };
  }
  const hasRow = moves.some((m) => {
    if (!baleRenumber.isRenumber(m) || numKey(m.baleNo) !== numKey(to)) return false;
    const p = baleRenumber.parseRef(m.ref);
    return !!p && numKey(p.from) === numKey(from)
      && upper(m.design) === upper(ident.design) && upper(m.container) === upper(ident.container);
  });
  let historyMissing = false;
  if (!hasRow) {
    const available = live.find((r) => str(r.status).toLowerCase() === 'available');
    const at = available || live[0] || {};
    const state = require('./baleMovementLog').stateLabel(available ? 'available' : at.status, at.warehouse);
    const written = await baleRenumber.record({
      from, to, ...ident,
      shade: plan.header.shade || first.shade,
      thans: live.length + plan.adds.length, state, user: approvedBy,
      ...scopeOfRecord(live, left),
    });
    historyMissing = !written;
  }

  if (missing.length) {
    try {
      const price = await priceOfAdded(tpl, plan, mineRows);
      await inventoryRepository.applyBaleEdit({ updates: [], appends: missing.map((x) => newThanRow(tpl, plan, x, now, to, price)) });
    } catch (e) {
      logger.error(`edit_bale: resume ${from} → ${to}: the new than(s) were not added — ${e.message}`);
      return { ok: false, message: `Bale ${from} is now ${to} in the sheet, but the new than(s) were not added. Tap ✅ Approve again to add them.` };
    }
  }
  if (historyMissing) {
    logger.error(`edit_bale: resume ${from} → ${to}: the history line was not written — waits for the next Approve`);
    return { ok: false, message: historyNotWritten(from, to) };
  }
  // The audit line says what THIS approval did; the cells were written by the earlier run.
  await auditNumber(aj, approvedBy, plan, from, to, live.length, ident, { resumed: true, appended: missing.length, historyWritten: !hasRow });
  logger.info(`edit_bale: bale ${from} → ${to} finished by a repeat approval — ${missing.length} than(s) added, history ${hasRow ? 'already there' : 'written'}, by ${approvedBy}`);
  return {
    ok: true, plan, updated: 0, appended: missing.length,
    number: { from, to }, renamed: live.length, left: left.length, historyMissing, resumed: true,
    whole: { thans: live.length + plan.adds.length, yards: Math.round((live.reduce((s, r) => s + (Number(r.yards) || 0), 0) + plan.adds.reduce((s, x) => s + x.yards, 0)) * 10) / 10 },
  };
}

module.exports = {
  EDITABLE_HEADER, MAX_YARDS,
  snapshotOf, groupPhysical, parseYards, buildPlan, describePlan, verifySnapshot, apply,
  // EDB-2
  normaliseNumber, numberScope, numberProblem, requestNamesBale, numberKey: numKey,
};
