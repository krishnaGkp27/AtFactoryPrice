/**
 * Data access for Inventory sheet — Package/Than model.
 *
 * Columns A-Q (legacy): PackageNo | Indent | CSNo | Design | Shade | ThanNo | Yards | Status |
 *                       Warehouse | PricePerYard | DateReceived | SoldTo | SoldDate | NetMtrs | NetWeight | UpdatedAt | ProductType
 *   Q = ProductType  RETIRED 08-Sep-2026 (ISC-1 R9): never written; read with
 *                  default; delete only in a coordinated letter-map pass.
 *                  The live sheet held ONE value ('fabric') on 3,224 rows and
 *                  blank elsewhere (ISC-1 §2e); parseRow already defaulted it.
 * Columns R-T (P1 — composite key foundation):
 *   R = bale_uid   internal-only unambiguous ID; format BAL-YYYYMMDD-{pkg}-{rand4}.
 *                  PackageNo (column A) is the human-printed bale number and may
 *                  legitimately repeat over time as new physical bales arrive.
 *                  bale_uid is the FK target for ProcurementOrders, transfers,
 *                  sales and audit trail.
 *   S = addedAt    server-generated ISO timestamp at row creation (distinct
 *                  from DateReceived, which is the supplier-stated date).
 *   T = grn_id     foreign key to GoodsReceipts header (optional; empty for
 *                  legacy rows and for non-GRN intake paths).
 * Columns U-W:
 *   U = bin_location  RETIRED 08-Sep-2026 (ISC-1 R9): never written; read with
 *                  default; delete only in a coordinated letter-map pass.
 *                  100% blank on the live sheet (ISC-1 §2e); only the Postgres
 *                  mirror ever copied it.
 *   V = arrival_batch    container label (ARRIVAL-BATCH C1, see HEADERS).
 *   W = design_category  per-design category (DCAT-1, see HEADERS).
 *
 * Deleting a retired column is a schema change, not a tidy-up: every writer
 * addresses cells by letter, so Q and U stay in place (blank) until ONE
 * coordinated pass updates the letter map, the mirror and the fixtures.
 *
 * Legacy rows (created before P1) get synthetic bale_uid='BAL-LEGACY-{rowIndex}'
 * and addedAt=DateReceived||'' injected at read time. They are persisted on
 * next mutation (transfer / sale / price update) or via backfillLegacyBales(),
 * which since ISC-1 2c mints the same position-free id appendBale uses.
 */

const sheets = require('./sheetsClient');
const { todayInLagos } = require('../utils/dates');
const idGenerator = require('../utils/idGenerator');
const mutex = require('../utils/asyncMutex');
const logger = require('../utils/logger');
const { normalizeSalesDate } = require('../utils/dates');
const { isRow } = require('../utils/rowId');
const { str, num } = require('../utils/text');

const SHEET = 'Inventory';
const COL_COUNT = 23;
const HEADERS = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  // BUNDLE-SALE C1 — optional shelf / bin reference rendered next to the
  // bale header in the bundle picker. Empty for rows that don't track it.
  // RETIRED 08-Sep-2026 (ISC-1 R9): never written; see the docblock above.
  'bin_location',
  // ARRIVAL-BATCH C1 — operator-facing shipment/arrival label (e.g. "Mar26",
  // "July26") chosen at intake. Drives the "Select Container" step in the
  // Supply Request + Bundle Sale pickers. Distinct from the productTypes
  // "container" label (which means the packaging unit — bale/box). Empty
  // rows are treated as unlabelled until backfilled.
  'arrival_batch',
  // DCAT-1 — product-category label for the row's DESIGN (Cashmere / Chinos /
  // Gaberdine / Senator / TR / …). Owner chose an Inventory column over a
  // separate mapping sheet. Category is a per-DESIGN fact: the dual-admin
  // "Set Design Category" flow stamps every row of the design, and readers
  // (designCategoriesRepository) take the first non-empty cell per design so
  // later-received unstamped rows still inherit the label on screens.
  'design_category',
];

/** Short-lived cache for getAll() to avoid hammering the API during batch ops. */
let _allCache = null;
let _allCacheTs = 0;
const CACHE_TTL_MS = 5000;
// recentAll — every invalidateCache() counts as one write of this process;
// the snapshot remembers the count its read began at.
let _writeCount = 0;
let _allCacheBegan = -1;

function upper(v) { return str(v).toUpperCase(); }

/**
 * SDN-2 (owner 14-Aug-2026) — a date COLUMN is read as whatever the cell
 * DISPLAYS, so the sheet's number format decides what the bot parses.
 *
 * Sheets are read with the default FORMATTED_VALUE render, so a cell
 * holding a real date renders through its own format: the same instant
 * reads back `2026-08-06` in one row and `28-February-2026` in the next
 * (the owner's screenshot). Every reader downstream compares these as ISO
 * TEXT — `soldDate >= from` windows, `.slice(0, 10)` day keys, lexical
 * sorts — so a day-monthname-year row silently fell out of sales windows
 * and keyed the supply statement under "28-Februar".
 *
 * Normalising HERE, at the single door every Inventory row comes through,
 * makes the cell's display format a free cosmetic choice: the owner can
 * format the column however he likes and the bot still reads one ISO day.
 * Unparseable text falls through unchanged rather than becoming empty — a
 * sold row with an odd date must stay a sold row, not vanish from reports.
 */
function isoDay(raw) {
  const s = str(raw);
  if (!s) return '';
  return normalizeSalesDate(s) || s;
}

function parseRow(r, rowIndex) {
  const rawUid = str(r[17]);
  const rawAddedAt = str(r[18]);
  const isLegacy = !rawUid;
  return {
    rowIndex,
    packageNo: str(r[0]),
    indent: str(r[1]),
    csNo: str(r[2]),
    design: str(r[3]),
    shade: str(r[4]),
    thanNo: num(r[5]),
    yards: num(r[6]),
    status: str(r[7]).toLowerCase() || 'available',
    warehouse: str(r[8]),
    pricePerYard: num(r[9]),
    // SDN-2 — both date columns pass through the same normaliser; column K
    // matters too because `addedAt` below falls back to it.
    dateReceived: isoDay(r[10]),
    soldTo: str(r[11]),
    soldDate: isoDay(r[12]),
    netMtrs: num(r[13]),
    netWeight: num(r[14]),
    updatedAt: str(r[15]),
    productType: str(r[16]) || 'fabric',
    baleUid: rawUid || `BAL-LEGACY-${rowIndex}`,
    // SDN-2 — the fallback reads the NORMALISED column K, not the raw cell.
    // `rawAddedAt` itself is left alone: it is a full timestamp, and running
    // it through the day normaliser would throw its time away.
    addedAt: rawAddedAt || isoDay(r[10]) || '',
    grnId: str(r[19]),
    binLocation: str(r[20]),
    arrivalBatch: str(r[21]),
    designCategory: str(r[22]),
    _legacy: isLegacy,
  };
}

function toRow(o) {
  return [
    o.packageNo ?? '', o.indent ?? '', o.csNo ?? '', o.design ?? '', o.shade ?? '',
    o.thanNo ?? '', o.yards ?? 0, o.status ?? 'available',
    o.warehouse ?? '', o.pricePerYard ?? 0, o.dateReceived ?? '',
    o.soldTo ?? '', o.soldDate ?? '', o.netMtrs ?? '', o.netWeight ?? '',
    // ISC-1 R9 (08-Sep-2026) — Q (ProductType) and U (bin_location) are
    // RETIRED: the bot never writes them, whatever the object carries. Every
    // reader still sees productType 'fabric' through parseRow's default.
    o.updatedAt ?? '', '' /* Q ProductType — retired */,
    o.baleUid ?? '', o.addedAt ?? '', o.grnId ?? '', '' /* U bin_location — retired */,
    o.arrivalBatch ?? '', o.designCategory ?? '',
  ];
}

let _headerReady = false;

async function ensureHeader() {
  // Bootstrapping the header only matters once per process — schemaMapper
  // already creates every sheet + header at startup. Without this guard each
  // append/write paid an extra read (and, where ensureHeader also calls
  // getSheetNames, a whole-spreadsheet metadata call) first.
  if (_headerReady) return;
  const rows = await sheets.readRange(SHEET, 'A1:W1');
  if (!rows.length || rows[0].length < COL_COUNT) {
    await sheets.updateRange(SHEET, 'A1:W1', [HEADERS]);
  }
  _headerReady = true;
}

async function getAll(fresh = false) {
  const now = Date.now();
  // TRF-INT1 — status-mutating paths pass fresh=true: deciding what to flip
  // from a 5s-old snapshot is exactly how two transactions claim one bale.
  // RET-9 — nor from a copy whose read was on its way while a write ran: it
  // still holds the rows of before that write (see recentAll).
  if (!fresh && _allCache && _allCacheBegan === _writeCount && (now - _allCacheTs) < CACHE_TTL_MS) return _allCache;
  const began = _writeCount; // which of this process's writes the read can have seen (recentAll)
  const rows = await sheets.readRange(SHEET, 'A2:W');
  _allCache = rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.packageNo || r.design);
  _allCacheTs = Date.now();
  _allCacheBegan = began;
  return _allCache;
}

function invalidateCache() {
  _allCache = null;
  _allCacheTs = 0;
  _writeCount += 1;
}

/**
 * The last getAll() snapshot when it is younger than `maxAgeMs`, else null.
 * No sheet read. For a HINT that must not cost a read (the supply cart's
 * preview of a transfer, TRF-26); never for a decision that changes stock.
 *
 * Every write through this file drops the snapshot once it has answered, and
 * a snapshot whose read BEGAN before the last such write is not handed out
 * either (a read that was on its way while the write ran comes back with the
 * rows of before it). It can still be stale, for `maxAgeMs` at most, against
 * a change this process did not see through: a hand edit of the sheet, a
 * script, or a write of its own that landed while its answer was lost (the
 * writers drop the snapshot only after a write answered).
 * @param {number} maxAgeMs
 * @returns {Array<object>|null}
 */
