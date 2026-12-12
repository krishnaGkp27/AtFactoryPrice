'use strict';
/**
 * TRF-20 (4/8) — nothing sits silently.
 *
 * The hourly approval sweep (APR-1) deliberately excludes transfers: their
 * lifecycle rides the trf:* buttons, not approve:/reject:. The owner's data
 * showed the cost of that silence — five transfers parked since 10-Aug that
 * nobody was ever nagged about, and a load raised three times in one day
 * because the first two sat unseen. This sweep re-sends the HOLDER's own
 * card, in the seat that holds it:
 *
 *   requested     → the dispatcher's card (Accept & dispatch / Decline)
 *   in_transit    → the receiver's card (Received / Reject)
 *   admin_review  → the admins' review card (Approve / Send back)
 *
 * and, after `TRANSFER_STALE_DAYS` (Settings, default 3; 0 = off), tells
 * every admin `⚠️ 18Sep·02 · 🔴 LAG▸KAN · 10B has waited 5d on Abdul` with
 * an Open button — the escalation the ops team asked for in all but words.
 *
 * Cadence follows APPROVAL_REMINDER_HOURS like every other reminder; one
 * card per transfer per window, oldest first (a stuck transfer is the
 * point, so no backlog guard hides the old ones), at most CAP per sweep.
 * Best-effort throughout: a failed DM never stops the next one.
 *
 * TRF-25 (§6) — the LATE notice. A transfer that carries a needed-by day
 * (`expectedOn`) and whose goods have not all arrived (or been reported) by
 * the end of that day is told ONCE to the person who raised it and to every
 * admin: `⚠️ *11Dec·01 · 🔴 LAG▸KAN · 7B* is late` + the short line + the
 * waiting line + 🔍 View details (and 👤 Name the customer while none is
 * named, to a reader who may name). That pass runs on EVERY hourly call,
 * before the holder pass and independent of its window, of reminders being
 * switched on, and of the ten-oldest cap: it looks at every open transfer.
 * Once only: this process remembers what it told, and the Postgres transfer
 * events keep `late_told` across restarts (without a database a restart may
 * repeat a notice once — the spec accepts that). A notice that reached
 * nobody is not recorded and is tried again at the next tick.
 */
const settingsRepository = require('../repositories/settingsRepository');
const usersRepository = require('../repositories/usersRepository');
const config = require('../config');
const logger = require('../utils/logger');

const MIN_AGE_MS = 10 * 60 * 1000;
const CAP = 10;
const _remindedAt = new Map();
let _lastSweepMs = 0;
// TRF-25 — transfer ids this process has told late (the floor under the
// Postgres `late_told` events: never told twice by one process).
const _lateTold = new Set();

async function staleDays() {
  const dflt = Number(settingsRepository.DEFAULTS.TRANSFER_STALE_DAYS) || 0;
  try {
    const all = await settingsRepository.getAll();
    const raw = all && all.TRANSFER_STALE_DAYS;
    if (raw === undefined || raw === null || String(raw).trim() === '') return dflt;
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 ? v : dflt;
  } catch (_) { return dflt; }
}

async function nameMap(ids) {
  const out = {};
  try {
    for (const u of await usersRepository.getAll()) out[String(u.user_id)] = u.name || String(u.user_id);
  } catch (_) { /* raw ids */ }
  for (const id of ids) if (id && !out[String(id)]) out[String(id)] = String(id);
  return out;
}

function ageDays(row, now) {
  const t = Date.parse(String(row.createdAt || ''));
  return Number.isFinite(t) ? Math.floor((now - t) / 86400000) : 0;
}

const send = (bot, to, text, kb) => bot.sendMessage(String(to), text,
  { parse_mode: 'Markdown', ...(kb ? { reply_markup: kb } : {}) });

/**
 * TRF-25 §6 — the late notice for one transfer, in the reader's chat.
 * @returns {{text:string, kb:object}}
 */
