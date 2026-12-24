'use strict';

/**
 * WH-R1 — the pure guard (warehouseRemoval.judgeFrom) and requestNamesStore.
 * Made-up names only (Chinos, Store One, Lagos, Musa, ABBA).
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const removal = require(path.join(SRC, 'services/warehouseRemoval'));
const reg = require(path.join(SRC, 'services/warehouseRegistry'));
const { parseRow } = require(path.join(SRC, 'repositories/inventoryRepository'));

let rowNo = 2;
/** One than row. */
function row(pkg, wh, status = 'available', extra = {}) {
  rowNo += 1;
  return { rowIndex: rowNo, packageNo: String(pkg), design: '9006', shade: '1', thanNo: 1, yards: 30, status, warehouse: wh, ...extra };
}
/** A bale of n thans. */
function bale(pkg, wh, n, status = 'available') {
  return Array.from({ length: n }, (_, i) => row(pkg, wh, status, { thanNo: i + 1 }));
}
function D(over = {}) {
  return {
    name: 'Chinos', key: reg.key(over.name || 'Chinos'), exceptRequestId: '',
    rows: [], blank: [], pending: [], catalogue: [], users: [], departments: [], customers: [],
    settings: {}, linked: [], adminIds: ['777', '888'], ...over,
  };
}
const lines = (v) => v.blockers.map((b) => b.line);
const codes = (v) => v.blockers.map((b) => b.code);
const pend = (id, aj, user = '4242') => ({ requestId: id, user, actionJSON: aj, createdAt: '2026-12-20T08:00:00Z' });

// ── the contract ────────────────────────────────────────────────────────

test('contract: a blocked verdict and a clear one carry exactly the same keys', () => {
  const ok = removal.judgeFrom(D());
  const no = removal.judgeFrom(D({ rows: [row(1, 'Chinos')] }));
  const KEYS = ['blocked', 'blockers', 'facts', 'key', 'name', 'spellings', 'unreadable'];
  assert.deepEqual(Object.keys(ok).sort(), KEYS);
  assert.deepEqual(Object.keys(no).sort(), KEYS);
  assert.equal(ok.blocked, false);
  assert.equal(no.blocked, true);
  assert.equal(typeof ok.name, 'string');
  assert.deepEqual(no.blockers[0], { code: 'shelf', line: '🔒 1B on the shelf' });
});

test('contract: judge takes a name string, never an object', async () => {
  await assert.rejects(() => removal.judge({ name: 'Chinos' }), TypeError);
});

// ── Inventory ───────────────────────────────────────────────────────────

test('sold-only history: not blocked, sold rows counted', () => {
  const v = removal.judgeFrom(D({ rows: [row(1, 'Chinos', 'sold'), row(2, 'Chinos', 'sold'), row(3, 'CHINOS', 'sold')] }));
  assert.equal(v.blocked, false);
  assert.equal(v.facts.soldRows, 3);
});

test('letter case and spaces: "LAGOS ", "lagos", "Lagos" are one store, and other spellings are named', () => {
  const v = removal.judgeFrom(D({ name: 'Lagos', key: 'lagos', rows: [row(1, 'LAGOS '), row(2, 'lagos', 'sold')] }));
  assert.deepEqual(lines(v), ['🔒 1B on the shelf']);
  assert.deepEqual(v.spellings, ['LAGOS', 'lagos']);
});

test('shelf: a whole bale reads B, an opened bale reads t (the roster spans every store and status)', () => {
  const opened = bale(20, 'Chinos', 5);
  opened[0].warehouse = 'Lagos';
  const v = removal.judgeFrom(D({ rows: [...bale(10, 'Chinos', 5), ...opened] }));
  assert.deepEqual(lines(v), ['🔒 1B + 4t on the shelf']);
});

test('shelf: an empty status cell is on the shelf (parseRow reads it available)', () => {
  const r = parseRow(['801', '', '', '9006', '1', '1', '30', '', 'Chinos'], 5);
  const v = removal.judgeFrom(D({ rows: [r] }));
  assert.deepEqual(codes(v), ['shelf']);
});

