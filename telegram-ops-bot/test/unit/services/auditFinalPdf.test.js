'use strict';

/**
 * AUD-P1 — the rules of the audit's final PDF (services/auditFinalPdf.js),
 * the pure half: what "complete" and "owed" mean, the weekly day, who is
 * asked and who may send. Every sequence carries its own `today`, so no
 * assertion depends on the day the suite runs.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,4343';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const f = require(path.join(SRC, 'services/auditFinalPdf'));
const { dayNo, isoOf } = require(path.join(SRC, 'utils/dateRange'));

/* ── fixtures ─────────────────────────────────────────────────────── */

let seq = 2;
/** An instant from a LAGOS wall clock (Lagos is UTC+1, no daylight saving). */
const at = (day, hour = 10, min = 0) => new Date(`${day}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:00+01:00`).toISOString();
const row = (o) => {
  seq += 1;
  return {
    rowIndex: seq, stocktake_id: `ST-${seq}`, warehouse: 'Kano office', location: 'Kano', design: '',
    sheet_bales: 0, sheet_bundles: 0, sheet_yards: 0, result: 'reconciled', auditor: '4242',
    audited_at: at('2026-12-24'), counted_bales: null, counted_bundles: null, note: '', ...o,
  };
};
const count = (design, day, o = {}) => row({ design, sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, audited_at: at(day), ...o });
const req = (day, ask = '4242', o = {}) => row({ result: 'pdf_requested', auditor: 'auto', audited_at: at(day, 9), note: JSON.stringify({ pdf: 1, ask, n: 2 }), ...o });
const sub = (day, by = '4242', o = {}) => row({
  result: 'pdf_submitted', auditor: by, audited_at: at(day, 16),
  note: JSON.stringify({ pdf: 1, req: 'r', files: [{ id: 'F1', u: 'U1', name: 'a.pdf', size: 10 }], rows: [] }), ...o,
});
const back = (day, subRow, by = '777', o = {}) => row({
  result: 'pdf_returned', auditor: by, audited_at: at(day, 17),
  note: JSON.stringify({ pdf: 1, sub: subRow.stocktake_id, ask: subRow.auditor, why: 'u' }), ...o,
});
const closed = (day, o = {}) => row({ result: 'pdf_closed', auditor: '777', audited_at: at(day, 12), note: JSON.stringify({ pdf: 1, req: 'r', why: 'a' }), ...o });

const LIST = [{ design: '9006', fullBales: 1, looseThans: 0 }, { design: '9018', fullBales: 1, looseThans: 0 }];
const WEEK = f.parseSettings({});
const canAsk = (id) => ['4242', '4343', '777'].includes(String(id));
/** decide() for a set of count rows and PDF rows on a given Lagos day. */
const ask = (counts, pdf, today, settings = WEEK, list = LIST) => f.decide({
  settings, state: f.pdfState(pdf), snap: f.snapshot(list, counts), today, canAsk,
});
const both = (d1 = '2026-12-21', d2 = '2026-12-24', by2 = '4242') => [count('9006', d1), count('9018', d2, { auditor: by2 })];

/* ── settings ─────────────────────────────────────────────────────── */

