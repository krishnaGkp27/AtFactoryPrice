'use strict';
/**
 * TRF-25 (owner sign-off 12-Dec-2026) — the 🚚 Transfer Stock WIZARD as it is
 * now, driven through the real controller:
 *
 *   step 4  every quantity up to 20 by tap, then the round ones, then all;
 *   step 5  several designs and shades in one request (➕ Add more goods,
 *           🎨 Another design, 🗑 Remove a line, ⬅ Back undoes the last add);
 *   step 7  "Who is it for?": one tap gives the reason and the customer,
 *           inside rule 19 (a store outside the person's area shows no
 *           customer), paged, with 🌐 All customers, 📨 Name later and
 *           🏬 Store stock;
 *   step 8  the expected supply date: four quick days or a calendar ahead;
 *   step 9  the confirm card with the facts, Send, the receipt;
 *   the same goods twice: who is refused, who may send a marked second order;
 *   the typed line and the cart door passing through steps 7 and 8;
 *   and Settings TRANSFER_PURPOSE_STEPS = 0 putting the old tile back.
 *
 * Every bot here refuses what Telegram refuses (test/helpers/telegramMarkdown):
 * a card whose Markdown would not parse fails the test that draws it.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,abdul,musa,x9,bola';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const telegramMarkdown = require('../helpers/telegramMarkdown');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const fakeSheets = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], Settings: [['key', 'value']] });
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const customersRepository = S('repositories/customersRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const transferFlow = S('flows/transferFlow');
const transferPurpose = S('services/transferPurpose');
const listPager = S('utils/listPager');
const dates = S('utils/dates');
const fmtDate = S('utils/formatDate');
const { shortTransferRef } = S('services/approvalCards');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
const AUDIT = [];
auditLogRepository.append = async (event, data, userId) => { AUDIT.push({ event, data, userId }); };

const PEOPLE = [
  { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'x9', name: 'Chidi', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '4242', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: 'bola', name: 'Bola', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '777', name: 'Ajeet', role: 'admin', status: 'active' },
  { user_id: '888', name: 'John', role: 'admin', status: 'active' },
];
usersRepository.getAll = async () => PEOPLE;
usersRepository.findByUserId = async (id) => PEOPLE.find((u) => String(u.user_id) === String(id)) || null;

let seq = 1;
const STORE = [];
const bale = (pkg, design, shade, wh = 'Lagos') => {
  seq += 1;
  return { rowIndex: seq, baleUid: `U-${pkg}`, packageNo: String(pkg), design, shade, warehouse: wh, status: 'available', productType: 'fabric', yards: 100, pricePerYard: 0 };
};
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));

/** Lagos: 9006 shade 3 ×6, 9006 shade 5 ×4, 44200 (no shade) ×8. Kano office: one bale. */
function stock() {
  STORE.length = 0;
  for (let i = 1; i <= 6; i += 1) STORE.push(bale(800 + i, '9006', '3'));
  for (let i = 1; i <= 4; i += 1) STORE.push(bale(820 + i, '9006', '5'));
  for (let i = 1; i <= 8; i += 1) STORE.push(bale(900 + i, '44200', ''));
  STORE.push(bale(700, '9006', '3', 'Kano office'));
}

const cust = (id, name, stores, bought = true, status = 'Active') => ({
  customer_id: id, name, status, stores, first_sale_at: bought ? '2026-01-05' : '',
});
const CUSTOMERS = [];
let customersDown = false;
customersRepository.getAll = async () => {
  if (customersDown) throw new Error('Sheets read failed');
  return CUSTOMERS.map((c) => ({ ...c, stores: [...(c.stores || [])] }));
};
/** Eight buyers and two who never bought for Kano office, one Lagos-only buyer, one who left. */
function customers() {
  CUSTOMERS.length = 0;
  CUSTOMERS.push(
    cust('CUST-0042', 'Sample Buyer Ltd', ['Kano office']),
    cust('CUST-0007', 'Arewa Stores', ['Kano office']),
    cust('CUST-0011', 'City Fabrics', []),
    cust('CUST-0015', 'Garki Textiles', ['Kano office']),
    cust('CUST-0050', 'Tudun Traders', ['Kano office', 'Lagos']),
    cust('CUST-0061', 'Zaria Cloth House', ['Kano office']),
    cust('CUST-0009', 'Bello & Sons', ['Kano office']),
    cust('CUST-0013', 'Dala Fabrics', ['Kano office']),
    cust('CUST-0070', 'Northern Styles', ['Kano office'], false),
    cust('CUST-0071', 'Unity Tailors', ['Kano office'], false),
    cust('CUST-0090', 'Lagos Only Ltd', ['Lagos']),
    cust('CUST-0099', 'Old Buyer', ['Kano office'], true, 'inactive'),
  );
}
// The Kano office list, in picker order: buyers A to Z, then never bought.
const KANO = ['Arewa Stores', 'Bello & Sons', 'City Fabrics', 'Dala Fabrics', 'Garki Textiles', 'Sample Buyer Ltd', 'Tudun Traders', 'Zaria Cloth House', 'Northern Styles', 'Unity Tailors'];
const at = (name) => KANO.indexOf(name);

const SETTINGS = {};
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });

const TODAY = dates.todayInLagos();
const DUE = dates.lagosDayPlus(3);
const DUE_LONG = fmtDate(DUE);
const DUE_SHORT = DUE_LONG.slice(0, 6);

const newBot = () => telegramMarkdown.strict(createFakeBot());
const kbRows = (call) => ((((call || {}).args || {}).opts || {}).reply_markup || {}).inline_keyboard || [];
const labels = (call) => kbRows(call).map((r) => r.map((b) => b.text));
const datas = (call) => kbRows(call).flat().map((b) => b.callback_data);
const textOf = (call) => (call && call.args && call.args.text) || '';
const visible = (call) => telegramMarkdown.parse(textOf(call)).text;

/** The last screen drawn in `uid`'s chat (an edit of the wizard's message, or a fresh send). */
function screen(bot, uid = '4242') {
  const mine = bot.calls.filter((c) => (c.method === 'editMessageText' && String((c.args.opts || {}).chat_id) === String(uid))
    || (c.method === 'sendMessage' && String(c.args.chatId) === String(uid)));
  return mine[mine.length - 1];
}
const sentTo = (bot, id) => bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === String(id));

function reset() {
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  for (const k of Object.keys(SETTINGS)) delete SETTINGS[k];
  customersDown = false;
  AUDIT.length = 0;
  stock();
  customers();
  transferFlow._internals.purposeSteps.force(null);
  transferFlow.setNewCustomerDoor(null);
}

const tapper = (bot, uid) => (data) => controller.handleCallbackQuery(bot, cb(data, uid));

/** Tap the chip whose text matches `re` on the last screen (if there is one). */
async function tapChip(bot, uid, re) {
  const b = kbRows(screen(bot, uid)).flat().find((x) => re.test(x.text));
  if (b) await controller.handleCallbackQuery(bot, cb(b.callback_data, uid));
  return !!b;
}

/** Tile → Lagos → 9006 → shade 3 → `n` bales: the goods screen (step 5). */
async function toGoods(bot, uid = '4242', n = 3) {
  const tap = tapper(bot, uid);
  await tap('act:transfer_stock');
  await tap('trf:wh:1');
  await tap('trf:dg:0');
  await tap('trf:sh:0');
  await tap(`trf:qty:${n}`);
  return tap;
}

/** From the goods screen: Kano office, Abdul dispatches, Musa receives → step 7. */
async function toWhoFor(bot, uid = '4242', n = 3) {
  const tap = await toGoods(bot, uid, n);
  await tap('trf:dest:0');
  await tapChip(bot, uid, /Abdul/);
  await tapChip(bot, uid, /Musa/);
  return tap;
}

/** A whole request for a listed customer, sent. @returns {Promise<{row:object, bot:object}>} */
async function sendFor(uid, customerName, { n = 3, due = DUE, second = false } = {}) {
  const bot = newBot();
  const tap = await toWhoFor(bot, uid, n);
  await tap(`trf:u:c:${at(customerName)}`);
  await tap(`trf:u:dd:${due}`);
  await tap('trf:send');
  if (second) await tap('trf:send:second');
  const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  return { row: rows[rows.length - 1], bot, rows };
}

/* ── step 4: every quantity up to 20 ───────────────────────────────────── */

test('the quantity step offers every number below the stock up to 20, then the round ones, then all of it', async () => {
  reset();
  const bot = newBot();
  const tap = tapper(bot, '4242');
  await tap('act:transfer_stock');
  await tap('trf:wh:1');
  await tap('trf:dg:0');
  await tap('trf:sh:0');
  const s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006 · 3*\n6 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  assert.deepEqual(labels(s), [['1', '2', '3', '4', '5'], ['All 6'], ['⬅ Back', '❌ Cancel']]);

  assert.deepEqual(transferFlow._internals.qtyChipValues(60),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30, 40, 50]);
  assert.deepEqual(transferFlow._internals.qtyChipValues(1), []);
  assert.deepEqual(transferFlow._internals.qtyChipValues(101).slice(-6), [25, 30, 40, 50, 75, 100]);
  assert.deepEqual(transferFlow._internals.qtyChipValues(100).slice(-5), [25, 30, 40, 50, 75], 'never a chip equal to the stock: All says it');
});

/* ── step 5: several designs and shades in one request ─────────────────── */

