/**
 * What the strict Add Stock door looks for in the stock sheet before a file
 * may be sent for approval (TCSI-2; the rule is PL-3, owner 02-Dec-2026).
 *
 * The owner's words: "I want only the bale number as primary key to address
 * the bale and it's items inside. There shouldn't be any new bale number in
 * the sheet with duplicates."
 *
 * So:
 *   - a bale number of the file that is on ANY row of the stock sheet stops
 *     the whole file: any warehouse, any status, sold or not;
 *   - the design is not a key and never stops a file. A design that is
 *     already in the chosen warehouse is a note on the summary card (every
 *     container brings designs the last one brought).
 *
 * The same rule is applied again when the request is approved
 * (`inventoryService`, `bulk_receive_goods` with `uniqueBaleNumbers`), from a
 * fresh read, so a number that entered the sheet between Submit and Approve
 * stops the request too.
 *
 * Upstream's bulkRowValidator already enforces the file-level invariants
 * (PackageNo+ThanNo uniqueness, per-bale design/shade uniformity, headers,
 * size). Block-and-report only: nothing is renumbered or resolved here.
 */

'use strict';

const inventoryRepository = require('../repositories/inventoryRepository');

function _norm(v) { return (v ?? '').toString().trim(); }

/**
 * The form in which two bale numbers are compared. Letter case and the
 * spaces around a number do not make a different bale, and neither does
 * another way of writing one number: the sheet stores what is written the
 * way a person types it, so `0746`, `746.0` and `7.46E2` all land as the
 * number 746, on top of bale 746. (`+746` is kept as text by the formula
 * guard; it is folded too, because to a person it is the same number.)
 * @param {*} v
 * @returns {string} '' when there is no number
 */
function baleKey(v) {
  const s = _norm(v).toLowerCase();
  if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, '');
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(s)) {
    const n = Number(s);
    // Beyond 15 digits a number no longer says which digits it had.
    if (Number.isFinite(n) && Math.abs(n) < 1e15) return String(n);
  }
  return s;
}

/**
 * PL-3c — one bale number written in more than one way inside ONE file
 * (`746` and `0746`, `A12` and `a12`). The file's own checks compare the
 * text as written, so both would pass, and the sheet would hold two bales
 * under one number.
 * @param {Array<string|number>} packageNos
 * @returns {Array<{key: string, spellings: string[]}>}
 */
function spellingClashes(packageNos) {
  const byKey = new Map();
  for (const p of packageNos || []) {
    const key = baleKey(p);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key).add(_norm(p));
  }
  return [...byKey.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([key, set]) => ({ key, spellings: [...set] }));
}

/**
 * Which of the given bale numbers are already in the stock sheet.
 *
 * @param {Array<string|number>} packageNos  the numbers about to be added
 * @param {Array<object>} existingInventory  inventoryRepository.getAll()
 * @returns {Array<{packageNo: string, places: Array<{warehouse: string, design: string,
 *   shade: string, arrivalBatch: string, dateReceived: string, totalThans: number,
 *   availableThans: number}>}>}  one entry per number found, in the order given;
 *   `places` has one entry per warehouse the number sits in
 */
function findExistingBaleNumbers(packageNos, existingInventory) {
  const wanted = new Map(); // key -> the number as the file writes it
  for (const p of packageNos || []) {
    const key = baleKey(p);
    if (key && !wanted.has(key)) wanted.set(key, _norm(p));
  }
  if (!wanted.size) return [];

  const found = new Map(); // key -> Map(warehouse lower -> place)
  for (const r of existingInventory || []) {
    const key = baleKey(r && r.packageNo);
    if (!key || !wanted.has(key)) continue;
    if (!found.has(key)) found.set(key, new Map());
    const places = found.get(key);
    const wh = _norm(r.warehouse);
    const whKey = wh.toLowerCase();
    if (!places.has(whKey)) {
      places.set(whKey, {
        warehouse: wh,
        design: _norm(r.design),
        shade: _norm(r.shade),
        arrivalBatch: _norm(r.arrivalBatch),
        dateReceived: _norm(r.dateReceived),
        totalThans: 0,
        availableThans: 0,
      });
    }
    const place = places.get(whKey);
    place.totalThans += 1;
    if (r.status === 'available') place.availableThans += 1;
  }

  const out = [];
  for (const [key, packageNo] of wanted.entries()) {
    if (found.has(key)) out.push({ packageNo, places: [...found.get(key).values()] });
  }
  return out;
}

