/**
 * Attendance Report figures (ATT-RPT-1, ATT-RPT-2 09-Dec-2026).
 *
 * Read-only. Nothing here writes a sheet; every figure is worked out when a
 * card is drawn (CLAUDE.md 5b).
 *
 * Owner rulings of 09-Dec-2026 (spec ATT-RPT-2, BUSINESS_RULES "Attendance"):
 *  - R3 who is counted: the people asked to mark (`attendanceService`
 *    audience). With Settings `ATTENDANCE_AUDIENCE` = `departments` (the
 *    default) that is every active non-admin with a department, plus the
 *    Required Users list; with `list` it is the Required list alone — the
 *    same people the reminder and the chase address in either mode;
 *  - R4 a mark after `ATTENDANCE_DEADLINE_TIME` is counted and shown;
 *  - R5 a working day with no mark is "Not marked", never "Absent".
 *
 * A period is `7d` (today and the six days before), `wk` (Monday to today),
 * `mo` (the 1st to today), `lm` (last month, whole) or a picked range
 * (`D<from>.<to>`, both ends included — utils/dateRange).
 *
 * ONE pure function, `personFigures`, works out one person's figures for a
 * period from the rows, the settings and the clock (A1). The card for
 * everyone and the card for one person both print from it, so they can never
 * disagree.
 *
 * Reads are strict (A5): an Attendance, Users or Settings read that fails
 * answers `{ ok: false, what }` — never zeros. The sheet is read ONCE per
 * card.
 */

'use strict';

const attendanceRepo = require('../repositories/attendanceRepository');
const attendanceService = require('./attendanceService');
const usersRepo = require('../repositories/usersRepository');
const { normDay } = require('../utils/dates');
const { rangeKey, parseRangeKey, rangeLabel, dayLabel } = require('../utils/dateRange');

const DEFAULT_TZ = 'Africa/Lagos';
/** How far back a picked range may start (as the Sales Report's calendar). */
const MAX_DAYS_BACK = 366;

// ---- date helpers (timezone-aware) -----------------------------------------

function ymdInTz(date, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch (_) { return date.toISOString().slice(0, 10); }
}

/** `HH:MM` (24 h) of an instant in a timezone, or '' when unreadable. */
function hhmmInTz(date, tz) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t).value;
    return `${get('hour')}:${get('minute')}`;
  } catch (_) { return date.toISOString().slice(11, 16); }
}

function weekdayInTz(date, tz) {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(date);
  } catch (_) {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()];
  }
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return ymdInTz(dt, 'UTC');
}

/** `Mon`..`Sun` of an ISO day. */
function weekdayOf(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function shortLabel(ymd) {
  // "2026-05-20" -> "Wed 20 May"
  return `${weekdayOf(ymd)} ${dayLabel(ymd, false)}`;
}

function enumerateDates(startYmd, endYmd) {
  // inclusive on both ends
  const out = [];
  let cur = startYmd;
  while (cur <= endYmd) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A time cell as 24-hour `HH:MM`: `9:30` → `09:30`, `09:30:00` → `09:30`,
 * `9:30 PM` → `21:30`. The WHOLE cell must be a time; anything else → the
 * fallback (a cell cut short must never be read as another time).
 */
function normHm(s, fallback) {
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])\.?[Mm]\.?\s*$|^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*$/.exec(String(s || ''));
  if (!m) return fallback;
  let h = Number(m[1] != null ? m[1] : m[4]);
  const min = Number(m[2] != null ? m[2] : m[5]);
  if (m[3]) {
    if (h < 1 || h > 12) return fallback;
    const pm = m[3].toLowerCase() === 'p';
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  if (h > 23 || min > 59) return fallback;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// ---- periods ----------------------------------------------------------------

const PERIOD_ALIASES = { '7d': '7d', wk: 'wk', week: 'wk', mo: 'mo', month: 'mo', lm: 'lm', lastmonth: 'lm' };
const PERIOD_NAMES = { '7d': 'Last 7 days', wk: 'This week', mo: 'This month', lm: 'Last month' };

/**
 * A period token read against today.
 * @param {string} token '7d' | 'wk' | 'mo' | 'lm' (or the long names) | 'D<a>.<b>'
 * @param {string} today ISO day in the attendance timezone
 * @returns {{token:string, from:string, to:string, name:string, dates:string, custom:boolean}|null}
 *   null for a token that is not a period, or a picked range that is reversed,
 *   in the future or further back than a year.
 */
function resolvePeriod(token, today) {
  const t = PERIOD_ALIASES[String(token || '')];
  let from;
  let to = today;
  if (t === '7d') from = addDays(today, -6);
  else if (t === 'wk') {
    const back = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[weekdayOf(today)];
    from = addDays(today, -back);
  } else if (t === 'mo') from = `${today.slice(0, 7)}-01`;
  else if (t === 'lm') {
    const firstThis = `${today.slice(0, 7)}-01`;
    to = addDays(firstThis, -1);
    from = `${to.slice(0, 7)}-01`;
  } else {
    const r = parseRangeKey(token);
    if (!r || r.from > r.to || r.to > today || r.from < addDays(today, -MAX_DAYS_BACK)) return null;
    from = r.from; to = r.to;
    const key = rangeKey(from, to);
    return { token: key, from, to, name: rangeLabel(from, to), dates: rangeLabel(from, to), custom: true };
  }
  return { token: t, from, to, name: PERIOD_NAMES[t], dates: rangeLabel(from, to), custom: false };
}

// ---- the one function (A1) --------------------------------------------------

/** A row is a mark when its status is present (an empty status reads present). */
function isMark(row) {
  return String((row && row.status) || 'present').trim().toLowerCase() === 'present';
}

/** The day of a Users `created_at` cell, or '' when it cannot be read. */
function dayOfCell(raw, tz) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(s) && /(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) return ymdInTz(d, tz);
  }
  const day = normDay(s);
  return ISO_DAY.test(day) ? day : '';
}

