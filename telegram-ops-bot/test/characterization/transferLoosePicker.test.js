'use strict';
/**
 * TRF-26 (spec 3.3, 5d, 5h step 3 part A) — the warehouse person loads a
 * transfer in complete bales (B) and loose thans (t), driven through the
 * real controller with the B + t screens switched on by the test seam:
 *
 *   the picker's header word for word, nothing ticked before a tap;
 *   ✅ / untick on a second tap; `All N loose thans`; an opened bale in one
 *   tap and than by than on its own screen; the next line opening by itself
 *   when the load equals the order (D11), also from the opened-bale screen;
 *   a bale a waiting switch holds drawn 🔒 and never ticked; paging; the
 *   search finding an opened bale; the review before dispatch in words;
 *   more and less than ordered; a than sold between the pick and the
 *   dispatch reported and not moved; the stock sheet after the dispatch;
 *   section 6: a store of complete bales only moves exactly what the old
 *   picker moves.
 *
 * Every bot refuses what Telegram refuses (test/helpers/telegramMarkdown).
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
const baleSwitch = require(path.join(SRC, 'services/baleSwitch'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));
const { baleKey } = require(path.join(SRC, 'services/stockImportService'));

const TODAY = F.dates.todayInLagos();

// Offline file pipeline for the load photo.
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });

/**
 * A faithful stock write over the fixture's sheet: rows flip by id only, a
 * complete bale whose rows are not all still eligible is left whole (the
 * write's own `wholeGroups` check), and the answer is what actually flipped.
 */
const flips = [];
F.inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
F.inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  flips.push({ pkgs: [...(pkgs || [])], from, to, wh, opts });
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

/** The order of spec 3.2 (Kano office → Lagos, Customer A). */
const SPEC_LINES = [
  { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 },
  { design: '9031-C', shade: '6', shadeName: 'Black', qty: 1, thans: 4 },
  { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '2', shadeName: 'Off White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '5', shadeName: 'Navy', qty: 0, thans: 3 },
  { design: '9043-B', shade: '9', qty: 1 },
];

async function raise(lines, extra = {}) {
  const made = await transferService.createTransferRequest({
    from: 'Kano office', to: 'Lagos', lines, requestedBy: '777', dispatcher: 'dd', receiver: 'rr',
    unitMode: 'bt', ...extra,
  });
  return made.requestId;
}

function fresh() {
  F.reset();
  flips.length = 0;
}

/** Accept the order as `uid`: the picker opens on the tapped card. */
async function accept(bot, requestId, uid = 'dd') {
  await F.tapper(bot, uid)(`trf:acc:${requestId}`);
  return F.tapper(bot, uid);
}

async function sendPhoto(bot, uid) {
  await F.controller.handleFileMessage(bot, {
    chat: { id: uid }, from: { id: uid, first_name: uid }, photo: [{ file_id: `F-${uid}` }],
  });
}

const rowOf = (pkg, than) => F.STORE.find((r) => r.packageNo === String(pkg) && r.thanNo === String(than));
const onRoad = () => F.STORE.filter((r) => r.status === 'in_transit').map((r) => `${r.packageNo}/${r.thanNo}@${r.warehouse}`).sort();
const lastIn = (bot, uid) => F.screen(bot, uid);
const session = (uid = 'dd') => F.sessionStore.get(uid);

const SPEC_KB = [
  ['⬜ 📦 8801', '⬜ 📦 8802'],
  ['⬜ 🧵 All 6 loose thans'],
  ['⬜ 🧵 8803 · 4 thans', '➡️'],
  ['⬜ 🧵 8810 · 2 thans', '➡️'],
  ['➡ Next'],
  ['↩ Not now', '❌ Decline'],
];

test('the header of spec 3.3 word for word, and nothing ticked before a tap', async () => {
  fresh();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  await accept(bot, id);
  const card = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(card), [
    `🚚 ${F.shortTransferRef(id)} — line 1 of 6`,
    '9031-C · 3 - Gray',
    'Ordered 2B + 6t · in store 2B + 6t',
    'Loaded: 0B + 0t',
    '📦 complete bale · 🧵 loose thans',
  ]);
  assert.deepEqual(F.labels(card), SPEC_KB);
  assert.deepEqual(F.datas(card), [
    // Review A1 — every tap names the line it was drawn for (`:0` = line 1).
    'trf:bl:c:0:0', 'trf:bl:c:0:1', 'trf:bl:la:0', 'trf:bl:o:0:0', 'trf:bl:od:0:0', 'trf:bl:o:0:1', 'trf:bl:od:0:1',
    'trf:bl:nx:0', `trf:bl:nn:${id}`, `trf:dec:${id}`,
  ]);
  const s = session();
  assert.equal(s.bt, true);
  assert.ok(s.pl.every((p) => p.selB.length === 0 && p.selT.length === 0), 'nothing is ticked before a tap');
  F.checkKeyboards(bot);
});

