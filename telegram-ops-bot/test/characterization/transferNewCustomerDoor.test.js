'use strict';
/**
 * TRF-25, decision 1 (owner sign-off 12-Dec-2026) — a customer who is not on
 * the list is added from INSIDE the transfer, through the one ➕ Add Contact
 * door, on its short prospect path. Driven through the real controller, the
 * real door, the real approval pipeline and the real `add_contact` executor
 * on fake sheets:
 *
 *   · ➕ New customer opens the door with the transfer held inside it; the
 *     door says the transfer continues at Submit; ⬅️ Back, ❌ Cancel and a
 *     typed "cancel" return to "Who is it for?" with nothing lost;
 *   · a name that already exists is refused with the way forward (📨 Name
 *     later · ⬅ Back to customers);
 *   · Submit raises the SAME `add_contact` request (marked `forTransfer`, no
 *     `resume`) and the transfer carries on at the date at once, storing the
 *     request's id and the name as waiting: never a customer;
 *   · the admin's decision writes its outcome onto the transfer, whether it
 *     comes before Send or after, and the people on the transfer are told in
 *     one line; a customer is never matched by name;
 *   · an approval that stops half-way (a refused sheet write) is finished by
 *     the next ✅ Approve and creates nothing twice; a transfer the decision
 *     could not write is healed when somebody opens it.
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

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const CUSTOMER_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const CONTACT_HEADER = ['contact_id', 'name', 'phone', 'type', 'address', 'notes', 'created_at', 'whatsapp', 'customer_id', 'status', 'updated_by', 'updated_at'];
const fake = createFakeSheets({ ApprovalQueue: [QUEUE_HEADER], Customers: [CUSTOMER_HEADER], Contacts: [CONTACT_HEADER], Settings: [['key', 'value']] });
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const customersRepository = S('repositories/customersRepository');
const contactsRepository = S('repositories/contactsRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const approvalGate = S('services/approvalGate');
const approvalCards = S('services/approvalCards');
const transferService = S('services/transferService');
const transferPurpose = S('services/transferPurpose');
const transferNotice = S('services/transferNotice');
const dates = S('utils/dates');
const fmtDate = S('utils/formatDate');
const { shortTransferRef } = approvalCards;

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
let settings = {};
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS, ...settings });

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
const bale = (pkg, wh = 'Lagos') => {
  seq += 1;
  return { rowIndex: seq, baleUid: `U-${pkg}`, packageNo: String(pkg), design: '9006', shade: '3', warehouse: wh, status: 'available', productType: 'fabric', yards: 100, pricePerYard: 0 };
};
inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(STORE));

const EMP = '4242';
const ADMIN = '777';
const DUE = dates.lagosDayPlus(3);
const DUE_LONG = fmtDate(DUE);
const DUE_SHORT = DUE_LONG.slice(0, 6);
const NAME = 'New Trader Ltd';

const newBot = () => telegramMarkdown.strict(createFakeBot());
const cq = (uid, data, messageId = 77) => ({ id: `cq-${data}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: messageId } });
const msg = (uid, text) => ({ message_id: 5, text, from: { id: uid }, chat: { id: uid, type: 'private' } });
const tap = (bot, uid, data) => controller.handleCallbackQuery(bot, cq(uid, data));
const say = (bot, uid, text) => controller.handleMessage(bot, msg(uid, text));
const to = (bot, uid) => bot.calls.filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText')
  && String(c.args.chatId ?? (c.args.opts && c.args.opts.chat_id)) === String(uid));
const lastTo = (bot, uid) => to(bot, uid).at(-1);
const textOf = (c) => String((c && c.args.text) || '');
const kbOf = (c) => (((c && c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || []).map((r) => r.map((b) => `${b.text}|${b.callback_data}`));
const contactRequests = async () => (await approvalQueueRepository.getAllPending()).filter((r) => r.actionJSON && r.actionJSON.action === 'add_contact');
const transfers = async () => (await approvalQueueRepository.getAllWithRowIndex()).filter((r) => r.actionJSON && r.actionJSON.action === 'transfer_stock');
const customerRows = () => (fake._store.get('Customers') || []).slice(1);
const core = (session) => {
  if (!session) return session;
  const { _setAt, expiresAt, flowMessageId, ...rest } = session; // eslint-disable-line no-unused-vars
  return rest;
};

let noticeBot = newBot();
function reset() {
  fake._store.set('ApprovalQueue', [QUEUE_HEADER]);
  fake._store.set('Customers', [CUSTOMER_HEADER,
    ['CUST-20260301-042', 'Sample Buyer Ltd', '0801', '', 'Retail', '0', '0', 'COD', '', 'Active', '', '', '', 'Kano office', '2026-01-05'],
    ['CUST-20260301-090', 'Lagos Only Ltd', '0802', '', 'Retail', '0', '0', 'COD', '', 'Active', '', '', '', 'Lagos', '2026-01-05'],
  ]);
  fake._store.set('Contacts', [CONTACT_HEADER]);
  settings = {};
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  approvalGate._internals.recent.clear();
  for (const repo of [customersRepository, contactsRepository]) if (typeof repo.invalidateCache === 'function') repo.invalidateCache();
  STORE.length = 0;
  for (let i = 1; i <= 6; i += 1) STORE.push(bale(800 + i));
  STORE.push(bale(700, 'Kano office'));
  noticeBot = newBot();
  transferNotice.bind(noticeBot);
}
test.beforeEach(reset);

/** Tile → 3 bales of 9006/3 → Kano office → Abdul, Musa → "Who is it for?". */
async function toWhoFor(bot, uid = EMP) {
  for (const data of ['act:transfer_stock', 'trf:wh:1', 'trf:dg:0', 'trf:sh:0', 'trf:qty:3', 'trf:dest:0']) await tap(bot, uid, data);
  for (const re of [/Abdul/, /Musa/]) {
    const b = kbOf(lastTo(bot, uid)).flat().find((x) => re.test(x));
    if (b) await tap(bot, uid, b.split('|')[1]);
  }
  assert.match(textOf(lastTo(bot, uid)), /Who is it for\?/);
}

/** From "Who is it for?": ❔ Not listed → ➕ New customer (the door is open). */
async function openDoor(bot, uid = EMP) {
  await toWhoFor(bot, uid);
  await tap(bot, uid, 'trf:u:nl');
  await tap(bot, uid, 'trf:u:new');
}

/** In the open door: name, phone, no card, Submit. @returns the customer request row */
async function submitDoor(bot, uid = EMP, name = NAME) {
  await say(bot, uid, name);
  await say(bot, uid, '0803 555 7777');
  await tap(bot, uid, 'acskip:card');
  assert.equal(sessionStore.get(uid).step === 'confirm' || /Submit/.test(JSON.stringify(kbOf(lastTo(bot, uid)))), true, 'the door is at its confirm card');
  await tap(bot, uid, 'acconf:1');
  return (await contactRequests()).at(-1);
}

/** A whole transfer for a NEW customer, sent. @returns {{request, transfer, bot}} */
async function sendWithNewCustomer(uid = EMP) {
  const bot = newBot();
  await openDoor(bot, uid);
  const request = await submitDoor(bot, uid);
  await tap(bot, uid, `trf:u:dd:${DUE}`);
  await tap(bot, uid, 'trf:send');
  const transfer = (await transfers()).at(-1);
  assert.ok(transfer, 'the transfer was sent');
  return { request, transfer, bot };
}

/* ── the door, opened from the transfer ────────────────────────────────── */

test('➕ New customer opens the one door on its short path, with the transfer held and its 30-minute life', async () => {
  const bot = newBot();
  await openDoor(bot);
  const door = sessionStore.get(EMP);
  assert.deepEqual([door.type, door.step, door.personType, door.prospect, door.held.flow, door.ttlMs],
    ['add_customer_flow', 'name', 'customer', true, 'transfer_flow', 30 * 60 * 1000]);
  const held = door.held.session;
  assert.deepEqual([held.type, held.step, held.from, held.to, held.lines, held.dispatcher.name, held.receiver.name, held.flowMessageId],
    ['transfer_flow', 'who', 'Lagos', 'Kano office', [{ design: '9006', shade: '3', qty: 3 }], 'Abdul', 'Musa', null]);
  const card = lastTo(bot, EMP);
  assert.equal(textOf(card),
    '🆕 *Add prospect*\n✓ Type: *🛒 Customer* · no sale yet\n🚚 Your transfer continues as soon as you submit this customer.\n\n'
    + 'Enter the *name* of the shop or the person (reply in chat):');
  assert.deepEqual(kbOf(card), [['⬅️ Back to transfer|acb:held', '❌ Cancel|accanc:0']], 'no kind step to go back to, no Quick Add');
  assert.equal(bot.callsTo('deleteMessage').length, 1, 'the wizard\'s own card came down');
});

