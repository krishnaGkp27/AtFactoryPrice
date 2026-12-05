'use strict';

/**
 * AUD-D2 (owner, 05-Dec-2026) — the unit a store's audit report arrives in.
 *
 * The thumb rule (a store in Kano in thans, any other in bales), the one
 * store moved by its own Settings row `AUDIT_UNIT.<store>`, and what a cell
 * that is not a unit, or a sheet that cannot be read, falls back to.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const auditUnit = require(path.join(SRC, 'services/auditUnit'));
const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));

let rows = {};
let down = false;
settingsRepository.getAll = async () => {
  if (down) throw new Error('Settings sheet unavailable');
  return { ...rows };
};

test('the rule: a store in Kano is counted in thans, any other in bales', () => {
  assert.equal(auditUnit.ruleFor('Kano'), 'thans');
  assert.equal(auditUnit.ruleFor('kano state'), 'thans');
  assert.equal(auditUnit.ruleFor('Lagos'), 'bales');
  assert.equal(auditUnit.ruleFor('Abuja'), 'bales', 'a third city follows the bales rule');
  assert.equal(auditUnit.ruleFor(''), 'bales');
  assert.equal(auditUnit.ruleFor(undefined), 'bales');
  assert.equal(auditUnit.viewFor('bales'), 'b');
  assert.equal(auditUnit.viewFor('thans'), 't');
  assert.equal(auditUnit.other('bales'), 'thans');
  assert.equal(auditUnit.other('thans'), 'bales');
});

test('a cell is a unit only when it says one', () => {
  for (const v of ['bales', 'Bales', ' BALE ', 'b']) assert.equal(auditUnit.parseUnit(v), 'bales', String(v));
  for (const v of ['thans', 'Than', ' T ', 'THANS']) assert.equal(auditUnit.parseUnit(v), 'thans', String(v));
  for (const v of ['', ' ', 'both', 'yes', '1', 0, 1, null, undefined, 'bales and thans', 'bundles']) {
    assert.equal(auditUnit.parseUnit(v), null, `"${v}" is not a unit`);
  }
});

test('the store\'s own row: any spelling of the prefix and the name; the last row that says a unit wins', () => {
  assert.deepEqual(auditUnit.overrideIn({ 'AUDIT_UNIT.IDUMOTA': 'thans' }, 'IDUMOTA'), { unit: 'thans', key: 'AUDIT_UNIT.IDUMOTA' });
  assert.deepEqual(auditUnit.overrideIn({ 'audit_unit.idumota': 'Thans' }, ' Idumota '), { unit: 'thans', key: 'audit_unit.idumota' });
  assert.deepEqual(auditUnit.overrideIn({ 'AUDIT_UNIT.Kano  office': 'bales' }, 'kano office'), { unit: 'bales', key: 'AUDIT_UNIT.Kano  office' });
  assert.equal(auditUnit.overrideIn({ 'AUDIT_UNIT.IDUMOTA STORE': 'thans' }, 'IDUMOTA'), null, 'another store');
  assert.equal(auditUnit.overrideIn({ 'AUDIT_MODE.IDUMOTA': 'than' }, 'IDUMOTA'), null, 'the Deep inspect setting is not this one');
  assert.equal(auditUnit.overrideIn({ 'AUDIT_UNIT.IDUMOTA': '' }, 'IDUMOTA'), null);
  assert.equal(auditUnit.overrideIn({ 'AUDIT_UNIT.': 'thans' }, ''), null, 'no store, no row');
  assert.equal(auditUnit.overrideIn(null, 'IDUMOTA'), null);
  // Two spellings of one store: the spelling that comes later in the map decides.
  assert.equal(auditUnit.overrideIn({ 'AUDIT_UNIT.IDUMOTA': 'thans', 'AUDIT_UNIT.idumota': 'bales' }, 'IDUMOTA').unit, 'bales');
  assert.equal(auditUnit.overrideIn({ 'AUDIT_UNIT.IDUMOTA': 'thans', 'AUDIT_UNIT.idumota': 'x' }, 'IDUMOTA').unit, 'thans');
});

test('resolve: the rule by city, the store\'s row over it, and where the answer came from', async () => {
  rows = {}; down = false;
  assert.deepEqual(await auditUnit.resolve('IDUMOTA', { city: 'Lagos' }),
    { store: 'IDUMOTA', city: 'Lagos', rule: 'bales', unit: 'bales', source: 'rule', key: null });
  assert.deepEqual(await auditUnit.resolve('Kano office', { city: 'Kano' }),
    { store: 'Kano office', city: 'Kano', rule: 'thans', unit: 'thans', source: 'rule', key: null });
  rows = { 'AUDIT_UNIT.IDUMOTA': 'thans' };
  assert.deepEqual(await auditUnit.resolve('IDUMOTA', { city: 'Lagos' }),
    { store: 'IDUMOTA', city: 'Lagos', rule: 'bales', unit: 'thans', source: 'store', key: 'AUDIT_UNIT.IDUMOTA' });
  // A row that repeats the rule is still the store's own row.
  rows = { 'AUDIT_UNIT.IDUMOTA': 'bales' };
  assert.equal((await auditUnit.resolve('IDUMOTA', { city: 'Lagos' })).source, 'store');
  // No city given: the bales rule.
  rows = {};
  assert.equal((await auditUnit.resolve('Somewhere')).unit, 'bales');
});

test('resolve never throws: a Settings sheet that cannot be read is the rule', async () => {
  rows = { 'AUDIT_UNIT.IDUMOTA': 'thans' }; down = true;
  assert.deepEqual(await auditUnit.resolve('IDUMOTA', { city: 'Lagos' }),
    { store: 'IDUMOTA', city: 'Lagos', rule: 'bales', unit: 'bales', source: 'rule', key: null });
  assert.equal((await auditUnit.resolve('Kano office', { city: 'Kano' })).unit, 'thans');
  down = false;
});

/* ── the switch ──────────────────────────────────────────────────────── */

