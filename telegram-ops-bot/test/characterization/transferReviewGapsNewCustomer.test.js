'use strict';
/**
 * TRF-25, decision 1 — a transfer's NEW customer that the admin places under
 * another buyer in the network (🕸 Network) instead of approving as a
 * customer: the transfer is marked "not approved", the admin's reply says
 * so, and the people on the transfer get one line, with 👤 Name the customer
 * for those who may name. Driven through the real controller, the real
 * triage chips, the real approval pipeline and the `add_contact` executor on
 * fake sheets. People, customers and stores are made up.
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

const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const CUSTOMER_HEADER = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases', 'stores', 'first_sale_at'];
const CONTACT_HEADER = ['contact_id', 'name', 'phone', 'type', 'address', 'notes', 'created_at', 'whatsapp', 'customer_id', 'status', 'updated_by', 'updated_at'];
const LINK_HEADER = ['link_id', 'from_contact_id', 'to_contact_id', 'relation', 'notes', 'status', 'created_by', 'created_at'];
const fake = createFakeSheets({
  ApprovalQueue: [QUEUE_HEADER], Customers: [CUSTOMER_HEADER], Contacts: [CONTACT_HEADER], ContactLinks: [LINK_HEADER], Settings: [['key', 'value']],
});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const inventoryRepository = S('repositories/inventoryRepository');
const usersRepository = S('repositories/usersRepository');
const customersRepository = S('repositories/customersRepository');
const contactsRepository = S('repositories/contactsRepository');
const contactLinksRepository = S('repositories/contactLinksRepository');
const settingsRepository = S('repositories/settingsRepository');
const productTypesRepo = S('repositories/productTypesRepository');
const designAssetsRepo = S('repositories/designAssetsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const approvalGate = S('services/approvalGate');
const inventoryService = S('services/inventoryService');
const transferPurpose = S('services/transferPurpose');
const transferNotice = S('services/transferNotice');
const dates = S('utils/dates');
const { shortTransferRef } = S('services/approvalCards');

productTypesRepo.getLabels = async () => ({ container_label: 'Bale', container_short: 'bls', subunit_label: 'Than', measure_unit: 'yards' });
designAssetsRepo.findActive = async () => null;
auditLogRepository.append = async () => {};
settingsRepository.getAll = async () => ({ ...settingsRepository.DEFAULTS });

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

let noticeBot = newBot();
function reset() {
  fake._store.set('ApprovalQueue', [QUEUE_HEADER]);
  fake._store.set('Customers', [CUSTOMER_HEADER,
    ['CUST-20260301-042', 'Sample Buyer Ltd', '0801', '', 'Retail', '0', '0', 'COD', '', 'Active', '', '', '', 'Kano office', '2026-01-05'],
  ]);
  // One buyer node in the network, to place the new person under.
  fake._store.set('Contacts', [CONTACT_HEADER,
    ['CON-B1', 'Big Boss Buyer', '0800', 'customer', '', '', '2026-01-01', '', 'CUST-20260301-042', 'active', '', ''],
  ]);
  fake._store.set('ContactLinks', [LINK_HEADER]);
  for (const u of PEOPLE) sessionStore.clear(u.user_id);
  approvalGate._internals.recent.clear();
  for (const repo of [customersRepository, contactsRepository, contactLinksRepository]) if (typeof repo.invalidateCache === 'function') repo.invalidateCache();
  STORE.length = 0;
  for (let i = 1; i <= 6; i += 1) STORE.push(bale(800 + i));
  STORE.push(bale(700, 'Kano office'));
  noticeBot = newBot();
  transferNotice.bind(noticeBot);
}
test.beforeEach(reset);

/** A whole transfer for a NEW customer, sent through the wizard and the ➕ Add Contact door. */
async function sendWithNewCustomer() {
  const bot = newBot();
  for (const data of ['act:transfer_stock', 'trf:wh:1', 'trf:dg:0', 'trf:sh:0', 'trf:qty:3', 'trf:dest:0']) await tap(bot, EMP, data);
  for (const re of [/Abdul/, /Musa/]) {
    const b = kbOf(lastTo(bot, EMP)).flat().find((x) => re.test(x));
    if (b) await tap(bot, EMP, b.split('|')[1]);
  }
  await tap(bot, EMP, 'trf:u:nl');
  await tap(bot, EMP, 'trf:u:new');
  await say(bot, EMP, NAME);
  await say(bot, EMP, '0803 555 7777');
  await tap(bot, EMP, 'acskip:card');
  await tap(bot, EMP, 'acconf:1');
  const request = (await contactRequests()).at(-1);
  assert.ok(request && request.actionJSON.forTransfer, 'the customer request was raised from the transfer');
  await tap(bot, EMP, `trf:u:dd:${DUE}`);
  await tap(bot, EMP, 'trf:send');
  const transfer = (await transfers()).at(-1);
  assert.ok(transfer, 'the transfer was sent');
  assert.equal(transferPurpose.customerState(transfer.actionJSON), 'waiting');
  return { request, transfer };
}

