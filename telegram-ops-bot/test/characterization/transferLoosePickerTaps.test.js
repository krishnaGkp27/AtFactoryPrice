'use strict';
/**
 * TRF-26 — the review of the whole feature, pass A: the warehouse person's
 * picker, the dispatch and the record.
 *
 *   A1  every tap of the picker carries the line it was drawn for (and the
 *       bale / the search): a repeated or late tap never lands on the next
 *       line after auto-advance; it changes nothing and says so;
 *   A2  what was left out is worded true to its reason and its moment;
 *   A4  `All N loose thans` names what can be loaded when a bale is held;
 *   A5  a complete bale of two shades loaded on one line is drawn so on the
 *       other, and the opened-bale screen of a two-shade bale counts right;
 *   A6  the tests the planted faults showed missing — every chip is tapped by
 *       the callback the drawn keyboard REALLY carries, found by its label.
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

telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });

/** A faithful stock write over the fixture's sheet (as transferLoosePicker.test.js). */
const flips = [];
const keepIds = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
F.inventoryRepository.ensureRowUids = keepIds;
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
  F.inventoryRepository.ensureRowUids = keepIds;
}

const session = (uid = 'dd') => F.sessionStore.get(uid);
const lastIn = (bot, uid) => F.screen(bot, uid);
const loadedLine = (bot, uid = 'dd') => F.shownLines(lastIn(bot, uid)).find((l) => /^Loaded: /.test(l));
const raw = (bot, uid) => (data) => F.controller.handleCallbackQuery(bot, F.cb(data, uid));

/** The callback a drawn button REALLY carries, found by its label on the last screen. */
function cbOf(bot, uid, re) {
  const b = F.kbRows(lastIn(bot, uid)).flat().find((x) => re.test(x.text));
  assert.ok(b, `no button ${re} on the screen: ${JSON.stringify(F.labels(lastIn(bot, uid)))}`);
  return b.callback_data;
}
/** Tap a drawn button by its label. */
async function press(bot, uid, re) {
  await raw(bot, uid)(cbOf(bot, uid, re));
}
/** The ➡️ in the same row as an opened bale's row. */
function openOf(bot, uid, n) {
  const row = F.kbRows(lastIn(bot, uid)).find((r) => r.length === 2 && new RegExp(` 🧵 ${n} · `).test(r[0].text));
  assert.ok(row, `no row for ${n}`);
  return row[1].callback_data;
}
const toasts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);

async function accept(bot, requestId, uid = 'dd') {
  await raw(bot, uid)(`trf:acc:${requestId}`);
}

async function sendPhoto(bot, uid) {
  await F.controller.handleFileMessage(bot, {
    chat: { id: uid }, from: { id: uid, first_name: uid }, photo: [{ file_id: `F-${uid}` }],
  });
}

const rowOf = (pkg, than) => F.STORE.find((r) => r.packageNo === String(pkg) && r.thanNo === String(than));
const onRoad = () => F.STORE.filter((r) => r.status === 'in_transit').map((r) => `${r.packageNo}/${r.thanNo}@${r.warehouse}`).sort();

/** Three lines of loose thans only (8815 / 8816 / 8817 hold 3 each). */
const THREE_LOOSE = [
  { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '2', shadeName: 'Off White', qty: 0, thans: 3 },
  { design: '9031-C', shade: '5', shadeName: 'Navy', qty: 0, thans: 3 },
];

/* ── A1: the line rides every tap ───────────────────────────────────── */

test('A1 — a double tap on the last chip of a line never ticks the next line', async () => {
  fresh();
  const id = await raise(THREE_LOOSE);
  const bot = F.newBot();
  await accept(bot, id);
  const all = cbOf(bot, 'dd', /All 3 loose thans/);
  await raw(bot, 'dd')(all); // line 1 = its order: line 2 opens by itself
  await raw(bot, 'dd')(all); // the second tap of the same burst, from the old keyboard
  assert.equal(session().idx, 1, 'still on line 2');
  assert.equal(session().pl[0].selT.length, 3);
  assert.equal(session().pl[1].selT.length, 0, 'line 2 was never seen, so nothing of it is ticked');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[0], `🚚 ${F.shortTransferRef(id)} — line 2 of 3`);
  assert.equal(loadedLine(bot), 'Loaded: 0B + 0t');
  assert.ok(toasts(bot).some((t) => /That line is done — you are on line 2 now/.test(t)), JSON.stringify(toasts(bot)));
  F.checkKeyboards(bot);
});

