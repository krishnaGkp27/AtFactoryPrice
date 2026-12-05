/**
 * Data access for CatalogStock sheet — physical catalog inventory per design × size × warehouse.
 *
 * Each row tracks stock for one combination: e.g. design 9006, Big, Lagos.
 * Quantities: total = in_office + with_customers + with_marketers.
 *
 * CAT-L1 (owner, 05-Dec-2026) — stock is kept PER LOAD. Column I `Load`
 * names the approved catalogue entry the row's catalogues came in with
 * (utils/catalogueLoad: `05-Dec-2026 · R-4F72A1C3`); an empty cell is
 * `earlier stock`. The row of a writer is design + size + place + load
 * (utils/catalogueKey); screens and sums take every load of a design + size
 * + place together.
 */

const sheets = require('./sheetsClient');
const { ttlCache } = require('../utils/ttlCache');
const { str, num } = require('../utils/text');

const SHEET = 'CatalogStock';
const HEADERS = [
  'Design', 'CatalogSize', 'Warehouse', 'TotalQty',
  'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt',
  // CAT-L1 — the one new LAST column (I): the load; empty = earlier stock.
  'Load',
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
    // CAT-L1 — a row written before column I existed reads '' (earlier stock).
    load: str(r[8]),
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
    // CAT-L1 — the load; '' = earlier stock.
    o.load == null ? '' : String(o.load),
  ];
}

const { columnLetter } = require('./sheetsClient');
const { isRow, rowsOf, rowsAtPlace } = require('../utils/catalogueKey');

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
 * a live sheet gains `Load` in I1 and A1:H1 are left as they are. A header
 * row that could not be read is left alone: "could not be read" is never
 * "empty".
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

/**
 * The row of a design + size + place + load: the first one, by the one
 * reading of "the same row" every catalogue writer uses (utils/catalogueKey:
 * letter case, doubled spaces and characters that cannot be seen do not make
 * two rows of one).
 *
 * FOR A SCREEN ONLY. A writer never takes "the first one": it asks for
 * every row of the key ({@link findAllFresh}) and writes nothing when the
 * sheet holds more than one.
 * @param {string} load '' = earlier stock; REQUIRED (CAT-L1)
 */
async function find(design, catalogSize, warehouse, load) {
  const all = await getAll();
  return all.find((r) => isRow(r, design, catalogSize, warehouse, load)) || null;
}

/**
 * Is there a row of this design + size + place + load? Read AFRESH; the
 * first one, or null when the sheet holds none. THROWS when the sheet could
 * not be read: "could not be read" is never "there is no such row". For
 * asking whether a row is there (did a write land?), never for choosing the
 * row to write: see {@link findAllFresh}.
 * @param {string} load '' = earlier stock; REQUIRED (CAT-L1)
 * @returns {Promise<object|null>}
 */
async function findFresh(design, catalogSize, warehouse, load) {
  invalidateCache();
  const all = await getAllStrict();
  return all.find((r) => isRow(r, design, catalogSize, warehouse, load)) || null;
}

/**
 * EVERY row of a design + size + place + load, read AFRESH: what a writer
 * asks for. None = there is no row (a new one may be added); one = the row;
 * more than one = the sheet holds the same key twice, and the writer changes
 * neither (utils/catalogueKey.doubledText names them).
 * THROWS when the sheet could not be read.
 * @param {string} load '' = earlier stock; REQUIRED (CAT-L1)
 * @returns {Promise<Array<object>>}
 */
async function findAllFresh(design, catalogSize, warehouse, load) {
  invalidateCache();
  return rowsOf(await getAllStrict(), design, catalogSize, warehouse, load);
}

/**
 * CAT-L1 — every row of a design + size + place, of EVERY load, read AFRESH
 * (the "Which load?" chips are drawn from it). THROWS when the sheet could
 * not be read. Never for choosing a row to write.
 * @returns {Promise<Array<object>>}
 */
async function findAtPlaceFresh(design, catalogSize, warehouse) {
  invalidateCache();
  return rowsAtPlace(await getAllStrict(), design, catalogSize, warehouse);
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

/**
 * CAT-E1 — NEW rows as one part of an all-or-nothing write
 * (sheetsClient.atomicWrite). The caller sends it together with its other
 * parts and drops this cache afterwards.
 * @param {Array<object>} records the shape `append` takes
 * @returns {{sheet: string, append: Array<Array>}|null} null when there is nothing to add
 */
function appendOp(records) {
  const rows = (records || []).map(toRow).map((row) => exactCells(row, 0));
  return rows.length ? { sheet: SHEET, append: rows } : null;
}

/**
 * CAT-E1 — the numbers of existing rows as parts of an all-or-nothing write
 * (sheetsClient.atomicWrite): D..H of each row, the total being the three
 * numbers added up.
 * @param {Array<{rowIndex: number, inOffice: number, withCustomers: number, withMarketers: number}>} updates
 * @returns {Array<{sheet: string, row: number, col: number, values: Array<Array>}>}
 */
function quantityOps(updates) {
  const now = new Date().toISOString();
  return (updates || [])
    .filter((u) => u && Number.isInteger(u.rowIndex) && u.rowIndex >= 2)
    .map((u) => {
      const inOffice = num(u.inOffice);
      const withCust = num(u.withCustomers);
      const withMkt = num(u.withMarketers);
      return { sheet: SHEET, row: u.rowIndex, col: 4, values: [[inOffice + withCust + withMkt, inOffice, withCust, withMkt, now]] };
    });
}

/**
 * A row whose cells are stored exactly as given: every text cell is the
 * text it is, so the row can be found again by its design, size and place.
 * A design that is a plain whole number (77019) is handed over as that
 * number, which is what the sheet holds for every row typed in the usual
 * way; any other code (0746, 10/11, 90253-A) stays the text it is.
 * @param {Array} row @param {number} designAt index of the design cell
 */
function exactCells(row, designAt) {
  const out = row.slice();
  const d = String(out[designAt] == null ? '' : out[designAt]).trim();
  out[designAt] = /^[1-9]\d{0,14}$/.test(d) ? Number(d) : d;
  return out;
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
    // CAT-L1 — a size is on one row per load: the size's number is their SUM.
    const sizes = map.get(key).sizes;
    sizes[r.catalog_size] = (sizes[r.catalog_size] || 0) + r.in_office_qty;
  }
  return Array.from(map.values());
}

module.exports = {
  SHEET,
  HEADERS,
  _internals: { toRow, exactCells },
  getAll,
  getAllStrict,
  find,
  findFresh,
  findAllFresh,
  findAtPlaceFresh,
  findByDesign,
  findByWarehouse,
  append,
  appendOp,
  quantityOps,
  updateQty,
  getDesignsWithStock,
  ensureHeader,
  invalidateCache,
};
