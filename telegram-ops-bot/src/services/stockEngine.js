'use strict';

/**
 * stockEngine — STK-E1 (owner-approved plan, specs/DATA-INTEGRITY_PLAN.md §3).
 *
 * THE one door to stock state. The 07-Aug audit counted 19 doors that
 * could flip an Inventory row's Status/Warehouse, each re-implementing
 * the safety rules itself — and every recent stock bug was one door
 * forgetting one rule (/revert_packages logging corrections as customer
 * returns being the canonical example).
 *
 * From STK-E1 on, EVERY stock mutation passes through here and must
 * declare two things:
 *
 *   event      what physically happened — sale · return · correction ·
 *              dispatch · receive · reject · repair · intake · rename
 *   authority  who authorised it — an approval requestId, an admin's
 *              userId, or a named system job (boot repair, CLI import)
 *
 * The engine validates both, then delegates to the repository writers,
 * which are PRIVATE to it: smoke S53 lints that no other file under src/
 * calls them, so a new door cannot appear by accident. The engine adds no
 * business logic of its own — approval gating stays in risk/evaluate +
 * the queue, exactly as before.
 *
 * Movement-log kinds are derived from the event, so a caller can no
 * longer write a `return` movement while meaning a correction.
 */

const inventoryRepository = require('../repositories/inventoryRepository');

const EVENTS = new Set([
  'sale', 'return', 'correction', 'dispatch', 'receive', 'reject',
  'repair', 'intake', 'rename',
]);

/**
 * @typedef {{event:string, approvalId?:string, adminId?:string, system?:string}} Authority
 */

/** Refuse any mutation that does not name its event and its authority. */
function assertAuthority(op, auth) {
  if (!auth || typeof auth !== 'object') {
    throw new Error(`stockEngine.${op}: authority required ({event, approvalId|adminId|system})`);
  }
  if (!EVENTS.has(auth.event)) {
    throw new Error(`stockEngine.${op}: unknown event '${auth.event}'`);
  }
  if (!auth.approvalId && !auth.adminId && !auth.system) {
    throw new Error(`stockEngine.${op}: no authority given (approvalId, adminId or system)`);
  }
  return auth;
}

/** The movement-log actor string for an authority. */
function userOf(auth) {
  return String(auth.adminId || auth.system || `approval:${auth.approvalId}`);
}

/**
 * STK-PG Phase 1 — the SHADOW ledger write. Because the engine is the ONE
 * door (S53), this single hook mirrors every stock mutation into Postgres
 * stock_events alongside the Sheets writes. Best-effort by contract: the
 * repository never throws, PG-off is a no-op, and the sheet remains the
 * source of truth until the owner's explicit flip decision
 * (specs/STK-PG_PHASE1.md).
 */
async function shadow(rows, auth, meta = {}) {
  try {
    const stockEventsRepository = require('../repositories/stockEventsRepository');
    await stockEventsRepository.record((rows || []).filter(Boolean), {
      event: auth.event,
      authority: auth.approvalId ? 'approval' : (auth.adminId ? 'admin' : 'system'),
      approvalId: auth.approvalId || '',
      actor: userOf(auth),
      ...meta,
    });
  } catch (_) { /* shadow must never disturb the real write */ }
}

/* ── available → sold ─────────────────────────────────────────────────── */

async function sellThan(packageNo, thanNo, customer, salesDate, opts, auth) {
  assertAuthority('sellThan', auth);
  const result = await inventoryRepository.markThanSold(packageNo, thanNo, customer, salesDate,
    { ...opts, user: userOf(auth) });
  if (result) await shadow([result], auth, { customer, businessDay: require('./baleMovementLog').businessDay(salesDate) });
  return result;
}

async function sellPackage(packageNo, customer, salesDate, opts, auth) {
  assertAuthority('sellPackage', auth);
  const results = await inventoryRepository.markPackageSold(packageNo, customer, salesDate,
    { ...opts, user: userOf(auth) });
  if (results && results.length) await shadow(results, auth, { customer, businessDay: require('./baleMovementLog').businessDay(salesDate) });
  return results;
}

/**
 * QTA-1 — every item of one approved sale in ONE write (see
 * inventoryRepository.markItemsSold). One shadow record for the lot.
 */
