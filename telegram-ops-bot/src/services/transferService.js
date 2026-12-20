'use strict';

/**
 * transferService — warehouse→warehouse transfer logic (TRF-3, lean).
 *
 * The transfer request rides an ApprovalQueue row (NO dedicated sheet —
 * owner decision): actionJSON carries multi-line ORDER payload
 * `lines: [{design, shade, qty}]`. The admin's request reserves nothing —
 * the DISPATCHER's accept is the moment the actual physical bales are
 * logged (live-selected, sheet order) and flipped to in_transit at the
 * destination. Short stock at dispatch time → partial dispatch with the
 * shortfall recorded per line.
 *
 *   create   (order only — no inventory change, source keeps selling)
 *   dispatch  live-select bales per line → available → in_transit @ dest
 *   receive   in_transit → available @ destination (now sellable)
 *   abort     pre-dispatch decline: close only (nothing was moved);
 *             post-dispatch reject: in_transit → available @ source
 *
 * Terminal state via updateStatus ('approved' = received, 'rejected' =
 * declined/rejected); history = AuditLog + one Transactions row on receipt.
 */

const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const { todayInLagos } = require('../utils/dates');
const inventoryRepository = require('../repositories/inventoryRepository');
const transactionsRepository = require('../repositories/transactionsRepository');
const auditLogRepository = require('../repositories/auditLogRepository');
const mutex = require('../utils/asyncMutex');
const transferGhosts = require('./transferGhosts');
const transferPurpose = require('./transferPurpose');
const transferUnits = require('./transferUnits');
const { isNoShade, sameShade } = require('../utils/shadeWords');
const logger = require('../utils/logger');

const ACTION = 'transfer_stock';
const AVAILABLE = 'available';
const IN_TRANSIT = 'in_transit';
const STAGES = Object.freeze({ REQUESTED: 'requested', ADMIN_REVIEW: 'admin_review', IN_TRANSIT: 'in_transit' });

function norm(v) { return String(v == null ? '' : v).trim().toLowerCase(); }

/* ── pure selection helpers (operate on an inventory snapshot) ─────────── */

/**
 * Distinct AVAILABLE bale packageNos of a design+shade in a warehouse.
 * @returns {string[]} packageNos in sheet order
 */
function availableBales(inventory, warehouse, design, shade) {
  const w = norm(warehouse);
  const d = norm(design);
  const seen = new Set();
  const out = [];
  for (const r of (inventory || [])) {
    if (r.status !== AVAILABLE) continue;
    // MIX-1 — an empty cell and the stand-ins ('DEFAULT', '(NO-SHADE)') are
    // one shade: a line keyed 'DEFAULT' finds the bales whose cell is empty.
    if (norm(r.warehouse) !== w || norm(r.design) !== d || !sameShade(r.shade, shade)) continue;
    const pkg = String(r.packageNo);
    if (!seen.has(pkg)) { seen.add(pkg); out.push(pkg); }
  }
  return out;
}

/**
 * Pick up to `qty` available bales of design+shade (sheet order).
 * `bales` holds what could be picked even when short (ok=false).
 * @returns {{ ok:boolean, bales:string[], available:number }}
 */
function selectByQuantity(inventory, fromWarehouse, design, shade, qty) {
  const n = Math.max(0, parseInt(qty, 10) || 0);
  const bales = availableBales(inventory, fromWarehouse, design, shade);
  return { ok: n > 0 && bales.length >= n, bales: bales.slice(0, n), available: bales.length };
}

/* ── lifecycle (queue-carried) ─────────────────────────────────────────── */

/** Open (pending) transfer rows. */
async function getOpenTransfers() {
  const pending = await approvalQueueRepository.getAllPending();
  return pending.filter((p) => p.actionJSON && p.actionJSON.action === ACTION);
}

/**
 * Open transfers waiting on a specific user's action (their "queue"):
 * stage `requested` → waiting on the dispatcher; stage `in_transit` →
 * waiting on the receiver. Feeds the My Tasks transfer section.
 * @param {string} userId Telegram id
 * @returns {Promise<Array>} pending ApprovalQueue rows where this user is the pending actor
 */
async function getActionableFor(userId) {
  const uid = String(userId);
  const open = await getOpenTransfers();
  return open.filter((t) => {
    const aj = t.actionJSON;
    if (aj.stage === STAGES.REQUESTED) return String(aj.dispatcher) === uid;
    // TRF-22 — a reported receipt is the ADMINS' move (never the reporter's).
    if (aj.stage === STAGES.IN_TRANSIT && aj.pendingReceipt) {
      const rep = pendingReport(aj);
      if (rep && String(rep.by) === uid) return false;
      try { return require('../middlewares/auth').isAdmin(uid); } catch (_) { return false; }
    }
    if (aj.stage === STAGES.IN_TRANSIT) return String(aj.receiver) === uid;
    // TRF-18 — a parked package is the ADMIN's move; without this, a
    // transfer awaiting approval sat in NOBODY's My Tasks queue and only
    // the DM card carried the duty.
    if (aj.stage === STAGES.ADMIN_REVIEW) {
      try { return require('../middlewares/auth').isAdmin(uid); } catch (_) { return false; }
    }
    return false;
  });
}

/** One transfer row by id (any status). Null when not a transfer. */
/**
 * TRF-20 (6b/8) — shadow the row on Postgres after EVERY state write, in the
 * stock_events posture: best-effort, fails open, never throws. The sheet is
 * still the truth; the parity script compares the two.
 */
async function mirror(requestId, event, actor, detail = {}) {
  try {
    const pg = require('../repositories/transfersPgRepository');
    const row = await approvalQueueRepository.getByRequestId(requestId);
    if (row) await pg.upsert(row);
    await pg.event(requestId, event, actor, detail);
  } catch (e) {
    logger.warn(`transferService: mirror ${event} for ${requestId} failed: ${e.message}`);
  }
}

/** WH-R1 — goods landed at a removed store: tell the admins. Never throws. */
async function tellGoodsBack(p) {
  try { await require('./warehouseRemoval').tellGoodsBack(p); } catch (e) {
    logger.warn(`transferService: goods-back notice for ${p && p.requestId} failed: ${e.message}`);
  }
}

async function findTransfer(requestId) {
  const row = await approvalQueueRepository.getByRequestId(requestId);
  if (!row || !row.actionJSON || row.actionJSON.action !== ACTION) return null;
  return row;
}

/**
 * Create a transfer ORDER: queue row only — no bales are picked or locked
 * yet (the dispatcher logs the physical bales at dispatch time).
 * @param {{from:string,to:string,lines:Array<{design:string,shade:string,qty:number}>,requestedBy:string,dispatcher:string,receiver:string}} p
 * @returns {Promise<{requestId:string, aj:object}>}
 */
/**
 * TRID-1 — mint TR-YYYYMMDD-NNN with the sequence seeded from the queue
 * itself. The old in-memory daily counter reset on every deploy and could
 * re-issue a live id (two transfers sharing TR-…-001 made all by-id routing
 * open the wrong one). Reading max(NNN) for today from the sheet survives
 * restarts; if the sheet is unreadable, a random high sequence beats
 * reusing a low live number.
 */
