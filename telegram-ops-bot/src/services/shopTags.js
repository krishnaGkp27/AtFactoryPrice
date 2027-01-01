'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop: the rules that are not the database's own, and the
 * messages that follow a move (BUSINESS_RULES 30).
 *
 * The database decides what a tag may do (src/repositories/shopTagsRepository:
 * the status line, who tagged, the rev). What it cannot know lives here:
 *
 *   - who is an ADMIN: an id of Railway ADMIN_IDS, never a Users-sheet role;
 *   - who may tag, and which customers that person is shown (rule 19:
 *     their own area; a marketer or salesman is shown none);
 *   - that a customer is a live row of the Customers tab (read afresh);
 *   - the product categories a tag is offered;
 *   - who is told what, once: the admins of a waiting tag, every admin's
 *     card after a decision, the person who tagged.
 *
 * A position never passes through this file.
 */

const config = require('../config');
const logger = require('../utils/logger');
const repo = require('../repositories/shopTagsRepository');
const cards = require('./shopTagCards');

const BUNDLE_FROM = 3; // one Send of this many tags = ONE message an admin

/* ─────────────────────────────── who ─────────────────────────────── */

/** An id of Railway ADMIN_IDS. Never `auth.isAdmin`: a Users-sheet admin is an employee here. */
function isRailwayAdmin(id) {
  return (config.access.adminIds || []).map(String).includes(String(id));
}

/** Every Railway admin but the ids given. */
function adminsExcept(except = []) {
  const skip = new Set((except || []).map(String));
  return (config.access.adminIds || []).map(String).filter((id) => !skip.has(id));
}

/**
 * The person at the tile. Throws when the Users sheet cannot be read (the caller says
 * "not available": a failed read is never "not allowed").
 * @returns {Promise<{id:string, isAdmin:boolean, user:object|null, allowed:boolean, fieldRole:boolean}>}
 */
async function person(userId) {
  const id = String(userId);
  const isAdmin = isRailwayAdmin(id);
  const usersRepository = require('../repositories/usersRepository');
  const auth = require('../middlewares/auth');
  const fieldRoles = require('./fieldRoles');
  let user = null;
  try {
    user = await usersRepository.findByUserId(id);
  } catch (e) {
    if (!isAdmin) throw e; // an admin needs no Users row
  }
  const active = !!user && auth.isActiveRow(user);
  return {
    id,
    isAdmin,
    user,
    allowed: isAdmin || active,
    fieldRole: !isAdmin && active && fieldRoles.isFieldRole(user.role),
  };
}

/* ─────────────────────────────── settings ─────────────────────────────── */

let _lastEnabled = null;

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

const OFF_WORDS = ['off', 'no', 'none', 'false', 'zero', 'disabled'];

/**
 * Is tagging switched on (Settings SHOP_TAG_ENABLED)? Read strictly: while the
 * Settings sheet cannot be read the last value read stands, and until it was
 * read once in this process the answer is null = not known, which every caller
 * treats as "not available" (a feature switched off for a restore stays off
 * through an outage and a restart; a lenient read would answer the in-code
 * default, which is on). An empty cell, or a word that is not one of "off", is on.
 * @returns {Promise<boolean|null>}
 */
async function enabled() {
  const settingsRepository = require('../repositories/settingsRepository');
  try {
    const s = await settingsRepository.getAllStrict();
    const v = s.SHOP_TAG_ENABLED;
    _lastEnabled = !(OFF_WORDS.includes(String(v === undefined || v === null ? '' : v).trim().toLowerCase()) || num(v, 1) === 0);
  } catch (_) { /* the last value read stands */ }
  return _lastEnabled;
}

/** The feature's numbers. Never throws (the plain Settings read answers its defaults). */
async function settings() {
  const settingsRepository = require('../repositories/settingsRepository');
  let s = {};
  try { s = await settingsRepository.getAll(); } catch (_) { s = {}; }
  return {
    nearM: Math.max(0, num(s.SHOP_TAG_NEAR_M, 50)),
    roughM: Math.max(0, num(s.SHOP_TAG_ROUGH_M, 100)),
    draftDays: Math.max(1, num(s.SHOP_TAG_DRAFT_DAYS, 14)),
    decidedDays: Math.max(0, num(s.SHOP_TAG_DECIDED_DAYS, 30)),
    reminderHour: Math.min(17, Math.max(6, num(s.SHOP_TAG_REMINDER_HOUR, 9))),
  };
}

/* ─────────────────────────────── customers ─────────────────────────────── */