test('the goods screen shows the request so far; a destination tap continues with one line', async () => {
  reset();
  const bot = newBot();
  await toGoods(bot, '4242', 3);
  const s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 3 bale(s)\n\n🧵 *9006*\n • Shade 3 ×3\n\nTo which warehouse?');
  assert.deepEqual(labels(s), [['🏭 Kano office'], ['➕ Add more goods'], ['⬅ Back', '❌ Cancel']], 'no Remove with one line');
});

test('add more goods: the shades of the design just picked, what is still free, another design, and one request with three lines', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  await tap('trf:more');
  let s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006* — pick a shade:\n🛒 In this transfer · 3 bale(s)\n • 9006 · Shade 3 ×3');
  assert.deepEqual(labels(s), [['5 (4 bls)', '3 (3 bls)'], ['🎨 Another design'], ['⬅ Back', '❌ Cancel']],
    'the number beside a shade is what is still free');

  await tapChip(bot, '4242', /^5 \(/);
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006 · 5*\n4 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  assert.deepEqual(labels(s)[0], ['1', '2', '3']);
  await tap('trf:qty:2');
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 5 bale(s)\n\n🧵 *9006*\n • Shade 3 ×3\n • Shade 5 ×2\n\nTo which warehouse?');
  assert.deepEqual(labels(s), [['🏭 Kano office'], ['➕ Add more goods', '🗑 Remove a line'], ['⬅ Back', '❌ Cancel']]);

  await tap('trf:more');
  await tap('trf:another');
  s = screen(bot);
  assert.equal(textOf(s),
    '🚚 *Transfer from Lagos*\n🛒 In this transfer · 5 bale(s)\n • 9006 · Shade 3 ×3\n • 9006 · Shade 5 ×2\n\nPick a design:');
  assert.deepEqual(labels(s), [['44200 (8 bls)', '9006 (5 bls)'], ['⬅ Back', '❌ Cancel']], 'a design shows what is still free of it');

  await tapChip(bot, '4242', /^44200/);
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *44200 · Mixed*\n8 bale(s) available in Lagos.\n\nHow many bales to transfer?',
    'a design with no shade passes the shade step (MIX-1)');
  assert.deepEqual(labels(s), [['1', '2', '3', '4', '5'], ['6', '7'], ['All 8'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:qty:2');
  s = screen(bot);
  assert.equal(textOf(s),
    '🚚 *Transfer from Lagos* · 7 bale(s)\n\n🧵 *9006*\n • Shade 3 ×3\n • Shade 5 ×2\n🧵 *44200*\n • Mixed ×2\n\nTo which warehouse?');

  // ➕ Add more goods after a design with one shade or none opens the design list.
  await tap('trf:more');
  assert.match(textOf(screen(bot)), /Pick a design:$/);
});

test('the same design and shade joins its line, never above the stock, and is offered no more once it is all in', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  await tap('trf:more');
  await tapChip(bot, '4242', /^3 \(/);
  let s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006 · 3*\n3 bale(s) still free in Lagos · 3 already in this transfer.\n\nHow many more bales?');
  assert.deepEqual(labels(s), [['1', '2'], ['All 3'], ['⬅ Back', '❌ Cancel']]);
  assert.equal((await controller.handleCallbackQuery(bot, cb('trf:qty:4', '4242')), sessionStore.get('4242').lines[0].qty), 3, 'a number above what is free adds nothing');
  await tap('trf:qty:3');
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 6 bale(s)\n\n🧵 *9006*\n • Shade 3 ×6\n\nTo which warehouse?');
  await tap('trf:more');
  assert.deepEqual(labels(screen(bot))[0], ['5 (4 bls)'], 'shade 3 is all in this transfer: not offered');
});

test('a second tap of the same quantity chip adds nothing; a chip of an old quantity screen adds nothing', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 2);
  await tap('trf:qty:2');
  await tap('trf:qty:2');
  assert.deepEqual(sessionStore.get('4242').lines, [{ design: '9006', shade: '3', qty: 2 }]);
});

test('remove a line: one tap takes it out and returns to the goods; a second tap of that screen removes nothing', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  await tap('trf:more');
  await tapChip(bot, '4242', /^5 \(/);
  await tap('trf:qty:2');
  await tap('trf:rm');
  let s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 5 bale(s)\n\n🗑 Tap the line to remove:');
  assert.deepEqual(labels(s), [['9006 · Shade 3 ×3'], ['9006 · Shade 5 ×2'], ['⬅ Back']]);
  await tap('trf:rm:0');
  await tap('trf:rm:0');
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 2 bale(s)\n\n🧵 *9006*\n • Shade 5 ×2\n\nTo which warehouse?');
  assert.deepEqual(labels(s)[1], ['➕ Add more goods'], 'one line left: nothing to remove');

  // ⬅ Back from the remove screen changes nothing.
  await tap('trf:more');
  await tapChip(bot, '4242', /^3 \(/);
  await tap('trf:qty:1');
  await tap('trf:rm');
  await tap('trf:back');
  assert.equal(sessionStore.get('4242').lines.length, 2);
  assert.match(textOf(screen(bot)), /To which warehouse\?$/);
});

test('⬅ Back on the goods undoes the last addition and asks its quantity again; with nothing left the source can change', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  await tap('trf:more');
  await tapChip(bot, '4242', /^5 \(/);
  await tap('trf:qty:2');
  await tap('trf:back');
  let s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006 · 5*\n4 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  assert.deepEqual(sessionStore.get('4242').lines, [{ design: '9006', shade: '3', qty: 3 }]);
  // Still adding to a request that holds goods: the pickers return to the goods.
  await tap('trf:back');
  assert.match(textOf(screen(bot)), /^🚚 \*9006\* — pick a shade:\n🛒 In this transfer · 3 bale\(s\)/);
  await tap('trf:back');
  assert.match(textOf(screen(bot)), /^🚚 \*Transfer from Lagos\* · 3 bale\(s\)/);
  // Undo the only line: its quantity is asked again, and from there the wizard goes back as it always did.
  await tap('trf:back');
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006 · 3*\n6 bale(s) available in Lagos.\n\nHow many bales to transfer?');
  assert.deepEqual(sessionStore.get('4242').lines, []);
  await tap('trf:back');
  assert.equal(textOf(screen(bot)), '🚚 *9006* — pick a shade:');
  await tap('trf:back');
  assert.equal(textOf(screen(bot)), '🚚 *Transfer from Lagos*\n\nPick a design:');
  await tap('trf:back');
  assert.equal(textOf(screen(bot)), '🚚 *Transfer Stock*\n\nFrom which warehouse?');
});

test('a request takes at most 40 lines: at the cap the goods screen says so and offers no more', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 1);
  const max = transferFlow._internals.LINES_MAX;
  assert.equal(max, 40);
  const session = sessionStore.get('4242');
  session.lines = Array.from({ length: max }, (_, i) => ({ design: `D${String(i).padStart(2, '0')}`, shade: '1', qty: 1 }));
  sessionStore.set('4242', session);
  await tap('trf:rm');
  await tap('trf:back');
  const s = screen(bot);
  assert.match(textOf(s), /\n_This request holds 40 lines, the most one request takes\. Send it, then raise another for the rest\._\n\nTo which warehouse\?$/);
  assert.deepEqual(labels(s).slice(1), [['🗑 Remove a line'], ['⬅ Back', '❌ Cancel']], 'no Add more goods at the cap');
  await tap('trf:more');
  assert.equal(sessionStore.get('4242').step, 'dest', 'a forged Add more tap adds nothing');
  assert.ok([...visible(s)].length < 4096, 'the fullest request still fits one Telegram message');
});

/* ── step 7: who is it for ─────────────────────────────────────────────── */

test('step 7 for an employee whose own store is the destination: its customers, buyers first, eight a page', async () => {
  reset();
  const bot = newBot();
  await toWhoFor(bot, '4242', 3);
  const s = screen(bot);
  const pg = listPager.paginate(KANO, 0, 8);
  assert.equal(textOf(s),
    `🚚 *Lagos* → *Kano office* · 3 bale(s)\n\nWho is it for?\n_Kano office customers · 🆕 not bought yet_${listPager.pageSuffix(pg, '\n\n')} · A–Z`);
  assert.match(textOf(s), /page 1 of 2 · A–Z$/);
  assert.deepEqual(labels(s), [
    ['👤 Arewa Stores', '👤 Bello & Sons'],
    ['👤 City Fabrics', '👤 Dala Fabrics'],
    ['👤 Garki Textiles', '👤 Sample Buyer Ltd'],
    ['👤 Tudun Traders', '👤 Zaria Cloth House'],
    ['Next ▶'],
    ['🌐 All customers', '📨 Name later'],
    ['🏬 Store stock, no customer'],
    ['⬅ Back to goods', '❌ Cancel'],
  ]);
  assert.ok(!visible(s).includes('Lagos Only Ltd') && !JSON.stringify(labels(s)).includes('Old Buyer'));
});

