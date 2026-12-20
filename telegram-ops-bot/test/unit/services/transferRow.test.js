'use strict';
/** TRF-20 (3/8) — the one transfer row: date · dot · route · quantity (owner, 22-Sep-2026). */
const test = require('node:test');
const assert = require('node:assert/strict');
const row = require('../../../src/services/transferRow');

const mk = (requestId, status, aj) => ({ requestId, status, actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', ...aj } });
const ten = [{ design: '9031-D', shade: '1', qty: 4 }, { design: '9031-D', shade: '2', qty: 6 }];

test('label: the owner\'s shape, one per state', () => {
  assert.equal(row.label(mk('TR-20260918-002', 'pending', { stage: 'requested', lines: ten })), '18Sep·02 · 🔴 LAG▸KAN · 10B');
  assert.equal(row.label(mk('TR-20260918-003', 'pending', { stage: 'in_transit', bales: ['a', 'b', 'c'], lines: ten })), '18Sep·03 · 🟡 LAG▸KAN · 3B', 'in transit counts the bales actually logged');
  assert.equal(row.label(mk('TR-20260810-001', 'pending', { stage: 'admin_review', from: 'IDUMOTA', lines: [{ design: '202/201', shade: '1', qty: 5 }] })), '10Aug·01 · 🛂 IDU▸KAN · 5B');
  assert.equal(row.label(mk('TR-20260917-001', 'approved', { stage: 'in_transit', from: 'IDUMOTA', bales: ['1', '2', '3', '4'] })), '17Sep·01 · 🟢 IDU▸KAN · 4B');
  assert.equal(row.label(mk('TR-20260810-002', 'rejected', { stage: 'requested', lines: ten })), '10Aug·02 · ❌ LAG▸KAN · 10B');
});

test('label: a knowing duplicate is marked; a multi-design load stays one short row', () => {
  const dup = mk('TR-20260918-004', 'pending', { stage: 'requested', lines: ten, duplicateOf: 'TR-20260918-002' });
  assert.equal(row.label(dup), '18Sep·04 · ⧉🔴 LAG▸KAN · 10B');
  const many = mk('TR-20260802-002', 'pending', { stage: 'requested', from: 'IDUMOTA', lines: [
    { design: '202/201', shade: '1', qty: 1 }, { design: '77008', shade: '2', qty: 1 }, { design: '77019', shade: '3', qty: 1 }, { design: '9037-D', shade: '', qty: 5 }] });
  assert.equal(row.label(many), '02Aug·02 · 🔴 IDU▸KAN · 8B', 'no design on the row — it would crowd the chip');
});

test('label: loose thans print as T; a legacy row with no route drops that segment', () => {
  const legacy = { requestId: 'abc1d2e3-0000-4000-8000-000000000000', status: 'pending', actionJSON: { action: 'transfer_than', packageNo: '5801', thanNo: 3, warehouse: 'Kano office' } };
  assert.equal(row.label(legacy), 'R-ABC1 · 🔴 ?▸KAN · 1T');
  const none = { requestId: 'abc1d2e3-0000-4000-8000-000000000000', status: 'pending', actionJSON: { action: 'transfer_than', packageNo: '5801', thanNo: 3 } };
  assert.equal(row.label(none), 'R-ABC1 · 🔴 · 1T');
});

test('duty: the verb follows the STAGE — a parked transfer is an approval, not a dispatch', () => {
  assert.deepEqual(row.duty(mk('TR-20260810-001', 'pending', { stage: 'admin_review' })).verb, 'Approve');
  assert.deepEqual(row.duty(mk('TR-20260918-002', 'pending', { stage: 'requested' })).verb, 'Dispatch');
  assert.deepEqual(row.duty(mk('TR-20260918-003', 'pending', { stage: 'in_transit' })).verb, 'Receive');
  assert.equal(row.dutyLabel(mk('TR-20260810-001', 'pending', { stage: 'admin_review', from: 'IDUMOTA', lines: [{ design: '202/201', shade: '1', qty: 5 }] })), '🛂 Approve · 10Aug·01 · IDU▸KAN · 5B');
});

test('TRF-21 label: part-way through a receipt the quantity reads received/total; settled rows keep the plain count', () => {
  const ten = Array.from({ length: 10 }, (_, i) => String(i + 1));
  const part = mk('TR-20260918-003', 'pending', { stage: 'in_transit', bales: ten, receivedBales: ['1', '2', '3', '4', '5', '6'] });
  assert.equal(row.label(part), '18Sep·03 · 🟡 LAG▸KAN · 6/10B');
  assert.equal(row.receivedCount(part), 6);
  assert.equal(row.dutyLabel(part), '📦 Receive · 18Sep·03 · LAG▸KAN · 6/10B');
  assert.match(row.duty(part).line, /6 of 10 received — confirm the rest/);
  const done = mk('TR-20260918-003', 'approved', { stage: 'in_transit', bales: ten, receivedBales: ten });
  assert.equal(row.label(done), '18Sep·03 · 🟢 LAG▸KAN · 10B', 'received in full — no fraction');
  assert.equal(row.receivedCount(done), 0);
  const fresh = mk('TR-20260918-003', 'pending', { stage: 'in_transit', bales: ten });
  assert.equal(row.label(fresh), '18Sep·03 · 🟡 LAG▸KAN · 10B', 'nothing received yet — unchanged');
  const stray = mk('TR-20260918-003', 'pending', { stage: 'in_transit', bales: ten, receivedBales: ['ZZ'] });
  assert.equal(row.label(stray), '18Sep·03 · 🟡 LAG▸KAN · 10B', 'a number the transfer never carried does not count');
  const closed = mk('TR-20260918-003', 'rejected', { stage: 'in_transit', bales: ten, receivedBales: ['1', '2', '3', '4', '5', '6'] });
  assert.equal(row.label(closed), '18Sep·03 · ❌ LAG▸KAN · 6/10B', 'rejected after a partial delivery keeps the split');
});

/* ── TRF-26 — complete bales (B) and loose thans (t) ─────────────────────── */

// Spec 3.2 in short: 9031-C Gray 2B + 6t, Black 1B + 4t, White 3t; 9043-B 1B (4B + 13t).
const BT_LINES = [
  { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 },
  { design: '9031-C', shade: '6', shadeName: 'Black', qty: 1, thans: 4 },
  { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 },
  { design: '9043-B', shade: '9', qty: 1 },
];
const BT_LOAD = {
  unitMode: 'bt',
  bales: ['8801', '8802', '8805', '8830'],
  openedBales: ['8803', '8806', '8815'],
  units: ['8801', '8802', '8805', '8830', 't#0', 't#1', 't#2'],
  dispatched: [
    { design: '9031-C', shade: '3', shadeName: 'Gray', requested: 2, sent: 2, bales: ['8801', '8802'], baleThans: 10, reqThans: 6, thans: 6 },
    { design: '9031-C', shade: '6', shadeName: 'Black', requested: 1, sent: 1, bales: ['8805'], baleThans: 5, reqThans: 4, thans: 4 },
    { design: '9031-C', shade: '1', shadeName: 'White', requested: 0, sent: 0, bales: [], baleThans: 0, reqThans: 3, thans: 3 },
    { design: '9043-B', shade: '9', requested: 1, sent: 1, bales: ['8830'], baleThans: 5, reqThans: 0, thans: 0 },
  ],
};

test('TRF-26 label: an order that carries loose thans reads B + t; once logged, the load', () => {
  assert.equal(row.label(mk('TR-20261219-001', 'pending', { stage: 'requested', unitMode: 'bt', lines: BT_LINES })), '19Dec·01 · 🔴 LAG▸KAN · 4B + 13t');
  const loadMore = { ...BT_LOAD, dispatched: BT_LOAD.dispatched.map((d, i) => (i === 0 ? { ...d, thans: 8 } : d)) };
  assert.equal(row.label(mk('TR-20261219-001', 'pending', { stage: 'in_transit', lines: BT_LINES, ...loadMore })), '19Dec·01 · 🟡 LAG▸KAN · 4B + 15t', 'the load, not the order');
  assert.equal(row.label(mk('TR-20261219-001', 'approved', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD, receivedBales: BT_LOAD.units })), '19Dec·01 · 🟢 LAG▸KAN · 4B + 13t');
  const thansOnly = [{ design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }];
  assert.equal(row.label(mk('TR-20261219-002', 'pending', { stage: 'requested', unitMode: 'bt', lines: thansOnly })), '19Dec·02 · 🔴 LAG▸KAN · 3t');
});

test('TRF-26 label and duty: part-way through a receipt the fraction is 2/4B + 6/19t; a reject after it keeps it', () => {
  const part = mk('TR-20261219-001', 'pending', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD, receivedBales: ['8801', 't#0'] });
  assert.equal(row.label(part), '19Dec·01 · 🟡 LAG▸KAN · 1/4B + 6/13t');
  assert.deepEqual(row.receivedUnits(part), ['8801', 't#0']);
  assert.equal(row.receivedCount(part), 1, 'the legacy count is the bales only and is not what the row prints');
  assert.equal(row.dutyLabel(part), '📦 Receive · 19Dec·01 · LAG▸KAN · 1/4B + 6/13t');
  assert.equal(row.duty(part).line, '🚚 1/4B + 6/13t received — confirm the rest as it arrives');
  const looseOnly = mk('TR-20261219-001', 'pending', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD, receivedBales: ['t#2'] });
  assert.equal(row.label(looseOnly), '19Dec·01 · 🟡 LAG▸KAN · 0/4B + 3/13t', 'loose thans alone received');
  const closed = mk('TR-20261219-001', 'rejected', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD, receivedBales: ['8801', 't#0'] });
  assert.equal(row.label(closed), '19Dec·01 · ❌ LAG▸KAN · 1/4B + 6/13t');
  const fresh = mk('TR-20261219-001', 'pending', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD });
  assert.equal(row.duty(fresh).line, '🚚 in transit — confirm receipt');
  assert.equal(row.label(mk('TR-20261219-001', 'pending', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD, receivedBales: ['t#9', 'ZZ'] })), '19Dec·01 · 🟡 LAG▸KAN · 4B + 13t', 'units the load never carried do not count');
});

