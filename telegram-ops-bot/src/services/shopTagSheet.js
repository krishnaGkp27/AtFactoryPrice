'use strict';

/**
 * TAG-1 — the `ShopTags` tab: a snapshot of the shop tags that were sent.
 *
 * Owner, 31-Dec-2026: "The sheet must only contain the snapshot of the
 * current situation if I want to go through and understand the present
 * situation or to debug the error related to data."
 *
 * The database (`shop_tags`) is the record. The tab is a COPY of the present
 * state of every SENT tag (waiting and approved ones always, rejected and
 * removed ones for Settings SHOP_TAG_DECIDED_DAYS), rewritten WHOLE from the
 * database by one all-or-nothing write from cell A1. The bot never reads the
 * tab as data. The tab carries NO position: the store's snapshot rows hold
 * no latitude and no longitude, and `build` takes the named fields of a row
 * and nothing else.
 *
 * `markDirty()` notes that the tab is out of date and arms ONE timer;
 * `flush()` rewrites the tab. A rewrite is idempotent: a flush that fails
 * changes nothing, keeps the mark, and the next flush repairs the tab.
 *
 * One guard: a database that answers with no shop tags at all never
 * overwrites a tab that holds rows (an empty or a wrong database must not
 * erase the one copy a person can read). The admins are told instead.
 *
 * schemaMapper requires this file at boot for HEADERS, so the only modules
 * required at the top are the logger and Node's own: everything else is
 * required inside the functions.
 */

const logger = require('../utils/logger');

const SHEET = 'ShopTags';

/** Row 1 of the tab. schemaMapper registers the tab with this same list. */
const HEADERS = Object.freeze([
  'tag', 'status', 'customer_id', 'customer', 'shop_name', 'place_name', 'categories',
  'tagger_ticks', 'tagged_by', 'tagged_at', 'sent_at', 'decided_by', 'decided_at',
  'reason', 'near', 'written_at', 'removed_by', 'removed_at',
]);

/** How long a change waits before the tab is rewritten: several changes make one write. */
const DELAY_MS = 60 * 1000;

/** The most the store's snapshotRows takes for each of its two numbers. */
const MAX_DECIDED_DAYS = 100000;
const MAX_NEAR_M = 1e9;

/** What every admin is told, once a Lagos day, when the guard keeps the tab as it is. */
const GUARD_NOTICE = '🏪 The ShopTags tab was NOT rewritten: the database answers with no shop tags at all, and the tab still holds rows. Check the database before anything else.';
/** What every admin is told, once a Lagos day, when Google has refused the tab for about an hour. */
const STUCK_NOTICE = '🏪 The ShopTags tab could not be updated for an hour, so it may show an old picture. The shop tags themselves are safe. If the tab is protected, allow the bot\'s account to edit it.';
const FAILS_TO_TELL = 12;              // refusals in a row, one every five minutes
const LOG_AGAIN_MS = 60 * 60 * 1000;   // the same refusal is logged once an hour, not at every look
const STUCK_MS = 10 * 60 * 1000;       // a rewrite Google never answers does not stop the next ones for ever
const GUARD_LOG = 'shopTagSheet: the ShopTags tab was NOT rewritten: the database answers with no shop tags at all, and the tab still holds rows';

let _dirty = false;       // the tab is out of date
let _marks = 0;           // counts markDirty(): a flush clears the mark only when none came while it ran
let _timer = null;        // the ONE armed timer
let _timers = 0;          // timers armed since reset() (read by tests)
let _delayMs = DELAY_MS;
let _running = false;     // one flush at a time
let _runningSince = 0;
const _givenUp = new Set(); // flushes a later one took over from
let _fails = 0;           // refusals of the tab in a row
let _failLine = '';
let _failLoggedAt = 0;
let _epoch = 0;           // reset() moves it: a flush that began before a reset changes nothing after it
let _last = null;         // { at, rows } of the last write (memory only)
const _toldDay = new Map(); // a notice → the Lagos day the admins were last sent it

/* ───────────────────────────── the cells (pure) ───────────────────────────── */

/** A cell's text: '' for nothing, and never a number. */
function text(v) {
  return v === null || v === undefined ? '' : String(v);
}

/** `T-0042` (a longer id is never cut); '' for no id. */
function tagOf(id) {
  const n = text(id).trim();
  return n ? `T-${n.padStart(4, '0')}` : '';
}

