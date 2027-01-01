'use strict';

/**
 * TAG-1 — sessionStore.peek: looking at a person's session ends nothing. get() ends one that ran
 * out and tells the janitor, which takes that flow's card down at once; a screen that only wants to
 * know whether a step of ITS OWN is open must not do that at every tap.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const store = require(path.join(__dirname, '../../../src/utils/sessionStore'));

test('peek answers the live session, and one that ran out only when it is asked for; the janitor hears nothing', () => {
  const told = [];
  store.onExpiredByRead((snap) => told.push([snap.userId, snap.flowMessageId]));
  try {
    assert.equal(store.peek('pk-1'), null);
    store.set('pk-1', { type: 'a_flow', step: 's1', flowMessageId: 7 });
    assert.equal(store.peek('pk-1').step, 's1');
    assert.equal(store.peek('pk-1', { ranOut: true }).step, 's1');
    store.set('pk-1', { type: 'a_flow', step: 's1', flowMessageId: 7, ttlMs: 1 });
    const until = Date.now() + 5; while (Date.now() < until) { /* let it expire */ }
    assert.equal(store.peek('pk-1'), null);
    assert.equal(store.peek('pk-1', { ranOut: true }).flowMessageId, 7);
    assert.deepEqual(told, [], 'nothing was ended by looking');
    assert.equal(store.get('pk-1'), null);
    assert.deepEqual(told, [['pk-1', 7]], 'get() ends it, as ever');
    assert.equal(store.peek('pk-1', { ranOut: true }), null);
  } finally { store.onExpiredByRead(null); }
});
