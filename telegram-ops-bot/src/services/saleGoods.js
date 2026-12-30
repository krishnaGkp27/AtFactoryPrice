'use strict';

/**
 * saleGoods — RET-9 (30-Dec-2026): a sale says on its own request what it sold.
 *
 * What a sale really took off the shelf used to be worked out afterwards, from
 * bale numbers, sale days, time stamps and history lines: when Google cut it off
 * half-way and it was approved again, when a list was raised twice, when one of
 * two sales of a day was undone. It is known exactly once, in the write that
 * flips the goods to sold. That write carries it now, on the request's own
 * details (`actionJSON.sold`):
 *
 *   { at, to, goods: [ [<design>, <rate>, [[<than>, <yards>(, <cell>)], …]], null, … ] }
 *
 *   at     the time stamp the same write puts on every row it sells (column P);
 *   to     the customer it sold them to;
 *   goods  for each item of the request, in its order: the design and the rate
 *          per yard its ledger debit uses, and each than it sold with its yards
 *          (`cell`: the rate its row carries, when that is another one). Null
 *          for an item it could not sell.
 *
 * A return or an undo lists what it brought back the same way (`cameBack` on ITS
 * request, each than with the stamp of the write that put it back).
 *
 * So two questions have one exact answer: who sold a row (`soldBy` of
 * {@link read}), and where the goods of a sale are now ({@link whereabouts}).
 * A sale approved before this record existed has none: services/saleRestart and
 * services/chargedRate read those as before.
 *
 * Pure: no reads, no writes.
 */

const { instantOf } = require('./baleRenumber')._internals;
const { str, num, upper, norm } = require('../utils/text');

/** A stock row's own id, or ''. `BAL-LEGACY-<row>` is the sheet position of a row that has none. */
function uidOf(v) {
  const u = str(v);
  return u.startsWith('BAL-LEGACY-') ? '' : u;
}

/** The names of a than: its own id, and where it sits (all that a row without an id has). A record holds the first. */
function namesOf({ baleUid, packageNo, arrivalBatch, warehouse, thanNo }) {
  const place = [packageNo, arrivalBatch, warehouse, num(thanNo)].map(upper).join('|');
  return uidOf(baleUid) ? [`${uidOf(baleUid)}#${num(thanNo)}`, place] : [place];
}

/**
 * The record of a sale, from what its stock write is about to do.
 * @param {{applied:Array<{item?:object, rows:Array<object>}>, at:string}} write the rows as it leaves them
 * @param {{customer:string, items?:Array<object>, rateOf:(design:string)=>(number|null)}} sale
 *   `items`: the request's, the very objects the write was given (a single door has none);
 *   `rateOf`: the rate the debit of a design uses
 */
function recordOf({ applied, at }, { customer, items = [undefined], rateOf }) {
  const goods = items.map((item) => {
    const { rows } = applied.find((a) => a.item === item) || {};
    if (!rows) return null;
    const design = str(rows[0].design); // an item is debited at the design of its first row
    const rate = rateOf(design);
    return [design, rate, rows.map((r) => [namesOf(r)[0], num(r.yards), ...(num(r.pricePerYard) === rate ? [] : [num(r.pricePerYard)])])];
  });
  return { at, to: str(customer), goods };
}

/**
 * Every than of a sale's record: `{ item, name, yards, design, rate, cell }`
 * (`item`: its position in the request's list).
 * @param {object} sold
 * @param {(m:object)=>{baleNo:string}} [today] baleRenumber.resolver: a than known
 *   by its place follows the number its bale was corrected to since
 */
function thansOf(sold, today) {
  const nameNow = (name, design) => {
    if (!today || !name.includes('|')) return name;
    const [baleNo, container, warehouse, than] = name.split('|');
    const now = today({ baleNo, container, warehouse, design, timestamp: sold.at, forSale: true });
    return [upper(now.baleNo), container, warehouse, than].join('|');
  };
  return ((sold && sold.goods) || []).flatMap((g, item) => (g ? g[2].map(([name, yards, cell = g[1]]) => ({
    item, name: nameNow(name, g[0]), yards, design: g[0], rate: g[1], cell,
  })) : []));
}

