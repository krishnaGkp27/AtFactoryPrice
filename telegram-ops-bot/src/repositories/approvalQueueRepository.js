/**
 * Data access for ApprovalQueue sheet.
 * Columns: RequestID | User | ActionJSON | RiskReason | Status | CreatedAt | ResolvedAt | Approver
 *
 * APR-1 (owner, 01-Sep-2026) — column H `Approver` records WHO released the
 * request, readably, in the sheet itself. Before it, the decider survived
 * only inside the opaque ActionJSON blob or in AuditLog, and AuditLog is on
 * its way to Postgres; on several paths it was recorded nowhere at all.
 *
 * Two things this column is deliberately NOT:
 *   • it is not "whoever flipped the Status cell". A transfer is flipped to
 *     approved by the destination RECEIVER and a supply request by the
 *     assigned DISPATCH hand — naming either as the approver would
 *     manufacture a false audit trail on exactly the rows that matter most.
 *     `approverStamp.labelFor()` resolves the real approver per action.
 *   • it is not a gate. Nothing reads it back to decide anything; approval
 *     policy stays entirely in risk/evaluate.js.
 */

const sheets = require('./sheetsClient');
const mutex = require('../utils/asyncMutex');

const SHEET = 'ApprovalQueue';
const HEADERS = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];

let _headerReady = false;

async function ensureHeader() {
  // Bootstrapping the header only matters once per process — schemaMapper
  // already creates every sheet + header at startup. Without this guard each
  // append/write paid an extra read (and, where ensureHeader also calls
  // getSheetNames, a whole-spreadsheet metadata call) first.
  if (_headerReady) return;
  // APR-1 — both bounds are derived from HEADERS, never literals: the live
  // sheet already had 7 columns, so a hardcoded `< 7` would have found the
  // header "complete" and left the new column permanently unnamed (the
  // unlabelled-column drift the 14-Aug sheet audit found on AuditLog).
  const lastCol = String.fromCharCode('A'.charCodeAt(0) + HEADERS.length - 1);
  const rows = await sheets.readRange(SHEET, `A1:${lastCol}1`);
  if (!rows.length || rows[0].length < HEADERS.length) {
    await sheets.updateRange(SHEET, `A1:${lastCol}1`, [HEADERS]);
  }
  _headerReady = true;
}

async function append(record) {
  await ensureHeader();
  const row = [
    record.requestId ?? '',
    record.user ?? '',
    typeof record.actionJSON === 'string' ? record.actionJSON : JSON.stringify(record.actionJSON || {}),
    record.riskReason ?? '',
    record.status ?? 'pending',
    record.createdAt || new Date().toISOString(),
    record.resolvedAt ?? '',
  ];
  await sheets.appendRows(SHEET, [row]);
  // ANL-2 — approval_queued is the completions signal for every wizard that
  // queues, and ~25 producers reach this seam (flows, services, controller):
  // tracking anywhere else misses most of them. Lazy require: repositories
  // must not eagerly pull the service layer.
  try {
    const aj = typeof record.actionJSON === 'string'
      ? JSON.parse(record.actionJSON || '{}') : (record.actionJSON || {});
    require('../services/usageTracker').track({
      userId: record.user, surface: 'approval', feature: aj.action || 'other',
      event: 'approval_queued', requestId: record.requestId,
    });
  } catch (_) { /* analytics never breaks a queue write */ }
  return record;
}

async function getAllPending() {
  const rows = await sheets.readRange(SHEET, 'A2:H');
  return rows
    .filter((r) => (r[4] || '').toString().toLowerCase() === 'pending')
    .map((r) => ({
      requestId: r[0],
      user: r[1],
      actionJSON: safeParse(r[2]),
      riskReason: r[3],
      status: r[4],
      createdAt: r[5],
      resolvedAt: r[6],
      approver: r[7] || '',
    }));
}