const _mintedFloor = {}; // date → highest seq handed out by THIS process
async function uniqueTransferId() {
  const date = todayInLagos().replace(/-/g, '');  // TIME-1 — TR ids follow the Lagos day
  let max = 0;
  try {
    const re = new RegExp(`^TR-${date}-(\\d+)$`);
    for (const row of await approvalQueueRepository.getAllWithRowIndex()) {
      const m = re.exec(String(row.requestId || ''));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
  } catch (_) {
    max = 500 + Math.floor(Math.random() * 400);
  }
  // In-process floor: two transfers created in one batch both read the
  // queue BEFORE either append lands — the sync floor bump below keeps
  // their sequences distinct (single-threaded, no await in between).
  const seq = Math.max(max, _mintedFloor[date] || 0) + 1;
  _mintedFloor[date] = seq;
  return `TR-${date}-${String(seq).padStart(3, '0')}`;
}

/**
 * TRF-20 (2/8) — one identity that cannot repeat, and the duplicate guard.
 *
 * @param {object} p
 * @param {string} [p.idemKey]  minted when the confirm card was DRAWN and
 *   carried on Send. A retry after any failure (a timeout, a thrown audit
 *   line, a double delivery) finds the row this key already produced and
 *   returns it instead of writing a second one. Rides actionJSON; no column.
 * @param {boolean} [p.force]   an admin's "Send anyway": the identical open
 *   transfer no longer blocks, and the new row is stamped `duplicateOf` so
 *   every surface can say so.
 * @param {boolean} [p.second]  TRF-25 (decision 2 b) — the sender asks for a
 *   marked second order ⧉ WITHOUT an admin. It is granted only by the rule
 *   decided here, inside the exclusive section, over EVERY open order of the
 *   same goods: this order and each of them names a different customer who
 *   is on the list at this moment (transferPurpose.secondOrder). The flow
 *   only asks; it is never trusted.
 * @param {object} [p.purpose]  TRF-25 — what the transfer is for, with
 *   `customer`, `customerId`, `customerRequestId`, `customerPending` and
 *   `expectedOn` (transferPurpose.fieldsFrom keeps what a request may carry;
 *   all optional, so Snap Sale's direct call and older callers are unchanged).
 * @param {boolean} [p.retry] this Send follows one whose answer was an
 *   error: the card's own transfer is then looked for among closed rows too
 * @returns {Promise<{requestId:string, aj:object, existing?:boolean, closedStatus?:string}
 *   | {duplicate:object, secondAllowed:boolean, why:string}
 *   | {expectedInvalid:'missing'|'passed'|'too_far'}
 *   | {destinationRemoved:string}>} `destinationRemoved` = WH-R1, the
 *   destination is marked removed (nothing was written). `expectedInvalid` =
 *   the needed-by day cannot be stored (nothing was written). `duplicate` =
 *   the open transfer that refuses (the one for the same customer, else the
 *   oldest that refuses, else the oldest); nothing was written.
 *   `secondAllowed` = a second order may be asked for with `second: true`.
 */
async function createTransferRequest({ from, to, lines, requestedBy, dispatcher, receiver, idemKey, force, second, retry, unitMode, ...rest }) {
  // MIX-1 (no-shade lines stored as '') and TRF-14 (typed pins) live in
  // transferUnits.normaliseLine; a line with no thans is stored exactly as
  // before. TRF-26 — a line may order complete bales (`qty`), loose thans
  // (`thans`) or both; it is kept when it orders anything.
  const cleanLines = (lines || [])
    .map((l) => transferUnits.normaliseLine(l))
    .filter((l) => l.design && (l.qty > 0 || (l.thans || 0) > 0));
  if (!cleanLines.length) throw new Error('transferService: at least one line with qty > 0 required');
  // One exclusive section for read → allocate → write: the day counter used
  // to be computed from a scan of the sheet at send time, so two people
  // sending in the same second could both compute the same TR-<day>-<n>.
  const wanted = transferGhosts.loadKey({ from, to, lines: cleanLines });
  let facts = transferPurpose.fieldsFrom(rest);
  const made = await mutex.runExclusive('transfer-create', async () => {
    const open = await getOpenTransfers();
    if (idemKey) {
      // A retry of THIS card — same load, same people. A key carried onto an
      // edited load (review, 22-Sep) must never bind the old row.
      const mine = open.find((r) => r.actionJSON && r.actionJSON.idemKey === idemKey
        && transferGhosts.loadKey(r.actionJSON) === wanted
        && String(r.actionJSON.dispatcher) === String(dispatcher || '')
        && String(r.actionJSON.receiver) === String(receiver || ''));
      if (mine) return { requestId: mine.requestId, aj: mine.actionJSON, existing: true };
      // The card's transfer may have gone out and been CLOSED since (the
      // answer of that Send was an error, so the card offered "Try again",
      // and somebody declined the transfer in between). On a retry it is
      // looked for among every row, not only the open ones: it is never
      // raised a second time.
      const all = retry ? await approvalQueueRepository.getAllWithRowIndex() : [];
      const gone = all.find((r) => r && r.actionJSON && r.actionJSON.action === ACTION
        && String(r.status || '').toLowerCase() !== 'pending'
        && r.actionJSON.idemKey === idemKey && transferGhosts.loadKey(r.actionJSON) === wanted
        && String(r.actionJSON.dispatcher) === String(dispatcher || '')
        && String(r.actionJSON.receiver) === String(receiver || ''));
      if (gone) return { requestId: gone.requestId, aj: gone.actionJSON, existing: true, closedStatus: String(gone.status || '').toLowerCase() };
    }
    // WH-R1 — no transfer is raised to a removed warehouse. Read here, inside
    // the lock the removal takes before it writes the mark (lenient: a failed
    // read refuses nothing; dispatch checks again).
    if (await isRemovedStore(to)) return { destinationRemoved: String(to) };
    // TRF-25 (decision 1) — a NEW customer this transfer waits on may have
    // been decided before Send. The decision is noted on the customer's own
    // request first; it is read HERE, inside the lock the decision's writer
    // takes before it looks for waiting transfers, so a decision just before
    // or just after Send is never lost. A read that fails sends nothing.
    // A decision already known at Send is said by the sender's own receipt
    // and by every card from the first: nobody is owed a line about it later.
    let decidedAtSend = false;
    if (transferPurpose.customerState(facts) === 'waiting') {
      facts = await withCustomerDecision(facts);
      decidedAtSend = transferPurpose.customerState(facts) !== 'waiting';
    }
    // The needed-by day is checked HERE as well as when its chip is tapped: a
    // confirm card drawn before midnight (Lagos) and sent after it would
    // store yesterday, and the transfer would be late the moment it is
    // raised. A transfer for a customer always carries a day. Nothing is
    // written; the wizard asks the day again.
    const dayProblem = await expectedProblem(facts);
    if (dayProblem) return { expectedInvalid: dayProblem };
    const twins = transferGhosts.findAllIdenticalOpen(open, { from, to, lines: cleanLines });
    if (twins.length && !force) {
      // TRF-25 (decision 2 b) — who may send a second order is decided here,
      // over every open order of the same goods. A Customers sheet that
      // cannot be read grants nothing.
      let verdict;
      try {
        const onList = await require('./transferAudience').listedTest();
        verdict = transferPurpose.secondOrder(facts, twins, onList);
      } catch (e) {
        logger.warn(`transferService: second-order check could not read the customers: ${e.message}`);
        verdict = { allowed: false, shown: twins[0], why: 'customers_unreadable' };
      }
      if (!(second && verdict.allowed)) {
        return { duplicate: verdict.shown || twins[0], secondAllowed: !!verdict.allowed, why: verdict.why || '' };
      }
    }
    // The ⧉ mark names the OLDEST open order of those goods.
    const twin = twins[0] || null;
    const requestId = await uniqueTransferId();
    const aj = {
      action: ACTION,
      from, to,
      lines: cleanLines,
      dispatcher: String(dispatcher || ''),
      receiver: String(receiver || ''),
      stage: STAGES.REQUESTED,
      // TRF-26 — the wizard that raised the order counted bales and thans.
      ...(unitMode === 'bt' ? { unitMode: 'bt' } : {}),
      ...facts,
      ...(decidedAtSend ? { customerDecisionTold: new Date().toISOString() } : {}),
      ...(idemKey ? { idemKey: String(idemKey) } : {}),
      ...(twin ? { duplicateOf: twin.requestId } : {}),
    };
    // APG-1 — the ONE queue write goes through the gate. The transfer keeps
    // its own lifecycle: its reference is its id (one id = one row), its
    // twin rule is the Send guard above, its audit line is `transfer.requested`.
    const { created } = await require('./approvalGate').raise({
      requestId, userId: String(requestedBy || ''),
      actionJSON: aj,
      riskReason: 'Warehouse transfer — dispatcher + receiver confirmation chain.',
      audit: false, guard: false, twin: false,
    });
    // A taken reference means NOTHING was written (a same-day id minted by an
    // earlier process that fell back to a random floor). Reporting success
    // here would lose the load silently; throwing re-arms Send, and the next
    // tap mints past the clash.
    if (!created) throw new Error(`transfer reference ${requestId} is already taken — please tap Send again`);
    return { requestId, aj, twin };
  });
  if (made.duplicate || made.existing || made.expectedInvalid || made.destinationRemoved) return made;
  // The row exists from here. The audit line sits OUTSIDE the exclusive
  // section (it holds no reference) and is guarded: a failed log write must
  // never report a created transfer as failed — that re-armed Send and made
  // the next tap a twin.
  try {
    await auditLogRepository.append('transfer.requested',
      {
        requestId: made.requestId, from, to, lines: cleanLines,
        // TRF-25 — what the transfer is for, and who sent a second order.
        ...transferPurpose.fieldsFrom(made.aj),
        ...(made.twin ? { duplicateOf: made.twin.requestId, secondOrderBy: String(requestedBy || ''), sentAnyway: !!force } : {}),
      },
      String(requestedBy || ''));
  } catch (e) {
    logger.warn(`transferService: audit line for ${made.requestId} failed: ${e.message}`);
  }
  await mirror(made.requestId, 'requested', requestedBy, { from, to, lines: cleanLines });
  return { requestId: made.requestId, aj: made.aj };
}

/**
 * TRF-25 — the transfer a confirm card raised, by the identity that card was
 * given when it was drawn, open or closed. For a Send whose answer was an
 * error: did the row land? Throws when the queue cannot be read ("not found"
 * must never be a failed read).
 * @returns {Promise<object|null>} the queue row (its `status` says whether it is still open)
 */
async function findByIdemKey(idemKey) {
  const key = String(idemKey || '').trim();
  if (!key) return null;
  const rows = await approvalQueueRepository.getAllWithRowIndex();
  const mine = rows.filter((r) => r && r.actionJSON && r.actionJSON.action === ACTION && String(r.actionJSON.idemKey || '') === key);
  // An open one first: it is the one that can still be acted on.
  return mine.find((r) => String(r.status || '').toLowerCase() === 'pending') || mine[0] || null;
}

/**
 * WH-R1 — is this store marked removed (Settings WAREHOUSES_REMOVED)? Lenient:
 * a failed read answers no, so daily transfer work never stops on a Settings
 * outage; the removal itself holds the transfer-create lock.
 */
async function isRemovedStore(name) {
  if (!String(name == null ? '' : name).trim()) return false;
  try {
    const reg = require('./warehouseRegistry');
    return reg.isIn(await reg.removedSet('lenient'), name);
  } catch (e) {
    logger.warn(`transferService: removed-warehouse list unreadable (${e.message}) — not checked`);
    return false;
  }
}

/**
 * WH-R1 — nothing moves toward a removed destination. Wraps the stock-moving
 * step of EVERY dispatch path (dispatchInner: a direct dispatch and a package
 * sent for review, bales or loose thans; approveDispatch: both replays), run
 * inside the path's own locks. Receipts and rejects are never wrapped: goods
 * already on the road, or going home, are never refused.
 */
function unlessRemoved(aj, fn) {
  return async () => {
    if (!(await isRemovedStore(aj && aj.to))) return fn();
    const to = String(aj.to);
    return { ok: false, destinationRemoved: to, message: `🔒 ${to} was removed. This transfer cannot be dispatched: ❌ Decline it, or restore ${to} first.` };
  };
}

/* ── TRF-25: the customer and the date, after the request exists ───────── */

/** How far ahead a needed-by day may lie (Settings TRANSFER_EXPECTED_MAX_DAYS, default 60). */
async function expectedMaxDays() {
  try {
    return Number((await require('../repositories/settingsRepository').getAll()).TRANSFER_EXPECTED_MAX_DAYS) || 60;
  } catch (_) {
    return 60;
  }
}

/**
 * What is wrong with the needed-by day of a transfer about to be raised:
 * 'missing' (a transfer for a customer carries a day), 'passed' or 'too_far',
 * or '' when it may be stored.
 */
async function expectedProblem(facts) {
  const day = facts && facts.expectedOn;
  if (!day) return transferPurpose.isForCustomer(facts) ? 'missing' : '';
  const today = todayInLagos();
  if (transferPurpose.validExpected(day, today, await expectedMaxDays())) return '';
  return String(day) < today ? 'passed' : 'too_far';
}

/** An audit line for a change that is ALREADY saved: logged when it cannot be written, never thrown. */
async function auditBestEffort(event, detail, byUserId) {
  try {
    await auditLogRepository.append(event, detail, String(byUserId || ''));
  } catch (e) {
    logger.warn(`transferService: audit line ${event} for ${detail && detail.requestId} failed: ${e.message}`);
  }
}

const CUSTOMER_OUTCOME = 'transferOutcome';

/**
 * TRF-25 (decision 1) — the outcome an admin's decision noted on a NEW
 * customer's own request, applied to a transfer's facts. Throws when the
 * request cannot be read: nothing is sent, and the card says "try again".
 * @param {object} facts a transfer's facts whose customer is still waiting
 * @returns {Promise<object>} the facts, with the customer or the refusal
 */
async function withCustomerDecision(facts) {
  const req = await approvalQueueRepository.getByRequestId(facts.customerRequestId);
  return applyOutcome(facts, decidedNote(req));
}

/**
 * The outcome noted on a customer request, as far as a transfer may take it
 * NOW. An approval is taken as soon as it is noted: the customer exists and
 * the request can no longer be rejected. A refusal is taken only once the
 * request is CLOSED: while it is open (the admin's own write was refused, and
 * the admin may yet approve it as a customer) no transfer says "not approved".
 * @returns {object|null}
 */
function decidedNote(req) {
  const note = req && req.actionJSON && req.actionJSON[CUSTOMER_OUTCOME];
  if (!note || typeof note !== 'object') return null;
  const state = String(note.state || '').toLowerCase();
  if (state === 'approved') return note;
  if (state === 'refused' && String(req.status || '').toLowerCase() !== 'pending') return note;
  return null;
}

/**
 * How the request of a NEW customer stands for a transfer that would carry
 * it, read the way Send reads it (decidedNote): 'approved' as soon as the
 * approval is noted, 'refused' once the request is closed any other way,
 * else 'waiting'. Throws when the request cannot be read.
 * @returns {Promise<'waiting'|'approved'|'refused'>}
 */
async function customerRequestState(customerRequestId) {
  const req = await approvalQueueRepository.getByRequestId(String(customerRequestId || '').trim());
  const state = String((decidedNote(req) || {}).state || '').toLowerCase();
  return state === 'approved' || state === 'refused' ? state : 'waiting';
}

/**
 * Pure: a transfer's facts after the outcome of its new customer's request
 * (none = unchanged). A transfer that waits takes either outcome. A transfer
 * already marked "not approved" takes a later APPROVAL of the same request:
 * the refusal is written onto the transfer before the admin's own write lands,
 * so when that write fails the request is still open and may yet be approved
 * as a customer. A transfer somebody named a customer on is never touched.
 */
function applyOutcome(facts, note) {
  const f = { ...(facts || {}) };
  const now = transferPurpose.customerState(f);
  if (!note || typeof note !== 'object' || !['waiting', 'refused'].includes(now)) return f;
  const state = String(note.state || '').toLowerCase();
  if (state === 'approved' && String(note.customerId || '').trim()) {
    f.customer = String(note.name || f.customerPending.name).trim();
    f.customerId = String(note.customerId).trim();
    delete f.customerPending;
    return transferPurpose.fieldsFrom(f);
  }
  if (state === 'refused' && now === 'waiting') {
    f.customerPending = { name: f.customerPending.name, state: 'refused' };
    return transferPurpose.fieldsFrom(f);
  }
  return f;
}

/** A transfer that closed without arriving (declined, or sent home): its people are told nothing more. */
function closedUnarrived(row) {
  return String((row && row.status) || '').toLowerCase() === 'rejected';
}

/**
 * TRF-25 (decision 1) — the FIRST of the two notes an approval as a customer
 * writes on the customer request: "an admin is approving this, and the
 * customer will carry THIS id", written BEFORE the customer is created. A
 * note that cannot be written throws and nothing is created. If the approval
 * then stops after the customer was created, the next ✅ Approve finds the
 * note and looks for a customer with exactly that id: that one is its own.
 * It never looks for a name (a customer of the same name that another
 * request created in between is somebody else's).
 * @param {string} customerId the id minted for this request's customer
 */
async function noteCustomerDeciding(customerRequestId, byUserId, customerId) {
  const id = String(customerRequestId || '').trim();
  const cid = String(customerId || '').trim();
  if (!id) throw new Error('transferService: no customer request to note');
  if (!cid) throw new Error('transferService: the first note needs the id the customer will carry');
  const noted = await approvalQueueRepository.updateActionJSON(id, {
    [CUSTOMER_OUTCOME]: { state: 'approving', customerId: cid, by: String(byUserId || ''), at: new Date().toISOString() },
  });
  if (!noted) throw new Error(`transferService: the customer request ${id} is not on the sheet`);
}

/**
 * What an EARLIER ✅ Approve of this customer request left behind: the id it
 * minted for the customer (and whether it got as far as the second note), or
 * null when no approval as a customer has begun.
 * @returns {{state:'approving'|'approved', customerId:string}|null}
 */
function customerDecisionNote(customerRequestAj) {
  const note = customerRequestAj && customerRequestAj[CUSTOMER_OUTCOME];
  if (!note || typeof note !== 'object') return null;
  const state = String(note.state || '').toLowerCase();
  const customerId = String(note.customerId || '').trim();
  if (!['approving', 'approved'].includes(state) || !customerId) return null;
  return { state, customerId };
}

/**
 * The customer an earlier ✅ Approve of this request CREATED (found by the id
 * in its first note, never by name), or null. Throws when the customer list
 * cannot be read: "not found" must never be a failed read.
 */
async function customerCreatedBy(customerRequestAj) {
  const note = customerDecisionNote(customerRequestAj);
  if (!note) return null;
  const customersRepository = require('../repositories/customersRepository');
  // A fresh read: the write that created the customer may have answered with
  // an error and still have landed, and then nothing emptied the 30 s cache.
  if (typeof customersRepository.invalidateCache === 'function') customersRepository.invalidateCache();
  return customersRepository.findById(note.customerId);
}

/**
 * May the request of a transfer's new customer still be REJECTED, or filed
 * as a contact? Not once an earlier ✅ Approve of it created the customer and
 * then stopped (a refused sheet write): the customer exists, so telling the
 * transfer "not approved" would be false. ✅ Approve finishes it and creates
 * nothing twice. A customer list that cannot be read decides nothing.
 * @returns {Promise<{ok:true}|{ok:false, message:string}>}
 */
async function customerRequestRejectable(customerRequestAj) {
  const aj = customerRequestAj || {};
  if (!aj.forTransfer || !customerDecisionNote(aj)) return { ok: true };
  let made;
  try {
    made = await customerCreatedBy(aj);
  } catch (e) {
    return { ok: false, message: `Nothing was changed: the customer list could not be read right now (${e.message}). Try again in a minute.` };
  }
  if (!made) return { ok: true };
  return {
    ok: false,
    message: `"${aj.name || made.name}" is already customer ${made.customer_id}: an earlier ✅ Approve of this request created them and could not finish. `
      + 'Tap ✅ Approve (or 🛒 Customer) to finish it. Nothing is created twice.',
  };
}

/**
 * TRF-25 (decision 1) — does this transfer still OWE its people the one line
 * about the request of its new customer? Yes while it waits, while it is
 * marked "not approved", or while it carries the customer that request
 * created, and nobody has been told yet (`customerDecisionTold`). A customer
 * named by hand owes nothing; nor does a transfer whose decision was already
 * known when it was sent (the sender's own receipt said it).
 * @param {object} aj a transfer's details
 */
function owesDecisionNotice(aj) {
  const a = aj || {};
  if (!String(a.customerRequestId || '').trim() || a.customerDecisionTold) return false;
  const state = transferPurpose.customerState(a);
  if (state === 'waiting' || state === 'refused') return true;
  return state === 'named' && !a.customerNamedBy;
}

/**
 * One transfer takes the decision on its new customer's request, and the
 * right to tell its people is taken with it: ONE write, under the transfer's
 * own lock, on a fresh read. Whoever gets here first (the step that closes
 * the request, the transfer being opened, the hourly reminder) writes the
 * mark `customerDecisionTold` and tells; everybody after finds the mark and
 * tells nobody. So the people on a transfer are told once, whichever write
 * around the decision failed and whoever opens the transfer in between.
 *
 * Only once the request is CLOSED. While it is open the decision is still
 * being written (or stopped half-way and will be finished by the admin's
 * next tap): telling now would tell early, and then a second time.
 *
 * @param {string} requestId the transfer
 * @param {object} [opts]
 * @param {object} [opts.req] the customer request, when the caller holds it
 * @param {boolean} [opts.tell=true] false = the caller can tell nobody (no
 *   bot): the record is put right and the mark is NOT taken, so a later
 *   reader tells
 * @returns {Promise<{row:object, outcome:object, closed:boolean, told:boolean}|null>}
 *   the transfer as it stands now, or null when nothing was owed
 */
async function settleOne(requestId, { req = null, tell = true } = {}) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    const aj = row && row.actionJSON;
    if (!aj || !owesDecisionNotice(aj)) return null;
    const request = req || await approvalQueueRepository.getByRequestId(aj.customerRequestId);
    if (!request || String(request.status || '').toLowerCase() === 'pending') return null;
    const note = decidedNote(request);
    if (!note) return null;
    const before = transferPurpose.customerState(aj);
    const next = applyOutcome(transferPurpose.fieldsFrom(aj), note);
    const after = transferPurpose.customerState(next);
    const patch = {};
    if (after !== before) {
      if (after === 'named') Object.assign(patch, { customer: next.customer, customerId: next.customerId, customerPending: null });
      else Object.assign(patch, { customerPending: next.customerPending });
    } else if (before === 'waiting') {
      return null;
    } else if (before === 'named'
      && !(String(note.state || '').toLowerCase() === 'approved' && String(aj.customerId || '') === String(note.customerId || ''))) {
      return null; // it carries a customer, but not the one this request created
    }
    // A transfer that closed without arriving keeps a true record and its
    // people are told nothing; the mark stops it being looked at again.
    const closed = closedUnarrived(row);
    const told = !!tell && !closed;
    if (told || closed) patch.customerDecisionTold = new Date().toISOString();
    if (!Object.keys(patch).length) return null;
    try {
      await approvalQueueRepository.updateActionJSON(requestId, patch);
    } catch (e) {
      // The write may have LANDED before it answered with an error. Then the
      // mark is on the transfer and nobody after this call would ever tell:
      // if the mark this call wrote is there, the transfer is settled and
      // this call holds the right to tell. Otherwise nothing was written and
      // the error stands (the next reader settles it).
      const stamp = patch.customerDecisionTold;
      let landed = false;
      if (stamp) {
        try {
          const again = await findTransfer(requestId);
          landed = !!again && !!again.actionJSON && again.actionJSON.customerDecisionTold === stamp;
        } catch (_) { landed = false; }
      }
      if (!landed) throw e;
      logger.warn(`transferService: settling ${requestId} answered with an error after it was written (${e.message}); carrying on`);
    }
    if (after !== before) {
      await mirror(requestId, after === 'named' ? 'customer_approved' : 'customer_refused', String(note.by || ''), { customerRequestId: aj.customerRequestId });
    }
    return { row: { ...row, actionJSON: { ...aj, ...patch } }, outcome: note, closed, told };
  });
}

