'use strict';

/**
 * TAG-1 — 🏪 Tag a Shop: every word the bot says about a shop tag.
 *
 * Pure builders. Each returns `{ text, keyboard }` (`keyboard` = a whole
 * `reply_markup`), reads nothing and sends nothing. Every card is PLAIN
 * text (no parse_mode), so a customer's or a shop's name needs no escaping.
 *
 * No card prints a coordinate: the map message is the only way the bot
 * shows a position (BUSINESS_RULES 30). Nothing here speaks of a sheet or
 * a database: staff are told what concerns their work (15-Dec-2026).
 *
 * The three screens of the person who tags are the owner's signed-off
 * layout of 31-Dec-2026 (specs/TAG-1_SHOP_TAG.md, section 3): their words
 * are asserted one for one in test/characterization/shopTagScreens.test.js.
 */

const fmtDate = require('../utils/formatDate');

const NS = 'tgs';
const PER_PAGE = 8;
const LAGOS_TZ = 'Africa/Lagos';

/** The reasons an admin rejects a tag with, by position (the button carries the position). */
const REJECT_REASONS = ['Not relevant', 'Wrong customer', 'Already tagged', 'Wrong position'];
/** The reasons an admin removes an approved place with. */
const REMOVE_REASONS = ['Shop closed', 'Wrong position', 'Wrong customer', 'Tagged twice'];

const SHARE_LABEL = '📡 Share my position';
const NOT_AVAILABLE = '🏪 Tagging is not available right now. Try again in a few minutes.';

/** `T-0042`: the number a person reads for a tag (a longer id is never cut). */
function label(id) {
  const n = String(id == null ? '' : id);
  return `T-${n.length >= 4 ? n : n.padStart(4, '0')}`;
}

/** `31-Dec-2026 10:41` in Lagos; '' for nothing. */
function when(at) {
  if (!at) return '';
  return String(fmtDate.withTime(at)).replace(',', '');
}

/** `31-Dec-2026` in Lagos. */
function day(at) {
  if (!at) return '';
  return String(fmtDate.withTime(at, { dateOnly: true }));
}

/** `10:41` in Lagos. */
function clock(at) {
  if (!at) return '';
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone: LAGOS_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}

