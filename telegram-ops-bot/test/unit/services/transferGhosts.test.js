'use strict';
/**
 * TRF-20 — load identity and the ghost census, pinned on rows shaped like
 * the owner's 20-Sep-2026 export (references, dates and loads are real).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const g = require('../../../src/services/transferGhosts');

const ten9031 = Array.from({ length: 10 }, (_, i) => ({ design: '9031-D', shade: String(i + 1), qty: 1 }));
const row = (requestId, createdAt, status, stage, aj = {}) => ({
  requestId, user: '7430648262', status, createdAt,
  actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines: ten9031, stage, ...aj },
});

const ROWS = [
  // 18-Sep: one load raised three times; the third was dispatched.
  row('TR-20260918-001', '2026-09-18T13:00:03Z', 'pending', 'requested', { }),
  row('TR-20260918-002', '2026-09-18T13:12:34Z', 'pending', 'requested'),
  row('TR-20260918-003', '2026-09-18T15:03:30Z', 'pending', 'in_transit'),
  // 10-Aug: parked for admin review; the same load was received the same evening.
  row('TR-20260810-001', '2026-08-10T10:12:31Z', 'pending', 'admin_review', { from: 'IDUMOTA', lines: [{ design: '202/201', shade: '1', qty: 1 }] }),
  row('TR-20260810-014', '2026-08-10T20:28:26Z', 'approved', 'in_transit', { from: 'IDUMOTA', lines: [{ design: '202/201', shade: '1', qty: 1 }] }),
  // 10-Aug: declined then re-raised and received — the re-raise is NOT a ghost.
  row('TR-20260810-002', '2026-08-10T10:16:20Z', 'rejected', 'requested', { from: 'Kano office', to: 'IDUMOTA', lines: [{ design: '9006', shade: '7', qty: 1 }] }),
  row('TR-20260810-003', '2026-08-10T10:17:14Z', 'approved', 'in_transit', { from: 'Kano office', to: 'IDUMOTA', lines: [{ design: '9006', shade: '7', qty: 1 }] }),
  // Unique loads: never ghosts.
  row('TR-20260810-005', '2026-08-10T10:36:00Z', 'pending', 'admin_review', { from: 'Kano office', to: 'IDUMOTA', lines: [{ design: '77008', shade: '1', qty: 2 }] }),
  row('TR-20260921-001', '2026-09-21T00:10:00Z', 'pending', 'requested', { to: 'IDUMOTA', lines: [{ design: '9043-A', shade: '8', qty: 1 }] }),
  // Not a transfer at all.
  { requestId: 'x', status: 'pending', createdAt: '2026-09-01', actionJSON: { action: 'sale_bundle' } },
];

test('loadKey: route + line multiset, order- and case-insensitive, requester ignored', () => {
  const a = g.loadKey({ from: 'Lagos', to: 'Kano office', lines: [{ design: '9006', shade: '3', qty: 2 }, { design: '77014', shade: '1', qty: 1 }] });
  const b = g.loadKey({ from: 'lagos ', to: 'KANO OFFICE', lines: [{ design: '77014', shade: '1', qty: '1' }, { design: '9006', shade: '3', qty: 2 }, { design: 'zero', shade: '9', qty: 0 }] });
  assert.equal(a, b);
  assert.notEqual(a, g.loadKey({ from: 'Lagos', to: 'Kano office', lines: [{ design: '9006', shade: '3', qty: 3 }] }), 'a different quantity is a different load');
  assert.notEqual(a, g.loadKey({ from: 'Kano office', to: 'Lagos', lines: [{ design: '9006', shade: '3', qty: 2 }, { design: '77014', shade: '1', qty: 1 }] }), 'the reverse route is a different load');
});

test('findIdenticalOpen: returns the OLDEST open twin, ignores closed rows and knowing duplicates', () => {
  const open = ROWS.filter((r) => r.status === 'pending');
  const hit = g.findIdenticalOpen(open, { from: 'Lagos', to: 'Kano office', lines: ten9031 });
  assert.equal(hit.requestId, 'TR-20260918-001', 'the first one raised is the one to open');
  assert.equal(g.findIdenticalOpen(open, { from: 'Lagos', to: 'Kano office', lines: [{ design: '9999', shade: '1', qty: 1 }] }), null);
  const marked = open.map((r) => ({ ...r, actionJSON: { ...r.actionJSON, duplicateOf: 'TR-x' } }));
  assert.equal(g.findIdenticalOpen(marked, { from: 'Lagos', to: 'Kano office', lines: ten9031 }).requestId, 'TR-20260918-001', 'a row sent anyway still blocks the next send — it is the only open order for that load once its original closes');
});

test('findGhosts: the 18-Sep twins and the 10-Aug parked row are ghosts; re-raises and unique loads are not', () => {
  const found = g.findGhosts(ROWS);
  assert.deepEqual(found.map((f) => f.ghost.requestId), ['TR-20260810-001', 'TR-20260918-001', 'TR-20260918-002']);
  const byGhost = Object.fromEntries(found.map((f) => [f.ghost.requestId, f]));
  assert.equal(byGhost['TR-20260918-001'].twin.requestId, 'TR-20260918-003');
  assert.match(byGhost['TR-20260918-001'].reason, /in transit/);
  assert.equal(byGhost['TR-20260810-001'].twin.requestId, 'TR-20260810-014');
  assert.match(byGhost['TR-20260810-001'].reason, /received/);
  assert.ok(!found.some((f) => f.ghost.requestId === 'TR-20260810-003'), 'a re-raise after a decline is the real transfer');
  assert.ok(!found.some((f) => f.ghost.requestId === 'TR-20260921-001'), 'a unique load is never a ghost');
  assert.ok(!found.some((f) => f.ghost.requestId === 'TR-20260918-003'), 'an in-transit row is never a ghost');
});

test('staleOpen: old open rows that are not ghosts', () => {
  const now = Date.parse('2026-09-22T00:00:00Z');
  const stale = g.staleOpen(ROWS, 14, now).map((r) => r.requestId);
  assert.deepEqual(stale, ['TR-20260810-005'], 'six weeks at admin review, unique load');
  assert.ok(!stale.includes('TR-20260810-001'), 'ghosts are listed as ghosts, not as stale');
});

test('findGhosts: an OLDER received twin never makes a fresh re-order a ghost; it is stale work instead', () => {
  const old = row('TR-20260801-001', '2026-08-01T09:00:00Z', 'approved', 'in_transit', { from: 'Lagos', to: 'Kano office', lines: ten9031 });
  const fresh = row('TR-20260922-001', '2026-09-22T09:00:00Z', 'pending', 'requested', { from: 'Lagos', to: 'Kano office', lines: ten9031 });
  assert.deepEqual(g.findGhosts([old, fresh]), [], 'the received twin is older — this is a new order');
  const now = Date.parse('2026-10-20T00:00:00Z');
  assert.deepEqual(g.staleOpen([old, fresh], 14, now).map((r) => r.requestId), ['TR-20260922-001'], 'so it surfaces as stale, not as a ghost');
});

test('findGhosts: a row an admin knowingly sent anyway is an intended second order, never a ghost', () => {
  const a = row('TR-20260918-001', '2026-09-18T13:00:00Z', 'approved', 'in_transit');
  const b = row('TR-20260918-004', '2026-09-18T13:30:00Z', 'pending', 'requested', { duplicateOf: 'TR-20260918-001' });
  assert.deepEqual(g.findGhosts([a, b]), []);
  assert.deepEqual(g.staleOpen([a, b], 1, Date.parse('2026-09-25T00:00:00Z')).map((r) => r.requestId), ['TR-20260918-004']);
});

/* ── TRF-25 (12-Dec-2026): a marked second order makes no ghost ─────────── */

