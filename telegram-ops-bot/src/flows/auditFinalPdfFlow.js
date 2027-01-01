'use strict';

/**
 * AUD-P1 — the audit's final step, the door: the person who counted a store
 * sends ONE PDF set with the pictures of the goods in it (BUSINESS_RULES 29).
 *
 * The rules and the record are `services/auditFinalPdf.js`; the words are
 * `services/auditFinalPdfCards.js`; the morning check is
 * `services/auditFinalPdfReminder.js`.
 *
 * Two ways in:
 *   - `📎 Attach the PDF` on the request card or on the store's checklist
 *     (`wai:fs:a:<store tag>`: needs no session, re-checks everything at the
 *     tap, and ends a screen the person had open, as a tile does);
 *   - the PDF sent plainly, when the person has no other screen open and
 *     may send an owed PDF for exactly one store (`handleFile`, the
 *     controller's last file branch).
 *
 * The step lives in the audit's OWN session type (`wh_audit_flow`, step
 * `await_pdf`), so typed words stay inside the audit as they do during a
 * count. Its card is the session's flow message and is drawn again BELOW
 * each file. The standing request card is never a flow message. A card that
 * ENDS the step (the receipt, a refusal) carries the way to the main menu.
 *
 * Callbacks, all `wai:fs:` and all served before the audit's session guard:
 *   a:<tag>            📎 Attach the PDF            (no session needed)
 *   n:<tag>            ↩ Not now on the request card (no session needed)
 *   s · d · x          Submit · Remove last · leave the step (only the step's newest card answers)
 *   v:<submission>     📎 Show the PDF              (admins and the sender)
 *   r:<submission>     ↩️ Ask for a new PDF → the reasons; rb = ⬅ Back; rw:<submission>:<code> writes
 *   c:<request>        ✖ Close without a PDF → the reasons; cb = ⬅ Back; cw:<request>:<code> writes
 */

const sessionStore = require('../utils/sessionStore');
const navGuard = require('../utils/navGuard');
const { isNotModified } = require('../utils/telegramUI');
const { beginSubmit, endSubmit } = require('../utils/flowKit');
const { runExclusive } = require('../utils/asyncMutex');
const { todayInLagos } = require('../utils/dates');
const { dayNo, isoOf } = require('../utils/dateRange');
const { joinWithin } = require('../utils/textBudget');
const fmtDate = require('../utils/formatDate');
const logger = require('../utils/logger');
const typedRouter = require('../utils/typedRouter');
const finalPdf = require('../services/auditFinalPdf');
const cards = require('../services/auditFinalPdfCards');
const stockTakesRepository = require('../repositories/stockTakesRepository');

const SESSION_TYPE = 'wh_audit_flow';
const STEP = 'await_pdf';
const HOUR_MS = 60 * 60 * 1000;
const R = finalPdf.R;
/** The way to the main menu on a card that ends the step. */
const MENU_ROW = [{ text: '🏠 Menu', callback_data: 'act:__back__' }];
const CANCEL_RE = /^\/?(cancel|stop|exit|quit)$/i;
/** After a Submit whose outcome is not known, the sheet is looked at again this much later (and twice more). */
let _followUpMs = 60 * 1000;

const flow = () => require('./warehouseAuditFlow');
const userLock = (userId) => `audit-final-pdf-user:${userId}`;

/** userId|store → true while that person had files on an unsent list (memory only). */
const _unsent = new Map();
const unsentKey = (userId, store) => `${userId}|${finalPdf.storeKey(store)}`;
/**
 * Submissions this process has sent on: submission id → what is still
 * missing, by admin (`{ card, missing: [file indexes] }`; an empty object =
 * every admin has everything). A submission that is not here was never sent
 * on by this process.
 */
const _fanned = new Map();
/** Submissions whose sender this process has given the receipt (on the step's card, or as a message). */
const _receipted = new Set();
/** Submissions whose request cards this process has settled. */
const _settled = new Set();
/** submission id → how often an admin could not be reached with it. */
const _fanTries = new Map();
/** Words a person types to say "I am finished": they are the step's, never a script line. */
const FINISH_RE = /^(done|send|sent|submit|ok|okay|yes|finish|finished)[.!]?$/i;
/** Admin taps this process has finished: `r:<submission>:<admin>` · `c:<request>:<admin>`. */
const _doneTaps = new Set();
/** submission id → the timer of its follow-up look. */
const _followUps = new Map();

/** What a person reads when the list cannot be changed: a Submit was tried and its outcome is not known. */
const UNCLEAR_LIST = 'A Submit is being checked, so the list cannot be changed now. Tap ✅ Submit again.';

/** Is this session the PDF step? */
function stepOpen(session) {
  return !!(session && session.type === SESSION_TYPE && session.step === STEP && session.fs);
}

/** A person's name for a card (the id when no name is found). Never throws. */
async function nameOf(id, bot) {
  const s = String(id === undefined || id === null ? '' : id).trim();
  if (!s) return '';
  if (s === 'auto') return 'the bot';
  try { return await require('../services/approvalCards').resolveUserLabel(s, bot); } catch (_) { return s; }
}

/** How long a file nobody claimed waits for the audit's records before the controller's own sentence. */
const READ_WAIT_MS = 4000;
/** How long the store's checklist waits for its final-PDF line before it is drawn without it. */
const CHECKLIST_WAIT_MS = 2500;

/** A promise, or a rejection when it has not settled after `ms`. */
function within(ms, promise) {
  let t;
  const slow = new Promise((_, reject) => { t = setTimeout(() => reject(new Error('the records answered too slowly')), ms); if (t.unref) t.unref(); });
  return Promise.race([promise, slow]).finally(() => clearTimeout(t));
}

/** Is this document a PDF (by its type, or by its name)? */
function isPdf(doc) {
  if (!doc) return false;
  return String(doc.mime_type || '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(String(doc.file_name || ''));
}

/* ───────────────────────────── a request was opened ───────────────────────────── */

/**
 * Tell whoever is asked: the request card to the person, or, when nobody
 * who counted can be asked, a notice to every admin. Never throws.
 * @param {object} out the result of `finalPdf.ensureRequest` with `opened`
 */
async function announce(bot, out) {
  try {
    const askedDay = finalPdf.rowDay(out.row) || todayInLagos();
    const reminder = require('../services/auditFinalPdfReminder');
    if (out.ask) {
      const sent = await cards.sendRequestCard(bot, out.ask,
        cards.requestCard({ store: out.store, n: out.n, askedDay }), { store: out.store });
      if (sent && sent.sent) reminder.forgetUnannounced(out.store);
      return sent;
    }
    // The "at once" notice (the notice after AUDIT_PDF_TELL_ADMINS_DAYS has a
    // mark of its own and still comes). Claimed before the send, so the
    // morning check, reaching this store at the same moment, does not send
    // it too; it counts as given only when it reached somebody.
    const mark = `${out.row.stocktake_id}:now`;
    if (!reminder.claim(mark)) return { sent: false, nobody: true, told: true };
    const res = await cards.tellAdmins(bot, cards.notSentCard({ store: out.store, requestId: out.row.stocktake_id, n: out.n }));
    if (res.sent) {
      reminder.markTold(mark, { store: out.store }); // not awaited: the count's reply does not wait for the database
      reminder.forgetUnannounced(out.store);
    } else {
      reminder.unclaim(mark);
    }
    return { sent: false, nobody: true, told: res.sent };
  } catch (e) {
    logger.warn(`auditFinalPdf: a request for ${out && out.store} could not be announced: ${e.message}`);
    return { sent: false, error: e.message };
  }
}

/**
 * After a matching count (the tap pad), or ONCE after a typed sheet: open
 * the request when the rules hold and ask the person. It runs after the
 * count's own reply, never fails it and never throws.
 * @param {{warehouse: string, by: string}} a  by = the person who counted
 */
async function afterCount(bot, { warehouse, by }) {
  try {
    if (!(await finalPdf.isOn())) return null;
    const ctx = await finalPdf.readStore(warehouse);
    const settings = await finalPdf.readSettings();
    const d = finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap });
    if (!d.open) {
      if (d.why === 'owed') await askInstead(bot, ctx, by);
      return null;
    }
    const out = await finalPdf.ensureRequest(warehouse, { by });
    if (out.opened) {
      const told = await announce(bot, out);
      // The card did not reach the person: the morning check sends it (the same day, when it has not run yet).
      if (out.ask && !(told && told.sent)) require('../services/auditFinalPdfReminder').noteUnannounced(out.store);
    }
    return out;
  } catch (e) {
    logger.warn(`auditFinalPdf: the check after a count of ${warehouse} failed: ${e.message}`);
    if (e && e.unclear) await recoverRequest(bot, warehouse);
    return null;
  }
}

