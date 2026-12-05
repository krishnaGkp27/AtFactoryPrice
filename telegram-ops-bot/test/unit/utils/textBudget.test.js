'use strict';
// PGN-1 — the text budget helper: every item named while it fits, never a
// line cut in the middle, the rest named by code on one bounded line.
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { countWithin, joinWithin, fitLines } = require(path.join(__dirname, '..', '..', '..', 'src', 'utils', 'textBudget'));

const ten = (c) => c.repeat(10);   // a 10-character line

test('fitLines: an empty list prints nothing', () => {
  assert.deepEqual(fitLines([], []), []);
  assert.deepEqual(fitLines(undefined, undefined), []);
});

test('fitLines: exactly at the budget prints every line and nothing else', () => {
  // three 10-char lines + two newlines = 32
  const lines = [ten('a'), ten('b'), ten('c')];
  assert.deepEqual(fitLines(lines, ['A', 'B', 'C'], { budget: 32 }), lines);
});

test('fitLines: one over the budget drops the last whole line and names it', () => {
  const lines = [ten('a'), ten('b'), ten('c')];
  assert.deepEqual(fitLines(lines, ['A', 'B', 'C'], { budget: 31 }), [ten('a'), ten('b'), '  …and 1 more: C']);
});

test('fitLines: a single line longer than the budget is never cut — it is named', () => {
  const lines = ['x'.repeat(50)];
  assert.deepEqual(fitLines(lines, ['X1'], { budget: 40 }), ['  …and 1 more: X1']);
});

test('fitLines: the more-line stays within its own budget and counts what it leaves out', () => {
  const codes = Array.from({ length: 100 }, (_, i) => `D${1000 + i}`);
  const lines = codes.map((c) => `  • ${c}: 5 bales, 750 yds`);
  const out = fitLines(lines, codes, { budget: 300, moreBudget: 100 });
  const more = out[out.length - 1];
  const printed = out.slice(0, -1);
  assert.ok(printed.join('\n').length <= 300);
  assert.ok(printed.every((l, i) => l === lines[i]), 'whole lines, in order');
  assert.ok(more.length <= 100, more);
  const m = more.match(/^ {2}…and (\d+) more: (.+) …\+(\d+) more$/);
  assert.ok(m, more);
  assert.equal(Number(m[1]), 100 - printed.length);
  const named = m[2].split(', ');
  assert.deepEqual(named, codes.slice(printed.length, printed.length + named.length));
  assert.equal(Number(m[3]), 100 - printed.length - named.length);
});

test('fitLines: the last code fits once the tail is gone', () => {
  // "  …and 2 more: A, B" (19) fits a budget of 19; with one code it would
  // read "  …and 2 more: A …+1 more" (25), which does not.
  assert.deepEqual(fitLines(['xx', 'yy'], ['A', 'B'], { budget: 1, moreBudget: 19 }), ['  …and 2 more: A, B']);
});

test('fitLines: no code fits → the count alone', () => {
  assert.deepEqual(fitLines(['xx', 'yy'], ['LONGCODE1', 'LONGCODE2'], { budget: 1, moreBudget: 20 }), ['  …and 2 more']);
});

test('countWithin / joinWithin', () => {
  assert.equal(countWithin(['ab', 'cd', 'ef'], 8, ', '), 2);   // "ab, cd, ef" = 10 > 8
  assert.equal(countWithin(['ab', 'cd', 'ef'], 10, ', '), 3);
  assert.equal(countWithin(['ab', 'cd', 'ef'], 9, ', '), 2);
  assert.equal(joinWithin([], 10), '');
  assert.equal(joinWithin(['ab', 'cd', 'ef'], 10), 'ab, cd, ef');
  assert.equal(joinWithin(['ab', 'cd', 'ef'], 9), 'ab, cd …+1 more');
  assert.equal(joinWithin(['abcdefghijkl'], 5), ' …+1 more');
});
