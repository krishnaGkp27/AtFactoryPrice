'use strict';

/**
 * ATT-RPT-2 (09-Dec-2026) — the attendance figures: one pure function for
 * one person over a period (A1), the periods, who is counted (R3, A4) and a
 * sheet that cannot be read (A5).
 *
 * The clock is passed in: no assertion depends on today's real date.
 * Calendar used: 2026-12-01 is a Tuesday, 2026-12-06 a Sunday, 2026-12-09 a
 * Wednesday. Lagos is UTC+1 all year.
 */

process.env.ADMIN_IDS = '777';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const attendanceRepository = require(path.join(SRC, 'repositories/attendanceRepository'));
const service = require(path.join(SRC, 'services/attendanceReportService'));

const CFG = { timezone: 'Africa/Lagos', workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], deadlineTime: '09:30', cutoffTime: '23:30' };
const at = (iso) => new Date(iso);
/** A mark: Lagos day + Lagos HH:MM. */
const mark = (id, date, hhmm, via = 'self', location = 'Store One') => {
  const [h, m] = hhmm.split(':').map(Number);
  const logged = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h - 1, m)).toISOString();
  return { date, telegram_id: id, employee_name: '', status: 'present', location, logged_at: logged, logged_via: via };
};
const PERSON = { id: '501', name: 'EXAMPLE PERSON', createdAt: '', onList: true };
const fig = (rows, from, to, nowIso, person = PERSON, cfg = CFG) => service.personFigures({ person, rows, cfg, from, to, now: at(nowIso) });

test('marks on some working days of a custom range: present, not marked, after the deadline, by an admin', () => {
  const rows = [
    mark('501', '2026-12-01', '08:42'),
    mark('501', '2026-12-02', '09:51'),          // after 09:30
    mark('501', '2026-12-04', '09:00', 'admin'), // by an admin
    mark('501', '2026-12-05', '09:30'),          // exactly the deadline: on time
    mark('999', '2026-12-03', '08:00'),          // someone else
  ];
  const f = fig(rows, '2026-12-01', '2026-12-05', '2026-12-09T11:00:00Z');
  assert.equal(f.working, 5);
  assert.equal(f.marked, 4);
  assert.equal(f.notMarked, 1);
  assert.equal(f.late, 1);
  assert.equal(f.byAdmin, 1);
  assert.equal(f.pct, 80);
  assert.deepEqual(f.days.map((d) => `${d.date}:${d.kind}`), [
    '2026-12-01:marked', '2026-12-02:marked', '2026-12-03:not_marked', '2026-12-04:marked', '2026-12-05:marked',
  ]);
  assert.equal(f.days[0].time, '08:42', 'Lagos time');
  assert.equal(f.days[1].late, true);
  assert.equal(f.days[3].byAdmin, true);
  assert.equal(f.days[4].late, false);
  assert.equal(f.today, null, 'today is outside the period');
});

test('a late mark made by an admin counts under both (A7); a second row the same day counts once', () => {
  const rows = [mark('501', '2026-12-02', '10:15', 'admin'), mark('501', '2026-12-02', '11:00')];
  const f = fig(rows, '2026-12-02', '2026-12-02', '2026-12-09T11:00:00Z');
  assert.deepEqual([f.working, f.marked, f.late, f.byAdmin], [1, 1, 1, 1]);
  assert.equal(f.days[0].time, '10:15', 'the earliest mark of the day');
});

test('a non-working day: listed as a day off when marked, outside the totals; not listed when not marked', () => {
  const marked = fig([mark('501', '2026-12-06', '10:00')], '2026-12-05', '2026-12-07', '2026-12-09T11:00:00Z');
  assert.equal(marked.working, 2, 'Sat + Mon');
  assert.equal(marked.extra, 1);
  assert.equal(marked.marked, 0);
  assert.deepEqual(marked.days.map((d) => `${d.date}:${d.kind}`), ['2026-12-05:not_marked', '2026-12-06:extra', '2026-12-07:not_marked']);
  const blank = fig([], '2026-12-05', '2026-12-07', '2026-12-09T11:00:00Z');
  assert.deepEqual(blank.days.map((d) => d.date), ['2026-12-05', '2026-12-07'], 'the Sunday is not listed');
  assert.equal(blank.extra, 0);
});

