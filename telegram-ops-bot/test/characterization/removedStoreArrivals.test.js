'use strict';

/**
 * WH-R1 — goods never ARRIVE at a removed warehouse. Every door that puts
 * stock into a store is driven through the real controller with the store
 * marked in Settings `WAREHOUSES_REMOVED`: the store is not offered, a chip
 * or a session drawn before the removal is answered (never silence), and
 * nothing is staged or raised.
 *
 * Two made-up stores are removed: `Shedwell` (it holds stock, so pickers
 * would list it) and `Shed_well` (its underscore must not make Telegram
 * refuse a refusal). Every bot is the strict one.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const A = '777';
const B = '888';

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const stockRow = (pkg, design, warehouse) => [
  pkg, 'SA/8000', '', design, '3', 1, 30, 'available', warehouse, 0, '2026-07-27',
  '', '', 0, 0, '', 'fabric', `U-${pkg}-${warehouse}`, '2026-07-27', '', '', 'Jul26', '',
];
const BASE_STOCK = [stockRow('9001', '6000', 'Lagos'), stockRow('9002', '6000', 'Shedwell'), stockRow('9003', '6000', 'Kano office')];
const QUEUE_HEADER = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];

const sheets = createFakeSheets({ Inventory: [INV_HEADER, ...BASE_STOCK] });
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));

const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
let FILE = Buffer.alloc(0);
telegramFiles.downloadTelegramFile = async () => ({ buffer: FILE, ext: 'xlsx', mimeType: 'application/octet-stream' });

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const goodsReceiptsRepo = require(path.join(SRC, 'repositories/goodsReceiptsRepository'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));

const ARRIVE = (n) => `🔒 ${n} was removed. Goods cannot be received there.\nTo use it again: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.`;

function reset({ removed = '', stock = BASE_STOCK } = {}) {
  sheets._store.set('Inventory', [INV_HEADER, ...stock]);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, '']]);
  sheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  sheets._store.set(goodsReceiptsRepo.SHEET, [goodsReceiptsRepo.HEADERS]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  sessionStore.clear(A);
  sessionStore.clear(B);
  require(path.join(SRC, 'flows/bulkReceiveFlow'))._internals.forgetSubmits();
}
/** The mark changes while a screen is open. */
function setRemoved(removed) {
  const rows = sheets._store.get('Settings');
  rows[1][1] = removed;
  settingsRepository.invalidateCache();
}
const bot = () => telegramMarkdown.strict(createFakeBot());
const texts = (b) => b.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').map((c) => c.args.text || '');
const lastText = (b) => texts(b).pop() || '';
/** What the person SEES of the last message (Markdown read the way Telegram reads it). */
const seen = (b) => {
  const c = b.calls.filter((x) => x.method === 'sendMessage' || x.method === 'editMessageText').pop();
  const md = c && c.args.opts && c.args.opts.parse_mode === 'Markdown';
  return md ? telegramMarkdown.parse(c.args.text).text : (c ? c.args.text : '');
};
const lastButtons = (b) => {
  const withKb = b.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)
    && c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard);
  const last = withKb[withKb.length - 1];
  return last ? last.args.opts.reply_markup.inline_keyboard.flat().map((x) => `${x.text}|${x.callback_data}`) : [];
};
const toasts = (b) => b.callsTo('answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '');
const tap = (b, data, uid = A) => controller.handleCallbackQuery(b, cb(data, uid, 1001));
const type = (b, text, uid = A) => controller.handleMessage(b, { from: { id: uid }, chat: { id: uid, type: 'private' }, text, message_id: 4000 });
async function sendFile(b, buffer, name) {
  FILE = buffer;
  await controller.handleFileMessage(b, { from: { id: A }, chat: { id: A }, document: { file_id: 'DOC', file_name: name, file_size: buffer.length } });
}
const queue = async () => (await sheets.readRange('ApprovalQueue', 'A2:Z')).filter((r) => r[0]);

function packingList() {
  const H1 = ['S.', 'Carton', 'BALE', null, 'CS', null, null, null, 'No of', 'No of', 'THAN', null, null, null, null, null, null, 'Net'];
  const H2 = ['No.', 'No.', 'NO', 'INDENT', 'No.', 'LOT/DGN.', 'QUALITY', 'SHADE', 'COL', 'THAN', 1, 2, 3, 4, 5, 6, 7, 'Yards'];
  const r = new Array(18).fill(null);
  r[0] = 1; r[1] = 5001; r[3] = 'SA/9001'; r[4] = 1; r[5] = 7001; r[6] = 'SAMPLE QUALITY'; r[7] = 1; r[9] = 2;
  r[10] = 30; r[11] = 30; r[17] = 60;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [null, null, null, null, null, 'DETAIL PACKING LIST'], ['Exporter'], ['SAMPLE MILLS PVT LTD'], [], H1, H2, r,
  ]), 'PACKING LIST');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
