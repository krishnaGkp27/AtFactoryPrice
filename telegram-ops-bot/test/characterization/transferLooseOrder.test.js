'use strict';
/**
 * TRF-26 (spec 3.1, 3.2; build step 2) — raising a transfer ORDER in complete
 * bales (B) and loose thans (t) through 🚚 Transfer Stock, driven through the
 * real controller with the B + t screens switched on by the test seam:
 *
 *   the design and shade chips read the store's holding (`3B + 19t`);
 *   the quantity screen in both forms (both kinds; one kind only);
 *   ✅ Everything; the cart merging, ⬅ Back undoing, 🗑 removing a line;
 *   the notes for a complete bale that holds other shades and for rows
 *   with no bale number;
 *   the order card, the confirm card, the dispatcher's card and the admins'
 *   notice saying `4B + 19t`, and the row marked `unitMode: 'bt'`.
 *
 * Every bot refuses what Telegram refuses (test/helpers/telegramMarkdown).
 * Every name and number is made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../helpers/transferLooseFixture').setup();

const TODAY = F.dates.todayInLagos();

/** Tile → Kano office → design (by chip) → shade (by chip): the quantity screen. */
async function toQty(bot, designRe, shadeRe) {
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.ok(await F.tapChip(bot, '777', designRe), `design chip ${designRe}`);
  if (shadeRe) assert.ok(await F.tapChip(bot, '777', shadeRe), `shade chip ${shadeRe}`);
  return tap;
}

/** From the goods screen: Lagos, Customer A, needed today, the confirm card. */
async function toConfirm(bot) {
  const tap = F.tapper(bot);
  await tap('trf:dest:0');
  await tap('trf:u:c:0');
  await tap(`trf:u:dd:${TODAY}`);
  return tap;
}

/** The order of spec 3.2: 9031-C every shade, everything; 9043-B one bale. */
async function raiseSpecOrder(bot) {
  const tap = await toQty(bot, /^9031-C/, /^3 - Gray/);
  await tap('trf:qe');
  for (const re of [/^6 - Black/, /^1 - White/, /^2 - Off White/, /^5 - Navy/]) {
    await tap('trf:more');
    assert.ok(await F.tapChip(bot, '777', re), `shade ${re}`);
    await tap('trf:qe');
  }
  await tap('trf:more'); // every shade of 9031-C is in: the design list opens
  assert.ok(await F.tapChip(bot, '777', /^9043-B/));
  assert.ok(await F.tapChip(bot, '777', /^9 \(/));
  await tap('trf:qtyb:1');
  await toConfirm(bot);
  return tap;
}

test('the design and shade chips read the store holding in complete bales and loose thans', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.deepEqual(F.labels(F.screen(bot)), [
    ['9031-C · Cashmere (3B + 19t)', '9043-B (2B)'],
    ['77001 (3t)'],
    ['⬅ Back', '❌ Cancel'],
  ]);
  await F.tapChip(bot, '777', /^9031-C/);
  assert.deepEqual(F.labels(F.screen(bot)), [
    ['3 - Gray (2B + 6t)', '6 - Black (1B + 4t)'],
    ['1 - White (3t)', '2 - Off White (3t)'],
    ['5 - Navy (3t)'],
    ['⬅ Back', '❌ Cancel'],
  ]);
  assert.equal(F.visible(F.screen(bot)), '🚚 9031-C — pick a shade:');
  F.checkKeyboards(bot);
});

