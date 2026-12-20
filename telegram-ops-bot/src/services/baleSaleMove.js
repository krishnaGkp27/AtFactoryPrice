'use strict';

/**
 * baleSaleMove — EDB-4 (owner, 20-Dec-2026): a sale entered on the wrong bale.
 *
 *   "I want to change the bail number 6147 to the bail number 6148 since the
 *    bail which was selected to sell was incorrect … make a one-step door for
 *    'sale entered on the wrong bail,' through which I can replace the bail
 *    number exactly. Everything else takes place by itself (internally) with
 *    proper logging."
 *
 * Two bales W and R of one design, shade and container sit in one store.
 * Staff opened the bale LABELLED R and sold from it, but each sale was
 * entered on W. The labels and the packing recorded under each number are
 * right; the SALE facts sit on the wrong number.
 *
 * For every sold than k of W, the Inventory rows W/k and R/k exchange
 * column A (the bale number) and nothing else, in ONE write. The sold rows
 * keep their buyer, sale day, rate and row id, so they now read as R's; the
 * shelf rows of R now read as W's. Two history rows of the kind `salemove`
 * are written: the one for R (`was <W> @ <store>`) is a step that the bale
 * history reader follows ON THE SALE SIDE ONLY (services/baleRenumber), so
 * the sale history of W follows the sales and every other row stays with W.
 *
 * The approval works like the switch's (services/baleSwitch, its model):
 * proof that it already ran first (`witnesses`), then two admins, then both
 * bales as they were sent, then the rule again on fresh reads, then ONE
 * all-or-nothing write that carries the numbers, the history rows, the audit
 * line and the request's own mark together. While the request waits both
 * bales are frozen (baleSwitch.freezeProblem / frozenProblem read both actions).
 *
 * Spec: specs/EDB-4_SALE_ON_WRONG_BALE.md (sections 4, 5, 6, 8, 13).
 */

const crypto = require('crypto');
const logger = require('../utils/logger');
const mutex = require('../utils/asyncMutex');
const shadeWords = require('../utils/shadeWords');
const fmtDate = require('../utils/formatDate');
const { normDay } = require('../utils/dates');
const baleRenumber = require('./baleRenumber');
const baleSwitch = require('./baleSwitch');
const baleEdit = require('./baleEditService');

const sw = baleSwitch._internals;

const ACTION = sw.SALE_MOVE_ACTION; // 'move_bale_sales'
/** The Kind of the two history rows one correction writes. */
const KIND = baleRenumber.SALE_MOVE_KIND; // 'salemove'
const RECEIVE_ACTIONS = new Set(['receive_goods', 'bulk_receive_goods']);
const MAX_REQUEST_CHARS = 40000;

const AGAIN = 'Tap ✅ Approve again in a minute, from 🛂 Approvals.';
/** What the approving admin is told when the move is written but the request could not be closed. */
const AFTER_APPLY_HINT = 'Tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.';
const UNREADABLE_LINE = 'Could not check the sheet, the open requests and the bale history just now.\nTry again in a minute.';
const ASKER_LINE = 'This can only be asked by an admin on the bot\'s own admin list (Railway ADMIN_IDS).';

const str = (v) => String(v == null ? '' : v).trim();
const upper = (v) => str(v).toUpperCase();
const lower = (v) => str(v).toLowerCase();
const numKey = (v) => sw.numKey(v);
const statusOf = (r) => sw.statusOf(r);
const fmtYards = (n) => sw.fmtYards(n);
const byThan = (x, y) => sw.byThan(x, y);
const why = (e) => String((e && e.message) || e || 'no reason given').replace(/\s+/g, ' ').slice(0, 120);
const refuse = (message, extra = {}) => ({ ok: false, message, ...extra });
const no = (code, reason, extra = {}) => ({ code, reason, ...extra });
const thans = (n) => `${n} ${n === 1 ? 'than' : 'thans'}`;
const isSold = (r) => statusOf(r) === 'sold';
/** A row that names a buyer or a sale day, whatever its status says. */
const namesSale = (r) => !!(str(r && r.soldTo) || str(r && r.soldDate));
const rowsOf = (stored) => (stored && Array.isArray(stored.rows) ? stored.rows : []);
const sameDay = (x, y) => normDay(x) === normDay(y);
const sameBuyer = (x, y) => upper(x).replace(/\s+/g, ' ') === upper(y).replace(/\s+/g, ' ');
/** `shade 9`, or `Mixed` for a than with no shade (rule 1f): never "shade Mixed". */
const shadePhrase = (s) => (shadeWords.isNoShade(s) ? shadeWords.MIXED : `shade ${str(s)}`);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/* ── the pairs ───────────────────────────────────────────────────────── */

/**
 * Every sold than k of W with R's than k. Pure.
 * @param {{rows:Array<object>}} a  W, the bale the sales were entered on
 * @param {{rows:Array<object>}} b  R, the bale that takes them
 * @returns {{pairs:Array<{than:number, a:object, b:object}>, missing:number[], dupA:number[], dupB:number[]}}
 *   `missing`: sold than numbers of W that R does not have; `dupA` / `dupB`:
 *   than numbers on two rows of one bale (the first row is paired)
 */
function pairing(a, b) {
  const dups = (rows) => {
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      const k = Number(r.thanNo) || 0;
      if (!k) continue;
      if (seen.has(k) && !out.includes(k)) out.push(k);
      seen.add(k);
    }
    return out.sort((x, y) => x - y);
  };
  const ra = [...rowsOf(a)].sort(byThan);
  const rb = [...rowsOf(b)].sort(byThan);
  const byNo = new Map();
  for (const r of rb) {
    const k = Number(r.thanNo) || 0;
    if (k && !byNo.has(k)) byNo.set(k, r);
  }
  const pairs = [];
  const missing = [];
  const taken = new Set();
  for (const r of ra.filter(isSold)) {
    const k = Number(r.thanNo) || 0;
    if (!k || taken.has(k)) continue;
    taken.add(k);
    const p = byNo.get(k);
    if (p) pairs.push({ than: k, a: r, b: p });
    else missing.push(k);
  }
  return { pairs, missing, dupA: dups(ra), dupB: dups(rb) };
}

/**
 * Do the sold thans of `a` pair with thans of `b` that are recorded alike:
 * each than numbered and listed once, each sold than with the same than
 * number, shade and length in `b`? Pure. (The rule's own check 5, without
 * its sentences: the door asks it before it points the other way round.)
 * @param {{rows:Array<object>}} a  the bale that holds the sales
 * @param {{rows:Array<object>}} b  the bale that would take them
 * @returns {boolean}
 */
function pairsAlike(a, b) {
  if ([a, b].some((x) => rowsOf(x).some((r) => !(Number(r.thanNo) > 0)))) return false;
  const pg = pairing(a, b);
  if (pg.dupA.length || pg.dupB.length || pg.missing.length || !pg.pairs.length) return false;
  return pg.pairs.every((p) => shadeWords.sameShade(p.a.shade, p.b.shade)
    && (Number(p.a.yards) || 0) === (Number(p.b.yards) || 0));
}

/* ── the rule ────────────────────────────────────────────────────────── */

/** Two sentences about an open transfer that names a bale (the switch's three cases). */
function transferReason(t, label, now) {
  const pd = t.actionJSON.pendingDispatch;
  const direct = !!(pd && pd.direct);
  const at = direct ? Date.parse(String(pd.submittedAt || '')) : NaN;
  const running = direct && Number.isFinite(at) && (now - at) < sw.DISPATCH_GRACE_MS;
  const ref = sw.refOf(t);
  if (running) return `Not possible yet: ${ref} is being dispatched right now and names bale ${label}.\nTry again in a few minutes.`;
  if (direct) return `Not possible yet: ${ref} is open and names bale ${label}: its dispatch was started and did not finish.\n🩺 Data Health says what to do with that transfer.`;
  return `Not possible yet: ${ref} is open and names bale ${label}.\nDo it after the transfer is closed.`;
}

