'use strict';

/**
 * baleSwitch — EDB-3 (owner, 15-Dec-2026): switch two bales on the stock sheet.
 *
 *   "I need to switch the two bales with their bale number since the content
 *    inside the bale for them is incorrect. After swapping, it will get
 *    corrected. … Since this is a sensitive operation, make sure everything
 *    goes correctly."
 *   "You can swap the bail number instead only … No need to put the switch.
 *    Make it only possible when I am trying to change the bail from its
 *    previous one."
 *
 * The labels on the two bales are right; what the sheet lists under each
 * number is really inside the other bale. A switch exchanges column A (the
 * bale number) between the rows of the two bales, in ONE write. No other cell
 * of those rows is changed (only their updated-at cell is stamped), and no
 * row is moved, added or removed.
 *
 * THE PRINCIPLE: what happened to a bale stays with its printed number. Every
 * door that moves stock finds the goods by the printed number, so a sale, a
 * move or a buyer recorded on a row belongs to the LABEL, while the design,
 * the shade and the lengths belong to the CLOTH. Exchanging the numbers moves
 * everything on the row, so it is right only while the two bales differ in
 * nothing but their contents. `ruleProblem` is that condition.
 *
 * A switch done twice puts the bales back. So the approval first looks for
 * proof that it already ran (`witnesses`), then checks everything again on
 * fresh reads, then sends ONE all-or-nothing write that carries the numbers,
 * the history rows, the audit line and the request's own mark together.
 *
 * While a switch waits, both bales are frozen (`freezeProblem`,
 * `frozenProblem`): the hold is read from the waiting requests alone, so it
 * holds across a restart and across two bot processes.
 *
 * Spec: specs/EDB-3_BALE_SWITCH.md. Rules: docs/BUSINESS_RULES.md 1, 1d, 6d.
 */

const crypto = require('crypto');
const config = require('../config');
const logger = require('../utils/logger');
const mutex = require('../utils/asyncMutex');
const money = require('../utils/money');
const shadeWords = require('../utils/shadeWords');
const { baleKey, baleKeyOf } = require('./baleIdentity');
const baleEdit = require('./baleEditService');
const baleRenumber = require('./baleRenumber');

const ACTION = 'switch_bales';
/** The Kind of the history row a switch writes for each bale. */
const KIND = 'switch';
/** History kinds that mean a than left the bale for a customer at some time. */
const SOLD_KINDS = new Set(['sale', 'return', 'correction', 'restart']);
const RECEIVE_ACTIONS = new Set(['receive_goods', 'bulk_receive_goods']);
/** How long a dispatch's own note of its bales counts as a dispatch in progress (the nightly checks' grace). */
const DISPATCH_GRACE_MS = 5 * 60 * 1000;
/** The request's own cell on the approvals sheet holds at most 50,000 characters. */
const MAX_REQUEST_CHARS = 40000;

const AGAIN = 'Tap ✅ Approve again in a minute, from 🛂 Approvals.';
/** Who may ask for a switch and approve one: an id in Railway ADMIN_IDS, nothing typed into a sheet. */
const onAdminList = (id) => (config.access.adminIds || []).map(String).includes(String(id == null ? '' : id));
const NOT_ON_LIST = `it can only be asked by an admin on the bot's own admin list (Railway ADMIN_IDS).`;
/** What the approving admin is told when the switch is written but the request could not be closed. */
const AFTER_APPLY_HINT = 'Tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.';
const UNREADABLE_LINE = 'Could not check the sheet, the open requests and the bale history just now. Try again in a minute.';

const str = (v) => String(v == null ? '' : v).trim();
const upper = (v) => str(v).toUpperCase();
const lower = (v) => str(v).toLowerCase();
const numKey = (v) => baleEdit.numberKey(v);
const digitsKey = (v) => String(v == null ? '' : v).replace(/\D/g, '').replace(/^0+/, '');
const statusOf = (r) => lower(r && r.status) || 'available';
const why = (e) => String((e && e.message) || e || 'no reason given').replace(/\s+/g, ' ').slice(0, 120);
const refuse = (message, extra = {}) => ({ ok: false, message, ...extra });
/** Yards as a card prints them: thousands separated, one decimal only when there is one. */
const fmtYards = (n) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 1 });
const byThan = (x, y) => (Number(x.thanNo) || 0) - (Number(y.thanNo) || 0) || (Number(x.rowIndex) || 0) - (Number(y.rowIndex) || 0);

/** The distinct values of a list, in the order first met (compared upper-cased). */
function distinct(values) {
  const out = [];
  const seen = new Set();
  for (const v of values || []) {
    const s = str(v);
    if (seen.has(s.toUpperCase())) continue;
    seen.add(s.toUpperCase());
    out.push(s);
  }
  return out;
}

const storesOf = (rows) => distinct((rows || []).map((r) => r.warehouse)).filter(Boolean);

/* ── what a bale reads ───────────────────────────────────────────────── */

/**
 * What the sheet lists under one bale: design, shades, thans, yards, prices.
 * Works on Inventory rows and on the rows a request stores.
 * @param {Array<object>} rows
 */
function describe(rows) {
  const list = [...(rows || [])].sort(byThan);
  const first = list[0] || {};
  const shades = [];
  for (const r of list) {
    const w = shadeWords.shadeWord(r.shade);
    if (!shades.some((s) => upper(s) === upper(w))) shades.push(w);
  }
  const prices = [...new Set(list.map((r) => Number(r.pricePerYard) || 0))].sort((x, y) => x - y);
  const yards = Math.round(list.reduce((s, r) => s + (Number(r.yards) || 0), 0) * 10) / 10;
  return {
    design: str(first.design),
    shades,
    thans: list.length,
    yards,
    prices,
    pieces: list.map((r) => [Number(r.thanNo) || 0, Number(r.yards) || 0, shadeWords.isNoShade(r.shade) ? '' : upper(r.shade)]),
  };
}

/** `shade 7` · `shades 4, 7` · `Mixed` (a bale with no shade, rule 1f). */
function shadeText(d) {
  const real = (d.shades || []).filter((s) => s !== shadeWords.MIXED);
  if (!real.length) return shadeWords.MIXED;
  const parts = real.length < (d.shades || []).length ? [...real, shadeWords.MIXED] : real;
  return parts.length === 1 ? `shade ${parts[0]}` : `shades ${parts.join(', ')}`;
}

function priceText(d) {
  if ((d.prices || []).length > 1) return 'mixed prices';
  const p = (d.prices || [])[0] || 0;
  return p ? money.saleRate(p) : 'no price';
}

const pricesDiffer = (x, y) => JSON.stringify(x.prices) !== JSON.stringify(y.prices);

/** One line of the card: `759 · 9059 · shade 7 · 5 thans · 150 yd`. */
function line(number, d, withPrice = false) {
  return `${number} · ${d.design || '?'} · ${shadeText(d)} · ${d.thans} ${d.thans === 1 ? 'than' : 'thans'} · ${fmtYards(d.yards)} yd`
    + (withPrice ? ` · ${priceText(d)}` : '');
}

/** Do two bales read the same (a switch would change nothing a screen shows)? */
function sameReading(x, y) {
  return upper(x.design) === upper(y.design)
    && JSON.stringify(x.pieces) === JSON.stringify(y.pieces)
    && !pricesDiffer(x, y);
}

/* ── which rows are one bale ─────────────────────────────────────────── */

/**
 * The ONE bale a number stands for, with every row the sheet holds for it.
 *
 * With `hint` (the bale an admin has open: its store and identity) that bale
 * is taken. Without it the bale is found by the number itself: the one bale
 * with a than on the shelf. A number matched only by its digits (`P756` for
 * `756`) is never taken.
 *
 * Other rows under the same number are another bale. They stop the switch
 * when one of them is on the shelf or on the road, or when they share this
 * bale's design and container in another store (the bot cannot tell their
 * history from this bale's). An old bale of another design or container with
 * nothing left on the shelf is not touched and stops nothing.
 *
 * @param {Array<object>} allRows inventoryRepository.getAll()
 * @param {string|number} number
 * @param {{warehouse:string, baleKey:string}} [hint]
 * @returns {{ok:true, rows:Array<object>, label:string}
 *   | {ok:false, code:'absent'|'no_shelf'|'two_bales', stores?:string[], shelf?:boolean}}
 */