/**
 * A PDF is owed and the request names nobody who can be asked (nobody who
 * counted could use the bot when it was opened, or that person left): a
 * person who has just counted, and so may send it, is given the card.
 * Never throws.
 */
async function askInstead(bot, ctx, by) {
  try {
    const st = ctx.state;
    const id = String(by || '');
    if (!st.owed || (st.asked && finalPdf.usable(st.asked))) return false;
    if (!finalPdf.usable(id) || !finalPdf.mayAttach(id, st, ctx.snap)) return false;
    // Once: a person who counts design after design is not sent the card after each one.
    if (cards.hasRequestCard(ctx.store, id)) return false;
    const sent = await cards.sendRequestCard(bot, id, await requestCardFor(bot, ctx.store, st), { store: ctx.store });
    if (sent.sent) require('../services/auditFinalPdfReminder').noteReminded(ctx.store); // not awaited
    return !!sent.sent;
  } catch (e) {
    logger.warn(`auditFinalPdf: the card for ${ctx && ctx.store} could not be sent to ${by}: ${e.message}`);
    return false;
  }
}

/**
 * A request was being written and its answer was lost: when the row IS on
 * the sheet it is announced now; when that cannot be seen either, the
 * morning check is told to announce it. Never throws.
 */
async function recoverRequest(bot, store) {
  const reminder = require('../services/auditFinalPdfReminder');
  try {
    const ctx = await finalPdf.readStore(store, { fresh: true });
    const st = ctx.state;
    if (!st.owed || !st.request || st.owedBy !== st.request || finalPdf.rowDay(st.request) !== todayInLagos()) return;
    await announce(bot, { row: st.request, ask: st.asked, n: finalPdf.noteOf(st.request).n, store: ctx.store });
  } catch (_) {
    reminder.noteUnannounced(store);
  }
}

/* ───────────────────────────── the checklist ───────────────────────────── */

/**
 * What the store's checklist says about the final PDF.
 * Never throws; null = nothing to say (the checklist reads as before).
 *
 * @param {object} bot
 * @param {{warehouse: string, userId: string, chatId: any, list: Array, done: number}} a
 *   list = the checklist the card was built from; done = how many of it read reconciled
 * @returns {Promise<{lines: string[], topRows: Array, rows: Array}|null>}
 *   topRows lead the card (📎 Attach the PDF); rows follow the designs (📎 Show the PDF)
 */
async function checklistPart(bot, a) {
  // The checklist is drawn AFTER this: a slow sheet or a slow name lookup
  // must never hold it. Past the wait the checklist reads as it did before
  // the step existed (no line, no button); the next draw tries again.
  try { return await within(CHECKLIST_WAIT_MS, checklistLines(bot, a)); } catch (e) {
    logger.warn(`auditFinalPdf: the checklist line of ${a && a.warehouse} could not be worked out: ${e.message}`);
    return null;
  }
}

async function checklistLines(bot, { warehouse, userId, chatId, list, done }) {
  try {
    if (!(await finalPdf.isOn())) return null;
    const settings = await finalPdf.readSettings();
    const { state, snap } = await finalPdf.readStore(warehouse, { list });
    const uid = String(userId);
    const own = String(chatId) === uid;
    const attach = own
      ? { lines: ["📎 Final step: send the PDF of the store's pictures"], topRows: [[{ text: '📎 Attach the PDF', callback_data: `${cards.CB}a:${finalPdf.storeTag(warehouse)}` }]], rows: [] }
      : { lines: ['📎 Final step: send the PDF in your own chat with the bot'], topRows: [], rows: [] };

    if (state.owed) {
      if (finalPdf.mayAttach(uid, state, snap)) return attach;
      const who = state.asked ? await nameOf(state.asked, bot) : '';
      const since = cards.dayMon(finalPdf.rowDay(state.owedBy));
      return { lines: [`📎 Final PDF: waiting for ${who || 'an admin (nobody who counted can be asked)'}${since ? ` since ${since}` : ''}`], topRows: [], rows: [] };
    }

    const today = todayInLagos();
    const d = finalPdf.decide({ settings, state, snap, today });
    if (d.open) {
      if ((d.ask && d.ask === uid) || finalPdf.counted(uid, snap)) return attach;
      const who = d.ask ? await nameOf(d.ask, bot) : '';
      return { lines: [who ? `📎 Final PDF: waiting for ${who}` : '📎 Final PDF: nobody who counted can be asked'], topRows: [], rows: [] };
    }

    const lines = [];
    const rows = [];
    const todayNo = dayNo(today);
    const next = finalPdf.nextRequestDay(state, settings.everyDays, todayNo);
    const tail = next !== null && next > todayNo ? ` · no new request before ${cards.dayMon(isoOf(next))}` : '';
    if (state.settle && state.settle.result === R.SUBMITTED) {
      const k = (finalPdf.noteOf(state.settle).files || []).length;
      lines.push(`📎 Final PDF: ${fmtDate.short(finalPdf.rowDay(state.settle))} · ${await nameOf(state.settle.auditor, bot)} · ${k} ${k === 1 ? 'file' : 'files'}${tail}`);
      if (own && (finalPdf.isEnvAdmin(uid) || String(state.settle.auditor) === uid)) {
        rows.push([{ text: '📎 Show the PDF', callback_data: `${cards.CB}v:${state.settle.stocktake_id}` }]);
      }
    } else if (state.settle && state.settle.result === R.CLOSED) {
      lines.push(`📎 Final PDF: not sent · closed ${cards.dayMon(finalPdf.rowDay(state.settle))} by ${await nameOf(state.settle.auditor, bot)}${tail}`);
    }
    // The checklist reads N/N, yet a later count of a design did not match:
    // the store is not complete until that design is counted again.
    if (d.why === 'incomplete' && !tail && snap.recount.length && Number(done) === (list || []).length) {
      lines.push(`📎 Next PDF: count again first: ${joinWithin(snap.recount.map(String), 200)}`);
    }
    if (d.why === 'stale') lines.push('📎 Next PDF: count a design again');
    return lines.length || rows.length ? { lines, topRows: [], rows } : null;
  } catch (e) {
    logger.warn(`auditFinalPdf: the checklist line of ${warehouse} could not be worked out: ${e.message}`);
    return null;
  }
}

/* ───────────────────────────── the step's card ───────────────────────────── */

/**
 * Draw the step's card: edited in place, or sent anew BELOW what the person
 * just sent (the previous card is taken down).
 */
async function drawStep(bot, userId, { note = '', below = false } = {}) {
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) return;
  const raw = navGuard.unwrap(bot);
  const fs = session.fs;
  // `fs.lead` says where a plain file went; it stays while a file is on the list.
  const card = cards.stepCard(fs, [(fs.files || []).length ? fs.lead : '', note].filter(Boolean).join(' '));
  // The step's own card is remembered on `fs`, which every copy of the
  // session shares: an older copy of the session written back by a screen
  // that was still drawing cannot make the step forget its card.
  const old = cardOf(session);
  if (old && !below) {
    try {
      await raw.editMessageText(card.text, { chat_id: userId, message_id: old, reply_markup: card.keyboard });
      fs.cardId = old;
      return;
    } catch (e) {
      if (isNotModified(e)) { fs.cardId = old; return; }
      /* the message is gone: send a new one */
    }
  }
  const m = await raw.sendMessage(userId, card.text, { reply_markup: card.keyboard });
  const cur = sessionStore.get(userId);
  // The step ended (or another one opened) while this card was on its way:
  // the new card belongs to nothing and is taken down; what the step left
  // on screen (its receipt) stays.
  if (!stepOpen(cur) || cur.fs !== fs) {
    if (m && m.message_id) await cards.retire(raw, userId, m.message_id);
    return;
  }
  if (m && m.message_id) {
    fs.cardId = m.message_id;
    cur.flowMessageId = m.message_id;
    sessionStore.set(userId, cur);
  }
  if (old && (!m || old !== m.message_id)) await cards.retire(raw, userId, old);
}

