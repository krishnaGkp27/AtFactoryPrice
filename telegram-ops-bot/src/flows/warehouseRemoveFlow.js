'use strict';

/**
 * src/flows/warehouseRemoveFlow.js — WH-R1 ➖ REMOVE WAREHOUSE / ↩️ RESTORE
 * (owner, 20-Dec-2026: "make an option to remove warehouse, making sure that
 * removing warehouse will not have any impact on the goods").
 *
 * The door of specs/WH-R1_REMOVE_WAREHOUSE.md §3. It raises ONE request
 * (`remove_warehouse` { name, key, reason, reasonCode, facts } or
 * `restore_warehouse` { name, key }) through approvalGate.raise; a second
 * admin approves it and the executor writes the Settings mark. Nothing is
 * written here.
 *
 * Rules kept here:
 *   - admins only: an id in Railway ADMIN_IDS (a Users-sheet admin is refused
 *     like anyone else), in their own private chat; every tap re-checks;
 *   - every tap, in this order: admin → private chat → the session is theirs
 *     and alive → the tapped card is the newest one → the index still names
 *     the same place; the callback is answered exactly once;
 *   - one thing at a time per person (inTurn); one open request per NAME,
 *     remove or restore (the last check and the raise run under one lock
 *     per name);
 *   - a failed read is never "nothing there": it draws a card with 🔄 Try again;
 *   - every text is PLAIN (no parse mode) and comes from
 *     services/warehouseRemovalCards; every screen carries its own way out.
 *
 * Callbacks `whr:` (all far below 64 bytes): start · rs · pg:<n> · rpg:<n> ·
 * p:<i> · rp:<i> · why:<m|c|d> · send · rsend · back · retry · cancel · noop.
 */

const config = require('../config');
const sessionStore = require('../utils/sessionStore');
const mutex = require('../utils/asyncMutex');
const logger = require('../utils/logger');
const { makeRenderer, chunk } = require('../utils/flowKit');
const { paginate, navRow } = require('../utils/listPager');
const menuNav = require('../utils/menuNav');
const cards = require('../services/warehouseRemovalCards');

const SESSION_TYPE = 'wh_remove_flow';
const NS = 'whr';
const PAGE = 8;

const ADMIN_ONLY = 'Admin only.';
const PRIVATE_ONLY = '➖ Remove Warehouse opens in your private chat with the bot.';
const EXPIRED = 'This screen has expired. Open ➖ Remove Warehouse again.';
const OLDER = 'That card is an older one. Use the card at the bottom.';
const EARLIER = 'That chip belongs to an earlier list. Pick again.';
const SENDING = 'Already sending…';
const CANCELLED = '❌ Cancelled. Nothing was changed.';
const WITHDRAW_WHERE = 'Look in 🛂 Approvals → 🏭 Warehouse & labels; if it is waiting, another admin can reject it there.';
/** A card the door was closed on (receipt, cancelled) keeps its buttons this long. */
const CLOSED_MS = 10 * 60 * 1000;

const render = makeRenderer({ parseMode: null });
const reg = () => require('../services/warehouseRegistry');
const removal = () => require('../services/warehouseRemoval');

/** An id in Railway ADMIN_IDS: the rule of the tile, the door and the executor. */
const isEnvAdmin = (id) => (config.access.adminIds || []).map((x) => String(x).trim()).includes(String(id));
const otherAdmins = (id) => (config.access.adminIds || []).map((x) => String(x).trim()).filter((x) => x && x !== String(id));
const inTurn = (id, fn) => mutex.runExclusive(`${NS}:${id}`, fn);
const nameLock = (key, fn) => mutex.runExclusive(`whr-name:${key}`, fn);

/** userId → { messageId, text, at }: the card a session ended on. A late tap there is answered, never stripped. */
const closedOn = new Map();

