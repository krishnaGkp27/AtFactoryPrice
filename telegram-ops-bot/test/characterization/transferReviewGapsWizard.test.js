'use strict';
/**
 * TRF-25 — the gaps a mutation run found in the 🚚 Transfer Stock WIZARD,
 * driven through the real controller:
 *
 *   - each tap of "Who is it for?" and of the date step belongs to its own
 *     step: a chip left on an earlier card changes nothing at the confirm card;
 *   - a transfer for a customer keeps its date: no 🗑 No date button, and a
 *     forged one changes nothing; a reason that does not exist sets nothing;
 *   - 🗑 Remove a line: an index out of range changes nothing, ⬅ Back after a
 *     removal undoes an addition that is still in the request, and a request
 *     of one line has no remove screen.
 *
 * Every bot refuses what Telegram refuses (test/helpers/telegramMarkdown).
 * People, customers, designs and stores are made up.
 */
process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242,abdul,musa';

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
const auditLogRepository = S('repositories/auditLogRepository');
const transferFlow = S('flows/transferFlow');
const dates = S('utils/dates');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};

const PEOPLE = [
  { user_id: 'abdul', name: 'Abdul', role: 'employee', status: 'active', warehouses: ['Lagos'] },
  { user_id: 'musa', name: 'Musa', role: 'employee', status: 'active', warehouses: ['Kano office'] },
  { user_id: '4242', name: 'Amina', role: 'employee', status: 'active', warehouses: ['Kano office'] },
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

const CUSTOMERS = [
  { customer_id: 'CUST-0007', name: 'Arewa Stores', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' },
  { customer_id: 'CUST-0042', name: 'Sample Buyer Ltd', status: 'Active', stores: ['Kano office'], first_sale_at: '2026-01-05' },
];
customersRepository.getAll = async () => CUSTOMERS.map((c) => ({ ...c, stores: [...c.stores] }));
const SETTINGS = {};
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...SETTINGS });

const TODAY = dates.todayInLagos();
const DUE = dates.lagosDayPlus(3);

const newBot = () => telegramMarkdown.strict(createFakeBot());
const kbRows = (call) => ((((call || {}).args || {}).opts || {}).reply_markup || {}).inline_keyboard || [];
const labels = (call) => kbRows(call).map((r) => r.map((b) => b.text));
const datas = (call) => kbRows(call).flat().map((b) => b.callback_data);
const textOf = (call) => (call && call.args && call.args.text) || '';

/** The last screen drawn in `uid`'s chat. */
function screen(bot, uid = '4242') {
  const mine = bot.calls.filter((c) => (c.method === 'editMessageText' && String((c.args.opts || {}).chat_id) === String(uid))
    || (c.method === 'sendMessage' && String(c.args.chatId) === String(uid)));
  return mine[mine.length - 1];
}
/** How many messages were drawn (sent or edited) in any chat: a tap that changes nothing draws nothing. */
const screens = (bot) => bot.calls.filter((c) => ['editMessageText', 'sendMessage', 'editMessageReplyMarkup'].includes(c.method)).length;

/** Lagos: 9006 shade 3 ×6, 9006 shade 5 ×4. Kano office: one bale. */
function reset() {
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  for (const k of Object.keys(SETTINGS)) delete SETTINGS[k];
  STORE.length = 0;
  for (let i = 1; i <= 6; i += 1) STORE.push(bale(800 + i, '9006', '3'));
  for (let i = 1; i <= 4; i += 1) STORE.push(bale(820 + i, '9006', '5'));
  STORE.push(bale(700, '9006', '3', 'Kano office'));
  transferFlow._internals.purposeSteps.force(null);
  transferFlow.setNewCustomerDoor(null);
}

const tapper = (bot, uid) => (data) => controller.handleCallbackQuery(bot, cb(data, uid));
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
  assert.match(textOf(screen(bot, uid)), /Who is it for\?/);
  return tap;
}

const FACTS = ['purpose', 'customer', 'customerId', 'customerPending', 'customerRequestId', 'expectedOn'];
const factsOf = (uid = '4242') => {
  const s = sessionStore.get(uid) || {};
  return Object.fromEntries(FACTS.map((k) => [k, s[k]]));
};

/* ── each tap belongs to its own step ─────────────────────────────────── */