/**
 * One person's figures for a period (pure).
 *
 * @param {object} input
 * @param {{id:string, name:string, createdAt?:string, onList?:boolean}} input.person
 * @param {Array<object>} input.rows Attendance rows (parsed); every row of the
 *   sheet may be passed — only this person's are used, and their earliest
 *   mark ever decides A3 with `createdAt`
 * @param {{timezone?:string, workingDays:string[], deadlineTime?:string, cutoffTime?:string}} input.cfg
 * @param {string} input.from ISO day (included)
 * @param {string} input.to ISO day (included)
 * @param {Date} input.now the clock
 * @returns {{
 *   id:string, name:string, onList:boolean, countsFrom:string|null,
 *   countsFromKind:('added'|'mark'|null),
 *   working:number, marked:number, notMarked:number, late:number, byAdmin:number,
 *   noTime:number, extra:number, pending:number, pct:number|null,
 *   today:('marked'|'pending'|'not_marked'|'off'|null),
 *   deadline:string,
 *   days:Array<{date:string, kind:('marked'|'not_marked'|'pending'|'extra'), location?:string, time?:string, timeUnknown?:boolean, late?:boolean, byAdmin?:boolean}>
 * }}
 */
function personFigures({ person, rows, cfg, from, to, now }) {
  const tz = (cfg && cfg.timezone) || DEFAULT_TZ;
  const deadline = normHm(cfg && cfg.deadlineTime, '09:30');
  const cutoff = normHm(cfg && cfg.cutoffTime, '23:30');
  const working = new Set(((cfg && cfg.workingDays) || []).map((d) => String(d).trim().slice(0, 3).toLowerCase()));
  const today = ymdInTz(now, tz);
  const nowHm = hhmmInTz(now, tz);
  const id = String(person.id);

  // The person's marks, one per day — the earliest when a day holds two. A
  // row whose time can be read is preferred to one whose time cannot: an
  // empty cell must never hide the time (and a late mark) of the other row.
  const marks = new Map();
  for (const r of rows || []) {
    if (String(r.telegram_id) !== id || !isMark(r) || !ISO_DAY.test(String(r.date || ''))) continue;
    const had = marks.get(r.date);
    if (!had || earlierMark(r, had)) marks.set(r.date, r);
  }

  // A3 — working days before the person was added are not counted. A mark
  // older than `created_at` proves they were there: count from that mark
  // (no mark is ever left out of a card). `countsFromKind` says which of the
  // two decided, so the card never calls a first mark "the day they were added".
  let countsFrom = null;
  let countsFromKind = null;
  const created = dayOfCell(person.createdAt, tz);
  if (created) {
    const firstMark = [...marks.keys()].sort()[0];
    const byMark = !!firstMark && firstMark < created;
    const start = byMark ? firstMark : created;
    if (start > from) { countsFrom = start; countsFromKind = byMark ? 'mark' : 'added'; }
  }

  const out = {
    id, name: person.name, onList: person.onList !== false, countsFrom, countsFromKind,
    working: 0, marked: 0, notMarked: 0, late: 0, byAdmin: 0, noTime: 0, extra: 0, pending: 0,
    pct: null, today: null, deadline, days: [],
  };
  const end = to < today ? to : today;
  for (const date of (from <= end ? enumerateDates(from, end) : [])) {
    const isWorking = working.has(weekdayOf(date).toLowerCase());
    const m = marks.get(date);
    const info = m ? markInfo(m, tz, deadline) : null;
    if (!isWorking) {
      if (date === today) out.today = 'off';
      if (m) { out.extra += 1; out.days.push({ date, kind: 'extra', ...info }); }
      continue;
    }
    if (countsFrom && date < countsFrom) continue;
    if (m) {
      out.working += 1; out.marked += 1;
      if (info.late) out.late += 1;
      if (info.byAdmin) out.byAdmin += 1;
      if (info.timeUnknown) out.noTime += 1;
      out.days.push({ date, kind: 'marked', ...info });
      if (date === today) out.today = 'marked';
    } else if (date === today && nowHm < cutoff) {
      // A2 — today is outside the totals until it is marked or the cutoff passed.
      out.pending += 1;
      out.days.push({ date, kind: 'pending' });
      out.today = 'pending';
    } else {
      out.working += 1; out.notMarked += 1;
      out.days.push({ date, kind: 'not_marked' });
      if (date === today) out.today = 'not_marked';
    }
  }
  out.pct = out.working ? Math.round((out.marked / out.working) * 100) : null;
  return out;
}

