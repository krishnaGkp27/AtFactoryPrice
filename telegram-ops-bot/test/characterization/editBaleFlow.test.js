'use strict';

/**
 * EDB-1 — ✏️ Edit Bale, driven through the REAL controller on the owner's
 * 6061 case: a 60-yd than that is really two 30-yd pieces, one of them sold.
 *
 *   admin types 6061 → the card → than #1: 60 → 30 → ➕ add a 30-yd than →
 *   📎 label photo → ✅ Send → ONE dual-admin approval (edit_bale) → the
 *   requester cannot self-approve → the 2nd admin approves → the sheet: cell
 *   G of than 1 rewritten, a than 6 appended with a generated uid.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const row = (than, yards, status = 'available', soldTo = '', soldDate = '') => ['6061', 'ST/1321', '', '9043-A', '6', String(than), String(yards), status, 'Kano office',
  '3500', '2026-02-10', soldTo, soldDate, '', '', '', 'fabric', `BAL-20260210-6061-${than}`, '2026-02-10', '', '', 'Feb26', ''];

const fakeSheets = createFakeSheets({
  Inventory: [HEADER, row(1, 60, 'sold', 'Qaribullah', '2026-08-18'), row(2, 30, 'sold', 'Ahmad (Mai Glass)', '2026-02-27'), row(3, 25), row(4, 24), row(5, 27, 'sold', 'Qaribullah', '2026-08-06')],
  ApprovalQueue: [['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt']],
});
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));

auditLogRepository.append = async () => {};
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `User${id}` });
settingsRepository.getAll = async () => ({});

const flat = (kb) => (kb ? kb.inline_keyboard.flat() : []);
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const rowIndexOfThan = (n) => fakeSheets._store.get('Inventory').findIndex((x) => x[0] === '6061' && x[5] === String(n)) + 1;

test('employee is refused; admin opens the card by typing the bale number', async () => {
  const botE = createFakeBot();
  await controller.handleCallbackQuery(botE, cb('act:edit_bale', '4242'));
  assert.match(botE.allText(), /admin-only/);

  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  assert.match(lastCard(bot).args.text, /Type the bale number/);
  await controller.handleMessage(bot, msg('9999'));
  assert.match(lastCard(bot).args.text, /No bale \*9999\* on the sheet/);
  await controller.handleMessage(bot, msg('6061'));
  const card = lastCard(bot).args.text;
  assert.match(card, /Edit Bale 6061\* · 9043-A · #6 · Kano office/);
  assert.match(card, /5 thans · 166 yd/);
  assert.match(card, /#1 · 60 yd · 🔴 sold → Qaribullah \(18-Aug-2026\)/);
  assert.match(card, /#3 · 25 yd · 🟢/);
  assert.match(card, /📎 Label photo: ❗ needed/);
  const texts = flat(lastCard(bot).args.opts.reply_markup).map((b) => b.text);
  assert.ok(texts.includes('#1 · 60 yd') && texts.includes('➕ Add a than') && texts.includes('📎 Label photo'), `card chips, got ${texts}`);
  assert.ok(!texts.some((t) => /Send for approval/.test(t)), 'no send chip before any change');
});

test('the 6061 correction: 60 → 30, add a 30, photo, send → dual-admin → the sheet changes', async () => {
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('6061'));
  const r1 = rowIndexOfThan(1);

  // Than #1 → chips offer the lengths already in the bale → tap 30.
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r1}`, '777'));
  let texts = flat(lastCard(bot).args.opts.reply_markup).map((b) => b.text);
  assert.deepEqual(texts.slice(0, 5), ['24 yd', '25 yd', '27 yd', '30 yd', '60 yd'], 'chips are the bale’s own lengths');
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r1}:30`, '777'));
  let card = lastCard(bot).args.text;
  assert.match(card, /#1 · 60 → \*30\* yd · 🔴 sold → Qaribullah/);
  assert.match(card, /5 thans · 166 yd {2}→ {2}\*5 thans · 136 yd\*/);
  assert.match(card, /⚠️ A sold than changes yards/);

  // ➕ Add a than → 30.
  await controller.handleCallbackQuery(bot, cb('edb:add', '777'));
  await controller.handleCallbackQuery(bot, cb('edb:ay:30', '777'));
  card = lastCard(bot).args.text;
  assert.match(card, /🆕 #6 · \*30\* yd · 🟢 new/);
  assert.match(card, /\*6 thans · 166 yd\*/, 'the label total is back');
  assert.match(card, /_2 change\(s\) pending_/);

  // Send without the photo → refused (rule 3).
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  assert.match(lastCard(bot).args.text, /Attach the label photo first/);
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL_s' }, { file_id: 'LBL_L' }] });
  assert.match(lastCard(bot).args.text, /📎 Label photo: ✅ attached/);

  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  assert.match(lastCard(bot).args.text, /Submitted for approval/);
  assert.ok(!sessionStore.get('777'), 'session cleared');
  const pending = await approvalQueueRepository.getAllPending();
  const req = pending.find((p) => p.actionJSON && p.actionJSON.action === 'edit_bale');
  assert.ok(req, 'one edit_bale approval queued');
  assert.equal(req.actionJSON.packageNo, '6061');
  assert.equal(req.actionJSON.label_file_id, 'LBL_L');
  assert.deepEqual(req.actionJSON.edits.add, [{ yards: 30 }]);
  const notified = bot.callsTo('sendMessage').filter((c) => /Approval required/.test(c.args.text || '')).map((c) => String(c.args.chatId));
  assert.deepEqual(notified, ['888'], 'the OTHER admin is asked, never the requester');
  const adminCard = bot.callsTo('sendMessage').find((c) => String(c.args.chatId) === '888' && /Approval required/.test(c.args.text)).args.text.replace(/\\/g, '');
  assert.match(adminCard, /Edit bale 6061 · 9043-A · Kano office — 2 change\(s\): #1: 60 → 30 yd \(sold → Qaribullah\); \+ #6: 30 yd \(new, available\)/);
  assert.ok(bot.callsTo('sendPhoto').some((c) => String(c.args.chatId) === '888' && c.args.photo === 'LBL_L'), 'the label photo reaches the approver first');

  // Requester cannot self-approve.
  const botSelf = createFakeBot();
  await controller.handleCallbackQuery(botSelf, cb(`approve:${req.requestId}`, 777));
  assert.ok(botSelf.callsTo('answerCallbackQuery').some((c) => /cannot approve your own/i.test((c.args.opts && c.args.opts.text) || '')));
  assert.equal((await approvalQueueRepository.getAllPending()).length, 1);

  // Second admin approves → the sheet changes exactly as the card promised.
  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /Bale 6061 corrected — 1 row\(s\) updated, 1 than\(s\) added\. Now 6 thans · 166 yd/);
  const sheet = fakeSheets._store.get('Inventory');
  const than1 = sheet.find((x) => x[0] === '6061' && x[5] === '1');
  assert.equal(String(than1[6]), '30');
  assert.equal(than1[11], 'Qaribullah', 'the sale itself is untouched');
  const than6 = sheet.find((x) => x[0] === '6061' && String(x[5]) === '6');
  assert.ok(than6, 'than 6 exists');
  assert.equal(than6[7], 'available');
  assert.equal(than6[21], 'Feb26', 'container copied from the bale-mates');
  assert.match(than6[17], /^BAL-\d{8}-6061-/);
  assert.equal(sheet.indexOf(than6), sheet.length - 1, 'appended at the bottom, never inserted');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 0);
});

