'use strict';

/**
 * AUD-P1 — the words of the audit's final step (BUSINESS_RULES 29), and the
 * sends that need only a bot: the standing request card, the admins' copy of
 * a submission, and the admins' notices.
 *
 * Every card is PLAIN text (as the audit's cards are): no name can break it.
 *
 * The person's cards (`requestCard`, `stepCard`, `sentCard`) never show a
 * stock figure: the count is blind, and stays blind here. They name designs
 * by number of designs and the days they were counted on. The figures are on
 * the admins' card alone (`adminCard`).
 */

const fmtDate = require('../utils/formatDate');
const navGuard = require('../utils/navGuard');
const { fitLines, joinWithin } = require('../utils/textBudget');
const unitDisplayService = require('./unitDisplayService');
const finalPdf = require('./auditFinalPdf');
const config = require('../config');
const logger = require('../utils/logger');

const CB = 'wai:fs:';

/** Why an admin asks for a new PDF (the code rides the button and the record). */
const RETURN_REASONS = [
  { code: 'u', label: '📷 Pictures unclear', text: 'the pictures are unclear' },
  { code: 'w', label: '🏬 Not the whole store', text: 'the pictures do not show the whole store' },
  { code: 'f', label: '📄 Wrong file', text: 'the file is the wrong one' },
];

/** Why a request is closed without a PDF. */
const CLOSE_REASONS = [
  { code: 'a', label: '👤 Person away', text: 'the person is away' },
  { code: 'g', label: '🏬 No goods to picture', text: 'there are no goods to picture' },
  { code: 'n', label: '📎 Not needed this time', text: 'it is not needed this time' },
];

const reasonOf = (list, code) => list.find((r) => r.code === String(code)) || null;

/** `24-Dec` from an ISO day ('' when the day is not known). */
function dayMon(iso) {
  const full = fmtDate(iso);
  return /^\d{2}-[A-Z][a-z]{2}-\d{4}$/.test(full) ? full.slice(0, 6) : '';
}

/** `28-Dec-2026 16:42` (Lagos) from an instant. */
function when(at) {
  return String(fmtDate.withTime(at)).replace(',', '');
}

/** `14 MB`, `820 KB` ('' when the size is not known). */
function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${Math.max(1, Math.round(n / (1024 * 1024)))} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

const plural = (n, one, many) => (Number(n) === 1 ? one : many);

/** One Telegram message holds 4,096 characters; the admins' card stays below this. */
const ONE_MESSAGE = 3900;
/** Room for the line that names the designs which did not fit, and for each closing line's list. */
const MORE_ROOM = 300;
const TAIL_ROOM = 200;

