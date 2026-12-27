'use strict';

/**
 * src/services/menuFavourites.js — MNU-2 (24-Dec-2026).
 *
 * The owner: "are you still rearranging the tiles on the basis of usage,
 * personalised to that particular user?" … "Go with your recommendation and
 * deploy".
 *
 * The main menu's grid stays fixed (BUSINESS_RULES 15). ONE row of up to two
 * buttons is drawn UNDER the grid, above More Options: the tiles this person
 * opened on the most different days of the last four complete weeks. Under
 * the grid, because a row on top moves every grid tile whenever it appears
 * or goes, which is the fault rule 15 was written against.
 *
 * What this module holds:
 *   - the window (four complete Lagos weeks, so a row changes only on a Monday);
 *   - ONE read of the recorded tile taps for everyone, kept in memory. What is
 *     kept is the COUNTS, never a chosen row: the row is picked at every draw
 *     from the tiles the person may open at that moment, so a tile whose
 *     access was removed leaves at once (BUSINESS_RULES 18);
 *   - the pick itself, a pure function.
 *
 * The menu does not wait for the database. One exception, bounded: while
 * nothing has been read yet, ONE draw per process waits at most COLD_WAIT_MS
 * for the read; every other draw is drawn at once, without the row. A failed
 * read is remembered for RETRY_AFTER_FAIL_MS, so a slow database is asked
 * again by nobody in between.
 *
 * Settings (the switch MENU_PERSONAL_TILES) is read first, strictly, through
 * the repository's 30 s cache, one read in flight for all draws; a draw waits
 * for a slow sheet at most SETTINGS_WAIT_MS, and only one draw waits for the
 * same slow read. A value that could not be read is the last value read.
 */

const logger = require('../utils/logger');
const postgresPool = require('../db/postgresPool');
const usageTracker = require('./usageTracker');
const activityRegistry = require('./activityRegistry');
const settingsRepository = require('../repositories/settingsRepository');

const LAGOS_TZ = 'Africa/Lagos';
const LAGOS_OFFSET = '+01:00'; // Lagos keeps UTC+1 all year
const WINDOW_WEEKS = 4;
const MIN_DAYS = 5; // different days a tile must have been opened on
const MAX_TILES = 2; // one row
const DEFAULT_TILES = 2;
const FAV_PREFIX = 'act:__fav__:';
const QUERY_TIMEOUT_MS = 8000;
const LOAD_TIMEOUT_MS = 10000;
const COLD_WAIT_MS = 700;
const SETTINGS_WAIT_MS = 1500;
const RETRY_AFTER_FAIL_MS = 10 * 60 * 1000;

/**
 * One row per person and tile for the window. The bounds are on the bare `ts`
 * column, so the index on ts is used; the Lagos day is worked out only for
 * the rows inside the window.
 */
const SQL = `SELECT user_id, feature,
        COUNT(DISTINCT (ts AT TIME ZONE '${LAGOS_TZ}')::date)::int AS days,
        COUNT(*)::int AS taps
   FROM usage_events
  WHERE ts >= $1 AND ts < $2 AND surface = 'tap' AND event = 'tile_tapped'
  GROUP BY user_id, feature`;

/** { key, counts: Map<userId, Map<feature, {days, taps}>> } of the last good read. */
let _state = null;
let _inflight = null;
let _failedAt = 0;
let _loadTimeout = LOAD_TIMEOUT_MS;
/** null = Settings not read yet in this process: no row until it has been read once. */
let _lastTiles = null;
/** The one strict Settings read in flight, and whether a draw already gave up waiting for it. */
let _settingsRead = null;
let _settingsSlow = false;
/** The one wait a process may take for its first read has been taken. */
let _coldWaited = false;
/** Test seams: a reader in place of the database, and "recording is on". */
let _reader = null;
let _enabled = null;

function isoDay(d) { return d.toISOString().slice(0, 10); }