test('A1 — a tap kept from line 1 arriving on line 3 changes nothing and says so', async () => {
  fresh();
  const id = await raise(THREE_LOOSE);
  const bot = F.newBot();
  await accept(bot, id);
  const kept = cbOf(bot, 'dd', / 🧵 8815 · 3 thans$/);
  const keptOpen = openOf(bot, 'dd', 8815);
  const keptNext = cbOf(bot, 'dd', /^➡ Next$/);
  await raw(bot, 'dd')(keptNext);
  await press(bot, 'dd', /^➡ Next$/);
  assert.equal(session().idx, 2);
  await raw(bot, 'dd')(kept);
  await raw(bot, 'dd')(keptOpen);
  await raw(bot, 'dd')(keptNext);
  assert.equal(session().idx, 2, 'an old ➡ Next does not move');
  assert.equal(session().step, 'dispatch_pick', 'an old ➡️ does not open a bale');
  assert.deepEqual(session().pl.map((p) => p.selT.length), [0, 0, 0]);
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[0], `🚚 ${F.shortTransferRef(id)} — line 3 of 3`);
  assert.ok(toasts(bot).filter((t) => /you are on line 3 now/.test(t)).length >= 3);
});

/* ── A2: what was left out, in words true to its reason and its moment ── */

const sealOf = (bot, re) => F.visible(bot.callsTo('editMessageText').filter((c) => re.test(c.args.text)).pop());
const adokOf = (bot) => F.sentTo(bot, '777').map((c) => F.datas(c).find((d) => /^trf:adok:/.test(d))).filter(Boolean).pop();

test('A2 — an admin\'s own dispatch: a complete bale no longer complete is NOT recorded, and must come off the truck or go as loose thans', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2 }]);
  const bot = F.newBot();
  await accept(bot, id, '777');
  await press(bot, '777', / 📦 8801$/);
  await press(bot, '777', / 📦 8802$/); // 2B = the order: the review opens
  await press(bot, '777', /^🚚 Dispatch$/);
  rowOf(8802, 3).status = 'sold'; // sold by someone else before the photo landed
  await sendPhoto(bot, '777');
  const seal = sealOf(bot, /dispatched\*? — /);
  assert.match(seal, /🚫 not recorded: 8802 \(no longer complete\)\. It is not on this transfer: take it off the truck, or send its thans in a new transfer as loose thans\./);
  assert.doesNotMatch(seal, /not loaded/);
  assert.deepEqual(onRoad(), [1, 2, 3, 4, 5].map((t) => `8801/${t}@Lagos`));
});

test('A2 — after the approval nobody is told to send the transfer back; a than gone is not recorded and comes off the truck', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 2 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8803));
  await press(bot, 'dd', /^⬜ #2 /);
  await press(bot, 'dd', /^⬜ #3 /); // 2t = the order: the review opens
  await press(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  rowOf(8803, 3).status = 'sold'; // sold while the package waits for an admin
  await raw(bot, '777')(adokOf(bot));
  const answer = F.visible(bot.callsTo('editMessageText').filter((c) => /approved by you, dispatched/.test(c.args.text)).pop());
  const toDd = F.visible(F.sentTo(bot, 'dd').filter((c) => /approved\*/.test(c.args.text)).pop());
  for (const text of [answer, toDd]) {
    assert.match(text, /🚫 not recorded: 8803 · 1t \(gone\)\. They are not on this transfer: take them off the truck\./);
    assert.doesNotMatch(text, /send the transfer back|as a complete bale|not loaded/);
  }
  assert.deepEqual(onRoad(), ['8803/2@Lagos']);
});

test('A2 / A6 — the admins\' approval card of a package with a left-out pick says so; the park seal says "logged", never "sent"', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 3 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8803));
  await press(bot, 'dd', /^⬜ #2 /);
  await press(bot, 'dd', /^⬜ #3 /);
  await press(bot, 'dd', /^⬅ Back$/);
  await press(bot, 'dd', /^✅ Review$/);
  await press(bot, 'dd', /^🚚 Dispatch$/);
  rowOf(8803, 3).status = 'sold'; // sold before the photo: left out of the package
  await sendPhoto(bot, 'dd');
  const seal = sealOf(bot, /sent for admin approval/);
  assert.match(seal, /\n1t logged · nothing moves until an admin approves\./);
  assert.match(seal, /⚠️ The load differs from the order: logged 1t of 3t ordered/);
  assert.doesNotMatch(seal, /differs from the order: sent/);
  assert.match(seal, /🚫 not recorded: 8803 · 1t \(gone\)\. They are not on this transfer: take them off the truck\./);
  assert.doesNotMatch(seal, /not loaded|8803 \(gone\)|It is not on this transfer/, 'a loose than is worded once, never also as a bale');
  const card = F.visible(F.sentTo(bot, '888').filter((c) => /awaiting your approval/.test(c.args.text)).pop());
  assert.match(card, /🚫 not recorded: 8803 · 1t \(gone\)/, 'the admin approves knowing what was left out');
  assert.equal(flips.length, 0);
});

