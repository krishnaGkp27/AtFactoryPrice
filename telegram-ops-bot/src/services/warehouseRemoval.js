'use strict';

/**
 * WH-R1 (owner, 20-Dec-2026) — removing a warehouse, and restoring it.
 *
 * A removed warehouse is ONE Settings mark (services/warehouseRegistry);
 * no sheet row is deleted or rewritten. This module holds:
 *   - the guard (`judge`): may this store be removed now? Eight fresh strict
 *     reads; a read that fails is never "nothing there".
 *   - the arrival check (`arrivalProblem`): an approval that would land
 *     goods at, or assign, a removed store is refused.
 *   - the executor (`applyApproved`) of remove_warehouse / restore_warehouse.
 *   - the notice (`tellGoodsBack`) when goods come back to a removed store.
 * Repositories are required at call time (smoke stubModule).
 */

const TRANSFER_ACTIONS = new Set(['transfer_stock', 'transfer_than', 'transfer_package', 'transfer_batch']);
const WH_NAME_ACTIONS = new Set(['add_warehouse', 'rename_warehouse', 'remove_warehouse', 'restore_warehouse']);
const OWN_ACTIONS = new Set(['remove_warehouse', 'restore_warehouse']);
const AFTER_APPLY_HINT = 'Tap ✅ Approve again: the change is already written, so it only closes the request.';
const SHEETS = ['ApprovalQueue', 'Inventory', 'CatalogStock', 'Users', 'Departments', 'Customers', 'Settings', 'PendingUsers'];
const MAX_REFS = 6;
const MAX_ONLY_STORE = 5;
const MAX_ROWS = 5;

const reg = () => require('./warehouseRegistry');
const cardsMod = () => require('./warehouseRemovalCards');
const str = (v) => String(v == null ? '' : v).trim();

function shortRequestRef(id) { return require('./approvalCards').shortRequestRef(id); }
function shortTransferRef(id) { return require('./approvalCards').shortTransferRef(id); }

// ── reads ───────────────────────────────────────────────────────────────

/**
 * Every read the guard needs, each fresh and strict: ApprovalQueue first (a
 * request still waiting blocks; one already approved has written its rows
 * before the later reads), then the other seven together.
 * @returns {Promise<{data: object, failed: string[]}>}
 */
async function readAll() {
  const failed = [];
  const data = {};
  try { data.pending = await require('../repositories/approvalQueueRepository').getAllPending(); } catch (_) { failed.push('ApprovalQueue'); }
  const reads = {
    Inventory: async () => {
      const inv = require('../repositories/inventoryRepository');
      const raw = await require('../repositories/sheetsClient').readRange('Inventory', 'A2:W');
      const all = (raw || []).map((r, i) => inv.parseRow(r, i + 2));
      return {
        rows: all.filter((r) => r.packageNo || r.design),
        blank: all.filter((r) => !(r.packageNo || r.design) && r.warehouse),
      };
    },
    CatalogStock: async () => { const c = require('../repositories/catalogStockRepository'); c.invalidateCache(); return c.getAllStrict(); },
    Users: async () => { const u = require('../repositories/usersRepository'); u.invalidateCache(); return u.getAll(); },
    Departments: async () => { const d = require('../repositories/departmentsRepository'); d.invalidateCache(); return d.getAll(); },
    Customers: async () => { const c = require('../repositories/customersRepository'); c.invalidateCache(); return c.getAll(); },
    Settings: async () => require('../repositories/settingsRepository').getAllFresh(),
    PendingUsers: async () => require('../repositories/pendingUsersRepository').getAllStrict(),
  };
  const names = Object.keys(reads);
  const res = await Promise.allSettled(names.map((n) => reads[n]()));
  res.forEach((r, i) => { if (r.status === 'fulfilled') data[names[i]] = r.value; else failed.push(names[i]); });
  return { data, failed };
}

// ── the guard ───────────────────────────────────────────────────────────

