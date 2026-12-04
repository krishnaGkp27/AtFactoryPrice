'use strict';

/**
 * PWK-1 — 📷 Photo Work scheduler.
 *
 * Every five minutes (one tick about two minutes after boot):
 *   1. every active assignment: nothing left and nothing waiting → it is
 *      finished (card redrawn as done, the assigner told, closed `done`);
 *      else, when its card is due and the Lagos window is open, the card is
 *      sent again (spec §5, §6);
 *   2. the admins' daily card (spec §2), once per Lagos day, at or after
 *      PHOTO_WORK_ADMIN_HOUR on a working day, only when something is
 *      missing — through the 🔔 Notifications feed (`photo.missing`).
 *
 * A sheet read that fails: that tick sends nothing and closes nothing.
 * PHOTO_WORK_ENABLED = 0: the tick does nothing.
 */

const photoWork = require('./photoWork');
const cards = require('./photoWorkCards');
const repo = require('../repositories/photoWorkRepository');
const jobRuns = require('../repositories/jobRunsRepository');
const adminFeed = require('./adminFeed');
const logger = require('../utils/logger');

const TICK_MS = 5 * 60 * 1000;
const FIRST_TICK_MS = 2 * 60 * 1000;
const ADMIN_JOB = 'photo_work_admin';

let _timer = null;
let _first = null;
let _running = false;
let _adminDay = '';
let _lastError = '';

/** Log a failure once until a different one (or a clean tick) comes. */
function logOnce(msg) {
  if (msg === _lastError) return;
  _lastError = msg;
  logger.warn(`photoWorkReminder: ${msg}`);
}

/**
 * Send (or re-send) one person's card: the previous live card is deleted,
 * a new one is sent and remembered. Also what assigning and 🔔 Remind now
 * call. When nothing is left and nothing waits, the assignment is finished
 * instead. A failed sheet read THROWS (nothing is sent or closed).
 * @param {object} bot
 * @param {object} assignment
 * @param {{now?: Date, missing?: object, settings?: object}} [opts]
 * @returns {Promise<{sent: boolean, finished?: boolean, messageId?: number, assignment?: object}>}
 */
async function sendCard(bot, assignment, { now, missing, settings } = {}) {
  const at = now || new Date();
  const m = missing || await photoWork.missing({ now: at });
  const { left, waiting } = photoWork.leftOf(assignment, m);
  if (!left.length && !waiting.length) {
    await finish(bot, assignment, { now: at });
    return { sent: false, finished: true };
  }
  const s = settings || await photoWork.settings();
  const names = await photoWork.namesFor([assignment.assignedBy]);
  const card = cards.employeeCard(assignment, left, waiting, names);

  if (assignment.cardChatId && assignment.cardMessageId) {
    try { await bot.deleteMessage(assignment.cardChatId, assignment.cardMessageId); } catch (_) { /* gone already */ }
  }
  const msg = await bot.sendMessage(assignment.assigneeId, card.text, { reply_markup: card.keyboard });
  const sentState = {
    ...assignment,
    lastSentAt: at.toISOString(),
    sentCount: (Number(assignment.sentCount) || 0) + 1,
  };
  const next = photoWork.nextSendAt(sentState, at, s);
  const saved = await repo.update(assignment.id, {
    cardChatId: String((msg && msg.chat && msg.chat.id) || assignment.assigneeId),
    cardMessageId: msg && msg.message_id ? msg.message_id : null,
    lastSentAt: sentState.lastSentAt,
    sentCount: sentState.sentCount,
    nextDueAt: next ? next.toISOString() : null,
  });
  return { sent: true, messageId: msg && msg.message_id, assignment: saved };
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

/**
 * Nothing left and nothing waiting (spec §6): closed `done` first (so a
 * failed close never repeats the messages), then the live card becomes
 * "All photos done" and the assigner is told.
 */
async function finish(bot, assignment, { now } = {}) {
  const closed = await photoWork.close({ id: assignment.id, by: null, now });
  if (!closed) return false;
  await redraw(bot, assignment, cards.doneCard());
  const name = await photoWork.nameOf(assignment.assigneeId);
  const notice = cards.finishedNotice(name, (assignment.designs || []).length);
  if (assignment.assignedBy) {
    try { await bot.sendMessage(assignment.assignedBy, notice.text); } catch (e) {
      logger.warn(`photoWorkReminder: could not tell ${assignment.assignedBy}: ${e.message}`);
    }
  }
  return true;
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
  const out = { sent: 0, finished: 0, adminCard: false, skipped: null };
  if (_running) { out.skipped = 'running'; return out; }
  _running = true;
  try {
    const s = await photoWork.settings();
    if (!s.enabled) { out.skipped = 'off'; return out; }

    let m;
    try { m = await photoWork.missing({ now: at }); } catch (e) {
      logOnce(`could not read the sheets — nothing sent: ${e.message}`);
      out.skipped = 'read_failed';
      return out;
    }

    // 1 · the assignments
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
          const r = await sendCard(bot, a, { now: at, missing: m, settings: s });
          if (r.sent) out.sent += 1;
        }
      } catch (e) {
        logOnce(`assignment ${a.id}: ${e.message}`);
      }
    }

    // 2 · the admins' daily card
    try {
      const p = photoWork.lagosParts(at);
      if (s.adminCard && m.designs.length && s.days.includes(p.weekday) && p.hour >= s.adminHour
          && !(await adminSentOn(p.day))) {
        const names = await photoWork.namesFor((m.assignments || []).map((a) => a.assigneeId));
        const card = cards.adminCard(m, m.assignments || [], names, { forTile: false, now: at });
        await adminFeed.notify(bot, 'photo.missing', card.text, { reply_markup: card.keyboard });
        _adminDay = p.day;
        await jobRuns.record(ADMIN_JOB, p.day, 'ok', { designs: m.designs.length });
        out.adminCard = true;
      }
    } catch (e) {
      logOnce(`admin card: ${e.message}`);
    }
    if (!out.skipped) _lastError = '';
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

function _reset() { _running = false; _adminDay = ''; _lastError = ''; stopScheduler(); }

module.exports = { tick, sendCard, finish, redraw, start, stop: stopScheduler, ADMIN_JOB, _reset };
