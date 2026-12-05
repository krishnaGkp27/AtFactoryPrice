'use strict';

/**
 * CAT-L1 (owner, 05-Dec-2026) — the catalogue screens once stock is kept per
 * LOAD, through the REAL controller with a bot that refuses what Telegram
 * refuses (a button whose text is not a non-empty string, a callback_data
 * over 64 bytes).
 *
 *   - two loads of one design + size at one place: 📦 Supply Catalog asks
 *     "Which load?", the chosen load's row is the one debited, the ledger row
 *     names it (column Q), and ↩️ Return Catalog brings it back to that load;
 *   - one load: no question, and the request says earlier stock ('');
 *   - a chip of an older card chooses nothing;
 *   - 🗂 Manage Catalog Stock changes the row that was tapped and no other,
 *     and a button of a card drawn before the sheet changed changes nothing;
 *   - the admins' card names size, quantity, recipient and load, and a
 *     catalogue supply sits in 🧪 Samples & marketing;
 *   - 📚 By design → With us and With customers name the loads.
 *
 * Every name, place and number below is made up.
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
const inv = (pkg, design, wh) => [pkg, 'IND1', '', design, '1', 1, 30, 'available', wh, 1500, '2026-12-01', '', '', '', '', '', 'fabric', `BAL-${pkg}`, '2026-12-01', '', '', 'Dec26', 'TR'];
const CUST_H = ['CustomerId', 'Name', 'Phone', 'Address', 'Category', 'CreditLimit', 'Outstanding', 'Terms', 'Notes', 'Status', 'CreatedAt', 'UpdatedAt', 'aliases', 'stores', 'first_sale_at'];

const stockRepo = S('repositories/catalogStockRepository');
const ledgerRepo = S('repositories/catalogLedgerRepository');
const mkRepo = S('repositories/marketersRepository');
const T0 = '2026-12-01T00:00:00.000Z';
const LOAD = '05-Dec-2026 · R-4F72A1C3';
const LOAD2 = '05-Dec-2026 · R-9B10C2D4';

const STOCK0 = () => [stockRepo.HEADERS,
  ['9006', 'Big', 'Store One', 4, 4, 0, 0, T0, ''],
  ['9006', 'Big', 'Store One', 9, 9, 0, 0, T0, LOAD],
  ['44200', 'Small', 'Store One', 10, 10, 0, 0, T0, ''],
];
const fake = createFakeSheets({
  Inventory: [INV_H, inv('100', '9006', 'Store One')],
  CatalogStock: STOCK0(),
  CatalogLedger: [ledgerRepo.HEADERS],
  Marketers: [mkRepo.HEADERS, ['MKT-1', 'EXAMPLE MARKETER', '0800', 'Store One', '', '', '', '', 'active', '777', '', '', '2026-11-01']],
  Customers: [CUST_H, ['C1', 'EXAMPLE CUSTOMER', '0801', 'Town', 'Retail', 0, 0, 'COD', '', 'Active', '2026-11-01', '', '', 'Store One', '']],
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
const sessionStore = S('utils/sessionStore');
const approvalCards = S('services/approvalCards');
const inbox = S('flows/approvalsInboxFlow');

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
const texts = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method)).map((c) => c.args.text);
const lastText = (bot) => { const t = texts(bot); return t[t.length - 1]; };
let mid = 100;
async function tap(data, uid = '777') {
  const bot = strictBot();
  mid += 1;
  await controller.handleCallbackQuery(bot, { id: `q-${mid}`, data, from: { id: uid }, message: { chat: { id: uid }, message_id: mid } });
  return bot;
}
async function typed(text, uid = '777') {
  const bot = strictBot();
  mid += 1;
  await controller.handleMessage(bot, { message_id: mid, from: { id: uid, first_name: 'X' }, chat: { id: uid, type: 'private' }, text });
  return bot;
}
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
/** Design | size | place | total | in office | with customers | with marketers | load */
const stock = () => fake._store.get('CatalogStock').slice(1).map((r) => [...r.slice(0, 7), r[8] == null ? '' : r[8]].map(String).join('|'));
const ledger = () => fake._store.get('CatalogLedger').slice(1);
function reset() {
  fake._store.set('CatalogStock', STOCK0());
  fake._store.set('CatalogLedger', [ledgerRepo.HEADERS]);
  fake._store.set('ApprovalQueue', [fake._store.get('ApprovalQueue')[0]]);
  flush();
  sessionStore.clear('777');
}

