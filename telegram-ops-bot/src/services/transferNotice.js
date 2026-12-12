'use strict';
/**
 * TRF-25 (decision 1) — one line to the people on a transfer, sent from a
 * place that holds no bot.
 *
 * The code that approves or rejects a new customer (inventoryService) is
 * called without the bot. `server.js` binds it here once at boot, a test
 * binds its own, and with nothing bound the line is logged and nobody is
 * messaged (the transfer's cards still say what was decided).
 *
 * Best-effort, never throws: a notice never fails the decision it reports.
 */
const logger = require('../utils/logger');

let boundBot = null;

/** Bind the live bot (server.js at boot; a test hands in its own; null unbinds). */
function bind(bot) { boundBot = bot || null; }

/**
 * Tell the people on each transfer that the request of its new customer was
 * decided.
 * @param {Array<{row:object, outcome:object}>} results what
 *   transferService.applyCustomerDecision returned
 * @param {string} [exceptId] the admin who decided (not told again)
 * @returns {Promise<number>} transfers whose people were told
 */
async function customerDecided(results, exceptId = '') {
  const list = Array.isArray(results) ? results.filter((r) => r && r.row && r.row.requestId) : [];
  if (!list.length) return 0;
  if (!boundBot) {
    logger.info(`transferNotice: no bot bound: ${list.length} transfer(s) not told of their customer's decision`);
    return 0;
  }
  let told = 0;
  for (const r of list) {
    try {
      const reached = await require('../flows/transferFlow').tellCustomerDecision(boundBot, r.row, r.outcome, exceptId);
      if (reached && reached.length) told += 1;
    } catch (e) {
      logger.warn(`transferNotice: the customer decision for ${r.row.requestId} was not told: ${e.message}`);
    }
  }
  return told;
}

module.exports = { bind, customerDecided };