/** A customer id a chip can carry: with the tag's number the button's data must stay within 64 bytes. */
const ID_BYTES = 40;

const isActiveCustomer = (c) => !!c && !!c.name && !!c.customer_id
  && String(c.status || 'Active').trim().toLowerCase() === 'active';

/** The active customers a chip can be drawn for. An id too long for a button is logged, never drawn. */
function pickable(all) {
  return all.filter((c) => {
    if (!isActiveCustomer(c)) return false;
    if (Buffer.byteLength(String(c.customer_id)) <= ID_BYTES) return true;
    logger.warn('shopTags: a customer id is longer than a button can carry; that customer is not offered');
    return false;
  });
}

/**
 * The customers a person is shown on "Whose shop is this?" (rule 19).
 *   - a marketer or salesman: none, also when their Users row carries a store;
 *   - an employee: the customers of their own area (their stores, and the stores of the same
 *     city once the Locations register places them); no store = none;
 *   - an admin: every active customer.
 * Throws when Users or Customers cannot be read: the card then says so, never "nobody".
 * @returns {Promise<{kind:'list', customers:object[]}|{kind:'none'}>}
 */
async function customerList(p) {
  if (!p || p.fieldRole) return { kind: 'none' };
  const customersRepository = require('../repositories/customersRepository');
  const all = pickable(await customersRepository.getAll());
  if (p.isAdmin) return { kind: 'list', customers: all };
  const transferAudience = require('./transferAudience');
  const customerScope = require('./customerScope');
  const area = await transferAudience.areaOf(p.id);
  if (area === null) return { kind: 'list', customers: all };
  if (!area.size) return { kind: 'none' };
  const stores = [...area.values()];
  return { kind: 'list', customers: all.filter((c) => stores.some((s) => customerScope.inStore(c, s))) };
}

const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' });

/**
 * The order of the list: customers with no place yet first, then those already tagged; A to Z
 * inside each group. An order only: nothing is chosen for the person (rule 2).
 */
function orderCustomers(customers, counts = {}) {
  const fresh = [];
  const tagged = [];
  for (const c of customers || []) ((counts[c.customer_id] || 0) > 0 ? tagged : fresh).push(c);
  return [...fresh.sort(byName), ...tagged.sort(byName)];
}

/** A typed part of a name narrows the list (the name or an alias, case ignored). */
function searchCustomers(customers, q) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return customers || [];
  return (customers || []).filter((c) => String(c.name).toLowerCase().includes(needle)
    || (c.aliases || []).some((a) => String(a).toLowerCase().includes(needle)));
}

/**
 * The customer's row as it stands NOW, for a decision. The cache is dropped first, so this is a
 * fresh read; a failed read is `unread` (approve nothing, say try again), a row that is missing,
 * merged, rejected, inactive or pending is `gone`.
 * @returns {Promise<{ok:true, customer:object}|{ok:false, why:'unread'|'gone'}>}
 */
async function liveCustomer(customerId) {
  const customersRepository = require('../repositories/customersRepository');
  const want = String(customerId || '').trim();
  if (!want) return { ok: false, why: 'gone' };
  let all;
  try {
    customersRepository.invalidateCache();
    all = await customersRepository.getAll();
  } catch (_) {
    return { ok: false, why: 'unread' };
  }
  const c = all.find((x) => String(x.customer_id).trim() === want);
  return isActiveCustomer(c) ? { ok: true, customer: c } : { ok: false, why: 'gone' };
}

/* ─────────────────────────────── categories ─────────────────────────────── */

const MAX_OPTIONS = 24;

/** The product categories a tag is offered: the house list, then the sheet's own labels. */
async function categories() {
  let list = [];
  try {
    list = await require('../repositories/designCategoriesRepository').listCategories();
  } catch (_) { list = []; }
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const name = String(raw || '').trim();
    if (!name || name.length > 24 || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
    if (out.length >= MAX_OPTIONS) break;
  }
  return out.length ? out : ['Cashmere', 'Chinos', 'Gaberdine', 'Senator', 'TR'];
}

/* ─────────────────────────────── names ─────────────────────────────── */

/**
 * Display names for Telegram ids. `approver: true` gives rule 27's form for the ids a record
 * names as its decider (a Users-sheet name alone, any other name with the number beside it).
 * Never throws.
 */
async function namesFor(ids, bot, { approver = false } = {}) {
  const approvalCards = require('./approvalCards');
  const out = {};
  for (const id of [...new Set((ids || []).filter(Boolean).map(String))]) {
    try {
      const who = await approvalCards.lookupUser(id, bot || undefined);
      out[id] = approver ? (approvalCards.approverText(who) || id) : (who.name || id);
    } catch (_) { out[id] = id; }
  }
  return out;
}

