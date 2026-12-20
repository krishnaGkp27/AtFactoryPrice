'use strict';

/**
 * EDB-4 — the sale correction door inside ✏️ Edit Bale ("a sale entered on
 * the wrong bale"), driven through the REAL controller (taps, typed text,
 * photos and files), up to and including ✅ Send for approval. The approval
 * itself is covered by test/unit/services/baleSaleMove.test.js.
 *
 * Spec: specs/EDB-4_SALE_ON_WRONG_BALE.md sections 4, 7, 8 and 13 (the card
 * the owner signed off, word for word, with nothing above it; one photo;
 * Send; the refusal in two short sentences in place of the card).
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 4242 (employee).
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

/** One Inventory row (one than), as test/unit/services/baleSaleMove.test.js builds it. */
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1400', '', o.design || '9043-B', o.shade === undefined ? '9' : o.shade, String(than), String(yards),
  o.status || 'available', o.wh || 'Kano office', '1450', '2026-02-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-02-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20260201-${pkg}-${than}`,
  '2026-02-01', 'GRN-7', '', 'Feb26', '',
];
const sold = (pkg, than, buyer, day, o = {}) => inv(pkg, than, o.yards || 30, { ...o, status: 'sold', soldTo: buyer, soldDate: day });
const move = (baleNo, kind, o = {}) => [
  o.at || '2026-02-02T09:00:00.000Z', '2026-02-02', baleNo, '9043-B', '9', 'Feb26',
  o.thans || 1, 'available @ Kano office', o.to || 'available @ Kano office', kind, '', 'system', o.current ? 'YES' : '',
];