const FOOTER = () => menuNav.hubAndMenuFooterRow('warehouses', 'Warehouses');
const MENU = { text: '🏠 Menu', callback_data: 'act:__back__' };
const BACK = { text: '⬅ Back', callback_data: `${NS}:back` };
const CANCEL = { text: '❌ Cancel', callback_data: `${NS}:cancel` };

/* ── session ───────────────────────────────────────────────────────── */

function mine(id) {
  const s = sessionStore.get(String(id));
  return s && s.type === SESSION_TYPE ? s : null;
}

function save(id, s) { sessionStore.set(String(id), s); }

/** Draw on the session's card (else a new message, which becomes its card). */
async function draw(bot, chatId, id, s, text, rows) {
  save(id, s);
  const mid = await render(bot, chatId, String(id), text, rows);
  if (mid) s.flowMessageId = mid;
  save(id, s);
  return mid;
}

/** Draw the closing card, then end the session; a late tap on that card is answered. */
async function closeOn(bot, chatId, id, s, text, rows, note) {
  const mid = await draw(bot, chatId, id, s, text, rows);
  sessionStore.clear(String(id), 'completed');
  if (mid) closedOn.set(String(id), { messageId: mid, text: note, at: Date.now() });
}

function newSession(chatId, messageId, mode) {
  return {
    type: SESSION_TYPE, chatId: String(chatId), flowMessageId: messageId || null,
    mode, step: mode === 'restore' ? 'restore_pick' : 'pick', page: 0, rpage: 0,
    groups: [], removed: [], target: null, verdict: null, reasonKey: null, requestId: null,
    attempted: false, sentReasonKey: null, adminsTold: false, _submitting: false, failedStep: null, startedAt: new Date().toISOString(),
  };
}

async function stripButtons(bot, chatId, messageId) {
  if (!messageId) return;
  try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); } catch (_) { /* gone or unchanged */ }
}

/** An error that names the sheet whose read failed. */
async function reading(sheet, fn) {
  try { return await fn(); } catch (e) { const err = new Error(`${sheet}: ${(e && e.message) || 'read failed'}`); err.sheet = sheet; throw err; }
}
const sheetOf = (e) => (e && e.sheet) || 'Settings';

function ageText(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const h = Math.floor((now - t) / 3600e3);
  if (h < 1) return 'under an hour ago';
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/* ── reads ─────────────────────────────────────────────────────────── */

/** The places to offer (strict: a failed read throws, naming the sheet) and the removed names. */
async function readPlaces() {
  const rows = await reading('Inventory', () => require('../repositories/inventoryRepository').getAll(true));
  const settings = await reading('Settings', () => require('../repositories/settingsRepository').getAllStrict());
  let locationNames = [];
  try { locationNames = (await require('../services/locationService').allPlaces()).map((p) => p.name); } catch (_) { /* supplementary */ }
  const removed = await readRemoved();
  const keys = new Set(removed.map((r) => r.key));
  const groups = cards.groupPlaces({ rows, settings, locationNames }).filter((g) => !keys.has(g.key));
  return { groups, removed };
}

/** The removed names as the mark holds them, A–Z (strict). */
async function readRemoved() {
  const removed = await reading('Settings', () => reg().entries('strict'));
  const az = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name, 'en');
  return [...removed].sort(az);
}

async function readState() {
  const removedSet = await reading('Settings', () => reg().removedSet('strict'));
  const pending = await reading('ApprovalQueue', () => require('../repositories/approvalQueueRepository').getAllPending());
  return { removedSet, pending };
}

/* ── screens ───────────────────────────────────────────────────────── */

async function showFailed(bot, chatId, id, s, failed, failedStep) {
  s.step = 'failed';
  s.failedStep = failedStep;
  s._submitting = false;
  await draw(bot, chatId, id, s, cards.failedText({ mode: s.mode, failed }),
    [[{ text: '🔄 Try again', callback_data: `${NS}:retry` }], FOOTER()]);
}