/** How long ago, short: `5 min`, `2h`, `3d`. */
function ago(at, now = Date.now()) {
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return '';
  const min = Math.max(0, Math.floor((now - t) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)}h`;
  return `${Math.floor(min / 1440)}d`;
}

/** Cut to `n` characters, never through the middle of one (half an emoji makes Telegram refuse the whole message). */
function cut(s, n) {
  const t = [...String(s == null ? '' : s)];
  return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join('');
}

/** A list row: the NAME in it is shortened, never what stands before or after it (the number, the day, the age). */
function rowText(before, name, after, room = 58) {
  return `${before}${cut(name, Math.max(8, room - [...before].length - [...after].length))}${after}`;
}

/** The categories of a place in a list: whole names while they fit, then how many more. */
function someCategories(list, room = 120) {
  const all = list || [];
  let n = 0;
  let used = 0;
  while (n < all.length && used + all[n].length + 2 <= room) { used += all[n].length + 2; n += 1; }
  n = Math.max(1, n);
  return all.length > n ? `${all.slice(0, n).join(', ')} +${all.length - n} more` : all.join(', ');
}

const kb = (rows) => ({ inline_keyboard: rows.filter((r) => Array.isArray(r) && r.length) });
const btn = (text, data) => ({ text, callback_data: data });

/** On a customer list of more than one page that is for tapping only: the other open screen is closed, then a typed name finds the customer. */
const SEARCH = '🔎 Search by name';
const chunk = (list, n) => { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; };
const plural = (n, one, many) => (n === 1 ? one : (many || `${one}s`));

/** The line that says whose shop it is, on a tag's own card. */
function whoLine(tag) {
  if (tag.customerId) return `👤 ${tag.customerName || 'Customer'}`;
  if (tag.shopName) {
    return tag.shopKind === 'new'
      ? `👤 New customer: "${tag.shopName}"`
      : `👤 Customer to add later: "${tag.shopName}"`;
  }
  return '👤 No customer yet';
}

/** The same, short, for a list row or a notice. */
function whoShort(tag) {
  if (tag.customerId) return tag.customerName || 'Customer';
  if (tag.shopName) return `"${tag.shopName}"`;
  return 'no customer yet';
}

/** `Bello Fabrics · Kwari shop`: the customer and the place's own name, when it has one. */
function whoAndPlace(tag) {
  return tag.placeName ? `${whoShort(tag)} · ${tag.placeName}` : whoShort(tag);
}

/**
 * The name on the signboard, as the person at the shop typed it, when the customer was named
 * AFTERWARDS: whoever approves sees both, and notices a wrong match.
 */
const typedLine = (tag) => (tag.customerId && tag.shopName ? [`Typed at the shop: "${tag.shopName}"`] : []);

/** How a tag that is not finished is called: an employee sends a tag, an admin of Railway ADMIN_IDS saves it. */
const notDone = (isAdmin) => (isAdmin ? 'not finished' : 'saved, not sent');

/**
 * A place with no name reads by its number and day: no place number is ever
 * counted (a merge or a removal would renumber).
 */
function placeLabel(tag) {
  return tag.placeName || `${label(tag.id)} · ${day(tag.at)}`;
}

/** The near lines of a card. `near` = [{ id, m, status, by, at }], `names` = { id: name }. */
function nearLines(tag, near, names, { admin = false } = {}) {
  const out = [];
  for (const n of (near || []).slice(0, 2)) {
    const byWhom = `${(names && names[n.by]) || 'someone'}, ${day(n.at)}`;
    const whose = tag.customerName || 'this customer';
    if (n.status === 'approved') {
      out.push(admin
        ? `⚠️ ${n.m} m from another place of ${whose} (${byWhom})`
        : `⚠️ ${n.m} m from a place of ${whose} already tagged (${byWhom})`);
    } else {
      out.push(`⚠️ ${n.m} m from another tag of ${whose} that waits for approval (${byWhom})`);
    }
  }
  return out;
}

/** Is this position one the phone itself reports as rough? */
function isRough(tag, roughM) {
  return Number.isFinite(tag.accuracy) && Number(roughM) > 0 && tag.accuracy > Number(roughM);
}

/* ─────────────────────────────── screen 1 ─────────────────────────────── */

/**
 * The tile's first card. `c` = { saved, sendable, sent, waitingAll, isAdmin, savedByOthers }.
 * The Share button is NOT on this card: it needs a reply keyboard (keyboardLine()).
 */
function home(c = {}) {
  const lines = ['🏪 Tag a shop', `Stand at the shop, then tap ${SHARE_LABEL}.`];
  if (c.saved > 0) lines.push(`🗂 ${c.saved} ${notDone(c.isAdmin)}`);
  if (c.isAdmin && c.waitingAll > 0) lines.push(`⏳ ${c.waitingAll} ${plural(c.waitingAll, 'tag waits', 'tags wait')} for an admin`);
  if (c.isAdmin && c.savedByOthers) lines.push(`🗂 Saved by others, not sent: ${c.savedByOthers}`);
  const rows = [];
  if (c.saved > 0) {
    const row = [btn(`🗂 My saved tags (${c.saved})`, `${NS}:ms`)];
    if (!c.isAdmin && c.sendable > 0) row.push(btn(`✅ Send all (${c.sendable})`, `${NS}:sa`));
    rows.push(row);
  }
  const more = [];
  if (c.sent > 0) more.push(btn('📨 My sent tags', `${NS}:mt`));
  if (c.isAdmin && c.waitingAll > 0) more.push(btn(`⏳ Waiting tags (${c.waitingAll})`, `${NS}:wl`));
  if (more.length) rows.push(more);
  if (c.isAdmin && c.places > 0) rows.push([btn(`🗂 Tagged shops (${c.places})`, `${NS}:pl`)]);
  rows.push([btn('🏠 Menu', `${NS}:menu`)]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** The line under the card that carries the Share button (a REPLY keyboard). */
function keyboardLine(again = false) {
  return {
    text: again ? '👇 Tap the button to share the position again.' : '👇 This button sends where you are standing.',
    keyboard: { keyboard: [[{ text: SHARE_LABEL, request_location: true }]], resize_keyboard: true, one_time_keyboard: true },
  };
}

/** A plain card with a way back to the menu. */
function notice(text) {
  return { text, keyboard: kb([[btn('🏠 Menu', 'act:__back__')]]) };
}

/** One line that says something did not work, with the way on: the tile, or an admin's waiting tags. */
function failed(text, { admin = false } = {}) {
  const on = admin === 'places' ? btn('🗂 Tagged shops', `${NS}:pl`) : (admin ? btn('⏳ Waiting tags', `${NS}:wl`) : btn('🏪 Tag a shop', `${NS}:home`));
  return { text, keyboard: kb([[on, btn('🏠 Menu', 'act:__back__')]]) };
}

/* ─────────────────────────────── screen 2 ─────────────────────────────── */

/** The line that answers a shared position (it also takes the Share button down). */
function ackLine(at, { replaced = false, isAdmin = false } = {}) {
  return replaced ? `📍 New position saved · ${clock(at)}.` : `📍 Position saved · ${clock(at)}. Not ${isAdmin ? 'finished' : 'sent'} yet.`;
}

/**
 * "Whose shop is this?" `list` = { pg (listPager page of customers), counts: { customerId: n }, q }.
 * A chip carries the customer's ID: a list that changed since the card was drawn cannot make a
 * tap pick another customer. `typed` false = the person has another screen of the bot open, so a
 * typed line is not this card's: a long list then offers 🔎 Search by name, which makes it so.
 */
function who(tag, list, { typed = true } = {}) {
  const id = tag.id;
  const lines = ['👤 Whose shop is this?'];
  const rows = [];
  if (list && list.pg) {
    const { pg, counts = {}, q } = list;
    if (q) {
      lines.push(pg.total
        ? `🔎 "${cut(q, 30)}": ${pg.total} found. Tap the customer, or type again.`
        : `🔎 "${cut(q, 30)}": nobody found. Type again, or add the customer later.`);
    } else if (!pg.total) {
      lines.push('No customer is listed for your store yet.');
    } else {
      lines.push(typed ? 'Tap the customer, or type part of the name.' : 'Tap the customer.');
    }
    if (pg.pages > 1) lines.push(`page ${pg.page + 1} of ${pg.pages}`);
    rows.push(...chunk(pg.items.map((c) => {
      const n = counts[c.customer_id] || 0;
      return btn(`${cut(c.name, n ? 24 : 28)}${n ? ` 📍${n}` : ''}`, `${NS}:c:${id}:${c.customer_id}`);
    }), 2));
    const nav = [];
    if (pg.page > 0) nav.push(btn('◀ Back', `${NS}:cp:${id}:${pg.page - 1}`));
    if (pg.page < pg.pages - 1) nav.push(btn('Next ▶', `${NS}:cp:${id}:${pg.page + 1}`));
    rows.push(nav);
    if (!typed && pg.pages > 1) rows.push([btn(SEARCH, `${NS}:cs:${id}`)]);
    if (q) rows.push([btn('✖ Clear search', `${NS}:cx:${id}`)]);
    rows.push([btn('🆕 New customer', `${NS}:nc:${id}`), btn('⏳ Add customer later', `${NS}:lt:${id}`)]);
  } else if (list && list.failed) {
    lines.push('The customer list could not be read just now.');
    rows.push([btn('🔄 Try again', `${NS}:cr:${id}`), btn('⏳ Add customer later', `${NS}:lt:${id}`)]);
  } else {
    // No list for this person (a marketer, a salesman, or no store on their row). The button asks
    // for the typed name again after a restart, or half an hour later: a typed line alone is not
    // this card's then.
    lines.push(typed ? "Type the name on the shop's signboard." : "Tap ✏️ Type the name, then type the name on the shop's signboard.");
    rows.push([btn('✏️ Type the name', `${NS}:lt:${id}`)]);
  }
  rows.push([btn('🗑 Delete', `${NS}:d:${id}`), btn('🏠 Menu', `${NS}:menu:${id}`)]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** The one typed line of a tag with no customer. */
function shopPrompt(tag, kind) {
  return {
    text: [
      kind === 'new' ? `🆕 New customer · ${label(tag.id)}` : `⏳ Customer to add later · ${label(tag.id)}`,
      "Type the name on the shop's signboard.",
    ].join('\n'),
    keyboard: kb([[btn('⬅ Back', `${NS}:cc:${tag.id}`)]]),
  };
}

/** The typed line that names one place of a customer. */
function placePrompt(tag) {
  return {
    text: [`✏️ Name this place · ${label(tag.id)}`, 'Type a short name that tells it from the customer\'s other places, for example: Kwari shop.',
      tag.placeName ? `Now: ${tag.placeName}` : ''].filter(Boolean).join('\n'),
    keyboard: kb([tag.placeName ? [btn('🧹 No name', `${NS}:px:${tag.id}`)] : [], [btn('⬅ Back', `${NS}:v:${tag.id}`)]]),
  };
}

/* ─────────────────────────────── screen 3 ─────────────────────────────── */

/**
 * The check card. `c` = { isAdmin, near, names, roughM }.
 * An employee sends it for approval; an admin of Railway ADMIN_IDS saves it under a category.
 */
function check(tag, c = {}) {
  const id = tag.id;
  const own = !!c.isAdmin;
  const lines = [
    `🏪 ${own ? 'Check and save' : 'Check and send'} · ${label(id)}`,
    whoLine(tag),
  ];
  if (tag.placeName) lines.push(`📍 ${tag.placeName}`);
  lines.push(`🕙 ${when(tag.at)}`);
  lines.push(...nearLines(tag, c.near, c.names));
  const rough = isRough(tag, c.roughM);
  if (rough) lines.push(`⚠️ The phone gave a rough position (within ${Math.round(tag.accuracy)} m). ${SHARE_LABEL.replace('my position', 'again')} is better.`);
  const ticked = new Set(tag.hint || []);
  const canSave = own && !!tag.customerId;
  if (own && !tag.customerId) {
    lines.push('An admin saves a tag under its customer: tap ⬅ Change customer and pick one.');
  } else {
    lines.push(own ? 'Which category?' : 'What does it sell? Optional.');
  }
  const rows = [];
  if (!own || canSave) {
    rows.push(...chunk((tag.options || []).map((name, i) => btn(`${ticked.has(name) ? '☑' : '☐'} ${cut(name, 18)}`, `${NS}:h:${id}:${i}`)), 3));
  }
  if (own) {
    if (canSave && ticked.size) rows.push([btn('✅ Save', `${NS}:os:${id}`)]);
  } else {
    rows.push([btn('✅ Send for approval', `${NS}:s:${id}`)]);
  }
  rows.push([btn('➕ Save this, tag another', `${NS}:sv:${id}`)]);
  rows.push([btn('✏️ Name this place', `${NS}:pn:${id}`), btn('⬅ Change customer', `${NS}:cc:${id}`)]);
  if (rough) rows.push([btn('📡 Share again', `${NS}:ps:${id}`)]);
  rows.push([btn('🗑 Delete', `${NS}:d:${id}`)]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** 🗑 Delete asks once. */
function deleteAsk(tag) {
  return {
    text: [`🗑 Delete ${label(tag.id)}?`, `${whoShort(tag)} · 🕙 ${when(tag.at)}`, 'The saved position is deleted with it.'].join('\n'),
    keyboard: kb([[btn('🗑 Yes, delete', `${NS}:dy:${tag.id}`), btn('⬅ Keep it', `${NS}:v:${tag.id}`)]]),
  };
}

/** The receipt: the person's record. It carries NO button and stays in the chat. */
function receipt(tag) {
  const lines = [
    `📨 Sent for approval · ${label(tag.id)}`,
    `${whoLine(tag)}${tag.placeName ? ` · ${tag.placeName}` : ''} · 🕙 ${when(tag.at)}`,
    tag.customerId
      ? 'One admin approves it. You will be told.'
      : 'One admin approves it once the customer is named. You will be told.',
  ];
  return { text: lines.join('\n'), keyboard: kb([]) };
}

/** An admin's own tag, saved at once. `others` = how many other admins there are to tell. */
function ownReceipt(tag, { others = 1 } = {}) {
  return {
    text: [
      `✅ Saved · ${label(tag.id)}`,
      `${whoLine(tag)}${tag.placeName ? ` · ${tag.placeName}` : ''}`,
      `🏷 ${(tag.categories || []).join(', ')} · 🕙 ${when(tag.at)}`,
      others > 0 ? 'The other admins are told.' : '',
    ].filter(Boolean).join('\n'),
    keyboard: kb([]),
  };
}

/** The line under a receipt. `saved` = how many tags the person still has unsent. */
function nextLine({ saved = 0, sendable = 0, isAdmin = false } = {}) {
  const rows = [[btn('🏪 Tag another shop', `${NS}:home`), btn('🏠 Menu', 'act:__back__')]];
  if (saved > 0) {
    const row = [btn(`🗂 My saved tags (${saved})`, `${NS}:ms`)];
    if (!isAdmin && sendable > 0) row.push(btn(`✅ Send all (${sendable})`, `${NS}:sa`));
    rows.unshift(row);
  }
  return { text: saved > 0 ? `🗂 ${saved} ${notDone(isAdmin)}.` : 'Another shop?', keyboard: kb(rows) };
}

/** One line for a tag on the person's own screen: kept for later, or sent. */
function keptLine(tag, { isAdmin = false, sent = false } = {}) {
  const how = sent ? '📨 Sent' : (isAdmin ? '🗂 Not finished' : '🗂 Saved, not sent');
  return `${how} · ${label(tag.id)} · ${whoAndPlace(tag)}`;
}

/**
 * Offered under the receipt of tags sent as NEW customers, on a message of its own (rule 12b).
 * `tags` = those whose name is not on the customer list; `canName` = this person has a customer
 * list and can name the customer of a waiting tag.
 */
function prospectOffer(tags, { canName = true } = {}) {
  const list = (Array.isArray(tags) ? tags : [tags]).filter(Boolean);
  const one = list.length === 1;
  const shown = list.slice(0, 6).map((t) => `"${t.shopName}"`).join(', ');
  return {
    text: [
      `🆕 ${shown}${list.length > 6 ? ` and ${list.length - 6} more` : ''} ${one ? 'is' : 'are'} not on the customer list yet.`,
      `Add ${one ? 'it as a prospect' : 'each as a prospect'}. Once an admin has approved that, ${canName
        ? `name the customer on ${one ? label(list[0].id) : 'its tag'} under 📨 My sent tags.`
        : `an admin names the customer on ${one ? label(list[0].id) : 'its tag'}.`}`,
    ].join('\n'),
    keyboard: kb([[btn('🆕 Add Prospect', 'act:add_prospect')]]),
  };
}

/** A tag sent as a new customer whose name IS on the customer list: nobody has to be added. */
function alreadyListed(tag, { canName = true } = {}) {
  return {
    text: `👤 "${tag.shopName}" is on the customer list already. ${canName
      ? `Name it on ${label(tag.id)} under 📨 My sent tags, or an admin does.`
      : `An admin names it on ${label(tag.id)}.`}`,
    keyboard: kb(canName ? [[btn(`👤 Name ${label(tag.id)}`, `${NS}:tw:${tag.id}`)]] : []),
  };
}

/**
 * What ✅ Send all did. `sent` = [{ id, customerId }], `left` = how many stay saved, `canName` = this
 * person can name the customer of a waiting tag.
 */
function sentAll(sent, left, { canName = true } = {}) {
  if (!sent.length) {
    return { text: left
      ? `Nothing was sent: ${left} saved ${plural(left, 'tag has', 'tags have')} no customer yet. Open ${plural(left, 'it', 'each')} and say whose shop it is.`
      : 'Nothing is saved, so nothing was sent.', keyboard: kb([]) };
  }
  const shown = sent.slice(0, 12).map((t) => label(t.id)).join(', ');
  const lines = [`📨 Sent ${sent.length} for approval: ${shown}${sent.length > 12 ? ` and ${sent.length - 12} more` : ''}.`, 'One admin approves each. You will be told.'];
  const unnamed = sent.filter((t) => t.customerId === null);
  if (unnamed.length) {
    const few = unnamed.slice(0, 6).map((t) => label(t.id)).join(', ');
    lines.push(`${few}${unnamed.length > 6 ? ` and ${unnamed.length - 6} more` : ''} ${plural(unnamed.length, 'needs its', 'need their')} customer named first: ${canName ? '📨 My sent tags' : 'an admin does that'}.`);
  }
  if (left) lines.push(`${left} ${plural(left, 'stays', 'stay')} saved: ${plural(left, 'it has', 'they have')} no customer yet.`);
  return { text: lines.join('\n'), keyboard: kb([]) };
}

/* ─────────────────────────────── the tagger's lists ─────────────────────────────── */

/** 🗂 My saved tags. `pg` = a listPager page of tag views. */
function savedList(pg, { sendable = 0, isAdmin = false } = {}) {
  const lines = [`🗂 My saved tags · ${pg.total}`, pg.total ? `Not ${isAdmin ? 'finished' : 'sent'} yet. Tap one to open it.` : 'Nothing is saved.'];
  if (pg.pages > 1) lines.push(`page ${pg.page + 1} of ${pg.pages}`);
  const rows = pg.items.map((t) => [btn(rowText(`${label(t.id)} · `, whoAndPlace(t), ` · ${fmtDate.short(t.at)} ${clock(t.at)}`), `${NS}:o:${t.id}`)]);
  const nav = [];
  if (pg.page > 0) nav.push(btn('◀ Back', `${NS}:ms:${pg.page - 1}`));
  if (pg.page < pg.pages - 1) nav.push(btn('Next ▶', `${NS}:ms:${pg.page + 1}`));
  rows.push(nav);
  if (!isAdmin && sendable > 0) rows.push([btn(`✅ Send all (${sendable})`, `${NS}:sa`)]);
  rows.push([btn('🏪 Tag a shop', `${NS}:home`), btn('🏠 Menu', 'act:__back__')]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** One line of 📨 My sent tags. */
function sentLine(t, names, now) {
  const head = `${label(t.id)} · ${whoAndPlace(t)}`;
  const byName = (id) => (names && names[id]) || 'an admin';
  if (t.status === 'waiting') return `⏳ ${head} · waiting ${ago(t.sentAt, now)}${t.customerId ? '' : ' · needs its customer'}`;
  if (t.status === 'approved') return `✅ ${head} · ${someCategories(t.categories)} · ${t.ownAdmin ? 'saved' : `approved by ${byName(t.decidedBy)}`} ${day(t.decidedAt)}`;
  if (t.status === 'rejected') return `❌ ${head} · rejected by ${byName(t.decidedBy)}: ${t.rejectReason || ''}`;
  if (t.status === 'removed') return `🗑 ${head} · removed ${day(t.removedAt)}`;
  return head;
}

/** 📨 My sent tags. A waiting tag can be opened (to name its customer: `canName` = this person has a customer list). */
function sentList(pg, names, now = Date.now(), { canName = true } = {}) {
  const lines = [`📨 My sent tags · ${pg.total}`];
  if (!pg.total) lines.push('Nothing was sent yet.');
  for (const t of pg.items) lines.push(sentLine(t, names, now));
  if (pg.pages > 1) lines.push(`page ${pg.page + 1} of ${pg.pages}`);
  const rows = chunk(pg.items.filter((t) => t.status === 'waiting')
    .map((t) => btn(`${t.customerId || !canName ? '⏳' : '👤 Name'} ${label(t.id)}`, `${NS}:tw:${t.id}`)), 3);
  const nav = [];
  if (pg.page > 0) nav.push(btn('◀ Back', `${NS}:mt:${pg.page - 1}`));
  if (pg.page < pg.pages - 1) nav.push(btn('Next ▶', `${NS}:mt:${pg.page + 1}`));
  rows.push(nav);
  rows.push([btn('🏪 Tag a shop', `${NS}:home`), btn('🏠 Menu', 'act:__back__')]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** The tagger's own view of a tag that waits. `c` = { now, canRemind, canName } (`canName` false = no customer list). */
function waitingMine(tag, c = {}) {
  const canName = c.canName !== false;
  const lines = [
    `⏳ Waiting for an admin · ${label(tag.id)}`,
    `${whoLine(tag)}${tag.placeName ? ` · ${tag.placeName}` : ''}`,
    ...typedLine(tag),
    `🕙 ${when(tag.at)} · sent ${ago(tag.sentAt, c.now)} ago`,
  ];
  if (!tag.customerId) lines.push(canName ? 'It can be approved once its customer is named.' : 'An admin names its customer, then it can be approved.');
  const rows = [];
  if (!tag.customerId && canName) rows.push([btn('👤 Name the customer', `${NS}:tn:${tag.id}`)]);
  if (c.canRemind) rows.push([btn('🔔 Remind admins', `${NS}:rn:${tag.id}`)]);
  rows.push([btn('⬅ My sent tags', `${NS}:mt`)]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/* ─────────────────────────────── the admin ─────────────────────────────── */

/** The message every other admin is sent for ONE waiting tag. `c` = { names, near, again, now }: `again` = the tagger asked again. */
function adminNotice(tag, c = {}) {
  const from = (c.names && c.names[tag.by]) || 'An employee';
  const lines = [
    `🏪 Shop tag to approve · ${label(tag.id)}`,
    `From: ${from} · ${when(tag.at)}`,
    tag.customerId ? `👤 ${whoAndPlace(tag)}` : `${whoLine(tag)}${tag.placeName ? ` · ${tag.placeName}` : ''}`,
    ...typedLine(tag),
  ];
  if ((tag.hint || []).length) lines.push(`🏷 ${from} ticked: ${tag.hint.join(', ')}`);
  lines.push(...nearLines(tag, c.near, c.names, { admin: true }));
  if (c.again) lines.unshift(`🔔 ${from} asks again · waiting ${ago(tag.sentAt, c.now)}`);
  return { text: lines.join('\n'), keyboard: kb([[btn('📍 Open to approve', `${NS}:ao:${tag.id}`)]]) };
}

/** ONE message for three tags or more from one Send. */
function adminBundle(n, fromName) {
  return { text: `🏪 ${fromName || 'An employee'} sent ${n} shop tags for approval.`, keyboard: kb([[btn('⏳ Open the waiting tags', `${NS}:wl`)]]) };
}

/** The bitmask of ticked categories, as the buttons carry it. */
const maskToText = (mask) => Number(mask || 0).toString(36);
const textToMask = (s) => (typeof s === 'string' && /^[0-9a-z]{1,6}$/.test(s) ? parseInt(s, 36) : 0);
/** The names a mask ticks. A mask that points beyond the list ticks NOTHING: no button of this bot carries one. */
const ticksOf = (options, mask) => {
  const list = options || [];
  return mask > 0 && mask < 2 ** list.length ? list.filter((_, i) => (mask >> i) & 1) : [];
};

/**
 * The tag an admin opened (the map message sits above it). Every chip opens UNTICKED: the
 * tagger's ticks are printed as a hint and never applied ("the admin will accept it under the
 * right category of product"). `c` = { names, near, mask, mapFailed }.
 */
function adminOpen(tag, c = {}) {
  const id = tag.id;
  const from = (c.names && c.names[tag.by]) || 'An employee';
  const mask = ticksOf(tag.options, c.mask).length ? c.mask : 0;
  const lines = [
    `🏪 ${label(id)} · ${tag.customerId ? whoAndPlace(tag) : (tag.shopKind === 'new' ? `New customer: "${tag.shopName}"` : `Customer to add later: "${tag.shopName}"`)}`,
    `${from} · ${when(tag.at)}${Number.isFinite(tag.accuracy) ? ` · within ${Math.round(tag.accuracy)} m` : ''}`,
  ];
  if (!tag.customerId && tag.placeName) lines.push(`📍 ${tag.placeName}`);
  lines.push(...typedLine(tag));
  if ((tag.hint || []).length) lines.push(`🏷 ${from} ticked: ${tag.hint.join(', ')}`);
  lines.push(...nearLines(tag, c.near, c.names, { admin: true }));
  const rows = [];
  if (c.mapFailed) {
    // No map, no approval: the admin approves what they saw on the map.
    lines.push('🗺 The map could not be sent just now. Tap ⬅ Waiting tags and open it again.');
    rows.push([btn('❌ Reject', `${NS}:ar:${id}`)]);
  } else if (tag.customerId) {
    lines.push('Which category?');
    rows.push(...chunk((tag.options || []).map((name, i) => btn(`${(mask >> i) & 1 ? '☑' : '☐'} ${cut(name, 18)}`, `${NS}:av:${id}:${maskToText(mask ^ (1 << i))}:${tag.rev}`)), 3));
    const picked = ticksOf(tag.options, mask);
    if (picked.length) rows.push([btn(cut(`✅ Approve under ${picked.join(', ')}`, 60), `${NS}:ok:${id}:${tag.rev}:${maskToText(mask)}`)]);
    rows.push([btn('👤 Change customer', `${NS}:an:${id}`), btn('❌ Reject', `${NS}:ar:${id}`)]);
  } else {
    lines.push('It needs its customer before it can be approved.');
    rows.push([btn('👤 Name the customer', `${NS}:an:${id}`), btn('❌ Reject', `${NS}:ar:${id}`)]);
  }
  rows.push([btn('⬅ Waiting tags', `${NS}:wb:${id}`)]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** Rule 27: a tag that has waited as long as the limit says its age first. */
function adminOld(tag, c = {}) {
  const from = (c.names && c.names[tag.by]) || 'An employee';
  return {
    text: [`⚠️ This tag has waited ${c.ageDays} ${plural(c.ageDays, 'day')}`, `${label(tag.id)} · ${whoAndPlace(tag)}`, `From ${from} · sent ${day(tag.sentAt)}`].join('\n'),
    keyboard: kb([[btn('✅ Approve anyway', `${NS}:oy:${tag.id}:${tag.rev}:${maskToText(c.mask)}`), btn('⬅ Back', `${NS}:av:${tag.id}:${maskToText(c.mask)}:${tag.rev}`)]]),
  };
}

/** ❌ Reject asks one reason. */
function adminRejectAsk(tag) {
  return {
    text: [`❌ Reject ${label(tag.id)} · ${whoAndPlace(tag)}?`, 'Pick the reason. The person who tagged is told.'].join('\n'),
    keyboard: kb([...chunk(REJECT_REASONS.map((r, k) => btn(r, `${NS}:ax:${tag.id}:${k}:${tag.rev}`)), 2), [btn('⬅ Back', `${NS}:av:${tag.id}:0`)]]),
  };
}

/** What a decided tag reads on every admin's card. */
function decidedText(tag, names) {
  const nameOf = (id) => (names && names[id]) || 'an admin';
  const byName = nameOf(tag.decidedBy);
  const head = `🏪 ${label(tag.id)} · ${whoAndPlace(tag)}`;
  if (tag.status === 'approved' || tag.status === 'removed') {
    const gone = tag.status === 'removed' ? `\n🗑 Removed by ${nameOf(tag.removedBy)} · ${tag.removeReason || ''} · ${when(tag.removedAt)}` : '';
    return `${head}\n✅ Approved by ${byName} · ${(tag.categories || []).join(', ')} · ${when(tag.decidedAt)}${gone}`;
  }
  if (tag.status === 'rejected') return `${head}\n❌ Rejected by ${byName} · ${tag.rejectReason || ''} · ${when(tag.decidedAt)}`;
  return head;
}

/** What the person who tagged is told. */
function taggerNotice(tag, names) {
  const byName = (names && names[tag.decidedBy]) || 'an admin';
  if (tag.status === 'rejected') return `❌ Rejected by ${byName} · ${label(tag.id)} · ${tag.rejectReason || ''}`;
  const gone = tag.status === 'removed' ? `\n🗑 Removed since then · ${tag.removeReason || ''}` : ''; // told late: Telegram had refused the first time
  return `✅ Approved by ${byName} · ${label(tag.id)} · ${whoAndPlace(tag)} · ${(tag.categories || []).join(', ')}${gone}`;
}

/** What the other admins are told about an admin's own saved tag. */
function ownSavedNotice(tag, names) {
  const byName = (names && names[tag.by]) || 'An admin';
  return `🏪 ${byName} tagged a shop of ${whoAndPlace(tag)} and saved it · ${label(tag.id)} · ${(tag.categories || []).join(', ')}`;
}

/** ⏳ Waiting tags, oldest first. */
function waitingList(pg, names, now = Date.now()) {
  const lines = [`⏳ Shop tags waiting · ${pg.total}`, pg.total ? 'Oldest first. Tap one to open it.' : 'Nothing waits.'];
  if (pg.pages > 1) lines.push(`page ${pg.page + 1} of ${pg.pages}`);
  const rows = pg.items.map((t) => [btn(rowText(`${label(t.id)} · ${cut((names && names[t.by]) || 'employee', 20)} · `, whoAndPlace(t), ` · ${ago(t.sentAt, now)}`), `${NS}:ao:${t.id}`)]);
  const nav = [];
  if (pg.page > 0) nav.push(btn('◀ Back', `${NS}:wl:${pg.page - 1}`));
  if (pg.page < pg.pages - 1) nav.push(btn('Next ▶', `${NS}:wl:${pg.page + 1}`));
  rows.push(nav);
  rows.push([btn('⬅ Approvals', 'abx:back'), btn('🏠 Menu', 'act:__back__')]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/**
 * A customer picker on a WAITING tag: the admin's (`an`, every customer) or the tagger's own
 * (`tn`, their area). A chip carries the tag's rev and the customer's id.
 * `list` = { pg, q, failed }, `verbs` = { page, pick, clear, back }. `typed` false = another screen
 * of the bot is open, so a typed line is not this card's.
 */
function namePicker(tag, list, verbs, { typed = true } = {}) {
  const id = tag.id;
  const lines = [`👤 ${tag.customerId ? 'Change the customer' : 'Name the customer'} · ${label(id)}`];
  if (tag.customerId) lines.push(`Now: ${tag.customerName || ''}`);
  if (!tag.customerId || tag.shopName) lines.push(`Typed at the shop: "${tag.shopName || ''}"`);
  const rows = [];
  if (list.failed) {
    lines.push('The customer list could not be read just now.');
    rows.push([btn('🔄 Try again', `${NS}:${verbs.page}:${id}:0`)]);
  } else {
    const { pg, q } = list;
    lines.push(q
      ? (pg.total ? `🔎 "${cut(q, 30)}": ${pg.total} found.` : `🔎 "${cut(q, 30)}": nobody found. Type again.`)
      : (typed ? 'Tap the customer, or type part of the name.' : 'Tap the customer.'));
    if (pg.pages > 1) lines.push(`page ${pg.page + 1} of ${pg.pages}`);
    rows.push(...chunk(pg.items.map((c) => btn(cut(c.name, 28), `${NS}:${verbs.pick}:${id}:${tag.rev}:${c.customer_id}`)), 2));
    const nav = [];
    if (pg.page > 0) nav.push(btn('◀ Back', `${NS}:${verbs.page}:${id}:${pg.page - 1}`));
    if (pg.page < pg.pages - 1) nav.push(btn('Next ▶', `${NS}:${verbs.page}:${id}:${pg.page + 1}`));
    rows.push(nav);
    if (!typed && pg.pages > 1) rows.push([btn(SEARCH, `${NS}:${verbs.page}:${id}:0:s`)]);
    if (q) rows.push([btn('✖ Clear search', `${NS}:${verbs.page}:${id}:0:x`)]);
  }
  rows.push([btn('⬅ Back to the tag', verbs.back)]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/* ─────────────────────────────── lines the bot sends by itself ─────────────────────────────── */

/**
 * Each working morning, to a person whose tags are saved and not sent. `daysLeft` null = a saved
 * tag is never deleted; `due` = how many of them go on that same morning, the oldest with them.
 */
function unsentReminder({ n, sendable = n, oldestId, daysLeft, due = 1, isAdmin = false }) {
  const inDays = daysLeft <= 0 ? 'today' : (daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`);
  const row = [btn('🗂 My saved tags', `${NS}:ms`)];
  if (!isAdmin && sendable > 0) row.push(btn('✅ Send all', `${NS}:sa`));
  const end = daysLeft === null ? '' : ` ${label(oldestId)} ${due > 1 ? `and ${due - 1} more are` : 'is'} deleted ${inDays}.`;
  return {
    text: `🗂 ${n} shop ${plural(n, 'tag is', 'tags are')} ${isAdmin ? 'not finished' : 'saved and not sent'}.${end}`,
    keyboard: kb([row]),
  };
}

