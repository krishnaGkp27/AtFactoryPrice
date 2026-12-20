'use strict';

/**
 * EDB-3 — the switch door inside ✏️ Edit Bale, driven through the REAL
 * controller (taps, typed text, photos and files), up to and including
 * ✅ Send for approval. The approval itself is covered by
 * test/unit/services/baleSwitch.test.js.
 *
 * Spec: specs/EDB-3_BALE_SWITCH.md sections 3 and 4 (the refusal lines, the
 * card the owner approved with nothing above it, two photos, Send).
 * Made-up people: 777 Krishna, 888 Musa, 999 Office (admins), 4242 (employee).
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

const INV_HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const inv = (pkg, than, yards, o = {}) => [
  pkg, 'ST/1', '', o.design || '9059', o.shade === undefined ? '7' : o.shade, String(than), String(yards),
  o.status || 'available', o.wh || 'Kano office', o.price === undefined ? '1450' : String(o.price), o.date || '2026-12-01',
  o.soldTo || '', o.soldDate || '', '', '', '2026-12-01T08:00:00.000Z', 'fabric', o.uid || `BAL-20261201-${pkg}-${than}`,
  '2026-12-01', o.grn === undefined ? 'GRN-7' : o.grn, '', o.batch === undefined ? 'Dec26' : o.batch, '',
];
const bale = (pkg, lengths, o = {}) => lengths.map((y, i) => inv(pkg, i + 1, y, o));

const fakeSheets = createFakeSheets({ Inventory: [INV_HEADER], BaleMovements: [MOVE_HEADER], ApprovalQueue: [QUEUE_HEADER], AuditLog: [['Timestamp', 'EventType', 'Payload', 'User']] });
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: { 777: 'Krishna', 888: 'Musa', 999: 'Office' }[id] || `User${id}` });
settingsRepository.getAll = async () => ({});

function seed({ inventory, moves = [], queue = [] } = {}) {
  fakeSheets._store.set('Inventory', [INV_HEADER, ...(inventory || [...bale('759', [30, 30, 30, 30, 30], { shade: '7' }), ...bale('756', [30, 30, 30, 30, 30, 22], { shade: '4' })])]);
  fakeSheets._store.set('BaleMovements', [MOVE_HEADER, ...moves]);
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER, ...queue]);
  inventoryRepository.invalidateCache();
}
const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();


const photo = (fileId, uniq = fileId, extra = {}) => ({ from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: `${fileId}_s`, file_unique_id: `${uniq}_s` }, { file_id: fileId, file_unique_id: uniq }], ...extra });
const doc = (fileId, uniq = fileId, mime = 'image/jpeg') => ({ from: { id: '777' }, chat: { id: '777' }, document: { file_id: fileId, file_unique_id: uniq, mime_type: mime, file_name: 'label.jpg' } });
const flat = (kb) => (kb ? kb.inline_keyboard.flat() : []);
const kbRows = (bot) => lastCard(bot).args.opts.reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const session = () => sessionStore.get('777');
const queueRows = () => fakeSheets._store.get('ApprovalQueue').slice(1);
const move = (baleNo, kind, o = {}) => [
  '2026-12-02T09:00:00.000Z', '2026-12-02', baleNo, o.design || '9059', o.shade || '7', 'Dec26',
  5, 'available @ Kano office', 'sold', kind, '', 'system', '',
];
const waiting = (requestId, aj) => [requestId, '4242', JSON.stringify(aj), 'x', 'pending', '2026-12-15T10:00:00.000Z', '', ''];

const B759 = (o = {}) => bale('759', [30, 30, 30, 30, 30], { shade: '7', ...o });
const B756 = (o = {}) => bale('756', [30, 30, 30, 30, 30, 22], { shade: '4', ...o });
const B757 = (o = {}) => bale('757', [25, 25, 25, 25], { shade: '9', ...o });

/** The switch card as the owner approved it (15-Dec-2026). */
function switchCard({ marks = '📷 759 ❗ · 📷 756 ❗', ask = '759', b = '756', bLine = '9059 · shade 4 · 6 thans · 172 yd', aLine = '9059 · shade 7 · 5 thans · 150 yd', head = '🏭 Kano office · 🚢 Dec26' } = {}) {
  return [
    '🔁 Switch two bales',
    head,
    '',
    'On the sheet now',
    `759 · ${aLine}`,
    `${b} · ${bLine}`,
    '',
    'After the switch',
    `759 · ${bLine}`,
    `${b} · ${aLine}`,
    '',
    'Nothing was ever sold from either bale.',
    'Stock totals do not change.',
    '',
    marks,
    ...(ask ? [`Send a photo of bale ${ask}: its label and the cloth inside.`] : []),
  ].join('\n');
}
const TODAY_756 = '756 is already in the sheet: Kano office, design 9059, shade 4, container Dec26, on the shelf. A bale number is used once.';
const PROMPT_REFUSED = '✏️ *Bale 759* — bale number\nNow: *759*\n\nType the number printed on the bale.';
const refusal = (today, line) => `⚠️ ${today}\n${line}\n\n${PROMPT_REFUSED}`;
const OUT_OF_DATE = 'This switch card is out of date. Open ✏️ Edit Bale again.';
const UNREADABLE = 'Could not check the sheet, the open requests and the bale history just now. Try again in a minute.';

/** Open ✏️ Edit Bale as Krishna and type `typed`. */
async function typeAtEntry(bot, typed) {
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg(typed));
}
/** Open bale 759, tap 🔢 Bale number, type `typed`. */
async function typeAtNumberStep(bot, typed) {
  await typeAtEntry(bot, '759');
  assert.equal(session().step, 'card');
  await controller.handleCallbackQuery(bot, cb('edb:n', '777'));
  assert.equal(lastCard(bot).args.text, '✏️ *Bale 759* — bale number\nNow: *759*\n\nType the number printed on the bale. If another bale here carries it, the bot offers to switch the two.');
  await controller.handleMessage(bot, msg(typed));
}
/** The switch card with both photos held (759 as a photo, 756 as an image file). */
async function readyToSend(bot) {
  await typeAtEntry(bot, '759 to 756');
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  await controller.handleFileMessage(bot, doc('DOC756', 'U756'));
  assert.deepEqual([session().step, session().sw.ask], ['photo', '']);
}

