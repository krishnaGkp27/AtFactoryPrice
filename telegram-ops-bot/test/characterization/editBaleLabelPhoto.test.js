'use strict';

/**
 * FIX-EDBPHOTO (EDB-3 spec §13, first bullet) — a bale edit's label picture
 * reaches the other admin whichever way it was sent, and can be opened again.
 *
 * Before the fix a label sent as a FILE (📎 → File, the SHP-1 habit) reached
 * no admin at all: the Send handed only a PHOTO-kind label to the admins'
 * preview. And once sent, no screen showed the picture again: the 🛂 inbox
 * and the hourly reminder printed only "📎 Label photo attached".
 *
 * Driven through the REAL controller, as editBaleFlow.test.js is.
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
const row = (pkg, than, yards) => [pkg, 'ST/1321', '', '9043-A', '6', String(than), String(yards), 'available', 'Kano office',
  '3500', '2026-02-10', '', '', '', '', '', 'fabric', `BAL-20260210-${pkg}-${than}`, '2026-02-10', '', '', 'Feb26', ''];
const AQ = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'];

const fakeSheets = createFakeSheets({
  // One bale per test, so no test's waiting request holds another's bale.
  Inventory: [HEADER,
    row('7101', 1, 30), row('7101', 2, 30),
    row('7102', 1, 30), row('7102', 2, 30),
    row('7103', 1, 30), row('7103', 2, 30)],
  ApprovalQueue: [AQ],
});
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const inbox = require(path.join(SRC, 'flows/approvalsInboxFlow'));
const reminder = require(path.join(SRC, 'services/approvalReminder'));

auditLogRepository.append = async () => {};
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `User${id}` });
settingsRepository.getAll = async () => ({ APPROVAL_REMINDER_HOURS: 6 });

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const rowOf = (pkg, than) => fakeSheets._store.get('Inventory').findIndex((x) => x[0] === pkg && x[5] === String(than)) + 1;
const flatKb = (c) => ((c && c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard) || []).flat();
function lastKbRows(bot) {
  const withKb = bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method) && c.args.opts && c.args.opts.reply_markup);
  const last = withKb[withKb.length - 1];
  return last ? last.args.opts.reply_markup.inline_keyboard : [];
}

/** Open the bale, change than 1 to 25 yd, attach the label, Send. */
async function editAndSend(bot, pkg, label) {
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg(pkg));
  const r1 = rowOf(pkg, 1);
  await controller.handleCallbackQuery(bot, cb(`edb:t:${r1}`, '777'));
  await controller.handleCallbackQuery(bot, cb(`edb:y:${r1}:25`, '777'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, ...label });
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  const req = (await approvalQueueRepository.getAllPending())
    .find((p) => p.actionJSON && p.actionJSON.action === 'edit_bale' && p.actionJSON.packageNo === pkg);
  assert.ok(req, `an edit_bale request for ${pkg} is queued`);
  return req;
}

const isCardTo = (c, id) => c.method === 'sendMessage' && String(c.args.chatId) === id && /Approval required/.test(c.args.text || '');

test('(a)+(c) a label sent as a File reaches the other admin as a document, before the card; never the requester', async () => {
  const bot = createFakeBot();
  const req = await editAndSend(bot, '7101', { document: { file_id: 'LBL_FILE', mime_type: 'image/jpeg' } });
  assert.equal(req.actionJSON.label_file_id, 'LBL_FILE');
  assert.equal(req.actionJSON.label_file_kind, 'document');

  const docIdx = bot.calls.findIndex((c) => c.method === 'sendDocument' && String(c.args.chatId) === '888' && c.args.doc === 'LBL_FILE');
  const cardIdx = bot.calls.findIndex((c) => isCardTo(c, '888'));
  assert.ok(docIdx >= 0, 'the File-sent label reaches the other admin');
  assert.ok(cardIdx >= 0, 'the other admin gets the card');
  assert.ok(docIdx < cardIdx, 'the picture comes before the card');
  assert.equal(bot.calls[docIdx].args.opts.caption, '📎 Label of bale 7101 — the evidence for this edit');
  assert.equal(bot.calls.filter((c) => c.method === 'sendDocument' && c.args.doc === 'LBL_FILE').length, 1, 'sent once');
  assert.ok(!bot.calls.some((c) => ['sendPhoto', 'sendDocument'].includes(c.method) && String(c.args.chatId) === '777'
    && [c.args.doc, c.args.photo].includes('LBL_FILE')), 'the requester is never sent their own picture');
});

