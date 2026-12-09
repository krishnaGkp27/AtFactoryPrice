'use strict';

/**
 * A start-to-end day range, picked in two taps on the shared month grid.
 *
 * Born in the Sales Report (SRP-1, 03-Oct-2026); shared since ATT-RPT-2
 * (09-Dec-2026) so the attendance report picks dates the same way. Each
 * caller passes its own callback prefix; the texts above the grid stay the
 * caller's.
 *
 *   rangeKey / parseKey  `D<from>.<to>` — both ends as base-36 days since
 *                        2000-01-01, 8 characters, so a callback can carry a
 *                        range AND an id under Telegram's 64 bytes.
 *   rangeLabel           `12 Sep – 03 Oct 2026` (the year twice when the two
 *                        ends differ in year).
 *   rangeGridRows        the month grid for one step: the start pick, or the
 *                        end pick with every day before the start inert and
 *                        the start day marked `[12]` (still pickable: a
 *                        one-day range). The grid's `⬅ Quick dates` row is
 *                        removed; the caller's last row is appended.
 *
 * Pure apart from the shared grid's Lagos "today".
 */

const { calendarRows } = require('./dateCalendar');

const EPOCH = Date.UTC(2000, 0, 1);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The last day number a key may carry (about the year 2547). */
const MAX_DAY_NO = 200000;

/** Days since 2000-01-01 of an ISO day. */
const dayNo = (iso) => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - EPOCH) / 86400000);
/** The ISO day of a day number. */
const isoOf = (n) => new Date(EPOCH + n * 86400000).toISOString().slice(0, 10);

/** `12 Sep` or `12 Sep 2026`. */
function dayLabel(iso, withYear) {
  return `${iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}${withYear ? ` ${iso.slice(0, 4)}` : ''}`;
}

/** `D<from>.<to>` — the range's key. */
function rangeKey(from, to) { return `D${dayNo(from).toString(36)}.${dayNo(to).toString(36)}`; }

/**
 * A range key read back, or null when the text is not one.
 * @returns {{from:string,to:string}|null}
 */
function parseRangeKey(key) {
  const m = /^D([0-9a-z]+)\.([0-9a-z]+)$/.exec(String(key || ''));
  if (!m) return null;
  const a = parseInt(m[1], 36);
  const b = parseInt(m[2], 36);
  // A number no calendar holds (a made-up or damaged button) is not a range:
  // without this the day could not be built and the tap drew nothing.
  if (!(a <= MAX_DAY_NO) || !(b <= MAX_DAY_NO)) return null;
  return { from: isoOf(a), to: isoOf(b) };
}

/**
 * The Sales Report's reading of a period key: a range, else a day count
 * (an unreadable key is the last 30 days, as it always was).
 * @returns {{from:string,to:string}|{days:number}}
 */
function parseKey(key) {
  const range = parseRangeKey(key);
  if (range) return range;
  const days = parseInt(key, 10);
  return { days: Number.isFinite(days) && days > 0 ? days : 30 };
}

/** The range as people read it: `12 Sep – 03 Oct 2026`. */
function rangeLabel(from, to) {
  return `${dayLabel(from, from.slice(0, 4) !== to.slice(0, 4))} – ${dayLabel(to, true)}`;
}

/**
 * The month grid for one step of a range pick.
 * @param {string} prefix callback prefix (cells are `<prefix>:dd:<ISO>`, `<prefix>:dm:<YYYY-MM>`, `<prefix>:noop`)
 * @param {string} ym 'YYYY-MM' shown
 * @param {string|null} from the start day once picked (the end step), else null
 * @param {{maxDaysBack:number, tail:Array<object>}} opts tail = the last row (Back / Menu)
 * @returns {Array<Array<object>>}
 */
function rangeGridRows(prefix, ym, from, { maxDaysBack, tail }) {
  const rows = calendarRows(prefix, ym, { maxDaysBack, highlight: from || undefined });
  rows.pop(); // the shared grid's "⬅ Quick dates" row — a range picker has no quick chips
  if (from) {
    const dd = `${prefix}:dd:`;
    for (const row of rows) {
      row.forEach((cell, i) => {
        if (cell.callback_data.startsWith(dd) && cell.callback_data.slice(dd.length) < from) row[i] = { text: '·', callback_data: `${prefix}:noop` };
      });
    }
  }
  rows.push(tail);
  return rows;
}

module.exports = { dayNo, isoOf, dayLabel, rangeKey, parseRangeKey, parseKey, rangeLabel, rangeGridRows, MONTHS };
