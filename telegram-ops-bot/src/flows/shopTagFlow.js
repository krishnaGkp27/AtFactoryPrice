'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop (BUSINESS_RULES 30; specs/TAG-1_SHOP_TAG.md).
 *
 * A person stands at a customer's shop, shares their position (the button
 * Mark Attendance uses), says whose shop it is and sends the tag; ONE admin
 * of Railway ADMIN_IDS opens it, sees the map and approves it under product
 * categories, or rejects it. An admin's own tag is saved by that admin.
 *
 * How this flow is built, and what a later change must keep:
 *
 *   - The record is the database (shopTagsRepository). Every answer is saved
 *     the moment it is given; nothing of a tag lives in the session. A
 *     position passes through here twice only: from the person's message
 *     into the repository, and from the repository into the map message.
 *     It is never logged, never put on a session, never printed.
 *   - Every button carries the tag's number and works with NO session (after
 *     a restart too). The session exists only while a TYPED step waits (a
 *     search, a shop's name, a place's name) and never holds `flowMessageId`:
 *     a tag's card is the person's saved work, and the session janitor would
 *     delete it or rewrite it to "nothing was saved".
 *   - The database decides: each write names the status it leaves, so a
 *     second tap, a stale card or a second admin changes nothing, and the
 *     flow then reads the tag again and shows what is true. A write whose
 *     outcome is not known (the connection broke) is never called "not
 *     saved": the tag is read again first.
 *   - "Admin" is an id of Railway ADMIN_IDS (shopTags.isRailwayAdmin).
 *   - No error object is ever logged or rethrown from here: only its message
 *     (a database error's detail prints the refused row), and of that only the
 *     words before any data (shopTags.reasonOf).
 *
 * Callbacks (`tgs:`), all re-checked at the tap:
 *   the person who tags — home · menu[:<id>] · ms[:p] · mt[:p] · sa · o:<id> · v:<id> ·
 *     c:<id>:<customer> · cp:<id>:<p> · cs:<id> · cx:<id> · cr:<id> · nc:<id> · lt:<id> ·
 *     cc:<id> · h:<id>:<i> · s:<id> · os:<id> · sv:<id> · pn:<id> · px:<id> ·
 *     ps:<id> · d:<id> · dy:<id> · tw:<id> · tn:<id>[:p[:x]] · ty:<id>:<rev>:<customer>
 *   the admin — wl[:p] · wb:<id> · ao:<id> · av:<id>:<mask>[:<rev>] · ok:<id>:<rev>:<mask> ·
 *     oy:<id>:<rev>:<mask> · ar:<id> · ax:<id>:<k>:<rev> · an:<id>[:p[:x]] · ay:<id>:<rev>:<customer>
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const sessionStore = require('../utils/sessionStore');
const logger = require('../utils/logger');
const listPager = require('../utils/listPager');
const { editOrSend } = require('../utils/telegramUI');
const { runExclusive } = require('../utils/asyncMutex');
const repo = require('../repositories/shopTagsRepository');
const shopTags = require('../services/shopTags');
const cards = require('../services/shopTagCards');

const NS = cards.NS;
const SESSION_TYPE = 'shop_tag_flow';
const SESSION_TTL_MS = 30 * 60 * 1000;
const TYPED_STEPS = new Set(['who', 'shop_new', 'shop_later', 'place', 'an', 'tn']);
const NAME_STEPS = new Set(['shop_new', 'shop_later', 'place']);
const PER = cards.PER_PAGE;
const FRESH_MS = 10 * 60 * 1000; // a position older than this is not "where you stand now"
const TWICE_MS = 2 * 60 * 1000; // a second position this soon after a saved one is the same shop, shared twice
/** How long the tile waits for a position, and a saved tag for a new one (both calls get these). */
const WINDOWS = { openMaxHours: 12, replaceWindowMin: 30 };
const CANCEL_RE = /^\/?cancel$/i;

const ONLY_PRIVATE = '🏪 Tag a Shop works in your own chat with the bot.';
const NOT_FOR_YOU = '🏪 Tag a Shop is for the company\'s staff.';
const SWITCHED_OFF = '🏪 Tag a Shop is switched off for now.';
const NOT_SAVED = '⚠️ That was not saved. Tap again.';
const TYPE_A_NAME = 'Type part of the name.';
const TYPE_AGAIN = '⚠️ That was not saved. Type it again.';
const CHECK_LATER = '⚠️ It could not be checked just now whether that was saved. Open 🏪 Tag a Shop again in a minute and look under your saved and sent tags.';
const ADMIN_CHECK_LATER = '⚠️ It could not be checked just now whether that was saved. Open ⏳ Waiting tags in a minute: a tag that is not there any more was decided.';
const WENT_WRONG = '⚠️ That did not work. Nothing was changed. Try again.';
const SAVED_NOT_SHOWN = '⚠️ That is done, but the screen could not be drawn. Open 🏪 Tag a Shop again.';
const ADMIN_NOT_SHOWN = '⚠️ That is done, but the screen could not be drawn. Open ⏳ Waiting tags again.';
const PLACE_CHECK_LATER = '⚠️ It could not be checked just now whether that was saved. Open 🗂 Tagged shops in a minute: a place that is not there any more was removed.';
const PLACE_NOT_SHOWN = '⚠️ That is done, but the screen could not be drawn. Open 🗂 Tagged shops again.';
const TOO_OLD = 'This message is too old for the bot to delete. Hold it and delete it yourself.';
const TILE_NOT_SHOWN = '⚠️ 🏪 Tag a Shop could not be opened just now. Try again.';
const CHANGED = 'This tag changed since the card was drawn. Check it again.';
const GONE = 'This tag is no longer there.';
const ADMIN_ONLY = 'Only an admin can do this.';
const STILL_UNREAD = 'The customer list could not be read just now. Try again in a minute.';

/** Screen-1 message ids by person (memory; the open row keeps them too). */
const _screen1 = new Map();
/** Who tapped 📡 Share again and did not share yet → the message that carries its button (memory; the tag's `ui.kb` keeps it too). */
const _again = new Map();
/** A person's last going on to something else, { on: the message they tapped } (memory): a tile that is still on its way then gives way. */
const _left = new Map();
/** What this process last drew on a message of a person's chat: a tag's number, 'home' (screen 1), or 0 = anything else. */
const _drawn = new Map();
/** The receipt a person's last finished action left: a double tap is answered, never drawn over it. */
const _ended = new Map();
const ENDING = new Set(['s', 'os', 'sa', 'sv', 'dy', 'wb']);
/** What only an admin taps: a failure there is worded, and leads back, as an admin's. */
const ADMIN_VERBS = new Set(['wl', 'wb', 'ao', 'av', 'ok', 'oy', 'ar', 'ax', 'an', 'ay']);
/** …and about the APPROVED places (shopPlacesFlow): the way back is 🗂 Tagged shops. */
const PLACE_VERBS = new Set(['pl', 'pg', 'pf', 'pi', 'pr', 'pd']);
/** Whose tap it is, for the words of a failure: `false` a tagger's · `true` an admin's on a waiting tag · `'places'` an admin's on an approved place. */
const sideOf = (verb) => (PLACE_VERBS.has(verb) ? 'places' : ADMIN_VERBS.has(verb));
const laterLine = (admin) => (admin === 'places' ? PLACE_CHECK_LATER : (admin ? ADMIN_CHECK_LATER : CHECK_LATER));
const notShownLine = (admin) => (admin === 'places' ? PLACE_NOT_SHOWN : (admin ? ADMIN_NOT_SHOWN : SAVED_NOT_SHOWN));
/** One turn (a tap, a typed line, a position): `wrote` = the database took a write in it; `left` = `_left` as it stood at its tap. */
const _turn = new AsyncLocalStorage();

/** What the person went on to after this turn's own tap came in, or null: that later tap wins. */
function wentOn(userId) {
  const t = _turn.getStore();
  const now = _left.get(String(userId));
  return t && 'left' in t && now !== t.left ? now : null;
}

/**
 * One turn of a person at a time. A call that never answers (Telegram, a sheet) gives the turn up
 * after a while, so nobody is locked out until the next restart; the database decides what counts
 * if the lost call comes back later.
 */
let _turnMs = 90 * 1000;
function inTurn(uid, fn) {
  return runExclusive(`tgs:${uid}`, () => {
    let timer;
    const gone = new Promise((resolve) => {
      timer = setTimeout(() => { logger.warn('shopTagFlow: a turn was given up, a call did not answer'); resolve(true); }, _turnMs);
      if (timer.unref) timer.unref();
    });
    return Promise.race([Promise.resolve().then(fn), gone]).finally(() => clearTimeout(timer));
  });
}

/**
 * What 🏠 Menu waits for at most: a database that does not answer keeps nobody from the menu. What
 * is given up here goes on behind it.
 */
let _menuMs = 1500;
function shortly(work, otherwise) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(otherwise), _menuMs);
    if (timer.unref) timer.unref();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

const isTagError = (e) => !!e && e.name === 'ShopTagError';
const blank = { reply_markup: { inline_keyboard: [] } };

/* ─────────────────────────────── small helpers ─────────────────────────────── */

async function say(bot, chatId, text, markup) {
  return bot.sendMessage(chatId, text, markup ? { reply_markup: markup } : blank);
}

/** → did Telegram take it down? */
async function drop(bot, chatId, messageId) {
  if (!messageId) return false;
  try { await bot.deleteMessage(chatId, messageId); return true; } catch (_) { return false; /* gone, or too old */ }
}

/** ✖ Close: the message goes. One older than 48 hours Telegram keeps: its button goes, and the person is told. */
async function closeMessage(bot, chatId, messageId, toast) {
  try {
    await bot.deleteMessage(chatId, messageId);
  } catch (e) {
    const why = String((e && e.message) || '');
    if (!/not found/i.test(why)) { // "not found" = it is gone already
      if (!/can't be deleted/i.test(why)) { await toast('That did not work. Try again.', true); return; }
      try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); } catch (_) { /* gone */ }
      await toast(TOO_OLD, true);
      return;
    }
  }
  await toast();
}

/** A message goes; one Telegram does not delete (it is too old) says `text` instead and has no button left. */
async function dropOrSay(bot, chatId, messageId, text) {
  if (!messageId) return;
  try { await bot.deleteMessage(chatId, messageId); } catch (_) {
    try { await bot.editMessageText(text, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }); } catch (_e) { /* gone */ }
  }
}

/** A card goes, or (too old for Telegram to delete) keeps its words and has no button left. → false = neither worked. */
async function dropOrStrip(bot, chatId, messageId) {
  try { await bot.deleteMessage(chatId, messageId); return true; } catch (_) { /* too old */ }
  try { await bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: chatId, message_id: messageId }); return true; } catch (_) { return false; }
}

function drew(chatId, messageId, what) {
  if (_drawn.size > 3000) _drawn.clear(); // the numbers in the database are then believed, as after a restart
  _drawn.set(`${chatId}:${messageId}`, what);
}

