'use strict';
/**
 * TRF-25 — the month grid for a day AHEAD (the expected supply date of a
 * transfer): today and the days up to the limit can be picked, nothing
 * behind, and the month stays inside the range it can serve.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { futureCalendarRows } = require('../../../src/utils/dateCalendar');

const P = 'trf:u';
const flat = (rows) => rows.flat();
const days = (rows) => flat(rows).filter((b) => b.callback_data.startsWith(`${P}:dd:`)).map((b) => b.callback_data.slice(`${P}:dd:`.length));

test('today and every day up to the limit can be picked; nothing before today, nothing after the limit', () => {
  const rows = futureCalendarRows(P, '2026-12', { today: '2026-12-11', maxDaysAhead: 60 });
  const d = days(rows);
  assert.equal(d[0], '2026-12-11');
  assert.equal(d[d.length - 1], '2026-12-31');
  assert.equal(d.length, 21);
  assert.deepEqual(rows[0].map((b) => b.text), [' ', 'December 2026', '▶'], 'no month before today\'s');
  assert.equal(rows[0][2].callback_data, `${P}:dm:2027-01`);
  assert.deepEqual(rows[1].map((b) => b.text), ['S', 'M', 'T', 'W', 'T', 'F', 'S']);
  assert.deepEqual(rows[rows.length - 1], [{ text: '⬅ Quick dates', callback_data: `${P}:dq` }]);
  // Every week row has seven cells; a day that cannot be picked is an inert dot.
  for (const r of rows.slice(2, -1)) assert.equal(r.length, 7);
  const dots = flat(rows).filter((b) => b.text === '·');
  assert.equal(dots.length, 10, 'the 1st to the 10th have passed');
  assert.ok(dots.every((b) => b.callback_data === `${P}:noop`));
});

test('the last month ends at the limit, and has no month after it', () => {
  // 60 days from 11-Dec-2026 is 09-Feb-2027.
  const rows = futureCalendarRows(P, '2027-02', { today: '2026-12-11', maxDaysAhead: 60 });
  const d = days(rows);
  assert.equal(d[0], '2027-02-01');
  assert.equal(d[d.length - 1], '2027-02-09');
  assert.deepEqual(rows[0].map((b) => b.text), ['◀', 'February 2027', ' ']);
  assert.equal(rows[0][0].callback_data, `${P}:dm:2027-01`);
});

test('a month outside the range, or an unreadable one, is drawn as the nearest month it can serve', () => {
  const opts = { today: '2026-12-11', maxDaysAhead: 60 };
  assert.equal(futureCalendarRows(P, '2025-01', opts)[0][1].text, 'December 2026');
  assert.equal(futureCalendarRows(P, '2030-06', opts)[0][1].text, 'February 2027');
  assert.equal(futureCalendarRows(P, 'not-a-month', opts)[0][1].text, 'December 2026');
  assert.equal(futureCalendarRows(P, undefined, opts)[0][1].text, 'December 2026');
});

test('the day already chosen is marked; the limit falls back to 60 days when it is not a number', () => {
  const rows = futureCalendarRows(P, '2026-12', { today: '2026-12-11', maxDaysAhead: 60, highlight: '2026-12-14' });
  const cell = flat(rows).find((b) => b.callback_data === `${P}:dd:2026-12-14`);
  assert.equal(cell.text, '[14]');
  const short = futureCalendarRows(P, '2026-12', { today: '2026-12-11', maxDaysAhead: 3 });
  assert.deepEqual(days(short), ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
  assert.equal(short[0][2].text, ' ', 'no next month when the limit ends in this one');
  const dflt = futureCalendarRows(P, '2027-02', { today: '2026-12-11', maxDaysAhead: 'x' });
  assert.equal(days(dflt).pop(), '2027-02-09');
});

test('every callback fits Telegram\'s 64 bytes', () => {
  const rows = futureCalendarRows(P, '2026-12', { today: '2026-12-11' });
  for (const b of flat(rows)) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);
});