/**
 * May `name` be removed now? On fresh strict reads; `exceptRequestId` = the
 * request that asks (the executor leaves itself out).
 * @param {string} name
 * @returns {Promise<{unreadable:boolean, name:string, key:string, blocked:boolean,
 *   blockers:Array<{code:string,line:string}>, facts:object|null, spellings:string[], failed?:string[]}>}
 */
async function judge(name, { exceptRequestId = '' } = {}) {
  if (typeof name !== 'string') throw new TypeError('warehouseRemoval.judge(name: string, { exceptRequestId })');
  const k = reg().key(name);
  const { data, failed } = await readAll();
  if (failed.length) return { unreadable: true, name, key: k, failed, blocked: true, blockers: [], facts: null, spellings: [] };
  return judgeFrom({
    name, key: k, exceptRequestId,
    rows: data.Inventory.rows, blank: data.Inventory.blank, pending: data.pending, catalogue: data.CatalogStock,
    users: data.Users, departments: data.Departments, customers: data.Customers, settings: data.Settings,
    linked: data.PendingUsers,
    adminIds: (require('../config').access.adminIds || []).map((x) => String(x).trim()),
  });
}

const plural = (n, one, many) => (n === 1 ? one : many);

function refList(refs) {
  const shown = refs.slice(0, MAX_REFS).join(', ');
  return refs.length > MAX_REFS ? `${shown}, and ${refs.length - MAX_REFS} more` : shown;
}

