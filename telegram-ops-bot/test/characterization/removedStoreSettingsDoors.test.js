'use strict';

/**
 * WH-R1 — the two doors that change a setting OF a store: 📐 Display Units
 * and 🔍 Warehouse Audit. A removed store is not offered, a chip drawn
 * before the removal is answered, nothing is raised or recorded, and an
 * approval already waiting is refused. Real controller, strict bot; every
 * store and design is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';
process.env.WAREHOUSE_AUDIT_ENABLED = 'true';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const INV_HEADER = [
  'PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status',
  'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs',
  'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id',
  'bin_location', 'arrival_batch', 'design_category',
];
const invRow = (pkg, wh) => {
  const r = new Array(23).fill('');
  r[0] = pkg; r[3] = '9006'; r[4] = '1'; r[5] = '1'; r[6] = '30'; r[7] = 'available'; r[8] = wh;
  return r;
};
const QUEUE_HEADER = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
const STOCKTAKES_HEADER = ['stocktake_id', 'location', 'warehouse', 'design', 'sheet_bales', 'sheet_bundles', 'sheet_yards',
  'result', 'auditor', 'audited_at', 'counted_bales', 'counted_bundles', 'note'];

const sheets = createFakeSheets({});
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const unitDisplayService = require(path.join(SRC, 'services/unitDisplayService'));
const inventoryService = require(path.join(SRC, 'services/inventoryService'));

function reset(removed = '') {
  sheets._store.set('Inventory', [INV_HEADER, invRow('701', 'Lagos'), invRow('702', 'Shedwell'), invRow('703', 'Shed_well'), invRow('704', 'Kano office')]);
  sheets._store.set('Settings', [['Key', 'Value', 'UpdatedAt'], ['WAREHOUSES_REMOVED', removed, ''], ['THAN_VISIBILITY_WAREHOUSES', 'Kano office', '']]);
  sheets._store.set('ApprovalQueue', [QUEUE_HEADER]);
  sheets._store.set('StockTakes', [STOCKTAKES_HEADER]);
  sheets._store.set('AuditLog', [['timestamp', 'action', 'details', 'user']]);
  inventoryRepository.invalidateCache();
  settingsRepository.invalidateCache();
  unitDisplayService.invalidateCache();
  sessionStore.clear('777');
}
function setRemoved(removed) {
  sheets._store.get('Settings')[1][1] = removed;
  settingsRepository.invalidateCache();
}
const strictBot = () => telegramMarkdown.strict(createFakeBot());
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data, 777));
const lastCall = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const seen = (bot) => { const c = lastCall(bot); return c.args.opts && c.args.opts.parse_mode === 'Markdown' ? telegramMarkdown.parse(c.args.text).text : c.args.text; };
const buttons = (bot) => {
  const c = bot.calls.filter((x) => ['sendMessage', 'editMessageText'].includes(x.method) && x.args.opts && x.args.opts.reply_markup).pop();
  return c ? c.args.opts.reply_markup.inline_keyboard.flat().map((b) => `${b.text}|${b.callback_data}`) : [];
};
const queued = () => sheets._store.get('ApprovalQueue').slice(1).filter((r) => r[0]);

/* ── 📐 Display Units ──────────────────────────────────────────────────── */

test('Display Units: a removed store is not offered; blank = every store as before', async () => {
  reset();
  const before = strictBot();
  await tap(before, 'act:display_units');
  assert.ok(buttons(before).some((b) => /Shed_well/.test(b)) && buttons(before).some((b) => /Shedwell/.test(b)));

  reset('Shed_well,Shedwell');
  const after = strictBot();
  await tap(after, 'act:display_units');
  assert.ok(!buttons(after).some((b) => /Shed/.test(b)), buttons(after).join(' '));
  assert.ok(buttons(after).some((b) => /Lagos/.test(b)));
});

test('Display Units: a chip drawn before the removal is answered with the list again', async () => {
  reset();
  const bot = strictBot();
  await tap(bot, 'act:display_units');
  const i = sessionStore.get('777')._whs.indexOf('Shed_well');
  setRemoved('Shed_well');
  await tap(bot, `udf:wh:${i}`);
  assert.ok(seen(bot).startsWith('🔒 Shed_well was removed. Pick another warehouse.\n\n📐 Warehouse Display Units'), seen(bot));
  assert.ok(!sessionStore.get('777').target);
});

