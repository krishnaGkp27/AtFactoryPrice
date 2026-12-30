'use strict';

/**
 * consistencySentinel — SEN-1 (owner-approved plan, specs/DATA-INTEGRITY_PLAN.md §2).
 *
 * READ-ONLY cross-sheet invariant checker. The 07-Aug audit found that
 * every existing repair was written reactively AFTER a corruption was
 * noticed, and that nothing at runtime ever cross-reads the sheets. This
 * service asks the questions nothing asked, on a schedule and on
 * demand — and only ever REPORTS. It never fixes, never writes a sheet
 * row (AuditLog run-summary aside), so a Sentinel bug can annoy but
 * never corrupt.
 *
 * The checks:
 *   C1 every sold Inventory row (from the BMV-1 cutoff) has a `sale`
 *      movement row — a swallowed movement append is otherwise invisible;
 *   C2 every `return` movement traces to an APPROVED return/revert in the
 *      ApprovalQueue near its date (corrections excluded) — enforces at
 *      runtime what the Supply Ledger's credit side only trusts;
 *   C3 in_transit rows ↔ open transfers, both directions, by bale_uid —
 *      the stranded-on-the-road detector;
 *   C4 exactly one Current flag per bale in BaleMovements — the 0-flag /
 *      2-flag crash modes its own docblock predicts;
 *   C5 every soldTo resolves to a real customer (canonical or alias) — a
 *      phantom customer is caught at fork time, not invoice time;
 *   C6 duplicate LIVE printed numbers per warehouse — reuses
 *      baleAuditReport's own computeDuplicates (one implementation);
 *   C7 requestId uniqueness across ALL approval families — the
 *      restart-counter collision class beyond TR-* ids;
 *   C8 pending SALE requests whose stock is already gone (APF-1);
 *   C9 every sold row's SoldDate normalises — ISC-1 §2a, the hand-edit
 *      alarm (AGGREGATED: a total plus a few examples, never per row);
 *   C10 every real bale_uid sits on exactly one row — ISC-1 §2e;
 *   C11 one spelling per shade inside a design — ISC-1 §2c (`4-5` vs `4-5.`);
 *   C12 a bale switch (EDB-3) or a sale correction (EDB-4) that is
 *      REJECTED or still WAITING while the sheet or the bale history shows
 *      it written;
 *   C13 one `switch` (or `salemove`) history row per bale per request —
 *      two (two bot processes during a deploy) are reported;
 *   C14 an open transfer whose rows (by row id) no longer carry a number the
 *      transfer names — the stock changed under the load (EDB-3 §6);
 *   C15 a dispatch that was started and did not finish (EDB-3);
 *   C16 live stock (any row that is not sold) at a warehouse Settings
 *      WAREHOUSES_REMOVED marks removed (WH-R1).
 *
 * A CHECKER MUST NOT ACCUSE LEGITIMATE STATES (SEN-1b adversarial
 * review, 07-Aug-2026 — 17 confirmed findings fixed before deploy):
 *   - a failed sheet read ABORTS the sweep instead of masquerading as an
 *     empty sheet (which made every sold row look movement-less);
 *   - rows/movements written within the GRACE window are skipped — the
 *     writers are multi-call (flip sheet → append movement → resolve
 *     queue row), so a sweep landing mid-write saw perfectly healthy
 *     operations as drift;
 *   - C1 tolerates container backfill (a sale movement frozen with a
 *     blank container still matches after arrival_batch is stamped);
 *   - cutoff comparisons only trust REAL ISO days — normDay returns raw
 *     junk unparsed, which sorted "TBD" after the cutoff;
 *   - the queue is read ONCE (getAllWithRowIndex), so a row resolving
 *     between two reads cannot appear as its own duplicate;
 *   - reports ship via sendLong (the 4096-char cap silently ate the
 *     report on exactly the worst nights).
 *
 * Findings go to admin DMs + one AuditLog summary row. Silent when clean.
 * The nightly DM is COLLAPSED (failing checks + a count of the clean ones)
 * with 🔽 Show all / 🔼 Show issues only buttons handled by dataHealthFlow
 * (`snt:dm:*`, session-free). Settings: SENTINEL_ENABLED (0 disables), SENTINEL_HOUR (Lagos hour of
 * the daily run).
 */

const inventoryRepository = require('../repositories/inventoryRepository');
const baleMovementsRepository = require('../repositories/baleMovementsRepository');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const settingsRepository = require('../repositories/settingsRepository');
const auditLogRepository = require('../repositories/auditLogRepository');
const inventoryAudit = require('./inventoryAudit');
const dailyRun = require('./dailyRun');
const { normDay } = require('../utils/dates');
const fmtDate = require('../utils/formatDate');
const config = require('../config');
const logger = require('../utils/logger');
const { upper } = require('../utils/text');

/** BMV-1 went live 03-Aug-2026 — movement-backed checks start there. */
const BMV_CUTOFF = '2026-08-03';
const TZ = 'Africa/Lagos';
/** Writes are multi-call; anything this fresh may still be mid-flight. */
const GRACE_MS = 5 * 60 * 1000;
/** C2 — an approved return executes within this many days of resolution. */
const RETURN_WINDOW_DAYS = 2;


/** One physical bale — STK-E1: the canonical identity. */
function baleKey(design, pkg, container) {
  return require('./baleIdentity').baleKeyOf(design, pkg, container);
}

/** A REAL ISO calendar day — normDay hands back raw junk unparsed. */
function isIsoDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const m = Number(s.slice(5, 7));
  const d = Number(s.slice(8, 10));
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

/** Was this timestamp written inside the in-flight grace window? */
function isRecent(ts, now) {
  const ms = Date.parse(String(ts || ''));
  return isFinite(ms) && (now - ms) < GRACE_MS;
}

/**
 * EDB-2 — the movement rows, each read as the bale it is about TODAY: a
 * ✏️ Edit Bale correction rewrites the number on every Inventory row of the
 * bale, while the rows already in BaleMovements keep the old one. Each row
 * keeps its own `written` identity for checks that compare it with records
 * written at the same moment (an approved request).
 */
function asOfToday(movements, { plain = false } = {}) {
  const current = require('./baleRenumber').resolver(movements);
  // EDB-4 — `plain`: follow number corrections only. A sale correction moves
  // SALES to another bale; it does not rename a bale, so a check about the
  // label's own bookkeeping (the Current flags) reads every row, a sale row
  // included, under the number it was written for.
  return (movements || []).map((m) => ({
    ...m, ...current(plain ? { ...m, forSale: false } : m), written: { design: m.design, baleNo: m.baleNo, container: m.container },
  }));
}

/* ───────────────────────────── the checks ───────────────────────────── */

