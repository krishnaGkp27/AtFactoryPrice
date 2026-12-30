/**
 * Inventory business logic — Package/Than ORM layer.
 * Supports drill-down/up queries, per-than and per-package selling, and approval workflow.
 */

const inventoryRepository = require('../repositories/inventoryRepository');
const { todayInLagos } = require('../utils/dates');
// STK-E1 — every stock mutation names its event + authority through here.
const stockEngine = require('./stockEngine');
const stockBuckets = require('../utils/stockBuckets');
const transactionsRepository = require('../repositories/transactionsRepository');
const auditLogRepository = require('../repositories/auditLogRepository');
const approvalQueueRepository = require('../repositories/approvalQueueRepository');
const riskEvaluate = require('../risk/evaluate');
const config = require('../config');
const logger = require('../utils/logger');
const mutex = require('../utils/asyncMutex');
const { bus: erpBus, emitAsync: erpEmitAsync } = require('../events/erpEventBus');
// CUR-1 — every printed figure states its side: money.sale/saleRate for the
// Inventory-changing replies (bare, BUSINESS_RULES §17), money.expense for
// the one office-expense reply this executor writes.
const money = require('../utils/money');

/**
 * CUS-2 — canonicalize an Inventory soldTo spelling into {name, id} for
 * ledger reversal stamping. Falls back to the raw spelling (walk-ins,
 * pre-CUS-1 rows) with an empty id — never throws.
 */
/**
 * RET-3 — the rate an approved return is credited at.
 *
 * Order: an explicit `pricePerYard` on the request (the slot the return
 * card fills once it asks for one) → the row's own rate → 0. RET-9 — the
 * rows come in at the rate their own sale charged (`chargedRatesFor`); the
 * stock cell is what is left when that sale is not on record.
 * Transactions cannot be the source: it has no bale column to look up by.
 *
 * Returns the total credit and the weighted rate that reproduces it, so a
 * whole-bale return of thans priced differently still credits the exact sum.
 */
function returnCreditFor(aj, rows) {
  const list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean);
  const override = Number(aj && aj.pricePerYard) > 0 ? Number(aj.pricePerYard) : 0;
  const yards = list.reduce((s, t) => s + (Number(t.yards) || 0), 0);
  const amount = list.reduce((s, t) => s + (Number(t.yards) || 0) * (override || Number(t.pricePerYard) || 0), 0);
  return { yards, amount, rate: yards > 0 && amount > 0 ? amount / yards : 0 };
}

/**
 * RET-9 — the rates the goods of a return were charged at, read from their
 * approved sales while the rows are still sold: the flip blanks the buyer and
 * the day the sale is found by. Answers a function that puts a row's charged
 * rate on the row the flip hands back, or null when the sales cannot be read
 * just now: the executor then returns nothing, and the request waits.
 * @param {Array<object>} rows the sold rows about to be flipped
 */
async function chargedRatesFor(rows) {
  let priced;
  try {
    priced = await require('./chargedRate').atChargedRates((rows || []).filter(Boolean));
  } catch (e) {
    logger.warn(`return: the charged rates could not be read — nothing flipped: ${e.message}`);
    return null;
  }
  const byRow = new Map(priced.map((r) => [r.rowIndex, r]));
  return (flipped) => {
    const r = byRow.get(flipped && flipped.rowIndex);
    if (!r || String(r.packageNo) !== String(flipped.packageNo) || Number(r.thanNo) !== Number(flipped.thanNo)) return flipped;
    return { ...flipped, pricePerYard: r.pricePerYard, ...(r.chargedNothing ? { chargedNothing: true } : {}) };
  };
}
/**
 * A return stopped before anything moved because a record could not be read.
 * The code tells the approval handler that nothing was approved: the tapped
 * card gets its buttons back and the requester is told nothing.
 */
const notReturned = (what) => ({ ok: false, code: 'APPROVAL_NOT_RECORDED', message: `Nothing was returned: ${what} could not be read just now. Tap ✅ Approve again in a minute.` });
const SALES_UNREAD = 'the approved sales or the bale history';

/** Bales and thans as the typed return line reads them, one entry a bale: `8801/3+4+5, 8802`. */
function perBale(items) {
  const bales = new Map();
  for (const it of items) {
    const p = String(it.packageNo);
    const thans = bales.has(p) ? bales.get(p) : [];
    bales.set(p, thans && it.thanNo ? [...thans, it.thanNo] : null); // named whole once: the whole bale
  }
  return [...bales].map(([p, thans]) => (thans ? `${p}/${thans.join('+')}` : p)).join(', ');
}

/**
 * FIX-RETURNBOOKS — Google did not say whether goods are back, and the stock
 * sheet cannot be read: where the admin looks, what is owed when they are back,
 * and what to do then.
 * @param {Error} e with the `rows` whose write was not answered
 * @param {string} buyer who is credited for them
 * @param {?number} amount what they are worth to him; null when no rate is on record
 * @param {{back?:string, ifNot:string}} then what follows when they are back, and when not
 */
function lookFirst(e, buyer, amount, { back = '', ifNot }) {
  const owed = amount > 0 || amount === null
    ? `credit ${buyer || 'the buyer'} ${amount === null ? 'by hand (no rate is on record for it)' : `${require('./returnRate').amountText(amount)} by hand`}` : '';
  const there = [owed, back].filter(Boolean).join(' and ');
  return `Google did not say whether ${perBale(e.rows)} is back on the shelf, and the stock sheet cannot be read now. `
    + `Look there first: ${there ? `if it is back, ${there}; ` : ''}if it is not, ${ifNot}`;
}
const isInDoubt = (e) => e.code === 'SHEETS_UNKNOWN' && Array.isArray(e.rows);
/** What the goods of a single door are worth; null when they have no rate and the sale is not known to have charged nothing. */
const worthOf = (aj, rows) => returnCreditFor(aj, rows).amount || (rows.every((r) => r.chargedNothing) ? 0 : null);
/** The error of a request nothing of which is back yet: it still waits, for `more` goods or for these alone. */
const stillWaits = (e, buyer, amount, more) => (!isInDoubt(e) ? e : Object.assign(new Error(lookFirst(e, buyer, amount, {
  back: more ? 'tap ✅ Approve again for the rest' : '❌ Reject this request', ifNot: 'tap ✅ Approve again',
})), { code: e.code, cause: e }));

/** What a return did not take: the goods left as they are, each with its reason, and one whose write was not answered. */
function skippedLines(skipped, tokOf) {
  const left = skipped.filter((sk) => !sk.inDoubt);
  return [
    left.length ? `⚠️ Skipped: ${left.map((sk) => `${tokOf(sk)} (${sk.why})`).join(', ')} — nothing flipped, nothing credited for them.` : '',
    ...skipped.filter((sk) => sk.inDoubt).map((sk) => `⚠️ ${sk.why}.`),
  ].filter(Boolean).join('\n');
}

/**
 * RET-8 — the admins' line naming the rate entered for a return's gaps:
 * `✏️ solder madam · 44200 at 1,450/yd, entered by Musa` (one line per
 * fill used), or `… · 44200: no credit — chosen by Musa`. Null when no fill
 * was used.
 */
function rateNoteFor(aj, used) {
  const list = Array.isArray(used) ? used : [];
  if (!list.length) return null;
  const by = (aj && aj.rateFillBy && (aj.rateFillBy.name || aj.rateFillBy.id)) || 'an admin';
  return list.map((f) => {
    const r = Number(f.rate) || 0;
    const rate = money.saleRate(r, { fraction: Number.isInteger(r) ? 0 : 2 });
    return f.noCredit || !(r > 0)
      ? `✏️ ${f.customer || 'the buyer'} · ${f.design || '—'}: no credit — chosen by ${by}`
      : `✏️ ${f.customer || 'the buyer'} · ${f.design || '—'} at ${rate}, entered by ${by}`;
  }).join('\n');
}

/**
 * Review 2 (R2-4) — the credit an approved return BOOKED per buyer, kept on
 * the request's own row (`actionJSON.creditBooked`, no column) so a decided
 * record states what posted, not only what was signed for. Written for a
 * request that carries entered rates (RET-8) and, since RET-9, for any whose
 * posted credit is not the one its card named. Best-effort: a refused write
 * is logged and never undoes the return.
 */
async function storeBookedCredit(requestId, aj, list) {
  const retRate = require('./returnRate');
  if (!requestId || (!retRate.fillsOf(aj).length && !retRate.bookedDiffers(aj, list))) return;
  try {
    await approvalQueueRepository.updateActionJSON(requestId, { creditBooked: list });
    aj.creditBooked = list;
  } catch (e) {
    logger.warn(`RET-8: booked credit for ${requestId} not stored on the request: ${e.message}`);
  }
}

async function resolveReturnCustomer(soldTo) {
  const raw = String(soldTo || '').trim();
  if (!raw) return { name: '', id: '' };
  try {
    const cust = await require('./customerEntity').resolve({ name: raw });
    if (cust) return { name: cust.name, id: cust.customer_id };
  } catch (_) { /* raw spelling still lands in the narration */ }
  return { name: raw, id: '' };
}

/**
 * Check stock with flexible filters: design, shade, warehouse, packageNo.
 * Returns aggregated totals for available thans matching the filters.
 */
async function checkStock(filters = {}) {
  const available = await inventoryRepository.findAvailable(filters);
  const totalYards = available.reduce((s, r) => s + r.yards, 0);
  const totalThans = available.length;
  const packages = new Set(available.map((r) => r.packageNo));
  const avgPrice = totalThans > 0 ? available.reduce((s, r) => s + r.pricePerYard, 0) / totalThans : 0;
  return {
    totalYards,
    totalThans,
    totalPackages: packages.size,
    avgPricePerYard: avgPrice,
    totalValue: available.reduce((s, r) => s + r.yards * r.pricePerYard, 0),
    filters,
    items: available,
  };
}

/**
 * Get package detail: all thans with status (available/sold), totals.
 * TRF-INT4 — opts.warehouse scopes to one physical bale when the printed
 * number exists in more than one warehouse.
 */
async function getPackageSummary(packageNo, opts = {}) {
  const thans = await inventoryRepository.findByPackage(packageNo, { warehouse: opts.warehouse });
  if (!thans.length) return null;
  const available = thans.filter((t) => t.status === 'available');
  const sold = thans.filter((t) => t.status === 'sold');
  const { baleKey: baleOf } = require('./baleIdentity');
  return {
    packageNo,
    indent: thans[0].indent,
    design: thans[0].design,
    shade: thans[0].shade,
    warehouse: thans[0].warehouse,
    totalThans: thans.length,
    availableThans: available.length,
    soldThans: sold.length,
    totalYards: thans.reduce((s, t) => s + t.yards, 0),
    availableYards: available.reduce((s, t) => s + t.yards, 0),
    soldYards: sold.reduce((s, t) => s + t.yards, 0),
    // RET-9 — the bale the heading names, not another one under the same number.
    pricePerYard: require('./pricingService').balePriceOf(thans.filter((t) => baleOf(t) === baleOf(thans[0]))),
    thans: thans.map((t) => ({
      thanNo: t.thanNo,
      yards: t.yards,
      status: t.status,
      // BCD-1 — each than's own store, so the bale card can say where a
      // split bale's thans are (a than on the road carries its destination).
      warehouse: t.warehouse,
      soldTo: t.soldTo || null,
      soldDate: t.soldDate || null,
    })),
  };
}

/**
 * List packages for a design+shade, grouped with available/sold counts.
 */
async function listPackages(design, shade) {
  const rows = await inventoryRepository.findByDesign(design, shade);
  const grouped = new Map();
  rows.forEach((r) => {
    if (!grouped.has(r.packageNo)) {
      grouped.set(r.packageNo, {
        packageNo: r.packageNo, indent: r.indent, design: r.design, shade: r.shade,
        warehouse: r.warehouse, total: 0, available: 0, sold: 0, inTransit: 0, other: 0,
        totalYards: 0, availableYards: 0, inTransitYards: 0,
      });
    }
    const g = grouped.get(r.packageNo);
    g.total++;
    g.totalYards += r.yards;
    // STK-B1 — in transit is its own bucket (owner, 04-Aug-2026). This used
    // to be `else { g.sold++ }`, which booked every travelling bale as sold.
    const b = stockBuckets.bucketOf(r);
    if (b === stockBuckets.AVAILABLE) { g.available++; g.availableYards += r.yards; }
    else if (b === stockBuckets.IN_TRANSIT) { g.inTransit++; g.inTransitYards += r.yards; }
    else if (b === stockBuckets.SOLD) { g.sold++; }
    else { g.other++; }
  });
  return Array.from(grouped.values());
}

/**
 * Sell a single than. Risk-checks first; queues approval if needed.
 */
async function sellThan(packageNo, thanNo, customer, userId, salesDate, opts = {}) {
  // TRF-INT4 — opts.warehouse pins the sale to the physical than the caller
  // picked; the resolved row's warehouse then rides the queue/mutation so a
  // same-numbered duplicate elsewhere can never be flipped.
  const than = await inventoryRepository.findThan(packageNo, thanNo, { warehouse: opts.warehouse });
  if (!than) return { status: 'not_found', message: `Than ${thanNo} in Bale ${packageNo} not found.` };
  if (than.status === 'sold') return { status: 'already_sold', message: `Than ${thanNo} in Bale ${packageNo} is already sold.` };

  const risk = await riskEvaluate.evaluate({
    action: 'sell_than',
    qty: than.yards,
    totalValue: than.yards * than.pricePerYard,
    packageNo,
    thanNo,
    userId,
  });

  if (risk.risk === 'approval_required') {
    // APG-1 — raised through the gate; `duplicate` tells the caller the
    // request already exists (a double send) so it sends no second card.
    const raised = await require('./approvalGate').raise({
      userId,
      actionJSON: { action: 'sell_than', packageNo, thanNo, customer, yards: than.yards, design: than.design, shade: than.shade, warehouse: than.warehouse || '', salesDate: salesDate || null },
      riskReason: risk.reason, auditMeta: { reason: risk.reason },
    });
    return { status: 'approval_required', requestId: raised.requestId, reason: risk.reason, duplicate: !raised.created };
  }

  const result = await stockEngine.sellThan(packageNo, thanNo, customer, salesDate, { warehouse: than.warehouse }, { event: 'sale', adminId: userId });
  // SEC-P2 (C5): markThanSold returns null when the than was sold/moved between
  // our earlier read and this write — don't record a phantom sale for it.
  if (!result) return { status: 'already_sold', message: `Than ${thanNo} in Bale ${packageNo} is no longer available.` };
  await transactionsRepository.append({
    user: userId, action: 'sell_than', design: than.design, color: than.shade,
    qty: than.yards, before: 'available', after: 'sold', status: 'completed',
  });
  await auditLogRepository.append('sell_than', { packageNo, thanNo, customer, yards: than.yards }, userId);
  try { erpBus.emit('sale', { type: 'sell_than', packageNo, thanNo, customer, yards: than.yards, pricePerYard: than.pricePerYard, design: than.design, shade: than.shade, warehouse: than.warehouse, userId, txnId: `ST-${packageNo}-${thanNo}` }); } catch (_) {}
  return { status: 'completed', than: result };
}

/**
 * Sell an entire package. Risk-checks based on total value of available thans.
 */
async function sellPackage(packageNo, customer, userId, salesDate, opts = {}) {
  // TRF-INT4 — opts.warehouse pins the sale to the physical bale the caller
  // picked. When unscoped but every available than lives in ONE warehouse,
  // that warehouse is stamped anyway so the executed sale stays pinned even
  // if a duplicate number is intaken elsewhere before approval.
  const thans = await inventoryRepository.findByPackage(packageNo, { warehouse: opts.warehouse });
  if (!thans.length) return { status: 'not_found', message: `Bale ${packageNo} not found.` };
  let available = thans.filter((t) => t.status === 'available');
  if (!available.length) return { status: 'already_sold', message: `Bale ${packageNo} is fully sold.` };
  const whs = [];
  for (const t of available) {
    const w = String(t.warehouse || '').trim();
    if (w && !whs.some((x) => x.toUpperCase() === w.toUpperCase())) whs.push(w);
  }
  const saleWarehouse = opts.warehouse || (whs.length === 1 ? whs[0] : '');
  if (saleWarehouse) {
    // Totals, the queued aj and the mutation must all describe the SAME
    // rows: once a warehouse is pinned, blank-warehouse legacy rows (which
    // markPackageSold's scope will not flip) drop out of the counts too.
    available = available.filter((t) => String(t.warehouse || '').trim().toUpperCase() === String(saleWarehouse).trim().toUpperCase());
    if (!available.length) return { status: 'already_sold', message: `Bale ${packageNo} has no available thans in ${saleWarehouse}.` };
  }

  const totalYards = available.reduce((s, t) => s + t.yards, 0);
  const totalValue = available.reduce((s, t) => s + t.yards * t.pricePerYard, 0);

  const risk = await riskEvaluate.evaluate({
    action: 'sell_package',
    qty: totalYards,
    totalValue,
    packageNo,
    userId,
  });

  if (risk.risk === 'approval_required') {
    // APG-1 — raised through the gate (see sellThan above).
    const raised = await require('./approvalGate').raise({
      userId,
      actionJSON: { action: 'sell_package', packageNo, customer, yards: totalYards, thans: available.length, design: available[0].design, shade: available[0].shade, warehouse: saleWarehouse, salesDate: salesDate || null },
      riskReason: risk.reason, auditMeta: { reason: risk.reason },
    });
    return { status: 'approval_required', requestId: raised.requestId, reason: risk.reason, duplicate: !raised.created };
  }

  const results = await stockEngine.sellPackage(packageNo, customer, salesDate, { warehouse: saleWarehouse || undefined }, { event: 'sale', adminId: userId });
  await transactionsRepository.append({
    user: userId, action: 'sell_package', design: available[0].design, color: available[0].shade,
    qty: totalYards, before: `${available.length} thans`, after: 'sold', status: 'completed',
  });
  await auditLogRepository.append('sell_package', { packageNo, customer, yards: totalYards, thans: results.length }, userId);
  try { erpBus.emit('sale', { type: 'sell_package', packageNo, customer, yards: totalYards, pricePerYard: available[0]?.pricePerYard || 0, design: available[0]?.design, shade: available[0]?.shade, warehouse: available[0]?.warehouse, userId, txnId: `SP-${packageNo}` }); } catch (_) {}
  return { status: 'completed', soldThans: results.length, soldYards: totalYards };
}

/* STK-E1 — the dead exports addStock() and sellBatch() are DELETED. They
 * had no live caller (NLP 'add' opens addStockFlow → bulk_receive_goods;
 * 'sell_batch' rides startSaleFlow → sale_bundle), appended rows without
 * the intake collision gate or bale_uid stamping, and would have become
 * ungated doors for any future caller (07-Aug audit, door #19). */

/**
 * Return a sold than (undo sale, mark available again).
 */
async function returnThan(packageNo, thanNo, userId, opts = {}) {
  // TRF-INT4 — opts.warehouse pins the return to the physical than sold there.
  const result = await stockEngine.returnThan(packageNo, thanNo, { warehouse: opts.warehouse }, { event: 'return', adminId: userId });
  if (!result) return { status: 'not_found', message: `Than ${thanNo} in Bale ${packageNo} not found or already available.` };
  await transactionsRepository.append({
    user: userId, action: 'return_than', design: result.design, color: result.shade,
    qty: result.yards, before: 'sold', after: 'available', status: 'completed',
  });
  await auditLogRepository.append('return_than', { packageNo, thanNo, yards: result.yards }, userId);
  try { erpBus.emit('return', { type: 'return_than', packageNo, thanNo, yards: result.yards, pricePerYard: result.pricePerYard, design: result.design, shade: result.shade, warehouse: result.warehouse, userId, txnId: `RT-${packageNo}-${thanNo}` }); } catch (_) {}
  return { status: 'completed', than: result };
}

/**
 * Return an entire package (undo all sold thans).
 */
async function returnPackage(packageNo, userId, opts = {}) {
  // TRF-INT4 — opts.warehouse pins the return to the physical bale sold there.
  const results = await stockEngine.returnPackage(packageNo, { warehouse: opts.warehouse }, { event: 'return', adminId: userId });
  if (!results.length) return { status: 'not_found', message: `Bale ${packageNo} has no sold thans to return.` };
  const totalYards = results.reduce((s, t) => s + t.yards, 0);
  await transactionsRepository.append({
    user: userId, action: 'return_package', design: results[0].design, color: results[0].shade,
    qty: totalYards, before: 'sold', after: 'available', status: 'completed',
  });
  await auditLogRepository.append('return_package', { packageNo, thans: results.length, yards: totalYards }, userId);
  try { erpBus.emit('return', { type: 'return_package', packageNo, yards: totalYards, pricePerYard: results[0]?.pricePerYard || 0, design: results[0]?.design, shade: results[0]?.shade, warehouse: results[0]?.warehouse, userId, txnId: `RP-${packageNo}` }); } catch (_) {}
  return { status: 'completed', returnedThans: results.length, returnedYards: totalYards };
}

/**
 * Update price per yard for matching items (by packageNo or design+shade).
 */
async function updatePrice(filters, newPrice, userId) {
  const count = await inventoryRepository.updatePrice(filters, newPrice);
  if (count === 0) return { status: 'not_found', message: 'No matching items found to update.' };
  const label = filters.packageNo ? `Bale ${filters.packageNo}` : `${filters.design || '?'} ${filters.shade || ''}`.trim();
  await transactionsRepository.append({
    user: userId, action: 'update_price', design: filters.design || '', color: filters.shade || '',
    qty: count, before: '', after: `${newPrice}/yd`, status: 'completed',
  });
  await auditLogRepository.append('update_price', { filters, newPrice, rowsUpdated: count }, userId);
  try { erpBus.emit('price_update', { label, newPrice, count, userId }); } catch (_) {}
  return { status: 'completed', updated: count, label, newPrice };
}

/** Get price per unit from enrichment. Unit foundation: yard for now; enrichment.unit can be extended (e.g. metre, piece). */
function getPricePerYard(enrichment, design) {
  if (!enrichment || !enrichment.ratePerUnitByDesign) return 0;
  const rates = enrichment.ratePerUnitByDesign;
  const d = String(design || '').trim();
  if (rates[design] != null) return Number(rates[design]) || 0;
  if (d && rates[d] != null) return Number(rates[d]) || 0;
  const key = Object.keys(rates).find((k) => String(k).trim() === d || String(k).trim() === String(design));
  if (key) return Number(rates[key]) || 0;
  const first = Object.values(rates)[0];
  return typeof first === 'number' ? first : Number(first) || 0;
}

/**
 * Execute an approved action from the ApprovalQueue.
 * For sale actions, optional enrichment = { unit, ratePerUnitByDesign, paymentMode, amountPaid }.
 *
 * SEC-P2 (C4): the body is serialized per requestId with rejectApproval so
 * two admins tapping Approve (or Approve vs Reject) at the same instant cannot
 * both pass the "still pending?" check and double-apply the side effect
 * (duplicate sales/payments/stock moves). Sheets has no transactions and the
 * bot is single-process, so an in-process per-request lock + the pending
 * re-check INSIDE it is atomic enough: the first caller marks the row
 * approved; the second re-reads, finds it resolved, and no-ops.
 */
/**
 * IDR-4 — bind a Pending user's Telegram account to the record an approval
 * just created (marketer / customer / contact). Best-effort by design: the
 * approval's own write must never be undone by a register hiccup, so this
 * returns false instead of throwing, and the caller says so in the result
 * message. Also drops the living stranger card and refreshes linked access
 * so the person's next tap already lands on their new surface.
 */
async function _linkPendingAccount(telegramId, linkSpec, approvedBy) {
  try {
    const identityService = require('./identityService');
    const res = await identityService.link(telegramId, linkSpec, approvedBy);
    if (!res.ok) {
      logger.warn(`IDR-4 link-on-approval failed for ${telegramId}: ${res.reason}`);
      return false;
    }
    try { require('./linkedAccessService').invalidate(); } catch (_) { /* cache only */ }
    try { require('./pendingUserService')._internals._clearLiveCard(telegramId); } catch (_) { /* card only */ }
    return true;
  } catch (e) {
    logger.warn(`IDR-4 link-on-approval failed for ${telegramId}: ${e.message}`);
    return false;
  }
}

/**
 * The single `receive_goods` executor (📥 Receive Goods): a receipt header
 * and its bales go into the Inventory sheet.
 *
 * EDB-3 — called by `executeApprovedActionInner` under the one
 * `bulk_receive_goods` lock, like a container upload: a bale switch writes
 * Inventory column A by row number, so nothing may add rows while it
 * writes. Nothing inside takes that lock again (it is not re-entrant).
 *
 * @param {{aj: object, item: object, requestId: string, approvedBy: string}} ctx
 * @returns {Promise<{ok: false, message: string}|{ok: true, bundleReport: object}>}
 */
async function runSingleReceive({ aj, item, requestId, approvedBy }) {
  // P2 — write GRN header, then append bales via inventoryRepository so
  // server-generated bale_uid + addedAt are stamped per row, then drop a
  // Stock_Ledger line per bale for the audit trail.
  const goodsReceiptsRepo = require('../repositories/goodsReceiptsRepository');
  const balesIn = Array.isArray(aj.bales) ? aj.bales : [];
  // TRF-INT3 (owner rule 1) — an incoming bale number colliding with a
  // LIVE bale (available / in_transit) in this warehouse is refused: no
  // proof of no-collision → no row. Only the clashing lines are dropped;
  // a number whose previous bale is fully SOLD may return.
  const pk = (v) => String(v ?? '').trim();
  const conflicts = await inventoryRepository.liveBaleConflicts(balesIn.map((b) => b.packageNo), aj.warehouse);
  const collisionLines = [...conflicts.values()].map((c) =>
    `Bale ${c.packageNo}: already live in ${aj.warehouse} (${c.design}${c.status === 'in_transit' ? ', in transit' : ''}${c.dateReceived ? `, received ${c.dateReceived}` : ''}) — NOT added`);
  const bales = balesIn.filter((b) => !conflicts.has(pk(b.packageNo)));
  if (!bales.length) {
    return { ok: false, message: `Every bale number already exists live in ${aj.warehouse}:\n${collisionLines.join('\n')}` };
  }
  const totalYards = bales.reduce((s, b) => s + (parseFloat(b.yards) || 0), 0);
  const grn = await goodsReceiptsRepo.append({
    warehouse: aj.warehouse,
    supplier: aj.supplier || '',
    supplier_id: aj.supplier_id || '',
    po_id: aj.po_id || '',
    received_by: item.user,
    total_bales: bales.length,
    total_yards: totalYards,
    photo_file_id: aj.photo_file_id || '',
    notes: aj.notes || '',
  });
  const baleRows = bales.map((b) => ({
    packageNo: b.packageNo,
    design: b.design || aj.design,
    // BUNDLE-SALE C1 — poly-colour bales pass a per-than shade.
    // Fall back to the top-level shade when the receive flow set one
    // (existing mono-colour case stays untouched).
    shade: b.shade || aj.shade,
    thanNo: b.thanNo || 1, yards: parseFloat(b.yards) || 0,
    warehouse: aj.warehouse, pricePerYard: b.pricePerYard || 0,
    dateReceived: aj.dateReceived || todayInLagos(),  // TIME-1 — Lagos day
    // ISC-1 R9 — Inventory columns Q / U are retired: the fields stay in
    // the row shape for readers, the cells are never written.
    productType: '',
    grnId: grn.grn_id,
    binLocation: '',
    // ARRIVAL-BATCH C1 — operator-chosen container label (e.g. "July26").
    arrivalBatch: aj.arrivalBatch || '',
  }));
  const persisted = await stockEngine.intakeBale(baleRows, { event: 'intake', approvalId: requestId, adminId: approvedBy });
  await transactionsRepository.append({
    user: item.user, action: 'receive_goods', design: aj.design, color: aj.shade,
    qty: totalYards, before: '', after: aj.warehouse, status: 'approved',
    saleRefId: grn.grn_id,
  });
  // P4 linkage — when the GRN was raised against a PO, push the
  // received qty into the PO's lines + recompute status so the
  // Procurement Plan view advances automatically. Best-effort: any
  // failure here is logged but doesn't roll back the GRN.
  let poUpdate = null;
  if (aj.po_id) {
    try {
      const procurementRepo = require('../repositories/procurementOrdersRepository');
      poUpdate = await procurementRepo.applyReceived(aj.po_id, [{
        design: aj.design, shade: aj.shade,
        qty_bales: persisted.length, qty_yards: totalYards,
      }]);
      await procurementRepo.recomputeStatus(aj.po_id);
    } catch (e) {
      // Surface via audit only — the receive itself already succeeded.
      await auditLogRepository.append('po_receive_link_failed',
        { grnId: grn.grn_id, poId: aj.po_id, error: e.message }, item.user);
    }
  }
  // bundleReport is normally reserved for sale_bundle partials; reusing
  // it as a generic carrier so approvalEvents can surface the GRN
  // details in the success card.
  return { ok: true, bundleReport: { grnId: grn.grn_id, baleCount: persisted.length, totalYards,
                   poId: aj.po_id || '', poUpdate,
                   // TRF-INT3 — colliding lines the gate refused (owner rule 1).
                   collisions: collisionLines } };
}

