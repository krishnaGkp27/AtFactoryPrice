'use strict';

/**
 * WH-R1 — a remove_warehouse approval and a transfer raised TO the same store,
 * started together: exactly one of them goes through, and both settle. The
 * removal checks for open transfers and writes its mark inside the
 * transfer-create lock; the transfer checks the mark inside the same lock.
 * Real executor and real transferService on fake sheets; made-up names only.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { createFakeBot } = require('../../helpers/fakeBot');

const fake = createFakeSheets({});
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  // Yield first, so the two calls really interleave.
  await new Promise((r) => setImmediate(r));
  return realRead(name, range);
};
const restoreSheets = installFakeSheets(fake);

const config = require(path.join(SRC, 'config'));
const keepAdmins = config.access.adminIds;
config.access.adminIds = ['777', '888', '999'];

const reg = require(path.join(SRC, 'services/warehouseRegistry'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const transferService = require(path.join(SRC, 'services/transferService'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));

const realAppend = auditLogRepository.append;
auditLogRepository.append = async () => {};
adminNotice.bind(createFakeBot());
test.after(() => {
  config.access.adminIds = keepAdmins;
  auditLogRepository.append = realAppend;
  adminNotice.bind(null);
  restoreSheets();
});

let n = 0;
function seed() {
  fake._store.set('Settings', [['key', 'value', 'updated_at'], ['WAREHOUSES_REMOVED', '', '2026-12-01T00:00:00Z']]);
  for (const s of ['Inventory', 'CatalogStock', 'Departments', 'Customers', 'PendingUsers', 'Users']) fake._store.set(s, [['h']]);
  fake._store.set('ApprovalQueue', [['h']]);
  settingsRepository.invalidateCache();
  n += 1;
  const id = `R-RACE${String(n).padStart(4, '0')}`;
  fake._store.get('ApprovalQueue').push([id, '777', JSON.stringify({
    action: 'remove_warehouse', name: 'Chinos', key: reg.key('Chinos'), reason: 'Added by mistake', reasonCode: 'mistake',
  }), '', 'pending', '2026-12-20T08:00:00Z', '', '']);
  return id;
}
const transfersTo = () => fake._store.get('ApprovalQueue').slice(1)
  .filter((r) => { try { return JSON.parse(r[2]).action === 'transfer_stock'; } catch (_) { return false; } });

const tick = () => new Promise((r) => setImmediate(r));

/** `first` is started, then `second` after `delay` turns of the event loop. */
async function race(first, delay = 0) {
  const id = seed();
  const run = {
    remove: () => inventoryService.executeApprovedAction(id, '888'),
    transfer: () => transferService.createTransferRequest({
      from: 'Testhouse', to: 'Chinos', lines: [{ design: '9006', shade: '3', qty: 1 }],
      requestedBy: '777', dispatcher: '4242', receiver: '4343',
    }),
  };
  const second = first === 'remove' ? 'transfer' : 'remove';
  const p1 = run[first]();
  for (let i = 0; i < delay; i += 1) await tick();
  const p2 = run[second]();
  const [a, b] = await Promise.all([p1, p2]);
  const out = { [first]: a, [second]: b };
  const removed = (await reg.removedSet('fresh')).has('chinos');
  const raised = transfersTo().length;
  return { out, removed, raised };
}

for (const first of ['remove', 'transfer']) {
  test(`remove and a transfer to the same store started together (${first} first): exactly one succeeds, both settle`, async () => {
    const won = { remove: 0, transfer: 0 };
    for (let i = 0; i < 40; i += 1) {
      const { out, removed, raised } = await race(first, i);
      const removeOk = out.remove.ok === true;
      const transferOk = !!(out.transfer && out.transfer.requestId);
      assert.equal(removeOk + transferOk, 1, `round ${i}: remove ${JSON.stringify(out.remove)} · transfer ${JSON.stringify(out.transfer)}`);
      assert.equal(removed, removeOk, 'the mark exists exactly when the removal went through');
      assert.equal(raised, transferOk ? 1 : 0, 'a transfer row exists exactly when the transfer went through');
      if (!removeOk) assert.match(out.remove.message, /still in use/);
      if (!transferOk) assert.deepEqual(out.transfer, { destinationRemoved: 'Chinos' });
      won[removeOk ? 'remove' : 'transfer'] += 1;
    }
    // Started first, the transfer takes the lock at once; started first, the
    // removal does its reads before the lock, so the staggered transfer
    // reaches the lock before it in some rounds and after it in others.
    if (first === 'remove') assert.ok(won.remove > 0 && won.transfer > 0, JSON.stringify(won));
    else assert.equal(won.transfer, 40, JSON.stringify(won));
  });
}

test('without the creation check the race lets both through (the check is what holds it)', async () => {
  // Same race, the mark read at creation taken out: a removal that wins the
  // lock is followed by a transfer raised to the removed store.
  const keep = reg.removedSet;
  reg.removedSet = async (mode) => (mode === 'lenient' ? new Set() : keep(mode));
  let both = 0;
  try {
    for (let i = 0; i < 40; i += 1) {
      const { out } = await race('remove', i);
      if (out.remove.ok === true && out.transfer && out.transfer.requestId) both += 1;
    }
  } finally { reg.removedSet = keep; }
  assert.ok(both > 0, 'with no creation check both went through at least once');
});
