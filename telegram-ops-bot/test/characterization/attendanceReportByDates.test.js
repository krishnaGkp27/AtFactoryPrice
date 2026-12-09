'use strict';

/**
 * ATT-RPT-2 (09-Dec-2026) — 🗓 Attendance Report by dates and by person,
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

const attendance = [ATT_H,
  mark('609', '2026-12-01', '08:42'),
  mark('609', '2026-12-02', '09:51'),
  mark('609', '2026-12-04', '09:00', 'admin', 'Store Two'),
  mark('609', '2026-12-09', '08:15'),
  mark('600', '2026-12-08', '08:00'),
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

test('the everyone card: four period chips, Pick dates, One person, Refresh, Back; the audience is counted', async () => {
  sessionStore.clear('777');
  const bot = await tap('act:attendance_report');
  const text = textOf(bot);
  assert.match(text, /📊 \*Attendance Report\*\nLast 7 days · 03 Dec – 09 Dec 2026\n6 working days/);
  assert.match(text, /📅 Today · Wed 09 Dec · marked 1 of 11 · 10 not marked yet/);
  assert.match(text, /PERSON 09 · Store One · 08:15/);
  assert.match(text, /🔴 PERSON 09 — 2\/6 days \(33%\)\n/, 'today counts once marked');
  assert.match(text, /🔴 PERSON 01 — 0\/5 days \(0%\)/, 'today is outside the totals until marked or the cutoff');
  assert.ok(!/ADMIN ONE/.test(text), 'an admin is not asked to mark');
  assert.deepEqual(buttonsOf(bot).map((b) => b.text), [
    '✅ 📅 7d', '📅 Week', '📅 Month', '📅 Last month', '📆 Pick dates', '👤 One person', '🔁 Refresh', '⬅ Back to menu',
  ]);

  const wk = await press(bot, '📅 Week');
  assert.match(textOf(wk), /This week · 07 Dec – 09 Dec 2026\n3 working days/);
  assert.ok(buttonsOf(wk).some((b) => b.text === '✅ 📅 Week'));
  const mo = await press(bot, '📅 Month');
  assert.match(textOf(mo), /This month · 01 Dec – 09 Dec 2026\n8 working days/);
  const lm = await press(bot, '📅 Last month');
  assert.match(textOf(lm), /Last month · 01 Nov – 30 Nov 2026\n25 working days/);
  assert.ok(!/📅 Today/.test(textOf(lm)), 'A9 — no Today block for last month');
  const old = await tap('atd_rpt:tab:month');
  assert.match(textOf(old), /This month · 01 Dec – 09 Dec 2026/, 'an ATT-RPT-1 card still works');
});

test('Pick dates: start, an earlier day refused, the end → the everyone card titled with the range', async () => {
  const card = await tap('atd_rpt:p:7d');
  const start = await press(card, '📆 Pick dates');
  assert.match(textOf(start), /📊 \*Attendance Report\*\n\nFrom which date\? Tap a day\./);
  const nov = await press(start, '◀');
  assert.match(buttonsOf(nov).map((b) => b.text).join(' '), /November 2026/);
  const end = await press(nov, '12');
  assert.match(textOf(end), /From 12 Nov 2026 — to which date\? Tap a day\./);
  assert.ok(buttonsOf(end).some((b) => b.text === '[12]'), 'the start day is marked');
  assert.ok(!buttonsOf(end).some((b) => b.text === '11'), 'days before the start are inert');

  const startCb = chip(end, '[12]');
  const earlier = startCb.replace(/dd:2026-11-12$/, 'dd:2026-11-10');
  const refused = await tap(earlier);
  assert.equal(screens(refused).length, 0, 'nothing is drawn');
  assert.match(refused.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text, /on or after 12 Nov 2026/);

  const dec = await press(end, '▶');
  const report = await press(dec, '3');
  assert.match(textOf(report), /📊 \*Attendance Report\*\n12 Nov – 03 Dec 2026\n19 working days/);
  assert.ok(!/📅 Today/.test(textOf(report)));
  assert.ok(!buttonsOf(report).some((b) => b.text.startsWith('✅')), 'no chip is ticked for a picked range');
  assert.ok(buttonsOf(report).every((b) => Buffer.byteLength(b.callback_data) <= 64));
});

test('One person: page 2 → a person → totals and day lines → a chip keeps the person → Pick dates returns to them → Change person', async () => {
  const card = await tap('atd_rpt:p:mo');
  const list = await press(card, '👤 One person');
  assert.match(textOf(list), /👥 \*Choose a person\*\nThis month · 01 Dec – 09 Dec 2026\n11 people · page 1 of 2/);
  assert.equal(buttonsOf(list).filter((b) => b.text.startsWith('👤 ')).length, 8);
  const page2 = await press(list, 'Next ▶');
  assert.match(textOf(page2), /page 2 of 2/);
  const one = await press(page2, '👤 PERSON 09');
  const text = textOf(one);
  assert.match(text, /^👤 PERSON 09 · This month · 01 Dec – 09 Dec 2026\n✅ Marked 4 of 8 working days \(50%\)\n⏳ Not marked 4\n🕘 After 09:30: 1\n✍️ Marked by an admin: 1/);
  assert.match(text, /Tue 01 Dec · Store One · 08:42\n/);
  assert.match(text, /Wed 02 Dec · Store One · 09:51 🕘\n/);
  assert.match(text, /Thu 03 Dec · not marked\n/);
  assert.match(text, /Fri 04 Dec · Store Two · 09:00 ✍️\n/);
  assert.match(text, /Wed 09 Dec · Store One · 08:15/);
  assert.deepEqual(buttonsOf(one).map((b) => b.text), [
    '📅 7d', '📅 Week', '✅ 📅 Month', '📅 Last month', '📆 Pick dates', '👥 Change person', '🔁 Refresh', '⬅ Back to report',
  ]);
  assert.ok(buttonsOf(one).every((b) => b.callback_data.includes(':609:') || /^atd_rpt:[lp]:/.test(b.callback_data)), 'every period button carries the person');

  const week = await press(one, '📅 Week');
  assert.match(textOf(week), /^👤 PERSON 09 · This week · 07 Dec – 09 Dec 2026/, 'the chip keeps the person');

  const cal = await press(week, '📆 Pick dates');
  assert.match(textOf(cal), /^👤 PERSON 09\n\nFrom which date\?/);
  const end = await press(cal, '1');
  const back = await press(end, '4');
  assert.match(textOf(back), /^👤 PERSON 09 · 01 Dec – 04 Dec 2026\n✅ Marked 3 of 4 working days \(75%\)/, 'Pick dates from the card returns to that person');

  const change = await press(back, '👥 Change person');
  assert.match(textOf(change), /👥 \*Choose a person\*\n01 Dec – 04 Dec 2026\n/);
});

test('a long range pages the day lines, 31 a page', async () => {
  const bot = await tap('atd_rpt:u:610:D' + (9770).toString(36) + '.' + (9839).toString(36));
  // 9770 = 2026-10-01, 9839 = 2026-12-09 in days since 2000-01-01.
  const text = textOf(bot);
  assert.match(text, /^👤 PERSON 10 · 01 Oct – 09 Dec 2026/);
  assert.match(text, /✅ Marked 6 of 59 working days \(10%\)/);
  assert.match(text, /\npage 1 of 2$/);
  assert.equal((text.match(/^\w{3} \d{2} \w{3} · /gm) || []).length, 31);
  const two = await press(bot, 'Next ▶');
  assert.match(textOf(two), /\npage 2 of 2$/);
  assert.match(textOf(two), /^👤 PERSON 10 · 01 Oct – 09 Dec 2026/, 'still the same person and range');
  assert.equal((textOf(two).match(/^\w{3} \d{2} \w{3} · /gm) || []).length, 29);
});

test('a person button with no session draws that person; an unknown id never draws someone else', async () => {
  sessionStore.clear('777');
  const bot = await tap('atd_rpt:u:605:wk');
  assert.match(textOf(bot), /^👤 PERSON 05 · This week/);
  const nobody = await tap('atd_rpt:u:123456:wk');
  assert.match(textOf(nobody), /No one with this id[\s\S]*Open the report again\./);
  const junk = await tap('atd_rpt:zz:1');
  assert.match(textOf(junk), /Open the report again\./);
});

test('a non-admin tap draws nothing', async () => {
  const bot = await tap('atd_rpt:u:609:mo', '601');
  assert.equal(screens(bot).length, 0);
  assert.equal(bot.calls.find((c) => c.method === 'answerCallbackQuery').args.opts.text, 'Admin only.');
});

test('a name with an underscore and a star: escaped, the card is accepted', async () => {
  const bot = await tap('atd_rpt:u:600:7d');
  assert.match(textOf(bot), /^👤 EXAMPLE\\_PERSON \\\*ONE\\\* · Last 7 days/);
  const all = await tap('atd_rpt:p:7d');
  assert.match(textOf(all), /EXAMPLE\\_PERSON \\\*ONE\\\* · Store One · 08:00|EXAMPLE\\_PERSON \\\*ONE\\\* — /);
  const list = await tap('atd_rpt:l:0:7d');
  assert.ok(buttonsOf(list).some((b) => b.text === `👤 ${ODD}`), 'a button label is plain text');
});

test('an unreadable Attendance sheet shows no figure and offers Refresh', async () => {
  const repo = S('repositories/attendanceRepository');
  const orig = repo.getAllStrict;
  repo.getAllStrict = async () => { throw new Error('quota'); };
  try {
    const bot = await tap('atd_rpt:u:609:mo');
    assert.match(textOf(bot), /⚠️ The Attendance sheet could not be read right now\.\nNo figure is shown/);
    assert.equal(chip(bot, '🔁 Refresh'), 'atd_rpt:u:609:mo');
    assert.ok(!/Marked|Not marked/.test(textOf(bot)));
  } finally {
    repo.getAllStrict = orig;
  }
});