/* ── 1 · the card opens from the typed number ────────────────────────── */

for (const door of ['entry', 'number step']) {
  test(`1 · ${door}: the switch card opens at once, exactly as approved, nothing above it`, async () => {
    seed();
    const bot = createFakeBot();
    if (door === 'entry') await typeAtEntry(bot, '759 to 756');
    else await typeAtNumberStep(bot, '756');
    const before = bot.calls.length;
    const card = lastCard(bot);
    assert.equal(card.args.text, switchCard(), 'the whole card, with nothing above its first line');
    assert.equal(card.args.opts.parse_mode, 'Markdown');
    assert.deepEqual(kbRows(bot), [['⬅ Back to card|edb:card', '❌ Cancel|edb:cancel']], 'Back to card and Cancel on one row');
    assert.equal(session().step, 'photo');
    assert.equal(session().ttlMs, 60 * 60 * 1000);
    assert.equal(bot.calls.length, before);
    assert.equal(queueRows().length, 0, 'typing the number sends nothing');
    // No other message carries the old "is another bale here" line.
    assert.ok(!bot.allText().includes('is another bale here'), 'no line above the card (owner, 15-Dec)');
  });
}

/* ── 2 · a free number is still a number correction ──────────────────── */

test('2 · a number no row carries is an ordinary number correction: the label photo is asked, as before', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '759 to 7590');
  assert.equal(lastCard(bot).args.text, '✏️ *Edit Bale 759*\n\nBale number: 759 → *7590*\nNow send a picture of the label showing *7590*.');
  assert.deepEqual(kbRows(bot), [['⬅ Back to card|edb:card']]);
  assert.equal(session().step, 'photo');
  assert.equal(session().sw, undefined);
  assert.equal(session().edits.number, '7590');
  assert.equal(session().ttlMs, 30 * 60 * 1000);
});

/* ── 3 · refusals through the door ───────────────────────────────────── */

const SOLD_LINE = (n) => `A switch is not possible: a than of ${n} was sold. It needs two bales nothing was ever sold from.`;
const REFUSALS = [
  { name: 'a than of 756 sold', inventory: () => [...B759(), ...B756().map((r) => (r[5] === '3' ? inv('756', 3, 30, { shade: '4', status: 'sold', soldTo: 'Ahmad', soldDate: '2026-12-05' }) : r))], today: TODAY_756.replace('on the shelf', 'partly sold'), line: SOLD_LINE('756') },
  // EDB-4 (20-Dec-2026): the bale on the card holds a sale and the typed bale is whole and of the same design, so the
  // pair is read as a sale entered on the wrong bale first: its two sentences, then the switch's own reason.
  { name: 'a than of 759 sold', inventory: () => [...B759().map((r) => (r[5] === '2' ? inv('759', 2, 30, { status: 'sold', soldTo: 'Ahmad', soldDate: '2026-12-05' }) : r)), ...B756()], text: `⚠️ 759/2 is shade 7 and 756/2 is shade 4.\nThe thans must be the same shade.\n${SOLD_LINE('759').replace('A switch is not possible:', 'A switch is not possible either:')}\n\n${PROMPT_REFUSED}` },
  { name: '759 was sold and returned (history: return)', moves: [move('759', 'return')], line: SOLD_LINE('759') },
  { name: '756 was sold and put back (history: sale)', moves: [move('756', 'sale', { shade: '4' })], line: SOLD_LINE('756') },
  { name: 'two stores', inventory: () => [...B759({ wh: 'Lagos' }), ...B756()], line: 'A switch is not possible: 759 is at Lagos and 756 at Kano office. It needs both bales in one store.' },
  { name: 'two containers', inventory: () => [...B759(), ...B756({ batch: 'Dec26B' })], today: TODAY_756.replace('container Dec26', 'container Dec26B'), line: 'A switch is not possible: 759 is from Dec26 and 756 from Dec26B.' },
  { name: 'two receipts', inventory: () => [...B759(), ...B756({ grn: 'GRN-8' })], line: 'A switch is not possible: 759 and 756 came in on two receipts.' },
  { name: 'two received dates and no receipt', inventory: () => [...B759({ grn: '' }), ...B756({ grn: '', date: '2026-12-02' })], line: 'A switch is not possible: 759 and 756 came in on two receipts.' },
  { name: 'a waiting request names 756', queue: [waiting('4F72AAAA', { action: 'sale_bundle', items: [{ packageNo: '756', warehouse: 'Kano office' }] })], line: 'A switch is not possible: request R-4F72 (sale bale) is waiting and names bale 756. Decide it first.' },
  { name: 'only a sold-out bale carries 756', inventory: () => [...B759(), ...B756({ status: 'sold', soldTo: 'Ahmad', soldDate: '2026-12-05' })], today: TODAY_756.replace('on the shelf', 'sold'), line: 'A switch is not possible: no bale on the shelf carries 756.' },
  { name: 'only the digits match (P756)', inventory: () => [...B759(), ...bale('P756', [30, 30, 30, 30, 30, 22], { shade: '4' })], line: 'A switch is not possible: 756 only matches P756 by its digits.' },
  { name: 'two bales on the shelf carry 756', inventory: () => [...B759(), ...B756(), ...bale('756', [30, 30], { shade: '2', design: '9060', wh: 'Lagos', uid: undefined }).map((r, i) => { r[17] = `BAL-L-756-${i}`; return r; })], line: 'A switch is not possible: two bales on the shelf carry the number 756 (Kano office, Lagos). It needs one bale on each number.' },
  { name: 'the two read the same', inventory: () => [...B759(), ...bale('756', [30, 30, 30, 30, 30], { shade: '7' })], today: TODAY_756.replace('shade 4', 'shade 7'), line: 'A switch is not possible: 759 and 756 read the same on the sheet: design, shades, lengths and prices.' },
  // An old, sold-out bale 756 of the design that 759 holds: after a switch the two would be one bale to every reader.
  { name: 'an old sold bale 756 of the design 759 holds', inventory: () => [...B759({ design: '9060' }), ...B756(), ...bale('756', [35, 35], { design: '9060', wh: 'Lagos', status: 'sold', soldTo: 'Ahmad', soldDate: '2026-11-20' }).map((r, i) => { r[17] = `BAL-OLD-756-${i}`; return r; })], line: 'A switch is not possible: another bale 756 of design 9060 is already on the sheet (Lagos, sold). After a switch the two would read as one bale.' },
];

