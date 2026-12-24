'use strict';

/**
 * WH-ADD2 (owner, 20-Dec-2026: "Add Warehouse moves to two admins as well").
 *
 * Pinned through the REAL controller, warehouse flow and approval handler:
 *   - an employee's Add Warehouse request needs two DIFFERENT admins: the
 *     first tap records "1 of 2" and writes nothing, the second writes the
 *     name into WAREHOUSE_LIST;
 *   - an admin's own request needs one OTHER admin, who approves at once;
 *   - the flow's cards say who approves ("two admins" / "one other admin"),
 *     the same count the deciding DUAL-1 gate asks.
 */

process.env.ADMIN_IDS = '777,778';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { strict } = require('../helpers/telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const fake = createFakeSheets({});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const warehouseFlow = require(path.join(SRC, 'flows/warehouseFlow'));
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));

const ADMIN_A = '777';
const ADMIN_B = '778';
const EMPLOYEE = '4242';

let rows = {};
approvalQueueRepository.getByRequestId = async (id) => (rows[id] ? JSON.parse(JSON.stringify(rows[id])) : null);
approvalQueueRepository.getAllPending = async () => Object.values(rows)
  .filter((r) => r.status === 'pending').map((r) => JSON.parse(JSON.stringify(r)));
approvalQueueRepository.updateStatus = async (id, status) => { if (rows[id]) rows[id].status = status; return true; };
approvalQueueRepository.updateActionJSON = async (id, patch) => {
  if (rows[id]) rows[id].actionJSON = { ...rows[id].actionJSON, ...patch };
  return true;
};
approvalQueueRepository.append = async (row) => {
  rows[row.requestId] = { createdAt: new Date().toISOString(), status: 'pending', ...JSON.parse(JSON.stringify(row)) };
  return row;
};
auditLogRepository.append = async () => {};

function reset() {
  rows = {};
  fake._store.set('Settings', [
    ['key', 'value', 'updated_at'],
    ['WAREHOUSE_LIST', 'Depot One', '2026-12-01T00:00:00Z'],
  ]);
  settingsRepository.invalidateCache();
  [ADMIN_A, ADMIN_B, EMPLOYEE].forEach((id) => sessionStore.clear(id));
}

function warehouseList() {
  const r = (fake._store.get('Settings') || []).find((x) => x[0] === 'WAREHOUSE_LIST');
  return r ? String(r[1]).replace(/^'/, '') : undefined;
}

const cb = (data, uid) => ({
  data, id: `q-${data}-${uid}-${Math.random()}`, from: { id: uid },
  message: { message_id: 9, chat: { id: uid } },
});
const msg = (text, uid) => ({ from: { id: uid }, chat: { id: uid }, text, message_id: 50 });
const texts = (bot, chatId) => bot.calls
  .filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText')
  .filter((c) => String(c.method === 'sendMessage' ? c.args.chatId : ((c.args.opts && c.args.opts.chat_id) || '')) === String(chatId))
  .map((c) => String(c.args.text || ''));

/** The requester opens the flow, types the name and taps Submit. */
async function raise(bot, uid, name) {
  await warehouseFlow.start(bot, uid, uid, null);
  await controller.handleMessage(bot, msg(name, uid));
  await controller.handleCallbackQuery(bot, cb('wh:submit', uid));
  const ids = Object.keys(rows);
  assert.equal(ids.length, 1, 'one request raised');
  return ids[0];
}

test("an employee's Add Warehouse needs two admins", async () => {
  reset();
  const bot = strict(createFakeBot());
  const id = await raise(bot, EMPLOYEE, 'Testwh');
  assert.equal(rows[id].actionJSON.action, 'add_warehouse');

  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
  assert.equal(rows[id].status, 'pending', 'one signature does not approve it');
  assert.deepEqual(rows[id].actionJSON.approvals, [ADMIN_A]);
  assert.equal(warehouseList(), 'Depot One', 'nothing written after one signature');

  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_B));
  assert.equal(rows[id].status, 'approved');
  assert.ok(warehouseList().split(',').includes('Testwh'), 'the second signature writes the name');
});

test("an admin's own Add Warehouse needs one other admin", async () => {
  reset();
  const bot = strict(createFakeBot());
  const id = await raise(bot, ADMIN_A, 'Testwh');
  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
  assert.equal(rows[id].status, 'pending', 'the requester admin cannot approve their own');
  assert.equal(warehouseList(), 'Depot One');
  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_B));
  assert.equal(rows[id].status, 'approved', 'one other admin approves at once');
  assert.ok(warehouseList().split(',').includes('Testwh'));
});

test('the cards say who approves, as the gate counts it', async () => {
  reset();
  const emp = strict(createFakeBot());
  await raise(emp, EMPLOYEE, 'Testwh');
  const e = texts(emp, EMPLOYEE).join('\n---\n');
  assert.match(e, /Will be queued for approval by two admins\./);
  assert.match(e, /On submit: queued for approval by two admins\. Once approved/);
  assert.match(e, /• Approver: two admins/);
  assert.doesNotMatch(e, /2nd-admin|2nd admin/);

  reset();
  const adm = strict(createFakeBot());
  await raise(adm, ADMIN_A, 'Testwh');
  const a = texts(adm, ADMIN_A).join('\n---\n');
  assert.match(a, /Will be queued for approval by one other admin \(you cannot approve your own\)\./);
  assert.match(a, /• Approver: one other admin \(you cannot approve your own\)/);
  assert.doesNotMatch(a, /two admins/);
});

/** All alerts (show_alert) and toasts answered to one person's taps. */
const answersTo = (bot) => bot.calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => JSON.stringify(c.args));

test("an employee reaches Add Warehouse through 📥 Receive Goods → ➕ New warehouse, and it needs two admins", async () => {
  reset();
  fake._store.set('Users', [['telegram_id', 'name', 'role', 'department', 'status'], [EMPLOYEE, 'Emp', 'employee', 'Stores', 'active']]);
  const bot = strict(createFakeBot());
  await controller.handleCallbackQuery(bot, cb('act:receive_goods', EMPLOYEE));
  await controller.handleCallbackQuery(bot, cb('gr:wh_new', EMPLOYEE));
  await controller.handleMessage(bot, msg('Annex', EMPLOYEE));
  await controller.handleCallbackQuery(bot, cb('wh:submit', EMPLOYEE));
  const ids = Object.keys(rows);
  assert.equal(ids.length, 1, 'ONE request raised');
  const id = ids[0];
  assert.equal(rows[id].actionJSON.action, 'add_warehouse');
  assert.equal(String(rows[id].user || rows[id].userId), EMPLOYEE, 'raised by the employee');
  assert.match(texts(bot, EMPLOYEE).join('\n'), /• Approver: two admins/);

  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
  assert.equal(rows[id].status, 'pending', 'one signature leaves it waiting');
  assert.equal(warehouseList(), 'Depot One', 'nothing written after one signature');

  const before = answersTo(bot).length;
  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
  assert.equal(rows[id].status, 'pending', 'the same admin again is refused');
  assert.equal(warehouseList(), 'Depot One');
  assert.deepEqual(rows[id].actionJSON.approvals, [ADMIN_A]);
  assert.match(answersTo(bot).slice(before).join('\n'), /already gave the first approval/i);

  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_B));
  assert.equal(rows[id].status, 'approved');
  assert.equal(warehouseList(), 'Depot One,Annex', 'the second admin adds the name');
  assert.equal(Object.keys(rows).length, 1);
});
