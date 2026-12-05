'use strict';

/**
 * CAT-H1 — sample catalogues BY DESIGN, through the REAL controller:
 * the tile → the design list → one design → With us / With customers.
 *
 * Owner, 04-Dec-2026, pointing at the Supply Request design screen and the
 * Stock by shade card: "I want to see the sample catalogue same like the
 * picture above to know the quantity of each catalogue remaining with us.
 * Once I select the design it show 2 option. 1. With us → Office / store /
 * warehouse (details). 2. With customer (registered) … just design with
 * customer and the quantity with size they hold."
 *
 * Also pinned here, FIX-CATLEDGER: an approved catalogue supply used to
 * write its ledger row with no id, size, recipient or date, so the bot
 * could never say who held a catalogue. The row is complete now, and the
 * supplies approved before the fix are named from their requests.
 *
 * Every design, place and name below is made up.
 */

process.env.ADMIN_IDS = '777,888';
process.env.EMPLOYEE_IDS = '';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeBot } = require('../helpers/fakeBot');
const { createFakeSheets } = require('../helpers/fakeSheets');
const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
const { cb } = require('../helpers/charFixture');

const A = '777';

const STOCK_H = ['Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'];
const LEDGER_H = ['LedgerId', 'Design', 'CatalogSize', 'Warehouse', 'Quantity', 'Action', 'RecipientType', 'RecipientName', 'Status', 'DateOut', 'DateReturned', 'RequestedBy', 'ApprovedBy', 'ApprovalRequestId', 'Notes', 'CreatedAt'];
const QUEUE_H = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];

/** 7001: copies in two places, with three customers and a marketer. Ten more designs to cross a page. */
function stockRows() {
  const rows = [
    ['7001', 'Big', 'Store One', 6, 3, 3, 0, ''], ['7001', 'Small', 'Store One', 2, 1, 1, 0, ''], ['7001', 'Big', 'Office Two', 3, 2, 0, 1, ''],
    ['7002', 'Big', 'Store One', 9, 9, 0, 0, ''],
  ];
  for (let i = 1; i <= 9; i += 1) rows.push([`71${i}0`, 'Big', 'Store One', 4, 4 - (i % 3), i % 3, 0, '']);
  return rows;
}
const LEDGER = [
  // Written after the fix: the bot can read it.
  ['CLG-1', '7001', 'Big', 'Store One', 1, 'supply', 'customer', 'Third Buyer', 'active', '2026-12-01T09:00:00.000Z', '', '4242', '777', 'R-3', '', '2026-12-01T09:00:00.000Z'],
  ['CLG-2', '7001', 'Big', 'Office Two', 1, 'loan', 'marketer', 'Field One', 'active', '2026-11-20T09:00:00.000Z', '', '4242', '777', 'R-4', '', '2026-11-20T09:00:00.000Z'],
  // Written before the fix: no id, no size, no name. The bot cannot read these.
  ['', '7001', '', 'Store One', 2, 'supply', '', '', 'active', '', '', '', '', '', '', '2026-07-15T10:00:00.000Z'],
  ['', '7001', '', 'Store One', 1, 'supply', '', '', 'active', '', '', '', '', '', '', '2026-08-06T10:00:00.000Z'],
];
const q = (id, aj, status, resolved) => [id, '4242', JSON.stringify(aj), 'x', status, resolved, resolved, 'Admin One'];
const QUEUE = [
  q('R-1', { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 2, recipientName: 'First_Buyer' }, 'approved', '2026-07-15T10:00:00.000Z'),
  q('R-2', { action: 'catalog_supply', design: '7001', catalogSize: 'Small', warehouse: 'Store One', quantity: 1, recipientName: 'Second Buyer' }, 'approved', '2026-08-06T10:00:00.000Z'),
  q('R-3', { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 1, recipientName: 'Third Buyer' }, 'approved', '2026-12-01T09:00:00.000Z'),
  q('R-4', { action: 'catalog_loan', design: '7001', catalogSize: 'Big', warehouse: 'Office Two', quantity: 1, recipientName: 'Field One' }, 'approved', '2026-11-20T09:00:00.000Z'),
  q('R-5', { action: 'catalog_supply', design: '7001', catalogSize: 'Big', warehouse: 'Store One', quantity: 4, recipientName: 'Refused Buyer' }, 'rejected', '2026-09-01T09:00:00.000Z'),
];