/** Is a message still what its number was kept for, as far as this process knows? It can have become a receipt, another tag's card, or the menu. */
const stillIs = (chatId, messageId, what) => [undefined, what].includes(_drawn.get(`${chatId}:${messageId}`));

/** The line that answered a position goes; one too old to be deleted stops saying "Not sent yet". */
const dropAck = (bot, chatId, messageId) => dropOrSay(bot, chatId, messageId, '📍 Position saved.');

/**
 * One card of a tag at a time. Opened again from a list, the card drawn before would keep its old
 * words and every button: ✅ Send under one customer's name could send the tag under another's.
 */
async function onlyThisCard(bot, chatId, tag, cardId, oldId) {
  const was = tag.ui && tag.ui.card;
  if (was && was !== cardId && was !== oldId && stillIs(chatId, was, tag.id)) await dropOrSay(bot, chatId, was, `🏪 ${cards.label(tag.id)} is open on a newer card.`);
}

/** Draw a card: in place on `messageId`, or as a NEW message at the bottom (`fresh`), taking `oldId` down. `of` = the saved tag whose card (or line) it is. */
async function put(bot, chatId, card, { messageId = null, fresh = false, oldId = null, of = 0 } = {}) {
  let id;
  if (fresh || !messageId) {
    const sent = await bot.sendMessage(chatId, card.text, { reply_markup: card.keyboard });
    if (oldId && (!sent || sent.message_id !== oldId)) await drop(bot, chatId, oldId);
    id = sent && sent.message_id;
  } else {
    const out = await editOrSend(bot, chatId, messageId, card.text, { reply_markup: card.keyboard });
    id = (out && out.message_id) || messageId;
  }
  if (_ended.get(String(chatId)) === id) _ended.delete(String(chatId)); // a new card stands there now
  const later = wentOn(chatId);
  drew(chatId, id, later && later.on === id ? 0 : of); // 🏠 Menu tapped there meanwhile: in the end it is the menu's message
  return id;
}

/** Draw a card AFTER a write: what was saved stays saved, and what follows it (the admins, the tagger) still runs when Telegram refuses. */
async function putAfter(bot, chatId, card, at, { admin = false } = {}) {
  try {
    return await put(bot, chatId, card, at);
  } catch (e) {
    logger.warn(`shopTagFlow: a card could not be drawn: ${shopTags.reasonOf(e)}`);
    const line = cards.failed(notShownLine(admin), { admin });
    await sayQuietly(bot, chatId, line.text, line.keyboard);
    return null;
  }
}

/** Send a line that matters less than what follows it. */
async function sayQuietly(bot, chatId, text, markup) {
  try { await say(bot, chatId, text, markup); } catch (e) { logger.warn(`shopTagFlow: a line could not be sent: ${shopTags.reasonOf(e)}`); }
}

const noteWrite = () => { const t = _turn.getStore(); if (t) t.wrote = true; };

/** An outcome that could not be read back: never called "not saved". */
function unsettled() {
  const err = new Error('shop tags: the outcome could not be read');
  err.name = 'ShopTagError';
  err.kind = 'unknown';
  err.afterUnknown = true;
  return err;
}

/** One write. A refusal is `false`; an outcome that is not known is settled by reading (`landed`). */
async function write(fn, landed) {
  let out;
  try {
    out = await fn();
  } catch (e) {
    if (!isTagError(e) || e.kind !== 'unknown' || !landed) throw e;
    try { out = await landed(); } catch (_e) { throw unsettled(); }
  }
  if (Array.isArray(out) ? out.length : out) noteWrite();
  return out;
}

/** The words for a failure. Only the error's MESSAGE is ever logged. `wrote` = this turn saved something before it failed; `typed` = it was a typed line, not a tap; `admin` = whose tap it was (`sideOf`). */
function failureLine(e, wrote = false, typed = false, admin = false) {
  if (isTagError(e)) {
    if (e.afterUnknown || e.kind === 'unknown') return laterLine(admin);
    if (!wrote && e.kind !== 'bad_input' && (e.kind !== 'not_saved' || e.down)) return cards.NOT_AVAILABLE;
    if (!wrote) return e.kind === 'not_saved' ? (typed ? TYPE_AGAIN : NOT_SAVED) : WENT_WRONG;
  }
  return wrote ? notShownLine(admin) : WENT_WRONG;
}

/** One handler. Whatever fails is said in one line, with a way on: nobody is left without a button. */
async function guarded(bot, chatId, what, fn, { typed = false, ...at } = {}) {
  const turn = { wrote: false, ...at };
  try {
    return await _turn.run(turn, fn);
  } catch (e) {
    logger.warn(`shopTagFlow ${what}: ${shopTags.reasonOf(e)}`);
    const admin = sideOf(String(what).replace(/^typed /, ''));
    // the tile did not open: nothing of the person's was to be saved by that
    const words = what === 'start' ? (isTagError(e) ? cards.NOT_AVAILABLE : TILE_NOT_SHOWN) : failureLine(e, turn.wrote, typed, admin);
    const line = cards.failed(words, { admin });
    await sayQuietly(bot, chatId, line.text, line.keyboard);
    return true;
  }
}

/**
 * From here a typed line is this step's. Not when another screen of the bot was opened while the
 * card was on its way (the customer list of a cold start takes seconds): that work stays as it is.
 */
function armStep(userId, chatId, step, extra = {}) {
  if (!mayType(userId)) return;
  sessionStore.set(userId, { type: SESSION_TYPE, ttlMs: SESSION_TTL_MS, chatId, step, armedAt: Date.now(), ...extra });
}

/**
 * Did this admin touch a sale's approval after the tag's card? That card says "a typed reply goes
 * to the request you touched last": a rate or a payment typed now is its answer, not a shop's name.
 */
function approvalWaits(userId, since) {
  try {
    const { wizardsOf, lastTouchedWizard } = require('../events/approvalEvents')._internals;
    const last = lastTouchedWizard.get(String(userId));
    return !!last && last.at > since && wizardsOf(userId).length > 0;
  } catch (_) { return false; }
}

/**
 * Would a typed line be this flow's? Not while another screen of the bot is open (a supply cart, a
 * transfer): a LIST is then drawn for tapping only, and that other work is never thrown away. Nor
 * once the person went on to something else.
 */
function mayType(userId) {
  const s = sessionStore.get(userId);
  return (!s || s.type === SESSION_TYPE) && !wentOn(userId);
}

/** A step that can only be typed was asked for: another open flow ends, as a section tap ends it (its own messages come down). */
async function makeRoom(bot, userId, messageId) {
  if (!mayType(userId) && !wentOn(userId)) await require('../services/sessionJanitor').leaveFlow(bot, userId, messageId);
}

function endStep(userId) {
  const s = sessionStore.peek(userId); // asked at every tap on a tile: another flow that ran out is not this one's to find
  if (s && s.type === SESSION_TYPE) sessionStore.clear(userId, 'completed');
}

const pageOf = (rows, total, page) => ({ items: rows, page, pages: Math.max(1, Math.ceil(total / PER)), total });

/** A page of a repository list; a page past the end shows the last one. */
async function repoPage(read, page) {
  let p = Math.max(0, parseInt(page, 10) || 0);
  let res = await read(p * PER);
  const pages = Math.max(1, Math.ceil(res.total / PER));
  if (p >= pages) { p = pages - 1; res = await read(p * PER); }
  return pageOf(res.rows, res.total, p);
}

/**
 * Is a typed line left to the rest of the bot instead of the open step? A slash command always.
 * A line of the bot's own typed script (`Stock 9006`, `Sell 771, 779`): always in a SEARCH step;
 * in a NAME step (a shop's signboard, a place's name) only when it also carries a digit, because
 * a signboard can start with one of those words ("Stock House", "Customer Plaza") and the person
 * was asked to type exactly that. An AUDIT message (a warehouse count) and a line with no letter in
 * it (a bale number, a rate, an amount) are never a name.
 */
function isScriptLine(step, text) {
  const t = String(text).trim();
  if (t.startsWith('/') || /^audit\b/i.test(t) || !/\p{L}/u.test(t)) return true;
  let scripted = false;
  try { scripted = require('../utils/typedRouter').localIntent(t) !== null; } catch (_) { return false; }
  if (!scripted) return false;
  return NAME_STEPS.has(step) ? /\d/.test(t) : true;
}

/** …unless a customer on the person's own list is called like that ("Stock House", "Order Point"): then it is the search. */
async function leftToTheBot(uid, step, text) {
  if (!isScriptLine(step, text)) return false;
  if (text.startsWith('/')) return true;
  try {
    const p = await shopTags.person(uid);
    if (p.fieldRole) return false; // a marketer or salesman has no typed script: the line is the answer
    if (NAME_STEPS.has(step)) return true;
    const l = await shopTags.customerList(p);
    return !(l.kind === 'list' && shopTags.searchCustomers(l.customers, text).length);
  } catch (_) { return true; }
}

/* ─────────────────────────────── screen 1 ─────────────────────────────── */

async function homeFacts(p) {
  const c = await repo.counts(p.id);
  const facts = {
    isAdmin: p.isAdmin, saved: c.saved, sendable: c.sendable,
    sent: (c.waiting || 0) + (c.approved || 0) + (c.rejected || 0) + (c.removed || 0),
    waitingAll: 0, savedByOthers: '', places: 0,
  };
  if (p.isAdmin) {
    facts.waitingAll = await repo.waitingCount();
    facts.places = Object.values(await repo.placeCounts()).reduce((a, n) => a + n, 0);
    const others = (await repo.savedCounts()).filter((r) => String(r.by) !== p.id);
    if (others.length) {
      const shown = others.slice(0, 6);
      const names = await shopTags.namesFor(shown.map((r) => r.by));
      facts.savedByOthers = shown.map((r) => `${names[r.by] || r.by} ${r.n}`).join(' · ')
        + (others.length > shown.length ? ` · and ${others.length - shown.length} more` : '');
    }
  }
  return facts;
}

/** Why this person cannot use the door right now, in one sentence; '' when they can. */
async function closedLine(p) {
  if (!p.allowed) return NOT_FOR_YOU;
  if (!repo.available()) return cards.NOT_AVAILABLE;
  const on = await shopTags.enabled();
  if (on === null) return cards.NOT_AVAILABLE; // the switch could not be read yet: never "on" by guess
  return on ? '' : SWITCHED_OFF;
}

/** Who is tapping, and may they? Answers for itself when not. */
async function admit(bot, chatId, userId) {
  if (String(chatId) !== String(userId)) { await say(bot, chatId, ONLY_PRIVATE); return null; }
  const p = await shopTags.person(userId);
  const closed = await closedLine(p);
  if (closed) { await say(bot, chatId, closed, cards.notice('').keyboard); return null; }
  return p;
}