/** C1 — sold rows without a matching `sale` movement (post-cutoff). */
function checkSoldHaveSaleMovements({ inventory, movements, now }) {
  const exact = new Set();
  const blankContainer = new Set(); // design|pkg of sales logged pre-backfill
  const anyContainer = new Set();
  for (const m of asOfToday(movements)) {
    if (m.kind !== 'sale') continue;
    const { looseKey } = require('./baleIdentity');
    exact.add(baleKey(m.design, m.baleNo, m.container));
    anyContainer.add(looseKey(m.design, m.baleNo));
    if (!upper(m.container)) blankContainer.add(looseKey(m.design, m.baleNo));
  }
  const findings = [];
  const seen = new Set();
  for (const r of inventory) {
    if (r.status !== 'sold') continue;
    const day = normDay(r.soldDate);
    // Only REAL post-cutoff days are in scope: junk/legacy dates predate
    // the movement log and must not be accused of a swallowed append.
    if (!isIsoDay(day) || day < BMV_CUTOFF) continue;
    if (isRecent(r.updatedAt, now)) continue; // movement append may be in flight
    const k = baleKey(r.design, r.packageNo, r.arrivalBatch);
    if (seen.has(k)) continue;
    seen.add(k);
    if (exact.has(k)) continue;
    const dp = require('./baleIdentity').looseKey(r.design, r.packageNo);
    // Container drift (§1b divergence 8): the movement's container is
    // frozen at sale time; a later arrival_batch backfill must not turn a
    // logged sale into an accusation — and vice versa.
    if (blankContainer.has(dp)) continue;
    if (!upper(r.arrivalBatch) && anyContainer.has(dp)) continue;
    findings.push(`Bale ${r.packageNo} (${r.design}) sold ${fmtDate.short(day)} to ${r.soldTo || '—'} — no sale movement logged`);
  }
  return findings;
}

/** C2 — `return` movements with no approved return/revert near their date. */
function checkReturnsAreApproved({ movements, resolved, now }) {
  // pkg → resolution days ('' = unknown day, matches any date).
  const approvedOn = new Map();
  const note = (pkg, day) => {
    const k = upper(pkg);
    if (!k) return;
    if (!approvedOn.has(k)) approvedOn.set(k, new Set());
    approvedOn.get(k).add(day);
  };
  for (const q of resolved) {
    if (String(q.status || '').toLowerCase() !== 'approved') continue;
    const aj = q.actionJSON || {};
    const day = isIsoDay(normDay(q.resolvedAt)) ? normDay(q.resolvedAt) : '';
    // A return's history row is dated the day the goods came BACK
    // (`returnedOn`, picked on the return card), which may lie well before the
    // approval: both days count as the request's.
    const own = normDay(aj.returnedOn);
    const noteReturn = (pkg) => { note(pkg, day); if (isIsoDay(own) && own !== day) note(pkg, own); };
    // RET-4 — `return_thans` is an approved return too. Without it every
    // movement the multi-than card writes would be accused on every sweep
    // once it aged past the recency window.
    if (aj.action === 'return_than' || aj.action === 'return_package'
        || aj.action === 'return_thans') {
      noteReturn(aj.packageNo);
    } else if (aj.action === 'return_bundle') {
      // RET-5 — the typed return (`Return 771, 779, 6189/5`), since 20-Oct-2026
      // the door every typed return goes through: one item per than, each with
      // its bale. It was missing here, so every approved typed return was
      // reported once it aged past the recency window.
      if (Array.isArray(aj.items)) for (const it of aj.items) noteReturn(it && it.packageNo);
    } else if (aj.action === 'revert_sale_bundle') {
      if (Array.isArray(aj.items)) for (const it of aj.items) note(it.packageNo, day);
      // The revert executes against the ORIGINAL sale_bundle's items too.
      if (aj.saleRefId) {
        const orig = resolved.find((o) => String(o.requestId) === String(aj.saleRefId));
        const oj = (orig && orig.actionJSON) || {};
        if (Array.isArray(oj.items)) for (const it of oj.items) note(it.packageNo, day);
      }
    }
  }
  const near = (a, b) => {
    if (!a || !b) return true; // unknown day — stay lenient, never accuse
    const diff = Math.abs(Date.parse(a) - Date.parse(b));
    return diff <= RETURN_WINDOW_DAYS * 86400000;
  };
  // EDB-2 — a request names the bale by the number it carried when the
  // request was raised, and its return row is written under the number the
  // bale carries when it executes. A revert approved after a ✏️ Edit Bale
  // correction returns the bale under its NEW number, so every number the
  // bale has carried counts as the bale's.
  const today = asOfToday(movements);
  const aliases = new Map(); // current identity → every number written for it
  for (const m of today) {
    const k = baleKey(m.design, m.baleNo, m.container);
    if (!aliases.has(k)) aliases.set(k, new Set());
    aliases.get(k).add(upper(m.written.baleNo));
    aliases.get(k).add(upper(m.baleNo));
    // EDB-4 — the `salemove` row written for the bale that took another
    // bale's sales reads `was <old> @ <store>`: a revert of one of those
    // sales names the old number, so it counts as this bale's too. The row
    // written for the old bale (`sales to …`) does not parse: no alias.
    const kind = String(m.kind || '').toLowerCase();
    if (kind === 'renumber' || kind === require('./baleRenumber').SALE_MOVE_KIND) {
      const p = require('./baleRenumber').parseRef(m.ref);
      if (p) aliases.get(k).add(upper(p.from));
    }
  }
  const findings = [];
  for (const m of today) {
    if (m.kind !== 'return') continue;
    const day = normDay(m.movedOn || m.timestamp);
    if (isIsoDay(day) && day < BMV_CUTOFF) continue;
    if (isRecent(m.timestamp, now)) continue; // queue row flip may lag the movement
    const names = aliases.get(baleKey(m.design, m.baleNo, m.container)) || new Set([upper(m.written.baleNo)]);
    const days = new Set();
    for (const n of names) for (const d of (approvedOn.get(n) || [])) days.add(d);
    if (days.size && [...days].some((d) => near(d, isIsoDay(day) ? day : ''))) continue;
    findings.push(`Return of Bale ${m.baleNo} (${m.design}, ${m.ref || 'no customer'}, ${fmtDate.short(day) || '?'}) — no approved return found in the queue`);
  }
  return findings;
}

