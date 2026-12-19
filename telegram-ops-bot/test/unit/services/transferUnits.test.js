'use strict';

/**
 * TRF-26 — the pure module of complete bales (`B`) and loose thans (`t`).
 * Spec: specs/TRF-26_BALES_AND_LOOSE_THANS.md §5b. Made-up rows only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const U = require('../../../src/services/transferUnits');

let seq = 0;
function row(n, th, o = {}) {
  seq += 1;
  return {
    rowIndex: o.rowIndex || seq + 1, packageNo: n, thanNo: th, yards: o.y || 30,
    design: o.design || '9031-C', shade: o.shade !== undefined ? o.shade : '3',
    status: o.status || 'available', warehouse: o.wh || 'Store A',
    arrivalBatch: o.c !== undefined ? o.c : 'Dec26', baleUid: o.uid || `U-${n}-${th}-${seq}`,
    _legacy: !!o.legacy,
  };
}

/* ── the bale key and the holding ─────────────────────────────────────── */

test('bKey: 0746 and 746 are one bale; container and design count', () => {
  assert.equal(U.bKey({ design: 'd1', n: '0746', c: 'dec26' }), U.bKey({ design: 'D1', n: '746', c: 'DEC26' }));
  assert.notEqual(U.bKey({ design: 'D1', n: '746', c: 'Dec26' }), U.bKey({ design: 'D1', n: '746', c: 'Jul26' }));
  assert.equal(U.bKey(row('746', 1, { design: 'D1' })), U.bKey({ design: 'D1', n: '0746', c: 'Dec26' }));
});

test('holdingOf: a bale with one sold than (spelled 0746 on that row) is opened, its other thans loose', () => {
  const rows = [row('746', 1), row('746', 2), row('0746', 3, { status: 'sold' }), row('801', 1), row('801', 2)];
  const h = U.holdingOf(rows, 'Store A', '9031-C', '3');
  assert.deepEqual(h.complete.map((b) => b.n), ['801']);
  assert.deepEqual(h.opened.map((b) => [b.n, b.rows.length]), [['746', 2]]);
  assert.deepEqual(h.counts, { bales: 1, thans: 2 });
  assert.equal(h.complete[0].thans, 2);
});

test('holdingOf: completeness is judged on the WHOLE bale, then split by shade (multi-shade bale is complete under each)', () => {
  const rows = [row('900', 1, { shade: '3' }), row('900', 2, { shade: '6' }), row('901', 1, { shade: '6' })];
  const s3 = U.holdingOf(rows, 'Store A', '9031-C', '3');
  assert.deepEqual(s3.complete.map((b) => [b.n, b.mixed, b.thans]), [['900', true, 2]]);
  assert.equal(s3.counts.thans, 0, 'never read as loose');
  const s6 = U.holdingOf(rows, 'Store A', '9031-C', '6');
  assert.deepEqual(s6.complete.map((b) => b.n).sort(), ['900', '901']);
  const all = U.holdingOf(rows, 'Store A', '9031-C');
  assert.deepEqual(all.counts, { bales: 2, thans: 0 });
  assert.equal(all.complete.find((b) => b.n === '900').mixed, true);
});

test('holdingOf: a bale split between two stores is loose in both; on the road is loose at the source', () => {
  const rows = [row('950', 1), row('950', 2, { wh: 'Store B' }), row('951', 1), row('951', 2, { status: 'in_transit', wh: 'Store B' })];
  assert.deepEqual(U.holdingOf(rows, 'Store A', '9031-C', '3').counts, { bales: 0, thans: 2 });
  assert.deepEqual(U.holdingOf(rows, 'Store B', '9031-C', '3').counts, { bales: 0, thans: 1 });
});

test('holdingOf: one number in two containers is two bales; rows with no number are only counted', () => {
  const rows = [row('960', 1, { c: 'Dec26' }), row('960', 1, { c: 'Jul26' }), row('960', 2, { c: 'Jul26', status: 'sold' }), row('', 1)];
  const h = U.holdingOf(rows, 'Store A', '9031-C', '3');
  assert.deepEqual(h.complete.map((b) => b.c), ['Dec26']);
  assert.deepEqual(h.opened.map((b) => b.c), ['Jul26']);
  assert.equal(h.unnumbered, 1);
  assert.deepEqual(h.counts, { bales: 1, thans: 1 });
});