test('two loads of one design + size at one place: Which load? → the chosen load is debited, the ledger names it, and the return brings it back to that load', async () => {
  reset();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:9006');
  const loads = await tap('csf:sz:Big');
  assert.match(lastText(loads), /🗂 Which load\?/);
  assert.deepEqual(buttons(loads).map((b) => b.text), [
    '🗂 05-Dec-2026 · 9 in office', '🗂 earlier stock · 4 in office', '◀️ Back', '❌ Cancel']);
  const loadChip = chip(loads, '05-Dec-2026');
  assert.match(loadChip, /^csf:ld:[0-9a-f]{4}:05-Dec-2026 · R-4F72A1C3$/, 'the chip carries the load NAME, never a place in a list');

  const qty = await tap(loadChip);
  assert.match(lastText(qty), /✓ Load: 05-Dec-2026\n\n🔢 Select quantity \(9 available\):/, 'the limit is that load\'s number');
  const picker = await tap('csf:qt:5');
  const confirm = await tap(chip(picker, 'EXAMPLE CUSTOMER'));
  assert.match(lastText(confirm), /📘 Size: \*Big\*\n🗂 Load: 05-Dec-2026\n🔢 Quantity: \*5\*/);
  const sent = await tap('csf:submit');
  const req = lastRequest();
  const aj = JSON.parse(req[2]);
  assert.equal(aj.load, LOAD, 'the request names the load');
  // The admins' message: size, quantity, recipient, load.
  const adminMsg = sent.calls.find((c) => c.method === 'sendMessage' && String(c.args.chatId) === '778');
  assert.ok(adminMsg, 'the other admin is told');
  assert.match(adminMsg.args.text, /Quantity: 5/);
  assert.match(adminMsg.args.text, /Load: 05.{0,2}Dec.{0,2}2026 · R.{0,2}4F72/);

  await approve(req[0]);
  flush();
  assert.equal(lastRequest()[4], 'approved');
  assert.deepEqual(stock(), [
    '9006|Big|Store One|4|4|0|0|',
    `9006|Big|Store One|9|4|5|0|${LOAD}`,
    '44200|Small|Store One|10|10|0|0|',
  ], 'only the chosen load\'s row moved');
  const out = ledger().find((r) => r[13] === req[0]);
  assert.ok(out, 'the hand-out is on the ledger');
  assert.equal(out[16], LOAD, 'column Q names the load');

  // ↩️ Return Catalog: the item names its load and goes back to it.
  await tap('act:return_catalog');
  await tap('crf:type:customer');
  const items = await tap('crf:person:EXAMPLE CUSTOMER');
  const itemChip = buttons(items).find((b) => b.callback_data.startsWith('crf:toggle:'));
  assert.match(itemChip.text, /^⬜ 9006 📘Big ×5 \(.+\) · load 05-Dec-2026$/);
  await tap(itemChip.callback_data);
  await tap('crf:confirm_items');
  const conf = await tap('crf:rtwh:Store One');
  assert.match(lastText(conf), /• 9006 📘Big ×5 · load 05-Dec-2026/);
  await tap('crf:submit');
  const ret = lastRequest();
  const card = await approvalCards.buildCardFromActionJSON(JSON.parse(ret[2]));
  assert.match(card, /• 9006 📘 Big ×5 · from Store One · load 05-Dec-2026 · R-4F72/);
  await approve(ret[0]);
  flush();
  assert.equal(lastRequest()[4], 'approved');
  assert.deepEqual(stock(), [
    '9006|Big|Store One|4|4|0|0|',
    `9006|Big|Store One|9|9|0|0|${LOAD}`,
    '44200|Small|Store One|10|10|0|0|',
  ], 'back to the load it came from, the earlier stock untouched');
});