test('road: rows in transit to it with a transfer on the road name the transfer once', () => {
  const v = removal.judgeFrom(D({
    rows: bale(1, 'Chinos', 1, 'in_transit').concat(bale(2, 'Chinos', 1, 'in_transit'), bale(3, 'Chinos', 1, 'in_transit')),
    pending: [pend('TR-20261218-002', { action: 'transfer_stock', from: 'Lagos', to: 'Chinos', stage: 'in_transit' })],
  }));
  assert.deepEqual(lines(v), ['🔒 3B on the road (transfer 18Dec·02)']);
});

test('road: only a transfer TO it and on the road is named there; one FROM it on the road is an open transfer', () => {
  const v = removal.judgeFrom(D({
    rows: bale(1, 'Chinos', 1, 'in_transit'),
    pending: [
      pend('TR-20261218-002', { action: 'transfer_stock', from: 'Lagos', to: 'Chinos', stage: 'in_transit' }),
      pend('TR-20261219-001', { action: 'transfer_stock', from: 'Chinos', to: 'Lagos', stage: 'in_transit' }),
    ],
  }));
  assert.deepEqual(lines(v), ['🔒 1B on the road (transfer 18Dec·02)', '🔒 Open transfer 19Dec·01']);
});

test('road with no transfer on the road prints no brackets', () => {
  const v = removal.judgeFrom(D({ rows: bale(1, 'Chinos', 1, 'in_transit') }));
  assert.deepEqual(lines(v), ['🔒 1B on the road']);
});

test('open transfers from it, to it, part-delivered, and legacy all block; two read as a plural', () => {
  const at = (aj) => lines(removal.judgeFrom(D({ pending: [pend('TR-20261218-002', aj)] })));
  assert.deepEqual(at({ action: 'transfer_stock', from: 'Chinos', to: 'Lagos', stage: 'requested' }), ['🔒 Open transfer 18Dec·02']);
  assert.deepEqual(at({ action: 'transfer_stock', from: 'Lagos', to: 'chinos', stage: 'admin_review' }), ['🔒 Open transfer 18Dec·02']);
  assert.deepEqual(at({ action: 'transfer_stock', from: 'Chinos', to: 'Lagos', stage: 'in_transit', receivedBales: ['1'] }), ['🔒 Open transfer 18Dec·02']);
  assert.deepEqual(at({ action: 'transfer_package', toWarehouse: 'Chinos' }), ['🔒 Open transfer 18Dec·02']);
  const two = removal.judgeFrom(D({ pending: [
    pend('TR-20261218-002', { action: 'transfer_stock', from: 'Chinos', to: 'Lagos' }),
    pend('TR-20261219-001', { action: 'transfer_stock', from: 'Lagos', to: 'Chinos' }),
  ] }));
  assert.deepEqual(lines(two), ['🔒 Open transfers 18Dec·02, 19Dec·01']);
  assert.equal(removal.judgeFrom(D({ pending: [pend('TR-20261218-002', { action: 'transfer_stock', from: 'Lagos', to: 'Kano' })] })).blocked, false);
});

test('an unusual status blocks; "Sold " is sold', () => {
  const v = removal.judgeFrom(D({ rows: [row(1, 'Chinos', 'damaged'), row(2, 'Chinos', 'in transit'), row(3, 'Chinos', 'sold ')] }));
  assert.deepEqual(lines(v), ['🔒 2 rows with an unusual status']);
});

test('a row with no bale number or design blocks with its row numbers; a sold one does not', () => {
  const blank = [{ rowIndex: 812, packageNo: '', design: '', status: 'available', warehouse: 'Chinos' },
    { rowIndex: 813, packageNo: '', design: '', status: 'sold', warehouse: 'Chinos' }];
  assert.deepEqual(lines(removal.judgeFrom(D({ blank }))), ['🔒 1 row with no bale number or design (row 812)']);
  const many = [812, 813, 900, 901, 902, 903, 904].map((n) => ({ rowIndex: n, packageNo: '', design: '', status: 'available', warehouse: 'Chinos' }));
  assert.deepEqual(lines(removal.judgeFrom(D({ blank: many.slice(0, 3) }))), ['🔒 3 rows with no bale number or design (rows 812, 813 and 900)']);
  assert.deepEqual(lines(removal.judgeFrom(D({ blank: many }))), ['🔒 7 rows with no bale number or design (rows 812, 813, 900, 901, 902 and 2 more)']);
});

