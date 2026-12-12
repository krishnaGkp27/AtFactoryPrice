'use strict';

/**
 * TRF-5 — transfers surface in the assignee's My Tasks queue, and the
 * legacy instant-transfer entry points redirect into Transfer Stock.
 *
 *   admin wizard → order → dispatcher's My Tasks lists it with a
 *   [🚚 Dispatch] button → trf:card re-sends the action card (session-free)
 *   → after dispatch the queue hands over to the receiver
 *   → the legacy tiles are gone (TRF-20 5/8); typed transfer commands redirect to Transfer Stock.
 */

process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = 'abdul,musa,4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb, kbTexts: lastKb } = require('../helpers/charFixture');

installFakeSheets(createFakeSheets({}));
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
// TRF-25 — this file raises its transfers on the tile as it was before the
// wizard asked what a transfer is for (Settings TRANSFER_PURPOSE_STEPS = 0);
// what it pins comes after Send. The wizard of TRF-25 is pinned in
// transferWizardPurpose.test.js, the cards in transferPurposeCards.test.js.
require(path.join(SRC, 'flows/transferFlow'))._internals.purposeSteps.force(false);
// TRF-22 — these tests pin the INSTANT receipt (the valve at 0); the gated
// path is pinned in test/characterization/transferReceiptGate.test.js.
{ const sr = require(path.join(SRC, 'repositories/settingsRepository')); const real = sr.getAll; sr.getAll = async () => ({ ...(await real()), TRANSFER_RECEIPT_REVIEW: '0' }); }
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const productTypesRepo = require(path.join(SRC, 'repositories/productTypesRepository'));
const designAssetsRepo = require(path.join(SRC, 'repositories/designAssetsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const transactionsRepository = require(path.join(SRC, 'repositories/transactionsRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const taskFlow = require(path.join(SRC, 'flows/taskFlow'));
const activityRegistry = require(path.join(SRC, 'services/activityRegistry'));
const telegramFiles = require(path.join(SRC, 'utils/telegramFiles'));
const driveBackup = require(path.join(SRC, 'services/vision/driveBackup'));

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
transactionsRepository.append = async () => {};
// TRF-6: the mandatory photo gate downloads + archives the file — keep it offline.
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'image/jpeg', ext: 'jpg' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: 'https://drive/xyz' }, readableName: 'file.jpg' });
usersRepository.getAll = async () => [
  { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
];
usersRepository.findByUserId = async (id) => ({ user_id: id, name: id === 'abdul' ? 'Abdul' : 'Musa' });

let _rowSeq = 1;
inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
function invRow(pkg, status = 'available', wh = 'Lagos') {
  _rowSeq += 1;
  return { rowIndex: _rowSeq, baleUid: `U-${pkg}-${_rowSeq}`, packageNo: pkg, design: '9006', shade: '3', warehouse: wh, status, productType: 'fabric', yards: 100, pricePerYard: 0 };
}
function seedInventory() {
  { const _rows = [
    invRow('P1'), invRow('P2'), invRow('P3'), invRow('P4'),
    invRow('P9', 'available', 'Kano office'),
  ]; inventoryRepository.getAll = async () => _rows; }
}

function armQueue() {
  const calls = { transitions: [], appended: null, ajPatches: [] };
  let row = null;
  inventoryRepository.transitionBales = async (pkgs, from_, to, wh, opts = {}) => {
    calls.transitions.push({ pkgs, from: from_, to, wh, opts });
    const set = new Set((pkgs || []).map(String));
    const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
    const low = (v) => String(v == null ? '' : v).trim().toLowerCase();
    const all = await inventoryRepository.getAll();
    const rows = all.filter((r) => r.status === from_
      && (uidSet ? uidSet.has(String(r.baleUid))
        : (set.has(String(r.packageNo)) && (!opts.warehouse || low(r.warehouse) === low(opts.warehouse)))));
    rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
    return rows.map((r) => ({ ...r }));
  };
  approvalQueueRepository.append = async (rec) => { calls.appended = rec; row = { ...rec, status: 'pending' }; return rec; };
  // TRF-20 — createTransferRequest writes through appendOnce, whose internal
  // call binds to the module's own append; mirror it here so the stub sees it.
  approvalQueueRepository.appendOnce = async (rec) => {
    const existing = await approvalQueueRepository.getByRequestId(rec.requestId);
    if (existing) return { created: false, existing };
    await approvalQueueRepository.append(rec);
    return { created: true, existing: null };
  };
  approvalQueueRepository.getByRequestId = async () => (row ? JSON.parse(JSON.stringify(row)) : null);
  approvalQueueRepository.getAllPending = async () => (row && row.status === 'pending' ? [JSON.parse(JSON.stringify(row))] : []);
  approvalQueueRepository.updateStatus = async (id, status) => { row.status = status; return true; };
  approvalQueueRepository.updateActionJSON = async (id, patch) => { calls.ajPatches.push(patch); row.actionJSON = { ...row.actionJSON, ...patch }; return true; };
  return calls;
}


/** Admin creates a 2-bale order of 9006/3 Lagos → Kano office. */
async function runWizard() {
  seedInventory();
  const calls = armQueue();
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:transfer_stock', 777));
  await controller.handleCallbackQuery(bot, cb('trf:wh:1', 777)); // Lagos
  await controller.handleCallbackQuery(bot, cb('trf:dg:0', 777)); // 9006
  await controller.handleCallbackQuery(bot, cb('trf:sh:0', 777)); // shade 3
  await controller.handleCallbackQuery(bot, cb('trf:qty:2', 777)); // 2 bales
  await controller.handleCallbackQuery(bot, cb('trf:dest:0', 777)); // Kano office
  await controller.handleCallbackQuery(bot, cb('trf:send', 777));
  return { calls, requestId: calls.appended.requestId };
}

/** Drive the dispatcher through explicit ticks → photo gate → dispatched. */
async function dispatchAll(requestId) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${requestId}`, 'abdul'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:0', 'abdul')); // tick P1
  await controller.handleCallbackQuery(bot, cb('trf:bl:t:1', 'abdul')); // tick P2
  await controller.handleCallbackQuery(bot, cb('trf:bl:nx', 'abdul'));  // review
  await controller.handleCallbackQuery(bot, cb('trf:bl:go', 'abdul'));
  // TRF-6: dispatch applies only when the mandatory load photo lands —
  // and since TRF-18 the flip further waits on the admin's ✅.
  await controller.handleFileMessage(bot, {
    chat: { id: 'abdul' }, from: { id: 'abdul', first_name: 'Abdul' }, photo: [{ file_id: 'F1' }],
  });
  {
    const _row = await approvalQueueRepository.getByRequestId(requestId);
    const _tok = (Date.parse(((_row.actionJSON || {}).pendingDispatch || {}).submittedAt || '') || 0).toString(36);
    await controller.handleCallbackQuery(createFakeBot(), cb(`trf:adok:${requestId}:${_tok}`, 777));
  }
  sessionStore.clear('abdul');
}

test("dispatcher's My Tasks lists the pending transfer with a Dispatch button", async () => {
  const { requestId } = await runWizard();
  const bot = createFakeBot();
  await taskFlow.showMyTasks(bot, 'abdul', 'abdul', null);
  const text = bot.allText();
  assert.match(text, /Transfers waiting on you/);
  // APX-4b — the visible card carries the short ref; the full id stays in callbacks.
  assert.ok(text.includes(require(path.join(SRC, 'services/approvalCards')).shortTransferRef(requestId)), 'short ref shown');
  assert.match(text, /waiting for you to dispatch/);
  const kb = lastKb(bot);
  // TRF-20 — the button is the duty + the row (date · route · bales); the full id stays in the callback.
  const short = require(path.join(SRC, 'services/approvalCards')).shortTransferRef(requestId);
  assert.ok(kb.some((b) => b === `🚚 Dispatch · ${short} · LAG▸KAN · 2B|trf:card:${requestId}`), `Dispatch button routes to trf:card, got: ${kb}`);
});

test('trf:card re-sends the dispatcher action card, session-free', async () => {
  const { requestId } = await runWizard();
  sessionStore.clear('abdul'); // no session at all — must still work
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:card:${requestId}`, 'abdul'));
  assert.match(bot.allText(), /please dispatch/i);
  const kb = lastKb(bot);
  assert.ok(kb.some((b) => b.includes(`trf:acc:${requestId}`)), 'Accept & dispatch offered');
  assert.ok(kb.some((b) => b.includes(`trf:dec:${requestId}`)), 'Decline offered');
});

