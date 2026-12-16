'use strict';
/**
 * TRF-25 (owner sign-off 12-Dec-2026) — the customer and the date on every
 * transfer CARD, NOTICE and LIST, driven through the real controller:
 *
 *   R1 the two lines under the route on every card that asks someone to act,
 *      on the transfer's own view and on the status cards a list opens;
 *   R2 one short line under the first line of every notice;
 *   R3 the received notice of a transfer for a customer says nothing is held;
 *   R4 the list's and My Tasks' waiting line gains the tail (never the name);
 *   R6 a load sent short says so to the requester and the admins;
 *   who reads the name (the people on the transfer and the admins), the
 *   requester opening their own transfer at every stage, the receiver's
 *   heads-up at Send and its decline notice, a transfer with NO facts
 *   printing exactly today's text, and a customer name with Markdown
 *   characters going through every builder without breaking a card.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,abdul,musa,x9';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const telegramMarkdown = require('../helpers/telegramMarkdown');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const fakeSheets = createFakeSheets({
  ApprovalQueue: [['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver']],
  Settings: [['key', 'value']],
});
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const transactionsRepository = S('repositories/transactionsRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const telegramFiles = S('utils/telegramFiles');
const driveBackup = S('services/vision/driveBackup');
const transferFlow = S('flows/transferFlow');
const dates = S('utils/dates');
const fmtDate = S('utils/formatDate');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
transactionsRepository.append = async () => {};
telegramFiles.downloadTelegramFile = async () => ({ buffer: Buffer.from('bytes'), mimeType: 'application/pdf', ext: 'pdf' });
driveBackup.archiveFile = async () => ({ drive: { webViewLink: 'https://drive/xyz' }, readableName: 'file.pdf' });
const PEOPLE = [
  { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '4242', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: 'x9', name: 'Chidi', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: '777', name: 'Ajeet', role: 'admin', status: 'active' },
  { user_id: '888', name: 'John', role: 'admin', status: 'active' },
];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;

let seq = 1;
const STORE = [];
const invRow = (pkg, wh = 'Lagos') => { seq += 1; return { rowIndex: seq, baleUid: `U-${pkg}`, packageNo: pkg, design: '9006', shade: '3', warehouse: wh, status: 'available', productType: 'fabric', yards: 100, pricePerYard: 0 }; };
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));
inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((r) => [r.rowIndex, r.baleUid]));
inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
  const uidSet = Array.isArray(opts.uids) && opts.uids.length ? new Set(opts.uids.map(String)) : null;
  const set = new Set((pkgs || []).map(String));
  const rows = STORE.filter((r) => r.status === from && (uidSet ? uidSet.has(r.baleUid) : set.has(r.packageNo)));
  rows.forEach((r) => { r.status = to; if (wh != null) r.warehouse = wh; });
  return rows.map((r) => ({ ...r }));
};

// The Customers sheet the wizard's "Who is it for?" screen reads.
const customersRepository = S('repositories/customersRepository');
const CUSTOMERS = [];
customersRepository.getAll = async () => CUSTOMERS.map((c) => ({ ...c }));

const DUE = dates.lagosDayPlus(3);
const DUE_LONG = fmtDate(DUE); // 14-Dec-2026
const DUE_SHORT = DUE_LONG.slice(0, 6); // 14-Dec
const CUSTOMER = { purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: DUE };
const STOCK = { purpose: { code: 'stock' } };
const TO_NAME = { purpose: { code: 'customer' }, expectedOn: DUE };

const kbOf = (call) => (((call.args.opts || {}).reply_markup || {}).inline_keyboard || []).flat().map((b) => b.text);
const cbsOf = (call) => (((call.args.opts || {}).reply_markup || {}).inline_keyboard || []).flat().map((b) => b.callback_data);
const sentTo = (bot, id) => bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === String(id));
const editsOf = (bot) => bot.callsTo('editMessageText');

/**
 * Legacy Markdown, read the way Telegram reads it (test/helpers/telegramMarkdown):
 * a card that fails here is a card Telegram refuses, and the person never
 * gets it. Returns the text as the person would SEE it.
 */
function assertMarkdownOk(text, what) {
  const r = telegramMarkdown.check(text);
  assert.ok(r.ok, `${what}: Telegram would refuse it (${r.why})\n${text}`);
  assert.ok([...r.text].length <= 4096, `${what}: longer than one Telegram message`);
  return r.text;
}

/**
 * Raise Lagos → Kano office, n bales, as `uid`, through the REAL wizard:
 * the goods, the people, then what the transfer is for (`facts`), for whom
 * and by when. `{}` raises it on the tile as it was before TRF-25 (the
 * switch off), which is how a row with no purpose comes about.
 * @returns {{requestId:string, bot:object}}
 */
async function raise(uid = '4242', n = 3, facts = CUSTOMER) {
  for (const id of ['777', '888', 'abdul', 'musa', '4242', 'x9']) sessionStore.clear(id);
  // Every test starts from an empty queue: an open twin would refuse the Send.
  fakeSheets._store.set('ApprovalQueue', [['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver']]);
  STORE.length = 0;
  for (let i = 1; i <= n; i += 1) STORE.push(invRow(`80${i}`));
  STORE.push(invRow('700', 'Kano office'));
  CUSTOMERS.length = 0;
  if (facts.customerId) CUSTOMERS.push({ customer_id: facts.customerId, name: facts.customer, status: 'Active', stores: [], first_sale_at: '2026-01-05' });
  const code = facts.purpose && facts.purpose.code;
  transferFlow._internals.purposeSteps.force(code ? true : false);
  const bot = createFakeBot();
  const tap = (data) => controller.handleCallbackQuery(bot, cb(data, uid));
  try {
    await tap('act:transfer_stock');
    await tap('trf:wh:1');
    await tap('trf:dg:0');
    await tap('trf:sh:0');
    await tap(`trf:qty:${n}`);
    await tap('trf:dest:0');
    const pick = (re) => {
      for (const c of [...bot.calls].reverse()) {
        const kb = (((c.args || {}).opts || {}).reply_markup || {}).inline_keyboard;
        if (!kb) continue;
        const b = kb.flat().find((x) => re.test(x.text));
        if (b) return b.callback_data;
        return null;
      }
      return null;
    };
    let p = pick(/Abdul/);
    if (p) await tap(p);
    p = pick(/Musa/);
    if (p) await tap(p);
    if (code === 'stock') {
      await tap('trf:u:stock');
      if (facts.expectedOn) { await tap('trf:u:dt'); await tap(`trf:u:dd:${facts.expectedOn}`); }
    } else if (code === 'customer') {
      await tap(facts.customerId ? 'trf:u:c:0' : 'trf:u:later');
      await tap(`trf:u:dd:${facts.expectedOn}`);
    }
    await tap('trf:send');
  } finally {
    transferFlow._internals.purposeSteps.force(null);
  }
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock').pop();
  assert.ok(row, 'the transfer was raised');
  assert.equal(row.actionJSON.dispatcher, 'abdul');
  assert.equal(row.actionJSON.receiver, 'musa');
  // The row carries exactly what the wizard was told, and nothing else.
  assert.deepEqual(S('services/transferPurpose').fieldsFrom(row.actionJSON), S('services/transferPurpose').fieldsFrom(facts));
  return { requestId: row.requestId, bot };
}