test('with the ➕ New customer door wired the chip reads ❔ Not listed and opens the two ways', async () => {
  reset();
  const opened = [];
  // The door is the controller's: it is handed the chat and the person, and
  // answers whether it opened. Here it does not, so the transfer stays put.
  transferFlow.setNewCustomerDoor(async (b, chatId, userId) => {
    const live = sessionStore.get(userId);
    opened.push({ chatId, userId, step: live.step, from: live.from, anchored: live.flowMessageId });
    return false;
  });
  try {
    const bot = newBot();
    const tap = await toWhoFor(bot, '4242', 3);
    assert.deepEqual(labels(screen(bot))[5], ['🌐 All customers', '❔ Not listed']);
    await tap('trf:u:nl');
    const s = screen(bot);
    assert.equal(textOf(s),
      '👤 *The customer is not listed*\n\n'
      + '➕ *New customer*: add them now and carry on with the transfer. An admin approves the customer as usual.\n\n'
      + '📨 *Name later*: send the transfer now. The customer is named on it afterwards.');
    assert.deepEqual(labels(s), [['➕ New customer', '📨 Name later'], ['⬅ Back to customers']]);
    await tap('trf:back');
    assert.match(textOf(screen(bot)), /Who is it for\?/);
    await tap('trf:u:nl');
    await tap('trf:u:new');
    // The transfer is handed over whole, parked at its customers, with no card
    // of its own left in the chat (the door draws below; the transfer returns
    // on a fresh card).
    assert.deepEqual(opened, [{ chatId: '4242', userId: '4242', step: 'who', from: 'Lagos', anchored: null }]);
    assert.equal(bot.callsTo('deleteMessage').length, 1, 'the wizard card comes down');
    // No door opened: the transfer is still here, at its customers, on a fresh card.
    const again = bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === '4242').pop();
    assert.match(textOf(again), /Who is it for\?/);
    assert.equal(sessionStore.get('4242').lines.length, 1, 'nothing of the transfer is lost');
  } finally {
    transferFlow.setNewCustomerDoor(null);
  }
});

test('a page tap redraws the list; a chip means the same customer on whichever page it sits', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:u:pg:1');
  let s = screen(bot);
  assert.match(textOf(s), /page 2 of 2 · A–Z$/);
  assert.deepEqual(labels(s).slice(0, 2), [['🆕 Northern Styles', '🆕 Unity Tailors'], ['◀ Back']]);
  assert.deepEqual(datas(s).slice(0, 2), [`trf:u:c:${at('Northern Styles')}`, `trf:u:c:${at('Unity Tailors')}`]);
  await tap(`trf:u:c:${at('Unity Tailors')}`);
  s = screen(bot);
  assert.match(textOf(s), /^📅 \*Expected supply date\* · Unity Tailors\n/);
  assert.equal(sessionStore.get('4242').customerId, 'CUST-0071');
});

test('🌐 All customers: an employee gets the customers of their own area, an admin every active customer', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:u:all');
  let s = screen(bot);
  assert.match(textOf(s), /\n_Customers of your area · 🆕 not bought yet_/);
  assert.ok(!JSON.stringify(labels(s)).includes('Lagos Only Ltd'));
  assert.ok(labels(s).some((r) => r.includes('🏭 Kano office customers')), 'the switch back names the store');
  await tap('trf:u:st');
  assert.match(textOf(screen(bot)), /\n_Kano office customers · 🆕 not bought yet_/);

  const adminBot = newBot();
  const adminTap = await toWhoFor(adminBot, '777', 3);
  await adminTap('trf:u:all');
  s = screen(adminBot, '777');
  assert.match(textOf(s), /\n_All customers · 🆕 not bought yet_/);
  await adminTap('trf:u:pg:0');
  const all = [];
  for (let p = 0; p < 2; p += 1) { await adminTap(`trf:u:pg:${p}`); all.push(...labels(screen(adminBot, '777')).flat()); }
  assert.ok(all.includes('👤 Lagos Only Ltd'), 'an admin sees every store\'s customers');
  assert.ok(!all.some((t) => /Old Buyer/.test(t)), 'never a customer who left the list');
});

test('rule 19: a destination outside the employee\'s own area shows no customer, and says who names one', async () => {
  reset();
  const bot = newBot();
  await toWhoFor(bot, 'x9', 3);
  const s = screen(bot, 'x9');
  assert.equal(textOf(s),
    '🚚 *Lagos* → *Kano office* · 3 bale(s)\n\nWho is it for?\n'
    + '_Kano office is outside your area: its customers are not shown. Musa or an admin names the customer._');
  assert.deepEqual(labels(s), [['📨 Name later'], ['🏬 Store stock, no customer'], ['⬅ Back to goods', '❌ Cancel']]);
  // A chip of somebody else's list in this person's hands picks nobody.
  sessionStore.get('x9')._custIds = ['CUST-0042'];
  await controller.handleCallbackQuery(bot, cb('trf:u:c:0', 'x9'));
  assert.equal(sessionStore.get('x9').customerId, undefined);
  assert.equal(sessionStore.get('x9').step, 'who');
});

test('a customer who left the list since the screen was drawn is not picked; a list that cannot be read is never an empty list', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  CUSTOMERS.find((c) => c.name === 'Arewa Stores').status = 'inactive';
  await tap(`trf:u:c:${at('Arewa Stores')}`);
  let s = screen(bot);
  assert.match(textOf(s), /\n⚠️ That customer is no longer on this list\. Pick again\./);
  assert.equal(sessionStore.get('4242').customerId, undefined);

  customersDown = true;
  await tap('trf:u:retry');
  s = screen(bot);
  assert.equal(textOf(s),
    '🚚 *Lagos* → *Kano office* · 3 bale(s)\n\nWho is it for?\n⚠️ The customer list could not be read right now. Nothing is lost.');
  assert.deepEqual(labels(s), [['🔄 Try again'], ['📨 Name later'], ['🏬 Store stock, no customer'], ['⬅ Back to goods', '❌ Cancel'], ['🏠 Back to menu']]);
  customersDown = false;
  await tap('trf:u:retry');
  assert.match(textOf(screen(bot)), /_Kano office customers · 🆕 not bought yet_/);
});

test('reasons listed in Settings become chips on step 7', async () => {
  reset();
  SETTINGS.TRANSFER_REASONS = 'Trade fair; 🎪 Exhibition';
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  const s = screen(bot);
  assert.deepEqual(labels(s).slice(-4), [['🏬 Store stock, no customer'], ['📝 Trade fair'], ['🎪 Exhibition'], ['⬅ Back to goods', '❌ Cancel']]);
  await tap('trf:u:r:0');
  const c = screen(bot);
  assert.match(textOf(c), /\n\*Lagos\* → \*Kano office\*\n📝 Trade fair\nDispatcher: \*Abdul\*/);
  assert.ok(labels(c).some((r) => r.includes('📅 Add needed-by date')));
  assert.deepEqual(sessionStore.get('4242').purpose, { code: 'other', label: 'Trade fair' });
});

/* ── step 8: the expected supply date ──────────────────────────────────── */

test('step 8 for a customer: four quick days with their dates, a calendar ahead, and no past day', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  let s = screen(bot);
  assert.equal(textOf(s), '📅 *Expected supply date* · Sample Buyer Ltd\nThe goods must be at *Kano office* by this day.');
  const quick = transferPurpose.quickDays(TODAY);
  assert.deepEqual(labels(s), [...quick.map((d) => [d.label]), ['🗓 Pick from calendar'], ['⬅ Back', '❌ Cancel']]);
  assert.deepEqual(datas(s).slice(0, 5), [...quick.map((d) => `trf:u:dd:${d.iso}`), `trf:u:dm:${TODAY.slice(0, 7)}`]);
  assert.match(quick[0].label, /^📅 Today \(\d{2}-[A-Z][a-z]{2}-\d{4}\)$/);
  assert.match(quick[2].label, /^📅 In 3 days \((Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{2}-[A-Z][a-z]{2}-\d{4}\)$/);

  // A day that has passed, a day too far ahead, a date in words: asked again, nothing kept.
  for (const bad of [dates.lagosDayPlus(-1), dates.lagosDayPlus(61), 'tomorrow']) {
    await tap(`trf:u:dd:${bad}`);
    assert.match(textOf(screen(bot)), /\n⚠️ That day cannot be picked any more\. Pick again\.$/);
    assert.equal(sessionStore.get('4242').expectedOn, undefined);
  }

  await tap(`trf:u:dm:${TODAY.slice(0, 7)}`);
  s = screen(bot);
  assert.equal(textOf(s), '📅 *Pick the day* · up to 60 days ahead\nThe goods must be at *Kano office* by this day.');
  const cells = kbRows(s).flat();
  assert.ok(cells.some((b) => b.callback_data === `trf:u:dd:${TODAY}`), 'today can be picked');
  assert.ok(!cells.some((b) => b.callback_data === `trf:u:dd:${dates.lagosDayPlus(-1)}`), 'yesterday cannot');
  assert.deepEqual(labels(s).slice(-2), [['⬅ Quick dates'], ['❌ Cancel']]);
  await tap('trf:u:dq');
  assert.match(textOf(screen(bot)), /^📅 \*Expected supply date\*/);
  await tap(`trf:u:dm:${TODAY.slice(0, 7)}`);
  await tap(`trf:u:dd:${DUE}`);
  assert.equal(sessionStore.get('4242').expectedOn, DUE);
  assert.match(textOf(screen(bot)), /^🚚 \*Confirm transfer\*/);
});