test('an edit proposed on rows that then moved is refused at approval, not written', async () => {
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('6061'));
  const r3 = rowIndexOfThan(3);
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r3}`, '777'));
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r3}:26`, '777'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'L2' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  const req = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON.action === 'edit_bale');
  assert.ok(req);
  // Than 3 is sold between the proposal and the approval.
  const than3 = fakeSheets._store.get('Inventory').find((x) => x[0] === '6061' && x[5] === '3');
  than3[7] = 'sold'; than3[11] = 'Musa';
  require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /changed since this edit was proposed/);
  assert.equal(String(than3[6]), '25', 'nothing written onto the moved row');
});

/* ── EDB-2: correcting the bale number ───────────────────────────────── */

const AQ = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'];
const r2 = (pkg, than, yards, status, wh, date = '2026-02-10', design = '9043-A', batch = 'Feb26', soldTo = '') => [pkg, 'ST/1321', '', design, '6', String(than), String(yards), status, wh,
  '3500', date, soldTo, soldTo ? '2026-08-18' : '', '', '', '', '', `BAL-20260210-${pkg}-${than}-${wh.length}`, '2026-02-10', '', '', batch, ''];
function seedNumber(extra = [], queue = []) {
  fakeSheets._store.set('Inventory', [HEADER,
    r2('6061', 1, 30, 'sold', 'Kano office', '2026-02-10', '9043-A', 'Feb26', 'Qaribullah'),
    r2('6061', 2, 30, 'available', 'Kano office'),
    r2('6061', 3, 25, 'available', 'Kano office'),
    // Two thans of the same bale sold from Lagos (same received day).
    r2('6061', 4, 24, 'sold', 'Lagos', '2026-02-10', '9043-A', 'Feb26', 'Ahmad'),
    r2('6061', 5, 27, 'sold', 'Lagos', '2026-02-10', '9043-A', 'Feb26', 'Ahmad'),
    // A bale 6016 SOLD out of another warehouse, written with a leading zero.
    r2('06016', 1, 30, 'sold', 'IDUMOTA', '2026-01-05', '9006', 'Jul26', 'Musa'),
    ...extra]);
  fakeSheets._store.set('ApprovalQueue', [AQ, ...queue.map((q) => [q.requestId, '4242', JSON.stringify(q.aj), 'x', 'pending', '2026-12-01T00:00:00Z', ''])]);
  fakeSheets._store.set('BaleMovements', []);
  require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
}
const kbTexts = (bot) => flat(lastCard(bot).args.opts.reply_markup).map((b) => b.text);
// The number lives in two stores (thans sold from Lagos), so the existing
// picker asks which physical bale: the Kano one.
async function pickKano(bot) {
  const kano = flat(lastCard(bot).args.opts.reply_markup).find((b) => /^Kano office/.test(b.text) && /^edb:g:/.test(b.callback_data));
  assert.ok(kano, 'the group picker offers the Kano bale');
  await controller.handleCallbackQuery(bot, cb(kano.callback_data, '777'));
}
async function openCard(bot, typed = '6061') {
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg(typed));
  await pickKano(bot);
}

