'use strict';

/**
 * chargedRate — RET-9 (owner, 29-Dec-2026): goods that come back are credited
 * at the rate their own sale charged.
 *
 * SALES APPROVED SINCE THEN — the sale says on its own request which thans it
 * sold and at what rate (`actionJSON.sold`, services/saleGoods): that is the
 * rate. It is on the stock row as well (Inventory column J), where no other sale
 * and no price update writes over it; a cell that holds something else was
 * changed by hand, and stands.
 *
 * OLDER SALES — a later sale of another than of the same bale, and every price
 * update, wrote over the cell: a customer charged 1,450 was credited 1,600.
 * The sale request never changed. It keeps the rates the ledger was debited
 * with, one a design (`actionJSON.enrichment.ratePerUnitByDesign`), and the
 * rate is read there:
 *
 *   which sale     one to the row's buyer (any registered spelling) on the
 *                  row's sale day that names this than: by the row's own
 *                  `bale_uid`, else by number and than. Not one whose than came
 *                  back since (an approved return or undo, an admin's typed
 *                  un-sell): it was sold again;
 *   did it sell it a sale writes a line in the bale history for every bale it
 *                  sells, moments before its request is closed: a line belongs
 *                  to the first sale closed after it. Where the bale has lines
 *                  for that buyer and day, a request with none of its own only
 *                  NAMED the than (another had sold it), and one whose line
 *                  counts every than it named of the bale sold them all;
 *   which rate     the one of the design on that line. ✏️ Edit Bale may have
 *                  corrected the bale's design while the sale waited, or since;
 *   is it needed   the cell gives way only when its row was written again
 *                  after that sale was closed (every sale and price update
 *                  that wrote over a rate stamped the row), or when another
 *                  sale of the bale ran before it was. A rate put right by
 *                  hand leaves the stamp as it was, and stands.
 *
 * No sale found, or no telling between two: the cell stands, as before.
 *
 * The same look-up says WHICH sale sold a than (`sellersOf`): undoing a sale
 * leaves another sale's goods where they are.
 *
 * Read-only. A read that fails THROWS: a credit is never worked out from half
 * the records. The caller stops before anything moves and says so.
 */

const { SALE_ACTIONS, dayOf, itemsOf, spellingsOf } = require('./saleRestart');
const saleGoods = require('./saleGoods');
const baleRenumber = require('./baleRenumber');
const { normDay } = require('../utils/dates');
const { uidOf } = require('../utils/rowId');
const { str, num, upper, norm } = require('../utils/text');

const { numKey, instantOf, SALE_RUN_WINDOW_MS } = baleRenumber._internals;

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