async function showPick(bot, chatId, id, s) {
  s.mode = 'remove';
  let data;
  try { data = await readPlaces(); } catch (e) { return showFailed(bot, chatId, id, s, [sheetOf(e)], 'pick'); }
  s.groups = data.groups.map(({ key, name, spellings }) => ({ key, name, spellings }));
  s.removed = data.removed.map(({ key, name }) => ({ key, name }));
  Object.assign(s, { step: 'pick', target: null, verdict: null, reasonKey: null, requestId: null, attempted: false, sentReasonKey: null, adminsTold: false, failedStep: null });
  const pg = paginate(data.groups, s.page, PAGE);
  s.page = pg.page;
  const rows = chunk(pg.items.map((g, i) => ({ text: cards.chipLabel(g), callback_data: `${NS}:p:${pg.start + i}` })), 2);
  const nav = navRow(pg, (n) => `${NS}:pg:${n}`);
  if (nav.length) rows.push(nav);
  if (data.removed.length) rows.push([{ text: `↩️ Restore a removed warehouse (${data.removed.length})`, callback_data: `${NS}:rs` }]);
  rows.push(FOOTER());
  await draw(bot, chatId, id, s, cards.pickText({ pg, empty: !data.groups.length }), rows);
}

async function showRestoreList(bot, chatId, id, s) {
  s.mode = 'restore';
  let removed;
  try { removed = await readRemoved(); } catch (e) { return showFailed(bot, chatId, id, s, [sheetOf(e)], 'restore_pick'); }
  s.removed = removed.map(({ key, name }) => ({ key, name }));
  Object.assign(s, { step: 'restore_pick', target: null, verdict: null, reasonKey: null, requestId: null, attempted: false, sentReasonKey: null, adminsTold: false, failedStep: null });
  const pg = paginate(s.removed, s.rpage, PAGE);
  s.rpage = pg.page;
  const rows = chunk(pg.items.map((r, i) => ({ text: r.name, callback_data: `${NS}:rp:${pg.start + i}` })), 2);
  const nav = navRow(pg, (n) => `${NS}:rpg:${n}`);
  if (nav.length) rows.push(nav);
  rows.push([{ text: '➖ Remove a warehouse', callback_data: `${NS}:start` }]);
  rows.push(FOOTER());
  await draw(bot, chatId, id, s, cards.restoreText({ pg, empty: !s.removed.length }), rows);
}

async function showGone(bot, chatId, id, s, { missing = false } = {}) {
  s.step = 'gone';
  await draw(bot, chatId, id, s, cards.goneText({ mode: s.mode, name: s.target.name, missing }), [[BACK, MENU]]);
}

async function showWaiting(bot, chatId, id, s, open) {
  s.step = 'waiting';
  s._submitting = false;
  let askerName;
  try { askerName = await require('../services/approvalCards').resolveUserLabel(open.user, bot); } catch (_) { askerName = String(open.user || ''); }
  const own = String(open.user) === String(id);
  const decide = own
    ? require('../services/approvalGate').receiptRow(open.requestId)
    : [{ text: '✅ Approve', callback_data: `approve:${open.requestId}` }, { text: '❌ Reject', callback_data: `reject:${open.requestId}` }];
  await draw(bot, chatId, id, s, cards.waitingText({ name: s.target.name, open, askerName, age: ageText(open.createdAt) }), [decide, [BACK, MENU]]);
}

function checkKeyboard(id, s) {
  if (!otherAdmins(id).length) return [[BACK, CANCEL]];
  if (s.step === 'send') return [[{ text: '✅ Send for approval', callback_data: `${NS}:send` }], [BACK, CANCEL]];
  return [Object.entries(cards.REASONS).map(([k, r]) => ({ text: r.label, callback_data: `${NS}:why:${k}` })), [BACK, CANCEL]];
}