test('(b)+(c) a label sent as a photo still reaches the other admin as a photo, once, before the card', async () => {
  const bot = createFakeBot();
  const req = await editAndSend(bot, '7102', { photo: [{ file_id: 'P_s' }, { file_id: 'P_L' }] });
  assert.equal(req.actionJSON.label_file_kind, 'photo');
  const photos = bot.calls.filter((c) => c.method === 'sendPhoto' && c.args.photo === 'P_L');
  assert.equal(photos.length, 1, 'once');
  assert.equal(String(photos[0].args.chatId), '888');
  assert.equal(photos[0].args.opts.caption, '📎 Label of bale 7102 — the evidence for this edit');
  assert.ok(bot.calls.indexOf(photos[0]) < bot.calls.findIndex((c) => isCardTo(c, '888')), 'before the card');
  assert.ok(!bot.calls.some((c) => c.method === 'sendDocument' && c.args.doc === 'P_L'), 'never also as a document');
});

/** Open the 📦 Stock intake group of the inbox and the one item in it. */
async function openInboxItem(bot) {
  sessionStore.clear('888');
  await inbox.start(bot, '888', '888', null);
  await inbox.handleCallback(bot, cb('abx:cat:intake', '888'));
  const item = lastKbRows(bot).flat().find((b) => String(b.callback_data).startsWith('abx:i:'));
  assert.ok(item, 'the edit is listed');
  await inbox.handleCallback(bot, cb(item.callback_data, '888'));
}

test('(d) the inbox card of a waiting edit offers 📎 Label photo, and the tap delivers it (photo and file)', async () => {
  const orig = approvalQueueRepository.getAllPending;
  for (const [kind, method, field] of [['photo', 'sendPhoto', 'photo'], ['document', 'sendDocument', 'doc']]) {
    const aj = {
      action: 'edit_bale', packageNo: '7103', warehouse: 'Kano office', design: '9043-A', shade: '6',
      snapshot: [], edits: { thans: {}, add: [], header: {} }, label_file_id: `LBL_${kind}`, label_file_kind: kind,
      summary: { before: { count: 2, yards: 60 }, after: { count: 2, yards: 55 }, changeCount: 1 },
    };
    const live = { requestId: `EB-${kind}`, user: '777', status: 'pending', createdAt: new Date(Date.now() - 3600e3).toISOString(), actionJSON: aj };
    approvalQueueRepository.getAllPending = async () => [live];
    const origGet = approvalQueueRepository.getByRequestId;
    approvalQueueRepository.getByRequestId = async () => live;
    try {
      const bot = createFakeBot();
      await openInboxItem(bot);
      const chips = lastKbRows(bot).flat().filter((b) => String(b.callback_data).startsWith('abx:doc:'));
      assert.equal(chips.length, 1, `one picture chip (${kind})`);
      assert.equal(chips[0].text, '📎 Label photo');
      assert.match(chips[0].callback_data, /^abx:doc:\d+$/, 'the first picture keeps the plain callback');
      await inbox.handleCallback(bot, cb(chips[0].callback_data, '888'));
      const sent = bot.calls.filter((c) => c.method === method).pop();
      assert.ok(sent, `delivered with ${method}`);
      assert.equal(sent.args[field], `LBL_${kind}`);
      assert.equal(bot.calls.filter((c) => ['sendPhoto', 'sendDocument'].includes(c.method)).length, 1, 'no refused attempt first');
    } finally {
      approvalQueueRepository.getAllPending = orig;
      approvalQueueRepository.getByRequestId = origGet;
      sessionStore.clear('888');
    }
  }
});