/** C3 — in_transit rows ↔ open transfers, both directions, by bale_uid. */
function checkInTransit({ inventory, pending, now }) {
  const findings = [];
  const openTransfers = pending.filter((q) => {
    const aj = q.actionJSON || {};
    return aj.action === 'transfer_stock' && aj.stage === 'in_transit';
  });
  // TRF-21 — a bale confirmed by an earlier delivery is live at the
  // destination while its transfer stays open for the rest: those uids are
  // no longer a claim on the road in either direction.
  const stillClaimed = (aj) => {
    const got = new Set((Array.isArray(aj.receivedUids) ? aj.receivedUids : []).map(String));
    return (Array.isArray(aj.baleUids) ? aj.baleUids : []).map(String).filter((u) => !got.has(u));
  };
  const claimedUids = new Set();
  let uidlessTransfers = 0;
  for (const q of openTransfers) {
    const aj = q.actionJSON || {};
    if (Array.isArray(aj.baleUids) && aj.baleUids.length) {
      stillClaimed(aj).forEach((u) => claimedUids.add(u));
    } else {
      uidlessTransfers += 1;
    }
  }
  const transitRows = inventory.filter((r) => r.status === 'in_transit');
  const transitUids = new Set(transitRows.map((r) => String(r.baleUid)));
  const recentUids = new Set(inventory.filter((r) => isRecent(r.updatedAt, now)).map((r) => String(r.baleUid)));
  // Direction A: a row on the road that no open transfer claims. A row
  // flipped moments ago may belong to a dispatch still stamping its queue
  // row — the grace window covers that.
  const orphaned = new Map();
  for (const r of transitRows) {
    if (claimedUids.has(String(r.baleUid))) continue;
    if (isRecent(r.updatedAt, now)) continue;
    const k = `${r.packageNo}|${r.design}`;
    if (!orphaned.has(k)) orphaned.set(k, r);
  }
  for (const r of orphaned.values()) {
    findings.push(uidlessTransfers
      ? `Bale ${r.packageNo} (${r.design}) is in_transit → ${r.warehouse} but unverifiable (${uidlessTransfers} open transfer(s) predate uid tracking)`
      : `Bale ${r.packageNo} (${r.design}) is in_transit → ${r.warehouse} with NO open transfer claiming it`);
  }
  // Direction B: a transfer that claims uids no longer on the road —
  // unless those rows changed within the grace window (a receipt landing).
  for (const q of openTransfers) {
    const aj = q.actionJSON || {};
    if (!Array.isArray(aj.baleUids) || !aj.baleUids.length) continue;
    const missing = stillClaimed(aj).filter((u) => !transitUids.has(u));
    if (missing.length && !missing.some((u) => recentUids.has(String(u)))) {
      findings.push(`Transfer ${q.requestId} (${aj.from || '?'} → ${aj.to || '?'}) claims ${missing.length} bale(s) that are not in_transit any more`);
    }
  }
  return findings;
}

/** C4 — exactly one Current=YES movement row per bale. */
function checkCurrentFlags({ movements, now }) {
  const byBale = new Map();
  // EDB-2 — the rows written under a corrected number and the correction
  // row itself are ONE bale, whose one Current row is the correction's.
  // EDB-4 — the flag belongs to the LABEL: an old sale row that a sale
  // correction now reads as the other bale's still counts under the number
  // it was written for (else a legacy row with no container, whose flag the
  // correction leaves up, is reported under the wrong bale every night).
  for (const m of asOfToday(movements, { plain: true })) {
    const k = baleKey(m.design, m.baleNo, m.container);
    if (!byBale.has(k)) byBale.set(k, { label: `${m.baleNo} (${m.design}${m.container ? ` · ${m.container}` : ''})`, current: 0, newest: '' });
    const b = byBale.get(k);
    if (m.current) b.current += 1;
    if (String(m.timestamp || '') > b.newest) b.newest = String(m.timestamp || '');
  }
  const findings = [];
  for (const b of byBale.values()) {
    if (b.current === 1) continue;
    // append clears flags BEFORE appending (by design) — a sweep landing
    // inside that window sees 0 flags on a healthy bale. Grace covers it.
    if (isRecent(b.newest, now)) continue;
    findings.push(b.current === 0
      ? `Bale ${b.label} has NO Current row (crash between flag-clear and append?)`
      : `Bale ${b.label} has ${b.current} Current rows (should be exactly 1)`);
  }
  return findings;
}

/** C5 — sold rows whose soldTo resolves to no customer entity. */
async function checkSoldToResolves({ inventory }) {
  const customerEntity = require('./customerEntity');
  const byName = new Map();
  for (const r of inventory) {
    if (r.status !== 'sold' || !String(r.soldTo || '').trim()) continue;
    const k = String(r.soldTo).trim();
    byName.set(k, (byName.get(k) || 0) + 1);
  }
  const findings = [];
  for (const [name, rows] of byName) {
    let ent;
    // A resolver ERROR is not a phantom customer — skip, never accuse.
    try { ent = await customerEntity.resolve({ name }); } catch (_) { continue; }
    if (!ent) findings.push(`"${name}" on ${rows} sold row(s) matches no customer (canonical or alias)`);
  }
  return findings;
}

/** C6 — duplicate LIVE printed numbers per warehouse (baleAuditReport's own engine). */
async function checkDuplicateLiveNumbers({ inventory }) {
  const { computeDuplicates } = require('./baleAuditReport')._internals;
  const { offenders } = await computeDuplicates(inventory);
  return offenders.map((o) =>
    `Number ${o.packageNo} @ ${o.warehouse} is TWO live bales: ${o.variants.map((v) => `${v.design} (recd ${v.dateReceived || '?'})`).join(' vs ')}`);
}

/**
 * C8 (APF-1, owner report 08-Aug-2026) — pending SALE requests whose stock
 * is already gone: the executed-but-unresolved zombie. A crash between the
 * stock flip and the status flip (the status write is the pipeline's last
 * step) leaves goods sold while the queue row stays pending — showing live
 * Approve buttons for days, like R-9CEB. An hour's grace keeps rows that
 * are mid-enrichment (approved, wizard in progress) out of the findings.
 */
function checkPendingSalesAlreadySold({ inventory, pending, now }) {
  const HOUR = 60 * 60 * 1000;
  // APF-2 — the "stock gone" judgement is shared with the approval handler
  // and the inbox chips (saleStockCheck), so all surfaces agree.
  const { allItemsGone, SALE_ACTIONS } = require('./saleStockCheck');
  const findings = [];
  for (const q of pending) {
    const aj = q.actionJSON || {};
    if (!SALE_ACTIONS.includes(aj.action)) continue;
    const age = now - Date.parse(String(q.createdAt || ''));
    if (!isFinite(age) || age < HOUR) continue;
    const days = Math.floor(age / 86400000);
    if (allItemsGone(aj, inventory)) {
      findings.push(`Request ${q.requestId} is pending${days ? ` for ${days}d` : ''} but every bale in it is already sold/gone — executed-but-unresolved or a duplicate. Open it and use Mark as done or Reject; approving re-runs nothing.`);
      continue;
    }
    // QTA-2 — a bundle whose earlier run flipped some (or all) of its thans
    // and died before the books: not "gone" (the executor restarts it), but
    // an admin must still be told it is waiting.
    if (aj.action === 'sale_bundle' && aj.sold) { // RET-9 — it says so itself, wherever those goods are now
      findings.push(`Request ${q.requestId} is pending${days ? ` for ${days}d` : ''} although its goods left the shelf at an earlier Approve that stopped half-way. Open it and tap Approve once: the bot finishes it, or says what is left to do. Nothing is sold or charged twice.`);
    } else if (aj.action === 'sale_bundle') {
      const own = require('./saleRestart').ownRowsByItem(aj, inventory);
      if (own.length) {
        const total = Array.isArray(aj.items) ? aj.items.length : own.length;
        findings.push(`Request ${q.requestId} is pending${days ? ` for ${days}d` : ''} but ${own.length} of ${total} item(s) are already sold to ${aj.customer || 'its customer'} on ${aj.salesDate || 'its date'} by this request's own earlier run. Open it and Approve once: the bot finishes it — puts them back and sells the whole request afresh, or, if that run already booked the sale, only closes it. Nothing is charged twice.`);
      }
    }
  }
  return findings;
}

