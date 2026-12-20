'use strict';

/**
 * WH-R1 — services/warehouseRegistry: the one reader and writer of the
 * removed-warehouse mark (Settings WAREHOUSES_REMOVED). Names are compared
 * by key(); every async read takes a mode; the write is one lock, a fresh
 * read, the write, and a fresh read that must show it.
 */

const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const { installFakeSheets, SRC } = require('../../helpers/controllerHarness');
const { createFakeSheets } = require('../../helpers/fakeSheets');

const fake = createFakeSheets({});
let failReads = 0;        // fail the next N Settings data reads
let setThrows = null;     // 'landed' | 'lost' | null
let settingsWrites = 0;
const realRead = fake.readRange.bind(fake);
fake.readRange = async (name, range) => {
  await new Promise((r) => setImmediate(r));
  if (name === 'Settings' && range !== 'A1:C1' && failReads > 0) { failReads -= 1; throw new Error('read refused (test)'); }
  return realRead(name, range);
};
const realUpdate = fake.updateRange.bind(fake);
const realAppend = fake.appendRows.bind(fake);
fake.updateRange = async (name, range, values) => {
  if (name === 'Settings' && range !== 'A1:C1') {
    settingsWrites += 1;
    if (setThrows === 'lost') throw new Error('write refused (test)');
    await realUpdate(name, range, values);
    if (setThrows === 'landed') throw new Error('answer lost (test)');
    return;
  }
  return realUpdate(name, range, values);
};
fake.appendRows = async (name, rows) => {
  if (name === 'Settings') {
    settingsWrites += 1;
    if (setThrows === 'lost') throw new Error('write refused (test)');
    await realAppend(name, rows);
    if (setThrows === 'landed') throw new Error('answer lost (test)');
    return;
  }
  return realAppend(name, rows);
};
installFakeSheets(fake);

const settingsRepository = require(path.join(SRC, 'repositories/settingsRepository'));
const reg = require(path.join(SRC, 'services/warehouseRegistry'));

