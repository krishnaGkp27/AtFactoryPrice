'use strict';

/**
 * PWK-1 — 📷 Photo Work cards. Pure builders: nothing is read or sent here.
 * Each returns { text, keyboard } with `keyboard` ready to pass as
 * reply_markup ({ inline_keyboard }). Texts are PLAIN (no parse_mode), so a
 * design or person name needs no escaping.
 *
 * Callback data (handled by the screens):
 *   pwk:as                      👤 Assign
 *   pwk:list:<page>             📋 Show all, one page
 *   pwk:u:<assignment>:<index>  a design chip on the employee's card
 *   pwk:now:<assignment>        🔔 Remind now
 *   pwk:stop:<assignment>       ⏹ Stop
 *   pwk:home                    back to the tile
 */

const { leftOf, intervalWords, lagosParts } = require('./photoWork');

const PREVIEW = 5;        // designs named on the admins' card
const CHIPS = 12;         // design chips on the employee's card
const LIST_PAGE = 12;     // designs per Show all page
const NAME_ON_BUTTON = 20;

const kb = (rows) => ({ inline_keyboard: rows });
const short = (s, n) => {
  const t = String(s == null ? '' : s).trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const nameIn = (names, id) => (names && id != null && names[String(id)]) || (id == null ? '' : String(id));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "14:00" when the instant is on the Lagos day of `now`, else "Sat 08:00". */
function whenWords(at, now) {
  if (!at) return '';
  const p = lagosParts(at);
  const hm = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
  if (p.day === lagosParts(now || new Date()).day) return hm;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][p.weekday];
  return `${wd} ${hm}`;
}

/**
 * The admins' card (spec §2) and, with `forTile`, the admin's tile (§3):
 * plus one line per assignment with 🔔 Remind now · ⏹ Stop for each.
 * @param {{designs: Array, byKey: Map}} missingResult
 * @param {object[]} assignments the active assignments
 * @param {object} names { id: name }
 * @param {{forTile?: boolean, now?: Date}} [opts]
 */