/**
 * Resolve a request: Status (E), ResolvedAt (G) and, when known, the
 * Approver (H).
 *
 * The write is two disjoint ranges rather than one E:H span so CreatedAt (F)
 * is never touched. The old code spanned E:G and had to re-read F and write
 * it back — a round-trip that reads a FORMATTED value and writes it back as
 * USER_ENTERED, quietly rewriting the cell's type. Not copying that forward.
 *
 * @param {string} requestId
 * @param {string} status 'approved' | 'rejected'
 * @param {string} [resolvedAt] ISO instant
 * @param {string} [approver] already-resolved display label — see
 *   `approverStamp.labelFor()`. Omitted leaves H untouched, never blanked.
 */
function updateStatus(requestId, status, resolvedAt, approver, patch = null) {
  const write = async () => {
    const rows = await sheets.readRange(SHEET, 'A2:H');
    const idx = rows.findIndex((r) => String(r[0]) === String(requestId));
    if (idx === -1) return false;
    const rowIndex = idx + 2;
    const updates = [{ range: `E${rowIndex}`, values: [[status]] }];
    const stamp = resolvedAt || new Date().toISOString();
    if (approver) {
      updates.push({ range: `G${rowIndex}:H${rowIndex}`, values: [[stamp, String(approver)]] });
    } else {
      updates.push({ range: `G${rowIndex}`, values: [[stamp]] });
    }
    // RET-9 — what the executor did, in the SAME write: a request marked
    // approved says it for itself, or not at all. One that does not fit the
    // cell, or a cell that cannot be read, is left out; the status is not.
    const details = patch && detailsWith(rows[idx][2], patch);
    if (details) updates.push({ range: `C${rowIndex}`, values: [[details]] });
    lastResolved = null;
    await sheets.batchUpdateRanges(SHEET, updates);
    return true;
  };
  return patch ? withDetails(requestId, write) : write();
}

let lastResolved = null; // the decided requests as read last: { at, rows }

/**
 * RET-9 — the decided requests as they were read within the last minute, or
 * null once that is longer ago or one was closed since. For the price goods go
 * on the shelf at; never to decide what a request may do.
 */
const recentResolved = () => (lastResolved && Date.now() - lastResolved.at < 60000 ? lastResolved.rows : null);

/** RPT-2 — resolved (non-pending) rows, for the Supplies browser. */
async function getResolved() {
  const at = Date.now();
  const rows = (await sheets.readRange(SHEET, 'A2:H'))
    .filter((r) => (r[4] || '').toString().toLowerCase() !== 'pending')
    .map((r) => ({
      requestId: r[0], user: r[1], actionJSON: safeParse(r[2]),
      riskReason: r[3], status: r[4], createdAt: r[5], resolvedAt: r[6], approver: r[7] || '',
    }));
  lastResolved = { at, rows };
  return rows;
}

/**
 * SUB-1 — append exactly once per requestId.
 *
 * `append` is a blind write, and it has ~40 callers — every submit door in
 * the bot. When a door mints its request id at CONFIRM-RENDER time and
 * routes through here, a re-entered submit (album burst, double tap, retry
 * after a timeout) collapses into the row that already exists instead of
 * becoming a second pending request with its own admin card.
 *
 * Serialised per requestId on the existing asyncMutex, so two concurrent
 * calls with the same id cannot both pass the existence check: the second
 * waits, then sees the first's row. Sheets has no unique constraint — this
 * mutex plus the read-before-write IS the constraint, and it holds because
 * the bot is a single process (the same assumption every approval action
 * already rests on).
 *
 * @returns {Promise<{created:boolean, existing:object|null}>}
 */
async function appendOnce(record) {
  const requestId = String(record.requestId || '');
  if (!requestId) { await append(record); return { created: true, existing: null }; }
  return mutex.runExclusive(`apq-append:${requestId}`, async () => {
    const existing = await getByRequestId(requestId);
    if (existing) return { created: false, existing };
    await append(record);
    return { created: true, existing: null };
  });
}