/** The names a tag's cards need: its tagger, its decider (approver form), the taggers near it. */
async function namesOfTag(tag, near, bot) {
  const plain = await namesFor([tag.by, ...(near || []).map((n) => n.by)], bot);
  const deciders = tag.decidedBy ? await namesFor([tag.decidedBy], bot, { approver: true }) : {};
  // a tagger who is also the decider keeps the plain name under their id
  return { ...deciders, ...plain, ...(tag.decidedBy && tag.decidedBy !== tag.by ? deciders : {}) };
}

/** The tags near this one (same customer), or [] when that cannot be worked out: a flag, never a refusal. */
async function nearOf(tag, nearM) {
  if (!tag || !tag.customerId || !(nearM > 0)) return [];
  try {
    return await repo.near(tag.id, nearM);
  } catch (e) {
    logger.warn(`shopTags: near ${cards.label(tag.id)}: ${e && e.message}`);
    return [];
  }
}

/* ─────────────────────────────── messages that follow a move ─────────────────────────────── */

function markSheetDirty() {
  try { require('./shopTagSheet').markDirty(); } catch (_) { /* the snapshot is best effort */ }
}

/**
 * Tell every other admin that tags wait. Claimed first (so the tick and a live Send never both
 * send), recorded per card, and released when NOBODY could be reached, so the tick tries again.
 * Three tags or more of one person = ONE message an admin. Never throws.
 * @param {object} bot
 * @param {object[]} tags waiting tag views, all of one tagger
 * @returns {Promise<{claimed:number, reached:number}>}
 */
async function tellAdminsWaiting(bot, tags) {
  const out = { claimed: 0, reached: 0 };
  if (!bot || !tags || !tags.length) return out;
  let claimed = [];
  try {
    claimed = await repo.claimAdminsTold(tags.map((t) => t.id));
  } catch (e) {
    logger.warn(`shopTags: admins' cards not claimed: ${e && e.message}`);
    return out;
  }
  const mine = tags.filter((t) => claimed.includes(t.id));
  out.claimed = mine.length;
  if (!mine.length) return out;
  const admins = adminsExcept([mine[0].by]);
  try {
    const s = await settings();
    if (mine.length >= BUNDLE_FROM) {
      const names = await namesFor([mine[0].by], bot);
      const card = cards.adminBundle(mine.length, names[mine[0].by]);
      for (const a of admins) {
        try { await bot.sendMessage(a, card.text, { reply_markup: card.keyboard }); out.reached += 1; }
        catch (e) { logger.warn(`shopTags: bundle to admin failed: ${e && e.message}`); }
      }
    } else {
      for (const tag of mine) {
        const near = await nearOf(tag, s.nearM);
        const names = await namesOfTag(tag, near, bot);
        const card = cards.adminNotice(tag, { names, near });
        for (const a of admins) {
          try {
            const sent = await bot.sendMessage(a, card.text, { reply_markup: card.keyboard });
            out.reached += 1;
            if (sent && sent.message_id) await repo.addAdminCard(tag.id, { a, m: sent.message_id, k: 'n' }).catch(() => {});
          } catch (e) { logger.warn(`shopTags: card to admin failed: ${e && e.message}`); }
        }
      }
    }
  } catch (e) {
    logger.warn(`shopTags: admins' cards: ${e && e.message}`);
  }
  if (!out.reached && admins.length) {
    try { await repo.releaseAdminsTold(mine.map((t) => t.id)); } catch (_) { /* the claim stands; the tag is in the waiting list */ }
  }
  return out;
}

/**
 * 🔔 The tagger reminds: every other admin is sent the tag's card again, headed by who asks. The
 * right to remind was taken before (repo.remind: once a day a tag). Never throws.
 * @returns {Promise<number>} the admins reached
 */
async function remindAdmins(bot, tag) {
  let reached = 0;
  try {
    const s = await settings();
    const near = await nearOf(tag, s.nearM);
    const names = await namesOfTag(tag, near, bot);
    const card = cards.adminNotice(tag, { names, near, again: true, now: Date.now() });
    for (const a of adminsExcept([tag.by])) {
      try {
        const sent = await bot.sendMessage(a, card.text, { reply_markup: card.keyboard });
        reached += 1;
        if (sent && sent.message_id) await repo.addAdminCard(tag.id, { a, m: sent.message_id, k: 'n' }).catch(() => {});
      } catch (e) { logger.warn(`shopTags: reminder to an admin failed: ${e && e.message}`); }
    }
  } catch (e) { logger.warn(`shopTags: reminder: ${e && e.message}`); }
  return reached;
}

