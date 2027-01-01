'use strict';

/**
 * TAG-1 step 2 — the approved places of a customer, for 👤 Customer Details.
 *
 * Who may open a place on the map (BUSINESS_RULES 30): an admin, and the
 * staff of the customer's region (rule 19) — the same test the card's
 * business card uses. Never a marketer or salesman, never a linked customer
 * or linked marketer. No position passes through this file.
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
    Promise.resolve(promise).catch((e) => { logger.warn(`shopPlaces: ${e && e.message}`); return fallback; }),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); if (timer.unref) timer.unref(); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * One line for each approved place of a customer, for the customer's card. Never throws and never
 * holds the card longer than two seconds: with no answer the card is drawn without the lines.
 * @returns {Promise<{lines: string[], total: number}>}
 */
async function onCustomerCard(customerId) {
  const none = { lines: [], total: 0 };
  if (!customerId || !repo.available()) return none;
  return within((async () => {
    if (!(await shopTags.enabled())) return none;
    const list = await repo.placesOf(customerId);
    if (!list.length) return none;
    const shown = list.slice(0, MAX_LINES);
    const names = await shopTags.namesFor(shown.map((t) => t.by));
    const lines = shown.map((t) => `📍 ${plainSafe(placeCards.placeLine(t, names))}`);
    if (list.length > shown.length) lines.push(`📍 …and ${list.length - shown.length} more`);
    return { lines, total: list.length };
  })(), WAIT_MS, none);
}

/** The customer's row, when this person may see it (rule 19); null otherwise. Throws on a failed read. */
async function customerFor(p, customerId) {
  const customersRepository = require('../repositories/customersRepository');
  const want = String(customerId || '').trim();
  const c = (await customersRepository.getAll()).find((x) => String(x.customer_id).trim() === want);
  if (!c || !p || p.fieldRole) return null;
  const region = require('./customerRegion');
  const map = await region.regionMap();
  const scope = p.isAdmin ? null : await region.viewerRegions(p.id, map.placeRegion);
  return region.mayTouch(scope, c, map.placeRegion) ? c : null;
}

module.exports = { onCustomerCard, customerFor, _internals: { plainSafe, MAX_LINES, WAIT_MS } };
