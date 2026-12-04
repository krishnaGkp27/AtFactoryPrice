'use strict';

/**
 * MIX-1 (04-Dec-2026) — one word for a bale with no shade.
 *
 * Owner, 04-Dec-2026: "the packaging of some of the bales has all or some
 * colours/shade mixed together in a bale … I don't need to update the
 * colour/shade". Such a bale keeps an EMPTY shade cell in the stock sheet;
 * the design's catalogue picture carries the colours.
 *
 * The code grew three stand-ins for that empty cell — `DEFAULT` (the supply
 * request's and the transfer tile's key), `(NO-SHADE)` (the bundle sale's
 * key) and the cell itself — and screens printed whichever one their key
 * happened to be, or a dash. Two things live here so that no screen and no
 * lookup has to know the stand-ins:
 *
 *   - what a person READS: the one word `Mixed` (owner's choice);
 *   - what the code COMPARES: an empty cell and every stand-in are the same
 *     shade, so a line keyed `DEFAULT` finds the bales whose cell is empty.
 *
 * Keys, callbacks and stored values are NOT changed by this module: a
 * request keeps the key its door wrote. Pure, no I/O.
 */

/** The word on every screen for a bale with no shade. */
const MIXED = 'Mixed';

/** Every way the code spells "no shade", compared trimmed and lower-cased. */
const STAND_INS = new Set(['', 'default', '(no-shade)']);

function norm(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

/**
 * Is this a "no shade" value — an empty cell or one of the code's stand-ins?
 * @param {*} shade
 * @returns {boolean}
 */
function isNoShade(shade) {
  return STAND_INS.has(norm(shade));
}

/**
 * Do two shade values name the same shade? Letter case and outer spaces are
 * ignored (as every lookup already did); an empty cell and every stand-in
 * are one and the same.
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
function sameShade(a, b) {
  const x = norm(a);
  const y = norm(b);
  if (x === y) return true;
  return STAND_INS.has(x) && STAND_INS.has(y);
}

/**
 * The shade as a person reads it: `Mixed` for no shade, the value itself
 * (untouched) for any other.
 * @param {*} shade
 * @returns {string}
 */
function shadeWord(shade) {
  return isNoShade(shade) ? MIXED : String(shade);
}

/**
 * The shade with its noun, for lines that read `Shade 3`: `Mixed` for no
 * shade (never "Shade Mixed"), `Shade <value>` for any other.
 * @param {*} shade
 * @returns {string}
 */
function shadeLabel(shade) {
  return isNoShade(shade) ? MIXED : `Shade ${shade}`;
}

/**
 * Is this one of the NON-EMPTY stand-in keys (`DEFAULT`, `(NO-SHADE)`) —
 * a key some door minted for a group of bales whose cell is empty?
 *
 * An empty string is deliberately not one. On a stock ROW an empty cell is
 * "no shade" (use {@link isNoShade}). On a REQUEST line an empty shade can
 * also mean "no shade was named" — a linked customer's design-level
 * request, an order — and that must never be printed as Mixed.
 * @param {*} key
 * @returns {boolean}
 */
function isStandInKey(key) {
  const k = norm(key);
  return k !== '' && STAND_INS.has(k);
}

/**
 * For text that is already a stored or displayed shade REFERENCE (a cart
 * line's `shadeRef`, a request line's shade): a stand-in key reads `Mixed`;
 * anything else — the empty string included — comes back exactly as given.
 * @template T
 * @param {T} ref
 * @returns {T|string}
 */
function keyWord(ref) {
  return isStandInKey(ref) ? MIXED : ref;
}

module.exports = { MIXED, isNoShade, sameShade, shadeWord, shadeLabel, isStandInKey, keyWord };