/** W 6147: thans 1 to 4 sold, than 5 on the shelf. R 6148: whole on the shelf. */
const W_ROWS = (b1 = 'Buyer One', b2 = 'Buyer Two') => [
  sold('6147', 1, b1, '2026-02-27'),
  sold('6147', 2, b2, '2026-08-06'),
  sold('6147', 3, b2, '2026-07-13'),
  sold('6147', 4, b2, '2026-08-18'),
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
const movesRepo = require(path.join(SRC, 'repositories/baleMovementsRepository'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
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
const photo = (fileId, uniq = fileId, extra = {}) => ({ from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: `${fileId}_s`, file_unique_id: `${uniq}_s` }, { file_id: fileId, file_unique_id: uniq }], ...extra });
const doc = (fileId, uniq = fileId, mime = 'image/jpeg') => ({ from: { id: '777' }, chat: { id: '777' }, document: { file_id: fileId, file_unique_id: uniq, mime_type: mime, file_name: 'bale.jpg' } });
const flat = (kb) => (kb ? kb.inline_keyboard.flat() : []);
const kbRows = (bot) => lastCard(bot).args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const session = () => sessionStore.get('777');
const queueRows = () => fakeSheets._store.get('ApprovalQueue').slice(1);
const waiting = (requestId, aj) => [requestId, '4242', JSON.stringify(aj), 'x', 'pending', '2026-12-15T10:00:00.000Z', '', ''];
/** The text a person reads (Markdown escapes taken out). */
const shown = (bot) => md.parse(lastCard(bot).args.text).text;

/** The card the owner signed off (spec section 13), for these buyers. */
function card({ b1 = 'Buyer One', b2 = 'Buyer Two', have = false, ask = true, wNow = '6147 · 4 thans sold · 1 on the shelf', rAfter = '6148 · 4 thans sold · 1 on the shelf', wAfter = '6147 · 5 thans on the shelf · 150 yd', sales } = {}) {
  return [
    '🧾 Sale entered on the wrong bale',
    '🏭 Kano office · 🚢 Feb26',
    '9043-B · Shade 9',
    '',
    'Now',
    wNow,
    '6148 · 5 thans on the shelf · 150 yd',
    '',
    'After',
    rAfter,
    wAfter,
    '',
    'Sales that move to 6148',
    ...(sales || [
      `1. 27-Feb-2026 · ${b1} · than 1 · 30 yd`,
      `2. 06-Aug-2026 · ${b2} · than 2 · 30 yd`,
      `3. 13-Jul-2026 · ${b2} · than 3 · 30 yd`,
      `4. 18-Aug-2026 · ${b2} · than 4 · 30 yd`,
    ]),
    '',
    'Customers, dates, rates and invoices stay as they are.',
    'Stock totals do not change.',
    '',
    `📷 6147 ${have ? '✅' : '❗'}`,
    ...(ask ? ['Send a photo of bale 6147: still packed, with its label.'] : []),
  ].join('\n');
}
const FIRST_KB = [['⬅ Back to card|edb:card', '❌ Cancel|edb:cancel']];
const HELD_KB = [['✅ Send for approval|edb:mvs:6147:6148'], ['📷 Replace photo|edb:mvp', '❌ Cancel|edb:cancel']];
const TODAY_6148 = '6148 is already in the sheet: Kano office, design 9043-B, shade 9, container Feb26, on the shelf. A bale number is used once.';
const PROMPT_REFUSED = '✏️ Bale 6147 — bale number\nNow: 6147\n\nType the number printed on the bale.';
const MV_UNREADABLE = 'Could not check the sheet, the open requests and the bale history just now.\nTry again in a minute.';

/** Open ✏️ Edit Bale as Krishna and type `typed`. */
async function typeAtEntry(bot, typed, uid = '777') {
  sessionStore.clear(uid);
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', uid));
  await controller.handleMessage(bot, msg(typed, uid));
}
/** Open bale 6147, tap 🔢 Bale number, type `typed`. */
async function typeAtNumberStep(bot, typed) {
  await typeAtEntry(bot, '6147');
  assert.equal(session().step, 'card');
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  await controller.handleMessage(bot, msg(typed));
}
async function readyToSend(bot) {
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleFileMessage(bot, photo('PH6147', 'U6147'));
  assert.equal(session().mv.ask, '');
}

/* ── a · the card opens from the typed pair ──────────────────────────── */

for (const door of ['entry', 'number step']) {
  test(`a · ${door}: the correction card opens at once, word for word, nothing above it`, async () => {
    seed();
    const bot = md.strict(createFakeBot());
    if (door === 'entry') await typeAtEntry(bot, '6147 to 6148');
    else await typeAtNumberStep(bot, '6148');
    assert.equal(shown(bot), card(), 'the whole card, with nothing above its first line');
    assert.equal(lastCard(bot).args.opts.parse_mode, 'Markdown');
    assert.deepEqual(kbRows(bot), FIRST_KB);
    assert.equal(session().step, 'photo');
    assert.equal(session().ttlMs, 60 * 60 * 1000);
    assert.equal(session().sw, undefined);
    assert.equal(session().mv.aj.action, 'move_bale_sales');
    assert.equal(queueRows().length, 0, 'typing the pair sends nothing');
    assert.ok(!bot.allText().includes('A switch is not possible'), 'the switch sentence is not shown');
    assert.ok(!bot.allText().includes('A bale number is used once'), 'the number-correction sentence is not shown');
  });
}

/* ── b · the photo ───────────────────────────────────────────────────── */

test('b · one photo: the card ends 📷 6147 ✅ with Send, Replace and Cancel; a further picture needs Replace', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleFileMessage(bot, photo('PH6147', 'U6147'));
  assert.equal(shown(bot), card({ have: true, ask: false }));
  assert.ok(shown(bot).endsWith('\n📷 6147 ✅'));
  assert.deepEqual(kbRows(bot), HELD_KB);
  assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'PH6147', kind: 'photo' }]);
  assert.equal(session().step, 'photo');

  // A further picture without Replace is not taken.
  await controller.handleFileMessage(bot, photo('PH-EXTRA', 'U-EXTRA'));
  assert.equal(shown(bot), `${card({ have: true, ask: false })}\n\n📷 The photo is held. To change it, tap Replace photo first.`);
  assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'PH6147', kind: 'photo' }]);

  // Replace asks again; the held photo stays until a new one arrives.
  await controller.handleCallbackQuery(bot, cb('edb:mvp', '777'));
  assert.equal(shown(bot), card({ have: true, ask: true }));
  assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'PH6147', kind: 'photo' }]);
  assert.ok(flat(lastCard(bot).args.opts.reply_markup).some((b) => b.callback_data === 'edb:mvs:6147:6148'), 'Send stays while the photo is held');
  // A PDF is refused.
  await controller.handleFileMessage(bot, doc('PDF1', 'UPDF', 'application/pdf'));
  assert.equal(shown(bot), `${card({ have: true, ask: true })}\n\n⚠️ Send a picture of the bale (a photo or an image file).`);
  // An image sent as a File is taken and replaces the photo.
  await controller.handleFileMessage(bot, doc('DOC6147', 'UDOC'));
  assert.equal(shown(bot), card({ have: true, ask: false }));
  assert.deepEqual(kbRows(bot), HELD_KB);
  assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'DOC6147', kind: 'document' }]);
});

test('b · a File image is taken as the first picture; a PDF is refused', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleFileMessage(bot, doc('PDF1', 'UPDF', 'application/pdf'));
  assert.equal(shown(bot), `${card()}\n\n⚠️ Send a picture of the bale (a photo or an image file).`);
  assert.deepEqual(session().mv.aj.photos, []);
  await controller.handleFileMessage(bot, doc('DOC6147', 'UDOC'));
  assert.equal(shown(bot), card({ have: true, ask: false }));
  assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'DOC6147', kind: 'document' }]);
});

test('b · an album is refused once per album; neither picture is taken', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '6147 to 6148');
  const n0 = bot.calls.length;
  await controller.handleFileMessage(bot, photo('ALB1', 'UA1', { media_group_id: 'G1' }));
  await controller.handleFileMessage(bot, photo('ALB2', 'UA2', { media_group_id: 'G1' }));
  const drawn = bot.calls.slice(n0).filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
  assert.equal(drawn.length, 1, 'one answer for the album');
  assert.equal(md.parse(drawn[0].args.text).text, `${card()}\n\n⚠️ Send one photo: bale 6147, still packed, with its label.`);
  assert.deepEqual(session().mv.aj.photos, []);
  await controller.handleFileMessage(bot, photo('PH6147', 'U6147'));
  assert.deepEqual(session().mv.aj.photos, [{ bale: '6147', file_id: 'PH6147', kind: 'photo' }]);
});