/**
 * The instant a mark was made, or NaN when its `logged_at` cannot be read.
 * A cell that holds a day and no time (`2026-12-08`) has no time to read: it
 * must not be taken for midnight and printed as an hour nobody recorded.
 */
function instantOf(row) {
  const raw = String((row && row.logged_at) || '').trim();
  if (!raw || !/\d:\d{2}/.test(raw)) return NaN;
  return new Date(raw).getTime();
}

/** Whether mark `a` replaces mark `b` as its day's mark (see `personFigures`). */
function earlierMark(a, b) {
  const ta = instantOf(a);
  const tb = instantOf(b);
  if (isNaN(ta)) return false;
  if (isNaN(tb)) return true;
  return ta < tb;
}

function markInfo(row, tz, deadline) {
  const t = instantOf(row);
  const time = isNaN(t) ? '' : hhmmInTz(new Date(t), tz);
  return {
    location: String(row.location || ''),
    time,
    // A mark whose time cannot be read is a mark, but nobody can say whether
    // it was late: the card says so instead of calling it on time.
    timeUnknown: !time,
    // A7 — after the deadline whoever made the mark; a mark exactly at the
    // deadline is on time.
    late: !!time && time > deadline,
    byAdmin: String(row.logged_via || '').trim().toLowerCase() === 'admin',
  };
}

// ---- reads (A5) -------------------------------------------------------------

/**
 * Config, Users and every Attendance row, each read once and strictly.
 * @returns {Promise<{ok:true, cfg:object, users:Array<object>, rows:Array<object>}|{ok:false, what:string}>}
 */
async function load() {
  let cfg;
  try { cfg = await attendanceService.getConfigStrict(); } catch (_) { return { ok: false, what: 'settings' }; }
  let users;
  try { users = await usersRepo.getAll(); } catch (_) { return { ok: false, what: 'Users sheet' }; }
  if (!Array.isArray(users)) return { ok: false, what: 'Users sheet' };
  let rows;
  try { rows = await attendanceRepo.getAllStrict(); } catch (_) { return { ok: false, what: 'Attendance sheet' }; }
  return { ok: true, cfg, users, rows };
}

/**
 * One Users row per id: the ACTIVE row when the id has several (a person who
 * was added again keeps the older, inactive row), else the last one — the
 * choice `usersRepository.findByUserId` makes.
 */
function rowsById(users) {
  const isActive = (u) => String(u.status || 'active').trim().toLowerCase() === 'active';
  const out = new Map();
  for (const u of users) {
    if (!u || !u.user_id) continue;
    const id = String(u.user_id);
    const had = out.get(id);
    if (!had || isActive(u) || !isActive(had)) out.set(id, u);
  }
  return out;
}

