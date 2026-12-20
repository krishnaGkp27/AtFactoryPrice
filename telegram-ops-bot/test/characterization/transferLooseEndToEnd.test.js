'use strict';
/**
 * TRF-26 (spec 5h step 4, part B) — end to end on the REAL stock code.
 *
 * Every other characterization test of the feature stubs the stock write.
 * Here the real src/repositories/inventoryRepository.js and
 * src/services/stockEngine.js run over a fake Google Sheet (sheetsClient is
 * the fake; nothing above it is stubbed: getAll, transitionBales and
 * ensureRowUids are the real ones), driven through the real controller on a
 * bot that refuses what Telegram refuses:
 *
 *   1. a warehouse person raises 2B + 6t and 3t on the tile, loads one
 *      complete bale, all loose thans of a line and single thans of an opened
 *      bale, sends the photo; an admin approves; the receiver reports a part
 *      delivery, an admin confirms it, the rest arrives — the Inventory cells
 *      of every row, the request's fields and the thans left in the opened
 *      bale checked after each step;
 *   2. the same with an ADMIN dispatching (stock moves at once) and a reject
 *      after a part delivery (only what is on the road goes home);
 *   3. section 6: a store of complete bales only, one order carried through
 *      to received twice, valve ON and valve OFF — the same cells after every
 *      step and the same text on every card, list row and notice after Send;
 *   4. a legacy row (raised and dispatched with the valve off, on the road)
 *      received with the valve ON exactly as today.
 *
 * Zero credentials, no network; every name and number is made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'dd,rr';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { SRC } = require('../helpers/controllerHarness');

// The real stock read, taken before the fixture puts its own over it.
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const REAL = {
  getAll: inventoryRepository.getAll,
  transitionBales: inventoryRepository.transitionBales,
  ensureRowUids: inventoryRepository.ensureRowUids,
};
const F = require('../helpers/transferLooseFixture').setup();
inventoryRepository.getAll = REAL.getAll;
assert.equal(F.inventoryRepository, inventoryRepository, 'one module');
assert.equal(inventoryRepository.transitionBales, REAL.transitionBales, 'the real write');
assert.equal(inventoryRepository.ensureRowUids, REAL.ensureRowUids, 'the real id minting');

const transferService = require(path.join(SRC, 'services/transferService'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'load.jpg' });

const TODAY = F.dates.todayInLagos();

/* ── the sheet ─────────────────────────────────────────────────────────── */

/** The fixture's stock, written as real Inventory cells (rows 2…, in order). */
function writeSheet() {
  const rows = F.STORE.map((o) => {
    const r = new Array(23).fill('');
    r[0] = o.packageNo; r[3] = o.design; r[4] = o.shade; r[5] = o.thanNo; r[6] = o.yards; r[7] = o.status;
    r[8] = o.warehouse; r[10] = '2026-01-01'; r[17] = o.baleUid; r[18] = '2026-01-01'; r[21] = o.arrivalBatch;
    return r;
  });
  F.fakeSheets._store.set('Inventory', [inventoryRepository.HEADERS, ...rows]);
  inventoryRepository.invalidateCache();
}

/** The sheet as it stands: `{uid → {pkg, than, status, wh}}`. */
function cells() {
  const out = {};
  for (const r of F.fakeSheets._store.get('Inventory').slice(1)) {
    out[r[17]] = { pkg: String(r[0]), than: String(r[5]), status: String(r[7]), wh: String(r[8]) };
  }
  return out;
}
/** `status@store` of every row of one bale number, in than order. */
const at = (pkg) => Object.values(cells()).filter((c) => c.pkg === String(pkg)).map((c) => `${c.status}@${c.wh}`);

function reset(opts) {
  F.reset(opts);
  writeSheet();
}

/* ── the people ────────────────────────────────────────────────────────── */

async function sendPhoto(bot, uid) {
  await F.controller.handleFileMessage(bot, { chat: { id: uid }, from: { id: uid, first_name: uid }, photo: [{ file_id: `F-${uid}` }] });
}
const row = (id) => F.approvalQueueRepository.getByRequestId(id);
const tokOf = (r) => (Date.parse(r.actionJSON.pendingDispatch.submittedAt) || 0).toString(36);

