'use strict';

/**
 * EDB-4 — baleSwitch.heldWords: which kind of waiting request holds a bale
 * number in a map from frozenNumbers, in the words of the freeze. The map
 * itself stays `{<number>: <ref>}` (its kinds ride a property that is not
 * enumerable), so a copy or an older map answers the switch's words.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const baleSwitch = require('../../../src/services/baleSwitch');
const approvalQueueRepository = require('../../../src/repositories/approvalQueueRepository');

const SWITCH = { what: 'a bale switch', short: 'the switch' };
const MOVE = { what: 'a sale correction', short: 'the correction' };

const req = (id, action, a, b, warehouse = 'Kano office') => ({
  requestId: id, status: 'pending', actionJSON: { action, warehouse, a: { packageNo: a }, b: { packageNo: b } },
});

async function held(pending, store = 'Kano office') {
  const orig = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => pending;
  try { return await baleSwitch.frozenNumbers(store); } finally { approvalQueueRepository.getAllPending = orig; }
}

test('frozenNumbers keeps its plain map; heldWords names the kind that holds each number', async () => {
  const map = await held([
    req('4f72aaaa-0000-4000-8000-000000000001', 'move_bale_sales', '6147', '6148'),
    req('9c11aaaa-0000-4000-8000-000000000002', 'switch_bales', '6200', '06201'),
  ]);
  assert.deepEqual(map, { 6147: 'R-4F72', 6148: 'R-4F72', 6200: 'R-9C11', 6201: 'R-9C11' });
  assert.deepEqual(Object.keys(map), ['6147', '6148', '6200', '6201'], 'the kinds are not a key of the map');
  assert.deepEqual(baleSwitch.heldWords(map, '6148'), MOVE);
  assert.deepEqual(baleSwitch.heldWords(map, '06147'), MOVE, 'numbers are compared the PL-3 way');
  assert.deepEqual(baleSwitch.heldWords(map, '6201'), SWITCH);
  assert.equal(baleSwitch.heldRef(map, '6148'), 'R-4F72');
});

test('a map without its kinds (a copy, an older map) answers the switch\'s words', async () => {
  const map = await held([req('4f72aaaa-0000-4000-8000-000000000001', 'move_bale_sales', '6147', '6148')]);
  assert.deepEqual(baleSwitch.heldWords({ ...map }, '6148'), SWITCH);
  assert.deepEqual(baleSwitch.heldWords({ 6148: 'R-4F72' }, '6148'), SWITCH);
  assert.deepEqual(baleSwitch.heldWords(null, '6148'), SWITCH);
  assert.deepEqual(baleSwitch.heldWords(undefined, '6148'), SWITCH);
});

test('another store\'s request holds nothing here; a failed read holds nothing and has no kinds', async () => {
  const map = await held([req('4f72aaaa-0000-4000-8000-000000000001', 'move_bale_sales', '6147', '6148', 'Lagos')]);
  assert.deepEqual(map, {});
  const orig = approvalQueueRepository.getAllPending;
  approvalQueueRepository.getAllPending = async () => { throw new Error('quota'); };
  try {
    const none = await baleSwitch.frozenNumbers('Kano office');
    assert.deepEqual(none, {});
    assert.deepEqual(baleSwitch.heldWords(none, '6148'), SWITCH);
  } finally { approvalQueueRepository.getAllPending = orig; }
});
