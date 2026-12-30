'use strict';

/**
 * APX-2 — duplicate approval detection.
 *
 * The dangerous failure here is a FALSE POSITIVE: flagging two genuinely
 * different sales as duplicates invites the admin to reject a real order.
 * Most of these tests exist to prove the detector stays quiet when it should.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  findDuplicateGroups, duplicateIndex, fingerprintOf, _internals,
} = require('../../../src/utils/duplicateApprovals');

const T0 = Date.parse('2026-07-26T10:00:00.000Z');
const at = (secs) => new Date(T0 + secs * 1000).toISOString();

function row(requestId, user, action, payload, secs) {
  return { requestId, user, status: 'pending', createdAt: at(secs), actionJSON: { action, ...payload } };
}

/* ── true positives ───────────────────────────────────────────────────── */

test('four identical submissions seconds apart are one duplicate group', () => {
  const rows = [
    row('A', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 0),
    row('B', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 3),
    row('C', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 6),
    row('D', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 9),
  ];
  const groups = findDuplicateGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].length, 4);
  assert.deepEqual(groups[0].map((r) => r.requestId), ['A', 'B', 'C', 'D']);
});

test('RET-9: what an approval that stopped half-way wrote on one copy does not hide the duplicate', () => {
  const rows = [
    row('A', '111', 'sale_bundle', { customer: 'CJE', items: [{ type: 'package', packageNo: '5801' }], sold: { at: 'x', to: 'CJE', goods: [] }, enrichment: { ratePerUnitByDesign: { 9006: 1450 } } }, 0),
    row('B', '111', 'sale_bundle', { customer: 'CJE', items: [{ type: 'package', packageNo: '5801' }] }, 3),
  ];
  assert.deepEqual(findDuplicateGroups(rows).map((g) => g.map((r) => r.requestId)), [['A', 'B']]);
});

test('key order and whitespace do not hide a duplicate', () => {
  const rows = [
    row('A', '111', 'sale_bundle', { customer: 'CJE', rate: 1200 }, 0),
    row('B', '111', 'sale_bundle', { rate: 1200, customer: ' CJE ' }, 5),
  ];
  assert.equal(findDuplicateGroups(rows).length, 1);
});

test('a re-sent bill with a fresh Telegram file id is still a duplicate', () => {
  const rows = [
    row('A', '111', 'sell_package', { packageNo: '5801', sale_doc_file_id: 'AgAC-aaa' }, 0),
    row('B', '111', 'sell_package', { packageNo: '5801', sale_doc_file_id: 'AgAC-zzz' }, 20),
  ];
  assert.equal(findDuplicateGroups(rows).length, 1, 'attachment ids are volatile, not identity');
});

test('nested payloads compare structurally', () => {
  const rows = [
    row('A', '111', 'sale_bundle', { items: [{ design: '9006', thans: 3 }, { design: '9032', thans: 2 }] }, 0),
    row('B', '111', 'sale_bundle', { items: [{ thans: 3, design: '9006' }, { thans: 2, design: '9032' }] }, 4),
  ];
  assert.equal(findDuplicateGroups(rows).length, 1);
});

/* ── false positives the detector MUST avoid ──────────────────────────── */

test('two different customers in the same minute are NOT duplicates', () => {
  const rows = [
    row('A', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 0),
    row('B', '111', 'sell_package', { packageNo: '5802', customer: 'Ketu madam' }, 30),
  ];
  assert.equal(findDuplicateGroups(rows).length, 0, 'different payload — a real second sale');
});

test('the same request from two DIFFERENT people is not a duplicate', () => {
  const rows = [
    row('A', '111', 'add_contact', { name: 'ACME' }, 0),
    row('B', '222', 'add_contact', { name: 'ACME' }, 10),
  ];
  assert.equal(findDuplicateGroups(rows).length, 0);
});

test('an identical repeat order outside the window is NOT a duplicate', () => {
  const rows = [
    row('A', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 0),
    row('B', '111', 'sell_package', { packageNo: '5801', customer: 'CJE' }, 7 * 86400), // a week later
  ];
  assert.equal(findDuplicateGroups(rows).length, 0, 'a legitimate repeat order');
});

test('the window clusters correctly across a long gap', () => {
  const rows = [
    row('A', '111', 'sell_package', { packageNo: '5801' }, 0),
    row('B', '111', 'sell_package', { packageNo: '5801' }, 30),      // dup of A
    row('C', '111', 'sell_package', { packageNo: '5801' }, 3 * 86400), // separate day
    row('D', '111', 'sell_package', { packageNo: '5801' }, 3 * 86400 + 20), // dup of C
  ];
  const groups = findDuplicateGroups(rows);
  assert.equal(groups.length, 2, 'two clusters, not one run of four');
  assert.deepEqual(groups.map((g) => g.map((r) => r.requestId)), [['A', 'B'], ['C', 'D']]);
});

test('different actions never merge', () => {
  const rows = [
    row('A', '111', 'sell_package', { packageNo: '5801' }, 0),
    row('B', '111', 'return_package', { packageNo: '5801' }, 5),
  ];
  assert.equal(findDuplicateGroups(rows).length, 0);
});

/* ── robustness ───────────────────────────────────────────────────────── */

test('rows with an unparseable date are never clustered', () => {
  const rows = [
    { requestId: 'A', user: '111', createdAt: '', actionJSON: { action: 'x', a: 1 } },
    { requestId: 'B', user: '111', createdAt: 'not-a-date', actionJSON: { action: 'x', a: 1 } },
  ];
  assert.equal(findDuplicateGroups(rows).length, 0, 'without a time we cannot tell a double-tap from a repeat');
});