test('A2 / A6 — a warehouse person\'s complete-bales-only load: more than ordered, and a bale left out, are said on his seal', async () => {
  fresh();
  const id = await raise([{ design: '9043-B', shade: '9', qty: 1 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', / 📦 8830$/); // 1B = the order: the review opens
  await press(bot, 'dd', /^◀ Back$/);
  await press(bot, 'dd', / 📦 8831$/);
  assert.equal(loadedLine(bot), 'Loaded: 2B');
  await press(bot, 'dd', /^✅ Review$/);
  await press(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  const seal = sealOf(bot, /sent for admin approval/);
  assert.match(seal, /⚠️ The load differs from the order: logged 2B of 1B ordered/);

  fresh();
  const id2 = await raise([{ design: '9043-B', shade: '9', qty: 2 }]);
  const bot2 = F.newBot();
  await accept(bot2, id2);
  await press(bot2, 'dd', / 📦 8830$/);
  await press(bot2, 'dd', / 📦 8831$/);
  await press(bot2, 'dd', /^🚚 Dispatch$/);
  rowOf(8831, 2).status = 'sold';
  await sendPhoto(bot2, 'dd');
  const seal2 = sealOf(bot2, /sent for admin approval/);
  assert.match(seal2, /🚫 not recorded: 8831 \(no longer complete\)\. It is not on this transfer: take it off the truck, or send its thans in a new transfer as loose thans\./);
  assert.match(seal2, /⚠️ The load differs from the order: logged 1B of 2B ordered/);
});

/* ── A3: the size of the record ─────────────────────────────────────── */

test('A3 — the parked package keeps a loose pick as its row id and the number it named only; the approval still moves it', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 1, thans: 6 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', / 📦 8801$/);
  await press(bot, 'dd', /All 6 loose thans/); // 1B + 6t = the order: the review opens
  await press(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  const pd = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON.pendingDispatch;
  assert.deepEqual(pd.picks.lines[0].b, [{ n: '8801', c: 'Dec26' }]);
  assert.equal(pd.picks.lines[0].t.length, 6);
  for (const p of pd.picks.lines[0].t) assert.deepEqual(Object.keys(p).sort(), ['n', 'u']);
  await raw(bot, '777')(adokOf(bot));
  assert.equal(onRoad().length, 11);
  assert.equal((await F.approvalQueueRepository.getByRequestId(id)).actionJSON.stage, 'in_transit');
});

/** One design, `bales` opened bales of 5 thans with 2 sold (3 loose each), real-length row ids. */
function looseHeap(bales) {
  F.STORE.length = 0;
  let row = 1;
  for (let i = 0; i < bales; i += 1) {
    const pkg = 9500 + i;
    for (let t = 1; t <= 5; t += 1) {
      row += 1;
      F.STORE.push({
        rowIndex: row, baleUid: `BAL-20261219-${pkg}-${(row * 7919 % 65536).toString(16).padStart(4, '0')}`,
        packageNo: String(pkg), thanNo: String(t), design: '9200', shade: '4', warehouse: 'Kano office',
        status: t <= 2 ? 'sold' : 'available', arrivalBatch: 'Dec26', productType: 'fabric', yards: 30, pricePerYard: 0,
      });
    }
  }
  F.bale(900, '9006', '3', 'Lagos', 1);
}

for (const who of ['dd', '777']) {
  test(`A3 — a load too large for the request's one cell is refused at the dispatch in true words, nothing moved (${who === 'dd' ? 'a warehouse person' : 'an admin'})`, async () => {
    fresh();
    looseHeap(200); // 600 loose thans
    const id = await raise([{ design: '9200', shade: '4', qty: 0, thans: 600 }]);
    const bot = F.newBot();
    await accept(bot, id, who);
    await press(bot, who, /All 600 loose thans/); // = the order: the review opens
    await press(bot, who, /^🚚 Dispatch$/);
    const writes = [];
    const realUpdate = F.approvalQueueRepository.updateActionJSON;
    F.approvalQueueRepository.updateActionJSON = async (rid, patch) => { writes.push(Object.keys(patch)); return realUpdate(rid, patch); };
    try {
      await sendPhoto(bot, who);
    } finally {
      F.approvalQueueRepository.updateActionJSON = realUpdate;
    }
    const said = F.visible(bot.callsTo('editMessageText').filter((c) => String((c.args.opts || {}).chat_id) === who).pop());
    assert.match(said, /This load is too large to record in one transfer: 600 loose thans\. Send at most about \d+ loose thans in one transfer, and the rest in a second one\./);
    assert.doesNotMatch(said, /try again/i);
    const fit = Number(said.match(/at most about (\d+) loose/)[1]);
    assert.ok(fit >= 300 && fit < 600, `about ${fit}`);
    assert.deepEqual(onRoad(), [], 'nothing moved');
    assert.equal(flips.length, 0);
    assert.deepEqual(writes, [], 'nothing was written to the request');
    const aj = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
    assert.equal(aj.stage, 'requested');
    assert.ok(!aj.pendingDispatch);
  });
}

/* ── A4 / A5: what one tap loads, and a bale of two shades ──────────── */

/** Extra rows with their own row numbers (the fixture's `bale` makes one shade a bale). */
let extraRow = 5000;
function rowsOf(pkg, specs) {
  for (const [th, shade, status] of specs) {
    extraRow += 1;
    F.STORE.push({
      rowIndex: extraRow, baleUid: `U-${pkg}-${th}`, packageNo: String(pkg), thanNo: String(th), design: '9031-C', shade,
      warehouse: 'Kano office', status, arrivalBatch: 'Dec26', productType: 'fabric', yards: 30, pricePerYard: 0,
    });
  }
}

test('A4 — `All N loose thans` names what one tap loads when a bale is held; all held reads so', async () => {
  fresh();
  const realFrozen = baleSwitch.frozenNumbers;
  baleSwitch.frozenNumbers = async () => ({ [baleKey('8810')]: 'R-4F72' });
  try {
    const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 }]);
    const bot = F.newBot();
    await accept(bot, id);
    assert.deepEqual(F.labels(lastIn(bot, 'dd'))[1], ['⬜ 🧵 All 4 loose thans · 2 held']);
    await press(bot, 'dd', /All 4 loose thans/);
    assert.equal(loadedLine(bot), 'Loaded: 4t');
    assert.deepEqual(F.labels(lastIn(bot, 'dd'))[1], ['✅ 🧵 All 4 loose thans · 2 held'], 'the ticked chip claims no more than is loaded');
    assert.match(F.visible(lastIn(bot, 'dd')), /🔒 8810: in a bale switch/);
    baleSwitch.frozenNumbers = async () => ({ [baleKey('8810')]: 'R-4F72', [baleKey('8803')]: 'R-4F72' });
    fresh();
    const id2 = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 6 }]);
    const bot2 = F.newBot();
    await accept(bot2, id2);
    assert.deepEqual(F.labels(lastIn(bot2, 'dd'))[1], ['🔒 🧵 6 loose thans held']);
    await press(bot2, 'dd', /6 loose thans held/);
    assert.equal(loadedLine(bot2), 'Loaded: 0B + 0t');
  } finally {
    baleSwitch.frozenNumbers = realFrozen;
  }
});

