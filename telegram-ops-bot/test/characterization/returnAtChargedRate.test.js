'use strict';

/**
 * RET-9, second half (owner, 29-Dec-2026): a return is credited at the rate
 * its own sale charged — on the cards, at both approvals and in the ledger.
 *
 * The story he was told: a customer charged 43,500 for one than was credited
 * 48,000 after a later sale of the same bale, and 54,000 after a price update.
 * Every test here sells through the real executors, writes another figure over
 * the rate cell of the sold goods (what the bot itself did until that day),
 * and walks a return through the real controller: door, two admins, ledger.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const test = require('node:test');
const assert = require('node:assert/strict');
const w = require('../helpers/saleWorld');
const { lastKb } = require('../helpers/charFixture');

const { than, reset, sellThans, sellBales, overwriteRate, newPrice, typedReturn, tileReturn, approve, credited, book, requestOf, queueRow, statusOf, run } = w;
const approvalCards = w.req('services/approvalCards');
const queueRepo = w.req('repositories/approvalQueueRepository');
const movesRepo = w.req('repositories/baleMovementsRepository');

const bale = (pkg, n, o = {}) => Array.from({ length: n }, (_, i) => than(pkg, i + 1, o));
const creditLines = (text) => String(text).split('\n').filter((l) => /💰|Credit|credit/.test(l)).join('\n');
/** Raise a return as the bot did before RET-9: from the stock cells alone. */
async function raisedBefore(raise) {
  const orig = queueRepo.getAllWithRowIndex;
  queueRepo.getAllWithRowIndex = async () => [];
  try { return await raise(); } finally { queueRepo.getAllWithRowIndex = orig; }
}

test('the typed return line: 43,500 on every card and in the ledger, not the 54,000 the stock sheet reads', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450);
  await sellThans(['8801/2'], 1600, { to: 'Buyer Two', on: '2026-12-05' });
  overwriteRate(['8801/1'], 1800);
  const r = await typedReturn('Return 8801/1');
  assert.match(r.review, /43,500/);
  assert.match(r.confirm, /43,500/);
  assert.match(creditLines(r.adminCard), /💰 Buyer One 43,500 · outstanding 1,000,000 → 956,500/);
  assert.doesNotMatch(`${r.review}\n${r.confirm}\n${r.adminCard}`, /54,000|48,000|1,800/);
  assert.equal(requestOf(r.id).items[0].pricePerYard, 1450);
  const first = await approve(r.id, '777');
  assert.equal(statusOf('8801/1'), 'sold', 'one signature is not enough');
  const last = await approve(r.id, '888');
  assert.equal(statusOf('8801/1'), 'available');
  assert.equal(credited(), 43500);
  assert.deepEqual(book.credits.map((c) => [c.customer, c.pricePerYard]), [['Buyer One', 1450]]);
  assert.match(last.reply, /Credited Buyer One 43,500 \(1 than, 30 yd\)/);
  assert.doesNotMatch(first.reply + last.reply, /not the .* the approvals were given for/);
  assert.equal(requestOf(r.id).creditBooked, undefined, 'booked as signed: nothing more to store');
  assert.equal(statusOf('8801/2'), 'sold', 'the other customer\'s than is not touched');
});

test('the ↩️ Return goods tile: the same, for a whole bale whose thans were sold at two rates', async () => {
  reset(bale('8801', 3));
  await sellThans(['8801/1', '8801/2'], 1450);
  await sellThans(['8801/3'], 1500);
  overwriteRate(['8801/1', '8801/2', '8801/3'], 1800);
  const r = await tileReturn('Buyer One', '8801');
  assert.match(r.confirm, /132,000/);
  assert.match(creditLines(r.adminCard), /Credits Buyer One 132,000/);
  assert.deepEqual(requestOf(r.id).thanRates.map((t) => t.rate), [1450, 1450, 1500]);
  await approve(r.id, '777');
  const last = await approve(r.id, '888');
  assert.equal(Math.round(credited()), 132000);
  assert.match(last.reply, /Credited 132,000 to Buyer One/);
  assert.doesNotMatch(last.reply, /the approvals were given for/);
});

test('a new price between the raise and the approvals changes nothing', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1'], 1450);
  const r = await typedReturn('Return 8801/1');
  await newPrice('44200', 1800);
  await approve(r.id, '777');
  await approve(r.id, '888');
  assert.equal(credited(), 43500);
});

