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
 * on, `require('…').fn`, and a destructured import, from the require or
 * from a name bound to it (`const { fn } = x`). `x` is every name the file
 * binds to the module, not a fixed list: `x = require(…)` wherever it is
 * written, `{ x: require(…) }`, and another name given to either.
 *
 * Comments are taken out by reading the code, not by pattern: a `//` or a
 * `/*` inside a string, a template or a regular expression is not a
 * comment, so a call after `'https://…'` or `'image/*'` is still seen.
 *
 * It is a tripwire for the ordinary forms, not a proof. It does not follow
 * the module through a function call into another file under a new name,
 * and it does not read a regular expression written straight after `)`.
 */

const fs = require('fs');
const path = require('path');

/** stockEngine's stock-changing functions. */
const ENGINE_CHANGERS = [
  'sellThan', 'sellPackage', 'sellItems', 'returnThan', 'returnPackage', 'returnRows', 'restartSaleRows',
  'transition', 'intakeBale', 'intakeThans', 'renameWarehouse',
];

/** The files that may call them, each with why it is safe. */
const ENGINE_ALLOWED = {
  'services/stockEngine.js': 'the one door itself',
  'services/inventoryService.js': 'approved requests: the freeze is checked once, before any action runs',
  'services/transferService.js': 'dispatch asks the freeze and notes its picks first; receipt and reject act on bales on the road',
  'services/transferRepair.js': 'a one-off repair of one August transfer, guarded by its fingerprint',
  'controllers/telegramController.js': '/revert_packages: sold rows only; with no approved request behind it the engine asks the freeze first (stockEngine.assertNotHeld)',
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
  'services/baleSaleMove.js': 'a sale moved to another bale: its request names both bales, and both are frozen while it waits',
  'services/transferService.js': 'ids for picked rows, AFTER the freeze was asked',
  'services/transferRepair.js': 'a one-off repair of one August transfer, guarded by its fingerprint',
  'repositories/designCategoriesRepository.js': "a design's category: a cell that belongs to the cloth",
};

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const requireOf = (moduleName) => `require\\(\\s*['"\`][./\\w-]*${esc(moduleName)}(?:\\.js)?['"\`]\\s*\\)`;

/** Words after which a `/` opens a regular expression, not a division. */
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'do', 'else', 'yield', 'await', 'instanceof']);

/**
 * The code of a file without its comments (prose may name a function; a call
 * may not hide in it). Strings, templates and regular expressions are kept
 * as written, and are read so that a `//` or `/*` inside one is not taken
 * for a comment.
 */
function codeOf(text) {
  const s = String(text);
  const n = s.length;
  let out = '';
  let i = 0;
  let last = '';      // the last character of code that is not a space
  let word = '';      // the word that ends there, when it ends in a word
  const open = [];    // one count of open `{` per template expression `${ … }` we are inside
  const operandEnded = () => { last = ')'; word = ''; };
  const quoted = (q) => {
    out += s[i]; i += 1;
    while (i < n && s[i] !== q && s[i] !== '\n') {
      if (s[i] === '\\' && i + 1 < n) { out += s[i] + s[i + 1]; i += 2; continue; }
      out += s[i]; i += 1;
    }
    if (i < n && s[i] === q) { out += s[i]; i += 1; }
    operandEnded();
  };
  // The text of a template, up to its end or to its next `${`.
  const template = () => {
    while (i < n && s[i] !== '`') {
      if (s[i] === '\\' && i + 1 < n) { out += s[i] + s[i + 1]; i += 2; continue; }
      if (s[i] === '$' && s[i + 1] === '{') { out += '${'; i += 2; open.push(0); last = '{'; word = ''; return; }
      out += s[i]; i += 1;
    }
    if (i < n) { out += '`'; i += 1; }
    operandEnded();
  };
  const regex = () => {
    out += s[i]; i += 1;
    let inClass = false;
    while (i < n && s[i] !== '\n') {
      const c = s[i];
      if (c === '\\' && i + 1 < n) { out += c + s[i + 1]; i += 2; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) break;
      out += c; i += 1;
    }
    if (i < n && s[i] === '/') { out += '/'; i += 1; }
    while (i < n && /[a-z]/i.test(s[i])) { out += s[i]; i += 1; }
    operandEnded();
  };
  const regexMayStart = () => last === '' || '(,=:[!&|?{};+-*%<>~^'.includes(last) || REGEX_AFTER_WORD.has(word);
  if (s.startsWith('#!')) { while (i < n && s[i] !== '\n') i += 1; } // a script's first line
  while (i < n) {
    const ch = s[i];
    const next = s[i + 1];
    if (ch === '/' && next === '/') { while (i < n && s[i] !== '\n') i += 1; continue; }
    if (ch === '/' && next === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      out += ' ';
      continue;
    }
    if (ch === '\'' || ch === '"') { quoted(ch); continue; }
    if (ch === '`') { out += ch; i += 1; template(); continue; }
    if (ch === '/' && regexMayStart()) { regex(); continue; }
    if (open.length) {
      if (ch === '{') open[open.length - 1] += 1;
      else if (ch === '}') {
        if (open[open.length - 1] === 0) { open.pop(); out += ch; i += 1; template(); continue; }
        open[open.length - 1] -= 1;
      }
    }
    out += ch; i += 1;
    if (/\s/.test(ch)) continue;
    word = /[\w$]/.test(ch) ? (/[\w$]/.test(last) ? word + ch : ch) : '';
    last = ch;
  }
  return out;
}

