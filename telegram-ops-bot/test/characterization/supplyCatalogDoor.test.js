'use strict';

/**
 * FIX-CATSUPPLY (05-Dec-2026) — 📦 Supply Catalog through the REAL controller
 * with a bot that refuses what Telegram refuses (a button whose text is not a
 * string, a callback_data over 64 bytes).
 *
 * Before, the customer picker drew a ➕ row with no text (the door lost its
 * button at CUS-1), Telegram refused the whole card, and no catalogue could
 * be supplied to a customer: the door stopped at the quantity step. 📋 Loan
 * to Marketer keeps its ➕ Register New Marketer row.
 */

process.env.ADMIN_IDS = '777,778';
process.env.EMPLOYEE_IDS = '';
delete process.env.DATABASE_URL;

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');

const S = (p) => require(path.join(SRC, p));
const INV_H = ['PackageNo', 'Indent', 'CSNo', 'Design', 'Shade', 'ThanNo', 'Yards', 'Status', 'Warehouse', 'PricePerYard', 'DateReceived', 'SoldTo', 'SoldDate', 'NetMtrs', 'NetWeight', 'UpdatedAt', 'ProductType', 'bale_uid', 'addedAt', 'grn_id', 'bin_location', 'arrival_batch', 'design_category'];
const inv = (pkg, design, than, wh) => [pkg, 'IND1', '', design, '1', than, 30, 'available', wh, 1500, '2026-12-01', '', '', '', '', '', 'fabric', `BAL-${pkg}-${than}`, '2026-12-01', '', '', 'Dec26', 'TR'];
const CUST_H = ['CustomerId', 'Name', 'Phone', 'Address', 'Category', 'CreditLimit', 'Outstanding', 'Terms', 'Notes', 'Status', 'CreatedAt', 'UpdatedAt', 'aliases', 'stores', 'first_sale_at'];
const SECOND = 'SECOND EXAMPLE BUYER';

const stockRepo = S('repositories/catalogStockRepository');
const ledgerRepo = S('repositories/catalogLedgerRepository');
const mkRepo = S('repositories/marketersRepository');
const T0 = '2026-12-01T00:00:00.000Z';

