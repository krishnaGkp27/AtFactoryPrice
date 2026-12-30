'use strict';

/**
 * WAU-2/WAU-3 — StockTakes: one row per AUDIT EVENT on a design in a
 * warehouse. Raw tabular business records (storage rule 5b): what the book
 * said, what was physically counted, the outcome, who, when. Append-only —
 * never deleted or mutated; every verdict is derived at read time.
 *
 * result values (WAU-3 blind count, owner 20-Jul-2026):
 *   'reconciled'   count matched the book (legacy WAU-2 checkbox rows too)
 *   'mismatch'     a blind count attempt that did NOT match (counted_* kept)
 *   'flagged'      second same-day mismatch — admins alerted, design locked
 *   'flag_cleared' admin cleared a flag (auditor = the admin) — unlocks
 *
 * A reconciliation is treated as VALID only while the warehouse's current
 * quantities still equal the audited ones — any sale/receipt/transfer that
 * changes the design's stock silently flips it back to holding (equality
 * check lives in the flow). No expiry logic needed.
 *
 * AUD-P1 (30-Dec-2026) — four more results, each a row about a STORE, not a
 * design (the audit's final step: a PDF of the store's pictures):
 *   'pdf_requested'  the PDF is asked for the store (note: who is asked)
 *   'pdf_submitted'  a PDF was sent (auditor = who sent it; note: the files)
 *   'pdf_returned'   an admin asked for a new PDF (the same request, asked again)
 *   'pdf_closed'     the request ended without a PDF
 * Their design cell is EMPTY and their result is ALWAYS written (an empty
 * result reads as 'reconciled'). A reader tells them apart by the result
 * alone (`isPdfRow`); none of them is a count, so `latestFor` and
 * `rowsForDay` never return one.
 */

const crypto = require('crypto');
const { normDay } = require('../utils/dates');
const sheets = require('./sheetsClient');
const { ttlCache } = require('../utils/ttlCache');
const { str } = require('../utils/text');

const SHEET = 'StockTakes';
const HEADERS = [
  'stocktake_id', 'location', 'warehouse', 'design',
  'sheet_bales', 'sheet_bundles', 'sheet_yards',
  'result', 'auditor', 'audited_at',
  // WAU-3 — the auditor's blind count (end-append per sheet rules).
  'counted_bales', 'counted_bundles', 'note',
];


/** AUD-P1 — the results of the store-level PDF rows. */
const PDF_RESULTS = Object.freeze({
  REQUESTED: 'pdf_requested',
  SUBMITTED: 'pdf_submitted',
  RETURNED: 'pdf_returned',
  CLOSED: 'pdf_closed',
});
const _PDF = new Set(Object.values(PDF_RESULTS));

/** AUD-P1 — true for a row about a store's final PDF (never a count of a design). */
function isPdfRow(r) { return !!r && _PDF.has(String(r.result || '')); }

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/** `ST-<time>-<random>`; `bytes` of randomness (2 for a count row, as before). */
function mintId(bytes = 2) {
  return `ST-${Date.now().toString(36)}-${crypto.randomBytes(bytes).toString('hex')}`;
}

/** One record as the sheet row A–M. */
function toCells(o) {
  return [
    o.stocktake_id,
    o.location || '', o.warehouse, o.design,
    o.sheet_bales || 0, o.sheet_bundles || 0, o.sheet_yards || 0,
    o.result || 'reconciled', o.auditor || '', o.audited_at,
    o.counted_bales === undefined || o.counted_bales === null ? '' : o.counted_bales,
    o.counted_bundles === undefined || o.counted_bundles === null ? '' : o.counted_bundles,
    o.note || '',
  ];
}

function parse(r, rowIndex) {
  return {
    rowIndex,
    stocktake_id: str(r[0]),
    location: str(r[1]),
    warehouse: str(r[2]),
    design: str(r[3]),
    sheet_bales: num(r[4]),
    sheet_bundles: num(r[5]),
    sheet_yards: num(r[6]),
    result: str(r[7]) || 'reconciled',
    auditor: str(r[8]),
    audited_at: str(r[9]),
    counted_bales: r[10] === undefined || r[10] === '' ? null : num(r[10]),
    counted_bundles: r[11] === undefined || r[11] === '' ? null : num(r[11]),
    note: str(r[12]),
  };
}