// ── waiting requests ────────────────────────────────────────────────────

test('a waiting supply request names it; its own request is left out, and only it', () => {
  const v = removal.judgeFrom(D({ pending: [pend('4f72aaaa', { action: 'supply_request', warehouse: 'Chinos' })] }));
  assert.deepEqual(lines(v), ['🔒 1 waiting request names it: R-4F72']);
  const own = pend('self0001', { action: 'remove_warehouse', name: 'Chinos' });
  const twin = pend('9a01bbbb', { action: 'remove_warehouse', name: 'chinos ' });
  const v2 = removal.judgeFrom(D({ exceptRequestId: 'self0001', pending: [own, twin] }));
  assert.deepEqual(lines(v2), ['🔒 1 waiting request names it: R-9A01']);
});

test('an unreadable request blocks and is counted after the readable ones', () => {
  const v = removal.judgeFrom(D({ pending: [pend('9a01bbbb', {}), pend('4f72aaaa', { action: 'sale_bundle', warehouse: 'Chinos' }), pend('5c11cccc', 5)] }));
  assert.deepEqual(lines(v), ['🔒 3 waiting requests name it: R-4F72, R-9A01, R-5C11']);
});

test('more than six references end ", and N more"', () => {
  const pending = Array.from({ length: 8 }, (_, i) => pend(`a${i}bc`, { action: 'supply_request', warehouse: 'Chinos' }));
  const v = removal.judgeFrom(D({ pending }));
  assert.equal(lines(v)[0], '🔒 8 waiting requests name it: R-A0BC, R-A1BC, R-A2BC, R-A3BC, R-A4BC, R-A5BC, and 2 more');
});

test('requestNamesStore: every store field counts, for this store only', () => {
  const k = 'chinos';
  const cases = [
    { warehouse: 'Chinos' }, { from: 'Chinos' }, { to: 'Chinos' }, { toWarehouse: 'Chinos' }, { fromWarehouse: 'Chinos' },
    { returnWarehouse: 'Chinos' }, { filters: { warehouse: 'Chinos' } }, { items: [{ warehouse: 'Chinos' }] },
    { bales: [{ warehouse: 'Chinos' }] }, { returnItems: [{ warehouse: 'Chinos' }] }, { counts: [{ place: 'Chinos' }] },
    { holdings: [{ place: 'Chinos' }] }, { inbound: [{ place: 'Chinos' }] }, { warehouses: ['Lagos', 'Chinos'] },
    { stores: ['Chinos'] }, { stores: [{ name: 'Chinos' }] },
  ];
  for (const c of cases) {
    assert.equal(removal.requestNamesStore({ action: 'x', ...c }, k), true, JSON.stringify(c));
    const other = JSON.parse(JSON.stringify(c).replace(/Chinos/g, 'Lagos'));
    assert.equal(removal.requestNamesStore({ action: 'x', ...other }, k), false, JSON.stringify(other));
  }
});

test('requestNamesStore: a customer called like the store does not count; the warehouse actions do', () => {
  assert.equal(removal.requestNamesStore({ action: 'add_contact', name: 'Chinos' }, 'chinos'), false);
  assert.equal(removal.requestNamesStore({ action: 'give_sample', customer: 'Chinos' }, 'chinos'), false);
  assert.equal(removal.requestNamesStore({ action: 'add_contact', stores: ['Chinos'] }, 'chinos'), true);
  assert.equal(removal.requestNamesStore({ action: 'add_warehouse', name: 'chinos ' }, 'chinos'), true);
  assert.equal(removal.requestNamesStore({ action: 'rename_warehouse', oldName: 'Lagos', newName: 'Chinos' }, 'chinos'), true);
  assert.equal(removal.requestNamesStore({ action: 'restore_warehouse', name: 'CHINOS' }, 'chinos'), true);
  assert.equal(removal.requestNamesStore({ action: 'revert_sale_bundle', saleRefId: 'R-1', customer: 'Chinos' }, 'chinos'), false);
});