function baleFor(allRows, number, hint = null) {
  const k = numKey(number);
  const same = (allRows || []).filter((r) => str(r.packageNo) && numKey(r.packageNo) === k);
  if (!k || !same.length) return { ok: false, code: 'absent' };
  const groups = [...baleEdit.groupPhysical(same).values()];
  let home;
  if (hint) {
    home = groups.find((g) => upper(g[0].warehouse) === upper(hint.warehouse) && baleKey(g[0]) === hint.baleKey);
    if (!home) return { ok: false, code: 'absent' };
  } else {
    const shelf = groups.filter((g) => g.some((r) => statusOf(r) === 'available'));
    if (!shelf.length) return { ok: false, code: 'no_shelf' };
    home = shelf[0];
    if (shelf.length > 1) {
      // One bale with thans in two stores is ONE bale: the rule's "one store"
      // then gives the reason. Two bales are two only when their rows do not join.
      const joined = baleEdit.numberScope(allRows, { packageNo: home[0].packageNo, warehouse: home[0].warehouse, baleKey: baleKey(home[0]) });
      const inJoin = new Set(joined.rows.map((r) => String(r.rowIndex)));
      if (!shelf.every((g) => g.every((r) => inJoin.has(String(r.rowIndex))))) {
        return { ok: false, code: 'two_bales', shelf: true, stores: storesOf(shelf.flat()) };
      }
    }
  }
  const scope = baleEdit.numberScope(allRows, {
    packageNo: home[0].packageNo, warehouse: home[0].warehouse, baleKey: baleKey(home[0]),
  });
  const inScope = new Set(scope.rows.map((r) => String(r.rowIndex)));
  const others = same.filter((r) => !inScope.has(String(r.rowIndex)));
  const live = others.filter((r) => statusOf(r) !== 'sold');
  if (live.length) return { ok: false, code: 'two_bales', shelf: true, stores: storesOf([...scope.rows, ...live]) };
  if (scope.left.length) return { ok: false, code: 'two_bales', shelf: false, stores: storesOf([...scope.rows, ...scope.left]) };
  const rows = [...scope.rows].sort(byThan);
  return { ok: true, rows, label: str(rows[0].packageNo) };
}

/** The identity the bale history files a bale under today: design | number | container. */
function identityOf(rows) {
  const first = (rows || [])[0] || {};
  return { design: str(first.design), baleNo: str(first.packageNo), container: str(first.arrivalBatch) };
}

/** Is a history row (already mapped by the resolver) about this bale? A blank container on either side matches. */
function sameIdentity(cur, id) {
  if (upper(cur.design) !== upper(id.design) || numKey(cur.baleNo) !== numKey(id.baleNo)) return false;
  const c1 = upper(cur.container);
  const c2 = upper(id.container);
  return !c1 || !c2 || c1 === c2;
}

/**
 * Was a than of this bale ever sold, by the bale history?
 *
 * The history files a row under design | number | container as they read
 * THAT day, and a design corrected later with ✏️ Edit Bale leaves no link
 * to the old one. So the number and the container decide here, not the
 * design: a sale on record under this number in this container counts,
 * unless ANOTHER bale on the sheet explains it (rows outside the two bales
 * that carry the row's design and this number).
 *
 * A legacy row with no container (or a bale with none) cannot be placed by
 * container: it is this bale's, unless another bale of the same design and
 * number still has a than sold. That exception holds for a pair of ONE
 * design only. With two designs a sale row that names NO container refuses
 * (`unplaced`) in two cases, each of which would leave a sale that cannot be
 * told from this label's:
 *   - it is on record under the label's own design: the switch writes a
 *     design link for each label, and the history reader sends a row with no
 *     container along with it, so another bale's sale would be refiled under
 *     the design this label reads after the switch;
 *   - it is on record under the PARTNER's design (the design this label reads
 *     after the switch): from then on it would read as this label's, and the
 *     same pair could not be switched back.
 * A row that names its container is never carried by the link (the reader
 * leaves a row with a container where it is), so the sibling exception
 * stands for it, whatever the pair's own container cell holds.
 *
 * @param {string} [o.partnerDesign] the design this label reads after the switch
 * @returns {null|{design:string, unplaced?:boolean}} `design` is '' when the
 *   sale is on record under the bale's own design, else the design it is on
 *   record under; `unplaced` = it could be another bale's, and cannot be told
 */
function soldOnRecord(x, { moves, current, all, own, twoDesigns, partnerDesign }) {
  const id = identityOf(x.rows);
  const C = upper(id.container);
  const N = numKey(id.baleNo);
  const outside = (all || []).filter((r) => !own.has(String(r.rowIndex)) && str(r.packageNo) && numKey(r.packageNo) === N);
  for (const m of moves || []) {
    if (!m || !SOLD_KINDS.has(lower(m.kind))) continue;
    const cur = current(m);
    if (numKey(cur.baleNo) !== N) continue;
    const c = upper(cur.container);
    if (c && C && c !== C) continue; // another container: another bale
    const siblings = outside.filter((r) => upper(r.design) === upper(cur.design)
      && (!c || !upper(r.arrivalBatch) || upper(r.arrivalBatch) === c));
    if (upper(cur.design) === upper(id.design)) {
      if (c && C) return { design: '' };
      const explained = siblings.some((r) => statusOf(r) === 'sold');
      if (!explained) return { design: '' };
      if (twoDesigns && !c) return { design: '', unplaced: true };
      continue;
    }
    if (!siblings.length) return { design: str(cur.design) };
    if (twoDesigns && !c && upper(cur.design) === upper(partnerDesign)) return { design: '', unplaced: true };
  }
  return null;
}

/* ── the rule ────────────────────────────────────────────────────────── */

/**
 * Does a waiting request name this bale (number, and its store when the
 * request states one)? A transfer states both its stores
 * (`baleEditService.requestNamesBale`), so a bale an open transfer has
 * already delivered is still named by it.
 */
function namesBale(aj, bale) {
  const n = baleEdit.requestNamesBale(aj, bale.label);
  if (!n) return false;
  if (!n.warehouses.length) return true;
  const stores = new Set(storesOf(bale.rows).map(upper));
  return n.warehouses.some((w) => stores.has(upper(w)));
}

const others = (pending, selfRequestId) => (pending || []).filter((p) => p && p.actionJSON
  && !(selfRequestId && String(p.requestId) === String(selfRequestId)));

function transferNaming(pending, bale, selfRequestId) {
  return others(pending, selfRequestId).find((p) => p.actionJSON.action === 'transfer_stock' && namesBale(p.actionJSON, bale)) || null;
}

function requestNaming(pending, bale, selfRequestId) {
  return others(pending, selfRequestId).find((p) => p.actionJSON.action !== 'transfer_stock'
    && !RECEIVE_ACTIONS.has(p.actionJSON.action) && namesBale(p.actionJSON, bale)) || null;
}

/** How a waiting request is named in a sentence: `transfer 12Dec·03`, `request R-4F72 (sale bale)`. */
function refOf(p) {
  const cards = require('./approvalCards');
  if (p.actionJSON.action === 'transfer_stock') return `transfer ${cards.shortTransferRef(p.requestId) || cards.shortRequestRef(p.requestId)}`;
  return `request ${cards.shortRequestRef(p.requestId)} (${String(cards.actionLabel(p.actionJSON.action) || 'request')})`;
}

const no = (code, reason, extra = {}) => ({ code, reason, ...extra });

/**
 * THE RULE (spec section 3): may these two bales be switched? Pure: the
 * caller reads the sheet, the waiting requests and the bale history.
 *
 * Returns null when they may, else the FIRST reason: `{code, reason}` where
 * `reason` completes "A switch is not possible: …" and "Nothing was
 * changed: …". `wait` marks a reason that passes by itself (a request to
 * decide, a load to receive); every other reason is for good.
 *
 * @param {object} p
 * @param {{label:string, rows:Array<object>}} p.a  the bale the admin opened
 * @param {{label:string, rows:Array<object>}} p.b  the bale that carries the typed number
 * @param {Array<object>} p.pending  approvalQueueRepository.getAllPending()
 * @param {Array<object>} p.moves    baleMovementsRepository.getAllStrict()
 * @param {Array<object>} [p.all]    every Inventory row (for `taken`, below)
 * @param {string} [p.selfRequestId] the switch's own request, at approval
 * @param {number} [p.now]           the clock, for a dispatch in progress
 */