async function lateNotice(row, readerId, names, today) {
  const transferRow = require('./transferRow');
  const transferPurpose = require('./transferPurpose');
  const transferAudience = require('./transferAudience');
  const { waitingLine } = require('../flows/transferFlow')._internals;
  const text = [
    `⚠️ *${transferRow.label(row)}* is late`,
    transferPurpose.shortOf(row, { today }),
    waitingLine(row, names),
  ].filter(Boolean).join('\n');
  const kb = [];
  let mayName;
  try { mayName = await transferAudience.mayName(row, readerId); } catch (_) { mayName = false; }
  if (mayName) kb.push([{ text: '👤 Name the customer', callback_data: `trf:nc:${row.requestId}` }]);
  kb.push([{ text: '🔍 View details', callback_data: `trf:info:${row.requestId}` }]);
  return { text, kb: { inline_keyboard: kb } };
}

/**
 * TRF-25 §6 — tell every open transfer that has become late, once. Runs on
 * every call (the hourly tick), whatever the reminder cadence.
 * @param {object} bot
 * @param {{now?:number, today?:string}} [opts] today = the Lagos day (tests)
 * @returns {Promise<number>} transfers told late in this pass
 */
async function sweepLate(bot, { today } = {}) {
  try {
    const transferService = require('./transferService');
    const transferPurpose = require('./transferPurpose');
    const pg = require('../repositories/transfersPgRepository');
    const day = transferPurpose.isDay(today) ? today : require('../utils/dates').todayInLagos();
    const open = await transferService.getOpenTransfers();
    const late = open.filter((t) => t && t.requestId && !_lateTold.has(String(t.requestId))
      && transferPurpose.lateOf(t, day).late);
    if (!late.length) return 0;
    // Told by an earlier process (a restart): the database remembers. null =
    // no database (or it could not be read): this process's memory decides.
    let toldBefore = null;
    try { toldBefore = await pg.refsWithEvent('late_told'); } catch (_) { toldBefore = null; }
    const admins = ((config.access && config.access.adminIds) || []).map(String);
    let told = 0;
    for (const t of late) {
      const id = String(t.requestId);
      if (toldBefore && toldBefore.has(id)) { _lateTold.add(id); continue; }
      const aj = t.actionJSON || {};
      const readers = [];
      for (const r of [t.user, ...admins]) {
        const u = String(r == null ? '' : r).trim();
        if (u && !readers.includes(u)) readers.push(u);
      }
      try {
        const names = await nameMap([t.user, aj.dispatcher, aj.receiver]);
        const delivered = [];
        for (const reader of readers) {
          try {
            const card = await lateNotice(t, reader, names, day);
            await send(bot, reader, card.text, card.kb);
            delivered.push(reader);
          } catch (e) { logger.warn(`transferReminder: late notice ${id} to ${reader} failed: ${e.message}`); }
        }
        // Reached nobody: not recorded, tried again at the next tick.
        if (!delivered.length) continue;
        _lateTold.add(id);
        const lateBy = transferPurpose.lateOf(t, day);
        try {
          await pg.event(id, 'late_told', 'bot', { expectedOn: aj.expectedOn, days: lateBy.days, on: day, to: delivered });
        } catch (e) { logger.warn(`transferReminder: late_told event for ${id} not kept: ${e.message}`); }
        told += 1;
      } catch (e) {
        logger.warn(`transferReminder: late notice for ${id} failed: ${e.message}`);
      }
    }
    if (told) logger.info(`transferReminder: told ${told} late transfer(s)`);
    return told;
  } catch (e) {
    logger.error('transferReminder late pass failed:', e.message);
    return 0;
  }
}

/**
 * The hourly call: the late pass (every time), then the holder pass (once a
 * reminder window).
 * @param {object} bot
 * @param {{now?:number, today?:string}} [opts]
 * @returns {Promise<number>} holder cards sent
 */
async function sweep(bot, opts = {}) {
  await sweepDecisions(bot);
  await sweepLate(bot, opts);
  return sweepHolders(bot, opts);
}

/**
 * TRF-25 (decision 1) — a transfer whose new customer was decided, and whose
 * people were never told: the decision could not be written onto it, or the
 * request was closed and its closing step did not get to run. Nobody has to
 * open the transfer for it to be put right: every hourly call settles it and
 * tells its people, once (the same step the transfer's own card runs). Open
 * transfers and transfers already received alike: the goods may arrive
 * before the customer is decided.
 * @param {object} bot
 * @returns {Promise<number>} transfers looked at
 */
