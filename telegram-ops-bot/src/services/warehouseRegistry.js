'use strict';

/**
 * WH-R1 (owner, 20-Dec-2026) — the ONE reader and writer of the removed-
 * warehouse mark: Settings WAREHOUSES_REMOVED (names, comma-separated; `;`
 * and line breaks read too), compared by key(). Nothing else of a warehouse
 * is ever written by this feature. The shared readers (inventoryRepository.
 * getWarehouses, warehouseFlow.listMergedWarehouses, locationService.
 * allPlaces) are NEVER filtered: a call site filters through pickableIn /
 * markIn.
 *
 * Every async read takes a MODE, and throws a TypeError without one:
 *   'lenient' — a screen; a failed read = nothing removed (the name shows)
 *   'strict'  — a decision; the 30 s Settings cache, a failed read throws
 *   'fresh'   — no cache; a failed read throws
 * Repositories are required at call time (smoke stubModule).
 */

const { runExclusive } = require('../utils/asyncMutex');
const logger = require('../utils/logger');

const KEY_NAME = 'WAREHOUSES_REMOVED';
const LOCK = `settings:list:${KEY_NAME}`;
/**
 * The lock a removal's guard-and-mark runs under. A DIRECT write that assigns
 * a store to a person, or counts catalogue books at a place, with no approval
 * between its check and its write (Manage Users 💾 Save, Manage Catalog Stock
 * ➕ Add) runs that check and write under it too, so neither can land between
 * the guard's read and the mark. Taken outside the list's own lock, never
 * inside it.
 */
const ASSIGN_LOCK = 'warehouse-removal';
const MODES = new Set(['lenient', 'strict', 'fresh']);
const REMOVED_MARK = ' · removed';
const settingsRepo = () => require('../repositories/settingsRepository');

let _forced = null; // test seam: Set<key> | null

/** Test seam: every read answers this set (null = read the sheet again). */
function _force(set) { _forced = set ? new Set([...set].map(key)) : null; }