test('designHoldings / shadeHoldings: the chip figures', () => {
  const rows = [row('1', 1), row('1', 2), row('2', 1), row('2', 2, { status: 'sold' }), row('3', 1, { shade: '' }), row('4', 1, { design: 'X1' })];
  assert.deepEqual(U.designHoldings(rows, 'Store A').map((d) => [d.design, d.bales, d.thans]), [['9031-C', 2, 1], ['X1', 1, 0]]);
  assert.deepEqual(U.shadeHoldings(rows, 'Store A', '9031-C').map((d) => [d.shade, d.bales, d.thans]), [['3', 1, 1], ['', 1, 0]]);
});

/* ── order lines and words ────────────────────────────────────────────── */

test('normaliseLine: a line without thans is exactly the line of before; new keys only when set', () => {
  assert.deepEqual(U.normaliseLine({ design: 'D', shade: 'DEFAULT', qty: '2', bales: ['801', ' 802 ', '801', '803'] }),
    { design: 'D', shade: '', qty: 2, bales: ['801', '802'] });
  assert.deepEqual(Object.keys(U.normaliseLine({ design: 'D', shade: '3', qty: 1 })), ['design', 'shade', 'qty']);
  assert.deepEqual(U.normaliseLine({ design: 'D', shade: '3', qty: 0, thans: '6', shadeName: ' Gray ', looseFrom: [{ packageNo: '8815', thans: 3 }, { packageNo: 't#0', thans: 1 }, { packageNo: '', thans: 2 }] }),
    { design: 'D', shade: '3', qty: 0, thans: 6, looseFrom: [{ packageNo: '8815', thans: 3 }], shadeName: 'Gray' });
});

test('counts and words: requestCounts, loadCounts, carriesLoose, qtyText, lineQtyText, shadeText', () => {
  const aj = { lines: [{ design: 'D', shade: '3', qty: 2, thans: 6, shadeName: 'Gray' }, { design: 'D', shade: '9', qty: 1 }] };
  assert.deepEqual(U.requestCounts(aj), { bales: 3, thans: 6 });
  assert.equal(U.carriesLoose(aj), true);
  assert.equal(U.qtyText(U.requestCounts(aj)), '3B + 6t');
  assert.equal(U.lineQtyText(aj.lines[0]), '· 2B + 6t');
  assert.equal(U.lineQtyText(aj.lines[1]), '×1', 'a line with no thans keeps today\'s words');
  assert.equal(U.shadeText(aj.lines[0]), '3 - Gray');
  assert.equal(U.shadeText(aj.lines[1]), 'Shade 9');
  assert.equal(U.shadeText({ shade: '' }), 'Mixed');
  const pd = { pendingDispatch: { dispatched: [{ sent: 2, thans: 4, baleThans: 10 }] } };
  assert.deepEqual(U.loadCounts(pd), { bales: 2, thans: 4, baleThans: 10 });
  assert.equal(U.carriesLoose(pd), true);
});

test('legacy rows: every reader answers as today', () => {
  const legacy = { lines: [{ design: 'D', shade: '3', qty: 2 }], bales: ['801', '802'], dispatched: [{ design: 'D', shade: '3', requested: 2, sent: 2, bales: ['801', '802'] }] };
  assert.equal(U.carriesLoose(legacy), false);
  assert.deepEqual(U.unitsOf(legacy), ['801', '802']);
  assert.equal(U.diffWords(legacy.dispatched[0]), '');
  assert.equal(U.loadDiffLine(legacy), '');
  assert.equal(U.totalLine(legacy), '');
  assert.equal(U.unitLabel(legacy, '801'), '801');
  assert.equal(U.unitList(legacy, ['801', '802']), '801, 802');
  assert.deepEqual(U.unitCounts(legacy, ['801']), { bales: 1, thans: 0 });
  assert.equal(U.fractionText(legacy, ['801']), '1/2B');
  assert.equal(U.linesKeyPart(legacy.lines[0]), '');
  assert.equal(U.isV2Picks([['801']]), false);
  assert.deepEqual(U.receiptItems(legacy, ['801']).map((x) => x.label), ['801']);
});

/* ── the load ─────────────────────────────────────────────────────────── */