test('a return raised before the repair: the sale\'s rate is booked, the admins are told why, and the record says both', async () => {
  reset([...bale('8801', 1), ...bale('8802', 1)]);
  await sellThans(['8801/1'], 1450);
  await sellThans(['8802/1'], 1500, { to: 'Buyer Two' });
  overwriteRate(['8801/1'], 1600);
  const r = await raisedBefore(() => typedReturn('Return 8801, 8802'));
  assert.match(creditLines(r.adminCard), /Buyer One 48,000/);
  await approve(r.id, '777');
  const last = await approve(r.id, '888');
  assert.deepEqual(book.credits.map((c) => [c.customer, c.yards * c.pricePerYard]), [['Buyer One', 43500], ['Buyer Two', 45000]]);
  assert.match(last.reply, /⚠️ Buyer One: credited 43,500, not the 48,000 the approvals were given for — the sale charged 1,450\/yd\./);
  assert.equal((last.reply.match(/the approvals were given for/g) || []).length, 1, 'Buyer Two\'s credit is the one on the card');
  const aj = requestOf(r.id);
  const record = await approvalCards.buildCardFromActionJSON(aj, { decided: true });
  assert.match(record, /💰 Buyer One 43,500 credited \(approved for 48,000\)/);
  assert.match(record, /💰 Buyer Two 45,000(\n|$)/);
  // The tile's request the same way.
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  overwriteRate(['8801/2'], 1600);
  const t = await raisedBefore(() => tileReturn('Buyer One', '8801'));
  assert.match(creditLines(t.adminCard), /Credits Buyer One 91,500/);
  await approve(t.id, '777');
  const done = await approve(t.id, '888');
  assert.equal(credited(), 87000);
  assert.match(done.reply, /⚠️ Buyer One: credited 87,000, not the 91,500 the approvals were given for — the sale charged 1,450\/yd\./);
  assert.match(await approvalCards.buildCardFromActionJSON(requestOf(t.id), { decided: true }), /💰 Credits Buyer One 87,000 credited \(approved for 91,500\)/);
});

