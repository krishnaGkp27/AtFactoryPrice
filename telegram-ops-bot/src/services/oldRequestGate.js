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
 * The gate fails OPEN on a fault of its own (a thrown error is logged by its
 * caller and the approval goes on): a confirmation must never be the reason
 * nothing can be approved. A date that cannot be read, or that lies in the
 * future, is asked about.
 */

const settingsRepository = require('../repositories/settingsRepository');
const logger = require('../utils/logger');
const fmtDate = require('../utils/formatDate');

const KEY = 'APPROVAL_OLD_DAYS';
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long an admin's "Approve anyway" stands for that request. */
const CONFIRM_TTL_MS = 60 * 60 * 1000;
const MEMORY_MAX = 2000;
/** A date this far ahead of the clock is not a date the age can be told from. */
const FUTURE_SLACK_MS = DAY_MS;

/** The triage chips an Approve anyway may stand for (ctg:<id>:<op>). A Map: only its own keys answer. */
const TRIAGE_OPS = new Map([['c', '🛒 Customer'], ['p', '📒 Contact'], ['ok', '🕸 Network']]);
const triageLabel = (via) => (typeof via === 'string' && TRIAGE_OPS.has(via) ? TRIAGE_OPS.get(via) : '');
/**
 * A pick on a supplier picker rides the confirm card as `s<telegram id>`:
 * the card names the person, and its own button carries them, so the answer
 * assigns the person THAT card was drawn for (two picks draw two cards) and
 * needs no memory (it holds after a restart and after the hour).
 */
const PICK_RE = /^s(\d{1,16})$/;
const pickOf = (via) => { const m = typeof via === 'string' ? via.match(PICK_RE) : null; return m ? m[1] : ''; };
/** The tag of a pick, '' for anything that is not a Telegram id. */
const pickTag = (userId) => (PICK_RE.test(`s${String(userId == null ? '' : userId).trim()}`) ? `s${String(userId).trim()}` : '');

const confirmedAt = new Map(); // `${adminId}|${requestId}` → ms
const asks = new Map();        // `${adminId}|${requestId}` → { at, opts, message }
let forcedDays = null;

/** Test seam: pin the limit (0 = the gate is off), or null to read Settings. */
function forceDays(n) {
  forcedDays = n === null || n === undefined ? null : daysFrom(n, 0);
}

/**
 * A Settings value as a limit in days. Only an exact 0 switches the gate
 * off: a fraction between 0 and 1 is one day (a cell reading 0.5 must not
 * read as "never ask"). Anything that is not a number of zero or more is
 * `fallback`.
 */
function daysFrom(raw, fallback) {
  let n = raw;
  if (typeof raw !== 'number') {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return fallback; // an empty cell is never 0 (FIX-SETTINGS2)
    n = Number(s);
  }
  if (!Number.isFinite(n) || n < 0) return fallback;
  if (n === 0) return 0;
  return n < 1 ? 1 : Math.floor(n);
}

/**
 * The limit in days. A missing row or an empty cell is the default; so is a
 * cell that is not a number (the gate stays on); 0 switches it off.
 * Never throws.
 */
async function limitDays() {
  if (forcedDays !== null) return forcedDays;
  const fallback = daysFrom(settingsRepository.DEFAULTS[KEY], 0);
  try {
    const all = await settingsRepository.getAll();
    const raw = all ? all[KEY] : undefined;
    if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
    return daysFrom(raw, fallback);
  } catch (_) {
    return fallback;
  }
}

const real = (y, mo, d, h = 0, mi = 0, s = 0) => {
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d
    && h < 24 && mi < 60 && s < 60 ? t : null;
};

/**
 * When a request was raised, in milliseconds, or null when its date cannot
 * be read. Read the way the card prints it (utils/formatDate), so the age
 * and the printed day cannot disagree:
 *   - an instant with its zone, as every writer stores it
 *     (2026-07-15T09:12:44.000Z);
 *   - a year-first date, with or without a clock (2026-07-15 09:12);
 *   - a day-first date (15/07/2026), the way the card reads it.
 * Anything else is not guessed at: `Date.parse` would read 12/06/2026 as
 * the 6th of December.
 */
