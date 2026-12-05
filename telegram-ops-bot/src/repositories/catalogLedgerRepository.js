/**
 * Data access for CatalogLedger sheet — audit trail for physical catalog movements.
 *
 * Every supply, loan, or return creates a row here. Returns update the existing
 * row's Status and DateReturned rather than creating new rows.
 *
 * CAT-L1 (owner, 05-Dec-2026) — column Q `Load` names the load the
 * handed-out catalogue was taken from (utils/catalogueLoad); empty = earlier
 * stock. A return goes back to that load.
 */

const sheets = require('./sheetsClient');
const { ttlCache } = require('../utils/ttlCache');
const { str, num } = require('../utils/text');

const SHEET = 'CatalogLedger';
const HEADERS = [
  'LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action',
  'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned',
  'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt',
  // CAT-L1 — the one new LAST column (Q): the load; empty = earlier stock.
  'Load',
];
const COL_COUNT = HEADERS.length;

/** Short-lived cache to avoid hammering the API during batch ops. */


function parseRow(r, rowIndex) {
  return {
    rowIndex,
    ledger_id: str(r[0]),
    design: str(r[1]),
    catalog_size: str(r[2]),
    warehouse: str(r[3]),
    quantity: num(r[4]),
    action: str(r[5]),
    recipient_type: str(r[6]),
    recipient_name: str(r[7]),
    status: str(r[8]).toLowerCase() || 'active',
    date_out: str(r[9]),
    date_returned: str(r[10]),
    requested_by: str(r[11]),
    approved_by: str(r[12]),
    approval_request_id: str(r[13]),
    notes: str(r[14]),
    created_at: str(r[15]),
    // CAT-L1 — a row written before column Q existed reads '' (earlier stock).
    load: str(r[16]),
  };
}

/**
 * FIX-CATLEDGER (04-Dec-2026) — the approval executor hands this record in
 * camelCase (`catalogSize`, `recipientName`, `dateOut` …) and with no id,
 * while this function read snake_case only. So every approved catalogue
 * supply or loan wrote a row with NO ledger id, NO size, NO recipient and
 * NO date: the counts on CatalogStock moved, but `getAll` drops a row
 * without an id, and the bot could never say who held a catalogue nor take
 * one back. Both spellings are read now, and a row with no id gets one.
 */
function pick(o, snake, camel) {
  const v = o[snake];
  return (v === undefined || v === null || v === '') ? o[camel] : v;
}

function toRow(o) {
  return [
    pick(o, 'ledger_id', 'ledgerId') || mintId(),
    o.design ?? '',
    pick(o, 'catalog_size', 'catalogSize') ?? '',
    o.warehouse ?? '',
    o.quantity ?? 0,
    o.action ?? '',
    pick(o, 'recipient_type', 'recipientType') ?? '',
    pick(o, 'recipient_name', 'recipientName') ?? '',
    o.status ?? 'active',
    pick(o, 'date_out', 'dateOut') ?? '',
    pick(o, 'date_returned', 'dateReturned') ?? '',
    pick(o, 'requested_by', 'requestedBy') ?? '',
    pick(o, 'approved_by', 'approvedBy') ?? '',
    pick(o, 'approval_request_id', 'approvalRequestId') ?? '',
    o.notes ?? '',
    pick(o, 'created_at', 'createdAt') ?? new Date().toISOString(),
    // CAT-L1 — the load; '' = earlier stock.
    o.load == null ? '' : String(o.load),
  ];
}

/** `CLG-20261204-1A2B3C4D` — random, so it cannot repeat across restarts (CUS-ID3). */
function mintId() {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `CLG-${day}-${require('crypto').randomBytes(4).toString('hex').toUpperCase()}`;
}

const { columnLetter } = require('./sheetsClient');

let _headerReady = false;

async function ensureHeader() {
  // Bootstrapping the header only matters once per process — schemaMapper
  // already creates every sheet + header at startup. Without this guard each
  // append/write paid an extra read (and, where ensureHeader also calls
  // getSheetNames, a whole-spreadsheet metadata call) first.
  if (_headerReady) return;
  try {
    const names = await sheets.getSheetNames();
    if (!names.includes(SHEET)) {
      try { await sheets.addSheet(SHEET); } catch (_) { /* may race or already exist */ }
    }
  } catch (_) { /* sheet listing failure: try header write anyway */ }

  // A header row that could not be read is tried again by the next caller.
  if (await widenHeader()) _headerReady = true;
}

/**
 * CAT-L1 — the header row is WIDENED, never rewritten: only the cells past
 * the last named one are written (the paymentRequestsRepository pattern), so
 * a live sheet gains `Load` in Q1 and A1:P1 are left as they are. A header
 * row that could not be read is left alone.
 * @returns {Promise<boolean>} false when it could not be read
 */
async function widenHeader() {
  let rows;
  try { rows = await sheets.readRange(SHEET, `A1:${columnLetter(COL_COUNT)}1`); } catch (_) { return false; }
  const head = (rows && rows[0]) || [];
  let have = 0;
  head.forEach((c, i) => { if (str(c)) have = i + 1; });
  if (!have) {
    await sheets.updateRange(SHEET, `A1:${columnLetter(COL_COUNT)}1`, [HEADERS]);
  } else if (have < COL_COUNT) {
    await sheets.updateRange(SHEET, `${columnLetter(have + 1)}1:${columnLetter(COL_COUNT)}1`, [HEADERS.slice(have)]);
  }
  return true;
}