/**
 * Every transfer that still owes its people the line about a new customer,
 * OPEN or already RECEIVED (the goods may arrive before the customer is
 * decided). One that closed without arriving owes nothing. Throws when the
 * queue cannot be read.
 * @returns {Promise<Array<object>>} queue rows
 */
async function transfersOwingDecisionNotice() {
  const rows = await approvalQueueRepository.getAllWithRowIndex();
  return rows.filter((r) => r && r.requestId && r.actionJSON && r.actionJSON.action === ACTION
    && !closedUnarrived(r) && owesDecisionNotice(r.actionJSON));
}

/**
 * TRF-25 (decision 1) — the same step for ONE transfer somebody opened (its
 * view, its card) or the hourly reminder met: a transfer the decision could
 * not write takes it now, and a transfer whose people were never told (the
 * request was closed and the closing step did not get to run) is told now.
 * Never throws.
 * @returns {Promise<{row:object, outcome:object, closed:boolean, told:boolean}|null>}
 */
async function syncCustomerDecision(requestId) {
  try {
    return await settleOne(requestId);
  } catch (e) {
    logger.warn(`transferService: reading the customer decision for ${requestId} failed: ${e.message}`);
    return null;
  }
}

/**
 * TRF-25 (decision 1) — an admin decided the request a transfer's new
 * customer waits on. Two steps, in this order:
 *
 *   1. the outcome is NOTED on the customer request's own details (its
 *      status says nothing yet: the request is marked approved only later).
 *      A note that cannot be written throws: the approval stops and the
 *      admin approves again.
 *   2. under the lock every Send takes, the transfers that wait on that
 *      request are found and each is written. A transfer sent in between
 *      read the note inside the same lock, so none is missed and none is
 *      written twice.
 *
 * @param {string} customerRequestId the add_contact request
 * @param {{state:'approved', customerId:string, name:string}|{state:'refused'}} outcome
 * @param {string} byUserId the admin
 * @returns {Promise<Array<{row:object, outcome:object}>>} the transfers that
 *   changed (their people are told later, when the request is closed)
 */
async function applyCustomerDecision(customerRequestId, outcome, byUserId) {
  const id = String(customerRequestId || '').trim();
  const state = String((outcome && outcome.state) || '').toLowerCase();
  if (!id || !['approved', 'refused'].includes(state)) return [];
  const note = await noteCustomerDecision(id, outcome, byUserId);
  return writeCustomerDecision(id, note, byUserId);
}

/**
 * Step 1 of a decision: the outcome NOTED on the customer request's own
 * details. Throws when it cannot be written (nothing else has happened yet).
 * @returns {Promise<object>} the note as written
 */
async function noteCustomerDecision(customerRequestId, outcome, byUserId) {
  const id = String(customerRequestId || '').trim();
  const state = String((outcome && outcome.state) || '').toLowerCase();
  if (!id) throw new Error('transferService: no customer request to note');
  if (!['approved', 'refused'].includes(state)) throw new Error('transferService: a decision is approved or refused');
  const note = {
    state,
    ...(state === 'approved' ? { customerId: String(outcome.customerId || '').trim(), name: String(outcome.name || '').trim() } : {}),
    by: String(byUserId || ''), at: new Date().toISOString(),
  };
  if (state === 'approved' && !note.customerId) throw new Error('transferService: an approved customer needs its id');
  const noted = await approvalQueueRepository.updateActionJSON(id, { [CUSTOMER_OUTCOME]: note });
  if (!noted) throw new Error(`transferService: the customer request ${id} is not on the sheet`);
  return note;
}

/**
 * TRF-25 (decision 1) — "not a customer" (filed as a contact, placed under
 * the network, or rejected): the refusal is NOTED before the admin's own
 * write, so a note that cannot be written saves nothing. It reaches no
 * transfer yet: a transfer is marked "not approved" only once the request is
 * closed (settleCustomerDecision), because until then the admin may still
 * approve the same request as a customer.
 */
async function noteCustomerRefused(customerRequestId, byUserId) {
  return noteCustomerDecision(customerRequestId, { state: 'refused' }, byUserId);
}

/**
 * The closing step of a decision, run AFTER the customer's request is closed
 * (approved as a customer, filed as a contact or under the network, or
 * rejected). Under the lock every Send takes, every transfer of that request
 * is looked at once: one that still waits takes the decision, and each whose
 * people have not been told is handed back for the one line (settleOne: the
 * mark is taken in the same write). Best-effort and never throws: the request
 * is decided either way, and a transfer this could not write is settled, and
 * its people told, the next time somebody opens it or the reminder meets it.
 * @param {string} customerRequestId the add_contact request
 * @param {string} byUserId the admin
 * @param {{tell?:boolean}} [opts] false when the caller can tell nobody
 * @returns {Promise<Array<{row:object, outcome:object}>>} the transfers to tell
 */
async function settleCustomerDecision(customerRequestId, byUserId, { tell = true } = {}) {
  const id = String(customerRequestId || '').trim();
  if (!id) return [];
  try {
    const req = await approvalQueueRepository.getByRequestId(id);
    if (!req || String(req.status || '').toLowerCase() === 'pending' || !decidedNote(req)) return [];
    return await mutex.runExclusive('transfer-create', async () => {
      const rows = await approvalQueueRepository.getAllWithRowIndex();
      const mine = rows.filter((r) => r && r.actionJSON && r.actionJSON.action === ACTION
        && String(r.actionJSON.customerRequestId || '') === id && owesDecisionNotice(r.actionJSON));
      const out = [];
      for (const r of mine) {
        try {
          const res = await settleOne(r.requestId, { req, tell });
          if (res && res.told) out.push({ row: res.row, outcome: res.outcome });
        } catch (e) {
          logger.warn(`transferService: settling the customer decision on ${r.requestId} failed: ${e.message}`);
        }
      }
      return out;
    });
  } catch (e) {
    logger.warn(`transferService: the decision on ${id} was not settled on its transfers (by ${byUserId || '?'}): ${e.message}`);
    return [];
  }
}

/**
 * Step 2 of a decision: under the lock every Send takes, the transfers that
 * wait on the request are found and each is written. Nobody is told here:
 * the people on a transfer are told once, after the request is closed
 * (settleCustomerDecision).
 * @param {object} note the note as it stands on the customer request
 */
async function writeCustomerDecision(id, note, byUserId) {
  const state = String(note.state || '').toLowerCase();
  return mutex.runExclusive('transfer-create', async () => {
    const rows = await approvalQueueRepository.getAllWithRowIndex();
    // An approval also reaches a transfer marked "not approved" by this same
    // request (see applyOutcome). A refusal only reaches a transfer that
    // still waits.
    const takes = state === 'approved' ? ['waiting', 'refused'] : ['waiting'];
    const waiting = rows.filter((r) => r && r.actionJSON && r.actionJSON.action === ACTION
      && String(r.actionJSON.customerRequestId || '') === id
      && takes.includes(transferPurpose.customerState(r.actionJSON)));
    const out = [];
    for (const r of waiting) {
      const next = applyOutcome(transferPurpose.fieldsFrom(r.actionJSON), note);
      const patch = state === 'approved'
        ? { customer: next.customer, customerId: next.customerId, customerPending: null }
        : { customerPending: next.customerPending };
      try {
        await mutex.runExclusive(r.requestId, () => approvalQueueRepository.updateActionJSON(r.requestId, patch));
        await mirror(r.requestId, state === 'approved' ? 'customer_approved' : 'customer_refused', byUserId, { customerRequestId: id });
        // A transfer that closed without arriving keeps a true record; it is
        // not among the transfers returned.
        if (!closedUnarrived(r)) out.push({ row: { ...r, actionJSON: { ...r.actionJSON, ...patch } }, outcome: note });
      } catch (e) {
        logger.warn(`transferService: writing the customer decision onto ${r.requestId} failed: ${e.message}`);
      }
    }
    return out;
  });
}

/**
 * TRF-25 — name the customer of a transfer that has none yet (sent as "to be
 * named", or whose new customer was not approved). The name cannot be
 * changed afterwards. Allowed on a closed transfer too: it is then a record.
 * Who may name, and whom they may name, is checked HERE on every call
 * (transferAudience: rule 19).
 * @returns {Promise<{ok:boolean, aj?:object, customer?:object, message?:string, named?:boolean}>}
 */
async function nameCustomer(requestId, byUserId, customerId) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'Transfer not found.' };
    const aj = row.actionJSON;
    if (!transferPurpose.canBeNamed(aj)) {
      return transferPurpose.customerState(aj) === 'named'
        ? { ok: false, named: true, message: `Already named: ${aj.customer}.` }
        : { ok: false, message: 'This transfer is not waiting for a customer.' };
    }
    if (String(row.status || '').toLowerCase() === 'rejected') {
      return { ok: false, message: 'This transfer closed without arriving: no customer is named on it.' };
    }
    const audience = require('./transferAudience');
    if (!(await audience.mayName(row, byUserId))) return { ok: false, message: 'You cannot name the customer of this transfer.' };
    const offered = await audience.customersFor(byUserId, aj.to);
    const want = String(customerId || '').trim().toUpperCase();
    const c = want ? offered.all.find((x) => String(x.customer_id || '').trim().toUpperCase() === want) : null;
    if (!c) return { ok: false, message: 'That customer is not on your list.' };
    const now = new Date().toISOString();
    const patch = {
      customer: String(c.name).trim().slice(0, transferPurpose.NAME_MAX), customerId: String(c.customer_id).trim(),
      customerPending: null, customerNamedBy: String(byUserId || ''), customerNamedAt: now,
    };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await mirror(requestId, 'customer_named', byUserId, { customerId: patch.customerId });
    // The name is saved from here: a log line that cannot be written must
    // never report it as not saved (the name cannot be changed afterwards).
    await auditBestEffort('transfer.customer_named',
      { requestId, customerId: patch.customerId, customer: patch.customer }, byUserId);
    return { ok: true, aj: { ...aj, ...patch }, customer: c };
  });
}

