'use strict';

/**
 * MIX-1 (04-Dec-2026) — the transfer service and the load identity with a
 * bale that has NO shade (an empty cell). The tile and the cart used to key
 * such a line 'DEFAULT', which matched no row; a typed line stored ''.
 * Repos stubbed; no network.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const transferService = require('../../../src/services/transferService');
const transferGhosts = require('../../../src/services/transferGhosts');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');
const inventoryRepository = require('../../../src/repositories/inventoryRepository');
const transactionsRepository = require('../../../src/repositories/transactionsRepository');
const auditLogRepository = require('../../../src/repositories/auditLogRepository');

const r = (rowIndex, packageNo, design, shade, extra = {}) => ({
  rowIndex, baleUid: `U-${rowIndex}`, packageNo, design, shade, warehouse: 'Lagos', status: 'available', ...extra,
});
const INV = [
  r(2, '2001', '90253-A', ''),
  r(3, '2001', '90253-A', ''),
  r(4, '2002', '90253-A', '  '),
  r(5, '2003', '90253-A', 'DEFAULT'), // a cell that literally reads DEFAULT
  r(6, '2004', '90253-A', '3'),
  r(7, '2005', '90253-A', ''),
  r(8, '2005', '90253-A', '3'), // one bale, rows of two shades
  r(9, '2006', '90253-A', '', { status: 'sold' }),
  r(10, '2007', '90253-A', '', { warehouse: 'Kano office' }),
  r(11, '9001', '9006', '3'),
  r(12, '9002', '9006', 'Navy Blue'),
];

/* ── availableBales ─────────────────────────────────────────────────────── */

test('availableBales: a real shade finds exactly what it found before', () => {
  assert.deepEqual(transferService.availableBales(INV, 'Lagos', '90253-A', '3'), ['2004', '2005']);
  assert.deepEqual(transferService.availableBales(INV, 'lagos', '9006', ' 3 '), ['9001']);
  assert.deepEqual(transferService.availableBales(INV, 'Lagos', '9006', 'navy blue'), ['9002']);
  assert.deepEqual(transferService.availableBales(INV, 'Lagos', '9006', '5'), []);
});

test('availableBales: an empty shade, DEFAULT and (NO-SHADE) all find the bales with no shade', () => {
  const want = ['2001', '2002', '2003', '2005'];
  for (const s of ['', undefined, null, 'DEFAULT', 'default', '(NO-SHADE)']) {
    assert.deepEqual(transferService.availableBales(INV, 'Lagos', '90253-A', s), want, `shade ${JSON.stringify(s)}`);
  }
  assert.deepEqual(transferService.availableBales(INV, 'Lagos', '9006', 'DEFAULT'), [], 'no bale of 9006 lacks a shade');
});

/* ── linesKey / loadKey ─────────────────────────────────────────────────── */

test('linesKey: an empty shade, DEFAULT and (NO-SHADE) are one load', () => {
  const k = (shade) => transferGhosts.linesKey([{ design: '90253-A', shade, qty: 2 }]);
  assert.equal(k(''), '90253-a||2');
  assert.equal(k('DEFAULT'), k(''));
  assert.equal(k('(NO-SHADE)'), k(''));
  assert.equal(k(undefined), k(''));
  assert.equal(k(' default '), k(''));
  assert.equal(transferGhosts.loadKey({ from: 'Lagos', to: 'Kano office', lines: [{ design: '90253-A', shade: 'DEFAULT', qty: 2 }] }),
    transferGhosts.loadKey({ from: 'Lagos', to: 'Kano office', lines: [{ design: '90253-A', shade: '', qty: 2, bales: ['2001', '2002'] }] }));
});

test('linesKey: a real shade keys exactly as before', () => {
  assert.equal(transferGhosts.linesKey([{ design: '9006', shade: '3', qty: 2 }]), '9006|3|2');
  assert.equal(transferGhosts.linesKey([{ design: '9006', shade: ' Navy Blue ', qty: 1 }, { design: '77014', shade: '1', qty: 1 }]),
    '77014|1|1;9006|navy blue|1');
  assert.notEqual(transferGhosts.linesKey([{ design: '9006', shade: '3', qty: 2 }]),
    transferGhosts.linesKey([{ design: '9006', shade: '', qty: 2 }]), 'shade 3 is not "no shade"');
});

/* ── create / dispatch / receive ────────────────────────────────────────── */