/** C7 — requestId uniqueness across every approval family (one read). */
function checkRequestIdUniqueness({ queueRows }) {
  const seen = new Map();
  for (const q of queueRows) {
    const id = String(q.requestId || '').trim();
    if (!id) continue;
    seen.set(id, (seen.get(id) || 0) + 1);
  }
  const findings = [];
  for (const [id, n] of seen) {
    if (n > 1) findings.push(`requestId ${id} appears on ${n} queue rows`);
  }
  return findings;
}

/* ── ISC-1 Phase 1b (specs/ISC-1_INVENTORY_SHEET_CLEANUP.md §4, 1b) — the
 * hand-edit alarm. The 04-Sep-2026 census found a `cashmere 2026-07-27`
 * SoldDate typed by hand AFTER the bot started writing ISO, one bale_uid on
 * two thans, and `4-5` vs `4-5.` inside one design — and nothing at runtime
 * reported any of it. These three read the same parsed snapshot through
 * inventoryAudit: one implementation, shared with the read-only audit
 * script, so the daily DM and the census can never disagree. */

/** C9 — example lines printed under the aggregated total line. */
const C9_EXAMPLES = 5;

/**
 * C9 — sold rows whose SoldDate the bot cannot read: they fall outside
 * every date window and sort after every real day. AGGREGATED: one total
 * line plus up to C9_EXAMPLES example lines, never one line per row (105
 * such rows exist today). Because the lines are aggregated, the check also
 * returns the ROW count — `count` — and every surface that reports a number
 * for a check (DM header and per-check line, 🩺 tile, totalFindings, the
 * AuditLog `sentinel_run` row) reads it through checkCount, so C9 says 105,
 * not "6 lines", and the run-history trend moves as the 2a one-off repairs
 * rows. A BLANK date is not this finding, and junk on an available row is
 * out of scope — inventoryAudit draws both lines.
 *
 * @returns {{count: number, findings: string[]}}
 */
function checkSoldDatesReadable({ inventory }) {
  const bad = inventoryAudit.unparseableSoldDates(inventory);
  if (!bad.length) return { count: 0, findings: [] };
  const shown = bad.slice(0, C9_EXAMPLES);
  const tail = bad.length > shown.length
    ? ` (first ${shown.length} below; scripts/audit-inventory-sheet.js lists them all)` : '';
  const findings = [`${bad.length} sold row(s) carry a SoldDate the bot cannot read — they fall outside every date window${tail}`];
  for (const b of shown) findings.push(`row ${b.rowIndex} · ${b.design}/${b.packageNo} #${b.thanNo} · "${b.soldDate}"`);
  return { count: bad.length, findings };
}

/**
 * How many things a check found. Most checks print one line per finding,
 * so the line count IS the count; an aggregated check (C9) carries the true
 * row count in `count` because its lines are a total plus a few examples.
 * Every number the sentinel reports for a check goes through here.
 *
 * @param {{findings: string[], count?: number}} check
 * @returns {number}
 */
function checkCount(check) {
  return Number.isInteger(check.count) && check.count >= 0 ? check.count : check.findings.length;
}

/**
 * C10 — a real bale_uid on more than one row: uid-scoped operations
 * (transfer pinning, the Postgres mirror, cart keys) treat two thans as
 * one. Synthetic `BAL-LEGACY-<row>` stand-ins are never duplicates — they
 * mean "column R is blank", which is a backfill job, not drift.
 */
function checkUidsUnique({ inventory }) {
  const byRow = new Map(inventory.map((r) => [r.rowIndex, r]));
  return inventoryAudit.duplicateUids(inventory).map((d) => {
    const first = byRow.get(d.rows[0]);
    const thans = d.rows.map((ri) => (byRow.get(ri) ? `#${byRow.get(ri).thanNo}` : '?')).join(', ');
    const bale = first ? ` — ${first.design}/${first.packageNo} thans ${thans}` : '';
    return `bale_uid ${d.baleUid} sits on ${d.rows.length} rows (${d.rows.join(', ')})${bale}`;
  });
}

/**
 * C11 — two spellings of one shade inside a design (`4-5` vs `4-5.`): one
 * shade shows as two chips. Compared per design, case-insensitively, with
 * trailing dots stripped; two genuinely different shades never match, and
 * the same spelling in two designs is two designs' business.
 */
function checkShadeSpellings({ inventory }) {
  const byDesign = new Map();
  for (const v of inventoryAudit.shadeSpellingVariants(inventory)) {
    if (!byDesign.has(v.design)) byDesign.set(v.design, []);
    byDesign.get(v.design).push(v.variants
      .map((x) => `"${x.shade}" (${x.rows.length} row${x.rows.length === 1 ? '' : 's'})`).join(' vs '));
  }
  return [...byDesign].map(([design, groups]) => `${design}: one shade spelled two ways — ${groups.join('; ')}`);
}

/* ── EDB-3 (specs/EDB-3_BALE_SWITCH.md §5, §6, §9) — the bale switch. A
 * switch exchanges the bale number (Inventory column A) between the rows of
 * two bales in ONE write, under the request's own done mark. These three
 * report the states that write must never leave, and that a deploy (two bot
 * processes) or a hand edit can. Read-only, like every check here. */

const numKeyOf = (v) => require('./baleRenumber')._internals.numKey(v);
const pairOf = (aj) => [String((aj && aj.a && aj.a.packageNo) || '').trim(), String((aj && aj.b && aj.b.packageNo) || '').trim()];
const storeKey = (aj) => String((aj && aj.warehouse) || '').trim().toUpperCase();

/**
 * The two kinds of request C12 and C13 watch: the bale switch (EDB-3) and
 * the sale correction (EDB-4, a sale entered on the wrong bale). Both write
 * column A of two bales in ONE write under the request's own done mark, and
 * both leave history rows of their own kind. What differs is said here.
 *
 *   pairKey  two requests that make the SAME exchange. A switch has no
 *            direction (759 ⇄ 756 is 756 ⇄ 759); a correction has one: the
 *            undo (R to W) is another exchange, never this one.
 *   text     the C12 finding: (status, requestId, A, B, store, how) → line
 *   twice    the C13 finding: (m, k, req, rows) → line
 */
