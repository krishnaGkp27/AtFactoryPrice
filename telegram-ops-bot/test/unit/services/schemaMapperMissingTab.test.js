'use strict';

/**
 * FIX-BOOTTAB — a tab that cannot be created never stops the start of the bot.
 *
 * server.js starts every scheduler (reminders, digest, nightly checks) after
 * `schemaMapper.initialize()`; before this fix one refused `addSheet` threw
 * through it and the bot ran on without any of them until the next restart.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '../../../src');
const sheets = require(path.join(SRC, 'repositories/sheetsClient'));
const logger = require(path.join(SRC, 'utils/logger'));
const schemaMapper = require(path.join(SRC, 'services/schemaMapper'));

/** A workbook with no tab at all. `refuse(name)` = what Google answers to creating it. */
function workbook(t, refuse) {
  const tabs = new Map();
  const log = [];
  const put = (name, fn) => t.mock.method(sheets, name, fn);
  put('getSheetNames', async () => [...tabs.keys()]);
  put('addSheet', async (name) => {
    const r = refuse(name);
    if (r && r.landed) tabs.set(name, []);
    if (r) throw new Error(r.error);
    tabs.set(name, []);
  });
  put('updateRange', async (name, range, rows) => { if (/^A1:/.test(range)) tabs.set(name, rows.map((x) => [...x])); });
  put('appendRows', async (name, rows) => { tabs.get(name).push(...rows); });
  put('readRange', async (name) => (tabs.get(name) || []).map((x) => [...x]));
  for (const m of ['warn', 'error', 'info']) t.mock.method(logger, m, (line) => { if (m !== 'info') log.push(`${m}: ${line}`); });
  return { tabs, log };
}

test('a tab Google refuses to create: every other tab is created, the start goes on, and the log names it', async (t) => {
  const { tabs, log } = workbook(t, (name) => (name === 'ShopTags' ? { error: 'Quota exceeded' } : null));
  await schemaMapper.initialize();
  assert.equal(tabs.has('ShopTags'), false);
  assert.ok(tabs.size > 20 && tabs.has('Customers') && tabs.has('BranchOpsLog'), `created: ${[...tabs.keys()].join(', ')}`);
  assert.deepEqual(log.filter((l) => l.startsWith('error')),
    ['error: SchemaMapper: sheet "ShopTags" could not be created, the start goes on without it — Quota exceeded']);
});

test('the request landed although the answer was an error: the tab gets its header like any other', async (t) => {
  const { tabs, log } = workbook(t, (name) => (name === 'ShopTags' ? { landed: true, error: 'A sheet with the name "ShopTags" already exists.' } : null));
  await schemaMapper.initialize();
  assert.ok(tabs.get('ShopTags')[0].length >= 10, 'the header row is there');
  assert.equal(tabs.get('ShopTags')[0][0], 'tag');
  assert.deepEqual(log.filter((l) => l.startsWith('error')), []);
});