function rowList(nums) {
  const shown = nums.slice(0, MAX_ROWS);
  const rest = nums.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  if (shown.length === 1) return String(shown[0]);
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/**
 * The pure guard over data already read (see judge).
 * @param {object} d { name, key, exceptRequestId, rows, blank, pending, catalogue,
 *   users, departments, customers, settings, linked, adminIds }
 */
function judgeFrom(d) {
  const R = reg();
  const K = R.key;
  const unit = require('./unitDisplayService');
  const auth = require('../middlewares/auth');
  const isHusk = require('../repositories/customersRepository').isHusk;
  const name = String(d.name == null ? '' : d.name);
  const key = d.key || K(name);
  const at = (w) => !!key && K(w) === key;
  const rows = d.rows || [];
  const blank = d.blank || [];
  const removed = R.fromSettings(d.settings || {});

  // 1. Inventory
  const statusOf = (r) => String((r && r.status) || '').trim().toLowerCase();
  const here = rows.filter((r) => at(r.warehouse));
  const live = here.filter((r) => statusOf(r) !== 'sold');
  const shelf = live.filter((r) => statusOf(r) === 'available' || statusOf(r) === '');
  const road = live.filter((r) => statusOf(r) === 'in_transit');
  const unusual = live.filter((r) => !['available', '', 'in_transit'].includes(statusOf(r)));
  const blankLive = blank.filter((r) => at(r.warehouse) && statusOf(r) !== 'sold');
  const roster = unit.buildBaleRoster(rows);
  const qty = (rs) => (rs.length ? unit.formatQty(rs.map((r) => ({ ...r, warehouse: key })), { holding: true, roster }) : '');

  // 2. Transfers and other waiting requests
  const transfers = [];
  const requests = [];
  const unreadableRequests = [];
  for (const p of d.pending || []) {
    if (!p || (d.exceptRequestId && String(p.requestId) === String(d.exceptRequestId))) continue;
    const aj = p.actionJSON;
    if (!aj || typeof aj !== 'object' || Array.isArray(aj) || !aj.action) { unreadableRequests.push(shortRequestRef(p.requestId)); continue; }
    if (TRANSFER_ACTIONS.has(aj.action)) {
      const from = K(aj.from || aj.fromWarehouse);
      const to = K(aj.to || aj.toWarehouse || aj.warehouse);
      if (from === key || to === key) transfers.push({ ref: shortTransferRef(p.requestId), toHere: to === key, onRoad: aj.stage === 'in_transit' });
      continue;
    }
    if (requestNamesStore(aj, key)) requests.push(shortRequestRef(p.requestId));
  }

  // 3. Catalogue books
  const cat = (d.catalogue || []).filter((r) => at(r.warehouse));
  const pos = (v) => Math.max(0, Number(v) || 0);
  const booksInOffice = cat.reduce((s, r) => s + pos(r.in_office_qty), 0);
  const booksOut = cat.reduce((s, r) => s + pos(r.with_customers_qty) + pos(r.with_marketers_qty), 0);

  // 4. People: an only store counts the person's LIVE stores (removed ones are not theirs any more)
  const admins = new Set((d.adminIds || []).map(String));
  const byId = new Map();
  for (const u of (d.users || []).filter((x) => auth.isActiveRow(x))) {
    const id = String(u.user_id);
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(u);
  }
  const onlyStore = [];
  let employees = 0;
  for (const [id, mine] of byId) {
    if (admins.has(id) || mine.some((u) => auth.isSheetAdminRow(u))) continue;
    const keys = new Set(mine.flatMap((u) => u.warehouses || []).map(K).filter(Boolean)
      .filter((k) => !removed.has(k) || k === key));
    if (!keys.has(key)) continue;
    if (keys.size === 1) onlyStore.push(mine.map((u) => str(u.name)).find(Boolean) || id);
    else employees += 1;
  }
  const departments = (d.departments || []).filter((x) => String(x.status || 'active').trim().toLowerCase() === 'active'
    && (x.warehouses || []).some(at)).length;
  const settings = d.settings || {};
  const branchKeys = Object.keys(settings).filter((k) => /^BRANCH_WAREHOUSES\./i.test(k)
    && String(settings[k] == null ? '' : settings[k]).split(',').some(at));

  // 5. Customers and linked people
  const customers = (d.customers || []).filter((c) => !isHusk(c) && (c.stores || []).some(at)).length;
  const linkedPinned = (d.linked || []).filter((l) => String(l.status || '').trim().toLowerCase() === 'linked'
    && at(l.pinned_warehouse)).length;
  const soldRows = here.length - live.length;

  // 6. Other spellings of the name
  const tidy = R.tidy;
  const seen = new Set();
  const spellings = [];
  const listed = String(settings.WAREHOUSE_LIST == null ? '' : settings.WAREHOUSE_LIST).split(',');
  for (const w of [...rows.map((r) => r.warehouse), ...blank.map((r) => r.warehouse), ...listed, ...cat.map((r) => r.warehouse)]) {
    const t = tidy(w);
    if (!t || !at(t) || t === tidy(name) || seen.has(t)) continue;
    seen.add(t);
    spellings.push(t);
  }

  // Blockers, in the order the card prints them
  const blockers = [];
  const add = (code, line) => blockers.push({ code, line });
  if (shelf.length) add('shelf', `🔒 ${qty(shelf)} on the shelf`);
  const roadTransfers = road.length ? transfers.filter((t) => t.toHere && t.onRoad) : [];
  if (road.length) {
    const refs = roadTransfers.map((t) => t.ref);
    add('road', `🔒 ${qty(road)} on the road${refs.length ? ` (${plural(refs.length, 'transfer', 'transfers')} ${refs.join(', ')})` : ''}`);
  }
  if (unusual.length) add('unusual', `🔒 ${unusual.length} ${plural(unusual.length, 'row with an unusual status', 'rows with an unusual status')}`);
  if (blankLive.length) {
    const nums = blankLive.map((r) => r.rowIndex);
    add('blank', `🔒 ${nums.length} ${plural(nums.length, 'row', 'rows')} with no bale number or design (${plural(nums.length, 'row', 'rows')} ${rowList(nums)})`);
  }
  const otherTransfers = transfers.filter((t) => !roadTransfers.includes(t));
  if (otherTransfers.length) add('transfer', `🔒 Open ${plural(otherTransfers.length, 'transfer', 'transfers')} ${otherTransfers.map((t) => t.ref).join(', ')}`);
  const allRefs = [...requests, ...unreadableRequests];
  if (allRefs.length) add('requests', `🔒 ${allRefs.length} waiting ${plural(allRefs.length, 'request names', 'requests name')} it: ${refList(allRefs)}`);
  if (booksInOffice > 0) add('books', `🔒 ${booksInOffice} catalogue ${plural(booksInOffice, 'book is', 'books are')} counted there`);
  onlyStore.slice(0, MAX_ONLY_STORE).forEach((p) => add('only_store', `🔒 ${p}'s only store is ${name}`));
  if (onlyStore.length > MAX_ONLY_STORE) {
    const n = onlyStore.length - MAX_ONLY_STORE;
    add('only_store', `🔒 and ${n} more ${plural(n, 'person has', 'people have')} it as their only store`);
  }
  const bad = R.nameProblem(name);
  if (bad) add('name', `🔒 ${bad}`);

  return {
    unreadable: false,
    name,
    key,
    blocked: blockers.length > 0,
    blockers,
    facts: {
      shelf: qty(shelf), road: qty(road), unusualRows: unusual.length, blankRows: blankLive.map((r) => r.rowIndex),
      transfers, requests, unreadableRequests, booksInOffice, booksOut, onlyStore,
      employees, customers, departments, branchKeys, linkedPinned, soldRows, removed: removed.has(key), spellings,
    },
    spellings,
  };
}

/** Does this waiting request name the store `key`? Pure. */
function requestNamesStore(aj, key) {
  if (!key || !aj || typeof aj !== 'object') return false;
  const K = reg().key;
  const hit = (v) => typeof v === 'string' && K(v) === key;
  const each = (list, f) => (Array.isArray(list) ? list : []).some((x) => x && f(x));
  const strs = (list) => each(list, (x) => (typeof x === 'string' ? hit(x) : hit(x.warehouse) || hit(x.name)));
  return hit(aj.warehouse) || hit(aj.from) || hit(aj.to) || hit(aj.toWarehouse) || hit(aj.fromWarehouse)
    || hit(aj.returnWarehouse)
    || !!(aj.filters && typeof aj.filters === 'object' && hit(aj.filters.warehouse))
    || each(aj.items, (x) => hit(x.warehouse)) || each(aj.bales, (x) => typeof x === 'object' && hit(x.warehouse))
    || each(aj.returnItems, (x) => hit(x.warehouse))
    || each(aj.counts, (x) => hit(x.place)) || each(aj.holdings, (x) => hit(x.place)) || each(aj.inbound, (x) => hit(x.place))
    || strs(aj.warehouses) || strs(aj.stores)
    || (WH_NAME_ACTIONS.has(aj.action) && (hit(aj.name) || hit(aj.oldName) || hit(aj.newName)));
}

/**
 * What every store holds, by key (the door's chips). Pure.
 * @param {Array<object>} rows Inventory rows
 * @returns {Map<string, {name:string, spellings:string[], shelf:{bales:number,thans:number},
 *   road:{bales:number,thans:number}, live:number}>}
 */
function holdingsByStore(rows) {
  const R = reg();
  const unit = require('./unitDisplayService');
  const list = rows || [];
  const roster = unit.buildBaleRoster(list);
  const groups = new Map();
  for (const r of list) {
    const k = R.key(r && r.warehouse);
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, { rows: [], counts: new Map() });
    const g = groups.get(k);
    g.rows.push(r);
    const t = R.tidy(r.warehouse);
    g.counts.set(t, (g.counts.get(t) || 0) + 1);
  }
  const out = new Map();
  const statusOf = (r) => String((r && r.status) || '').trim().toLowerCase();
  for (const [k, g] of groups) {
    const spellings = [...g.counts.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0], 'en')).map((e) => e[0]);
    const as = (rs) => rs.map((r) => ({ ...r, warehouse: k }));
    const shelfRows = g.rows.filter((r) => ['available', ''].includes(statusOf(r)));
    const roadRows = g.rows.filter((r) => statusOf(r) === 'in_transit');
    out.set(k, {
      name: spellings[0],
      spellings,
      shelf: unit.countQty(as(shelfRows), { holding: true, roster }),
      road: unit.countQty(as(roadRows), { holding: true, roster }),
      live: g.rows.filter((r) => statusOf(r) !== 'sold').length,
    });
  }
  return out;
}

