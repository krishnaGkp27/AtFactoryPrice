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
const logger = require(path.join(SRC, 'utils/logger'));

pool.isEnabled = () => false;

/* ── fixtures ───────────────────────────────────────────────────────── */

/** n thans of one bale. */
function bale(design, packageNo, n, { status = 'available', yards = 30, warehouse = 'Lagos' } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    packageNo: String(packageNo), thanNo: i + 1, design, shade: '1', yards, status, warehouse, arrivalBatch: 'Dec26',
  }));
}
/** A DesignAssets row: column A design, column J status, column M its approval request (R-<design>). */
const asset = (design, status, batch = '', req = `R-${design}`) => [design, 'fabric', '1', '[]', '', '', '', '', '', status, '', '', req, '', '', batch];

let inv = [];
let assets = [];
let failInv = false;
let failAssets = false;
let queue = null; // ApprovalQueue rows; null = every pending upload's own request waits
let failQueue = false;
let queueReads = 0;

const orig = { getAll: inventoryRepository.getAll, readRange: sheets.readRange, settings: settingsRepository.getAll };
test.beforeEach(() => {
  repo._reset();
  failInv = false;
  failAssets = false;
  queue = null;
  failQueue = false;
  queueReads = 0;
  inventoryRepository.getAll = async () => { if (failInv) throw new Error('quota'); return inv; };
  sheets.readRange = async (sheet, range) => {
    if (sheet === 'ApprovalQueue') {
      queueReads += 1;
      if (failQueue) throw new Error('queue down');
      if (queue) return queue.map((r) => [...r]);
      return assets.filter((r) => r[9] === 'pending').map((r) => [r[12], 'abdul', '{}', '', 'pending']);
    }
    assert.equal(sheet, 'DesignAssets');
    assert.equal(range, 'A2:M', 'read through column M, the approval request');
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

test('missing: a pending upload waits only while its approval request waits in the queue', async () => {
  inv = [...bale('9059', 1, 2), ...bale('9060', 2, 2), ...bale('77018', 3, 2), ...bale('44200', 4, 2)];
  assets = [
    asset('9059', 'pending'),                         // its request waits
    asset('9060', 'pending'),                         // its request was rejected, the row stayed pending
    asset('77018', 'pending', '', ''),                // no request at all
    asset('44200', 'pending', '', 'R-GONE'),          // the request is not in the queue
  ];
  queue = [['R-9059', 'u', '{}', '', 'pending'], ['R-9060', 'u', '{}', '', 'rejected']];
  let m = await photoWork.missing();
  assert.deepEqual(m.designs.filter((d) => d.pending).map((d) => d.design), ['9059']);
  assert.equal(m.byKey.get('9060').pending, false, 'a stuck upload: the design is simply missing again');
  const r = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'k', designs: ['9059', '9060', '77018', '44200'], intervalMin: 0 });
  assert.deepEqual(r.added, ['9060', '77018', '44200']);
  assert.deepEqual(r.refused.map((x) => [x.design, x.reason]), [['9059', 'waiting']]);

  failQueue = true;
  m = await photoWork.missing();
  assert.deepEqual(m.designs.filter((d) => d.pending).map((d) => d.design).sort(), ['44200', '77018', '9059', '9060'],
    'the queue cannot be read: every pending row waits (the careful reading), and missing() does not throw');

  assets = [asset('9059', 'active')];
  queueReads = 0;
  await photoWork.missing();
  assert.equal(queueReads, 0, 'no pending row: the queue is not read');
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

test('close and stop at the same time: only one hand gets the row', async () => {
  inv = [...bale('9059', 1, 2)];
  assets = [];
  const { assignment } = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'k', designs: ['9059'], intervalMin: 0 });
  const both = await Promise.all([photoWork.close({ id: assignment.id }), photoWork.close({ id: assignment.id })]);
  assert.equal(both.filter(Boolean).length, 1, 'the done message goes out once');
  const again = await photoWork.assign({ assigneeId: 'abdul', assignedBy: 'k', designs: ['9059'], intervalMin: 0 });
  const mixed = await Promise.all([photoWork.stop({ id: again.assignment.id, by: 'musa' }), photoWork.close({ id: again.assignment.id })]);
  assert.equal(mixed.filter(Boolean).length, 1);
  assert.equal(await photoWork.stop({ id: 'x' }), null);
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

test('parseSettings: the switches read words, the days read ranges and mixed lists', () => {
  const sw = (v) => photoWork.parseSettings({ PHOTO_WORK_ENABLED: v, PHOTO_WORK_ADMIN_CARD: v });
  for (const v of ['0', 0, 'off', 'OFF', 'No', 'false', ' False ']) {
    assert.equal(sw(v).enabled, false, `${v} = off`);
    assert.equal(sw(v).adminCard, false, `${v} = off`);
  }
  for (const v of ['1', 1, 'on', 'Yes', 'TRUE']) assert.equal(sw(v).enabled, true, `${v} = on`);
  for (const v of ['maybe', '2', 'abc', '']) assert.equal(sw(v).enabled, true, `${v} = the default`);
  const days = (v) => photoWork.parseSettings({ PHOTO_WORK_DAYS: v }).days;
  assert.deepEqual(days('Mon-Sat'), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(days('Mon\u2013Fri'), [1, 2, 3, 4, 5]);
  assert.deepEqual(days('Monday - Friday'), [1, 2, 3, 4, 5]);
  assert.deepEqual(days('Mon to Sat'), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(days('Mon-Fri, Sun'), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(days('Fri-Mon'), [0, 1, 5, 6], 'a range across Sunday');
  assert.deepEqual(days('Mon-Funday'), [1, 2, 3, 4, 5, 6], 'an unreadable range = the default');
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
  const base = { status: 'active', intervalMin: 360, lastSentAt: null, cardChatId: 'abdul', cardMessageId: 7 };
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

test('nextSendAt: a card NOT delivered since its claim is tried again a day later, or at a shorter interval, whatever the interval', () => {
  const now = at('2026-12-07T09:05:00Z'); // Mon 10:05
  const failed = { status: 'active', lastSentAt: '2026-12-07T09:00:00.000Z', cardChatId: null, cardMessageId: null };
  // once: a refused card is tried again Tue 10:00; delivered, once sends no more.
  assert.equal(photoWork.nextSendAt({ ...failed, intervalMin: 0 }, now, S).toISOString(), '2026-12-08T09:00:00.000Z');
  assert.equal(photoWork.nextSendAt({ ...failed, intervalMin: 0, cardMessageId: 9 }, now, S), null);
  // every 2 days: a day, not two.
  assert.equal(photoWork.nextSendAt({ ...failed, intervalMin: 2880 }, now, S).toISOString(), '2026-12-08T09:00:00.000Z');
  assert.equal(photoWork.nextSendAt({ ...failed, intervalMin: 2880, cardMessageId: 9 }, now, S).toISOString(), '2026-12-09T09:00:00.000Z');
  // every 6 hours: its own interval (shorter than a day).
  assert.equal(photoWork.nextSendAt({ ...failed, intervalMin: 360 }, now, S).toISOString(), '2026-12-07T15:00:00.000Z');
  // Saturday 15:00 + a day = Sunday → moved into the window: Monday 08:00.
  const sat = { ...failed, intervalMin: 0, lastSentAt: '2026-12-05T14:00:00.000Z' };
  assert.equal(photoWork.nextSendAt(sat, now, S).toISOString(), '2026-12-07T07:00:00.000Z');
  // the claim itself is computed as delivered
  assert.equal(photoWork.nextSendAt({ ...failed, intervalMin: 0 }, now, S, { delivered: true }), null);
  assert.equal(photoWork.isDue({ ...failed, intervalMin: 0 }, at('2026-12-08T08:59:00Z'), S), false);
  assert.equal(photoWork.isDue({ ...failed, intervalMin: 0 }, at('2026-12-08T09:00:00Z'), S), true);
});

test('settings(): a cell that cannot be read is logged once per distinct value, naming key, value and default; behaviour unchanged', async () => {
  const warns = [];
  const realWarn = logger.warn;
  logger.warn = (m) => { warns.push(String(m)); };
  photoWork._internals._warnedSettings.clear();
  try {
    let map = {
      PHOTO_WORK_ENABLED: 'maybe', PHOTO_WORK_ADMIN_CARD: 'sometimes', PHOTO_WORK_ADMIN_HOUR: '9.5',
      PHOTO_WORK_FROM_HOUR: '25', PHOTO_WORK_TO_HOUR: '18', PHOTO_WORK_DAYS: 'xyz',
    };
    settingsRepository.getAll = async () => ({ ...map });
    const s1 = await photoWork.settings();
    assert.deepEqual(s1, { ...photoWork.DEFAULTS, days: [...photoWork.DEFAULTS.days] }, 'the defaults are used');
    await photoWork.settings();
    await photoWork.settings();
    assert.deepEqual(warns, [
      'photoWork: Settings PHOTO_WORK_FROM_HOUR = "25" cannot be read: not a whole number from 0 to 23 — 8 is used.',
      'photoWork: Settings PHOTO_WORK_ENABLED = "maybe" cannot be read: neither on nor off — on is used.',
      'photoWork: Settings PHOTO_WORK_ADMIN_CARD = "sometimes" cannot be read: neither on nor off — on is used.',
      'photoWork: Settings PHOTO_WORK_ADMIN_HOUR = "9.5" cannot be read: not a whole number from 0 to 23 — 9 is used.',
      'photoWork: Settings PHOTO_WORK_DAYS = "xyz" cannot be read: no day can be read — Mon-Sat is used.',
    ], 'once each, not on every read');

    warns.length = 0;
    map = { PHOTO_WORK_DAYS: 'Mon, Funday, Wed', PHOTO_WORK_ENABLED: 'off', PHOTO_WORK_ADMIN_HOUR: '' };
    const s2 = await photoWork.settings();
    await photoWork.settings();
    assert.deepEqual(s2.days, [1, 3], 'the readable days are kept');
    assert.equal(s2.enabled, false);
    assert.deepEqual(warns, ['photoWork: Settings PHOTO_WORK_DAYS = "Mon, Funday, Wed" cannot be read: "Funday" is not a day — left out.'],
      'a new value is said once; off and an empty cell say nothing');

    warns.length = 0;
    map = { PHOTO_WORK_ENABLED: 'yes', PHOTO_WORK_DAYS: 'Mon-Sat', PHOTO_WORK_TO_HOUR: '17' };
    await photoWork.settings();
    assert.deepEqual(warns, [], 'readable values say nothing');
    assert.deepEqual(photoWork.parseSettings({ PHOTO_WORK_ENABLED: 'maybe' }).enabled, true, 'parseSettings alone logs nothing');
    assert.deepEqual(warns, []);
  } finally {
    logger.warn = realWarn;
    photoWork._internals._warnedSettings.clear();
  }
});
