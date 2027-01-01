'use strict';

/**
 * TAG-1 step 2 — what can be done with an APPROVED place, and 🔔 Remind admins.
 *
 *   - 🗂 Tagged shops (admins of Railway ADMIN_IDS): by customer, by category, by person; one
 *     place; the map; 🗑 Remove this place (asks the reason once, the row is kept, the other
 *     admins are told);
 *   - 🗺 Places on map from 👤 Customer Details (admins, and the staff of the customer's region);
 *   - 🔔 Remind admins, on the tagger's own waiting tag, once a day a tag.
 *
 * It is the second half of shopTagFlow: that flow owns the `tgs:` taps, the person's lock, the
 * switch and the error handling, and hands the verbs of this file here (`handle`). Every button
 * carries what it needs and works with no session.
 *
 * Callbacks (`tgs:`): pl · pg:<c|k|p>:<page> · pf:<c|k|p>:<key>:<page> · pi:<id>:<kind>:<key>:<page> ·
 *   pm:<id> · pr:<id>:<back> · pd:<id>:<reason>:<back> · pc:<customerId>:<page> · pz · rn:<id>
 */

const logger = require('../utils/logger');
const listPager = require('../utils/listPager');
const repo = require('../repositories/shopTagsRepository');
const shopTags = require('../services/shopTags');
const shopPlaces = require('../services/shopPlaces');
const cards = require('../services/shopTagCards');
const placeCards = require('../services/shopPlaceCards');

const PER = cards.PER_PAGE;
const VERBS = new Set(['pl', 'pg', 'pf', 'pi', 'pm', 'pr', 'pd', 'pc', 'rn']);
const ADMIN_VERBS = new Set(['pl', 'pg', 'pf', 'pi', 'pr', 'pd']);
const REMIND_HOURS = 20; // "once a day": the same hour the next morning is allowed

const ui = () => require('./shopTagFlow').ui;
const backOf = (parts, from) => parts.slice(from).join(':');

/** The places of one group, a page of them; a page past the end shows the last one. */
async function groupPage(kind, key, page) {
  let filter = null;
  let title = '';
  if (kind === 'c') {
    filter = { customerId: key };
  } else if (kind === 'p') {
    filter = { by: key };
    title = (await shopTags.namesFor([key]))[key] || key;
  } else if (kind === 'k') {
    const hit = (await repo.placeSummary()).byCategory.find((c) => placeCards.categoryKey(c.category) === key);
    if (!hit) return null;
    filter = { category: hit.category };
    title = hit.category;
  } else {
    return null;
  }
  const read = (offset) => repo.placesList({ ...filter, limit: PER, offset });
  let p = Math.max(0, parseInt(page, 10) || 0);
  let res = await read(p * PER);
  const pages = Math.max(1, Math.ceil(res.total / PER));
  if (p >= pages) { p = pages - 1; res = await read(p * PER); }
  if (kind === 'c') title = (res.rows[0] && res.rows[0].customerName) || 'This customer';
  return { title, pg: { items: res.rows, page: p, pages, total: res.total } };
}

async function showGroups(bot, c, kind, page) {
  const s = await repo.placeSummary();
  let items;
  if (kind === 'c') items = s.byCustomer.map((x) => ({ key: x.customerId, name: x.customerName || x.customerId, n: x.n }));
  else if (kind === 'k') items = s.byCategory.map((x) => ({ key: placeCards.categoryKey(x.category), name: x.category, n: x.n }));
  else if (kind === 'p') {
    const names = await shopTags.namesFor(s.byPerson.map((x) => x.by), bot);
    items = s.byPerson.map((x) => ({ key: x.by, name: names[x.by] || x.by, n: x.n }));
  } else { await c.toast('That button is from an earlier version of this screen.', true); return; }
  if (!items.length) { await ui().put(bot, c.chatId, placeCards.summary(s), { messageId: c.messageId }); return; }
  await ui().put(bot, c.chatId, placeCards.groups(kind, listPager.paginate(items, parseInt(page, 10) || 0, PER)), { messageId: c.messageId });
}

/** An approved place, or null after saying what the tapped card is now. */
async function approved(bot, c, id, back) {
  const t = Number.isInteger(id) ? await repo.get(id) : null;
  if (t && t.status === 'approved') return t;
  if (t && t.status === 'removed') {
    const names = await shopTags.namesFor([t.removedBy], bot, { approver: true });
    await ui().put(bot, c.chatId, placeCards.removed(t, names, back), { messageId: c.messageId });
  } else {
    await c.toast('This place is no longer there.', true);
  }
  return null;
}

/** The map of one place: a message of its own that cannot be forwarded, closed by ✖ Close. */
async function sendMap(bot, chatId, t) {
  const pos = await repo.positionOf(t.id);
  if (!pos) { await ui().say(bot, chatId, 'The map of this place could not be read just now. Try again in a minute.'); return; }
  const names = await shopTags.namesFor([t.by], bot);
  const cap = placeCards.mapCaption(t, names);
  try {
    await bot.sendVenue(chatId, pos.lat, pos.lng, cap.title, cap.address, { protect_content: true, reply_markup: cap.keyboard });
  } catch (e) {
    // Never the error's own text: it can repeat the request.
    logger.warn(`shopPlacesFlow: the map of ${cards.label(t.id)} could not be sent`);
    await ui().say(bot, chatId, 'The map could not be shown just now. Try again in a minute.');
  }
}