/** The receiver ticks `chips` (labels) on the arrival picker, confirms, and sends the photo. */
async function partDelivery(bot, id, chips) {
  await F.tapper(bot, 'rr')(`trf:rcvp:${id}`);
  const pickerTap = async (re) => {
    const b = F.kbRows(F.screen(bot, 'rr')).flat().find((x) => re.test(x.text));
    assert.ok(b, `a chip ${re} on ${JSON.stringify(F.labels(F.screen(bot, 'rr')))}`);
    await F.controller.handleCallbackQuery(bot, F.cb(b.callback_data, 'rr', F.sessionStore.get('rr').flowMessageId));
  };
  for (const label of chips) await pickerTap(new RegExp(`^⬜ ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  await pickerTap(/^✅ Confirm /);
  await sendPhoto(bot, 'rr');
}

/** Ids and times normalised: two runs get other request numbers and clocks. */
const plain = (v) => String(v == null ? '' : v)
  .replace(/TR-\d{8}-\d{3}/g, 'TR-ID')
  .replace(/\d{2}[A-Z][a-z]{2}·\d{2}/g, 'REF')
  .replace(/\b\d{1,2}:\d{2}\b/g, 'HH:MM');

/** Every text and caption the bot drew from call `from` on, normalised (keyboards are not text). */
function texts(bot, from = 0) {
  const out = [];
  for (const c of bot.calls.slice(from)) {
    const a = c.args || {};
    const chat = String(a.chatId !== undefined ? a.chatId : ((a.opts || {}).chat_id));
    if (typeof a.text === 'string' && ['sendMessage', 'editMessageText'].includes(c.method)) out.push(`${chat}| ${plain(a.text)}`);
    if (a.opts && typeof a.opts.caption === 'string') out.push(`${chat}| caption: ${plain(a.opts.caption)}`);
  }
  return out;
}

/** Every text, caption and button — for the token grep. */
function everything(bot) {
  const out = [];
  for (const c of bot.calls) {
    const a = c.args || {};
    if (typeof a.text === 'string') out.push(a.text);
    if (a.opts && typeof a.opts.caption === 'string') out.push(a.opts.caption);
    if (a.opts && typeof a.opts.text === 'string') out.push(a.opts.text);
    for (const b of F.kbRows(c).flat()) out.push(String(b.text));
  }
  return out;
}
function noTokens(bot) {
  for (const t of everything(bot)) assert.doesNotMatch(t, /t#\d/, `a receipt token reached a person: ${t}`);
}

/**
 * The lists, as people read them now: 📋 Transfers and the 🛂 inbox's
 * transfers (admin 888), My Requests (the requester, dd) and My Tasks (dd
 * and rr). Text and row buttons, normalised.
 */
async function lists(bot) {
  const out = [];
  const grab = (uid) => {
    const c = F.screen(bot, uid);
    out.push(`${uid}| ${plain(F.textOf(c))}`, ...F.labels(c).flat().map((t) => `${uid}| [${plain(t)}]`));
  };
  await F.tapper(bot, '888')('trf:list'); grab('888');
  await F.tapper(bot, '888')('act:approvals_inbox');
  await F.tapper(bot, '888')('abx:cat:transfers'); grab('888');
  await F.tapper(bot, 'dd')('myr:l:m:w:0'); grab('dd');
  await F.tapper(bot, 'dd')('myr:l:m:a:0'); grab('dd');
  for (const uid of ['dd', 'rr']) {
    const q = await F.transferFlow.myQueueSection(uid);
    out.push(...q.lines.map((l) => `${uid}| task ${plain(l)}`), ...q.rows.flat().map((b) => `${uid}| [${plain(b.text)}]`));
  }
  for (const uid of ['888', 'dd']) F.sessionStore.clear(uid);
  return out;
}

const STEPS = {
  /** Tile → Kano office → 9031-C → a shade chip. */
  async toShade(bot, uid, shadeRe) {
    const tap = F.tapper(bot, uid);
    await tap('act:transfer_stock');
    await tap('trf:wh:0');
    assert.ok(await F.tapChip(bot, uid, /^9031-C/), 'design 9031-C');
    assert.ok(await F.tapChip(bot, uid, shadeRe), `shade ${shadeRe}`);
    return tap;
  },
  /** Lagos, store stock, Send: the request id. */
  async send(bot, uid) {
    const tap = F.tapper(bot, uid);
    await tap('trf:dest:0');
    await tap('trf:u:stock');
    await tap('trf:send');
    const all = await F.transfers();
    return all[all.length - 1].requestId;
  },
};

/** The order of scenario 1 and 2: Gray 2B + 6t and White 3t (Kano office → Lagos, store stock). */
const ORDER = [
  { design: '9031-C', shade: '3', qty: 2, thans: 6, shadeName: 'Gray' },
  { design: '9031-C', shade: '1', qty: 0, thans: 3, shadeName: 'White' },
];
/**
 * The load: on Gray one complete bale (8801) and all its loose thans (8803's
 * 4 and 8810's 2); on White two single thans of the opened bale 8815 (#3, #4).
 */
const LOAD_TAPS = ['trf:bl:c:0', 'trf:bl:la', 'trf:bl:nx', 'trf:bl:od:0', 'trf:bl:ot:0', 'trf:bl:ot:1', 'trf:bl:ob', 'trf:bl:nx', 'trf:bl:go'];
const GRAY_UIDS = ['U-8803-2', 'U-8803-3', 'U-8803-4', 'U-8803-5', 'U-8810-4', 'U-8810-5'];
const WHITE_UIDS = ['U-8815-3', 'U-8815-4'];
const B8801 = ['U-8801-1', 'U-8801-2', 'U-8801-3', 'U-8801-4', 'U-8801-5'];
const KANO = 'available@Kano office';

/** The cells the load did not touch: 8802 complete at the source, 8815 #5 left there under its own number. */
function assertSourceKept() {
  assert.deepEqual(at(8802), Array(5).fill(KANO), '8802 was not loaded: whole at the source');
  assert.deepEqual(at(8815), ['sold@Kano office', 'sold@Kano office', ...at(8815).slice(2, 4), KANO]);
  const c = cells()['U-8815-5'];
  assert.deepEqual(c, { pkg: '8815', than: '5', status: 'available', wh: 'Kano office' }, 'the than left in the opened bale: available at the source, same number');
  for (const n of [8805, 8806, 8816, 8817, 8830, 8831, 7001]) assert.ok(at(n).every((x) => x.endsWith('@Kano office')), `${n} untouched`);
}
const statusesOf = (uids) => [...new Set(uids.map((u) => `${cells()[u].status}@${cells()[u].wh}`))];

test('1 — a warehouse person raises 2B + 6t and 3t, loads on the picker, an admin approves, a part delivery is confirmed, the rest arrives: the real sheet at every step', async () => {
  reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '1';
  const bot = F.newBot();
  // The order, on the tile, by the warehouse person himself.
  let tap = await STEPS.toShade(bot, 'dd', /^3 - Gray/);
  await tap('trf:qe');
  await tap('trf:more');
  assert.ok(await F.tapChip(bot, 'dd', /^1 - White/));
  await tap('trf:qe');
  const id = await STEPS.send(bot, 'dd');
  let r = await row(id);
  assert.equal(r.actionJSON.unitMode, 'bt');
  assert.deepEqual(r.actionJSON.lines, ORDER);
  assert.deepEqual(r.actionJSON.dispatcher, 'dd');
  const before = cells();
  const L0 = await lists(bot);
  assert.ok(L0.includes(`888| [REF · 🔴 KAN▸LAG · 2B + 9t]`), L0.join('\n'));
  assert.ok(L0.some((l) => /^888\| .*B complete bales · t loose thans/s.test(l)), 'the inbox legend says what t is');
  assert.ok(L0.includes('dd| [🚚 Dispatch · REF · KAN▸LAG · 2B + 9t]'));

  // The load, on the new picker; the photo parks it for an admin: nothing moves.
  tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  for (const d of LOAD_TAPS) await tap(d);
  await sendPhoto(bot, 'dd');
  assert.deepEqual(cells(), before, 'a warehouse person\'s load moves nothing before an admin');
  r = await row(id);
  assert.equal(r.actionJSON.stage, 'admin_review');
  const pd = r.actionJSON.pendingDispatch;
  assert.equal(pd.mode, 'bt');
  assert.deepEqual(pd.bales, ['8801']);
  assert.deepEqual(pd.openedBales, ['8803', '8810', '8815']);
  assert.deepEqual(pd.baleUids, [...B8801, ...GRAY_UIDS, ...WHITE_UIDS]);
  const L1 = await lists(bot);
  assert.ok(L1.includes('888| [REF · 🛂 KAN▸LAG · 2B + 9t]'), 'parked: the order until the load is on the road');

  // An admin approves on the card: the load is on the road, by row id.
  const onRoad = bot.calls.length;
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(r)}`);
  r = await row(id);
  const aj = r.actionJSON;
  assert.equal(aj.stage, 'in_transit');
  assert.equal(r.status, 'pending');
  assert.deepEqual(aj.bales, ['8801']);
  assert.deepEqual(aj.openedBales, ['8803', '8810', '8815']);
  assert.deepEqual(aj.units, ['8801', 't#0', 't#1']);
  assert.deepEqual(aj.baleUids, [...B8801, ...GRAY_UIDS, ...WHITE_UIDS]);
  assert.deepEqual(aj.dispatched.map((d) => ({ bales: d.bales, baleAt: d.baleAt, sent: d.sent, requested: d.requested, thans: d.thans, reqThans: d.reqThans, thanUids: d.thanUids, looseFrom: d.looseFrom })), [
    { bales: ['8801'], baleAt: [[0, 5]], sent: 1, requested: 2, thans: 6, reqThans: 6, thanUids: GRAY_UIDS, looseFrom: [{ packageNo: '8803', thans: 4 }, { packageNo: '8810', thans: 2 }] },
    { bales: [], baleAt: [], sent: 0, requested: 0, thans: 2, reqThans: 3, thanUids: WHITE_UIDS, looseFrom: [{ packageNo: '8815', thans: 2 }] },
  ]);
  assert.equal(aj.differs, true);
  assert.equal(aj.pendingDispatch, null);
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS, ...WHITE_UIDS]), ['in_transit@Lagos']);
  // Every loose row keeps its own bale and than number.
  for (const u of [...GRAY_UIDS, ...WHITE_UIDS]) assert.equal(cells()[u].pkg, u.split('-')[1], `${u} keeps its number`);
  assertSourceKept();
  const L2 = await lists(bot);
  assert.ok(L2.includes('888| [REF · 🟡 KAN▸LAG · 1B + 8t]'), 'on the road: the load');
  assert.ok(L2.includes('rr| [📦 Receive · REF · KAN▸LAG · 1B + 8t]'));
  assert.ok(L2.some((l) => /^dd\| .*Transfer · KAN▸LAG · 1B \+ 8t/s.test(l)), 'My Requests in B + t');

  // The receiver reports 8801 and the Gray loose thans; an admin confirms it.
  await partDelivery(bot, id, ['8801', '🧵 Gray · 6 loose']);
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS, ...WHITE_UIDS]), ['in_transit@Lagos'], 'a report moves nothing');
  await F.tapper(bot, '777')(`trf:rcyes:${id}:1`);
  r = await row(id);
  assert.equal(r.status, 'pending');
  assert.equal(r.actionJSON.stage, 'in_transit');
  assert.deepEqual(r.actionJSON.receivedBales, ['8801', 't#0']);
  assert.deepEqual([...r.actionJSON.receivedUids].sort(), [...B8801, ...GRAY_UIDS].sort());
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS]), ['available@Lagos']);
  assert.deepEqual(statusesOf(WHITE_UIDS), ['in_transit@Lagos'], 'the White thans are still on the road');
  for (const u of GRAY_UIDS) assert.equal(cells()[u].pkg, u.split('-')[1], `${u} received under its own number`);
  assertSourceKept();
  const L3 = await lists(bot);
  assert.ok(L3.includes('888| [REF · 🟡 KAN▸LAG · 1/1B + 6/8t]'), L3.join('\n'));
  assert.ok(L3.includes('rr| [📦 Receive · REF · KAN▸LAG · 1/1B + 6/8t]'));
  assert.ok(L3.some((l) => l === 'rr| task      🚚 1/1B + 6/8t received — confirm the rest as it arrives'), L3.join('\n'));
  assert.ok(L3.some((l) => /📦 1\/1B \+ 6\/8t received/.test(l)), '📋 Transfers counts the part delivery in B + t');

  // The rest arrives: reported, confirmed, closed.
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  await F.tapper(bot, '777')(`trf:rcyes:${id}:2`);
  r = await row(id);
  assert.equal(r.status, 'approved');
  assert.deepEqual(r.actionJSON.receivedBales, ['8801', 't#0', 't#1']);
  assert.deepEqual([...r.actionJSON.receivedUids].sort(), [...B8801, ...GRAY_UIDS, ...WHITE_UIDS].sort());
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS, ...WHITE_UIDS]), ['available@Lagos']);
  for (const u of WHITE_UIDS) assert.equal(cells()[u].pkg, '8815');
  assertSourceKept();
  const L4 = await lists(bot);
  assert.ok(L4.some((l) => /^dd\| .*✅ received/s.test(l)), 'My Requests: received');
  assert.ok(L4.some((l) => /^888\| 🚚 \*Open transfers\*\n+_None/.test(l)), 'no longer an open transfer');
  assert.ok(L4.includes('888| [REF · 🟢 KAN▸LAG · 1B + 8t]'), 'received in full: the plain count, no fraction');
  // D6 — from the load onward nobody who is not an admin reads a loose than's bale number.
  for (const c of bot.calls.slice(onRoad)) {
    const a = c.args || {};
    const chat = String(a.chatId !== undefined ? a.chatId : ((a.opts || {}).chat_id));
    if (!['dd', 'rr'].includes(chat)) continue;
    for (const t of [a.text, a.opts && a.opts.caption, ...F.kbRows(c).flat().map((b) => b.text)]) {
      if (typeof t === 'string') assert.doesNotMatch(t, /\b(8803|8810|8815)\b/, `D6 — ${chat}: ${t}`);
    }
  }
  F.checkKeyboards(bot);
  noTokens(bot);
});