/**
 * THE RULE (spec section 4; section 13 stands): may the sales on W be moved
 * to R? Pure: the caller reads the sheet, the waiting requests and the bale
 * history. Null when they may, else the FIRST reason `{code, reason}`:
 * `reason` is the whole text for the admin, two short sentences on two
 * lines. `wait` marks a reason that passes by itself (a load to receive, a
 * request to decide).
 *
 * @param {object} p
 * @param {{label:string, rows:Array<object>}} p.a  W, the bale the sales were entered on
 * @param {{label:string, rows:Array<object>}} p.b  R, the bale that takes them
 * @param {Array<object>} p.pending  approvalQueueRepository.getAllPending()
 * @param {Array<object>} p.moves    baleMovementsRepository.getAllStrict()
 * @param {Array<object>} [p.all]    every Inventory row (another bale of R's number explains a sale)
 * @param {string} [p.selfRequestId] the correction's own request, at approval
 * @param {number} [p.now]           the clock, for a dispatch in progress
 * @returns {null|{code:string, reason:string, wait?:boolean, requestId?:string}}
 */
function ruleProblem({ a, b, pending, moves, all, selfRequestId, now = Date.now() } = {}) {
  if (!a || !b || !rowsOf(a).length || !rowsOf(b).length) {
    return no('absent', 'One of the two bales is not on the sheet.\nOpen ✏️ Edit Bale again.');
  }
  const W = str(a.label);
  const R = str(b.label);
  if (numKey(W) === numKey(R)) return no('same_number', `${W} is the number this bale has now.\nType the number of the other bale.`);
  const ra = rowsOf(a);
  const rb = rowsOf(b);
  const both = [a, b];

  // 1 · nothing of either is on the road.
  for (const x of both) {
    if (rowsOf(x).some((r) => statusOf(r) === 'in_transit')) {
      const t = sw.transferNaming(pending, x, selfRequestId);
      return no('transit', `Not possible yet: bale ${x.label} is on the road${t ? ` (${sw.refOf(t)})` : ''}.\nDo it after the transfer is received.`,
        { wait: true, requestId: t ? t.requestId : undefined });
    }
  }

  // 2 · W has a sale to move; every other than of it is on the shelf.
  const oddA = ra.find((r) => statusOf(r) !== 'sold' && statusOf(r) !== 'available');
  if (oddA) return no('status', `A than of ${W} is ${statusOf(oddA).replace(/_/g, ' ')}.\nEvery than must be sold or on the shelf.`);
  if (!ra.some(isSold)) return no('nothing_sold', `Nothing of ${W} was sold.\nThis door moves sales that are on record under ${W}.`);
  const half = [...ra].sort(byThan).find((r) => !isSold(r) && namesSale(r));
  if (half) return no('half', `Than ${Number(half.thanNo) || '?'} of ${W} is on the shelf but still names a buyer.\nCorrect that row first.`);

  // 3 · R is whole on the shelf (the owner's condition).
  const R_FIRST = `${R} must be whole on the shelf with nothing ever sold from it.`;
  if (rb.some((r) => isSold(r) || namesSale(r))) return no('r_sold', `${R_FIRST}\nA than of ${R} is sold.`);
  const oddB = rb.find((r) => statusOf(r) !== 'available');
  if (oddB) return no('r_sold', `${R_FIRST}\nA than of ${R} is ${statusOf(oddB).replace(/_/g, ' ')}.`);

  // 4 · the two bales are recorded alike: one store (the sold rows' cell
  // included). A row that names NO store is refused: the request, its
  // history link and the store's notice all go by the store.
  const ONE_STORE = 'Both bales must be wholly in one store.';
  for (const x of both) {
    if (rowsOf(x).some((r) => !str(r.warehouse))) return no('no_store', `${x.label} has a than with no store on record.\nFill in its store in the sheet first.`);
  }
  for (const x of both) {
    const st = sw.storesOf(rowsOf(x));
    if (st.length > 1) return no('stores', `${x.label} has thans in two stores (${st.join(', ')}).\n${ONE_STORE}`);
  }
  const sa = sw.storesOf(ra)[0] || '';
  const sb = sw.storesOf(rb)[0] || '';
  if (upper(sa) !== upper(sb)) return no('stores', `${W} is at ${sa || 'no store'} and ${R} at ${sb || 'no store'}.\n${ONE_STORE}`);

  // … one design …
  const da = sw.distinct(ra.map((r) => r.design));
  const db = sw.distinct(rb.map((r) => r.design));
  if (da.length !== 1 || db.length !== 1 || upper(da[0]) !== upper(db[0])) {
    return no('designs', `${W} is design ${da.map((d) => d || 'none').join(' and ')} and ${R} design ${db.map((d) => d || 'none').join(' and ')}.\nBoth bales must be one design.`);
  }

  // … one container, never an empty one (a history row with no container
  // cannot be told from another bale's), and one receipt.
  const ONE_LOAD = 'Both bales must be from one container and one receipt.';
  for (const x of both) {
    if (rowsOf(x).some((r) => !str(r.arrivalBatch))) return no('no_container', `${x.label} has no container on record.\nSet the container first.`);
  }
  const ca = sw.distinct(ra.map((r) => r.arrivalBatch));
  const cb = sw.distinct(rb.map((r) => r.arrivalBatch));
  if (ca.length !== 1 || cb.length !== 1 || upper(ca[0]) !== upper(cb[0])) {
    return no('containers', `${W} is from ${ca.join(' and ')} and ${R} from ${cb.join(' and ')}.\n${ONE_LOAD}`);
  }
  // A row that names no receipt is placed by its received date (the switch's own test).
  const pair = [...ra, ...rb];
  const named = sw.distinct(pair.map((r) => r.grnId)).filter(Boolean);
  const datesNamed = new Set(pair.filter((r) => str(r.grnId)).map((r) => str(r.dateReceived)));
  const datesBlank = sw.distinct(pair.filter((r) => !str(r.grnId)).map((r) => r.dateReceived));
  if (named.length > 1 || (named.length ? datesBlank.some((d) => !datesNamed.has(str(d))) : datesBlank.length !== 1)) {
    return no('receipts', `${W} and ${R} came in on two receipts.\n${ONE_LOAD}`);
  }

  // … one indent and one CS number, over every row of both.
  const indents = sw.distinct(pair.map((r) => r.indent));
  if (indents.length > 1) {
    return no('indents', `${W} and ${R} have different indents (${indents.map((v) => v || 'none').join(', ')}).\nCorrect the indent in ✏️ Edit Bale first.`);
  }
  const cs = sw.distinct(pair.map((r) => r.csNo));
  if (cs.length > 1) {
    return no('cs', `${W} and ${R} have different CS numbers (${cs.map((v) => v || 'none').join(', ')}).\nMake them the same in the sheet first.`);
  }

  // 5 · each than once, each sold than with its partner: same number, shade, length.
  const pg = pairing(a, b);
  for (const [x, dup] of [[a, pg.dupA], [b, pg.dupB]]) {
    if (rowsOf(x).some((r) => !(Number(r.thanNo) > 0))) return no('than_numbers', `${x.label} has a than with no number.\nThis door needs each than numbered.`);
    if (dup.length) return no('than_numbers', `${x.label} lists than ${dup[0]} twice.\nThis door needs each than once.`);
  }
  if (pg.missing.length) {
    const k = pg.missing[0];
    return no('unpaired', `${W}/${k} was sold and ${R} has no than ${k}.\nEach sold than needs the same than number in ${R}.`);
  }
  for (const p of pg.pairs) {
    if (!shadeWords.sameShade(p.a.shade, p.b.shade)) {
      return no('shade', `${W}/${p.than} is ${shadePhrase(p.a.shade)} and ${R}/${p.than} is ${shadePhrase(p.b.shade)}.\nThe thans must be the same shade.`);
    }
  }
  for (const p of pg.pairs) {
    if ((Number(p.a.yards) || 0) !== (Number(p.b.yards) || 0)) {
      return no('yards', `${W}/${p.than} was sold as ${fmtYards(p.a.yards)} yd and ${R}/${p.than} is ${fmtYards(p.b.yards)} yd.\nThe thans must be the same length.`);
    }
  }

  // 6 · R was never sold from ON RECORD, as the history reads today (the
  // sale side follows an earlier correction of this door).
  const own = new Set(pair.map((r) => String(r.rowIndex)));
  const rec = sw.soldOnRecord(b, {
    moves, current: baleRenumber.resolver(moves || []), all, own, twoDesigns: false, partnerDesign: da[0],
  });
  if (rec) {
    return no('r_sold_on_record', `${R_FIRST}\nA sale of ${R} is on record${rec.design ? ` (under design ${rec.design})` : ''}.`);
  }

  // 6b · every sale on record under W names this store. The history link
  // is written for the store and never guesses a row into it: a sale row
  // with no store, or with another one, would keep reading as W's while
  // the sheet says R (the customer's supply would then be listed twice).
  const stray = strayStoreSale({ moves, W, design: da[0], container: ca[0], store: sa });
  if (stray) {
    return no('history_store', `${stray.store
      ? `A sale of ${W} is written in the bale history at ${stray.store}, not at ${sa}.`
      : `A sale of ${W} is written in the bale history with no store.`}\nIts history cannot follow the sales: tell the developer.`);
  }

  // 7 · nothing else in flight: an open transfer, then any other waiting request.
  for (const x of both) {
    const t = sw.transferNaming(pending, x, selfRequestId);
    if (t) return no('transfer', transferReason(t, x.label, now), { wait: true, requestId: t.requestId });
  }
  for (const x of both) {
    const p = sw.requestNaming(pending, x, selfRequestId);
    if (p) return no('open_request', `Not possible yet: ${sw.refOf(p)} is waiting and names bale ${x.label}.\nDecide it first.`, { wait: true, requestId: p.requestId });
  }
  return null;
}

