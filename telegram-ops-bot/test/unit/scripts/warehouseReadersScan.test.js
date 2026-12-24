'use strict';

/**
 * WH-R1 — scripts/warehouse-readers-scan.js: every reader of a warehouse list
 * is classified (smoke S56). The guard itself is tested here, on made-up
 * `src` trees, so it cannot be switched off or weakened without a test
 * failing.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const readers = require('../../../scripts/warehouse-readers-scan');

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's56-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return root;
}
const row = (n, cls, why = 'a reason') => ({ n, classes: [cls], why });

test('the real source tree is []', () => {
  assert.deepEqual(readers.scan(path.join(__dirname, '..', '..', '..', 'src')), []);
});

test('the table is well formed: every class is one of the five and every row has a why', () => {
  assert.deepEqual(readers.tableProblems(), []);
  assert.deepEqual([...readers.CLASSES].sort(), ['ARRIVE', 'ASSIGN', 'HISTORY', 'OTHER', 'SOURCE']);
  assert.deepEqual(readers.tableProblems({ 'a.js': { GW: { n: 1, classes: ['MAYBE'], why: '' } } }), ['a.js → GW: classes', 'a.js → GW: why']);
});

test('the linked-supply code and the marketer catalogue are SOURCE, left as they are', () => {
  const t = readers.TABLE;
  assert.deepEqual(t['services/myProductsService.js'].SW.classes, ['SOURCE']);
  assert.deepEqual(t['services/linkedSupplyService.js'].SW.classes, ['SOURCE']);
  assert.deepEqual(t['flows/marketerCatalogFlow.js'].UI.classes, ['SOURCE']);
});

test('a new reader in an unknown file is reported', () => {
  const root = tree({ 'flows/newFlow.js': 'async function f(r) { return r.getWarehouses(); }' });
  assert.deepEqual(readers.scan(root, {}), ['flows/newFlow.js → GW ×1 is not in the WH-R1 table']);
});

test('a count that changed is reported, and a new token in a listed file', () => {
  const root = tree({ 'flows/a.js': "const reg = require('../services/warehouseRegistry');\nr.getWarehouses(); r.getWarehouses(); x.allPlaces();" });
  assert.deepEqual(readers.scan(root, { 'flows/a.js': { GW: row(1, 'ARRIVE') } }), [
    'flows/a.js → AP ×1 is not in the WH-R1 table',
    'flows/a.js → GW ×2 (table says ×1)',
  ]);
});

test('an ARRIVE or ASSIGN file that does not read the registry is reported; SOURCE is not', () => {
  const src = 'async function f(r) { return r.getWarehouses(); }';
  assert.deepEqual(readers.scan(tree({ 'flows/a.js': src }), { 'flows/a.js': { GW: row(1, 'ARRIVE') } }),
    ['flows/a.js → ARRIVE/ASSIGN but the file does not read warehouseRegistry']);
  assert.deepEqual(readers.scan(tree({ 'flows/a.js': src }), { 'flows/a.js': { GW: row(1, 'ASSIGN') } }),
    ['flows/a.js → ARRIVE/ASSIGN but the file does not read warehouseRegistry']);
  assert.deepEqual(readers.scan(tree({ 'flows/a.js': src }), { 'flows/a.js': { GW: row(1, 'SOURCE') } }), []);
  const lazy = "const whReg = () => require('../services/warehouseRegistry');\n" + src;
  assert.deepEqual(readers.scan(tree({ 'flows/a.js': lazy }), { 'flows/a.js': { GW: row(1, 'ARRIVE') } }), []);
  const onlyInComment = "// require('../services/warehouseRegistry')\n" + src;
  assert.deepEqual(readers.scan(tree({ 'flows/a.js': onlyInComment }), { 'flows/a.js': { GW: row(1, 'ARRIVE') } }),
    ['flows/a.js → ARRIVE/ASSIGN but the file does not read warehouseRegistry'], 'a require in a comment reads nothing');
});

test('a token inside a comment is not counted; inside a string it is', () => {
  const root = tree({
    'flows/c.js': '// r.getWarehouses()\n/* u.warehouses */\nconst k = "WAREHOUSE_LIST";\n',
  });
  assert.deepEqual(readers.scan(root, {}), ['flows/c.js → WL ×1 is not in the WH-R1 table']);
});

test('a listed file that is gone is reported', () => {
  const root = tree({ 'flows/b.js': 'const x = 1;' });
  assert.deepEqual(readers.scan(root, { 'flows/gone.js': { GW: row(1, 'OTHER') } }),
    ['flows/gone.js → in the WH-R1 table but not in the tree']);
});