/** A name cut to `n` characters (a store or a person's name never crowds a card out). */
function clip(v, n) {
  const t = String(v === undefined || v === null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** `12 designs`, `1 design`. */
function designsText(n) {
  const k = Number(n) || 0;
  return `${k} ${plural(k, 'design', 'designs')}`;
}

/* ───────────────────────────── the person's cards ───────────────────────────── */

/**
 * The standing request, sent to the person's own chat.
 * @param {{store: string, n?: number, askedDay?: string, reason?: {by: string, text: string}}} a
 */
function requestCard({ store, n, askedDay, reason }) {
  const tag = finalPdf.storeTag(store);
  const count = Number(n) || 0;
  let second;
  if (reason) second = `A new PDF is asked by ${reason.by}: ${reason.text}.`;
  else {
    const all = count > 1 ? `All ${count} designs reconciled` : (count === 1 ? '1 design reconciled' : 'All designs reconciled');
    second = `${all}${askedDay ? ` · asked ${fmtDate(askedDay)}` : ''}`;
  }
  return {
    text: `📎 ${store} · final step\n${second}\n\nSend one PDF with the pictures of the goods in the store.`,
    keyboard: {
      inline_keyboard: [
        [{ text: '📎 Attach the PDF', callback_data: `${CB}a:${tag}` }],
        [{ text: '↩ Not now', callback_data: `${CB}n:${tag}` }],
      ],
    },
  };
}

/** `counted 21-Dec to 24-Dec`, `counted 24-Dec`, or '' when the days are not known. */
function countedText(from, to) {
  const a = dayMon(from);
  const b = dayMon(to);
  if (!a && !b) return '';
  if (!a || !b || a === b) return `counted ${a || b}`;
  return `counted ${a} to ${b}`;
}

/**
 * The step's own card: waiting for the PDF, or listing the files taken.
 * @param {{store: string, n: number, from: string, to: string, files: Array}} fs
 * @param {string} [note] one line said under the card (a refused file, a lost list)
 */
function stepCard(fs, note = '') {
  const files = fs.files || [];
  const counted = countedText(fs.from, fs.to);
  const lines = [`📎 ${fs.store} · final step`, `${designsText(fs.n)}${counted ? ` · ${counted}` : ''}`, ''];
  if (files.length) {
    files.forEach((f, i) => {
      const size = sizeText(f.size);
      lines.push(`${i + 1}. ${f.name}${size ? ` · ${size}` : ''}`);
    });
    lines.push('');
    lines.push(files.length >= finalPdf.MAX_FILES
      ? `That is the most (${finalPdf.MAX_FILES} files). Submit when ready.`
      : 'Send another PDF to add it, or submit.');
  } else {
    lines.push('Send the PDF now, as a file (📎 → File).');
  }
  if (note) lines.push('', `⚠️ ${note}`);
  const keyboard = files.length
    ? [[{ text: '✅ Submit', callback_data: `${CB}s` }],
      [{ text: '🗑 Remove last', callback_data: `${CB}d` }, { text: '❌ Cancel', callback_data: `${CB}x` }]]
    : [[{ text: '↩ Not now', callback_data: `${CB}x` }]];
  return { text: lines.join('\n'), keyboard: { inline_keyboard: keyboard } };
}

/** What the person reads after a submission was recorded. */
function sentCard({ store, n, files, at, note = '' }) {
  const k = (files || []).length;
  return `✅ Final submission sent · ${store}\n${designsText(n)} · ${k} ${plural(k, 'PDF', 'PDFs')} · ${when(at)}`
    + (note ? `\n\n${note}` : '');
}

/* ───────────────────────────── the admins' cards ───────────────────────────── */

/** The figure an auditor entered, `12B + 3t`; '' for an old row with no figure. */
function figureOf(row) {
  if (!row) return '';
  const b = row.counted_bales;
  const t = row.counted_bundles;
  if ((b === null || b === undefined) && (t === null || t === undefined)) return '';
  return unitDisplayService.formatCounts({ bales: b, thans: t, empty: '0B' });
}

/**
 * The admins' card of one submission: each design with the figure counted
 * and the day, who counted how many, and what changed since. One message.
 *
 * @param {{store: string, location?: string, byName: string, at: string, fileCount: number,
 *   designs: Array, askedDay?: string, names?: Object<string,string>, subId: string}} a
 *   designs = `snapshot().designs` at Submit
 */
function adminCard({ store, location, byName, at, fileCount, designs, askedDay, names = {}, subId }) {
  const list = [...(designs || [])].sort((a, b) => String(a.design).localeCompare(String(b.design), undefined, { numeric: true }));
  const total = list.length;
  const ok = list.filter((d) => d.done).length;
  const head = [
    `📎 Audit final submission · ${clip(store, 60)}${location ? ` (${clip(location, 40)})` : ''}`,
    `By ${clip(byName, 60)} · ${when(at)} · ${fileCount} ${plural(fileCount, 'PDF', 'PDFs')}`,
    `${ok} of ${designsText(total)} reconciled${askedDay ? ` · asked ${fmtDate(askedDay)}` : ''}`,
    '',
  ];
  const width = String(total).length;
  const lines = list.map((d, i) => {
    const no = String(i + 1).padStart(width, ' ');
    if (!d.row) return `${no}. ${d.design} · not counted`;
    const fig = figureOf(d.row);
    const day = dayMon(finalPdf.rowDay(d.row));
    return `${no}. ${d.design}${fig ? ` · ${fig}` : ''}${day ? ` · ${day}` : ''}`;
  });
  const tally = new Map();
  for (const d of list) {
    if (!d.row) continue;
    const who = String(d.row.auditor || '');
    tally.set(who, (tally.get(who) || 0) + 1);
  }
  const counters = [...tally.entries()].sort((a, b) => b[1] - a[1])
    .map(([id, k]) => `${names[id] || id || 'unknown'} ${k}`);
  const changed = list.filter((d) => d.row && !d.matches).map((d) => String(d.design));
  const recounted = list.filter((d) => d.matches && d.superseded).map((d) => String(d.design));
  const fresh = list.filter((d) => !d.row).map((d) => String(d.design));
  const tail = [];
  if (counters.length) tail.push(`Counted by: ${joinWithin(counters.map((c) => clip(c, 60)), TAIL_ROOM, ' · ')}`);
  tail.push(`Figures changed since: ${changed.length ? joinWithin(changed, TAIL_ROOM) : 'none'}`);
  if (recounted.length) tail.push(`Counted again since, did not match: ${joinWithin(recounted, TAIL_ROOM)}`);
  if (fresh.length) tail.push(`New in the store since: ${joinWithin(fresh, TAIL_ROOM)}`);
  // One message, whatever the store's size: the head and the closing lines
  // are measured first and the designs get the room that is left. (Telegram
  // refuses a message over 4,096 characters, and then no admin gets the card.)
  const fixed = [...head, ...tail].join('\n').length + 2;
  const body = fitLines(lines, list.map((d) => String(d.design)), {
    budget: Math.max(0, ONE_MESSAGE - fixed - MORE_ROOM), moreBudget: MORE_ROOM,
  });
  return {
    text: [...head, ...body, ...tail].join('\n'),
    keyboard: { inline_keyboard: [[{ text: '↩️ Ask for a new PDF', callback_data: `${CB}r:${subId}` }]] },
  };
}

/** The reasons an admin may give for a new PDF (the card's second keyboard). */
function returnKeyboard(subId) {
  return {
    inline_keyboard: [
      ...RETURN_REASONS.map((r) => [{ text: r.label, callback_data: `${CB}rw:${subId}:${r.code}` }]),
      [{ text: '⬅ Back', callback_data: `${CB}rb:${subId}` }],
    ],
  };
}

/** The admins' card keyboard at rest. */
function adminKeyboard(subId) {
  return { inline_keyboard: [[{ text: '↩️ Ask for a new PDF', callback_data: `${CB}r:${subId}` }]] };
}

/**
 * The admins' notice of a PDF that was not sent, or of a request nobody can
 * be asked for.
 * @param {{store: string, askedName?: string, gone?: boolean, unreached?: boolean, sinceDay?: string, days?: number, requestId: string, n?: number}} a
 *   gone = the person asked can no longer use the bot; unreached = the card could not be delivered to them
 */
function notSentCard({ store, askedName, gone = false, unreached = false, sinceDay, days, requestId, n }) {
  let text;
  if (askedName) {
    const since = sinceDay ? ` · since ${fmtDate(sinceDay)}` : '';
    const count = Number.isFinite(days) ? ` (${days} ${plural(days, 'day', 'days')})` : '';
    let who = '';
    if (gone) who = ', who can no longer use the bot';
    else if (unreached) who = ', whom the bot could not reach';
    text = `📎 ${store} · final PDF not sent\nAsked: ${askedName}${who}${since}${count}`;
  } else {
    text = `📎 ${store} · final PDF: nobody to ask\n${Number(n) > 1 ? `All ${n} designs are` : 'Every design is'} reconciled, and nobody who counted can be asked.`;
  }
  return { text, keyboard: closeAsk(requestId) };
}

/** `✖ Close without a PDF`. */
function closeAsk(requestId) {
  return { inline_keyboard: [[{ text: '✖ Close without a PDF', callback_data: `${CB}c:${requestId}` }]] };
}

/** The reasons for closing without a PDF. */
function closeKeyboard(requestId) {
  return {
    inline_keyboard: [
      ...CLOSE_REASONS.map((r) => [{ text: r.label, callback_data: `${CB}cw:${requestId}:${r.code}` }]),
      [{ text: '⬅ Back', callback_data: `${CB}cb:${requestId}` }],
    ],
  };
}

/* ───────────────────────────── sends ───────────────────────────── */

/** store|person → the message id of that person's live request card (memory; a restart forgets it). */
const _live = new Map();
const liveKey = (store, personId) => `${finalPdf.storeKey(store)}|${String(personId)}`;

/** Take a message down: delete it, or strip its buttons when Telegram refuses. Never throws. */
async function retire(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.deleteMessage(chatId, messageId); return; } catch (_) { /* older than 48 hours, or gone */ }
  try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); } catch (_) { /* gone */ }
}