const fake = createFakeSheets({
  Inventory: [INV_H, inv('100', '9006', 1, 'Lagos'), inv('101', '44200', 1, 'Kano office')],
  CatalogStock: [stockRepo.HEADERS,
    ['9006', 'Big', 'Lagos', 10, 10, 0, 0, T0],
    ['44200', 'Small', 'Lagos', 10, 10, 0, 0, T0],
    ['44200', 'Small', 'Kano office', 4, 4, 0, 0, T0]],
  CatalogLedger: [ledgerRepo.HEADERS],
  Marketers: [mkRepo.HEADERS, ['MKT-1', 'EXAMPLE MARKETER', '0800', 'Lagos', '', '', '', '', 'active', '777', '', '', '2026-11-01']],
  Customers: [CUST_H,
    ['C1', 'EXAMPLE CUSTOMER', '0801', 'Lagos', 'Retail', 0, 0, 'COD', '', 'Active', '2026-11-01', '', '', 'Lagos', ''],
    ['C2', SECOND, '0802', 'Lagos', 'Retail', 0, 0, 'COD', '', 'Active', '2026-11-01', '', '', 'Lagos', '']],
  ApprovalQueue: [['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver']],
});
installFakeSheets(fake);
installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
const controller = loadController();
S('db/postgresPool').isEnabled = () => false;
const logger = S('utils/logger');
for (const k of ['error', 'warn', 'info', 'debug']) logger[k] = () => {};
const users = S('repositories/usersRepository');
const ADMINS = [
  { user_id: '777', name: 'Admin One', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
  { user_id: '778', name: 'Admin Two', role: 'admin', departments: [], department: '', status: 'active', warehouses: [] },
];
users.getAll = async () => ADMINS;
users.findByUserId = async (id) => ADMINS.find((u) => u.user_id === String(id)) || null;

/** A fake bot that refuses what Telegram refuses on an inline keyboard. */
function strictBot() {
  const bot = createFakeBot();
  for (const m of ['sendMessage', 'editMessageText', 'sendPhoto']) {
    const orig = bot[m].bind(bot);
    bot[m] = async (...a) => {
      const opts = m === 'editMessageText' ? a[1] : a[2];
      const kb = JSON.parse(JSON.stringify((opts && opts.reply_markup) || {})).inline_keyboard || [];
      for (const b of kb.flat()) {
        if (typeof b.text !== 'string' || !b.text) throw new Error('ETELEGRAM: 400 Bad Request: can\'t parse inline keyboard button: field "text" must be of type String');
        if (b.callback_data !== undefined && Buffer.byteLength(String(b.callback_data)) > 64) throw new Error('ETELEGRAM: 400 Bad Request: BUTTON_DATA_INVALID');
      }
      return orig(...a);
    };
  }
  return bot;
}
const kbOf = (c) => ((c.args.opts && c.args.opts.reply_markup) || {}).inline_keyboard || [];
const buttons = (bot) => bot.calls.flatMap((c) => kbOf(c).flat()).filter(Boolean);
let mid = 100;
async function tap(data, uid = '777') {
  const bot = strictBot();
  mid += 1;
  await controller.handleCallbackQuery(bot, { id: `q-${mid}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: mid } });
  return bot;
}
/** The chip whose text contains `label`. */
function chip(bot, label) {
  const b = buttons(bot).find((x) => x.text.includes(label));
  assert.ok(b, `a chip "${label}" is offered: ${buttons(bot).map((x) => x.text).join(' | ')}`);
  return b.callback_data;
}
async function approve(requestId, uid = '778') {
  const bot = createFakeBot();
  await S('events/approvalEvents').handleApprovalCallback(bot, { id: 'qa', data: `approve:${requestId}`, from: { id: uid }, message: { chat: { id: uid }, message_id: 5 } }, 'approve');
  return bot;
}
const flush = () => { stockRepo.invalidateCache(); ledgerRepo.invalidateCache(); };
const queueRows = () => fake._store.get('ApprovalQueue').slice(1);
const lastRequest = () => { const r = queueRows(); return r[r.length - 1]; };
const stock = () => fake._store.get('CatalogStock').slice(1).map((r) => r.slice(0, 7).join('|'));
const ledger = () => fake._store.get('CatalogLedger').slice(1);

async function supply(design, size, qty, customerLabel) {
  await tap('act:supply_catalog');
  await tap('csf:wh:Lagos');
  await tap(`csf:dg:${design}`);
  await tap(`csf:sz:${size}`);
  const picker = await tap(`csf:qt:${qty}`);
  const confirm = await tap(chip(picker, customerLabel));
  await tap('csf:submit');
  const req = lastRequest();
  await approve(req[0]);
  flush();
  return { picker, confirm, req };
}

test('Supply Catalog: the customer picker is drawn with valid buttons, and the supply lands', async () => {
  const { picker, req } = await supply('9006', 'Big', 2, 'EXAMPLE CUSTOMER');
  assert.ok(buttons(picker).length > 2, 'the picker reached the chat');
  assert.ok(buttons(picker).some((b) => b.text.includes('EXAMPLE CUSTOMER')), 'the customer is offered');
  assert.ok(!buttons(picker).some((b) => /Register|New/i.test(b.text)), 'no ➕ row on the supply door');
  assert.equal(JSON.parse(req[2]).recipientName, 'EXAMPLE CUSTOMER');
  assert.equal(req[4], 'approved');
  assert.deepEqual(stock()[0], '9006|Big|Lagos|10|8|2|0');
  const row = ledger().find((r) => r[13] === req[0]);
  assert.ok(row && String(row[0]).length > 0, 'the hand-out is on the ledger with an id');
  assert.equal(row[7], 'EXAMPLE CUSTOMER');
});

test('Loan to Marketer keeps its ➕ Register New Marketer row', async () => {
  await tap('act:loan_catalog');
  await tap('clf:wh:Lagos');
  await tap('clf:dg:44200');
  await tap('clf:sz:Small');
  const picker = await tap('clf:qt:1');
  assert.ok(buttons(picker).some((b) => b.callback_data === 'clf:newmkt' && /Register New Marketer/.test(b.text)), buttons(picker).map((b) => b.text).join(' | '));
  assert.ok(buttons(picker).some((b) => b.text.includes('EXAMPLE MARKETER')));
});