/** Abdul ticks `picks` bales and sends the load photo: the dispatch waits for an admin. */
async function logDispatch(requestId, picks) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:acc:${requestId}`, 'abdul'));
  for (let i = 0; i < picks; i += 1) await controller.handleCallbackQuery(bot, cb(`trf:bl:t:${i}`, 'abdul'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:nx', 'abdul'));
  await controller.handleCallbackQuery(bot, cb('trf:bl:go', 'abdul'));
  await controller.handleFileMessage(bot, { chat: { id: 'abdul' }, from: { id: 'abdul', first_name: 'Abdul' }, photo: [{ file_id: 'LOAD' }] });
  return bot;
}
async function approveDispatch(requestId) {
  const r = await approvalQueueRepository.getByRequestId(requestId);
  const tok = (Date.parse(((r.actionJSON || {}).pendingDispatch || {}).submittedAt || '') || 0).toString(36);
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:adok:${requestId}:${tok}`, 777));
  return bot;
}
async function reportAll(requestId) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:rcv:${requestId}`, 'musa', 50));
  await controller.handleFileMessage(bot, { chat: { id: 'musa' }, from: { id: 'musa', first_name: 'Musa' }, document: { file_id: 'RCPT', mime_type: 'application/pdf', file_name: 'r.pdf' } });
  return bot;
}
async function confirmReceipt(requestId, n = 1) {
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:rcyes:${requestId}:${n}`, 888, 60));
  return bot;
}

const LINES2 = (txt) => txt.split('\n');