test('(d) a DECIDED edit\'s record offers the same chip, on its own row', async () => {
  const orig = approvalQueueRepository.getAllPending;
  const origGet = approvalQueueRepository.getByRequestId;
  const aj = {
    action: 'edit_bale', packageNo: '7103', warehouse: 'Kano office', design: '9043-A', shade: '6',
    snapshot: [], edits: { thans: {}, add: [], header: {} }, label_file_id: 'LBL_DONE', label_file_kind: 'document',
    summary: { before: { count: 2, yards: 60 }, after: { count: 2, yards: 55 }, changeCount: 1 },
  };
  const snap = { requestId: 'EB-DONE', user: '777', status: 'pending', createdAt: new Date(Date.now() - 3600e3).toISOString(), actionJSON: aj };
  approvalQueueRepository.getAllPending = async () => [snap];
  approvalQueueRepository.getByRequestId = async () => ({ ...snap, status: 'approved', approver: 'User888', resolvedAt: new Date().toISOString() });
  try {
    const bot = createFakeBot();
    await openInboxItem(bot);
    const row = lastKbRows(bot).find((r) => r.some((b) => String(b.callback_data).startsWith('abx:doc:')));
    assert.ok(row, 'the record offers the label');
    assert.deepEqual(row.map((b) => b.text), ['📎 Label photo']);
    await inbox.handleCallback(bot, cb(row[0].callback_data, '888'));
    assert.equal(bot.calls.filter((c) => c.method === 'sendDocument').pop().args.doc, 'LBL_DONE');
  } finally {
    approvalQueueRepository.getAllPending = orig;
    approvalQueueRepository.getByRequestId = origGet;
    sessionStore.clear('888');
  }
});

test('a second attachment rides abx:doc:<idx>:<n>, and an unknown n opens nothing', async () => {
  const orig = approvalQueueRepository.getAllPending;
  const origGet = approvalQueueRepository.getByRequestId;
  // A shape no door writes today: a bill AND a label, to pin the two-chip grammar.
  const live = { requestId: 'TWO', user: '4242', status: 'pending', createdAt: new Date(Date.now() - 3600e3).toISOString(),
    actionJSON: { action: 'edit_bale', packageNo: '7103', warehouse: 'Kano office', snapshot: [], edits: { thans: {}, add: [], header: {} },
      sale_doc_file_id: 'BILL2', sale_doc_type: 'photo', label_file_id: 'LBL2', label_file_kind: 'photo',
      summary: { before: { count: 2, yards: 60 }, after: { count: 2, yards: 55 }, changeCount: 1 } } };
  approvalQueueRepository.getAllPending = async () => [live];
  approvalQueueRepository.getByRequestId = async () => live;
  try {
    const bot = createFakeBot();
    await openInboxItem(bot);
    const chips = lastKbRows(bot).flat().filter((b) => String(b.callback_data).startsWith('abx:doc:'));
    assert.deepEqual(chips.map((b) => b.text), ['📄 Sales bill', '📎 Label photo']);
    assert.match(chips[0].callback_data, /^abx:doc:\d+$/);
    assert.equal(chips[1].callback_data, `${chips[0].callback_data}:1`);
    await inbox.handleCallback(bot, cb(chips[1].callback_data, '888'));
    assert.equal(bot.calls.filter((c) => c.method === 'sendPhoto').pop().args.photo, 'LBL2');
    const before = bot.calls.length;
    await inbox.handleCallback(bot, cb(`${chips[0].callback_data}:7`, '888'));
    assert.ok(!bot.calls.slice(before).some((c) => ['sendPhoto', 'sendDocument'].includes(c.method)), 'nothing sent for a missing entry');
  } finally {
    approvalQueueRepository.getAllPending = orig;
    approvalQueueRepository.getByRequestId = origGet;
    sessionStore.clear('888');
  }
});