test('today before the cutoff: not marked yet and outside the totals; marked counts; after the cutoff it counts as not marked (A2)', () => {
  const morning = '2026-12-09T09:00:00Z'; // 10:00 Lagos
  const before = fig([], '2026-12-08', '2026-12-09', morning);
  assert.equal(before.today, 'pending');
  assert.equal(before.working, 1, 'only Tuesday counts');
  assert.equal(before.pending, 1);
  assert.equal(before.days[1].kind, 'pending');

  const markedToday = fig([mark('501', '2026-12-09', '08:10')], '2026-12-08', '2026-12-09', morning);
  assert.equal(markedToday.today, 'marked');
  assert.deepEqual([markedToday.working, markedToday.marked], [2, 1]);

  const late = '2026-12-09T22:45:00Z'; // 23:45 Lagos, past the 23:30 cutoff
  const after = fig([], '2026-12-08', '2026-12-09', late);
  assert.equal(after.today, 'not_marked');
  assert.deepEqual([after.working, after.notMarked, after.pending], [2, 2, 0]);

  const markedLate = fig([mark('501', '2026-12-09', '08:10')], '2026-12-08', '2026-12-09', late);
  assert.equal(markedLate.today, 'marked');
});

test('a person added in the middle of the range counts from that day (A3); an earlier mark moves it back', () => {
  const added = { ...PERSON, createdAt: '2026-12-03T10:00:00.000Z' };
  const f = fig([], '2026-12-01', '2026-12-05', '2026-12-09T11:00:00Z', added);
  assert.equal(f.countsFrom, '2026-12-03');
  assert.equal(f.working, 3);
  assert.deepEqual(f.days.map((d) => d.date), ['2026-12-03', '2026-12-04', '2026-12-05']);

  assert.equal(f.countsFromKind, 'added');

  const earlier = fig([mark('501', '2026-12-02', '08:00')], '2026-12-01', '2026-12-05', '2026-12-09T11:00:00Z', added);
  assert.equal(earlier.countsFrom, '2026-12-02');
  assert.equal(earlier.countsFromKind, 'mark', 'the card must not call a first mark the day they were added');
  assert.deepEqual([earlier.working, earlier.marked], [4, 1]);

  const before = fig([], '2026-12-01', '2026-12-05', '2026-12-09T11:00:00Z', { ...PERSON, createdAt: '2026-11-01' });
  assert.equal(before.countsFrom, null, 'added before the range: the whole period counts');
  const unreadable = fig([], '2026-12-01', '2026-12-05', '2026-12-09T11:00:00Z', { ...PERSON, createdAt: 'not a date' });
  assert.equal(unreadable.countsFrom, null);
  assert.equal(unreadable.working, 5, 'no readable date: the whole period counts');
});

test('a mark whose time cannot be read is a mark, is not called late, and is flagged', () => {
  const blank = { ...mark('501', '2026-12-08', '08:00'), logged_at: '' };
  const f = fig([blank], '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z');
  assert.deepEqual([f.marked, f.late, f.noTime], [1, 0, 1]);
  assert.equal(f.days[0].time, '');
  assert.equal(f.days[0].timeUnknown, true);

  const text = { ...mark('501', '2026-12-08', '08:00'), logged_at: 'half past eight' };
  assert.equal(fig([text], '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z').noTime, 1);

  const read = fig([mark('501', '2026-12-08', '08:00')], '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z');
  assert.deepEqual([read.noTime, read.days[0].timeUnknown], [0, false]);

  // A cell with a day and no time is not midnight: it has no time to print.
  const dayOnly = { ...mark('501', '2026-12-08', '08:00'), logged_at: '2026-12-08' };
  const d = fig([dayOnly], '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z');
  assert.deepEqual([d.marked, d.noTime, d.days[0].time, d.days[0].timeUnknown], [1, 1, '', true]);
});

