'use strict';

/**
 * WH-R1 — warehouseRemoval.tellGoodsBack: goods put back into a REMOVED
 * store are accepted and every admin is told once per key.
 * Nothing is sent when nothing named is removed, when the mark cannot be
 * read (strictly), or when nothing stayed live. It never throws.
 */

process.env.ADMIN_IDS = '777,888';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const removal = require(path.join(SRC, 'services/warehouseRemoval'));
const warehouseRegistry = require(path.join(SRC, 'services/warehouseRegistry'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const auth = require(path.join(SRC, 'middlewares/auth'));

let n = 0;
function row(pkg, than, { status = 'available', wh = 'Chinos' } = {}) {
  n += 1;
  return { rowIndex: n, packageNo: pkg, thanNo: than, design: '9006', shade: '3', yards: 30, status, warehouse: wh, arrivalBatch: 'Dec26' };
}
const bale = (pkg, count, opts) => Array.from({ length: count }, (_, i) => row(pkg, i + 1, opts));

const sent = [];
const bot = { sendMessage: async (to, text, opts) => { sent.push({ to: String(to), text, opts }); } };
let invReads = 0;
let inventory = [];
const origs = { inv: inventoryRepository.getAll, strict: settingsRepository.getAllStrict, lenient: settingsRepository.getAll, snap: auth._internals.snapshotAdmins };

function reset({ removed = ['Chinos'], rows } = {}) {
  sent.length = 0;
  invReads = 0;
  n = 0;
  removal._internals._told.clear();
  warehouseRegistry._force(new Set(removed));
  inventory = rows || [...bale('801', 5), ...bale('802', 5).map((r, i) => (i < 2 ? { ...r, status: 'sold' } : r))];
  inventoryRepository.getAll = async () => { invReads += 1; return inventory; };
}
adminNotice.bind(bot);
test.after(() => {
  inventoryRepository.getAll = origs.inv;
  settingsRepository.getAllStrict = origs.strict;
  settingsRepository.getAll = origs.lenient;
  auth._internals.snapshotAdmins = origs.snap;
  warehouseRegistry._force(null);
  adminNotice.bind(null);
});

const TEXT = [
  '⚠️ Goods are back at a removed warehouse: Chinos',
  'Why: a return was approved (R-4F72).',
  'Chinos now holds 1B + 3t on the shelf.',
  'Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.',
].join('\n');

test('a return into a removed store: one plain message to each ADMIN_IDS admin, the store\'s holding after it', async () => {
  reset();
  const out = await removal.tellGoodsBack({ key: '4f72aa', requestId: '4f72aa', action: 'return_bundle', stores: ['Chinos', 'chinos'] });
  assert.deepEqual(out, { told: 1 });
  assert.deepEqual(sent.map((s) => s.to).sort(), ['777', '888']);
  assert.equal(sent[0].text, TEXT);
  assert.equal(sent[0].opts, undefined, 'plain text: no parse mode');
});

test('the same key again sends nothing (once per request)', async () => {
  reset();
  await removal.tellGoodsBack({ key: 'R1', requestId: 'R1', action: 'return_than', stores: ['Chinos'] });
  sent.length = 0;
  assert.deepEqual(await removal.tellGoodsBack({ key: 'R1', requestId: 'R1', action: 'return_than', stores: ['Chinos'] }), { told: 0 });
  assert.equal(sent.length, 0);
});

test('a store that is not removed, or an empty mark: nothing sent and Inventory not read', async () => {
  reset();
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R2', action: 'return_than', stores: ['Lagos'] }), { told: 0 });
  reset({ removed: [] });
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R3', action: 'return_than', stores: ['Chinos'] }), { told: 0 });
  assert.equal(sent.length, 0);
  assert.equal(invReads, 0);
});

test('the mark is read STRICTLY: a failed Settings read sends nothing, says unread, and never throws', async () => {
  reset();
  warehouseRegistry._force(null);
  settingsRepository.getAll = async () => ({}); // a lenient read would say "nothing removed"
  settingsRepository.getAllStrict = async () => { throw new Error('quota'); };
  try {
    assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R4', action: 'return_than', stores: ['Chinos'] }), { told: 0, unread: true });
    assert.equal(sent.length, 0);
    assert.equal(invReads, 0);
    // The cell itself, read strictly: told.
    settingsRepository.getAllStrict = async () => ({ WAREHOUSES_REMOVED: 'Chinos' });
    assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R4', action: 'return_than', stores: ['Chinos'] }), { told: 1 });
  } finally {
    settingsRepository.getAllStrict = origs.strict;
    settingsRepository.getAll = origs.lenient;
  }
});

test('Inventory unreadable: the notice still goes, without the holding line', async () => {
  reset();
  inventoryRepository.getAll = async () => { throw new Error('quota'); };
  assert.deepEqual(await removal.tellGoodsBack({ requestId: '4f72aa', action: 'return_than', stores: ['Chinos'] }), { told: 1 });
  assert.equal(sent[0].text, TEXT.split('\n').filter((l) => !/now holds/.test(l)).join('\n'));
});

test('nothing live at the store any more: nothing sent', async () => {
  reset({ rows: bale('801', 5, { status: 'sold' }) });
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R5', action: 'return_than', stores: ['Chinos'] }), { told: 0 });
  assert.equal(sent.length, 0);
});

test('a restart\'s own rows: told only when one of THEM stayed live; never on an unreadable Inventory', async () => {
  reset();
  const restored = inventory.slice(0, 2);
  // They were sold afresh: other live rows at the store do not count.
  inventory = inventory.map((r) => (restored.some((x) => x.rowIndex === r.rowIndex) ? { ...r, status: 'sold' } : r));
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R6', action: 'sale_bundle', stores: ['Chinos'], rows: restored }), { told: 0 });
  inventory[0] = { ...inventory[0], status: 'available' };
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R6', action: 'sale_bundle', stores: ['Chinos'], rows: restored }), { told: 1 });
  assert.match(sent[0].text, /^Why: a half-done sale was restarted \(R-R6\)\.$/m);
  inventoryRepository.getAll = async () => { throw new Error('quota'); };
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R7', action: 'sale_bundle', stores: ['Chinos'], rows: restored }), { told: 0 });
});

test('two removed stores in one request: one message, two blocks', async () => {
  reset({ removed: ['Chinos', 'Zinc store'], rows: [row('1', 1), row('2', 1, { wh: 'Zinc store' })] });
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R8', action: 'revert_sale_bundle', stores: ['Chinos', 'Zinc store', 'Lagos'] }), { told: 2 });
  assert.equal(sent.length, 2, 'one message per admin');
  const blocks = sent[0].text.split('\n\n');
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^⚠️ Goods are back at a removed warehouse: Chinos\nWhy: a sale was reverted \(R-R8\)\./);
  assert.match(blocks[1], /^⚠️ Goods are back at a removed warehouse: Zinc store\n/);
});

test('transfers: the reject and each delivery of a receipt, named by the short transfer reference', async () => {
  reset();
  await removal.tellGoodsBack({ key: 'TR-20261220-002', requestId: 'TR-20261220-002', action: 'transfer_stock', stores: ['Chinos'] });
  assert.match(sent[0].text, /^Why: transfer 20Dec·02 was rejected and its bales went back\.$/m);
  sent.length = 0;
  await removal.tellGoodsBack({ key: 'TR-20261220-003#1', requestId: 'TR-20261220-003', action: 'transfer_receipt', stores: ['Chinos'] });
  await removal.tellGoodsBack({ key: 'TR-20261220-003#2', requestId: 'TR-20261220-003', action: 'transfer_receipt', stores: ['Chinos'] });
  await removal.tellGoodsBack({ key: 'TR-20261220-003#2', requestId: 'TR-20261220-003', action: 'transfer_receipt', stores: ['Chinos'] });
  assert.equal(sent.length, 4, 'two deliveries × two admins; the repeated delivery says nothing');
  assert.match(sent[0].text, /^Why: transfer 20Dec·03 was received there\.$/m);
});

test('every admin the bot knows is told: a Users-sheet admin as well, each once (the reach of adminNotice.tell)', async () => {
  reset();
  auth._internals.snapshotAdmins = () => ['999', '777'];
  try {
    await removal.tellGoodsBack({ requestId: 'R9', action: 'return_than', stores: ['Chinos'] });
    assert.deepEqual(sent.map((s) => s.to).sort(), ['777', '888', '999']);
  } finally { auth._internals.snapshotAdmins = origs.snap; }
});

test('never throws: a refused message, a throwing send, junk input', async () => {
  reset();
  const refusing = { sendMessage: async () => { throw new Error('Forbidden: bot was blocked'); } };
  adminNotice.bind(refusing);
  try {
    assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R10', action: 'return_than', stores: ['Chinos'] }), { told: 1 });
  } finally { adminNotice.bind(bot); }
  const origTell = adminNotice.tell;
  adminNotice.tell = async () => { throw new Error('boom'); };
  try {
    assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R11', action: 'return_than', stores: ['Chinos'] }), { told: 0 });
  } finally { adminNotice.tell = origTell; }
  assert.deepEqual(await removal.tellGoodsBack(), { told: 0 });
  assert.deepEqual(await removal.tellGoodsBack({ requestId: 'R12', stores: [null, '', '  '] }), { told: 0 });
});
