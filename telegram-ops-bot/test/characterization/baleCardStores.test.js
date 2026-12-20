'use strict';

/**
 * BCD-1 (20-Dec-2026) — the bale card says where each than is, driven
 * through the REAL controller.
 *
 * Owner, on bale 6147 (four thans sold at Kano office, than 5 moved to
 * Lagos by a transfer): "I can see the bail 6147 is still showing in the
 * Kano office, even after I approved it for transfer." The card printed the
 * store of the bale's first row for the whole bale.
 *
 * Pinned here: a bale in ONE store reads exactly as before; a bale whose
 * thans sit in two stores names each than's store; a than on the road has
 * its own line and is not drawn as sold.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const telegramMarkdown = require('../helpers/telegramMarkdown');

const HEADER = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse',
  'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt',
  'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const row = (bale, than, status, store, soldTo = '', soldDate = '') => [String(bale), 'ST/1321', '', '9043-B', '9',
  String(than), '30', status, store, '3500', '2026-02-10', soldTo, soldDate, '', '', '', 'fabric',
  `BAL-20260210-${bale}-${than}`, '2026-02-10', '', '', 'Feb26', ''];

const fakeSheets = createFakeSheets({
  Inventory: [HEADER,
    // 7001 — the owner's shape: sheet order 3, 2, 4, 1, 5; four sold at
    // Kano office, than 5 on the shelf in Lagos.
    row(7001, 3, 'sold', 'Kano office', 'Customer B', '2026-07-13'),
    row(7001, 2, 'sold', 'Kano office', 'Customer B', '2026-08-06'),
    row(7001, 4, 'sold', 'Kano office', 'Customer B', '2026-08-18'),
    row(7001, 1, 'sold', 'Kano office', 'Customer A', '2026-02-27'),
    row(7001, 5, 'available', 'Lagos'),
    // 7002 — one store: one sold, two on the shelf.
    row(7002, 1, 'sold', 'Kano office', 'Customer A', '2026-02-27'),
    row(7002, 2, 'available', 'Kano office'),
    row(7002, 3, 'available', 'Kano office'),
    // 7003 — one sold at Kano office, two on the road to Lagos.
    row(7003, 1, 'sold', 'Kano office', 'Customer A', '2026-02-27'),
    row(7003, 2, 'in_transit', 'Lagos'),
    row(7003, 3, 'in_transit', 'Lagos'),
    // 7004 — stores whose names carry Markdown characters.
    row(7004, 1, 'sold', 'Shop_2', 'Customer A', '2026-02-27'),
    row(7004, 2, 'available', 'Main*store'),
    // 7005 — two different bales that share one number, one in each store.
    row(7005, 1, 'available', 'Lagos'),
    row(7005, 2, 'available', 'Lagos'),
    row(7005, 1, 'available', 'Kano office'),
    row(7005, 2, 'sold', 'Kano office', 'Customer A', '2026-02-27'),
    // 7006 — one store; one row has no store recorded.
    row(7006, 1, 'sold', 'Kano office', 'Customer A', '2026-02-27'),
    row(7006, 2, 'available', ''),
  ],
  ApprovalQueue: [['requestId', 'user', 'actionJSON', 'riskReason', 'status', 'createdAt', 'resolvedAt']],
});
installFakeSheets(fakeSheets);
let nextIntent = { action: 'unknown', confidence: 0 };
installFakeIntent(() => nextIntent);

const controller = loadController();
const usersRepository = require(path.join(SRC, 'repositories/usersRepository'));
const auditLogRepository = require(path.join(SRC, 'repositories/auditLogRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));

auditLogRepository.append = async () => {};
usersRepository.getAll = async () => [];
usersRepository.findByUserId = async (id) => ({ user_id: String(id), name: `User${id}` });
settingsRepository.getAll = async () => ({});

const msg = (text, uid) => ({ from: { id: uid, first_name: 'U' }, chat: { id: uid }, text });

/** The bale card as the bot sends it, on a bot that refuses what Telegram refuses. */
async function card(bale, uid = '777') {
  nextIntent = { confidence: 0.95, action: 'package_detail', packageNo: String(bale) };
  const bot = telegramMarkdown.strict(createFakeBot());
  await controller.handleMessage(bot, msg(`details of bale ${bale}`, uid));
  return bot.allText();
}