const PAIR_KINDS = [
  {
    action: 'switch_bales',
    kind: 'switch',
    service: () => require('./baleSwitch'),
    rowsWitness: 'the rows carry the switched numbers',
    pairKey: (aj) => `${storeKey(aj)}|${pairOf(aj).map(numKeyOf).sort().join('~')}`,
    text: (status, rid, A, B, store, how) => (status === 'pending'
      ? `Bale switch ${rid} (${A} ⇄ ${B} @ ${store}) is still waiting, but it is already written (${how}). Open it and tap ✅ Approve once: it closes the request and changes nothing twice.`
      : `Bale switch ${rid} (${A} ⇄ ${B} @ ${store}) was REJECTED, but the switch is written (${how}). Check bales ${A} and ${B} on the sheet; a switch is undone by the same switch again.`),
    twice: (m, k, req, rows) => `Bale ${m.baleNo} (${m.design}${m.container ? ` · ${m.container}` : ''}) has ${k} switch rows of request ${req} (rows ${rows.join(', ')}) — the switch was logged twice; it happened once. Keep Current on one of them.`,
  },
  {
    action: 'move_bale_sales',
    kind: 'salemove',
    service: () => require('./baleSaleMove'),
    rowsWitness: 'the rows carry the exchanged numbers',
    pairKey: (aj) => { const [W, R] = pairOf(aj).map(numKeyOf); return `${storeKey(aj)}|${W}>${R}`; },
    // rowsOnly: the numbers read exchanged with no mark and no history row of
    // this request: changed by hand. Its Approve RECORDS the change (history,
    // audit line), and it cannot be rejected while the numbers stay exchanged.
    text: (status, rid, W, R, store, how, rowsOnly) => (status === 'pending'
      ? (rowsOnly
        ? `Sale correction ${rid} (${W} → ${R} @ ${store}) is still waiting, and the sheet already shows the numbers of its sales exchanged: no approval of this request wrote that (changed by hand). Open it and tap ✅ Approve: when both bales are otherwise as sent it records the change (bale history, audit line) and writes no stock cell. To drop the request instead, put the two numbers back in the sheet first.`
        : `Sale correction ${rid} (${W} → ${R} @ ${store}) is still waiting, but it is already written (${how}). Open it and tap ✅ Approve once: it closes the request and changes nothing again.`)
      : `Sale correction ${rid} (${W} → ${R} @ ${store}) was REJECTED, but it is written (${how}). Check bales ${W} and ${R} on the sheet; it is undone by the same door typed the other way (${R} to ${W}).`),
    twice: (m, k, req, rows) => `Bale ${m.baleNo} (${m.design}${m.container ? ` · ${m.container}` : ''}) has ${k} sale-correction rows of request ${req} (rows ${rows.join(', ')}): it was logged twice; the correction itself was written once.`,
  },
];

/**
 * C12 — a switch or a sale correction that ended REJECTED, or still waits,
 * although it is written: the request's done mark, a history row of its kind
 * written for it, or every stored row now carrying the exchanged number
 * (the service's `witnesses`). The rows witness alone is not this request's
 * when an APPROVED request of the same exchange has its own mark or history
 * row (the same exchange, approved under another request). A write younger
 * than the grace window may still be closing its request.
 */
function checkSwitchesSettled({ inventory, movements, queueRows, now }) {
  const findings = [];
  for (const k of PAIR_KINDS) {
    const requests = (queueRows || []).filter((q) => (q.actionJSON || {}).action === k.action);
    if (!requests.length) continue;
    const service = k.service();
    const own = (q) => {
      const w = service.witnesses({ aj: q.actionJSON || {}, fresh: inventory, moves: movements, requestId: q.requestId });
      return { w, mine: w.mark || w.history };
    };
    const approvedPairs = new Set();
    for (const q of requests) {
      if (String(q.status || '').toLowerCase() !== 'approved') continue;
      if (own(q).mine) approvedPairs.add(k.pairKey(q.actionJSON));
    }
    for (const q of requests) {
      const status = String(q.status || '').toLowerCase();
      if (status !== 'pending' && status !== 'rejected') continue;
      const aj = q.actionJSON || {};
      const { w, mine } = own(q);
      // The rows alone cannot tell this request's write from any other way the
      // numbers were exchanged (three number corrections do the same): they
      // accuse a request that still WAITS, never one that was rejected.
      const done = mine || (status === 'pending' && w.rows && !approvedPairs.has(k.pairKey(aj)));
      if (!done) continue;
      const user = `approval:${q.requestId}`;
      const written = (movements || []).filter((m) => m && String(m.kind || '').toLowerCase() === k.kind && String(m.user || '').trim() === user);
      if (status === 'pending' && (isRecent(aj.apply && aj.apply.doneAt, now) || written.some((m) => isRecent(m.timestamp, now)))) continue;
      const [A, B] = pairOf(aj);
      const how = [w.mark && 'its done mark', w.history && 'its history rows', w.rows && k.rowsWitness].filter(Boolean).join(', ');
      findings.push(k.text(status, q.requestId, A, B, aj.warehouse || '?', how, !mine));
    }
  }
  return findings;
}

/**
 * C13 — two history rows of one switch (or one sale correction) for one
 * bale. The write is one all-or-nothing batch, so two rows mean it was
 * approved in two bot processes at once (EDB-3 spec §9): the bales were
 * changed once, but the bale has two Current rows (C4 says so too). Readers
 * count the two as one.
 */
function checkSwitchRowsOnce({ movements }) {
  const findings = [];
  for (const k of PAIR_KINDS) {
    const groups = new Map();
    for (const m of movements || []) {
      if (!m || String(m.kind || '').toLowerCase() !== k.kind) continue;
      const user = String(m.user || '').trim();
      if (!user) continue;
      const key = `${user}|${upper(m.design)}|${numKeyOf(m.baleNo)}|${upper(m.container)}`;
      if (!groups.has(key)) groups.set(key, { m, rows: [] });
      groups.get(key).rows.push(m.rowIndex);
    }
    for (const { m, rows } of groups.values()) {
      if (rows.length < 2) continue;
      const req = String(m.user).trim().replace(/^approval:/i, '');
      findings.push(k.twice(m, rows.length, req, rows));
    }
  }
  return findings;
}

/**
 * C14 — an open transfer whose rows no longer carry a number it names. A
 * transfer stores the printed numbers it moves (`bales`) and the rows it
 * moves (`baleUids`, one per than); the park of a dispatch in progress
 * (`pendingDispatch`) stores the same pair. Each row, found by its id, must
 * carry one of those numbers: one that does not had its number changed
 * under the load (a bale switch, a correction, a hand edit). A row not found
 * at all is C3's business; a row changed within the grace window may be
 * mid-write.
 */
