'use strict';

/**
 * MIX-1 pkg R — the report SERVICES with a no-shade group (owner,
 * 04-Dec-2026: a bale of mixed colours keeps an EMPTY shade cell; screens
 * call the group "Mixed").
 *
 * Pinned first, on the code before the change: every real-shade line
 * prints byte for byte as before. Then the no-shade group:
 *  - stockValueReport.computeShadeBreakdown: the '-' bucket keeps its key
 *    and its shade value '-' (the controller prints it), and now carries
 *    the selling price of its own rows (it was 0: '-' matched no row);
 *  - fieldCatalog.buildCatalog (staff My Collection): `   Mixed: ✅ in stock`
 *    with the price of the no-shade rows;
 *  - supplyDetailsReport: `Mixed` where `Shade -` / `Shade: -` stood;
 *  - queryEngine / analytics typed reports: `<design> Mixed: …`.
 *
 * Every repository reached is monkeypatched on its module object — no
 * sheet, no Telegram, no model call. Made-up designs and numbers.
 */

process.env.ADMIN_IDS = '777';

const test = require('node:test');
const assert = require('node:assert/strict');

const inventoryRepository = require('../../../src/repositories/inventoryRepository');
const pricingService = require('../../../src/services/pricingService');
const analytics = require('../../../src/ai/analytics');
const queryEngine = require('../../../src/services/queryEngine');
const stockValueReport = require('../../../src/services/stockValueReport');
const { buildCatalog } = require('../../../src/services/fieldCatalog');
const supplyDetailsReport = require('../../../src/services/supplyDetailsReport');
const { fmtQty } = require('../../../src/utils/format');

/** One than row. */
function than(pkg, design, shade, thanNo, opts = {}) {
  return {
    packageNo: pkg, design, shade, thanNo, indent: 'SA/1',
    yards: opts.yards || 30, status: opts.status || 'available',
    warehouse: opts.warehouse || 'IDUMOTA', pricePerYard: opts.price || 0,
    soldTo: opts.soldTo || '', soldDate: opts.soldDate || '', dateReceived: '2026-11-01',
  };
}
function bale(pkg, design, shade, opts = {}) {
  return [1, 2, 3, 4, 5].map((n) => than(pkg, design, shade, n, opts));
}