async function sellItems(items, customer, salesDate, opts, auth) {
  assertAuthority('sellItems', auth);
  const result = await inventoryRepository.markItemsSold(items, customer, salesDate,
    { ...(opts || {}), user: userOf(auth) });
  if (result && result.rows && result.rows.length) {
    // One shadow per warehouse: stock_events groups a call by bale identity
    // alone (see markItemsSold's movement split).
    for (const group of inventoryRepository.groupByWarehouse(result.rows)) {
      await shadow(group, auth, { customer, businessDay: require('./baleMovementLog').businessDay(salesDate) });
    }
  }
  return result;
}

/* ── sold → available ─────────────────────────────────────────────────── */

/** The movement kind comes from the EVENT — a correction can never pose
 *  as a customer return again (RET-2). */
function returnKind(op, auth) {
  if (auth.event === 'return') return 'return';
  if (auth.event === 'correction') return 'correction';
  throw new Error(`stockEngine.${op}: event must be 'return' or 'correction', got '${auth.event}'`);
}

/**
 * EDB-4 (20-Dec-2026) — an admin's DIRECT un-sell (no approved request
 * behind it: today the typed /revert_packages) asks the freeze first, as
 * every stock change that is not an approval does. A bale named by a
 * waiting bale switch or sale correction keeps its rows until that request
 * is decided: a sale correction's bale HAS sold rows, so "sold rows only"
 * no longer keeps this door away from a held bale. An approved request was
 * asked by the executor before it ran (baleSwitch.freezeProblem). A queue
 * that cannot be read is a refusal: nothing is un-sold on a guess.
 * RET-9 — and the goods of a sale that stopped half-way and still waits stay
 * where they are: its next Approve finishes it from its own list of them.
 */
async function assertNotHeld(packageNo, opts, auth) {
  if (!auth || auth.approvalId) return;
  const held = await require('./baleSwitch').frozenProblem([packageNo], (opts && opts.warehouse) || '', { verb: 'reverted' });
  if (held) throw new Error(held.message);
  const { soldBy } = require('./saleGoods').read(await require('../repositories/approvalQueueRepository').getAllWithRowIndex());
  const sale = (await inventoryRepository.findByPackage(packageNo, { warehouse: opts && opts.warehouse }))
    .map(soldBy).find((s) => s && s.status === 'pending' && s.action === 'sale_bundle'); // a single door has no second run
  if (sale) throw new Error(`Nothing was reverted: ${require('./approvalCards').shortRequestRef(sale.id)} sold bale ${packageNo} and still waits. ✅ Approve finishes it; ↩️ Revert this sale undoes it after that.`);
}

async function returnThan(packageNo, thanNo, opts, auth) {
  assertAuthority('returnThan', auth);
  const kind = returnKind('returnThan', auth);
  await assertNotHeld(packageNo, opts, auth);
  const result = await inventoryRepository.markThanAvailable(packageNo, thanNo,
    { ...opts, kind, user: userOf(auth) });
  if (result) {
    await shadow([result], auth, {
      customer: result.soldToPrior || '',
      businessDay: require('./baleMovementLog').businessDay(opts && opts.on),
    });
  }
  return result;
}

async function returnPackage(packageNo, opts, auth) {
  assertAuthority('returnPackage', auth);
  const kind = returnKind('returnPackage', auth);
  await assertNotHeld(packageNo, opts, auth);
  const results = await inventoryRepository.markPackageAvailable(packageNo,
    { ...opts, kind, user: userOf(auth) });
  if (results && results.length) {
    // A batch can span buyers (recycled numbers, RET-2) — one shadow event
    // per buyer keeps the customer column truthful.
    const byBuyer = new Map();
    for (const r of results) {
      const b = String(r.soldToPrior || '');
      if (!byBuyer.has(b)) byBuyer.set(b, []);
      byBuyer.get(b).push(r);
    }
    for (const [buyer, rows] of byBuyer) {
      await shadow(rows, auth, {
        customer: buyer,
        businessDay: require('./baleMovementLog').businessDay(opts && opts.on),
      });
    }
  }
  return results;
}

