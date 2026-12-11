'use strict';

require('../../helpers/noNetwork');

/**
 * DRV-1 §4.3 — the shade entry rules (utils/shadeList): the whole list, the
 * fix, removals and every refusal. Pure; no Telegram, no sheet.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const L = require('../../../src/utils/shadeList');

test('LIMITS are the contract figures', () => {
  assert.deepEqual({ ...L.LIMITS }, { maxNumber: 999, maxName: 30, maxShades: 60 });
});

test('parseWhole: numbered entries, commas or new lines, `=` too, sorted by number', () => {
  const r = L.parseWhole('3:Grey, 1:Black\n2 = Navy');
  assert.equal(r.ok, true);
  assert.deepEqual(r.shades, [
    { number: 1, name: 'Black' }, { number: 2, name: 'Navy' }, { number: 3, name: 'Grey' },
  ]);
});

test('parseWhole: plain names are numbered 1..N in order', () => {
  const r = L.parseWhole('Black, Navy,\n  Dark   Green ,');
  assert.equal(r.ok, true);
  assert.deepEqual(r.shades, [
    { number: 1, name: 'Black' }, { number: 2, name: 'Navy' }, { number: 3, name: 'Dark Green' },
  ]);
});

test('parseWhole: numbers need not be consecutive (the printed tab numbers)', () => {
  const r = L.parseWhole('1:White, 4:Beige, 11:Burgundy');
  assert.deepEqual(r.shades.map((s) => s.number), [1, 4, 11]);
});

test('parseWhole: names with Markdown characters are kept as typed', () => {
  const r = L.parseWhole('1:Navy_Blue, 2:*Red*, 3:[Grey]');
  assert.deepEqual(r.shades.map((s) => s.name), ['Navy_Blue', '*Red*', '[Grey]']);
});

test('parseWhole refusals name the entry', () => {
  const cases = [
    ['', /Nothing was typed/],
    ['  ,\n ', /Nothing was typed/],
    ['1:Black, Navy', /“Navy” has no number/],
    ['Black, 2:Navy', /“Black” has no number/],
    ['1:Black, 1:Navy', /“1:Navy”: shade 1 is typed twice/],
    ['0:Black', /“0:Black”: the shade number must be a whole number from 1 to 999/],
    ['1000:Black', /“1000:Black”/],
    ['1:', /“1:”: shade 1 has no name/],
    [`1:${'x'.repeat(31)}`, /longer than 30 characters/],
    [`${'y'.repeat(31)}`, /longer than 30 characters/],
    ['Black, 7', /“7” is a number with no name/],
    ['1:Black, -2', /“-2”: removing a shade belongs in ✏️ Fix some shades/],
  ];
  for (const [text, re] of cases) {
    const r = L.parseWhole(text);
    assert.equal(r.ok, false, text);
    assert.match(r.reason, re, text);
    assert.ok(!r.reason.includes('\n'), 'one plain sentence');
  }
});

test('parseWhole: at most 60 shades, 30-character names accepted', () => {
  const sixty = Array.from({ length: 60 }, (_, i) => `${i + 1}:${'n'.repeat(30)}`).join(', ');
  assert.equal(L.parseWhole(sixty).ok, true);
  const r = L.parseWhole(Array.from({ length: 61 }, (_, i) => `Colour${i}`).join(','));
  assert.equal(r.ok, false);
  assert.match(r.reason, /61 shades were typed; a picture holds at most 60/);
});

const CURRENT = [{ number: 1, name: 'Black' }, { number: 3, name: 'Grey' }, { number: 5, name: 'Brown' }];

test('applyFix: sets, adds and removes, reporting what changed', () => {
  const r = L.applyFix(CURRENT, '3:Navy, 7:Dark Green\n-5');
  assert.equal(r.ok, true);
  assert.deepEqual(r.shades, [
    { number: 1, name: 'Black' }, { number: 3, name: 'Navy' }, { number: 7, name: 'Dark Green' },
  ]);
  assert.deepEqual(r.set, [3, 7]);
  assert.deepEqual(r.removed, [5]);
});

test('applyFix never mutates the list it was given', () => {
  const before = JSON.stringify(CURRENT);
  L.applyFix(CURRENT, '1:White, -3');
  assert.equal(JSON.stringify(CURRENT), before);
});

test('applyFix may remove every shade (the card then offers no Send)', () => {
  const r = L.applyFix(CURRENT, '-1, -3, -5');
  assert.equal(r.ok, true);
  assert.deepEqual(r.shades, []);
});

test('applyFix refusals are all-or-nothing and name the entry', () => {
  const cases = [
    ['', /Nothing was typed/],
    ['3:Navy, Teal', /“Teal” has no shade number/],
    ['-9', /“-9”: there is no shade 9 on the list to remove/],
    ['3:Navy, -3', /“-3”: shade 3 is named twice/],
    ['3:Navy, 3:Teal', /“3:Teal”: shade 3 is named twice/],
    ['-0', /“-0”: the shade number must be/],
    ['1000:Teal', /“1000:Teal”/],
    ['2:', /shade 2 has no name/],
    [`2:${'z'.repeat(31)}`, /longer than 30 characters/],
  ];
  for (const [text, re] of cases) {
    const r = L.applyFix(CURRENT, text);
    assert.equal(r.ok, false, text);
    assert.match(r.reason, re, text);
  }
});

test('applyFix refuses a result over 60 shades', () => {
  const full = Array.from({ length: 60 }, (_, i) => ({ number: i + 1, name: `C${i + 1}` }));
  const r = L.applyFix(full, '61:Extra');
  assert.equal(r.ok, false);
  assert.match(r.reason, /61 shades; a picture holds at most 60\. Nothing was changed\./);
  assert.equal(L.applyFix(full, '-1, 61:Extra').ok, true, 'a removal makes room');
});

test('clean: drops invalid entries, keeps the first of a repeated number, sorts, caps, reads {n,t}', () => {
  const out = L.clean([
    { number: 4, name: ' Beige ' },
    { number: 1, name: 'White' },
    { number: 4, name: 'Second four' },
    { number: 0, name: 'Zero' },
    { number: 1000, name: 'Big' },
    { number: 2.5, name: 'Half' },
    { number: 6, name: '' },
    { number: 7, name: 'x'.repeat(31) },
    { n: '9', t: 'Navy, dark' },
    null,
    'Black',
  ]);
  assert.deepEqual(out, [
    { number: 1, name: 'White' }, { number: 4, name: 'Beige' }, { number: 9, name: 'Navy dark' },
  ]);
  const many = Array.from({ length: 70 }, (_, i) => ({ number: 70 - i, name: `C${70 - i}` }));
  const capped = L.clean(many);
  assert.equal(capped.length, 60);
  assert.equal(capped[0].number, 1);
  assert.equal(capped[59].number, 60);
  assert.deepEqual(L.clean(null), []);
});

test('format and copyLine; copyLine reads back through parseWhole unchanged', () => {
  const shades = [{ number: 1, name: 'Black' }, { number: 2, name: 'Navy' }];
  assert.equal(L.format(shades), '1. Black • 2. Navy');
  assert.equal(L.format(shades, '\n'), '1. Black\n2. Navy');
  assert.equal(L.copyLine(shades), '1:Black, 2:Navy');
  assert.equal(L.format([]), '');
  assert.deepEqual(L.parseWhole(L.copyLine(shades)).shades, shades);
});

test('hasFixEntry (last check P4): an entry shaped 3:Navy, 3=Navy or -3 anywhere in the message', () => {
  for (const t of ['3:Navy', 'Order Red, 3:Teal', '7 = Dark Green', '-5', 'Stock 1111\n- 2']) assert.equal(L.hasFixEntry(t), true, t);
  for (const t of ['Order Red', 'Stock 1111', 'Check Blue, Navy', '', '/menu', 'Balance Abba']) assert.equal(L.hasFixEntry(t), false, t);
});
