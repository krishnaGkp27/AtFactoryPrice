'use strict';

/**
 * AUD-D2 (owner, 05-Dec-2026) — the audit report unit and its two-admin
 * switch, through the REAL controller and the REAL approval pipeline on
 * fake sheets.
 *
 * "When, in the case of stores present in Lagos … the audit delta … must be
 * counted in bales … Make a thumb rule which will only get toggled for any
 * store by two admin approvals." On the layout shown: "Go with all your
 * recommendations".
 *
 *   · the admins' row on a store's audit screen, and the unit card;
 *   · ✅ Ask raises ONE request and writes no setting;
 *   · the admin who asked cannot approve it; a different admin can;
 *   · the approval writes the store's own Settings row and nothing else,
 *     and every admin is told;
 *   · the audit delta card then arrives in the new unit, and only that
 *     changes.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242';
process.env.WAREHOUSE_AUDIT_ENABLED = 'true';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb, lastKb } = require('../helpers/charFixture');

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const invRow = (pkg, design, than, wh) => {
  const r = new Array(23).fill('');
  r[0] = pkg; r[3] = design; r[4] = '1'; r[5] = String(than); r[6] = '30';
  r[7] = 'available'; r[8] = wh;
  return r;
};
const bale = (pkg, design, thans, wh) => Array.from({ length: thans }, (_, i) => invRow(pkg, design, i + 1, wh));

// IDUMOTA (Lagos): 7001 = two sealed bales of 5 thans; 7002 = one sealed
// bale of 5. Kano office: 7001 = one sealed bale of 5.
const seed = () => ({
  Inventory: [
    INV_HEADER,
    ...bale('601', '7001', 5, 'IDUMOTA'), ...bale('602', '7001', 5, 'IDUMOTA'),
    ...bale('603', '7002', 5, 'IDUMOTA'),
    ...bale('701', '7001', 5, 'Kano office'),
  ],
  Settings: [['Key', 'Value', 'UpdatedAt']],
  StockTakes: [[
    'stocktake_id', 'location', 'warehouse', 'design',
    'sheet_bales', 'sheet_bundles', 'sheet_yards', 'result', 'auditor',
    'audited_at', 'counted_bales', 'counted_bundles', 'note',
  ]],
  AuditLog: [['timestamp', 'action', 'details', 'user']],
  Users: [['user_id', 'name', 'role', 'branch', 'access_level', 'status'],
    ['777', 'Krishna', 'admin', '', '', 'active'], ['888', 'Musa', 'admin', '', '', 'active'],
    ['999', 'Office', 'admin', '', '', 'active'], ['4242', 'Abdul', 'employee', '', '', 'active']],
});

const sheets = createFakeSheets(seed());
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const config = require(path.join(SRC, 'config'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const auditUnit = require(path.join(SRC, 'services/auditUnit'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const auth = require(path.join(SRC, 'middlewares/auth'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const inboxFlow = require(path.join(SRC, 'flows/approvalsInboxFlow'));
const risk = require(path.join(SRC, 'risk/evaluate'));

const KRISHNA = '777';
const MUSA = '888';
const OFFICE = '999';
const ABDUL = '4242';

/** Everything the bot said to one chat, newest last. */
function said(bot, uid) {
  return bot.calls
    .filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === String(uid))
      || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === String(uid)))
    .map((c) => ({ text: String(c.args.text || ''), kb: ((c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard) || []).flat() }));
}
const last = (bot, uid) => said(bot, uid).pop() || { text: '', kb: [] };
const toasts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '');

/** The callback of an Ask button drawn for `store`: it names the unit and the store. */
const ASK = (unit, store) => `wai:auask:${unit}:${auditUnit.storeTag(store)}`;

