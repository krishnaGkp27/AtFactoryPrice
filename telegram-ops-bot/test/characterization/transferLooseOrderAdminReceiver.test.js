'use strict';
/**
 * TRF-26 (review of the whole feature, pass B) — the order, the admin and the
 * receiver, driven through the real controller on a bot that refuses what
 * Telegram refuses:
 *
 *   B1 a load of complete bales only that is MORE than its order is drawn in
 *      B + t with the difference in words on every card that prints the load
 *      (the admins' approval card, the seals, the receiver's card, the admins'
 *      receipt card, the detail card); a load that is not more keeps today's;
 *   B2 reconcile on a load with loose thans: an opened bale's number read
 *      from the document is not "doc-only"; a non-admin sees no such number;
 *   B3 the typed line: 0746 and 746 are one bale; the preload card's words
 *      for an opened bale;
 *   B4 the Supply Request cart door: an asked line whose stock went, a cart of
 *      which nothing is left, a line whose rows carry no bale number;
 *   B5 the quantity screen's three figures, a long colour name, a tap from a
 *      card of the other mode, "goods" for an order with loose thans, the
 *      cancel reasons of a loose receipt, the part-delivery list's order;
 *   B6 the design list builds the whole-sheet roster a fixed number of times;
 *   B7 the tests the planted faults showed missing.
 *
 * Every name and number is made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../helpers/transferLooseFixture').setup();
const { SRC } = require('../helpers/controllerHarness');

const transferService = require(path.join(SRC, 'services/transferService'));
const transferUnits = require(path.join(SRC, 'services/transferUnits'));
const saleDocReconcile = require(path.join(SRC, 'services/saleDocReconcile'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));

const TODAY = F.dates.todayInLagos();

telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });

/** A faithful stock write over the fixture's sheet (rows by id; a complete bale whole or not at all). */
F.inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
F.inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const uidSet = new Set((opts.uids || []).map(String));
  let rows = F.STORE.filter((r) => r.status === from && uidSet.has(String(r.baleUid)));
  const groupDrops = [];
  for (const g of opts.wholeGroups || []) {
    const ok = g.uids.every((u) => F.STORE.some((r) => String(r.baleUid) === u && r.status === from && low(r.warehouse) === low(g.store)));
    if (!ok) {
      groupDrops.push({ key: g.key });
      const drop = new Set(g.uids);
      rows = rows.filter((r) => !drop.has(String(r.baleUid)));
    }
  }
  rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
  const out = rows.map((r) => ({ ...r }));
  out.groupDrops = groupDrops;
  out.dropped = [];
  return out;
};

async function raise(lines, extra = {}) {
  const made = await transferService.createTransferRequest({
    from: 'Kano office', to: 'Lagos', lines, requestedBy: '777', dispatcher: 'dd', receiver: 'rr', unitMode: 'bt', ...extra,
  });
  return made.requestId;
}
async function sendPhoto(bot, uid) {
  await F.controller.handleFileMessage(bot, {
    chat: { id: uid }, from: { id: uid, first_name: uid }, photo: [{ file_id: `F-${uid}` }],
  });
}
const tokOf = (row) => (Date.parse(row.actionJSON.pendingDispatch.submittedAt) || 0).toString(36);
const lastEdit = (bot) => bot.callsTo('editMessageText').pop();
const alerts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);
const reviewCardTo = (bot, uid) => F.sentTo(bot, uid).filter((c) => /awaiting your approval/.test(F.textOf(c))).pop();
const card = (bot, uid, re) => F.sentTo(bot, uid).filter((c) => re.test(F.textOf(c))).pop();
/** Tap the chip of the last screen in `uid`'s chat whose label matches, the query carrying that message's keyboard. */
async function tapLabel(bot, uid, re, call = null) {
  const on = call || F.screen(bot, uid);
  const b = F.kbRows(on).flat().find((x) => re.test(x.text));
  assert.ok(b, `a button ${re} on the card: ${JSON.stringify(F.labels(on))}`);
  const q = F.cb(b.callback_data, uid, (on.args.opts || {}).message_id || on.result && on.result.message_id);
  q.message.reply_markup = { inline_keyboard: F.kbRows(on) };
  await F.controller.handleCallbackQuery(bot, q);
  return b;
}

/**
 * B1 — the warehouse person (dd) loads BOTH complete bales of 9043-B against
 * an order of 1B: one tap loads the order and the review opens by itself;
 * ◀ Back, the second bale, ✅ Review, Dispatch, the photo.
 */
