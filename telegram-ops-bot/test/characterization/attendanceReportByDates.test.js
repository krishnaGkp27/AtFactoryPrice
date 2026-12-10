'use strict';

/**
 * ATT-RPT-2 (09-Dec-2026; screens R7 10-Dec-2026) — 🗓 Attendance Report by
 * dates and by person: the report with the people as chips, a person's card
 * with word filters that open the days in place, By day, the calendar —
 * through the REAL controller, with a bot that refuses what Telegram refuses
 * (a button whose text is not a non-empty string, callback data over 64
 * bytes, an unbalanced Markdown mark in the text).
 *
 * The clock is frozen at Wed 09 Dec 2026 11:00 Lagos; every date below is
 * read against it, never against the real day.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '';
delete process.env.DATABASE_URL;

const FIXED = Date.parse('2026-12-09T10:00:00Z');
Date.now = () => FIXED;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const S = (p) => require(path.join(SRC, p));
const USERS_H = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'departments', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'];
const user = (id, name, created = '2026-01-01T00:00:00.000Z', dept = 'Sales', role = 'employee') => [id, name, role, '', 'branch_only', 'active', created, dept, '', '', '', ''];
const ATT_H = ['date', 'telegram_id', 'employee_name', 'status', 'location', 'logged_at', 'logged_via', 'marked_by', 'reason', 'geo', 'distance_m', 'photo_file_id', 'photo_sha256'];
/** A mark at a Lagos HH:MM (Lagos = UTC+1). */
const mark = (id, date, hhmm, via = 'self', place = 'Store One') => {
  const [h, m] = hhmm.split(':').map(Number);
  const iso = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h - 1, m)).toISOString();
  return [date, id, '', 'present', place, iso, via, via === 'admin' ? '777' : '', '', '', '', '', ''];
};

const ODD = 'EXAMPLE_PERSON *ONE*';
const people = [user('600', ODD)];
for (let i = 1; i <= 10; i += 1) people.push(user(String(600 + i), `PERSON ${String(i).padStart(2, '0')}`));
people.push(user('777', 'ADMIN ONE', '2026-01-01T00:00:00.000Z', 'Sales', 'admin'));
// Not asked to mark (no department), but marked in the period: a 🚪 chip.
people.push(user('620', 'NO DEPT PERSON', '2026-01-01T00:00:00.000Z', ''));