const LOAD = {
  lines: [{ design: '9031-C', shade: '3', shadeName: 'Gray', qty: 2, thans: 6 }, { design: '9031-C', shade: '1', shadeName: 'White', qty: 0, thans: 3 }, { design: '9043-B', shade: '9', qty: 1 }],
  bales: ['8801', '8802', '8830'], openedBales: ['8803', '8810', '8815'],
  units: ['8801', '8802', '8830', 't#0', 't#1'],
  dispatched: [
    { design: '9031-C', shade: '3', shadeName: 'Gray', requested: 2, sent: 2, bales: ['8801', '8802'], baleThans: 10, reqThans: 6, thans: 8, thanUids: ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'], looseFrom: [{ packageNo: '8803', thans: 4 }, { packageNo: '8810', thans: 4 }] },
    { design: '9031-C', shade: '1', shadeName: 'White', requested: 0, sent: 0, bales: [], baleThans: 0, reqThans: 3, thans: 3, thanUids: ['W1', 'W2', 'W3'], looseFrom: [{ packageNo: '8815', thans: 3 }] },
    { design: '9043-B', shade: '9', requested: 1, sent: 1, bales: ['8830'], baleThans: 5, reqThans: 0, thans: 0, thanUids: [], looseFrom: [] },
  ],
  differs: true,
};

test('the load in words: totals, diffs, the admin\'s three views', () => {
  assert.equal(U.totalLine(LOAD), 'Total thans: 26 (15 in 3 bales + 11 loose)');
  assert.equal(U.diffWords(LOAD.dispatched[0]), '⚠️ ordered 2B + 6t');
  assert.equal(U.diffWords(LOAD.dispatched[1]), '');
  assert.equal(U.loadDiffLine(LOAD), '⚠️ The load differs from the order: sent 3B + 11t of 3B + 9t ordered');
  assert.deepEqual(U.adminLines(LOAD.dispatched[0], 'b'), [' • 3 - Gray · 2B + 8t']);
  assert.deepEqual(U.adminLines(LOAD.dispatched[0], 't'), [' • 3 - Gray · 18 thans (10 in 2 bales + 8 loose)']);
  assert.deepEqual(U.adminLines(LOAD.dispatched[0], 'n'), [' • 3 - Gray · 2B + 8t', '    Bales: 8801, 8802', '    Loose from: 8803 (4), 8810 (4)']);
  assert.deepEqual(U.adminLines(LOAD.dispatched[0], 'n', { cap: 1 }).slice(1), ['    Bales: 8801 … (+1)', '    Loose from: 8803 (4) … (+1)']);
  assert.equal(U.viewChip('b'), '🔁 Show in thans');
  assert.equal(U.viewChip('t'), '🔁 Show bale numbers');
  assert.equal(U.viewChip('n'), '🔁 Show bales + thans');
  assert.equal(U.nextView('n'), 'b');
  assert.equal(U.totalLine({ dispatched: [{ sent: 0, thans: 3 }] }), 'Total thans: 3 (3 loose)');
});

test('tokens: grammar, numbersOnly, labels, lists, counts, fractions', () => {
  assert.equal(U.looseToken(4), 't#4');
  assert.equal(U.isLooseToken('T#12'), true);
  assert.equal(U.isLooseToken('t#'), false);
  assert.equal(U.isLooseToken('8801'), false);
  assert.equal(U.tokenIndex('t#1'), 1);
  assert.equal(U.tokenIndex('8801'), -1);
  assert.deepEqual(U.numbersOnly(['8801', 't#0', ' t#1 ', '8830']), ['8801', '8830']);
  assert.equal(U.unitLabel(LOAD, 't#0'), '🧵 Gray · 8 loose');
  assert.equal(U.unitList(LOAD, ['8801', '8802', 't#0', 't#1']), '8801, 8802 + 🧵 Gray · 8 loose + 🧵 White · 3 loose');
  assert.equal(U.unitList(LOAD, ['8801', '8802', '8830', 't#1'], 1), '8801 … (+2) + 🧵 White · 3 loose');
  assert.deepEqual(U.unitCounts(LOAD, ['8801', 't#0']), { bales: 1, thans: 8 });
  assert.equal(U.fractionText(LOAD, ['8801', 't#1']), '1/3B + 3/11t');
  assert.equal(U.fractionText({ units: ['t#0'], dispatched: [{ thans: 4 }] }, []), '0/4t', 'a zero-total part is left out');
});

test('unitLabel: two units that would read the same get their design, then their line', () => {
  const aj = {
    units: ['t#0', 't#1', 't#2'],
    dispatched: [
      { design: '9031-C', shade: '3', shadeName: 'Gray', thans: 2 },
      { design: '9043-B', shade: '3', shadeName: 'Gray', thans: 3 },
      { design: '9050', shade: '1', thans: 1 },
    ],
  };
  assert.equal(U.unitLabel(aj, 't#0'), '🧵 9031-C Gray · 2 loose');
  assert.equal(U.unitLabel(aj, 't#1'), '🧵 9043-B Gray · 3 loose');
  assert.equal(U.unitLabel(aj, 't#2'), '🧵 Shade 1 · 1 loose');
  const same = { units: ['t#0', 't#1'], dispatched: [{ design: 'D', shade: '3', thans: 1 }, { design: 'D', shade: '3', thans: 2 }] };
  assert.equal(U.unitLabel(same, 't#1'), '🧵 D Shade 3 (line 2) · 2 loose');
});

test('uidsOfUnits: a token is its line\'s thans still on the road; a number never takes a loose than', () => {
  const rows = [
    { baleUid: 'B1', packageNo: '8801' }, { baleUid: 'B2', packageNo: '08801' },
    { baleUid: 'L1', packageNo: '8803' }, { baleUid: 'L2', packageNo: '8803' },
  ];
  const aj = { units: ['8801', 't#0'], dispatched: [{ thans: 2, thanUids: ['L1', 'L2'] }] };
  // Review of step 1: the result also carries `stale` and `all`; here only uids and empty are asserted.
  const ue = (r) => ({ uids: r.uids, empty: r.empty });
  assert.deepEqual(ue(U.uidsOfUnits(aj, ['8801'], rows, ['B1', 'B2', 'L1', 'L2'])), { uids: ['B1', 'B2'], empty: [] });
  assert.deepEqual(ue(U.uidsOfUnits(aj, ['t#0'], rows, ['B1', 'L2'])), { uids: ['L2'], empty: [] });
  assert.deepEqual(ue(U.uidsOfUnits(aj, ['8803'], rows, ['L1', 'L2'])), { uids: [], empty: ['8803'] }, 'an opened number is never a unit');
  assert.deepEqual(ue(U.uidsOfUnits(aj, ['t#0', '8801'], rows, ['B1'])), { uids: ['B1'], empty: ['t#0'] });
});

test('receiptItems: one item per unit, grouped by line', () => {
  assert.deepEqual(U.receiptItems(LOAD, ['8801', 't#1']), [
    { unit: '8801', label: '8801', group: '9031-C / 3 - Gray' },
    { unit: 't#1', label: '🧵 White · 3 loose', group: '9031-C / 1 - White' },
  ]);
});

test('linesKeyPart and isV2Picks', () => {
  assert.equal(U.linesKeyPart({ qty: 2, thans: 6 }), '|t6');
  assert.equal(U.linesKeyPart({ qty: 2 }), '');
  assert.equal(U.isV2Picks({ v: 2, lines: [] }), true);
  assert.equal(U.isV2Picks({ v: 1, lines: [] }), false);
  assert.equal(U.isV2Picks(null), false);
});

/* ── resolving picks and settling a dispatch ──────────────────────────── */

function inv() {
  return [
    row('8801', 1, { rowIndex: 2, uid: 'C1a' }), row('8801', 2, { rowIndex: 3, uid: 'C1b' }),
    row('8803', 1, { rowIndex: 4, uid: 'O1' }), row('8803', 2, { rowIndex: 5, uid: 'O2' }), row('8803', 3, { rowIndex: 6, uid: 'O3', status: 'sold' }),
    row('8804', 1, { rowIndex: 7, uid: 'BAL-LEGACY-7', legacy: true }), row('8804', 2, { rowIndex: 8, uid: 'BAL-LEGACY-8', legacy: true }), row('8804', 3, { rowIndex: 9, uid: 'X', status: 'sold' }),
    row('8805', 1, { rowIndex: 10, uid: 'M1', shade: '3' }), row('8805', 2, { rowIndex: 11, uid: 'M2', shade: '6' }),
  ];
}
const AJ = { from: 'Store A', to: 'Store B', lines: [{ design: '9031-C', shade: '3', qty: 2, thans: 3 }] };

test('resolvePicks: complete bales by key, loose thans by id or (before the park) by row; every rule', () => {
  const picks = { v: 2, lines: [{
    b: [{ n: '8801', c: 'Dec26' }, { n: '08801', c: 'Dec26' }, { n: '8803', c: 'Dec26' }, { n: 't#0', c: '' }, { n: '9999', c: 'Dec26' }, { n: '8805', c: 'Dec26' }],
    t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'BAL-LEGACY-7', r: 7, n: '8804', th: '1', c: 'Dec26' },
      { u: 'O3', n: '8803', th: '3', c: 'Dec26' }, { u: 'C1a', n: '8801', th: '1', c: 'Dec26' }, { u: 'O2', n: '9999', th: '2', c: 'Dec26' }],
  }] };
  const plan = U.resolvePicks(inv(), AJ, picks);
  assert.deepEqual(plan.lines[0].complete.map((b) => [b.n, b.rows.length]), [['8801', 2], ['8805', 2]]);
  assert.deepEqual(plan.lines[0].loose.map((r) => r.rowIndex), [4, 7]);
  assert.deepEqual(plan.dropped.map((d) => [d.n, d.why]), [
    ['08801', 'twice'], ['8803', 'no longer complete'], ['t#0', 'not a bale number'], ['9999', 'gone'],
    ['8803', 'twice'], ['8803', 'gone'], ['8801', 'twice'], ['9999', 'moved'],
  ]);
  assert.deepEqual(plan.numbers, ['8801', '8805', '8803', '8804']);
  assert.deepEqual(plan.groups.map((g) => [g.n, g.uids]), [['8801', ['C1a', 'C1b']], ['8805', ['M1', 'M2']]]);
});