async function logTwoOfOne(bot, uid = 'dd') {
  const id = await raise([{ design: '9043-B', shade: '9', qty: 1 }]);
  const tap = F.tapper(bot, uid);
  await tap(`trf:acc:${id}`);
  await tap('trf:bl:c:0');
  await tapLabel(bot, uid, /^◀ Back$/);
  await tapLabel(bot, uid, /^⬜ 📦 8831$/);
  await tapLabel(bot, uid, /^✅ Review$/);
  assert.match(F.shownLines(F.screen(bot, uid))[0], /— dispatch 2B\?$/);
  await tapLabel(bot, uid, /^🚚 Dispatch$/);
  await sendPhoto(bot, uid);
  return id;
}

test('B1: a load of complete bales MORE than its order says so on the admins\' approval card, in the default view', async () => {
  F.reset();
  const bot = F.newBot();
  const id = await logTwoOfOne(bot);
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.actionJSON.stage, 'admin_review');
  for (const admin of ['777', '888']) {
    const lines = F.shownLines(reviewCardTo(bot, admin));
    assert.ok(lines.includes('Kano office → Lagos · 2B'), lines.join('\n'));
    assert.ok(lines.includes(' • Shade 9 · 2B'), lines.join('\n'));
    assert.ok(lines.includes('    ⚠️ ordered 1B'), `${admin}: the difference in words\n${lines.join('\n')}`);
  }
  // The warehouse person's park seal says it too ("logged": nothing has moved).
  assert.match(F.visible(F.screen(bot, 'dd')), /⚠️ The load differs from the order: logged 2B of 1B ordered/);
  F.checkKeyboards(bot);
});

test('B1: after approval the same load reads B + t with its difference on the answer, the warehouse person\'s message, the receiver\'s card, the admins\' receipt card and the detail card', async () => {
  F.reset();
  const bot = F.newBot();
  const id = await logTwoOfOne(bot);
  await tapLabel(bot, '777', /^✅ Approve dispatch$/, reviewCardTo(bot, '777'));
  const answer = F.shownLines(lastEdit(bot));
  assert.ok(answer.includes(' • 9043-B / Shade 9: 2B (8830, 8831)  ⚠️ ordered 1B'), answer.join('\n'));
  assert.ok(answer.includes('⚠️ The load differs from the order: sent 2B of 1B ordered'), answer.join('\n'));
  const toDd = card(bot, 'dd', /approved\*? — the goods/);
  assert.match(F.visible(toDd), /⚠️ The load differs from the order: sent 2B of 1B ordered/);
  // The receiver's card.
  const rc = F.shownLines(card(bot, 'rr', /incoming/));
  assert.ok(rc.includes('Kano office → Lagos · 2B'), rc.join('\n'));
  assert.ok(rc.includes(' • Shade 9 · 2B (8830, 8831)  ⚠️ ordered 1B'), rc.join('\n'));
  assert.ok(rc.includes('⚠️ The load differs from the order: sent 2B of 1B ordered'), rc.join('\n'));
  assert.ok(!rc.some((l) => /short of stock/.test(l)));
  // The detail card (🔍 View details).
  await F.tapper(bot, '777')(`trf:info:${id}`);
  const detail = F.shownLines(F.screen(bot, '777'));
  assert.ok(detail.includes(' • Shade 9 · 2B (8830, 8831)  ⚠️ ordered 1B'), detail.join('\n'));
  // The admins' receipt card (the gate on): the receiver reports everything.
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  const rcard = F.shownLines(card(bot, '888', /Receipt 1 to confirm/));
  assert.ok(rcard.includes(' • Shade 9 · 2B (8830 🛂, 8831 🛂)  ⚠️ ordered 1B'), rcard.join('\n'));
  F.checkKeyboards(bot);
});