/** Get one approval queue row by requestId (any status). */
async function getByRequestId(requestId) {
  const rows = await sheets.readRange(SHEET, 'A2:H');
  const r = rows.find((row) => String(row[0]) === String(requestId));
  if (!r) return null;
  return {
    requestId: r[0],
    user: r[1],
    actionJSON: safeParse(r[2]),
    riskReason: r[3],
    status: r[4],
    createdAt: r[5],
    resolvedAt: r[6],
    approver: r[7] || '',
  };
}

/** TRID-1 — every row WITH its absolute sheet row number (repair tooling).
 *  While duplicate requestIds exist, all id-keyed updates are ambiguous —
 *  repairs must address the physical row. */
async function getAllWithRowIndex() {
  const at = Date.now();
  const rows = (await sheets.readRange(SHEET, 'A2:H')).map((r, i) => ({
    rowIndex: i + 2,
    requestId: r[0], user: r[1], actionJSON: safeParse(r[2]),
    riskReason: r[3], status: r[4], createdAt: r[5], resolvedAt: r[6], approver: r[7] || '',
  }));
  lastResolved = { at, rows: rows.filter((r) => (r.status || '').toString().toLowerCase() !== 'pending') };
  return rows;
}

/**
 * TRID-1 — rewrite column A (RequestID) of ONE specific row. Guarded
 * compare-and-set: refuses when the cell no longer holds `expectedOldId`
 * (row moved / concurrent write), so the repair can never rename the
 * wrong row.
 * @param {number} rowIndex absolute sheet row (2-based data rows)
 * @param {string} expectedOldId
 * @param {string} newId
 * @returns {Promise<boolean>} true when the cell was rewritten
 */
async function renameRequestIdAtRow(rowIndex, expectedOldId, newId) {
  const cell = await sheets.readRange(SHEET, `A${rowIndex}:A${rowIndex}`);
  const current = cell && cell[0] ? String(cell[0][0] || '') : '';
  if (current !== String(expectedOldId)) return false;
  await sheets.updateRange(SHEET, `A${rowIndex}`, [[String(newId)]]);
  return true;
}

function safeParse(str) {
  try {
    return JSON.parse(str || '{}');
  } catch {
    return {};
  }
}

/**
 * CAT-E1 — one writer of a request's details (its ActionJSON cell) at a
 * time. Every write of that cell is read → merge → write, and the sheet has
 * no compare-and-set: two of them running together lose one patch (a 🔔
 * reminder's mark written over an approval's, or the other way round).
 * `updateActionJSON` runs under this lock by itself; a caller that builds
 * the cell with {@link actionJSONOp} and sends it inside a larger write
 * holds it from the read to the end of that write.
 *
 * Never call updateActionJSON from inside `fn` for the same request: it
 * would wait for itself.
 *
 * @template T
 * @param {string} requestId
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withDetails(requestId, fn) {
  return mutex.runExclusive(`apq-details:${requestId}`, fn);
}

/**
 * CAT-E1 — the write that merges `patch` into a request's ActionJSON, as one
 * part of an all-or-nothing write together with other sheets
 * (sheetsClient.atomicWrite): the request can then say for itself whether
 * that write landed. Reads the row afresh. Call it, and send the write,
 * inside {@link withDetails}.
 *
 * Unlike updateActionJSON, a cell that cannot be read as JSON is never
 * written over: it throws.
 *
 * @param {string} requestId
 * @param {object} patch
 * @returns {Promise<{sheet: string, row: number, col: number, values: Array<Array>}|null>} null when the request is not on the sheet
 */
async function actionJSONOp(requestId, patch) {
  const rows = await sheets.readRange(SHEET, 'A2:H');
  const idx = rows.findIndex((r) => String(r[0]) === String(requestId));
  if (idx === -1) return null;
  const cell = rows[idx][2];
  let existing = {};
  if (cell != null && String(cell).trim() !== '') {
    existing = JSON.parse(cell);
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) throw new Error('the request holds no details');
  }
  return { sheet: SHEET, row: idx + 2, col: 3, values: [[JSON.stringify({ ...existing, ...patch })]] };
}