/**
 * Scan a parsed batch that is about to land in `warehouse`.
 *
 * @param {string} warehouse
 * @param {Array} thans   bulkRowValidator.validate(...).bales — one entry per
 *   than: { packageNo, thanNo, design, shade, warehouse, yards, _rowNum }
 * @param {Array} existingInventory  inventoryRepository.getAll()
 * @returns {{
 *   ok: boolean,
 *   duplicates: Array<{csvLine: number|null, packageNo: string, places: Array}>,
 *   repeatDesigns: Array<{csvLine: number|null, design: string,
 *     existing: {baleCount: number, totalThans: number, availableThans: number, dateRange: string}}>,
 * }}  `ok` is false only for `duplicates`; `repeatDesigns` are notes
 */
function detectInventoryConflicts(warehouse, thans, existingInventory) {
  // The first file line of each incoming bale, for the report.
  const firstLine = new Map();
  const numbers = [];
  for (const t of thans || []) {
    const key = baleKey(t.packageNo);
    if (!key) continue;
    if (!firstLine.has(key)) { firstLine.set(key, t._rowNum || null); numbers.push(t.packageNo); }
    else if (t._rowNum && (!firstLine.get(key) || t._rowNum < firstLine.get(key))) firstLine.set(key, t._rowNum);
  }

  const duplicates = findExistingBaleNumbers(numbers, existingInventory)
    .map((d) => ({ csvLine: firstLine.get(baleKey(d.packageNo)) || null, ...d }));

  // Designs already in the chosen warehouse: a note, never a stop.
  const whKey = _norm(warehouse).toLowerCase();
  const stockByDesign = new Map();
  for (const r of existingInventory || []) {
    if (_norm(r.warehouse).toLowerCase() !== whKey) continue;
    const d = _norm(r.design).toLowerCase();
    if (!d) continue;
    if (!stockByDesign.has(d)) stockByDesign.set(d, []);
    stockByDesign.get(d).push(r);
  }
  const fileByDesign = new Map();
  for (const t of thans || []) {
    const d = _norm(t.design).toLowerCase();
    if (!d) continue;
    if (!fileByDesign.has(d)) fileByDesign.set(d, []);
    fileByDesign.get(d).push(t);
  }
  const repeatDesigns = [];
  for (const [d, fileThans] of fileByDesign.entries()) {
    const existing = stockByDesign.get(d) || [];
    if (!existing.length) continue;
    const dates = [...new Set(existing.map((r) => r.dateReceived).filter(Boolean))].sort();
    const dateRange = dates.length === 0 ? '—'
      : dates.length === 1 ? dates[0]
      : `${dates[0]} … ${dates[dates.length - 1]}`;
    repeatDesigns.push({
      csvLine: fileThans.reduce((min, t) => ((t._rowNum && (!min || t._rowNum < min)) ? t._rowNum : min), null),
      design: fileThans[0].design,
      existing: {
        baleCount: new Set(existing.map((r) => baleKey(r.packageNo))).size,
        totalThans: existing.length,
        availableThans: existing.filter((r) => r.status === 'available').length,
        dateRange,
      },
    });
  }

  return { ok: duplicates.length === 0, duplicates, repeatDesigns };
}

/**
 * A short list of bale numbers for a card: runs of consecutive plain numbers
 * are folded (`746–759, 761, 1216`), other numbers are listed as they are.
 * @param {Array<string|number>} packageNos
 * @param {number} [maxParts=12]  runs / single numbers shown before `+N more`
 * @returns {string}
 */
function foldBaleNumbers(packageNos, maxParts = 12) {
  const plain = [];
  const other = [];
  const seen = new Set();
  for (const p of packageNos || []) {
    const key = baleKey(p);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (/^\d+$/.test(key) && key.length <= 15) plain.push(Number(key));
    else other.push(_norm(p));
  }
  plain.sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < plain.length; i += 1) {
    let j = i;
    while (j + 1 < plain.length && plain[j + 1] === plain[j] + 1) j += 1;
    parts.push({ text: j === i ? String(plain[i]) : `${plain[i]}–${plain[j]}`, count: j - i + 1 });
    i = j;
  }
  for (const o of other) parts.push({ text: o, count: 1 });
  const shown = parts.slice(0, maxParts);
  const hidden = parts.slice(maxParts).reduce((n, p) => n + p.count, 0);
  return shown.map((p) => p.text).join(', ') + (hidden ? ` +${hidden} more` : '');
}

/** How long a receipt header with no stock under it is taken for a failed attempt. */
const ORPHAN_RECEIPT_DAYS = 7;
/**
 * PL-3c — how long a receipt header with no stock under it may still be an
 * attempt IN PROGRESS, or one whose rows Google is yet to apply. Google
 * gives one request up to 180 seconds; the bot's own retries and its write
 * governor can add a few minutes before that request is even sent.
 */