/**
 * The `bulk_receive_goods` executor: a whole file of stock (CSV / packing
 * list) goes into the Inventory sheet under one receipt.
 *
 * Called by `executeApprovedActionInner` under the one `bulk_receive_goods`
 * lock (PL-3c): never two at a time.
 *
 * @param {{aj: object, item: object, requestId: string, approvedBy: string}} ctx
 * @returns {Promise<{ok: false, message: string}|{ok: true, bundleReport: object}>}
 *   `ok: false` = nothing more is written and the request stays waiting.
 */
async function runBulkReceive({ aj, item, requestId, approvedBy }) {
  // P2.5 — Bulk Receive from a CSV/XLSX upload. The actionJSON already
  // carries the validated, normalised bale list (the validator ran at
  // submit time in bulkReceiveFlow). All we do here is:
  //   1. Re-check file_hash duplicate (race condition guard: two admins
  //      could approve two pending uploads of the same file).
  //   2. Append the GRN header with source + file_hash provenance.
  //   3. Append bales via inventoryRepository.appendBale (composite-key
  //      stamping happens server-side per row — see P1).
  //   4. Drop Stock_Ledger rows.
  //   5. If po_id is set, push to procurementOrdersRepo and recompute.
  const goodsReceiptsRepo = require('../repositories/goodsReceiptsRepository');

  const fileHash = String(aj.fileHash || '').trim();
  const stockImport = require('./stockImportService');
  // PL-3b — a receipt header this file's earlier attempt left behind with
  // no stock under it (the header is written before the stock rows). It is
  // used again below, so a failed attempt can be approved again.
  let reuseGrn = null;
  if (fileHash) {
    let dup;
    try {
      dup = await goodsReceiptsRepo.getByFileHash(fileHash);
    } catch (e) {
      // PL-3c — the receipts cannot be read, so nobody knows whether this
      // file is in already. This used to go on "optimistically" and could
      // write a second receipt (or a second container). It stops instead.
      logger.warn(`bulk_receive_goods: the receipts could not be read, nothing written: ${e.message}`);
      return {
        ok: false,
        message: `Nothing was added: the receipts sheet could not be read (${String(e.message || e).slice(0, 120)}),`
          + ' so the bot cannot tell whether this file is in already. Tap ✅ Approve again in a minute, from 🛂 Approvals.',
      };
    }
    if (dup) {
      const stockNow = await inventoryRepository.getAll(true);
      const standing = stockImport.receiptStanding(dup, stockNow);
      if (standing.state === 'landed') {
        // PL-3c — stock rows carry the receipt of this very file. Whose run
        // wrote them, did it finish, and is it all there?
        const under = stockNow.filter((r) => String(r.grnId || '').trim() === String(dup.grn_id).trim());
        const stock = stockImport.receiptStock(dup, under);
        if (!stock.whole) {
          // Some of it is in: neither "in" nor "not in". Nothing is written
          // until someone has looked.
          return {
            ok: false,
            message: `Nothing was added. Receipt ${dup.grn_id} for this file says ${dup.total_bales} bales / ${dup.total_yards} yards,`
              + ` and ${standing.rows} stock row(s) carry it (${stock.bales} bales / ${stock.yards} yards). The two do not match:`
              + ' this needs a look at the sheet before anything else is done. Do not send the file again.',
          };
        }
        const owner = stockImport.receiptRequestId(dup);
        const booked = (await transactionsRepository.findBySaleRef(dup.grn_id)).length > 0;
        if (owner !== String(requestId)) {
          // Another request brought this file in (or a receipt from before
          // receipts named their request): this one is a second copy.
          const ref = owner ? require('./approvalCards').shortRequestRef(owner) : '';
          return {
            ok: false,
            message: `This file is already in the stock sheet as ${dup.grn_id} (${standing.rows} rows)${ref ? `, under request ${ref}` : ''}. Nothing was added again.`
              + (ref && !booked
                ? ` Approve ${ref} to finish it, and have the other admin reject this one.`
                : ' If this request still shows as waiting, have the other admin reject it.'),
          };
        }
        // This request's own earlier run wrote the stock and then stopped: a
        // refused Transactions row, a refused status write, a restart. The
        // request could never be closed — the reply said "reject it", and
        // the container then stood as REJECTED. Finish what is missing and
        // close it as approved; nothing is added to the stock.
        return finishBulkReceiveBooks({ aj, item, grn: dup, under, fileHash, writeBooks: !booked });
      }
      if (standing.state === 'settling') {
        // PL-3c — a receipt of the last few minutes with no stock under it:
        // its write may be running, or Google may still apply the rows of a
        // write that answered with an error. Adding now could add twice.
        return {
          ok: false,
          message: `Nothing was added now. Receipt ${dup.grn_id} for this file was written a few minutes ago and has no stock under it yet:`
            + ` its rows may still be on their way. Tap ✅ Approve again in ${standing.waitMinutes} minute(s), from 🛂 Approvals. Do not send the file again.`,
        };
      }
      if (standing.state === 'old') {
        return {
          ok: false,
          message: `File already imported as ${dup.grn_id} (hash ${fileHash}). Refusing to duplicate.`,
        };
      }
      reuseGrn = dup;
    }
  }

  // PL-1 — whole-container uploads stage their rows to disk (the
  // ApprovalQueue cell can't hold 3k+ rows). Re-read + hash-verify here;
  // fail CLOSED if the staged file vanished (bot redeploy between submit
  // and approval) — the operator simply re-uploads the packing list.
  let thans = Array.isArray(aj.bales) ? aj.bales : [];
  if (!thans.length && (aj.balesStagedPath || aj.stagedSha256)) {
    // STG-1 (04-Dec-2026) — the file first, exactly as before; when a deploy
    // has wiped it, the copy kept in Postgres at Submit. Either is used only
    // when it hashes to the fingerprint on the request, so the answers
    // below are still fail-closed: nothing unverified is ever written.
    const stagedRows = require('./stagedRows');
    const staged = await stagedRows.read(aj);
    if (!staged.ok) return { ok: false, message: stagedRows.failureMessage(staged) };
    if (staged.from === 'database') {
      logger.info(`bulk_receive_goods: ${requestId} read its ${staged.rows.length} staged rows from the database (the file was gone)`);
    }
    thans = staged.rows;
  }
  if (!thans.length) return { ok: false, message: 'No thans in payload.' };
  let bulkCollisionLines = [];
  if (aj.uniqueBaleNumbers) {
    // PL-3 (owner, 02-Dec-2026: "only the bale number as primary key …
    // There shouldn't be any new bale number in the sheet with
    // duplicates") — a request raised through the strict Add Stock door.
    // The door scanned the sheet at upload; this is the same rule from a
    // FRESH read, because a number may have entered the sheet between
    // Submit and Approve (another request, another door, a second copy of
    // this file). One number already there stops the WHOLE request:
    // nothing is written, nothing is left out without a word.
    const stockImport = require('./stockImportService');
    const already = stockImport.findExistingBaleNumbers(
      thans.map((b) => b.packageNo), await inventoryRepository.getAll(true));
    if (already.length) {
      const totalNumbers = new Set(thans.map((b) => stockImport.baleKey(b.packageNo))).size;
      const where = [...new Set(already.flatMap((d) => d.places.map((pl) => pl.warehouse || 'no warehouse')))];
      return {
        ok: false,
        message: `Nothing was added. ${already.length} of ${totalNumbers} bale number(s) of this request are already in the stock sheet`
          + ` (${stockImport.foldBaleNumbers(already.map((d) => d.packageNo), 10)}; in ${where.slice(0, 4).join(', ')}).`
          + ' A bale number may be in the sheet only once. Reject this request: the file is corrected and sent again.',
      };
    }
  } else {
    // TRF-INT3 (owner rule 1) — same intake gate as receive_goods: a than
    // whose bale number is already LIVE (available/in_transit) in this
    // warehouse is refused before any totals or the GRN header are written.
    const pkB = (v) => String(v ?? '').trim();
    const bulkConflicts = await inventoryRepository.liveBaleConflicts(thans.map((b) => b.packageNo), aj.warehouse);
    bulkCollisionLines = [...bulkConflicts.values()].map((c) =>
      `Bale ${c.packageNo}: already live in ${aj.warehouse} (${c.design}${c.status === 'in_transit' ? ', in transit' : ''}) — NOT added`);
    thans = thans.filter((b) => !bulkConflicts.has(pkB(b.packageNo)));
    if (!thans.length) {
      return { ok: false, message: `Every bale number already exists live in ${aj.warehouse}:\n${bulkCollisionLines.join('\n')}` };
    }
  }
  const totalThans = thans.length;
  const totalYards = thans.reduce((s, b) => s + (parseFloat(b.yards) || 0), 0);
  // Bale count = distinct PackageNo. The validator already enforces
  // (PackageNo, ThanNo) uniqueness and per-bale uniformity, so this
  // is just a final tally for the GRN header.
  const distinctBales = new Set(thans.map((b) => b.packageNo));
  const totalBales = distinctBales.size;

  // PL-3b — where would the rows land? Google appends after the table that
  // starts at A1; one empty row inside the stock ends that table, and the
  // rows would be INSERTED there, moving every row below. Checked before
  // anything is written.
  const gapRow = await inventoryRepository.firstGapRow();
  if (gapRow) {
    return {
      ok: false,
      message: `Nothing was added. Row ${gapRow} of the Inventory sheet is completely empty, with stock below it:`
        + ' new rows would be inserted at that gap, in the middle of the sheet, not at the bottom.'
        + ' That row has to be closed first (ask before deleting anything). Then approve again.',
    };
  }

  let grn;
  if (reuseGrn) {
    const sameReceipt = Number(reuseGrn.total_bales) === totalBales
      && Math.abs(Number(reuseGrn.total_yards) - totalYards) < 0.01
      && String(reuseGrn.warehouse || '').trim().toLowerCase() === String(aj.warehouse || '').trim().toLowerCase();
    if (!sameReceipt) {
      return {
        ok: false,
        message: `Nothing was added. An earlier attempt left receipt ${reuseGrn.grn_id} for this file with other totals`
          + ` (${reuseGrn.total_bales} bales, ${reuseGrn.total_yards} yards, ${reuseGrn.warehouse}). It has no stock under it and needs a look before this is approved`
          + ` (GoodsReceipts row ${reuseGrn.rowIndex}).`,
      };
    }
    // The receipt is used again: this attempt's time and request go on it
    // BEFORE the stock rows are sent, so the settling time holds after this
    // attempt too (it used to be counted from the first writing only: a
    // second failed write was not held). If that cannot be written, nothing is.
    let claimed;
    try {
      claimed = await goodsReceiptsRepo.claimForAttempt(reuseGrn.grn_id,
        { notes: stockImport.receiptNote(aj, totalThans, requestId) });
    } catch (e) {
      return {
        ok: false,
        message: `Nothing was added: receipt ${reuseGrn.grn_id} could not be marked for this attempt (${String(e.message || e).slice(0, 120)}).`
          + ' Tap ✅ Approve again in a minute, from 🛂 Approvals.',
      };
    }
    grn = { ...reuseGrn, ...claimed };
    logger.warn(`bulk_receive_goods: receipt ${grn.grn_id} has no stock under it (an earlier attempt added nothing) — using it again`);
  } else {
    grn = await goodsReceiptsRepo.append({
      warehouse: aj.warehouse,
      supplier: aj.supplier || '',
      supplier_id: aj.supplier_id || '',
      po_id: aj.po_id || '',
      received_by: item.user,
      total_bales: totalBales,
      total_yards: totalYards,
      photo_file_id: '',
      // PL-3c — the note names the request, so a later Approve knows its own run.
      notes: stockImport.receiptNote(aj, totalThans, requestId),
      status: 'received',
      source: aj.source || 'bulk_csv',
      file_hash: fileHash,
      // FILE-C1: persist the clickable Drive link + readable filename so
      // the admin can open the source slip / CSV straight from the sheet.
      source_url: aj.sourceUrl || '',
      source_filename: aj.sourceFilename || '',
    });
  }

  // FILE-C1: best-effort enrichment — once we have a real grn_id,
  // stamp the Drive file's description with "{grn_id} | {supplier} |
  // {warehouse}" so an operator browsing Drive sees the context
  // without opening the sheet. Renames are avoided so any URL stored
  // elsewhere stays valid. Failures are logged and swallowed.
  if (aj.driveFileId) {
    try {
      const driveBackup = require('./vision/driveBackup');
      const desc = `${grn.grn_id} | ${aj.supplier || 'no supplier'} | ${aj.warehouse} | ${grn.received_at || ''}`;
      await driveBackup.updateDescription(aj.driveFileId, desc);
    } catch (e) {
      logger.warn(`bulk_receive_goods: drive description stamp failed (continuing): ${e.message}`);
    }
  }

  const baleRows = thans.map((b) => ({
    packageNo: b.packageNo,
    design: b.design,
    shade: b.shade || '',
    thanNo: parseInt(b.thanNo, 10) > 0 ? parseInt(b.thanNo, 10) : 1,
    yards: parseFloat(b.yards) || 0,
    netMtrs: parseFloat(b.netMtrs) || 0,
    netWeight: parseFloat(b.netWeight) || 0,
    warehouse: aj.warehouse,
    pricePerYard: 0,
    dateReceived: aj.dateReceived || todayInLagos(),  // TIME-1 — Lagos day
    // ISC-1 R9 — Inventory column Q is retired: field kept, cell never written.
    productType: '',
    grnId: grn.grn_id,
    // ARRIVAL-BATCH C1 — operator-chosen container label (e.g. "July26").
    arrivalBatch: aj.arrivalBatch || '',
    // BULK-INDENT — supplier indent + CS number from the upload file, so
    // container rows match hand-entered rows (Indent / CSNo columns).
    indent: b.indent || '',
    csNo: b.csNo || '',
  }));
  // PL-3b — the rows go in ONE write, sent once and checked (appendBale,
  // `confirm`): a 503 is never re-sent blindly, and when the call fails
  // the sheet says whether the rows are there. All there = it went
  // through. Otherwise nothing more is written, the staged rows and the
  // receipt header stay for the next attempt, and the reply says what is true.
  let persisted;
  try {
    persisted = await stockEngine.intakeBale(baleRows,
      { event: 'intake', approvalId: requestId, adminId: approvedBy }, { confirm: true });
  } catch (err) {
    if (!err || err.code !== 'INVENTORY_APPEND') throw err;
    const why = String((err.cause && err.cause.message) || err.message || '').replace(/\s+/g, ' ').slice(0, 160);
    logger.error(`bulk_receive_goods: the stock rows of ${grn.grn_id} did not go in (${err.landed} of ${err.expected} found): ${why}`);
    if (err.landed === 0) {
      // "In N minutes" is enforced: until then the receipt just written
      // reads as `settling` and a tap adds nothing (the rows of a write
      // that answered with an error may still arrive).
      return {
        ok: false,
        message: `Nothing was added: Google Sheets did not take the rows (${why}). The request is still waiting:`
          + ` tap ✅ Approve again in ${stockImport.SETTLE_MINUTES} minutes, from 🛂 Approvals (a tap before that adds nothing).`
          + ' Do not send the file again, and do not reject the request.',
      };
    }
    return {
      ok: false,
      message: err.landed == null
        ? `The rows were sent, but the bot could not confirm whether they are in the sheet (${why}).`
          + ` Do not approve again and do not send the file again: look at the Inventory sheet for receipt ${grn.grn_id} first.`
        : `Only ${err.landed} of ${err.expected} rows are in the sheet under receipt ${grn.grn_id} (${why}).`
          + ' Do not approve again and do not send the file again: this needs a look at the sheet.',
    };
  }
  // PL-1 / STG-1 — staged rows are in the sheet now; drop both copies.
  await require('./stagedRows').drop(aj);


  await transactionsRepository.append({
    user: item.user, action: 'bulk_receive_goods',
    design: persisted[0]?.design || '', color: persisted[0]?.shade || '',
    qty: totalYards, before: '', after: aj.warehouse, status: 'approved',
    saleRefId: grn.grn_id,
  });

  let poUpdate = null;
  if (aj.po_id) {
    try {
      const procurementRepo = require('../repositories/procurementOrdersRepository');
      // Aggregate by (design, shade). qty_bales counts DISTINCT
      // PackageNos (because a PO line is sized in bales, not thans);
      // qty_yards aggregates across all thans of those bales.
      const byKey = new Map();
      for (const b of persisted) {
        const key = `${b.design}|${b.shade || ''}`;
        const acc = byKey.get(key) || {
          design: b.design, shade: b.shade || '',
          qty_bales: 0, qty_yards: 0,
          _bales: new Set(),
        };
        acc._bales.add(b.packageNo);
        acc.qty_yards += parseFloat(b.yards) || 0;
        byKey.set(key, acc);
      }
      const aggregated = Array.from(byKey.values()).map((a) => ({
        design: a.design, shade: a.shade,
        qty_bales: a._bales.size, qty_yards: a.qty_yards,
      }));
      poUpdate = await procurementRepo.applyReceived(aj.po_id, aggregated);
      await procurementRepo.recomputeStatus(aj.po_id);
    } catch (e) {
      await auditLogRepository.append('po_receive_link_failed',
        { grnId: grn.grn_id, poId: aj.po_id, error: e.message }, item.user);
    }
  }

  // CAT-C1 — fresh-photo checklist for the landed container: which of its
  // designs still lack an active (design, batch) catalogue photo. Consumed
  // by approvalEvents to broadcast ONE card to env admins.
  let photoChecklist = null;
  if (aj.arrivalBatch) {
    try {
      const designAssetsService2 = require('./designAssetsService');
      const landedDesigns = [...new Set(thans.map((b) => String(b.design || '').trim()).filter(Boolean))];
      const missing = await designAssetsService2.listDesignsMissingBatchPhoto(landedDesigns, aj.arrivalBatch);
      if (missing.length) photoChecklist = { batch: aj.arrivalBatch, missingDesigns: missing };
    } catch (e) {
      logger.warn(`CAT-C1 photo checklist skipped: ${e.message}`);
    }
  }

  return {
    ok: true,
    bundleReport: {
      grnId: grn.grn_id,
      baleCount: totalBales,
      thanCount: persisted.length,
      totalYards,
      poId: aj.po_id || '', poUpdate,
      source: aj.source || 'bulk_csv', fileHash, fileName: aj.fileName || '',
      photoChecklist,
      // TRF-INT3 — colliding lines the gate refused (owner rule 1).
      collisions: bulkCollisionLines,
    },
  };
}

/**
 * PL-3c — the stock of a bulk receive is in the sheet under its receipt, but
 * this request's own run stopped before the end: write the Transactions row
 * if the first run never did (`writeBooks`), drop the staged file, and hand
 * back what the first run would have, so the request is closed as approved.
 * Nothing is added to the stock.
 *
 * @param {{aj: object, item: object, grn: object, under: Array<object>, fileHash: string, writeBooks: boolean}} ctx
 *   `under` = the stock rows that carry the receipt's id
 * @returns {Promise<{ok: true, bundleReport: object}>}
 */
async function finishBulkReceiveBooks({ aj, item, grn, under, fileHash, writeBooks }) {
  const totalYards = under.reduce((sum, r) => sum + (parseFloat(r.yards) || 0), 0);
  if (writeBooks) {
    await transactionsRepository.append({
      user: item.user, action: 'bulk_receive_goods',
      design: under[0]?.design || '', color: under[0]?.shade || '',
      qty: totalYards, before: '', after: aj.warehouse, status: 'approved',
      saleRefId: grn.grn_id,
    });
  }
  await require('./stagedRows').drop(aj); // STG-1 — the file and the database copy
  let photoChecklist = null;
  if (aj.arrivalBatch) {
    try {
      const designs = [...new Set(under.map((r) => String(r.design || '').trim()).filter(Boolean))];
      const missing = await require('./designAssetsService').listDesignsMissingBatchPhoto(designs, aj.arrivalBatch);
      if (missing.length) photoChecklist = { batch: aj.arrivalBatch, missingDesigns: missing };
    } catch (e) {
      logger.warn(`CAT-C1 photo checklist skipped: ${e.message}`);
    }
  }
  logger.warn(`bulk_receive_goods: the stock of ${grn.grn_id} was in already (${under.length} rows) — ${writeBooks ? 'books finished' : 'books were written too; request closed'}, nothing added`);
  return {
    ok: true,
    bundleReport: {
      grnId: grn.grn_id,
      baleCount: new Set(under.map((r) => String(r.packageNo).trim())).size,
      thanCount: under.length,
      totalYards,
      poId: aj.po_id || '', poUpdate: null,
      source: aj.source || 'bulk_csv', fileHash, fileName: aj.fileName || '',
      photoChecklist,
      collisions: [],
      booksFinished: true,
    },
  };
}

async function executeApprovedAction(requestId, approvedBy, enrichment) {
  // ANL-2 — the approval TAP was already tracked at decision time; this
  // records whether the executor (the thing that actually mutates sheets)
  // then succeeded or failed. Benign idempotent no-ops (second admin's tap
  // finding the row already resolved) are not activity and are skipped.
  const usageTracker = require('./usageTracker');
  const t0 = Date.now();
  try {
    const result = await mutex.runExclusive(requestId, () => executeApprovedActionInner(requestId, approvedBy, enrichment));
    if (result && result.ok === false) {
      if (result.message !== 'Request not found or already resolved.') {
        usageTracker.track({
          userId: approvedBy, surface: 'system', feature: 'approvals',
          event: 'exec_error', requestId, durationMs: Date.now() - t0,
          meta: { message: String(result.message || '').slice(0, 200) },
        });
      }
    } else {
      usageTracker.track({
        userId: approvedBy, surface: 'system', feature: 'approvals',
        event: 'approval_executed', requestId, durationMs: Date.now() - t0,
      });
    }
    return result;
  } catch (e) {
    usageTracker.track({
      userId: approvedBy, surface: 'system', feature: 'approvals',
      event: 'exec_error', requestId, durationMs: Date.now() - t0,
      meta: { error: String(e.message || e).slice(0, 200) },
    });
    throw e;
  }
}

