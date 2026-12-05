/**
 * Shade-button rendering helpers shared across all "pick a shade" pickers
 * (Supply Request, Sample, Update Price, etc.).
 *
 * Goals:
 *  - Single source of truth for the visible label format:
 *      "<#> - <name> (<qty> bales)"   when both name and qty are known
 *      "<#> (<qty> bales)"             when name is unavailable
 *      "<#> - <name>"                  when qty is unavailable
 *      "<#>"                           when neither
 *
 *    The literal " - " separator + " bales" suffix matches what the
 *    user explicitly asked for. The unit "bales" is consistent with the
 *    package→Bale rename done earlier.
 *
 *  - Layout: 2 buttons side-by-side by default. We drop to 1-per-row
 *    only when the longest label would clearly wrap on a typical phone
 *    (>28 chars — e.g. unusually long color names). 3-column packing
 *    used to be applied for very short labels, but 2-column is the
 *    visually consistent default the user prefers, so we hold there.
 *
 *  - Build a quick `Map<shadeNumberAsString, name>` from a DesignAssets
 *    asset record so the picker can look up names by the inventory's
 *    shade value (which is normally numeric for catalog-aware designs).
 */

const shadeWords = require('./shadeWords');

/**
 * @param {{shades?: Array<{number:number,name:string}>, shadeNames?: string[]}} asset
 * @returns {Map<string,string>}  shadeKey (string form of number) → name
 */
function buildShadeNameMap(asset) {
  const m = new Map();
  if (!asset) return m;
  if (Array.isArray(asset.shades) && asset.shades.length) {
    for (const s of asset.shades) {
      if (s && s.number != null && s.name) m.set(String(s.number), String(s.name));
    }
    return m;
  }
  // Legacy fallback: array of plain names → numbered 1..N.
  if (Array.isArray(asset.shadeNames) && asset.shadeNames.length) {
    asset.shadeNames.forEach((name, i) => {
      if (name) m.set(String(i + 1), String(name));
    });
  }
  return m;
}

/**
 * Format a single shade button label.
 *
 * @param {string|number} shadeKey  the shade identifier as it appears in
 *                                  inventory (e.g. "1", "11", "BLACK").
 *                                  Numeric strings are matched against
 *                                  `nameMap`; non-numeric strings are
 *                                  passed through as-is.
 * @param {Map<string,string>} [nameMap]  optional name lookup
 * @param {number|string} [qty]           optional container count, OR a
 *        preformatted quantity string (TV-7 than-only "5t") inserted
 *        verbatim inside the parentheses — no unit word appended.
 * @param {{singular?:string, plural?:string}} [unit]
 *        Container unit override. Defaults to {singular:'bale', plural:'bales'}.
 *        Pass the product-type-aware container label here when it
 *        might not be "bale" (e.g. "box" for garments).
 *        Ignored when `qty` is a preformatted string.
 * @returns {string}
 */
function buildShadeLabel(shadeKey, nameMap, qty, unit) {
  const key = String(shadeKey == null ? '' : shadeKey).trim();
  const name = nameMap && nameMap.get(key);

  let head;
  if (name) {
    // Use the inventory key (typically the printed tab number) + " - " +
    // catalog name. For non-numeric keys (e.g. "BLACK") this branch is
    // rare in practice — non-numeric shades usually aren't in nameMap.
    head = `${key} - ${name}`;
  } else {
    // MIX-1 — a group of bales with no shade (an empty cell, or the key a
    // door minted for it: DEFAULT, (NO-SHADE)) reads "Mixed". The key and
    // the callback that carry it are the caller's and do not change.
    head = shadeWords.isNoShade(key) ? shadeWords.MIXED : key;
  }

  // TV-3 — a preformatted quantity string (e.g. "5t") is used as-is.
  if (typeof qty === 'string' && qty.trim()) {
    return `${head} (${qty.trim()})`;
  }
  if (Number.isFinite(qty) && qty > 0) {
    const singular = (unit && unit.singular) || 'bale';
    const plural = (unit && unit.plural) || 'bales';
    return `${head} (${qty} ${qty === 1 ? singular : plural})`;
  }
  return head;
}

/**
 * Pick a column count for an inline-keyboard page based on the longest
 * label. Default is 2 columns side-by-side. Falls to 1-per-row only
 * when a label would clearly overflow on a typical phone width.
 *
 * @param {string[]} labels
 * @returns {1|2}
 */
function pickColumns(labels) {
  let max = 0;
  for (const l of labels) {
    if (l && l.length > max) max = l.length;
  }
  // 28 chars per button × 2 buttons + padding still fits 360 px phones.
  // Beyond that, drop to single-column rather than risk text wrapping
  // mid-button which looks cluttered.
  if (max > 28) return 1;
  return 2;
}

/**
 * Lay out an array of {text, callback_data} buttons into a 2-D rows
 * array using a responsive column count derived from the longest label.
 *
 * @param {Array<{text:string,callback_data:string}>} buttons
 * @returns {Array<Array<{text:string,callback_data:string}>>}
 */
function layoutShadeRows(buttons) {
  if (!buttons || !buttons.length) return [];
  const cols = pickColumns(buttons.map((b) => b.text));
  const rows = [];
  for (let i = 0; i < buttons.length; i += cols) {
    rows.push(buttons.slice(i, i + cols));
  }
  return rows;
}

/**
 * Build the cart lines for the "Take ALL shades" shortcut on a design's
 * shade picker. Given the (already cart-adjusted) availability rows for a
 * single design, returns one line per in-stock shade at its FULL remaining
 * quantity. Shades with no remaining stock are skipped so we never queue a
 * zero-quantity line.
 *
 * Pure + side-effect free so it can be unit-tested offline; the controller
 * feeds each returned line into addToCart().
 *
 * @param {Array<{design:string, shade:string|number, availPkgs:number}>} shades
 *        cart-adjusted availability rows for one design.
 * @param {Map<string,string>} [nameMap]  shadeKey → catalog name (optional).
 * @returns {Array<{design:string, shade:string|number, shadeName:string, quantity:number}>}
 */
function buildSelectAllLines(shades, nameMap) {
  if (!Array.isArray(shades)) return [];
  return shades
    .filter((s) => s && Number.isFinite(s.availPkgs) && s.availPkgs > 0)
    .map((s) => ({
      design: s.design,
      shade: s.shade,
      shadeName: (nameMap && nameMap.get(String(s.shade))) || '',
      quantity: s.availPkgs,
    }));
}

/**
 * Format a "shade reference" for headers and inline text — the form
 * "<#> - <name>" when a name is known, plain "<#>" otherwise. Used in
 * picker headers, cart summaries, and admin notifications so the user
 * can still tell what color they picked once the photo is gone.
 *
 * @param {string|number} shade
 * @param {string} [name]
 * @returns {string}
 */
function formatShadeRef(shade, name) {
  const s = String(shade == null ? '' : shade).trim();
  if (!s) return '';
  // MIX-1 — a stand-in key (the supply cart's DEFAULT) reads "Mixed". An
  // EMPTY shade stays empty: on a request line it can mean "no shade was
  // named" (a linked customer's design-level request), which is not Mixed.
  if (shadeWords.isStandInKey(s)) return shadeWords.MIXED;
  const n = String(name == null ? '' : name).trim();
  return n ? `${s} - ${n}` : s;
}

module.exports = {
  buildShadeNameMap,
  buildShadeLabel,
  pickColumns,
  layoutShadeRows,
  buildSelectAllLines,
  formatShadeRef,
};