function recentAll(maxAgeMs) {
  const age = Number(maxAgeMs);
  if (!_allCache || !(age > 0)) return null;
  if (_allCacheBegan !== _writeCount) return null;
  return (Date.now() - _allCacheTs) < age ? _allCache : null;
}

async function findByDesign(design, shade) {
  const all = await getAll();
  const d = upper(design);
  const s = shade ? upper(shade) : null;
  return all.filter((r) => upper(r.design) === d && (!s || upper(r.shade) === s));
}

/**
 * All sold than-rows that carry a buyer + sale date — the source of truth
 * for sold-history drill-downs (Sold Bales Lookup). Each row retains
 * design/shade/packageNo/baleUid/thanNo/yards/pricePerYard/soldTo/soldDate,
 * so callers can group by customer -> date -> bale without touching
 * Transactions (which only stores aggregated totals).
 *
 * @returns {Promise<Array<object>>} parsed Inventory rows with status 'sold'.
 */
async function getSoldRows() {
  const all = await getAll();
  return all.filter((r) => r.status === 'sold' && r.soldTo && r.soldDate);
}

/**
 * Find all Inventory rows matching a human-printed PackageNo.
 *
 * Because PackageNo may legitimately repeat across intake dates, this returns
 * every matching row (newest addedAt first). Pass `{ latestOnly: true }` to
 * collapse to the most recently-added instance.
 *
 * @param {string|number} packageNo
 * @param {{ latestOnly?: boolean, includeSold?: boolean, warehouse?: string }} [opts]
 */
async function findByPackage(packageNo, opts = {}) {
  const all = await getAll();
  const p = str(packageNo);
  let rows = all.filter((r) => r.packageNo === p);
  if (opts.includeSold === false) {
    rows = rows.filter((r) => r.status !== 'sold');
  }
  // TRF-INT4 — optional warehouse scope so sale/return mutators can act on
  // the one physical bale the flow meant, not every same-numbered duplicate.
  if (opts.warehouse) {
    const wh = upper(opts.warehouse);
    rows = rows.filter((r) => upper(r.warehouse) === wh);
  }
  rows.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
  if (opts.latestOnly) return rows.length ? [rows[0]] : [];
  return rows;
}

async function findByBaleUid(baleUid) {
  const all = await getAll();
  return all.find((r) => r.baleUid === str(baleUid)) || null;
}

async function findAvailable(filters = {}) {
  const all = await getAll();
  return all.filter((r) => {
    if (r.status !== 'available') return false;
    if (filters.design && upper(r.design) !== upper(filters.design)) return false;
    if (filters.shade && upper(r.shade) !== upper(filters.shade)) return false;
    if (filters.warehouse && upper(r.warehouse) !== upper(filters.warehouse)) return false;
    if (filters.packageNo && r.packageNo !== str(filters.packageNo)) return false;
    return true;
  });
}

async function findThan(packageNo, thanNo, opts = {}) {
  const all = await getAll();
  const p = str(packageNo);
  const t = num(thanNo);
  // TRF-INT4 — optional warehouse scope (see findByPackage).
  const wh = opts.warehouse ? upper(opts.warehouse) : null;
  // RET-4 — optional container scope. BUSINESS_RULES §5 lets a SOLD 9037 sit
  // beside a LIVE 9037 in one store (printed numbers recycle across
  // arrivals), and sheet order decides which one this finder hits first. A
  // caller that already knows the exact physical row (the return card
  // pre-selects the sold rows) pins it by bale_uid. Additive and optional:
  // every existing caller passes none and behaves exactly as before.
  const uid = opts.baleUid ? str(opts.baleUid) : null;
  return all.find((r) => r.packageNo === p && r.thanNo === t
    && (!wh || upper(r.warehouse) === wh)
    && (!uid || str(r.baleUid) === uid)) || null;
}

/**
 * RET-9 — the rate cells (column J) of these sheet rows as they are STORED. A
 * read gives a cell as the sheet displays it, so a column formatted without
 * decimals shows 3.2 as 3: before a rate is called another figure than the one
 * its sale wrote, it is read here.
 * @param {Array<number>} rowIndexes sheet rows
 * @returns {Promise<Map<number, number>>}
 */
async function ratesAsStored(rowIndexes) {
  if (!rowIndexes.length) return new Map();
  const column = await sheets.readRangeUnformatted(SHEET, 'J2:J'); // one read, however many rows ask
  return new Map([...new Set(rowIndexes)].map((rowIndex) => [rowIndex, num((column[rowIndex - 2] || [])[0])]));
}

/**
 * RET-9 — what the request itself says about a sale goes out IN the write that
 * sells, so that both are there or neither is. `opts.mark` reads the request's
 * own row; it is asked first, in the sale's turn, since that write goes by row
 * numbers, and answers `mark`: that one is handed what is about to be written and
 * makes the range of the request's details (approvalQueueRepository.detailsWriter),
 * or null when they cannot hold it.
 */
const withMark = (updates, mark, about) => {
  const cell = mark && mark(about);
  return cell ? [...updates, cell] : updates;
};

/**
 * RET-9 — a row leaves the shelf under an id of its own: its request lists it by
 * that id, and finds it again whatever number or store it goes by later. A row
 * from before ids, or one whose id sits on another row as well, gets one in the
 * write that sells it (a transfer's dispatch gives them too, {@link ensureRowUids}).
 * @param {Array<object>} all every stock row
 * @returns {{own:(row:object)=>object, cells:Array<{range:string, values:Array<Array>}>}} `own`: the row under its id; `cells`: the ids given, for the same write
 */
function ownIds(all) {
  const times = new Map();
  for (const r of all) times.set(r.baleUid, (times.get(r.baleUid) || 0) + 1);
  const taken = new Set(times.keys());
  const cells = [];
  const own = (row) => {
    if (!row._legacy && !(times.get(row.baleUid) > 1)) return row;
    const baleUid = mintUniqueUid(row.packageNo, taken);
    cells.push({ range: `R${row.rowIndex}`, values: [[baleUid]] });
    return { ...row, baleUid, _legacy: false };
  };
  return { own, cells };
}

async function markThanSold(packageNo, thanNo, customer, soldDateOverride, opts = {}) {
  const mark = opts.mark && await opts.mark();
  const than = await findThan(packageNo, thanNo, opts);
  if (!than) return null;
  // SEC-P2 (C5): never overwrite a than that is not currently available.
  // markPackageSold already filters on 'available'; markThanSold did not, so a
  // second approved sell (or a sale racing a transfer/return) could re-flip an
  // already-sold than and re-emit a sale — double-selling one physical than.
  // Returning null here lets every caller treat it as "no longer available".
  if (than.status !== 'available') return null;
  const now = new Date().toISOString();
  // RET-9 — the rate the customer is charged goes on the row in the write that
  // sells it (`opts.rate`); without one the than keeps its own price.
  const pricePerYard = num(opts.rate) > 0 ? num(opts.rate) : than.pricePerYard;
  // SDN-1: bottom-of-write normalisation. Whatever shape the caller passed
  // (natural-language string, picker ISO, AI-parsed text), the sheet always
  // gets ISO YYYY-MM-DD so queryEngine lexical comparison stays correct.
  // TIME-1 — the fallback sale day is Lagos's; the UTC day booked a sale
  // made after Lagos midnight under yesterday, in Inventory and in every
  // report that reads soldDate afterwards.
  const soldDate = normalizeSalesDate(soldDateOverride) || todayInLagos();
  const movement = require('../services/baleMovementLog');
  const ids = ownIds(await getAll());
  const sold = { ...ids.own(than), status: 'sold', soldTo: customer, soldDate, pricePerYard, updatedAt: now };
  await sheets.batchUpdateRanges(SHEET, withMark([{
    range: `H${than.rowIndex}:P${than.rowIndex}`,
    values: [['sold', than.warehouse, pricePerYard, than.dateReceived, customer || '', soldDate, than.netMtrs, than.netWeight, now]],
  }, ...ids.cells], mark, { applied: [{ rows: [sold] }], at: now }));
  invalidateCache();
  await movement.record([than], {
    to: 'sold', on: soldDate, kind: 'sale', ref: customer || '', user: opts.user,
  });
  return sold;
}

async function markPackageSold(packageNo, customer, soldDateOverride, opts = {}) {
  const mark = opts.mark && await opts.mark();
  const thans = await findByPackage(packageNo, { warehouse: opts.warehouse });
  const available = thans.filter((t) => t.status === 'available');
  if (!available.length) return [];
  const now = new Date().toISOString();
  // SDN-1: see markThanSold note above.
  // TIME-1 — the fallback sale day is Lagos's; the UTC day booked a sale
  // made after Lagos midnight under yesterday, in Inventory and in every
  // report that reads soldDate afterwards.
  const soldDate = normalizeSalesDate(soldDateOverride) || todayInLagos();
  const movement = require('../services/baleMovementLog');
  // RET-9 — see markThanSold: the charged rate rides the write that sells.
  const rateOf = (than) => (num(opts.rate) > 0 ? num(opts.rate) : than.pricePerYard);
  const updates = available.map((than) => ({
    range: `H${than.rowIndex}:P${than.rowIndex}`,
    values: [['sold', than.warehouse, rateOf(than), than.dateReceived, customer || '', soldDate, than.netMtrs, than.netWeight, now]],
  }));
  const ids = ownIds(await getAll());
  const sold = available.map((than) => ({ ...ids.own(than), status: 'sold', soldTo: customer, soldDate, pricePerYard: rateOf(than), updatedAt: now }));
  await sheets.batchUpdateRanges(SHEET, withMark([...updates, ...ids.cells], mark, { applied: [{ rows: sold }], at: now }));
  invalidateCache();
  // No toWarehouse override: each bale logs at ITS OWN warehouse. The
  // unscoped path (findByPackage with no warehouse) can span two stores.
  await movement.record(available, {
    to: 'sold', on: soldDate, kind: 'sale', ref: customer || '', user: opts.user,
  });
  return sold;
}