test('2 — an ADMIN dispatches (stock moves at once), a part delivery, then a reject: only what is on the road goes home, to the source', async () => {
  reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const made = await transferService.createTransferRequest({
    from: 'Kano office', to: 'Lagos', lines: ORDER.map((l) => ({ ...l })), requestedBy: '777', dispatcher: '777', receiver: 'rr',
    unitMode: 'bt', purpose: { code: 'stock' },
  });
  const id = made.requestId;
  const bot = F.newBot();
  const tap = F.tapper(bot, '777');
  await tap(`trf:acc:${id}`);
  for (const d of LOAD_TAPS) await tap(d);
  await sendPhoto(bot, '777');
  // An admin's dispatch needs nobody else: on the road at once.
  let r = await row(id);
  assert.equal(r.actionJSON.stage, 'in_transit');
  assert.equal(r.actionJSON.pendingDispatch, null);
  assert.deepEqual(r.actionJSON.units, ['8801', 't#0', 't#1']);
  assert.deepEqual(r.actionJSON.bales, ['8801']);
  assert.deepEqual(r.actionJSON.openedBales, ['8803', '8810', '8815']);
  assert.deepEqual(r.actionJSON.baleUids, [...B8801, ...GRAY_UIDS, ...WHITE_UIDS]);
  assert.deepEqual(r.actionJSON.dispatched.map((d) => d.baleAt), [[[0, 5]], []]);
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS, ...WHITE_UIDS]), ['in_transit@Lagos']);
  assertSourceKept();
  const seal = F.shownLines(F.screen(bot, '777'));
  assert.ok(seal.some((l) => /1B \+ 8t/.test(l)), `the seal counts in B + t: ${seal.join(' / ')}`);

  // A part delivery of the White thans; the gate is off: they move at once.
  await partDelivery(bot, id, ['🧵 White · 2 loose']);
  r = await row(id);
  assert.deepEqual(r.actionJSON.receivedBales, ['t#1']);
  assert.deepEqual([...r.actionJSON.receivedUids].sort(), [...WHITE_UIDS].sort());
  assert.deepEqual(statusesOf(WHITE_UIDS), ['available@Lagos']);
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS]), ['in_transit@Lagos']);
  const L = await lists(bot);
  assert.ok(L.includes('888| [REF · 🟡 KAN▸LAG · 0/1B + 2/8t]'), L.join('\n'));

  // ⚠️ Reject: what is still on the road goes home to Kano office; the White thans stay at Lagos.
  await F.tapper(bot, 'rr')(`trf:rej:${id}`);
  await F.tapper(bot, 'rr')(`trf:rejc:${id}`);
  r = await row(id);
  assert.equal(r.status, 'rejected');
  assert.deepEqual(statusesOf([...B8801, ...GRAY_UIDS]), [KANO], 'home: the complete bale and the Gray loose thans');
  assert.deepEqual(statusesOf(WHITE_UIDS), ['available@Lagos'], 'received earlier: they stay');
  assert.deepEqual(at(8801), Array(5).fill(KANO), '8801 is whole again at the source');
  assert.deepEqual(at(8803), ['sold@Kano office', KANO, KANO, KANO, KANO], '8803 back under its own number');
  assert.deepEqual(at(8810), ['sold@Kano office', 'sold@Kano office', 'sold@Kano office', KANO, KANO]);
  assert.deepEqual(at(8815), ['sold@Kano office', 'sold@Kano office', 'available@Lagos', 'available@Lagos', KANO], 'two thans at Lagos, one left at the source, one number');
  const done = F.shownLines(F.screen(bot, 'rr'));
  assert.match(done[0], /rejected — 1B \+ 6t reverted to Kano office\. 2t received earlier stay at Lagos\./);
  // The closed row keeps its split: 2t are at Lagos, the rest went home.
  const transferRow = require(path.join(SRC, 'services/transferRow'));
  assert.equal(transferRow.label(r).replace(/^\S+/, 'REF'), 'REF · ❌ KAN▸LAG · 0/1B + 2/8t');
  await F.tapper(bot, '777')('myr:l:m:r:0');
  assert.match(F.visible(F.screen(bot, '777')), /Transfer · KAN▸LAG · 0\/1B \+ 2\/8t/, 'My Requests (rejected) in B + t');
  F.checkKeyboards(bot);
  noTokens(bot);
});