const attendance = [ATT_H,
  mark('609', '2026-12-01', '08:42'),
  mark('609', '2026-12-02', '09:51'),
  mark('609', '2026-12-04', '09:00', 'admin', 'Store Two'),
  mark('609', '2026-12-09', '08:15'),
  mark('600', '2026-12-08', '08:00'),
  // An admin and a person with no department mark on Mon 07 Dec.
  mark('777', '2026-12-07', '08:05', 'self', 'Store Two'),
  mark('620', '2026-12-07', '08:20'),
];
// A long range for one person: a mark on every Monday since October.
for (const d of ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09']) attendance.push(mark('610', d, '08:30'));

installFakeSheets(createFakeSheets({
  Users: [USERS_H, ...people],
  Settings: [['key', 'value', 'updated_at']],
  Attendance: attendance,
}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
S('db/postgresPool').isEnabled = () => false;
const logger = S('utils/logger');
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const sessionStore = S('utils/sessionStore');

/** A fake bot that refuses what Telegram refuses. */
function strictBot() {
  const bot = createFakeBot();
  for (const m of ['sendMessage', 'editMessageText']) {
    const orig = bot[m].bind(bot);
    bot[m] = async (...a) => {
      const text = m === 'editMessageText' ? a[0] : a[1];
      const opts = m === 'editMessageText' ? a[1] : a[2];
      const kb = JSON.parse(JSON.stringify((opts && opts.reply_markup) || {})).inline_keyboard || [];
      for (const b of kb.flat()) {
        if (typeof b.text !== 'string' || !b.text) throw new Error('ETELEGRAM: 400 Bad Request: field "text" must be of type String');
        if (b.callback_data !== undefined && Buffer.byteLength(String(b.callback_data)) > 64) throw new Error(`ETELEGRAM: 400 Bad Request: BUTTON_DATA_INVALID ${b.callback_data}`);
      }
      if (opts && opts.parse_mode === 'Markdown') {
        const bare = String(text).replace(/\\[_*`[\]]/g, '');
        for (const ch of ['*', '_', '`']) {
          if ((bare.split(ch).length - 1) % 2) throw new Error(`ETELEGRAM: 400 Bad Request: can't parse entities (${ch})`);
        }
      }
      if (String(text).length > 4096) throw new Error('ETELEGRAM: 400 Bad Request: message is too long');
      return orig(...a);
    };
  }
  return bot;
}

const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
const screens = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method));
const last = (bot) => { const s = screens(bot); return s[s.length - 1]; };
const textOf = (bot) => String((last(bot) || { args: {} }).args.text || '');
const buttonsOf = (bot) => (last(bot) ? kbOf(last(bot)).flat() : []);
let mid = 100;
async function tap(data, uid = '777') {
  const bot = strictBot();
  mid += 1;
  await controller.handleCallbackQuery(bot, { id: `q-${mid}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: mid } });
  return bot;
}
/** The callback of the button whose text is exactly `label` (or contains it, `loose`). */
function chip(bot, label, loose = false) {
  const b = buttonsOf(bot).find((x) => (loose ? x.text.includes(label) : x.text === label));
  assert.ok(b, `a button "${label}" is offered: ${buttonsOf(bot).map((x) => x.text).join(' | ')}`);
  return b.callback_data;
}
async function press(bot, label, loose) { return tap(chip(bot, label, loose)); }


const rowsOf = (bot) => (last(bot) ? kbOf(last(bot)) : []).map((row) => row.map((b) => b.text));
const PERIOD_ROW = (open) => ['📅 7d', '📅 Week', '📅 Month', '📅 Last month'].map((t) => (t === open ? `✅ ${t}` : t));

test('the report: a short text, the people as chips A to Z with their totals, eight a page, then the door chips', async () => {
  sessionStore.clear('777');
  const bot = await tap('act:attendance_report');
  assert.equal(textOf(bot), [
    '📊 *Attendance Report*',
    'Last 7 days · 03 Dec – 09 Dec 2026',
    '6 working days · 11 people · page 1 of 2',
    '📅 Today · Wed 09 Dec · marked 1 of 11 · 10 not marked yet',
    '',
    'Tap a person.',
  ].join('\n'), 'no name in the text; one Today line');
  assert.deepEqual(rowsOf(bot), [
    ['🔴 EXAMPLE_PERSON *ONE* · 1/5', '🔴 PERSON 01 · 0/5'],
    ['🔴 PERSON 02 · 0/5', '🔴 PERSON 03 · 0/5'],
    ['🔴 PERSON 04 · 0/5', '🔴 PERSON 05 · 0/5'],
    ['🔴 PERSON 06 · 0/5', '🔴 PERSON 07 · 0/5'],
    ['Next ▶'],
    PERIOD_ROW('📅 7d'),
    ['📆 Pick dates', '📅 By day'],
    ['⬅ Back to menu'],
  ], 'today counts once marked; no Refresh');
  assert.equal(chip(bot, '🔴 PERSON 01 · 0/5'), 'atd_rpt:u:601:7d', 'a chip carries the id and the period');

  const two = await press(bot, 'Next ▶');
  assert.equal(textOf(two), [
    '📊 *Attendance Report*',
    'Last 7 days · 03 Dec – 09 Dec 2026',
    '6 working days · 11 people · page 2 of 2',
    '📅 Today · Wed 09 Dec · marked 1 of 11 · 10 not marked yet',
    '',
    'Tap a person.',
    '🚪 = marked in this period, not on the list today',
  ].join('\n'));
  assert.deepEqual(rowsOf(two).slice(0, 3), [
    ['🔴 PERSON 08 · 0/5', '🔴 PERSON 09 · 2/6'],
    ['🔴 PERSON 10 · 0/5', '🚪 ADMIN ONE · 1 marked'],
    ['🚪 NO DEPT PERSON · 1 marked'],
  ]);
  assert.deepEqual(rowsOf(two)[3], ['◀ Back']);

  const wk = await press(bot, '📅 Week');
  assert.match(textOf(wk), /^📊 \*Attendance Report\*\nThis week · 07 Dec – 09 Dec 2026\n3 working days · 11 people · page 1 of 2\n/);
  assert.ok(buttonsOf(wk).some((b) => b.text === '✅ 📅 Week'));
  const lm = await press(bot, '📅 Last month');
  assert.match(textOf(lm), /^📊 \*Attendance Report\*\nLast month · 01 Nov – 30 Nov 2026\n25 working days · 11 people · page 1 of 2\n\nTap a person\.$/, 'A9 — no Today line for last month');
  const lm2 = await press(lm, 'Next ▶');
  assert.ok(buttonsOf(lm2).some((b) => b.text === '🔴 PERSON 10 · 2/25'));
  const old = await tap('atd_rpt:tab:month');
  assert.match(textOf(old), /^📊 \*Attendance Report\*\nThis month · 01 Dec – 09 Dec 2026\n/, 'an ATT-RPT-1 card still works');
});

test('a person: closed card, each filter opens its days in place, the tick, the second tap closes, switching', async () => {
  const page2 = await tap('atd_rpt:p:mo:1');
  const one = await press(page2, '🟠 PERSON 09 · 4/8');
  assert.equal(textOf(one), [
    '👤 PERSON 09 · This month · 01 Dec – 09 Dec 2026',
    '✅ Marked 4 of 8 working days (50%)',
    '',
    'Tap a filter to see its days.',
  ].join('\n'));
  assert.deepEqual(rowsOf(one), [
    ['✅ Marked · 4', '⏳ Not marked · 4'],
    ['🕘 After 09:30 · 1', '✍️ By an admin · 1'],
    ['📋 All days · 8'],
    PERIOD_ROW('📅 Month'),
    ['📆 Pick dates', '⬅ Back to report'],
  ], 'Time not recorded has no day: its chip is not drawn');

  const notMarked = await press(one, '⏳ Not marked · 4');
  assert.equal(textOf(notMarked), [
    '👤 PERSON 09 · This month · 01 Dec – 09 Dec 2026',
    '✅ Marked 4 of 8 working days (50%)',
    '',
    '⏳ Not marked · 4 days',
    'Thu 03 Dec',
    'Sat 05 Dec',
    'Mon 07 Dec',
    'Tue 08 Dec',
  ].join('\n'));
  assert.ok(buttonsOf(notMarked).some((b) => b.text === '⏳ Not marked · 4 ✓'), 'the open filter is ticked');

  const marked = await press(notMarked, '✅ Marked · 4');
  assert.match(textOf(marked), /\n\n✅ Marked · 4 days\nTue 01 Dec · Store One · 08:42\nWed 02 Dec · Store One · 09:51 🕘\nFri 04 Dec · Store Two · 09:00 ✍️\nWed 09 Dec · Store One · 08:15$/);
  assert.ok(buttonsOf(marked).some((b) => b.text === '⏳ Not marked · 4'), 'switching unticks the other');

  const late = await press(marked, '🕘 After 09:30 · 1');
  assert.match(textOf(late), /\n\n🕘 After 09:30 · 1 day\nWed 02 Dec · Store One · 09:51 🕘$/);
  const admin = await press(late, '✍️ By an admin · 1');
  assert.match(textOf(admin), /\n\n✍️ By an admin · 1 day\nFri 04 Dec · Store Two · 09:00 ✍️$/);
  const all = await press(admin, '📋 All days · 8');
  assert.match(textOf(all), /\n\n📋 All days · 8 days\nTue 01 Dec · Store One · 08:42\nWed 02 Dec · Store One · 09:51 🕘\nThu 03 Dec · not marked\nFri 04 Dec · Store Two · 09:00 ✍️\nSat 05 Dec · not marked\nMon 07 Dec · not marked\nTue 08 Dec · not marked\nWed 09 Dec · Store One · 08:15$/);

  const closed = await press(all, '📋 All days · 8 ✓');
  assert.match(textOf(closed), /\n\nTap a filter to see its days\.$/, 'the same chip again closes the list');
  assert.equal(chip(closed, '⬅ Back to report'), 'atd_rpt:p:mo');
});

test('twelve lines a page under a filter, Next and Back, the same person and range', async () => {
  const bot = await tap('atd_rpt:u:610:D' + (9770).toString(36) + '.' + (9839).toString(36));
  // 9770 = 2026-10-01, 9839 = 2026-12-09 in days since 2000-01-01.
  assert.match(textOf(bot), /^👤 PERSON 10 · 01 Oct – 09 Dec 2026\n✅ Marked 6 of 59 working days \(10%\)\n/);
  const open = await press(bot, '⏳ Not marked · 53');
  const text = textOf(open);
  assert.match(text, /\n\n⏳ Not marked · 53 days\nThu 01 Oct\n/);
  assert.match(text, /\npage 1 of 5$/);
  assert.equal((text.match(/^\w{3} \d{2} \w{3}$/gm) || []).length, 12);
  const rows = rowsOf(open);
  assert.deepEqual(rows[rows.findIndex((r) => r.includes('📋 All days · 60')) + 1], ['Next ▶'], 'the pager sits directly under the filter chips');
  const two = await press(open, 'Next ▶');
  assert.match(textOf(two), /\npage 2 of 5$/);
  assert.match(textOf(two), /^👤 PERSON 10 · 01 Oct – 09 Dec 2026/, 'still the same person and range');
  assert.ok(buttonsOf(two).some((b) => b.text === '⏳ Not marked · 53 ✓'), 'still the same filter');
  let p = two;
  for (let i = 3; i <= 5; i += 1) p = await press(p, 'Next ▶');
  assert.match(textOf(p), /\npage 5 of 5$/);
  assert.equal((textOf(p).match(/^\w{3} \d{2} \w{3}$/gm) || []).length, 5);
  assert.ok(!buttonsOf(p).some((b) => b.text === 'Next ▶'));
  const four = await press(p, '◀ Back');
  assert.match(textOf(four), /\npage 4 of 5$/);
});

test('a period chip keeps the person and the filter; a filter with no day in the new period opens closed; Pick dates returns to the person with the filter', async () => {
  const late = await tap('atd_rpt:u:609:mo:m');
  const week = await press(late, '📅 Week');
  assert.match(textOf(week), /^👤 PERSON 09 · This week · 07 Dec – 09 Dec 2026\n✅ Marked 1 of 3 working days \(33%\)\n\n✅ Marked · 1 day\nWed 09 Dec · Store One · 08:15$/);

  const afterOpen = await tap('atd_rpt:u:609:mo:l');
  const weekLate = await press(afterOpen, '📅 Week');
  assert.match(textOf(weekLate), /\n\nTap a filter to see its days\.$/, 'no late mark this week: the card opens closed');
  assert.ok(!buttonsOf(weekLate).some((b) => b.text.startsWith('🕘')), 'and the zero chip is not drawn');

  const notMarked = await tap('atd_rpt:u:609:mo:n');
  const cal = await press(notMarked, '📆 Pick dates');
  assert.equal(chip(cal, '⬅ Back'), 'atd_rpt:u:609:mo:n', 'Back returns to the card with the filter');
  assert.match(textOf(cal), /^👤 PERSON 09\n\nFrom which date\? Tap a day\.$/);
  const end = await press(cal, '1');
  const back = await press(end, '4');
  assert.match(textOf(back), /^👤 PERSON 09 · 01 Dec – 04 Dec 2026\n✅ Marked 3 of 4 working days \(75%\)\n\n⏳ Not marked · 1 day\nThu 03 Dec$/);
  assert.ok(!buttonsOf(back).some((b) => b.text.startsWith('✅ 📅')), 'no period chip is ticked for a picked range');
});

test('Pick dates from the report: start, an earlier day refused, the end → the report titled with the range', async () => {
  const card = await tap('atd_rpt:p:7d');
  const start = await press(card, '📆 Pick dates');
  assert.match(textOf(start), /^📊 \*Attendance Report\*\n\nFrom which date\? Tap a day\.$/);
  assert.equal(chip(start, '⬅ Back'), 'atd_rpt:p:7d');
  const nov = await press(start, '◀');
  assert.match(buttonsOf(nov).map((b) => b.text).join(' '), /November 2026/);
  const end = await press(nov, '12');
  assert.match(textOf(end), /From 12 Nov 2026 — to which date\? Tap a day\./);
  assert.ok(buttonsOf(end).some((b) => b.text === '[12]'), 'the start day is marked');
  assert.ok(!buttonsOf(end).some((b) => b.text === '11'), 'days before the start are inert');

  const earlier = chip(end, '[12]').replace(/dd:2026-11-12$/, 'dd:2026-11-10');
  const refused = await tap(earlier);
  assert.equal(screens(refused).length, 0, 'nothing is drawn');
  assert.match(refused.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text, /on or after 12 Nov 2026/);

  const dec = await press(end, '▶');
  const report = await press(dec, '3');
  assert.match(textOf(report), /^📊 \*Attendance Report\*\n12 Nov – 03 Dec 2026\n19 working days · 11 people · page 1 of 2\n\nTap a person\.$/);
  assert.ok(!buttonsOf(report).some((b) => b.text.startsWith('✅')), 'no chip is ticked for a picked range');
});

test('By day: one chip a working day, eight a page; a day opens who marked and who has not; Back to days lands on the page of that day', async () => {
  const report = await tap('atd_rpt:p:lm');
  const days = await press(report, '📅 By day');
  assert.equal(textOf(days), '📅 *By day*\nLast month · 01 Nov – 30 Nov 2026\n25 working days · page 1 of 4\n\nTap a day.');
  assert.deepEqual(rowsOf(days).slice(0, 5), [
    ['Mon 02 Nov · 1/11', 'Tue 03 Nov · 0/11'],
    ['Wed 04 Nov · 0/11', 'Thu 05 Nov · 0/11'],
    ['Fri 06 Nov · 0/11', 'Sat 07 Nov · 0/11'],
    ['Mon 09 Nov · 1/11', 'Tue 10 Nov · 0/11'],
    ['Next ▶'],
  ]);
  assert.deepEqual(rowsOf(days).slice(5), [PERIOD_ROW('📅 Last month'), ['⬅ Back to report']]);
  const three = await press(await press(days, 'Next ▶'), 'Next ▶');
  assert.match(textOf(three), /page 3 of 4/);
  const day = await press(three, 'Mon 23 Nov · 0/11');
  assert.match(textOf(day), /^📅 \*Mon 23 Nov 2026\*\nMarked 0 of 11\n\n⏳ EXAMPLE\\_PERSON \\\*ONE\\\* · not marked\n⏳ PERSON 01 · not marked\n/);
  const back = await press(day, '⬅ Back to days');
  assert.match(textOf(back), /\n25 working days · page 3 of 4\n/, 'the page that holds the day');

  const today = await tap('atd_rpt:d:7d');
  assert.ok(buttonsOf(today).some((b) => b.text === 'Wed 09 Dec · 1/11 ⏳'), 'today before the cutoff ends with the hourglass');
  const mon = await press(today, 'Mon 07 Dec · 0/11');
  const monText = textOf(mon);
  assert.match(monText, /^📅 \*Mon 07 Dec 2026\*\nMarked 0 of 11\n\n⏳ EXAMPLE\\_PERSON \\\*ONE\\\* · not marked\n/);
  assert.match(monText, /\n✅ ADMIN ONE · Store Two · 08:05 \(not on the list today\)\npage 1 of 2$/, 'eleven not marked and two who are not on the list: thirteen lines, twelve a page');
  const monTwo = await press(mon, 'Next ▶');
  assert.match(textOf(monTwo), /\n\n✅ NO DEPT PERSON · Store One · 08:20 \(not on the list today\)\npage 2 of 2$/);

  const wed = await press(today, 'Wed 09 Dec · 1/11 ⏳');
  assert.match(textOf(wed), /^📅 \*Wed 09 Dec 2026\*\nMarked 1 of 11 · 10 not marked yet\n\n✅ PERSON 09 · Store One · 08:15\n⏳ EXAMPLE\\_PERSON \\\*ONE\\\* · not marked yet\n/);
});

test('a person button with no session draws that person; out-of-date buttons draw the out-of-date card', async () => {
  sessionStore.clear('777');
  const bot = await tap('atd_rpt:u:605:wk');
  assert.match(textOf(bot), /^👤 PERSON 05 · This week/);
  const nobody = await tap('atd_rpt:u:123456:wk');
  assert.match(textOf(nobody), /No one with this id[\s\S]*Open the report again\./);
  for (const data of ['atd_rpt:zz:1', 'atd_rpt:l:0:7d', 'atd_rpt:u:609:7d:q', 'atd_rpt:u:609:7d:m:x',
    'atd_rpt:y:7d:7l8', 'atd_rpt:y:7d:7lc', 'atd_rpt:y:7d:zzzzzzz', 'atd_rpt:y:wk:7l6', 'atd_rpt:p:7d:x']) {
    const stale = await tap(data);
    assert.equal(textOf(stale), 'This button is out of date.\nOpen the report again.', data);
    assert.equal(chip(stale, '📊 Open the report'), 'atd_rpt:p:7d');
  }
});

test('a non-admin tap draws nothing', async () => {
  for (const data of ['atd_rpt:u:609:mo', 'atd_rpt:p:7d', 'atd_rpt:d:7d', 'atd_rpt:y:7d:7l6', 'atd_rpt:c:a:7d']) {
    const bot = await tap(data, '601');
    assert.equal(screens(bot).length, 0);
    assert.equal(bot.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text, 'Admin only.');
  }
});

test('a name with an underscore and a star: escaped in text, plain on a button', async () => {
  const bot = await tap('atd_rpt:u:600:7d');
  assert.match(textOf(bot), /^👤 EXAMPLE\\_PERSON \\\*ONE\\\* · Last 7 days/);
  const report = await tap('atd_rpt:p:7d');
  assert.ok(buttonsOf(report).some((b) => b.text === `🔴 ${ODD} · 1/5`), 'a button label is plain text');
});

test('an unreadable Attendance sheet shows no figure and offers Refresh, on every screen', async () => {
  const repo = S('repositories/attendanceRepository');
  const orig = repo.getAllStrict;
  repo.getAllStrict = async () => { throw new Error('quota'); };
  try {
    for (const data of ['atd_rpt:u:609:mo:n', 'atd_rpt:p:7d:1', 'atd_rpt:d:lm', 'atd_rpt:y:7d:7l6']) {
      const bot = await tap(data);
      assert.equal(textOf(bot), '⚠️ The Attendance sheet could not be read right now.\nNo figure is shown. Try again in a minute.');
      assert.equal(chip(bot, '🔁 Refresh'), data);
    }
  } finally {
    repo.getAllStrict = orig;
  }
});