test('Settings TRANSFER_EXPECTED_MAX_DAYS moves how far ahead the day may lie', async () => {
  reset();
  SETTINGS.TRANSFER_EXPECTED_MAX_DAYS = 10;
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${dates.lagosDayPlus(11)}`);
  assert.equal(sessionStore.get('4242').expectedOn, undefined);
  await tap(`trf:u:dd:${dates.lagosDayPlus(10)}`);
  assert.equal(sessionStore.get('4242').expectedOn, dates.lagosDayPlus(10));
});

/* ── step 9: confirm, send, the receipt ────────────────────────────────── */

test('for a customer: the confirm card, Send, the row, the receipt, and what the others are sent', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  const c = screen(bot);
  assert.equal(textOf(c),
    '🚚 *Confirm transfer* · 3 bale(s)\n\n🧵 *9006*\n • Shade 3 ×3\n\n'
    + '*Lagos* → *Kano office*\n'
    + `👤 For customer *Sample Buyer Ltd*\n📅 Needed by *${DUE_LONG}* · in 3d\n`
    + 'Dispatcher: *Abdul*\nReceiver: *Musa*\n\n'
    + '_This sends an ORDER — Abdul logs the actual bales when dispatching; nothing is locked until then._');
  assert.deepEqual(labels(c), [['✅ Send'], ['⬅ Back', '❌ Cancel']], 'a customer transfer keeps its date: no date button here');

  await tap('trf:send');
  const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  assert.equal(rows.length, 1);
  const { requestId, actionJSON: aj, user } = rows[0];
  assert.equal(user, '4242');
  assert.deepEqual(aj.lines, [{ design: '9006', shade: '3', qty: 3 }]);
  assert.deepEqual(transferPurpose.fieldsFrom(aj),
    { purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: DUE });
  assert.equal(aj.duplicateOf, undefined);
  const ref = shortTransferRef(requestId);

  const r = screen(bot);
  assert.equal(textOf(r),
    `✅ *Transfer ${ref} sent*\n*Lagos* → *Kano office* · 3 bale(s)\n`
    + `👤 For customer *Sample Buyer Ltd*\n📅 Needed by *${DUE_LONG}* · in 3d\n`
    + '🧵 *9006*\n • Shade 3 ×3\n\n⏳ Waiting for *Abdul* to dispatch.');
  assert.deepEqual(kbRows(r).map((row) => row.map((b) => `${b.text}|${b.callback_data}`)),
    [[`🔍 View details|trf:info:${requestId}`], ['🏠 Back to menu|act:__back__']]);
  assert.equal(sessionStore.get('4242'), null, 'the wizard is over');

  const toDispatcher = sentTo(bot, 'abdul');
  assert.equal(toDispatcher.length, 1);
  assert.match(textOf(toDispatcher[0]), new RegExp(`\\*Lagos\\* → \\*Kano office\\* · 3 bale\\(s\\)\n👤 For customer \\*Sample Buyer Ltd\\*\n📅 Needed by \\*${DUE_LONG}\\* · in 3d\n`));
  for (const admin of ['777', '888']) {
    const n = sentTo(bot, admin);
    assert.equal(n.length, 1);
    assert.equal(textOf(n[0]).split('\n')[1], `👤 Sample Buyer Ltd · 📅 ${DUE_SHORT} · in 3d`);
    assert.match(textOf(n[0]).split('\n')[0], /requested ⏳ — awaiting dispatch — 3 bale\(s\) · Lagos → Kano office$/);
  }
  const headsUp = sentTo(bot, 'musa');
  assert.equal(headsUp.length, 1, 'the receiving store hears of it at Send');
  assert.match(textOf(headsUp[0]), /^🚚 \*.+\* is coming to \*Kano office\* — 3 bale\(s\) from Lagos\n👤 Sample Buyer Ltd · /);

  const audit = AUDIT.find((a) => a.event === 'transfer.requested');
  assert.equal(audit.data.customerId, 'CUST-0042');
  assert.equal(audit.data.expectedOn, DUE);
});

test('a Send button left on an earlier card sends nothing: only the confirm card sends', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:send');
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap('trf:send');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 0);
  assert.equal(sessionStore.get('4242').step, 'date');
});

test('store stock asks no date; the confirm card can add one, change it and take it off again', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:u:stock');
  let c = screen(bot);
  assert.match(textOf(c), /\n\*Lagos\* → \*Kano office\*\n🏬 Stock for the store\nDispatcher: \*Abdul\*/);
  assert.deepEqual(labels(c), [['✅ Send'], ['📅 Add needed-by date'], ['⬅ Back', '❌ Cancel']]);

  await tap('trf:u:dt');
  let d = screen(bot);
  assert.equal(textOf(d), '📅 *Date for this transfer*\nThe goods must be at *Kano office* by this day.');
  assert.ok(!labels(d).flat().includes('🗑 No date'));
  await tap('trf:back');
  assert.match(textOf(screen(bot)), /^🚚 \*Confirm transfer\*/, '⬅ Back from the date returns to the confirm card');

  await tap('trf:u:dt');
  await tap(`trf:u:dd:${dates.lagosDayPlus(7)}`);
  c = screen(bot);
  assert.match(textOf(c), new RegExp(`\n🏬 Stock for the store\n📅 Needed by \\*${fmtDate(dates.lagosDayPlus(7))}\\* · in 7d\n`));
  assert.deepEqual(labels(c)[1], ['📅 Change needed-by date']);

  await tap('trf:u:dt');
  d = screen(bot);
  assert.equal(textOf(d),
    `📅 *Date for this transfer*\nThe goods must be at *Kano office* by this day.\n_Now: ${fmtDate(dates.lagosDayPlus(7))}_`);
  assert.deepEqual(labels(d).slice(-2), [['🗑 No date'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:u:dn');
  c = screen(bot);
  assert.ok(!textOf(c).includes('Needed by'));
  assert.deepEqual(labels(c)[1], ['📅 Add needed-by date']);

  await tap('trf:send');
  const row = (await approvalQueueRepository.getAllPending())[0];
  assert.deepEqual(transferPurpose.fieldsFrom(row.actionJSON), { purpose: { code: 'stock' } });
  assert.equal(sentTo(bot, 'musa').length, 0, 'no heads-up for store stock');
  assert.equal(textOf(sentTo(bot, '777')[0]).split('\n')[1], '🏬 Stock for the store');
});

test('name later: the person whose area holds the destination gets the button; another is told who names', async () => {
  reset();
  // Amina's own store is the destination: she may name.
  let bot = newBot();
  let tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:u:later');
  assert.equal(textOf(screen(bot)), '📅 *Expected supply date*\nThe goods must be at *Kano office* by this day.', 'no name on the first line');
  await tap(`trf:u:dd:${DUE}`);
  assert.match(textOf(screen(bot)), new RegExp(`\n👤 For a customer · to be named\n📅 Needed by \\*${DUE_LONG}\\* · in 3d\n`));
  await tap('trf:send');
  let row = (await approvalQueueRepository.getAllPending())[0];
  assert.deepEqual(transferPurpose.fieldsFrom(row.actionJSON), { purpose: { code: 'customer' }, expectedOn: DUE });
  let r = screen(bot);
  assert.deepEqual(kbRows(r).flat().map((b) => b.callback_data),
    [`trf:nc:${row.requestId}`, `trf:info:${row.requestId}`, 'act:__back__']);
  assert.ok(!textOf(r).includes('names the customer'));
  // Every admin's notice carries the button; so does the receiver's heads-up (Musa's store).
  for (const id of ['777', '888', 'musa']) {
    const n = sentTo(bot, id)[0];
    assert.equal(textOf(n).split('\n')[1], `👤 customer to be named · 📅 ${DUE_SHORT} · in 3d`);
    assert.deepEqual(labels(n), [['👤 Name the customer'], ['🔍 View details']], `to ${id}`);
  }
  assert.deepEqual(labels(sentTo(bot, 'abdul')[0]), [['✅ Accept & dispatch', '❌ Decline']], 'the dispatcher names nobody');

  // Chidi's area does not hold Kano office: no button, one line says who names.
  reset();
  bot = newBot();
  tap = await toWhoFor(bot, 'x9', 3);
  await tap('trf:u:later');
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  row = (await approvalQueueRepository.getAllPending())[0];
  r = screen(bot, 'x9');
  assert.match(textOf(r), /\n\n⏳ Waiting for \*Abdul\* to dispatch\.\n_Musa at Kano office or an admin names the customer\._$/);
  assert.deepEqual(kbRows(r).flat().map((b) => b.callback_data), [`trf:info:${row.requestId}`, 'act:__back__']);
});

/* ── back, among the new steps ─────────────────────────────────────────── */

test('⬅ Back: the confirm card to the date, the date to the customers, the customers to the goods (people asked again)', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  const key = sessionStore.get('4242').idemKey;
  assert.ok(key);
  await tap('trf:back');
  let s = screen(bot);
  assert.equal(textOf(s),
    `📅 *Expected supply date* · Sample Buyer Ltd\nThe goods must be at *Kano office* by this day.\n_Now: ${DUE_LONG}_`);
  assert.equal(sessionStore.get('4242').idemKey, undefined, 'leaving the confirm card ends the identity of that send');
  await tap('trf:back');
  assert.match(textOf(screen(bot)), /Who is it for\?/);
  await tap('trf:back');
  s = screen(bot);
  assert.match(textOf(s), /^🚚 \*Transfer from Lagos\* · 3 bale\(s\)/);
  const session = sessionStore.get('4242');
  assert.equal(session.dispatcher, null);
  assert.equal(session.receiver, null);
  assert.equal(session.purpose, undefined);
  assert.equal(session.customerId, undefined);
  assert.equal(session.expectedOn, undefined);
  // Forward again: the people are asked again, then "Who is it for?".
  await tap('trf:dest:0');
  assert.equal(textOf(screen(bot)), '🚚 Who dispatches from *Lagos*?');
  await tapChip(bot, '4242', /Abdul/);
  await tapChip(bot, '4242', /Musa/);
  assert.match(textOf(screen(bot)), /Who is it for\?/);
  // Store stock: ⬅ Back from the confirm card returns to step 7.
  await tap('trf:u:stock');
  await tap('trf:back');
  assert.match(textOf(screen(bot)), /Who is it for\?/);
});

/* ── the same goods twice ──────────────────────────────────────────────── */

test('the same goods for the SAME customer: refused, the reader sees the name they picked, and is told whom to ask', async () => {
  reset();
  const first = await sendFor('4242', 'Sample Buyer Ltd');
  const ref = shortTransferRef(first.row.requestId);
  const bot = newBot();
  const tap = await toWhoFor(bot, 'bola', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  const s = screen(bot, 'bola');
  assert.equal(textOf(s),
    `⚠️ *This load is already open — ${ref}*\n*Lagos* → *Kano office* · 3 bale(s)\n`
    + `👤 For customer *Sample Buyer Ltd*\n📅 Needed by *${DUE_LONG}* · in 3d\n`
    + '🧵 *9006*\n • Shade 3 ×3\n'
    + '⏳ *With Abdul to dispatch* · raised by Amina · today\n\n'
    + '_Sending again would create a second order for the same load. Ask Amina or an admin._');
  assert.deepEqual(labels(s), [['⬅ Back', '❌ Cancel']], 'not on that transfer: no Open; same customer: no second order');
  await tap('trf:send:second');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 1, 'a forged second-order tap sends nothing');
  await tap('trf:back:confirm');
  assert.match(textOf(screen(bot, 'bola')), /^🚚 \*Confirm transfer\*/);
});

test('the same goods for ANOTHER listed customer: an employee may send a marked second order', async () => {
  reset();
  const first = await sendFor('4242', 'Sample Buyer Ltd');
  const ref = shortTransferRef(first.row.requestId);
  const bot = newBot();
  const tap = await toWhoFor(bot, 'bola', 3);
  await tap(`trf:u:c:${at('Arewa Stores')}`);
  await tap(`trf:u:dd:${dates.lagosDayPlus(4)}`);
  await tap('trf:send');
  const s = screen(bot, 'bola');
  assert.equal(textOf(s),
    `⚠️ *This load is already open — ${ref}*\n*Lagos* → *Kano office* · 3 bale(s)\n`
    + `👤 For another customer\n📅 Needed by *${DUE_LONG}* · in 3d\n`
    + '🧵 *9006*\n • Shade 3 ×3\n'
    + '⏳ *With Abdul to dispatch* · raised by Amina · today\n\n'
    + '_Yours is for Arewa Stores. A second order is marked ⧉ and the admins are told._');
  assert.deepEqual(labels(s), [['⧉ Send as a second order'], ['⬅ Back', '❌ Cancel']]);

  await tap('trf:send:second');
  const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  assert.equal(rows.length, 2);
  const second = rows.find((r) => r.requestId !== first.row.requestId);
  assert.equal(second.actionJSON.duplicateOf, first.row.requestId);
  assert.equal(second.actionJSON.customerId, 'CUST-0007');
  const r = screen(bot, 'bola');
  assert.equal(textOf(r).split('\n')[1], `⧉ Second order · same goods as ${ref}`);
  const admin = sentTo(bot, '777')[0];
  assert.match(textOf(admin).split('\n')[0], new RegExp(`requested ⏳ — awaiting dispatch · ⧉ second order, same goods as ${ref} — 3 bale\\(s\\)`));
  assert.equal(textOf(sentTo(bot, 'abdul')[0]).split('\n')[1], `⧉ Second order · same goods as ${ref}`);
  const audit = AUDIT.filter((a) => a.event === 'transfer.requested').pop();
  assert.equal(audit.data.secondOrderBy, 'bola');
});

test('never a second order against store stock, a customer still to be named, or for store stock', async () => {
  // Open order for store stock; the new one names a listed customer.
  reset();
  let bot = newBot();
  let tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:u:stock');
  await tap('trf:send');
  bot = newBot();
  tap = await toWhoFor(bot, 'bola', 3);
  await tap(`trf:u:c:${at('Arewa Stores')}`);
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  let s = screen(bot, 'bola');
  assert.match(textOf(s), /\n🏬 Stock for the store\n/);
  assert.match(textOf(s), /_Sending again would create a second order for the same load\. Ask Amina or an admin\._$/);
  assert.deepEqual(labels(s), [['⬅ Back', '❌ Cancel']]);

  // Open order whose customer is still to be named.
  reset();
  bot = newBot();
  tap = await toWhoFor(bot, '4242', 3);
  await tap('trf:u:later');
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  bot = newBot();
  tap = await toWhoFor(bot, 'bola', 3);
  await tap(`trf:u:c:${at('Arewa Stores')}`);
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  s = screen(bot, 'bola');
  assert.match(textOf(s), /\n👤 For a customer · to be named\n/);
  assert.match(textOf(s), /_Its customer is not named yet\. Ask Amina or an admin\._$/);
  assert.deepEqual(labels(s), [['⬅ Back', '❌ Cancel']]);

  // Open order for a listed customer; the new one is for store stock.
  reset();
  await sendFor('4242', 'Sample Buyer Ltd');
  bot = newBot();
  tap = await toWhoFor(bot, 'bola', 3);
  await tap('trf:u:stock');
  await tap('trf:send');
  s = screen(bot, 'bola');
  assert.match(textOf(s), /\n👤 For another customer\n/, 'a reader who is not on that transfer does not read the name');
  assert.deepEqual(labels(s), [['⬅ Back', '❌ Cancel']]);
  assert.equal((await approvalQueueRepository.getAllPending()).length, 1);
});

test('the people on the open order and the admins can open it; an admin may send anyway, marked a second order', async () => {
  reset();
  const first = await sendFor('4242', 'Sample Buyer Ltd');
  const ref = shortTransferRef(first.row.requestId);

  // The person who raised the open order sends the same goods again.
  let bot = newBot();
  let tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  let s = screen(bot);
  assert.deepEqual(kbRows(s).map((r) => r.map((b) => `${b.text}|${b.callback_data}`)),
    [[`📋 Open ${ref}|trf:lcard:${first.row.requestId}`], ['⬅ Back|trf:back:confirm', '❌ Cancel|trf:cancel']]);
  assert.match(textOf(s), /_Sending again would create a second order for the same load\. Ask an admin\._$/);

  // An admin: Open, Send anyway, today's sentence.
  bot = newBot();
  tap = await toWhoFor(bot, '777', 3);
  await tap('trf:u:stock');
  await tap('trf:send');
  s = screen(bot, '777');
  assert.match(textOf(s), /\n👤 For customer \*Sample Buyer Ltd\*\n/, 'an admin reads the name');
  assert.match(textOf(s), /_Sending again would create a second order for the same load\. Open the existing one instead\._$/);
  assert.deepEqual(labels(s), [[`📋 Open ${ref}`], ['⚠️ Send anyway (a second order)'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:send:force');
  const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.user === '777').actionJSON.duplicateOf, first.row.requestId);
  assert.match(textOf(sentTo(bot, '888')[0]).split('\n')[0], new RegExp(`· ⧉ second order, same goods as ${ref} — `));
  // An employee's "Send anyway" tap is no admin's: nothing more is raised.
  bot = newBot();
  tap = await toWhoFor(bot, 'bola', 3);
  await tap('trf:u:stock');
  await tap('trf:send');
  await tap('trf:send:force');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 2);
});

/* ── the typed line and the cart door ──────────────────────────────────── */

test('the typed line passes through steps 7 and 8: Cancel only on the customers, Back among the new steps, the bale numbers kept', async () => {
  reset();
  const bot = newBot();
  const handled = await transferFlow.startFromText(bot, '4242', '4242', 'Transfer 801, 802 to kano');
  assert.equal(handled, true);
  const tap = tapper(bot, '4242');
  await tap('trf:pl:go');
  await tapChip(bot, '4242', /Abdul/);
  await tapChip(bot, '4242', /Musa/);
  let s = screen(bot);
  assert.match(textOf(s), /^🚚 \*Lagos\* → \*Kano office\* · 2 bale\(s\)\n\nWho is it for\?/);
  assert.deepEqual(labels(s).slice(-1), [['❌ Cancel']], 'no goods step to go back to on this door');
  await tap('trf:back');
  assert.equal(sessionStore.get('4242').step, 'who', 'a Back tap from an old card changes nothing here');
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  assert.deepEqual(labels(screen(bot)).slice(-1), [['⬅ Back', '❌ Cancel']]);
  await tap('trf:back');
  assert.match(textOf(screen(bot)), /Who is it for\?/);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  s = screen(bot);
  assert.match(textOf(s), /\n🧵 \*9006\*\n • Shade 3 ×2 \(801, 802\)\n/);
  assert.deepEqual(labels(s), [['✅ Send'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:send');
  const row = (await approvalQueueRepository.getAllPending())[0];
  assert.deepEqual(row.actionJSON.lines, [{ design: '9006', shade: '3', qty: 2, bales: ['801', '802'] }]);
  assert.equal(row.actionJSON.customerId, 'CUST-0042');
});

test('the cart door keeps its own first card, then asks for whom and by when', async () => {
  reset();
  const bot = newBot();
  await transferFlow.start(bot, '777', '777', null, { from: 'Lagos', lines: [{ design: '9006', shade: '3', qty: 2 }, { design: '44200', shade: 'DEFAULT', qty: 1 }] });
  let s = screen(bot, '777');
  assert.equal(textOf(s), '🚚 *Lagos* → to which warehouse?');
  assert.deepEqual(labels(s), [['🏭 Kano office'], ['❌ Cancel']], 'no Add more / Remove on a cart that came whole');
  const tap = tapper(bot, '777');
  await tap('trf:dest:0');
  await tapChip(bot, '777', /Abdul/);
  await tapChip(bot, '777', /Musa/);
  s = screen(bot, '777');
  assert.match(textOf(s), /^🚚 \*Lagos\* → \*Kano office\* · 3 bale\(s\)\n\nWho is it for\?/);
  await tap('trf:u:stock');
  await tap('trf:send');
  const row = (await approvalQueueRepository.getAllPending())[0];
  assert.deepEqual(row.actionJSON.lines, [{ design: '9006', shade: '3', qty: 2 }, { design: '44200', shade: '', qty: 1 }]);
  assert.deepEqual(row.actionJSON.purpose, { code: 'stock' });
});

test('goods handed to the tile (a design, a shade, a quantity) are the first line of its cart', async () => {
  reset();
  const bot = newBot();
  await transferFlow.start(bot, '4242', '4242', null, { from: 'Lagos', design: '9006', shade: '5', qty: 2 });
  const s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 2 bale(s)\n\n🧵 *9006*\n • Shade 5 ×2\n\nTo which warehouse?');
  assert.deepEqual(sessionStore.get('4242').lines, [{ design: '9006', shade: '5', qty: 2 }]);
});

/* ── names with Markdown characters ────────────────────────────────────── */

test('a customer, a store hand and a reason with Markdown characters go through every screen and read as typed', async () => {
  reset();
  CUSTOMERS.push(cust('CUST-0100', 'A_B *Stores* [x]', ['Kano office']));
  const abdul = PEOPLE.find((u) => u.user_id === 'abdul');
  const musa = PEOPLE.find((u) => u.user_id === 'musa');
  abdul.name = 'Abdul_K'; musa.name = 'Musa *M*';
  try {
    const bot = newBot(); // strict: an unparsable card throws
    const tap = await toGoods(bot, '4242', 3);
    await tap('trf:dest:0');
    await tapChip(bot, '4242', /Abdul_K/);
    await tapChip(bot, '4242', /Musa/);
    const idx = (sessionStore.get('4242')._custIds || []).indexOf('CUST-0100');
    assert.ok(idx >= 0);
    await tap(`trf:u:c:${idx}`);
    assert.equal(visible(screen(bot)).split('\n')[0], '📅 Expected supply date · A_B *Stores* [x]');
    await tap(`trf:u:dd:${DUE}`);
    const c = visible(screen(bot));
    assert.ok(c.includes('👤 For customer A_B *Stores* [x]\n'), c);
    assert.ok(c.includes('Dispatcher: Abdul_K\nReceiver: Musa *M*\n'), c);
    assert.ok(c.endsWith('This sends an ORDER — Abdul_K logs the actual bales when dispatching; nothing is locked until then.'), c);
    await tap('trf:send');
    const r = visible(screen(bot));
    assert.ok(r.includes('👤 For customer A_B *Stores* [x]\n') && r.endsWith('⏳ Waiting for Abdul_K to dispatch.'), r);
    for (const call of bot.callsTo('sendMessage')) assert.doesNotThrow(() => telegramMarkdown.parse(textOf(call)));
    // The refusing card, for a second employee who picks the same customer.
    const b2 = newBot();
    const tap2 = await toGoods(b2, 'bola', 3);
    await tap2('trf:dest:0');
    await tapChip(b2, 'bola', /Abdul_K/);
    await tapChip(b2, 'bola', /Musa/);
    await tap2(`trf:u:c:${(sessionStore.get('bola')._custIds || []).indexOf('CUST-0100')}`);
    await tap2(`trf:u:dd:${DUE}`);
    await tap2('trf:send');
    const d = visible(screen(b2, 'bola'));
    assert.ok(d.includes('👤 For customer A_B *Stores* [x]\n') && d.endsWith('Ask Amina or an admin.'), d);
  } finally {
    abdul.name = 'Abdul'; musa.name = 'Musa';
  }
});

/* ── the switch ────────────────────────────────────────────────────────── */

test('Settings TRANSFER_PURPOSE_STEPS = 0 puts the tile back exactly as it was', async () => {
  reset();
  SETTINGS.TRANSFER_PURPOSE_STEPS = 0;
  const bot = newBot();
  const tap = tapper(bot, '4242');
  await tap('act:transfer_stock');
  await tap('trf:wh:1');
  await tap('trf:dg:0');
  await tap('trf:sh:0');
  let s = screen(bot);
  assert.deepEqual(labels(s), [['1', '2', '5', 'All 6'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:qty:2');
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *2× 9006/3*\nFrom *Lagos*\n\nTo which warehouse?');
  assert.deepEqual(labels(s), [['🏭 Kano office'], ['⬅ Back', '❌ Cancel']]);
  await tap('trf:more');
  await tap('trf:rm');
  await tap('trf:u:stock');
  assert.equal(textOf(screen(bot)), '🚚 *2× 9006/3*\nFrom *Lagos*\n\nTo which warehouse?', 'the new buttons do nothing on the old tile');
  await tap('trf:dest:0');
  await tapChip(bot, '4242', /Abdul/);
  await tapChip(bot, '4242', /Musa/);
  s = screen(bot);
  assert.equal(textOf(s),
    '🚚 *Confirm transfer* — 2 bale(s)\n\n  🧵 9006 · Shade 3 · ×2 bls\n\n*Lagos* → *Kano office*\nDispatcher: *Abdul*\nReceiver: *Musa*\n\n'
    + '_This sends an ORDER — Abdul logs the actual bales when dispatching; nothing is locked until then._');
  await tap('trf:send');
  const row = (await approvalQueueRepository.getAllPending())[0];
  assert.deepEqual(transferPurpose.fieldsFrom(row.actionJSON), {});
  const r = screen(bot);
  assert.equal(textOf(r),
    `✅ *Transfer ${shortTransferRef(row.requestId)} sent*\n*Lagos* → *Kano office* · 2 bale(s)\n🧵 *9006*\n • Shade 3 ×2\n\n⏳ Waiting for *Abdul* to dispatch.`);
  assert.deepEqual(labels(r), [['🏠 Back to menu']]);
  assert.equal(sentTo(bot, 'musa').length, 0);
  assert.equal(textOf(sentTo(bot, '777')[0]).split('\n').length, 2, 'the notice has no new line');
});

test('the switch is read once, when a wizard starts: a cell changed half-way never mixes the two wizards', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  SETTINGS.TRANSFER_PURPOSE_STEPS = 0;
  await tap('trf:dest:0');
  await tapChip(bot, '4242', /Abdul/);
  await tapChip(bot, '4242', /Musa/);
  assert.match(textOf(screen(bot)), /Who is it for\?/, 'this request started on the new wizard and stays on it');
});

/* ── what the independent review of the build found (12-Dec-2026) ──────── */

test('a design code with a Markdown character goes through ➕ Add more goods: the cart summary is delivered and reads as typed', async () => {
  reset();
  for (let i = 1; i <= 3; i += 1) STORE.push(bale(950 + i, 'TR_90', '1'));
  for (let i = 1; i <= 2; i += 1) STORE.push(bale(960 + i, 'TR_90', '2'));
  const bot = newBot();
  const tap = tapper(bot, '4242');
  await tap('act:transfer_stock');
  await tap('trf:wh:1');
  assert.ok(await tapChip(bot, '4242', /^TR_90/), 'the design is on the list');
  assert.ok(await tapChip(bot, '4242', /^1 \(/));
  await tap('trf:qty:2');
  // The summary under a picker prints the design outside any bold: a code
  // with an underscore used to make Telegram refuse the picker.
  await tap('trf:more');
  const s = screen(bot);
  assert.equal(textOf(s), '🚚 *TR_90* — pick a shade:\n🛒 In this transfer · 2 bale(s)\n • TR\\_90 · Shade 1 ×2');
  assert.equal(visible(s), '🚚 TR_90 — pick a shade:\n🛒 In this transfer · 2 bale(s)\n • TR_90 · Shade 1 ×2');
  await tap('trf:another');
  assert.match(visible(screen(bot)), /\n • TR_90 · Shade 1 ×2\n\nPick a design:$/);
});

test('a picker tap left over from an earlier screen changes nothing once the request carries a customer and a date', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  const keep = (s) => JSON.stringify([s.step, s.from, s.to, s.lines, s.dispatcher, s.receiver, s.customer, s.customerId, s.expectedOn]);
  // At the date step: the refusing card's Back button is not on this screen.
  let before = keep(sessionStore.get('4242'));
  let drawn = bot.calls.length;
  await tap('trf:back:confirm');
  assert.equal(keep(sessionStore.get('4242')), before);
  assert.equal(sessionStore.get('4242').step, 'date', 'the confirm card is not reached without its day');
  await tap(`trf:u:dd:${DUE}`);
  assert.equal(sessionStore.get('4242').step, 'confirm');
  // At the confirm card: every picker of an earlier screen is dead.
  before = keep(sessionStore.get('4242'));
  drawn = bot.calls.filter((c) => c.method !== 'answerCallbackQuery').length;
  for (const data of ['trf:dest:0', 'trf:dest:1', 'trf:wh:0', 'trf:wh:1', 'trf:dg:0', 'trf:sh:0', 'trf:dp:0', 'trf:rc:0', 'trf:qty:1']) {
    await tap(data);
    assert.equal(keep(sessionStore.get('4242')), before, `${data} changes nothing at the confirm card`);
  }
  assert.equal(bot.calls.filter((c) => c.method !== 'answerCallbackQuery').length, drawn, 'and nothing is drawn');
  // The transfer still goes out exactly as the card shows it.
  await tap('trf:send');
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock').pop();
  assert.deepEqual([row.actionJSON.to, row.actionJSON.receiver, row.actionJSON.customerId, row.actionJSON.expectedOn], ['Kano office', 'musa', 'CUST-0042', DUE]);
});

test('on the goods screen a source tap from the first screen cannot swap the store under the lines; a people tap belongs to its own picker', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  await tap('trf:wh:0');
  assert.deepEqual([sessionStore.get('4242').from, sessionStore.get('4242').step], ['Lagos', 'dest']);
  await tap('trf:dest:0');
  // The dispatcher is being asked: a receiver tap is not taken for it.
  assert.equal(sessionStore.get('4242').step, 'dispatcher');
  await tap('trf:rc:0');
  assert.equal(sessionStore.get('4242').dispatcher, undefined);
  assert.equal(sessionStore.get('4242').receiver, undefined);
  await tapChip(bot, '4242', /Abdul/);
  assert.equal(sessionStore.get('4242').step, 'receiver');
  await tap('trf:dp:1');
  assert.equal(sessionStore.get('4242').dispatcher.name, 'Abdul', 'the dispatcher picked stays');
});

test('a day that passed while the confirm card was open is not stored: nothing is sent and the day is asked again', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${TODAY}`);
  assert.equal(sessionStore.get('4242').step, 'confirm');
  // Midnight in Lagos passes while the card is on screen: the day it shows is now yesterday.
  const session = sessionStore.get('4242');
  session.expectedOn = dates.lagosDayPlus(-1);
  sessionStore.set('4242', session);
  await tap('trf:send');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 0, 'nothing was sent');
  let s = screen(bot);
  assert.equal(textOf(s),
    '📅 *Expected supply date* · Sample Buyer Ltd\nThe goods must be at *Kano office* by this day.\n⚠️ Nothing was sent: that day cannot be picked any more. Pick again.');
  assert.deepEqual([sessionStore.get('4242').step, sessionStore.get('4242').expectedOn, sessionStore.get('4242').customerId], ['date', undefined, 'CUST-0042']);
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:send');
  const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actionJSON.expectedOn, DUE);

  // Store stock with a day that passed: asked again, and ⬅ Back returns to the confirm card without a day.
  reset();
  const b2 = newBot();
  const t2 = await toWhoFor(b2, '4242', 3);
  await t2('trf:u:stock');
  await t2('trf:u:dt');
  await t2(`trf:u:dd:${TODAY}`);
  const st = sessionStore.get('4242');
  st.expectedOn = dates.lagosDayPlus(-1);
  sessionStore.set('4242', st);
  await t2('trf:send');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 0);
  s = screen(b2);
  assert.match(textOf(s), /^📅 \*Date for this transfer\*\n.+\n⚠️ Nothing was sent: that day cannot be picked any more\. Pick again\.$/);
  await t2('trf:back');
  s = screen(b2);
  assert.match(textOf(s), /^🚚 \*Confirm transfer\* · 3 bale\(s\)/);
  assert.ok(!/Needed by/.test(textOf(s)), 'the confirm card carries no day now');
  await t2('trf:send');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 1, 'store stock goes out without a day');
});

