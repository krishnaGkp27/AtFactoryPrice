'use strict';

/**
 * PL-1 / PL-3 — the strict Add Stock door with a supplier packing list,
 * driven through the REAL controller: tile → mode → warehouse → the file →
 * the summary card → the container label → submit → the second admin.
 *
 * The door had no test of its own before 02-Dec-2026. That day the owner
 * brought the December container: 595 bales, 200 of them design 44200, a
 * design that came in March and in July as well. The door stopped a whole
 * file for a design that was already in the chosen warehouse, so it would
 * have refused the container. Asked, the owner ruled: "I want only the bale
 * number as primary key to address the bale and it's items inside. There
 * shouldn't be any new bale number in the sheet with duplicates."
 *
 * So: a bale number that is anywhere in the stock sheet stops the file, at
 * the upload and again at the approval; a design never does.
 *
 * Every bale and name below is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const A = '777'; // the admin who uploads
const B = '888'; // the second admin

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
/** One than already in the stock sheet. */
const stockRow = (pkg, design, warehouse, status = 'available', batch = 'Jul26') => [
  pkg, 'SA/8000', '', design, '3', 1, 30, status, warehouse, 0, '2026-07-27',
  status === 'sold' ? 'Sample Buyer' : '', status === 'sold' ? '2026-08-20' : '', 0, 0, '', 'fabric',
  `U-${pkg}-${warehouse}`, '2026-07-27', '', '', batch, '',
];
/** Each warehouse holds something, so the picker lists all three. */
const BASE_STOCK = [stockRow('9001', '6000', 'Lagos'), stockRow('9002', '6000', 'IDUMOTA'), stockRow('9003', '6000', 'Kano office')];

const sheets = createFakeSheets({ Inventory: [INV_HEADER, ...BASE_STOCK] });
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));

// The door downloads the file from Telegram; the test hands it the bytes.
// Set BEFORE the flow is first loaded: the flow keeps its own reference.
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
let FILE = Buffer.alloc(0);
telegramFiles.downloadTelegramFile = async () => ({ buffer: FILE, ext: 'xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const goodsReceiptsRepo = require(path.join(SRC, 'repositories/goodsReceiptsRepository'));

const QUEUE_HEADER = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];

/* ── the packing list, in the layout the reader takes ─────────────────── */

const HEADER_1 = ['S.', 'Carton', 'BALE', null, 'CS', null, null, null, 'No of', 'No of', 'THAN', null, null, null, null, null, null, 'Net'];
const HEADER_2 = ['No.', 'No.', 'NO', 'INDENT', 'No.', 'LOT/DGN.', 'QUALITY', 'SHADE', 'COL', 'THAN', 1, 2, 3, 4, 5, 6, 7, 'Yards'];

/** One bale row: [carton, indent, cs, design, shade, declared thans, [yards…]]. */
function baleRow(sno, [carton, indent, cs, design, shade, declared, lengths]) {
  const r = new Array(18).fill(null);
  r[0] = sno; r[1] = carton; r[3] = indent; r[4] = cs; r[5] = design; r[6] = 'SAMPLE QUALITY'; r[7] = shade; r[9] = declared;
  lengths.forEach((y, i) => { r[10 + i] = y; });
  r[17] = lengths.reduce((a, b) => a + b, 0);
  return r;
}
function packingList(bales) {
  const rows = [
    [null, null, null, null, null, 'DETAIL PACKING LIST'],
    ['Exporter/Shipper/Beneficiary'],
    ['SAMPLE MILLS PVT LTD'],
    [],
    HEADER_1,
    HEADER_2,
    ...bales.map((b, i) => baleRow(i + 1, b)),
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'PACKING LIST');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** Three bales for sale and the supplier's sample bale: 13 thans, 413 yards. */
const SMALL = [
  [5001, 'SA/9001', 1, 7001, 1, 5, [30, 30, 30, 30, 30]],
  [5002, 'SA/9001', 2, 7001, 2, 6, [30, 30, 30, 30, 60]], // the supplier counts 6 thans and lists 5 lengths
  [5003, 'SA/9002', 3, 7002, 1, 3, [30, 28, 25]],
  [5004, 'ZSHIPMENT', 1, 'SAMPLE', null, 0, []],
];

/* ── driving the door ─────────────────────────────────────────────────── */

function reset({ stock = [], settings = [] } = {}) {
  sheets._store.set('Inventory', [INV_HEADER, ...BASE_STOCK, ...stock]);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ...settings]);
  // Emptied, never deleted: the repositories write their header row once.
  sheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  sessionStore.clear(A);
  sessionStore.clear(B);
  // The flow remembers a Submit for an hour; a test starts with none.
  require(path.join(SRC, 'flows/bulkReceiveFlow'))._internals.forgetSubmits();
}

const texts = (bot, to) => bot.calls
  .filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(to))
    || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === String(to)))
  .map((c) => c.args.text || '');
const lastText = (bot, to = A) => texts(bot, to).pop() || '';
const lastButtons = (bot) => {
  const withKb = bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)
    && c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard);
  const last = withKb[withKb.length - 1];
  return last ? last.args.opts.reply_markup.inline_keyboard.flat().map((b) => `${b.text}|${b.callback_data}`) : [];
};
const toasts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '');
const tap = (bot, data, uid = A) => controller.handleCallbackQuery(bot, cb(data, uid, 1001));
const type = (bot, text, uid = A) => controller.handleMessage(bot, { from: { id: uid }, chat: { id: uid, type: 'private' }, text, message_id: 4000 });

/** Tile → Strict → the warehouse. */
async function openDoor(bot, warehouse = 'Lagos') {
  await tap(bot, 'act:bulk_receive_goods');
  await tap(bot, 'bulkrcv:mode:strict');
  const idx = ((sessionStore.get(A) || {}).warehouses || []).indexOf(warehouse);
  assert.notEqual(idx, -1, `${warehouse} is offered by the picker`);
  await tap(bot, `addstock:whi:${idx}`);
}
async function sendFile(bot, buffer, name = 'packing-list.xlsx') {
  FILE = buffer;
  await controller.handleFileMessage(bot, { from: { id: A }, chat: { id: A }, document: { file_id: 'DOC', file_name: name, file_size: buffer.length } });
}
const queue = async () => (await sheets.readRange('ApprovalQueue', 'A2:Z')).map((r) => ({ id: r[0], user: String(r[1]), aj: JSON.parse(r[2]), status: r[4] }));
const stockOf = async (batch) => (await sheets.readRange('Inventory', 'A2:Z')).filter((r) => String(r[21]) === batch);

/* ── the door, step by step ───────────────────────────────────────────── */

test('the path to the door: the mode card, the warehouse picker, the file prompt', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:bulk_receive_goods');
  assert.match(lastText(bot), /^📦 \*Add Stock \(CSV\) — choose mode\*/);
  assert.deepEqual(lastButtons(bot), [
    '🛡️ Strict (recommended)|bulkrcv:mode:strict',
    '🔄 Lenient (batch-aware)|bulkrcv:mode:lenient',
    '⬅️ Back|bulkrcv:mode:back',
  ]);
  await tap(bot, 'bulkrcv:mode:strict');
  const picker = lastText(bot);
  assert.match(picker, /^🏭 \*Add stock — which warehouse\?\*/);
  assert.match(picker, /a bale number that is already in the stock sheet, in any warehouse, sold or not, stops the whole file\. A design that is already there does not\./);
  assert.deepEqual(lastButtons(bot).slice(0, 3), ['🏭 IDUMOTA|addstock:whi:0', '🏭 Kano office|addstock:whi:1', '🏭 Lagos|addstock:whi:2']);
  await tap(bot, 'addstock:whi:2');
  assert.match(lastText(bot), /^📎 \*Send the file\* as a document now: the packing list \(\.xlsx\), or the inventory CSV\./);
  assert.match(lastText(bot), /\*Target:\* Lagos/);
  assert.match(lastText(bot), /A sheet in any other layout is refused, and nothing is added\./);
  // A typed word while the file is awaited does not call the file a .csv.
  await type(bot, 'here it comes');
  assert.match(lastText(bot), /📎 Waiting for the \.xlsx or \.csv file for \*Lagos\*\./);
});