test('B1: an admin\'s own dispatch of more than the order seals in B + t; a load of complete bales LESS than its order keeps today\'s words', async () => {
  F.reset();
  let bot = F.newBot();
  await logTwoOfOne(bot, '777');
  const seal = F.visible(F.screen(bot, '777'));
  assert.match(seal, /• 9043-B \/ Shade 9: 2B \(8830, 8831\) {2}⚠️ ordered 1B/);
  assert.match(seal, /⚠️ The load differs from the order: sent 2B of 1B ordered/);
  // Less than the order: today's words everywhere (section 6).
  F.reset();
  bot = F.newBot();
  const id = await raise([{ design: '9043-B', shade: '9', qty: 2 }]);
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  await tap('trf:bl:c:0');
  await tapLabel(bot, 'dd', /^✅ Review$/);
  await tapLabel(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  const lines = F.shownLines(reviewCardTo(bot, '777'));
  assert.ok(lines.includes(' • Shade 9 ×1B (8830)'), lines.join('\n'));
  assert.ok(!lines.some((l) => /ordered|Total thans/.test(l)));
});

test('B7 (S14): the receiver\'s card of a load with loose thans sent short prints the difference on the line', async () => {
  F.reset();
  const bot = F.newBot();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 }]);
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  await tapLabel(bot, 'dd', /^⬜ 📦 8801$/);
  await tapLabel(bot, 'dd', /^⬜ 🧵 8810 · 2 thans$/);
  await tapLabel(bot, 'dd', /^✅ Review$/);
  await tapLabel(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(await F.approvalQueueRepository.getByRequestId(id))}`);
  const rc = F.shownLines(card(bot, 'rr', /incoming/));
  assert.ok(rc.includes(' • 3 - Gray · 1B (8801) + 2t  ⚠️ ordered 2B + 6t'), rc.join('\n'));
});

/** The warehouse person loads 1B (8801) and the 6 loose thans of 3 - Gray (from 8803 and 8810) and sends the photo. */
async function logGrayLoad(bot) {
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 1, thans: 6 }]);
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  await tapLabel(bot, 'dd', /^⬜ 📦 8801$/);
  await tapLabel(bot, 'dd', /^⬜ 🧵 All 6 loose thans$/);
  await tapLabel(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  return id;
}

test('B2: reconcile on a load with loose thans — an opened bale\'s number read from the document is not "doc-only"; an admin sees it matching the loose thans, anyone else sees no such number, said once', async () => {
  F.reset();
  const bot = F.newBot();
  const id = await logGrayLoad(bot);
  const realRead = saleDocReconcile.readBaleDigits;
  saleDocReconcile.readBaleDigits = async () => ({ digits: new Set(['8801', '8803', '8810', '9999']), error: null });
  try {
    // The admin, on the approval card.
    await tapLabel(bot, '777', /^🧮 Reconcile dispatch doc$/, reviewCardTo(bot, '777'));
    let shown = F.visible(lastEdit(bot));
    assert.match(shown, /📑 Doc check: 1\/1 matched/);
    assert.match(shown, /Doc-only numbers: 9999\n/, shown);
    assert.doesNotMatch(shown, /Doc-only numbers:.*88(03|10)/);
    assert.match(shown, /\nOn the document, the bales the loose thans came from: 8803, 8810\n?/, shown);
    // The warehouse person, on the bale list: no opened bale's number anywhere (D6), one sentence for the loose thans.
    await F.tapper(bot, 'dd')(`trf:bn:${id}`);
    const list = F.sentTo(bot, 'dd').pop();
    const q = F.cb(`trf:bnr:${id}`, 'dd', list.args.opts.message_id || 5);
    await F.controller.handleCallbackQuery(bot, q);
    shown = F.visible(lastEdit(bot));
    assert.match(shown, /📑 Doc check: 1\/1 matched/);
    assert.doesNotMatch(shown, /\b88(03|10)\b/, shown);
    assert.match(shown, /Doc-only numbers: 9999/);
    assert.equal((shown.match(/loose thans/g) || []).length, 1, shown);
    // The admin's bale list after a reconcile: the same reading.
    await F.tapper(bot, '777')(`trf:bn:${id}`);
    const alist = F.sentTo(bot, '777').pop();
    await F.controller.handleCallbackQuery(bot, F.cb(`trf:bnr:${id}`, '777', alist.args.opts.message_id || 5));
    shown = F.visible(lastEdit(bot));
    assert.doesNotMatch(shown, /Doc-only numbers:.*88(03|10)/);
    assert.match(shown, /On the document, the bales the loose thans came from: 8803, 8810/);
  } finally {
    saleDocReconcile.readBaleDigits = realRead;
  }
  F.checkKeyboards(bot);
});

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });

test('B3: the typed line reads 0746 and 746 as one bale (spec 5d: grouped by the bale key)', async () => {
  // Opened: rows 0746 (3 thans, 1 sold) and 746 (2 thans) are one bale of 4 available thans.
  F.reset();
  F.bale('0746', '9031-C', '3', 'Kano office', 3, 1);
  F.bale('746', '9031-C', '3', 'Kano office', 2, 0);
  F.STORE.filter((r) => r.packageNo === '746').forEach((r, i) => { r.thanNo = String(4 + i); });
  let bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 746 to lagos'));
  let lines = F.shownLines(F.screen(bot));
  assert.ok(lines.includes('  ℹ️ 746 is open — its 4 thans go as loose thans'), lines.join('\n'));
  assert.deepEqual(F.sessionStore.get('777').lines.map((l) => [l.qty, l.thans]), [[0, 4]]);
  // Typed both ways: still one bale, named once.
  bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 746, 0746 to lagos'));
  lines = F.shownLines(F.screen(bot));
  assert.equal(lines.filter((l) => /is open/.test(l)).length, 1, lines.join('\n'));
  assert.ok(lines.includes('  ℹ️ 0746 is the same bale as 746'), lines.join('\n'));
  assert.deepEqual(F.sessionStore.get('777').lines.map((l) => [l.qty, l.thans]), [[0, 4]]);
  // Complete: typed both ways, it is ONE bale (never 2B).
  F.reset();
  F.bale('0746', '9031-C', '3', 'Kano office', 3, 0);
  F.bale('746', '9031-C', '3', 'Kano office', 2, 0);
  F.STORE.filter((r) => r.packageNo === '746').forEach((r, i) => { r.thanNo = String(4 + i); });
  bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 746, 0746 to lagos'));
  const s = F.sessionStore.get('777');
  assert.deepEqual(s.lines.map((l) => [l.qty, l.thans || 0, (l.bales || []).length]), [[1, 0, 1]]);
});

test('B3: the preload card says one true line per case — a complete bale with a than part travels whole; an opened bale\'s thans go loose; only complete bales under "Bales:"', async () => {
  F.reset();
  const bot = F.newBot();
  await F.controller.handleMessage(bot, msg('Transfer 8801/2, 8803/2 to lagos'));
  const lines = F.shownLines(F.screen(bot));
  assert.ok(lines.includes('📦 Bales: 8801'), lines.join('\n'));
  assert.ok(lines.includes('  ℹ️ 8801 travels whole — the than part was ignored'), lines.join('\n'));
  assert.ok(lines.includes('  ℹ️ 8803 is open — all its 4 thans go as loose thans (the than part was ignored)'), lines.join('\n'));
  assert.ok(!lines.some((l) => /Whole bales move/.test(l)), lines.join('\n'));
  // Opened bales only: no "Bales:" line at all.
  const bot2 = F.newBot();
  F.reset();
  await F.controller.handleMessage(bot2, msg('Transfer 8803 to lagos'));
  assert.ok(!F.shownLines(F.screen(bot2)).some((l) => /^📦 Bales:/.test(l)));
});

/** The Supply Request cart hands its lines to the transfer (srf_cart:transfer, an admin). */
async function cartHandOff(bot, cart) {
  F.sessionStore.clear('777');
  F.sessionStore.set('777', { type: 'supply_req_flow', step: 'cart', warehouse: 'Kano office', productType: 'fabric', cart });
  await F.controller.handleCallbackQuery(bot, F.cb('srf_cart:transfer', '777'));
}
const cartLine = (design, shade, quantity, shadeName = '') => ({ design, shade, shadeName, quantity });

test('B4: an asked cart line whose stock went while the question was on screen is left out and named; the door goes on to the next asked line, then the destination', async () => {
  F.reset();
  const bot = F.newBot();
  // Gray 3 (asked: between 2B and P = 4), Black 9 (asked: more than P = 2), 9043-B 1 (complete bales cover it).
  await cartHandOff(bot, [cartLine('9031-C', '3', 3, 'Gray'), cartLine('9031-C', '6', 9, 'Black'), cartLine('9043-B', '9', 1)]);
  assert.match(F.visible(F.screen(bot)), /The cart asked for 3 packages/);
  // Gray is sold before the tap.
  for (const r of F.STORE) if (r.design === '9031-C' && r.shade === '3') r.status = 'sold';
  await tapLabel(bot, '777', /^✅ Everything/);
  let shown = F.visible(F.screen(bot));
  assert.match(shown, /The cart asked for 9 packages/, `the next asked line, not a dead end:\n${shown}`);
  assert.doesNotMatch(shown, /Pick another shade or design/);
  await tapLabel(bot, '777', /^✅ Everything/);
  shown = F.visible(F.screen(bot));
  assert.match(shown, /Not in Kano office any more, left out: 9031-C · 3 - Gray/, shown);
  assert.match(shown, /to which warehouse\?/);
  const lines = F.sessionStore.get('777').lines;
  assert.deepEqual(lines.map((l) => [l.design, l.shade, l.qty, l.thans || 0]), [['9031-C', '6', 1, 4], ['9043-B', '9', 1, 0]]);
});

test('B4: the only asked line gone, nothing of the cart left — the design list says why; a line whose only rows have no bale number is named as such', async () => {
  F.reset();
  let bot = F.newBot();
  await cartHandOff(bot, [cartLine('9031-C', '3', 3, 'Gray')]);
  for (const r of F.STORE) if (r.design === '9031-C' && r.shade === '3') r.status = 'sold';
  await tapLabel(bot, '777', /^✅ Everything/);
  let shown = F.visible(F.screen(bot));
  assert.match(shown, /Not in Kano office any more, left out: 9031-C · 3 - Gray/, shown);
  assert.match(shown, /Pick a design:/);
  assert.equal(F.sessionStore.get('777').step, 'design');
  // Nothing of the cart in the store from the start: the design list says why.
  F.reset();
  bot = F.newBot();
  await cartHandOff(bot, [cartLine('9999', '1', 2)]);
  shown = F.visible(F.screen(bot));
  assert.match(shown, /Not in Kano office any more, left out: 9999 · Shade 1/, shown);
  assert.match(shown, /Pick a design:/);
  // A line whose rows in the store carry no bale number.
  F.reset();
  F.STORE.push({ rowIndex: 900, baleUid: 'U-NN-1', packageNo: '', thanNo: '1', design: '5500', shade: '2', warehouse: 'Kano office', status: 'available', arrivalBatch: 'Dec26', productType: 'fabric', yards: 30, pricePerYard: 0 });
  bot = F.newBot();
  await cartHandOff(bot, [cartLine('5500', '2', 1), cartLine('9043-B', '9', 1)]);
  shown = F.visible(F.screen(bot));
  assert.doesNotMatch(shown, /any more, left out: 5500/, shown);
  assert.match(shown, /5500 · Shade 2 has only thans without a bale number in Kano office: a transfer does not offer them, left out/, shown);
});

/** The tile to the quantity screen of 9031-C · 3 - Gray (an admin, Kano office). */
async function toGray(bot) {
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.ok(await F.tapChip(bot, '777', /^9031-C/));
  assert.ok(await F.tapChip(bot, '777', /^3 - Gray/));
}

test('B5: the quantity screen says what the store HOLDS, what is in this transfer and what is still free', async () => {
  F.reset();
  const bot = F.newBot();
  await toGray(bot);
  await tapLabel(bot, '777', /^1B$/);
  await tapLabel(bot, '777', /^➕ Add to transfer$/);
  await tapLabel(bot, '777', /^➕ Add more goods$/);
  assert.ok(await F.tapChip(bot, '777', /^3 - Gray/));
  const lines = F.shownLines(F.screen(bot));
  assert.deepEqual(lines.slice(0, 4), ['🚚 9031-C · 3 - Gray', 'Kano office holds 2B + 6t', 'Already in this transfer: 1B', 'Still free: 1B + 6t']);
  assert.equal(F.labels(F.screen(bot))[0][0], '✅ Everything · 1B + 6t');
});

test('B5: a shade chip keeps its figure when a long colour name must be cut', async () => {
  F.reset();
  F.NAMES['9031-C'][2].name = 'Very long colour name that the catalogue gives this one shade of grey';
  try {
    const bot = F.newBot();
    const tap = F.tapper(bot);
    await tap('act:transfer_stock');
    await tap('trf:wh:0');
    assert.ok(await F.tapChip(bot, '777', /^9031-C/));
    const chip = F.labels(F.screen(bot)).flat().find((t) => /^3 - Very/.test(t));
    assert.ok(chip, JSON.stringify(F.labels(F.screen(bot))));
    assert.ok(chip.length <= 60, chip);
    assert.match(chip, /… \(2B \+ 6t\)$/, chip);
  } finally {
    F.NAMES['9031-C'][2].name = 'Gray';
  }
});

test('B5: a quantity chip from a card of the other mode is answered "out of date" and changes nothing', async () => {
  // A legacy chip in a B + t session.
  F.reset();
  let bot = F.newBot();
  await toGray(bot);
  await F.controller.handleCallbackQuery(bot, F.cb('trf:qty:2', '777'));
  assert.equal(alerts(bot).pop(), 'That card is out of date — use the one on screen.');
  assert.deepEqual(F.sessionStore.get('777').lines || [], []);
  // B + t chips in a legacy session.
  F.reset({ loose: false });
  bot = F.newBot();
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.ok(await F.tapChip(bot, '777', /^9031-C/));
  assert.ok(await F.tapChip(bot, '777', /^Shade 3|^3/));
  for (const d of ['trf:qe', 'trf:qtyb:1', 'trf:qb:1', 'trf:qa']) {
    await F.controller.handleCallbackQuery(bot, F.cb(d, '777'));
    assert.equal(alerts(bot).pop(), 'That card is out of date — use the one on screen.', d);
  }
  assert.equal(F.sessionStore.get('777').step, 'qty');
  assert.deepEqual(F.sessionStore.get('777').lines || [], []);
});

test('B5: "goods", not "bales", on the confirm card and the dispatcher\'s order card of an order with loose thans; bales-only keeps today\'s words', async () => {
  F.reset();
  const bot = F.newBot();
  await toGray(bot);
  await tapLabel(bot, '777', /^✅ Everything/);
  await tapLabel(bot, '777', /Lagos$/);
  await tapLabel(bot, '777', /Store stock/);
  const confirm = F.visible(F.screen(bot));
  assert.match(confirm, /Dispatcher D logs the actual goods when dispatching/, confirm);
  assert.doesNotMatch(confirm, /actual bales/);
  await tapLabel(bot, '777', /^✅ Send$/);
  const order = F.visible(F.sentTo(bot, 'dd').pop());
  assert.match(order, /Accepting logs the actual goods you send\./, order);
  // A bales-only order: today's words.
  const id = await raise([{ design: '9043-B', shade: '9', qty: 1 }]);
  const row = await F.approvalQueueRepository.getByRequestId(id);
  const card = F.transferFlow._internals.dispatcherCard(id, row.actionJSON, 'Receiver R');
  assert.match(card.text, /Accepting logs the actual bales you send\./);
});

/** The order of spec 3.2 (Kano office → Lagos). */
const SPEC_LINES = [
  { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 },
  { design: '9031-C', shade: '6', shadeName: 'Black', qty: 1, thans: 4 },
  { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '2', shadeName: 'Off White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '5', shadeName: 'Navy', qty: 0, thans: 3 },
  { design: '9043-B', shade: '9', qty: 1 },
];
/** The warehouse person loads the spec order exactly (4B + 19t), an admin approves: on the road. */
async function onTheRoad(bot, id) {
  const tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  for (const d of ['trf:bl:c:0', 'trf:bl:c:1', 'trf:bl:la', 'trf:bl:c:0', 'trf:bl:o:0',
    'trf:bl:la', 'trf:bl:la', 'trf:bl:la', 'trf:bl:c:0']) await tap(d);
  await tap('trf:bl:go');
  await sendPhoto(bot, 'dd');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  const live = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(live.actionJSON.stage, 'in_transit');
  return live;
}

test('B5: the part-delivery list prints its lines in the order of the card above it', async () => {
  F.reset();
  const bot = F.newBot();
  const id = await raise(SPEC_LINES);
  await onTheRoad(bot, id);
  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  const shown = F.shownLines(F.screen(bot, 'rr')).filter((l) => /^ • /.test(l)).map((l) => l.split(':')[0]);
  assert.deepEqual(shown, [
    ' • 9031-C / 3 - Gray', ' • 9031-C / 6 - Black', ' • 9031-C / 1 - White', ' • 9031-C / 2 - Off White', ' • 9031-C / 5 - Navy', ' • 9043-B / Shade 9',
  ]);
  // The chips follow the same order: Gray's bales, Gray's loose thans, Black's …
  const chips = F.labels(F.screen(bot, 'rr')).flat().filter((t) => /^⬜ /.test(t));
  assert.deepEqual(chips.slice(0, 5), ['⬜ 8801', '⬜ 8802', '⬜ 🧵 Gray · 6 loose', '⬜ 8805', '⬜ 🧵 Black · 4 loose']);
});

test('B5: the cancel reasons of a receipt of a load with loose thans speak of goods, not bales', async () => {
  F.reset();
  const bot = F.newBot();
  const id = await raise(SPEC_LINES);
  await onTheRoad(bot, id);
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  const rc = card(bot, '888', /Receipt 1 to confirm/);
  await tapLabel(bot, '888', /^✖ Cancel Receipt 1$/, rc);
  const labels = F.labels(lastEdit(bot)).flat();
  assert.ok(labels.includes('📦 Report everything in one receipt'), JSON.stringify(labels));
  assert.ok(labels.includes('🔢 The goods do not match'), JSON.stringify(labels));
  assert.ok(!labels.some((t) => /bales/.test(t)), JSON.stringify(labels));
  await tapLabel(bot, '888', /^📦 Report everything in one receipt$/, lastEdit(bot));
  const back = F.visible(card(bot, 'rr', /cancelled/));
  assert.match(back, /Report everything you have received in one receipt\./, back);
  assert.doesNotMatch(back, /all the bales/);
});

test('B6: a screen builds the whole-sheet roster a small fixed number of times, however many designs, shades or lines', async () => {
  F.reset();
  // 60 designs of 4 shades, each with a complete and an opened bale.
  for (let d = 0; d < 60; d += 1) {
    for (let s = 1; s <= 4; s += 1) {
      F.bale(30000 + d * 10 + s, `D${d}`, String(s), 'Kano office', 3, 0);
      F.bale(60000 + d * 10 + s, `D${d}`, String(s), 'Kano office', 3, 1);
    }
  }
  const stats = transferUnits._stats;
  const bot = F.newBot();
  const tap = F.tapper(bot);
  stats.rosterBuilds = 0;
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.ok(stats.rosterBuilds <= 2, `the design list built the roster ${stats.rosterBuilds} times`);
  stats.rosterBuilds = 0;
  assert.ok(await F.tapChip(bot, '777', /^D0 /));
  assert.ok(stats.rosterBuilds <= 2, `the shade list built the roster ${stats.rosterBuilds} times`);
  // The warehouse person's picker of a 20-line order.
  const id = await raise(Array.from({ length: 20 }, (_, i) => ({ design: `D${i}`, shade: '1', qty: 1, thans: 2 })));
  stats.rosterBuilds = 0;
  await F.tapper(bot, 'dd')(`trf:acc:${id}`);
  assert.ok(stats.rosterBuilds <= 2, `the picker built the roster ${stats.rosterBuilds} times`);
  // The cart door with 20 lines.
  stats.rosterBuilds = 0;
  await cartHandOff(bot, Array.from({ length: 20 }, (_, i) => cartLine(`D${i}`, '1', 1)));
  assert.ok(stats.rosterBuilds <= 2, `the cart door built the roster ${stats.rosterBuilds} times`);
  // The design chips read the same figures as before (one design checked).
  assert.deepEqual(transferUnits.designHoldings(await F.inventoryRepository.getAll(), 'Kano office').find((x) => x.design === 'D7'),
    { design: 'D7', bales: 4, thans: 8, unnumbered: 0 });
});

test('B7 (S17): an admin\'s view tap on a receiver card drawn before a delivery was confirmed is out of date', async () => {
  F.reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const bot = F.newBot();
  const id = await raise(SPEC_LINES);
  await onTheRoad(bot, id);
  // The admin opens the transfer while it is on the road: the receiver's card, with the view switch.
  await F.tapper(bot, '777')(`trf:lcard:${id}`);
  const old = F.screen(bot, '777');
  assert.ok(F.labels(old).flat().includes('🔁 Show in thans'), JSON.stringify(F.labels(old)));
  // A part delivery is confirmed (the gate off: it moves at once).
  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  const pid = F.sessionStore.get('rr').flowMessageId;
  for (const re of [/^⬜ 8801$/, /^✅ Confirm /]) {
    const b = F.kbRows(F.screen(bot, 'rr')).flat().find((x) => re.test(x.text));
    await F.controller.handleCallbackQuery(bot, F.cb(b.callback_data, 'rr', pid));
  }
  await sendPhoto(bot, 'rr');
  assert.deepEqual((await F.approvalQueueRepository.getByRequestId(id)).actionJSON.receivedBales, ['8801']);
  const edits = bot.callsTo('editMessageText').length;
  await tapLabel(bot, '777', /^🔁 Show in thans$/, old);
  assert.equal(alerts(bot).pop(), 'This card is out of date — open the transfer again from 📋 Transfers.');
  assert.equal(bot.callsTo('editMessageText').length, edits, 'nothing drawn');
});

test('B7 (S19): no part-delivery door when a printed number repeats on two lines of the load', async () => {
  F.reset();
  // A second bale numbered 8830, of another shade and container.
  F.bale(8830, '9043-B', '8', 'Kano office', 5, 0, 'Jul26');
  F.STORE.filter((r) => r.arrivalBatch === 'Jul26').forEach((r) => { r.baleUid = `${r.baleUid}-J`; });
  const bot = F.newBot();
  const id = await raise([
    { design: '9043-B', shade: '9', qty: 1 },
    { design: '9043-B', shade: '8', qty: 1 },
    { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 },
  ]);
  const white = F.STORE.filter((r) => r.packageNo === '8815' && r.status === 'available');
  const sub = await transferService.submitForAdminReview(id, 'dd', {
    v: 2,
    lines: [
      { b: [{ n: '8830', c: 'Dec26' }] },
      { b: [{ n: '8830', c: 'Jul26' }] },
      { t: white.map((r) => ({ u: r.baleUid, r: r.rowIndex, n: r.packageNo, th: r.thanNo, c: r.arrivalBatch })) },
    ],
  }, { leftOn: TODAY });
  assert.ok(sub.ok, sub.message);
  assert.deepEqual(sub.dropped || [], [], JSON.stringify(sub.dropped));
  const row = await F.approvalQueueRepository.getByRequestId(id);
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(row)}`);
  const live = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
  assert.deepEqual(live.units, ['8830', '8830', 't#2']);
  const rc = card(bot, 'rr', /incoming/);
  assert.ok(!F.labels(rc).flat().includes('📦 Only some arrived — tick them'), JSON.stringify(F.labels(rc)));
  assert.match(F.visible(rc), /This load carries the same bale number twice — it is received in one go\./);
});

