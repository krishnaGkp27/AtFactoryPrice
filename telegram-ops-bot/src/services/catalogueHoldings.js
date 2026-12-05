'use strict';

/**
 * CAT-H1 (04-Dec-2026) — sample catalogues BY DESIGN: how many are with us,
 * in which office / store / warehouse, and who holds the rest.
 *
 * Owner, 04-Dec-2026: "I want to see the sample catalogue … to know the
 * quantity of each catalogue remaining with us. Once I select the design it
 * show 2 option. 1. With us → Office/store/warehouse (details). 2. With
 * customer (registered) [which customer hold that design] … just design
 * with customer and the quantity with size they hold."
 *
 * Pure: it takes the rows of the two catalogue sheets (and the decided
 * requests) and returns what the screens print. Nothing is stored — a
 * derived fact is computed at read time (rule 5b).
 *
 * WHO HOLDS a catalogue comes from two places, because the ledger alone
 * could not be trusted when this was written: until 04-Dec-2026 an approved
 * supply or loan wrote its CatalogLedger row WITHOUT its id, size or
 * recipient (FIX-CATLEDGER), so the bot could not read those rows back.
 * The request that was approved still names everything. So:
 *   - a ledger row the bot can read is the record (active = still out);
 *   - an APPROVED catalogue supply / loan request that no readable ledger
 *     row answers for is counted as still out, from the request itself
 *     (nothing could have been returned against a row nobody could read).
 */

const catalogueLoad = require('../utils/catalogueLoad');

const BIG = 'big';