function ruleProblem({ a, b, pending, moves, all, selfRequestId, now = Date.now() } = {}) {
  const both = [a, b];
  if (!a || !b || !(a.rows || []).length || !(b.rows || []).length) return no('absent', 'one of the two bales is not on the sheet.');
  if (numKey(a.label) === numKey(b.label)) return no('same_number', `${a.label} is the number this bale has now.`);
  const current = baleRenumber.resolver(moves || []);
  const own = new Set([...a.rows, ...b.rows].map((r) => String(r.rowIndex)));
  const twoDesigns = upper(identityOf(a.rows).design) !== upper(identityOf(b.rows).design);

  // 1 · the number a bale takes is not already ANOTHER bale of its design.
  // An old, sold-out bale of another design under the same number stops
  // nothing (baleFor). But when that old bale has the design of the bale that
  // is about to take the number, the two would be filed as one bale from then
  // on (design | number | container): its sale would read as this bale's.
  if (twoDesigns) {
    for (const [x, y] of [[a, b], [b, a]]) {
      const id = { ...identityOf(x.rows), baleNo: y.label };
      const row = (all || []).find((r) => !own.has(String(r.rowIndex)) && str(r.packageNo)
        && sameIdentity({ design: r.design, baleNo: r.packageNo, container: r.arrivalBatch }, id));
      const where = row ? [str(row.warehouse), statusOf(row) === 'available' ? '' : statusOf(row).replace('_', ' ')].filter(Boolean).join(', ') : '';
      if (row) {
        return no('taken', `another bale ${y.label} of design ${id.design || '?'} is already on the sheet${where ? ` (${where})` : ''}. After a switch the two would read as one bale.`);
      }
    }
  }

  // 2 · every than on the shelf, nothing ever sold.
  const soldReason = (x) => `a than of ${x.label} was sold. It needs two bales nothing was ever sold from.`;
  for (const x of both) {
    if (x.rows.some((r) => statusOf(r) === 'sold' || str(r.soldTo) || str(r.soldDate))) return no('sold', soldReason(x));
  }
  for (const x of both) {
    if (x.rows.some((r) => statusOf(r) === 'in_transit')) {
      const t = transferNaming(pending, x, selfRequestId);
      return no('transit', `bale ${x.label} is on the road${t ? ` (${refOf(t)})` : ''}. Switch after it is received.`,
        { wait: true, requestId: t ? t.requestId : undefined });
    }
  }
  for (const x of both) {
    const odd = x.rows.find((r) => statusOf(r) !== 'available');
    if (odd) return no('status', `a than of ${x.label} is not on the shelf (${statusOf(odd)}).`);
  }
  // The history, per bale, through the reader that follows an earlier number
  // of the same bale and leaves another bale's rows where they are.
  for (const [x, y] of [[a, b], [b, a]]) {
    const rec = soldOnRecord(x, { moves, current, all, own, twoDesigns, partnerDesign: identityOf(y.rows).design });
    if (rec) {
      if (rec.unplaced) {
        return no('sold', `a sale of a bale ${x.label} is on record with no container named, and cannot be told from this bale's. It needs two bales nothing was ever sold from.`);
      }
      return no('sold', rec.design
        ? `a than of ${x.label} was sold (on record under design ${rec.design}). It needs two bales nothing was ever sold from.`
        : soldReason(x));
    }
  }
  for (const x of both) {
    const t = transferNaming(pending, x, selfRequestId);
    if (t) {
      // An admin's own dispatch notes its bales on the transfer before it
      // moves them (`pendingDispatch`, marked `direct`). For a few seconds
      // that note is a dispatch in progress. One left behind (the bot
      // stopped in between) is drawn by no card, and what to do with it
      // depends on where the bales are: Data Health (C15) looks and says.
      const pd = t.actionJSON.pendingDispatch;
      const direct = !!(pd && pd.direct);
      const at = direct ? Date.parse(String(pd.submittedAt || '')) : NaN;
      const running = direct && Number.isFinite(at) && (now - at) < DISPATCH_GRACE_MS;
      let reason = `${refOf(t)} is open and names bale ${x.label}.`;
      if (running) reason = `${refOf(t)} is being dispatched right now and names bale ${x.label}. Try again in a few minutes.`;
      else if (direct) reason = `${refOf(t)} is open and names bale ${x.label}: its dispatch was started and did not finish. 🩺 Data Health says what to do with that transfer.`;
      return no('transfer', reason, { wait: true, requestId: t.requestId });
    }
  }

  // 3 · one store.
  for (const x of both) {
    const st = storesOf(x.rows);
    if (st.length > 1) return no('stores', `bale ${x.label} has thans in two stores (${st.join(', ')}). It needs both bales in one store.`);
  }
  const sa = storesOf(a.rows)[0] || '';
  const sb = storesOf(b.rows)[0] || '';
  if (upper(sa) !== upper(sb)) return no('stores', `${a.label} is at ${sa || 'no store'} and ${b.label} at ${sb || 'no store'}. It needs both bales in one store.`);

  // 4 · one container, one receipt (or, with no receipt named, one received date).
  const ca = distinct(a.rows.map((r) => r.arrivalBatch));
  const cb = distinct(b.rows.map((r) => r.arrivalBatch));
  if (ca.length !== 1 || cb.length !== 1 || upper(ca[0]) !== upper(cb[0])) {
    return no('containers', `${a.label} is from ${ca.filter(Boolean).join(' and ') || 'no container'} and ${b.label} from ${cb.filter(Boolean).join(' and ') || 'no container'}.`);
  }
  // A row that names no receipt is placed by its received date: the date of
  // a row that names the receipt, or, when no row names one, one date for all.
  const pair = [...a.rows, ...b.rows];
  const named = distinct(pair.map((r) => r.grnId)).filter(Boolean);
  const datesNamed = new Set(pair.filter((r) => str(r.grnId)).map((r) => str(r.dateReceived)));
  const datesBlank = distinct(pair.filter((r) => !str(r.grnId)).map((r) => r.dateReceived));
  if (named.length > 1 || (named.length ? datesBlank.some((d) => !datesNamed.has(str(d))) : datesBlank.length !== 1)) {
    return no('receipts', `${a.label} and ${b.label} came in on two receipts.`);
  }

  // 5 · nothing waiting names either bale.
  for (const x of both) {
    const p = requestNaming(pending, x, selfRequestId);
    if (p) return no('open_request', `${refOf(p)} is waiting and names bale ${x.label}. Decide it first.`, { wait: true, requestId: p.requestId });
  }

  // 6 · the two do not read the same.
  if (sameReading(describe(a.rows), describe(b.rows))) return no('same', `${a.label} and ${b.label} read the same on the sheet: design, shades, lengths and prices.`);
  return null;
}

/**
 * The door's question (spec section 4, step 2): the typed number is on
 * another row of the sheet. Is that another bale this one can be switched
 * with? Reads the bale history only once the number is found on another bale.
 *
 * @param {object} p
 * @param {Array<object>} p.all      inventoryRepository.getAll(true)
 * @param {Array<object>} p.pending  approvalQueueRepository.getAllPending()
 * @param {string} p.typed           the typed number (normalised)
 * @param {{packageNo:string, warehouse:string, baleKey:string}} p.self the bale on the card
 * @param {() => Promise<Array<object>>} [p.loadMoves] default: the strict history read
 * @param {string|number} [p.askerId] the person at the door; when given, they must be able to ask
 * @returns {Promise<{ok:true, a:{label:string, rows:Array<object>}, b:{label:string, rows:Array<object>}}
 *   | {ok:false, code:string, line:string}>} `line` is the one sentence shown
 */