/* ── c · Send ────────────────────────────────────────────────────────── */

test('c · Send: one move_bale_sales request; the photo then the card to every other admin; the asker\'s card; the session cleared', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const n0 = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  const rows = queueRows();
  assert.equal(rows.length, 1, 'exactly one request');
  const requestId = rows[0][0];
  const aj = JSON.parse(rows[0][2]);
  assert.equal(rows[0][4], 'pending');
  assert.equal(aj.action, 'move_bale_sales');
  assert.equal(aj.requestedBy, '777');
  assert.equal(aj.warehouse, 'Kano office');
  assert.deepEqual(aj.packageNos, ['6147', '6148']);
  assert.deepEqual(aj.photos, [{ bale: '6147', file_id: 'PH6147', kind: 'photo' }]);
  assert.deepEqual(aj.pairs, [1, 2, 3, 4].map((k) => ({ than: k, a: 1 + k, b: 6 + k })));
  assert.deepEqual(aj.a.rows.map((r) => [r.rowIndex, r.thanNo, r.status, r.soldTo]), [
    [2, 1, 'sold', 'Buyer One'], [3, 2, 'sold', 'Buyer Two'], [4, 3, 'sold', 'Buyer Two'], [5, 4, 'sold', 'Buyer Two'], [6, 5, 'available', ''],
  ]);
  assert.deepEqual(aj.b.rows.map((r) => [r.rowIndex, r.thanNo, r.status]), [7, 8, 9, 10, 11].map((i) => [i, i - 6, 'available']));
  assert.equal(aj.a.packageNo, '6147');
  assert.equal(aj.b.packageNo, '6148');

  const after = bot.calls.slice(n0);
  const summary = [card({ have: true, ask: false }).split('\n\n📷')[0], '',
    '📷 Photo above: bale 6147, still packed.',
    'Checked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.'].join('\n');
  for (const admin of ['888', '999']) {
    const iPh = after.findIndex((c) => c.method === 'sendPhoto' && String(c.args.chatId) === admin && c.args.photo === 'PH6147');
    const iCard = after.findIndex((c) => c.method === 'sendMessage' && String(c.args.chatId) === admin && /Approval required/.test(c.args.text));
    assert.ok(iPh >= 0 && iCard >= 0, `admin ${admin} gets the photo and the card`);
    assert.ok(iPh < iCard, `admin ${admin}: the photo first`);
    assert.equal(after[iPh].args.opts.caption, '📷 Bale 6147, still packed: for the sales of 6147 that move to 6148');
    const text = after[iCard].args.text.replace(/\\/g, '');
    assert.ok(text.startsWith(`🔔 *Approval required* · ${approvalCards.shortRequestRef(requestId)}\nFrom: Krishna\n\n`), text);
    assert.ok(text.includes(summary), `the card the owner was shown, got:\n${text}`);
    assert.deepEqual(flat(after[iCard].args.opts.reply_markup).map((b) => b.callback_data), [`approve:${requestId}`, `reject:${requestId}`]);
  }
  assert.ok(!after.some((c) => ['sendPhoto', 'sendDocument'].includes(c.method) && String(c.args.chatId) === '777'), 'the asker receives no photo');
  assert.ok(!after.some((c) => c.method === 'sendMessage' && String(c.args.chatId) === '777' && /Approval required/.test(c.args.text || '')), 'nor the approval message');
  assert.equal(lastCard(bot).args.text, [
    '⏳ *Submitted for approval*',
    '',
    '🧾 Sales of *6147* move to *6148* · Kano office',
    '6148 · 4 thans sold · 1 on the shelf',
    '6147 · 5 thans on the shelf · 150 yd',
    `Request: ${approvalCards.shortRequestRef(requestId)}`,
    '',
    'A second admin must approve. You cannot approve your own. Nothing changes until they do.',
  ].join('\n'));
  assert.ok(flat(lastCard(bot).args.opts.reply_markup).length > 0, 'the menu row');
  assert.equal(session(), null, 'the session is cleared');

  // The old button again: nothing more is sent.
  const n1 = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(queueRows().length, 1);
  assert.ok(!bot.calls.slice(n1).some((c) => ['sendPhoto', 'sendDocument'].includes(c.method) || /Approval required/.test((c.args && c.args.text) || '')));
});

test('c · Send without the photo (a forged tap) sends nothing', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(shown(bot), `${card()}\n\n❗ The photo is needed: bale 6147, still packed, with its label.`);
  assert.equal(queueRows().length, 0);
});

test('c · Send for another pair, and Replace with no card open: out of date, nothing sent', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6149', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, 'This card is out of date. Open ✏️ Edit Bale again.');
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  await controller.handleCallbackQuery(bot, cb('edb:mvp', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, 'This card is out of date. Open ✏️ Edit Bale again.');
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, 'This card is out of date. Open ✏️ Edit Bale again.');
  assert.equal(queueRows().length, 0);
});