test('settings: the defaults, the switch, and a cell that is not a number', () => {
  assert.deepEqual(f.parseSettings({}), { on: true, hour: 9, everyDays: 7, freshDays: 14, tellDays: 3 });
  assert.deepEqual(f.parseSettings(undefined), f.parseSettings({}));
  for (const off of [0, '0', 'off', 'OFF', 'no', 'false', 'none']) assert.equal(f.parseSettings({ AUDIT_FINAL_PDF: off }).on, false, `off: ${off}`);
  for (const on of [1, '1', 'yes', 'on', '', 2]) assert.equal(f.parseSettings({ AUDIT_FINAL_PDF: on }).on, true, `on: ${on}`);
  // the period: a cell that starts with a whole number is that number; anything else is 7, never 0
  assert.equal(f.parseSettings({ AUDIT_PDF_EVERY_DAYS: 0 }).everyDays, 0);
  assert.equal(f.parseSettings({ AUDIT_PDF_EVERY_DAYS: '7 days' }).everyDays, 7);
  assert.equal(f.parseSettings({ AUDIT_PDF_EVERY_DAYS: '14' }).everyDays, 14);
  for (const bad of ['weekly', -3, '-3', 'x7', null, '', '0.5', '1,5', 0.5]) assert.equal(f.parseSettings({ AUDIT_PDF_EVERY_DAYS: bad }).everyDays, 7, `bad: ${bad}`);
  // the hour: inside the working day only (06:00 to 17:00); anything else is 9, so the check never runs at night
  for (const [cell, hour] of [[6, 6], ['8', 8], [17, 17], ['17:30', 17], [0, 9], [5, 9], [18, 9], [23, 9], [25, 9], ['noon', 9]]) {
    assert.equal(f.parseSettings({ AUDIT_PDF_REMINDER_HOUR: cell }).hour, hour, `hour cell ${cell}`);
  }
  assert.equal(f.parseSettings({ AUDIT_PDF_FRESH_DAYS: 0 }).freshDays, 14, 'a fresh limit of 0 would ask nobody: the default');
  assert.equal(f.parseSettings({ AUDIT_PDF_TELL_ADMINS_DAYS: 0 }).tellDays, 0, '0 = never');
});

/* ── order and days ───────────────────────────────────────────────── */

test('a stored time is a UTC instant: its day is the Lagos day', () => {
  // 23:30 UTC on the 24th is 00:30 on the 25th in Lagos.
  assert.equal(f.rowDay({ audited_at: '2026-12-24T23:30:00.000Z' }), '2026-12-25');
  assert.equal(f.rowDay({ audited_at: '2026-12-24T22:59:00.000Z' }), '2026-12-24');
  assert.equal(f.rowDay({ audited_at: 'not a time' }), '');
  assert.equal(f.rowDay({ audited_at: '' }), '');
  assert.equal(f.rowDayNo({ audited_at: 'not a time' }, 123), 123, 'an unreadable time counts as today');
});

test('newer than: by instant, then by day, then by the place on the sheet', () => {
  const a = { audited_at: '2026-12-24T09:00:00.000Z', rowIndex: 9 };
  const b = { audited_at: '2026-12-24T09:00:01.000Z', rowIndex: 3 };
  assert.ok(f.cmpRows(a, b) < 0 && f.cmpRows(b, a) > 0, 'the instant decides before the row number');
  const c = { audited_at: '2026-12-24T09:00:00.000Z', rowIndex: 10 };
  assert.ok(f.cmpRows(a, c) < 0, 'the same instant: the later row is newer');
  const dayOnly = { audited_at: '2026-12-23', rowIndex: 99 };
  assert.ok(f.cmpRows(dayOnly, a) < 0, 'a row with a day only is compared by day');
  const sameDay = { audited_at: '2026-12-24', rowIndex: 4 };
  assert.ok(f.cmpRows(sameDay, a) < 0, 'the same day, one with no clock: the row number decides');
  assert.equal(f.cmpRows({ audited_at: 'x' }, { audited_at: 'y' }), 0);
});

/* ── complete ─────────────────────────────────────────────────────── */

test('complete: every design stands on a matching count; an empty store never is', () => {
  const s = f.snapshot(LIST, both());
  assert.equal(s.complete, true);
  assert.equal(s.standing.length, 2);
  assert.equal(s.from, '2026-12-21');
  assert.equal(s.to, '2026-12-24');
  assert.equal(s.newestStanding.design, '9018');
  assert.equal(f.snapshot([], both()).complete, false, '0 of 0 is never complete');
  assert.equal(f.snapshot(LIST, [count('9006', '2026-12-21')]).complete, false, 'a design never counted');
  assert.deepEqual(f.snapshot(LIST, [count('9006', '2026-12-21')]).open, ['9018']);
});

test('complete: stock that moved since the count leaves the design open', () => {
  const moved = [{ design: '9006', fullBales: 0, looseThans: 3 }, LIST[1]];
  const s = f.snapshot(moved, both());
  assert.equal(s.complete, false);
  assert.deepEqual(s.open, ['9006']);
  assert.equal(s.designs[0].matches, false);
  assert.ok(s.designs[0].row, 'its last matching count is still named');
});

