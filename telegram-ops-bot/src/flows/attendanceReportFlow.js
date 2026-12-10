/**
 * 🗓 Attendance Report (ATT-RPT-1; ATT-RPT-2 09-Dec-2026; screens R7 10-Dec-2026).
 *
 * Admin-only, read-only, under 📊 Reporting. Owner (09-Dec-2026): "if we want
 * to check the attendance of a person from the starting to the ending date";
 * (10-Dec-2026): "a proper navigation of one or two drill-downs, showing the
 * candidate name on the chips … I don't want everything to be working on
 * card, since it will make it tall" — spec ATT-RPT-2, "The screens (R7)".
 *
 * Screens (every one edits the tapped message in place):
 *   the report   — a short text and the people as chips (`🟡 Name · 22/25`),
 *                  eight a page, A to Z; then 🚪 chips for people who marked
 *                  and are not on the list today; the period chips,
 *                  📆 Pick dates, 📅 By day, ⬅ Back to menu
 *   one person   — the totals, then FILTER chips in words; a filter shows its
 *                  days in place as plain lines, twelve a page; the same chip
 *                  again closes it
 *   by day       — one chip a working day, eight a page; a day opens who
 *                  marked and who has not, twelve lines a page
 *   calendar     — the Sales Report's two taps (utils/dateRange)
 *
 * Callbacks (all `atd_rpt:`; routed by the controller's prefix table). Every
 * button carries the person's id and the period itself (A8), so a card works
 * after a restart with no session, and never opens another person:
 *   tab:<7d|week|month>                  (ATT-RPT-1 cards) the report
 *   p:<period>[:<page>]                  the report, page of people chips
 *   u:<id>:<period>[:<filter>[:<page>]]  one person; filter m n l a t x
 *   d:<period>[:<page>]                  the working-day chips
 *   y:<period>:<day>[:<page>]            one day (day = base-36 day number)
 *   c:<who>:<period>                     the start-day grid (who = `a`, an id,
 *                                        or `<id>.<filter>`; period = the card
 *                                        to go back to)
 *   s:<who>:<period>:dd:<ISO> | :dm:<YYYY-MM> | :noop     start grid cells
 *   e:<who>:<period>:<from>:dd:<ISO> | :dm:<YYYY-MM> | :noop   end grid cells
 * period = 7d · wk · mo · lm · D<from>.<to> (utils/dateRange key).
 */

'use strict';

const reportService = require('../services/attendanceReportService');
const sessionStore = require('../utils/sessionStore');
const auth = require('../middlewares/auth');
const usersRepo = require('../repositories/usersRepository');
const { editOrSend } = require('../utils/telegramUI');
const { lagosISO, checkRange } = require('../utils/dateCalendar');
const { dayLabel, dayNo, isoOf, rangeKey, rangeGridRows } = require('../utils/dateRange');
const { paginate, paginateWithin, navRow, pageSuffix } = require('../utils/listPager');

const CALLBACK_PREFIX = 'atd_rpt:';
const SESSION_TYPE = 'attendance_report_flow';
/** People chips a page, and day chips a page (A6). */
const CHIPS_PAGE = 8;
/** Day lines a page under a filter, and people lines a page on a day (A6). */
const LINES_PAGE = 12;
/** Room a card's text may take (Telegram holds 4,096 characters). */
const ROOM = 4000;

const PERIODS = [['7d', '📅 7d'], ['wk', '📅 Week'], ['mo', '📅 Month'], ['lm', '📅 Last month']];
const ID_RE = /^\d{1,20}$/;
/** A period token as buttons carry it (the service decides whether it is still a period). */
const TOK_RE = /^(7d|wk|mo|lm|week|month|lastmonth|D[0-9a-z]{1,6}\.[0-9a-z]{1,6})$/;
const PAGE_RE = /^\d{1,4}$/;
const FILTER_RE = /^[mnlatx]$/;
/** The last day number a button may carry (as utils/dateRange). */
const MAX_DAY_NO = 200000;

