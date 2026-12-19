'use strict';

/**
 * TRF-26 review of step 1 — the words of a receive mismatch on the admins'
 * warning: a legacy row reads exactly as before; a row of complete bales
 * and loose thans counts in B + t and names the goods whose rows no longer
 * carry their number. Made-up numbers; no I/O.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { _internals } = require('../../../src/flows/transferFlow');
const { check } = require('../../helpers/telegramMarkdown');

test('a legacy mismatch reads as before', () => {
  assert.equal(_internals.mismatchWords({ expectedRows: 3, flippedRows: 2, expectedBales: 3, flippedBales: 2 }),
    'expected 3 bale(s), records matched 2');
});

test('a units mismatch counts B + t and names the goods whose number changed on the road', () => {
  const aj = { units: ['8802', 't#0'], dispatched: [{ design: '9031-C', shade: '3', shadeName: 'Gray', thans: 3 }] };
  const m = { expectedBales: 1, flippedBales: 0, expected: { bales: 1, thans: 3 }, flipped: { bales: 0, thans: 3 },
    stale: [{ unit: '8802', uid: 'U-1' }, { unit: '8802', uid: 'U-2' }, { unit: 't#0', uid: 'U-3' }] };
  const w = _internals.mismatchWords(m, aj);
  assert.equal(w, 'expected 1B + 3t, records matched 3t; number changed on the road: 8802 + 🧵 Gray · 3 loose');
  assert.doesNotMatch(w, /t#\d/);
  check(`⚠️ *TR-1 receive mismatch* — ${w}. Check the AuditLog.`);
});
