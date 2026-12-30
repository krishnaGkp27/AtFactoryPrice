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

test('ordinary ways of reaching a writer are seen: a second name, a name bound later, a holder object, a destructure from the name', () => {
  assert.deepEqual(repoCalls(`const inventoryRepository = ${REPO};\nconst { applyBaleEdit } = inventoryRepository;\napplyBaleEdit(x);`), ['applyBaleEdit'], 'destructured from the bound name');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst { markItemsSold: sell } = repo;\nsell(x);`), ['markItemsSold'], 'destructured from another local name, renamed');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nlet fn;\n({ appendBale: fn } = repo);`), ['appendBale'], 'destructured in an assignment');
  assert.deepEqual(repoCalls(`let repo;\nrepo = ${REPO};\nrepo.applyBaleEdit(x);`), ['applyBaleEdit'], 'bound by a later assignment');
  assert.deepEqual(repoCalls(`const deps = { inv: ${REPO} };\ndeps.inv.applyBaleEdit(x);`), ['applyBaleEdit'], 'held in an object');
  assert.deepEqual(repoCalls(`this.stock = ${REPO};\nthis.stock.transitionBales(x);`), ['transitionBales'], 'held on this');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst again = repo;\nagain.updatePrice(x);`), ['updatePrice'], 'a second name for the first');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst box = { stock: repo };\nbox.stock.appendThans(x);`), ['appendThans'], 'the name put in an object');
  assert.deepEqual(engineCalls("const stock = require('./stockEngine');\nconst { transition: move } = stock;\nmove(x);"), ['transition']);
  // A read taken off the name is not a writer, and neither is a field read from a call's answer.
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst { getAll, findByPackage } = repo;`), []);
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst { updatePrice } = repo.getAll();`), []);
});

test('a // or /* inside a string, a template or a regular expression is not a comment: the call after it is seen', () => {
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst u = 'https://x.y'; repo.markItemsSold(x);`), ['markItemsSold'], 'after a URL on the same line');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst accept = 'image/*';\nrepo.transitionBales(x);\n/** doc */\nfunction f() {}`), ['transitionBales'], "after 'image/*', before the next doc comment");
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst accept = "a /* b";\nrepo.appendThans(x); /* real */`), ['appendThans']);
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nif (/\\/\\//.test(a)) repo.appendBale(x);`), ['appendBale'], 'after a regular expression that holds //');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst ok = /[/*]/.test(a); repo.applyBaleEdit(x); /* real */`), ['applyBaleEdit'], 'a slash and a star inside a character class');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst re = /[/]\\//; repo.applyBaleEdit(x);`), ['applyBaleEdit'], 'a slash inside a character class does not end the expression');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst t = \`see http://x \${repo.updatePrice(x)} /* not a comment\`;\nconst z = 1;`), ['updatePrice'], 'inside a template');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst half = total / 2; // then repo.markItemsSold(x)\nconst z = half / 3;`), [], 'a division is not a regular expression: the comment after it is still a comment');
  assert.deepEqual(repoCalls(`const repo = ${REPO};\nconst s = 'it\\'s // fine'; // repo.appendBale(x)\n`), [], 'an escaped quote does not end the string');
});

