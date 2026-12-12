'use strict';
/**
 * TRF-25 (owner sign-off 12-Dec-2026) — what can still be done to a transfer
 * AFTER Send, driven through the real controller:
 *
 *   👤 Name the customer: who may (every admin; the person who raised it and
 *      the receiver when the destination is in their own area; never the
 *      dispatcher), whom they may name (rule 19), asked once, cannot be
 *      changed, everyone on the transfer told in one line;
 *   📅 Change / Add needed-by date: the person who raised it until the day
 *      has passed, an admin at any time, while the transfer is open; store
 *      stock may take its date off again; everyone told in one line;
 *   and the one line the people on a transfer get when the request of its
 *   NEW customer is decided.
 *
 * Every button is session-free: the tests tap them with no session at all,
 * and from chats that never opened the wizard. Every bot refuses what
 * Telegram refuses (test/helpers/telegramMarkdown).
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
const transferService = S('services/transferService');
const listPager = S('utils/listPager');
const dates = S('utils/dates');
const fmtDate = S('utils/formatDate');
const { shortTransferRef } = S('services/approvalCards');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
const AUDIT = [];
auditLogRepository.append = async (event, data, userId) => { AUDIT.push({ event, data, userId }); };
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });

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
const bale = (pkg, wh = 'Lagos') => {
  seq += 1;
  return { rowIndex: seq, baleUid: `U-${pkg}`, packageNo: String(pkg), design: '9006', shade: '3', warehouse: wh, status: 'available', productType: 'fabric', yards: 100, pricePerYard: 0 };
};
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));

const cust = (id, name, stores, bought = true) => ({ customer_id: id, name, status: 'Active', stores, first_sale_at: bought ? '2026-01-05' : '' });
const CUSTOMERS = [];
let customersDown = false;
customersRepository.getAll = async () => {
  if (customersDown) throw new Error('Sheets read failed');
  return CUSTOMERS.map((c) => ({ ...c, stores: [...(c.stores || [])] }));
};
// The Kano office list, in picker order: buyers A to Z, then never bought.
const KANO = [
  ['CUST-20260301-007', 'Arewa Stores'], ['CUST-20260301-009', 'Bello & Sons'], ['CUST-20260301-011', 'City Fabrics'],
  ['CUST-20260301-013', 'Dala Fabrics'], ['CUST-20260301-015', 'Garki Textiles'], ['CUST-20260301-042', 'Sample Buyer Ltd'],
  ['CUST-20260301-050', 'Tudun Traders'], ['CUST-20260301-061', 'Zaria Cloth House'],
];
const FRESH = [['CUST-20260301-070', 'Northern Styles'], ['CUST-20260301-071', 'Unity Tailors']];
const SAMPLE = 'CUST-20260301-042';
const LAGOS_ONLY = 'CUST-20260301-090';

const DUE = dates.lagosDayPlus(3);
const DUE_LONG = fmtDate(DUE);
const DUE_SHORT = DUE_LONG.slice(0, 6);

const newBot = () => telegramMarkdown.strict(createFakeBot());
const kbRows = (call) => ((((call || {}).args || {}).opts || {}).reply_markup || {}).inline_keyboard || [];
const labels = (call) => kbRows(call).map((r) => r.map((b) => b.text));
const pairs = (call) => kbRows(call).map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const textOf = (call) => (call && call.args && call.args.text) || '';
const visible = (call) => telegramMarkdown.parse(textOf(call)).text;
const sentTo = (bot, id) => bot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === String(id));
const lastEdit = (bot) => bot.callsTo('editMessageText').pop();
const toasts = (bot) => bot.callsTo('answerCallbackQuery').map((c) => (c.args.opts || {}).text).filter(Boolean);
const tap = (bot, data, uid, msgId = 900) => controller.handleCallbackQuery(bot, cb(data, uid, msgId));
const rowOf = (id) => approvalQueueRepository.getByRequestId(id);

function reset() {
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  customersDown = false;
  AUDIT.length = 0;
  STORE.length = 0;
  for (let i = 1; i <= 6; i += 1) STORE.push(bale(800 + i));
  STORE.push(bale(700, 'Kano office'));
  CUSTOMERS.length = 0;
  for (const [id, name] of KANO) CUSTOMERS.push(cust(id, name, ['Kano office']));
  for (const [id, name] of FRESH) CUSTOMERS.push(cust(id, name, ['Kano office'], false));
  CUSTOMERS.push(cust(LAGOS_ONLY, 'Lagos Only Ltd', ['Lagos']));
  transferFlow._internals.purposeSteps.force(null);
  transferFlow.setNewCustomerDoor(null);
}

/**
 * Raise Lagos → Kano office, 3 bales (Abdul dispatches, Musa receives) through
 * the real wizard. `what`: 'later' (a customer, to be named) · 'stock' ·
 * 'stock+date' · a customer id.
 */