test('the request in words: one line, and the two-line card every admin copy uses', () => {
  const aj = auditUnit.payloadFor({ store: ' IDUMOTA ', from: 'bales', to: 'thans', city: 'Lagos', requesterName: 'Krishna' });
  assert.deepEqual(aj, { action: 'set_audit_unit', warehouse: 'IDUMOTA', unit: 'thans', unit_before: 'bales', city: 'Lagos', requester_name: 'Krishna' });
  assert.equal(auditUnit.changeLine(aj), 'IDUMOTA: bales → thans');
  assert.equal(auditUnit.approvalSummary(aj), '📐 Audit report unit\nIDUMOTA: bales → thans');
  // A row with no "before" still reads both ways; a row with nothing readable names nothing false.
  assert.equal(auditUnit.changeLine({ warehouse: 'Kano office', unit: 'bales' }), 'Kano office: thans → bales');
  assert.equal(auditUnit.changeLine({}), '?: ? → ?');
  assert.equal(auditUnit.ACTION, 'set_audit_unit');
});

test('write: the store\'s own row under whatever spelling it has, else a new AUDIT_UNIT.<store>; a unit only', async () => {
  const written = [];
  const real = { getAllStrict: settingsRepository.getAllStrict, set: settingsRepository.set, invalidateCache: settingsRepository.invalidateCache };
  let invalidated = 0;
  settingsRepository.invalidateCache = () => { invalidated += 1; };
  settingsRepository.set = async (k, v) => { written.push([k, v]); };
  try {
    settingsRepository.getAllStrict = async () => ({ RISK_THRESHOLD: 300 });
    assert.deepEqual(await auditUnit.write('Kano  office ', 'Thans'), { keys: ['AUDIT_UNIT.Kano office'], unit: 'thans', before: null });
    settingsRepository.getAllStrict = async () => ({ 'audit_unit.idumota': 'thans', 'AUDIT_UNIT.IDUMOTA': 'bales', 'AUDIT_UNIT.Lagos': 'thans' });
    // `before` is what the store's row said: the later spelling decides.
    assert.deepEqual(await auditUnit.write('IDUMOTA', 'bales'), { keys: ['audit_unit.idumota', 'AUDIT_UNIT.IDUMOTA'], unit: 'bales', before: 'bales' });
    assert.deepEqual(written, [['AUDIT_UNIT.Kano office', 'thans'], ['audit_unit.idumota', 'bales'], ['AUDIT_UNIT.IDUMOTA', 'bales']]);
    assert.equal(invalidated, 2, 'the rows are looked for on a fresh read');
    await assert.rejects(() => auditUnit.write('IDUMOTA', 'both'), /not a unit/);
    await assert.rejects(() => auditUnit.write('  ', 'bales'), /no store/);
    // A sheet that cannot be read: nothing is written.
    settingsRepository.getAllStrict = async () => { throw new Error('Sheets down'); };
    await assert.rejects(() => auditUnit.write('IDUMOTA', 'thans'), /Sheets down/);
    assert.equal(written.length, 3);
  } finally {
    Object.assign(settingsRepository, real);
  }
});

