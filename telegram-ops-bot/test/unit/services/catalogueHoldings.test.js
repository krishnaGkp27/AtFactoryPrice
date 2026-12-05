'use strict';

/**
 * CAT-H1 — sample catalogues by design: the pure half (what is with us,
 * where, and who holds the rest). Every name and number below is made up.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const holdings = require('../../../src/services/catalogueHoldings');

const stock = (design, size, warehouse, inOffice, withCust = 0, withMkt = 0) => ({
  design, catalog_size: size, warehouse, total_qty: inOffice + withCust + withMkt,
  in_office_qty: inOffice, with_customers_qty: withCust, with_marketers_qty: withMkt,
});
const STOCK = [
  stock('77019', 'Big', 'IDUMOTA', 3, 3, 0),
  stock('77019', 'Small', 'IDUMOTA', 1, 1, 0),
  stock('77019', 'Big', 'Kano office', 2, 0, 1),
  stock('90252', 'Big', 'Cashmere Store', 9),
  stock('9006', 'Small', 'Lagos', 0, 2, 0),
  stock('', 'Big', 'Lagos', 5), // a row with no design is no catalogue
];

const ledger = (o) => ({
  ledger_id: 'CLG-X', design: '77019', catalog_size: 'Big', warehouse: 'IDUMOTA', quantity: 1, action: 'supply',
  recipient_type: 'customer', recipient_name: 'Sample Buyer', status: 'active',
  date_out: '2026-12-01T09:00:00.000Z', approval_request_id: '', created_at: '2026-12-01T09:00:00.000Z', ...o,
});
const request = (id, aj, status = 'approved', resolvedAt = '2026-07-15T10:00:00.000Z') => ({
  requestId: id, user: '4242', status, createdAt: resolvedAt, resolvedAt, approver: 'Admin One',
  actionJSON: { action: 'catalog_supply', design: '77019', catalogSize: 'Big', warehouse: 'IDUMOTA', quantity: 1, recipientName: 'Sample Buyer', ...aj },
});

test('designs: one entry per design, every size and place summed; most with us first', () => {
  const list = holdings.designs(STOCK);
  assert.deepEqual(list, [
    { design: '90252', withUs: 9, withCustomers: 0, withMarketers: 0, total: 9 },
    { design: '77019', withUs: 6, withCustomers: 4, withMarketers: 1, total: 11 },
    { design: '9006', withUs: 0, withCustomers: 2, withMarketers: 0, total: 2 },
  ]);
  assert.deepEqual(holdings.totals(list), { withUs: 15, total: 22 });
  assert.deepEqual(holdings.designs([]), []);
  assert.deepEqual(holdings.designs(null), []);
});

test('designs: the same code in two letter cases is one design; ties go by total, then by code', () => {
  const list = holdings.designs([
    stock('9060-a', 'Big', 'Lagos', 2), stock('9060-A', 'Small', 'Lagos', 1),
    stock('100', 'Big', 'Lagos', 3), stock('20', 'Big', 'Lagos', 3), stock('30', 'Big', 'Lagos', 3, 1),
  ]);
  assert.deepEqual(list.map((d) => `${d.design}:${d.withUs}/${d.total}`), ['30:3/4', '20:3/3', '100:3/3', '9060-a:3/3']);
});

test('findDesign ignores letter case and outer spaces', () => {
  const list = holdings.designs(STOCK);
  assert.equal(holdings.findDesign(list, ' 77019 ').total, 11);
  assert.equal(holdings.findDesign(list, 'nope'), null);
});

test('withUs: one block per place that holds a copy, Big before Small, most copies first', () => {
  assert.deepEqual(holdings.withUs(STOCK, '77019'), [
    { place: 'IDUMOTA', total: 4, sizes: [{ size: 'Big', qty: 3 }, { size: 'Small', qty: 1 }] },
    { place: 'Kano office', total: 2, sizes: [{ size: 'Big', qty: 2 }] },
  ]);
  assert.deepEqual(holdings.withUs(STOCK, '9006'), [], 'nothing with us: every copy is out');
  assert.deepEqual(holdings.withUs(STOCK, 'unknown'), []);
});

test('outstanding: a readable ledger row is the record: active is out, returned is not', () => {
  const out = holdings.outstanding([
    ledger({ ledger_id: 'A', recipient_name: 'OKESON' }),
    ledger({ ledger_id: 'B', recipient_name: 'Gone Back', status: 'returned' }),
    ledger({ ledger_id: 'C', recipient_name: 'Goku', recipient_type: 'marketer', action: 'loan' }),
    ledger({ ledger_id: 'D', recipient_name: '', quantity: 3 }), // nobody named: not listable
  ], []);
  assert.deepEqual(out.map((r) => `${r.recipientType}:${r.recipientName}:${r.qty}:${r.source}`),
    ['customer:OKESON:1:ledger', 'marketer:Goku:1:ledger']);
});

test('outstanding: an approved supply the ledger does not answer for is counted from the request', () => {
  const out = holdings.outstanding(
    [ledger({ ledger_id: 'A', recipient_name: 'OKESON', approval_request_id: 'R-3' })],
    [
      request('R-1', { recipientName: 'Alabi Johnson', quantity: 2 }),
      request('R-2', { recipientName: 'Sir Pee', catalogSize: 'Small' }, 'approved', '2026-08-06T10:00:00.000Z'),
      request('R-3', { recipientName: 'OKESON' }), // the ledger row above answers for it
      request('R-4', { recipientName: 'Refused Buyer' }, 'rejected'),
      request('R-5', { action: 'catalog_loan', recipientName: 'Goku', warehouse: 'Kano office' }),
      request('R-6', { action: 'sale_bundle' }),
      request('R-7', { action: 'catalog_return' }),
    ],
  );
  assert.deepEqual(out.map((r) => `${r.recipientType}:${r.recipientName}:${r.size}:${r.qty}:${r.source}`), [
    'customer:OKESON:Big:1:ledger',
    'customer:Alabi Johnson:Big:2:request',
    'customer:Sir Pee:Small:1:request',
    'marketer:Goku:Big:1:request',
  ]);
  assert.equal(out[1].since, '2026-07-15T10:00:00.000Z', 'the day it was approved');
});

test('outstanding: a request answered by a RETURNED ledger row is not counted again', () => {
  const out = holdings.outstanding(
    [ledger({ ledger_id: 'A', status: 'returned', approval_request_id: 'R-1' })],
    [request('R-1', {})],
  );
  assert.deepEqual(out, []);
});

test('holders: one entry per person for the design, longest-held first, with sizes', () => {
  const out = holdings.outstanding(
    [ledger({ ledger_id: 'A', recipient_name: 'OKESON', approval_request_id: 'R-3' }),
      ledger({ ledger_id: 'E', design: '9006', recipient_name: 'Other Design Buyer' })],
    [
      request('R-1', { recipientName: 'Alabi Johnson', quantity: 2 }),
      request('R-8', { recipientName: 'alabi johnson', catalogSize: 'Small' }, 'approved', '2026-09-01T10:00:00.000Z'),
      request('R-2', { recipientName: 'Sir Pee', catalogSize: 'Small' }, 'approved', '2026-08-06T10:00:00.000Z'),
      request('R-5', { action: 'catalog_loan', recipientName: 'Goku' }),
    ],
  );
  const customers = holdings.holders(out, '77019', 'customer');
  assert.deepEqual(customers, [
    { name: 'Alabi Johnson', total: 3, since: '2026-07-15T10:00:00.000Z', sizes: [{ size: 'Big', qty: 2 }, { size: 'Small', qty: 1 }] },
    { name: 'Sir Pee', total: 1, since: '2026-08-06T10:00:00.000Z', sizes: [{ size: 'Small', qty: 1 }] },
    { name: 'OKESON', total: 1, since: '2026-12-01T09:00:00.000Z', sizes: [{ size: 'Big', qty: 1 }] },
  ]);
  assert.equal(holdings.heldTotal(customers), 5);
  assert.deepEqual(holdings.holders(out, '77019', 'marketer').map((h) => h.name), ['Goku']);
  assert.deepEqual(holdings.holders(out, '90252', 'customer'), []);
});

test('holders: a holder with no known day goes last', () => {
  const list = holdings.holders([
    { design: 'D', size: 'Big', qty: 1, recipientType: 'customer', recipientName: 'No Day', since: '' },
    { design: 'D', size: 'Big', qty: 1, recipientType: 'customer', recipientName: 'Has Day', since: '2026-01-01' },
  ], 'D', 'customer');
  assert.deepEqual(list.map((h) => h.name), ['Has Day', 'No Day']);
});

/* ── CAT-L1 (05-Dec-2026): loads ───────────────────────────────────── */

