'use strict';

/**
 * APR-1 — the Approver column (H) on ApprovalQueue.
 *
 * Two failure modes these pin, both silent in production:
 *  • the header heal: the live sheet already had 7 columns, so a hardcoded
 *    `< 7` guard would leave column H permanently unlabelled;
 *  • CreatedAt (F) must not be touched by a resolution write.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { createFakeSheets } = require('../../helpers/fakeSheets');
const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');

// createFakeSheets copies its seed into an internal Map, so the tests drive
// that Map directly rather than a detached literal.
const fake = createFakeSheets({ ApprovalQueue: [] });
installFakeSheets(fake);
const setRows = (rows) => fake._store.set('ApprovalQueue', rows.map((r) => [...r]));
const rowsNow = () => fake._store.get('ApprovalQueue');

const repo = require(path.join(SRC, 'repositories/approvalQueueRepository'));

test('the header heals to eight columns, naming Approver', async () => {
  setRows([['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt']]);
  await repo.ensureHeader();
  assert.equal(rowsNow()[0].length, 8, 'a 7-column sheet must be widened, not judged complete');
  assert.equal(rowsNow()[0][7], 'Approver');
});

test('resolving a request stamps the approver and leaves CreatedAt alone', async () => {
  setRows([
    ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'],
    ['R-1', '555', '{"action":"sale_bundle"}', 'gate', 'pending', '2026-09-01T08:00:00.000Z', '', ''],
  ]);
  const ok = await repo.updateStatus('R-1', 'approved', '2026-09-01T09:00:00.000Z', 'Emin + Boss');
  assert.equal(ok, true);
  const row = rowsNow()[1];
  assert.equal(row[4], 'approved');
  assert.equal(row[5], '2026-09-01T08:00:00.000Z', 'CreatedAt is never rewritten by a resolution');
  assert.equal(row[6], '2026-09-01T09:00:00.000Z');
  assert.equal(row[7], 'Emin + Boss', 'both signatures land in one readable cell');
});

test('a request that is not on the sheet is not closed, and nothing is written', async () => {
  const rows = [
    ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'],
    ['R-1', '555', '{}', 'gate', 'pending', '2026-09-01T08:00:00.000Z', '', ''],
  ];
  setRows(rows);
  assert.equal(await repo.updateStatus('R-9', 'approved', '2026-09-01T09:00:00.000Z', 'Emin'), false);
  assert.equal(await repo.updateStatus('R-9', 'approved', '2026-09-01T09:00:00.000Z', 'Emin', { cameBack: [] }), false);
  assert.deepEqual(rowsNow(), rows);
});

test('an omitted approver never blanks a cell that already holds one', async () => {
  setRows([
    ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'],
    ['R-2', '555', '{}', 'gate', 'pending', '2026-09-01T08:00:00.000Z', '', 'Emin'],
  ]);
  await repo.updateStatus('R-2', 'approved', '2026-09-01T09:00:00.000Z');
  assert.equal(rowsNow()[1][7], 'Emin', 'silence is not an instruction to erase');
});

test('readers carry the approver through, and legacy 7-column rows read as empty', async () => {
  setRows([
    ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'],
    ['R-3', '555', '{}', 'gate', 'approved', 'c', 'r', 'Emin'],
    ['R-4', '555', '{}', 'gate', 'approved', 'c', 'r'],
  ]);
  const resolved = await repo.getResolved();
  assert.equal(resolved.find((r) => r.requestId === 'R-3').approver, 'Emin');
  assert.equal(resolved.find((r) => r.requestId === 'R-4').approver, '',
    'a pre-APR-1 row is blank, not undefined');
  const one = await repo.getByRequestId('R-3');
  assert.equal(one.approver, 'Emin');
});

test('RET-9: a request\'s details as a range for a write to another sheet: merged into what stands there, or none', async () => {
  const HEAD = ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'];
  const row = (id, cell, status = 'pending') => [id, '555', cell, 'gate', status, '2026-09-01T08:00:00.000Z', '', ''];
  setRows([HEAD, row('R-1', '{"action":"sale_bundle","customer":"A"}', 'approved'), row('R-1', '{"action":"sale_bundle","customer":"B"}'), row('R-2', 'not readable'), row('R-3', JSON.stringify({ long: 'x'.repeat(repo.ACTION_JSON_MAX - 60) }))]);
  const before = JSON.stringify(rowsNow());
  const put = await repo.detailsWriter('R-1');
  assert.deepEqual(put({ sold: { at: 'T' } }), { sheet: 'ApprovalQueue', range: 'C3', values: [['{"action":"sale_bundle","customer":"B","sold":{"at":"T"}}']] }, 'the row that waits, when an id sits on two');
  assert.deepEqual(JSON.parse(put({ customer: undefined }).values[0][0]), { action: 'sale_bundle' }, 'undefined takes a key out');
  assert.equal((await repo.detailsWriter('R-2'))({ sold: {} }), null, 'one that cannot be read is never written over');
  const long = await repo.detailsWriter('R-3');
  assert.ok(long({ s: 1 }));
  assert.equal(long({ s: 1 }, 2000), null, 'no room for it with that much to spare');
  assert.equal(long({ s: 'y'.repeat(100) }), null, 'longer than a cell');
  assert.equal((await repo.detailsWriter('R-9'))({ sold: {} }), null, 'not on the sheet');
  assert.equal(JSON.stringify(rowsNow()), before, 'it writes nothing itself');
});

test('RET-9: the decided requests of the last minute are kept from any full read, the waiting ones never among them', async () => {
  repo._internals.forget();
  assert.equal(repo.recentResolved(), null, 'nothing read yet');
  setRows([
    ['RequestID', 'User', 'ActionJSON', 'RiskReason', 'Status', 'CreatedAt', 'ResolvedAt', 'Approver'],
    ['R-1', '555', '{"action":"update_price"}', 'gate', 'Pending', 'c', '', ''],
    ['R-2', '555', '{"action":"update_price"}', 'gate', 'approved', 'c', 'r', 'Emin'],
  ]);
  assert.equal((await repo.getAllWithRowIndex()).length, 2);
  assert.deepEqual(repo.recentResolved().map((r) => r.requestId), ['R-2']);
  await repo.updateStatus('R-1', 'rejected', 'r', 'Emin');
  assert.equal(repo.recentResolved(), null, 'a decision ends it: the next reader looks again');
});