for (const r of REFUSALS) {
  test(`3 · refused (${r.name}): today's refusal, one line why, the prompt without the switch sentence; no card`, async () => {
    for (const door of ['entry', 'number step']) {
      seed({ inventory: r.inventory ? r.inventory() : undefined, moves: r.moves || [], queue: r.queue || [] });
      const bot = createFakeBot();
      if (door === 'entry') await typeAtEntry(bot, '759 to 756');
      else await typeAtNumberStep(bot, '756');
      assert.equal(lastCard(bot).args.text, r.text || refusal(r.today || TODAY_756, r.line), door);
      assert.deepEqual(kbRows(bot), [['⬅ Back to card|edb:card']], door);
      assert.equal(session().step, 'number', door);
      assert.equal(session().sw, undefined, door);
      assert.ok(!bot.allText().includes('🔁 Switch two bales'), `${door}: no switch card`);
      assert.equal(queueRows().length, (r.queue || []).length, `${door}: nothing raised`);
    }
  });
}

test('3 · an admin by the Users sheet alone: told at the door that a switch is asked by an admin on the bot\'s own list; nothing is raised', async () => {
  const md = require('../helpers/telegramMarkdown');
  const auth = require(path.join(SRC, 'middlewares/auth'));
  const realAll = usersRepository.getAll;
  usersRepository.getAll = async () => [{ user_id: '555', name: 'Sheet Admin', role: 'admin', status: 'active' }];
  await auth.invalidate();
  try {
    assert.equal(auth.isAdmin('555'), true, 'the Users sheet makes 555 an admin for the door');
    seed();
    const moves = require(path.join(SRC, 'repositories/baleMovementsRepository'));
    const orig = moves.getAllStrict;
    let reads = 0;
    moves.getAllStrict = async (...a) => { reads += 1; return orig(...a); };
    const bot = md.strict(createFakeBot());
    try {
      sessionStore.clear('555');
      await controller.handleCallbackQuery(bot, cb('act:edit_bale', '555'));
      await controller.handleMessage(bot, msg('759 to 756', '555'));
    } finally { moves.getAllStrict = orig; }
    assert.equal(md.parse(lastCard(bot).args.text).text, [
      '⚠️ 756 is already in the sheet: Kano office, design 9059, shade 4, container Dec26, on the shelf. A bale number is used once.',
      'A switch is not possible: it can only be asked by an admin on the bot\'s own admin list (Railway ADMIN_IDS).',
      '',
      '✏️ Bale 759 — bale number',
      'Now: 759',
      '',
      'Type the number printed on the bale.',
    ].join('\n'));
    assert.equal(reads, 0, 'the bale history is not read for a person who may not ask');
    assert.ok(!bot.allText().includes('🔁 Switch two bales'));
    assert.equal(queueRows().length, 0);
  } finally {
    usersRepository.getAll = realAll;
    await auth.invalidate();
    sessionStore.clear('555');
  }
});

test('3 · the bale history cannot be read: only the could-not-check line, no card', async () => {
  seed();
  const moves = require(path.join(SRC, 'repositories/baleMovementsRepository'));
  const orig = moves.getAllStrict;
  moves.getAllStrict = async () => { throw new Error('quota'); };
  try {
    const bot = createFakeBot();
    await typeAtEntry(bot, '759 to 756');
    assert.equal(lastCard(bot).args.text, `⚠️ ${UNREADABLE}\n\n${PROMPT_REFUSED}`);
    assert.equal(session().step, 'number');
    assert.equal(session().sw, undefined);
    // A free number never waits on the history read.
    await controller.handleMessage(bot, msg('7590'));
    assert.equal(lastCard(bot).args.text, '✏️ *Edit Bale 759*\n\nBale number: 759 → *7590*\nNow send a picture of the label showing *7590*.');
  } finally { moves.getAllStrict = orig; }
});

/* ── 4 · other changes on the card ───────────────────────────────────── */

test('4 · a shade, a length or an added than waiting on the card: no switch card', async () => {
  for (const pend of ['shade', 'length', 'add']) {
    seed();
    const bot = createFakeBot();
    await typeAtEntry(bot, '759');
    if (pend === 'shade') {
      await controller.handleCallbackQuery(bot, cb('edb:f:shade', '777'));
      await controller.handleMessage(bot, msg('4'));
    } else if (pend === 'length') {
      await controller.handleCallbackQuery(bot, cb('edb:t:2', '777'));
      await controller.handleCallbackQuery(bot, cb('edb:y:2:25', '777'));
    } else {
      await controller.handleCallbackQuery(bot, cb('edb:add', '777'));
      await controller.handleCallbackQuery(bot, cb('edb:ay:30', '777'));
    }
    assert.match(lastCard(bot).args.text, /_1 change\(s\) pending_/, pend);
    await controller.handleMessage(bot, msg('759 to 756'));
    assert.equal(lastCard(bot).args.text, `⚠️ Send or drop the other changes first. A switch is sent on its own.\n\n${PROMPT_REFUSED}`, pend);
    assert.equal(session().sw, undefined, pend);
    assert.equal(session().step, 'number', pend);
    assert.ok(!bot.allText().includes('🔁 Switch two bales'), pend);
  }
});