/**
 * A sale-side history row (sale, return, correction, restart) that reads as
 * W's today and does not name the pair's store: none (`store: ''`) or
 * another one. Null when every such row names it. A row written with an
 * empty container counts as W's when its design and number are W's.
 */
const storeIn = (state) => { const i = str(state).indexOf('@'); return i >= 0 ? str(state).slice(i + 1).trim() : ''; };
function strayStoreSale({ moves, W, design, container, store }) {
  const list = moves || [];
  if (!list.length) return null;
  const current = baleRenumber.resolver(list);
  const storesOfRow = baleRenumber._internals.storesOfRow;
  const want = upper(store);
  for (const m of list) {
    if (!m || !baleRenumber.SALE_FAMILY.has(lower(m.kind))) continue;
    const id = current(m);
    if (upper(id.design) !== upper(design) || numKey(id.baleNo) !== numKey(W)) continue;
    if (str(id.container) && upper(id.container) !== upper(container)) continue;
    const at = storesOfRow(m);
    if (!at.length) return { store: '' };
    if (at.includes(want)) continue;
    // A row with NO container that names another store cannot be told to be
    // this bale's (the same number lives in other containers), and the link,
    // written for this store, never reaches it: it reads as it did before.
    // Not so when that store is THIS store written another way (case, spaces):
    // then it is most likely this bale's own old sale, and it is refused.
    const squash = (v) => upper(v).replace(/\s+/g, ' ').trim();
    if (!str(id.container) && !at.some((x) => squash(x) === squash(want))) continue;
    return { store: storeIn(m.fromState) || storeIn(m.toState) || str(m.warehouse) };
  }
  return null;
}

/* ── the door ────────────────────────────────────────────────────────── */

/**
 * The rows of a bale with what can CHANGE put aside, for the other-way-round
 * hint: a than on the road read as on the shelf, and every row that can MOVE
 * and names a store read in `store`. A sold row never moves: it keeps the
 * store it has (sold thans in two stores can never be corrected). A blank
 * store stays blank: that needs the sheet.
 */
const settled = (bale, store) => ({
  label: bale.label,
  rows: bale.rows.map((r) => ({
    ...r,
    status: statusOf(r) === 'in_transit' ? 'available' : r.status,
    warehouse: str(r.warehouse) && !isSold(r) ? store : r.warehouse,
  })),
});

/**
 * The door's question (spec section 13): the switch refused the typed pair
 * (a than was sold, or the typed bale has nothing on the shelf). Is it a
 * sale entered on the wrong bale? Same parameters as baleSwitch.judge.
 *
 * @param {object} p
 * @param {Array<object>} p.all      inventoryRepository.getAll(true)
 * @param {Array<object>} p.pending  approvalQueueRepository.getAllPending()
 * @param {string} p.typed           the typed number (normalised)
 * @param {{packageNo:string, warehouse:string, baleKey:string}} p.self the bale on the card (W)
 * @param {() => Promise<Array<object>>} [p.loadMoves] default: the strict history read
 * @param {string|number} [p.askerId] the person at the door; when given, they must be able to ask
 * @returns {Promise<{ok:true, a:{label:string, rows:Array<object>}, b:{label:string, rows:Array<object>}, pairs:Array<object>}
 *   | {ok:false, code:string, line?:string}>} no `line` with code `not_this_door`:
 *   the flow then shows the switch's own sentence
 */
async function judge({ all, pending, typed, self, loadMoves, askerId } = {}) {
  const notThisDoor = { ok: false, code: 'not_this_door' };
  if (askerId !== undefined && !sw.onAdminList(askerId)) return { ok: false, code: 'asker', line: ASKER_LINE };
  if (!self) return notThisDoor;
  const mine = baleSwitch.baleFor(all, self.packageNo, { warehouse: self.warehouse, baleKey: self.baleKey });
  if (!mine.ok) return notThisDoor;
  const W = mine.label;
  const wSold = mine.rows.some(isSold);
  // `other` and `rows`: the bale that holds the sales, as it was judged (its
  // stored number and its rows), so the door opens THAT bale, not another
  // bale that carries the same number in another store or container.
  const reverse = (n, rows) => ({
    ok: false, code: 'reverse', other: n, rows: (rows || []).map((r) => r.rowIndex),
    line: `Nothing of ${W} was sold.\nThe sold thans are on ${n}: type ${n} to ${W}.`,
  });

  // The bale history, read once and only when a branch needs it.
  let history;
  const loadHistory = () => {
    if (!history) history = (loadMoves || (() => require('../repositories/baleMovementsRepository').getAllStrict()))();
    return history;
  };
  /**
   * Typed the other way round: `other` holds the sales, the open bale would
   * take them. The line is said only when that pair could be corrected: the
   * sold thans pair (same number, shade, length), and the WHOLE rule passes
   * on the reversed pair, with the history, once what can change is put
   * aside (goods on the road, a waiting request or open transfer, the
   * store). The rule names only its first reason, so those are taken out of
   * what it reads: a reason that passes with time must not hide one that
   * never will (two receipts, a sale on record). Else the switch answers, as
   * before this door existed.
   */
  const otherWay = async (other) => {
    const open = { label: W, rows: mine.rows };
    if (!pairsAlike(other, open)) return notThisDoor;
    let moves;
    try { moves = await loadHistory(); } catch (e) {
      logger.warn(`baleSaleMove.judge: history read failed — ${e.message}`);
      return { ok: false, code: 'unreadable', line: UNREADABLE_LINE };
    }
    // The store the pair would be corrected in is where the SALES are (a
    // sold row never changes store); a shelf than elsewhere can come back.
    const store = str((other.rows.find((r) => isSold(r) && str(r.warehouse)) || other.rows.find((r) => str(r.warehouse)) || {}).warehouse);
    const problem = ruleProblem({ a: settled(other, store), b: settled(open, store), pending: [], moves, all });
    if (problem) return notThisDoor;
    return reverse(other.label, other.rows);
  };

  const partner = baleSwitch.baleFor(all, typed, null);
  if (!partner.ok) {
    if (partner.code === 'no_shelf' && !wSold) {
      // The typed number is a bale of W's design and container in W's store
      // whose thans are sold: the two numbers were typed the other way round.
      const first = mine.rows[0] || {};
      const k = numKey(typed);
      const hit = (all || []).filter((r) => str(r.packageNo) && numKey(r.packageNo) === k
        && upper(r.design) === upper(first.design) && upper(r.arrivalBatch) === upper(first.arrivalBatch)
        && upper(r.warehouse) === upper(first.warehouse));
      if (hit.some(isSold)) return otherWay({ label: str(hit[0].packageNo), rows: hit });
    }
    return notThisDoor;
  }
  const rSold = partner.rows.some(isSold);
  if (!wSold && !rSold) return notThisDoor;
  // A bale of another design is never the bale a sale of this design came
  // from: such a pair was typed for a switch, and the switch's own sentence
  // (a than was sold) answers, as it did before this door existed.
  const designsOf = (rows) => sw.distinct(rows.map((r) => r.design)).map(upper).sort().join('|');
  if (designsOf(mine.rows) !== designsOf(partner.rows)) return notThisDoor;
  if (!wSold) return otherWay({ label: partner.label, rows: partner.rows });

  const a = { label: W, rows: mine.rows };
  const b = { label: partner.label, rows: partner.rows };
  let moves;
  try {
    moves = await loadHistory();
  } catch (e) {
    logger.warn(`baleSaleMove.judge: history read failed — ${e.message}`);
    return { ok: false, code: 'unreadable', line: UNREADABLE_LINE };
  }
  const problem = ruleProblem({ a, b, pending, moves, all });
  if (problem) return { ok: false, code: problem.code, line: problem.reason };
  return { ok: true, a, b, pairs: pairing(a, b).pairs };
}