test('a Send whose write is refused: the card does not claim to know, 🔄 Try again is the same send, and everyone is told once', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  const key = sessionStore.get('4242').idemKey;
  const real = approvalQueueRepository.append;
  let refuse = 1;
  approvalQueueRepository.append = async (...args) => {
    if (refuse) { refuse -= 1; throw new Error('Sheets write refused (429) for row_1'); }
    return real.apply(approvalQueueRepository, args);
  };
  try {
    await tap('trf:send');
    const s = screen(bot);
    assert.equal(textOf(s),
      '⚠️ *The transfer may not have been sent*\nSheets write refused (429) for row\\_1\n\n'
      + '_Tap 🔄 Try again. It is sent if it did not go, and never twice. Your request is kept as it is._');
    assert.deepEqual(kbRows(s).map((r) => r.map((b) => `${b.text}|${b.callback_data}`)),
      [['🔄 Try again|trf:send'], ['❌ Cancel|trf:cancel']]);
    assert.equal((await approvalQueueRepository.getAllPending()).length, 0);
    assert.equal(sentTo(bot, 'abdul').length, 0, 'nobody is told about a transfer that is not on the queue');
    // Until the answer is known the request cannot be edited (an edit would raise a second transfer).
    for (const d of ['trf:back', 'trf:u:dt', 'trf:back:confirm']) await tap(d);
    assert.deepEqual([sessionStore.get('4242').step, sessionStore.get('4242').idemKey], ['confirm', key]);
    await tap('trf:send');
    const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
    assert.equal(rows.length, 1);
    assert.match(textOf(screen(bot)), /^✅ \*Transfer .+ sent\*\n/);
    assert.equal(sentTo(bot, 'abdul').length, 1, 'the dispatcher gets the card');
    assert.equal(sentTo(bot, '777').length, 1);
    assert.equal(sentTo(bot, 'musa').length, 1, 'the receiving store hears of it');
  } finally {
    approvalQueueRepository.append = real;
  }
});