test('c · the gate finds the same correction already waiting: the card says so, Send works again', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const real = gate.raise;
  let calls = 0;
  gate.raise = async (...a) => { calls += 1; if (calls === 1) return { ok: false, twin: { requestId: '9b31cccc-0000-4000-8000-000000000009' } }; return real.apply(gate, a); };
  try {
    await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
    assert.equal(shown(bot), `${card({ have: true, ask: false })}\n\n⚠️ A correction of these two bales is already waiting for approval (R-9B31). Decide it first.`);
    assert.equal(queueRows().length, 0);
    assert.ok(!session()._submitting);
    await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  } finally { gate.raise = real; }
  assert.equal(queueRows().length, 1);
});

/* ── d · refusals in place of the card ───────────────────────────────── */

const swapRow = (rows, pkg, than, row) => rows.map((r) => (r[0] === pkg && r[5] === String(than) ? row : r));
/** The history of a world in which the sales are on 6148 and nothing of 6147 was ever sold. */
const SALES_ON_6148 = (n) => [
  move('6147', 'receive', { thans: 5, current: true }),
  move('6148', 'receive', { thans: 5 }),
  ...Array.from({ length: n }, (_, i) => move('6148', 'sale', { at: `2026-02-27T10:0${i}:00.000Z`, to: 'sold @ Kano office', current: i === n - 1 })),
];
const REFUSALS = [
  { name: '6147 in two stores', entryOnly: true, inventory: () => [...swapRow(W_ROWS(), '6147', 5, inv('6147', 5, 30, { wh: 'Lagos' })), ...R_ROWS()], line: '6147 has thans in two stores (Kano office, Lagos).\nBoth bales must be wholly in one store.' },
  { name: 'a than of 6148 sold', inventory: () => [...W_ROWS(), ...swapRow(R_ROWS(), '6148', 5, sold('6148', 5, 'Buyer Two', '2026-09-01'))], line: '6148 must be whole on the shelf with nothing ever sold from it.\nA than of 6148 is sold.', today: TODAY_6148.replace('on the shelf', 'partly sold') },
  { name: 'the sold thans are on the typed bale', typed: '6147 to 6148', moves: () => SALES_ON_6148(1), inventory: () => [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...swapRow(R_ROWS(), '6148', 1, sold('6148', 1, 'Buyer One', '2026-02-27'))], line: 'Nothing of 6147 was sold.\nThe sold thans are on 6148: type 6148 to 6147.' },
  { name: 'the typed bale has nothing on the shelf', moves: () => SALES_ON_6148(5), inventory: () => [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...[1, 2, 3, 4, 5].map((k) => sold('6148', k, 'Buyer One', '2026-02-27'))], line: 'Nothing of 6147 was sold.\nThe sold thans are on 6148: type 6148 to 6147.' },
  { name: 'lengths differ', inventory: () => [...W_ROWS(), ...swapRow(R_ROWS(), '6148', 2, inv('6148', 2, 28))], line: '6147/2 was sold as 30 yd and 6148/2 is 28 yd.\nThe thans must be the same length.', either: true },
  { name: 'shades differ', inventory: () => [...W_ROWS(), ...swapRow(R_ROWS(), '6148', 2, inv('6148', 2, 30, { shade: '7' }))], line: '6147/2 is shade 9 and 6148/2 is shade 7.\nThe thans must be the same shade.', either: true },
  { name: 'a waiting request names 6148', queue: [waiting('4F72AAAA', { action: 'sale_bundle', warehouse: 'Kano office', items: [{ packageNo: '6148', warehouse: 'Kano office' }] })], line: 'Not possible yet: request R-4F72 (sale bale) is waiting and names bale 6148.\nDecide it first.' },
  { name: 'an open transfer names 6148', queue: [['TR-20261212-003', '4242', JSON.stringify({ action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'admin_review', pendingDispatch: { bales: ['6148'] } }), '', 'pending', '', '', '']], line: 'Not possible yet: transfer 12Dec·03 is open and names bale 6148.\nDo it after the transfer is closed.' },
];

for (const r of REFUSALS) {
  test(`d · refused (${r.name}): only the correction's two sentences, the prompt without the switch sentence; nothing raised`, async () => {
    for (const door of ['entry', 'number step']) {
      if (door === 'number step' && (r.typed || r.entryOnly)) continue;
      seed({ inventory: r.inventory ? r.inventory() : undefined, moves: r.moves ? r.moves() : undefined, queue: r.queue || [] });
      const bot = md.strict(createFakeBot());
      if (door === 'entry') await typeAtEntry(bot, r.typed || '6147 to 6148');
      else await typeAtNumberStep(bot, '6148');
      // Two bales recorded differently may have been typed for a switch: its reason follows.
      const either = r.either ? '\nA switch is not possible either: a than of 6147 was sold. It needs two bales nothing was ever sold from.' : '';
      assert.equal(shown(bot), `⚠️ ${r.line}${either}\n\n${PROMPT_REFUSED}`, door);
      assert.deepEqual(kbRows(bot), [['⬅ Back to card|edb:card']], door);
      assert.equal(session().step, 'number', door);
      assert.equal(session().mv, undefined, door);
      assert.ok((session()._refused || []).length > 0, `${door}: the number is remembered`);
      assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'), `${door}: no card`);
      assert.ok(!bot.allText().includes('A switch is not possible:'), `${door}: no bare switch sentence`);
      assert.equal(bot.allText().includes('A switch is not possible either:'), !!r.either, `${door}: the switch's reason only for two bales recorded differently`);
      assert.equal(queueRows().length, (r.queue || []).length, `${door}: nothing raised`);
    }
  });
}