/** Names joined with `, `. */
function listText(v) {
  if (Array.isArray(v)) return v.map((x) => text(x).trim()).filter(Boolean).join(', ');
  return text(v);
}

/** `31-Dec-2026 10:41` (Lagos) from an instant; '' for none. */
function when(at) {
  if (at === null || at === undefined || at === '') return '';
  const inst = typeof at === 'number' ? new Date(at) : at;
  if (inst instanceof Date && Number.isNaN(inst.getTime())) return '';
  return String(require('../utils/formatDate').withTime(inst)).replace(',', '');
}

/** `Name (id)` when a name is known, else the id; '' for nobody. */
function personText(id, nameOf) {
  const key = text(id).trim();
  if (!key) return '';
  let name = '';
  if (typeof nameOf === 'function') {
    try { name = text(nameOf(key)).trim(); } catch (_) { name = ''; }
  }
  return name ? `${name} (${key})` : key;
}

/** `12 m · T-0031`: the nearest other tag of the same customer; '' when there is none. */
function nearText(row) {
  const tag = row.nearId ? tagOf(row.nearId) : '';
  if (!tag) return '';
  const m = row.nearM === null || row.nearM === undefined || row.nearM === '' ? NaN : Number(row.nearM);
  return Number.isFinite(m) ? `${Math.round(m)} m · ${tag}` : tag;
}

/**
 * The whole tab as rows of text: row 1 is HEADERS, then one row per snapshot
 * row in the order given. PURE: it reads nothing and keeps nothing.
 *
 * Every cell is a STRING (a customer id, a Telegram id and a tag must stay
 * text on the sheet). Only the named fields of a row are read, so nothing
 * else a row may carry can reach a cell.
 *
 * @param {Array<object>} snapshotRows `shopTagsRepository.snapshotRows()`
 * @param {(id: string) => string} [nameOf] a person's display name, or ''
 * @param {Date|string|number} [now] when the tab is written (the `written_at` of every row)
 * @returns {string[][]}
 */
function build(snapshotRows, nameOf, now) {
  const written = when(now);
  const out = [HEADERS.slice()];
  for (const r of Array.isArray(snapshotRows) ? snapshotRows : []) {
    if (!r || typeof r !== 'object') continue;
    out.push([
      tagOf(r.id) || 'T-?',
      text(r.status),
      text(r.customerId),
      text(r.customerName),
      text(r.shopName),
      text(r.placeName),
      listText(r.categories),
      listText(r.hint),
      personText(r.by, nameOf),
      when(r.at),
      when(r.sentAt),
      personText(r.decidedBy, nameOf),
      when(r.decidedAt),
      text(r.reason),
      nearText(r),
      written,
      personText(r.removedBy, nameOf),
      when(r.removedAt),
    ]);
  }
  return out;
}

/* ───────────────────────────── the mark and its timer ───────────────────────────── */

/** Arm the one timer (nothing when one is armed already). */
function arm() {
  if (_timer) return;
  const epoch = _epoch;
  _timer = setTimeout(() => {
    if (epoch !== _epoch) return;
    _timer = null;
    // A flush that finds another one running leaves the tab marked: its turn comes again.
    flush().then((res) => { if (res && res.skipped === 'running' && epoch === _epoch) arm(); }, () => {});
  }, _delayMs);
  _timers += 1;
  if (_timer && typeof _timer.unref === 'function') _timer.unref(); // never keeps the process alive
}

/**
 * Note that the tab is out of date. Arms ONE timer (DELAY_MS) that rewrites
 * the tab; a second call before it fires arms nothing new. Synchronous, and
 * it never throws: the snapshot is best effort and never fails the work
 * that changed a tag.
 */
function markDirty() {
  try {
    _dirty = true;
    _marks += 1;
    arm();
  } catch (_) { /* never throws */ }
}

/* ───────────────────────────── the rewrite ───────────────────────────── */

/**
 * A Settings number as the store takes it: the default for a cell that is no
 * number, 0 for a number below 0 (as shopTags.settings reads the same cells),
 * and never more than the most the store accepts (a number beyond it would
 * be refused by the store at every flush, and the tab would never be written).
 */
function numberOr(v, fallback, max) {
  if (v === '' || v === null || v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(0, n), max);
}