test('4 · a number correction accepted earlier is dropped when the switch card opens', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '759 to 7590');
  assert.equal(session().edits.number, '7590');
  await controller.handleMessage(bot, msg('759 to 756'));
  assert.equal(lastCard(bot).args.text, switchCard());
  assert.equal(session().edits.number, undefined, 'the switch replaces the correction');
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  assert.doesNotMatch(lastCard(bot).args.text, /Bale number:/, 'the card carries no number change any more');
  assert.match(lastCard(bot).args.text, /_0 change\(s\) pending_/);
});

test('4 · a label photo already held is not used: the switch asks for both of its own', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '759');
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, photo('LBL', 'ULBL'));
  assert.match(lastCard(bot).args.text, /📎 Label photo: ✅ attached/);
  await controller.handleMessage(bot, msg('759 to 756'));
  assert.equal(lastCard(bot).args.text, switchCard());
  assert.deepEqual(session().sw.aj.photos, []);
  // The held label may not even count as bale 759's photo by its file.
  await controller.handleFileMessage(bot, photo('LBL', 'ULBL'));
  assert.equal(lastCard(bot).args.text, switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '756' }), 'taken only when sent while the card asks');
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  assert.equal(session().photoFileId, 'LBL', 'the earlier label photo is as it was');
  assert.match(lastCard(bot).args.text, /📎 Label photo: ✅ attached/);
});

/* ── 5 · photos ──────────────────────────────────────────────────────── */

test('5 · two photos, 759 then 756; marks; Replace; Send appears once both are held', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '759 to 756');
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  assert.equal(lastCard(bot).args.text, switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '756' }));
  assert.deepEqual(kbRows(bot), [['📷 Replace 759 photo|edb:swp:759'], ['⬅ Back to card|edb:card', '❌ Cancel|edb:cancel']]);
  assert.equal(session().step, 'photo');

  // Replace 759: the card asks for 759 again; its own Replace button is not offered.
  await controller.handleCallbackQuery(bot, cb('edb:swp:759', '777'));
  assert.equal(lastCard(bot).args.text, switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '759' }));
  assert.deepEqual(kbRows(bot), [['⬅ Back to card|edb:card', '❌ Cancel|edb:cancel']]);
  await controller.handleFileMessage(bot, photo('PH759b', 'U759b'));
  assert.equal(lastCard(bot).args.text, switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '756' }));
  assert.deepEqual(session().sw.aj.photos, [{ bale: '759', file_id: 'PH759b', kind: 'photo' }], 'the new picture replaced the old');

  // A file that is not an image is refused.
  await controller.handleFileMessage(bot, doc('PDF1', 'UPDF', 'application/pdf'));
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '756' })}\n\n⚠️ Send a picture of the bale (a photo or an image file).`);
  assert.equal(session().sw.aj.photos.length, 1);

  // An image sent as a File is taken.
  await controller.handleFileMessage(bot, doc('DOC756', 'U756'));
  assert.equal(lastCard(bot).args.text, switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' }));
  assert.deepEqual(session().sw.aj.photos, [{ bale: '759', file_id: 'PH759b', kind: 'photo' }, { bale: '756', file_id: 'DOC756', kind: 'document' }]);
  assert.deepEqual(kbRows(bot), [
    ['✅ Send for approval|edb:sws:759:756'],
    ['📷 Replace 759 photo|edb:swp:759', '📷 Replace 756 photo|edb:swp:756'],
    ['⬅ Back to card|edb:card', '❌ Cancel|edb:cancel'],
  ]);
  assert.doesNotMatch(lastCard(bot).args.text, /Send a photo/);
  assert.deepEqual([session().step, session().sw.ask], ['photo', '']);

  // Replace 756 with both held: the card asks for 756 again; both photos are
  // still held, so Send stays, and only 759 can be replaced from here.
  await controller.handleCallbackQuery(bot, cb('edb:swp:756', '777'));
  assert.equal(lastCard(bot).args.text, switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '756' }));
  assert.equal(session().step, 'photo');
  assert.deepEqual(kbRows(bot), [
    ['✅ Send for approval|edb:sws:759:756'],
    ['📷 Replace 759 photo|edb:swp:759'],
    ['⬅ Back to card|edb:card', '❌ Cancel|edb:cancel'],
  ]);
  await controller.handleFileMessage(bot, photo('PH756', 'U756b'));
  assert.deepEqual(session().sw.aj.photos, [{ bale: '759', file_id: 'PH759b', kind: 'photo' }, { bale: '756', file_id: 'PH756', kind: 'photo' }]);
  assert.deepEqual([session().step, session().sw.ask], ['photo', '']);
});

test('5 · the same picture twice is refused, also as a forwarded copy (another file_id, same file_unique_id)', async () => {
  for (const second of [photo('PH759', 'U759'), photo('FWD-COPY', 'U759'), doc('FWD-DOC', 'U759')]) {
    seed();
    const bot = createFakeBot();
    await typeAtEntry(bot, '759 to 756');
    await controller.handleFileMessage(bot, photo('PH759', 'U759'));
    await controller.handleFileMessage(bot, second);
    assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '756' })}\n\n⚠️ That is the same picture as bale 759. Send the photo of bale 756.`);
    assert.deepEqual(session().sw.aj.photos.map((p) => p.bale), ['759']);
  }
});