test('resolvePicks: a loose pick on a bale that is complete again is dropped; another design or shade is refused', () => {
  const rows = inv().filter((r) => r.rowIndex !== 6); // the sold than of 8803 gone (returned and moved away)
  const plan = U.resolvePicks(rows, AJ, { v: 2, lines: [{ t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'M2', n: '8805', th: '2', c: 'Dec26' }] }] });
  assert.deepEqual(plan.dropped.map((d) => d.why), ['bale complete again', 'moved']);
  assert.equal(plan.rows.length, 0);
});

test('resolvePicks: a legacy pick is found by its row only while number, than and container match and no id was written', () => {
  const rows = inv();
  rows[5].thanNo = 9; // row 7 → index 5: its than changed
  const plan = U.resolvePicks(rows, AJ, { v: 2, lines: [{ t: [{ u: 'BAL-LEGACY-7', r: 7, n: '8804', th: '1', c: 'Dec26' }] }] });
  assert.deepEqual(plan.dropped.map((d) => d.why), ['gone']);
});

test('uniqueAfterMint: final ids replace the legacy ones; a shared id drops the row (and a complete bale whole)', () => {
  const rows = inv();
  const plan = U.resolvePicks(rows, AJ, { v: 2, lines: [{ b: [{ n: '8801', c: 'Dec26' }], t: [{ u: 'BAL-LEGACY-7', r: 7, n: '8804', th: '1', c: 'Dec26' }, { u: 'BAL-LEGACY-8', r: 8, n: '8804', th: '2', c: 'Dec26' }] }] });
  const ok = U.uniqueAfterMint(rows, new Map([[2, 'C1a'], [3, 'C1b'], [7, 'N7'], [8, 'N8']]), plan);
  assert.deepEqual(ok.rows.map((r) => r.baleUid), ['C1a', 'C1b', 'N7', 'N8']);
  assert.deepEqual(ok.lines[0].loosePicks.map((p) => p.u), ['N7', 'N8']);
  const clash = U.uniqueAfterMint(rows, new Map([[2, 'C1a'], [3, 'C1b'], [7, 'SAME'], [8, 'SAME']]), plan);
  assert.deepEqual(clash.rows.map((r) => r.baleUid), ['C1a', 'C1b']);
  assert.deepEqual(clash.dropped.map((d) => d.why), ['shared id', 'shared id']);
  const onSheet = U.uniqueAfterMint(rows, new Map([[2, 'C1a'], [3, 'X'], [7, 'N7'], [8, 'N8']]), plan);
  assert.deepEqual(onSheet.lines[0].complete, [], 'a complete bale with a shared id is dropped whole');
  assert.deepEqual(onSheet.dropped.map((d) => [d.n, d.why]), [['8801', 'shared id']]);
});