test('a second tap unticks: a complete bale, an opened bale, all loose thans', async () => {
  fresh();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  const loaded = () => F.shownLines(lastIn(bot, 'dd'))[3];
  await tap('trf:bl:c:0');
  assert.equal(loaded(), 'Loaded: 1B');
  assert.equal(F.labels(lastIn(bot, 'dd'))[0][0], '✅ 📦 8801');
  await tap('trf:bl:c:0');
  assert.equal(loaded(), 'Loaded: 0B + 0t');
  assert.equal(F.labels(lastIn(bot, 'dd'))[0][0], '⬜ 📦 8801');
  await tap('trf:bl:o:0');
  assert.equal(loaded(), 'Loaded: 4t');
  assert.deepEqual(F.labels(lastIn(bot, 'dd')).slice(1, 3), [['◪ 🧵 All 6 loose thans'], ['✅ 🧵 8803 · 4 thans', '➡️']]);
  await tap('trf:bl:o:0');
  assert.equal(loaded(), 'Loaded: 0B + 0t');
  await tap('trf:bl:la');
  assert.equal(loaded(), 'Loaded: 6t');
  assert.deepEqual(F.labels(lastIn(bot, 'dd')).slice(1, 4), [['✅ 🧵 All 6 loose thans'], ['✅ 🧵 8803 · 4 thans', '➡️'], ['✅ 🧵 8810 · 2 thans', '➡️']]);
  await tap('trf:bl:la');
  assert.equal(loaded(), 'Loaded: 0B + 0t');
  assert.deepEqual(F.labels(lastIn(bot, 'dd')), SPEC_KB);
});

test('all loose thans in one tap; the line that matches its order opens the next by itself (D11)', async () => {
  fresh();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  await tap('trf:bl:c:0');
  await tap('trf:bl:c:1');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[3], 'Loaded: 2B');
  await tap('trf:bl:la');
  // 2B + 6t = the order: line 2 is on the card now.
  const card = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(card).slice(0, 4), [
    `🚚 ${F.shortTransferRef(id)} — line 2 of 6`,
    '9031-C · 6 - Black',
    'Ordered 1B + 4t · in store 1B + 4t',
    'Loaded: 0B + 0t',
  ]);
  assert.ok(F.labels(card).some((r) => r[0] === '◀ Prev line'));
  assert.deepEqual(session().pl[0].selB.length, 2);
  assert.deepEqual(session().pl[0].selT.length, 6);
  // ◀ Prev line shows line 1 as it was loaded.
  await tap('trf:bl:pv');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[3], 'Loaded: 2B + 6t');
});

