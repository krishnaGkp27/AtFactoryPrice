'use strict';
/**
 * TRF-26 (spec 3.1, 5d; build step 2) — the typed transfer line with the
 * B + t screens on: a typed number that is a complete bale is one bale, as
 * today; a typed number that is an OPENED bale loads its available thans as
 * loose thans, and the preload card says so; a number that is two bales in
 * the store is named and not loaded. Driven through the real controller.
 * Made-up names and numbers only.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../helpers/transferLooseFixture').setup();

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });

test('an opened bale goes as loose thans, a complete bale is pinned, and the card says which', async () => {
  F.reset();
  const bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 8801, 8803, 8815 to lagos'));
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    '🚚 Transfer Stock — preloaded 3 of 3 typed bale(s)',
    'From Kano office',
    '🧵 9031-C',
    ' • 3 - Gray · 1B + 4t (8801) 📌 8803 (4t)',
    ' • 1 - White · 3t 📌 8815 (3t)',
    // Review B3 — only the complete bale is a bale; the opened ones are said below.
    '📦 Bales: 8801',
    '  ℹ️ 8803 is open — its 4 thans go as loose thans',
    '  ℹ️ 8815 is open — its 3 thans go as loose thans',
    '📍 Destination: Lagos (from your message)',
    'This sends an ORDER — the dispatcher logs the actual goods when dispatching.', // review B5
    'Continue with taps:',
  ]);
  const s = F.sessionStore.get('777');
  assert.equal(s.bt, true);
  assert.deepEqual(s.lines, [
    { design: '9031-C', shade: '3', qty: 1, bales: ['8801'], thans: 4, looseFrom: [{ packageNo: '8803', thans: 4 }], shadeName: 'Gray' },
    { design: '9031-C', shade: '1', qty: 0, thans: 3, looseFrom: [{ packageNo: '8815', thans: 3 }], shadeName: 'White' },
  ]);
  // Through to Send: the row keeps the pins, the loose thans and the mark.
  const tap = F.tapper(bot);
  await tap('trf:pl:go');
  await tap('trf:u:stock');
  await tap('trf:send');
  const row = (await F.transfers())[0];
  assert.equal(row.actionJSON.unitMode, 'bt');
  assert.deepEqual(row.actionJSON.lines, [
    { design: '9031-C', shade: '3', qty: 1, bales: ['8801'], thans: 4, looseFrom: [{ packageNo: '8803', thans: 4 }], shadeName: 'Gray' },
    { design: '9031-C', shade: '1', qty: 0, thans: 3, looseFrom: [{ packageNo: '8815', thans: 3 }], shadeName: 'White' },
  ]);
  assert.ok(F.visible(F.sentTo(bot, 'dd').pop()).includes(' • 3 - Gray · 1B + 4t (8801) 📌 8803 (4t)'));
  F.checkKeyboards(bot);
});

test('one opened than reads in the singular', async () => {
  F.reset();
  F.bale(8890, '9031-C', '3', 'Kano office', 3, 2);
  const bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 8890 to lagos'));
  assert.ok(F.shownLines(F.screen(bot)).includes('  ℹ️ 8890 is open — its 1 than goes as a loose than'));
});

test('a number that is two bales in the store is named and not loaded', async () => {
  F.reset();
  // A second bale numbered 8830 in the same store, from another container.
  F.bale(8830, '9043-B', '9', 'Kano office', 2, 0, 'Jul26');
  const bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 8830, 8831 to lagos'));
  const lines = F.shownLines(F.screen(bot));
  assert.equal(lines[0], '🚚 Transfer Stock — preloaded 1 of 2 typed bale(s)');
  assert.ok(lines.includes('  ⚠️ 8830 is two bales here — pick it in the tile'), lines.join('\n'));
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9043-B', shade: '9', qty: 1, bales: ['8831'] }]);

  // Every typed number two bales: nothing is loaded, the tile is offered.
  F.reset();
  F.bale(8830, '9043-B', '9', 'Kano office', 2, 0, 'Jul26');
  const bot2 = F.newBot();
  await F.controller.handleMessage(bot2, msg('Transfer 8830 to lagos'));
  const text = F.visible(F.screen(bot2));
  assert.match(text, /None of the typed bale numbers matched available stock/);
  assert.match(text, /8830 — is two bales here — pick it in the tile/);
  assert.deepEqual(F.labels(F.screen(bot2)), [['🚚 Open Transfer Stock']]);
});

test('a line of complete bales only reads exactly as before', async () => {
  F.reset();
  const bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 8830, 8831 to lagos'));
  const onText = F.visible(F.screen(bot));
  F.reset({ loose: false });
  const bot2 = F.newBot();
  await F.controller.handleMessage(bot2, msg('Transfer 8830, 8831 to lagos'));
  assert.equal(onText, F.visible(F.screen(bot2)));
  assert.match(onText, / • Shade 9 ×2 \(8830, 8831\)/);
});

test('with B + t off an opened bale is still pinned as a whole bale (today)', async () => {
  F.reset({ loose: false });
  const bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 8803 to lagos'));
  const s = F.sessionStore.get('777');
  assert.equal(s.bt, undefined);
  assert.deepEqual(s.lines, [{ design: '9031-C', shade: '3', qty: 1, bales: ['8803'] }]);
  assert.ok(!/loose/.test(F.visible(F.screen(bot))));
});
