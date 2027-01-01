'use strict';

/**
 * TAG-1 step 2 — what can be done with an APPROVED place, and 🔔 Remind admins.
 *
 *   - 🗂 Tagged shops (admins of Railway ADMIN_IDS): by customer, by category, by person; one
 *     place; the map; 🗑 Remove this place (asks the reason once, the row is kept, the other
 *     admins are told by this tap or by the next tick);
 *   - 🗺 Places on map from 👤 Customer Details (admins, and the staff of the customer's region);
 *   - 🔔 Remind admins, on the tagger's own waiting tag, once a day a tag.
 *
 * It is the second half of shopTagFlow: that flow owns the `tgs:` taps, the person's lock, the
 * switch and the error handling, and hands the verbs of this file here (`handle`). Every button
 * carries what it needs and works with no session. A customer is named as the Customers sheet names
 * it now (`shopPlaces.named`); the name stored on the tag stands when the row is gone.
 *
 * Callbacks (`tgs:`): pl · pg:<c|k|p>:<page, or @<key> = the page that one stands on> · pf:<c|k|p>:<key>:<page> · pi:<id>:<kind>:<key>:<page> ·
 *   pm:<id> · pr:<id>:<back> · pd:<id>:<reason>:<back> · pc:<customerId>:<page, or x = tapped on the
 *   customer's card> · pz · rn:<id>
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
const NOT_YOURS = 'That customer is not in your region.';

const ui = () => require('./shopTagFlow').ui;
const backOf = (parts, from) => parts.slice(from).join(':');
const named = async (tag) => (await shopPlaces.named([tag]))[0];

/** The places of one group, a page of them; a page past the end shows the last one. */
async function groupPage(bot, kind, key, page) {
  let filter = null;
  let title = '';
  let customerId = key;
  if (kind === 'c') {
    if (key.startsWith('#')) { // an id too long for a button: looked up by its key
      const hit = (await repo.placeSummary()).byCustomer.find((c) => placeCards.customerKey(c.customerId) === key);
      if (!hit) return null;
      customerId = hit.customerId;
    }
    filter = { customerId };
  } else if (kind === 'p') {
    filter = { by: key };
    title = (await shopTags.namesFor([key], bot))[key] || key;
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
  const rows = await shopPlaces.named(res.rows);
  if (kind === 'c') title = (rows[0] && rows[0].customerName) || (await named({ customerId, customerName: 'This customer' })).customerName;
  return { title, pg: { items: rows, page: p, pages, total: res.total } };
}

/** `at` = a page number, or `@<key>`: the page that group stands on (⬅ from its places). */
async function showGroups(bot, c, kind, at) {
  const s = await repo.placeSummary();
  let items;
  if (kind === 'c') items = (await shopPlaces.named(s.byCustomer)).map((x) => ({ key: placeCards.customerKey(x.customerId), name: x.customerName || x.customerId, n: x.n }));
  else if (kind === 'k') items = s.byCategory.map((x) => ({ key: placeCards.categoryKey(x.category), name: x.category, n: x.n }));
  else if (kind === 'p') {
    const names = await shopTags.namesFor(s.byPerson.map((x) => x.by), bot);
    items = s.byPerson.map((x) => ({ key: x.by, name: names[x.by] || x.by, n: x.n }));
  } else { await c.toast('That button is from an earlier version of this screen.', true); return; }
  if (!items.length) { await ui().put(bot, c.chatId, placeCards.summary(s), { messageId: c.messageId }); return; }
  const page = String(at).startsWith('@') ? Math.floor(Math.max(0, items.findIndex((x) => `@${x.key}` === at)) / PER) : parseInt(at, 10) || 0;
  await ui().put(bot, c.chatId, placeCards.groups(kind, listPager.paginate(items, page, PER)), { messageId: c.messageId });
}

/** An approved place, or null after saying what the tapped card is now. */
async function approved(bot, c, id, back) {
  const t = Number.isInteger(id) ? await repo.get(id) : null;
  if (t && t.status === 'approved') return named(t);
  if (t && t.status === 'removed') await ui().put(bot, c.chatId, await removedCard(bot, await named(t), back), { messageId: c.messageId });
  else await c.toast('This place is no longer there.', true);
  return null;
}

const removedCard = async (bot, t, back) => placeCards.removed(t, await shopTags.namesFor([t.removedBy], bot, { approver: true }), back);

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

/** 🗑 … and a reason: the place is removed once, and the other admins are told (by this tap, or later by the tick). */
async function doRemove(bot, c, id, back) {
  const { uid, parts, toast } = c;
  const t = await approved(bot, c, id, back);
  if (!t) return;
  const reason = cards.REMOVE_REASONS[parseInt(parts[3], 10)];
  if (!reason) { await toast('Pick one of the reasons.', true); return; }
  const done = await ui().write(() => repo.remove(id, uid, reason),
    async () => { const x = await repo.get(id); return !!x && x.status === 'removed' && String(x.removedBy) === uid; });
  if (done) shopTags.markSheetDirty(); // before the read that can fail
  const now = await repo.get(id);
  // only after an answer that was lost: the removal may still arrive (the tick then tells the others)
  if (!now || now.status !== 'removed') { await toast('It could not be confirmed. Open the place again in a minute: if it is not there, it was removed.', true); return; }
  const shown = await named(now);
  await ui().putAfter(bot, c.chatId, await removedCard(bot, shown, back), { messageId: c.messageId }, { admin: 'places' });
  if (done) await shopTags.tellAdminsRemoved(bot, shown);
}

/** 🔔 Remind admins: the day is used up only when an admin was reached. */
async function doRemind(bot, c, id) {
  const { chatId, uid, messageId, p, toast } = c;
  const { write, putAfter, myWaiting, waitingFacts } = ui();
  const t = await myWaiting(bot, chatId, p, id, messageId); // a decided tag is drawn as what it is
  if (!t) { await toast('This tag no longer waits for an admin.', true); return; }
  const was = t.remindedAt;
  const mine = await write(() => repo.remind(id, uid, { everyHours: REMIND_HOURS }),
    async () => { const x = await repo.get(id); return !!x && !!x.remindedAt && x.remindedAt !== was; });
  if (mine) {
    const { reached, of } = await shopTags.remindAdmins(bot, t);
    if (!reached) await repo.releaseRemind(id, uid, was).catch((e) => logger.warn(`shopPlacesFlow: a reminder was not given back: ${shopTags.reasonOf(e)}`));
    const said = reached < of ? `${reached} of ${of} admins ${reached === 1 ? 'is' : 'are'} reminded. The bot tries again to reach the rest.` : 'The admins are reminded.';
    await toast(reached ? said : 'No admin could be reached just now. Try again in a few minutes.', true);
  }
  // an admin may have decided while the reminders went out, or just before this tap
  const now = await myWaiting(bot, chatId, p, id, messageId);
  if (!mine) {
    await toast(now && now.remindedAt ? `The admins were reminded ${cards.ago(now.remindedAt)} ago. Once a day is enough.` : 'This tag no longer waits for an admin.', true);
  }
  if (now) await putAfter(bot, chatId, cards.waitingMine(now, waitingFacts(p, now)), { messageId });
}

/**
 * One tap of this file's verbs. `c` = { verb, parts, chatId, uid, messageId, p, toast }.
 * @returns {Promise<boolean>} false = not a verb of this file
 */
async function handle(bot, c) {
  const { verb, parts, chatId, uid, messageId, p, toast } = c;
  if (!VERBS.has(verb)) return false;
  if (ADMIN_VERBS.has(verb) && !p.isAdmin) { await toast('Only an admin can do this.', true); return true; }
  const { put } = ui();
  const id = parseInt(parts[2], 10);

  switch (verb) {
    case 'pl':
      await put(bot, chatId, placeCards.summary(await repo.placeSummary()), { messageId });
      break;
    case 'pg':
      await showGroups(bot, c, parts[2], parts.slice(3).join(':'));
      break;
    case 'pf': {
      // the key is everything between the kind and the page (a customer id may hold a colon)
      const kind = parts[2];
      const key = parts.slice(3, -1).join(':');
      const g = await groupPage(bot, kind, key, parts[parts.length - 1]);
      if (!g) { await showGroups(bot, c, kind, 0); break; }
      await put(bot, chatId, placeCards.places(kind, key, g.title, g.pg), { messageId });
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
      if (!p.isAdmin && !(await shopPlaces.customerFor(p, t.customerId)).may) { await toast(NOT_YOURS, true); break; }
      await sendMap(bot, chatId, await named(t));
      break;
    }
    case 'pr': {
      const back = backOf(parts, 3);
      const t = await approved(bot, c, id, back);
      if (!t) break;
      await put(bot, chatId, placeCards.removeAsk(t, back, { others: shopTags.adminsExcept([uid]).length > 0 }), { messageId });
      break;
    }
    case 'pd': await doRemove(bot, c, id, backOf(parts, 4)); break;
    case 'pc': {
      // the last part is always the page; `x` = tapped on the customer's card
      const customerId = parts.slice(2, -1).join(':');
      const tail = parts[parts.length - 1];
      const onCard = tail === 'x';
      const { row, may } = await shopPlaces.customerFor(p, customerId);
      if (!may) { await toast(!row && p.isAdmin ? 'This customer is not on the customer list any more.' : NOT_YOURS, true); break; }
      const list = (await repo.placesOf(customerId)).map((t) => ({ ...t, customerId, customerName: row.name }));
      if (!list.length) { await toast('This customer has no place on the map now. Open the customer again.', true); break; }
      if (list.length === 1 && onCard) { await sendMap(bot, chatId, list[0]); break; }
      const card = placeCards.customerPlaces(customerId, row.name, listPager.paginate(list, parseInt(tail, 10) || 0, PER));
      // from the customer's card: a message of its own, so that card stays; a page tap redraws it
      await put(bot, chatId, card, { messageId: onCard ? null : messageId });
      break;
    }
    case 'rn': await doRemind(bot, c, id); break;
    default: return false;
  }
  return true;
}

module.exports = { handle, VERBS, REMIND_HOURS, _internals: { groupPage } };