test('⬅️ Back to transfer, ❌ Cancel and a typed "cancel" return to "Who is it for?" with nothing lost', async () => {
  for (const leave of [(b) => tap(b, EMP, 'acb:held'), (b) => tap(b, EMP, 'accanc:0'), (b) => say(b, EMP, 'cancel')]) {
    reset();
    const bot = newBot();
    await openDoor(bot);
    const before = core(sessionStore.get(EMP).held.session);
    await leave(bot);
    const s = sessionStore.get(EMP);
    assert.equal(s.type, 'transfer_flow');
    assert.equal(s.step, 'who');
    // What the step-7 screen keeps for itself is redrawn, not carried.
    const whole = (x) => core({ ...x, _custIds: undefined, _custPage: undefined, _reasons: undefined, _mayAdd: undefined, _doorOpening: undefined });
    assert.deepEqual(whole(s), whole(before), 'the transfer is whole');
    assert.equal(s._doorOpening, undefined, 'the mark of the opening door is gone');
    const card = lastTo(bot, EMP);
    assert.match(textOf(card), /^🚚 \*Lagos\* → \*Kano office\* · 3 bale\(s\)\n\nWho is it for\?/);
    assert.equal(card.method, 'sendMessage', 'on a fresh card, under the door\'s messages');
    assert.equal((await contactRequests()).length, 0);
  }
});

test('a name that already exists is refused with the way forward; 📨 Name later sends the transfer for a customer to be named', async () => {
  const bot = newBot();
  await openDoor(bot);
  await say(bot, EMP, 'lagos only ltd');
  const refusal = lastTo(bot, EMP);
  assert.equal(textOf(refusal),
    '⚠️ *lagos only ltd* already exists (as *Lagos Only Ltd*) — CUST-20260301-090.\nNot in your list? Tap 📨 Name later: an admin names them.');
  assert.deepEqual(kbOf(refusal), [['📨 Name later|acb:later'], ['⬅ Back to customers|acb:held']]);
  assert.equal(sessionStore.get(EMP).step, 'name', 'the door is still at its name');

  await tap(bot, EMP, 'acb:later');
  const s = sessionStore.get(EMP);
  assert.deepEqual([s.type, s.step, s.purpose, s.customerId, s.customerPending], ['transfer_flow', 'date', { code: 'customer' }, undefined, undefined]);
  assert.equal(textOf(lastTo(bot, EMP)), '📅 *Expected supply date*\nThe goods must be at *Kano office* by this day.');
  await tap(bot, EMP, `trf:u:dd:${DUE}`);
  await tap(bot, EMP, 'trf:send');
  assert.deepEqual(transferPurpose.fieldsFrom((await transfers()).at(-1).actionJSON), { purpose: { code: 'customer' }, expectedOn: DUE });
  assert.equal((await contactRequests()).length, 0, 'no customer request was raised');

  // ⬅ Back to customers on the same refusal returns to step 7.
  reset();
  const b2 = newBot();
  await openDoor(b2);
  await say(b2, EMP, 'Sample Buyer Ltd');
  await tap(b2, EMP, 'acb:held');
  assert.equal(sessionStore.get(EMP).step, 'who');
  assert.match(textOf(lastTo(b2, EMP)), /Who is it for\?/);
});

test('while adding customers is paused, step 7 offers 📨 Name later instead of ❔ Not listed, and an old button opens nothing', async () => {
  settings = { CUSTOMER_CREATION_ENABLED: 0 };
  const bot = newBot();
  await toWhoFor(bot);
  const flat = kbOf(lastTo(bot, EMP)).flat();
  assert.ok(flat.includes('📨 Name later|trf:u:later'));
  assert.ok(!flat.some((b) => /Not listed/.test(b)), 'no button that can only say "paused"');
  const before = bot.calls.length;
  await tap(bot, EMP, 'trf:u:nl');
  await tap(bot, EMP, 'trf:u:new');
  assert.equal(to(bot, EMP).length, to({ calls: bot.calls.slice(0, before) }, EMP).length, 'nothing is drawn for a button this card never had');
  assert.deepEqual([sessionStore.get(EMP).type, sessionStore.get(EMP).step], ['transfer_flow', 'who']);
});

test('adding customers is paused between the card and the tap: the door says so and step 7 comes back without the button', async () => {
  const bot = newBot();
  await toWhoFor(bot);
  await tap(bot, EMP, 'trf:u:nl');
  settings = { CUSTOMER_CREATION_ENABLED: 0 };
  await tap(bot, EMP, 'trf:u:new');
  assert.ok(to(bot, EMP).some((c) => /🔒 Adding customers is paused for now/.test(textOf(c))));
  const s = sessionStore.get(EMP);
  assert.deepEqual([s.type, s.step, s.lines.length], ['transfer_flow', 'who', 1]);
  const card = lastTo(bot, EMP);
  assert.match(textOf(card), /Who is it for\?/);
  assert.ok(kbOf(card).flat().includes('📨 Name later|trf:u:later'), 'no loop: the button is gone');
  assert.ok(!kbOf(card).flat().some((b) => /Not listed/.test(b)));
});

test('a second tap of ➕ New customer opens nothing and says nothing: one after the other, or at the same moment', async () => {
  // One after the other: the second tap lands when the door already holds the transfer.
  let bot = newBot();
  await openDoor(bot);
  const before = to(bot, EMP).length;
  await tap(bot, EMP, 'trf:u:new');
  assert.equal(to(bot, EMP).length, before, 'nothing more is drawn');
  assert.ok(!to(bot, EMP).some((c) => /session has expired/.test(textOf(c))), 'the transfer is alive: never "expired"');
  assert.equal(sessionStore.get(EMP).type, 'add_customer_flow');

  // At the same moment: one door, one name prompt.
  reset();
  bot = newBot();
  await toWhoFor(bot);
  await tap(bot, EMP, 'trf:u:nl');
  await Promise.all([tap(bot, EMP, 'trf:u:new'), tap(bot, EMP, 'trf:u:new')]);
  assert.equal(to(bot, EMP).filter((c) => /Add prospect/.test(textOf(c))).length, 1, 'one name prompt');
  assert.equal(sessionStore.get(EMP).type, 'add_customer_flow');

  // The mark of an opening door is a moment, never a lock: back from the door the button opens it again.
  await tap(bot, EMP, 'acb:held');
  assert.equal(sessionStore.get(EMP).step, 'who');
  await tap(bot, EMP, 'trf:u:nl');
  await tap(bot, EMP, 'trf:u:new');
  assert.equal(sessionStore.get(EMP).type, 'add_customer_flow');
});

test('a store outside the person\'s own area: the not-listed door is not offered there and an old button opens nothing', async () => {
  const bot = newBot();
  await toWhoFor(bot, 'abdul');
  const card = lastTo(bot, 'abdul');
  assert.match(textOf(card), /is outside your area: its customers are not shown/);
  assert.ok(!kbOf(card).flat().some((b) => /trf:u:(nl|new)$/.test(b)), 'only 📨 Name later');
  const before = to(bot, 'abdul').length;
  await tap(bot, 'abdul', 'trf:u:nl');
  await tap(bot, 'abdul', 'trf:u:new');
  assert.equal(to(bot, 'abdul').length, before, 'nothing is drawn');
  assert.deepEqual([sessionStore.get('abdul').type, sessionStore.get('abdul').step], ['transfer_flow', 'who']);
});

/* ── submit: the transfer carries on ───────────────────────────────────── */

