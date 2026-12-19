'use strict';

/**
 * oldRequestGate — APR-OLD: an old request asks before it is approved.
 *
 * Owner, 19-Dec-2026. That morning one admin went through three groups of
 * the 🛂 Approvals list and approved everything in them in six minutes: at
 * least fourteen of the requests had waited 99 to 222 days. A waiting
 * request never expires, its ✅ Approve works at any age, and it is carried
 * out against TODAY's records: two people were added with the department and
 * stores asked for in June and July, a person was switched off, photos of
 * May replaced newer ones. Nothing asked "are you sure?".
 *
 * The rule (BUSINESS_RULES §27): before an admin's Approve on a request
 * older than Settings APPROVAL_OLD_DAYS (14; 0 = off) is taken, the bot
 * shows what the admin is about to approve and how old it is:
 *
 *   ⚠️ This request is 157 days old
 *   Add warehouse · Cashmere
 *   Raised by Krishna · 15-Jul-2026
 *   [✅ Approve anyway]  [❌ Reject]
 *
 * Nothing is signed, written or started until ✅ Approve anyway. The answer
 * is remembered per admin and request for an hour (in memory), so the steps
 * an approval may open afterwards (the paying account, a typed amount or
 * rate, the sale wizard) do not ask again; a second admin is asked for
 * themselves. It is a confirmation, not a lock: who may approve is decided
 * where it always was (risk/evaluate.js, the approval handler's guards).
 *
 * The gate fails OPEN on a fault of its own (a thrown error is logged and
 * the approval goes on): a confirmation must never be the reason nothing
 * can be approved. A date that cannot be read is treated as old (asked).
 */

const settingsRepository = require('../repositories/settingsRepository');
const logger = require('../utils/logger');
const fmtDate = require('../utils/formatDate');

const KEY = 'APPROVAL_OLD_DAYS';
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long an admin's "Approve anyway" stands for that request. */
const CONFIRM_TTL_MS = 60 * 60 * 1000;
const CONFIRM_MAX = 2000;

/** The triage chips an Approve anyway may stand for (ctg:<id>:<op>). */
const TRIAGE_OPS = { c: '🛒 Customer', p: '📒 Contact', ok: '🕸 Network' };

const confirmedAt = new Map(); // `${adminId}|${requestId}` → ms
let forcedDays = null;

/** Test seam: pin the limit (0 = the gate is off), or null to read Settings. */
function forceDays(n) {
  forcedDays = n === null || n === undefined ? null : Math.max(0, Math.floor(Number(n) || 0));
}

/**
 * The limit in days. A missing row or an empty cell is the default; so is a
 * cell that is not a number (the gate stays on); 0 switches it off.
 * Never throws.
 */
async function limitDays() {
  if (forcedDays !== null) return forcedDays;
  const fallback = Number(settingsRepository.DEFAULTS[KEY]) || 0;
  try {
    const all = await settingsRepository.getAll();
    const raw = all ? all[KEY] : undefined;
    if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
    const n = Number(String(raw).trim());
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  } catch (_) {
    return fallback;
  }
}

/** Whole days since `createdAt`, never negative; null when it cannot be read. */
function ageDaysOf(createdAt, now = Date.now()) {
  const t = Date.parse(String(createdAt == null ? '' : createdAt));
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now - t) / DAY_MS));
}

/**
 * Must this request be confirmed before it is approved? Pure.
 * @param {object} item the queue row
 * @param {number} days the limit (0 = off)
 * @param {number} [now]
 * @returns {{ask:boolean, ageDays:number|null, unreadable:boolean}}
 */
function verdict(item, days, now = Date.now()) {
  if (!item || !(Number(days) > 0)) return { ask: false, ageDays: null, unreadable: false };
  const ageDays = ageDaysOf(item.createdAt, now);
  if (ageDays === null) return { ask: true, ageDays: null, unreadable: true };
  return { ask: ageDays >= Number(days), ageDays, unreadable: false };
}

const keyOf = (adminId, requestId) => `${String(adminId)}|${String(requestId)}`;

/** Has this admin said "Approve anyway" for this request within the hour? */
function isConfirmed(adminId, requestId, now = Date.now()) {
  const at = confirmedAt.get(keyOf(adminId, requestId));
  if (!at) return false;
  if (now - at >= CONFIRM_TTL_MS) { confirmedAt.delete(keyOf(adminId, requestId)); return false; }
  return true;
}