const L1 = '05-Dec-2026 · R-4F72A1C3';
const L2 = '05-Dec-2026 · R-9B10C2D4';
const L3 = '01-Nov-2026 · R-11112222';

test('withUs: the place figures are the sums across loads; with { loads: true } each place lists its loads, newest first, earlier stock last', () => {
  const rows = [
    { ...stock('7001', 'Big', 'Store One', 2), load: '' },
    { ...stock('7001', 'Big', 'Store One', 3), load: L3 },
    { ...stock('7001', 'Small', 'Store One', 1), load: L1 },
    { ...stock('7001', 'Big', 'Store One', 4), load: ` ${L1.toUpperCase()} ` }, // one load, however it is spelt
  ];
  assert.deepEqual(holdings.withUs(rows, '7001'), [
    { place: 'Store One', total: 10, sizes: [{ size: 'Big', qty: 9 }, { size: 'Small', qty: 1 }] },
  ], 'without the option the shape is as before');
  const [p] = holdings.withUs(rows, '7001', { loads: true });
  assert.equal(p.total, 10);
  assert.deepEqual(p.loads.map((l) => [l.load, l.total, l.sizes.map((s) => `${s.size}:${s.qty}`).join(',')]), [
    [L1, 5, 'Big:4,Small:1'],
    [L3, 3, 'Big:3'],
    ['', 2, 'Big:2'],
  ]);
});