/** Settings rows that are a store's audit unit: [[key, value], …]. */
function unitRows() {
  return (sheets._store.get('Settings') || []).slice(1)
    .filter((r) => /^audit_unit\./i.test(String(r[0] || '')))
    .map((r) => [String(r[0]), String(r[1]).replace(/^'/, '')]);
}
const settingsSheet = () => JSON.stringify(sheets._store.get('Settings'));
const pendingUnitRequests = async () => (await approvalQueueRepository.getAllPending())
  .filter((r) => r.actionJSON && r.actionJSON.action === 'set_audit_unit');

/** Open 🔍 Warehouse Audit and walk to one store's checklist. */
async function openStore(bot, uid, city, store) {
  sessionStore.clear(uid);
  await controller.handleCallbackQuery(bot, cb('act:warehouse_audit', uid));
  const loc = lastKb(bot).find((b) => /^wai:loc:/.test(b.callback_data || '') && b.text.includes(city));
  if (loc) await controller.handleCallbackQuery(bot, cb(loc.callback_data, uid));
  const wh = lastKb(bot).find((b) => /^wai:wh:/.test(b.callback_data || '') && b.text === `🏬 ${store}`);
  if (wh) await controller.handleCallbackQuery(bot, cb(wh.callback_data, uid));
  return last(bot, uid);
}

/** The admins' audit delta card for one AUDIT batch sent by Abdul. */
async function deltaCard(store, lines) {
  const bot = createFakeBot();
  sessionStore.clear(ABDUL);
  await controller.handleMessage(bot, { from: { id: ABDUL }, chat: { id: ABDUL }, text: `AUDIT ${store}\n${lines}` });
  const card = bot.calls.find((c) => c.method === 'sendMessage' && String(c.args.chatId) === KRISHNA && /Audit delta/.test(c.args.text));
  assert.ok(card, `the admins get the delta card for ${store}`);
  const auditor = said(bot, ABDUL).map((m) => m.text).join('\n');
  return { text: card.args.text, chip: card.args.opts.reply_markup.inline_keyboard[0][0].text, auditor };
}

test('the new request type is in the policy: always approval, two admins, tap-only', () => {
  assert.ok(risk.ALWAYS_APPROVAL_ACTIONS.includes('set_audit_unit'));
  assert.ok(risk.DUAL_ADMIN_ACTIONS.includes('set_audit_unit'));
  assert.equal(risk.needsTwoAdmins({ action: 'set_audit_unit' }), true);
  // An admin's own request: one OTHER admin (the requester is the first of the two).
  assert.equal(risk.requiredAdminApprovals({ action: 'set_audit_unit', requesterIsAdmin: true, adminCount: 2 }), 1);
  assert.equal(risk.requiredAdminApprovals({ action: 'set_audit_unit', requesterIsAdmin: false, adminCount: 3 }), 2);
  const enumSrc = require('fs').readFileSync(path.join(SRC, 'ai/intentParser.js'), 'utf8');
  assert.ok(!enumSrc.includes('set_audit_unit'), 'never reachable from a typed sentence');
  assert.equal(inboxFlow._internals.categoryOf({ actionJSON: { action: 'set_audit_unit' } }), 'warehouse');
  // The request type itself: one open request per store at the approval gate too, whoever asks.
  const registry = require(path.join(SRC, 'services/approvalRegistry'));
  const entry = registry.entryFor('set_audit_unit');
  assert.deepEqual([entry.twin.policy, entry.twin.scope, entry.twin.anyRequester], ['refuse', 'open', true]);
  assert.equal(registry.twinKeyOf({ action: 'set_audit_unit', warehouse: ' Kano  Office ' }), 'store:kano office');
  assert.equal(registry.describe({ action: 'set_audit_unit', warehouse: 'IDUMOTA', unit: 'thans', unit_before: 'bales' }), '📐 Audit report unit · IDUMOTA: bales → thans');
});

test('the rule with no setting: IDUMOTA arrives in bales, Kano office in thans', async () => {
  const lagos = await deltaCard('IDUMOTA', '7001 = 1\n7002 = 1');
  assert.match(lagos.text, /Counted vs book · sealed bales \+ loose thans, as counted/);
  assert.match(lagos.text, /7001 · 📉 1B short\n {3}book 2B → counted 1B · recount asked/);
  assert.match(lagos.text, /Store: 📉 1B short\n\n✅ 1 matched the book exactly/);
  assert.equal(lagos.chip, '🔁 Show both');
  const kano = await deltaCard('Kano office', '7001 = 0+4');
  assert.match(kano.text, /Counted vs book · in thans/);
  assert.match(kano.text, /7001 · 📉 1t short\n {3}book 5t → counted 4t\n {3}1 bale opened \(5t\) · 4t found · recount asked/);
  assert.equal(kano.chip, '🔁 Show in bales');
});

test('the store screen: admins get the row, an employee does not; the card says what is, why, and what can be asked', async () => {
  const bot = createFakeBot();
  const list = await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
  const row = list.kb.find((b) => b.callback_data === 'wai:au');
  assert.ok(row, `the admins' row is on the store screen: ${list.kb.map((b) => b.text).join(' | ')}`);
  assert.equal(row.text, '📐 Audit report: in bales');

  const botE = createFakeBot();
  const listE = await openStore(botE, ABDUL, 'Lagos', 'IDUMOTA');
  assert.ok(listE.kb.length > 0, 'the employee sees the store screen');
  assert.ok(!listE.kb.some((b) => /Audit report/.test(b.text) || b.callback_data === 'wai:au'), 'no such row for an employee');
  // A forged tap from an employee opens nothing and asks nothing.
  const before = said(botE, ABDUL).length;
  await controller.handleCallbackQuery(botE, cb('wai:au', ABDUL));
  await controller.handleCallbackQuery(botE, cb(ASK('t', 'IDUMOTA'), ABDUL));
  assert.equal(said(botE, ABDUL).length, before, 'nothing is drawn for an employee');
  assert.deepEqual(await pendingUnitRequests(), []);

  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  const card = last(bot, KRISHNA);
  assert.equal(card.text, [
    '📐 IDUMOTA · audit report',
    'Now: BALES (the Lagos rule)',
    'Change to: THANS',
    'Only the audit report changes.',
    'Two admins: you ask, another admin approves.',
  ].join('\n'));
  assert.deepEqual(card.kb.map((b) => [b.text, b.callback_data]), [['✅ Ask to change to thans', ASK('t', 'IDUMOTA')], ['⬅ Back', 'wai:back']]);
  // ⬅ Back returns to the store screen.
  await controller.handleCallbackQuery(bot, cb('wai:back', KRISHNA));
  assert.ok(last(bot, KRISHNA).kb.some((b) => b.callback_data === 'wai:au'));

  // Kano office, by its own rule.
  const botK = createFakeBot();
  const listK = await openStore(botK, KRISHNA, 'Kano', 'Kano office');
  assert.equal(listK.kb.find((b) => b.callback_data === 'wai:au').text, '📐 Audit report: in thans');
  await controller.handleCallbackQuery(botK, cb('wai:au', KRISHNA));
  assert.match(last(botK, KRISHNA).text, /^📐 Kano office · audit report\nNow: THANS \(the Kano rule\)\nChange to: BALES\n/);
  sessionStore.clear(KRISHNA);
});

let requestId = '';

test('✅ Ask raises ONE request for the other admins and writes no setting', async () => {
  const bot = createFakeBot();
  adminNotice.bind(bot);
  await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  const settingsBefore = settingsSheet();
  await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), KRISHNA));

  const open = await pendingUnitRequests();
  assert.equal(open.length, 1);
  requestId = open[0].requestId;
  assert.equal(String(open[0].user), KRISHNA);
  const aj = open[0].actionJSON;
  assert.deepEqual([aj.action, aj.warehouse, aj.unit, aj.unit_before, aj.city, aj.requester_name],
    ['set_audit_unit', 'IDUMOTA', 'thans', 'bales', 'Lagos', 'Krishna']);
  assert.equal(settingsSheet(), settingsBefore, 'asking writes nothing to Settings');
  assert.deepEqual(unitRows(), []);

  const ref = approvalCards.shortRequestRef(requestId);
  // Every OTHER admin gets the card; the admin who asked does not.
  for (const id of [MUSA, OFFICE]) {
    const m = bot.calls.find((c) => c.method === 'sendMessage' && String(c.args.chatId) === id && /Approval required/.test(c.args.text));
    assert.ok(m, `${id} is sent the request`);
    const plain = m.args.text.replace(/\\/g, '');
    assert.equal(plain, `🔔 *Approval required* · ${ref}\nFrom: Krishna\n\n📐 Audit report unit\nIDUMOTA: bales → thans`);
    assert.deepEqual(m.args.opts.reply_markup.inline_keyboard[0].map((b) => b.callback_data), [`approve:${requestId}`, `reject:${requestId}`]);
  }
  assert.ok(!bot.calls.some((c) => c.method === 'sendMessage' && String(c.args.chatId) === KRISHNA && /Approval required/.test(c.args.text)));

  // The asker's card: what waits, and that nothing has changed.
  const card = last(bot, KRISHNA);
  assert.equal(card.text, [
    '📐 IDUMOTA · audit report',
    'Now: BALES (the Lagos rule)',
    `⏳ A change to THANS is waiting for another admin · ${ref} · asked by you`,
    'Nothing changes until another admin approves it.',
    '',
    `✅ Asked · ${ref}. Sent to 2 admins for approval.`,
  ].join('\n'));
  assert.ok(card.kb.some((b) => b.callback_data === `apg:nudge:${requestId}`), 'the asker may remind the approvers');
  assert.ok(!card.kb.some((b) => /^wai:auask/.test(b.callback_data || '')), 'no second Ask while one waits');

  // The same card rebuilt for 🛂 Approvals and the reminder.
  assert.equal(await approvalCards.buildCardFromActionJSON(aj), '📐 Audit report unit\nIDUMOTA: bales → thans');
  // A waiting request changes nothing: the report still arrives in bales.
  assert.match((await deltaCard('IDUMOTA', '7001 = 1')).text, /sealed bales \+ loose thans, as counted/);
});