test('settle: kept, dropped, opened bales, units, totals, short and differs', () => {
  const rows = inv();
  const plan = U.resolvePicks(rows, AJ, { v: 2, lines: [{ b: [{ n: '8801', c: 'Dec26' }, { n: '8805', c: 'Dec26' }], t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'O2', n: '8803', th: '2', c: 'Dec26' }] }] });
  const ready = U.uniqueAfterMint(rows, new Map(), plan);
  const all = U.settle(ready, ready.rows, []);
  assert.deepEqual(all.bales, ['8801', '8805']);
  assert.deepEqual(all.openedBales, ['8803']);
  assert.deepEqual(all.units, ['8801', '8805', 't#0']);
  assert.equal(all.uids.length, 6);
  assert.deepEqual(all.dispatched[0], {
    design: '9031-C', shade: '3', requested: 2, sent: 2, bales: ['8801', '8805'], baleAt: [[0, 2], [2, 2]], baleThans: 4,
    reqThans: 3, thans: 2, thanUids: ['O1', 'O2'], looseFrom: [{ packageNo: '8803', thans: 2 }], mixedBales: ['8805'],
  });
  assert.equal(all.short, true);
  assert.equal(all.differs, true);
  // The write left 8805's group, and O2 was taken in the instant.
  const some = U.settle(ready, ready.rows.filter((r) => !['M1', 'M2', 'O2'].includes(r.baleUid)), [{ key: ready.groups[1].key }]);
  assert.deepEqual(some.bales, ['8801']);
  assert.deepEqual(some.dropped.map((d) => [d.n, d.why]), [['8805', 'no longer complete'], ['8803', 'taken']]);
  assert.equal(some.uids.length, 3);
  // A part-flip that could not be put back: its rows ride as loose thans, named.
  const stuck = U.settle(ready, ready.rows.filter((r) => r.baleUid !== 'M2'), [], { stuck: ['M1'] });
  assert.deepEqual(stuck.bales, ['8801']);
  assert.deepEqual(stuck.openedBales, ['8805', '8803']);
  assert.equal(stuck.dispatched[0].thans, 3);
  assert.deepEqual(stuck.dispatched[0].looseFrom, [{ packageNo: '8805', thans: 1 }, { packageNo: '8803', thans: 2 }]);
  assert.equal(stuck.uids.length, 5, 'total thans = baleUids');
  assert.equal(stuck.uids.length, stuck.dispatched.reduce((s, d) => s + d.baleThans + d.thans, 0));
});