/* ── section 6 — a transfer with no loose thans reads as today ──────────── */

/** A store of complete bales only: 8801, 8802 (9031-C Gray), 8830, 8831 (9043-B); Lagos keeps its 900. */
function completeOnly(opts) {
  reset(opts);
  const keep = new Set(['8801', '8802', '8830', '8831', '900']);
  for (let i = F.STORE.length - 1; i >= 0; i -= 1) if (!keep.has(F.STORE[i].packageNo)) F.STORE.splice(i, 1);
  writeSheet();
}

/**
 * One ordinary order — 9031-C Gray 1 bale, 9043-B 2 bales — raised by the
 * warehouse person on the tile, loaded, approved by an admin, a part delivery
 * of one bale confirmed, the rest received and confirmed. `loose` is the
 * valve while the order is raised and loaded; `onAfterLoad` turns it on once
 * the load is on the road (a legacy row received with the feature on).
 * @returns {{a:string[], b:string[], c:string[], steps:object[], lists:string[][], aj:object}}
 *   a: every text from Send to Accept · b: from the load photo on · c: from the
 *   moment the load is on the road · steps: the sheet after each step
 */
async function ordinary({ loose, onAfterLoad = false }) {
  completeOnly({ loose });
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '1';
  const bot = F.newBot();
  const lb = F.newBot(); // the lists are read on their own bot: they are compared on their own
  const steps = [];
  const listed = [];
  const snap = async () => { steps.push(cells()); listed.push(await lists(lb)); };
  let tap = await STEPS.toShade(bot, 'dd', /^3 /);
  await tap(loose ? 'trf:qtyb:1' : 'trf:qty:1');
  await tap('trf:more');
  assert.ok(await F.tapChip(bot, 'dd', /^9043-B/));
  assert.ok(await F.tapChip(bot, 'dd', /^9 /));
  await tap(loose ? 'trf:qe' : 'trf:qty:2');
  const s0 = bot.calls.length;
  const id = await STEPS.send(bot, 'dd');
  await snap();
  const a = texts(bot, s0);
  tap = F.tapper(bot, 'dd');
  await tap(`trf:acc:${id}`);
  const picks = loose
    ? ['trf:bl:c:0', 'trf:bl:c:0', 'trf:bl:c:1'] // the new picker: each line opens the next by itself
    : ['trf:bl:t:0', 'trf:bl:nx', 'trf:bl:t:0', 'trf:bl:t:1', 'trf:bl:nx'];
  for (const d of picks) await tap(d);
  await tap('trf:bl:go');
  const s1 = bot.calls.length;
  await sendPhoto(bot, 'dd');
  await snap();
  await F.tapper(bot, '777')(`trf:adok:${id}:${tokOf(await row(id))}`);
  await snap();
  if (onAfterLoad) F.transferFlow._internals.looseThans.force(true);
  const s2 = bot.calls.length;
  await partDelivery(bot, id, ['8801']);
  await F.tapper(bot, '777')(`trf:rcyes:${id}:1`);
  await snap();
  await F.tapper(bot, 'rr')(`trf:lcard:${id}`);
  await F.tapper(bot, 'rr')(`trf:rcv:${id}`);
  await sendPhoto(bot, 'rr');
  await F.tapper(bot, '777')(`trf:rcyes:${id}:2`);
  await snap();
  await F.tapper(bot, '777')(`trf:info:${id}`);
  F.checkKeyboards(bot);
  noTokens(bot);
  return { a, b: texts(bot, s1), c: texts(bot, s2), steps, lists: listed, aj: (await row(id)).actionJSON, status: (await row(id)).status };
}

