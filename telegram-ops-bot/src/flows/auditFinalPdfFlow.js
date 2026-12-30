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
 * each file. The standing request card is never a flow message.
 *
 * Callbacks, all `wai:fs:` and all served before the audit's session guard:
 *   a:<tag>            📎 Attach the PDF            (no session needed)
 *   n:<tag>            ↩ Not now on the request card (no session needed)
 *   s · d · x          ✅ Submit · 🗑 Remove last · ↩ Not now / ❌ Cancel (the step)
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
const finalPdf = require('../services/auditFinalPdf');
const cards = require('../services/auditFinalPdfCards');
const stockTakesRepository = require('../repositories/stockTakesRepository');

const SESSION_TYPE = 'wh_audit_flow';
const STEP = 'await_pdf';
const HOUR_MS = 60 * 60 * 1000;
const R = finalPdf.R;

const flow = () => require('./warehouseAuditFlow');
const userLock = (userId) => `audit-final-pdf-user:${userId}`;

/** userId|store → true while that person had files on an unsent list (memory only). */
const _unsent = new Map();
const unsentKey = (userId, store) => `${userId}|${finalPdf.storeKey(store)}`;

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
    if (out.ask) {
      return await cards.sendRequestCard(bot, out.ask,
        cards.requestCard({ store: out.store, n: out.n, askedDay }), { store: out.store });
    }
    await cards.tellAdmins(bot, cards.notSentCard({ store: out.store, requestId: out.row.stocktake_id, n: out.n }));
    return { sent: false, nobody: true };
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
    if (!finalPdf.decide({ settings, state: ctx.state, snap: ctx.snap }).open) return null;
    const out = await finalPdf.ensureRequest(warehouse, { by });
    if (out.opened) await announce(bot, out);
    return out;
  } catch (e) {
    logger.warn(`auditFinalPdf: the check after a count of ${warehouse} failed: ${e.message}`);
    return null;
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
async function checklistPart(bot, { warehouse, userId, chatId, list, done }) {
  try {
    if (!(await finalPdf.isOn())) return null;
    const settings = await finalPdf.readSettings();
    const { state, snap, counts } = await finalPdf.readStore(warehouse, { list });
    const uid = String(userId);
    const own = String(chatId) === uid;
    const attach = own
      ? { lines: ["📎 Final step: send the PDF of the store's pictures"], topRows: [[{ text: '📎 Attach the PDF', callback_data: `${cards.CB}a:${finalPdf.storeTag(warehouse)}` }]], rows: [] }
      : { lines: ['📎 Final step: send the PDF in your own chat with the bot'], topRows: [], rows: [] };

    if (state.owed) {
      if (finalPdf.mayAttach(uid, state, counts)) return attach;
      const who = state.asked ? await nameOf(state.asked, bot) : '';
      const since = cards.dayMon(finalPdf.rowDay(state.owedBy));
      return { lines: [`📎 Final PDF: waiting for ${who || 'an admin (nobody who counted can be asked)'}${since ? ` since ${since}` : ''}`], topRows: [], rows: [] };
    }

    const today = todayInLagos();
    const d = finalPdf.decide({ settings, state, snap, today });
    if (d.open) {
      if ((d.ask && d.ask === uid) || finalPdf.countedSince(uid, state, counts)) return attach;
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
  const card = cards.stepCard(session.fs, note);
  const old = session.flowMessageId;
  if (old && !below) {
    try {
      await raw.editMessageText(card.text, { chat_id: userId, message_id: old, reply_markup: card.keyboard });
      return;
    } catch (e) {
      if (isNotModified(e)) return;
      /* the message is gone: send a new one */
    }
  }
  const m = await raw.sendMessage(userId, card.text, { reply_markup: card.keyboard });
  const cur = sessionStore.get(userId);
  if (stepOpen(cur) && m && m.message_id) {
    cur.flowMessageId = m.message_id;
    sessionStore.set(userId, cur);
  }
  if (old && (!m || old !== m.message_id)) await cards.retire(raw, userId, old);
}

/**
 * Open the step for a store (the person may attach: checked by the caller).
 * @param {{tappedId?: number}} [opts] the message whose button was tapped
 */
async function openStep(bot, userId, store, ctx, { tappedId = null } = {}) {
  const prev = sessionStore.get(userId);
  const sameStore = (s) => finalPdf.storeKey(s) === finalPdf.storeKey(store);

  // The same step is open already: its card comes back to the bottom, its files are kept.
  if (stepOpen(prev) && sameStore(prev.fs.store)) {
    await drawStep(bot, userId, { below: true });
    return;
  }

  const fs = {
    store, n: ctx.snap.designs.length, from: ctx.snap.from, to: ctx.snap.to,
    files: [], subId: '', fromChecklist: false,
  };
  const lost = _unsent.get(unsentKey(userId, store))
    ? 'The files you sent before were not kept. Send the PDF again.' : '';
  _unsent.delete(unsentKey(userId, store));

  // Tapped on the checklist of this very store: the audit stays open and the
  // card becomes the step; ↩ Not now returns to the checklist.
  if (prev && prev.type === SESSION_TYPE && !stepOpen(prev) && tappedId
      && String(prev.flowMessageId) === String(tappedId) && sameStore(prev.warehouse)) {
    prev.step = STEP;
    prev.ttlMs = HOUR_MS;
    prev.fs = { ...fs, fromChecklist: true };
    delete prev.countDesign;
    delete prev.padDraft;
    sessionStore.set(userId, prev);
    await drawStep(bot, userId, { note: lost });
    return;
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
  await drawStep(bot, userId, { note: lost });
}

/** End the step and put a closing text on its card (no buttons). */
async function endStep(bot, userId, text, outcome) {
  const raw = navGuard.unwrap(bot);
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) return;
  _unsent.delete(unsentKey(userId, session.fs.store));
  const id = session.flowMessageId;
  sessionStore.clear(userId, outcome || 'cancelled');
  if (id) {
    try {
      await raw.editMessageText(text, { chat_id: userId, message_id: id, reply_markup: { inline_keyboard: [] } });
      return;
    } catch (e) { if (isNotModified(e)) return; }
  }
  try { await raw.sendMessage(userId, text); } catch (_) { /* nothing more to try */ }
}

/**
 * An audit button was tapped while the PDF step was open: the step closes
 * and the store's checklist is drawn. Called by the audit flow.
 */
async function backToChecklist(bot, query) {
  const userId = String(query.from.id);
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) return false;
  const had = (session.fs.files || []).length;
  try {
    await bot.answerCallbackQuery(query.id, {
      text: had ? 'The PDF step was closed. The files were not sent.' : 'The PDF step was closed.',
    });
  } catch (_) { /* stale */ }
  _unsent.delete(unsentKey(userId, session.fs.store));
  session.step = 'checklist';
  delete session.fs;
  delete session._submitting;
  sessionStore.set(userId, session);
  await flow()._internals.renderChecklist(bot, chatId, userId);
  return true;
}

/* ───────────────────────────── files ───────────────────────────── */

/** One message of the person, with the step open (inside their lock). */
async function takeFile(bot, userId, msg) {
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) return false;
  const fs = session.fs;
  let note = '';
  if (session._submitting) {
    note = 'The PDF is being sent. Wait a moment.';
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
  await drawStep(bot, userId, { note, below: true });
  return true;
}

/**
 * The stores for which a PDF is owed and this person may send it, from the
 * cached records. Throws when the records cannot be read.
 * @returns {Promise<Array<{store: string, state: object}>>}
 */
async function owedFor(userId) {
  const all = await stockTakesRepository.getAll();
  const stores = new Map();
  for (const r of all) {
    if (!stockTakesRepository.isPdfRow(r)) continue;
    const k = finalPdf.storeKey(r.warehouse);
    if (k && !stores.has(k)) stores.set(k, r.warehouse);
  }
  const out = [];
  for (const name of stores.values()) {
    const { counts, pdf } = finalPdf.splitStore(all, name);
    const state = finalPdf.pdfState(pdf);
    if (!state.owed || !finalPdf.mayAttach(userId, state, counts)) continue;
    const store = await finalPdf.storeNamed(name);
    if (store) out.push({ store, state });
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
    const session = sessionStore.get(userId);
    open = stepOpen(session);
    if (open) return await runExclusive(userLock(userId), () => takeFile(bot, userId, msg));

    if (!isPdf(msg.document)) return false;
    if (!(await finalPdf.isOn())) return false;
    let owed;
    try { owed = await owedFor(userId); } catch (_) { return false; }
    if (!owed.length) return false;

    // Another screen is open, or several stores wait: the request card(s); nothing is taken.
    if (session || owed.length > 1) {
      for (const o of owed) {
        await cards.sendRequestCard(bot, userId, await requestCardFor(bot, o.store, o.state), { store: o.store });
      }
      return true;
    }

    // Exactly one store and no screen open: the step opens with this file.
    const ctx = await finalPdf.readStore(owed[0].store);
    return await runExclusive(userLock(userId), async () => {
      await openStep(bot, userId, owed[0].store, ctx, {});
      return takeFile(bot, userId, msg);
    });
  } catch (e) {
    logger.warn(`auditFinalPdf: a file from ${userId} could not be handled: ${e.message}`);
    if (!open) return false;
    try { await navGuard.unwrap(bot).sendMessage(userId, '⚠️ That file could not be taken. Send it again.'); } catch (_) { /* nothing more */ }
    return true;
  }
}

/** Typed words while the step is open: the card comes back with one line. Called by the audit flow. */
async function handleStepText(bot, msg) {
  const userId = String(msg.from.id);
  if (!stepOpen(sessionStore.get(userId))) return false;
  try {
    await drawStep(bot, userId, { note: 'Typed words are not read here. Send the PDF as a file (📎 → File).', below: true });
  } catch (e) { logger.warn(`auditFinalPdf: the step card could not be drawn: ${e.message}`); }
  return true;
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
      if (d.open && ((d.ask && d.ask === userId) || finalPdf.countedSince(userId, ctx.state, ctx.counts))) {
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
  if (!finalPdf.mayAttach(userId, ctx.state, ctx.counts)) {
    const who = ctx.state.asked ? await nameOf(ctx.state.asked, bot) : '';
    await answer(who ? `The PDF is asked from ${who}.` : 'Only a person who counted this store can send the PDF.', true);
    return;
  }
  await answer();
  // A request card the person tapped is their live card from now on.
  if (!(sessionStore.get(userId) && String(sessionStore.get(userId).flowMessageId) === String(tappedId))) {
    cards.rememberRequestCard(store, userId, tappedId);
  }
  await runExclusive(userLock(userId), () => openStep(bot, userId, store, ctx, { tappedId }));
}

/** ↩ Not now / ❌ Cancel on the step's card. */
async function onLeaveStep(bot, query, userId, answer) {
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) { await answer('That step is already closed.'); return; }
  const had = (session.fs.files || []).length;
  await answer(had ? 'Closed. The files were not sent.' : undefined);
  _unsent.delete(unsentKey(userId, session.fs.store));
  if (session.fs.fromChecklist) {
    session.step = 'checklist';
    delete session.fs;
    delete session._submitting;
    sessionStore.set(userId, session);
    await flow()._internals.renderChecklist(bot, chatId, userId);
    return;
  }
  const id = session.flowMessageId;
  sessionStore.clear(userId, 'cancelled');
  await cards.retire(navGuard.unwrap(bot), userId, id);
}

/** 🗑 Remove last. */
async function onRemoveLast(bot, userId, answer) {
  const session = sessionStore.get(userId);
  if (!stepOpen(session)) { await answer('That step is already closed.'); return; }
  if (session._submitting) { await answer('The PDF is being sent.'); return; }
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
  if (!beginSubmit(session, userId)) { await answer('Sending…'); return; }
  await answer('Sending…');
  const fs = session.fs;
  if (!fs.subId) {
    fs.subId = stockTakesRepository.mintId(3);
    sessionStore.set(userId, session);
  }
  const store = fs.store;
  const files = fs.files.slice();
  const subId = fs.subId;
  const mine = () => {
    const cur = sessionStore.get(userId);
    return stepOpen(cur) && cur.fs.subId === subId ? cur : null;
  };

  let out;
  try {
    out = await finalPdf.submit({ store, userId, files, subId });
  } catch (e) {
    logger.warn(`auditFinalPdf: the submission for ${store} by ${userId} failed: ${e.message}`);
    const cur = mine();
    if (cur) {
      endSubmit(cur, userId);
      await drawStep(bot, userId, {
        note: e.unclear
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
    if (out.why === 'not_yours') {
      const who = state.asked ? await nameOf(state.asked, bot) : '';
      why = who ? `The PDF is asked from ${who}.` : 'Only a person who counted this store can send the PDF.';
    } else if (state.settle && state.settle.result === R.SUBMITTED) {
      why = `Already sent by ${await nameOf(state.settle.auditor, bot)} at ${cards.when(state.settle.audited_at)}.`;
    } else {
      why = 'The PDF is not asked for any more.';
    }
    if (mine()) await endStep(bot, userId, `📎 ${store} · final step\n${why}\nYour files were not recorded.`, 'cancelled');
    return;
  }

  // Recorded. Every admin but the sender gets the PDF and the card.
  const row = out.row;
  const designs = out.ctx.snap.designs;
  const byName = await nameOf(userId, bot);
  const names = {};
  for (const d of designs) {
    const id = d.row ? String(d.row.auditor || '') : '';
    if (id && !(id in names)) names[id] = await nameOf(id, bot);
  }
  let location = '';
  try { location = await flow()._internals.locationOf(store); } catch (_) { /* optional */ }
  const card = cards.adminCard({
    store, location, byName, at: row.audited_at, fileCount: files.length, designs,
    askedDay: finalPdf.rowDay(state.request), names, subId: String(row.stocktake_id),
  });
  const sent = await cards.fanOut(bot, { store, byName, files, card, except: [userId] });
  const note = sent.asked && !sent.reached
    ? 'No admin could be reached just now. It is on record, and an admin can open it from the store\'s audit list.'
    : '';
  const text = cards.sentCard({ store, n: designs.length, files, at: row.audited_at, note });
  if (mine()) await endStep(bot, userId, text, 'completed');
  else { try { await navGuard.unwrap(bot).sendMessage(userId, text); } catch (_) { /* nothing more */ } }

  // The standing request cards of this store are settled: the sender's own, and the asked person's.
  const done = `📎 ${store} · final step\n✅ Sent by ${byName} · ${cards.when(row.audited_at)}`;
  await cards.settleRequestCard(bot, userId, store, done);
  if (state.asked && state.asked !== userId) await cards.settleRequestCard(bot, state.asked, store, done);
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

/** An admin asks for a new PDF with one reason. */
async function onReturn(bot, query, adminId, subId, code, answer) {
  const reason = cards.reasonOf(cards.RETURN_REASONS, code);
  if (!reason) { await answer('That button is out of date.', true); return; }
  let out;
  try { out = await finalPdf.sendBack({ subId, adminId, why: reason.code }); } catch (e) {
    logger.warn(`auditFinalPdf: a new PDF for ${subId} could not be asked: ${e.message}`);
    await answer(e.unclear
      ? 'It is not known whether it was saved. Open the store\'s audit list before you ask again.'
      : 'It could not be saved just now. Try again in a moment.', true);
    return;
  }
  if (!out.ok) {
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
  await answer('Asked.');
  const adminName = await nameOf(adminId, bot);
  await sealCard(bot, query, `↩️ New PDF asked by ${adminName} · ${reason.label}`);
  await cards.sendRequestCard(bot, out.submitter,
    cards.requestCard({ store: out.store, n: out.n, reason: { by: adminName, text: reason.text } }), { store: out.store });
}

/** An admin closes a request without a PDF. */
async function onClose(bot, query, adminId, requestId, code, answer) {
  const reason = cards.reasonOf(cards.CLOSE_REASONS, code);
  if (!reason) { await answer('That button is out of date.', true); return; }
  let out;
  try { out = await finalPdf.close({ requestId, by: adminId, why: reason.code }); } catch (e) {
    logger.warn(`auditFinalPdf: request ${requestId} could not be closed: ${e.message}`);
    await answer(e.unclear
      ? 'It is not known whether it was saved. Open the store\'s audit list before you close it again.'
      : 'It could not be saved just now. Try again in a moment.', true);
    return;
  }
  if (!out.ok) {
    const say = {
      not_admin: 'Only admins can close it.',
      gone: 'That request is not on record.',
      settled: 'Nothing is owed for that request any more.',
    }[out.why] || 'Nothing was changed.';
    await answer(say, true);
    if (out.why !== 'not_admin') await setKeyboard(bot, query, { inline_keyboard: [] });
    return;
  }
  await answer('Closed.');
  const adminName = await nameOf(adminId, bot);
  await sealCard(bot, query, `✖ Closed without a PDF by ${adminName} · ${reason.label}`);
  if (out.asked) {
    const text = `📎 ${out.store} · final step\nThe PDF is no longer asked (closed by ${adminName}: ${reason.text}).`;
    const edited = await cards.settleRequestCard(bot, out.asked, out.store, text);
    if (!edited) { try { await navGuard.unwrap(bot).sendMessage(out.asked, text); } catch (_) { /* nothing more */ } }
  }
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
    else if (verb === 'n') await answer('OK. You will be reminded on the next working morning.');
    else if (verb === 's') await onSubmit(bot, query, userId, answer);
    else if (verb === 'd') await onRemoveLast(bot, userId, answer);
    else if (verb === 'x') await onLeaveStep(bot, query, userId, answer);
    else if (verb === 'v') await onShow(bot, query, userId, parts[1], answer);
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

function _reset() { _unsent.clear(); cards._reset(); }

module.exports = {
  STEP, SESSION_TYPE,
  handleCallback, handleFile, handleStepText, backToChecklist,
  afterCount, announce, checklistPart, requestCardFor, owedFor, nameOf,
  _internals: { stepOpen, isPdf, drawStep, openStep, takeFile, _reset },
};