/**
 * TRF-25 — move (or add, or for store stock remove) the needed-by date of an
 * OPEN transfer. An admin at any time; the person who raised it until the
 * day has passed, so a late mark cannot be wiped out (transferAudience).
 * @param {string|null} expectedOn 'YYYY-MM-DD', or null for "no date"
 * @returns {Promise<{ok:boolean, aj?:object, was?:string, unchanged?:boolean, message?:string}>}
 */
async function setExpected(requestId, byUserId, expectedOn) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'Transfer not found.' };
    const aj = row.actionJSON;
    if (row.status !== 'pending') return { ok: false, message: 'This transfer is closed: its date can no longer be moved.' };
    const audience = require('./transferAudience');
    if (!audience.mayMoveDate(row, byUserId, todayInLagos())) return { ok: false, message: 'You cannot move the date of this transfer.' };
    const next = expectedOn ? String(expectedOn).trim() : '';
    const was = transferPurpose.isDay(aj.expectedOn) ? String(aj.expectedOn) : '';
    if (next) {
      if (!transferPurpose.validExpected(next, todayInLagos(), await expectedMaxDays())) return { ok: false, message: 'That day cannot be picked.' };
    } else if (transferPurpose.isForCustomer(aj)) {
      return { ok: false, message: 'A transfer for a customer keeps a date.' };
    }
    if (next === was) return { ok: true, aj, was, unchanged: true };
    const patch = { expectedOn: next || null, expectedMovedBy: String(byUserId || ''), expectedMovedAt: new Date().toISOString() };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await mirror(requestId, 'date_moved', byUserId, { from: was, to: next });
    await auditBestEffort('transfer.date_moved', { requestId, from: was, to: next }, byUserId);
    return { ok: true, aj: { ...aj, ...patch }, was };
  });
}

/**
 * Dispatcher accepts: log the ACTUAL bales now — flip them in_transit @
 * destination, record per-line sent vs requested. Partial dispatch allowed;
 * fails only when nothing is available at all.
 *
 * `manualPicks` is REQUIRED (TRF-15, owner rule 02-Aug): an array parallel
 * to `aj.lines`, each element the list of packageNos a human chose for that
 * line (picker ticks, or numbers read from the load photo). Chosen bales are
 * still validated against LIVE availability (someone may have moved stock
 * since the picker opened), capped to the line qty, and de-duped. The bot
 * never auto-selects — a call without picks is refused.
 *
 * @param {string} requestId
 * @param {string} byUserId
 * @param {Array<Array<string>>} [manualPicks] per-line chosen packageNos
 * @returns {Promise<{ok:boolean, aj?:object, short?:boolean, message?:string}>}
 */
async function dispatch(requestId, byUserId, manualPicks, opts = {}) {
  // SEC-P2 (H3): serialize the stage transition per request so a double-tapped
  // Dispatch (or Dispatch racing a Reject) can't both read stage=requested and
  // transition the same bales twice. The re-read + stage guard run inside the
  // lock, so the second caller sees the new stage and bails cleanly.
  return mutex.runExclusive(requestId, () => dispatchInner(requestId, byUserId, manualPicks, opts));
}

/**
 * TRF-18 — a NON-ADMIN dispatcher's completed package goes to admin review
 * instead of flipping stock. Same validation and mutexes as dispatch.
 */
async function submitForAdminReview(requestId, byUserId, manualPicks, opts = {}) {
  return mutex.runExclusive(requestId, () =>
    dispatchInner(requestId, byUserId, manualPicks, { ...opts, stageOnly: true }));
}

/**
 * TRF-18 — admin approves: the STORED picks re-run the real dispatch, so
 * stock lost between review and approval is dropped and reported (TRF-INT1).
 */
async function approveDispatch(requestId, adminId) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'transferService: transfer not found' };
    const aj = row.actionJSON;
    if (row.status !== 'pending' || aj.stage !== STAGES.ADMIN_REVIEW || !aj.pendingDispatch) {
      return { ok: false, message: `transferService: nothing awaiting approval (${row.status}/${aj.stage})` };
    }
    const pending = aj.pendingDispatch;
    // TRF-26 — a package of complete bales and loose thans replays through
    // its own path, every rule checked again on a fresh read.
    if (transferUnits.isV2Picks(pending.picks)) {
      return lockedUnits(aj, unlessRemoved(aj, () => dispatchUnits(requestId, pending.submittedBy || adminId, pending.picks, aj,
        { leftOn: pending.leftOn, approvedBy: adminId, parked: true })));
    }
    // The flip path asserts nothing about stage itself (dispatchInner did);
    // run it directly under the warehouse lock with the stored picks.
    // `parked`: the row already names these bales (the dispatcher's
    // package), so the flip needs no park of its own (EDB-3).
    return mutex.runExclusive(`dispatch-wh:${norm(aj.from)}`,
      unlessRemoved(aj, () => dispatchPickAndFlip(requestId, pending.submittedBy || adminId, pending.picks || [], aj,
        { leftOn: pending.leftOn, approvedBy: adminId, parked: true })));
  });
}

/**
 * TRF-18 — admin sends the package back: stage returns to `requested`, the
 * dispatcher re-logs. Nothing flipped, so nothing reverts.
 */
async function sendBackFromReview(requestId, adminId) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'transferService: transfer not found' };
    const aj = row.actionJSON;
    if (row.status !== 'pending' || aj.stage !== STAGES.ADMIN_REVIEW) {
      return { ok: false, message: `transferService: nothing awaiting approval (${row.status}/${aj.stage})` };
    }
    const patch = {
      stage: STAGES.REQUESTED, pendingDispatch: null,
      reviewSentBackBy: String(adminId), reviewSentBackAt: new Date().toISOString(),
    };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await auditLogRepository.append('transfer.review_sent_back', { requestId }, String(adminId));
    await mirror(requestId, 'review_sent_back', adminId);
    return { ok: true, aj: { ...aj, ...patch } };
  });
}

async function dispatchInner(requestId, byUserId, manualPicks, opts = {}) {
  const row = await findTransfer(requestId);
  if (!row) return { ok: false, message: 'transferService: transfer not found' };
  if (row.status !== 'pending' || row.actionJSON.stage !== STAGES.REQUESTED) {
    return { ok: false, message: `transferService: cannot dispatch (${row.status}/${row.actionJSON.stage})` };
  }
  const aj = row.actionJSON;
  // TRF-26 — complete bales and loose thans (v2 picks) take their own path.
  if (transferUnits.isV2Picks(manualPicks)) {
    return lockedUnits(aj, unlessRemoved(aj, () => dispatchUnits(requestId, byUserId, manualPicks, aj, opts)));
  }
  // TRF-INT1 — ONE dispatch at a time per SOURCE warehouse. The per-request
  // mutex cannot see a different transfer picking from the same shelf; two
  // overlapping dispatches reading one snapshot would both claim the same
  // bales. Nested key differs from the requestId key, so no deadlock.
  return mutex.runExclusive(`dispatch-wh:${norm(aj.from)}`,
    unlessRemoved(aj, () => dispatchPickAndFlip(requestId, byUserId, manualPicks, aj, opts)));
}

async function dispatchPickAndFlip(requestId, byUserId, manualPicks, aj, opts = {}) {
  // TRF-15 (owner rule, 02-Aug) — the bot never selects bales. Every
  // dispatch must carry the human's explicit per-line picks (picker ticks,
  // or numbers read from the load photo in snap transfers).
  if (!Array.isArray(manualPicks)) {
    return { ok: false, message: 'transferService: dispatch requires explicitly picked bales — the bot does not choose (TRF-15).' };
  }
  // TRF-26 — bale numbers alone cannot carry loose thans: a load that orders
  // any (or a line of loose thans only) is picked again in the new picker,
  // never by number, which would move every than of an opened bale.
  if (transferUnits.carriesLoose(aj) || (aj.lines || []).some((l) => !(Math.max(0, parseInt(l && l.qty, 10) || 0) > 0))) {
    return { ok: false, message: 'This load must be picked again.' };
  }
  const inv = await inventoryRepository.getAll(true); // fresh, under the lock
  const picked = [];
  const dispatched = [];
  const lines = aj.lines || [];
  // TRF-INT1 — resolve every picked printed number to its exact rows inside
  // the pick's own scope (warehouse+design+shade). The printed number stays
  // the only thing the user sees (owner rule); the rows are what must move.
  const rowsOfPkg = (pkg, l) => inv.filter((r) => r.status === AVAILABLE
    && String(r.packageNo) === String(pkg)
    && norm(r.warehouse) === norm(aj.from)
    && norm(r.design) === norm(l.design)
    && sameShade(r.shade, l.shade));
  const pickedRows = [];
  const lineRowRefs = []; // per line: Map(pkg -> its resolved rows), captured AT PICK TIME
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    // TRF-26 — belt and braces behind the guard above: a line that orders no
    // complete bale never takes one (the loop below pushes before it caps).
    if (!(Number(l.qty) > 0)) {
      lineRowRefs.push(new Map());
      dispatched.push({ design: l.design, shade: l.shade, requested: l.qty, sent: 0, bales: [] });
      continue;
    }
    // Keep only chosen bales still available for this exact line, de-duped,
    // in the operator's tap order, capped to the requested qty.
    const availSet = new Set(availableBales(inv, aj.from, l.design, l.shade));
    const seen = new Set();
    const balesForLine = [];
    for (const p of (manualPicks[i] || [])) {
      const pkg = String(p);
      if (availSet.has(pkg) && !seen.has(pkg)) { seen.add(pkg); balesForLine.push(pkg); }
      if (balesForLine.length >= l.qty) break;
    }
    picked.push(...balesForLine);
    const refMap = new Map();
    for (const pkg of balesForLine) {
      const rows = rowsOfPkg(pkg, l);
      refMap.set(String(pkg), rows);
      pickedRows.push(...rows);
    }
    lineRowRefs.push(refMap);
    // TRF-12 — keep the per-line bale numbers: the cards print them in
    // brackets on each row, and flattening into aj.bales loses attribution.
    dispatched.push({ design: l.design, shade: l.shade, requested: l.qty, sent: balesForLine.length, bales: balesForLine });
  }
  if (!picked.length) {
    return { ok: false, message: 'No stock left for any line — decline the transfer instead.' };
  }
  // EDB-3 — while a bale switch waits, both its bales are frozen. Asked of
  // the waiting requests themselves, so it holds across a restart. Asked
  // FIRST, before the id write below touches a row: a dispatch that is
  // refused leaves a frozen bale's rows exactly as the waiting switch
  // stored them (a package that names a frozen bale is not parked either).
  const frozenBySwitch = () => require('./baleSwitch').frozenProblem(picked, aj.from, { verb: 'moved' });
  const heldFirst = await frozenBySwitch();
  if (heldFirst) return { ok: false, message: heldFirst.message };
  // Persist real uids BEFORE storing them (legacy synthetic uids are
  // rowIndex-derived and would not survive a later backfill).
  const uidByRow = await inventoryRepository.ensureRowUids(pickedRows);
  const uids = pickedRows.map((r) => uidByRow.get(r.rowIndex));
  const leftOn = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.leftOn || ''))
    ? String(opts.leftOn) : todayInLagos();  // TIME-1
  // TRF-18 — a non-admin's dispatch stops HERE: the picks are validated and
  // resolved exactly as a real dispatch would, but nothing flips. The package
  // (picks + resolved preview + departure date) parks on the row for an
  // admin to approve; approval re-runs this function without stageOnly, so
  // the flip re-resolves against live stock (TRF-INT1) at approval time.
  if (opts.stageOnly) {
    const patch = {
      stage: STAGES.ADMIN_REVIEW,
      pendingDispatch: {
        picks: manualPicks, bales: picked, baleUids: uids.map(String),
        dispatched, leftOn, submittedBy: String(byUserId || ''),
        submittedAt: new Date().toISOString(),
      },
    };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await mirror(requestId, 'review_submitted', byUserId);
    await auditLogRepository.append('transfer.review_submitted',
      { requestId, bales: picked, leftOn }, String(byUserId || ''));
    return { ok: true, aj: { ...aj, ...patch }, review: true };
  }
  // EDB-3 — an admin's DIRECT dispatch (pick and flip in one step) names
  // its bales on its own row BEFORE it changes stock, in the same field a
  // dispatcher's package parks in, so that anything reading the waiting
  // requests (a bale switch's freeze, a waiting edit's holds) sees these
  // bales from this moment on. The stage does not change and no card reads
  // a park marked `direct`. The flip's patch below consumes it; a flip that
  // does not happen takes it off again.
  const direct = !opts.parked;
  if (direct) {
    try {
      await approvalQueueRepository.updateActionJSON(requestId, {
        pendingDispatch: {
          direct: true, picks: manualPicks, bales: picked, baleUids: uids.map(String),
          dispatched, leftOn, submittedBy: String(byUserId || ''),
          submittedAt: new Date().toISOString(),
        },
      });
    } catch (e) {
      logger.warn(`transferService: dispatch park for ${requestId} failed — ${e.message}`);
      return { ok: false, message: 'Nothing was moved: the transfer could not be updated. Try again in a minute.' };
    }
  }
  const unpark = async () => {
    if (!direct) return;
    try { await approvalQueueRepository.updateActionJSON(requestId, { pendingDispatch: null }); } catch (e) {
      logger.warn(`transferService: dispatch park for ${requestId} could not be removed — ${e.message}`);
    }
  };
  // EDB-3 — everything else waits for a bale switch. This dispatch's bales
  // are named on its own row by now (the park above, or the dispatcher's
  // package), and a waiting switch has been waiting since it was sent: of
  // the two, whichever looks second sees the other. So the check comes
  // AFTER the park and BEFORE the flip.
  const held = await frozenBySwitch();
  if (held) {
    await unpark();
    return { ok: false, message: held.message };
  }
  // EDB-3 — a flip by id also checks the number each row carried when it
  // was picked: a row whose number changed since (a bale switch exchanges
  // the numbers between two bales' rows) is not flipped, and is reported as
  // taken below.
  const expect = new Map();
  for (const r of pickedRows) {
    const u = uidByRow.get(r.rowIndex);
    if (u != null && u !== '') expect.set(String(u), String(r.packageNo));
  }
  let flipped;
  try {
    flipped = await require('./stockEngine').transition(picked, AVAILABLE, IN_TRANSIT, aj.to, {
      uids, expect,
      // BMV-1 — the business date + the origin, so prev_state reads
      // "available @ IDUMOTA" rather than the destination it was rewritten to.
      on: leftOn, fromWarehouse: aj.from, ref: requestId,
    }, { event: 'dispatch', adminId: byUserId, approvalId: requestId });
  } catch (e) {
    // The flip's write may have landed although its answer was an error.
    // The park is then the row's only record of bales that are on the road,
    // so it is taken off only when a fresh read shows none of them there
    // (a read that fails keeps it: the hold errs on the side of holding).
    let onRoad = true;
    try {
      const mine = new Set(uids.map(String));
      onRoad = (await inventoryRepository.getAll(true)).some((r) => mine.has(String(r.baleUid)) && r.status === IN_TRANSIT);
    } catch (e2) {
      logger.warn(`transferService: stock could not be re-read after a failed dispatch of ${requestId} — ${e2.message}`);
    }
    if (onRoad) logger.error(`transferService: dispatch of ${requestId} failed (${e.message}) with picked bales possibly on the road — the transfer keeps naming them`);
    else await unpark();
    throw e;
  }
  // TRF-INT1 — trust only what ACTUALLY flipped. A bale lost to a concurrent
  // sale in the same instant is dropped from the claim, never ghost-carried.
  // Judged from the PICK-TIME row mapping, not a re-filter of the snapshot.
  const flippedUids = new Set(flipped.map((r) => String(r.baleUid)));
  const conflicts = [];
  for (let i = 0; i < lines.length; i += 1) {
    const d = dispatched[i];
    const refMap = lineRowRefs[i];
    const kept = d.bales.filter((pkg) =>
      (refMap.get(String(pkg)) || []).some((r) => flippedUids.has(String(uidByRow.get(r.rowIndex)))));
    conflicts.push(...d.bales.filter((pkg) => !kept.includes(pkg)));
    d.bales = kept;
    d.sent = kept.length;
  }
  const keptPkgs = dispatched.flatMap((d) => d.bales);
  if (!keptPkgs.length) {
    await unpark();
    return { ok: false, message: 'Stock changed while dispatching — every picked bale was taken by another transaction. Open dispatch again and re-pick.' };
  }
  const keptUids = flipped.map((r) => String(r.baleUid));
  const short = dispatched.some((d) => d.sent < d.requested);
  const now = new Date().toISOString();
  // TRF-16 (owner, 03-Aug) — `dispatchedOn` is the date the goods
  // PHYSICALLY left the store, chosen by the dispatcher; `dispatchedAt`
  // stays the system timestamp of the logging, for audit. They differ
  // whenever a load is logged after the truck left.
  const patch = {
    stage: STAGES.IN_TRANSIT, bales: keptPkgs, baleUids: keptUids, dispatched,
    short, dispatchedAt: now, dispatchedOn: leftOn,
    // TRF-18 — approval provenance; pendingDispatch is consumed by the flip.
    ...(opts.approvedBy ? { approvedBy: String(opts.approvedBy) } : {}),
    pendingDispatch: null,
  };
  await approvalQueueRepository.updateActionJSON(requestId, patch);
  await mirror(requestId, 'dispatched', byUserId);
  await auditLogRepository.append('transfer.dispatched',
    { requestId, dispatched, short, conflicts, dispatchedOn: leftOn }, String(byUserId || ''));
  return { ok: true, aj: { ...aj, ...patch }, short, conflicts };
}