test('Submit raises the usual customer request, marked as raised from a transfer, and the transfer carries on at the date', async () => {
  const bot = newBot();
  await openDoor(bot);
  const request = await submitDoor(bot);
  assert.equal((await contactRequests()).length, 1);
  const aj = request.actionJSON;
  assert.deepEqual([aj.action, aj.type, aj.name, aj.phone, aj.forTransfer, aj.resume, aj.prospect, aj.stores],
    ['add_contact', 'customer', NAME, '0803 555 7777', true, undefined, true, ['Kano office']]);
  assert.ok(!customerRows().some((r) => r[1] === NAME), 'no customer row before approval');
  // The admins' message and every rebuild of the card say where it came from, and promise no hold.
  assert.ok(to(bot, ADMIN).some((c) => /\n🚚 Raised while preparing a transfer/.test(textOf(c)) && !/on hold until approved/.test(textOf(c))));
  const rebuilt = await approvalCards.buildCardFromActionJSON(aj);
  assert.match(rebuilt, /\n🚚 Raised while preparing a transfer/);
  assert.ok(!/on hold until approved/.test(rebuilt));

  // The transfer is live again at the date, with the request's id and the name as waiting.
  const s = sessionStore.get(EMP);
  assert.deepEqual([s.type, s.step, s.purpose, s.customerPending, s.customerRequestId, s.customer, s.customerId],
    ['transfer_flow', 'date', { code: 'customer' }, { name: NAME, state: 'waiting' }, request.requestId, undefined, undefined]);
  assert.equal(textOf(lastTo(bot, EMP)), '📅 *Expected supply date*\nThe goods must be at *Kano office* by this day.', 'no name on the date while the customer waits');

  await tap(bot, EMP, `trf:u:dd:${DUE}`);
  const confirm = lastTo(bot, EMP);
  assert.match(textOf(confirm), new RegExp(`\n\\*Lagos\\* → \\*Kano office\\*\n👤 For \\*${NAME}\\*\n🆕 New customer · waiting for approval\n📅 Needed by \\*${DUE_LONG}\\* · in 3d\nDispatcher: \\*Abdul\\*`));
  await tap(bot, EMP, 'trf:send');
  const transfer = (await transfers()).at(-1);
  assert.deepEqual(transferPurpose.fieldsFrom(transfer.actionJSON), {
    purpose: { code: 'customer' }, customerRequestId: request.requestId, customerPending: { name: NAME, state: 'waiting' }, expectedOn: DUE,
  });
  const ref = shortTransferRef(transfer.requestId);
  assert.match(textOf(lastTo(bot, EMP)), new RegExp(`^✅ \\*Transfer ${ref} sent\\*\n\\*Lagos\\* → \\*Kano office\\* · 3 bale\\(s\\)\n👤 For \\*${NAME}\\*\n🆕 New customer · waiting for approval\n`));
  assert.ok(!JSON.stringify(kbOf(lastTo(bot, EMP))).includes('Name the customer'), 'nobody names a customer who is waiting for approval');
  const admin = to(bot, ADMIN).at(-1);
  assert.equal(textOf(admin).split('\n')[1], `👤 ${NAME} 🆕 · 📅 ${DUE_SHORT} · in 3d`);
  assert.match(textOf(to(bot, 'abdul').at(-1)), new RegExp(`\n👤 For \\*${NAME}\\*\n🆕 New customer · waiting for approval\n`));
});

test('the transfer is never sent: the customer request stands on its own and its approval disturbs nothing', async () => {
  const bot = newBot();
  await openDoor(bot);
  const request = await submitDoor(bot);
  await tap(bot, EMP, 'trf:cancel');
  assert.equal(sessionStore.get(EMP), null);
  await tap(bot, ADMIN, `approve:${request.requestId}`);
  const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
  assert.ok(cust, 'the customer is created as usual');
  assert.equal((await transfers()).length, 0);
  assert.equal(noticeBot.calls.length, 0, 'nobody is told about a transfer that does not exist');
});

test('the door\'s submitted card carries no way-out buttons while the transfer carries on under it', async () => {
  const bot = newBot();
  await openDoor(bot);
  await submitDoor(bot);
  const submitted = to(bot, EMP).filter((c) => /Add prospect — submitted/.test(textOf(c))).pop();
  assert.ok(submitted, 'the door says it was submitted');
  // NAV-1 gives a card without buttons the ⬅ Back / 🏠 Menu footer, and those
  // taps end the live flow: on this card they would end the transfer below it.
  assert.deepEqual(kbOf(submitted), [], 'no footer on the card above a live transfer');
  assert.deepEqual([sessionStore.get(EMP).type, sessionStore.get(EMP).step], ['transfer_flow', 'date']);
});