test('an opened bale: than by than on its own screen, Clear, Back, Take all — which opens the next line by itself', async () => {
  fresh();
  const id = await raise(SPEC_LINES);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  await tap('trf:bl:nx'); // line 2 · 6 - Black: 8805 complete, 8806 opened (4 left)
  await tap('trf:bl:c:0');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[3], 'Loaded: 1B');
  await tap('trf:bl:od:0');
  let card = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(card), ['🧵 Bale 8806 · 4 thans left', 'Loaded: 0 of 4']);
  assert.deepEqual(F.labels(card), [
    ['⬜ #2 · 30y', '⬜ #3 · 30y'],
    ['⬜ #4 · 30y', '⬜ #5 · 30y'],
    ['📦 Take all 4', '🧹 Clear'],
    ['⬅ Back'],
  ]);
  await tap('trf:bl:ot:0');
  await tap('trf:bl:ot:1');
  card = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(card), ['🧵 Bale 8806 · 4 thans left', 'Loaded: 2 of 4']);
  assert.deepEqual(F.labels(card).slice(0, 2), [['☑️ #2 · 30y', '☑️ #3 · 30y'], ['⬜ #4 · 30y', '⬜ #5 · 30y']]);
  await tap('trf:bl:ot:1'); // untick
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[1], 'Loaded: 1 of 4');
  await tap('trf:bl:oc');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[1], 'Loaded: 0 of 4');
  // A picker tap is not taken on the opened-bale screen.
  await tap('trf:bl:c:0');
  assert.equal(session().pl[1].selB.length, 1);
  await tap('trf:bl:ob');
  card = lastIn(bot, 'dd');
  assert.equal(F.shownLines(card)[0], `🚚 ${F.shortTransferRef(id)} — line 2 of 6`);
  assert.equal(session().step, 'dispatch_pick');
  await tap('trf:bl:od:0');
  await tap('trf:bl:oa');
  // 1B + 4t = the order of line 2: the opened-bale screen closes, line 3 opens.
  card = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(card).slice(0, 4), [
    `🚚 ${F.shortTransferRef(id)} — line 3 of 6`,
    '9031-C · 1 - White',
    'Ordered 3t · in store 3t',
    'Loaded: 0B + 0t',
  ]);
  assert.equal(session().step, 'dispatch_pick');
  assert.equal(session()._ob, undefined);
});

test('a bale a waiting switch holds is drawn 🔒, is not ticked, and the card says why', async () => {
  fresh();
  const realFrozen = baleSwitch.frozenNumbers;
  baleSwitch.frozenNumbers = async () => ({ [baleKey('8810')]: 'R-4F72', [baleKey('8801')]: 'R-4F72' });
  try {
    const id = await raise(SPEC_LINES);
    const bot = F.newBot();
    const tap = await accept(bot, id);
    let card = lastIn(bot, 'dd');
    assert.deepEqual(F.labels(card)[0], ['🔒 📦 8801', '⬜ 📦 8802']);
    assert.deepEqual(F.labels(card)[3], ['🔒 🧵 8810 · 2 thans', '➡️']);
    assert.match(F.visible(card), /\n🔒 8801, 8810: in a bale switch that waits for an admin \(R-4F72\)\. It cannot be loaded until the switch is decided\.$/);
    await tap('trf:bl:c:0');
    assert.equal(session().pl[0].selB.length, 0, 'the held complete bale is not ticked');
    await tap('trf:bl:c:1');
    assert.equal(session().pl[0].selB.length, 1, 'a free one is');
    await tap('trf:bl:c:1');
    await tap('trf:bl:o:1');
    assert.equal(session().pl[0].selT.length, 0, 'the held bale is not ticked');
    await tap('trf:bl:od:1');
    await tap('trf:bl:ot:0');
    await tap('trf:bl:oa');
    assert.equal(session().pl[0].selT.length, 0, 'nor than by than');
    await tap('trf:bl:ob');
    // All loose thans skips the held bale, and the card still says why.
    // Review A4 — the chip names what one tap loads (4) and the 2 held.
    assert.deepEqual(F.labels(lastIn(bot, 'dd'))[1], ['⬜ 🧵 All 4 loose thans · 2 held']);
    await tap('trf:bl:la');
    card = lastIn(bot, 'dd');
    assert.equal(F.shownLines(card)[3], 'Loaded: 4t');
    assert.deepEqual(F.labels(card).slice(1, 4), [['✅ 🧵 All 4 loose thans · 2 held'], ['✅ 🧵 8803 · 4 thans', '➡️'], ['🔒 🧵 8810 · 2 thans', '➡️']]);
    assert.match(F.visible(card), /🔒 8801, 8810: in a bale switch/);
  } finally {
    baleSwitch.frozenNumbers = realFrozen;
  }
});

/** A big store of one design and shade: 30 complete bales and 12 opened ones (3 thans left each). */
function bigStore() {
  F.STORE.length = 0;
  for (let i = 1; i <= 30; i += 1) F.bale(9100 + i, '9200', '4', 'Kano office', 2);
  for (let i = 1; i <= 12; i += 1) F.bale(9500 + i, '9200', '4', 'Kano office', 4, 1);
  F.bale(900, '9006', '3', 'Lagos', 1);
}

