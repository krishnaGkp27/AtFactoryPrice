'use strict';

/**
 * PWK-1 — 📷 Photo Work scheduler.
 *
 * Every five minutes (one tick about two minutes after boot):
 *   1. every active assignment: nothing left and nothing waiting → it is
 *      finished (card redrawn as done, the assigner told, closed `done`);
 *      else, when its card is due and the Lagos window is open, the card is
 *      sent again (spec §5, §6);
 *   2. the admins' daily card (spec §2), once per Lagos day, at the first
 *      check at or after PHOTO_WORK_ADMIN_HOUR and before
 *      PHOTO_WORK_TO_HOUR on a listed day (never in the evening after a
 *      deploy or an outage), only when something is missing — through the
 *      🔔 Notifications feed (`photo.missing`). When the read finds nothing
 *      missing, that Lagos day is remembered (memory) and the sheets are not
 *      read again for the card that day; a design that loses its photo later
 *      is on the next day's card.
 *
 * No active assignment and no admins' card owed: no sheet is read.
 * A sheet read that fails: that tick sends nothing and closes nothing.
 * PHOTO_WORK_ENABLED = 0: the tick does nothing.
 */

const photoWork = require('./photoWork');
const cards = require('./photoWorkCards');
const repo = require('../repositories/photoWorkRepository');
const jobRuns = require('../repositories/jobRunsRepository');
const adminFeed = require('./adminFeed');
const logger = require('../utils/logger');
const { runExclusive } = require('../utils/asyncMutex');

const TICK_MS = 5 * 60 * 1000;
const FIRST_TICK_MS = 2 * 60 * 1000;
const ADMIN_JOB = 'photo_work_admin';

let _timer = null;
let _first = null;
let _running = false;
let _adminDay = '';
/** The Lagos day whose admins' card was owed and found nothing missing (memory only). */
let _adminEmptyDay = '';
let _lastError = '';
/** Assignment ids whose assigner was told the card cannot be delivered (memory: one repeat after a redeploy). */
const _unreachableTold = new Set();

/** Log a failure once until a different one (or a clean tick) comes. */
function logOnce(msg) {
  if (msg === _lastError) return;
  _lastError = msg;
  logger.warn(`photoWorkReminder: ${msg}`);
}

/**
 * Telegram refused the card for good: the person never pressed Start,
 * blocked the bot, or the account is gone. Retrying every tick cannot help.
 */
function isUndeliverable(e) {
  const r = (e && e.response) || {};
  const code = Number(r.statusCode || (r.body && r.body.error_code) || 0);
  const text = `${(e && e.message) || ''} ${(r.body && r.body.description) || ''}`;
  return code === 403 || /bot was blocked|chat not found|user is deactivated|bot can't initiate/i.test(text);
}

/**
 * The previous card goes: deleted, or, when Telegram refuses (a message
 * older than 48 hours cannot be deleted), its buttons are taken away so no
 * old card keeps live chips. Never throws.
 */
async function retire(bot, chatId, messageId) {
  try { await bot.deleteMessage(chatId, messageId); return; } catch (_) { /* too old, or gone */ }
  try {
    await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId });
  } catch (_) { /* gone already */ }
}

/** The assigner is told once per assignment (per process) that the card cannot reach the person. */
async function tellUnreachable(bot, row, { tell = true } = {}) {
  if (!tell) { _unreachableTold.add(row.id); return; }
  if (!row.assignedBy || _unreachableTold.has(row.id)) return;
  _unreachableTold.add(row.id);
  const name = await photoWork.nameOf(row.assigneeId);
  try { await bot.sendMessage(row.assignedBy, cards.unreachableNotice(name).text); } catch (e) {
    logger.warn(`photoWorkReminder: could not tell ${row.assignedBy}: ${e.message}`);
  }
}

const lockOf = (id) => `photo_work:${id}`;

