'use strict';

/**
 * EDB-3 — scripts/stock-writers-scan.js: the list of who may change stock
 * (smoke S55). The guard itself is tested here, on a made-up `src` tree, so
 * it cannot be switched off or weakened without a test failing.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const stockWriters = require('../../../scripts/stock-writers-scan');

const REPO = "require('../repositories/inventoryRepository')";
const U = ['inventoryRepository', 'inventoryRepo', 'invRepo'];
const repoCalls = (text) => stockWriters.callsIn(text, 'inventoryRepository', stockWriters.REPO_WRITERS, U);
const engineCalls = (text) => stockWriters.callsIn(text, 'stockEngine', stockWriters.ENGINE_CHANGERS, ['stockEngine']);

/** A temporary `src` tree: `{ 'flows/x.js': '<source>' }`. */
function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's55-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return root;
}

test('the real source tree has no caller outside the two lists', () => {
  assert.deepEqual(stockWriters.scan(path.join(__dirname, '..', '..', '..', 'src')), []);
});

test('every form of calling a stock sheet writer is seen, under any local name', () => {
  assert.deepEqual(repoCalls(`const inventoryRepository = ${REPO};\nawait inventoryRepository.applyBaleEdit({});`), ['applyBaleEdit']);
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nawait repo.applyBaleEdit({});`), ['applyBaleEdit'], 'another local name');
  assert.deepEqual(repoCalls(`const inv = ${REPO};\ninv?.markItemsSold(x);`), ['markItemsSold'], 'optional chaining');
  assert.deepEqual(repoCalls(`const inv = ${REPO};\ninv['transitionBales'](x);`), ['transitionBales'], 'bracket access');
  assert.deepEqual(repoCalls(`const inv = ${REPO};\ninv.updatePrice.call(null, x);`), ['updatePrice'], '.call');
  assert.deepEqual(repoCalls(`await ${REPO}.appendThans(x);`), ['appendThans'], 'an inline require');
  assert.deepEqual(repoCalls(`const { markItemsSold, getAll } = ${REPO};`), ['markItemsSold'], 'a destructured import');
  assert.deepEqual(repoCalls(`const { appendBale: add } = ${REPO};`), ['appendBale'], 'destructured under another name');
  assert.deepEqual(repoCalls(`const fn = ${REPO}.ensureRowUids;\nfn(rows);`), ['ensureRowUids'], 'the function taken off the require');
  assert.deepEqual(repoCalls(`const r = ${REPO};\nrun(r.renameWarehouse);`), ['renameWarehouse'], 'handed on, not called');
  assert.deepEqual(repoCalls('async function f({ inventoryRepository }) { await inventoryRepository.markRowsAvailable(x); }'), ['markRowsAvailable'], 'an injected dependency under its usual name');
});

test('reading the stock sheet, prose and another module are not callers', () => {
  assert.deepEqual(repoCalls(`const inventoryRepository = ${REPO};\nconst all = await inventoryRepository.getAll(true);\ninventoryRepository.invalidateCache();`), []);
  assert.deepEqual(repoCalls('// inventoryRepository.markItemsSold is the model\n/* see inventoryRepository.applyBaleEdit( */\nconst x = 1;'), []);
  assert.deepEqual(repoCalls("const stockEngine = require('./stockEngine');\nstockEngine.renameWarehouse(a, b);"), []);
  assert.deepEqual(engineCalls("const stockEngine = require('./stockEngine');\nstockEngine.renameWarehouse(a, b);"), ['renameWarehouse']);
  assert.deepEqual(engineCalls("const se = require('../services/stockEngine');\nawait se.transition(a);"), ['transition']);
});

test('scan: a new file that changes stock is an offender until it is put on its list', () => {
  const root = tree({
    'flows/newFlow.js': `const repo = ${REPO};\nmodule.exports = { go: () => repo.applyBaleEdit({}) };\n`,
    'flows/reader.js': `const inventoryRepository = ${REPO};\nmodule.exports = { all: () => inventoryRepository.getAll(true) };\n`,
    'services/newService.js': "const se = require('./stockEngine');\nmodule.exports = { go: () => se.sellItems([]) };\n",
    'services/hidden.js': "const stock = require('./stockEngine');\nconst { transition: move } = stock;\nmodule.exports = { move };\n",
    'services/internals.js': "const peek = require('./stockEngine')._internals;\nmodule.exports = { peek };\n",
    // On the lists: not offenders.
    'services/stockEngine.js': `const inventoryRepository = ${REPO};\nmodule.exports = { sellItems: (x) => inventoryRepository.markItemsSold(x) };\n`,
    'services/baleSwitch.js': `const inventoryRepository = ${REPO};\nmodule.exports = { ops: (c) => inventoryRepository.baleNumberOps(c) };\n`,
    'services/transferService.js': `const inventoryRepository = ${REPO};\nconst stockEngine = require('./stockEngine');\nmodule.exports = { go: async (r) => { await inventoryRepository.ensureRowUids(r); return stockEngine.transition(r); } };\n`,
  });
  try {
    assert.deepEqual(stockWriters.scan(root), [
      'flows/newFlow.js → inventoryRepository.applyBaleEdit',
      "services/hidden.js → require('stockEngine')",
      'services/newService.js → sellItems',
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the two lists name files that exist, and every writer the stock sheet exports is watched', () => {
  const src = path.join(__dirname, '..', '..', '..', 'src');
  for (const rel of [...Object.keys(stockWriters.ENGINE_ALLOWED), ...Object.keys(stockWriters.REPO_ALLOWED)]) {
    assert.ok(fs.existsSync(path.join(src, rel)), `${rel} is on a list but is not in src`);
  }
  const inventoryRepository = require(path.join(src, 'repositories', 'inventoryRepository'));
  for (const w of stockWriters.REPO_WRITERS) assert.equal(typeof inventoryRepository[w], 'function', `${w} is watched but inventoryRepository does not export it`);
  const engine = require(path.join(src, 'services', 'stockEngine'));
  for (const c of stockWriters.ENGINE_CHANGERS) assert.equal(typeof engine[c], 'function', `${c} is watched but stockEngine does not export it`);
  // A function added to the stock sheet's file must be put on the watch list or named here as a reader.
  const READERS = new Set(['HEADERS', 'getAll', 'getSoldRows', 'findByDesign', 'findByPackage', 'findByBaleUid', 'findAvailable', 'findThan',
    'groupByWarehouse', 'liveBaleConflicts', 'firstGapRow', 'storedBaleNumbers', 'baleUidCensus', 'getWarehouses', 'getArrivalBatches',
    'UNLABELLED_BATCH', 'getDistinctDesigns', 'groupByBaleAndShade', 'ensureHeader', 'parseRow', 'toRow', 'invalidateCache']);
  const unknown = Object.keys(inventoryRepository).filter((k) => !READERS.has(k) && !stockWriters.REPO_WRITERS.includes(k));
  assert.deepEqual(unknown, [], 'a new export of inventoryRepository: add it to REPO_WRITERS in scripts/stock-writers-scan.js if it writes, or to READERS in this test if it only reads');
});
