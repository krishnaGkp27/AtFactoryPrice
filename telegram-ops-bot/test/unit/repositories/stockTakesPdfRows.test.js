'use strict';

/**
 * AUD-P1 — the four store-level PDF rows on StockTakes: they are written
 * once, about a store and never a design, always with their result; and no
 * reader of the audit takes one for a count (the checklist's ticks, the
 * day's state, the admins' delta card, the web page's count and feed).
 */

process.env.BOT_API_KEY = 'test-ops-key';
process.env.ADMIN_IDS = '777';
process.env.EMPLOYEE_IDS = '4242';

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

const repo = require(path.join(SRC, 'repositories/stockTakesRepository'));
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const { todayInLagos } = require(path.join(SRC, 'utils/dates'));

const fake = createFakeSheets({ StockTakes: [[...repo.HEADERS]] });
installFakeSheets(fake);
const raw = () => fake._store.get('StockTakes').slice(1);
const wipe = () => { fake._store.set('StockTakes', [[...repo.HEADERS]]); repo.invalidateCache(); };
const NOW = new Date().toISOString();

test('the four results are told apart by the result alone', () => {
  assert.deepEqual(Object.values(repo.PDF_RESULTS).sort(), ['pdf_closed', 'pdf_requested', 'pdf_returned', 'pdf_submitted']);
  for (const result of Object.values(repo.PDF_RESULTS)) assert.equal(repo.isPdfRow({ result }), true);
  for (const result of ['reconciled', 'mismatch', 'flagged', 'flag_cleared', 'new_design', '', undefined, 'pdf', 'PDF_REQUESTED']) {
    assert.equal(repo.isPdfRow({ result }), false, `not a PDF row: ${result}`);
  }
  assert.equal(repo.isPdfRow(null), false);
});

test('a count row is written exactly as before', async () => {
  wipe();
  const [row] = await repo.appendMany([{
    warehouse: 'IDUMOTA', location: 'Lagos', design: '9032', sheet_bales: 2, sheet_bundles: 3, sheet_yards: 410,
    counted_bales: 2, counted_bundles: 3, auditor: '4242', result: 'reconciled', note: 'blind match',
    stocktake_id: 'ST-fixed', audited_at: '2026-12-24T09:00:00.000Z',
  }]);
  assert.equal(row.stocktake_id, 'ST-fixed');
  assert.deepEqual(raw(), [['ST-fixed', 'Lagos', 'IDUMOTA', '9032', 2, 3, 410, 'reconciled', '4242', '2026-12-24T09:00:00.000Z', 2, 3, 'blind match']]);
  // a legacy tick-box row: no result given reads and writes as reconciled, no counted figure
  wipe();
  await repo.appendMany([{ warehouse: 'IDUMOTA', design: '9037', stocktake_id: 'ST-2', audited_at: NOW }]);
  assert.deepEqual(raw()[0], ['ST-2', '', 'IDUMOTA', '9037', 0, 0, 0, 'reconciled', '', NOW, '', '', '']);
  assert.match((await repo.appendMany([{ warehouse: 'X', design: '1' }]))[0].stocktake_id, /^ST-[0-9a-z]+-[0-9a-f]{4}$/, 'the id of a count row keeps its shape');
});

test('a PDF row is about a store: no design, its result always written, one row', async () => {
  wipe();
  const row = await repo.appendConfirmed({
    warehouse: 'Kano office', location: 'Kano', design: 'IGNORED', result: 'pdf_requested', auditor: '4242',
    note: JSON.stringify({ pdf: 1, ask: '4242', n: 12 }),
  });
  assert.match(row.stocktake_id, /^ST-[0-9a-z]+-[0-9a-f]{6}$/);
  assert.equal(raw().length, 1);
  const cells = raw()[0];
  assert.equal(cells[3], '', 'the design cell is empty');
  assert.equal(cells[7], 'pdf_requested');
  assert.deepEqual(cells.slice(4, 7), [0, 0, 0]);
  assert.deepEqual(cells.slice(10, 12), ['', '']);
  const [read] = await repo.getAllFresh();
  assert.equal(read.result, 'pdf_requested');
  assert.equal(read.design, '');
  assert.equal(read.rowIndex, 2);
  assert.deepEqual(JSON.parse(read.note), { pdf: 1, ask: '4242', n: 12 });
  // it is for PDF rows only: a count never goes through it
  await assert.rejects(() => repo.appendConfirmed({ warehouse: 'Kano office', design: '9006', result: 'reconciled' }), /PDF rows only/);
  await assert.rejects(() => repo.appendConfirmed({ warehouse: 'Kano office' }), /PDF rows only/);
  assert.equal(raw().length, 1);
});