test('A5 / A6 — a complete bale of two shades loaded on one line is drawn so on the other, and a tap there changes nothing', async () => {
  fresh();
  rowsOf(8850, [[1, '3', 'available'], [2, '3', 'available'], [3, '3', 'available'], [4, '6', 'available'], [5, '6', 'available']]);
  const id = await raise([
    { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 3 },
    { design: '9031-C', shade: '6', shadeName: 'Black', qty: 2 },
  ]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', / 📦 8850$/);
  assert.equal(loadedLine(bot), 'Loaded: 1B');
  await press(bot, 'dd', /^➡ Next$/);
  assert.ok(F.labels(lastIn(bot, 'dd')).flat().includes('☑️ 📦 8850 · line 1'), JSON.stringify(F.labels(lastIn(bot, 'dd'))));
  await press(bot, 'dd', /📦 8850 · line 1/);
  assert.deepEqual(session().pl.map((p) => p.selB.length), [1, 0], 'ticked on exactly one line');
  assert.ok(toasts(bot).includes('8850 is loaded on line 1 — untick it there first.'));
  // Unticked on line 1, it can be loaded on line 2.
  await press(bot, 'dd', /^◀ Prev line$/);
  await press(bot, 'dd', /✅ 📦 8850$/);
  await press(bot, 'dd', /^➡ Next$/);
  await press(bot, 'dd', /⬜ 📦 8850$/);
  assert.deepEqual(session().pl.map((p) => p.selB.length), [0, 1]);
});

test('A5 — the opened-bale screen of a bale whose thans have two shades counts this line\'s shade and says the bale\'s own', async () => {
  fresh();
  rowsOf(8860, [[1, '3', 'sold'], [2, '3', 'available'], [3, '3', 'available'], [4, '6', 'available'], [5, '6', 'available']]);
  const id = await raise([{ design: '9031-C', shade: '6', shadeName: 'Black', qty: 0, thans: 2 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8860));
  assert.deepEqual(F.shownLines(lastIn(bot, 'dd')), ['🧵 Bale 8860 · 2 thans of 6 - Black left (4 in the bale)', 'Loaded: 0 of 2']);
  // A bale of one shade reads as spec 3.3 draws it.
  await press(bot, 'dd', /^⬅ Back$/);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8806));
  assert.deepEqual(F.shownLines(lastIn(bot, 'dd')), ['🧵 Bale 8806 · 4 thans left', 'Loaded: 0 of 4']);
});