test('two rows on one day: a row with no readable time never hides the other row, in either order', () => {
  const late = mark('501', '2026-12-08', '11:00');
  const blank = { ...mark('501', '2026-12-08', '08:00'), logged_at: '' };
  for (const rows of [[late, blank], [blank, late]]) {
    const f = fig(rows, '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z');
    assert.deepEqual([f.marked, f.late, f.noTime], [1, 1, 0]);
    assert.equal(f.days[0].time, '11:00');
  }
  // A day-only cell beside a late mark: the late mark and its time stay.
  const dayOnly = { ...mark('501', '2026-12-08', '08:00'), logged_at: '2026-12-08' };
  const tenOhFive = { ...mark('501', '2026-12-08', '10:05'), logged_at: '2026-12-08T09:05:00Z' };
  for (const rows of [[dayOnly, tenOhFive], [tenOhFive, dayOnly]]) {
    const f = fig(rows, '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z');
    assert.deepEqual([f.late, f.noTime, f.days[0].time], [1, 0, '10:05']);
  }
  // Two readable rows: the earlier INSTANT wins, however the cells are written.
  const a = { ...mark('501', '2026-12-08', '09:00'), logged_at: '2026-12-08T09:00:00+01:00' }; // 08:00Z
  const b = { ...mark('501', '2026-12-08', '09:30'), logged_at: '2026-12-08T08:30:00Z' };
  for (const rows of [[a, b], [b, a]]) {
    assert.equal(fig(rows, '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z').days[0].time, '09:00');
  }
});

test('the deadline and the cutoff are read as a whole time cell, 24-hour or with AM / PM', () => {
  const n = service._internals.normHm;
  const table = {
    '9:30': '09:30', '09:30': '09:30', '09:30:00': '09:30', '21:30': '21:30',
    '9:30 PM': '21:30', '9:30:00 pm': '21:30', '11:30 p.m.': '23:30', '12:15 AM': '00:15', '12:15 PM': '12:15',
    '0930': 'DEF', '9.30': 'DEF', '25:00': 'DEF', '9:75': 'DEF', '13:00 PM': 'DEF', '9:30 or so': 'DEF', '': 'DEF',
  };
  for (const [cell, want] of Object.entries(table)) assert.equal(n(cell, 'DEF'), want, JSON.stringify(cell));
  // A cutoff typed as 11:30 PM is 23:30: today at noon is still "not marked yet".
  const cfg = { ...CFG, cutoffTime: '11:30 PM' };
  const f = fig([], '2026-12-09', '2026-12-09', '2026-12-09T11:00:00Z', PERSON, cfg);
  assert.deepEqual([f.pending, f.notMarked, f.today], [1, 0, 'pending']);
  // A deadline typed as 1:00 PM: a mark at 10:00 is not late.
  const late = fig([mark('501', '2026-12-08', '10:00')], '2026-12-08', '2026-12-08', '2026-12-09T11:00:00Z', PERSON, { ...CFG, deadlineTime: '1:00 PM' });
  assert.deepEqual([late.late, late.deadline], [0, '13:00']);
});

test('a person with several Users rows is read from the active row, wherever it sits', () => {
  const pick = service._internals.rowsById;
  const old = { user_id: '501', name: 'OLD ROW', status: 'inactive', created_at: '2026-01-01' };
  const cur = { user_id: '501', name: 'CURRENT ROW', status: 'Active', created_at: '2026-12-03' };
  assert.equal(pick([old, cur]).get('501').name, 'CURRENT ROW');
  assert.equal(pick([cur, old]).get('501').name, 'CURRENT ROW');
  const gone = { user_id: '502', name: 'LAST ROW', status: 'inactive' };
  assert.equal(pick([{ user_id: '502', name: 'FIRST ROW', status: 'inactive' }, gone]).get('502').name, 'LAST ROW', 'no active row: the last one');
  assert.equal(pick([{ name: 'NO ID' }, null]).size, 0);
});