/** The waiting remove / restore request for this key (one at a time per name), or null. Pure. */
function openFor(key, pending, { exclude } = {}) {
  const K = reg().key;
  const hit = (pending || []).find((p) => p && p.actionJSON && OWN_ACTIONS.has(p.actionJSON.action)
    && (!exclude || String(p.requestId) !== String(exclude))
    && !!key && K(p.actionJSON.name) === key);
  return hit ? { requestId: hit.requestId, action: hit.actionJSON.action, user: hit.user, createdAt: hit.createdAt } : null;
}

/** Two different Railway ADMIN_IDS admins: the asker and the approver. Null when they are. */
function pairProblem(askerId, approverId, verb) {
  const admins = (require('../config').access.adminIds || []).map((x) => String(x).trim());
  const a = str(askerId);
  const b = str(approverId);
  if (!a || !admins.includes(a)) return `Nothing was changed: the person who asked for this warehouse ${verb} is not on the bot's own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list asks again.`;
  if (!b || a === b || !admins.includes(b)) return `Nothing was changed: a warehouse ${verb} needs a second admin from the bot's own admin list (Railway ADMIN_IDS).`;
  return null;
}

// ── arrival ─────────────────────────────────────────────────────────────

const RESTORE_PATH = '🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse';
const RECEIVE_WORDS = (w) => `🔒 ${w} was removed, so nothing was received. ❌ Reject this request, or restore the warehouse first (${RESTORE_PATH}) and approve again.`;
const UNREADABLE_MARK = 'Nothing was changed: the list of removed warehouses could not be read just now. Tap ✅ Approve again in a minute.';