test('a packing list goes in: the summary, the container label, the second admin, the stock sheet', async () => {
  reset();
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));

  const card = lastText(bot);
  assert.match(card, /📦 \*Packing list recognized — converted automatically\*/);
  assert.match(card, /New packages: \*3 bales \/ 13 thans \/ 413 yards\*/);
  assert.match(card, /Indents: SA\/9001, SA\/9002/);
  assert.match(card, /Excluded \(not for sale\): 5004/);
  assert.match(card, /⚠️ Than-count corrections \(yardage cells trusted\): 1 bale\(s\)/);
  assert.match(card, /✅ \*No bale number of this file is in the stock sheet — review and submit\*/);
  assert.match(card, /\*Warehouse:\* Lagos/);
  assert.match(card, /\*Supplier:\* {2}SAMPLE MILLS PVT LTD/);
  assert.ok(!card.includes('ℹ️'), 'a clean file carries no note');
  assert.deepEqual(lastButtons(bot), ['✅ Submit for approval|br:submit', '🔄 Re-upload different file|addstock:retry', '❌ Cancel|br:cancel']);

  // Submit is not possible before the container is named.
  await tap(bot, 'br:submit');
  assert.match(lastText(bot), /⚠️ _Pick or type a container before submitting\._/);
  assert.deepEqual(lastButtons(bot), [
    '🚢 Jul26|br:ct:Jul26', '✏️ Type new container|br:ct_new', '🔄 Re-upload different file|addstock:retry', '❌ Cancel|br:cancel',
  ]);
  assert.deepEqual(await queue(), []);

  await tap(bot, 'br:ct_new');
  assert.match(lastText(bot), /Type the container \/ arrival-batch label for this stock/);
  await type(bot, 'Dec26');
  assert.match(lastText(bot), /\*Container:\* `Dec26`/);
  assert.ok(!/already a container in the sheet/.test(lastText(bot)), 'a new label carries no warning');
  assert.ok(lastButtons(bot).includes('✅ Submit for approval|br:submit'));

  await tap(bot, 'br:submit');
  assert.match(lastText(bot), /⏳ Submitted for 2nd admin approval\./);
  assert.deepEqual(lastButtons(bot), ['🏠 Menu|act:__back__'], 'no "Upload another" into the lenient door');
  const [req] = await queue();
  assert.equal(req.user, A);
  assert.equal(req.status, 'pending');
  assert.deepEqual(
    [req.aj.action, req.aj.warehouse, req.aj.supplier, req.aj.arrivalBatch, req.aj.totalBales, req.aj.totalThans, req.aj.totalYards, req.aj.bales.length],
    ['bulk_receive_goods', 'Lagos', 'SAMPLE MILLS PVT LTD', 'Dec26', 3, 13, 413, 13]);
  assert.equal(req.aj.uniqueBaleNumbers, true, 'the request carries the rule to the approval');
  const asked = texts(bot, B).pop();
  assert.match(asked, /Bulk Receive — Lagos · 3 bales \/ 13 thans · 413 yds/);
  assert.match(asked, /Container: Dec26/);

  // The admin who uploaded cannot approve it; nothing is written yet.
  await tap(bot, `approve:${req.id}`, A);
  assert.ok(toasts(bot).some((t) => /You cannot approve your own request/.test(t)));
  assert.equal((await stockOf('Dec26')).length, 0);

  await tap(bot, `approve:${req.id}`, B);
  const added = await stockOf('Dec26');
  assert.equal(added.length, 13);
  assert.deepEqual([...new Set(added.map((r) => String(r[0])))], ['5001', '5002', '5003'], 'the sample bale is not stock');
  assert.ok(added.every((r) => r[7] === 'available' && r[8] === 'Lagos'));
  // Bale 5002: the lengths as the supplier listed them, the fifth of 60 yards.
  const b5002 = added.filter((r) => String(r[0]) === '5002');
  assert.deepEqual(b5002.map((r) => [Number(r[5]), Number(r[6])]), [[1, 30], [2, 30], [3, 30], [4, 30], [5, 60]]);
  assert.deepEqual([b5002[0][1], String(b5002[0][2]), String(b5002[0][3]), String(b5002[0][4])], ['SA/9001', '2', '7001', '2']);
  assert.equal(added.reduce((s, r) => s + Number(r[6]), 0), 413);
  const grn = await sheets.readRange('GoodsReceipts', 'A2:Z');
  assert.equal(grn.length, 1);
  assert.equal((await queue())[0].status, 'approved');
  // Both admins are asked for fresh catalogue photos of the new container.
  for (const who of [A, B]) {
    assert.ok(texts(bot, who).some((t) => /📸 New container \*Dec26\* landed — 2 design\(s\) need a FRESH catalogue photo/.test(t)), `photo checklist to ${who}`);
  }

  // The same file again is refused by its hash: it is already in.
  const again = createFakeBot();
  await openDoor(again);
  await sendFile(again, packingList(SMALL));
  assert.match(lastText(again), /🚫 This file was already imported as `GRN-/);
});

/* ── the rule: the bale number is the only key ────────────────────────── */

test('a design that is already in the warehouse does not stop the file: it is a note, and the file goes in', async () => {
  // 7001 came in an earlier container: one bale sold out, one still on the shelf.
  reset({ stock: [stockRow('8101', '7001', 'Lagos', 'sold', 'Mar26'), stockRow('8102', '7001', 'Lagos', 'available', 'Mar26')] });
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  const card = lastText(bot);
  assert.ok(!/Import blocked/.test(card), card);
  assert.match(card, /✅ \*No bale number of this file is in the stock sheet — review and submit\*/);
  assert.match(card, /ℹ️ 1 design\(s\) in this file are already in \*Lagos\*\. That does not stop a file: the bale number is the only key\. Give this container its own label at the next step\./);
  assert.match(card, /• Design `7001`: 2 bale\(s\) on record, 1 of 2 thans available/);
  assert.ok(lastButtons(bot).includes('✅ Submit for approval|br:submit'));

  // …and it reaches the stock sheet beside the old container's bales.
  await tap(bot, 'br:submit');
  await tap(bot, 'br:ct_new');
  await type(bot, 'Dec26');
  await tap(bot, 'br:submit');
  const [req] = await queue();
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13);
  assert.equal((await stockOf('Mar26')).length, 2, 'the earlier container is untouched');
});

test('a bale number that is already in the sheet stops the whole file: on the shelf, on the road, sold out, or in another warehouse', async () => {
  const cases = [
    ['available', 'Lagos', '1 of 1 thans available'],
    ['in_transit', 'Lagos', '0 of 1 thans available'],
    ['sold', 'Lagos', '0 of 1 thans available'],
    ['available', 'IDUMOTA', '1 of 1 thans available'],
    ['sold', 'Kano office', '0 of 1 thans available'],
  ];
  for (const [status, warehouse, thans] of cases) {
    const label = `${status} in ${warehouse}`;
    reset({ stock: [stockRow('5001', '6500', warehouse, status)] });
    const bot = createFakeBot();
    await openDoor(bot);
    await sendFile(bot, packingList(SMALL));
    const card = lastText(bot);
    assert.match(card, /^🚫 \*Import blocked\. Nothing was added\.\*/, label);
    assert.match(card, /\*1 of 3\* bale number\(s\) in this file are already in the stock sheet\./, label);
    assert.match(card, /A bale number may be in the sheet only once: it is the only key of a bale\./, label);
    assert.match(card, /Numbers: `5001`/, label);
    assert.ok(card.includes(`• Bale \`5001\`: in *${warehouse}*, design \`6500\`, shade \`3\`, container \`Jul26\`, ${thans}`), `${label}\n${card}`);
    assert.ok(!/file line/.test(card), 'a packing list has no file lines to name');
    assert.match(card, /New bales: give each a number the sheet does not hold, in the file and on the bale itself\./, label);
    assert.deepEqual(lastButtons(bot), ['🔄 Try again|addstock:retry', '❌ Cancel|addstock:cancel'], label);
    assert.deepEqual(await queue(), [], label);
    // The door stays open: a typed word is answered by it, 🔄 Try again asks for the file again…
    assert.equal((sessionStore.get(A) || {}).type, 'add_stock:awaiting_file', label);
    await type(bot, 'why?');
    assert.match(lastText(bot), /📎 Waiting for the \.xlsx or \.csv file for \*Lagos\*\./, label);
    await tap(bot, 'addstock:retry');
    assert.match(lastText(bot), /\*Target:\* Lagos/, label);
    // …and a corrected file sent straight away is taken and scanned, as the card says.
    await sendFile(bot, packingList(SMALL.slice(1)), 'corrected.xlsx');
    assert.match(lastText(bot), /✅ \*No bale number of this file is in the stock sheet/, label);
  }
});

