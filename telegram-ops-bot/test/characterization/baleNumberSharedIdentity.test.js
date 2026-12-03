'use strict';

/**
 * EDB-2 — the mistyped number that collides with a real bale.
 *
 * The case the correction exists for: a bale in IDUMOTA whose label reads
 * 5055 was typed in as 5050 — and a REAL bale 5050 of the same design, from
 * the same container, received the same day, sits in Kano office (the older
 * stock doors allowed one number in two stores). Both are 9010 | 5050 |
 * Jul26: one identity, two physical bales.
 *
 * Correcting the IDUMOTA bale must leave the Kano bale exactly as it was:
 * its number, its rows, its sale, its place in the history, its Current
 * flag, its customer's ledger, and the revert of its sale.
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
const than = (wh, n, status = 'available', soldTo = '', soldDate = '') => ['5050', 'ST/77', '', '9010', '4', String(n), '30', status, wh,
  '1500', '2026-07-12', soldTo, soldDate, '', '', '2026-11-10T09:00:00.000Z', 'fabric', `BAL-20260712-5050-${wh[0]}${n}`, '2026-07-12', '', '', 'Jul26', ''];

const MOVE_HEADER = ['Timestamp', 'MovedOn', 'BaleNo', 'Design', 'Shade', 'Container', 'Thans', 'FromState', 'ToState', 'Kind', 'Ref', 'User', 'Current'];

const fakeSheets = createFakeSheets({
  Inventory: [HEADER,
    than('IDUMOTA', 1), than('IDUMOTA', 2), than('IDUMOTA', 3),
    than('Kano office', 1, 'sold', 'MUSA K', '2026-11-12'), than('Kano office', 2), than('Kano office', 3),
  ],
  BaleMovements: [MOVE_HEADER,
    ['2026-11-12T09:00:00.000Z', '2026-11-12', '5050', '9010', '4', 'Jul26', '1', 'available @ Kano office', 'sold @ Kano office', 'sale', 'MUSA K', '777', 'YES'],
  ],
  ApprovalQueue: [['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt'],
    ['R-SALE-KANO', '4242', JSON.stringify({
      action: 'sale_bundle', customer: 'MUSA K', warehouse: 'Kano office', salesDate: '2026-11-12',
      items: [{ type: 'than', packageNo: '5050', thanNo: 1, warehouse: 'Kano office' }],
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

auditLogRepository.append = async () => {};
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `User${id}` });
settingsRepository.getAll = async () => ({});
customersRepository.getAll = async () => [{ customer_id: 'CUST-M', name: 'MUSA K', status: 'Active', aliases: [] }];

const msg = (text, uid = '777') => ({ from: { id: uid }, chat: { id: uid }, text });
const flat = (kb) => (kb ? kb.inline_keyboard.flat() : []);
const lastCard = (bot) => bot.calls.filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText').pop();
const inv = () => fakeSheets._store.get('Inventory').slice(1);
const moves = () => fakeSheets._store.get('BaleMovements').slice(1);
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

test('the door asks which bale, and corrects only the one that was picked', async () => {
  sessionStore.clear('777');
  const bot = createFakeBot();
  await controller.handleCallbackQuery(bot, cb('act:edit_bale', '777'));
  await controller.handleMessage(bot, msg('5050 to 5055'));
  // Two physical bales under one number: the picker stays (they are NOT one bale).
  const chips = flat(lastCard(bot).args.opts.reply_markup);
  const pick = chips.find((b) => /IDUMOTA/.test(b.text));
  assert.ok(pick, `the picker names both stores, got ${chips.map((b) => b.text)}`);
  await controller.handleCallbackQuery(bot, cb(pick.callback_data, '777'));
  await controller.handleFileMessage(bot, { from: { id: '777' }, chat: { id: '777' }, photo: [{ file_id: 'LBL' }] });
  const card = lastCard(bot).args.text.replace(/\\/g, '');
  assert.match(card, /Bale number: 5050 → \*5055\*/);
  assert.match(card, /Another bale 5050 of this design at Kano office keeps its number/);
  assert.doesNotMatch(card, /all 6 thans/, 'the Kano bale is not counted as this bale');
  await controller.handleCallbackQuery(bot, cb('edb:send', '777'));

  const req = (await approvalQueueRepository.getAllPending()).find((p) => p.actionJSON && p.actionJSON.action === 'edit_bale');
  assert.ok(req, 'the request was raised');
  const bot2 = createFakeBot();
  await controller.handleCallbackQuery(bot2, cb(`approve:${req.requestId}`, 888));
  assert.match(bot2.allText(), /Bale 5050 is now 5055/);

  const rows = inv();
  assert.deepEqual(rows.filter((r) => r[8] === 'IDUMOTA').map((r) => String(r[0])), ['5055', '5055', '5055']);
  assert.deepEqual(rows.filter((r) => r[8] === 'Kano office').map((r) => String(r[0])), ['5050', '5050', '5050'],
    'the real bale 5050 keeps its number');
});

test('the history row is scoped to the corrected bale’s store; the other bale keeps its Current row', async () => {
  const m = moves();
  const ren = m.filter((r) => r[9] === 'renumber');
  assert.equal(ren.length, 1);
  assert.equal(String(ren[0][2]), '5055');
  assert.match(ren[0][10], /^was 5050 @ IDUMOTA$/);
  const sale = m.find((r) => r[9] === 'sale');
  assert.equal(String(sale[12]).toUpperCase(), 'YES', 'the Kano bale’s sale row is still its current row');
});

test('Data Health stays silent for both bales, and the Kano customer’s ledger is unchanged', async () => {
  const h = await health();
  assert.deepEqual(h.c1, [], `C1 silent, got ${JSON.stringify(h.c1)}`);
  assert.deepEqual(h.c4, [], `C4 silent, got ${JSON.stringify(h.c4)}`);
  inventoryRepository.invalidateCache();
  const { entries } = await supplyLedger.buildLedger('MUSA K');
  const sup = entries.filter((e) => e.kind === 'supply');
  assert.equal(sup.length, 1, `one supply, got ${JSON.stringify(entries)}`);
  assert.equal(sup[0].thans, 1);
});

test('reverting the Kano sale un-sells the Kano than, never the corrected bale', async () => {
  const inventoryService = require(path.join(SRC, 'services/inventoryService'));
  inventoryRepository.invalidateCache();
  const out = await inventoryService.revertSaleBundle('R-SALE-KANO', '888');
  assert.equal(out.ok, true, `got ${JSON.stringify(out)}`);
  assert.equal(out.revertedThans, 1);
  const rows = inv();
  const kano1 = rows.find((r) => r[8] === 'Kano office' && String(r[5]) === '1');
  assert.equal(String(kano1[0]), '5050');
  assert.equal(kano1[7], 'available', 'the Kano than is back on the shelf');
  assert.ok(rows.filter((r) => r[8] === 'IDUMOTA').every((r) => r[7] === 'available' && String(r[0]) === '5055'),
    'the corrected bale was not touched');
});