/** action → the store names an approval would land goods at, or assign. */
const ARRIVAL = {
  receive_goods: (aj) => [aj.warehouse],
  bulk_receive_goods: (aj) => [aj.warehouse],
  set_unit_display: (aj) => [aj.warehouse],
  add_user: (aj) => (Array.isArray(aj.warehouses) ? aj.warehouses : []),
  add_contact: (aj) => ((aj.destination || (aj.type === 'customer' ? 'customer' : 'contact')) === 'customer' && Array.isArray(aj.stores) ? aj.stores : []),
  catalog_entry: (aj) => catalogueLines(aj).map((x) => x.place),
  // WH-R1 — a blank return place falls back to each ledger row's own place
  // (catalogueReturn.plan); the request carries those places on its items.
  catalog_return: (aj) => (str(aj.returnWarehouse) ? [aj.returnWarehouse]
    : (Array.isArray(aj.returnItems) ? aj.returnItems : []).map((x) => x && x.warehouse)),
  add_warehouse: (aj) => [aj.name],
  rename_warehouse: (aj) => [aj.oldName, aj.newName],
};

function catalogueLines(aj) {
  return [...(Array.isArray(aj.counts) ? aj.counts : []), ...(Array.isArray(aj.holdings) ? aj.holdings : []), ...(Array.isArray(aj.inbound) ? aj.inbound : [])]
    .filter((x) => x && typeof x === 'object');
}

const WORDS = {
  receive_goods: RECEIVE_WORDS,
  bulk_receive_goods: RECEIVE_WORDS,
  set_unit_display: (w) => `🔒 ${w} was removed, so its display unit is not changed. ❌ Reject this request, or restore the warehouse first.`,
  add_user: (w) => `Nothing was changed: ${w} was removed as a warehouse. ❌ Reject this request and add the person again without it.`,
  add_contact: (w) => `Nothing was created: the store on this request, ${w}, was removed. ❌ Reject it and add the customer again with another store, or place them later.`,
  catalog_entry: (w, aj, removed) => {
    const K = reg().key;
    const lines = catalogueLines(aj).filter((x) => typeof x.place === 'string' && removed.has(K(x.place)))
      .map((x) => x.line).filter((n) => n != null && String(n).trim() !== '');
    return `Nothing was saved: ${w} was removed${lines.length ? ` (${plural(lines.length, 'line', 'lines')} ${lines.join(', ')})` : ''}. ❌ Reject this entry and send it again without those lines.`;
  },
  catalog_return: (w) => `Nothing was changed: the catalogues would return to ${w}, which was removed. ❌ Reject this return and raise it again to another place.`,
  add_warehouse: (w) => `Nothing was changed: ${w} was removed as a warehouse. ❌ Reject this request and use ↩️ Restore a removed warehouse (🏭 Warehouses → ➖ Remove Warehouse).`,
  rename_warehouse: (w) => `Nothing was changed: ${w} was removed as a warehouse, so nothing is renamed. ❌ Reject this request.`,
};