/** WH-R1: a Send that may have written its row before it failed. */
const unknownLine = (why) => `⚠️ It is not known whether it was sent (${why}). Tap ✅ Send for approval again: it will not be sent twice.`;

async function showCheck(bot, chatId, id, s, { sendError, unsure } = {}) {
  const reason = s.step === 'send' && s.reasonKey ? cards.REASONS[s.reasonKey] : null;
  let text = cards.checkText(s.target.name, s.verdict, {
    reasonLabel: reason ? reason.label : undefined, soleAdmin: !otherAdmins(id).length, sendError,
  });
  if (unsure && reason) {
    // The line sits where checkText puts its own send error: above the Reason line.
    const lines = text.split('\n');
    const at = lines.lastIndexOf(`Reason: ${reason.label}`);
    if (at >= 0) { lines.splice(at, 0, unsure); text = lines.join('\n'); }
  }
  await draw(bot, chatId, id, s, text, checkKeyboard(id, s));
}

async function showRefused(bot, chatId, id, s) {
  s.step = 'refused';
  s._submitting = false;
  await draw(bot, chatId, id, s, cards.refusedText(s.target.name, s.verdict), [[BACK, MENU]]);
}

/** The removal's checks for the session's target (fresh, strict); draws what they decide. */
async function runCheck(bot, chatId, id, s) {
  const g = s.target;
  let data; let st;
  try { data = await readPlaces(); st = await readState(); } catch (e) { return showFailed(bot, chatId, id, s, [sheetOf(e)], 'target'); }
  if (reg().isIn(st.removedSet, g.name)) return showGone(bot, chatId, id, s);
  if (!data.groups.some((x) => x.key === g.key)) return showGone(bot, chatId, id, s, { missing: true });
  const open = removal().openFor(g.key, st.pending);
  if (open) return showWaiting(bot, chatId, id, s, open);
  const v = await removal().judge(g.name);
  if (v.unreadable) return showFailed(bot, chatId, id, s, v.failed, 'target');
  s.verdict = v;
  if (v.blocked) return showRefused(bot, chatId, id, s);
  s.step = s.reasonKey ? 'send' : 'check';
  return showCheck(bot, chatId, id, s);
}

/** The restore's checks for the session's target. */
async function runRestoreCheck(bot, chatId, id, s) {
  const r = s.target;
  let st;
  try { st = await readState(); } catch (e) { return showFailed(bot, chatId, id, s, [sheetOf(e)], 'restore_target'); }
  if (!reg().isIn(st.removedSet, r.name)) return showGone(bot, chatId, id, s);
  const open = removal().openFor(r.key, st.pending);
  if (open) return showWaiting(bot, chatId, id, s, open);
  s.step = 'restore_check';
  if (!s.requestId) s.requestId = require('../utils/idGenerator').requestId();
  const sole = !otherAdmins(id).length;
  const rows = sole ? [[BACK, CANCEL]] : [[{ text: '✅ Send for approval', callback_data: `${NS}:rsend` }], [BACK, CANCEL]];
  await draw(bot, chatId, id, s, cards.restoreCheckText(r.name, { soleAdmin: sole }), rows);
}

/* ── the raise ─────────────────────────────────────────────────────── */

/**
 * Raise the request (both modes). The last check and the raise run under
 * the name's lock, so a remove and a restore of one name (or two removes)
 * sent together raise one request. Returns true when the session ended.
 */
