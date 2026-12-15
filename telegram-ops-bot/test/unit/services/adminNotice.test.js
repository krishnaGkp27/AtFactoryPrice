'use strict';

/**
 * adminNotice — one line to every admin from a place that holds no bot (an
 * approved-action executor), and one to named people. Bound once at boot;
 * unbound it only logs; a chat that cannot be reached never fails the work
 * it reports.
 */

process.env.ADMIN_IDS = '777,888';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', '..', 'src');
const adminNotice = require(path.join(SRC, 'services/adminNotice'));
const auth = require(path.join(SRC, 'middlewares/auth'));

test('unbound: nobody is messaged and nothing throws', async () => {
  adminNotice.bind(null);
  assert.deepEqual(await adminNotice.tell('hello'), { bound: false, sent: 0, failed: 0 });
  assert.deepEqual(await adminNotice.tellPeople(['4242'], 'hello'), { bound: false, sent: 0, failed: 0 });
});

test('bound: every admin the bot knows, except the ones named; a failed chat is counted, not thrown', async () => {
  const saved = auth._internals.snapshotAdmins;
  auth._internals.snapshotAdmins = () => ['999', '777'];
  const sent = [];
  adminNotice.bind({
    async sendMessage(id, text) {
      if (String(id) === '999') throw new Error('bot was blocked by the user');
      sent.push([String(id), text]);
    },
  });
  try {
    assert.deepEqual(adminNotice.adminIds().sort(), ['777', '888', '999']);
    assert.deepEqual(await adminNotice.tell('📐 changed'), { bound: true, sent: 2, failed: 1 });
    assert.deepEqual(sent, [['777', '📐 changed'], ['888', '📐 changed']]);
    sent.length = 0;
    assert.deepEqual(await adminNotice.tell('again', { except: [777, '999'] }), { bound: true, sent: 1, failed: 0 });
    assert.deepEqual(sent, [['888', 'again']]);
    // `only`: those of the admins alone; an id that is not an admin is never messaged.
    sent.length = 0;
    assert.deepEqual(await adminNotice.tell('for one', { only: ['888', '4242'] }), { bound: true, sent: 1, failed: 0 });
    assert.deepEqual(sent, [['888', 'for one']]);
    assert.deepEqual(await adminNotice.tell('for nobody', { only: ['4242'] }), { bound: true, sent: 0, failed: 0 });
    // An empty `only` list is nobody (never "everyone"), and `except` still holds beside `only`.
    assert.deepEqual(await adminNotice.tell('for nobody', { only: [] }), { bound: true, sent: 0, failed: 0 });
    assert.deepEqual(await adminNotice.tell('for nobody', { only: ['888'], except: ['888'] }), { bound: true, sent: 0, failed: 0 });
    assert.deepEqual(sent, [['888', 'for one']]);
  } finally {
    auth._internals.snapshotAdmins = saved;
    adminNotice.bind(null);
  }
});

test('tellPeople: exactly the people named, each once; nobody for an empty list; a failed chat is counted', async () => {
  const sent = [];
  adminNotice.bind({
    async sendMessage(id, text) {
      if (String(id) === '5') throw new Error('chat not found');
      sent.push([String(id), text]);
    },
  });
  try {
    assert.deepEqual(await adminNotice.tellPeople(['4242', 4242, ' 31 ', '', null, '5'], 'for the store'), { bound: true, sent: 2, failed: 1 });
    assert.deepEqual(sent, [['4242', 'for the store'], ['31', 'for the store']]);
    assert.deepEqual(await adminNotice.tellPeople([], 'x'), { bound: true, sent: 0, failed: 0 });
    assert.deepEqual(await adminNotice.tellPeople(null, 'x'), { bound: true, sent: 0, failed: 0 });
  } finally {
    adminNotice.bind(null);
  }
});