async function judge({ all, pending, typed, self, loadMoves, askerId } = {}) {
  const fail = (code, reason) => ({ ok: false, code, line: `A switch is not possible: ${reason}` });
  if (askerId !== undefined && !onAdminList(askerId)) return fail('asker', NOT_ON_LIST);
  const mine = baleFor(all, self.packageNo, { warehouse: self.warehouse, baleKey: self.baleKey });
  if (!mine.ok && mine.code === 'absent') return fail('changed', `bale ${str(self.packageNo)} is not on the sheet as this card shows it. Open ✏️ Edit Bale again.`);
  const twoBales = (number, res) => (res.shelf
    ? `two bales on the shelf carry the number ${number} (${res.stores.join(', ')}). It needs one bale on each number.`
    : `the sheet holds more than one bale ${number} of the same design and container (${res.stores.join(', ')}). It needs one bale on each number.`);
  if (!mine.ok) return fail(mine.code, twoBales(str(self.packageNo), mine));

  const k = numKey(typed);
  const exact = (all || []).filter((r) => str(r.packageNo) && numKey(r.packageNo) === k);
  if (!exact.length) {
    const d = digitsKey(typed);
    const hit = (all || []).find((r) => str(r.packageNo) && d && digitsKey(r.packageNo) === d);
    return fail('digits', `${typed} only matches ${hit ? str(hit.packageNo) : 'another number'} by its digits.`);
  }
  const partner = baleFor(all, typed, null);
  if (!partner.ok) {
    if (partner.code === 'no_shelf') return fail('no_shelf', `no bale on the shelf carries ${typed}.`);
    return fail(partner.code, twoBales(typed, partner));
  }
  const a = { label: mine.label, rows: mine.rows };
  const b = { label: partner.label, rows: partner.rows };
  let moves;
  try {
    moves = await (loadMoves || (() => require('../repositories/baleMovementsRepository').getAllStrict()))();
  } catch (e) {
    logger.warn(`baleSwitch.judge: history read failed — ${e.message}`);
    return { ok: false, code: 'unreadable', line: UNREADABLE_LINE };
  }
  const problem = ruleProblem({ a, b, pending, moves, all });
  if (problem) return fail(problem.code, problem.reason);
  return { ok: true, a, b };
}

/* ── the request ─────────────────────────────────────────────────────── */

/** One row as the request stores it: what the approval compares the sheet with. */
const slim = (r) => ({
  rowIndex: r.rowIndex, baleUid: str(r.baleUid), thanNo: Number(r.thanNo) || 0, yards: Number(r.yards) || 0,
  status: statusOf(r), packageNo: str(r.packageNo), design: str(r.design), shade: str(r.shade),
  warehouse: str(r.warehouse), arrivalBatch: str(r.arrivalBatch), grnId: str(r.grnId),
  dateReceived: str(r.dateReceived), pricePerYard: Number(r.pricePerYard) || 0,
});

const storedBale = (bale) => ({ packageNo: str(bale.label), rows: [...bale.rows].sort(byThan).map(slim) });
const rowsOf = (stored) => (stored && Array.isArray(stored.rows) ? stored.rows : []);

/**
 * The request a switch raises. It carries both bales' rows exactly as the
 * card showed them, and both photos. `packageNos` is what every other door's
 * hold reads (baleEditService.requestNamesBale), so a waiting switch holds
 * both numbers with no door knowing about switches.
 *
 * @param {object} p
 * @param {{label:string, rows:Array<object>}} p.a
 * @param {{label:string, rows:Array<object>}} p.b
 * @param {Array<{bale:string, file_id:string, kind:string}>} p.photos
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
    packageNos: [str(a.label), str(b.label)],
    photos: (photos || []).map((p) => ({ bale: str(p.bale), file_id: str(p.file_id), kind: p.kind === 'document' ? 'document' : 'photo' })),
    requestedBy: String(userId || ''),
  };
}

/** Too large for the request's cell? (Two very long bales.) */
const tooLarge = (aj) => JSON.stringify(aj || {}).length > MAX_REQUEST_CHARS;

/**
 * Does a live row still carry the id it was stored with? A legacy row has no
 * id of its own: it is read as a stand-in for its position
 * (`BAL-LEGACY-<row>`), and any door may give it a real id later (a
 * transfer's dispatch, the back-fill script). Such a row is compared by its
 * position and its other cells; an id that appeared since changes nothing.
 */
const sameUid = (live, stored) => str(live.baleUid) === str(stored.baleUid)
  || str(stored.baleUid) === `BAL-LEGACY-${stored.rowIndex}`;

/** Are a bale's rows on the sheet exactly the rows a card or a request holds? Null when they are. */
function notAsStored(stored, live) {
  const want = rowsOf(stored);
  if (!live || !live.ok) return live && live.code === 'two_bales' ? 'another bale carries its number now' : 'it is no longer on the sheet under that number';
  if (live.rows.length !== want.length) return `it had ${want.length} thans, now ${live.rows.length}`;
  const byIndex = new Map(live.rows.map((r) => [String(r.rowIndex), r]));
  for (const s of want) {
    const l = byIndex.get(String(s.rowIndex));
    if (!l) return `than ${s.thanNo} is no longer on row ${s.rowIndex}`;
    const same = sameUid(l, s) && (Number(l.thanNo) || 0) === s.thanNo && (Number(l.yards) || 0) === s.yards
      && statusOf(l) === s.status && numKey(l.packageNo) === numKey(s.packageNo) && upper(l.design) === upper(s.design)
      && shadeWords.sameShade(l.shade, s.shade) && upper(l.warehouse) === upper(s.warehouse)
      && upper(l.arrivalBatch) === upper(s.arrivalBatch) && str(l.grnId) === str(s.grnId);
    if (!same) return `than ${s.thanNo} on row ${s.rowIndex} changed`;
  }
  return null;
}

/** The bale a stored bale stands for, as the sheet holds it now. */
function liveBale(stored, fresh) {
  const first = rowsOf(stored)[0];
  if (!first) return { ok: false, code: 'absent' };
  return baleFor(fresh, stored.packageNo, {
    warehouse: first.warehouse,
    baleKey: baleKeyOf(first.design, first.packageNo, first.arrivalBatch),
  });
}

/* ── cards ───────────────────────────────────────────────────────────── */

/** The two blocks every card of a switch shows: now, and after. Plain text. */
function blocks(aj, { before = 'On the sheet now', after = 'After the switch' } = {}) {
  const A = str(aj.a && aj.a.packageNo);
  const B = str(aj.b && aj.b.packageNo);
  const da = describe(rowsOf(aj.a));
  const db = describe(rowsOf(aj.b));
  const withPrice = pricesDiffer(da, db);
  const head = `🏭 ${aj.warehouse || '?'}${aj.arrivalBatch ? ` · 🚢 ${aj.arrivalBatch}` : ''}`;
  return {
    A, B, da, db, withPrice, head,
    text: `${head}\n\n${before}\n${line(A, da, withPrice)}\n${line(B, db, withPrice)}\n\n${after}\n${line(A, db, withPrice)}\n${line(B, da, withPrice)}`,
  };
}

/**
 * The door's card (the layout the owner approved on 15-Dec-2026; nothing is
 * drawn above it). Plain text: the flow escapes it for Markdown.
 * @param {object} aj      payloadFor(...) (photos as held so far)
 * @param {string} [ask]   the bale whose photo is asked for now ('' = none)
 */
function doorCard(aj, ask = '') {
  const v = blocks(aj);
  const have = new Set((aj.photos || []).map((p) => numKey(p.bale)));
  const mark = (n) => `📷 ${n} ${have.has(numKey(n)) ? '✅' : '❗'}`;
  let t = `🔁 Switch two bales\n${v.text}\n\nNothing was ever sold from either bale.\nStock totals do not change.`;
  if (v.withPrice) t += '\nThe price stays with the cloth.';
  t += `\n\n${mark(v.A)} · ${mark(v.B)}`;
  if (ask) t += `\nSend a photo of bale ${ask}: its label and the cloth inside.`;
  return t;
}

/**
 * The card the other admin is sent, and its copy in 🛂 Approvals and the
 * reminder. Plain text. `chips`: the card sits in 🛂 Approvals, where the two
 * photos open from the chips under it (in a chat they are the messages above).
 */