/* ── the request ─────────────────────────────────────────────────────── */

/** One row as the request stores it: the switch's row, with the sale facts. */
const slimSold = (r) => ({ ...sw.slim(r), soldTo: str(r.soldTo), soldDate: str(r.soldDate) });
const storedBale = (bale) => ({ packageNo: str(bale.label), rows: [...bale.rows].sort(byThan).map(slimSold) });

/**
 * The request the correction raises. It keeps the switch's shape for `a`
 * (W) and `b` (R), so the freeze, liveBale and notAsStored of baleSwitch
 * read it; `packageNos` is what every other door's hold reads.
 *
 * @param {object} p
 * @param {{label:string, rows:Array<object>}} p.a  W
 * @param {{label:string, rows:Array<object>}} p.b  R
 * @param {Array<{bale:string, file_id:string, kind:string}>} p.photos the photo of W, still packed
 * @param {string} p.userId
 */
function payloadFor({ a, b, photos, userId }) {
  const first = a.rows[0] || {};
  return {
    action: ACTION,
    warehouse: str(first.warehouse),
    arrivalBatch: str(first.arrivalBatch),
    a: storedBale(a),
    b: storedBale(b),
    pairs: pairing(a, b).pairs.map((p) => ({ than: p.than, a: p.a.rowIndex, b: p.b.rowIndex })),
    packageNos: [str(a.label), str(b.label)],
    photos: (photos || []).map((p) => ({ bale: str(p.bale), file_id: str(p.file_id), kind: p.kind === 'document' ? 'document' : 'photo' })),
    requestedBy: String(userId || ''),
  };
}

/** Too large for the request's cell? (Two very long bales.) */
const tooLarge = (aj) => JSON.stringify(aj || {}).length > MAX_REQUEST_CHARS;

/* ── cards ───────────────────────────────────────────────────────────── */

/** The stored pairs with both rows, in than order (a pair whose rows are not stored is left out). */
function storedPairs(aj) {
  const ra = new Map(rowsOf(aj && aj.a).map((r) => [String(r.rowIndex), r]));
  const rb = new Map(rowsOf(aj && aj.b).map((r) => [String(r.rowIndex), r]));
  return (Array.isArray(aj && aj.pairs) ? aj.pairs : [])
    .map((p) => ({ than: Number(p.than) || 0, a: ra.get(String(p.a)), b: rb.get(String(p.b)) }))
    .filter((p) => p.a && p.b)
    .sort((x, y) => x.than - y.than);
}

/** What each number holds after the move: R = the pairs' sold rows and R's other thans; W = its shelf thans and the pairs' rows of R. */
function afterRows(aj) {
  const pairs = storedPairs(aj);
  const soldIdx = new Set(pairs.map((p) => String(p.a.rowIndex)));
  const shelfIdx = new Set(pairs.map((p) => String(p.b.rowIndex)));
  const rAfter = [...pairs.map((p) => p.a), ...rowsOf(aj.b).filter((r) => !shelfIdx.has(String(r.rowIndex)))].sort(byThan);
  const wAfter = [...rowsOf(aj.a).filter((r) => !soldIdx.has(String(r.rowIndex))), ...pairs.map((p) => p.b)].sort(byThan);
  return { pairs, rAfter, wAfter };
}

/**
 * One bale line of the card: `6147 · 4 thans sold · 1 on the shelf`,
 * `6147 · 4 thans sold`, or `6148 · 5 thans on the shelf · 150 yd`.
 */
function baleLine(number, rows) {
  const list = rows || [];
  const sold = list.filter(isSold).length;
  const shelf = list.length - sold;
  if (sold && shelf) return `${number} · ${thans(sold)} sold · ${shelf} on the shelf`;
  if (sold) return `${number} · ${thans(sold)} sold`;
  const yards = Math.round(list.reduce((s, r) => s + (Number(r.yards) || 0), 0) * 10) / 10;
  return `${number} · ${thans(shelf)} on the shelf · ${fmtYards(yards)} yd`;
}

/** A sale day as a card prints it: 27-Feb-2026; a day that cannot be read as the cell holds it. */
function dayText(v) {
  const s = str(v);
  if (!s) return 'no date';
  return fmtDate(s);
}

/** The shades of both bales in than order: `shade 9`, `shades 7, 9`, `Mixed`. */
function shadesOf(aj) {
  return sw.shadeText(baleSwitch.describe([...rowsOf(aj.a), ...rowsOf(aj.b)]));
}

/** The text every card of a correction shares, down to "Stock totals do not change." Plain. */
function body(aj, { before = 'Now', after = 'After' } = {}) {
  const W = str(aj.a && aj.a.packageNo);
  const R = str(aj.b && aj.b.packageNo);
  const { pairs, rAfter, wAfter } = afterRows(aj);
  const design = str((rowsOf(aj.a)[0] || rowsOf(aj.b)[0] || {}).design) || '?';
  const head = `🏭 ${aj.warehouse || '?'}${aj.arrivalBatch ? ` · 🚢 ${aj.arrivalBatch}` : ''}`;
  const sales = pairs.map((p, i) => `${i + 1}. ${dayText(p.a.soldDate)} · ${str(p.a.soldTo) || 'no buyer'} · than ${p.than} · ${fmtYards(p.a.yards)} yd`);
  return [
    '🧾 Sale entered on the wrong bale',
    head,
    `${design} · ${cap(shadesOf(aj))}`,
    '',
    before,
    baleLine(W, rowsOf(aj.a)),
    baleLine(R, rowsOf(aj.b)),
    '',
    after,
    baleLine(R, rAfter),
    baleLine(W, wAfter),
    '',
    `Sales that move to ${R}`,
    ...sales,
    '',
    'Customers, dates, rates and invoices stay as they are.',
    'Stock totals do not change.',
  ].join('\n');
}

/**
 * The door's card (the layout the owner signed off on 20-Dec-2026, word for
 * word; nothing is drawn above it). Plain text: the flow escapes it.
 * @param {object} aj     payloadFor(...) (photos as held so far)
 * @param {string} [ask]  the bale whose photo is asked for now ('' = none)
 */
function doorCard(aj, ask = '') {
  const W = str(aj.a && aj.a.packageNo);
  const have = (aj.photos || []).some((p) => numKey(p.bale) === numKey(W));
  let t = `${body(aj)}\n\n📷 ${W} ${have ? '✅' : '❗'}`;
  if (ask) t += `\nSend a photo of bale ${ask}: still packed, with its label.`;
  return t;
}

/**
 * The card the other admin is sent, and its copy in 🛂 Approvals and the
 * reminder. Plain text. `chips`: the card sits in 🛂 Approvals, where the
 * photo opens from a chip under it (in a chat it is the message above).
 */
function approvalSummary(aj, { decided = false, chips = false } = {}) {
  const t = body(aj, decided ? { before: 'When it was sent', after: 'The correction asked for' } : {});
  if (decided) return t;
  const W = str(aj.a && aj.a.packageNo);
  const has = (aj.photos || []).some((p) => p && p.file_id);
  return `${t}\n\n${has ? `📷 Photo ${chips ? 'below' : 'above'}: bale ${W}, still packed.` : '⚠️ The photo is missing.'}`
    + '\nChecked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.';
}