function stub(row) {
  const calls = { transitions: [], txns: [], appends: [] };
  let current = row ? JSON.parse(JSON.stringify(row)) : null;
  const store = JSON.parse(JSON.stringify(INV));
  inventoryRepository.getAll = async () => JSON.parse(JSON.stringify(store));
  inventoryRepository.ensureRowUids = async (rows) => new Map(rows.map((x) => [x.rowIndex, x.baleUid]));
  inventoryRepository.transitionBales = async (pkgs, from, to, wh, opts = {}) => {
    calls.transitions.push({ pkgs, from, to, wh, opts });
    const uidSet = new Set((opts.uids || []).map(String));
    const rows = store.filter((x) => x.status === from && uidSet.has(String(x.baleUid)));
    rows.forEach((x) => { x.status = to; if (wh != null) x.warehouse = wh; });
    return rows.map((x) => ({ ...x }));
  };
  approvalQueueRepository.append = async (rec) => { calls.appends.push(rec); current = { ...rec, status: 'pending' }; return rec; };
  approvalQueueRepository.appendOnce = async (rec) => {
    await approvalQueueRepository.append(rec);
    return { created: true, existing: null };
  };
  approvalQueueRepository.getByRequestId = async () => (current ? JSON.parse(JSON.stringify(current)) : null);
  approvalQueueRepository.getAllPending = async () => (current && current.status === 'pending' ? [current] : []);
  approvalQueueRepository.updateStatus = async (id, status) => { current.status = status; return true; };
  approvalQueueRepository.updateActionJSON = async (id, patch) => { current.actionJSON = { ...current.actionJSON, ...patch }; return true; };
  transactionsRepository.append = async (t) => { calls.txns.push(t); };
  auditLogRepository.append = async () => {};
  return calls;
}

const ROW = (lines) => ({
  requestId: 'TR-1', user: 'admin1', status: 'pending',
  actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines, dispatcher: 'abdul', receiver: 'musa', stage: 'requested' },
});

test('createTransferRequest: a no-shade line is stored as the empty cell; a real shade as given', async () => {
  for (const shade of ['DEFAULT', '(NO-SHADE)', '', undefined]) {
    stub();
    const { aj } = await transferService.createTransferRequest({
      from: 'Lagos', to: 'Kano office',
      lines: [{ design: '90253-A', shade, qty: 2 }, { design: '9006', shade: '3', qty: 1 }, { design: '9006', shade: 'Navy Blue', qty: 1 }],
      requestedBy: 'admin1', dispatcher: 'abdul', receiver: 'musa',
    });
    assert.deepEqual(aj.lines, [
      { design: '90253-A', shade: '', qty: 2 },
      { design: '9006', shade: '3', qty: 1 },
      { design: '9006', shade: 'Navy Blue', qty: 1 },
    ], `shade ${JSON.stringify(shade)}`);
  }
});

test('dispatch: a DEFAULT line moves the picked bales, only their no-shade rows', async () => {
  const calls = stub(ROW([{ design: '90253-A', shade: 'DEFAULT', qty: 3 }]));
  const res = await transferService.dispatch('TR-1', 'abdul', [['2001', '2005', '2004']]);
  assert.equal(res.ok, true, res.message);
  // 2004 has shade 3 only: not in this line's scope. 2005's shade-3 row stays.
  assert.deepEqual(calls.transitions[0].pkgs, ['2001', '2005']);
  assert.deepEqual(calls.transitions[0].opts.uids, ['U-2', 'U-3', 'U-7']);
  assert.deepEqual(res.aj.dispatched, [{ design: '90253-A', shade: 'DEFAULT', requested: 3, sent: 2, bales: ['2001', '2005'] }]);
});

test('dispatch: an empty-shade line and a real-shade line pick as before', async () => {
  const calls = stub(ROW([{ design: '90253-A', shade: '', qty: 1 }, { design: '90253-A', shade: '3', qty: 2 }]));
  const res = await transferService.dispatch('TR-1', 'abdul', [['2002'], ['2004', '2005']]);
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(calls.transitions[0].opts.uids, ['U-4', 'U-6', 'U-8']);
});

test('receipt: the Transactions colour cell never holds a stand-in', async () => {
  const calls = stub(ROW([{ design: '90253-A', shade: 'DEFAULT', qty: 1 }, { design: '9006', shade: '3', qty: 1 }]));
  const d = await transferService.dispatch('TR-1', 'abdul', [['2001'], ['9001']]);
  assert.equal(d.ok, true, d.message);
  const rcv = await transferService.confirmReceipt('TR-1', 'musa');
  assert.equal(rcv.ok, true, rcv.message);
  assert.equal(calls.txns.length, 1);
  assert.equal(calls.txns[0].design, '90253-A+9006');
  assert.equal(calls.txns[0].color, '+3');
});