/** A place name longer than this is cut on a line (a day line must stay one line). */
const PLACE_MAX = 60;
const NAME_MAX = 60;
/** A name on a chip is cut here so the figure stays on the chip. */
const CHIP_NAME_MAX = 22;

const now = () => new Date(Date.now());
/**
 * Escape a name or a place for legacy Markdown. `]` is left alone: this
 * Markdown cannot escape it and would print the backslash (CART-PEEK).
 */
const esc = (s) => String(s == null ? '' : s).replace(/([_*`[])/g, '\\$1');
const cut = (s, max) => { const t = String(s == null ? '' : s); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pairs = (list) => { const rows = []; for (let i = 0; i < list.length; i += 2) rows.push(list.slice(i, i + 2)); return rows; };

// ---- entry ------------------------------------------------------------------

async function start(bot, chatId, userId, messageId = null) {
  if (!auth.isAdmin(userId)) {
    await bot.sendMessage(chatId, 'Admin only.');
    return;
  }
  sessionStore.set(String(userId), { type: SESSION_TYPE, flowMessageId: messageId || undefined });
  await showReport(bot, chatId, String(userId), messageId, '7d', 0, `${CALLBACK_PREFIX}p:7d`);
}

// ---- drawing ----------------------------------------------------------------

/** Edit the message in place (else send), Markdown; keep the session anchored on it. */
async function draw(bot, chatId, userId, messageId, text, rows) {
  const opts = { parse_mode: 'Markdown', reply_markup: { inline_keyboard: rows }, disable_web_page_preview: true };
  let sent;
  try {
    sent = await editOrSend(bot, chatId, messageId, text, opts);
  } catch (_) {
    // Last resort: a card Telegram would not parse is sent as plain text.
    sent = await bot.sendMessage(chatId, text.replace(/\\([_*`[\]])/g, '$1').replace(/[*]/g, ''), {
      reply_markup: { inline_keyboard: rows }, disable_web_page_preview: true,
    });
  }
  const s = sessionStore.get(userId);
  if (!s || s.type === SESSION_TYPE) {
    const id = (sent && sent.message_id) || messageId;
    sessionStore.set(userId, { ...(s || {}), type: SESSION_TYPE, flowMessageId: id });
  }
}

async function showProblem(bot, chatId, userId, messageId, res, retry) {
  const text = `⚠️ The ${res.what} could not be read right now.\nNo figure is shown. Try again in a minute.`;
  await draw(bot, chatId, userId, messageId, text, [
    [{ text: '🔁 Refresh', callback_data: retry }],
    [{ text: '⬅ Back to menu', callback_data: 'act:__back__' }],
  ]);
}

async function showStale(bot, chatId, userId, messageId, why) {
  const text = `${why || 'This button is out of date.'}\nOpen the report again.`;
  await draw(bot, chatId, userId, messageId, text, [
    [{ text: '📊 Open the report', callback_data: `${CALLBACK_PREFIX}p:7d` }],
    [{ text: '⬅ Back to menu', callback_data: 'act:__back__' }],
  ]);
}

function rankIcon(pct) {
  if (pct == null) return '⚪';
  if (pct >= 95) return '🟢';
  if (pct >= 75) return '🟡';
  if (pct >= 50) return '🟠';
  return '🔴';
}

/** `Store One · 08:42 🕘 ✍️` — place and time of a mark, escaped. */
function markBits(d) {
  const bits = [];
  if (d.location) bits.push(esc(cut(d.location, PLACE_MAX)));
  if (d.time) bits.push(d.time);
  else if (d.timeUnknown) bits.push('time not recorded');
  let s = bits.join(' · ');
  if (d.late) s += ' 🕘';
  if (d.byAdmin) s += ' ✍️';
  return s;
}