test('a PDF row is sent once, and after an error the sheet is read for it', async () => {
  const append = sheets.appendRows;
  const read = sheets.readRange;
  const base = { warehouse: 'Kano office', result: 'pdf_submitted', auditor: '4242', note: '{"pdf":1}', stocktake_id: 'ST-sub-1' };
  try {
    // the append is not repeated on a 503
    wipe();
    let opts;
    sheets.appendRows = async (name, rows, o) => { opts = o; return append(name, rows, o); };
    await repo.appendConfirmed(base);
    assert.deepEqual(opts, { retry503: false });

    // the write answered with an error but landed: found on the sheet = written
    wipe();
    sheets.appendRows = async (name, rows, o) => { await append(name, rows, o); throw new Error('503 backend error'); };
    const ok = await repo.appendConfirmed(base);
    assert.equal(ok.stocktake_id, 'ST-sub-1');
    assert.equal(raw().length, 1);

    // the write failed and nothing is on the sheet: not written, and said so
    wipe();
    sheets.appendRows = async () => { throw new Error('quota'); };
    await assert.rejects(() => repo.appendConfirmed(base), (e) => e.unclear === false && /was not written/.test(e.message));
    assert.equal(raw().length, 0);

    // the write failed and the sheet cannot be read either: not known
    sheets.readRange = async () => { throw new Error('no answer'); };
    await assert.rejects(() => repo.appendConfirmed(base), (e) => e.unclear === true && /not known/.test(e.message));
  } finally {
    sheets.appendRows = append;
    sheets.readRange = read;
    repo.invalidateCache();
  }
});

test('a fresh read reads the sheet now, and throws when it cannot', async () => {
  wipe();
  await repo.appendMany([{ warehouse: 'IDUMOTA', design: '9032', stocktake_id: 'ST-a', audited_at: NOW }]);
  assert.equal((await repo.getAll()).length, 1);
  fake._store.get('StockTakes').push(['ST-b', '', 'IDUMOTA', '9037', 0, 0, 0, 'reconciled', '', NOW, '', '', '']);
  assert.equal((await repo.getAll()).length, 1, 'the cache still answers');
  assert.equal((await repo.getAllFresh()).length, 2);
  const read = sheets.readRange;
  sheets.readRange = async () => { throw new Error('no answer'); };
  try { await assert.rejects(() => repo.getAllFresh(), /no answer/); } finally { sheets.readRange = read; repo.invalidateCache(); }
});

test('no PDF row is ever read as a count: the ticks, the day\'s state, the delta card', async () => {
  wipe();
  const today = todayInLagos();
  await repo.appendMany([
    { warehouse: 'Kano office', design: '9006', sheet_bales: 1, sheet_bundles: 0, counted_bales: 1, counted_bundles: 0, auditor: '4242', result: 'reconciled' },
    { warehouse: 'Kano office', design: '9018', sheet_bales: 0, sheet_bundles: 1, counted_bales: 2, counted_bundles: 0, auditor: '4242', result: 'mismatch', note: 'attempt 1' },
  ]);
  for (const result of Object.values(repo.PDF_RESULTS)) {
    await repo.appendConfirmed({ warehouse: 'Kano office', location: 'Kano', result, auditor: '4242', note: '{"pdf":1}' });
  }
  assert.equal((await repo.getAll()).length, 6);

  const latest = await repo.latestFor('Kano office');
  assert.deepEqual([...latest.keys()], ['9006'], 'only the matching count of a design');

  const day = await repo.rowsForDay('Kano office', today);
  assert.deepEqual(day.map((r) => r.result).sort(), ['mismatch', 'reconciled']);

  // the audit flow's day state (the two-miss lock) sees designs only
  const state = await require(path.join(SRC, 'flows/warehouseAuditFlow'))._internals.todayStateFor('Kano office');
  assert.deepEqual([...state.keys()].sort(), ['9006', '9018']);
  assert.equal(state.get('9018').mismatches, 1);

  // the admins' delta card, rebuilt from the record after a restart: one delta, one match, nothing else
  const views = require(path.join(SRC, 'services/auditDeltaViews'));
  views._resetForTests();
  const rebuilt = await views.rebuild(views.keyFor({ day: views.lagosDay(), auditorId: '4242', warehouse: 'Kano office' }), null);
  assert.ok(rebuilt, 'the batch is rebuilt from the record');
  assert.equal(rebuilt.deltas.length, 1);
  assert.equal(rebuilt.deltas[0].design, '9018');
  assert.equal(rebuilt.matched, 1);
  assert.equal(rebuilt.unknown, 0);
});

test('the web page: PDF rows are not audits of today, and are not in the feed', async () => {
  wipe();
  await repo.appendMany([
    { warehouse: 'Kano office', design: '9006', sheet_bales: 1, counted_bales: 1, counted_bundles: 0, auditor: '4242', result: 'reconciled' },
    { warehouse: 'Kano office', design: '9018', sheet_bundles: 1, counted_bales: 2, counted_bundles: 0, auditor: '4242', result: 'flagged' },
  ]);
  await repo.appendConfirmed({ warehouse: 'Kano office', result: 'pdf_requested', auditor: '4242', note: '{"pdf":1}' });
  await repo.appendConfirmed({ warehouse: 'Kano office', result: 'pdf_submitted', auditor: '4242', note: '{"pdf":1}' });

  const api = require(path.join(SRC, 'controllers/apiController'));
  const call = (handler) => new Promise((resolve) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
    handler({ headers: { 'x-api-key': 'test-ops-key' }, query: {} }, res);
  });
  const overview = await call(api.getOpsOverview);
  assert.equal(overview.status, 200);
  assert.deepEqual(overview.body.audits, { today: 2, openFlags: 1 }, 'two counts today, not four rows');
  const feed = await call(api.getOpsStockTakes);
  assert.equal(feed.status, 200);
  assert.deepEqual(feed.body.rows.map((r) => r.design).sort(), ['9006', '9018']);
  assert.ok(feed.body.rows.every((r) => !String(r.result).startsWith('pdf_')));
});