test('complete: a later count that did not match keeps a green design open until it is counted again', () => {
  const rows = [...both(), row({ design: '9006', result: 'mismatch', sheet_bales: 1, audited_at: at('2026-12-26') })];
  const s = f.snapshot(LIST, rows);
  assert.equal(s.designs[0].matches, true, 'the checklist still reads it green');
  assert.equal(s.designs[0].superseded, true);
  assert.equal(s.complete, false);
  assert.deepEqual(s.recount, ['9006']);
  // counted again and matching: complete once more
  const again = [...rows, count('9006', '2026-12-27')];
  assert.equal(f.snapshot(LIST, again).complete, true);
});

test('complete: a cleared flag is an admin\'s tap, not a count', () => {
  // two misses flag the design; the admin clears the flag: the design stays open until it is counted again
  const flagged = [
    ...both(),
    row({ design: '9018', result: 'mismatch', sheet_bales: 1, audited_at: at('2026-12-26', 10) }),
    row({ design: '9018', result: 'flagged', sheet_bales: 1, audited_at: at('2026-12-26', 11) }),
    row({ design: '9018', result: 'flag_cleared', sheet_bales: 1, audited_at: at('2026-12-26', 12) }),
  ];
  assert.equal(f.snapshot(LIST, flagged).complete, false);
  assert.deepEqual(f.snapshot(LIST, flagged).recount, ['9018']);
  // counted again and matching: complete
  const recounted = [...flagged, count('9018', '2026-12-27')];
  assert.equal(f.snapshot(LIST, recounted).complete, true);
  // the flag card's button outlives the flag: a clear tapped AFTER the match changes nothing
  const stale = [...recounted, row({ design: '9018', result: 'flag_cleared', sheet_bales: 1, audited_at: at('2026-12-28') })];
  const s = f.snapshot(LIST, stale);
  assert.equal(s.complete, true);
  assert.deepEqual(s.recount, []);
  assert.equal(s.designs[1].superseded, false);
});

test('complete: an old-stock row of a design is not a matching count; design codes match without regard to case', () => {
  const rows = [count('9006', '2026-12-21'), row({ design: '9018', result: 'new_design', audited_at: at('2026-12-22') })];
  assert.equal(f.snapshot(LIST, rows).complete, false);
  const lower = [{ design: 'ab-1', fullBales: 1, looseThans: 0 }];
  assert.equal(f.snapshot(lower, [count('AB-1', '2026-12-21')]).complete, true);
});

/* ── owed ─────────────────────────────────────────────────────────── */

test('owed: a request until a PDF is sent; a send-back asks the sender again; a closing ends it', () => {
  const r = req('2026-12-24');
  let st = f.pdfState([r]);
  assert.equal(st.owed, true);
  assert.equal(st.asked, '4242');
  assert.equal(st.owedBy, r);

  const s1 = sub('2026-12-24', '4343');
  st = f.pdfState([r, s1]);
  assert.equal(st.owed, false);
  assert.equal(st.asked, '');
  assert.equal(st.settle, s1);
  assert.equal(st.goodSub, s1);

  const b = back('2026-12-25', s1);
  st = f.pdfState([r, s1, b]);
  assert.equal(st.owed, true);
  assert.equal(st.asked, '4343', 'the person who sent it is asked again');
  assert.equal(st.owedBy, b);
  assert.equal(st.settle, null);
  assert.equal(st.goodSub, null, 'a submission that was sent back does not stand');
  assert.equal(st.lastSub, s1);
  assert.equal(st.request, r, 'the same request: a send-back opens no new week');

  const s2 = sub('2026-12-26', '4343');
  st = f.pdfState([r, s1, b, s2]);
  assert.equal(st.owed, false);
  assert.equal(st.goodSub, s2);

  st = f.pdfState([r, closed('2026-12-27')]);
  assert.equal(st.owed, false);
  assert.equal(st.settle.result, 'pdf_closed');
  assert.equal(st.goodSub, null);
});

test('owed: the rows are read in the order they were written, whatever order they arrive in', () => {
  const r = req('2026-12-24');
  const s1 = sub('2026-12-24');
  const r2 = req('2026-12-31');
  for (const order of [[r, s1, r2], [r2, s1, r], [s1, r2, r]]) {
    const st = f.pdfState(order);
    assert.equal(st.request, r2);
    assert.equal(st.owed, true);
    assert.equal(st.last, r2);
  }
  assert.deepEqual(f.pdfState([]), { rows: [], request: null, owed: false, owedBy: null, asked: '', settle: null, lastSub: null, goodSub: null, last: null });
});

