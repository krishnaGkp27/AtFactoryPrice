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
  // staff without a row of their own (Railway EMPLOYEE_IDS) may tag too; a row that says inactive wins
  const byEnv = !user && ((config.access && config.access.employeeIds) || []).map(String).includes(id);
  return {
    id,
    isAdmin,
    user,
    allowed: isAdmin || active || byEnv,
    fieldRole: !isAdmin && active && fieldRoles.isFieldRole(user.role),
  };
}

/**
 * An error in a few words, for the log. Never an answer of Telegram that could not be read: its
 * message repeats the whole answer, and the card of an opened tag is a reply to its map.
 */
function reasonOf(e) {
  const m = String((e && e.message) || 'failed').split(/[{[\n]/)[0].trim();
  return m.slice(0, 160) || 'failed';
}

/* ─────────────────────────────── settings ─────────────────────────────── */

/** The Settings map as it was last READ in this process (null = never yet). */
let _lastMap = null;

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const within = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const DAYS_MAX = 3650;

/**
 * Read strictly: while the Settings sheet cannot be read the last map read stands. A lenient read
 * would answer the in-code defaults: a feature switched off would come on, and a saved tag the
 * owner keeps for 60 days would be deleted after 14.
 */
async function readMap() {
  try {
    _lastMap = await require('../repositories/settingsRepository').getAllStrict();
  } catch (_) { /* the last map read stands */ }
  return _lastMap;
}

const OFF_WORDS = ['off', 'no', 'none', 'false', 'zero', 'disabled'];

/**
 * Is tagging switched on (Settings SHOP_TAG_ENABLED)? Until the sheet was read once in this
 * process the answer is null = not known, which every caller treats as "not available" (a
 * feature switched off for a restore stays off through an outage and a restart). An empty cell,
 * or a word that is not one of "off", is on.
 * @returns {Promise<boolean|null>}
 */
async function enabled() {
  const s = await readMap();
  if (!s) return null;
  const v = s.SHOP_TAG_ENABLED;
  return !(OFF_WORDS.includes(String(v === undefined || v === null ? '' : v).trim().toLowerCase()) || num(v, 1) === 0);
}

/**
 * How many days a saved tag is kept. 0 or less = it is never deleted. Three at least: a line that
 * says the day goes out on working mornings only, and always before the last one. A part of a day
 * counts as a day.
 */
const keptDays = (n) => (n > 0 ? within(Math.ceil(n), 3, DAYS_MAX) : 0);

/** The feature's numbers, each held to what the store takes. Never throws. */
async function settings() {
  const s = (await readMap()) || {};
  return {
    nearM: within(num(s.SHOP_TAG_NEAR_M, 50), 0, 100000),
    roughM: Math.max(0, num(s.SHOP_TAG_ROUGH_M, 100)),
    draftDays: keptDays(num(s.SHOP_TAG_DRAFT_DAYS, 14)),
    decidedDays: within(num(s.SHOP_TAG_DECIDED_DAYS, 30), 0, DAYS_MAX),
    reminderHour: within(num(s.SHOP_TAG_REMINDER_HOUR, 9), 6, 17),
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

/** Has this person a customer list at all: an admin, or an office employee with a store on the row. */
function hasCustomerList(p) {
  if (!p || p.fieldRole) return false;
  return p.isAdmin || ((p.user && p.user.warehouses) || []).some((s) => String(s || '').trim());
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
  if (!hasCustomerList(p)) return { kind: 'none' };
  const customersRepository = require('../repositories/customersRepository');
  const all = pickable(await customersRepository.getAll());
  if (p.isAdmin) return { kind: 'list', customers: all };
  const transferAudience = require('./transferAudience');
  const customerScope = require('./customerScope');
  // by the Users row alone: an admin of the Users sheet only is an employee here
  const area = await transferAudience.areaOfRow(p.user);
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

/**
 * Tags sent as NEW customers, by whether that name is on the customer list after all (the name or
 * an alias, as the ➕ Add Contact door checks it): `listed` = [{ tag, customer }], `unlisted` =
 * [tag]. A list that cannot be read answers neither: nothing is then said about them. Never throws.
 */
async function splitListed(tags) {
  const customersRepository = require('../repositories/customersRepository');
  const out = { listed: [], unlisted: [] };
  try {
    for (const t of tags || []) {
      const c = await customersRepository.findByName(t.shopName);
      if (isActiveCustomer(c)) out.listed.push({ tag: t, customer: c });
      else out.unlisted.push(t);
    }
  } catch (e) {
    logger.warn(`shopTags: a new customer's name could not be looked up: ${reasonOf(e)}`);
    return { listed: [], unlisted: [] };
  }
  return out;
}

/** Is adding customers open (Settings CUSTOMER_CREATION_ENABLED)? An offer that could only be refused is not made. */
async function mayAddCustomers() {
  try {
    const all = await require('../repositories/settingsRepository').getAll();
    return Number(all.CUSTOMER_CREATION_ENABLED ?? 1) === 1;
  } catch (_) { return true; }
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
  const deciders = await namesFor([tag.decidedBy, tag.removedBy], bot, { approver: true });
  // a tagger who is also the decider keeps the plain name under their id
  const own = { [tag.by]: plain[tag.by] };
  return { ...plain, ...deciders, ...own };
}

/** The tags near this one (same customer), or [] when that cannot be worked out: a flag, never a refusal. */
async function nearOf(tag, nearM) {
  if (!tag || !tag.customerId || !(nearM > 0)) return [];
  try {
    return await repo.near(tag.id, nearM);
  } catch (e) {
    logger.warn(`shopTags: near ${cards.label(tag.id)}: ${reasonOf(e)}`);
    return [];
  }
}

/* ─────────────────────────────── messages that follow a move ─────────────────────────────── */

function markSheetDirty() {
  try { require('./shopTagSheet').markDirty(); } catch (_) { /* the snapshot is best effort */ }
}

/** A promise that may take `ms` at most; no answer is an error (the call itself is not cancelled). */
function answered(promise, ms, who) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${who} did not answer`)), ms); if (timer.unref) timer.unref(); }),
  ]).finally(() => clearTimeout(timer));
}

let _callMs = 30 * 1000;
const LIMITED = Symbol('limited');
/** The bot, each call of it limited: one that never answers counts as refused, so the people behind it are still told. */
function limited(bot) {
  if (!bot || bot[LIMITED]) return bot;
  return new Proxy(bot, {
    get(target, name) {
      if (name === LIMITED) return true;
      const f = target[name];
      return typeof f === 'function' ? (...a) => answered(f.apply(target, a), _callMs, 'Telegram') : f;
    },
  });
}

/**
 * Claims that must be given back before anybody is told: one whose outcome is not known (the line
 * broke: the mark may stand with nobody told), or one that could not be given back. The tick
 * settles them (`settleClaims`) and then sends what is owed: a message twice is better than none.
 */
const _unsure = { admins: new Set(), tagger: new Set() };

async function giveBack(kind, ids) {
  for (const id of ids) _unsure[kind].add(id);
  try {
    if (kind === 'admins') await repo.releaseAdminsTold(ids);
    else for (const id of ids) await repo.releaseTaggerTold(id);
    for (const id of ids) _unsure[kind].delete(id);
  } catch (_) { /* the next tick tries again */ }
}

/**
 * Give back every claim left open (the tick, before it asks what is owed), and those of `ids`: tags
 * whose admins are marked as told although no message went out (the bot stopped in between).
 * Never throws.
 */
async function settleClaims(ids = []) {
  for (const id of ids) _unsure.admins.add(id);
  for (const kind of Object.keys(_unsure)) if (_unsure[kind].size) await giveBack(kind, [..._unsure[kind]]);
}

/** One admin a message could not be sent to while another got it: [{ a, ids, card, text, status, again, tries }] (memory). `text` = a line about what is done, owed while the tag still has that `status`; `again` = a reminder. */
let _missed = [];
const MISSED_TRIES = 12; // an hour of ticks; an admin who blocked the bot is then left alone

/** Try again to reach the admins a message could not be sent to. Never throws. → how many were reached */
async function retryMissed(bot) {
  const list = _missed;
  _missed = [];
  let reached = 0;
  for (const m of list) {
    try {
      if (m.text) {
        const t = await repo.get(m.ids[0]);
        if (!isRailwayAdmin(m.a) || !t || t.status !== m.status) continue; // what it says is no longer so
        await bot.sendMessage(m.a, m.text, { reply_markup: { inline_keyboard: [] } });
        reached += 1;
        continue;
      }
      const waiting = [];
      for (const id of m.ids) { const t = await repo.get(id); if (t && t.status === 'waiting' && isRailwayAdmin(m.a)) waiting.push(t); }
      if (!waiting.length) continue; // decided meanwhile, or no admin any more
      if (m.card) {
        const sent = await bot.sendMessage(m.a, m.card.text, { reply_markup: m.card.keyboard });
        for (const t of waiting) await remember(t.id, m.a, sent, 'b');
      } else if (m.again || !(waiting[0].adminCards || []).some((c) => String(c.a) === m.a && c.k === 'n')) {
        await sendNotice(bot, waiting[0], [m.a], { again: m.again });
      }
      reached += 1;
    } catch (e) {
      logger.warn(`shopTags: an admin is still not reached: ${reasonOf(e)}`);
      if (m.tries + 1 < MISSED_TRIES) _missed.push({ ...m, tries: m.tries + 1 });
    }
  }
  return reached;
}

async function remember(id, admin, sent, kind) {
  if (!sent || !sent.message_id) return;
  const card = { a: admin, m: sent.message_id, k: kind };
  await repo.addAdminCard(id, card).catch(() => recordLater(id, card));
}

/** Cards an admin has on the phone that could not be put on record just then: [{ id, card, tries }] (memory). A decision would not find them, and they would ask for an approval for good. */
let _offRecord = [];
const recordLater = (id, card, tries = 0) => { _offRecord.push({ id, card, tries }); };

/** Put them on record now; one whose tag was decided meanwhile is closed. Never throws. */
async function settleCards(bot) {
  const list = _offRecord;
  _offRecord = [];
  for (const x of list) {
    try {
      await repo.addAdminCard(x.id, x.card);
      const tag = await repo.get(x.id);
      if (tag && tag.status !== 'waiting') await closeCards(bot, { ...tag, adminCards: [x.card] });
    } catch (e) {
      logger.warn(`shopTags: a card is not on record yet: ${reasonOf(e)}`);
      if (x.tries + 1 < MISSED_TRIES) recordLater(x.id, x.card, x.tries + 1);
    }
  }
}

/** The card of ONE waiting tag to these admins, each on record (`again` = headed by who asks again). → { reached: [admin], failed: [admin] } */
async function sendNotice(bot, tag, admins, { throws = true, again = false } = {}) {
  const s = await settings();
  const near = await nearOf(tag, s.nearM);
  const names = await namesOfTag(tag, near, bot);
  const card = cards.adminNotice(tag, { names, near, ...(again ? { again, now: Date.now() } : {}) });
  const out = { reached: [], failed: [] };
  const gone = [];
  for (const a of admins) {
    try {
      const sent = await bot.sendMessage(a, card.text, { reply_markup: card.keyboard });
      out.reached.push(a);
      if (sent && sent.message_id) gone.push({ a, m: sent.message_id });
      await remember(tag.id, a, sent, 'n');
    } catch (e) {
      if (throws) throw e;
      out.failed.push(a);
      logger.warn(`shopTags: card to admin failed: ${reasonOf(e)}`);
    }
  }
  await closeIfDecided(bot, tag.id, gone);
  return out;
}

/** A claim threw: when its outcome is not known it is settled by the next tick, not now (it may still land). */
function claimLost(kind, ids, e) {
  if (e && e.kind === 'unknown') for (const id of ids) _unsure[kind].add(id);
  logger.warn(`shopTags: a claim failed: ${reasonOf(e)}`);
}

/** Cards that went out while an admin was deciding the same tag were not on record then: they are closed here. */
async function closeIfDecided(bot, id, sent) {
  const now = await repo.get(id).catch(() => null);
  if (!now || now.status === 'waiting' || !sent.length) return;
  const text = cards.decidedText(now, await namesOfTag(now, [], bot));
  for (const c of sent) {
    try { await bot.editMessageText(text, { chat_id: c.a, message_id: c.m, reply_markup: { inline_keyboard: [] } }); } catch (_) { /* gone */ }
  }
}

/**
 * Tell every other admin that tags wait. Claimed first (so the tick and a live Send never both
 * send), recorded per card, and given back for each tag NOBODY could be told of, so the tick tries
 * again. Three tags or more of one person = ONE message an admin. Never throws.
 * @param {object} bot
 * @param {object[]} tags waiting tag views, all of one tagger
 * @returns {Promise<{claimed:number, reached:number}>}
 */
async function tellAdminsWaiting(rawBot, tags) {
  const bot = limited(rawBot);
  const out = { claimed: 0, reached: 0 };
  if (!bot || !tags || !tags.length) return out;
  let claimed = [];
  try {
    claimed = await repo.claimAdminsTold(tags.map((t) => t.id));
  } catch (e) {
    claimLost('admins', tags.map((t) => t.id), e);
    return out;
  }
  for (const id of claimed) _unsure.admins.delete(id); // this claim stands: nothing is given back behind it
  const mine = tags.filter((t) => claimed.includes(t.id));
  out.claimed = mine.length;
  if (!mine.length) return out;
  const admins = adminsExcept([mine[0].by]);
  const untold = new Set(mine.map((t) => t.id));
  try {
    if (mine.length >= BUNDLE_FROM) {
      const names = await namesFor([mine[0].by], bot);
      const card = cards.adminBundle(mine.length, names[mine[0].by]);
      const failed = [];
      for (const a of admins) {
        try {
          const sent = await bot.sendMessage(a, card.text, { reply_markup: card.keyboard });
          out.reached += 1;
          untold.clear();
          for (const t of mine) await remember(t.id, a, sent, 'b');
        } catch (e) { failed.push(a); logger.warn(`shopTags: bundle to admin failed: ${reasonOf(e)}`); }
      }
      if (out.reached) for (const a of failed) _missed.push({ a, ids: mine.map((t) => t.id), card, tries: 0 });
    } else {
      for (const read of mine) {
        // as it stands NOW: an admin may have found it in the waiting list and decided already
        const tag = await repo.get(read.id);
        if (!tag || tag.status !== 'waiting') { untold.delete(read.id); continue; }
        const r = await sendNotice(bot, tag, admins, { throws: false });
        out.reached += r.reached.length;
        if (r.reached.length) {
          untold.delete(tag.id);
          for (const a of r.failed) _missed.push({ a, ids: [tag.id], card: null, tries: 0 });
        }
      }
    }
  } catch (e) {
    logger.warn(`shopTags: admins' cards: ${reasonOf(e)}`);
  }
  if (untold.size && admins.length) await giveBack('admins', [...untold]);
  return out;
}

/**
 * 🔔 The tagger reminds: every other admin is sent the tag's card again, headed by who asks. The
 * right to remind was taken before (repo.remind: once a day a tag). Never throws.
 * @returns {Promise<number>} the admins reached
 */
async function remindAdmins(rawBot, tag) {
  const bot = limited(rawBot);
  const admins = adminsExcept([tag.by]);
  let r = { reached: [], failed: [] };
  try { r = await sendNotice(bot, tag, admins, { throws: false, again: true }); } catch (e) { logger.warn(`shopTags: reminder: ${reasonOf(e)}`); }
  if (r.reached.length) for (const a of r.failed) _missed.push({ a, ids: [tag.id], again: true, tries: 0 }); // the tick tries them again
  return { reached: r.reached.length, of: admins.length };
}

/** May this person still be written to about a tag? null = the Users sheet cannot be read just now. */
async function stillStaff(userId) {
  try { return (await person(userId)).allowed; } catch (_) { return null; }
}

/** Tell the person who tagged what was decided, once. A person who left is told nothing. Never throws. */
async function tellTagger(rawBot, tag) {
  const bot = limited(rawBot);
  if (!bot || !tag || tag.ownAdmin) return false;
  const staff = await stillStaff(tag.by);
  if (staff === null) return false; // the tick asks again
  let mine = false;
  try { mine = await repo.claimTaggerTold(tag.id); } catch (e) { claimLost('tagger', [tag.id], e); return false; }
  if (mine) _unsure.tagger.delete(tag.id);
  if (!mine || !staff) return false;
  try {
    const names = await namesOfTag(tag, [], bot);
    await bot.sendMessage(tag.by, cards.taggerNotice(tag, names), { reply_markup: { inline_keyboard: [] } });
    return true;
  } catch (e) {
    logger.warn(`shopTags: notice to the tagger failed: ${reasonOf(e)}`);
    await giveBack('tagger', [tag.id]);
    return false;
  }
}

/** One line to every admin but `by` about a tag, once (the claim on the row), given back when nobody was reached. Never throws. */
async function tellOtherAdmins(rawBot, tag, by, what, textOf) {
  const bot = limited(rawBot);
  if (!bot || !tag) return 0;
  let claimed = [];
  try { claimed = await repo.claimAdminsTold([tag.id]); } catch (e) { claimLost('admins', [tag.id], e); return 0; }
  if (!claimed.length) return 0;
  _unsure.admins.delete(tag.id);
  const admins = adminsExcept([by]);
  let reached = 0;
  try {
    // who saved or removed it is who decided: rule 27's form of the name
    const text = textOf(await namesFor([by], bot, { approver: true }));
    const failed = [];
    for (const a of admins) {
      try { await bot.sendMessage(a, text, { reply_markup: { inline_keyboard: [] } }); reached += 1; }
      catch (e) { failed.push(a); logger.warn(`shopTags: ${what} notice failed: ${reasonOf(e)}`); }
    }
    if (reached) for (const a of failed) _missed.push({ a, ids: [tag.id], text, status: tag.status, tries: 0 }); // the tick tries them again
  } catch (e) { logger.warn(`shopTags: ${what} notice: ${reasonOf(e)}`); }
  if (!reached && admins.length) await giveBack('admins', [tag.id]);
  return reached;
}

/** Tell the other admins that an admin saved an own tag, once. Never throws. */
const tellAdminsOwnSave = (bot, tag) => tellOtherAdmins(bot, tag, tag && tag.by, 'own-save', (names) => cards.ownSavedNotice(tag, names));

/** Tell the other admins that a place was removed, once (the removal itself clears the mark). Never throws. */
const tellAdminsRemoved = (bot, tag) => tellOtherAdmins(bot, tag, tag && tag.removedBy, 'removal', (names) => require('./shopPlaceCards').removedNotice(tag, names));

/** Did Telegram refuse for good (the message is gone, or too old)? Everything else is tried again. */
function refusedForGood(e) {
  const code = Number((e && e.response && e.response.body && e.response.body.error_code) || (/\b(400|403)\b/.exec(String((e && e.message) || '')) || [])[1]);
  return code === 400 || code === 403;
}

/**
 * Every admin's message of a DECIDED tag: the cards lose their buttons and say who decided, the
 * maps come down. What is dealt with leaves the record; what Telegram could not do just now stays
 * on it, and the tick does it. `skip` = { chat, message }: the card the flow drew itself.
 * The one message about several tags (`b`) is left as it is: it opens the list. Never throws.
 */
async function closeCards(rawBot, tag, skip = {}) {
  const bot = limited(rawBot);
  const all = (tag && tag.adminCards) || [];
  if (!bot || !all.length) return;
  const done = [];
  try {
    const text = cards.decidedText(tag, await namesOfTag(tag, [], bot));
    for (const c of all) {
      if (c.k === 'b' || (String(c.a) === String(skip.chat) && String(c.m) === String(skip.message))) { done.push(c); continue; }
      try {
        if (c.k === 'm') await bot.deleteMessage(c.a, c.m);
        else await bot.editMessageText(text, { chat_id: c.a, message_id: c.m, reply_markup: { inline_keyboard: [] } });
        done.push(c);
      } catch (e) { if (refusedForGood(e)) done.push(c); }
    }
  } catch (e) { logger.warn(`shopTags: after a decision: ${reasonOf(e)}`); }
  if (done.length) await repo.forgetAdminCards(tag.id, done).catch((e) => logger.warn(`shopTags: closed cards stay on record: ${reasonOf(e)}`));
}

/**
 * After an admin decided: every other admin message of the tag is closed, the tagger is told, the
 * snapshot is marked. `skip` as in closeCards. Never throws.
 */
async function afterDecision(bot, tag, skip = {}) {
  if (!tag) return;
  await closeCards(bot, tag, skip);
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

/** Merges whose tags could not be moved just then: merged id → { to, name } (memory). */
const _merges = new Map();

/**
 * A merged customer's tags and places take the surviving customer (called after a merge). One that
 * cannot be done just then is tried again by the tick. Never throws and never fails the merge.
 */
async function onCustomersMerged(fromId, toId, toName) {
  const from = String(fromId);
  try {
    if (!repo.available()) return 0;
    const n = await repo.reassignCustomer(from, String(toId), String(toName || ''));
    _merges.delete(from);
    if (n) { logger.info(`shopTags: ${n} tag(s) moved to the customer a merge kept`); markSheetDirty(); }
    return n;
  } catch (e) {
    _merges.set(from, { to: String(toId), name: String(toName || '') });
    logger.warn(`shopTags: a merged customer's tags were not moved yet: ${reasonOf(e)}`);
    return 0;
  }
}

/** The merges left over from a failed write (the tick). Never throws. */
async function settleMerges() {
  for (const [from, m] of [..._merges]) await onCustomersMerged(from, m.to, m.name);
}

/**
 * Once a day: every customer the sheet calls Merged hands its tags to the customer named in its own
 * note ("Merged into … (id)"), also when the bot was restarted before a failed move was repeated.
 * Nothing is written when nothing is left behind. Throws when the customer list cannot be read.
 */
async function repairMerged() {
  const all = await require('../repositories/customersRepository').getAll();
  const byId = new Map(all.map((c) => [String(c.customer_id || ''), c]));
  const isMerged = (c) => String((c && c.status) || '').trim().toLowerCase() === 'merged';
  const keptBy = (c) => {
    const note = String(c.notes || '');
    const tail = note.slice(note.lastIndexOf('Merged into'));
    return [...tail.matchAll(/\(([^()]+)\)/g)].map((m) => byId.get(m[1].trim())).find(Boolean);
  };
  let moved = 0;
  for (const c of all.filter((x) => x.customer_id && isMerged(x))) {
    let to = keptBy(c);
    for (let hop = 0; to && isMerged(to) && hop < 10; hop += 1) to = keptBy(to);
    if (to && !isMerged(to) && to.customer_id !== c.customer_id) moved += await repo.reassignCustomer(String(c.customer_id), String(to.customer_id), String(to.name || ''));
  }
  if (moved) markSheetDirty();
  return moved;
}

module.exports = {
  BUNDLE_FROM,
  isRailwayAdmin, adminsExcept, person, stillStaff, enabled, settings,
  reasonOf, hasCustomerList, customerList, orderCustomers, searchCustomers, liveCustomer, splitListed, mayAddCustomers, categories,
  namesFor, namesOfTag, nearOf,
  tellAdminsWaiting, remindAdmins, tellTagger, tellAdminsOwnSave, tellAdminsRemoved, afterDecision, closeCards, retryMissed, recordLater, settleCards, markSheetDirty, settleClaims,
  waitingCountWithin, onCustomersMerged, settleMerges, repairMerged, answered, limited,
  _internals: { setCallMs: (ms) => { _callMs = ms; }, isActiveCustomer, resetEnabled: () => { _lastMap = null; }, unsure: _unsure, missed: () => _missed, resetMissed: () => { _missed = []; _offRecord = []; _merges.clear(); } },
};
