'use strict';

/**
 * chargedRate — RET-9 (owner, 29-Dec-2026): goods that come back are credited
 * at the rate their own sale charged.
 *
 * Until then a return read the rate cell of the stock row (Inventory column
 * J). A sale writes its rate there, but a later sale of another than of the
 * same bale, and every price update, wrote over it: a customer charged 1,450
 * was credited 1,600. Since RET-9 nothing writes over the cell of a sold than;
 * the cells written over before that day stay as they are. The approved sale
 * request never changed — it keeps the rates the ledger was debited with
 * (`actionJSON.enrichment.ratePerUnitByDesign`) — so the rate is read there.
 *
 * Which sale sold a than? The row does not name the request, so the sale is
 * found the way the row was sold: an approved sale that was not reverted, of
 * the row's sale day, to the row's buyer (any registered spelling), that names
 * this than — by the row's own `bale_uid`, else by store, number and than,
 * with a corrected bale number followed. No sale found, or no telling between
 * two: the cell stands, as before.
 *
 * Read-only. A read that fails THROWS: a credit is never worked out from half
 * the records. The caller stops before anything moves and says so.
 */

const { SALE_ACTIONS, dayOf, itemsOf, revertedSaleIds, spellingsOf } = require('./saleRestart');
const baleRenumber = require('./baleRenumber');
const { normDay } = require('../utils/dates');
const { str, norm } = require('../utils/text');

/** A stock row's own id. `BAL-LEGACY-<row>` is the sheet position of a row that has none. */
function uidOf(v) {
  const u = str(v);
  return u.startsWith('BAL-LEGACY-') ? '' : u;
}

/**
 * The enrichment a sale was executed with, or null: a request can also hold
 * the door's placeholder (a rate of 0, no unit), which charged nobody.
 */
function chargedWith(aj) {
  const e = aj && aj.enrichment;
  const rates = e && e.ratePerUnitByDesign;
  if (!rates || typeof rates !== 'object' || !Object.keys(rates).length) return null;
  if (e.unit) return norm(e.unit) === 'yard' ? e : null;
  return Object.values(rates).some((v) => Number(v) > 0) ? e : null;
}

/**
 * The rate per yard one approved sale charged for one of its thans, worked out
 * by the function that priced its ledger debit. The design the goods were SOLD
 * under decides: ✏️ Edit Bale may have corrected the row's design since.
 *
 * @param {object} aj   the sale request
 * @param {object|null} item its item that names the than, when known
 * @param {object} row  the stock row
 * @returns {number|null} 0 = the sale charged nothing for it; null = the
 *          request does not say (the caller keeps the row's cell)
 */
function rateOnSale(aj, item, row) {
  const enrichment = chargedWith(aj);
  if (!enrichment) return null;
  const { getPricePerYard } = require('./inventoryService')._internals;
  const soldAs = str(item && item.design) || (aj.action === 'sale_bundle' ? '' : str(aj.design));
  if (soldAs) return getPricePerYard(enrichment, soldAs);
  // A whole-bale item of a bundle names no design: the request's own lists do.
  const today = str(row && row.design);
  const names = (map) => Object.keys(map || {}).some((k) => norm(k) === norm(today));
  if (today && (names(enrichment.ratePerUnitByDesign) || names(aj.yardsByDesign))) return getPricePerYard(enrichment, today);
  const rates = [...new Set(Object.values(enrichment.ratePerUnitByDesign).map((v) => Number(v) || 0))];
  return rates.length === 1 ? rates[0] : null;
}