/* ── the weekly day ───────────────────────────────────────────────── */

test('the next request day: every 7 days from the day the request was opened, the first one after it was settled', () => {
  const opened = '2026-12-24'; // a Thursday
  const R = dayNo(opened);
  const next = (pdfRows, period = 7) => f.nextRequestDay(f.pdfState(pdfRows), period, dayNo('2027-02-01'));
  const day = (n) => isoOf(n);

  assert.equal(next([]), null, 'never asked: no floor');
  assert.equal(day(next([req(opened), sub(opened)])), '2026-12-31', 'sent the same day: the next Thursday');
  assert.equal(day(next([req(opened), sub('2026-12-30')])), '2026-12-31', 'sent six days late: still the next Thursday');
  assert.equal(day(next([req(opened), sub('2026-12-31')])), '2027-01-07', 'sent on the Thursday itself: the one after');
  assert.equal(day(next([req(opened), sub('2027-01-03')])), '2027-01-07', 'ten days late');
  assert.equal(day(next([req(opened), sub('2027-01-08')])), '2027-01-14', 'fifteen days late');
  assert.equal(day(next([req(opened), closed('2026-12-27')])), '2026-12-31', 'closed on day 3');
  assert.equal(day(next([req(opened), closed('2027-01-02')])), '2027-01-07', 'closed on day 9');
  assert.equal(day(next([req(opened)])), '2026-12-31', 'still owed: the floor is the next Thursday (a new request also needs nothing owed)');
  // a send-back does not move the week; the second PDF settles it
  const s1 = sub(opened);
  assert.equal(day(next([req(opened), s1, back('2026-12-25', s1), sub('2026-12-26')])), '2026-12-31');
  // other periods
  assert.equal(next([req(opened), sub(opened)], 0), null, 'period 0: no floor');
  assert.equal(day(next([req(opened), sub(opened)], 1)), '2026-12-25');
  assert.equal(day(next([req(opened), sub('2026-12-28')], 1)), '2026-12-29');
  assert.equal(day(next([req(opened), sub(opened)], 30)), isoOf(R + 30));
});

test('the next request day: a request whose time cannot be read sets no floor', () => {
  const todayNo = dayNo('2027-01-10');
  // counted as "today" on every day it would push the next request away for ever
  const st = f.pdfState([req('2026-12-24', '4242', { audited_at: 'garbled' }), sub('2026-12-24', '4242', { audited_at: 'garbled too' })]);
  assert.equal(f.nextRequestDay(st, 7, todayNo), null);
  assert.deepEqual(ask(both(), st.rows, '2027-01-10'), { open: true, ask: '4242' }, 'the store is asked as soon as it is complete');
  // a readable request and a PDF whose time cannot be read: the week counts from the request
  const st2 = f.pdfState([req('2026-12-24'), sub('2026-12-24', '4242', { audited_at: '' })]);
  assert.equal(isoOf(f.nextRequestDay(st2, 7, todayNo)), '2026-12-31');
});

/* ── when a request is opened ─────────────────────────────────────── */

test('first request: asked as soon as the store is complete, but not for counts older than 14 days', () => {
  assert.deepEqual(ask(both(), [], '2026-12-24'), { open: true, ask: '4242' });
  assert.equal(ask(both(), [], '2027-01-07').open, true, '14 days after the newest count: still asked');
  assert.deepEqual(ask(both(), [], '2027-01-08'), { open: false, why: 'stale' });
  assert.deepEqual(ask([count('9006', '2026-12-21')], [], '2026-12-24'), { open: false, why: 'incomplete' });
  assert.deepEqual(ask(both(), [], '2026-12-24', f.parseSettings({ AUDIT_FINAL_PDF: 0 })), { open: false, why: 'off' });
});

