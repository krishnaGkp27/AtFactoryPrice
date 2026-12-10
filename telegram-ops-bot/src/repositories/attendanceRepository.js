/**
 * Data access for the `Attendance` sheet (ATT-C1).
 *
 * Columns:
 *   A date            (YYYY-MM-DD in attendance timezone)
 *   B telegram_id     (string)
 *   C employee_name   (snapshot at log time)
 *   D status          ('present' | 'not_logged' | 'absent' | 'on_leave' — V1 writes only 'present')
 *   E location        (one of admin-configured ATTENDANCE_LOCATIONS)
 *   F logged_at       (ISO timestamp)
 *   G logged_via      ('self' | 'admin' | 'auto')
 *   H marked_by       (telegram_id of admin if logged_via=admin)
 *   I reason          (optional free text)
 *   J geo             ("lat,lng" the employee shared — ATT-C4, '' pre-C4)
 *   K distance_m      (metres from the location's GPS anchor; '' = anchor unset)
 *   L photo_file_id   (Telegram file id of the check-in photo — ATT-C4)
 *   M photo_sha256    (hash for same-day duplicate-photo detection)
 *
 * Primary key: (date, telegram_id). Idempotency is enforced by the
 * service layer via `findByDateUser()`; the repo itself only appends.
 * New columns append at the END only (CLAUDE.md sheet rule).
 */

'use strict';

const sheets = require('./sheetsClient');
const { normDay } = require('../utils/dates');
const { str } = require('../utils/text');

const SHEET = 'Attendance';
const HEADERS = [
  'date', 'telegram_id', 'employee_name', 'status',
  'location', 'logged_at', 'logged_via', 'marked_by', 'reason',
  'geo', 'distance_m', 'photo_file_id', 'photo_sha256',
];


function parse(r, rowIndex) {
  return {
    rowIndex,
    // ATT-DATE1 — Sheets writes go out as USER_ENTERED, so "2026-07-27"
    // becomes a real date cell and comes back formatted as "27/07/2026".
    // Normalising HERE fixes every reader at once; comparing the raw cell
    // to an ISO string silently found nothing while the row sat in plain
    // sight (Yarima's attendance, 27-Jul).
    date: normDay(r[0]),
    telegram_id: str(r[1]),
    employee_name: str(r[2]),
    status: str(r[3]) || 'present',
    location: str(r[4]),
    logged_at: str(r[5]),
    logged_via: str(r[6]) || 'self',
    marked_by: str(r[7]),
    reason: str(r[8]),
    geo: str(r[9]),
    distance_m: str(r[10]),
    photo_file_id: str(r[11]),
    photo_sha256: str(r[12]),
  };
}

let _headerReady = false;

async function ensureHeader() {
  // Bootstrapping the header only matters once per process — schemaMapper
  // already creates every sheet + header at startup. Without this guard each
  // append/write paid an extra read (and, where ensureHeader also calls
  // getSheetNames, a whole-spreadsheet metadata call) first.
  if (_headerReady) return;
  const rows = await sheets.readRange(SHEET, 'A1:M1');
  if (!rows.length || rows[0].length < HEADERS.length) {
    await sheets.updateRange(SHEET, 'A1:M1', [HEADERS]);
  }
  _headerReady = true;
}

async function getAll() {
  try {
    const rows = await sheets.readRange(SHEET, 'A2:M');
    return rows.map((r, i) => parse(r, i + 2)).filter((e) => e.date && e.telegram_id);
  } catch (_) {
    return [];
  }
}

/**
 * ATT-RPT-2 — every row, and a failed read THROWS. getAll answers [] on a
 * failed read (its older callers rely on that); a report must not, or an
 * unreadable sheet would read as "nobody marked".
 */
async function getAllStrict() {
  const rows = await sheets.readRange(SHEET, 'A2:M');
  return rows.map((r, i) => parse(r, i + 2)).filter((e) => e.date && e.telegram_id);
}

async function getByDate(date) {
  const all = await getAll();
  const want = normDay(date);
  return all.filter((e) => e.date === want);
}

async function findByDateUser(date, telegramId) {
  const all = await getAll();
  const want = normDay(date);
  return all.find((e) => e.date === want && e.telegram_id === String(telegramId)) || null;
}

async function append(entry) {
  await ensureHeader();
  await sheets.appendRows(SHEET, [[
    str(entry.date),
    String(entry.telegram_id),
    str(entry.employee_name),
    str(entry.status) || 'present',
    str(entry.location),
    entry.logged_at || new Date().toISOString(),
    str(entry.logged_via) || 'self',
    str(entry.marked_by),
    str(entry.reason),
    str(entry.geo),
    entry.distance_m === undefined || entry.distance_m === null ? '' : String(entry.distance_m),
    str(entry.photo_file_id),
    str(entry.photo_sha256),
  ]]);
}

async function getRange(startDate, endDate) {
  const all = await getAll();
  const from = normDay(startDate);
  const to = normDay(endDate);
  return all.filter((e) => e.date >= from && e.date <= to);
}

module.exports = {
  getAll,
  getAllStrict,
  getByDate,
  findByDateUser,
  append,
  getRange,
  SHEET,
  HEADERS,
};