test('⬅ Back after the door\'s Submit: step 7 says the customer is with the admins and offers to carry on with them', async () => {
  const bot = newBot();
  await openDoor(bot);
  const request = await submitDoor(bot);
  await tap(bot, EMP, 'trf:back');
  let card = lastTo(bot, EMP);
  assert.ok(textOf(card).startsWith(
    `🚚 *Lagos* → *Kano office* · 3 bale(s)\n\nWho is it for?\n🆕 *${NAME}* is waiting for the admins' approval.\n`
    + '_Pick someone else and that request still stays with the admins._\n'), textOf(card));
  assert.deepEqual(kbOf(card)[0], [`🆕 ${NAME} · continue|trf:u:keep`]);
  await tap(bot, EMP, 'trf:u:keep');
  let s = sessionStore.get(EMP);
  assert.deepEqual([s.step, s.customerPending, s.customerRequestId], ['date', { name: NAME, state: 'waiting' }, request.requestId]);

  // A listed customer is picked instead: the transfer names that one, and the request stays with the admins.
  await tap(bot, EMP, 'trf:back');
  await tap(bot, EMP, `trf:u:c:${sessionStore.get(EMP)._custIds.indexOf('CUST-20260301-042')}`);
  s = sessionStore.get(EMP);
  assert.deepEqual([s.step, s.customer, s.customerRequestId, s.customerPending], ['date', 'Sample Buyer Ltd', undefined, undefined]);
  assert.equal((await contactRequests()).length, 1, 'the customer request is still with the admins');

  // Step 7 again: the request is still with the admins, so the line and the chip stay, and it can be taken up again.
  await tap(bot, EMP, 'trf:back');
  card = lastTo(bot, EMP);
  assert.match(textOf(card), /is waiting for the admins' approval\./);
  assert.deepEqual(kbOf(card)[0], [`🆕 ${NAME} · continue|trf:u:keep`]);

  // ⬅ Back over the goods and forward again: the wizard still knows the customer it sent for approval.
  await tap(bot, EMP, 'trf:back');
  assert.equal(sessionStore.get(EMP).step, 'dest');
  assert.equal(sessionStore.get(EMP).customer, undefined, 'the goods screen holds no customer');
  await tap(bot, EMP, 'trf:dest:0');
  for (const re of [/Abdul/, /Musa/]) {
    const b = kbOf(lastTo(bot, EMP)).flat().find((x) => re.test(x));
    if (b) await tap(bot, EMP, b.split('|')[1]);
  }
  card = lastTo(bot, EMP);
  assert.match(textOf(card), /Who is it for\?\n🆕 \*New Trader Ltd\* is waiting for the admins' approval\./);
  await tap(bot, EMP, 'trf:u:keep');
  s = sessionStore.get(EMP);
  assert.deepEqual([s.step, s.customerPending, s.customerRequestId], ['date', { name: NAME, state: 'waiting' }, request.requestId]);
  await tap(bot, EMP, `trf:u:dd:${DUE}`);
  await tap(bot, EMP, 'trf:send');
  assert.equal((await transfers()).at(-1).actionJSON.customerRequestId, request.requestId, 'the transfer waits on the request it raised');
  assert.equal((await contactRequests()).length, 1, 'one customer request, not two');
});

test('a wizard that sent no new customer has no continue chip, and a forged tap does nothing', async () => {
  const bot = newBot();
  await toWhoFor(bot);
  assert.ok(!kbOf(lastTo(bot, EMP)).flat().some((b) => /trf:u:keep$/.test(b)));
  await tap(bot, EMP, 'trf:u:keep');
  assert.deepEqual([sessionStore.get(EMP).step, sessionStore.get(EMP).customerRequestId], ['who', undefined]);
});

/* ── the decision, after Send ──────────────────────────────────────────── */

test('approved as a customer after Send: the transfer takes the customer by the request\'s id, and its people are told in one line', async () => {
  for (const decide of ['approve', 'ctg:c']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const ref = shortTransferRef(transfer.requestId);
    const bot = newBot();
    await tap(bot, ADMIN, decide === 'approve' ? `approve:${request.requestId}` : `ctg:${request.requestId}:c`);
    const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
    assert.ok(cust, `${decide}: the Customers row exists`);
    assert.equal((await contactsRepository.getAll()).filter((c) => c.customer_id === cust.customer_id).length, 1, 'one node in the network');
    const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
    assert.deepEqual(transferPurpose.fieldsFrom(aj), {
      purpose: { code: 'customer' }, customer: NAME, customerId: cust.customer_id, customerRequestId: request.requestId, expectedOn: DUE,
    });
    assert.equal(transferPurpose.customerState(aj), 'named');
    const note = (await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.transferOutcome;
    assert.deepEqual([note.state, note.customerId, note.name, note.by], ['approved', cust.customer_id, NAME, ADMIN]);
    // One line to everyone on the transfer. The admin who decided is told too:
    // they decided a CUSTOMER, and this line is how they learn a transfer took it.
    for (const id of [EMP, 'abdul', 'musa', '888', ADMIN]) {
      const got = noticeBot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === id);
      assert.equal(got.length, 1, `${decide}: one line to ${id}`);
      assert.equal(textOf(got[0]), `👤 *${ref}*: *${NAME}* is now a customer`);
      assert.deepEqual(kbOf(got[0]), [[`🔍 View details|trf:info:${transfer.requestId}`]]);
    }
    assert.equal(noticeBot.callsTo('sendMessage').length, 5, 'nobody else, nobody twice');
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    assert.equal(bot.callsTo('sendMessage').filter((c) => /is now a customer/.test(textOf(c))).length, 0, 'the line goes out through the bound sender, after the request is closed');
  }
});

test('rejected, or filed as a contact, after Send: the transfer is marked "not approved" and the people who may name get the button', async () => {
  for (const decide of ['reject', 'ctg:p']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const ref = shortTransferRef(transfer.requestId);
    const bot = newBot();
    await tap(bot, ADMIN, decide === 'reject' ? `reject:${request.requestId}` : `ctg:${request.requestId}:p`);
    assert.ok(!customerRows().some((r) => r[1] === NAME), `${decide}: no customer`);
    const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
    assert.deepEqual(aj.customerPending, { name: NAME, state: 'refused' });
    assert.equal(transferPurpose.customerState(aj), 'refused');
    assert.equal(aj.customerId, undefined);
    for (const [id, mayName] of [[EMP, true], ['abdul', false], ['musa', true], ['888', true], [ADMIN, true]]) {
      const got = noticeBot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === id);
      assert.equal(got.length, 1, `${decide}: one line to ${id}`);
      assert.equal(textOf(got[0]), `👤 *${ref}*: *${NAME}* was not approved`);
      assert.deepEqual(kbOf(got[0]), mayName
        ? [[`👤 Name the customer|trf:nc:${transfer.requestId}`], [`🔍 View details|trf:info:${transfer.requestId}`]]
        : [[`🔍 View details|trf:info:${transfer.requestId}`]], `${decide}: ${id}`);
    }
    // Every card drawn after that says so, and a customer can be named from the list.
    const view = newBot();
    await tap(view, EMP, `trf:info:${transfer.requestId}`);
    const card = view.callsTo('editMessageText').pop();
    assert.match(textOf(card), new RegExp(`\n👤 For \\*${NAME}\\*\n⚠️ Not approved as a customer\n📅 Needed by`));
    assert.ok(kbOf(card).flat().includes(`👤 Name the customer|trf:nc:${transfer.requestId}`));
    await tap(view, EMP, `trf:ncy:${transfer.requestId}:CUST-20260301-042`);
    assert.equal((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON.customer, 'Sample Buyer Ltd');
  }
});

/* ── the decision, before Send ─────────────────────────────────────────── */

test('decided BEFORE Send: Send reads the outcome noted on the customer request and goes out with it', async () => {
  // Approved while the confirm card is still on screen.
  let bot = newBot();
  await openDoor(bot);
  let request = await submitDoor(bot);
  await tap(bot, EMP, `trf:u:dd:${DUE}`);
  await tap(newBot(), ADMIN, `approve:${request.requestId}`);
  const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
  assert.equal(noticeBot.calls.length, 0, 'no transfer exists yet: nobody is told');
  await tap(bot, EMP, 'trf:send');
  let transfer = (await transfers()).at(-1);
  assert.deepEqual(transferPurpose.fieldsFrom(transfer.actionJSON), {
    purpose: { code: 'customer' }, customer: NAME, customerId: cust.customer_id, customerRequestId: request.requestId, expectedOn: DUE,
  });
  assert.match(textOf(lastTo(bot, EMP)), new RegExp(`\n👤 For customer \\*${NAME}\\*\n📅 Needed by`));
  assert.equal(textOf(to(bot, '888').at(-1)).split('\n')[1], `👤 ${NAME} · 📅 ${DUE_SHORT} · in 3d`);

  // Rejected while the confirm card is still on screen.
  reset();
  bot = newBot();
  await openDoor(bot);
  request = await submitDoor(bot);
  await tap(bot, EMP, `trf:u:dd:${DUE}`);
  await tap(newBot(), ADMIN, `reject:${request.requestId}`);
  await tap(bot, EMP, 'trf:send');
  transfer = (await transfers()).at(-1);
  assert.deepEqual(transfer.actionJSON.customerPending, { name: NAME, state: 'refused' });
  const receipt = lastTo(bot, EMP);
  assert.match(textOf(receipt), new RegExp(`\n👤 For \\*${NAME}\\*\n⚠️ Not approved as a customer\n`));
  assert.ok(kbOf(receipt).flat().includes(`👤 Name the customer|trf:nc:${transfer.requestId}`), 'the way forward is on the receipt');
});

test('a customer is never matched by name: a transfer waiting on ANOTHER request of the same name is left alone', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  // Somebody else raises the same name through the CRM tile and it is approved first.
  const other = await approvalGate.raise({
    requestId: 'REQ-OTHER-1', fresh: true, audit: false, userId: 'musa',
    actionJSON: { action: 'add_contact', type: 'customer', name: NAME, phone: '0809', address: '', notes: '' },
    riskReason: 'New contact requires admin approval',
  });
  assert.ok(other.created);
  await tap(newBot(), ADMIN, 'approve:REQ-OTHER-1');
  assert.ok((await customersRepository.getAll()).some((c) => c.name === NAME), 'the name is now a customer');
  const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
  assert.equal(transferPurpose.customerState(aj), 'waiting', 'the transfer still waits on its OWN request');
  assert.equal(noticeBot.calls.length, 0);
  // Its own request now meets a real collision: refused as for any request, and the transfer keeps waiting.
  const bot = newBot();
  await tap(bot, ADMIN, `approve:${request.requestId}`);
  assert.ok(to(bot, ADMIN).some((c) => /already exists as customer/.test(textOf(c))));
  assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting');
  assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.transferOutcome, null, 'the first note is taken off again');
  // A second ✅ Approve is refused again: never adopted by name.
  await tap(bot, ADMIN, `approve:${request.requestId}`);
  assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting');
  assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1);
});

/* ── when a sheet write is refused half-way ────────────────────────────── */

test('an approval that stops after the customer was created is finished by the next ✅ Approve: one customer, one node, the transfer told', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let refuse = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const note = patch && patch[transferService.CUSTOMER_OUTCOME];
    if (refuse && note && note.state === 'approved') { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  try {
    const bot = newBot();
    await tap(bot, ADMIN, `approve:${request.requestId}`);
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1, 'the customer was created before the write was refused');
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending', 'the request is still open');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting');
    assert.equal(noticeBot.calls.length, 0);

    await tap(bot, ADMIN, `approve:${request.requestId}`);
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1, 'no second customer');
    const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
    assert.equal((await contactsRepository.getAll()).filter((c) => c.customer_id === cust.customer_id).length, 1, 'no second node');
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
    assert.deepEqual([aj.customer, aj.customerId], [NAME, cust.customer_id]);
    assert.equal(noticeBot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === EMP).length, 1, 'told once');
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
  }
});

test('a first note that cannot be written creates nothing: the admin approves again', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let refuse = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const note = patch && patch[transferService.CUSTOMER_OUTCOME];
    if (refuse && note && note.state === 'approving') { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  try {
    const bot = newBot();
    await tap(bot, ADMIN, `approve:${request.requestId}`);
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 0, 'nothing was created');
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending');
    await tap(bot, ADMIN, `approve:${request.requestId}`);
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1);
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'named');
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
  }
});