test('after dispatch the queue hands over to the receiver', async () => {
  const { requestId } = await runWizard();
  await dispatchAll(requestId);

  const bd = createFakeBot();
  await taskFlow.showMyTasks(bd, 'abdul', 'abdul', null);
  assert.ok(!/Transfers waiting on you/.test(bd.allText()), "dispatcher's queue is clear");

  const br = createFakeBot();
  await taskFlow.showMyTasks(br, 'musa', 'musa', null);
  assert.match(br.allText(), /in transit — confirm receipt/);
  const kb = lastKb(br);
  const short2 = require(path.join(SRC, 'services/approvalCards')).shortTransferRef(requestId);
  assert.ok(kb.some((b) => b === `📦 Receive · ${short2} · LAG▸KAN · 2B|trf:card:${requestId}`), `Receive button routes to trf:card, got: ${kb}`);

  // The receiver's card carries Received / Reject.
  const bc = createFakeBot();
  await controller.handleCallbackQuery(bc, cb(`trf:card:${requestId}`, 'musa'));
  assert.match(bc.allText(), /incoming/i);
  const kb2 = lastKb(bc);
  assert.ok(kb2.some((b) => b.includes(`trf:rcv:${requestId}`)), 'Received offered');
});

test('trf:card refuses a user who is not the assigned actor', async () => {
  const { requestId } = await runWizard();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:card:${requestId}`, '4242'));
  assert.ok(!/please dispatch/i.test(bot.allText()), 'no action card leaked');
  const alerted = bot.callsTo('answerCallbackQuery').some((c) => c.args.opts && c.args.opts.show_alert);
  assert.ok(alerted, 'stranger gets an alert instead');
});

test('trf:card on a settled transfer shows its state, no action buttons', async () => {
  const { requestId } = await runWizard();
  await dispatchAll(requestId);
  const br = createFakeBot();
  await controller.handleCallbackQuery(br, cb(`trf:rcv:${requestId}`, 'musa'));
  // TRF-6: the receipt applies only when the mandatory photo lands.
  await controller.handleFileMessage(br, {
    chat: { id: 'musa' }, from: { id: 'musa', first_name: 'Musa' }, photo: [{ file_id: 'F2' }],
  });
  sessionStore.clear('musa');

  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:card:${requestId}`, 'musa'));
  assert.match(bot.allText(), /received/i);
  const kb = lastKb(bot);
  assert.ok(!kb.some((b) => b.includes('trf:rcv:') || b.includes('trf:acc:')), 'no stale action buttons');
});

