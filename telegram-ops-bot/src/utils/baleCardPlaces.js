'use strict';

/**
 * BCD-1 (20-Dec-2026) — where each than of a bale is, for the bale card.
 *
 * The bale card printed ONE store for the whole bale: the store of the
 * bale's first row. A bale whose thans sit in more than one store (part
 * sold in one store, the rest moved to another by a transfer) then read as
 * if all of it were in the first row's store, and a than on the road was
 * drawn like a sold one. Owner, 20-Dec-2026, on bale 6147: "I can see the
 * bail 6147 is still showing in the Kano office, even after I approved it
 * for transfer."
 *
 * This is the pure half: given the thans of a bale (each with its status
 * and its store), it says whether the bale is SPLIT and gives the words the
 * card prints. A bale that sits in one store with nothing on the road is
 * not split, and its card is drawn exactly as before.
 *
 * A than on the road carries its DESTINATION in the store cell (a transfer
 * writes the destination at dispatch), so it is worded "on the road to".
 */

const ROAD = 'in_transit';

/** Legacy Markdown, outside an entity: only these four start something. */
const md = (s) => String(s == null ? '' : s).replace(/([_*`[])/g, '\\$1');

const text = (s) => String(s == null ? '' : s).trim();
const keyOf = (s) => text(s).replace(/\s+/g, ' ').toLowerCase();

/** shelf · sold · road · other, from a than's status. */
function stateOf(than) {
  const s = text(than && than.status).toLowerCase();
  if (s === 'available') return 'shelf';
  if (s === 'sold') return 'sold';
  if (s === ROAD) return 'road';
  return 'other';
}

const storeName = (than) => text(than && than.warehouse) || 'store not recorded';

/**
 * @param {Array<{status:string, warehouse:string, yards:number}>} thans
 * @returns {{
 *   split: boolean,
 *   line: string,
 *   roadThans: number,
 *   roadYards: number,
 *   iconOf: (than: object) => string,
 *   tailOf: (than: object) => string,
 * }}
 */
function of(thans) {
  const list = Array.isArray(thans) ? thans.filter(Boolean) : [];
  const stores = new Map(); // key → { name, sold, shelf, other }
  const roads = new Map(); // key → { name, n }
  let roadThans = 0;
  let roadYards = 0;
  for (const t of list) {
    const name = storeName(t);
    const key = keyOf(name);
    const state = stateOf(t);
    if (state === 'road') {
      if (!roads.has(key)) roads.set(key, { name, n: 0 });
      roads.get(key).n += 1;
      roadThans += 1;
      roadYards += Number(t.yards) || 0;
      continue;
    }
    if (!stores.has(key)) stores.set(key, { name, sold: 0, shelf: 0, other: 0 });
    stores.get(key)[state] += 1;
  }
  const split = stores.size > 1 || roadThans > 0;

  const parts = [];
  for (const s of stores.values()) {
    const bits = [];
    if (s.sold) bits.push(`${s.sold} sold`);
    if (s.shelf) bits.push(`${s.shelf} on the shelf`);
    if (s.other) bits.push(`${s.other} other`);
    parts.push(`${md(s.name)} (${bits.join(', ')})`);
  }
  for (const r of roads.values()) parts.push(`on the road to ${md(r.name)} (${r.n})`);

  const iconOf = (t) => {
    const state = stateOf(t);
    if (state === 'shelf') return '🟢';
    if (state === 'road') return '🚚';
    return '🔴';
  };
  const tailOf = (t) => {
    if (!split) return '';
    return stateOf(t) === 'road'
      ? ` · on the road to ${md(storeName(t))}`
      : ` · ${md(storeName(t))}`;
  };

  return { split, line: parts.join(' · '), roadThans, roadYards, iconOf, tailOf };
}

module.exports = { of, stateOf, md };
