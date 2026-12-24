'use strict';

/**
 * WH-R1 — a transfer never sends goods TO a removed warehouse, and goods may
 * still leave one. Driven through the real controller: the 🚚 Transfer Stock
 * wizard, its typed line and the Snap Sale PDF batch.
 *
 * `Shedwell` and `Shed_well` are made-up stores; the mark is set through the
 * registry's test seam (the Settings reading is pinned in
 * removedStoreArrivals.test.js). Every bot is the strict one.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242,4343,4444,4545';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const telegramMarkdown = require('../helpers/telegramMarkdown');

installFakeSheets(createFakeSheets({}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
require(path.join(SRC, 'flows/transferFlow'))._internals.purposeSteps.force(false);
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const productTypesRepo = require(path.join(SRC, 'repositories/productTypesRepository'));
const designAssetsRepo = require(path.join(SRC, 'repositories/designAssetsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const transactionsRepository = require(path.join(SRC, 'repositories/transactionsRepository'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));
const vision = require(path.join(SRC, 'services/vision'));
const reg = require(path.join(SRC, 'services/warehouseRegistry'));

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
transactionsRepository.getCustomersByDesign = async () => [];
usersRepository.getAll = async () => [
  { user_id: '4242', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: '4343', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '4444', name: 'Sani', role: 'employee', status: 'active', warehouses: ['Shedwell'] },
  // An inactive person's store still counts as a destination today.
  { user_id: '4545', name: 'Wale', role: 'employee', status: 'inactive', warehouses: ['Shed_well'] },
];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `Person ${id}` });
let seq = 0;
const invRow = (pkg, wh, design = '9006', shade = '3') => ({ rowIndex: ++seq, baleUid: `U-${pkg}`, packageNo: pkg, design, shade, warehouse: wh, status: 'available', productType: 'fabric', yards: 100, pricePerYard: 0 });
const STOCK = [invRow('832', 'Lagos'), invRow('833', 'Lagos'), invRow('834', 'Lagos'), invRow('900', 'Kano office'),
  invRow('950', 'Shedwell', '7001', '1'), invRow('951', 'Shedwell', '7001', '1')];
inventoryRepository.getAll = async () => STOCK.map((r) => ({ ...r }));
inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
const transitions = [];
inventoryRepository.transitionBales = async (pkgs, from, to, wh) => {
  transitions.push({ pkgs, from, to, wh });
  const set = new Set((pkgs || []).map(String));
  return STOCK.filter((r) => r.status === from && set.has(String(r.packageNo))).map((r) => ({ ...r, status: to }));
};

let queue;
let audits;
function arm() {
  queue = new Map(); audits = []; transitions.length = 0;
  const clone = (r) => JSON.parse(JSON.stringify(r));
  approvalQueueRepository.append = async (rec) => { queue.set(rec.requestId, { ...clone(rec), status: 'pending', createdAt: new Date().toISOString() }); return rec; };
  approvalQueueRepository.getByRequestId = async (id) => (queue.has(id) ? clone(queue.get(id)) : null);
  approvalQueueRepository.appendOnce = async (rec) => {
    if (queue.has(rec.requestId)) return { created: false, existing: clone(queue.get(rec.requestId)) };
    await approvalQueueRepository.append(rec);
    return { created: true, existing: null };
  };
  approvalQueueRepository.getAllPending = async () => [...queue.values()].filter((r) => r.status === 'pending').map(clone);
  approvalQueueRepository.getAllWithRowIndex = async () => [...queue.values()].map((r, i) => ({ rowIndex: i + 2, ...clone(r) }));
  approvalQueueRepository.updateStatus = async (id, status) => { if (queue.has(id)) queue.get(id).status = status; return queue.has(id); };
  approvalQueueRepository.updateActionJSON = async (id, patch) => { const r = queue.get(id); if (r) r.actionJSON = { ...r.actionJSON, ...patch }; return !!r; };
  auditLogRepository.append = async (row) => { audits.push(row); };
  sessionStore.clear('777');
  reg._force(new Set());
}
test.after(() => reg._force(null));

const strictBot = () => telegramMarkdown.strict(createFakeBot());
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data, 777));
const lastCall = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const seen = (bot) => { const c = lastCall(bot); return c.args.opts && c.args.opts.parse_mode === 'Markdown' ? telegramMarkdown.parse(c.args.text).text : c.args.text; };
const buttons = (bot) => {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method) && x.args.opts && x.args.opts.reply_markup).pop();
  return c ? c.args.opts.reply_markup.inline_keyboard.flat().map((b) => `${b.text}|${b.callback_data}`) : [];
};
const sentRows = () => [...queue.values()].filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock');

/** Lagos → 9006 / 3 → 2 bales → the destination screen. */
async function toDest(bot) {
  await tap(bot, 'act:transfer_stock');
  const i = sessionStore.get('777')._whs.indexOf('Lagos');
  await tap(bot, `trf:wh:${i}`);
  await tap(bot, 'trf:dg:0');
  await tap(bot, 'trf:sh:0');
  await tap(bot, 'trf:qty:2');
}