test('d · the other-way-round line names a pair: typed on the screen that said so, it opens that bale and its card', async () => {
  // The sale is on 6148 and nothing of 6147 was sold: "6147 to 6148" is the wrong way round.
  const stock = () => [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...swapRow(R_ROWS(), '6148', 1, sold('6148', 1, 'Buyer One', '2026-02-27'))];
  const HINT = `⚠️ Nothing of 6147 was sold.\nThe sold thans are on 6148: type 6148 to 6147.\n\n${PROMPT_REFUSED}`;
  for (const door of ['entry', 'number step']) {
    seed({ inventory: stock(), moves: SALES_ON_6148(1) });
    const bot = md.strict(createFakeBot());
    if (door === 'entry') await typeAtEntry(bot, '6147 to 6148');
    else await typeAtNumberStep(bot, '6148');
    assert.equal(shown(bot), HINT, door);
    assert.equal(session().packageNo, '6147', door);
    // He types exactly what the line says, on that screen.
    await controller.handleMessage(bot, msg('6148 to 6147'));
    assert.equal(session().packageNo, '6148', `${door}: the bale that holds the sale is open`);
    assert.ok(session().mv, `${door}: its correction card is open`);
    const text = shown(bot);
    assert.ok(text.startsWith('🧾 Sale entered on the wrong bale\n🏭 Kano office · 🚢 Feb26\n9043-B · Shade 9\n\nNow\n6148 · 1 than sold · 4 on the shelf\n6147 · 5 thans on the shelf · 150 yd\n'), `${door}:\n${text}`);
    assert.ok(text.includes('\nSales that move to 6147\n1. 27-Feb-2026 · Buyer One · than 1 · 30 yd\n'), `${door}:\n${text}`);
    assert.ok(text.endsWith('📷 6148 ❗\nSend a photo of bale 6148: still packed, with its label.'), `${door}:\n${text}`);
    assert.equal(session()._otherWay, undefined, `${door}: the hint is spent`);
    assert.equal(queueRows().length, 0, `${door}: nothing raised by typing`);
  }
});

test('d · the other-way-round pair is taken only as the line names it, and only while that line is the last answer', async () => {
  const stock = () => [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...swapRow(R_ROWS(), '6148', 1, sold('6148', 1, 'Buyer One', '2026-02-27')), ...[1, 2, 3].map((k) => inv('6150', k, 30))];
  // Another pair on that screen is not the hint: it is read as this bale's new number, and refused as such.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  let bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleMessage(bot, msg('6150 to 6147'));
  assert.equal(session().packageNo, '6147', 'bale 6147 stays open');
  assert.equal(session().mv, undefined);
  assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'), 'no card for a pair the line did not name');
  // The hint is for the answer on screen: once another number was answered, the pair is no longer taken.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.deepEqual(session()._otherWay, { old: '6148', want: '6147', rows: [7, 8, 9, 10, 11] });
  await controller.handleMessage(bot, msg('6150'));
  assert.equal(session()._otherWay, undefined, 'another answer replaced the hint');
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(session().packageNo, '6147', 'the pair is read as this bale\'s number now, not as a door');
  assert.equal(session().mv, undefined);
  // Opening another bale forgets it too.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  await typeAtEntry(bot, '6150');
  assert.equal(session()._otherWay, undefined);
});

