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
 * CAT-L1 (owner, 05-Dec-2026) — THE LOAD IS PART OF THE KEY. A catalogue
 * entry is an inbound load, kept apart from every other load
 * (utils/catalogueLoad). So the row is design + size + place + LOAD, and an
 * empty load cell is `earlier stock`, a load of its own. Several rows of one
 * design + size + place, each of another load, are the normal state; two
 * rows of one design + size + place + load are still written by nobody.
 *
 * A writer always names the load it looks for: {@link keyOf}, {@link isRow}
 * and {@link rowsOf} throw when it is left out, so "no load given" can never
 * quietly mean earlier stock. Screens and sums that take every load of a
 * design + size + place use {@link placeKeyOf} / {@link rowsAtPlace}.
 *
 * Pure: no I/O.
 */

/** One cell's text: characters that cannot be seen are dropped, the ends trimmed. */
const text = (v) => String(v == null ? '' : v).replace(/\p{Cf}/gu, '').trim();
/** The form two spellings are compared in: lower case, one space where there were several. */
const norm = (v) => text(v).toLowerCase().replace(/\s+/g, ' ');
/** `design|size|place`, normalised: every load of that design + size + place (screens and sums). */
const placeKeyOf = (design, size, place) => `${norm(design)}|${norm(size)}|${norm(place)}`;
/** The load a stock row (or a ledger row) belongs to: '' = earlier stock. */
const loadOf = (row) => text(row && row.load);
function needLoad(load) {
  if (load === undefined) throw new Error('catalogueKey: a row is found by its load too (\'\' = earlier stock), and none was given.');
}
/**
 * `design|size|place|load`, normalised: equal keys are the same row.
 * @param {string} load '' = earlier stock; REQUIRED
 */
const keyOf = (design, size, place, load) => { needLoad(load); return `${placeKeyOf(design, size, place)}|${norm(load)}`; };
/**
 * Is `row` (a catalogStockRepository row) the row of this design + size + place + load?
 * @param {{design: string, catalog_size: string, warehouse: string, load?: string}} row
 * @param {string} load '' = earlier stock; REQUIRED
 */
const isRow = (row, design, size, place, load) => {
  const want = keyOf(design, size, place, load);
  return !!row && keyOf(row.design, row.catalog_size, row.warehouse, loadOf(row)) === want;
};
/**
 * Every row of a list that is this design + size + place + load. One row is
 * the row; none means there is no row; more than one is a sheet no writer
 * may choose in.
 * @param {Array<object>} rows catalogStockRepository rows
 * @param {string} load '' = earlier stock; REQUIRED
 * @returns {Array<object>}
 */
const rowsOf = (rows, design, size, place, load) => {
  needLoad(load);
  return (rows || []).filter((r) => isRow(r, design, size, place, load));
};
/** Is `row` a row of this design + size + place, of any load? */
const isAtPlace = (row, design, size, place) => !!row
  && placeKeyOf(row.design, row.catalog_size, row.warehouse) === placeKeyOf(design, size, place);
/**
 * Every row of this design + size + place, of EVERY load: for the "Which
 * load?" chips, the screens and the sums. Never for choosing a row to write.
 * @param {Array<object>} rows catalogStockRepository rows
 * @returns {Array<object>}
 */
const rowsAtPlace = (rows, design, size, place) => (rows || []).filter((r) => isAtPlace(r, design, size, place));

/** `row 4` · `rows 2 and 3` · `rows 2, 3 and 7`: the sheet rows, lowest first. */
function rowNumbers(rows) {
  const ns = [...new Set((rows || []).map((r) => (r ? r.rowIndex : null)).filter((n) => Number.isInteger(n)))].sort((a, b) => a - b);
  if (!ns.length) return '';
  if (ns.length === 1) return `row ${ns[0]}`;
  return `rows ${ns.slice(0, -1).join(', ')} and ${ns[ns.length - 1]}`;
}

/**
 * What is said about a design + size + place + load the stock sheet holds in
 * more than one row. Plain text, the middle of a sentence:
 * `the CatalogStock sheet holds 7001 Big at Store One, earlier stock, in 2 rows (rows 2 and 3)`
 * `the CatalogStock sheet holds 7001 Big at Store One, load 05-Dec-2026 · R-4F72A1C3, in 2 rows (rows 2 and 3)`
 * @param {string} design @param {string} size @param {string} place as the person or the request names them
 * @param {Array<object>} rows the rows of that key ({@link rowsOf})
 * @param {string} [load] the load of that key; when left out, the rows' own load
 * @returns {string}
 */
function doubledText(design, size, place, rows, load) {
  const where = rowNumbers(rows);
  // Shown with one space where a spelling has several: the rows differ in exactly such things.
  const shown = (v) => text(v).replace(/\s+/g, ' ');
  const l = shown(load === undefined ? loadOf((rows || [])[0]) : load);
  const which = l ? `load ${l}` : 'earlier stock';
  return `the CatalogStock sheet holds ${shown(design)} ${shown(size)} at ${shown(place)}, ${which}, in ${(rows || []).length} rows${where ? ` (${where})` : ''}`;
}

/** What an admin does about it. Plain text, a whole sentence. */
const MAKE_ONE = 'Make them one row in the sheet first.';

module.exports = {
  text, norm, placeKeyOf, keyOf, loadOf, isRow, rowsOf, isAtPlace, rowsAtPlace, rowNumbers, doubledText, MAKE_ONE,
};