function approvalSummary(aj, { decided = false, chips = false } = {}) {
  const v = blocks(aj, decided ? { before: 'When it was sent', after: 'The switch asked for' } : {});
  let t = `🔁 Switch two bales\n${v.text}`;
  if (v.withPrice) t += '\n\nThe price stays with the cloth.';
  if (decided) return t;
  const n = (aj.photos || []).length;
  t += `\n\n${n >= 2 ? `📷 Two photos ${chips ? 'below' : 'above'}: bale ${v.A}, bale ${v.B}.` : '⚠️ The two photos are missing.'}`;
  t += '\nChecked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.';
  return t;
}

/** One line for lists (📨 My Requests, the status card). */
function oneLine(aj) {
  return `${str(aj.a && aj.a.packageNo) || '?'} ⇄ ${str(aj.b && aj.b.packageNo) || '?'} · ${aj.warehouse || '?'}`;
}

/** The pictures of a request, for the forward to admins, the inbox chips and the reminder. */
function photosOf(aj) {
  return (Array.isArray(aj && aj.photos) ? aj.photos : []).filter((p) => p && p.file_id).map((p) => ({
    bale: str(p.bale), fileId: p.file_id, kind: p.kind === 'document' ? 'document' : 'photo',
    caption: `📷 Bale ${str(p.bale)}: its label and the cloth, for the switch of ${str(aj.a && aj.a.packageNo)} and ${str(aj.b && aj.b.packageNo)}`,
    label: `📷 Bale ${str(p.bale)}`,
  }));
}

/** The two lines that say what each number holds after the switch. */
function nowLines(aj) {
  const v = blocks(aj);
  return [`${v.A} is now ${line('', v.db, v.withPrice).replace(/^ · /, '')}`, `${v.B} is now ${line('', v.da, v.withPrice).replace(/^ · /, '')}`];
}

/* ── the freeze ──────────────────────────────────────────────────────── */

/**
 * EDB-4 (owner, 20-Dec-2026) — the sale correction (services/baleSaleMove)
 * freezes its two bales exactly as a switch does. Its action is named here
 * as a string because baleSaleMove requires this module, not the other way
 * round.
 */
const SALE_MOVE_ACTION = 'move_bale_sales';
/** The requests that hold both of their bales while they wait. */
const HOLDING_ACTIONS = new Set([ACTION, SALE_MOVE_ACTION]);

/** What holds a bale, in the words of the freeze messages. */
function holdWords(action) {
  return action === SALE_MOVE_ACTION
    ? { what: 'a sale correction', short: 'the correction' }
    : { what: 'a bale switch', short: 'the switch' };
}

/**
 * The waiting requests that freeze their bales (a bale switch, and since
 * EDB-4 a sale correction), other than `exceptRequestId`. The name is kept:
 * every caller asks "what holds this bale".
 */
function waitingSwitches(pending, exceptRequestId) {
  return others(pending, exceptRequestId).filter((p) => HOLDING_ACTIONS.has(p.actionJSON.action));
}

/**
 * EVERYTHING ELSE WAITS FOR THE SWITCH (spec section 6): the request being
 * approved names a bale that a waiting switch names. Called once by the
 * executor, before any action runs, on the waiting list it has just read.
 * A switch does not hold itself, and a receipt adds rows and names no bale
 * on the shelf.
 *
 * @param {{pending:Array<object>, requestId:string, aj:object}} p
 * @returns {null|{message:string, requestId:string}}
 */
function freezeProblem({ pending, requestId, aj } = {}) {
  // A switch and a sale correction each have their own rule against a
  // waiting request that names their bales (requestNaming): neither is held here.
  if (!aj || HOLDING_ACTIONS.has(aj.action) || RECEIVE_ACTIONS.has(aj.action)) return null;
  try {
    for (const sw of waitingSwitches(pending, requestId)) {
      // EDB-4 (review) — a store rename names no bale, yet it moves every row
      // of the store to another name: the hold, which is read by store, would
      // be lifted in silence (and the waiting request could then only be
      // refused as "not as it was sent"). The rename waits for the decision.
      if (aj.action === 'rename_warehouse') {
        const store = upper(sw.actionJSON.warehouse);
        if (!store || store !== upper(aj.oldName)) continue;
        const w = holdWords(sw.actionJSON.action);
        return {
          requestId: sw.requestId,
          message: `Nothing was changed: ${w.what} at ${str(sw.actionJSON.warehouse)} is still waiting (${require('./approvalCards').shortRequestRef(sw.requestId)}), and it names the store. Decide ${w.short} first, then approve this again.`,
        };
      }
      for (const stored of [sw.actionJSON.a, sw.actionJSON.b]) {
        const label = str(stored && stored.packageNo);
        if (!label) continue;
        const n = baleEdit.requestNamesBale(aj, label);
        if (!n) continue;
        const store = upper(sw.actionJSON.warehouse);
        if (n.warehouses.length && store && !n.warehouses.some((w) => upper(w) === store)) continue;
        const w = holdWords(sw.actionJSON.action);
        return {
          requestId: sw.requestId,
          message: `Nothing was changed: bale ${label} is in ${w.what} that is still waiting (${require('./approvalCards').shortRequestRef(sw.requestId)}). Decide ${w.short} first, then approve this again.`,
        };
      }
    }
  } catch (e) {
    // This runs in front of EVERY approval: a waiting row it cannot read
    // (a cell edited by hand) must not stop them all. Such a switch cannot
    // be approved either (its own approval refuses a request it cannot read).
    logger.error(`baleSwitch.freezeProblem: could not be worked out for ${requestId} — ${e.message}`);
  }
  return null;
}

/**
 * The same hold for a stock change that is not an approval (a transfer's
 * dispatch, receipt or return): are any of these bale numbers, in this
 * store, named by a waiting switch? Reads the waiting requests itself; a
 * failed read is a refusal (nothing moves on a guess).
 *
 * @param {Array<string|number>} numbers
 * @param {string} store  the store the bales' rows sit in
 * @param {{verb?:string}} [opts] the word for "what did not happen" (default "moved")
 * @returns {Promise<null|{message:string, requestId?:string}>}
 */
async function frozenProblem(numbers, store, { verb = 'moved' } = {}) {
  const list = (numbers || []).map(str).filter(Boolean);
  if (!list.length) return null;
  let pending;
  try {
    pending = await require('../repositories/approvalQueueRepository').getAllPending();
  } catch (e) {
    logger.warn(`baleSwitch.frozenProblem: queue read failed — ${e.message}`);
    return { message: `Nothing was ${verb}: the open requests could not be checked just now. Try again in a minute.` };
  }
  const keys = new Set(list.map(numKey));
  for (const sw of waitingSwitches(pending, null)) {
    const st = upper(sw.actionJSON.warehouse);
    if (st && str(store) && st !== upper(store)) continue;
    for (const stored of [sw.actionJSON.a, sw.actionJSON.b]) {
      const label = str(stored && stored.packageNo);
      if (label && keys.has(numKey(label))) {
        const w = holdWords(sw.actionJSON.action);
        return {
          requestId: sw.requestId,
          message: `Nothing was ${verb}: bale ${label} is in ${w.what} that is still waiting (${require('./approvalCards').shortRequestRef(sw.requestId)}). It is free once an admin has approved or rejected ${w.short}.`,
        };
      }
    }
  }
  return null;
}

/**
 * The bale numbers that waiting switches hold in one store, for a screen on
 * which a person picks bales: the hold is then seen BEFORE the work is done
 * (a truck loaded, a photo taken). `{<number key>: 'R-4F72'}`; read it with
 * `heldRef`. A failed read gives none: the stock change itself asks again
 * (`frozenProblem`) and refuses on a failed read.
 * @param {string} store
 * @param {{strict?:boolean}} [opts] `strict`: a failed read throws (for a
 *   caller that must not take "could not read" for "nothing is held")
 * @returns {Promise<Object<string,string>>}
 */
