'use strict';

/**
 * adminNotice — one line to every admin, from a place that holds no bot.
 *
 * An executor (inventoryService.executeApprovedAction) is called without the
 * bot, so it could tell nobody but the two people the approval itself
 * answers. EDB-3 (owner, 15-Dec-2026): when two bales are switched on the
 * stock sheet, EVERY admin is told, and the store's dispatch and warehouse
 * people get a line of their own. server.js binds the bot once at boot; a
 * test binds its own. With nothing bound (a script, a test that does not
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

/**
 * The bot bound at boot, or null. APR-NAME (19-Dec-2026): a service that is
 * called without a bot (the approval executor) needs one to ask Telegram for
 * the profile name of an approver who has no row on the Users sheet.
 */
function boundBot() {
  return _bot;
}

/** Every admin the bot knows: Railway ADMIN_IDS and the Users-sheet admins. */
function adminIds() {
  const ids = new Set((config.access.adminIds || []).map(String));
  try {
    for (const id of require('../middlewares/auth')._internals.snapshotAdmins() || []) ids.add(String(id));
  } catch (_) { /* cache not ready: Railway ids only */ }
  return [...ids];
}

/** Send `text` (plain) to each id. Best-effort, never throws. */
async function sendTo(ids, text, what) {
  if (!_bot) {
    logger.info(`adminNotice (no bot bound, ${ids.length} ${what} not messaged): ${String(text).split('\n')[0]}`);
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
  return sendTo(ids, text, 'admin(s)');
}

/**
 * Send `text` (plain) to named people who are not admins: the caller says
 * exactly who (a store's dispatch and warehouse people). An empty list is
 * nobody. Best-effort, never throws.
 * @param {Array<string|number>} ids
 * @returns {Promise<{bound: boolean, sent: number, failed: number}>}
 */
async function tellPeople(ids, text) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id == null ? '' : id).trim()).filter(Boolean))];
  return sendTo(list, text, 'person(s)');
}

module.exports = { bind, boundBot, tell, tellPeople, adminIds };