/**
 * The tile (and 🏪 Tag another shop): the card, and under it the line that carries the Share
 * button. The wait for a position is written to the database, so a restart loses nothing.
 */
async function start(bot, chatId, userId, messageId = null) {
  const uid = String(userId);
  const left = _left.get(uid);
  return inTurn(uid, () => guarded(bot, chatId, 'start', async () => {
    const p = await admit(bot, chatId, uid);
    if (!p) return true;
    const facts = await homeFacts(p);
    await _ending.get(uid); // an earlier end, still on its way, must not fall on the wait opened now
    const open = await repo.openWait(uid);
    // Mark Attendance (or another tile) was tapped while this one was on its way: the later tap wins
    if (wentOn(uid)) { await endWait(uid); return true; }
    _ending.delete(uid);
    // Only now, when the tile can open: no attendance step and no other flow's typed step may take
    // what comes next, so a live flow is ended as a section tap ends it (its own messages come
    // down, never the tapped one). And this person's earlier screen 1, also from before a restart.
    await require('../services/sessionJanitor').leaveFlow(bot, uid, messageId, { ranOut: true });
    await takeScreen1Down(bot, chatId, uid, [...new Set([...(_screen1.get(uid) || []), ...(open.s1 || [])])], messageId);
    await dropAgainLine(bot, chatId, uid);
    if (wentOn(uid)) { await endWait(uid); return true; }
    const cardId = await put(bot, chatId, cards.home(facts), { messageId });
    const line = cards.keyboardLine(false);
    const kbMsg = await bot.sendMessage(chatId, line.text, { reply_markup: line.keyboard });
    const ids = [cardId, kbMsg && kbMsg.message_id].filter(Boolean);
    for (const m of ids) drew(chatId, m, 'home');
    _screen1.set(uid, ids);
    try { await repo.setUi(open.id, { s1: ids }); } catch (_) { /* the ids are kept in memory too */ }
    if (wentOn(uid)) await leaveTile(bot, chatId, uid, wentOn(uid).on); // never the message of that later tap: its screen stands there
    return true;
  }, { left }));
}

/** Take an earlier screen 1 of this person down (its Share line would otherwise pile up). */
async function takeScreen1Down(bot, chatId, uid, ids, except = null) {
  const list = ids || _screen1.get(uid) || [];
  _screen1.delete(uid);
  for (const m of list) if (m !== except && stillIs(chatId, m, 'home')) await dropOrSay(bot, chatId, m, '🏪 This card is closed.');
}

/** "👇 Tap the button to share the position again" comes down: something else waits for the next position now, or nothing. */
async function dropAgainLine(bot, chatId, uid) {
  const m = _again.get(uid);
  _again.delete(uid);
  await drop(bot, chatId, m);
}

/** The end of a person's wait that is still on its way to the database, or did not get there: uid → Promise<did it land> (memory). */
const _ending = new Map();

/**
 * Nothing of this person waits for a position any more. Never throws, and whoever draws another
 * screen does not wait for it: what asks for the wait next does (`endLanded`), so an end that is
 * slow never falls on a wait that was opened after it.
 */
function endWait(uid) {
  _again.delete(uid);
  const before = _ending.get(uid) || Promise.resolve();
  const mine = before.then(() => (repo.available() ? repo.endWait(uid) : null)).then(() => {
    if (_ending.get(uid) === mine) _ending.delete(uid);
    return true;
  }, (e) => { logger.warn(`shopTagFlow: a wait was not ended: ${shopTags.reasonOf(e)}`); return false; });
  _ending.set(uid, mine);
  return mine;
}

/** An earlier end of this person's wait has landed, or is done now. Throws as the store does when it cannot be. */
async function endLanded(uid) {
  const mine = _ending.get(uid);
  if (!mine || await mine) return;
  await repo.endWait(uid);
  if (_ending.get(uid) === mine) _ending.delete(uid);
}

/**
 * The person went on to something else: screen 1 (or the line of 📡 Share again) and its Share
 * button go, and NOTHING of theirs waits for a position any more. Mark Attendance has a Share button
 * with the same words: a position meant for it must never become a shop tag, nor move a saved one.
 * Costs nothing when neither is up; `sure` (Mark Attendance) ends the wait in the database also when
 * this process does not know of one (a restart). Only Telegram is waited for, never the database, and never another turn. Screen 1 stands
 * in the person's own chat only, wherever they tapped (a message number of it means another message
 * in a group).
 */
async function leaveTile(bot, chatId, userId, messageId = null, { sure = false } = {}) {
  const uid = String(userId);
  _left.set(uid, { on: messageId });
  if (messageId) drew(chatId, messageId, 0); // whatever stood there, it becomes the menu or another screen
  endStep(uid); // what is typed from here on is not a shop's name
  const up = _screen1.has(uid) || _again.has(uid);
  if (!up && !sure) return;
  const line = _again.get(uid);
  endWait(uid);
  if (!up) return;
  try {
    await drop(bot, uid, line);
    await takeScreen1Down(bot, uid, uid, null, String(chatId) === uid ? messageId : null);
    await hideShareButton(bot, uid);
  } catch (e) { logger.warn(`shopTagFlow: screen 1 could not be taken down: ${shopTags.reasonOf(e)}`); }
}

/**
 * Screen 1's own card becomes something else (a list, a receipt, the menu): the Share line under it
 * comes down, the button goes, and nothing waits for a position any more. After a restart only the
 * row in the database knows the tile's messages; a card that is not the tile's changes nothing,
 * unless the caller is `sure` (its own 🏠 Menu).
 */
async function leaveScreen1(bot, chatId, uid, messageId, { sure = false } = {}) {
  let ids = _screen1.get(uid) || [];
  let ended = false;
  if (messageId && !ids.includes(messageId)) {
    const kept = await shortly(repo.endWait(uid, { screen: messageId }).catch(() => false), false); // no store, or no answer: as an end that failed
    if (kept) { ids = kept; ended = true; }
  }
  if (!sure && (!messageId || !ids.includes(messageId))) return;
  _screen1.delete(uid);
  for (const m of ids) if (m !== messageId) await drop(bot, chatId, m);
  await hideShareButton(bot, chatId);
  if (!ended) endWait(uid); // its Share button is gone: a position that comes later is meant for something else
}

/** 📡 Share again was tapped and the person went on without it: its line and the Share button come down. */
async function endShareAgain(bot, chatId, tag) {
  if (!tag || !tag.ui || !tag.ui.kb) return;
  const uid = String(chatId);
  if (_again.get(uid) === tag.ui.kb) _again.delete(uid);
  await drop(bot, chatId, tag.ui.kb);
  if (!_screen1.has(uid) && !_again.has(uid)) await hideShareButton(bot, chatId); // the button on the phone may be the tile's own
}

/** Take the Share button down without leaving a line in the chat. Not while Mark Attendance waits for a position: it is that button now. */
async function hideShareButton(bot, chatId) {
  const s = sessionStore.peek(chatId);
  if (s && /^attendance/.test(String(s.type)) && /gps/.test(String(s.step))) return;
  try {
    const m = await bot.sendMessage(chatId, '…', { reply_markup: { remove_keyboard: true } });
    if (m && m.message_id) await drop(bot, chatId, m.message_id);
  } catch (_) { /* the button stays; it still works */ }
}

/* ─────────────────────────────── the position ─────────────────────────────── */

/**
 * A shared position with no attendance step waiting (the controller asks here, also with no
 * session). Taken only in the person's own chat, only when they opened the tile (or asked to share
 * again), only a fresh, plain position. Returns true when the message was this flow's.
 */
async function handleLocation(bot, msg) {
  const uid = String((msg && msg.from && msg.from.id) || '');
  const chatId = msg && msg.chat && msg.chat.id;
  if (!uid || String(chatId) !== uid) return false; // a group: never a tag, and nothing is said
  if (!repo.available()) return false;
  return inTurn(uid, () => guarded(bot, chatId, 'position', async () => {
    let wait;
    try {
      await endLanded(uid);
      wait = await repo.positionWait(uid, { messageId: Number.isInteger(msg.message_id) ? msg.message_id : undefined, ...WINDOWS });
    } catch (e) {
      // Whether a tag waits cannot be asked: answer only who is known to have the tile open. A
      // position shared for anything else stays unanswered, as it always was.
      const s = sessionStore.get(uid);
      if (_screen1.has(uid) || _again.has(uid) || (s && s.type === SESSION_TYPE)) throw e;
      logger.warn(`shopTagFlow position: ${shopTags.reasonOf(e)}`);
      return false;
    }
    if (wait.takenId) {
      // Telegram delivered this message twice. Its tag is there: say nothing more, unless the
      // first delivery was cut off before its card was drawn.
      const t = await repo.get(wait.takenId);
      if (!t || t.status !== 'saved' || (t.ui && t.ui.card)) return true;
      const who = await shopTags.person(uid);
      if (!(await closedLine(who))) await showTag(bot, chatId, who, t, { fresh: true });
      return true;
    }
    if (!wait.open && !wait.armedId) {
      // Nothing waits: a late attendance share stays as it is today (nothing is said), unless
      // this person used the tile in the last hours, or its Share button still stands.
      if (!wait.openedToday && !_screen1.has(uid)) return false;
      if (!_screen1.has(uid) && (await shopTags.enabled()) === false) return false; // switched off: it names no tile
      const line = await notUsedLine(bot, uid);
      if (!line) return false;
      await bot.sendMessage(chatId, line, { reply_markup: { remove_keyboard: true } });
      return true;
    }
    const p = await shopTags.person(uid);
    const closed = await closedLine(p);
    if (closed) { await say(bot, chatId, closed); return true; }
    const why = refusalOf(msg);
    if (why) { await say(bot, chatId, why); return true; }
    const loc = msg.location;
    const at = msg.date ? new Date(msg.date * 1000) : new Date();
    const given = {
      by: uid, lat: loc.latitude, lng: loc.longitude,
      accuracy: Number.isFinite(loc.horizontal_accuracy) ? loc.horizontal_accuracy : null,
      messageId: msg.message_id, at, ...WINDOWS,
    };
    let res;
    let afterUnknown = false;
    try {
      res = await repo.takePosition(given);
    } catch (e) {
      if (!isTagError(e) || e.kind !== 'unknown') throw e;
      afterUnknown = true;
      // the same message again: "duplicate" = it did land
      try { res = await repo.takePosition(given); } catch (_e) { throw unsettled(); }
    }
    if (res.outcome === 'duplicate') {
      if (!afterUnknown) return true; // Telegram delivered the message twice: nothing more to say
      noteWrite();
      const landed = await repo.get(res.id);
      if (!landed || landed.status !== 'saved') return true;
      // a saved tag that waited for a NEW position has its answers already: nothing is asked again
      res = { outcome: wait.armedId === res.id ? 'replaced' : 'saved', id: res.id, ui: landed.ui || {} };
    }
    _again.delete(uid);
    if (res.outcome !== 'none') noteWrite();
    if (res.outcome === 'none') {
      const line = await notUsedLine(bot, uid);
      if (line) await bot.sendMessage(chatId, line, { reply_markup: { remove_keyboard: true } });
      return true;
    }
    const tag = await repo.get(res.id);
    if (!tag) { await say(bot, chatId, GONE); return true; }
    if (res.outcome === 'replaced') {
      await drop(bot, chatId, tag.ui && tag.ui.kb);
      await drop(bot, chatId, tag.ui && tag.ui.ack);
      const ack = await bot.sendMessage(chatId, cards.ackLine(at, { replaced: true }), { reply_markup: { remove_keyboard: true } });
      await repo.setUi(tag.id, { kb: null, ack: ack && ack.message_id }).catch(() => {});
      await showTag(bot, chatId, p, tag, { fresh: true, oldId: tag.ui && tag.ui.card });
      return true;
    }
    // saved: both messages of screen 1 come down, the line answers, the card is drawn at the bottom
    await takeScreen1Down(bot, chatId, uid, (res.ui && res.ui.s1) || _screen1.get(uid));
    const ack = await bot.sendMessage(chatId, cards.ackLine(at, { isAdmin: p.isAdmin }), { reply_markup: { remove_keyboard: true } });
    await repo.setUi(tag.id, { s1: null, ack: ack && ack.message_id }).catch(() => {});
    await showWho(bot, chatId, p, tag, { fresh: true });
    return true;
  }));
}

