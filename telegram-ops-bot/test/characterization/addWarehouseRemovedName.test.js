'use strict';

/**
 * WH-R1 — ➕ Add Warehouse for a REMOVED name answers that it was removed and
 * points to ↩️ Restore; it never queues a new warehouse. Through the REAL
 * controller, warehouse flow and approval handler, on fake sheets.
 * Admins 777 Krishna, 888 Musa; employee 4242 Abdul. Made-up names only.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { strict } = require('../helpers/telegramMarkdown');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const fake = createFakeSheets({});
const failing = new Set();
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  if (failing.has(name)) throw new Error(`read refused (test): ${name}`);
  return realRead(name, range);
};
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();

const logger = require(path.join(SRC, 'utils/logger'));
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const warehouseFlow = require(path.join(SRC, 'flows/warehouseFlow'));

const KRISHNA = '777';
const MUSA = '888';
const ABDUL = '4242';
const AQ_H = ['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt', 'approver'];

function seed({ removed = 'Lagos', queue = [] } = {}) {
  fake._store.set('Settings', [['key', 'value', 'updated_at'],
    ['WAREHOUSE_LIST', 'Kano office', '2026-12-01T00:00:00Z'],
    ['WAREHOUSES_REMOVED', removed, '2026-12-01T00:00:00Z']]);
  fake._store.set('Inventory', [['h']]);
  fake._store.set('ApprovalQueue', [AQ_H, ...queue]);
  fake._store.set('AuditLog', [['h']]);
  failing.clear();
  settingsRepository.invalidateCache();
  [KRISHNA, MUSA, ABDUL].forEach((id) => sessionStore.clear(id));
}

const bot0 = () => strict(createFakeBot());
const msg = (text, uid) => ({ from: { id: uid }, chat: { id: uid }, text, message_id: 50 });
const cb = (data, uid) => ({ data, id: `q-${Math.random()}`, from: { id: uid }, message: { message_id: 9, chat: { id: uid } } });
const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
const rowsOf = (c) => kbOf(c).map((r) => r.map((b) => `${b.text} <${b.callback_data}>`).join(' | '));
const lastScreen = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const queued = () => fake._store.get('ApprovalQueue').slice(1);

async function typeName(bot, uid, name) {
  await warehouseFlow.start(bot, uid, uid, null);
  await controller.handleMessage(bot, msg(name, uid));
  return lastScreen(bot);
}

test('an admin typing a removed name is told it was removed and offered ↩️ Restore; nothing is queued', async () => {
  seed();
  const bot = bot0();
  const s = await typeName(bot, KRISHNA, 'Lagos');
  assert.equal(s.args.text, '🏭 *Add Warehouse*\n\n⚠️ *Lagos* was removed.\nTo bring it back, use ↩️ Restore: two admins approve it.');
  assert.deepEqual(rowsOf(s).slice(0, 2), ['↩️ Restore a removed warehouse <whr:rs>', '🔄 Try again <wh:retry>']);
  assert.equal(queued().length, 0);
  // the Restore button opens the door's restore list
  await controller.handleCallbackQuery(bot, cb('whr:rs', KRISHNA));
  assert.match(lastScreen(bot).args.text, /^↩️ Restore a removed warehouse\n/);
});

test('an employee is told an admin can restore it, with no Restore button', async () => {
  seed();
  const bot = bot0();
  const s = await typeName(bot, ABDUL, 'Lagos');
  assert.equal(s.args.text, '🏭 *Add Warehouse*\n\n⚠️ *Lagos* was removed.\nAn admin can bring it back with ↩️ Restore in 🏭 Warehouses.');
  assert.doesNotMatch(rowsOf(s).join('\n'), /whr:/);
  assert.equal(queued().length, 0);
});

test('the name is compared by key: LAGOS typed for a removed Lagos', async () => {
  seed({ removed: 'lagos ' });
  const bot = bot0();
  const s = await typeName(bot, ABDUL, 'LAGOS');
  assert.match(s.args.text, /was removed\./);
  assert.equal(queued().length, 0);
});

test('a failed Settings read sends nothing and offers Try again', async () => {
  seed();
  const bot = bot0();
  await warehouseFlow.start(bot, KRISHNA, KRISHNA, null);
  failing.add('Settings');
  settingsRepository.invalidateCache();
  await controller.handleMessage(bot, msg('Abuja', KRISHNA));
  const s = lastScreen(bot);
  assert.equal(s.args.text, '🏭 *Add Warehouse*\n\n⚠️ Could not check the removed warehouses just now. Nothing was sent. Tap 🔄 Try again in a minute.');
  assert.equal(rowsOf(s)[0], '🔄 Try again <wh:retry>');
  assert.equal(queued().length, 0);
});

test('a name removed while the confirm card was open: ✅ Submit is refused, nothing queued', async () => {
  seed({ removed: '' });
  const bot = bot0();
  const s = await typeName(bot, ABDUL, 'Abuja');
  assert.match(s.args.text, /Confirm new warehouse:/);
  fake._store.get('Settings').find((r) => r[0] === 'WAREHOUSES_REMOVED')[1] = 'Abuja';
  settingsRepository.invalidateCache();
  await controller.handleCallbackQuery(bot, cb('wh:submit', ABDUL));
  assert.match(lastScreen(bot).args.text, /^🏭 \*Add Warehouse\*\n\n⚠️ \*Abuja\* was removed\./);
  assert.equal(queued().length, 0);
});

test('a name that is not removed still reaches the confirm card and is queued', async () => {
  seed({ removed: 'Lagos' });
  const bot = bot0();
  const s = await typeName(bot, ABDUL, 'Abuja');
  assert.match(s.args.text, /Confirm new warehouse:\n\n• Name: \*Abuja\*/);
  await controller.handleCallbackQuery(bot, cb('wh:submit', ABDUL));
  assert.equal(queued().length, 1);
  assert.equal(JSON.parse(queued()[0][2]).action, 'add_warehouse');
});

test('an old waiting Add Warehouse for a name removed since is refused at approval with the restore words', async () => {
  const rid = '5d1e0000-1111-4111-8111-111111111111';
  seed({ removed: 'Lagos', queue: [[rid, ABDUL, JSON.stringify({ action: 'add_warehouse', name: 'Lagos' }), '', 'pending', new Date().toISOString(), '', '']] });
  const bot = bot0();
  await controller.handleCallbackQuery(bot, cb(`approve:${rid}`, KRISHNA));
  await controller.handleCallbackQuery(bot, cb(`approve:${rid}`, MUSA));
  assert.equal(queued()[0][4], 'pending');
  const said = bot.calls.map((c) => String((c.args && (c.args.text || (c.args.opts && c.args.opts.text))) || '')).join('\n');
  assert.match(said, /Lagos was removed as a warehouse/);
  assert.equal(String(fake._store.get('Settings').find((r) => r[0] === 'WAREHOUSE_LIST')[1]).replace(/^'/, ''), 'Kano office');
});