async function raise(bot, chatId, id, s) {
  const restoring = s.mode === 'restore';
  const t = s.target;
  return nameLock(t.key, async () => {
    let st;
    try { st = await readState(); } catch (e) { await showFailed(bot, chatId, id, s, [sheetOf(e)], restoring ? 'restore_target' : 'target'); return false; }
    const open = removal().openFor(t.key, st.pending, { exclude: s.requestId });
    if (open) { await showWaiting(bot, chatId, id, s, open); return false; }
    const isRemoved = reg().isIn(st.removedSet, t.name);
    if (restoring !== isRemoved) { s._submitting = false; await showGone(bot, chatId, id, s); return false; }
    let aj;
    if (restoring) aj = { action: 'restore_warehouse', name: t.name, key: t.key };
    else {
      const v = await removal().judge(t.name, { exceptRequestId: s.requestId });
      if (v.unreadable) { await showFailed(bot, chatId, id, s, v.failed, 'target'); return false; }
      s.verdict = v;
      if (v.blocked) { await showRefused(bot, chatId, id, s); return false; }
      const reason = cards.REASONS[s.reasonKey];
      aj = { action: 'remove_warehouse', name: t.name, key: t.key, reason: reason.label, reasonCode: reason.code, facts: { ...v.facts } };
    }
    s.attempted = true;
    s.sentReasonKey = restoring ? null : s.reasonKey;
    save(id, s);
    const risk = await require('../risk/evaluate').evaluate({ action: aj.action, userId: id });
    const gate = require('../services/approvalGate');
    const raised = await gate.raise({
      requestId: s.requestId, userId: id, actionJSON: aj, bot,
      riskReason: risk.reason || 'dual_admin_required',
      auditMeta: { name: aj.name, key: aj.key, ...(aj.reasonCode ? { reasonCode: aj.reasonCode } : {}) },
    });
    if (!raised.ok) {
      const tw = raised.twin || {};
      await showWaiting(bot, chatId, id, s, { requestId: tw.requestId, action: aj.action, user: tw.raisedBy, createdAt: tw.createdAt });
      return false;
    }
    const approvalCards = require('../services/approvalCards');
    let reached = null;
    const status = String((raised.existing && raised.existing.status) || 'pending').trim().toLowerCase();
    if (!raised.created && status !== 'pending') {
      // WH-R1: an earlier Send of this request landed and was decided since:
      // the card says so (never "sent for approval"), and nobody is told.
      const was = raised.actionJSON || aj;
      const ref = approvalCards.shortRequestRef(raised.requestId);
      await closeOn(bot, chatId, id, s,
        cards.decidedText({ mode: restoring ? 'restore' : 'remove', name: was.name || t.name, reasonLabel: was.reason, ref, status }),
        [menuNav.backToMenuRow()], `${ref} is ${status}.`);
      return true;
    }
    // WH-R1: a retry that finds this session's OWN waiting row (an earlier
    // Send wrote it, then its answer was lost) tells the other admins once,
    // exactly as a first send would; s.adminsTold keeps it to once.
    const ownRetry = !raised.created && !s.adminsTold && String(raised.requestId) === String(s.requestId);
    const notify = raised.created || ownRetry;
    if (notify) {
      const who = await approvalCards.resolveUserLabel(id, bot);
      const card = await approvalCards.buildCardFromActionJSON(raised.actionJSON);
      s.adminsTold = true; // before the send: a send that fails half way is never repeated
      save(id, s);
      const res = await require('../events/approvalEvents').notifyAdminsApprovalRequest(bot, raised.requestId, who, card, risk.reason, id);
      reached = (res && res.sent) || 0;
    }
    const stored = raised.actionJSON || aj;
    const ref = approvalCards.shortRequestRef(raised.requestId);
    await closeOn(bot, chatId, id, s,
      cards.receiptText({ mode: restoring ? 'restore' : 'remove', name: stored.name || t.name, reasonLabel: stored.reason, ref, duplicate: !notify, reached }),
      [gate.receiptRow(raised.requestId), [MENU]], `Already sent for approval (${ref}).`);
    logger.info(`warehouseRemoveFlow: ${aj.action} ${aj.key} request=${raised.requestId} by=${id} created=${raised.created}`);
    return true;
  });
}