test('Display Units: the last store removed under an open list — the empty card still says why', async () => {
  reset();
  sheets._store.set('Inventory', [INV_HEADER, invRow('702', 'Shedwell')]);
  inventoryRepository.invalidateCache();
  const bot = strictBot();
  await tap(bot, 'act:display_units');
  assert.deepEqual(sessionStore.get('777')._whs, ['Shedwell']);
  setRemoved('Shedwell');
  await tap(bot, 'udf:wh:0');
  assert.equal(seen(bot), '🔒 Shedwell was removed. Pick another warehouse.\n\n📐 Warehouse Display Units\n\nNo warehouses found in inventory.');
});

test('Display Units: the store removed while the confirm card was open — nothing is raised', async () => {
  reset();
  const bot = strictBot();
  await tap(bot, 'act:display_units');
  await tap(bot, `udf:wh:${sessionStore.get('777')._whs.indexOf('Shedwell')}`);
  assert.equal(sessionStore.get('777').target.warehouse, 'Shedwell');
  setRemoved('Shedwell');
  await tap(bot, 'udf:req');
  assert.ok(seen(bot).startsWith('🔒 Shedwell was removed. Pick another warehouse.'), seen(bot));
  assert.deepEqual(queued(), []);
});

test('Display Units: a waiting set_unit_display for a removed store is refused; the setting is unchanged', async () => {
  reset('Shedwell');
  sheets._store.get('ApprovalQueue').push(['R-BBBB0001', '777', JSON.stringify({ action: 'set_unit_display', warehouse: 'Shedwell', mode: 'thans', mode_before: 'bales' }),
    '', 'pending', '2026-12-20T08:00:00.000Z', '', '']);
  const res = await inventoryService.executeApprovedAction('R-BBBB0001', '888');
  assert.equal(res.ok, false);
  assert.equal(res.message, '🔒 Shedwell was removed, so its display unit is not changed. ❌ Reject this request, or restore the warehouse first.');
  assert.equal(queued()[0][4], 'pending');
  const cell = sheets._store.get('Settings').find((r) => r[0] === 'THAN_VISIBILITY_WAREHOUSES');
  assert.equal(cell[1], 'Kano office');
});

/* ── 🔍 Warehouse Audit ────────────────────────────────────────────────── */

const auditStores = () => Object.values(sessionStore.get('777')._locWarehouses || {}).flat().sort();
const REMOVED_AUDIT = (n) => `⚠️ ${n} was removed, so it is not audited. Restore it first (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse).`;

test('Audit: the picker leaves out a removed store, an onboarding store too; blank = as before', async () => {
  reset();
  await tap(strictBot(), 'act:warehouse_audit');
  const all = auditStores();
  assert.ok(all.includes('Shedwell') && all.includes('CHINOS STR'));

  reset('Shedwell,chinos str');
  await tap(strictBot(), 'act:warehouse_audit');
  assert.deepEqual(auditStores(), all.filter((w) => w !== 'Shedwell' && w !== 'CHINOS STR'));
});

test('Audit: a warehouse chip drawn before the removal is answered; the lists are read again', async () => {
  reset();
  const bot = strictBot();
  await tap(bot, 'act:warehouse_audit');
  await tap(bot, `wai:loc:${sessionStore.get('777')._locations.indexOf('Lagos')}`);
  const i = sessionStore.get('777')._warehouses.indexOf('Shedwell');
  assert.ok(i >= 0);
  setRemoved('Shedwell');
  await tap(bot, `wai:wh:${i}`);
  assert.ok(seen(bot).startsWith(`${REMOVED_AUDIT('Shedwell')}\n\n🔍 Warehouse Audit`), seen(bot));
  assert.ok(!sessionStore.get('777').warehouse);
  assert.ok(!auditStores().includes('Shedwell'));
});

test('Audit: a typed AUDIT batch for a removed store is refused and nothing is recorded', async () => {
  reset('Shedwell');
  const bot = strictBot();
  await controller.handleMessage(bot, { from: { id: 777 }, chat: { id: 777, type: 'private' }, text: 'AUDIT shedwell\n9006 = 1', message_id: 6000 });
  assert.ok(bot.allText().includes(REMOVED_AUDIT('Shedwell')), bot.allText());
  assert.equal(sheets._store.get('StockTakes').length, 1, 'no StockTakes row');
});
