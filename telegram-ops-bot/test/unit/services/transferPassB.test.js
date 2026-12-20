'use strict';
/**
 * TRF-26 (review of the whole feature, pass B, B7) — the pure tests the
 * planted faults showed missing: S22 (a units row recorded without baleAt) and
 * S23 (a row on the road whose every unit is received), and B1's one rule.
 * Made-up numbers only.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const row = require('../../../src/services/transferRow');
const transferUnits = require('../../../src/services/transferUnits');

const mk = (requestId, status, aj) => ({ requestId, status, actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', ...aj } });
const BT_LINES = [
  { design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 },
  { design: '9043-B', shade: '9', qty: 1 },
];
const BT_LOAD = {
  unitMode: 'bt',
  bales: ['8801', '8802', '8830'],
  units: ['8801', '8802', '8830', 't#0'],
  dispatched: [
    { design: '9031-C', shade: '3', shadeName: 'Gray', requested: 2, sent: 2, bales: ['8801', '8802'], baleThans: 10, reqThans: 6, thans: 6 },
    { design: '9043-B', shade: '9', requested: 1, sent: 1, bales: ['8830'], baleThans: 5, reqThans: 0, thans: 0 },
  ],
};

test('S23: a row still on the road whose every unit is received reads the plain B + t, never 3/3B + 6/6t', () => {
  const all = mk('TR-20261219-001', 'pending', { stage: 'in_transit', lines: BT_LINES, ...BT_LOAD, receivedBales: [...BT_LOAD.units] });
  assert.equal(row.label(all), '19Dec·01 · 🟡 LAG▸KAN · 3B + 6t');
  assert.deepEqual(row.receivedUnits(all), []);
  assert.equal(row.duty(all).line, '🚚 in transit — confirm receipt');
  assert.equal(row.qty(all.actionJSON, all), '3B + 6t');
});

test('S22: a units row recorded without baleAt — a received complete bale never takes the loose than of another bale of its number', () => {
  const aj = {
    baleUids: ['A1', 'A2', 'L1'], units: ['746', 't#1'],
    dispatched: [
      { design: '9031-C', shade: '3', requested: 1, sent: 1, bales: ['746'], baleThans: 2, reqThans: 0, thans: 0, thanUids: [] },
      { design: '9031-C', shade: '3', requested: 0, sent: 0, bales: [], baleThans: 0, reqThans: 1, thans: 1, thanUids: ['L1'], looseFrom: [{ packageNo: '746', thans: 1 }] },
    ],
  };
  const rows = [
    { baleUid: 'A1', packageNo: '746', arrivalBatch: 'Dec26' },
    { baleUid: 'A2', packageNo: '746', arrivalBatch: 'Dec26' },
    { baleUid: 'L1', packageNo: '746', arrivalBatch: 'Jul26' },
  ];
  assert.equal(transferUnits.hasBaleAt(aj), false);
  assert.deepEqual(transferUnits.unitRecordUids(aj, ['746'], rows).sort(), ['A1', 'A2']);
  assert.deepEqual(transferUnits.unitRecordUids(aj, ['t#1'], rows), ['L1']);
});

test('B1: the one rule — B + t when a load carries loose thans OR a line went beyond its order; a load at most its order does not', () => {
  const line = (sent, requested, thans = 0, reqThans = 0) => ({ design: '9043-B', shade: '9', sent, requested, thans, reqThans, bales: [] });
  assert.equal(transferUnits.loadInBt({ dispatched: [line(2, 1)] }), true, 'more bales than ordered');
  assert.equal(transferUnits.loadInBt({ pendingDispatch: { dispatched: [line(2, 1)] } }), true, 'a parked package too');
  assert.equal(transferUnits.loadInBt({ dispatched: [line(1, 2)] }), false, 'less: today\'s words');
  assert.equal(transferUnits.loadInBt({ dispatched: [line(1, 1)] }), false, 'equal: today\'s words');
  assert.equal(transferUnits.loadInBt({ dispatched: [line(1, 1, 2, 0)] }), true, 'loose thans');
  assert.equal(transferUnits.loadInBt({ dispatched: [{ design: '9043-B', shade: '9', sent: 3, requested: 1, bales: [] }] }), false, 'a legacy line is never read so');
});