test('settle: a load equal to its order neither differs nor is short; a line of loose thans only gets a token', () => {
  const rows = inv();
  const aj = { from: 'Store A', lines: [{ design: '9031-C', shade: '3', qty: 0, thans: 2 }] };
  const plan = U.resolvePicks(rows, aj, { v: 2, lines: [{ t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'O2', n: '8803', th: '2', c: 'Dec26' }] }] });
  const done = U.settle(U.uniqueAfterMint(rows, new Map(), plan), plan.rows, []);
  assert.equal(done.differs, false);
  assert.equal(done.short, false);
  assert.deepEqual(done.units, ['t#0']);
  assert.deepEqual(done.bales, []);
});

test('replayNotes: one instruction per bale of loose thans dropped', () => {
  assert.deepEqual(U.replayNotes([{ n: '8803', th: '1', why: 'bale complete again' }, { n: '8803', th: '2', why: 'bale complete again' }, { n: '8801', why: 'gone' }]),
    ['🚫 not recorded: 8803 · 2t (bale complete again). Take them off the truck, or send the transfer back and pick 8803 as a complete bale.']);
});

/* ── Review of step 1 (19-Dec-2026) ─────────────────────────────────────── */

const BAT = {
  units: ['746', '0746', 't#0'], baleUids: ['A1', 'A2', 'Z1', 'Z2', 'L1'],
  dispatched: [
    { design: 'D', shade: '3', bales: ['746'], baleAt: [[0, 2]], thans: 1, thanUids: ['L1'], looseFrom: [{ packageNo: '8803', thans: 1 }] },
    { design: 'E', shade: '3', bales: ['0746'], baleAt: [[2, 2]], thans: 0, thanUids: [], looseFrom: [] },
  ],
};
const BAT_ROWS = () => [
  { baleUid: 'A1', packageNo: '746' }, { baleUid: 'A2', packageNo: '746' },
  { baleUid: 'Z1', packageNo: '0746' }, { baleUid: 'Z2', packageNo: '0746' },
  { baleUid: 'L1', packageNo: '8803' },
];

