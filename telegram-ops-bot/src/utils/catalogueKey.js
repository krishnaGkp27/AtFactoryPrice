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

module.exports = { text, norm, keyOf, isRow };