function adminCard(missingResult, assignments = [], names = {}, { forTile = false, now } = {}) {
  const designs = (missingResult && missingResult.designs) || [];
  const active = (assignments || []).filter((a) => a && a.status === 'active');

  if (!designs.length && forTile && !active.length) {
    return {
      text: '✅ Every design on the shelf has its photo.',
      keyboard: kb([]),
    };
  }

  const lines = [`📷 Photos needed · ${plural(designs.length, 'design', 'designs')}`];
  if (designs.length) {
    const shown = designs.slice(0, PREVIEW).map((d) => d.design).join(' · ');
    const more = designs.length > PREVIEW ? ` …and ${designs.length - PREVIEW} more` : '';
    lines.push(`${shown}${more}`);
  }

  const counts = active.map((a) => ({ a, ...leftOf(a, missingResult) }));
  const unassigned = designs.filter((d) => !d.holderId && !d.pending).length;
  const waiting = designs.filter((d) => d.pending).length;
  if (counts.length || waiting) {
    const parts = counts.map(({ a, left }) => `With ${nameIn(names, a.assigneeId)}: ${left.length}`);
    parts.push(`Not assigned: ${unassigned}`);
    if (waiting) parts.push(`Waiting for approval: ${waiting}`);
    lines.push(parts.join(' · '));
  }

  const rows = [];
  if (forTile && counts.length) {
    lines.push('');
    for (const { a, left, waiting: w } of counts) {
      const bits = [`👤 ${nameIn(names, a.assigneeId)}`, `${left.length} left`];
      if (w.length) bits.push(`${w.length} waiting`);
      bits.push(intervalWords(a.intervalMin));
      if (a.nextDueAt) bits.push(`next ${whenWords(a.nextDueAt, now)}`);
      lines.push(bits.join(' · '));
      const who = short(nameIn(names, a.assigneeId), NAME_ON_BUTTON);
      rows.push([
        { text: `🔔 Remind now · ${who}`, callback_data: `pwk:now:${a.id}` },
        { text: `⏹ Stop · ${who}`, callback_data: `pwk:stop:${a.id}` },
      ]);
    }
  }
  rows.push([
    { text: '👤 Assign', callback_data: 'pwk:as' },
    { text: '📋 Show all', callback_data: 'pwk:list:0' },
  ]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/**
 * The employee's card (spec §5).
 * @param {object} assignment
 * @param {Array<{design, index}>} left
 * @param {Array<{design, index}>} waiting
 * @param {object} names { id: name }
 */
function employeeCard(assignment, left = [], waiting = [], names = {}) {
  const lines = [
    `📷 Photos to upload · ${left.length} left`,
    `From ${nameIn(names, assignment.assignedBy)} · ${intervalWords(assignment.intervalMin)}`,
  ];
  if (waiting.length) lines.push(`⏳ ${waiting.length} waiting for approval`);
  if (left.length > CHIPS) lines.push(`…and ${left.length - CHIPS} more`);
  const rows = [];
  const chips = left.slice(0, CHIPS).map((l) => ({
    text: `📷 ${l.design}`, callback_data: `pwk:u:${assignment.id}:${l.index}`,
  }));
  for (let i = 0; i < chips.length; i += 2) rows.push(chips.slice(i, i + 2));
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/**
 * 📋 Show all — every missing design, twelve to a page, with its stock and
 * who holds it (spec §3).
 * @param {{designs: Array}} missingResult
 * @param {number} page 0-based; clamped
 * @param {object} [names] { id: name }
 */
function listPage(missingResult, page = 0, names = {}) {
  const designs = (missingResult && missingResult.designs) || [];
  const pages = Math.max(1, Math.ceil(designs.length / LIST_PAGE));
  const p = Math.min(Math.max(0, Math.floor(Number(page) || 0)), pages - 1);
  const lines = [`📋 Designs without a photo · ${designs.length}`];
  if (pages > 1) lines.push(`page ${p + 1} of ${pages}`);
  if (!designs.length) lines.push('Every design on the shelf has its photo.');
  for (const d of designs.slice(p * LIST_PAGE, (p + 1) * LIST_PAGE)) {
    let who;
    if (d.pending) who = '⏳ waiting for approval';
    else if (d.holderId) who = nameIn(names, d.holderId);
    else who = 'not assigned';
    lines.push(`${d.design} · ${d.stock} · ${who}`);
  }
  const rows = [];
  const nav = [];
  if (p > 0) nav.push({ text: '◀ Back', callback_data: `pwk:list:${p - 1}` });
  if (p < pages - 1) nav.push({ text: 'Next ▶', callback_data: `pwk:list:${p + 1}` });
  if (nav.length) rows.push(nav);
  rows.push([{ text: '⬅ Photo Work', callback_data: 'pwk:home' }]);
  return { text: lines.join('\n'), keyboard: kb(rows) };
}

/** The employee's live card once nothing is left (spec §6). */
function doneCard() {
  return { text: '✅ All photos done — thank you.', keyboard: kb([]) };
}

/** The employee's live card after ⏹ Stop (spec §6). */
function stoppedCard(byName) {
  return { text: `⏹ Photo work stopped by ${byName || 'an admin'}.`, keyboard: kb([]) };
}

/** To the assigner when the work is done (spec §6). */
function finishedNotice(assigneeName, count) {
  return { text: `✅ ${assigneeName} finished the photo work · ${plural(count, 'design', 'designs')}.`, keyboard: kb([]) };
}

/**
 * To the assigner, once, when Telegram refuses the card for good (the person
 * never pressed Start, or blocked the bot). Names the 🔔 Remind now button as
 * the tile prints it.
 */
function unreachableNotice(assigneeName) {
  const button = `🔔 Remind now · ${short(assigneeName, NAME_ON_BUTTON)}`;
  return {
    text: `⚠️ Could not reach ${assigneeName} — the photo work card was not delivered. `
      + `They must open the bot once (press Start); it is tried again tomorrow, or tap ${button}.`,
    keyboard: kb([]),
  };
}

/** An employee who holds no assignment (spec §3). */
function noWorkCard() {
  return { text: '📷 No photo work is assigned to you.', keyboard: kb([]) };
}

/** The line the admin's screen shows after an assignment (spec §4). */
function assignedLine(count, assigneeName, intervalMin) {
  return `✅ ${plural(count, 'design', 'designs')} given to ${assigneeName} · ${intervalWords(intervalMin)}`;
}

module.exports = {
  adminCard,
  employeeCard,
  listPage,
  doneCard,
  stoppedCard,
  finishedNotice,
  unreachableNotice,
  noWorkCard,
  assignedLine,
  PREVIEW,
  CHIPS,
  LIST_PAGE,
  _internals: { whenWords },
};