test('findOpen: the waiting request of THIS store, the oldest first; an unreadable queue throws', async () => {
  const queue = require(path.join(SRC, 'repositories/approvalQueueRepository'));
  const real = queue.getAllPending;
  try {
    queue.getAllPending = async () => [
      { requestId: 'B', user: '888', createdAt: '2026-12-05T10:00:00Z', actionJSON: { action: 'set_audit_unit', warehouse: 'idumota', unit: 'thans' } },
      { requestId: 'A', user: '777', createdAt: '2026-12-05T09:00:00Z', actionJSON: { action: 'set_audit_unit', warehouse: 'IDUMOTA ', unit: 'thans' } },
      { requestId: 'C', user: '777', createdAt: '2026-12-05T08:00:00Z', actionJSON: { action: 'set_audit_unit', warehouse: 'Lagos', unit: 'thans' } },
      { requestId: 'D', user: '777', createdAt: '2026-12-05T07:00:00Z', actionJSON: { action: 'set_unit_display', warehouse: 'IDUMOTA', mode: 'thans' } },
    ];
    assert.deepEqual(await auditUnit.findOpen('IDUMOTA'), { requestId: 'A', user: '777', unit: 'thans', createdAt: '2026-12-05T09:00:00Z' });
    assert.equal(await auditUnit.findOpen('Kano office'), null);
    queue.getAllPending = async () => { throw new Error('Sheets down'); };
    await assert.rejects(() => auditUnit.findOpen('IDUMOTA'), /Sheets down/);
  } finally { queue.getAllPending = real; }
});

/* ── review round 1 ──────────────────────────────────────────────────── */

test('resolveStrict: the same answer, but a Settings sheet that cannot be read throws', async () => {
  const real = settingsRepository.getAllStrict;
  try {
    settingsRepository.getAllStrict = async () => ({ 'AUDIT_UNIT.IDUMOTA': 'thans' });
    assert.deepEqual(await auditUnit.resolveStrict('IDUMOTA', { city: 'Lagos' }),
      { store: 'IDUMOTA', city: 'Lagos', rule: 'bales', unit: 'thans', source: 'store', key: 'AUDIT_UNIT.IDUMOTA' });
    settingsRepository.getAllStrict = async () => { throw new Error('Sheets down'); };
    await assert.rejects(() => auditUnit.resolveStrict('IDUMOTA', { city: 'Lagos' }), /Sheets down/);
  } finally { settingsRepository.getAllStrict = real; }
});

test('storeTag: one tag for every spelling of a store, six characters, different stores differ', () => {
  const tag = auditUnit.storeTag('IDUMOTA');
  assert.match(tag, /^[0-9a-f]{6}$/);
  assert.equal(auditUnit.storeTag('  idumota '), tag);
  assert.equal(auditUnit.storeTag('Kano  office'), auditUnit.storeTag('kano office'));
  assert.notEqual(auditUnit.storeTag('Kano office'), tag);
  assert.ok(`wai:auask:t:${tag}`.length <= 64);
});

