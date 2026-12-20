'use strict';

/**
 * Data access for the **BaleMovements** sheet — BMV-1 (owner, 03-Aug-2026:
 * "don't add any unnecessary columns in inventory sheet, but you can add in
 * different sheet").
 *
 * One row per BALE per state change. Inventory stays exactly as it was: its
 * Status + Warehouse remain the current truth, and this sheet answers the
 * two questions the sheet could never answer before — *since when*, and
 * *what came before*.
 *
 * Columns:
 *   A Timestamp   when the bot wrote the row (machine clock)
 *   B MovedOn     the BUSINESS date of the move — the day the goods
 *                 physically left, the sale date, the return date. This is
 *                 the column to filter and sort on.
 *   C BaleNo      the printed bale number (BUSINESS_RULES §1)
 *   D Design
 *   E Shade
 *   F Container   arrival_batch
 *   G Thans       how many than rows moved in this event
 *   H FromState   "available @ IDUMOTA"
 *   I ToState     "in_transit @ Kano office"
 *   J Kind        dispatch | receive | reject | sale | return | repair
 *                 | renumber (EDB-2: the bale's number was corrected;
 *                 BaleNo = the new number, Ref = `was <old>`)
 *                 | switch (EDB-3: two bales' numbers were exchanged;
 *                 BaleNo = the label, Ref = `with <other> | was <n>t`,
 *                 User = `approval:<request>`)
 *                 | salemove (EDB-4: the sales entered on one bale were
 *                 moved to the bale they left from; two rows, one per bale:
 *                 for the bale that took them Ref = `was <other> @ <store>`,
 *                 which the sale side of the history follows; for the other
 *                 Ref = `sales to <other> | <n>t`, which nobody follows;
 *                 User = `approval:<request>`)
 *   K Ref         transfer id, customer — whatever identifies the event
 *   L User        who did it
 *   M Current     'YES' on the bale's most recent row, else blank
 *
 * `Current` is what makes the everyday question a ONE-filter answer:
 * `Current = YES` + `ToState` starting `in_transit` is exactly what is on
 * the road right now, with `MovedOn` telling you since when. Appending a
 * new row for a bale clears the flag on its previous rows.
 *
 * Append-only otherwise: rows are never edited or deleted, so the full
 * chain of every bale survives.
 */

const sheets = require('./sheetsClient');
const mutex = require('../utils/asyncMutex');
const { str } = require('../utils/text');

const SHEET = 'BaleMovements';
const HEADERS = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container',
  'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const CURRENT_COL = 'M';
const CURRENT_YES = 'YES';

let _headerReady = false;


async function ensureHeader() {
  if (_headerReady) return;
  const rows = await sheets.readRange(SHEET, 'A1:M1');
  if (!rows.length || rows[0].length < HEADERS.length) {
    await sheets.updateRange(SHEET, 'A1:M1', [HEADERS]);
  }
  _headerReady = true;
}

/** Parse a sheet row (A=0) into an object; rowIndex is 1-based. */
function parseRow(r, rowIndex) {
  return {
    rowIndex,
    timestamp: str(r[0]),
    movedOn: str(r[1]),
    baleNo: str(r[2]),
    design: str(r[3]),
    shade: str(r[4]),
    container: str(r[5]),
    thans: parseInt(r[6], 10) || 0,
    fromState: str(r[7]),
    toState: str(r[8]),
    kind: str(r[9]),
    ref: str(r[10]),
    user: str(r[11]),
    current: str(r[12]).toUpperCase() === CURRENT_YES,
  };
}

/** Every movement row. */
async function getAll() {
  try {
    return await getAllStrict();
  } catch (_) {
    return [];
  }
}

/**
 * SEN-1 — same read, but a FAILED read THROWS instead of returning [].
 * The sentinel must tell "sheet unreadable" apart from "sheet empty":
 * an empty array here makes every sold row look like a swallowed
 * movement append, which turns one API outage into a wall of false
 * accusations DMed to every admin.
 */
