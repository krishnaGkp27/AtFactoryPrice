'use strict';

/**
 * shadeButtons.buildShadeLabel — numeric-qty unit suffix (existing) and the
 * TV-7 preformatted-string branch ("5t" inserted verbatim, no unit word).
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildShadeLabel } = require('../../../src/utils/shadeButtons');

test('buildShadeLabel: numeric qty keeps unit-word behavior', () => {
  assert.equal(buildShadeLabel('1', new Map([['1', 'Cream']]), 2), '1 - Cream (2 bales)');
  assert.equal(buildShadeLabel('1', null, 1), '1 (1 bale)');
  assert.equal(buildShadeLabel('1', null, 3, { singular: 'box', plural: 'boxes' }), '1 (3 boxes)');
  assert.equal(buildShadeLabel('1', null, 0), '1', 'zero qty → no parens');
});

test('buildShadeLabel: TV-3 preformatted string qty is inserted verbatim', () => {
  assert.equal(buildShadeLabel('1', new Map([['1', 'Cream']]), '5t'), '1 - Cream (5t)');
  assert.equal(buildShadeLabel('ash', null, '4t'), 'ash (4t)');
  // Unit override is ignored for string quantities — no unit word appended.
  assert.equal(buildShadeLabel('1', null, '5t', { singular: 'bale', plural: 'bales' }), '1 (5t)');
  assert.equal(buildShadeLabel('1', null, '   '), '1', 'blank string → no parens');
});

/* ── MIX-1 — a group of bales with no shade reads "Mixed" ─────────────── */

test('MIX-1 buildShadeLabel: an empty key and the minted stand-ins read Mixed; real shades are untouched', () => {
  const { buildShadeLabel } = require('../../../src/utils/shadeButtons');
  assert.strictEqual(buildShadeLabel('', null, 3), 'Mixed (3 bales)');
  assert.strictEqual(buildShadeLabel('DEFAULT', null, 3), 'Mixed (3 bales)');
  assert.strictEqual(buildShadeLabel('(NO-SHADE)', null, '15 thans'), 'Mixed (15 thans)');
  assert.strictEqual(buildShadeLabel('DEFAULT', new Map(), '1B / 1B'), 'Mixed (1B / 1B)');
  assert.strictEqual(buildShadeLabel(null), 'Mixed');
  // Real shades: exactly as before.
  assert.strictEqual(buildShadeLabel('3', null, 3), '3 (3 bales)');
  assert.strictEqual(buildShadeLabel('3', new Map([['3', 'Navy Blue']]), 1), '3 - Navy Blue (1 bale)');
  assert.strictEqual(buildShadeLabel('Navy Blue', null, '5t'), 'Navy Blue (5t)');
  // A dash somebody keys on is a caller's own key, not a stand-in this helper knows.
  assert.strictEqual(buildShadeLabel('-', null, 4), '- (4 bales)');
});

test('MIX-1 formatShadeRef: a stand-in key reads Mixed; an EMPTY shade stays empty (it can mean "none was named")', () => {
  const { formatShadeRef } = require('../../../src/utils/shadeButtons');
  assert.strictEqual(formatShadeRef('DEFAULT'), 'Mixed');
  assert.strictEqual(formatShadeRef('DEFAULT', ''), 'Mixed');
  assert.strictEqual(formatShadeRef('(NO-SHADE)'), 'Mixed');
  assert.strictEqual(formatShadeRef(''), '');
  assert.strictEqual(formatShadeRef(null), '');
  assert.strictEqual(formatShadeRef('3'), '3');
  assert.strictEqual(formatShadeRef('3', 'Navy Blue'), '3 - Navy Blue');
  assert.strictEqual(formatShadeRef('WHITE'), 'WHITE');
});
