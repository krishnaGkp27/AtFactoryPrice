'use strict';

/**
 * MIX-1 — one word (Mixed) and one comparison for a bale with no shade.
 */

const test = require('node:test');
const assert = require('node:assert');

const sw = require('../../../src/utils/shadeWords');

test('an empty cell and every stand-in the code uses are "no shade"', () => {
  for (const v of ['', '   ', null, undefined, 'DEFAULT', 'default', ' Default ', '(NO-SHADE)', '(no-shade)']) {
    assert.strictEqual(sw.isNoShade(v), true, JSON.stringify(v));
  }
});

test('a real shade is never "no shade" — a number, a name, a dash somebody typed, the word Mixed in the cell', () => {
  for (const v of ['3', 3, 0, '0', 'Navy Blue', 'WHITE', '2+6+5', '-', '—', 'Mixed', 'MIXED', 'NO SHADE', 'N/A']) {
    assert.strictEqual(sw.isNoShade(v), false, JSON.stringify(v));
  }
});

test('sameShade: a key written DEFAULT finds the bales whose cell is empty, and the other way round', () => {
  assert.strictEqual(sw.sameShade('DEFAULT', ''), true);
  assert.strictEqual(sw.sameShade('', 'DEFAULT'), true);
  assert.strictEqual(sw.sameShade('(NO-SHADE)', null), true);
  assert.strictEqual(sw.sameShade('DEFAULT', '(NO-SHADE)'), true);
  assert.strictEqual(sw.sameShade(undefined, '  '), true);
});

test('sameShade: real shades compare as every lookup already did — trimmed, letter case ignored', () => {
  assert.strictEqual(sw.sameShade('3', 3), true);
  assert.strictEqual(sw.sameShade(' Navy Blue ', 'navy blue'), true);
  assert.strictEqual(sw.sameShade('WHITE', 'white'), true);
  assert.strictEqual(sw.sameShade('3', '4'), false);
  assert.strictEqual(sw.sameShade('3', '03'), false);
  assert.strictEqual(sw.sameShade('0', ''), false, 'a shade numbered 0 is a shade');
});

test('sameShade: no shade never matches a real shade', () => {
  for (const real of ['3', 'WHITE', '-', 'Mixed']) {
    assert.strictEqual(sw.sameShade('', real), false, real);
    assert.strictEqual(sw.sameShade('DEFAULT', real), false, real);
    assert.strictEqual(sw.sameShade(real, '(NO-SHADE)'), false, real);
  }
});

test('shadeWord: Mixed for no shade; any other value comes back untouched', () => {
  assert.strictEqual(sw.MIXED, 'Mixed');
  assert.strictEqual(sw.shadeWord(''), 'Mixed');
  assert.strictEqual(sw.shadeWord(null), 'Mixed');
  assert.strictEqual(sw.shadeWord('DEFAULT'), 'Mixed');
  assert.strictEqual(sw.shadeWord('(NO-SHADE)'), 'Mixed');
  assert.strictEqual(sw.shadeWord('3'), '3');
  assert.strictEqual(sw.shadeWord(3), '3');
  assert.strictEqual(sw.shadeWord(' Navy Blue '), ' Navy Blue ', 'not trimmed, not re-cased');
  assert.strictEqual(sw.shadeWord('WHITE'), 'WHITE');
});

test('shadeLabel: "Shade 3", and plain "Mixed" (never "Shade Mixed")', () => {
  assert.strictEqual(sw.shadeLabel('3'), 'Shade 3');
  assert.strictEqual(sw.shadeLabel('WHITE'), 'Shade WHITE');
  assert.strictEqual(sw.shadeLabel(''), 'Mixed');
  assert.strictEqual(sw.shadeLabel('DEFAULT'), 'Mixed');
  assert.strictEqual(sw.shadeLabel(undefined), 'Mixed');
});

test('isStandInKey: only the non-empty keys a door minted; an empty shade is not one', () => {
  for (const v of ['DEFAULT', 'default', ' Default ', '(NO-SHADE)', '(no-shade)']) {
    assert.strictEqual(sw.isStandInKey(v), true, JSON.stringify(v));
  }
  for (const v of ['', '   ', null, undefined, '3', 'WHITE', '-', '—', 'Mixed']) {
    assert.strictEqual(sw.isStandInKey(v), false, JSON.stringify(v));
  }
});

test('keyWord: a stand-in key in a stored reference reads Mixed; everything else comes back as given', () => {
  assert.strictEqual(sw.keyWord('DEFAULT'), 'Mixed');
  assert.strictEqual(sw.keyWord('(NO-SHADE)'), 'Mixed');
  assert.strictEqual(sw.keyWord('default'), 'Mixed');
  assert.strictEqual(sw.keyWord('3 - Navy Blue'), '3 - Navy Blue');
  assert.strictEqual(sw.keyWord('3'), '3');
  // "No shade was named" on a request line is not "mixed colours": it stays empty.
  assert.strictEqual(sw.keyWord(''), '');
  assert.strictEqual(sw.keyWord(undefined), undefined);
  assert.strictEqual(sw.keyWord(null), null);
  assert.strictEqual(sw.keyWord(7), 7);
});
