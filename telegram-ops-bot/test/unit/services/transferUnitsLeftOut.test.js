'use strict';

/**
 * TRF-26 (review of the whole feature, A2) — what was left out of a load, in
 * words that are true for its reason and for the moment they are read:
 *   `review`  — the package waits for an admin (nothing has moved);
 *   `done`    — stock moved (an admin's own dispatch, or the approval):
 *               the transfer can no longer be sent back;
 *   `refused` — nothing was recorded at all.
 * Made-up numbers only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const U = require('../../../src/services/transferUnits');

const AGAIN = { n: '8803', th: '4', why: 'bale complete again' };

test('a loose than "bale complete again" keeps the instruction of spec 5c while the package waits', () => {
  assert.deepEqual(U.replayNotes([AGAIN, { ...AGAIN, th: '5' }], { moment: 'review' }),
    ['🚫 not recorded: 8803 · 2t (bale complete again). Take them off the truck, or send the transfer back and pick 8803 as a complete bale.']);
  // The default moment is the review: the existing callers keep their words.
  assert.deepEqual(U.replayNotes([AGAIN]), U.replayNotes([AGAIN], { moment: 'review' }));
});

test('after stock moved nobody is told to send the transfer back', () => {
  const [line] = U.replayNotes([AGAIN], { moment: 'done' });
  assert.doesNotMatch(line, /send the transfer back/);
  assert.equal(line, '🚫 not recorded: 8803 · 1t (bale complete again). Take them off the truck; to send them, raise a new transfer and pick 8803 as a complete bale.');
});

test('gone / taken / moved / shared id: not recorded, off the truck — never "pick it as a complete bale"', () => {
  for (const moment of ['review', 'done']) {
    for (const why of ['gone', 'taken', 'moved', 'shared id']) {
      const out = U.replayNotes([{ n: '8810', th: '1', why }, { n: '8810', th: '2', why }], { moment });
      assert.deepEqual(out, [`🚫 not recorded: 8810 · 2t (${why}). They are not on this transfer: take them off the truck.`], `${why} / ${moment}`);
    }
  }
});

test('"twice" prints nothing: the than is recorded once', () => {
  assert.deepEqual(U.replayNotes([{ n: '8803', th: '2', why: 'twice' }], { moment: 'done' }), []);
  assert.deepEqual(U.leftOutBales([{ n: '8801', why: 'twice' }]), []);
});

test('a refused dispatch only says what was not recorded and why (the refusal says what to do)', () => {
  assert.deepEqual(U.replayNotes([{ n: '8810', th: '1', why: 'gone' }], { moment: 'refused' }), ['🚫 not recorded: 8810 · 1t (gone).']);
  assert.deepEqual(U.leftOutBales([{ n: '8802', why: 'gone' }], { moment: 'refused' }), ['🚫 not recorded: 8802 (gone).']);
});

test('a complete bale left out: not recorded, why, off the truck or a new transfer (as loose thans when it is no longer complete)', () => {
  assert.deepEqual(U.leftOutBales([{ n: '8802', why: 'no longer complete' }]),
    ['🚫 not recorded: 8802 (no longer complete). It is not on this transfer: take it off the truck, or send its thans in a new transfer as loose thans.']);
  assert.deepEqual(U.leftOutBales([{ n: '8802', why: 'gone' }, { n: '8807', why: 'gone' }, { n: '8807', why: 'gone' }]),
    // Final check — a bale that is gone has nothing left in the store's stock: nothing to send again.
    ['🚫 not recorded: 8802, 8807 (gone). They are not on this transfer and no longer in the store\'s stock: take them off the truck.']);
  for (const why of ['taken', 'shared id', 'not this shade']) {
    assert.deepEqual(U.leftOutBales([{ n: '8805', why }], { moment: 'done' }),
      [`🚫 not recorded: 8805 (${why}). It is not on this transfer: take it off the truck, or send it again in a new transfer.`]);
  }
  // Loose thans are not complete bales: they are worded by replayNotes alone.
  assert.deepEqual(U.leftOutBales([{ n: '8803', th: '1', why: 'gone' }]), []);
  // `cap` names the numbers the caller can print (fitBalesAt).
  assert.deepEqual(U.leftOutBales([{ n: '8802', why: 'gone' }, { n: '8807', why: 'gone' }], { list: (ns) => `${ns[0]} +${ns.length - 1}` }),
    ['🚫 not recorded: 8802 +1 (gone). They are not on this transfer and no longer in the store\'s stock: take them off the truck.']);
});

test('the difference line says "logged" while a package waits, "sent" once stock moved', () => {
  const aj = {
    differs: true, lines: [{ design: '9031-C', shade: '3', qty: 2, thans: 9 }],
    pendingDispatch: { dispatched: [{ design: '9031-C', shade: '3', requested: 2, sent: 1, reqThans: 9, thans: 8, baleThans: 5 }] },
  };
  assert.equal(U.loadDiffLine(aj, { verb: 'logged' }), '⚠️ The load differs from the order: logged 1B + 8t of 2B + 9t ordered');
  assert.equal(U.loadDiffLine(aj), '⚠️ The load differs from the order: sent 1B + 8t of 2B + 9t ordered');
});
