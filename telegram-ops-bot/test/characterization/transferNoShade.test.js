'use strict';

/**
 * MIX-1 (04-Dec-2026) — a transfer of bales with NO shade.
 *
 * Owner, 04-Dec-2026: a bale of mixed colours keeps an EMPTY shade cell;
 * screens call it "Mixed". Before this change the 🚚 Transfer Stock tile
 * keyed such a group 'DEFAULT' and the lookup compared that with the empty
 * cell, so the quantity screen said "no longer available"; a cart handoff
 * was written with 'DEFAULT' and the dispatcher's picker showed "(0 in
 * stock)". A typed line worked because it stored the cell itself ('').
 *
 * Driven through the REAL controller on the in-memory sheets (no network):
 *   (c) a design with real shades only — every screen pinned byte for byte;
 *   (a) a design whose every bale has no shade — the shade step is skipped,
 *       Back returns to the designs, the order stores '' and goes the
 *       whole way (dispatch, receipt) reading "Mixed";
 *   (b) a design with shade 3 and no-shade bales — two chips, one "Mixed";
 *   (d) an OLD open row whose line says 'DEFAULT' — dispatchable, and the
 *       Transactions row of the receipt never holds the word DEFAULT;
 *   (e) a cart handoff with 'DEFAULT' lines — stored '', dispatchable;
 *   (f) the Send guard sees a tile order and a typed order of the same
 *       no-shade load as one load.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = 'musa';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

installFakeSheets(createFakeSheets({}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
require(path.join(SRC, 'utils/typedRouter')).forceMode('0');
const controller = loadController();
// TRF-25 — this file pins the tile as it was before the wizard asked what a
// transfer is for, for whom and by when (Settings TRANSFER_PURPOSE_STEPS = 0).
// The wizard of TRF-25 is pinned in transferWizardPurpose.test.js.
require(path.join(SRC, 'flows/transferFlow'))._internals.purposeSteps.force(false);
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const transferFlow = require(path.join(SRC, 'flows/transferFlow'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));
// The instant receipt (valve at 0): the receipt gate is pinned elsewhere and
// changes nothing about shades.
{
  const sr = require(path.join(SRC, 'repositories/settingsRepository'));
  const real = sr.getAll;
  sr.getAll = async () => ({ ...(await real()), TRANSFER_RECEIPT_REVIEW: '0' });
}
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: '' }, readableName: 'file.jpg' });

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const USERS_HEADER = ['user_id', 'name', 'role', 'branch', 'access_level', 'status', 'created_at', 'department', 'warehouses', 'manages', 'notification_prefs', 'store_sales_places'];
const Q_HEADER = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const row = (pkg, design, wh, shade, than = 1) => [pkg, 'SA/594', '', design, shade, than, 30, 'available', wh, 0, '2026-12-03', '', '', 0, 0, '', 'fabric', `U-${pkg}-${than}`, '2026-12-03', '', '', 'Dec26B', ''];

function inventory() {
  const inv = [INV_HEADER];
  // 90253-A — every bale has NO shade (two thans each).
  for (const p of ['2001', '2002', '2003']) { inv.push(row(p, '90253-A', 'Lagos', '', 1)); inv.push(row(p, '90253-A', 'Lagos', '', 2)); }
  // 9006 — real shades only.
  inv.push(row('9001', '9006', 'Lagos', '3'));
  inv.push(row('9002', '9006', 'Lagos', '3'));
  inv.push(row('9003', '9006', 'Lagos', '5'));
  // 9010 — shade 3 beside two bales with no shade.
  inv.push(row('3001', '9010', 'Lagos', '3'));
  inv.push(row('3002', '9010', 'Lagos', ''));
  inv.push(row('3003', '9010', 'Lagos', ''));
  // Kano office holds stock too, so two warehouses exist.
  inv.push(row('9101', '9006', 'Kano office', '3'));
  return inv;
}

let fake;
function fresh(extra = {}) {
  fake = createFakeSheets({
    Inventory: inventory(),
    Users: [USERS_HEADER,
      ['888', 'Krishna', 'admin', '', '', 'active', '', '', 'Lagos', '', '', ''],
      ['musa', 'Musa', 'employee', '', '', 'active', '', 'Dispatch', 'Kano office', '', '', '']],
    // Header rows seeded: the repositories remember a header they wrote once.
    ApprovalQueue: [Q_HEADER],
    Transactions: [require(path.join(SRC, 'repositories/transactionsRepository')).HEADERS],
    ...extra,
  });
  installFakeSheets(fake);
  inventoryRepository.invalidateCache();
  for (const u of ['777', '888', 'musa']) sessionStore.clear(u);
}

const bot = createFakeBot();
let cursor = 0;
/** Screens drawn since the last call: [{ to, text, kb: [[text «cb»]] }]. */
function screens() {
  const fresh_ = bot.calls.slice(cursor); cursor = bot.calls.length;
  return fresh_.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).map((c) => {
    const kb = c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard;
    return {
      method: c.method,
      to: String(c.method === 'editMessageText' ? c.args.opts.chat_id : c.args.chatId),
      text: c.args.text,
      kb: kb ? kb.map((r) => r.map((b) => `${b.text} «${b.callback_data}»`)) : null,
    };
  });
}
function last(uid) {
  const s = screens().filter((x) => x.to === String(uid));
  return s[s.length - 1];
}
const msgId = (uid) => {
  const s = sessionStore.get(String(uid));
  return (s && s.flowMessageId) || 5;
};
const tap = async (data, uid = '777') => controller.handleCallbackQuery(bot, cb(data, String(uid), msgId(uid)));
const say = async (text, uid = '777') => controller.handleMessage(bot, { from: { id: String(uid) }, chat: { id: String(uid), type: 'private' }, text, message_id: 9000 + bot.calls.length });
const photo = async (uid) => controller.handleFileMessage(bot, { from: { id: String(uid) }, chat: { id: String(uid), type: 'private' }, photo: [{ file_id: 'PH1' }], message_id: 9500 + bot.calls.length });
const cbOf = (screen, re) => {
  const b = (screen.kb || []).flat().find((x) => re.test(x));
  if (!b) throw new Error(`no button ${re} on:\n${screen.text}\n${JSON.stringify(screen.kb)}`);
  return b.slice(b.lastIndexOf('«') + 1, -1);
};
const queue = async () => (await fake.readRange('ApprovalQueue', 'A2:Z')).map((r) => ({ id: r[0], aj: JSON.parse(r[2]), status: r[4] }));
const invState = async (pkgs) => (await fake.readRange('Inventory', 'A2:Z'))
  .filter((r) => pkgs.includes(String(r[0]))).map((r) => `${r[0]}/${r[5]} ${r[7]} @ ${r[8]}`);

