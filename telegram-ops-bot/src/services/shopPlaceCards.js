'use strict';

/**
 * TAG-1 step 2 — 🗂 Tagged shops and a customer's places: every word about an
 * APPROVED place (shopTagCards holds the words of a tag on its way there).
 *
 * Pure builders: `{ text, keyboard }`, plain text, no coordinate. The map
 * message is the only way the bot shows a position.
 */

const crypto = require('crypto');
const cards = require('./shopTagCards');

const { NS, label, when, day, cut, whoShort, someCategories, REMOVE_REASONS } = cards;
const { kb, btn, chunk, plural } = cards._internals;

/** The three ways the list is cut, as the buttons name them. */
const KINDS = { c: 'customer', k: 'category', p: 'person' };

/** A customer's id as a button can carry it. The bot's own ids are short; one typed by hand on the sheet may not be. */
const ID_BYTES = 40;
const fitsButton = (id) => Buffer.byteLength(String(id || '')) <= ID_BYTES;
/** What a button of the lists names a customer by: the id, or (too long for a button) `#` and a short key of it. */
const customerKey = (id) => (fitsButton(id) && !String(id).startsWith('#') ? String(id) : `#${categoryKey(id)}`);

/** A short key that names a category on a button (a name can be longer than a button carries). Of the name exactly as it is stored: two spellings are two lists. */
function categoryKey(name) {
  return crypto.createHash('sha1').update(String(name || '')).digest('hex').slice(0, 8);
}

/** A place by its own name, or by its number and day (no place number is ever counted). */
function placeName(t) {
  return t.placeName || `${label(t.id)} · ${day(t.at)}`;
}

/** `Kwari shop · Cashmere, TR · tagged 31-Dec-2026 by Abdul`, in one line: the first categories, and how many more. */
function placeLine(t, names) {
  const who = (names && names[t.by]) || 'an employee';
  return `${t.placeName || label(t.id)} · ${someCategories(t.categories, 30)} · tagged ${day(t.at)} by ${who}`;
}

const pager = (pg, data) => {
  const row = [];
  if (pg.page > 0) row.push(btn('◀ Back', data(pg.page - 1)));
  if (pg.page < pg.pages - 1) row.push(btn('Next ▶', data(pg.page + 1)));
  return row;
};
const pageLine = (pg) => (pg.pages > 1 ? [`page ${pg.page + 1} of ${pg.pages}`] : []);

/** 🗂 Tagged shops: the figures, and the three ways in. `s` = the repository's placeSummary(). */
function summary(s) {
  const n = s.total;
  const lines = [`🗂 Tagged shops · ${n}`];
  if (!n) {
    lines.push('No shop is on the list.');
    return { text: lines.join('\n'), keyboard: kb([[btn('⬅ Tag a shop', `${NS}:home`), btn('🏠 Menu', 'act:__back__')]]) };
  }
  lines.push(`${s.byCustomer.length} ${plural(s.byCustomer.length, 'customer')} · ${s.byCategory.length} ${plural(s.byCategory.length, 'category', 'categories')} · tagged by ${s.byPerson.length} ${plural(s.byPerson.length, 'person', 'people')}`);
  return {
    text: lines.join('\n'),
    keyboard: kb([
      [btn('👤 By customer', `${NS}:pg:c:0`), btn('🏷 By category', `${NS}:pg:k:0`)],
      [btn('🧑 By person', `${NS}:pg:p:0`)],
      [btn('⬅ Tag a shop', `${NS}:home`), btn('🏠 Menu', 'act:__back__')],
    ]),
  };
}

/** One way in: the customers, the categories or the people, most places first. `pg.items` = [{ key, name, n }]. */
function groups(kind, pg) {
  const word = KINDS[kind];
  const many = { c: 'customers', k: 'categories', p: 'people' }[kind];
  const lines = [`🗂 Tagged shops · by ${word}`, `${pg.total} ${pg.total === 1 ? word : many}, the most places first. Tap one.`, ...pageLine(pg)];
  return {
    text: lines.join('\n'),
    keyboard: kb([
      ...chunk(pg.items.map((g) => btn(`${cut(g.name, 24)} · ${g.n}`, `${NS}:pf:${kind}:${g.key}:0`)), 2),
      pager(pg, (p) => `${NS}:pg:${kind}:${p}`),
      [btn('⬅ Tagged shops', `${NS}:pl`), btn('🏠 Menu', 'act:__back__')],
    ]),
  };
}