const csv = (warehouse) => Buffer.from(`packageno,thanno,design,yards,warehouse\n5101,1,7001,30,${warehouse}\n5101,2,7001,30,${warehouse}\n`);

async function strictPicker(b) {
  await tap(b, 'act:bulk_receive_goods');
  await tap(b, 'bulkrcv:mode:strict');
}

/* ── Strict Add Stock ──────────────────────────────────────────────────── */

test('Add Stock: a removed store is not offered; with the mark blank it is', async () => {
  reset();
  const before = bot();
  await strictPicker(before);
  assert.deepEqual(sessionStore.get(A).warehouses, ['Kano office', 'Lagos', 'Shedwell']);
  assert.ok(lastButtons(before).includes('🏭 Shedwell|addstock:whi:2'), 'blank mark: offered as today');

  reset({ removed: 'Shedwell' });
  const after = bot();
  await strictPicker(after);
  assert.ok(!lastButtons(after).some((x) => /Shedwell/.test(x)), 'removed: no chip');
  assert.deepEqual(sessionStore.get(A).warehouses, ['Kano office', 'Lagos']);
});

test('Add Stock: a chip drawn before the removal is answered and the picker drawn again; the legacy chip too', async () => {
  reset();
  const b = bot();
  await strictPicker(b);
  const idx = sessionStore.get(A).warehouses.indexOf('Shedwell');
  setRemoved('Shedwell');
  await tap(b, `addstock:whi:${idx}`);
  assert.ok(toasts(b).includes('🔒 Shedwell was removed. Pick another warehouse.'));
  assert.ok(!lastButtons(b).some((x) => /Shedwell/.test(x)), 'the picker is drawn again without it');
  assert.ok(!texts(b).some((t) => /Send the file/.test(t)), 'no file step opened');
  // The old picker's chips index the old list: they are taken off, so a
  // second tap on it cannot open the store now at that index.
  const stripped = b.callsTo('editMessageReplyMarkup').pop();
  assert.ok(stripped, 'the tapped picker loses its keyboard');
  assert.deepEqual(stripped.args.replyMarkup, { inline_keyboard: [] });
  assert.equal(stripped.args.opts.message_id, 1001);

  await tap(b, 'addstock:wh:Shedwell');
  assert.equal(toasts(b).filter((t) => t === '🔒 Shedwell was removed. Pick another warehouse.').length, 2);
  assert.ok(!texts(b).some((t) => /Send the file/.test(t)));
});

test('Add Stock: a typed new name that is removed (another spelling) is refused and the typed step stays', async () => {
  reset({ removed: 'Shed_well' });
  const b = bot();
  await strictPicker(b);
  await tap(b, 'addstock:wh:NEW');
  await type(b, 'SHED_WELL ');
  assert.equal(seen(b), ARRIVE('SHED_WELL'));
  assert.equal(sessionStore.get(A).type, 'add_stock:awaiting_new_warehouse_name');
});

test('Add Stock: a file sent into a door opened before the removal is refused, nothing staged', async () => {
  reset();
  const b = bot();
  await strictPicker(b);
  await tap(b, `addstock:whi:${sessionStore.get(A).warehouses.indexOf('Shedwell')}`);
  assert.match(lastText(b), /Send the file/);
  setRemoved('Shedwell');
  await sendFile(b, packingList(), 'list.xlsx');
  assert.equal(seen(b), ARRIVE('Shedwell'));
  assert.deepEqual(lastButtons(b), ['🏠 Menu|act:__back__']);
  assert.equal(sessionStore.get(A), null);
  assert.ok(!texts(b).some((t) => /Packing list recognized/.test(t)));
});