async function getAllStrict() {
  const rows = await sheets.readRange(SHEET, 'A2:M');
  return rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.baleNo || r.toState);
}

/**
 * The identity a `Current` flag is tracked against. A printed bale number
 * is legitimately re-used across arrivals (BUSINESS_RULES §5), so the
 * container joins the key — otherwise a new Jul26 bale 869 would clear the
 * flag on the Mar26 bale that shares its number.
 *
 * KNOWN LIMIT: when `arrival_batch` is EMPTY on both bales — legacy rows
 * predating the container backfill — the key degrades to design|number and
 * two distinct unlabelled bales share one flag. Nothing finer exists to key
 * on: `bale_uid` is per-THAN, not per-bale. Stamping containers on legacy
 * rows closes it; new intake always carries one.
 */
function baleKey(design, baleNo, container) {
  // STK-E1 — the canonical identity (same shape this always had, now
  // shared so it can never drift from the other definitions).
  return require('../services/baleIdentity').baleKeyOf(design, baleNo, container);
}

/**
 * Append movement rows and move the `Current` flag onto them.
 *
 * @param {Array<object>} entries {movedOn, baleNo, design, shade, container,
 *        thans, fromState, toState, kind, ref, user}
 * @returns {Promise<number>} rows appended
 */
async function append(entries) {
  const list = (entries || []).filter(Boolean);
  if (!list.length) return 0;
  // Clear-then-append is a read-modify-write: two concurrent transitions of
  // the same bale could each clear the same stale row and each append a
  // Current row, leaving two flagged. Transfers are already serialized per
  // request + source warehouse, but sales and returns are not — so every
  // writer queues here. Single-process assumption, same as asyncMutex
  // elsewhere in this codebase.
  return mutex.runExclusive('bale-movements', () => appendInner(list));
}

async function appendInner(list) {
  await ensureHeader();

  // Clear the flag on whatever was current for these bales. Done BEFORE the
  // append so a crash in between leaves zero current rows (recoverable and
  // visibly wrong) rather than two (silently wrong).
  const keys = new Set(list.map((e) => baleKey(e.design, e.baleNo, e.container)));
  // EDB-2 — a `renumber` row takes over the flag of the number it replaces:
  // the bale has ONE current row, under the number it carries now. A
  // STORE-SCOPED correction (`supersedes.stores`: another bale with the same
  // design | number | container keeps the old number elsewhere) takes it
  // only from the old identity's rows in its own stores.
  const scoped = new Map(); // old identity → Set of upper-cased stores
  for (const e of list) {
    const s = e && e.supersedes;
    if (!s || !str(s.baleNo)) continue;
    const k = baleKey(s.design, s.baleNo, s.container);
    if (Array.isArray(s.stores)) {
      if (!scoped.has(k)) scoped.set(k, new Set());
      for (const w of s.stores) scoped.get(k).add(str(w).toUpperCase());
    } else {
      keys.add(k);
    }
  }
  const storeOf = (state) => {
    const at = str(state).indexOf('@');
    return at < 0 ? '' : str(str(state).slice(at + 1)).toUpperCase();
  };
  try {
    const existing = await getAll();
    const inScope = (r, k) => scoped.get(k).has(storeOf(r.toState));
    const stale = existing.filter((r) => {
      if (!r.current) return false;
      const k = baleKey(r.design, r.baleNo, r.container);
      if (keys.has(k)) return true;
      return scoped.has(k) && inScope(r, k);
    });
    // The other bale that keeps the old number keeps one Current row: the
    // newest of its rows outside the corrected stores, when none has it.
    const raise = [];
    for (const k of scoped.keys()) {
      if (keys.has(k)) continue;
      const rest = existing.filter((r) => baleKey(r.design, r.baleNo, r.container) === k && !inScope(r, k));
      if (rest.length && !rest.some((r) => r.current)) raise.push(rest[rest.length - 1]);
    }
    const writes = [
      ...stale.map((r) => ({ range: `${CURRENT_COL}${r.rowIndex}:${CURRENT_COL}${r.rowIndex}`, values: [['']] })),
      ...raise.map((r) => ({ range: `${CURRENT_COL}${r.rowIndex}:${CURRENT_COL}${r.rowIndex}`, values: [[CURRENT_YES]] })),
    ];
    if (writes.length) await sheets.batchUpdateRanges(SHEET, writes);
  } catch (_) {
    // A failed flag sweep must not block the movement record itself; the
    // worst case is two rows flagged current for one bale, which reads as
    // an anomaly rather than losing history.
  }

  const now = new Date().toISOString();
  const rows = list.map((e) => [
    now,
    str(e.movedOn),
    str(e.baleNo),
    str(e.design),
    str(e.shade),
    str(e.container),
    e.thans || '',
    str(e.fromState),
    str(e.toState),
    str(e.kind),
    str(e.ref),
    str(e.user),
    CURRENT_YES,
  ]);
  await sheets.appendRows(SHEET, rows);
  return rows.length;
}