test('(e) a sale with a bill still shows exactly one chip, with today\'s text and callback', async () => {
  const orig = approvalQueueRepository.getAllPending;
  const live = {
    requestId: 'S-BILL', user: '4242', status: 'pending', createdAt: new Date(Date.now() - 3600e3).toISOString(),
    actionJSON: { action: 'sale_bundle', customer: 'ABBA', items: [], sale_doc_file_id: 'BILL1', sale_doc_type: 'document' },
  };
  approvalQueueRepository.getAllPending = async () => [live];
  const origGet = approvalQueueRepository.getByRequestId;
  approvalQueueRepository.getByRequestId = async () => live;
  try {
    const bot = createFakeBot();
    sessionStore.clear('888');
    await inbox.start(bot, '888', '888', null);
    await inbox.handleCallback(bot, cb('abx:cat:sales', '888'));
    const item = lastKbRows(bot).flat().find((b) => String(b.callback_data).startsWith('abx:i:'));
    await inbox.handleCallback(bot, cb(item.callback_data, '888'));
    const rows = lastKbRows(bot);
    const chipRows = rows.filter((r) => r.some((b) => String(b.callback_data).startsWith('abx:doc:')));
    assert.equal(chipRows.length, 1);
    const chips = chipRows[0].filter((b) => String(b.callback_data).startsWith('abx:doc:'));
    assert.deepEqual(chips.map((b) => b.text), ['📄 Sales bill']);
    assert.equal(chips[0].callback_data, `abx:doc:${item.callback_data.slice('abx:i:'.length)}`);
  } finally {
    approvalQueueRepository.getAllPending = orig;
    approvalQueueRepository.getByRequestId = origGet;
    sessionStore.clear('888');
  }
});

test('(f) the hourly reminder re-sends a waiting edit\'s label to the same admins', async () => {
  const orig = approvalQueueRepository.getAllPending;
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  approvalQueueRepository.getAllPending = async () => [
    { requestId: 'EB-REM', user: '777', status: 'pending', createdAt: new Date(NOW - 3600e3).toISOString(), riskReason: 'dual_admin_required',
      actionJSON: { action: 'edit_bale', packageNo: '7103', warehouse: 'Kano office', design: '9043-A', snapshot: [], edits: { thans: {}, add: [], header: {} },
        label_file_id: 'LBL_REM', label_file_kind: 'document', summary: { before: { count: 2, yards: 60 }, after: { count: 2, yards: 55 }, changeCount: 1 } } },
  ];
  try {
    reminder._resetForTests();
    const bot = createFakeBot();
    const sent = await reminder.sweep(bot, { now: NOW });
    assert.equal(sent, 1);
    const docs = bot.calls.filter((c) => c.method === 'sendDocument' && c.args.doc === 'LBL_REM');
    assert.deepEqual(docs.map((c) => String(c.args.chatId)), ['888'], 'to the admin the card went to, never the requester');
    assert.equal(docs[0].args.opts.caption, '📎 Label of bale 7103 for request EB-REM');
    assert.ok(bot.calls.some((c) => isCardTo(c, '888')), 'the card itself is re-sent too');
  } finally {
    approvalQueueRepository.getAllPending = orig;
  }
});

test('docPeeks: [] or one entry for every one-picture shape, exactly as docPeek', () => {
  const { docPeek, docPeeks } = inbox._internals;
  const shapes = [
    {},
    { sale_doc_file_id: 'A', sale_doc_type: 'photo' },
    { sale_doc_file_id: 'A', sale_doc_type: 'document' },
    { return_photo_file_id: 'B' },
    { return_photo_file_id: 'B', return_photo_type: 'document' },
    { bill_file_id: 'C' },
    { bill_file_id: 'C', bill_file_type: 'document' },
    { card_file_id: 'D' },
    { card_file_id: 'D', card_file_type: 'document' },
    { sale_doc_file_id: 'A', return_photo_file_id: 'B', bill_file_id: 'C' },
  ];
  for (const aj of shapes) {
    const one = docPeek(aj);
    assert.deepEqual(docPeeks(aj), one ? [one] : [], JSON.stringify(aj));
  }
  assert.deepEqual(docPeeks(null), []);
  assert.equal(docPeek(null), null);
  assert.deepEqual(docPeeks({ label_file_id: 'L', label_file_kind: 'document' }), [{ fileId: 'L', label: '📎 Label photo', asPhoto: false }]);
  assert.deepEqual(docPeek({ label_file_id: 'L', label_file_kind: 'photo' }), { fileId: 'L', label: '📎 Label photo', asPhoto: true });
  // approvalCards is untouched: the card still says the label is attached.
  assert.equal(typeof approvalCards.buildCardFromActionJSON, 'function');
});