/** One line for lists (📨 My Requests, the status card): `6147 → 6148 · 4 thans · Kano office`. */
function oneLine(aj) {
  const n = Array.isArray(aj && aj.pairs) ? aj.pairs.length : 0;
  return `${str(aj && aj.a && aj.a.packageNo) || '?'} → ${str(aj && aj.b && aj.b.packageNo) || '?'} · ${thans(n)} · ${(aj && aj.warehouse) || '?'}`;
}

/** The picture of a request, for the forward to admins, the inbox chip and the reminder. */
function photosOf(aj) {
  const W = str(aj && aj.a && aj.a.packageNo);
  const R = str(aj && aj.b && aj.b.packageNo);
  return (Array.isArray(aj && aj.photos) ? aj.photos : []).filter((p) => p && p.file_id).map((p) => ({
    bale: str(p.bale), fileId: p.file_id, kind: p.kind === 'document' ? 'document' : 'photo',
    caption: `📷 Bale ${str(p.bale)}, still packed: for the sales of ${W} that move to ${R}`,
    label: `📷 Bale ${str(p.bale)}`,
  }));
}

/** The two "After" lines, R first: for the approver's reply. */
function doneLines(aj) {
  const { rAfter, wAfter } = afterRows(aj);
  return [baleLine(str(aj.b.packageNo), rAfter), baleLine(str(aj.a.packageNo), wAfter)];
}

/** `4 thans · ABBA 1 · Qaribullah 3`: the buyers in the order first met by than number. */
function buyersLine(aj) {
  const pairs = storedPairs(aj);
  const groups = [];
  for (const p of pairs) {
    const name = str(p.a.soldTo) || 'no buyer';
    const g = groups.find((x) => sameBuyer(x.name, name));
    if (g) g.n += 1;
    else groups.push({ name, n: 1 });
  }
  return [thans(pairs.length), ...groups.map((g) => `${g.name} ${g.n}`)].join(' · ');
}

/**
 * What every other admin is told once the correction is approved. Plain.
 * @param {object} aj
 * @param {{requestId:string, askName?:string, appName?:string, closeName?:string}} o
 *   `appName` empty = nobody is named as the approval that wrote it
 */
function adminText(aj, { requestId, askName, appName, closeName, byHand } = {}) {
  const cards = require('./approvalCards');
  const who = [`Asked by ${askName || 'an admin'}`];
  if (appName) who.push(`approved by ${appName}`);
  if (closeName) who.push(`closed by ${closeName}`);
  return [
    `🧾 Sales of ${str(aj.a.packageNo)} are now on ${str(aj.b.packageNo)} · ${cards.shortRequestRef(requestId)}`,
    who.join(' · '),
    buyersLine(aj),
    ...(byHand ? ['The numbers were changed by hand before the approval, which recorded it.'] : []),
    ...(appName ? [] : ['The approval that wrote it is not named on the request.']),
  ].join('\n');
}

/** The message the store's dispatch and warehouse people get. It never speaks of the sheet. */
function storeNotice(aj) {
  const { rAfter, wAfter } = afterRows(aj);
  const design = str((rowsOf(aj.a)[0] || rowsOf(aj.b)[0] || {}).design) || '?';
  const left = rAfter.filter((r) => !isSold(r)).length;
  return [
    `📦 ${design} ${shadesOf(aj)} · ${aj.warehouse || '?'}`,
    `Bale ${str(aj.a.packageNo)} is whole: ${thans(wAfter.length)}.`,
    `Bale ${str(aj.b.packageNo)} is the opened one: ${left ? `${thans(left)} left` : 'nothing left'}.`,
  ].join('\n');
}

/* ── the approval ────────────────────────────────────────────────────── */

/**
 * Two different admins from Railway ADMIN_IDS stand behind a correction.
 * Null when they do; else the sentence says which side fails.
 */
function pairProblem(askerId, approverId) {
  const a = String(askerId || '');
  const b = String(approverId || '');
  if (!a || !sw.onAdminList(a)) {
    return 'Nothing was changed: the person who asked for this correction is not on the bot\'s own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list raises it again.';
  }
  if (!b || a === b || !sw.onAdminList(b)) return 'Nothing was changed: a sale correction needs a second admin.';
  return null;
}

/**
 * Has this request's correction already been written? Any ONE witness is enough:
 *   mark     the request carries its done mark;
 *   history  the bale history holds a `salemove` row written for this request;
 *   rows     every stored pair is exchanged: W/k, at its own row, still has
 *            its id, than, length, design, shade and container, is still sold
 *            to the same buyer on the same day, and carries R's number; R/k,
 *            at its own row, has its id, than, length, design, shade and
 *            container, and carries W's number. One pair only half exchanged
 *            is not a witness.
 */
/**
 * `fresh` with the bale number of each stored pair's two rows put back as the
 * request stored it. A COPY for the checks: the sheet is not touched. Used
 * when the numbers were exchanged by hand, so that the very checks of an
 * ordinary approval (both bales exactly as sent, the rule) read the stock as
 * it would be had only those numbers not been touched.
 */
function unexchanged(fresh, aj) {
  const back = new Map();
  for (const p of storedPairs(aj)) {
    back.set(String(p.a.rowIndex), p.a.packageNo);
    back.set(String(p.b.rowIndex), p.b.packageNo);
  }
  return (fresh || []).map((r) => (back.has(String(r.rowIndex)) ? { ...r, packageNo: back.get(String(r.rowIndex)) } : r));
}

function witnesses({ aj, fresh, moves, requestId }) {
  const mark = !!(aj && aj.apply && aj.apply.doneAt);
  const user = `approval:${requestId}`;
  const history = (moves || []).some((m) => m && lower(m.kind) === KIND && str(m.user) === user);
  const W = str(aj && aj.a && aj.a.packageNo);
  const R = str(aj && aj.b && aj.b.packageNo);
  const byIndex = new Map((fresh || []).map((r) => [String(r.rowIndex), r]));
  const same = (l, s) => !!l && sw.sameUid(l, s) && (Number(l.thanNo) || 0) === s.thanNo
    && (Number(l.yards) || 0) === s.yards && upper(l.design) === upper(s.design)
    && shadeWords.sameShade(l.shade, s.shade) && upper(l.arrivalBatch) === upper(s.arrivalBatch);
  const pairs = storedPairs(aj || {});
  const all = Array.isArray(aj && aj.pairs) ? aj.pairs.length : 0;
  const rows = !!W && !!R && pairs.length > 0 && pairs.length === all && pairs.every((p) => {
    const la = byIndex.get(String(p.a.rowIndex));
    const lb = byIndex.get(String(p.b.rowIndex));
    return same(la, p.a) && isSold(la) && sameBuyer(la.soldTo, p.a.soldTo) && sameDay(la.soldDate, p.a.soldDate)
      && numKey(la.packageNo) === numKey(R)
      && same(lb, p.b) && numKey(lb.packageNo) === numKey(W);
  });
  return { mark, history, rows, any: mark || history || rows };
}

/**
 * Are both bales on the sheet exactly as the request stored them? Their
 * rows (baleSwitch.notAsStored), the buyer and the sale day of every row of
 * W, and the pairs worked out again from the live rows.
 * @returns {{ok:true, liveA:object, liveB:object}|{ok:false, bale:string, why:string}}
 */