test('at the confirm card, a customer chip, store stock, name later and a day left on an earlier card change nothing', async () => {
  for (const stale of ['trf:u:c:0', 'trf:u:stock', 'trf:u:later', `trf:u:dd:${TODAY}`]) {
    reset();
    const bot = newBot();
    const tap = await toWhoFor(bot);
    await tap('trf:u:c:1'); // Sample Buyer Ltd (the list is A to Z)
    await tap(`trf:u:dd:${DUE}`);
    assert.equal(sessionStore.get('4242').step, 'confirm');
    const before = factsOf();
    assert.deepEqual(before, {
      purpose: { code: 'customer' }, customer: 'Sample Buyer Ltd', customerId: 'CUST-0042',
      customerPending: undefined, customerRequestId: undefined, expectedOn: DUE,
    });
    const drawn = screens(bot);
    await tap(stale);
    assert.deepEqual(factsOf(), before, `${stale}: the facts are unchanged`);
    assert.equal(sessionStore.get('4242').step, 'confirm', `${stale}: still at the confirm card`);
    assert.equal(screens(bot), drawn, `${stale}: nothing is drawn`);
  }
});

test('a reason that does not exist sets no purpose and leaves "Who is it for?" on screen', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot);
  const drawn = screens(bot);
  await tap('trf:u:r:9');
  assert.equal(sessionStore.get('4242').purpose, undefined);
  assert.equal(sessionStore.get('4242').step, 'who');
  assert.equal(screens(bot), drawn, 'nothing is drawn');
});

test('the date screen of a transfer for a customer offers no 🗑 No date, and a forged one keeps the date', async () => {
  reset();
  const bot = newBot();
  const tap = await toWhoFor(bot);
  await tap('trf:u:c:1');
  await tap(`trf:u:dd:${DUE}`);
  await tap('trf:u:dt');
  const d = screen(bot);
  assert.equal(sessionStore.get('4242').step, 'date');
  assert.ok(!datas(d).includes('trf:u:dn'), 'no No date button for a customer');
  assert.deepEqual(labels(d).slice(-2), [['🗓 Pick from calendar'], ['⬅ Back', '❌ Cancel']]);

  const drawn = screens(bot);
  await tap('trf:u:dn');
  assert.equal(sessionStore.get('4242').expectedOn, DUE, 'the date is kept');
  assert.equal(sessionStore.get('4242').step, 'date', 'the date screen stays');
  assert.equal(screens(bot), drawn, 'nothing is drawn');
});

/* ── 🗑 Remove a line ─────────────────────────────────────────────────── */

/** Goods: 9006/3 ×3, then ➕ 9006/5 ×2. */
async function twoLines(bot) {
  const tap = await toGoods(bot, '4242', 3);
  await tap('trf:more');
  await tapChip(bot, '4242', /^5 \(/);
  await tap('trf:qty:2');
  assert.deepEqual(sessionStore.get('4242').lines, [{ design: '9006', shade: '3', qty: 3 }, { design: '9006', shade: '5', qty: 2 }]);
  return tap;
}

test('remove a line with an index out of range: nothing changes, nothing throws, the goods come back', async () => {
  reset();
  const bot = newBot();
  const tap = await twoLines(bot);
  await tap('trf:rm');
  assert.equal(sessionStore.get('4242').step, 'remove');
  for (const i of [2, 9, -1]) {
    await tap('trf:rm');
    await assert.doesNotReject(() => tap(`trf:rm:${i}`));
    assert.deepEqual(sessionStore.get('4242').lines, [{ design: '9006', shade: '3', qty: 3 }, { design: '9006', shade: '5', qty: 2 }], `index ${i}`);
    const s = screen(bot);
    assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 5 bale(s)\n\n🧵 *9006*\n • Shade 3 ×3\n • Shade 5 ×2\n\nTo which warehouse?', `index ${i}`);
  }
});

test('after a line is removed, ⬅ Back on the goods undoes the last addition still in the request', async () => {
  reset();
  const bot = newBot();
  const tap = await twoLines(bot);
  await tap('trf:rm');
  await tap('trf:rm:1'); // 9006/5, the line added last
  let s = screen(bot);
  assert.equal(textOf(s), '🚚 *Transfer from Lagos* · 3 bale(s)\n\n🧵 *9006*\n • Shade 3 ×3\n\nTo which warehouse?');
  await tap('trf:back');
  s = screen(bot);
  assert.equal(textOf(s), '🚚 *9006 · 3*\n6 bale(s) available in Lagos.\n\nHow many bales to transfer?',
    'the quantity of 9006/3 is asked again, never the removed 9006/5');
  assert.deepEqual(sessionStore.get('4242').lines, []);
  assert.equal(sessionStore.get('4242').shade, '3');
});

test('a request of one line has no remove screen: a 🗑 tap draws nothing', async () => {
  reset();
  const bot = newBot();
  const tap = await toGoods(bot, '4242', 3);
  const drawn = screens(bot);
  await tap('trf:rm');
  assert.equal(sessionStore.get('4242').step, 'dest');
  assert.equal(screens(bot), drawn, 'no remove screen');
  assert.deepEqual(sessionStore.get('4242').lines, [{ design: '9006', shade: '3', qty: 3 }]);
});