function checkTransferNumbers({ inventory, pending, now }) {
  const byUid = new Map();
  for (const r of inventory || []) {
    const u = String(r.baleUid || '').trim();
    if (u && !byUid.has(u)) byUid.set(u, r);
  }
  const findings = [];
  for (const q of pending || []) {
    const aj = q.actionJSON || {};
    if (aj.action !== 'transfer_stock') continue;
    // TRF-26 — a loose than carries the number of the bale it was opened
    // from: the opened bales are named too (never the `t#<i>` tokens).
    const withOpened = (x) => [...(Array.isArray(x.bales) ? x.bales : []), ...(Array.isArray(x.openedBales) ? x.openedBales : [])];
    const claims = [
      { bales: withOpened(aj), uids: aj.baleUids, dispatched: aj.dispatched },
      ...(aj.pendingDispatch ? [{ bales: withOpened(aj.pendingDispatch), uids: aj.pendingDispatch.baleUids, dispatched: aj.pendingDispatch.dispatched }] : []),
    ];
    const odd = new Map(); // number the row carries now → rows
    const named = new Set();
    for (const c of claims) {
      const bales = (Array.isArray(c.bales) ? c.bales : []).map((b) => String(b).trim()).filter((b) => b && !/^t#\d+$/i.test(b));
      const uids = (Array.isArray(c.uids) ? c.uids : []).map((u) => String(u).trim()).filter(Boolean);
      if (!bales.length || !uids.length) continue;
      bales.forEach((b) => named.add(b));
      const want = new Set(bales.map(numKeyOf));
      // TRF-26 (review of step 1) — a load that says where each complete
      // bale sits (`baleAt`) and where its loose thans came from (`looseFrom`)
      // is checked per id: a complete bale's row renumbered to an opened
      // bale of the same load is found. An id it does not cover (a legacy
      // row) is checked against the load's numbers, as before.
      const perUid = require('./transferUnits').expectedNumbersByUid({ dispatched: c.dispatched, baleUids: uids });
      for (const u of uids) {
        const r = byUid.get(u);
        if (!r || isRecent(r.updatedAt, now)) continue;
        if ((perUid.get(u) || want).has(numKeyOf(r.packageNo))) continue;
        const k = String(r.packageNo).trim() || '(blank)';
        if (!odd.has(k)) odd.set(k, []);
        if (!odd.get(k).includes(r.rowIndex)) odd.get(k).push(r.rowIndex);
      }
    }
    if (!odd.size) continue;
    const carry = [...odd].map(([n, rows]) => `${n} (row${rows.length === 1 ? '' : 's'} ${rows.join(', ')})`).join('; ');
    findings.push(`Transfer ${q.requestId} (${aj.from || '?'} → ${aj.to || '?'}) names bale(s) ${[...named].join(', ')}, but rows it moves now carry ${carry} — a bale number changed under an open transfer. Check those rows before the load is received.`);
  }
  return findings;
}

/**
 * C15 — a dispatch that was started and did not finish. An admin's own
 * dispatch notes its bales on the transfer (`pendingDispatch`, marked
 * `direct`) before it moves them, and takes the note off when the load is
 * on the road or the dispatch is refused. A note still there after the
 * grace window means the bot stopped in between. No card draws such a
 * note, yet the transfer holds those bales against a bale switch and a
 * number correction until it is dispatched again or declined.
 */
function checkUnfinishedDispatch({ inventory, pending, now }) {
  const findings = [];
  const uidOf = (r) => String((r && r.baleUid) || '').trim();
  const list = (v) => (Array.isArray(v) ? v : []).map((u) => String(u).trim()).filter(Boolean);
  // Rows another open transfer has on the road: its load, less what it has
  // already received. A stalled note stops no other transfer from picking
  // the same bales, so a row on the road is not always this transfer's.
  const roadOf = new Map(); // row id → the transfer that carries it
  for (const o of pending || []) {
    const oj = (o && o.actionJSON) || {};
    if (oj.action !== 'transfer_stock' || String(oj.stage || '') !== 'in_transit') continue;
    const received = new Set(list(oj.receivedUids));
    for (const u of list(oj.baleUids)) if (!received.has(u) && !roadOf.has(u)) roadOf.set(u, o.requestId);
  }
  for (const q of pending || []) {
    const aj = q.actionJSON || {};
    const pd = aj.action === 'transfer_stock' ? aj.pendingDispatch : null;
    if (!pd || !pd.direct || isRecent(pd.submittedAt, now)) continue;
    const bales = (Array.isArray(pd.bales) ? pd.bales : []).map((b) => String(b).trim()).filter(Boolean);
    // What to do depends on where the bales are. The note is KEPT on purpose
    // when the move may have landed with a lost answer: then the load is on
    // the road while the transfer still reads "waiting for dispatch", and a
    // second dispatch or a decline would leave those rows named by nothing.
    const uids = new Set(list(pd.baleUids));
    const rows = (inventory || []).filter((r) => uids.has(uidOf(r)));
    const state = (r) => String(r.status || '').trim().toLowerCase() || 'available';
    const elsewhere = (r) => (state(r) === 'in_transit' && roadOf.has(uidOf(r)) && String(roadOf.get(uidOf(r))) !== String(q.requestId)
      ? roadOf.get(uidOf(r)) : null);
    const theirs = rows.filter((r) => elsewhere(r));
    const rest = rows.filter((r) => !elsewhere(r));
    const onRoad = rest.some((r) => state(r) === 'in_transit');
    // The move is one write for every row: a row still on the shelf at the
    // source, or on the road with another transfer, says it did not land.
    const onShelf = rows.length > 0 && rows.length >= uids.size
      && rest.every((r) => state(r) === 'available' && upper(r.warehouse) === upper(aj.from));
    // TRF-26 — the opened bales whose loose thans the dispatch carries.
    const opened = (Array.isArray(pd.openedBales) ? pd.openedBales : []).map((b) => String(b).trim()).filter(Boolean);
    const what = opened.length
      ? [bales.length ? `bale(s) ${bales.join(', ')}` : '', `loose thans of ${opened.join(', ')}`].filter(Boolean).join(' and ')
      : `bale(s) ${bales.join(', ') || '?'}`;
    const head = `Transfer ${q.requestId} (${aj.from || '?'} → ${aj.to || '?'}) carries a dispatch of ${what} that was started and did not finish.`;
    const free = 'until then the bales it names cannot be switched or renumbered.';
    if (onRoad) {
      findings.push(`${head} The bales ARE on the road, but the transfer still reads "waiting for dispatch". Do not dispatch it again and do not decline it: tell the developer, the transfer needs a repair.`);
    } else if (onShelf && theirs.length) {
      const nums = [...new Set(theirs.map((r) => String(r.packageNo || '').trim()).filter(Boolean))];
      const refs = [...new Set(theirs.map((r) => String(elsewhere(r))))];
      const all = !rest.length;
      findings.push(`${head} ${all ? 'Its bales' : `Bale(s) ${nums.join(', ') || '?'}`} went on the road with transfer ${refs.join(', ')} since${all ? '' : ', the others are still on the shelf'}. Dispatch this transfer again or decline it: ${free}`);
    } else if (onShelf) {
      findings.push(`${head} The bales are still on the shelf at ${aj.from || '?'}. Dispatch the transfer again or decline it: until then they cannot be switched or renumbered.`);
    } else {
      findings.push(`${head} Where those bales are could not be told from the sheet. Do not decline the transfer before that is known: tell the developer.`);
    }
  }
  return findings;
}

/**
 * C16 — WH-R1: live stock at a removed warehouse. A removed store can take
 * goods back (a return, a sale revert, a restart, a rejected transfer, a
 * receipt): they are accepted, and this says they are there. One line per
 * store, every spelling of it named, rows on the road to it apart. Rows the
 * snapshot leaves out (neither bale number nor design) are not seen. An
 * unreadable mark is ONE line saying the check did not run. Pure.
 * @param {{inventory: object[], removed: {ok:boolean, set?:Set<string>, why?:string}|Set<string>}} ctx
 * @returns {string[]}
 */
function checkRemovedWarehouseStock({ inventory, removed }) {
  const mark = removed instanceof Set ? { ok: true, set: removed } : (removed || { ok: true, set: new Set() });
  if (!mark.ok) {
    return [`The list of removed warehouses (Settings WAREHOUSES_REMOVED) could not be read just now (${mark.why || 'unknown error'}), so this check did not run. Run 🩺 Data Health again in a minute.`];
  }
  if (!mark.set || !mark.set.size) return [];
  const R = require('./warehouseRegistry');
  const unit = require('./unitDisplayService');
  const state = (r) => String((r && r.status) || '').trim().toLowerCase();
  const groups = new Map(); // key → { spellings: Map<spelling, n>, shelf, road, odd: Map<status, rows> }
  for (const r of inventory || []) {
    const k = R.key(r && r.warehouse);
    if (!k || !mark.set.has(k) || state(r) === 'sold') continue;
    if (!groups.has(k)) groups.set(k, { spellings: new Map(), shelf: [], road: [], odd: new Map() });
    const g = groups.get(k);
    const spelt = R.tidy(r.warehouse);
    g.spellings.set(spelt, (g.spellings.get(spelt) || 0) + 1);
    const s = state(r);
    if (s === '' || s === 'available') g.shelf.push(r);
    else if (s === 'in_transit') g.road.push(r);
    else g.odd.set(s, [...(g.odd.get(s) || []), r]);
  }
  if (!groups.size) return [];
  const roster = unit.buildBaleRoster(inventory || []);
  const qty = (rows, k) => unit.formatQty(rows.map((r) => ({ ...r, warehouse: k })), { holding: true, roster });
  const quoted = (list) => {
    const q = list.map((s) => `"${s}"`);
    return q.length > 1 ? `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}` : q.join('');
  };
  const out = [];
  for (const [k, g] of groups) {
    const spellings = [...g.spellings.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'en')).map((e) => e[0]);
    const parts = [];
    if (g.shelf.length) parts.push(`${qty(g.shelf, k)} on the shelf`);
    if (g.road.length) parts.push(`${qty(g.road, k)} on the road to it`);
    const oddN = [...g.odd.values()].reduce((n, rs) => n + rs.length, 0);
    if (oddN) parts.push(`${oddN} row${oddN === 1 ? '' : 's'} with an unusual status (${[...g.odd.keys()].map((s) => `"${s}"`).join(', ')})`);
    const nums = [...g.shelf, ...g.road, ...[...g.odd.values()].flat()].map((r) => r.rowIndex).filter(Boolean).sort((a, b) => a - b);
    const rows = nums.length ? ` — row${nums.length === 1 ? '' : 's'} ${nums.slice(0, 5).join(', ')}${nums.length > 5 ? ', …' : ''}` : '';
    const name = spellings[0];
    const written = spellings.length > 1 ? ` (written ${quoted(spellings)})` : '';
    out.push({ name, line: `${name}${written} is removed but holds ${parts.join(' · ')}${rows}. `
      + 'Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore).' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'en')).map((o) => o.line);
}

/* ───────────────────────────── orchestration ───────────────────────────── */

/**
 * The checks, in report order — the ONE list. runAll runs it, and anything
 * that says how many checks there are (the 🩺 tile's "Running N…" line)
 * counts it through CHECK_TOTAL, so the figure cannot drift from what runs.
 * `run(ctx)` returns the finding lines, or `{count, findings}` for an
 * aggregated check (C9); it may be async.
 */
const CHECKS = [
  { id: 'C1', title: 'Sold rows have sale movements', run: checkSoldHaveSaleMovements },
  { id: 'C2', title: 'Returns are approved returns', run: checkReturnsAreApproved },
  { id: 'C3', title: 'In-transit matches open transfers', run: checkInTransit },
  { id: 'C4', title: 'One Current flag per bale', run: checkCurrentFlags },
  { id: 'C5', title: 'Every buyer is a real customer', run: checkSoldToResolves },
  { id: 'C6', title: 'One live bale per printed number per store', run: checkDuplicateLiveNumbers },
  { id: 'C7', title: 'Request ids are unique', run: checkRequestIdUniqueness },
  { id: 'C8', title: 'No pending sale sits on sold stock', run: checkPendingSalesAlreadySold },
  { id: 'C9', title: 'Every sale carries a readable date', run: checkSoldDatesReadable },
  { id: 'C10', title: 'Every bale_uid is unique', run: checkUidsUnique },
  { id: 'C11', title: 'One spelling per shade inside a design', run: checkShadeSpellings },
  { id: 'C12', title: 'Every written bale switch or sale correction is approved', run: checkSwitchesSettled },
  { id: 'C13', title: 'One switch or correction row per bale per request', run: checkSwitchRowsOnce },
  { id: 'C14', title: 'Open transfers carry the numbers they name', run: checkTransferNumbers },
  { id: 'C15', title: 'No dispatch is left half done', run: checkUnfinishedDispatch },
  { id: 'C16', title: 'No stock at a removed warehouse', run: checkRemovedWarehouseStock },
];

/** How many checks one run performs. */
const CHECK_TOTAL = CHECKS.length;

let _inflight = null;

/**
 * WH-R1 — the removed-warehouse mark for C16, read strictly but SETTLED: a
 * failed read neither aborts the other checks nor reads as "nothing removed".
 * @returns {Promise<{ok:true, set:Set<string>}|{ok:false, why:string}>}
 */
async function readRemovedMark() {
  try { return { ok: true, set: await require('./warehouseRegistry').removedSet('strict') }; } catch (e) {
    return { ok: false, why: (e && e.message) || 'unknown error' };
  }
}

/**
 * Run every check against ONE snapshot of each sheet.
 *
 * A failed read THROWS — it must never masquerade as an empty sheet,
 * because "sheet empty" is indistinguishable from "everything is drift".
 * Concurrent calls (a double-tapped 🔁) share one in-flight run instead
 * of stacking cache-bypassing reads toward the Sheets quota.
 *
 * Each check is `{id, title, findings}`; an aggregated check (C9) adds
 * `count`, the true number behind its few lines — read it via checkCount.
 *
 * @returns {Promise<{checks: Array<{id, title, findings: string[], count?: number}>, totalFindings: number}>}
 */
async function runAll() {
  if (_inflight) return _inflight;
  _inflight = (async () => {
    const [inventory, movements, queueRows, removed] = await Promise.all([
      inventoryRepository.getAll(true),
      baleMovementsRepository.getAllStrict(),
      approvalQueueRepository.getAllWithRowIndex(),
      readRemovedMark(),
    ]);
    const now = Date.now();
    const pending = queueRows.filter((q) => String(q.status || '').toLowerCase() === 'pending');
    const resolved = queueRows.filter((q) => String(q.status || '').toLowerCase() !== 'pending');
    const ctx = { inventory, movements, pending, resolved, queueRows, now, removed };
    const checks = [];
    for (const c of CHECKS) {
      const out = await c.run(ctx);
      checks.push({ id: c.id, title: c.title, ...(Array.isArray(out) ? { findings: out } : out) });
    }
    return { checks, totalFindings: checks.reduce((n, c) => n + checkCount(c), 0) };
  })();
  try {
    return await _inflight;
  } finally {
    _inflight = null;
  }
}

/** Per-check line cap in the DM report; the 🩺 tile shows everything. */
const DM_LINES_PER_CHECK = 8;

/**
 * The report. `expanded` (default, the 🩺 tile) lists every check; the
 * nightly DM sends it COLLAPSED (owner, 24-Sep-2026: "only send it when
 * something is wrong … keep the other items with a tappable option"):
 * the failing checks with their lines, then one line counting the clean
 * ones, and a 🔽 Show all button that redraws the same night's result in
 * place.
 */
function buildReport(result, { expanded = true } = {}) {
  let text = `🩺 Data Health — ${result.totalFindings ? `${result.totalFindings} issue(s) found` : 'all clean'}\n`;
  let clean = 0;
  for (const c of result.checks) {
    if (!c.findings.length) {
      clean += 1;
      if (expanded) text += `\n✅ ${c.id} ${c.title}`;
      continue;
    }
    text += `\n⚠️ ${c.id} ${c.title} — ${checkCount(c)}:`;
    for (const f of c.findings.slice(0, DM_LINES_PER_CHECK)) text += `\n   • ${f}`;
    if (c.findings.length > DM_LINES_PER_CHECK) {
      text += `\n   …and ${c.findings.length - DM_LINES_PER_CHECK} more — open 🩺 Data Health`;
    }
  }
  if (!expanded && clean) text += `\n\n✅ ${clean} other check${clean === 1 ? '' : 's'} clean`;
  return text;
}

/** The DM's buttons: expand / collapse in place (session-free), and the tile. */
function reportKeyboard(result, expanded) {
  const total = (result.checks || []).length;
  return { inline_keyboard: [[
    expanded
      ? { text: '🔼 Show issues only', callback_data: 'snt:dm:issues' }
      : { text: `🔽 Show all ${total}`, callback_data: 'snt:dm:all' },
    { text: '🩺 Open Data Health', callback_data: 'act:data_health' },
  ]] };
}

// The last completed run, so a tap on tonight's card redraws THAT result
// instead of re-reading the sheets. Process memory: gone after a restart,
// in which case the tap re-runs the checks (seconds, not silence).
let _lastResult = null;
function getLastResult() { return _lastResult; }
function _setLastResultForTests(r) { _lastResult = r; }
const TELEGRAM_TEXT_MAX = 4096;

/**
 * One scheduled/on-demand pass: run, DM admins on drift, audit-log the
 * summary. Silent (no DM) when clean; a FAILED run reports nothing rather
 * than fabricating drift. Never throws.
 * @returns {Promise<{ok: boolean, totalFindings?: number, reached?: number, skipped?: string}>}
 */
async function sweep(bot) {
  try {
    const settings = await settingsRepository.getAll().catch(() => ({}));
    if (String(settings.SENTINEL_ENABLED ?? '1') === '0') return { ok: true, skipped: 'disabled' };
    const result = await runAll();
    try {
      await auditLogRepository.append('sentinel_run',
        Object.fromEntries(result.checks.map((c) => [c.id, checkCount(c)])), 'system');
    } catch (_) { /* the run matters more than its log row */ }
    _lastResult = result;
    let reached = 0; // admins the report was delivered to
    if (result.totalFindings && bot) {
      const { sendLong } = require('../utils/telegramUI');
      const report = buildReport(result, { expanded: false });
      for (const adminId of config.access.adminIds) {
        try {
          // One message with the buttons; a report too long for one message
          // goes the old way, in parts, without them.
          if (report.length <= TELEGRAM_TEXT_MAX) await bot.sendMessage(adminId, report, { reply_markup: reportKeyboard(result, false) });
          else await sendLong(bot, adminId, report);
          reached += 1;
        } catch (e) {
          logger.warn(`sentinel: report to ${adminId} failed: ${e.message}`);
        }
      }
    }
    logger.info(`sentinel: ${result.totalFindings} finding(s) across ${result.checks.length} checks`);
    return { ok: true, totalFindings: result.totalFindings, reached };
  } catch (e) {
    logger.warn(`sentinel: sweep failed (no report sent): ${e.message}`);
    return { ok: false };
  }
}

/** Lagos calendar day + hour, for the daily trigger. */
function lagosNow() {
  const now = new Date();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format(now));
  return { day, hour };
}