const SETTLE_MINUTES = 10;

/**
 * PL-3b — a receipt (GoodsReceipts row) already carries this file's hash:
 * what stands behind it?
 *
 * The receipt header is written BEFORE the stock rows. When the stock write
 * then fails, the header stays behind with nothing under it, and the hash
 * check used to answer "already imported" for ever after: the approval could
 * not be repeated and the file could not be sent again.
 *
 *   - `landed`: stock rows carry this receipt's id. The file IS in the sheet.
 *   - `settling` (PL-3c): no stock row carries it and it is younger than
 *     `SETTLE_MINUTES`. Its stock write may be running this very moment
 *     (another request for the same file), or it failed a moment ago and
 *     Google may still apply the rows. Nothing is added and nobody is told
 *     "it failed": wait, then look again. `waitMinutes` says how long.
 *   - `orphan`: no stock row carries it, the settling time is over and it is
 *     a few days old at most: an attempt that added nothing. The upload /
 *     approval goes on and the executor uses this header instead of writing
 *     a second one.
 *   - `old`: no stock row carries it and it is older (or carries no usable
 *     date). Not second-guessed: treated as imported, as before.
 *
 * @param {{grn_id: string, received_at?: string}} grn
 * @param {Array<object>} inventoryRows  inventoryRepository.getAll()
 * @param {number} [now]  epoch ms
 * @returns {{state: 'landed'|'settling'|'orphan'|'old', rows: number, waitMinutes?: number}}
 */
function receiptStanding(grn, inventoryRows, now = Date.now()) {
  const id = _norm(grn && grn.grn_id);
  const rows = id ? (inventoryRows || []).filter((r) => _norm(r && r.grnId) === id).length : 0;
  if (rows > 0) return { state: 'landed', rows };
  const at = Date.parse(_norm(grn && grn.received_at));
  const age = now - at;
  // No date, or a date a day ahead of this clock: nothing to reason from.
  if (!Number.isFinite(at) || age <= -86400000) return { state: 'old', rows: 0 };
  const settle = SETTLE_MINUTES * 60000;
  if (age < settle) return { state: 'settling', rows: 0, waitMinutes: Math.max(1, Math.ceil((settle - Math.max(age, 0)) / 60000)) };
  return { state: age < ORPHAN_RECEIPT_DAYS * 86400000 ? 'orphan' : 'old', rows: 0 };
}

/**
 * PL-3c — the note of a bulk receipt. Its last part names the request the
 * receipt belongs to, so a later Approve can tell its OWN earlier run from
 * another request for the same file.
 * @param {{fileName?: string}} aj
 * @param {number} totalThans
 * @param {string} requestId
 * @returns {string}
 */
function receiptNote(aj, totalThans, requestId) {
  const head = aj && aj.fileName ? `bulk: ${aj.fileName} · ${totalThans} thans` : `bulk: ${totalThans} thans`;
  return requestId ? `${head} · req ${requestId}` : head;
}

/** The request a receipt belongs to, from its note; '' for a receipt written before 02-Dec-2026. */
function receiptRequestId(grn) {
  const m = _norm(grn && grn.notes).match(/· req ([A-Za-z0-9-]+)$/);
  return m ? m[1] : '';
}

/**
 * PL-3c — do the stock rows under a receipt add up to what its header says
 * (bales and yards)? The header records what its run meant to write.
 * @param {{total_bales: number, total_yards: number}} grn
 * @param {Array<object>} under  the stock rows that carry the receipt's id
 * @returns {{whole: boolean, bales: number, yards: number}}
 */
function receiptStock(grn, under) {
  const bales = new Set((under || []).map((r) => baleKey(r.packageNo))).size;
  const yards = Math.round((under || []).reduce((sum, r) => sum + (Number(r.yards) || 0), 0) * 100) / 100;
  const whole = bales > 0 && bales === Number(grn && grn.total_bales)
    && Math.abs(yards - Number(grn && grn.total_yards)) < 0.01;
  return { whole, bales, yards };
}

/**
 * Thin wrapper around inventoryRepository.getAll so tests can stub easily.
 */
async function getInventorySnapshot() {
  return inventoryRepository.getAll();
}

module.exports = {
  baleKey,
  findExistingBaleNumbers,
  detectInventoryConflicts,
  foldBaleNumbers,
  receiptStanding,
  receiptNote,
  receiptRequestId,
  receiptStock,
  spellingClashes,
  ORPHAN_RECEIPT_DAYS,
  SETTLE_MINUTES,
  getInventorySnapshot,
};
