'use strict';

/**
 * RET-8 gave the approving admin a chip with the rate this customer last paid
 * for the design. It never appeared: the step asked `approvalEvents` for a
 * function that module keeps under `_internals`, the failed call was read as
 * "no earlier sale", and the tests had put their stand-in where the step
 * looked. This test installs none: a real sale, a real return, the real step.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');
const { lastKb } = require('../helpers/charFixture');

const { than, sellThans, typedReturn, approve, credited, statusOf, createFakeBot, cb, controller } = w;
/** The look-up keeps the resolved requests for half a minute: each test starts without them. */
const reset = (rows) => { w.reset(rows); w.req('events/approvalEvents')._internals._resetRateMemo(); };
const chips = (bot) => lastKb(bot).map((b) => b.text);
/** Sell a than whose sale kept no rate anywhere: neither on its request nor on its row. */
async function sellWithNoRecord(token) {
  const sale = await sellThans([token], 0);
  const row = w.queueRow(sale.id);
  row[2] = JSON.stringify({ ...JSON.parse(row[2]), enrichment: undefined });
  w.cellsOf(token)[9] = '0';
  w.inventoryRepository.invalidateCache();
}

test('a return with no rate on its sale offers what this customer last paid; tapping it fills the credit', async () => {
  reset([than('8801', 1), than('8802', 1)]);
  await sellThans(['8802/1'], 1450);               // what Buyer One last paid for 44200
  await sellWithNoRecord('8801/1');                // the goods that come back
  const r = await typedReturn('Return 8801/1');
  const first = await approve(r.id, '777');
  assert.match(first.reply, /rate needed/);
  assert.ok(chips(first.bot).includes('1,450/yd — last paid by Buyer One'), chips(first.bot).join(' | '));
  const tap = lastKb(first.bot).find((b) => /last paid/.test(b.text)).callback_data;
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(tap, '777', 60));
  assert.match(w.textsTo(bot, '777').pop(), /1,450\/yd → credit 43,500/);
  assert.equal(credited(), 0);
  assert.equal(statusOf('8801/1'), 'sold', 'nothing moves before the approvals');
});

/** The chips of the step for `Return 8801/1`, with nothing about a last rate among them. */
async function noChip(during = (work) => work()) {
  const r = await typedReturn('Return 8801/1');
  const first = await during(() => approve(r.id, '777'));
  assert.match(first.reply, /rate needed/);
  assert.deepEqual(chips(first.bot).filter((t) => /last paid/.test(t)), []);
}

test('a customer who never bought the design before gets no such chip', async () => {
  reset([than('8801', 1)]);
  await sellWithNoRecord('8801/1');
  await noChip();
});

test('goods the sale charged nothing for: what was paid another day is not offered', async () => {
  reset([than('8801', 1), than('8802', 1)]);
  await sellThans(['8802/1'], 1450);
  await sellThans(['8801/1'], 0);
  await noChip();
});

test('approvals that cannot be read: no chip, never an older rate from the Transactions sheet', async () => {
  reset([than('8801', 1), than('8802', 1), than('8803', 1)]);
  const transactions = w.req('repositories/transactionsRepository');
  const queue = w.req('repositories/approvalQueueRepository');
  const orig = [transactions.getLast, queue.getResolved];
  await sellThans(['8803/1'], 1450);
  await sellWithNoRecord('8801/1');
  transactions.getLast = async () => [{ action: 'sell_package', customerName: 'Buyer One', design: '44200', pricePerYard: '900' }];
  try {
    await noChip(async (work) => {
      w.req('events/approvalEvents')._internals._resetRateMemo();
      queue.getResolved = async () => { throw new Error('quota'); };
      try { return await work(); } finally { queue.getResolved = orig[1]; }
    });
  } finally { [transactions.getLast, queue.getResolved] = orig; }
});
