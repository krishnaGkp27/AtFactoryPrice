'use strict';

/**
 * EDB-4 — the sale correction door inside ✏️ Edit Bale: the guards that
 * keep one Send to one request, the card on screen to the photo held, and
 * the refusals at the moment the pair is typed. Driven through the REAL
 * controller, as test/characterization/editBaleSaleMove.test.js does.
 * Spec: specs/EDB-4_SALE_ON_WRONG_BALE.md section 13.
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins).
 * Made-up buyers: Buyer One, Buyer Two.
 */

process.env.ADMIN_IDS = '777,888,999';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const md = require('../helpers/telegramMarkdown');

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];

const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1400', '', '9043-B', '9', String(than), String(yards),
  o.status || 'available', 'Kano office', '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const sold = (pkg, than, buyer, day, o = {}) => inv(pkg, than, 30, { ...o, status: 'sold', soldTo: buyer, soldDate: day });
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', '2026-02-02', baleNo, '9043-B', '9', 'Feb26',
  o.thans || 1, 'available @ Kano office', o.to || 'available @ Kano office', kind, '', 'system', o.current ? 'YES' : '',
];

const W_ROWS = () => [
  sold('6147', 1, 'Buyer One', '2026-02-27'),
  sold('6147', 2, 'Buyer Two', '2026-08-06'),
  sold('6147', 3, 'Buyer Two', '2026-07-13'),
  sold('6147', 4, 'Buyer Two', '2026-08-18'),
  inv('6147', 5, 30),
];
const R_ROWS = () => [1, 2, 3, 4, 5].map((k) => inv('6148', k, 30));
const HISTORY = () => [
  move('6147', 'receive', { thans: 5 }),
  move('6148', 'receive', { thans: 5, current: true }),
  move('6147', 'sale', { at: '2026-02-27T10:00:00.000Z', to: 'sold @ Kano office' }),
  move('6147', 'sale', { at: '2026-08-18T10:00:00.000Z', to: 'sold @ Kano office', current: true }),
];

const fakeSheets = createFakeSheets({ Inventory: [INV_HEADER], BaleMovements: [MOVE_HEADER], ApprovalQueue: [QUEUE_HEADER], AuditLog: [['Timestamp', 'EventType', 'Payload', 'User']] });
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: { 777: 'Krishna', 888: 'Musa', 999: 'Office' }[id] || `User${id}` });
settingsRepository.getAll = async () => ({});

function seed({ inventory, moves, queue = [] } = {}) {
  fakeSheets._store.set('Inventory', [INV_HEADER, ...(inventory || [...W_ROWS(), ...R_ROWS()])]);
  fakeSheets._store.set('BaleMovements', [MOVE_HEADER, ...(moves || HISTORY())]);
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER, ...queue]);
  inventoryRepository.invalidateCache();
}
const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const photo = (fileId, uniq = fileId) => ({ from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: `${fileId}_s`, file_unique_id: `${uniq}_s` }, { file_id: fileId, file_unique_id: uniq }] });
const flat = (kb) => (kb ? kb.inline_keyboard.flat() : []);
const session = () => sessionStore.get('777');
const queueRows = () => fakeSheets._store.get('ApprovalQueue').slice(1);
const shown = (bot) => md.parse(lastCard(bot).args.text).text;
const PROMPT_REFUSED = '✏️ Bale 6147 — bale number\nNow: 6147\n\nType the number printed on the bale.';

async function typeAtEntry(bot, typed, uid = '777') {
  sessionStore.clear(uid);
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', uid));
  await controller.handleMessage(bot, msg(typed, uid));
}
async function readyToSend(bot) {
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleFileMessage(bot, photo('PH6147', 'U6147'));
  assert.equal(session().mv.ask, '');
}
const approvalCardsTo = (bot, admin, from = 0) => bot.calls.slice(from)
  .filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === admin && /Approval required/.test(c.args.text || ''));
const photosTo = (bot, admin, fileId, from = 0) => bot.calls.slice(from)
  .filter((c) => c.method === 'sendPhoto' && String(c.args.chatId) === admin && c.args.photo === fileId);

/* ── 3 · the switch's reason follows a than listed twice ─────────────── */

test('3 · the open bale has a sold than and a than listed twice: the correction\'s two sentences, then "A switch is not possible either:"', async () => {
  seed({ inventory: [...W_ROWS(), inv('6147', 5, 30, { uid: 'BAL-20260201-6147-5b' }), ...R_ROWS()] });
  const bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.equal(shown(bot), [
    '⚠️ 6147 lists than 5 twice.',
    'This door needs each than once.',
    'A switch is not possible either: a than of 6147 was sold. It needs two bales nothing was ever sold from.',
    '',
    PROMPT_REFUSED,
  ].join('\n'));
  assert.equal(session().mv, undefined);
  assert.equal(queueRows().length, 0);
});

/* ── 4 · a number stored two ways is said when the pair is typed ─────── */

test('4 · 6148 stored in two forms on the sheet: the refusal shows at once, in place of the card; no card is drawn', async () => {
  // Than 2 of 6148 holds the number as a number; the others hold it as text.
  const r = R_ROWS();
  r[1][0] = 6148;
  seed({ inventory: [...W_ROWS(), ...r] });
  const bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.equal(shown(bot), [
    '⚠️ The number of bale 6148 is stored in two forms on the sheet (rows 7, 8).',
    'Make them the same in the sheet first.',
    '',
    PROMPT_REFUSED,
  ].join('\n'));
  assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'), 'no correction card');
  assert.equal(session().mv, undefined);
  assert.equal(session().step, 'number');
  assert.equal(queueRows().length, 0);
});