/** applyApproved with a fake Settings sheet, a fake request row and a recording notice. */
let approveSeq = 0;
async function approveWith({ rows, failOn = null, failFirstRead = false, failReadBack = false, failMark = false, failNote = false, aj, requestId = null }) {
  approveSeq += 1;
  const id = requestId || `REQ-${approveSeq}`;
  const auth = require(path.join(SRC, 'middlewares/auth'));
  const adminNotice = require(path.join(SRC, 'services/adminNotice'));
  const auditLog = require(path.join(SRC, 'repositories/auditLogRepository'));
  const queue = require(path.join(SRC, 'repositories/approvalQueueRepository'));
  const real = {
    getAllStrict: settingsRepository.getAllStrict, set: settingsRepository.set, invalidateCache: settingsRepository.invalidateCache,
    isAdmin: auth.isAdmin, tell: adminNotice.tell, append: auditLog.append, updateActionJSON: queue.updateActionJSON,
  };
  const sheet = { ...rows };
  const request = { ...aj }; // the request's own cell: the mark is merged into it
  const told = [];
  const logged = [];
  const sets = [];
  let reads = 0;
  settingsRepository.invalidateCache = () => {};
  settingsRepository.getAllStrict = async () => {
    reads += 1;
    if (failFirstRead && reads === 1) throw new Error('read failed');
    if (failReadBack && reads > 1) throw new Error('read failed');
    return { ...sheet };
  };
  settingsRepository.set = async (k, v) => {
    sets.push(k);
    if (failOn && failOn.key === k) { if (failOn.landed) sheet[k] = v; throw new Error('quota'); }
    sheet[k] = v;
  };
  queue.updateActionJSON = async (id, patch) => {
    if (failMark) throw new Error('queue down');
    if (failNote && patch.applyTried && patch.applyTried.told) throw new Error('queue down'); // the "admins were told" note alone
    Object.assign(request, patch);
    return true;
  };
  auth.isAdmin = (id) => ['777', '888'].includes(String(id));
  adminNotice.tell = async (text, opts) => { told.push({ text, except: (opts && opts.except) || [] }); return { bound: true, sent: 1, failed: 0 }; };
  auditLog.append = async (event, details) => { logged.push({ event, details }); };
  try {
    const res = await auditUnit.applyApproved({ requestId: id, aj, requestedBy: '777', approvedBy: '888' });
    return { res, sheet, told, logged, sets, request, id };
  } finally {
    settingsRepository.getAllStrict = real.getAllStrict; settingsRepository.set = real.set; settingsRepository.invalidateCache = real.invalidateCache;
    auth.isAdmin = real.isAdmin; adminNotice.tell = real.tell; auditLog.append = real.append; queue.updateActionJSON = real.updateActionJSON;
  }
}
const TO_THANS = { action: 'set_audit_unit', warehouse: 'IDUMOTA', unit: 'thans', unit_before: 'bales', city: 'Lagos' };
const WAITING = 'The request is still waiting. Approve it again from 🛂 Approvals in a minute.';

test('applyApproved: a change is written, logged and told to the other admins; the store\'s old unit comes from the sheet, not from the request', async () => {
  const moved = await approveWith({ rows: {}, aj: TO_THANS });
  assert.deepEqual([moved.res.ok, moved.res.changed, moved.res.note], [true, true, '📐 IDUMOTA: the audit report now arrives in thans.']);
  assert.deepEqual(moved.sheet, { 'AUDIT_UNIT.IDUMOTA': 'thans' });
  assert.equal(moved.told.length, 1);
  assert.deepEqual(moved.told[0].except, ['777', '888']);
  assert.match(moved.told[0].text, /^📐 Audit report unit changed · R-REQ\d\nIDUMOTA: bales → thans\nAsked by /);
  assert.deepEqual([moved.logged[0].event, moved.logged[0].details.from, moved.logged[0].details.to, moved.logged[0].details.changed, moved.logged[0].details.keys],
    ['audit_unit_changed', 'bales', 'thans', true, ['AUDIT_UNIT.IDUMOTA']]);
  // The request remembers what the store was in before its first write, and that the admins were told.
  assert.deepEqual([moved.request.applyTried.was, moved.request.applyTried.told], ['bales', true]);
  // The same request approved again (it could not be marked approved the first time): the setting is
  // written again, the approver reads the same line, and the admins are NOT told a second time —
  // in the same process, and after a restart (a new id stands for a process that remembers nothing).
  const repeat = await approveWith({ rows: moved.sheet, aj: moved.request, requestId: moved.id });
  assert.deepEqual([repeat.res.ok, repeat.res.changed, repeat.res.note, repeat.told.length], [true, true, '📐 IDUMOTA: the audit report now arrives in thans.', 0]);
  const afterRestart = await approveWith({ rows: moved.sheet, aj: moved.request });
  assert.deepEqual([afterRestart.res.changed, afterRestart.told.length], [true, 0]);
  // The note on the request could not be written: the process still remembers, and the approval is not failed by it.
  const noNote = await approveWith({ rows: {}, failNote: true, aj: TO_THANS });
  assert.deepEqual([noNote.res.ok, noNote.told.length, noNote.request.applyTried.told], [true, 1, undefined]);
  const noNoteAgain = await approveWith({ rows: noNote.sheet, aj: noNote.request, requestId: noNote.id });
  assert.deepEqual([noNoteAgain.res.ok, noNoteAgain.told.length], [true, 0]);

  // Already in thans by its own row: written all the same, nobody is told "changed".
  const same = await approveWith({ rows: { 'AUDIT_UNIT.IDUMOTA': 'thans' }, aj: TO_THANS });
  assert.deepEqual([same.res.ok, same.res.changed, same.res.note], [true, false, '📐 IDUMOTA: the audit report was already in thans. Nothing changed.']);
  assert.equal(same.told.length, 0);
  assert.equal(same.logged[0].details.changed, false);
  // Already in the unit by its city's rule (a Kano store asked into thans).
  const byRule = await approveWith({ rows: {}, aj: { ...TO_THANS, warehouse: 'Kano office', city: 'Kano', unit_before: 'bales' } });
  assert.deepEqual([byRule.res.changed, byRule.told.length], [false, 0]);
  assert.deepEqual(byRule.sheet, { 'AUDIT_UNIT.Kano office': 'thans' });
  // No row and no city on the request: unknown counts as a change.
  const unknown = await approveWith({ rows: {}, aj: { ...TO_THANS, city: '' } });
  assert.deepEqual([unknown.res.changed, unknown.told.length], [true, 1]);
});

