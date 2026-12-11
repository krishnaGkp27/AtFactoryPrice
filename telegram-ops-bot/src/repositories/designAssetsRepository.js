/**
 * Data access for the DesignAssets sheet — product photos for design+shade pickers.
 *
 * Sheet columns (A–O):
 *   A  Design               (e.g. "9006")             — primary lookup key (uppercase normalized)
 *   B  ProductType          (e.g. "fabric")           — auto-detected from inventory at upload time
 *   C  ShadeCount           (integer)                 — number of shades in the photo
 *   D  ShadeNamesJSON       (JSON)                    — preferred shape: array of {n, t}
 *                                                         (number + text). Legacy rows may still
 *                                                         contain a plain string array — parser
 *                                                         normalizes both into [{number, name}].
 *   E  RawDriveFileId       (Drive file id)           — original photo
 *   F  RawDriveUrl          (https://drive...)        — convenience link
 *   G  LabeledDriveFileId   (Drive file id)           — Sharp-stamped photo (design # top-right)
 *   H  LabeledDriveUrl      (https://drive...)
 *   I  TelegramFileId       (cached after first send) — instant subsequent sends
 *   J  Status               ('pending' | 'active' | 'replaced' | 'inactive')
 *   K  UploadedBy           (Telegram user id)
 *   L  UploadedAt           (ISO timestamp)
 *   M  ApprovalRequestId    (links to ApprovalQueue)
 *   N  ApprovedBy           (admin user id, on activation)
 *   O  Notes
 *
 * Internal canonical shape (returned by getAll/findActive/etc.):
 *   {
 *     ...
 *     shades: [{number: <int>, name: <string>}, ...],   // ordered by number
 *     shadeNames: [<string>, ...],                       // legacy mirror of names only
 *   }
 */

const sheets = require('./sheetsClient');
const { ttlCache } = require('../utils/ttlCache');
const { str } = require('../utils/text');

const SHEET = 'DesignAssets';
const HEADERS = [
  'Design', 'ProductType', 'ShadeCount', 'ShadeNamesJSON',
  'RawDriveFileId', 'RawDriveUrl', 'LabeledDriveFileId', 'LabeledDriveUrl',
  'TelegramFileId', 'Status',
  'UploadedBy', 'UploadedAt', 'ApprovalRequestId', 'ApprovedBy', 'Notes',
  // CAT-C1 — column P: shipment container (arrival batch) this photo shows.
  // Same design can carry different shades per container, so one active
  // photo may exist PER (design, batch). Empty = generic/legacy photo.
  'ArrivalBatch',
];
const COL_COUNT = HEADERS.length;

function num(v) { return parseInt(v, 10) || 0; }
function upper(v) { return str(v).toUpperCase(); }

/**
 * Parse the ShadeNamesJSON column into the canonical [{number, name}] shape.
 *
 * Accepts three persisted forms:
 *   1. Modern  : [{n:3, t:"White"}, {n:4, t:"Beige"}]      (compact)
 *   2. Modern  : [{number:3, name:"White"}, ...]           (verbose, also accepted on read)
 *   3. Legacy  : ["White","Beige","Brown"]                  (sequential 1..N)
 *
 * Always returns objects sorted by number.
 */
