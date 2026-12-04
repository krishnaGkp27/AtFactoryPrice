'use strict';
// PGN-1 (owner, 04-Dec-2026: no list is silently cut) — the container approval
// card names EVERY design. It used to print twelve and "…+N more designs".
// Up to 12 designs the card is byte for byte what it was (pinned first);
// past that every design prints while the block fits 2,400 characters, then
// one line names the rest by code. Both branches: bales inline on the
// request, and a whole container staged beside it (`stagedByDesign`).
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReceiveDetail, buildCardFromActionJSON } = require(path.join(__dirname, '..', '..', '..', 'src', 'services', 'approvalCards'));

const codes = (n) => Array.from({ length: n }, (_, i) => `${90200 + i}-A`);

/** Inline: `perDesign` bales of 5 thans × 30 yd each. */
function inline(n, perDesign = 2) {
  const bales = [];
  codes(n).forEach((design, d) => {
    for (let b = 0; b < perDesign; b += 1) {
      for (let t = 1; t <= 5; t += 1) bales.push({ packageNo: String(1000 + d * 10 + b), design, thanNo: t, yards: 30 });
    }
  });
  return { action: 'bulk_receive_goods', warehouse: 'Lagos', arrivalBatch: 'Dec26B', supplier: 'SAMPLE MILLS', bales };
}
function staged(n) {
  return {
    action: 'bulk_receive_goods', warehouse: 'Lagos', arrivalBatch: 'Dec26B', supplier: 'SAMPLE MILLS',
    bales: [], stagedCount: n * 30,
    stagedByDesign: codes(n).map((design) => ({ design, bales: 6, thans: 30, yards: 900 })),
  };
}
const inlineLine = (d) => `  • ${d}: 2 bales, 300 yds`;
const stagedLine = (d) => `  • ${d}: 6 bales, 30 thans, 900 yds`;
const STAGED_NOTE = (n) => `ℹ️ ${(n * 30).toLocaleString('en-US')} rows wait in a staged file (too many for this card). Check the store, the container and these totals against the packing list before approving.`;
const TAIL = ['Supplier: SAMPLE MILLS', 'Container: Dec26B'];

test('pin: 5 designs inline — exactly as before', () => {
  const text = buildReceiveDetail(inline(5));
  assert.equal(text, `\n${['Designs:', ...codes(5).map(inlineLine), ...TAIL].join('\n')}`);
});

test('pin: 5 designs staged — exactly as before', () => {
  const text = buildReceiveDetail(staged(5));
  assert.equal(text, `\n${['Designs:', ...codes(5).map(stagedLine), STAGED_NOTE(5), ...TAIL].join('\n')}`);
});

test('pin: 12 designs, both branches — exactly as before', () => {
  assert.equal(buildReceiveDetail(inline(12)), `\n${['Designs:', ...codes(12).map(inlineLine), ...TAIL].join('\n')}`);
  assert.equal(buildReceiveDetail(staged(12)), `\n${['Designs:', ...codes(12).map(stagedLine), STAGED_NOTE(12), ...TAIL].join('\n')}`);
});

test('27 designs: all 27 named, no "more" line (both branches)', () => {
  assert.equal(buildReceiveDetail(inline(27)), `\n${['Designs:', ...codes(27).map(inlineLine), ...TAIL].join('\n')}`);
  assert.equal(buildReceiveDetail(staged(27)), `\n${['Designs:', ...codes(27).map(stagedLine), STAGED_NOTE(27), ...TAIL].join('\n')}`);
  for (const t of [buildReceiveDetail(inline(27)), buildReceiveDetail(staged(27))]) {
    assert.ok(!/more/.test(t), t);
  }
});

function checkBounded(text, lineOf, n) {
  const lines = text.slice(1).split('\n');
  assert.equal(lines[0], 'Designs:');
  const printed = [];
  let i = 1;
  while (i < lines.length && lines[i].startsWith('  • ')) printed.push(lines[i++]);
  // every printed line is a whole design line, in order
  assert.deepEqual(printed, codes(n).slice(0, printed.length).map(lineOf));
  assert.ok(printed.join('\n').length <= 2400, `block ${printed.join('\n').length}`);
  const more = lines[i];
  assert.ok(more.length <= 700, more.length);
  const m = more.match(/^ {2}…and (\d+) more: (.+?)(?: …\+(\d+) more)?$/);
  assert.ok(m, more);
  assert.equal(Number(m[1]), n - printed.length);
  const named = m[2].split(', ');
  assert.deepEqual(named, codes(n).slice(printed.length, printed.length + named.length));
  assert.equal(Number(m[3] || 0), n - printed.length - named.length);
  return lines.slice(i + 1);
}

test('150 designs inline: bounded, whole lines, the rest named by code, card under 4,096', async () => {
  const aj = inline(150);
  const text = buildReceiveDetail(aj);
  assert.deepEqual(checkBounded(text, inlineLine, 150), TAIL);
  const card = await buildCardFromActionJSON({ ...aj, totalBales: 300, totalThans: 1500, totalYards: 45000 });
  assert.ok(card.length < 4096, `card ${card.length}`);
});

test('150 designs staged: bounded, the staged note still printed, card under 4,096', async () => {
  const aj = staged(150);
  const text = buildReceiveDetail(aj);
  assert.deepEqual(checkBounded(text, stagedLine, 150), [STAGED_NOTE(150), ...TAIL]);
  const card = await buildCardFromActionJSON({ ...aj, totalBales: 900, totalThans: 4500, totalYards: 135000 });
  assert.ok(card.length < 4096, `card ${card.length}`);
});

test('300 designs staged: the more-line names what fits and counts the rest', async () => {
  const aj = staged(300);
  const text = buildReceiveDetail(aj);
  assert.deepEqual(checkBounded(text, stagedLine, 300), [STAGED_NOTE(300), ...TAIL]);
  assert.match(text, / …\+\d+ more\n/);
  const card = await buildCardFromActionJSON({ ...aj, totalBales: 1800, totalThans: 9000, totalYards: 270000 });
  assert.ok(card.length < 4096, `card ${card.length}`);
});