/** The store names this request would land goods at, or assign (sync; empty = no read needed). */
function arrivalNames(aj) {
  const pick = ARRIVAL[aj && aj.action];
  if (!pick) return [];
  const R = reg();
  try { return pick(aj).filter((n) => typeof n === 'string' && R.key(n)); } catch (_) { return []; }
}

/**
 * Would approving this request land goods at, or assign, a removed store?
 * No Settings read for any other action, nor for a request naming no store.
 * @returns {Promise<null|{message:string}>}
 */
async function arrivalProblem(aj) {
  const names = arrivalNames(aj);
  if (!names.length) return null;
  const R = reg();
  let removed;
  try { removed = await R.removedSet('strict'); } catch (_) { return { message: UNREADABLE_MARK }; }
  const hit = R.firstIn(removed, names);
  if (!hit) return null;
  return { message: WORDS[aj.action](R.tidy(hit), aj, removed) };
}

// ── the executor ────────────────────────────────────────────────────────

function listSheets(failed) { return cardsMod().listSheets(failed); }

/**
 * The approved remove_warehouse / restore_warehouse. A name already in the
 * wanted state closes the request first, whoever approves (an earlier run of
 * it wrote the mark and its status write failed): the ordinary words, the
 * admins told, the `applied` stamp written when it is missing. Otherwise:
 * Remove: the pair, the guard again (under the locks every transfer and
 * stock intake takes, and the assign lock), the mark. Restore: the pair, one
 * request per name, the mark taken off. Safe to run twice.
 * @returns {Promise<{ok:true, note:string, tell:true}|{ok:false, message:string}>}
 */
async function applyApproved({ requestId, aj, requestedBy, approvedBy, pending }) {
  const R = reg();
  const cards = cardsMod();
  const removing = aj.action === 'remove_warehouse';
  const verb = removing ? 'removal' : 'restore';
  const name = str(aj.name);
  const k = R.key(name);
  const refuse = (message) => ({ ok: false, message });
  if (!k) return refuse('Nothing was changed: the request names no warehouse.');
  if (aj.key && aj.key !== k) return refuse('Nothing was changed: the request was altered (its name and key differ). Reject it.');
  const done = () => ({ ok: true, note: cards.closingNote(aj), tell: true });
  const logger = require('../utils/logger');
  // `found`: this run wrote no mark, it found the name already in the wanted
  // state (an earlier run of this request wrote it, or the cell was edited by
  // hand). The stamp and the audit line say so.
  const stamp = async ({ found = false } = {}) => {
    const how = found ? { markFound: true } : {};
    try {
      await require('../repositories/approvalQueueRepository').updateActionJSON(requestId, { applied: { at: new Date().toISOString(), by: String(approvedBy), ...how } });
    } catch (e) { logger.warn(`WH-R1 ${requestId}: applied mark not written: ${e.message}`); }
    try {
      await require('../repositories/auditLogRepository').append(removing ? 'warehouse_removed' : 'warehouse_restored', {
        requestId, name, key: k, reason: aj.reason || '', reasonCode: aj.reasonCode || '', requestedBy, approvedBy, facts: aj.facts || null, ...how,
      }, approvedBy);
    } catch (e) { logger.warn(`WH-R1 ${requestId}: audit not written: ${e.message}`); }
  };

  let now;
  try { now = await R.removedSet('fresh'); } catch (e) {
    return refuse(`Nothing was changed: the list of removed warehouses could not be read just now (${e.message}). Tap ✅ Approve again in a minute.`);
  }
  // WH-R1 — already in the wanted state: an earlier run of THIS request wrote
  // it (one request at a time per name), or the cell was edited by hand. The
  // request closes, before the pair, so one whose asker has since left
  // ADMIN_IDS still closes; neither the guard nor the mark is run again
  // (goods may be back at the store by now, and a request that could then be
  // neither approved nor rejected would block the name).
  if (removing === now.has(k)) {
    if (!aj.applied) await stamp({ found: true });
    return done();
  }
  const pair = pairProblem(requestedBy, approvedBy, verb);
  if (pair) return refuse(pair);

  if (!removing) {
    const other = openFor(k, pending, { exclude: requestId });
    if (other) return refuse(`Nothing was changed: another request for ${name} is waiting (${shortRequestRef(other.requestId)}). Decide that one first.`);
    const u = await R.unmark(name);
    if (!u.ok) return refuse(u.message);
    await stamp();
    return done();
  }
  // Lock order (never the other way): the request's own (the executor) →
  // transfer-create → bulk_receive_goods → warehouse-removal (the assign
  // lock: Manage Users Save, Manage Catalog Stock Add) → settings:list →
  // settings:set.
  const mutex = require('../utils/asyncMutex');
  return mutex.runExclusive('transfer-create', () => mutex.runExclusive('bulk_receive_goods', () => R.withAssignLock(async () => {
    const v = await judge(name, { exceptRequestId: requestId });
    if (v.unreadable) return refuse(`Nothing was changed: the ${listSheets(v.failed)} could not be read just now. Tap ✅ Approve again in a minute.`);
    if (v.blocked) return refuse(`Nothing was changed: ${name} is still in use: ${v.blockers.map((b) => b.line.replace(/^🔒 /, '')).join(' · ')}. Reject this request, or approve it again once that is finished.`);
    const m = await R.markRemoved(name);
    if (!m.ok) return refuse(m.message);
    await stamp();
    return done();
  })));
}

