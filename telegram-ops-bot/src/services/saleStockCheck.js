'use strict';
const { upper } = require('../utils/text');

/**
 * saleStockCheck — APF-2: ONE answer to "is this sale request's stock
 * already gone?", shared by every surface that cares (owner's standing
 * anti-duplication order):
 *
 *   - approvalEvents skips the pointless enrichment wizard and offers
 *     Mark-as-done / Reject directly;
 *   - the Approvals Inbox marks such rows ⚠️ on the chip and swaps the
 *     card's buttons for the two real choices;
 *   - Sentinel C8 flags them nightly.
 *
 * "Gone" means: for EVERY item in the request there is no available
 * Inventory row under its printed number (scoped to the item's warehouse
 * when one was stored — pre-TRF-INT4 rows match any store). That is the
 * executed-but-unresolved zombie, or a duplicate of a sale that ran under
 * another request. The bot never guesses which — it only reports.
 */


/** The sale actions this check understands. */
const SALE_ACTIONS = ['sale_bundle', 'sell_package', 'sell_than'];

/** Normalize a sale actionJSON into its item list. */
function itemsOf(aj) {
  if (!aj || !SALE_ACTIONS.includes(aj.action)) return [];
  if (aj.action === 'sale_bundle') return Array.isArray(aj.items) ? aj.items : [];
  // QTA-2 — the single doors carry their type and than so a restart check
  // can tell one than from the whole bale.
  return [{
    type: aj.action === 'sell_than' ? 'than' : 'package',
    packageNo: aj.packageNo, thanNo: aj.thanNo, warehouse: aj.warehouse,
  }];
}

/**
 * True when the request has items and NONE of them has available stock.
 * @param {object} aj the queue row's actionJSON
 * @param {Array<object>} inventoryRows inventoryRepository.getAll() rows
 */
function allItemsGone(aj, inventoryRows) {
  const items = itemsOf(aj);
  if (!items.length) return false;
  // RET-9 — a bundle that took its goods at an earlier Approve says so: the
  // executor finishes it, wherever they are by now.
  if (aj.action === 'sale_bundle' && aj.sold) return false;
  const availPkgWh = new Set();
  const availPkg = new Set();
  for (const r of inventoryRows || []) {
    if (r.status !== 'available') continue;
    const p = upper(r.packageNo);
    if (!p) continue;
    availPkg.add(p);
    availPkgWh.add(`${p}|${upper(r.warehouse)}`);
  }
  // QTA-2 — a BUNDLE item with rows this SAME sale already took (sold to
  // the request's customer on its sale date) is not gone: the bundle
  // executor restarts it — puts them back and sells the request afresh — so
  // the wizard must run, not Mark-as-done. The single doors (sell_than /
  // sell_package) have no restart path: their executor refuses a sold than,
  // so for them "gone" keeps offering the Mark-as-done / Reject choice.
  const saleRestart = aj.action === 'sale_bundle' ? require('./saleRestart') : null;
  return items.every((si) => {
    const p = upper(si.packageNo);
    if (!p) return false;
    const wh = upper(si.warehouse || aj.warehouse);
    const gone = wh ? !availPkgWh.has(`${p}|${wh}`) : !availPkg.has(p);
    return gone && !(saleRestart && saleRestart.hasOwnRows(si, aj, inventoryRows));
  });
}

module.exports = { itemsOf, allItemsGone, SALE_ACTIONS };