test('applyApproved: every refusal says what is true — nothing read, nothing marked, half of two spellings, a write that did not land', async () => {
  // The sheet cannot be read: nothing is marked, nothing is written.
  const unread = await approveWith({ rows: {}, failFirstRead: true, aj: TO_THANS });
  assert.equal(unread.res.message, `The audit report of IDUMOTA has not changed: the Settings sheet could not be read right now (read failed). ${WAITING}`);
  assert.deepEqual([unread.sets.length, unread.request.applyTried], [0, undefined]);
  // The request cannot be marked: no Settings write is attempted.
  const unmarked = await approveWith({ rows: {}, failMark: true, aj: TO_THANS });
  assert.equal(unmarked.res.message, `The audit report of IDUMOTA has not changed: the request could not be marked right now (queue down). ${WAITING}`);
  assert.deepEqual([unmarked.sets.length, unmarked.sheet], [0, {}]);
  // Two spellings typed by hand; the second write fails: the deciding row is unwritten.
  const half = await approveWith({
    rows: { 'AUDIT_UNIT.IDUMOTA': 'bales', 'audit_unit.idumota': 'bales' },
    failOn: { key: 'audit_unit.idumota' }, aj: TO_THANS,
  });
  assert.equal(half.res.ok, false);
  assert.equal(half.res.message, `The audit report of IDUMOTA has not changed: the Settings sheet could not be written right now (quota). ${WAITING}`);
  assert.deepEqual(half.sheet, { 'AUDIT_UNIT.IDUMOTA': 'thans', 'audit_unit.idumota': 'bales' });
  assert.equal(auditUnit.overrideIn(half.sheet, 'IDUMOTA').unit, 'bales', 'the unit in force did not move');
  assert.deepEqual([half.told.length, half.logged.length], [0, 0]);
  // A junk spelling AFTER the deciding one: the store HAS moved when the junk row's write fails, and the read-back says so.
  const junk = await approveWith({
    rows: { 'AUDIT_UNIT.IDUMOTA': 'bales', 'audit_unit.idumota': 'zz' },
    failOn: { key: 'audit_unit.idumota' }, aj: TO_THANS,
  });
  assert.deepEqual([junk.res.ok, junk.res.changed, junk.told.length], [true, true, 1]);
  assert.deepEqual(junk.logged[0].details.keys, ['AUDIT_UNIT.IDUMOTA', 'audit_unit.idumota'], 'the keys of the attempt are on the audit line');
});