/**
 * May this remove / restore still be rejected? Not while the mark READS as
 * the request's end state: an Approve of it wrote the mark and only the
 * request stayed open, so the record would say "rejected" while the Settings
 * mark says otherwise; ✅ Approve closes it. Decided on a fresh read of the
 * mark alone, never on the request's `applied` stamp: a stamped request whose
 * mark was since reversed by hand is NOT written any more, and must stay
 * rejectable (with its asker gone from ADMIN_IDS it could otherwise be
 * neither approved nor rejected). An unreadable mark refuses: "could not be
 * read" is never "not written".
 * @returns {Promise<{ok:true}|{ok:false, message:string}>}
 */
async function rejectable({ aj }) {
  const written = { ok: false, message: 'This change is already written. Tap ✅ Approve to close it.' };
  const k = reg().key(str(aj && aj.name));
  if (!k) return { ok: true };
  // A request whose name and key differ was altered by hand: ✅ Approve
  // refuses it and says "Reject it", so the reject is never refused (the
  // request would otherwise be one that can be neither approved nor rejected).
  if (aj.key && aj.key !== k) return { ok: true };
  let now;
  try { now = await reg().removedSet('fresh'); } catch (e) {
    return { ok: false, message: `The list of removed warehouses could not be read just now (${e.message}), so it is not known whether this change is already written. Try again in a minute.` };
  }
  return (aj.action === 'remove_warehouse') === now.has(k) ? written : { ok: true };
}

// ── goods back ──────────────────────────────────────────────────────────

const _told = new Set(); // the callers' keys already announced in this process

const RETURN_WHY = (id) => `a return was approved (${shortRequestRef(id)})`;
const GOODS_BACK_WHY = {
  return_than: RETURN_WHY,
  return_package: RETURN_WHY,
  return_thans: RETURN_WHY,
  return_bundle: RETURN_WHY,
  revert_sale_bundle: (id) => `a sale was reverted (${shortRequestRef(id)})`,
  sale_bundle: (id) => `a half-done sale was restarted (${shortRequestRef(id)})`,
  transfer_stock: (id) => `transfer ${shortTransferRef(id)} was rejected and its bales went back`,
  transfer_receipt: (id) => `transfer ${shortTransferRef(id)} was received there`,
  edit_bale: (id) => `a than was added with ✏️ Edit Bale (${shortRequestRef(id)})`,
};