test('one load: no question; the request says earlier stock', async () => {
  reset();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  const qty = await tap('csf:sz:Small');
  assert.doesNotMatch(texts(qty).join('\n'), /Which load|Load:/, 'no load is asked or shown');
  assert.match(lastText(qty), /🔢 Select quantity \(10 available\):/);
  const picker = await tap('csf:qt:2');
  const confirm = await tap(chip(picker, 'EXAMPLE CUSTOMER'));
  assert.doesNotMatch(lastText(confirm), /Load/);
  await tap('csf:submit');
  const aj = JSON.parse(lastRequest()[2]);
  assert.equal(aj.load, '', 'earlier stock');
  const card = await approvalCards.buildCardFromActionJSON(aj);
  assert.equal(card, 'catalog supply\nDesign: 44200\nSize: 📗 Small\nQuantity: 2\nCustomer: EXAMPLE CUSTOMER\nPlace: Store One\nLoad: earlier stock');
  assert.equal(inbox._internals.categoryOf({ actionJSON: aj }), 'samples', 'a catalogue supply sits in 🧪 Samples & marketing');
});

test('a Which-load chip of an older card chooses nothing; a load that ran out is never swapped for another', async () => {
  reset();
  await tap('act:loan_catalog');
  await tap('clf:wh:Store One');
  await tap('clf:dg:9006');
  const loads = await tap('clf:sz:Big');
  const old = chip(loads, '05-Dec-2026');
  // The person goes back and picks another size: the old chip is for 9006 Big.
  await tap('clf:back:design');
  await tap('clf:dg:44200');
  await tap('clf:sz:Small');
  const stale = await tap(old);
  assert.equal(lastText(stale), '⚠️ That button belongs to an older card. Nothing was chosen.');
  assert.equal(sessionStore.get('777').load, '', 'the session keeps its own load');

  // Back to 9006 Big; the chosen load runs out before the tap.
  await tap('clf:back:design');
  await tap('clf:dg:9006');
  const again = await tap('clf:sz:Big');
  const fresh = chip(again, '05-Dec-2026');
  fake._store.get('CatalogStock')[2][4] = 0;
  flush();
  const gone = await tap(fresh);
  assert.match(lastText(gone), /⚠️ That load has no catalogues in the office now\. Nothing was chosen\.$/);
  assert.equal(sessionStore.get('777').load, undefined, 'earlier stock was not taken in its place');
});

test('a hand-typed load name too long for a button rides as a fingerprint and still picks that load', async () => {
  reset();
  const LONG = 'Container from the second supplier, delivered by road on a Sunday';
  fake._store.get('CatalogStock').push(['9006', 'Big', 'Store One', 2, 2, 0, 0, T0, LONG]);
  flush();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:9006');
  const loads = await tap('csf:sz:Big');
  const data = chip(loads, 'second supplier');
  assert.match(data, /^csf:lf:[0-9a-f]{4}:[0-9a-f]{8}$/);
  const qty = await tap(data);
  assert.match(lastText(qty), /\(2 available\)/);
  assert.equal(sessionStore.get('777').load, LONG);
});

test('the admins\' card for a request raised before loads says no load was chosen', async () => {
  const card = await approvalCards.buildCardFromActionJSON({ action: 'catalog_loan', design: '9006', catalogSize: 'Big', quantity: 1, recipientName: 'EXAMPLE MARKETER', warehouse: 'Store One' });
  assert.equal(card, 'catalog loan\nDesign: 9006\nSize: 📘 Big\nQuantity: 1\nMarketer: EXAMPLE MARKETER\nPlace: Store One\nLoad: not chosen (raised before loads)');
});

/* ── 🗂 Manage Catalog Stock ────────────────────────────────────────── */

const listRows = (bot) => buttons(bot).filter((b) => b.callback_data.startsWith('cms:e:'));

