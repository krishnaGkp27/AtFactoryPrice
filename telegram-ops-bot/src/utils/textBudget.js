'use strict';

/**
 * PGN-1 (04-Dec-2026) — name every item a card lists, within the room a
 * Telegram message has (4,096 characters).
 *
 * Owner: no list is silently cut. A card that used to print twelve designs
 * and "…+N more designs" now prints every design while they fit, and past
 * that names the rest by code on one line. A line is never cut in the
 * middle; an item is either printed whole or counted.
 *
 * Pure: no I/O.
 */

/**
 * How many leading items fit, joined by `sep`, within `budget` characters.
 * @param {string[]} items
 * @param {number} budget
 * @param {string} [sep]
 * @returns {number}
 */
function countWithin(items, budget, sep = '\n') {
  const list = Array.isArray(items) ? items : [];
  let used = 0;
  let n = 0;
  for (const item of list) {
    const add = String(item).length + (n ? sep.length : 0);
    if (used + add > budget) break;
    used += add;
    n += 1;
  }
  return n;
}

/**
 * Items joined by `sep` while the text stays within `budget` characters,
 * then ` …+N more` for the items that did not fit (nothing when all fit).
 * @param {string[]} items
 * @param {number} budget
 * @param {string} [sep]
 * @returns {string}
 */
function joinWithin(items, budget, sep = ', ') {
  const list = (Array.isArray(items) ? items : []).map(String);
  const n = countWithin(list, budget, sep);
  const rest = list.length - n;
  return list.slice(0, n).join(sep) + (rest > 0 ? ` …+${rest} more` : '');
}

/**
 * The lines of a per-item block to print, within a budget.
 *
 *  - every line, and nothing else, when all of them (joined by newlines)
 *    take at most `budget` characters;
 *  - else the leading whole lines while the block stays within `budget`,
 *    then ONE line `  …and N more: code, code, …` naming the items left out
 *    by their code, the line kept within `moreBudget` characters and ending
 *    ` …+K more` when codes still remain.
 *
 * @param {string[]} lines  one line per item, in order
 * @param {string[]} codes  the item's short name, index for index with `lines`
 * @param {{budget?: number, moreBudget?: number}} [opts]
 * @returns {string[]}
 */
function fitLines(lines, codes, { budget = 2400, moreBudget = 700 } = {}) {
  const all = (Array.isArray(lines) ? lines : []).map(String);
  const names = (Array.isArray(codes) ? codes : []).map(String);
  const n = countWithin(all, budget, '\n');
  if (n === all.length) return all;
  const left = names.slice(n);
  const head = `  …and ${all.length - n} more`;
  let line = left.length ? `${head}: ${left.join(', ')}` : head;
  if (line.length > moreBudget) {
    // Not every code fits: as many as fit with the ` …+K more` tail (each
    // further code adds at least two characters, the tail loses at most
    // one, so the first one over the budget ends the search).
    line = head;
    for (let k = 1; k < left.length; k += 1) {
      const candidate = `${head}: ${left.slice(0, k).join(', ')} …+${left.length - k} more`;
      if (candidate.length > moreBudget) break;
      line = candidate;
    }
  }
  return [...all.slice(0, n), line];
}

module.exports = { countWithin, joinWithin, fitLines };
