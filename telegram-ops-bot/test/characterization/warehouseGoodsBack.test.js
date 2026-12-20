'use strict';

/**
 * WH-R1 — goods come back to a REMOVED warehouse: never refused, every
 * admin told once. Driven through the REAL controller (an employee's typed
 * return, two admins sign) and the REAL transfer service (a rejected load
 * sent home, a load received at a removed destination), on fake sheets with
 * the Settings cell WAREHOUSES_REMOVED. With the cell empty nothing is sent
 * and nothing visible changes; a notice that throws changes nothing either.
 *
 * Zero credentials, no network; every name and number is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '555';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeBot } = require('../helpers/fakeBot');
const telegramMarkdown = require('../helpers/telegramMarkdown');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb, lastKb } = require('../helpers/charFixture');

const INV_HEADERS = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const QUEUE_HEADER = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const CUS_HEADERS = ['customer_id', 'name', 'phone', 'address', 'category', 'credit_limit', 'outstanding_balance', 'payment_terms', 'notes', 'status', 'created_at', 'updated_at', 'aliases'];

function invRow(pkg, than, status, wh, { soldTo = '', design = '77014', shade = '11' } = {}) {
  return [pkg, '', '', design, shade, String(than), '30', status, wh, '1000', '2026-07-01',
    soldTo, soldTo ? '2026-08-20' : '', '', '', '', 'fabric', `U-${pkg}-${than}`, '2026-07-01', '', '', 'Jul26', ''];
}
function stock() {
  return [
    INV_HEADERS,
    ...[1, 2, 3, 4].map((t) => invRow('6189', t, 'available', 'Kano office')),
    invRow('6189', 5, 'sold', 'Kano office', { soldTo: 'Buyer One' }),
    // A load from Kano office to Lagos, on the road.
    ...[1, 2].map((t) => invRow('7100', t, 'in_transit', 'Lagos', { design: '9006', shade: '3' })),
    // A load from Lagos to Kano office, on the road.
    ...[1, 2].map((t) => invRow('7200', t, 'in_transit', 'Kano office', { design: '9006', shade: '3' })),
  ];
}
function transferRow(requestId, from, to, pkg) {
  const aj = {
    action: 'transfer_stock', stage: 'in_transit', from, to, requestedBy: '555', dispatcher: '555', receiver: '555',
    lines: [{ design: '9006', shade: '3', qty: 1 }], bales: [pkg], baleUids: [`U-${pkg}-1`, `U-${pkg}-2`],
    dispatched: [{ design: '9006', shade: '3', requested: 1, sent: 1, bales: [pkg] }], dispatchedOn: '2026-12-19',
  };
  return [requestId, '555', JSON.stringify(aj), 'transfer', 'pending', '2026-12-19T09:00:00.000Z', '', ''];
}

const fakeSheets = createFakeSheets({
  Inventory: stock(),
  Customers: [CUS_HEADERS, ['CUS-B', 'Buyer One', '080', '', '', 0, 0, '', '', 'Active', '', '', '[]']],
  ApprovalQueue: [QUEUE_HEADER],
  Settings: [['key', 'value', 'updated_at']],
});
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const S = (p) => require(path.join(SRC, p));
const sessionStore = S('utils/sessionStore');
const usersRepository = S('repositories/usersRepository');
const inventoryRepository = S('repositories/inventoryRepository');
const settingsRepository = S('repositories/settingsRepository');
const approvalQueueRepository = S('repositories/approvalQueueRepository');
const auditLogRepository = S('repositories/auditLogRepository');
const auditService = S('services/auditService');
const accountingService = S('services/accountingService');
const stockEngine = S('services/stockEngine');
const transferService = S('services/transferService');
const adminNotice = S('services/adminNotice');
const removal = S('services/warehouseRemoval');
const warehouseRegistry = S('services/warehouseRegistry');

usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `User${id}`, role: id === '555' ? 'employee' : 'admin', status: 'active' });
auditLogRepository.append = async () => {};
auditService.log = async () => true;
accountingService.recordReturn = async () => {};
if (stockEngine._internals && stockEngine._internals.shadow) stockEngine._internals.shadow = async () => {};

const EMP = '555';
const A1 = '777';
const A2 = '888';
const message = (text, uid = EMP) => ({ chat: { id: uid }, from: { id: uid, first_name: 'Test' }, text });
const kbData = (bot) => lastKb(bot).map((b) => b.callback_data);

let noticeBot;
/** Fresh sheets; `removed` is the cell's text ('' = nothing removed). */
function reset(removed) {
  fakeSheets._store.set('Inventory', stock());
  fakeSheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  fakeSheets._store.set('Settings', [['key', 'value', 'updated_at'], ...(removed ? [['WAREHOUSES_REMOVED', removed, '2026-12-20T00:00:00Z']] : [])]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  warehouseRegistry._force(null);
  removal._internals._told.clear();
  sessionStore.clear(EMP);
  noticeBot = createFakeBot();
  adminNotice.bind(noticeBot);
}
const notices = () => noticeBot.callsTo('sendMessage').filter((c) => /Goods are back at a removed warehouse/.test(c.args.text || ''));
const inv = () => fakeSheets._store.get('Inventory').slice(1);
const cell = (pkg, than) => inv().find((r) => String(r[0]) === pkg && String(r[5]) === String(than));
test.after(() => adminNotice.bind(null));

/** An employee types the return, walks the cards, submits; A1 then A2 approve. */
async function returnAndApprove() {
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleMessage(bot, message('Return 6189/5'));
  const cardId = sessionStore.get(EMP).flowMessageId;
  await controller.handleCallbackQuery(bot, cb('rb:go', EMP, cardId));
  await controller.handleCallbackQuery(bot, cb(kbData(bot).find((d) => d.startsWith('rb:dd:')), EMP, cardId));
  await controller.handleCallbackQuery(bot, cb('rb:c:good', EMP, cardId));
  await controller.handleCallbackQuery(bot, cb('rb:pskip', EMP, cardId));
  await controller.handleCallbackQuery(bot, cb('rb:submit', EMP, cardId));
  const pending = await approvalQueueRepository.getAllPending();
  assert.equal(pending.length, 1, 'one return request raised');
  const requestId = pending[0].requestId;
  const bot1 = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot1, cb(`approve:${requestId}`, A1, 51));
  const afterFirst = notices().length;
  const bot2 = telegramMarkdown.strict(createFakeBot());
  await controller.handleCallbackQuery(bot2, cb(`approve:${requestId}`, A2, 52));
  return { requestId, afterFirst, bot1, bot2 };
}
/** What the approving admins read, with the request's own id taken out. */
const replies = (r) => [r.bot1, r.bot2].map((b) => b.allText().split(r.requestId).join('<id>')
  .replace(/R-[A-Z0-9]{4}/g, 'R-<id>'));