/**
 * A request's details cell with `patch` merged in; null when it cannot be read
 * (it is never written over) or would not fit the cell with `room` to spare.
 */
function detailsWith(cell, patch, room = 0) {
  try {
    const details = JSON.stringify({ ...JSON.parse(cell || '{}'), ...patch });
    return details.length <= ACTION_JSON_MAX - room ? details : null;
  } catch (_) { return null; }
}

/**
 * RET-9 — read a waiting request's details now, and answer the function that
 * makes the range which merges a patch into them, for ONE request to Google
 * together with the rows of another sheet (sheetsClient.batchUpdateRanges): a
 * sale's record of what it sold goes out with the goods. Call it, and send the
 * batch, inside {@link withDetails}: nobody writes the cell in between.
 * @returns {Promise<(patch:object, room?:number)=>({sheet:string, range:string, values:Array<Array>}|null)>}
 *   it answers null when the request is not on the sheet, or {@link detailsWith} says so
 */
async function detailsWriter(requestId) {
  const rows = await sheets.readRange(SHEET, 'A2:H');
  const at = rows.findIndex((r) => String(r[0]) === String(requestId) && (r[4] || '').toString().toLowerCase() === 'pending'); // the row the executor works on
  return (patch, room) => {
    const details = at === -1 ? null : detailsWith(rows[at][2], patch, room);
    return details && { sheet: SHEET, range: `C${at + 2}`, values: [[details]] };
  };
}

/**
 * Google Sheets holds at most 50,000 characters in one cell, and a request's
 * details (its ActionJSON) are ONE cell (column C). A write past it is
 * refused by Google.
 */
const ACTION_JSON_MAX = 50000;

/**
 * TRF-26 (review, A3) — the length of the ActionJSON cell that merging
 * `patch` into `existing` would write, measured as {@link updateActionJSON}
 * writes it (the merged object as JSON). A caller about to write a large
 * record compares it with {@link ACTION_JSON_MAX} BEFORE anything moves.
 * @param {object} existing the request's ActionJSON as read
 * @param {object} patch
 * @returns {number}
 */
function actionJSONLength(existing, patch) {
  return JSON.stringify({ ...(existing || {}), ...(patch || {}) }).length;
}

/**
 * Merge `patch` into the row's actionJSON and persist. Used by the
 * multi-stage supply-request flow to record stage transitions
 * (confirmedByDispatch, dispatchDecline, etc.) without bloating the
 * sheet schema. Returns true if the row was found and updated.
 *
 * One at a time per request ({@link withDetails}): the read and the write
 * of one call are never interleaved with another's.
 *
 * @param {string} requestId
 * @param {object} patch
 * @returns {Promise<boolean>}
 */
function updateActionJSON(requestId, patch) {
  return withDetails(requestId, async () => {
    const rows = await sheets.readRange(SHEET, 'A2:H');
    const idx = rows.findIndex((r) => String(r[0]) === String(requestId));
    if (idx === -1) return false;
    const rowIndex = idx + 2;
    const existing = safeParse(rows[idx][2]);
    const merged = { ...existing, ...patch };
    await sheets.updateRange(SHEET, `C${rowIndex}`, [[JSON.stringify(merged)]]);
    return true;
  });
}

module.exports = {
  append, appendOnce, getAllPending, getResolved, recentResolved, updateStatus, updateActionJSON, actionJSONOp, detailsWriter, withDetails, getByRequestId,
  getAllWithRowIndex, renameRequestIdAtRow, ensureHeader, ACTION_JSON_MAX, actionJSONLength,
  _internals: { forget: () => { lastResolved = null; } }, // for tests that change the queue behind it
};
