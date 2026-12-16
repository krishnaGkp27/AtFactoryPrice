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
 * The request of a transfer's new customer is CLOSED: every transfer of that
 * request takes the decision, and the people on each are told the one line.
 * Each is told once: the right to tell is taken in the same write that
 * settles the transfer (transferService.settleCustomerDecision), so a
 * transfer somebody opened in between, which told its people then, is not
 * told again. With no bot bound the records are put right, nobody is told
 * and no right is taken: the next reader of the transfer tells.
 * @param {string} customerRequestId the add_contact request
 * @param {string} [byUserId] the admin who decided
 * @returns {Promise<number>} transfers whose people were told
 */
async function customerSettled(customerRequestId, byUserId = '') {
  const bot = boundBot;
  let list;
  try {
    list = await require('./transferService').settleCustomerDecision(customerRequestId, byUserId, { tell: !!bot });
  } catch (e) {
    logger.warn(`transferNotice: the decision on ${customerRequestId} was not settled: ${e.message}`);
    return 0;
  }
  if (!bot) {
    logger.info(`transferNotice: no bot bound: nobody was told of the decision on ${customerRequestId}`);
    return 0;
  }
  let told = 0;
  for (const r of list) {
    try {
      const reached = await require('../flows/transferFlow').tellCustomerDecision(bot, r.row, r.outcome, '');
      if (reached && reached.length) told += 1;
    } catch (e) {
      logger.warn(`transferNotice: the customer decision for ${r.row.requestId} was not told: ${e.message}`);
    }
  }
  return told;
}

module.exports = { bind, customerSettled };