test('a return into a removed store: not refused, back on the shelf, one notice per admin after the second signature, once', async () => {
  reset('Kano office');
  const r = await returnAndApprove();
  assert.equal(r.afterFirst, 0, 'nothing is said while the request waits for its second signature');
  assert.equal(cell('6189', 5)[7], 'available', 'the return is NOT refused');
  assert.equal(cell('6189', 5)[8], 'Kano office', 'back where it was sold from');
  const row = await approvalQueueRepository.getByRequestId(r.requestId);
  assert.equal(row.status, 'approved');
  const sent = notices();
  assert.deepEqual(sent.map((c) => String(c.args.chatId)).sort(), [A1, A2], 'one notice to each admin');
  assert.equal(sent[0].args.text, [
    '⚠️ Goods are back at a removed warehouse: Kano office',
    `Why: a return was approved (${S('services/approvalCards').shortRequestRef(r.requestId)}).`,
    'Kano office now holds 1B on the shelf.',
    'Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.',
  ].join('\n'));
  // A repeat tap on the decided request tells nobody again.
  await controller.handleCallbackQuery(telegramMarkdown.strict(createFakeBot()), cb(`approve:${r.requestId}`, A2, 53));
  assert.equal(notices().length, 2);
});

test('the empty cell: the same return, nothing sent, and the admins read exactly the same replies; a throwing notice changes nothing', async () => {
  reset('Kano office');
  const told = replies(await returnAndApprove());
  reset('');
  const plain = replies(await returnAndApprove());
  assert.equal(notices().length, 0, 'an empty WAREHOUSES_REMOVED cell sends nothing');
  assert.deepEqual(told, plain, 'the notice adds nothing to what the approving admins read');
  const stockPlain = JSON.stringify(inv());
  // The notice throws: the return finishes exactly as with the empty cell.
  reset('Kano office');
  const orig = removal.tellGoodsBack;
  removal.tellGoodsBack = async () => { throw new Error('boom'); };
  try {
    const broken = await returnAndApprove();
    assert.deepEqual(replies(broken), plain, 'byte for byte the same replies');
    assert.equal((await approvalQueueRepository.getByRequestId(broken.requestId)).status, 'approved');
    const clean = (rows) => rows.map((x) => x.map((c, i) => (i === 15 ? '' : c)));
    assert.deepEqual(clean(inv()), clean(JSON.parse(stockPlain)), 'the same stock, row for row');
  } finally { removal.tellGoodsBack = orig; }
});

