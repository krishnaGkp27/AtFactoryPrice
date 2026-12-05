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
  // Two spellings of one store: the later row that says a unit decides.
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
    assert.deepEqual(await auditUnit.write('Kano  office ', 'Thans'), { keys: ['AUDIT_UNIT.Kano office'], unit: 'thans' });
    settingsRepository.getAllStrict = async () => ({ 'audit_unit.idumota': 'thans', 'AUDIT_UNIT.IDUMOTA': 'bales', 'AUDIT_UNIT.Lagos': 'thans' });
    assert.deepEqual(await auditUnit.write('IDUMOTA', 'bales'), { keys: ['audit_unit.idumota', 'AUDIT_UNIT.IDUMOTA'], unit: 'bales' });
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