test('one request per store: a second ask, by anyone, raises nothing and is shown the one that waits', async () => {
  const bot = createFakeBot();
  // The asker again (an old button).
  await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), KRISHNA));
  // Another admin, from their own audit screen.
  await openStore(bot, MUSA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot, cb('wai:au', MUSA));
  const card = last(bot, MUSA);
  assert.match(card.text, /⏳ A change to THANS is waiting for another admin · R-[A-Z0-9]{4} · asked by Krishna\nApprove or reject it in 🛂 Approvals\./);
  assert.ok(!card.kb.some((b) => /^wai:auask/.test(b.callback_data || '')));
  await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), MUSA));
  assert.equal((await pendingUnitRequests()).length, 1, 'still one request');
  // Another store is not held up by it.
  await openStore(bot, MUSA, 'Kano', 'Kano office');
  await controller.handleCallbackQuery(bot, cb('wai:au', MUSA));
  assert.ok(last(bot, MUSA).kb.some((b) => b.callback_data === ASK('b', 'Kano office')), 'Kano office can still be asked');
  sessionStore.clear(MUSA);
});

test('🛂 Approvals lists it under Warehouse & labels with the same two lines', async () => {
  const bot = createFakeBot();
  sessionStore.clear(MUSA);
  await inboxFlow.start(bot, MUSA, MUSA, null);
  const cat = lastKb(bot).find((b) => b.callback_data === 'abx:cat:warehouse');
  assert.ok(cat, `the group is listed: ${lastKb(bot).map((b) => b.text).join(' | ')}`);
  assert.match(cat.text, /^🏭 Warehouse & labels — 1 ⚠️/);
  await inboxFlow.handleCallback(bot, cb('abx:cat:warehouse', MUSA));
  const item = lastKb(bot).find((b) => /^abx:i:/.test(b.callback_data || ''));
  assert.ok(item, 'the request is in the list');
  await inboxFlow.handleCallback(bot, cb(item.callback_data, MUSA));
  const card = last(bot, MUSA);
  assert.match(card.text.replace(/\\/g, ''), /📐 Audit report unit\nIDUMOTA: bales → thans/);
  assert.match(card.text, /Requested by Krishna/);
  assert.ok(card.kb.some((b) => b.callback_data === `abx:ok:${requestId}`), 'the admin can approve from here');
  sessionStore.clear(MUSA);
});

test('the admin who asked cannot approve it; nothing is written', async () => {
  const bot = createFakeBot();
  const before = settingsSheet();
  await controller.handleCallbackQuery(bot, cb(`approve:${requestId}`, KRISHNA, 41));
  assert.ok(toasts(bot).some((t) => /cannot approve your own request/.test(t)), toasts(bot).join(' | '));
  assert.equal(settingsSheet(), before);
  assert.equal((await pendingUnitRequests()).length, 1, 'the request still waits');
});

test('a different admin approves: the store\'s own Settings row is written, every admin is told, the report arrives in thans', async () => {
  const bot = createFakeBot();
  adminNotice.bind(bot);
  const inventoryBefore = JSON.stringify(sheets._store.get('Inventory'));
  await controller.handleCallbackQuery(bot, cb(`approve:${requestId}`, MUSA, 42));

  assert.deepEqual(unitRows(), [['AUDIT_UNIT.IDUMOTA', 'thans']], 'exactly one row, for this store');
  assert.equal(JSON.stringify(sheets._store.get('Inventory')), inventoryBefore, 'no stock row is touched');
  assert.deepEqual(await pendingUnitRequests(), [], 'the request is decided');
  const row = await approvalQueueRepository.getByRequestId(requestId);
  assert.equal(row.status, 'approved');

  const ref = approvalCards.shortRequestRef(requestId);
  // The approver's reply and the asker's closing card both say what changed.
  assert.ok(said(bot, MUSA).some((m) => /approved/.test(m.text) && /📐 IDUMOTA: the audit report now arrives in thans\./.test(m.text)),
    said(bot, MUSA).map((m) => m.text).join('\n---\n'));
  assert.ok(said(bot, KRISHNA).some((m) => /📐 IDUMOTA: the audit report now arrives in thans\./.test(m.text)),
    said(bot, KRISHNA).map((m) => m.text).join('\n---\n'));
  // Every other admin is told who the two were.
  const notice = said(bot, OFFICE).find((m) => /Audit report unit changed/.test(m.text));
  assert.ok(notice, 'the third admin is told');
  assert.equal(notice.text, `📐 Audit report unit changed · ${ref}\nIDUMOTA: bales → thans\nAsked by Krishna · approved by Musa\nOnly the audit report of this store changes.`);
  for (const signer of [KRISHNA, MUSA]) {
    assert.ok(!said(bot, signer).some((m) => /Audit report unit changed/.test(m.text)), 'the two who signed are told by the approval itself, once');
  }
  assert.ok(!said(bot, ABDUL).length, 'an employee is told nothing');
  const audit = (sheets._store.get('AuditLog') || []).filter((r) => r[1] === 'audit_unit_changed');
  assert.equal(audit.length, 1);
  assert.match(String(audit[0][2]), /"store":"IDUMOTA".*"from":"bales".*"to":"thans".*"requestedBy":"777".*"approvedBy":"888"/);

  // The report now arrives in THANS for IDUMOTA; the count and the reply are unchanged.
  const moved = await deltaCard('IDUMOTA', '7002 = 0+4');
  assert.match(moved.text, /Counted vs book · in thans/);
  assert.match(moved.text, /7002 · 📉 1t short\n {3}book 5t → counted 4t\n {3}1 bale opened \(5t\) · 4t found/);
  assert.equal(moved.chip, '🔁 Show in bales');
  assert.ok(!/book|thans view|bales view/i.test(moved.auditor), 'the auditor learns nothing of it');
  // Another store is not moved.
  assert.match((await deltaCard('Kano office', '7001 = 0+3')).text, /Counted vs book · in thans/);

  // The store screen and the card say so.
  const botA = createFakeBot();
  const list = await openStore(botA, KRISHNA, 'Lagos', 'IDUMOTA');
  assert.equal(list.kb.find((b) => b.callback_data === 'wai:au').text, '📐 Audit report: in thans');
  await controller.handleCallbackQuery(botA, cb('wai:au', KRISHNA));
  assert.equal(last(botA, KRISHNA).text, [
    '📐 IDUMOTA · audit report',
    'Now: THANS (set for this store)',
    'Change to: BALES (the Lagos rule)',
    'Only the audit report changes.',
    'Two admins: you ask, another admin approves.',
  ].join('\n'));
  sessionStore.clear(KRISHNA);
});

test('a second tap on a decided request changes nothing', async () => {
  const bot = createFakeBot();
  const before = settingsSheet();
  await controller.handleCallbackQuery(bot, cb(`approve:${requestId}`, OFFICE, 43));
  assert.equal(settingsSheet(), before);
  assert.deepEqual(unitRows(), [['AUDIT_UNIT.IDUMOTA', 'thans']]);
});