test('Add Stock: a preview left open while its store was removed — Submit raises nothing', async () => {
  reset();
  const b = bot();
  await strictPicker(b);
  await tap(b, `addstock:whi:${sessionStore.get(A).warehouses.indexOf('Shedwell')}`);
  await sendFile(b, packingList(), 'list.xlsx');
  assert.match(lastText(b), /Packing list recognized/);
  await tap(b, 'br:ct_new');
  await type(b, 'Dec26');
  assert.ok(lastButtons(b).includes('✅ Submit for approval|br:submit'));
  setRemoved('Shedwell');
  await tap(b, 'br:submit');
  assert.ok(seen(b).endsWith(`\n\n${ARRIVE('Shedwell')}`), seen(b));
  assert.deepEqual(await queue(), []);
});

/* ── Lenient file ──────────────────────────────────────────────────────── */

test('Lenient: a file whose Warehouse column names a removed store is told so, not "not registered"', async () => {
  reset({ removed: 'Shed_well' });
  const b = bot();
  await tap(b, 'act:bulk_receive_goods');
  await tap(b, 'bulkrcv:mode:lenient');
  await tap(b, 'br:po_skip');
  await sendFile(b, csv('SHED_WELL'), 'stock.csv');
  const all = texts(b).join('\n');
  assert.ok(seen(b).includes(ARRIVE('SHED_WELL')), seen(b));
  assert.ok(!/not registered|Allowed:/.test(all));
  assert.deepEqual(await queue(), []);
});

test('Lenient: the "Allowed:" list of an unknown store never names a removed one', async () => {
  reset({ removed: 'Shedwell' });
  const b = bot();
  await tap(b, 'act:bulk_receive_goods');
  await tap(b, 'bulkrcv:mode:lenient');
  await tap(b, 'br:po_skip');
  await sendFile(b, csv('Nowhere'), 'stock.csv');
  const all = texts(b).join('\n');
  assert.match(all, /Allowed: kano office, lagos\./);
  assert.ok(!/shedwell/i.test(all));
});

/* ── Photo Receive ─────────────────────────────────────────────────────── */

function photoSession(rows) {
  sessionStore.set(A, {
    type: 'photo_receive_flow', step: 'await_review', fileHash: 'h-1', ttlMs: 600000,
    rows: rows.map((r, i) => ({ idx: i, state: 'accepted', packageNo: '7101', thanNo: i + 1, design: '7001', shade: '1', yards: 30, ...r })),
  });
}

test('Photo Receive: two stores, one removed — the rows are NOT given the other one unasked', async () => {
  reset({ removed: 'Shedwell', stock: [stockRow('9001', '6000', 'Lagos'), stockRow('9002', '6000', 'Shedwell')] });
  const b = bot();
  photoSession([{}]);
  await tap(b, 'pr:submit');
  assert.match(seen(b), /Warehouse is required/);
  assert.deepEqual(await queue(), []);
});

test('Photo Receive: a row for a removed store is refused with the arrival words', async () => {
  reset({ removed: 'Shed_well' });
  const b = bot();
  photoSession([{ _warehouse: 'Shed_well' }]);
  await tap(b, 'pr:submit');
  assert.ok(seen(b).includes(ARRIVE('Shed_well')), seen(b));
  assert.deepEqual(await queue(), []);
});

/* ── Receive Goods ─────────────────────────────────────────────────────── */

test('Receive Goods: no chip for a removed store; a hand-made chip is asked again', async () => {
  reset({ removed: 'Shedwell,Shed_well' });
  const b = bot();
  await tap(b, 'act:receive_goods');
  assert.ok(lastButtons(b).length, 'the warehouse step is drawn');
  assert.ok(!lastButtons(b).some((x) => /Shed/.test(x)));
  await tap(b, 'gr:wh:Shed_well');
  assert.ok(seen(b).includes('\n\n🔒 Shed_well was removed. Pick another warehouse.\n\nSelect the receiving warehouse:'), seen(b));
  assert.ok(!sessionStore.get(A).warehouse, 'no warehouse taken');
});