function notAsSent({ aj, fresh }) {
  const liveA = baleSwitch.liveBale(aj.a, fresh);
  const liveB = baleSwitch.liveBale(aj.b, fresh);
  for (const [stored, live] of [[aj.a, liveA], [aj.b, liveB]]) {
    const moved = baleSwitch.notAsStored(stored, live);
    if (moved) return { ok: false, bale: str(stored.packageNo), why: moved };
  }
  const byIndex = new Map(liveA.rows.map((r) => [String(r.rowIndex), r]));
  for (const s of rowsOf(aj.a)) {
    const l = byIndex.get(String(s.rowIndex));
    if (!sameBuyer(l.soldTo, s.soldTo) || !sameDay(l.soldDate, s.soldDate)) {
      return { ok: false, bale: str(aj.a.packageNo), why: `than ${s.thanNo} on row ${s.rowIndex} changed` };
    }
  }
  const live = pairing({ rows: liveA.rows }, { rows: liveB.rows }).pairs;
  const want = Array.isArray(aj.pairs) ? aj.pairs : [];
  const samePairs = live.length === want.length && live.every((p, i) => p.than === Number(want[i].than)
    && String(p.a.rowIndex) === String(want[i].a) && String(p.b.rowIndex) === String(want[i].b));
  if (!samePairs) return { ok: false, bale: str(aj.a.packageNo), why: 'its sold thans no longer pair as they did' };
  return { ok: true, liveA, liveB };
}

/**
 * The history rows of one correction, and the Current cells that come
 * down. Builders only: nothing is written here.
 *
 * The flag comes down on every older row whose identity AS WRITTEN, or as
 * the resolver reads it before this write, is EXACTLY W's or R's: design,
 * number and the pair's container (never empty). A row written with an empty
 * container keeps its flag (spec section 8, point 6): it cannot be told
 * from another bale's.
 */
function historyPlan({ aj, moves, requestId, now, today }) {
  const repo = require('../repositories/baleMovementsRepository');
  const stateLabel = require('./baleMovementLog').stateLabel;
  const W = str(aj.a.packageNo);
  const R = str(aj.b.packageNo);
  const store = str(aj.warehouse);
  const container = str(aj.arrivalBatch);
  const { pairs, rAfter, wAfter } = afterRows(aj);
  const design = str((rowsOf(aj.a)[0] || {}).design);
  const user = `approval:${requestId}`;
  const n = pairs.length;
  const firstShade = (rows) => str(([...rows].sort(byThan)[0] || {}).shade);
  const rState = stateLabel(rAfter.some((r) => !isSold(r)) ? 'available' : 'sold', store);
  const wState = stateLabel('available', store);
  const rows = [
    repo.rowOf({
      movedOn: today, baleNo: W, design, shade: firstShade(wAfter), container, thans: n,
      fromState: wState, toState: wState, kind: KIND, ref: `sales to ${R} | ${n}t`, user,
    }, now, true),
    repo.rowOf({
      movedOn: today, baleNo: R, design, shade: firstShade(rAfter), container, thans: n,
      fromState: rState, toState: rState, kind: KIND, ref: baleRenumber.refFor(W, '', [store]), user,
    }, now, true),
  ];
  const current = baleRenumber.resolver(moves || []);
  const ids = [W, R].map((baleNo) => ({ design: upper(design), key: numKey(baleNo), container: upper(container) }));
  const exact = (id) => !!upper(id.container) && ids.some((x) => x.container && x.design === upper(id.design)
    && x.key === numKey(id.baleNo) && x.container === upper(id.container));
  const stale = (moves || []).filter((m) => m && m.current && str(m.container)
    && (exact({ design: m.design, baleNo: m.baleNo, container: m.container }) || exact(current(m))));
  return { ops: [...stale.map((m) => repo.currentOp(m.rowIndex, false)), repo.appendOp(rows)], rows: rows.length, cleared: stale.length };
}

/** The audit line: both numbers, every pair by row and id, the photo, both admins. */
function auditPayload({ aj, requestId, requestedBy, approvedBy, cells, byHand }) {
  return {
    ...(byHand ? { numbersChangedByHand: true } : {}),
    requestId, warehouse: aj.warehouse, container: aj.arrivalBatch || '',
    from: str(aj.a.packageNo), to: str(aj.b.packageNo),
    pairs: storedPairs(aj).map((p) => ({
      than: p.than, soldRow: p.a.rowIndex, soldId: p.a.baleUid, shelfRow: p.b.rowIndex, shelfId: p.b.baleUid,
      buyer: p.a.soldTo, soldDate: p.a.soldDate, yards: p.a.yards,
    })),
    written: { soldRows: String(cells.b), shelfRows: String(cells.a) },
    photos: (aj.photos || []).map((p) => ({ bale: p.bale, file_id: p.file_id, kind: p.kind })),
    requestedBy: String(requestedBy || ''), approvedBy: String(approvedBy || ''),
  };
}

/**
 * Apply an approved correction (the executor's half; spec sections 5 and 7).
 * The locks of the switch, in its order and never taken twice: the
 * request's own (the executor holds it), `bulk_receive_goods`,
 * `dispatch-wh:<store>`, `withDetails(request)`, `bale-movements`. Inside
 * them only builders of cells and rows are called.
 *
 * @param {object} p
 * @param {string} p.requestId
 * @param {object} p.aj           the request's actionJSON, as read at this tap
 * @param {string} p.requestedBy  the asking admin's id
 * @param {string} p.approvedBy   the approving admin's id
 * @returns {Promise<{ok:true, note:string, afterClosed:Function, writtenBy?:string}|{ok:false, message:string, code?:string}>}
 */
function applyApproved(p) {
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  const store = lower(p && p.aj && p.aj.warehouse);
  return mutex.runExclusive('bulk_receive_goods', () =>
    mutex.runExclusive(`dispatch-wh:${store}`, () =>
      approvalQueueRepository.withDetails(p.requestId, () =>
        mutex.runExclusive('bale-movements', () => applyLocked(p)))));
}

const NOT_SAID = 'Nothing was changed: this request does not say which sales to move. Reject it and raise it again.';