test('moved back by two admins: the SAME row is rewritten, never a second one; a card drawn earlier cannot ask the wrong way', async () => {
  const bot = createFakeBot();
  adminNotice.bind(bot);
  // Musa opens the card while IDUMOTA is in thans: its button asks for bales.
  await openStore(bot, MUSA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot, cb('wai:au', MUSA));
  assert.ok(last(bot, MUSA).kb.some((b) => b.callback_data === ASK('b', 'IDUMOTA')));
  // An old "ask for thans" button, now that the store IS in thans: nothing is asked.
  await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), MUSA));
  assert.match(last(bot, MUSA).text, /The audit report of IDUMOTA is already in thans\. Nothing was asked\./);
  assert.deepEqual(await pendingUnitRequests(), []);

  await controller.handleCallbackQuery(bot, cb(ASK('b', 'IDUMOTA'), MUSA));
  const [req] = await pendingUnitRequests();
  assert.deepEqual([req.actionJSON.unit, req.actionJSON.unit_before, String(req.user)], ['bales', 'thans', MUSA]);
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, KRISHNA, 44));
  assert.deepEqual(unitRows(), [['AUDIT_UNIT.IDUMOTA', 'bales']], 'the same row, rewritten');
  assert.match((await deltaCard('IDUMOTA', '7001 = 1')).text, /sealed bales \+ loose thans, as counted/);
  sessionStore.clear(MUSA);
});

test('rejected: nothing changes, and the store can be asked again', async () => {
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Kano', 'Kano office');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  await controller.handleCallbackQuery(bot, cb(ASK('b', 'Kano office'), KRISHNA));
  const [req] = (await pendingUnitRequests()).filter((r) => r.actionJSON.warehouse === 'Kano office');
  assert.ok(req);
  const before = settingsSheet();
  await controller.handleCallbackQuery(bot, cb(`reject:${req.requestId}`, MUSA, 45));
  // The reject path asks for a reason; any typed line closes it.
  if ((await pendingUnitRequests()).length) {
    await controller.handleMessage(bot, { from: { id: MUSA }, chat: { id: MUSA }, text: 'not now' });
  }
  assert.deepEqual(await pendingUnitRequests(), [], 'the request is closed');
  assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'rejected');
  assert.equal(settingsSheet(), before, 'a rejection writes no setting');
  assert.match((await deltaCard('Kano office', '7001 = 0+4')).text, /Counted vs book · in thans/);
  // The store can be asked again.
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  assert.ok(last(bot, KRISHNA).kb.some((b) => b.callback_data === ASK('b', 'Kano office')));
  sessionStore.clear(KRISHNA);
});

test('a row typed by hand in another spelling is the row an approval writes', async () => {
  // The workbook's editor typed the row for Kano office in lower case.
  await sheets.appendRows('Settings', [['audit_unit.kano office', 'thans', '']]);
  settingsRepository.invalidateCache();
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Kano', 'Kano office');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  assert.match(last(bot, KRISHNA).text, /Now: THANS \(set for this store\)\nChange to: BALES\n/);
  await controller.handleCallbackQuery(bot, cb(ASK('b', 'Kano office'), KRISHNA));
  const [req] = (await pendingUnitRequests()).filter((r) => r.actionJSON.warehouse === 'Kano office');
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, OFFICE, 46));
  assert.deepEqual(unitRows().sort(), [['AUDIT_UNIT.IDUMOTA', 'bales'], ['audit_unit.kano office', 'bales']], 'no third row');
  assert.match((await deltaCard('Kano office', '7001 = 0+4')).text, /sealed bales \+ loose thans, as counted/);
  sessionStore.clear(KRISHNA);
});

test('with one admin only there is nobody to approve: nothing can be asked', async () => {
  // The approval handler takes an Approve tap from the Railway ADMIN_IDS
  // only, so "another admin" means another id in that list.
  const saved = config.access.adminIds;
  config.access.adminIds = ['777'];
  try {
    const bot = createFakeBot();
    const waiting = (await pendingUnitRequests()).length;
    await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
    await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
    const card = last(bot, KRISHNA);
    assert.match(card.text, /🔐 Changing it needs two admins, and there is no other admin to approve\./);
    assert.ok(!card.kb.some((b) => /^wai:auask/.test(b.callback_data || '')));
    await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), KRISHNA));
    assert.equal((await pendingUnitRequests()).length, waiting, 'a forged tap raises nothing');
    assert.deepEqual(auditUnit.approversFor(KRISHNA), []);
  } finally {
    config.access.adminIds = saved;
    sessionStore.clear(KRISHNA);
  }
  assert.deepEqual(auditUnit.approversFor(KRISHNA), ['888', '999']);
});

test('the executor stands on its own: one admin alone, a non-admin asker, a sheet that cannot be written', async () => {
  const before = settingsSheet();
  const aj = { action: 'set_audit_unit', warehouse: 'IDUMOTA', unit: 'thans', unit_before: 'bales' };
  // The queue lets a sole admin approve their own request; this setting does not move on one admin's word.
  const own = await auditUnit.applyApproved({ requestId: 'REQ-OWN', aj, requestedBy: KRISHNA, approvedBy: KRISHNA });
  assert.deepEqual([own.ok, /two different admins/.test(own.message), /^Nothing was changed\./.test(own.message)], [false, true, true]);
  const emp = await auditUnit.applyApproved({ requestId: 'REQ-EMP', aj, requestedBy: ABDUL, approvedBy: MUSA });
  assert.deepEqual([emp.ok, /Only an admin can ask/.test(emp.message)], [false, true]);
  const notAdmin = await auditUnit.applyApproved({ requestId: 'REQ-APP', aj, requestedBy: KRISHNA, approvedBy: ABDUL });
  assert.deepEqual([notAdmin.ok, /Only an admin can approve/.test(notAdmin.message)], [false, true]);
  for (const bad of [{ ...aj, unit: 'both' }, { ...aj, warehouse: ' ' }]) {
    const res = await auditUnit.applyApproved({ requestId: 'REQ-BAD', aj: bad, requestedBy: KRISHNA, approvedBy: MUSA });
    assert.equal(res.ok, false);
  }
  assert.equal(settingsSheet(), before, 'none of these wrote anything');

  // A Settings sheet that cannot be written: nothing changes, the request waits.
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), KRISHNA));
  const [req] = (await pendingUnitRequests()).filter((r) => r.actionJSON.warehouse === 'IDUMOTA');
  assert.ok(req);
  const realSet = settingsRepository.set;
  settingsRepository.set = async () => { throw new Error('quota'); };
  try {
    await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 47));
  } finally { settingsRepository.set = realSet; }
  assert.equal(settingsSheet(), before, 'nothing was written');
  assert.equal((await pendingUnitRequests()).filter((r) => r.requestId === req.requestId).length, 1, 'the request still waits');
  // The reply says what is true and where to approve again: the card that was tapped has lost its buttons.
  assert.ok(said(bot, MUSA).some((m) => /The audit report of IDUMOTA has not changed: the Settings sheet could not be written right now \(quota\)\. The request is still waiting\. Approve it again from 🛂 Approvals in a minute\./.test(m.text)),
    said(bot, MUSA).map((m) => m.text).join('\n---\n'));
  assert.ok(!said(bot, MUSA).some((m) => /Tap ✅ Approve again/.test(m.text)));
  // The same request, approved again once the sheet answers: applied once.
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 48));
  assert.deepEqual(unitRows().sort(), [['AUDIT_UNIT.IDUMOTA', 'thans'], ['audit_unit.kano office', 'bales']]);
  sessionStore.clear(KRISHNA);
});