test('a number that sits in two warehouses is named with both, and a file that is in already says so', async () => {
  reset({ stock: [
    stockRow('5001', '6500', 'IDUMOTA', 'sold'), stockRow('5001', '6500', 'Kano office', 'available', 'Mar26'),
    stockRow('5002', '6500', 'Lagos', 'sold'), stockRow('5003', '6500', 'Lagos', 'sold'),
  ] });
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  const card = lastText(bot);
  assert.match(card, /\*Every bale number of this file\* \(3\) is already in the stock sheet\. This file, or one like it, looks entered already\./);
  assert.match(card, /Numbers: `5001–5003`/);
  assert.match(card, /• Bale `5001`: in \*IDUMOTA\*, design `6500`, shade `3`, container `Jul26`, 0 of 1 thans available; \*Kano office\*, design `6500`, shade `3`, container `Mar26`, 1 of 1 thans available/);
  assert.deepEqual(await queue(), []);
});

test('a long list is cut on the card: eight bales named and the rest counted, eight designs noted and the rest counted', async () => {
  // Twelve bales of nine designs; ten of the numbers are in the sheet.
  const twelve = Array.from({ length: 12 }, (_, i) => [7101 + i, 'SA/9005', i + 1, 8001 + (i % 9), 1, 1, [30]]);
  reset({ stock: Array.from({ length: 10 }, (_, i) => stockRow(String(7101 + i), '6500', 'IDUMOTA', 'sold')) });
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(twelve));
  const card = lastText(bot);
  assert.match(card, /\*10 of 12\* bale number\(s\) in this file are already in the stock sheet\./);
  assert.match(card, /Numbers: `7101–7110`/);
  assert.equal((card.match(/• Bale `/g) || []).length, 8, card);
  assert.match(card, /• Bale `7108`: in \*IDUMOTA\*/);
  assert.ok(!card.includes('• Bale `7109`'));
  assert.match(card, /_…and 2 more_/);

  // The same twelve, none in the sheet, every design already in Lagos: a note of eight and one more.
  reset({ stock: Array.from({ length: 9 }, (_, i) => stockRow(String(8801 + i), String(8001 + i), 'Lagos', 'sold', 'Mar26')) });
  const second = createFakeBot();
  await openDoor(second);
  await sendFile(second, packingList(twelve));
  const note = lastText(second);
  assert.match(note, /ℹ️ 9 design\(s\) in this file are already in \*Lagos\*\./);
  assert.equal((note.match(/• Design `/g) || []).length, 8, note);
  assert.match(note, /_…and 1 more_/);
  assert.ok(lastButtons(second).includes('✅ Submit for approval|br:submit'));
});

test('a CSV through the same door: 05001 is bale 5001, and the card names the file line', async () => {
  reset({ stock: [stockRow('5001', '6500', 'IDUMOTA', 'sold')] });
  const csv = [
    'PackageNo,ThanNo,Design,Shade,Yards',
    '7700,1,7001,1,30',
    '05001,1,7001,1,30',
    '05001,2,7001,1,30',
  ].join('\n');
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, Buffer.from(csv), 'stock.csv');
  const card = lastText(bot);
  assert.match(card, /^🚫 \*Import blocked\. Nothing was added\.\*/);
  assert.match(card, /\*1 of 2\* bale number\(s\)/);
  assert.match(card, /• Bale `05001` \(file line 3\): in \*IDUMOTA\*/);
  assert.deepEqual(await queue(), []);
});

test('the same bale number on two rows of one packing list stops the file: one number, one bale', async () => {
  reset();
  const twice = [...SMALL.slice(0, 3), [5001, 'SA/9002', 9, 7002, 4, 5, [30, 30, 30, 30, 30]]];
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(twice));
  const card = lastText(bot);
  assert.match(card, /^🚫 \*Import blocked\. Nothing was added\.\*/);
  assert.match(card, /This packing list has the same bale number on more than one row: `5001`/);
  assert.match(card, /One number, one bale: a bale number may be in the stock sheet only once\./);
  assert.deepEqual(lastButtons(bot), ['🔄 Try again|addstock:retry', '❌ Cancel|addstock:cancel']);
  assert.deepEqual(await queue(), []);
});

/* ── the same rule again at the approval ──────────────────────────────── */

/** Upload SMALL, name the container, submit; returns the request. */
async function submitSmall(bot, label = 'Dec26') {
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  await tap(bot, 'br:submit');
  await tap(bot, 'br:ct_new');
  await type(bot, label);
  await tap(bot, 'br:submit');
  return (await queue()).pop();
}
const addStock = (rows) => {
  sheets._store.set('Inventory', [...sheets._store.get('Inventory'), ...rows]);
  inventoryRepository.invalidateCache();
};

test('a number that enters the sheet between Submit and Approve stops the whole request: nothing is written, nothing is left out without a word', async () => {
  for (const [status, warehouse] of [['available', 'Lagos'], ['sold', 'IDUMOTA']]) {
    const label = `${status} in ${warehouse}`;
    reset();
    const bot = createFakeBot();
    const req = await submitSmall(bot);
    // Another door, or another request, brings bale 5002 in meanwhile.
    addStock([stockRow('5002', '6500', warehouse, status)]);

    await tap(bot, `approve:${req.id}`, B);
    assert.equal((await stockOf('Dec26')).length, 0, `${label}: not one row of the request is written`);
    assert.equal((await sheets.readRange('GoodsReceipts', 'A2:Z')).length, 0, `${label}: no receipt either`);
    const said = texts(bot, B).join('\n');
    assert.ok(said.includes('Nothing was added. 1 of 3 bale number(s) of this request are already in the stock sheet'
      + ` (5002; in ${warehouse}). A bale number may be in the sheet only once. Reject this request: the file is corrected and sent again.`), `${label}\n${said}`);
    assert.ok(!/Changes applied/.test(said), label);
    assert.equal((await queue())[0].status, 'pending', `${label}: the request waits to be rejected`);
  }
});

test('one container sent twice: the second request adds nothing once the first is in', async () => {
  reset();
  // Two admins each upload the same bales, in two files.
  const first = createFakeBot();
  const req1 = await submitSmall(first);
  const other = [...SMALL.slice(0, 3), [5010, 'SA/9002', 4, 7002, 2, 1, [30]]]; // a different file, the same three bales and one more
  const second = createFakeBot();
  await openDoor(second);
  await sendFile(second, packingList(other), 'second-copy.xlsx');
  assert.match(lastText(second), /✅ \*No bale number of this file is in the stock sheet/, 'neither is in the sheet yet');
  await tap(second, 'br:submit');
  await tap(second, 'br:ct_new');
  await type(second, 'Dec26');
  await tap(second, 'br:submit');
  const req2 = (await queue()).pop();
  assert.notEqual(req1.id, req2.id);

  await tap(first, `approve:${req1.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13);
  await tap(second, `approve:${req2.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13, 'the second copy adds nothing, not even its one new bale');
  assert.ok(texts(second, B).join('\n').includes('Nothing was added. 3 of 4 bale number(s) of this request are already in the stock sheet (5001–5003; in Lagos).'));
  assert.equal((await sheets.readRange('GoodsReceipts', 'A2:Z')).length, 1);
});

test('a request raised without the rule keeps the older gate: a live number in that warehouse is left out, the rest go in', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  // As a request from the lenient door, or one queued before 02-Dec-2026, reads.
  const rows = sheets._store.get('ApprovalQueue');
  const aj = JSON.parse(rows[1][2]);
  delete aj.uniqueBaleNumbers;
  rows[1][2] = JSON.stringify(aj);
  addStock([stockRow('5002', '6500', 'Lagos', 'available'), stockRow('5003', '6500', 'Lagos', 'sold')]);

  await tap(bot, `approve:${req.id}`, B);
  const added = await stockOf('Dec26');
  assert.deepEqual([...new Set(added.map((r) => String(r[0])))], ['5001', '5003'], '5002 is live there; a sold-out 5003 does not stop the older gate');
  assert.equal((await queue())[0].status, 'approved');
});

/* ── the container label ──────────────────────────────────────────────── */

test('a tap on an old container says the file will be added to it, before Submit', async () => {
  reset({ stock: [stockRow('8102', '7001', 'Lagos', 'sold', 'jul26')] });
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  await tap(bot, 'br:submit');
  await tap(bot, 'br:ct:Jul26');
  const card = lastText(bot);
  assert.match(card, /\*Container:\* `Jul26`/);
  // Three rows of the base stock and the sold one, whatever the letter case of the label.
  assert.match(card, /⚠️ `Jul26` is already a container in the sheet \(4 thans on record\)\. This file will be ADDED to it\. For a new container tap ✏️ Type new container\./);
  assert.ok(lastButtons(bot).includes('✅ Submit for approval|br:submit'), 'a second file of one container is a real use: warned, not refused');
  // Typing the old label by hand is warned the same way; a new one is not.
  await tap(bot, 'br:ct_new');
  await type(bot, 'JUL26');
  assert.match(lastText(bot), /⚠️ `JUL26` is already a container in the sheet \(4 thans on record\)/);
  await tap(bot, 'br:ct_new');
  await type(bot, 'Dec26');
  assert.ok(!/already a container in the sheet/.test(lastText(bot)));
});