/** The day the executor wrote into SoldDate: the sale's own, else the Lagos day it ran on (the day before for "yesterday"). */
function soldDayOf(aj, at) {
  const own = dayOf(aj.salesDate);
  if (own) return own;
  const ran = normDay(at);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ran)) return '';
  if (norm(aj.salesDate) !== 'yesterday') return ran;
  return new Date(Date.parse(`${ran}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

/** Every bale number a correction on record ever replaced or gave (✏️ Edit Bale). */
function correctedNumbers(moves) {
  const { numKey } = baleRenumber._internals;
  const out = new Set();
  for (const m of moves) {
    if (!baleRenumber.isRenumber(m) && !baleRenumber.isSaleMove(m)) continue;
    const was = baleRenumber.parseRef(m.ref);
    for (const n of [m.baleNo, was && was.from]) if (str(n)) out.add(numKey(n));
  }
  return out;
}

/**
 * The standing sales of these days, filed by what a stock row can be looked up
 * by: `<day>|uid|<bale_uid>|<than>` and `<day>|no|<bale number today>`.
 */
async function fileSales(days, resolved, moves) {
  const reverted = revertedSaleIds(resolved);
  const corrected = correctedNumbers(moves);
  const filed = new Map();
  const file = (key, hit) => { if (!filed.has(key)) filed.set(key, []); filed.get(key).push(hit); };
  for (const r of resolved) {
    const aj = r.actionJSON || {};
    if (norm(r.status) !== 'approved' || !SALE_ACTIONS.includes(aj.action) || reverted.has(String(r.requestId))) continue;
    const at = r.resolvedAt || r.createdAt;
    const day = soldDayOf(aj, at);
    if (!days.has(day) || !chargedWith(aj)) continue;
    for (const item of itemsOf(aj)) {
      const hit = {
        aj, item, at: Date.parse(at), warehouse: str(item.warehouse) || str(aj.warehouse),
        uid: item.type === 'than' ? uidOf(item.baleUid) : '',
      };
      if (hit.uid) file(`${day}|uid|${hit.uid}|${Number(item.thanNo)}`, hit);
      let number = str(item.packageNo);
      if (corrected.has(baleRenumber._internals.numKey(number))) {
        const now = baleRenumber.locate(moves, item, {
          warehouse: hit.warehouse, customer: aj.customer, customerNames: [...await spellingsOf(aj.customer)], salesDate: aj.salesDate, at,
        });
        number = now.ambiguous ? '' : now.baleNo;
      }
      if (number) file(`${day}|no|${norm(number)}`, hit);
    }
  }
  return filed;
}

/** Did a bale of one of these numbers come back onto a shelf between two moments? */
function cameBack(moves, numbers, from, to) {
  return moves.some((m) => {
    const t = Date.parse(m.timestamp);
    return t > from && t < to && numbers.has(norm(m.baleNo)) && /^available\b/i.test(str(m.toState));
  });
}

/**
 * The rate among the sales that name a row. Several approved requests can
 * name one than (a sale sent twice): a sold than cannot be sold again, so the
 * first approval sold it. Unless the bale came back in between (or the order
 * cannot be read): then the than may be the later sale's, and nothing is guessed.
 * @returns {number|null}
 */
function rateAmong(hits, row, moves) {
  const rated = hits.map((h) => ({ at: h.at, number: norm(h.item.packageNo), rate: rateOnSale(h.aj, h.item, row) }))
    .sort((a, b) => a.at - b.at);
  if (!rated.length || rated.some((h) => h.rate === null)) return null;
  if (rated.every((h) => h.rate === rated[0].rate)) return rated[0].rate;
  if (rated.some((h) => Number.isNaN(h.at))) return null;
  const numbers = new Set([norm(row.packageNo), ...rated.map((h) => h.number)]);
  return cameBack(moves, numbers, rated[0].at, rated[rated.length - 1].at) ? null : rated[0].rate;
}

/**
 * Stock rows with every sold than at the rate its own sale charged.
 *
 * @param {Array<object>} rows parsed Inventory rows, read while the goods are
 *        still sold (a return blanks the buyer and the day)
 * @returns {Promise<Array<object>>} the same rows in the same order; one whose
 *          rate differs comes back as a COPY (the input is the shared cache)
 */
async function atChargedRates(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const dayOfRow = (r) => (r && norm(r.status) === 'sold' && str(r.soldTo) ? dayOf(r.soldDate) : '');
  const days = new Set(list.map(dayOfRow).filter(Boolean));
  if (!days.size) return list;
  const resolved = await require('../repositories/approvalQueueRepository').getResolved();
  const moves = await require('../repositories/baleMovementsRepository').getAllStrict();
  const filed = await fileSales(days, resolved, moves);
  const spellings = new Map();
  const toBuyer = async (row, hits) => {
    const buyer = norm(row.soldTo);
    const out = [];
    for (const h of hits) {
      if (norm(h.aj.customer) !== buyer) {
        if (!spellings.has(buyer)) spellings.set(buyer, await spellingsOf(row.soldTo));
        if (!spellings.get(buyer).has(norm(h.aj.customer))) continue;
      }
      out.push(h);
    }
    return out;
  };
  const priced = [];
  for (const row of list) {
    const day = dayOfRow(row);
    let rate = null;
    if (day) {
      const uid = uidOf(row.baleUid);
      const byUid = (uid && filed.get(`${day}|uid|${uid}|${Number(row.thanNo)}`)) || [];
      const byNumber = (filed.get(`${day}|no|${norm(row.packageNo)}`) || []).filter((h) => !(h.uid && uid) // two ids: equal ones are in byUid, others name another row
        && (h.item.type !== 'than' || Number(h.item.thanNo) === Number(row.thanNo))
        && (!h.warehouse || norm(h.warehouse) === norm(row.warehouse))
        && !(Date.parse(row.addedAt) > h.at)); // the row came into stock after that sale
      rate = rateAmong(await toBuyer(row, [...byUid, ...byNumber]), row, moves);
    }
    priced.push(rate === null || rate === row.pricePerYard ? row : { ...row, pricePerYard: rate });
  }
  return priced;
}

module.exports = { atChargedRates, rateOnSale };