const sheets = createFakeSheets({
  CatalogStock: [STOCK_H, ...stockRows()], CatalogLedger: [LEDGER_H, ...LEDGER], ApprovalQueue: [QUEUE_H, ...QUEUE],
});
installFakeSheets(sheets);
installFakeIntent(() => ({ action: 'check', confidence: 0.1 }));
const controller = loadController();
const sessionStore = require(path.join(SRC, 'utils/sessionStore'));
const catalogStockRepo = require(path.join(SRC, 'repositories/catalogStockRepository'));
const catalogLedgerRepo = require(path.join(SRC, 'repositories/catalogLedgerRepository'));

function reset({ stock = stockRows(), ledger = LEDGER, queue = QUEUE } = {}) {
  sheets._store.set('CatalogStock', [STOCK_H, ...stock]);
  sheets._store.set('CatalogLedger', [LEDGER_H, ...ledger]);
  sheets._store.set('ApprovalQueue', [QUEUE_H, ...queue]);
  catalogStockRepo.invalidateCache();
  catalogLedgerRepo.invalidateCache();
  sessionStore.clear(A);
}
const drawn = (bot) => bot.calls.filter((c) => ['sendMessage', 'editMessageText'].includes(c.method));
const last = (bot) => {
  const c = drawn(bot).pop();
  const kb = (c.args.opts && c.args.opts.reply_markup && c.args.opts.reply_markup.inline_keyboard) || [];
  return { method: c.method, text: c.args.text || '', rows: kb.map((r) => r.map((b) => `${b.text}|${b.callback_data}`)) };
};
const tap = (bot, data) => controller.handleCallbackQuery(bot, cb(data, A, 1001));

test('the tile opens on the design list: with us / total per design, eight a page, the supply request\'s own More row', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  const s = last(bot);
  assert.equal(s.text,
    '📚 *Sample catalogues* · 🏬 All places\n'
    + '📊 42 / 56 _(with us / total)_\n\n'
    + 'Select design (1–8 of 11):');
  assert.deepEqual(s.rows, [
    ['7002 (9 / 9)|ctr:dv:d:7002'],
    ['7001 (6 / 11)|ctr:dv:d:7001'],
    ['7130 (4 / 4)|ctr:dv:d:7130'],
    ['7160 (4 / 4)|ctr:dv:d:7160'],
    ['7190 (4 / 4)|ctr:dv:d:7190'],
    ['7110 (3 / 4)|ctr:dv:d:7110'],
    ['7140 (3 / 4)|ctr:dv:d:7140'],
    ['7170 (3 / 4)|ctr:dv:d:7170'],
    ['More (3) ➡️|ctr:dv:l:1'],
    ['📊 More views|ctr:back', '🏠 Back to menu|act:__back__'],
  ]);
  assert.equal(drawn(bot).length, 1, 'the menu message becomes the list: nothing second is sent');

  await tap(bot, 'ctr:dv:l:1');
  const p2 = last(bot);
  assert.match(p2.text, /Select design \(9–11 of 11\):$/);
  assert.deepEqual(p2.rows, [
    ['7120 (2 / 4)|ctr:dv:d:7120'], ['7150 (2 / 4)|ctr:dv:d:7150'], ['7180 (2 / 4)|ctr:dv:d:7180'],
    ['⬅️ Prev|ctr:dv:l:0'],
    ['📊 More views|ctr:back', '🏠 Back to menu|act:__back__'],
  ]);
  assert.equal(p2.method, 'editMessageText', 'a page is drawn in place');

  // An old button for a page that no longer exists lands on the last page.
  await tap(bot, 'ctr:dv:l:99');
  assert.match(last(bot).text, /Select design \(9–11 of 11\):$/);
});

test('a list that fits one page has no page note and no More row', async () => {
  reset({ stock: stockRows().slice(0, 4) });
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  const s = last(bot);
  assert.match(s.text, /\n\nSelect design:$/);
  assert.deepEqual(s.rows, [
    ['7002 (9 / 9)|ctr:dv:d:7002'], ['7001 (6 / 11)|ctr:dv:d:7001'],
    ['📊 More views|ctr:back', '🏠 Back to menu|act:__back__'],
  ]);
});