/**
 * Send (or re-send) one person's card. Also what assigning and 🔔 Remind now
 * call. One assignment, one hand at a time: the row is read again under its
 * lock, and an assignment that is no longer active gets nothing. When
 * nothing is left and nothing waits, the assignment is finished instead.
 *
 * The send is CLAIMED first (lastSentAt / sentCount / nextDueAt written,
 * only while the row is active and its lastSentAt unchanged), so a failed
 * write sends nothing and a lost claim never sends a second card. Then the
 * previous card goes (deleted, or stripped of its buttons), the new one is
 * sent and its ids stored; a failed store deletes the card just sent and
 * throws. A failed sheet read THROWS (nothing is sent or closed).
 * @param {object} bot
 * @param {object} assignment the row (its id is what counts; it is read again)
 * A card Telegram refuses for good (the person never pressed Start, or
 * blocked the bot) keeps its claim with no stored card: it is tried again a
 * day later, or at its own interval when shorter (photoWork.nextSendAt).
 * @param {{now?: Date, missing?: object, settings?: object, onlyIfDue?: boolean, tellAssigner?: boolean}} [opts]
 *   onlyIfDue (the tick): not due, or the window closed, by the fresh row = nothing sent.
 *   tellAssigner false: the caller has just shown the assigner the unreachable
 *   line on screen, so no separate message goes (the assignment counts as told).
 * @returns {Promise<{sent: boolean, finished?: boolean, ended?: boolean, notDue?: boolean,
 *   busy?: boolean, undeliverable?: boolean, messageId?: number, assignment?: object}>}
 */
function sendCard(bot, assignment, {
  now, missing, settings, onlyIfDue = false, tellAssigner = true,
} = {}) {
  const id = assignment && assignment.id;
  return runExclusive(lockOf(id), async () => {
    const at = now || new Date();
    const row = await repo.getById(id);
    if (!row || row.status !== 'active') return { sent: false, ended: true };
    const m = missing || await photoWork.missing({ now: at });
    const { left, waiting } = photoWork.leftOf(row, m);
    if (!left.length && !waiting.length) {
      await finishLocked(bot, row, { now: at });
      return { sent: false, finished: true };
    }
    const s = settings || await photoWork.settings();
    if (onlyIfDue && !(left.length && photoWork.isDue(row, at, s) && photoWork.inWindow(at, s))) {
      return { sent: false, notDue: true };
    }
    const names = await photoWork.namesFor([row.assignedBy]);
    const card = cards.employeeCard(row, left, waiting, names);

    // 1 · the claim
    const sentCount = (Number(row.sentCount) || 0) + 1;
    const lastSentAt = at.toISOString();
    const next = photoWork.nextSendAt({ ...row, lastSentAt, sentCount }, at, s, { delivered: true });
    const claimed = await repo.update(row.id, {
      lastSentAt, sentCount, nextDueAt: next ? next.toISOString() : null,
    }, { ifActive: true, ifLastSentAt: row.lastSentAt });
    if (!claimed) {
      const fresh = await repo.getById(row.id);
      return fresh && fresh.status === 'active' ? { sent: false, busy: true } : { sent: false, ended: true };
    }

    // 2 · the previous card goes
    if (row.cardChatId && row.cardMessageId) await retire(bot, row.cardChatId, row.cardMessageId);

    // 3 · the new card
    let msg;
    try {
      msg = await bot.sendMessage(row.assigneeId, card.text, { reply_markup: card.keyboard });
    } catch (e) {
      if (isUndeliverable(e)) {
        // The claim stands, with no card stored: tried again a day later
        // (or at the interval when shorter), whatever the interval.
        const retry = photoWork.nextSendAt({
          ...row, lastSentAt, sentCount, cardChatId: null, cardMessageId: null,
        }, at, s, { delivered: false });
        try {
          await repo.update(row.id, {
            cardChatId: null, cardMessageId: null, nextDueAt: retry ? retry.toISOString() : null,
          }, { ifActive: true, ifLastSentAt: lastSentAt });
        } catch (_) { /* ids only: no stored card reads as not delivered anyway */ }
        await tellUnreachable(bot, row, { tell: tellAssigner });
        return { sent: false, undeliverable: true };
      }
      // A passing failure: the claim is given back, so the next check tries again.
      try {
        await repo.update(row.id, {
          lastSentAt: row.lastSentAt, sentCount: row.sentCount, nextDueAt: row.nextDueAt,
          cardChatId: null, cardMessageId: null,
        }, { ifActive: true, ifLastSentAt: lastSentAt });
      } catch (_) { /* the claim stays: one interval is skipped */ }
      throw e;
    }

    // 4 · its ids
    const chatId = String((msg && msg.chat && msg.chat.id) || row.assigneeId);
    const messageId = msg && msg.message_id ? msg.message_id : null;
    let saved;
    try {
      saved = await repo.update(row.id, { cardChatId: chatId, cardMessageId: messageId });
    } catch (e) {
      if (messageId) { try { await bot.deleteMessage(chatId, messageId); } catch (_) { /* best effort */ } }
      throw new Error(`the card was sent but could not be remembered, so it was taken back: ${e.message}`, { cause: e });
    }
    return { sent: true, messageId, assignment: saved };
  });
}

