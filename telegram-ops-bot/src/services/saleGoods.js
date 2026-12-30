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
 * A than goes by its row's own id (`<bale_uid>#<than>`; a row without one gets it
 * in the same write, inventoryRepository.ownIds): a bale number corrected since, a
 * renamed store or a sale moved to another bale changes nothing. A return or an
 * undo lists what it brought back on ITS request (`cameBack`, each than with the
 * stamp of the write that put it back and, `from`, the buyer it came back from).
 *
 * So two questions have one exact answer: who sold a row (`soldBy` of
 * {@link read}), and where the goods of a sale are now ({@link whereabouts}).
 * A sale approved before this record existed has none: services/saleRestart and
 * services/chargedRate read those as before.
 *
 * Pure: no reads, no writes.
 */

const { instantOf } = require('./baleRenumber')._internals;
const { uidOf } = require('../utils/rowId');
const { str, num, norm } = require('../utils/text');

/** The name a than goes by; '' for a row without an id of its own. */
const nameOf = ({ baleUid, thanNo }) => (uidOf(baleUid) ? `${uidOf(baleUid)}#${num(thanNo)}` : '');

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
    return [design, rate, rows.map((r) => [nameOf(r), num(r.yards), ...(num(r.pricePerYard) === rate ? [] : [num(r.pricePerYard)])])];
  });
  return { at, to: str(customer), goods };
}

/** Every than of a sale's record: `{ item, name, yards, design, rate, cell }` (`item`: its position in the request's list). */
const thansOf = (sold) => ((sold && sold.goods) || []).flatMap((g, item) => (g
  ? g[2].map(([name, yards, cell = g[1]]) => ({ item, name, yards, design: g[0], rate: g[1], cell })) : []));

/**
 * The requests' own records, read once.
 * @param {Array<object>} queue every request, whatever its status
 * @returns {{soldBy:(row:object)=>({id:string, action:string, status:string, at:number, rate:number|null, cell:number|null}|null), cameBack:(name:string, requestId:string)=>boolean}}
 *   `soldBy` — the sale that sold this row: the one whose stamp it carries, else
 *   the last that lists it, while the row is still sold to that customer. Null
 *   when no record lists it, or the than came back from that sale.
 *   `cameBack` — did a return or an undo bring this than back from this sale?
 */
function read(queue) {
  const requests = queue || [];
  const sales = new Map(); // than → the sales that list it, the last one first
  for (const r of requests) {
    const { action, sold } = r.actionJSON || {};
    for (const t of thansOf(sold)) {
      const hit = { id: String(r.requestId), action, status: norm(r.status), at: instantOf(sold.at), to: norm(sold.to), rate: t.rate, cell: t.cell, back: false };
      sales.set(t.name, [...(sales.get(t.name) || []), hit].sort((a, b) => b.at - a.at));
    }
  }
  const salesOf = (name) => sales.get(name) || [];
  for (const r of requests) {
    for (const x of (r.actionJSON || {}).cameBack || []) {
      // It came back from the sale that had it then: the last listed one before, unless
      // the entry names another buyer (a sale without a list had sold it in between).
      const from = salesOf(nameOf(x)).find((s) => s.at < instantOf(x.at));
      if (from && (!x.from || norm(x.from) === from.to)) from.back = true;
    }
  }
  const soldBy = (row) => {
    if (norm(row.status) !== 'sold') return null;
    const written = instantOf(row.updatedAt);
    const hits = salesOf(nameOf(row));
    const hit = hits.find((h) => h.at === written) || hits.find((h) => h.to === norm(row.soldTo));
    return hit && !hit.back ? hit : null;
  };
  return { soldBy, cameBack: (name, requestId) => salesOf(name).some((s) => s.id === String(requestId) && s.back) };
}

/**
 * Can the sheet be SHOWING this figure as that one? A cell reads as it is
 * displayed, so possibly rounded; whoever asks then reads the cell as it is stored
 * (`stored`, inventoryRepository.ratesAsStored) before a figure is called another one.
 */
const mayShow = (shown, figure) => shown !== figure && Math.abs(shown - figure) <= 0.5 * 10 ** -(String(shown).split('.')[1] || '').length + 1e-9;

/**
 * The rate a than is credited at: the one its sale charged. Null = the row's own
 * cell: somebody put another figure there by hand (nothing the bot writes puts
 * another rate on a sold row).
 * @param {object} row the stock row
 * @param {{rate:number|null, cell:number|null}} sale what its sale charged, and what it wrote on the row
 * @param {number} [stored] the cell as stored, where it may only be shown rounded
 */
const chargedFor = (row, { rate, cell }, stored) => ((stored === undefined ? num(row.pricePerYard) : stored) === cell ? rate : null);

/**
 * Where the goods of a sale's record are now, one entry a than ({@link thansOf}
 * with its stock `row`):
 *   back  a return or an undo brought it back from this sale: it was credited,
 *         whatever its row says now;
 *   here  still sold to its customer;
 *   gone  put back on the shelf with no credit (a restart that could not sell it
 *         again, a cell changed by hand), or another sale's since: this one has
 *         not got it;
 *   lost  no row carries its id any more (the sheet was changed by hand).
 * @param {string} requestId
 * @param {object} sold the request's record
 * @param {Array<object>} inventory every stock row
 * @param {{records:ReturnType<typeof read>, isHis:(row:object)=>boolean}} by
 *   `isHis`: is the row sold to the customer the record names, under any of his spellings?
 * @returns {Array<{item:number, name:string, yards:number, design:string, at:number, rate:number|null, cell:number|null, row:object|null, state:'back'|'here'|'gone'|'lost'}>}
 */
function whereabouts(requestId, sold, inventory, { records, isHis }) {
  const at = instantOf(sold.at);
  const byName = new Map(inventory.map((row) => [nameOf(row), row]));
  return thansOf(sold).map((t) => {
    const row = byName.get(t.name) || null;
    const seller = row && records.soldBy(row);
    const here = row && norm(row.status) === 'sold' && isHis(row) && (!seller || seller.id === String(requestId));
    const state = (records.cameBack(t.name, requestId) && 'back') || (!row && 'lost') || (here ? 'here' : 'gone');
    return { ...t, at, row, state };
  });
}

module.exports = { recordOf, thansOf, read, chargedFor, mayShow, whereabouts };