test('applyApproved: an answer lost on the way back — landed is a change; already there is not; unknown says so and the next Approve still announces it', async () => {
  // The write landed but its answer was an error: read back, it is a change.
  const landed = await approveWith({ rows: {}, failOn: { key: 'AUDIT_UNIT.IDUMOTA', landed: true }, aj: TO_THANS });
  assert.deepEqual([landed.res.ok, landed.res.changed, landed.res.note], [true, true, '📐 IDUMOTA: the audit report now arrives in thans.']);
  assert.equal(landed.told.length, 1);
  // The store was already in thans and the answer was lost: no change, nobody is told.
  const already = await approveWith({ rows: { 'AUDIT_UNIT.IDUMOTA': 'thans' }, failOn: { key: 'AUDIT_UNIT.IDUMOTA', landed: true }, aj: TO_THANS });
  assert.deepEqual([already.res.ok, already.res.changed, already.told.length], [true, false, 0]);
  assert.deepEqual([already.logged[0].details.changed, already.logged[0].details.keys], [false, ['AUDIT_UNIT.IDUMOTA']]);

  // The write landed, the answer was lost AND the sheet cannot be read back: the outcome is not known.
  const blind = await approveWith({ rows: {}, failOn: { key: 'AUDIT_UNIT.IDUMOTA', landed: true }, failReadBack: true, aj: TO_THANS });
  assert.equal(blind.res.ok, false);
  assert.equal(blind.res.message, 'It is not known whether the audit report of IDUMOTA changed: the Settings sheet could not be written or read back right now (quota). '
    + `${WAITING} Approving again changes nothing twice.`);
  assert.ok(!/has not changed/.test(blind.res.message), 'it does not claim that nothing changed');
  assert.deepEqual(blind.sheet, { 'AUDIT_UNIT.IDUMOTA': 'thans' }, 'the store did move');
  assert.equal(blind.told.length, 0);
  // The request remembered that the store was in bales. The next Approve finds thans on the sheet
  // and still tells every admin the store moved.
  const again = await approveWith({ rows: blind.sheet, aj: blind.request });
  assert.deepEqual([again.res.ok, again.res.changed, again.res.note], [true, true, '📐 IDUMOTA: the audit report now arrives in thans.']);
  assert.equal(again.told.length, 1, 'the change is announced, once');
  assert.deepEqual([again.logged[0].details.from, again.logged[0].details.changed], ['bales', true]);
});

test('rejectable: a request whose earlier Approve already moved the store is closed by Approve, not rejected', async () => {
  const real = { getAllStrict: settingsRepository.getAllStrict, invalidateCache: settingsRepository.invalidateCache };
  settingsRepository.invalidateCache = () => {};
  let sheet = {};
  let downNow = false;
  settingsRepository.getAllStrict = async () => { if (downNow) throw new Error('Sheets down'); return { ...sheet }; };
  try {
    // No Approve ever tried to write: rejected as any other request, whatever the sheet says.
    sheet = { 'AUDIT_UNIT.IDUMOTA': 'thans' };
    assert.deepEqual(await auditUnit.rejectable({ aj: TO_THANS }), { ok: true });
    const tried = { ...TO_THANS, applyTried: { was: 'bales', at: '2026-12-05T10:00:00.000Z' } };
    // An Approve tried, and the store is NOT in the new unit: nothing landed, it may be rejected.
    sheet = {};
    assert.deepEqual(await auditUnit.rejectable({ aj: tried }), { ok: true });
    sheet = { 'AUDIT_UNIT.IDUMOTA': 'bales' };
    assert.deepEqual(await auditUnit.rejectable({ aj: tried }), { ok: true });
    // An Approve tried, and the store IS in the new unit: the write landed.
    sheet = { 'AUDIT_UNIT.IDUMOTA': 'thans' };
    const moved = await auditUnit.rejectable({ aj: tried });
    assert.equal(moved.ok, false);
    assert.match(moved.message, /^this request has already moved the audit report of IDUMOTA to thans: an earlier Approve wrote the setting but could not finish\. Nothing was rejected\. Approve it from 🛂 Approvals to close it/);
    // The sheet cannot be read: not rejected on a guess.
    downNow = true;
    const blind = await auditUnit.rejectable({ aj: tried });
    assert.equal(blind.ok, false);
    assert.match(blind.message, /cannot be read right now to see whether it did\. Nothing was rejected\. Try again in a minute\./);
    downNow = false;
    // The store was already in that unit before the request first tried: nothing was moved by it.
    assert.deepEqual(await auditUnit.rejectable({ aj: { ...TO_THANS, applyTried: { was: 'thans', at: 'x' } } }), { ok: true });
  } finally { Object.assign(settingsRepository, real); }
});