test('a rejected load from a removed store: the bales go home and the admins are told once, by the transfer reference', async () => {
  reset('Kano office');
  fakeSheets._store.get('ApprovalQueue').push(transferRow('TR-20261220-002', 'Kano office', 'Lagos', '7100'));
  const res = await transferService.abort('TR-20261220-002', A1);
  assert.equal(res.ok, true);
  assert.equal(res.kind, 'rejected');
  assert.deepEqual([cell('7100', 1), cell('7100', 2)].map((x) => `${x[7]}@${x[8]}`), ['available@Kano office', 'available@Kano office']);
  const sent = notices();
  assert.equal(sent.length, 2);
  assert.match(sent[0].args.text, /^⚠️ Goods are back at a removed warehouse: Kano office\nWhy: transfer 20Dec·02 was rejected and its bales went back\.\nKano office now holds 1B \+ 4t on the shelf\./);
});

test('a load received at a removed destination: accepted, told once; a throwing notice does not stop the receipt', async () => {
  reset('Kano office');
  fakeSheets._store.get('ApprovalQueue').push(transferRow('TR-20261220-003', 'Lagos', 'Kano office', '7200'));
  const res = await transferService.confirmReceipt('TR-20261220-003', EMP);
  assert.equal(res.ok, true);
  assert.equal(res.closed, true);
  assert.equal(cell('7200', 1)[7], 'available');
  const sent = notices();
  assert.equal(sent.length, 2);
  assert.match(sent[0].args.text, /\nWhy: transfer 20Dec·03 was received there\.\n/);

  reset('Kano office');
  fakeSheets._store.get('ApprovalQueue').push(transferRow('TR-20261220-004', 'Lagos', 'Kano office', '7200'));
  const orig = removal.tellGoodsBack;
  removal.tellGoodsBack = async () => { throw new Error('boom'); };
  try {
    const broken = await transferService.confirmReceipt('TR-20261220-004', EMP);
    assert.equal(broken.ok, true);
    assert.equal(broken.closed, true);
    assert.equal(cell('7200', 2)[7], 'available');
  } finally { removal.tellGoodsBack = orig; }

  reset('');
  fakeSheets._store.get('ApprovalQueue').push(transferRow('TR-20261220-005', 'Lagos', 'Kano office', '7200'));
  assert.equal((await transferService.confirmReceipt('TR-20261220-005', EMP)).ok, true);
  assert.equal(notices().length, 0, 'nothing removed: nothing sent');
});

test('a load received at a removed destination in two deliveries: the admins are told after each delivery', async () => {
  reset('Kano office');
  const row = transferRow('TR-20261220-006', 'Lagos', 'Kano office', '7200');
  const aj = JSON.parse(row[2]);
  Object.assign(aj, { lines: [{ design: '9006', shade: '3', qty: 2 }], bales: ['7200', '7201'],
    baleUids: ['U-7200-1', 'U-7200-2', 'U-7201-1', 'U-7201-2'],
    dispatched: [{ design: '9006', shade: '3', requested: 2, sent: 2, bales: ['7200', '7201'] }] });
  row[2] = JSON.stringify(aj);
  fakeSheets._store.get('Inventory').push(...[1, 2].map((t) => invRow('7201', t, 'in_transit', 'Kano office', { design: '9006', shade: '3' })));
  inventoryRepository.invalidateCache();
  fakeSheets._store.get('ApprovalQueue').push(row);
  const first = await transferService.confirmReceipt('TR-20261220-006', EMP, { bales: ['7200'] });
  assert.equal(first.ok, true, first.message);
  assert.equal(first.closed, false);
  assert.equal(cell('7201', 1)[7], 'in_transit', 'the second bale is still on the road');
  assert.equal(notices().length, 2, 'the first delivery: one notice per admin');
  const second = await transferService.confirmReceipt('TR-20261220-006', EMP);
  assert.equal(second.ok, true, second.message);
  assert.equal(second.closed, true);
  assert.equal(cell('7201', 1)[7], 'available');
  assert.equal(notices().length, 4, 'the second delivery is told too');
});