function parseShades(jsonStr) {
  let v;
  try { v = JSON.parse(jsonStr || '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const out = [];
  v.forEach((entry, i) => {
    if (entry && typeof entry === 'object') {
      const n = parseInt(entry.n ?? entry.number, 10);
      const t = String(entry.t ?? entry.name ?? '').trim();
      if (!Number.isNaN(n) && n > 0) out.push({ number: n, name: t });
    } else {
      // Legacy plain string → assign sequential number i+1
      const t = String(entry ?? '').trim();
      if (t) out.push({ number: i + 1, name: t });
    }
  });
  out.sort((a, b) => a.number - b.number);
  return out;
}

/** Serialize canonical [{number,name}] back to compact JSON for the sheet. */
function serializeShades(shades) {
  if (!Array.isArray(shades)) return '[]';
  const compact = shades
    .filter((s) => s && Number.isFinite(s.number))
    .map((s) => ({ n: parseInt(s.number, 10), t: String(s.name || '').slice(0, 50) }));
  return JSON.stringify(compact);
}

function parseRow(r, rowIndex) {
  const shades = parseShades(r[3]);
  return {
    rowIndex,
    design: str(r[0]),
    productType: str(r[1]) || 'fabric',
    shadeCount: num(r[2]),
    shades,
    // Mirror of names only — kept for callers that still read `shadeNames`.
    shadeNames: shades.map((s) => s.name),
    rawDriveFileId: str(r[4]),
    rawDriveUrl: str(r[5]),
    labeledDriveFileId: str(r[6]),
    labeledDriveUrl: str(r[7]),
    telegramFileId: str(r[8]),
    status: str(r[9]).toLowerCase() || 'pending',
    uploadedBy: str(r[10]),
    uploadedAt: str(r[11]),
    approvalRequestId: str(r[12]),
    approvedBy: str(r[13]),
    notes: str(r[14]),
    arrivalBatch: str(r[15]),
  };
}

/**
 * Build a row tuple from a record. Accepts either:
 *   - { shades: [{number, name}, ...] }   (preferred — preserves numbers)
 *   - { shadeNames: ["A","B",...] }       (legacy — auto-assigns 1..N)
 */
function toRow(o) {
  let shades = Array.isArray(o.shades) ? o.shades : null;
  if (!shades && Array.isArray(o.shadeNames)) {
    shades = o.shadeNames.map((n, i) => ({ number: i + 1, name: String(n) }));
  }
  return [
    o.design ?? '',
    o.productType ?? 'fabric',
    o.shadeCount ?? (shades ? shades.length : 0),
    serializeShades(shades || []),
    o.rawDriveFileId ?? '',
    o.rawDriveUrl ?? '',
    o.labeledDriveFileId ?? '',
    o.labeledDriveUrl ?? '',
    o.telegramFileId ?? '',
    (o.status ?? 'pending').toLowerCase(),
    o.uploadedBy ?? '',
    o.uploadedAt ?? '',
    o.approvalRequestId ?? '',
    o.approvedBy ?? '',
    o.notes ?? '',
    o.arrivalBatch ?? '',
  ];
}


let _headerReady = false;

async function ensureHeader() {
  // Bootstrapping the header only matters once per process — schemaMapper
  // already creates every sheet + header at startup. Without this guard each
  // append/write paid an extra read (and, where ensureHeader also calls
  // getSheetNames, a whole-spreadsheet metadata call) first.
  if (_headerReady) return;
  // Ensure the sheet itself exists (silent no-op if it does).
  try {
    const names = await sheets.getSheetNames();
    if (!names.includes(SHEET)) {
      try { await sheets.addSheet(SHEET); } catch (_) { /* may race or already exist */ }
    }
  } catch (_) { /* sheet listing failure: try header write anyway */ }

  const rows = await sheets.readRange(SHEET, `A1:${columnLetter(COL_COUNT)}1`).catch(() => []);
  if (!rows.length || rows[0].length < COL_COUNT) {
    await sheets.updateRange(SHEET, `A1:${columnLetter(COL_COUNT)}1`, [HEADERS]);
  }
  _headerReady = true;
}

const { columnLetter } = require('./sheetsClient');


const _cache = ttlCache(10000, async () => {
  await ensureHeader();
  let failed = null;
  const rows = await sheets.readRange(SHEET, `A2:${columnLetter(COL_COUNT)}`).catch((e) => { failed = e || new Error('read failed'); return []; });
  return { rows: rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.design), failed };
});
function invalidateCache() { _cache.invalidate(); }

/** The photo rows. A read that fails comes back as an EMPTY list (as it always did). */
async function getAll() { return (await _cache.get()).rows; }

/**
 * DRV-1 — the photo rows, or a throw when the sheet could not be read. For a
 * screen or a check that must never take "could not be read" for "no photo
 * was ever sent" (📥 Photos from Drive: already-sent pictures).
 * @returns {Promise<Array<object>>}
 */
async function getAllStrict() {
  const c = await _cache.get();
  if (c.failed) { _cache.invalidate(); throw c.failed; }
  return c.rows;
}

/**
 * CAT-C1 — pure resolution over a row array (unit-testable):
 * with `arrivalBatch`: the active exact (design, batch) match or null —
 * NEVER another batch's photo (shades differ across shipments).
 * Without: the NEWEST active for the design (uploadedAt desc), so the
 * latest shipment's look wins on container-less screens.
 */
function pickActive(rows, design, arrivalBatch) {
  const d = upper(design);
  const actives = rows.filter((r) => upper(r.design) === d && r.status === 'active');
  if (!actives.length) return null;
  if (arrivalBatch !== undefined && arrivalBatch !== null && String(arrivalBatch).trim() !== '') {
    const b = upper(arrivalBatch);
    return actives.find((r) => upper(r.arrivalBatch) === b) || null;
  }
  return actives.sort((a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || ''))[0];
}

/** Find the *active* asset for a design (optionally batch-scoped), or null. */
async function findActive(design, arrivalBatch) {
  if (!design) return null;
  const all = await getAll();
  return pickActive(all, design, arrivalBatch);
}

/**
 * CAT-P1 (owner 14-Aug-2026) — every active PAGE of a design's catalogue,
 * in reading order.
 *
 * A design's shade card can run to more than one photo (9037 ships twelve
 * shades over two pages). Pages are simply the active rows for the design,
 * ordered oldest-first, so page 1 is the sheet the owner uploaded first —
 * no new column, no new sheet.
 *
 * The `replaced` status still does its old job: a REPLACED photo is not a
 * page, it is a previous version, so it never appears here. Which of the
 * two an upload becomes is the uploader's choice at upload time (see
 * designAssetsService.activateByApprovalRequestId).
 *
 * @returns {Promise<Array>} [] when the design has no active photo
 */
async function findActivePages(design, arrivalBatch) {
  if (!design) return [];
  const all = await getAll();
  return pickActivePages(all, design, arrivalBatch);
}

/** Pure half of findActivePages, for callers that already hold the rows. */
function pickActivePages(rows, design, arrivalBatch) {
  const d = upper(design);
  let actives = rows.filter((r) => upper(r.design) === d && r.status === 'active');
  if (arrivalBatch !== undefined && arrivalBatch !== null && String(arrivalBatch).trim() !== '') {
    const b = upper(arrivalBatch);
    actives = actives.filter((r) => upper(r.arrivalBatch) === b);
  }
  // Oldest first: the order they were added is the order they are read.
  return actives.sort((a, b) => (a.uploadedAt || '').localeCompare(b.uploadedAt || ''));
}

/** Find the most recent asset for a design regardless of status, or null. */
async function findLatest(design) {
  if (!design) return null;
  const all = await getAll();
  const d = upper(design);
  const matches = all.filter((r) => upper(r.design) === d);
  if (!matches.length) return null;
  return matches.sort((a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || ''))[0];
}

async function findByApprovalRequestId(requestId) {
  if (!requestId) return null;
  const all = await getAll();
  return all.find((r) => r.approvalRequestId === requestId) || null;
}

/** List assets, optionally filtered by status. */
async function list(status) {
  const all = await getAll();
  if (!status) return all;
  return all.filter((r) => r.status === status);
}

async function append(record) {
  await ensureHeader();
  await sheets.appendRows(SHEET, [toRow(record)]);
  invalidateCache();
}

async function updateStatus(rowIndex, newStatus, approvedBy) {
  // Touch only J (Status) and N (ApprovedBy) — never blank K/L/M.
  await sheets.batchUpdateRanges(SHEET, [
    { range: `J${rowIndex}`, values: [[newStatus]] },
    { range: `N${rowIndex}`, values: [[approvedBy ?? '']] },
  ]);
  invalidateCache();
}

/**
 * Mark currently-active assets for `design` as 'replaced' (idempotent).
 * CAT-C1: batch-scoped — only actives of the SAME arrival batch are
 * retired, so each (design, batch) keeps its own active photo. A blank
 * batch replaces only blank-batch (generic/legacy) actives.
 */
async function deactivatePriorActive(design, arrivalBatch) {
  const all = await getAll();
  const d = upper(design);
  const b = upper(arrivalBatch || '');
  const active = all.filter((r) => upper(r.design) === d && r.status === 'active'
    && upper(r.arrivalBatch || '') === b);
  if (!active.length) return 0;
  const updates = active.map((r) => ({ range: `J${r.rowIndex}`, values: [['replaced']] }));
  await sheets.batchUpdateRanges(SHEET, updates);
  invalidateCache();
  return active.length;
}

/** Cache the Telegram file_id after the first successful send for instant subsequent sends. */
async function setTelegramFileId(rowIndex, telegramFileId) {
  if (!rowIndex || !telegramFileId) return;
  await sheets.updateRange(SHEET, `I${rowIndex}`, [[telegramFileId]]);
  invalidateCache();
}

/**
 * Update shade list for an existing asset (admin edit).
 *
 * @param {number} rowIndex
 * @param {Array<{number:number,name:string}> | string[]} shadesOrNames
 *        Preferred: array of {number, name}. Legacy: array of strings (auto-assigned 1..N).
 */
async function setShades(rowIndex, shadesOrNames) {
  if (!rowIndex) return;
  let shades;
  if (Array.isArray(shadesOrNames) && shadesOrNames.length && typeof shadesOrNames[0] === 'object') {
    shades = shadesOrNames;
  } else if (Array.isArray(shadesOrNames)) {
    shades = shadesOrNames.map((n, i) => ({ number: i + 1, name: String(n) }));
  } else {
    shades = [];
  }
  await sheets.updateRange(SHEET, `D${rowIndex}`, [[serializeShades(shades)]]);
  // Also bump ShadeCount (column C) to stay consistent.
  await sheets.updateRange(SHEET, `C${rowIndex}`, [[shades.length]]);
  invalidateCache();
}

// Legacy alias — kept so any old callers still work.
const setShadeNames = setShades;

module.exports = {
  SHEET,
  HEADERS,
  ensureHeader,
  getAll,
  getAllStrict,
  findActive,
  pickActive,
  findActivePages,
  pickActivePages,
  findLatest,
  findByApprovalRequestId,
  list,
  append,
  updateStatus,
  deactivatePriorActive,
  setTelegramFileId,
  setShades,
  setShadeNames,
  parseShades,
  serializeShades,
  invalidateCache,
};