/** Tell the person who tagged what was decided, once. Never throws. */
async function tellTagger(bot, tag) {
  if (!bot || !tag || tag.ownAdmin) return false;
  let mine = false;
  try { mine = await repo.claimTaggerTold(tag.id); } catch (_) { return false; }
  if (!mine) return false;
  try {
    const names = await namesOfTag(tag, [], bot);
    await bot.sendMessage(tag.by, cards.taggerNotice(tag, names), { reply_markup: { inline_keyboard: [] } });
    return true;
  } catch (e) {
    logger.warn(`shopTags: notice to the tagger failed: ${e && e.message}`);
    try { await repo.releaseTaggerTold(tag.id); } catch (_) { /* it stays claimed: the decision is on their list */ }
    return false;
  }
}

/** Tell the other admins that an admin saved an own tag, once. Never throws. */
async function tellAdminsOwnSave(bot, tag) {
  if (!bot || !tag) return 0;
  let claimed = [];
  try { claimed = await repo.claimAdminsTold([tag.id]); } catch (_) { return 0; }
  if (!claimed.length) return 0;
  const admins = adminsExcept([tag.by]);
  let reached = 0;
  try {
    const names = await namesFor([tag.by], bot);
    const text = cards.ownSavedNotice(tag, names);
    for (const a of admins) {
      try { await bot.sendMessage(a, text, { reply_markup: { inline_keyboard: [] } }); reached += 1; }
      catch (e) { logger.warn(`shopTags: own-save notice failed: ${e && e.message}`); }
    }
  } catch (e) { logger.warn(`shopTags: own-save notice: ${e && e.message}`); }
  if (!reached && admins.length) { try { await repo.releaseAdminsTold([tag.id]); } catch (_) { /* stays claimed */ } }
  return reached;
}

/**
 * After an admin decided: every OTHER card of the tag loses its buttons and says who decided,
 * every map message of it comes down, the tagger is told, the snapshot is marked.
 * `skip` = { chat, message }: the card the deciding admin tapped (the flow redraws that one).
 * Never throws.
 */
async function afterDecision(bot, tag, skip = {}) {
  if (!tag) return;
  try {
    const names = await namesOfTag(tag, [], bot);
    const text = cards.decidedText(tag, names);
    for (const c of tag.adminCards || []) {
      if (!c || !c.a || !c.m) continue;
      if (String(c.a) === String(skip.chat) && String(c.m) === String(skip.message)) continue;
      try {
        if (c.k === 'm') await bot.deleteMessage(c.a, c.m);
        else await bot.editMessageText(text, { chat_id: c.a, message_id: c.m, reply_markup: { inline_keyboard: [] } });
      } catch (_) { /* gone, or too old to edit */ }
    }
  } catch (e) { logger.warn(`shopTags: after a decision: ${e && e.message}`); }
  await tellTagger(bot, tag);
  markSheetDirty();
}

/** The number of waiting tags for a screen that must not wait on it: n, or null when it cannot be asked. */
async function waitingCountWithin(ms = 2000) {
  if (!repo.available()) return 0;
  let timer;
  try {
    return await Promise.race([
      repo.waitingCount(),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); if (timer.unref) timer.unref(); }),
    ]);
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A merged customer's tags and places take the surviving customer (called after a merge).
 * Never throws and never fails the merge.
 */
async function onCustomersMerged(fromId, toId, toName) {
  try {
    if (!repo.available()) return 0;
    const n = await repo.reassignCustomer(String(fromId), String(toId), String(toName || ''));
    if (n) markSheetDirty();
    return n;
  } catch (e) {
    logger.warn(`shopTags: a merged customer's tags were not moved: ${e && e.message}`);
    return 0;
  }
}

module.exports = {
  BUNDLE_FROM,
  isRailwayAdmin, adminsExcept, person, enabled, settings,
  customerList, orderCustomers, searchCustomers, liveCustomer, categories,
  namesFor, namesOfTag, nearOf,
  tellAdminsWaiting, remindAdmins, tellTagger, tellAdminsOwnSave, afterDecision, markSheetDirty,
  waitingCountWithin, onCustomersMerged,
  _internals: { isActiveCustomer, resetEnabled: () => { _lastEnabled = null; } },
};