function nameOf(id, usersById, rows) {
  const u = usersById.get(id);
  if (u && u.name) return u.name;
  const r = rows.find((x) => String(x.telegram_id) === id && x.employee_name);
  return (r && r.employee_name) || `User ${id.slice(-4)}`;
}

/**
 * Who the report is about (R3 + A4): the audience, then anyone else with a
 * mark inside the period (a person who has left, an admin who marked).
 * @returns {Array<{id:string, name:string, createdAt:string, onList:boolean}>}
 */
function peopleFor(loaded, period) {
  const { cfg, users, rows } = loaded;
  const usersById = rowsById(users);
  const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const audience = attendanceService.audienceFrom(cfg, users).map((a) => ({
    id: String(a.user_id),
    name: a.name,
    createdAt: (usersById.get(String(a.user_id)) || {}).created_at || '',
    onList: true,
  })).sort(byName);
  const listed = new Set(audience.map((p) => p.id));
  const others = new Map();
  for (const r of rows) {
    const id = String(r.telegram_id);
    if (listed.has(id) || others.has(id) || !isMark(r) || r.date < period.from || r.date > period.to) continue;
    others.set(id, { id, name: nameOf(id, usersById, rows), createdAt: (usersById.get(id) || {}).created_at || '', onList: false });
  }
  return [...audience, ...[...others.values()].sort(byName)];
}

const failed = (what) => ({ ok: false, what });

// ---- the report for everyone ------------------------------------------------

function workingSetOf(cfg) {
  return new Set(((cfg && cfg.workingDays) || []).map((d) => String(d).trim().slice(0, 3).toLowerCase()));
}

/** The working days of a period, up to today, oldest first. */
function workingDatesOf(cfg, period, today) {
  const set = workingSetOf(cfg);
  const end = period.to < today ? period.to : today;
  return (period.from <= end ? enumerateDates(period.from, end) : [])
    .filter((d) => set.has(weekdayOf(d).toLowerCase()));
}

/**
 * @param {object} [opts]
 * @param {string} [opts.period] period token (default '7d'); `kind` is the
 *   ATT-RPT-1 name of the same thing
 * @param {Date} [opts.now]
 * @returns {Promise<object>} `{ok:false, what}` when a read failed;
 *   `{ok:true, invalid:true}` for a token that is not a period; else the report
 */
async function buildReport(opts = {}) {
  const now = opts.now || new Date(Date.now());
  const loaded = await load();
  if (!loaded.ok) return failed(loaded.what);
  const tz = loaded.cfg.timezone || DEFAULT_TZ;
  const today = ymdInTz(now, tz);
  const period = resolvePeriod(opts.period || opts.kind || '7d', today);
  if (!period) return { ok: true, invalid: true };

  const everyone = peopleFor(loaded, period);
  const listed = everyone.filter((p) => p.onList);
  const people = listed.map((person) => personFigures({
    person, rows: loaded.rows, cfg: loaded.cfg, from: period.from, to: period.to, now,
  }));
  const ranked = [...people].sort((a, b) => ((b.pct == null ? -1 : b.pct) - (a.pct == null ? -1 : a.pct))
    || (b.marked - a.marked) || a.name.localeCompare(b.name));

  const workingSet = workingSetOf(loaded.cfg);
  const workingDates = workingDatesOf(loaded.cfg, period, today);

  // The line per day, from the same figures.
  const perDay = new Map(workingDates.map((d) => [d, { date: d, label: shortLabel(d), present: 0, expected: 0, pending: 0 }]));
  for (const f of people) {
    for (const d of f.days) {
      const slot = perDay.get(d.date);
      if (!slot || d.kind === 'extra') continue;
      slot.expected += 1;
      if (d.kind === 'marked') slot.present += 1;
      if (d.kind === 'pending') slot.pending += 1;
    }
  }

  // A9 — the Today block only when the period includes today.
  let todayBlock = null;
  if (period.from <= today && today <= period.to) {
    const marked = [];
    const pending = [];
    const notMarked = [];
    for (const f of people) {
      const d = f.days.find((x) => x.date === today);
      if (!d) continue;
      if (d.kind === 'marked' || d.kind === 'extra') marked.push({ name: f.name, ...d });
      else if (d.kind === 'pending') pending.push(f.name);
      else notMarked.push(f.name);
    }
    todayBlock = {
      date: today, label: shortLabel(today), working: workingSet.has(weekdayOf(today).toLowerCase()),
      marked, pending, notMarked,
    };
  }

  return {
    ok: true,
    period,
    timezone: tz,
    deadline: normHm(loaded.cfg.deadlineTime, '09:30'),
    // Settings ATTENDANCE_AUDIENCE: 'departments' (department members + the
    // Required list) or 'list' (the Required list alone) — the card names it.
    audienceMode: loaded.cfg.audienceMode === 'list' ? 'list' : 'departments',
    workingDates,
    daily: [...perDay.values()],
    people: ranked,
    // A4 — `marked` = the days of the period this person marked (working
    // days and days off alike): the figure their chip carries.
    others: everyone.filter((p) => !p.onList).map((p) => {
      const f = personFigures({ person: p, rows: loaded.rows, cfg: loaded.cfg, from: period.from, to: period.to, now });
      return { id: p.id, name: p.name, marked: f.marked + f.extra };
    }),
    today: todayBlock,
  };
}

