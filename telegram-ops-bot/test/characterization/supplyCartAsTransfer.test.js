'use strict';
/**
 * TRF-26 (the Supply Request cart, 19-Dec-2026) — the cart says what it would
 * be AS A TRANSFER.
 *
 * A supply cart counts PACKAGES (bale numbers, an opened bale as one): it is
 * the cart a customer's supply request is raised from, and that count is what
 * every card of that request prints. A transfer counts complete bales and
 * loose thans. So on the path Supply Request → cart → 🚚 Transfer the owner
 * read `3B + 19t` on the chip, `8B` in the cart and `4B + 19t` on the
 * transfer. Now, for an admin (the only person the cart offers a transfer):
 *
 *   - the cart's button reads `🚚 Transfer as 4B + 19t` when the transfer
 *     would not count what the cart counts;
 *   - the message left behind after the tap ("Transfer Cart") is in the
 *     transfer's own words (`• 3 - Gray · 2B + 6t`).
 *
 * Both are the transfer door's own reading (transferUnits.cartRead), so they
 * cannot disagree with the transfer. The cart's lines, its Σ tally and the
 * customer path are not touched; with complete bales only, or with B + t
 * off, every byte is as before.
 *
 * The door's reading itself gained two rules here (both inside cartRead, so
 * the preview follows): one shade written two ways is ONE line, and a line
 * the cart counted under a container filter is read only when that container
 * and the whole store read it the same, else it is asked.
 *
 * Driven through the real controller on a bot that refuses what Telegram
 * refuses. Made-up names and numbers only.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const telegramMarkdown = require('../helpers/telegramMarkdown');
const { SRC } = require('../helpers/controllerHarness');
const F = require('../helpers/transferLooseFixture').setup();
const productTypesRepository = require(path.join(SRC, 'repositories/productTypesRepository'));

const line = (design, shade, quantity, shadeName = '') => ({ design, shade, shadeName, quantity });

/** The owner's case on the fixture: all of 9031-C (2B + 6t, 1B + 4t, 3t, 3t, 3t) and one bale of 9043-B. */
const OWNER_CART = () => [
  line('9031-C', '3', 4, 'Gray'), line('9031-C', '6', 2, 'Black'), line('9031-C', '1', 1, 'White'),
  line('9031-C', '2', 1, 'Off White'), line('9031-C', '5', 1, 'Navy'), line('9043-B', '9', 1),
];

function seed(uid, cart, extra = {}) {
  F.sessionStore.clear(uid);
  F.sessionStore.set(uid, { type: 'supply_req_flow', step: 'cart', warehouse: 'Kano office', productType: 'fabric', cart, ...extra });
}
/** Draw the cart card (the Back chip of the remove list redraws it). */
async function showCart(bot, uid, cart, extra) {
  seed(uid, cart, extra);
  await F.controller.handleCallbackQuery(bot, F.cb('srf_cart:back', uid));
  return F.screen(bot, uid);
}
/** Tap 🚚 Transfer on a seeded cart; returns the message the cart card became. */
async function tapTransfer(bot, uid, cart, extra) {
  seed(uid, cart, extra);
  await F.controller.handleCallbackQuery(bot, F.cb('srf_cart:transfer', uid));
  return bot.callsTo('editMessageText').find((c) => /Transfer Cart/.test(c.args.text || ''));
}
const transferButton = (call) => F.kbRows(call).flat().find((b) => b.callback_data === 'srf_cart:transfer');
/** The lines of a text as Telegram shows them (parse throws what Telegram answers when it would refuse the message). */
const shown = (text) => telegramMarkdown.parse(text).text.split('\n').filter((l) => l.trim());
/** One unnumbered available than (a row with no bale number). */
function bareRow(design, shade, wh) {
  F.STORE.push({ rowIndex: 90000 + F.STORE.length, baleUid: `BARE-${F.STORE.length}`, packageNo: '', thanNo: '1', design, shade, warehouse: wh, status: 'available', arrivalBatch: 'Dec26', productType: 'fabric', yards: 30, pricePerYard: 0 });
}

test('the owner\'s case: the cart keeps its own count, and its Transfer button says what the transfer will carry', async () => {
  F.reset();
  const bot = F.newBot();
  const card = await showCart(bot, '777', OWNER_CART());
  assert.deepEqual(F.shownLines(card), [
    '🛒 Supply Cart · 🏭 Kano office',
    '🧵 9031-C',
    '  • 3 - Gray · 4B', '  • 6 - Black · 2B', '  • 1 - White · 1B', '  • 2 - Off White · 1B', '  • 5 - Navy · 1B',
    '🧵 9043-B',
    '  • 9 · 1B',
    'Σ 10B',
  ], 'the cart is the supply cart it always was: bale numbers');
  assert.deepEqual(F.labels(card), [
    ['➕ Add More', '🗑️ Remove'],
    ['🚚 Transfer as 4B + 19t'],
    ['➡️ Checkout', '❌ Cancel'],
  ]);
  F.checkKeyboards(bot);
});