/** A row raised before request ids were short: a 36-character id. */
async function raiseLongId(lines) {
  const id = '0d3a6f2e-5b7c-4e1a-9f80-1234567890ab';
  await F.approvalQueueRepository.append({
    requestId: id, user: '777', status: 'pending', riskReason: 'transfer',
    actionJSON: {
      action: 'transfer_stock', from: 'Kano office', to: 'Lagos', lines, unitMode: 'bt',
      dispatcher: 'dd', receiver: 'rr', requestedBy: '777', stage: 'requested',
    },
  });
  return id;
}

test('paging: 21 complete bales and 8 opened bales a page; a 36-character id; every button within Telegram limits', async () => {
  fresh();
  bigStore();
  const id = await raiseLongId([{ design: '9200', shade: '4', qty: 2, thans: 3 }]);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  let card = lastIn(bot, 'dd');
  const kb = F.labels(card);
  assert.equal(kb.flat().filter((t) => / 📦 91\d\d$/.test(t)).length, 21);
  assert.deepEqual(kb[7], ['Next ▶']);
  assert.equal(kb.flat().filter((t) => / 🧵 95\d\d · 3 thans$/.test(t)).length, 8);
  assert.ok(kb.some((r) => r[0] === '🔎 Search bale #'));
  assert.deepEqual(F.shownLines(card).slice(0, 7), [
    '🚚 0d3a6f2e — line 1 of 1',
    '9200 · Shade 4',
    'Ordered 2B + 3t · in store 30B + 36t',
    'Loaded: 0B + 0t',
    '📦 complete bale · 🧵 loose thans',
    '📦 page 1 of 2',
    '🧵 page 1 of 2',
  ].map((l, i) => (i === 0 ? `🚚 ${F.shortTransferRef(id)} — line 1 of 1` : l)));
  assert.ok(F.datas(card).includes(`trf:bl:nn:${id}`));
  await tap('trf:bl:cp:1');
  card = lastIn(bot, 'dd');
  assert.equal(F.labels(card).flat().filter((t) => / 📦 91\d\d$/.test(t)).length, 9);
  assert.deepEqual(F.labels(card)[3], ['◀ Back']);
  assert.match(F.visible(card), /📦 page 2 of 2/);
  // A chip on page 2 carries its place in the whole list.
  await tap('trf:bl:c:25');
  assert.deepEqual(session().pl[0].selB, [session().pl[0].cb[25].key]);
  assert.ok(F.labels(lastIn(bot, 'dd')).flat().includes('✅ 📦 9126'));
  await tap('trf:bl:op:1');
  card = lastIn(bot, 'dd');
  assert.equal(F.labels(card).flat().filter((t) => / 🧵 95\d\d · 3 thans$/.test(t)).length, 4);
  assert.match(F.visible(card), /🧵 page 2 of 2/);
  await tap('trf:bl:od:9');
  assert.deepEqual(F.shownLines(lastIn(bot, 'dd')), ['🧵 Bale 9510 · 3 thans left', 'Loaded: 0 of 3']);
  F.checkKeyboards(bot);
});

test('search: a complete bale ticks from the results, an opened bale opens on its own screen', async () => {
  fresh();
  bigStore();
  const id = await raise([{ design: '9200', shade: '4', qty: 2, thans: 3 }]);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  const type = (text) => F.controller.handleMessage(bot, { message_id: 99, date: 1, chat: { id: 'dd', type: 'private' }, from: { id: 'dd' }, text });
  await tap('trf:bl:sr');
  assert.equal(session().step, 'dispatch_search');
  await type('9505');
  let card = lastIn(bot, 'dd');
  assert.deepEqual(F.labels(card), [['⬜ 🧵 9505 · 3 thans ➡️'], ['🔄 New search', '◀ Back to bales']]);
  assert.deepEqual(F.datas(card)[0], 'trf:bl:od:0s2:4'); // review A1: line 1, search 2, bale 4 of the line
  await tap('trf:bl:od:4');
  card = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(card), ['🧵 Bale 9505 · 3 thans left', 'Loaded: 0 of 3']);
  await tap('trf:bl:ot:2');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[1], 'Loaded: 1 of 3');
  await tap('trf:bl:ob');
  await tap('trf:bl:sr');
  await type('9112');
  card = lastIn(bot, 'dd');
  assert.deepEqual(F.labels(card)[0], ['⬜ 📦 9112']);
  await tap('trf:bl:m:0');
  card = lastIn(bot, 'dd');
  assert.deepEqual(F.labels(card)[0], ['✅ 📦 9112']);
  assert.match(F.visible(card), /Loaded: 1B \+ 1t/);
  F.checkKeyboards(bot);
});