test('a sale reverted into a removed store: the thans come back and the admins are told; revertSaleBundle names the store', async () => {
  reset('Kano office');
  const sale = { action: 'sale_bundle', customer: 'Buyer One', warehouse: 'Kano office', salesDate: '2026-08-20',
    items: [{ type: 'than', packageNo: '6189', thanNo: 5, warehouse: 'Kano office' }] };
  fakeSheets._store.get('ApprovalQueue').push(
    ['SALE-0001', EMP, JSON.stringify(sale), 'sale', 'approved', '2026-08-20T10:00:00.000Z', '2026-08-20T10:00:00.000Z', ''],
    ['REV-0001', A1, JSON.stringify({ action: 'revert_sale_bundle', saleRefId: 'SALE-0001' }), 'revert', 'pending', '2026-12-20T09:00:00.000Z', '', ''],
  );
  const res = await S('services/inventoryService').executeApprovedAction('REV-0001', A2);
  assert.equal(res.ok, true, res.message);
  assert.equal(cell('6189', 5)[7], 'available');
  const sent = notices();
  assert.equal(sent.length, 2);
  assert.match(sent[0].args.text, /\nWhy: a sale was reverted \(R-REV0\)\.\nKano office now holds 1B on the shelf\./);
});

test('the single return doors (than, package, thans): each tells the admins once when its store is removed', async () => {
  const cases = [
    ['RT-0001', { action: 'return_than', packageNo: '6189', thanNo: 5, warehouse: 'Kano office', customer: 'Buyer One' }],
    ['RP-0001', { action: 'return_package', packageNo: '6189', warehouse: 'Kano office', customer: 'Buyer One' }],
    ['RS-0001', { action: 'return_thans', packageNo: '6189', thanNos: [5], warehouse: 'Kano office', customer: 'Buyer One' }],
  ];
  for (const [id, aj] of cases) {
    reset('Kano office');
    fakeSheets._store.get('ApprovalQueue').push([id, EMP, JSON.stringify(aj), 'return', 'pending', '2026-12-20T09:00:00.000Z', '', '']);
    const res = await S('services/inventoryService').executeApprovedAction(id, A2);
    assert.equal(res.ok, true, `${aj.action}: ${res.message}`);
    assert.equal(cell('6189', 5)[7], 'available', aj.action);
    assert.equal(notices().length, 2, `${aj.action}: one notice per admin`);
    assert.match(notices()[0].args.text, /\nWhy: a return was approved \(R-R[TPS]00\)\./);
  }
});

test('the status write fails after the goods moved back: the admins are still told, once, and the approval says what is true', async () => {
  reset('Kano office');
  fakeSheets._store.get('ApprovalQueue').push(['RT-0002', EMP, JSON.stringify({ action: 'return_than', packageNo: '6189', thanNo: 5, warehouse: 'Kano office', customer: 'Buyer One' }),
    'return', 'pending', '2026-12-20T09:00:00.000Z', '', '']);
  const orig = approvalQueueRepository.updateStatus;
  approvalQueueRepository.updateStatus = async (id, status, ...rest) => {
    if (status === 'approved') throw new Error('the sheet refused the write');
    return orig(id, status, ...rest);
  };
  try {
    await assert.rejects(S('services/inventoryService').executeApprovedAction('RT-0002', A2), /refused the write/);
  } finally { approvalQueueRepository.updateStatus = orig; }
  assert.equal(cell('6189', 5)[7], 'available', 'the goods are back');
  assert.equal(notices().length, 2, 'one notice per admin although the approval threw');
  // The tap that finishes it moves nothing and tells nobody again.
  await S('services/inventoryService').executeApprovedAction('RT-0002', A2).catch(() => {});
  assert.equal(notices().length, 2);
});
