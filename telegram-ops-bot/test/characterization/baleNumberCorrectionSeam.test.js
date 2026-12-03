'use strict';

/**
 * EDB-2 — the seam between the door and the history.
 *
 * A part-sold bale recorded as 6061 is corrected to 6016 through the REAL
 * controller (type `6061 to 6016` → label photo → ✅ Send → the other admin
 * approves). Then every screen that joins the movement history to the stock
 * sheet is asked about the same goods, on the same fake sheets:
 *
 *   - Inventory: every row of the bale carries 6016, the sold ones included;
 *   - BaleMovements: one `renumber` row, `Ref = was 6061`, and it holds the
 *     bale's only Current flag;
 *   - 🩺 Data Health C1 / C4: silent, as they were before the correction;
 *   - the customer's Supply Ledger: ONE supply, as before;
 *   - a return made AFTER the correction pairs with the sale made before it;
 *   - a decided sale's old number resolves to the number the bale has now.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const than = (pkg, n, status = 'available', soldTo = '', soldDate = '', wh = 'IDUMOTA') => [pkg, 'ST/900', '', '9006', '3', String(n), '30', status, wh,
  '1500', '2026-07-12', soldTo, soldDate, '', '', '2026-11-10T09:00:00.000Z', 'fabric', `BAL-20260712-${pkg}-${n}`, '2026-07-12', '', '', 'Jul26', ''];

const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];

const fakeSheets = createFakeSheets({
  Inventory: [HEADER,
    than('6061', 1, 'sold', 'ABBA', '2026-11-10'),
    than('6061', 2, 'sold', 'ABBA', '2026-11-10'),
    than('6061', 3), than('6061', 4), than('6061', 5),
    // Another bale of the same design keeps its own number throughout.
    than('7001', 1), than('7001', 2),
    // A bale sold whole to another customer under an approved bundle sale —
    // the one ↩️ Revert this sale must still find after its number changes.
    than('8001', 1, 'sold', 'MUSA K', '2026-11-12'), than('8001', 2, 'sold', 'MUSA K', '2026-11-12'),
  ],
  BaleMovements: [MOVE_HEADER,
    ['2026-11-10T09:00:00.000Z', '2026-11-10', '6061', '9006', '3', 'Jul26', '2', 'available @ IDUMOTA', 'sold @ IDUMOTA', 'sale', 'ABBA', '777', 'YES'],
    ['2026-11-12T09:00:00.000Z', '2026-11-12', '8001', '9006', '3', 'Jul26', '2', 'available @ IDUMOTA', 'sold @ IDUMOTA', 'sale', 'MUSA K', '777', 'YES'],
  ],
  ApprovalQueue: [['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'],
    ['R-SALE-8001', '4242', JSON.stringify({
      action: 'sale_bundle', customer: 'MUSA K', warehouse: 'IDUMOTA', salesDate: '2026-11-12',
      items: [{ type: 'than', packageNo: '8001', thanNo: 1, warehouse: 'IDUMOTA' }, { type: 'than', packageNo: '8001', thanNo: 2, warehouse: 'IDUMOTA' }],
    }), 'sale', 'approved', '2026-11-12T08:00:00.000Z', '2026-11-12T09:00:00.000Z'],
  ],
});
installFakeSheets(fakeSheets);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));

const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const approvalQueueRepository = require(path.join(SRC, 'repositories/approvalQueueRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const customersRepository = require(path.join(SRC, 'repositories/customersRepository'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const baleMovementsRepository = require(path.join(SRC, 'repositories/baleMovementsRepository'));
const sentinel = require(path.join(SRC, 'services/consistencySentinel'));
const supplyLedger = require(path.join(SRC, 'services/supplyLedgerService'));
const baleRenumber = require(path.join(SRC, 'services/baleRenumber'));

const audit = [];
auditLogRepository.append = async (...a) => { audit.push(a); };
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `User${id}` });
settingsRepository.getAll = async () => ({});
customersRepository.getAll = async () => [
  { customer_id: 'CUST-A', name: 'ABBA', status: 'Active', aliases: [] },
  { customer_id: 'CUST-M', name: 'MUSA K', status: 'Active', aliases: [] },
];

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const inv = () => fakeSheets._store.get('Inventory').slice(1);
const moves = () => fakeSheets._store.get('BaleMovements').slice(1);
// Long after every grace window the health checks allow.
const LATER = Date.parse('2027-01-15T12:00:00.000Z');

async function health() {
  inventoryRepository.invalidateCache();
  const inventory = await inventoryRepository.getAll(true);
  const movements = await baleMovementsRepository.getAllStrict();
  const { checkSoldHaveSaleMovements, checkCurrentFlags } = sentinel._internals;
  return {
    c1: checkSoldHaveSaleMovements({ inventory, movements, now: LATER }),
    c4: checkCurrentFlags({ movements, now: LATER }),
  };
}

async function supplies() {
  inventoryRepository.invalidateCache();
  const { entries } = await supplyLedger.buildLedger('ABBA');
  return entries;
}

test('before the correction the fixture is healthy: one supply, checks silent', async () => {
  const h = await health();
  assert.deepEqual(h.c1, [], 'C1 silent');
  assert.deepEqual(h.c4, [], 'C4 silent');
  const e = await supplies();
  assert.equal(e.filter((x) => x.kind === 'supply').length, 1);
  assert.equal(e.find((x) => x.kind === 'supply').thans, 2);
});

test('6061 → 6016 through the door: every row renumbered, one renumber row holds the Current flag', async () => {
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('6061 to 6016'));
  // Shortened steps: the photo is asked for at once.
  assert.match(lastCard(bot).args.text, /6016/);
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL' }] });
  assert.match(lastCard(bot).args.text, /Bale number: 6061 → \*6016\*/);
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  assert.match(lastCard(bot).args.text, /Submitted for approval/);

  const req = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON && p.actionJSON.action === 'edit_bale');
  assert.ok(req, 'one edit_bale request');

  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /Bale 6061 is now 6016/);

  const rows = inv();
  assert.equal(rows.filter((r) => String(r[0]) === '6061').length, 0, 'the old number is on no row');
  const mine = rows.filter((r) => String(r[0]) === '6016');
  assert.equal(mine.length, 5, 'all five thans, the two sold ones included');
  assert.deepEqual(mine.filter((r) => r[7] === 'sold').map((r) => r[11]), ['ABBA', 'ABBA'], 'the sale itself is untouched');
  assert.ok(mine.every((r) => /^BAL-20260712-6061-/.test(r[17])), 'bale_uid is not rewritten');
  assert.equal(rows.filter((r) => String(r[0]) === '7001').length, 2, 'the other bale is untouched');

  const m = moves();
  const ren = m.filter((r) => r[9] === 'renumber');
  assert.equal(ren.length, 1, 'one renumber row');
  assert.equal(String(ren[0][2]), '6016');
  assert.equal(ren[0][10], 'was 6061');
  assert.equal(ren[0][7], ren[0][8], 'a correction is not a move');
  const ofBale = m.filter((r) => ['6061', '6016'].includes(String(r[2])));
  assert.deepEqual(ofBale.filter((r) => String(r[12]).toUpperCase() === 'YES').map((r) => r[9]), ['renumber'], 'ONE current row for the bale');
});

