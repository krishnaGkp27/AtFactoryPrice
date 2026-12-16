'use strict';
/**
 * TRF-25 §7 — the census script names a marked row the way the cards do:
 * `⧉ second order, same goods as <ref>` (it read "sent anyway, dup of").
 * Requiring the script runs nothing: main() runs only from the command line.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const script = require(path.join(__dirname, '../../../scripts/list-ghost-transfers.js'));

const row = (extra = {}) => ({
  requestId: 'TR-20261211-002', user: '4242', status: 'pending', createdAt: '2026-12-11T10:00:00Z',
  actionJSON: { action: 'transfer_stock', from: 'Lagos', to: 'Kano office', stage: 'requested', lines: [{ design: '9006', shade: '3', qty: 7 }], ...extra },
});

test('a marked second order reads "⧉ second order, same goods as <ref>"', () => {
  const line = script.describe(row({ duplicateOf: 'TR-20261211-001' }));
  assert.match(line, / {2}⧉ second order, same goods as TR-20261211-001$/);
  assert.ok(!/sent anyway|dup of/.test(line));
});

test('an unmarked row carries no mark, and the rest of the line is unchanged', () => {
  const line = script.describe(row());
  assert.ok(!line.includes('⧉'));
  assert.match(line, /^TR-20261211-002 {2}2026-12-11 {2}Lagos → Kano office {2}7B {2}9006 {2}stage=requested {2}by 4242/);
});
