'use strict';

/** PWK-1 — 📷 Photo Work rules: the missing list, assign, leftOf, the window and the clock. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const pool = require(path.join(SRC, 'db/postgresPool'));
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const inventoryRepository = require(path.join(SRC, 'repositories/inventoryRepository'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const repo = require(path.join(SRC, 'repositories/photoWorkRepository'));
const photoWork = require(path.join(SRC, 'services/photoWork'));

pool.isEnabled = () => false;

/* ── fixtures ───────────────────────────────────────────────────────── */

/** n thans of one bale. */
function bale(design, packageNo, n, { status = 'available', yards = 30, warehouse = 'Lagos' } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    packageNo: String(packageNo), thanNo: i + 1, design, shade: '1', yards, status, warehouse, arrivalBatch: 'Dec26',
  }));
}
/** A DesignAssets row: column A design, column J status. */
const asset = (design, status, batch = '') => [design, 'fabric', '1', '[]', '', '', '', '', '', status, '', '', '', '', '', batch];

let inv = [];
let assets = [];
let failInv = false;
let failAssets = false;

const orig = { getAll: inventoryRepository.getAll, readRange: sheets.readRange, settings: settingsRepository.getAll };
test.beforeEach(() => {
  repo._reset();
  failInv = false;
  failAssets = false;
  inventoryRepository.getAll = async () => { if (failInv) throw new Error('quota'); return inv; };
  sheets.readRange = async (sheet) => {
    assert.equal(sheet, 'DesignAssets');
    if (failAssets) throw new Error('quota');
    return assets.map((r) => [...r]);
  };
});
test.after(() => {
  inventoryRepository.getAll = orig.getAll;
  sheets.readRange = orig.readRange;
  settingsRepository.getAll = orig.settings;
});

/* ── the missing list ──────────────────────────────────────────────── */

test('missing: shelf stock only, any container\'s active photo counts, pending apart, rejected left again, order', async () => {
  inv = [
    ...bale('9059', 101, 5), ...bale('9059', 102, 3),                     // 8 thans
    ...bale('9060', 201, 4),                                               // 4 thans
    ...bale('44200', 301, 5), ...bale('44200', 302, 5),                    // 10 thans, has a photo (other container)
    ...bale('77018', 401, 4, { yards: 40 }),                               // 4 thans, more yards than 9060
    ...bale('SOLD1', 501, 5, { status: 'sold' }),                          // sold out
    ...bale('IN-ROAD', 601, 5, { status: 'in_transit' }),                  // not on a shelf
    ...bale('9037-D', 701, 2),                                             // pending upload
    ...bale('9037-E', 702, 2),                                             // rejected upload
  ];
  assets = [
    asset('44200', 'active', 'Jul26'),
    asset('9037-D', 'pending'),
    asset('9037-E', 'inactive'),
    asset('SOLD1', 'pending'),
  ];
  const m = await photoWork.missing();
  assert.deepEqual(m.designs.map((d) => d.design), ['9059', '77018', '9060', '9037-D', '9037-E']);
  assert.equal(m.byKey.get('9037-D').pending, true);
  assert.equal(m.byKey.get('9037-E').pending, false, 'a rejected upload is left again');
  assert.equal(m.byKey.get('9059').stock, '2B');
  assert.equal(m.byKey.get('9059').thans, 8);
  assert.equal(m.byKey.get('77018').yards, 160);
  assert.ok(!m.byKey.has('44200'), 'an active photo of another container counts');
  assert.ok(!m.byKey.has('SOLD1') && !m.byKey.has('IN-ROAD'));
});

test('missing: design compared trimmed, spaces folded and upper-cased; an opened bale counts in thans', async () => {
  inv = [...bale(' 9037-d ', 1, 3), ...bale('9037-D', 1, 2, { status: 'sold' }), ...bale('AB  12', 2, 2)];
  assets = [asset('ab 12', 'ACTIVE')];
  const m = await photoWork.missing();
  assert.deepEqual(m.designs.map((d) => d.key), ['9037-D']);
  assert.equal(m.designs[0].design, '9037-d');
  assert.equal(m.designs[0].stock, '3t', 'two of the five thans sold: an opened bale');
});

test('missing: a failed read THROWS (Inventory or DesignAssets)', async () => {
  inv = bale('9059', 1, 2);
  assets = [];
  failInv = true;
  await assert.rejects(photoWork.missing(), /quota/);
  failInv = false;
  failAssets = true;
  await assert.rejects(photoWork.missing(), /quota/);
});

/* ── assign / leftOf / stop ───────────────────────────────────────── */