test('a range key no calendar holds is not a period (a made-up button draws nothing wrong)', () => {
  const dateRange = require(path.join(SRC, 'utils/dateRange'));
  assert.equal(dateRange.parseRangeKey('Dzzzzzz.zzzzzz'), null);
  assert.equal(dateRange.parseRangeKey('D1.zzzzzz'), null);
  assert.deepEqual(dateRange.parseKey('Dzzzzzz.1'), { days: 30 }, 'the Sales Report falls back to its 30 days');
  assert.equal(service.resolvePeriod('Dzzzzzz.zzzzzz', '2026-12-09'), null);
  const key = dateRange.rangeKey('2026-11-12', '2026-12-03');
  assert.deepEqual(dateRange.parseRangeKey(key), { from: '2026-11-12', to: '2026-12-03' });
});

test('the range of one day, and a range with no working day', () => {
  const one = fig([mark('501', '2026-12-03', '08:00')], '2026-12-03', '2026-12-03', '2026-12-09T11:00:00Z');
  assert.deepEqual([one.working, one.marked, one.pct], [1, 1, 100]);
  const sunday = fig([], '2026-12-06', '2026-12-06', '2026-12-09T11:00:00Z');
  assert.deepEqual([sunday.working, sunday.pct, sunday.days.length], [0, null, 0]);
});

test('periods: the four chips, a picked range, last month across a year end', () => {
  assert.deepEqual(service.resolvePeriod('7d', '2026-12-09'), { token: '7d', from: '2026-12-03', to: '2026-12-09', name: 'Last 7 days', dates: '03 Dec – 09 Dec 2026', custom: false });
  const wk = service.resolvePeriod('wk', '2026-12-09');
  assert.deepEqual([wk.from, wk.to, wk.name], ['2026-12-07', '2026-12-09', 'This week']);
  assert.equal(service.resolvePeriod('wk', '2026-12-13').from, '2026-12-07', 'a Sunday belongs to the week that began on Monday');
  assert.equal(service.resolvePeriod('week', '2026-12-09').token, 'wk', 'the ATT-RPT-1 name still works');
  const mo = service.resolvePeriod('mo', '2026-12-09');
  assert.deepEqual([mo.from, mo.to], ['2026-12-01', '2026-12-09']);
  const lm = service.resolvePeriod('lm', '2027-01-04');
  assert.deepEqual([lm.from, lm.to, lm.dates], ['2026-12-01', '2026-12-31', '01 Dec – 31 Dec 2026']);
  assert.deepEqual([service.resolvePeriod('7d', '2027-01-02').from], ['2026-12-27']);

  const { rangeKey } = require(path.join(SRC, 'utils/dateRange'));
  const custom = service.resolvePeriod(rangeKey('2026-11-12', '2026-12-03'), '2026-12-09');
  assert.deepEqual([custom.from, custom.to, custom.name, custom.custom], ['2026-11-12', '2026-12-03', '12 Nov – 03 Dec 2026', true]);
  assert.equal(service.resolvePeriod(rangeKey('2026-12-03', '2026-12-01'), '2026-12-09'), null, 'reversed');
  assert.equal(service.resolvePeriod(rangeKey('2026-12-03', '2026-12-10'), '2026-12-09'), null, 'in the future');
  assert.equal(service.resolvePeriod(rangeKey('2024-01-01', '2024-01-05'), '2026-12-09'), null, 'further back than a year');
  assert.equal(service.resolvePeriod('nonsense', '2026-12-09'), null);
});

// ---- the reads ---------------------------------------------------------------