/**
 * QTA-2 — RESTART a half-done sale: the rows its earlier run flipped go back
 * to available in ONE write (inventoryRepository.markRowsAvailable) so the
 * whole request can be sold afresh by sellItems. BaleMovements records it as
 * kind `restart` (no ledger reads it as a return or an erased sale — the
 * same pass re-sells the rows); the stock_events shadow, whose event list is
 * closed, records the state change as a `correction`. One shadow per warehouse.
 */
async function restartSaleRows(rows, opts, auth) {
  assertAuthority('restartSaleRows', auth);
  if (auth.event !== 'correction') {
    throw new Error(`stockEngine.restartSaleRows: event must be 'correction', got '${auth.event}'`);
  }
  return rowsBack(rows, { ...(opts || {}), kind: 'restart' }, auth);
}

/** RET-9 — the goods of one sale back from its customer, in ONE write: every one of these rows, or none. */
async function returnRows(rows, opts, auth) {
  assertAuthority('returnRows', auth);
  return rowsBack(rows, { ...(opts || {}), kind: returnKind('returnRows', auth), whole: true }, auth);
}

async function rowsBack(rows, opts, auth) {
  const result = await inventoryRepository.markRowsAvailable(rows, { ...opts, user: userOf(auth) });
  if (result && result.restored && result.restored.length) {
    for (const group of inventoryRepository.groupByWarehouse(result.restored)) {
      await shadow(group, auth, {
        customer: group[0].soldToPrior || '',
        businessDay: require('./baleMovementLog').businessDay(opts && opts.on),
      });
    }
  }
  return result;
}

/* ── transfers: available ⇄ in_transit ────────────────────────────────── */

async function transition(packageNos, fromStatus, toStatus, toWarehouse, opts, auth) {
  assertAuthority('transition', auth);
  if (!['dispatch', 'receive', 'reject', 'repair'].includes(auth.event)) {
    throw new Error(`stockEngine.transition: event must be a transfer event, got '${auth.event}'`);
  }
  const flipped = await inventoryRepository.transitionBales(packageNos, fromStatus, toStatus, toWarehouse,
    { ...opts, kind: auth.event === 'repair' ? 'transfer' : auth.event, user: userOf(auth) });
  if (flipped && flipped.length) {
    await shadow(flipped, auth, {
      businessDay: require('./baleMovementLog').businessDay(opts && opts.on),
      warehouseFrom: (opts && opts.fromWarehouse) !== undefined ? opts.fromWarehouse : undefined,
      warehouseTo: toWarehouse || undefined,
    });
  }
  return flipped;
}

/* ── births: intake ───────────────────────────────────────────────────── */

async function intakeBale(baleRows, auth, opts = {}) {
  assertAuthority('intakeBale', auth);
  if (auth.event !== 'intake') throw new Error(`stockEngine.intakeBale: event must be 'intake', got '${auth.event}'`);
  // PL-3b — `opts.confirm`: a whole container is written once and checked (see appendBale).
  const persisted = await inventoryRepository.appendBale(baleRows, { confirm: !!opts.confirm });
  await shadow(baleRows, auth, {
    businessDay: require('./baleMovementLog').businessDay(baleRows && baleRows[0] && baleRows[0].dateReceived),
  });
  return persisted;
}

async function intakeThans(rows, auth) {
  assertAuthority('intakeThans', auth);
  if (auth.event !== 'intake') throw new Error(`stockEngine.intakeThans: event must be 'intake', got '${auth.event}'`);
  const count = await inventoryRepository.appendThans(rows);
  await shadow(rows, auth, {
    businessDay: require('./baleMovementLog').businessDay(rows && rows[0] && rows[0].dateReceived),
  });
  return count;
}

/* ── warehouse rename (column I rewrite — a label, not a movement) ────── */

async function renameWarehouse(oldName, newName, auth) {
  assertAuthority('renameWarehouse', auth);
  if (auth.event !== 'rename') throw new Error(`stockEngine.renameWarehouse: event must be 'rename', got '${auth.event}'`);
  return inventoryRepository.renameWarehouse(oldName, newName);
}

module.exports = {
  sellThan, sellPackage, sellItems, restartSaleRows, returnRows, returnThan, returnPackage,
  transition, intakeBale, intakeThans, renameWarehouse,
  _internals: { EVENTS, assertAuthority, userOf, shadow },
};