const REVIEW_TAIL = () => [
  `Kano office → Lagos · ${F.fmtDate(TODAY)}`,
  '📸 A load photo/PDF is required next.',
];

test('more than ordered: the review says so in words; the warehouse person\'s package waits for an admin; the stock after approval', async () => {
  fresh();
  const id = await raise([
    { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 1, thans: 3 },
    { design: '9031-C', shade: '6', shadeName: 'Black', qty: 1, thans: 4 },
  ]);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  await tap('trf:bl:c:0');
  await tap('trf:bl:la'); // 1B + 6t: more than ordered, no jump
  await tap('trf:bl:c:1'); // 2B + 6t
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[3], 'Loaded: 2B + 6t');
  await tap('trf:bl:nx');
  await tap('trf:bl:c:0');
  await tap('trf:bl:o:0'); // 1B + 4t = the order of the last line: the review opens
  const review = lastIn(bot, 'dd');
  assert.deepEqual(F.shownLines(review), [
    `🚚 ${F.shortTransferRef(id)} — dispatch 3B + 10t?`,
    ' • 9031-C / 3 - Gray: 2B (8801, 8802) + 6t  ⚠️ ordered 1B + 3t',
    ' • 9031-C / 6 - Black: 1B (8805) + 4t',
    'Total thans: 25 (15 in 3 bales + 10 loose)',
    ...REVIEW_TAIL(),
  ]);
  assert.deepEqual(F.labels(review), [['🚚 Dispatch'], ['📅 Change date'], ['◀ Back', '❌ Decline']]);
  await tap('trf:bl:go');
  assert.match(F.visible(F.sentTo(bot, 'dd').pop()), /Photo required/);
  assert.equal(flips.length, 0, 'nothing moves before the photo');
  await sendPhoto(bot, 'dd');
  const seal = F.visible(bot.callsTo('editMessageText').filter((c) => /sent for admin approval/.test(c.args.text)).pop());
  assert.match(seal, /\n3B \+ 10t logged · nothing moves until an admin approves\.\nTotal thans: 25 \(15 in 3 bales \+ 10 loose\)\n⚠️ The load differs from the order: logged 3B \+ 10t of 2B \+ 7t ordered\n/); // review A2: nothing moved yet
  // D6 — no card for the warehouse person prints a loose than's bale number.
  assert.doesNotMatch(seal, /8803|8810|8806/);
  assert.equal(flips.length, 0, 'a warehouse person\'s package moves nothing (TRF-18)');
  const row = await F.approvalQueueRepository.getByRequestId(id);
  assert.equal(row.actionJSON.stage, 'admin_review');
  assert.equal(row.actionJSON.pendingDispatch.picks.v, 2);
  // An admin approves on the existing card.
  const adok = F.sentTo(bot, '777').map((c) => F.datas(c).find((d) => /^trf:adok:/.test(d))).filter(Boolean).pop();
  assert.ok(adok, 'the admins got the approval card');
  await F.tapper(bot, '777')(adok);
  const expected = [
    ...[1, 2, 3, 4, 5].map((t) => `8801/${t}@Lagos`), ...[1, 2, 3, 4, 5].map((t) => `8802/${t}@Lagos`),
    ...[2, 3, 4, 5].map((t) => `8803/${t}@Lagos`), ...[4, 5].map((t) => `8810/${t}@Lagos`),
    ...[1, 2, 3, 4, 5].map((t) => `8805/${t}@Lagos`), ...[2, 3, 4, 5].map((t) => `8806/${t}@Lagos`),
  ].sort();
  assert.deepEqual(onRoad(), expected);
  const done = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
  assert.equal(done.stage, 'in_transit');
  assert.deepEqual(done.bales, ['8801', '8802', '8805']);
  assert.deepEqual(done.dispatched.map((d) => [d.requested, d.sent, d.reqThans, d.thans]), [[1, 2, 3, 6], [1, 1, 4, 4]]);
  assert.equal(done.baleUids.length, 25);
  for (const f of flips) assert.ok(f.opts.uids.length && !f.pkgs.some((p) => /^t#/.test(p)));
  F.checkKeyboards(bot);
});

test('less than ordered by an admin in the dispatcher seat: stock moves at once — exactly the ticked rows', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 }]);
  const bot = F.newBot();
  const tap = await accept(bot, id, '777');
  await tap('trf:bl:c:0');
  await tap('trf:bl:od:0'); // 8803: #2..#5
  await tap('trf:bl:ot:0');
  await tap('trf:bl:ot:1');
  await tap('trf:bl:ob');
  assert.equal(F.shownLines(lastIn(bot, '777'))[3], 'Loaded: 1B + 2t');
  assert.deepEqual(F.labels(lastIn(bot, '777'))[2], ['◪ 🧵 8803 · 4 thans', '➡️']);
  await tap('trf:bl:nx');
  assert.deepEqual(F.shownLines(lastIn(bot, '777')), [
    `🚚 ${F.shortTransferRef(id)} — dispatch 1B + 2t?`,
    ' • 9031-C / 3 - Gray: 1B (8801) + 2t  ⚠️ ordered 2B + 6t',
    'Total thans: 7 (5 in 1 bale + 2 loose)',
    ...REVIEW_TAIL(),
  ]);
  await tap('trf:bl:go');
  await sendPhoto(bot, '777');
  assert.deepEqual(onRoad(), [
    ...[1, 2, 3, 4, 5].map((t) => `8801/${t}@Lagos`), '8803/2@Lagos', '8803/3@Lagos',
  ].sort());
  // The rest of the opened bale stays on the shelf at the source.
  for (const t of [4, 5]) assert.deepEqual([rowOf(8803, t).status, rowOf(8803, t).warehouse], ['available', 'Kano office']);
  assert.equal(rowOf(8802, 1).status, 'available');
  const seal = F.visible(bot.callsTo('editMessageText').filter((c) => /dispatched\*? — /.test(c.args.text)).pop());
  assert.match(seal, /dispatched — 1B \+ 2t logged\n/);
  assert.match(seal, / • 9031-C \/ 3 - Gray: 1B \(8801\) \+ 2t {2}⚠️ ordered 2B \+ 6t\nTotal thans: 7 \(5 in 1 bale \+ 2 loose\)\n⚠️ The load differs from the order: sent 1B \+ 2t of 2B \+ 6t ordered/);
  const done = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
  assert.equal(done.stage, 'in_transit');
  assert.deepEqual(done.units, ['8801', 't#0']);
  assert.deepEqual(done.openedBales, ['8803']);
});