/** `now` as a Date (the clock when it is missing or cannot be read). */
function instantOf(now) {
  const d = now instanceof Date ? now : (now === null || now === undefined || now === '' ? new Date() : new Date(now));
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/**
 * What a failed flush logs: ONE line, the message only (never the error
 * object: a database error carries the refused row in its other fields).
 * The repository's own error (`shop tags: <kind> …`) says its kind and
 * nothing else. Any OTHER error thrown while the store is being read has
 * every digit of its message masked, so no value of a row can be printed.
 * The errors of the other steps (Settings, Sheets) never held a row of the
 * store.
 */
function failureText(e, fromStore) {
  const msg = text(e && e.message ? e.message : e).split('\n')[0].slice(0, 300) || 'unknown error';
  if (e && e.name === 'ShopTagError' && msg.startsWith('shop tags: ')) return msg;
  return fromStore ? msg.replace(/\d/g, '#') : msg;
}

/** Is the tab not in the workbook? (sheetsClient's own words, and Google's for a range of a tab that is not there.) */
const tabIsMissing = (e) => /was not found in the workbook|unable to parse range/i.test(text(e && e.message));

/** Who the people of a snapshot are: `nameOf(id)` → a display name or ''. Never throws: a name is decoration. */
async function namesOf(rows) {
  const ids = new Set();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    for (const id of [r.by, r.decidedBy, r.removedBy]) {
      const key = text(id).trim();
      if (key) ids.add(key);
    }
  }
  const names = new Map();
  // One after another: the first reads the Users sheet, the others are answered from its cache.
  for (const id of ids) {
    try {
      const who = await require('./approvalCards').lookupUser(id);
      const name = text(who && who.name).trim();
      if (name) names.set(id, name);
    } catch (_) { /* the id alone */ }
  }
  return (id) => names.get(text(id).trim()) || '';
}

/**
 * Tell every admin that the guard held, or that Google keeps refusing the tab,
 * each once a Lagos day. The flush does not wait for Telegram. When the notice
 * reached nobody (no bot bound yet, or every send failed) the day is given
 * back, so the next time the admins are told after all.
 */
function tellAdminsOnce(at, notice) {
  const day = require('../utils/formatDate').lagosDay(at);
  if (_toldDay.get(notice) === day) return;
  _toldDay.set(notice, day);
  const giveBack = () => { if (_toldDay.get(notice) === day) _toldDay.delete(notice); };
  try {
    const sending = require('./adminNotice').tell(notice);
    Promise.resolve(sending).then((res) => {
      if (res && (res.bound === false || res.sent === 0)) giveBack();
    }, giveBack);
  } catch (_) {
    giveBack();
  }
}

/**
 * Rewrite the tab from the database. Never throws.
 *
 * In this order:
 *   1. one flush at a time: a call while one runs is skipped (`running`) and the tab stays marked; one
 *      that was never answered is given up after ten minutes;
 *   2. not marked and not `force` → skipped (`clean`);
 *   3. no store → skipped (`no store`);
 *   4. the snapshot rows are read (Settings SHOP_TAG_DECIDED_DAYS, SHOP_TAG_NEAR_M);
 *   5. THE EMPTY-DATABASE GUARD: the database holds no shop tag at all and the
 *      tab still holds a row → nothing is written, one WARN line, the admins are
 *      told once a Lagos day (`empty database`). The one cell A2 is the only
 *      thing this file ever reads from the tab;
 *   6. the people are named, the tab is built and written as ONE request;
 *   7. anything that throws → one WARN line (the same one once an hour), the mark is kept
 *      (`failed`): a whole rewrite is idempotent, the next flush repairs the tab. After an
 *      hour of refusals by the sheet the admins are told, once a Lagos day.
 *
 * @param {{force?: boolean, now?: Date}} [opts] `force`: write even when nothing was marked
 * @returns {Promise<{wrote: number}|{skipped: 'running'|'clean'|'no store'|'empty database'|'failed'}>}
 */