/** Redraw a person's live card with `card`, or send it when it cannot be redrawn. */
async function redraw(bot, assignment, card) {
  if (assignment.cardChatId && assignment.cardMessageId) {
    try {
      await bot.editMessageText(card.text, {
        chat_id: assignment.cardChatId, message_id: assignment.cardMessageId, reply_markup: card.keyboard,
      });
      return;
    } catch (e) {
      if (/not modified/i.test(e && e.message)) return;
    }
  }
  try { await bot.sendMessage(assignment.assigneeId, card.text, { reply_markup: card.keyboard }); } catch (_) { /* best effort */ }
}

/** finish, already under the assignment's lock. */
async function finishLocked(bot, row, { now } = {}) {
  const closed = await photoWork.close({ id: row.id, by: null, now });
  if (!closed) return false;
  await redraw(bot, closed, cards.doneCard());
  const name = await photoWork.nameOf(row.assigneeId);
  const notice = cards.finishedNotice(name, (row.designs || []).length);
  if (row.assignedBy) {
    try { await bot.sendMessage(row.assignedBy, notice.text); } catch (e) {
      logger.warn(`photoWorkReminder: could not tell ${row.assignedBy}: ${e.message}`);
    }
  }
  return true;
}

/**
 * Nothing left and nothing waiting (spec §6): closed `done` first, only
 * while still active (so the messages go out once), then the live card
 * becomes "All photos done" and the assigner is told. Under the
 * assignment's lock; the row is read again by id.
 * @returns {Promise<boolean>} true when this call closed it
 */
function finish(bot, assignment, { now } = {}) {
  const id = assignment && assignment.id;
  return runExclusive(lockOf(id), async () => {
    const row = await repo.getById(id);
    if (!row || row.status !== 'active') return false;
    return finishLocked(bot, row, { now });
  });
}

/**
 * ⏹ Stop: the assignment ends as `stopped` (only while still active) and
 * the person's live card is redrawn as stopped. Under the assignment's lock.
 * @param {object} bot
 * @param {{id: number, by: string, now?: Date}} a
 * @returns {Promise<object|null>} the stopped row, null when it was not active
 */
function stopAndRedraw(bot, { id, by, now } = {}) {
  return runExclusive(lockOf(id), async () => {
    const ended = await photoWork.stop({ id, by, now });
    if (!ended) return null;
    try { await redraw(bot, ended, cards.stoppedCard(await photoWork.nameOf(by))); } catch (e) {
      logger.warn(`photoWorkReminder: stopped card ${id}: ${e.message}`);
    }
    return ended;
  });
}

/** Has the admins' card gone out on this Lagos day? (memory, then Postgres) */
async function adminSentOn(day) {
  if (_adminDay === day) return true;
  if (await jobRuns.hasOk(ADMIN_JOB, day)) { _adminDay = day; return true; }
  return false;
}

/**
 * One pass. Returns what it did, for tests and logs.
 * @param {object} bot
 * @param {{now?: Date}} [opts]
 */