test('"Re-upload different file" on the container card keeps the upload in the strict door', async () => {
  reset({ stock: [stockRow('5001', '6500', 'IDUMOTA', 'sold')] });
  const clean = SMALL.slice(1); // 5002, 5003 and the sample
  for (const button of ['addstock:retry', 'br:retry']) { // the card's button, and the same card as sent before 02-Dec-2026
    const bot = createFakeBot();
    await openDoor(bot);
    await sendFile(bot, packingList(clean), 'clean.xlsx');
    await tap(bot, 'br:submit'); // the container card
    await tap(bot, button);
    assert.match(lastText(bot), /^📎 \*Send the file\* as a document now/, button);
    assert.equal((sessionStore.get(A) || {}).type, 'add_stock:awaiting_file', button);
    // The next file is scanned by the strict door: 5001 is in the sheet.
    await sendFile(bot, packingList(SMALL));
    assert.match(lastText(bot), /^🚫 \*Import blocked\. Nothing was added\.\*/, button);
    assert.deepEqual(await queue(), [], button);
  }
});

/* ── what the door does not read ──────────────────────────────────────── */

test('a list in another layout is not read: the supplier\'s sheet of December 2026 has no Carton column', async () => {
  reset();
  const rows = [
    [null, null, null, null, null, 'DETAIL PACKING LIST'],
    ['Exporter/Shipper/Beneficiary'],
    ['SAMPLE MILLS PVT LTD'],
    [],
    ['S.', 'BALE', 'INDENT', 'CS', 'DGN', 'QUALITY NAME', 'No of', 'No of', 'THAN', null, null, null, null, null, 'Net'],
    ['NO', 'NO', 'NO', 'NO', 'NO', 'NO', 'COL', 'Than', '1', '2', '3', '4', '5', '6', 'YARD'],
    [1, 5001, 'SA/9001', 1, 7001, 'SAMPLE QUALITY', 1, 5, 30, 30, 30, 30, 30, null, 150],
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'PACKING LIST');
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  assert.match(lastText(bot), /^🚫 This \.xlsx is not a packing list in the layout the bot reads \(header row `S\. \| Carton No\. \| BALE …`, one row per bale\)\. Nothing was added\.\nSend the list in that layout, or as a CSV \(PackageNo, ThanNo, Design, Yards\)\./);
  assert.ok(!/Bulk Receive \(CSV\/XLSX\)/.test(lastText(bot)), 'no pointer to a tile that does not exist under that name');
  // The door stays open: the right file sent next is taken without another tap.
  await sendFile(bot, packingList(SMALL));
  assert.match(lastText(bot), /✅ \*No bale number of this file is in the stock sheet/);
  assert.deepEqual(await queue(), []);
});

test('a file that is not .csv or .xlsx is refused before it is fetched', async () => {
  reset();
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, Buffer.from('%PDF-1.4'), 'packing-list.pdf');
  assert.match(lastText(bot), /🚫 Only \.csv or \.xlsx accepted \(got \.pdf\)\./);
});

/* ── a whole container ────────────────────────────────────────────────── */

test('a whole container is kept beside the request until it is approved; if that copy is gone, nothing is written', async () => {
  // 90 bales of five thans: 450 rows, more than one approval row can carry.
  const big = Array.from({ length: 90 }, (_, i) => [6001 + i, 'SA/9003', i + 1, 7003, (i % 4) + 1, 5, [30, 30, 30, 30, 30]]);
  const submit = async (bot) => {
    await openDoor(bot);
    await sendFile(bot, packingList(big), 'container.xlsx');
    assert.match(lastText(bot), /New packages: \*90 bales \/ 450 thans \/ 13,500 yards\*/);
    await tap(bot, 'br:submit');
    await tap(bot, 'br:ct_new');
    await type(bot, 'Dec26');
    await tap(bot, 'br:submit');
    return (await queue()).pop();
  };

  reset();
  const bot = createFakeBot();
  const req = await submit(bot);
  assert.deepEqual([req.aj.bales.length, req.aj.stagedCount, req.aj.totalThans, req.aj.uniqueBaleNumbers], [0, 450, 450, true]);
  assert.deepEqual(req.aj.stagedByDesign, [{ design: '7003', bales: 90, thans: 450, yards: 13500 }]);
  assert.ok(fs.existsSync(req.aj.balesStagedPath), 'the rows wait in a file on the bot\'s own disk');
  // The second admin's card says what the staged file holds, per design.
  const asked = texts(bot, B).pop().replace(/\\/g, ''); // the card escapes its punctuation for Telegram
  assert.match(asked, /Designs:\n {2}• 7003: 90 bales, 450 thans, 13,500 yds/);
  assert.match(asked, /450 rows wait in a staged file \(too many for this card\)\. Check the store, the container and these totals against the packing list before approving\./);
  assert.ok(!/review the source file/.test(asked));

  // The bot restarted before the second admin approved: the copy is gone.
  fs.unlinkSync(req.aj.balesStagedPath);
  await tap(bot, `approve:${req.id}`, B);
  assert.ok(texts(bot, B).some((t) => /Staged container file is gone \(bot restarted since submission\)\. Please re-upload the packing list and submit again\./.test(t)));
  assert.equal((await stockOf('Dec26')).length, 0, 'nothing partial is written');

  // Uploaded again and approved in one sitting, it all goes in, and the copy is removed.
  reset();
  const second = createFakeBot();
  const req2 = await submit(second);
  await tap(second, `approve:${req2.id}`, B);
  const added = await stockOf('Dec26');
  assert.equal(added.length, 450);
  assert.equal(new Set(added.map((r) => String(r[0]))).size, 90);
  assert.equal(fs.existsSync(req2.aj.balesStagedPath), false);

  // A staged request, too, is stopped whole when one of its numbers is in the sheet by then.
  reset();
  const third = createFakeBot();
  const req3 = await submit(third);
  addStock([stockRow('6050', '6500', 'Kano office', 'sold')]);
  await tap(third, `approve:${req3.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.ok(texts(third, B).join('\n').includes('Nothing was added. 1 of 90 bale number(s) of this request are already in the stock sheet (6050; in Kano office).'));
  try { fs.unlinkSync(req3.aj.balesStagedPath); } catch (_) { /* already gone */ }
});

/* ── the result always reaches the screen ─────────────────────────────── */

test('a card Telegram refuses as Markdown is sent again as plain text, with its buttons', async () => {
  // A warehouse cell spelled with an underscore: one `_` in a Markdown card is refused by Telegram.
  reset({ stock: [stockRow('5001', '6500', 'Old_store', 'sold')] });
  const bot = createFakeBot();
  const refuse = (method) => {
    const real = bot[method].bind(bot);
    bot[method] = async (...args) => {
      const [text, opts] = method === 'editMessageText' ? args : [args[1], args[2]];
      if (opts && opts.parse_mode && /Old_store/.test(String(text))) {
        throw new Error("ETELEGRAM: 400 Bad Request: can't parse entities");
      }
      return real(...args);
    };
  };
  refuse('editMessageText');
  refuse('sendMessage');

  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  const shown = bot.callsTo('sendMessage').map((c) => c.args).pop();
  assert.match(shown.text, /^🚫 Import blocked\. Nothing was added\./);
  assert.ok(shown.text.includes('• Bale 5001: in Old_store, design 6500'), shown.text);
  assert.ok(!/[*`]/.test(shown.text), 'no markup left to trip on');
  assert.equal(shown.opts.parse_mode, undefined, 'plain text');
  assert.deepEqual(shown.opts.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ['addstock:retry', 'addstock:cancel']);
  assert.notEqual(lastText(bot), '⏳ Parsing file…');
});

/* ── the one big write (PL-3b) ────────────────────────────────────────── */

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
const bulkValidator = require(path.join(SRC, 'utils/bulkRowValidator'));

/**
 * The next append to the stock sheet fails. `landed` says whether Google
 * applied the rows before it answered with the error.
 */