test('a rejection whose note cannot be written does not reject: the admin rejects again', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let refuse = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    if (refuse && patch && patch[transferService.CUSTOMER_OUTCOME]) { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  try {
    const bot = newBot();
    await tap(bot, ADMIN, `reject:${request.requestId}`).catch(() => {});
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending', 'still open');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting');
    await tap(bot, ADMIN, `reject:${request.requestId}`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'rejected');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'refused');
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
  }
});

test('a transfer the decision could not write is healed when somebody opens it, and its people are told then', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const ref = shortTransferRef(transfer.requestId);
  const realUpdate = approvalQueueRepository.updateActionJSON;
  // Refused twice: the approval's own write, and the closing step's second try.
  let refuse = 2;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    if (refuse && id === transfer.requestId && patch && 'customerPending' in patch) { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved', 'the customer is approved');
    assert.equal(refuse, 0, 'both writes were tried');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting', 'but the transfer was not written');
    assert.equal(noticeBot.calls.length, 0);

    const view = newBot();
    await tap(view, 'musa', `trf:info:${transfer.requestId}`);
    const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
    assert.equal(transferPurpose.customerState(aj), 'named');
    assert.match(textOf(view.callsTo('editMessageText').pop()), new RegExp(`\n👤 For customer \\*${NAME}\\*\n`));
    const told = view.callsTo('sendMessage');
    assert.deepEqual(told.map((c) => String(c.args.chatId)).sort(), [EMP, '777', '888', 'abdul'].sort(), 'everyone but the person who opened it');
    assert.equal(textOf(told[0]), `👤 *${ref}*: *${NAME}* is now a customer`);
    // Opened again: nothing more to heal, nobody told twice.
    const again = newBot();
    await tap(again, 'musa', `trf:info:${transfer.requestId}`);
    assert.equal(again.callsTo('sendMessage').length, 0);
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
  }
});

/* ── a decision that stops half-way, then goes the other way ──────────── */

/** Everyone on the transfer was told exactly this line, once, and nothing else. */
function toldOnce(line, ids = [EMP, 'abdul', 'musa', '888', ADMIN]) {
  for (const id of ids) {
    const got = noticeBot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === id);
    assert.deepEqual(got.map(textOf), [line], `one line to ${id}`);
  }
  assert.equal(noticeBot.callsTo('sendMessage').length, ids.length, 'nobody else, nobody twice');
}

test('filed as a contact, or rejected, with the admin\'s own write refused: approved as a customer after all, the transfer takes the customer', async () => {
  const cases = [
    { name: 'the contact row is refused', tapData: (id) => `ctg:${id}:p`, target: contactsRepository, method: 'append' },
    { name: 'the rejection itself is refused', tapData: (id) => `reject:${id}`, target: approvalQueueRepository, method: 'updateStatus' },
  ];
  for (const c of cases) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const ref = shortTransferRef(transfer.requestId);
    const real = c.target[c.method];
    let refuse = 1;
    c.target[c.method] = async (...args) => {
      if (refuse) { refuse -= 1; throw new Error('Sheets write refused'); }
      return real.apply(c.target, args);
    };
    try {
      await tap(newBot(), ADMIN, c.tapData(request.requestId)).catch(() => {});
      assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending', `${c.name}: the request is still open`);
      assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.transferOutcome.state, 'refused', `${c.name}: the refusal is noted on the request`);
      assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting',
        `${c.name}: no transfer says "not approved" while its request is still open`);
      assert.equal(noticeBot.calls.length, 0, `${c.name}: nobody is told before the request is closed`);
      // Opening the transfer meanwhile changes nothing and tells nobody.
      const view = newBot();
      await tap(view, 'musa', `trf:info:${transfer.requestId}`);
      assert.match(textOf(view.callsTo('editMessageText').pop()), /\n🆕 New customer · waiting for approval\n/);
      assert.equal(view.callsTo('sendMessage').length, 0);

      // The same request, approved as a customer after all.
      await tap(newBot(), '888', `ctg:${request.requestId}:c`);
      const cust = (await customersRepository.getAll()).find((x) => x.name === NAME);
      assert.ok(cust, `${c.name}: the customer exists`);
      assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
      const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
      assert.deepEqual([transferPurpose.customerState(aj), aj.customer, aj.customerId, aj.customerPending], ['named', NAME, cust.customer_id, null],
        `${c.name}: the transfer no longer says "not approved"`);
      toldOnce(`👤 *${ref}*: *${NAME}* is now a customer`);
    } finally {
      c.target[c.method] = real;
    }
  }
});