// ── catalogue books ─────────────────────────────────────────────────────

test('catalogue books in the office block; books only out are told, not blocking', () => {
  const v = removal.judgeFrom(D({ catalogue: [{ warehouse: 'Chinos', in_office_qty: 6, with_customers_qty: 0, with_marketers_qty: 0 }] }));
  assert.deepEqual(lines(v), ['🔒 6 catalogue books are counted there']);
  const one = removal.judgeFrom(D({ catalogue: [{ warehouse: 'Ch\u200binos ', in_office_qty: 1 }] }));
  assert.deepEqual(lines(one), ['🔒 1 catalogue book is counted there']);
  const out = removal.judgeFrom(D({ catalogue: [{ warehouse: 'Chinos', in_office_qty: 0, with_customers_qty: 2, with_marketers_qty: 1 }] }));
  assert.equal(out.blocked, false);
  assert.equal(out.facts.booksOut, 3);
});

// ── people ──────────────────────────────────────────────────────────────

const user = (id, name, warehouses, extra = {}) => ({ user_id: id, name, role: 'employee', status: 'active', warehouses, ...extra });

test('an employee whose only LIVE store it is blocks; with several stores they are told', () => {
  assert.deepEqual(lines(removal.judgeFrom(D({ users: [user('11', 'Musa', ['Chinos'])] }))), ["🔒 Musa's only store is Chinos"]);
  assert.deepEqual(lines(removal.judgeFrom(D({ users: [user('11', 'Musa', ['Chinos', 'CHINOS'])] }))), ["🔒 Musa's only store is Chinos"]);
  const two = removal.judgeFrom(D({ users: [user('11', 'Musa', ['Chinos', 'Lagos'])] }));
  assert.equal(two.blocked, false);
  assert.equal(two.facts.employees, 1);
  // Chinos is already removed: Lagos is Musa's only live store
  const live = removal.judgeFrom(D({ name: 'Lagos', key: 'lagos', settings: { WAREHOUSES_REMOVED: 'Chinos' }, users: [user('11', 'Musa', ['Chinos', 'Lagos'])] }));
  assert.deepEqual(lines(live), ["🔒 Musa's only store is Lagos"]);
});

test('admins (Railway or Users sheet) and inactive rows never block; field roles do', () => {
  assert.equal(removal.judgeFrom(D({ users: [user('777', 'Krishna', ['Chinos'])] })).blocked, false);
  assert.equal(removal.judgeFrom(D({ users: [user('12', 'Bello', ['Chinos'], { role: 'admin' })] })).blocked, false);
  assert.equal(removal.judgeFrom(D({ users: [user('13', 'Ade', ['Chinos'], { status: 'inactive' })] })).blocked, false);
  const reborn = removal.judgeFrom(D({ users: [user('14', 'Ada', ['Chinos'], { status: 'inactive' }), user('14', 'Ada', ['Chinos', 'Lagos'])] }));
  assert.equal(reborn.blocked, false);
  assert.equal(reborn.facts.employees, 1);
  assert.deepEqual(lines(removal.judgeFrom(D({ users: [user('15', 'Sani', ['Chinos'], { role: 'marketer' })] }))), ["🔒 Sani's only store is Chinos"]);
});

test('more than five only-store people end with one counting line', () => {
  const users = Array.from({ length: 7 }, (_, i) => user(String(20 + i), `P${i}`, ['Chinos']));
  const l = lines(removal.judgeFrom(D({ users })));
  assert.equal(l.length, 6);
  assert.equal(l[5], '🔒 and 2 more people have it as their only store');
});