function failNextStockAppend({ landed, message = 'socket hang up', code }) {
  const real = sheetsClient.appendRows;
  const seen = [];
  let used = false;
  sheetsClient.appendRows = async (name, rows, opts) => {
    if (name !== 'Inventory' || used) return real(name, rows, opts);
    used = true;
    seen.push({ rows: rows.length, opts });
    if (landed) await real(name, rows, opts);
    const e = new Error(message);
    if (code) e.code = code;
    throw e;
  };
  return { seen, restore: () => { sheetsClient.appendRows = real; } };
}
const receipts = () => sheets.readRange('GoodsReceipts', 'A2:Z');
/** Make every receipt this many minutes old (the settling time is 10 minutes). */
const ageReceipts = (minutes) => {
  const rows = sheets._store.get(goodsReceiptsRepo.SHEET);
  for (let i = 1; i < rows.length; i += 1) rows[i][6] = new Date(Date.now() - minutes * 60000).toISOString();
};
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

test('the stock write fails and nothing went in: the reply says so, and the same request is approved again', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const fault = failNextStockAppend({ landed: false });
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { fault.restore(); }

  assert.deepEqual(fault.seen, [{ rows: 13, opts: { retry503: false } }], 'sent once, and never re-sent blindly on a 503');
  assert.equal((await stockOf('Dec26')).length, 0);
  const said = texts(bot, B).join('\n');
  assert.ok(said.includes('Nothing was added: Google Sheets did not take the rows (socket hang up). The request is still waiting:'
    + ' tap ✅ Approve again in 10 minutes, from 🛂 Approvals (a tap before that adds nothing). Do not send the file again, and do not reject the request.'), said);
  assert.ok(!/Changes applied/.test(said));
  assert.equal((await queue())[0].status, 'pending');
  const [header] = await receipts();
  assert.equal((await receipts()).length, 1, 'the receipt header of the failed attempt stays');

  // A tap before the ten minutes adds nothing: the rows of a write that
  // answered with an error may still be on their way.
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.match(texts(bot, B).join('\n'), /Nothing was added now\. Receipt GRN-[\w-]+ for this file was written a few minutes ago and has no stock under it yet: its rows may still be on their way\. Tap ✅ Approve again in 10 minute\(s\), from 🛂 Approvals\. Do not send the file again\./);
  assert.equal((await queue())[0].status, 'pending');
  // …and the file is not taken at the door either.
  const early = createFakeBot();
  await openDoor(early);
  await sendFile(early, packingList(SMALL));
  assert.match(lastText(early), /^🚫 This file is being added right now, or an attempt a few minutes ago has not settled \(receipt `GRN-[\w-]+`\)\.\nDo not send it again\. Look at 🛂 Approvals in 10 minute\(s\)\./);
  assert.equal((await queue()).length, 1);

  // After the ten minutes: the rows go in under the SAME receipt, not a second one.
  ageReceipts(11);
  await tap(bot, `approve:${req.id}`, B);
  const added = await stockOf('Dec26');
  assert.equal(added.length, 13);
  assert.ok(added.every((r) => r[19] === header[0]), 'every row carries the first receipt\'s id');
  assert.equal((await receipts()).length, 1);
  assert.equal((await queue())[0].status, 'approved');
});

test('Google applied the rows and then answered with an error: they are counted once, as a success', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const fault = failNextStockAppend({ landed: true, message: 'The service is currently unavailable.', code: 503 });
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { fault.restore(); }
  assert.equal(fault.seen.length, 1);
  assert.equal((await stockOf('Dec26')).length, 13, 'not 26: the rows were not sent a second time');
  assert.ok(texts(bot, B).some((t) => /approved by 888\. Changes applied\./.test(t)));
  assert.equal((await queue())[0].status, 'approved');
  assert.equal((await receipts()).length, 1);
});

test('the stock write fails and the sheet cannot be read afterwards: nobody is told to try again', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const fault = failNextStockAppend({ landed: false });
  const realRead = sheetsClient.readRange;
  sheetsClient.readRange = async (name, range) => {
    if (name === 'Inventory' && range === 'R2:R') throw new Error('read timed out');
    return realRead(name, range);
  };
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { fault.restore(); sheetsClient.readRange = realRead; }
  const said = texts(bot, B).join('\n');
  assert.match(said, /The rows were sent, but the bot could not confirm whether they are in the sheet \(socket hang up\)\. Do not approve again and do not send the file again: look at the Inventory sheet for receipt GRN-/);
  assert.equal((await queue())[0].status, 'pending');
});

test('a receipt with no stock under it is a failed attempt: the file may be sent again and the receipt is used', async () => {
  reset();
  const file = packingList(SMALL);
  const hash = bulkValidator.fileHash(file);
  // The bot stopped between the receipt header and the stock rows.
  const orphan = [...goodsReceiptsRepo.HEADERS].map(() => '');
  Object.assign(orphan, { 0: 'GRN-20261202-DEAD0001', 1: 'Lagos', 2: 'SAMPLE MILLS PVT LTD', 5: A, 6: minutesAgo(30), 7: 3, 8: 413, 11: 'received', 12: 'bulk_xlsx', 13: hash });
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS, orphan]);

  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, file);
  assert.ok(!/already imported/.test(lastText(bot)), lastText(bot));
  assert.match(lastText(bot), /✅ \*No bale number of this file is in the stock sheet/);
  await tap(bot, 'br:submit');
  await tap(bot, 'br:ct_new');
  await type(bot, 'Dec26');
  await tap(bot, 'br:submit');
  const req = (await queue()).pop();
  await tap(bot, `approve:${req.id}`, B);
  const added = await stockOf('Dec26');
  assert.equal(added.length, 13);
  assert.ok(added.every((r) => r[19] === 'GRN-20261202-DEAD0001'));
  assert.equal((await receipts()).length, 1, 'no second receipt for one container');

  // With its stock under it, the same receipt now means "already in": at the door…
  const again = createFakeBot();
  await openDoor(again);
  await sendFile(again, file);
  assert.match(lastText(again), /🚫 This file was already imported as `GRN-20261202-DEAD0001`/);
});

test('a second request for a file that is in already is refused whole, in true words', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  // The same file, queued twice (two admins each sent it before either was approved).
  const rows = sheets._store.get('ApprovalQueue');
  const twin = [...rows[1]];
  twin[0] = 'twin-request-0001';
  rows.push(twin);

  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13);
  await tap(bot, 'approve:twin-request-0001', B);
  assert.equal((await stockOf('Dec26')).length, 13);
  assert.match(texts(bot, B).join('\n'), /This file is already in the stock sheet as GRN-[\w-]+ \(13 rows\), under request R-[0-9A-Z]{4}\. Nothing was added again\. If this request still shows as waiting, have the other admin reject it\./);
  assert.equal((await receipts()).length, 1);
  assert.match(String((await receipts())[0][10]), new RegExp(`· req ${req.id}$`), 'the receipt names the request that wrote it');
});

test('an old receipt with no stock under it is not second-guessed: the file counts as imported', async () => {
  reset();
  const file = packingList(SMALL);
  const old = [...goodsReceiptsRepo.HEADERS].map(() => '');
  Object.assign(old, { 0: 'GRN-20261001-0LD00001', 1: 'Lagos', 6: new Date(Date.now() - 30 * 86400000).toISOString(), 7: 3, 8: 413, 11: 'received', 13: bulkValidator.fileHash(file) });
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS, old]);
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, file);
  assert.match(lastText(bot), /🚫 This file was already imported as `GRN-20261001-0LD00001`/);
});

