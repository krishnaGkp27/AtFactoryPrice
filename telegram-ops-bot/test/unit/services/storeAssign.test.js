'use strict';

/**
 * WH-R1 — services/storeAssign.saveUserStores: the check and the ONE Users
 * write of 👥 Manage Users → 💾 Save, together under the removal's assign
 * lock. The registry and the Users write are stood in for; made-up names.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const reg = require('../../../src/services/warehouseRegistry');
const usersRepository = require('../../../src/repositories/usersRepository');
const { saveUserStores } = require('../../../src/services/storeAssign');

const realRemovedSet = reg.removedSet;
const realUpdate = usersRepository.updateWarehouses;
let writes;
let modes;
let strictFails;
function arm(removed = [], { found = true } = {}) {
  writes = []; modes = []; strictFails = false;
  const set = new Set(removed.map((n) => reg.key(n)));
  reg.removedSet = async (mode) => {
    modes.push(mode);
    if (mode === 'strict' && strictFails) throw new Error('quota (test)');
    return set;
  };
  usersRepository.updateWarehouses = async (id, list) => { writes.push({ id, list: [...list] }); return found; };
}
test.after(() => { reg.removedSet = realRemovedSet; usersRepository.updateWarehouses = realUpdate; });

test('nothing removed and nothing added: one lenient read, no strict read, the list written as given', async () => {
  arm([]);
  const res = await saveUserStores('5001', ['Testhouse'], { heldAtStart: ['Testhouse', 'Shedwell'] });
  assert.deepEqual(res, { ok: true, found: true });
  assert.deepEqual(writes, [{ id: '5001', list: ['Testhouse'] }]);
  assert.deepEqual(modes, ['lenient']);
});

test('a store added is checked on a strict read; live = written', async () => {
  arm([]);
  const res = await saveUserStores('5001', ['Testhouse', 'Northyard'], { heldAtStart: ['Testhouse'] });
  assert.deepEqual(res, { ok: true, found: true });
  assert.deepEqual(modes, ['strict'], 'an added store needs no lenient read first');
  assert.deepEqual(writes, [{ id: '5001', list: ['Testhouse', 'Northyard'] }]);
});

test('a store added that was removed: refused by name, nothing written', async () => {
  arm(['shedwell']);
  const res = await saveUserStores('5001', ['Testhouse', 'Shedwell'], { heldAtStart: ['Testhouse'] });
  assert.deepEqual(res, { ok: false, why: 'removed', name: 'Shedwell' });
  assert.deepEqual(writes, []);
});

test('a removed store the person already held is kept beside a live one', async () => {
  arm(['Shedwell']);
  const res = await saveUserStores('5001', ['Testhouse', 'Shedwell'], { heldAtStart: ['Testhouse', 'Shedwell'] });
  assert.deepEqual(res, { ok: true, found: true });
  assert.deepEqual(writes, [{ id: '5001', list: ['Testhouse', 'Shedwell'] }]);
  assert.deepEqual(modes, ['lenient'], 'not every store is removed: no strict read');
});

test('a list that holds removed stores only is refused; an empty list is saved', async () => {
  arm(['Shedwell', 'Oldyard']);
  assert.deepEqual(await saveUserStores('5001', ['Shedwell', 'Oldyard'], { heldAtStart: ['Shedwell', 'Oldyard', 'Testhouse'] }), { ok: false, why: 'all_removed' });
  assert.deepEqual(modes, ['lenient', 'strict'], 'the lenient hint is confirmed on a strict read');
  assert.deepEqual(writes, []);
  assert.deepEqual(await saveUserStores('5001', [], { heldAtStart: ['Shedwell'] }), { ok: true, found: true });
  assert.deepEqual(writes, [{ id: '5001', list: [] }]);
});

test('a strict read that fails writes nothing: with a store added, and with only removed stores left', async () => {
  arm(['Shedwell']);
  strictFails = true;
  assert.deepEqual(await saveUserStores('5001', ['Testhouse', 'Northyard'], { heldAtStart: ['Testhouse'] }), { ok: false, why: 'unreadable' });
  assert.deepEqual(await saveUserStores('5001', ['Shedwell'], { heldAtStart: ['Shedwell', 'Testhouse'] }), { ok: false, why: 'unreadable' });
  assert.deepEqual(writes, []);
  // Nothing added and a live store kept: the strict read is not asked for, so its failure changes nothing.
  assert.deepEqual(await saveUserStores('5001', ['Testhouse'], { heldAtStart: ['Testhouse', 'Shedwell'] }), { ok: true, found: true });
});

test('a person who is not on the Users sheet: written nothing, found false', async () => {
  arm([], { found: false });
  assert.deepEqual(await saveUserStores('9999', ['Testhouse'], { heldAtStart: [] }), { ok: true, found: false });
});

test('the check and the write wait for the assign lock, and the write happens while it is held', async () => {
  arm([]);
  let release;
  const held = reg.withAssignLock(() => new Promise((r) => { release = r; }));
  const saving = saveUserStores('5001', ['Testhouse', 'Northyard'], { heldAtStart: ['Testhouse'] });
  for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepEqual(modes, [], 'not even the check has run');
  assert.deepEqual(writes, []);
  release();
  await held;
  // While the save holds the lock, another taker waits until the write is done.
  let order = [];
  usersRepository.updateWarehouses = async (id, list) => { order.push('write'); writes.push({ id, list: [...list] }); return true; };
  const next = reg.withAssignLock(async () => { order.push('next'); });
  await saving;
  await next;
  assert.deepEqual(order, ['write', 'next']);
  assert.equal(writes.length, 1);
});

test('the list is copied: a change to the caller\'s array after the call is not written', async () => {
  arm([]);
  const list = ['Testhouse'];
  let release;
  const held = reg.withAssignLock(() => new Promise((r) => { release = r; }));
  const saving = saveUserStores('5001', list, { heldAtStart: ['Testhouse'] });
  list.push('Northyard');
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  release();
  await held;
  await saving;
  assert.deepEqual(writes, [{ id: '5001', list: ['Testhouse'] }]);
});