test('malformed input never throws', () => {
  assert.deepEqual(findDuplicateGroups(null), []);
  assert.deepEqual(findDuplicateGroups(undefined), []);
  assert.deepEqual(findDuplicateGroups([]), []);
  assert.deepEqual(findDuplicateGroups([null, undefined]), []);
  assert.deepEqual(findDuplicateGroups([{ requestId: 'A' }]), []);
  assert.doesNotThrow(() => fingerprintOf(null));
  assert.doesNotThrow(() => fingerprintOf({}));
});

test('a custom window is honoured and a bad window falls back to the default', () => {
  const rows = [
    row('A', '111', 'x', { p: 1 }, 0),
    row('B', '111', 'x', { p: 1 }, 20 * 60), // 20 minutes later
  ];
  assert.equal(findDuplicateGroups(rows, 10).length, 0, 'outside a 10-minute window');
  assert.equal(findDuplicateGroups(rows, 30).length, 1, 'inside a 30-minute window');
  assert.equal(findDuplicateGroups(rows, 0).length, 0, 'zero clamps to a sane window, not everything');
  assert.equal(findDuplicateGroups(rows, NaN).length, 0, 'NaN falls back to the 10-minute default');
});

test('duplicateIndex maps every member of a group to its group', () => {
  const rows = [
    row('A', '111', 'x', { p: 1 }, 0),
    row('B', '111', 'x', { p: 1 }, 5),
    row('C', '111', 'y', { p: 9 }, 0),
  ];
  const idx = duplicateIndex(rows);
  assert.equal(idx.get('A').length, 2);
  assert.equal(idx.get('B'), idx.get('A'), 'both members share one group object');
  assert.equal(idx.has('C'), false, 'a lone row is absent');
});

test('canonical output is stable and drops volatile keys', () => {
  const { canonical } = _internals;
  assert.equal(canonical({ b: 1, a: 2 }), canonical({ a: 2, b: 1 }));
  assert.equal(canonical({ a: 1, requestId: 'X' }), canonical({ a: 1, requestId: 'Y' }));
  assert.equal(canonical({ a: 1, approvals: ['777'] }), canonical({ a: 1 }));
});

/* PRC-2 review 1 — who was asked, when the card went wider and the admin who
   typed a blank amount are routing, never what the payment asks: one payment
   raised twice stays flagged through all of them. */
test('PRC-2: a payment received raised twice stays a twin whoever was asked, after a first signature, and after an admin typed the amount', () => {
  const base = { action: 'record_payment', customer: 'ABBA', customerId: 'C1', amount: 50000, method: 'Bank — Zenith', source: 'payment_received_door' };
  const pr = (id, secs, extra) => ({ requestId: id, user: 'E1', createdAt: at(secs), status: 'pending', actionJSON: { ...base, ...extra } });
  const musa = { id: '1', name: 'Musa' };
  assert.equal(findDuplicateGroups([pr('A', 0, {}), pr('B', 180, {})]).length, 1, 'baseline');
  assert.equal(findDuplicateGroups([pr('A', 0, { askedAdmin: musa }), pr('B', 180, { askedAdmin: { id: '2', name: 'Krishna' } })]).length, 1, 'different admins asked');
  assert.equal(findDuplicateGroups([pr('A', 0, { askedAdmin: musa }), pr('B', 180, {})]).length, 1, 'one asked, one any admin');
  const idx = duplicateIndex([pr('A', 0, { askedAdmin: musa, approvals: ['1'], askWidenedAt: at(200) }), pr('B', 180, { askedAdmin: musa })]);
  assert.equal(idx.get('A').length, 2, 'a first signature (askWidenedAt) keeps the twin');
  const blank = { amountPending: true };
  delete base.amount;
  const idx2 = duplicateIndex([pr('A', 0, { amount: 50000, amountPending: false, amountBy: { id: '1', name: 'Musa', at: at(200) } }), pr('B', 180, blank)]);
  assert.equal((idx2.get('B') || []).length, 2, 'a blank copy and the copy an admin typed the amount on');
});

test('RET-8 review 1 (R1-3): the rate an admin entered on one of two duplicated returns does not hide the pair', () => {
  const payload = { items: [{ packageNo: '9300', thanNo: '1', pricePerYard: 0 }], returnedOn: '2026-11-19' };
  const a = row('a', '555', 'return_bundle', payload, 0);
  const b = row('b', '555', 'return_bundle', payload, 600);
  assert.equal(duplicateIndex([a, b]).get('a').length, 2);
  b.actionJSON = {
    ...b.actionJSON,
    rateFill: [{ key: 'CUS-S|44200', rate: 1450 }],
    rateFillBy: { id: '777', name: 'Musa', at: '2026-11-20T10:00:00Z' },
    approvals: ['777'], signoffs: [{ id: '777', ratePrint: 'CUS-S|44200=1450' }],
  };
  assert.equal(duplicateIndex([a, b]).get('a').length, 2, 'still one duplicate group');
  assert.equal(duplicateIndex([a, b]).get('b').length, 2);
});

/* TRF-26 review of step 1 — the fingerprint is not trimmed by transfer
   bookkeeping: a sale's bill-check `docVerify.differs` stays part of it. */
test('TRF-26 review: a sale\'s docVerify.differs stays in the fingerprint', () => {
  const { canonical } = _internals;
  assert.notEqual(canonical({ docVerify: { ok: true, differs: 2 } }), canonical({ docVerify: { ok: true, differs: 0 } }));
  assert.notEqual(canonical({ units: ['1'] }), canonical({ units: ['2'] }));
  assert.notEqual(canonical({ openedBales: ['1'] }), canonical({}));
});