test('a Send whose write landed and then answered with an error: Try again finds it, tells everyone once and never raises a second', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  const real = approvalQueueRepository.append;
  let lie = 1;
  approvalQueueRepository.append = async (...args) => {
    const r = await real.apply(approvalQueueRepository, args);
    if (lie) { lie -= 1; throw new Error('Sheets timeout: socket hang up'); }
    return r;
  };
  try {
    await tap('trf:send');
    assert.match(textOf(screen(bot)), /^⚠️ \*The transfer may not have been sent\*\nSheets timeout: socket hang up\n/);
    assert.equal((await approvalQueueRepository.getAllPending()).length, 1, 'the row is on the queue');
    assert.equal(sentTo(bot, 'abdul').length + sentTo(bot, '777').length, 0, 'and nobody was told yet');
    await tap('trf:send');
    const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
    assert.equal(rows.length, 1, 'never a second transfer');
    assert.match(textOf(screen(bot)), /^✅ \*Transfer .+ was already sent\*\n/);
    assert.equal(sentTo(bot, 'abdul').length, 1, 'the dispatcher is told now');
    assert.match(textOf(sentTo(bot, 'abdul')[0]), /please dispatch/);
    assert.equal(sentTo(bot, '777').length, 1);
    assert.equal(sentTo(bot, '888').length, 1);
    assert.equal(sentTo(bot, 'musa').length, 1);
    assert.equal(sessionStore.get('4242'), null);
  } finally {
    approvalQueueRepository.append = real;
  }
});