async function raise(uid, what) {
  const bot = newBot();
  const t = (data) => controller.handleCallbackQuery(bot, cb(data, uid));
  const chip = async (re) => {
    const calls = bot.calls.filter((c) => ['editMessageText', 'sendMessage'].includes(c.method));
    const b = kbRows(calls[calls.length - 1]).flat().find((x) => re.test(x.text));
    if (b) await t(b.callback_data);
  };
  await t('act:transfer_stock');
  await t('trf:wh:1');
  await t('trf:dg:0');
  await t('trf:sh:0');
  await t('trf:qty:3');
  await t('trf:dest:0');
  await chip(/Abdul/);
  await chip(/Musa/);
  if (what === 'later') { await t('trf:u:later'); await t(`trf:u:dd:${DUE}`); }
  else if (what === 'stock') { await t('trf:u:stock'); }
  else if (what === 'stock+date') { await t('trf:u:stock'); await t('trf:u:dt'); await t(`trf:u:dd:${DUE}`); }
  else {
    const idx = (sessionStore.get(uid)._custIds || []).indexOf(what);
    assert.ok(idx >= 0, `customer ${what} is on ${uid}'s list`);
    await t(`trf:u:c:${idx}`);
    await t(`trf:u:dd:${DUE}`);
  }
  await t('trf:send');
  const row = (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON.action === 'transfer_stock').pop();
  assert.ok(row, 'the transfer was raised');
  return { requestId: row.requestId, ref: shortTransferRef(row.requestId), bot };
}

/* ── 👤 Name the customer ──────────────────────────────────────────────── */