test('after the tap the message left behind is in the transfer\'s own words, and the transfer carries exactly that', async () => {
  F.reset();
  const bot = F.newBot();
  const relabel = await tapTransfer(bot, '777', OWNER_CART());
  assert.ok(relabel, 'the cart message became the Transfer Cart');
  assert.deepEqual(F.shownLines(relabel), [
    '🚚 Transfer Cart · 🏭 Kano office · 4B + 19t',
    '🧵 9031-C',
    ' • 3 - Gray · 2B + 6t', ' • 6 - Black · 1B + 4t', ' • 1 - White · 3t', ' • 2 - Off White · 3t', ' • 5 - Navy · 3t',
    '🧵 9043-B',
    ' • Shade 9 · 1B',
  ]);
  // The door read the cart the same way: nothing asked, straight to the destination.
  const s = F.sessionStore.get('777');
  assert.equal(s.type, 'transfer_flow');
  assert.equal(s.step, 'dest');
  assert.deepEqual(s.lines.map((l) => [l.design, l.shade, l.qty, l.thans || 0]), [
    ['9031-C', '3', 2, 6], ['9031-C', '6', 1, 4], ['9031-C', '1', 0, 3], ['9031-C', '2', 0, 3], ['9031-C', '5', 0, 3], ['9043-B', '9', 1, 0],
  ]);
  // Raised to the end, the transfer's own card reads the same total.
  const tap = F.tapper(bot);
  await tap('trf:dest:0');
  await tap('trf:u:stock');
  await tap('trf:send');
  assert.match(F.visible(F.screen(bot)), /Kano office → Lagos · 4B \+ 19t/);
  F.checkKeyboards(bot);
});

test('complete bales only: the button and the Transfer Cart message are byte for byte what they were', async () => {
  F.reset();
  const bot = F.newBot();
  const cart = () => [line('9031-C', '3', 2, 'Gray'), line('9043-B', '9', 2)];
  const card = await showCart(bot, '777', cart());
  assert.equal(transferButton(card).text, '🚚 Transfer');
  const relabel = await tapTransfer(bot, '777', cart());
  assert.equal(relabel.args.text, '🚚 *Transfer Cart* · 🏭 Kano office · 4 bales\n\n🧵 *9031-C*\n • 3 - Gray ×2\n\n🧵 *9043-B*\n • 9 ×2');
});

test('a quantity the door will ask about is named in packages, not guessed', async () => {
  F.reset();
  const bot = F.newBot();
  // Gray: 2 complete, 4 packages; the cart holds 3. Black: both packages = 1B + 4t.
  const cart = () => [line('9031-C', '3', 3, 'Gray'), line('9031-C', '6', 2, 'Black')];
  const card = await showCart(bot, '777', cart());
  assert.equal(transferButton(card).text, '🚚 Transfer as 1B + 4t + 3 packages to choose');
  const relabel = await tapTransfer(bot, '777', cart());
  assert.deepEqual(F.shownLines(relabel), [
    '🚚 Transfer Cart · 🏭 Kano office · 1B + 4t + 3 packages to choose',
    '🧵 9031-C',
    ' • 3 - Gray · 3 packages, bales and thans chosen next',
    ' • 6 - Black · 1B + 4t',
  ]);
  // …and the next screen is that question.
  assert.equal(F.shownLines(F.screen(bot))[0], 'The cart asked for 3 packages: choose bales and thans.');

  // Only asked lines: the button names the packages, with no count of goods.
  const only = await showCart(F.newBot(), '777', [line('9031-C', '3', 3, 'Gray')]);
  assert.equal(transferButton(only).text, '🚚 Transfer · 3 packages to choose');
});

test('one package to choose is "1 package"', async () => {
  F.reset();
  // A shade whose stock is two opened bales: one bale number is neither "all" nor a complete bale.
  F.bale(8840, '77002', '7', 'Kano office', 5, 2);
  F.bale(8841, '77002', '7', 'Kano office', 5, 3);
  const bot = F.newBot();
  const cart = () => [line('77002', '7', 1)];
  assert.equal(transferButton(await showCart(bot, '777', cart())).text, '🚚 Transfer · 1 package to choose');
  const relabel = await tapTransfer(bot, '777', cart());
  assert.deepEqual(F.shownLines(relabel), [
    '🚚 Transfer Cart · 🏭 Kano office · 1 package to choose', '🧵 77002', ' • Shade 7 · 1 package, bales and thans chosen next',
  ]);
  // The store holds only loose thans of it: the question names the one kind it offers.
  assert.equal(F.shownLines(F.screen(bot))[0], 'The cart asked for 1 package: choose how many thans.');
});