/**
 * EDB-3 — a cell as a typed entry would store it: a whole number written in
 * digits becomes a number (as every row this repository appends is stored),
 * anything else stays text. `0759` stays text.
 */
const asEntered = (v) => (/^(0|[1-9]\d{0,14})$/.test(str(v)) ? Number(str(v)) : str(v));

/**
 * EDB-3 — one history row as cells, in the order of HEADERS. A builder only:
 * nothing is written and no flag is moved, so it may be called inside the
 * `bale-movements` lock. The caller sends the rows in ONE write with the
 * Current cells it changes (sheetsClient.atomicWrite).
 * @param {object} e {movedOn, baleNo, design, shade, container, thans, fromState, toState, kind, ref, user}
 * @param {string} now ISO time of the write
 * @param {boolean} current is this the bale's current row
 */
function rowOf(e, now, current) {
  return [
    now, str(e.movedOn), asEntered(e.baleNo), asEntered(e.design), asEntered(e.shade), str(e.container),
    Number(e.thans) || '', str(e.fromState), str(e.toState), str(e.kind), str(e.ref), str(e.user),
    current ? CURRENT_YES : '',
  ];
}

/** EDB-3 — rows to add, as one operation for sheetsClient.atomicWrite (null when there are none). */
function appendOp(rows) {
  return (rows || []).length ? { sheet: SHEET, append: rows } : null;
}

/** EDB-3 — the Current cell of one existing row, as an operation for sheetsClient.atomicWrite. */
function currentOp(rowIndex, yes) {
  const row = Number(rowIndex);
  if (!Number.isInteger(row) || row < 2) throw new Error('currentOp: a row number is missing.');
  return { sheet: SHEET, row, col: 13, values: [[yes ? CURRENT_YES : '']] };
}

/**
 * Every movement of one bale, oldest first. EDB-2 — asked by the number the
 * bale carries NOW: rows written under an earlier number of the same bale
 * (before a ✏️ Edit Bale correction) are part of its history.
 */
async function historyFor(baleNo, opts = {}) {
  const all = await getAll();
  const current = require('../services/baleRenumber').resolver(all);
  const n = str(baleNo).toUpperCase();
  return all.filter((r) => {
    const id = current(r);
    return id.baleNo.toUpperCase() === n
      && (!opts.design || str(id.design).toUpperCase() === str(opts.design).toUpperCase())
      && (!opts.container || str(id.container).toUpperCase() === str(opts.container).toUpperCase());
  });
}

/** The current row for each bale (the one carrying the flag). */
async function currentRows() {
  return (await getAll()).filter((r) => r.current);
}

module.exports = {
  SHEET, HEADERS, ensureHeader, getAll, getAllStrict, append, historyFor, currentRows,
  rowOf, appendOp, currentOp, // EDB-3 — builders for an all-or-nothing write
  _internals: { parseRow, baleKey, CURRENT_YES },
};