test('review F1: uidsOfUnits resolves a number through baleAt by its literal text; 746 is not 0746', () => {
  const all = ['A1', 'A2', 'Z1', 'Z2', 'L1'];
  const r = U.uidsOfUnits(BAT, ['746'], BAT_ROWS(), all);
  assert.deepEqual(r.uids, ['A1', 'A2']);
  assert.deepEqual(r.empty, []);
  assert.deepEqual(r.stale, []);
  assert.deepEqual(U.uidsOfUnits(BAT, ['0746'], BAT_ROWS(), all).uids, ['Z1', 'Z2']);
  assert.deepEqual(U.uidsOfUnits(BAT, ['746'], BAT_ROWS(), ['A2', 'Z1']).uids, ['A2'], 'intersected with the remaining ids');
});

test('review F1: a row of a unit that no longer carries its number is reported stale, not resolved', () => {
  const rows = BAT_ROWS();
  rows[1].packageNo = '9999';
  rows[4].packageNo = '7777';
  const r = U.uidsOfUnits(BAT, ['746', 't#0'], rows, ['A1', 'A2', 'Z1', 'Z2', 'L1']);
  assert.deepEqual(r.uids, ['A1']);
  assert.deepEqual(r.stale, [{ unit: '746', uid: 'A2' }, { unit: 't#0', uid: 'L1' }]);
  assert.deepEqual(r.empty, []);
  // A unit all of whose rows are gone from the road is empty.
  assert.deepEqual(U.uidsOfUnits(BAT, ['0746'], rows, ['A1']).empty, ['0746']);
});

test('review F1: a request with no baleAt falls back to the number match of before', () => {
  const aj = { units: ['8801'], dispatched: [{ bales: ['8801'], thans: 0, thanUids: [] }] };
  const rows = [{ baleUid: 'B1', packageNo: '8801' }, { baleUid: 'B2', packageNo: '08801' }];
  assert.deepEqual(U.uidsOfUnits(aj, ['8801'], rows, ['B1', 'B2']).uids, ['B1', 'B2']);
});

test('review F1: settle records baleAt per complete bale, parallel to bales', () => {
  const rows = inv();
  const plan = U.resolvePicks(rows, AJ, { v: 2, lines: [{ b: [{ n: '8801', c: 'Dec26' }, { n: '8805', c: 'Dec26' }], t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }] }] });
  const ready = U.uniqueAfterMint(rows, new Map(), plan);
  const done = U.settle(ready, ready.rows, []);
  assert.deepEqual(done.dispatched[0].baleAt, [[0, 2], [2, 2]]);
  assert.deepEqual(done.uids.slice(2, 4), ['M1', 'M2']);
  const some = U.settle(ready, ready.rows.filter((r) => r.baleUid !== 'C1b'), []);
  assert.deepEqual(some.dispatched[0].bales, ['8805']);
  assert.deepEqual(some.dispatched[0].baleAt, [[0, 2]]);
  assert.deepEqual(some.uids.slice(0, 2), ['M1', 'M2']);
});

test('review F3/F4: settle words what the write left: shared id, bale complete again', () => {
  const rows = inv();
  const plan = U.resolvePicks(rows, AJ, { v: 2, lines: [{ b: [{ n: '8801', c: 'Dec26' }], t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'O2', n: '8803', th: '2', c: 'Dec26' }] }] });
  const ready = U.uniqueAfterMint(rows, new Map(), plan);
  const done = U.settle(ready, ready.rows.filter((r) => !['C1a', 'C1b', 'O1', 'O2'].includes(r.baleUid)), [], { shared: ['C1a', 'O1'], completeAgain: ['O2'] });
  assert.deepEqual(done.dropped.map((d) => [d.n, d.why]), [['8801', 'shared id'], ['8803', 'shared id'], ['8803', 'bale complete again']]);
});