function instantOf(createdAt) {
  const s = String(createdAt == null ? '' : createdAt).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  const clock = '(?:[ T](\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?:\\.\\d+)?)?';
  const ymd = new RegExp(`^(\\d{4})[/\\-.](\\d{1,2})[/\\-.](\\d{1,2})${clock}$`).exec(s);
  if (ymd) return real(+ymd[1], +ymd[2], +ymd[3], +(ymd[4] || 0), +(ymd[5] || 0), +(ymd[6] || 0));
  const dmy = new RegExp(`^(\\d{1,2})[/\\-.](\\d{1,2})[/\\-.](\\d{4})${clock}$`).exec(s);
  if (dmy) return real(+dmy[3], +dmy[2], +dmy[1], +(dmy[4] || 0), +(dmy[5] || 0), +(dmy[6] || 0));
  return null;
}

/** Whole days since `createdAt`, never negative; null when it cannot be read. */
function ageDaysOf(createdAt, now = Date.now()) {
  const t = instantOf(createdAt);
  if (t === null) return null;
  return Math.max(0, Math.floor((now - t) / DAY_MS));
}

/**
 * Must this request be confirmed before it is approved? Pure.
 * @param {object} item the queue row
 * @param {number} days the limit (0 = off)
 * @param {number} [now]
 * @returns {{ask:boolean, ageDays:number|null, unreadable:boolean, future:boolean}}
 */
function verdict(item, days, now = Date.now()) {
  const no = { ask: false, ageDays: null, unreadable: false, future: false };
  if (!item || !(Number(days) > 0)) return no;
  const t = instantOf(item.createdAt);
  if (t === null) return { ask: true, ageDays: null, unreadable: true, future: false };
  if (t - now > FUTURE_SLACK_MS) return { ask: true, ageDays: null, unreadable: false, future: true };
  const ageDays = Math.max(0, Math.floor((now - t) / DAY_MS));
  return { ask: ageDays >= Number(days), ageDays, unreadable: false, future: false };
}

const keyOf = (adminId, requestId) => `${String(adminId)}|${String(requestId)}`;

/** Drop what has lapsed; when the map is still full, empty it (an emptied memory only asks again). */
function trim(map, now) {
  if (map.size < MEMORY_MAX) return;
  for (const [k, v] of map) {
    const at = typeof v === 'number' ? v : v.at;
    if (now - at >= CONFIRM_TTL_MS) map.delete(k);
  }
  if (map.size >= MEMORY_MAX) map.clear();
}

/** Has this admin said "Approve anyway" for this request within the hour? */
function isConfirmed(adminId, requestId, now = Date.now()) {
  const at = confirmedAt.get(keyOf(adminId, requestId));
  if (at === undefined) return false;
  if (now - at >= CONFIRM_TTL_MS) { confirmedAt.delete(keyOf(adminId, requestId)); return false; }
  return true;
}

/** Record this admin's "Approve anyway" for this request. */
function confirm(adminId, requestId, now = Date.now()) {
  trim(confirmedAt, now);
  confirmedAt.set(keyOf(adminId, requestId), now);
}

/**
 * What a step's tap carried into the approval handler (a typed amount, an
 * entered rate, the paying account), without the handler's own marks (their
 * names start with an underscore). null when it carried nothing.
 */
function carried(opts) {
  if (!opts || typeof opts !== 'object') return null;
  const out = {};
  for (const k of Object.keys(opts)) if (!k.startsWith('_') && opts[k] !== undefined) out[k] = opts[k];
  return Object.keys(out).length ? out : null;
}

/** Keep what the tap carried, so Approve anyway can hand it on. */
function remember(adminId, requestId, entry, now = Date.now()) {
  trim(asks, now);
  asks.set(keyOf(adminId, requestId), { at: now, opts: entry.opts || null, message: entry.message || null });
}

/** What was kept for this admin and request within the hour, or null. */
function recall(adminId, requestId, now = Date.now()) {
  const hit = asks.get(keyOf(adminId, requestId));
  if (!hit) return null;
  if (now - hit.at >= CONFIRM_TTL_MS) { asks.delete(keyOf(adminId, requestId)); return null; }
  return hit;
}

/** Test hook: forget every answer and every question. */
function _reset() { confirmedAt.clear(); asks.clear(); }

/** The request in one line, as the registry words it ("Add warehouse · Cashmere"); '' when it cannot. */
function summaryOf(row) {
  try {
    return String(require('./approvalRegistry').describe((row && row.actionJSON) || {}) || '');
  } catch (_) {
    return '';
  }
}