/**
 * QTA-1 — sell MANY items of one approved request in ONE Sheets write.
 *
 * The bundle executor used to sell item by item: one row write, one
 * movement append and one price stamp per item, each invalidating the
 * cache so the next item re-read the whole sheet. Google caps writes at 60
 * per minute per user, so a 20-item sale on its own crossed the cap and
 * Google refused it halfway (24-Sep-2026) — some thans flipped to sold,
 * no Transactions or ledger row followed. Here every item is resolved from
 * ONE read, every sold row (and the negotiated-rate stamp on what is left
 * unsold of each touched bale, the updatePrice contract) goes out in ONE
 * batchUpdate, and the movement log takes ONE append. One API call cannot
 * half-apply, so a refused write leaves nothing flipped.
 *
 * Guards carried over: a than that is not 'available' is never
 * overwritten (SEC-P2 C5); an item is scoped to its warehouse when given
 * (TRF-INT4); the same physical row cannot be claimed twice by two items
 * of one request.
 *
 * @param {Array<{type:'package'|'than', packageNo:string|number, thanNo?:number, warehouse?:string, baleUid?:string}>} items
 * @param {string} customer
 * @param {string} [soldDateOverride]
 * @param {{user?:string, rateFor?:(row:object)=>number, mark?:Function}} [opts] `mark`: {@link withMark}
 *   rateFor — the negotiated rate for a row (by its design); > 0 stamps it
 *   on the sold rows AND on the unsold rest of that bale in that warehouse
 *   (exactly what updatePrice({packageNo, warehouse}) does per item). A than
 *   sold EARLIER keeps the rate of its own sale (RET-9).
 * @returns {Promise<{applied:Array<{item:object, rows:Array<object>}>, failed:Array<{item:object, reason:string}>, rows:Array<object>}>}
 */
async function markItemsSold(items, customer, soldDateOverride, opts = {}) {
  const mark = opts.mark && await opts.mark();
  // TRF-INT1 / QTA-2 — a status-mutating path decides from a FRESH read: a
  // 5 s-old snapshot taken before a restart's put-back would refuse every
  // row the put-back just made available.
  const all = await getAll(true);
  const now = new Date().toISOString();
  const soldDate = normalizeSalesDate(soldDateOverride) || todayInLagos();
  const rateFor = typeof opts.rateFor === 'function' ? opts.rateFor : null;
  const applied = [];
  const failed = [];
  const rows = [];
  // The rows as READ. The movement log names the state a row LEAVES
  // (`available @ IDUMOTA → sold @ IDUMOTA`, baleMovementLog.record reads
  // `r.status`), so it must see these, never the flipped copies below —
  // markThanSold / markPackageSold pass the pre-flip rows the same way.
  const before = [];
  const taken = new Set();
  const ids = ownIds(all);
  for (const item of items || []) {
    const p = str(item && item.packageNo);
    const wh = item && item.warehouse ? upper(item.warehouse) : null;
    const inWh = (r) => !wh || upper(r.warehouse) === wh;
    let match = [];
    if (item && item.type === 'package') {
      // QTA-2 — a failed entry carries the rows it found (sold or in
      // transit) so the executor can tell "this sale already took it"
      // from "gone elsewhere" without a second read.
      const found = all.filter((r) => r.packageNo === p && inWh(r));
      match = found.filter((r) => r.status === 'available' && !taken.has(r.rowIndex));
      if (!match.length) { failed.push({ item, reason: 'not found or no available thans', rows: found }); continue; }
    } else if (item && item.type === 'than') {
      const t = num(item.thanNo);
      const uid = item.baleUid ? str(item.baleUid) : null;
      const same = (x) => x.packageNo === p && x.thanNo === t && inWh(x);
      // The uid PINS between same-numbered rows only while it still resolves.
      // A legacy row's uid is its POSITION (`BAL-LEGACY-<rowIndex>`, parseRow)
      // and the bundle door queues it as-is, so a row shift orphans it while the
      // request is pending (RET-9 — an id the row got since does not). Fall back
      // to the packageNo+thanNo+warehouse match the per-item executor always
      // used (bundleSaleService.reconcileWithLive falls back the same way).
      const r = (uid && all.find((x) => same(x) && isRow(x, uid))) || all.find(same);
      if (!r || r.status !== 'available' || taken.has(r.rowIndex)) { failed.push({ item, reason: 'not found or not available', rows: r ? [r] : [] }); continue; }
      match = [r];
    } else {
      failed.push({ item, reason: `unknown item type "${item && item.type}"`, rows: [] });
      continue;
    }
    for (const r of match) taken.add(r.rowIndex);
    before.push(...match);
    const sold = match.map((r) => {
      const rate = rateFor ? Number(rateFor(r)) : 0;
      return { ...ids.own(r), status: 'sold', soldTo: customer || '', soldDate, pricePerYard: rate > 0 ? rate : r.pricePerYard, updatedAt: now };
    });
    applied.push({ item, rows: sold });
    rows.push(...sold);
  }
  if (!rows.length) return { applied, failed, rows };

  const updates = rows.map((r) => ({
    range: `H${r.rowIndex}:P${r.rowIndex}`,
    values: [['sold', r.warehouse, r.pricePerYard, r.dateReceived, r.soldTo, r.soldDate, r.netMtrs, r.netWeight, now]],
  }));
  if (rateFor) {
    // The unsold rest of each touched bale takes the same rate (updatePrice's
    // contract). RET-9 (owner, 29-Dec-2026) — a than sold earlier does not: its
    // cell is the rate ITS customer was charged, and his return is credited
    // at it.
    const soldIdx = new Set(rows.map((r) => r.rowIndex));
    const stamp = new Map();
    for (const r of rows) {
      const k = `${r.packageNo}|${upper(r.warehouse)}`;
      const v = Number(rateFor(r));
      if (v > 0 && !stamp.has(k)) stamp.set(k, v);
    }
    for (const r of all) {
      if (soldIdx.has(r.rowIndex) || r.status === 'sold') continue;
      const v = stamp.get(`${r.packageNo}|${upper(r.warehouse)}`);
      if (v > 0) {
        updates.push({ range: `J${r.rowIndex}`, values: [[v]] });
        updates.push({ range: `P${r.rowIndex}`, values: [[now]] });
      }
    }
  }
  await sheets.batchUpdateRanges(SHEET, withMark([...updates, ...ids.cells], mark, { applied, failed, at: now }));
  invalidateCache();
  const movement = require('../services/baleMovementLog');
  // One append per WAREHOUSE: the log keys a call's rows by bale identity
  // alone, so two same-numbered bales sold from two stores in one request
  // would otherwise collapse into one row at the first bale's store.
  for (const group of groupByWarehouse(before)) {
    await movement.record(group, {
      to: 'sold', on: soldDate, kind: 'sale', ref: customer || '', user: opts.user,
    });
  }
  return { applied, failed, rows };
}

/** Rows grouped by (case-folded) warehouse, in first-seen order. */
function groupByWarehouse(rows) {
  const byWh = new Map();
  for (const r of rows || []) {
    const k = upper(r && r.warehouse);
    if (!byWh.has(k)) byWh.set(k, []);
    byWh.get(k).push(r);
  }
  return [...byWh.values()];
}

async function appendThans(thanRows) {
  await ensureHeader();
  const rows = thanRows.map(toRow);
  await sheets.appendRows(SHEET, rows);
  invalidateCache();
  return thanRows.length;
}

/**
 * EDB-1 — apply an approved bale edit: cell updates on existing rows
 * (header fields stamped per row, per-than yards, UpdatedAt) and appended
 * rows for new thans. Column letters live HERE and nowhere else.
 * @param {{updates?:Array<{rowIndex:number, cells:object}>, appends?:Array<object>}} edit
 */
async function applyBaleEdit({ updates = [], appends = [] } = {}) {
  const COL = { packageNo: 'A', indent: 'B', design: 'D', shade: 'E', yards: 'G', updatedAt: 'P' }; // EDB-2: A = the bale number
  const ranges = [];
  for (const u of updates) {
    if (!u || !u.rowIndex) continue;
    for (const [field, value] of Object.entries(u.cells || {})) {
      const col = COL[field];
      if (!col) continue;
      ranges.push({ range: `${col}${u.rowIndex}`, values: [[value]] });
    }
  }
  if (ranges.length) await sheets.batchUpdateRanges(SHEET, ranges);
  if (appends.length) {
    await ensureHeader();
    await sheets.appendRows(SHEET, appends.map(toRow));
  }
  invalidateCache();
  return { updatedCells: ranges.length, appended: appends.length };
}

/**
 * Append one or more bales with server-generated bale_uid + addedAt.
 *
 * Each input bale may omit `baleUid` and `addedAt`; they will be generated
 * here. If a bale provides them explicitly (e.g. lazy back-fill writes), they
 * are preserved as-is.
 *
 * `grnId` is optional and links the bale to a GoodsReceipts header.
 *
 * Returns the bale objects with their generated ids attached. Cache is
 * invalidated atomically.
 *
 * `opts.confirm` (PL-3b) — for a write too large to lose or to repeat (a
 * whole container). The append is sent ONCE: a 503 is not re-sent blindly,
 * because it does not say whether Google applied the rows. When the call
 * fails, the sheet is read again and the rows are looked for by their ids:
 *   - all there: the write landed after all, and this returns as a success;
 *   - none, some, or the look itself failed: an error with code
 *     `INVENTORY_APPEND` and `landed` (0, a count, or null for "could not
 *     look") — the caller says what is true and decides.
 *
 * @param {Array<object>} bales
 * @param {{confirm?: boolean}} [opts]
 * @returns {Promise<Array<object>>}
 */