test('d · the other-way-round pair lives until the next tap or typed line, and never drops changes that were not sent', async () => {
  const stock = () => [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...swapRow(R_ROWS(), '6148', 1, sold('6148', 1, 'Buyer One', '2026-02-27')), ...[1, 2, 3].map((k) => inv('6150', k, 30))];
  const hinted = async () => {
    seed({ inventory: stock(), moves: SALES_ON_6148(1) });
    const bot = md.strict(createFakeBot());
    await typeAtEntry(bot, '6147 to 6148');
    assert.deepEqual(session()._otherWay, { old: '6148', want: '6147', rows: [7, 8, 9, 10, 11] });
    return bot;
  };
  // Any Edit Bale button spends it: back to the card, then the number screen again.
  let bot = await hinted();
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  assert.equal(session()._otherWay, undefined, 'a tap spent the hint');
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(session().packageNo, '6147', 'the pair is no longer a door');
  assert.equal(session().mv, undefined);
  assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'));
  // A typed line that is not the pair spends it too, whatever it is.
  bot = await hinted();
  await controller.handleMessage(bot, msg('6150 to 6147'));
  assert.equal(session()._otherWay, undefined, 'a typed line spent the hint');
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(session().packageNo, '6147');
  assert.equal(session().mv, undefined);
  // The pair typed with a leading zero is the same two bales: opened by the numbers the sheet stores.
  bot = await hinted();
  await controller.handleMessage(bot, msg('06148 to 6147'));
  assert.equal(session().packageNo, '6148', 'the bale that holds the sale is open');
  assert.ok(session().mv, 'its correction card is open');
  assert.equal(session()._wantNumber, undefined);
  assert.ok(!bot.allText().includes('No bale'), 'never a "no such bale" for the pair the line named');
  // Changes on the open card that were not sent are not dropped: said, and the bale stays open.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147');
  await controller.handleCallbackQuery(bot, cb('edb:f:shade', '777'));
  await controller.handleMessage(bot, msg('4'));
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  await controller.handleMessage(bot, msg('6148'));
  assert.deepEqual(session()._otherWay, { old: '6148', want: '6147', rows: [7, 8, 9, 10, 11] });
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(session().packageNo, '6147', 'bale 6147 stays open');
  assert.equal(session().edits.header.shade, '4', 'its unsent change is kept');
  assert.equal(session().mv, undefined);
  // The way out named is to DROP them: sent instead, they would hold this bale until an admin decides them.
  const UNSENT = `⚠️ Bale 6147 has changes that are not sent. Drop them first (⬅ Back to card, then ❌ Cancel), then open ✏️ Edit Bale again and type 6148 to 6147. If they are sent instead, the correction waits until an admin has decided them.\n\n${PROMPT_REFUSED}`;
  assert.equal(shown(bot), UNSENT);
  assert.equal(session()._otherWay, undefined);
  assert.equal(queueRows().length, 0);
  // A new NUMBER accepted earlier and not sent is such a change too: here another bale would be opened.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6160');
  assert.equal(session().edits.number, '6160', 'the new number is accepted and waits for its photo');
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  await controller.handleMessage(bot, msg('6148'));
  assert.deepEqual(session()._otherWay, { old: '6148', want: '6147', rows: [7, 8, 9, 10, 11] });
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(session().packageNo, '6147', 'bale 6147 stays open');
  assert.equal(session().edits.number, '6160', 'its unsent number change is kept');
  assert.equal(session().mv, undefined);
  assert.ok(shown(bot).startsWith('⚠️ Bale 6147 has changes that are not sent. Drop them first'), shown(bot));
});

test('d · the other-way-round pair opens the bale the line named, also when its number lives in a second place', async () => {
  // 6148 at Kano office holds the sale; another bale carries the number 6148 in Lagos (another container).
  const stock = () => [
    ...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)),
    ...swapRow(R_ROWS(), '6148', 1, sold('6148', 1, 'Buyer One', '2026-02-27')),
    ...[1, 2].map((k) => sold('6148', k, 'Buyer Two', '2025-05-01', { wh: 'Lagos', uid: `BAL-OLD-6148-${k}` })).map((r) => { r[21] = 'Jan25'; return r; }),
  ];
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  const bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.deepEqual(session()._otherWay, { old: '6148', want: '6147', rows: [7, 8, 9, 10, 11] });
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.notEqual(session().step, 'group', 'never "which physical bale" for the bale the line itself named');
  assert.equal(session().packageNo, '6148');
  assert.equal(session().warehouse, 'Kano office', 'the Kano office bale, the one that holds the sale');
  assert.ok(session().mv, 'its correction card is open');
  assert.ok(shown(bot).startsWith('🧾 Sale entered on the wrong bale\n🏭 Kano office · 🚢 Feb26\n'), shown(bot));
});

test('d · the other-way-round pair when the bale it names is gone, or the stock cannot be read: said, and bale 6147 stays as it was', async () => {
  const stock = () => [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...swapRow(R_ROWS(), '6148', 1, sold('6148', 1, 'Buyer One', '2026-02-27'))];
  // 6148 was renumbered on the sheet between the line and the typed pair.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  let bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.ok(session()._otherWay);
  fakeSheets._store.get('Inventory').forEach((r) => { if (r[0] === '6148') r[0] = '6150'; });
  inventoryRepository.invalidateCache();
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(shown(bot), `⚠️ Bale 6148 is not on the sheet under that number any more. Look at both bale cards, then start ✏️ Edit Bale again.\n\n${PROMPT_REFUSED}`);
  assert.equal(session().packageNo, '6147', 'bale 6147 stays open');
  assert.equal(session().step, 'number');
  assert.equal(session()._wantNumber, undefined, 'no number is left waiting to be read as 6147\'s new one');
  assert.equal(session()._otherWay, undefined);
  assert.ok(!bot.allText().includes('No bale'), 'never the entry\'s "No bale" screen over an open bale');
  // The stock cannot be read at that moment: not "no such bale"; the same line is good once more.
  seed({ inventory: stock(), moves: SALES_ON_6148(1) });
  bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  const real = inventoryRepository.getAll;
  inventoryRepository.getAll = async () => { throw new Error('quota'); };
  try { await controller.handleMessage(bot, msg('6148 to 6147')); } finally { inventoryRepository.getAll = real; }
  assert.equal(shown(bot), `⚠️ The stock could not be read just now. Type the same line again in a moment.\n\n${PROMPT_REFUSED}`);
  assert.equal(session().packageNo, '6147');
  assert.deepEqual(session()._otherWay, { old: '6148', want: '6147', rows: [7, 8, 9, 10, 11] }, 'the line is still good');
  await controller.handleMessage(bot, msg('6148 to 6147'));
  assert.equal(session().packageNo, '6148', 'typed again, it opens the bale');
  assert.ok(session().mv);
});