test('a than sold between the pick and the dispatch is reported and not moved', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 2 }]);
  const bot = F.newBot();
  const tap = await accept(bot, id, '777');
  await tap('trf:bl:od:0');
  await tap('trf:bl:ot:0');
  await tap('trf:bl:ot:1'); // 2t = the order: the review opens
  assert.match(F.shownLines(lastIn(bot, '777'))[0], /dispatch 2t\?$/);
  await tap('trf:bl:go');
  rowOf(8803, 3).status = 'sold'; // sold by someone else before the photo landed
  await sendPhoto(bot, '777');
  assert.deepEqual(onRoad(), ['8803/2@Lagos']);
  assert.equal(rowOf(8803, 3).status, 'sold');
  const seal = F.visible(bot.callsTo('editMessageText').filter((c) => /dispatched\*? — /.test(c.args.text)).pop());
  // Review A2 — a than gone is not recorded and comes off the truck; it is no complete bale.
  assert.match(seal, /🚫 not recorded: 8803 · 1t \(gone\)\. They are not on this transfer: take them off the truck\./);
  assert.match(seal, /dispatched — 1t logged/);
});

test('names with _ * [ and a backtick reach a bot that refuses what Telegram refuses', async () => {
  fresh();
  const odd = 'Gr_ay *[x`';
  // Review A1 — enough bales for the drawn 🔎 Search button (the test used to
  // tap a hand-built search callback from the review screen).
  for (let i = 0; i < 4; i += 1) F.bale(8840 + i, '9031-C', '3', 'Kano office');
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: odd, qty: 1, thans: 1 }]);
  const bot = F.newBot();
  const tap = await accept(bot, id);
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[1], `9031-C · 3 - ${odd}`);
  await tap('trf:bl:c:0');
  await tap('trf:bl:od:0');
  await tap('trf:bl:ot:0');
  const review = lastIn(bot, 'dd');
  assert.equal(F.shownLines(review)[1], ` • 9031-C / 3 - ${odd}: 1B (8801) + 1t`);
  await tap('trf:bl:bk');
  await tap('trf:bl:sr');
  assert.match(F.visible(lastIn(bot, 'dd')), new RegExp(`Search bale number — 9031-C · 3 - Gr_ay \\*\\[x\``));
});