test('a line the store no longer holds, and one with no bale number, are said in the door\'s own words and left out of the count', async () => {
  F.reset();
  bareRow('77003', '2', 'Kano office');
  const bot = F.newBot();
  const cart = () => [line('9031-C', '3', 4, 'Gray'), line('9099', '1', 2), line('77003', '2', 1)];
  const card = await showCart(bot, '777', cart());
  // The cart above the button counts all three lines: the button says two of them will not ride.
  assert.equal(transferButton(card).text, '🚚 Transfer as 2B + 6t · 2 lines left out');
  const relabel = await tapTransfer(bot, '777', cart());
  assert.deepEqual(F.shownLines(relabel), [
    '🚚 Transfer Cart · 🏭 Kano office · 2B + 6t',
    '🧵 9031-C',
    ' • 3 - Gray · 2B + 6t',
    '🧵 9099',
    ' • Shade 1 · not in Kano office any more, left out',
    '🧵 77003',
    ' • Shade 2 · only thans without a bale number in Kano office, left out',
  ]);
  // The transfer carries the one line that is there.
  assert.deepEqual(F.sessionStore.get('777').lines.map((l) => [l.design, l.qty, l.thans || 0]), [['9031-C', 2, 6]]);

  // Nothing of the cart is in the store: the button says so, and the message carries no count.
  const bot2 = F.newBot();
  const none = await showCart(bot2, '777', [line('9099', '1', 2)]);
  assert.equal(transferButton(none).text, '🚚 Transfer · 1 line left out');
  const relabel2 = await tapTransfer(bot2, '777', [line('9099', '1', 2)]);
  assert.deepEqual(F.shownLines(relabel2), ['🚚 Transfer Cart · 🏭 Kano office', '🧵 9099', ' • Shade 1 · not in Kano office any more, left out']);
});

test('a colour the cart did not name is looked up, as the transfer looks it up', async () => {
  F.reset();
  const bot = F.newBot();
  const relabel = await tapTransfer(bot, '777', [line('9031-C', '6', 2)]);
  assert.deepEqual(F.shownLines(relabel), ['🚚 Transfer Cart · 🏭 Kano office · 1B + 4t', '🧵 9031-C', ' • 6 - Black · 1B + 4t']);
});

test('one shade written two ways in the cart is one line of the transfer, not the store\'s goods twice', async () => {
  F.reset();
  const bot = F.newBot();
  // The Supply Request keeps "3" and "3 " apart; together they are all 4 packages of Gray.
  const cart = () => [line('9031-C', '3', 2, 'Gray'), line('9031-C', '3 ', 2, '')];
  assert.equal(transferButton(await showCart(bot, '777', cart())).text, '🚚 Transfer as 2B + 6t');
  const relabel = await tapTransfer(bot, '777', cart());
  assert.deepEqual(F.shownLines(relabel), ['🚚 Transfer Cart · 🏭 Kano office · 2B + 6t', '🧵 9031-C', ' • 3 - Gray · 2B + 6t']);
  const s = F.sessionStore.get('777');
  assert.equal(s.step, 'dest');
  assert.deepEqual(s.lines, [{ design: '9031-C', shade: '3', qty: 2, shadeName: 'Gray', thans: 6 }]);
});

