'use strict';

/**
 * TAG-1 step 2 — the approved places of a customer, for 👤 Customer Details.
 *
 * Who may open a place on the map (BUSINESS_RULES 30): an admin, and the
 * staff of the customer's region — the very customers the tag flow offers
 * that person (shopTags.customerList: the person's own stores and the other
 * stores of their city; a person with no store on the Users row has none).
 * Never a marketer or salesman, never a linked customer or linked marketer.
 * No position passes through this file.
 */

const logger = require('../utils/logger');
const repo = require('../repositories/shopTagsRepository');
const shopTags = require('./shopTags');
const placeCards = require('./shopPlaceCards');

const MAX_LINES = 5;
const WAIT_MS = 2000;

/** The lines of a card that is drawn as Markdown by one path and as plain text by another. */
const plainSafe = (s) => String(s).replace(/[_*`[\]]/g, ' ').replace(/ {2,}/g, ' ');

/** Wait at most `ms`; after that `fallback`. Never throws. */
function within(promise, ms, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch((e) => { logger.warn(`shopPlaces: ${shopTags.reasonOf(e)}`); return fallback; }),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); if (timer.unref) timer.unref(); }),
  ]).finally(() => clearTimeout(timer));
}

/** May this person see where this customer's shops are? Throws when the Users sheet cannot be read. */
async function maySee(p, customer) {
  if (!p || p.fieldRole || !customer) return false;
  if (p.isAdmin) return true;
  // by the Users row alone: an admin of the Users sheet only is an employee here, as in the tag flow
  const area = await require('./transferAudience').areaOfRow(p.user);
  const customerScope = require('./customerScope');
  return [...area.values()].some((store) => customerScope.inStore(customer, store));
}

/**
 * For the customer's card: one line for each approved place, and whether the person who reads it
 * may open the map. Never throws and never holds the card longer than two seconds: with no answer
 * the card is drawn without the lines.
 * @returns {Promise<{lines: string[], total: number, map: boolean}>}
 */
async function onCustomerCard(customer, viewerId) {
  const none = { lines: [], total: 0, map: false };
  if (!customer || !customer.customer_id || !repo.available()) return none;
  return within((async () => {
    if (!(await shopTags.enabled())) return none;
    const list = await repo.placesOf(customer.customer_id);
    if (!list.length) return none;
    const shown = list.slice(0, MAX_LINES);
    const names = await shopTags.namesFor(shown.map((t) => t.by));
    const lines = shown.map((t) => `📍 ${plainSafe(placeCards.placeLine(t, names))}`);
    if (list.length > shown.length) lines.push(`📍 …and ${list.length - shown.length} more`);
    return { lines, total: list.length, map: await maySee(await shopTags.person(viewerId), customer) };
  })(), WAIT_MS, none);
}

/** The customer's row, when this person may see where the shops are; null otherwise. Throws on a failed read. */
async function customerFor(p, customerId) {
  const customersRepository = require('../repositories/customersRepository');
  const want = String(customerId || '').trim();
  const c = (await customersRepository.getAll()).find((x) => String(x.customer_id).trim() === want);
  return c && await maySee(p, c) ? c : null;
}

module.exports = { onCustomerCard, customerFor, maySee, _internals: { plainSafe, MAX_LINES, WAIT_MS } };
