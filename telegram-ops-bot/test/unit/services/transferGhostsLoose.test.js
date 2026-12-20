'use strict';

/**
 * TRF-26 (D12) — two orders that differ only in loose thans are two loads;
 * every key of a line without thans stays exactly as it was; a line of loose
 * thans only keeps its place in the key. Made-up rows.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const ghosts = require('../../../src/services/transferGhosts');

const load = (lines) => ({ from: 'Store A', to: 'Store B', lines });

test('a line without thans: the key of before, byte for byte', () => {
  assert.equal(ghosts.linesKey([{ design: 'D1', shade: '3', qty: 2 }, { design: 'D2', shade: 'DEFAULT', qty: 1 }, { design: 'D3', shade: '1', qty: 0 }]),
    'd1|3|2;d2||1');
  assert.equal(ghosts.loadKey(load([{ design: 'D1', shade: '3', qty: 2 }])), 'store a>store b#d1|3|2');
});

test('2B and 2B + 6t are two loads; the same B + t twice is one', () => {
  const a = ghosts.loadKey(load([{ design: 'D1', shade: '3', qty: 2 }]));
  const b = ghosts.loadKey(load([{ design: 'D1', shade: '3', qty: 2, thans: 6 }]));
  const c = ghosts.loadKey(load([{ design: 'd1', shade: '3', qty: '2', thans: '6' }]));
  assert.notEqual(a, b);
  assert.equal(b, c);
  assert.equal(b, 'store a>store b#d1|3|2|t6');
});

test('a line of loose thans only is part of the key (never an empty key)', () => {
  assert.equal(ghosts.linesKey([{ design: 'D1', shade: '3', qty: 0, thans: 3 }]), 'd1|3|0|t3');
  assert.notEqual(ghosts.linesKey([{ design: 'D1', shade: '3', qty: 0, thans: 3 }]), ghosts.linesKey([{ design: 'D1', shade: '3', qty: 0, thans: 4 }]));
});

test('the Send guard tells the two loads apart', () => {
  const open = [{ requestId: 'TR-1', status: 'pending', createdAt: '2026-12-19', actionJSON: { action: 'transfer_stock', ...load([{ design: 'D1', shade: '3', qty: 2 }]) } }];
  assert.equal(ghosts.findIdenticalOpen(open, load([{ design: 'D1', shade: '3', qty: 2, thans: 6 }])), null);
  assert.equal(ghosts.findIdenticalOpen(open, load([{ design: 'D1', shade: '3', qty: 2 }])).requestId, 'TR-1');
});