test('TRF-25 every open twin is returned, oldest first', () => {
  const load = { from: 'Lagos', to: 'Kano office', lines: ten9031 };
  const all = g.findAllIdenticalOpen(ROWS, load);
  assert.deepEqual(all.map((r) => r.requestId), ['TR-20260918-001', 'TR-20260918-002', 'TR-20260918-003']);
  assert.equal(g.findIdenticalOpen(ROWS, load).requestId, 'TR-20260918-001', 'the Send guard still answers with the oldest');
  assert.deepEqual(g.findAllIdenticalOpen(ROWS, { from: 'Kano office', to: 'Lagos', lines: ten9031 }), []);
});

test('TRF-25 a second order sent knowingly never turns the original into a ghost', () => {
  const lines = [{ design: '9006', shade: '3', qty: 5 }];
  const mk = (id, at, status, stage, aj = {}) => ({
    requestId: id, user: '4242', status, createdAt: at,
    actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', lines, stage, ...aj },
  });
  // The original waits for dispatch; the marked second order is on the road, or already received.
  for (const [status, stage] of [['pending', 'in_transit'], ['approved', 'in_transit']]) {
    const rows = [
      mk('TR-20261211-001', '2026-12-11T08:00:00Z', 'pending', 'requested'),
      mk('TR-20261211-002', '2026-12-11T09:00:00Z', status, stage, { duplicateOf: 'TR-20261211-001' }),
    ];
    assert.deepEqual(g.findGhosts(rows), [], `the original is a real order (${status}/${stage})`);
    // …and when it really was abandoned it is a human's call: it shows as stale.
    const stale = g.staleOpen(rows, 14, Date.parse('2027-01-10T00:00:00Z'));
    assert.equal(stale.some((r) => r.requestId === 'TR-20261211-001'), true);
  }
  // An unmarked twin that went further still makes the open row a ghost, as before.
  const plain = [
    mk('TR-20261211-001', '2026-12-11T08:00:00Z', 'pending', 'requested'),
    mk('TR-20261211-002', '2026-12-11T09:00:00Z', 'pending', 'in_transit'),
  ];
  assert.deepEqual(g.findGhosts(plain).map((x) => x.ghost.requestId), ['TR-20261211-001']);
});