test('5 · an album is refused once per album, and neither picture is taken', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '759 to 756');
  const n0 = bot.calls.length;
  await controller.handleFileMessage(bot, photo('ALB1', 'UA1', { media_group_id: 'G1' }));
  await controller.handleFileMessage(bot, photo('ALB2', 'UA2', { media_group_id: 'G1' }));
  const drawn = bot.calls.slice(n0).filter((c) => c.method === 'editMessageText' || c.method === 'sendMessage');
  assert.equal(drawn.length, 1, 'one answer for the album');
  assert.equal(drawn[0].args.text, `${switchCard()}\n\n⚠️ Send one photo at a time: first bale 759.`);
  assert.deepEqual(session().sw.aj.photos, []);
  assert.equal(session().step, 'photo');
  // A second album is answered again; then a single photo is taken.
  await controller.handleFileMessage(bot, photo('ALB3', 'UA3', { media_group_id: 'G2' }));
  assert.equal(lastCard(bot).args.text, `${switchCard()}\n\n⚠️ Send one photo at a time: first bale 759.`);
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  assert.deepEqual(session().sw.aj.photos, [{ bale: '759', file_id: 'PH759', kind: 'photo' }]);
});

/* ── 6 · while the switch card is open ───────────────────────────────── */

test('6 · typed "759 to <free number>" drops the switch and starts an ordinary correction', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleMessage(bot, msg('759 to 7590'));
  assert.equal(lastCard(bot).args.text, '✏️ *Edit Bale 759*\n\nBale number: 759 → *7590*\nNow send a picture of the label showing *7590*.');
  assert.equal(session().sw, undefined, 'the switch and its photos are gone');
  assert.equal(session().edits.number, '7590');
  assert.equal(session().ttlMs, 30 * 60 * 1000);
});

test('6 · typed "759 to <another switchable bale>" opens a NEW switch card with no photos', async () => {
  seed({ inventory: [...B759(), ...B756(), ...B757()] });
  const bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleMessage(bot, msg('759 to 757'));
  assert.equal(lastCard(bot).args.text, switchCard({ b: '757', bLine: '9059 · shade 9 · 4 thans · 100 yd', marks: '📷 759 ❗ · 📷 757 ❗' }));
  assert.deepEqual(session().sw.aj.photos, []);
  assert.deepEqual(session().sw.aj.packageNos, ['759', '757']);
  assert.equal(session().step, 'photo');
  // The old pair's Send button is out of date now.
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, OUT_OF_DATE);
  assert.equal(queueRows().length, 0);
});

test('6 · a bare number typed gets the hint and the card stays', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleMessage(bot, msg('756'));
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' })}\n\nTo change the number again, type 759 to 6016, or tap ⬅ Back to card.`);
  assert.equal(session().sw.aj.photos.length, 2, 'the photos are kept');
  assert.deepEqual([session().step, session().sw.ask], ['photo', '']);
});

