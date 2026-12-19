'use strict';
/**
 * TRF-26 (spec 3.1, 5d, 5f; build step 2) — the Supply Request cart's
 * 🚚 Transfer with the B + t screens on. The cart counts PACKAGES (bale
 * numbers, opened bales included); per line against the store's holding
 * (P = complete + opened bales):
 *
 *   qty = P          → all its complete bales and all its loose thans;
 *   qty ≤ complete   → complete bales only;
 *   anything else    → asked on the quantity screen; the choice REPLACES
 *                      that line (never merged), then the destination;
 *   nothing held     → the line is left out and named.
 *
 * Driven through the real controller (the controller passes the colour
 * name and `unit: 'package'`). Made-up names and numbers only.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../helpers/transferLooseFixture').setup();

const line = (design, shade, quantity, shadeName = '') => ({ design, shade, shadeName, quantity });

async function handOff(bot, cart) {
  F.sessionStore.clear('777');
  F.sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', warehouse: 'Kano office', productType: 'fabric', cart });
  await F.controller.handleCallbackQuery(bot, F.cb('srf_cart:transfer', '777'));
}

test('qty = every package the store holds becomes its complete bales and loose thans; qty ≤ complete stays bales', async () => {
  F.reset();
  const bot = F.newBot();
  // Gray: 2 complete + 2 opened = 4 packages. Black: 1 complete → 1 is complete bales only.
  await handOff(bot, [line('9031-C', '3', 4, 'Gray'), line('9031-C', '6', 1)]);
  const s = F.sessionStore.get('777');
  assert.equal(s.step, 'dest');
  assert.deepEqual(s.lines, [
    { design: '9031-C', shade: '3', qty: 2, shadeName: 'Gray', thans: 6 },
    { design: '9031-C', shade: '6', qty: 1, shadeName: 'Black' }, // the colour name looked up when the cart had none
  ]);
  assert.equal(F.visible(F.screen(bot)), '🚚 Kano office → to which warehouse?');
  // Raised through to the end, the row carries the loose thans and the mark.
  const tap = F.tapper(bot);
  await tap('trf:dest:0');
  await tap('trf:u:stock');
  await tap('trf:send');
  const row = (await F.transfers())[0];
  assert.equal(row.actionJSON.unitMode, 'bt');
  assert.deepEqual(row.actionJSON.lines, [
    { design: '9031-C', shade: '3', qty: 2, thans: 6, shadeName: 'Gray' },
    { design: '9031-C', shade: '6', qty: 1, shadeName: 'Black' },
  ]);
  assert.match(F.visible(F.screen(bot)), /Kano office → Lagos · 3B \+ 6t/);
  F.checkKeyboards(bot);
});

test('a quantity between the complete bales and the packages is asked, and the choice replaces the line', async () => {
  F.reset();
  const bot = F.newBot();
  // Gray: 2 complete, 4 packages; the cart asks 3.
  await handOff(bot, [line('9031-C', '6', 1, 'Black'), line('9031-C', '3', 3, 'Gray')]);
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    'The cart asked for 3 packages: choose bales and thans.',
    '🚚 9031-C · 3 - Gray', 'Kano office holds 2B + 6t', 'Chosen: 0B + 0t',
  ]);
  assert.deepEqual(F.labels(F.screen(bot)), [
    ['✅ Everything · 2B + 6t'],
    ['0B', '1B', '2B'],
    ['0t', '1t', '2t', '3t', '4t', '5t', 'All 6t'],
    ['❌ Cancel'],
  ], '❌ Cancel only: the cart has no step to go back to');
  const tap = F.tapper(bot);
  await tap('trf:back'); // not on this screen: nothing changes
  assert.equal(F.sessionStore.get('777').step, 'qty');
  await tap('trf:qb:2');
  await tap('trf:qt:4');
  await tap('trf:qa');
  const s = F.sessionStore.get('777');
  assert.equal(s.step, 'dest');
  assert.deepEqual(s.lines, [
    { design: '9031-C', shade: '6', qty: 1, shadeName: 'Black' },
    { design: '9031-C', shade: '3', qty: 2, thans: 4, shadeName: 'Gray' },
  ], 'replaced in its place, never merged');
  F.checkKeyboards(bot);
});

test('more than the store holds is asked too (never "everything" by guess); a line with nothing left is named', async () => {
  F.reset();
  const bot = F.newBot();
  await handOff(bot, [line('9031-C', '1', 3, 'White'), line('9043-B', '9', 7), line('9031-C', '8', 1)]);
  // White holds 1 opened bale (3 thans): 3 packages is more than 1.
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    'The cart asked for 3 packages: choose bales and thans.',
    '🚚 9031-C · 1 - White', 'Kano office holds 3t',
  ]);
  assert.deepEqual(F.labels(F.screen(bot)), [['✅ Everything · 3t'], ['1t', '2t'], ['❌ Cancel']]);
  const tap = F.tapper(bot);
  await tap('trf:qtyt:2');
  // 9043-B: 2 complete bales, the cart asked 7.
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    'The cart asked for 7 packages: choose bales and thans.',
    '🚚 9043-B · 9', 'Kano office holds 2B',
  ]);
  await tap('trf:qe');
  assert.deepEqual(F.sessionStore.get('777').lines, [
    { design: '9031-C', shade: '1', qty: 0, thans: 2, shadeName: 'White' },
    { design: '9043-B', shade: '9', qty: 2 },
  ]);
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    '⚠️ Not in Kano office any more, left out: 9031-C · Shade 8',
    '🚚 Kano office → to which warehouse?',
  ]);
  F.checkKeyboards(bot);
});

test('❌ Cancel on an asked line drops the transfer; nothing is raised', async () => {
  F.reset();
  const bot = F.newBot();
  await handOff(bot, [line('9031-C', '3', 3, 'Gray')]);
  await F.tapper(bot)('trf:cancel');
  assert.equal(F.sessionStore.get('777'), null);
  assert.equal((await F.transfers()).length, 0);
});

test('with B + t off the cart is handed over as before: the quantity rides as bales', async () => {
  F.reset({ loose: false });
  const bot = F.newBot();
  await handOff(bot, [line('9031-C', '3', 3, 'Gray'), line('9031-C', '1', 3, 'White')]);
  const s = F.sessionStore.get('777');
  assert.equal(s.step, 'dest');
  assert.deepEqual(s.lines, [
    { design: '9031-C', shade: '3', qty: 3 },
    { design: '9031-C', shade: '1', qty: 3 },
  ]);
  assert.equal(s.bt, undefined);
});
