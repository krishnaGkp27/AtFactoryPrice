/**
 * 🗓 Attendance Report (ATT-RPT-1; ATT-RPT-2 09-Dec-2026).
 *
 * Admin-only, read-only, under 📊 Reporting. Owner (09-Dec-2026): "if we want
 * to check the attendance of a person from the starting to the ending date"
 * — "Go with all your recommendations" (spec ATT-RPT-2).
 *
 * Screens (every one edits the tapped message in place):
 *   everyone card  — the period chips 📅 7d · Week · Month · Last month,
 *                    📆 Pick dates, 👤 One person, 🔁 Refresh, ⬅ Back to menu
 *   calendar       — the Sales Report's two taps (utils/dateRange): the start
 *                    day, then the end day (days before the start inert)
 *   people         — eight a page, the house pager
 *   one person     — totals, one line per working day (at most 31 a page), the same
 *                    period chips, 📆 Pick dates, 👥 Change person
 *
 * Callbacks (all `atd_rpt:`; routed by the controller's prefix table). Every
 * button carries the person's id and the period itself (A8), so a card works
 * after a restart with no session, and never opens another person:
 *   tab:<7d|week|month>              (ATT-RPT-1 cards) the everyone card
 *   p:<period>                       the everyone card
 *   l:<page>:<period>                the people list
 *   u:<id>:<period>[:<page>]         one person's card, page of day lines
 *   c:<who>:<period>                 the start-day grid (who = `a` or an id;
 *                                    period = the card to go back to)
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
const { dayLabel, rangeKey, rangeGridRows } = require('../utils/dateRange');
const { paginate, paginateWithin, navRow, pageSuffix } = require('../utils/listPager');
const { fitLines, joinWithin } = require('../utils/textBudget');

const CALLBACK_PREFIX = 'atd_rpt:';
const SESSION_TYPE = 'attendance_report_flow';
const PEOPLE_PAGE = 8;
const DAYS_PAGE = 31;
/** Day lines on the everyone card stop past this many working days (A6). */
const DAILY_MAX = 31;
/** Room a card's text may take (Telegram holds 4,096 characters). */
const ROOM = 4000;

const CHIPS = [['7d', '📅 7d'], ['wk', '📅 Week'], ['mo', '📅 Month'], ['lm', '📅 Last month']];
const ID_RE = /^\d{1,20}$/;
/** A period token as buttons carry it (the service decides whether it is still a period). */
const TOK_RE = /^(7d|wk|mo|lm|week|month|lastmonth|D[0-9a-z]{1,6}\.[0-9a-z]{1,6})$/;

/** A place name longer than this is cut on a line (a day line must stay one line). */
const PLACE_MAX = 60;
const NAME_MAX = 60;

const now = () => new Date(Date.now());
/**
 * Escape a name or a place for legacy Markdown. `]` is left alone: this
 * Markdown cannot escape it and would print the backslash (CART-PEEK).
 */