test('Manage Catalog Stock: one line per row with its load; ± and Set exact change the tapped row and no other', async () => {
  reset();
  const list = await tap('cms:list');
  assert.deepEqual(listRows(list).map((b) => b.text), [
    '📘 9006 Big · Store One · 05-Dec-2026 — 9 in',
    '📘 9006 Big · Store One · earlier stock — 4 in',
    '📗 44200 Small · Store One — 10 in',
  ], 'a design + size + place with earlier stock alone reads as it always did');
  const loadRow = listRows(list)[0].callback_data;
  assert.match(loadRow, /^cms:e:3:[0-9a-f]{8}$/, 'the sheet row and a fingerprint of its key');

  const card = await tap(loadRow);
  assert.match(lastText(card), /^📘 \*9006 — Big\*\n🏭 Store One\n🗂 Load: 05-Dec-2026\n\n📦 In office: \*9\*/);
  await tap(chip(card, 'Remove -1'));
  flush();
  assert.deepEqual(stock(), [
    '9006|Big|Store One|4|4|0|0|',
    `9006|Big|Store One|8|8|0|0|${LOAD}`,
    '44200|Small|Store One|10|10|0|0|',
  ]);
  const card2 = await tap(loadRow);
  await tap(chip(card2, 'Set exact'));
  const done = await typed('3');
  flush();
  assert.match(lastText(done), /^✅ Updated \*9006 Big\* at \*Store One\* · 05-Dec-2026 — in-office: \*3\*$/);
  assert.deepEqual(stock(), [
    '9006|Big|Store One|4|4|0|0|',
    `9006|Big|Store One|3|3|0|0|${LOAD}`,
    '44200|Small|Store One|10|10|0|0|',
  ], 'the earlier-stock row of the same design + size + place is untouched');
});

test('Manage Catalog Stock: a button of a card drawn before the sheet changed changes nothing and says so', async () => {
  reset();
  const card = await tap(listRows(await tap('cms:list'))[0].callback_data);
  const minus = chip(card, 'Remove -1');
  const setq = chip(card, 'Set exact');
  // Someone inserts a row at the top of the sheet: every row moves down one.
  const st = fake._store.get('CatalogStock');
  st.splice(1, 0, ['7001', 'Big', 'Store One', 1, 1, 0, 0, T0, '']);
  flush();
  const before = stock();
  const moved = await tap(minus);
  assert.equal(lastText(moved), '⚠️ The sheet changed. Open the list again. Nothing was changed.');
  assert.equal(lastText(await tap(setq)), '⚠️ The sheet changed. Open the list again. Nothing was changed.');
  flush();
  assert.deepEqual(stock(), before, 'no row changed: the row now at that number is another row');
});

test('Manage Catalog Stock: the Summary names the loads; ➕ Add goes to earlier stock and says so', async () => {
  reset();
  const sum = await tap('cms:summary');
  // (in the sheet's own order, as before)
  assert.match(lastText(sum), /📘 9006 Big · earlier stock: 4 in \/ 0 out\n {2}📘 9006 Big · 05-Dec-2026: 9 in \/ 0 out/);
  assert.match(lastText(sum), /📗 44200 Small: 10 in \/ 0 out/);
  await tap('act:manage_catalog_stock');
  await tap('cms:add');
  await tap('cms:adg:9006');
  await tap('cms:asz:Big');
  const q = await tap('cms:awh:Store One');
  assert.match(lastText(q), /_Existing stock: 4 in office_\n\n_This adds to earlier stock\. A new load comes only from 📥 Catalogue Entry\._$/);
  await tap('cms:aqt:5');
  flush();
  assert.deepEqual(stock(), [
    '9006|Big|Store One|9|9|0|0|',
    `9006|Big|Store One|9|9|0|0|${LOAD}`,
    '44200|Small|Store One|10|10|0|0|',
  ]);
});

/* ── the tracker ─────────────────────────────────────────────────────── */