/** Was Mark Attendance this person's last screen, minutes ago? A second share is then attendance's own: it has said what it had to say. */
function attendanceWasLast(uid) {
  const h = sessionStore.getLastSessionHint(uid);
  return !!h && /^attendance/.test(String(h.type));
}

/**
 * A position nobody waited for, in one sentence ('' = nothing is said, as it always was). Shared twice on a slow network: the first one
 * counts (a few minutes later it may be the NEXT shop, and the person must hear it was not taken).
 * 📡 Share again was tapped more than half an hour ago: that tag keeps its position.
 */
async function notUsedLine(bot, uid) {
  const own = (await repo.mine(uid, { statuses: ['saved'], limit: 200 }).catch(() => ({ rows: [] }))).rows;
  const late = own.find((t) => t.awaitingPosition);
  if (late) {
    await drop(bot, uid, late.ui && late.ui.kb);
    await endWait(uid);
    return `📍 That came too late for ${cards.label(late.id)}: it keeps its first position. Open it under 🗂 My saved tags and tap 📡 Share again.`;
  }
  // …unless a step of this tile is open: then the position was meant for a shop
  const s = sessionStore.peek(uid);
  if (!(s && s.type === SESSION_TYPE) && attendanceWasLast(uid)) return '';
  const last = own[0];
  if (last && Date.now() - new Date(last.at).getTime() < TWICE_MS) return `📍 Your position is saved already (${cards.label(last.id)}).`;
  return '📍 That position was not used. Open 🏪 Tag a Shop or 📍 Mark Attendance first, then share.';
}

/** Why a position message is not taken, in one sentence; '' when it is. */
function refusalOf(msg) {
  const loc = msg && msg.location;
  if (msg.forward_origin || msg.forward_date || msg.forward_from || msg.forward_from_chat) {
    return `📍 A forwarded position is not taken. Tap ${cards.SHARE_LABEL} while you stand at the shop.`;
  }
  if (msg.venue) return `📍 A place picked from the map search is not taken. Tap ${cards.SHARE_LABEL} while you stand at the shop.`;
  if (loc && loc.live_period) return `📍 A live position is not taken. Tap ${cards.SHARE_LABEL} instead.`;
  if (!loc || !Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude) || !Number.isInteger(msg.message_id)) {
    return `📍 That position could not be read. Tap ${cards.SHARE_LABEL} again.`;
  }
  if (msg.date && Date.now() - msg.date * 1000 > FRESH_MS) return `📍 That position is not fresh. Tap ${cards.SHARE_LABEL} again.`;
  return '';
}

/* ─────────────────────────────── screens 2 and 3 ─────────────────────────────── */

/**
 * "Whose shop is this?" for a SAVED tag. Arms the typed step (a search, or the shop's name), unless
 * another screen of the bot is open: the card then works by its buttons. → false = the customer
 * list could not be read.
 */
async function showWho(bot, chatId, p, tag, { messageId = null, fresh = false, oldId = null, page = 0, q = '' } = {}) {
  let list = null;
  try {
    const l = await shopTags.customerList(p);
    if (l.kind === 'list') {
      const counts = await repo.placeCounts();
      const ordered = shopTags.orderCustomers(shopTags.searchCustomers(l.customers, q), counts);
      list = { pg: listPager.paginate(ordered, page, PER), counts, q };
    }
  } catch (e) {
    if (isTagError(e)) throw e;
    logger.warn(`shopTagFlow: the customer list could not be read: ${shopTags.reasonOf(e)}`);
    list = { failed: true };
  }
  const typed = mayType(p.id); // asked after the reads: another screen may have been opened meanwhile
  const cardId = await put(bot, chatId, cards.who(tag, list, { typed }), { messageId, fresh, oldId, of: tag.id });
  await onlyThisCard(bot, chatId, tag, cardId, oldId);
  await repo.setUi(tag.id, { card: stillIs(chatId, cardId, tag.id) ? cardId : null }).catch(() => {});
  if (typed) {
    armStep(p.id, chatId, list ? 'who' : 'shop_later',
      { tagId: tag.id, cardId, q: list && list.pg ? q : '', page: list && list.pg ? list.pg.page : 0 });
  }
  return !(list && list.failed);
}

/** The check card of a SAVED tag (its categories are stored the first time they are drawn). */
async function showCheck(bot, chatId, p, tagIn, { messageId = null, fresh = false, oldId = null } = {}) {
  let tag = tagIn;
  if (!(tag.options || []).length) {
    await repo.setOptions(tag.id, p.id, await shopTags.categories());
    tag = (await repo.get(tag.id)) || tag;
  }
  const s = await shopTags.settings();
  const near = await shopTags.nearOf(tag, s.nearM);
  const names = near.length ? await shopTags.namesFor(near.map((n) => n.by)) : {};
  const cardId = await put(bot, chatId, cards.check(tag, { isAdmin: p.isAdmin, near, names, roughM: s.roughM }), { messageId, fresh, oldId, of: tag.id });
  await onlyThisCard(bot, chatId, tag, cardId, oldId);
  await repo.setUi(tag.id, { card: stillIs(chatId, cardId, tag.id) ? cardId : null }).catch(() => {});
  endStep(p.id);
  return cardId;
}

/** A saved tag's card, wherever it stopped. */
async function showTag(bot, chatId, p, tag, at = {}) {
  if (tag.customerId || tag.shopName) return showCheck(bot, chatId, p, tag, at);
  return showWho(bot, chatId, p, tag, at);
}

/** The answer of a write was lost and the tag reads as it did: say so, and leave the card that does it. */
async function stillSaved(bot, chatId, p, tag, messageId, toast, text) {
  if (!tag || String(tag.by) !== p.id || tag.status !== 'saved') return false;
  await toast(text, true);
  await showCheck(bot, chatId, p, tag, { messageId });
  return true;
}

/** What a person may do from their own waiting tag's card. */
const waitingFacts = (p, tag) => ({ now: Date.now(), canRemind: canRemind(tag), canName: shopTags.hasCustomerList(p) });

/** A tag that is no longer the person's saved tag: say what it is, on the tapped card. */
async function showWhatItIs(bot, chatId, p, tag, messageId) {
  if (!tag || String(tag.by) !== p.id) {
    await put(bot, chatId, { text: GONE, keyboard: cards.nextLine().keyboard }, { messageId });
    return;
  }
  if (tag.status === 'waiting') {
    await put(bot, chatId, cards.waitingMine(tag, waitingFacts(p, tag)), { messageId });
    return;
  }
  const names = await shopTags.namesOfTag(tag, []);
  await put(bot, chatId, { text: cards.sentLine(tag, names, Date.now()), keyboard: { inline_keyboard: [[{ text: '⬅ My sent tags', callback_data: `${NS}:mt` }]] } }, { messageId });
}

/** The person's own SAVED tag, or null after saying what the tapped card is now. */
async function mySaved(bot, chatId, p, id, messageId) {
  const tag = Number.isInteger(id) ? await repo.get(id) : null;
  if (tag && String(tag.by) === p.id && tag.status === 'saved') return tag;
  await showWhatItIs(bot, chatId, p, tag, messageId);
  endStep(p.id);
  return null;
}

/**
 * A tag went on: its earlier messages ("🗂 Saved, not sent", a check card left open) say so now
 * and lose their buttons, and the line that answered its position goes.
 */
async function settleEarlier(bot, chatId, tag, text, except = null) {
  const ui = (tag && tag.ui) || {};
  for (const m of new Set([ui.line, ui.card])) {
    if (!m || m === except || !stillIs(chatId, m, tag.id)) continue;
    try { await bot.editMessageText(text, { chat_id: chatId, message_id: m, reply_markup: { inline_keyboard: [] } }); } catch (_) { /* gone */ }
  }
  await dropAck(bot, chatId, ui.ack);
  await endShareAgain(bot, chatId, tag);
}

/* ─────────────────────────────── sending ─────────────────────────────── */

/** The line under a receipt: another shop, and what is still saved. */
async function sayNext(bot, chatId, p) {
  const c = await repo.counts(p.id).catch(() => ({ saved: 0, sendable: 0 }));
  const next = cards.nextLine({ saved: c.saved, sendable: c.sendable, isAdmin: p.isAdmin });
  await sayQuietly(bot, chatId, next.text, next.keyboard);
}

async function afterSent(bot, chatId, p, tag, messageId) {
  _ended.set(p.id, await putAfter(bot, chatId, cards.receipt(tag), { messageId }));
  await settleEarlier(bot, chatId, tag, cards.keptLine(tag, { sent: true }), messageId);
  endStep(p.id);
  await sayNext(bot, chatId, p);
  await offerProspects(bot, chatId, p, [tag]);
  await shopTags.tellAdminsWaiting(bot, [tag]);
  shopTags.markSheetDirty();
}

/**
 * New shops were sent: 🆕 Add Prospect is offered to everyone who tags one (owner, 30-Dec-2026), not
 * only to those who hold the tile; the customer still needs an admin's approval. The names are looked
 * up first: one that is on the customer list is not "new", and nobody has to add it. A person with
 * no customer list (a marketer, a salesman) is never asked whether the shop is new, so every name
 * they type is looked up. Never throws.
 */