async function applyLocked({ requestId, aj, requestedBy, approvedBy }) {
  const sheets = require('../repositories/sheetsClient');
  const inventoryRepository = require('../repositories/inventoryRepository');
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  const movesRepo = require('../repositories/baleMovementsRepository');
  const auditLogRepository = require('../repositories/auditLogRepository');

  const said = (x) => rowsOf(x && x.a).length && rowsOf(x && x.b).length && Array.isArray(x.pairs) && x.pairs.length;
  if (!said(aj)) return refuse(NOT_SAID);

  // 2 · the reads: the waiting requests, then the stock, then the history.
  let pending;
  let fresh;
  let moves;
  try { pending = await approvalQueueRepository.getAllPending(); } catch (e) {
    return refuse(`Nothing was changed: the open requests could not be read (${why(e)}). ${AGAIN}`);
  }
  try { fresh = await inventoryRepository.getAll(true); } catch (e) {
    return refuse(`Nothing was changed: the stock sheet could not be read (${why(e)}). ${AGAIN}`);
  }
  try { moves = await movesRepo.getAllStrict(); } catch (e) {
    return refuse(`Nothing was changed: the bale history could not be read (${why(e)}). ${AGAIN}`);
  }
  const self = pending.find((x) => String(x.requestId) === String(requestId));
  if (!self || !self.actionJSON || self.actionJSON.action !== ACTION) {
    return refuse('Nothing was changed: this request is no longer waiting on the approvals sheet.');
  }
  const req = self.actionJSON;
  if (!said(req)) return refuse(NOT_SAID);
  const W = str(req.a.packageNo);
  const R = str(req.b.packageNo);

  // 3 · already done? Then nothing is written to stock: the request is closed.
  const seen = witnesses({ aj: req, fresh, moves, requestId });
  // The sheet shows every pair exchanged, but no approval of this request
  // wrote it (no mark, no history row of it): the numbers were changed by
  // hand. Nothing is claimed about an earlier approval. Two admins still
  // stand behind what is RECORDED now, in one write: the history rows, the
  // audit line and the mark. No stock cell is written.
  const byHand = seen.rows && !seen.mark && !seen.history;
  if (seen.any && !byHand) {
    if (!seen.mark) {
      try {
        const at = new Date().toISOString();
        const op = await approvalQueueRepository.actionJSONOp(requestId, { apply: { token: 'restored', by: '', at, doneAt: at, restored: true } });
        if (op) await sheets.atomicWrite([op]);
      } catch (e) { logger.warn(`baleSaleMove: ${requestId} done mark not restored — ${e.message}`); }
    }
    logger.info(`${ACTION}: ${requestId} was already written (${['mark', 'history', 'rows'].filter((w) => seen[w]).join(', ')}); closed by ${approvedBy}, nothing written to stock`);
    const writer = str(req.apply && req.apply.by);
    const closer = writer === String(approvedBy) ? '' : String(approvedBy || '');
    // The earlier approval RECORDED numbers that had been changed by hand.
    const wasByHand = !!(req.apply && req.apply.byHand);
    return {
      ok: true,
      writtenBy: writer && closer ? writer : '',
      note: wasByHand
        ? `🧾 The numbers of these sales were changed by hand in the sheet (${W} to ${R}), and an earlier approval recorded it. This tap closed the request and changed nothing again.`
        : `🧾 The sales of ${W} were already moved to ${R} by an earlier approval. This tap closed the request and changed nothing again.`,
      afterClosed: () => tellAfterClose({ aj: req, requestId, requestedBy, approvedBy: writer, closedBy: closer, byHand: wasByHand }),
    };
  }

  // 0 · two different admins (after the witnesses: a written move is closed by whoever may approve).
  // What the admin is told when a by-hand state cannot be recorded: that the
  // numbers were changed by hand, and (when waiting will not help) the way out.
  const HAND_NOTE = ' The sheet already shows the numbers of these sales exchanged, by hand, not by an approval: nothing was recorded.';
  const HAND_BACK = `${HAND_NOTE} Put the two numbers back in the sheet as they were, then reject this request. A new one shows the bales as they are now.`;
  const pair = pairProblem(requestedBy || req.requestedBy, approvedBy);
  if (pair) {
    // By hand a rejection is refused while the numbers stay exchanged
    // (rejectable): the sentence that advises a rejection says how.
    const REJECT = ' Reject this request; an admin on that list raises it again.';
    return refuse(byHand && pair.endsWith(REJECT)
      ? `${pair.slice(0, -REJECT.length)}${HAND_NOTE} Put the two numbers back in the sheet as they were, then reject this request; an admin on that list raises it again.`
      : pair);
  }

  // By hand: the SAME checks as an ordinary approval, read on a copy of the
  // stock in which only the numbers of the pair rows are put back. Anything
  // else that differs from what was sent refuses, exactly as it would have
  // (a than sold or moved since, another store, a row outside the pairs, an
  // open transfer, a waiting request). Only the number write is left out.
  const view = byHand ? unexchanged(fresh, req) : fresh;
  let forms = { ok: true, a: W, b: R };
  // 4 · both bales as when sent, the sale facts and the pairs included.
  const as = notAsSent({ aj: req, fresh: view });
  if (!as.ok) {
    return refuse(`Nothing was changed: bale ${as.bale} is not as it was when this was sent (${as.why}).${byHand ? HAND_BACK : ' Reject this request. A new one shows the bales as they are now.'}`);
  }
  const { liveA, liveB } = as;
  {
    // 5 · no empty row inside the stock; the number of each bale as the sheet
    //     stores it. By hand no number is written, but the numbers typed by
    //     hand must be in the form the rest of each bale holds (`06148`
    //     beside `6148` is one bale stored in two forms): read on the bales
    //     as the sheet shows them NOW.
    let gap;
    try {
      gap = await inventoryRepository.firstGapRow();
      if (!gap && !byHand) forms = await baleSwitch.storedForms({ label: W, rows: liveA.rows }, { label: R, rows: liveB.rows });
      if (!gap && byHand) {
        const pa = new Set(storedPairs(req).map((p) => String(p.a.rowIndex)));
        const pb = new Set(storedPairs(req).map((p) => String(p.b.rowIndex)));
        const at = (r) => String(r.rowIndex);
        forms = await baleSwitch.storedForms(
          { label: W, rows: [...liveA.rows.filter((r) => !pa.has(at(r))), ...liveB.rows.filter((r) => pb.has(at(r)))] },
          { label: R, rows: [...liveB.rows.filter((r) => !pb.has(at(r))), ...liveA.rows.filter((r) => pa.has(at(r)))] },
        );
      }
    } catch (e) {
      return refuse(`Nothing was changed: the stock sheet could not be read (${why(e)}). ${AGAIN}`);
    }
    if (gap) return refuse(`Nothing was changed: row ${gap} of the Inventory sheet is empty, with stock below it. Remove that empty row in the sheet, then tap ✅ Approve again.`);
    if (!forms.ok) return refuse(`Nothing was changed: ${forms.reason}${byHand ? ` Then tap ✅ Approve here again.${HAND_NOTE}` : ''}`);

    // 6 · the rule, again, on these reads.
    const problem = ruleProblem({ a: { label: W, rows: liveA.rows }, b: { label: R, rows: liveB.rows }, pending, moves, all: view, selfRequestId: requestId });
    if (problem) {
      // The door's two lines as one sentence run: "Nothing was changed" already
      // says what "Not possible yet" says at the door.
      const reason = problem.reason.replace(/^Not possible yet: /, '').replace(/\n/g, ' ');
      const ref = problem.requestId ? require('./approvalCards').shortRequestRef(problem.requestId) : 'that request';
      // A request that names either bale and still waits: the two hold each
      // other (it cannot be approved while this correction waits either).
      if (problem.code === 'open_request') {
        const start = `Nothing was changed: ${reason.replace(/ Decide it first\.$/, '')} Neither can be approved while the other waits. Reject ${ref} (it can be raised again afterwards), then tap ✅ Approve here again.`;
        return refuse(byHand ? `${start}${HAND_NOTE}` : `${start} Or reject this request.`, { code: problem.code });
      }
      // What passes with time (goods on the road, an open transfer) …
      if (problem.wait) {
        return refuse(byHand
          ? `Nothing was changed: ${reason} Then tap ✅ Approve here again.${HAND_NOTE}`
          : `Nothing was changed: ${reason} Then tap ✅ Approve here again, or reject this request.`, { code: problem.code });
      }
      // … and what does not.
      return refuse(`Nothing was changed: ${reason}${byHand ? HAND_BACK : ' Reject this request.'}`, { code: problem.code });
    }
  }

  // 7 · ONE write: the pairs' numbers, the history, the audit line, the request's mark.
  const now = new Date().toISOString();
  const token = crypto.randomBytes(8).toString('hex');
  const done = { token, by: String(approvedBy || ''), at: now, doneAt: now, ...(byHand ? { byHand: true } : {}) };
  const pairs = req.pairs.map((p) => ({ a: Number(p.a), b: Number(p.b) }));
  let ops;
  try {
    await movesRepo.ensureHeader();
    await auditLogRepository.ensureHeader();
    const mark = await approvalQueueRepository.actionJSONOp(requestId, { apply: done });
    if (!mark) return refuse('Nothing was changed: the request is no longer on the approvals sheet.');
    const history = historyPlan({ aj: req, moves, requestId, now, today: require('../utils/dates').todayInLagos() });
    ops = [
      // By hand: the numbers already read as they would be written.
      ...(byHand ? [] : inventoryRepository.baleNumberOps([
        // W's sold row takes R's number; R's shelf row takes W's.
        ...pairs.map((p) => ({ rowIndex: p.a, value: forms.b })),
        ...pairs.map((p) => ({ rowIndex: p.b, value: forms.a })),
      ], now)),
      ...history.ops,
      auditLogRepository.appendOp(ACTION, auditPayload({ aj: req, requestId, requestedBy, approvedBy, cells: forms, byHand }), approvedBy, now),
      mark,
    ];
  } catch (e) {
    return refuse(`Nothing was changed: the write could not be prepared (${why(e)}). ${AGAIN}`);
  }

  // By hand the numbers are not in doubt: only whether the change was recorded.
  const unclear = (reason) => (byHand
    ? `It is not known whether the change made by hand (${W} to ${R}) was recorded (${reason}). Do not reject. Tap ✅ Approve again in a minute.`
    : `It is not known whether the sales of ${W} were moved to ${R} (${reason}). Do not reject. Tap ✅ Approve again in a minute.`);
  try {
    await sheets.atomicWrite(ops);
  } catch (e) {
    // One request to Google: all of it landed, or none. The mark says which.
    inventoryRepository.invalidateCache();
    let back;
    try { back = await approvalQueueRepository.getByRequestId(requestId); } catch (e2) {
      logger.error(`${ACTION}: ${requestId} write unclear (${why(e)}) and the request could not be read back (${why(e2)})`);
      return refuse(unclear(why(e)));
    }
    const kept = back && back.actionJSON && back.actionJSON.apply;
    if (!kept || kept.token !== token) {
      if (sheets.wasRefused(e)) return refuse(`Nothing was saved (${why(e)}). ${AGAIN}`);
      logger.error(`${ACTION}: ${requestId} write unclear (${why(e)}); no mark on the request yet`);
      return refuse(unclear(why(e)));
    }
  } finally {
    inventoryRepository.invalidateCache();
  }
  if (byHand) {
    logger.info(`${ACTION}: ${W} → ${R} @ ${req.warehouse} — the numbers were already exchanged by hand; request ${requestId} recorded it, by ${approvedBy}`);
    return {
      ok: true,
      note: `🧾 The sheet already showed the sales of ${W} on ${R}: the numbers were changed by hand, not by this approval. The approval recorded it: the bale history, the audit line and this request now say so.`,
      afterClosed: () => tellAfterClose({ aj: req, requestId, requestedBy, approvedBy, closedBy: '', byHand: true }),
    };
  }
  logger.info(`${ACTION}: ${W} → ${R} @ ${req.warehouse} — ${pairs.length} pair(s) exchanged, request ${requestId}, by ${approvedBy}`);

  // 9 · read back: every row as written, and nothing new waiting on either bale.
  await readBack({ aj: req, requestId, liveA, liveB, pendingBefore: pending });

  return {
    ok: true,
    note: [`🧾 The sales of ${W} are now on ${R}.`, ...doneLines(req)].join('\n'),
    afterClosed: () => tellAfterClose({ aj: req, requestId, requestedBy, approvedBy, closedBy: '' }),
  };
}

