'use strict';
/**
 * TRF-25 — the screens the transfer wizard gained between "who dispatches,
 * who receives" and the confirm card:
 *
 *   step 7   Who is it for?            one tap gives the reason AND the customer
 *            (the customer is not listed: ➕ New customer · 📨 Name later)
 *   step 8   The expected supply date  one tap, or a calendar of days ahead
 *
 * Nothing is typed on these screens (BUSINESS_RULES §9: a customer is
 * picked, never free-typed). Picking stays inside rule 19: the list comes
 * from transferAudience.customersFor, which offers a store's customers only
 * to a person whose own area holds that store. A tap is checked AGAIN
 * against a fresh read, so an old card cannot name a customer who has left
 * the list or the person's area.
 *
 * The flow hands in its own helpers (the renderer, the button rows, the
 * confirm card), so this module keeps no second copy of them.
 *
 * Session steps: `who` · `who_nl` (not listed) · `date` · `date_cal`.
 *
 * Callbacks, all under `trf:u:` —
 *   c:<i> a customer (index into the whole list) · pg:<n> a page ·
 *   all / st the 🌐 All customers switch · stock · r:<i> a reason listed in
 *   Settings · nl not listed · later · new · keep (carry on with the new
 *   customer already sent for approval) · retry ·
 *   dd:<YYYY-MM-DD> a day · dm:<YYYY-MM> a month · dq back to the quick days ·
 *   dn no date · dt the date screen from the confirm card · noop.
 */

const sessionStore = require('../utils/sessionStore');
const auth = require('../middlewares/auth');
const logger = require('../utils/logger');
const { chunk } = require('../utils/flowKit');
const listPager = require('../utils/listPager');
const dateCalendar = require('../utils/dateCalendar');
const fmtDate = require('../utils/formatDate');
const { todayInLagos } = require('../utils/dates');
const transferPurpose = require('../services/transferPurpose');
const transferAudience = require('../services/transferAudience');
const transferService = require('../services/transferService');
const customerScope = require('../services/customerScope');

const P = 'trf:u';
const PER_PAGE = 8;
const CHIP_MAX = 40;
const FACT_KEYS = ['purpose', 'customer', 'customerId', 'customerRequestId', 'customerPending', 'expectedOn'];
const VIEW_KEYS = ['_custIds', '_custPage', '_custAll', '_reasons', '_dateFrom', '_mayAdd', '_mayKeep'];
const { bold, italic, md } = transferPurpose;

const cut = (s, n = CHIP_MAX) => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const idKey = (v) => String(v == null ? '' : v).trim().toUpperCase();

/** Forget what the transfer is for: a customer belongs to one destination's list. */
function clearFacts(session) {
  for (const k of [...FACT_KEYS, ...VIEW_KEYS]) delete session[k];
}

/** Set what the transfer is for. A date is kept only from one customer to another. */
function setFacts(session, facts) {
  const keepDate = facts.purpose && facts.purpose.code === transferPurpose.CUSTOMER
    && transferPurpose.isForCustomer(session) ? session.expectedOn : undefined;
  for (const k of FACT_KEYS) delete session[k];
  Object.assign(session, facts);
  if (keepDate) session.expectedOn = keepDate;
}

async function settings() {
  try { return await require('../repositories/settingsRepository').getAll(); } catch (_) { return {}; }
}

/** How far ahead the expected day may lie (Settings TRANSFER_EXPECTED_MAX_DAYS, default 60). */
function maxDaysOf(s) {
  const n = Math.floor(Number(s && s.TRANSFER_EXPECTED_MAX_DAYS));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 366) : 60;
}

/**
 * @param {object} deps the flow's own helpers
 * @param {Function} deps.render       the flow's anchored renderer
 * @param {Function} deps.navRow       (label?) → [⬅ Back, ❌ Cancel]
 * @param {Function} deps.cancelRow    () → [❌ Cancel]
 * @param {Function} deps.headOf       (draft) → "*Lagos* → *Kano office* · 7 bale(s)"
 * @param {Function} deps.showConfirm  the confirm card
 * @param {Function} deps.backToGoods  step 5 again (the people are asked again)
 * @param {{newCustomer: Function|null}} deps.doors  the ➕ New customer door, when wired
 * @param {Function} deps.openNewCustomer  (bot, query, session) → hands the transfer to that door
 */
