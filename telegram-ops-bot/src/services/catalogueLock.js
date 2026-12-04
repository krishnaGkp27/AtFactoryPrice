'use strict';

/**
 * CAT-E1 (04-Dec-2026) — ONE lock for everything that writes the catalogue
 * stock numbers (the CatalogStock sheet).
 *
 * Every writer reads a row, works out the new numbers and writes them back
 * whole (in office, with customers, with marketers). Google Sheets has no
 * compare-and-set, so two writers that interleave lose one of the two
 * changes. Until now each ran on its own: the three approval executors
 * (supply, loan, return) under their request's lock only, and the admin's
 * 🗂 Manage Catalog Stock under none.
 *
 * Each of them now runs its read-and-write inside `withCatalogueLock`, and
 * reads the sheet afresh inside it. One process, one lock: see
 * utils/asyncMutex for what that does and does not cover.
 *
 * Never call it from inside itself (it is not re-entrant), and take it
 * AFTER a request's own lock, never before.
 */

const mutex = require('../utils/asyncMutex');

const KEY = 'catalog_stock';

/**
 * Run `fn` alone among the catalogue stock writers.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withCatalogueLock(fn) {
  return mutex.runExclusive(KEY, fn);
}

module.exports = { withCatalogueLock, KEY };