async function flush(opts) {
  if (_running) {
    if (Date.now() - _runningSince < STUCK_MS) return { skipped: 'running' };
    logger.warn('shopTagSheet: an earlier rewrite of the tab was never answered; it is given up');
    _givenUp.add(_epoch);
    _epoch += 1; // what it still does changes nothing here
    _running = false;
  }
  const force = !!(opts && opts.force);
  if (!_dirty && !force) return { skipped: 'clean' };
  _running = true;
  _runningSince = Date.now();
  const epoch = _epoch;
  const marks = _marks;
  let fromStore = true;
  let at = null;
  try {
    at = instantOf(opts && opts.now);
    const repo = require('../repositories/shopTagsRepository');
    if (!repo.available()) return { skipped: 'no store' };
    fromStore = false;

    const settings = (await require('../repositories/settingsRepository').getAll()) || {};
    const decidedDays = numberOr(settings.SHOP_TAG_DECIDED_DAYS, 30, MAX_DECIDED_DAYS);
    const nearM = numberOr(settings.SHOP_TAG_NEAR_M, 50, MAX_NEAR_M);

    fromStore = true;
    const rows = await repo.snapshotRows({ decidedDays, nearM });
    if (!Array.isArray(rows)) throw new Error('the store answered with no list of rows');
    // Only a database that positively says "tags were sent" may empty the tab.
    const everSent = rows.length ? 1 : Number(await repo.everSent());
    fromStore = false;

    const sheets = require('../repositories/sheetsClient');
    if (!rows.length && !(everSent > 0)) {
      const a2 = await sheets.readRange(SHEET, 'A2:A2').catch((e) => { if (tabIsMissing(e)) return []; throw e; });
      if (text(((a2 || [])[0] || [])[0]).trim() !== '') {
        if (epoch === _epoch) {
          if (_marks === marks) _dirty = false;
          logger.warn(GUARD_LOG);
          tellAdminsOnce(at, GUARD_NOTICE);
        }
        return { skipped: 'empty database' };
      }
    }

    const nameOf = await namesOf(rows);
    const tab = build(rows, nameOf, at);
    try {
      await sheets.replaceTab(SHEET, tab);
    } catch (e) {
      if (!tabIsMissing(e)) throw e;
      // it could not be made at the start, or somebody deleted it: a copy is simply made again
      await sheets.addSheet(SHEET);
      await sheets.replaceTab(SHEET, tab);
    }
    if (epoch === _epoch) {
      if (_marks === marks) _dirty = false;
      _last = { at: at.toISOString(), rows: rows.length };
      _fails = 0;
      _failLine = '';
    }
    return { wrote: rows.length };
  } catch (e) {
    const line = failureText(e, fromStore);
    if (line !== _failLine || Date.now() - _failLoggedAt >= LOG_AGAIN_MS) {
      logger.warn(`shopTagSheet: ${line}`);
      _failLine = line;
      _failLoggedAt = Date.now();
    }
    if (!fromStore && epoch === _epoch) {
      _fails += 1;
      if (_fails >= FAILS_TO_TELL) tellAdminsOnce(at, STUCK_NOTICE);
    }
    return { skipped: 'failed' };
  } finally {
    if (epoch === _epoch) _running = false;
    else if (_givenUp.delete(epoch)) markDirty(); // it ended after all: its old picture may stand over the newer one
  }
}

/**
 * The last rewrite this process made (memory only).
 * @returns {{at: string, rows: number}|null} `at` = the instant written into `written_at` (ISO); `rows` = data rows
 */
function lastWrite() {
  return _last ? { at: _last.at, rows: _last.rows } : null;
}

/* ───────────────────────────── for tests ───────────────────────────── */

/** Forget everything: the mark, the timer, the last write, the day the admins were told. */
function reset() {
  if (_timer) clearTimeout(_timer);
  _timer = null;
  _timers = 0;
  _dirty = false;
  _marks = 0;
  _running = false;
  _runningSince = 0;
  _givenUp.clear();
  _fails = 0;
  _failLine = '';
  _failLoggedAt = 0;
  _last = null;
  _toldDay.clear();
  _delayMs = DELAY_MS;
  _epoch += 1;
}

/** How long the NEXT timer waits (no number = DELAY_MS again). Returns the wait now in force. */
function setDelay(ms) {
  const n = ms === null || ms === undefined || ms === '' ? NaN : Number(ms);
  _delayMs = Number.isFinite(n) && n >= 0 ? n : DELAY_MS;
  return _delayMs;
}

/** Where the module stands. */
function state() {
  return { dirty: _dirty, armed: !!_timer, running: _running, marks: _marks, timers: _timers, delayMs: _delayMs, toldDay: _toldDay.get(GUARD_NOTICE) || '' };
}

module.exports = {
  SHEET,
  HEADERS,
  DELAY_MS,
  build,
  markDirty,
  flush,
  lastWrite,
  _internals: { build, reset, setDelay, age: (ms) => { _runningSince -= ms; _failLoggedAt -= ms; }, state },
};
