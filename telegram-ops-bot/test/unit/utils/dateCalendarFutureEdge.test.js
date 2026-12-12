'use strict';
/**
 * TRF-25 — the forward calendar at the edge of its range: the month before
 * the last allowed month leads to the last month, and the last month offers
 * only the days up to the limit. The days are counted from today, so the
 * test passes on any day.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { futureCalendarRows } = require('../../../src/utils/dateCalendar');
const dates = require('../../../src/utils/dates');

const P = 'trf:u';
const days = (rows) => rows.flat().filter((b) => b.callback_data.startsWith(`${P}:dd:`)).map((b) => b.callback_data.slice(`${P}:dd:`.length));
const prevMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

test('the month before the last allowed month leads to the last month, and the last month stops at the limit', () => {
  const today = dates.lagosDayPlus(0);
  for (const max of [60, 45, 31, 90]) {
    const latest = dates.lagosDayPlus(max);
    const last = latest.slice(0, 7);
    const before = prevMonth(last);
    if (before < today.slice(0, 7)) continue; // the range sits in one month
    const rows = futureCalendarRows(P, before, { today, maxDaysAhead: max });
    assert.deepEqual(rows[0][2], { text: '▶', callback_data: `${P}:dm:${last}` }, `max ${max}: ▶ to ${last}`);

    const lastRows = futureCalendarRows(P, last, { today, maxDaysAhead: max });
    const d = days(lastRows);
    assert.equal(d[d.length - 1], latest, `max ${max}: the last day that can be picked`);
    assert.ok(d.every((x) => x <= latest));
    assert.deepEqual(lastRows[0][2], { text: ' ', callback_data: `${P}:noop` }, 'no month after the last');
  }
});

test('a fixed example: from 12 December with 60 days, January leads to February and 1 to 10 February can be picked', () => {
  const jan = futureCalendarRows(P, '2027-01', { today: '2026-12-12', maxDaysAhead: 60 });
  assert.deepEqual(jan[0].map((b) => b.callback_data), [`${P}:dm:2026-12`, `${P}:noop`, `${P}:dm:2027-02`]);
  const feb = futureCalendarRows(P, '2027-02', { today: '2026-12-12', maxDaysAhead: 60 });
  assert.deepEqual(days(feb), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((x) => `2027-02-${x}`));
  const eleventh = feb.flat().find((b) => b.text === '11' || b.callback_data === `${P}:dd:2027-02-11`);
  assert.equal(eleventh, undefined, 'the 11th is an inert dot');
});