/**
 * Send the request card to the person's own chat: one live card per store
 * and person (the previous one is taken down). Sent past the navigation
 * guard: it is a standing card, never a flow screen. `lead` = one line said
 * above the card (a file that was not taken).
 * @returns {Promise<{sent: boolean, messageId?: number, error?: string}>}
 */
async function sendRequestCard(bot, personId, card, { store, lead = '' }) {
  const raw = navGuard.unwrap(bot);
  const key = liveKey(store, personId);
  const old = _live.get(key);
  try {
    const m = await raw.sendMessage(personId, lead ? `${lead}\n\n${card.text}` : card.text, { reply_markup: card.keyboard });
    if (m && m.message_id) _live.set(key, m.message_id);
    if (old) await retire(raw, personId, old);
    return { sent: true, messageId: m && m.message_id };
  } catch (e) {
    logger.warn(`auditFinalPdf: request card for ${store} could not reach ${personId}: ${e.message}`);
    return { sent: false, error: e.message };
  }
}

/** The person's live request card is settled: its text is replaced and its buttons go. Never throws. */
async function settleRequestCard(bot, personId, store, text) {
  const raw = navGuard.unwrap(bot);
  const key = liveKey(store, personId);
  const id = _live.get(key);
  if (!id) return false;
  _live.delete(key);
  try {
    await raw.editMessageText(text, { chat_id: personId, message_id: id, reply_markup: { inline_keyboard: [] } });
    return true;
  } catch (_) {
    await retire(raw, personId, id);
    return false;
  }
}