test('d · the bale history cannot be read by the correction: only its could-not-check line', async () => {
  seed();
  const orig = movesRepo.getAllStrict;
  let reads = 0;
  // The switch reads the history first; the correction's own read fails.
  movesRepo.getAllStrict = async (...a) => { reads += 1; if (reads >= 2) throw new Error('quota'); return orig.apply(movesRepo, a); };
  try {
    const bot = md.strict(createFakeBot());
    await typeAtEntry(bot, '6147 to 6148');
    assert.equal(shown(bot), `⚠️ ${MV_UNREADABLE}\n\n${PROMPT_REFUSED}`);
    assert.equal(session().mv, undefined);
    assert.equal(queueRows().length, 0);
  } finally { movesRepo.getAllStrict = orig; }
});

/* ── e · not this door: today's refusal, unchanged ───────────────────── */

test('e · two whole bales, one with a sale on record: the number-correction sentence and the switch sentence, as today', async () => {
  seed({ inventory: [...[1, 2, 3, 4, 5].map((k) => inv('6147', k, 30)), ...R_ROWS()] });
  const bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.equal(shown(bot), [
    `⚠️ ${TODAY_6148}`,
    'A switch is not possible: a than of 6147 was sold. It needs two bales nothing was ever sold from.',
    '',
    PROMPT_REFUSED,
  ].join('\n'));
  assert.equal(session().mv, undefined);
  assert.equal(session().sw, undefined);
  // The same text the switch door draws for this pair (the switch's own sentence, untouched).
  const baleSwitch = require(path.join(SRC, 'services/baleSwitch'));
  const all = await inventoryRepository.getAll(true);
  const row = all.find((x) => x.packageNo === '6147');
  const j = await baleSwitch.judge({ all, pending: [], typed: '6148', self: { packageNo: '6147', warehouse: 'Kano office', baleKey: require(path.join(SRC, 'services/baleIdentity')).baleKey(row) } });
  assert.equal(j.code, 'sold');
  assert.ok(shown(bot).includes(j.line));
});

/* ── f · other changes pending ───────────────────────────────────────── */

test('f · a new shade waiting on the card: no correction card', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '6147');
  await controller.handleCallbackQuery(bot, cb('edb:f:shade', '777'));
  await controller.handleMessage(bot, msg('4'));
  assert.match(lastCard(bot).args.text, /_1 change\(s\) pending_/);
  await controller.handleMessage(bot, msg('6147 to 6148'));
  assert.equal(shown(bot), `⚠️ Send or drop the other changes first. A sale correction is sent on its own.\n\n${PROMPT_REFUSED}`);
  assert.equal(session().mv, undefined);
  assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'));
});

/* ── g · dropping the card ───────────────────────────────────────────── */

test('g · another Edit Bale button drops the card; Cancel ends; a bare number gets the switch card\'s answer', async () => {
  seed();
  let bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleMessage(bot, msg('6148'));
  assert.equal(shown(bot), `${card({ have: true, ask: false })}\n\nTo change the number again, type 6147 to 6016, or tap ⬅ Back to card.`);
  assert.equal(session().mv.aj.photos.length, 1, 'the photo is kept');

  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  assert.equal(session().mv, undefined);
  assert.equal(session().step, 'card');
  assert.equal(session().ttlMs, 30 * 60 * 1000);
  assert.match(lastCard(bot).args.text, /^✏️ \*Edit Bale 6147\*/);

  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleCallbackQuery(bot, cb('edb:add', '777'));
  assert.equal(session().mv, undefined, 'any other button drops it');

  // A newly typed pair drops it too, and is judged afresh.
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleFileMessage(bot, photo('PH6147', 'U6147'));
  await controller.handleMessage(bot, msg('6147 to 61470'));
  assert.equal(session().mv, undefined);
  assert.equal(session().edits.number, '61470');

  bot = createFakeBot();
  await typeAtEntry(bot, '6147 to 6148');
  await controller.handleCallbackQuery(bot, cb('edb:cancel', '777'));
  assert.equal(lastCard(bot).args.text, '❌ Edit Bale cancelled. Nothing was changed.');
  assert.equal(session(), null);
  assert.equal(queueRows().length, 0);
});

/* ── h · the sheet changes between the card and Send ─────────────────── */

test('h · a than of 6148 sold meanwhile: refused on the card, nothing raised', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const r5 = fakeSheets._store.get('Inventory').find((x) => x[0] === '6148' && x[5] === '5');
  r5[7] = 'sold'; r5[11] = 'Buyer Two'; r5[12] = '2026-12-19';
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(shown(bot), `${card({ have: true, ask: false })}\n\n⚠️ 6148 must be whole on the shelf with nothing ever sold from it.\nA than of 6148 is sold.`);
  assert.equal(queueRows().length, 0);
  assert.equal(bot.callsTo('sendPhoto').length, 0);
});