test('By design: With us lists the loads of a place that holds a named load; With customers names a holding\'s load; two loads of one day add R-XXXX', async () => {
  reset();
  fake._store.get('CatalogStock').push(['9006', 'Small', 'Store One', 2, 1, 1, 0, T0, LOAD2]);
  fake._store.set('CatalogLedger', [ledgerRepo.HEADERS,
    ['CLG-1', '9006', 'Small', 'Store One', 1, 'supply', 'customer', 'EXAMPLE CUSTOMER', 'active', '2026-12-05', '', '', 'Admin Two', 'R-1', '', '2026-12-05', LOAD2],
  ]);
  flush();
  const us = await tap('ctr:dv:u:9006');
  assert.match(lastText(us),
    /🏬 Store One — \*14\*\n05-Dec-2026 · R-4F72 — 📘 Big ×9\n05-Dec-2026 · R-9B10 — 📗 Small ×1\nearlier stock — 📘 Big ×4/);
  const held = await tap('ctr:dv:c:0:9006');
  assert.match(lastText(held), /EXAMPLE CUSTOMER \(1\)\n📗 Small ×1 \(05-Dec-2026\)$/);
  // The older tracker views name it too.
  const cust = await tap('ctr:cust:EXAMPLE CUSTOMER');
  assert.match(lastText(cust), /• 9006 📗Small ×1 \(since .+\) · load 05-Dec-2026/);
});

test('Stock Overview adds the loads of a size up (it kept the last row\'s number before)', async () => {
  reset();
  const v = await tap('ctr:stk_wh:Store One');
  assert.match(lastText(v), /📋 \*9006\*\n {2}📘Big: 13 office \/ 0 cust \/ 0 mkt/);
});

/* ── CAT-L1 review: older cards, hand-typed load names ─────────────── */

test('F3: while Which load? is on screen, an older card\'s quantity, Custom, Back-to-quantity or recipient chip chooses nothing; Submit raises nothing', async () => {
  reset();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:9006');
  await tap('csf:sz:Big');
  assert.equal(sessionStore.get('777').step, 'load');
  for (const data of ['csf:qt:2', 'csf:qt:__custom__', 'csf:back:qty', 'csf:back:customer', 'csf:cu:EXAMPLE CUSTOMER']) {
    const bot = await tap(data);
    assert.match(lastText(bot), /🗂 Which load\?/, `${data} draws the load step again`);
    const s = sessionStore.get('777');
    assert.equal(s.step, 'load', data);
    assert.equal(s.load, undefined, `${data}: no load was chosen`);
    assert.equal(s.quantity, undefined, `${data}: no quantity was taken`);
    assert.equal(s.recipientName, undefined, `${data}: no recipient was taken`);
  }
  // A typed quantity arriving with no load decided.
  const s = sessionStore.get('777');
  s.step = 'qty_custom'; sessionStore.set('777', s);
  const t = await typed('3');
  assert.match(lastText(t), /🗂 Which load\?/);
  assert.equal(sessionStore.get('777').quantity, undefined);

  // The backstop: an older card's Submit, the session filled by hand as an older card would have left it.
  const s2 = sessionStore.get('777');
  Object.assign(s2, { quantity: 2, recipientName: 'EXAMPLE CUSTOMER' }); sessionStore.set('777', s2);
  const sub = await tap('csf:submit');
  assert.equal(queueRows().length, 0, 'nothing was raised');
  assert.ok(texts(sub).some((x) => /That card is an older one\. Nothing was sent\./.test(x)), texts(sub).join(' / '));
  assert.match(lastText(sub), /🗂 Which load\?/);

  // Loan to Marketer: the same.
  reset();
  await tap('act:loan_catalog');
  await tap('clf:wh:Store One');
  await tap('clf:dg:9006');
  await tap('clf:sz:Big');
  const loan = await tap('clf:qt:1');
  assert.match(lastText(loan), /🗂 Which load\?/);
  assert.equal(sessionStore.get('777').quantity, undefined);
});

test('F3: with one load an older quantity chip before the size settles that load first; nothing is chosen for the person', async () => {
  reset();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  await tap('csf:sz:Small');
  await tap('csf:back:size'); // the size is asked again: no load is decided
  const bot = await tap('csf:qt:2');
  assert.match(lastText(bot), /📏 Select size:$/);
  assert.equal(sessionStore.get('777').quantity, undefined);
});