async function offerProspects(bot, chatId, p, tags) {
  const canName = shopTags.hasCustomerList(p);
  const fresh = tags.filter((t) => !t.customerId && t.shopName && (t.shopKind === 'new' || !canName));
  if (!fresh.length) return;
  const { listed, unlisted } = await shopTags.splitListed(fresh);
  if (listed.length) {
    // a customer of another region is not on this person's list: an admin names it then (rule 19)
    const own = await shopTags.customerList(p).catch(() => ({ kind: 'none' }));
    const has = (c) => own.kind === 'list' && own.customers.some((x) => String(x.customer_id) === String(c.customer_id));
    for (const { tag, customer } of listed.slice(0, 3)) {
      const c = cards.alreadyListed(tag, { canName: has(customer) });
      await sayQuietly(bot, chatId, c.text, c.keyboard);
    }
  }
  if (!unlisted.length || !(await shopTags.mayAddCustomers())) return;
  const offer = cards.prospectOffer(unlisted, { canName });
  await sayQuietly(bot, chatId, offer.text, offer.keyboard);
}

async function doSend(bot, chatId, p, id, messageId, toast) {
  const tag = await mySaved(bot, chatId, p, id, messageId);
  if (!tag) return;
  if (p.isAdmin) { await toast('An admin saves an own tag with ✅ Save.', true); await showCheck(bot, chatId, p, tag, { messageId }); return; }
  if (!tag.customerId && !tag.shopName) { await toast('Say whose shop it is first.', true); await showWho(bot, chatId, p, tag, { messageId }); return; }
  const options = (tag.options || []).length ? tag.options : await shopTags.categories();
  const sent = await write(() => repo.send(id, p.id, options), async () => ((await repo.get(id)) || {}).status === 'waiting');
  const now = await repo.get(id);
  if (!sent || !now || now.status !== 'waiting') {
    if (!(await stillSaved(bot, chatId, p, now, messageId, toast, 'It is not sent yet. Tap ✅ Send for approval again.'))) await showWhatItIs(bot, chatId, p, now, messageId);
    return;
  }
  await afterSent(bot, chatId, p, now, messageId);
}

/** ✅ Send all. → true when the tapped card became the result. */
async function doSendAll(bot, chatId, p, messageId, toast) {
  if (p.isAdmin) { await toast('An admin saves each own tag from its own card.', true); return false; }
  const options = await shopTags.categories();
  const before = (await repo.mine(p.id, { statuses: ['saved'], limit: 200 })).rows.filter((t) => t.customerId || t.shopName);
  const sent = await write(() => repo.sendAll(p.id, options), async () => {
    const landed = [];
    for (const t of before) { const now = await repo.get(t.id); if (now && now.status !== 'saved') landed.push({ id: now.id }); }
    return landed.sort((a, b) => a.id - b.id);
  });
  let c = { saved: 0, sendable: 0 };
  try { c = await repo.counts(p.id); } catch (e) { if (!sent.length) throw e; } // what was sent is said all the same
  if (!sent.length && c.sendable) {
    // the answer was lost and they read as they did: the card that sends them stays
    await toast('They are not sent yet. Tap ✅ Send all again.', true);
    return false;
  }
  const tags = [];
  for (const s of sent) { const t = await repo.get(s.id).catch(() => null); if (t && t.status === 'waiting') tags.push(t); }
  const shown = sent.map((s) => tags.find((t) => t.id === s.id) || s);
  const drawn = await putAfter(bot, chatId, cards.sentAll(shown, c.saved, { canName: shopTags.hasCustomerList(p) }), { messageId });
  if (!sent.length) { await sayNext(bot, chatId, p); return true; }
  _ended.set(p.id, drawn);
  endStep(p.id);
  for (const t of before.filter((x) => sent.some((s) => s.id === x.id))) await settleEarlier(bot, chatId, t, cards.keptLine(t, { sent: true }), messageId);
  await sayNext(bot, chatId, p);
  await offerProspects(bot, chatId, p, tags);
  await shopTags.tellAdminsWaiting(bot, tags);
  shopTags.markSheetDirty();
  return true;
}

/** The categories an admin ticked on an own saved tag. */
const pickedOf = (tag) => (tag.options || []).filter((name) => (tag.hint || []).includes(name));

/** An admin's own tag: saved at once under the categories the admin ticked. `next` = offer another shop after it. → saved? */
async function doOwnSave(bot, chatId, p, id, messageId, toast, { next = true } = {}) {
  const tag = await mySaved(bot, chatId, p, id, messageId);
  if (!tag) return false;
  if (!p.isAdmin) { await toast(ADMIN_ONLY, true); await showCheck(bot, chatId, p, tag, { messageId }); return false; }
  const picked = pickedOf(tag);
  if (!tag.customerId) { await toast('Pick the customer first: ⬅ Change customer.', true); return false; }
  if (!picked.length) { await toast('Tick at least one category first.', true); return false; }
  const live = await shopTags.liveCustomer(tag.customerId);
  if (!live.ok) {
    await toast(live.why === 'unread'
      ? 'The customer list could not be read just now. Nothing was saved. Tap ✅ Save again.'
      : 'That customer is no longer on the customer list. Tap ⬅ Change customer.', true);
    return false;
  }
  const done = await write(() => repo.ownSave(id, p.id, picked), async () => ((await repo.get(id)) || {}).status === 'approved');
  const now = await repo.get(id);
  if (!done || !now || now.status !== 'approved') {
    if (!(await stillSaved(bot, chatId, p, now, messageId, toast, 'It is not saved yet. Tap ✅ Save again.'))) await showWhatItIs(bot, chatId, p, now, messageId);
    return false;
  }
  _ended.set(p.id, await putAfter(bot, chatId, cards.ownReceipt(now, { others: shopTags.adminsExcept([p.id]).length }), { messageId }));
  await settleEarlier(bot, chatId, now, `✅ Saved · ${cards.label(id)} · ${cards.whoAndPlace(now)}`, messageId);
  endStep(p.id);
  if (next) await sayNext(bot, chatId, p);
  await shopTags.tellAdminsOwnSave(bot, now);
  shopTags.markSheetDirty();
  return true;
}

/* ─────────────────────────────── the tagger's lists ─────────────────────────────── */

async function showSaved(bot, chatId, p, page, messageId) {
  const pg = await repoPage((offset) => repo.mine(p.id, { statuses: ['saved'], limit: PER, offset }), page);
  const c = await repo.counts(p.id);
  await put(bot, chatId, cards.savedList(pg, { sendable: c.sendable, isAdmin: p.isAdmin }), { messageId });
  endStep(p.id);
}

async function showSent(bot, chatId, p, page, messageId) {
  const pg = await repoPage((offset) => repo.mine(p.id, { statuses: ['waiting', 'approved', 'rejected', 'removed'], limit: PER, offset }), page);
  const names = await shopTags.namesFor(pg.items.map((t) => t.decidedBy), bot, { approver: true });
  await put(bot, chatId, cards.sentList(pg, names, Date.now(), { canName: shopTags.hasCustomerList(p) }), { messageId });
  endStep(p.id);
}

/** Is 🔔 Remind admins offered? Once a day a tag, and not in the first hour after Send (or a reminder). */
function canRemind(tag, now = Date.now()) {
  const since = (at) => (at ? now - new Date(at).getTime() : Infinity);
  return since(tag.sentAt) >= 3600000 && since(tag.remindedAt) >= require('./shopPlacesFlow').REMIND_HOURS * 3600000;
}

/** The person's own WAITING tag, or null after saying what it is now. */
async function myWaiting(bot, chatId, p, id, messageId) {
  const tag = Number.isInteger(id) ? await repo.get(id) : null;
  if (tag && String(tag.by) === p.id && tag.status === 'waiting') return tag;
  await showWhatItIs(bot, chatId, p, tag, messageId);
  return null;
}

/** …and only while it has no customer: once it is named (by an admin, most often) the tagger does not change it. */
async function myUnnamed(bot, chatId, p, id, messageId, toast) {
  const tag = await myWaiting(bot, chatId, p, id, messageId);
  if (!tag || !tag.customerId) return tag;
  await toast(`Its customer is named already: ${tag.customerName}.`, true);
  await put(bot, chatId, cards.waitingMine(tag, waitingFacts(p, tag)), { messageId });
  endStep(p.id);
  return null;
}

/* ─────────────────────────────── naming the customer of a waiting tag ─────────────────────────────── */

/** The picker: `mode` 'an' = an admin (every customer), 'tn' = the tagger (their own area). → false = the customer list could not be read. */
async function showNamePicker(bot, chatId, p, tag, mode, { messageId = null, fresh = false, oldId = null, page = 0, q = '' } = {}) {
  const verbs = mode === 'an'
    ? { page: 'an', pick: 'ay', back: `${NS}:av:${tag.id}:0` }
    : { page: 'tn', pick: 'ty', back: `${NS}:tw:${tag.id}` };
  let list;
  try {
    const l = await shopTags.customerList(p);
    if (l.kind !== 'list') {
      await put(bot, chatId, { text: 'You have no customer list. Ask an admin to name the customer of this tag.', keyboard: { inline_keyboard: [[{ text: '⬅ Back to the tag', callback_data: verbs.back }]] } }, { messageId, fresh, oldId });
      endStep(p.id);
      return true;
    }
    const ordered = shopTags.searchCustomers(l.customers, q).slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }));
    list = { pg: listPager.paginate(ordered, page, PER), q };
  } catch (e) {
    if (isTagError(e)) throw e;
    logger.warn(`shopTagFlow: the customer list could not be read: ${shopTags.reasonOf(e)}`);
    list = { failed: true };
  }
  const typed = mayType(p.id);
  const card = cards.namePicker(tag, list, verbs, { typed });
  const at = { messageId, fresh, oldId };
  const cardId = mode === 'an' ? await putAdmin(bot, chatId, p, tag.id, card, at) : await put(bot, chatId, card, at);
  if (typed && cardId) armStep(p.id, chatId, mode, { tagId: tag.id, cardId, q: list.pg ? q : '', page: list.pg ? list.pg.page : 0 });
  return !list.failed;
}

/** Keep an admin's message of a tag on record, so that a decision closes it wherever it stands. → false = it is not on record (the next look of the five-minute job puts a card there; a map is taken back by the caller). */
async function recordCard(tagId, adminId, messageId, kind) {
  if (!messageId) return false;
  const card = { a: adminId, m: messageId, k: kind };
  try { await repo.addAdminCard(tagId, card); return true; } catch (_) {
    if (kind !== 'm') shopTags.recordLater(tagId, card);
    return false;
  }
}