test('after the correction: health checks stay silent and the customer still has ONE supply', async () => {
  const h = await health();
  assert.deepEqual(h.c1, [], `C1 silent, got ${JSON.stringify(h.c1)}`);
  assert.deepEqual(h.c4, [], `C4 silent, got ${JSON.stringify(h.c4)}`);
  const e = await supplies();
  const sup = e.filter((x) => x.kind === 'supply');
  assert.equal(sup.length, 1, `one supply, got ${JSON.stringify(e)}`);
  assert.equal(sup[0].thans, 2);
});

test('a return logged after the correction pairs with the sale logged before it', async () => {
  // The return executor writes under the number the bale carries NOW.
  const sheet = fakeSheets._store.get('Inventory');
  const sold = sheet.filter((r) => String(r[0]) === '6016' && r[7] === 'sold');
  for (const r of sold) { r[7] = 'available'; r[11] = ''; r[12] = ''; }
  await baleMovementsRepository.append([{
    movedOn: '2026-12-10', baleNo: '6016', design: '9006', shade: '3', container: 'Jul26', thans: 2,
    fromState: 'sold @ IDUMOTA', toState: 'available @ IDUMOTA', kind: 'return', ref: 'ABBA', user: '888',
  }]);
  const e = await supplies();
  const ret = e.filter((x) => x.kind === 'return');
  assert.equal(ret.length, 1, `the return is credited once, got ${JSON.stringify(e)}`);
  assert.equal(ret[0].thans, 2);
  const h = await health();
  assert.deepEqual(h.c4, [], `one Current row after the return too, got ${JSON.stringify(h.c4)}`);
});