test('the person who raised it names the customer: the list, asked once, saved, everyone told in one line', async () => {
  reset();
  const { requestId, ref } = await raise('4242', 'later');
  const bot = newBot();
  await tap(bot, `trf:nc:${requestId}`, '4242');
  let s = lastEdit(bot);
  const pg = listPager.paginate([...KANO, ...FRESH], 0, 8);
  assert.equal(textOf(s),
    `👤 *Name the customer of ${ref}*\n*Lagos* → *Kano office* · 3 bale(s)\n_Kano office customers · 🆕 not bought yet_${listPager.pageSuffix(pg, '\n\n')} · A–Z`);
  assert.deepEqual(pairs(s), [
    [`👤 Arewa Stores|trf:ncc:${requestId}:${KANO[0][0]}`, `👤 Bello & Sons|trf:ncc:${requestId}:${KANO[1][0]}`],
    [`👤 City Fabrics|trf:ncc:${requestId}:${KANO[2][0]}`, `👤 Dala Fabrics|trf:ncc:${requestId}:${KANO[3][0]}`],
    [`👤 Garki Textiles|trf:ncc:${requestId}:${KANO[4][0]}`, `👤 Sample Buyer Ltd|trf:ncc:${requestId}:${SAMPLE}`],
    [`👤 Tudun Traders|trf:ncc:${requestId}:${KANO[6][0]}`, `👤 Zaria Cloth House|trf:ncc:${requestId}:${KANO[7][0]}`],
    [`Next ▶|trf:ncl:${requestId}:s:1`],
    [`🌐 All customers|trf:ncl:${requestId}:a:0`],
    [`⬅ Back|trf:info:${requestId}`],
  ]);
  for (const b of kbRows(s).flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);

  await tap(bot, `trf:ncl:${requestId}:s:1`, '4242');
  s = lastEdit(bot);
  assert.deepEqual(labels(s).slice(0, 2), [['🆕 Northern Styles', '🆕 Unity Tailors'], ['◀ Back']]);
  assert.match(textOf(s), /page 2 of 2 · A–Z$/);

  await tap(bot, `trf:ncc:${requestId}:${SAMPLE}`, '4242');
  s = lastEdit(bot);
  assert.equal(textOf(s), `👤 Name *Sample Buyer Ltd* as the customer of *${ref}*?\n_It cannot be changed afterwards._`);
  assert.deepEqual(pairs(s), [[`✅ Yes, name|trf:ncy:${requestId}:${SAMPLE}`], [`⬅ Back|trf:nc:${requestId}`]]);
  assert.equal((await rowOf(requestId)).actionJSON.customerId, undefined, 'asking saves nothing');

  const b2 = newBot();
  await tap(b2, `trf:ncy:${requestId}:${SAMPLE}`, '4242');
  const aj = (await rowOf(requestId)).actionJSON;
  assert.equal(aj.customer, 'Sample Buyer Ltd');
  assert.equal(aj.customerId, SAMPLE);
  assert.equal(aj.customerNamedBy, '4242');
  assert.ok(aj.customerNamedAt);
  assert.equal(aj.expectedOn, DUE, 'the date stays');
  // The tapped message becomes the transfer's own view, which now names the customer.
  s = lastEdit(b2);
  assert.match(textOf(s), new RegExp(`\n\\*Lagos\\* → \\*Kano office\\* · 3 bale\\(s\\)\n👤 For customer \\*Sample Buyer Ltd\\*\n📅 Needed by \\*${DUE_LONG}\\* · in 3d\n`));
  assert.ok(!labels(s).flat().includes('👤 Name the customer'), 'named: the button is gone');
  // Everyone on the transfer, minus the person who named, gets ONE line.
  for (const id of ['abdul', 'musa', '777', '888']) {
    const got = sentTo(b2, id);
    assert.equal(got.length, 1, `one line to ${id}`);
    assert.equal(textOf(got[0]), `👤 *${ref}* is for *Sample Buyer Ltd* · named by Amina`);
    assert.deepEqual(pairs(got[0]), [[`🔍 View details|trf:info:${requestId}`]]);
  }
  assert.equal(sentTo(b2, '4242').length, 0, 'the person who named is not told again');
  assert.ok(AUDIT.some((a) => a.event === 'transfer.customer_named' && a.data.customerId === SAMPLE && a.userId === '4242'));
});

test('a name cannot be changed: a second Yes, an old picker and an old ask all say so and change nothing', async () => {
  reset();
  const { requestId } = await raise('4242', 'later');
  await tap(newBot(), `trf:ncy:${requestId}:${SAMPLE}`, '4242');
  for (const data of [`trf:ncy:${requestId}:${KANO[0][0]}`, `trf:nc:${requestId}`, `trf:ncc:${requestId}:${KANO[0][0]}`, `trf:ncl:${requestId}:a:0`]) {
    const bot = newBot();
    await tap(bot, data, '777');
    assert.deepEqual(toasts(bot), ['Already named: Sample Buyer Ltd.'], data);
    assert.equal((await rowOf(requestId)).actionJSON.customerId, SAMPLE);
    assert.equal(bot.callsTo('sendMessage').length, 0, 'nobody is told a second time');
    // The card the tap came from is redrawn as the transfer stands.
    assert.match(textOf(lastEdit(bot)), /👤 For customer \*Sample Buyer Ltd\*/);
  }
});

