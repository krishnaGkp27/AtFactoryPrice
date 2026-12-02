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
 * spaces around a number do not make a different bale, and neither do
 * leading zeros on a plain number: the sheet stores `0746` as the number 746
 * (cells are written the way a person types them), so a file that says 0746
 * would land on top of bale 746.
 * @param {*} v
 * @returns {string} '' when there is no number
 */
function baleKey(v) {
  const s = _norm(v).toLowerCase();
  if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, '');
  return s;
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
  getInventorySnapshot,
};