test('one request at a time: nothing is opened while a PDF is owed', () => {
  assert.deepEqual(ask(both(), [req('2026-12-24')], '2027-01-20'), { open: false, why: 'owed' });
  const s1 = sub('2026-12-24');
  assert.deepEqual(ask(both(), [req('2026-12-24'), s1, back('2026-12-25', s1)], '2027-01-20'), { open: false, why: 'owed' });
});

test('inside the week nothing is asked, however often the store drops and returns to 100%', () => {
  const pdf = [req('2026-12-24'), sub('2026-12-24')];
  // a design is counted again on Monday the 28th (a NEW count after the PDF): still nothing before Thursday
  const counts = [...both(), count('9006', '2026-12-28')];
  for (const today of ['2026-12-25', '2026-12-28', '2026-12-30']) {
    const d = ask(counts, pdf, today);
    assert.equal(d.open, false, today);
    assert.equal(d.why, 'week');
    assert.equal(isoOf(d.next), '2026-12-31');
  }
});

test('EVERY WEEK: on its day a store at 100% is asked even when nothing was sold or counted since the last PDF', () => {
  const pdf = [req('2026-12-24'), sub('2026-12-24')];
  const quiet = both(); // nothing counted after 24 Dec
  assert.equal(ask(quiet, pdf, '2026-12-30').open, false);
  assert.deepEqual(ask(quiet, pdf, '2026-12-31'), { open: true, ask: '4242' });
  // weeks later, still nothing counted: the counts are 28 days old, and the store is asked all the same
  const pdf2 = [...pdf, req('2026-12-31'), sub('2026-12-31'), req('2027-01-07'), sub('2027-01-07'), req('2027-01-14'), sub('2027-01-14')];
  assert.deepEqual(ask(quiet, pdf2, '2027-01-21'), { open: true, ask: '4242' });
  assert.equal(ask(quiet, pdf2, '2027-01-20').why, 'week');
});

test('on its day a store below 100% waits, and is asked as soon as a count completes it', () => {
  const pdf = [req('2026-12-24'), sub('2026-12-24')];
  const sold = [{ design: '9006', fullBales: 0, looseThans: 2 }, LIST[1]]; // 9006 moved
  assert.deepEqual(ask(both(), pdf, '2026-12-31', WEEK, sold), { open: false, why: 'incomplete' });
  // counted again on Saturday 2 Jan by 4343: asked that day, and that person is asked
  const recount = [...both(), row({ design: '9006', sheet_bales: 0, sheet_bundles: 2, counted_bales: 0, counted_bundles: 2, auditor: '4343', audited_at: at('2027-01-02') })];
  assert.deepEqual(ask(recount, pdf, '2027-01-02', WEEK, sold), { open: true, ask: '4343' });
});

test('a PDF sent late is followed by the next request on the store\'s next weekly day, never the next morning', () => {
  const late = [req('2026-12-24'), sub('2027-01-03')]; // ten days late (a Sunday)
  const d = ask(both(), late, '2027-01-04');
  assert.equal(d.open, false);
  assert.equal(isoOf(d.next), '2027-01-07');
  assert.equal(ask(both(), late, '2027-01-06').open, false);
  assert.equal(ask(both(), late, '2027-01-07').open, true);
});

test('a request closed without a PDF is that week\'s request: the next one comes on the next weekly day', () => {
  const pdf = [req('2026-12-24'), closed('2026-12-27')];
  assert.equal(ask(both(), pdf, '2026-12-28').why, 'week');
  assert.equal(ask(both(), pdf, '2026-12-31').open, true);
});

test('period 0: at every return to 100%, and only with a count newer than the last PDF row', () => {
  const every = f.parseSettings({ AUDIT_PDF_EVERY_DAYS: 0 });
  const pdf = [req('2026-12-24'), sub('2026-12-24')];
  assert.deepEqual(ask(both(), pdf, '2026-12-25', every), { open: false, why: 'no_new_count' });
  const counts = [...both(), count('9006', '2026-12-25')];
  assert.deepEqual(ask(counts, pdf, '2026-12-25', every), { open: true, ask: '4242' });
  // a count made BEFORE a late PDF is covered by it
  const pdfLate = [req('2026-12-24'), sub('2026-12-26')];
  assert.equal(ask(counts, pdfLate, '2026-12-27', every).why, 'no_new_count');
  assert.equal(ask(counts, pdfLate, '2027-02-01', every).why, 'no_new_count');
});