const IDENT = '[A-Za-z_$][\\w$]*';

/**
 * Every local name a file binds to the module, plus the names it usually
 * goes by: `x = require(…)` (declared there or assigned later; `a.b = …`
 * gives `b`), `{ x: require(…) }`, `import x from`, and any other name
 * given to one of those (`const y = x`, `{ y: x }`).
 */
function bindingsOf(code, moduleName, usual = []) {
  const names = new Set(usual);
  const req = requireOf(moduleName);
  for (const m of code.matchAll(new RegExp(`(${IDENT})\\s*[=:]\\s*${req}(?!\\s*[.[])`, 'g'))) names.add(m[1]);
  const imp = new RegExp(`import\\s+(?:\\*\\s+as\\s+)?(${IDENT})\\s+from\\s+['"\`][./\\w-]*${esc(moduleName)}(?:\\.js)?['"\`]`, 'g');
  for (const m of code.matchAll(imp)) names.add(m[1]);
  for (let grew = true; grew && names.size;) {
    grew = false;
    const alt = [...names].map(esc).join('|');
    const alias = new RegExp(`(${IDENT})\\s*[=:]\\s*(?:${alt})(?![\\w$])\\s*(?=[;,)}\\n]|$)`, 'g');
    for (const m of code.matchAll(alias)) {
      if (!names.has(m[1])) { names.add(m[1]); grew = true; }
    }
  }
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
  const bound = names ? `(?<![\\w$])(?:${names})(?![\\w$])` : '';
  const head = `(?:${bound ? `${bound}|` : ''}${requireOf(moduleName)})`;
  // Any reference counts, called or handed on: x.fn(   x?.fn(   x.fn.call(   run(x.fn)
  const dot = new RegExp(`${head}\\s*(?:\\?\\.|\\.)\\s*(${alt})\\b`, 'g');
  // x['fn'](   x?.['fn'](
  const bracket = new RegExp(`${head}\\s*(?:\\?\\.)?\\[\\s*['"\`](${alt})['"\`]\\s*\\]`, 'g');
  for (const m of code.matchAll(dot)) out.add(m[1]);
  for (const m of code.matchAll(bracket)) out.add(m[1]);
  // const { fn } = require('…module')   const { fn: other } = x   ({ fn } = x)
  const pick = new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${head}(?!\\s*[.[(])`, 'g');
  const named = new RegExp(`import\\s*\\{([^{}]*)\\}\\s*from\\s+['"\`][./\\w-]*${esc(moduleName)}(?:\\.js)?['"\`]`, 'g');
  for (const m of [...code.matchAll(pick), ...code.matchAll(named)]) {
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
  // A file that is gone by the time it is read (another test's temporary
  // file) is no caller. Any other read error stops the scan.
  const gone = (fn) => {
    try { return fn(); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; }
  };
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const stat = gone(() => fs.statSync(p));
      if (!stat) continue;
      if (stat.isDirectory()) { walk(p); continue; }
      if (!name.endsWith('.js')) continue;
      const rel = path.relative(srcRoot, p).split(path.sep).join('/');
      const text = gone(() => fs.readFileSync(p, 'utf8'));
      if (text === null) continue;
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