test('a cart counted under a container filter: a line the container and the whole store read differently is asked', async () => {
  F.reset();
  // Shade 3 of 77004: Jul26 holds 2 complete bales and an opened one (3 left); Dec26 holds 3 more complete bales.
  F.bale(5001, '77004', '3', 'Kano office', 5, 0, 'Jul26');
  F.bale(5002, '77004', '3', 'Kano office', 5, 0, 'Jul26');
  F.bale(5003, '77004', '3', 'Kano office', 5, 2, 'Jul26');
  F.bale(6001, '77004', '3', 'Kano office', 5, 0, 'Dec26');
  F.bale(6002, '77004', '3', 'Kano office', 5, 0, 'Dec26');
  F.bale(6003, '77004', '3', 'Kano office', 5, 0, 'Dec26');
  // Shade 6 of 77004 lives in Jul26 only: 1 complete + an opened one (4 left).
  F.bale(5010, '77004', '6', 'Kano office', 5, 0, 'Jul26');
  F.bale(5011, '77004', '6', 'Kano office', 5, 1, 'Jul26');
  const cart = () => [line('77004', '3', 3), line('77004', '6', 2)];

  // Filtered to Jul26, "3" was all of Jul26 (2B + 3t); the whole store would read 3 complete bales.
  const bot = F.newBot();
  const card = await showCart(bot, '777', cart(), { arrivalBatch: 'Jul26' });
  assert.equal(transferButton(card).text, '🚚 Transfer as 1B + 4t + 3 packages to choose');
  const relabel = await tapTransfer(bot, '777', cart(), { arrivalBatch: 'Jul26' });
  assert.deepEqual(F.shownLines(relabel), [
    '🚚 Transfer Cart · 🏭 Kano office · 1B + 4t + 3 packages to choose',
    '🧵 77004',
    ' • Shade 3 · 3 packages, bales and thans chosen next',
    ' • Shade 6 · 1B + 4t',
  ]);
  const asked = F.shownLines(F.screen(bot));
  assert.equal(asked[0], 'The cart asked for 3 packages: choose bales and thans.');
  // The question is put on the whole store's figures; the person counted on the container's. Both are on the screen.
  assert.equal(asked[1], '🚢 The cart was filtered to Jul26, which holds 2B + 3t of this shade. A transfer takes from the whole store.');
  assert.ok(asked.includes('Kano office holds 5B + 3t'), 'the question shows the whole store, and the person chooses');
  assert.deepEqual(F.sessionStore.get('777').lines.map((l) => [l.shade, l.qty, l.thans || 0, !!l._ask]), [['3', 3, 0, true], ['6', 1, 4, false]]);
  assert.equal(F.sessionStore.get('777').lines[0]._inView, 'Jul26', 'the asked line remembers the filter, nothing more');
  assert.equal('_inView' in F.sessionStore.get('777').lines[1], false, 'a line that is read carries no note');
  // The choice replaces the asked line: the note is gone with it, and never reaches the request.
  const sAsk = F.screen(bot);
  await F.controller.handleCallbackQuery(bot, F.cb(F.kbRows(sAsk).flat().find((b) => b.text.startsWith('✅ Everything')).callback_data, '777'));
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '77004', shade: '3', qty: 5, thans: 3 }, { design: '77004', shade: '6', qty: 1, thans: 4 }]);

  // With no filter the cart was counted on the whole store: 3 is three complete bales, and shade 6 its 1B + 4t.
  const bot2 = F.newBot();
  assert.equal(transferButton(await showCart(bot2, '777', cart())).text, '🚚 Transfer as 4B + 4t');
  await tapTransfer(bot2, '777', cart());
  assert.deepEqual(F.sessionStore.get('777').lines.map((l) => [l.shade, l.qty, l.thans || 0, !!l._ask]), [['3', 3, 0, false], ['6', 1, 4, false]]);

  // A quantity the container and the store read the same way is read without a question.
  const bot3 = F.newBot();
  await tapTransfer(bot3, '777', [line('77004', '3', 2)], { arrivalBatch: 'Jul26' });
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '77004', shade: '3', qty: 2 }]);
  assert.equal(F.sessionStore.get('777').step, 'dest');

  // A line the filtered container does not hold (it was added before the filter was set): asked, and said.
  const bot4 = F.newBot();
  await tapTransfer(bot4, '777', [line('77004', '6', 2)], { arrivalBatch: 'Dec26' });
  assert.equal(F.shownLines(F.screen(bot4))[1], '🚢 The cart was filtered to Dec26, which holds none of this shade. A transfer takes from the whole store.');

  // Asked with no filter at all (7 is more than the 6 packages the store holds): no container line.
  const bot5 = F.newBot();
  await tapTransfer(bot5, '777', [line('77004', '3', 7)]);
  const plainAsk = F.shownLines(F.screen(bot5));
  assert.equal(plainAsk[0], 'The cart asked for 7 packages: choose bales and thans.');
  assert.equal(plainAsk.some((l) => l.startsWith('🚢')), false);
  assert.equal('_inView' in F.sessionStore.get('777').lines[0], false);
});

test('a container whose label carries Markdown marks is printed as written on the asked screen', async () => {
  F.reset();
  F.bale(5101, '77005', '3', 'Kano office', 5, 0, 'Jul_26*');
  F.bale(5102, '77005', '3', 'Kano office', 5, 2, 'Jul_26*');
  F.bale(6101, '77005', '3', 'Kano office', 5, 0, 'Dec26');
  const bot = F.newBot();
  await tapTransfer(bot, '777', [line('77005', '3', 2)], { arrivalBatch: 'Jul_26*' });
  // The strict bot would have refused an unescaped label; shownLines reads it as Telegram shows it.
  assert.equal(F.shownLines(F.screen(bot))[1], '🚢 The cart was filtered to Jul_26*, which holds 1B + 3t of this shade. A transfer takes from the whole store.');
});

test('lines to choose and lines left out are both named on the button', async () => {
  F.reset();
  // 3 packages of Gray is neither everything (4) nor covered by its 2 complete bales; 9099 is not in the store.
  const cart = [line('9031-C', '3', 3, 'Gray'), line('9099', '1', 2)];
  assert.equal(await F.transferFlow.cartTransferButton('Kano office', cart), '🚚 Transfer · 3 packages to choose · 1 line left out');
  // Read, to choose and left out together.
  const all = [line('9031-C', '6', 2, 'Black'), ...cart];
  assert.equal(await F.transferFlow.cartTransferButton('Kano office', all), '🚚 Transfer as 1B + 4t + 3 packages to choose · 1 line left out');
});