/** Name the customer on a waiting tag (by id, by a person's tap: never by name). → the tag after, or null. */
async function doName(bot, chatId, p, tag, rev, customerId, toast) {
  if (tag.rev !== rev) {
    if (customerId && String(tag.customerId) === String(customerId)) { await refreshAdminNotices(bot, tag); return tag; } // it is named so already: the card after the first tap could not be drawn
    await toast('This tag changed since that list was drawn. Open it again.', true);
    return null;
  }
  const l = await shopTags.customerList(p);
  const offered = l.kind === 'list' && l.customers.find((c) => String(c.customer_id) === String(customerId));
  if (!offered) { await toast('That customer is not on your list.', true); return null; }
  const live = await shopTags.liveCustomer(customerId);
  if (!live.ok) {
    await toast(live.why === 'unread' ? 'The customer list could not be read just now. Nothing was changed.' : 'That customer is no longer on the customer list.', true);
    return null;
  }
  const given = { customerId: live.customer.customer_id, customerName: live.customer.name, was: tag.customerId || null };
  const done = await write(() => repo.name(tag.id, p.id, given), async () => ((await repo.get(tag.id)) || {}).customerId === given.customerId);
  const now = await repo.get(tag.id);
  if (!done || !now) {
    await toast(now && now.rev === tag.rev ? 'It is not named yet. Tap the customer again.' : 'This tag changed meanwhile. Open it again.', true);
    return null;
  }
  await refreshAdminNotices(bot, now);
  shopTags.markSheetDirty();
  return now;
}

/** After a waiting tag's customer changed: the admins' notice cards say so (their button stays). */
async function refreshAdminNotices(bot, tag) {
  try {
    const notices = (tag.adminCards || []).filter((c) => c && c.k === 'n');
    if (!notices.length) return;
    const s = await shopTags.settings();
    const near = await shopTags.nearOf(tag, s.nearM);
    const names = await shopTags.namesOfTag(tag, near, bot);
    const card = cards.adminNotice(tag, { names, near });
    // not a screen of this tap: the guard must not put 🏠 Menu on a card that becomes the record
    const plain = require('../utils/navGuard').unwrap(bot);
    for (const c of notices) {
      try { await plain.editMessageText(card.text, { chat_id: c.a, message_id: c.m, reply_markup: card.keyboard }); } catch (_) { /* gone */ }
    }
    // decided while they were redrawn one after the other: some say "to approve" again
    const now = await repo.get(tag.id);
    if (now && now.status !== 'waiting') await shopTags.closeCards(plain, { ...now, adminCards: notices });
  } catch (e) { logger.warn(`shopTagFlow: the admins' cards were not refreshed: ${shopTags.reasonOf(e)}`); }
}

/* ─────────────────────────────── the admin ─────────────────────────────── */

/** The page of ⏳ Waiting tags an admin opened a tag from: ⬅ Waiting tags goes back there. */
const _listPage = new Map();
/**
 * A decided tag as an admin's tapped card says it. Its ⬅ Waiting tags opens a message of its OWN
 * (`wb`), as on an open card: the clean-up after a decision writes over every card on record, and
 * would write over the list this one had become.
 */
const decidedCard = (tag, names) => ({ text: cards.decidedText(tag, names), keyboard: { inline_keyboard: [[{ text: '⬅ Waiting tags', callback_data: `${NS}:wb:${tag.id}` }]] } });

async function showWaitingList(bot, chatId, p, page, messageId) {
  const s = sessionStore.peek(p.id, { ranOut: true });
  // Opened from 🛂 Approvals' own card: that session ends, or its janitor would later delete this
  // message as its own. Another flow the admin has open elsewhere is left alone.
  if (s && s.type !== SESSION_TYPE && messageId && s.flowMessageId === messageId) sessionStore.clear(p.id, 'cancelled');
  const pg = await repoPage((offset) => repo.waiting({ limit: PER, offset }), page);
  _listPage.set(p.id, pg.page);
  const names = await shopTags.namesFor(pg.items.map((t) => t.by), bot);
  await put(bot, chatId, cards.waitingList(pg, names, Date.now()), { messageId });
  endStep(p.id);
}

/** A WAITING tag for an admin who is not its tagger, or null after redrawing the tapped card. */
async function adminTag(bot, chatId, p, id, messageId, toast) {
  const tag = Number.isInteger(id) ? await repo.get(id) : null;
  // a tag that was not sent is nobody's business yet: an admin is told no more than of one that is not there
  if (!tag || tag.status === 'open' || (tag.status === 'saved' && String(tag.by) !== p.id)) { await toast(GONE, true); return null; }
  if (String(tag.by) === p.id) { await toast('Your own tag is decided by another admin.', true); return null; }
  if (tag.status !== 'waiting') {
    await dropMine(bot, tag, p.id, ['m']);
    const names = await shopTags.namesOfTag(tag, [], bot);
    const drawnOn = await put(bot, chatId, decidedCard(tag, names), { messageId });
    // it says who decided: nothing is left to close on it (when Telegram drew it on a new message, the tapped one is)
    const here = (tag.adminCards || []).filter((c) => c && String(c.a) === p.id && c.m === messageId);
    if (here.length && drawnOn === messageId) await repo.forgetAdminCards(tag.id, here).catch(() => {});
    endStep(p.id);
    return null;
  }
  return tag;
}

/** Was this admin shown the map of this tag? (A waiting tag's position never changes.) */
const sawMap = (tag, adminId) => ((tag && tag.adminCards) || []).some((c) => c && c.k === 'm' && String(c.a) === String(adminId));

/**
 * Redraw an admin's card of a tag. Telegram may answer an edit with a NEW message: that one goes on
 * record too. Another admin may have decided in the same second and closed this card before it was
 * drawn: it is read again, and says so. → the message it stands on, or null when it was decided.
 */
async function putAdmin(bot, chatId, p, tagId, card, at) {
  const id = await put(bot, chatId, card, at);
  if (id !== at.messageId) await recordCard(tagId, p.id, id, 'o');
  const now = await repo.get(tagId).catch(() => null);
  if (!now || now.status === 'waiting') return id;
  await adminTag(bot, chatId, p, tagId, id, async () => {});
  return null;
}

/** A map that says nothing (its card did not come, or it is on no record) is taken back. Telegram did so: the record that this admin saw it goes too, or ⬅ Back would offer an approval without a map. */
async function takeMapBack(bot, chatId, tagId, mapId) {
  if (!mapId) return;
  try { await bot.deleteMessage(chatId, mapId); } catch (_) { return; } // it still stands there: a decision takes it down
  await repo.forgetAdminCards(tagId, [{ a: String(chatId), m: mapId, k: 'm' }]).catch(() => {});
}

/** The opened card. Without the map on this admin's phone it offers no category: a place is never approved unseen. */
async function openCardOf(tag, bot, mask, adminId, mapShown = sawMap(tag, adminId)) {
  const s = await shopTags.settings();
  const near = await shopTags.nearOf(tag, s.nearM);
  const names = await shopTags.namesOfTag(tag, near, bot);
  return cards.adminOpen(tag, { names, near, mask, mapFailed: !mapShown });
}

/** 📍 Open to approve: the tag is read afresh, the map is sent (it cannot be forwarded), then the card. */
async function doOpen(bot, chatId, p, id, messageId, toast) {
  const tag = await adminTag(bot, chatId, p, id, messageId, toast);
  if (!tag) return;
  const mine = (tag.adminCards || []).filter((c) => c && String(c.a) === p.id);
  const fromNotice = mine.some((c) => c.k === 'n' && c.m === messageId);
  let mapId = null;
  try {
    const pos = await repo.positionOf(id);
    if (pos) {
      const form = { protect_content: true };
      if (Number.isFinite(pos.accuracy) && pos.accuracy > 0) form.horizontal_accuracy = Math.min(1500, pos.accuracy);
      const map = await bot.sendLocation(chatId, pos.lat, pos.lng, form);
      mapId = map && map.message_id;
    }
  } catch (e) {
    logger.warn(`shopTagFlow: the map of ${cards.label(id)} could not be sent: ${isTagError(e) ? e.message : 'the send failed'}`);
  }
  // A map that is not on record could not be taken down after a decision: it goes at once.
  if (mapId && !(await recordCard(id, p.id, mapId, 'm'))) { await takeMapBack(bot, chatId, id, mapId); mapId = null; }
  const card = await openCardOf(tag, bot, 0, p.id, !!mapId);
  let cardId;
  try {
    const sent = await bot.sendMessage(chatId, card.text, { reply_markup: card.keyboard, ...(mapId ? { reply_to_message_id: mapId } : {}) });
    cardId = sent && sent.message_id;
  } catch (e) {
    await takeMapBack(bot, chatId, id, mapId); // a map alone says nothing and closes with nothing
    throw e;
  }
  await recordCard(id, p.id, cardId, 'o');
  // Only now: this admin's earlier map and card of the tag, and the waiting list it was opened from
  // (⬅ Waiting tags draws it again). The notice stays: it becomes the record of the decision.
  await dropMine(bot, tag, p.id, ['m', 'o']);
  if (!fromNotice && !mine.some((c) => c.k !== 'b' && c.m === messageId)) await drop(bot, chatId, messageId);
  endStep(p.id);
  // Another admin may have decided while the map was on its way: these two messages were not on
  // record then, so they are closed here.
  const now = await repo.get(id).catch(() => null);
  if (now && now.status !== 'waiting') await adminTag(bot, chatId, p, id, cardId, toast);
}

/** Take this admin's messages of a tag down (its maps; its opened cards too). What is gone leaves the record: a map on record is a map on the phone. */
async function dropMine(bot, tag, adminId, kinds) {
  const gone = [];
  for (const c of (tag && tag.adminCards) || []) {
    if (c && kinds.includes(c.k) && String(c.a) === String(adminId) && await drop(bot, c.a, c.m)) gone.push(c);
  }
  if (gone.length) await repo.forgetAdminCards(tag.id, gone).catch(() => {});
}