test('codeOf takes out exactly the comments a JavaScript parser finds, on every file of src and scripts', (t) => {
  let espree;
  try { espree = require('espree'); } catch (_) { t.skip('the parser (a development dependency of the linter) is not installed'); return; }
  const root = path.join(__dirname, '..', '..', '..');
  const files = [path.join(root, 'server.js')];
  // Other test files run at the same moment, and one of them puts a temporary
  // file into src for an instant: a file that is gone again is passed over.
  const gone = (fn) => {
    try { return fn(); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
  };
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const stat = gone(() => fs.statSync(p));
      if (!stat) continue;
      if (stat.isDirectory()) walk(p);
      else if (name.endsWith('.js')) files.push(p);
    }
  };
  walk(path.join(root, 'src'));
  walk(path.join(root, 'scripts'));
  assert.ok(files.length > 300, `expected the whole tree, found ${files.length} files`);
  for (const f of files) {
    const text = gone(() => fs.readFileSync(f, 'utf8'));
    if (text === null) continue;
    const { comments } = espree.parse(text, { ecmaVersion: 'latest', comment: true, range: true, sourceType: 'script' });
    let want = '';
    let pos = 0;
    for (const c of comments) {
      want += text.slice(pos, c.range[0]) + (c.type === 'Block' ? ' ' : '');
      pos = c.range[1];
    }
    want += text.slice(pos);
    assert.equal(stockWriters.codeOf(text), want, path.relative(root, f));
  }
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
    // No call the scan can read: requiring the one door at all is reported.
    'services/dynamic.js': "const stock = require('./stockEngine');\nmodule.exports = { run: (name, x) => stock[name](x) };\n",
    'services/internals.js': "const peek = require('./stockEngine')._internals;\nmodule.exports = { peek };\n",
    // On the lists: not offenders.
    'services/stockEngine.js': `const inventoryRepository = ${REPO};\nmodule.exports = { sellItems: (x) => inventoryRepository.markItemsSold(x) };\n`,
    'services/baleSwitch.js': `const inventoryRepository = ${REPO};\nmodule.exports = { ops: (c) => inventoryRepository.baleNumberOps(c) };\n`,
    'services/transferService.js': `const inventoryRepository = ${REPO};\nconst stockEngine = require('./stockEngine');\nmodule.exports = { go: async (r) => { await inventoryRepository.ensureRowUids(r); return stockEngine.transition(r); } };\n`,
  });
  try {
    assert.deepEqual(stockWriters.scan(root), [
      'flows/newFlow.js → inventoryRepository.applyBaleEdit',
      "services/dynamic.js → require('stockEngine')",
      'services/hidden.js → transition',
      'services/newService.js → sellItems',
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('scan: a file that vanishes while the tree is read is passed over, any other read error stops the scan', () => {
  const root = tree({ 'flows/a.js': 'const x = 1;\n', 'flows/b.js': `const repo = ${REPO};\nrepo.applyBaleEdit({});\n` });
  const realRead = fs.readFileSync;
  try {
    fs.readFileSync = (p, ...rest) => {
      if (String(p).endsWith(`${path.sep}a.js`)) { const e = new Error('gone'); e.code = 'ENOENT'; throw e; }
      return realRead(p, ...rest);
    };
    assert.deepEqual(stockWriters.scan(root), ['flows/b.js → inventoryRepository.applyBaleEdit']);
    fs.readFileSync = (p, ...rest) => {
      if (String(p).endsWith(`${path.sep}a.js`)) { const e = new Error('denied'); e.code = 'EACCES'; throw e; }
      return realRead(p, ...rest);
    };
    assert.throws(() => stockWriters.scan(root), /denied/);
  } finally {
    fs.readFileSync = realRead;
    fs.rmSync(root, { recursive: true, force: true });
  }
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
    'groupByWarehouse', 'liveBaleConflicts', 'firstGapRow', 'ratesAsStored', 'storedBaleNumbers', 'baleUidCensus', 'getWarehouses', 'getArrivalBatches',
    'UNLABELLED_BATCH', 'getDistinctDesigns', 'groupByBaleAndShade', 'ensureHeader', 'parseRow', 'toRow', 'invalidateCache', 'recentAll']);
  const unknown = Object.keys(inventoryRepository).filter((k) => !READERS.has(k) && !stockWriters.REPO_WRITERS.includes(k));
  assert.deepEqual(unknown, [], 'a new export of inventoryRepository: add it to REPO_WRITERS in scripts/stock-writers-scan.js if it writes, or to READERS in this test if it only reads');
});
