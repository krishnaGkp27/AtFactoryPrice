'use strict';
/**
 * TRF-25 — the customer, the reason and the date on a transfer: the pure
 * module every card, notice and list reads. Names, stores and days are made
 * up. The example calendar is the one of the signed-off layout: raised
 * 11 December, needed by 14 December.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const tp = require('../../../src/services/transferPurpose');

const TODAY = '2026-12-11';
const base = (extra = {}) => ({
  action: 'transfer_stock', from: 'Lagos', to: 'Kano office',
  lines: [{ design: '9006', shade: '3', qty: 3 }, { design: '9006', shade: '5', qty: 2 }, { design: '44200', shade: '', qty: 2 }],
  dispatcher: 'd1', receiver: 'r1', stage: 'requested', ...extra,
});
const named = (extra = {}) => base({ purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: '2026-12-14', ...extra });
const row = (aj, extra = {}) => ({ requestId: 'TR-20261211-001', user: '4242', status: 'pending', createdAt: '2026-12-11T08:00:00.000Z', actionJSON: aj, ...extra });
const BALES = ['801', '802', '803', '804', '805', '806', '807'];

test('days: only a real YYYY-MM-DD day is a day', () => {
  assert.equal(tp.isDay('2026-12-14'), true);
  assert.equal(tp.isDay('2026-02-30'), false);
  assert.equal(tp.isDay('14-12-2026'), false);
  assert.equal(tp.isDay(''), false);
  assert.equal(tp.isDay(null), false);
  assert.equal(tp.addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(tp.dayNo('2026-12-14') - tp.dayNo('2026-12-11'), 3);
  assert.equal(tp.dayMonth('2026-12-14'), '14-Dec');
  assert.equal(tp.weekday('2026-12-14'), 'Mon');
});

test('the Lagos day of an instant: 23:30 UTC is already the next day in Lagos', () => {
  assert.equal(tp.lagosDayOf('2026-12-13T23:30:00.000Z'), '2026-12-14');
  assert.equal(tp.lagosDayOf('2026-12-13T17:00:00.000Z'), '2026-12-13');
  assert.equal(tp.lagosDayOf('2026-12-13'), '2026-12-13');
  assert.equal(tp.lagosDayOf('not a time'), '');
  assert.equal(tp.lagosDayOf(''), '');
});

test('fieldsFrom keeps only the facts a transfer may carry', () => {
  assert.deepEqual(tp.fieldsFrom({}), {});
  assert.deepEqual(tp.fieldsFrom({ expectedOn: '2026-12-14' }), {}, 'a date alone, with no purpose, is not a fact');
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'stock' }, customer: 'X', customerId: 'CUST-1' }), { purpose: { code: 'stock' } });
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'stock' }, expectedOn: '2026-12-18' }), { purpose: { code: 'stock' }, expectedOn: '2026-12-18' });
  assert.deepEqual(
    tp.fieldsFrom({ purpose: { code: 'Customer', junk: 1 }, customer: ' Sample Buyer Ltd ', customerId: ' CUST-0042 ', expectedOn: '2026-12-14', stage: 'x', lines: [] }),
    { purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: '2026-12-14' },
  );
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'customer' } }), { purpose: { code: 'customer' } }, 'a customer to be named');
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'customer' }, customer: 'Name only' }), { purpose: { code: 'customer' } }, 'a name with no id is not a customer');
  assert.deepEqual(
    tp.fieldsFrom({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting', x: 1 }, customerRequestId: 'req-1' }),
    { purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' }, customerRequestId: 'req-1' },
  );
  assert.deepEqual(
    tp.fieldsFrom({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd' } }),
    { purpose: { code: 'customer' } }, 'a waiting name with no request to wait on is a customer to be named',
  );
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'other', label: '  Shop   display ' } }), { purpose: { code: 'other', label: 'Shop display' } });
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'whatever' } }), {}, 'a reason with no label is nothing');
  assert.deepEqual(tp.fieldsFrom({ purpose: { code: 'stock' }, expectedOn: '2026-13-40' }), { purpose: { code: 'stock' } });
});

test('reasons from Settings: one per line or semicolon, no repeat, at most six', () => {
  assert.deepEqual(tp.reasonsFrom(''), []);
  assert.deepEqual(tp.reasonsFrom('0'), []);
  assert.deepEqual(tp.reasonsFrom('Shop display\n🎪 Trade fair; shop display'), [
    { code: 'other', label: 'Shop display' }, { code: 'other', label: '🎪 Trade fair' },
  ]);
  assert.equal(tp.reasonsFrom('a;b;c;d;e;f;g;h').length, 6);
  assert.equal(tp.reasonText('Shop display'), '📝 Shop display');
  assert.equal(tp.reasonText('🎪 Trade fair'), '🎪 Trade fair');
});

test('the state of the customer', () => {
  assert.equal(tp.customerState(base()), null);
  assert.equal(tp.customerState(base({ purpose: { code: 'stock' } })), null);
  assert.equal(tp.customerState(named()), 'named');
  assert.equal(tp.customerState(base({ purpose: { code: 'customer' } })), 'to_name');
  assert.equal(tp.customerState(base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'waiting' } })), 'waiting');
  assert.equal(tp.customerState(base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'refused' } })), 'refused');
  assert.equal(tp.canBeNamed(named()), false);
  assert.equal(tp.canBeNamed(base({ purpose: { code: 'customer' } })), true);
  assert.equal(tp.canBeNamed(base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'refused' } })), true);
  assert.equal(tp.canBeNamed(base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'waiting' } })), false);
  assert.equal(tp.canBeNamed(base({ purpose: { code: 'stock' } })), false);
  assert.equal(tp.hasFacts(base()), false);
  assert.equal(tp.hasFacts(base({ purpose: { code: 'stock' } })), true);
});

test('a row raised before TRF-25 prints nothing anywhere', () => {
  const r = row(base());
  assert.deepEqual(tp.linesOf(r, { today: TODAY }), []);
  assert.equal(tp.shortOf(r, { today: TODAY }), '');
  assert.equal(tp.tailOf(r, TODAY), '');
  assert.equal(tp.heldSentence(base()), '');
  assert.deepEqual(tp.lateOf(r, '2027-01-01'), { late: false, days: 0 });
});

test('the two lines of the signed-off layout', () => {
  assert.deepEqual(tp.lines(named(), { today: TODAY }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · in 3d']);
  assert.deepEqual(tp.lines(named(), { today: '2026-12-13' }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · tomorrow']);
  assert.deepEqual(tp.lines(named(), { today: '2026-12-14' }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · today']);
  assert.deepEqual(tp.lines(named(), { today: '2026-12-15' }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · ⚠️ 1d late']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'customer' }, expectedOn: '2026-12-14' }), { today: TODAY }),
    ['👤 For a customer · to be named', '📅 Needed by *14-Dec-2026* · in 3d']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' }, expectedOn: '2026-12-14' }), { today: TODAY }),
    ['👤 For *New Trader Ltd*', '🆕 New customer · waiting for approval', '📅 Needed by *14-Dec-2026* · in 3d']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'refused' }, expectedOn: '2026-12-14' }), { today: TODAY }),
    ['👤 For *New Trader Ltd*', '⚠️ Not approved as a customer', '📅 Needed by *14-Dec-2026* · in 3d']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'stock' } }), { today: TODAY }), ['🏬 Stock for the store']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'stock' }, expectedOn: '2026-12-18' }), { today: TODAY }),
    ['🏬 Stock for the store', '📅 Needed by *18-Dec-2026* · in 7d']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'other', label: 'Shop display' } }), { today: TODAY }), ['📝 Shop display']);
});

test('a reader who is not on the transfer never reads the name', () => {
  assert.deepEqual(tp.lines(named(), { today: TODAY, seesName: false }), ['👤 For a customer', '📅 Needed by *14-Dec-2026* · in 3d']);
  assert.deepEqual(tp.lines(named(), { today: TODAY, seesName: false, other: true }), ['👤 For another customer', '📅 Needed by *14-Dec-2026* · in 3d']);
  const waiting = base({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' } });
  assert.deepEqual(tp.lines(waiting, { today: TODAY, seesName: false }), ['👤 For a customer']);
  assert.deepEqual(tp.lines(base({ purpose: { code: 'customer' } }), { today: TODAY, seesName: false }), ['👤 For a customer · to be named']);
  assert.equal(tp.short(named(), { today: TODAY, seesName: false }), '👤 a customer · 📅 14-Dec · in 3d');
});

test('a name with Markdown characters is delivered, and reads as it was typed', () => {
  // Telegram's legacy Markdown honours no escape INSIDE *bold* or _italic_:
  // a name is printed raw in bold, or plain and escaped when it holds a star.
  const { parse } = require('../../helpers/telegramMarkdown');
  const NAME = 'A_B *Stores* [Kano]`';
  const aj = named({ customer: NAME });
  const [first] = tp.lines(aj, { today: TODAY });
  assert.equal(first, '👤 For customer A\\_B \\*Stores\\* \\[Kano]\\`');
  assert.equal(parse(first).text, `👤 For customer ${NAME}`);
  const short = tp.short(aj, { today: TODAY });
  assert.equal(parse(short).text.startsWith(`👤 ${NAME} · 📅 14-Dec`), true);

  // No star in the name: bold, and nothing escaped inside it.
  const pend = base({ purpose: { code: 'customer' }, customerPending: { name: 'New_Trader', state: 'waiting' }, customerRequestId: 'REQ-1' });
  assert.equal(tp.lines(pend, { today: TODAY })[0], '👤 For *New_Trader*');
  assert.deepEqual(parse(tp.lines(pend, { today: TODAY })[0]), { text: '👤 For New_Trader', entities: [{ type: 'bold', text: 'New_Trader' }] });
  assert.equal(tp.short(pend, { today: TODAY }), '👤 New\\_Trader 🆕');
  assert.equal(parse(tp.short(pend, { today: TODAY })).text, '👤 New_Trader 🆕');

  assert.equal(tp.lines(base({ purpose: { code: 'other', label: 'Fair_2026' } }), { today: TODAY })[0], '📝 Fair\\_2026');

  // A store name with an underscore: the sentence is printed plain, never half italic.
  const held = tp.heldSentence(named({ to: 'Kano_office' }));
  assert.equal(held, 'Nothing is held: the supply can be raised at Kano\\_office now.');
  assert.equal(parse(held).text, 'Nothing is held: the supply can be raised at Kano_office now.');
  assert.equal(tp.heldSentence(named()), '_Nothing is held: the supply can be raised at Kano office now._');

  assert.equal(tp.bold('A*B'), 'A\\*B');
  assert.equal(tp.bold('A_B'), '*A_B*');
  assert.equal(tp.italic('a_b'), 'a\\_b');
  assert.equal(tp.italic('a*b'), '_a*b_');
  assert.equal(tp.bold(''), '');
  for (const t of [tp.bold('A*B'), tp.bold('A_B [x] `y`'), tp.italic('a_b *c*'), tp.italic('a*b [c]')]) assert.doesNotThrow(() => parse(t));
});

test('the one short line of a notice', () => {
  assert.equal(tp.short(named(), { today: TODAY }), '👤 Sample Buyer Ltd · 📅 14-Dec · in 3d');
  assert.equal(tp.short(base({ purpose: { code: 'customer' }, expectedOn: '2026-12-14' }), { today: TODAY }), '👤 customer to be named · 📅 14-Dec · in 3d');
  assert.equal(tp.short(base({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'waiting' }, expectedOn: '2026-12-14' }), { today: TODAY }),
    '👤 New Trader Ltd 🆕 · 📅 14-Dec · in 3d');
  assert.equal(tp.short(base({ purpose: { code: 'customer' }, customerPending: { name: 'New Trader Ltd', state: 'refused' } }), { today: TODAY }),
    '👤 New Trader Ltd · ⚠️ not approved');
  assert.equal(tp.short(base({ purpose: { code: 'stock' } }), { today: TODAY }), '🏬 Stock for the store');
  assert.equal(tp.short(base({ purpose: { code: 'stock' }, expectedOn: '2026-12-18' }), { today: TODAY }), '🏬 Stock for the store · 📅 18-Dec · in 7d');
  assert.equal(tp.short(named({ expectedOn: undefined }), { today: TODAY }), '👤 Sample Buyer Ltd');
});

test('progress: nothing has moved before the dispatch is approved', () => {
  assert.deepEqual(tp.progressOf(row(named())), { open: true, status: 'pending', stage: 'requested', total: 0, toCome: 0, arrivedOn: '', arrived: false });
  const review = row(named({ stage: 'admin_review', pendingDispatch: { picks: [['801', '802', '803'], ['804', '805'], ['806', '807']] } }));
  assert.equal(tp.progressOf(review).total, 0);
  assert.equal(tp.progressOf(review).arrived, false);
  assert.deepEqual(tp.lateOf(review, '2026-12-16'), { late: true, days: 2 });
});

test('progress on the road: what is still to come', () => {
  const road = named({ stage: 'in_transit', bales: BALES });
  assert.deepEqual(tp.progressOf(row(road)), { open: true, status: 'pending', stage: 'in_transit', total: 7, toCome: 7, arrivedOn: '', arrived: false });
  const part = named({ stage: 'in_transit', bales: BALES, receivedBales: ['801', '802', '803'], receipts: [{ on: '2026-12-13', bales: ['801', '802', '803'] }] });
  const p = tp.progressOf(row(part));
  assert.equal(p.total, 7); assert.equal(p.toCome, 4); assert.equal(p.arrived, false); assert.equal(p.arrivedOn, '2026-12-13');
  assert.deepEqual(tp.lines(part, { today: '2026-12-16', ctx: p }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · 4 of 7 still to come · ⚠️ 2d late']);
  assert.deepEqual(tp.lateOf(row(part), '2026-12-16'), { late: true, days: 2 });
  assert.equal(tp.tailOf(row(part), '2026-12-16'), ' · 👤 ⚠️ 2d late');
  // nothing received yet, the day has passed: the plain late words
  assert.equal(tp.dueWords('2026-12-14', '2026-12-16', tp.progressOf(row(road))), ' · ⚠️ 2d late');
});

test('a report that waits for an admin counts as arrived; a cancelled one does not', () => {
  const reported = named({
    stage: 'in_transit', bales: BALES, pendingReceipt: 1,
    receiptReports: [{ n: 1, on: '2026-12-13', status: 'pending', bales: BALES, all: true }],
  });
  const p = tp.progressOf(row(reported));
  assert.equal(p.toCome, 0); assert.equal(p.arrived, true); assert.equal(p.arrivedOn, '2026-12-13');
  // before the day: the countdown, as the admins' "Receipt 1 to confirm" card of the layout
  assert.equal(tp.dueWords('2026-12-14', '2026-12-13', p), ' · tomorrow');
  // after the day: judged by the day it arrived, and no longer late
  assert.equal(tp.dueWords('2026-12-14', '2026-12-16', p), ' · ✅ on time');
  assert.deepEqual(tp.lateOf(row(reported), '2026-12-16'), { late: false, days: 0 });
  assert.equal(tp.tailOf(row(reported), '2026-12-16'), ' · 👤 by 14-Dec');

  const lateReport = named({
    stage: 'in_transit', bales: BALES, pendingReceipt: 1,
    receiptReports: [{ n: 1, on: '2026-12-16', status: 'pending', bales: BALES, all: true }],
  });
  assert.equal(tp.dueWords('2026-12-14', '2026-12-17', tp.progressOf(row(lateReport))), ' · ⚠️ 2d late');

  const cancelled = named({
    stage: 'in_transit', bales: BALES, pendingReceipt: null,
    receiptReports: [{ n: 1, on: '2026-12-13', status: 'sent_back', bales: BALES, all: true }],
  });
  const c = tp.progressOf(row(cancelled));
  assert.equal(c.toCome, 7); assert.equal(c.arrived, false); assert.equal(c.arrivedOn, '');
  assert.deepEqual(tp.lateOf(row(cancelled), '2026-12-16'), { late: true, days: 2 });
});

test('the day of arrival: the last report that stood, else the last receipt, else the Lagos day it closed', () => {
  const closed = (aj, resolvedAt) => row(aj, { status: 'approved', resolvedAt });
  const viaReports = named({
    stage: 'in_transit', bales: BALES, receivedBales: BALES,
    receipts: [{ on: '2026-12-12', bales: ['801'] }, { on: '2026-12-15', bales: BALES.slice(1) }],
    receiptReports: [
      { n: 1, on: '2026-12-12', status: 'confirmed', bales: ['801'] },
      { n: 2, on: '2026-12-13', status: 'sent_back', bales: BALES.slice(1) },
      { n: 3, on: '2026-12-14', status: 'confirmed', bales: BALES.slice(1) },
    ],
  });
  assert.equal(tp.progressOf(closed(viaReports, '2026-12-15T18:00:00.000Z')).arrivedOn, '2026-12-14');
  assert.deepEqual(tp.linesOf(closed(viaReports, '2026-12-15T18:00:00.000Z'), { today: '2026-12-20' }),
    ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · ✅ on time']);
  const viaReceipts = named({ stage: 'in_transit', bales: BALES, receivedBales: BALES, receipts: [{ on: '2026-12-13' }, { on: '2026-12-16' }] });
  assert.equal(tp.progressOf(closed(viaReceipts, '2026-12-16T09:00:00.000Z')).arrivedOn, '2026-12-16');
  assert.equal(tp.shortOf(closed(viaReceipts, '2026-12-16T09:00:00.000Z'), { today: '2026-12-20' }), '👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 2d late');
  // one delivery, the receipt gate off: only the closing time is on the row
  const oneGo = named({ stage: 'in_transit', bales: BALES });
  assert.equal(tp.progressOf(closed(oneGo, '2026-12-14T23:30:00.000Z')).arrivedOn, '2026-12-15');
  assert.equal(tp.shortOf(closed(oneGo, '2026-12-14T23:30:00.000Z'), { today: '2026-12-20' }), '👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 1d late');
  assert.equal(tp.shortOf(closed(oneGo, '2026-12-13T17:00:00.000Z'), { today: '2026-12-20' }), '👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time');
});

test('a transfer that closed without arriving says nothing after the date', () => {
  const declined = row(named(), { status: 'rejected', resolvedAt: '2026-12-12T10:00:00.000Z' });
  assert.deepEqual(tp.linesOf(declined, { today: '2026-12-20' }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026*']);
  assert.equal(tp.shortOf(declined, { today: '2026-12-20' }), '👤 Sample Buyer Ltd · 📅 14-Dec');
  assert.deepEqual(tp.lateOf(declined, '2026-12-20'), { late: false, days: 0 });
  assert.equal(tp.tailOf(declined, '2026-12-20'), ' · 👤 by 14-Dec');
});

test('the tail of a list row never carries the name', () => {
  assert.equal(tp.tailOf(row(named()), TODAY), ' · 👤 by 14-Dec');
  assert.equal(tp.tailOf(row(named()), '2026-12-15'), ' · 👤 ⚠️ 1d late');
  assert.equal(tp.tailOf(row(named({ expectedOn: undefined })), TODAY), ' · 👤');
  assert.equal(tp.tailOf(row(base({ purpose: { code: 'stock' } })), TODAY), '');
  assert.equal(tp.tailOf(row(base({ purpose: { code: 'stock' }, expectedOn: '2026-12-18' })), TODAY), ' · by 18-Dec');
  assert.equal(tp.tailOf(row(base({ purpose: { code: 'stock' }, expectedOn: '2026-12-18' })), '2026-12-20'), ' · ⚠️ 2d late');
  for (const d of ['2026-12-11', '2026-12-15']) assert.equal(tp.tailOf(row(named()), d).includes('Sample'), false);
});

test('late: only an open transfer whose day has passed and whose goods are not all here', () => {
  assert.deepEqual(tp.lateOf(row(named()), '2026-12-14'), { late: false, days: 0 });
  assert.deepEqual(tp.lateOf(row(named()), '2026-12-15'), { late: true, days: 1 });
  assert.deepEqual(tp.lateOf(row(named({ expectedOn: undefined })), '2026-12-30'), { late: false, days: 0 });
  assert.deepEqual(tp.lateOf(row(named(), { status: 'approved', resolvedAt: '2026-12-20T10:00:00Z' }), '2026-12-30'), { late: false, days: 0 });
});

test('the sentence under a received notice, for a customer only', () => {
  assert.equal(tp.heldSentence(named()), '_Nothing is held: the supply can be raised at Kano office now._');
  assert.equal(tp.heldSentence(base({ purpose: { code: 'customer' } })), '_Nothing is held: the supply can be raised at Kano office now._');
  assert.equal(tp.heldSentence(base({ purpose: { code: 'stock' } })), '');
});

test('a load that left short says so', () => {
  const short = named({ stage: 'in_transit', short: true, dispatched: [
    { design: '9006', shade: '3', requested: 3, sent: 2, bales: ['801', '802'] },
    { design: '9006', shade: '5', requested: 2, sent: 2, bales: ['804', '805'] },
    { design: '44200', shade: '', requested: 2, sent: 2, bales: ['806', '807'] },
  ] });
  assert.equal(tp.shortSentLine(short), '⚠️ 6 of 7 bales sent · 1 not sent');
  const whole = named({ stage: 'in_transit', dispatched: [{ requested: 3, sent: 3 }, { requested: 2, sent: 2 }, { requested: 2, sent: 2 }] });
  assert.equal(tp.shortSentLine(whole), '');
  assert.equal(tp.shortSentLine(named()), '');
  const logged = (sent) => ({ dispatched: [
    { design: '9006', shade: '3', requested: 3, sent: sent[0] }, { design: '9006', shade: '5', requested: 2, sent: sent[1] }, { design: '44200', shade: '', requested: 2, sent: sent[2] },
  ] });
  const review = named({ stage: 'admin_review', pendingDispatch: { picks: [['801', '802', '899'], ['804', '805'], ['806', '807']], ...logged([2, 2, 2]) } });
  assert.equal(tp.shortLoggedLine(review), '⚠️ 6 of 7 bales logged · 1 short', 'counted from what the dispatch resolved, not from the ticks');
  assert.equal(tp.shortLoggedLine(named({ stage: 'admin_review', pendingDispatch: logged([3, 2, 2]) })), '');
  assert.equal(tp.shortLoggedLine(named()), '');
  const older = base({ lines: [{ design: '9006', shade: '3', qty: 3 }], stage: 'admin_review', pendingDispatch: { bales: ['801', '802'] } });
  assert.equal(tp.shortLoggedLine(older), '⚠️ 2 of 3 bales logged · 1 short', 'a parked dispatch with no resolved lines is counted from its bales');
});

test('the four one-tap days of the date step, each with its date', () => {
  assert.deepEqual(tp.quickDays(TODAY).map((d) => d.label), [
    '📅 Today (11-Dec-2026)', '📅 Tomorrow (12-Dec-2026)', '📅 In 3 days (Mon 14-Dec-2026)', '📅 In 1 week (Fri 18-Dec-2026)',
  ]);
  assert.deepEqual(tp.quickDays(TODAY).map((d) => [d.k, d.iso]), [[0, '2026-12-11'], [1, '2026-12-12'], [3, '2026-12-14'], [7, '2026-12-18']]);
});

test('a day the date step may take: today or later, at most the limit ahead', () => {
  assert.equal(tp.validExpected('2026-12-11', TODAY, 60), true);
  assert.equal(tp.validExpected('2026-12-10', TODAY, 60), false);
  assert.equal(tp.validExpected('2027-02-09', TODAY, 60), true);
  assert.equal(tp.validExpected('2027-02-10', TODAY, 60), false);
  assert.equal(tp.validExpected('2026-12-40', TODAY, 60), false);
  assert.equal(tp.validExpected('2026-12-20', TODAY, 0), true, 'a limit of 0 or junk is the default of 60');
  assert.equal(tp.validExpected('2026-12-20', TODAY, 5), false);
});

test('a second order without an admin: only between two different customers on the list', () => {
  const onList = (id) => ['CUST-0042', 'CUST-0007', 'CUST-0009'].includes(String(id).toUpperCase());
  const open = (id, aj) => ({ requestId: id, status: 'pending', createdAt: `2026-12-11T0${id.slice(-1)}:00:00Z`, actionJSON: aj });
  const forX = open('TR-20261211-001', named());
  const mineY = named({ customer: 'Arewa Stores', customerId: 'CUST-0007' });

  assert.deepEqual(tp.secondOrder(mineY, [forX], onList), { allowed: true, shown: forX, why: '' });
  // the same customer: refused, and that order is the one shown
  const r1 = tp.secondOrder(named({ customerId: 'cust-0042' }), [forX], onList);
  assert.equal(r1.allowed, false); assert.equal(r1.why, 'same_customer'); assert.equal(r1.shown, forX);
  // mine is store stock, or a customer not named, waiting or refused
  for (const mine of [
    base({ purpose: { code: 'stock' } }), base(), base({ purpose: { code: 'customer' } }),
    base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'waiting' } }),
    base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'refused' } }),
    named({ customerId: 'CUST-9999' }),
  ]) {
    const r = tp.secondOrder(mine, [forX], onList);
    assert.equal(r.allowed, false); assert.equal(r.why, 'not_for_a_listed_customer'); assert.equal(r.shown, forX);
  }
  // the open one is store stock, has no reason, or names nobody on the list
  for (const aj of [
    base({ purpose: { code: 'stock' } }), base(), base({ purpose: { code: 'customer' } }),
    base({ purpose: { code: 'customer' }, customerPending: { name: 'N', state: 'waiting' } }),
    named({ customerId: 'CUST-GONE' }),
  ]) {
    const twin = open('TR-20261211-001', aj);
    const r = tp.secondOrder(mineY, [twin], onList);
    assert.equal(r.allowed, false); assert.equal(r.why, 'open_order_not_for_a_listed_customer'); assert.equal(r.shown, twin);
  }
  // several open orders: every one is looked at
  const forZ = open('TR-20261211-002', named({ customer: 'City Fabrics', customerId: 'CUST-0009' }));
  const stock = open('TR-20261211-003', base({ purpose: { code: 'stock' } }));
  assert.equal(tp.secondOrder(mineY, [forX, forZ], onList).allowed, true);
  const r2 = tp.secondOrder(mineY, [forX, forZ, stock], onList);
  assert.equal(r2.allowed, false); assert.equal(r2.shown, stock, 'the oldest order that refuses is shown');
  const sameLater = open('TR-20261211-004', named({ customer: 'Arewa Stores', customerId: 'CUST-0007' }));
  const r3 = tp.secondOrder(mineY, [forX, stock, sameLater], onList);
  assert.equal(r3.why, 'same_customer'); assert.equal(r3.shown, sameLater, 'the order for the same customer is shown first');
  assert.deepEqual(tp.secondOrder(mineY, [], onList), { allowed: false, shown: null, why: 'no_open_order' });
});

test('who is on a transfer', () => {
  const r = row(named());
  assert.deepEqual(tp.seatsOf(r), { requester: '4242', dispatcher: 'd1', receiver: 'r1' });
  for (const u of ['4242', 'd1', 'r1']) assert.equal(tp.isOnTransfer(r, u), true);
  assert.equal(tp.isOnTransfer(r, 'x9'), false);
  assert.equal(tp.isOnTransfer(r, ''), false);
});

test('plain(): a Markdown card as plain words, for the copy that goes out when Telegram refuses the card', () => {
  const md = '🚚 *TR-1* — _awaiting dispatch_\n*With Ab_dul to dispatch* · raised by K\\`v\n'
    + 'Dispatcher: Ab\\_dul · Receiver: Mu\\*sa\n[📸 Dispatch photo](https://drive.example/d/a_b_c/view)\n_Nothing is held for the customer._';
  assert.equal(tp.plain(md),
    '🚚 TR-1 — awaiting dispatch\nWith Ab_dul to dispatch · raised by K`v\n'
    + 'Dispatcher: Ab_dul · Receiver: Mu*sa\n📸 Dispatch photo: https://drive.example/d/a_b_c/view\nNothing is held for the customer.');
  assert.equal(tp.plain(''), '');
  assert.equal(tp.plain(null), '');
  assert.equal(tp.plain('a_b c_d'), 'a_b c_d', 'an underscore inside a word stays');
});

test('shown(): a card read the way Telegram reads it, which is what its length is measured on', () => {
  const telegramMarkdown = require('../../helpers/telegramMarkdown');
  const cards = [
    '🚚 *12Dec·01 dispatched* — bales logged\n*Lagos* → *Kano office* · 3 bale(s)\n🧵 *9006*\n • Shade 3 ×3 (801, 802, 803)',
    '👤 For customer *Sample Buyer Ltd*\n📅 Needed by *15-Dec-2026* · in 3d\n_Nothing is held for the customer._',
    'Dispatcher: Ab\\_dul · Receiver: Mu\\*sa · ref \\`x\\` · \\[note]',
    '*With Ab_dul to dispatch* · [📸 Dispatch photo](https://drive.example/d/a_b_c/view) · `TR-20261212-001`',
    '```\ncode block\n``` after',
    '[text with no link] stays as text',
    'no marks at all · 3 bale(s) · ₦ never',
    '',
  ];
  for (const c of cards) {
    const mine = tp.shown(c);
    assert.equal(mine.ok, true, c);
    assert.equal(mine.text, telegramMarkdown.parse(c).text, c);
  }
  // What Telegram refuses is refused here, and measured raw.
  for (const bad of ['*open bold', 'a _stray underscore', 'Ab_dul and *Musa*', '`code', '[link with no end', '*a* _b', 'x *y_z']) {
    assert.throws(() => telegramMarkdown.parse(bad), /can't parse entities/, bad);
    assert.deepEqual(tp.shown(bad), { text: bad, ok: false }, bad);
  }
  assert.deepEqual(tp.shown(null), { text: '', ok: true });
  // The marks are not counted: a text of 20 raw characters shows 16.
  assert.equal(tp.shown('*bold* and _slant_ x').text.length, 16);
});

test('plain(): what a refused card keeps: a name inside bold whole, a mark that never ends as a character', () => {
  assert.equal(tp.plain('*Ade _Ola*'), 'Ade _Ola', 'an underscore of a name printed in bold stays');
  assert.equal(tp.plain('Dispatcher: Ab_dul\nReceiver: *Musa*\n_Nothing is held._'), 'Dispatcher: Ab_dul\nReceiver: Musa\nNothing is held.',
    'the bare underscore that made Telegram refuse the card is kept, and the rest is still read as marks');
  assert.equal(tp.plain('*open bold'), '*open bold');
  assert.equal(tp.plain('x _y'), 'x _y');
  assert.equal(tp.plain('(_Annex) Plot_5 ward_'), '(Annex) Plot_5 ward');
  assert.equal(tp.plain('a*b*c'), 'a*b*c', 'a star inside a word is a character');
  assert.equal(tp.plain('[see](https://x.example/a_b) and `code`'), 'see: https://x.example/a_b and code');
});


/* ── TRF-26 — a load of complete bales (B) and loose thans (t) ──────────── */