test('who may name: the receiver of the store and an admin may; the dispatcher, a requester outside the area and a bystander may not', async () => {
  reset();
  // Chidi (Lagos) raised it: Kano office is outside his area.
  const { requestId, ref } = await raise('x9', 'later');
  for (const [uid, why] of [['abdul', 'the dispatcher'], ['x9', 'the requester outside the area'], ['bola', 'a bystander']]) {
    const bot = newBot();
    await tap(bot, `trf:nc:${requestId}`, uid);
    assert.deepEqual(toasts(bot), ['An admin, or the receiving store\'s own people, name the customer of this transfer.'], why);
    assert.equal(bot.callsTo('editMessageText').length, 0, `${why}: nothing is drawn`);
    const b2 = newBot();
    await tap(b2, `trf:ncy:${requestId}:${SAMPLE}`, uid);
    assert.equal((await rowOf(requestId)).actionJSON.customerId, undefined, `${why}: a forged Yes names nobody`);
    assert.equal(b2.callsTo('sendMessage').length, 0);
  }
  // The receiver (Musa, Kano office) may.
  const bot = newBot();
  await tap(bot, `trf:nc:${requestId}`, 'musa');
  assert.match(textOf(lastEdit(bot)), new RegExp(`^👤 \\*Name the customer of ${ref}\\*`));
  await tap(bot, `trf:ncy:${requestId}:${SAMPLE}`, 'musa');
  assert.equal((await rowOf(requestId)).actionJSON.customerNamedBy, 'musa');
  assert.equal(textOf(sentTo(bot, 'x9')[0]), `👤 *${ref}* is for *Sample Buyer Ltd* · named by Musa`, 'the requester is told');
  assert.equal(sentTo(bot, 'musa').length, 0);
});

test('whom they may name (rule 19): an employee only a customer of their own area, an admin any active customer', async () => {
  reset();
  const { requestId } = await raise('4242', 'later');
  let bot = newBot();
  await tap(bot, `trf:ncl:${requestId}:a:0`, '4242');
  let s = lastEdit(bot);
  assert.match(textOf(s), /\n_Customers of your area · 🆕 not bought yet_/);
  assert.ok(labels(s).some((r) => r.includes('🏭 Kano office customers')));
  bot = newBot();
  await tap(bot, `trf:ncc:${requestId}:${LAGOS_ONLY}`, '4242');
  assert.deepEqual(toasts(bot), ['That customer is no longer on your list. Pick again.']);
  bot = newBot();
  await tap(bot, `trf:ncy:${requestId}:${LAGOS_ONLY}`, '4242');
  assert.deepEqual(toasts(bot), ['That customer is not on your list.']);
  assert.equal((await rowOf(requestId)).actionJSON.customerId, undefined);

  bot = newBot();
  await tap(bot, `trf:ncl:${requestId}:a:0`, '777');
  s = lastEdit(bot);
  assert.match(textOf(s), /\n_All customers · 🆕 not bought yet_/);
  assert.ok(labels(s).flat().includes('👤 Lagos Only Ltd'), 'an admin is offered every store\'s customers');
  await tap(bot, `trf:ncy:${requestId}:${LAGOS_ONLY}`, '777');
  assert.equal((await rowOf(requestId)).actionJSON.customer, 'Lagos Only Ltd');
});

test('a customer list that cannot be read changes nothing and offers a retry; a transfer closed without arriving takes no name', async () => {
  reset();
  const { requestId, ref } = await raise('4242', 'later');
  customersDown = true;
  let bot = newBot();
  await tap(bot, `trf:nc:${requestId}`, '777');
  let s = lastEdit(bot);
  assert.equal(textOf(s),
    `👤 *Name the customer of ${ref}*\n*Lagos* → *Kano office* · 3 bale(s)\n⚠️ The customer list could not be read right now. Nothing was changed.`);
  assert.deepEqual(pairs(s), [[`🔄 Try again|trf:nc:${requestId}`], [`⬅ Back|trf:info:${requestId}`]]);
  bot = newBot();
  await tap(bot, `trf:ncy:${requestId}:${SAMPLE}`, '777');
  assert.deepEqual(toasts(bot), ['Nothing was changed: the customer could not be saved right now. Try again in a minute.']);
  assert.equal((await rowOf(requestId)).actionJSON.customerId, undefined);
  customersDown = false;

  // Declined before dispatch: for nobody any more.
  await approvalQueueRepository.updateStatus(requestId, 'rejected');
  bot = newBot();
  await tap(bot, `trf:nc:${requestId}`, '777');
  assert.equal(toasts(bot).length, 1);
  assert.equal(bot.callsTo('editMessageText').length, 0);
  const res = await transferService.nameCustomer(requestId, '777', SAMPLE);
  assert.deepEqual(res, { ok: false, message: 'This transfer closed without arriving: no customer is named on it.' });
});