/* ── A6: the tests the planted faults showed missing ─────────────────── */

/** 30 complete bales (2 thans) and 12 opened bales (3 left) of 9200 / 4, and one opened bale of 29 thans left. */
function bigStore() {
  F.STORE.length = 0;
  for (let i = 1; i <= 30; i += 1) F.bale(9100 + i, '9200', '4', 'Kano office', 2);
  for (let i = 1; i <= 12; i += 1) F.bale(9500 + i, '9200', '4', 'Kano office', 4, 1);
  F.bale(9600, '9200', '4', 'Kano office', 30, 1);
  F.bale(900, '9006', '3', 'Lagos', 1);
}
const BIG = [{ design: '9200', shade: '4', qty: 2, thans: 3 }];
const keyOf = (n) => session().pl[0].cb.find((c) => c.n === String(n)).key;
const obRows = (n) => session().pl[0].ob.find((o) => o.n === String(n)).rows.map((r) => String(r.r));

test('A6 — page 2 of the complete bales: the chip tapped by its label ticks THAT bale', async () => {
  fresh(); bigStore();
  const id = await raise(BIG);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', /^Next ▶$/);
  await press(bot, 'dd', / 📦 9126$/);
  assert.deepEqual(session().pl[0].selB, [keyOf(9126)]);
  assert.ok(F.labels(lastIn(bot, 'dd')).flat().includes('✅ 📦 9126'));
});