// 2B + 6t of Gray and 3t of White ordered; the load in units (spec 5a).
const BT = (extra = {}) => named({
  unitMode: 'bt',
  lines: [{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 }, { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }],
  stage: 'in_transit',
  bales: ['8801', '8802'], openedBales: ['8803', '8810', '8815'],
  units: ['8801', '8802', 't#0', 't#1'],
  dispatched: [
    { design: '9031-C', shade: '3', shadeName: 'Gray', requested: 2, sent: 2, bales: ['8801', '8802'], baleThans: 10, reqThans: 6, thans: 6 },
    { design: '9031-C', shade: '1', shadeName: 'White', requested: 0, sent: 0, bales: [], baleThans: 0, reqThans: 3, thans: 3 },
  ],
  ...extra,
});

test('TRF-26 progress: counted in receipt units; what is still to come in B + t', () => {
  const p = tp.progressOf(row(BT()));
  assert.equal(p.total, 4); assert.equal(p.toCome, 4); assert.equal(p.toComeText, '2B + 9t');
  const part = BT({ receivedBales: ['8801', 't#1'], receipts: [{ on: '2026-12-13', bales: ['8801', 't#1'] }] });
  const q = tp.progressOf(row(part));
  assert.equal(q.toCome, 2); assert.equal(q.toComeText, '1B + 6t'); assert.equal(q.arrived, false);
  assert.equal(tp.dueWords('2026-12-14', '2026-12-16', q), ' · 1B + 6t still to come · ⚠️ 2d late');
  assert.deepEqual(tp.linesOf(row(part), { today: '2026-12-16' }), ['👤 For customer *Sample Buyer Ltd*', '📅 Needed by *14-Dec-2026* · 1B + 6t still to come · ⚠️ 2d late']);
  assert.deepEqual(tp.lateOf(row(part), '2026-12-16'), { late: true, days: 2 });
  // A load of loose thans alone (no complete bale): still counted, and it arrives.
  const looseOnly = BT({ bales: [], units: ['t#0'], lines: [{ design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }],
    dispatched: [{ design: '9031-C', shade: '1', shadeName: 'White', requested: 0, sent: 0, bales: [], baleThans: 0, reqThans: 3, thans: 3 }] });
  assert.equal(tp.progressOf(row(looseOnly)).total, 1);
  const here = tp.progressOf(row({ ...looseOnly, receivedBales: ['t#0'], receipts: [{ on: '2026-12-13', bales: ['t#0'] }] }));
  assert.equal(here.arrived, true); assert.equal(here.toComeText, undefined);
  assert.equal(tp.dueWords('2026-12-14', '2026-12-16', here), ' · ✅ on time');
  // A report waiting for an admin counts as arrived, units and all.
  const reported = BT({ pendingReceipt: 1, receiptReports: [{ n: 1, on: '2026-12-13', status: 'pending', bales: ['8801', '8802', 't#0', 't#1'], all: true }] });
  assert.equal(tp.progressOf(row(reported)).arrived, true);
});

