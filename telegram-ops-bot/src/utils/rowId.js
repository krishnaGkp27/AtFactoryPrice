'use strict';

/**
 * RET-9 — a stock row's own id (Inventory column R).
 *
 * A row from before ids has none: it is read with a stand-in that is its place on
 * the sheet (`BAL-LEGACY-<row>`, inventoryRepository.parseRow) until it is sold
 * or sent, which gives it one. A request raised before that names it by the
 * stand-in, and means the same row afterwards.
 */

const { str } = require('./text');

const POSITION = 'BAL-LEGACY-';

/** A row's own id, or '' for a stand-in. */
const uidOf = (id) => (str(id).startsWith(POSITION) ? '' : str(id));

/** Is this the row a request named by that id? */
const isRow = (row, id) => str(row.baleUid) === str(id) || str(id) === `${POSITION}${row.rowIndex}`;

module.exports = { uidOf, isRow };