test('A6 — page 2 of the opened bales: the row and its ➡️, tapped as drawn, are THAT bale', async () => {
  fresh(); bigStore();
  const id = await raise(BIG);
  const bot = F.newBot();
  await accept(bot, id);
  const nexts = () => F.kbRows(lastIn(bot, 'dd')).filter((r) => r.length === 1 && r[0].text === 'Next ▶');
  // The second Next ▶ pages the opened bales.
  await raw(bot, 'dd')(nexts()[1][0].callback_data);
  await press(bot, 'dd', / 🧵 9510 · 3 thans$/);
  assert.deepEqual([...session().pl[0].selT].sort(), obRows(9510).sort());
  await raw(bot, 'dd')(openOf(bot, 'dd', 9511));
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[0], '🧵 Bale 9511 · 3 thans left');
});

test('A6 — an opened bale of more than 24 thans: `#26` on its page 2 ticks than 26', async () => {
  fresh(); bigStore();
  const id = await raise(BIG);
  const bot = F.newBot();
  await accept(bot, id);
  const nexts = () => F.kbRows(lastIn(bot, 'dd')).filter((r) => r.length === 1 && r[0].text === 'Next ▶');
  await raw(bot, 'dd')(nexts()[1][0].callback_data);
  await raw(bot, 'dd')(openOf(bot, 'dd', 9600));
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[0], '🧵 Bale 9600 · 29 thans left');
  await press(bot, 'dd', /^Next ▶$/);
  await press(bot, 'dd', /^⬜ #26 /);
  const r26 = F.STORE.find((r) => r.packageNo === '9600' && r.thanNo === '26');
  assert.deepEqual(session().pl[0].selT, [String(r26.rowIndex)]);
});

test('A6 — All loose thans after one than was ticked by hand loads the rest; an opened bale\'s row after one than loads the bale', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 9 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8803));
  await press(bot, 'dd', /^⬜ #2 /);
  await press(bot, 'dd', /^⬅ Back$/);
  assert.equal(loadedLine(bot), 'Loaded: 1t');
  await press(bot, 'dd', /All 6 loose thans/);
  assert.equal(loadedLine(bot), 'Loaded: 6t', 'the rest is added, nothing is unticked');
  await press(bot, 'dd', /All 6 loose thans/);
  assert.equal(loadedLine(bot), 'Loaded: 0B + 0t');
  await raw(bot, 'dd')(openOf(bot, 'dd', 8803));
  await press(bot, 'dd', /^⬜ #3 /);
  await press(bot, 'dd', /^⬅ Back$/);
  assert.deepEqual(F.labels(lastIn(bot, 'dd'))[2], ['◪ 🧵 8803 · 4 thans', '➡️']);
  await press(bot, 'dd', / 🧵 8803 · 4 thans$/);
  assert.equal(loadedLine(bot), 'Loaded: 4t', 'a partly loaded bale\'s row takes the rest');
});

test('A6 — a loose than whose row has no id of its own yet (ids minted at the dispatch) is moved', async () => {
  fresh();
  // 8815's rows are legacy: no id on the sheet yet.
  for (const r of F.STORE.filter((x) => x.packageNo === '8815')) { r.baleUid = `BAL-LEGACY-${r.rowIndex}`; r._legacy = true; }
  F.inventoryRepository.ensureRowUids = async (rows) => {
    const out = new Map();
    for (const r of rows) {
      const live = F.STORE.find((x) => x.rowIndex === r.rowIndex);
      if (live._legacy) { live.baleUid = `BAL-20261219-${live.packageNo}-${live.thanNo}a0`; live._legacy = false; }
      out.set(r.rowIndex, live.baleUid);
    }
    return out;
  };
  const id = await raise([{ design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }]);
  const bot = F.newBot();
  await accept(bot, id, '777');
  await press(bot, '777', /All 3 loose thans/);
  await press(bot, '777', /^🚚 Dispatch$/);
  await sendPhoto(bot, '777');
  assert.deepEqual(onRoad(), ['8815/3@Lagos', '8815/4@Lagos', '8815/5@Lagos']);
  const aj = (await F.approvalQueueRepository.getByRequestId(id)).actionJSON;
  assert.equal(aj.stage, 'in_transit');
  assert.ok(aj.baleUids.every((u) => /^BAL-20261219-8815-/.test(u)));
});

test('A6 — ✅ Review with nothing loaded offers no Dispatch', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', /^✅ Review$/);
  const card = lastIn(bot, 'dd');
  assert.match(F.shownLines(card)[0], /— nothing loaded yet$/);
  assert.ok(!F.datas(card).includes('trf:bl:go'));
  assert.deepEqual(F.labels(card), [['◀ Back to bales'], ['❌ Decline']]);
});

