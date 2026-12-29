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

test('a return with no rate on its sale offers what this customer last paid; tapping it fills the credit', async () => {
  reset([than('8801', 1), than('8802', 1)]);
  await sellThans(['8802/1'], 1450);               // what Buyer One last paid for 44200
  await sellThans(['8801/1'], 0);                  // the goods that come back: sold at no rate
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

test('a customer who never bought the design before gets no such chip', async () => {
  reset([than('8801', 1)]);
  await sellThans(['8801/1'], 0);
  const r = await typedReturn('Return 8801/1');
  const first = await approve(r.id, '777');
  assert.match(first.reply, /rate needed/);
  assert.deepEqual(chips(first.bot).filter((t) => /last paid/.test(t)), []);
});