const daysWord = (n) => `${n} day${n === 1 ? '' : 's'}`;

/** The first line of the card and of the toast: what is wrong with the age. */
function headline(v) {
  if (v.unreadable) return 'The date of this request cannot be read';
  if (v.future) return 'The date of this request is in the future';
  return `This request is ${daysWord(v.ageDays)} old`;
}

/**
 * The card's text. Plain text (no parse mode): a name or a summary can hold
 * anything.
 * @param {{item:object, ageDays:number|null, unreadable?:boolean, future?:boolean, raisedByName?:string, via?:string, pickedName?:string}} p
 */
function cardText({ item, ageDays, unreadable, future, raisedByName, via, pickedName } = {}) {
  const row = item || {};
  const summary = summaryOf(row);
  const who = String(raisedByName || row.user || '—');
  const lines = [
    `⚠️ ${headline({ ageDays, unreadable, future })}`,
    summary || 'Request',
    `Raised by ${who} · ${unreadable ? 'date not readable' : fmtDate(row.createdAt)}`,
  ];
  if (triageLabel(via)) lines.push(`You chose: ${triageLabel(via)}`);
  if (pickOf(via)) lines.push(`You chose: 🧑 ${String(pickedName || pickOf(via))}`);
  return lines.join('\n');
}

/**
 * The two buttons. `via` carries the admin's choice through the
 * confirmation: a triage chip (c, p, ok) or the supplier who was picked
 * (`s<id>`). A tail that would take the button past Telegram's 64 bytes is
 * left off: the answer is then a plain Approve.
 */
function keyboard(requestId, via) {
  let tail = triageLabel(via) || pickOf(via) ? `:${via}` : '';
  if (Buffer.byteLength(`apg:oy:${requestId}${tail}`) > 64) tail = '';
  return {
    inline_keyboard: [[
      { text: '✅ Approve anyway', callback_data: `apg:oy:${requestId}${tail}` },
      { text: '❌ Reject', callback_data: `apg:on:${requestId}` },
    ]],
  };
}

/** The name of the person picked on a supplier picker, as the picker shows it; the id when none is known. */
async function nameOfPicked(userId) {
  try {
    const u = await require('../repositories/usersRepository').findByUserId(String(userId));
    return (u && u.name && String(u.name)) || String(userId);
  } catch (_) {
    return String(userId);
  }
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
 * @param {{requestId:string, via?:string, opts?:object}} o `via` = the triage
 *   chip tapped (c, p, ok) or the supplier picked (`pickTag(id)`), carried
 *   by the card's own button; `opts` = what the tap carried into the
 *   approval handler, kept so that Approve anyway hands it on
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
    item, ageDays: v.ageDays, unreadable: v.unreadable, future: v.future, via: o.via,
    raisedByName: await nameOfRequester(item.user, bot),
    pickedName: pickOf(o.via) ? await nameOfPicked(pickOf(o.via)) : '',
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
  if (shown) remember(adminId, requestId, { opts: carried(o.opts), message: msg.message_id ? msg : null });
  try {
    await bot.answerCallbackQuery(callbackQuery.id, shown
      ? { text: `${headline(v)}. Confirm on the card below.` }
      : { text: `${headline(v)}. The confirmation could not be shown, so nothing was approved. Tap again in a moment.`, show_alert: true });
  } catch (_) { /* a stale tap: the card says it */ }
  const why = v.unreadable ? 'date unreadable' : (v.future ? 'date in the future' : `${v.ageDays}d old`);
  logger.info(`oldRequestGate: ${adminId} was asked to confirm ${requestId} (${why})`);
  return { ask: true };
}

/** Does this message still carry a button of this request? */
function carries(message, requestId) {
  const kb = (message && message.reply_markup && message.reply_markup.inline_keyboard) || [];
  const id = String(requestId);
  return kb.flat().some((b) => String((b && b.callback_data) || '').includes(id));
}

/**
 * The message Approve anyway / Reject is handed on with.
 *
 * The confirm card answers the message that was tapped. While that message
 * still carries this request's buttons (as Telegram shows it NOW), the tap
 * goes back to it, so it is sealed as usual and the 🛂 inbox carries on
 * from it; what only the remembered tap knows (the card a step's picker was
 * itself answering) is put back on it. A message that has since become
 * something else (the menu, a list) is left alone: the confirm card stands
 * in for it.
 */