/** One store's block of the notice (plain text). `held` null = Inventory not read again. */
function goodsBackText({ name, why, held }) {
  return [
    `⚠️ Goods are back at a removed warehouse: ${name}`,
    `Why: ${why}.`,
    ...(held ? [`${name} now holds ${held} on the shelf.`] : []),
    `Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse: ${RESTORE_PATH}.`,
  ].join('\n');
}

/**
 * WH-R1 — goods were put back into a store that is marked removed (a return,
 * a sale revert, a restart, a rejected transfer, a receipt). They are
 * accepted, never refused: every admin the bot knows (Railway ADMIN_IDS and
 * the Users-sheet admins: adminNotice.tell, as for a bale switch) is told
 * ONCE per `key` (a request, or one delivery of it). Says nothing when no named store
 * is removed, when the mark cannot be read (logged; Data Health C16 reports
 * it at night), or when the store holds none of it live any more (`rows`:
 * only these rows count, e.g. a restart that sold them afresh). Never throws.
 * @param {{key?:string, requestId:string, action:string, stores:string[], rows?:Array<{rowIndex:number}>}} p
 * @returns {Promise<{told:number, unread?:boolean}>}
 */
async function tellGoodsBack({ key: told, requestId, action, stores, rows: only } = {}) {
  const logger = require('../utils/logger');
  const id = str(requestId);
  const once = str(told) || id;
  try {
    const R = reg();
    const wanted = [];
    for (const s of stores || []) {
      const k = R.key(s);
      if (k && !wanted.some((w) => w.key === k)) wanted.push({ name: R.tidy(s), key: k });
    }
    if (!wanted.length || _told.has(once)) return { told: 0 };
    let removed;
    try { removed = await R.removedSet('strict'); } catch (e) {
      logger.warn(`WH-R1 goods-back notice ${id}: removed list unreadable — not told: ${e.message}`);
      return { told: 0, unread: true };
    }
    const hits = wanted.filter((w) => removed.has(w.key));
    if (!hits.length) return { told: 0 };
    let all = null;
    try { all = await require('../repositories/inventoryRepository').getAll(true); } catch (_) { all = null; }
    const pinned = Array.isArray(only) ? new Set(only.map((r) => r && r.rowIndex).filter(Boolean)) : null;
    if (pinned && !all) {
      logger.warn(`WH-R1 goods-back notice ${id}: Inventory unreadable — not known whether goods stayed, not told`);
      return { told: 0 };
    }
    const unit = require('./unitDisplayService');
    const roster = all ? unit.buildBaleRoster(all) : null;
    const why = (GOODS_BACK_WHY[action] || ((x) => `${shortRequestRef(x)} was approved`))(id);
    const live = (r) => ['', 'available'].includes(String((r && r.status) || '').trim().toLowerCase());
    const blocks = [];
    for (const h of hits) {
      let held = null;
      if (all) {
        const here = all.filter((r) => R.key(r && r.warehouse) === h.key && live(r));
        if (!here.length || (pinned && !here.some((r) => pinned.has(r.rowIndex)))) continue; // nothing stayed
        held = unit.formatQty(here.map((r) => ({ ...r, warehouse: h.key })), { holding: true, roster });
      }
      blocks.push(goodsBackText({ name: h.name, why, held }));
    }
    if (!blocks.length) return { told: 0 };
    _told.add(once);
    await require('./adminNotice').tell(blocks.join('\n\n'));
    return { told: blocks.length };
  } catch (e) {
    logger.warn(`WH-R1 goods-back notice ${id} failed: ${e.message}`);
    return { told: 0 };
  }
}

module.exports = {
  judge, judgeFrom, readAll, requestNamesStore, holdingsByStore, openFor, pairProblem,
  arrivalNames, arrivalProblem, applyApproved, rejectable, tellGoodsBack,
  AFTER_APPLY_HINT, TRANSFER_ACTIONS, WH_NAME_ACTIONS, SHEETS,
  _internals: { ARRIVAL, WORDS, refList, rowList, GOODS_BACK_WHY, goodsBackText, _told },
};