/** NFC, invisible characters out, any whitespace (no-break incl.) = one space, trimmed, lower-case. */
function key(name) {
  return String(name == null ? '' : name).normalize('NFC')
    .replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The name as it is kept in the mark: the same folding, letter case kept. */
function tidy(name) {
  return String(name == null ? '' : name).normalize('NFC')
    .replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
}

/**
 * WH-R1 — an entry reading one of these (any case; the number 0 too) names
 * nothing: the house habit for "off" on the Settings sheet. A store so named
 * is never recorded as removed (nameProblem).
 */
const OFF_WORDS = new Set(['0', 'off', 'none']);

/** Cell → [{name, key}], the first spelling of a key kept. A Number cell (readFresh coerces) is read too. */
function parseCell(cell) {
  const out = [];
  const seen = new Set();
  for (const part of String(cell == null ? '' : cell).split(/[,;\r\n]+/)) {
    const k = key(part);
    if (!k || OFF_WORDS.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push({ name: tidy(part), key: k });
  }
  return out;
}

function formatCell(entries) { return entries.map((e) => e.name).join(','); }

/** The set held by a Settings map already read (the guard reads Settings itself). */
function fromSettings(settings) {
  return new Set(parseCell(settings && settings[KEY_NAME]).map((e) => e.key));
}

function needMode(mode) {
  if (!MODES.has(mode)) throw new TypeError(`warehouseRegistry: a read needs a mode ('lenient' | 'strict' | 'fresh'), got ${mode}`);
}

async function readSettings(mode) {
  needMode(mode);
  const r = settingsRepo();
  if (mode === 'fresh') return r.getAllFresh();
  if (mode === 'strict') return r.getAllStrict();
  return r.getAll(); // DEFAULTS on a failed read → '' → nothing removed
}

/** [{name, key}] as stored. */
async function entries(mode) {
  if (_forced) { needMode(mode); return [..._forced].map((k) => ({ name: k, key: k })); }
  return parseCell((await readSettings(mode))[KEY_NAME]);
}

/** Set<key> of the removed warehouses. */
async function removedSet(mode) {
  if (_forced) { needMode(mode); return new Set(_forced); }
  return fromSettings(await readSettings(mode));
}

/** Lenient convenience for a SCREEN that hides removed names (order kept). */
async function pickable(list) { return pickableIn(await removedSet('lenient'), list); }

// Pure, sync: everything that takes a set read before.
const isIn = (set, name) => { const k = key(name); return !!k && !!set && set.has(k); };
const pickableIn = (set, list) => (list || []).filter((n) => !isIn(set, n));
const firstIn = (set, names) => (names || []).find((n) => isIn(set, n)) || null;
const markIn = (set, name) => (isIn(set, name) ? REMOVED_MARK : '');
const splitIn = (set, list) => ({ live: pickableIn(set, list), removed: (list || []).filter((n) => isIn(set, n)) });

/**
 * A store name inside a LEGACY-Markdown message: `_ * \` [` are escaped, `]`
 * is not (legacy Markdown prints that backslash).
 */
const mdName = (name) => String(name == null ? '' : name).replace(/([_*`[])/g, '\\$1');

/** Run `fn` under the removal's guard-and-mark lock (see ASSIGN_LOCK). */
const withAssignLock = (fn) => runExclusive(ASSIGN_LOCK, fn);

/** The refusal a door shows when goods would arrive at a removed store. */
function arrivedText(name, { md = false } = {}) {
  const n = md ? mdName(name) : String(name);
  return `🔒 ${n} was removed. Goods cannot be received there.\nTo use it again: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.`;
}

/** Null, or why the bot cannot record this name as removed. */
function nameProblem(name) {
  const raw = String(name == null ? '' : name);
  if (!key(raw)) return 'The warehouse name is empty.';
  if (/[,;\r\n]/.test(raw)) return `"${raw.replace(/[\r\n]+/g, ' ')}" holds a comma, a semicolon or a line break, so the bot cannot record it as removed. Rename it on the sheet first.`;
  const t = raw.trim();
  if (OFF_WORDS.has(key(raw))) return `"${t}" reads as "off" on the Settings sheet, so the bot cannot record it as removed. Rename it on the sheet first.`;
  if (!Number.isNaN(Number(t)) && String(Number(t)) !== t) return `"${t}" reads as a number on the Settings sheet, so the bot cannot record it as removed. Rename it on the sheet first.`;
  return null;
}

const why = (e) => (e && e.code === 'SHEETS_QUOTA' ? 'Google Sheets is rate-limiting' : (e && e.message) || 'unknown error');

/** Add / take off one name: one lock, a fresh strict read, the write, a fresh read that must show it. */
async function writeMark(name, adding) {
  if (adding) {
    const bad = nameProblem(name);
    if (bad) return { ok: false, message: `Nothing was changed: ${bad}` };
  }
  const k = key(name);
  if (!k) return { ok: false, message: 'Nothing was changed: the warehouse name is empty.' };
  return runExclusive(LOCK, async () => {
    let list;
    try { list = parseCell((await settingsRepo().getAllFresh())[KEY_NAME]); } catch (e) {
      return { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${why(e)}). Tap ✅ Approve again in a minute.` };
    }
    const has = list.some((e) => e.key === k);
    if (adding === has) return { ok: true, changed: false };
    const next = adding ? [...list, { name: tidy(name), key: k }] : list.filter((e) => e.key !== k);
    let writeErr = null;
    try { await settingsRepo().set(KEY_NAME, formatCell(next)); } catch (e) { writeErr = e; }
    let after;
    try { after = parseCell((await settingsRepo().getAllFresh())[KEY_NAME]); } catch (e) {
      return { ok: false, unclear: true, message: `It is not known whether ${tidy(name)} was ${adding ? 'marked removed' : 'restored'} (${why(writeErr || e)}). Do not reject. Tap ✅ Approve again in a minute.` };
    }
    if (after.some((e) => e.key === k) !== adding) {
      return { ok: false, message: `Nothing was changed: the Settings sheet did not take the change (${writeErr ? why(writeErr) : 'not found after the write'}). Tap ✅ Approve again in a minute.` };
    }
    const lost = list.filter((e) => e.key !== k && !after.some((a) => a.key === e.key));
    if (lost.length) logger.error(`warehouseRegistry: marks lost during a write: ${lost.map((e) => e.name).join(', ')}`);
    return { ok: true, changed: true };
  });
}

const markRemoved = (name) => writeMark(name, true);
const unmark = (name) => writeMark(name, false);

module.exports = {
  KEY_NAME, REMOVED_MARK, key, tidy, parseCell, formatCell, fromSettings,
  entries, removedSet, pickable, isIn, pickableIn, firstIn, markIn, splitIn,
  arrivedText, nameProblem, markRemoved, unmark, mdName, ASSIGN_LOCK, withAssignLock, _force,
};