/**
 * TRF-26 — the locks of a dispatch of complete bales and loose thans, taken
 * in the order a bale switch takes them (the request's own lock is already
 * held by the caller → `bulk_receive_goods` → `dispatch-wh:<store>`), never
 * twice on one path. `bulk_receive_goods` keeps Edit Bale from appending to
 * or rewriting a bale inside the window.
 */
function lockedUnits(aj, fn) {
  return mutex.runExclusive('bulk_receive_goods', () =>
    mutex.runExclusive(`dispatch-wh:${norm(aj.from)}`, fn));
}

/**
 * TRF-26 (last check, R1 b) — room for a request's details: the cell's limit
 * less a small margin for the fields written right after a dispatch (the
 * load photo's link, a reminder's stamp). Later receipts are not guessed at.
 */
const RECORD_MARGIN = 1000;
const RECORD_ROOM = approvalQueueRepository.ACTION_JSON_MAX - RECORD_MARGIN;

/** The lists of a patch that grow with the load, emptied: what the record costs with no goods. */
function emptiedRecord(v, keep = false) {
  if (Array.isArray(v)) return keep ? v.map((x) => emptiedRecord(x)) : [];
  if (v && typeof v === 'object') {
    const o = {};
    // The lines of a load and of its picks stay (each costs its own words); every per-item list empties.
    for (const k of Object.keys(v)) o[k] = emptiedRecord(v[k], k === 'dispatched' || k === 'lines');
    return o;
  }
  return v;
}

/**
 * TRF-26 (last check, R1 b) — does what THIS dispatch is about to write fit
 * the request's one cell? `patches` are the writes exactly as they will be
 * stored (the parked package; for an admin's own dispatch also the record on
 * the road). '' when each fits; else the true refusal, naming the load and a
 * figure the same check accepts (a retry can never fit: never "try again").
 */
function recordTooLarge(aj, patches, preview) {
  const sizes = patches.map((p) => approvalQueueRepository.actionJSONLength(aj, p));
  const worst = Math.max(...sizes);
  if (worst <= RECORD_ROOM) return '';
  const at = sizes.indexOf(worst);
  const thans = Math.max(1, preview.uids.length);
  const own = approvalQueueRepository.actionJSONLength(aj, emptiedRecord(patches[at]));
  // The load's own cost a than; what fits, rounded down, a twentieth kept back
  // for numbers wider than this load's ("about", never a promise).
  const perThan = Math.max(1, (worst - own) / thans);
  const fit = Math.max(0, Math.floor((0.95 * (RECORD_ROOM - own) / perThan) / 10) * 10);
  const counts = transferUnits.loadCounts({ dispatched: preview.dispatched });
  const looseOnly = !counts.bales;
  const what = looseOnly ? `${preview.uids.length} loose thans` : `${transferUnits.qtyText(counts)} (${preview.uids.length} thans)`;
  logger.warn(`transferService: a load of ${preview.uids.length} thans is too large for one request (${worst} characters)`);
  return `This load is too large to record in one transfer: ${what}. `
    + `Send at most about ${fit} ${looseOnly ? 'loose thans' : 'thans'} in one transfer, and the rest in a second one.`;
}

/**
 * TRF-26 — dispatch (or park for an admin) a load of complete bales and
 * loose thans: v2 picks `{v:2, lines:[{b:[{n,c}], t:[{u,r,n,th,c}]}]}`.
 * Runs under lockedUnits. The order of writes is the EDB-3 order: freeze →
 * ids → park → freeze → flip. `opts.parked` (the admin's replay of a
 * package) neither parks nor unparks: the row already names its goods.
 *
 * @returns {Promise<{ok:boolean, aj?:object, review?:boolean, short?:boolean, differs?:boolean,
 *   dropped?:Array<object>, conflicts?:string[], message?:string}>}
 */
