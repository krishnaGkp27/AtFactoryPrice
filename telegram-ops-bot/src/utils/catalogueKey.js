'use strict';

/**
 * CAT-E1 (04-Dec-2026) — the ONE reading of "the same design, size and
 * place" on the catalogue sheets.
 *
 * Every writer of the CatalogStock numbers finds its row with it: a
 * catalogue entry, a return, a supply, a loan and the admin's own tool. So a
 * row one of them can reach, all of them can. Letter case, spaces at the
 * ends or doubled inside, and characters that cannot be seen (a zero-width
 * space pasted from a chat) never make two rows of one.
 *
 * (The review of that day found the entry door matching this way and the
 * return matching by letter case alone: a catalogue entered against a
 * hand-typed row `Store  One` could not be found again on its return, and a
 * second row was added beside it.)
 *
 * TWO ROWS OF ONE KEY (review, round 3, the same day). A sheet typed by hand
 * can hold the same design, size and place on two rows (`Store One` and
 * `Store  One`). No writer chooses between them: each one finds every row
 * of the key ({@link rowsOf}), and when there are several it writes nothing
 * and names the rows ({@link doubledText}), so an admin makes them one row
 * in the sheet. (Before, the first row was taken: the admin's own tool
 * listed both rows and changed the first whichever was tapped.)
 *
 * Pure: no I/O.
 */

/** One cell's text: characters that cannot be seen are dropped, the ends trimmed. */
const text = (v) => String(v == null ? '' : v).replace(/\p{Cf}/gu, '').trim();
/** The form two spellings are compared in: lower case, one space where there were several. */
const norm = (v) => text(v).toLowerCase().replace(/\s+/g, ' ');
/** `design|size|place`, normalised: equal keys are the same row. */
const keyOf = (design, size, place) => `${norm(design)}|${norm(size)}|${norm(place)}`;
/**
 * Is `row` (a catalogStockRepository row) the row of this design + size + place?
 * @param {{design: string, catalog_size: string, warehouse: string}} row
 */
const isRow = (row, design, size, place) => !!row && keyOf(row.design, row.catalog_size, row.warehouse) === keyOf(design, size, place);
/**
 * Every row of a list that is this design + size + place. One row is the
 * row; none means there is no row; more than one is a sheet no writer may
 * choose in.
 * @param {Array<object>} rows catalogStockRepository rows
 * @returns {Array<object>}
 */
const rowsOf = (rows, design, size, place) => (rows || []).filter((r) => isRow(r, design, size, place));

/** `row 4` · `rows 2 and 3` · `rows 2, 3 and 7`: the sheet rows, lowest first. */
function rowNumbers(rows) {
  const ns = [...new Set((rows || []).map((r) => (r ? r.rowIndex : null)).filter((n) => Number.isInteger(n)))].sort((a, b) => a - b);
  if (!ns.length) return '';
  if (ns.length === 1) return `row ${ns[0]}`;
  return `rows ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`;
}

/**
 * What is said about a design + size + place the stock sheet holds in more
 * than one row. Plain text, the middle of a sentence:
 * `the CatalogStock sheet holds 7001 Big at Store One in 2 rows (rows 2 and 3)`.
 * @param {string} design @param {string} size @param {string} place as the person or the request names them
 * @param {Array<object>} rows the rows of that key ({@link rowsOf})
 * @returns {string}
 */
function doubledText(design, size, place, rows) {
  const where = rowNumbers(rows);
  // Shown with one space where a spelling has several: the rows differ in exactly such things.
  const shown = (v) => text(v).replace(/\s+/g, ' ');
  return `the CatalogStock sheet holds ${shown(design)} ${shown(size)} at ${shown(place)} in ${(rows || []).length} rows${where ? ` (${where})` : ''}`;
}

/** What an admin does about it. Plain text, a whole sentence. */
const MAKE_ONE = 'Make them one row in the sheet first.';

module.exports = { text, norm, keyOf, isRow, rowsOf, rowNumbers, doubledText, MAKE_ONE };
