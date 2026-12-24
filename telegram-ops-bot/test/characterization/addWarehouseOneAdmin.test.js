'use strict';

/**
 * WH-ADD2 / R5 — the card's words come from the gate's own count. With ONE
 * Railway admin the DUAL-1 gate degrades to one approval, and the card must
 * say "one admin"; with that admin plus a sheet-role admin the gate asks two,
 * and the card must say "two admins". Either way, card and gate agree.
 */

process.env.ADMIN_IDS = '777';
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
  [ADMIN_A, EMPLOYEE].forEach((id) => sessionStore.clear(id));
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


const auth = require(path.join(SRC, 'middlewares/auth'));

test('one Railway admin: the card says one admin, and one approval approves', async () => {
  reset();
  const bot = strict(createFakeBot());
  const id = await raise(bot, EMPLOYEE, 'Testwh');
  const e = texts(bot, EMPLOYEE).join('\n---\n');
  assert.match(e, /Will be queued for approval by one admin\./);
  assert.match(e, /• Approver: one admin\n/);
  assert.doesNotMatch(e, /two admins/);
  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
  assert.equal(rows[id].status, 'approved', 'the gate asks one, as the card said');
  assert.ok(warehouseList().split(',').includes('Testwh'));
});

test('one Railway admin plus a sheet-role admin: the card says two admins, as the gate asks', async () => {
  reset();
  const orig = auth._internals.snapshotAdmins;
  auth._internals.snapshotAdmins = () => ['779'];
  try {
    const bot = strict(createFakeBot());
    const id = await raise(bot, EMPLOYEE, 'Testwh');
    const e = texts(bot, EMPLOYEE).join('\n---\n');
    assert.match(e, /Will be queued for approval by two admins\./);
    assert.match(e, /• Approver: two admins/);
    await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
    assert.equal(rows[id].status, 'pending', 'the gate asks two, as the card said');
    assert.equal(warehouseList(), 'Depot One');
  } finally {
    auth._internals.snapshotAdmins = orig;
  }
});

test('the only admin: the cards name them as the approver, and their own Approve adds the warehouse', async () => {
  reset();
  const bot = strict(createFakeBot());
  const id = await raise(bot, ADMIN_A, 'Testwh');
  const a = texts(bot, ADMIN_A).join('\n---\n');
  assert.match(a, /Will be queued for approval by you \(the only admin\)\./);
  assert.match(a, /queued for approval by you \(the only admin\)\. Once approved/);
  assert.match(a, /• Approver: you \(the only admin\)\n/);
  assert.doesNotMatch(a, /you cannot approve your own/);
  await controller.handleCallbackQuery(bot, cb(`approve:${id}`, ADMIN_A));
  assert.equal(rows[id].status, 'approved', 'the gate lets the only admin approve their own');
  assert.ok(warehouseList().split(',').includes('Testwh'));
});

test('an admin with a sheet-role admin beside them: still "one other admin (you cannot approve your own)"', async () => {
  reset();
  const orig = auth._internals.snapshotAdmins;
  auth._internals.snapshotAdmins = () => ['779'];
  try {
    const bot = strict(createFakeBot());
    await raise(bot, ADMIN_A, 'Testwh');
    const a = texts(bot, ADMIN_A).join('\n---\n');
    assert.match(a, /• Approver: one other admin \(you cannot approve your own\)\n/);
    assert.doesNotMatch(a, /the only admin/);
  } finally {
    auth._internals.snapshotAdmins = orig;
  }
});