/** A fresh look at what was written. Tells every admin when a row is not as written. Never throws. */
async function readBack({ aj, requestId, liveA, liveB, pendingBefore }) {
  try {
    const inventoryRepository = require('../repositories/inventoryRepository');
    const approvalQueueRepository = require('../repositories/approvalQueueRepository');
    const W = str(aj.a.packageNo);
    const R = str(aj.b.packageNo);
    const sold = new Set(aj.pairs.map((p) => String(p.a)));
    const shelf = new Set(aj.pairs.map((p) => String(p.b)));
    const fresh = await inventoryRepository.getAll(true);
    const byIndex = new Map(fresh.map((r) => [String(r.rowIndex), r]));
    const wrong = [];
    const check = (r, want) => {
      const l = byIndex.get(String(r.rowIndex));
      if (!l || str(l.baleUid) !== str(r.baleUid) || numKey(l.packageNo) !== numKey(want)) {
        wrong.push(`row ${r.rowIndex}: expected ${want}, the sheet shows ${l ? (str(l.packageNo) || 'nothing') : 'no row'}`);
      }
    };
    for (const r of liveA.rows) check(r, sold.has(String(r.rowIndex)) ? R : W);
    for (const r of liveB.rows) check(r, shelf.has(String(r.rowIndex)) ? W : R);
    const known = new Set((pendingBefore || []).map((p) => String(p.requestId)));
    const pending = await approvalQueueRepository.getAllPending();
    const newer = pending.filter((p) => p && p.actionJSON && String(p.requestId) !== String(requestId) && !known.has(String(p.requestId))
      && !RECEIVE_ACTIONS.has(p.actionJSON.action)
      && (baleEdit.requestNamesBale(p.actionJSON, W) || baleEdit.requestNamesBale(p.actionJSON, R)));
    if (!wrong.length && !newer.length) return;
    const cards = require('./approvalCards');
    const lines = [`⚠️ Check the sales moved from ${W} to ${R} · ${cards.shortRequestRef(requestId)}`];
    if (wrong.length) lines.push('The sheet does not read as it was written:', ...wrong.slice(0, 12));
    if (newer.length) lines.push(`Raised while it was being written: ${newer.map((p) => cards.shortRequestRef(p.requestId)).join(', ')}. Check what it names before you approve it.`);
    lines.push('Nothing was undone by the bot.');
    logger.error(`${ACTION}: read-back of ${requestId} — ${wrong.length} row(s) not as written, ${newer.length} new request(s)`);
    await require('./adminNotice').tell(lines.join('\n'));
  } catch (e) {
    logger.warn(`baleSaleMove.readBack: ${requestId} could not be re-checked — ${e.message}`);
  }
}

/**
 * Once the request is marked approved: every other admin is told, and the
 * store's dispatch and warehouse people get one message that does not speak
 * of the sheet. Best effort: a notice never fails the correction it reports.
 */
async function tellAfterClose({ aj, requestId, requestedBy, approvedBy, closedBy, byHand }) {
  const cards = require('./approvalCards');
  const adminNotice = require('./adminNotice');
  const label = (id) => (id ? cards.resolveUserLabel(id).catch(() => String(id)) : Promise.resolve(''));
  const asker = String(requestedBy || aj.requestedBy || '');
  try {
    const [askName, appName, closeName] = await Promise.all([label(asker), label(approvedBy), label(closedBy)]);
    const text = adminText(aj, {
      requestId,
      askName,
      appName: approvedBy ? (appName || 'an admin') : '',
      closeName: closedBy ? (closeName || 'an admin') : '',
      byHand: !!byHand,
    });
    await adminNotice.tell(text, { except: [asker, closedBy || approvedBy].filter(Boolean) });
  } catch (e) { logger.warn(`baleSaleMove: admins not told of ${requestId} — ${e.message}`); }
  try {
    const users = await require('../repositories/usersRepository').getAll();
    const admins = new Set(adminNotice.adminIds());
    const people = require('./supplyAssign').eligibleFor(users, aj.warehouse)
      .map((u) => String(u.user_id || '')).filter((id) => id && !admins.has(id));
    if (people.length) await adminNotice.tellPeople([...new Set(people)], storeNotice(aj));
  } catch (e) { logger.warn(`baleSaleMove: store people not told of ${requestId} — ${e.message}`); }
}

/**
 * May a waiting correction be rejected? Not once an approval has written it:
 * then only the request is still open, and ✅ Approve closes it. The same
 * three witnesses, on fresh reads; a failed read refuses.
 * @param {{requestId:string, aj:object}} p
 * @returns {Promise<{ok:true}|{ok:false, message:string}>}
 */
async function rejectable({ requestId, aj }) {
  const saved = refuse('this correction is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.');
  if (aj && aj.apply && aj.apply.doneAt) return saved;
  let fresh;
  let moves;
  try {
    fresh = await require('../repositories/inventoryRepository').getAll(true);
    moves = await require('../repositories/baleMovementsRepository').getAllStrict();
  } catch (e) {
    return refuse(`the stock sheet and the bale history could not be read to see whether this correction was saved (${why(e)}). Try again in a minute.`);
  }
  const seen = witnesses({ aj, fresh, moves, requestId });
  if (seen.mark || seen.history) return saved;
  // Every pair exchanged with no mark and no history row of this request:
  // the numbers were changed by hand, no approval wrote it. A rejection
  // would leave them exchanged with no history behind them (the old sale
  // rows would keep reading as the first bale's). ✅ Approve records the
  // change; to drop the request, the numbers are put back first.
  if (seen.rows) {
    return refuse('the sheet already shows the numbers of these sales exchanged, by hand. ✅ Approve records that change. To drop this request instead, put the two numbers back in the sheet as they were, then reject.');
  }
  return { ok: true };
}

module.exports = {
  ACTION, KIND, AFTER_APPLY_HINT, UNREADABLE_LINE,
  // the door
  judge, payloadFor, tooLarge, doorCard,
  // cards
  approvalSummary, oneLine, photosOf, doneLines, storeNotice, adminText,
  /** The same text builder under the name the brief gave it (not the adminNotice module). */
  adminNotice: adminText,
  // the rule
  ruleProblem, pairing, pairsAlike,
  // the approval
  pairProblem, witnesses, applyApproved, rejectable,
  _internals: {
    historyPlan, auditPayload, notAsSent, baleLine, afterRows, storedPairs, buyersLine, dayText,
    tellAfterClose, readBack, ASKER_LINE,
  },
};