test('outstanding and holders: a hand-out names its load (ledger column Q, or the request\'s own); earlier stock is \'\'', () => {
  const out = holdings.outstanding(
    [ledger({ ledger_id: 'A', recipient_name: 'First Buyer', load: L1 }),
      ledger({ ledger_id: 'B', recipient_name: 'First Buyer', catalog_size: 'Small' })],
    [request('R-1', { recipientName: 'First Buyer', load: L3 }),
      request('R-2', { recipientName: 'Second Buyer' })], // raised before loads
  );
  assert.deepEqual(out.map((r) => `${r.recipientName}:${r.size}:${r.load}`), [
    `First Buyer:Big:${L1}`, 'First Buyer:Small:', `First Buyer:Big:${L3}`, 'Second Buyer:Big:',
  ]);
  const [h] = holdings.holders(out, '77019', 'customer', { loads: true });
  assert.deepEqual(h.parts, [
    { size: 'Big', load: L1, qty: 1 }, { size: 'Big', load: L3, qty: 1 }, { size: 'Small', load: '', qty: 1 },
  ]);
  assert.equal(holdings.holders(out, '77019', 'customer')[0].parts, undefined, 'without the option the shape is as before');
});

test('loadLabels: the date, with R-XXXX only where two loads on one screen share it; earlier stock by name', () => {
  const two = holdings.loadLabels([L1, L2, L3, '']);
  assert.equal(two(L1), '05-Dec-2026 · R-4F72');
  assert.equal(two(L2), '05-Dec-2026 · R-9B10');
  assert.equal(two(L3), '01-Nov-2026');
  assert.equal(two(''), 'earlier stock');
  const one = holdings.loadLabels([L1, L1.toLowerCase(), '']);
  assert.equal(one(L1), '05-Dec-2026', 'one load spelt two ways is one load');
  assert.equal(holdings.loadLabels([])('Typed by hand'), 'Typed by hand');
});