test('assign: creates one live assignment, merges on a second assign, refuses held / waiting / not missing', async () => {
  inv = [...bale('9059', 1, 2), ...bale('9060', 2, 2), ...bale('44200', 3, 2), ...bale('77018', 4, 2), ...bale('9037-D', 5, 2)];
  assets = [asset('9037-D', 'pending'), asset('44200', 'active')];

  const r1 = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'krishna', designs: ['9059', '9060'], intervalMin: 360 });
  assert.equal(r1.created, true);
  assert.deepEqual(r1.assignment.designs, ['9059', '9060']);
  assert.equal(r1.assignment.intervalMin, 360);

  const r2 = await photoWork.assign({ assigneeId: 'yarima', assignedBy: 'musa', designs: ['9059', '77018', '9037-D', '44200'], intervalMin: 0 });
  assert.deepEqual(r2.added, ['77018']);
  assert.deepEqual(r2.refused.map((x) => [x.design, x.reason]),
    [['9059', 'held'], ['9037-D', 'waiting'], ['44200', 'not_missing']]);
  assert.equal(r2.refused[0].holderId, 'abdul');

  const r3 = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'musa', designs: [' 9060', '77018', '9059x'], intervalMin: 1440 });
  assert.equal(r3.created, false);
  assert.equal(r3.assignment.id, r1.assignment.id, 'one live assignment per person');
  assert.deepEqual(r3.assignment.designs, ['9059', '9060']);
  assert.equal(r3.assignment.intervalMin, 1440, 'the new interval is set');
  assert.equal(r3.assignment.assignedBy, 'musa');
  assert.deepEqual(r3.refused.map((x) => x.reason), ['already', 'held', 'not_missing']);
  assert.equal((await repo.listActive()).length, 2);

  const r4 = await photoWork.assign({ assigneeId: 'sani', assignedBy: 'musa', designs: ['9059'], intervalMin: 0 });
  assert.equal(r4.assignment, null, 'nothing added and nothing held = no assignment');
});

test('leftOf: left, waiting, and designs that got a photo or sold out drop off', async () => {
  inv = [...bale('9059', 1, 2), ...bale('9060', 2, 2), ...bale('77018', 3, 2)];
  assets = [];
  const { assignment } = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'k', designs: ['9059', '9060', '77018'], intervalMin: 360 });
  assets = [asset('9060', 'pending'), asset('77018', 'active')];
  inv = [...bale('9059', 1, 2), ...bale('9060', 2, 2), ...bale('77018', 3, 2)];
  const m = await photoWork.missing();
  const { left, waiting } = photoWork.leftOf(assignment, m);
  assert.deepEqual(left.map((x) => [x.design, x.index]), [['9059', 0]]);
  assert.deepEqual(waiting.map((x) => [x.design, x.index]), [['9060', 1]]);
  assert.equal(m.byKey.get('9059').holderId, 'abdul');
  inv = [...bale('9059', 1, 2, { status: 'sold' })];
  const after = photoWork.leftOf(assignment, await photoWork.missing());
  assert.deepEqual(after, { left: [], waiting: [] });
});

test('stop and close end an active assignment once; the designs are free again', async () => {
  inv = [...bale('9059', 1, 2)];
  assets = [];
  const { assignment } = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'k', designs: ['9059'], intervalMin: 0 });
  const now = new Date('2026-12-07T10:00:00Z');
  const s = await photoWork.stop({ id: assignment.id, by: 'musa', now });
  assert.equal(s.status, 'stopped');
  assert.equal(s.endedBy, 'musa');
  assert.equal(s.endedAt, now.toISOString());
  assert.equal(await photoWork.stop({ id: assignment.id, by: 'musa' }), null);
  assert.equal(await photoWork.close({ id: assignment.id }), null);
  const again = await photoWork.assign({ assigneeId: 'yarima', assignedBy: 'k', designs: ['9059'], intervalMin: 0 });
  assert.deepEqual(again.added, ['9059']);
  const c = await photoWork.close({ id: again.assignment.id });
  assert.equal(c.status, 'done');
});

/* ── settings, the window and the clock ───────────────────────────── */

const S = photoWork.parseSettings({});
// Lagos = UTC+1. 07-Dec-2026 is a Monday, 06-Dec a Sunday, 05-Dec a Saturday.
const at = (iso) => new Date(iso);

test('parseSettings: defaults, custom days by three letters, garbage = default', () => {
  assert.deepEqual(S, { enabled: true, adminCard: true, adminHour: 9, fromHour: 8, toHour: 18, days: [1, 2, 3, 4, 5, 6] });
  const c = photoWork.parseSettings({
    PHOTO_WORK_ENABLED: 0, PHOTO_WORK_ADMIN_CARD: '0', PHOTO_WORK_ADMIN_HOUR: 11,
    PHOTO_WORK_FROM_HOUR: '9', PHOTO_WORK_TO_HOUR: 17, PHOTO_WORK_DAYS: 'monday, WEDNESDAY;fri sunday',
  });
  assert.deepEqual(c, { enabled: false, adminCard: false, adminHour: 11, fromHour: 9, toHour: 17, days: [0, 1, 3, 5] });
  const g = photoWork.parseSettings({
    PHOTO_WORK_ENABLED: 'abc', PHOTO_WORK_ADMIN_CARD: '', PHOTO_WORK_ADMIN_HOUR: 25,
    PHOTO_WORK_FROM_HOUR: 'x', PHOTO_WORK_TO_HOUR: 7.5, PHOTO_WORK_DAYS: 'funday, ???',
  });
  assert.deepEqual(g, S);
  assert.deepEqual(photoWork.parseSettings({ PHOTO_WORK_FROM_HOUR: 18, PHOTO_WORK_TO_HOUR: 8 }), S, 'a back-to-front window = the default');
});