/** The message that is the step's card now. */
function cardOf(session) {
  return (session && session.fs && session.fs.cardId) || (session && session.flowMessageId) || null;
}

/** The step's card comes back to the bottom (after a typed count sheet answered above it). Never throws. */
async function redrawStep(bot, userId) {
  try { await drawStep(bot, userId, { below: true }); } catch (e) {
    logger.warn(`auditFinalPdf: the step card could not be drawn: ${e.message}`);
  }
}

/**
 * Open the step for a store (the person may attach: checked by the caller).
 *
 * @param {{tappedId?: number, viaFile?: boolean}} [opts]
 *   tappedId = the message whose button was tapped; viaFile = a PDF opened
 *   the step: nothing is drawn here, the file's own draw follows
 * @returns {Promise<string>} one line to say on the card ('' = nothing): the
 *   files of an earlier list were not kept (with `viaFile` the caller words
 *   it: the file that opened the step IS on the list)
 */
async function openStep(bot, userId, store, ctx, { tappedId = null, viaFile = false } = {}) {
  const prev = sessionStore.get(userId);
  const sameStore = (s) => finalPdf.storeKey(s) === finalPdf.storeKey(store);

  // The same step is open already: its card comes back to the bottom, its files are kept.
  if (stepOpen(prev) && sameStore(prev.fs.store)) {
    if (!viaFile) await drawStep(bot, userId, { below: true });
    return '';
  }

  const fs = {
    store, n: ctx.snap.designs.length, from: ctx.snap.from, to: ctx.snap.to,
    files: [], subId: '', fromChecklist: false,
  };
  const lost = _unsent.get(unsentKey(userId, store))
    ? 'The files you sent before were not kept. Send the PDF again.' : '';
  _unsent.delete(unsentKey(userId, store));

  // On the checklist of this very store (its Attach button was tapped, or a
  // PDF arrived while it was open): the audit stays open and the card
  // becomes the step; leaving the step returns to the checklist.
  const onChecklist = !!prev && prev.type === SESSION_TYPE && !stepOpen(prev) && sameStore(prev.warehouse)
    && ((tappedId && String(prev.flowMessageId) === String(tappedId))
      || (viaFile && prev.step === 'checklist' && (prev.chatId === undefined || String(prev.chatId) === String(userId))));
  if (onChecklist) {
    prev.step = STEP;
    prev.ttlMs = HOUR_MS;
    prev.fs = { ...fs, fromChecklist: true };
    delete prev.countDesign;
    delete prev.padDraft;
    sessionStore.set(userId, prev);
    if (!viaFile) await drawStep(bot, userId, { note: lost });
    return viaFile ? lost : '';
  }

  // Any other screen the person had open is ended, as a tile tap ends it.
  if (prev) {
    try { await require('../services/sessionJanitor').leaveFlow(bot, userId); } catch (_) { sessionStore.clear(userId, 'cancelled'); }
  }
  const internals = flow()._internals;
  let location = '';
  let auditMode = internals.AUDIT_MODE_BALE;
  try { location = await internals.locationOf(store); } catch (_) { /* optional */ }
  try { auditMode = await internals.getAuditMode(store); } catch (_) { /* optional */ }
  sessionStore.set(userId, {
    type: SESSION_TYPE, step: STEP, flowMessageId: null, ttlMs: HOUR_MS,
    startedAt: new Date().toISOString(),
    location, warehouse: store, auditMode,
    design: '', shade: '', packageNo: '', skippedBaleList: false, marks: {},
    _locations: [], _warehouses: [], _checklist: [], _checked: {}, _designs: [], _shades: [], _bales: [],
    fs,
  });
  if (!viaFile) await drawStep(bot, userId, { note: lost });
  return viaFile ? lost : '';
}

/**
 * End the step and put a closing text on its card. A card that says the
 * step ended without a PDF carries the way to the menu; a RECEIPT (`sealed`)
 * carries no button: it is the person's record of what was sent and when,
 * and a Menu button would turn that very message into the menu.
 */
async function endStep(bot, userId, text, outcome, { sealed = false } = {}) {
  const raw = navGuard.unwrap(bot);
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) return;
  _unsent.delete(unsentKey(userId, session.fs.store));
  const id = cardOf(session);
  sessionStore.clear(userId, outcome || 'cancelled');
  const markup = { inline_keyboard: sealed ? [] : [MENU_ROW] };
  if (id) {
    try {
      await raw.editMessageText(text, { chat_id: userId, message_id: id, reply_markup: markup });
      return;
    } catch (e) { if (isNotModified(e)) return; }
  }
  try { await raw.sendMessage(userId, text, { reply_markup: markup }); } catch (_) { /* nothing more to try */ }
}

/**
 * Leave the step without sending: ↩ Not now, ❌ Cancel, a typed cancel, or an
 * audit button tapped meanwhile.
 *
 * Refused while a Submit is being written. When a Submit was tried before
 * and its outcome is not known to this step, the sheet is looked at once:
 * a PDF that IS on record is finished (the admins get it), never dropped
 * with the words "not sent".
 *
 * @param {{toChecklist?: boolean, chatId?: any}} [opts]
 * @returns {Promise<{left: boolean, say: string, completed?: boolean, had?: number}>}
 */
async function leaveStep(bot, userId, { toChecklist = false, chatId } = {}) {
  const first = sessionStore.get(userId);
  if (!stepOpen(first)) return { left: false, say: 'That step is already closed.' };
  if (first._submitting) return { left: false, say: 'The PDF is being sent. Wait a moment.' };
  const subId = first.fs.subId;
  if (subId) {
    let found;
    try { found = await finalPdf.findPdfRow(subId); } catch (_) {
      return { left: false, say: 'The audit records cannot be read just now. Try again in a moment.' };
    }
    if (found && found.row.result === R.SUBMITTED) {
      try { await completeSubmission(bot, found.row); } catch (e) {
        logger.warn(`auditFinalPdf: submission ${subId} is on record but could not be sent on: ${e.message}`);
        scheduleFollowUp(bot, subId);
        // The step stays open: its card becomes the receipt when the sending-on succeeds.
        return { left: false, say: 'The PDF is on record. The admins will be sent it in a moment.' };
      }
      return { left: true, completed: true, say: 'The PDF was recorded and sent.' };
    }
  }
  const session = sessionStore.get(userId);
  if (!stepOpen(session) || session.fs.subId !== subId) return { left: false, say: 'That step is already closed.' };
  if (session._submitting) return { left: false, say: 'The PDF is being sent. Wait a moment.' };
  const had = (session.fs.files || []).length;
  let told = false; // the card itself already says what became of the step
  _unsent.delete(unsentKey(userId, session.fs.store));
  cancelFollowUp(subId);
  if (toChecklist || session.fs.fromChecklist) {
    // The checklist is drawn on the step's own card.
    session.flowMessageId = cardOf(session);
    const card = session.flowMessageId;
    session.step = 'checklist';
    delete session.fs;
    delete session._submitting;
    sessionStore.set(userId, session);
    try { await flow()._internals.renderChecklist(bot, chatId || userId, userId); } catch (e) {
      // The step IS left; only its checklist could not be drawn (the stock
      // sheet did not answer). The card says what became of the step.
      logger.warn(`auditFinalPdf: the checklist could not be drawn after the PDF step: ${e.message}`);
      const text = had ? '📎 The PDF step was closed. The files were not sent.' : '📎 The PDF step was closed.';
      const raw = navGuard.unwrap(bot);
      try {
        if (card) await raw.editMessageText(text, { chat_id: userId, message_id: card, reply_markup: { inline_keyboard: [MENU_ROW] } });
        else await raw.sendMessage(userId, text, { reply_markup: { inline_keyboard: [MENU_ROW] } });
        told = true;
      } catch (_) { /* nothing more to try */ }
    }
  } else {
    const id = cardOf(session);
    sessionStore.clear(userId, 'cancelled');
    await cards.retire(navGuard.unwrap(bot), userId, id);
  }
  return { left: true, had, told, say: had ? 'Closed. The files were not sent.' : '' };
}