function norm(v) { return String(v == null ? '' : v).trim().toLowerCase(); }
function text(v) { return String(v == null ? '' : v).trim(); }
function qty(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/**
 * FIX-CATSTOCK — a row with NO size and NO copies anywhere is what the
 * admin's "Add Catalog Stock" wrote before 04-Dec-2026 in place of the stock
 * it was given. It says nothing about any catalogue, so it does not make a
 * design appear on the list. (A row WITH a size and no copies left is real:
 * that catalogue existed and is gone.)
 */
function isLeftover(r) {
  return !text(r.catalog_size) && qty(r.in_office_qty) === 0 && qty(r.with_customers_qty) === 0 && qty(r.with_marketers_qty) === 0;
}

/** Big first, then the other sizes A–Z. */
function bySize(a, b) {
  const x = norm(a.size) === BIG ? 0 : 1;
  const y = norm(b.size) === BIG ? 0 : 1;
  return x - y || a.size.localeCompare(b.size, undefined, { numeric: true });
}

function sizesOf(map) {
  return [...map.entries()].map(([size, q]) => ({ size, qty: q })).filter((s) => s.qty !== 0).sort(bySize);
}

/**
 * One entry per design, from the CatalogStock rows (every size and place
 * summed). Most copies with us first, then the largest total, then by code.
 * @param {Array<object>} stockRows catalogStockRepository rows
 * @returns {Array<{design: string, withUs: number, withCustomers: number, withMarketers: number, total: number}>}
 */
function designs(stockRows) {
  const map = new Map();
  for (const r of stockRows || []) {
    const key = norm(r && r.design);
    if (!key) continue;
    if (isLeftover(r)) continue;
    if (!map.has(key)) map.set(key, { design: text(r.design), withUs: 0, withCustomers: 0, withMarketers: 0 });
    const d = map.get(key);
    d.withUs += qty(r.in_office_qty);
    d.withCustomers += qty(r.with_customers_qty);
    d.withMarketers += qty(r.with_marketers_qty);
  }
  const list = [...map.values()].map((d) => ({ ...d, total: d.withUs + d.withCustomers + d.withMarketers }));
  list.sort((a, b) => b.withUs - a.withUs || b.total - a.total
    || a.design.localeCompare(b.design, undefined, { numeric: true }));
  return list;
}

/** The header figures of the design list. */
function totals(list) {
  return (list || []).reduce((t, d) => ({ withUs: t.withUs + d.withUs, total: t.total + d.total }), { withUs: 0, total: 0 });
}

/** One design's entry (letter case ignored), or null. */
function findDesign(list, design) {
  const want = norm(design);
  return (list || []).find((d) => norm(d.design) === want) || null;
}

/** CAT-L1 — the load a row or a hand-out belongs to, as the cell holds it: '' = earlier stock. */
function loadText(v) { return catalogueLoad.text(v); }
/** One load, however its cell is spelt (letter case, spaces). */
function loadKey(v) { return loadText(v).toLowerCase(); }

/**
 * CAT-L1 — how a screen names a list of loads: `05-Dec-2026`, and
 * `05-Dec-2026 · R-4F72` where two loads of the list share a date;
 * `earlier stock` for an empty cell.
 * @param {Array<string>} names the loads on one screen
 * @returns {(name: string) => string}
 */
function loadLabels(names) {
  const seen = new Map();
  for (const n of names || []) {
    const k = loadKey(n);
    if (k && !seen.has(k)) seen.set(k, n);
  }
  const plainCount = new Map();
  for (const n of seen.values()) {
    const plain = catalogueLoad.label(n);
    plainCount.set(plain, (plainCount.get(plain) || 0) + 1);
  }
  return (name) => {
    const plain = catalogueLoad.label(name);
    if (!loadKey(name)) return plain;
    return (plainCount.get(plain) || 0) > 1 ? catalogueLoad.label(name, { withRef: true }) : plain;
  };
}

/**
 * Where a design's copies sit with us: one entry per office / store /
 * warehouse that holds at least one, with its sizes. Most copies first.
 *
 * CAT-L1 — with `{ loads: true }` each place also lists its loads
 * (`loads: [{load, total, sizes}]`, newest first, earlier stock last). The
 * place's own figures are the sums across its loads either way.
 * @param {{loads?: boolean}} [opts]
 * @returns {Array<{place: string, total: number, sizes: Array<{size: string, qty: number}>}>}
 */
function withUs(stockRows, design, opts = {}) {
  const want = norm(design);
  const map = new Map();
  for (const r of stockRows || []) {
    if (!r || norm(r.design) !== want) continue;
    const q = qty(r.in_office_qty);
    if (q <= 0) continue;
    const key = norm(r.warehouse);
    if (!map.has(key)) map.set(key, { place: text(r.warehouse) || '(no place named)', total: 0, sizes: new Map(), loads: new Map() });
    const p = map.get(key);
    p.total += q;
    const size = text(r.catalog_size) || '(no size)';
    p.sizes.set(size, (p.sizes.get(size) || 0) + q);
    const lk = loadKey(r.load);
    if (!p.loads.has(lk)) p.loads.set(lk, { load: loadText(r.load), total: 0, sizes: new Map() });
    const l = p.loads.get(lk);
    l.total += q;
    l.sizes.set(size, (l.sizes.get(size) || 0) + q);
  }
  return [...map.values()]
    .map((p) => {
      const out = { place: p.place, total: p.total, sizes: sizesOf(p.sizes) };
      if (opts.loads) {
        out.loads = [...p.loads.values()]
          .map((l) => ({ load: l.load, total: l.total, sizes: sizesOf(l.sizes) }))
          .sort((a, b) => catalogueLoad.compare(a.load, b.load));
      }
      return out;
    })
    .sort((a, b) => b.total - a.total || a.place.localeCompare(b.place));
}

/**
 * Every catalogue that is OUT, one record per hand-over, from the ledger
 * and from the approved requests the ledger does not answer for.
 * @param {Array<object>} ledgerRows catalogLedgerRepository rows (readable ones)
 * @param {Array<object>} decidedRequests approvalQueueRepository.getResolved() rows
 * @returns {Array<{design: string, size: string, place: string, qty: number,
 *   recipientType: 'customer'|'marketer', recipientName: string, since: string,
 *   source: 'ledger'|'request'}>}
 */
function outstanding(ledgerRows, decidedRequests) {
  const out = [];
  const answered = new Set();
  for (const r of ledgerRows || []) {
    if (!r) continue;
    const rid = text(r.approval_request_id);
    if (rid) answered.add(rid);
    if (norm(r.status) !== 'active') continue;
    if (norm(r.action) === 'return') continue;
    const name = text(r.recipient_name);
    const q = qty(r.quantity);
    if (!name || q <= 0) continue;
    out.push({
      design: text(r.design), size: text(r.catalog_size) || '(no size)', place: text(r.warehouse),
      qty: q, recipientType: norm(r.recipient_type) === 'marketer' ? 'marketer' : 'customer',
      recipientName: name, since: text(r.date_out) || text(r.created_at), source: 'ledger',
      // CAT-L1 — the load it was taken from (column Q); '' = earlier stock.
      load: loadText(r.load),
    });
  }
  for (const row of decidedRequests || []) {
    if (!row || norm(row.status) !== 'approved') continue;
    const aj = row.actionJSON || {};
    const action = norm(aj.action);
    if (action !== 'catalog_supply' && action !== 'catalog_loan') continue;
    if (answered.has(text(row.requestId))) continue;
    const name = text(aj.recipientName);
    const q = parseInt(aj.quantity, 10) || 1; // the executor's own reading of the quantity
    if (!name || !text(aj.design)) continue;
    out.push({
      design: text(aj.design), size: text(aj.catalogSize) || '(no size)', place: text(aj.warehouse),
      qty: q, recipientType: action === 'catalog_loan' ? 'marketer' : 'customer',
      recipientName: name, since: text(row.resolvedAt) || text(row.createdAt), source: 'request',
      // CAT-L1 — the load the request chose; a request raised before loads names none.
      load: typeof aj.load === 'string' ? loadText(aj.load) : '',
    });
  }
  return out;
}

/**
 * Who holds one design: one entry per person, with what they hold by size
 * and the day of the oldest copy still with them. Longest-held first.
 * @param {Array<object>} records from {@link outstanding}
 * @param {string} design
 * @param {'customer'|'marketer'} recipientType
 * @param {{loads?: boolean}} [opts] CAT-L1: `parts` by size and load as well
 * @returns {Array<{name: string, total: number, since: string, sizes: Array<{size: string, qty: number}>}>}
 */
function holders(records, design, recipientType, opts = {}) {
  const want = norm(design);
  const type = recipientType === 'marketer' ? 'marketer' : 'customer';
  const map = new Map();
  for (const r of records || []) {
    if (norm(r.design) !== want || r.recipientType !== type) continue;
    const key = norm(r.recipientName);
    if (!map.has(key)) map.set(key, { name: r.recipientName, total: 0, since: '', sizes: new Map(), parts: new Map() });
    const h = map.get(key);
    h.total += r.qty;
    h.sizes.set(r.size, (h.sizes.get(r.size) || 0) + r.qty);
    const pk = `${r.size}|${loadKey(r.load)}`;
    if (!h.parts.has(pk)) h.parts.set(pk, { size: r.size, load: loadText(r.load), qty: 0 });
    h.parts.get(pk).qty += r.qty;
    if (r.since && (!h.since || r.since < h.since)) h.since = r.since;
  }
  return [...map.values()]
    .map((h) => {
      const out = { name: h.name, total: h.total, since: h.since, sizes: sizesOf(h.sizes) };
      // CAT-L1 — with `{ loads: true }`: what the person holds by size AND load.
      if (opts.loads) {
        out.parts = [...h.parts.values()].filter((p) => p.qty !== 0)
          .sort((a, b) => bySize(a, b) || catalogueLoad.compare(a.load, b.load));
      }
      return out;
    })
    .sort((a, b) => {
      if (a.since && b.since && a.since !== b.since) return a.since < b.since ? -1 : 1;
      if (!a.since !== !b.since) return a.since ? -1 : 1; // an unknown day goes last
      return a.name.localeCompare(b.name);
    });
}

/** Copies named across a holders list. */
function heldTotal(list) {
  return (list || []).reduce((s, h) => s + h.total, 0);
}

module.exports = { designs, totals, findDesign, withUs, outstanding, holders, heldTotal, isLeftover, loadLabels };