test('spec 3.1 — the quantity screen of a shade that holds both kinds, word for word', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = await toQty(bot, /^9031-C/, /^3 - Gray/);
  assert.deepEqual(F.shownLines(F.screen(bot)), ['🚚 9031-C · 3 - Gray', 'Kano office holds 2B + 6t', 'Chosen: 0B + 0t']);
  assert.deepEqual(F.labels(F.screen(bot)), [
    ['✅ Everything · 2B + 6t'],
    ['0B', '1B', '2B'],
    ['0t', '1t', '2t', '3t', '4t', '5t', 'All 6t'],
    ['⬅ Back', '❌ Cancel'],
  ], 'nothing is chosen and no ➕ Add before a tap');
  await tap('trf:qb:1');
  await tap('trf:qt:3');
  assert.deepEqual(F.shownLines(F.screen(bot)), ['🚚 9031-C · 3 - Gray', 'Kano office holds 2B + 6t', 'Chosen: 1B + 3t']);
  assert.deepEqual(F.labels(F.screen(bot)), [
    ['✅ Everything · 2B + 6t'],
    ['0B', '1B ✓', '2B'],
    ['0t', '1t', '2t', '3t ✓', '4t', '5t', 'All 6t'],
    ['➕ Add to transfer'],
    ['⬅ Back', '❌ Cancel'],
  ]);
  // A figure above what the store holds changes nothing.
  await tap('trf:qb:3');
  assert.match(F.visible(F.screen(bot)), /Chosen: 1B \+ 3t/);
  await tap('trf:qa');
  const s = F.sessionStore.get('777');
  assert.equal(s.step, 'dest');
  assert.deepEqual(s.lines, [{ design: '9031-C', shade: '3', qty: 1, thans: 3, shadeName: 'Gray' }]);
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    '🚚 Transfer from Kano office · 1B + 3t', '🧵 9031-C', ' • 3 - Gray · 1B + 3t', 'To which warehouse?',
  ]);
  F.checkKeyboards(bot);
});

test('a shade that holds only one kind shows only that row, and its chip adds the line at once', async () => {
  F.reset();
  const bot = F.newBot();
  let tap = await toQty(bot, /^9043-B/, /^9 \(/);
  assert.deepEqual(F.shownLines(F.screen(bot)), ['🚚 9043-B · 9', 'Kano office holds 2B']);
  assert.deepEqual(F.labels(F.screen(bot)), [['✅ Everything · 2B'], ['1B'], ['⬅ Back', '❌ Cancel']]);
  // The other kind's chip is not on this screen and does nothing.
  await tap('trf:qtyt:1');
  assert.equal(F.sessionStore.get('777').step, 'qty');
  await tap('trf:qtyb:1');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9043-B', shade: '9', qty: 1 }], 'a bales-only line is the line it always was');

  F.reset();
  const bot2 = F.newBot();
  tap = await toQty(bot2, /^77001/, /^4 \(/);
  assert.deepEqual(F.shownLines(F.screen(bot2)), ['🚚 77001 · 4', 'Kano office holds 3t']);
  assert.deepEqual(F.labels(F.screen(bot2)), [['✅ Everything · 3t'], ['1t', '2t'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:qtyt:2');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '77001', shade: '4', qty: 0, thans: 2 }]);
  assert.match(F.visible(F.screen(bot2)), /· 2t\n/);
  F.checkKeyboards(bot);
  F.checkKeyboards(bot2);
});

test('✅ Everything adds the whole holding in one tap', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = await toQty(bot, /^9031-C/, /^6 - Black/);
  await tap('trf:qe');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '6', qty: 1, thans: 4, shadeName: 'Black' }]);
  // A second tap of the same chip adds nothing: the screen is gone.
  await tap('trf:qe');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '6', qty: 1, thans: 4, shadeName: 'Black' }]);
});