test('while a refusal is unfinished the transfer still waits: nobody can name another customer on it, and the request can be finished either way', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const ref = shortTransferRef(transfer.requestId);
  const real = contactsRepository.append;
  let refuse = 1;
  contactsRepository.append = async (...args) => {
    if (refuse) { refuse -= 1; throw new Error('Sheets write refused'); }
    return real.apply(contactsRepository, args);
  };
  try {
    await tap(newBot(), ADMIN, `ctg:${request.requestId}:p`).catch(() => {});
    // The card does not say "not approved" and offers no name button: a forged tap names nobody.
    const b = newBot();
    await tap(b, EMP, `trf:ncy:${transfer.requestId}:CUST-20260301-042`);
    assert.equal((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON.customer, undefined);
    // Filed as a contact again, this time the write lands: now the transfer is marked and its people are told, once.
    await tap(newBot(), ADMIN, `ctg:${request.requestId}:p`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    assert.deepEqual((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON.customerPending, { name: NAME, state: 'refused' });
    toldOnce(`👤 *${ref}*: *${NAME}* was not approved`);
    assert.ok(!customerRows().some((r) => r[1] === NAME), 'no customer was created');
  } finally {
    contactsRepository.append = real;
  }
});

test('somebody opens the transfer while its customer is being decided, or after a decision stopped half-way: nobody is told early, everyone once when the request closes', async () => {
  // A. The transfer is opened between the decision's note and its own read of the transfers.
  let { request, transfer } = await sendWithNewCustomer();
  let ref = shortTransferRef(transfer.requestId);
  const realAll = approvalQueueRepository.getAllWithRowIndex;
  const realUpdate = approvalQueueRepository.updateActionJSON;
  const view = newBot();
  let armed = false; let fired = false;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const r = await realUpdate(id, patch);
    const note = patch && patch[transferService.CUSTOMER_OUTCOME];
    if (note && note.state === 'approved') armed = true;
    return r;
  };
  approvalQueueRepository.getAllWithRowIndex = async (...a) => {
    if (armed && !fired) { fired = true; await tap(view, 'musa', `trf:info:${transfer.requestId}`); }
    return realAll.apply(approvalQueueRepository, a);
  };
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
  } finally {
    approvalQueueRepository.getAllWithRowIndex = realAll;
    approvalQueueRepository.updateActionJSON = realUpdate;
  }
  assert.equal(fired, true, 'the transfer was opened in between');
  assert.equal(view.callsTo('sendMessage').length, 0, 'the view told nobody while the request was still open');
  toldOnce(`👤 *${ref}*: *${NAME}* is now a customer`);

  // B. The transfer's own write AND the request's status write are refused; the transfer is opened; Approve again.
  reset();
  ({ request, transfer } = await sendWithNewCustomer());
  ref = shortTransferRef(transfer.requestId);
  const realStatus = approvalQueueRepository.updateStatus;
  let refuseT = 1; let refuseS = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    if (refuseT && id === transfer.requestId && patch && 'customerPending' in patch) { refuseT -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  approvalQueueRepository.updateStatus = async (...a) => {
    if (refuseS) { refuseS -= 1; throw new Error('Sheets write refused'); }
    return realStatus.apply(approvalQueueRepository, a);
  };
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`).catch(() => {});
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending');
    const v2 = newBot();
    await tap(v2, 'musa', `trf:info:${transfer.requestId}`);
    assert.equal(v2.callsTo('sendMessage').length, 0, 'opened while the request is open: nobody is told');
    assert.equal(noticeBot.calls.length, 0);
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'named');
    toldOnce(`👤 *${ref}*: *${NAME}* is now a customer`);
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1);
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
    approvalQueueRepository.updateStatus = realStatus;
  }
});

test('once an approval has created the customer, the request cannot be rejected or filed as a contact: ✅ Approve finishes it', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const ref = shortTransferRef(transfer.requestId);
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let refuse = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const note = patch && patch[transferService.CUSTOMER_OUTCOME];
    if (refuse && note && note.state === 'approved') { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
    const cust = (await customersRepository.getAll()).find((x) => x.name === NAME);
    assert.ok(cust, 'the customer was created before the write was refused');
    const note = (await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.transferOutcome;
    assert.deepEqual([note.state, note.customerId], ['approving', cust.customer_id], 'the first note carries the id the customer was given');

    // ❌ Reject by the other admin: refused, with the way forward.
    const rej = newBot();
    await tap(rej, '888', `reject:${request.requestId}`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending', 'not rejected');
    assert.ok(rej.calls.some((c) => JSON.stringify(c.args).includes(`is already customer ${cust.customer_id}: an earlier ✅ Approve of this request created them and could not finish. Tap ✅ Approve (or 🛒 Customer) to finish it. Nothing is created twice.`)),
      'the admin is told why, and what to tap');
    // 📒 Contact: refused the same way; no phonebook row, and the routing is put back.
    const con = newBot();
    await tap(con, '888', `ctg:${request.requestId}:p`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending');
    assert.equal((await contactsRepository.getAll()).filter((x) => x.name === NAME).length, 1, 'only the buyer\'s own node');
    assert.ok(to(con, '888').some((c) => textOf(c).includes(`is already customer ${cust.customer_id}`)));
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.destination, 'customer');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting', 'the transfer was never told "not approved"');
    assert.equal(noticeBot.calls.length, 0);

    // A plain ✅ Approve finishes it: one customer, one node, the transfer named, everyone told once.
    await tap(newBot(), '888', `approve:${request.requestId}`);
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1);
    assert.equal((await contactsRepository.getAll()).filter((x) => x.customer_id === cust.customer_id).length, 1);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    assert.equal((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON.customerId, cust.customer_id);
    toldOnce(`👤 *${ref}*: *${NAME}* is now a customer`);
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
  }
});

test('a first ✅ Approve that fails before anything is created never lets a later one take somebody else\'s customer of the same name', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  // The customer list cannot be read while the name is checked: nothing is created.
  const realAll = customersRepository.getAll;
  let refuse = 1;
  customersRepository.getAll = async (...args) => {
    if (refuse) { refuse -= 1; throw new Error('Customers unreadable'); }
    return realAll.apply(customersRepository, args);
  };
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
  } finally {
    customersRepository.getAll = realAll;
  }
  assert.equal(customerRows().filter((r) => r[1] === NAME).length, 0, 'nothing was created');
  const note = (await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.transferOutcome;
  assert.equal(note.state, 'approving');
  assert.match(note.customerId, /^CUST-/, 'the id this request\'s customer would carry is noted');

  // Somebody else's request for the same name is approved in between.
  const other = await approvalGate.raise({
    requestId: 'REQ-OTHER-2', fresh: true, audit: false, userId: 'musa',
    actionJSON: { action: 'add_contact', type: 'customer', name: NAME, phone: '0809', address: '', notes: '' },
    riskReason: 'New contact requires admin approval',
  });
  assert.ok(other.created);
  await tap(newBot(), ADMIN, 'approve:REQ-OTHER-2');
  const theirs = (await customersRepository.getAll()).find((c) => c.name === NAME);
  assert.ok(theirs && theirs.customer_id !== note.customerId, 'their customer carries another id');

  // The transfer's own request, approved again: a real collision, never an adoption.
  const bot = newBot();
  await tap(bot, ADMIN, `approve:${request.requestId}`);
  assert.ok(to(bot, ADMIN).some((c) => /already exists as customer/.test(textOf(c))));
  const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
  assert.equal(transferPurpose.customerState(aj), 'waiting', 'the transfer still waits on its own request');
  assert.equal(aj.customerId, undefined);
  assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1);
  assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending');
  assert.equal(noticeBot.calls.length, 0);
});

test('an approval whose last write, the request\'s own status, is refused: the next ✅ Approve creates nothing twice and tells the transfer\'s people then', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const ref = shortTransferRef(transfer.requestId);
  const realStatus = approvalQueueRepository.updateStatus;
  let refuse = 1;
  approvalQueueRepository.updateStatus = async (...args) => {
    if (refuse) { refuse -= 1; throw new Error('Sheets write refused'); }
    return realStatus.apply(approvalQueueRepository, args);
  };
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`).catch(() => {});
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'named', 'the transfer already carries the customer');
    assert.equal(noticeBot.calls.length, 0, 'nobody is told while the request is still open');

    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    assert.equal(customerRows().filter((r) => r[1] === NAME).length, 1, 'no second customer');
    const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
    assert.equal((await contactsRepository.getAll()).filter((c) => c.customer_id === cust.customer_id).length, 1, 'no second node');
    toldOnce(`👤 *${ref}*: *${NAME}* is now a customer`);
  } finally {
    approvalQueueRepository.updateStatus = realStatus;
  }
});