test('a longer period set by the owner is not blocked by the 14-day rule (first request)', () => {
  const monthly = f.parseSettings({ AUDIT_PDF_EVERY_DAYS: 30 });
  assert.equal(ask(both(), [], '2027-01-20', monthly).open, true, '27 days old, the limit is 37');
  assert.equal(ask(both(), [], '2027-02-05', monthly).why, 'stale');
});

/* ── who is asked ─────────────────────────────────────────────────── */

test('the person asked is the sender of the newest count the store stands on', () => {
  const snap = f.snapshot(LIST, both('2026-12-21', '2026-12-24', '4343'));
  assert.equal(f.personToAsk(snap, f.pdfState([]), canAsk), '4343');
  // that person can no longer be asked: the next newest counter
  assert.equal(f.personToAsk(snap, f.pdfState([]), (id) => id === '4242'), '4242');
  // nobody who counted can be asked: the person who sent the last PDF
  assert.equal(f.personToAsk(snap, f.pdfState([req('2026-12-24'), sub('2026-12-24', '777')]), (id) => id === '777'), '777');
  // nobody at all
  assert.equal(f.personToAsk(snap, f.pdfState([]), () => false), '');
  // a count sent under a name that is not a Telegram id is never asked
  const named = f.snapshot(LIST, [count('9006', '2026-12-21'), count('9018', '2026-12-24', { auditor: 'auto' })]);
  assert.equal(f.personToAsk(named, f.pdfState([]), canAsk), '4242');
});

test('usable: only a Telegram id that may still use the bot', () => {
  assert.equal(f.usable('4242'), true);
  assert.equal(f.usable('777'), true);
  assert.equal(f.usable('999999'), false, 'not a bot user');
  assert.equal(f.usable('auto'), false);
  assert.equal(f.usable(''), false);
  assert.equal(f.usable(null), false);
});

/* ── who may send ─────────────────────────────────────────────────── */

test('who may send: the person asked, and anyone whose count the store stands on', () => {
  const counts = both('2026-12-21', '2026-12-24', '4343'); // 4242 counted 9006, 4343 counted 9018
  const snap = f.snapshot(LIST, counts);
  assert.deepEqual([...f.counters(snap)].sort(), ['4242', '4343']);
  const st = f.pdfState([req('2026-12-24', '4343')]);
  assert.equal(f.mayAttach('4343', st, snap), true, 'the person asked');
  assert.equal(f.mayAttach('4242', st, snap), true, 'counted a design the store stands on');
  assert.equal(f.mayAttach('777', st, snap), false, 'an admin who did not count');
  assert.equal(f.mayAttach('888', st, snap), false);
  assert.equal(f.mayAttach('4242', f.pdfState([]), snap), false, 'nothing is owed');
});

test('who may send: in a later week, with nothing counted since, the same people may send', () => {
  // every week: the request of 31-Dec needs no new count, so "since the last PDF" would shut the counters out
  const counts = both('2026-12-21', '2026-12-24', '4343');
  const snap = f.snapshot(LIST, counts);
  const st = f.pdfState([req('2026-12-24', '4343'), sub('2026-12-24', '4343'), req('2026-12-31', '4343')]);
  assert.equal(f.mayAttach('4343', st, snap), true, 'asked again this week');
  assert.equal(f.mayAttach('4242', st, snap), true, 'the store still stands on the count of 9006');
  assert.equal(f.mayAttach('777', st, snap), false);
});

test('who may send: a count that was overtaken, or of a design that left the store, is nobody\'s any more', () => {
  const st = f.pdfState([req('2026-12-31', '4343')]);
  // 4343 counted 9006 again later: 4242's count of it no longer stands
  const overtaken = [...both('2026-12-21', '2026-12-24', '4343'), count('9006', '2026-12-30', { auditor: '4343' })];
  assert.equal(f.mayAttach('4242', st, f.snapshot(LIST, overtaken)), false);
  // 4242's only count is of a design the store no longer holds
  const gone = [count('9006', '2026-12-21', { auditor: '4343' }), count('9018', '2026-12-24', { auditor: '4343' }), count('8001', '2026-06-01')];
  assert.equal(f.mayAttach('4242', st, f.snapshot(LIST, gone)), false);
  assert.deepEqual([...f.counters(f.snapshot(LIST, gone))], ['4343']);
  // a later count of the design that did NOT match takes the design away from its counter
  const missed = [...both('2026-12-21', '2026-12-24', '4343'), row({ design: '9006', result: 'mismatch', sheet_bales: 1, auditor: '4343', audited_at: at('2026-12-30') })];
  assert.equal(f.mayAttach('4242', st, f.snapshot(LIST, missed)), false);
});