async function frozenNumbers(store, { strict = false } = {}) {
  const out = {};
  // EDB-4 — which kind of request holds each number, for the screen's words
  // (`heldWords`). Not enumerable: the map itself stays `{<number>: <ref>}`,
  // which callers compare and copy as it is.
  const kinds = {};
  Object.defineProperty(out, 'kinds', { value: kinds, enumerable: false });
  let pending;
  try {
    pending = await require('../repositories/approvalQueueRepository').getAllPending();
  } catch (e) {
    logger.warn(`baleSwitch.frozenNumbers: queue read failed — ${e.message}`);
    if (strict) throw e;
    return out;
  }
  try {
    for (const sw of waitingSwitches(pending, null)) {
      const st = upper(sw.actionJSON.warehouse);
      if (st && str(store) && st !== upper(store)) continue;
      for (const stored of [sw.actionJSON.a, sw.actionJSON.b]) {
        const k = numKey(stored && stored.packageNo);
        if (!k) continue;
        out[k] = require('./approvalCards').shortRequestRef(sw.requestId);
        kinds[k] = sw.actionJSON.action;
      }
    }
  } catch (e) { logger.warn(`baleSwitch.frozenNumbers: ${e.message}`); }
  return out;
}

/** The reference of the waiting switch that holds this number, or ''. */
const heldRef = (held, number) => (held && held[numKey(number)]) || '';

/**
 * EDB-4 — the words for the request that holds this number in a map from
 * `frozenNumbers` ({what, short}, as `holdWords`). A map without its kinds
 * (an older object, a copy) answers the switch's words, as before EDB-4.
 * @param {Object<string,string>} held
 * @param {string|number} number
 * @returns {{what:string, short:string}}
 */
function heldWords(held, number) {
  const kinds = held && held.kinds;
  return holdWords(kinds ? kinds[numKey(number)] : ACTION);
}

/* ── the approval ────────────────────────────────────────────────────── */

/**
 * Two different admins from Railway ADMIN_IDS stand behind a switch. Null
 * when they do; else the sentence says which side fails (an asker who is an
 * admin by the Users sheet alone can never be approved: say so, do not
 * send every approver looking for "a second admin").
 */
function pairProblem(askerId, approverId) {
  const a = String(askerId || '');
  const b = String(approverId || '');
  if (!a || !onAdminList(a)) {
    return `Nothing was changed: the person who asked for this switch is not on the bot's own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list raises the switch again.`;
  }
  if (!b || a === b || !onAdminList(b)) return 'Nothing was changed: a switch needs a second admin.';
  return null;
}

/**
 * Has this request's switch already been written? Any ONE witness is enough:
 *   mark     the request carries its done mark;
 *   history  the bale history holds a `switch` row written for this request;
 *   rows     every stored row, at its own row, still has its id, than
 *            number, design, shade, length and container, and now carries
 *            the PARTNER's number (the store is not compared: a warehouse
 *            may have been renamed since).
 */
function witnesses({ aj, fresh, moves, requestId }) {
  const mark = !!(aj && aj.apply && aj.apply.doneAt);
  const user = `approval:${requestId}`;
  const history = (moves || []).some((m) => m && lower(m.kind) === KIND && str(m.user) === user);
  const A = str(aj && aj.a && aj.a.packageNo);
  const B = str(aj && aj.b && aj.b.packageNo);
  const byIndex = new Map((fresh || []).map((r) => [String(r.rowIndex), r]));
  const carries = (stored, partner) => rowsOf(stored).length > 0 && rowsOf(stored).every((s) => {
    const l = byIndex.get(String(s.rowIndex));
    return !!l && sameUid(l, s) && (Number(l.thanNo) || 0) === s.thanNo
      && (Number(l.yards) || 0) === s.yards && upper(l.design) === upper(s.design)
      && shadeWords.sameShade(l.shade, s.shade) && upper(l.arrivalBatch) === upper(s.arrivalBatch)
      && numKey(l.packageNo) === numKey(partner);
  });
  const rows = !!A && !!B && carries(aj.a, B) && carries(aj.b, A);
  return { mark, history, rows, any: mark || history || rows };
}

/** The history rows of one switch, and the Current cells that come down. Builders only: nothing is written here. */
function historyPlan({ aj, moves, requestId, now, today }) {
  const repo = require('../repositories/baleMovementsRepository');
  const A = str(aj.a.packageNo);
  const B = str(aj.b.packageNo);
  const ra = rowsOf(aj.a);
  const rb = rowsOf(aj.b);
  const da = describe(ra);
  const db = describe(rb);
  const container = str(aj.arrivalBatch);
  const state = `available @ ${str(aj.warehouse)}`;
  const user = `approval:${requestId}`;
  const firstShade = (rows) => str(([...rows].sort(byThan)[0] || {}).shade);
  const switchRow = (label, partner, holds, holdsRows, had) => repo.rowOf({
    movedOn: today, baleNo: label, design: holds.design, shade: firstShade(holdsRows), container,
    thans: holds.thans, fromState: state, toState: state, kind: KIND,
    ref: `with ${partner} | was ${had.thans}t`, user,
  }, now, true);
  const rows = [
    switchRow(A, B, db, rb, da),
    switchRow(B, A, da, ra, db),
  ];
  // Only when the designs differ: the label's earlier rows follow it to the
  // design it reads now. A `renumber` row with the number unchanged, and no
  // Current flag (the switch row is the bale's current row).
  if (upper(da.design) !== upper(db.design)) {
    const link = (label, holds, was) => repo.rowOf({
      movedOn: today, baleNo: label, design: holds.design, shade: '', container,
      thans: holds.thans, fromState: state, toState: state, kind: baleRenumber.KIND,
      ref: `was ${label} | ${was.design}`, user,
    }, now, false);
    rows.unshift(link(A, db, da), link(B, da, db));
  }
  // The flag comes down on every older row of both labels, under the design
  // each read before and the design it reads now.
  const current = baleRenumber.resolver(moves || []);
  const ids = [
    { design: da.design, baleNo: A, container }, { design: db.design, baleNo: A, container },
    { design: db.design, baleNo: B, container }, { design: da.design, baleNo: B, container },
  ];
  const mine = (id) => ids.some((x) => upper(x.design) === upper(id.design) && numKey(x.baleNo) === numKey(id.baleNo)
    && upper(x.container) === upper(id.container));
  const stale = (moves || []).filter((m) => m && m.current
    && (mine({ design: m.design, baleNo: m.baleNo, container: m.container }) || mine(current(m))));
  return { ops: [...stale.map((m) => repo.currentOp(m.rowIndex, false)), repo.appendOp(rows)], rows: rows.length, cleared: stale.length };
}

/** The audit line: both bales before and after, every row, both photos, both admins. */
function auditPayload({ aj, requestId, requestedBy, approvedBy, cells }) {
  const v = blocks(aj);
  const side = (d) => ({ design: d.design, shades: d.shades, thans: d.thans, yards: d.yards, prices: d.prices });
  const rowsFor = (stored) => rowsOf(stored).map((r) => ({ row: r.rowIndex, id: r.baleUid, than: r.thanNo, yards: r.yards }));
  return {
    requestId, warehouse: aj.warehouse, container: aj.arrivalBatch || '',
    a: { number: v.A, before: side(v.da), after: side(v.db), rows: rowsFor(aj.a), nowNumbered: String(cells.b) },
    b: { number: v.B, before: side(v.db), after: side(v.da), rows: rowsFor(aj.b), nowNumbered: String(cells.a) },
    photos: (aj.photos || []).map((p) => ({ bale: p.bale, file_id: p.file_id, kind: p.kind })),
    requestedBy: String(requestedBy || ''), approvedBy: String(approvedBy || ''),
  };
}

/**
 * The number of each bale as the sheet STORES it (a number cell stays a
 * number, a text cell stays text: `0756` must not become 756). A bale whose
 * rows hold its number in two forms stops the switch.
 * @returns {Promise<{ok:true, a:*, b:*}|{ok:false, reason:string}>}
 */
async function storedForms(liveA, liveB) {
  const inventoryRepository = require('../repositories/inventoryRepository');
  const raw = await inventoryRepository.storedBaleNumbers();
  const formOf = (bale) => {
    const vals = bale.rows.map((r) => raw.get(Number(r.rowIndex)));
    const first = vals[0];
    if (first === undefined || first === null || first === '' || numKey(first) !== numKey(bale.label)) {
      return { reason: `bale ${bale.label} is not as the sheet showed it a moment ago.` };
    }
    const odd = bale.rows.filter((r, i) => typeof vals[i] !== typeof first || vals[i] !== first);
    if (odd.length) {
      return { reason: `the number of bale ${bale.label} is stored in two forms on the sheet (rows ${[bale.rows[0], ...odd].map((r) => r.rowIndex).join(', ')}). Make them the same in the sheet first.` };
    }
    return { value: first };
  };
  const fa = formOf(liveA);
  if (fa.reason) return { ok: false, reason: fa.reason };
  const fb = formOf(liveB);
  if (fb.reason) return { ok: false, reason: fb.reason };
  return { ok: true, a: fa.value, b: fb.value };
}

