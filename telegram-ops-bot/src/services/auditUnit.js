'use strict';

/**
 * auditUnit — AUD-D2 (owner, 05-Dec-2026).
 *
 * "In the case of stores present in Lagos … the reconciliation audit report,
 * the audit delta … must be counted in bales unless and otherwise there is
 * any design where it is opened and entered as Bales + bundles (thans) …
 * Make a thumb rule which will only get toggled for any store by two admin
 * approvals." On the layout shown to him: "Go with all your recommendations".
 *
 * THE RULE. The unit the admins' audit delta card ARRIVES in:
 *
 *   a store in Kano        thans
 *   a store anywhere else  bales
 *
 * The city is the one the audit tile groups the store under
 * (`warehouseAuditFlow.locationOf`: Settings `LOCATION.<store>`, else a name
 * containing "kano" is Kano and every other store is Lagos), so a new store
 * follows its city without anyone setting anything.
 *
 * ONE STORE can be moved to the other unit: a Settings row
 * `AUDIT_UNIT.<store>` = `bales` | `thans`. The bot writes that row in one
 * place only, the executor of an approved `set_audit_unit` request (one
 * admin asks, a different admin approves). A row with any other value, an
 * empty cell, or no row = the rule.
 *
 * What the unit changes: the view the audit delta card arrives in
 * (`bales` → the bales view, `thans` → the thans view). Nothing else: not
 * the count, not the match / recount decision, not what the auditor is told,
 * not the 🚩 flag card, not the chip on the card, not Deep inspect
 * (`AUDIT_MODE.<store>`), not 📐 Display Units and no sale screen.
 *
 * A Settings read that fails answers the in-code defaults, which hold no
 * such row: the card then follows the rule. The card always goes out.
 */

const logger = require('../utils/logger');

// Resolved at call time: the offline harnesses swap repositories in the
// require cache per test.
const settingsRepo = () => require('../repositories/settingsRepository');

const KEY_PREFIX = 'AUDIT_UNIT.';
const UNITS = Object.freeze(['bales', 'thans']);

/** One spelling of a store's name: case, outer and doubled spaces ignored. */
function normStore(name) {
  return String(name == null ? '' : name).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** What a typed cell means: 'bales' | 'thans' | null (anything else). */
function parseUnit(value) {
  const s = String(value == null ? '' : value).trim().toLowerCase();
  if (s === 'bales' || s === 'bale' || s === 'b') return 'bales';
  if (s === 'thans' || s === 'than' || s === 't') return 'thans';
  return null;
}

/** The thumb rule: a store in Kano is counted in thans, any other in bales. */
function ruleFor(city) {
  return /kano/i.test(String(city || '')) ? 'thans' : 'bales';
}

/** The other unit. */
function other(unit) {
  return unit === 'thans' ? 'bales' : 'thans';
}

/** The view of the delta card a unit arrives in. */
function viewFor(unit) {
  return unit === 'thans' ? 't' : 'b';
}

/** Is this Settings key a row for `store`? Any spelling of the prefix and the name. */
function isKeyFor(key, store) {
  const k = String(key || '');
  if (k.slice(0, KEY_PREFIX.length).toUpperCase() !== KEY_PREFIX) return false;
  const want = normStore(store);
  return !!want && normStore(k.slice(KEY_PREFIX.length)) === want;
}

/**
 * The store's own row in a Settings map, or null. The last row with a unit
 * in it wins, as a repeated key does everywhere in Settings.
 * @returns {{unit: 'bales'|'thans', key: string}|null}
 */
function overrideIn(settings, store) {
  let hit = null;
  for (const [key, value] of Object.entries(settings || {})) {
    if (!isKeyFor(key, store)) continue;
    const unit = parseUnit(value);
    if (unit) hit = { unit, key };
  }
  return hit;
}

/**
 * The unit a store's audit report arrives in, and where it comes from.
 * Never throws: an unreadable Settings sheet is the rule.
 * @param {string} store
 * @param {{city?: string}} [opts] the city the audit tile groups the store under
 * @returns {Promise<{store: string, city: string, rule: 'bales'|'thans',
 *   unit: 'bales'|'thans', source: 'rule'|'store', key: string|null}>}
 */
async function resolve(store, { city } = {}) {
  const town = String(city || '').trim();
  const rule = ruleFor(town);
  let own = null;
  try {
    own = overrideIn(await settingsRepo().getAll(), store);
  } catch (e) {
    logger.warn(`auditUnit.resolve: Settings unavailable, using the ${rule} rule for ${store}: ${e.message}`);
  }
  return {
    store: String(store || ''), city: town, rule,
    unit: own ? own.unit : rule, source: own ? 'store' : 'rule', key: own ? own.key : null,
  };
}

module.exports = {
  KEY_PREFIX, UNITS,
  normStore, parseUnit, ruleFor, other, viewFor, isKeyFor, overrideIn, resolve,
};