const _cache = ttlCache(30 * 1000, async () => {
  const rows = await sheets.readRange(SHEET, 'A2:M');
  return rows.map((r, i) => parse(r, i + 2)).filter((x) => x.stocktake_id);
});
function invalidateCache() { _cache.invalidate(); }

async function getAll() { return _cache.get(); }

/** AUD-P1 — every row, read from the sheet now (no cache). Throws when the read fails. */
async function getAllFresh() {
  invalidateCache();
  return _cache.get();
}

/**
 * Append one audit-event row per record. Returns the records WITH their
 * minted stocktake_ids so callers (e.g. the flag→admin card) can reference
 * a specific row later.
 */
async function appendMany(records) {
  if (!records.length) return [];
  const minted = records.map((o) => ({
    ...o,
    stocktake_id: o.stocktake_id || mintId(),
    audited_at: o.audited_at || new Date().toISOString(),
  }));
  const rows = minted.map(toCells);
  await sheets.appendRows(SHEET, rows);
  invalidateCache();
  return minted;
}

/**
 * AUD-P1 — append ONE store-level row so that it is written once.
 *
 * The id is minted before the write and the append is sent ONCE (a 503 is
 * not sent again blindly: the row may have landed). After an error the sheet
 * is read for the id: found = written; not found = not written (the error is
 * thrown, `unclear: false`); the read failing too = not known (`unclear: true`).
 *
 * @param {object} record  a PDF row: warehouse, location, result, auditor, note
 * @returns {Promise<object>} the record as written (with its id and time)
 */
async function appendConfirmed(record) {
  if (!isPdfRow(record)) throw new Error('appendConfirmed is for the store-level PDF rows only');
  const o = {
    ...record,
    design: '',
    stocktake_id: record.stocktake_id || mintId(3),
    audited_at: record.audited_at || new Date().toISOString(),
  };
  try {
    await sheets.appendRows(SHEET, [toCells(o)], { retry503: false });
  } catch (e) {
    invalidateCache();
    let rows;
    try { rows = await _cache.get(); } catch (_) {
      const err = new Error(`it is not known whether the audit record was written (${e.message})`);
      err.unclear = true;
      throw err;
    }
    if (!rows.some((r) => r.stocktake_id === o.stocktake_id)) {
      const err = new Error(`the audit record was not written (${e.message})`);
      err.unclear = false;
      throw err;
    }
  }
  invalidateCache();
  return o;
}

/** Latest reconciled row per design for a warehouse: Map(DESIGN → row). */
async function latestFor(warehouse) {
  const all = await getAll();
  const w = str(warehouse).toLowerCase();
  const map = new Map();
  for (const r of all) {
    if (r.warehouse.toLowerCase() !== w || r.result !== 'reconciled') continue;
    const k = r.design.toUpperCase();
    const prev = map.get(k);
    if (!prev || r.audited_at > prev.audited_at) map.set(k, r);
  }
  return map;
}

/** All rows for a warehouse on a given day (audited_at date prefix). */
async function rowsForDay(warehouse, dayIso) {
  const all = await getAll();
  const w = str(warehouse).toLowerCase();
  // TIME-1 — `audited_at` is a stored UTC instant while the caller now asks
  // for a LAGOS day. A prefix match compares two different clocks and finds
  // nothing for the hour after Lagos midnight, which silently emptied the
  // same-day audit state (flag locks stopped holding). normDay resolves both
  // sides to the same calendar day; a bare/legacy cell passes through it too.
  const day = normDay(dayIso);
  // AUD-P1 — count rows only: a store's PDF row on that day is not an audit of a design.
  return all.filter((r) => r.warehouse.toLowerCase() === w && normDay(r.audited_at) === day && !isPdfRow(r));
}

/** Find one row by its stocktake_id (for flag-clear cards). */
async function getById(stocktakeId) {
  const all = await getAll();
  return all.find((r) => r.stocktake_id === str(stocktakeId)) || null;
}

module.exports = {
  SHEET, HEADERS, PDF_RESULTS, isPdfRow, mintId,
  getAll, getAllFresh, appendMany, appendConfirmed, latestFor, rowsForDay, getById, invalidateCache,
};