test('on a second ✅ Approve a Contacts sheet that cannot be read stops the approval: the buyer never gets a second node', async () => {
  const { request } = await sendWithNewCustomer();
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let refuse = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    const note = patch && patch[transferService.CUSTOMER_OUTCOME];
    if (refuse && note && note.state === 'approved') { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  const realFind = contactsRepository.findByCustomerId;
  try {
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
    const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
    assert.equal((await contactsRepository.getAll()).filter((c) => c.customer_id === cust.customer_id).length, 1);
    let unread = 1;
    contactsRepository.findByCustomerId = async (...args) => {
      if (unread) { unread -= 1; throw new Error('Contacts unreadable'); }
      return realFind.apply(contactsRepository, args);
    };
    await tap(newBot(), ADMIN, `approve:${request.requestId}`).catch(() => {});
    assert.equal((await contactsRepository.getAll()).filter((c) => c.customer_id === cust.customer_id).length, 1, 'no node was added on an unread sheet');
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending', 'the request waits');
    await tap(newBot(), ADMIN, `approve:${request.requestId}`);
    assert.equal((await contactsRepository.getAll()).filter((c) => c.customer_id === cust.customer_id).length, 1);
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
  } finally {
    approvalQueueRepository.updateActionJSON = realUpdate;
    contactsRepository.findByCustomerId = realFind;
  }
});

/* ── told once, whichever write around the decision fails ─────────────── */

/** How often each person was sent exactly `line`, over every bot given. */
function toldBy(bots, line) {
  const count = {};
  for (const b of bots) {
    for (const c of b.callsTo('sendMessage')) {
      if (textOf(c) === line) count[String(c.args.chatId)] = (count[String(c.args.chatId)] || 0) + 1;
    }
  }
  return count;
}
const ONCE = (ids) => Object.fromEntries(ids.map((id) => [id, 1]));

test('a transfer opened between the request closing and its closing step: its people are told once, never twice', async () => {
  for (const decide of ['reject', 'ctg:p']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* was not approved`;
    const realStatus = approvalQueueRepository.updateStatus;
    const view = newBot();
    let fired = false;
    // The status write lands; before the closing step runs, an admin opens the transfer.
    approvalQueueRepository.updateStatus = async (...a) => {
      const r = await realStatus.apply(approvalQueueRepository, a);
      if (!fired && a[0] === request.requestId) { fired = true; await tap(view, '888', `trf:info:${transfer.requestId}`); }
      return r;
    };
    try {
      await tap(newBot(), ADMIN, decide === 'reject' ? `reject:${request.requestId}` : `ctg:${request.requestId}:p`);
    } finally { approvalQueueRepository.updateStatus = realStatus; }
    assert.equal(fired, true, `${decide}: the transfer was opened in between`);
    // The reader's own step told everyone but the reader (who sees the card); the closing step told nobody again.
    assert.deepEqual(toldBy([view, noticeBot], line), ONCE([EMP, 'abdul', 'musa', ADMIN]), decide);
    assert.equal(noticeBot.callsTo('sendMessage').length, 0, `${decide}: the closing step found the mark`);
    const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
    assert.equal(transferPurpose.customerState(aj), 'refused');
    assert.ok(aj.customerDecisionTold);
  }
});

test('an approval whose status write lands and then answers with an error: the request is read back, the approval carries on, and everyone is told once by the closing step', async () => {
  // EDB-3 — a write can land although its answer was lost. The executor reads
  // the request back: marked approved, the approval is finished as usual.
  reset();
  const { request, transfer } = await sendWithNewCustomer();
  const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* is now a customer`;
  const realStatus = approvalQueueRepository.updateStatus;
  let once = 1;
  approvalQueueRepository.updateStatus = async (...a) => {
    const r = await realStatus.apply(approvalQueueRepository, a);
    if (once && a[0] === request.requestId) { once -= 1; throw new Error('timeout after write'); }
    return r;
  };
  const adminBot = newBot();
  try { await tap(adminBot, ADMIN, `approve:${request.requestId}`); } finally { approvalQueueRepository.updateStatus = realStatus; }
  assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
  assert.doesNotMatch(textOf(lastTo(adminBot, ADMIN)), /could not be marked approved|execution failed/, 'the approving admin is not sent to tap again');
  assert.deepEqual(toldBy([noticeBot], line), ONCE([EMP, 'abdul', 'musa', '888', ADMIN]), 'told by the closing step, at once');
  // Whoever opens the transfer afterwards tells nobody, and the reminder owes nothing.
  const later = newBot();
  await tap(later, 'abdul', `trf:info:${transfer.requestId}`);
  await tap(later, '888', `trf:lcard:${transfer.requestId}`);
  assert.equal(later.callsTo('sendMessage').length, 0, 'told once');
  assert.equal(await S('services/transferReminder').sweepDecisions(newBot()), 0);
});

test('an approval whose status write lands, answers with an error AND cannot be read back: nobody was told, and the next person who opens the transfer tells everyone once', async () => {
  for (const open of ['trf:info', 'trf:lcard', 'reminder']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* is now a customer`;
    const realStatus = approvalQueueRepository.updateStatus;
    const realGet = approvalQueueRepository.getByRequestId;
    let once = 1;
    let failRead = 0;
    approvalQueueRepository.updateStatus = async (...a) => {
      const r = await realStatus.apply(approvalQueueRepository, a);
      if (once && a[0] === request.requestId) { once -= 1; failRead = 1; throw new Error('timeout after write'); }
      return r;
    };
    // The read-back right after the failed status write fails too.
    approvalQueueRepository.getByRequestId = async (...a) => {
      if (failRead && a[0] === request.requestId) { failRead -= 1; throw new Error('read failed'); }
      return realGet.apply(approvalQueueRepository, a);
    };
    const adminBot = newBot();
    try {
      await tap(adminBot, ADMIN, `approve:${request.requestId}`).catch(() => {});
      await tap(adminBot, ADMIN, `approve:${request.requestId}`).catch(() => {});
    } finally { approvalQueueRepository.updateStatus = realStatus; approvalQueueRepository.getByRequestId = realGet; }
    assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
    assert.match(textOf(lastTo(adminBot, ADMIN)), /already approved/, 'the second Approve is told it is already done');
    assert.equal(noticeBot.callsTo('sendMessage').length, 0, `${open}: the closing step never ran, so nobody was told`);
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'named');

    const reader = newBot();
    if (open === 'reminder') {
      // Nobody opens it: the hourly reminder settles it and tells everyone.
      assert.equal(await S('services/transferReminder').sweepDecisions(reader), 1);
      assert.deepEqual(toldBy([reader], line), ONCE([EMP, 'abdul', 'musa', '888', ADMIN]));
      assert.equal(await S('services/transferReminder').sweepDecisions(newBot()), 0, 'the next hour finds nothing owed');
    } else {
      // The dispatcher opens the transfer (its view, or its own card from the list).
      await tap(reader, 'abdul', `${open}:${transfer.requestId}`);
      assert.deepEqual(toldBy([reader], line), ONCE([EMP, 'musa', '888', ADMIN]), `${open}: everyone but the reader, who sees the card`);
      assert.match(textOf(lastTo(reader, 'abdul')), new RegExp(`\n👤 For customer \\*${NAME}\\*\n`));
    }
    // Whoever opens it afterwards tells nobody.
    const later = newBot();
    await tap(later, 'musa', `trf:info:${transfer.requestId}`);
    await tap(later, '888', `trf:lcard:${transfer.requestId}`);
    assert.equal(later.callsTo('sendMessage').length, 0, `${open}: told once`);
  }
});

test('a refusal whose closing step never ran: the dispatcher\'s own card and the hourly reminder settle the transfer, not only View details', async () => {
  for (const open of ['trf:lcard', 'trf:card', 'reminder']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* was not approved`;
    const realSettle = transferService.settleCustomerDecision;
    transferService.settleCustomerDecision = async () => { throw new Error('the process stopped'); };
    try {
      await tap(newBot(), ADMIN, `ctg:${request.requestId}:p`);
    } finally { transferService.settleCustomerDecision = realSettle; }
    assert.notEqual((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'pending', 'the request is closed');
    assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting', 'and the transfer still says waiting');
    assert.equal(noticeBot.callsTo('sendMessage').length, 0);

    const reader = newBot();
    if (open === 'reminder') {
      await S('services/transferReminder').sweepDecisions(reader);
      assert.deepEqual(toldBy([reader], line), ONCE([EMP, 'abdul', 'musa', '888', ADMIN]));
    } else {
      await tap(reader, 'abdul', `${open}:${transfer.requestId}`);
      assert.deepEqual(toldBy([reader], line), ONCE([EMP, 'musa', '888', ADMIN]), open);
      assert.match(textOf(lastTo(reader, 'abdul')), /\n⚠️ Not approved as a customer\n/, `${open}: the card is drawn from the settled transfer`);
    }
    const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
    assert.deepEqual(aj.customerPending, { name: NAME, state: 'refused' });
    const later = newBot();
    await tap(later, 'musa', `trf:info:${transfer.requestId}`);
    assert.equal(later.callsTo('sendMessage').length, 0, `${open}: told once`);
  }
});

test('a transfer whose goods were already received, and whose closing step never ran: the hourly reminder settles it too', async () => {
  for (const decide of ['reject', 'approve']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const said = decide === 'approve' ? 'is now a customer' : 'was not approved';
    const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* ${said}`;
    // The goods arrived before the customer was decided: the transfer is closed as received.
    await approvalQueueRepository.updateStatus(transfer.requestId, 'approved', new Date().toISOString(), 'Musa');
    const realSettle = transferService.settleCustomerDecision;
    transferService.settleCustomerDecision = async () => { throw new Error('the process stopped'); };
    try {
      await tap(newBot(), ADMIN, `${decide}:${request.requestId}`);
    } finally { transferService.settleCustomerDecision = realSettle; }
    assert.equal(noticeBot.callsTo('sendMessage').length, 0, `${decide}: nobody was told`);
    const hourly = newBot();
    assert.equal(await S('services/transferReminder').sweepDecisions(hourly), 1, `${decide}: the received transfer is looked at`);
    assert.deepEqual(toldBy([hourly], line), ONCE([EMP, 'abdul', 'musa', '888', ADMIN]), decide);
    assert.equal(await S('services/transferReminder').sweepDecisions(newBot()), 0, 'and not again the next hour');
  }
  // A transfer that closed WITHOUT arriving owes nothing: the reminder leaves it alone.
  reset();
  const { request, transfer } = await sendWithNewCustomer();
  await approvalQueueRepository.updateStatus(transfer.requestId, 'rejected', new Date().toISOString(), 'Abdul');
  const realSettle = transferService.settleCustomerDecision;
  transferService.settleCustomerDecision = async () => { throw new Error('the process stopped'); };
  try { await tap(newBot(), ADMIN, `reject:${request.requestId}`); } finally { transferService.settleCustomerDecision = realSettle; }
  const hourly = newBot();
  assert.equal(await S('services/transferReminder').sweepDecisions(hourly), 0);
  assert.equal(hourly.callsTo('sendMessage').length, 0);
});

test('the write that settles a transfer lands and then answers with an error: its people are still told, once', async () => {
  for (const decide of ['reject', 'approve']) {
    reset();
    const { request, transfer } = await sendWithNewCustomer();
    const said = decide === 'approve' ? 'is now a customer' : 'was not approved';
    const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* ${said}`;
    const realUpdate = approvalQueueRepository.updateActionJSON;
    let lie = 1;
    approvalQueueRepository.updateActionJSON = async (id, patch) => {
      const r = await realUpdate(id, patch);
      if (lie && id === transfer.requestId && patch && patch.customerDecisionTold) { lie -= 1; throw new Error('timeout after write'); }
      return r;
    };
    try {
      await tap(newBot(), ADMIN, `${decide}:${request.requestId}`);
    } finally { approvalQueueRepository.updateActionJSON = realUpdate; }
    assert.equal(lie, 0, `${decide}: the write did land and answer with an error`);
    assert.deepEqual(toldBy([noticeBot], line), ONCE([EMP, 'abdul', 'musa', '888', ADMIN]), `${decide}: told by the closing step all the same`);
    const later = newBot();
    await tap(later, 'musa', `trf:info:${transfer.requestId}`);
    assert.equal(await S('services/transferReminder').sweepDecisions(later), 0);
    assert.equal(later.callsTo('sendMessage').length, 0, `${decide}: and by nobody else`);
  }
  // A write that did NOT land tells nobody now, and the next reader settles it.
  reset();
  const { request, transfer } = await sendWithNewCustomer();
  const realUpdate = approvalQueueRepository.updateActionJSON;
  let refuse = 1;
  approvalQueueRepository.updateActionJSON = async (id, patch) => {
    if (refuse && id === transfer.requestId && patch && patch.customerDecisionTold) { refuse -= 1; throw new Error('Sheets write refused'); }
    return realUpdate(id, patch);
  };
  try {
    await tap(newBot(), ADMIN, `reject:${request.requestId}`);
  } finally { approvalQueueRepository.updateActionJSON = realUpdate; }
  assert.equal(noticeBot.callsTo('sendMessage').length, 0);
  const reader = newBot();
  await tap(reader, 'musa', `trf:info:${transfer.requestId}`);
  assert.deepEqual(toldBy([reader], `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* was not approved`), ONCE([EMP, 'abdul', '888', ADMIN]));
});

test('with no bot to tell with, the closing step puts the record right and leaves the telling to the next reader', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const line = `👤 *${shortTransferRef(transfer.requestId)}*: *${NAME}* was not approved`;
  transferNotice.bind(null);
  await tap(newBot(), ADMIN, `reject:${request.requestId}`);
  transferNotice.bind(noticeBot);
  const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
  assert.deepEqual([aj.customerPending.state, aj.customerDecisionTold], ['refused', undefined], 'written, and the right to tell is not taken');
  const reader = newBot();
  await tap(reader, EMP, `trf:info:${transfer.requestId}`);
  assert.deepEqual(toldBy([reader], line), ONCE(['abdul', 'musa', '888', ADMIN]));
});

test('step 7 says how the new customer\'s request stands now: one that was not approved since is not offered again', async () => {
  const bot = newBot();
  await openDoor(bot);
  const request = await submitDoor(bot);
  // An admin rejects the customer while the person is still on the date.
  await tap(newBot(), ADMIN, `reject:${request.requestId}`);
  await tap(bot, EMP, 'trf:back');
  let card = lastTo(bot, EMP);
  assert.ok(textOf(card).startsWith(
    `🚚 *Lagos* → *Kano office* · 3 bale(s)\n\nWho is it for?\n⚠️ *${NAME}* was not approved as a customer.\n_Pick another customer, or 📨 Name later._\n`), textOf(card));
  assert.ok(!kbOf(card).flat().some((b) => /trf:u:keep$/.test(b)), 'no continue chip');
  // A chip left on an older card carries nothing on: the request stays on "Who is it for?".
  const before = to(bot, EMP).length;
  await tap(bot, EMP, 'trf:u:keep');
  assert.equal(sessionStore.get(EMP).step, 'who');
  assert.equal(to(bot, EMP).length, before, 'and nothing is drawn');

  // A chip drawn while the request waited, tapped after the rejection: the card is drawn again and says so.
  reset();
  const b2 = newBot();
  await openDoor(b2);
  const r2 = await submitDoor(b2);
  await tap(b2, EMP, 'trf:back');
  assert.deepEqual(kbOf(lastTo(b2, EMP))[0], [`🆕 ${NAME} · continue|trf:u:keep`]);
  await tap(newBot(), ADMIN, `reject:${r2.requestId}`);
  await tap(b2, EMP, 'trf:u:keep');
  card = lastTo(b2, EMP);
  assert.equal(sessionStore.get(EMP).step, 'who');
  assert.match(textOf(card), /\n⚠️ \*New Trader Ltd\* was not approved as a customer\.\n/);

  // Approved meanwhile: the card says so and the chip carries on; Send takes the customer.
  reset();
  const b3 = newBot();
  await openDoor(b3);
  const r3 = await submitDoor(b3);
  await tap(newBot(), ADMIN, `approve:${r3.requestId}`);
  await tap(b3, EMP, 'trf:back');
  card = lastTo(b3, EMP);
  assert.match(textOf(card), /Who is it for\?\n✅ \*New Trader Ltd\* is now a customer\.\n/);
  assert.deepEqual(kbOf(card)[0], [`🆕 ${NAME} · continue|trf:u:keep`]);
  await tap(b3, EMP, 'trf:u:keep');
  await tap(b3, EMP, `trf:u:dd:${DUE}`);
  await tap(b3, EMP, 'trf:send');
  const sent = (await transfers()).at(-1).actionJSON;
  assert.deepEqual([transferPurpose.customerState(sent), sent.customer, !!sent.customerDecisionTold], ['named', NAME, true]);

  // The queue cannot be read: nothing is claimed about the request, and the chip stays (Send reads it again).
  reset();
  const b4 = newBot();
  await openDoor(b4);
  await submitDoor(b4);
  const realGet = approvalQueueRepository.getByRequestId;
  approvalQueueRepository.getByRequestId = async () => { throw new Error('Sheets read failed'); };
  try {
    await tap(b4, EMP, 'trf:back');
  } finally { approvalQueueRepository.getByRequestId = realGet; }
  card = lastTo(b4, EMP);
  assert.match(textOf(card), /Who is it for\?\n🆕 \*New Trader Ltd\* was sent to the admins for approval\.\n/);
  assert.deepEqual(kbOf(card)[0], [`🆕 ${NAME} · continue|trf:u:keep`]);
});

test('a transfer that was declined while its customer waited: the record takes the decision and nobody is told', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  await transferService.abort(transfer.requestId, 'abdul');
  assert.equal((await approvalQueueRepository.getByRequestId(transfer.requestId)).status, 'rejected');
  await tap(newBot(), ADMIN, `approve:${request.requestId}`);
  const cust = (await customersRepository.getAll()).find((c) => c.name === NAME);
  assert.ok(cust, 'the customer is created as usual');
  assert.equal(noticeBot.calls.length, 0, 'nobody is told about a transfer that closed without arriving');
  assert.equal((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON.customerId, cust.customer_id, 'its record is true');
  const view = newBot();
  await tap(view, EMP, `trf:info:${transfer.requestId}`);
  assert.equal(view.callsTo('sendMessage').length, 0, 'opening it tells nobody either');
});

/* ── every other customer entry is as it was ───────────────────────────── */

test('a customer request that was not raised from a transfer writes no note and touches no transfer', async () => {
  const { transfer } = await sendWithNewCustomer();
  const made = await approvalGate.raise({
    requestId: 'REQ-PLAIN-1', fresh: true, audit: false, userId: 'musa',
    actionJSON: { action: 'add_contact', type: 'customer', name: 'Plain Entry', phone: '0801', address: '', notes: '' },
    riskReason: 'New contact requires admin approval',
  });
  assert.ok(made.created);
  const bot = newBot();
  await tap(bot, ADMIN, 'approve:REQ-PLAIN-1');
  assert.equal((await approvalQueueRepository.getByRequestId('REQ-PLAIN-1')).actionJSON.transferOutcome, undefined);
  assert.equal(transferPurpose.customerState((await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON), 'waiting');
  assert.equal(noticeBot.calls.length, 0);
  assert.ok(customerRows().some((r) => r[1] === 'Plain Entry'), 'the customer is created as it always was');
  assert.ok(to(bot, ADMIN).some((c) => /approved by Ajeet\. Changes applied\./.test(textOf(c))));
});