test('F4: a Load cell typed by hand as "-" has its own chip, never earlier stock\'s', async () => {
  reset();
  fake._store.get('CatalogStock').push(['9006', 'Big', 'Store One', 6, 6, 0, 0, T0, '-']);
  flush();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:9006');
  const loads = await tap('csf:sz:Big');
  const dash = buttons(loads).find((b) => /^🗂 - · 6 in office$/.test(b.text));
  const earlier = chip(loads, 'earlier stock');
  assert.ok(dash, buttons(loads).map((b) => b.text).join(' | '));
  assert.notEqual(dash.callback_data, earlier, 'two loads, two chips');
  const qty = await tap(dash.callback_data);
  assert.match(lastText(qty), /\(6 available\)/);
  assert.equal(sessionStore.get('777').load, '-');
});

test('F5: the confirm card draws any load name: no bold around the escaped name', async () => {
  reset();
  fake._store.get('CatalogStock').push(['9006', 'Big', 'Store One', 3, 3, 0, 0, T0, 'Dec_batch *2*']);
  flush();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:9006');
  const loads = await tap('csf:sz:Big');
  await tap(chip(loads, 'Dec_batch'));
  const picker = await tap('csf:qt:1');
  const confirm = await tap(chip(picker, 'EXAMPLE CUSTOMER'));
  assert.match(lastText(confirm), /\n🗂 Load: Dec\\_batch \\\*2\\\*\n🔢 Quantity: \*1\*/);
});

test('a design or a place chosen from an older card unsettles the load decided for the earlier one: no hand-out is raised until Which load? is answered', async () => {
  reset();
  // 44200 Small has earlier stock only: no question, the load is settled as earlier stock.
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  await tap('csf:sz:Small');
  await tap('csf:qt:2');
  await tap('csf:cu:EXAMPLE CUSTOMER');
  assert.equal(sessionStore.get('777').load, '');

  // An older card's design chip: 9006 Big holds earlier stock AND a named load.
  const size = await tap('csf:dg:9006');
  let s = sessionStore.get('777');
  assert.equal(s.design, '9006');
  for (const k of ['catalogSize', 'load', 'quantity', 'recipientName', 'availableQty']) assert.equal(s[k], undefined, `${k} of the earlier design is forgotten`);
  assert.doesNotMatch(lastText(size), /Quantity|EXAMPLE CUSTOMER/, 'the card no longer carries the earlier quantity or customer');

  // Older Submit, quantity and recipient chips now raise and choose nothing.
  const sub = await tap('csf:submit');
  assert.equal(queueRows().length, 0, 'nothing was raised');
  assert.ok(texts(sub).some((x) => /That card is an older one\. Nothing was sent\./.test(x)), texts(sub).join(' / '));
  for (const data of ['csf:qt:2', 'csf:cu:EXAMPLE CUSTOMER', 'csf:back:customer']) {
    await tap(data);
    s = sessionStore.get('777');
    assert.equal(s.quantity, undefined, `${data}: no quantity`);
    assert.equal(s.recipientName, undefined, `${data}: no recipient`);
    assert.equal(s.load, undefined, `${data}: no load`);
  }
  assert.equal(queueRows().length, 0);

  // The size, then the question that was owed.
  const ask = await tap('csf:sz:Big');
  assert.match(lastText(ask), /🗂 Which load\?/);
  assert.equal(sessionStore.get('777').step, 'load');

  // An older card's place chip forgets the design too.
  await tap('csf:wh:Store One');
  s = sessionStore.get('777');
  for (const k of ['design', 'catalogSize', 'load', 'quantity', 'recipientName']) assert.equal(s[k], undefined, `${k} is forgotten with the place`);
  const sub2 = await tap('csf:submit');
  assert.equal(queueRows().length, 0, 'still nothing raised');
  assert.ok(texts(sub2).some((x) => /Nothing was sent/.test(x)));

  // A typed design does the same as a design chip.
  reset();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  await tap('csf:sz:Small');
  await tap('csf:qt:2');
  const st = sessionStore.get('777');
  st.step = 'design_freetext'; sessionStore.set('777', st);
  await typed('9006');
  s = sessionStore.get('777');
  assert.equal(s.design, '9006');
  assert.equal(s.load, undefined);
  assert.equal(s.quantity, undefined);
});