/** Record this admin's "Approve anyway" for this request. */
function confirm(adminId, requestId, now = Date.now()) {
  if (confirmedAt.size >= CONFIRM_MAX) {
    for (const [k, at] of confirmedAt) if (now - at >= CONFIRM_TTL_MS) confirmedAt.delete(k);
    if (confirmedAt.size >= CONFIRM_MAX) confirmedAt.clear();
  }
  confirmedAt.set(keyOf(adminId, requestId), now);
}

/** Test hook: forget every answer. */
function _reset() { confirmedAt.clear(); }

/** The request in one line, as the registry words it ("Add warehouse · Cashmere"); '' when it cannot. */
function summaryOf(row) {
  try {
    return String(require('./approvalRegistry').describe((row && row.actionJSON) || {}) || '');
  } catch (_) {
    return '';
  }
}

/**
 * The card's text. Plain text (no parse mode): a name or a summary can hold
 * anything.
 * @param {{item:object, ageDays:number|null, unreadable?:boolean, raisedByName?:string, via?:string}} p
 */
function cardText({ item, ageDays, unreadable, raisedByName, via } = {}) {
  const row = item || {};
  const summary = summaryOf(row);
  const who = String(raisedByName || row.user || '—');
  const lines = [
    unreadable
      ? '⚠️ The date of this request cannot be read'
      : `⚠️ This request is ${ageDays} day${ageDays === 1 ? '' : 's'} old`,
    summary || 'Request',
    `Raised by ${who} · ${unreadable ? 'date not readable' : fmtDate(row.createdAt)}`,
  ];
  if (via && TRIAGE_OPS[via]) lines.push(`You chose: ${TRIAGE_OPS[via]}`);
  return lines.join('\n');
}

/** The two buttons. `via` carries a triage chip's choice through the confirmation. */
function keyboard(requestId, via) {
  const tail = via && TRIAGE_OPS[via] ? `:${via}` : '';
  return {
    inline_keyboard: [[
      { text: '✅ Approve anyway', callback_data: `apg:oy:${requestId}${tail}` },
      { text: '❌ Reject', callback_data: `apg:on:${requestId}` },
    ]],
  };
}

async function nameOfRequester(userId, bot) {
  try {
    const n = await require('./approvalCards').resolveUserLabel(String(userId == null ? '' : userId), bot);
    return n && n !== 'Unknown' ? n : String(userId || '—');
  } catch (_) {
    return String(userId || '—');
  }
}

/**
 * THE GATE. Called by every path on which an admin's tap would approve a
 * waiting request, after that path's own refusals and before anything is
 * written. When it asks, it draws the card as a reply to the tapped message
 * and answers the tap; the caller then stops, having changed nothing.
 *
 * @param {object} bot
 * @param {object} callbackQuery the admin's tap
 * @param {object} item the queue row (null = nothing to ask about)
 * @param {string} adminId
 * @param {{requestId:string, via?:string}} o `via` = the triage chip tapped (c, p, ok)
 * @returns {Promise<{ask:boolean}>}
 */
async function check(bot, callbackQuery, item, adminId, o = {}) {
  const requestId = String(o.requestId || (item && item.requestId) || '');
  if (!item || !requestId) return { ask: false };
  const v = verdict(item, await limitDays());
  if (!v.ask || isConfirmed(adminId, requestId)) return { ask: false };

  const msg = (callbackQuery && callbackQuery.message) || {};
  // The chat the tap came from; a tap with no message of its own (it cannot
  // be replied to) is answered in the admin's own chat with the bot.
  const chatId = (msg.chat && msg.chat.id) || (callbackQuery && callbackQuery.from && callbackQuery.from.id);
  const text = cardText({
    item, ageDays: v.ageDays, unreadable: v.unreadable, via: o.via,
    raisedByName: await nameOfRequester(item.user, bot),
  });
  let shown = false;
  try {
    await bot.sendMessage(chatId, text, {
      reply_markup: keyboard(requestId, o.via),
      ...(msg.message_id ? { reply_to_message_id: msg.message_id, allow_sending_without_reply: true } : {}),
    });
    shown = true;
  } catch (e) {
    logger.warn(`oldRequestGate: the confirm card for ${requestId} could not be sent: ${e.message}`);
  }
  const age = v.unreadable ? 'The date of this request cannot be read.' : `This request is ${v.ageDays} day${v.ageDays === 1 ? '' : 's'} old.`;
  try {
    await bot.answerCallbackQuery(callbackQuery.id, shown
      ? { text: `${age} Confirm on the card below.` }
      : { text: `${age} The confirmation could not be shown. Tap ✅ Approve again in a moment.`, show_alert: true });
  } catch (_) { /* a stale tap: the card says it */ }
  logger.info(`oldRequestGate: ${adminId} was asked to confirm ${requestId} (${v.unreadable ? 'date unreadable' : `${v.ageDays}d old`})`);
  return { ask: true };
}