test('one design: the two options (a third only when a marketer holds a copy), then back to the page the person left', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:dv:l:1');
  await tap(bot, 'ctr:dv:d:7001');
  assert.deepEqual(last(bot), {
    method: 'editMessageText',
    text: '📚 *7001* — sample catalogue\n📊 6 / 11 _(with us / total)_',
    rows: [
      ['🏬 With us (6)|ctr:dv:u:7001'],
      ['👤 With customers (4)|ctr:dv:c:0:7001'],
      ['🧑‍💼 With marketers (1)|ctr:dv:m:0:7001'],
      ['⬅️ Designs|ctr:dv:ls', '🏠 Back to menu|act:__back__'],
    ],
  });
  await tap(bot, 'ctr:dv:ls');
  assert.match(last(bot).text, /Select design \(9–11 of 11\):$/, 'Designs returns to page 2');

  await tap(bot, 'ctr:dv:d:7002');
  assert.deepEqual(last(bot).rows, [
    ['🏬 With us (9)|ctr:dv:u:7002'],
    ['👤 With customers (0)|ctr:dv:c:0:7002'],
    ['⬅️ Designs|ctr:dv:ls', '🏠 Back to menu|act:__back__'],
  ], 'no marketer holds 7002: two options only');
});

test('With us: one block per office / store / warehouse, with its sizes', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:dv:u:7001');
  assert.deepEqual(last(bot), {
    method: 'editMessageText',
    text: '📚 *7001* — with us\n'
      + '🏬 *6* catalogues · 2 places\n\n'
      + '🏬 Store One — *4*\n📘 Big ×3 · 📗 Small ×1\n\n'
      + '🏬 Office Two — *2*\n📘 Big ×2',
    rows: [['⬅️ 7001|ctr:dv:d:7001', '⬅️ Designs|ctr:dv:ls'], ['🏠 Back to menu|act:__back__']],
  });
});

test('With customers: who holds it, since when, how many and which size; supplies approved before the fix are named from their requests', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:dv:c:0:7001');
  assert.deepEqual(last(bot), {
    method: 'editMessageText',
    text: '📚 *7001* — with customers\n'
      + '👤 *4* catalogues · 3 customers\n\n'
      + '15-Jul-26 — First\\_Buyer (2)\n📘 Big ×2\n\n'
      + '06-Aug-26 — Second Buyer (1)\n📗 Small ×1\n\n'
      + '01-Dec-26 — Third Buyer (1)\n📘 Big ×1',
    rows: [['⬅️ 7001|ctr:dv:d:7001', '⬅️ Designs|ctr:dv:ls'], ['🏠 Back to menu|act:__back__']],
  });
  assert.ok(!/Refused Buyer/.test(last(bot).text), 'a rejected request supplied nothing');

  await tap(bot, 'ctr:dv:m:0:7001');
  assert.equal(last(bot).text, '📚 *7001* — with marketers\n🧑‍💼 *1* catalogue · 1 marketer\n\n20-Nov-26 — Field One (1)\n📘 Big ×1');

  await tap(bot, 'ctr:dv:c:0:7002');
  assert.equal(last(bot).text, '📚 *7002* — with customers\n\n_No customer is named as holding this catalogue._');
});

test('when the stock sheet and the names disagree, the card says so', async () => {
  // The stock sheet says 4 with customers; only one supply is on record.
  reset({ queue: [QUEUE[2]], ledger: [LEDGER[0]] });
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:dv:c:0:7001');
  const t = last(bot).text;
  assert.match(t, /👤 \*1\* catalogue · 1 customer\n\n01-Dec-26 — Third Buyer \(1\)\n📘 Big ×1/);
  assert.match(t, /\n\nℹ️ The stock sheet counts \*4\* with customers; \*1\* is named here\.$/);
});

test('a design that is no longer in the stock sheet says so, and offers the way back', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:dv:d:9999');
  assert.deepEqual(last(bot), {
    method: 'editMessageText',
    text: '📚 *9999*\n\n_No catalogue stock is recorded for this design any more._',
    rows: [['⬅️ Designs|ctr:dv:ls'], ['🏠 Back to menu|act:__back__']],
  });
});

test('no catalogue stock at all: one line and the way to add it', async () => {
  reset({ stock: [] });
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  assert.equal(last(bot).text, '📚 *Sample catalogues*\n\n_No catalogue stock is recorded yet. Add it in 🗂 Manage Catalog Stock._');
  assert.deepEqual(last(bot).rows, [['📊 More views|ctr:back'], ['🏠 Back to menu|act:__back__']]);
});

