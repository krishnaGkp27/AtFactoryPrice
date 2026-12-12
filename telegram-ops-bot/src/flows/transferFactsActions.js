'use strict';
/**
 * TRF-25 — what can still be done to a transfer's facts AFTER Send:
 *
 *   👤 Name the customer        for a transfer sent as "to be named", or whose
 *                               new customer was not approved (once; it cannot
 *                               be changed afterwards);
 *   📅 Change / Add needed-by   while the transfer is open: the person who
 *      date                     raised it until the day has passed, an admin
 *                               at any time.
 *
 * Both are SESSION-FREE: the buttons sit on notices and cards in several
 * people's chats for days, so every callback carries the transfer's own id
 * (and the customer's id, or the day), and every tap is checked again by the
 * service (transferService.nameCustomer / setExpected → transferAudience):
 * who may, whom they may name (rule 19), whether the transfer still allows it.
 * A tap redraws the message it was made on; nothing is kept between taps.
 *
 * After a change, everyone on the transfer (the person who raised it, the
 * dispatcher, the receiver and every admin, minus the person who made the
 * change) gets ONE line with 🔍 View details: cards already in a chat are
 * not redrawn.
 *
 * Callbacks —
 *   trf:nc:<id>                    the customers of the destination
 *   trf:ncl:<id>:<s|a>:<page>      a page (s = the store's, a = 🌐 all)
 *   trf:ncc:<id>:<customerId>      "Name X as the customer of …?"
 *   trf:ncy:<id>:<customerId>      ✅ Yes, name
 *   trf:cd:<id>                    the date screen
 *   trf:cx:<id>:dd:<YYYY-MM-DD>    a day · :dm:<YYYY-MM> a month ·
 *                                  :dq the quick days · :dn no date · :noop
 */

const logger = require('../utils/logger');
const { chunk } = require('../utils/flowKit');
const listPager = require('../utils/listPager');
const dateCalendar = require('../utils/dateCalendar');
const fmtDate = require('../utils/formatDate');
const { todayInLagos } = require('../utils/dates');
const { isNotModified } = require('../utils/telegramUI');
const { shortTransferRef } = require('../services/approvalCards');
const transferService = require('../services/transferService');
const transferPurpose = require('../services/transferPurpose');
const transferAudience = require('../services/transferAudience');
const customerScope = require('../services/customerScope');
const { maxDaysOf } = require('./transferPurposeSteps');

const PER_PAGE = 8;
const CHIP_MAX = 40;
const { bold, italic, md } = transferPurpose;
const cut = (s, n = CHIP_MAX) => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const fits = (data) => Buffer.byteLength(String(data)) <= 64;

async function settings() {
  try { return await require('../repositories/settingsRepository').getAll(); } catch (_) { return {}; }
}

/**
 * @param {object} deps the flow's own helpers
 * @param {Function} deps.showInfo  (bot, query, requestId, expand) → the transfer's own view, drawn on the tapped message
 * @param {Function} deps.headOf    (aj) → "*Lagos* → *Kano office* · 7 bale(s)"
 * @param {Function} deps.nameMap   (ids) → {id: name}
 */