// 9006: real shades only (3, Navy Blue), priced 1500.
// 90253-A: no shade at all, priced 1400.
// 77014: one no-shade bale priced 1300 and one shade-3 bale priced 1700.
const ROWS = [
  ...bale('9001', '9006', '3', { price: 1500 }),
  ...bale('9003', '9006', 'Navy Blue', { price: 1500 }),
  ...bale('2001', '90253-A', '', { price: 1400 }),
  ...bale('2002', '90253-A', '', { price: 1400 }),
  ...bale('7701', '77014', '', { price: 1300 }),
  ...bale('7702', '77014', '3', { price: 1700 }),
  ...bale('9005', '9006', '3', { status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-01', price: 1500 }),
  ...bale('2005', '90253-A', '', { status: 'sold', soldTo: 'ABBA', soldDate: '2026-12-01', price: 1400 }),
];

test.beforeEach(() => {
  inventoryRepository.getAll = async () => ROWS;
  pricingService.canSeeSalePrice = () => true;
});

/* ───────────────────────── stockValueReport ───────────────────────── */

test('stock value: a real-shade bucket keeps its key, value and price (pin)', () => {
  const sv = stockValueReport.computeShadeBreakdown(ROWS, '77014');
  const s3 = sv.rows.find((r) => r.shade === '3');
  assert.deepEqual(s3, { shade: '3', pkgs: 1, yards: 150, sellingPrice: 1700, differsFromDominant: false, value: 255000 });
  const nine = stockValueReport.computeShadeBreakdown(ROWS, '9006');
  assert.deepEqual(nine.rows.map((r) => [r.shade, r.sellingPrice]), [['3', 1500], ['Navy Blue', 1500]]);
});

test('stock value: the no-shade bucket keeps the key "-" and now carries the price of its own rows', () => {
  const sv = stockValueReport.computeShadeBreakdown(ROWS, '77014');
  const blank = sv.rows.find((r) => r.shade === '-');
  assert.ok(blank, 'the bucket key and the row shade stay "-" (the controller prints it)');
  assert.equal(blank.sellingPrice, 1300, 'the price of the no-shade rows, not 0 and not the design-wide price');
  assert.equal(blank.value, 195000);
  const only = stockValueReport.computeShadeBreakdown(ROWS, '90253-A');
  assert.deepEqual(only.rows.map((r) => [r.shade, r.sellingPrice, r.differsFromDominant]), [['-', 1400, false]]);
});

/* ───────────────────────── fieldCatalog ───────────────────────── */

test('staff My Collection: real-shade lines print as before (pin)', () => {
  const { text } = buildCatalog(ROWS, ['IDUMOTA'], { showPrice: true });
  assert.match(text, /\n {3}Shade 3: ✅ in stock · 1,500\/yd\n {3}Shade Navy Blue: ✅ in stock · 1,500\/yd\n/);
  assert.match(text, /\n {3}Shade 3: ✅ in stock · 1,700\/yd/);
});

test('staff My Collection: the no-shade line reads Mixed and carries the price of its own rows', () => {
  const { text } = buildCatalog(ROWS, ['IDUMOTA'], { showPrice: true });
  assert.match(text, /📦 \*90253-A\*\n {3}Mixed: ✅ in stock · 1,400\/yd\n/);
  assert.match(text, /📦 \*77014\*\n {3}Shade 3: ✅ in stock · 1,700\/yd\n {3}Mixed: ✅ in stock · 1,300\/yd|📦 \*77014\*\n {3}Mixed: ✅ in stock · 1,300\/yd\n {3}Shade 3: ✅ in stock · 1,700\/yd/);
  assert.doesNotMatch(text, /Shade -/);
  const marketer = buildCatalog(ROWS, ['IDUMOTA'], { showPrice: false }).text;
  assert.match(marketer, /📦 \*90253-A\*\n {3}Mixed: ✅ in stock\n/);
  assert.doesNotMatch(marketer, /1,400|1,300/);
});

/* ───────────────────────── supplyDetailsReport ───────────────────────── */

const report = supplyDetailsReport.createSupplyDetailsReport({
  fmtQty,
  buildReportLegend: () => '',
  valStrShort: () => '',
  valStrRow: () => '',
  supplyGroupRender: () => ({ block: '', restCount: 0, totalDesigns: 0 }),
});
const SOLD = ROWS.filter((r) => r.status === 'sold');
const SOLD_MIXED_DAY = [
  ...SOLD,
  ...bale('7703', '77014', '', { status: 'sold', soldTo: 'KEMI', soldDate: '2026-12-02', price: 1300 }),
  ...bale('7704', '77014', '3', { status: 'sold', soldTo: 'KEMI', soldDate: '2026-12-02', price: 1700 }),
];

test('supply details: a real shade prints as before (pin)', () => {
  const sum = report.buildDesignWiseReport(SOLD, true).text;
  assert.match(sum, /📦 \*9006\* {2}· top buyer: ABBA\n {3}Shade 3: 1 Bales · 5 thans · 150 yds\n/);
  const dw = report.buildDesignDateWiseReport(SOLD_MIXED_DAY, true).text;
  assert.match(dw, /📦 \*9006\* {2}\(Customer: ABBA · Shade: 3\)\n/, 'a real one-shade header is unchanged');
  assert.match(dw, / {3}Shade 3: 1 Bales · 5 thans · 150 yds/);
});

test('supply details summary: the no-shade line reads Mixed', () => {
  const { text } = report.buildDesignWiseReport(SOLD, true);
  assert.match(text, /📦 \*90253-A\* {2}· top buyer: ABBA\n {3}Mixed: 1 Bales · 5 thans · 150 yds\n/);
  assert.doesNotMatch(text, /Shade -/);
});

test('supply details date-wise: the header and the rows print Mixed for no shade', () => {
  const { text } = report.buildDesignDateWiseReport(SOLD_MIXED_DAY, true);
  assert.match(text, /📦 \*90253-A\* {2}\(Customer: ABBA · Mixed\)\n/);
  assert.match(text, /📦 \*77014\* {2}\(Customer: KEMI\)\n📅 [^\n]+\n {3}(Mixed|Shade 3): 1 Bales[^\n]*\n {3}(Mixed|Shade 3): 1 Bales/);
  assert.match(text, / {3}Mixed: 1 Bales · 5 thans · 150 yds/);
  assert.doesNotMatch(text, /Shade:? -/);
});

/* ───────────────────────── queryEngine + analytics ───────────────────────── */

test('typed reports: a real shade prints "<design> <shade>:" (pin)', async () => {
  const summary = await queryEngine.stockSummary('777');
  assert.match(summary, /\n9006 3: 1 pkgs \(5 thans\), 150 yds · Selling: 1,500\/yd\n/);
  assert.match(await queryEngine.fastMovingReport(), /9006 3: 1 pkgs sold \(5 thans\), 150 yds/);
  assert.match(await queryEngine.deadStockReport(), /9006 Navy Blue: 1 pkgs \(5 thans\), 150 yds/);
  assert.match(await queryEngine.lowStockAlert(200), /9006 Navy Blue: 1 pkgs \(5 thans\), 150 yds remaining/);
  assert.match(await analytics.getAnalysisSummary(), / {2}9006 3: 1 pkgs \(5 thans\), 150 yds avail \| 1 pkgs sold\n/);
});

test('typed stock reports: a no-shade group prints "<design> Mixed:"', async () => {
  const summary = await queryEngine.stockSummary('777');
  assert.match(summary, /\n90253-A Mixed: 2 pkgs \(10 thans\), 300 yds/);
  assert.doesNotMatch(summary, /90253-A :/);
  assert.match(await queryEngine.fastMovingReport(), /90253-A Mixed: 1 pkgs sold \(5 thans\), 150 yds/);
  assert.match(await queryEngine.deadStockReport(), /77014 Mixed: 1 pkgs \(5 thans\), 150 yds/);
  assert.match(await queryEngine.lowStockAlert(200), /77014 Mixed: 1 pkgs \(5 thans\), 150 yds remaining/);
});

test('stock summary: the Mixed group carries the price of its OWN rows, never another shade\'s', async () => {
  const summary = await queryEngine.stockSummary('777');
  // 77014: the no-shade bale is priced 1300, the shade-3 bale 1700.
  assert.match(summary, /\n77014 Mixed: 1 pkgs \(5 thans\), 150 yds · Selling: 1,300\/yd\n/);
  assert.match(summary, /\n77014 3: 1 pkgs \(5 thans\), 150 yds · Selling: 1,700\/yd\n/);
  assert.match(summary, /\n90253-A Mixed: 2 pkgs \(10 thans\), 300 yds · Selling: 1,400\/yd\n/);
});

test('analytics summary: a no-shade group prints "<design> Mixed:"', async () => {
  const text = await analytics.getAnalysisSummary();
  assert.match(text, / {2}90253-A Mixed: 2 pkgs \(10 thans\), 300 yds avail \| 1 pkgs sold\n/);
  assert.doesNotMatch(text, /90253-A :/);
});