async function dispatchUnits(requestId, byUserId, picks, aj, opts = {}) {
  const inv = await inventoryRepository.getAll(true); // fresh, under the locks
  const plan = transferUnits.resolvePicks(inv, aj, picks);
  if (!plan.rows.length) {
    return { ok: false, message: 'No stock left for any line — decline the transfer instead.', dropped: plan.dropped };
  }
  // EDB-3 — the freeze first, before any write touches a row. Every bale
  // with a than in the load is named: complete bales and opened bales.
  const frozenBySwitch = () => require('./baleSwitch').frozenProblem(plan.numbers, aj.from, { verb: 'moved' });
  const heldFirst = await frozenBySwitch();
  if (heldFirst) return { ok: false, message: heldFirst.message };
  // Real ids before they are stored, minted unique against every id on the
  // sheet (a loose than is moved by its id alone).
  const taken = inv.filter((r) => !r._legacy).map((r) => String(r.baleUid));
  const uidByRow = await inventoryRepository.ensureRowUids(plan.rows, { taken });
  const ready = transferUnits.uniqueAfterMint(inv, uidByRow, plan);
  if (!ready.rows.length) {
    return { ok: false, message: 'Nothing was moved: the picked goods could not be told apart on the sheet. Open dispatch again and re-pick.', dropped: ready.dropped };
  }
  const leftOn = /^\d{4}-\d{2}-\d{2}$/.test(String(opts.leftOn || ''))
    ? String(opts.leftOn) : todayInLagos();  // TIME-1
  // The picks as stored: a loose than carries its REAL id from here on, so
  // the admin's replay finds it by id, never by its row position.
  // TRF-26 (review, A3) — and by that id alone, with the number it named
  // (checked again at the replay): row, than and container are needed only
  // before the id is real, and would cost the request's one cell dearly.
  const storedPicks = {
    v: 2,
    lines: ready.lines.map((l) => ({
      b: l.complete.map((b) => ({ n: b.n, c: b.c })),
      t: l.loosePicks.map((p) => ({ u: String(p.u), n: String(p.n) })),
    })),
  };
  const preview = transferUnits.settle(ready, ready.rows, []);
  // TRF-26 (last check, R1) — an ORDINARY load (no loose thans in the order or
  // the load, no line beyond its order) parks and is recorded exactly as the
  // legacy dispatch does, so everything after it runs today's code. Its park
  // keeps the mode and its v2 picks (compact) for a whole-bale-safe replay.
  // TRF-26 (final check) — and only while every row of each complete bale
  // carries the text the record names it by: the legacy receipt and reject
  // find a bale's rows by that text, so a bale written 0746 on some rows and
  // 746 on others is recorded by its row ids (the units record) instead.
  const ordinary = (dispatched) => transferUnits.ordinaryLoad(aj, dispatched) && transferUnits.plainSpelling(ready);
  const park = ordinary(preview.dispatched) ? {
    mode: 'bt', picks: transferUnits.compactPicks(storedPicks), bales: preview.bales, baleUids: preview.uids,
    dispatched: transferUnits.legacyDispatched(preview.dispatched),
    ...(ready.dropped.length ? { dropped: ready.dropped } : {}),
    leftOn, submittedBy: String(byUserId || ''), submittedAt: new Date().toISOString(),
  } : {
    mode: 'bt', picks: storedPicks, bales: preview.bales, openedBales: preview.openedBales,
    baleUids: preview.uids, dispatched: preview.dispatched, dropped: ready.dropped, leftOn,
    submittedBy: String(byUserId || ''), submittedAt: new Date().toISOString(),
  };
  // TRF-26 — the record this dispatch writes once the load is on the road.
  // `order`: the ids in the order the write returned them (the legacy record's order).
  const transitOf = (done, order = null) => {
    const tail = {
      dispatchedAt: new Date().toISOString(), dispatchedOn: leftOn,
      ...(opts.approvedBy ? { approvedBy: String(opts.approvedBy) } : {}),
      pendingDispatch: null,
    };
    if (ordinary(done.dispatched)) {
      // The legacy record, field for field (dispatchPickAndFlip's patch).
      const mine = new Set(done.uids);
      return {
        stage: STAGES.IN_TRANSIT, bales: done.bales, baleUids: order ? order.filter((u) => mine.has(u)) : done.uids,
        dispatched: transferUnits.legacyDispatched(done.dispatched), short: done.short, ...tail,
      };
    }
    return {
      stage: STAGES.IN_TRANSIT, bales: done.bales, openedBales: done.openedBales, baleUids: done.uids,
      units: done.units, dispatched: done.dispatched, short: done.short, differs: done.differs, ...tail,
    };
  };
  // TRF-26 (last check, R1 b) — the request is ONE sheet cell: what THIS
  // dispatch is about to write (the park; for an admin's own dispatch also the
  // record on the road; for the replay the record on the road) is measured
  // exactly as it will be stored, before anything is written or moved.
  const writes = opts.stageOnly ? [{ stage: STAGES.ADMIN_REVIEW, pendingDispatch: park }]
    : [...(opts.parked ? [] : [{ pendingDispatch: { ...park, direct: true } }]), transitOf(preview)];
  const tooLarge = recordTooLarge(aj, writes, preview);
  if (tooLarge) return { ok: false, message: tooLarge, tooLarge: true };
  if (opts.stageOnly) {
    const patch = { stage: STAGES.ADMIN_REVIEW, pendingDispatch: park };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await mirror(requestId, 'review_submitted', byUserId);
    await auditLogRepository.append('transfer.review_submitted',
      { requestId, bales: preview.bales, openedBales: preview.openedBales, thans: preview.uids.length, leftOn }, String(byUserId || ''));
    return { ok: true, aj: { ...aj, ...patch }, review: true, dropped: ready.dropped };
  }
  // EDB-3 — an admin's direct dispatch names its goods on its own row
  // before stock changes (complete AND opened bales); the replay does not.
  const direct = !opts.parked;
  if (direct) {
    try {
      await approvalQueueRepository.updateActionJSON(requestId, { pendingDispatch: { ...park, direct: true } });
    } catch (e) {
      logger.warn(`transferService: dispatch park for ${requestId} failed — ${e.message}`);
      return { ok: false, message: 'Nothing was moved: the transfer could not be updated. Try again in a minute.' };
    }
  }
  const unpark = async () => {
    if (!direct) return;
    try { await approvalQueueRepository.updateActionJSON(requestId, { pendingDispatch: null }); } catch (e) {
      logger.warn(`transferService: dispatch park for ${requestId} could not be removed — ${e.message}`);
    }
  };
  const held = await frozenBySwitch();
  if (held) {
    await unpark();
    return { ok: false, message: held.message };
  }
  // TRF-26 — what the write is told to expect of each row, from the PICK
  // (its number, the line's design, the source store), never from the read.
  const expect = new Map();
  const uids = [];
  // TRF-26 (review of step 1) — the loose rows by bale: the write leaves a
  // loose than whose bale is complete again on its own read (D2).
  const looseBales = new Map();
  ready.lines.forEach((l, i) => {
    const line = aj.lines[i] || {};
    const design = line.design;
    for (const b of l.complete) for (const r of b.rows) {
      uids.push(String(r.baleUid));
      expect.set(String(r.baleUid), { n: b.n, design, warehouse: aj.from });
    }
    l.loose.forEach((r, j) => {
      uids.push(String(r.baleUid));
      // Review of step 1: the line's shade and the container the row had on
      // the plan's read — a than changed in either inside the window stays.
      expect.set(String(r.baleUid), {
        n: String(l.loosePicks[j].n), design, warehouse: aj.from,
        ...(line.shade !== undefined ? { shade: line.shade } : {}),
        container: String(r.arrivalBatch == null ? '' : r.arrivalBatch),
      });
      const key = transferUnits.bKey(r);
      if (!looseBales.has(key)) looseBales.set(key, { key, store: aj.from, uids: [] });
      looseBales.get(key).uids.push(String(r.baleUid));
    });
  });
  // TRF-26 — never a flip with no ids (the by-number fallback has no store
  // scope), never with a token in the number list.
  if (!uids.length || uids.some((u) => !u)) {
    await unpark();
    return { ok: false, message: 'Nothing was moved: the picked goods have no row ids. Open dispatch again and re-pick.' };
  }
  const groups = ready.groups.map((g) => ({ key: g.key, n: g.n, uids: g.rows.map((r) => String(r.baleUid)), store: aj.from }));
  const stockEngine = require('./stockEngine');
  let flipped;
  try {
    flipped = await stockEngine.transition(transferUnits.numbersOnly(ready.numbers), AVAILABLE, IN_TRANSIT, aj.to, {
      uids, expect, wholeGroups: groups, uniqueUids: true, looseBales: [...looseBales.values()],
      on: leftOn, fromWarehouse: aj.from, ref: requestId,
    }, { event: 'dispatch', adminId: byUserId, approvalId: requestId });
  } catch (e) {
    let onRoad = true;
    try {
      const mine = new Set(uids);
      onRoad = (await inventoryRepository.getAll(true)).some((r) => mine.has(String(r.baleUid)) && r.status === IN_TRANSIT);
    } catch (e2) {
      logger.warn(`transferService: stock could not be re-read after a failed dispatch of ${requestId} — ${e2.message}`);
    }
    if (onRoad) logger.error(`transferService: dispatch of ${requestId} failed (${e.message}) with picked goods possibly on the road — the transfer keeps naming them`);
    else await unpark();
    throw e;
  }
  const groupDrops = Array.isArray(flipped && flipped.groupDrops) ? flipped.groupDrops : [];
  // TRF-26 (review of step 1) — what the write left out for a shared id or
  // a bale complete again is worded so, never as "taken".
  const shared = Array.isArray(flipped && flipped.dropped) ? flipped.dropped : [];
  const completeAgain = (Array.isArray(flipped && flipped.completeAgain) ? flipped.completeAgain : []).flatMap((g) => g.uids || []);
  let landed = (flipped || []).map((r) => String(r.baleUid));
  // TRF-26 (D2) — the safety net. The write flips a complete bale whole or
  // not at all; a part of one on the road anyway (a race the write's own
  // check missed) is sent back and the bale reported `no longer complete`.
  const stuck = new Set();
  const landedSet = new Set(landed);
  const partial = groups.filter((g) => g.uids.some((u) => landedSet.has(u)) && !g.uids.every((u) => landedSet.has(u)));
  if (partial.length) {
    const back = partial.flatMap((g) => g.uids.filter((u) => landedSet.has(u)));
    let returned = [];
    try {
      returned = await stockEngine.transition(transferUnits.numbersOnly(partial.map((g) => g.n)),
        IN_TRANSIT, AVAILABLE, aj.from, { uids: back, on: leftOn, fromWarehouse: aj.from, ref: requestId },
        { event: 'reject', adminId: byUserId, approvalId: requestId });
    } catch (e) {
      logger.error(`transferService: a part of a complete bale of ${requestId} could not be put back — ${e.message}`);
    }
    const home = new Set((returned || []).map((r) => String(r.baleUid)));
    // Rows that could not be put back ride as loose thans and their bale is
    // named in openedBales: never silent.
    back.filter((u) => !home.has(u)).forEach((u) => stuck.add(u));
    landed = landed.filter((u) => !home.has(u));
    logger.error(`transferService: ${requestId} — ${partial.length} complete bale(s) went in part; ${home.size} row(s) put back, ${stuck.size} still on the road`);
  }
  const flippedRows = landed.map((u) => ({ baleUid: u }));
  const done = transferUnits.settle(ready, flippedRows, groupDrops, { stuck, shared, completeAgain });
  if (!done.uids.length) {
    await unpark();
    return { ok: false, message: 'Stock changed while dispatching — every picked bale was taken by another transaction. Open dispatch again and re-pick.', dropped: done.dropped };
  }
  const patch = transitOf(done, landed);
  await approvalQueueRepository.updateActionJSON(requestId, patch);
  await mirror(requestId, 'dispatched', byUserId);
  await auditLogRepository.append('transfer.dispatched',
    { requestId, dispatched: patch.dispatched, short: done.short, differs: done.differs, dropped: done.dropped, dispatchedOn: leftOn },
    String(byUserId || ''));
  // TRF-26 (review of step 1) — `conflicts` is what the existing readers
  // print as "taken by another transaction": goods lost to another action
  // only, never a pick refused as "twice" or "not a bale number".
  const LOST = new Set(['gone', 'no longer complete', 'taken']);
  const conflicts = [...new Set(done.dropped.filter((d) => d.th === undefined && LOST.has(d.why)).map((d) => d.n))];
  return { ok: true, aj: { ...aj, ...patch }, short: done.short, differs: done.differs, dropped: done.dropped, conflicts };
}

/**
 * Destination receiver confirms: bales sellable @ destination; row closed.
 * @returns {Promise<{ok:boolean, aj?:object, message?:string}>}
 */
/**
 * TRF-21 (owner, 30-Sep-2026: "the goods received by the receiver do not
 * come in the same batch … whichever goods he receives by that time, they
 * can be updated instantly") — what a transfer's receipt looks like so far.
 *
 * The record rides the same ApprovalQueue row (no column, no sheet, no
 * migration): `receivedBales` (printed numbers confirmed so far),
 * `receivedUids` (the rows those confirmations covered) and `receipts[]`
 * (one entry per delivery: when, who, which bales). The row stays
 * `pending` / `in_transit` until the LAST bale is confirmed — `approved`
 * still means "everything received", exactly as every reader expects.
 *
 * @param {object} aj transfer actionJSON
 * @returns {{bales:string[], received:string[], remaining:string[], uids:string[],
 *   receivedUids:string[], remainingUids:string[], receipts:object[], partial:boolean}}
 */
function receiptState(aj) {
  const a = aj || {};
  // TRF-26 — a load of complete bales and loose thans is received by UNITS:
  // its complete numbers and one `t#<i>` per line of loose thans.
  const bales = transferUnits.unitsOf(a);
  const baleSet = new Set(bales);
  const received = [];
  const seen = new Set();
  for (const b of (Array.isArray(a.receivedBales) ? a.receivedBales : []).map(String)) {
    if (baleSet.has(b) && !seen.has(b)) { seen.add(b); received.push(b); }
  }
  const remaining = bales.filter((b) => !seen.has(b));
  const uids = (Array.isArray(a.baleUids) ? a.baleUids : []).map(String);
  const gotUid = new Set((Array.isArray(a.receivedUids) ? a.receivedUids : []).map(String));
  const receivedUids = uids.filter((u) => gotUid.has(u));
  const remainingUids = uids.filter((u) => !gotUid.has(u));
  const receipts = Array.isArray(a.receipts) ? a.receipts : [];
  return {
    bales, received, remaining, uids, receivedUids, remainingUids, receipts,
    partial: received.length > 0 && remaining.length > 0,
    bt: Array.isArray(a.units),
  };
}

/**
 * Confirm arrival of a transfer — the whole outstanding load, or (TRF-21)
 * the bales that physically arrived in THIS delivery.
 *
 * @param {string} requestId
 * @param {string} byUserId the receiver (or an admin in that seat)
 * @param {{bales?:string[]}} [opts] printed numbers received now; absent =
 *   everything still on the road (the pre-TRF-21 path, byte-identical).
 * @returns {Promise<{ok:boolean, aj?:object, mismatch?:object|null, closed?:boolean,
 *   received?:string[], remaining?:string[], message?:string}>}
 */
async function confirmReceipt(requestId, byUserId, opts = {}) {
  // SEC-P2 (H3): serialized with dispatch/abort on the same request.
  return mutex.runExclusive(requestId, () => confirmReceiptInner(requestId, byUserId, opts));
}

