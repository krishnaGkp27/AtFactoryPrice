/**
 * Data access for CatalogStock sheet — physical catalog inventory per design × size × warehouse.
 *
 * Each row tracks stock for one combination: e.g. design 9006, Big, Lagos.
 * Quantities: total = in_office + with_customers + with_marketers.
 */

const sheets = require('./sheetsClient');
const { ttlCache } = require('../utils/ttlCache');
const { str, num } = require('../utils/text');

const SHEET = 'CatalogStock';
const HEADERS = [
  'Design', 'CatalogSize', 'Warehouse', 'TotalQty',
  'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt',
];
const COL_COUNT = HEADERS.length;

/** Short-lived cache to avoid hammering the API during batch ops. */


function parseRow(r, rowIndex) {
  return {
    rowIndex,
    design: str(r[0]),
    catalog_size: str(r[1]),
    warehouse: str(r[2]),
    total_qty: num(r[3]),
    in_office_qty: num(r[4]),
    with_customers_qty: num(r[5]),
    with_marketers_qty: num(r[6]),
    updated_at: str(r[7]),
  };
}

/**
 * FIX-CATSTOCK (04-Dec-2026) — 🗂 Manage Catalog Stock hands a NEW row over in
 * camelCase (`catalogSize`, `inOfficeQty` …) while this function read
 * snake_case only. So "➕ Add Catalog Stock" for a design + size + place that
 * had no row yet wrote a row with NO size and ZERO quantity, and told the
 * admin "Added: 5". The next add could not find that row (it has no size)
 * and wrote another. Both spellings are read now.
 */
function pick(o, snake, camel) {
  const v = o[snake];
  return (v === undefined || v === null || v === '') ? o[camel] : v;
}

function toRow(o) {
  const inOffice = num(pick(o, 'in_office_qty', 'inOfficeQty'));
  const withCust = num(pick(o, 'with_customers_qty', 'withCustomersQty'));
  const withMkt = num(pick(o, 'with_marketers_qty', 'withMarketersQty'));
  return [
    o.design ?? '',
    pick(o, 'catalog_size', 'catalogSize') ?? '',
    o.warehouse ?? '',
    inOffice + withCust + withMkt,
    inOffice,
    withCust,
    withMkt,
    pick(o, 'updated_at', 'updatedAt') ?? new Date().toISOString(),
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
  let failed = null;
  const rows = await sheets.readRange(SHEET, `A2:${columnLetter(COL_COUNT)}`).catch((e) => { failed = e || new Error('read failed'); return []; });
  return { rows: rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.design), failed };
});
function invalidateCache() { _cache.invalidate(); }

/** The stock rows. A read that fails comes back as an EMPTY list (as it always did). */
async function getAll() { return (await _cache.get()).rows; }

/**
 * The stock rows, or a throw when the sheet could not be read. For a screen
 * that would otherwise say "no catalogue stock is recorded" about a sheet it
 * simply failed to read (CAT-H1).
 * @returns {Promise<Array<object>>}
 */
async function getAllStrict() {
  const c = await _cache.get();
  if (c.failed) { _cache.invalidate(); throw c.failed; }
  return c.rows;
}

async function find(design, catalogSize, warehouse) {
  const all = await getAll();
  const d = (design || '').toLowerCase();
  const s = (catalogSize || '').toLowerCase();
  const w = (warehouse || '').toLowerCase();
  return all.find(
    (r) => r.design.toLowerCase() === d
      && r.catalog_size.toLowerCase() === s
      && r.warehouse.toLowerCase() === w,
  ) || null;
}

async function findByDesign(design) {
  const all = await getAll();
  const d = (design || '').toLowerCase();
  return all.filter((r) => r.design.toLowerCase() === d);
}

async function findByWarehouse(warehouse) {
  const all = await getAll();
  const w = (warehouse || '').toLowerCase();
  return all.filter((r) => r.warehouse.toLowerCase() === w);
}

async function append(record) {
  await ensureHeader();
  await sheets.appendRows(SHEET, [toRow(record)]);
  invalidateCache();
}

async function updateQty(rowIndex, inOfficeQty, withCustomersQty, withMarketersQty) {
  const inOffice = num(inOfficeQty);
  const withCust = num(withCustomersQty);
  const withMkt = num(withMarketersQty);
  const total = inOffice + withCust + withMkt;
  const now = new Date().toISOString();
  await sheets.updateRange(SHEET, `D${rowIndex}:H${rowIndex}`, [[
    total, inOffice, withCust, withMkt, now,
  ]]);
  invalidateCache();
}

async function getDesignsWithStock(warehouse) {
  const all = await getAll();
  const w = (warehouse || '').toLowerCase();
  const rows = all.filter((r) => r.warehouse.toLowerCase() === w && r.in_office_qty > 0);

  const map = new Map();
  for (const r of rows) {
    const key = r.design.toLowerCase();
    if (!map.has(key)) {
      map.set(key, { design: r.design, sizes: {} });
    }
    map.get(key).sizes[r.catalog_size] = r.in_office_qty;
  }
  return Array.from(map.values());
}

module.exports = {
  SHEET,
  HEADERS,
  _internals: { toRow },
  getAll,
  getAllStrict,
  find,
  findByDesign,
  findByWarehouse,
  append,
  updateQty,
  getDesignsWithStock,
  ensureHeader,
  invalidateCache,
};