test('3 — section 6: a store of complete bales only, one order carried to received with the valve ON and OFF: the same cells after every step, the same words after Send', async () => {
  const on = await ordinary({ loose: true });
  const off = await ordinary({ loose: false });
  assert.equal(on.status, 'approved');
  assert.equal(off.status, 'approved');
  assert.equal(on.aj.unitMode, 'bt', 'raised with the valve on: the row is marked');
  assert.equal(off.aj.unitMode, undefined);
  assert.deepEqual(on.aj.bales, ['8801', '8830', '8831']);
  assert.deepEqual(off.aj.bales, on.aj.bales, 'the same bales moved');
  assert.deepEqual(on.aj.baleUids, off.aj.baleUids);
  assert.equal(on.steps.length, 5);
  on.steps.forEach((st, k) => assert.deepEqual(st, off.steps[k], `the sheet after step ${k + 1}`));
  assert.ok(Object.values(on.steps[4]).filter((c) => ['8801', '8830', '8831'].includes(c.pkg)).every((c) => c.status === 'available' && c.wh === 'Lagos'));
  assert.ok(Object.values(on.steps[4]).filter((c) => c.pkg === '8802').every((c) => c.status === 'available' && c.wh === 'Kano office'));
  // The words: message by message, from Send to the Accept, and from the load photo to the end.
  assert.deepEqual(on.a, off.a, 'Send → the dispatcher\'s card and the notices');
  assert.ok(on.a.some((t) => /3 bale\(s\)/.test(t)), 'today\'s count');
  assert.ok(!on.a.concat(on.b).some((t) => /\d+B \+ \d+t|Total thans:|loose/.test(t)), 'no B + t word anywhere');
  assert.ok(on.a.length >= 5 && on.b.length >= 30, `every card, notice and caption is compared (${on.a.length} + ${on.b.length})`);
  assert.equal(on.b.length, off.b.length, 'as many messages after the photo');
  on.b.forEach((t, k) => assert.equal(t, off.b[k], `message ${k + 1} after the photo`));
  // The lists at every step.
  on.lists.forEach((l, k) => assert.deepEqual(l, off.lists[k], `the lists after step ${k + 1}`));
  assert.ok(on.lists[3].includes('888| [REF · 🟡 KAN▸LAG · 1/3B]'), 'a part delivery of complete bales: today\'s fraction');
});