/* ── 📅 Change / Add needed-by date ────────────────────────────────────── */

test('the person who raised it moves the date: the screen, saved, the own view redrawn, everyone told in one line', async () => {
  reset();
  const { requestId, ref } = await raise('4242', SAMPLE);
  const bot = newBot();
  await tap(bot, `trf:cd:${requestId}`, '4242');
  let s = lastEdit(bot);
  assert.equal(textOf(s),
    `📅 *Expected supply date* · Sample Buyer Ltd\nThe goods must be at *Kano office* by this day.\n_${ref} · now: ${DUE_LONG}_`);
  const quick = S('services/transferPurpose').quickDays(dates.todayInLagos());
  assert.deepEqual(pairs(s), [
    ...quick.map((d) => [`${d.label}|trf:cx:${requestId}:dd:${d.iso}`]),
    [`🗓 Pick from calendar|trf:cx:${requestId}:dm:${DUE.slice(0, 7)}`],
    [`⬅ Back|trf:info:${requestId}`],
  ], 'a customer transfer has no "No date"');
  for (const b of kbRows(s).flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64, b.callback_data);

  const NEW = dates.lagosDayPlus(7);
  const b2 = newBot();
  await tap(b2, `trf:cx:${requestId}:dd:${NEW}`, '4242');
  const aj = (await rowOf(requestId)).actionJSON;
  assert.equal(aj.expectedOn, NEW);
  assert.equal(aj.expectedMovedBy, '4242');
  assert.match(textOf(lastEdit(b2)), new RegExp(`\n📅 Needed by \\*${fmtDate(NEW)}\\* · in 7d\n`));
  for (const id of ['abdul', 'musa', '777', '888']) {
    const got = sentTo(b2, id);
    assert.equal(got.length, 1, `one line to ${id}`);
    assert.equal(textOf(got[0]), `📅 *${ref}* now needed by *${fmtDate(NEW)}* (was ${DUE_SHORT}) · Amina`);
    assert.deepEqual(pairs(got[0]), [[`🔍 View details|trf:info:${requestId}`]]);
  }
  assert.equal(sentTo(b2, '4242').length, 0);
  assert.ok(AUDIT.some((a) => a.event === 'transfer.date_moved'));

  // The same day again changes nothing and tells nobody.
  const b3 = newBot();
  await tap(b3, `trf:cx:${requestId}:dd:${NEW}`, '4242');
  assert.equal(b3.callsTo('sendMessage').length, 0);
});

test('a day that has passed or lies too far ahead is asked again; the calendar offers the days ahead only', async () => {
  reset();
  const { requestId } = await raise('4242', SAMPLE);
  for (const bad of [dates.lagosDayPlus(-1), dates.lagosDayPlus(61), 'someday']) {
    const bot = newBot();
    await tap(bot, `trf:cx:${requestId}:dd:${bad}`, '4242');
    assert.match(textOf(lastEdit(bot)), /\n⚠️ That day cannot be picked any more\. Pick again\.$/, bad);
    assert.equal((await rowOf(requestId)).actionJSON.expectedOn, DUE);
    assert.equal(bot.callsTo('sendMessage').length, 0);
  }
  const bot = newBot();
  const today = dates.todayInLagos();
  await tap(bot, `trf:cx:${requestId}:dm:${today.slice(0, 7)}`, '4242');
  const s = lastEdit(bot);
  assert.match(textOf(s), /^📅 \*Pick the day\* · up to 60 days ahead\nThe goods must be at \*Kano office\* by this day\.\n_.+_$/);
  const cells = kbRows(s).flat().map((b) => b.callback_data);
  assert.ok(cells.includes(`trf:cx:${requestId}:dd:${today}`));
  assert.ok(!cells.includes(`trf:cx:${requestId}:dd:${dates.lagosDayPlus(-1)}`));
  assert.ok(cells.includes(`trf:cx:${requestId}:dq`));
  await tap(bot, `trf:cx:${requestId}:dq`, '4242');
  assert.match(textOf(lastEdit(bot)), /^📅 \*Expected supply date\* · Sample Buyer Ltd\n/);
  await tap(bot, `trf:cx:${requestId}:noop`, '4242');
  assert.equal((await rowOf(requestId)).actionJSON.expectedOn, DUE);
});