async function appendBale(bales, opts = {}) {
  if (!Array.isArray(bales) || !bales.length) return [];
  await ensureHeader();
  const nowIso = new Date().toISOString();
  // The generator's 4-character tail repeats now and then among the thans
  // of one bale (same number, same day): it did on the July container. An
  // id minted here is unique within the call; a caller's own id is kept.
  const taken = new Set(bales.map((b) => b.baleUid).filter(Boolean));
  const prepared = bales.map((b) => {
    const baleUid = b.baleUid || mintUniqueUid(b.packageNo, taken);
    const addedAt = b.addedAt || nowIso;
    // ISC-1 R9 — productType is no longer stamped here: column Q is retired
    // and toRow writes it blank; readers default to 'fabric' in parseRow.
    return {
      ...b,
      status: b.status || 'available',
      updatedAt: b.updatedAt || nowIso,
      baleUid,
      addedAt,
      grnId: b.grnId || '',
    };
  });
  const rows = prepared.map(toRow);
  if (!opts.confirm) {
    await sheets.appendRows(SHEET, rows);
    invalidateCache();
    return prepared;
  }
  try {
    await sheets.appendRows(SHEET, rows, { retry503: false });
  } catch (err) {
    invalidateCache();
    let landed; // how many of the rows are in the sheet; null = the sheet could not be read
    try {
      const want = new Set(prepared.map((p) => p.baleUid));
      const cells = await sheets.readRange(SHEET, 'R2:R');
      landed = (cells || []).filter((r) => want.has(str((r || [])[0]))).length;
    } catch (_) { landed = null; }
    if (landed === prepared.length) return prepared; // Google applied the rows and then answered with an error
    const e = new Error(`Inventory append failed: ${err && err.message ? err.message : err}`);
    e.code = 'INVENTORY_APPEND';
    e.landed = landed;
    e.expected = prepared.length;
    e.cause = err;
    throw e;
  }
  invalidateCache();
  // Intake is the row's BIRTH, not a transition: there is no previous state
  // to log, `state_since` already carries the intake date, and GoodsReceipts
  // is the intake record. Logging it here would add one AuditLog row per
  // than of every container for no new information.
  return prepared;
}

/**
 * PL-3b — the first completely empty row that has stock BELOW it, or null.
 *
 * New rows are appended with `values.append` anchored at A1 (sheetsClient,
 * SHEET-FIX-1), and Google appends after the TABLE that starts at A1: the
 * unbroken block of rows from the header down. One empty row inside the
 * stock ends that block, so a container would be inserted at the gap, in
 * the middle of the sheet, and every row below would move down. The bot
 * itself skips empty rows when it reads, so nobody would see the gap.
 * @returns {Promise<number|null>} the sheet row number (2 = first data row)
 */
async function firstGapRow() {
  const rows = await sheets.readRange(SHEET, 'A2:W');
  const filled = (r) => Array.isArray(r) && r.some((c) => str(c) !== '');
  let last = -1;
  for (let i = (rows || []).length - 1; i >= 0; i -= 1) { if (filled(rows[i])) { last = i; break; } }
  for (let i = 0; i < last; i += 1) { if (!filled(rows[i])) return i + 2; }
  return null;
}

/**
 * EDB-3 — column A (the bale number) as the sheet STORES it, by sheet row.
 * `getAll` reads what a cell shows; this reads what it holds: a number cell
 * comes back a number, a text cell (`0746`) a string. A bale switch copies
 * each bale's number in the form it is stored, so `0746` never becomes 746.
 * @returns {Promise<Map<number, number|string>>} sheet row → the stored cell ('' when empty)
 */
async function storedBaleNumbers() {
  const rows = await sheets.readRangeUnformatted(SHEET, 'A2:A');
  const out = new Map();
  (rows || []).forEach((r, i) => out.set(i + 2, Array.isArray(r) && r.length && r[0] != null ? r[0] : ''));
  return out;
}

/**
 * EDB-3 — the cells of a bale-number switch, as operations for
 * sheetsClient.atomicWrite: column A and the updated-at cell of each row.
 * A builder only: nothing is written here, so it may be called inside any
 * lock. Each value is stored exactly as given (a number stays a number,
 * text stays text).
 * @param {Array<{rowIndex:number, value:number|string}>} cells
 * @param {string} now ISO time for the updated-at cell
 * @returns {Array<{sheet:string, row:number, col:number, values:Array<Array>}>}
 */
function baleNumberOps(cells, now) {
  const ops = [];
  for (const c of cells || []) {
    const row = Number(c && c.rowIndex);
    if (!Number.isInteger(row) || row < 2) throw new Error('baleNumberOps: a row number is missing.');
    if (c.value === '' || c.value === null || c.value === undefined) throw new Error('baleNumberOps: a bale number is missing.');
    ops.push({ sheet: SHEET, row, col: 1, values: [[c.value]] });
    ops.push({ sheet: SHEET, row, col: 16, values: [[now]] });
  }
  return ops;
}

/**
 * TRF-INT1 — persist REAL uids for rows about to travel on a transfer. The
 * read-time synthetic uid of a legacy row is rowIndex-derived: storing it on
 * a transfer and matching later would break the moment a backfill writes a
 * different uid into column R. Writing the uid FIRST makes the stored
 * reference permanent. Returns rowIndex → uid for every given row.
 * @param {Array<object>} rows parsed inventory rows (from getAll)
 * @param {{taken?:Iterable<string>}} [opts] TRF-26 — every uid already on the
 *   sheet: each new uid is then minted unique against them AND against the
 *   others minted in this call. Without it, unchanged.
 * @returns {Promise<Map<number,string>>}
 */
async function ensureRowUids(rows, opts = {}) {
  const out = new Map();
  const updates = [];
  const nowIso = new Date().toISOString();
  // TRF-26 — a loose than is flipped by its uid alone: two legacy thans of one
  // bale given the same uid in one call would then travel together.
  const taken = opts && opts.taken ? new Set([...opts.taken].map(String)) : null;
  for (const r of rows || []) {
    if (!r._legacy) { out.set(r.rowIndex, r.baleUid); continue; }
    const uid = taken ? mintUniqueUid(r.packageNo, taken) : idGenerator.baleUid(r.packageNo);
    updates.push({ range: `R${r.rowIndex}:S${r.rowIndex}`, values: [[uid, r.addedAt || nowIso]] });
    out.set(r.rowIndex, uid);
  }
  if (updates.length) {
    await sheets.batchUpdateRanges(SHEET, updates);
    invalidateCache();
  }
  return out;
}

/**
 * TRF-INT3 — live bales (available / in_transit) in a warehouse that already
 * carry one of the given printed numbers. The GRN intake gate uses this to
 * refuse a colliding line (owner rule 1: no proof of no-collision → no row).
 * Sold rows never block — packing-list numbers recycle across containers.
 * @param {Array<string|number>} packageNos
 * @param {string} warehouse
 * @returns {Promise<Map<string, {packageNo:string, design:string, status:string, dateReceived:string}>>}
 */
async function liveBaleConflicts(packageNos, warehouse) {
  const wanted = new Set((packageNos || []).map((p) => str(p)));
  const wh = upper(warehouse);
  const out = new Map();
  if (!wanted.size || !wh) return out;
  for (const r of await getAll(true)) {
    if (!wanted.has(r.packageNo)) continue;
    if (upper(r.warehouse) !== wh) continue;
    if (r.status !== 'available' && r.status !== 'in_transit') continue;
    if (!out.has(r.packageNo)) {
      out.set(r.packageNo, {
        packageNo: r.packageNo, design: r.design, status: r.status, dateReceived: r.dateReceived,
      });
    }
  }
  return out;
}

/**
 * ISC-1 Phase 2c (spec §2e, ruling R8) — the uid one-offs read three cells
 * per row: A (PackageNo), F (ThanNo) and R (bale_uid). One range serves the
 * plan read, the pre-write guard and the census, so all three see the
 * sheet the same way.
 */
const UID_SCAN_RANGE = 'A2:R';
/** The read-time synthetic prefix — a cell literally carrying it is never a "real" uid. */
const LEGACY_UID_PREFIX = 'BAL-LEGACY-';

/**
 * One raw pass over A2:R → the cells the uid one-offs care about, keyed by
 * rowIndex. `live` mirrors getAll's own filter (a row with neither a
 * PackageNo nor a Design is a spacer and never gets an id minted).
 * @returns {Promise<Map<number, {rowIndex:number, packageNo:string, thanNo:string, uid:string, live:boolean}>>}
 */
async function scanUidCells() {
  const rows = await sheets.readRange(SHEET, UID_SCAN_RANGE);
  const out = new Map();
  (rows || []).forEach((r, i) => {
    const row = r || [];
    const rowIndex = i + 2;
    out.set(rowIndex, {
      rowIndex,
      packageNo: str(row[0]),
      thanNo: str(row[5]),
      uid: str(row[17]),
      live: !!(str(row[0]) || str(row[3])),
    });
  });
  return out;
}

/**
 * Mint a bale_uid that sits on no row and was not minted earlier in this
 * run. The generator's 4-char random tail is not collision-proof across
 * ~2,900 mints on one day (five thans share a bale number, and Mar26
 * numbers recycle), so uniqueness is enforced here rather than hoped for.
 * @param {string} packageNo
 * @param {Set<string>} taken every uid already on the sheet or minted so far (mutated)
 * @returns {string}
 */
function mintUniqueUid(packageNo, taken) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const uid = idGenerator.baleUid(packageNo);
    if (!taken.has(uid)) { taken.add(uid); return uid; }
  }
  throw new Error(`inventoryRepository: could not mint a unique bale_uid for bale ${packageNo}`);
}

/** The re-read row still holds the than the plan was built from. */
function sameThan(cur, planned) {
  return !!cur && cur.packageNo === planned.packageNo && cur.thanNo === planned.thanNo;
}