const _cache = ttlCache(10000, async () => {
  await ensureHeader();
  let failed = null;
  const rows = await sheets.readRange(SHEET, `A2:${columnLetter(COL_COUNT)}`).catch((e) => { failed = e || new Error('read failed'); return []; });
  return { rows: rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.ledger_id), failed };
});
function invalidateCache() { _cache.invalidate(); }

/** The readable ledger rows. A read that fails comes back as an EMPTY list (as it always did). */
async function getAll() { return (await _cache.get()).rows; }

/**
 * The readable ledger rows, or a throw when the sheet could not be read.
 * For a caller that draws a conclusion from a row being ABSENT (CAT-H1: "no
 * ledger row answers for this request, so the catalogue is still out"): to
 * such a caller an unread ledger must not look like an empty one.
 * @returns {Promise<Array<object>>}
 */
async function getAllStrict() {
  const c = await _cache.get();
  if (c.failed) { _cache.invalidate(); throw c.failed; }
  return c.rows;
}

async function append(record) {
  await ensureHeader();
  await sheets.appendRows(SHEET, [toRow(record)]);
  invalidateCache();
}

/**
 * CAT-E1 — NEW rows (each given an id when it has none) as one part of an
 * all-or-nothing write (sheetsClient.atomicWrite). Cells are stored exactly
 * as given: a customer's name, a design code and a day are the text they
 * are. The caller drops this cache after the write.
 * @param {Array<object>} records the shape `append` takes
 * @returns {{sheet: string, append: Array<Array>}|null} null when there is nothing to add
 */
function appendOp(records) {
  const exact = require('./catalogStockRepository')._internals.exactCells;
  const rows = (records || []).map(toRow).map((row) => exact(row, 1));
  return rows.length ? { sheet: SHEET, append: rows } : null;
}

async function findByRecipient(recipientName, recipientType) {
  const all = await getAll();
  const n = (recipientName || '').toLowerCase();
  const t = (recipientType || '').toLowerCase();
  return all.filter(
    (r) => r.recipient_name.toLowerCase() === n
      && (!t || r.recipient_type.toLowerCase() === t),
  );
}

async function findActive(recipientName, recipientType) {
  const matches = await findByRecipient(recipientName, recipientType);
  return matches.filter((r) => r.status === 'active');
}

async function findByApprovalRequestId(requestId) {
  if (!requestId) return null;
  const all = await getAll();
  return all.find((r) => r.approval_request_id === requestId) || null;
}

async function findActiveByIds(ledgerIds) {
  if (!ledgerIds || !ledgerIds.length) return [];
  const all = await getAll();
  const idSet = new Set(ledgerIds.map((id) => str(id)));
  return all.filter((r) => idSet.has(r.ledger_id) && r.status === 'active');
}

async function markReturned(rowIndex, approvedBy, dateReturned) {
  const returned = dateReturned || new Date().toISOString().split('T')[0];
  await sheets.batchUpdateRanges(SHEET, [
    { range: `I${rowIndex}`, values: [['returned']] },
    { range: `K${rowIndex}`, values: [[returned]] },
    { range: `M${rowIndex}`, values: [[approvedBy ?? '']] },
  ]);
  invalidateCache();
}

/**
 * FIX-CATRETURN — rows marked returned, as parts of an all-or-nothing write
 * (sheetsClient.atomicWrite): the same three cells {@link markReturned}
 * writes (the status, when it came back, who approved the return). The
 * caller drops this cache after the write.
 * @param {number[]} rowIndexes sheet rows (2 = the first data row)
 * @param {string} approvedBy
 * @param {string} [dateReturned] ISO instant; now when left out
 * @returns {Array<{sheet: string, row: number, col: number, values: Array<Array>}>}
 */
function returnedOps(rowIndexes, approvedBy, dateReturned) {
  const when = dateReturned || new Date().toISOString();
  const ops = [];
  for (const rowIndex of rowIndexes || []) {
    if (!Number.isInteger(rowIndex) || rowIndex < 2) continue;
    ops.push({ sheet: SHEET, row: rowIndex, col: 9, values: [['returned']] });
    ops.push({ sheet: SHEET, row: rowIndex, col: 11, values: [[when]] });
    ops.push({ sheet: SHEET, row: rowIndex, col: 13, values: [[String(approvedBy ?? '')]] });
  }
  return ops;
}

async function getRecent(limit) {
  const all = await getAll();
  const sorted = [...all].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  return sorted.slice(0, limit || 20);
}

module.exports = {
  SHEET,
  HEADERS,
  _internals: { toRow, mintId },
  getAll,
  getAllStrict,
  append,
  appendOp,
  findByRecipient,
  findActive,
  findByApprovalRequestId,
  findActiveByIds,
  markReturned,
  returnedOps,
  getRecent,
  ensureHeader,
  invalidateCache,
};