test('colour-name lookups that take too long do not hold the hand-over, and never cost the counts', async () => {
  F.reset();
  const designAssetsRepository = require(path.join(SRC, 'repositories/designAssetsRepository'));
  const real = { active: designAssetsRepository.findActive, latest: designAssetsRepository.findLatest };
  const knob = F.transferFlow._internals.cartPreview;
  const before = { ...knob };
  const slow = () => new Promise((r) => setTimeout(() => r(null), 400));
  // No colour name in the cart: the message looks the names up. In time, it prints them.
  const cart = () => [line('9031-C', '3', 4), line('9043-B', '9', 1)];
  assert.deepEqual(shown(await F.transferFlow.cartTransferText('Kano office', cart())), [
    '🚚 Transfer Cart · 🏭 Kano office · 3B + 6t', '🧵 9031-C', ' • 3 - Gray · 2B + 6t', '🧵 9043-B', ' • Shade 9 · 1B',
  ]);
  designAssetsRepository.findActive = slow;
  designAssetsRepository.findLatest = slow;
  knob.waitMs = 60;
  try {
    const t0 = Date.now();
    // Too slow: the message goes out on time, in the transfer's own counts, with the plain shade.
    assert.deepEqual(shown(await F.transferFlow.cartTransferText('Kano office', cart())), [
      '🚚 Transfer Cart · 🏭 Kano office · 3B + 6t', '🧵 9031-C', ' • Shade 3 · 2B + 6t', '🧵 9043-B', ' • Shade 9 · 1B',
    ]);
    assert.ok(Date.now() - t0 < 350, `one wait for the read and the names together (${Date.now() - t0} ms)`);
    await new Promise((r) => setTimeout(r, 1700)); // let the slow lookups finish before the next test
  } finally {
    Object.assign(knob, before);
    designAssetsRepository.findActive = real.active;
    designAssetsRepository.findLatest = real.latest;
  }
});

test('the names are looked up in what is LEFT of the wait: a slow stock read and slow names together are one wait', async () => {
  F.reset();
  const designAssetsRepository = require(path.join(SRC, 'repositories/designAssetsRepository'));
  const real = { all: F.inventoryRepository.getAll, active: designAssetsRepository.findActive, latest: designAssetsRepository.findLatest };
  const knob = F.transferFlow._internals.cartPreview;
  const before = { ...knob };
  F.inventoryRepository.getAll = async () => { await new Promise((r) => setTimeout(r, 300)); return real.all(); };
  const slow = () => new Promise((r) => setTimeout(() => r(null), 900));
  designAssetsRepository.findActive = slow;
  designAssetsRepository.findLatest = slow;
  knob.waitMs = 400;
  try {
    const t0 = Date.now();
    const text = await F.transferFlow.cartTransferText('Kano office', [line('9031-C', '3', 4)]);
    const took = Date.now() - t0;
    assert.deepEqual(shown(text), ['🚚 Transfer Cart · 🏭 Kano office · 2B + 6t', '🧵 9031-C', ' • Shade 3 · 2B + 6t']);
    assert.ok(took < 600, `about one wait (400 ms), not the read's time plus another wait (${took} ms)`);
    await new Promise((r) => setTimeout(r, 2000)); // let the slow lookups finish before the next test
  } finally {
    Object.assign(knob, before);
    F.inventoryRepository.getAll = real.all;
    designAssetsRepository.findActive = real.active;
    designAssetsRepository.findLatest = real.latest;
  }
});

test('the container sentence is read at every draw: stock that moved while the question was open is not quoted', async () => {
  F.reset();
  // Shade 3 of 77007: Jul26 holds 1 complete bale and an opened one (3 left); Dec26 holds 2 more complete bales.
  F.bale(5201, '77007', '3', 'Kano office', 5, 0, 'Jul26');
  F.bale(5202, '77007', '3', 'Kano office', 5, 2, 'Jul26');
  F.bale(6201, '77007', '3', 'Kano office', 5, 0, 'Dec26');
  F.bale(6202, '77007', '3', 'Kano office', 5, 0, 'Dec26');
  const bot = F.newBot();
  await tapTransfer(bot, '777', [line('77007', '3', 2)], { arrivalBatch: 'Jul26' });
  assert.equal(F.shownLines(F.screen(bot))[1], '🚢 The cart was filtered to Jul26, which holds 1B + 3t of this shade. A transfer takes from the whole store.');
  // Every row of the container is sold while the question is on screen; the next chip redraws it.
  for (const r of F.STORE) if (r.design === '77007' && r.arrivalBatch === 'Jul26') r.status = 'sold';
  const s = F.screen(bot);
  await F.controller.handleCallbackQuery(bot, F.cb(F.kbRows(s).flat().find((b) => b.text === '1B').callback_data, '777'));
  const again = F.shownLines(F.screen(bot));
  assert.equal(again[0], 'The cart asked for 2 packages: choose how many bales.');
  assert.equal(again[1], '🚢 The cart was filtered to Jul26, which holds none of this shade. A transfer takes from the whole store.');
  assert.ok(again.includes('Kano office holds 2B'), 'beside the store\'s own fresh figure');
});