test('TRF-26: a transfer of complete bales logged the new way keeps today\'s label, duty and legend (section 6)', () => {
  const lines = [{ design: '9043-B', shade: '9', qty: 2 }];
  const aj = {
    stage: 'in_transit', unitMode: 'bt', lines, bales: ['8830', '8831'], units: ['8830', '8831'], openedBales: [],
    dispatched: [{ design: '9043-B', shade: '9', requested: 2, sent: 2, bales: ['8830', '8831'], baleThans: 10, reqThans: 0, thans: 0 }],
    receivedBales: ['8830'],
  };
  const r = mk('TR-20261219-003', 'pending', aj);
  assert.equal(row.label(r), '19Dec·03 · 🟡 LAG▸KAN · 1/2B');
  assert.match(row.duty(r).line, /1 of 2 received — confirm the rest/);
  assert.equal(row.legendFor([r]), row.LEGEND);
  assert.equal(row.legendFor([]), row.LEGEND);
});

test('TRF-26 legend: a list that holds a transfer with loose thans says what t is', () => {
  const plain = mk('TR-20260918-002', 'pending', { stage: 'requested', lines: ten });
  const bt = mk('TR-20261219-001', 'pending', { stage: 'requested', unitMode: 'bt', lines: BT_LINES });
  assert.equal(row.legendFor([plain]), row.LEGEND);
  assert.equal(row.legendFor([plain, bt]), row.LEGEND_BT);
  assert.match(row.LEGEND_BT, /B complete bales · t loose thans · 2\/4B \+ 6\/19t = received so far/);
});