test('B7 (S20): a design whose whole holding is already in the request is not offered again', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  assert.ok(F.labels(F.screen(bot)).flat().some((t) => /^77001 /.test(t)));
  assert.ok(await F.tapChip(bot, '777', /^77001 /));
  assert.ok(await F.tapChip(bot, '777', /^4 \(3t\)$/));
  await tapLabel(bot, '777', /^✅ Everything · 3t$/);
  await tapLabel(bot, '777', /^➕ Add more goods$/);
  if (F.labels(F.screen(bot)).flat().includes('🎨 Another design')) await tapLabel(bot, '777', /^🎨 Another design$/);
  const chips = F.labels(F.screen(bot)).flat();
  assert.ok(chips.some((t) => /^9031-C/.test(t)), JSON.stringify(chips));
  assert.ok(!chips.some((t) => /^77001 /.test(t)), `77001 is all in the request: ${JSON.stringify(chips)}`);
});

test('B7 (S21): forged or stale quantity callbacks change nothing', async () => {
  F.reset();
  const bot = F.newBot();
  const tap = F.tapper(bot);
  await tap('act:transfer_stock');
  await tap('trf:wh:0');
  // A one-kind screen (77001: 3t): more than it holds, and a bale chip it never drew.
  assert.ok(await F.tapChip(bot, '777', /^77001 /));
  assert.ok(await F.tapChip(bot, '777', /^4 \(3t\)$/));
  for (const d of ['trf:qtyt:4', 'trf:qtyb:1', 'trf:qb:1', 'trf:qt:9']) {
    await F.controller.handleCallbackQuery(bot, F.cb(d, '777'));
    assert.deepEqual(F.sessionStore.get('777').lines || [], [], d);
    assert.equal(F.sessionStore.get('777').step, 'qty', d);
  }
  // A both-kinds screen: a one-kind chip is not taken.
  await tapLabel(bot, '777', /^⬅ Back$/);
  await tapLabel(bot, '777', /^⬅ Back$/);
  assert.ok(await F.tapChip(bot, '777', /^9031-C/));
  assert.ok(await F.tapChip(bot, '777', /^3 - Gray/));
  for (const d of ['trf:qtyb:1', 'trf:qtyt:2', 'trf:qb:3', 'trf:qt:7', 'trf:qa']) {
    await F.controller.handleCallbackQuery(bot, F.cb(d, '777'));
    assert.deepEqual(F.sessionStore.get('777').lines || [], [], d);
  }
  assert.equal(F.sessionStore.get('777')._qb, 0, 'a bale choice beyond the store is not taken');
  assert.equal(F.sessionStore.get('777')._qt, 0, 'a than choice beyond the store is not taken');
  // Off the quantity step: a quantity chip is not taken.
  await tapLabel(bot, '777', /^⬅ Back$/);
  assert.equal(F.sessionStore.get('777').step, 'shade');
  for (const d of ['trf:qb:1', 'trf:qe', 'trf:qtyt:1']) {
    await F.controller.handleCallbackQuery(bot, F.cb(d, '777'));
    assert.deepEqual(F.sessionStore.get('777').lines || [], [], d);
    assert.equal(F.sessionStore.get('777').step, 'shade', d);
  }
  // The legacy picker's tick on a B + t picker ticks nothing.
  const id = await raise([{ design: '9043-B', shade: '9', qty: 1 }]);
  await F.tapper(bot, 'dd')(`trf:acc:${id}`);
  await F.controller.handleCallbackQuery(bot, F.cb('trf:bl:t:0', 'dd', F.sessionStore.get('dd').flowMessageId));
  const s = F.sessionStore.get('dd');
  assert.equal(s.step, 'dispatch_pick');
  assert.deepEqual((s.pl || []).map((l) => [(l.selB || []).length, (l.selT || []).length]), [[0, 0]]);
});