async function onSend(bot, chatId, id, s, answer) {
  const restoring = s.mode === 'restore';
  const ready = restoring
    ? s.step === 'restore_check' && s.target && s.requestId
    : s.step === 'send' && s.target && s.reasonKey && s.requestId && s.verdict;
  if (!ready) { await answer(OLDER); return; }
  if (s._submitting) { await answer(SENDING); return; }
  if (!otherAdmins(id).length) { await answer(cards.SOLE_ADMIN, true); return; }
  await answer();
  s._submitting = true;
  save(id, s);
  try {
    await raise(bot, chatId, id, s);
  } catch (e) {
    logger.warn(`warehouseRemoveFlow: send failed for ${id}: ${e.message}`);
    s._submitting = false;
    // WH-R1: once the raise was attempted the row may be written, so the card
    // never says "Nothing was sent"; the retry reuses the id (never twice).
    const unsure = s.attempted ? unknownLine(e.message) : null;
    if (restoring) {
      const sole = !otherAdmins(id).length;
      await draw(bot, chatId, id, s, `${cards.restoreCheckText(s.target.name, { soleAdmin: sole })}\n${unsure || `⚠️ Could not send: ${e.message}. Nothing was sent. Tap ✅ Send for approval again.`}`,
        [[{ text: '✅ Send for approval', callback_data: `${NS}:rsend` }], [BACK, CANCEL]]);
    } else if (unsure) {
      await showCheck(bot, chatId, id, s, { unsure });
    } else {
      await showCheck(bot, chatId, id, s, { sendError: e.message });
    }
  }
}

/**
 * WH-R1: ❌ Cancel after a Send was tried. Its row may be written, so the
 * card never says "Nothing was changed" while a request of this session
 * waits: it names the request and says who can withdraw it (the asker
 * cannot reject their own request).
 */
async function cancelAfterSend(bot, chatId, id, s) {
  const ref = require('../services/approvalCards').shortRequestRef(s.requestId);
  let row;
  try { row = await require('../repositories/approvalQueueRepository').getByRequestId(s.requestId); } catch (e) {
    await closeOn(bot, chatId, id, s, `❌ Cancelled here. It is not known whether the request was sent (${(e && e.message) || 'read failed'}).\n${WITHDRAW_WHERE}`,
      [menuNav.backToMenuRow()], 'Cancelled here. Look in 🛂 Approvals.');
    return;
  }
  if (!row) { await closeOn(bot, chatId, id, s, CANCELLED, [menuNav.backToMenuRow()], 'Cancelled. Nothing was changed.'); return; }
  const status = String(row.status || 'pending').toLowerCase();
  if (status === 'pending') {
    await closeOn(bot, chatId, id, s, `❌ Cancelled here, but the request ${ref} was already sent and is waiting for approval.\nTo withdraw it, ask another admin to reject it in 🛂 Approvals → 🏭 Warehouse & labels.`,
      [require('../services/approvalGate').receiptRow(s.requestId), [MENU]], `Cancelled here. ${ref} is waiting.`);
    return;
  }
  await closeOn(bot, chatId, id, s, `❌ Cancelled here. The request ${ref} was already sent and is ${status}.`,
    [menuNav.backToMenuRow()], `Cancelled here. ${ref} is ${status}.`);
}

/* ── entry ─────────────────────────────────────────────────────────── */

/**
 * Open the door (the tile `act:remove_warehouse`, or `whr:start` / `whr:rs`).
 * @param {'remove'|'restore'} [mode]
 */
async function start(bot, chatId, userId, messageId, mode = 'remove') {
  const id = String(userId);
  if (!isEnvAdmin(id)) { await bot.sendMessage(chatId, ADMIN_ONLY); return; }
  if (String(chatId) !== id) { await bot.sendMessage(chatId, PRIVATE_ONLY); return; }
  await inTurn(id, () => open(bot, chatId, id, messageId, mode));
}