async function doDecide(bot, chatId, p, id, messageId, toast, { approve, rev, mask, anyway, reasonIndex }) {
  const tag = await adminTag(bot, chatId, p, id, messageId, toast);
  if (!tag) return;
  let done;
  // An approval and a rejection alike: what was read on the card is what is decided.
  if (tag.rev !== rev) {
    await toast(CHANGED, true);
    await putAdmin(bot, chatId, p, id, await openCardOf(tag, bot, 0, p.id), { messageId });
    return;
  }
  if (approve) {
    if (!sawMap(tag, p.id)) {
      await toast('Its map was not shown to you yet. Open the tag again.', true);
      await putAdmin(bot, chatId, p, id, await openCardOf(tag, bot, 0, p.id), { messageId });
      return;
    }
    const picked = cards.ticksOf(tag.options, mask);
    if (!tag.customerId) { await toast('It needs its customer first.', true); return; }
    if (!picked.length) { await toast('Tick a category first.', true); return; }
    if (!anyway) {
      const gate = require('../services/oldRequestGate');
      const limit = await gate.limitDays();
      const age = gate.ageDaysOf(tag.sentAt);
      if (limit > 0 && age !== null && age >= limit) {
        const names = await shopTags.namesFor([tag.by], bot);
        await putAdmin(bot, chatId, p, id, cards.adminOld(tag, { ageDays: age, mask, names }), { messageId });
        return;
      }
    }
    const live = await shopTags.liveCustomer(tag.customerId);
    if (!live.ok) {
      await toast(live.why === 'unread'
        ? 'The customer list could not be read just now. Nothing was approved. Tap again in a moment.'
        : 'That customer is no longer on the customer list. Tap 👤 Change customer.', true);
      if (anyway) await putAdmin(bot, chatId, p, id, await openCardOf(tag, bot, mask, p.id), { messageId });
      return;
    }
    done = await write(() => repo.approve(id, p.id, { rev, categories: picked }),
      async () => { const t = await repo.get(id); return !!t && t.status === 'approved' && String(t.decidedBy) === p.id; });
  } else {
    const reason = cards.REJECT_REASONS[reasonIndex];
    if (!reason) { await toast('Pick one of the reasons.', true); return; }
    done = await write(() => repo.reject(id, p.id, reason, { rev }),
      async () => { const t = await repo.get(id); return !!t && t.status === 'rejected' && String(t.decidedBy) === p.id; });
  }
  const now = await repo.get(id);
  if (!done) {
    // Another admin was first, or the tag changed: show what is true.
    if (now && now.status === 'waiting') {
      await toast(now.rev === tag.rev ? 'That did not go through. Try again.' : 'This tag changed meanwhile. Check it again.', true);
      await putAdmin(bot, chatId, p, id, await openCardOf(now, bot, 0, p.id), { messageId });
    } else {
      await adminTag(bot, chatId, p, id, messageId, toast);
    }
    return;
  }
  const names = await shopTags.namesOfTag(now, [], bot);
  const drawn = await putAfter(bot, chatId, decidedCard(now, names), { messageId }, { admin: true });
  endStep(p.id);
  // the card that says so is done; the tapped one is not, when Telegram refused it or answered with a new message
  await shopTags.afterDecision(bot, now, drawn ? { chat: chatId, message: drawn } : {});
}

/* ─────────────────────────────── taps ─────────────────────────────── */

async function handleCallback(bot, cq) {
  const data = String((cq && cq.data) || '');
  if (!data.startsWith(`${NS}:`)) return false;
  const uid = String(cq.from.id);
  const chatId = cq.message && cq.message.chat && cq.message.chat.id;
  const messageId = cq.message && cq.message.message_id;
  const parts = data.split(':');
  const verb = parts[1];
  const left = _left.get(uid); // as it stands at the tap
  let answered = false;
  let thenHome = false;
  const toast = async (text, alert = false) => {
    if (answered) return;
    answered = true;
    try { await bot.answerCallbackQuery(cq.id, text ? { text, show_alert: !!alert } : undefined); } catch (_) { /* a stale query */ }
  };

  if (verb === 'menu') {
    // Screen 1's own way out: the Share button and its line come down, THEN the card becomes the
    // menu. From screen 2 (`menu:<id>`) the tag forgets this message: what it becomes is not its card.
    await inTurn(uid, async () => {
      const id = parseInt(parts[2], 10);
      if (Number.isInteger(id)) {
        await shortly((async () => {
          const tag = await repo.get(id);
          if (tag && String(tag.by) === uid && tag.ui && tag.ui.card === messageId) await repo.setUi(id, { card: null });
        })().catch(() => {}));
      } else {
        await leaveScreen1(bot, chatId, uid, messageId, { sure: true });
      }
      endStep(uid);
    });
    drew(chatId, messageId, 0); // the menu, and whatever is opened from it
    await require('../controllers/telegramController').handleCallbackQuery(bot, { ...cq, data: 'act:__back__' });
    return true;
  }
  if (verb === 'home') { await toast(); await start(bot, chatId, uid, messageId); return true; }
  if (verb === 'pz') { await closeMessage(bot, chatId, messageId, toast); return true; } // ✖ Close on a map or a list of places

  await inTurn(uid, () => guarded(bot, chatId, verb, async () => {
    if (String(chatId) !== uid) { await toast(ONLY_PRIVATE, true); return; }
    const p = await shopTags.person(uid);
    const closed = await closedLine(p);
    if (closed) { await toast(closed, true); return; }
    const id = parseInt(parts[2], 10);
    const admin = () => (p.isAdmin ? true : (toast(ADMIN_ONLY, true), false));
    // the second of two quick taps: the receipt stays on the phone
    if (ENDING.has(verb) && _ended.get(uid) === messageId) { await toast('That is done already.'); return; }

    switch (verb) {
      /* the tagger's lists */
      case 'ms': await leaveScreen1(bot, chatId, uid, messageId); await showSaved(bot, chatId, p, parts[2], messageId); break;
      case 'mt': await leaveScreen1(bot, chatId, uid, messageId); await showSent(bot, chatId, p, parts[2], messageId); break;
      case 'sa': if (await doSendAll(bot, chatId, p, messageId, toast)) await leaveScreen1(bot, chatId, uid, messageId); break;
      case 'o':
      case 'v': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (tag) await showTag(bot, chatId, p, tag, { messageId });
        break;
      }
      /* screen 2 */
      case 'cp':
      case 'cs':
      case 'cx':
      case 'cr':
      case 'cc': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        if (verb === 'cs') { await makeRoom(bot, uid, messageId); await toast(TYPE_A_NAME); }
        const s = sessionStore.get(uid);
        const q = verb === 'cp' && s && s.type === SESSION_TYPE && s.tagId === id ? (s.q || '') : '';
        const read = await showWho(bot, chatId, p, tag, { messageId, page: verb === 'cp' ? parseInt(parts[3], 10) || 0 : 0, q });
        if (!read && verb === 'cr') await toast(STILL_UNREAD, true);
        break;
      }
      case 'c': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        const customerId = parts.slice(3).join(':');
        const l = await shopTags.customerList(p);
        const c = l.kind === 'list' && l.customers.find((x) => String(x.customer_id) === customerId);
        if (!c) { await toast('That customer is not on your list any more.', true); await showWho(bot, chatId, p, tag, { messageId }); break; }
        const ok = await write(() => repo.setCustomer(id, uid, { customerId: c.customer_id, customerName: c.name }),
          async () => ((await repo.get(id)) || {}).customerId === c.customer_id);
        const now = await mySaved(bot, chatId, p, id, messageId);
        if (ok && now) await showCheck(bot, chatId, p, now, { messageId });
        else if (now) await toast('That did not go through. Tap the customer again.', true);
        break;
      }
      case 'nc':
      case 'lt': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        const kind = verb === 'nc' ? 'new' : 'later';
        await makeRoom(bot, uid, messageId);
        const cardId = await put(bot, chatId, cards.shopPrompt(tag, kind), { messageId, of: id });
        armStep(uid, chatId, kind === 'new' ? 'shop_new' : 'shop_later', { tagId: id, cardId });
        break;
      }
      /* screen 3 */
      case 'h': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        const name = (tag.options || [])[parseInt(parts[3], 10)];
        if (!name) { await showCheck(bot, chatId, p, tag, { messageId }); break; }
        const had = (tag.hint || []).includes(name);
        await write(() => repo.toggleHint(id, uid, name), async () => (((await repo.get(id)) || {}).hint || []).includes(name) !== had);
        const now = await mySaved(bot, chatId, p, id, messageId);
        if (now) await showCheck(bot, chatId, p, now, { messageId });
        break;
      }
      case 's': await doSend(bot, chatId, p, id, messageId, toast); break;
      case 'os': await doOwnSave(bot, chatId, p, id, messageId, toast); break;
      case 'sv': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        // the next shop: a new screen 1 at the bottom, once this turn's lock is released
        if (p.isAdmin && tag.customerId && pickedOf(tag).length) {
          // an admin's finished tag: "Save this" makes the place, as ✅ Save does
          thenHome = await doOwnSave(bot, chatId, p, id, messageId, toast, { next: false });
          break;
        }
        const lineId = await put(bot, chatId, { text: cards.keptLine(tag, { isAdmin: p.isAdmin }), keyboard: { inline_keyboard: [] } }, { messageId, of: id });
        if (tag.ui && tag.ui.line !== lineId) await drop(bot, chatId, tag.ui.line);
        await dropAck(bot, chatId, tag.ui && tag.ui.ack);
        await endShareAgain(bot, chatId, tag);
        await repo.setUi(id, { card: null, ack: null, kb: null, line: lineId }).catch(() => {});
        _ended.set(uid, lineId); // a second tap opens no second tile
        thenHome = true;
        break;
      }
      case 'pn': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        await makeRoom(bot, uid, messageId);
        const cardId = await put(bot, chatId, cards.placePrompt(tag), { messageId, of: id });
        armStep(uid, chatId, 'place', { tagId: id, cardId });
        break;
      }
      case 'px': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        await write(() => repo.setPlaceName(id, uid, ''), async () => !((await repo.get(id)) || tag).placeName);
        const now = await mySaved(bot, chatId, p, id, messageId);
        if (now) await showCheck(bot, chatId, p, now, { messageId });
        break;
      }
      case 'ps': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        // what was opened after this tap, while it was on its way, stands: the later tap wins, as at the tile
        if (wentOn(uid)) break;
        // Mark Attendance would take the position that comes next: it ends here, as when the tile is opened
        const other = sessionStore.get(uid);
        if (other && /^attendance/.test(String(other.type))) await require('../services/sessionJanitor').leaveFlow(bot, uid, messageId);
        let armed;
        await _ending.get(uid); // as at the tile: an earlier end must not fall on this wait
        try { armed = await repo.armPosition(id, uid); } catch (e) {
          if (!isTagError(e) || e.kind !== 'unknown') throw e;
          await toast('That did not go through. Tap 📡 Share again once more.', true); // nothing was to be saved by this tap
          break;
        }
        if (!armed) { await showTag(bot, chatId, p, tag, { messageId }); break; }
        if (wentOn(uid)) { await endWait(uid); break; }
        _ending.delete(uid);
        // only this tag waits for a position now: the tile's two messages, if they stand, would say otherwise
        await takeScreen1Down(bot, chatId, uid);
        await drop(bot, chatId, tag.ui && tag.ui.kb);
        await dropAgainLine(bot, chatId, uid);
        _again.set(uid, null);
        const line = cards.keyboardLine(true);
        const kbMsg = await bot.sendMessage(chatId, line.text, { reply_markup: line.keyboard });
        _again.set(uid, (kbMsg && kbMsg.message_id) || null);
        await repo.setUi(id, { kb: kbMsg && kbMsg.message_id, card: messageId }).catch(() => {});
        if (wentOn(uid)) await leaveTile(bot, chatId, uid, wentOn(uid).on);
        break;
      }
      case 'd': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (tag) { await put(bot, chatId, cards.deleteAsk(tag), { messageId, of: id }); endStep(uid); }
        break;
      }
      case 'dy': {
        const tag = await mySaved(bot, chatId, p, id, messageId);
        if (!tag) break;
        const gone = await write(() => repo.del(id, uid), async () => !(await repo.get(id)));
        if (!gone) { if (await mySaved(bot, chatId, p, id, messageId)) await toast('It is not deleted yet. Tap again.', true); break; }
        await settleEarlier(bot, chatId, tag, `🗑 ${cards.label(id)} deleted.`, messageId);
        _ended.set(uid, await putAfter(bot, chatId, { text: `🗑 ${cards.label(id)} deleted. Nothing was sent.`, keyboard: cards.nextLine().keyboard }, { messageId }));
        endStep(uid);
        break;
      }
      /* the tagger's own waiting tag */
      case 'tw': {
        const tag = await myWaiting(bot, chatId, p, id, messageId);
        if (tag) { await put(bot, chatId, cards.waitingMine(tag, waitingFacts(p, tag)), { messageId }); endStep(uid); }
        break;
      }
      case 'tn': {
        const tag = await myUnnamed(bot, chatId, p, id, messageId, toast);
        if (!tag) break;
        if (parts[4] === 's') { await makeRoom(bot, uid, messageId); await toast(TYPE_A_NAME); }
        const s = sessionStore.get(uid);
        const q = parts[4] === 'x' ? '' : (s && s.type === SESSION_TYPE && s.step === 'tn' && s.tagId === id ? (s.q || '') : '');
        if (!(await showNamePicker(bot, chatId, p, tag, 'tn', { messageId, page: parseInt(parts[3], 10) || 0, q }))) await toast(STILL_UNREAD, true);
        break;
      }
      case 'ty': {
        const tag = await myUnnamed(bot, chatId, p, id, messageId, toast);
        if (!tag) break;
        const now = await doName(bot, chatId, p, tag, parseInt(parts[3], 10), parts.slice(4).join(':'), toast);
        if (now) { await put(bot, chatId, cards.waitingMine(now, waitingFacts(p, now)), { messageId }); endStep(uid); }
        break;
      }
      /* the admin */
      case 'wl': if (admin()) { await leaveScreen1(bot, chatId, uid, messageId); await showWaitingList(bot, chatId, p, parts[2], messageId); } break;
      case 'wb': {
        if (!admin()) break;
        // The opened card goes with its map, and the list is a message of its OWN: the card stays on
        // record, and a decision by another admin would be written over whatever it had become.
        const tag = Number.isInteger(id) ? await repo.get(id) : null;
        await dropMine(bot, tag, uid, ['m']);
        await showWaitingList(bot, chatId, p, _listPage.get(uid) || 0, null);
        // a second tap on the card that just went draws no second list; one too old to go keeps its words and loses its buttons
        if (await dropOrStrip(bot, chatId, messageId)) _ended.set(uid, messageId);
        break;
      }
      case 'ao': if (admin()) await doOpen(bot, chatId, p, id, messageId, toast); break;
      case 'av': {
        if (!admin()) break;
        const tag = await adminTag(bot, chatId, p, id, messageId, toast);
        if (!tag) break;
        // ticked on a card drawn before the customer changed: say so, and tick nothing
        const old = parts[4] !== undefined && parseInt(parts[4], 10) !== tag.rev;
        if (old) await toast(CHANGED, true);
        await putAdmin(bot, chatId, p, id, await openCardOf(tag, bot, old ? 0 : cards.textToMask(parts[3]), uid), { messageId });
        endStep(uid);
        break;
      }
      case 'ok':
      case 'oy':
        if (admin()) {
          await doDecide(bot, chatId, p, id, messageId, toast,
            { approve: true, rev: parseInt(parts[3], 10), mask: cards.textToMask(parts[4]), anyway: verb === 'oy' });
        }
        break;
      case 'ar': {
        if (!admin()) break;
        const tag = await adminTag(bot, chatId, p, id, messageId, toast);
        if (tag) { await putAdmin(bot, chatId, p, id, cards.adminRejectAsk(tag), { messageId }); endStep(uid); }
        break;
      }
      case 'ax':
        if (admin()) await doDecide(bot, chatId, p, id, messageId, toast, { approve: false, rev: parseInt(parts[4], 10), reasonIndex: parseInt(parts[3], 10) });
        break;
      case 'an': {
        if (!admin()) break;
        const tag = await adminTag(bot, chatId, p, id, messageId, toast);
        if (!tag) break;
        if (parts[4] === 's') { await makeRoom(bot, uid, messageId); await toast(TYPE_A_NAME); }
        const s = sessionStore.get(uid);
        const q = parts[4] === 'x' ? '' : (s && s.type === SESSION_TYPE && s.step === 'an' && s.tagId === id ? (s.q || '') : '');
        if (!(await showNamePicker(bot, chatId, p, tag, 'an', { messageId, page: parseInt(parts[3], 10) || 0, q }))) await toast(STILL_UNREAD, true);
        break;
      }
      case 'ay': {
        if (!admin()) break;
        const tag = await adminTag(bot, chatId, p, id, messageId, toast);
        if (!tag) break;
        const now = await doName(bot, chatId, p, tag, parseInt(parts[3], 10), parts.slice(4).join(':'), toast);
        if (now) { await putAdmin(bot, chatId, p, id, await openCardOf(now, bot, 0, uid), { messageId }); endStep(uid); }
        break;
      }
      default:
        // what can be done with an approved place, and 🔔 Remind admins
        if (!(await require('./shopPlacesFlow').handle(bot, { verb, parts, chatId, uid, messageId, p, toast }))) {
          await toast('That button is from an earlier version of this screen.', true);
        } else if (verb === 'pl') {
          await leaveScreen1(bot, chatId, uid, messageId);
        }
    }
    await toast();
  }, { left }));
  if (thenHome) await start(bot, chatId, uid, null);
  return true;
}