/**
 * Apply an approved switch (the executor's half; spec section 5).
 *
 * Locks, in this order and never taken twice: the request's own (the
 * executor holds it), `bulk_receive_goods`, `dispatch-wh:<store>`,
 * `withDetails(request)`, `bale-movements`. Inside them only builders of
 * cells and rows are called: none of baleMovementsRepository.append,
 * updateActionJSON, applyBaleEdit or baleRenumber.record (each would wait
 * for itself).
 *
 * @param {object} p
 * @param {string} p.requestId
 * @param {object} p.aj           the request's actionJSON, as read at this tap
 * @param {string} p.requestedBy  the asking admin's id
 * @param {string} p.approvedBy   the approving admin's id
 * @returns {Promise<{ok:true, note:string, afterClosed:Function}|{ok:false, message:string}>}
 */
function applyApproved(p) {
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  const store = lower(p && p.aj && p.aj.warehouse);
  return mutex.runExclusive('bulk_receive_goods', () =>
    mutex.runExclusive(`dispatch-wh:${store}`, () =>
      approvalQueueRepository.withDetails(p.requestId, () =>
        mutex.runExclusive('bale-movements', () => applyLocked(p)))));
}

async function applyLocked({ requestId, aj, requestedBy, approvedBy }) {
  const sheets = require('../repositories/sheetsClient');
  const inventoryRepository = require('../repositories/inventoryRepository');
  const approvalQueueRepository = require('../repositories/approvalQueueRepository');
  const movesRepo = require('../repositories/baleMovementsRepository');
  const auditLogRepository = require('../repositories/auditLogRepository');

  if (!rowsOf(aj && aj.a).length || !rowsOf(aj && aj.b).length) {
    return refuse('Nothing was changed: this request does not say which two bales to switch. Reject it and raise the switch again.');
  }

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
  // The request as the sheet holds it now (an earlier tap may have marked it).
  const self = pending.find((x) => String(x.requestId) === String(requestId));
  if (!self || !self.actionJSON || self.actionJSON.action !== ACTION) {
    return refuse('Nothing was changed: this request is no longer waiting on the approvals sheet.');
  }
  const req = self.actionJSON;
  if (!rowsOf(req.a).length || !rowsOf(req.b).length) {
    return refuse('Nothing was changed: this request does not say which two bales to switch. Reject it and raise the switch again.');
  }
  const A = str(req.a.packageNo);
  const B = str(req.b.packageNo);

  // 3 · already done? Then nothing is written to stock: the request is closed.
  const seen = witnesses({ aj: req, fresh, moves, requestId });
  if (seen.any) {
    if (!seen.mark) {
      // Another writer of the request's cell lost the mark: put it back, so
      // a rejection is refused by the request itself. Best effort.
      try {
        const at = new Date().toISOString();
        const op = await approvalQueueRepository.actionJSONOp(requestId, { apply: { token: 'restored', by: '', at, doneAt: at, restored: true } });
        if (op) await sheets.atomicWrite([op]);
      } catch (e) { logger.warn(`baleSwitch: ${requestId} done mark not restored — ${e.message}`); }
    }
    logger.info(`switch_bales: ${requestId} was already written (${['mark', 'history', 'rows'].filter((w) => seen[w]).join(', ')}); closed by ${approvedBy}, nothing written to stock`);
    // The admin whose Approve wrote the switch (the mark names them). A
    // restored mark names nobody: then nobody is called the approver.
    const writer = str(req.apply && req.apply.by);
    const closer = writer === String(approvedBy) ? '' : String(approvedBy || '');
    return {
      ok: true,
      writtenBy: writer && closer ? writer : '',
      note: `🔁 Bales ${A} and ${B} were already switched by an earlier approval. This tap closed the request and changed nothing again.`,
      afterClosed: () => tellAfterClose({ aj: req, requestId, requestedBy, approvedBy: writer, closedBy: closer }),
    };
  }

  // 0 · two different admins. (Checked after the witnesses: a switch that IS
  // written is closed by whoever the queue lets approve; nothing is written.)
  const pair = pairProblem(requestedBy || req.requestedBy, approvedBy);
  if (pair) return refuse(pair);

  // 4 · both bales as when sent.
  const liveA = liveBale(req.a, fresh);
  const liveB = liveBale(req.b, fresh);
  for (const [stored, live] of [[req.a, liveA], [req.b, liveB]]) {
    const moved = notAsStored(stored, live);
    if (moved) {
      return refuse(`Nothing was changed: bale ${str(stored.packageNo)} is not as it was when this was sent (${moved}). Reject this request. A new switch shows the bales as they are now.`);
    }
  }

  // 5 · a write by row number never runs over an empty row inside the stock.
  let gap;
  let forms;
  try {
    gap = await inventoryRepository.firstGapRow();
    if (!gap) forms = await storedForms({ label: A, rows: liveA.rows }, { label: B, rows: liveB.rows });
  } catch (e) {
    return refuse(`Nothing was changed: the stock sheet could not be read (${why(e)}). ${AGAIN}`);
  }
  if (gap) return refuse(`Nothing was changed: row ${gap} of the Inventory sheet is empty, with stock below it. Remove that empty row in the sheet, then tap ✅ Approve again.`);
  if (!forms.ok) return refuse(`Nothing was changed: ${forms.reason}`);

  // 6 · the rule, again, on these reads.
  const problem = ruleProblem({ a: { label: A, rows: liveA.rows }, b: { label: B, rows: liveB.rows }, pending, moves, all: fresh, selfRequestId: requestId });
  if (problem) {
    return refuse(`Nothing was changed: ${problem.reason}${problem.wait ? ' Then tap ✅ Approve here again, or reject this request.' : ' Reject this request.'}`, { code: problem.code });
  }

  // 7 · ONE write: the numbers, the history, the audit line, the request's mark.
  const now = new Date().toISOString();
  const token = crypto.randomBytes(8).toString('hex');
  const done = { token, by: String(approvedBy || ''), at: now, doneAt: now };
  let mark;
  let ops;
  try {
    await movesRepo.ensureHeader();
    await auditLogRepository.ensureHeader();
    mark = await approvalQueueRepository.actionJSONOp(requestId, { apply: done });
    if (!mark) return refuse('Nothing was changed: the request is no longer on the approvals sheet.');
    const history = historyPlan({ aj: req, moves, requestId, now, today: require('../utils/dates').todayInLagos() });
    ops = [
      ...inventoryRepository.baleNumberOps([
        ...liveA.rows.map((r) => ({ rowIndex: r.rowIndex, value: forms.b })),
        ...liveB.rows.map((r) => ({ rowIndex: r.rowIndex, value: forms.a })),
      ], now),
      ...history.ops,
      auditLogRepository.appendOp('switch_bales', auditPayload({ aj: req, requestId, requestedBy, approvedBy, cells: forms }), approvedBy, now),
      mark,
    ];
  } catch (e) {
    return refuse(`Nothing was changed: the write could not be prepared (${why(e)}). ${AGAIN}`);
  }

  try {
    await sheets.atomicWrite(ops);
  } catch (e) {
    // One request to Google: all of it landed, or none. The request's own
    // mark says which; a write can also land a moment after its answer was lost.
    inventoryRepository.invalidateCache();
    let back;
    try { back = await approvalQueueRepository.getByRequestId(requestId); } catch (e2) {
      logger.error(`switch_bales: ${requestId} write unclear (${why(e)}) and the request could not be read back (${why(e2)})`);
      return refuse(`It is not known whether bales ${A} and ${B} were switched (${why(e)}). Do not reject. Tap ✅ Approve again in a minute.`);
    }
    const kept = back && back.actionJSON && back.actionJSON.apply;
    if (!kept || kept.token !== token) {
      if (sheets.wasRefused(e)) return refuse(`Nothing was saved (${why(e)}). ${AGAIN}`);
      logger.error(`switch_bales: ${requestId} write unclear (${why(e)}); no mark on the request yet`);
      return refuse(`It is not known whether bales ${A} and ${B} were switched (${why(e)}). Do not reject. Tap ✅ Approve again in a minute.`);
    }
  } finally {
    // 8 · the stock cache is cleared at once, whatever the answer was.
    inventoryRepository.invalidateCache();
  }
  logger.info(`switch_bales: ${A} ⇄ ${B} @ ${req.warehouse} — ${liveA.rows.length + liveB.rows.length} row(s) renumbered, request ${requestId}, by ${approvedBy}`);

  // 9 · read back: every row as written, and nothing new waiting on either bale.
  await readBack({ aj: req, requestId, liveA, liveB, pendingBefore: pending });

  return {
    ok: true,
    note: [`🔁 Bales ${A} and ${B} are switched.`, ...nowLines(req)].join('\n'),
    afterClosed: () => tellAfterClose({ aj: req, requestId, requestedBy, approvedBy, closedBy: '' }),
  };
}