test('section 6 — a store of complete bales only: the new picker moves what the old one moves, and the existing approval card approves it', async () => {
  const run = async (loose) => {
    fresh();
    F.transferFlow._internals.looseThans.force(loose);
    // Only complete bales in the store.
    const keep = F.STORE.filter((r) => !F.STORE.some((x) => x.packageNo === r.packageNo && x.status !== 'available'));
    F.STORE.length = 0; F.STORE.push(...keep);
    const bot = F.newBot();
    const tap = F.tapper(bot);
    await tap('act:transfer_stock');
    await tap('trf:wh:0');
    await F.tapChip(bot, '777', /^9043-B/);
    await F.tapChip(bot, '777', /^9 /);
    await tap(loose ? 'trf:qe' : 'trf:qty:2');
    await tap('trf:dest:0');
    await tap('trf:u:c:0');
    await tap(`trf:u:dd:${TODAY}`);
    await tap('trf:send');
    const id = (await F.transfers())[0].requestId;
    const dd = await accept(bot, id);
    if (loose) {
      assert.equal(session().bt, true, 'the row raised with B + t opens the new picker');
      assert.deepEqual(F.labels(lastIn(bot, 'dd'))[0], ['⬜ 📦 8830', '⬜ 📦 8831']);
      await dd('trf:bl:c:0');
      await dd('trf:bl:c:1'); // 2B = the order: the review opens
      assert.deepEqual(F.shownLines(lastIn(bot, 'dd')).slice(0, 2), [
        `🚚 ${F.shortTransferRef(id)} — dispatch 2B?`,
        ' • 9043-B / Shade 9: 2B (8830, 8831)',
      ]);
    } else {
      assert.ok(!session().bt);
      await dd('trf:bl:t:0');
      await dd('trf:bl:t:1');
      await dd('trf:bl:nx');
    }
    await dd('trf:bl:go');
    await sendPhoto(bot, 'dd');
    const seal = bot.callsTo('editMessageText').filter((c) => /sent for admin approval/.test(c.args.text)).pop();
    const card = F.sentTo(bot, '777').filter((c) => F.datas(c).some((d) => /^trf:adok:/.test(d))).pop();
    const adok = F.datas(card).find((d) => /^trf:adok:/.test(d));
    await F.tapper(bot, '777')(adok);
    const aj = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
    F.checkKeyboards(bot);
    const plain = (t) => String(t).split(id).join('<id>').split(F.shortTransferRef(id)).join('<ref>');
    return {
      moved: onRoad(),
      bales: aj.bales,
      dispatched: aj.dispatched.map((d) => ({ design: d.design, shade: d.shade, requested: d.requested, sent: d.sent, bales: d.bales })),
      stage: aj.stage,
      seal: plain(F.textOf(seal)),
      card: plain(F.textOf(card)),
    };
  };
  const off = await run(false);
  const on = await run(true);
  assert.deepEqual(on.moved, off.moved);
  assert.deepEqual(on.moved, [...[1, 2, 3, 4, 5].map((t) => `8830/${t}@Lagos`), ...[1, 2, 3, 4, 5].map((t) => `8831/${t}@Lagos`)].sort());
  assert.deepEqual(on.bales, off.bales);
  assert.deepEqual(on.dispatched, off.dispatched);
  assert.equal(on.stage, 'in_transit');
  assert.equal(off.stage, 'in_transit');
  // The warehouse person's seal and the admins' approval card keep today's words.
  assert.equal(on.seal, off.seal);
  assert.equal(on.card, off.card);
});