test('who may move the date: the requester until the day has passed, an admin at any time, nobody else, and nobody once it is closed', async () => {
  reset();
  const { requestId, ref } = await raise('4242', SAMPLE);
  for (const uid of ['abdul', 'musa', 'bola']) {
    const bot = newBot();
    await tap(bot, `trf:cd:${requestId}`, uid);
    assert.deepEqual(toasts(bot), ['The person who raised this transfer, or an admin, moves its date.'], uid);
    await tap(bot, `trf:cx:${requestId}:dd:${dates.lagosDayPlus(5)}`, uid);
    assert.equal((await rowOf(requestId)).actionJSON.expectedOn, DUE, `${uid}: a forged day moves nothing`);
    assert.equal(bot.callsTo('sendMessage').length, 0);
  }
  // The day has passed: the requester can no longer wipe out the late mark.
  await approvalQueueRepository.updateActionJSON(requestId, { expectedOn: dates.lagosDayPlus(-1) });
  let bot = newBot();
  await tap(bot, `trf:cd:${requestId}`, '4242');
  assert.deepEqual(toasts(bot), ['The day has passed: an admin can still move the date.']);
  await tap(bot, `trf:cx:${requestId}:dd:${dates.lagosDayPlus(5)}`, '4242');
  assert.equal((await rowOf(requestId)).actionJSON.expectedOn, dates.lagosDayPlus(-1));
  // An admin can.
  bot = newBot();
  await tap(bot, `trf:cx:${requestId}:dd:${dates.lagosDayPlus(5)}`, '777');
  assert.equal((await rowOf(requestId)).actionJSON.expectedOn, dates.lagosDayPlus(5));
  assert.equal(textOf(sentTo(bot, '4242')[0]),
    `📅 *${ref}* now needed by *${fmtDate(dates.lagosDayPlus(5))}* (was ${fmtDate(dates.lagosDayPlus(-1)).slice(0, 6)}) · Ajeet`);
  assert.equal(sentTo(bot, '777').length, 0);
  assert.equal(sentTo(bot, '888').length, 1);
  // Closed: nobody.
  await approvalQueueRepository.updateStatus(requestId, 'approved');
  bot = newBot();
  await tap(bot, `trf:cd:${requestId}`, '777');
  assert.deepEqual(toasts(bot), ['This transfer is closed: its date can no longer be moved.']);
  await tap(bot, `trf:cx:${requestId}:dd:${dates.lagosDayPlus(9)}`, '777');
  assert.equal((await rowOf(requestId)).actionJSON.expectedOn, dates.lagosDayPlus(5));
});

test('store stock: a date can be added, and taken off again; a transfer for a customer keeps its date', async () => {
  reset();
  const { requestId, ref } = await raise('4242', 'stock');
  let bot = newBot();
  await tap(bot, `trf:cd:${requestId}`, '4242');
  let s = lastEdit(bot);
  assert.equal(textOf(s), `📅 *Date for this transfer*\nThe goods must be at *Kano office* by this day.\n_${ref} · no date yet_`);
  assert.ok(!labels(s).flat().includes('🗑 No date'));
  await tap(bot, `trf:cx:${requestId}:dd:${DUE}`, '4242');
  assert.equal((await rowOf(requestId)).actionJSON.expectedOn, DUE);
  assert.equal(textOf(sentTo(bot, '777')[0]), `📅 *${ref}* now needed by *${DUE_LONG}* · Amina`, 'a first date has no "was"');

  bot = newBot();
  await tap(bot, `trf:cd:${requestId}`, '4242');
  s = lastEdit(bot);
  assert.deepEqual(pairs(s).slice(-2), [[`🗑 No date|trf:cx:${requestId}:dn`], [`⬅ Back|trf:info:${requestId}`]]);
  await tap(bot, `trf:cx:${requestId}:dn`, '4242');
  assert.ok(!(await rowOf(requestId)).actionJSON.expectedOn, 'the date is gone');
  assert.deepEqual(S('services/transferPurpose').fieldsFrom((await rowOf(requestId)).actionJSON), { purpose: { code: 'stock' } });
  assert.equal(textOf(sentTo(bot, '777')[0]), `📅 *${ref}*: the needed-by date was taken off (was ${DUE_SHORT}) · Amina`);

  reset();
  const c = await raise('4242', SAMPLE);
  bot = newBot();
  await tap(bot, `trf:cx:${c.requestId}:dn`, '4242');
  assert.deepEqual(toasts(bot), ['A transfer for a customer keeps a date.']);
  assert.equal((await rowOf(c.requestId)).actionJSON.expectedOn, DUE);
});