/** The Transactions rows a transfer receipt wrote. */
const transferTxns = async () => (await fake.readRange('Transactions', 'A2:Z')).filter((r) => r[2] === 'transfer_stock');
/** No stand-in and no broken "Shade" with nothing after it. */
function assertNoStandIn(texts) {
  for (const t of texts) {
    assert.doesNotMatch(t, /DEFAULT|\(NO-SHADE\)/, `a stand-in printed:\n${t}`);
    assert.doesNotMatch(t, /Shade(?! \w)/, `a bare "Shade" printed:\n${t}`);
  }
}

/** Source → design chip matching `designRe`. Returns the design screen and the next. */
async function openDesign(designRe) {
  screens();
  await tap('act:transfer_stock');
  await tap(cbOf(last('777'), /Lagos/));
  const designScreen = last('777');
  await tap(cbOf(designScreen, designRe));
  return { designScreen, next: last('777') };
}

/** The dispatcher (888) accepts, ticks the first `n` chips, reviews, dispatches, sends the photo. */
async function dispatchFirst(id, n) {
  screens();
  await tap(`trf:acc:${id}`, '888');
  const picker = last('888');
  for (let i = 0; i < n; i += 1) await tap(`trf:bl:t:${i}`, '888');
  await tap('trf:bl:nx', '888');
  const review = last('888');
  await tap('trf:bl:go', '888');
  await photo('888');
  return { picker, review };
}

/** The receiver (musa) taps ✅ Received and sends the photo. */
async function receiveAll(id) {
  await tap(`trf:rcv:${id}`, 'musa');
  await photo('musa');
}

/* ── (c) real shades only — pinned byte for byte ───────────────────────── */

