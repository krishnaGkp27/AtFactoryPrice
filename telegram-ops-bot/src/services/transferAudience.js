'use strict';
/**
 * TRF-25 — who may PICK a customer for a transfer, who may NAME one later,
 * who may MOVE its date, and who is TOLD about a change.
 *
 * Rule 19 (customers by region) decides the picking: an employee is offered a
 * store's customers only when that store is in their own AREA. The area is
 * the stores on the person's Users row plus every store the Locations
 * register puts in the same city as one of them. Until the register is
 * filled, an employee's area is their own stores alone; an employee with no
 * store on the Users row has no area. An admin's area is everything.
 *
 * Reading the customer's NAME on a transfer is another matter (the owner's
 * decision 3e): the person who raised it, the dispatcher, the receiver and
 * the admins read it whatever their area; anyone else reads "For a customer".
 *
 * Every read here is STRICT where a wrong answer would show a list to the
 * wrong person or an empty list in place of a failed one: a Users or
 * Customers sheet that cannot be read throws, and the screen offers a retry.
 */
const auth = require('../middlewares/auth');
const config = require('../config');
const transferPurpose = require('./transferPurpose');

const key = (s) => String(s == null ? '' : s).trim().toUpperCase();
const str = (v) => String(v == null ? '' : v).trim();

/**
 * A person's own area.
 * @param {string} userId
 * @returns {Promise<null|Map<string,string>>} null = an admin (every store);
 *   else KEY → store name (an empty map = no area)
 */
async function areaOf(userId) {
  if (auth.isAdmin(userId)) return null;
  const usersRepository = require('../repositories/usersRepository');
  return areaOfRow(await usersRepository.findByUserId(String(userId)));
}

/** The area a Users row gives: its own stores, and the other stores of their cities. */
async function areaOfRow(u) {
  const own = (u && Array.isArray(u.warehouses) ? u.warehouses : []).map(str).filter(Boolean);
  const area = new Map(own.map((s) => [key(s), s]));
  if (!own.length) return area;
  // The register is an addition, never a condition: unread or empty, the
  // person's own stores are their area (the spirit of the Supply Request's
  // 🌐 All customers, which falls back to the store itself).
  const customerRegion = require('./customerRegion');
  const map = await customerRegion.regionMap();
  const mine = customerRegion.regionsOfStores(own, map.placeRegion);
  for (const r of map.regions) {
    if (!mine.has(r.name)) continue;
    for (const p of r.places) if (!area.has(key(p))) area.set(key(p), p);
  }
  return area;
}

/** True when `store` is inside an area (an admin's area holds every store). */
function holds(area, store) {
  return area === null || (area instanceof Map && area.has(key(store)));
}

/**
 * The customers the "Who is it for?" screen offers this person for a
 * destination store.
 *
 *   list  the customers of the destination (the cell names the store, or is
 *         empty), buyers A to Z, then 🆕 never bought
 *   all   behind 🌐 All customers: an admin gets every active customer; an
 *         employee gets the customers of their own area
 *
 * @returns {Promise<{inArea:boolean, list:object[], all:object[]}>} inArea
 *   false = the destination is outside the person's area: no list is shown
 * @throws when the Users or the Customers sheet cannot be read
 */
async function customersFor(userId, to) {
  const area = await areaOf(userId);
  if (!holds(area, to)) return { inArea: false, list: [], all: [] };
  const customersRepository = require('../repositories/customersRepository');
  const customerScope = require('./customerScope');
  const customers = await customersRepository.getAll();
  const list = customerScope.forStore(customers, to).all;
  let pool = customers;
  if (area !== null) {
    const stores = [...area.values()];
    pool = customers.filter((c) => stores.some((s) => customerScope.inStore(c, s)));
  }
  return { inArea: true, list, all: customerScope.forStore(pool, '').all };
}