/**
 * The requests' own records, read once.
 * @param {Array<object>} queue every request, whatever its status
 * @param {(m:object)=>{baleNo:string}} [today] see {@link thansOf}
 * @returns {{soldBy:(row:object)=>({id:string, status:string, rate:number|null, cell:number|null}|null), backSince:(names:Array<string>, at:number)=>boolean}}
 *   `soldBy` — the sale that sold this row: the one whose stamp it carries, else
 *   the last that lists it, while the row is still sold to that customer. Null
 *   when no record lists it, or the than came back since.
 */
function read(queue, today) {
  const sales = new Map(); // than → the sales that list it, the last one first
  const backs = new Map(); // than → the last time it came back
  for (const r of queue || []) {
    const { sold, cameBack } = r.actionJSON || {};
    for (const t of thansOf(sold, today)) {
      const hit = { id: String(r.requestId), status: norm(r.status), at: instantOf(sold.at), to: norm(sold.to), rate: t.rate, cell: t.cell };
      sales.set(t.name, [...(sales.get(t.name) || []), hit].sort((a, b) => b.at - a.at));
    }
    for (const x of Array.isArray(cameBack) ? cameBack : []) {
      const [name] = namesOf({ ...x, arrivalBatch: x.container });
      const at = instantOf(x.at || r.resolvedAt);
      if (!(backs.get(name) >= at)) backs.set(name, at);
    }
  }
  const backSince = (names, at) => names.some((n) => backs.get(n) > at);
  const soldBy = (row) => {
    if (norm(row.status) !== 'sold') return null;
    const names = namesOf(row);
    const written = instantOf(row.updatedAt);
    const hits = names.map((n) => sales.get(n)).find(Boolean) || [];
    const hit = hits.find((h) => h.at === written) || hits.find((h) => h.to === norm(row.soldTo));
    return hit && !backSince(names, hit.at) ? hit : null;
  };
  return { soldBy, backSince };
}

/** The rate a than is credited at: the one its sale charged. Null = the row's own cell: no rate is on the record, or the cell was changed by hand since. */
const chargedFor = (row, { rate, cell }) => (Number(row.pricePerYard) === cell ? rate : null);

/**
 * Where the goods of a sale's record are now, one entry a than ({@link thansOf}
 * with its stock `row`):
 *   back  a return or an undo brought it back: it was credited, whatever its row says now;
 *   here  still sold to its customer;
 *   gone  put back on the shelf with no credit (an admin's /revert_packages, a
 *         cell changed by hand), or another sale's since: this one has not got it;
 *   lost  no row goes by that name any more (a store or a number changed by hand
 *         on a row with no id of its own).
 * @param {string} requestId
 * @param {object} sold the request's record
 * @param {Array<object>} inventory every stock row
 * @param {{records:ReturnType<typeof read>, isHis:(row:object)=>boolean, today?:Function}} by
 *   `isHis`: is the row sold to the customer the record names, under any of his spellings?
 * @returns {Array<{item:number, name:string, yards:number, design:string, rate:number|null, cell:number|null, row:object|null, state:'back'|'here'|'gone'|'lost'}>}
 */
function whereabouts(requestId, sold, inventory, { records, isHis, today }) {
  const at = instantOf(sold.at);
  const byName = new Map();
  for (const row of inventory) for (const n of namesOf(row)) byName.set(n, [...(byName.get(n) || []), row]);
  const taken = new Set();
  return thansOf(sold, today).map((t) => {
    // Two rows without an id can go by one name: the one it sold and nothing has
    // touched since, else one its customer has.
    const rows = (byName.get(t.name) || []).filter((r) => !taken.has(r));
    const held = rows.filter((r) => norm(r.status) === 'sold' && isHis(r));
    const row = held.find((r) => instantOf(r.updatedAt) === at) || held[0] || rows[0] || null;
    if (row) taken.add(row);
    if (records.backSince(row ? [t.name, ...namesOf(row)] : [t.name], at)) return { ...t, row, state: 'back' };
    if (!row) return { ...t, row, state: 'lost' };
    const seller = records.soldBy(row);
    const here = norm(row.status) === 'sold' && isHis(row) && (!seller || seller.id === String(requestId));
    return { ...t, row, state: here ? 'here' : 'gone' };
  });
}

module.exports = { uidOf, namesOf, recordOf, thansOf, read, chargedFor, whereabouts };