test('an asked line the store holds in one kind only is asked for that kind', async () => {
  F.reset();
  // Shade 1 of 77008: five complete bales, two of them in Jul26. Shade 2: opened bales only.
  F.bale(5301, '77008', '1', 'Kano office', 5, 0, 'Jul26'); F.bale(5302, '77008', '1', 'Kano office', 5, 0, 'Jul26');
  F.bale(6301, '77008', '1', 'Kano office', 5, 0, 'Dec26'); F.bale(6302, '77008', '1', 'Kano office', 5, 0, 'Dec26'); F.bale(6303, '77008', '1', 'Kano office', 5, 0, 'Dec26');
  F.bale(5310, '77008', '2', 'Kano office', 5, 2, 'Jul26'); F.bale(6310, '77008', '2', 'Kano office', 5, 2, 'Dec26');
  const bot = F.newBot();
  await tapTransfer(bot, '777', [line('77008', '1', 3)], { arrivalBatch: 'Jul26' });
  const bales = F.shownLines(F.screen(bot));
  assert.equal(bales[0], 'The cart asked for 3 packages: choose how many bales.');
  assert.equal(bales[1], '🚢 The cart was filtered to Jul26, which holds 2B of this shade. A transfer takes from the whole store.');
  const bot2 = F.newBot();
  await tapTransfer(bot2, '777', [line('77008', '2', 1)], { arrivalBatch: 'Jul26' });
  const thans = F.shownLines(F.screen(bot2));
  assert.equal(thans[0], 'The cart asked for 1 package: choose how many thans.');
  assert.equal(thans[1], '🚢 The cart was filtered to Jul26, which holds 3t of this shade. A transfer takes from the whole store.');
});

test('the filter "no container label" counts the rows with an empty container, as the Supply Request counts them', () => {
  const view = F.transferFlow._internals.containerView;
  const rows = [{ arrivalBatch: '' }, { arrivalBatch: 'jul26' }, { arrivalBatch: 'Dec26' }, {}];
  assert.equal(view(rows, ''), null, 'no filter: the cart was counted on every container');
  assert.equal(view(rows, undefined), null);
  assert.deepEqual(view(rows, 'JUL26'), [rows[1]], 'a container, whatever its letter case');
  assert.deepEqual(view(rows, F.inventoryRepository.UNLABELLED_BATCH), [rows[0], rows[3]]);
});

test('with B + t off (either switch) nothing changes: the plain button, the count in bale numbers', async () => {
  const cart = () => [line('9031-C', '3', 4, 'Gray')];
  const legacy = '🚚 *Transfer Cart* · 🏭 Kano office · 4 bales\n\n🧵 *9031-C*\n • 3 - Gray ×4';

  F.reset({ loose: false });
  let bot = F.newBot();
  assert.equal(transferButton(await showCart(bot, '777', cart())).text, '🚚 Transfer');
  assert.equal((await tapTransfer(bot, '777', cart())).args.text, legacy);

  // TRANSFER_PURPOSE_STEPS = 0 switches the B + t screens off too (they live in that wizard).
  F.reset();
  F.transferFlow._internals.purposeSteps.force(false);
  bot = F.newBot();
  assert.equal(transferButton(await showCart(bot, '777', cart())).text, '🚚 Transfer');
  assert.equal((await tapTransfer(bot, '777', cart())).args.text, legacy);
  F.transferFlow._internals.purposeSteps.force(null);
});

test('the cart card of the customer path is the same card with B + t on and off, the button apart', async () => {
  const draw = async (loose) => {
    F.reset({ loose });
    const card = await showCart(F.newBot(), '777', OWNER_CART());
    return { text: F.textOf(card), rows: F.labels(card) };
  };
  const on = await draw(true);
  const off = await draw(false);
  assert.equal(on.text, off.text, 'the lines and the Σ tally are not touched');
  assert.deepEqual(off.rows[1], ['🚚 Transfer']);
  assert.deepEqual(on.rows[1], ['🚚 Transfer as 4B + 19t']);
  assert.deepEqual([on.rows[0], on.rows[2]], [off.rows[0], off.rows[2]]);
});

test('a person who is not an admin gets no Transfer button, as before', async () => {
  F.reset();
  const bot = F.newBot();
  const card = await showCart(bot, 'dd', OWNER_CART());
  assert.deepEqual(F.labels(card), [['➕ Add More', '🗑️ Remove'], ['➡️ Checkout', '❌ Cancel']]);
});