/**
 * An audit button was tapped while the PDF step was open: the step closes
 * and the store's checklist is drawn. Called by the audit flow.
 */
async function backToChecklist(bot, query) {
  const userId = String(query.from.id);
  const chatId = query.message && query.message.chat && query.message.chat.id;
  if (!stepOpen(sessionStore.get(userId))) return false;
  const res = await leaveStep(bot, userId, { toChecklist: true, chatId });
  let text = res.say;
  if (res.left && !res.completed) text = res.had ? 'The PDF step was closed. The files were not sent.' : 'The PDF step was closed.';
  try { await bot.answerCallbackQuery(query.id, { text }); } catch (_) { /* stale */ }
  return true;
}

/* ───────────────────────────── files ───────────────────────────── */

/**
 * One message of the person, with the step open (inside their lock).
 * @param {{also?: string}} [opts] one more line for the card (the files of an earlier list were not kept)
 */
async function takeFile(bot, userId, msg, { also = '' } = {}) {
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) return false;
  const fs = session.fs;
  let note = '';
  if (session._submitting) {
    note = 'The PDF is being sent. Wait a moment.';
  } else if (fs.unclear) {
    // The first Submit may be on record with the list as it was then: a
    // change now would never reach the admins.
    note = UNCLEAR_LIST;
  } else if (!isPdf(msg.document)) {
    note = msg.photo
      ? 'That was a picture. Send the PDF as a file (📎 → File).'
      : `${String((msg.document && msg.document.file_name) || 'That file').slice(0, 60)} is not a PDF. Send the PDF as a file (📎 → File).`;
  } else {
    const rec = finalPdf.fileRecord(msg.document);
    if (fs.files.some((f) => f.u === rec.u)) note = `${rec.name} is already on the list.`;
    else if (fs.files.length >= finalPdf.MAX_FILES) note = `${finalPdf.MAX_FILES} files is the most. Submit, or remove one.`;
    else {
      fs.files.push(rec);
      _unsent.set(unsentKey(userId, fs.store), true);
    }
  }
  sessionStore.set(userId, session); // renews the hour
  await drawStep(bot, userId, { note: [note, also].filter(Boolean).join(' '), below: true });
  return true;
}

/**
 * The stores for which a PDF is owed and this person may send it. Throws
 * when the records cannot be read.
 * @returns {Promise<Array<{store: string, state: object}>>}
 */
async function owedFor(userId) {
  const id = String(userId);
  const all = await stockTakesRepository.getAll();
  const stores = new Map();
  for (const r of all) {
    if (!stockTakesRepository.isPdfRow(r)) continue;
    const k = finalPdf.storeKey(r.warehouse);
    if (k && !stores.has(k)) stores.set(k, r.warehouse);
  }
  const out = [];
  for (const name of stores.values()) {
    const state = finalPdf.pdfState(finalPdf.splitStore(all, name).pdf);
    if (!state.owed) continue;
    const store = await finalPdf.storeNamed(name);
    if (!store) continue;
    if (state.asked !== id) {
      const ctx = await finalPdf.readStore(store);
      if (!finalPdf.mayAttach(id, ctx.state, ctx.snap)) continue;
    }
    out.push({ store, state });
  }
  return out;
}

/** The request card of a store as it stands now (after a send-back it carries the admin's reason). */
async function requestCardFor(bot, store, state) {
  const n = finalPdf.noteOf(state.request).n;
  if (state.owedBy && state.owedBy.result === R.RETURNED) {
    const why = cards.reasonOf(cards.RETURN_REASONS, finalPdf.noteOf(state.owedBy).why);
    return cards.requestCard({
      store, n,
      reason: { by: await nameOf(state.owedBy.auditor, bot), text: why ? why.text : 'a new PDF is needed' },
    });
  }
  return cards.requestCard({ store, n, askedDay: finalPdf.rowDay(state.request) });
}

/**
 * A photo or a document reached the controller and no other screen claimed
 * it (the controller's LAST file branch).
 *
 * @returns {Promise<boolean>} true = it was answered here; false = not the
 *   audit's (the controller's own sentence follows). Never throws; false in
 *   a group chat; false when the records cannot be read and no step is open.
 */
async function handleFile(bot, msg) {
  let open = false;
  let userId = '';
  try {
    userId = String((msg && msg.from && msg.from.id) || '');
    const chatId = msg && msg.chat && msg.chat.id;
    if (!userId || String(chatId) !== userId) return false;
    open = stepOpen(sessionStore.get(userId));
    if (open) return await runExclusive(userLock(userId), () => takeFile(bot, userId, msg));

    if (!isPdf(msg.document)) return false;
    // What the records say is read first, and bounded: the controller's own
    // sentence must not wait on a slow sheet. What happens to the file is
    // decided afterwards, inside the person's lock, on the screen they have
    // open THEN (a tap may have changed it while the records were read).
    let facts;
    try { facts = await within(READ_WAIT_MS, readForFile(userId)); } catch (_) { return false; }
    if (!facts) return false;
    return await runExclusive(userLock(userId), () => fileWithoutStep(bot, userId, msg, facts));
  } catch (e) {
    logger.warn(`auditFinalPdf: a file from ${userId} could not be handled: ${e.message}`);
    if (!open && !stepOpen(sessionStore.get(userId))) return false;
    // The step is open: the file may already be on its list, so the list is
    // shown again; only when that fails too is the person told how to see it.
    try { await drawStep(bot, userId, { below: true }); return true; } catch (_) { /* said below */ }
    try {
      await navGuard.unwrap(bot).sendMessage(userId, '⚠️ The list could not be shown just now. Tap 📎 Attach the PDF to see it before you submit.');
    } catch (_) { /* nothing more */ }
    return true;
  }
}

const sameStore = (a, b) => finalPdf.storeKey(a) === finalPdf.storeKey(b);

/** The store whose checklist this session shows ('' = it shows none). */
function checklistStore(session, userId) {
  if (!session || session.type !== SESSION_TYPE || session.step !== 'checklist') return '';
  // An audit opened in a group: its checklist is a message of that group,
  // and the step (own chat only) must not take that message over.
  if (userId !== undefined && session.chatId !== undefined && String(session.chatId) !== String(userId)) return '';
  return String(session.warehouse || '');
}

/**
 * What the records say about a plain PDF from this person: the stores a PDF
 * is owed for and they may send it, and the store whose checklist they have
 * open when its request can be opened by them now (that checklist reads
 * "send the PDF"). null = the file is not the audit's.
 */
async function readForFile(userId) {
  if (!(await finalPdf.isOn())) return null;
  const id = String(userId);
  const owed = await owedFor(id);
  let openable = '';
  const onList = checklistStore(sessionStore.get(id), id);
  if (onList && !owed.some((o) => sameStore(o.store, onList))) {
    const settings = await finalPdf.readSettings();
    const ctx = await finalPdf.readStore(onList);
    const d = finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap });
    if (!ctx.state.owed && d.open && ((d.ask && d.ask === id) || finalPdf.counted(id, ctx.snap))) openable = onList;
  }
  return owed.length || openable ? { owed, openable } : null;
}

/**
 * A plain PDF, no step open (inside the person's lock).
 *
 *   - the checklist of a store is on screen: the file is that store's, when
 *     its PDF is owed, or when this person may open its request now;
 *   - no screen at all, or the checklist of another store, and exactly one
 *     store waits: the file is that store's, and the card says so;
 *   - a count is open (the pad, the Add designs prompt, a store list): the
 *     file is NOT taken, the count is not ended, the request card comes
 *     back and says so;
 *   - another screen, or several stores with none on screen: not taken.
 */