test('EDB-2: tile → bale → 🔢 → new number → photo asked at once → Send → the other admin approves → every row renamed', async () => {
  seedNumber();
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  assert.match(lastCard(bot).args.text, /To correct the number itself, type both: \*6061 to 6016\*/);
  await controller.handleMessage(bot, msg('6061'));
  await pickKano(bot);
  assert.equal(kbTexts(bot)[0], '🔢 Bale number', 'the number chip is the first row');
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  assert.equal(lastCard(bot).args.text, '✏️ *Bale 6061* — bale number\nNow: *6061*\n\nType the number printed on the bale. It must not be in the sheet already.');
  assert.deepEqual(kbTexts(bot), ['⬅ Back to card'], 'no Keep before a change');

  await controller.handleMessage(bot, msg('6106'));
  assert.equal(lastCard(bot).args.text, '✏️ *Edit Bale 6061*\n\nBale number: 6061 → *6106*\nNow send a picture of the label showing *6106*.', 'the photo is asked straight away');
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'NUM_L' }] });
  const card = lastCard(bot).args.text;
  assert.match(card, /Bale number: 6061 → \*6106\*/);
  assert.match(card, /all 5 thans of this bale, 2 of them at Lagos \(sold\)/);
  assert.match(card, /📎 Label photo: ✅ attached/);
  assert.match(card, /_1 change\(s\) pending_/);
  assert.equal(kbTexts(bot)[0], '🔢 6061 → 6106 ✎');
  assert.ok(kbTexts(bot).includes('✅ Send for approval (1)'));

  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  assert.match(lastCard(bot).args.text, /Submitted for approval/);
  assert.match(lastCard(bot).args.text, /• bale number: 6061 → 6106/);
  const req = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON.action === 'edit_bale');
  assert.equal(req.actionJSON.edits.number, '6106');
  assert.equal(req.actionJSON.numberRows.length, 2, 'the Lagos thans ride the request');
  const adminCard = bot.callsTo('sendMessage').find((c) => String(c.args.chatId) === '888' && /Approval required/.test(c.args.text)).args.text.replace(/\\/g, '');
  assert.match(adminCard, /bale number: 6061 → 6106/);

  const card2 = await require(path.join(SRC, 'services/approvalCards')).buildCardFromActionJSON(req.actionJSON);
  assert.match(card2, /\nBale number: 6061 → 6106\nevery than of the bale: 5 rows in 2 stores\n/);
  assert.match(card2, /Re-checked at approval: refused if the bale moved, or if 6106 is on any row of the sheet by then\.$/);

  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /Bale 6061 is now 6106: 5 row\(s\) renumbered\./);
  assert.match(bot2.allText(), /Type 6106 from now on\./);
  const sheet = fakeSheets._store.get('Inventory');
  assert.equal(sheet.filter((x) => x[0] === '6106').length, 5, 'column A on every row of the bale');
  assert.equal(sheet.filter((x) => x[0] === '6061').length, 0);
  assert.ok(fakeSheets._store.get('BaleMovements').some((x) => x[2] === '6106' && x[9] === 'renumber' && x[10] === 'was 6061'));
  assert.equal((await approvalQueueRepository.getAllPending()).length, 0);
});

test('EDB-2: the shortcut "6061 to 6106" goes straight to the photo', async () => {
  seedNumber();
  for (const typed of ['6061 to 6106', '6061->6106', '6061 → 6106', '6061=6106']) {
    const bot = createFakeBot();
    await openCard(bot, typed);
    assert.match(lastCard(bot).args.text, /Bale number: 6061 → \*6106\*\nNow send a picture of the label showing \*6106\*/, typed);
    assert.equal(sessionStore.get('777').edits.number, '6106');
  }
});