test('the same shade added twice joins its line; ⬅ Back takes the last add out; 🗑 removes a line', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = await toQty(bot, /^9031-C/, /^3 - Gray/);
  await tap('trf:qb:1'); await tap('trf:qt:3'); await tap('trf:qa');
  await tap('trf:more');
  // What the request holds is taken off each kind.
  assert.ok(F.labels(F.screen(bot)).flat().includes('3 - Gray (1B + 3t)'));
  await F.tapChip(bot, '777', /^3 - Gray/);
  // Review B5 — three true figures: what the store holds, what is in this transfer, what is still free.
  assert.deepEqual(F.shownLines(F.screen(bot)).slice(0, 4), ['🚚 9031-C · 3 - Gray', 'Kano office holds 2B + 6t', 'Already in this transfer: 1B + 3t', 'Still free: 1B + 3t']);
  await tap('trf:qt:2'); await tap('trf:qa');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '3', qty: 1, thans: 5, shadeName: 'Gray' }]);
  // ⬅ Back on the goods: the 2 thans come out and their screen is asked again.
  await tap('trf:back');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '3', qty: 1, thans: 3, shadeName: 'Gray' }]);
  assert.equal(F.sessionStore.get('777').step, 'qty');
  await tap('trf:qe'); // the rest: 1B + 3t
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '3', qty: 2, thans: 6, shadeName: 'Gray' }]);
  // A bales-only add on an earlier thans line, undone, leaves the thans.
  await tap('trf:more');
  await F.tapChip(bot, '777', /^6 - Black/);
  await tap('trf:qb:1'); await tap('trf:qa');
  await tap('trf:rm');
  assert.deepEqual(F.labels(F.screen(bot)), [['9031-C · 3 - Gray · 2B + 6t'], ['9031-C · 6 - Black · 1B'], ['⬅ Back']]);
  await tap('trf:rm:0');
  assert.deepEqual(F.sessionStore.get('777').lines, [{ design: '9031-C', shade: '6', qty: 1, shadeName: 'Black' }]);
  assert.match(F.visible(F.screen(bot)), /Transfer from Kano office · 1 bale\(s\)/, 'no loose thans left: the words of today');
  await tap('trf:back');
  assert.deepEqual(F.sessionStore.get('777').lines, []);
  F.checkKeyboards(bot);
});

test('the notes: a complete bale that holds other shades, and thans without a bale number', async () => {
  F.reset();
  // 8840: four thans of Gray and one of Black, all in the store → complete,
  // offered under both shades, and it travels whole.
  F.bale(8840, '9031-C', '3', 'Kano office', 4);
  F.bale(8840, '9031-C', '6', 'Kano office', 1);
  F.STORE[F.STORE.length - 1].thanNo = '5';
  // Two thans with no bale number.
  F.bale('', '9031-C', '3', 'Kano office', 2);
  const bot = F.newBot();
  await toQty(bot, /^9031-C/, /^3 - Gray/);
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    '🚚 9031-C · 3 - Gray', 'Kano office holds 3B + 6t', 'Chosen: 0B + 0t',
    'ℹ️ 1 of these bales also holds other shades: it travels whole.',
    'ℹ️ 2 thans without a bale number are not offered.',
  ]);
});

test('spec 3.2 — the order card, the confirm card, the dispatcher card and the admins say 4B + 19t', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = await raiseSpecOrder(bot);
  const LINES = [
    '🧵 9031-C',
    ' • 3 - Gray · 2B + 6t',
    ' • 6 - Black · 1B + 4t',
    ' • 1 - White · 3t',
    ' • 2 - Off White · 3t',
    ' • 5 - Navy · 3t',
    '🧵 9043-B',
    ' • Shade 9 · 1B',
  ];
  const confirm = F.shownLines(F.screen(bot));
  assert.equal(confirm[0], '🚚 Confirm transfer · 4B + 19t');
  assert.deepEqual(confirm.slice(1, 9), LINES);
  await tap('trf:send');
  const ref = F.shortTransferRef((await F.transfers())[0].requestId);
  const due = F.fmtDate(TODAY);
  // The receipt: spec 3.2 word for word (the card keeps its blank line before ⏳).
  assert.deepEqual(F.shownLines(F.screen(bot)), [
    `✅ Transfer ${ref} sent`,
    'Kano office → Lagos · 4B + 19t',
    '👤 For customer Customer A',
    `📅 Needed by ${due} · today`,
    ...LINES,
    '⏳ Waiting for Dispatcher D to dispatch.',
  ]);
  const card = F.shownLines(F.sentTo(bot, 'dd').pop());
  assert.equal(card[0], `🚚 Transfer ${ref} — please dispatch`);
  assert.equal(card[2], 'Kano office → Lagos · 4B + 19t');
  assert.deepEqual(card.slice(5, 13), LINES);
  assert.match(F.visible(F.sentTo(bot, '888').pop()), new RegExp(`^🚚 ${ref} requested ⏳ — awaiting dispatch — 4B \\+ 19t · Kano office → Lagos`));
  // The row: marked, every line with its loose thans and colour name.
  const row = (await F.transfers())[0];
  assert.equal(row.actionJSON.unitMode, 'bt');
  assert.deepEqual(row.actionJSON.lines, [
    { design: '9031-C', shade: '3', qty: 2, thans: 6, shadeName: 'Gray' },
    { design: '9031-C', shade: '6', qty: 1, thans: 4, shadeName: 'Black' },
    { design: '9031-C', shade: '1', qty: 0, thans: 3, shadeName: 'White' },
    { design: '9031-C', shade: '2', qty: 0, thans: 3, shadeName: 'Off White' },
    { design: '9031-C', shade: '5', qty: 0, thans: 3, shadeName: 'Navy' },
    { design: '9043-B', shade: '9', qty: 1 },
  ]);
  // The transfer's own view (🔍 View details) prints the order the same way.
  await tap(`trf:info:${row.requestId}`);
  const view = F.visible(F.screen(bot));
  assert.match(view, /Kano office → Lagos · 4B \+ 19t/);
  assert.ok(LINES.every((l) => view.includes(l)), view);
  F.checkKeyboards(bot);
});