test('More views is the tracker\'s menu, with By Design first', async () => {
  reset();
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:back');
  const s = last(bot);
  assert.equal(s.text, '📊 *Catalog Tracker*\n\nSelect a view:');
  assert.deepEqual(s.rows.slice(0, 6).map((r) => r[0]), [
    '📚 By Design|ctr:dv:l:0', '📦 Stock Overview|ctr:stock', '👤 By Customer|ctr:customers',
    '🧑‍💼 By Marketer|ctr:marketers', '📋 Marketer Profiles|ctr:profiles', '🕐 Recent Activity|ctr:recent',
  ]);
  await tap(bot, 'ctr:dv:l:0');
  assert.match(last(bot).text, /^📚 \*Sample catalogues\*/);
});

test('FIX-CATLEDGER: an approved supply writes a ledger row the bot can read, and the customer shows under With customers', async () => {
  reset({
    stock: [['7300', 'Big', 'Store One', 5, 5, 0, 0, '']],
    ledger: [],
    queue: [['R-NEW', '4242', JSON.stringify({ action: 'catalog_supply', design: '7300', catalogSize: 'Big', warehouse: 'Store One', quantity: 2, recipientType: 'customer', recipientName: 'New Buyer' }), 'x', 'pending', '2026-12-04T10:00:00.000Z', '', '']],
  });
  const inventoryService = require(path.join(SRC, 'services/inventoryService'));
  const res = await inventoryService.executeApprovedAction('R-NEW', A, {});
  assert.equal(res.ok, true, res.message);

  const raw = (await sheets.readRange('CatalogLedger', 'A2:P'))[0];
  assert.match(raw[0], /^CLG-\d{8}-[0-9A-F]{8}$/, 'the row has an id');
  // CAT-L1 — the ledger row is now part of ONE write with the numbers, its cells stored exactly
  // (a design that is a plain whole number as that number, as the sheet holds it).
  assert.deepEqual([String(raw[1]), raw[2], raw[3], Number(raw[4]), raw[5], raw[6], raw[7], raw[8]],
    ['7300', 'Big', 'Store One', 2, 'supply', 'customer', 'New Buyer', 'active']);
  assert.ok(raw[9], 'the day it went out');
  assert.deepEqual([raw[11], raw[12], raw[13]], ['4242', A, 'R-NEW'], 'who asked, who approved, which request');

  catalogLedgerRepo.invalidateCache();
  catalogStockRepo.invalidateCache();
  const active = await catalogLedgerRepo.findActive('New Buyer', 'customer');
  assert.equal(active.length, 1, 'the bot reads it back (so it can be returned)');

  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  assert.deepEqual(last(bot).rows[0], ['7300 (3 / 5)|ctr:dv:d:7300']);
  await tap(bot, 'ctr:dv:c:0:7300');
  const t = last(bot).text;
  assert.match(t, /👤 \*2\* catalogues · 1 customer\n\n\d{2}-[A-Z][a-z]{2}-\d{2} — New Buyer \(2\)\n📘 Big ×2$/);
  assert.ok(!t.includes('ℹ️'), 'the stock sheet and the names agree: counted once, not twice');
});

/* ── review, 04-Dec: a sheet that could not be read is not an empty sheet ── */

const sheetsClient = require(path.join(SRC, 'repositories/sheetsClient'));
/** While `fn` runs, the data read of one sheet fails (a quota refusal, a 503). */
async function unread(sheetName, fn) {
  const orig = sheetsClient.readRange;
  sheetsClient.readRange = async (name, range, ...rest) => {
    if (name === sheetName && /^A2:/.test(String(range))) throw new Error('Quota exceeded');
    return orig(name, range, ...rest);
  };
  catalogStockRepo.invalidateCache();
  catalogLedgerRepo.invalidateCache();
  try {
    return await fn();
  } finally {
    sheetsClient.readRange = orig;
    catalogStockRepo.invalidateCache();
    catalogLedgerRepo.invalidateCache();
  }
}