test('a stock read that fails never stops the cart: it is drawn with the plain button, and the preview gives nothing', async () => {
  F.reset();
  const real = F.inventoryRepository.getAll;
  F.inventoryRepository.getAll = async () => { throw new Error('sheet unreadable'); };
  try {
    const bot = F.newBot();
    const card = await showCart(bot, '777', OWNER_CART());
    assert.equal(transferButton(card).text, '🚚 Transfer');
    assert.equal(F.shownLines(card)[0], '🛒 Supply Cart · 🏭 Kano office');
    assert.equal(await F.transferFlow.cartTransferButton('Kano office', OWNER_CART()), null);
    assert.equal(await F.transferFlow.cartTransferText('Kano office', OWNER_CART()), null);
  } finally {
    F.inventoryRepository.getAll = real;
  }
});

test('a slow stock read does not hold the cart card: after the wait it is drawn with the plain button', async () => {
  F.reset();
  const knob = F.transferFlow._internals.cartPreview;
  const before = { ...knob };
  const real = F.inventoryRepository.getAll;
  F.inventoryRepository.getAll = async () => { await new Promise((r) => setTimeout(r, 400)); return real(); };
  knob.waitMs = 40;
  try {
    const bot = F.newBot();
    const t0 = Date.now();
    const card = await showCart(bot, '777', OWNER_CART());
    assert.ok(Date.now() - t0 < 350, 'the card did not wait for the read');
    assert.equal(transferButton(card).text, '🚚 Transfer');
    assert.equal(await F.transferFlow.cartTransferText('Kano office', OWNER_CART()), null, 'and the message falls back to the old text');
    await new Promise((r) => setTimeout(r, 450)); // let the slow reads finish before the next test
  } finally {
    Object.assign(knob, before);
    F.inventoryRepository.getAll = real;
  }
});

test('the button reads the last stock snapshot when it is fresh enough, and costs no sheet read then', async () => {
  F.reset();
  const real = F.inventoryRepository.getAll;
  const realRecent = F.inventoryRepository.recentAll;
  const rows = await real();
  let reads = 0;
  let askedAge = null;
  F.inventoryRepository.getAll = async () => { reads += 1; return real(); };
  F.inventoryRepository.recentAll = (ms) => { askedAge = ms; return rows; };
  try {
    assert.equal(await F.transferFlow.cartTransferButton('Kano office', OWNER_CART()), '🚚 Transfer as 4B + 19t');
    assert.equal(reads, 0, 'no sheet read for the button');
    assert.equal(askedAge, F.transferFlow._internals.cartPreview.snapshotMs);
    // The message at the tap is never drawn from an old snapshot: the door reads right after it.
    assert.match(await F.transferFlow.cartTransferText('Kano office', OWNER_CART()), /4B \+ 19t/);
    assert.equal(reads, 1);
    // No snapshot: the button reads the sheet.
    F.inventoryRepository.recentAll = () => null;
    assert.equal(await F.transferFlow.cartTransferButton('Kano office', OWNER_CART()), '🚚 Transfer as 4B + 19t');
    assert.equal(reads, 2);
  } finally {
    F.inventoryRepository.getAll = real;
    F.inventoryRepository.recentAll = realRecent;
  }
});

test('names that carry Markdown marks are escaped: Telegram takes the message and shows them as written', async () => {
  F.reset();
  // A store, a design and a category whose names hold the marks, beside the shade names.
  F.bale(9101, 'A*1_x', '3', 'Depot_1 [new]');
  F.bale(9102, 'A*1_x', '3', 'Depot_1 [new]', 5, 2);
  const realInfo = productTypesRepository.getMaterialInfo;
  productTypesRepository.getMaterialInfo = (d) => (d === 'A*1_x' ? { icon: '🧶', name: 'Cash_mere *soft*' } : realInfo(d));
  try {
    const text = await F.transferFlow.cartTransferText('Depot_1 [new]', [line('A*1_x', '3', 2, 'Gr_ay *dark* [x'), line('9099', '1`', 1)]);
    assert.deepEqual(shown(text), [
      '🚚 Transfer Cart · 🏭 Depot_1 [new] · 1B + 3t',
      '🧶 A*1_x Cash_mere *soft*',
      ' • 3 - Gr_ay *dark* [x · 1B + 3t',
      '🧵 9099',
      ' • Shade 1` · not in Depot_1 [new] any more, left out',
    ]);
  } finally {
    productTypesRepository.getMaterialInfo = realInfo;
  }
  // Through the controller, on the bot that refuses what Telegram refuses.
  F.reset();
  const bot = F.newBot();
  const relabel = await tapTransfer(bot, '777', [line('9031-C', '3', 4, 'Gr_ay *dark* [x'), line('9031-C', '6', 2, 'Bl`ack')]);
  assert.deepEqual(shown(relabel.args.text), [
    '🚚 Transfer Cart · 🏭 Kano office · 3B + 10t', '🧵 9031-C', ' • 3 - Gr_ay *dark* [x · 2B + 6t', ' • 6 - Bl`ack · 1B + 4t',
  ]);
});