test('MIX-1 (c): a design with real shades draws every screen exactly as before', async () => {
  fresh();
  const { designScreen, next: shadeScreen } = await openDesign(/^9006/);
  assert.equal(designScreen.text, '🚚 *Transfer from Lagos*\n\nPick a design:');
  assert.deepEqual(designScreen.kb, [
    ['90253-A (3 bls) «trf:dg:0»', '9006 (3 bls) «trf:dg:1»'],
    ['9010 (3 bls) «trf:dg:2»'],
    ['⬅ Back «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  assert.equal(shadeScreen.text, '🚚 *9006* — pick a shade:');
  assert.deepEqual(shadeScreen.kb, [
    ['3 (2 bls) «trf:sh:0»', '5 (1 bls) «trf:sh:1»'],
    ['⬅ Back «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  await tap('trf:sh:0');
  const qty = last('777');
  assert.equal(qty.text, '🚚 *9006 · 3*\n2 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  assert.deepEqual(qty.kb, [
    ['1 «trf:qty:1»', 'All 2 «trf:qty:2»'],
    ['⬅ Back «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  // ⬅ Back from the quantity screen returns to the SHADE screen.
  await tap('trf:back');
  assert.equal(last('777').text, '🚚 *9006* — pick a shade:');
  await tap('trf:sh:0');
  await tap('trf:qty:2');
  const dest = last('777');
  assert.equal(dest.text, '🚚 *2× 9006/3*\nFrom *Lagos*\n\nTo which warehouse?');
  await tap(cbOf(dest, /Kano office/));
  const confirm = last('777');
  assert.equal(confirm.text,
    '🚚 *Confirm transfer* — 2 bale(s)\n\n  🧵 9006 · Shade 3 · ×2 bls\n\n*Lagos* → *Kano office*\n'
    + 'Dispatcher: *Krishna*\nReceiver: *Musa*\n\n'
    + '_This sends an ORDER — Krishna logs the actual bales when dispatching; nothing is locked until then._');
  await tap('trf:send');
  const sent = screens();
  const toDisp = sent.find((s) => s.to === '888' && /pick|Accept/i.test(JSON.stringify(s.kb || '')));
  assert.ok(toDisp, 'the dispatcher got the card');
  assert.match(toDisp.text, / • Shade 3 ×2/);
  const q = await queue();
  assert.deepEqual(q[0].aj.lines, [{ design: '9006', shade: '3', qty: 2 }]);
  const { picker, review } = await dispatchFirst(q[0].id, 2);
  assert.match(picker.text, /\n9006 · Shade 3 — pick 2 bale\(s\) {3}_\(2 in stock\)_\n/);
  assert.match(review.text, / • 9006\/3: 9001, 9002/);
  assert.deepEqual(await invState(['9001', '9002']), ['9001/1 in_transit @ Kano office', '9002/1 in_transit @ Kano office']);
  await receiveAll(q[0].id);
  assert.deepEqual(await invState(['9001', '9002']), ['9001/1 available @ Kano office', '9002/1 available @ Kano office']);
  const txns = await transferTxns();
  assert.equal(txns.length, 1, 'one Transactions row at receipt');
  assert.deepEqual([txns[0][3], txns[0][4]], ['9006', '3'], 'design and colour cells as today');
});

/* ── (a) every bale of the design has no shade ─────────────────────────── */

test('MIX-1 (a): a design with no shade skips the shade step, reads Mixed, and goes the whole way', async () => {
  fresh();
  const { next: qty } = await openDesign(/^90253-A/);
  assert.equal(qty.text, '🚚 *90253-A · Mixed*\n3 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  assert.deepEqual(qty.kb, [
    ['1 «trf:qty:1»', '2 «trf:qty:2»', 'All 3 «trf:qty:3»'],
    ['⬅ Back «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  const s = sessionStore.get('777');
  assert.equal(s.shade, '', 'the session holds the cell itself, never a stand-in');
  assert.equal(s.step, 'qty');
  // ⬅ Back from the quantity screen goes to the DESIGNS (the shade step was skipped).
  await tap('trf:back');
  const back = last('777');
  assert.equal(back.text, '🚚 *Transfer from Lagos*\n\nPick a design:');
  await tap(cbOf(back, /^90253-A/));
  screens();
  await tap('trf:qty:2');
  const dest = last('777');
  assert.equal(dest.text, '🚚 *2× 90253-A/Mixed*\nFrom *Lagos*\n\nTo which warehouse?');
  await tap(cbOf(dest, /Kano office/));
  const confirm = last('777');
  assert.match(confirm.text, /\n\n {2}🧵 90253-A · Mixed · ×2 bls\n\n/);
  await tap('trf:send');
  const sent = screens();
  const q = await queue();
  assert.equal(q.length, 1);
  assert.deepEqual(q[0].aj.lines, [{ design: '90253-A', shade: '', qty: 2 }], 'stored exactly as a typed order stores it');
  const card = sent.find((x) => x.to === '888');
  assert.ok(card, 'the dispatcher got the card');
  assert.match(card.text, / • Mixed ×2/);
  const { picker, review } = await dispatchFirst(q[0].id, 2);
  assert.match(picker.text, /\n90253-A · Mixed — pick 2 bale\(s\) {3}_\(3 in stock\)_\n/);
  assert.deepEqual(picker.kb[0], ['2001 «trf:bl:t:0»', '2002 «trf:bl:t:1»', '2003 «trf:bl:t:2»']);
  assert.match(review.text, / • 90253-A\/Mixed: 2001, 2002/);
  assert.deepEqual(await invState(['2001', '2002', '2003']), [
    '2001/1 in_transit @ Kano office', '2001/2 in_transit @ Kano office',
    '2002/1 in_transit @ Kano office', '2002/2 in_transit @ Kano office',
    '2003/1 available @ Lagos', '2003/2 available @ Lagos',
  ]);
  await receiveAll(q[0].id);
  assert.deepEqual(await invState(['2001', '2002']), [
    '2001/1 available @ Kano office', '2001/2 available @ Kano office',
    '2002/1 available @ Kano office', '2002/2 available @ Kano office',
  ]);
  const txns = await transferTxns();
  assert.equal(txns.length, 1);
  assert.deepEqual([txns[0][3], txns[0][4]], ['90253-A', ''], 'the colour cell stays empty');
  assertNoStandIn(bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).map((c) => String(c.args.text || '')).slice(-40));
});

/* ── (b) one design, shade 3 AND bales with no shade ───────────────────── */

test('MIX-1 (b): a design with shade 3 and no-shade bales offers both chips; Mixed works end to end', async () => {
  fresh();
  const { next: shadeScreen } = await openDesign(/^9010/);
  assert.equal(shadeScreen.text, '🚚 *9010* — pick a shade:');
  assert.deepEqual(shadeScreen.kb, [
    ['Mixed (2 bls) «trf:sh:0»', '3 (1 bls) «trf:sh:1»'],
    ['⬅ Back «trf:back»', '❌ Cancel «trf:cancel»'],
  ]);
  await tap('trf:sh:0');
  const qty = last('777');
  assert.equal(qty.text, '🚚 *9010 · Mixed*\n2 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  // Not skipped: ⬅ Back returns to the shade screen.
  await tap('trf:back');
  assert.equal(last('777').text, '🚚 *9010* — pick a shade:');
  await tap('trf:sh:0');
  await tap('trf:qty:2');
  await tap(cbOf(last('777'), /Kano office/));
  await tap('trf:send');
  const q = await queue();
  assert.deepEqual(q[0].aj.lines, [{ design: '9010', shade: '', qty: 2 }]);
  const { picker } = await dispatchFirst(q[0].id, 2);
  assert.deepEqual(picker.kb[0], ['3002 «trf:bl:t:0»', '3003 «trf:bl:t:1»'], 'the shade-3 bale is not offered');
  assert.deepEqual(await invState(['3001', '3002', '3003']), [
    '3001/1 available @ Lagos', '3002/1 in_transit @ Kano office', '3003/1 in_transit @ Kano office',
  ]);
});

/* ── (d) an OLD open row whose line says 'DEFAULT' ─────────────────────── */

const oldRow = (lines) => ({
  ApprovalQueue: [Q_HEADER,
    ['TR-20261203-001', '777', JSON.stringify({ action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines, dispatcher: '888', receiver: 'musa', stage: 'requested' }),
      'Warehouse transfer', 'pending', '2026-12-03T10:00:00.000Z', '', '']],
});

test('MIX-1 (d): an open row raised with a DEFAULT line is dispatchable, and its receipt writes no DEFAULT', async () => {
  fresh(oldRow([{ design: '90253-A', shade: 'DEFAULT', qty: 2 }]));
  const { picker, review } = await dispatchFirst('TR-20261203-001', 2);
  assert.match(picker.text, /\n90253-A · Mixed — pick 2 bale\(s\) {3}_\(3 in stock\)_\n/);
  assert.deepEqual(picker.kb[0], ['2001 «trf:bl:t:0»', '2002 «trf:bl:t:1»', '2003 «trf:bl:t:2»']);
  assert.match(review.text, / • 90253-A\/Mixed: 2001, 2002/);
  assert.deepEqual(await invState(['2001', '2002']), [
    '2001/1 in_transit @ Kano office', '2001/2 in_transit @ Kano office',
    '2002/1 in_transit @ Kano office', '2002/2 in_transit @ Kano office',
  ]);
  await receiveAll('TR-20261203-001');
  assert.deepEqual(await invState(['2001']), ['2001/1 available @ Kano office', '2001/2 available @ Kano office']);
  const txns = await transferTxns();
  assert.equal(txns.length, 1);
  assert.ok(!txns[0].some((c) => /DEFAULT/i.test(String(c))), `no stand-in in the sheet: ${JSON.stringify(txns[0])}`);
  assert.equal(txns[0][4], '');
});

/* ── (e) the supply-request cart handed to a transfer ──────────────────── */

test('MIX-1 (e): a cart handoff with DEFAULT lines stores the empty shade and dispatches', async () => {
  fresh();
  screens();
  // Exactly the controller's cart handoff: transferFlow.start(…, null, { from, lines }).
  await transferFlow.start(bot, '777', '777', null, {
    from: 'Lagos', lines: [{ design: '90253-A', shade: 'DEFAULT', qty: 2 }],
  });
  await tap(cbOf(last('777'), /Kano office/));
  const confirm = last('777');
  assert.match(confirm.text, / {2}🧵 90253-A · Mixed · ×2 bls/);
  await tap('trf:send');
  const q = await queue();
  assert.deepEqual(q[0].aj.lines, [{ design: '90253-A', shade: '', qty: 2 }]);
  const { picker } = await dispatchFirst(q[0].id, 2);
  assert.match(picker.text, /_\(3 in stock\)_/);
  assert.deepEqual(await invState(['2001', '2002']), [
    '2001/1 in_transit @ Kano office', '2001/2 in_transit @ Kano office',
    '2002/1 in_transit @ Kano office', '2002/2 in_transit @ Kano office',
  ]);
});

/* ── (f) the Send guard: one no-shade load from two doors ──────────────── */

test('MIX-1 (f): a tile order of a no-shade load is the same load as the open typed order', async () => {
  fresh();
  screens();
  await say('Transfer 2001, 2002 to kano');
  await tap('trf:pl:go');
  await tap('trf:send');
  let q = await queue();
  assert.equal(q.length, 1);
  assert.equal(q[0].aj.lines[0].shade, '', 'the typed door stores the cell');
  await openDesign(/^90253-A/);
  await tap('trf:qty:2');
  await tap(cbOf(last('777'), /Kano office/));
  screens();
  await tap('trf:send');
  q = await queue();
  assert.equal(q.length, 1, 'no second row for the same load');
  assert.match(last('777').text, /already open/);
});

test('MIX-1 (f): an open DEFAULT row is the same load as a typed order of the same bales', async () => {
  fresh(oldRow([{ design: '90253-A', shade: 'DEFAULT', qty: 2 }]));
  screens();
  await say('Transfer 2001, 2002 to kano');
  await tap('trf:pl:go');
  await tap('trf:send');
  const q = await queue();
  assert.equal(q.length, 1, 'the old row blocks the new send');
  const t = last('777').text;
  assert.match(t, /already open/);
  assert.match(t, /03Dec·01/);
});

/* ── the cards after dispatch: breakdown, arrival ticks, legacy rebuild ─── */

test('MIX-1: the bale breakdown and the arrival tick list of a no-shade load read Mixed', async () => {
  fresh(oldRow([{ design: '90253-A', shade: 'DEFAULT', qty: 2 }]));
  await dispatchFirst('TR-20261203-001', 2);
  screens();
  await tap('trf:bn:TR-20261203-001', 'musa');
  const sent = screens().filter((x) => x.to === 'musa');
  const breakdown = sent.find((x) => /🧵 \*90253-A\*/.test(x.text || ''));
  assert.ok(breakdown, JSON.stringify(sent));
  assert.match(breakdown.text, / • Mixed ×2B \(/);
  await tap('trf:rcvp:TR-20261203-001', 'musa');
  const picker = last('musa');
  assert.match(picker.text, / • 90253-A · Mixed: 2001, 2002/);
  assertNoStandIn([breakdown.text, picker.text]);
});

test('MIX-1: a pre-TRF-12 dispatch keyed DEFAULT rebuilds its bale numbers from the empty cells', async () => {
  fresh();
  const aj = await transferFlow._internals.ensureLineBales({
    dispatched: [{ design: '90253-A', shade: 'DEFAULT', requested: 2, sent: 2 }, { design: '9006', shade: '3', requested: 1, sent: 1 }],
    bales: ['2001', '2002', '9001'],
  });
  assert.deepEqual(aj.dispatched.map((d) => d.bales), [['2001', '2002'], ['9001']]);
});
