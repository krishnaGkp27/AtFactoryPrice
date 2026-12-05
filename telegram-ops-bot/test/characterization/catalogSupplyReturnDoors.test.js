'use strict';

/**
 * CAT-F2 (05-Dec-2026) — the catalogue doors through the REAL controller, the
 * REAL approve tap and the REAL executor, on fake sheets, with a bot that
 * refuses what Telegram refuses (a button whose text is not a string, a
 * callback_data over 64 bytes).
 *
 *  1. 📦 Supply Catalog reaches the customer picker. Before, the picker drew a
 *     ➕ button with no text (the door lost it at CUS-1) and Telegram refused
 *     the whole card, so no catalogue could be supplied to a customer.
 *  2. A second customer's supply lands beside the first, and both are listed
 *     by the Return Catalog door and the tracker.
 *  3. A return to another place moves the copies: out-count off the place
 *     they left, in office at the return place; a return place with no stock
 *     row for that design + size returns nothing and says so.
 *  4. A hand-out named by two waiting return requests: the second approval
 *     moves nothing and says it was already returned.
 *  5. A request of which one item returns and one cannot: it closes, and the
 *     note says to raise a NEW return for the one left (never "approve again").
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
const textOf = (bot) => bot.calls.map((c) => String((c.args && c.args.text) || '')).join('\n---\n');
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
  assert.ok(!buttons(picker).some((b) => b.callback_data === undefined), 'no button without a callback');
  assert.equal(JSON.parse(req[2]).recipientName, 'EXAMPLE CUSTOMER');
  assert.equal(req[4], 'approved');
  assert.deepEqual(stock()[0], '9006|Big|Lagos|10|8|2|0');
});

test('a second customer: the supply lands, and Return Catalog and the tracker list the hand-out', async () => {
  const { confirm, req } = await supply('44200', 'Small', 1, SECOND);
  assert.ok(textOf(confirm).includes(SECOND), 'confirm card names the customer');
  assert.equal(JSON.parse(req[2]).recipientName, SECOND);
  const row = ledger().find((r) => r[13] === req[0]);
  assert.equal(row[7], SECOND, 'ledger RecipientName');
  assert.match(String(row[0]), /^CLG-/, 'the ledger row has an id');

  await tap('act:return_catalog');
  const people = await tap('crf:type:customer');
  const items = await tap(chip(people, SECOND));
  assert.ok(buttons(items).some((b) => String(b.callback_data).startsWith('crf:toggle:')), 'the hand-out is listed for return');
  await tap('crf:cancel');

  await tap('act:catalog_tracker');
  const custs = await tap('ctr:customers');
  const detail = await tap(chip(custs, SECOND));
  assert.ok(textOf(detail).includes(SECOND) && textOf(detail).includes('44200'), textOf(detail));
  assert.ok(!textOf(detail).includes('No active catalog entries'));
});

test('a return to a place with no stock row for that design + size returns nothing and says so', async () => {
  const before = stock();
  await tap('act:return_catalog');
  await tap('crf:type:customer');
  await tap('crf:person:EXAMPLE CUSTOMER');
  await tap('crf:select_all');
  await tap('crf:confirm_items');
  await tap('crf:rtwh:Kano office');
  await tap('crf:submit');
  const req = lastRequest();
  const reply = await approve(req[0]);
  flush();
  assert.deepEqual(stock(), before, 'no count moved');
  const out = ledger().find((r) => r[7] === 'EXAMPLE CUSTOMER' && r[1] === '9006');
  assert.equal(out[8], 'active', 'the hand-out is still out');
  assert.match(textOf(reply), /Nothing was returned and nothing was changed\. The request is still waiting\./);
  assert.match(textOf(reply), /no catalog stock row for 9006 Big at Kano office/);
  assert.notEqual(lastRequest()[4], 'approved');
});

test('a return to another place that has the row: off the place it left, in office at the return place', async () => {
  // 44200 Small: Lagos 10 → 9 in office, 1 with the second customer; Kano office 4 in office.
  await tap('act:return_catalog');
  const people = await tap('crf:type:customer');
  await tap(chip(people, SECOND));
  await tap('crf:select_all');
  await tap('crf:confirm_items');
  await tap('crf:rtwh:Kano office');
  await tap('crf:submit');
  const req = lastRequest();
  await approve(req[0]);
  flush();
  assert.equal(lastRequest()[4], 'approved');
  const s = stock();
  assert.ok(s.includes('44200|Small|Lagos|9|9|0|0'), `Lagos no longer counts it out: ${s}`);
  assert.ok(s.includes('44200|Small|Kano office|5|5|0|0'), `Kano office has it in office: ${s}`);
  const row = ledger().find((r) => r[7] === SECOND);
  assert.equal(row[8], 'returned');
});

test('a hand-out named by two waiting return requests: the second approval moves nothing and says so', async () => {
  // 9006 Big ×2 is still out with EXAMPLE CUSTOMER (the Kano office return above was refused and is still waiting).
  // Two people raise it (the same person's repeat within seconds is merged by the approval gate).
  const raise = async (uid) => {
    await tap('act:return_catalog', uid);
    await tap('crf:type:customer', uid);
    await tap('crf:person:EXAMPLE CUSTOMER', uid);
    await tap('crf:select_all', uid);
    await tap('crf:confirm_items', uid);
    await tap('crf:rtwh:Lagos', uid);
    await tap('crf:submit', uid);
    return lastRequest()[0];
  };
  const first = await raise('777');
  const second = await raise('778');
  assert.notEqual(first, second);
  await approve(first, '778');
  flush();
  assert.ok(stock().includes('9006|Big|Lagos|10|10|0|0'), `back in the office: ${stock()}`);
  const after = stock();
  const reply = await approve(second, '777');
  flush();
  assert.deepEqual(stock(), after, 'the second approval moves nothing');
  assert.match(textOf(reply), /Nothing was returned — already returned earlier/);
  assert.match(textOf(reply), /9006/);
});

test('one item returns and one has no stock row at the return place: the request closes and the note asks for a new return', async () => {
  // Two fresh hand-outs to the same customer: 9006 Big (Lagos only) and 44200 Small (Lagos and Kano office).
  await supply('9006', 'Big', 1, 'EXAMPLE CUSTOMER');
  await supply('44200', 'Small', 1, 'EXAMPLE CUSTOMER');
  await tap('act:return_catalog');
  await tap('crf:type:customer');
  await tap('crf:person:EXAMPLE CUSTOMER');
  await tap('crf:select_all');
  await tap('crf:confirm_items');
  await tap('crf:rtwh:Kano office');
  await tap('crf:submit');
  const req = lastRequest();
  const reply = await approve(req[0]);
  flush();
  assert.equal(lastRequest()[4], 'approved', 'the request closes: one item was returned');
  const text = textOf(reply);
  assert.match(text, /Not returned \(still out\)/);
  assert.match(text, /no catalog stock row for 9006 Big at Kano office\. Add it in Manage Catalog Stock, or raise a new return to Lagos\./);
  assert.doesNotMatch(text, /approve again|reject this request/, 'a closed request is never told to approve again');
  const rows = ledger().filter((r) => r[7] === 'EXAMPLE CUSTOMER');
  assert.equal(rows.find((r) => r[1] === '44200' && r[8] === 'returned') !== undefined, true, '44200 Small came back');
  assert.equal(rows.find((r) => r[1] === '9006' && r[8] === 'active') !== undefined, true, '9006 Big is still out');
});