let settings = {};
let users = [];
let rows = [];
let failAttendance = false;
let failSettings = false;
settingsRepository.getAllStrict = async () => { if (failSettings) throw new Error('quota'); return { ...settings }; };
settingsRepository.getAll = async () => ({ ...settings });
usersRepository.getAll = async () => users;
attendanceRepository.getAllStrict = async () => { if (failAttendance) throw new Error('quota'); return rows; };
const NOW = at('2026-12-09T11:00:00Z');

test.beforeEach(() => {
  settings = { ATTENDANCE_REQUIRED_USERS: '501' };
  users = [
    { user_id: '501', name: 'EXAMPLE PERSON', role: 'employee', status: 'active', departments: [] },
    { user_id: '502', name: 'SECOND PERSON', role: 'employee', status: 'active', departments: ['Sales'] },
    { user_id: '503', name: 'LEFT PERSON', role: 'employee', status: 'inactive', departments: ['Sales'] },
    { user_id: '777', name: 'ADMIN ONE', role: 'admin', status: 'active', departments: ['Sales'] },
  ];
  rows = [];
  failAttendance = false;
  failSettings = false;
});

test('R3 — the audience is counted, not the Required list alone: a department member who is not on the list', async () => {
  rows = [mark('502', '2026-12-08', '08:30'), mark('501', '2026-12-08', '09:45')];
  const r = await service.buildReport({ period: '7d', now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.people.map((p) => p.id).sort(), ['501', '502'], 'the list member AND the department member; never the admin, never the inactive row');
  const second = r.people.find((p) => p.id === '502');
  assert.equal(second.marked, 1);
  assert.equal(r.people.find((p) => p.id === '501').late, 1);
  assert.equal(r.today.date, '2026-12-09');
  assert.deepEqual(r.today.pending.sort(), ['EXAMPLE PERSON', 'SECOND PERSON'], 'before the cutoff');
  const tue = r.daily.find((d) => d.date === '2026-12-08');
  assert.deepEqual([tue.present, tue.expected], [2, 2]);

  settings = { ATTENDANCE_REQUIRED_USERS: '501', ATTENDANCE_AUDIENCE: 'list' };
  const listOnly = await service.buildReport({ period: '7d', now: NOW });
  assert.deepEqual(listOnly.people.map((p) => p.id), ['501'], 'list mode keeps the list');
  assert.deepEqual(listOnly.others.map((o) => o.name), ['SECOND PERSON'], 'a marker outside the audience is named apart');
});

test('the report card names why nobody is counted, by the audience setting; and never says "yet" of a closed period', async () => {
  const flow = require(path.join(SRC, 'flows/attendanceReportFlow'));
  const dateRange = require(path.join(SRC, 'utils/dateRange'));
  const view = (r) => flow._internals.reportView(r, 0);
  const labels = (v) => v.rows.flat().map((b) => b.text);

  settings = { ATTENDANCE_AUDIENCE: 'list', ATTENDANCE_REQUIRED_USERS: '' };
  const list = await service.buildReport({ period: '7d', now: NOW });
  assert.deepEqual([list.audienceMode, list.people.length], ['list', 0], 'department members are not asked to mark in list mode');
  const listText = view(list).text;
  // The key's underscore is escaped: left bare, Telegram's Markdown refuses the card.
  assert.ok(listText.includes('No one is asked to mark attendance: the Required Users list is empty (Settings ATTENDANCE\\_AUDIENCE = list).'), listText);
  assert.ok(!/no employee has a department/.test(listText), 'SECOND PERSON has a department');
  assert.ok(!/Tap a person/.test(listText));

  settings = {};
  users = users.map((u) => ({ ...u, departments: [] }));
  const dept = await service.buildReport({ period: '7d', now: NOW });
  assert.equal(dept.audienceMode, 'departments');
  assert.match(view(dept).text, /No one is asked to mark attendance: no employee has a department and the Required Users list is empty\./);

  // A past Sunday: a closed period with no working day.
  settings = { ATTENDANCE_REQUIRED_USERS: '501' };
  const sunday = await service.buildReport({ period: dateRange.rangeKey('2026-12-06', '2026-12-06'), now: NOW });
  const sundayView = view(sunday);
  assert.match(sundayView.text, /^📊 \*Attendance Report\*\n06 Dec – 06 Dec 2026\n0 working days · 1 person\n\nTap a person\.$/);
  assert.ok(labels(sundayView).includes('⚪ EXAMPLE PERSON · —'), 'no working day counted: the chip says so');
  assert.ok(!/yet/.test(sundayView.text), 'nothing is still to come in a closed period');

  // Today alone, before the cutoff: the one Today line, no names.
  const today = await service.buildReport({ period: dateRange.rangeKey('2026-12-09', '2026-12-09'), now: NOW });
  const todayView = view(today);
  assert.match(todayView.text, /\n📅 Today · Wed 09 Dec · marked 0 of 1 · 1 not marked yet\n/);
  assert.ok(!/EXAMPLE PERSON/.test(todayView.text), 'no name in the text');
  assert.ok(labels(todayView).includes('⚪ EXAMPLE PERSON · —'));
});

test('A9 — the Today block is not printed for a period that does not include today', async () => {
  const r = await service.buildReport({ period: 'lm', now: NOW });
  assert.equal(r.today, null);
  assert.deepEqual([r.period.from, r.period.to], ['2026-11-01', '2026-11-30']);
});

test('A4 — a person who left but has marks is listed after the audience and has a card', async () => {
  rows = [mark('503', '2026-12-02', '08:00'), mark('503', '2026-12-03', '08:00')];
  const list = await service.listPeople({ period: 'mo', now: NOW });
  assert.deepEqual(list.people.map((p) => `${p.name}:${p.onList}`), ['EXAMPLE PERSON:true', 'SECOND PERSON:true', 'LEFT PERSON:false']);
  const lm = await service.listPeople({ period: 'lm', now: NOW });
  assert.ok(!lm.people.some((p) => p.id === '503'), 'no mark in last month: not listed');

  const card = await service.personReport({ id: '503', period: 'mo', now: NOW });
  assert.equal(card.figures.onList, false);
  assert.equal(card.figures.name, 'LEFT PERSON');
  assert.equal(card.figures.marked, 2);

  const unknown = await service.personReport({ id: '123456', period: 'mo', now: NOW });
  assert.equal(unknown.unknown, true, 'an id that is nowhere is never shown as someone');
});

test('A5 — an unreadable sheet is never zeros', async () => {
  failAttendance = true;
  assert.deepEqual(await service.buildReport({ period: '7d', now: NOW }), { ok: false, what: 'Attendance sheet' });
  assert.deepEqual(await service.personReport({ id: '501', period: '7d', now: NOW }), { ok: false, what: 'Attendance sheet' });
  assert.deepEqual(await service.listPeople({ period: '7d', now: NOW }), { ok: false, what: 'Attendance sheet' });
  failAttendance = false;
  failSettings = true;
  assert.deepEqual(await service.buildReport({ period: '7d', now: NOW }), { ok: false, what: 'settings' });
  failSettings = false;
  usersRepository.getAll = async () => { throw new Error('quota'); };
  try {
    assert.deepEqual(await service.buildReport({ period: '7d', now: NOW }), { ok: false, what: 'Users sheet' });
  } finally {
    usersRepository.getAll = async () => users;
  }
});

test('the strict reader throws where getAll answers []', async () => {
  const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
  const orig = sheets.readRange;
  const realStrict = require(path.join(SRC, 'repositories/attendanceRepository'));
  delete require.cache[require.resolve(path.join(SRC, 'repositories/attendanceRepository'))];
  const fresh = require(path.join(SRC, 'repositories/attendanceRepository'));
  sheets.readRange = async () => { throw new Error('quota'); };
  try {
    assert.deepEqual(await fresh.getAll(), [], 'the older reader is unchanged');
    await assert.rejects(() => fresh.getAllStrict(), /quota/);
  } finally {
    sheets.readRange = orig;
    require.cache[require.resolve(path.join(SRC, 'repositories/attendanceRepository'))].exports = realStrict;
  }
});

// ---- R7 (10-Dec-2026): the filters of a person's card and one day ----------

test('filterDays / filterCounts: each filter lists its own days, and its count is the figure of the same name', () => {
  const rows = [
    mark('501', '2026-12-01', '08:42'),
    mark('501', '2026-12-02', '09:51'),
    mark('501', '2026-12-04', '10:00', 'admin', 'Store Two'),
    { date: '2026-12-05', telegram_id: '501', status: 'present', location: 'Store One', logged_at: '', logged_via: 'admin' },
    mark('501', '2026-12-06', '08:00'), // a Sunday: a day off
  ];
  const f = fig(rows, '2026-12-01', '2026-12-09', '2026-12-09T10:00:00Z');
  const c = service.filterCounts(f);
  assert.deepEqual(c, { m: 4, n: 3, l: 2, a: 2, t: 1, x: 9 });
  assert.deepEqual([c.m, c.n, c.l, c.a, c.t], [f.marked, f.notMarked, f.late, f.byAdmin, f.noTime]);
  const dates = (k) => service.filterDays(f, k).map((d) => d.date.slice(8));
  assert.deepEqual(dates('m'), ['01', '02', '04', '05']);
  assert.deepEqual(dates('n'), ['03', '07', '08']);
  assert.deepEqual(dates('l'), ['02', '04']);
  assert.deepEqual(dates('a'), ['04', '05']);
  assert.deepEqual(dates('t'), ['05']);
  assert.deepEqual(dates('x'), ['01', '02', '03', '04', '05', '06', '07', '08', '09'], 'every day the card lists, in date order: today pending and the day off too');
  assert.deepEqual(service.filterDays(f, 'x').map((d) => d.kind), ['marked', 'marked', 'not_marked', 'marked', 'marked', 'extra', 'not_marked', 'not_marked', 'pending']);
  assert.equal(service.filterDays(f, 'z'), null, 'a key that is not a filter');
  assert.deepEqual(service.FILTER_KEYS, ['m', 'n', 'l', 'a', 't', 'x']);
});

test('the person card: closed, a filter open in place, the tick, zero-count chips not drawn, the filter kept on the period chips', async () => {
  const flow = require(path.join(SRC, 'flows/attendanceReportFlow'));
  rows = [mark('501', '2026-12-01', '08:42'), mark('501', '2026-12-02', '09:51')];
  const r = await service.personReport({ id: '501', period: 'mo', now: NOW });
  const closed = flow._internals.personView(r.period, r.figures, null, 0);
  assert.match(closed.text, /^👤 EXAMPLE PERSON · This month · 01 Dec – 09 Dec 2026\n✅ Marked 2 of 7 working days \(29%\)\n⏳ Today is not marked yet \(outside the totals\)\.\n\nTap a filter to see its days\.$/);
  assert.deepEqual(closed.rows.map((row) => row.map((b) => b.text)), [
    ['✅ Marked · 2', '⏳ Not marked · 5'],
    ['🕘 After 09:30 · 1'],
    ['📋 All days · 8'],
    ['📅 7d', '📅 Week', '✅ 📅 Month', '📅 Last month'],
    ['📆 Pick dates', '⬅ Back to report'],
  ]);
  const open = flow._internals.personView(r.period, r.figures, 'n', 0);
  assert.match(open.text, /\n\n⏳ Not marked · 5 days\nThu 03 Dec\nFri 04 Dec\nSat 05 Dec\nMon 07 Dec\nTue 08 Dec$/);
  const chips = open.rows.flat();
  assert.equal(chips.find((b) => b.text === '⏳ Not marked · 5 ✓').callback_data, 'atd_rpt:u:501:mo', 'the open chip closes');
  assert.equal(chips.find((b) => b.text === '✅ Marked · 2').callback_data, 'atd_rpt:u:501:mo:m', 'another chip switches');
  assert.equal(chips.find((b) => b.text === '📅 Week').callback_data, 'atd_rpt:u:501:wk:n', 'the period chip keeps the filter');
  assert.equal(chips.find((b) => b.text === '📆 Pick dates').callback_data, 'atd_rpt:c:501.n:mo');
  const zero = flow._internals.personView(r.period, r.figures, 'a', 0);
  assert.match(zero.text, /Tap a filter to see its days\.$/, 'a filter with no day opens the card closed');
});

test('dayReport: one working day built from each person\'s figures; the chip and the card agree; a bad day is refused', async () => {
  settings = { ATTENDANCE_REQUIRED_USERS: '501' };
  rows = [
    mark('502', '2026-12-08', '09:45'),
    mark('501', '2026-12-08', '08:30', 'admin', 'Store Two'),
    mark('503', '2026-12-08', '07:00'),
  ];
  const r = await service.buildReport({ period: '7d', now: NOW });
  const chip = r.daily.find((d) => d.date === '2026-12-08');
  const d = await service.dayReport({ period: '7d', day: '2026-12-08', now: NOW });
  assert.equal(d.ok, true);
  assert.equal(d.label, 'Tue 08 Dec 2026');
  assert.deepEqual([d.marked.length, d.counted], [chip.present, chip.expected]);
  assert.deepEqual(d.marked.map((m) => `${m.name} ${m.time}`), ['EXAMPLE PERSON 08:30', 'SECOND PERSON 09:45'], 'by time');
  assert.equal(d.marked[0].byAdmin, true);
  assert.deepEqual(d.others.map((m) => m.name), ['LEFT PERSON'], 'a marker not on the list today is listed apart');
  assert.equal(d.index, r.workingDates.indexOf('2026-12-08'));

  const td = await service.dayReport({ period: '7d', day: '2026-12-09', now: NOW });
  assert.deepEqual([td.marked.length, td.pending.length, td.notMarked.length], [0, 2, 0], 'today before the cutoff is not marked yet');
  const before = await service.dayReport({ period: '7d', day: '2026-12-07', now: NOW });
  assert.deepEqual(before.notMarked.map((m) => m.name).sort(), ['EXAMPLE PERSON', 'SECOND PERSON']);

  for (const day of ['2026-12-06', '2026-12-01', '2026-12-10', 'junk']) {
    const bad = await service.dayReport({ period: '7d', day, now: NOW });
    assert.equal(bad.badDay, true, `${day}: a Sunday, outside the period, in the future, or not a day`);
  }
  assert.equal((await service.dayReport({ period: 'Dzzzzzz.zzzzzz', day: '2026-12-08', now: NOW })).invalid, true);

  // A person added after the day is not listed for it.
  users = users.map((u) => (u.user_id === '502' ? { ...u, created_at: '2026-12-08T12:00:00Z' } : u));
  const added = await service.dayReport({ period: '7d', day: '2026-12-07', now: NOW });
  assert.deepEqual(added.notMarked.map((m) => m.name), ['EXAMPLE PERSON']);

  failAttendance = true;
  assert.deepEqual(await service.dayReport({ period: '7d', day: '2026-12-08', now: NOW }), { ok: false, what: 'Attendance sheet' });
});

test('buildReport: a person not on the list carries the number of days they marked (their chip)', async () => {
  rows = [mark('503', '2026-12-02', '08:00'), mark('503', '2026-12-06', '08:00')];
  const r = await service.buildReport({ period: 'mo', now: NOW });
  assert.deepEqual(r.others, [{ id: '503', name: 'LEFT PERSON', marked: 2 }], 'a working day and a day off');
});