async function fileWithoutStep(bot, userId, msg, { owed, openable }) {
  const session = sessionStore.get(userId);
  if (stepOpen(session)) return takeFile(bot, userId, msg);
  const ownAudit = !!session && session.type === SESSION_TYPE;
  const onList = checklistStore(session, userId);

  let target = '';
  const listed = onList ? owed.find((o) => sameStore(o.store, onList)) : null;
  if (listed) target = listed.store;
  else if (onList && openable && sameStore(openable, onList)) {
    // As 📎 Attach the PDF does: the request is opened by the person who may send it.
    const out = await finalPdf.ensureRequest(openable, { by: userId });
    if (out.opened && out.ask !== userId) await announce(bot, out);
    target = openable;
  } else if ((!session || onList) && owed.length === 1) target = owed[0].store;

  if (!target) {
    if (!owed.length) return false;
    let lead = '⚠️ That file was not taken: another screen is open. Tap 📎 Attach the PDF, then send it.';
    if (ownAudit && !onList) {
      lead = ['count_entry', 'await_extra_designs'].includes(session.step)
        ? '⚠️ That file was not taken: a count is open. Finish it, then tap 📎 Attach the PDF and send the file.'
        : '⚠️ That file was not taken: the audit is open on another screen. Tap 📎 Attach the PDF below, then send the file.';
    }
    else if (owed.length > 1 && (!session || ownAudit)) {
      lead = '⚠️ That file was not taken: a PDF is asked for more than one store. Tap 📎 Attach the PDF on the store it is for, then send it.';
    }
    for (let i = 0; i < owed.length; i += 1) {
      const o = owed[i];
      await cards.sendRequestCard(bot, userId, await requestCardFor(bot, o.store, o.state), { store: o.store, lead: i === 0 ? lead : '' });
    }
    return true;
  }

  const ctx = await finalPdf.readStore(target);
  // It changed while the file was on its way (sent by somebody else, closed): not the audit's any more.
  if (!ctx.state.owed || !finalPdf.mayAttach(userId, ctx.state, ctx.snap)) return false;
  const lost = await openStep(bot, userId, target, ctx, { viaFile: true });
  const cur = sessionStore.get(userId);
  // Where the file went stays on the card while a file is on the list (it
  // may have been meant for something else); that an earlier list was lost
  // is said once, on this card.
  if (stepOpen(cur)) cur.fs.lead = `Taken as the PDF of the pictures of ${target}. Another document? Tap ❌ Cancel.`;
  return takeFile(bot, userId, msg, { also: lost ? 'Only this file is on the list: the files you sent before were not kept.' : '' });
}

/**
 * Is this typed line one of the bot's own script lines, by its first word
 * (`Stock 9006`, `Sell 771, 779`, `Bale 1112`, `help`)? A bare number is
 * NOT released: typed into this step it is far more likely a count typed
 * in the wrong place than a question about a bale.
 */
function isScriptLine(text) {
  try { return typedRouter.localIntent(text) !== null; } catch (_) { return false; }
}

/**
 * Typed words while the step is open. Called by the audit flow.
 *
 *   - in another chat (a group): not the step's (false);
 *   - `cancel`: the step closes, as its button closes it;
 *   - a line of the bot's own typed script: left to its own door (false);
 *   - anything else: the card comes back with one line.
 */
async function handleStepText(bot, msg) {
  const userId = String(msg.from.id);
  const chatId = msg.chat && msg.chat.id;
  if (!stepOpen(sessionStore.get(userId))) return false;
  const text = String(msg.text || '').trim();
  if (String(chatId) !== userId) {
    // Another chat (a group): not the step's. One exception: a script line
    // would open another screen and drop the files on the list without a
    // word, so it is kept, and the person is told in their own chat.
    const files = (sessionStore.get(userId).fs.files || []).length > 0;
    if (!files || !isScriptLine(text)) return false;
    return runExclusive(userLock(userId), () => stepText(bot, userId, userId, text));
  }
  // `Done` and `Send` are script words too (a task, a transfer); typed on
  // their own in this step they mean "I am finished", and stay here. And a
  // script line is released only while NO file is on the list: a line such
  // as `Sell 771` opens another screen, which would end the step and drop
  // the files without a word.
  const hasFiles = (sessionStore.get(userId).fs.files || []).length > 0;
  if (!CANCEL_RE.test(text) && !FINISH_RE.test(text) && !hasFiles && isScriptLine(text)) return false;
  return runExclusive(userLock(userId), () => stepText(bot, userId, chatId, text));
}

async function stepText(bot, userId, chatId, text) {
  if (!stepOpen(sessionStore.get(userId))) return true;
  try {
    if (CANCEL_RE.test(text)) {
      const res = await leaveStep(bot, userId, { chatId });
      if (!res.left) await drawStep(bot, userId, { note: res.say, below: true });
      else if (!res.completed && !sessionStore.get(userId)) {
        await navGuard.unwrap(bot).sendMessage(userId,
          res.had ? '📎 The PDF step was closed. The files were not sent.' : '📎 The PDF step was closed.',
          { reply_markup: { inline_keyboard: [MENU_ROW] } });
      } else if (!res.completed && res.had && !res.told) {
        // Back on the store's checklist (drawn above): the files on the list are gone, and that is said.
        await navGuard.unwrap(bot).sendMessage(userId, '📎 The PDF step was closed. The files were not sent.',
          { reply_markup: { inline_keyboard: [] } });
      }
      return true;
    }
    if (FINISH_RE.test(text)) {
      const has = (sessionStore.get(userId).fs.files || []).length > 0;
      await drawStep(bot, userId, { note: has ? 'Tap ✅ Submit to send it.' : 'Send the PDF first, as a file (📎 → File).', below: true });
      return true;
    }
    if (isScriptLine(text)) {
      await drawStep(bot, userId, { note: 'Typed lines are not read while a PDF is on the list. Tap ✅ Submit, or ❌ Cancel first.', below: true });
      return true;
    }
    await drawStep(bot, userId, { note: 'Typed words are not read here. Send the PDF as a file (📎 → File).', below: true });
  } catch (e) { logger.warn(`auditFinalPdf: the step card could not be drawn: ${e.message}`); }
  return true;
}

/* ───────────────────────────── a submission is on record ───────────────────────────── */

function cancelFollowUp(subId) {
  const t = _followUps.get(String(subId));
  if (t) clearTimeout(t);
  _followUps.delete(String(subId));
}

/**
 * After a Submit whose outcome is not known (or a PDF that is on record
 * but could not be sent on): look at the sheet again later, up to three
 * times, and finish what the Submit would have done.
 */
function scheduleFollowUp(bot, subId, attempt = 1) {
  const id = String(subId);
  cancelFollowUp(id);
  if (!(_followUpMs > 0) || attempt > 3) return;
  const t = setTimeout(() => {
    _followUps.delete(id);
    settleUnclear(bot, id).then((res) => {
      if (res === 'unread') scheduleFollowUp(bot, id, attempt + 1);
    }).catch(() => { /* logged inside */ });
  }, _followUpMs * attempt);
  if (t.unref) t.unref();
  _followUps.set(id, t);
}

/**
 * Is that submission on the sheet? Then the admins get it and the person
 * their receipt, exactly as after a Submit that answered.
 * @returns {Promise<'sent'|'done'|'absent'|'unread'>}
 */
async function settleUnclear(bot, subId) {
  let found;
  try { found = await finalPdf.findPdfRow(subId); } catch (_) { return 'unread'; }
  if (!found || found.row.result !== R.SUBMITTED) return 'absent';
  try { return (await completeSubmission(bot, found.row)) ? 'sent' : 'done'; } catch (e) {
    logger.warn(`auditFinalPdf: submission ${subId} is on record but could not be sent on: ${e.message}`);
    return 'unread';
  }
}

/**
 * A submission is on record: every admin but the sender gets each PDF and
 * the card, the sender gets the receipt, the request cards are settled.
 * The admins are sent it ONCE in this process, whichever path gets here
 * first (the Submit itself, a second tap, the follow-up look, leaving the
 * step). The files are the ones on the RECORD, never a list on screen.
 *
 * @param {object} row the pdf_submitted row
 * @param {object} [ctx] `readStore` of its store (read afresh when absent; a failed read throws)
 * @param {{fromCheck?: boolean}} [opts] fromCheck = the morning check sends on a PDF no admin has:
 *   the sender, who has a receipt from the day of the Submit, gets one only when it reached an admin
 * @returns {Promise<boolean>} true = this call sent it on
 */
