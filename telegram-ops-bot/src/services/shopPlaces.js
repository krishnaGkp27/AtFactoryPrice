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
const MAX_LINE = 140; // characters, for a name as long as it may be: the card these lines stand on holds a history or notes too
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
  if (!p || !p.allowed || p.fieldRole || !customer) return false;
  if (p.isAdmin) return true;
  // a customer with no store on record is in nobody's region: 👤 Customer Details shows it to admins only
  if (!(Array.isArray(customer.stores) ? customer.stores : []).length) return false;
  // by the Users row alone: an admin of the Users sheet only is an employee here, as in the tag flow
  const area = await require('./transferAudience').areaOfRow(p.user);
  const customerScope = require('./customerScope');
  return [...area.values()].some((store) => customerScope.inStore(customer, store));
}

/**
 * For the customer's card: one line for each approved place, for admins and the staff of the
 * customer's region (nothing for anybody else), and whether the map button is drawn. Never throws
 * and never holds the card longer than two seconds: with no answer the card is drawn without.
 * @returns {Promise<{lines: string[], total: number, map: boolean}>}
 */
async function onCustomerCard(customer, viewerId, { chatId = viewerId, bot } = {}) {
  const none = { lines: [], total: 0, map: false };
  if (!customer || !customer.customer_id || !repo.available()) return none;
  return within((async () => {
    if (!(await shopTags.enabled())) return none;
    const list = await repo.placesOf(customer.customer_id);
    if (!list.length || !(await maySee(await shopTags.person(viewerId), customer))) return none;
    const shown = list.slice(0, MAX_LINES);
    const names = await shopTags.namesFor(shown.map((t) => t.by), bot);
    const lines = shown.map((t) => `📍 ${placeCards.cut(plainSafe(placeCards.placeLine(t, names)), MAX_LINE)}`);
    if (list.length > shown.length) lines.push(`📍 …and ${list.length - shown.length} more`);
    // the map opens in the person's own chat only, so its button is drawn there only; and never for
    // an id too long for a button (typed by hand on the sheet): Telegram would refuse the whole card
    return { lines, total: list.length, map: String(chatId) === String(viewerId) && placeCards.fitsButton(customer.customer_id) };
  })(), WAIT_MS, none);
}

/** The customer's row on the Customers sheet, or null. Throws on a failed read. */
async function rowOf(customerId) {
  const want = String(customerId || '').trim();
  return (await require('../repositories/customersRepository').getAll()).find((x) => String(x.customer_id).trim() === want) || null;
}

/** That row, and whether this person may see where the shops are. Throws on a failed read. */
async function customerFor(p, customerId) {
  const row = await rowOf(customerId);
  return { row, may: !!row && await maySee(p, row) };
}

/**
 * The places with their customer named as the Customers sheet names it NOW (a tag keeps the name of
 * the day it was made). The stored name stands when the row is gone or the sheet cannot be read.
 */
async function named(tags) {
  let all = [];
  try { all = await require('../repositories/customersRepository').getAll(); } catch (e) { logger.warn(`shopPlaces: customer names: ${shopTags.reasonOf(e)}`); }
  const byId = new Map(all.map((c) => [String(c.customer_id).trim(), c.name]));
  return tags.map((t) => (t && t.customerId && byId.get(String(t.customerId).trim()) ? { ...t, customerName: byId.get(String(t.customerId).trim()) } : t));
}

module.exports = { onCustomerCard, customerFor, maySee, named, _internals: { plainSafe, MAX_LINES, MAX_LINE, WAIT_MS } };