test('6 · Back to card returns to bale 759 with nothing changed; an old plain Send sends nothing; Cancel ends', async () => {
  seed();
  let bot = createFakeBot();
  await typeAtEntry(bot, '759');
  await controller.handleCallbackQuery(bot, cb('edb:photo', '777'));
  await controller.handleFileMessage(bot, photo('LBL', 'ULBL'));
  await controller.handleMessage(bot, msg('759 to 756'));
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  const card = lastCard(bot).args.text;
  assert.match(card, /^✏️ \*Edit Bale 759\* · 9059 · #7 · Kano office\n/);
  assert.doesNotMatch(card, /Bale number:/);
  assert.match(card, /📎 Label photo: ✅ attached/);
  assert.match(card, /_0 change\(s\) pending_/);
  assert.equal(session().sw, undefined);
  assert.equal(session().step, 'card');
  assert.equal(session().photoFileId, 'LBL');
  assert.equal(session().ttlMs, 30 * 60 * 1000, 'back to 30 minutes once the switch is dropped');

  // An old plain Send button tapped while the switch card is open.
  await controller.handleMessage(bot, msg('759 to 756'));
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  await controller.handleFileMessage(bot, photo('PH756', 'U756'));
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  assert.match(lastCard(bot).args.text, /\nNothing changed yet\.$/);
  assert.equal(session().sw, undefined);
  assert.equal(queueRows().length, 0, 'the plain Send raised nothing');
  assert.equal(bot.callsTo('sendPhoto').length, 0);

  // Cancel on the switch card ends the flow.
  bot = createFakeBot();
  await typeAtEntry(bot, '759 to 756');
  await controller.handleCallbackQuery(bot, cb('edb:cancel', '777'));
  assert.equal(lastCard(bot).args.text, '❌ Edit Bale cancelled. Nothing was changed.');
  assert.equal(session(), null);
  assert.equal(queueRows().length, 0);
});

/* ── 7 · out-of-date buttons ─────────────────────────────────────────── */

test('7 · Send after the switch was dropped, Send for another pair, Replace with no switch: out of date, nothing sent', async () => {
  seed({ inventory: [...B759(), ...B756(), ...B757()] });
  const bot = createFakeBot();
  await readyToSend(bot);
  // Another pair than the session holds.
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:757', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, OUT_OF_DATE);
  await controller.handleCallbackQuery(bot, cb('edb:sws:756:759', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, OUT_OF_DATE);
  assert.deepEqual([session().step, session().sw.ask], ['photo', ''], 'the card the session holds is untouched');
  // Dropped (Back to card), then the old Send.
  await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
  const n0 = bot.callsTo('sendMessage').length;
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(bot.callsTo('sendMessage').length, n0 + 1);
  assert.equal(bot.callsTo('sendMessage').pop().args.text, OUT_OF_DATE);
  // Replace with no switch open.
  await controller.handleCallbackQuery(bot, cb('edb:swp:759', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, OUT_OF_DATE);
  assert.equal(session().step, 'card');
  assert.equal(queueRows().length, 0);
  assert.equal(bot.callsTo('sendPhoto').length + bot.callsTo('sendDocument').length, 0);
});

/* ── 8 · Send ────────────────────────────────────────────────────────── */

const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const ADMIN_SUMMARY = [
  '🔁 Switch two bales',
  '🏭 Kano office · 🚢 Dec26',
  '',
  'On the sheet now',
  '759 · 9059 · shade 7 · 5 thans · 150 yd',
  '756 · 9059 · shade 4 · 6 thans · 172 yd',
  '',
  'After the switch',
  '759 · 9059 · shade 4 · 6 thans · 172 yd',
  '756 · 9059 · shade 7 · 5 thans · 150 yd',
  '',
  '📷 Two photos above: bale 759, bale 756.',
  'Checked again at approval: nothing is changed if either bale was sold from, moved or edited since this was sent.',
].join('\n');

test('8a · Send: one switch_bales request with the rows the card showed; both pictures to every other admin before the card', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const n0 = bot.calls.length;
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  const rows = queueRows();
  assert.equal(rows.length, 1, 'exactly one request');
  const requestId = rows[0][0];
  const aj = JSON.parse(rows[0][2]);
  assert.equal(aj.action, 'switch_bales');
  assert.equal(rows[0][4], 'pending');
  assert.deepEqual(aj.packageNos, ['759', '756']);
  assert.equal(aj.warehouse, 'Kano office');
  assert.equal(aj.arrivalBatch, 'Dec26');
  assert.equal(aj.requestedBy, '777');
  const want = (pkg, startRow, lengths, shade) => lengths.map((y, i) => ({
    rowIndex: startRow + i, baleUid: `BAL-20261201-${pkg}-${i + 1}`, thanNo: i + 1, yards: y, status: 'available', packageNo: pkg,
    design: '9059', shade, warehouse: 'Kano office', arrivalBatch: 'Dec26', grnId: 'GRN-7', dateReceived: '2026-12-01', pricePerYard: 1450,
  }));
  assert.deepEqual(aj.a, { packageNo: '759', rows: want('759', 2, [30, 30, 30, 30, 30], '7') });
  assert.deepEqual(aj.b, { packageNo: '756', rows: want('756', 7, [30, 30, 30, 30, 30, 22], '4') });
  assert.deepEqual(aj.photos, [{ bale: '759', file_id: 'PH759', kind: 'photo' }, { bale: '756', file_id: 'DOC756', kind: 'document' }]);

  const after = bot.calls.slice(n0);
  const caption = (n) => `📷 Bale ${n}: its label and the cloth, for the switch of 759 and 756`;
  for (const admin of ['888', '999']) {
    const i759 = after.findIndex((c) => c.method === 'sendPhoto' && String(c.args.chatId) === admin && c.args.photo === 'PH759');
    const i756 = after.findIndex((c) => c.method === 'sendDocument' && String(c.args.chatId) === admin && c.args.doc === 'DOC756');
    const iCard = after.findIndex((c) => c.method === 'sendMessage' && String(c.args.chatId) === admin && /Approval required/.test(c.args.text));
    assert.ok(i759 >= 0 && i756 >= 0 && iCard >= 0, `admin ${admin} gets both pictures and the card`);
    assert.ok(i759 < iCard && i756 < iCard, `admin ${admin}: pictures before the card`);
    assert.equal(after[i759].args.opts.caption, caption('759'));
    assert.equal(after[i756].args.opts.caption, caption('756'));
    const text = after[iCard].args.text.replace(/\\/g, '');
    assert.ok(text.startsWith(`🔔 *Approval required* · ${approvalCards.shortRequestRef(requestId)}\nFrom: Krishna\n\n`), text);
    assert.ok(text.includes(ADMIN_SUMMARY), `the summary of spec section 4 step 6, got:\n${text}`);
    assert.deepEqual(flat(after[iCard].args.opts.reply_markup).map((b) => b.callback_data), [`approve:${requestId}`, `reject:${requestId}`]);
  }
  assert.ok(!after.some((c) => ['sendPhoto', 'sendDocument'].includes(c.method) && String(c.args.chatId) === '777'), 'the requester receives neither picture');
  assert.ok(!after.some((c) => c.method === 'sendMessage' && String(c.args.chatId) === '777' && /Approval required/.test(c.args.text || '')), 'nor the approval card');
  assert.equal(lastCard(bot).args.text, [
    '⏳ *Submitted for approval*',
    '',
    '🔁 Switch bales *759* and *756* · Kano office',
    '759 will read 9059 · shade 4 · 6 thans · 172 yd',
    '756 will read 9059 · shade 7 · 5 thans · 150 yd',
    `Request: ${approvalCards.shortRequestRef(requestId)}`,
    '',
    'A second admin must approve — you cannot approve your own. Nothing changes until they do.',
  ].join('\n'));
  assert.equal(session(), null, 'the session is cleared');
});

test('8b · the sheet changed since the card was drawn: nothing sent, the card is drawn again with the new figures, photos kept; Send again succeeds', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const than6 = fakeSheets._store.get('Inventory').find((x) => x[0] === '756' && x[5] === '6');
  than6[6] = '25';
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(queueRows().length, 0, 'nothing sent');
  assert.equal(bot.callsTo('sendPhoto').length + bot.callsTo('sendDocument').length, 0);
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '', bLine: '9059 · shade 4 · 6 thans · 175 yd' })}\n\n⚠️ The sheet changed since this card was drawn. Check it and send again.`);
  assert.equal(session().sw.aj.photos.length, 2, 'the photos are kept');
  assert.ok(flat(lastCard(bot).args.opts.reply_markup).some((b) => b.callback_data === 'edb:sws:759:756'));
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(queueRows().length, 1);
  const aj = JSON.parse(queueRows()[0][2]);
  assert.equal(aj.b.rows[5].yards, 25, 'the request carries the rows the second card showed');
  assert.match(lastCard(bot).args.text, /^⏳ \*Submitted for approval\*/);
});

test('8c · a request naming 756 appeared before Send: nothing sent, the reason shown', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  fakeSheets._store.get('ApprovalQueue').push(waiting('4F72AAAA', { action: 'sale_bundle', items: [{ packageNo: '756', warehouse: 'Kano office' }] }));
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' })}\n\n⚠️ A switch is not possible: request R-4F72 (sale bale) is waiting and names bale 756. Decide it first.`);
  assert.equal(queueRows().length, 1, 'only the sale');
  assert.equal(bot.callsTo('sendPhoto').length + bot.callsTo('sendDocument').length, 0);
  assert.deepEqual([session().step, session().sw.ask], ['photo', '']);
});