function targetMessage(callbackQuery, requestId, asked) {
  const confirmMsg = (callbackQuery && callbackQuery.message) || {};
  const now = confirmMsg.reply_to_message;
  if (!now || !carries(now, requestId)) return { message: confirmMsg, original: false };
  const snap = asked && asked.message && String(asked.message.message_id) === String(now.message_id) ? asked.message : null;
  const under = (snap && snap.reply_to_message) || now.reply_to_message;
  return {
    message: { ...now, chat: now.chat || confirmMsg.chat, ...(under ? { reply_to_message: under } : {}) },
    original: true,
  };
}

/** A copy of a tap with other data and message (the prototype is kept, as the other step chips do). */
function retap(callbackQuery, data, message) {
  return Object.assign(Object.create(Object.getPrototypeOf(callbackQuery)), callbackQuery, { data, message });
}

/**
 * ✅ Approve anyway / ❌ Reject on the confirm card (callbacks apg:oy, apg:on).
 * Neither decides anything here: the tap is handed to the ordinary handler
 * as this admin's Approve or Reject, so every guard runs again, carrying
 * what the first tap carried (a typed amount, an entered rate, the paying
 * account). The confirm card is closed first, with what was answered.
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

  const asked = recall(adminId, requestId);
  asks.delete(keyOf(adminId, requestId));
  if (decision === 'approve') confirm(adminId, requestId);

  // The confirm card has done its work: it says what was answered and
  // loses its buttons, whatever the handler then decides.
  const confirmMsg = callbackQuery.message || {};
  const said = decision === 'approve' ? '✅ You answered: approve anyway' : '❌ You answered: reject';
  try {
    await bot.editMessageText(`${String(confirmMsg.text || '⚠️ Old request').trim()}\n\n${said}`,
      { chat_id: confirmMsg.chat && confirmMsg.chat.id, message_id: confirmMsg.message_id, reply_markup: { inline_keyboard: [] } });
  } catch (_) { /* too old to edit: its buttons are dead once the request is decided */ }

  const { message, original } = targetMessage(callbackQuery, requestId, asked);
  const opts = decision === 'approve' && asked && asked.opts ? asked.opts : undefined;
  const approvalEvents = require('../events/approvalEvents');

  if (decision === 'approve' && triageLabel(via)) {
    await approvalEvents.handleContactTriageCallback(bot, retap(callbackQuery, `ctg:${requestId}:${via}`, message));
    return;
  }
  // The card was drawn for a pick on a supplier picker: the answer goes
  // back to the picker's own handler with the person THIS card names (its
  // button carries them), so it is that person who is assigned, whichever
  // card of the request is answered and however long after.
  if (decision === 'approve' && pickOf(via)) {
    await approvalEvents.handleSupplyAssign(bot, retap(callbackQuery, `srf_assign:${requestId}|${pickOf(via)}`, message));
    return;
  }
  // The admin's open 🛂 inbox card (tapped itself, or the card a step's
  // picker answers): the decision ends the way an inbox decision does (the
  // card sealed, the "still pending" line with the way back).
  let inbox = null;
  let onInboxCard = false;
  try {
    inbox = require('../flows/approvalsInboxFlow');
    const live = require('../utils/sessionStore').get(adminId);
    const cardId = live && live.type === inbox.SESSION_TYPE ? String(live.flowMessageId || '') : '';
    const under = message && message.reply_to_message;
    onInboxCard = !!(original && cardId
      && (cardId === String(message.message_id) || (under && cardId === String(under.message_id))));
  } catch (e) {
    logger.warn(`oldRequestGate: the inbox could not be asked about ${requestId}, using the plain handler: ${e.message}`);
  }
  if (onInboxCard) {
    await inbox.delegateDecision(bot, retap(callbackQuery, callbackQuery.data, message), adminId, requestId, decision, opts);
    return;
  }
  await approvalEvents.handleApprovalCallback(bot, retap(callbackQuery, `${decision}:${requestId}`, message), decision, opts);
}

module.exports = {
  KEY, check, decide, verdict, ageDaysOf, instantOf, limitDays, cardText, keyboard,
  isConfirmed, confirm, forceDays, targetMessage, pickTag,
  _reset,
  _internals: { CONFIRM_TTL_MS, MEMORY_MAX, TRIAGE_OPS, DAY_MS, daysFrom, carried, remember, recall, carries, headline },
};