async function completeSubmission(bot, row, ctx, { fromCheck = false } = {}) {
  const subId = String(row.stocktake_id);
  const sender = String(row.auditor);
  // The PDF is on record: no list of this person and store is "unsent" any more.
  _unsent.delete(unsentKey(sender, row.warehouse));
  // Who is still to be sent it: every admin (never sent on by this process),
  // or the admins an earlier try could not reach.
  const before = _fanned.has(subId) ? _fanned.get(subId) : null;
  const toAdmins = before === null || Object.keys(before).length > 0;
  const settle = !_settled.has(subId);
  _fanned.set(subId, {});
  _settled.add(subId);
  cancelFollowUp(subId);
  const note = finalPdf.noteOf(row);
  const files = Array.isArray(note.files) ? note.files : [];
  let c = ctx;
  try {
    if (!c) c = await finalPdf.readStore(row.warehouse, { fresh: true });
  } catch (e) {
    if (before === null) _fanned.delete(subId); else _fanned.set(subId, before);
    if (settle) _settled.delete(subId);
    throw e;
  }
  const store = c.store || row.warehouse;
  const designs = c.snap.designs;
  const request = (c.pdf || []).find((r) => r.result === R.REQUESTED && String(r.stocktake_id) === String(note.req)) || null;
  const asked = request ? String(finalPdf.noteOf(request).ask || '') : '';
  const byName = await nameOf(sender, bot);

  let reachNote = '';
  let failed = {};
  if (toAdmins) {
    const names = {};
    for (const d of designs) {
      const id = d.row ? String(d.row.auditor || '') : '';
      if (id && !(id in names)) names[id] = await nameOf(id, bot);
    }
    let location = '';
    try { location = await flow()._internals.locationOf(store); } catch (_) { /* optional */ }
    const card = cards.adminCard({
      store, location, byName, at: row.audited_at, fileCount: files.length, designs,
      askedDay: request ? finalPdf.rowDay(request) : '', names, subId,
    });
    const sent = await cards.fanOut(bot, { store, byName, files, card, except: [sender], only: before });
    failed = sent.failed || {};
    _fanned.set(subId, failed);
    // Has at least one admin the CARD (now, or from an earlier try of this process)?
    const everyone = cards.adminsExcept([sender]);
    const cardless = everyone.filter((id) => failed[id] && failed[id].card);
    if (cardless.length < everyone.length || !everyone.length) {
      // It is "sent on": remembered beyond this process, so the morning check
      // does not send it to everybody again. What an admin is still missing
      // (a file, or everything) is tried again by the follow-up look, three
      // times, and never what they already have; an id that can never be
      // reached must not keep the check busy for days, and any admin can
      // open the PDF from the store's audit list. Not awaited: the database
      // must not make the sender wait for the receipt.
      require('../services/auditFinalPdfReminder').markTold(`sent:${subId}`, { store });
    } else {
      // No admin has it: the follow-up look tries again (three times), and after that the morning check.
      reachNote = 'No admin could be reached just now. It is on record: the admins will be sent it again, and can open it from the store\'s audit list.';
    }
  }

  // The sender: the step's card becomes the receipt; with no step open the
  // receipt is a message of its own, sent once. A receipt carries no button.
  const text = cards.sentCard({ store, n: designs.length, files, at: row.audited_at, note: reachNote });
  const cur = sessionStore.get(sender);
  if (stepOpen(cur) && cur.fs.subId === subId) {
    _receipted.add(subId);
    await endStep(bot, sender, text, 'completed', { sealed: true });
  } else if (!_receipted.has(subId) && !(fromCheck && reachNote)) {
    _receipted.add(subId);
    try { await navGuard.unwrap(bot).sendMessage(sender, text, { reply_markup: { inline_keyboard: [] } }); } catch (_) { /* nothing more */ }
  }

  if (settle) {
    // The standing request cards of this store are settled: the sender's own, and the asked person's.
    const done = `📎 ${store} · final step\n✅ Sent by ${byName} · ${cards.when(row.audited_at)}`;
    await cards.settleRequestCard(bot, sender, store, done);
    if (asked && asked !== sender) await cards.settleRequestCard(bot, asked, store, done);
  }

  if (Object.keys(failed).length) {
    const n = (_fanTries.get(subId) || 0) + 1;
    _fanTries.set(subId, n);
    scheduleFollowUp(bot, subId, n);
    // The three looks are over and an admin still has not got it, while
    // another has the card: that admin is told, once, so it is not lost in
    // silence (any admin can open the PDF from the store's audit list).
    if (n === 4 && !reachNote) {
      const everyone = cards.adminsExcept([sender]);
      const have = everyone.filter((id) => !(failed[id] && failed[id].card));
      const names = [];
      for (const id of Object.keys(failed)) names.push(await nameOf(id, bot));
      const line = `📎 ${store} · final PDF of ${byName}\n${names.join(', ')} could not be sent all of it. It is on record: open it from the store's audit list (📎 Show the PDF).`;
      for (const id of have.filter((a) => !failed[a])) {
        try { await navGuard.unwrap(bot).sendMessage(id, line); } catch (_) { /* nothing more */ }
      }
    }
  } else {
    _fanTries.delete(subId);
  }
  return toAdmins;
}

/* ───────────────────────────── taps ───────────────────────────── */

/** What a person reads when nothing is owed for the store. */
async function notOwedText(bot, state, settings) {
  const todayNo = dayNo(todayInLagos());
  const next = finalPdf.nextRequestDay(state, settings.everyDays, todayNo);
  const floor = next !== null && next > todayNo ? ` No new PDF is asked for this store before ${cards.dayMon(isoOf(next))}.` : '';
  if (state.settle && state.settle.result === R.SUBMITTED) {
    return `Already sent by ${await nameOf(state.settle.auditor, bot)} on ${cards.dayMon(finalPdf.rowDay(state.settle))}.${floor}`;
  }
  return `The PDF is not asked for now.${floor}`;
}

/** Who is asked, for a person who is not: one sentence. */
async function notYoursText(bot, state) {
  const who = state.asked ? await nameOf(state.asked, bot) : '';
  return who ? `The PDF is asked from ${who}.` : 'Only a person who counted this store can send the PDF.';
}

/** 📎 Attach the PDF. */
async function onAttach(bot, query, userId, tag, answer) {
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const tappedId = query.message && query.message.message_id;
  if (String(chatId) !== userId) { await answer('Open the bot in your own chat to send the PDF.', true); return; }
  if (!(await finalPdf.isOn())) { await answer('The final PDF step is switched off.', true); return; }
  const store = await finalPdf.storeByTag(tag, { includeRemoved: false });
  if (!store) { await answer('This store is not audited any more.', true); return; }

  let ctx;
  let settings;
  try {
    settings = await finalPdf.readSettings();
    ctx = await finalPdf.readStore(store);
    if (!ctx.state.owed) {
      // A person who may send it opens the request by this tap.
      const d = finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap });
      if (d.open && ((d.ask && d.ask === userId) || finalPdf.counted(userId, ctx.snap))) {
        const out = await finalPdf.ensureRequest(store, { by: userId });
        if (out.opened && out.ask !== userId) await announce(bot, out);
        ctx = await finalPdf.readStore(store);
      }
    }
  } catch (e) {
    logger.warn(`auditFinalPdf: Attach for ${store} could not read the records: ${e.message}`);
    await answer('The audit records could not be read just now. Try again in a moment.', true);
    return;
  }

  if (!ctx.state.owed) { await answer(await notOwedText(bot, ctx.state, settings), true); return; }
  if (!finalPdf.mayAttach(userId, ctx.state, ctx.snap)) { await answer(await notYoursText(bot, ctx.state), true); return; }
  await answer();
  // A request card the person tapped is their live card from now on.
  if (!(sessionStore.get(userId) && String(sessionStore.get(userId).flowMessageId) === String(tappedId))) {
    cards.rememberRequestCard(store, userId, tappedId);
  }
  await runExclusive(userLock(userId), () => openStep(bot, userId, store, ctx, { tappedId }));
}

