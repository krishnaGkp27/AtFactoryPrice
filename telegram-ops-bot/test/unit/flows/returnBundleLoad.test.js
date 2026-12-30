'use strict';
// RET-5 — the typed multi-bale return: loading the line against the sheet,
// grouping every than under its own buyer, the shared goods lines and the
// admin card. Pure logic; the sheet is an array.
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const SRC = path.join(__dirname, '..', '..', '..', 'src');
const { _internals: { loadLine, buildActionJSON } } = require(path.join(SRC, 'flows/returnBundleFlow'));
const approvalCards = require(path.join(SRC, 'services/approvalCards'));
const unitDisplay = require(path.join(SRC, 'services/unitDisplayService'));
const labelFor = (rows, thanWarehouses = new Set()) => {
  const roster = unitDisplay.buildBaleRoster(rows);
  return (list) => unitDisplay.formatQty(list, { roster, thanWarehouses });
};
const designAssets = require(path.join(SRC, 'repositories/designAssetsRepository'));
const accounting = require(path.join(SRC, 'services/accountingService'));

designAssets.findActive = async () => null;
designAssets.findLatest = async (design) => (design === '9060-A' ? { shades: [{ number: '01', name: 'Black' }] } : null);
accounting.getCustomerLedger = async (name) => ({ outstandingAsOfToday: name === 'Kafaya' ? 1462500 : 250000 });

const row = (pkg, than, status, soldTo, extra = {}) => ({
  packageNo: pkg, thanNo: than, status, soldTo, yards: extra.yards || 30, shade: extra.shade || '01',
  design: extra.design || '9060-A', warehouse: extra.warehouse || 'Lagos', arrivalBatch: extra.batch || 'Jul26',
  pricePerYard: extra.rate == null ? 1250 : extra.rate, baleUid: `U-${pkg}-${than}`,
});
const SHEET = [
  ...[1, 2, 3, 4, 5].map((t) => row('771', t, 'sold', 'Kafaya')),           // whole, one buyer
  ...[1, 2, 3].map((t) => row('779', t, 'sold', 'Kafaya')), row('779', 4, 'sold', 'ABBA'), row('779', 5, 'available', ''),
  row('6189', 5, 'sold', 'ABBA', { design: '77014', shade: '11' }), row('6189', 6, 'available', '', { design: '77014', shade: '11' }),
  ...[1, 2].map((t) => row('6210', t, 'available', '')),
  row('9100', 1, 'in_transit', ''),
  row('9200', 1, 'sold', 'Kafaya', { warehouse: 'Lagos', batch: 'Mar26' }), row('9200', 1, 'sold', 'Kafaya', { warehouse: 'Kano office', batch: 'Jul26' }),
  row('9300', 1, 'sold', 'Nobody Known', { rate: 0 }),
];

test('loadLine: bare = every sold than whoever bought it; /n = that than; the reasons name what was left out', () => {
  const { bales, notLoaded } = loadLine([
    { packageNo: '771' }, { packageNo: '779' }, { packageNo: '6189', thans: [5, 6, 9] },
    { packageNo: '6210' }, { packageNo: '9999' }, { packageNo: '9100' }, { packageNo: '9200' }, { packageNo: '771' },
    { packageNo: '700', count: 3 },
  ], SHEET);
  assert.deepEqual(bales.map((b) => [b.packageNo, b.whole, b.thans.length, b.inStockThans]), [
    ['771', true, 5, []], ['779', true, 4, ['5']], ['6189', false, 1, ['6']],
  ]);
  assert.deepEqual(bales[1].thans.map((t) => `${t.thanNo}:${t.soldTo}`), ['1:Kafaya', '2:Kafaya', '3:Kafaya', '4:ABBA'], 'a split bale loads both buyers');
  assert.ok(bales.every((b) => b.thans.every((t) => t.picked)), 'chips arrive ticked');
  assert.deepEqual(notLoaded, [
    { packageNo: '6189/6+9', reason: 'not sold — left out' },
    { packageNo: '6210', reason: 'nothing sold — all 2 thans in stock' },
    { packageNo: '9999', reason: 'not found in Inventory — check the number' },
    { packageNo: '9100', reason: 'still on the road — nothing sold' },
    { packageNo: '9200', reason: 'this number was sold from two places or containers — raise it from ↩️ Return goods' },
    { packageNo: '771', reason: 'already on the list' },
    { packageNo: '700', reason: 'not found in Inventory — check the number' },
  ]);
});

