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
const mutex = require('../utils/asyncMutex');
const stockImport = require('./stockImportService');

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
 * @param {{header?:object, yards?:object, add?:Array<{yards:number}>}} edits
 */
function buildPlan(snapshot, edits = {}) {
  const snap = Array.isArray(snapshot) ? snapshot : [];
  const first = snap[0] || {};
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
  const maxThan = snap.reduce((m, r) => Math.max(m, r.thanNo), 0);
  const adds = (edits.add || []).map((a) => parseYards(a && a.yards)).filter((y) => y != null)
    .map((yards, i) => ({ thanNo: maxThan + 1 + i, yards }));
  const beforeYards = snap.reduce((s, r) => s + r.yards, 0);
  const afterYards = beforeYards
    - yardChanges.reduce((s, c) => s + c.from, 0) + yardChanges.reduce((s, c) => s + c.to, 0)
    + adds.reduce((s, a) => s + a.yards, 0);
  const round = (n) => Math.round(n * 10) / 10;
  // EDB-2 — the bale number itself (column A). 0746 is 746: no change.
  let number = null;
  if (edits.number != null && str(edits.number) !== '') {
    const n = normaliseNumber(edits.number);
    if (n.ok && numKey(n.value) !== numKey(first.packageNo)) number = { from: str(first.packageNo), to: n.value };
  }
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
      || (s.baleUid && l.baleUid !== s.baleUid)) {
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
  // EDB-2 — a change of the bale number runs on its own path, under the
  // same lock as a container upload: the two can never both read a number
  // as free and both write it.
  if (buildPlan(aj.snapshot, aj.edits).number) {
    return mutex.runExclusive('bulk_receive_goods', () => applyNumber(aj, approvedBy, opts));
  }
  const v = await verifySnapshot(aj);
  if (!v.ok) {
    return { ok: false, message: `Bale ${aj.packageNo} changed since this edit was proposed — ${v.reason}. Open ✏️ Edit Bale again and re-check it against the label.` };
  }
  const plan = buildPlan(aj.snapshot, aj.edits);
  if (!plan.changeCount) return { ok: false, message: 'Nothing to change.' };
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
  const appends = plan.adds.map((a) => ({
    packageNo: tpl.packageNo, indent: plan.header.indent || tpl.indent, csNo: tpl.csNo,
    design: plan.header.design || tpl.design, shade: plan.header.shade || tpl.shade,
    thanNo: a.thanNo, yards: a.yards, status: 'available',
    warehouse: tpl.warehouse, pricePerYard: tpl.pricePerYard, dateReceived: tpl.dateReceived,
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
 * The card's rows are the bale in its store; a than sold from another store
 * (or moved there) keeps the bale's design | number | container and the day
 * it was received. A row with the same key in another store and another
 * received day is ANOTHER bale that happens to share the number: it keeps it.
 * Every status counts (available, sold, in transit).
 * @param {Array<object>} allRows inventoryRepository.getAll()
 * @param {{packageNo:string, warehouse:string, baleKey:string}} aj
 * @returns {{rows:Array<object>, left:Array<object>}}
 */
function numberScope(allRows, aj) {
  const all = allRows || [];
  const a = aj || {};
  const mine = all.filter((r) => upper(r.packageNo) === upper(a.packageNo)
    && upper(r.warehouse) === upper(a.warehouse) && baleKey(r) === a.baleKey);
  const dates = new Set(mine.map((r) => str(r.dateReceived)).filter(Boolean));
  const rows = [];
  const left = [];
  for (const r of all) {
    if (baleKey(r) !== a.baleKey) continue;
    if (upper(r.warehouse) === upper(a.warehouse) || dates.has(str(r.dateReceived))) rows.push(r);
    else left.push(r);
  }
  return { rows, left };
}

/**
 * Does a pending request name this bale number? Reads every place a request
 * keeps bale numbers (sale and return items, a sell batch, whole bales, a
 * transfer's lines, dispatch, receipts and reports, a receipt's bales).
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
  for (const it of Array.isArray(a.items) ? a.items : []) if (it) see(it.packageNo, it.warehouse);
  seeList(a.packageNos);
  seeList(a.wholeBales);
  seeList(a.bales);
  for (const l of Array.isArray(a.lines) ? a.lines : []) if (l) seeList(l.bales);
  if (a.pendingDispatch) seeList(a.pendingDispatch.bales);
  for (const d of Array.isArray(a.dispatched) ? a.dispatched : []) if (d) seeList(d.bales);
  seeList(a.receivedBales);
  for (const r of Array.isArray(a.receiptReports) ? a.receiptReports : []) if (r) seeList(r.bales);
  return hit ? { warehouses: [...whs] } : false;
}

const RECEIVE_ACTIONS = new Set(['receive_goods', 'bulk_receive_goods']);

function statusWord(rows) {
  const st = new Set((rows || []).map((r) => str(r.status).toLowerCase() || 'available'));
  if (st.has('available')) return 'on the shelf';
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
    const parts = [place.warehouse || '',
      place.design ? `design ${place.design}` : '',
      place.shade ? `shade ${place.shade}` : '',
      place.arrivalBatch ? `container ${place.arrivalBatch}` : '',
      statusWord(atPlace)].filter(Boolean);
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
      // A staged file that is not on the row cannot be read here; its own
      // executor re-checks every number at approval.
      asks = (Array.isArray(aj.bales) ? aj.bales : []).some((b) => b && numKey(typeof b === 'object' ? b.packageNo : b) === k);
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
      return { code: 'transit', requestId: p.requestId, message: `Bale ${from} is on the road (transfer ${shortRequestRef(p.requestId)}). Correct its number after it is received.` };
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

/** A than appended by an edit: intake fields copied from its bale-mates. */
function newThanRow(tpl, plan, a, now, packageNo) {
  return {
    packageNo, indent: plan.header.indent || tpl.indent, csNo: tpl.csNo,
    design: plan.header.design || tpl.design, shade: plan.header.shade || tpl.shade,
    thanNo: a.thanNo, yards: a.yards, status: 'available',
    warehouse: tpl.warehouse, pricePerYard: tpl.pricePerYard, dateReceived: tpl.dateReceived,
    soldTo: '', soldDate: '', netMtrs: '', netWeight: '', updatedAt: now,
    productType: '',
    baleUid: idGenerator.baleUid(packageNo), addedAt: now,
    grnId: tpl.grnId || '', binLocation: '', arrivalBatch: tpl.arrivalBatch || '',
    designCategory: tpl.designCategory || '',
  };
}

/**
 * EDB-2 — apply an edit that changes the bale number. Runs under the
 * `bulk_receive_goods` lock (see `apply`). Re-reads the sheet and the queue,
 * re-checks the rule and the holds, then writes every row of the bale in ONE
 * call and records the correction in the bale's history.
 */
async function applyNumber(aj, approvedBy, opts = {}) {
  const from = str(aj.packageNo);
  const fresh = await inventoryRepository.getAll(true);
  const v = await verifySnapshot(aj, fresh);
  if (!v.ok) {
    return { ok: false, message: `Bale ${aj.packageNo} changed since this edit was proposed — ${v.reason}. Open ✏️ Edit Bale again and re-check it against the label.` };
  }
  const plan = buildPlan(aj.snapshot, aj.edits);
  const to = plan.number.to;
  const scope = numberScope(fresh, aj);
  const snapIdx = new Set((aj.snapshot || []).map((r) => String(r.rowIndex)));
  const extra = scope.rows.filter((r) => !snapIdx.has(String(r.rowIndex)));
  const recorded = Array.isArray(aj.numberRows) ? aj.numberRows : [];
  let scopeReason = '';
  if (extra.length !== recorded.length) scopeReason = `it had ${snapIdx.size + recorded.length} thans in all, now ${scope.rows.length}`;
  else {
    for (const rec of recorded) {
      const l = extra.find((r) => String(r.rowIndex) === String(rec.rowIndex));
      if (!l || upper(l.packageNo) !== upper(rec.packageNo) || (str(rec.baleUid) && str(l.baleUid) !== str(rec.baleUid))) {
        scopeReason = `the than on row ${rec.rowIndex} is no longer the one it was`;
        break;
      }
    }
  }
  if (scopeReason) {
    return { ok: false, message: `Bale ${from} changed since this edit was proposed — ${scopeReason}. Open ✏️ Edit Bale again and re-check it against the label.` };
  }
  let pending;
  try {
    pending = await require('../repositories/approvalQueueRepository').getAllPending();
  } catch (e) {
    logger.warn(`baleEditService.applyNumber: queue read failed — ${e.message}`);
    return { ok: false, message: 'Could not check the open requests just now. Try again in a minute.' };
  }
  const problem = numberProblem({
    to, from, scopeRows: scope.rows, allRows: fresh, pending,
    selfRequestId: opts.requestId || '', self: { packageNo: aj.packageNo, warehouse: aj.warehouse },
  });
  if (problem) return { ok: false, message: problem.message, code: problem.code };

  const now = new Date().toISOString();
  const updates = [];
  let changedRows = 0;
  let cellCount = 0;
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
    cellCount += Object.keys(cells).length;
    updates.push({ rowIndex: r.rowIndex, cells });
  }
  const mineRows = scope.rows.filter((r) => snapIdx.has(String(r.rowIndex)));
  const tpl = mineRows.find((r) => String(r.rowIndex) === String((aj.snapshot[0] || {}).rowIndex)) || mineRows[0] || scope.rows[0];
  const appends = plan.adds.map((a) => newThanRow(tpl, plan, a, now, to));
  const res = await inventoryRepository.applyBaleEdit({ updates, appends });
  if (!res || Number(res.updatedCells) < cellCount) {
    logger.error(`edit_bale: ${from} → ${to} wrote ${res && res.updatedCells} of ${cellCount} cell(s)`);
    return { ok: false, message: `The sheet did not take the new number on every row of bale ${from}. Check the bale in the sheet before approving again.` };
  }

  const first = tpl || {};
  const available = scope.rows.find((r) => str(r.status).toLowerCase() === 'available');
  const at = available || scope.rows[0] || {};
  const state = require('./baleMovementLog').stateLabel(available ? 'available' : at.status, at.warehouse);
  const written = await require('./baleRenumber').record({
    from, to,
    design: plan.header.design || first.design, fromDesign: first.design,
    container: str(aj.arrivalBatch || first.arrivalBatch),
    shade: plan.header.shade || first.shade,
    thans: scope.rows.length + appends.length, state, user: approvedBy,
  });
  const historyMissing = !written;
  try {
    await require('../repositories/auditLogRepository').append('edit_bale', {
      packageNo: aj.packageNo, warehouse: aj.warehouse, changes: describePlan(plan),
      label_file_id: aj.label_file_id || '', requestedBy: aj.requestedBy || '',
      numberFrom: from, numberTo: to, rowsRenumbered: scope.rows.length,
    }, approvedBy);
  } catch (e) { logger.warn(`baleEditService.applyNumber: audit append failed — ${e.message}`); }
  logger.info(`edit_bale: bale ${from} is now ${to} @ ${aj.warehouse} — ${scope.rows.length} row(s) renumbered, ${changedRows} updated, ${appends.length} appended, by ${approvedBy}${historyMissing ? ' (history line NOT written)' : ''}`);
  return {
    ok: true, plan, updated: changedRows, appended: appends.length,
    number: { from, to }, renamed: scope.rows.length, left: scope.left.length, historyMissing,
  };
}

module.exports = {
  EDITABLE_HEADER, MAX_YARDS,
  snapshotOf, groupPhysical, parseYards, buildPlan, describePlan, verifySnapshot, apply,
  // EDB-2
  normaliseNumber, numberScope, numberProblem, requestNamesBale, numberKey: numKey,
};