// ---- one person -------------------------------------------------------------

/**
 * One person's card figures.
 * @param {{id:string, period?:string, now?:Date}} opts
 * @returns {Promise<object>} `{ok:false, what}` · `{ok:true, invalid:true}` (a
 *   period that is not one) · `{ok:true, unknown:true}` (an id that is
 *   neither a Users row nor on any Attendance row) · else `{ok:true, period, figures}`
 */
async function personReport(opts) {
  const now = opts.now || new Date(Date.now());
  const id = String(opts.id || '');
  const loaded = await load();
  if (!loaded.ok) return failed(loaded.what);
  const tz = loaded.cfg.timezone || DEFAULT_TZ;
  const period = resolvePeriod(opts.period || '7d', ymdInTz(now, tz));
  if (!period) return { ok: true, invalid: true };
  const usersById = rowsById(loaded.users);
  const onList = attendanceService.audienceFrom(loaded.cfg, loaded.users).some((a) => String(a.user_id) === id);
  const hasRows = loaded.rows.some((r) => String(r.telegram_id) === id);
  if (!id || (!usersById.has(id) && !hasRows)) return { ok: true, unknown: true, period };
  const person = {
    id, name: nameOf(id, usersById, loaded.rows), createdAt: (usersById.get(id) || {}).created_at || '', onList,
  };
  const figures = personFigures({ person, rows: loaded.rows, cfg: loaded.cfg, from: period.from, to: period.to, now });
  return { ok: true, period, figures };
}

/**
 * The people the picker lists (A4).
 * @param {{period?:string, now?:Date}} opts
 * @returns {Promise<{ok:false, what:string}|{ok:true, invalid:true}|{ok:true, period:object, people:Array<{id:string,name:string,onList:boolean}>}>}
 */
async function listPeople(opts = {}) {
  const now = opts.now || new Date(Date.now());
  const loaded = await load();
  if (!loaded.ok) return failed(loaded.what);
  const period = resolvePeriod(opts.period || '7d', ymdInTz(now, loaded.cfg.timezone || DEFAULT_TZ));
  if (!period) return { ok: true, invalid: true };
  return { ok: true, period, people: peopleFor(loaded, period).map(({ id, name, onList }) => ({ id, name, onList })) };
}

// ---- a person's days behind a filter (R7, 10-Dec-2026) ---------------------

/**
 * The filters of a person's card, in the order the chips are drawn:
 * m Marked · n Not marked · l After the deadline · a By an admin ·
 * t Time not recorded · x All days.
 */
const FILTER_KEYS = ['m', 'n', 'l', 'a', 't', 'x'];

/**
 * The days a filter lists, from one person's figures (pure). Every count on
 * a chip is the length of this list, so a chip and its list never disagree.
 * @param {object} figures from {@link personFigures}
 * @param {string} key one of FILTER_KEYS
 * @returns {Array<object>|null} the day entries in date order; null for a key that is not a filter
 */