async function executeApprovedActionInner(requestId, approvedBy, enrichment) {
  const pending = await approvalQueueRepository.getAllPending();
  const item = pending.find((p) => p.requestId === requestId);
  if (!item) return { ok: false, message: 'Request not found or already resolved.' };
  const aj = item.actionJSON || {};
  // EDB-3 — while a bale switch waits, both its bales are frozen: a request
  // that names either of them changes nothing until the switch is decided.
  // Checked once, here, on the waiting list just read, before any action
  // runs (a switch does not hold itself; a receipt names no bale on the shelf).
  // EDB-4 — a waiting sale move (a sale entered on the wrong bale) freezes
  // its two bales the same way; the same call reads both kinds of request.
  const frozen = require('./baleSwitch').freezeProblem({ pending, requestId, aj });
  if (frozen) return { ok: false, message: frozen.message };
  // WH-R1 — a request that would land goods at, or assign, a REMOVED warehouse
  // is refused when approved. Any other action passes with no read and no wait.
  const removal = require('./warehouseRemoval');
  if (removal.arrivalNames(aj).length) {
    const arriving = await removal.arrivalProblem(aj);
    if (arriving) return { ok: false, message: arriving.message };
  }
  // Fix B — captured by the sale_bundle branch so the caller can surface
  // partially-applied sales.
  let bundleReport = null;
  // QTA-2 — set when a bundle sale's earlier run already reached the books:
  // nothing is sold, booked or invoiced again and the enrichment it was
  // booked with stays on the row.
  let saleAlreadyBooked = false;
  let bookedInvoice = null;
  // SEC-P2 (H7): branches that used to `return { ok: true }` early now set
  // this and fall through to the shared footer, so the ApprovalQueue row is
  // marked approved + audited (previously it stayed 'pending' and could be
  // re-approved). Null for branches that have no custom message.
  let customMessage = null;
  let creditNote = null; // RET-3 — what a return credited, shown on the approve reply
  let rateNote = null; // RET-8 — the rate an admin entered for a gap, on the admins' reply only
  // PAY-2 §2 C — the payment executor's own closing line ("approved by
  // Ajeet ‖ John — now with finance to pay"), delivered by approvalEvents
  // the way the RET-3 credit note is. Null for every other action.
  let paymentNote = null;
  // BKP-3 — the same closing line for an action that is not a payment.
  let closingNote = null;
  // TRF-25 — a step an executor leaves for the moment the request IS marked
  // approved: it runs then, never before, and its failure fails nothing.
  // Null for every other action.
  let afterClosed = null;
  // RET-9 — a sale whose rows all carry the very rate their ledger debit used
  // says so on its request: a return then reads the rows (services/chargedRate).
  let chargedOnRows = false;
  // WH-R1 — stores goods were put BACK into by this request (a return, a
  // revert, a restart). Never refused: when such a store is removed, every
  // admin is told once the request is closed. Empty for every other action.
  const backTo = [];
  let backRows = null; // the restart's rows: only these count as having stayed
  // RET-9 — the thans a return or an undo really brought back: written on its
  // request with the closing write, and nothing else says which sale is over.
  let cameBack = null;
  // EDB-3 — for an executor whose second run changes nothing: what the
  // approving admin is told when the action was applied but the request
  // could not be marked approved (a plain Approve finishes it). Null for
  // every other action.
  let afterApplyHint = null;
  // EDB-3 — admins who signed by an Approve that did the work but could not
  // close the request: named on the Approver cell before the closing admin.
  let stampSigners = null;
  // H6 — ERP/ledger hook failures on money paths. Inventory mutations are
  // already applied when these run, so a failure here means BOOKS ≠ STOCK.
  // Collected (not thrown) and returned so approvalEvents can warn the
  // admin loudly instead of reporting a clean success.
  const erpFailures = [];
  const recordErpFailure = async (stage, e) => {
    logger.error(`H6 erp hook failed [${requestId}] ${stage}: ${e.message}`);
    erpFailures.push({ stage, error: e.message, ...(e.code === 'SHEETS_UNKNOWN' ? { unknown: true } : {}) });
    try {
      await auditLogRepository.append('erp_hook_failed', { requestId, stage, error: e.message }, approvedBy);
    } catch { /* audit is best-effort here */ }
  };
  // FIX-RETURNBOOKS — once goods are back on the shelf nothing may stop the
  // customer's credit: a refused Transactions row or audit line used to throw
  // the executor away before the ledger entry (or before the request was
  // closed), and the next Approve found nothing left to return. A refused
  // Transactions row is named on the reply, as the sale doors name theirs.
  const bookReturn = async (row) => {
    try { await transactionsRepository.append(row); } catch (e) { await recordErpFailure(`Transactions row (${row.action})`, e); }
  };
  const auditReturn = async (event, payload) => {
    try { await auditLogRepository.append(event, payload, approvedBy); } catch (e) { logger.warn(`${event} ${requestId}: audit line not written: ${e.message}`); }
  };
  // Thans go back one write at a time. When Google refuses one, the ones
  // before it are credited and the rest are named: they are still the customer's.
  const NOT_SAVED = 'not saved, send another return for them';
  // RET-9 — a refused ledger entry names who is owed what: the credit is
  // posted by hand from this line, and an older card may show another figure.
  const owedError = (e, buyer, amount, tally) => {
    if (!(amount > 0)) return e;
    const [who, sum] = [buyer || 'the buyer', require('./returnRate').amountText(amount)];
    return Object.assign(new Error(`${e.code === 'SHEETS_UNKNOWN' ? `not known whether ${sum} for ${who} (${tally}) is on the ledger` : `${who} is owed ${sum} (${tally})`}: ${e.message}`), { code: e.code });
  };
  const notPosted = (e) => ({ failed: true, ...(e && e.code === 'SHEETS_UNKNOWN' ? { unknown: true } : {}) });
  const thansTally = (n, yards) => `${n} than${n === 1 ? '' : 's'}, ${yards} yd`;

  if (aj.action === 'sell_than') {
    // TRF-INT4 — sell only in the warehouse the request was made from, so a
    // same-numbered duplicate elsewhere can never be flipped by this sale.
    // Pre-TRF-INT4 pending rows carry no warehouse → legacy unscoped match.
    // RET-9 — the charged rate rides the write that sells the than; the stamp
    // below then reaches only what is left unsold of the bale.
    const pricePerYard = getPricePerYard(enrichment, aj.design);
    const result = await stockEngine.sellThan(aj.packageNo, aj.thanNo, aj.customer, aj.salesDate, { warehouse: aj.warehouse, rate: pricePerYard }, { event: 'sale', approvalId: requestId, adminId: approvedBy });
    if (result) await require('./customerScope').noteSale({ name: aj.customer, stores: [aj.warehouse], soldDate: aj.salesDate }); // CUS-3
    if (!result) return { ok: false, message: 'Than not found or no longer available.' };
    chargedOnRows = pricePerYard > 0;
    // QTA-2 review — the rate stamp is a WRITE after the flip: a refusal here
    // must be collected like the book writes, not throw the executor away
    // with the than sold and the request pending.
    if (pricePerYard > 0) {
      try { await inventoryRepository.updatePrice({ packageNo: aj.packageNo, warehouse: aj.warehouse }, pricePerYard); } catch (e) { await recordErpFailure('rate stamp (sell_than)', e); }
    }
    // QTA-1 — the goods are already flipped; a refused write here must not
    // throw the executor away and leave the request pending (a re-approve
    // would refuse — every item sold — and Mark-as-done posts nothing). The
    // failure is collected as an H6 book failure and shown as BOOKS NOT UPDATED.
    try {
      await transactionsRepository.append({
        user: item.user, action: 'sell_than', design: aj.design, color: aj.shade,
        qty: aj.yards, before: 'available', after: 'sold', status: 'approved',
        // SLP-1 (owner 10-Aug-2026, "are you logging the salesperson?") — the
        // Transactions sheet has had a SalesPerson column since APU-1 and only
        // sale_bundle filled it. Snap Sale queues sell_package with the name on
        // the row and it was dropped at execution; sales history could not be
        // read per seller. Same one line on both approved sale executors.
        salesPerson: aj.salesPerson || '',
        salesDate: aj.salesDate || '', customerName: aj.customer || '', paymentMode: enrichment?.paymentMode || '',
        saleRefId: requestId, pricePerYard: pricePerYard || '', amountPaid: enrichment?.amountPaid ?? '',
        customerId: aj.customerId || '',
      });
    } catch (e) { await recordErpFailure('Transactions row (sell_than)', e); }
    try {
      await erpEmitAsync('sale', { type: 'sell_than', packageNo: aj.packageNo, thanNo: aj.thanNo, customer: aj.customer, customerId: aj.customerId || '', yards: aj.yards, pricePerYard, design: aj.design, shade: aj.shade, userId: item.user, txnId: `ST-${aj.packageNo}-${aj.thanNo}`, paymentMode: enrichment?.paymentMode ?? '', amountPaid: enrichment?.amountPaid ?? 0 });
    } catch (e) { await recordErpFailure('sale ledger (sell_than)', e); }
    if (enrichment?.amountPaid > 0) {
      try {
        const crmService = require('./crmService');
        await crmService.recordPayment({ customer: aj.customer, amount: enrichment.amountPaid, method: enrichment.paymentMode || 'Cash', userId: approvedBy });
      } catch (e) { await recordErpFailure('payment record (sell_than)', e); }
    }
  } else if (aj.action === 'sell_package') {
    // TRF-INT4 — see sell_than note above.
    const pricePerYard = getPricePerYard(enrichment, aj.design); // RET-9 — see sell_than
    const results = await stockEngine.sellPackage(aj.packageNo, aj.customer, aj.salesDate, { warehouse: aj.warehouse, rate: pricePerYard }, { event: 'sale', approvalId: requestId, adminId: approvedBy });
    if (Array.isArray(results) && results.length) await require('./customerScope').noteSale({ name: aj.customer, stores: [aj.warehouse], soldDate: aj.salesDate }); // CUS-3
    if (!results.length) return { ok: false, message: 'Bale already sold.' };
    chargedOnRows = pricePerYard > 0;
    if (pricePerYard > 0) {
      try { await inventoryRepository.updatePrice({ packageNo: aj.packageNo, warehouse: aj.warehouse }, pricePerYard); } catch (e) { await recordErpFailure('rate stamp (sell_package)', e); }
    }
    // QTA-1 — the goods are already flipped; a refused write here must not
    // throw the executor away and leave the request pending (a re-approve
    // would refuse — every item sold — and Mark-as-done posts nothing). The
    // failure is collected as an H6 book failure and shown as BOOKS NOT UPDATED.
    try {
      await transactionsRepository.append({
        user: item.user, action: 'sell_package', design: aj.design, color: aj.shade,
        qty: aj.yards, before: `${aj.thans} thans`, after: 'sold', status: 'approved',
        salesPerson: aj.salesPerson || '',   // SLP-1 — see the sell_than note above
        salesDate: aj.salesDate || '', customerName: aj.customer || '', paymentMode: enrichment?.paymentMode || '',
        saleRefId: requestId, pricePerYard: pricePerYard || '', amountPaid: enrichment?.amountPaid ?? '',
        customerId: aj.customerId || '',
      });
    } catch (e) { await recordErpFailure('Transactions row (sell_package)', e); }
    try {
      await erpEmitAsync('sale', { type: 'sell_package', packageNo: aj.packageNo, customer: aj.customer, customerId: aj.customerId || '', yards: aj.yards, pricePerYard, design: aj.design, shade: aj.shade, userId: item.user, txnId: `SP-${aj.packageNo}`, paymentMode: enrichment?.paymentMode ?? '', amountPaid: enrichment?.amountPaid ?? 0 });
    } catch (e) { await recordErpFailure('sale ledger (sell_package)', e); }
    if (enrichment?.amountPaid > 0) {
      try {
        const crmService = require('./crmService');
        await crmService.recordPayment({ customer: aj.customer, amount: enrichment.amountPaid, method: enrichment.paymentMode || 'Cash', userId: approvedBy });
      } catch (e) { await recordErpFailure('payment record (sell_package)', e); }
    }
  } else if (aj.action === 'return_than') {
    // CUS-2 — capture who it was sold to BEFORE the flip blanks soldTo, so
    // the ledger reversal lands on that customer's statement.
    let soldRow;
    try { soldRow = await inventoryRepository.findThan(aj.packageNo, aj.thanNo, { warehouse: aj.warehouse }); } catch (_) { return notReturned('the stock sheet'); }
    const returnCust = await resolveReturnCustomer(soldRow ? soldRow.soldTo : '');
    // TRF-INT4 — return only in the request's warehouse (see sell_than note).
    // RET-3 — `on` lets a request carry the day the goods actually came
    // back (the return card's date step); absent, the movement is dated today.
    const charged = await chargedRatesFor([soldRow]); // RET-9 — read before the flip
    if (!charged) return notReturned(SALES_UNREAD);
    let flipped;
    try {
      flipped = await stockEngine.returnThan(aj.packageNo, aj.thanNo, { warehouse: aj.warehouse, on: aj.returnedOn || undefined }, { event: 'return', approvalId: requestId, adminId: approvedBy });
    } catch (e) { throw stillWaits(e, returnCust.name, worthOf(aj, (e.rows || []).map(charged))); }
    if (!flipped) return { ok: false, message: 'Than not found or already available.' };
    const result = charged(flipped);
    cameBack = [result];
    backTo.push(result.warehouse || aj.warehouse);
    const credit = returnCreditFor(aj, result);
    await bookReturn({
      user: item.user, action: 'return_than', design: result.design, color: result.shade,
      qty: result.yards, before: 'sold', after: 'available', status: 'approved',
      warehouse: aj.warehouse || result.warehouse || '', customerName: returnCust.name, customerId: returnCust.id,
      saleRefId: requestId, pricePerYard: credit.rate || '',
    });
    // RET-3 — the credit rides the SAME propagating emitter as the sale
    // debit it undoes: a failed ledger write is reported on the card, and a
    // return with no rate on record is reported the same way instead of
    // silently crediting ₦0.
    try {
      await erpEmitAsync('return', { type: 'return_than', packageNo: aj.packageNo, thanNo: aj.thanNo, yards: result.yards, pricePerYard: credit.rate, design: result.design, shade: result.shade, warehouse: aj.warehouse || result.warehouse, userId: item.user, txnId: `RT-${aj.packageNo}-${aj.thanNo}`, customer: returnCust.name, customerId: returnCust.id });
      if (credit.amount > 0) creditNote = `↩️ Credited ${money.sale(credit.amount)} to ${returnCust.name || 'the buyer'} (${result.yards} yds × ${money.saleRate(credit.rate)}).`;
      else if (result.chargedNothing) creditNote = `↩️ No credit to ${returnCust.name || 'the buyer'}: the sale charged nothing.`;
      else await recordErpFailure('return credit (return_than)', new Error(`no rate on record for Bale ${aj.packageNo} Than ${aj.thanNo} — stock returned, credit NOT posted; post it manually`));
    } catch (e) { await recordErpFailure('return credit (return_than)', owedError(e, returnCust.name, credit.amount, thansTally(1, result.yards))); }
  } else if (aj.action === 'return_package') {
    // CUS-2 — capture the buyer before the flip clears soldTo.
    let soldRows;
    try { soldRows = await inventoryRepository.findByPackage(aj.packageNo, { warehouse: aj.warehouse }); } catch (_) { return notReturned('the stock sheet'); }
    const soldToPrior = (soldRows.find((t) => t.status === 'sold' && t.soldTo) || {}).soldTo || '';
    const returnCust = await resolveReturnCustomer(soldToPrior);
    // TRF-INT4 — return only in the request's warehouse (see sell_than note).
    const charged = await chargedRatesFor(soldRows); // RET-9 — read before the flip
    if (!charged) return notReturned(SALES_UNREAD);
    let results;
    try {
      results = (await stockEngine.returnPackage(aj.packageNo, { warehouse: aj.warehouse, on: aj.returnedOn || undefined }, { event: 'return', approvalId: requestId, adminId: approvedBy })).map(charged);
    } catch (e) { throw stillWaits(e, returnCust.name, worthOf(aj, (e.rows || []).map(charged))); }
    if (!results.length) return { ok: false, message: 'No sold thans to return.' };
    cameBack = results;
    backTo.push(...results.map((t) => t.warehouse || aj.warehouse));
    const totalYards = results.reduce((s, t) => s + t.yards, 0);
    const credit = returnCreditFor(aj, results);
    await bookReturn({
      user: item.user, action: 'return_package', design: results[0]?.design, color: results[0]?.shade,
      qty: totalYards, before: 'sold', after: 'available', status: 'approved',
      warehouse: aj.warehouse || results[0]?.warehouse || '', customerName: returnCust.name, customerId: returnCust.id,
      saleRefId: requestId, pricePerYard: credit.rate || '',
    });
    // RET-3 — see return_than above.
    try {
      await erpEmitAsync('return', { type: 'return_package', packageNo: aj.packageNo, yards: totalYards, pricePerYard: credit.rate, design: results[0]?.design, shade: results[0]?.shade, warehouse: aj.warehouse || results[0]?.warehouse, userId: item.user, txnId: `RP-${aj.packageNo}`, customer: returnCust.name, customerId: returnCust.id });
      if (credit.amount > 0) creditNote = `↩️ Credited ${money.sale(credit.amount)} to ${returnCust.name || 'the buyer'} (${results.length} than${results.length === 1 ? '' : 's'}, ${totalYards} yds).`;
      else if (results.every((t) => t.chargedNothing)) creditNote = `↩️ No credit to ${returnCust.name || 'the buyer'}: the sale charged nothing.`;
      else await recordErpFailure('return credit (return_package)', new Error(`no rate on record for Bale ${aj.packageNo} — stock returned, credit NOT posted; post it manually`));
    } catch (e) { await recordErpFailure('return credit (return_package)', owedError(e, returnCust.name, credit.amount, thansTally(results.length, totalYards))); }
  } else if (aj.action === 'return_thans') {
    // RET-4 — one request, several ticked thans of ONE bale in ONE warehouse
    // (TRF-INT4). Both admins sign the whole set, so every than in it still
    // carries two signatures (DUAL-1). BUSINESS_RULES §6d: the condition is
    // recorded on the request and in AuditLog and shown on the card; it never
    // changes the stock status — the than goes back to `available` like any
    // other return.
    const thanNos = (Array.isArray(aj.thanNos) ? aj.thanNos : []).map(String);
    if (!thanNos.length) return { ok: false, message: 'No thans on this return request.' };
    // OWNERSHIP RE-CHECK — the reason this is not a copy of return_package.
    // A dual-admin request can sit pending for days (the reminder sweep
    // re-sends it). In that window a ticked than can be returned through
    // another door and RE-SOLD to someone else. Trusting "the first sold row
    // names the buyer" would then flip the NEW buyer's than and post the whole
    // credit to the OLD buyer's statement, at the OLD rate (aj.pricePerYard is
    // a uniform override in returnCreditFor). So: read once, keep only the
    // rows that STILL belong to this request's customer, flip only those, and
    // name every skipped than on the approve reply.
    const { norm: normName } = require('./customerEntity')._internals;
    const wantId = String(aj.customerId || '').trim();
    const wantName = normName(aj.customer || '');
    let priorRows;
    try { priorRows = await inventoryRepository.findByPackage(aj.packageNo, { warehouse: aj.warehouse }); } catch (_) { return notReturned('the stock sheet'); }
    // §5 — one printed number can sit in TWO containers of one store, and
    // findByPackage does not separate them (the request carries no container:
    // spec Q1 is open). So group the candidate rows BY THAN NUMBER first. One
    // than number is one thing to the admin who signed the card; two rows
    // carrying it are a collision, never two copies of the same than.
    const mine = [];
    const skipped = []; // [{ thanNo, why }]
    const idCache = new Map(); // one customerEntity.resolve per distinct spelling
    const byThan = new Map();
    for (const t of priorRows) {
      if (!thanNos.includes(String(t.thanNo))) continue;
      if (t.status !== 'sold') continue; // reported below as "not sold"
      // Container scope — §5 duplicate guard. A no-op when the payload carries
      // no arrivalBatch (today it never does; the grouping below is what keeps
      // a same-numbered neighbour out of the flip).
      if (aj.arrivalBatch && String(t.arrivalBatch || '') !== String(aj.arrivalBatch)) continue;
      const key = String(t.thanNo);
      if (!byThan.has(key)) byThan.set(key, []);
      byThan.get(key).push(t);
    }
    for (const [thanNo, candidates] of byThan) {
      const owned = [];
      const others = [];
      for (const t of candidates) {
        const spelling = String(t.soldTo || '');
        let isMine = normName(spelling) === wantName;
        if (wantId && !isMine) {
          if (!idCache.has(spelling)) {
            try {
              const c = await require('./customerEntity').resolve({ name: spelling });
              idCache.set(spelling, c ? String(c.customer_id) : '');
            } catch (_) { idCache.set(spelling, ''); }
          }
          isMine = idCache.get(spelling) === wantId;
        }
        if (isMine) owned.push(t); else others.push(spelling || 'someone else');
      }
      if (owned.length > 1) {
        // The customer holds this than number TWICE — two containers of the
        // same printed number. Flipping both would return (and credit) twice
        // what the card promised, so neither moves until the container is on
        // the request.
        skipped.push({ thanNo, why: 'this bale number sits in two containers here — the container is not on the request' });
      } else if (owned.length === 1) {
        mine.push(owned[0]);
      } else {
        // Only a neighbour's row carries this number. It is NOT this request's
        // than, and it is only reported once — never alongside a flip of the
        // same number, which used to read "nothing flipped" for a than that was.
        skipped.push({ thanNo, why: `now sold to ${others[0]}` });
      }
    }
    for (const n of thanNos) if (!byThan.has(n)) skipped.push({ thanNo: n, why: 'not sold — nothing flipped' });
    // CUS-2 — resolve the buyer from the SOLD rows just verified, before the
    // flip blanks soldTo. `mine[0]` is safe here: every row in `mine` carries
    // the same buyer by construction.
    const returnCust = await resolveReturnCustomer((mine[0] && mine[0].soldTo) || aj.customer || '');
    const charged = await chargedRatesFor(mine); // RET-9 — read before the first flip
    if (!charged) return notReturned(SALES_UNREAD);
    const retRate = require('./returnRate');
    const storedRate = new Map((Array.isArray(aj.thanRates) ? aj.thanRates : []).map((t) => [String(t.thanNo), Number(t.rate) || 0]));
    const onCard = (r) => (storedRate.size ? storedRate.get(String(r.thanNo)) : Number(aj.pricePerYard)) || 0;
    const pricedOf = (rows) => retRate.priceRows(aj, rows, { customer: aj.customer, customerId: aj.customerId, design: aj.design }, onCard);
    const results = [];
    for (const [at, row] of mine.entries()) {
      // RET-3 — `on` carries the day the goods actually came back. `baleUid`
      // pins the exact physical row so findThan cannot pick a same-numbered
      // live duplicate (§5); it is optional and ignored when absent.
      let r;
      try {
        r = await stockEngine.returnThan(aj.packageNo, row.thanNo,
          { warehouse: aj.warehouse, on: aj.returnedOn || undefined, baleUid: row.baleUid },
          { event: 'return', approvalId: requestId, adminId: approvedBy });
      } catch (e) {
        const owed = returnCreditFor({}, pricedOf((e.rows || []).map(charged)).rows).amount;
        if (!results.length) throw stillWaits(e, returnCust.name, owed, at < mine.length - 1);
        logger.error(`return_thans ${requestId}: stopped at than ${row.thanNo}, ${results.length} back: ${e.message}`);
        if (isInDoubt(e)) skipped.push({ thanNo: String(row.thanNo), inDoubt: true, why: lookFirst(e, returnCust.name, owed, { ifNot: 'send another return for it' }) });
        const rest = mine.slice(isInDoubt(e) ? at + 1 : at);
        if (rest.length) skipped.push({ thanNo: rest.map((m) => m.thanNo).join(', '), why: NOT_SAVED });
        break;
      }
      // markThanAvailable hands back soldToPrior per than. Assert it still
      // matches before this than's yards enter the credit — a mismatch means
      // the row moved between the read and the flip.
      if (r && normName(r.soldToPrior || '') === normName(row.soldTo || '')) results.push(charged(r));
      else skipped.push({ thanNo: String(row.thanNo), why: r ? 'buyer changed mid-flight' : 'not sold — nothing flipped' });
    }
    if (!results.length) {
      return {
        ok: false,
        message: `No thans of Bale ${aj.packageNo} are still sold to ${returnCust.name || aj.customer || 'that customer'}`
          + `${skipped.length ? ` (${skipped.map((sk) => `#${sk.thanNo}: ${sk.why}`).join('; ')})` : ''}.`,
      };
    }
    cameBack = results;
    backTo.push(...results.map((t) => t.warehouse || aj.warehouse));
    const totalYards = results.reduce((sum, t) => sum + (Number(t.yards) || 0), 0);
    // RET-3 rate order, deliberately WITHOUT the request override. The return
    // card never asks for a rate: `aj.pricePerYard` is the yards-weighted
    // average of the ticked set, computed for the card's ₦ line. As an
    // override returnCreditFor would apply it UNIFORMLY to whatever survives
    // the ownership re-check above — so a partial apply of a mixed-rate set
    // would credit the survivors at the set's average (over- or under-credit),
    // and a survivor with NO rate on record would be paid the average instead
    // of triggering the loud zero. Each surviving row's own booked rate is the
    // truth; for a set that applies in full the two agree exactly.
    // RET-8 — a than with no rate of its own is credited at the rate the
    // approving admin entered for this buyer and design; a recorded rate is
    // never replaced, and "no credit" leaves it at nothing, as before.
    const priced = pricedOf(results);
    const credit = returnCreditFor({}, priced.rows);
    rateNote = rateNoteFor(aj, priced.used);
    let thansDrift = () => null;
    {
      // Review 1 (R1-2) — a gap than whose sale row has gained a rate since
      // the raise is credited at that rate, not the fill: say so when the
      // booked credit differs from the one the approvals were given for.
      const ownRate = results
        .filter((r) => storedRate.has(String(r.thanNo)) && !(storedRate.get(String(r.thanNo)) > 0) && Number(r.pricePerYard) > 0)
        .map((r) => ({ tok: `${aj.packageNo}/${r.thanNo}`, rate: Number(r.pricePerYard) }));
      // RET-9 — thans the card priced at another rate than their sale charged.
      const soldAt = results.filter((r) => onCard(r) > 0 && onCard(r) !== Number(r.pricePerYard)).map((r) => Number(r.pricePerYard) || 0);
      // Final review — the drift line ("credited X, not Y") is said only
      // once the ledger entry went through (below); a refused entry is
      // named by the FAILED list, never as a credit.
      thansDrift = () => retRate.driftNote(aj, { customer: aj.customer, customerId: aj.customerId }, credit.amount, ownRate, soldAt);
    }
    await bookReturn({
      user: item.user, action: 'return_thans', design: results[0]?.design, color: results[0]?.shade,
      qty: totalYards, before: 'sold', after: 'available', status: 'approved',
      warehouse: aj.warehouse || results[0]?.warehouse || '', customerName: returnCust.name, customerId: returnCust.id,
      // RET-3/TIME-1 — returnedOn is the BUSINESS date of the movement and of
      // this row; the ledger credit still posts on the posting day.
      saleRefId: requestId, pricePerYard: credit.rate || '', salesDate: aj.returnedOn || '',
    });
    // RET-3 — ONE credit for the whole set, on the propagating emitter (see
    // return_than above). The request id makes two returns of the same bale
    // distinct, which `RT-`/`RP-` could not.
    let postedThans = false;
    let whyNotPosted;
    try {
      await erpEmitAsync('return', { type: 'return_thans', packageNo: aj.packageNo, thanNos, yards: totalYards, pricePerYard: credit.rate, design: results[0]?.design, shade: results[0]?.shade, warehouse: aj.warehouse || results[0]?.warehouse, userId: item.user, txnId: `RN-${aj.packageNo}-${requestId}`, customer: returnCust.name, customerId: returnCust.id });
      postedThans = true;
      // Review 1 (R1-12) — when an admin entered the rate, the rate is named
      // on the admins' reply only (rateNote, §6d); the requester's copy of
      // this line carries the credit, as before RET-8.
      if (credit.amount > 0) {
        creditNote = `↩️ Credited ${retRate.amountText(credit.amount)} to ${returnCust.name || 'the buyer'} (${results.length} than${results.length === 1 ? '' : 's'}, ${totalYards} yds`
          + `${priced.used.length ? '' : retRate.perYard(priced.rows.map((r) => r.pricePerYard), credit.rate)}).`;
      }
      else if (retRate.noCreditChosen(priced)) {
        // Review 2 (R2-2) — the admins chose no credit for these thans and
        // signed it: told plainly, never as a failed book entry.
        creditNote = `↩️ No credit to ${returnCust.name || 'the buyer'} for ${results.length} than${results.length === 1 ? '' : 's'}, ${totalYards} yds — ${priced.noCredit ? 'chosen at approval' : 'the sale charged nothing'}.`;
      }
      else await recordErpFailure('return credit (return_thans)', new Error(`no rate on record for Bale ${aj.packageNo} thans ${thanNos.join(', ')} — stock returned, credit NOT posted; post it manually`));
    } catch (e) { whyNotPosted = e; await recordErpFailure('return credit (return_thans)', owedError(e, returnCust.name, credit.amount, thansTally(results.length, totalYards))); }
    if (postedThans) {
      const drift = thansDrift();
      if (drift) rateNote = rateNote ? `${rateNote}\n${drift}` : drift;
    }
    // Review 3 (R3-6) — stored as booked only when the ledger entry went through.
    await storeBookedCredit(requestId, aj, [{ key: retRate.buyerKey({ customer: aj.customer, customerId: aj.customerId }), customer: returnCust.name || aj.customer || '', amount: postedThans ? retRate.round2(credit.amount) : 0, ...(postedThans ? {} : notPosted(whyNotPosted)) }]);
    if (skipped.length) creditNote = `${creditNote ? `${creditNote}\n` : ''}${skippedLines(skipped, (sk) => `#${sk.thanNo}`)}`;
    await auditReturn('return_thans', {
      requestId, packageNo: aj.packageNo, warehouse: aj.warehouse, thanNos,
      arrivalBatch: aj.arrivalBatch || '',
      returned: results.map((r) => r.thanNo), skipped, yards: totalYards,
      rate: credit.rate, condition: aj.condition || '', conditionNote: aj.conditionNote || '',
      returnedOn: aj.returnedOn || '', photo: !!aj.return_photo_file_id,
      customer: returnCust.name, customerId: returnCust.id,
    });
  } else if (aj.action === 'return_bundle') {
    // RET-5 — the typed multi-bale return: every than on the request is
    // re-checked against the LIVE sheet (still sold, still to the buyer the
    // card named), flipped one by one through the one return primitive, then
    // booked ONCE PER BUYER (a Transactions row + a ledger credit at the rate
    // each than was charged). A than sold on since, or already back, is
    // skipped by name — nothing flipped, nothing credited for it.
    const items = Array.isArray(aj.items) ? aj.items : [];
    if (!items.length) return { ok: false, message: 'No thans on this return request.' };
    const { norm: normName } = require('./customerEntity')._internals;
    const keyOf = (pkg, than, wh) => `${String(pkg || '').trim().toUpperCase()}|${String(than || '').trim()}|${String(wh || '').trim().toUpperCase()}`;
    let live;
    try { live = await inventoryRepository.getAll(true); } catch (_) { return notReturned('the stock sheet'); }
    const byKey = new Map();
    for (const r of live) {
      const k = keyOf(r.packageNo, r.thanNo, r.warehouse);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    }
    const idCache = new Map();
    const idOf = async (spelling) => {
      const s = String(spelling || '').trim();
      if (!s) return '';
      if (!idCache.has(s)) {
        try {
          const c = await require('./customerEntity').resolve({ name: s });
          idCache.set(s, c ? String(c.customer_id || '') : '');
        } catch (_) { idCache.set(s, ''); }
      }
      return idCache.get(s);
    };
    // RET-9 — what the named thans were charged at, read before the first flip.
    const charged = await chargedRatesFor(items.flatMap((it) => byKey.get(keyOf(it.packageNo, it.thanNo, it.warehouse)) || []));
    if (!charged) return notReturned(SALES_UNREAD);
    const skipped = []; // [{ tok, why }]
    const owned = []; // [{ it, tok, row }] still sold to the customer it names
    for (const it of items) {
      const tok = `${it.packageNo}/${it.thanNo}`;
      const cands = (byKey.get(keyOf(it.packageNo, it.thanNo, it.warehouse)) || [])
        .filter((r) => !it.baleUid || !r.baleUid || String(r.baleUid) === String(it.baleUid));
      if (!cands.length) { skipped.push({ tok, why: 'not found' }); continue; }
      if (cands.length > 1) { skipped.push({ tok, why: 'sits in two containers here — the container is not on the request' }); continue; }
      const row = cands[0];
      if (String(row.status || '').toLowerCase() !== 'sold') { skipped.push({ tok, why: 'not sold — nothing flipped' }); continue; }
      const wantName = normName(it.soldTo || it.customer || '');
      let mine = normName(row.soldTo || '') === wantName;
      if (!mine && it.customerId) mine = (await idOf(row.soldTo)) === String(it.customerId);
      if (!mine) { skipped.push({ tok, why: `now sold to ${row.soldTo || 'someone else'}` }); continue; }
      owned.push({ it, tok, row });
    }
    const flipped = []; // [{ it, r }]
    for (const [at, { it, tok, row }] of owned.entries()) {
      let r;
      try {
        r = await stockEngine.returnThan(row.packageNo, row.thanNo,
          { warehouse: row.warehouse, on: aj.returnedOn || undefined, baleUid: row.baleUid },
          { event: 'return', approvalId: requestId, adminId: approvedBy });
      } catch (e) {
        const owed = returnCreditFor({}, require('./returnRate').priceRows(aj, (e.rows || []).map(charged), it, () => Number(it.pricePerYard) || 0).rows).amount;
        const who = it.customer || row.soldTo;
        if (!flipped.length) throw stillWaits(e, who, owed, at < owned.length - 1);
        logger.error(`return_bundle ${requestId}: stopped at ${tok}, ${flipped.length} back: ${e.message}`);
        if (isInDoubt(e)) skipped.push({ tok, inDoubt: true, why: lookFirst(e, who, owed, { ifNot: 'send another return for it' }) });
        const rest = owned.slice(isInDoubt(e) ? at + 1 : at);
        if (rest.length) skipped.push({ tok: perBale(rest.map((o) => o.it)), why: NOT_SAVED });
        break;
      }
      if (r && normName(r.soldToPrior || '') === normName(row.soldTo || '')) flipped.push({ it, r: charged(r) });
      else skipped.push({ tok, why: r ? 'buyer changed mid-flight' : 'not sold — nothing flipped' });
    }
    if (!flipped.length) {
      return {
        ok: false,
        message: 'Nothing on this return is still sold to the customers it names'
          + `${skipped.length ? ` (${skipped.map((sk) => `${sk.tok}: ${sk.why}`).join('; ')})` : ''}.`,
      };
    }
    cameBack = flipped.map((f) => f.r);
    backTo.push(...flipped.map((f) => (f.r && f.r.warehouse) || (f.it && f.it.warehouse)));
    // RET-8 — each flipped than priced: its own rate when the row has one
    // (always), else the fill the approving admin entered for its buyer and
    // design, else nothing (as before).
    const retRate = require('./returnRate');
    const usedFills = new Map();
    const byBuyer = new Map();
    for (const f of flipped) {
      const k = String(f.it.customerId || '') || normName(f.it.customer || f.r.soldToPrior || '');
      if (!byBuyer.has(k)) byBuyer.set(k, { name: f.it.customer || f.r.soldToPrior || '', buyer: f.it, rows: [], ownRate: [], soldAt: [], parts: [] });
      const priced = retRate.priceRows(aj, [f.r], f.it, () => Number(f.it.pricePerYard) || 0);
      for (const u of priced.used) usedFills.set(u.key, u);
      byBuyer.get(k).rows.push(priced.rows[0]);
      byBuyer.get(k).parts.push(priced);
      // Review 1 (R1-2) — a gap than (no rate when raised) whose sale row
      // carries one now is credited at it, never at the fill.
      if (!(Number(f.it.pricePerYard) > 0) && Number(f.r.pricePerYard) > 0) {
        byBuyer.get(k).ownRate.push({ tok: `${f.it.packageNo}/${f.it.thanNo}`, rate: Number(f.r.pricePerYard) });
      }
      // RET-9 — a than the card priced at another rate than its sale charged.
      if (Number(f.it.pricePerYard) > 0 && Number(f.it.pricePerYard) !== Number(f.r.pricePerYard)) byBuyer.get(k).soldAt.push(Number(f.r.pricePerYard) || 0);
    }
    rateNote = rateNoteFor(aj, [...usedFills.values()]);
    const drifts = [];
    const notes = [];
    const booked = [];
    let idx = 0;
    const buyers = [...byBuyer.values()].sort((a, b) => String(a.name).localeCompare(String(b.name))); // the card's order
    for (const g of buyers) {
      idx += 1;
      const returnCust = await resolveReturnCustomer(g.name);
      const totalYards = g.rows.reduce((sum, t) => sum + (Number(t.yards) || 0), 0);
      const credit = returnCreditFor({}, g.rows);
      const pkgs = [...new Set(g.rows.map((t) => String(t.packageNo)))];
      await bookReturn({
        user: item.user, action: 'return_bundle', design: g.rows[0]?.design, color: g.rows[0]?.shade,
        qty: totalYards, before: 'sold', after: 'available', status: 'approved',
        warehouse: g.rows[0]?.warehouse || '', customerName: returnCust.name, customerId: returnCust.id,
        saleRefId: requestId, pricePerYard: credit.rate || '', salesDate: aj.returnedOn || '',
      });
      // Review 3 (R3-6) — the credit counts as booked only when the ledger
      // entry went through; a refused entry is stored as nothing posted.
      let posted = false;
      let whyNotPosted;
      const tally = thansTally(g.rows.length, totalYards);
      try {
        await erpEmitAsync('return', { type: 'return_bundle', packageNo: pkgs.join(', '), thanNos: g.rows.map((t) => t.thanNo), yards: totalYards, pricePerYard: credit.rate, design: g.rows[0]?.design, shade: g.rows[0]?.shade, warehouse: g.rows[0]?.warehouse, userId: item.user, txnId: `RB-${requestId}-${idx}`, customer: returnCust.name, customerId: returnCust.id });
        posted = true;
        if (credit.amount > 0) notes.push({ credited: true, text: `${returnCust.name || 'the buyer'} ${retRate.amountText(credit.amount)} (${tally})` });
        else if (retRate.noCreditChosen(g.parts)) {
          // Review 2 (R2-2) — no credit was the admins' signed choice for
          // every than of this buyer that has no rate: not a books failure.
          // RET-9 — nor is one the approved sale charged nothing for.
          const why = g.parts.some((p) => p.noCredit) ? 'chosen at approval' : 'the sale charged nothing';
          notes.push({ credited: false, text: `No credit to ${returnCust.name || 'the buyer'} — ${why} (${tally})` });
        } else {
          await recordErpFailure('return credit (return_bundle)', new Error(`no rate on record for ${returnCust.name || g.name}: ${g.rows.map((t) => `${t.packageNo}/${t.thanNo}`).join(', ')} — stock returned, credit NOT posted; post it manually`));
          notes.push({ credited: false, text: `${returnCust.name || 'the buyer'}: no rate on record — NO credit posted` });
        }
      } catch (e) { whyNotPosted = e; await recordErpFailure('return credit (return_bundle)', owedError(e, returnCust.name || g.name, credit.amount, tally)); }
      // Final review — the drift line only for a credit that posted; a
      // refused entry is named by the FAILED list, never as "credited".
      if (posted) {
        const drift = retRate.driftNote(aj, g.buyer, credit.amount, g.ownRate, g.soldAt);
        if (drift) drifts.push(drift);
      }
      booked.push({ customer: returnCust.name, customerId: returnCust.id, thans: g.rows.length, yards: totalYards, amount: posted ? credit.amount : 0, rate: credit.rate, key: retRate.buyerKey(g.buyer), ...(posted ? {} : notPosted(whyNotPosted)) });
    }
    // Review 3 (R3-5) — a buyer the approvals gave a credit for whose thans
    // were ALL skipped got nothing: stored as 0, so the record says so.
    const stored = booked.map((b) => ({ key: b.key, customer: b.customer || '', amount: retRate.round2(b.amount), ...(b.failed ? { failed: true } : {}), ...(b.unknown ? { unknown: true } : {}) }));
    for (const b of retRate.creditByBuyer(aj)) {
      if (!stored.some((x) => String(x.key) === String(b.key))) stored.push({ key: b.key, customer: b.customer || '', amount: 0 });
    }
    await storeBookedCredit(requestId, aj, stored);
    // Review 3 (R3-3) — "Credited" heads the line only when every buyer on
    // it was credited; a no-credit or no-rate buyer is never announced as
    // credited. Nothing at all to say (every ledger entry failed) = no line:
    // the failure list says it.
    if (notes.length && notes.every((n) => n.credited)) creditNote = `↩️ Credited ${notes.map((n) => n.text).join(' · ')}.`;
    else if (notes.length) creditNote = `↩️ ${notes.map((n) => (n.credited ? `Credited ${n.text}` : n.text)).join(' · ')}.`;
    else creditNote = null;
    if (drifts.length) rateNote = [rateNote, ...drifts].filter(Boolean).join('\n');
    // With no credit line above (every ledger entry failed) the skipped
    // thans are still named — on their own, never after a blank "null".
    if (skipped.length) creditNote = `${creditNote ? `${creditNote}\n` : ''}${skippedLines(skipped, (sk) => sk.tok)}`;
    await auditReturn('return_bundle', {
      requestId, returned: flipped.map((f) => `${f.it.packageNo}/${f.it.thanNo}`), skipped,
      yards: flipped.reduce((s, f) => s + (Number(f.r.yards) || 0), 0), byCustomer: booked,
      condition: aj.condition || '', conditionNote: aj.conditionNote || '',
      returnedOn: aj.returnedOn || '', photo: !!aj.return_photo_file_id,
    });
  } else if (aj.action === 'revert_sale_bundle') {
    // Two-admin-approved revert of a previously-approved sale_bundle.
    // Marks every Bale/than in the original sale available again and
    // reverses the customer ledger entry (revertSaleBundle handles
    // both sides). Then flips the original Transactions row to
    // status='reverted' so reports/audits can see the trail.
    const result = await revertSaleBundle(aj.saleRefId, item.user);
    if (!result.ok) return { ok: false, message: result.message || 'Revert failed.' };
    cameBack = result.back;
    backTo.push(...(result.stores || []));
    // EDB-2 — an item a bale-number correction touched, found sold to nobody
    // of this sale under either number, is left as it is and said so.
    if (Array.isArray(result.skipped) && result.skipped.length) {
      creditNote = `⚠️ Left as they are: ${result.skipped.join('; ')}.`;
    }
    if (result.inDoubt) creditNote = [creditNote, `⚠️ ${result.inDoubt}.`].filter(Boolean).join('\n');
    for (const f of result.failed || []) {
      await recordErpFailure(`sale reversal ${f.design}, ${money.sale(f.amount)} ${f.error.code === 'SHEETS_UNKNOWN' ? 'may not be credited' : 'not credited'}`, f.error);
    }
    if (aj.txnTimestamp && aj.txnUser && aj.txnAction) {
      try {
        await transactionsRepository.setStatusReverted(aj.txnTimestamp, aj.txnUser, aj.txnAction);
      } catch (_) { /* leave audit row as-is if marker fails */ }
    }
    await bookReturn({
      user: item.user, action: 'revert_sale_bundle', design: '', color: '',
      qty: result.revertedThans || 0, before: 'sold', after: 'available', status: 'approved',
      saleRefId: aj.saleRefId,
    });
  } else if (aj.action === 'update_price') {
    const count = await inventoryRepository.updatePrice(aj.filters || {}, aj.price);
    if (!count) closingNote = 'ℹ️ No price was changed: none of these goods is unsold. Goods already sold keep the rate they were charged.';
    await transactionsRepository.append({
      user: item.user, action: 'update_price', design: (aj.filters?.design) || '', color: (aj.filters?.shade) || '',
      qty: count, before: '', after: `${aj.price}/yd`, status: 'approved',
    });
  } else if (aj.action === 'set_unit_display') {
    // TV-2 — flip a warehouse's supply-screen display unit (bales ⇄ thans).
    // Applies the REQUESTED end-state (idempotent), so a stale approval can
    // never double-flip; cache is invalidated so it takes effect at once.
    const unitDisplayService = require('./unitDisplayService');
    // FIX-SETLIST — a failed read or write changes nothing and the request waits.
    try { await unitDisplayService.setWarehouseMode(aj.warehouse, aj.mode); } catch (e) {
      return { ok: false, message: `Nothing was changed: the display unit could not be saved (${(e && e.message) || 'unknown error'}). Tap ✅ Approve again in a minute.` };
    }
  } else if (aj.action === 'merge_customers') {
    // CUS-1 Phase E — fold the typo into the canonical customer. All the
    // heavy lifting (aliases, Merged status, audit note) lives in the
    // entity; this branch only translates the result for the admin.
    const customerEntity = require('./customerEntity');
    const merged = await customerEntity.mergeInto(aj.canonicalId, aj.typoId);
    if (!merged.ok) {
      return { ok: false, message: `Merge failed: ${merged.reason || 'unknown'}.` };
    }
    await auditLogRepository.append('customers_merged',
      { typo: aj.typoName, typoId: aj.typoId, canonical: aj.canonicalName, canonicalId: aj.canonicalId },
      approvedBy);
  } else if (aj.action === 'record_payment') {
    // PRC-2 (owner, 16-Nov-2026) — an employee may leave the amount for the
    // first approving admin. A row that still has none is never booked.
    if (!(Number(aj.amount) > 0)) return { ok: false, message: 'This payment has no amount yet — nothing was recorded.' };
    const crmService = require('./crmService');
    // FIX-PAYTWICE — the entry is keyed to the request, as a sale's payment is:
    // approved again after an outage, one that is there is not booked again.
    const txnId = `${requestId}-PAY`;
    const again = (what, e) => Object.assign(new Error(`${what}. Tap ✅ Approve again in a minute: a payment is booked once`), { code: e.code, cause: e });
    let ledger;
    try { ledger = await require('../repositories/ledgerRepository').getAll(); } catch (e) { throw again('the ledger cannot be read now, so nothing was recorded this time', e); }
    let cellWritten = false; // the entry is there: an earlier Approve can have stopped before the balance cell
    if (!ledger.some((e) => e.txn_id === txnId)) {
      const payRes = await crmService.recordPayment({ customer: aj.customerId || aj.customer, amount: aj.amount, method: aj.method, userId: item.user, txnId })
        .catch((e) => { throw e.code === 'SHEETS_UNKNOWN' ? again('Google did not say whether the payment was recorded', e) : e; });
      if (payRes.status !== 'completed') return { ok: false, message: payRes.message || 'Payment failed.' };
      ({ cellWritten } = payRes);
    }
    // On the approving admin's reply only: the requester is told nothing about the sheets.
    if (!cellWritten) rateNote = `ℹ️ The payment is on the ledger. The balance cell on the Customers sheet may still read ${money.sale(aj.amount)} too much: look at it once.`;
    afterApplyHint = 'The payment is on the ledger. ✅ Approve again closes the request; do not reject it.';
  } else if (aj.action === 'add_customer') {
    const crmService = require('./crmService');
    const addRes = await crmService.addCustomer({
      name: aj.name, phone: aj.phone, address: aj.address,
      category: aj.category, credit_limit: aj.credit_limit,
      payment_terms: aj.payment_terms, notes: aj.notes,
    });
    // CUS-2 — a name/alias collision used to be swallowed here and the
    // approval reported success for a no-op. Fail loud instead.
    if (!addRes || addRes.status !== 'created') {
      const ex = (addRes && addRes.customer) || {};
      return { ok: false, message: `Customer "${aj.name}" already exists as ${ex.name || 'an existing customer'}${ex.customer_id ? ` (${ex.customer_id})` : ''} — nothing was created. Pick them from the customer list instead.` };
    }
    // CON-1 — this action is retired (nothing produces it any more), but
    // rows raised before the change can still be sitting in the queue.
    // Approving one used to leave a customer with no node in the network.
    // Stitch it here too, so the retired door cannot deposit a split-brain
    // on its way out. Fire-and-forget: the customer already exists, so a
    // node failure must not report the approval as failed.
    try {
      const contactsRepository = require('../repositories/contactsRepository');
      await contactsRepository.append({
        name: aj.name || '', phone: aj.phone || '', type: 'customer',
        address: aj.address || '', notes: aj.notes || '',
        customer_id: addRes.customer.customer_id, updated_by: approvedBy,
      });
    } catch (nodeErr) {
      logger.error(`add_customer: contacts node failed for ${aj.name}: ${nodeErr.message}`);
    }
    // BR-OPS C1 — pointer for the branch daily roll-up. Fire-and-forget;
    // swallows its own errors so a roll-up blip never fails a customer add.
    try {
      const branchOpsService = require('./branchOpsService');
      await branchOpsService.logPointer({
        kind: 'customer_registered', userId: item.user,
        ref_id: aj.name || '', subject: `Customer: ${aj.name || ''}`,
        notes: aj.category || '',
      });
    } catch (_) { /* swallowed in service; second guard for safety */ }
  } else if (aj.action === 'remove_customer' || aj.action === 'restore_customer') {
    // RMV-1 (owner, 16-Aug-2026) — removal is a STATUS FLIP, never a
    // deletion (§14). The bot has no row-delete primitive and must not
    // gain one: the Inventory sold rows recording what this customer was
    // supplied are history, and §12 forbids falsifying them.
    //
    // CON-1 made a customer exist in BOTH registers — the Customers row
    // and a bound Contacts node. So removal moves BOTH. Flipping one and
    // leaving the other re-opens the split-brain from the other side: a
    // person gone from the customer list but still live in the network,
    // or the reverse.
    const removing = aj.action === 'remove_customer';
    const customersRepo2 = require('../repositories/customersRepository');
    const contactsRepo2 = require('../repositories/contactsRepository');

    const all = await customersRepo2.getAll();
    const target = all.find((c) => c.customer_id === String(aj.customer_id || ''));
    if (!target) {
      return { ok: false, message: `Customer ${aj.customer_id || '(no id)'} no longer exists — nothing was changed.` };
    }
    const isInactive = String(target.status || 'Active').trim().toLowerCase() === 'inactive';
    // CUS-2 fail-loud: an approval must never report success for a no-op.
    if (removing && isInactive) {
      return { ok: false, message: `*${target.name}* was already removed — nothing was changed.` };
    }
    if (!removing && !isInactive) {
      return { ok: false, message: `*${target.name}* is already active — nothing was changed.` };
    }

    const stamp = new Date().toISOString().slice(0, 10);
    const reason = String(aj.reason || '').trim();
    // §14 keeps the STATUS cell as machinery. The why goes to the queue row
    // (permanent), the AuditLog, and a short dated stamp a human reading
    // the sheet can follow — no new column (CLAUDE.md rule 4).
    const noteStamp = removing
      ? `[removed ${stamp}${reason ? `: ${reason}` : ''}]`
      : `[restored ${stamp}${reason ? `: ${reason}` : ''}]`;
    const notes = [String(target.notes || '').trim(), noteStamp].filter(Boolean).join(' ');

    await customersRepo2.updateRow(target.customer_id, {
      status: removing ? 'inactive' : 'Active',
      notes,
    });

    // The bound node. Fire-and-forget: the register is already correct, so
    // a node failure must not report the approval as failed — but it must
    // be loud in the log, because the two registers are now out of step.
    let nodeMoved = false;
    try {
      const node = await contactsRepo2.findByCustomerId(target.customer_id);
      if (node) {
        await contactsRepo2.update(node.contact_id,
          { status: removing ? 'inactive' : 'active' }, approvedBy);
        nodeMoved = true;
      }
    } catch (nodeErr) {
      logger.error(`${aj.action}: contacts node not moved for ${target.name}: ${nodeErr.message}`);
    }

    await auditLogRepository.append(aj.action, {
      customer_id: target.customer_id, name: target.name,
      reason: reason || '(none given)', node_moved: nodeMoved,
      outstanding_at_action: target.outstanding_balance || 0,
    }, approvedBy);

    // NOT an early return: the shared tail marks the queue row approved and
    // writes the approval audit line. Returning here would leave the request
    // pending for ever — a live card that a second admin could execute again.
    customMessage = removing
      ? `🚪 *${target.name}* removed.\nThey no longer appear in customer pickers, search or the network. Every sale on record is untouched.${nodeMoved ? '' : '\n\n⚠️ Their network node was not found — the customer list is correct, the network may still show them.'}`
      : `↩️ *${target.name}* restored and active again.${nodeMoved ? '' : '\n\n⚠️ Their network node was not found — restore it from Contact Network if needed.'}`;
  } else if (aj.action === 'add_bank') {
    const bankEntry = require('../utils/bankEntry');
    // BANK-3 — normalise at the WRITE, so "OPAY — OPAY" can never enter the
    // list even from a request queued before the flow fix (or by any future
    // caller). Dedupe compares normalised too: "X — X" IS "X".
    const entry = bankEntry.normalize(aj.bank_name);
    if (!entry) return { ok: false, message: 'Bank name missing.' };
    // FIX-SETLIST — fresh strict read under the list's lock.
    const r = await withSettingsList('BANK_LIST', (all) => {
      const banks = (all.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);
      if (banks.some((b) => bankEntry.same(b, entry))) {
        return { refuse: { ok: false, message: `Bank "${entry}" already exists.` } };
      }
      banks.push(entry);
      return { value: banks.join(',') };
    });
    if (r.refuse) return r.refuse;
  } else if (aj.action === 'remove_bank') {
    // FIX-SETLIST — fresh strict read under the list's lock.
    const r = await withSettingsList('BANK_LIST', (all) => {
      let banks = (all.BANK_LIST || '').split(',').map((b) => b.trim()).filter(Boolean);
      const before = banks.length;
      banks = banks.filter((b) => b.toLowerCase() !== String(aj.bank_name || '').toLowerCase());
      if (banks.length === before) return { refuse: { ok: false, message: `Bank "${aj.bank_name}" not found.` } };
      return { value: banks.join(',') };
    });
    if (r.refuse) return r.refuse;
  } else if (aj.action === 'add_contact') {
    // CNET-2 (owner, 13-Aug-2026) — the approving admin ROUTES the contact.
    // aj.destination is persisted by the triage chips before approval:
    //   'customer' → CRM entity + a Contacts node bound to it (buyer node)
    //   'network'  → Contacts node + subordinate_of edge under aj.boss_contact_id
    //   'contact' / absent → phonebook only (pre-CNET-2 behaviour, and the
    //   safe default for a plain approve from any old or generic surface)
    const contactsRepository = require('../repositories/contactsRepository');
    // CON-1 (owner, 15-Aug-2026) — a plain Approve now HONOURS the kind
    // the requester picked. Before, every untriaged approval fell to the
    // phonebook, so a request explicitly raised as a CUSTOMER could be
    // approved and still not exist in the customer list — the exact
    // split-brain CNET-2 was built to end, arriving through the other
    // door. The chips remain the admin's override; this only changes
    // what silence means.
    const dest = aj.destination || (aj.type === 'customer' ? 'customer' : 'contact');
    // TRF-25 (decision 1) — raised from inside a transfer that carried on
    // while its customer waits here. The decision is written onto that
    // transfer by THIS approval: as a customer → the transfer takes the id;
    // filed as a contact or under the network → the transfer is marked "not
    // approved as a customer" and someone names another. The people on the
    // transfer are told once the request is closed (afterClosed).
    const forTransfer = !!aj.forTransfer;
    const transferService = forTransfer ? require('./transferService') : null;
    // What an EARLIER ✅ Approve of this request left behind: the id it minted
    // for the customer, and the customer itself when it got that far. Found
    // by that id, never by a name. A customer list that cannot be read
    // decides nothing: the request waits and the admin approves again.
    const earlier = forTransfer ? transferService.customerDecisionNote(aj) : null;
    let own = null;
    if (earlier) {
      try {
        own = await transferService.customerCreatedBy(aj);
      } catch (e) {
        return { ok: false, message: `Nothing was saved: the customer list could not be read right now (${e.message}). Approve again in a minute.` };
      }
    }
    // The customer exists already: this request can only be finished as a
    // customer. Filed as a contact (or under the network) it would tell the
    // transfer "not approved" about a customer who is on the list.
    if (own && dest !== 'customer') {
      // The routing chip saved "contact" on the request before it came here:
      // it is put back to customer, so a plain ✅ Approve finishes it too.
      try { await approvalQueueRepository.updateActionJSON(requestId, { destination: 'customer' }); } catch (_) { /* 🛒 Customer still finishes it */ }
      return { ok: false, message: `"${aj.name || own.name}" is already customer ${own.customer_id}: an earlier ✅ Approve of this request created them and could not finish. Tap ✅ Approve (or 🛒 Customer) to finish it. Nothing is created twice.` };
    }
    if (dest === 'customer') {
      const crmService = require('./crmService');
      // CRM-R1 — the prospect's provisional store: what the door recorded,
      // else the requester's single store on their Users row, else none
      // (→ ❔ Not placed yet until an admin places them).
      let stores = Array.isArray(aj.stores) ? aj.stores.filter(Boolean) : [];
      if (!stores.length && item && item.user) {
        try {
          const u = await require('../repositories/usersRepository').findByUserId(String(item.user));
          // WH-R1 — the requester's removed store is never stamped silently.
          if (u && Array.isArray(u.warehouses) && u.warehouses.length === 1
            && !require('./warehouseRegistry').isIn(await require('./warehouseRegistry').removedSet('lenient'), u.warehouses[0])) stores = [u.warehouses[0]];
        } catch (_) { stores = []; }
      }
      let customer = own;
      const adopted = !!own;
      if (!customer) {
        // TRF-25 — the id the customer WILL carry is minted first and written
        // in the first note, BEFORE the customer exists: if the note cannot
        // be written nothing is created and the admin approves again. An
        // earlier attempt's id is used again, so one request mints one id.
        const ownId = forTransfer ? ((earlier && earlier.customerId) || require('../utils/idGenerator').customer()) : '';
        if (forTransfer) await transferService.noteCustomerDeciding(requestId, approvedBy, ownId);
        const addRes = await crmService.addCustomer({
          name: aj.name, phone: aj.phone, address: aj.address, notes: aj.notes, stores,
          // CON-1 — the sub-categories the flow collected for a customer.
          // Absent on a request raised as any other kind, and crmService
          // applies its own defaults then.
          category: aj.category, credit_limit: aj.credit_limit,
          payment_terms: aj.payment_terms,
          ...(ownId ? { customer_id: ownId } : {}),
        });
        // CUS-2 fail-loud, same as add_customer: a collision must never
        // report success for a no-op. The request stays pending so the admin
        // can route it to 📒 Contact instead (or reject). A customer of the
        // same NAME is never taken for this request's own, whoever created
        // it and whenever: its own customer is the one with its own id.
        customer = addRes && addRes.status === 'created' ? addRes.customer : null;
        if (!customer) {
          const ex = (addRes && addRes.customer) || {};
          if (forTransfer) {
            // Nothing was created: the first note is taken off again.
            try { await approvalQueueRepository.updateActionJSON(requestId, { [transferService.CUSTOMER_OUTCOME]: null }); } catch (_) { /* the admin routes or rejects */ }
          }
          return { ok: false, message: `"${aj.name}" already exists as customer ${ex.name || ''}${ex.customer_id ? ` (${ex.customer_id})` : ''} — nothing was created. Choose 📒 Contact on the card, or reject.` };
        }
      }
      // The buyer's node in the network: once. An adopted customer may have
      // it already; a Contacts sheet that cannot be read is not "no node".
      const hasNode = adopted ? await contactsRepository.findByCustomerId(customer.customer_id) : null;
      if (!hasNode) {
        await contactsRepository.append({
          name: aj.name || '', phone: aj.phone || '', type: 'customer',
          address: aj.address || '', notes: aj.notes || '',
          customer_id: customer.customer_id, updated_by: approvedBy,
        });
      }
      customMessage = adopted
        ? `✅ ${aj.name} is customer ${customer.customer_id} — sale-assignable, and in the network as a buyer.`
        : `✅ ${aj.name} registered as a CUSTOMER (${customer.customer_id}) — sale-assignable, and in the network as a buyer.`;
      // IDR-4 — raised from a Pending user's card: bind their Telegram
      // account to the new customer entity. Best-effort, never un-approves.
      if (aj.pendingTelegramId) {
        const linked = await _linkPendingAccount(aj.pendingTelegramId,
          { type: 'customer', id: customer.customer_id, name: aj.name }, approvedBy);
        customMessage += linked ? ' Telegram account linked.'
          : ' ⚠️ Telegram link failed — link them from 👋 Pending Users.';
      }
      // TRF-25 — the second note, and the transfers that wait on this
      // customer take the id. A note that cannot be written stops the
      // approval here; the next ✅ Approve carries on from the customer it
      // finds by the id in the first note.
      if (forTransfer) {
        await transferService.applyCustomerDecision(requestId,
          { state: 'approved', customerId: customer.customer_id, name: customer.name || aj.name }, approvedBy);
      }
    } else if (dest === 'network' && aj.boss_contact_id) {
      // TRF-25 — not a customer: that is NOTED on the request before anything
      // is written here, so a note that cannot be written saves nothing. The
      // transfer that waits is marked only once this request is closed
      // (afterClosed): until then the admin may still approve it as a customer.
      if (forTransfer) await transferService.noteCustomerRefused(requestId, approvedBy);
      const created = await contactsRepository.append({
        name: aj.name || '', phone: aj.phone || '', type: aj.type || 'other',
        address: aj.address || '', notes: aj.notes || '', updated_by: approvedBy,
      });
      const contactLinksRepo = require('../repositories/contactLinksRepository');
      const link = await contactLinksRepo.append({
        from_contact_id: created.contact_id, to_contact_id: aj.boss_contact_id,
        relation: 'subordinate_of', notes: aj.notes || '', created_by: item.user,
      });
      customMessage = link.duplicate
        ? `ℹ️ ${aj.name} added to contacts — the link under ${aj.boss_name} already existed.`
        : `✅ ${aj.name} added to contacts and placed under ${aj.boss_name} in the network.`;
      if (aj.pendingTelegramId) {
        await _linkPendingAccount(aj.pendingTelegramId,
          { type: 'contact', id: created.contact_id, name: aj.name }, approvedBy);
      }
    } else {
      if (forTransfer) await transferService.noteCustomerRefused(requestId, approvedBy);
      const createdContact = await contactsRepository.append({
        name: aj.name || '', phone: aj.phone || '', type: aj.type || 'other',
        address: aj.address || '', notes: aj.notes || '', updated_by: approvedBy,
      });
      customMessage = `✅ ${aj.name} added to the contacts phonebook (${aj.type || 'other'}).`;
      // IDR-4 — the approving admin may route a pending-user request to the
      // phonebook via the chips; the account still gets bound, as a contact.
      if (aj.pendingTelegramId) {
        await _linkPendingAccount(aj.pendingTelegramId,
          { type: 'contact', id: (createdContact && createdContact.contact_id) || '', name: aj.name }, approvedBy);
      }
    }
    if (forTransfer) {
      // The people on the transfer are told once the request is closed, each
      // once (the closing step takes the right to tell in the same write that
      // settles the transfer, so a transfer somebody opened in between is not
      // told twice). The admin who decided is told too: they decided a
      // customer, and that line is how they learn that a transfer took the
      // decision (the approval's own reply says "Changes applied." and
      // nothing of this message). A refusal is also WRITTEN onto the transfer
      // only then.
      afterClosed = async () => {
        await require('./transferNotice').customerSettled(requestId, approvedBy);
      };
    }
  } else if (aj.action === 'receive_goods') {
    // EDB-3 — under the lock every container upload holds (see runSingleReceive).
    const out = await mutex.runExclusive('bulk_receive_goods',
      () => runSingleReceive({ aj, item, requestId, approvedBy }));
    if (!out || out.ok === false) return out;
    bundleReport = out.bundleReport;
  } else if (aj.action === 'bulk_receive_goods') {
    // PL-3c — the work is `runBulkReceive` (below `executeApprovedAction`),
    // and it runs under ONE lock for every bulk receive, whatever the
    // request: two requests for one container, approved a moment apart, used
    // to read the sheet before either had written and both wrote. The second
    // now waits for the first to finish and then sees what it wrote.
    const out = await mutex.runExclusive('bulk_receive_goods',
      () => runBulkReceive({ aj, item, requestId, approvedBy }));
    if (!out || out.ok === false) return out;
    bundleReport = out.bundleReport;
  } else if (aj.action === 'record_office_expense') {
    // BR-OPS C1 — flip the eager pending rows on BranchOpsLog to
    // approved. All inputs (items, branch, manager) were snapshotted
    // into the action JSON at submit time, so we don't need to re-read
    // any free-text after the approver tapped Approve.
    const branchOpsService = require('./branchOpsService');
    try {
      const res = await branchOpsService.applyExpenseBatch({ aj, approvedBy, requestId });
      if (!res.ok) return { ok: false, message: res.message || 'Could not apply expense batch.' };
      // SEC-P2 (H7): fall through to the footer (marks the queue row approved
      // + writes the approval_approved audit) instead of returning early.
      // CUR-1 §4.3 — side A keeps the kobo the cash book carries: the same
      // formatter as the requester card and the evening report (fmtNgn),
      // never a fixed 0-dp render that would round a batch total here alone.
      customMessage = `Approved ${res.count} item(s) for ${res.branch}: total ${branchOpsService.fmtNgn(res.total || 0)}.`;
    } catch (e) {
      logger.error(`record_office_expense apply failed: ${e.message}`);
      return { ok: false, message: e.message || 'Failed to apply expense batch.' };
    }
  } else if (aj.action === 'finalize_landed_cost') {
    // LANDED-COST C1 — write the container charges + seal the GRN row's
    // lc_* columns. All inputs (USD/yard, charges, FX) are snapshotted
    // in the action JSON at submit time so the math here matches the
    // approval card exactly.
    const landedCostService = require('./landedCostService');
    try {
      const result = await landedCostService.applyApproved({
        aj, approvedBy, requestId,
      });
      // SEC-P2 (H7): fall through to the footer (see record_office_expense).
      customMessage = `Landed cost finalized for ${result.grnId} at ${money.saleRate(result.allocation.ngnLandedPerYard, { fraction: 2 })}.`;
    } catch (e) {
      logger.error(`finalize_landed_cost apply failed: ${e.message}`);
      return { ok: false, message: e.message || 'Failed to finalize landed cost.' };
    }
  } else if (aj.action === 'add_warehouse') {
    // P2 — warehouse creation is dual-admin gated (see ALWAYS_APPROVAL_ACTIONS
    // in risk/evaluate). There is no central Warehouses sheet today —
    // warehouses are derived from distinct Inventory.Warehouse values — so the
    // act of "creating" a warehouse is really registering its name so the
    // greeting/picker can offer it. We store it in Settings under
    // WAREHOUSE_LIST as a CSV so all flows see it immediately.
    //
    // WH-C1: dedup against the MERGED list (Inventory-derived ∪
    // WAREHOUSE_LIST). The previous version checked only the settings
    // CSV, so a name that existed solely as Inventory rows could be
    // re-registered, leading to two effective entries for the same
    // physical warehouse. The bot UI submits canonicalised names, but
    // approval-queue items submitted before WH-C1 may not be
    // canonicalised — case-insensitive dedup catches both shapes.
    const name = String(aj.name || '').trim();
    if (!name) return { ok: false, message: 'Warehouse name is empty.' };
    // FIX-SETLIST — fresh strict read under the list's lock; an unreadable
    // Settings or stock sheet changes nothing.
    const r = await withSettingsList('WAREHOUSE_LIST', async (allS) => {
      const existing = (allS.WAREHOUSE_LIST || '').split(',').map((s) => s.trim()).filter(Boolean);
      let fromInv;
      try { fromInv = await inventoryRepository.getWarehouses(); } catch (e) {
        return { refuse: { ok: false, message: `Nothing was changed: the stock sheet could not be read to check the name (${(e && e.message) || 'unknown error'}). Tap ✅ Approve again in a minute.` } };
      }
      const mergedLower = new Set(
        [...(fromInv || []), ...existing].map((w) => (w || '').toLowerCase())
      );
      if (mergedLower.has(name.toLowerCase())) {
        return { refuse: { ok: false, message: `Warehouse "${name}" already exists.` } };
      }
      existing.push(name);
      return { value: existing.join(',') };
    });
    if (r.refuse) return r.refuse;
    // Note: adminFeed.notify needs a `bot` instance which isn't in
    // scope inside executeApprovedAction (called from approvalEvents).
    // The feed broadcast for `warehouse.added` should hang off the
    // approval-events handler if/when we want it. For now the
    // requester + approver both get direct messages via the existing
    // approval pipeline, which is sufficient signal.
  } else if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') {
    // WH-R1 (owner, 20-Dec-2026) — ONE Settings mark (WAREHOUSES_REMOVED); no
    // sheet row is deleted or rewritten. services/warehouseRemoval checks the
    // pair, runs the guard again and writes the mark; a run that finds the
    // mark already written closes the request and writes no mark again.
    const res = await removal.applyApproved({ requestId, aj, requestedBy: item.user, approvedBy, pending });
    if (!res.ok) return { ok: false, message: res.message };
    closingNote = res.note;
    afterApplyHint = removal.AFTER_APPLY_HINT;
    if (res.tell) {
      afterClosed = async () => {
        const approvalCards = require('./approvalCards');
        const adminNotice = require('./adminNotice');
        const bot = adminNotice.boundBot();
        await adminNotice.tell(require('./warehouseRemovalCards').noticeText(aj, {
          ref: approvalCards.shortRequestRef(requestId),
          askerName: await approvalCards.resolveUserLabel(item.user, bot),
          approverName: await approvalCards.resolveUserLabel(approvedBy, bot, { approver: true }),
        }), { except: [String(item.user), String(approvedBy)] });
      };
    }
  } else if (aj.action === 'release_backup') {
    // BKP-3 (owner, 19-Nov-2026: "make it available only through two
    // admins") — nothing on a sheet changes here. What the second admin
    // signs is the RELEASE of the backup files; approvalEvents builds and
    // sends them once this row is marked approved below. Refused unless two
    // DIFFERENT admins from Railway ADMIN_IDS stand behind it: the queue's
    // own self-approval guard lets a sole admin approve their own request,
    // and a backup never goes to one admin alone. offsiteBackup.run checks
    // the same pair again before it sends.
    // BKP-4 — and only while the switch in the Settings sheet is on, between
    // two admins NAMED there (an unreadable sheet reads as off).
    const pair = await require('./offsiteBackup').releaseAllowed({ requestedBy: item.user, approvedBy });
    if (!pair.ok) return { ok: false, message: pair.message };
    closingNote = '💾 The backup is being built now. The files go to the two admins who signed, and to nobody else.';
  } else if (aj.action === 'task_reminder_enable') {
    // TRM-1 — the second admin's signature is what arms a task's automatic
    // reminders (owner: "the last door of reminder will only go through it
    // once it gets approved through two admin gateways"). Everything else
    // about the task is untouched: this flips one flag, and the sweep is
    // what actually speaks.
    const tasksRepo = require('../repositories/tasksRepository');
    const taskId = String(aj.task_id || '').trim();
    if (!taskId) return { ok: false, message: 'task_reminder_enable: task_id missing.' };
    const task = await tasksRepo.getById(taskId);
    if (!task) return { ok: false, message: `task_reminder_enable: ${taskId} not found.` };
    if (task.auto_remind) {
      // Idempotent: a double-approve must not report a second arming.
      customMessage = `🔁 Reminders were already armed for "${task.title}".`;
    } else {
      const openStatuses = ['assigned', 'awaiting_timeline_ack', 'awaiting_incentive',
        'awaiting_final_ack', 'active', 'submitted'];
      if (!openStatuses.includes(task.status)) {
        return { ok: false, message: `task_reminder_enable: "${task.title}" is ${task.status} — nothing left to remind about.` };
      }
      await tasksRepo.updateFields(taskId, { auto_remind: '1' });
      try {
        await require('../repositories/taskEventsRepository').append({
          task_id: taskId, event_type: 'auto_remind_armed',
          from_status: task.status, to_status: task.status,
          actor_user_id: approvedBy, meta: { requested_by: item.user },
        });
      } catch (e) { logger.warn(`task_reminder_enable audit failed: ${e.message}`); }
      // NOTE (TRM-1, verified 27-Aug-2026): `customMessage` is NOT rendered
      // on the approve-success path — both callers in approvalEvents write
      // their own generic "approved. Changes applied." line. That is a
      // repo-wide gap, not this feature's, and closing it means editing
      // approvalEvents (owner sign-off required). So TRM-1 never depends on
      // it: the doer learns from the next sweep, the assigner from the
      // mirror line, and the task card itself says reminders are ON.
      customMessage = `🔁 Automatic reminders armed for "${task.title}" — ${aj.doer_name || 'the doer'} will be nudged until it is no longer their move, and you are copied on every nudge.`;
    }
  } else if (aj.action === 'set_design_category') {
    // DCAT-1 — dual-admin design-category mapping (ALWAYS_APPROVAL_ACTIONS).
    // Stamps the Inventory `design_category` column (W) on every row of the
    // design; setCategory() also force-refreshes the read snapshot so every
    // screen (carts, transfer cards, Check Stock, pickers) shows the new
    // label immediately.
    const designCategoriesRepo = require('../repositories/designCategoriesRepository');
    const design = String(aj.design || '').trim();
    const category = String(aj.category || '').trim();
    if (!design || !category) {
      return { ok: false, message: 'set_design_category: design and category are required.' };
    }
    try {
      const res = await designCategoriesRepo.setCategory({ design, category });
      customMessage = `Design ${res.design} is now labelled "${res.category}" (${res.rows} inventory rows stamped).`;
    } catch (e) {
      logger.error(`set_design_category apply failed: ${e.message}`);
      return { ok: false, message: e.message || 'Failed to set design category.' };
    }
  } else if (aj.action === 'add_user') {
    // USR-C3 — in-bot user onboarding. Validates one more time (someone
    // else might have added this Telegram ID since the request was
    // queued), appends to Users sheet, ensures the department exists,
    // marks any PendingUsers row as onboarded, and invalidates the auth
    // cache so the new person can use the bot immediately.
    const usersRepo = require('../repositories/usersRepository');
    const deptsRepo = require('../repositories/departmentsRepository');
    const auth = require('../middlewares/auth');

    const tgId = String(aj.telegram_id || '').trim();
    const name = String(aj.name || '').trim();
    const dept = String(aj.department || '').trim();
    const role = String(aj.role || 'employee').trim();
    const branch = String(aj.branch || '').trim();
    const warehouses = Array.isArray(aj.warehouses) ? aj.warehouses : [];
    // Manager scope: department(s) this user heads (Users column J). Only
    // meaningful for the 'manager' role.
    const manages = (role === 'manager' && Array.isArray(aj.manages)) ? aj.manages.filter(Boolean) : [];

    if (!tgId || !name || !dept || !role) {
      return { ok: false, message: 'add_user: missing one of telegram_id / name / department / role.' };
    }
    if (!['employee', 'manager', 'marketer', 'salesman'].includes(role)) {
      return { ok: false, message: `add_user: role "${role}" not allowed via this flow.` };
    }

    // Race-safe dedup: reject if an active user already exists.
    const dup = await usersRepo.findByUserId(tgId);
    if (dup && String(dup.status || 'active').trim().toLowerCase() === 'active') {
      return { ok: false, message: `Telegram ID ${tgId} is already an active user (${dup.name || dup.user_id}).` };
    }

    // Ensure the department exists; create empty-activities row if it doesn't.
    try {
      const existingDept = await deptsRepo.findByName(dept);
      if (!existingDept) {
        await deptsRepo.append({
          dept_id: `DEPT-${dept.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'NEW'}`,
          dept_name: dept,
          allowed_activities: '',
          created_at: new Date().toISOString(),
        });
        logger.info(`add_user: created dept "${dept}"`);
      }
    } catch (e) {
      logger.warn(`add_user: dept-ensure failed (${e.message}) — continuing with append`);
    }

    // Write the user row. If a row already exists for this id (inactive — an
    // active one was rejected above), REACTIVATE it in place so we never end
    // up with two rows mapping to one Telegram ID (which used to shadow each
    // other and break deactivate / role reads). History lives in AuditLog.
    if (dup) {
      await usersRepo.reactivate(tgId, { name, role, branch, departments: [dept], warehouses, manages });
    } else {
      await usersRepo.append({
        user_id: tgId,
        name,
        role,
        branch,
        access_level: 'branch_only',
        status: 'active',
        departments: [dept],
        warehouses,
        manages,
      });
    }

    // Mark any PendingUsers row as onboarded (best-effort).
    try {
      const pendingUserService = require('./pendingUserService');
      await pendingUserService.markOnboarded(tgId, item.user);
    } catch (e) {
      logger.warn(`add_user: markOnboarded failed: ${e.message}`);
    }

    // Invalidate the auth cache so the new user can be admitted on their
    // very next message without waiting for the 10s TTL.
    try { await auth.invalidate(); } catch (_) {}

    bundleReport = { telegramId: tgId, name, dept, role, warehouses };
  } else if (aj.action === 'promote_admin') {
    // USR-C3b — flip a target user's role to 'admin'. The approver gate
    // (super-admin) is enforced upstream in approvalEvents; here we
    // assume the request is already authorised.
    const usersRepo = require('../repositories/usersRepository');
    const auth = require('../middlewares/auth');
    const tgId = String(aj.telegram_id || '').trim();
    if (!tgId) return { ok: false, message: 'promote_admin: telegram_id missing.' };
    const target = await usersRepo.findByUserId(tgId);
    if (!target || String(target.status || 'active').trim().toLowerCase() !== 'active') {
      return { ok: false, message: `promote_admin: ${tgId} is not an active user.` };
    }
    if (String(target.role || '').toLowerCase() === 'admin') {
      return { ok: false, message: `promote_admin: ${tgId} is already an admin.` };
    }
    await usersRepo.updateRole(tgId, 'admin');
    try { await auth.invalidate(); } catch (_) {}
    bundleReport = { telegramId: tgId, name: target.name || tgId, fromRole: target.role || 'employee', toRole: 'admin' };
  } else if (aj.action === 'deactivate_user') {
    // USR-C4 — flip status=inactive. Row + history preserved; bot access
    // revoked on the next auth refresh (or immediately via invalidate()).
    const usersRepo = require('../repositories/usersRepository');
    const auth = require('../middlewares/auth');
    const tgId = String(aj.telegram_id || '').trim();
    if (!tgId) return { ok: false, message: 'deactivate_user: telegram_id missing.' };
    const target = await usersRepo.findByUserId(tgId);
    if (!target) return { ok: false, message: `deactivate_user: ${tgId} not found.` };
    if (String(target.status || 'active').trim().toLowerCase() !== 'active') {
      return { ok: false, message: `deactivate_user: ${tgId} is already ${target.status}.` };
    }
    // RMV-1 (owner, 16-Aug-2026) — two guards the analysis found missing.
    // The picker deliberately offers admins and the executor checked only
    // "not found" / "already inactive", so nothing stopped an admin from
    // removing themselves, or the business from being left with none.
    if (tgId === String(item.user || '').trim()) {
      return { ok: false, message: 'You cannot remove yourself. Ask another admin to raise it.' };
    }
    const isAdminRow = String(target.role || '').trim().toLowerCase() === 'admin';
    if (isAdminRow) {
      const remaining = (await usersRepo.getAll()).filter((u) =>
        String(u.user_id || '') !== tgId
        && String(u.role || '').trim().toLowerCase() === 'admin'
        && String(u.status || 'active').trim().toLowerCase() === 'active');
      // Env-held admins (config.access.adminIds) are not in the sheet at
      // all and cannot be removed by this action, so they count as cover.
      const envAdmins = (config.access.adminIds || []).map(String).filter((id) => id !== tgId);
      if (!remaining.length && !envAdmins.length) {
        return { ok: false, message: `Refusing: *${target.name || tgId}* is the last active admin. Promote someone else first.` };
      }
    }
    await usersRepo.updateStatus(tgId, 'inactive');
    try { await auth.invalidate(); } catch (_) {}
    bundleReport = { telegramId: tgId, name: target.name || tgId, fromStatus: 'active', toStatus: 'inactive' };
  } else if (aj.action === 'rename_warehouse') {
    // P2 — dual-admin gated. Renames touch every Inventory row that
    // references the old warehouse name. Cap at a sane batch size to keep
    // Sheets API happy; very large renames should be done out-of-band.
    const oldName = String(aj.oldName || '').trim();
    const newName = String(aj.newName || '').trim();
    if (!oldName || !newName) return { ok: false, message: 'Old/new warehouse names required.' };
    // FIX-SETLIST — Settings must be readable BEFORE any stock row is renamed.
    try { await require('../repositories/settingsRepository').getAllFresh(); } catch (e) {
      return { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${(e && e.message) || 'unknown error'}). Tap ✅ Approve again in a minute.` };
    }
    // STK-E1 — through the repository like every other Inventory write;
    // this executor was the ONE raw column-I writer outside it.
    const renamed = await stockEngine.renameWarehouse(oldName, newName,
      { event: 'rename', approvalId: requestId, adminId: approvedBy });
    if (!renamed) return { ok: false, message: `No inventory rows reference "${oldName}".` };
    // Mirror the rename into the WAREHOUSE_LIST setting if present.
    // FIX-SETLIST — fresh strict read under the list's lock.
    try {
      await withSettingsList('WAREHOUSE_LIST', (allS) => {
        const existing = (allS.WAREHOUSE_LIST || '').split(',').map((s) => s.trim()).filter(Boolean);
        const idx = existing.findIndex((w) => w.toLowerCase() === oldName.toLowerCase());
        if (idx < 0) return null;
        existing[idx] = newName;
        return { value: existing.join(',') };
      });
    } catch (_) {}
    bundleReport = { renamed, from: oldName, to: newName };
  } else if (aj.action === 'transfer_than' || aj.action === 'transfer_package' || aj.action === 'transfer_batch') {
    // TRF-5 — legacy instant transfers retired: every entry point now
    // redirects to the staged Transfer Stock flow (dispatcher logs bales,
    // receiver confirms, photos attach). Refuse stale pending rows too, so
    // approving one can never teleport stock the unaccountable way.
    return { ok: false, message: 'Legacy instant transfers are retired — use 🚚 Transfer Stock (dispatcher + receiver confirmation) instead.' };
  } else if (aj.action === 'sale_bundle') {
    const byDesign = {};
    let totalYards = 0, totalThans = 0;
    // Fix B — track every item that silently fails to apply so the caller
    // (approvalEvents) can surface it back to the admin AND the requester.
    const appliedPkgs = new Set();
    const failedItems = [];
    // QTA-1 — ONE batched write for every item (was: per item, one row
    // write + one movement append + one price stamp + a full re-read; a
    // 20-item sale crossed Google's 60 writes/min and was refused halfway).
    // TRF-INT4 — each item sells only in the warehouse the flow picked it
    // from (per-item, falling back to the bundle's). Pre-TRF-INT4 pending
    // bundles carry neither → legacy unscoped match.
    const items = (aj.items || []).map((si) => ({ ...si, warehouse: si.warehouse || aj.warehouse }));
    // The negotiated rate stamps the sold rows and the rest of each touched
    // bale (updatePrice's old contract); a row with no design gets no stamp.
    const rateFor = enrichment?.ratePerUnitByDesign
      ? (r) => (r && r.design ? getPricePerYard(enrichment, r.design) : 0)
      : null;
    // QTA-2 (owner, 27-Sep-2026: "it should revert and restart for complete
    // sale") — a sale whose earlier run flipped some thans and died before
    // the books. Those rows are THIS sale's own (sold on its date to its
    // customer under any registered spelling). They are put back to
    // available — one write, BaleMovements kind `restart` — and the whole
    // request is then sold afresh by the one batched write below, so the
    // sale is one clean pass: every row at today's rate, the books written
    // once. Decided in order, every read fail-CLOSED (a record that cannot
    // be read writes nothing):
    //   1. the request's own SALE books exist (Transactions row, a ledger
    //      debit `<id>-<design>`, its invoice) → the earlier run reached the
    //      books: nothing is put back or sold; the request closes and only
    //      the missing book rows are written, keyed to the request;
    //   2. rows of its items sold on its date to someone else that no
    //      request explains (the customer was changed on a re-run) → refused;
    //   3. a row another PENDING sale of the same customer/day covers →
    //      blocked until that request is decided;
    //   4. a row an APPROVED one (or a REJECTED one that booked it) covers →
    //      that sale's: left sold, the item refused as a duplicate;
    //   5. every other own row is put back, then everything is sold afresh.
    const saleRestart = require('./saleRestart');
    const shortRef = (id) => `R-${String(id || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4)}`;
    const shape = (it, reason) => (it.type === 'than'
      ? { packageNo: it.packageNo, thanNo: it.thanNo, type: 'than', reason }
      : (it.type === 'package'
        ? { packageNo: it.packageNo, type: 'package', reason }
        : { packageNo: it.packageNo, thanNo: it.thanNo, type: it.type || 'unknown', reason }));
    const reqAj = { ...aj, items };
    const inv = await inventoryRepository.getAll(true);
    // The customer's spellings (canonical + aliases). A failed Customers read
    // falls back to the name as typed for this first look; if the request
    // turns out to have rows of its own, the read is required (step below).
    let names; let namesErr = null;
    try { names = await saleRestart.spellingsOf(aj.customer); } catch (e) { namesErr = e; names = saleRestart.nameSet([aj.customer]); }
    const own = saleRestart.ownRowsByItem(reqAj, inv, names);
    const foreign = saleRestart.foreignSameDayRows(reqAj, inv, names);
    let plan = null;
    let booked = null;
    const theirs = new Map(); // row → the other sale that sold it
    const claimed = new Map(); // row → another sale on the books that names it as well
    let bookedThans = 0;
    let since = () => true; // was this row written after the first run began?
    let byRun = () => false; // was it that run that wrote it last?
    let restarted = null;
    let skipPayment = false;
    // A sale can be on the books although none of its goods is sold to its
    // customer today: they came back since, and may be sold to somebody else. A
    // run that got there saved the rates it charged, or at the least wrote the
    // rows of its goods after the request was raised.
    const { instantOf, SALE_RUN_WINDOW_MS } = require('./baleRenumber')._internals;
    const ranBefore = !!require('./chargedRate').chargedWith(aj)
      || items.some((it) => saleRestart.itemRows(it, reqAj, inv).some((r) => instantOf(r.updatedAt) > instantOf(item.createdAt)));
    if (own.length || foreign.length || ranBefore) {
      const ownThans = own.reduce((n, x) => n + x.rows.length, 0);
      const where = own.length
        ? `${ownThans} than(s) of ${own.length} item(s) are already sold to ${aj.customer} on ${aj.salesDate} by an earlier run of this request`
        : (foreign.length ? `${foreign.length} than(s) of this request are already sold on ${aj.salesDate}` : 'its goods were written since this request was raised');
      let resolved; let books;
      try {
        if (namesErr && own.length) throw namesErr;
        resolved = await approvalQueueRepository.getResolved();
        books = own.length || ranBefore ? await saleRestart.readBooks() : { forRequest: () => ({ sale: false, ledgerPay: [] }), hasSaleBooks: () => false };
      } catch (e) {
        return {
          ok: false,
          message: `${where}, and the records needed to finish it safely could not be read (${e.message}). Nothing was changed — try again in a minute.`,
        };
      }
      const mine = books.forRequest(requestId);
      skipPayment = mine.ledgerPay.length > 0;
      const planned = saleRestart.planRestart({ aj: reqAj, requestId, own, foreign, resolved, pending, names, hasSaleBooks: books.hasSaleBooks });
      if (mine.sale && (own.length || !planned.stranded.length)) {
        booked = mine;
        // Another sale of this customer and day can have sold goods this
        // request names as well. They are on that sale's books, not on this
        // one's. It only names them when no more goods are here than this run
        // sold (its own Transactions row) and none of the request's is missing,
        // or when fewer than that would be left without them.
        bookedThans = parseInt(String((mine.transactions[0] || {}).before || ''), 10) || 0;
        const others = saleRestart.planRestart({ aj: reqAj, requestId, own, foreign: [], resolved, pending: pending.filter((r) => books.hasSaleBooks(r.requestId)), names, hasSaleBooks: books.hasSaleBooks });
        for (const d of [...others.duplicates, ...others.blockedBy]) claimed.set(d.row.rowIndex, d.otherRequestId);
        // That run wrote its goods in one go, then its books. Goods it did not
        // take, because they were sold or on the road by then, were last
        // written before that: they are not missing, they were never part of it.
        const books1st = Math.min(...[...mine.transactions.map((t) => t.timestamp), ...mine.ledgerSale.map((e) => e.created_at), mine.invoice && mine.invoice.createdAt]
          .map(instantOf).filter(Number.isFinite));
        const itsGoods = own.flatMap((x) => x.rows).filter((r) => !claimed.has(r.rowIndex)).map((r) => instantOf(r.updatedAt)).filter((t) => t <= books1st);
        const began = itsGoods.length ? Math.min(...itsGoods) : books1st - SALE_RUN_WINDOW_MS;
        if (Number.isFinite(began)) {
          since = (r) => !(instantOf(r.updatedAt) < began);
          byRun = (r) => instantOf(r.updatedAt) >= began && instantOf(r.updatedAt) <= books1st;
        }
        const here = new Set(own.flatMap((x) => x.rows).map((r) => r.rowIndex));
        const missing = items.some((it) => saleRestart.itemRows(it, reqAj, inv).some((r) => !here.has(r.rowIndex) && since(r)));
        if (!bookedThans || ownThans > bookedThans ? ownThans - claimed.size >= bookedThans : missing) claimed.forEach((other, row) => theirs.set(row, other));
      } else {
        plan = planned;
        if (plan.stranded.length) {
          const r = plan.stranded[0];
          const who = [...new Set(plan.stranded.map((x) => x.soldTo))].join(', ');
          return {
            ok: false,
            message: `${plan.stranded.length} than(s) of this request (bale ${r.packageNo}${r.thanNo ? `/${r.thanNo}` : ''}…) are sold on ${aj.salesDate} to ${who}, not to ${aj.customer}, and no other request explains them — an earlier run of this request probably sold them before the customer was changed. `
              + `If so, set the customer back to ${who} and approve again; otherwise Reject this request. Nothing was changed.`,
          };
        }
        if (plan.blockedBy.length) {
          const b = plan.blockedBy[0];
          const bale = `${b.row.packageNo}${b.row.thanNo ? `/${b.row.thanNo}` : ''}`;
          const other = shortRef(b.otherRequestId);
          return {
            ok: false,
            message: b.otherBooked
              ? `${where}, and another PENDING request, ${other}, already carries this sale's books (it covers bale ${bale}). Approve ${other} first — it closes without selling anything again — then Reject this one. Nothing was changed.`
              : `${where}, and another PENDING sale request, ${other}, for the same customer and day covers the same thans (bale ${bale}). If the two are twins, Reject one of them and Approve the other; if ${other} is a different sale, decide it first. Nothing was changed.`,
          };
        }
        if (plan.revert.length) {
          const undone = await stockEngine.restartSaleRows(plan.revert, { ref: aj.customer || '', user: item.user },
            { event: 'correction', approvalId: requestId, adminId: approvedBy });
          restarted = { thans: undone.restored.length, items: plan.items.filter((x) => x.revert.length).length, skipped: undone.skipped.length };
          backTo.push(...undone.restored.map((r) => r.warehouse));
          backRows = [...(backRows || []), ...undone.restored];
          try {
            await auditLogRepository.append('sale_bundle_restarted', {
              requestId, customer: aj.customer || '', salesDate: aj.salesDate || '',
              restoredThans: undone.restored.length,
              skipped: undone.skipped.map((x) => ({ packageNo: x.row.packageNo, thanNo: x.row.thanNo, reason: x.reason })),
              duplicates: plan.duplicates.map((d) => ({ packageNo: d.row.packageNo, thanNo: d.row.thanNo, otherRequestId: d.otherRequestId })),
              items: plan.items.filter((x) => x.revert.length).map((x) => ({ packageNo: x.item.packageNo, thanNo: x.item.thanNo, type: x.item.type, thans: x.revert.length })),
            }, approvedBy);
          } catch (_) {}
        }
      }
    }
    const count = (rows, packageNo) => {
      totalThans += rows.length;
      const y = rows.reduce((sum, t) => sum + (t.yards || 0), 0);
      totalYards += y;
      appliedPkgs.add(packageNo);
      const design = rows[0]?.design || '';
      if (design) byDesign[design] = (byDesign[design] || 0) + y;
    };
    if (booked) {
      // The earlier run reached the books. Its own rows are the sale as
      // booked; anything else in the request was never part of it. Nothing
      // is put back or sold. A book row that run never wrote is written now,
      // keyed to the request (so the next look finds it) and at the rates
      // that run booked with when the row carries them — the request closes
      // complete; nothing is ever written twice and nothing is left for hand
      // posting except a payment the bot cannot prove was never recorded.
      saleAlreadyBooked = true;
      const ran = own.map((x) => ({ item: x.item, rows: x.rows.filter((r) => !theirs.has(r.rowIndex)) })).filter((x) => x.rows.length);
      for (const x of ran) count(x.rows, x.item.packageNo);
      for (const it of items) {
        if (ran.some((x) => x.item === it)) continue;
        const dup = own.find((x) => x.item === it);
        failedItems.push(shape(it, dup
          ? `already sold to ${aj.customer} on ${aj.salesDate} under request ${shortRef(theirs.get(dup.rows[0].rowIndex))} — a duplicate, not sold again`
          : `not sold to ${aj.customer} now: it came back since, or was never part of the sale booked under this request`));
      }
      // The goods it sold, by the design they carry today; '?' for one that is
      // not found any more and does not name its own.
      const here = new Set(ran.flatMap((x) => x.rows).map((r) => r.rowIndex));
      const designs = new Set(items.flatMap((it) => {
        const rows = saleRestart.itemRows(it, reqAj, inv);
        return rows.length ? rows.filter((r) => here.has(r.rowIndex) || since(r)).map((r) => r.design) : [it.design || '?'];
      }));
      const debited = new Map(booked.ledgerSale.map((e) => [String(e.txn_id).slice(requestId.length + 1), Number((/^Sale: ([\d.]+) yds/.exec(e.narration) || [])[1])]));
      // The rates that run charged: as its ledger entries have them, as saved on
      // the request, else (or for a design corrected since) as it stamped them
      // on the rows it sold, or wrote the one of its only design on its
      // Transactions row; the ones typed now where none of these says. Never
      // the stamp of a row another sale names, unless this one wrote it, nor the
      // door's placeholder (a rate of 0), which debited the missing book rows at nothing.
      const saved = require('./chargedRate').chargedWith(aj);
      const charging = saved || enrichment;
      const onRowRate = enrichment && Object.keys(enrichment.ratePerUnitByDesign || {}).length === 1 && booked.transactions.length ? Number(booked.transactions[0].pricePerYard) || 0 : 0;
      const stamped = {};
      for (const design of charging ? new Set([...Object.keys(byDesign), ...designs]) : []) {
        if (saved && Object.keys(saved.ratePerUnitByDesign).some((k) => k.trim() === design.trim())) continue;
        const on = new Set(ran.flatMap((x) => x.rows).filter((r) => r.design === design && (!claimed.has(r.rowIndex) || byRun(r))).map((r) => Number(r.pricePerYard) || 0));
        if (!on.size && onRowRate) on.add(onRowRate);
        const priced = saved ? Object.values(saved.ratePerUnitByDesign).every((v) => Number(v) > 0) : getPricePerYard(enrichment, design) > 0;
        if (on.size === 1 && !on.has(0) && priced) [stamped[design]] = on;
      }
      const onLedger = Object.fromEntries(booked.ledgerSale.map((e) => [String(e.txn_id).slice(requestId.length + 1), e]).filter(([design, e]) => design !== 'sale' && e.debit > 0 && debited.get(design) > 0)
        .map(([design, e]) => [design, Math.round((e.debit / debited.get(design)) * 100) / 100]));
      const bookEnrich = charging ? { ...charging, ratePerUnitByDesign: { ...charging.ratePerUnitByDesign, ...stamped, ...onLedger } } : aj.enrichment;
      // Its yards by design: those on the ledger, each as its entry says, and
      // those still owed to it — what its Transactions row holds more, whatever
      // is sold today: goods came back since, or their design was corrected. Of
      // which design is told by the rows found, or when only one is left that the
      // request names; else nothing is guessed. (Its invoice is no measure: that
      // of a partly applied sale bills everything asked for.)
      const near = (a, b, by = 0.01) => Math.abs(a - b) < by;
      const sum = (map) => [...map.values()].reduce((a, b) => a + b, 0);
      const owed = new Map(debited.has('sale') ? [] : (Object.keys(byDesign).length ? Object.entries(byDesign) : [['', totalYards]])
        .filter(([design, yards]) => yards > 0 && !debited.has(design || 'sale')));
      let onRow = booked.transactions.length ? booked.transactions[0].qty : 0;
      const shown = (String(onRow).split('.')[1] || '').length; // the sheet can show the figure rounded: 91 for 90.5
      if (totalThans === bookedThans && Number(totalYards.toFixed(shown)) === onRow) onRow = totalYards;
      const rest = onRow - sum(debited);
      const rounding = Math.max(0.01, 0.51 / 10 ** shown); // a rest below that is the rounding, not goods
      const named = [...designs].filter((design) => !debited.has(design));
      // A debited design none of its goods carries any more was corrected: what
      // it is called now reads as not debited, and its yards can make up the sum.
      const corrected = !designs.has('?') && [...debited.keys()].some((design) => design !== 'sale' && !designs.has(design));
      let unsure = false;
      if (onRow > 0 && (!near(rest, sum(owed), rounding) || (corrected && owed.size))) {
        owed.clear();
        if (rest >= rounding && named.length === 1 && named[0] !== '?') owed.set(named[0], rest);
        else unsure = !(rest < rounding);
      } else if (!(onRow > 0) && named.length) {
        // No row says what was sold: its goods do, while all of them are as it left them.
        unsure = items.map((it) => saleRestart.itemRows(it, reqAj, inv)).some((rows) => !rows.length || rows.some((r) => !here.has(r.rowIndex) && since(r)))
          || [...debited].some(([design, yards]) => !near(yards, design === 'sale' ? totalYards : byDesign[design] || 0));
        if (unsure) owed.clear();
      }
      // A design no list prices, beside others that carry different rates: the first one's is not its own.
      const rateList = Object.entries((bookEnrich && bookEnrich.ratePerUnitByDesign) || {});
      if (new Set(rateList.map(([, v]) => Number(v) || 0)).size > 1 && [...owed.keys()].some((design) => design && !rateList.some(([k]) => k.trim() === design.trim()))) {
        owed.clear();
        unsure = true;
      }
      if (unsure) {
        await recordErpFailure('sale ledger and invoice (bundle)', new Error(onRow > 0
          ? `not written — this request sold ${onRow} yds by its own Transactions row, they are not all on the ledger, and of which design or at which rate the missing ones are cannot be told. `
            + `Compare ${aj.customer}'s statement with that row and post what is missing`
          : `not written — this request has no Transactions row and its goods have changed since, so what is missing on the ledger cannot be told. Compare ${aj.customer}'s statement with this request and post what is missing`));
      }
      // A rate typed now that is not the one its first run charged is not used: whoever typed it is told.
      const rateText = (r) => money.saleRate(r, { fraction: Number.isInteger(r) ? 0 : 2 });
      const notUsed = Object.entries((!unsure && enrichment && enrichment.ratePerUnitByDesign) || {})
        .map(([design, typed]) => [design.trim(), getPricePerYard(bookEnrich, design), Number(typed) || 0])
        .filter(([design, charged, typed]) => (owed.has(design) || debited.has(design)) && typed > 0 && charged !== typed);
      if (notUsed.length) {
        await require('./adminNotice').tell(`ℹ️ ${shortRef(requestId)} keeps the rates of its first Approve: ${notUsed.map(([design, charged, typed]) => `${design} at ${rateText(charged)}, not the ${rateText(typed)} typed now`).join(' · ')}. `
          + 'To charge another rate, ↩️ Revert this sale and sell again.', { only: [approvedBy] });
      }
      const wrote = [];
      if (!booked.transactions.length && !unsure) { // a row with a guessed figure would be the measure of the next look
        try {
          await transactionsRepository.append({
            user: item.user, action: 'sale_bundle', design: '', color: '',
            qty: sum(debited) + sum(owed) || totalYards, before: `${totalThans} thans`, after: 'sold', status: 'approved',
            salesDate: aj.salesDate || '', customerName: aj.customer || '',
            salesPerson: aj.salesPerson || '', paymentMode: bookEnrich?.paymentMode || aj.paymentMode || '',
            saleRefId: requestId, pricePerYard: (bookEnrich ? (Object.values(bookEnrich.ratePerUnitByDesign || {})[0] || '') : ''), amountPaid: bookEnrich?.amountPaid ?? '',
            customerId: aj.customerId || '',
          });
          wrote.push('Transactions row');
        } catch (e) { await recordErpFailure('Transactions row (bundle)', e); }
      }
      for (const [design, yards] of owed) {
        const txnId = `${requestId}-${design || 'sale'}`;
        const pricePerYard = getPricePerYard(bookEnrich, design);
        try {
          await erpEmitAsync('sale', { type: 'sale_bundle', customer: aj.customer, customerId: aj.customerId || '', yards, pricePerYard, design: design || undefined, shade: '', userId: item.user, txnId, paymentMode: bookEnrich?.paymentMode ?? '', amountPaid: bookEnrich?.amountPaid ?? 0 });
          wrote.push(`ledger debit ${design || 'sale'}`);
        } catch (e) { await recordErpFailure(`sale ledger (bundle${design ? ` ${design}` : ''})`, e); }
      }
      if (booked.invoice) {
        bookedInvoice = booked.invoice; // delivered again: the earlier run never got to
      } else if (!unsure) {
        try {
          const invoiceService = require('./invoiceService');
          bookedInvoice = await invoiceService.createForSale({
            item: { ...item, actionJSON: { ...aj, yardsByDesign: debited.has('sale') || owed.has('') ? { ...byDesign } : Object.fromEntries([...debited, ...owed]) } }, enrichment: bookEnrich, approvedBy,
          });
          wrote.push('invoice');
        } catch (e) { await recordErpFailure('invoice issue', e); }
      }
      if (enrichment?.amountPaid > 0 && !skipPayment) {
        await recordErpFailure('payment record (bundle)',
          new Error(`not recorded — this request was already booked by an earlier run, which may have recorded the payment under an older reference. Check ${aj.customer}'s statement and record the ${money.sale(enrichment.amountPaid)} via 💰 only if it is missing`));
      }
      bundleReport = {
        requestedItems: items.length,
        appliedPkgCount: appliedPkgs.size,
        appliedThans: totalThans,
        appliedYards: totalYards,
        failedItems,
        alreadyBooked: { transactions: booked.transactions.length, ledger: booked.ledgerSale.length, invoice: Boolean(booked.invoice), wrote },
      };
      try {
        await auditLogRepository.append('sale_bundle_already_booked', { requestId, ...bundleReport.alreadyBooked, ownThans: totalThans }, approvedBy);
      } catch (_) {}
    } else {
      const sold = await stockEngine.sellItems(items, aj.customer, aj.salesDate,
        rateFor ? { rateFor } : {}, { event: 'sale', approvalId: requestId, adminId: approvedBy });
      for (const f of sold.failed) {
        const it = f.item || {};
        const entry = plan && plan.items.find((x) => x.item === it);
        const reason = entry && entry.duplicate.length && !entry.revert.length
          ? `already sold to ${aj.customer} on ${aj.salesDate} under request ${shortRef(entry.duplicate[0].otherRequestId)} — a duplicate, not sold again`
          : (entry && entry.revert.length && restarted
            ? `put back by the restart, then not available to sell again (another request or transfer took it in between) — check bale ${it.packageNo}`
            : f.reason);
        failedItems.push(shape(it, reason));
      }
      for (const a of sold.applied) count(a.rows, a.item.packageNo);
      // An item is debited at the design of its first row (count above).
      chargedOnRows = sold.applied.length > 0 && sold.applied.every(({ rows }) => {
        const rate = rows[0].design ? getPricePerYard(enrichment, rows[0].design) : 0;
        return rate > 0 && rows.every((t) => Number(t.pricePerYard) === rate);
      });
      // CUS-3 — the stores this sale shipped from join the customer's cell;
      // the first sale is stamped once. Best-effort, after the stock write.
      if (sold.applied.length) {
        await require('./customerScope').noteSale({
          name: aj.customer, soldDate: aj.salesDate,
          stores: sold.applied.map((a) => (a.item && a.item.warehouse) || aj.warehouse).filter(Boolean),
        });
      }
      // APF-1 (owner report, 08-Aug-2026): when NOTHING flipped, this must
      // not fall through to the money footer — it used to post the payment,
      // issue a fresh invoice and append a qty-0 Transactions row for a sale
      // that sold nothing (reachable via a duplicate request, or when
      // re-approving an executed-but-unresolved row). Refuse instead; the
      // admin gets the safe Mark-as-done / Reject choice upstream, with
      // every item's reason (a duplicate names the request that has it).
      if (items.length && failedItems.length === items.length) {
        const lines = failedItems.map((f) => `• Bale ${f.packageNo}${f.thanNo ? ` Than ${f.thanNo}` : ''}: ${f.reason}`).join('\n');
        if (restarted && restarted.thans) {
          // The put-back landed but nothing re-sold: the rows are AVAILABLE
          // now, nothing is booked, the request stays pending — never the
          // "already sold, Mark as done" card, which would close it unbooked.
          return {
            ok: false,
            message: `the ${restarted.thans} than(s) of this request's earlier run were put back (they are available again) but the sale could not take them:\n${lines}\nNothing was booked and the request is still pending — check the bales, then Approve again.`,
          };
        }
        return {
          ok: false, allItemsFailed: true,
          message: `no item could be applied — every bale/than in this request is already sold or not found:\n${lines}`,
        };
      }
      // Restarted, a whole bale can be sold but for thans its first run had sold
      // and that are left to another request now: those are named one by one,
      // they are on no book of this sale. (On a first run the rest of a bale is
      // sold whole every day after one than of it: that is no news.)
      const refused = new Set(sold.failed.map((f) => f.item));
      for (const { row, otherRequestId } of restarted ? plan.items.filter((x) => !refused.has(x.item)).flatMap((x) => x.duplicate) : []) {
        failedItems.push(shape({ type: 'than', packageNo: row.packageNo, thanNo: row.thanNo },
          `already sold to ${aj.customer} on ${aj.salesDate} under request ${shortRef(otherRequestId)} — a duplicate, not sold again`));
      }
      bundleReport = {
        requestedItems: items.length,
        appliedPkgCount: appliedPkgs.size,
        appliedThans: totalThans,
        appliedYards: totalYards,
        failedItems,
        // QTA-2 — what the restart put back before this pass sold it afresh.
        restartedThans: restarted ? restarted.thans : 0,
        restartedItems: restarted ? restarted.items : 0,
        duplicateRows: plan ? plan.duplicates.length : 0,
      };
      if (failedItems.length) {
        try {
          await auditLogRepository.append('sale_bundle_partial', { requestId, failedItems }, approvedBy);
        } catch (_) {}
      }
      const firstPrice = enrichment ? (Object.values(enrichment.ratePerUnitByDesign || {})[0] || 0) : 0;
      // QTA-1 — the goods are already flipped; a refused write here must not
      // throw the executor away and leave the request pending (a re-approve
      // would refuse — every item sold — and Mark-as-done posts nothing). The
      // failure is collected as an H6 book failure and shown as BOOKS NOT UPDATED.
      try {
        await transactionsRepository.append({
          user: item.user, action: 'sale_bundle', design: '', color: '',
          qty: totalYards, before: `${totalThans} thans`, after: 'sold', status: 'approved',
          salesDate: aj.salesDate || '', customerName: aj.customer || '',
          salesPerson: aj.salesPerson || '', paymentMode: enrichment?.paymentMode || aj.paymentMode || '',
          saleRefId: requestId, pricePerYard: firstPrice || '', amountPaid: enrichment?.amountPaid ?? '',
          customerId: aj.customerId || '',
        });
      } catch (e) { await recordErpFailure('Transactions row (bundle)', e); }
      // Post sale to ledger so customer has DR (receivable) = yards * rate; outstanding = previous + this sale - payments
      const designsToEmit = Object.keys(byDesign).length ? Object.entries(byDesign) : [['', totalYards]];
      for (const [design, yards] of designsToEmit) {
        if (!yards || yards <= 0) continue;
        const pricePerYard = getPricePerYard(enrichment, design);
        const payload = { type: 'sale_bundle', customer: aj.customer, customerId: aj.customerId || '', yards, pricePerYard, design: design || undefined, shade: '', userId: item.user, txnId: `${requestId}-${design || 'sale'}`, paymentMode: enrichment?.paymentMode ?? '', amountPaid: enrichment?.amountPaid ?? 0 };
        try {
          await erpEmitAsync('sale', payload);
        } catch (e) { await recordErpFailure(`sale ledger (bundle${design ? ` ${design}` : ''})`, e); }
      }
      if (enrichment?.amountPaid > 0 && !skipPayment) {
        try {
          const crmService = require('./crmService');
          // QTA-2 — keyed to the request so a restart can see it was recorded.
          await crmService.recordPayment({ customer: aj.customer, amount: enrichment.amountPaid, method: enrichment.paymentMode || 'Cash', userId: approvedBy, txnId: `${requestId}-PAY` });
        } catch (e) { await recordErpFailure('payment record (bundle)', e); }
      }
    }
  } else if (aj.action === 'supply_request') {
    // Intimation only — no inventory changes. Approval + assignment handled in approvalEvents.
  } else if (aj.action === 'register_payment_account') {
    // PAY-1 — the second admin's signature is what turns a proposed payee
    // account into one the business may actually send money to. Until
    // this runs the row is 'pending' and no payment flow will offer it.
    const paymentAccountsRepo = require('../repositories/paymentAccountsRepository');
    const acct = await paymentAccountsRepo.findByApprovalRequestId(requestId);
    if (!acct) return { ok: false, message: 'Payment account row not found for this request.' };
    // PAY-ID (owner hard rule, 23-Aug-2026) — re-verify the linked identity
    // AT APPROVAL, not just at submit. A request raised while someone was an
    // employee must not become a payable account after they were deactivated
    // or removed. Contractors carry no Telegram identity by design; PAY-1's
    // admin-vouches rule covers them at the door.
    const ownerType = String(acct.owner_type || aj.owner_type || '').toLowerCase();
    if (ownerType !== 'contractor') {
      const linkedId = acct.owner_telegram_id || aj.owner_telegram_id || '';
      const employeeIdentity = require('./employeeIdentity');
      const check = await employeeIdentity.verifyEmployee(linkedId);
      if (!check.ok) {
        return { ok: false, message: `Not registered: ${check.message}` };
      }
    }
    if (acct.status === 'active') {
      customMessage = `ℹ️ ${acct.owner_name}'s account was already active — nothing changed.`;
    } else {
      await paymentAccountsRepo.setStatus(acct.account_id, 'active', approvedBy);
      customMessage = `✅ Account registered for *${acct.owner_name}* — ${acct.bank} ${acct.account_number}. Payments may now be raised against it.`;
    }
  } else if (aj.action === 'request_payment') {
    // PAY-1 — approval AUTHORISES the payment; it does not pay it. The
    // request moves to the finance head's queue, and the money only
    // leaves when a human transfers it at the bank and taps Mark Done.
    const paymentRequestsRepo = require('../repositories/paymentRequestsRepository');
    const pay = await paymentRequestsRepo.findByApprovalRequestId(requestId);
    if (!pay) return { ok: false, message: 'Payment request row not found for this request.' };
    if (pay.status !== 'pending_approval') {
      customMessage = `ℹ️ Payment ${pay.payment_id} is already ${pay.status} — nothing changed.`;
      // PAY-6 review — the retry of a half-finished approval (the row was
      // approved, the queue row could not be marked): both result cards say
      // what IS recorded, including the account chosen then.
      if (pay.status === 'approved') {
        const approvedBy = await require('./approverStamp').displayLabel(pay.approved_by);
        paymentNote = `ℹ️ Payment ${pay.payment_id} was already approved by ${approvedBy || 'an admin'}`
          + (pay.paid_from ? ` — paying from ${pay.paid_from}` : '') + '. Nothing changed.';
      }
    } else {
      // PAY-2 §2 C — `approved_by` stores the PAIR ("Ajeet ‖ John"): the
      // first signature parked on the queue payload plus this deciding tap,
      // named by approverStamp exactly as APR-1 names them in column H.
      const stamp = require('./approverStamp');
      const pairLabel = await paymentApproverPair(aj, approvedBy);
      // Owner ruling 10-Sep-2026: the sheet row is the complete record of
      // an approved request. A row raised before column S existed has no
      // reason cell — backfill it from the queue payload in the same
      // write. A row that already carries one is left exactly as raised.
      const patch = { status: 'approved', approved_by: pairLabel };
      if (!pay.reason && aj.reason) patch.reason = String(aj.reason);
      // PAY-6 (owner, 11-Nov-2026) — the company account this payment is
      // paid from, named by the admin giving this last approval. It arrives
      // as a parameter (never read off the row: a picker that was only
      // opened wrote nothing) and lands in column T in the SAME row write
      // as `approved` and the pair. Absent = no company account configured:
      // the patch, the trail and the note are exactly as before.
      const payFromLabel = String((enrichment && enrichment.payFrom && enrichment.payFrom.label) || '').trim();
      const payFrom = payFromLabel
        ? { label: payFromLabel, by: String(approvedBy), at: String(enrichment.payFrom.at || new Date().toISOString()) }
        : null;
      if (payFrom) patch.paid_from = payFrom.label;
      const approverIdList = stamp.approverIds(aj, approvedBy);
      // PAY-4 four eyes, durable (PAY-6 review; BUSINESS_RULES §13 — no
      // knob, no override): the completing signature is SAVED on the queue
      // row before the payment is approved, exactly as DUAL-1b saves the
      // first one. A refused or missed write approves nothing — otherwise,
      // with the Postgres trail also down, nothing would remember that this
      // admin approved it and the finance gate would let them pay it.
      let pairSaved = false;
      try {
        pairSaved = await approvalQueueRepository.updateActionJSON(requestId, { approverIds: approverIdList }) !== false;
      } catch (e) {
        logger.error(`PAY-4: could not save the approver pair on ${requestId} — nothing approved: ${e.message}`);
      }
      if (!pairSaved) {
        return { ok: false, code: 'APPROVAL_NOT_RECORDED', message: 'Could not record your approval — nothing was approved. Tap ✅ Approve again in a minute.' };
      }
      await paymentRequestsRepo.update(pay.payment_id, patch);
      // The trail row rides AFTER the sheet write and fails open (§1).
      await recordPaymentEvent({
        paymentId: pay.payment_id, approvalRequestId: requestId, kind: 'approved',
        actorId: approvedBy, actorName: pairLabel,
        detail: payFrom
          ? { approverIds: approverIdList, approverLabel: pairLabel, paid_from: payFrom.label }
          : { approverIds: approverIdList, approverLabel: pairLabel },
      });
      // PAY-4b (11-Nov-2026) — four eyes: the gate reads the approver ids
      // off this request's own row; the pair was saved above, before the
      // payment row was approved.
      // PAY-6 — the paying account is parked beside them (`payFrom`: the
      // label, who named it, when) so the inbox record can print it. It
      // rides AFTER the row write, so a pending card never shows it; column
      // T above is the record and this copy is best-effort.
      if (payFrom) {
        try {
          const parked = await approvalQueueRepository.updateActionJSON(requestId, { payFrom });
          if (parked === false) {
            logger.warn(`PAY-6: could not park the paying account on ${requestId}: the queue row was not found`);
          }
        } catch (e) {
          logger.warn(`PAY-6: could not park the paying account on ${requestId}: ${e.message}`);
        }
      }
      const paymentService = require('./paymentService');
      // Plain text — it is appended to plain-text replies on both sides (§2 I).
      paymentNote = `✅ Payment of ${paymentService.fmtNaira(pay.amount_ngn)} to ${pay.payee_name} approved by ${pairLabel} — now with finance to pay.`
        + (payFrom ? ` Paying from ${payFrom.label}.` : '');
      customMessage = paymentNote;
    }
  } else if (aj.action === 'edit_bale') {
    // EDB-1 — the bale card edited in place, applied as CRUD on the sheet.
    // The service re-reads the bale and refuses if anything moved since the
    // edit was proposed (APC-1), so two admins never sign onto stale rows.
    const r = await require('./baleEditService').apply(aj, approvedBy, { requestId });
    if (!r.ok) return { ok: false, message: r.message };
    const { fmtQty } = require('../utils/format');
    if (r.number) {
      // EDB-2 — the bale number itself was corrected.
      // The whole bale after the edit (every store it sits in), when the
      // service counts it; a finished half-run says so instead of a count.
      const now = r.whole || r.plan.after;
      customMessage = (r.resumed
        ? `✅ Bale ${r.number.from} is now ${r.number.to}: finished on this approval.`
        : `✅ Bale ${r.number.from} is now ${r.number.to}: ${r.renamed} row(s) renumbered.`)
        + (r.updated ? ` ${r.updated} row(s) updated.` : '')
        + (r.appended ? ` ${r.appended} than(s) added.` : '')
        + (r.updated || r.appended ? ` Now ${now.thans} thans · ${fmtQty(now.yards)} yd on the sheet.` : '')
        + `\nType ${r.number.to} from now on.`
        + (r.plan.soldYardsChanged ? '\n⚠️ A sold than changed yards — the customer was billed for the old figure; reconcile it in finance.' : '')
        + (r.historyMissing ? `\n⚠️ The history line for this correction could not be written (BaleMovements). The sheet has the new number; an admin should tell the developer so the history of ${r.number.from} can be joined to ${r.number.to}.` : '');
    } else {
      customMessage = `✅ Bale ${aj.packageNo} corrected — ${r.updated} row(s) updated, ${r.appended} than(s) added. `
        + `Now ${r.plan.after.thans} thans · ${fmtQty(r.plan.after.yards)} yd on the sheet.`
        + (r.plan.soldYardsChanged ? '\n⚠️ A sold than changed yards — the customer was billed for the old figure; reconcile it in finance.' : '');
    }
    // The approve reply prints only the generic "approved" line plus the
    // RET-3 tail; that tail is the one channel that reaches approver AND
    // requester, so the edit says what it changed through it.
    creditNote = customMessage;
    // A second run finds a corrected number and closes the request; it takes
    // any other finished edit for a bale that changed since.
    afterApplyHint = `${customMessage}\n${r.number ? '✅ Approve again' : '❌ Reject'} closes the request.`;
    // WH-R1 — an added than lands in the bale's own store (the snapshot's
    // rows); at a removed store it is accepted and every admin is told.
    if (r.appended > 0) backTo.push(((aj.snapshot || [])[0] || {}).warehouse || aj.warehouse);
  } else if (aj.action === 'design_asset_upload' && aj.kind === 'shade') {
    // SHP-1 — a batch of per-shade garment photos rides the same action
    // code as catalogue pages; each shade supersedes the earlier active
    // photo for the SAME (design, shade, container) and goes live.
    const shadeAssets = require('./designShadeAssetsService');
    const r = await shadeAssets.activateByApprovalRequestId(requestId, approvedBy);
    if (!r.ok) return { ok: false, message: r.message || 'Could not activate the shade photos.' };
    const names = (r.shades || []).map((s) => `#${s.number}${s.name ? ` ${s.name}` : ''}`).join(' · ');
    customMessage = `✅ ${r.count} shade photo(s) for *${r.design}* now live — ${names}. They show the moment that shade is picked in Orders and My Collection.`;
  } else if (aj.action === 'design_asset_upload') {
    // Activate the staged DesignAssets row keyed by this requestId. Any
    // older active asset for the same design is automatically marked
    // 'replaced' so consumers always read the freshest photo.
    const designAssetsService = require('./designAssetsService');
    // CAT-P1 — the uploader chose "add as page" or "replace" at upload time;
    // the choice rides the request so approval simply honours it.
    const r = await designAssetsService.activateByApprovalRequestId(requestId, approvedBy,
      { addPage: aj.catalogMode === 'add_page' });
    if (!r.ok) return { ok: false, message: r.message || 'Could not activate design photo asset.' };
  } else if (aj.action === 'give_sample') {
    const samplesRepo = require('../repositories/samplesRepository');
    const sampleSaved = await samplesRepo.append({
      design: aj.design || '',
      shade: aj.shade || '',
      sample_type: aj.sample_type || '',
      customer: aj.customer || '',
      quantity: aj.quantity || '1',
      followup_date: aj.followup_date || '',
      status: 'with_customer',
      updated_by: approvedBy,
    });
    // BR-OPS C1 — pointer for the branch daily roll-up.
    try {
      const branchOpsService = require('./branchOpsService');
      await branchOpsService.logPointer({
        kind: 'sample_issued', userId: item.user,
        ref_id: sampleSaved?.sample_id || '',
        subject: `Sample to ${aj.customer || ''}: ${aj.design || ''} / ${aj.shade || ''}`,
      });
    } catch (_) { /* swallowed in service */ }
  } else if (aj.action === 'add_contact_link') {
    // CNET-1b — create/reuse the person node, then the subordinate edge.
    const contactsRepo = require('../repositories/contactsRepository');
    const contactLinksRepo = require('../repositories/contactLinksRepository');
    let personId = aj.existing_contact_id;
    if (!personId) {
      const created = await contactsRepo.append({
        name: aj.name || '', phone: aj.phone || '', type: 'worker',
        notes: aj.notes || '', updated_by: approvedBy,
      });
      personId = created.contact_id;
    }
    const link = await contactLinksRepo.append({
      from_contact_id: personId, to_contact_id: aj.boss_contact_id,
      relation: 'subordinate_of', notes: aj.notes || '', created_by: item.user,
    });
    customMessage = link.duplicate
      ? `ℹ️ ${aj.name} was already linked under ${aj.boss_name}.`
      : `✅ ${aj.name} added under ${aj.boss_name}.`;
  } else if (aj.action === 'set_reminder_config') {
    // APR-2 — approved reminder toggle: write the Settings key. The
    // policy layer reads it live (30s Settings cache), no restart needed.
    // Falls through to the shared footer (SEC-P2: the row must be marked
    // approved or it stays re-approvable).
    const settingsRepo = require('../repositories/settingsRepository');
    const reminderPolicy = require('./reminderPolicy');
    const key = aj.setting_key || reminderPolicy.keyFor(aj.scope, aj.dept);
    await settingsRepo.set(key, String(Number(aj.hours) || 0));
    try {
      await auditLogRepository.append('reminder_config_changed',
        { key, hours: Number(aj.hours) || 0, scope: aj.scope, dept: aj.dept || '' }, approvedBy);
    } catch (_) { /* best effort */ }
    customMessage = `Reminders ${Number(aj.hours) > 0 ? `ON (every ${aj.hours}h)` : 'OFF'} for ${aj.scope === 'admin' ? 'admin nudges' : aj.dept}.`;
  } else if (aj.action === 'update_contact_info') {
    // CNET-1b.1 — apply the approved detail change to the Contacts row;
    // phone/address also mirror to the CRM Customers row when the person
    // is a registered buyer (the card reads the LIVE CRM value for them).
    const contactsRepo = require('../repositories/contactsRepository');
    const updated = await contactsRepo.update(aj.contact_id, { [aj.field]: aj.new_value }, approvedBy);
    if (!updated) return { ok: false, message: 'Contact not found.' };
    if (aj.customer_id && (aj.field === 'phone' || aj.field === 'address')) {
      try {
        const customersRepo = require('../repositories/customersRepository');
        await customersRepo.updateRow(aj.customer_id, { [aj.field]: updated[aj.field] });
      } catch (e) { await recordErpFailure('contact update CRM mirror', e); }
    }
    customMessage = `✅ ${aj.name}: ${aj.field} updated.`;
  } else if (aj.action === 'register_marketer') {
    const marketersRepo = require('../repositories/marketersRepository');
    const row = await marketersRepo.findByApprovalRequestId(requestId);
    if (!row) return { ok: false, message: 'Marketer record not found.' };
    await marketersRepo.updateStatus(row.rowIndex, 'active', approvedBy);
    // IDR-4 — a registration raised from a Pending user's card also binds
    // that Telegram account to the new marketer, so approve = active AND
    // linked (📦 My Products works on their next tap). Best-effort: a link
    // failure never un-approves the marketer.
    if (aj.pendingTelegramId) {
      const linked = await _linkPendingAccount(aj.pendingTelegramId,
        { type: 'marketer', id: row.marketer_id, name: row.name || aj.name }, approvedBy);
      customMessage = `✅ Marketer ${row.name || aj.name} approved and active.`
        + (linked ? ' Telegram account linked — their 🧵 collection is live.'
          : ' ⚠️ Telegram link failed — link them from 👋 Pending Users.');
    }
    // BR-OPS C1 — pointer for the branch daily roll-up.
    try {
      const branchOpsService = require('./branchOpsService');
      await branchOpsService.logPointer({
        kind: 'marketer_registered', userId: item.user,
        ref_id: row.marketer_id || row.name || '',
        subject: `Marketer: ${row.name || ''}`,
      });
    } catch (_) { /* swallowed in service */ }
  } else if (aj.action === 'catalog_supply' || aj.action === 'catalog_loan') {
    const catalogStockRepo = require('../repositories/catalogStockRepository');
    const catalogLedgerRepo = require('../repositories/catalogLedgerRepository');
    // CAT-E1 (04-Dec-2026) — read and written inside the ONE catalogue lock,
    // on a fresh read: a catalogue entry, a return or the admin's own tool
    // cannot write the same row in between. A sheet that cannot be read is
    // not "no stock": the request waits.
    const refusal = await require('./catalogueLock').withCatalogueLock(async () => {
      const catalogueKey = require('../utils/catalogueKey');
      let held;
      try {
        catalogStockRepo.invalidateCache();
        held = catalogueKey.rowsOf(await catalogStockRepo.getAllStrict(), aj.design, aj.catalogSize, aj.warehouse);
      } catch (e) {
        return { ok: false, message: `Nothing was changed: the catalogue stock could not be read right now (${e.message}). Tap ✅ Approve again in a minute, from 🛂 Approvals.` };
      }
      // Review, round 3 — the sheet holds this design + size + place in more
      // than one row: neither is chosen (the request screen may have shown
      // the other one's number). Nothing is written; the request waits.
      if (held.length > 1) {
        return { ok: false, message: `Nothing was changed: ${catalogueKey.doubledText(aj.design, aj.catalogSize, aj.warehouse, held)}. ${catalogueKey.MAKE_ONE} Then tap ✅ Approve again, from 🛂 Approvals.` };
      }
      const stockRow = held[0] || null;
      if (!stockRow) return { ok: false, message: `No catalog stock found for ${aj.design} ${aj.catalogSize} at ${aj.warehouse}.` };
      const qty = parseInt(aj.quantity, 10) || 1;
      // CAT-F1 (03-Oct-2026) — the stock row is snake_case (catalogStockRepository
      // .parseRow); the camelCase reads here saw undefined, so the guard never
      // fired and every approval rewrote the row with zeros.
      if (stockRow.in_office_qty < qty) return { ok: false, message: `Insufficient stock: only ${stockRow.in_office_qty} available.` };
      const isLoan = aj.action === 'catalog_loan';
      await catalogStockRepo.updateQty(
        stockRow.rowIndex,
        stockRow.in_office_qty - qty,
        isLoan ? stockRow.with_customers_qty : stockRow.with_customers_qty + qty,
        isLoan ? stockRow.with_marketers_qty + qty : stockRow.with_marketers_qty,
      );
      await catalogLedgerRepo.append({
        design: aj.design,
        catalogSize: aj.catalogSize,
        warehouse: aj.warehouse,
        quantity: qty,
        action: isLoan ? 'loan' : 'supply',
        recipientType: isLoan ? 'marketer' : 'customer',
        recipientName: aj.recipientName,
        status: 'active',
        dateOut: new Date().toISOString(),
        requestedBy: item.user,
        approvedBy,
        approvalRequestId: requestId,
        notes: aj.notes || '',
      });
      catalogStockRepo.invalidateCache();
      catalogLedgerRepo.invalidateCache();
      return null;
    });
    if (refusal) return refusal;
  } else if (aj.action === 'catalog_return') {
    // FIX-CATRETURN (04-Dec-2026) — services/catalogueReturn: one fresh read
    // of both catalogue sheets inside the ONE catalogue lock, the whole
    // return worked out from it, and ONE write for every ledger row and
    // every number (saved whole or not at all). The count out is lowered at
    // the place the catalogue was given from; "with us" is raised at the
    // place it came back to. A sheet that cannot be read is never "nothing
    // to return": the request waits.
    const res = await require('./catalogueReturn').apply({ requestId, approvedBy, aj });
    if (!res.ok) return { ok: false, message: res.message };
    if (res.note) closingNote = res.note;
  } else if (aj.action === 'catalog_entry') {
    // CAT-E1 (owner, 04-Dec-2026: "entries made for this through one admin
    // approval, entered by one of the employees") — counts and customer
    // lines, entered by typing or as a sheet. services/catalogueEntryApply
    // decides on a fresh read and sends everything (the ledger rows, the
    // stock rows, the changed numbers and the request's own mark) as ONE
    // write: it lands whole or not at all, so a failure leaves the request
    // waiting with nothing saved.
    const res = await require('./catalogueEntryApply').apply({ requestId, approvedBy, requestedBy: item.user, aj });
    if (!res.ok) return { ok: false, message: res.message };
    closingNote = res.note;
  } else if (aj.action === 'switch_bales') {
    // EDB-3 (owner, 15-Dec-2026: "switch the two bales with their bale
    // number … Since this is a sensitive operation, make sure everything
    // goes correctly") — the numbers of two bales exchanged on the stock
    // sheet. services/baleSwitch looks first for proof that this request's
    // switch was already written (a second run would put the bales back),
    // refuses unless two DIFFERENT admins stand behind it, checks the whole
    // rule again on fresh reads, and sends the numbers, the history rows,
    // the audit line and the request's own mark as ONE write: it lands whole
    // or not at all. A failure leaves the request waiting with nothing changed.
    const baleSwitch = require('./baleSwitch');
    const res = await baleSwitch.applyApproved({ requestId, aj, requestedBy: item.user, approvedBy });
    if (!res.ok) return { ok: false, message: res.message };
    closingNote = res.note;
    afterApplyHint = baleSwitch.AFTER_APPLY_HINT;
    afterClosed = res.afterClosed || null;
    // An earlier Approve wrote the switch and this one only closes the
    // request: the Approver cell names both, the one who wrote it first.
    if (res.writtenBy) stampSigners = [res.writtenBy];
  } else if (aj.action === 'move_bale_sales') {
    // EDB-4 (owner, 20-Dec-2026: "a one-step door for 'sale entered on the
    // wrong bail' … Everything else takes place by itself (internally) with
    // proper logging") — the sold thans of one bale are moved to the bale
    // they really left from: for each sold than, two rows exchange their
    // bale number. services/baleSaleMove does it on the switch's terms:
    // proof that this request already ran first, two DIFFERENT admins, both
    // bales exactly as they were sent, the whole rule again on fresh reads,
    // then the numbers, the two history rows, the audit line and the
    // request's own mark as ONE write. A failure leaves the request waiting
    // with nothing changed.
    const baleSaleMove = require('./baleSaleMove');
    const res = await baleSaleMove.applyApproved({ requestId, aj, requestedBy: item.user, approvedBy });
    if (!res.ok) return { ok: false, message: res.message };
    closingNote = res.note;
    afterApplyHint = baleSaleMove.AFTER_APPLY_HINT;
    afterClosed = res.afterClosed || null;
    if (res.writtenBy) stampSigners = [res.writtenBy];
  } else {
    return { ok: false, message: 'Unknown action type.' };
  }

  // INV-1a — issue a customer invoice for every approved sale (owner
  // decision 14-Jul: sales only). Best-effort like the erp hooks: a failed
  // invoice must never fail the applied sale. The admin-entered enrichment
  // is persisted onto the queue row first so the invoice (and any future
  // regeneration) has the rates/payment that were previously lost.
  const INVOICED_ACTIONS = ['sell_than', 'sell_package', 'sell_batch', 'sell_mixed', 'sell', 'sale_bundle'];
  let invoice = null;
  if (INVOICED_ACTIONS.includes(aj.action)) {
    // QTA-2 — when the earlier run already booked the sale, the rates it
    // was booked with stay on the row; the re-entered ones are not the record.
    if (enrichment && !saleAlreadyBooked) {
      try {
        await approvalQueueRepository.updateActionJSON(requestId, { ...aj, enrichment, chargedOnRows: chargedOnRows || undefined }); // an earlier run's mark goes too
      } catch (e) { await recordErpFailure('enrichment persist', e); }
    }
    try {
      const invoiceService = require('./invoiceService');
      // QTA-2 — a sale the earlier run already booked is never re-invoiced:
      // its invoice (found, or issued above because that run never got to
      // it) is the one delivered.
      invoice = saleAlreadyBooked ? bookedInvoice : await invoiceService.createForSale({ item, enrichment, approvedBy });
    } catch (e) { await recordErpFailure('invoice issue', e); }
  }

  // APR-1 — the final tap is the deciding signature; labelFor merges it with
  // any first signature parked in ActionJSON, so a dual approval names BOTH.
  const approverLabel = await require('./approverStamp').labelFor({
    actionJSON: stampSigners ? { ...aj, approvals: [...(Array.isArray(aj.approvals) ? aj.approvals : []), ...stampSigners] } : aj,
    actorId: approvedBy,
  });
  // WH-R1 — goods put back into a removed store were accepted; every admin
  // is told once (the key). The stock has already moved by now, so the
  // notice also goes out when the status write below fails and the approval
  // throws: the re-run that finishes it moves nothing and would tell nobody.
  // A notice never fails the approval it follows.
  const tellBack = async () => {
    if (!backTo.length) return;
    try {
      await require('./warehouseRemoval').tellGoodsBack({ key: requestId, requestId, action: aj.action, stores: backTo, ...(backRows ? { rows: backRows } : {}) });
    } catch (e) { logger.warn(`WH-R1 goods-back notice for ${requestId} failed: ${e.message}`); }
  };
  const said = cameBack && { cameBack: cameBack.map(({ packageNo, thanNo, warehouse, baleUid, arrivalBatch }) => ({
    packageNo, thanNo, warehouse, ...(require('./saleRestart').uidOf(baleUid) ? { baleUid } : { container: arrivalBatch || '' }),
  })) };
  try {
    await approvalQueueRepository.updateStatus(requestId, 'approved', new Date().toISOString(), approverLabel, said);
  } catch (e) {
    // EDB-3 — a write can land although its answer was lost. Then the
    // request IS closed: "tap Approve again" would only answer "already
    // resolved", and what an executor left for the moment the request is
    // closed (afterClosed: the notices) would never run. So the request is
    // read back; marked approved, the approval carries on as usual.
    // Only a request id that sits on ONE row can be read back this way: with
    // a duplicate id (TRID-1) an older row may read approved while this one
    // does not.
    let landed = false;
    try {
      const same = (await approvalQueueRepository.getAllWithRowIndex())
        .filter((r) => String(r.requestId) === String(requestId));
      landed = same.length === 1 && String(same[0].status || '').trim().toLowerCase() === 'approved';
    } catch (e2) {
      logger.warn(`approval ${requestId}: status write failed (${e && e.message}) and the request could not be read back (${e2.message})`);
    }
    if (!landed) await tellBack();
    if (landed) {
      logger.warn(`approval ${requestId}: the status write answered with an error (${e && e.message}) but the request reads approved; carried on`);
    } else if (afterApplyHint || (backTo.length && aj.action !== 'sale_bundle')) {
      // An executor that said a second run changes nothing: the request is
      // finished by a plain Approve, whatever stopped this write. (The
      // wording further down names "Mark as done", which only a sale is offered.)
      // FIX-RETURNBOOKS — goods that came back: this message is the only one
      // that says what was credited and what the customer is still owed.
      const named = (lead, list) => (list.length ? `${lead}: ${list.map((f) => `${f.stage}: ${f.error}`).join('; ')}.` : '');
      const hint = afterApplyHint || [
        creditNote || '',
        named('NOT on the books, post it by hand', erpFailures.filter((f) => !f.unknown)),
        named('It is not known whether this is on the books', erpFailures.filter((f) => f.unknown)),
        // Never "approve again": by then the goods can be sold to him once more.
        'The goods are back. ❌ Reject closes the request.',
      ].filter(Boolean).join('\n');
      const quota = !!(e && e.code === 'SHEETS_QUOTA');
      const why = quota ? 'Google Sheets is rate-limiting writes' : ((e && e.message) || 'the request could not be written');
      const done = new Error(`Applied. Only the request could not be marked approved (${why}). ${hint}`);
      done.code = quota ? 'SHEETS_QUOTA_AFTER_APPLY' : (e && e.code);
      done.cause = e;
      throw done;
    } else if (e && e.code === 'SHEETS_QUOTA') {
      // QTA-1 — by now the action IS applied and booked; only the row's status
      // is unwritten. "Tap again" would be read as "re-run": say what is true.
      // QTA-2 — a bundle is finished by the next Approve whatever landed: if
      // the sale's books are there it closes (writing any missing book row,
      // keyed to the request); if none are, it puts the thans back and books
      // the sale itself. A hand posting before that tap is exactly what the
      // bot cannot see (a hand row carries no request id) and would be
      // written twice — so a bundle is told to post NOTHING. The single
      // doors have no restart path: they name the failed writes for hand
      // posting and close with Mark as done.
      const failedBooks = erpFailures.length
        ? ` ${erpFailures.length} book write(s) did not land as well (${erpFailures.map((f) => f.stage).join(', ')}).`
        : '';
      const done = new Error(`Applied${erpFailures.length ? '' : ' and booked'} — only the request could not be marked approved (Google Sheets is rate-limiting writes).${failedBooks} `
        + (aj.action === 'sale_bundle'
          ? 'Post nothing by hand. Wait one minute, then tap Approve again — the bot checks what was written: it closes the request and writes only a missing book row, or, if no book row landed, puts the thans back and books the sale itself. Nothing is sold or charged twice.'
          : `${erpFailures.length ? 'Post those by hand, then wait' : 'Wait'} one minute, tap Approve again and choose ✅ Mark as done (no re-run).`));
      done.code = 'SHEETS_QUOTA_AFTER_APPLY';
      done.cause = e;
      throw done;
    } else {
      throw e;
    }
  }
  // TRF-25 — the request is marked approved: only now is it closed. A step
  // an executor left for this moment never fails the approval it follows.
  if (typeof afterClosed === 'function') {
    try { await afterClosed(); } catch (e) { logger.warn(`afterClosed for ${requestId} failed: ${e.message}`); }
  }
  // WH-R1 — goods put back into a removed store were accepted; every admin
  // is told once. A notice never fails the approval it follows.
  await tellBack();
  // CUR-2 §7 — the who-chose-it trail: the customer-copy multiplier the
  // approving admin answered at the wizard's Step 5 rides on the existing
  // event (Invoices column W stays the durable record). Additive key only;
  // absent when Step 5 never ran (Settings-fulfilled path, old rows).
  const auditPayload = { requestId, approvedBy, approver: approverLabel };
  if (enrichment && enrichment.rateMultiplier !== undefined && enrichment.rateMultiplier !== null) {
    auditPayload.rateMultiplier = enrichment.rateMultiplier;
  }
  await auditLogRepository.append('approval_approved', auditPayload, approvedBy);
  // H6 — erpFailures non-empty means stock moved but books did not.
  return { ok: true, bundleReport, message: customMessage, erpFailures, invoice, approver: approverLabel, creditNote, rateNote, note: paymentNote || closingNote };
}