/** The four period chips; the open one ticked (none for a picked range). */
function periodRow(period, cbFor) {
  const open = period.custom ? null : period.token;
  return PERIODS.map(([t, label]) => ({ text: (t === open ? '✅ ' : '') + label, callback_data: cbFor(t) }));
}

/** `Last 7 days · 03 Dec – 09 Dec 2026`, or the picked range alone. */
function periodLine(period) {
  return period.custom ? period.dates : `${period.name} · ${period.dates}`;
}

const shortDay = (iso) => reportService._internals.shortLabel(iso);
const byName = (a, b) => a.name.localeCompare(b.name) || String(a.id).localeCompare(String(b.id));

// ---- 1. the report ----------------------------------------------------------

/** People chips A to Z, then the people not on the list today A to Z (A4). */
function reportChips(r) {
  const tok = r.period.token;
  const listed = [...r.people].sort(byName).map((f) => ({
    onList: true,
    text: `${rankIcon(f.pct)} ${cut(f.name, CHIP_NAME_MAX)} · ${f.working ? `${f.marked}/${f.working}` : '—'}`,
    callback_data: `${CALLBACK_PREFIX}u:${f.id}:${tok}`,
  }));
  const others = [...r.others].sort(byName).map((o) => ({
    onList: false,
    text: `🚪 ${cut(o.name, CHIP_NAME_MAX)} · ${o.marked} marked`,
    callback_data: `${CALLBACK_PREFIX}u:${o.id}:${tok}`,
  }));
  return [...listed, ...others];
}

function todayLine(t) {
  if (!t.working) return `📅 Today · ${t.label} · not a working day`;
  const marked = t.marked.filter((m) => m.kind === 'marked').length;
  const total = marked + t.pending.length + t.notMarked.length;
  let line = `📅 Today · ${t.label} · marked ${marked} of ${total}`;
  if (t.pending.length) line += ` · ${t.pending.length} not marked yet`;
  if (t.notMarked.length) line += ` · ${t.notMarked.length} not marked`;
  return line;
}

/** The report's text and keyboard for one page of chips. */
function reportView(r, page) {
  const tok = r.period.token;
  const chips = reportChips(r);
  const pg = paginate(chips, page, CHIPS_PAGE);
  const text = [
    '📊 *Attendance Report*',
    periodLine(r.period),
    `${plural(r.workingDates.length, 'working day', 'working days')} · ${plural(r.people.length, 'person', 'people')}${pageSuffix(pg)}`,
  ];
  if (r.today) text.push(todayLine(r.today));
  text.push('');
  if (!r.people.length) {
    text.push(r.audienceMode === 'list'
      // The key's underscore is escaped: left bare, Telegram's Markdown refuses the whole card.
      ? `No one is asked to mark attendance: the Required Users list is empty (Settings ${esc('ATTENDANCE_AUDIENCE')} = list).`
      : 'No one is asked to mark attendance: no employee has a department and the Required Users list is empty.');
  } else {
    text.push('Tap a person.');
  }
  if (pg.items.some((c) => !c.onList)) text.push('🚪 = marked in this period, not on the list today');

  const rows = pairs(pg.items.map(({ text: t, callback_data }) => ({ text: t, callback_data })));
  const nav = navRow(pg, (n) => `${CALLBACK_PREFIX}p:${tok}:${n}`);
  if (nav.length) rows.push(nav);
  rows.push(periodRow(r.period, (t) => `${CALLBACK_PREFIX}p:${t}`));
  rows.push([
    { text: '📆 Pick dates', callback_data: `${CALLBACK_PREFIX}c:a:${tok}` },
    { text: '📅 By day', callback_data: `${CALLBACK_PREFIX}d:${tok}` },
  ]);
  rows.push([{ text: '⬅ Back to menu', callback_data: 'act:__back__' }]);
  return { text: text.join('\n'), rows };
}