/** The message a confirm card answers, while it still carries this request's decision buttons. */
function liveOriginal(callbackQuery, requestId) {
  const msg = callbackQuery && callbackQuery.message;
  const orig = msg && msg.reply_to_message;
  const kb = (orig && orig.reply_markup && orig.reply_markup.inline_keyboard) || [];
  const live = kb.flat().some((b) => {
    const d = String((b && b.callback_data) || '');
    return d === `approve:${requestId}` || d === `abx:ok:${requestId}` || d.startsWith(`ctg:${requestId}:`);
  });
  return live ? { ...orig, chat: orig.chat || msg.chat } : null;
}

/** A copy of a tap with other data and message (the prototype is kept, as the other step chips do). */
function retap(callbackQuery, data, message) {
  return Object.assign(Object.create(Object.getPrototypeOf(callbackQuery)), callbackQuery, { data, message });
}

/**
 * ✅ Approve anyway / ❌ Reject on the confirm card (callbacks apg:oy, apg:on).
 * Neither decides anything here: the tap is handed to the ordinary handler
 * as this admin's Approve or Reject, so every guard runs again. It is
 * pointed at the card the confirmation answered while that card is still
 * the request's own (so that card is sealed as usual, and the inbox carries
 * on from it); otherwise at the confirm card itself.
 *
 * @param {object} bot
 * @param {object} callbackQuery
 * @param {'approve'|'reject'} decision
 * @param {string} payload `<requestId>` or `<requestId>:<triage op>`
 */
async function decide(bot, callbackQuery, decision, payload) {
  const adminId = String(callbackQuery.from.id);
  const config = require('../config');
  const cut = String(payload || '').indexOf(':');
  const requestId = cut < 0 ? String(payload || '') : String(payload).slice(0, cut);
  const via = cut < 0 ? '' : String(payload).slice(cut + 1);
  if (!((config.access && config.access.adminIds) || []).map(String).includes(adminId)) {
    try { await bot.answerCallbackQuery(callbackQuery.id, { text: 'Only admins can approve.' }); } catch (_) { /* stale */ }
    return;
  }
  if (!requestId) { try { await bot.answerCallbackQuery(callbackQuery.id); } catch (_) { /* stale */ } return; }
  if (decision === 'approve') confirm(adminId, requestId);

  const orig = liveOriginal(callbackQuery, requestId);
  const confirmMsg = callbackQuery.message;
  if (orig) {
    // The tap goes to the request's own card: this one has done its work.
    try {
      await bot.editMessageText(
        decision === 'approve' ? '⚠️ Old request: you chose to approve it.' : '⚠️ Old request: you chose to reject it.',
        { chat_id: confirmMsg.chat.id, message_id: confirmMsg.message_id, reply_markup: { inline_keyboard: [] } });
    } catch (_) { /* too old to edit: its buttons are dead once the request is decided */ }
  }
  const message = orig || confirmMsg;
  const approvalEvents = require('../events/approvalEvents');

  if (decision === 'approve' && via && TRIAGE_OPS[via]) {
    await approvalEvents.handleContactTriageCallback(bot, retap(callbackQuery, `ctg:${requestId}:${via}`, message));
    return;
  }
  // The admin's open 🛂 inbox card: the decision ends the way an inbox
  // decision does (the card sealed, the "still pending" line with the way back).
  let inbox = null;
  let onInboxCard = false;
  try {
    inbox = require('../flows/approvalsInboxFlow');
    const live = require('../utils/sessionStore').get(adminId);
    onInboxCard = !!(orig && live && live.type === inbox.SESSION_TYPE
      && String(live.flowMessageId) === String(orig.message_id));
  } catch (e) {
    logger.warn(`oldRequestGate: the inbox could not be asked about ${requestId}, using the plain handler: ${e.message}`);
  }
  if (onInboxCard) {
    await inbox.delegateDecision(bot, retap(callbackQuery, callbackQuery.data, message), adminId, requestId, decision);
    return;
  }
  await approvalEvents.handleApprovalCallback(bot, retap(callbackQuery, `${decision}:${requestId}`, message), decision);
}

module.exports = {
  KEY, check, decide, verdict, ageDaysOf, limitDays, cardText, keyboard,
  isConfirmed, confirm, forceDays, liveOriginal,
  _reset,
  _internals: { CONFIRM_TTL_MS, TRIAGE_OPS, DAY_MS },
};