/** Each working morning, to the admins, while any tag waits. */
function waitingReminder(n, oldestSentAt, now = Date.now()) {
  return {
    text: `🏪 ${n} shop ${plural(n, 'tag waits', 'tags wait')} for approval. The oldest has waited ${ago(oldestSentAt, now)}.`,
    keyboard: kb([[btn('⏳ Waiting tags', `${NS}:wl`)]]),
  };
}

/** A saved tag that was never sent is deleted after the limit: the person is told. */
function sweptNotice(t, draftDays, { isAdmin = false } = {}) {
  const whose = t.customerName || (t.shopName ? `"${t.shopName}"` : 'no customer yet');
  return `🗂 Your saved shop tag ${label(t.id)} (${whose}, ${day(t.at)}) was not ${isAdmin ? 'finished' : 'sent'} in ${draftDays} ${plural(draftDays, 'day')} and was deleted.`;
}

module.exports = {
  unsentReminder, waitingReminder, sweptNotice,
  NS, PER_PAGE, REJECT_REASONS, REMOVE_REASONS, SHARE_LABEL, NOT_AVAILABLE,
  label, when, day, clock, ago, cut, someCategories, whoLine, whoShort, whoAndPlace, placeLabel, nearLines, isRough,
  home, keyboardLine, notice, failed, ackLine, who, shopPrompt, placePrompt,
  check, deleteAsk, receipt, ownReceipt, nextLine, keptLine, prospectOffer, alreadyListed, sentAll,
  savedList, sentLine, sentList, waitingMine,
  adminNotice, adminBundle, adminOpen, adminOld, adminRejectAsk, decidedText, taggerNotice, ownSavedNotice,
  waitingList, namePicker, maskToText, textToMask, ticksOf,
  _internals: { kb, btn, chunk, plural },
};