test('Send: the dispatcher\'s card carries the two lines under the route; the admins\' notice the one short line', async () => {
  const { requestId, bot } = await raise();
  const card = sentTo(bot, 'abdul').find((c) => /please dispatch/.test(c.args.text));
  assert.ok(card, 'the dispatcher got the card');
  const ls = LINES2(card.args.text);
  const route = ls.findIndex((l) => /^\*Lagos\* → \*Kano office\* · 3 bale\(s\)$/.test(l));
  assert.ok(route > 0);
  assert.equal(ls[route + 1], '👤 For customer *Sample Buyer Ltd*');
  assert.equal(ls[route + 2], `📅 Needed by *${DUE_LONG}* · in 3d`);
  assert.match(ls[route + 3], /^🧣 \*9006\*|^🧵 \*9006\*/);
  assertMarkdownOk(card.args.text, 'dispatcher card');
  for (const a of ['777', '888']) {
    const n = sentTo(bot, a).find((c) => /requested ⏳/.test(c.args.text));
    assert.ok(n, `${a} got the notice`);
    const nl = LINES2(n.args.text);
    assert.match(nl[0], /^🚚 \*.+\* requested ⏳ — awaiting dispatch — 3 bale\(s\) · Lagos → Kano office$/);
    assert.equal(nl[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · in 3d`);
    assert.match(nl[2], /^⏳ \*With Abdul to dispatch\* · raised by Amina · today$/);
    assert.equal(nl.length, 3);
    assert.deepEqual(kbOf(n), ['🔍 View details']);
  }
  // nobody on the transfer is an admin-only reader: the requester is not told twice
  assert.ok(!sentTo(bot, '4242').some((c) => /requested ⏳/.test(c.args.text)));
  assert.ok(requestId);
});

test('the receiver\'s heads-up at Send: only for a customer, not to the requester, the actor or an admin', async () => {
  const { requestId } = await raise();
  const row = await approvalQueueRepository.getByRequestId(requestId);
  const bot = createFakeBot();
  await transferFlow._internals.sendReceiverHeadsUp(bot, row, '4242');
  const hu = sentTo(bot, 'musa');
  assert.equal(hu.length, 1, 'the receiver is told once');
  const t = LINES2(hu[0].args.text);
  assert.match(t[0], /^🚚 \*.+\* is coming to \*Kano office\* — 3 bale\(s\) from Lagos$/);
  assert.equal(t[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · in 3d`);
  assert.match(t[2], /^⏳ \*With Abdul to dispatch\* · raised by Amina · today$/);
  assert.equal(t[3], '');
  assert.equal(t[4], '_Nothing to do yet. Your card with ✅ Received comes when the goods are on the road._');
  assert.deepEqual(kbOf(hu[0]), ['🔍 View details']);
  assertMarkdownOk(hu[0].args.text, 'heads-up');
  // the receiver is the actor → nothing
  const b2 = createFakeBot();
  await transferFlow._internals.sendReceiverHeadsUp(b2, row, 'musa');
  assert.equal(b2.callsTo('sendMessage').length, 0);
  // store stock → nothing
  const { requestId: r2 } = await raise('4242', 3, { ...STOCK, expectedOn: DUE });
  const b3 = createFakeBot();
  await transferFlow._internals.sendReceiverHeadsUp(b3, await approvalQueueRepository.getByRequestId(r2), '4242');
  assert.equal(b3.callsTo('sendMessage').length, 0, 'store stock: no heads-up');
  // the receiver raised it → nothing
  const b4 = createFakeBot();
  await transferFlow._internals.sendReceiverHeadsUp(b4, { ...row, user: 'musa' }, 'musa');
  assert.equal(b4.callsTo('sendMessage').length, 0);
  // a transfer raised before TRF-25 → nothing
  const b5 = createFakeBot();
  const old = { ...row, actionJSON: { ...row.actionJSON } };
  for (const k of ['purpose', 'customer', 'customerId', 'expectedOn']) delete old.actionJSON[k];
  await transferFlow._internals.sendReceiverHeadsUp(b5, old, '4242');
  assert.equal(b5.callsTo('sendMessage').length, 0);
});

test('a decline before dispatch: the requester, the admins and the receiver who got the heads-up are told, with the short line', async () => {
  const { requestId } = await raise();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb(`trf:dec:${requestId}`, 'abdul', 70));
  for (const who of ['4242', '777', '888', 'musa']) {
    const n = sentTo(bot, who).find((c) => /declined ❌/.test(c.args.text));
    assert.ok(n, `${who} told of the decline`);
    const l = LINES2(n.args.text);
    assert.equal(l[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT}`, 'a closed transfer has no words after the date');
    assert.match(l[2], /^❌ \*Closed by Abdul\*/);
    assert.ok(!/Nothing is held/.test(n.args.text), 'a decline has no held sentence');
    assert.deepEqual(kbOf(n), ['🔍 View details']);
  }
  // the dispatcher's own sealed card is unchanged (R5)
  const seal = editsOf(bot).find((c) => /declined\* — nothing was moved/.test(c.args.text));
  assert.ok(seal && !/👤|Needed by/.test(seal.args.text), 'the actor\'s own sealed card stays as today');
  // store stock: the receiver had no heads-up, so no decline notice either
  const { requestId: r2 } = await raise('4242', 3, STOCK);
  const b2 = createFakeBot();
  await controller.handleCallbackQuery(b2, cb(`trf:dec:${r2}`, 'abdul', 70));
  assert.equal(sentTo(b2, 'musa').length, 0);
  assert.equal(LINES2(sentTo(b2, '4242')[0].args.text)[1], '🏬 Stock for the store');
});

test('a short dispatch: the approval card says so under the two lines; the requester\'s and admins\' notices carry the short line and the short-load line; the receiver\'s card the two lines', async () => {
  const { requestId } = await raise('4242', 3);
  const lb = await logDispatch(requestId, 2);
  for (const a of ['777', '888']) {
    const card = sentTo(lb, a).find((c) => /awaiting your approval/.test(c.args.text));
    assert.ok(card, `${a} got the approval card`);
    const l = LINES2(card.args.text);
    const where = l.indexOf('_Lagos → Kano office_');
    assert.ok(where > 0);
    assert.equal(l[where + 1], '👤 For customer *Sample Buyer Ltd*');
    assert.equal(l[where + 2], `📅 Needed by *${DUE_LONG}* · in 3d`);
    assert.equal(l[where + 3], '⚠️ 2 of 3 bales logged · 1 short');
    assertMarkdownOk(card.args.text, 'approval card');
  }
  const ab = await approveDispatch(requestId);
  for (const who of ['4242', '888']) {
    const n = sentTo(ab, who).find((c) => /approved & dispatched/.test(c.args.text));
    assert.ok(n, `${who} told`);
    const l = LINES2(n.args.text);
    assert.equal(l[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · in 3d`);
    assert.equal(l[2], '⚠️ 2 of 3 bales sent · 1 not sent');
    assert.match(l[3], /^🚚 \*With Musa to confirm arrival\*/);
  }
  // the dispatcher's one line: the short line, and its own "Partially dispatched" only
  const d = sentTo(ab, 'abdul').find((c) => /approved\* — the goods are now in transit/.test(c.args.text));
  const dl = LINES2(d.args.text);
  assert.equal(dl[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · in 3d`);
  assert.equal(dl[2], '⚠️ _Partially dispatched — some lines were short of stock._');
  assert.ok(!/bales sent · 1 not sent/.test(d.args.text));
  // the receiver's card: the two lines straight under the route
  const rc = sentTo(ab, 'musa').find((c) => /incoming/.test(c.args.text));
  const rl = LINES2(rc.args.text);
  const route = rl.findIndex((l) => /^\*Lagos\* → \*Kano office\* · 2 bale\(s\)$/.test(l));
  assert.equal(rl[route + 1], '👤 For customer *Sample Buyer Ltd*');
  assert.equal(rl[route + 2], `📅 Needed by *${DUE_LONG}* · in 3d`);
  assert.match(rl[route + 3], /^📅 Left Lagos:/);
  assert.ok(!/bales sent · 1 not sent/.test(rc.args.text), 'the receiver\'s own card: no extra short-load line');
});

test('the receipt to confirm carries the two lines; the closing notices say on time and that nothing is held', async () => {
  const { requestId } = await raise('4242', 3);
  await logDispatch(requestId, 3);
  await approveDispatch(requestId);
  const rb = await reportAll(requestId);
  for (const a of ['777', '888']) {
    const card = sentTo(rb, a).find((c) => /Receipt 1 to confirm/.test(c.args.text));
    assert.ok(card, `${a} got the receipt card`);
    const l = LINES2(card.args.text);
    assert.match(l[1], /^🚚 \*.+ · Lagos → Kano office · 3 bale\(s\)\*$/);
    assert.equal(l[2], '👤 For customer *Sample Buyer Ltd*');
    assert.equal(l[3], `📅 Needed by *${DUE_LONG}* · in 3d`);
    assert.match(l[4], /^🛂 \*Receipt 1 with the admins to confirm\*/);
    assertMarkdownOk(card.args.text, 'receipt card');
  }
  const cbot = await confirmReceipt(requestId);
  const held = '_Nothing is held: the supply can be raised at Kano office now._';
  for (const who of ['4242', '777']) {
    const n = sentTo(cbot, who).find((c) => /received ✅/.test(c.args.text));
    assert.ok(n, `${who} got the received notice`);
    const l = LINES2(n.args.text);
    assert.equal(l[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · ✅ on time`);
    assert.match(l[2], /^✅ \*Received by Musa\*/);
    assert.equal(l[3], '');
    assert.equal(l[4], held);
    assert.equal(l.length, 5);
  }
  for (const who of ['abdul', 'musa']) {
    const n = sentTo(cbot, who).find((c) => /receipt 1 confirmed by/.test(c.args.text));
    assert.ok(n, `${who} got the confirmation`);
    const l = LINES2(n.args.text);
    assert.equal(l[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · ✅ on time`);
    assert.match(l[2], /Every bale is received — the transfer is closed\.$/);
    assert.equal(l[l.length - 1], held);
  }
});

test('the list row and the My Tasks row gain the tail, never the name; the chips do not change', async () => {
  const { requestId } = await raise();
  const lb = createFakeBot();
  await controller.handleCallbackQuery(lb, cb('act:transfers_view', 'x9', 9000));
  const list = [...lb.calls].reverse().find((c) => /Open transfers/.test((c.args || {}).text || ''));
  assert.ok(list);
  assert.ok(list.args.text.includes(`_waiting on Abdul · today · 👤 by ${DUE_SHORT}_`), list.args.text);
  assert.ok(!/Sample Buyer/.test(list.args.text), 'a list row never carries the name');
  const chips = kbOf(list);
  assert.ok(chips.some((t) => /LAG▸KAN · 3B$/.test(t)), `chips unchanged: ${chips}`);
  const tb = createFakeBot();
  await controller.handleCallbackQuery(tb, cb('act:my_tasks', 'abdul', 9001));
  const tasks = [...tb.calls].reverse().find((c) => /Transfers waiting on you/.test((c.args || {}).text || ''));
  assert.ok(tasks);
  assert.match(tasks.args.text, new RegExp(`\\n {5}\\S.* · 👤 by ${DUE_SHORT}\\n`));
  assert.ok(!/Sample Buyer/.test(tasks.args.text));
  assert.ok(requestId);
});

test('the transfer\'s own view: the requester (from the list too), an admin, the dispatcher, a bystander', async () => {
  const { requestId } = await raise();
  // the requester, from the list: no longer refused; the own view with the date button and a way back
  const sb = createFakeBot();
  await controller.handleCallbackQuery(sb, cb(`trf:lcard:${requestId}`, '4242', 9000));
  assert.ok(!sb.callsTo('answerCallbackQuery').some((c) => /assigned person only/.test(JSON.stringify(c.args))), 'not refused');
  const own = editsOf(sb).pop();
  const ol = LINES2(own.args.text);
  assert.match(ol[0], /^🚚 \*TR-.+\* — awaiting dispatch ⏳$/);
  assert.equal(ol[3], '👤 For customer *Sample Buyer Ltd*');
  assert.equal(ol[4], `📅 Needed by *${DUE_LONG}* · in 3d`);
  const okb = kbOf(own);
  assert.deepEqual(okb.slice(0, 1), ['📅 Change needed-by date']);
  assert.ok(okb.includes('⬅ Back') && okb.includes('📋 Transfers'), `a way back to the list: ${okb}`);
  assert.ok(!okb.some((t) => /Accept|Decline/.test(t)), 'no button of the holder');
  assert.ok(cbsOf(own).includes(`trf:cd:${requestId}`));
  // an admin's View details: the date button above Less
  const ab = createFakeBot();
  await controller.handleCallbackQuery(ab, cb(`trf:info:${requestId}`, 777, 9004));
  const av = editsOf(ab).pop();
  assert.ok(av.args.text.includes('👤 For customer *Sample Buyer Ltd*'));
  assert.deepEqual(kbOf(av), ['📅 Change needed-by date', '◀ Less']);
  // the dispatcher: the name, no date button (not theirs to move)
  const db = createFakeBot();
  await controller.handleCallbackQuery(db, cb(`trf:info:${requestId}`, 'abdul', 9004));
  const dv = editsOf(db).pop();
  assert.ok(dv.args.text.includes('👤 For customer *Sample Buyer Ltd*'));
  assert.deepEqual(kbOf(dv), ['◀ Less']);
  // a bystander with an old button: no name
  const xb = createFakeBot();
  await controller.handleCallbackQuery(xb, cb(`trf:info:${requestId}`, 'x9', 9004));
  const xv = editsOf(xb).pop();
  assert.ok(xv.args.text.includes('\n👤 For a customer\n'), xv.args.text);
  assert.ok(!/Sample Buyer/.test(xv.args.text));
  assert.deepEqual(kbOf(xv), ['◀ Less']);
  // ◀ Less for the bystander: the notice shape, still no name
  const lb = createFakeBot();
  await controller.handleCallbackQuery(lb, cb(`trf:less:${requestId}`, 'x9', 9004));
  const lv = editsOf(lb).pop();
  assert.equal(LINES2(lv.args.text)[1], `👤 a customer · 📅 ${DUE_SHORT} · in 3d`);
  // a bystander from the list while it waits for dispatch: today's answer
  const yb = createFakeBot();
  await controller.handleCallbackQuery(yb, cb(`trf:lcard:${requestId}`, 'x9', 9000));
  assert.ok(yb.callsTo('answerCallbackQuery').some((c) => /assigned person only/.test(JSON.stringify(c.args))));
});

test('the status cards a list opens: "For a customer" for a bystander, the name for the people on it', async () => {
  const { requestId } = await raise();
  await logDispatch(requestId, 3);
  for (const [who, line] of [['x9', '👤 For a customer'], ['musa', '👤 For customer *Sample Buyer Ltd*'], ['4242', '👤 For customer *Sample Buyer Ltd*']]) {
    const b = createFakeBot();
    await controller.handleCallbackQuery(b, cb(`trf:lcard:${requestId}`, who, 9000));
    const v = editsOf(b).pop();
    const l = LINES2(v.args.text);
    assert.match(l[0], /awaiting admin approval\*$/);
    assert.equal(l[3], line, `${who}: ${v.args.text}`);
    assert.equal(l[4], `📅 Needed by *${DUE_LONG}* · in 3d`);
  }
});

test('a customer to be named: the admins\' notice and the own view carry 👤 Name the customer; the dispatcher\'s does not', async () => {
  const { requestId, bot } = await raise('4242', 3, TO_NAME);
  const n = sentTo(bot, '777').find((c) => /requested ⏳/.test(c.args.text));
  assert.equal(LINES2(n.args.text)[1], `👤 customer to be named · 📅 ${DUE_SHORT} · in 3d`);
  assert.deepEqual(kbOf(n), ['👤 Name the customer', '🔍 View details']);
  assert.deepEqual(cbsOf(n), [`trf:nc:${requestId}`, `trf:info:${requestId}`]);
  const card = sentTo(bot, 'abdul').find((c) => /please dispatch/.test(c.args.text));
  assert.ok(card.args.text.includes('\n👤 For a customer · to be named\n'));
  assert.ok(!kbOf(card).includes('👤 Name the customer'));
  const ab = createFakeBot();
  await controller.handleCallbackQuery(ab, cb(`trf:info:${requestId}`, 888, 9004));
  assert.deepEqual(kbOf(editsOf(ab).pop()), ['👤 Name the customer', '📅 Change needed-by date', '◀ Less']);
});

test('a transfer with NO facts prints exactly today\'s text everywhere', async () => {
  const { requestId, bot } = await raise('4242', 2, {});
  const ref = S('services/approvalCards').shortTransferRef(requestId);
  const card = sentTo(bot, 'abdul').find((c) => /please dispatch/.test(c.args.text));
  assert.equal(card.args.text,
    `🚚 *Transfer ${ref} — please dispatch*\n⏳ *With Abdul to dispatch* · raised by Amina · today\n*Lagos* → *Kano office* · 2 bale(s)\n🧵 *9006*\n • Shade 3 ×2\nReceiver: Musa\n\n_Accepting logs the actual bales you send. A load photo/PDF is required to complete the dispatch._`);
  const n = sentTo(bot, '777').find((c) => /requested ⏳/.test(c.args.text));
  assert.equal(n.args.text, `🚚 *${ref}* requested ⏳ — awaiting dispatch — 2 bale(s) · Lagos → Kano office\n⏳ *With Abdul to dispatch* · raised by Amina · today`);
  assert.deepEqual(kbOf(n), ['🔍 View details']);
  const lb = createFakeBot();
  await controller.handleCallbackQuery(lb, cb('act:transfers_view', 'x9', 9000));
  const list = [...lb.calls].reverse().find((c) => /Open transfers/.test((c.args || {}).text || ''));
  assert.ok(list.args.text.includes('_waiting on Abdul · today_'));
  const ab = createFakeBot();
  await controller.handleCallbackQuery(ab, cb(`trf:info:${requestId}`, 777, 9004));
  const v = editsOf(ab).pop();
  assert.ok(!/👤|Needed by/.test(v.args.text));
  assert.deepEqual(kbOf(v), ['◀ Less']);
  // the requester of an old transfer is not refused either, and gets no date button
  const sb = createFakeBot();
  await controller.handleCallbackQuery(sb, cb(`trf:lcard:${requestId}`, '4242', 9000));
  assert.ok(!kbOf(editsOf(sb).pop()).includes('📅 Add needed-by date'));
  // the whole life of it: no new line on any notice
  await logDispatch(requestId, 2);
  const ap = await approveDispatch(requestId);
  for (const c of ap.callsTo('sendMessage')) assert.ok(!/👤|📅 \d|Needed by|Nothing is held/.test(c.args.text), c.args.text);
  await reportAll(requestId);
  const cf = await confirmReceipt(requestId);
  for (const c of cf.callsTo('sendMessage')) assert.ok(!/👤|Needed by|Nothing is held/.test(c.args.text), c.args.text);
});

test('a marked second order: the dispatcher\'s card says so under its title', async () => {
  const { requestId } = await raise();
  const row = await approvalQueueRepository.getByRequestId(requestId);
  const card = transferFlow._internals.dispatcherCard('TR-20261211-002', { ...row.actionJSON, duplicateOf: requestId }, 'Musa', '⏳ *With Abdul to dispatch*');
  const l = LINES2(card.text);
  assert.match(l[0], /please dispatch\*$/);
  assert.equal(l[1], `⧉ Second order · same goods as ${S('services/approvalCards').shortTransferRef(requestId)}`);
  assert.equal(l[2], '⏳ *With Abdul to dispatch*');
});

test('a customer name with Markdown signs goes through every builder without breaking a card', async () => {
  const NAME = 'A_B *Stores* [x]';
  const { requestId, bot } = await raise('4242', 3, { ...CUSTOMER, customer: NAME });
  const all = [];
  all.push(...bot.callsTo('sendMessage'));
  const row = await approvalQueueRepository.getByRequestId(requestId);
  const hb = createFakeBot();
  await transferFlow._internals.sendReceiverHeadsUp(hb, row, '4242');
  all.push(...hb.callsTo('sendMessage'));
  for (const [who, data] of [['4242', `trf:lcard:${requestId}`], ['777', `trf:info:${requestId}`], ['x9', `trf:info:${requestId}`], ['777', `trf:less:${requestId}`], ['abdul', `trf:card:${requestId}`]]) {
    const b = createFakeBot();
    await controller.handleCallbackQuery(b, cb(data, who, 9100));
    all.push(...editsOf(b));
  }
  const lb = await logDispatch(requestId, 2);
  all.push(...lb.callsTo('sendMessage'));
  const ab = await approveDispatch(requestId);
  all.push(...ab.callsTo('sendMessage'));
  const rb = await reportAll(requestId);
  all.push(...rb.callsTo('sendMessage'));
  const cf = await confirmReceipt(requestId);
  all.push(...cf.callsTo('sendMessage'));
  let named = 0;
  for (const c of all) {
    // Every message is delivered, and where the name is printed the person
    // reads it exactly as it was typed: no backslash, no sign swallowed.
    const seen = assertMarkdownOk(c.args.text, `message to ${c.args.chatId || (c.args.opts || {}).chat_id}`);
    if (seen.includes(NAME)) named += 1;
    assert.ok(!/A\\?_B/.test(seen) || seen.includes(NAME), `the name reads as typed in\n${seen}`);
    assert.ok(!seen.includes('A\\_B'), `no backslash is shown in\n${seen}`);
  }
  assert.ok(named >= 8, `the name reached the cards as typed (${named})`);
});

test('a card drawn after the day has passed carries the late mark (the reminder re-sends these builders)', async () => {
  const { requestId } = await raise();
  const row = await approvalQueueRepository.getByRequestId(requestId);
  const aj = { ...row.actionJSON, expectedOn: dates.lagosDayPlus(-2) };
  const d = transferFlow._internals.dispatcherCard(requestId, aj, 'Musa', '');
  assert.ok(d.text.includes(`📅 Needed by *${fmtDate(aj.expectedOn)}* · ⚠️ 2d late`), d.text);
  // on the road, nothing reported: late; the receiver's card says so too
  const r = transferFlow._internals.receiverCard(requestId, { ...aj, stage: 'in_transit', bales: ['801'], dispatched: [{ design: '9006', shade: '3', requested: 1, sent: 1, bales: ['801'] }] }, '');
  assert.ok(r.text.includes('· ⚠️ 2d late'), r.text);
  // a closed, received transfer: judged by the day it arrived, never "late" by today
  const closed = { ...row, status: 'approved', resolvedAt: new Date().toISOString(), actionJSON: { ...aj, expectedOn: dates.lagosDayPlus(0), stage: 'in_transit' } };
  const v = await transferFlow._internals.detailCard(closed);
  assert.ok(v.includes(`📅 Needed by *${fmtDate(dates.lagosDayPlus(0))}* · ✅ on time`), v);
});

/* ── found on the way (older than TRF-25) ──────────────────────────────── */

test('the admins\' "receive mismatch" warning is a message Telegram delivers', async () => {
  // The receive flipped fewer rows than the dispatch logged: the sheet was
  // touched outside the pipeline, and every admin must hear of it. The
  // warning named the audit event with a bare underscore, which legacy
  // Markdown reads as an italic that never closes: Telegram refused the
  // message, the send was best-effort, and no admin was ever warned.
  const { requestId } = await raise();
  await logDispatch(requestId, 3);
  await approveDispatch(requestId);
  await reportAll(requestId);
  // One of the bales on the road is changed by hand before the admin confirms.
  STORE.find((r) => r.status === 'in_transit').status = 'sold';
  const bot = await confirmReceipt(requestId);
  const warnings = bot.callsTo('sendMessage').filter((c) => /receive mismatch/.test(c.args.text));
  assert.deepEqual(warnings.map((c) => String(c.args.chatId)).sort(), ['777', '888']);
  for (const w of warnings) {
    assert.equal((w.args.opts || {}).parse_mode, 'Markdown');
    const seen = assertMarkdownOk(w.args.text, 'the receive mismatch warning');
    assert.match(seen, /receive mismatch — expected 3 bale\(s\), records matched 2\./);
    assert.ok(seen.endsWith('check the AuditLog (transfer.receive_mismatch).'), seen);
  }
});

/* ── what the independent review of the build found (12-Dec-2026) ──────── */

/** The card a list tap draws for `who`: the callbacks on it, and whether the tap was refused. */
async function openFromList(requestId, who) {
  const b = createFakeBot();
  await controller.handleCallbackQuery(b, cb(`trf:lcard:${requestId}`, who, 9000));
  const card = editsOf(b).pop();
  return {
    card,
    text: card ? card.args.text : '',
    cbs: card ? cbsOf(card) : [],
    refused: b.callsTo('answerCallbackQuery').some((c) => /assigned person only/.test(JSON.stringify(c.args))),
  };
}

test('whatever card a list opens carries the reader\'s own Name / Change-date buttons, at every stage', async () => {
  const { requestId } = await raise('4242', 3, TO_NAME);
  const nc = `trf:nc:${requestId}`;
  const cd = `trf:cd:${requestId}`;

  // Waiting for dispatch: the person who raised it (the own view), an admin (the dispatcher's card, standing in).
  let v = await openFromList(requestId, '4242');
  assert.deepEqual(v.cbs.slice(0, 2), [nc, cd]);
  v = await openFromList(requestId, '777');
  assert.match(v.text, /please dispatch/);
  assert.ok(v.cbs.includes(nc) && v.cbs.includes(cd), `the admin can name and move the date from the card they opened: ${v.cbs}`);
  assert.ok(v.cbs.indexOf(`trf:acc:${requestId}`) < v.cbs.indexOf(nc), 'the card\'s own buttons come first');
  // The dispatcher's own card: neither is theirs.
  v = await openFromList(requestId, 'abdul');
  assert.ok(!v.cbs.includes(nc) && !v.cbs.includes(cd));

  // A dispatch is logged and waits for an admin: the status card and the admin's review card.
  await logDispatch(requestId, 3);
  v = await openFromList(requestId, '4242');
  assert.match(LINES2(v.text)[0], /awaiting admin approval\*$/);
  assert.deepEqual(v.cbs.slice(0, 2), [nc, cd], 'the person who raised it keeps both buttons while an admin reviews');
  v = await openFromList(requestId, '888');
  assert.ok(v.cbs.some((c) => c.startsWith(`trf:adok:${requestId}`)), 'the admin\'s review card');
  assert.ok(v.cbs.includes(nc) && v.cbs.includes(cd));
  v = await openFromList(requestId, 'abdul');
  assert.ok(!v.cbs.includes(nc) && !v.cbs.includes(cd), 'the dispatcher names nobody and moves no date');

  // On the road: the receiver may name (the store is theirs), an admin both.
  await approveDispatch(requestId);
  v = await openFromList(requestId, 'musa');
  assert.ok(v.cbs.includes(`trf:rcv:${requestId}`));
  assert.ok(v.cbs.includes(nc) && !v.cbs.includes(cd));
  v = await openFromList(requestId, '777');
  assert.ok(v.cbs.includes(nc) && v.cbs.includes(cd));

  // A receipt waits for an admin: the admin's review of it.
  await reportAll(requestId);
  v = await openFromList(requestId, '888');
  assert.ok(v.cbs.includes(`trf:rcok:${requestId}:1`));
  assert.ok(v.cbs.includes(nc) && v.cbs.includes(cd));

  // Received: the customer can still be named; the date of a closed transfer cannot be moved.
  await confirmReceipt(requestId, 1);
  assert.equal((await approvalQueueRepository.getByRequestId(requestId)).status, 'approved');
  for (const who of ['4242', '777', 'musa']) {
    v = await openFromList(requestId, who);
    assert.match(LINES2(v.text)[1], /^✅ \*Received by Musa\*/);
    assert.ok(v.cbs.includes(nc), `${who} can still name the customer after the goods arrived`);
    assert.ok(!v.cbs.includes(cd), `${who}: no date button on a closed transfer`);
  }
  // Named: the button is gone.
  CUSTOMERS.push({ customer_id: 'CUST-0042', name: 'Sample Buyer Ltd', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' });
  const named = await S('services/transferService').nameCustomer(requestId, '777', 'CUST-0042');
  assert.equal(named.ok, true);
  v = await openFromList(requestId, '4242');
  assert.ok(!v.cbs.includes(nc));
  assert.ok(v.text.includes('👤 For customer *Sample Buyer Ltd*'));
});

test('a transfer that says nothing gains no button on any card a list opens', async () => {
  const { requestId } = await raise('4242', 2, {});
  for (const who of ['4242', '777', 'abdul']) {
    const v = await openFromList(requestId, who);
    assert.ok(!v.cbs.some((c) => /^trf:(nc|cd):/.test(c)), `${who}: ${v.cbs}`);
  }
});

test('everyone on a transfer can open it at every stage; a stranger still cannot while it is open', async () => {
  const { requestId } = await raise();
  // Before dispatch the move is the dispatcher's: the receiver and the person who raised it get the own view.
  for (const who of ['musa', '4242']) {
    const v = await openFromList(requestId, who);
    assert.equal(v.refused, false, `${who} is on the transfer`);
    assert.match(LINES2(v.text)[0], /^🚚 \*TR-.+\* — awaiting dispatch ⏳$/);
    assert.ok(v.text.includes('👤 For customer *Sample Buyer Ltd*'));
    assert.ok(!v.cbs.some((c) => /^trf:(acc|dec):/.test(c)), 'no button of the holder');
  }
  assert.equal((await openFromList(requestId, 'x9')).refused, true);
  // On the road the move is the receiver's: the dispatcher gets the own view.
  await logDispatch(requestId, 3);
  await approveDispatch(requestId);
  const v = await openFromList(requestId, 'abdul');
  assert.equal(v.refused, false);
  assert.match(LINES2(v.text)[0], /^🚚 \*TR-.+\* — /);
  assert.ok(!v.cbs.some((c) => /^trf:(rcv|rcvp|rej):/.test(c)), 'no button of the receiver');
  assert.equal((await openFromList(requestId, 'x9')).refused, true);
});

test('staff names with Markdown characters: the transfer\'s own view is delivered and reads as typed', async () => {
  const abdul = PEOPLE.find((p) => p.user_id === 'abdul');
  const musa = PEOPLE.find((p) => p.user_id === 'musa');
  const { requestId } = await raise();
  // The names are read from the Users sheet when a card is drawn.
  abdul.name = 'Ab_dul';
  musa.name = 'Mu*sa';
  try {
    const strict = telegramMarkdown.strict(createFakeBot());
    await controller.handleCallbackQuery(strict, cb(`trf:lcard:${requestId}`, '4242', 9000));
    const own = editsOf(strict).pop();
    assert.ok(own, 'Telegram took the card');
    const seen = telegramMarkdown.parse(own.args.text).text;
    assert.ok(seen.includes('Dispatcher: Ab_dul · Receiver: Mu*sa'), seen);
    assert.ok(seen.includes('⏳ With Ab_dul to dispatch'), `no stray backslash in the waiting line: ${seen}`);
    // The same view through 🔍 View details, and the receiver's seat once the goods are on the road.
    const info = telegramMarkdown.strict(createFakeBot());
    await controller.handleCallbackQuery(info, cb(`trf:info:${requestId}`, 777, 9004));
    assert.ok(telegramMarkdown.parse(editsOf(info).pop().args.text).text.includes('Receiver: Mu*sa'));
    await logDispatch(requestId, 3);
    await approveDispatch(requestId);
    const road = telegramMarkdown.strict(createFakeBot());
    await controller.handleCallbackQuery(road, cb(`trf:lcard:${requestId}`, '4242', 9000));
    assert.ok(telegramMarkdown.parse(editsOf(road).pop().args.text).text.includes('🚚 With Mu*sa to confirm arrival'));
  } finally {
    abdul.name = 'Abdul';
    musa.name = 'Musa';
  }
});

test('a view Telegram refuses is sent again without the bold marks: the person is never left with no answer', async () => {
  const { requestId } = await raise();
  const bot = createFakeBot();
  const realEdit = bot.editMessageText.bind(bot);
  let refuse = 1;
  bot.editMessageText = async (...args) => {
    if (refuse) { refuse -= 1; throw new Error("ETELEGRAM: 400 Bad Request: can't parse entities: Can't find end of the entity starting at byte offset 40"); }
    return realEdit(...args);
  };
  await controller.handleCallbackQuery(bot, cb(`trf:info:${requestId}`, '4242', 9004));
  const plain = sentTo(bot, '4242').pop();
  assert.ok(plain, 'a plain copy was sent');
  assert.equal(plain.args.opts.parse_mode, undefined);
  assert.ok(plain.args.text.includes('👤 For customer Sample Buyer Ltd'), plain.args.text);
  assert.ok(!/[*`]/.test(plain.args.text));
  assert.ok(cbsOf(plain).includes(`trf:cd:${requestId}`), 'with the same buttons');
  // "Message is not modified" is not a refusal: nothing more is sent.
  const same = createFakeBot();
  same.editMessageText = async () => { throw new Error('ETELEGRAM: 400 Bad Request: message is not modified'); };
  await controller.handleCallbackQuery(same, cb(`trf:info:${requestId}`, '4242', 9004));
  assert.equal(sentTo(same, '4242').length, 0);
});

/** A transfer on the road with `linesN` lines of `each` bales, numbered from 10000. */
function bigLoad(linesN, each, extra = {}) {
  const lines = []; const dispatched = []; const bales = [];
  let n = 10000;
  for (let i = 0; i < linesN; i += 1) {
    const design = `${9000 + Math.floor(i / 4)}`;
    const shade = String((i % 4) + 1);
    const mine = Array.from({ length: each }, () => { n += 1; return String(n - 1); });
    lines.push({ design, shade, qty: each });
    dispatched.push({ design, shade, requested: each, sent: each, bales: mine });
    bales.push(...mine);
  }
  return {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines, dispatched, bales, dispatcher: 'abdul', receiver: 'musa',
    stage: 'in_transit', dispatchedOn: dates.lagosDayPlus(0), ...CUSTOMER, ...extra,
  };
}
const seen = (t) => [...telegramMarkdown.parse(t).text].length;

test('a card that lists bale numbers prints every one while it fits one Telegram message, and never more than fits', async () => {
  const I = transferFlow._internals;
  const id = 'TR-20261212-009';
  const rowOf = (aj) => ({ requestId: id, user: '4242', status: 'pending', createdAt: new Date().toISOString(), actionJSON: aj });
  const names = { abdul: 'Abdul', musa: 'Musa', 4242: 'Amina' };

  // An ordinary transfer is printed exactly as before: every number, no note.
  const small = bigLoad(3, 4);
  assert.equal(I.dispatchedBlock(small),
    '🧵 *9000*\n • Shade 1 ×4 (10000, 10001, 10002, 10003)\n • Shade 2 ×4 (10004, 10005, 10006, 10007)\n • Shade 3 ×4 (10008, 10009, 10010, 10011)');

  // A whole container in ONE line (450 bales) fitted one message before and still prints every number.
  const one = bigLoad(1, 450);
  const oneCard = I.receiverCard(id, one, I.waitingLine(rowOf(one), names), { row: rowOf(one) });
  assert.ok(oneCard.text.includes('10449)'), 'the last number is printed');
  assert.ok(!/Not every bale number/.test(oneCard.text));
  assert.ok(seen(oneCard.text) <= 4096);

  // 40 lines of 13 bales (520 numbers) cannot fit: every line stays, each shows what fits, and the card says where the rest is.
  const big = bigLoad(40, 13);
  const row = rowOf(big);
  const receiver = I.receiverCard(id, big, I.waitingLine(row, names), { row });
  assert.ok(seen(receiver.text) <= 4096, `the receiver's card fits (${seen(receiver.text)})`);
  assert.equal(receiver.text.split('\n').filter((l) => l.startsWith(' • ')).length, 40, 'no line is dropped');
  assert.match(receiver.text, / • Shade 1 ×13 \(10000, 10001, .+ … \+\d+\)/);
  assert.ok(receiver.text.includes('\n_Not every bale number is printed here: 📦 view all lists them._'));
  assert.ok(receiver.kb.inline_keyboard.flat().some((b) => b.callback_data === `trf:bn:${id}`), 'the 📦 chip that lists them all is on it');
  const own = await I.detailCard(row);
  assert.ok(seen(own) <= 4096, 'the transfer\'s own view fits');
  // Marks after a delivery in parts, and ten deliveries with their photo links, do not push it over.
  const receipts = Array.from({ length: 10 }, (_, i) => ({ by: 'musa', on: dates.lagosDayPlus(0), bales: big.bales.slice(i * 20, i * 20 + 20), doc: { url: `https://drive.example/file/d/abc_def_${i}/view` } }));
  const marked = { ...big, receivedBales: big.bales.slice(0, 200), receipts };
  assert.ok(seen(I.receiverCard(id, marked, 'status', { row: rowOf(marked) }).text) <= 4096);
  assert.ok(seen(await I.detailCard(rowOf(marked))) <= 4096, 'the own view with ten deliveries fits');

  // A card with no 📦 button of its own points at the transfer's card.
  const res = { ok: true, received: big.bales, delivery: 1, deliveries: 1 };
  assert.ok(res.ok);
  const blockNoChip = I.dispatchedBlock(big, { cap: 3, chip: false });
  assert.ok(blockNoChip.endsWith("\n_Not every bale number is printed here: 📦 view all on the transfer's card lists them._"));
});

test('the admins\' approval card of a very large dispatch is delivered, with the 📦 chip; 📦 view all sends every number, over several messages', async () => {
  const I = transferFlow._internals;
  const id = 'TR-20261212-010';
  const big = bigLoad(40, 13);
  // The inventory rows the breakdown reads the designs and shades from.
  STORE.length = 0;
  let k = 0;
  const uids = [];
  big.dispatched.forEach((d) => d.bales.forEach((pkg) => {
    k += 1;
    uids.push(`U-${pkg}`);
    STORE.push({ rowIndex: k + 1, baleUid: `U-${pkg}`, packageNo: pkg, design: d.design, shade: d.shade, warehouse: 'Kano office', status: 'in_transit', productType: 'fabric', yards: 100, pricePerYard: 0 });
  }));
  const parked = {
    ...big, stage: 'admin_review', dispatched: undefined, bales: undefined,
    pendingDispatch: { bales: big.bales, baleUids: uids, dispatched: big.dispatched, leftOn: dates.lagosDayPlus(0), submittedAt: new Date().toISOString(), submittedBy: 'abdul' },
  };
  const row = { requestId: id, user: '4242', status: 'pending', createdAt: new Date().toISOString(), actionJSON: parked };
  const card = await I.buildAdminReviewCard(id, row);
  assert.ok(seen(card.text) <= 4096, `the approval card fits one message (${seen(card.text)})`);
  assert.ok(card.text.includes('_Not every bale number is printed here: 📦 view all lists them._'));
  const cbs = card.kb.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(cbs.some((c) => c.startsWith(`trf:adok:${id}:`)) && cbs.some((c) => c.startsWith(`trf:adrj:${id}:`)), 'Approve and Send back are on it');
  assert.ok(cbs.includes(`trf:bn:${id}`), 'and the chip that lists every number');

  // A small dispatch: the card is as it always was (every number, no chip).
  const few = bigLoad(2, 3);
  STORE.length = 0;
  const fewUids = [];
  few.dispatched.forEach((d) => d.bales.forEach((pkg, i) => {
    fewUids.push(`U-${pkg}`);
    STORE.push({ rowIndex: i + 2, baleUid: `U-${pkg}`, packageNo: pkg, design: d.design, shade: d.shade, warehouse: 'Kano office', status: 'in_transit', productType: 'fabric', yards: 100, pricePerYard: 0 });
  }));
  const fewRow = { requestId: id, user: '4242', status: 'pending', createdAt: new Date().toISOString(),
    actionJSON: { ...few, stage: 'admin_review', dispatched: undefined, bales: undefined, pendingDispatch: { bales: few.bales, baleUids: fewUids, dispatched: few.dispatched, leftOn: dates.lagosDayPlus(0), submittedAt: new Date().toISOString(), submittedBy: 'abdul' } } };
  const fewCard = await I.buildAdminReviewCard(id, fewRow);
  assert.ok(fewCard.text.includes(' • Shade 1 ×3B (10000, 10001, 10002)'));
  assert.ok(!/Not every bale number/.test(fewCard.text));
  assert.ok(!fewCard.kb.inline_keyboard.flat().some((b) => b.callback_data === `trf:bn:${id}`));

  // The pieces of a long list each fit a message, lose nothing, and leave no bold or italic open.
  const full = (await I.buildBaleBreakdown(id, row)).text;
  const parts = I.splitForMessages(full);
  assert.ok(parts.length > 1, 'the whole list needs more than one message');
  for (const part of parts) {
    assert.ok(part.length <= 3900);
    assert.ok(telegramMarkdown.check(part).ok, 'each piece is a message Telegram takes');
  }
  for (const pkg of big.bales) assert.ok(parts.some((x) => x.includes(pkg)), `${pkg} is in the list`);
  assert.deepEqual(I.splitForMessages('one\ntwo'), ['one\ntwo'], 'a short text is one message');
});

test('👤 Name the customer tapped on a transfer that is already named: the name is shown only to someone who may see it', async () => {
  const { requestId } = await raise();
  const toastOf = async (who) => {
    const b = createFakeBot();
    await controller.handleCallbackQuery(b, cb(`trf:nc:${requestId}`, who, 9004));
    return b.callsTo('answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);
  };
  assert.deepEqual(await toastOf('4242'), ['Already named: Sample Buyer Ltd.']);
  assert.deepEqual(await toastOf('777'), ['Already named: Sample Buyer Ltd.']);
  // A stranger holding a forwarded button learns that a customer is named, never who.
  assert.deepEqual(await toastOf('x9'), ['A customer is already named.']);
});
