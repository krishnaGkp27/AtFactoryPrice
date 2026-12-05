'use strict';

/**
 * adminNotice — one line to every admin, from a place that holds no bot.
 *
 * An executor (inventoryService.executeApprovedAction) is called without the
 * bot, so it could tell nobody but the two people the approval itself
 * answers. AUD-D2 (owner, 05-Dec-2026): when two admins move a store's audit
 * report unit, EVERY admin is told. server.js binds the bot once at boot;
 * a test binds its own. With nothing bound (a script, a test that does not
 * care) the line is logged and nobody is messaged: a notice never fails the
 * work it reports.
 */

const config = require('../config');
const logger = require('../utils/logger');

let _bot = null;

/** Bind (or, with nothing, unbind) the bot notices are sent with. */
function bind(bot) {
  _bot = bot || null;
}

/** Every admin the bot knows: Railway ADMIN_IDS and the Users-sheet admins. */
function adminIds() {
  const ids = new Set((config.access.adminIds || []).map(String));
  try {
    for (const id of require('../middlewares/auth')._internals.snapshotAdmins() || []) ids.add(String(id));
  } catch (_) { /* cache not ready: Railway ids only */ }
  return [...ids];
}

/**
 * Send `text` (plain) to every admin except the ids in `except`; with
 * `only`, to those of the admins alone (an id that is not an admin is
 * never messaged). Best-effort, never throws.
 * @returns {Promise<{bound: boolean, sent: number, failed: number}>}
 */
async function tell(text, { except = [], only = null } = {}) {
  const skip = new Set((except || []).map(String));
  const keep = Array.isArray(only) ? new Set(only.map(String)) : null;
  const ids = adminIds().filter((id) => !skip.has(id) && (!keep || keep.has(id)));
  if (!_bot) {
    logger.info(`adminNotice (no bot bound, ${ids.length} admin(s) not messaged): ${String(text).split('\n')[0]}`);
    return { bound: false, sent: 0, failed: 0 };
  }
  let sent = 0;
  let failed = 0;
  for (const id of ids) {
    try { await _bot.sendMessage(id, String(text)); sent += 1; }
    catch (e) { failed += 1; logger.warn(`adminNotice to ${id} failed: ${e.message}`); }
  }
  return { bound: true, sent, failed };
}

module.exports = { bind, tell, adminIds };