async function tick(bot, { now } = {}) {
  const at = now || new Date();
  const out = { sent: 0, finished: 0, undeliverable: 0, adminCard: false, skipped: null };
  if (_running) { out.skipped = 'running'; return out; }
  _running = true;
  let hadError = false;
  try {
    const s = await photoWork.settings();
    if (!s.enabled) { out.skipped = 'off'; return out; }

    // Is the admins' card owed now? At or after its hour and before the
    // window's end, on a listed day — never in the evening or at night.
    const p = photoWork.lagosParts(at);
    let adminOwed = false;
    try {
      adminOwed = s.adminCard && s.days.includes(p.weekday)
        && p.hour >= s.adminHour && p.hour < Math.max(s.toHour, s.adminHour + 1)
        && _adminEmptyDay !== p.day
        && !(await adminSentOn(p.day));
    } catch (e) {
      hadError = true;
      logOnce(`admin card: ${e.message}`);
    }

    // Nothing assigned and no card owed: no sheet is read.
    const active = await repo.listActive();
    if (!active.length && !adminOwed) {
      out.skipped = 'idle';
      if (!hadError) _lastError = '';
      return out;
    }

    let m;
    try { m = await photoWork.missing({ now: at }); } catch (e) {
      logOnce(`could not read the sheets — nothing sent: ${e.message}`);
      out.skipped = 'read_failed';
      return out;
    }

    // 1 · the assignments (read every tick while any is active: finishing never waits)
    for (const a of m.assignments || []) {
      try {
        const { left, waiting } = photoWork.leftOf(a, m);
        if (!left.length && !waiting.length) {
          if (await finish(bot, a, { now: at })) out.finished += 1;
          continue;
        }
        // Nothing the person can tap (every design waits for approval): no reminder.
        if (!left.length) continue;
        if (photoWork.isDue(a, at, s) && photoWork.inWindow(at, s)) {
          const r = await sendCard(bot, a, { now: at, missing: m, settings: s, onlyIfDue: true });
          if (r.sent) out.sent += 1;
          if (r.finished) out.finished += 1;
          if (r.undeliverable) out.undeliverable += 1;
        }
      } catch (e) {
        hadError = true;
        logOnce(`assignment ${a.id}: ${e.message}`);
      }
    }

    // 2 · the admins' daily card
    try {
      if (adminOwed && !m.designs.length) _adminEmptyDay = p.day;
      else if (adminOwed) {
        const names = await photoWork.namesFor((m.assignments || []).map((a) => a.assigneeId));
        const card = cards.adminCard(m, m.assignments || [], names, { forTile: false, now: at });
        await adminFeed.notify(bot, 'photo.missing', card.text, { reply_markup: card.keyboard });
        _adminDay = p.day;
        await jobRuns.record(ADMIN_JOB, p.day, 'ok', { designs: m.designs.length });
        out.adminCard = true;
      }
    } catch (e) {
      hadError = true;
      logOnce(`admin card: ${e.message}`);
    }
    if (!out.skipped && !hadError) _lastError = '';
    return out;
  } catch (e) {
    logOnce(`tick failed: ${e.message}`);
    out.skipped = 'error';
    return out;
  } finally {
    _running = false;
  }
}

/** Arm the scheduler: one tick about two minutes after boot, then every five minutes. */
function start(bot) {
  if (_timer) return;
  const run = () => tick(bot).catch((e) => logOnce(`tick failed: ${e.message}`));
  _first = setTimeout(run, FIRST_TICK_MS);
  if (_first.unref) _first.unref();
  _timer = setInterval(run, TICK_MS);
  if (_timer.unref) _timer.unref();
}

function stopScheduler() {
  if (_first) clearTimeout(_first);
  if (_timer) clearInterval(_timer);
  _first = null;
  _timer = null;
}

function _reset() { _running = false; _adminDay = ''; _adminEmptyDay = ''; _lastError = ''; _unreachableTold.clear(); stopScheduler(); }

module.exports = {
  tick, sendCard, finish, stopAndRedraw, redraw, start, stop: stopScheduler, ADMIN_JOB, _reset,
  _internals: { isUndeliverable, retire },
};
