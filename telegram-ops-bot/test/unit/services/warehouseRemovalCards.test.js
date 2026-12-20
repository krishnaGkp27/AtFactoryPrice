'use strict';

/**
 * WH-R1 — every word of Remove / Restore a warehouse (warehouseRemovalCards).
 * The two examples of spec section 3 are asserted byte for byte.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const cards = require(path.join(SRC, 'services/warehouseRemovalCards'));
const removal = require(path.join(SRC, 'services/warehouseRemoval'));

let n = 2;
const row = (pkg, wh, status = 'available') => { n += 1; return { rowIndex: n, packageNo: String(pkg), design: '9006', status, warehouse: wh }; };
const facts = (over = {}) => ({
  shelf: '', road: '', unusualRows: 0, blankRows: [], transfers: [], requests: [], unreadableRequests: [],
  booksInOffice: 0, booksOut: 0, onlyStore: [], employees: 0, customers: 0, departments: 0, branchKeys: [],
  linkedPinned: 0, soldRows: 0, removed: false, spellings: [], ...over,
});
const verdict = (over = {}, spellings = []) => ({ unreadable: false, name: 'Chinos', key: 'chinos', blocked: false, blockers: [], facts: facts(over), spellings });

test('groupPlaces: one group for LAGOS / Lagos / "lagos "; WAREHOUSE_LIST and Locations names read empty; the §3 order', () => {
  const rows = [row(1, 'Lagos'), row(2, 'Lagos'), row(3, 'LAGOS'), row(4, 'lagos ', 'sold'),
    ...Array.from({ length: 3 }, (_, i) => row(100 + i, 'Cashmere Store')), row(9, 'IDUMOTA', 'sold')];
  const g = cards.groupPlaces({ rows, settings: { WAREHOUSE_LIST: 'Chinos, lagos' }, locationNames: ['Cashmere'] });
  assert.deepEqual(g.map((x) => x.name), ['Cashmere', 'Chinos', 'IDUMOTA', 'Cashmere Store', 'Lagos']);
  const lagos = g.find((x) => x.key === 'lagos');
  assert.deepEqual(lagos.spellings, ['Lagos', 'lagos', 'LAGOS']);
  assert.equal(lagos.live, 3);
  assert.deepEqual(g.map(cards.chipLabel), ['Cashmere · empty', 'Chinos · empty', 'IDUMOTA · empty', 'Cashmere Store · 3B', 'Lagos · 3B']);
});

test('chipLabel: the five forms, and a long name is cut, never the count', () => {
  const z = { bales: 0, thans: 0 };
  assert.equal(cards.chipLabel({ name: 'Cashmere Store', shelf: { bales: 730, thans: 0 }, road: z, live: 730 }), 'Cashmere Store · 730B');
  assert.equal(cards.chipLabel({ name: 'IDUMOTA', shelf: { bales: 201, thans: 4 }, road: z, live: 1 }), 'IDUMOTA · 201B + 4t');
  assert.equal(cards.chipLabel({ name: 'Lagos', shelf: z, road: { bales: 3, thans: 0 }, live: 3 }), 'Lagos · 3B on the road');
  assert.equal(cards.chipLabel({ name: 'Kano', shelf: z, road: z, live: 2 }), 'Kano · in use');
  assert.equal(cards.chipLabel({ name: 'Chinos', shelf: z, road: z, live: 0 }), 'Chinos · empty');
  const long = cards.chipLabel({ name: 'A'.repeat(80), shelf: { bales: 12, thans: 3 }, road: z, live: 1 });
  assert.equal(Array.from(long).length, 60);
  assert.ok(long.endsWith('… · 12B + 3t'));
});

test('the pick and restore screens, with the page line only when there are pages', () => {
  assert.equal(cards.pickText({ pg: { page: 0, pages: 1 } }), '➖ Remove a warehouse\nNothing is deleted. Goods, sales and reports stay as they are.');
  assert.equal(cards.pickText({ pg: { page: 0, pages: 2 } }), '➖ Remove a warehouse\nNothing is deleted. Goods, sales and reports stay as they are.\npage 1 of 2');
  assert.equal(cards.pickText({ empty: true }), '➖ Remove a warehouse\nNo warehouse to remove.');
  assert.equal(cards.restoreText({ pg: { page: 1, pages: 3 } }), '↩️ Restore a removed warehouse\nIt comes back where goods arrive and where a store is assigned.\npage 2 of 3');
  assert.equal(cards.restoreText({ empty: true }), '↩️ Restore a removed warehouse\nNo warehouse is removed.');
});

test('refusedText: the §3 Lagos card byte for byte, from the guard itself', () => {
  const rows = [];
  for (let i = 0; i < 102; i += 1) rows.push(row(1000 + i, 'Lagos'));
  for (let i = 0; i < 3; i += 1) rows.push(row(2000 + i, 'Lagos', 'in_transit'));
  const v = removal.judgeFrom({
    name: 'Lagos', key: 'lagos', rows,
    pending: [
      { requestId: 'TR-20261218-002', actionJSON: { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'in_transit' } },
      { requestId: '4f72aaaa', actionJSON: { action: 'supply_request', warehouse: 'Lagos' } },
      { requestId: '9a01bbbb', actionJSON: { action: 'sale_bundle', warehouse: 'Lagos' } },
    ],
  });
  assert.equal(cards.refusedText('Lagos', v),
    '➖ Remove Lagos: not possible yet\n🔒 102B on the shelf\n🔒 3B on the road (transfer 18Dec·02)\n🔒 2 waiting requests name it: R-4F72, R-9A01\nMove the goods out with 🚚 Transfer Stock and finish these first.');
});

test('closing sentence variants', () => {
  assert.equal(cards.closingSentence(['requests']), 'Finish these first.');
  assert.equal(cards.closingSentence(['transfer']), 'Finish these first.');
  assert.equal(cards.closingSentence(['shelf']), 'Move the goods out with 🚚 Transfer Stock first.');
  assert.equal(cards.closingSentence(['books']), 'Move the catalogue books with 🗂 Manage Catalog Stock first.');
  assert.equal(cards.closingSentence(['only_store', 'requests']), 'Give them another store in 👥 Manage Users and finish these first.');
  // The name blocker's own line says "Rename it on the sheet first.": the closing sentence does not repeat it.
  assert.equal(cards.closingSentence(['blank', 'books', 'name']),
    'Move the goods out with 🚚 Transfer Stock, move the catalogue books with 🗂 Manage Catalog Stock first.');
  assert.equal(cards.closingSentence(['name']), '');
  assert.equal(cards.closingSentence(['name', 'requests']), 'Finish these first.');
  // road with no transfer is goods only; a road transfer makes it work as well
  assert.equal(cards.refusedText('Chinos', { blockers: [{ code: 'road', line: '🔒 1B on the road' }], facts: facts() }).split('\n').pop(),
    'Move the goods out with 🚚 Transfer Stock first.');
  assert.equal(cards.refusedText('Chinos', { blockers: [{ code: 'road', line: '🔒 1B on the road (transfer 18Dec·02)' }], facts: facts({ transfers: [{ ref: '18Dec·02', toHere: true, onRoad: true }] }) }).split('\n').pop(),
    'Move the goods out with 🚚 Transfer Stock and finish these first.');
});

test('DOOR-4: a store named 007 prints "Rename it on the sheet first." exactly once', () => {
  const v = removal.judgeFrom({ name: '007', key: '007', rows: [{ packageNo: '801', design: '9006', thanNo: 1, yards: 30, status: 'sold', warehouse: '007' }] });
  const text = cards.refusedText('007', v);
  assert.equal(text.split('Rename it on the sheet first.').length - 1, 1, text);
  assert.equal(text, '➖ Remove 007: not possible yet\n🔒 "007" reads as a number on the Settings sheet, so the bot cannot record it as removed. Rename it on the sheet first.');
});

const CHINOS = '➖ Remove Chinos?\n✅ No goods on the shelf or on the road\n✅ No waiting request names it\n✅ No catalogue books\n'
  + '📒 Past sales from it stay in every report\n👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)\n\nWhy?';

test('checkText: the §3 Chinos card byte for byte, with no past sales', () => {
  assert.equal(cards.checkText('Chinos', verdict({ employees: 2, customers: 5, soldRows: 0 })), CHINOS);
});

test('checkText from the guard itself (two employees with several stores, five customers)', () => {
  const users = [1, 2].map((i) => ({ user_id: String(i), name: `P${i}`, status: 'active', role: 'employee', warehouses: ['Chinos', 'Lagos'] }));
  const customers = [1, 2, 3, 4, 5].map((i) => ({ name: `C${i}`, stores: ['Chinos'] }));
  const v = removal.judgeFrom({ name: 'Chinos', key: 'chinos', users, customers, adminIds: [] });
  assert.equal(cards.checkText('Chinos', v), CHINOS);
});

test('a reason makes the send card; a send error sits above it; the sole admin cannot send', () => {
  const v = verdict({ employees: 2, customers: 5 });
  assert.equal(cards.checkText('Chinos', v, { reasonLabel: 'Added by mistake' }), CHINOS.replace(/Why\?$/, 'Reason: Added by mistake'));
  assert.ok(cards.checkText('Chinos', v, { reasonLabel: 'Closed', sendError: 'boom' })
    .endsWith('\n\n⚠️ Could not send: boom. Nothing was sent. Tap ✅ Send for approval again.\nReason: Closed'));
  assert.ok(cards.checkText('Chinos', v, { soleAdmin: true }).endsWith('\n\n🔒 A second admin must approve this, and you are the only admin. Nothing can be sent.'));
});

test('singulars, the lines after 👥, and the books-out wording', () => {
  const t = cards.checkText('Chinos', verdict({ employees: 1, customers: 0, linkedPinned: 1, booksOut: 3, departments: 1, branchKeys: ['BRANCH_WAREHOUSES.Lagos'] }, ['CHINOS', 'chinos', 'Chinos x', 'c4', 'c5']));
  assert.deepEqual(t.split('\n'), [
    '➖ Remove Chinos?',
    '✅ No goods on the shelf or on the road',
    '✅ No waiting request names it',
    '✅ No catalogue books in the office',
    '📒 Past sales from it stay in every report',
    '👥 Still pointing at it: 1 employee (their records are not changed)',
    '🔗 1 linked person is pinned to it (their record is not changed)',
    '📚 3 catalogue books given from there are still out; they can be returned to another place',
    '⚙️ Also listed by: 1 department, 1 branch setting (not changed)',
    '✏️ Also written as: CHINOS · chinos · Chinos x · c4',
    '',
    'Why?',
  ]);
  const plural = cards.checkText('Chinos', verdict({ customers: 1, linkedPinned: 2, booksOut: 1 }));
  assert.match(plural, /👥 Still pointing at it: 1 customer \(their records are not changed\)/);
  assert.match(plural, /🔗 2 linked people are pinned to it \(their records are not changed\)/);
  assert.match(plural, /📚 1 catalogue book given from there is still out; it can be returned to another place/);
});

test('restore check, receipt, waiting, gone and failed cards', () => {
  assert.equal(cards.restoreCheckText('Chinos'), '↩️ Restore Chinos?\nIt comes back where goods arrive and where a store is assigned.\nNothing else changes: its goods, sales and records were never touched.');
  assert.ok(cards.restoreCheckText('Chinos', { soleAdmin: true }).endsWith('\n🔒 A second admin must approve this, and you are the only admin. Nothing can be sent.'));
  assert.equal(cards.receiptText({ mode: 'remove', name: 'Chinos', reasonLabel: 'Added by mistake', ref: 'R-4F72', reached: 2 }),
    '⏳ Sent for approval · R-4F72\n➖ Remove Chinos · Added by mistake\nOne other admin approves. Nothing changes until then, and the checks run again at approval.');
  assert.equal(cards.decidedText({ mode: 'remove', name: 'Chinos', reasonLabel: 'Closed', ref: 'R-4F72', status: 'rejected' }),
    'ℹ️ R-4F72 was already sent and is rejected.\n➖ Remove Chinos · Closed\nNothing new was sent.');
  assert.equal(cards.decidedText({ mode: 'restore', name: 'Chinos', ref: 'R-4F72', status: 'approved' }),
    'ℹ️ R-4F72 was already sent and is approved.\n↩️ Restore Chinos\nNothing new was sent.');
  assert.equal(cards.receiptText({ mode: 'restore', name: 'Chinos', ref: 'R-4F72', duplicate: true, reached: 0 }),
    '⏳ Already sent for approval · R-4F72\n↩️ Restore Chinos\nOne other admin approves. Nothing changes until then, and the checks run again at approval.\n'
    + '⚠️ The card reached no other admin. They can approve it in 🛂 Approvals → 🏭 Warehouse & labels.');
  assert.equal(cards.waitingText({ name: 'Chinos', open: { requestId: '4f72aaaa', action: 'remove_warehouse' }, askerName: 'Musa', age: '2h ago' }),
    '⏳ A request for Chinos is already waiting · R-4F72\n➖ Remove · asked by Musa · 2h ago\nOne request at a time for one warehouse.');
  assert.match(cards.waitingText({ name: 'Chinos', open: { requestId: '4f72', action: 'restore_warehouse' } }), /\n↩️ Restore\n/);
  assert.equal(cards.goneText({ mode: 'remove', name: 'Chinos' }), '➖ Remove Chinos\nℹ️ Chinos is already removed. Nothing to do.');
  assert.equal(cards.goneText({ mode: 'restore', name: 'Chinos' }), '↩️ Restore Chinos\nℹ️ Chinos is not removed any more. Nothing to do.');
  assert.equal(cards.goneText({ name: 'Chinos', missing: true }), 'ℹ️ Chinos is not in the list any more.');
  assert.equal(cards.failedText({ mode: 'remove', failed: ['Inventory'] }), '➖ Remove a warehouse\n⚠️ Could not read the Inventory sheet just now. Nothing was changed.\nTap 🔄 Try again in a minute.');
  assert.equal(cards.listSheets(['Inventory', 'Users']), 'Inventory and Users sheets');
  assert.equal(cards.listSheets(['Inventory', 'Users', 'Customers']), 'Inventory, Users and Customers sheets');
  assert.equal(cards.failedText({ mode: 'restore', failed: ['Settings'] }).split('\n')[0], '↩️ Restore a removed warehouse');
});

test('adminCard: remove (waiting and decided) and restore', () => {
  const aj = { action: 'remove_warehouse', name: 'Chinos', key: 'chinos', reason: 'Added by mistake', reasonCode: 'mistake', facts: facts({ employees: 2, customers: 5 }) };
  assert.equal(cards.adminCard(aj), [
    '➖ Remove warehouse — Chinos',
    'Reason: Added by mistake',
    'Checked when it was asked:',
    '✅ No goods on the shelf or on the road',
    '✅ No waiting request names it',
    '✅ No catalogue books',
    '📒 Past sales from it stay in every report',
    '👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)',
    'Nothing is deleted: goods, sales and reports stay as they are.',
    'The checks run again when you approve: if anything has changed, nothing is removed.',
  ].join('\n'));
  assert.ok(!cards.adminCard(aj, { decided: true }).includes('The checks run again'));
  assert.equal(cards.adminCard({ action: 'restore_warehouse', name: 'Chinos' }),
    '↩️ Restore warehouse — Chinos\nIt comes back where goods arrive and where a store is assigned.\nNothing else changes: its goods, sales and records were never touched.');
});

test('closingNote two forms and noticeText two forms', () => {
  const rm = { action: 'remove_warehouse', name: 'Chinos', reason: 'Added by mistake' };
  const rs = { action: 'restore_warehouse', name: 'Chinos' };
  assert.equal(cards.closingNote(rm), '🏭 Chinos is removed. It is hidden where goods arrive or a store is assigned; its goods, sales and records stay as they were. ↩️ Restore brings it back.');
  assert.equal(cards.closingNote(rs), '🏭 Chinos is restored. It is offered again where goods arrive and where a store is assigned.');
  assert.equal(cards.noticeText(rm, { ref: 'R-4F72', askerName: 'Krishna', approverName: 'Musa' }),
    '➖ Warehouse Chinos removed · R-4F72\nReason: Added by mistake\nAsked by Krishna · approved by Musa\nNothing was deleted. ↩️ Restore in 🏭 Warehouses brings it back.');
  assert.equal(cards.noticeText(rs, { ref: 'R-4F72', askerName: 'Krishna', approverName: 'Musa' }),
    '↩️ Warehouse Chinos restored · R-4F72\nAsked by Krishna · approved by Musa');
});

test('names holding _ * [ and a backtick pass unchanged, and every card fits a message', () => {
  const name = 'Store_One *[`';
  const v = verdict({ employees: 2 });
  const texts = [
    cards.checkText(name, v), cards.refusedText(name, { blockers: [{ code: 'shelf', line: '🔒 1B on the shelf' }], facts: facts() }),
    cards.adminCard({ action: 'remove_warehouse', name, facts: facts() }), cards.closingNote({ action: 'remove_warehouse', name }),
    cards.noticeText({ action: 'restore_warehouse', name }, { ref: 'R-1', askerName: 'a', approverName: 'b' }),
    cards.restoreCheckText(name), cards.goneText({ name, mode: 'remove' }),
  ];
  for (const t of texts) {
    assert.ok(t.includes(name), t);
    assert.ok(t.length <= 4096);
  }
});

test('REASONS: the three chips', () => {
  assert.deepEqual(Object.keys(cards.REASONS), ['m', 'c', 'd']);
  assert.deepEqual(Object.values(cards.REASONS).map((r) => r.label), ['Added by mistake', 'Closed', 'Duplicate name']);
  assert.deepEqual(Object.values(cards.REASONS).map((r) => r.code), ['mistake', 'closed', 'duplicate']);
});