test('A6 — a bale a waiting switch holds cannot be ticked from the search results', async () => {
  fresh(); bigStore();
  const realFrozen = baleSwitch.frozenNumbers;
  baleSwitch.frozenNumbers = async () => ({ [baleKey('9112')]: 'R-4F72' });
  try {
    const id = await raise(BIG);
    const bot = F.newBot();
    await accept(bot, id);
    await press(bot, 'dd', /^🔎 Search bale #$/);
    await F.controller.handleMessage(bot, { message_id: 99, date: 1, chat: { id: 'dd', type: 'private' }, from: { id: 'dd' }, text: '9112' });
    assert.deepEqual(F.labels(lastIn(bot, 'dd'))[0], ['🔒 📦 9112']);
    await press(bot, 'dd', /📦 9112$/);
    assert.deepEqual(session().pl[0].selB, []);
  } finally {
    baleSwitch.frozenNumbers = realFrozen;
  }
});

test('A6 — grid taps arriving on the review or the search step change nothing', async () => {
  fresh(); bigStore();
  const id = await raise(BIG);
  const bot = F.newBot();
  await accept(bot, id);
  const chip = cbOf(bot, 'dd', / 📦 9101$/);
  const all = cbOf(bot, 'dd', /All \d+ loose thans/);
  const open = openOf(bot, 'dd', 9501);
  const page = cbOf(bot, 'dd', /^Next ▶$/);
  await press(bot, 'dd', /^🔎 Search bale #$/);
  for (const d of [chip, all, open, page]) await raw(bot, 'dd')(d);
  assert.equal(session().step, 'dispatch_search');
  assert.deepEqual([session().pl[0].selB.length, session().pl[0].selT.length], [0, 0]);
  await press(bot, 'dd', /^◀ Back to bales$/);
  await press(bot, 'dd', /^✅ Review$/);
  for (const d of [chip, all, open, page]) await raw(bot, 'dd')(d);
  assert.equal(session().step, 'dispatch_confirm');
  assert.deepEqual([session().pl[0].selB.length, session().pl[0].selT.length], [0, 0]);
  assert.ok(toasts(bot).some((t) => /review is on screen/.test(t)));
});

test('A6 — no auto-advance after an untick, even when the untick meets the order', async () => {
  fresh(); bigStore();
  const id = await raise(BIG); // 2B + 3t
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', / 📦 9101$/);
  await press(bot, 'dd', / 📦 9102$/);
  await press(bot, 'dd', / 📦 9103$/);
  await press(bot, 'dd', / 🧵 9501 · 3 thans$/); // 3B + 3t: more than ordered, no jump
  assert.equal(session().step, 'dispatch_pick');
  await press(bot, 'dd', /✅ 📦 9103$/); // 2B + 3t = the order, by an UNTICK
  assert.equal(session().step, 'dispatch_pick', 'the line stays on screen');
  assert.equal(loadedLine(bot), 'Loaded: 2B + 3t');
});

test('A6 — the picker\'s header for a typed order: complete pin, opened pin, a pin not in the store, two shades, thans with no number', async () => {
  fresh();
  rowsOf(8850, [[1, '3', 'available'], [2, '3', 'available'], [3, '6', 'available']]);
  rowsOf('', [[1, '3', 'available']]);
  const id = await raise([{
    design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, bales: ['8801', '9999'], thans: 3, looseFrom: [{ packageNo: '8803', thans: 3 }],
  }]);
  const bot = F.newBot();
  await accept(bot, id);
  const lines = F.shownLines(lastIn(bot, 'dd'));
  assert.deepEqual(lines.slice(5), [
    '📌 Ordered: 8801 · 9999 · 8803 (3t)',
    '⚠️ 9999 is not here',
    'ℹ️ 8850 also holds other shades: it travels whole.',
    'ℹ️ 1 than without a bale number is not offered.',
  ]);
  assert.ok(session().pl.every((p) => !p.selB.length && !p.selT.length), 'a pin is never ticked by the bot');
});

test('A1 — a tap kept from one opened bale\'s screen, arriving on another bale\'s screen, changes nothing', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 6 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8803));
  const kept = cbOf(bot, 'dd', /^⬜ #2 /);
  const keptAll = cbOf(bot, 'dd', /^📦 Take all 4$/);
  await press(bot, 'dd', /^⬅ Back$/);
  await raw(bot, 'dd')(openOf(bot, 'dd', 8810));
  await raw(bot, 'dd')(kept);
  await raw(bot, 'dd')(keptAll);
  assert.deepEqual(session().pl[0].selT, [], 'nothing of 8810 (or of 8803) is ticked');
  assert.equal(F.shownLines(lastIn(bot, 'dd'))[0], '🧵 Bale 8810 · 2 thans left');
  assert.ok(toasts(bot).includes('That screen is closed — use the card on screen.'));
});