/** An ACTIVE customer of the Customers sheet by id, or null. Throws on a failed read. */
async function activeCustomer(customerId) {
  const id = key(customerId);
  if (!id) return null;
  const customersRepository = require('../repositories/customersRepository');
  const all = await customersRepository.getAll();
  const c = all.find((x) => key(x.customer_id) === id);
  if (!c || !c.name) return null;
  return str(c.status || 'Active').toLowerCase() === 'active' ? c : null;
}

/** A test for "on the list at this moment" over ONE read of the Customers sheet. Throws on a failed read. */
async function listedTest() {
  const customersRepository = require('../repositories/customersRepository');
  const all = await customersRepository.getAll();
  const active = new Set(all
    .filter((c) => c && c.customer_id && c.name && str(c.status || 'Active').toLowerCase() === 'active')
    .map((c) => key(c.customer_id)));
  return (customerId) => active.has(key(customerId));
}

/** True when the destination is inside this person's own area (an admin: always). */
async function inOwnArea(userId, to) {
  if (!str(userId)) return false;
  return holds(await areaOf(userId), to);
}

/**
 * May this person NAME the customer of this transfer? Every admin; the
 * person who raised it and the receiver when the destination is in their own
 * area. The dispatcher's seat names nobody. Only while no customer is named,
 * and never on a transfer that closed without arriving.
 */
async function mayName(row, userId) {
  const aj = (row && row.actionJSON) || {};
  if (!transferPurpose.canBeNamed(aj)) return false;
  // A transfer that closed without arriving (declined, rejected) is for
  // nobody any more: no customer is named on it.
  if (str(row && row.status).toLowerCase() === 'rejected') return false;
  const u = str(userId);
  if (!u) return false;
  if (auth.isAdmin(u)) return true;
  const seats = transferPurpose.seatsOf(row);
  if (seats.requester !== u && seats.receiver !== u) return false;
  return inOwnArea(u, aj.to);
}

/**
 * May this person move (or add) the needed-by date? Only while the transfer
 * is open and carries its TRF-25 facts: an admin at any time; the person who
 * raised it until the day has passed (so a late mark cannot be wiped out).
 */
function mayMoveDate(row, userId, today) {
  const aj = (row && row.actionJSON) || {};
  const u = str(userId);
  if (!u || !transferPurpose.hasFacts(aj)) return false;
  if (str(row && row.status).toLowerCase() !== 'pending') return false;
  if (auth.isAdmin(u)) return true;
  if (transferPurpose.seatsOf(row).requester !== u) return false;
  if (!transferPurpose.isDay(aj.expectedOn)) return true;
  const t = transferPurpose.isDay(today) ? today : require('../utils/dates').todayInLagos();
  return transferPurpose.dayNo(t) <= transferPurpose.dayNo(aj.expectedOn);
}

/**
 * Does this reader see the customer's NAME on the transfer? The person who
 * raised it, the dispatcher, the receiver and the admins, whatever their
 * area (decision 3e, the exception to rule 19).
 */
function seesName(row, userId) {
  const u = str(userId);
  if (!u) return false;
  return auth.isAdmin(u) || transferPurpose.isOnTransfer(row, u);
}

/**
 * "Everyone on the transfer": the person who raised it, the dispatcher, the
 * receiver and every admin. The person who made the change is not told again.
 * @returns {string[]} Telegram ids, no repeat
 */
function everyoneOn(row, exceptId) {
  const seats = transferPurpose.seatsOf(row);
  const admins = ((config.access && config.access.adminIds) || []).map(String);
  const skip = str(exceptId);
  const out = [];
  for (const id of [seats.requester, seats.dispatcher, seats.receiver, ...admins]) {
    const u = str(id);
    if (u && u !== skip && !out.includes(u)) out.push(u);
  }
  return out;
}

module.exports = {
  areaOf, areaOfRow, holds, customersFor, activeCustomer, listedTest, inOwnArea,
  mayName, mayMoveDate, seesName, everyoneOn,
};