test('Submit sends only from the confirm card with everything decided: an older Submit or recipient chip raises nothing and no request lacks a quantity or a recipient', async () => {
  reset();
  // A confirm card for 44200 Small is left on screen ...
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  await tap('csf:sz:Small');
  await tap('csf:qt:2');
  await tap('csf:cu:EXAMPLE CUSTOMER');
  assert.equal(sessionStore.get('777').step, 'confirm');
  // ... the door is opened again and walked to the quantity screen ...
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  await tap('csf:sz:Small');
  assert.equal(sessionStore.get('777').step, 'quantity');
  // ... and the first card's Submit is tapped: no quantity and no recipient were chosen here.
  const sub = await tap('csf:submit');
  assert.equal(queueRows().length, 0, 'nothing was raised');
  assert.ok(texts(sub).some((x) => /That card is an older one\. Nothing was sent\./.test(x)), texts(sub).join(' / '));
  assert.match(lastText(sub), /Select quantity/, 'the quantity step, which is owed, is drawn');

  // An older recipient chip before a quantity: the quantity step, no recipient taken.
  const rc = await tap('csf:cu:EXAMPLE CUSTOMER');
  assert.equal(sessionStore.get('777').recipientName, undefined);
  assert.match(lastText(rc), /Select quantity/);

  // An older quantity chip asking for more than this load holds.
  const big = await tap('csf:qt:50');
  assert.equal(sessionStore.get('777').quantity, undefined);
  assert.match(lastText(big), /Select quantity/);

  // The ordinary path still sends, once, with every field.
  await tap('csf:qt:2');
  await tap('csf:cu:EXAMPLE CUSTOMER');
  await tap('csf:submit');
  assert.equal(queueRows().length, 1);
  const aj = JSON.parse(lastRequest()[2]);
  assert.deepEqual([aj.design, aj.catalogSize, aj.warehouse, aj.quantity, aj.recipientName, aj.load], ['44200', 'Small', 'Store One', 2, 'EXAMPLE CUSTOMER', '']);
});

test('a size chip and Submit handled at the same time: nothing is sent while the loads of that size are being read', async () => {
  reset();
  await tap('act:supply_catalog');
  await tap('csf:wh:Store One');
  await tap('csf:dg:44200');
  await tap('csf:sz:Small');
  await tap('csf:qt:1');
  await tap('csf:cu:EXAMPLE CUSTOMER');
  assert.equal(sessionStore.get('777').step, 'confirm');
  // The server handles two taps of one person at the same time. Hold the read
  // of the loads, tap a size chip, and tap Submit while that read is in flight.
  const orig = stockRepo.findAtPlaceFresh;
  let release; const gate = new Promise((r) => { release = r; });
  stockRepo.findAtPlaceFresh = async (...a) => { await gate; return orig(...a); };
  const tick = () => new Promise((r) => setImmediate(r));
  let sub;
  try {
    const sizeTap = tap('csf:sz:Small');
    await tick(); await tick();
    const s = sessionStore.get('777');
    assert.equal(s.step, 'size', 'while the loads are read the stored session is at the size step');
    assert.equal(s.load, undefined, 'and holds no load');
    assert.equal(s.quantity, undefined, 'no quantity');
    assert.equal(s.recipientName, undefined, 'no recipient');
    const subTap = tap('csf:submit');
    await tick(); await tick();
    assert.equal(queueRows().length, 0, 'nothing was raised while the read was in flight');
    release();
    sub = await subTap;
    await sizeTap;
  } finally { stockRepo.findAtPlaceFresh = orig; release(); }
  assert.ok(texts(sub).some((x) => /Nothing was sent/.test(x)), texts(sub).join(' / '));
  assert.equal(queueRows().length, 0, 'and nothing after it');
});

test('Register New Marketer says what is true: the loan is not resumed by the bot', async () => {
  reset();
  await tap('act:loan_catalog');
  await tap('clf:wh:Store One');
  await tap('clf:dg:44200');
  await tap('clf:sz:Small');
  await tap('clf:qt:1');
  const card = await tap('clf:newmkt');
  assert.match(lastText(card), /Once the marketer is approved, open 📋 Loan to Marketer again\./);
  assert.doesNotMatch(lastText(card), /will resume/);
});