function seed(value) {
  const rows = [['key', 'value', 'updated_at'], ['WAREHOUSE_LIST', 'Store One,Chinos', '']];
  if (value !== undefined) rows.push(['WAREHOUSES_REMOVED', value, '']);
  fake._store.set('Settings', rows);
  failReads = 0; setThrows = null; settingsWrites = 0;
  settingsRepository.invalidateCache();
  reg._force(null);
}
const cell = () => {
  const r = (fake._store.get('Settings') || []).filter((x) => x[0] === 'WAREHOUSES_REMOVED').pop();
  return r ? String(r[1]).replace(/^'/, '') : undefined;
};

test('key folds case, spaces, no-break space, invisible characters and NFC; a hyphen is not a space', () => {
  assert.equal(reg.key('  Kano   Office '), 'kano office');
  assert.equal(reg.key('Kano\u00a0office'), 'kano office');
  assert.equal(reg.key('Ka\u200bno office'), 'kano office');
  assert.equal(reg.key('Cafe\u0301'), reg.key('Caf\u00e9'));
  assert.notEqual(reg.key('Kano-office'), reg.key('Kano office'));
  assert.equal(reg.key(null), '');
});

test('parseCell reads , ; and new lines, a Number cell, and keeps the first spelling of a key', () => {
  assert.deepEqual(reg.parseCell('Chinos; LAGOS\nchinos ,Store  One').map((e) => e.name), ['Chinos', 'LAGOS', 'Store One']);
  assert.deepEqual(reg.parseCell(2001), [{ name: '2001', key: '2001' }]);
  assert.deepEqual(reg.parseCell(''), []);
  // WH-R1 — a whole cell of 0 / off / none (any case; the number 0) is empty: the house habit for "off".
  for (const off of ['0', 0, ' OFF ', 'Off', 'none', 'NONE']) assert.deepEqual(reg.parseCell(off), [], String(off));
  assert.deepEqual(reg.parseCell(7).map((e) => e.name), ['7']);
  assert.deepEqual(reg.parseCell('Depot 0').map((e) => e.name), ['Depot 0']);
  assert.deepEqual(reg.parseCell('Chinos, off').map((e) => e.name), ['Chinos'], 'an off word inside a list names nothing');
  for (const cell of ['off,', 'none;', '0, Chinos, OFF']) assert.deepEqual(reg.parseCell(cell).map((e) => e.name), cell.includes('Chinos') ? ['Chinos'] : [], cell);
  assert.equal(reg.formatCell(reg.parseCell('A;B')), 'A,B');
});

test('a read without a mode throws a TypeError', async () => {
  seed('Chinos');
  await assert.rejects(() => reg.removedSet(), TypeError);
  await assert.rejects(() => reg.entries(), TypeError);
  await assert.rejects(() => reg.removedSet('cached'), TypeError);
});

test('lenient: a failed Settings read = nothing removed; strict and fresh reject', async () => {
  seed('Chinos');
  failReads = 1;
  assert.equal((await reg.removedSet('lenient')).size, 0);
  settingsRepository.invalidateCache(); failReads = 1;
  await assert.rejects(() => reg.removedSet('strict'), /read refused/);
  failReads = 1;
  await assert.rejects(() => reg.removedSet('fresh'), /read refused/);
  failReads = 0;
  assert.deepEqual([...await reg.removedSet('strict')], ['chinos']);
});

test('fresh does not serve the cache: a hand edit is seen at once', async () => {
  seed('Chinos');
  assert.deepEqual([...await reg.removedSet('strict')], ['chinos']);
  fake._store.get('Settings')[2][1] = 'Chinos,Lagos';
  assert.deepEqual([...await reg.removedSet('strict')], ['chinos'], 'strict may use the 30 s cache');
  assert.deepEqual([...await reg.removedSet('fresh')].sort(), ['chinos', 'lagos']);
});

test('isIn / pickableIn / firstIn / markIn / splitIn keep the order and compare by key', () => {
  const set = new Set(['chinos']);
  const list = ['Store One', 'CHINOS ', 'Lagos'];
  assert.equal(reg.isIn(set, ' chinos'), true);
  assert.equal(reg.isIn(set, ''), false);
  assert.equal(reg.isIn(null, 'Chinos'), false);
  assert.deepEqual(reg.pickableIn(set, list), ['Store One', 'Lagos']);
  assert.equal(reg.firstIn(set, list), 'CHINOS ');
  assert.equal(reg.firstIn(set, ['Lagos']), null);
  assert.equal(reg.markIn(set, 'Chinos'), ' · removed');
  assert.equal(reg.markIn(set, 'Lagos'), '');
  assert.deepEqual(reg.splitIn(set, list), { live: ['Store One', 'Lagos'], removed: ['CHINOS '] });
});

test('nameProblem: comma, semicolon, line break, 007, 1e3 refused; 2001 and Kano office accepted', () => {
  for (const n of ['A,B', 'A;B', 'A\nB', '007', '1e3', '0x10', '', '   ']) assert.ok(reg.nameProblem(n), n);
  for (const n of ['2001', 'Kano office', 'Store_One *']) assert.equal(reg.nameProblem(n), null, n);
  for (const n of ['0', 'off', ' OFF ', 'None']) assert.match(reg.nameProblem(n), /reads as "off" on the Settings sheet, so the bot cannot record it as removed\. Rename it on the sheet first\.$/, n);
  for (const n of ['7', 'Depot 0', 'Office None']) assert.equal(reg.nameProblem(n), null, n);
});

test('arrivedText names the store, escaped only on request', () => {
  assert.match(reg.arrivedText('Store_One'), /^🔒 Store_One was removed\. Goods cannot be received there\./);
  assert.match(reg.arrivedText('Store_One', { md: true }), /^🔒 Store\\_One was removed/);
});

test('markRemoved appends the row on a missing key; a second call writes nothing', async () => {
  seed(undefined);
  assert.deepEqual(await reg.markRemoved(' Chinos '), { ok: true, changed: true });
  assert.equal(cell(), 'Chinos');
  const before = settingsWrites;
  assert.deepEqual(await reg.markRemoved('CHINOS'), { ok: true, changed: false });
  assert.equal(settingsWrites, before);
  assert.deepEqual(await reg.markRemoved('Lagos'), { ok: true, changed: true });
  assert.equal(cell(), 'Chinos,Lagos');
});

test('markRemoved refuses a name it could not record, and writes nothing', async () => {
  seed('');
  const r = await reg.markRemoved('A,B');
  assert.equal(r.ok, false);
  assert.match(r.message, /^Nothing was changed: .*comma/);
  assert.equal(settingsWrites, 0);
});

test('markRemoved: a failed read writes nothing; a write that landed is ok; a write that did not land is not', async () => {
  seed('');
  failReads = 1;
  let r = await reg.markRemoved('Chinos');
  assert.equal(r.ok, false);
  assert.match(r.message, /Settings sheet could not be read/);
  assert.equal(settingsWrites, 0);

  seed('');
  setThrows = 'landed';
  r = await reg.markRemoved('Chinos');
  assert.deepEqual(r, { ok: true, changed: true });
  assert.equal(cell(), 'Chinos');

  seed('');
  setThrows = 'lost';
  r = await reg.markRemoved('Chinos');
  assert.equal(r.ok, false);
  assert.match(r.message, /did not take the change \(write refused/);
  assert.equal(cell(), '');
});

test('markRemoved: the read after the write fails → "not known", never ok', async () => {
  seed('');
  const realGet = settingsRepository.getAllFresh;
  let n = 0;
  settingsRepository.getAllFresh = async () => { n += 1; if (n === 2) throw new Error('second read refused'); return realGet(); };
  try {
    const r = await reg.markRemoved('Chinos');
    assert.equal(r.ok, false);
    assert.equal(r.unclear, true);
    assert.match(r.message, /^It is not known whether Chinos was marked removed .* Do not reject\./);
  } finally { settingsRepository.getAllFresh = realGet; }
});

test('two concurrent markRemoved keep both names', async () => {
  seed('Store One');
  const [a, b] = await Promise.all([reg.markRemoved('Chinos'), reg.markRemoved('Lagos')]);
  assert.equal(a.ok && b.ok, true);
  assert.deepEqual(reg.parseCell(cell()).map((e) => e.key).sort(), ['chinos', 'lagos', 'store one']);
});

test('unmark removes the key whatever its spelling; absent → changed:false, no write', async () => {
  seed('Store One,CHINOS,Lagos');
  assert.deepEqual(await reg.unmark('chinos '), { ok: true, changed: true });
  assert.equal(cell(), 'Store One,Lagos');
  const before = settingsWrites;
  assert.deepEqual(await reg.unmark('Chinos'), { ok: true, changed: false });
  assert.equal(settingsWrites, before);
});

test('_force(set) answers every mode with no read; _force(null) restores', async () => {
  seed('Lagos');
  reg._force(new Set(['CHINOS']));
  failReads = 5;
  for (const m of ['lenient', 'strict', 'fresh']) assert.deepEqual([...await reg.removedSet(m)], ['chinos']);
  await assert.rejects(() => reg.removedSet(), TypeError);
  assert.deepEqual(await reg.pickable(['Chinos', 'Lagos']), ['Lagos']);
  reg._force(null);
  failReads = 0;
  settingsRepository.invalidateCache();
  assert.deepEqual([...await reg.removedSet('strict')], ['lagos']);
});
