'use strict';
// MIX-1 (04-Dec-2026) — the typed-return card's shade heading for a bale with
// no shade. A bale of mixed colours keeps an EMPTY shade cell; the return card
// printed the bare word " Shade " with nothing after it. It now reads " Mixed"
// when the design is known. A real shade prints exactly as before, and a group
// whose design is unknown is not called Mixed.
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const SRC = path.join(__dirname, '..', '..', '..', 'src');
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const designAssets = require(path.join(SRC, 'repositories/designAssetsRepository'));

designAssets.findActive = async () => null;
designAssets.findLatest = async () => null;

const item = (pkg, than, design, shade, extra = {}) => ({
  packageNo: pkg, thanNo: String(than), design, shade, customer: 'ABBA', yards: 30,
  arrivalBatch: 'Dec26B', soldOn: '2026-12-01', ...extra,
});

test('pin: a real shade prints " Shade BLACK" (unchanged)', async () => {
  const aj = { items: [1, 2].map((t) => item('9001', t, '9006', 'BLACK')), wholeBales: [] };
  const lines = await approvalCards.returnBundleLines(aj);
  assert.deepEqual(lines, [
    '👤 ABBA · 60 yd · sold 01-Dec-2026',
    '9006',
    ' Shade BLACK',
    '  1. 9001/1 · 30 yd',
    '  2. 9001/2 · 30 yd',
  ]);
});

test('a bale with no shade reads " Mixed" under its design (whole bale)', async () => {
  const aj = { items: [1, 2, 3, 4, 5].map((t) => item('2005', t, '90253-A', '')), wholeBales: ['2005'] };
  const lines = await approvalCards.returnBundleLines(aj);
  assert.deepEqual(lines, [
    '👤 ABBA · 150 yd · sold 01-Dec-2026',
    '90253-A',
    ' Mixed',
    '  1. 2005 · 5 thans · 150 yd',
  ]);
  assert.ok(!lines.some((l) => /Shade\s*$/.test(l)), 'no bare "Shade" word');
});

test('a no-shade bale next to a real shade of the same design: each its own heading', async () => {
  const aj = {
    items: [item('7701', 1, '77014', ''), item('7702', 1, '77014', '3')],
    wholeBales: [],
  };
  const lines = await approvalCards.returnBundleLines(aj, (s) => String(s).replace(/[_*`[]/g, '\\$&'));
  assert.deepEqual(lines, [
    '👤 ABBA · 60 yd · sold 01-Dec-2026',
    '77014',
    ' Mixed',
    '  1. 7701/1 · 30 yd',
    ' Shade 3',
    '  2. 7702/1 · 30 yd',
  ]);
});

test('a group whose design is unknown is never called Mixed', async () => {
  const aj = { items: [item('5555', 1, '', '')], wholeBales: [] };
  const lines = await approvalCards.returnBundleLines(aj);
  assert.ok(!lines.some((l) => l.includes('Mixed')), lines.join('\n'));
  assert.equal(lines[1], '—');
});

test('the sale card keeps its guard: a blank group prints no heading at all', async () => {
  const text = await approvalCards.buildSaleCard({
    action: 'sale_bundle', customer: 'ABBA',
    items: [{ packageNo: '2001', design: '90253-A', shade: '', yards: 150, warehouse: 'IDUMOTA' }],
  });
  assert.ok(!text.includes('Mixed'), text);
  assert.ok(!/\n Shade/.test(text), text);
});