/** The places of one customer, category or person. `pg.items` = places with `customerName`. */
function places(kind, key, title, pg) {
  const sign = { c: '👤', k: '🏷', p: '🧑' }[kind];
  const back = `${kind}:${key}:${pg.page}`;
  const row = (t) => (kind === 'c'
    ? `${placeName(t)} · ${(t.categories || []).join(', ')}`
    : `${whoShort(t)} · ${placeName(t)}`);
  return {
    text: [`${sign} ${title} · ${pg.total} ${plural(pg.total, 'place')}`, pg.total ? 'Tap one to open it.' : 'No place is left here.', ...pageLine(pg)].join('\n'),
    keyboard: kb([
      ...pg.items.map((t) => [btn(cut(row(t), 58), `${NS}:pi:${t.id}:${back}`)]),
      pager(pg, (p) => `${NS}:pf:${kind}:${key}:${p}`),
      [btn(`⬅ By ${KINDS[kind]}`, `${NS}:pg:${kind}:@${key}`), btn('🏠 Menu', 'act:__back__')],
    ]),
  };
}

/**
 * One place. `back` = `<kind>:<key>:<page>` of the list it was opened from ('' = the figures).
 * 🗑 is the last row on purpose: the card that asks for the reason has ⬅ Keep it there, so a second
 * tap of the same finger removes nothing (each reason is final).
 */
function place(t, names, back) {
  const who = (id) => (names && names[id]) || 'an employee';
  const lines = [
    `📍 ${whoShort(t)} · ${placeName(t)}`,
    `🏷 ${(t.categories || []).join(', ')}`,
    `Tagged by ${who(t.by)} · ${when(t.at)}`,
    t.ownAdmin ? `✅ Saved by ${who(t.decidedBy)} · ${when(t.decidedAt)}` : `✅ Approved by ${who(t.decidedBy)} · ${when(t.decidedAt)}`,
  ];
  if (t.placeName) lines.splice(1, 0, label(t.id));
  return {
    text: lines.join('\n'),
    keyboard: kb([
      [btn('🗺 Show on map', `${NS}:pm:${t.id}`)],
      [btn('⬅ Back', back ? `${NS}:pf:${back}` : `${NS}:pl`), btn('🏠 Menu', 'act:__back__')],
      [btn('🗑 Remove this place', `${NS}:pr:${t.id}:${back}`)],
    ]),
  };
}

/** 🗑 Remove this place asks the reason. `others` = are there other admins to tell. */
function removeAsk(t, back, { others = true } = {}) {
  return {
    text: [`🗑 Remove ${whoShort(t)} · ${placeName(t)}?`, `Pick the reason. It is no longer shown as a place; who tagged and approved it stays on record.${others ? ' The other admins are told.' : ''}`].join('\n'),
    keyboard: kb([
      ...chunk(REMOVE_REASONS.map((r, k) => btn(r, `${NS}:pd:${t.id}:${k}:${back}`)), 2),
      [btn('⬅ Keep it', `${NS}:pi:${t.id}:${back}`)],
    ]),
  };
}

/** What a removed place reads on the card it was removed from. */
function removed(t, names, back) {
  const who = (names && names[t.removedBy]) || 'an admin';
  return {
    text: [`📍 ${whoShort(t)} · ${placeName(t)}`, `🗑 Removed by ${who} · ${t.removeReason || ''} · ${when(t.removedAt)}`].join('\n'),
    keyboard: kb([[btn('⬅ Back', back ? `${NS}:pf:${back}` : `${NS}:pl`), btn('🏠 Menu', 'act:__back__')]]),
  };
}

/** What the other admins are told about a removed place (no day in it: a day beside the reason would read as the day it closed). */
function removedNotice(t, names) {
  const who = (names && names[t.removedBy]) || 'An admin';
  return `🗑 ${who} removed a shop of ${whoShort(t)} · ${t.placeName ? `${t.placeName} · ` : ''}${label(t.id)} · ${t.removeReason || ''}`;
}

/** A customer's places, opened from 👤 Customer Details (a message of its own, closed by ✖ Close). */
function customerPlaces(customerId, customerName, pg) {
  return {
    text: [`📍 ${customerName} · ${pg.total} ${plural(pg.total, 'place')}`, 'Tap one to see it on the map.', ...pageLine(pg)].join('\n'),
    keyboard: kb([
      ...pg.items.map((t) => [btn(cut(`${placeName(t)} · ${(t.categories || []).join(', ')}`, 58), `${NS}:pm:${t.id}`)]),
      pager(pg, (p) => `${NS}:pc:${customerId}:${p}`),
      [btn('✖ Close', `${NS}:pz`)],
    ]),
  };
}

/** The two lines of a map message (Telegram shows them under the map), and its way out. */
function mapCaption(t, names) {
  const who = (names && names[t.by]) || 'an employee';
  return {
    title: cut(`${whoShort(t)} · ${placeName(t)}`, 64),
    address: cut(`${(t.categories || []).join(', ')} · tagged ${day(t.at)} by ${who}`, 120),
    keyboard: kb([[btn('✖ Close', `${NS}:pz`)]]),
  };
}

module.exports = {
  KINDS, cut, fitsButton, customerKey, categoryKey, placeName, placeLine,
  summary, groups, places, place, removeAsk, removed, removedNotice, customerPlaces, mapCaption,
};