test('a bale in ONE store reads exactly as before: one Warehouse line, no store on any than', async () => {
  const text = await card(7002);
  assert.ok(text.includes([
    '📦 *Bale 7002*',
    'Design: 9043-B | Shade: 9',
    'Indent: ST/1321 | Warehouse: Kano office',
    'Price: 3,500/yd',
    '',
    'Thans (2/3 available):',
    '🔴 Than 1: 30 yds → Customer A (27-Feb-2026)',
    '🟢 Than 2: 30 yds',
    '🟢 Than 3: 30 yds',
    '',
    '*Available: 2 thans, 60 yds | Sold: 1 thans, 30 yds*',
  ].join('\n')), `got: ${text}`);
  assert.doesNotMatch(text, /Stores:/);
  assert.doesNotMatch(text, /On the road/);
});

test('sold in Kano office, the last than moved to Lagos: the card names both stores and each than\'s store', async () => {
  const text = await card(7001);
  assert.ok(text.includes([
    '📦 *Bale 7001*',
    'Design: 9043-B | Shade: 9',
    'Indent: ST/1321',
    'Stores: Kano office (4 sold) · Lagos (1 on the shelf)',
    'Price: 3,500/yd',
    '',
    'Thans (1/5 available):',
    '🔴 Than 3: 30 yds → Customer B (13-Jul-2026) · Kano office',
    '🔴 Than 2: 30 yds → Customer B (06-Aug-2026) · Kano office',
    '🔴 Than 4: 30 yds → Customer B (18-Aug-2026) · Kano office',
    '🔴 Than 1: 30 yds → Customer A (27-Feb-2026) · Kano office',
    '🟢 Than 5: 30 yds · Lagos',
    '',
    '*Available: 1 thans, 30 yds | Sold: 4 thans, 120 yds*',
  ].join('\n')), `got: ${text}`);
  assert.doesNotMatch(text, /Warehouse:/, 'a split bale has no single warehouse');
});

test('thans on the road have their own line and total, and are not drawn as sold', async () => {
  const text = await card(7003);
  assert.ok(text.includes([
    'Indent: ST/1321',
    'Stores: Kano office (1 sold) · on the road to Lagos (2)',
    'Price: 3,500/yd',
    '',
    'Thans (0/3 available):',
    '🔴 Than 1: 30 yds → Customer A (27-Feb-2026) · Kano office',
    '🚚 Than 2: 30 yds · on the road to Lagos',
    '🚚 Than 3: 30 yds · on the road to Lagos',
    '',
    '*Available: 0 thans, 0 yds | Sold: 1 thans, 30 yds | On the road: 2 thans, 60 yds*',
  ].join('\n')), `got: ${text}`);
});

test('an employee sees the same places and no price', async () => {
  const text = await card(7001, '4242');
  assert.match(text, /Stores: Kano office \(4 sold\) · Lagos \(1 on the shelf\)/);
  assert.match(text, /🟢 Than 5: 30 yds · Lagos/);
  assert.doesNotMatch(text, /Price:/);
  assert.doesNotMatch(text, /3,500/);
});

test('store names with Markdown characters do not make Telegram refuse the card', async () => {
  const text = await card(7004);
  const seen = telegramMarkdown.parse(text.slice(text.indexOf('📦'))).text;
  assert.match(seen, /Stores: Shop_2 \(1 sold\) · Main\*store \(1 on the shelf\)/, `got: ${seen}`);
  assert.match(seen, /🟢 Than 2: 30 yds · Main\*store/);
});

test('one than number in two stores: the card says two bales carry the number', async () => {
  const text = await card(7005);
  assert.ok(text.includes([
    'Indent: ST/1321',
    'Stores: Lagos (2 on the shelf) · Kano office (1 sold, 1 on the shelf)',
    '⚠️ A than number repeats in two stores: two bales carry this number.',
    'Price: 3,500/yd',
  ].join('\n')), `got: ${text}`);
});

test('a row with no store recorded does not turn a one-store bale into a split one', async () => {
  const text = await card(7006);
  assert.match(text, /^Indent: ST\/1321 \| Warehouse: Kano office$/m, `got: ${text}`);
  assert.doesNotMatch(text, /Stores:/);
  assert.match(text, /^🟢 Than 2: 30 yds$/m);
});
