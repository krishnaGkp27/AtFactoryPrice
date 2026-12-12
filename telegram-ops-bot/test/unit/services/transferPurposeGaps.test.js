'use strict';
/**
 * TRF-25 — a transfer REJECTED after part of its goods arrived: its needed-by
 * line says no "on time" and no "late" once the date has passed. Names and
 * stores are made up; the days are counted from today.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const tp = require('../../../src/services/transferPurpose');
const dates = require('../../../src/utils/dates');
const fmtDate = require('../../../src/utils/formatDate');

const BALES = ['801', '802', '803', '804'];
const due = dates.lagosDayPlus(-3);
const arrived = dates.lagosDayPlus(-5);
const today = dates.lagosDayPlus(0);

const rejectedAfterPart = () => ({
  requestId: 'TR-1', user: '4242', status: 'rejected', resolvedAt: new Date().toISOString(),
  actionJSON: {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', dispatcher: 'd1', receiver: 'r1',
    purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: due,
    stage: 'in_transit', bales: BALES, receivedBales: ['801', '802'],
    receipts: [{ on: arrived, bales: ['801', '802'] }],
    receiptReports: [{ n: 1, on: arrived, status: 'confirmed', bales: ['801', '802'] }],
  },
});

test('a transfer rejected after part of it arrived prints its date with no verdict', () => {
  const row = rejectedAfterPart();
  const ctx = tp.progressOf(row);
  assert.equal(ctx.arrivedOn, arrived, 'the confirmed report still gives a day');
  assert.equal(tp.dueWords(due, today, ctx), '');
  assert.deepEqual(tp.linesOf(row, { today }), [
    '👤 For customer *Sample Buyer Ltd*',
    `📅 Needed by *${fmtDate(due)}*`,
  ]);
});