test('❌ Cancel after a Send whose answer is unclear looks first: a transfer that went out is not called cancelled', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot, '4242', 3);
  await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
  await tap(`trf:u:dd:${DUE}`);
  const real = approvalQueueRepository.append;
  let lie = 1;
  approvalQueueRepository.append = async (...args) => {
    const r = await real.apply(approvalQueueRepository, args);
    if (lie) { lie -= 1; throw new Error('Sheets timeout'); }
    return r;
  };
  try {
    await tap('trf:send');
  } finally {
    approvalQueueRepository.append = real;
  }
  // The queue cannot be read: it is still not known.
  const realAll = approvalQueueRepository.getAllWithRowIndex;
  approvalQueueRepository.getAllWithRowIndex = async () => { throw new Error('Sheets read failed'); };
  try {
    await tap('trf:cancel');
  } finally {
    approvalQueueRepository.getAllWithRowIndex = realAll;
  }
  assert.match(textOf(screen(bot)), /^⚠️ \*The transfer may not have been sent\*\nIt is not known yet whether it went out \(Sheets read failed\)\.\n/);
  assert.ok(sessionStore.get('4242'), 'the request is kept');
  // Now it can be read: the transfer went out, so it is not "cancelled".
  await tap('trf:cancel');
  const s = screen(bot);
  assert.match(textOf(s), /^✅ \*Transfer .+ was already sent\*\n/);
  assert.ok(textOf(s).endsWith('\n_It went out before you cancelled. To stop it, ask Abdul or an admin to decline it._'));
  assert.equal(sentTo(bot, 'abdul').length, 1, 'and everyone is told as for any Send');
  assert.equal(sentTo(bot, '777').length, 1);
  assert.equal(sessionStore.get('4242'), null);

  // When the write really failed, Cancel cancels.
  reset();
  const b2 = newBot();
  const t2 = await toWhoFor(b2, '4242', 3);
  await t2('trf:u:stock');
  let refuse = 1;
  approvalQueueRepository.append = async (...args) => {
    if (refuse) { refuse -= 1; throw new Error('Sheets write refused'); }
    return real.apply(approvalQueueRepository, args);
  };
  try {
    await t2('trf:send');
  } finally {
    approvalQueueRepository.append = real;
  }
  await t2('trf:cancel');
  assert.equal(textOf(screen(b2)), '🚚 Transfer cancelled — nothing was moved.');
  assert.equal((await approvalQueueRepository.getAllPending()).length, 0);
  assert.equal(sessionStore.get('4242'), null);
});