test('A2 — a loose than whose bale is complete again at the approval: off the truck, or a new transfer — never "send the transfer back"', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 6 }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', /All 6 loose thans/); // 6t = the order: the review opens
  await press(bot, 'dd', /^🚚 Dispatch$/);
  await sendPhoto(bot, 'dd');
  rowOf(8803, 1).status = 'available'; // its sold than came back: 8803 is a complete bale again
  await raw(bot, '777')(adokOf(bot));
  const answer = F.visible(bot.callsTo('editMessageText').filter((c) => /approved by you, dispatched/.test(c.args.text)).pop());
  const toDd = F.visible(F.sentTo(bot, 'dd').filter((c) => /approved\*/.test(c.args.text)).pop());
  for (const text of [answer, toDd]) {
    assert.match(text, /🚫 not recorded: 8803 · 4t \(bale complete again\)\. Take them off the truck; to send them, raise a new transfer and pick 8803 as a complete bale\./);
    assert.doesNotMatch(text, /send the transfer back/);
  }
  assert.deepEqual(onRoad(), ['8810/4@Lagos', '8810/5@Lagos'], 'a complete bale is never opened by a transfer (D2)');
});

/* ── Final narrow check — rule 4 on the new review: a typed order's numbers ── */

test('final check — the review says in words when the bales loaded are not the typed order\'s numbers', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 1, bales: ['8801'] }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', /📦 8802$/);            // the order named 8801; he loads 8802
  const review = F.visible(lastIn(bot, 'dd'));
  assert.match(review, /dispatch 1B\?/);
  assert.ok(review.includes('⚠️ 9031-C / 3 - Gray: order asked for 8801 — you are dispatching 8802 instead'), review);
  assert.ok(review.includes('Only dispatch a different bale if it is what is PHYSICALLY loaded.'), review);
});

test('final check — no such warning when the typed numbers are the ones loaded; a pin left out reads "not selected"', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, bales: ['8801', '8802'] }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', /📦 8801$/);
  await press(bot, 'dd', /📦 8802$/);
  assert.ok(!/order asked for/.test(F.visible(lastIn(bot, 'dd'))), 'the pinned bales were loaded');
  // The same order with only one of its two numbers loaded.
  fresh();
  const id2 = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, bales: ['8801', '8802'] }]);
  const bot2 = F.newBot();
  await accept(bot2, id2);
  await press(bot2, 'dd', /📦 8801$/);
  await press(bot2, 'dd', /^✅ Review$|^➡ Next$/);
  const review = F.visible(lastIn(bot2, 'dd'));
  assert.ok(review.includes('⚠️ 9031-C / 3 - Gray: order asked for 8802 — not selected'), review);
});

test('final check — loose thans loaded from another opened bale than the typed one are said in words', async () => {
  fresh();
  const id = await raise([{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 0, thans: 2, looseFrom: [{ packageNo: '8803', thans: 2 }] }]);
  const bot = F.newBot();
  await accept(bot, id);
  await press(bot, 'dd', / 🧵 8810 · /);          // the order named 8803; he loads the thans of 8810
  const review = F.visible(lastIn(bot, 'dd'));
  assert.ok(review.includes('⚠️ 9031-C / 3 - Gray: order asked for loose thans of 8803 — you are loading from 8810 instead'), review);
  assert.ok(review.includes('Only dispatch a different bale if it is what is PHYSICALLY loaded.'), review);
});