test('an empty row inside the stock sheet stops the file at the door, and the approval too', async () => {
  // At the door: row 3 of the sheet is empty and stock sits below it.
  reset();
  const inv = sheets._store.get('Inventory');
  inv.splice(2, 0, []);
  inventoryRepository.invalidateCache();
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  const card = lastText(bot);
  assert.match(card, /^🚫 \*Not sent\. Nothing was added\.\*/);
  assert.match(card, /Row \*3\* of the Inventory sheet is completely empty, with stock below it\./);
  assert.match(card, /New rows would be inserted at that gap, in the middle of the sheet, not at the bottom/);
  assert.deepEqual(lastButtons(bot), ['🔄 Try again|addstock:retry', '❌ Cancel|addstock:cancel']);
  assert.deepEqual(await queue(), []);

  // At the approval: the row is emptied after Submit.
  reset();
  const second = createFakeBot();
  const req = await submitSmall(second);
  sheets._store.get('Inventory').splice(3, 0, ['', '', '']);
  inventoryRepository.invalidateCache();
  await tap(second, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.equal((await receipts()).length, 0, 'checked before the receipt is written');
  assert.ok(texts(second, B).join('\n').includes('Nothing was added. Row 4 of the Inventory sheet is completely empty, with stock below it:'));
  assert.equal((await queue())[0].status, 'pending');

  // The row closed, the same request is approved.
  sheets._store.get('Inventory').splice(3, 1);
  inventoryRepository.invalidateCache();
  await tap(second, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13);
});

test('a leftover receipt with other totals is not used: nothing is added until someone has looked', async () => {
  reset();
  const file = packingList(SMALL);
  const other = [...goodsReceiptsRepo.HEADERS].map(() => '');
  Object.assign(other, { 0: 'GRN-20261202-0THER001', 1: 'Lagos', 6: minutesAgo(30), 7: 2, 8: 263, 11: 'received', 13: bulkValidator.fileHash(file) });
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS, other]);
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.ok(texts(bot, B).join('\n').includes('Nothing was added. An earlier attempt left receipt GRN-20261202-0THER001 for this file with other totals (2 bales, 263 yards, Lagos).'
    + ' It has no stock under it and needs a look before this is approved (GoodsReceipts row 2).'));
  assert.equal((await receipts()).length, 1);
  assert.equal((await queue())[0].status, 'pending');

  // The same totals, another warehouse: not this request's receipt either.
  reset();
  const elsewhere = [...other];
  Object.assign(elsewhere, { 0: 'GRN-20261202-KAN00001', 1: 'Kano office', 7: 3, 8: 413 });
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS, elsewhere]);
  const second = createFakeBot();
  const req2 = await submitSmall(second);
  await tap(second, `approve:${req2.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.ok(texts(second, B).join('\n').includes('An earlier attempt left receipt GRN-20261202-KAN00001 for this file with other totals (3 bales, 413 yards, Kano office).'));
});

test('an old receipt for the file that appears before the approval stops it, as it always did', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const old = [...goodsReceiptsRepo.HEADERS].map(() => '');
  Object.assign(old, { 0: 'GRN-20261001-0LD00002', 1: 'Lagos', 6: new Date(Date.now() - 30 * 86400000).toISOString(), 7: 3, 8: 413, 11: 'received', 13: req.aj.fileHash });
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS, old]);
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.ok(texts(bot, B).join('\n').includes(`File already imported as GRN-20261001-0LD00002 (hash ${req.aj.fileHash}). Refusing to duplicate.`));
  assert.equal((await receipts()).length, 1);
});

test('when the stock sheet cannot be checked for an empty row, the file is not sent on', async () => {
  reset();
  const real = inventoryRepository.firstGapRow;
  inventoryRepository.firstGapRow = async () => { throw new Error('read timed out'); };
  try {
    const bot = createFakeBot();
    await openDoor(bot);
    await sendFile(bot, packingList(SMALL));
    assert.match(lastText(bot), /^🚫 Could not check the stock sheet: read timed out/);
    assert.deepEqual(lastButtons(bot), ['🔄 Try again|addstock:retry', '❌ Cancel|addstock:cancel']);
    assert.notEqual((sessionStore.get(A) || {}).type, 'bulk_receive_flow', 'not submit-ready');
  } finally { inventoryRepository.firstGapRow = real; }
});

/* ── after the review of 02-Dec (PL-3c) ───────────────────────────────── */

const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const transactionsRepository = require(path.join(SRC, 'repositories/transactionsRepository'));

test('two requests for one container approved in the same moment: one goes in, the other waits its turn and is told it is in', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const rows = sheets._store.get('ApprovalQueue');
  const twin = [...rows[1]];
  twin[0] = 'twin-request-0002';
  rows.push(twin);
  // The stock write takes a while, as it does against Google.
  const real = sheetsClient.appendRows;
  sheetsClient.appendRows = async (name, r, opts) => {
    if (name === 'Inventory') await new Promise((res) => { setTimeout(res, 80); });
    return real(name, r, opts);
  };
  let results;
  try {
    results = await Promise.all([
      inventoryService.executeApprovedAction(req.id, B),
      inventoryService.executeApprovedAction('twin-request-0002', B),
    ]);
  } finally { sheetsClient.appendRows = real; }
  assert.equal((await stockOf('Dec26')).length, 13, 'once');
  assert.equal((await receipts()).length, 1);
  assert.deepEqual(results.map((r) => r.ok !== false), [true, false]);
  assert.match(results[1].message, /^This file is already in the stock sheet as GRN-[\w-]+ \(13 rows\), under request R-[0-9A-Z]{4}\. Nothing was added again\./,
    'the second saw what the first wrote: it ran after it, not beside it');
});

test('the rows of a failed write arrive late: after the settling time the books are finished and nothing is added twice', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  // Google answers with an error and has NOT written the rows when the bot looks…
  let late = null;
  const real = sheetsClient.appendRows;
  sheetsClient.appendRows = async (name, rows, opts) => {
    if (name === 'Inventory' && !late) { late = rows; throw new Error('Deadline exceeded'); }
    return real(name, rows, opts);
  };
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { sheetsClient.appendRows = real; }
  assert.equal((await stockOf('Dec26')).length, 0);
  // …and writes them a moment later.
  await real('Inventory', late);
  inventoryRepository.invalidateCache();
  assert.equal((await stockOf('Dec26')).length, 13);

  // A tap inside the ten minutes still adds nothing; after them the stock is found under the receipt.
  ageReceipts(11);
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13, 'not 26');
  assert.equal((await queue())[0].status, 'approved');
  const [header] = await receipts();
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 1, 'the books are written once');
});

test('the run stops after the stock write (the Transactions row is refused): the next Approve finishes the books', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const real = sheetsClient.appendRows;
  let refused = false;
  sheetsClient.appendRows = async (name, rows, opts) => {
    if (name === 'Transactions' && !refused) { refused = true; throw new Error('Quota exceeded for quota metric Write requests'); }
    return real(name, rows, opts);
  };
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { sheetsClient.appendRows = real; }
  assert.equal(refused, true);
  assert.equal((await stockOf('Dec26')).length, 13, 'the stock is in');
  assert.equal((await queue())[0].status, 'pending', 'and the request is still waiting');
  const [header] = await receipts();
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 0);

  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13, 'nothing is added again');
  assert.equal((await receipts()).length, 1);
  const booked = await transactionsRepository.findBySaleRef(header[0]);
  assert.equal(booked.length, 1);
  assert.deepEqual([booked[0].action, Number(booked[0].qty)], ['bulk_receive_goods', 413]);
  assert.equal((await queue())[0].status, 'approved');
  assert.ok(texts(bot, B).some((t) => /approved by 888\. Changes applied\./.test(t)));
  assert.ok(texts(bot, A).some((t) => /📸 New container \*Dec26\* landed/.test(t)), 'the photo notice follows, as after a first-time approval');

  // A third tap, or a twin request, finds the books written: refused.
  const rows = sheets._store.get('ApprovalQueue');
  const twin = [...rows[1]];
  twin[0] = 'twin-request-0003';
  twin[4] = 'pending';
  rows.push(twin);
  await tap(bot, 'approve:twin-request-0003', B);
  assert.equal((await stockOf('Dec26')).length, 13);
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 1);
});

test('the receipts cannot be read at the approval: nothing is added, and no second receipt is written blind', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const realRead = sheetsClient.readRange;
  sheetsClient.readRange = async (name, range) => {
    if (name === 'GoodsReceipts') throw new Error('read timed out');
    return realRead(name, range);
  };
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { sheetsClient.readRange = realRead; }
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.equal((await receipts()).length, 0);
  assert.ok(texts(bot, B).join('\n').includes('Nothing was added: the receipts sheet could not be read (read timed out), so the bot cannot tell whether this file is in already. Tap ✅ Approve again in a minute, from 🛂 Approvals.'));
  assert.equal((await queue())[0].status, 'pending');
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13);
});

test('a whole container whose write fails keeps its staged rows and goes in once on the next Approve', async () => {
  reset();
  const big = Array.from({ length: 90 }, (_, i) => [6001 + i, 'SA/9003', i + 1, 7003, (i % 4) + 1, 5, [30, 30, 30, 30, 30]]);
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(big), 'container.xlsx');
  await tap(bot, 'br:submit');
  await tap(bot, 'br:ct_new');
  await type(bot, 'Dec26');
  await tap(bot, 'br:submit');
  const req = (await queue()).pop();
  assert.ok(fs.existsSync(req.aj.balesStagedPath));
  const fault = failNextStockAppend({ landed: false });
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { fault.restore(); }
  assert.deepEqual(fault.seen, [{ rows: 450, opts: { retry503: false } }]);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.ok(fs.existsSync(req.aj.balesStagedPath), 'the rows are still there for the next attempt');

  ageReceipts(11);
  await tap(bot, `approve:${req.id}`, B);
  const added = await stockOf('Dec26');
  assert.equal(added.length, 450);
  assert.equal(new Set(added.map((r) => r[17])).size, 450, 'one id per row');
  assert.equal((await receipts()).length, 1);
  assert.equal(fs.existsSync(req.aj.balesStagedPath), false, 'and are removed once they are in');
});

test('the approval reads the sheet afresh: a number that came in a second ago stops it, cache or no cache', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  await inventoryRepository.getAll(); // the five-second cache now holds the sheet WITHOUT bale 5002
  sheets._store.get('Inventory').push(stockRow('5002', '6500', 'IDUMOTA', 'sold')); // written by another door; the cache is not told
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.ok(texts(bot, B).join('\n').includes('Nothing was added. 1 of 3 bale number(s) of this request are already in the stock sheet (5002; in IDUMOTA).'));
});

test('a request that did not come through the strict door carries no rule mark', async () => {
  reset();
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  // The same upload session as the lenient door builds it: without the strict door's mark.
  const session = sessionStore.get(A);
  delete session._strict;
  session.arrivalBatch = 'Dec26';
  sessionStore.set(A, session);
  await tap(bot, 'br:submit');
  const [req] = await queue();
  assert.equal(req.aj.action, 'bulk_receive_goods');
  assert.equal('uniqueBaleNumbers' in req.aj, false);
  assert.ok(lastButtons(bot).includes('📤 Upload another|br:more'), 'and keeps its own "Upload another"');
});

test('one bale number written two ways inside a file stops it: 746 and 0746, A12 and a12', async () => {
  reset();
  const csv = ['PackageNo,ThanNo,Design,Shade,Yards', '746,1,7001,1,30', '0746,1,7001,1,30', 'A12,1,7001,1,30', 'a12,1,7001,2,30', '900,1,7001,1,30'].join('\n');
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, Buffer.from(csv), 'stock.csv');
  const card = lastText(bot);
  assert.match(card, /^🚫 \*Import blocked\. Nothing was added\.\*/);
  assert.match(card, /This file writes 2 bale numbers in more than one way:/);
  assert.match(card, /• `746` and `0746`/);
  assert.match(card, /• `A12` and `a12`/);
  assert.match(card, /To the stock sheet these are one number/);
  assert.deepEqual(await queue(), []);

  // The same in a packing list: a number cell and a text cell.
  const twoWays = [...SMALL.slice(0, 3), ['05001', 'SA/9002', 9, 7002, 4, 1, [30]]];
  const second = createFakeBot();
  await openDoor(second);
  await sendFile(second, packingList(twoWays));
  assert.match(lastText(second), /This file writes one bale number in more than one way:\n {2}• `5001` and `05001`/);
  assert.deepEqual(await queue(), []);
});

test('after Submit no older card of that upload can say "Nothing was submitted" or "Cancelled"', async () => {
  reset();
  const bot = createFakeBot();
  await openDoor(bot);
  const promptId = (sessionStore.get(A) || {}).promptMessageId;
  assert.ok(promptId, 'the "Send the file" prompt is remembered');
  await sendFile(bot, packingList(SMALL));
  const summaryCardId = bot.callsTo('editMessageText').pop().args.opts.message_id;
  // The file is accepted: the prompt's ❌ Cancel comes off.
  assert.ok(bot.callsTo('editMessageReplyMarkup').some((c) => c.args.opts.message_id === promptId
    && JSON.stringify(c.args.replyMarkup) === '{"inline_keyboard":[]}'), 'the prompt loses its button');

  // The first Submit opens the container card; the summary card stays, without its buttons.
  await controller.handleCallbackQuery(bot, cb('br:submit', A, summaryCardId));
  const stripped = bot.callsTo('editMessageReplyMarkup').pop();
  assert.deepEqual([stripped.args.replyMarkup, stripped.args.opts.message_id], [{ inline_keyboard: [] }, summaryCardId]);
  const containerCardId = (sessionStore.get(A) || {}).flowMessageId;
  assert.ok(containerCardId && containerCardId !== summaryCardId);
  await controller.handleCallbackQuery(bot, cb('br:ct_new', A, containerCardId));
  await type(bot, 'Dec26');
  await controller.handleCallbackQuery(bot, cb('br:submit', A, containerCardId));
  assert.match(lastText(bot), /⏳ Submitted for 2nd admin approval\./);
  assert.equal((await queue()).length, 1);

  // Late taps on the cards of THIS upload: the truth, and the cards are left alone.
  for (const [stale, cardId] of [['br:submit', containerCardId], ['br:cancel', containerCardId], ['br:ct_new', containerCardId], ['br:retry', containerCardId], ['br:submit', summaryCardId], ['br:cancel', summaryCardId]]) {
    const before = bot.callsTo('editMessageText').length;
    await controller.handleCallbackQuery(bot, cb(stale, A, cardId));
    const said = lastText(bot);
    assert.match(said, /^✅ This upload was submitted \(R-[0-9A-Z]{4}\)\. Nothing more to tap here\.\nTo see where it stands: 📨 My Requests\. While it waits, only the second admin can stop it, with ❌ Reject\./, `${stale} on ${cardId}`);
    assert.equal(bot.callsTo('editMessageText').length, before, `${stale}: no card is rewritten`);
  }
  // The prompt's Cancel, should it still be tapped (an old card, or the button was not removed): no "cancelled".
  await controller.handleCallbackQuery(bot, cb('addstock:cancel', A, promptId));
  assert.match(lastText(bot), /^✅ This upload was submitted \(R-[0-9A-Z]{4}\)\./);
  assert.ok(!bot.callsTo('answerCallbackQuery').some((c) => c.args.opts && c.args.opts.text === 'Cancelled.'));
  assert.equal((await queue()).length, 1, 'and nothing more is queued');
});

test('"already submitted" is said for the submitted upload only: a later upload that ran out of time gets the plain truth', async () => {
  reset();
  const bot = createFakeBot();
  await submitSmall(bot);
  // A second upload inside the hour, left alone until its session is gone.
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL.slice(2)), 'later.xlsx');
  const laterSummaryId = bot.callsTo('editMessageText').pop().args.opts.message_id;
  sessionStore.clear(A);
  await controller.handleCallbackQuery(bot, cb('br:submit', A, laterSummaryId));
  assert.match(lastText(bot), /⌛ This upload session has expired \(or the bot restarted since the preview\)\. Nothing was submitted\./);
  assert.ok(!/was submitted \(R-/.test(lastText(bot)), 'the later file was never submitted, and is not said to be');
  assert.equal((await queue()).length, 1);

  // And a live second upload works as usual, with its own Cancel.
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL.slice(2)), 'later.xlsx');
  await tap(bot, 'br:cancel');
  assert.match(lastText(bot), /^❌ Cancelled\./);
});

test('❌ Cancel on an old card with nothing open cancels nothing and says so', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'addstock:cancel');
  assert.equal(lastText(bot), 'No upload is open here, so there is nothing to cancel.');
  // With the door open it cancels, as always.
  await openDoor(bot);
  await tap(bot, 'addstock:cancel');
  assert.match(lastText(bot), /^❌ Add-stock cancelled\. No stock was added\./);
  assert.equal(sessionStore.get(A), null);
  // And with a file accepted and not yet submitted (an earlier stop card's Cancel): the upload is cancelled.
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  assert.equal((sessionStore.get(A) || {}).type, 'bulk_receive_flow');
  await tap(bot, 'addstock:cancel');
  assert.match(lastText(bot), /^❌ Add-stock cancelled\. No stock was added\./);
  assert.equal(sessionStore.get(A), null);
  assert.deepEqual(await queue(), []);
});

test('the container card says "Pick or type a container": a typed label is taken, and an odd one is flagged', async () => {
  reset();
  const bot = createFakeBot();
  await openDoor(bot);
  await sendFile(bot, packingList(SMALL));
  // Before the container card is on screen, typed words are not a label.
  await type(bot, 'Dec26');
  assert.equal((sessionStore.get(A) || {}).arrivalBatch, undefined);

  await tap(bot, 'br:submit'); // the container card
  await type(bot, 'Dec26'); // typed without ✏️ Type new container
  assert.match(lastText(bot), /\*Container:\* `Dec26`/);
  assert.ok(!/labelled like/.test(lastText(bot)), 'the usual shape carries no warning');
  assert.ok(lastButtons(bot).includes('✅ Submit for approval|br:submit'));

  for (const odd of ['dec26', 'Dec 26', 'December26', 'Dec2026']) {
    await tap(bot, 'br:ct_new');
    assert.match(lastText(bot), /\(e\.g\. `Jul26`: three letters and two digits\)/, 'the prompt shows the shape the warning asks for');
    await type(bot, odd);
    assert.ok(lastText(bot).includes(`⚠️ The containers in the sheet are labelled like \`Jul26\`: three letters and two digits, no space. \`${odd}\` is not.`), odd);
    assert.ok(lastButtons(bot).includes('✅ Submit for approval|br:submit'), 'said, not refused');
  }
  // The flagged label is corrected by typing the right one, without another tap.
  await type(bot, 'Dec26');
  assert.match(lastText(bot), /\*Container:\* `Dec26`/);
  assert.ok(!/labelled like/.test(lastText(bot)));
});

