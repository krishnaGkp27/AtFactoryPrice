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
