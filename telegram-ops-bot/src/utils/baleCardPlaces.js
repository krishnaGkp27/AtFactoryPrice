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

const NO_STORE = 'store not recorded';
const storeName = (than) => text(than && than.warehouse) || NO_STORE;
const hasStore = (than) => !!text(than && than.warehouse);

/**
 * @param {Array<{thanNo:*, status:string, warehouse:string, yards:number}>} thans
 * @returns {{
 *   split: boolean,
 *   line: string,
 *   twoBales: boolean,
 *   roadThans: number,
 *   roadYards: number,
 *   iconOf: (than: object) => string,
 *   tailOf: (than: object) => string,
 * }}
 */
function of(thans) {
  const list = Array.isArray(thans) ? thans.filter(Boolean) : [];
  const stores = new Map(); // key → { name, sold, shelf, other: Map(status → n) }
  const roads = new Map(); // key → { name, known, n }
  const thanStores = new Map(); // than number → Set(store key)
  let roadThans = 0;
  let roadYards = 0;
  for (const t of list) {
    const name = storeName(t);
    const key = keyOf(name);
    const state = stateOf(t);
    if (state === 'road') {
      if (!roads.has(key)) roads.set(key, { name, known: hasStore(t), n: 0 });
      roads.get(key).n += 1;
      roadThans += 1;
      roadYards += Number(t.yards) || 0;
      continue;
    }
    if (!stores.has(key)) stores.set(key, { name, named: hasStore(t), sold: 0, shelf: 0, other: new Map() });
    const s = stores.get(key);
    if (state === 'other') {
      const word = text(t.status).toLowerCase() || 'no status';
      s.other.set(word, (s.other.get(word) || 0) + 1);
    } else {
      s[state] += 1;
    }
    const no = text(t.thanNo);
    if (no && hasStore(t)) {
      if (!thanStores.has(no)) thanStores.set(no, new Set());
      thanStores.get(no).add(key);
    }
  }
  // A than with no store recorded does not make a second store by itself:
  // only two NAMED stores, or a than on the road, split a bale.
  const named = [...stores.values()].filter((s) => s.named).length;
  const split = named > 1 || roadThans > 0;
  // One than number in two stores is never one bale: two bales carry the number.
  const twoBales = [...thanStores.values()].some((set) => set.size > 1);

  const parts = [];
  for (const s of stores.values()) {
    const bits = [];
    if (s.sold) bits.push(`${s.sold} sold`);
    if (s.shelf) bits.push(`${s.shelf} on the shelf`);
    for (const [word, n] of s.other) bits.push(`${n} ${md(word)}`);
    parts.push(`${md(s.name)} (${bits.join(', ')})`);
  }
  const roadWords = (r) => (r.known ? `on the road to ${md(r.name)}` : 'on the road, destination not recorded');
  for (const r of roads.values()) parts.push(`${roadWords(r)} (${r.n})`);
  let line = parts.join(' · ');
  if (split && twoBales) line += '\n⚠️ A than number repeats in two stores: two bales carry this number.';

  const iconOf = (t) => {
    const state = stateOf(t);
    if (state === 'shelf') return '🟢';
    if (state === 'road') return '🚚';
    return '🔴';
  };
  // Each than line names its store the way the Stores line spells it.
  const tailOf = (t) => {
    if (!split) return '';
    const key = keyOf(storeName(t));
    if (stateOf(t) === 'road') return ` · ${roadWords(roads.get(key) || { name: storeName(t), known: hasStore(t) })}`;
    const s = stores.get(key);
    return ` · ${md(s ? s.name : storeName(t))}`;
  };

  return { split, line, twoBales, roadThans, roadYards, iconOf, tailOf };
}

module.exports = { of, stateOf, md };