/* ─────────────────────────────── typed steps ─────────────────────────────── */

/**
 * A typed line. Taken only while one of this flow's typed steps waits, in the person's own chat,
 * and never a slash command or a line of the bot's own typed script (that goes to its own door).
 */
async function handleText(bot, msg) {
  const uid = String((msg && msg.from && msg.from.id) || '');
  const chatId = msg && msg.chat && msg.chat.id;
  const live = sessionStore.get(uid);
  if (!live || live.type !== SESSION_TYPE || String(chatId) !== String(live.chatId) || !TYPED_STEPS.has(live.step)) return false;
  const text = String((msg && msg.text) || '').trim();
  if (!text) return false;
  if (approvalWaits(uid, live.armedAt || 0)) return false;
  const cancel = CANCEL_RE.test(text);
  if (!cancel && await leftToTheBot(uid, live.step, text)) return false;
  const taken = await inTurn(uid, () => guarded(bot, chatId, `typed ${live.step}`, async () => {
    const s = sessionStore.get(uid);
    // the line before it (or a tap) was this step's answer: this one is an ordinary line of the chat
    if (!s || s.type !== SESSION_TYPE || !TYPED_STEPS.has(s.step)) return false;
    const p = await shopTags.person(uid);
    const closed = await closedLine(p);
    if (closed) { endStep(uid); await say(bot, chatId, closed); return; }
    const id = s.tagId;
    const at = { fresh: true, oldId: s.cardId };
    if (s.step === 'an' || s.step === 'tn') {
      const tag = await repo.get(id);
      const mine = tag && tag.status === 'waiting' && (s.step === 'an' ? (p.isAdmin && String(tag.by) !== uid) : String(tag.by) === uid);
      if (!mine) { endStep(uid); await say(bot, chatId, 'That tag is no longer waiting for its customer.'); return; }
      if (s.step === 'tn' && tag.customerId) { // an admin named it while the person was typing
        endStep(uid);
        await put(bot, chatId, cards.waitingMine(tag, waitingFacts(p, tag)), at);
        return;
      }
      if (cancel) {
        endStep(uid);
        if (s.step === 'an') await putAdmin(bot, chatId, p, id, await openCardOf(tag, bot, 0, uid), at);
        else await put(bot, chatId, cards.waitingMine(tag, waitingFacts(p, tag)), at);
        return;
      }
      await showNamePicker(bot, chatId, p, tag, s.step, { ...at, q: [...text].slice(0, 40).join('') });
      return;
    }
    const tag = await repo.get(id);
    if (!tag || String(tag.by) !== uid || tag.status !== 'saved') { endStep(uid); await say(bot, chatId, 'That tag is no longer open. Nothing was changed.'); return; }
    if (cancel) {
      // one step back where there is one: the check card, the customer list, the whole list after a search
      const back = tag.customerId || tag.shopName || s.q || (NAME_STEPS.has(s.step) && shopTags.hasCustomerList(p));
      if (back) { await showTag(bot, chatId, p, tag, at); return; }
      // "Whose shop is this?" was left: the tag stays saved, and what is typed next is not its answer
      endStep(uid);
      const lineId = await put(bot, chatId, { text: cards.keptLine(tag, { isAdmin: p.isAdmin }), keyboard: { inline_keyboard: [] } }, { ...at, of: id });
      await dropAck(bot, chatId, tag.ui && tag.ui.ack);
      await repo.setUi(id, { card: null, ack: null, line: lineId }).catch(() => {});
      await sayNext(bot, chatId, p);
      return;
    }
    if (s.step === 'who') { await showWho(bot, chatId, p, tag, { ...at, q: [...text].slice(0, 40).join('') }); return; }
    const name = text.replace(/\s+/g, ' '); // two lines of a signboard are one name
    if (s.step === 'place') {
      if ([...name].length > 60) { await say(bot, chatId, 'That is too long: 60 characters at most. Type it again.'); return; }
      const named = await write(() => repo.setPlaceName(id, uid, name), async () => ((await repo.get(id)) || {}).placeName === name);
      const now = await repo.get(id);
      if (!named && now && now.status === 'saved') { await say(bot, chatId, TYPE_AGAIN); return; } // the step stays open
      if (now && now.status === 'saved') await showCheck(bot, chatId, p, now, at);
      return;
    }
    // shop_new · shop_later
    if ([...name].length > 80) { await say(bot, chatId, 'That is too long: 80 characters at most. Type it again.'); return; }
    const kind = s.step === 'shop_new' ? 'new' : 'later';
    const kept = await write(() => repo.setShop(id, uid, { shopName: name, shopKind: kind }), async () => ((await repo.get(id)) || {}).shopName === name);
    const now = await repo.get(id);
    if (!kept && now && now.status === 'saved') { await say(bot, chatId, TYPE_AGAIN); return; } // the step stays open
    if (now && now.status === 'saved') await showCheck(bot, chatId, p, now, at);
  }, { typed: true }));
  return taken !== false;
}

module.exports = {
  /** The small helpers shopPlacesFlow shares (the second half of this flow). */
  ui: { say, drop, put, putAfter, write, myWaiting, waitingFacts },
  start, leaveTile, handleCallback, handleText, handleLocation, SESSION_TYPE,
  _internals: { refusalOf, write, failureLine, isScriptLine, screen1: _screen1, ended: _ended, drawn: _drawn, TYPED_STEPS, FRESH_MS, WINDOWS, setTurnMs: (ms) => { _turnMs = ms; }, setMenuMs: (ms) => { _menuMs = ms; } },
};
