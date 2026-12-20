'use strict';

/**
 * WH-R1 — ✏️ Edit Bale "Add a than" on a bale of a REMOVED store (possible
 * when every than of it is sold) is accepted, and every admin is told at
 * once, the way goods back are. Driven through the real executor
 * (inventoryService.executeApprovedAction) on fake sheets; the number
 * correction path that appends is covered too. Made-up names only.
 */

process.env.ADMIN_IDS = '777,888';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { createFakeBot } = require('../../helpers/fakeBot');

const INV = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const Q = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];
const sold = (t) => ['6189', '', '', '77014', '11', String(t), '30', 'sold', 'Store One', '1000', '2026-07-01',
  'Buyer One', '2026-08-20', '', '', '', 'fabric', `U-6189-${t}`, '2026-07-01', '', '', 'Jul26', ''];

const fake = createFakeSheets({});
const restoreSheets = installFakeSheets(fake);
const config = require(path.join(SRC, 'config'));
const keepAdmins = config.access.adminIds;
config.access.adminIds = ['777', '888'];

const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const baleEditService = require(path.join(SRC, 'services/baleEditService'));
const baleIdentity = require(path.join(SRC, 'services/baleIdentity'));
const removal = require(path.join(SRC, 'services/warehouseRemoval'));
const reg = require(path.join(SRC, 'services/warehouseRegistry'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const baleRenumber = require(path.join(SRC, 'services/baleRenumber'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const ref = (id) => require(path.join(SRC, 'services/approvalCards')).shortRequestRef(id);

const realAppend = auditLogRepository.append;
auditLogRepository.append = async () => {};
const realRecord = baleRenumber.record;
baleRenumber.record = async () => true;
let bot = createFakeBot();
test.after(() => {
  config.access.adminIds = keepAdmins;
  auditLogRepository.append = realAppend;
  baleRenumber.record = realRecord;
  adminNotice.bind(null);
  reg._force(null);
  restoreSheets();
});

function seed(removed) {
  fake._store.set('Inventory', [INV, ...[1, 2, 3].map(sold)]);
  fake._store.set('ApprovalQueue', [Q]);
  fake._store.set('Settings', [['key', 'value', 'updated_at'], ['WAREHOUSES_REMOVED', removed, '2026-12-20T00:00:00Z']]);
  for (const n of ['Users', 'BaleMovements']) fake._store.set(n, [['h']]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  reg._force(null);
  removal._internals._told.clear();
  bot = createFakeBot();
  adminNotice.bind(bot);
}

async function approveEdit(id, edits) {
  const rows = (await inventoryRepository.getAll(true)).filter((r) => r.packageNo === '6189');
  const aj = {
    action: 'edit_bale', packageNo: '6189', warehouse: 'Store One', baleKey: baleIdentity.baleKey(rows[0]),
    snapshot: baleEditService.snapshotOf(rows), numberRows: [], edits: { header: {}, yards: {}, ...edits }, label_file_id: 'x',
  };
  fake._store.get('ApprovalQueue').push([id, '777', JSON.stringify(aj), 'edit', 'pending', new Date().toISOString(), '', '']);
  return inventoryService.executeApprovedAction(id, '888');
}
const notices = () => bot.callsTo('sendMessage').filter((c) => /Goods are back at a removed warehouse/.test(c.args.text || ''));
// The rows as written, the update-time cells (a clock) left out.
const inv = () => fake._store.get('Inventory').slice(1).map((r) => r.filter((_, i) => i !== 15 && i !== 18 && i !== 17));

test('a than added at a REMOVED store: accepted, every admin told once, with the edit as the reason', async () => {
  seed('Store One');
  const res = await approveEdit('R-EB000001', { add: [{ yards: 30 }] });
  assert.equal(res.ok, true, res.message);
  assert.ok(inv().some((r) => String(r[5]) === '4' && r[7] === 'available' && r[8] === 'Store One'));
  const sent = notices();
  assert.deepEqual(sent.map((c) => String(c.args.chatId)).sort(), ['777', '888']);
  for (const c of sent) {
    assert.ok(c.args.text.startsWith(`⚠️ Goods are back at a removed warehouse: Store One\nWhy: a than was added with ✏️ Edit Bale (${ref('R-EB000001')}).\n`), c.args.text);
  }
});

test('the number correction that adds a than at a removed store tells the admins too', async () => {
  seed('Store One');
  const res = await approveEdit('R-EB000002', { number: '6190', add: [{ yards: 30 }] });
  assert.equal(res.ok, true, res.message);
  assert.ok(inv().some((r) => String(r[0]) === '6190' && r[7] === 'available'));
  assert.equal(notices().length, 2);
});

test('a than added at a store that is not removed tells nobody', async () => {
  seed('Lagos');
  const res = await approveEdit('R-EB000003', { add: [{ yards: 30 }] });
  assert.equal(res.ok, true, res.message);
  assert.equal(notices().length, 0);
});

test('an edit at a removed store that adds no than tells nobody (even with a than back on its shelf)', async () => {
  seed('Store One');
  const back = fake._store.get('Inventory')[3];
  back[7] = 'available'; back[11] = ''; back[12] = '';
  inventoryRepository.invalidateCache();
  const res = await approveEdit('R-EB000004', { header: { shade: '12' } });
  assert.equal(res.ok, true, res.message);
  assert.equal(notices().length, 0);
});

test('with an empty mark the edit\'s reply and rows are the same as at a removed store', async () => {
  seed('');
  const plain = await approveEdit('R-EB000005', { add: [{ yards: 30 }] });
  const plainRows = inv();
  assert.equal(notices().length, 0);
  seed('Store One');
  const marked = await approveEdit('R-EB000005', { add: [{ yards: 30 }] });
  assert.equal(marked.message, plain.message);
  assert.equal(marked.creditNote, plain.creditNote);
  assert.deepEqual(inv(), plainRows);
});