function create({ showInfo, headOf, nameMap }) {
  const viewKb = (requestId) => [[{ text: '🔍 View details', callback_data: `trf:info:${requestId}` }]];
  const toast = (bot, query, text) => bot.answerCallbackQuery(query.id, { text, show_alert: true }).catch(() => {});
  const ack = (bot, query) => bot.answerCallbackQuery(query.id).catch(() => {});

  /** Redraw the tapped message; a message that can no longer be edited gets a fresh one. */
  async function draw(bot, query, text, rows) {
    const chatId = query.message.chat.id;
    const opts = { parse_mode: 'Markdown', disable_web_page_preview: true, reply_markup: { inline_keyboard: rows } };
    try {
      await bot.editMessageText(text, { chat_id: chatId, message_id: query.message.message_id, ...opts });
    } catch (e) {
      if (isNotModified(e)) return;
      await bot.sendMessage(chatId, text, opts);
    }
  }

  async function actorName(userId) {
    try { return (await nameMap([userId]))[String(userId)] || String(userId); } catch (_) { return String(userId); }
  }

  /**
   * One line to everyone on the transfer, minus the person who made the change.
   * @param {(readerId:string)=>Promise<Array>|Array} [rowsFor] the buttons for one reader
   * @returns {Promise<string[]>} the ids the line reached
   */
  async function tellEveryone(bot, row, exceptId, text, rowsFor) {
    const reached = [];
    for (const id of transferAudience.everyoneOn(row, exceptId)) {
      try {
        const rows = rowsFor ? await rowsFor(id) : viewKb(row.requestId);
        await bot.sendMessage(id, text, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows } });
        reached.push(id);
      } catch (e) {
        logger.warn(`transferFlow: a line about ${row.requestId} did not reach ${id}: ${e.message}`);
      }
    }
    return reached;
  }

  /* ── 👤 Name the customer ─────────────────────────────────────────────── */

  /** The transfer, when this person may still name its customer; else a toast and null. */
  async function namable(bot, query, requestId) {
    const userId = String(query.from.id);
    let row;
    try { row = await transferService.findTransfer(requestId); } catch (e) {
      logger.warn(`transferFlow: ${requestId} could not be read to name its customer: ${e.message}`);
      await toast(bot, query, 'The transfer could not be read right now. Try again in a minute.');
      return null;
    }
    if (!row) { await toast(bot, query, 'Transfer not found.'); return null; }
    const aj = row.actionJSON || {};
    if (!transferPurpose.canBeNamed(aj)) {
      // The name is for the people on the transfer and the admins: a button
      // that reached anyone else (a forwarded notice) says only that one is named.
      let named = 'A customer is already named.';
      if (transferAudience.seesName(row, userId)) named = `Already named: ${aj.customer}.`;
      await toast(bot, query, transferPurpose.customerState(aj) === 'named'
        ? named
        : 'This transfer is not waiting for a customer.');
      // The card the tap came from is out of date: draw the transfer as it stands.
      await showInfo(bot, query, requestId, true);
      return null;
    }
    let may;
    try { may = await transferAudience.mayName(row, userId); } catch (_) {
      await toast(bot, query, 'The staff list could not be read right now. Try again in a minute.');
      return null;
    }
    if (!may) {
      await toast(bot, query, 'An admin, or the receiving store\'s own people, name the customer of this transfer.');
      return null;
    }
    return row;
  }

  /** The customers this person may name for this transfer (rule 19), a page of them. */
  async function showNamePicker(bot, query, requestId, { all = false, page = 0 } = {}) {
    const row = await namable(bot, query, requestId);
    if (!row) return true;
    const userId = String(query.from.id);
    const aj = row.actionJSON;
    const ref = shortTransferRef(requestId);
    const head = `👤 *Name the customer of ${ref}*\n${headOf(aj)}`;
    const back = [{ text: '⬅ Back', callback_data: `trf:info:${requestId}` }];
    let offer;
    try {
      offer = await transferAudience.customersFor(userId, aj.to);
    } catch (e) {
      logger.warn(`transferFlow: the customer list could not be read for ${userId}: ${e.message}`);
      await ack(bot, query);
      await draw(bot, query, `${head}\n⚠️ The customer list could not be read right now. Nothing was changed.`,
        [[{ text: '🔄 Try again', callback_data: `trf:nc:${requestId}` }], back]);
      return true;
    }
    await ack(bot, query);
    const list = (all ? offer.all : offer.list)
      .filter((c) => c && c.customer_id && c.name && fits(`trf:ncy:${requestId}:${c.customer_id}`));
    const pg = listPager.paginate(list, page, PER_PAGE);
    const admin = require('../middlewares/auth').isAdmin(userId);
    let scope = `${aj.to} customers`;
    if (all) scope = admin ? 'All customers' : 'Customers of your area';
    const hint = list.length
      ? italic(`${scope} · 🆕 not bought yet`)
      : italic(all ? 'No customer is on the list yet.' : `No customer of ${aj.to} is on the list yet.`);
    const rows = chunk(pg.items.map((c) => ({
      text: cut(customerScope.chipLabel(c)), callback_data: `trf:ncc:${requestId}:${c.customer_id}`,
    })), 2);
    const nav = listPager.navRow(pg, (n) => `trf:ncl:${requestId}:${all ? 'a' : 's'}:${n}`);
    if (nav.length) rows.push(nav);
    rows.push([all
      ? { text: `🏭 ${cut(aj.to, 24)} customers`, callback_data: `trf:ncl:${requestId}:s:0` }
      : { text: '🌐 All customers', callback_data: `trf:ncl:${requestId}:a:0` }]);
    rows.push(back);
    const foot = pg.pages > 1 ? `${listPager.pageSuffix(pg, '\n\n')} · A–Z` : '';
    await draw(bot, query, `${head}\n${hint}${foot}`, rows);
    return true;
  }

  /** The customer this person may name, by id, from a fresh read; null when not on their list. */
  async function offered(userId, to, customerId) {
    const offer = await transferAudience.customersFor(userId, to);
    const want = String(customerId || '').trim().toUpperCase();
    if (!offer.inArea || !want) return null;
    return [...offer.list, ...offer.all].find((c) => c && String(c.customer_id || '').trim().toUpperCase() === want) || null;
  }

  /** "Name X as the customer of …?" — asked once, because it cannot be changed afterwards. */
  async function askName(bot, query, requestId, customerId) {
    const row = await namable(bot, query, requestId);
    if (!row) return true;
    let c;
    try { c = await offered(String(query.from.id), row.actionJSON.to, customerId); } catch (_) {
      await toast(bot, query, 'The customer list could not be read right now. Try again in a minute.');
      return true;
    }
    if (!c) {
      await toast(bot, query, 'That customer is no longer on your list. Pick again.');
      return showNamePicker(bot, query, requestId);
    }
    await ack(bot, query);
    await draw(bot, query,
      `👤 Name ${bold(c.name)} as the customer of *${shortTransferRef(requestId)}*?\n_It cannot be changed afterwards._`,
      [[{ text: '✅ Yes, name', callback_data: `trf:ncy:${requestId}:${c.customer_id}` }],
        [{ text: '⬅ Back', callback_data: `trf:nc:${requestId}` }]]);
    return true;
  }

  /** ✅ Yes, name: the service checks everything again, then everyone on the transfer is told. */
  async function doName(bot, query, requestId, customerId) {
    const userId = String(query.from.id);
    let res;
    try {
      res = await transferService.nameCustomer(requestId, userId, customerId);
    } catch (e) {
      logger.warn(`transferFlow: naming the customer of ${requestId} failed: ${e.message}`);
      await toast(bot, query, 'Nothing was changed: the customer could not be saved right now. Try again in a minute.');
      return true;
    }
    if (!res.ok) {
      await toast(bot, query, res.message || 'Nothing was changed.');
      if (res.named) await showInfo(bot, query, requestId, true);
      return true;
    }
    // The tapped message becomes the transfer's own view, which now names the customer.
    await showInfo(bot, query, requestId, true);
    const row = { requestId, ...(await rowOr(requestId, res.aj)) };
    await tellEveryone(bot, row, userId,
      `👤 *${shortTransferRef(requestId)}* is for ${bold(res.aj.customer)} · named by ${md(await actorName(userId))}`);
    return true;
  }

  /** The stored row (who raised it, the people on it); falls back to the facts in hand. */
  async function rowOr(requestId, aj) {
    try {
      const row = await transferService.findTransfer(requestId);
      if (row) return row;
    } catch (_) { /* the facts in hand name the dispatcher and the receiver */ }
    return { requestId, status: 'pending', actionJSON: aj || {} };
  }

  /* ── 📅 Change / Add needed-by date ───────────────────────────────────── */

  /** The transfer, when this person may move its date now; else a toast and null. */
  async function movable(bot, query, requestId) {
    const userId = String(query.from.id);
    let row;
    try { row = await transferService.findTransfer(requestId); } catch (_) {
      await toast(bot, query, 'The transfer could not be read right now. Try again in a minute.');
      return null;
    }
    if (!row) { await toast(bot, query, 'Transfer not found.'); return null; }
    if (String(row.status || '').toLowerCase() !== 'pending') {
      await toast(bot, query, 'This transfer is closed: its date can no longer be moved.');
      await showInfo(bot, query, requestId, true);
      return null;
    }
    if (!transferAudience.mayMoveDate(row, userId, todayInLagos())) {
      const mine = transferPurpose.seatsOf(row).requester === userId;
      await toast(bot, query, mine
        ? 'The day has passed: an admin can still move the date.'
        : 'The person who raised this transfer, or an admin, moves its date.');
      if (mine) await showInfo(bot, query, requestId, true);
      return null;
    }
    return row;
  }

  const dateHead = (row) => {
    const aj = row.actionJSON || {};
    if (!transferPurpose.isForCustomer(aj)) return '📅 *Date for this transfer*';
    return transferPurpose.customerState(aj) === 'named'
      ? `📅 *Expected supply date* · ${md(aj.customer)}`
      : '📅 *Expected supply date*';
  };

  /** The date screen of step 8, for a transfer that is already sent. */
  async function showDateMove(bot, query, requestId, note = '') {
    const row = await movable(bot, query, requestId);
    if (!row) return true;
    await ack(bot, query);
    const aj = row.actionJSON;
    const today = todayInLagos();
    const set = transferPurpose.isDay(aj.expectedOn);
    const p = `trf:cx:${requestId}`;
    const out = [dateHead(row), `The goods must be at ${bold(aj.to)} by this day.`,
      italic(set ? `${shortTransferRef(requestId)} · now: ${fmtDate(aj.expectedOn)}` : `${shortTransferRef(requestId)} · no date yet`)];
    if (note) out.push(note);
    const rows = transferPurpose.quickDays(today).map((d) => [{ text: d.label, callback_data: `${p}:dd:${d.iso}` }]);
    const month = set && aj.expectedOn >= today ? aj.expectedOn.slice(0, 7) : today.slice(0, 7);
    rows.push([{ text: '🗓 Pick from calendar', callback_data: `${p}:dm:${month}` }]);
    if (set && !transferPurpose.isForCustomer(aj)) rows.push([{ text: '🗑 No date', callback_data: `${p}:dn` }]);
    rows.push([{ text: '⬅ Back', callback_data: `trf:info:${requestId}` }]);
    await draw(bot, query, out.join('\n'), rows);
    return true;
  }

  async function showDateCalendar(bot, query, requestId, ym) {
    const row = await movable(bot, query, requestId);
    if (!row) return true;
    await ack(bot, query);
    const aj = row.actionJSON;
    const max = maxDaysOf(await settings());
    const rows = dateCalendar.futureCalendarRows(`trf:cx:${requestId}`, ym, { maxDaysAhead: max, highlight: aj.expectedOn });
    await draw(bot, query,
      `📅 *Pick the day* · up to ${max} days ahead\nThe goods must be at ${bold(aj.to)} by this day.\n${italic(shortTransferRef(requestId))}`,
      rows);
    return true;
  }

  /** A day (or "no date") tapped: the service checks everything again, then everyone is told. */
  async function doMoveDate(bot, query, requestId, iso) {
    const userId = String(query.from.id);
    let res;
    try {
      res = await transferService.setExpected(requestId, userId, iso);
    } catch (e) {
      logger.warn(`transferFlow: moving the date of ${requestId} failed: ${e.message}`);
      await toast(bot, query, 'Nothing was changed: the date could not be saved right now. Try again in a minute.');
      return true;
    }
    if (!res.ok) {
      // A day that has passed since the card was drawn is asked again; any
      // other refusal says why and leaves the card as it is.
      if (/cannot be picked/.test(res.message || '')) return showDateMove(bot, query, requestId, '⚠️ That day cannot be picked any more. Pick again.');
      await toast(bot, query, res.message || 'Nothing was changed.');
      return true;
    }
    await showInfo(bot, query, requestId, true);
    if (res.unchanged) return true;
    const ref = shortTransferRef(requestId);
    const who = md(await actorName(userId));
    const was = res.was ? transferPurpose.dayMonth(res.was) : '';
    let line;
    if (!iso) line = `📅 *${ref}*: the needed-by date was taken off${was ? ` (was ${was})` : ''} · ${who}`;
    else line = `📅 *${ref}* now needed by *${fmtDate(iso)}*${was ? ` (was ${was})` : ''} · ${who}`;
    await tellEveryone(bot, await rowOr(requestId, res.aj), userId, line);
    return true;
  }

  /* ── the new customer's own request was decided (decision 1) ──────────── */

  /**
   * One line to the people on a transfer whose NEW customer an admin decided:
   * approved → "is now a customer"; not approved → the way forward, with
   * 👤 Name the customer for a reader who may name.
   * @param {object} row the transfer as it stands after the decision
   * @param {{state:'approved'|'refused', name?:string}} outcome
   * @param {string} [exceptId] nobody is skipped unless given
   */
  async function tellCustomerDecision(bot, row, outcome, exceptId = '') {
    const aj = (row && row.actionJSON) || {};
    const ref = shortTransferRef(row.requestId);
    const name = String((outcome && outcome.name) || aj.customer || (aj.customerPending && aj.customerPending.name) || '').trim();
    const approved = String(outcome && outcome.state) === 'approved';
    const text = approved
      ? `👤 *${ref}*: ${bold(name)} is now a customer`
      : `👤 *${ref}*: ${bold(name)} was not approved`;
    return tellEveryone(bot, row, exceptId, text, async (readerId) => {
      const rows = [];
      if (!approved) {
        let may = false;
        try { may = await transferAudience.mayName(row, readerId); } catch (_) { /* no button */ }
        if (may) rows.push([{ text: '👤 Name the customer', callback_data: `trf:nc:${row.requestId}` }]);
      }
      return [...rows, ...viewKb(row.requestId)];
    });
  }

  /**
   * A tap on one of this module's buttons.
   * @returns {Promise<boolean>} true when the callback was one of them
   */
  async function handle(bot, query, data) {
    const parts = String(data).split(':');
    const verb = parts[1];
    const requestId = parts[2];
    if (!requestId || !query.message) return false;
    if (verb === 'nc') return showNamePicker(bot, query, requestId);
    if (verb === 'ncl') {
      return showNamePicker(bot, query, requestId, { all: parts[3] === 'a', page: parseInt(parts[4], 10) || 0 });
    }
    if (verb === 'ncc') return askName(bot, query, requestId, parts.slice(3).join(':'));
    if (verb === 'ncy') return doName(bot, query, requestId, parts.slice(3).join(':'));
    if (verb === 'cd') return showDateMove(bot, query, requestId);
    if (verb === 'cx') {
      const op = parts[3];
      if (op === 'noop') { await ack(bot, query); return true; }
      if (op === 'dq') return showDateMove(bot, query, requestId);
      if (op === 'dm') return showDateCalendar(bot, query, requestId, parts[4]);
      if (op === 'dn') return doMoveDate(bot, query, requestId, null);
      if (op === 'dd') return doMoveDate(bot, query, requestId, parts[4]);
      await ack(bot, query);
      return true;
    }
    return false;
  }

  return { handle, showNamePicker, askName, doName, showDateMove, showDateCalendar, doMoveDate, tellEveryone, tellCustomerDecision };
}

module.exports = { create };