test('two admins asking for one store at the same instant raise ONE request (a store with nothing in the system yet has the row too)', async () => {
  // Clear the board: decide what the earlier tests left waiting.
  for (const r of await pendingUnitRequests()) await approvalQueueRepository.updateStatus(r.requestId, 'rejected', new Date().toISOString(), 'test');
  // MAIN OFFICE is an old-stock store: no Inventory row, so its screen is the
  // "nothing here is in the system yet" one. It is a Lagos store by the rule.
  const STORE = 'MAIN OFFICE';
  const bot = createFakeBot();
  const empty = await openStore(bot, KRISHNA, 'Lagos', STORE);
  assert.match(empty.text, /Nothing here is in the system yet/);
  assert.equal(empty.kb.find((b) => b.callback_data === 'wai:au').text, '📐 Audit report: in bales');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  await openStore(bot, MUSA, 'Lagos', STORE);
  await controller.handleCallbackQuery(bot, cb('wai:au', MUSA));
  assert.deepEqual(await pendingUnitRequests(), []);
  await Promise.all([
    controller.handleCallbackQuery(bot, cb(ASK('t', STORE), KRISHNA)),
    controller.handleCallbackQuery(bot, cb(ASK('t', STORE), MUSA)),
  ]);
  const open = (await pendingUnitRequests()).filter((r) => r.actionJSON.warehouse === STORE);
  assert.equal(open.length, 1, 'one request for the store');
  // The one who came second is shown the first one's request.
  const second = String(open[0].user) === KRISHNA ? MUSA : KRISHNA;
  assert.match(last(bot, second).text, /⏳ A change to THANS is waiting for another admin · R-[A-Z0-9]{4} · asked by (Krishna|Musa)/);
  await approvalQueueRepository.updateStatus(open[0].requestId, 'rejected', new Date().toISOString(), 'test');
  sessionStore.clear(KRISHNA); sessionStore.clear(MUSA);
});

test('a waiting list that cannot be read is not "nothing is waiting": no Ask is offered', async () => {
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
  const real = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => { throw new Error('Sheets down'); };
  try {
    await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  } finally { approvalQueueRepository.getAllPending = real; }
  const card = last(bot, KRISHNA);
  assert.match(card.text, /could not be read right now, so nothing can be asked/);
  assert.ok(!card.kb.some((b) => /^wai:auask/.test(b.callback_data || '')));
  assert.ok(card.kb.some((b) => b.callback_data === 'wai:au' && /Try again/.test(b.text)));
  sessionStore.clear(KRISHNA);
});

/* ── review round 1 (05-Dec-2026) ────────────────────────────────────── */

/** Decide whatever is still waiting, so a test starts from a clean board. */
async function clearBoard() {
  for (const r of await pendingUnitRequests()) await approvalQueueRepository.updateStatus(r.requestId, 'rejected', new Date().toISOString(), 'test');
}

test('a card left on screen from an earlier visit cannot ask for the store the admin is looking at now', async () => {
  await clearBoard();
  const bot = createFakeBot();
  // Krishna opens IDUMOTA's card, then comes back through the tile and opens MAIN OFFICE's.
  await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  const oldAsk = last(bot, KRISHNA).kb.find((b) => /^wai:auask:/.test(b.callback_data || ''));
  assert.ok(oldAsk, 'the IDUMOTA card offers an Ask');
  await openStore(bot, KRISHNA, 'Lagos', 'MAIN OFFICE');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  assert.match(last(bot, KRISHNA).text, /^📐 MAIN OFFICE · audit report/);
  // The old IDUMOTA button is tapped.
  await controller.handleCallbackQuery(bot, cb(oldAsk.callback_data, KRISHNA, 100));
  assert.deepEqual(await pendingUnitRequests(), [], 'nothing is asked, for either store');
  assert.match(last(bot, KRISHNA).text, /That button was for another store\. Nothing was asked\. This card is for MAIN OFFICE\./);
  // A tap with no store on it (a hand-made callback) asks nothing either.
  await controller.handleCallbackQuery(bot, cb('wai:auask:t', KRISHNA));
  await controller.handleCallbackQuery(bot, cb('wai:auask:x:abcdef', KRISHNA));
  assert.deepEqual(await pendingUnitRequests(), []);
  sessionStore.clear(KRISHNA);
});

test('one request per store holds when the gate cannot check: a waiting list that fails at the tap, and the twin valve switched off', async () => {
  await clearBoard();
  const bot = createFakeBot();
  // Musa draws the card first; Krishna then asks.
  await openStore(bot, MUSA, 'Lagos', 'MAIN OFFICE');
  await controller.handleCallbackQuery(bot, cb('wai:au', MUSA));
  await openStore(bot, KRISHNA, 'Lagos', 'MAIN OFFICE');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  await controller.handleCallbackQuery(bot, cb(ASK('t', 'MAIN OFFICE'), KRISHNA));
  assert.equal((await pendingUnitRequests()).length, 1);
  // Musa taps his older Ask while the waiting list cannot be read: nothing is raised.
  const real = approvalQueueRepository.getAllPending;
  let fails = 3;
  approvalQueueRepository.getAllPending = async () => { if (fails > 0) { fails -= 1; throw new Error('Sheets down'); } return real(); };
  try {
    await controller.handleCallbackQuery(bot, cb(ASK('t', 'MAIN OFFICE'), MUSA));
  } finally { approvalQueueRepository.getAllPending = real; }
  assert.equal((await pendingUnitRequests()).length, 1, 'still one request');
  assert.ok(!/✅ Asked/.test(last(bot, MUSA).text), 'Musa is not told he asked');
  // The valve that lets every other door raise a twin is off: this rule holds all the same.
  await settingsRepository.set('APPROVAL_TWIN_GUARD', 0);
  try {
    await controller.handleCallbackQuery(bot, cb(ASK('t', 'MAIN OFFICE'), MUSA));
    assert.equal((await pendingUnitRequests()).length, 1, 'still one request with the valve off');
    assert.match(last(bot, MUSA).text, /⏳ A change to THANS is waiting for another admin · R-[A-Z0-9]{4} · asked by Krishna/);
  } finally { await settingsRepository.set('APPROVAL_TWIN_GUARD', 1); }
  await clearBoard();
  sessionStore.clear(KRISHNA); sessionStore.clear(MUSA);
});