test('only part of a file is under its receipt: nothing is finished and nothing is added until someone has looked', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  // Five of the thirteen rows are in the sheet under a receipt for this file; no Transactions row.
  const part = [...goodsReceiptsRepo.HEADERS].map(() => '');
  Object.assign(part, { 0: 'GRN-20261202-PART0001', 1: 'Lagos', 6: minutesAgo(30), 7: 3, 8: 413, 11: 'received', 13: req.aj.fileHash });
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS, part]);
  const five = Array.from({ length: 5 }, (_, i) => {
    const r = stockRow('5001', '7001', 'Lagos', 'available', 'Dec26');
    r[5] = i + 1; r[17] = `U-part-${i}`; r[19] = 'GRN-20261202-PART0001';
    return r;
  });
  addStock(five);

  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 5, 'nothing is added');
  assert.equal((await transactionsRepository.findBySaleRef('GRN-20261202-PART0001')).length, 0, 'and no books are written for a part');
  assert.ok(texts(bot, B).join('\n').includes('Nothing was added. Receipt GRN-20261202-PART0001 for this file says 3 bales / 413 yards,'
    + ' and 5 stock row(s) carry it (1 bales / 150 yards). The two do not match: this needs a look at the sheet before anything else is done. Do not send the file again.'));
  assert.equal((await queue())[0].status, 'pending');
});

