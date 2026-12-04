'use strict';

/**
 * PGN-1 (04-Dec-2026) — one way to page a list of chips.
 *
 * The grammar is the owner's (CRM-R1, 30-Oct-2026: "a Next button and a
 * Back button"), first drawn on 👤 Customer Details: the nav row sits
 * directly under the items, `◀ Back` when there is a page before, `Next ▶`
 * when there is one after, and the card's text says `page 2 of 4`.
 *
 * Three promises every caller relies on:
 *  - a list that fits ONE page draws no nav row and no page line, so that
 *    screen stays byte-identical to what it was before it was paged;
 *  - a chip carries its item's ABSOLUTE index into the whole list
 *    (`pg.start + i`), so a tap means the same thing on whichever page it
 *    sits — the session keeps the whole list, never the page;
 *  - a page number that no longer exists (the list shrank, an old button)
 *    is clamped to the nearest page, never an error and never an empty page.
 *
 * Pure: no I/O, no session. The labels live here and nowhere else.
 */

const PREV_LABEL = '◀ Back';
const NEXT_LABEL = 'Next ▶';

/**
 * One page of a list.
 * @template T
 * @param {T[]} list  the WHOLE list, in display order
 * @param {number|string} page  zero-based page asked for (anything unreadable = 0)
 * @param {number} size  items a page holds (at least 1)
 * @returns {{items: T[], page: number, pages: number, total: number, start: number, size: number}}
 *   `page` is the page actually drawn (clamped); `start` is the absolute
 *   index of `items[0]` in the whole list.
 */
function paginate(list, page, size) {
  const all = Array.isArray(list) ? list : [];
  const per = Math.max(1, Math.floor(Number(size)) || 1);
  const pages = Math.max(1, Math.ceil(all.length / per));
  const asked = Math.floor(Number(page));
  const p = Math.min(Math.max(0, Number.isFinite(asked) ? asked : 0), pages - 1);
  const start = p * per;
  return { items: all.slice(start, start + per), page: p, pages, total: all.length, start, size: per };
}

/**
 * The nav row for a page: `[]` when everything fits one page, else
 * `◀ Back` (when a page comes before) and `Next ▶` (when one comes after).
 * @param {{page: number, pages: number}} pg  from {@link paginate}
 * @param {(page: number) => string} callbackFor  callback_data for a page number
 * @returns {Array<{text: string, callback_data: string}>}
 */
function navRow(pg, callbackFor) {
  if (!pg || pg.pages <= 1) return [];
  const row = [];
  if (pg.page > 0) row.push({ text: PREV_LABEL, callback_data: callbackFor(pg.page - 1) });
  if (pg.page < pg.pages - 1) row.push({ text: NEXT_LABEL, callback_data: callbackFor(pg.page + 1) });
  return row;
}

/**
 * `page 2 of 4`, or '' when everything fits one page.
 * @param {{page: number, pages: number}} pg
 * @returns {string}
 */
function pageLine(pg) {
  if (!pg || pg.pages <= 1) return '';
  return `page ${pg.page + 1} of ${pg.pages}`;
}

/**
 * The page line with its separator in front (` · page 2 of 4`), or '' on a
 * one-page list — for appending to a line of the card's text.
 * @param {{page: number, pages: number}} pg
 * @param {string} [sep]
 * @returns {string}
 */
function pageSuffix(pg, sep = ' · ') {
  const line = pageLine(pg);
  return line ? `${sep}${line}` : '';
}

module.exports = { paginate, navRow, pageLine, pageSuffix, PREV_LABEL, NEXT_LABEL };