const JOB = 'data_health';
let _lastRunDay = '';

/**
 * Minute-scale tick with CATCH-UP semantics (the house scheduler pattern —
 * morningDigest/sheetBackup): fires on the first tick AT or AFTER the
 * sentinel hour, so a redeploy during the hour delays the run by minutes
 * instead of silently losing the night. The _lastRunDay latch keeps it to
 * once per Lagos day; dailyRun remembers the night across a restart.
 */
async function schedulerTick(bot, now = lagosNow()) {
  try {
    const settings = await settingsRepository.getAll().catch(() => ({}));
    const hour = Number(settings.SENTINEL_HOUR ?? settingsRepository.DEFAULTS.SENTINEL_HOUR);
    if (now.hour < hour || _lastRunDay === now.day) return;
    _lastRunDay = now.day;
    if (await dailyRun.isDone(JOB, now.day)) return; // ran before a restart
    const run = await sweep(bot);
    if (run.ok && !run.skipped && (run.reached || !run.totalFindings)) await dailyRun.markDone(JOB, now.day, { findings: run.totalFindings });
  } catch (e) {
    logger.warn(`sentinel: tick failed: ${e.message}`);
  }
}

function startScheduler(bot) {
  setInterval(() => schedulerTick(bot), 5 * 60 * 1000);
  logger.info('consistencySentinel: daily scheduler armed (5-min catch-up tick)');
}

module.exports = {
  runAll, sweep, buildReport, reportKeyboard, getLastResult, startScheduler, checkCount, CHECK_TOTAL,
  _internals: {
    TELEGRAM_TEXT_MAX, _setLastResultForTests, schedulerTick, _forgetRunDay: () => { _lastRunDay = ''; },
    checkSoldHaveSaleMovements, checkReturnsAreApproved, checkInTransit,
    checkCurrentFlags, checkSoldToResolves, checkDuplicateLiveNumbers,
    checkRequestIdUniqueness, checkPendingSalesAlreadySold, baleKey, isIsoDay, isRecent,
    checkSoldDatesReadable, checkUidsUnique, checkShadeSpellings, checkCount, // ISC-1 C9–C11
    checkSwitchesSettled, checkSwitchRowsOnce, checkTransferNumbers, checkUnfinishedDispatch, // EDB-3 C12–C15
    checkRemovedWarehouseStock, readRemovedMark, // WH-R1 C16
    BMV_CUTOFF, DM_LINES_PER_CHECK, GRACE_MS, C9_EXAMPLES,
  },
};