test('a Send that is tried again after its own transfer went out and was declined raises nothing a second time', async () => {
  const transfersNow = async () => (await approvalQueueRepository.getAllWithRowIndex()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock');
  const landThenFail = async (tap) => {
    const real = approvalQueueRepository.append;
    let lie = 1;
    approvalQueueRepository.append = async (...args) => {
      const r = await real.apply(approvalQueueRepository, args);
      if (lie) { lie -= 1; throw new Error('Sheets timeout'); }
      return r;
    };
    try { await tap('trf:send'); } finally { approvalQueueRepository.append = real; }
  };
  for (const then of ['trf:send', 'trf:cancel']) {
    reset();
    const bot = newBot();
    const tap = await toWhoFor(bot, '4242', 3);
    await tap(`trf:u:c:${at('Sample Buyer Ltd')}`);
    await tap(`trf:u:dd:${DUE}`);
    await landThenFail(tap);
    assert.match(textOf(screen(bot)), /^⚠️ \*The transfer may not have been sent\*/);
    const first = (await transfersNow())[0];
    // Somebody who saw it on a queue declined it before the retry.
    await approvalQueueRepository.updateStatus(first.requestId, 'rejected', new Date().toISOString(), 'Abdul');
    const before = bot.callsTo('sendMessage').length;
    await tap(then);
    const all = await transfersNow();
    assert.deepEqual(all.map((t) => `${t.requestId}:${t.status}`), [`${first.requestId}:rejected`], `${then}: one transfer, and it stays closed`);
    const s = screen(bot);
    assert.equal(visible(s).split('\n')[0], `🚚 Transfer ${shortTransferRef(first.requestId)} went out, and it is closed now`);
    assert.ok(visible(s).endsWith('Your earlier tap did send it; since then it was declined or sent back. Nothing was sent again. Raise a new request if the goods are still needed.'));
    assert.deepEqual(datas(s), [`trf:info:${first.requestId}`, 'act:__back__']);
    assert.equal(bot.callsTo('sendMessage').length, before, 'nobody is told of a transfer that is closed');
    assert.equal(sessionStore.get('4242'), null);
  }
});

test('a step of the Send announcement is marked done only when its message went out, so a retry sends what failed and nothing twice', async () => {
  reset();
  const { announce } = transferFlow._internals;
  const aj = {
    action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'requested', dispatcher: 'abdul', receiver: 'musa',
    lines: [{ design: '9006', shade: '3', qty: 3 }], purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042', expectedOn: DUE,
  };
  const session = { type: 'transfer_flow', dispatcher: { user_id: 'abdul', name: 'Abdul' }, receiver: { user_id: 'musa', name: 'Musa' } };
  sessionStore.set('4242', session);
  const bot = newBot();
  const realSend = bot.sendMessage.bind(bot);
  let down = true;
  // The dispatcher's and the receiver's chats refuse the first time.
  bot.sendMessage = async (chatId, ...rest) => {
    if (down && ['abdul', 'musa'].includes(String(chatId))) throw new Error('ETELEGRAM: 502 Bad Gateway');
    return realSend(chatId, ...rest);
  };
  await announce(bot, '4242', 'TR-20261212-001', aj, session);
  assert.deepEqual(session._told, { admins: true, adminsReached: ['777', '888'] }, 'only the admins were reached');
  assert.equal(sentTo(bot, 'abdul').length, 0);
  assert.equal(sentTo(bot, '777').length, 1);
  down = false;
  await announce(bot, '4242', 'TR-20261212-001', aj, session);
  assert.deepEqual(session._told, { admins: true, adminsReached: ['777', '888'], dispatcher: true, receiver: true });
  assert.equal(sentTo(bot, 'abdul').length, 1, 'the dispatcher gets the card now');
  assert.equal(sentTo(bot, 'musa').length, 1, 'and the receiving store its line');
  assert.equal(sentTo(bot, '777').length, 1, 'the admins are not told twice');
  await announce(bot, '4242', 'TR-20261212-001', aj, session);
  assert.equal(sentTo(bot, 'abdul').length + sentTo(bot, 'musa').length + sentTo(bot, '777').length, 3, 'a third call sends nothing');

  // The admins' step, admin by admin: one whose notice failed gets it on the
  // next try, and one who was reached is not told twice.
  const s2 = { type: 'transfer_flow', dispatcher: { user_id: 'abdul', name: 'Abdul' }, receiver: { user_id: 'musa', name: 'Musa' } };
  sessionStore.set('4242', s2);
  const b2 = newBot();
  const send2 = b2.sendMessage.bind(b2);
  let adminDown = true;
  b2.sendMessage = async (chatId, ...rest) => {
    if (adminDown && String(chatId) === '777') throw new Error('ETELEGRAM: 502 Bad Gateway');
    return send2(chatId, ...rest);
  };
  await announce(b2, '4242', 'TR-20261212-002', aj, s2);
  assert.equal(s2._told.admins, undefined, 'the admins\' step is not done while one admin was not reached');
  assert.deepEqual(s2._told.adminsReached, ['888']);
  adminDown = false;
  await announce(b2, '4242', 'TR-20261212-002', aj, s2);
  assert.equal(s2._told.admins, true);
  assert.equal(sentTo(b2, '777').length, 1, 'the admin who was missed gets the notice');
  assert.equal(sentTo(b2, '888').length, 1, 'the admin who was reached is not told twice');
  assert.equal(sentTo(b2, 'abdul').length, 1);
});

test('the second-order line is on the dispatcher\'s card of a transfer the new wizard raised, and on no older or switched-off row', async () => {
  reset();
  const first = await sendFor('4242', 'Sample Buyer Ltd');
  const ref = shortTransferRef(first.row.requestId);
  // An admin sends the same goods anyway on the new wizard: the dispatcher reads that it is a second order.
  let bot = newBot();
  let tap = await toWhoFor(bot, '777', 3);
  await tap('trf:u:stock');
  await tap('trf:send');
  await tap('trf:send:force');
  let card = sentTo(bot, 'abdul').pop();
  assert.equal(textOf(card).split('\n')[1], `⧉ Second order · same goods as ${ref}`);

  // The same on the old tile (the steps switched off): the card is the one it always was.
  reset();
  SETTINGS.TRANSFER_PURPOSE_STEPS = 0;
  const plain = async (uid) => {
    const b = newBot();
    const t = tapper(b, uid);
    for (const d of ['act:transfer_stock', 'trf:wh:1', 'trf:dg:0', 'trf:sh:0', 'trf:qty:2', 'trf:dest:0']) await t(d);
    await tapChip(b, uid, /Abdul/);
    await tapChip(b, uid, /Musa/);
    await t('trf:send');
    return { b, t };
  };
  await plain('4242');
  ({ b: bot, t: tap } = await plain('777'));
  await tap('trf:send:force');
  const rows = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock');
  assert.equal(rows.length, 2);
  assert.ok(rows[1].actionJSON.duplicateOf, 'the row is marked');
  card = sentTo(bot, 'abdul').pop();
  assert.ok(!/Second order/.test(textOf(card)), 'no new line on a row that says nothing');
  assert.match(textOf(card).split('\n')[1], /^⏳ \*With Abdul to dispatch\*/);
  assert.match(textOf(sentTo(bot, '888').pop()).split('\n')[0], /· ⧉ sent anyway, duplicate of /, 'and the admins read the words they always read');
});

test('a shade name with a Markdown character goes through the goods screen, the confirm card and the dispatcher\'s card', async () => {
  reset();
  for (let i = 1; i <= 3; i += 1) STORE.push(bale(970 + i, '7711', 'Sky_Blue'));
  const bot = newBot();
  const tap = tapper(bot, '4242');
  await tap('act:transfer_stock');
  await tap('trf:wh:1');
  assert.ok(await tapChip(bot, '4242', /^7711/), 'the design is on the list');
  // One shade only: the shade step may be passed (one option is navigation).
  if (sessionStore.get('4242').step === 'shade') assert.ok(await tapChip(bot, '4242', /Sky_Blue/));
  await tap('trf:qty:2');
  let s = screen(bot);
  assert.ok(s, 'Telegram took the goods screen');
  assert.match(visible(s), /\n • .*Sky_Blue ×2\n/);
  await tap('trf:dest:0');
  await tapChip(bot, '4242', /Abdul/);
  await tapChip(bot, '4242', /Musa/);
  await tap('trf:u:stock');
  s = screen(bot);
  assert.match(visible(s), /^🚚 Confirm transfer · 2 bale\(s\)\n\n🧵 7711\n • .*Sky_Blue ×2\n/);
  await tap('trf:send');
  const card = sentTo(bot, 'abdul').pop();
  assert.ok(card, 'the dispatcher\'s card was delivered');
  assert.match(visible(card), /\n • .*Sky_Blue ×2/);
});