/* ── after the second review (PL-3c, continued) ───────────────────────── */

test('the hold is renewed on every attempt: a second failed write is held as the first was', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const fail = async () => {
    const fault = failNextStockAppend({ landed: false });
    try { await tap(bot, `approve:${req.id}`, B); } finally { fault.restore(); }
    return fault.seen.length;
  };
  assert.equal(await fail(), 1, 'first attempt: sent, failed');
  const firstTime = (await receipts())[0][6];
  ageReceipts(11); // the admin waits the ten minutes as told…
  const aged = (await receipts())[0][6];
  assert.equal(await fail(), 1, '…approves, and the write fails again');
  const renewed = (await receipts())[0][6];
  assert.notEqual(renewed, aged, 'the receipt carries the time of THIS attempt');
  assert.ok(Date.parse(renewed) > Date.parse(aged) && Date.parse(renewed) >= Date.parse(firstTime) - 1000);
  assert.match(String((await receipts())[0][10]), new RegExp(`· req ${req.id}$`));

  // A tap straight after the second failure is held, exactly like the first time…
  const sentBefore = bot.callsTo('sendMessage').length;
  const again = failNextStockAppend({ landed: false });
  try { await tap(bot, `approve:${req.id}`, B); } finally { again.restore(); }
  assert.equal(again.seen.length, 0, 'no stock write is even sent');
  assert.match(bot.callsTo('sendMessage').slice(sentBefore).map((c) => c.args.text).join('\n'), /Nothing was added now\. Receipt GRN-[\w-]+ for this file was written a few minutes ago and has no stock under it yet/);
  // …and so is the same file at the door.
  const door = createFakeBot();
  await openDoor(door);
  await sendFile(door, packingList(SMALL));
  assert.match(lastText(door), /^🚫 This file is being added right now, or an attempt a few minutes ago has not settled/);
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.equal((await receipts()).length, 1);

  // After the wait it goes in, once.
  ageReceipts(11);
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13);
  assert.equal((await receipts()).length, 1);
});

test('a receipt that cannot be marked for a new attempt: nothing is written', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const fault = failNextStockAppend({ landed: false });
  try { await tap(bot, `approve:${req.id}`, B); } finally { fault.restore(); }
  ageReceipts(11);
  const realBatch = sheetsClient.batchUpdateRanges;
  sheetsClient.batchUpdateRanges = async (name, updates) => {
    if (name === 'GoodsReceipts') throw new Error('write refused');
    return realBatch(name, updates);
  };
  try {
    await tap(bot, `approve:${req.id}`, B);
  } finally { sheetsClient.batchUpdateRanges = realBatch; }
  assert.equal((await stockOf('Dec26')).length, 0);
  assert.match(texts(bot, B).join('\n'), /Nothing was added: receipt GRN-[\w-]+ could not be marked for this attempt \(write refused\)\. Tap ✅ Approve again in a minute, from 🛂 Approvals\./);
  assert.equal((await queue())[0].status, 'pending');
});

test('everything was written and only the request\'s own status was refused: the next Approve closes it, and writes nothing', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  // The run completes its stock and its books; the queue row stays "pending" (as after a refused status write).
  const first = await inventoryService.executeApprovedAction(req.id, B);
  assert.notEqual(first.ok, false);
  const rows = sheets._store.get('ApprovalQueue');
  rows[1][4] = 'pending';
  rows[1][6] = '';
  const [header] = await receipts();
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 1);

  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await stockOf('Dec26')).length, 13, 'no stock is added');
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 1, 'and no second Transactions row');
  assert.equal((await receipts()).length, 1);
  assert.equal((await queue())[0].status, 'approved', 'the request is closed as approved, not left for a rejection');
});

test('stock that another request brought in, its books unwritten: this one is refused and points at that request', async () => {
  reset();
  const bot = createFakeBot();
  const req = await submitSmall(bot);
  const rows = sheets._store.get('ApprovalQueue');
  const twin = [...rows[1]];
  twin[0] = 'twin-request-0004';
  rows.push(twin);
  // The first request's run stops after the stock write.
  const real = sheetsClient.appendRows;
  let refused = false;
  sheetsClient.appendRows = async (name, r, opts) => {
    if (name === 'Transactions' && !refused) { refused = true; throw new Error('Quota exceeded'); }
    return real(name, r, opts);
  };
  try { await tap(bot, `approve:${req.id}`, B); } finally { sheetsClient.appendRows = real; }
  const [header] = await receipts();
  assert.equal((await stockOf('Dec26')).length, 13);

  await tap(bot, 'approve:twin-request-0004', B);
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 0, 'the twin does not finish another request\'s books');
  const ref = `R-${req.id.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4)}`;
  assert.ok(texts(bot, B).join('\n').includes(`(13 rows), under request ${ref}. Nothing was added again. Approve ${ref} to finish it, and have the other admin reject this one.`));
  // The first request finishes its own books.
  await tap(bot, `approve:${req.id}`, B);
  assert.equal((await transactionsRepository.findBySaleRef(header[0])).length, 1);
  assert.equal((await queue()).find((q) => q.id === req.id).status, 'approved');
});

test('the copy of the request under 🛂 Approvals carries the same figures as the card that was sent', async () => {
  const approvalCards = require(path.join(SRC, 'services/approvalCards'));
  const staged = {
    action: 'bulk_receive_goods', warehouse: 'Lagos', supplier: 'SAMPLE MILLS PVT LTD', arrivalBatch: 'Dec26',
    totalBales: 90, totalThans: 450, totalYards: 13500, bales: [], stagedCount: 450, fileHash: '176e7b7c2929abcd',
    stagedByDesign: [{ design: '7003', bales: 90, thans: 450, yards: 13500 }],
  };
  const card = await approvalCards.buildCardFromActionJSON(staged);
  assert.match(card, /Warehouse: Lagos\nTotal: 90 bales \/ 450 thans · 13,500 yds\nDesigns:\n {2}• 7003: 90 bales, 450 thans, 13,500 yds/);
  assert.match(card, /Supplier: SAMPLE MILLS PVT LTD\nContainer: Dec26/);
  // A small request lists its designs from its own rows.
  const small = { action: 'bulk_receive_goods', warehouse: 'Lagos', arrivalBatch: 'Dec26', totalBales: 1, totalThans: 2, totalYards: 60,
    bales: [{ packageNo: '5001', design: '7001', yards: 30 }, { packageNo: '5001', design: '7001', yards: 30 }] };
  assert.match(await approvalCards.buildCardFromActionJSON(small), /Total: 1 bales \/ 2 thans · 60 yds\nDesigns:\n {2}• 7001: 1 bale, 60 yds\nContainer: Dec26/);
});