async function confirmReceiptInner(requestId, byUserId, opts = {}) {
  const row = await findTransfer(requestId);
  if (!row) return { ok: false, message: 'transferService: transfer not found' };
  if (row.status !== 'pending' || row.actionJSON.stage !== STAGES.IN_TRANSIT) {
    return { ok: false, message: `transferService: cannot confirm (${row.status}/${row.actionJSON.stage})` };
  }
  const aj = row.actionJSON;
  const state = receiptState(aj);
  // Review (30-Sep) — a printed number can ride two lines of one transfer
  // (the same number in two containers is two bales). A subset keyed on
  // numbers alone would flip both; such a load is received in one go.
  // TRF-26 (review of step 1) — a units row recorded before `baleAt` still
  // resolves a number by its normalised form: there, 746 and 0746 are one.
  const sameKey = state.bt && !transferUnits.hasBaleAt(aj)
    ? (b) => (transferUnits.isLooseToken(b) ? b : transferUnits.numKey(b)) : (b) => b;
  if (Array.isArray(opts.bales) && new Set(state.bales.map(sameKey)).size !== state.bales.length) {
    return { ok: false, message: 'transferService: this load carries the same bale number more than once — receive it in one go with ✅ Received' };
  }
  // Review (30-Sep) — every bale is on the record as received but the row
  // is still open (the status write failed after the record write, or the
  // process died between them): close it, flip nothing, book nothing twice.
  if (state.bales.length && !state.remaining.length) {
    const approverLabel = await require('./approverStamp').labelFor({ actionJSON: aj, actorId: null });
    await approvalQueueRepository.updateStatus(requestId, 'approved', new Date().toISOString(), approverLabel);
    await mirror(requestId, 'received', byUserId, { recovered: true, delivery: state.receipts.length });
    await auditLogRepository.append('transfer.received',
      { requestId, recovered: true, deliveries: state.receipts.length }, String(byUserId || ''));
    return { ok: true, aj, mismatch: null, closed: true, received: [], remaining: [], recovered: true, delivery: state.receipts.length };
  }
  // TRF-21 — which bales this delivery covers. A number already confirmed
  // by an earlier delivery is dropped (a stale picker card must never
  // count a bale twice); a number the transfer never carried is ignored.
  let picked;
  if (Array.isArray(opts.bales)) {
    const remainingSet = new Set(state.remaining);
    picked = [...new Set(opts.bales.map(String))].filter((b) => remainingSet.has(b));
    if (!picked.length) {
      return { ok: false, message: state.remaining.length
        ? 'transferService: none of those bales is still on the road for this transfer'
        : 'transferService: every bale of this transfer is already received' };
    }
  } else {
    picked = state.remaining;
  }
  // A row that never carried a bale list (nothing was logged at dispatch)
  // keeps the pre-TRF-21 close: flip nothing, settle the row.
  const bareRow = !state.bales.length;
  if (!picked.length && !bareRow) return { ok: false, message: 'transferService: nothing left to receive' };
  const everything = picked.length === state.remaining.length;
  // TRF-INT1 — flip exactly the rows dispatch logged (uids); transfers from
  // before uid storage fall back to printed numbers scoped to the transfer's
  // own destination (dispatch stamped the rows there), so a same-numbered
  // bale elsewhere can never be flipped by this receive.
  const hasUids = state.uids.length > 0;
  let uids = state.remainingUids;
  let emptyUnits = [];
  let staleRows = [];
  let btRows = null;
  if (state.bt) {
    // TRF-26 — every path of a units row resolves each unit to its rows: a
    // token to its line's loose thans, a number to its complete bale's rows
    // (`baleAt`). Review of step 1: the CLOSING delivery flips every
    // remaining row by id, as the legacy whole receipt does — no row is ever
    // left on the road by a number edited under it; a part delivery flips
    // only the rows that still carry their unit's number. A stale row is
    // reported either way.
    btRows = await inventoryRepository.getAll(true);
    const r = transferUnits.uidsOfUnits(aj, picked, btRows, state.remainingUids);
    uids = everything ? state.remainingUids : r.uids;
    emptyUnits = r.empty;
    staleRows = r.stale;
  } else if (hasUids && !everything) {
    // TRF-21 — a subset: the transfer stores uids per ROW, not per bale, so
    // the rows of the picked bales are resolved from the sheet (any status
    // — a hand-flipped row still belongs to its bale and is counted as
    // expected, so the mismatch check below still sees it).
    const want = new Set(state.remainingUids);
    const pickedSet = new Set(picked.map((b) => b.toLowerCase()));
    // Fresh, under the lock — deciding what to flip from a cached snapshot
    // is how a row edited seconds ago gets flipped by the wrong bale.
    uids = (await inventoryRepository.getAll(true))
      .filter((r) => want.has(String(r.baleUid)) && pickedSet.has(String(r.packageNo || '').toLowerCase()))
      .map((r) => String(r.baleUid));
  }
  const arrivedOn = todayInLagos();  // TIME-1
  // A uid transfer whose picked rows resolve to NOTHING must not fall
  // through to the unscoped printed-number path (transitionBales treats an
  // empty uid list as "no uid filter") — flip nothing, report the mismatch.
  // TRF-26 — a token is never a bale number: the number list is numbers only.
  const flipped = (hasUids && !uids.length) ? []
    : await require('./stockEngine').transition(state.bt ? transferUnits.numbersOnly(picked) : picked, IN_TRANSIT, AVAILABLE, null,
      Object.assign(hasUids ? { uids } : { warehouse: aj.to },
        // BMV-1 — prev_state keeps the ORIGIN visible after arrival:
        // "in_transit @ IDUMOTA".
        { on: arrivedOn, fromWarehouse: aj.from, ref: requestId }),
      { event: 'receive', adminId: byUserId, approvalId: requestId });
  // Result check: fewer rows than expected means the sheet was touched
  // outside the pipeline (hand edit / cross-contamination). The goods are
  // physically here, so the receipt still applies — but never silently.
  const expected = hasUids ? uids.length : null;
  const flippedPkgs = new Set(flipped.map((r) => String(r.packageNo).toLowerCase()));
  const pickedDistinct = new Set(picked.map((b) => b.toLowerCase())).size;
  // TRF-21 — the bale count is checked on the uid SUBSET path too: its rows
  // are resolved from the live sheet, so a bale whose rows were edited away
  // resolves to NO uid at all and would otherwise pass as "0 of 0 flipped".
  // The whole-load uid path keeps the row comparison alone (one number on
  // two lines is two bales there, and the rows already say so).
  let mismatch;
  if (state.bt) {
    // TRF-26 (review of step 1) — a units row counts in B + t: complete
    // bales by number, loose thans by count; a token is never a bale.
    const bad = flipped.length !== uids.length || emptyUnits.length > 0 || staleRows.length > 0;
    const c = bad ? transferUnits.unitFlipCounts(aj, picked, btRows, state.remainingUids, flipped.map((r) => String(r.baleUid))) : null;
    mismatch = bad ? {
      expectedRows: everything ? uids.length : uids.length + staleRows.length, flippedRows: flipped.length,
      expectedBales: c.expected.bales, flippedBales: c.flipped.bales, expected: c.expected, flipped: c.flipped,
      stale: staleRows, empty: emptyUnits,
    } : null;
  } else {
    mismatch = ((hasUids && flipped.length !== expected)
      || ((!hasUids || !everything) && flippedPkgs.size !== pickedDistinct))
      ? { expectedRows: expected, flippedRows: flipped.length, expectedBales: pickedDistinct, flippedBales: flippedPkgs.size }
      : null;
  }
  if (mismatch) {
    await auditLogRepository.append('transfer.receive_mismatch', { requestId, ...mismatch }, String(byUserId || ''));
  }
  const now = new Date().toISOString();
  const receivedBales = [...state.received, ...picked];
  const receivedUids = [...state.receivedUids, ...uids];
  const remaining = state.remaining.filter((b) => !picked.includes(b));
  const receipts = [...state.receipts, {
    at: now, on: arrivedOn, by: String(byUserId || ''), bales: picked, rows: flipped.length,
  }];
  // TRF-21 — a delivery that is part of a series is written to the row
  // (a single all-at-once receipt keeps the pre-TRF-21 record untouched).
  const series = receipts.length > 1 || remaining.length > 0;
  const patch = series ? { receivedBales, receivedUids, receipts, lastReceivedAt: now } : null;
  const ajOut = patch ? { ...aj, ...patch } : aj;
  // Review (30-Sep) — on the CLOSING delivery the status flip is written
  // before the bookkeeping patch: a failure between the two then leaves a
  // closed row missing one record line (AuditLog has it), never an open row
  // whose record says everything arrived (see the recovery branch above).
  if (!remaining.length) {
    // APR-1 — `byUserId` here is the destination RECEIVER, not an approver.
    // labelFor reads the admin who released the transfer off the record.
    const approverLabel = await require('./approverStamp')
      .labelFor({ actionJSON: ajOut, actorId: null });
    await approvalQueueRepository.updateStatus(requestId, 'approved', now, approverLabel);
  }
  if (patch) await approvalQueueRepository.updateActionJSON(requestId, patch);
  // One Transactions row per delivery (owner default, 30-Sep-2026): the
  // bales confirmed that day, not the whole load.
  const totalSent = (aj.dispatched || []).reduce((s, d) => s + d.sent, 0) || (aj.bales || []).length;
  const linesOf = () => {
    const ds = Array.isArray(aj.dispatched) ? aj.dispatched : [];
    const pickedSet = new Set(picked);
    const hit = ds.filter((d, i) => (Array.isArray(d.bales) && d.bales.some((b) => pickedSet.has(String(b))))
      // TRF-26 — a line whose loose thans arrived in this delivery.
      || (state.bt && pickedSet.has(transferUnits.looseToken(i))));
    return hit.length ? hit : (aj.lines || []);
  };
  const txnLines = series ? linesOf() : (aj.lines || []);
  // TRF-26 — a delivery that carries loose thans is counted in thans on the
  // Transactions row (one number); the B + t split goes to the audit line
  // and the mirror. Review of step 1: decided per DELIVERY — a delivery of
  // complete bales only counts bales, as today, on any load.
  const split = state.bt ? transferUnits.unitCounts(aj, picked) : null;
  const loose = !!split && split.thans > 0;
  const splitOf = () => (split ? { thans: uids.length, counts: split } : {});
  // Review of step 1: on a units row `bales` counts complete bales only.
  const baleCount = split ? split.bales : picked.length;
  const remainingCount = state.bt ? transferUnits.unitCounts(aj, remaining) : remaining.length;
  if (!remaining.length) {
    await mirror(requestId, 'received', byUserId, series ? { delivery: receipts.length, bales: baleCount, ...splitOf() } : { ...splitOf() });
  } else {
    await mirror(requestId, 'partly_received', byUserId,
      { delivery: receipts.length, bales: baleCount, remaining: remainingCount, ...splitOf() });
  }
  await transactionsRepository.append({
    user: String(byUserId || ''), action: ACTION,
    design: txnLines.map((l) => l.design).join('+'),
    // MIX-1 — an older open row may still carry 'DEFAULT': never into the sheet.
    color: txnLines.map((l) => (isNoShade(l.shade) ? '' : l.shade)).join('+'),
    qty: loose ? uids.length : (series ? picked.length : totalSent), before: aj.from || '', after: aj.to || '', status: 'completed',
    // TRF-16 — the physical departure date the dispatcher chose. The
    // SalesDate column is this sheet's business-date column; backdatedStamp
    // only stamps sell/sale actions, so a transfer row stays unstamped.
    salesDate: aj.dispatchedOn || '',
  });
  if (!remaining.length) {
    await auditLogRepository.append('transfer.received',
      series ? { requestId, deliveries: receipts.length, bales: baleCount, ...splitOf() } : { requestId, ...splitOf() },
      String(byUserId || ''));
  } else {
    await auditLogRepository.append('transfer.partly_received',
      { requestId, delivery: receipts.length,
        ...(state.bt ? { bales: transferUnits.numbersOnly(picked), units: picked } : { bales: picked }),
        remaining: remainingCount, ...splitOf() }, String(byUserId || ''));
  }
  // WH-R1 — a delivery that landed goods at a removed destination is
  // accepted; every admin is told once per delivery.
  if (flipped.length) await tellGoodsBack({ key: `${requestId}#${receipts.length}`, requestId, action: 'transfer_receipt', stores: [aj.to] });
  return { ok: true, aj: ajOut, mismatch, closed: !remaining.length, received: picked, remaining, delivery: receipts.length };
}

/* ── TRF-22: the receipt gate — the receiver reports, one admin confirms ── */

/** The receipt reports on a row (every report ever made, in order). */
function receiptReports(aj) {
  return Array.isArray(aj && aj.receiptReports) ? aj.receiptReports : [];
}

/** The report waiting for an admin, or null. */
function pendingReport(aj) {
  const n = Number(aj && aj.pendingReceipt) || 0;
  if (!n) return null;
  return receiptReports(aj).find((r) => Number(r.n) === n && r.status === 'pending') || null;
}

/**
 * TRF-22 (owner, 07-Oct-2026: "there shall be one extra gate after the goods
 * are received by the recipient … one admin will approve, which will flip
 * the bill details from in transit to received") — the receiver REPORTS a
 * delivery: which bales arrived (all outstanding when `bales` is absent)
 * and, once the photo gate lands, the receipt document. Nothing moves on
 * the sheet. The report rides the transfer's own row as `receiptReports[]`
 * (one entry per report, numbered for life — a sent-back report keeps its
 * number) with `pendingReceipt` = the number waiting for an admin.
 *
 * @param {string} requestId
 * @param {string} byUserId the receiver (or an admin in that seat)
 * @param {{bales?:string[]}} [opts]
 * @returns {Promise<{ok:boolean, aj?:object, n?:number, bales?:string[], all?:boolean, message?:string}>}
 */
async function reportReceipt(requestId, byUserId, opts = {}) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'transferService: transfer not found' };
    const aj = row.actionJSON;
    if (row.status !== 'pending' || aj.stage !== STAGES.IN_TRANSIT) {
      return { ok: false, message: `transferService: cannot report a receipt (${row.status}/${aj.stage})` };
    }
    if (pendingReport(aj)) {
      return { ok: false, message: `transferService: receipt ${aj.pendingReceipt} is already with the admins — wait for their decision` };
    }
    const state = receiptState(aj);
    let bales = null;
    if (Array.isArray(opts.bales)) {
      const remaining = new Set(state.remaining);
      bales = [...new Set(opts.bales.map(String))].filter((b) => remaining.has(b));
      if (!bales.length) return { ok: false, message: 'transferService: none of those bales is still on the road for this transfer' };
    }
    const reports = receiptReports(aj).map((r) => ({ ...r }));
    const n = reports.length + 1;
    const now = new Date().toISOString();
    reports.push({
      n, at: now, on: todayInLagos(), by: String(byUserId || ''), status: 'pending',
      bales: bales || state.remaining, all: !bales, doc: null,
    });
    const patch = { receiptReports: reports, pendingReceipt: n, receiptReportedAt: now };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    // TRF-26 (review of step 1) — on a units row `bales` counts complete bales only.
    const units = bales || state.remaining;
    await mirror(requestId, 'receipt_reported', byUserId, state.bt
      ? { n, bales: transferUnits.numbersOnly(units).length, counts: transferUnits.unitCounts(aj, units) }
      : { n, bales: units.length });
    await auditLogRepository.append('transfer.receipt_reported', state.bt
      ? { requestId, n, bales: transferUnits.numbersOnly(units), units }
      : { requestId, n, bales: units }, String(byUserId || ''));
    return { ok: true, aj: { ...aj, ...patch }, n, bales: bales || state.remaining, all: !bales };
  });
}

/**
 * TRF-22 — one admin confirms the reported receipt: the REAL receipt runs
 * now with the reporter's bales (TRF-21 confirmReceipt, byte-identical
 * effects: rows flip, Transactions, movements, status), the report's
 * document is stamped on the delivery, the report is marked confirmed.
 * Two people on every receipt: the admin must not be the reporter.
 */