/**
 * Shared write discipline for backfillLegacyBales / dedupeBaleUids (the
 * CUS-ID1 guard, see customerIdRepair): hand the full plan to `onPlan`,
 * then — unless dryRun — re-read column R for every planned row and write
 * ONLY the rows whose cells still match what the plan was built from. A
 * row that changed in between is skipped and reported, never guessed.
 * Each write is the single cell `R<row>`; column S is never addressed.
 *
 * @param {Array<{rowIndex:number, packageNo:string, thanNo:string, currentUid:string, baleUid:string}>} plan
 * @param {{dryRun?: boolean, onPlan?: function}} opts
 * @param {(cur: object|undefined, planned: object) => string} mismatch returns
 *        a reason to skip, or '' when the row may be written
 * @returns {Promise<{matched:number, written:number,
 *   skipped:Array<{rowIndex:number, packageNo:string, why:string}>,
 *   sample:Array<{rowIndex:number, packageNo:string, currentUid:string, baleUid:string}>}>}
 */
async function applyUidPlan(plan, opts, mismatch) {
  const dryRun = !!opts.dryRun;
  if (typeof opts.onPlan === 'function') await opts.onPlan(plan);
  const skipped = [];
  let toWrite = plan;
  if (!dryRun && plan.length) {
    const live = await scanUidCells();
    toWrite = [];
    for (const p of plan) {
      const why = mismatch(live.get(p.rowIndex), p);
      if (why) skipped.push({ rowIndex: p.rowIndex, packageNo: p.packageNo, why });
      else toWrite.push(p);
    }
    if (toWrite.length) {
      await sheets.batchUpdateRanges(SHEET, toWrite.map((p) => ({ range: `R${p.rowIndex}`, values: [[p.baleUid]] })));
      invalidateCache();
    }
  }
  return {
    matched: plan.length,
    written: dryRun ? 0 : toWrite.length,
    skipped,
    sample: toWrite.slice(0, 5).map((p) => ({
      rowIndex: p.rowIndex, packageNo: p.packageNo, currentUid: p.currentUid, baleUid: p.baleUid,
    })),
  };
}

/**
 * ISC-1 Phase 2c (spec §2e, ruling R8) — persist a REAL uid on every legacy
 * row (blank column R).
 *
 * A legacy row is identified at read time as `BAL-LEGACY-<rowIndex>` — its
 * POSITION. Sorting the sheet or inserting a row silently re-keys 2,853
 * thans: transfer pinning (`aj.baleUids`), the Postgres mirror's bale_uid
 * column and the bundle-sale cart keys all carry the uid. The previous
 * back-fill minted `BAL-LEGACY-<rowIndex>-<pkg>` (still position-bearing)
 * and a fake 1970 addedAt. This one mints the id appendBale uses
 * (`BAL-<yyyymmdd>-<pkg>-<rand4>`, idGenerator.baleUid — no row number in
 * it) and writes column R ONLY. Column S (addedAt) is left untouched:
 * parseRow already falls back to DateReceived and the column is slated for
 * retirement (§3). Idempotent — a row carrying ANY uid is never touched.
 *
 * @param {{dryRun?: boolean, onPlan?: (plan: Array<object>) => (void|Promise<void>)}} [opts]
 *   dryRun: plan only, write nothing. onPlan: receives the full plan
 *   ({rowIndex, packageNo, thanNo, currentUid, baleUid}) before any write.
 * @returns {Promise<{matched:number, written:number,
 *   skipped:Array<{rowIndex:number, packageNo:string, why:string}>,
 *   sample:Array<{rowIndex:number, packageNo:string, currentUid:string, baleUid:string}>}>}
 *   sample = the first 5 rows written (planned, on a dry-run).
 */
async function backfillLegacyBales(opts = {}) {
  const cells = await scanUidCells();
  const taken = new Set();
  for (const c of cells.values()) if (c.uid) taken.add(c.uid);
  const plan = [];
  for (const c of cells.values()) {
    if (!c.live || c.uid) continue;
    plan.push({
      rowIndex: c.rowIndex, packageNo: c.packageNo, thanNo: c.thanNo,
      currentUid: '', baleUid: mintUniqueUid(c.packageNo, taken),
    });
  }
  return applyUidPlan(plan, opts, (cur, p) => {
    if (!sameThan(cur, p)) return 'row no longer holds the planned than (sheet re-ordered?)';
    if (cur.uid) return `column R is no longer blank (now ${cur.uid})`;
    return '';
  });
}

/**
 * ISC-1 Phase 2c (spec §2e) — split a real uid that sits on more than one
 * row. The 04-Sep census found `BAL-20260713-864-bjwg` on 77014/864 thans
 * #4 AND #5, so every uid-scoped operation treated two thans as one. The
 * lowest rowIndex keeps the original; every later row gets a fresh
 * position-free uid, with the same write discipline as backfillLegacyBales
 * (column R only, re-read guard, skips reported). Blank cells and cells
 * literally carrying the read-time `BAL-LEGACY-` prefix are not "real"
 * uids and are never counted as duplicates.
 *
 * @param {{dryRun?: boolean, onPlan?: (plan: Array<object>) => (void|Promise<void>)}} [opts]
 * @returns {Promise<{matched:number, written:number,
 *   skipped:Array<{rowIndex:number, packageNo:string, why:string}>,
 *   sample:Array<{rowIndex:number, packageNo:string, currentUid:string, baleUid:string}>}>}
 *   sample entries carry the duplicate they replaced as `currentUid`.
 */
async function dedupeBaleUids(opts = {}) {
  const cells = await scanUidCells();
  const taken = new Set();
  const byUid = new Map();
  for (const c of cells.values()) {
    if (!c.uid) continue;
    taken.add(c.uid);
    if (c.uid.startsWith(LEGACY_UID_PREFIX)) continue;
    if (!byUid.has(c.uid)) byUid.set(c.uid, []);
    byUid.get(c.uid).push(c);
  }
  const plan = [];
  for (const [uid, rows] of byUid) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => a.rowIndex - b.rowIndex);
    for (const c of rows.slice(1)) {
      plan.push({
        rowIndex: c.rowIndex, packageNo: c.packageNo, thanNo: c.thanNo,
        currentUid: uid, baleUid: mintUniqueUid(c.packageNo, taken),
      });
    }
  }
  plan.sort((a, b) => a.rowIndex - b.rowIndex);
  return applyUidPlan(plan, opts, (cur, p) => {
    if (!sameThan(cur, p)) return 'row no longer holds the planned than (sheet re-ordered?)';
    if (cur.uid !== p.currentUid) return `column R no longer carries the duplicate (now ${cur.uid || 'blank'})`;
    return '';
  });
}

/**
 * ISC-1 Phase 2c — read-only census of column R: how many live rows still
 * have no uid, and which real uids sit on more than one row. The one-off
 * script prints it after `--commit` (both expected 0) and exits non-zero
 * otherwise. Derived at read time; nothing is persisted.
 * @returns {Promise<{rows:number, blank:number, duplicates:Array<{uid:string, rowIndexes:number[]}>}>}
 */
async function baleUidCensus() {
  const cells = await scanUidCells();
  const byUid = new Map();
  let rows = 0;
  let blank = 0;
  for (const c of cells.values()) {
    if (!c.live) continue;
    rows += 1;
    if (!c.uid) { blank += 1; continue; }
    if (c.uid.startsWith(LEGACY_UID_PREFIX)) continue;
    if (!byUid.has(c.uid)) byUid.set(c.uid, []);
    byUid.get(c.uid).push(c.rowIndex);
  }
  const duplicates = [];
  for (const [uid, rowIndexes] of byUid) {
    if (rowIndexes.length > 1) duplicates.push({ uid, rowIndexes: [...rowIndexes].sort((a, b) => a - b) });
  }
  return { rows, blank, duplicates };
}

/**
 * One-time backfill of the arrival_batch column (V). Stamps `label` onto
 * every row whose arrival_batch cell is currently empty — both available
 * and already-sold rows — so existing stock is "wrapped" into a named
 * container (e.g. "Mar26"). Idempotent: rows that already carry a label are
 * left untouched, so re-running never clobbers later uploads.
 *
 * @param {string} label  the batch label to stamp (e.g. "Mar26").
 * @param {{dryRun?: boolean}} [opts] when dryRun is true, computes the count
 *        of rows that WOULD change without writing anything.
 * @returns {Promise<{matched:number, written:number}>}
 */
async function backfillArrivalBatch(label, opts = {}) {
  const value = str(label);
  if (!value) throw new Error('inventoryRepository.backfillArrivalBatch: label required');
  const dryRun = !!opts.dryRun;
  const rows = await sheets.readRange(SHEET, 'A2:V');
  const updates = [];
  rows.forEach((r, i) => {
    const rowIndex = i + 2;
    const packageNo = str(r[0]);
    const design = str(r[3]);
    if (!packageNo && !design) return; // skip blank spacer rows
    if (str(r[21])) return;            // already labelled — leave as-is
    updates.push({ range: `V${rowIndex}:V${rowIndex}`, values: [[value]] });
  });
  if (!dryRun && updates.length) {
    await sheets.batchUpdateRanges(SHEET, updates);
    invalidateCache();
  }
  return { matched: updates.length, written: dryRun ? 0 : updates.length };
}

async function getWarehouses() {
  const all = await getAll();
  const set = new Set();
  all.forEach((r) => { if (r.warehouse) set.add(r.warehouse); });
  return Array.from(set).sort();
}

/**
 * ARRIVAL-BATCH C1 — distinct arrival_batch labels that currently have
 * AVAILABLE stock, with a bale + than count per label. Powers the "Select
 * Container" step. Rows with an empty arrival_batch are bucketed under a
 * synthetic '(unlabelled)' key so nothing is silently hidden pre-backfill.
 *
 * @param {{warehouse?: string, warehouses?: string[]}} [opts] optional
 *        case-insensitive warehouse scope. Pass a single `warehouse` or an
 *        array of `warehouses`; empty/absent includes every warehouse.
 * @returns {Promise<Array<{batch:string, label:string, bales:number, thans:number}>>}
 *          sorted by than count desc, then label asc.
 */