test('the destination list: a removed store is not offered (an inactive person\'s store neither); blank = as before', async () => {
  arm();
  const before = strictBot();
  await toDest(before);
  assert.deepEqual(sessionStore.get('777')._dests, ['Kano office', 'Shed_well', 'Shedwell']);

  arm();
  reg._force(new Set(['Shedwell', 'Shed_well']));
  const after = strictBot();
  await toDest(after);
  assert.deepEqual(sessionStore.get('777')._dests, ['Kano office']);
  assert.ok(!buttons(after).some((b) => /Shed/.test(b)));
});

test('a destination chip drawn before the removal is answered with a note and the list again', async () => {
  arm();
  const bot = strictBot();
  await toDest(bot);
  const i = sessionStore.get('777')._dests.indexOf('Shed_well');
  reg._force(new Set(['Shed_well']));
  await tap(bot, `trf:dest:${i}`);
  assert.ok(seen(bot).startsWith('🔒 Shed_well was removed. Pick another warehouse.\n\n'), seen(bot));
  assert.equal(sessionStore.get('777').to, undefined);
  assert.deepEqual(sessionStore.get('777')._dests, ['Kano office', 'Shedwell']);
});

test('Send after the removal: nothing was sent, no row, no audit line; the list is drawn again', async () => {
  arm();
  const bot = strictBot();
  await toDest(bot);
  await tap(bot, `trf:dest:${sessionStore.get('777')._dests.indexOf('Shedwell')}`);
  assert.match(bot.allText(), /Confirm transfer/);
  reg._force(new Set(['shedwell']));
  await tap(bot, 'trf:send');
  assert.ok(seen(bot).startsWith('⚠️ Nothing was sent: Shedwell was removed. Pick another warehouse.\n\n'), seen(bot));
  assert.deepEqual(sentRows(), []);
  assert.ok(!audits.some((a) => /transfer/i.test(JSON.stringify(a))), 'no transfer audit line');
  assert.equal(sessionStore.get('777').to, undefined);
  assert.equal(sessionStore.get('777').idemKey, undefined, 'the next card is a new send');
});

test('a transfer that landed before the removal is still "already sent" on a retry (the identity is checked first)', async () => {
  arm();
  const transferService = require(path.join(SRC, 'services/transferService'));
  const args = { from: 'Lagos', to: 'Shedwell', lines: [{ design: '9006', shade: '3', qty: 1 }], requestedBy: '777', dispatcher: '4242', receiver: '4444', idemKey: 'k-1' };
  const first = await transferService.createTransferRequest(args);
  assert.ok(first.requestId);
  reg._force(new Set(['Shedwell']));
  const again = await transferService.createTransferRequest(args);
  assert.ok(!again.destinationRemoved);
  assert.equal(again.existing, true);
  assert.equal(again.requestId, first.requestId);
});

test('goods may still LEAVE a removed store: a transfer from it is raised', async () => {
  arm();
  reg._force(new Set(['Shedwell']));
  const bot = strictBot();
  await tap(bot, 'act:transfer_stock');
  const i = sessionStore.get('777')._whs.indexOf('Shedwell');
  assert.ok(buttons(bot).includes(`📦 Shedwell · removed|trf:wh:${i}`));
  await tap(bot, `trf:wh:${i}`);
  await tap(bot, 'trf:dg:0');
  await tap(bot, 'trf:sh:0');
  await tap(bot, 'trf:qty:1');
  await tap(bot, `trf:dest:${sessionStore.get('777')._dests.indexOf('Kano office')}`);
  await tap(bot, 'trf:send');
  assert.equal(sentRows().length, 1);
  assert.deepEqual([sentRows()[0].actionJSON.from, sentRows()[0].actionJSON.to], ['Shedwell', 'Kano office']);
});

test('the typed line: "to shed_" names no destination when that store is removed; blank = preselected as before', async () => {
  const type = (bot) => controller.handleMessage(bot, { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: 'Transfer 832 to shed_', message_id: 5000 });
  arm();
  await type(createFakeBot());
  assert.equal(sessionStore.get('777').to, 'Shed_well', 'control: one match is preselected');

  arm();
  reg._force(new Set(['Shed_well']));
  const bot = strictBot();
  await type(bot);
  assert.equal(sessionStore.get('777').to, undefined);
  assert.ok(!/Destination:/.test(seen(bot)));
  // PK-2 (a): the card says why no destination was taken from the message.
  assert.match(seen(bot), /\n🔒 Shed_well was removed\. Pick another destination\.\n/);
  assert.ok(buttons(bot).includes('➡ Pick destination|trf:pl:go'));
});