/** ↩ Not now on a request card: answered from where the store stands. */
async function onNotNow(bot, query, userId, tag, answer) {
  const later = 'OK. You will be reminded on the next working morning.';
  let store = '';
  try { store = await finalPdf.storeByTag(tag, { includeRemoved: false }); } catch (_) { /* answered below */ }
  if (!store) {
    await answer('This store is not audited any more.', true);
    await setKeyboard(bot, query, { inline_keyboard: [] });
    return;
  }
  let ctx;
  let settings;
  try {
    settings = await finalPdf.readSettings();
    ctx = await finalPdf.readStore(store);
  } catch (_) { await answer(later); return; }
  if (ctx.state.owed && finalPdf.mayAttach(userId, ctx.state, ctx.snap)) { await answer(later); return; }
  await answer(ctx.state.owed ? await notYoursText(bot, ctx.state) : await notOwedText(bot, ctx.state, settings), true);
  // The card asks for nothing any more (or never asked this person): its buttons go.
  await setKeyboard(bot, query, { inline_keyboard: [] });
}

/** ↩ Not now / Cancel on the step's card. */
async function onLeaveStep(bot, query, userId, answer) {
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const res = await leaveStep(bot, userId, { chatId });
  await answer(res.say || undefined);
}

/** 🗑 Remove last. */
async function onRemoveLast(bot, userId, answer) {
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) { await answer('That step is already closed.'); return; }
  if (session._submitting) { await answer('The PDF is being sent.'); return; }
  if (session.fs.unclear) { await answer(UNCLEAR_LIST, true); return; }
  const gone = session.fs.files.pop();
  if (!session.fs.files.length) _unsent.delete(unsentKey(userId, session.fs.store));
  sessionStore.set(userId, session);
  await answer(gone ? `Removed ${gone.name}.` : undefined);
  await drawStep(bot, userId, {});
}

/** ✅ Submit. */
async function onSubmit(bot, query, userId, answer) {
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) { await answer('That step is closed. Tap 📎 Attach the PDF again.', true); return; }
  if (!session.fs.files.length) { await answer('Send the PDF first.'); return; }
  // The id of this submission is minted before the first write and kept, so
  // a second tap after an unclear answer can never record it twice.
  if (!session.fs.subId) session.fs.subId = stockTakesRepository.mintId(3);
  if (!beginSubmit(session, userId)) { await answer('Sending…'); return; }
  await answer('Sending…');
  const store = session.fs.store;
  const files = session.fs.files.slice();
  const subId = session.fs.subId;
  const mine = () => {
    const cur = sessionStore.get(userId);
    return stepOpen(cur) && cur.fs.subId === subId ? cur : null;
  };

  let out;
  try {
    out = await finalPdf.submit({ store, userId, files, subId });
  } catch (e) {
    logger.warn(`auditFinalPdf: the submission for ${store} by ${userId} failed: ${e.message}`);
    // Not known whether it was written: the sheet is looked at again by itself.
    if (e.unclear) scheduleFollowUp(bot, subId);
    const cur = mine();
    if (cur) {
      // Not known: the list is closed until a Submit ANSWERS (the first
      // write may be on record with the list as it is now). A later tap
      // that fails before it could look (the sheet is still flaky) knows
      // nothing about the first one: it never opens the list again.
      cur.fs.unclear = !!cur.fs.unclear || !!e.unclear;
      endSubmit(cur, userId);
      await drawStep(bot, userId, {
        note: cur.fs.unclear
          ? 'It is not known whether the PDF was recorded. Tap ✅ Submit again in a minute: nothing is recorded twice.'
          : 'The PDF was not recorded. Tap ✅ Submit again.',
        below: true,
      });
    }
    return;
  }

  const state = out.ctx.state;
  if (!out.ok) {
    let why;
    if (out.why === 'not_yours') why = await notYoursText(bot, state);
    else if (state.settle && state.settle.result === R.SUBMITTED) {
      why = `Already sent by ${await nameOf(state.settle.auditor, bot)} at ${cards.when(state.settle.audited_at)}.`;
    } else {
      why = 'The PDF is not asked for any more.';
    }
    if (mine()) await endStep(bot, userId, `📎 ${store} · final step\n${why}\nYour files were not recorded.`, 'cancelled');
    return;
  }

  // Recorded. A row that was already on the sheet (`repeated`) is read
  // afresh, so the admins are sent what is on the record.
  try {
    await completeSubmission(bot, out.row, out.repeated ? null : out.ctx);
  } catch (e) {
    logger.warn(`auditFinalPdf: submission ${subId} is on record but could not be sent on: ${e.message}`);
    scheduleFollowUp(bot, subId);
    if (mine()) {
      await endStep(bot, userId,
        `✅ Final submission recorded · ${store}\nThe admins will be sent it in a moment.`, 'completed', { sealed: true });
    }
  }
}

/** 📎 Show the PDF: the files of a submission, to an admin or to the person who sent them. */
async function onShow(bot, query, userId, subId, answer) {
  const chatId = query.message && query.message.chat && query.message.chat.id;
  if (String(chatId) !== userId) { await answer('Open the bot in your own chat to see the PDF.', true); return; }
  let row;
  try {
    row = (await stockTakesRepository.getAll()).find((r) => r.result === R.SUBMITTED && String(r.stocktake_id) === String(subId));
  } catch (_) { await answer('The audit records could not be read just now.', true); return; }
  if (!row) { await answer('That submission is not on record.', true); return; }
  if (!finalPdf.isEnvAdmin(userId) && String(row.auditor) !== userId) { await answer('Only admins and the sender can open it.', true); return; }
  const files = finalPdf.noteOf(row).files || [];
  if (!files.length) { await answer('No file is recorded with it.', true); return; }
  await answer();
  const byName = await nameOf(row.auditor, bot);
  for (let i = 0; i < files.length; i += 1) {
    const caption = `📎 ${row.warehouse} · ${byName} · ${cards.dayMon(finalPdf.rowDay(row))} · file ${i + 1} of ${files.length}`.slice(0, 1000);
    try { await bot.sendDocument(userId, files[i].id, { caption }); } catch (e) {
      logger.warn(`auditFinalPdf: file ${i + 1} of ${subId} could not be sent to ${userId}: ${e.message}`);
      try { await navGuard.unwrap(bot).sendMessage(userId, `⚠️ File ${i + 1} could not be sent.`); } catch (_) { /* nothing more */ }
    }
  }
}

/** Replace the keyboard of the tapped card. Never throws. */
async function setKeyboard(bot, query, keyboard) {
  try {
    await navGuard.unwrap(bot).editMessageReplyMarkup(keyboard, {
      chat_id: query.message.chat.id, message_id: query.message.message_id,
    });
  } catch (_) { /* a stale card */ }
}

/** Add one closing line to the tapped card and take its buttons off. Never throws. */
async function sealCard(bot, query, line) {
  const raw = navGuard.unwrap(bot);
  const text = query.message && typeof query.message.text === 'string' ? query.message.text : '';
  try {
    if (text) {
      await raw.editMessageText(`${text}\n\n${line}`, {
        chat_id: query.message.chat.id, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] },
      });
      return;
    }
  } catch (_) { /* fall through */ }
  await setKeyboard(bot, query, { inline_keyboard: [] });
  try { await raw.sendMessage(query.message.chat.id, line); } catch (_) { /* nothing more */ }
}

/**
 * Was this admin's tap finished before (in this process, or before a
 * restart)? null = the database cannot be asked just now: the tap is then
 * neither resumed (a worker must not be told twice) nor refused for good
 * (the admin taps again in a minute).
 * @returns {Promise<boolean|null>}
 */
async function tapDone(tapKey) {
  if (_doneTaps.has(tapKey)) return true;
  return require('../services/auditFinalPdfReminder').wasTold(`tap:${tapKey}`, { strict: true });
}

const TAP_UNCHECKED = 'It could not be checked just now. Tap again in a minute.';

/** This admin's tap is finished: remembered here and beyond a restart (not awaited). */
function noteTapDone(tapKey, store) {
  _doneTaps.add(tapKey);
  require('../services/auditFinalPdfReminder').markTold(`tap:${tapKey}`, { store: store || '' });
}

