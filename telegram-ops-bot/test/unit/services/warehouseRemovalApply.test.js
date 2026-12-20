'use strict';

/**
 * WH-R1 — the approved remove_warehouse / restore_warehouse, driven through
 * the real executor (inventoryService.executeApprovedAction) on fake sheets.
 * Admins 777, 888, 999 (Railway ADMIN_IDS for the test); made-up names only.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');
const { createFakeBot } = require('../../helpers/fakeBot');

const fake = createFakeSheets({});
const failing = new Set();
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  // Yield first, so two approvals started together really interleave.
  await new Promise((r) => setImmediate(r));
  if (failing.has(name) && range !== 'A1:C1') throw new Error(`read refused (test): ${name}`);
  return realRead(name, range);
};
const restoreSheets = installFakeSheets(fake);

const config = require(path.join(SRC, 'config'));
const keepAdmins = config.access.adminIds;
config.access.adminIds = ['777', '888', '999'];

const removal = require(path.join(SRC, 'services/warehouseRemoval'));
const reg = require(path.join(SRC, 'services/warehouseRegistry'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const adminNotice = require(path.join(SRC, 'services/adminNotice'));

const audits = [];
const realAppend = auditLogRepository.append;
auditLogRepository.append = async (action, details, by) => { audits.push({ action, details, by }); };
const realUpdateStatus = approvalQueueRepository.updateStatus;
const realSet = settingsRepository.set;
let settingsWrites = 0;
let setThrows = false;
settingsRepository.set = async (...a) => { settingsWrites += 1; if (setThrows) throw new Error('write refused (test)'); return realSet(...a); };

let bot = createFakeBot();
test.after(() => {
  config.access.adminIds = keepAdmins;
  auditLogRepository.append = realAppend;
  approvalQueueRepository.updateStatus = realUpdateStatus;
  settingsRepository.set = realSet;
  adminNotice.bind(null);
  restoreSheets();
});

function seed({ removed = '', inventory = [], users = [] } = {}) {
  fake._store.set('Settings', [['key', 'value', 'updated_at'], ['WAREHOUSES_REMOVED', removed, '2026-12-01T00:00:00Z']]);
  for (const n of ['Inventory', 'CatalogStock', 'Departments', 'Customers', 'PendingUsers']) fake._store.set(n, [['h']]);
  fake._store.set('Inventory', [['h'], ...inventory]);
  fake._store.set('Users', [['h'], ...users]);
  fake._store.set('ApprovalQueue', [['h']]);
  settingsRepository.invalidateCache();
  failing.clear();
  audits.length = 0;
  settingsWrites = 0;
  setThrows = false;
  approvalQueueRepository.updateStatus = realUpdateStatus;
  bot = createFakeBot();
  adminNotice.bind(bot);
}
function queue(id, user, aj) {
  fake._store.get('ApprovalQueue').push([id, user, JSON.stringify(aj), '', 'pending', '2026-12-20T08:00:00Z', '', '']);
}
const rowOf = (id) => fake._store.get('ApprovalQueue').find((r) => r[0] === id);
const statusOf = (id) => rowOf(id)[4];
const ajOf = (id) => JSON.parse(rowOf(id)[2]);
const removedNow = async () => [...(await reg.removedSet('fresh'))].sort();
const told = () => bot.calls.filter((c) => c.method === 'sendMessage').map((c) => ({ to: String(c.args.chatId), text: c.args.text }));
const REMOVE = (name = 'Chinos') => ({ action: 'remove_warehouse', name, key: reg.key(name), reason: 'Added by mistake', reasonCode: 'mistake' });
const RESTORE = (name = 'Chinos') => ({ action: 'restore_warehouse', name, key: reg.key(name) });

// ── the pair ────────────────────────────────────────────────────────────

test('pairProblem: two different ADMIN_IDS admins, nothing else', () => {
  assert.match(removal.pairProblem('4242', '888', 'removal'), /the person who asked for this warehouse removal is not on the bot's own admin list/);
  assert.match(removal.pairProblem('777', '777', 'removal'), /a warehouse removal needs a second admin/);
  assert.match(removal.pairProblem('777', '5555', 'restore'), /a warehouse restore needs a second admin/);
  assert.equal(removal.pairProblem('777', '888', 'removal'), null);
});

// ── remove ──────────────────────────────────────────────────────────────

test('remove: mark written, approved, audited, stamped, third admin told', async () => {
  seed();
  // The request itself names Chinos and is pending: the guard leaves it out.
  queue('R-RM000001', '777', REMOVE());
  const res = await inventoryService.executeApprovedAction('R-RM000001', '888');
  assert.equal(res.ok, true, res.message);
  assert.match(res.note, /^🏭 Chinos is removed\./);
  assert.deepEqual(await removedNow(), ['chinos']);
  assert.equal(statusOf('R-RM000001'), 'approved');
  assert.ok(audits.some((a) => a.action === 'warehouse_removed' && a.details.key === 'chinos' && a.by === '888'));
  assert.equal(ajOf('R-RM000001').applied.by, '888');
  assert.equal(ajOf('R-RM000001').applied.markFound, undefined, 'this run wrote the mark itself');
  const msgs = told();
  assert.deepEqual(msgs.map((m) => m.to), ['999']);
  assert.match(msgs[0].text, /^➖ Warehouse Chinos removed · R-/);
  assert.match(msgs[0].text, /\nReason: Added by mistake\n/);
});

test('remove twice after a lost status write: the second run only closes, and tells', async () => {
  seed();
  queue('R-RM000002', '777', REMOVE());
  approvalQueueRepository.updateStatus = async () => { throw new Error('write refused (test)'); };
  await assert.rejects(() => inventoryService.executeApprovedAction('R-RM000002', '888'),
    (e) => e.message.includes(removal.AFTER_APPLY_HINT) && e.message.startsWith('Applied. Only the request could not be marked approved'));
  assert.deepEqual(await removedNow(), ['chinos']);
  assert.equal(statusOf('R-RM000002'), 'pending');
  approvalQueueRepository.updateStatus = realUpdateStatus;
  const writes = settingsWrites;
  const res = await inventoryService.executeApprovedAction('R-RM000002', '888');
  assert.equal(res.ok, true, res.message);
  assert.match(res.note, /^🏭 Chinos is removed\./);
  assert.equal(settingsWrites, writes, 'the mark is not written twice');
  assert.equal(statusOf('R-RM000002'), 'approved');
  assert.deepEqual(told().map((m) => m.to), ['999']);
});

test('remove when the mark is already there and no stamp: closed in the ordinary words, stamped, told, no mark write', async () => {
  seed({ removed: 'CHINOS' });
  queue('R-RM000003', '777', REMOVE());
  const res = await inventoryService.executeApprovedAction('R-RM000003', '888');
  assert.equal(res.ok, true, res.message);
  assert.match(res.note, /^🏭 Chinos is removed\./);
  assert.equal(settingsWrites, 0);
  assert.deepEqual(told().map((m) => m.to), ['999']);
  assert.equal(statusOf('R-RM000003'), 'approved');
  assert.equal(ajOf('R-RM000003').applied.by, '888');
  // The record says this run found the mark in place (it did not write it).
  assert.equal(ajOf('R-RM000003').applied.markFound, true);
  const line = audits.find((a) => a.action === 'warehouse_removed' && a.details.requestId === 'R-RM000003');
  assert.equal(line.details.markFound, true);
});

test('W1 (S1): mark written, status lost, the asker leaves ADMIN_IDS: a current admin closes it, then a restore goes through', async () => {
  for (const mode of ['remove', 'restore']) {
    seed(mode === 'remove' ? {} : { removed: 'Chinos' });
    queue('R-W1000001', '777', mode === 'remove' ? REMOVE() : RESTORE());
    approvalQueueRepository.updateStatus = async () => { throw new Error('write refused (test)'); };
    await assert.rejects(() => inventoryService.executeApprovedAction('R-W1000001', '888'));
    approvalQueueRepository.updateStatus = realUpdateStatus;
    assert.equal(statusOf('R-W1000001'), 'pending');
    config.access.adminIds = ['888', '999'];
    try {
      const res = await inventoryService.executeApprovedAction('R-W1000001', '999');
      assert.equal(res.ok, true, res.message);
      assert.equal(statusOf('R-W1000001'), 'approved');
      // The name is free again: the opposite request is raised and approved.
      queue('R-W1000002', '888', mode === 'remove' ? RESTORE() : REMOVE());
      const back = await inventoryService.executeApprovedAction('R-W1000002', '999');
      assert.equal(back.ok, true, back.message);
      assert.equal(statusOf('R-W1000002'), 'approved');
      assert.deepEqual(await removedNow(), mode === 'remove' ? [] : ['chinos']);
    } finally { config.access.adminIds = ['777', '888', '999']; }
  }
});

test('W2 (S2): the stamp and the status write both lost: run 2 closes in the ordinary words, stamps, tells once', async () => {
  const realUpd = approvalQueueRepository.updateActionJSON;
  for (const mode of ['remove', 'restore']) {
    seed(mode === 'remove' ? {} : { removed: 'Chinos' });
    queue('R-W2000001', '777', mode === 'remove' ? REMOVE() : RESTORE());
    approvalQueueRepository.updateActionJSON = async () => { throw new Error('stamp refused (test)'); };
    approvalQueueRepository.updateStatus = async () => { throw new Error('write refused (test)'); };
    try {
      await assert.rejects(() => inventoryService.executeApprovedAction('R-W2000001', '888'));
    } finally {
      approvalQueueRepository.updateActionJSON = realUpd;
      approvalQueueRepository.updateStatus = realUpdateStatus;
    }
    assert.equal(ajOf('R-W2000001').applied, undefined);
    assert.deepEqual(told(), [], 'nobody is told before the request is closed');
    const res = await inventoryService.executeApprovedAction('R-W2000001', '888');
    assert.equal(res.ok, true, res.message);
    assert.match(res.note, mode === 'remove' ? /^🏭 Chinos is removed\./ : /^🏭 Chinos is restored\./);
    assert.equal(statusOf('R-W2000001'), 'approved');
    assert.equal(ajOf('R-W2000001').applied.by, '888');
    const msgs = told();
    assert.equal(msgs.length, 1, 'the admins\' notice goes out exactly once');
    assert.equal(msgs[0].to, '999');
    assert.match(msgs[0].text, mode === 'remove' ? /^➖ Warehouse Chinos removed · R-/ : /^↩️ Warehouse Chinos restored · R-/);
  }
});

test('remove: a live row written after Send → refused "still in use", no mark, still pending', async () => {
  seed({ inventory: [['801', 'IND', '', '9006', '1', 1, 30, 'available', 'Chinos']] });
  queue('R-RM000004', '777', REMOVE());
  const res = await inventoryService.executeApprovedAction('R-RM000004', '888');
  assert.equal(res.ok, false);
  assert.equal(res.message, 'Nothing was changed: Chinos is still in use: 1B on the shelf. Reject this request, or approve it again once that is finished.');
  assert.deepEqual(await removedNow(), []);
  assert.equal(statusOf('R-RM000004'), 'pending');
  assert.equal(settingsWrites, 0);
});

test('a waiting restore of CHINOS blocks the remove; a waiting remove blocks the restore', async () => {
  seed();
  queue('R-RM000005', '777', REMOVE());
  queue('R-RS000005', '999', RESTORE('CHINOS'));
  const res = await inventoryService.executeApprovedAction('R-RM000005', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was changed: Chinos is still in use: 1 waiting request names it: R-/);
  assert.deepEqual(await removedNow(), []);

  seed({ removed: 'Chinos' });
  queue('R-RS000006', '777', RESTORE());
  queue('R-RM000006', '999', REMOVE('chinos'));
  const back = await inventoryService.executeApprovedAction('R-RS000006', '888');
  assert.equal(back.ok, false);
  assert.match(back.message, /^Nothing was changed: another request for Chinos is waiting \(R-/);
  assert.deepEqual(await removedNow(), ['chinos']);
});

test('remove: the Settings sheet cannot be read → refused, nothing written', async () => {
  seed();
  queue('R-RM000007', '777', REMOVE());
  failing.add('Settings');
  const res = await inventoryService.executeApprovedAction('R-RM000007', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was changed: the list of removed warehouses could not be read just now/);
  failing.clear();
  assert.deepEqual(await removedNow(), []);
  assert.equal(statusOf('R-RM000007'), 'pending');
});

test('remove: another guard sheet cannot be read → refused by name, nothing written', async () => {
  seed();
  queue('R-RM000008', '777', REMOVE());
  failing.add('Customers');
  const res = await inventoryService.executeApprovedAction('R-RM000008', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was changed: the .*Customers.* could not be read just now\. Tap ✅ Approve again in a minute\.$/);
  failing.clear();
  assert.deepEqual(await removedNow(), []);
});

test('an admin approving their own request, and a sheet-only admin, are refused', async () => {
  seed({ users: [['5555', 'Sheet Admin', 'admin', '', '', 'active', '', '', '']] });
  queue('R-RM000009', '777', REMOVE());
  const own = await inventoryService.executeApprovedAction('R-RM000009', '777');
  assert.equal(own.ok, false);
  assert.match(own.message, /needs a second admin from the bot's own admin list/);
  const sheet = await inventoryService.executeApprovedAction('R-RM000009', '5555');
  assert.equal(sheet.ok, false);
  assert.match(sheet.message, /needs a second admin from the bot's own admin list/);
  assert.deepEqual(await removedNow(), []);
  assert.equal(statusOf('R-RM000009'), 'pending');
});

test('a request whose name and key differ is refused', async () => {
  seed();
  queue('R-RM000010', '777', { ...REMOVE(), key: 'lagos' });
  const res = await inventoryService.executeApprovedAction('R-RM000010', '888');
  assert.equal(res.ok, false);
  assert.match(res.message, /the request was altered/);
  assert.deepEqual(await removedNow(), []);
});

// ── restore ─────────────────────────────────────────────────────────────

test('restore: the mark taken off (others kept), approved, audited, told; a second restore writes nothing', async () => {
  seed({ removed: 'Chinos, Store One' });
  queue('R-RS000011', '777', RESTORE('chinos'));
  const res = await inventoryService.executeApprovedAction('R-RS000011', '888');
  assert.equal(res.ok, true, res.message);
  assert.match(res.note, /^🏭 chinos is restored\./);
  assert.deepEqual(await removedNow(), ['store one']);
  assert.equal(statusOf('R-RS000011'), 'approved');
  assert.ok(audits.some((a) => a.action === 'warehouse_restored'));
  assert.deepEqual(told().map((m) => m.to), ['999']);
  assert.match(told()[0].text, /^↩️ Warehouse chinos restored · R-/);

  bot.calls.length = 0;
  const writes = settingsWrites;
  queue('R-RS000012', '999', RESTORE());
  const again = await inventoryService.executeApprovedAction('R-RS000012', '888');
  assert.equal(again.ok, true, again.message);
  assert.match(again.note, /^🏭 Chinos is restored\./);
  assert.equal(settingsWrites, writes, 'the mark is not written twice');
  assert.deepEqual(told().map((m) => m.to), ['777']);
});

// ── concurrency ─────────────────────────────────────────────────────────

test('remove and a receive_goods into Chinos approved together: never both written', async () => {
  seed();
  queue('R-RM000013', '777', REMOVE());
  queue('R-RCV00013', '4242', {
    action: 'receive_goods', warehouse: 'Chinos', design: '9006', shade: '1',
    bales: [{ packageNo: '901', yards: 30, thanNo: 1 }],
  });
  const [rm, rcv] = await Promise.all([
    inventoryService.executeApprovedAction('R-RM000013', '888'),
    inventoryService.executeApprovedAction('R-RCV00013', '888'),
  ]);
  const landed = fake._store.get('Inventory').slice(1).filter((r) => reg.key(r[8]) === 'chinos');
  const removed = (await removedNow()).includes('chinos');
  assert.ok(!(rm.ok && rcv.ok), 'both approvals went through');
  assert.ok(!(removed && landed.length), 'goods landed in a removed store');
  // The receipt is a waiting request that names Chinos, so the removal waits for it.
  assert.equal(rm.ok, false);
  assert.match(rm.message, /still in use/);
  assert.match(rm.message, /waiting request names it/);
  assert.equal(rcv.ok, true, rcv.message);
  assert.equal(landed.length, 1);
  assert.equal(landed[0][0], '901');
});

test('remove waits for the transfer-create, bulk_receive_goods and warehouse-removal locks, and writes only after', async () => {
  const mutex = require(path.join(SRC, 'utils/asyncMutex'));
  for (const lock of ['transfer-create', 'bulk_receive_goods', reg.ASSIGN_LOCK]) {
    seed();
    queue('R-RM000020', '777', REMOVE());
    let release;
    const held = mutex.runExclusive(lock, () => new Promise((r) => { release = r; }));
    await new Promise((r) => setImmediate(r));
    let settled = false;
    const run = inventoryService.executeApprovedAction('R-RM000020', '888').then((v) => { settled = true; return v; });
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
    assert.equal(settled, false, `the removal did not wait for ${lock}`);
    assert.deepEqual(await removedNow(), [], `the mark was written while ${lock} was held`);
    release();
    await held;
    const res = await run;
    assert.equal(res.ok, true, res.message);
    assert.deepEqual(await removedNow(), ['chinos']);
  }
});

test('W3: a direct assign written while the assign lock is held is seen by the guard: refused, nothing marked', async () => {
  seed();
  queue('R-RM000030', '777', REMOVE());
  let release;
  const held = reg.withAssignLock(() => new Promise((r) => { release = r; }));
  await new Promise((r) => setImmediate(r));
  const run = inventoryService.executeApprovedAction('R-RM000030', '888');
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  // A Manage Users Save, under the same lock: Chinos becomes someone's only store.
  fake._store.get('Users').push(['5', 'Emp Five', 'staff', '', '', 'active', '', '', 'Chinos']);
  release();
  await held;
  const res = await run;
  assert.equal(res.ok, false);
  assert.match(res.message, /^Nothing was changed: Chinos is still in use: Emp Five's only store is Chinos\./);
  assert.deepEqual(await removedNow(), []);
  assert.equal(statusOf('R-RM000030'), 'pending');
});

// ── a mark the Settings sheet did not take ──────────────────────────────

test('remove / restore: the Settings sheet did not take the mark → refused, pending, no audit, no notice', async () => {
  seed();
  queue('R-RM000021', '777', REMOVE());
  setThrows = true;
  const rm = await inventoryService.executeApprovedAction('R-RM000021', '888');
  assert.equal(rm.ok, false);
  assert.match(rm.message, /did not take the change/);
  assert.equal(statusOf('R-RM000021'), 'pending');
  assert.deepEqual(await removedNow(), []);
  assert.equal(audits.some((a) => a.action === 'warehouse_removed'), false);
  assert.deepEqual(told(), []);

  seed({ removed: 'Chinos' });
  queue('R-RS000021', '777', RESTORE());
  setThrows = true;
  const rs = await inventoryService.executeApprovedAction('R-RS000021', '888');
  assert.equal(rs.ok, false);
  assert.match(rs.message, /did not take the change/);
  assert.equal(statusOf('R-RS000021'), 'pending');
  assert.deepEqual(await removedNow(), ['chinos']);
  assert.equal(audits.some((a) => a.action === 'warehouse_restored'), false);
  assert.deepEqual(told(), []);
});

// ── reject ──────────────────────────────────────────────────────────────

test('reject: a waiting remove with nothing written is rejected', async () => {
  seed();
  queue('R-RM000022', '777', REMOVE());
  const res = await inventoryService.rejectApproval('R-RM000022', '888');
  assert.equal(res.ok, true, res.message);
  assert.equal(statusOf('R-RM000022'), 'rejected');
});

test('reject: once the mark is written (only the status write failed) the request cannot be rejected', async () => {
  seed();
  queue('R-RM000023', '777', REMOVE());
  approvalQueueRepository.updateStatus = async () => { throw new Error('write refused (test)'); };
  await assert.rejects(() => inventoryService.executeApprovedAction('R-RM000023', '888'));
  approvalQueueRepository.updateStatus = realUpdateStatus;
  const res = await inventoryService.rejectApproval('R-RM000023', '999');
  assert.equal(res.ok, false);
  assert.equal(res.message, 'This change is already written. Tap ✅ Approve to close it.');
  assert.equal(statusOf('R-RM000023'), 'pending');
  assert.deepEqual(await removedNow(), ['chinos']);
});

test('reject: the mark already in the end state with no applied stamp is refused too; an unreadable mark refuses', async () => {
  // A restore whose mark is gone (written, the stamp lost) is not rejectable; a remove with no mark is.
  seed();
  queue('R-RS000025', '777', RESTORE());
  const r1 = await inventoryService.rejectApproval('R-RS000025', '888');
  assert.equal(r1.ok, false);
  assert.equal(r1.message, 'This change is already written. Tap ✅ Approve to close it.');
  assert.equal(statusOf('R-RS000025'), 'pending');

  seed({ removed: 'Chinos' });
  queue('R-RM000026', '777', REMOVE());
  failing.add('Settings');
  const r2 = await inventoryService.rejectApproval('R-RM000026', '888');
  assert.equal(r2.ok, false);
  assert.match(r2.message, /could not be read just now/);
  failing.clear();
  settingsRepository.invalidateCache();
  const r3 = await inventoryService.rejectApproval('R-RM000026', '888');
  assert.equal(r3.ok, false, 'the mark already reads removed');
  assert.equal(statusOf('R-RM000026'), 'pending');
});

test('rejectable: a stamped request is judged on the mark as it reads NOW, never on the stamp', async () => {
  const stamped = (aj) => ({ ...aj, applied: { at: '2026-12-20T09:00:00Z', by: '888' } });
  const WRITTEN = { ok: false, message: 'This change is already written. Tap ✅ Approve to close it.' };
  // Still in the end state: written.
  seed({ removed: 'Chinos' });
  assert.deepEqual(await removal.rejectable({ aj: stamped(REMOVE()) }), WRITTEN);
  seed();
  assert.deepEqual(await removal.rejectable({ aj: stamped(RESTORE()) }), WRITTEN);
  // Reversed by hand since: not written any more.
  seed();
  assert.deepEqual(await removal.rejectable({ aj: stamped(REMOVE()) }), { ok: true });
  seed({ removed: 'Chinos' });
  assert.deepEqual(await removal.rejectable({ aj: stamped(RESTORE()) }), { ok: true });
  // Unreadable: not known, so not rejected, stamp or no stamp.
  failing.add('Settings');
  const res = await removal.rejectable({ aj: stamped(REMOVE()) });
  failing.clear();
  settingsRepository.invalidateCache();
  assert.equal(res.ok, false);
  assert.match(res.message, /could not be read just now/);
  seed();
  assert.deepEqual(await removal.rejectable({ aj: REMOVE() }), { ok: true });
});

test('a request altered by hand (its name and key differ) can always be rejected: Approve refuses it and says "Reject it"', async () => {
  // The mark in the request's end state would otherwise refuse the reject too:
  // a request that can be neither approved nor rejected, blocking the name.
  for (const mode of ['remove', 'restore']) {
    const aj = { ...(mode === 'remove' ? REMOVE() : RESTORE()), key: 'lagos' };
    seed(mode === 'remove' ? { removed: 'Chinos' } : {});
    assert.deepEqual(await removal.rejectable({ aj }), { ok: true });
    queue('R-AL000001', '777', aj);
    const app = await inventoryService.executeApprovedAction('R-AL000001', '888');
    assert.equal(app.ok, false);
    assert.match(app.message, /the request was altered \(its name and key differ\)\. Reject it\./);
    assert.equal(statusOf('R-AL000001'), 'pending');
    const rej = await inventoryService.rejectApproval('R-AL000001', '888');
    assert.equal(rej.ok, true, rej.message);
    assert.equal(statusOf('R-AL000001'), 'rejected');
    assert.deepEqual(await removedNow(), mode === 'remove' ? ['chinos'] : [], 'the mark is not touched by the reject');
  }
  // The same request with its own key is NOT rejectable while its change is in force.
  seed({ removed: 'Chinos' });
  assert.equal((await removal.rejectable({ aj: REMOVE() })).ok, false);
  // Nor is one that stores no key at all (an old or hand-made row): no key is not an altered key.
  const { key: _k, ...keyless } = REMOVE();
  assert.equal((await removal.rejectable({ aj: keyless })).ok, false);
  assert.equal((await removal.rejectable({ aj: { ...REMOVE(), key: '' } })).ok, false);
});

test('a stamped request whose mark was reversed by hand, its asker gone from ADMIN_IDS: Approve is refused and Reject closes it', async () => {
  for (const mode of ['remove', 'restore']) {
    seed(mode === 'remove' ? {} : { removed: 'Chinos' });
    queue('R-HX000001', '777', mode === 'remove' ? REMOVE() : RESTORE());
    approvalQueueRepository.updateStatus = async () => { throw new Error('write refused (test)'); };
    await assert.rejects(() => inventoryService.executeApprovedAction('R-HX000001', '888'));
    approvalQueueRepository.updateStatus = realUpdateStatus;
    assert.equal(statusOf('R-HX000001'), 'pending');
    assert.ok(ajOf('R-HX000001').applied, 'run 1 wrote the mark and its stamp');
    // The cell is put back by hand, and the asker leaves the admin list.
    fake._store.set('Settings', [['key', 'value', 'updated_at'], ['WAREHOUSES_REMOVED', mode === 'remove' ? '' : 'Chinos', '2026-12-20T10:00:00Z']]);
    settingsRepository.invalidateCache();
    config.access.adminIds = ['888', '999'];
    try {
      const again = await inventoryService.executeApprovedAction('R-HX000001', '999');
      assert.equal(again.ok, false, 'the pair no longer holds, and the mark is not in the end state');
      assert.equal(statusOf('R-HX000001'), 'pending');
      const rej = await inventoryService.rejectApproval('R-HX000001', '999');
      assert.equal(rej.ok, true, rej.message);
      assert.equal(statusOf('R-HX000001'), 'rejected');
      assert.deepEqual(await removedNow(), mode === 'remove' ? [] : ['chinos'], 'the hand edit stands');
      // The name is free again for a new request.
      queue('R-HX000002', '888', mode === 'remove' ? REMOVE() : RESTORE());
      const next = await inventoryService.executeApprovedAction('R-HX000002', '999');
      assert.equal(next.ok, true, next.message);
    } finally { config.access.adminIds = ['777', '888', '999']; }
  }
});