function filterDays(figures, key) {
  const days = (figures && figures.days) || [];
  const marked = (d) => d.kind === 'marked';
  switch (key) {
    case 'm': return days.filter(marked);
    case 'n': return days.filter((d) => d.kind === 'not_marked');
    case 'l': return days.filter((d) => marked(d) && d.late);
    case 'a': return days.filter((d) => marked(d) && d.byAdmin);
    case 't': return days.filter((d) => marked(d) && d.timeUnknown);
    case 'x': return days.slice();
    default: return null;
  }
}

/**
 * The count of every filter (pure): `{m, n, l, a, t, x}`. For a working-day
 * filter it equals the figure of the same name (marked, notMarked, late,
 * byAdmin, noTime); `x` is every day the card lists.
 */
function filterCounts(figures) {
  const out = {};
  for (const k of FILTER_KEYS) out[k] = filterDays(figures, k).length;
  return out;
}

// ---- one day ----------------------------------------------------------------

/**
 * Who marked on one working day of a period, built FROM each person's
 * `personFigures` over the period (A1), so a day's card, its chip and every
 * person's card agree. A person whose count starts after the day is not
 * listed; a person not on the list today is listed only when they marked.
 * @param {{period:string, day:string, now?:Date}} opts
 * @returns {Promise<object>} `{ok:false, what}` · `{ok:true, invalid:true}` (a
 *   period that is not one) · `{ok:true, badDay:true, period}` (a day that is
 *   not a working day of the period up to today) · else the day
 */
async function dayReport(opts = {}) {
  const now = opts.now || new Date(Date.now());
  const loaded = await load();
  if (!loaded.ok) return failed(loaded.what);
  const tz = loaded.cfg.timezone || DEFAULT_TZ;
  const today = ymdInTz(now, tz);
  const period = resolvePeriod(opts.period || '7d', today);
  if (!period) return { ok: true, invalid: true };
  const workingDates = workingDatesOf(loaded.cfg, period, today);
  const day = String(opts.day || '');
  const index = workingDates.indexOf(day);
  if (index < 0) return { ok: true, badDay: true, period };

  const marked = [];
  const pending = [];
  const notMarked = [];
  const others = [];
  for (const person of peopleFor(loaded, period)) {
    const f = personFigures({ person, rows: loaded.rows, cfg: loaded.cfg, from: period.from, to: period.to, now });
    const d = f.days.find((x) => x.date === day);
    if (!d) continue;
    const entry = { id: f.id, name: f.name, ...d };
    if (!person.onList) { if (d.kind === 'marked' || d.kind === 'extra') others.push(entry); continue; }
    if (d.kind === 'marked') marked.push(entry);
    else if (d.kind === 'pending') pending.push(entry);
    else notMarked.push(entry);
  }
  const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  // Marked by time; a mark whose time was not recorded after the timed ones.
  const byTime = (a, b) => ((a.time || '99:99').localeCompare(b.time || '99:99')) || byName(a, b);
  marked.sort(byTime);
  pending.sort(byName);
  notMarked.sort(byName);
  others.sort(byTime);
  return {
    ok: true,
    period,
    day,
    label: `${weekdayOf(day)} ${dayLabel(day, true)}`,
    index,
    workingDates,
    deadline: normHm(loaded.cfg.deadlineTime, '09:30'),
    marked,
    pending,
    notMarked,
    others,
    counted: marked.length + pending.length + notMarked.length,
  };
}

/**
 * Report -> CSV string (one line per person, then one per day). Not wired to
 * a button (ATT-C3 decision menu).
 */
function toCsv(report) {
  const lines = ['telegram_id,name,marked,working_days,not_marked,after_deadline,by_admin,pct'];
  const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
  for (const p of (report && report.people) || []) {
    lines.push([p.id, q(p.name), p.marked, p.working, p.notMarked, p.late, p.byAdmin, p.pct == null ? '' : `${p.pct}%`].join(','));
  }
  lines.push('');
  lines.push('date,marked,expected');
  for (const d of (report && report.daily) || []) lines.push(`${d.date},${d.present},${d.expected}`);
  return lines.join('\n');
}

module.exports = {
  buildReport,
  personReport,
  listPeople,
  dayReport,
  filterDays,
  filterCounts,
  FILTER_KEYS,
  personFigures,
  resolvePeriod,
  toCsv,
  MAX_DAYS_BACK,
  // exposed for tests
  _internals: { ymdInTz, hhmmInTz, weekdayInTz, weekdayOf, addDays, shortLabel, enumerateDates, normHm, isMark, dayOfCell, rowsById },
};