test('who may send: stock that moved after the request does not shut a counter out', () => {
  // 9006 was counted at 1 bale; a bale was sold since, so the figure no longer matches the stock
  const counts = both('2026-12-21', '2026-12-24', '4343');
  const moved = [{ design: '9006', fullBales: 0, looseThans: 3 }, { design: '9018', fullBales: 1, looseThans: 0 }];
  const snap = f.snapshot(moved, counts);
  assert.equal(snap.complete, false);
  const st = f.pdfState([req('2026-12-24', '4343')]);
  assert.equal(f.mayAttach('4242', st, snap), true, 'the PDF that is owed is still theirs to send');
});

test('who may send: after a send-back the person who sent it may always send again', () => {
  const snap = f.snapshot(LIST, both());
  const s1 = sub('2026-12-24', '4343');
  const st = f.pdfState([req('2026-12-24', '4242'), s1, back('2026-12-25', s1)]);
  assert.equal(st.asked, '4343');
  assert.equal(f.mayAttach('4343', st, snap), true, 'asked again, though 4343 counted nothing');
  assert.equal(f.mayAttach('4242', st, snap), true, 'the store stands on the counts of 4242');
});

/* ── small things ─────────────────────────────────────────────────── */

test('a store tag is stable, ignores case and spaces at the ends, and tells stores apart', () => {
  assert.equal(f.storeTag('Kano office'), f.storeTag('  kano OFFICE '));
  assert.notEqual(f.storeTag('Kano office'), f.storeTag('Kano  office'));
  assert.notEqual(f.storeTag('IDUMOTA'), f.storeTag('Lagos'));
  assert.match(f.storeTag('A very long store name that goes on and on and on'), /^[0-9a-f]{8}$/);
});

test('a note that is not this step\'s JSON reads as nothing', () => {
  assert.deepEqual(f.noteOf({ note: '' }), {});
  assert.deepEqual(f.noteOf({ note: 'attempt 1 · sizes 6+5+5' }), {});
  assert.deepEqual(f.noteOf({ note: '{broken' }), {});
  assert.deepEqual(f.noteOf({ note: '[1,2]' }), {});
  assert.deepEqual(f.noteOf({ note: '{"pdf":1,"ask":"4242"}' }), { pdf: 1, ask: '4242' });
  assert.deepEqual(f.noteOf(null), {});
});

test('a file record keeps the reference, a short name and the size', () => {
  const long = `${'x'.repeat(200)}.pdf`;
  const r = f.fileRecord({ file_id: 'FID', file_unique_id: 'UID', file_name: long, file_size: 1234 });
  assert.equal(r.id, 'FID');
  assert.equal(r.u, 'UID');
  assert.equal(r.name.length, 60);
  assert.equal(r.size, 1234);
  assert.equal(f.fileRecord({ file_id: 'FID' }).name, 'file.pdf');
  assert.equal(f.fileRecord({ file_id: 'FID' }).u, 'FID', 'no unique id: the reference stands in');
  assert.equal(f.fileRecord({ file_id: 'F', file_name: 'a\nb.pdf' }).name, 'a b.pdf');
});

test('the rows of a store are split by store, without regard to case, into counts and PDF rows', () => {
  const rows = [count('9006', '2026-12-21'), req('2026-12-24'), count('1', '2026-12-21', { warehouse: 'IDUMOTA' }), req('2026-12-24', '1', { warehouse: 'KANO OFFICE' })];
  const { counts, pdf } = f.splitStore(rows, 'kano office');
  assert.equal(counts.length, 1);
  assert.equal(pdf.length, 2);
  assert.equal(f.splitStore(rows, 'Lagos').counts.length, 0);
});