function create({ render, navRow, cancelRow, headOf, showConfirm, backToGoods, doors, openNewCustomer }) {
  /** The way out of step 7: the tile goes back to the goods; the typed line and the cart door have ❌ Cancel only. */
  const exitRow = (session) => (session.cartOrigin ? cancelRow() : navRow('⬅ Back to goods'));

  /** The rows every form of step 7 ends with: store stock, the reasons listed in Settings, the way out. */
  function tailRows(session, reasons) {
    return [
      [{ text: '🏬 Store stock, no customer', callback_data: `${P}:stock` }],
      ...reasons.map((r, i) => [{ text: cut(transferPurpose.reasonText(r.label), 60), callback_data: `${P}:r:${i}` }]),
      exitRow(session),
    ];
  }

  /**
   * A NEW customer this wizard already sent for approval (the door's
   * Submit), when the person comes back to step 7, by one ⬅ Back or over the
   * goods: the request is with the admins whatever is picked now, so the
   * card says so and offers to carry on with that customer. The card says
   * how that request stands NOW: an admin may have decided it meanwhile, and
   * a customer who was not approved is not offered again.
   * @returns {Promise<{line:string, row:Array|null}|null>}
   */
  async function sentForApproval(session) {
    const sent = session._sentCustomer;
    if (!sent || !sent.name || !sent.requestId) return null;
    const name = sent.name;
    const row = [{ text: cut(`🆕 ${name} · continue`, 60), callback_data: `${P}:keep` }];
    let state;
    try {
      state = await transferService.customerRequestState(sent.requestId);
    } catch (e) {
      // Not known right now: nothing is claimed about it, and Send reads it again.
      logger.warn(`transferFlow: the request of ${sent.requestId} could not be read: ${e.message}`);
      return { line: `🆕 ${bold(name)} was sent to the admins for approval.`, row };
    }
    if (state === 'refused') {
      return { line: `⚠️ ${bold(name)} was not approved as a customer.\n${italic('Pick another customer, or 📨 Name later.')}`, row: null };
    }
    if (state === 'approved') return { line: `✅ ${bold(name)} is now a customer.`, row };
    return {
      line: `🆕 ${bold(name)} is waiting for the admins' approval.\n${italic('Pick someone else and that request still stays with the admins.')}`,
      row,
    };
  }

  /**
   * Step 7 — Who is it for?
   * @param {string} [note] one line above the chips (a tap that could not be taken)
   */
  async function showWhoFor(bot, chatId, userId, note = '') {
    const session = sessionStore.get(userId);
    if (!session) return;
    session.step = 'who';
    const st = await settings();
    const reasons = transferPurpose.reasonsFrom(st.TRANSFER_REASONS);
    session._reasons = reasons.map((r) => r.label);
    session._custIds = [];
    // ➕ New customer is offered only where it can be used: on the list of a
    // store in the person's own area, with the door wired, while adding
    // customers is not paused (Settings CUSTOMER_CREATION_ENABLED).
    session._mayAdd = false;
    session._mayKeep = false;
    const plainHead = `🚚 ${headOf(session)}\n\nWho is it for?`;

    let offer;
    try {
      offer = await transferAudience.customersFor(userId, session.to);
    } catch (e) {
      // A list that cannot be read is never an empty list: say so, lose nothing.
      logger.warn(`transferFlow: the customer list could not be read for ${userId}: ${e.message}`);
      sessionStore.set(userId, session);
      await render(bot, chatId, userId,
        `${plainHead}\n⚠️ The customer list could not be read right now. Nothing is lost.`,
        [[{ text: '🔄 Try again', callback_data: `${P}:retry` }],
          [{ text: '📨 Name later', callback_data: `${P}:later` }],
          ...tailRows(session, reasons),
          // A sheet that will not read may not read for a while: the way out
          // to the menu is on this card too.
          [{ text: '🏠 Back to menu', callback_data: 'act:__back__' }]]);
      return;
    }

    if (!offer.inArea) {
      // Rule 19 — a store outside the person's own area shows no customer.
      let receiverNames = false;
      try {
        receiverNames = !!(session.receiver && session.receiver.user_id
          && await transferAudience.inOwnArea(session.receiver.user_id, session.to));
      } catch (_) { /* unknown: an admin names the customer */ }
      const who = receiverNames && session.receiver.name
        ? `${session.receiver.name} or an admin names the customer.`
        : 'An admin names the customer.';
      sessionStore.set(userId, session);
      await render(bot, chatId, userId,
        `${plainHead}\n${italic(`${session.to} is outside your area: its customers are not shown. ${who}`)}`,
        [[{ text: '📨 Name later', callback_data: `${P}:later` }], ...tailRows(session, reasons)]);
      return;
    }
    // In the person's own area: a new customer this wizard sent for approval
    // can be carried on with.
    const sent = await sentForApproval(session);
    session._mayKeep = !!(sent && sent.row);
    const head = `${plainHead}${sent ? `\n${sent.line}` : ''}`;
    const sentRows = sent && sent.row ? [sent.row] : [];

    const all = !!session._custAll;
    const list = (all ? offer.all : offer.list).filter((c) => c && c.customer_id && c.name);
    const pg = listPager.paginate(list, session._custPage, PER_PAGE);
    session._custPage = pg.page;
    // The session keeps the WHOLE list's ids; a chip carries its absolute index.
    session._custIds = list.map((c) => String(c.customer_id));
    session._mayAdd = !!doors.newCustomer && Number(st.CUSTOMER_CREATION_ENABLED ?? 1) === 1;
    sessionStore.set(userId, session);

    let scope = `${session.to} customers`;
    if (all) scope = auth.isAdmin(userId) ? 'All customers' : 'Customers of your area';
    let hint = italic(`${scope} · 🆕 not bought yet`);
    if (!list.length) hint = italic(all ? 'No customer is on the list yet.' : `No customer of ${session.to} is on the list yet.`);

    const rows = [...sentRows, ...chunk(pg.items.map((c, i) => ({
      text: cut(customerScope.chipLabel(c)), callback_data: `${P}:c:${pg.start + i}`,
    })), 2)];
    const nav = listPager.navRow(pg, (n) => `${P}:pg:${n}`);
    if (nav.length) rows.push(nav);
    rows.push([
      all
        ? { text: `🏭 ${cut(session.to, 24)} customers`, callback_data: `${P}:st` }
        : { text: '🌐 All customers', callback_data: `${P}:all` },
      // Where a customer cannot be added now, one who is not listed is named later.
      session._mayAdd
        ? { text: '❔ Not listed', callback_data: `${P}:nl` }
        : { text: '📨 Name later', callback_data: `${P}:later` },
    ]);
    rows.push(...tailRows(session, reasons));
    const foot = pg.pages > 1 ? `${listPager.pageSuffix(pg, '\n\n')} · A–Z` : '';
    await render(bot, chatId, userId, `${head}\n${hint}${note ? `\n${note}` : ''}${foot}`, rows);
  }

  /** The customer is not listed: add them now, or name them later. */
  async function showNotListed(bot, chatId, userId) {
    const session = sessionStore.get(userId);
    if (!session) return;
    session.step = 'who_nl';
    sessionStore.set(userId, session);
    await render(bot, chatId, userId,
      '👤 *The customer is not listed*\n\n'
      + '➕ *New customer*: add them now and carry on with the transfer. An admin approves the customer as usual.\n\n'
      + '📨 *Name later*: send the transfer now. The customer is named on it afterwards.',
      [[{ text: '➕ New customer', callback_data: `${P}:new` }, { text: '📨 Name later', callback_data: `${P}:later` }],
        [{ text: '⬅ Back to customers', callback_data: 'trf:back' }]]);
  }

  /**
   * Step 8 — the expected supply date. For a customer it is asked; for store
   * stock it is offered from the confirm card and may be taken off again.
   * @param {string} [note] one line under the head (a day that could not be taken)
   */
  async function showDate(bot, chatId, userId, note = '') {
    const session = sessionStore.get(userId);
    if (!session) return;
    session.step = 'date';
    sessionStore.set(userId, session);
    const forCustomer = transferPurpose.isForCustomer(session);
    const today = todayInLagos();
    let first = '📅 *Date for this transfer*';
    if (forCustomer) {
      first = transferPurpose.customerState(session) === 'named'
        ? `📅 *Expected supply date* · ${md(session.customer)}`
        : '📅 *Expected supply date*';
    }
    const out = [first, `The goods must be at ${bold(session.to)} by this day.`];
    const set = transferPurpose.isDay(session.expectedOn);
    if (set) out.push(italic(`Now: ${fmtDate(session.expectedOn)}`));
    if (note) out.push(note);
    const rows = transferPurpose.quickDays(today).map((d) => [{ text: d.label, callback_data: `${P}:dd:${d.iso}` }]);
    const month = set && session.expectedOn >= today ? session.expectedOn.slice(0, 7) : today.slice(0, 7);
    rows.push([{ text: '🗓 Pick from calendar', callback_data: `${P}:dm:${month}` }]);
    // A transfer for a customer keeps a date; any other may go without one.
    if (!forCustomer && set) rows.push([{ text: '🗑 No date', callback_data: `${P}:dn` }]);
    rows.push(navRow());
    await render(bot, chatId, userId, out.join('\n'), rows);
  }

  /** The month grid of step 8: today and the days ahead, nothing behind. */
  async function showCalendar(bot, chatId, userId, ym) {
    const session = sessionStore.get(userId);
    if (!session) return;
    session.step = 'date_cal';
    sessionStore.set(userId, session);
    const max = maxDaysOf(await settings());
    const rows = dateCalendar.futureCalendarRows(P, ym, { maxDaysAhead: max, highlight: session.expectedOn });
    rows.push(cancelRow());
    await render(bot, chatId, userId,
      `📅 *Pick the day* · up to ${max} days ahead\nThe goods must be at ${bold(session.to)} by this day.`, rows);
  }

  /**
   * A `trf:u:*` tap. Every branch checks the step it belongs to, so a card
   * left behind by an earlier step changes nothing.
   * @param {string} rest the callback after `trf:u:`
   * @returns {Promise<boolean>} always true (the tap is consumed)
   */
  async function handle(bot, query, session, rest) {
    const chatId = query.message && query.message.chat && query.message.chat.id;
    const userId = String(query.from.id);
    const step = session.step;
    const save = () => sessionStore.set(userId, session);

    if (rest === 'noop') return true;

    if (rest === 'retry') {
      if (step === 'who') await showWhoFor(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('pg:')) {
      if (step !== 'who') return true;
      session._custPage = parseInt(rest.slice(3), 10) || 0;
      save();
      await showWhoFor(bot, chatId, userId);
      return true;
    }
    if (rest === 'all' || rest === 'st') {
      if (step !== 'who') return true;
      session._custAll = rest === 'all';
      session._custPage = 0;
      save();
      await showWhoFor(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('c:')) {
      if (step !== 'who') return true;
      const id = (session._custIds || [])[parseInt(rest.slice(2), 10)];
      if (!id) return true;
      // Checked against a fresh read: the customer is still active and still
      // one this person may pick for this destination.
      let picked = null;
      try {
        const offer = await transferAudience.customersFor(userId, session.to);
        if (offer.inArea) picked = [...offer.list, ...offer.all].find((c) => c && idKey(c.customer_id) === idKey(id)) || null;
      } catch (e) {
        logger.warn(`transferFlow: the customer pick could not be checked for ${userId}: ${e.message}`);
        await showWhoFor(bot, chatId, userId);
        return true;
      }
      if (!picked || !picked.name) {
        await showWhoFor(bot, chatId, userId, '⚠️ That customer is no longer on this list. Pick again.');
        return true;
      }
      setFacts(session, {
        purpose: { code: transferPurpose.CUSTOMER },
        customer: String(picked.name).trim(),
        customerId: String(picked.customer_id).trim(),
      });
      save();
      await showDate(bot, chatId, userId);
      return true;
    }
    if (rest === 'stock') {
      if (step !== 'who') return true;
      setFacts(session, { purpose: { code: transferPurpose.STOCK } });
      save();
      await showConfirm(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('r:')) {
      if (step !== 'who') return true;
      const label = (session._reasons || [])[parseInt(rest.slice(2), 10)];
      if (!label) return true;
      setFacts(session, { purpose: { code: transferPurpose.OTHER, label } });
      save();
      await showConfirm(bot, chatId, userId);
      return true;
    }
    if (rest === 'keep') {
      // Carry on with the new customer this wizard already sent for approval.
      const sent = session._sentCustomer;
      if (step !== 'who' || !session._mayKeep || !sent || !sent.name || !sent.requestId) return true;
      // The chip may be older than an admin's decision: a customer who was
      // not approved since is not carried on with (the card is drawn again
      // and says so). A request that cannot be read now is read again at Send.
      let now = 'waiting';
      try { now = await transferService.customerRequestState(sent.requestId); } catch (_) { /* Send reads it again */ }
      if (now === 'refused') { await showWhoFor(bot, chatId, userId); return true; }
      setFacts(session, {
        purpose: { code: transferPurpose.CUSTOMER },
        customerPending: { name: sent.name, state: 'waiting' },
        customerRequestId: sent.requestId,
      });
      save();
      await showDate(bot, chatId, userId);
      return true;
    }
    // ❔ Not listed and ➕ New customer work only from the screen that offered
    // them: a store outside the person's area, a paused customer list or a
    // card left behind opens nothing.
    if (rest === 'nl') {
      if (step === 'who' && session._mayAdd) await showNotListed(bot, chatId, userId);
      return true;
    }
    if (rest === 'later') {
      if (step !== 'who' && step !== 'who_nl') return true;
      setFacts(session, { purpose: { code: transferPurpose.CUSTOMER } });
      save();
      await showDate(bot, chatId, userId);
      return true;
    }
    if (rest === 'new') {
      if ((step !== 'who' && step !== 'who_nl') || !session._mayAdd || !doors.newCustomer) return true;
      await openNewCustomer(bot, query, session);
      return true;
    }
    if (rest === 'dt') {
      // 📅 Add / Change needed-by date on the confirm card: the card is left,
      // so the identity of that send ends with it (TRF-20).
      if (step !== 'confirm') return true;
      delete session.idemKey;
      session._dateFrom = 'confirm';
      save();
      await showDate(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('dm:')) {
      if (step !== 'date' && step !== 'date_cal') return true;
      await showCalendar(bot, chatId, userId, rest.slice(3));
      return true;
    }
    if (rest === 'dq') {
      if (step === 'date_cal') await showDate(bot, chatId, userId);
      return true;
    }
    if (rest.startsWith('dd:')) {
      if (step !== 'date' && step !== 'date_cal') return true;
      const iso = rest.slice(3);
      // The chip carries the day itself, never "tomorrow": a card drawn
      // yesterday cannot book a day it did not show. A day that has passed
      // since, or lies too far ahead, is asked again.
      if (!transferPurpose.validExpected(iso, todayInLagos(), maxDaysOf(await settings()))) {
        await showDate(bot, chatId, userId, '⚠️ That day cannot be picked any more. Pick again.');
        return true;
      }
      session.expectedOn = iso;
      delete session._dateFrom;
      save();
      await showConfirm(bot, chatId, userId);
      return true;
    }
    if (rest === 'dn') {
      if (step !== 'date' || transferPurpose.isForCustomer(session)) return true;
      delete session.expectedOn;
      delete session._dateFrom;
      save();
      await showConfirm(bot, chatId, userId);
      return true;
    }
    return true;
  }

  /**
   * ⬅ Back on one of these screens.
   * @returns {Promise<boolean>} true when the step was one of this module's
   */
  async function back(bot, chatId, userId) {
    const session = sessionStore.get(userId);
    if (!session) return false;
    if (session.step === 'who') {
      // The typed line and the cart door carry ❌ Cancel only on this step.
      if (session.cartOrigin) return true;
      clearFacts(session);
      sessionStore.set(userId, session);
      await backToGoods(bot, chatId, userId);
      return true;
    }
    if (session.step === 'who_nl') { await showWhoFor(bot, chatId, userId); return true; }
    if (session.step === 'date') {
      if (session._dateFrom === 'confirm') {
        delete session._dateFrom;
        sessionStore.set(userId, session);
        await showConfirm(bot, chatId, userId);
        return true;
      }
      await showWhoFor(bot, chatId, userId);
      return true;
    }
    if (session.step === 'date_cal') { await showDate(bot, chatId, userId); return true; }
    return false;
  }

  return { showWhoFor, showNotListed, showDate, showCalendar, handle, back };
}

module.exports = { create, clearFacts, setFacts, maxDaysOf, FACT_KEYS, _internals: { P, PER_PAGE } };