test('departments, branch settings, customers and pinned linked people are counted, never blocking', () => {
  const v = removal.judgeFrom(D({
    departments: [{ dept_id: 'd1', status: 'active', warehouses: ['Chinos'] }, { dept_id: 'd2', status: 'inactive', warehouses: ['Chinos'] }],
    settings: { 'BRANCH_WAREHOUSES.Lagos': 'Lagos,chinos', 'branch_warehouses.kano': 'Kano', BRANCH_LIST: 'Lagos,Kano' },
    customers: [{ name: 'ABBA', stores: ['Chinos'] }, { name: 'Old', status: 'merged', stores: ['Chinos'] }, { name: 'Gone', status: 'Inactive', stores: ['Chinos'] }],
    linked: [{ status: 'linked', pinned_warehouse: 'CHINOS' }, { status: 'pending', pinned_warehouse: 'Chinos' }],
  }));
  assert.equal(v.blocked, false);
  assert.equal(v.facts.departments, 1);
  assert.deepEqual(v.facts.branchKeys, ['BRANCH_WAREHOUSES.Lagos']);
  assert.equal(v.facts.customers, 1);
  assert.equal(v.facts.linkedPinned, 1);
});

test('a name the bot cannot record blocks on its own line', () => {
  const v = removal.judgeFrom(D({ name: 'A,B', key: reg.key('A,B') }));
  assert.equal(v.blockers.length, 1);
  assert.equal(v.blockers[0].code, 'name');
  assert.match(v.blockers[0].line, /^🔒 "A,B" holds a comma/);
});

test('judgeFrom never throws on missing fields', () => {
  const v = removal.judgeFrom({ name: 'Chinos', users: [{ user_id: '1', status: 'active' }], customers: [{ name: 'X' }], departments: [{ status: 'active' }] });
  assert.equal(v.blocked, false);
});

test('the §3 Lagos example comes out in this order', () => {
  const rows = [];
  for (let i = 0; i < 102; i += 1) rows.push(row(1000 + i, 'Lagos'));
  for (let i = 0; i < 3; i += 1) rows.push(row(2000 + i, 'Lagos', 'in_transit'));
  const v = removal.judgeFrom(D({
    name: 'Lagos', key: 'lagos', rows,
    pending: [
      pend('TR-20261218-002', { action: 'transfer_stock', from: 'Kano office', to: 'Lagos', stage: 'in_transit' }),
      pend('4f72aaaa-1', { action: 'supply_request', warehouse: 'Lagos' }),
      pend('9a01bbbb-2', { action: 'edit_bale', warehouse: 'Lagos' }),
    ],
  }));
  assert.deepEqual(lines(v), ['🔒 102B on the shelf', '🔒 3B on the road (transfer 18Dec·02)', '🔒 2 waiting requests name it: R-4F72, R-9A01']);
});

test('holdingsByStore merges spellings and counts shelf, road and live per key', () => {
  const m = removal.holdingsByStore([...bale(1, 'Store One', 5), row(2, 'STORE ONE', 'in_transit'), row(3, 'Chinos', 'sold')]);
  const s = m.get('store one');
  assert.equal(s.name, 'Store One');
  assert.deepEqual(s.spellings, ['Store One', 'STORE ONE']);
  assert.deepEqual(s.shelf, { bales: 1, thans: 0 });
  assert.deepEqual(s.road, { bales: 1, thans: 0 });
  assert.equal(s.live, 6);
  assert.equal(m.get('chinos').live, 0);
});

test('openFor finds the waiting remove / restore of a name, honours exclude, ignores other actions', () => {
  const pending = [
    pend('a1', { action: 'add_warehouse', name: 'Chinos' }),
    pend('b2', { action: 'restore_warehouse', name: 'CHINOS ' }, '888'),
  ];
  assert.deepEqual(removal.openFor('chinos', pending), { requestId: 'b2', action: 'restore_warehouse', user: '888', createdAt: '2026-12-20T08:00:00Z' });
  assert.equal(removal.openFor('chinos', pending, { exclude: 'b2' }), null);
  assert.equal(removal.openFor('lagos', pending), null);
});