test('loadLine: `771 x3` opens the bale unticked; a than that is not sold is refused by name', () => {
  const a = loadLine([{ packageNo: '771', count: 3 }], SHEET);
  assert.equal(a.bales[0].needPick, 3);
  assert.ok(a.bales[0].thans.every((t) => !t.picked));
  const b = loadLine([{ packageNo: '779', thans: [5, 7] }], SHEET);
  assert.deepEqual(b.bales, []);
  assert.deepEqual(b.notLoaded, [{ packageNo: '779/5+7', reason: 'than 5 is not sold, than 7 does not exist' }]);
});

test('loadLine: a bale named again adds the thans it does not hold yet, in one line or with ➕ Add more', () => {
  const list = ({ bales }) => bales.map((b) => `${b.packageNo}${b.whole ? '' : `/${b.thans.map((t) => t.thanNo + (t.picked ? '' : '-')).join('+')}`}`);
  const than = (packageNo, ...thans) => ({ packageNo, thans });
  const one = loadLine([than('771', 1), than('6189', 5), than('771', 3, 2)], SHEET);
  assert.deepEqual([list(one), one.notLoaded], [['771/1+2+3', '6189/5'], []], 'in its place on the list');
  assert.deepEqual(list(loadLine([than('771', 1), { packageNo: '771' }], SHEET)), ['771'], 'named bare afterwards: every sold than');
  const partly = loadLine([than('779', 1), than('779', 2, 5)], SHEET);
  assert.deepEqual([list(partly), partly.notLoaded], [['779/1+2'], [{ packageNo: '779/5', reason: 'not sold — left out' }]]);
  // Nothing new in it, or a count beside thans: said, as before.
  for (const line of [[than('771', 1), than('771', 1)], [{ packageNo: '771' }, than('771', 2)], [than('771', 1), { packageNo: '771', count: 2 }], [{ packageNo: '771', count: 2 }, than('771', 1)]]) {
    const { bales, notLoaded } = loadLine(line, SHEET);
    assert.deepEqual([bales.length, notLoaded], [1, [{ packageNo: '771', reason: 'already on the list' }]]);
  }
  // One it holds and one it does not.
  assert.deepEqual(list(loadLine([than('771', 1, 2), than('771', 2, 3)], SHEET)), ['771/1+2+3']);
  // ➕ Add more: a than he unticked stays unticked, and the bales on the card before are left as they were.
  one.bales[0].thans[1].picked = false;
  const more = loadLine([than('771', 5), than('6189', 6)], SHEET, one.bales);
  assert.deepEqual([list(more), list(one)], [['771/1+2-+3+5', '6189/5'], ['771/1+2-+3', '6189/5']]);
  assert.deepEqual(more.notLoaded, [{ packageNo: '6189/6', reason: 'not sold — left out' }]);
  assert.deepEqual(list(loadLine([{ packageNo: '771' }], SHEET, more.bales)), ['771', '6189/5'], 'the whole bale, its unticked than still off');
  assert.equal(loadLine([{ packageNo: '771' }], SHEET, more.bales).bales[0].thans.find((t) => t.thanNo === '2').picked, false);
  // Named by its number it is ticked again, alone or beside a new one.
  const named = loadLine([than('771', 2)], SHEET, more.bales);
  assert.deepEqual([list(named), named.notLoaded], [['771/1+2+3+5', '6189/5'], []]);
  assert.deepEqual(list(loadLine([than('771', 2, 4)], SHEET, more.bales)), ['771/1+2+3+4+5', '6189/5']);
  // Also on a bale that was loaded whole.
  const whole = loadLine([{ packageNo: '771' }], SHEET).bales;
  whole[0].thans[1].picked = false;
  assert.deepEqual(loadLine([{ packageNo: '771' }], SHEET, whole).notLoaded, [{ packageNo: '771', reason: 'already on the list' }]);
  const again = loadLine([than('771', 2)], SHEET, whole);
  assert.deepEqual([again.bales[0].whole, again.bales[0].thans.every((t) => t.picked), again.notLoaded], [true, true, []]);
  // One on the card that somebody else has brought back since is left out, and said.
  const since = SHEET.map((r) => (r.packageNo === '771' && r.thanNo === 1 ? { ...r, status: 'available', soldTo: '' } : r));
  const later = loadLine([than('771', 4)], since, loadLine([than('771', 1, 3)], SHEET).bales);
  assert.deepEqual([list(later), later.notLoaded], [['771/3+4'], [{ packageNo: '771/1', reason: 'not sold — left out' }]]);
});