test('names with Markdown characters reach every card on a strict bot', async () => {
  F.reset();
  F.NAMES['9031-C'] = [{ number: 3, name: 'Sky_Blue *[1]' }, { number: 6, name: 'Tan`s' }];
  try {
    const bot = F.newBot();
    const tap = await toQty(bot, /^9031-C/, /^3 - Sky_Blue/);
    assert.equal(F.shownLines(F.screen(bot))[0], '🚚 9031-C · 3 - Sky_Blue *[1]');
    await tap('trf:qe');
    await tap('trf:more');
    await F.tapChip(bot, '777', /^6 - Tan/);
    assert.equal(F.shownLines(F.screen(bot))[0], '🚚 9031-C · 6 - Tan`s');
    await tap('trf:qe');
    await toConfirm(bot);
    assert.ok(F.visible(F.screen(bot)).includes(' • 3 - Sky_Blue *[1] · 2B + 6t'));
    assert.ok(F.visible(F.screen(bot)).includes(' • 6 - Tan`s · 1B + 4t'));
    await tap('trf:send');
    assert.ok(F.visible(F.screen(bot)).includes(' • 3 - Sky_Blue *[1] · 2B + 6t'), 'the receipt was drawn');
    assert.ok(F.visible(F.sentTo(bot, 'dd').pop()).includes(' • 6 - Tan`s · 1B + 4t'), 'the dispatcher card was delivered');
  } finally {
    F.NAMES['9031-C'] = [{ number: 1, name: 'White' }, { number: 2, name: 'Off White' }, { number: 3, name: 'Gray' }, { number: 5, name: 'Navy' }, { number: 6, name: 'Black' }];
  }
});

test('a large holding: every callback within 64 bytes, at most 100 buttons, chips up to 20 then round', async () => {
  F.reset();
  for (let i = 0; i < 40; i += 1) F.bale(5000 + i, '9031-C', '3', 'Kano office', 2);
  for (let i = 0; i < 30; i += 1) F.bale(6000 + i, '9031-C', '3', 'Kano office', 2, 1);
  const bot = F.newBot();
  await toQty(bot, /^9031-C/, /^3 - Gray/);
  assert.deepEqual(F.shownLines(F.screen(bot)).slice(1, 2), ['Kano office holds 42B + 36t']);
  const flat = F.labels(F.screen(bot)).flat();
  assert.ok(flat.length <= 100);
  assert.ok(flat.includes('20B') && flat.includes('25B') && flat.includes('40B') && flat.includes('42B') && !flat.includes('21B'));
  assert.ok(flat.includes('All 36t') && flat.includes('30t'));
  F.checkKeyboards(bot);
});