async function open(bot, chatId, id, messageId, mode) {
  const old = mine(id);
  if (old && old.flowMessageId && Number(old.flowMessageId) !== Number(messageId)) await stripButtons(bot, chatId, old.flowMessageId);
  closedOn.delete(id);
  const s = newSession(chatId, messageId, mode);
  save(id, s);
  if (mode === 'restore') await showRestoreList(bot, chatId, id, s);
  else await showPick(bot, chatId, id, s);
}

/* ── taps ──────────────────────────────────────────────────────────── */

async function handleCallback(bot, query) {
  const data = String((query && query.data) || '');
  if (!data.startsWith(`${NS}:`)) return false;
  const op = data.slice(NS.length + 1);
  const id = String(query.from && query.from.id);
  const chatId = query.message && query.message.chat && query.message.chat.id;
  const tapped = query.message && query.message.message_id;
  let answered = false;
  const answer = async (text, alert = false) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text, ...(alert ? { show_alert: true } : {}) } : undefined); } catch (_) { /* stale */ }
  };
  try {
    // 1. an admin of the Railway list; 2. their own private chat.
    if (!isEnvAdmin(id)) { await answer(ADMIN_ONLY, true); return true; }
    if (String(chatId) !== id) { await answer(PRIVATE_ONLY, true); return true; }
    if (op === 'noop') { await answer(); return true; }
    await inTurn(id, async () => {
      // 3. entry verbs need no session.
      if (op === 'start' || op === 'rs') { await answer(); await open(bot, chatId, id, tapped, op === 'rs' ? 'restore' : 'remove'); return; }
      const s = mine(id);
      if (!s) {
        const closed = closedOn.get(id);
        if (closed && Number(closed.messageId) === Number(tapped) && Date.now() - closed.at < CLOSED_MS) { await answer(closed.text); return; }
        await answer(EXPIRED);
        await stripButtons(bot, chatId, tapped);
        return;
      }
      // 4. only the newest card answers.
      if (!s.flowMessageId || Number(tapped) !== Number(s.flowMessageId)) { await answer(OLDER); await stripButtons(bot, chatId, tapped); return; }
      await dispatch(bot, chatId, id, s, op, answer);
    });
  } catch (e) {
    logger.error(`warehouseRemoveFlow: ${data} by ${id} failed: ${e.message}`);
  } finally {
    await answer();
  }
  return true;
}