test('4 — a legacy row (raised and dispatched with the valve off, on the road) is received with the valve ON exactly as today', async () => {
  const today = await ordinary({ loose: false });
  const later = await ordinary({ loose: false, onAfterLoad: true });
  assert.equal(later.aj.units, undefined, 'a legacy row carries no units');
  assert.equal(later.status, 'approved');
  later.steps.forEach((st, k) => assert.deepEqual(st, today.steps[k], `the sheet after step ${k + 1}`));
  assert.ok(today.c.length >= 20, 'every receipt message is compared');
  assert.equal(later.c.length, today.c.length);
  later.c.forEach((t, k) => assert.equal(t, today.c[k], `receipt message ${k + 1}`));
  later.lists.forEach((l, k) => assert.deepEqual(l, today.lists[k], `the lists after step ${k + 1}`));
});


// A name with every character legacy Markdown reads: the strict bot refuses a card that breaks on it.
const NAME = 'Customer_A *B* [C] `D`';

test('5 — the hourly reminder, the stale notice and the late notice of a load with loose thans count it in B + t; the registry names it', async () => {
  reset();
  F.SETTINGS.TRANSFER_RECEIPT_REVIEW = '0';
  const transferReminder = require(path.join(SRC, 'services/transferReminder'));
  const approvalRegistry = require(path.join(SRC, 'services/approvalRegistry'));
  const made = await transferService.createTransferRequest({
    from: 'Kano office', to: 'Lagos', lines: ORDER.map((l) => ({ ...l })), requestedBy: '777', dispatcher: '777', receiver: 'rr',
    unitMode: 'bt', purpose: { code: 'customer' }, customer: NAME, customerId: 'CUST-0001', expectedOn: TODAY,
  });
  const id = made.requestId;
  const bot = F.newBot();
  await F.tapper(bot, '777')(`trf:acc:${id}`);
  for (const d of LOAD_TAPS) await F.tapper(bot, '777')(d);
  await sendPhoto(bot, '777');
  await partDelivery(bot, id, ['🧵 Gray · 6 loose']);
  const r = await row(id);
  assert.deepEqual(r.actionJSON.receivedBales, ['t#0']);
  assert.equal(approvalRegistry.describe(r.actionJSON), `Transfer stock · KAN▸LAG · 1B + 8t · ${NAME}`);
  // The late notice, two days after the day it was needed.
  const later = F.dates.lagosDayPlus(2);
  const late = await transferReminder.lateNotice(r, '777', { rr: 'Receiver R', 777: 'Admin One' }, later);
  const lateText = F.visible({ args: { text: late.text } });
  assert.ok(lateText.startsWith(`⚠️ ${F.shortTransferRef(id)} · 🟡 KAN▸LAG · 0/1B + 6/8t is late\n`), lateText);
  assert.ok(lateText.includes(`👤 ${NAME} · 📅 `), 'the name as typed, escaped for Markdown');
  assert.match(lateText, /📅 \d{2}-[A-Z][a-z]{2} · 1B \+ 2t still to come · ⚠️ 2d late/);
  // The hourly re-send to the holder, and the stale notice to the admins once it has waited.
  transferReminder._resetForTests();
  const rb = F.newBot();
  await transferReminder.sweepHolders(rb, { now: Date.now() + 5 * 86400000 });
  const stale = F.sentTo(rb, '888').map((c) => F.visible(c)).find((t) => /has waited/.test(t));
  assert.equal(stale, `⚠️ ${F.shortTransferRef(id)} · 🟡 KAN▸LAG · 0/1B + 6/8t has waited 5d on Receiver R to confirm receipt.`);
  const resent = F.sentTo(rb, 'rr').map((c) => F.visible(c)).find((t) => /Reminder/.test(t));
  assert.ok(resent, 'the receiver gets the card again');
  assert.match(resent, /Kano office → Lagos · 1B \+ 8t\nTotal thans: 13 \(5 in 1 bale \+ 8 loose\)/);
  assert.doesNotMatch(resent, /\b(8803|8810|8815)\b/, 'D6 — no loose than\'s number for the receiver');
  for (const b of [bot, rb]) { F.checkKeyboards(b); noTokens(b); }
});

module.exports = { writeSheet, F, reset, cells, at, sendPhoto, row, tokOf, partDelivery, lists, texts, TODAY, transferService };