test('EDB-2: a number in the sheet is refused on the number screen (0-padded, sold, another warehouse), the step stays open', async () => {
  seedNumber();
  const bot = createFakeBot();
  await openCard(bot);
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  for (const typed of ['6016', '06016', '#6016']) {
    await controller.handleMessage(bot, msg(typed));
    assert.equal(lastCard(bot).args.text,
      '⚠️ 6016 is already in the sheet: IDUMOTA, design 9006, shade 6, container Jul26, sold. A bale number is used once.\n\n✏️ *Bale 6061* — bale number\nNow: *6061*\n\nType the number printed on the bale. It must not be in the sheet already.', typed);
    assert.equal(sessionStore.get('777').step, 'number');
  }
  await controller.handleMessage(bot, msg('60A1'));
  assert.match(lastCard(bot).args.text, /^⚠️ A bale number is digits only, 2 to 7 of them, e\.g\. 6016\./);
  await controller.handleMessage(bot, msg('06061'));
  assert.match(lastCard(bot).args.text, /The bale number stays \*6061\* — that is the number it has now\./);
  assert.equal(sessionStore.get('777').edits.number, undefined);
});

test('EDB-2: the two holds — on the road, and a waiting request naming the bale', async () => {
  seedNumber([], [{ requestId: 'TRF0AAAA', aj: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'requested', lines: [{ design: '9043-A', shade: '6', qty: 1, bales: ['6061'] }] } }]);
  let bot = createFakeBot();
  await openCard(bot, '6061 to 6106');
  assert.match(lastCard(bot).args.text, /^⚠️ Bale 6061 is on the road \(transfer R-TRF0\)\. Correct its number after it is received\./);
  assert.equal(sessionStore.get('777').step, 'number');

  seedNumber([], [{ requestId: 'SALEBBBB', aj: { action: 'sale_bundle', warehouse: 'Lagos', items: [{ type: 'than', packageNo: '6061', thanNo: 4, warehouse: 'Lagos' }] } }]);
  bot = createFakeBot();
  await openCard(bot, '6061 to 6106');
  assert.match(lastCard(bot).args.text, /^⚠️ Request R-SALE \(.+\) is waiting and names bale 6061\. Approve or reject it first, then correct the number\./);

  // A than of the bale on the road (status in_transit on the sheet).
  seedNumber();
  fakeSheets._store.get('Inventory').find((x) => x[0] === '6061' && x[5] === '4')[7] = 'in_transit';
  require(path.join(SRC, 'repositories/inventoryRepository')).invalidateCache();
  bot = createFakeBot();
  await openCard(bot, '6061 to 6106');
  assert.match(lastCard(bot).args.text, /^⚠️ Bale 6061 is on the road\. Correct its number after it is received\./);
});

test('EDB-2: photo not required → the card; Keep removes the change', async () => {
  seedNumber();
  const orig = settingsRepository.getAll;
  settingsRepository.getAll = async () => ({ EDIT_BALE_PHOTO_REQUIRED: '0' });
  try {
    const bot = createFakeBot();
    await openCard(bot, '6061 to 6106');
    assert.match(lastCard(bot).args.text, /Edit Bale 6061\*.*\n.*\nBale number: 6061 → \*6106\*\n/);
    assert.ok(kbTexts(bot).includes('✅ Send for approval (1)'));
    await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
    assert.ok(kbTexts(bot).includes('↩ Keep 6061'));
    await controller.handleCallbackQuery(bot, cb('edb:nk', '777'));
    assert.doesNotMatch(lastCard(bot).args.text, /Bale number:/);
    assert.equal(kbTexts(bot)[0], '🔢 Bale number');
    assert.ok(!kbTexts(bot).some((t) => /Send for approval/.test(t)));
  } finally { settingsRepository.getAll = orig; }
});

test('EDB-2: an edit with no number change keeps the old approval card byte for byte', async () => {
  const approvalCards = require(path.join(SRC, 'services/approvalCards'));
  const aj = {
    action: 'edit_bale', packageNo: '6061', design: '9043-A', shade: '6', warehouse: 'Kano office', arrivalBatch: 'Feb26',
    snapshot: [{ rowIndex: 2, packageNo: '6061', thanNo: 1, yards: 60, status: 'available', design: '9043-A', shade: '6', indent: 'ST/1321' }],
    edits: { header: {}, yards: { 2: 30 }, add: [] }, label_file_id: 'L',
  };
  assert.equal(await approvalCards.buildCardFromActionJSON(aj),
    '✏️ Edit bale 6061 · 9043-A · #6 · Kano office · 📦 Feb26\n#1: 60 → 30 yd\n1 thans · 60 yd → 1 thans · 30 yd\n📎 Label photo attached\nRe-checked against the live sheet at approval; refused if the bale moved.');
});