test('8d · the queue or the stock cannot be read at Send: the could-not-check line, nothing sent', async () => {
  const queueRepo = require(path.join(SRC, 'repositories/approvalQueueRepository'));
  for (const [mod, fn] of [[queueRepo, 'getAllPending'], [inventoryRepository, 'getAll']]) {
    seed();
    const bot = createFakeBot();
    await readyToSend(bot);
    const orig = mod[fn];
    mod[fn] = async () => { throw new Error('quota'); };
    try {
      await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
    } finally { mod[fn] = orig; }
    assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' })}\n\n⚠️ ${UNREADABLE}`, fn);
    assert.equal(queueRows().length, 0, fn);
    assert.equal(session().sw.aj.photos.length, 2, fn);
  }
});

test('8e · a double tap on Send raises one request', async () => {
  seed();
  let bot = createFakeBot();
  await readyToSend(bot);
  await Promise.all([
    controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777')),
    controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777')),
  ]);
  assert.equal(queueRows().length, 1, 'two taps at once: one request');
  assert.equal(bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === '888' && /Approval required/.test(c.args.text || '')).length, 1, 'one card per admin');
  assert.equal(bot.callsTo('sendPhoto').filter((c) => String(c.args.chatId) === '888').length, 1, 'the pictures once per admin');

  seed();
  bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(queueRows().length, 1, 'a second tap after the first: one request');
  // The session ended with the first Send, so the flow's session guard
  // answers before the switch's own out-of-date check is reached.
  assert.equal(bot.callsTo('sendMessage').pop().args.text, '⏳ The Edit Bale session expired — open ✏️ Edit Bale again.');
});

test('8f · Send forged with a photo missing sends nothing', async () => {
  seed();
  const bot = createFakeBot();
  await typeAtEntry(bot, '759 to 756');
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ❗', ask: '756' })}\n\n❗ Both photos are needed: each bale's label with its cloth.`);
  assert.equal(queueRows().length, 0);
  assert.equal(bot.callsTo('sendPhoto').length, 0);
  assert.equal(session().step, 'photo');
});

/* ── 9b · review round 1: the door ───────────────────────────────────── */

test('9b · the pair typed again while ✅ Send is still reading: nothing is sent from the older tap, the new card stands', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const queueRepo = require(path.join(SRC, 'repositories/approvalQueueRepository'));
  const real = queueRepo.getAllPending;
  let release;
  const gate = new Promise((r) => { release = r; });
  let first = true;
  queueRepo.getAllPending = async (...a) => { if (first) { first = false; await gate; } return real(...a); };
  try {
    const sending = controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
    await new Promise((r) => setImmediate(r));
    // while Send waits on its read, the admin types the pair again: a fresh card, no photos
    await controller.handleMessage(bot, msg('759 to 756'));
    assert.equal(session().sw.aj.photos.length, 0);
    release();
    await sending;
  } finally { queueRepo.getAllPending = real; }
  assert.equal(queueRows().length, 0, 'the older tap sent nothing');
  assert.equal(bot.callsTo('sendPhoto').length + bot.callsTo('sendDocument').length, 0);
  assert.equal(lastCard(bot).args.text, switchCard(), 'the card on screen is the new one, asking for both photos');
});

test('9b · 📷 Replace tapped while ✅ Send is still reading: the old photo is not sent', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const queueRepo = require(path.join(SRC, 'repositories/approvalQueueRepository'));
  const real = queueRepo.getAllPending;
  let release;
  const gate = new Promise((r) => { release = r; });
  let first = true;
  queueRepo.getAllPending = async (...a) => { if (first) { first = false; await gate; } return real(...a); };
  try {
    const sending = controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
    await new Promise((r) => setImmediate(r));
    await controller.handleCallbackQuery(bot, cb('edb:swp:759', '777'));
    release();
    await sending;
  } finally { queueRepo.getAllPending = real; }
  assert.equal(queueRows().length, 0);
  assert.equal(session().sw.ask, '759', 'the card asks for the new photo of 759');
});

test('9b · ⬅ Back to card tapped while ✅ Send is still reading: nothing is raised', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const queueRepo = require(path.join(SRC, 'repositories/approvalQueueRepository'));
  const real = queueRepo.getAllPending;
  let release;
  const gate = new Promise((r) => { release = r; });
  let first = true;
  queueRepo.getAllPending = async (...a) => { if (first) { first = false; await gate; } return real.apply(queueRepo, a); };
  try {
    const sending = controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
    await new Promise((r) => setImmediate(r));
    await controller.handleCallbackQuery(bot, cb('edb:card', '777'));
    release();
    await sending;
  } finally { queueRepo.getAllPending = real; }
  assert.equal(queueRows().length, 0, 'nothing raised after Back');
  assert.equal(session().sw, undefined);
  assert.equal(bot.callsTo('sendPhoto').length + bot.callsTo('sendDocument').length, 0);
});

test('9b · the gate finds the same pair already waiting (two admins sent it at the same moment): the card says so and Send works again', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const gate = require(path.join(SRC, 'services/approvalGate'));
  const real = gate.raise;
  let calls = 0;
  gate.raise = async (...a) => { calls += 1; if (calls === 1) return { ok: false, twin: { requestId: '9b31cccc-0000-4000-8000-000000000009' } }; return real.apply(gate, a); };
  try {
    await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
    assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' })}\n\n⚠️ A switch of these two bales is already waiting for approval (R-9B31). Decide it first.`);
    assert.equal(queueRows().length, 0);
    assert.ok(!session()._submitting, 'Send is not left stuck');
    await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  } finally { gate.raise = real; }
  assert.equal(queueRows().length, 1, 'the second Send went through');
});