async function sweepDecisions(bot) {
  try {
    const transferService = require('./transferService');
    const owing = await transferService.transfersOwingDecisionNotice();
    if (!owing.length) return 0;
    const transferFlow = require('../flows/transferFlow');
    for (const t of owing) await transferFlow.settleCustomerNotice(bot, t);
    return owing.length;
  } catch (e) {
    logger.error('transferReminder decision pass failed:', e.message);
    return 0;
  }
}

/**
 * @param {object} bot
 * @param {{now?:number}} [opts]
 * @returns {Promise<number>} holder cards sent
 */
async function sweepHolders(bot, { now = Date.now() } = {}) {
  try {
    const reminderPolicy = require('./reminderPolicy');
    const hours = await reminderPolicy.hoursForAdmin();
    if (!hours || hours <= 0) return 0;
    const windowMs = hours * 60 * 60 * 1000;
    if (_lastSweepMs && now - _lastSweepMs < windowMs) return 0;
    _lastSweepMs = now;

    const transferService = require('./transferService');
    const tf = require('../flows/transferFlow');
    const transferRow = require('./transferRow');
    const { dispatcherCard, receiverCard, waitingLine, sendAdminReviewCards } = tf._internals;
    const stale = await staleDays();

    const due = (await transferService.getOpenTransfers())
      .filter((t) => {
        const created = Date.parse(t.createdAt || '') || 0;
        if (now - created < MIN_AGE_MS) return false;
        return now - (_remindedAt.get(t.requestId) || 0) >= windowMs;
      })
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(0, CAP);

    let sent = 0;
    for (const t of due) {
      const aj = t.actionJSON || {};
      try {
        const names = await nameMap([t.user, aj.dispatcher, aj.receiver]);
        const days = ageDays(t, now);
        const head = `⏰ *Reminder — this transfer is still waiting*\n`;
        let holder = null;
        if (aj.stage === 'in_transit' && aj.pendingReceipt) {
          // TRF-22 — a reported receipt waits on the admins, not the receiver.
          await tf._internals.sendReceiptReviewCards(bot, t.requestId);
        } else if (aj.stage === 'in_transit') {
          holder = aj.receiver;
          // The heading is fitted WITH the card: one message, whatever the load.
          const card = receiverCard(t.requestId, aj, waitingLine(t, names), { prefix: () => head });
          await send(bot, holder, card.text, card.kb);
        } else if (aj.stage === 'admin_review') {
          await sendAdminReviewCards(bot, t.requestId);
        } else {
          holder = aj.dispatcher;
          const card = dispatcherCard(t.requestId, aj, names[String(aj.receiver)], waitingLine(t, names));
          await send(bot, holder, head + card.text, card.kb);
        }
        // Escalation: past the stale line, every admin hears it — except the
        // holder, who just received the card itself.
        if (stale > 0 && days >= stale && aj.stage !== 'admin_review' && !(aj.stage === 'in_transit' && aj.pendingReceipt)) {
          const label = transferRow.label(t);
          const who = names[String(holder)] || String(holder || 'nobody');
          const verb = aj.stage === 'in_transit' ? 'confirm receipt' : 'dispatch';
          const kb = { inline_keyboard: [[{ text: `📋 Open ${require('./approvalCards').shortTransferRef(t.requestId)}`, callback_data: `trf:lcard:${t.requestId}` }]] };
          for (const adminId of config.access.adminIds) {
            if (String(adminId) === String(holder)) continue;
            try {
              await send(bot, adminId, `⚠️ *${label}* has waited *${days}d* on ${who} to ${verb}.`, kb);
            } catch (e) { logger.warn(`transferReminder: escalation to ${adminId} failed: ${e.message}`); }
          }
        }
        _remindedAt.set(t.requestId, now);
        sent += 1;
      } catch (e) {
        logger.warn(`transferReminder: card for ${t.requestId} failed: ${e.message}`);
      }
    }
    if (sent) logger.info(`transferReminder: re-sent ${sent} transfer card(s)`);
    return sent;
  } catch (e) {
    logger.error('transferReminder sweep failed:', e.message);
    return 0;
  }
}

function _resetForTests() { _remindedAt.clear(); _lastSweepMs = 0; _lateTold.clear(); }

module.exports = { sweep, sweepLate, sweepDecisions, sweepHolders, lateNotice, staleDays, _resetForTests };