/** Tell every admin but the one who removed it. Never throws. */
async function tellRemoved(bot, t) {
  try {
    const names = await shopTags.namesFor([t.removedBy], bot, { approver: true });
    const text = placeCards.removedNotice(t, names);
    for (const a of shopTags.adminsExcept([t.removedBy])) {
      try { await bot.sendMessage(a, text, { reply_markup: { inline_keyboard: [] } }); }
      catch (e) { logger.warn(`shopPlacesFlow: notice to an admin failed: ${shopTags.reasonOf(e)}`); }
    }
  } catch (e) { logger.warn(`shopPlacesFlow: removed notice: ${shopTags.reasonOf(e)}`); }
}

/**
 * One tap of this file's verbs. `c` = { verb, parts, chatId, uid, messageId, p, toast }.
 * @returns {Promise<boolean>} false = not a verb of this file
 */
async function handle(bot, c) {
  const { verb, parts, chatId, uid, messageId, p, toast } = c;
  if (!VERBS.has(verb)) return false;
  if (ADMIN_VERBS.has(verb) && !p.isAdmin) { await toast('Only an admin can do this.', true); return true; }
  const { put, say, write } = ui();
  const id = parseInt(parts[2], 10);

  switch (verb) {
    case 'pl':
      await put(bot, chatId, placeCards.summary(await repo.placeSummary()), { messageId });
      break;
    case 'pg':
      await showGroups(bot, c, parts[2], parts[3]);
      break;
    case 'pf': {
      // the key is everything between the kind and the page (a customer id may hold a colon)
      const kind = parts[2];
      const g = await groupPage(kind, parts.slice(3, -1).join(':'), parts[parts.length - 1]);
      if (!g) { await showGroups(bot, c, kind, 0); break; }
      await put(bot, chatId, placeCards.places(kind, parts.slice(3, -1).join(':'), g.title, g.pg), { messageId });
      break;
    }
    case 'pi': {
      const back = backOf(parts, 3);
      const t = await approved(bot, c, id, back);
      if (!t) break;
      const plain = await shopTags.namesFor([t.by], bot);
      const decider = await shopTags.namesFor([t.decidedBy], bot, { approver: true });
      await put(bot, chatId, placeCards.place(t, { ...decider, ...plain, ...(t.decidedBy !== t.by ? decider : {}) }, back), { messageId });
      break;
    }
    case 'pm': {
      const t = Number.isInteger(id) ? await repo.get(id) : null;
      if (!t || t.status !== 'approved') { await toast('This place is no longer there.', true); break; }
      if (!p.isAdmin && !(await shopPlaces.customerFor(p, t.customerId))) { await toast('That customer is not in your region.', true); break; }
      await sendMap(bot, chatId, t);
      break;
    }
    case 'pr': {
      const back = backOf(parts, 3);
      const t = await approved(bot, c, id, back);
      if (t) await put(bot, chatId, placeCards.removeAsk(t, back), { messageId });
      break;
    }
    case 'pd': {
      const back = backOf(parts, 4);
      const t = await approved(bot, c, id, back);
      if (!t) break;
      const reason = cards.REMOVE_REASONS[parseInt(parts[3], 10)];
      if (!reason) { await toast('Pick one of the reasons.', true); break; }
      const done = await write(() => repo.remove(id, uid, reason),
        async () => { const x = await repo.get(id); return !!x && x.status === 'removed' && String(x.removedBy) === uid; });
      const now = await repo.get(id);
      if (!now || now.status !== 'removed') { await toast('This place changed meanwhile. Open it again.', true); break; }
      const names = await shopTags.namesFor([now.removedBy], bot, { approver: true });
      await ui().putAfter(bot, chatId, placeCards.removed(now, names, back), { messageId });
      if (done) { await tellRemoved(bot, now); shopTags.markSheetDirty(); }
      break;
    }
    case 'pc': {
      const customerId = parts.length > 3 ? parts.slice(2, -1).join(':') : parts[2];
      const page = parts.length > 3 ? parseInt(parts[parts.length - 1], 10) || 0 : null;
      const cust = await shopPlaces.customerFor(p, customerId);
      if (!cust) { await toast('That customer is not in your region.', true); break; }
      const list = await repo.placesOf(customerId);
      if (!list.length) { await toast('No place of this customer is approved yet.', true); break; }
      if (list.length === 1 && page === null) { await sendMap(bot, chatId, { ...list[0], customerId, customerName: cust.name }); break; }
      const card = placeCards.customerPlaces(customerId, cust.name, listPager.paginate(list, page || 0, PER));
      // from the customer's card: a message of its own, so that card stays; a page tap redraws it
      await put(bot, chatId, card, { messageId: page === null ? null : messageId });
      break;
    }
    case 'rn': {
      const t = Number.isInteger(id) ? await repo.get(id) : null;
      if (!t || String(t.by) !== uid || t.status !== 'waiting') { await toast('This tag no longer waits for an admin.', true); break; }
      if (!(await repo.remind(id, uid, { everyHours: REMIND_HOURS }))) { await toast('The admins were reminded of this tag already today.', true); break; }
      const reached = await shopTags.remindAdmins(bot, t);
      await toast(reached ? 'The admins are reminded.' : 'No admin could be reached just now.', true);
      await put(bot, chatId, cards.waitingMine(await repo.get(id), { now: Date.now(), canRemind: false, canName: shopTags.hasCustomerList(p) }), { messageId });
      break;
    }
    default: return false;
  }
  return true;
}

module.exports = { handle, VERBS, REMIND_HOURS, _internals: { groupPage } };