test('the typed line: a removed and a live store both match the hint — the live one is preselected (PK-2 b)', async () => {
  const type = (bot) => controller.handleMessage(bot, { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: 'Transfer 832 to shed', message_id: 5001 });
  arm();
  await type(createFakeBot());
  assert.equal(sessionStore.get('777').to, undefined, 'control: two live matches preselect nothing');

  arm();
  reg._force(new Set(['Shed_well']));
  const bot = strictBot();
  await type(bot);
  assert.equal(sessionStore.get('777').to, 'Shedwell');
  assert.match(seen(bot), /\n📍 Destination: Shedwell \(from your message\)/);
  assert.doesNotMatch(seen(bot), /🔒/);
});

test('the typed line: a hint that IS a removed store\'s name preselects no other store that merely contains it', async () => {
  const before = usersRepository.getAll;
  usersRepository.getAll = async () => [...(await before()), { user_id: '4646', name: 'Bala', role: 'employee', status: 'active', warehouses: ['Kano office annex'] }];
  try {
    const type = (bot, text) => controller.handleMessage(bot, { from: { id: 777 }, chat: { id: 777, type: 'private' }, text, message_id: 5003 });
    arm();
    await type(createFakeBot(), 'Transfer 832 to kano office');
    assert.equal(sessionStore.get('777').to, undefined, 'control: two live matches preselect nothing');

    arm();
    reg._force(new Set(['Kano office']));
    const bot = strictBot();
    await type(bot, 'Transfer 832 to kano office');
    assert.equal(sessionStore.get('777').to, undefined, 'the annex is not taken in its place');
    assert.match(seen(bot), /\n🔒 Kano office was removed\. Pick another destination\.\n/);
    assert.ok(!/Destination:/.test(seen(bot)));

    // Part of the name still preselects the one live store that matches (PK-2 b).
    arm();
    reg._force(new Set(['Kano office']));
    await type(strictBot(), 'Transfer 832 to kano');
    assert.equal(sessionStore.get('777').to, 'Kano office annex');
  } finally { usersRepository.getAll = before; }
});

test('the typed line: the same when the removed store holds no goods and is on nobody\'s row (it is not among the candidates)', async () => {
  // `Oldyard` is removed and named nowhere; `Oldyard annex` is a live store on a person's row.
  const before = usersRepository.getAll;
  usersRepository.getAll = async () => [...(await before()), { user_id: '4646', name: 'Bala', role: 'employee', status: 'active', warehouses: ['Oldyard annex'] }];
  try {
    const type = (bot, text) => controller.handleMessage(bot, { from: { id: 777 }, chat: { id: 777, type: 'private' }, text, message_id: 5005 });
    arm();
    await type(createFakeBot(), 'Transfer 832 to oldyard');
    assert.equal(sessionStore.get('777').to, 'Oldyard annex', 'control: nothing removed, the one match is preselected');

    arm();
    reg._force(new Set(['Oldyard']));
    const bot = strictBot();
    await type(bot, 'Transfer 832 to OLDYARD');
    assert.equal(sessionStore.get('777').to, undefined, 'the annex is not taken in its place');
    assert.match(seen(bot), /\n🔒 oldyard was removed\. Pick another destination\.\n/, 'named as the removed list holds it');
    assert.ok(!/Destination:/.test(seen(bot)));

    arm();
    reg._force(new Set(['Oldyard']));
    await type(strictBot(), 'Transfer 832 to oldyard annex');
    assert.equal(sessionStore.get('777').to, 'Oldyard annex', 'the live store typed in full is preselected');
  } finally { usersRepository.getAll = before; }
});

test('the typed line: a hint that matches nothing reads as a line with no hint, removed names or not', async () => {
  const card = async (text, removed) => {
    arm();
    if (removed) reg._force(new Set(removed));
    const bot = strictBot();
    await controller.handleMessage(bot, { from: { id: 777 }, chat: { id: 777, type: 'private' }, text, message_id: 5002 });
    return lastCall(bot).args.text;
  };
  const plain = await card('Transfer 832');
  assert.equal(await card('Transfer 832 to nowhere'), plain);
  assert.equal(await card('Transfer 832 to nowhere', ['Shed_well']), plain);
  assert.doesNotMatch(plain, /🔒|Destination:/);
});

/* ── Snap Sale: the PDF batch as a transfer ────────────────────────────── */

telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('pdf'), ext: 'pdf', mimeType: 'application/pdf' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: 'https://drive.example/x' }, readableName: 'snap.pdf' });
vision.extractBales = async () => ({
  ok: true, provider: 'local', rawText: '', overallConfidence: 0.9, warnings: [],
  bales: [{ packageNo: '832', design: '9006', shade: '3', confidence: 0.9 }],
});
const pdfMsg = { from: { id: 777 }, chat: { id: 777 }, document: { file_id: 'dispatch-pdf', mime_type: 'application/pdf', file_size: 1024 } };
async function snapToDest(bot) {
  await tap(bot, 'act:snap_sale');
  await controller.handleFileMessage(bot, pdfMsg);
  await tap(bot, 'sns:tmode');
}

test('Snap Sale: no chip for a removed store; a stale chip is answered; a removal before OK raises nothing and dispatches nothing', async () => {
  arm();
  reg._force(new Set(['Shed_well']));
  const a = strictBot();
  await snapToDest(a);
  assert.ok(!sessionStore.get('777')._dests.includes('Shed_well'));
  assert.ok(sessionStore.get('777')._dests.includes('Shedwell'));

  arm();
  const b = strictBot();
  await snapToDest(b);
  const i = sessionStore.get('777')._dests.indexOf('Shed_well');
  reg._force(new Set(['Shed_well']));
  await tap(b, `sns:tdst:${i}`);
  assert.ok(seen(b).startsWith('🔒 Shed_well was removed. Pick another warehouse.\n\n'), seen(b));
  assert.equal(sessionStore.get('777').transferTo, undefined);

  arm();
  const c = strictBot();
  await snapToDest(c);
  await tap(c, `sns:tdst:${sessionStore.get('777')._dests.indexOf('Shedwell')}`);
  assert.match(c.allText(), /Confirm dispatch/);
  reg._force(new Set(['Shedwell']));
  await tap(c, 'sns:tok');
  assert.match(c.allText().replace(/\\/g, ''), /Shedwell was removed — nothing was sent/);
  assert.deepEqual(sentRows(), []);
  assert.ok(!transitions.length, 'nothing dispatched');
});

/* ── The dispatcher's own tap: the backstop inside the dispatch ─────────── */

test('the dispatcher picks and sends the load photo after the destination was removed: refused in words Telegram reads, nothing moved', async () => {
  arm();
  const transferService = require(path.join(SRC, 'services/transferService'));
  const made = await transferService.createTransferRequest({
    from: 'Lagos', to: 'Shed_well', lines: [{ design: '9006', shade: '3', qty: 2 }],
    requestedBy: '777', dispatcher: '777', receiver: '4545', idemKey: 'k-disp',
  });
  assert.ok(made.requestId, 'raised while Shed_well was open');
  const bot = strictBot();
  await tap(bot, `trf:acc:${made.requestId}`);
  await tap(bot, 'trf:bl:t:0');
  await tap(bot, 'trf:bl:t:1');
  await tap(bot, 'trf:bl:nx');
  await tap(bot, 'trf:bl:go');
  assert.ok(sessionStore.get('777') && sessionStore.get('777').gate, `the photo gate is open: ${bot.allText().slice(-400)}`);
  reg._force(new Set(['Shed_well']));
  await controller.handleFileMessage(bot, { chat: { id: 777 }, from: { id: 777, first_name: 'Admin' }, photo: [{ file_id: 'LOAD-1' }] });
  // The refusal is an edit whose failure would be swallowed: it must be one
  // Telegram accepts (the strict bot throws on a bare underscore).
  const edits = bot.calls.filter((c) => c.method === 'editMessageText');
  const last = edits[edits.length - 1];
  assert.ok(last, 'the refusal edit was made');
  const shown = telegramMarkdown.parse(last.args.text).text;
  assert.ok(shown.includes('🔒 Shed_well was removed. This transfer cannot be dispatched: ❌ Decline it, or restore Shed_well first.'), shown);
  assert.deepEqual(transitions, [], 'no bale moved');
  assert.equal(queue.get(made.requestId).status, 'pending');
  assert.equal(queue.get(made.requestId).actionJSON.stage, 'requested');
});

test('the Supply Request cart door: a removed store is not among its destinations; blank = as before', async () => {
  const transferFlow = require(path.join(SRC, 'flows/transferFlow'));
  const cart = { from: 'Lagos', lines: [{ design: '9006', shade: '3', qty: 2 }] };
  arm();
  const before = strictBot();
  await transferFlow.start(before, 777, '777', null, cart);
  assert.equal(sessionStore.get('777').cartOrigin, true, 'the cart handoff lands on the destination step');
  assert.deepEqual(sessionStore.get('777')._dests, ['Kano office', 'Shed_well', 'Shedwell']);

  arm();
  reg._force(new Set(['Shed_well']));
  const after = strictBot();
  await transferFlow.start(after, 777, '777', null, cart);
  assert.deepEqual(sessionStore.get('777')._dests, ['Kano office', 'Shedwell']);
  assert.ok(!buttons(after).some((b) => /Shed_well/.test(b)));
});
