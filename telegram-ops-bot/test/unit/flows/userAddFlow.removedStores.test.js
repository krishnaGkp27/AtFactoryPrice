'use strict';

/**
 * WH-R1 — ➕ Add Employee never gives a new person a removed warehouse:
 * not offered (branch list or full list), dropped from a draft that ticked it
 * before the removal, a stale chip ticks nothing, and Submit checks the draft
 * again on a strict read. Nothing removed = the steps of before.
 *
 * Drives the real userAddFlow.handleCallback on the strict bot with stubbed
 * readers. Every name is made up.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../../helpers/fakeBot');
const telegramMarkdown = require('../../helpers/telegramMarkdown');
const sessionStore = require('../../../src/utils/sessionStore');
const branchService = require('../../../src/services/branchService');
const warehouseFlow = require('../../../src/flows/warehouseFlow');
const approvalGate = require('../../../src/services/approvalGate');
const settingsRepository = require('../../../src/repositories/settingsRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');
const reg = require('../../../src/services/warehouseRegistry');
const userAddFlow = require('../../../src/flows/userAddFlow');

const UID = '900901';
let branchMap = {};
branchService.getBranchWarehouses = async (b) => [...(branchMap[b] || [])];
warehouseFlow.listMergedWarehouses = async () => ({ raw: ['Shed_well', 'Northyard', 'Testhouse'] });
const raised = [];
approvalGate.raise = async (args) => { raised.push(args); return { created: true, requestId: args.requestId }; };
auditLogRepository.append = async () => {};

function seed(step, data) {
  sessionStore.set(UID, {
    type: 'user_add_flow', step, flowMessageId: 555,
    data: Object.assign({ telegram_id: '12345678', name: 'New Person', department: 'Sales',
      branch: '', warehouses: [], role: 'employee', prefillSource: null }, data || {}),
    startedAt: new Date().toISOString(), ttlMs: 30 * 60 * 1000,
  });
}
const query = (data) => ({ id: 'cb', from: { id: UID }, data, message: { chat: { id: UID }, message_id: 555 } });
function chips(bot) {
  const r = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
  const kb = (r && r.args.opts && r.args.opts.reply_markup && r.args.opts.reply_markup.inline_keyboard) || [];
  return kb.flat().filter((b) => b.callback_data.startsWith('usr:wh:')).map((b) => b.text);
}
const lastText = (bot) => (bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop() || { args: {} }).args.text;
const drive = async (data) => { const bot = telegramMarkdown.strict(createFakeBot()); await userAddFlow.handleCallback(bot, query(data)); return bot; };

test.afterEach(() => { reg._force(null); branchMap = {}; raised.length = 0; });

test('blank mark: the branch list and its pre-ticks are what they were', async () => {
  reg._force(new Set());
  branchMap = { Kano: ['Shed_well', 'Northyard'] };
  seed('department', { branch: 'Kano' });
  const bot = await drive('usr:back:role');
  assert.deepEqual(chips(bot), ['✅ Shed_well', '✅ Northyard']);
  assert.deepEqual(sessionStore.get(UID).data.warehouses, ['Shed_well', 'Northyard']);
});

test('a branch mapping with a removed store offers and pre-ticks the live one only', async () => {
  reg._force(new Set(['SHED_WELL']));
  branchMap = { Kano: ['Shed_well', 'Northyard'] };
  seed('department', { branch: 'Kano' });
  const bot = await drive('usr:back:role');
  assert.deepEqual(chips(bot), ['✅ Northyard']);
  assert.deepEqual(sessionStore.get(UID).data.warehouses, ['Northyard']);
});

test('a branch whose only mapped store is removed falls back to the full live list, nothing ticked', async () => {
  reg._force(new Set(['Shed_well']));
  branchMap = { Kano: ['Shed_well'] };
  seed('department', { branch: 'Kano' });
  const bot = await drive('usr:back:role');
  assert.deepEqual(chips(bot), ['⬜ Northyard', '⬜ Testhouse']);
  assert.deepEqual(sessionStore.get(UID).data.warehouses, []);
});

test('a draft that ticked a store before its removal loses it on the next draw', async () => {
  reg._force(new Set(['Shed_well']));
  seed('department', { whInit: true, warehouses: ['Shed_well', 'Testhouse'] });
  const bot = await drive('usr:back:role');
  assert.deepEqual(chips(bot), ['⬜ Northyard', '✅ Testhouse']);
  assert.deepEqual(sessionStore.get(UID).data.warehouses, ['Testhouse']);
});

test('a stale chip of a removed store ticks nothing', async () => {
  reg._force(new Set(['Shed_well']));
  seed('warehouses', { whInit: true, warehouses: [] });
  await drive(`usr:wh:${encodeURIComponent('Shed_well')}`);
  assert.deepEqual(sessionStore.get(UID).data.warehouses, []);
  reg._force(new Set());
  await drive(`usr:wh:${encodeURIComponent('Shed_well')}`);
  assert.deepEqual(sessionStore.get(UID).data.warehouses, ['Shed_well'], 'blank mark: the tap ticks as before');
});

test('Submit with a removed store in the draft sends nothing', async () => {
  reg._force(new Set(['shed_well']));
  seed('confirm', { warehouses: ['Testhouse', 'Shed_well'] });
  const bot = await drive('usr:submit');
  assert.equal(raised.length, 0);
  assert.match(lastText(bot), /Shed\\_well was removed as a warehouse\. Untick it and submit again\./);
});

test('Submit with a store and an unreadable mark sends nothing; with no store it reads nothing', async () => {
  const realStrict = settingsRepository.getAllStrict;
  settingsRepository.getAllStrict = async () => { throw new Error('quota'); };
  try {
    seed('confirm', { warehouses: ['Testhouse'] });
    const bot = await drive('usr:submit');
    assert.equal(raised.length, 0);
    assert.match(lastText(bot), /The warehouse list could not be checked just now\. Nothing was sent\. Tap ✅ Submit again\./);
    // The note sits above the confirm card itself, so ✅ Submit is one tap away.
    assert.match(lastText(bot), /Add Employee — Confirm/);
    const last = bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
    assert.ok(last.args.opts.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'usr:submit'), 'the Submit button is on the card');
    seed('confirm', { warehouses: [] });
    await drive('usr:submit');
    assert.equal(raised.length, 1, 'no store named: no read, raised as before');
  } finally { settingsRepository.getAllStrict = realStrict; }
});

test('Submit with live stores raises the request it raised before', async () => {
  reg._force(new Set(['Shed_well']));
  seed('confirm', { warehouses: ['Testhouse'] });
  await drive('usr:submit');
  assert.equal(raised.length, 1);
  assert.deepEqual(raised[0].actionJSON.warehouses, ['Testhouse']);
});