test('TRF-26 short-sent and short-logged lines: worded from the difference with the order', () => {
  const ds = BT().dispatched;
  const less = BT({ differs: true, dispatched: [{ ...ds[0], sent: 1, bales: ['8801'] }, ds[1]] });
  assert.equal(tp.shortSentLine(less), '⚠️ sent 1B + 9t of 2B + 9t ordered');
  const more = BT({ differs: true, dispatched: [{ ...ds[0], thans: 8 }, ds[1]] });
  assert.equal(tp.shortSentLine(more), '⚠️ sent 2B + 11t of 2B + 9t ordered', 'more than ordered is a difference too');
  assert.equal(tp.shortSentLine(BT()), '', 'the load equals the order');
  const review = BT({ stage: 'admin_review', dispatched: undefined, units: undefined, bales: undefined,
    pendingDispatch: { mode: 'bt', dispatched: [ds[0], { ...ds[1], thans: 2 }] } });
  assert.equal(tp.shortLoggedLine(review), '⚠️ logged 2B + 8t of 2B + 9t ordered');
  assert.equal(tp.shortLoggedLine(BT({ stage: 'admin_review', dispatched: undefined, pendingDispatch: { mode: 'bt', dispatched: ds } })), '');
  // Logged the new way, but no loose thans anywhere: today's words (section 6).
  const plainBt = named({
    unitMode: 'bt', lines: [{ design: '9043-B', shade: '9', qty: 3 }], stage: 'in_transit', bales: ['8830', '8831'], units: ['8830', '8831'],
    dispatched: [{ design: '9043-B', shade: '9', requested: 3, sent: 2, bales: ['8830', '8831'], baleThans: 10, reqThans: 0, thans: 0 }], differs: true, short: true,
  });
  assert.equal(tp.shortSentLine(plainBt), '⚠️ 2 of 3 bales sent · 1 not sent');
  const p = tp.progressOf(row({ ...plainBt, receivedBales: ['8830'] }));
  assert.equal(p.toComeText, undefined, 'no B + t words for a load without loose thans');
  assert.equal(tp.dueWords('2026-12-14', '2026-12-16', p), ' · 1 of 2 still to come · ⚠️ 2d late');
});