const esc = (s) => String(s == null ? '' : s).replace(/([_*`[])/g, '\\$1');
const cut = (s, max) => { const t = String(s == null ? '' : s); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

// ---- entry ------------------------------------------------------------------

async function start(bot, chatId, userId, messageId = null) {
  if (!auth.isAdmin(userId)) {
    await bot.sendMessage(chatId, 'Admin only.');
    return;
  }
  sessionStore.set(String(userId), { type: SESSION_TYPE, flowMessageId: messageId || undefined });
  await showEveryone(bot, chatId, String(userId), messageId, '7d', `${CALLBACK_PREFIX}p:7d`);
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

/** `Lagos Office · 08:42 🕘 ✍️` — place and time of a mark, escaped. */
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

function chipRow(token, cbFor) {
  return CHIPS.map(([t, label]) => ({ text: (t === token ? '✅ ' : '') + label, callback_data: cbFor(t) }));
}

/** `Last 7 days · 03 Dec – 09 Dec 2026`, or the picked range alone. */
function periodLine(period) {
  return period.custom ? period.dates : `${period.name} · ${period.dates}`;
}

// ---- the everyone card ------------------------------------------------------

function everyoneText(r) {
  const p = r.period;
  const head = [
    `📊 *Attendance Report*`,
    periodLine(p),
    `${r.workingDates.length} working day${r.workingDates.length === 1 ? '' : 's'} · times are ${r.timezone}`,
  ];

  // Today (A9).
  const todayLines = [];
  let usedIcons = false;
  if (r.today) {
    const t = r.today;
    todayLines.push('');
    if (!t.working) {
      todayLines.push(`📅 Today · ${t.label} · not a working day`);
    } else {
      const total = t.marked.filter((m) => m.kind === 'marked').length + t.pending.length + t.notMarked.length;
      let line = `📅 Today · ${t.label} · marked ${t.marked.filter((m) => m.kind === 'marked').length} of ${total}`;
      if (t.pending.length) line += ` · ${t.pending.length} not marked yet`;
      if (t.notMarked.length) line += ` · ${t.notMarked.length} not marked`;
      todayLines.push(line);
    }
    const names = [];
    const lines = [];
    for (const m of t.marked) {
      if (m.late || m.byAdmin) usedIcons = true;
      lines.push(`  ✅ ${esc(m.name)} · ${markBits(m)}`); names.push(esc(m.name));
    }
    for (const n of t.pending) { lines.push(`  ⏳ ${esc(n)} · not marked yet`); names.push(esc(n)); }
    for (const n of t.notMarked) { lines.push(`  ✖ ${esc(n)} · not marked`); names.push(esc(n)); }
    todayLines.push(...fitLines(lines, names, { budget: 1100, moreBudget: 300 }));
  }

  // The line per day (A6).
  const dayLines = [''];
  if (!r.workingDates.length) {
    dayLines.push('No working day in this period.');
  } else if (r.workingDates.length > DAILY_MAX) {
    dayLines.push(`Day lines left out: ${r.workingDates.length} working days. Open 👤 One person for each day.`);
  } else {
    dayLines.push('*Day by day* (marked of counted)');
    for (const d of r.daily) {
      dayLines.push(`${d.label} · ${d.present} of ${d.expected}${d.pending ? ' so far' : ''}`);
    }
  }

  // The line per person (A1).
  const personHead = ['', '*Per person*'];
  const others = [];
  if (r.others.length) {
    others.push('', `ℹ️ Also marked, not on the list today: ${joinWithin(r.others.map((o) => esc(o.name)), 400)}`);
  }
  const legend = usedIcons ? ['', `🕘 after ${r.deadline} · ✍️ marked by an admin`] : [];
  const fixed = [...head, ...todayLines, ...dayLines, ...personHead, ...others, ...legend].join('\n');

  let personLines;
  if (!r.people.length) {
    personLines = [r.audienceMode === 'list'
      ? 'No one is asked to mark attendance: the Required Users list is empty (Settings ATTENDANCE_AUDIENCE = list).'
      : 'No one is asked to mark attendance: no employee has a department and the Required Users list is empty.'];
  } else {
    const lines = r.people.map((f) => {
      if (f.pct == null) {
        // "yet" only while a day may still count: today before the cutoff.
        const why = f.pending ? 'no working day counted yet' : 'no working day to count';
        return `${rankIcon(null)} ${esc(f.name)} — ${why}${f.countsFrom ? ` · from ${dayLabel(f.countsFrom, false)}` : ''}`;
      }
      let s = `${rankIcon(f.pct)} ${esc(f.name)} — ${f.marked}/${f.working} days (${f.pct}%)`;
      if (f.late) s += ` · ${f.late} after ${r.deadline}`;
      if (f.countsFrom) s += ` · from ${dayLabel(f.countsFrom, false)}`;
      return s;
    });
    const room = Math.max(300, ROOM - fixed.length - 50);
    personLines = fitLines(lines, r.people.map((f) => esc(f.name)), { budget: room - 320, moreBudget: 300 });
  }
  return [...head, ...todayLines, ...dayLines, ...personHead, ...personLines, ...others, ...legend].join('\n');
}

function everyoneKeyboard(period) {
  const tok = period.token;
  return [
    chipRow(period.custom ? null : tok, (t) => `${CALLBACK_PREFIX}p:${t}`),
    [
      { text: '📆 Pick dates', callback_data: `${CALLBACK_PREFIX}c:a:${tok}` },
      { text: '👤 One person', callback_data: `${CALLBACK_PREFIX}l:0:${tok}` },
    ],
    [{ text: '🔁 Refresh', callback_data: `${CALLBACK_PREFIX}p:${tok}` }],
    [{ text: '⬅ Back to menu', callback_data: 'act:__back__' }],
  ];
}

async function showEveryone(bot, chatId, userId, messageId, token, retry) {
  const r = await reportService.buildReport({ period: token, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid) return showStale(bot, chatId, userId, messageId);
  await draw(bot, chatId, userId, messageId, everyoneText(r), everyoneKeyboard(r.period));
}

// ---- the people list --------------------------------------------------------

async function showPeople(bot, chatId, userId, messageId, page, token, retry) {
  const r = await reportService.listPeople({ period: token, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid) return showStale(bot, chatId, userId, messageId);
  const tok = r.period.token;
  const back = [{ text: '⬅ Back to report', callback_data: `${CALLBACK_PREFIX}p:${tok}` }];
  if (!r.people.length) {
    await draw(bot, chatId, userId, messageId,
      `👥 *Choose a person*\n${periodLine(r.period)}\n\nNo one is asked to mark attendance, and nobody marked in this period.`,
      [back]);
    return;
  }
  const pg = paginate(r.people, page, PEOPLE_PAGE);
  const lines = [
    '👥 *Choose a person*',
    periodLine(r.period),
    `${pg.total} ${pg.total === 1 ? 'person' : 'people'}${pageSuffix(pg)}`,
  ];
  if (r.people.some((p) => !p.onList)) lines.push('🚪 = marked in this period, not on the list today');
  const chips = pg.items.map((p) => ({
    text: `${p.onList ? '👤' : '🚪'} ${String(p.name).slice(0, 40)}`,
    callback_data: `${CALLBACK_PREFIX}u:${p.id}:${tok}`,
  }));
  const rows = [];
  for (let i = 0; i < chips.length; i += 2) rows.push(chips.slice(i, i + 2));
  const nav = navRow(pg, (n) => `${CALLBACK_PREFIX}l:${n}:${tok}`);
  if (nav.length) rows.push(nav);
  rows.push(back);
  await draw(bot, chatId, userId, messageId, lines.join('\n'), rows);
}

// ---- one person -------------------------------------------------------------

function dayLine(d) {
  const label = `${reportLabel(d.date)}`;
  if (d.kind === 'not_marked') return `${label} · not marked`;
  if (d.kind === 'pending') return `${label} · not marked yet`;
  const bits = markBits(d);
  const s = bits ? `${label} · ${bits}` : `${label} · marked`;
  return d.kind === 'extra' ? `${s} · day off` : s;
}

function reportLabel(iso) {
  return reportService._internals.shortLabel(iso);
}

function personText(period, f, page) {
  const head = [`👤 ${esc(cut(f.name, NAME_MAX))} · ${periodLine(period)}`];
  if (!f.onList) head.push('ℹ️ Not on the attendance list today.');
  if (f.countsFrom) {
    head.push(f.countsFromKind === 'mark'
      ? `ℹ️ Counted from ${dayLabel(f.countsFrom, true)}, their first mark.`
      : `ℹ️ Counted from ${dayLabel(f.countsFrom, true)}, the day they were added.`);
  }
  if (f.working) {
    head.push(`✅ Marked ${f.marked} of ${f.working} working day${f.working === 1 ? '' : 's'} (${f.pct}%)`);
    head.push(`⏳ Not marked ${f.notMarked}`);
    if (f.late) head.push(`🕘 After ${f.deadline}: ${f.late}`);
    if (f.byAdmin) head.push(`✍️ Marked by an admin: ${f.byAdmin}`);
    if (f.noTime) head.push(`❔ Time not recorded: ${f.noTime} (not counted as after ${f.deadline})`);
  } else {
    head.push('No working day to count in this period.');
  }
  if (f.extra) head.push(`➕ Marked on a day off: ${f.extra} (outside the totals)`);
  if (f.pending) head.push('⏳ Today is not marked yet (outside the totals).');

  // A6 — 31 day lines a page, and fewer when the lines are long: a page ends
  // where the message would run out of room, and the rest opens the next
  // page. No day is left off every page.
  const room = Math.max(400, ROOM - head.join('\n').length - 80);
  const pg = paginateWithin(f.days.map(dayLine), page, DAYS_PAGE, room - 200);
  const body = [''];
  if (!f.days.length) body.push('No day to list.');
  else {
    body.push(...pg.items);
    const suffix = pageSuffix(pg, '');
    if (suffix) body.push(suffix);
  }
  return { text: [...head, ...body].join('\n'), pg };
}

function personKeyboard(period, f, pg) {
  const tok = period.token;
  const rows = [];
  const nav = navRow(pg, (n) => `${CALLBACK_PREFIX}u:${f.id}:${tok}:${n}`);
  if (nav.length) rows.push(nav);
  rows.push(chipRow(period.custom ? null : tok, (t) => `${CALLBACK_PREFIX}u:${f.id}:${t}`));
  rows.push([
    { text: '📆 Pick dates', callback_data: `${CALLBACK_PREFIX}c:${f.id}:${tok}` },
    { text: '👥 Change person', callback_data: `${CALLBACK_PREFIX}l:0:${tok}` },
  ]);
  rows.push([{ text: '🔁 Refresh', callback_data: `${CALLBACK_PREFIX}u:${f.id}:${tok}:${pg.page}` }]);
  rows.push([{ text: '⬅ Back to report', callback_data: `${CALLBACK_PREFIX}p:${tok}` }]);
  return rows;
}

async function showPerson(bot, chatId, userId, messageId, id, token, page, retry) {
  const r = await reportService.personReport({ id, period: token, now: now() });
  if (!r.ok) return showProblem(bot, chatId, userId, messageId, r, retry);
  if (r.invalid) return showStale(bot, chatId, userId, messageId);
  if (r.unknown) return showStale(bot, chatId, userId, messageId, 'No one with this id is on the Users sheet or the Attendance sheet.');
  const { text, pg } = personText(r.period, r.figures, page);
  await draw(bot, chatId, userId, messageId, text, personKeyboard(r.period, r.figures, pg));
}

// ---- the calendar (two taps) -------------------------------------------------

async function calendarTitle(who) {
  if (who === 'a') return '📊 *Attendance Report*';
  let name = '';
  try {
    // The active row of a person who has several — the row the card reads.
    const u = await usersRepo.findByUserId(who);
    name = u && u.name;
  } catch (_) { /* the name is only a title */ }
  return `👤 ${esc(name || 'One person')}`;
}

function backTo(who, tok) {
  return who === 'a' ? `${CALLBACK_PREFIX}p:${tok}` : `${CALLBACK_PREFIX}u:${who}:${tok}`;
}

async function showGrid(bot, chatId, userId, messageId, who, tok, ym, from) {
  const title = await calendarTitle(who);
  const prefix = from ? `${CALLBACK_PREFIX}e:${who}:${tok}:${from}` : `${CALLBACK_PREFIX}s:${who}:${tok}`;
  const back = from ? `${CALLBACK_PREFIX}c:${who}:${tok}` : backTo(who, tok);
  const rows = rangeGridRows(prefix, ym, from, {
    maxDaysBack: reportService.MAX_DAYS_BACK,
    tail: [{ text: '⬅ Back', callback_data: back }, { text: '🏠 Menu', callback_data: 'act:__back__' }],
  });
  const text = from
    ? `${title}\n\nFrom ${dayLabel(from, true)} — to which date? Tap a day.`
    : `${title}\n\nFrom which date? Tap a day.`;
  await draw(bot, chatId, userId, messageId, text, rows);
}

const isWho = (w) => w === 'a' || ID_RE.test(w);
const isYm = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);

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
      if (!['7d', 'week', 'month'].includes(kind)) { await showStale(bot, chatId, userId, messageId); return true; }
      await showEveryone(bot, chatId, userId, messageId, kind, data);
      return true;
    }
    if (verb === 'p' && parts.length === 2 && TOK_RE.test(parts[1])) {
      await ack();
      await showEveryone(bot, chatId, userId, messageId, parts[1], data);
      return true;
    }
    if (verb === 'l' && parts.length === 3 && TOK_RE.test(parts[2])) {
      await ack();
      await showPeople(bot, chatId, userId, messageId, Number(parts[1]) || 0, parts[2], data);
      return true;
    }
    if (verb === 'u' && (parts.length === 3 || parts.length === 4) && ID_RE.test(parts[1]) && TOK_RE.test(parts[2])) {
      await ack();
      await showPerson(bot, chatId, userId, messageId, parts[1], parts[2], Number(parts[3]) || 0, data);
      return true;
    }
    if (verb === 'c' && parts.length === 3 && isWho(parts[1]) && TOK_RE.test(parts[2])) {
      await ack();
      await showGrid(bot, chatId, userId, messageId, parts[1], parts[2], lagosISO(0).slice(0, 7), null);
      return true;
    }
    if (verb === 's' && isWho(parts[1]) && TOK_RE.test(parts[2]) && parts.length >= 4) {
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
    if (verb === 'e' && isWho(parts[1]) && TOK_RE.test(parts[2]) && parts.length >= 5 && isIso(parts[3])) {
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
        if (who === 'a') await showEveryone(bot, chatId, userId, messageId, key, `${CALLBACK_PREFIX}p:${key}`);
        else await showPerson(bot, chatId, userId, messageId, who, key, 0, `${CALLBACK_PREFIX}u:${who}:${key}`);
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
  _internals: { everyoneText, personText, dayLine },
};