test('buildActionJSON groups by buyer, marks whole bales, credits at each than\'s own rate', async () => {
  const { bales } = loadLine([{ packageNo: '771' }, { packageNo: '779' }, { packageNo: '6189', thans: [5] }, { packageNo: '9300' }], SHEET);
  for (const b of bales) for (const t of b.thans) { t.customer = t.soldTo; t.customerId = t.soldTo === 'Kafaya' ? 'c1' : (t.soldTo === 'ABBA' ? 'c2' : ''); }
  // CARD-8 — the real rule-6c labeller (roster = every row of the sheet, no
  // than-visible store), so the buyer line and the goods lines are judged alike.
  const label = labelFor(SHEET);
  const aj = buildActionJSON({ bales, returnedOn: '2026-10-18', condition: 'good', photoFileId: 'ph1', photoKind: 'photo' }, label);
  assert.equal(aj.action, 'return_bundle');
  assert.equal(aj.items.length, 11);
  assert.deepEqual(aj.wholeBales, ['771', '9300'], '779 has a than on the shelf, so it is never a whole-bale line');
  assert.deepEqual(aj.groups.map((g) => [g.customer, g.thans, g.yards, g.amount, g.noRateThans, g.qty]), [
    ['ABBA', 2, 60, 75000, 0, '2t'], ['Kafaya', 8, 240, 300000, 0, '1B + 3t'], ['Nobody Known', 1, 30, 0, 1, '1B'],
  ]);
  assert.equal(aj.qty, '2B + 5t', 'the header counts what the lines print');
  assert.equal(aj.storedFacts, 1);
  assert.deepEqual(aj.stores, ['Lagos']);
  assert.equal(aj.return_photo_type, 'photo');

  const lines = await approvalCards.returnBundleLines(aj);
  // CARD-7: serials padded with a figure space to the widest PRINTED (7 lines → none)
  assert.deepEqual(lines, [
    '👤 ABBA · 2t · 60 yd',
    '9060-A',
    ' 01 - Black',
    `  1. 779/4 · 30 yd`,
    '77014',
    ' Shade 11',
    `  2. 6189/5 · 30 yd`,
    '👤 Kafaya · 1B + 3t · 240 yd',
    '9060-A',
    ' 01 - Black',
    `  3. 771 · 5 thans · 150 yd`,
    `  4. 779/1 · 30 yd`,
    `  5. 779/2 · 30 yd`,
    `  6. 779/3 · 30 yd`,
    '👤 Nobody Known · 1B · 30 yd',
    '9060-A',
    ' 01 - Black',
    `  7. 9300 · 1 than · 30 yd`,
  ], 'a bale split between buyers prints per than under each; a whole single-buyer bale is one line');

  const card = await approvalCards.buildReturnBundleCard({ ...aj, qty: '2B + 3t', approvals: ['777'] });
  assert.match(card, /^↩️ Return · Lagos · 2B \+ 3t · 330 yd · 3 customers\n📅 18-Oct-2026 · ✅ Good · 📎 Photo attached\n\n👤 ABBA/);
  assert.match(card, /\n💰 ABBA 75,000 · outstanding 250,000 → 175,000\n💰 Kafaya 300,000 · outstanding 1,462,500 → 1,162,500\n⚠️ Nobody Known: no rate on record — the stock comes back, but NO credit will post\.\n🔏 Dual-admin return — 1 signed so far\.\n⚠️ Reverses completed sales/);
});