test('a message too long for Telegram is not sent in the new words: the old text stays', async () => {
  F.reset();
  // 90 lines the store does not hold, each with a long colour name: far over 4,096 characters as shown.
  const cart = [line('9031-C', '3', 4, 'Gray')];
  for (let i = 0; i < 90; i += 1) cart.push(line('9099', String(100 + i), 1, `A long colour name number ${i} of the catalogue`));
  assert.equal(await F.transferFlow.cartTransferText('Kano office', cart), null);
  // The button is short whatever the cart holds.
  assert.equal(await F.transferFlow.cartTransferButton('Kano office', cart), '🚚 Transfer as 2B + 6t · 90 lines left out');
  // Just under the limit it is sent.
  const some = [line('9031-C', '3', 4, 'Gray'), ...cart.slice(1, 30)];
  const text = await F.transferFlow.cartTransferText('Kano office', some);
  assert.ok(text && telegramMarkdown.parse(text).text.length <= 4096);
});

test('no cart, no store, a cart of nothing, or a store the door would not open: no preview at all', async () => {
  F.reset();
  const tf = F.transferFlow;
  assert.equal(await tf.cartTransferButton('Kano office', []), null);
  assert.equal(await tf.cartTransferText('Kano office', []), null);
  assert.equal(await tf.cartTransferButton('Kano office', null), null);
  assert.equal(await tf.cartTransferButton('', OWNER_CART()), null);
  assert.equal(await tf.cartTransferText('', OWNER_CART()), null, 'no store: the old text, never "not in  now"');
  // Every line has no design or no quantity: nothing to say (never a bare header).
  assert.equal(await tf.cartTransferText('Kano office', [line('', '1', 2), line('9031-C', '3', 0)]), null);
  assert.equal(await tf.cartTransferButton('Kano office', [line('', '1', 2), line('9031-C', '3', 0)]), null);
  // A store with nothing available: the door shows the store list instead of reading the cart, so the cart keeps its old text.
  assert.equal(await tf.cartTransferText('Nowhere', OWNER_CART()), null);
  assert.equal(await tf.cartTransferButton('Nowhere', OWNER_CART()), null);
  // A store that has stock, but none of the cart's goods: the button and the message both say so.
  assert.equal(await tf.cartTransferButton('Lagos', [line('9031-C', '3', 4, 'Gray')]), '🚚 Transfer · 1 line left out');
  assert.deepEqual(shown(await tf.cartTransferText('Lagos', [line('9031-C', '3', 4, 'Gray')])), [
    '🚚 Transfer Cart · 🏭 Lagos', '🧵 9031-C', ' • 3 - Gray · not in Lagos any more, left out',
  ]);
});

test('a store whose goods are all sold or on the road: the door would not read the cart, so the cart keeps its old text', async () => {
  F.reset();
  // "Depot" has rows, none of them available.
  F.bale(9301, '9031-C', '3', 'Depot', 5, 5);
  F.STORE.push({ ...F.STORE[F.STORE.length - 1], rowIndex: 95001, baleUid: 'ROAD-1', packageNo: '9302', status: 'in_transit' });
  const cart = [line('9031-C', '3', 1, 'Gray')];
  assert.equal(await F.transferFlow.cartTransferText('Depot', cart), null);
  assert.equal(await F.transferFlow.cartTransferButton('Depot', cart), null);
});

test('the preview waits two seconds at most, and the button may read a snapshot up to a minute old', () => {
  // The shipped values: the tests above set their own to run fast.
  assert.deepEqual(F.transferFlow._internals.cartPreview, { waitMs: 2000, snapshotMs: 60000 });
});

test('the length limit is measured on the text as Telegram shows it, not on its marks', async () => {
  F.reset();
  // Colour names full of underscores: each one costs a backslash in the text sent, and none on screen.
  const cart = [line('9031-C', '3', 4, 'Gray')];
  for (let i = 0; i < 30; i += 1) cart.push(line('9099', String(100 + i), 1, `c_o_l_o_u_r_n_a_m_e_w_i_t_h_m_a_r_k_s_${i}_x_y_z_a_b_c_d_e_f_g`));
  const text = await F.transferFlow.cartTransferText('Kano office', cart);
  assert.ok(text, 'sent in the new words');
  assert.ok(text.length > 4096, `the text with its marks is over the limit (${text.length})`);
  assert.ok(telegramMarkdown.parse(text).text.length <= 4096, 'and what Telegram shows is within it');
});