async function dispatch(bot, chatId, id, s, op, answer) {
  const [verb, argIn] = op.split(':');
  let arg = argIn;
  const n = Number(arg);
  if (verb === 'cancel') {
    await answer();
    if (s.attempted && s.requestId) { await cancelAfterSend(bot, chatId, id, s); return; }
    await closeOn(bot, chatId, id, s, CANCELLED, [menuNav.backToMenuRow()], 'Cancelled. Nothing was changed.');
    return;
  }
  if (verb === 'pg' || verb === 'rpg') {
    if (!Number.isInteger(n) || n < 0) { await answer(OLDER); return; }
    await answer();
    if (verb === 'pg') { s.page = n; await showPick(bot, chatId, id, s); } else { s.rpage = n; await showRestoreList(bot, chatId, id, s); }
    return;
  }
  if (verb === 'p') {
    const g = s.step === 'pick' && Number.isInteger(n) ? s.groups[n] : null;
    if (!g) { await answer(EARLIER); await showPick(bot, chatId, id, s); return; }
    await answer();
    Object.assign(s, { mode: 'remove', target: { ...g }, verdict: null, reasonKey: null, requestId: null, attempted: false, sentReasonKey: null, adminsTold: false });
    await runCheck(bot, chatId, id, s);
    return;
  }
  if (verb === 'rp') {
    const r = s.step === 'restore_pick' && Number.isInteger(n) ? s.removed[n] : null;
    if (!r) { await answer(EARLIER); await showRestoreList(bot, chatId, id, s); return; }
    await answer();
    Object.assign(s, { mode: 'restore', target: { ...r }, verdict: null, reasonKey: null, requestId: null, attempted: false, sentReasonKey: null, adminsTold: false });
    await runRestoreCheck(bot, chatId, id, s);
    return;
  }
  if (verb === 'why') {
    if (!['check', 'send'].includes(s.step) || !cards.REASONS[arg] || !s.target || !s.verdict) { await answer(OLDER); return; }
    if (!otherAdmins(id).length) { await answer(cards.SOLE_ADMIN, true); return; }
    // WH-R1: once a Send was tried its request may be written with its reason;
    // a different reason is never dropped in silence. The queue says which it
    // is: a request that IS there keeps its reason; none there = that Send
    // wrote nothing and the reason changes as before any Send; a queue that
    // cannot be read changes nothing.
    const sent = s.attempted && s.sentReasonKey && cards.REASONS[s.sentReasonKey];
    if (sent && arg !== s.sentReasonKey) {
      let row = null;
      let unread = false;
      try { row = await require('../repositories/approvalQueueRepository').getByRequestId(s.requestId); } catch (_) { unread = true; }
      if (unread) {
        await answer(`It could not be checked just now whether the earlier Send went through with the reason "${sent.label}". Tap the reason again in a minute.`, true);
        arg = s.sentReasonKey;
      } else if (row) {
        const status = String(row.status || 'pending').trim().toLowerCase();
        if (status === 'pending') {
          await answer(`The request already sent carries the reason "${sent.label}". To change it, ask another admin to reject it in 🛂 Approvals, then send again.`, true);
        } else {
          // Decided meanwhile: it cannot be rejected (again), so that advice would lead nowhere.
          const ref = require('../services/approvalCards').shortRequestRef(s.requestId);
          await answer(status === 'rejected'
            ? `${ref} was already sent with the reason "${sent.label}" and is rejected. To ask again, tap ❌ Cancel and open ➖ Remove Warehouse again.`
            : `${ref} was already sent with the reason "${sent.label}" and is ${status}. Nothing more to send: tap ❌ Cancel.`, true);
        }
        arg = s.sentReasonKey;
      } else {
        Object.assign(s, { attempted: false, sentReasonKey: null, adminsTold: false });
        await answer();
      }
    } else await answer();
    // A new reason is a new request, unless a Send of this one was already tried (it may have landed).
    if (s.reasonKey !== arg && !s.attempted) s.requestId = null;
    s.reasonKey = arg;
    s.step = 'send';
    if (!s.requestId) s.requestId = require('../utils/idGenerator').requestId();
    await showCheck(bot, chatId, id, s);
    return;
  }
  if (verb === 'send' || verb === 'rsend') {
    if ((verb === 'rsend') !== (s.mode === 'restore')) { await answer(OLDER); return; }
    await onSend(bot, chatId, id, s, answer);
    return;
  }
  if (verb === 'back') {
    await answer();
    if (s.step === 'send') { s.step = 'check'; s.reasonKey = null; await showCheck(bot, chatId, id, s); return; }
    if (s.mode === 'restore') await showRestoreList(bot, chatId, id, s);
    else await showPick(bot, chatId, id, s);
    return;
  }
  if (verb === 'retry') {
    if (s.step !== 'failed') { await answer(OLDER); return; }
    await answer();
    const step = s.failedStep;
    if (step === 'target' && s.target) await runCheck(bot, chatId, id, s);
    else if (step === 'restore_target' && s.target) await runRestoreCheck(bot, chatId, id, s);
    else if (step === 'restore_pick') await showRestoreList(bot, chatId, id, s);
    else await showPick(bot, chatId, id, s);
    return;
  }
  await answer(OLDER);
}

module.exports = {
  SESSION_TYPE, start, handleCallback,
  _internals: { closedOn, ageText, isEnvAdmin, PRIVATE_ONLY, EXPIRED, OLDER, EARLIER },
};