/**
 * The window in force at `now`: the four complete Lagos weeks (Monday to
 * Sunday) before the week `now` lies in.
 * @param {Date|number} [now]
 * @returns {{ key: string, from: string, to: string }} key = this week's Monday
 */
function weekWindow(now = Date.now()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: LAGOS_TZ }).format(new Date(now));
  const day = new Date(`${today}T00:00:00Z`); // the Lagos calendar day, held as a UTC date
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  const monday = new Date(day.getTime() - sinceMonday * 86400000);
  const from = new Date(monday.getTime() - WINDOW_WEEKS * 7 * 86400000);
  return {
    key: isoDay(monday),
    from: `${isoDay(from)}T00:00:00${LAGOS_OFFSET}`,
    to: `${isoDay(monday)}T00:00:00${LAGOS_OFFSET}`,
  };
}

/** Recording on and a database to read: without both there is no row. */
function enabled() {
  if (_enabled !== null) return _enabled;
  try { return usageTracker.isEnabled(); } catch (_) { return false; }
}

function within(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** The database read. The values go as the SECOND argument: the pool's wrapper would overwrite `config.values`. */
async function readRows(win) {
  if (_reader) return _reader(win);
  const res = await postgresPool.query({ text: SQL, query_timeout: QUERY_TIMEOUT_MS }, [win.from, win.to]);
  return (res && res.rows) || [];
}

function index(rows) {
  const counts = new Map();
  for (const r of rows || []) {
    const uid = String((r && r.user_id) || '');
    const feature = String((r && r.feature) || '');
    const days = Number(r && r.days) || 0;
    if (!uid || !feature || days <= 0) continue;
    if (!counts.has(uid)) counts.set(uid, new Map());
    counts.get(uid).set(feature, { days, taps: Number(r.taps) || 0 });
  }
  return counts;
}

/**
 * Read the window once for everyone. One read in flight at a time; a failure
 * keeps whatever was read before and is remembered so the next draws do not
 * ask again.
 * @returns {Promise<boolean>} true when the counts in memory are this window's
 */
function refresh(win = weekWindow()) {
  if (_inflight) return _inflight;
  _inflight = within(Promise.resolve().then(() => readRows(win)), _loadTimeout, 'the usage read')
    .then((rows) => {
      _state = { key: win.key, counts: index(rows) };
      _failedAt = 0;
      return true;
    })
    .catch((e) => {
      _failedAt = Date.now();
      logger.warn(`menuFavourites: usage read failed, no personal row from it (${e.message})`);
      return false;
    })
    .finally(() => { _inflight = null; });
  return _inflight;
}

/**
 * This person's counts for the window, or null when there is nothing to pick
 * from (recording off, nothing read yet, the read failed).
 * @returns {Promise<Map<string, {days:number, taps:number}>|null>}
 */
async function countsFor(userId, now = Date.now()) {
  if (!enabled()) return null;
  const win = weekWindow(now);
  const uid = String(userId);
  if (_state && _state.key === win.key) return _state.counts.get(uid) || new Map();
  const mayAsk = !_failedAt || (Date.now() - _failedAt) >= RETRY_AFTER_FAIL_MS;
  if (_state) {
    // Last week's counts: the row stays as it was while the new week is read.
    if (mayAsk) refresh(win);
    return _state.counts.get(uid) || new Map();
  }
  if (!mayAsk) return null;
  const p = refresh(win);
  // ONE draw per process may wait a moment for the first read; every other
  // draw with nothing read yet is drawn at once, without the row.
  if (_coldWaited) return null;
  _coldWaited = true;
  let timer;
  await Promise.race([p, new Promise((r) => { timer = setTimeout(r, COLD_WAIT_MS); })]);
  clearTimeout(timer);
  return _state ? (_state.counts.get(uid) || new Map()) : null;
}

/** Read the window at start-up, so the first menu of a process already has its row. Never throws. */
function warm() {
  try { if (enabled()) refresh(); } catch (_) { /* the menu draws without the row */ }
}

const REG_INDEX = new Map(activityRegistry.getAll().map((a, i) => [a.code, i]));
const regIndex = (a) => (REG_INDEX.has(a.code) ? REG_INDEX.get(a.code) : Number.MAX_SAFE_INTEGER);

/** The name a tile's taps are recorded under: its callback after `act:`. Null for a tile that is not a plain `act:` tile. */
function featureOf(activity) {
  const cb = activity && typeof activity.callback === 'string' ? activity.callback : '';
  const m = /^act:([^:]+)$/.exec(cb);
  return m && !m[1].startsWith('__') ? m[1] : null;
}

/**
 * The tiles that may stand in the row: what the menu's own grouping surfaces
 * for this person, minus every tile that is already an entry of the first
 * screen. `entries` is the list the menu builder draws its grid from.
 * @param {Array<{kind:string, activity?:object, activities?:object[]}>} entries
 * @param {number} firstScreen how many entries the first screen shows
 */
function candidatesFrom(entries, firstScreen) {
  const out = [];
  const seen = new Set();
  const add = (a) => {
    if (!a || seen.has(a.code) || !featureOf(a)) return;
    seen.add(a.code);
    out.push(a);
  };
  (entries || []).forEach((e, i) => {
    if (!e) return;
    if (e.kind === 'hub') { for (const a of e.activities || []) add(a); return; }
    if (i >= firstScreen) add(e.activity); // a tile or a door beyond the first screen
  });
  return out;
}

/**
 * The row: up to `n` candidates opened on at least MIN_DAYS different days,
 * most days first (then most taps, then the menu register's order), and
 * drawn in the register's order so two tiles that trade rank do not trade
 * places.
 */
function pick(counts, candidates, n = DEFAULT_TILES) {
  const max = Math.max(0, Math.min(MAX_TILES, Math.floor(Number(n) || 0)));
  if (!max || !counts || typeof counts.get !== 'function') return [];
  const scored = [];
  for (const a of candidates || []) {
    const c = counts.get(featureOf(a));
    if (c && c.days >= MIN_DAYS) scored.push({ a, days: c.days, taps: c.taps || 0 });
  }
  scored.sort((x, y) => (y.days - x.days) || (y.taps - x.taps) || (regIndex(x.a) - regIndex(y.a)));
  return scored.slice(0, max).map((s) => s.a).sort((x, y) => regIndex(x) - regIndex(y));
}

/** A Settings cell as a number of tiles: 0, 1 or 2. An empty cell, or words that say neither, are the default. */
function tilesFrom(raw) {
  const t = String(raw ?? '').trim().toLowerCase();
  if (/^(off|no|none|false|zero|disabled?)(?![a-z])/.test(t)) return 0;
  const m = t.match(/^[+-]?\d+(?:\.\d+)?/); // "0 tiles" is 0, "2 tiles" is 2
  if (!m) return DEFAULT_TILES;
  return Math.max(0, Math.min(MAX_TILES, Math.floor(Number(m[0]))));
}

/**
 * Settings MENU_PERSONAL_TILES: 0 = no row, 1 or 2 tiles. The STRICT read
 * (the plain one answers the defaults on a failed read, which would switch a
 * row back on that the owner switched off). ONE read in flight is shared by
 * every draw, so two reads of the row never answer out of order. A sheet that
 * cannot be read keeps the last value read; a sheet that does not answer is
 * waited for SETTINGS_WAIT_MS by one draw, and by no other draw while that
 * same read is still out. Until Settings has been read once in this process
 * there is no row.
 */
async function tilesSetting() {
  if (!_settingsRead) {
    _settingsSlow = false;
    const read = Promise.resolve()
      .then(() => settingsRepository.getAllStrict())
      .then((s) => { _lastTiles = tilesFrom(s && s.MENU_PERSONAL_TILES); }, () => { /* the last value read stands */ })
      .finally(() => { if (_settingsRead === read) _settingsRead = null; });
    _settingsRead = read;
  }
  if (!_settingsSlow) {
    const read = _settingsRead;
    let timer; let gaveUp = false;
    await Promise.race([read, new Promise((r) => { timer = setTimeout(() => { gaveUp = true; r(); }, SETTINGS_WAIT_MS); })]);
    clearTimeout(timer);
    if (gaveUp && _settingsRead === read) _settingsSlow = true;
  }
  return _lastTiles === null ? 0 : _lastTiles;
}

/**
 * A row button reads as the tile reads in its own section: the tile's icon and
 * name (owner, 25-Dec-2026: no star). What tells it apart is its callback.
 */
function buttonFor(activity) {
  const text = activity.icon ? `${activity.icon} ${activity.label}` : String(activity.label);
  return { text, callback_data: `${FAV_PREFIX}${featureOf(activity)}` };
}

/**
 * The buttons of this person's row, or [] for no row. Never throws.
 * @param {string|number} userId
 * @param {Array} entries the menu builder's entries, in grid order
 * @param {number} firstScreen how many of them the first screen shows
 */
async function rowFor(userId, entries, firstScreen) {
  try {
    if (!enabled()) return [];
    // The switch first: with 0 in the cell nothing else is asked, the
    // database included. The read is the repository's 30 s cache, already
    // warm from the menu builder's own Settings reads.
    const n = await tilesSetting();
    if (!n) return [];
    const counts = await countsFor(userId);
    if (!counts || !counts.size) return [];
    return pick(counts, candidatesFrom(entries, firstScreen), n).map(buttonFor);
  } catch (e) {
    logger.warn(`menuFavourites.rowFor failed, the menu is drawn without the row (${e.message})`);
    return [];
  }
}

/** The tile a starred button stands for, from the text after `act:`; null when it names none. */
function tileOf(actCode) {
  const tail = String(actCode || '');
  if (!tail.startsWith('__fav__:')) return null;
  const a = activityRegistry.getByCallback(`act:${tail.slice('__fav__:'.length)}`);
  return a && featureOf(a) ? a : null;
}

module.exports = {
  rowFor, tileOf, warm,
  weekWindow, candidatesFrom, pick, featureOf, countsFor, refresh,
  FAV_PREFIX, MIN_DAYS, MAX_TILES, WINDOW_WEEKS,
  _internals: {
    SQL, QUERY_TIMEOUT_MS, LOAD_TIMEOUT_MS, COLD_WAIT_MS, SETTINGS_WAIT_MS, RETRY_AFTER_FAIL_MS, index, buttonFor, tilesSetting, tilesFrom,
    /** Tests: a reader in place of the database (null = the database), and recording on / off (null = ask the tracker). */
    install({ reader = null, enabled: on = null } = {}) { _reader = reader; _enabled = on; },
    reset() { _state = null; _inflight = null; _failedAt = 0; _lastTiles = null; _settingsRead = null; _settingsSlow = false; _coldWaited = false; _loadTimeout = LOAD_TIMEOUT_MS; _reader = null; _enabled = null; },
    /** Tests: what a process starts from, and what reset() must give back. */
    snapshot: () => ({ state: _state, inflight: _inflight, failedAt: _failedAt, lastTiles: _lastTiles, settingsRead: _settingsRead, settingsSlow: _settingsSlow, coldWaited: _coldWaited, loadTimeout: _loadTimeout, reader: _reader, enabled: _enabled }),
    /** Tests: the outer limit of one read, in ms. */
    setLoadTimeout(ms) { _loadTimeout = ms; },
    state: () => _state,
    failedAt: () => _failedAt,
    setFailedAt(v) { _failedAt = v; },
  },
};