test('a than that is no longer sold is skipped as before, and the record says what was really credited', async () => {
  reset(bale('8801', 2));
  await sellThans(['8801/1', '8801/2'], 1450);
  const r = await typedReturn('Return 8801/1+2');
  w.cellsOf('8801/2')[7] = 'available';
  w.inventoryRepository.invalidateCache();
  await approve(r.id, '777');
  const last = await approve(r.id, '888');
  assert.equal(credited(), 43500);
  assert.match(last.reply, /Skipped: 8801\/2 \(not sold/);
  assert.doesNotMatch(last.reply, /the approvals were given for/, 'the Skipped line says it');
  assert.match(await approvalCards.buildCardFromActionJSON(requestOf(r.id), { decided: true }), /💰 Buyer One 43,500 credited \(approved for 87,000\)/);
  // One of two buyers, none of whose goods are sold any more.
  reset([...bale('8801', 1), ...bale('8802', 1)]);
  await sellThans(['8801/1'], 1450);
  await sellThans(['8802/1'], 1500, { to: 'Buyer Two' });
  const two = await typedReturn('Return 8801, 8802');
  w.cellsOf('8802/1')[7] = 'available';
  w.inventoryRepository.invalidateCache();
  await approve(two.id, '777');
  const reply = (await approve(two.id, '888')).reply;
  assert.deepEqual(book.credits.map((c) => [c.customer, c.yards * c.pricePerYard]), [['Buyer One', 43500]]);
  assert.match(reply, /Skipped: 8802\/1 \(not sold/);
  const record = await approvalCards.buildCardFromActionJSON(requestOf(two.id), { decided: true });
  assert.match(record, /💰 Buyer One 43,500(\n|$)/);
  assert.match(record, /💰 Buyer Two 0 credited \(approved for 45,000\)/);
});

test('the two older return requests, when one is still waiting', async () => {
  reset([...bale('8801', 2), ...bale('8802', 2)]);
  await sellThans(['8801/1'], 1450);
  await sellBales(['8802'], { 44200: 1500 }, { to: 'Buyer Two' });
  overwriteRate(['8801/1', '8802/1', '8802/2'], 1800);
  const one = await run({ action: 'return_than', packageNo: '8801', thanNo: 1, warehouse: 'Lagos' });
  assert.equal(one.res.ok, true);
  const two = await run({ action: 'return_package', packageNo: '8802', warehouse: 'Lagos' });
  assert.equal(two.res.ok, true);
  assert.deepEqual(book.credits.map((c) => [c.customer, c.yards, c.pricePerYard]), [['Buyer One', 30, 1450], ['Buyer Two', 60, 1500]]);
});

test('goods sold at 0: both doors and the approving admin are told so, and the admin decides the credit', async () => {
  for (const raise of [() => typedReturn('Return 8801'), () => tileReturn('Buyer One', '8801')]) {
    reset(bale('8801', 1));
    await sellThans(['8801/1'], 0); // the row keeps its list price of 1,000
    const r = await raise();
    assert.doesNotMatch(creditLines(r.adminCard), /30,000/);
    assert.match(r.adminCard, /⚠️ Sold at 0: Buyer One · 44200 · 1 than\. The admin who approves first decides the credit\./);
    assert.match(r.confirm, /⚠️ (Thans sold at 0|Sold at 0 \(these thans\)): the approving admin decides the credit\./);
    assert.doesNotMatch(r.confirm, /no rate on record/i);
    const tap = await approve(r.id, '777');
    assert.match(tap.reply, /rate needed/);
    assert.match(tap.reply, /1 than · 30 yd was sold at 0: the approved sale charged nothing\./);
    assert.match(tap.reply, /Tap ⏭ No credit for these, or type a rate per yard to credit\./);
    assert.doesNotMatch(tap.reply, /was charged, for example|no rate on the sale record/);
    assert.equal(requestOf(r.id).approvals, undefined, 'nothing is signed before the admin has decided');
  }
});

test('…and a rate the admin types for them is what is credited, once the other admin has checked it', async () => {
  for (const [raise, listPrice] of [[() => typedReturn('Return 8801'), 1000], [() => tileReturn('Buyer One', '8801'), 1000], [() => typedReturn('Return 8801'), 0]]) {
    reset(bale('8801', 1, { rate: listPrice }));
    await sellThans(['8801/1'], 0);
    const r = await raise();
    const tapOn = (bot, uid, re) => w.controller.handleCallbackQuery(bot, w.cb(lastKb(bot).map((b) => b.callback_data).find((d) => re.test(d)), uid, 51));
    const first = await approve(r.id, '777');
    await w.controller.handleMessage(first.bot, w.message('1200', '777'));
    await tapOn(first.bot, '777', /^rb:ry:/);
    assert.equal(credited(), 0);
    // The admin who checks the rate reads that the sale charged nothing: on his card, and on the check.
    assert.match(w.textsTo(first.bot, '888').pop(), /44200 · 1 than at 1,200\/yd — entered by .* · sold at 0/);
    const second = await approve(r.id, '888');
    assert.match(second.reply, /Buyer One · 44200 · 1 than · 30 yd · sold at 0\n1,200\/yd → credit 36,000/);
    await tapOn(second.bot, '888', /^rb:rk:/);
    assert.equal(queueRow(r.id)[4], 'approved');
    assert.equal(credited(), 36000);
    assert.match(await approvalCards.buildCardFromActionJSON(requestOf(r.id), { decided: true }), /44200 · 1 than at 1,200\/yd — entered by .* · sold at 0/);
  }
});

test('a bale sold partly at 0: the employee reads which part, at both doors', async () => {
  for (const [raise, words] of [
    [() => typedReturn('Return 8801'), [/Buyer One 87,000 \(1 sold at 0\)/, /⚠️ Thans sold at 0: the approving admin decides the credit\./]],
    [() => tileReturn('Buyer One', '8801'), [/Credits Buyer One 87,000/, /⚠️ Sold at 0 \(#3\): the approving admin decides the credit\./]],
  ]) {
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2'], 1450);
    await sellThans(['8801/3'], 0);
    const r = await raise();
    const confirm = r.confirm.replace(/\*/g, '');
    for (const re of words) assert.match(confirm, re);
    // A than with no sale on record beside it: the older words, for both.
    reset(bale('8801', 3));
    await sellThans(['8801/1', '8801/2'], 1450);
    await sellThans(['8801/3'], 0);
    w.fake._store.get('ApprovalQueue').splice(2, 1);
    w.cellsOf('8801/3')[9] = '0';
    w.inventoryRepository.invalidateCache();
    const other = (await raise()).confirm.replace(/\*/g, '');
    assert.match(other, /(Buyer One 87,000 \(1 without a rate\)[\s\S]*⚠️ Thans without a rate|⚠️ No rate on record for #3): the approving admin is asked for the rate\./);
    // One of each: the rate is asked for, and nothing is said to be sold at 0.
    reset(bale('8801', 3));
    await sellThans(['8801/1'], 1450);
    await sellThans(['8801/2'], 0);
    await sellThans(['8801/3'], 0);
    w.fake._store.get('ApprovalQueue').splice(3, 1);
    ['8801/2', '8801/3'].forEach((t) => { w.cellsOf(t)[9] = '0'; });
    w.inventoryRepository.invalidateCache();
    const mixed = (await raise()).confirm.replace(/\*/g, '');
    assert.match(mixed, /⚠️ (Thans without a rate|No rate on record for #2, #3): the approving admin is asked for the rate\./);
    assert.doesNotMatch(mixed, /⚠️ (Thans s|S)old at 0/);
  }
});

test('approved sales that cannot be read: nothing moves, and a second Approve finishes it', async () => {
  for (const [repo, fn] of [[queueRepo, 'getAllWithRowIndex'], [movesRepo, 'getAllStrict']]) {
    for (const raise of [() => typedReturn('Return 8801/1'), () => tileReturn('Buyer One', '8801')]) {
      reset(bale('8801', 1));
      await sellThans(['8801/1'], 1450);
      overwriteRate(['8801/1'], 1800);
      const r = await raise();
      await approve(r.id, '777');
      const orig = repo[fn];
      repo[fn] = async () => { throw new Error('quota'); };
      let refused;
      try { refused = await approve(r.id, '888'); } finally { repo[fn] = orig; }
      assert.match(refused.reply, /Nothing was returned: the approved sales or the bale history could not be read just now\. Tap ✅ Approve again in a minute\./);
      assert.doesNotMatch(refused.reply, /Approved but|execution failed/, 'nothing was approved');
      const card = refused.bot.calls.filter((c) => c.method === 'editMessageReplyMarkup').pop().args.replyMarkup.inline_keyboard;
      assert.deepEqual(card.flat().map((b) => b.callback_data), [`approve:${r.id}`, `reject:${r.id}`], 'the tapped card has its buttons again');
      assert.deepEqual(w.textsTo(refused.bot, '555'), [], 'the requester is told nothing');
      assert.equal(statusOf('8801/1'), 'sold');
      assert.equal(queueRow(r.id)[4], 'pending');
      assert.equal(credited(), 0);
      await approve(r.id, '888');
      assert.equal(queueRow(r.id)[4], 'approved');
      assert.equal(credited(), 43500);
    }
  }
});

test('…and at the raise: both doors say so and leave nothing open', async () => {
  reset(bale('8801', 1));
  await sellThans(['8801/1'], 1450);
  const orig = queueRepo.getAllWithRowIndex;
  queueRepo.getAllWithRowIndex = async () => { throw new Error('quota'); };
  try {
    const typed = await typedReturn('Return 8801/1');
    assert.match(typed.review, /Could not read the stock sheet just now — send the line again in a moment\./);
    const bot = w.createFakeBot();
    await w.req('flows/returnFlow').start(bot, '555', '555', null);
    assert.match(w.textsTo(bot, '555').pop(), /Could not read the stock sheet just now\. Open ↩️ Return goods again in a moment\./);
    assert.equal(w.sessionStore.get('555'), null);
  } finally { queueRepo.getAllWithRowIndex = orig; }
});

test('a whole sale undone is reversed at what that sale charged, than by than', async () => {
  reset([...bale('8801', 2), ...bale('8802', 1, { design: '9006', yards: 40 }), ...bale('8803', 2)]);
  const sale = await run({
    action: 'sale_bundle', customer: 'Buyer One', customerId: 'CUS-1', salesDate: '2026-12-01', warehouse: 'Lagos',
    items: [{ type: 'package', packageNo: '8801', warehouse: 'Lagos' }, { type: 'package', packageNo: '8802', warehouse: 'Lagos' }],
    yardsByDesign: { 44200: 60, 9006: 40 },
  }, w.rates({ 44200: 1450, 9006: 1200 }));
  const debits = book.debits.map((d) => [d.design, d.yards * d.pricePerYard]);
  assert.deepEqual(debits, [['9006', 48000], ['44200', 87000]].sort((a, b) => debits.findIndex((d) => d[0] === a[0]) - debits.findIndex((d) => d[0] === b[0])));
  overwriteRate(['8801/1'], 1800);
  overwriteRate(['8801/2'], 1700);
  overwriteRate(['8802/1'], 1900);
  const undone = await run({ action: 'revert_sale_bundle', saleRefId: sale.id, customer: 'Buyer One' });
  assert.equal(undone.res.ok, true, undone.res.message);
  assert.deepEqual(book.credits.map((c) => [c.design, c.yards * c.pricePerYard]).sort(), debits.slice().sort());
  // A sale from before its rates were kept: each than at its own cell, never the first one's for all.
  reset(bale('8803', 2));
  const old = await sellBales(['8803'], { 44200: 1450 });
  const row = queueRow(old.id);
  row[2] = JSON.stringify({ ...JSON.parse(row[2]), enrichment: undefined });
  overwriteRate(['8803/1'], 1000);
  overwriteRate(['8803/2'], 1100);
  await run({ action: 'revert_sale_bundle', saleRefId: old.id, customer: 'Buyer One' });
  assert.deepEqual(book.credits.map((c) => c.yards * c.pricePerYard), [63000]);
});