async function showReport(bot, chatId, userId, messageId, token, page, retry) {
  const r = await reportService.buildReport({ period: token, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid) return showStale(bot, chatId, userId, messageId);
  const { text, rows } = reportView(r, page);
  await draw(bot, chatId, userId, messageId, text, rows);
}

// ---- 2. one person ----------------------------------------------------------

/** Filter key → its icon and its words (`deadline` filled in by the card). */
const FILTERS = {
  m: ['✅', 'Marked'],
  n: ['⏳', 'Not marked'],
  l: ['🕘', 'After'],
  a: ['✍️', 'By an admin'],
  t: ['❔', 'Time not recorded'],
  x: ['📋', 'All days'],
};

function filterName(key, deadline) {
  const [icon, words] = FILTERS[key];
  return `${icon} ${key === 'l' ? `After ${deadline}` : words}`;
}

/**
 * One day's line under a filter. A marked day names place and time; a day
 * with no mark is the date alone, except under All days, where every kind
 * says what it is.
 */
function dayLine(d, all) {
  const label = shortDay(d.date);
  if (d.kind === 'not_marked') return all ? `${label} · not marked` : label;
  if (d.kind === 'pending') return all ? `${label} · not marked yet` : label;
  const bits = markBits(d);
  const s = bits ? `${label} · ${bits}` : `${label} · marked`;
  return d.kind === 'extra' ? `${s} · day off` : s;
}

function personHead(period, f) {
  const head = [`👤 ${esc(cut(f.name, NAME_MAX))} · ${periodLine(period)}`];
  if (!f.onList) head.push('ℹ️ Not on the attendance list today.');
  if (f.countsFrom) {
    head.push(f.countsFromKind === 'mark'
      ? `ℹ️ Counted from ${dayLabel(f.countsFrom, true)}, their first mark.`
      : `ℹ️ Counted from ${dayLabel(f.countsFrom, true)}, the day they were added.`);
  }
  if (f.working) head.push(`✅ Marked ${f.marked} of ${plural(f.working, 'working day', 'working days')} (${f.pct}%)`);
  else head.push('No working day to count in this period.');
  if (f.extra) head.push(`➕ Marked on a day off: ${f.extra} (outside the totals)`);
  if (f.pending) head.push('⏳ Today is not marked yet (outside the totals).');
  return head;
}

/**
 * One person's card. `filter` is the open filter or null; a filter whose
 * count is zero is never open (its chip is not drawn).
 */
function personView(period, f, filter, page) {
  const tok = period.token;
  const counts = reportService.filterCounts(f);
  const open = filter && counts[filter] ? filter : null;
  const head = personHead(period, f);
  const body = [''];
  let pg = null;
  if (!open) {
    body.push(counts.x ? 'Tap a filter to see its days.' : 'No day to list.');
  } else {
    const days = reportService.filterDays(f, open);
    body.push(`${filterName(open, f.deadline)} · ${plural(days.length, 'day', 'days')}`);
    // A6 — twelve lines a page, fewer when the lines are long: a page ends
    // where the message would run out of room; no day is left off every page.
    const room = Math.max(400, ROOM - [...head, ...body].join('\n').length - 80);
    pg = paginateWithin(days.map((d) => dayLine(d, open === 'x')), page, LINES_PAGE, room);
    body.push(...pg.items);
    const suffix = pageSuffix(pg, '');
    if (suffix) body.push(suffix);
  }

  const base = `${CALLBACK_PREFIX}u:${f.id}:${tok}`;
  const chip = (k) => ({
    text: `${filterName(k, f.deadline)} · ${counts[k]}${k === open ? ' ✓' : ''}`,
    callback_data: k === open ? base : `${base}:${k}`,
  });
  const rows = pairs(['m', 'n', 'l', 'a', 't'].filter((k) => counts[k]).map(chip));
  if (counts.x) rows.push([chip('x')]);
  if (pg) {
    const nav = navRow(pg, (n) => `${base}:${open}:${n}`);
    if (nav.length) rows.push(nav);
  }
  rows.push(periodRow(period, (t) => `${CALLBACK_PREFIX}u:${f.id}:${t}${open ? `:${open}` : ''}`));
  rows.push([
    { text: '📆 Pick dates', callback_data: `${CALLBACK_PREFIX}c:${f.id}${open ? `.${open}` : ''}:${tok}` },
    { text: '⬅ Back to report', callback_data: `${CALLBACK_PREFIX}p:${tok}` },
  ]);
  return { text: [...head, ...body].join('\n'), rows };
}

async function showPerson(bot, chatId, userId, messageId, id, token, filter, page, retry) {
  const r = await reportService.personReport({ id, period: token, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid) return showStale(bot, chatId, userId, messageId);
  if (r.unknown) return showStale(bot, chatId, userId, messageId, 'No one with this id is on the Users sheet or the Attendance sheet.');
  const { text, rows } = personView(r.period, r.figures, filter, page);
  await draw(bot, chatId, userId, messageId, text, rows);
}

// ---- 3. by day ----------------------------------------------------------------

function daysView(r, page) {
  const tok = r.period.token;
  const pg = paginate(r.daily, page, CHIPS_PAGE);
  const text = [
    '📅 *By day*',
    periodLine(r.period),
    `${plural(r.workingDates.length, 'working day', 'working days')}${pageSuffix(pg)}`,
    '',
    r.daily.length ? 'Tap a day.' : 'No working day in this period.',
  ];
  const rows = pairs(pg.items.map((d) => ({
    text: `${d.label} · ${d.present}/${d.expected}${d.pending ? ' ⏳' : ''}`,
    callback_data: `${CALLBACK_PREFIX}y:${tok}:${dayNo(d.date).toString(36)}`,
  })));
  const nav = navRow(pg, (n) => `${CALLBACK_PREFIX}d:${tok}:${n}`);
  if (nav.length) rows.push(nav);
  rows.push(periodRow(r.period, (t) => `${CALLBACK_PREFIX}d:${t}`));
  rows.push([{ text: '⬅ Back to report', callback_data: `${CALLBACK_PREFIX}p:${tok}` }]);
  return { text: text.join('\n'), rows };
}

async function showDays(bot, chatId, userId, messageId, token, page, retry) {
  const r = await reportService.buildReport({ period: token, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid) return showStale(bot, chatId, userId, messageId);
  const { text, rows } = daysView(r, page);
  await draw(bot, chatId, userId, messageId, text, rows);
}

function dayView(r, page) {
  const tok = r.period.token;
  const head = [`📅 *${r.label}*`];
  let count = `Marked ${r.marked.length} of ${r.counted}`;
  if (r.pending.length) count += ` · ${r.pending.length} not marked yet`;
  head.push(count);
  const lines = [
    ...r.marked.map((m) => `✅ ${esc(cut(m.name, NAME_MAX))} · ${markBits(m)}`),
    ...r.pending.map((m) => `⏳ ${esc(cut(m.name, NAME_MAX))} · not marked yet`),
    ...r.notMarked.map((m) => `⏳ ${esc(cut(m.name, NAME_MAX))} · not marked`),
    ...r.others.map((m) => `✅ ${esc(cut(m.name, NAME_MAX))} · ${markBits(m)} (not on the list today)`),
  ];
  const body = [''];
  let pg = null;
  if (!lines.length) body.push('Nobody to list for this day.');
  else {
    const room = Math.max(400, ROOM - head.join('\n').length - 80);
    pg = paginateWithin(lines, page, LINES_PAGE, room);
    body.push(...pg.items);
    const suffix = pageSuffix(pg, '');
    if (suffix) body.push(suffix);
  }
  if (lines.some((l) => / 🕘| ✍️/.test(l))) body.push('', `🕘 after ${r.deadline} · ✍️ marked by an admin`);
  const rows = [];
  if (pg) {
    const nav = navRow(pg, (n) => `${CALLBACK_PREFIX}y:${tok}:${dayNo(r.day).toString(36)}:${n}`);
    if (nav.length) rows.push(nav);
  }
  rows.push([{ text: '⬅ Back to days', callback_data: `${CALLBACK_PREFIX}d:${tok}:${Math.floor(r.index / CHIPS_PAGE)}` }]);
  return { text: [...head, ...body].join('\n'), rows };
}

async function showDay(bot, chatId, userId, messageId, token, day, page, retry) {
  const r = await reportService.dayReport({ period: token, day, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid || r.badDay) return showStale(bot, chatId, userId, messageId);
  const { text, rows } = dayView(r, page);
  await draw(bot, chatId, userId, messageId, text, rows);
}

// ---- the calendar (two taps) -------------------------------------------------

/** `who` read back: `a` (the report) or a person's id with the open filter. */
function readWho(who) {
  if (who === 'a') return { all: true };
  const m = /^(\d{1,20})(?:\.([mnlatx]))?$/.exec(String(who || ''));
  return m ? { id: m[1], filter: m[2] || null } : null;
}

async function calendarTitle(w) {
  if (w.all) return '📊 *Attendance Report*';
  let name = '';
  try {
    // The active row of a person who has several — the row the card reads.
    const u = await usersRepo.findByUserId(w.id);
    name = u && u.name;
  } catch (_) { /* the name is only a title */ }
  return `👤 ${esc(name || 'One person')}`;
}

function backTo(w, tok) {
  if (w.all) return `${CALLBACK_PREFIX}p:${tok}`;
  return `${CALLBACK_PREFIX}u:${w.id}:${tok}${w.filter ? `:${w.filter}` : ''}`;
}

async function showGrid(bot, chatId, userId, messageId, who, tok, ym, from) {
  const w = readWho(who);
  const title = await calendarTitle(w);
  const prefix = from ? `${CALLBACK_PREFIX}e:${who}:${tok}:${from}` : `${CALLBACK_PREFIX}s:${who}:${tok}`;
  const back = from ? `${CALLBACK_PREFIX}c:${who}:${tok}` : backTo(w, tok);
  const rows = rangeGridRows(prefix, ym, from, {
    maxDaysBack: reportService.MAX_DAYS_BACK,
    tail: [{ text: '⬅ Back', callback_data: back }, { text: '🏠 Menu', callback_data: 'act:__back__' }],
  });
  const text = from
    ? `${title}\n\nFrom ${dayLabel(from, true)} — to which date? Tap a day.`
    : `${title}\n\nFrom which date? Tap a day.`;
  await draw(bot, chatId, userId, messageId, text, rows);
}

const isYm = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const pageOf = (s) => (s === undefined ? 0 : (PAGE_RE.test(s) ? Number(s) : null));

/** A day as a button carries it (base-36 day number), or null when no calendar holds it. */
function readDay(s) {
  if (!/^[0-9a-z]{1,6}$/.test(String(s || ''))) return null;
  const n = parseInt(s, 36);
  return n <= MAX_DAY_NO ? isoOf(n) : null;
}

// ---- callbacks ----------------------------------------------------------------

async function handleCallback(bot, query) {
  const data = query.data || '';
  if (!data.startsWith(CALLBACK_PREFIX)) return false;
  const chatId = query.message.chat.id;
  const messageId = query.message.message_id;
  const userId = String(query.from.id);
  let acked = false;
  const ack = async (text) => {
    if (acked) return;
    acked = true;
    try { await bot.answerCallbackQuery(query.id, text ? { text } : undefined); } catch (_) { /* best effort */ }
  };
  if (!auth.isAdmin(userId)) { await ack('Admin only.'); return true; }

  const parts = data.slice(CALLBACK_PREFIX.length).split(':');
  const [verb] = parts;
  try {
    // ATT-RPT-1 cards still on phones.
    if (verb === 'tab') {
      await ack();
      const kind = parts[1];
      if (parts.length !== 2 || !['7d', 'week', 'month'].includes(kind)) { await showStale(bot, chatId, userId, messageId); return true; }
      await showReport(bot, chatId, userId, messageId, kind, 0, data);
      return true;
    }
    if (verb === 'p' && (parts.length === 2 || parts.length === 3) && TOK_RE.test(parts[1]) && pageOf(parts[2]) !== null) {
      await ack();
      await showReport(bot, chatId, userId, messageId, parts[1], pageOf(parts[2]), data);
      return true;
    }
    if (verb === 'u' && parts.length >= 3 && parts.length <= 5 && ID_RE.test(parts[1]) && TOK_RE.test(parts[2])
        && (parts[3] === undefined || FILTER_RE.test(parts[3])) && pageOf(parts[4]) !== null) {
      await ack();
      await showPerson(bot, chatId, userId, messageId, parts[1], parts[2], parts[3] || null, pageOf(parts[4]), data);
      return true;
    }
    if (verb === 'd' && (parts.length === 2 || parts.length === 3) && TOK_RE.test(parts[1]) && pageOf(parts[2]) !== null) {
      await ack();
      await showDays(bot, chatId, userId, messageId, parts[1], pageOf(parts[2]), data);
      return true;
    }
    if (verb === 'y' && (parts.length === 3 || parts.length === 4) && TOK_RE.test(parts[1]) && readDay(parts[2]) && pageOf(parts[3]) !== null) {
      await ack();
      await showDay(bot, chatId, userId, messageId, parts[1], readDay(parts[2]), pageOf(parts[3]), data);
      return true;
    }
    if (verb === 'c' && parts.length === 3 && readWho(parts[1]) && TOK_RE.test(parts[2])) {
      await ack();
      await showGrid(bot, chatId, userId, messageId, parts[1], parts[2], lagosISO(0).slice(0, 7), null);
      return true;
    }
    if (verb === 's' && readWho(parts[1]) && TOK_RE.test(parts[2]) && parts.length >= 4) {
      const [, who, tok, op, arg] = parts;
      if (op === 'noop') { await ack(); return true; }
      if (op === 'dm' && isYm(arg)) { await ack(); await showGrid(bot, chatId, userId, messageId, who, tok, arg, null); return true; }
      if (op === 'dd' && isIso(arg)) {
        if (!checkRange(arg, reportService.MAX_DAYS_BACK).ok) { await ack('Pick a day on the calendar.'); return true; }
        await ack();
        await showGrid(bot, chatId, userId, messageId, who, tok, arg.slice(0, 7), arg);
        return true;
      }
    }
    if (verb === 'e' && readWho(parts[1]) && TOK_RE.test(parts[2]) && parts.length >= 5 && isIso(parts[3])) {
      const [, who, tok, from, op, arg] = parts;
      if (op === 'noop') { await ack(); return true; }
      if (op === 'dm' && isYm(arg)) { await ack(); await showGrid(bot, chatId, userId, messageId, who, tok, arg, from); return true; }
      if (op === 'dd' && isIso(arg)) {
        if (arg < from) { await ack(`Pick a day on or after ${dayLabel(from, true)}.`); return true; }
        if (!checkRange(arg, reportService.MAX_DAYS_BACK).ok || !checkRange(from, reportService.MAX_DAYS_BACK).ok) {
          await ack('Pick a day on the calendar.'); return true;
        }
        await ack();
        const key = rangeKey(from, arg);
        const w = readWho(who);
        if (w.all) await showReport(bot, chatId, userId, messageId, key, 0, `${CALLBACK_PREFIX}p:${key}`);
        else await showPerson(bot, chatId, userId, messageId, w.id, key, w.filter, 0, backTo(w, key));
        return true;
      }
    }
    await ack();
    await showStale(bot, chatId, userId, messageId);
    return true;
  } finally {
    await ack();
  }
}

module.exports = {
  start,
  handleCallback,
  CALLBACK_PREFIX,
  _internals: { reportView, personView, daysView, dayView, dayLine, readWho, readDay },
};