const UNLABELLED_BATCH = '(unlabelled)';
async function getArrivalBatches(opts = {}) {
  // Through the export, so a harness that stubs `getAll` feeds this too.
  const all = await module.exports.getAll();
  const scope = new Set();
  if (opts && opts.warehouse) scope.add(upper(opts.warehouse));
  if (opts && Array.isArray(opts.warehouses)) {
    for (const w of opts.warehouses) { if (w) scope.add(upper(w)); }
  }
  const byBatch = new Map();
  for (const r of all) {
    if (r.status !== 'available') continue;
    if (scope.size && !scope.has(upper(r.warehouse))) continue;
    const label = str(r.arrivalBatch);
    // WH-VIS1 — bucket case-insensitively: 'Jul26' and 'JUL26' are ONE
    // physical container. They used to become two chips that split the
    // stats and burned picker slots (the picked chip already matched both
    // spellings — scopedRows compares uppercased).
    const key = (label || UNLABELLED_BATCH).toUpperCase();
    if (!byBatch.has(key)) byBatch.set(key, { batch: label || UNLABELLED_BATCH, label: label || UNLABELLED_BATCH, bales: new Set(), thans: 0, yards: 0, value: 0 });
    const e = byBatch.get(key);
    e.thans += 1;
    // CV-1 — per-container totals for the owner's value display: yards is
    // safe for everyone; `value` (selling price × yards) is rendered by
    // ADMIN-gated callers only (PRICE-VIS). Zero-priced rows contribute 0
    // until Update Price runs.
    e.yards += r.yards || 0;
    e.value += (r.pricePerYard || 0) * (r.yards || 0);
    // A physical bale is identified by its printed PackageNo (column A). Each
    // Inventory row is one than and carries a per-row bale_uid, so counting
    // bale_uid would count thans; count distinct PackageNo instead. Fall back
    // to bale_uid only when a row has no PackageNo, so blanks stay distinct.
    e.bales.add(String(r.packageNo).trim() || r.baleUid);
  }
  return Array.from(byBatch.values())
    .map((e) => ({ batch: e.batch, label: e.label, bales: e.bales.size, thans: e.thans, yards: e.yards, value: e.value }))
    .sort((a, b) => b.thans - a.thans || a.label.localeCompare(b.label));
}

/**
 * RET-9 — a than that comes back goes on the shelf at today's price. The row
 * handed back to the caller keeps the rate its customer was charged: a credit
 * is never read from the shelf price. The decided requests hold the price last
 * approved: as the return has just read them, or read again when that is over a
 * minute old or one was closed since. Unread, they never stop a return.
 */
const shelfPrice = (than, all, decided) => require('../services/pricingService').shelfPriceOf(than, all, decided);
const decidedNow = async () => {
  const queue = require('./approvalQueueRepository');
  return queue.recentResolved() || queue.getResolved().catch(() => null);
};

/**
 * RET-9 — the writers that put a rate on a stock row take turns, each deciding
 * on the rows as the one before it left them. Two of them crossing (a price
 * change, or a second sale of a bale, worked out on a copy from before a sale)
 * wrote over the rate a customer had just been charged; a return crossing a
 * price change went on the shelf at the old price. A leaf lock: nothing but the
 * movement log is waited for inside it.
 */
const inTurn = (fn) => (...args) => mutex.runExclusive('inventory-rates', () => fn(...args));

/**
 * FIX-RETURNBOOKS — send the write that puts sold rows back on the shelf. One
 * whose answer was lost may have landed all the same: then the rows read
 * available under a new time stamp, and the goods ARE back. Taken for a failure,
 * they were on the shelf with nobody credited and no way to return them again.
 * The error of a write that is not known to have landed carries its `rows`.
 */
async function putBack(rows, send) {
  try { await send(); } catch (e) {
    if (sheets.wasRefused(e)) throw e;
    invalidateCache(); // it may have landed: nothing reads the rows from before it
    const back = await sheets.lookAgain(async () => {
      const live = new Map((await getAll(true)).map((r) => [r.rowIndex, r]));
      return rows.every((was) => {
        const now = live.get(was.rowIndex);
        if (!now || now.packageNo !== was.packageNo || now.thanNo !== was.thanNo) throw new Error(`row ${was.rowIndex} holds another than now`);
        return now.status === 'available' && now.updatedAt !== was.updatedAt;
      });
    });
    if (back === null) {
      throw Object.assign(new Error('Google did not say whether the goods are back on the shelf, and the stock sheet cannot be read now'), { code: 'SHEETS_UNKNOWN', cause: e, rows });
    }
    if (!back) throw e;
    logger.warn(`inventory: a write that put ${rows.length} than(s) back landed, its answer was lost: ${e.message}`);
  }
}

/**
 * Flip ONE sold than back to available.
 *
 * @param {string} packageNo printed bale number.
 * @param {number|string} thanNo than number within the bale.
 * @param {{warehouse?:string, on?:string, user?:string, kind?:string}} [opts]
 *        `kind` names the movement-log event. It defaults to `return` — a
 *        genuine, APPROVED customer return, which is the only thing the
 *        Supply Ledger credits (RET-2). An admin un-doing a mis-entered sale
 *        must pass `kind:'correction'`: no goods came back, so it may not
 *        appear on a customer's ledger as one.
 * @returns {Promise<object|null>} the flipped row (with `soldToPrior`
 *          carrying the buyer the flip just cleared), or null.
 */
async function markThanAvailable(packageNo, thanNo, opts = {}) {
  const decided = await decidedNow(); // first: nothing is waited for between the row that is read and its write
  const than = await findThan(packageNo, thanNo, opts);
  // TRF-INT1 — a return may only resurrect a SOLD than. Anything else
  // (in_transit above all) must never be flipped back to available by a
  // return: markPackageAvailable already filters on 'sold'; this did not,
  // so an approved return_than could yank a than out of a live transfer.
  if (!than || than.status !== 'sold') return null;
  const now = new Date().toISOString();
  const movement = require('../services/baleMovementLog');
  const cells = ['available', than.warehouse, shelfPrice(than, await getAll(), decided), than.dateReceived, '', '', than.netMtrs, than.netWeight, now];
  await putBack([than], () => sheets.updateRange(SHEET, `H${than.rowIndex}:P${than.rowIndex}`, [cells]));
  invalidateCache();
  await movement.record([than], {
    to: 'available', on: opts.on, kind: opts.kind || 'return',
    ref: than.soldTo || '', user: opts.user,
  });
  return {
    ...than, status: 'available', soldTo: '', soldDate: '', updatedAt: now,
    soldToPrior: than.soldTo || '',
  };
}

/**
 * Flip every sold than of a printed bale number back to available.
 *
 * @param {string} packageNo printed bale number.
 * @param {{warehouse?:string, on?:string, user?:string, kind?:string}} [opts]
 *        without `warehouse` this matches the number in EVERY store
 *        (BUSINESS_RULES §5 permits re-use across arrivals); `kind` as in
 *        markThanAvailable.
 * @returns {Promise<Array<object>>} the flipped rows, each carrying
 *          `soldToPrior` — the buyer the flip just cleared.
 */
async function markPackageAvailable(packageNo, opts = {}) {
  const decided = await decidedNow(); // see markThanAvailable
  const thans = await findByPackage(packageNo, { warehouse: opts.warehouse });
  const sold = thans.filter((t) => t.status === 'sold');
  if (!sold.length) return [];
  const now = new Date().toISOString();
  const movement = require('../services/baleMovementLog');
  const all = await getAll();
  const updates = sold.map((than) => ({
    range: `H${than.rowIndex}:P${than.rowIndex}`,
    values: [['available', than.warehouse, shelfPrice(than, all, decided), than.dateReceived, '', '', than.netMtrs, than.netWeight, now]],
  }));
  await putBack(sold, () => sheets.batchUpdateRanges(SHEET, updates));
  invalidateCache();
  // RET-2 — the buyer is per-BALE, not per-batch. Without a warehouse this
  // matches the printed number in every store, so stamping sold[0].soldTo on
  // all of them filed one customer's return under another customer's name —
  // and the Supply Ledger reads exactly that Ref column. One record() call
  // per distinct buyer keeps each bale's Ref its own.
  const byBuyer = new Map();
  for (const than of sold) {
    const buyer = String(than.soldTo || '').trim();
    if (!byBuyer.has(buyer)) byBuyer.set(buyer, []);
    byBuyer.get(buyer).push(than);
  }
  for (const [buyer, rows] of byBuyer) {
    // Sequential: baleMovementsRepository.append serializes on its own mutex
    // and each call sweeps the Current flag, so parallel calls would race.
    await movement.record(rows, {
      to: 'available', on: opts.on, kind: opts.kind || 'return',
      ref: buyer, user: opts.user,
    });
  }
  return sold.map((than) => ({
    ...than, status: 'available', soldTo: '', soldDate: '', updatedAt: now,
    soldToPrior: than.soldTo || '',
  }));
}

/**
 * QTA-2 — put the rows an earlier, half-done run of ONE sale flipped back to
 * available, in ONE write: the restart of that sale. Each row is re-read
 * fresh and must still be the row it was judged as (same sheet row, number
 * and than) and still sold to the same buyer on the same date — anything
 * else is skipped and reported, never flipped; a row named twice is put back
 * once. One BaleMovements append per warehouse, kind `restart`, dated the
 * day of the restart: neither a customer return nor a §6d correction (which
 * the supply ledger and DML-1 read as goods back / a sale erased) — the
 * same pass re-sells the same rows, so the ledgers keep ONE supply.
 *
 * RET-9 — `whole`: every one of these rows or none (a sale that says itself
 * what it sold). Goods go on the shelf at today's price, as the goods of a
 * return do.
 *
 * @param {Array<object>} rows parsed Inventory rows (with rowIndex) to restore
 * @param {{user?:string, ref?:string, on?:string, kind?:string, whole?:boolean}} [opts]
 * @returns {Promise<{restored:Array<object>, skipped:Array<{row:object, reason:string}>}>}
 *          `restored` rows carry `soldToPrior` — the buyer the flip cleared
 */