/* ── 5 · a number correction accepted earlier is dropped ─────────────── */

test('5 · a free number accepted, then the pair typed: Back to card shows no pending number change and nothing to send', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '6147');
  assert.equal(session().step, 'card');
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  await controller.handleMessage(bot, msg('6150'));
  assert.equal(session().edits.number, '6150', 'the free number is accepted as a correction');
  await controller.handleMessage(bot, msg('6147 to 6148'));
  assert.match(shown(bot), /^🧾 Sale entered on the wrong bale\n/, 'the correction card opens');
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  assert.equal(session().step, 'card');
  assert.equal(session().mv, undefined);
  assert.equal(session().edits.number, undefined, 'the number correction was dropped');
  const text = shown(bot);
  assert.ok(!text.includes('6150'), `the card names no new number:\n${text}`);
  assert.match(text, /\n0 change\(s\) pending$/);
  assert.ok(!flat(lastCard(bot).args.opts.reply_markup).some((b) => b.callback_data === 'edb:send'), 'nothing can be sent');
});

/* ── 6 · two Send taps at the same moment ────────────────────────────── */

test('6 · two Send taps at once: one request, one card and one photo per other admin; the asker\'s screen reads Submitted', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const n0 = bot.calls.length;
  // The first tap is held just after its request was raised, while it sends
  // the photo; the second tap lands then (both are awaited with Promise.all).
  const approvalCards = require(path.join(SRC, 'services/approvalCards'));
  const realForward = approvalCards.forwardAttachmentsToAdmins;
  let release;
  const gate = new Promise((r) => { release = r; });
  let reached;
  const atForward = new Promise((r) => { reached = r; });
  let held = false;
  approvalCards.forwardAttachmentsToAdmins = async (...a) => {
    if (!held) { held = true; reached(); await gate; }
    return realForward.apply(approvalCards, a);
  };
  let secondDrew = null;
  try {
    await Promise.all([
      controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777')),
      (async () => {
        await atForward;
        const n1 = bot.calls.length;
        await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
        secondDrew = bot.calls.slice(n1).filter((c) => ['sendMessage', 'editMessageText', 'sendPhoto'].includes(c.method));
        release();
      })(),
    ]);
  } finally {
    release();
    approvalCards.forwardAttachmentsToAdmins = realForward;
  }
  assert.deepEqual(secondDrew.map((c) => c.method), [], 'the second tap, while the first is sending, draws and sends nothing');
  assert.equal(queueRows().length, 1, 'exactly one request');
  for (const admin of ['888', '999']) {
    assert.equal(approvalCardsTo(bot, admin, n0).length, 1, `admin ${admin}: one approval card`);
    assert.equal(photosTo(bot, admin, 'PH6147', n0).length, 1, `admin ${admin}: the photo once`);
  }
  const mine = bot.calls.slice(n0).filter((c) => (c.method === 'sendMessage' && String(c.args.chatId) === '777')
    || (c.method === 'editMessageText' && String(c.args.opts && c.args.opts.chat_id) === '777'));
  assert.match(mine.pop().args.text, /^⏳ \*Submitted for approval\*/);
  assert.equal(session(), null, 'the session is cleared');
});

/* ── 7 · a photo replaced while Send reads ───────────────────────────── */

test('7 · the photo is replaced while Send is reading: the older Send sends nothing; the card with the new photo stays', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const real = approvalQueueRepository.getAllPending;
  let release;
  const gate = new Promise((r) => { release = r; });
  let reached;
  const atRead = new Promise((r) => { reached = r; });
  let armed = true;
  approvalQueueRepository.getAllPending = async (...a) => {
    if (armed) { armed = false; reached(); await gate; }
    return real.apply(approvalQueueRepository, a);
  };
  let sending;
  try {
    sending = controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
    await atRead;
    await controller.handleCallbackQuery(bot, cb('edb:mvp', '777'));
    await controller.handleFileMessage(bot, photo('PH-NEW', 'U-NEW'));
    assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'PH-NEW', kind: 'photo' }]);
    const n1 = bot.calls.length;
    release();
    await sending;
    assert.equal(queueRows().length, 0, 'the older Send raised nothing');
    assert.equal(bot.calls.slice(n1).filter((c) => c.method === 'sendPhoto').length, 0, 'no photo sent to anyone');
    assert.match(shown(bot), /^🧾 Sale entered on the wrong bale\n[\s\S]*\n📷 6147 ✅$/, 'the card with the new photo is on screen');
    assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'PH-NEW', kind: 'photo' }]);
  } finally {
    release();
    approvalQueueRepository.getAllPending = real;
  }
});

/* ── 8 · a buyer changed on the sheet since the card was drawn ───────── */

test('8 · the buyer of a sold than changed since the card: nothing raised; the card is drawn again with the new buyer', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const r1 = fakeSheets._store.get('Inventory').find((x) => x[0] === '6147' && x[5] === '1');
  r1[11] = 'Buyer Three';
  inventoryRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(queueRows().length, 0, 'nothing raised');
  assert.equal(bot.callsTo('sendPhoto').length, 0);
  const text = shown(bot);
  assert.ok(text.endsWith('\n\n⚠️ The sheet changed since this card was drawn. Check it and send again.'), text);
  assert.ok(text.includes('1. 27-Feb-2026 · Buyer Three · than 1 · 30 yd'), text);
  assert.ok(!text.includes('Buyer One'), text);
});