test('the ledger cannot be read: nobody is named (a returned catalogue is NOT shown as still out), the card says why, and Try again reads it', async () => {
  // Supplied after the fix, then given back: the ledger row says "returned".
  const stock = [['8001', 'Big', 'Store One', 5, 5, 0, 0, '']];
  const ledger = [['CLG-9', '8001', 'Big', 'Store One', 2, 'supply', 'customer', 'Gone Buyer', 'returned', '2026-12-01T09:00:00.000Z', '2026-12-03T09:00:00.000Z', '4242', '777', 'R-9', '', '2026-12-01T09:00:00.000Z']];
  const queue = [q('R-9', { action: 'catalog_supply', design: '8001', catalogSize: 'Big', warehouse: 'Store One', quantity: 2, recipientName: 'Gone Buyer' }, 'approved', '2026-12-01T09:00:00.000Z')];
  reset({ stock, ledger, queue });
  const bot = createFakeBot();
  await tap(bot, 'act:catalog_tracker');
  await tap(bot, 'ctr:dv:c:0:8001');
  assert.equal(last(bot).text, '📚 *8001* — with customers\n\n_No customer is named as holding this catalogue._', 'a healthy read: it came back');

  await unread('CatalogLedger', async () => {
    await tap(bot, 'ctr:dv:c:0:8001');
    const s = last(bot);
    assert.equal(s.text, '📚 *8001* — with customers\n\n'
      + '⚠️ The catalogue ledger could not be read just now, so nobody is named here.\n'
      + 'The stock sheet counts *0* with customers. Tap 🔄 Try again in a minute.');
    assert.ok(!/Gone Buyer/.test(s.text), 'the returned catalogue is not shown as held');
    assert.deepEqual(s.rows, [
      ['🔄 Try again|ctr:dv:c:0:8001'],
      ['⬅️ 8001|ctr:dv:d:8001', '⬅️ Designs|ctr:dv:ls'],
      ['🏠 Back to menu|act:__back__'],
    ]);
    // The design card still opens: its figures are the stock sheet's.
    await tap(bot, 'ctr:dv:d:8001');
    assert.equal(last(bot).text, '📚 *8001* — sample catalogue\n📊 5 / 5 _(with us / total)_');
  });

  await tap(bot, 'ctr:dv:c:0:8001');
  assert.equal(last(bot).text, '📚 *8001* — with customers\n\n_No customer is named as holding this catalogue._', 'read again once the sheet answers');
});

test('the stock sheet cannot be read: no screen says "no catalogue stock is recorded"; each offers Try again', async () => {
  reset();
  const bot = createFakeBot();
  await unread('CatalogStock', async () => {
    await tap(bot, 'act:catalog_tracker');
    const list = last(bot);
    assert.equal(list.text, '📚 *Sample catalogues*\n\n⚠️ The catalogue stock sheet could not be read just now, so nothing is shown. Tap 🔄 Try again in a minute.');
    assert.deepEqual(list.rows, [['🔄 Try again|ctr:dv:l:0'], ['📊 More views|ctr:back', '🏠 Back to menu|act:__back__']]);
    assert.ok(!/No catalogue stock is recorded/.test(list.text));

    await tap(bot, 'ctr:dv:d:7001');
    assert.deepEqual(last(bot).rows[0], ['🔄 Try again|ctr:dv:d:7001']);
    assert.ok(!/any more/.test(last(bot).text), 'not "no stock is recorded for this design any more"');
    await tap(bot, 'ctr:dv:u:7001');
    assert.deepEqual(last(bot).rows[0], ['🔄 Try again|ctr:dv:u:7001']);
    await tap(bot, 'ctr:dv:c:0:7001');
    assert.deepEqual(last(bot).rows[0], ['🔄 Try again|ctr:dv:c:0:7001']);
  });
  await tap(bot, 'ctr:dv:l:0');
  assert.match(last(bot).text, /^📚 \*Sample catalogues\* · 🏬 All places\n📊 42 \/ 56/, 'Try again draws the list once the sheet answers');
});

test('the repositories: getAll still answers an empty list for a failed read; getAllStrict throws and reads afresh afterwards', async () => {
  reset();
  await unread('CatalogLedger', async () => {
    assert.deepEqual(await catalogLedgerRepo.getAll(), [], 'as it always did');
    await assert.rejects(() => catalogLedgerRepo.getAllStrict(), /Quota exceeded/);
  });
  assert.equal((await catalogLedgerRepo.getAllStrict()).length, 2, 'the two readable rows');
  await unread('CatalogStock', async () => {
    assert.deepEqual(await catalogStockRepo.getAll(), []);
    await assert.rejects(() => catalogStockRepo.getAllStrict(), /Quota exceeded/);
  });
  assert.equal((await catalogStockRepo.getAllStrict()).length, stockRows().length);
});