test('a request for the unit the store is already in moves nothing and tells nobody "changed"', async () => {
  await clearBoard();
  const bot = createFakeBot();
  adminNotice.bind(bot);
  // IDUMOTA is in thans (its own row). A request "bales → thans" written straight into the queue
  // stands for one raised before the row was typed by hand.
  assert.deepEqual(unitRows().filter((r) => /idumota/i.test(r[0])), [['AUDIT_UNIT.IDUMOTA', 'thans']]);
  const requestId2 = 'REQ-ALREADY-1';
  await approvalQueueRepository.append({
    requestId: requestId2, user: KRISHNA, status: 'pending', riskReason: '',
    actionJSON: auditUnit.payloadFor({ store: 'IDUMOTA', from: 'bales', to: 'thans', city: 'Lagos', requesterName: 'Krishna' }),
  });
  await controller.handleCallbackQuery(bot, cb(`approve:${requestId2}`, MUSA, 60));
  assert.equal((await approvalQueueRepository.getByRequestId(requestId2)).status, 'approved');
  assert.deepEqual(unitRows().filter((r) => /idumota/i.test(r[0])), [['AUDIT_UNIT.IDUMOTA', 'thans']]);
  assert.ok(said(bot, MUSA).some((m) => /📐 IDUMOTA: the audit report was already in thans\. Nothing changed\./.test(m.text)),
    said(bot, MUSA).map((m) => m.text).join('\n---\n'));
  for (const id of [KRISHNA, MUSA, OFFICE]) {
    assert.ok(!said(bot, id).some((m) => /Audit report unit changed/.test(m.text)), `${id} is not told it changed`);
  }
});

test('the row stays usable while ➕ Add designs waits; typed words on the unit card change nothing and are told so', async () => {
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA');
  await controller.handleCallbackQuery(bot, cb('wai:xd', KRISHNA));
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  assert.match(last(bot, KRISHNA).text, /^📐 IDUMOTA · audit report\nNow: THANS \(set for this store\)/);
  await controller.handleMessage(bot, { from: { id: KRISHNA }, chat: { id: KRISHNA }, text: 'change it please' });
  const reply = said(bot, KRISHNA).pop().text;
  assert.match(reply, /^📐 This card works by its buttons\. Nothing typed here is added or changed\.\n⬅ Back on the card returns to the store\./);
  // The reply names no button that some state of the card does not have (every state has ⬅ Back).
  assert.ok(!/✖ Close|✅ Ask/.test(reply));
  assert.deepEqual(await pendingUnitRequests(), [], 'typed words ask nothing');
  // Design numbers typed for the ➕ prompt that was left open are not added, and the same reply says so.
  await controller.handleMessage(bot, { from: { id: KRISHNA }, chat: { id: KRISHNA }, text: '9037-E\n3001' });
  assert.match(said(bot, KRISHNA).pop().text, /Nothing typed here is added or changed\./);
  assert.deepEqual((sessionStore.get(KRISHNA)._extraDesigns || []), []);
  // ⬅ Back still returns to the store screen.
  await controller.handleCallbackQuery(bot, cb('wai:back', KRISHNA));
  assert.ok(last(bot, KRISHNA).kb.some((b) => b.callback_data === 'wai:au'));
  sessionStore.clear(KRISHNA);
});

test('a Settings sheet that cannot be read: the card does not show the rule as the unit in force, and nothing can be asked', async () => {
  await clearBoard();
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Lagos', 'IDUMOTA'); // IDUMOTA is set to thans
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  const ask = last(bot, KRISHNA).kb.find((b) => /^wai:auask:/.test(b.callback_data || ''));
  assert.equal(ask.callback_data, ASK('b', 'IDUMOTA'));
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  const realRead = sheetsClient.readRange;
  sheetsClient.readRange = async (sheet, ...rest) => { if (sheet === 'Settings') throw new Error('Sheets down'); return realRead(sheet, ...rest); };
  settingsRepository.invalidateCache();
  try {
    await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
    const card = last(bot, KRISHNA);
    assert.match(card.text, /^📐 IDUMOTA · audit report\n⚠️ The settings could not be read right now, so the unit in force is not known and nothing can be asked\./);
    assert.ok(!/Now:/.test(card.text), 'no unit is claimed');
    assert.deepEqual(card.kb.map((b) => b.callback_data), ['wai:au', 'wai:back']);
    // The Ask of the card drawn before the outage asks nothing.
    await controller.handleCallbackQuery(bot, cb(ask.callback_data, KRISHNA));
    assert.deepEqual(await pendingUnitRequests(), []);
    // Nor does an Ask the other way. Read leniently, the Settings would answer the Lagos rule (bales)
    // and "bales → thans" would be raised for a store that IS in thans.
    await controller.handleCallbackQuery(bot, cb(ASK('t', 'IDUMOTA'), KRISHNA));
    assert.deepEqual(await pendingUnitRequests(), [], 'nothing is raised on a unit the bot could not read');
    assert.match(last(bot, KRISHNA).text, /the unit in force is not known and nothing can be asked/);
    // The store screen names no unit either.
    await controller.handleCallbackQuery(bot, cb('wai:back', KRISHNA));
    assert.equal(last(bot, KRISHNA).kb.find((b) => b.callback_data === 'wai:au').text, '📐 Audit report');
    // The delta card itself still goes out, by the rule.
    assert.match((await deltaCard('IDUMOTA', '7001 = 1')).text, /sealed bales \+ loose thans, as counted/);
  } finally {
    sheetsClient.readRange = realRead;
    settingsRepository.invalidateCache();
  }
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  assert.match(last(bot, KRISHNA).text, /Now: THANS \(set for this store\)/, 'back to what the sheet says');
  sessionStore.clear(KRISHNA);
});

test('a Settings read that fails once at the Ask: nothing is asked, and the card says so', async () => {
  await clearBoard();
  const bot = createFakeBot();
  await openStore(bot, KRISHNA, 'Kano', 'Kano office');
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  const ask = last(bot, KRISHNA).kb.find((b) => /^wai:auask:/.test(b.callback_data || ''));
  assert.ok(ask);
  const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
  const realRead = sheetsClient.readRange;
  let fails = 1;
  sheetsClient.readRange = async (sheet, ...rest) => {
    if (sheet === 'Settings' && fails > 0) { fails -= 1; throw new Error('Sheets blip'); }
    return realRead(sheet, ...rest);
  };
  settingsRepository.invalidateCache();
  try {
    await controller.handleCallbackQuery(bot, cb(ask.callback_data, KRISHNA));
  } finally {
    sheetsClient.readRange = realRead;
    settingsRepository.invalidateCache();
  }
  assert.deepEqual(await pendingUnitRequests(), [], 'nothing was asked');
  const card = last(bot, KRISHNA);
  assert.match(card.text, /⚠️ The settings could not be read just now\. Nothing was asked\. Tap again in a minute\./);
  assert.ok(card.kb.some((b) => b.callback_data === ask.callback_data), 'the card is back whole, with its Ask');
  // The next tap goes through.
  await controller.handleCallbackQuery(bot, cb(ask.callback_data, KRISHNA));
  assert.equal((await pendingUnitRequests()).length, 1);
  await clearBoard();
  sessionStore.clear(KRISHNA);
});