test('9b · 📷 Replace for a number that is neither bale of this card answers out of date', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  await controller.handleCallbackQuery(bot, cb('edb:swp:999', '777'));
  assert.equal(bot.callsTo('sendMessage').pop().args.text, OUT_OF_DATE);
  assert.equal(session().sw.ask, '', 'no photo is asked for');
});

test('9b · a number that turns out to be stored in two forms by the time of Send: nothing is sent', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const inventoryRepo = require(path.join(SRC, 'repositories/inventoryRepository'));
  const real = inventoryRepo.storedBaleNumbers;
  inventoryRepo.storedBaleNumbers = async () => new Map([[2, 759], [3, 759], [4, 759], [5, 759], [6, 759], [7, 756], [8, '756'], [9, 756], [10, 756], [11, 756], [12, 756]]);
  try { await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777')); } finally { inventoryRepo.storedBaleNumbers = real; }
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' })}\n\n⚠️ A switch is not possible: the number of bale 756 is stored in two forms on the sheet (rows 7, 8). Make them the same in the sheet first.`);
  assert.equal(queueRows().length, 0);
});

test('9b · two very long bales do not fit one request: said at Send, nothing raised', async () => {
  seed({ inventory: [...bale('759', Array.from({ length: 150 }, () => 30), { shade: '7' }), ...bale('756', Array.from({ length: 151 }, () => 30), { shade: '4' })] });
  const bot = createFakeBot();
  sessionStore.clear('777');
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('759 to 756'));
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  await controller.handleFileMessage(bot, photo('PH756', 'U756'));
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.match(lastCard(bot).args.text, /⚠️ These two bales hold too many thans for one request\. Tell the developer\.$/);
  assert.equal(queueRows().length, 0);
});

test('9b · a third picture when both are held: taken for neither bale, the card says how to change one', async () => {
  seed();
  const bot = createFakeBot();
  await readyToSend(bot);
  const held = JSON.stringify(session().sw.aj.photos);
  await controller.handleFileMessage(bot, photo('PH-EXTRA', 'U-EXTRA'));
  assert.equal(lastCard(bot).args.text, `${switchCard({ marks: '📷 759 ✅ · 📷 756 ✅', ask: '' })}\n\n📷 Both photos are held. To change one, tap *Replace 759 photo* or *Replace 756 photo* first.`);
  assert.equal(JSON.stringify(session().sw.aj.photos), held, 'both photos as they were');
  assert.ok(!bot.allText().includes('Upload receipt'), 'not answered with the receipt hint');
  assert.ok(flat(lastCard(bot).args.opts.reply_markup).some((b) => b.callback_data === 'edb:sws:759:756'), 'Send is still offered');
});

test('9b · a bale whose number is stored in two forms is refused when the number is typed, not after two photos', async () => {
  seed();
  // row 3 (than 2 of 759) holds its number as text, the others as a number
  const inventoryRepo = require(path.join(SRC, 'repositories/inventoryRepository'));
  const real = inventoryRepo.storedBaleNumbers;
  inventoryRepo.storedBaleNumbers = async () => new Map([[2, 759], [3, '759'], [4, 759], [5, 759], [6, 759], [7, 756], [8, 756], [9, 756], [10, 756], [11, 756], [12, 756]]);
  try {
    const bot = createFakeBot();
    await typeAtEntry(bot, '759 to 756');
    assert.equal(lastCard(bot).args.text, refusal(TODAY_756, 'A switch is not possible: the number of bale 759 is stored in two forms on the sheet (rows 2, 3). Make them the same in the sheet first.'));
    assert.equal(session().sw, undefined);
    assert.ok(!bot.allText().includes('🔁 Switch two bales'));
  } finally { inventoryRepo.storedBaleNumbers = real; }
});

/* ── 10 · Telegram's legacy Markdown ─────────────────────────────────── */

test('10 · a store named with _ and *: the card, a refusal and the submitted card are accepted by Telegram and read right', async () => {
  const md = require('../helpers/telegramMarkdown');
  const WH = 'Kano_office*';
  const seen = (bot) => md.parse(lastCard(bot).args.text).text;

  // A refusal naming the store.
  seed({ inventory: [...B759({ wh: WH }), ...B756({ wh: 'Lagos_2' })] });
  let bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '759 to 756');
  assert.equal(seen(bot), [
    '⚠️ 756 is already in the sheet: Lagos_2, design 9059, shade 4, container Dec26, on the shelf. A bale number is used once.',
    'A switch is not possible: 759 is at Kano_office* and 756 at Lagos_2. It needs both bales in one store.',
    '',
    '✏️ Bale 759 — bale number',
    'Now: 759',
    '',
    'Type the number printed on the bale.',
  ].join('\n'));

  // The card, the photos and the submitted card.
  seed({ inventory: [...B759({ wh: WH }), ...B756({ wh: WH })] });
  bot = md.strict(createFakeBot());
  await typeAtEntry(bot, '759 to 756');
  assert.equal(seen(bot), switchCard({ head: `🏭 ${WH} · 🚢 Dec26` }));
  await controller.handleFileMessage(bot, photo('PH759', 'U759'));
  await controller.handleFileMessage(bot, photo('PH756', 'U756'));
  assert.equal(seen(bot), switchCard({ head: `🏭 ${WH} · 🚢 Dec26`, marks: '📷 759 ✅ · 📷 756 ✅', ask: '' }));
  await controller.handleCallbackQuery(bot, cb('edb:sws:759:756', '777'));
  assert.equal(queueRows().length, 1);
  assert.match(seen(bot), new RegExp(`^⏳ Submitted for approval\\n\\n🔁 Switch bales 759 and 756 · Kano_office\\*\\n`));
});

/* ── 11 · admins only ────────────────────────────────────────────────── */

test('11 · an employee cannot open Edit Bale', async () => {
  seed();
  sessionStore.clear('4242');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '4242'));
  assert.match(bot.allText(), /✏️ Edit Bale is admin-only\./);
  const s = sessionStore.get('4242');
  assert.ok(!s || s.type !== 'edit_bale_flow', 'no Edit Bale session for an employee');
});
