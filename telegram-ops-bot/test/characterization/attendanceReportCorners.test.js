'use strict';

/**
 * ATT-RPT-2 (09-Dec-2026) — the corners the independent review found, each
 * through the REAL controller with a bot that refuses what Telegram refuses:
 *  - a name or a place with a square bracket prints no stray backslash;
 *  - long place names never squeeze a day off every page;
 *  - a count that starts at a first mark is not called "the day they were added";
 *  - a mark whose time was not recorded says so;
 *  - a made-up range key draws the out-of-date card.
 *
 * The clock is frozen at Wed 09 Dec 2026 11:00 Lagos. Made-up people only.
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
const user = (id, name, created = '2026-01-01T00:00:00.000Z', status = 'active') => [id, name, 'employee', '', 'branch_only', status, created, 'Sales', '', '', '', ''];
const ATT_H = ['date', 'telegram_id', 'employee_name', 'status', 'location', 'logged_at', 'logged_via', 'marked_by', 'reason', 'geo', 'distance_m', 'photo_file_id', 'photo_sha256'];
const mark = (id, date, hhmm, via = 'self', place = 'Store One') => {
  const [h, m] = hhmm.split(':').map(Number);
  const iso = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h - 1, m)).toISOString();
  return [date, id, '', 'present', place, iso, via, via === 'admin' ? '777' : '', '', '', '', '', ''];
};

// 99 characters, most of them the underscore legacy Markdown trips on: each
// one is escaped, so a line is about twice as long as the place it names.
const LONG_PLACE = `LONG_PLACE_[A]_${'_'.repeat(84)}`;
assert.equal(LONG_PLACE.length, 99);

const attendance = [ATT_H,
  mark('701', '2026-12-08', '08:10', 'self', 'Store [B]'),
  // 703: added on 05 Dec, with a mark on 02 Dec.
  mark('703', '2026-12-02', '08:00'),
  // 704: added on 04 Dec, no earlier mark.
  mark('704', '2026-12-07', '08:00'),
  // 705: a mark whose time cell is empty.
  ['2026-12-08', '705', '', 'present', 'Store One', '', 'self', '', '', '', '', '', ''],
];
// 702: a late mark made by an admin, at a very long place, on every working
// day from Mon 26 Oct to Mon 30 Nov 2026 — 31 working days, one full page by
// the line count.
const LONG_FROM = '2026-10-26';
const LONG_TO = '2026-11-30';
const LONG_WORKING = [];
for (let t = Date.parse(`${LONG_FROM}T00:00:00Z`); t <= Date.parse(`${LONG_TO}T00:00:00Z`); t += 86400000) {
  const day = new Date(t);
  if (day.getUTCDay() === 0) continue;
  const iso = day.toISOString().slice(0, 10);
  LONG_WORKING.push(iso);
  attendance.push(mark('702', iso, '09:51', 'admin', LONG_PLACE));
}
assert.equal(LONG_WORKING.length, 31);

installFakeSheets(createFakeSheets({
  Users: [USERS_H,
    user('701', 'STORE [X] PERSON'),
    user('702', 'LONG PLACE PERSON'),
    user('703', 'EARLY MARK PERSON', '2026-12-05T08:00:00.000Z'),
    user('704', 'NEW PERSON', '2026-12-04T08:00:00.000Z'),
    user('705', 'NO TIME PERSON'),
    // 706 was added again: the older, inactive row comes first in the sheet.
    user('706', 'OLD NAME PERSON', '2026-01-01T00:00:00.000Z', 'inactive'),
    user('706', 'NEW NAME PERSON', '2026-11-02T08:00:00.000Z'),
  ],
  Settings: [['key', 'value', 'updated_at']],
  Attendance: attendance,
}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
S('db/postgresPool').isEnabled = () => false;
const logger = S('utils/logger');
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};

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
        // Legacy Markdown escapes only _ * ` [ — a backslash before ] is printed.
        const bare = String(text).replace(/\\[_*`[]/g, '');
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
async function tap(data) {
  const bot = strictBot();
  mid += 1;
  await controller.handleCallbackQuery(bot, { id: `q-${mid}`, data, from: { id: '777' }, message: { chat: { id: '777' }, message_id: mid } });
  return bot;
}

test('a square bracket in a name or a place: the opening one is escaped, the closing one is left alone', async () => {
  const one = await tap('atd_rpt:u:701:7d');
  const text = textOf(one);
  assert.match(text, /^👤 STORE \\\[X] PERSON · Last 7 days/);
  assert.match(text, /Tue 08 Dec · Store \\\[B] · 08:10/);
  assert.ok(!text.includes('\\]'), 'no backslash before a closing bracket: Telegram would print it');
  const all = await tap('atd_rpt:p:7d');
  assert.match(textOf(all), /STORE \\\[X] PERSON — 1\/5 days/);
  assert.ok(!textOf(all).includes('\\]'));
});

test('long place names: a page ends where the room runs out, and every day is on exactly one page with its time', async () => {
  const key = S('utils/dateRange').rangeKey(LONG_FROM, LONG_TO);
  let bot = await tap(`atd_rpt:u:702:${key}`);
  const first = textOf(bot);
  assert.match(first, /^👤 LONG PLACE PERSON · 26 Oct – 30 Nov 2026/);
  assert.match(first, /✅ Marked 31 of 31 working days \(100%\)/);
  assert.match(first, /\npage 1 of (\d+)$/, '31 lines is one page by the count; these do not fit the message');
  const pages = Number(/page 1 of (\d+)$/.exec(first)[1]);
  assert.ok(pages >= 2);
  const seen = [];
  for (let p = 0; p < pages; p += 1) {
    const text = textOf(bot);
    assert.ok(!/…and \d+ more/.test(text), 'no day is folded into a "more" line');
    assert.ok(text.length <= 4096);
    const lines = text.split('\n').filter((l) => /^\w{3} \d{2} (Oct|Nov) · /.test(l));
    assert.ok(lines.length >= 1 && lines.length <= 31);
    for (const l of lines) {
      assert.match(l, / · 09:51 🕘 ✍️$/, 'the time and the marks of the day are printed');
      assert.ok(l.includes('LONG\\_PLACE\\_\\[A]\\_'), 'the place is printed');
      assert.ok(l.includes('…'), 'a place longer than 60 characters is cut with a mark');
    }
    seen.push(...lines.map((l) => l.slice(4, 10)));
    if (p + 1 < pages) {
      const next = buttonsOf(bot).find((b) => b.text === 'Next ▶');
      assert.ok(next, `page ${p + 1} offers Next`);
      bot = await tap(next.callback_data);
      assert.match(textOf(bot), new RegExp(`\\npage ${p + 2} of ${pages}$`));
    } else {
      assert.ok(!buttonsOf(bot).some((b) => b.text === 'Next ▶'), 'the last page has no Next');
    }
  }
  const MON = { 10: 'Oct', 11: 'Nov' };
  assert.deepEqual(seen, LONG_WORKING.map((d) => `${d.slice(8)} ${MON[+d.slice(5, 7)]}`), 'all 31 working days, once each, in order');
});

test('where the count starts is named truthfully: the day they were added, or their first mark', async () => {
  const early = textOf(await tap('atd_rpt:u:703:mo'));
  assert.match(early, /ℹ️ Counted from 02 Dec 2026, their first mark\./);
  assert.ok(!/the day they were added/.test(early), 'the Users sheet says 05 Dec');
  assert.match(early, /✅ Marked 1 of 6 working days/, 'counted from the mark: 02, 03, 04, 05, 07, 08 Dec (today is not marked yet)');

  const added = textOf(await tap('atd_rpt:u:704:mo'));
  assert.match(added, /ℹ️ Counted from 04 Dec 2026, the day they were added\./);
  assert.match(added, /✅ Marked 1 of 4 working days/, '04, 05, 07, 08 Dec');
});

test('a mark with no recorded time says so, on the day line, in the totals and on the everyone card', async () => {
  const text = textOf(await tap('atd_rpt:u:705:7d'));
  assert.match(text, /Tue 08 Dec · Store One · time not recorded/);
  assert.match(text, /❔ Time not recorded: 1 \(not counted as after 09:30\)/);
  assert.ok(!/🕘 After/.test(text));
});

test('a person added again: the card and the calendar opened from it both carry the active row\'s name', async () => {
  const card = await tap('atd_rpt:u:706:7d');
  assert.match(textOf(card), /^👤 NEW NAME PERSON · Last 7 days/);
  const pick = buttonsOf(card).find((b) => b.text === '📆 Pick dates');
  const grid = await tap(pick.callback_data);
  assert.match(textOf(grid), /^👤 NEW NAME PERSON\n\nFrom which date\? Tap a day\./);
  assert.ok(!/OLD NAME/.test(textOf(grid)));
  const list = await tap('atd_rpt:l:0:7d');
  assert.ok(buttonsOf(list).some((b) => b.text === '👤 NEW NAME PERSON'));
  assert.ok(!buttonsOf(list).some((b) => /OLD NAME/.test(b.text)), 'one chip per person');
});

test('a made-up range key draws the out-of-date card, for everyone and for one person', async () => {
  for (const data of ['atd_rpt:p:Dzzzzzz.zzzzzz', 'atd_rpt:u:701:Dzzzzzz.zzzzzz', 'atd_rpt:l:0:Dzzzzzz.1', 'atd_rpt:c:a:Dzzzzzz.zzzzzz']) {
    const bot = await tap(data);
    if (data.startsWith('atd_rpt:c:')) {
      // The calendar only carries the key as its way back: the grid still opens.
      assert.match(textOf(bot), /From which date\? Tap a day\./);
    } else {
      assert.match(textOf(bot), /This button is out of date\.\nOpen the report again\./, data);
    }
  }
});