test('h · a sold than of 6147 put back meanwhile: the card is drawn again with the fewer pairs; Send again raises it', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const r4 = fakeSheets._store.get('Inventory').find((x) => x[0] === '6147' && x[5] === '4');
  r4[7] = 'available'; r4[11] = ''; r4[12] = '';
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  const redrawn = card({
    have: true, ask: false,
    wNow: '6147 · 3 thans sold · 2 on the shelf',
    rAfter: '6148 · 3 thans sold · 2 on the shelf',
    sales: ['1. 27-Feb-2026 · Buyer One · than 1 · 30 yd', '2. 06-Aug-2026 · Buyer Two · than 2 · 30 yd', '3. 13-Jul-2026 · Buyer Two · than 3 · 30 yd'],
  });
  assert.equal(shown(bot), `${redrawn}\n\n⚠️ The sheet changed since this card was drawn. Check it and send again.`);
  assert.equal(queueRows().length, 0, 'nothing raised until Send is tapped again');
  assert.equal(session().mv.aj.photos.length, 1, 'the photo is kept');
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(queueRows().length, 1);
  assert.equal(JSON.parse(queueRows()[0][2]).pairs.length, 3);
});

/* ── i · an admin by the Users sheet alone ───────────────────────────── */

test('i · an admin by the Users sheet alone sees exactly what a switch shows them: no card', async () => {
  const auth = require(path.join(SRC, 'middlewares/auth'));
  const realAll = usersRepository.getAll;
  usersRepository.getAll = async () => [{ user_id: '555', name: 'Sheet Admin', role: 'admin', status: 'active' }];
  await auth.invalidate();
  try {
    assert.equal(auth.isAdmin('555'), true);
    seed();
    const bot = md.strict(createFakeBot());
    await typeAtEntry(bot, '6147 to 6148', '555');
    assert.equal(shown(bot), [
      `⚠️ ${TODAY_6148}`,
      'A switch is not possible: it can only be asked by an admin on the bot\'s own admin list (Railway ADMIN_IDS).',
      '',
      PROMPT_REFUSED,
    ].join('\n'));
    assert.ok(!bot.allText().includes('🧾 Sale entered on the wrong bale'));
    assert.equal(queueRows().length, 0);
  } finally {
    usersRepository.getAll = realAll;
    await auth.invalidate();
    sessionStore.clear('555');
  }
});

/* ── j · Telegram's legacy Markdown ──────────────────────────────────── */

test('j · buyers named with _ * [: the card and the approval message are accepted by Telegram and read right', async () => {
  const b1 = 'Buyer_One*';
  const b2 = 'Buyer [Two]';
  seed({ inventory: [...W_ROWS(b1, b2), ...R_ROWS()] });
  const bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '6147 to 6148');
  assert.equal(shown(bot), card({ b1, b2 }));
  await controller.handleFileMessage(bot, photo('PH6147', 'U6147'));
  assert.equal(shown(bot), card({ b1, b2, have: true, ask: false }));
  await controller.handleCallbackQuery(bot, cb('edb:mvs:6147:6148', '777'));
  assert.equal(queueRows().length, 1);
  const appr = bot.calls.filter((c) => c.method === 'sendMessage' && String(c.args.chatId) === '888' && /Approval required/.test(c.args.text || ''));
  assert.equal(appr.length, 1, 'the approval message reached the other admin');
  // The approval message is drawn by approvalEvents in MarkdownV2 (every
  // reserved character escaped); the card's own text is legacy Markdown.
  const mode = appr[0].args.opts && appr[0].args.opts.parse_mode;
  const read = mode === 'MarkdownV2' ? appr[0].args.text.replace(/\\(.)/g, '$1')
    : (mode ? md.parse(appr[0].args.text).text : appr[0].args.text);
  assert.ok(read.includes(`1. 27-Feb-2026 · ${b1} · than 1 · 30 yd`), read);
  assert.ok(read.includes(`2. 06-Aug-2026 · ${b2} · than 2 · 30 yd`), read);
  assert.match(shown(bot), /^⏳ Submitted for approval\n\n🧾 Sales of 6147 move to 6148 · Kano office\n/);
});

/* ── k · an ordinary bale edit while a correction waits ──────────────── */

async function plainEdit(bot, number) {
  await typeAtEntry(bot, number);
  await controller.handleCallbackQuery(bot, cb('edb:f:indent', '777'));
  await controller.handleMessage(bot, msg('ST/1401'));
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, photo('LBL', 'ULBL'));
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
}

test('k · an ordinary edit of 6147 or 6148 is refused while a sale correction waits: "(sale correction)"; a switch keeps "(bale switch)"', async () => {
  const held = (action) => waiting('4F72AAAA', {
    action, warehouse: 'Kano office', a: { packageNo: '6147', rows: [] }, b: { packageNo: '6148', rows: [] }, packageNos: ['6147', '6148'],
  });
  for (const [action, kind] of [['move_bale_sales', 'sale correction'], ['switch_bales', 'bale switch']]) {
    for (const number of ['6147', '6148']) {
      seed({ queue: [held(action)] });
      const bot = createFakeBot();
      await plainEdit(bot, number);
      assert.match(shown(bot), new RegExp(`\\n⚠️ Request R-4F72 \\(${kind}\\) is waiting and names bale ${number}\\. Decide it first\\.$`), `${action} ${number}`);
      assert.equal(queueRows().length, 1, `${action} ${number}: nothing raised`);
    }
  }
});