async function markRowsAvailable(rows, opts = {}) {
  const decided = await decidedNow(); // see markThanAvailable
  const all = await getAll(true);
  const byIndex = new Map(all.map((r) => [r.rowIndex, r]));
  const skipped = [];
  const before = [];
  const seen = new Set();
  for (const want of rows || []) {
    if (want && seen.has(want.rowIndex)) continue;
    if (want) seen.add(want.rowIndex);
    const live = want && byIndex.get(want.rowIndex);
    if (!live) { skipped.push({ row: want, reason: 'row not found' }); continue; }
    if (str(live.packageNo) !== str(want.packageNo) || num(live.thanNo) !== num(want.thanNo)) {
      skipped.push({ row: want, reason: 'row moved' }); continue;
    }
    if (live.status !== 'sold' || upper(live.soldTo) !== upper(want.soldTo) || str(live.soldDate) !== str(want.soldDate)) {
      skipped.push({ row: want, reason: 'no longer that sale\'s' }); continue;
    }
    before.push(live);
  }
  if (!before.length || (opts.whole && skipped.length)) return { restored: [], skipped };
  const now = new Date().toISOString();
  const updates = before.map((r) => ({
    range: `H${r.rowIndex}:P${r.rowIndex}`,
    values: [['available', r.warehouse, shelfPrice(r, all, decided), r.dateReceived, '', '', r.netMtrs, r.netWeight, now]],
  }));
  await putBack(before, () => sheets.batchUpdateRanges(SHEET, updates));
  invalidateCache();
  const movement = require('../services/baleMovementLog');
  for (const group of groupByWarehouse(before)) {
    // Sequential: baleMovementsRepository.append serialises on its own mutex.
    await movement.record(group, {
      to: 'available', on: opts.on, kind: opts.kind || 'restart',
      ref: opts.ref !== undefined && opts.ref !== null ? opts.ref : (group[0].soldTo || ''), user: opts.user,
    });
  }
  const restored = before.map((r) => ({
    ...r, status: 'available', soldTo: '', soldDate: '', updatedAt: now, soldToPrior: r.soldTo || '',
  }));
  return { restored, skipped };
}

/**
 * STK-E1 — warehouse rename (column I is a LABEL here, not a movement).
 * The old rename_warehouse executor rewrote column I via raw
 * sheetsClient.batchUpdateRanges, bypassing this repository entirely —
 * the only writer outside it. Now it lives where every other Inventory
 * write lives.
 * @returns {Promise<number>} rows renamed
 */
async function renameWarehouse(oldName, newName) {
  const o = str(oldName).toLowerCase();
  const n = str(newName);
  if (!o || !n) throw new Error('inventoryRepository.renameWarehouse: both names required');
  const all = await getAll(true);
  const matches = all.filter((r) => (r.warehouse || '').toLowerCase() === o);
  if (!matches.length) return 0;
  const now = new Date().toISOString();
  const updates = [];
  for (const row of matches) {
    updates.push({ range: `I${row.rowIndex}`, values: [[n]] });
    updates.push({ range: `P${row.rowIndex}`, values: [[now]] });
  }
  await sheets.batchUpdateRanges(SHEET, updates);
  invalidateCache();
  return matches.length;
}

/**
 * Set the price per yard of the matching goods that are NOT sold (on the shelf
 * or on the road). RET-9 (owner, 29-Dec-2026) — goods already sold keep the
 * rate their customer was charged: a new price is for the next customer, and
 * a return is credited at the old one.
 * @returns {Promise<number>} rows changed
 */
async function updatePrice(filters, newPrice) {
  const all = await getAll(true);
  const matches = all.filter((r) => {
    if (r.status === 'sold') return false;
    if (filters.packageNo && r.packageNo !== str(filters.packageNo)) return false;
    if (filters.design && upper(r.design) !== upper(filters.design)) return false;
    if (filters.shade && upper(r.shade) !== upper(filters.shade)) return false;
    if (filters.warehouse && upper(r.warehouse) !== upper(filters.warehouse)) return false;
    return true;
  });
  if (!matches.length) return 0;
  const now = new Date().toISOString();
  const updates = [];
  for (const row of matches) {
    updates.push({ range: `J${row.rowIndex}`, values: [[newPrice]] });
    updates.push({ range: `P${row.rowIndex}`, values: [[now]] });
  }
  await sheets.batchUpdateRanges(SHEET, updates);
  invalidateCache();
  return matches.length;
}

/**
 * DCAT-1 — stamp a product-category label onto EVERY row of a design
 * (column W), sold and available alike, so the sheet reads consistently.
 * Same batch-write pattern as updatePrice. Case-insensitive design match.
 *
 * @param {string} design Design number.
 * @param {string} category Category label (already canonicalized by caller).
 * @returns {Promise<number>} Count of rows stamped.
 */
async function updateDesignCategory(design, category) {
  const d = upper(design);
  if (!d) throw new Error('inventoryRepository.updateDesignCategory: design required');
  const all = await getAll();
  const matches = all.filter((r) => upper(r.design) === d);
  if (!matches.length) return 0;
  const updates = [];
  for (const row of matches) {
    updates.push({ range: `W${row.rowIndex}`, values: [[str(category)]] });
  }
  await sheets.batchUpdateRanges(SHEET, updates);
  invalidateCache();
  return matches.length;
}

async function getDistinctDesigns() {
  const all = await getAll();
  const map = new Map();
  all.forEach((r) => {
    const key = `${upper(r.design)}|${upper(r.shade)}`;
    if (!map.has(key)) map.set(key, { design: r.design, shade: r.shade });
  });
  return Array.from(map.values());
}

/**
 * TRF-1 — transition a set of bales (by packageNo) from one status to another,
 * optionally rewriting their warehouse. Used by the staged warehouse-transfer
 * flow: available→in_transit (dispatch) and in_transit→available (receive /
 * revert). Only rows whose current status === fromStatus are touched.
 * @returns {Promise<Array>} the rows that were updated
 */
/**
 * TRF-INT1 — printed bale numbers are NOT unique (the schema says so; the
 * owner's rule keeps them as the only user-facing key), so status flips must
 * be scoped or they contaminate same-numbered bales elsewhere:
 *   opts.uids       — exact rows (bale_uid, column R). The transfer pipeline
 *                     stores them at dispatch; matching ignores packageNos.
 *   opts.warehouse  — legacy fallback scope for transfers dispatched before
 *                     uids were stored: match printed number + status ONLY
 *                     inside this warehouse.
 *   opts.expect     — EDB-3, with opts.uids: uid -> the bale number the
 *                     caller picked that row under (object or Map). A row
 *                     whose number is no longer that one is NOT flipped: a
 *                     bale switch exchanges column A between two bales' rows
 *                     while the uid stays with the cloth, so a flip by id
 *                     alone would send the other label on the road. Numbers
 *                     compare by `stockImportService.baleKey` (0746 = 746);
 *                     a uid with no expectation is not checked.
 *   TRF-26 (opt-in; none of them = the write of before, byte for byte):
 *   opts.uniqueUids — an id held by more than one row of this read moves nothing (`dropped`).
 *   opts.wholeGroups — [{key, uids, store}]: a complete bale moves whole or not at all (`groupDrops`).
 *   opts.looseBales — [{key, uids, store}]: a loose than whose bale is complete
 *                     in that store on this read is not moved (`completeAgain`).
 * Reads FRESH (cache bypassed): deciding what to flip from a stale snapshot
 * is how two transactions claim one bale. Returns the rows actually updated —
 * callers MUST check it against what they expected to move.
 */