test('Receive Goods: the store removed while the wizard was open — Submit sends nothing, the bales stay', async () => {
  reset({ removed: 'Shedwell' });
  const b = bot();
  const bales = [{ packageNo: '7201', thanNo: 1, yards: 30 }];
  sessionStore.set(A, { type: 'grn_flow', step: 'confirm', warehouse: 'Shedwell', supplier: '__none__', design: '7001', shade: '__none__', bales, ttlMs: 600000 });
  await tap(b, 'gr:submit');
  assert.ok(seen(b).endsWith(`\n\n${ARRIVE('Shedwell')}`), seen(b));
  assert.deepEqual(lastButtons(b).slice(0, 1), ['⬅ Change warehouse|gr:back:warehouse']);
  assert.deepEqual(sessionStore.get(A).bales, bales);
  assert.equal(sessionStore.get(A).warehouse, undefined);
  assert.deepEqual(await queue(), []);

  // ⬅ Change warehouse: the removed store is not offered; the store picked
  // returns straight to the review card with the same bales, and Submit
  // raises the receipt for it.
  await tap(b, 'gr:back:warehouse');
  await new Promise((r) => setTimeout(r, 20)); // gr:back: draws its step without awaiting it (as today)
  assert.ok(!lastButtons(b).some((x) => /Shedwell/.test(x)), 'not offered again');
  assert.ok(lastButtons(b).includes('🏭 Lagos|gr:wh:Lagos'), lastButtons(b).join(' / '));
  await tap(b, 'gr:wh:Lagos');
  assert.match(seen(b), /Review and submit/);
  assert.deepEqual(sessionStore.get(A).bales, bales);
  await tap(b, 'gr:submit');
  const raised = await queue();
  assert.equal(raised.length, 1, seen(b));
  const aj = JSON.parse(raised[0][2]);
  assert.equal(aj.action, 'receive_goods');
  assert.equal(aj.warehouse, 'Lagos');
  assert.deepEqual(aj.bales.map((x) => x.packageNo), ['7201']);
});

test('Receive Goods: a warehouse picked the ordinary way still goes on to the supplier step', async () => {
  reset();
  const b = bot();
  await tap(b, 'act:receive_goods');
  await tap(b, 'gr:wh:Lagos');
  assert.equal(sessionStore.get(A).step, 'supplier');
  assert.equal(sessionStore.get(A).reaskWarehouse, undefined);
});

/* ── Approval of a request already waiting ─────────────────────────────── */

test('Approval: a waiting receive_goods for a removed store is refused, still pending, no stock written', async () => {
  reset({ removed: 'Shedwell' });
  sheets._store.get('ApprovalQueue').push(['R-AAAA0001', '4242', JSON.stringify({
    action: 'receive_goods', warehouse: 'Shedwell', supplier: '', design: '7001', shade: '',
    bales: [{ packageNo: '7301', thanNo: 1, yards: 30 }], dateReceived: '2026-12-20', productType: '',
  }), '', 'pending', '2026-12-20T08:00:00.000Z', '', '']);
  const res = await inventoryService.executeApprovedAction('R-AAAA0001', B);
  assert.equal(res.ok, false);
  assert.match(res.message, /🔒 Shedwell was removed, so nothing was received/);
  assert.equal((await queue())[0][4], 'pending');
  assert.ok(!(await sheets.readRange('Inventory', 'A2:Z')).some((r) => String(r[0]) === '7301'));
});

test('Approval: a waiting bulk_receive_goods for a removed store is refused, still pending, its staged rows kept', async () => {
  reset({ removed: 'Shedwell' });
  const fs = require('fs');
  const os = require('os');
  const stagedRows = require(path.join(SRC, 'services/stagedRows'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whr1-staged-'));
  const rows = Array.from({ length: 3 }, (_, i) => ({ packageNo: '7401', thanNo: i + 1, design: '7001', shade: '', yards: 30, indent: 'SA/9401' }));
  const staged = await stagedRows.stage(rows, { dir });
  sheets._store.get('ApprovalQueue').push(['R-AAAA0002', '4242', JSON.stringify({
    action: 'bulk_receive_goods', warehouse: 'Shedwell', arrivalBatch: 'Dec26', uniqueBaleNumbers: true,
    balesStagedPath: staged.path, stagedSha256: staged.sha256, count: rows.length,
  }), '', 'pending', '2026-12-20T08:00:00.000Z', '', '']);
  const res = await inventoryService.executeApprovedAction('R-AAAA0002', B);
  assert.equal(res.ok, false);
  assert.match(res.message, /🔒 Shedwell was removed, so nothing was received/);
  assert.equal((await queue())[0][4], 'pending');
  assert.ok(!(await sheets.readRange('Inventory', 'A2:Z')).some((r) => String(r[0]) === '7401'));
  assert.ok(fs.existsSync(staged.path), 'the staged rows are kept for an approval after a restore');
  fs.rmSync(dir, { recursive: true, force: true });
});