/** Does this person hold a live request card of this store (as far as this process knows)? */
function hasRequestCard(store, personId) {
  return _live.has(liveKey(store, personId));
}

/** Remember a message as a person's live request card (a card the person tapped). */
function rememberRequestCard(store, personId, messageId) {
  if (messageId) _live.set(liveKey(store, personId), messageId);
}

/** The admins of this step: the Railway list, minus the ids given. */
function adminsExcept(except = []) {
  const skip = new Set((except || []).map(String));
  return (config.access.adminIds || []).map(String).filter((id) => !skip.has(id));
}

/**
 * Send one card to every admin (a direct loop: an admin who switched a
 * notification off must still get it). Never throws.
 * @returns {Promise<{asked: number, sent: number}>}
 */
async function tellAdmins(bot, card, { except = [] } = {}) {
  const ids = adminsExcept(except);
  let sent = 0;
  for (const id of ids) {
    try {
      await bot.sendMessage(id, card.text, card.keyboard ? { reply_markup: card.keyboard } : undefined);
      sent += 1;
    } catch (e) { logger.warn(`auditFinalPdf: notice to admin ${id} failed: ${e.message}`); }
  }
  return { asked: ids.length, sent };
}

/**
 * A submission goes to every admin but the person who sent it: each PDF by
 * Telegram's own reference (no download), then the card. An admin is never
 * sent again what they already have: a later try names, per admin, what is
 * still missing.
 *
 * @param {{only?: Object<string,{card: boolean, missing: number[]}>|null}} a
 *   only = the admins who are still owed something (null = every admin, everything)
 * @returns {Promise<{asked: number, reached: number, failed: Object<string,{card: boolean, missing: number[]}>}>}
 *   reached = the admins of this call who have the CARD now; failed = what is
 *   still missing, by admin (card = the card did not arrive; missing = file indexes)
 */
async function fanOut(bot, { store, byName, files, card, except = [], only = null }) {
  const all = adminsExcept(except);
  const ids = only ? all.filter((id) => only[id]) : all;
  let reached = 0;
  const failed = {};
  for (const id of ids) {
    const owe = only ? only[id] : { card: true, missing: files.map((_, i) => i) };
    const missing = [];
    for (const i of owe.missing || []) {
      if (!files[i]) continue;
      const caption = `📎 ${store} · ${byName} · file ${i + 1} of ${files.length}`.slice(0, 1000);
      try { await bot.sendDocument(id, files[i].id, { caption }); } catch (e) {
        missing.push(i);
        logger.warn(`auditFinalPdf: PDF ${i + 1} for ${store} could not reach admin ${id}: ${e.message}`);
      }
    }
    let cardOwed = !!owe.card;
    if (cardOwed) {
      try {
        await bot.sendMessage(id, card.text, { reply_markup: card.keyboard });
        cardOwed = false;
      } catch (e) { logger.warn(`auditFinalPdf: submission card for ${store} could not reach admin ${id}: ${e.message}`); }
    }
    if (!cardOwed) reached += 1;
    if (cardOwed || missing.length) failed[id] = { card: cardOwed, missing };
  }
  return { asked: ids.length, reached, failed };
}

function _reset() { _live.clear(); }

module.exports = {
  CB, RETURN_REASONS, CLOSE_REASONS, reasonOf,
  dayMon, when, sizeText, designsText, countedText,
  requestCard, stepCard, sentCard,
  adminCard, adminKeyboard, returnKeyboard, notSentCard, closeAsk, closeKeyboard, figureOf,
  sendRequestCard, settleRequestCard, rememberRequestCard, hasRequestCard, retire, tellAdmins, fanOut, adminsExcept,
  _reset,
};