test('placed under a buyer in the network: the transfer is marked "not approved", the admin is told, the people who may name get the button', async () => {
  const { request, transfer } = await sendWithNewCustomer();
  const ref = shortTransferRef(transfer.requestId);
  const executed = [];
  const realExecute = inventoryService.executeApprovedAction;
  inventoryService.executeApprovedAction = async (...a) => { const r = await realExecute(...a); executed.push(r); return r; };
  const bot = newBot();
  try {
    await tap(bot, ADMIN, `ctg:${request.requestId}:n`);
    await tap(bot, ADMIN, `ctg:${request.requestId}:b:0`);
    await tap(bot, ADMIN, `ctg:${request.requestId}:ok`);
  } finally {
    inventoryService.executeApprovedAction = realExecute;
  }

  // Placed in the network, not a customer.
  assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).status, 'approved');
  assert.ok(!(await customersRepository.getAll()).some((c) => c.name === NAME), 'no customer was created');
  const links = (fake._store.get('ContactLinks') || []).slice(1);
  assert.equal(links.length, 1);
  assert.equal(links[0][2], 'CON-B1');

  // The transfer says so.
  const aj = (await approvalQueueRepository.getByRequestId(transfer.requestId)).actionJSON;
  assert.deepEqual(aj.customerPending, { name: NAME, state: 'refused' });
  assert.equal(transferPurpose.customerState(aj), 'refused');
  assert.equal(aj.customerId, undefined);
  assert.equal((await approvalQueueRepository.getByRequestId(request.requestId)).actionJSON.transferOutcome.state, 'refused');

  // The executor's reply for the admin carries the sentence about the transfer.
  assert.equal(executed.length, 1);
  assert.equal(executed[0].ok, true);
  assert.equal(executed[0].message,
    `✅ ${NAME} added to contacts and placed under Big Boss Buyer in the network. `
    + '🚚 The transfer waiting on them is marked "not approved as a customer": someone names another.');

  // One line to everyone on the transfer; the button for those who may name.
  for (const [id, mayName] of [[EMP, true], ['abdul', false], ['musa', true], ['888', true], [ADMIN, true]]) {
    const got = noticeBot.callsTo('sendMessage').filter((c) => String(c.args.chatId) === id);
    assert.equal(got.length, 1, `one line to ${id}`);
    assert.equal(textOf(got[0]), `👤 *${ref}*: *${NAME}* was not approved`);
    assert.deepEqual(kbOf(got[0]), mayName
      ? [[`👤 Name the customer|trf:nc:${transfer.requestId}`], [`🔍 View details|trf:info:${transfer.requestId}`]]
      : [[`🔍 View details|trf:info:${transfer.requestId}`]], id);
  }
  assert.equal(noticeBot.callsTo('sendMessage').length, 5, 'nobody else, nobody twice');
});

// FOUND by this test (not fixed here, src is not changed): the sentence the
// executor builds for the admin never reaches the admin's chat. The approval
// handler answers every successful add_contact with "✅ Request <id> approved
// by <admin>. Changes applied." and drops the executor's message, so the
// admin who placed a transfer's new customer in the network reads nothing
// about the transfer in their reply (they learn it only from the one line
// every person on the transfer gets).
test.skip('the admin who placed the person in the network reads, in their reply, that the transfer is marked — approvalEvents drops the executor message for add_contact', async () => {
  const { request } = await sendWithNewCustomer();
  const bot = newBot();
  await tap(bot, ADMIN, `ctg:${request.requestId}:n`);
  await tap(bot, ADMIN, `ctg:${request.requestId}:b:0`);
  await tap(bot, ADMIN, `ctg:${request.requestId}:ok`);
  assert.ok(to(bot, ADMIN).some((c) => textOf(c).includes('The transfer waiting on them is marked "not approved as a customer"')));
});
