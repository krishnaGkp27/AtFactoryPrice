'use strict';

/**
 * EDB-3 — the list of who may change stock (smoke check S55).
 *
 * A bale switch (specs/EDB-3_BALE_SWITCH.md section 6) freezes both bales
 * while it waits, and the freeze is read from the waiting requests alone.
 * It holds on ONE condition: whatever changes stock names its bales on its
 * own request BEFORE it changes stock. Every file on the two lists below was
 * checked against that condition. A new caller of a stock-changing function
 * must be checked too, so it cannot appear without being added here.
 *
 * Two doors are watched:
 *   - `stockEngine` (the one door for sales, returns, moves, receipts);
 *   - the stock sheet's own writing functions in `inventoryRepository`.
 *
 * `scan(srcRoot)` returns the offenders: `<file> → <what it calls>`. It is a
 * text scan of the code without its comments, so it reads the forms people
 * write: `x.fn(`, `x?.fn(`, `x['fn'](`, `x.fn.call(`, a bare `x.fn` handed
 * on, `require('…').fn`, and a destructured import. `x` is every name the
 * file binds to the module, not a fixed list.
 */

const fs = require('fs');
const path = require('path');

/** stockEngine's stock-changing functions. */
const ENGINE_CHANGERS = [
  'sellThan', 'sellPackage', 'sellItems', 'returnThan', 'returnPackage', 'restartSaleRows',
  'transition', 'intakeBale', 'intakeThans', 'renameWarehouse',
];

/** The files that may call them, each with why it is safe. */
const ENGINE_ALLOWED = {
  'services/stockEngine.js': 'the one door itself',
  'services/inventoryService.js': 'approved requests: the freeze is checked once, before any action runs',
  'services/transferService.js': 'dispatch asks the freeze and notes its picks first; receipt and reject act on bales on the road',
  'services/transferRepair.js': 'a one-off repair of one August transfer, guarded by its fingerprint',
  'controllers/telegramController.js': '/revert_packages: sold rows only (a bale in a switch has none)',
};

/** inventoryRepository's functions that write the stock sheet. */
const REPO_WRITERS = [
  'markThanSold', 'markPackageSold', 'markItemsSold', 'markRowsAvailable', 'markThanAvailable', 'markPackageAvailable',
  'transitionBales', 'appendBale', 'appendThans', 'applyBaleEdit', 'updatePrice', 'updateDesignCategory',
  'ensureRowUids', 'renameWarehouse', 'baleNumberOps', 'backfillLegacyBales', 'dedupeBaleUids', 'backfillArrivalBatch',
];

const REPO_ALLOWED = {
  'repositories/inventoryRepository.js': "the sheet's own file",
  'services/stockEngine.js': 'the one door',
  'services/inventoryService.js': 'a price change: a cell that belongs to the cloth',
  'services/baleEditService.js': 'an approved bale edit: its request names the bale',
  'services/baleSwitch.js': 'the switch itself',
  'services/transferService.js': 'ids for picked rows, AFTER the freeze was asked',
  'services/transferRepair.js': 'a one-off repair of one August transfer, guarded by its fingerprint',
  'repositories/designCategoriesRepository.js': "a design's category: a cell that belongs to the cloth",
};

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const requireOf = (moduleName) => `require\\(\\s*['"\`][./\\w-]*${esc(moduleName)}(?:\\.js)?['"\`]\\s*\\)`;

/** The code of a file without its comments (prose may name a function; a call may not hide in it). */
function codeOf(text) {
  return String(text)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
}

/** Every local name a file binds to the module, plus the names it usually goes by. */
function bindingsOf(code, moduleName, usual = []) {
  const names = new Set(usual);
  const re = new RegExp(`(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${requireOf(moduleName)}(?!\\s*\\.)`, 'g');
  for (const m of code.matchAll(re)) names.add(m[1]);
  const imp = new RegExp(`import\\s+(?:\\*\\s+as\\s+)?([A-Za-z_$][\\w$]*)\\s+from\\s+['"\`][./\\w-]*${esc(moduleName)}(?:\\.js)?['"\`]`, 'g');
  for (const m of code.matchAll(imp)) names.add(m[1]);
  return [...names];
}

/**
 * The functions of `fns` that this text calls on the module.
 * @param {string} text        the file's source
 * @param {string} moduleName  e.g. 'inventoryRepository'
 * @param {string[]} fns       the watched function names
 * @param {string[]} [usual]   names the module usually goes by (a parameter, an injected dependency)
 * @returns {string[]}
 */
function callsIn(text, moduleName, fns, usual = []) {
  const code = codeOf(text);
  const out = new Set();
  const alt = fns.map(esc).join('|');
  const names = bindingsOf(code, moduleName, usual).map(esc).join('|');
  const head = `(?:${names ? `\\b(?:${names})\\b|` : ''}${requireOf(moduleName)})`;
  // Any reference counts, called or handed on: x.fn(   x?.fn(   x.fn.call(   run(x.fn)
  const dot = new RegExp(`${head}\\s*(?:\\?\\.|\\.)\\s*(${alt})\\b`, 'g');
  // x['fn'](   x?.['fn'](
  const bracket = new RegExp(`${head}\\s*(?:\\?\\.)?\\[\\s*['"\`](${alt})['"\`]\\s*\\]`, 'g');
  for (const m of code.matchAll(dot)) out.add(m[1]);
  for (const m of code.matchAll(bracket)) out.add(m[1]);
  // const { fn } = require('…module')   const { fn: other } = require(…)
  const pick = new RegExp(`\\{([^}]*)\\}\\s*=\\s*${requireOf(moduleName)}`, 'g');
  for (const m of code.matchAll(pick)) {
    for (const f of fns) if (new RegExp(`(^|[\\s,{])${esc(f)}\\b`).test(m[1])) out.add(f);
  }
  return [...out];
}

/** Does this text require the module at all (bar its `_internals`)? */
function requiresModule(text, moduleName) {
  return new RegExp(`${requireOf(moduleName)}(?!\\s*\\.\\s*_internals)`).test(codeOf(text));
}

/**
 * Scan a `src` tree. Returns the offenders, each `<relative file> → <call>`.
 * @param {string} srcRoot absolute path of the `src` folder
 * @returns {string[]}
 */
function scan(srcRoot) {
  const offenders = new Set();
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) { walk(p); continue; }
      if (!name.endsWith('.js')) continue;
      const rel = path.relative(srcRoot, p).split(path.sep).join('/');
      const text = fs.readFileSync(p, 'utf8');
      if (!ENGINE_ALLOWED[rel]) {
        const calls = callsIn(text, 'stockEngine', ENGINE_CHANGERS, ['stockEngine']);
        for (const c of calls) offenders.add(`${rel} → ${c}`);
        // stockEngine exports nothing but these functions, so requiring it at
        // all (bar its `_internals`) is a caller, whatever the call looks like.
        if (!calls.length && requiresModule(text, 'stockEngine')) offenders.add(`${rel} → require('stockEngine')`);
      }
      if (!REPO_ALLOWED[rel]) {
        for (const c of callsIn(text, 'inventoryRepository', REPO_WRITERS, ['inventoryRepository', 'inventoryRepo', 'invRepo'])) {
          offenders.add(`${rel} → inventoryRepository.${c}`);
        }
      }
    }
  };
  walk(srcRoot);
  return [...offenders].sort();
}

module.exports = { scan, callsIn, bindingsOf, codeOf, ENGINE_CHANGERS, ENGINE_ALLOWED, REPO_WRITERS, REPO_ALLOWED };