/** Krishna asks to move `store` to `unit`; Musa's Approve writes the setting, but the request cannot be marked approved. */
async function writtenButStillOpen(bot, city, store, unit) {
  await openStore(bot, KRISHNA, city, store);
  await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
  await controller.handleCallbackQuery(bot, cb(ASK(unit, store), KRISHNA));
  const [req] = await pendingUnitRequests();
  assert.ok(req);
  await whileStatusFails(new Error('quota'), () => controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 70)));
  assert.equal((await pendingUnitRequests()).length, 1, 'the request is still open');
  return req;
}

/** Run `fn` while the request cannot be marked approved (the last write of an approval). */
async function whileStatusFails(error, fn) {
  const realStatus = approvalQueueRepository.updateStatus;
  approvalQueueRepository.updateStatus = async () => { throw error; };
  try { return await fn(); } finally { approvalQueueRepository.updateStatus = realStatus; }
}
const HINT = 'Wait one minute, then tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.';

/** An admin taps ❌ Reject (and answers a reason prompt, where the path asks for one). */
async function tryReject(bot, requestId, uid, msgId) {
  await controller.handleCallbackQuery(bot, cb(`reject:${requestId}`, uid, msgId));
  if ((await approvalQueueRepository.getByRequestId(requestId)).status === 'pending') {
    await controller.handleMessage(bot, { from: { id: uid }, chat: { id: uid }, text: 'no' });
  }
  return (await approvalQueueRepository.getByRequestId(requestId)).status;
}

const unitLines = (requestId) => (sheets._store.get('AuditLog') || [])
  .filter((r) => r[1] === 'audit_unit_changed' && String(r[2]).includes(requestId)).map((r) => JSON.parse(r[2]));

test('a request whose Approve wrote the setting but could not finish cannot be rejected; another admin closes it, and the admin who wrote it is told', async () => {
  await clearBoard();
  const bot = createFakeBot();
  adminNotice.bind(bot);
  // Kano office is in bales (its row). Krishna asks it back to thans.
  assert.deepEqual(unitRows().filter((r) => /kano/i.test(r[0])), [['audit_unit.kano office', 'bales']]);
  // Musa approves. The setting is written, but the request cannot be marked approved (the last write of an approval).
  const req = await writtenButStillOpen(bot, 'Kano', 'Kano office', 't');
  assert.deepEqual(unitRows().filter((r) => /kano/i.test(r[0])), [['audit_unit.kano office', 'thans']], 'the store has moved');
  assert.equal(said(bot, OFFICE).filter((m) => /Audit report unit changed/.test(m.text)).length, 1, 'the third admin was told by the Approve that wrote it');
  // Musa reads what is true and what to do: applied, the request not marked, a plain Approve finishes it.
  // (Not the sale wording: no "booked", no "Mark as done" button exists for this request.)
  assert.ok(said(bot, MUSA).some((m) => m.text.endsWith(`: Applied. Only the request could not be marked approved (quota). ${HINT}`)),
    said(bot, MUSA).map((m) => m.text).join('\n---\n'));
  // An admin now tries to reject it: refused, the store stays where the approval put it.
  assert.equal(await tryReject(bot, req.requestId, OFFICE, 71), 'pending', 'not rejected');
  assert.ok(said(bot, OFFICE).some((m) => /the audit report of Kano office is already in thans, the unit this request asks for.*Approve it from 🛂 Approvals to close it/.test(m.text)),
    said(bot, OFFICE).map((m) => m.text).join('\n---\n'));
  // The third admin approves instead, twice while the request STILL cannot be marked approved (Sheets refuses
  // the write): he reads the same true line, and Musa is told NOTHING yet, because the request is not closed.
  const rowsBefore = unitRows();
  const closedLine = (uid) => said(bot, uid).filter((m) => /has now closed it/.test(m.text));
  for (const msgId of [72, 73]) {
    await whileStatusFails(Object.assign(new Error('Quota exceeded for quota metric'), { code: 'SHEETS_QUOTA' }),
      () => controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, OFFICE, msgId)));
    assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'pending', 'still open');
    assert.equal(closedLine(MUSA).length, 0, 'nobody is told "closed" while the request is open');
  }
  const refusals = said(bot, OFFICE).filter((m) => m.text.endsWith(`: Applied. Only the request could not be marked approved (Google Sheets is rate-limiting writes). ${HINT}`));
  assert.equal(refusals.length, 2, said(bot, OFFICE).map((m) => m.text).join('\n---\n'));
  for (const uid of [KRISHNA, MUSA, OFFICE]) assert.ok(!said(bot, uid).some((m) => /Mark as done|and booked/.test(m.text)));
  // Then the write goes through: the request closes, and the store's row says what it said.
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, OFFICE, 74));
  assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'approved', 'closed');
  assert.deepEqual(unitRows(), rowsBefore);
  // The change was announced once (by the Approve that wrote it), not again by the one that closed it.
  const notices = said(bot, OFFICE).filter((m) => /Audit report unit changed/.test(m.text));
  assert.equal(notices.length, 1, 'the third admin was told the store moved, once');
  assert.match(notices[0].text, /Kano office: bales → thans\nAsked by Krishna · approved by Musa\n/);
  // Musa, whose Approve saw an error then, learns how it ended: ONE line, sent when the request was closed.
  // Nobody else gets that line.
  const ended = /^📐 Kano office: the audit report now arrives in thans\.\nYou approved R-[A-Z0-9]{4} earlier and it could not be finished then; Office has now closed it\.$/;
  assert.equal(closedLine(MUSA).length, 1, said(bot, MUSA).map((m) => m.text).join('\n---\n'));
  assert.match(closedLine(MUSA)[0].text, ended);
  for (const uid of [KRISHNA, OFFICE, ABDUL]) assert.equal(said(bot, uid).filter((m) => /You approved R-/.test(m.text)).length, 0);
  // One audit line counts as the change; each later Approve's line says it repeats.
  assert.deepEqual(unitLines(req.requestId).map((l) => [l.changed, l.repeat === true, l.approvedBy]),
    [[true, false, MUSA], [true, true, OFFICE], [true, true, OFFICE], [true, true, OFFICE]]);
  sessionStore.clear(KRISHNA);
});

