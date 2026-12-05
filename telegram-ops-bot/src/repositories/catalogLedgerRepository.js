/**
 * Data access for CatalogLedger sheet — audit trail for physical catalog movements.
 *
 * Every supply, loan, or return creates a row here. Returns update the existing
 * row's Status and DateReturned rather than creating new rows.
 */

const sheets = require('./sheetsClient');
const { ttlCache } = require('../utils/ttlCache');
const { str, num } = require('../utils/text');
const idGenerator = require('../utils/idGenerator');

const SHEET = 'CatalogLedger';
const HEADERS = [
  'LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action',
  'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned',
  'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt',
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
  };
}

/** First defined value among the given spellings (snake_case or camelCase). */
function pick(o, ...keys) {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

/**
 * CAT-F2 (05-Dec-2026) — accepts BOTH spellings of every field. The only
 * caller (the catalog_supply / catalog_loan executor) passes camelCase and
 * no id; the snake_case-only reads wrote a row with a blank LedgerId, size,
 * recipient, dates and approvers, which `getAll()` then dropped — the
 * hand-out was invisible to the tracker and could never be returned.
 */
function toRow(o) {
  return [
    str(pick(o, 'ledger_id', 'ledgerId')),
    str(o.design),
    str(pick(o, 'catalog_size', 'catalogSize')),
    str(o.warehouse),
    o.quantity ?? 0,
    o.action ?? '',
    str(pick(o, 'recipient_type', 'recipientType')),
    str(pick(o, 'recipient_name', 'recipientName')),
    o.status ?? 'active',
    pick(o, 'date_out', 'dateOut') ?? '',
    pick(o, 'date_returned', 'dateReturned') ?? '',
    str(pick(o, 'requested_by', 'requestedBy')),
    str(pick(o, 'approved_by', 'approvedBy')),
    str(pick(o, 'approval_request_id', 'approvalRequestId')),
    o.notes ?? '',
    pick(o, 'created_at', 'createdAt') ?? new Date().toISOString(),
  ];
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

  const rows = await sheets.readRange(SHEET, `A1:${columnLetter(COL_COUNT)}1`).catch(() => []);
  if (!rows.length || rows[0].length < COL_COUNT) {
    await sheets.updateRange(SHEET, `A1:${columnLetter(COL_COUNT)}1`, [HEADERS]);
  }
  _headerReady = true;
}


const _cache = ttlCache(10000, async () => {
  await ensureHeader();
  const rows = await sheets.readRange(SHEET, `A2:${columnLetter(COL_COUNT)}`).catch(() => []);
  return rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.ledger_id);
});
function invalidateCache() { _cache.invalidate(); }

async function getAll() { return _cache.get(); }

/**
 * Appends one ledger row. With no id given one is minted
 * (`CLG-YYYYMMDD-XXXXXXXX`, the house idGenerator shape: never all digits,
 * random suffix so two appends in one millisecond differ). Returns the id
 * written.
 */
async function append(record) {
  await ensureHeader();
  const ledgerId = str(pick(record, 'ledger_id', 'ledgerId')) || idGenerator.generate('CLG');
  await sheets.appendRows(SHEET, [toRow({ ...record, ledger_id: ledgerId, ledgerId })]);
  invalidateCache();
  return ledgerId;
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

async function getRecent(limit) {
  const all = await getAll();
  const sorted = [...all].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  return sorted.slice(0, limit || 20);
}

module.exports = {
  SHEET,
  HEADERS,
  getAll,
  append,
  findByRecipient,
  findActive,
  findByApprovalRequestId,
  findActiveByIds,
  markReturned,
  getRecent,
  ensureHeader,
  invalidateCache,
};