test('TRF-20 (5/8): the legacy tiles are GONE from the registry, not merely hidden', () => {
  assert.equal(activityRegistry.getActivity('transfer_package'), null);
  assert.equal(activityRegistry.getActivity('transfer_than'), null);
  const grouped = activityRegistry.groupByHub(activityRegistry.getAll());
  const surfaced = grouped.hubs.flatMap((h) => h.activities.map((a) => a.code));
  assert.ok(!surfaced.includes('transfer_package'), 'tile no longer surfaces');
  assert.ok(!surfaced.includes('transfer_than'), 'tile no longer surfaces');
  assert.ok(surfaced.includes('transfer_stock'), 'staged flow still surfaces');
});

test('TRF-20 (5/8): a stale act:transfer_package / act:transfer_than button opens nothing — no picker, no crash', async () => {
  seedInventory();
  armQueue();
  for (const code of ['act:transfer_package', 'act:transfer_than']) {
    sessionStore.clear('777');
    const bot = createFakeBot();
    await controller.handleCallbackQuery(bot, cb(code, 777));
    assert.ok(!/Select the Bale/.test(bot.allText()), 'the legacy picker no longer exists');
    assert.match(bot.allText(), /Feature coming soon/, `${code} falls to the generic unknown-tile reply`);
    assert.equal(sessionStore.get('777'), null, 'no legacy session was opened');
  }
});

test('typed transfer commands redirect instead of moving stock', async () => {
  seedInventory();
  armQueue();
  const restore = installFakeIntent(() => ({
    action: 'transfer_package', packageNo: '5801', warehouse: 'Kano', confidence: 0.95,
  }));
  try {
    sessionStore.clear('777');
    const bot = createFakeBot();
    await controller.handleMessage(bot, { chat: { id: 777 }, from: { id: 777 }, text: 'Transfer Bale 5801 to Kano' });
    assert.match(bot.allText(), /Transfer Stock/);
    assert.ok(!/Transferred/.test(bot.allText()), 'nothing was moved');
  } finally {
    restore();
    installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
  }
});