/** Step 9: a fresh look at what was written. Tells every admin when a row is not as written. Never throws. */
async function readBack({ aj, requestId, liveA, liveB, pendingBefore }) {
  try {
    const inventoryRepository = require('../repositories/inventoryRepository');
    const approvalQueueRepository = require('../repositories/approvalQueueRepository');
    const A = str(aj.a.packageNo);
    const B = str(aj.b.packageNo);
    const fresh = await inventoryRepository.getAll(true);
    const byIndex = new Map(fresh.map((r) => [String(r.rowIndex), r]));
    const wrong = [];
    const check = (rows, want) => {
      for (const r of rows) {
        const l = byIndex.get(String(r.rowIndex));
        if (!l || str(l.baleUid) !== str(r.baleUid) || numKey(l.packageNo) !== numKey(want)) {
          wrong.push(`row ${r.rowIndex}: expected ${want}, the sheet shows ${l ? (str(l.packageNo) || 'nothing') : 'no row'}`);
        }
      }
    };
    check(liveA.rows, B);
    check(liveB.rows, A);
    const known = new Set((pendingBefore || []).map((p) => String(p.requestId)));
    const pending = await approvalQueueRepository.getAllPending();
    const newer = pending.filter((p) => p && p.actionJSON && String(p.requestId) !== String(requestId) && !known.has(String(p.requestId))
      && !RECEIVE_ACTIONS.has(p.actionJSON.action)
      && (baleEdit.requestNamesBale(p.actionJSON, A) || baleEdit.requestNamesBale(p.actionJSON, B)));
    if (!wrong.length && !newer.length) return;
    const cards = require('./approvalCards');
    const lines = [`⚠️ Check the switch of bales ${A} and ${B} · ${cards.shortRequestRef(requestId)}`];
    if (wrong.length) lines.push('The sheet does not read as it was written:', ...wrong.slice(0, 12));
    if (newer.length) lines.push(`Raised while it was being written: ${newer.map((p) => cards.shortRequestRef(p.requestId)).join(', ')}. Check what it names before you approve it.`);
    lines.push('Nothing was undone by the bot.');
    logger.error(`switch_bales: read-back of ${requestId} — ${wrong.length} row(s) not as written, ${newer.length} new request(s)`);
    await require('./adminNotice').tell(lines.join('\n'));
  } catch (e) {
    logger.warn(`baleSwitch.readBack: ${requestId} could not be re-checked — ${e.message}`);
  }
}

/**
 * Once the request is marked approved: every other admin is told, and the
 * store's dispatch and warehouse people get one line that does not speak of
 * the sheet (owner, 15-Dec-2026: how the records are kept is internal).
 * Best effort: a notice never fails the switch it reports.
 */
async function tellAfterClose({ aj, requestId, requestedBy, approvedBy, closedBy }) {
  const cards = require('./approvalCards');
  const adminNotice = require('./adminNotice');
  const label = (id) => (id ? cards.resolveUserLabel(id).catch(() => String(id)) : Promise.resolve(''));
  const A = str(aj.a.packageNo);
  const B = str(aj.b.packageNo);
  const asker = String(requestedBy || aj.requestedBy || '');
  try {
    const [askName, appName, closeName] = await Promise.all([label(asker), label(approvedBy), label(closedBy)]);
    const who = [`Asked by ${askName || 'an admin'}`];
    if (approvedBy) who.push(`approved by ${appName || 'an admin'}`);
    if (closedBy) who.push(`closed by ${closeName || 'an admin'}`);
    const text = [
      `🔁 Bales ${A} and ${B} were switched on the sheet · ${cards.shortRequestRef(requestId)}`,
      ...nowLines(aj),
      who.join(' · '),
      ...(approvedBy ? [] : ['The approval that wrote it is not named on the request.']),
    ].join('\n');
    // The asker and the admin whose tap closed it read the same facts on their own messages.
    await adminNotice.tell(text, { except: [asker, closedBy || approvedBy].filter(Boolean) });
  } catch (e) { logger.warn(`baleSwitch: admins not told of ${requestId} — ${e.message}`); }
  try {
    const users = await require('../repositories/usersRepository').getAll();
    const admins = new Set(adminNotice.adminIds());
    const people = require('./supplyAssign').eligibleFor(users, aj.warehouse)
      .map((u) => String(u.user_id || '')).filter((id) => id && !admins.has(id));
    if (people.length) await adminNotice.tellPeople([...new Set(people)], storeNotice(aj));
  } catch (e) { logger.warn(`baleSwitch: store people not told of ${requestId} — ${e.message}`); }
}

/** The line the store's dispatch and warehouse people get. It does not speak of the sheet. */
function storeNotice(aj) {
  const v = blocks(aj);
  return [
    `🔁 Bales ${v.A} and ${v.B}: the records were corrected.`,
    `${v.A} is ${line('', v.db).replace(/^ · /, '')}`,
    `${v.B} is ${line('', v.da).replace(/^ · /, '')}`,
    'The labels on the bales stay as they are.',
  ].join('\n');
}

/**
 * May a waiting switch be rejected? Not once an approval has written it:
 * then only the request is still open, and ✅ Approve closes it. The same
 * three witnesses, on fresh reads; a failed read refuses (never reject on a guess).
 * @param {{requestId:string, aj:object}} p
 * @returns {Promise<{ok:true}|{ok:false, message:string}>}
 */
async function rejectable({ requestId, aj }) {
  const saved = refuse('this switch is already saved: an approval wrote it, and only the request stayed open. Tap ✅ Approve to close it.');
  if (aj && aj.apply && aj.apply.doneAt) return saved;
  let fresh;
  let moves;
  try {
    fresh = await require('../repositories/inventoryRepository').getAll(true);
    moves = await require('../repositories/baleMovementsRepository').getAllStrict();
  } catch (e) {
    return refuse(`the stock sheet and the bale history could not be read to see whether this switch was saved (${why(e)}). Try again in a minute.`);
  }
  return witnesses({ aj, fresh, moves, requestId }).any ? saved : { ok: true };
}

module.exports = {
  ACTION, KIND, AFTER_APPLY_HINT, UNREADABLE_LINE,
  // the door
  judge, payloadFor, tooLarge, doorCard, liveBale, notAsStored, storedForms,
  // cards
  describe, line, approvalSummary, oneLine, photosOf, nowLines, storeNotice,
  // the rule and the freeze
  baleFor, ruleProblem, freezeProblem, frozenProblem, frozenNumbers, heldRef, heldWords, waitingSwitches,
  // the approval
  pairProblem, witnesses, applyApproved, rejectable,
  _internals: {
    historyPlan, auditPayload, sameReading, shadeText, identityOf, sameIdentity, tellAfterClose, readBack,
    // EDB-4 — reused by services/baleSaleMove (each unchanged).
    SALE_MOVE_ACTION, HOLDING_ACTIONS, holdWords, DISPATCH_GRACE_MS, NOT_ON_LIST,
    soldOnRecord, transferNaming, requestNaming, refOf, storesOf, distinct, onAdminList,
    slim, sameUid, fmtYards, byThan, statusOf, numKey,
  },
};