test('a number written on a decided sale resolves to the number the bale has now', async () => {
  const all = await baleMovementsRepository.getAllStrict();
  const was = baleRenumber.currentNumber(all, { design: '9006', baleNo: '6061', container: 'Jul26', at: '2026-11-10T09:00:00.000Z' });
  assert.equal(was.baleNo, '6016');
  assert.equal(was.changed, true);
  const other = baleRenumber.currentNumber(all, { design: '9006', baleNo: '7001', container: 'Jul26' });
  assert.equal(other.changed, false);
});

test('the freed number is free: another bale may now be corrected TO 6061', async () => {
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('7001 to 6061'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL2' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  const req = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON && p.actionJSON.action === 'edit_bale');
  assert.ok(req, 'the request was raised — 6061 is on no row');
  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /Bale 7001 is now 6061/);

  // Each bale keeps its own history: the November sale belongs to the bale
  // that is 6016 today, never to the bale that took 6061 afterwards.
  const all = await baleMovementsRepository.getAllStrict();
  const cur = baleRenumber.resolver(all);
  const sale = all.find((r) => r.kind === 'sale');
  assert.equal(cur(sale).baleNo, '6016');
  const h = await health();
  assert.deepEqual(h.c4, [], `one Current row per bale, got ${JSON.stringify(h.c4)}`);
});

test('and a number that IS on a row is refused: 6016 cannot be taken twice', async () => {
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('6061 to 06016'));
  assert.match(lastCard(bot).args.text.replace(/\\/g, ''), /already in the sheet/);
  assert.equal((await approvalQueueRepository.getAllPending()).filter((p) => p.actionJSON.action === 'edit_bale').length, 0);
});

test('↩️ Revert this sale still finds a bale whose number was corrected after the sale', async () => {
  // 8001 was sold whole under R-SALE-8001; then its number is corrected.
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('8001 to 8100'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL3' }] });
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));
  const req = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON && p.actionJSON.action === 'edit_bale');
  assert.ok(req, 'a decided sale does not hold the correction');
  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /Bale 8001 is now 8100/);
  assert.equal(inv().filter((r) => String(r[0]) === '8100' && r[7] === 'sold').length, 2, 'both sold thans carry the new number');

  const inventoryService = require(path.join(SRC, 'services/inventoryService'));
  inventoryRepository.invalidateCache();
  const out = await inventoryService.revertSaleBundle('R-SALE-8001', '888');
  assert.equal(out.ok, true, `the revert finds the goods, got ${JSON.stringify(out)}`);
  assert.equal(out.revertedThans, 2, 'both thans come back, none is skipped');
  const back = inv().filter((r) => String(r[0]) === '8100');
  assert.deepEqual(back.map((r) => r[7]), ['available', 'available']);
  const h = await health();
  assert.deepEqual(h.c4, [], `one Current row for the bale after the revert, got ${JSON.stringify(h.c4)}`);
});