async function confirmReportedReceipt(requestId, adminId) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'transferService: transfer not found' };
    const aj = row.actionJSON;
    const rep = pendingReport(aj);
    if (row.status !== 'pending' || aj.stage !== STAGES.IN_TRANSIT || !rep) {
      return { ok: false, message: `transferService: no receipt awaiting confirmation (${row.status}/${aj.stage})` };
    }
    if (String(rep.by) === String(adminId)) {
      return { ok: false, message: 'transferService: you reported this receipt — a different admin must confirm it (two people on every receipt)' };
    }
    const res = await confirmReceiptInner(requestId, rep.by, rep.all ? {} : { bales: rep.bales });
    if (!res.ok) return res;
    // Re-read: confirmReceiptInner wrote the delivery; stamp the document on
    // it and settle the report. (The status flip, when closing, is already on
    // the sheet — a failure here leaves a confirmed delivery whose report
    // still reads pending, which the card shows and the admin can re-tap.)
    const fresh = await findTransfer(requestId);
    const live = (fresh && fresh.actionJSON) || res.aj;
    const now = new Date().toISOString();
    const reports = receiptReports(live).map((r) => (Number(r.n) === rep.n
      ? { ...r, status: 'confirmed', confirmedBy: String(adminId), confirmedAt: now, delivery: res.delivery || null } : r));
    const patch = { receiptReports: reports, pendingReceipt: null };
    if (rep.doc && (rep.doc.fileId || rep.doc.url)) {
      const entry = { url: rep.doc.url || '', name: rep.doc.name || '', fileId: rep.doc.fileId || '', mime: rep.doc.mime || '', by: String(rep.by), at: rep.at };
      patch.receiveDoc = entry;
      const n = Number(res.delivery) || 0;
      if (n > 0 && Array.isArray(live.receipts) && n <= live.receipts.length) {
        patch.receipts = live.receipts.map((r, i) => (i === n - 1 ? { ...r, doc: { url: entry.url, name: entry.name, fileId: entry.fileId, mime: entry.mime } } : r));
      }
    }
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await mirror(requestId, 'receipt_confirmed', adminId, { n: rep.n, delivery: res.delivery || null, closed: !!res.closed });
    await auditLogRepository.append('transfer.receipt_confirmed', { requestId, n: rep.n, bales: rep.bales, delivery: res.delivery || null }, String(adminId));
    return { ...res, aj: { ...live, ...patch }, report: { ...rep, confirmedBy: String(adminId) } };
  });
}

/**
 * TRF-22 — the admin sends a reported receipt back: nothing flipped, the
 * report stays on the row as `sent_back` with the reason, the receiver's
 * card returns so they can report again.
 */
async function sendBackReceipt(requestId, adminId, reason) {
  return mutex.runExclusive(requestId, async () => {
    const row = await findTransfer(requestId);
    if (!row) return { ok: false, message: 'transferService: transfer not found' };
    const aj = row.actionJSON;
    const rep = pendingReport(aj);
    if (row.status !== 'pending' || aj.stage !== STAGES.IN_TRANSIT || !rep) {
      return { ok: false, message: `transferService: no receipt awaiting confirmation (${row.status}/${aj.stage})` };
    }
    const now = new Date().toISOString();
    const reports = receiptReports(aj).map((r) => (Number(r.n) === rep.n
      ? { ...r, status: 'sent_back', sentBackBy: String(adminId), sentBackAt: now, reason: String(reason || '') } : r));
    const patch = { receiptReports: reports, pendingReceipt: null, receiptSentBackAt: now };
    await approvalQueueRepository.updateActionJSON(requestId, patch);
    await mirror(requestId, 'receipt_sent_back', adminId, { n: rep.n, reason: String(reason || '') });
    await auditLogRepository.append('transfer.receipt_sent_back', { requestId, n: rep.n, reason: String(reason || '') }, String(adminId));
    return { ok: true, aj: { ...aj, ...patch }, report: { ...rep, sentBackBy: String(adminId), reason: String(reason || '') } };
  });
}

/**
 * Decline (pre-dispatch: nothing was moved, just close) or reject
 * (post-dispatch: revert the logged bales to the source).
 * @returns {Promise<{ok:boolean, aj?:object, kind?:string, message?:string}>}
 */
async function abort(requestId, byUserId) {
  // SEC-P2 (H3): serialized with dispatch/confirmReceipt on the same request.
  return mutex.runExclusive(requestId, () => abortInner(requestId, byUserId));
}

async function abortInner(requestId, byUserId) {
  const row = await findTransfer(requestId);
  if (!row) return { ok: false, message: 'transferService: transfer not found' };
  if (row.status !== 'pending') return { ok: false, message: `transferService: transfer already ${row.status}` };
  const aj = row.actionJSON;
  const kind = aj.stage === STAGES.IN_TRANSIT ? 'rejected' : 'declined';
  let mismatch = null;
  let wentHome = 0; // WH-R1 — rows this reject put back on the shelf at the source
  const state = receiptState(aj);
  if (kind === 'rejected') {
    // Bales were logged at dispatch — send them home. TRF-INT1: exactly the
    // logged rows (uids), or printed numbers scoped to this transfer's
    // destination for pre-uid transfers; result checked, never silent.
    // TRF-21 — only the bales still ON THE ROAD go back; a bale confirmed
    // by an earlier delivery is live at the destination and stays there.
    const hasUids = state.uids.length > 0;
    let homeUids = state.remainingUids;
    let btEmpty = [];
    let btRows = null;
    if (state.bt && state.received.length) {
      // TRF-26 (review of step 1) — after a part delivery every remaining row
      // goes home EXCEPT the rows of a unit already received, found through
      // the record (baleAt / thanUids), never by the number a row carries
      // now. A remaining unit that resolves no row is never silent.
      btRows = await inventoryRepository.getAll(true);
      const received = new Set(transferUnits.unitRecordUids(aj, state.received, btRows));
      homeUids = state.remainingUids.filter((u) => !received.has(u));
      btEmpty = transferUnits.uidsOfUnits(aj, state.remaining, btRows, state.remainingUids).empty;
    } else if (state.bt) {
      // TRF-26 (review of step 1) — nothing received yet: every remaining row
      // goes home by id, as the legacy path does.
      homeUids = state.remainingUids;
    } else if (hasUids && state.received.length) {
      // Review (30-Sep) — after a partial delivery only the rows of the
      // bales STILL ON THE ROAD go home. A bale recorded received whose rows
      // could not be matched at the time (a hand-edited number cell) still
      // has its uids in the outstanding list; the card promised it stays,
      // so a row that no longer answers to an outstanding number is left
      // for a human (the sentinel names it), never sent home by guesswork.
      const still = new Set(state.remaining.map((b) => b.toLowerCase()));
      const byUid = new Map((await inventoryRepository.getAll(true)).map((r) => [String(r.baleUid), r]));
      homeUids = state.remainingUids.filter((u) => {
        const r = byUid.get(u);
        return !!r && still.has(String(r.packageNo || '').toLowerCase());
      });
    }
    const flipped = (hasUids && !homeUids.length) ? []
      : await require('./stockEngine').transition(state.bt ? transferUnits.numbersOnly(state.remaining) : state.remaining, IN_TRANSIT, AVAILABLE, aj.from,
        Object.assign(hasUids ? { uids: homeUids } : { warehouse: aj.to },
          { on: todayInLagos(), fromWarehouse: aj.from, ref: requestId }),  // TIME-1
        { event: 'reject', adminId: byUserId, approvalId: requestId });
    wentHome = (flipped || []).length;
    const expected = hasUids ? homeUids.length : null;
    const flippedPkgs = new Set(flipped.map((r) => String(r.packageNo)));
    if ((hasUids && flipped.length !== expected) || btEmpty.length
      || (!hasUids && !state.bt && flippedPkgs.size !== state.remaining.length)) {
      if (state.bt) {
        // Review of step 1: counted in B + t, never a token as a bale.
        const rows = btRows || await inventoryRepository.getAll(true);
        const c = transferUnits.unitFlipCounts(aj, state.remaining, rows, state.remainingUids, flipped.map((r) => String(r.baleUid)));
        mismatch = { expectedRows: expected, flippedRows: flipped.length, expectedBales: c.expected.bales, flippedBales: c.flipped.bales,
          expected: c.expected, flipped: c.flipped, empty: btEmpty };
      } else {
        mismatch = { expectedRows: expected, flippedRows: flipped.length, expectedBales: state.remaining.length, flippedBales: flippedPkgs.size };
      }
      await auditLogRepository.append('transfer.reject_mismatch', { requestId, ...mismatch }, String(byUserId || ''));
    }
  }
  // TRF-20 review — the person who closed it IS the record (the transfer
  // approver ids alone name only the releasing admin, so every declined
  // transfer left the Approver column blank).
  const approverLabel = await require('./approverStamp')
    .labelFor({ actionJSON: aj, actorId: byUserId, actorAlways: true });
  await approvalQueueRepository.updateStatus(requestId, 'rejected', new Date().toISOString(), approverLabel);
  // TRF-26 — a units row counts what went home and what stayed in B + t.
  const counted = (units) => (state.bt ? transferUnits.unitCounts(aj, units) : units.length);
  await auditLogRepository.append(`transfer.${kind}`,
    state.received.length ? { requestId, returned: counted(state.remaining), kept: counted(state.received) } : { requestId },
    String(byUserId || ''));
  await mirror(requestId, kind, byUserId,
    state.received.length ? { returned: counted(state.remaining), kept: counted(state.received) } : {});
  // WH-R1 — bales sent home to a source that is removed are accepted; every
  // admin is told once. A notice never fails the reject it follows.
  if (wentHome) await tellGoodsBack({ key: requestId, requestId, action: 'transfer_stock', stores: [aj.from] });
  return { ok: true, aj, kind, mismatch, returned: state.remaining, kept: state.received };
}

/**
 * Attach a dispatch- or receive-time document (photo / PDF of the load) to a
 * transfer. The link rides the existing ApprovalQueue actionJSON — no schema
 * change — under `dispatchDoc` / `receiveDoc`. Best-effort metadata only; it
 * never moves inventory or changes the stage.
 *
 * @param {string} requestId
 * @param {'dispatch'|'receive'} kind
 * @param {{url?:string, name?:string, fileId?:string, by?:string, delivery?:number}} doc
 * @returns {Promise<{ok:boolean, key?:string, message?:string}>}
 */
async function attachDoc(requestId, kind, doc = {}) {
  // TRF-INT2 — updateActionJSON is read-merge-write; unserialized it can race
  // a stage change on the same row and resurrect the old stage. Same key as
  // dispatch/receive/abort, so doc writes and stage writes take turns.
  return mutex.runExclusive(requestId, () => attachDocInner(requestId, kind, doc));
}

async function attachDocInner(requestId, kind, doc = {}) {
  const row = await findTransfer(requestId);
  if (!row) return { ok: false, message: 'transferService: transfer not found' };
  const key = kind === 'receive' ? 'receiveDoc' : 'dispatchDoc';
  const entry = {
    url: doc.url || '',
    name: doc.name || '',
    fileId: doc.fileId || '',
    // TRF-9 — photo vs PDF matters at view time: sendPhoto and sendDocument
    // reject each other's file_ids, so remember which kind this was.
    mime: doc.mime || '',
    by: String(doc.by || ''),
    at: new Date().toISOString(),
  };
  const patch = { [key]: entry };
  // TRF-21 — a receipt photo belongs to ITS delivery (`doc.delivery`,
  // 1-based, carried from confirmReceipt through the photo gate): stamp
  // that entry, so an earlier delivery's photo is not lost when the next
  // one overwrites `receiveDoc`. A post-hoc attach names no delivery and
  // touches `receiveDoc` alone.
  const n = Number(doc.delivery) || 0;
  if (kind === 'receive' && n > 0 && Array.isArray(row.actionJSON.receipts) && n <= row.actionJSON.receipts.length) {
    const receipts = row.actionJSON.receipts.map((r) => ({ ...r }));
    receipts[n - 1].doc = { url: entry.url, name: entry.name, fileId: entry.fileId, mime: entry.mime };
    patch.receipts = receipts;
  }
  // TRF-22 — a REPORTED receipt's document belongs to its report until an
  // admin confirms it (confirmReportedReceipt then copies it onto the
  // delivery and receiveDoc); it must not overwrite the last confirmed doc.
  const rn = Number(doc.report) || 0;
  if (kind === 'receive' && rn > 0) {
    const reports = receiptReports(row.actionJSON).map((r) => (Number(r.n) === rn
      ? { ...r, doc: { url: entry.url, name: entry.name, fileId: entry.fileId, mime: entry.mime } } : r));
    delete patch.receiveDoc;
    patch.receiptReports = reports;
  }
  await approvalQueueRepository.updateActionJSON(requestId, patch);
  await mirror(requestId, `${kind}_doc`, entry.by, { url: entry.url });
  await auditLogRepository.append(`transfer.${kind}_doc`, { requestId, url: entry.url, name: entry.name }, entry.by);
  return { ok: true, key };
}

module.exports = {
  ACTION,
  STAGES,
  uniqueTransferId,
  availableBales,
  selectByQuantity,
  getOpenTransfers,
  getActionableFor,
  findTransfer,
  createTransferRequest,
  nameCustomer,
  findByIdemKey,
  setExpected,
  applyCustomerDecision,
  noteCustomerDeciding,
  noteCustomerRefused,
  settleCustomerDecision,
  owesDecisionNotice,
  transfersOwingDecisionNotice,
  customerDecisionNote,
  customerCreatedBy,
  customerRequestRejectable,
  customerRequestState,
  syncCustomerDecision,
  CUSTOMER_OUTCOME,
  dispatch,
  submitForAdminReview,
  approveDispatch,
  sendBackFromReview,
  confirmReceipt,
  receiptState,
  reportReceipt,
  confirmReportedReceipt,
  sendBackReceipt,
  receiptReports,
  pendingReport,
  abort,
  attachDoc,
  _internals: { applyOutcome },
};