/* ── the new customer's request was decided ────────────────────────────── */

test('a new customer decided: one line to the people on the transfer; "not approved" carries the way forward for a reader who may name', async () => {
  reset();
  const { requestId, ref } = await raise('4242', 'later');
  await approvalQueueRepository.updateActionJSON(requestId, { customerPending: { name: 'New_Trader *Ltd*', state: 'refused' }, customerRequestId: 'REQ-NEW-1' });
  let bot = newBot();
  let reached = await transferFlow.tellCustomerDecision(bot, await rowOf(requestId), { state: 'refused' });
  assert.deepEqual(reached.sort(), ['4242', '777', '888', 'abdul', 'musa'].sort());
  for (const id of reached) {
    const m = sentTo(bot, id)[0];
    assert.equal(visible(m), `👤 ${ref}: New_Trader *Ltd* was not approved`, 'the name reads as it was typed');
    const expectName = ['4242', '777', '888', 'musa'].includes(id);
    assert.deepEqual(labels(m), expectName ? [['👤 Name the customer'], ['🔍 View details']] : [['🔍 View details']], `to ${id}`);
  }
  await approvalQueueRepository.updateActionJSON(requestId, { customerPending: null, customer: 'New Trader Ltd', customerId: 'CUST-20261212-001' });
  bot = newBot();
  reached = await transferFlow.tellCustomerDecision(bot, await rowOf(requestId), { state: 'approved', name: 'New Trader Ltd' }, '777');
  assert.deepEqual(reached.sort(), ['4242', '888', 'abdul', 'musa'].sort(), 'the person who decided is not told');
  for (const id of reached) {
    const m = sentTo(bot, id)[0];
    assert.equal(textOf(m), `👤 *${ref}*: *New Trader Ltd* is now a customer`);
    assert.deepEqual(pairs(m), [[`🔍 View details|trf:info:${requestId}`]]);
  }
});

/* ── names with Markdown characters ────────────────────────────────────── */

test('a customer and a person with Markdown characters: every screen is delivered and reads as typed', async () => {
  reset();
  CUSTOMERS.push(cust('CUST-20260301-100', 'A_B *Stores* [x]', ['Kano office']));
  const amina = PEOPLE.find((u) => u.user_id === '4242');
  amina.name = 'Amina_K *A*';
  try {
    const { requestId, ref } = await raise('4242', 'later');
    const bot = newBot(); // strict: an unparsable message throws
    await tap(bot, `trf:nc:${requestId}`, '4242');
    await tap(bot, `trf:ncc:${requestId}:CUST-20260301-100`, '4242');
    assert.equal(visible(lastEdit(bot)), `👤 Name A_B *Stores* [x] as the customer of ${ref}?\nIt cannot be changed afterwards.`);
    await tap(bot, `trf:ncy:${requestId}:CUST-20260301-100`, '4242');
    assert.equal(visible(sentTo(bot, '777')[0]), `👤 ${ref} is for A_B *Stores* [x] · named by Amina_K *A*`);
    assert.ok(visible(lastEdit(bot)).includes('👤 For customer A_B *Stores* [x]\n'));
    await tap(bot, `trf:cd:${requestId}`, '4242');
    assert.equal(visible(lastEdit(bot)).split('\n')[0], '📅 Expected supply date · A_B *Stores* [x]');
    const NEW = dates.lagosDayPlus(6);
    await tap(bot, `trf:cx:${requestId}:dd:${NEW}`, '4242');
    assert.equal(visible(sentTo(bot, '888').pop()), `📅 ${ref} now needed by ${fmtDate(NEW)} (was ${DUE_SHORT}) · Amina_K *A*`);
  } finally {
    amina.name = 'Amina';
  }
});