test('no dead end: when the admin who asked has left the admins since, a request already written can still be closed, and closing writes nothing', async () => {
  await clearBoard();
  const bot = createFakeBot();
  adminNotice.bind(bot);
  // Kano office is in thans (its row). Krishna asks it to bales; Musa's Approve writes it but cannot finish.
  assert.deepEqual(unitRows().filter((r) => /kano/i.test(r[0])), [['audit_unit.kano office', 'thans']]);
  const req = await writtenButStillOpen(bot, 'Kano', 'Kano office', 'b');
  assert.deepEqual(unitRows().filter((r) => /kano/i.test(r[0])), [['audit_unit.kano office', 'bales']], 'the store has moved');
  // Krishna leaves the admins: Railway ADMIN_IDS and the Users sheet.
  const savedAdmins = config.access.adminIds;
  const krishnaRow = sheets._store.get('Users').find((r) => String(r[0]) === KRISHNA);
  config.access.adminIds = savedAdmins.filter((id) => String(id) !== KRISHNA);
  krishnaRow[2] = 'employee';
  usersRepository.invalidateCache();
  await auth.invalidate();
  try {
    assert.equal(auth.isAdmin(KRISHNA), false, 'the asker is no longer an admin');
    // It still cannot be rejected (the store is in the unit it asks for)…
    assert.equal(await tryReject(bot, req.requestId, OFFICE, 81), 'pending', 'not rejected');
    // …and it CAN be approved, although the pair is no longer two admins: the earlier Approve was a valid one.
    const before = settingsSheet();
    await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, OFFICE, 82));
    if ((await approvalQueueRepository.getByRequestId(req.requestId)).status === 'pending') {
      // The asker no longer counts as an admin, so the queue asks for two signatures: the other admin gives the second.
      await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 83));
    }
    assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'approved', 'closed');
    assert.equal(settingsSheet(), before, 'closing wrote nothing to Settings');
    assert.equal(said(bot, OFFICE).filter((m) => /Audit report unit changed/.test(m.text)).length, 1, 'announced once, by the Approve that wrote it');
    const lines = unitLines(req.requestId);
    assert.deepEqual(lines.map((l) => [l.changed, l.repeat === true, l.keys.length]), [[true, false, 1], [true, true, 0]]);
  } finally {
    config.access.adminIds = savedAdmins;
    krishnaRow[2] = 'admin';
    usersRepository.invalidateCache();
    await auth.invalidate();
  }
  assert.equal(auth.isAdmin(KRISHNA), true);
  sessionStore.clear(KRISHNA);
});

test('a step an executor leaves for "after the request is closed" runs once the request IS marked approved, never before, and never fails the approval', async () => {
  await clearBoard();
  const bot = createFakeBot();
  adminNotice.bind(bot);
  const realApply = auditUnit.applyApproved;
  const seen = [];
  // The real apply, with a closing step that records the request's status when it runs, and then fails.
  auditUnit.applyApproved = async (args) => {
    const res = await realApply(args);
    if (!res.ok) return res;
    return {
      ...res,
      afterClosed: async () => {
        seen.push((await approvalQueueRepository.getByRequestId(args.requestId)).status);
        throw new Error('boom');
      },
    };
  };
  const ask = async () => {
    await openStore(bot, KRISHNA, 'Kano', 'Kano office');
    await controller.handleCallbackQuery(bot, cb('wai:au', KRISHNA));
    const btn = last(bot, KRISHNA).kb.find((b) => /^wai:auask:/.test(b.callback_data || ''));
    assert.ok(btn, 'the card offers an Ask');
    await controller.handleCallbackQuery(bot, cb(btn.callback_data, KRISHNA));
    const [req] = await pendingUnitRequests();
    assert.ok(req);
    return req;
  };
  try {
    // The request cannot be marked approved: the step does not run (the request is not closed).
    const req = await ask();
    await whileStatusFails(new Error('quota'), () => controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 90)));
    assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'pending');
    assert.deepEqual(seen, []);
    // It can: the step runs once, after the status was written, and its failure fails nothing.
    await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 91));
    assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'approved');
    assert.deepEqual(seen, ['approved']);
    const musa = said(bot, MUSA).map((m) => m.text);
    assert.ok(musa.some((t) => /Changes applied\./.test(t) && /the audit report now arrives in/.test(t)), musa.join('\n---\n'));
    assert.equal(musa.filter((t) => /Error processing/.test(t)).length, 1, 'only the first, real failure was reported');
  } finally {
    auditUnit.applyApproved = realApply;
  }
  sessionStore.clear(KRISHNA);
});

test('two admins whose Approves each ended in an error: when one of them closes the request, the other is told how it ended', async () => {
  await clearBoard();
  const bot = createFakeBot();
  adminNotice.bind(bot);
  const before = unitRows().filter((r) => /kano/i.test(r[0]));
  const to = before.length && before[0][1] === 'thans' ? 'b' : 't';
  const word = to === 't' ? 'thans' : 'bales';
  // Musa's Approve writes the setting; the request cannot be marked approved.
  const req = await writtenButStillOpen(bot, 'Kano', 'Kano office', to);
  // Office's Approve: the same end. He reads the true line and is told to approve again.
  await whileStatusFails(new Error('quota'), () => controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, OFFICE, 95)));
  assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'pending');
  assert.ok(said(bot, OFFICE).some((m) => m.text.endsWith(`: Applied. Only the request could not be marked approved (quota). ${HINT}`)));
  const closedLine = (uid) => said(bot, uid).filter((m) => /has now closed it/.test(m.text));
  assert.deepEqual([closedLine(MUSA).length, closedLine(OFFICE).length], [0, 0], 'nobody is told "closed" while it is open');
  // The request remembers both admins.
  const mark = (await approvalQueueRepository.getByRequestId(req.requestId)).actionJSON.applyTried;
  assert.deepEqual([mark.by, mark.also, mark.told], [MUSA, [OFFICE], true]);
  // Musa approves again and it closes. Office, whose last message was that error, is told how it ended.
  await controller.handleCallbackQuery(bot, cb(`approve:${req.requestId}`, MUSA, 96));
  assert.equal((await approvalQueueRepository.getByRequestId(req.requestId)).status, 'approved');
  assert.equal(closedLine(OFFICE).length, 1, said(bot, OFFICE).map((m) => m.text).join('\n---\n'));
  assert.match(closedLine(OFFICE)[0].text,
    new RegExp(`^📐 Kano office: the audit report now arrives in ${word}\\.\\nYou approved R-[A-Z0-9]{4} earlier and it could not be finished then; Musa has now closed it\\.$`));
  // Musa closed it himself: the approval answers him, and nobody else gets the line.
  for (const uid of [MUSA, KRISHNA, ABDUL]) assert.equal(closedLine(uid).length, 0);
  // The change was announced once, by the first Approve.
  assert.equal(said(bot, OFFICE).filter((m) => /Audit report unit changed/.test(m.text)).length, 1);
  assert.deepEqual(unitLines(req.requestId).map((l) => [l.changed, l.repeat === true, l.approvedBy]),
    [[true, false, MUSA], [true, true, OFFICE], [true, true, MUSA]]);
  sessionStore.clear(KRISHNA);
});