test('settings(): reads the Settings map; a failed read answers the defaults', async () => {
  settingsRepository.getAll = async () => ({ PHOTO_WORK_DAYS: 'Mon' });
  assert.deepEqual((await photoWork.settings()).days, [1]);
  settingsRepository.getAll = async () => { throw new Error('down'); };
  assert.deepEqual(await photoWork.settings(), S);
});

test('inWindow: 08:00 in, 17:59 in, 18:00 out, 07:59 out, Sunday out, the custom day list', () => {
  assert.equal(photoWork.inWindow(at('2026-12-07T07:00:00Z'), S), true, 'Mon 08:00');
  assert.equal(photoWork.inWindow(at('2026-12-07T16:59:00Z'), S), true, 'Mon 17:59');
  assert.equal(photoWork.inWindow(at('2026-12-07T17:00:00Z'), S), false, 'Mon 18:00');
  assert.equal(photoWork.inWindow(at('2026-12-07T06:59:00Z'), S), false, 'Mon 07:59');
  assert.equal(photoWork.inWindow(at('2026-12-06T10:00:00Z'), S), false, 'Sunday');
  assert.equal(photoWork.inWindow(at('2026-12-05T10:00:00Z'), S), true, 'Saturday');
  const sunOnly = photoWork.parseSettings({ PHOTO_WORK_DAYS: 'sun' });
  assert.equal(photoWork.inWindow(at('2026-12-06T10:00:00Z'), sunOnly), true);
  assert.equal(photoWork.inWindow(at('2026-12-07T10:00:00Z'), sunOnly), false);
});

test('nextSendAt: never sent = now, interval added, across a night and a Sunday, once = null', () => {
  const base = { status: 'active', intervalMin: 360, lastSentAt: null };
  const now = at('2026-12-07T09:00:00Z'); // Mon 10:00
  assert.equal(photoWork.nextSendAt(base, now, S).toISOString(), now.toISOString());
  assert.equal(photoWork.nextSendAt(base, at('2026-12-07T05:00:00Z'), S).toISOString(), '2026-12-07T07:00:00.000Z', 'before the window: 08:00');

  const sent = { ...base, lastSentAt: '2026-12-07T09:00:00.000Z' }; // Mon 10:00 + 6h = 16:00
  assert.equal(photoWork.nextSendAt(sent, now, S).toISOString(), '2026-12-07T15:00:00.000Z');
  const late = { ...base, lastSentAt: '2026-12-07T14:00:00.000Z' }; // Mon 15:00 + 6h = 21:00 → Tue 08:00
  assert.equal(photoWork.nextSendAt(late, now, S).toISOString(), '2026-12-08T07:00:00.000Z');
  const sat = { ...base, lastSentAt: '2026-12-05T14:00:00.000Z' }; // Sat 15:00 + 6h → Mon 08:00 (Sunday skipped)
  assert.equal(photoWork.nextSendAt(sat, now, S).toISOString(), '2026-12-07T07:00:00.000Z');
  const daily = { ...base, intervalMin: 1440, lastSentAt: '2026-12-05T10:00:00.000Z' }; // Sat 11:00 + 1d = Sun 11:00 → Mon 08:00
  assert.equal(photoWork.nextSendAt(daily, now, S).toISOString(), '2026-12-07T07:00:00.000Z');

  const once = { ...base, intervalMin: 0, lastSentAt: '2026-12-07T09:00:00.000Z' };
  assert.equal(photoWork.nextSendAt(once, now, S), null);
  assert.equal(photoWork.isDue(once, at('2026-12-09T09:00:00Z'), S), false);
  assert.equal(photoWork.nextSendAt({ ...base, status: 'done' }, now, S), null);

  assert.equal(photoWork.isDue(sent, at('2026-12-07T14:59:00Z'), S), false);
  assert.equal(photoWork.isDue(sent, at('2026-12-07T15:00:00Z'), S), true);
  assert.equal(photoWork.isDue(late, at('2026-12-07T21:00:00Z'), S), false, 'due at night waits for the morning');
});

test('intervalWords', () => {
  assert.equal(photoWork.intervalWords(0), 'once');
  assert.equal(photoWork.intervalWords(360), 'every 6 hours');
  assert.equal(photoWork.intervalWords(720), 'every 12 hours');
  assert.equal(photoWork.intervalWords(1440), 'daily');
  assert.equal(photoWork.intervalWords(2880), 'every 2 days');
  assert.equal(photoWork.intervalWords(180), 'every 3 hours');
  assert.equal(photoWork.intervalWords(4320), 'every 3 days');
});