async function transitionBales(packageNos, fromStatus, toStatus, toWarehouse = null, opts = {}) {
  const set = new Set((packageNos || []).map((p) => String(p)));
  const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
  // TRF-26 — the guards below are strictly opt-in; a caller using none of
  // them gets exactly the behaviour (and the plain array) of before.
  const guarded = !!(opts.uniqueUids || Array.isArray(opts.wholeGroups) || Array.isArray(opts.looseBales));
  // TRF-26 — a guarded flip is a flip by row id: with no ids it moves
  // nothing (never the by-number fallback, which has no store scope).
  if (guarded && !uidSet) return withDrops([], [], [], []);
  if (!set.size && !uidSet) return [];
  const whScope = opts.warehouse ? upper(opts.warehouse) : null;
  let expect = null;
  if (uidSet && opts.expect) {
    expect = opts.expect instanceof Map ? opts.expect : new Map(Object.entries(opts.expect));
    if (!expect.size) expect = null;
  }
  const keyOf = expect ? require('../services/stockImportService').baleKey : null;
  const all = await getAll(true);
  // TRF-26 — an expectation may be `{n, design, warehouse, shade?, container?}`
  // (a loose than names its bale, design and store at pick time); a string
  // is a number only. Review of step 1: a shade or container changed inside
  // the window is a different than — it is not moved under the old one.
  const expectOk = (r, want) => {
    if (want && typeof want === 'object') {
      if (keyOf(r.packageNo) !== keyOf(want.n)) return false;
      if (want.design != null && upper(r.design) !== upper(want.design)) return false;
      if (want.warehouse != null && upper(r.warehouse) !== upper(want.warehouse)) return false;
      if (want.shade !== undefined && !require('../utils/shadeWords').sameShade(r.shade, want.shade)) return false;
      if (want.container !== undefined && upper(r.arrivalBatch) !== upper(want.container)) return false;
      return true;
    }
    return keyOf(r.packageNo) === keyOf(want);
  };
  let rows = all.filter((r) => {
    if (r.status !== fromStatus) return false;
    if (uidSet) {
      if (!uidSet.has(String(r.baleUid))) return false;
      if (expect && expect.has(String(r.baleUid))
        && !expectOk(r, expect.get(String(r.baleUid)))) return false;
      return true;
    }
    if (!set.has(String(r.packageNo))) return false;
    if (whScope && upper(r.warehouse) !== whScope) return false;
    return true;
  });
  const dropped = [];
  const groupDrops = [];
  const completeAgain = [];
  if (guarded) {
    // TRF-26 — on THIS read (the one the write is built from): an id held by
    // more than one row would move a than nobody picked, so it moves nothing.
    if (opts.uniqueUids) {
      const count = new Map();
      for (const r of all) count.set(String(r.baleUid), (count.get(String(r.baleUid)) || 0) + 1);
      rows = rows.filter((r) => {
        if (count.get(String(r.baleUid)) === 1) return true;
        if (!dropped.includes(String(r.baleUid))) dropped.push(String(r.baleUid));
        return false;
      });
    }
    // TRF-26 (D2) — a complete bale moves whole or not at all, judged on this
    // read: its rows (any status) must be exactly the group's ids, every one
    // of them about to flip and in the group's store.
    if (Array.isArray(opts.wholeGroups) && opts.wholeGroups.length) {
      const bKey = require('../services/transferUnits').bKey;
      const leave = new Set();
      const eligible = new Set(rows.map((r) => String(r.baleUid)));
      for (const g of opts.wholeGroups) {
        const ids = new Set((g && g.uids || []).map(String));
        const ofKey = all.filter((r) => str(r.packageNo) && bKey(r) === String(g && g.key));
        const whole = ids.size > 0 && ofKey.length === ids.size
          && ofKey.every((r) => ids.has(String(r.baleUid)) && eligible.has(String(r.baleUid))
            && upper(r.warehouse) === upper(g.store));
        if (!whole) {
          groupDrops.push({ key: String(g && g.key), uids: [...ids] });
          ids.forEach((u) => leave.add(u));
        }
      }
      if (leave.size) rows = rows.filter((r) => !leave.has(String(r.baleUid)));
    }
    // TRF-26 (D2, review of step 1) — a loose than is never moved out of a
    // bale that is complete again on THIS read (its other thans came home
    // inside the dispatch window): a complete bale is never opened.
    if (Array.isArray(opts.looseBales) && opts.looseBales.length) {
      const { completeOn, rosterOf } = require('../services/transferUnits');
      // TRF-26 (review, B6) — one roster of this read for every group, never one per group.
      const roster = rosterOf(all);
      const leave = new Set();
      for (const g of opts.looseBales) {
        const ids = (g && g.uids || []).map(String);
        if (!ids.length || !completeOn(all, String(g.key), g.store, roster)) continue;
        completeAgain.push({ key: String(g.key), uids: ids });
        ids.forEach((u) => leave.add(u));
      }
      if (leave.size) rows = rows.filter((r) => !leave.has(String(r.baleUid)));
    }
  }
  if (!rows.length) return guarded ? withDrops([], dropped, groupDrops, completeAgain) : [];
  const now = new Date().toISOString();
  // BMV-1 — the Inventory sheet keeps NO movement columns (owner, 03-Aug:
  // "don't add any unnecessary columns in inventory sheet"). The hop is
  // recorded in the BaleMovements sheet instead. `opts.fromWarehouse`
  // matters on receive/reject: an in-transit row's warehouse column already
  // holds the DESTINATION, so the origin has to be supplied to stay truthful.
  const movement = require('../services/baleMovementLog');
  const updates = [];
  for (const r of rows) {
    updates.push({ range: `H${r.rowIndex}`, values: [[toStatus]] });
    if (toWarehouse != null) updates.push({ range: `I${r.rowIndex}`, values: [[toWarehouse]] });
    updates.push({ range: `P${r.rowIndex}`, values: [[now]] });
  }
  await sheets.batchUpdateRanges(SHEET, updates);
  invalidateCache();
  const moved = rows.map((r) => ({
    ...r, status: toStatus,
    warehouse: toWarehouse != null ? toWarehouse : r.warehouse,
    updatedAt: now,
  }));
  await movement.record(rows, {
    to: toStatus,
    toWarehouse: toWarehouse != null ? toWarehouse : (rows[0] && rows[0].warehouse),
    fromWarehouse: opts.fromWarehouse,
    on: opts.on, ref: opts.ref, kind: opts.kind || 'transfer', user: opts.user,
  });
  return guarded ? withDrops(moved, dropped, groupDrops, completeAgain) : moved;
}

/**
 * TRF-26 — what a guarded flip left out rides the result on three properties
 * that are not enumerable: callers that read only the rows see the same
 * array as before.
 */
function withDrops(moved, dropped, groupDrops, completeAgain = []) {
  Object.defineProperty(moved, 'dropped', { value: dropped, enumerable: false });
  Object.defineProperty(moved, 'groupDrops', { value: groupDrops, enumerable: false });
  Object.defineProperty(moved, 'completeAgain', { value: completeAgain, enumerable: false });
  return moved;
}

/**
 * BUNDLE-SALE C1 — build a 2-level grouping of AVAILABLE thans for a given
 * design+warehouse, suitable for the Kano bundle picker.
 *
 *   designKey         (UPPER design)
 *     └─ shades       (UPPER shade)
 *          ├─ summary { thanCount, yards, baleCount }
 *          └─ bales[] { packageNo, baleUid, binLocation, ageDays, thans[] }
 *
 * Rules:
 *   – Only rows with status='available'.
 *   – Warehouse filter is case-insensitive; null/empty includes all.
 *   – Optional arrivalBatch filter (case-insensitive exact); null/empty
 *     includes all containers.
 *   – Shade dictionary lookup happens in the flow (this helper stays pure).
 *   – Empty / blank shades are bucketed as '(no-shade)'.
 *
 * @param {string} design
 * @param {string|null} [warehouse]
 * @param {{arrivalBatch?: string}} [opts]
 */
async function groupByBaleAndShade(design, warehouse = null, opts = {}) {
  const all = await getAll();
  const d = upper(design);
  const w = warehouse ? upper(warehouse) : null;
  const ab = opts && opts.arrivalBatch ? upper(opts.arrivalBatch) : null;
  const matches = all.filter((r) =>
    r.status === 'available' &&
    upper(r.design) === d &&
    (!w || upper(r.warehouse) === w) &&
    (!ab || upper(r.arrivalBatch) === ab)
  );
  const byShade = new Map();
  const nowMs = Date.now();
  for (const t of matches) {
    const shadeKey = upper(t.shade) || '(NO-SHADE)';
    if (!byShade.has(shadeKey)) {
      byShade.set(shadeKey, {
        shade: t.shade || '',
        shadeKey,
        summary: { thanCount: 0, yards: 0, baleCount: 0 },
        balesByUid: new Map(),
      });
    }
    const bucket = byShade.get(shadeKey);
    bucket.summary.thanCount += 1;
    bucket.summary.yards += t.yards || 0;
    // STK-E1 — canonical identity: legacy rows carry synthetic per-THAN
    // baleUids, so keying by uid made every than its own "bale" in the
    // bundle picker (the "223 bales" inflation, still live here until now).
    const baleKey = require('../services/baleIdentity').baleKey(t);
    if (!bucket.balesByUid.has(baleKey)) {
      const addedMs = Date.parse(t.addedAt || t.dateReceived || '');
      const ageDays = isFinite(addedMs) ? Math.max(0, Math.round((nowMs - addedMs) / 86400000)) : null;
      bucket.balesByUid.set(baleKey, {
        key: baleKey,
        baleUid: t.baleUid,
        packageNo: t.packageNo,
        arrivalBatch: t.arrivalBatch || '',
        binLocation: t.binLocation || '',
        addedAt: t.addedAt || '',
        ageDays,
        thans: [],
      });
      bucket.summary.baleCount += 1;
    }
    bucket.balesByUid.get(baleKey).thans.push({
      rowIndex: t.rowIndex,
      thanNo: t.thanNo,
      yards: t.yards,
      packageNo: t.packageNo,
      baleUid: t.baleUid,
      shade: t.shade,
      arrivalBatch: t.arrivalBatch || '',
    });
  }
  // Flatten bales map to array, sort by oldest-first (FIFO) so the picker
  // can render "Take ALL" against the bale that's been sitting longest.
  const shades = Array.from(byShade.values()).map((b) => ({
    shade: b.shade,
    shadeKey: b.shadeKey,
    summary: b.summary,
    bales: Array.from(b.balesByUid.values())
      .sort((a, b2) => {
        const ax = Date.parse(a.addedAt || '') || 0;
        const bx = Date.parse(b2.addedAt || '') || 0;
        return ax - bx;
      })
      .map((bale) => ({ ...bale, thans: bale.thans.sort((x, y) => (x.thanNo || 0) - (y.thanNo || 0)) })),
  }));
  shades.sort((a, b2) => b2.summary.yards - a.summary.yards);
  return { design, designKey: d, warehouse: warehouse || '', shades };
}

module.exports = {
  HEADERS,
  getAll,
  applyBaleEdit, // EDB-1
  getSoldRows,
  findByDesign,
  findByPackage,
  findByBaleUid,
  findAvailable,
  findThan,
  ratesAsStored,
  markThanSold: inTurn(markThanSold),
  markPackageSold: inTurn(markPackageSold),
  markItemsSold: inTurn(markItemsSold),
  markRowsAvailable: inTurn(markRowsAvailable),
  groupByWarehouse,
  markThanAvailable: inTurn(markThanAvailable),
  markPackageAvailable: inTurn(markPackageAvailable),
  renameWarehouse,
  updatePrice: inTurn(updatePrice),
  updateDesignCategory,
  transitionBales,
  ensureRowUids,
  liveBaleConflicts,
  firstGapRow, // PL-3b
  storedBaleNumbers, // EDB-3
  baleNumberOps, // EDB-3
  appendThans,
  appendBale,
  backfillLegacyBales, // ISC-1 2c
  dedupeBaleUids, // ISC-1 2c
  baleUidCensus, // ISC-1 2c
  backfillArrivalBatch,
  getWarehouses,
  getArrivalBatches,
  UNLABELLED_BATCH,
  getDistinctDesigns,
  groupByBaleAndShade,
  ensureHeader,
  parseRow,
  toRow,
  invalidateCache,
  recentAll,
};