test('review (survivors): no token for a line with no loose thans; carriesLoose reads the dispatched lines', () => {
  const rows = inv();
  const aj = { from: 'Store A', lines: [{ design: '9031-C', shade: '3', qty: 1 }] };
  const plan = U.resolvePicks(rows, aj, { v: 2, lines: [{ b: [{ n: '8801', c: 'Dec26' }] }] });
  const done = U.settle(U.uniqueAfterMint(rows, new Map(), plan), plan.rows, []);
  assert.deepEqual(done.units, ['8801']);
  assert.equal(U.carriesLoose({ lines: [{ qty: 2 }], dispatched: [{ thans: 3 }] }), true);
  assert.equal(U.carriesLoose({ lines: [{ qty: 2 }], pendingDispatch: { dispatched: [{ thans: 1 }] } }), true);
  assert.equal(U.carriesLoose({ lines: [{ qty: 2 }], dispatched: [{ thans: 0 }] }), false);
  assert.equal(U.isLooseToken('x t#1'), false);
  assert.equal(U.isLooseToken('t#1 x'), false);
});

test('review (survivors): resolvePicks — a complete bale of another shade, a legacy pick in another container, a pick with a real id now, another store', () => {
  const rows = inv();
  rows.push(row('8806', 1, { rowIndex: 12, uid: 'N1', shade: '6' }), row('8806', 2, { rowIndex: 13, uid: 'N2', shade: '6' }));
  const shade = U.resolvePicks(rows, AJ, { v: 2, lines: [{ b: [{ n: '8806', c: 'Dec26' }] }] });
  assert.deepEqual(shade.dropped.map((d) => [d.n, d.why]), [['8806', 'not this shade']]);
  assert.equal(shade.rows.length, 0);
  // The row of a legacy pick now holds the same number and than in another container.
  const moved = inv();
  moved[5].arrivalBatch = 'Jul26';
  const c = U.resolvePicks(moved, AJ, { v: 2, lines: [{ t: [{ u: 'BAL-LEGACY-7', r: 7, n: '8804', th: '1', c: 'Dec26' }] }] });
  assert.deepEqual(c.dropped.map((d) => d.why), ['gone']);
  // The row has been given a real id since: the row-index pick is gone.
  const minted = inv();
  minted[5].baleUid = 'REAL-7'; minted[5]._legacy = false;
  assert.deepEqual(U.resolvePicks(minted, AJ, { v: 2, lines: [{ t: [{ u: 'BAL-LEGACY-7', r: 7, n: '8804', th: '1', c: 'Dec26' }] }] }).dropped.map((d) => d.why), ['gone']);
  // A loose id pick whose row is in another store, or of another design.
  const away = inv();
  away[2].warehouse = 'Store C';
  away[3].design = 'OTHER';
  assert.deepEqual(U.resolvePicks(away, AJ, { v: 2, lines: [{ t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }, { u: 'O2', n: '8803', th: '2', c: 'Dec26' }] }] }).dropped.map((d) => d.why), ['moved', 'moved']);
  // An id held by two rows of the read.
  const two = inv();
  two[1].baleUid = 'O1';
  assert.deepEqual(U.resolvePicks(two, AJ, { v: 2, lines: [{ t: [{ u: 'O1', n: '8803', th: '1', c: 'Dec26' }] }] }).dropped.map((d) => d.why), ['shared id']);
});

test('review F5: expectedNumbersByUid — a complete bale\'s ids want its own number, a line\'s loose ids its looseFrom numbers', () => {
  const m = U.expectedNumbersByUid(BAT);
  assert.deepEqual([...m.get('A1')], [U.numKey('746')]);
  assert.deepEqual([...m.get('Z2')], [U.numKey('0746')]);
  assert.deepEqual([...m.get('L1')], [U.numKey('8803')]);
  assert.equal(U.expectedNumbersByUid({ bales: ['1'], baleUids: ['x'] }).size, 0, 'a legacy row: nothing per id');
});

test('review F1: a baleAt span outside baleUids resolves nothing (never another bale\'s ids)', () => {
  const aj = { ...BAT, dispatched: [{ ...BAT.dispatched[0], baleAt: [[4, 2]] }, BAT.dispatched[1]] };
  const r = U.uidsOfUnits(aj, ['746'], BAT_ROWS(), ['A1', 'A2', 'Z1', 'Z2', 'L1']);
  assert.deepEqual(r.uids, []);
  assert.deepEqual(r.empty, ['746']);
});