/** The day the executor wrote into SoldDate: the sale's own, else the Lagos day it ran on (the day before for "yesterday"). */
function soldDayOf(aj, at) {
  const own = dayOf(aj.salesDate);
  if (own) return own;
  const ran = normDay(at);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ran)) return '';
  if (norm(aj.salesDate) !== 'yesterday') return ran;
  return new Date(Date.parse(`${ran}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

/** The history's `sale` lines by bale number, each as written at the time. */
function saleLines(moves) {
  const out = new Map();
  for (const m of moves || []) {
    if (norm(m.kind) !== 'sale') continue;
    const k = numKey(m.baleNo);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(m);
  }
  return out;
}

/** The store a history line leaves the goods in: its state reads `sold @ Lagos`. */
const storeOf = (m) => str(str(m.toState).split('@')[1]);

/**
 * The lines of an item's bale number for this sale's buyer and day (`all`),
 * and those this sale can have written (`own`): in the item's store, moments
 * before the request was closed.
 */
function linesOf(byNumber, aj, item, at) {
  const store = norm(item && item.warehouse) || norm(aj.warehouse);
  const day = soldDayOf(aj, at);
  const closed = instantOf(at);
  const all = (byNumber.get(numKey(item && item.packageNo)) || [])
    .filter((m) => norm(m.ref) === norm(aj.customer) && dayOf(m.movedOn) === day);
  const own = all.filter((m) => {
    const before = closed - instantOf(m.timestamp);
    return before >= 0 && before <= SALE_RUN_WINDOW_MS && (!store || norm(storeOf(m)) === store);
  });
  return { all, own };
}

/** Of the lines a sale wrote for a number, those of the bale a than item names: two bales can carry one number. */
function ofItem(lines, item) {
  const named = item && item.type === 'than' ? lines.filter((m) => norm(m.design) === norm(item.design)) : [];
  return named.length ? named : lines;
}

/** Can a history line be about the bale this row sits in? One number may sit on bales of two containers. */
const sameContainer = (m, row) => !str(m.container) || !str(row && row.arrivalBatch) || norm(m.container) === norm(row.arrivalBatch);

/**
 * The rate per yard one sale charged for one of its thans, worked out by the
 * function that priced its ledger debit.
 *
 * @param {{aj:object, item?:object|null, lines?:Array<object>}} sale the request,
 *        its item that names the than, the history lines it wrote for that bale
 * @param {object} row the stock row
 * @returns {number|null} 0 = the sale charged nothing for it; null = the
 *          records do not say
 */
function rateOnSale({ aj, item, lines = [] }, row) {
  const enrichment = chargedWith(aj);
  if (!enrichment) return null;
  const { getPricePerYard } = require('./inventoryService')._internals;
  if (aj.action !== 'sale_bundle') return getPricePerYard(enrichment, str(aj.design));
  const rates = [...new Set(Object.values(enrichment.ratePerUnitByDesign).map((v) => Number(v) || 0))];
  if (rates.length === 1) return rates[0];
  if (lines.length) {
    // A whole-bale item is debited at the design of the first row it sold.
    const sold = item && item.type === 'than' ? lines.filter((m) => sameContainer(m, row)) : lines.slice(0, 1);
    const designs = new Set(sold.map((m) => str(m.design)));
    const soldAs = designs.size === 1 ? [...designs][0] : '';
    return soldAs ? getPricePerYard(enrichment, soldAs) : null;
  }
  // No line on record: the design the item names, else the row's own, when the request's own lists hold it.
  const design = str(item && item.design) || str(row && row.design);
  const holds = (map) => Object.keys(map || {}).some((k) => str(k) === design);
  return design && (holds(enrichment.ratePerUnitByDesign) || holds(aj.yardsByDesign)) ? getPricePerYard(enrichment, design) : null;
}

/** A return or an undo closed since RET-9 lists the thans it brought back. */
const listsCameBack = (aj) => Array.isArray(aj && aj.cameBack);

/**
 * The sales undone as a whole by an APPROVED `revert_sale_bundle` (the original
 * row keeps status=approved — RATE-1 reads them the same way). One that lists
 * what came back is read than by than instead ({@link returnedThans}): it can
 * have left goods sold.
 * @returns {Map<string, number>} the reverted requests' ids → when the undo was closed
 */
function undoneSales(resolved) {
  return new Map((resolved || [])
    .filter((r) => norm(r.status) === 'approved' && (r.actionJSON || {}).action === 'revert_sale_bundle' && r.actionJSON.saleRefId && !listsCameBack(r.actionJSON))
    .map((r) => [String(r.actionJSON.saleRefId), instantOf(r.resolvedAt || r.createdAt)]));
}

/**
 * The thans approved returns and undos brought back, with the moment that
 * request was closed. `listed`: the request says so itself (one with no id of
 * its own by its container). A return from before RET-9 only NAMES its thans
 * (`thanNo` 0 = the whole bale), and can have left one where it was.
 * @returns {Array<{packageNo:string, thanNo:number, warehouse:string, baleUid:string, at:number, listed:boolean, container?:string}>}
 */
function returnedThans(resolved) {
  const out = [];
  for (const r of resolved || []) {
    const aj = r.actionJSON || {};
    const listed = listsCameBack(aj);
    if (norm(r.status) !== 'approved' || !(listed || /^return_(than|package|thans|bundle)$/.test(aj.action))) continue;
    const thans = aj.action === 'return_thans' ? aj.thanNos || [] : [aj.action === 'return_than' ? aj.thanNo : 0];
    const named = aj.action === 'return_bundle' ? aj.items || [] : thans.map((thanNo) => ({ packageNo: aj.packageNo, thanNo, warehouse: aj.warehouse }));
    const at = instantOf(r.resolvedAt || r.createdAt);
    for (const x of listed ? aj.cameBack : named) if (x) out.push({ packageNo: str(x.packageNo), thanNo: num(x.thanNo), warehouse: str(x.warehouse), baleUid: uidOf(x.baleUid), at: listed ? instantOf(x.at) : at, listed, ...(listed && x.container ? { container: str(x.container) } : {}) });
  }
  return out;
}

/**
 * Did one of those returns bring this than back after `since`? Then the sale
 * that sold it before is not the one that sold it now. A than that came back
 * and reads sold was written again since: one that was not is another bale's of
 * that number, or an older return named it and left it where it was.
 * @param {Array<string>} numbers the numbers the bale went by
 */
function cameBackAfter(since, row, numbers, returned) {
  const uid = uidOf(row.baleUid);
  const no = num(row.thanNo);
  const names = numbers.map(str);
  const written = instantOf(row.updatedAt);
  return (returned || []).some((x) => x.at > since && (x.listed ? !(written <= x.at) : written > x.at)
    && (!x.thanNo || x.thanNo === no)
    && (uid && x.baleUid ? uid === x.baleUid
      : names.includes(x.packageNo) && (!x.warehouse || upper(x.warehouse) === upper(row.warehouse))
        && (!x.container || !str(row.arrivalBatch) || upper(x.container) === upper(row.arrivalBatch))));
}

/**
 * The sales of these days, filed by what a stock row can be looked up by:
 * `<day>|uid|<bale_uid>|<than>` and `<day>|no|<bale number today>`.
 */
function fileSales(days, resolved, { moves, today }) {
  const undone = undoneSales(resolved);
  const byNumber = saleLines(moves);
  const sales = [];
  const writer = new Map(); // history line → the sale it belongs to
  for (const r of resolved) {
    const aj = r.actionJSON || {};
    if (!SALE_ACTIONS.includes(aj.action) || aj.sold) continue; // one that lists its goods has been asked
    // Only the executor saves real rates: a rejected request that holds them had sold and booked its goods first.
    const booked = !!chargedWith(aj);
    const approved = norm(r.status) === 'approved';
    if (!approved && !booked) continue;
    const at = r.resolvedAt || r.createdAt;
    // A sale undone since still wrote its lines: they are not the next sale's.
    const id = String(r.requestId);
    const sale = { id, aj, at, closed: instantOf(at), day: soldDayOf(aj, at), standing: approved && booked, undoneAt: undone.get(id) };
    if (!days.has(sale.day)) continue;
    sale.items = itemsOf(aj).map((item) => ({ item, ...linesOf(byNumber, aj, item, at) }));
    sales.push(sale);
    for (const { own } of sale.items) for (const m of own) if (!writer.has(m) || sale.closed < writer.get(m).closed) writer.set(m, sale);
  }
  const filed = new Map();
  const file = (key, hit) => { if (!filed.has(key)) filed.set(key, []); filed.get(key).push(hit); };
  for (const sale of sales) {
    const { aj, at, day } = sale;
    for (const { item, all, own } of sale.items) {
      const wrote = ofItem(own.filter((m) => writer.get(m) === sale), item);
      if (!wrote.length && (all.length || undone.has(sale.id))) continue; // another request sold it, or nothing says this one had
      const one = wrote.every((m) => norm(m.design) === norm(item.design)); // its line is about one bale of the number
      const named = sale.items.filter(({ item: x }) => numKey(x.packageNo) === numKey(item.packageNo) && (!one || norm(x.design) === norm(item.design)));
      const hit = {
        id: sale.id, undoneAt: sale.undoneAt,
        onRecord: wrote.length > 0 || sale.standing, // its lines, or its rates; an approved sale with neither is asked last
        aj, item, lines: wrote, at: sale.closed, warehouse: str(item.warehouse) || str(aj.warehouse),
        uid: item.type === 'than' ? uidOf(item.baleUid) : '',
        soldAll: item.type === 'than' && wrote.reduce((n, m) => n + (Number(m.thans) || 0), 0) === named.length,
      };
      if (hit.uid) file(`${day}|uid|${hit.uid}|${Number(item.thanNo)}`, hit);
      // The number the bale carries now: a correction since the sale is followed from the line it wrote.
      const written = wrote.length ? wrote : [{ baleNo: item.packageNo, design: item.design, warehouse: hit.warehouse, timestamp: at, forSale: true }];
      const numbers = new Set(written.map((m) => today(m).baleNo)
        .map((no) => norm(numKey(no) === numKey(item.packageNo) ? item.packageNo : no)));
      for (const no of numbers) if (no) file(`${day}|no|${no}`, hit);
    }
  }
  return filed;
}

/** When a sale sold what it names of a bale: its last line there, else the moment it was closed. */
const soldAt = (hit) => (hit.lines.length ? Math.max(...hit.lines.map((m) => instantOf(m.timestamp))) : hit.at);

/** Can the row's cell hold another figure than the rate this sale charged for it? */
function writtenOver(row, hit, rate, { moves }) {
  if (instantOf(row.updatedAt) > hit.at) return true;
  // Two approvals at once: another sale of the bale wrote its own rate on it before this one was closed.
  const [mine] = hit.lines;
  const isBale = (m) => numKey(m.baleNo) === numKey(mine.baleNo) && norm(storeOf(m)) === norm(storeOf(mine));
  if (mine && moves.some((m) => norm(m.kind) === 'sale' && instantOf(m.timestamp) > soldAt(hit) && instantOf(m.timestamp) <= hit.at && isBale(m))) return true;
  // The sale's own doing: a whole-bale item is debited at the design of its first row, and each row got the rate of its own.
  return hit.aj.action === 'sale_bundle' && require('./inventoryService')._internals.getPricePerYard(hit.aj.enrichment, str(row.design)) !== rate;
}

/** Did sold goods of a bale of one of these numbers (then, or today) come back after one sale closed and before the other did? */
function cameBack({ moves, today }, numbers, from, to) {
  return moves.some((m) => {
    if (!['return', 'correction', 'restart'].includes(norm(m.kind))) return false;
    const t = instantOf(m.timestamp);
    return t > from && t <= to && (numbers.has(norm(m.baleNo)) || numbers.has(norm(today(m).baleNo)));
  });
}

/**
 * The sale that sold a row and its rate, among the sales that name it. An
 * empty `id` or a null `rate`: the records do not say (the cell stands). Null:
 * no sale on record names the row.
 *
 * A sale with its own line in the history goes before one without. Several can
 * still name one than (a sale sent twice, a bale sold in two
 * parts). The last one that sold ALL it named of the bale sold this than; a
 * later one only named it, unless goods of the bale came back in between.
 * Nothing is guessed: not then, not when no sale sold all it named, nor when
 * the lines name two designs and that sale does not name this very row (two
 * bales can carry one number).
 * @returns {{id:string, rate:number|null}|null}
 */
function sellerAmong(hits, row, history) {
  const asked = hits.some((h) => h.onRecord) ? hits.filter((h) => h.onRecord) : hits;
  const shown = asked.filter((h) => h.lines.some((m) => sameContainer(m, row)));
  const rated = (shown.length ? shown : asked.filter((h) => !h.lines.length))
    .map((h) => ({ ...h, rate: rateOnSale(h, row) }))
    .sort((a, b) => a.at - b.at);
  if (!rated.length) return null;
  const last = rated[rated.length - 1];
  const same = (key) => rated.every((h) => h[key] === last[key]);
  const told = () => {
    const sale = rated.findLast((h) => h.soldAll);
    if (!sale) return null;
    const designs = new Set(shown.flatMap((h) => h.lines.filter((m) => sameContainer(m, row))).map((m) => norm(m.design)));
    if (designs.size > 1 && !(sale.uid && sale.uid === uidOf(row.baleUid))) return null;
    const numbers = new Set([norm(row.packageNo), ...rated.map((h) => norm(h.item.packageNo))]);
    return sale !== last && cameBack(history, numbers, sale.at, last.at) ? null : sale;
  };
  const sale = same('id') && same('rate') ? last : told();
  const rate = same('rate') ? last.rate : (sale ? sale.rate : null);
  const stands = rate > 0 && rate !== row.pricePerYard && !writtenOver(row, sale || rated[0], rate, history);
  return { id: same('id') ? last.id : (sale ? sale.id : ''), rate: stands ? null : rate };
}

/** The rate cells of these rows as they are stored, where the sheet may only be showing them rounded. */
const storedRates = (rows) => (rows.length ? require('../repositories/inventoryRepository').ratesAsStored(rows.map((r) => r.rowIndex)) : new Map());

/**
 * The sale that sold each of these stock rows and its rate, in their order: the
 * one that says so itself, else `sellerAmong`. Null for a row that is not sold,
 * and, where no sale says so, one that has no buyer or no readable day on it.
 */
async function lookUp(list) {
  if (!list.some((r) => r && norm(r.status) === 'sold')) return list.map(() => null);
  const queue = await require('../repositories/approvalQueueRepository').getAllWithRowIndex();
  const moves = await require('../repositories/baleMovementsRepository').getAllStrict();
  const history = { moves, today: baleRenumber.resolver(moves) };
  const { soldBy } = saleGoods.read(queue);
  const told = list.map((row) => soldBy(row));
  const dayOfRow = (r) => (r && norm(r.status) === 'sold' && str(r.soldTo) ? dayOf(r.soldDate) : '');
  const days = new Set(list.filter((r, i) => !told[i]).map(dayOfRow).filter(Boolean));
  const resolved = queue.filter((r) => norm(r.status) !== 'pending');
  // `/revert_packages` un-sells every sold than of a bale with no request: its line in the history says so.
  const returned = [...returnedThans(resolved), ...moves.filter((m) => norm(m.kind) === 'correction')
    .map((m) => ({ packageNo: str(m.baleNo), thanNo: 0, warehouse: storeOf(m), at: instantOf(m.timestamp) }))];
  const filed = fileSales(days, resolved, history);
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
  const stored = await storedRates(list.filter((row, i) => told[i] && saleGoods.mayShow(num(row.pricePerYard), told[i].cell)));
  const out = [];
  for (const [i, row] of list.entries()) {
    if (told[i]) {
      out.push({ id: told[i].id, rate: saleGoods.chargedFor(row, told[i], stored.get(row.rowIndex)) });
      continue;
    }
    const day = dayOfRow(row);
    const uid = day && uidOf(row.baleUid);
    const byUid = (uid && filed.get(`${day}|uid|${uid}|${Number(row.thanNo)}`)) || [];
    const byNumber = ((day && filed.get(`${day}|no|${norm(row.packageNo)}`)) || []).filter((h) => !(h.uid && uid) // two ids: equal ones are in byUid, others name another row
      && (h.item.type !== 'than' || Number(h.item.thanNo) === Number(row.thanNo))
      && (!h.warehouse || norm(h.warehouse) === norm(row.warehouse))
      && !(instantOf(row.addedAt) > h.at)); // the row came into stock after that sale
    const soldAgain = (h) => instantOf(row.updatedAt) > h.undoneAt || cameBackAfter(soldAt(h), row, [row.packageNo, h.item.packageNo], returned);
    out.push(sellerAmong((await toBuyer(row, [...byUid, ...byNumber])).filter((h) => !soldAgain(h)), row, history));
  }
  return out;
}

/**
 * Stock rows with every sold than at the rate its own sale charged. One the
 * sale charged NOTHING for also carries `chargedNothing`: a bare 0 could as
 * well mean "no rate on record".
 *
 * @param {Array<object>} rows parsed Inventory rows, read while the goods are
 *        still sold (a return blanks the buyer and the day)
 * @returns {Promise<Array<object>>} the same rows in the same order; one that
 *          differs comes back as a COPY (the input is the shared cache)
 */
async function atChargedRates(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const sellers = await lookUp(list);
  return list.map((row, i) => {
    const rate = sellers[i] ? sellers[i].rate : null;
    if (rate === null || (rate > 0 && rate === row.pricePerYard)) return row;
    return { ...row, pricePerYard: rate, ...(rate > 0 ? {} : { chargedNothing: true }) };
  });
}

/**
 * Which sale sold each of these rows: `rowIndex` → `{ id, rate }`, the request
 * ('' when the records name several and do not say which) and its rate (null =
 * the row's own cell). A row no sale on record names has no entry.
 * @param {Array<object>} rows parsed Inventory rows, read while the goods are sold
 * @returns {Promise<Map<number, {id:string, rate:number|null}>>}
 */
async function sellersOf(rows) {
  const sellers = await lookUp(rows);
  return new Map(rows.map((row, i) => [row.rowIndex, sellers[i]]).filter(([, s]) => s));
}

module.exports = { atChargedRates, sellersOf, chargedWith, storedRates, _internals: { rateOnSale, undoneSales, returnedThans, cameBackAfter } };