/** An admin asks for a new PDF with one reason. */
async function onReturn(bot, query, adminId, subId, code, answer) {
  const reason = cards.reasonOf(cards.RETURN_REASONS, code);
  if (!reason) { await answer('That button is out of date.', true); return; }
  let out;
  try { out = await finalPdf.sendBack({ subId, adminId, why: reason.code }); } catch (e) {
    logger.warn(`auditFinalPdf: a new PDF for ${subId} could not be asked: ${e.message}`);
    await answer(e.unclear
      ? 'It is not known whether it was saved. Tap the reason again in a minute: nothing is saved twice.'
      : 'It could not be saved just now. Try again in a moment.', true);
    return;
  }
  // This admin's own request is on the sheet, yet was never finished here
  // (its answer was lost): it is finished now, with the reason on record.
  const tapKey = `r:${subId}:${adminId}`;
  // Only while that send-back still asks: once a PDF, a closing or a newer
  // request followed it, a late tap must tell the worker nothing.
  const mineAgain = !out.ok && out.why === 'already' && !!out.current && out.by === String(adminId);
  const before = mineAgain ? await tapDone(tapKey) : true;
  if (before === null) { await answer(TAP_UNCHECKED, true); return; }
  const resumed = mineAgain && !before;
  if (!out.ok && !resumed) {
    const say = {
      not_admin: 'Only admins can ask for a new PDF.',
      gone: 'That submission is not on record.',
      own: 'This is your own submission: another admin must ask.',
      newer: 'A newer request or submission exists for this store.',
      already: `Already asked by ${out.by ? await nameOf(out.by, bot) : 'another admin'}.`,
    }[out.why] || 'Nothing was changed.';
    await answer(say, true);
    if (out.why === 'already' || out.why === 'newer' || out.why === 'gone') await setKeyboard(bot, query, { inline_keyboard: [] });
    return;
  }
  const used = resumed ? (cards.reasonOf(cards.RETURN_REASONS, out.code) || reason) : reason;
  noteTapDone(tapKey, out.store);
  await answer('Asked.');
  const adminName = await nameOf(adminId, bot);
  await sealCard(bot, query, `↩️ New PDF asked by ${adminName} · ${used.label}`);
  await cards.sendRequestCard(bot, out.submitter,
    cards.requestCard({ store: out.store, n: out.n, reason: { by: adminName, text: used.text } }), { store: out.store });
}

/** An admin closes a request without a PDF. */
async function onClose(bot, query, adminId, requestId, code, answer) {
  const reason = cards.reasonOf(cards.CLOSE_REASONS, code);
  if (!reason) { await answer('That button is out of date.', true); return; }
  let out;
  try { out = await finalPdf.close({ requestId, by: adminId, why: reason.code }); } catch (e) {
    logger.warn(`auditFinalPdf: request ${requestId} could not be closed: ${e.message}`);
    await answer(e.unclear
      ? 'It is not known whether it was saved. Tap the reason again in a minute: nothing is saved twice.'
      : 'It could not be saved just now. Try again in a moment.', true);
    return;
  }
  // This admin's own closing is on the sheet, yet was never finished here: it is finished now.
  const tapKey = `c:${requestId}:${adminId}`;
  // Only while that closing is still the store's last word.
  const mineAgain = !out.ok && out.why === 'settled' && !!out.current && out.closedBy === String(adminId);
  const before = mineAgain ? await tapDone(tapKey) : true;
  if (before === null) { await answer(TAP_UNCHECKED, true); return; }
  const resumed = mineAgain && !before;
  if (!out.ok && !resumed) {
    const say = {
      not_admin: 'Only admins can close it.',
      gone: 'That request is not on record.',
      settled: 'Nothing is owed for that request any more.',
    }[out.why] || 'Nothing was changed.';
    await answer(say, true);
    if (out.why !== 'not_admin') await setKeyboard(bot, query, { inline_keyboard: [] });
    return;
  }
  const used = resumed ? (cards.reasonOf(cards.CLOSE_REASONS, out.code) || reason) : reason;
  noteTapDone(tapKey, out.store);
  await answer('Closed.');
  const adminName = await nameOf(adminId, bot);
  await sealCard(bot, query, `✖ Closed without a PDF by ${adminName} · ${used.label}`);
  if (out.asked) {
    const text = `📎 ${out.store} · final step\nThe PDF is no longer asked (closed by ${adminName}: ${used.text}).`;
    const edited = await cards.settleRequestCard(bot, out.asked, out.store, text);
    if (!edited) { try { await navGuard.unwrap(bot).sendMessage(out.asked, text); } catch (_) { /* nothing more */ } }
  }
}

/**
 * A button of the step's card: only the step's NEWEST card answers. A card
 * of a step that is closed, or an older card of the open one, says so and
 * loses its buttons.
 * @returns {Promise<boolean>} true = the tap may act
 */
async function liveStepCard(bot, query, userId, verb, answer) {
  const session = sessionStore.get(userId);
  const tapped = query.message && query.message.message_id;
  if (!stepOpen(session)) {
    await answer(verb === 's' ? 'That step is closed. Tap 📎 Attach the PDF again.' : 'That step is already closed.', verb === 's');
    await setKeyboard(bot, query, { inline_keyboard: [] });
    return false;
  }
  const card = cardOf(session);
  if (tapped && card && String(card) !== String(tapped)) {
    await answer('That card is out of date. Use the card at the bottom.', true);
    await setKeyboard(bot, query, { inline_keyboard: [] });
    return false;
  }
  return true;
}

/**
 * Every `wai:fs:` tap. Called by the audit flow BEFORE its session guard.
 * @returns {Promise<boolean>} true (the tap is always answered here)
 */
async function handleCallback(bot, query) {
  const data = String(query.data || '');
  if (!data.startsWith(cards.CB)) return false;
  const userId = String(query.from.id);
  const parts = data.slice(cards.CB.length).split(':');
  const verb = parts[0];
  let answered = false;
  const answer = async (text, alert) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text, show_alert: !!alert } : undefined); } catch (_) { /* stale */ }
  };
  try {
    if (verb === 'a') await onAttach(bot, query, userId, parts[1], answer);
    else if (verb === 'n') await onNotNow(bot, query, userId, parts[1], answer);
    else if (verb === 's' || verb === 'd' || verb === 'x') {
      if (await liveStepCard(bot, query, userId, verb, answer)) {
        if (verb === 's') await onSubmit(bot, query, userId, answer);
        else if (verb === 'd') await onRemoveLast(bot, userId, answer);
        else await onLeaveStep(bot, query, userId, answer);
      }
    } else if (verb === 'v') await onShow(bot, query, userId, parts[1], answer);
    else if (verb === 'r' || verb === 'rb' || verb === 'rw') {
      if (!finalPdf.isEnvAdmin(userId)) await answer('Only admins can ask for a new PDF.', true);
      else if (verb === 'r') { await answer(); await setKeyboard(bot, query, cards.returnKeyboard(parts[1])); }
      else if (verb === 'rb') { await answer(); await setKeyboard(bot, query, cards.adminKeyboard(parts[1])); }
      else await onReturn(bot, query, userId, parts[1], parts[2], answer);
    } else if (verb === 'c' || verb === 'cb' || verb === 'cw') {
      if (!finalPdf.isEnvAdmin(userId)) await answer('Only admins can close it.', true);
      else if (verb === 'c') { await answer(); await setKeyboard(bot, query, cards.closeKeyboard(parts[1])); }
      else if (verb === 'cb') { await answer(); await setKeyboard(bot, query, cards.closeAsk(parts[1])); }
      else await onClose(bot, query, userId, parts[1], parts[2], answer);
    } else await answer('That button is out of date.');
  } catch (e) {
    logger.warn(`auditFinalPdf: tap ${data} by ${userId} failed: ${e.message}`);
    await answer('Something went wrong. Try again in a moment.', true);
  }
  await answer();
  return true;
}

function _reset() {
  _unsent.clear(); _fanned.clear(); _receipted.clear(); _settled.clear(); _fanTries.clear(); _doneTaps.clear();
  for (const t of _followUps.values()) clearTimeout(t);
  _followUps.clear();
  cards._reset();
}

module.exports = {
  STEP, SESSION_TYPE,
  handleCallback, handleFile, handleStepText, backToChecklist, redrawStep,
  afterCount, askInstead, announce, checklistPart, requestCardFor, owedFor, nameOf, completeSubmission,
  _internals: {
    stepOpen, isPdf, isScriptLine, drawStep, openStep, takeFile, leaveStep, completeSubmission, settleUnclear,
    setFollowUpMs: (ms) => { _followUpMs = ms; },
    pendingFollowUps: () => [..._followUps.keys()],
    _reset,
  },
};