/**
 * FIX-SETLIST — read → change → write ONE Settings list on a fresh strict
 * read, under one lock per key: a failed read never rewrites the list, and
 * two approvals never lose each other's change. change(settings) returns
 * { value } to write, { refuse } to stop, or nothing to write nothing.
 */
async function withSettingsList(key, change) {
  const settingsRepo = require('../repositories/settingsRepository');
  return mutex.runExclusive(`settings:list:${key}`, async () => {
    let settings;
    try { settings = await settingsRepo.getAllFresh(); } catch (e) {
      const why = e && e.code === 'SHEETS_QUOTA' ? 'Google Sheets is rate-limiting' : ((e && e.message) || 'unknown error');
      return { refuse: { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${why}). Tap ✅ Approve again in a minute.` } };
    }
    const out = (await change(settings)) || {};
    if (typeof out.value === 'string') await settingsRepo.set(key, out.value);
    return out;
  });
}

/**
 * PAY-2 §2 C — the approving pair for a payment row: approverStamp names
 * the signatures (first tap from the payload, deciding tap from the
 * caller); the PaymentRequests cell joins them with ‖ (column L's contract
 * since PAY-1) where the queue's column H uses +. Never throws.
 */
async function paymentApproverPair(aj, actorId) {
  try {
    // One name per approver id, joined here. (The joined label used to be
    // split on ' + ' again, which cut a name that holds those characters in
    // two: a Telegram name is chosen by its holder.)
    const stamp = require('./approverStamp');
    const names = [];
    for (const id of stamp.approverIds(aj, actorId)) names.push(await stamp.nameOf(id));
    return names.filter(Boolean).join(' ‖ ') || String(actorId || '');
  } catch (_) {
    return String(actorId || '');
  }
}

/**
 * PAY-2 §1 — one `payment_events` trail row, fail-open: Postgres off, the
 * module absent or a query error costs a log line, never the approval.
 */
async function recordPaymentEvent(args) {
  try {
    await require('../repositories/paymentEventsRepository').record(args);
  } catch (e) {
    logger.warn(`payment_events ${args && args.kind} for ${args && args.paymentId} not recorded: ${e.message}`);
  }
}

async function rejectApproval(requestId, rejectedBy) {
  // SEC-P2 (C4): serialized with executeApprovedAction on the same requestId.
  return mutex.runExclusive(requestId, () => rejectApprovalInner(requestId, rejectedBy));
}

async function rejectApprovalInner(requestId, rejectedBy) {
  const pending = await approvalQueueRepository.getAllPending();
  const item = pending.find((p) => p.requestId === requestId);
  if (!item) return { ok: false, message: 'Request not found or already resolved.' };
  // Type-specific cleanup before marking rejected.
  const aj = item.actionJSON || {};
  // CAT-E1 — a catalogue entry an approval has already SAVED (only the
  // request itself stayed open) cannot be rejected: ✅ Approve closes it.
  if (aj.action === 'catalog_entry') {
    const can = await require('./catalogueEntryApply').rejectable({ requestId, aj });
    if (!can.ok) return { ok: false, message: can.message };
  }
  // EDB-3 — a bale switch that an Approve of this request has already
  // WRITTEN (the Approve could not finish, so the request stayed open) is
  // not undone by a rejection, and a second switch would put the bales
  // back: ✅ Approve closes it.
  if (aj.action === 'switch_bales') {
    const can = await require('./baleSwitch').rejectable({ requestId, aj });
    if (!can.ok) return { ok: false, message: can.message };
  }
  // EDB-4 — the same for a sale moved to another bale: once an Approve has
  // WRITTEN it, a rejection undoes nothing; ✅ Approve closes the request.
  if (aj.action === 'move_bale_sales') {
    const can = await require('./baleSaleMove').rejectable({ requestId, aj });
    if (!can.ok) return { ok: false, message: can.message };
  }
  // WH-R1 — a remove / restore whose Settings mark an Approve has already
  // written cannot be rejected: ✅ Approve closes it.
  if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') {
    const can = await require('./warehouseRemoval').rejectable({ requestId, aj });
    if (!can.ok) return { ok: false, message: can.message };
  }
  // FIX-PAYTWICE — a payment an Approve has already written stays on the
  // ledger when its request is rejected, and raised afresh it is there twice.
  if (aj.action === 'record_payment') {
    let entries;
    try { entries = await require('../repositories/ledgerRepository').findByTxnId(`${requestId}-PAY`); } catch (_) {
      return { ok: false, message: 'Nothing was rejected: the ledger cannot be read now, so it is not known whether this payment is already on it. Try again in a minute.' };
    }
    if (entries.length) return { ok: false, message: 'This payment is already on the ledger, so it cannot be rejected. ✅ Approve closes the request.' };
  }
  // TRF-25 (decision 1) — the request of a transfer's new customer cannot be
  // rejected once an earlier ✅ Approve of it CREATED the customer (and then
  // stopped): the transfer would be told "not approved" about a customer who
  // is on the list. ✅ Approve finishes it.
  if (aj.action === 'add_contact' && aj.forTransfer) {
    const can = await require('./transferService').customerRequestRejectable(aj);
    if (!can.ok) return { ok: false, message: can.message };
  }
  if (aj.action === 'design_asset_upload' && aj.kind === 'shade') {
    try {
      await require('./designShadeAssetsService').rejectByApprovalRequestId(requestId, rejectedBy);
    } catch (_) { /* non-fatal: rows stay pending */ }
  } else if (aj.action === 'design_asset_upload') {
    try {
      const designAssetsService = require('./designAssetsService');
      await designAssetsService.rejectByApprovalRequestId(requestId, rejectedBy);
    } catch (_) { /* non-fatal: row stays pending; admin can clean up via Manage hub */ }
  }
  if (aj.action === 'record_office_expense') {
    // BR-OPS C1 — flip the eager pending rows on BranchOpsLog to
    // rejected so the manager's "Today" lens reflects the decision.
    // Non-fatal: even if the cell-write fails the approval row is
    // already marked rejected by the caller.
    try {
      const branchOpsService = require('./branchOpsService');
      await branchOpsService.cancelExpenseBatch({ requestId, rejectedBy });
    } catch (e) {
      // EXP-1b — loud, not just a log line: rows stuck pending_approval
      // keep COUNTING AS SPENT in the running balance (H6 posture). The
      // audit row names the request so the sheet can be fixed by hand.
      logger.error(`record_office_expense reject cleanup FAILED for ${requestId}: ${e.message} — pending rows still depress the cash balance`);
      try {
        const auditLogRepository = require('../repositories/auditLogRepository');
        await auditLogRepository.append('office_expense_reject_cleanup_failed',
          { requestId, error: e.message }, String(rejectedBy || 'system'));
      } catch (_) { /* audit best-effort */ }
    }
  }
  if (aj.action === 'finalize_landed_cost' && aj.grn_id) {
    // LANDED-COST C1 — flip the GRN back to provisional so the admin
    // can re-submit with corrected numbers. Non-fatal: even if this
    // fails the approval row still gets marked rejected.
    try {
      const landedCostService = require('./landedCostService');
      await landedCostService.cancelPending(aj.grn_id);
    } catch (e) {
      logger.warn(`finalize_landed_cost reject: failed to clear GRN ${aj.grn_id} pending state: ${e.message}`);
    }
  }
  // FIX-INBOX — the person who closed it IS the record (`actorAlways`, the
  // transfer decline's rule). A supply request credits only the admin stamped
  // at approval, so one an admin rejected BEFORE approving it left the
  // Approver cell blank and its Decided record read "Already rejected" with
  // nobody named. A no-op for every type that already names the actor.
  const rejecterLabel = await require('./approverStamp')
    .labelFor({ actionJSON: aj, actorId: rejectedBy, actorAlways: true });
  if (aj.action === 'request_payment') {
    // PAY-2 §2 F — the PaymentRequests row follows the queue row to
    // `rejected`, so 📋 My requests stops saying "waiting for approval".
    // The standard reject prompt asks no reason today, so decline_reason
    // is written blank (the column is finance's, for a decline). Non-fatal
    // like the other branches: the queue row is still marked rejected.
    try {
      const paymentRequestsRepo = require('../repositories/paymentRequestsRepository');
      const pay = await paymentRequestsRepo.findByApprovalRequestId(requestId);
      if (pay && pay.status === 'pending_approval') {
        await paymentRequestsRepo.update(pay.payment_id, { status: 'rejected', decline_reason: '' });
        await recordPaymentEvent({
          paymentId: pay.payment_id, approvalRequestId: requestId, kind: 'rejected',
          actorId: rejectedBy, actorName: await paymentApproverPair({}, rejectedBy),
        });
      }
    } catch (e) {
      logger.error(`request_payment reject cleanup FAILED for ${requestId}: ${e.message} — the PaymentRequests row still reads pending_approval`);
    }
  }
  // TRF-25 (decision 1) — a transfer carried on while this new customer
  // waited. "Not approved" is NOTED on the request before the rejection is on
  // record (a note that cannot be written stops the rejection, and the admin
  // rejects again). The transfer itself is marked, and its people are told,
  // only once the rejection IS on record.
  const forTransfer = aj.action === 'add_contact' && aj.forTransfer;
  if (forTransfer) await require('./transferService').noteCustomerRefused(requestId, rejectedBy);
  await approvalQueueRepository.updateStatus(requestId, 'rejected', new Date().toISOString(), rejecterLabel);
  if (forTransfer) await require('./transferNotice').customerSettled(requestId, rejectedBy);
  if (aj.action === 'register_payment_account') {
    // PAY-1 — a rejected registration lets go of its account number: its
    // own pending PaymentAccounts row goes to `inactive`, so the same number
    // can be registered again (it used to stay `pending` and block the
    // number until the sheet was edited by hand). AFTER the queue write on
    // purpose — the number is freed only once the rejection is on record.
    // Non-fatal like the branches above: the request is already rejected.
    try {
      await require('./paymentService').releaseRejectedAccount(requestId);
    } catch (e) {
      logger.error(`register_payment_account reject cleanup FAILED for ${requestId}: ${e.message} — the PaymentAccounts row still reads pending and blocks that account number until its status cell is set to inactive`);
    }
  }
  await auditLogRepository.append('approval_rejected', { requestId, rejectedBy, approver: rejecterLabel }, rejectedBy);
  return { ok: true };
}

/**
 * Revert a sale_bundle by requestId: mark items available again and reverse ledger.
 * Used when reverting the last transaction that was a sale_bundle.
 */
async function revertSaleBundle(requestId, userId) {
  const approvalRow = await approvalQueueRepository.getByRequestId(requestId);
  if (!approvalRow || !approvalRow.actionJSON) return { ok: false, message: 'Approval request not found.' };
  const aj = approvalRow.actionJSON;
  if (aj.action !== 'sale_bundle' || !Array.isArray(aj.items)) return { ok: false, message: 'Not a sale_bundle or no items.' };
  const customer = aj.customer || '';
  const returnedThans = [];
  // EDB-2 — a bale whose number was corrected through ✏️ Edit Bale since this
  // sale carries the new number on every Inventory row, while the sale names
  // the old one — and the old number may since have been given to another
  // bale. For a number no correction ever touched nothing changes. For one a
  // correction touched, the goods decide: the number the bale carries now,
  // then the number the sale names, and only thans SOLD to this sale's
  // customer (any registered spelling) are put back. One read for the sale;
  // an unreadable history stops the revert before any row is touched.
  const baleRenumber = require('./baleRenumber');
  let moves;
  try {
    moves = await require('../repositories/baleMovementsRepository').getAllStrict();
  } catch (e) {
    logger.warn(`revertSaleBundle ${requestId}: bale history unreadable — nothing reverted: ${e.message}`);
    return { ok: false, message: 'Could not read the bale history just now. Nothing was reverted. Tap again in a minute.' };
  }
  const customerEntity = require('./customerEntity');
  const { norm: normName } = customerEntity._internals;
  let names = null; // every registered spelling of the customer
  const idCache = new Map();
  const isCustomers = async (soldTo) => {
    const s = String(soldTo || '').trim();
    if (!s) return false;
    if (names.has(normName(s))) return true;
    if (!aj.customerId) return false;
    if (!idCache.has(s)) {
      const c = await customerEntity.resolve({ name: s });
      idCache.set(s, c ? String(c.customer_id || '') : '');
    }
    return idCache.get(s) === String(aj.customerId);
  };
  // RET-9 — which sale sold each than this customer has, and at what rate, on
  // the records as they stand before anything goes back. Unreadable, nothing does.
  let sellers;
  const stock = []; // every sold row, and which of them are this customer's
  const his = new Set();
  try {
    const c = await customerEntity.resolve({ name: customer });
    names = new Set([customer, ...(c ? customerEntity.namesFor(c) : [])].map(normName).filter(Boolean));
    for (const t of await inventoryRepository.getAll()) {
      if (t.status !== 'sold') continue;
      stock.push(t);
      if (await isCustomers(t.soldTo)) his.add(t.rowIndex);
    }
    sellers = await require('./chargedRate').sellersOf(stock.filter((t) => his.has(t.rowIndex)));
  } catch (e) {
    logger.warn(`revertSaleBundle ${requestId}: the stock, the approved sales or the customers unreadable — nothing reverted: ${e.message}`);
    return { ok: false, message: 'Could not read the approved sales or the customer list just now. Nothing was reverted. Tap again in a minute.' };
  }
  // Only this sale's own goods go back. A than another sale on record sold to
  // this customer is not its to undo, and when two sales of the day name it and
  // the records do not say which sold it, nothing is guessed.
  const BY_ANOTHER = 'sold by another sale';
  const notOurs = (t) => {
    const s = sellers.get(t.rowIndex);
    if (!s || s.id === String(requestId)) return '';
    return s.id ? BY_ANOTHER : 'the records do not say which sale sold them: if they came back, use ↩️ Return goods';
  };
  const auth = { event: 'return', approvalId: requestId, adminId: userId };
  const { normalizeSalesDate } = require('../utils/dates');
  // EDB-2 review 4, finding B — the sale's day is the TEST for a number a
  // correction touched: every sale door stamps SoldDate =
  // normalizeSalesDate(aj.salesDate) (markThanSold / markPackageSold /
  // markItemsSold, BKD-1 backdated sales included), so a row sold on another
  // day is not this sale's goods. A relative word (`today`, `yesterday`) or
  // an unreadable salesDate was resolved against the approval day, not the
  // revert's: no day test then, as before. A row with no readable sold date
  // is not excluded.
  const saleDay = (() => {
    const raw = String(aj.salesDate || '').trim();
    if (!raw || /^(today|yesterday)$/i.test(raw)) return '';
    return normalizeSalesDate(raw) || '';
  })();
  const soldDayOf = (t) => require('./saleRestart').dayOf(t && t.soldDate); // a date typed without a year names no day
  const offDay = (t, day = saleDay) => !!day && !!soldDayOf(t) && soldDayOf(t) !== day;
  // A than no sale on record names, sold on another day, left before the bot
  // kept requests. A sold date is also corrected by hand: a row last written
  // while this sale was open is its own, whatever its date says now.
  const [raised, closed] = [approvalRow.createdAt, approvalRow.resolvedAt].map(baleRenumber._internals.instantOf);
  const olderSale = (t) => {
    const written = baleRenumber._internals.instantOf(t.updatedAt);
    return !sellers.has(t.rowIndex) && offDay(t) && !(aj.chargedOnRows && written >= raised && written <= closed);
  };
  const ANOTHER_DAY = 'sold on another day';
  // RET-9 — a than put back is reversed at what its sale charged for it, else at its stock cell.
  const asSold = (t) => {
    const s = sellers.get(t.rowIndex);
    return s && s.rate !== null ? { ...t, pricePerYard: s.rate } : t;
  };
  // EDB-2 — the items left as they are, each with its reason:
  // `6061 (two bales of this number were sold to ABBA that day)`, `6062/3 (not found sold to ABBA)`.
  const left = new Map(); // reason → the goods
  const leave = (why, goods) => { // a than is named once
    const named = new Set([...left.values()].flat().map((t) => t.rowIndex));
    const more = goods.filter((t) => !t.rowIndex || !named.has(t.rowIndex));
    if (more.length) left.set(why, [...(left.get(why) || []), ...more]);
  };
  const isBack = (t) => returnedThans.some((x) => x.rowIndex === t.rowIndex);
  const who = customer || 'the customer';
  const labelOf = (si) => (si.type === 'than' ? `${si.packageNo}/${si.thanNo}` : String(si.packageNo));
  const COUNT = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  // TRF-INT4 — undo the sale in the warehouse it was made in, so the revert
  // can never resurrect a same-numbered bale somewhere else.
  const storeOf = (si) => si.warehouse || aj.warehouse;
  const numberNow = (si) => baleRenumber.currentNumberFor(si, {
    moves, warehouse: storeOf(si), customer, customerNames: [...names], salesDate: aj.salesDate,
    at: approvalRow.resolvedAt || approvalRow.createdAt,
  });
  const undoItem = async (si) => {
    const siWh = storeOf(si);
    const loc = await numberNow(si);
    if (!loc.touched) {
      const pkgNo = si.packageNo;
      let rows = ['package', 'than'].includes(si.type) ? await inventoryRepository.findByPackage(pkgNo, { warehouse: siWh }) : [];
      if (si.type === 'than') {
        // One number can sit on two bales: the item's own row id says which one
        // it sold, else what this customer has, its design, what no other sale sold.
        const { uidOf } = require('./saleRestart');
        const own = (t) => !!uidOf(si.baleUid) && uidOf(t.baleUid) === uidOf(si.baleUid);
        const design = (v) => String(v || '').trim().toUpperCase();
        rows = rows.filter((t) => Number(t.thanNo) === Number(si.thanNo));
        const hisOwn = (t) => his.has(t.rowIndex) || !String(t.soldTo || '').trim();
        for (const fits of [own, (t) => t.status === 'sold', hisOwn, (t) => design(t.design) === design(si.design), (t) => !notOurs(t)]) {
          if (rows.length > 1 && rows.some(fits)) rows = rows.filter(fits);
        }
        rows = rows.slice(0, 1);
      }
      const sold = rows.filter((t) => t.status === 'sold');
      const mine = [];
      for (const t of sold) {
        // A row with no buyer on it goes back, as before.
        const why = !String(t.soldTo || '').trim() || await isCustomers(t.soldTo)
          ? notOurs(t) || (olderSale(t) ? ANOTHER_DAY : '') : BY_ANOTHER;
        if (why) leave(why, [t]); else mine.push(t);
      }
      if (!sold.length && !rows.some(isBack)) leave(`not found sold to ${who}`, [si]);
      if (si.type === 'package' && mine.length && mine.length === sold.length) {
        const undone = await stockEngine.returnPackage(pkgNo, { warehouse: siWh }, auth);
        returnedThans.push(...undone.map(asSold));
        return;
      }
      for (const t of mine) {
        const undone = await stockEngine.returnThan(t.packageNo, t.thanNo, { warehouse: siWh || t.warehouse, baleUid: t.baleUid || undefined }, auth);
        if (undone) returnedThans.push(asSold(undone));
      }
      return;
    }
    if (si.type !== 'package' && si.type !== 'than') return;
    const label = labelOf(si);
    const others = new Map(); // row → why it is not this sale's: named below
    /** Of these thans, the ones this sale can have sold to this customer; the others he has are kept to be named. */
    const oursAmong = async (rows, day = saleDay) => {
      const ours = [];
      for (const t of rows) {
        if (t.status !== 'sold' || !(await isCustomers(t.soldTo))) continue;
        const why = offDay(t, day) ? ANOTHER_DAY : notOurs(t); // sold on another day: not this sale's goods
        if (why) others.set(t.rowIndex, [t, why]); else ours.push(t);
      }
      return ours;
    };
    // EDB-2 review 2 — an item that carries its own bale_uid (a bundle item)
    // is found by it: ✏️ Edit Bale keeps the uid through a renumber, so the
    // uid is the exact row whatever number it carries now or the sale names.
    // A uid that finds nothing sold to this customer leaves the item alone
    // (never the numbers: another bale may hold them). A `BAL-LEGACY-<row>`
    // uid is a sheet position, not an identity, and is read as no uid.
    const uid = String(si.baleUid || '').trim();
    let mine = [];
    let tried;
    const hasUid = !!(uid && !uid.startsWith('BAL-LEGACY-'));
    if (!hasUid && loc.ambiguity === 'run' && Array.isArray(loc.identities) && loc.identities.length) {
      // Review 4, finding C — ONE run sold every bale of this number that
      // fits the sale: each is this sale's own goods. For each, under the
      // number it carries today, the rows sold to this customer on the sale's
      // day (the run's own day when the sale carries none).
      const up = (v) => String(v || '').trim().toUpperCase();
      // A bale is taken only when the thans sold to this customer that day
      // are EXACTLY the thans this run sold (its own movement row's count).
      // More of them means another sale of the same day sold some: which are
      // this sale's cannot be told, and nothing of the item is un-sold.
      let exact = true;
      for (const idn of loc.identities) {
        const day = saleDay || (/^\d{4}-\d{2}-\d{2}$/.test(String(idn.day || '')) ? idn.day : '');
        const rows = (await inventoryRepository.findByPackage(idn.baleNo, { warehouse: siWh }))
          .filter((t) => up(t.design) === up(idn.design)
            && (!idn.container || up(t.arrivalBatch) === up(idn.container))
            && (si.type !== 'than' || Number(t.thanNo) === Number(si.thanNo)));
        const own = await oursAmong(rows, day);
        if (si.type === 'package' && own.length !== (Number(idn.thans) || 0)) exact = false;
        mine.push(...own);
      }
      if (!exact) { mine = []; loc.ambiguity = 'sales'; }
      else tried = loc.identities.map((x) => x.baleNo).join(' and ');
    }
    if (!hasUid && !mine.length && !tried && (loc.ambiguity === 'sales' || loc.ambiguity === 'run')) {
      // Review 3, finding 2 — several bales of this number were sold to this
      // customer that day and the sale's approval time does not tell which is
      // its own (rows of different runs inside the window, or no window):
      // neither is un-sold.
      const n = Number(loc.bales) || 2;
      leave(`which of ${COUNT[n] || n} bales of this number sold to ${who} that day was this sale's could not be told`, [si]);
      logger.warn(`revertSaleBundle ${requestId}: ${si.type} ${label} @ ${siWh || '—'} — ${n} bales of this number sold to ${customer || '—'} that day, none singled out — left as it is`);
      return;
    }
    if (mine.length || tried) {
      // found above (one run sold every bale of this number)
    } else if (hasUid) {
      tried = `bale_uid ${uid}`;
      const all = await inventoryRepository.getAll();
      const up = (v) => String(v || '').trim().toUpperCase();
      const wh = up(siWh);
      let hits = all.filter((t) => String(t.baleUid || '').trim() === uid && (!wh || up(t.warehouse) === wh));
      // Legacy intake gave every THAN its own uid: a package item whose uid
      // names one row stands for that row's whole bale (same number, design
      // and container in that store).
      if (si.type === 'package' && hits.length === 1) {
        const h = hits[0];
        hits = all.filter((t) => t.packageNo === h.packageNo && up(t.design) === up(h.design)
          && up(t.arrivalBatch) === up(h.arrivalBatch) && up(t.warehouse) === up(h.warehouse));
      }
      mine = await oursAmong(hits.filter((t) => si.type !== 'than' || Number(t.thanNo) === Number(si.thanNo)));
    } else {
      // The number the bale carries now, the number the sale names, and —
      // when the history could not single the bale out — every number a
      // correction moved this one to, the newest first. The goods decide
      // among them: the rows sold to this customer ON THE SALE'S DAY first;
      // only when no number has such rows, the first with any of this
      // customer's whose sold date cannot be read (a row sold on ANOTHER day
      // is never this sale's — review 4, finding B). A sale with no day
      // keeps the older preference.
      let nums;
      if (loc.changed) nums = [loc.baleNo, si.packageNo];
      else if (!loc.ambiguous) nums = [si.packageNo];
      else {
        nums = [...baleRenumber.successors(moves, { packageNo: si.packageNo, design: si.design, warehouse: siWh }).reverse(),
          si.packageNo];
      }
      const candidates = [...new Set(nums.map((n) => String(n || '').trim()).filter(Boolean))];
      tried = candidates.join(' or ');
      let fallback = null;
      for (const n of candidates) {
        const rows = (await inventoryRepository.findByPackage(n, { warehouse: siWh }))
          .filter((t) => si.type !== 'than' || Number(t.thanNo) === Number(si.thanNo));
        const ours = await oursAmong(rows);
        if (!ours.length) continue;
        const sameDay = saleDay ? ours.filter((t) => soldDayOf(t) === saleDay) : [];
        if (sameDay.length) { mine = sameDay; fallback = null; break; }
        if (!fallback) fallback = ours;
      }
      if (!mine.length && fallback) mine = fallback;
    }
    for (const [t, why] of others.values()) leave(why, [t]);
    if (!mine.length) {
      if (!others.size) leave(`not found sold to ${who}`, [si]);
      logger.warn(`revertSaleBundle ${requestId}: ${si.type} ${label} @ ${siWh || '—'} not found sold to ${customer || '—'} under ${tried} — left as it is`);
      return;
    }
    for (const t of mine) {
      const undone = await stockEngine.returnThan(t.packageNo, t.thanNo, { warehouse: t.warehouse, baleUid: t.baleUid || undefined }, auth);
      if (undone) returnedThans.push(asSold(undone));
    }
  };
  // FIX-RETURNBOOKS — the goods go back item by item. When Google refuses one
  // on the way, what is already back is reversed below and the rest is named:
  // thrown away here, the customer stayed charged for goods on our shelf.
  // Refused at the first item, nothing has moved and the request waits.
  let inDoubt = '';
  for (const [at, si] of aj.items.entries()) {
    try { await undoItem(si); } catch (e) {
      const unsure = isInDoubt(e) ? e.rows : [];
      if (!returnedThans.length && !unsure.length) throw e;
      logger.error(`revertSaleBundle ${requestId}: stopped at ${labelOf(si)}, ${returnedThans.length} than(s) back: ${e.message}`);
      // Of what it did not reach, only this sale's own goods are for ↩️ Return
      // goods to bring back: a bale can hold another buyer's or another sale's.
      const { coversRow } = require('./saleRestart');
      const whyNot = (t) => (his.has(t.rowIndex) ? notOurs(t) || (olderSale(t) ? ANOTHER_DAY : '') : BY_ANOTHER);
      const notReached = [];
      for (const x of aj.items.slice(at)) {
        const now = (await numberNow(x)).baleNo;
        const all = stock.filter((t) => !isBack(t) && [x.packageNo, now].some((packageNo) => coversRow({ ...x, packageNo }, aj, t)));
        const rows = all.filter((t) => !unsure.some((u) => u.rowIndex === t.rowIndex));
        notReached.push({ x, now, all, rows, mine: rows.filter((t) => !whyNot(t)) });
      }
      if (unsure.length) {
        const owed = returnCreditFor({}, unsure.map(asSold)).amount;
        if (!returnedThans.length) throw stillWaits(e, who, owed, notReached.some((n) => n.mine.length));
        inDoubt = lookFirst(e, who, owed, { ifNot: 'bring it back with ↩️ Return goods' });
      }
      for (const { x, now, all, rows, mine } of notReached) {
        rows.filter(whyNot).forEach((t) => leave(whyNot(t), [t]));
        if (mine.length) leave('not saved, use ↩️ Return goods for them', mine.length === all.length && now === String(x.packageNo) ? [x] : mine); // by the number it carries today
        else if (!all.length) leave(`not found sold to ${who}`, [x]);
      }
      break;
    }
  }
  const skipped = [...left].map(([why, goods]) => `${perBale(goods)} (${why})`);
  if (!returnedThans.length) {
    return { ok: false, message: skipped.length ? `Nothing was reverted: ${skipped.join('; ')}.` : 'No sold items found to revert.' };
  }
  const byDesign = {};
  for (const t of returnedThans) {
    const key = (t.design || '').trim() || 'unknown';
    if (!byDesign[key]) byDesign[key] = [];
    byDesign[key].push(t);
  }
  const accountingService = require('./accountingService');
  // CUS-2 — the original sale's customer (admin-assigned at approval) rides
  // on the reversal so the credit lands on their statement, not anonymously.
  const revCust = await resolveReturnCustomer(customer);
  const failed = []; // FIX-RETURNBOOKS — a refused reversal is told, never passed over
  for (const [design, rows] of Object.entries(byDesign)) {
    const g = returnCreditFor({}, rows); // RET-9 — each than at its own rate, not the first one's for all
    if (g.yards > 0) {
      try {
        await accountingService.recordReturn({ yards: g.yards, pricePerYard: g.rate, packageNo: rows[0].packageNo, design, shade: rows[0].shade || '', userId, txnId: `REVERT-${requestId}-${design}`, customer: revCust.name, customerId: aj.customerId || revCust.id });
      } catch (e) {
        failed.push({ design, amount: g.amount, error: e }); // and on with the other designs
      }
    }
  }
  return { ok: true, revertedThans: returnedThans.length, back: returnedThans, stores: [...new Set(returnedThans.map((t) => t && t.warehouse).filter(Boolean))], ...(skipped.length ? { skipped, customer } : {}), ...(inDoubt ? { inDoubt } : {}), ...(failed.length ? { failed } : {}) };
}

async function getWarehouses() {
  return inventoryRepository.getWarehouses();
}

module.exports = {
  _internals: { returnCreditFor, paymentApproverPair, getPricePerYard }, // RET-3 — pure helper, pinned by smoke S54.15; APR-NAME — the payment pair; RET-9 — the debit's own pricing
  checkStock,
  getPackageSummary,
  listPackages,
  sellThan,
  sellPackage,
  returnThan,
  returnPackage,
  updatePrice,
  executeApprovedAction,
  rejectApproval,
  revertSaleBundle,
  getWarehouses,
};
