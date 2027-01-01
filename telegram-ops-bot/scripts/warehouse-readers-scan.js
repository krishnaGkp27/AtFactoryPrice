'use strict';

/**
 * WH-R1 — the list of who reads the warehouse lists (smoke check S56).
 *
 * A removed warehouse (Settings WAREHOUSES_REMOVED) is hidden where goods
 * would ARRIVE or where a store is ASSIGNED to a person or a customer, and
 * kept (marked) where stock is chosen FROM or history is read. The shared
 * readers are never filtered: each call site filters through
 * services/warehouseRegistry. So every place that reads a warehouse list is
 * classified below, with why; a new reader, or one more call in a listed
 * file, cannot appear without being looked at and classified here.
 *
 * Classes:
 *   ARRIVE  goods or books arrive there — the file must read warehouseRegistry
 *   ASSIGN  a store is given to someone — the file must read warehouseRegistry
 *   SOURCE  stock is chosen or shown FROM there (left, or marked)
 *   HISTORY a record or report is read (never filtered)
 *   OTHER   a definition, a label, storage, people of a store, a notice
 *
 * `scan(srcRoot)` returns the offenders. The count is of the code without
 * its comments (stock-writers-scan.codeOf), per file and token; a string is
 * code (a Settings key written as text is a reader). It is a tripwire for
 * the ordinary forms, not a proof.
 *
 * `node scripts/warehouse-readers-scan.js --print` prints the counts of the
 * tree as it is, to build or check the table.
 */

const fs = require('fs');
const path = require('path');
const { codeOf } = require('./stock-writers-scan');

const TOKENS = {
  GW: /\bgetWarehouses\s*\(/g,
  LM: /\blistMergedWarehouses\s*\(/g,
  AP: /\ballPlaces\s*\(/g,
  WL: /\bWAREHOUSE_LIST\b/g,
  BW: /\bgetBranchWarehouses\s*\(|\bBRANCH_WAREHOUSES\b/g,
  UI: /\b(?:u|user|target)\.warehouses\b/g,
  LA: /\blistAllowedWarehouses\s*\(/g,
  LW: /\blistAllWarehouses\s*\(/g,
  AW: /\bauditWarehouses\s*\(/g,
  SW: /\bsourceWarehouseFor\s*\(/g, // the store a linked person's supply comes FROM
  PW: /\bsetPinnedWarehouse\s*\(/g, // the web pin: a store given to a linked person
};
const CLASSES = new Set(['ARRIVE', 'ASSIGN', 'SOURCE', 'HISTORY', 'OTHER']);
const FILTERED = new Set(['ARRIVE', 'ASSIGN']);
const READS_REGISTRY = /require\([^)]*warehouseRegistry/;

// TABLE: built from `--print` on the WH-R1 tree; one row per file and token.
const TABLE = {
  'services/shopTags.js': {
    UI: { n: 1, classes: ['OTHER'], why: 'TAG-1: has this employee a store at all (only then a customer list is shown); no store is offered or written' },
  },
  'controllers/apiController.js': {
    SW: { n: 1, classes: ['SOURCE'], why: 'the allocations page shows the store a linked person is supplied FROM' },
    PW: { n: 1, classes: ['ASSIGN'], why: 'the web pin gives a store to a linked person (strict check, unpin never refused)' },
  },
  'controllers/catalogFlowController.js': {
    GW: { n: 4, classes: ['ASSIGN', 'ARRIVE', 'HISTORY'], why: 'Supply / Loan place (hidden: nothing can be there), Return destination and Manage Catalog Stock Add (arrive), the tracker stock view (history)' },
    UI: { n: 3, classes: ['ASSIGN'], why: 'Supply / Loan one-store pick and place chips from the person\'s stores (all removed = no place of theirs is open, never every place)' },
  },
  'controllers/telegramController.js': {
    GW: { n: 2, classes: ['ASSIGN'], why: 'Manage Users store ticks (adm_wu / adm_wt): a removed store only for the person who holds it' },
    LM: { n: 1, classes: ['OTHER'], why: 'the Manage Warehouses screen lists removed stores apart' },
    AP: { n: 1, classes: ['ASSIGN'], why: '_cdPlaces: a customer\'s store (Add Contact, Change store)' },
    UI: { n: 9, classes: ['ASSIGN', 'SOURCE', 'OTHER'], why: 'Add Contact store (assign); Supply Request scope and field-role My Collection (source); web identity scope, the person list label (other); Manage Users held stores (assign)' },
  },
  'events/approvalEvents.js': {
    UI: { n: 1, classes: ['OTHER'], why: 'notice routing by store; the file is not changed by WH-R1' },
  },
  'flows/addStockFlow.js': {
    GW: { n: 1, classes: ['ARRIVE'], why: 'Add Stock destination list' },
    WL: { n: 1, classes: ['ARRIVE'], why: 'Add Stock destination list (Settings-only stores)' },
  },
  'flows/approvalsInboxFlow.js': {
    AP: { n: 2, classes: ['OTHER'], why: 'location groups of the approvals inbox (annotation of requests)' },
  },
  'flows/bulkReceiveFlow.js': {
    GW: { n: 1, classes: ['ARRIVE'], why: 'bulk receive allowed list' },
    WL: { n: 1, classes: ['ARRIVE'], why: 'bulk receive allowed list (Settings-only stores)' },
    LA: { n: 2, classes: ['ARRIVE'], why: 'its definition and the file check' },
  },
  'flows/catalogueEntryFlow.js': {
    AP: { n: 1, classes: ['ARRIVE'], why: 'Catalogue Entry places: books are counted there' },
  },
  'flows/contactNetworkFlow.js': {
    UI: { n: 1, classes: ['HISTORY'], why: 'buyer scope of a read-only screen' },
  },
  'flows/goodsReceiptFlow.js': {
    GW: { n: 1, classes: ['ARRIVE'], why: 'Receive Goods warehouse list' },
    WL: { n: 1, classes: ['ARRIVE'], why: 'Receive Goods warehouse list (Settings-only stores)' },
    LW: { n: 2, classes: ['ARRIVE'], why: 'its definition and the warehouse step' },
  },
  'flows/marketerCatalogFlow.js': {
    UI: { n: 1, classes: ['SOURCE'], why: 'the marketer catalogue shows stock FROM the person\'s stores (left as it is)' },
  },
  'flows/photoReceiveFlow.js': {
    GW: { n: 1, classes: ['ARRIVE'], why: 'Photo Receive warehouse list' },
    WL: { n: 1, classes: ['ARRIVE'], why: 'Photo Receive warehouse list (Settings-only stores)' },
    LA: { n: 2, classes: ['ARRIVE'], why: 'its definition and the submit check' },
  },
  'flows/roleEditFlow.js': {
    UI: { n: 3, classes: ['OTHER'], why: 'a field role\'s "no store" warning and a session copy; no picker' },
  },
  'flows/snapSaleFlow.js': {
    UI: { n: 1, classes: ['ARRIVE'], why: 'Snap Sale transfer destination' },
  },
  'flows/taskFlow.js': {
    UI: { n: 3, classes: ['OTHER'], why: 'a label' },
  },
  'flows/transferFlow.js': {
    UI: { n: 3, classes: ['ARRIVE', 'OTHER'], why: 'transfer destination list and typed line (arrive); the dispatch / receive people of a store (other)' },
  },
  'flows/unitDisplayFlow.js': {
    GW: { n: 1, classes: ['ASSIGN'], why: 'Display Units picker' },
  },
  'flows/userAddFlow.js': {
    LM: { n: 1, classes: ['ASSIGN'], why: 'Add Employee full store list' },
    BW: { n: 1, classes: ['ASSIGN'], why: 'Add Employee branch stores' },
  },
  'flows/warehouseAuditFlow.js': {
    GW: { n: 1, classes: ['ARRIVE'], why: 'audit store list' },
    WL: { n: 1, classes: ['ARRIVE'], why: 'audit store list (Settings-only stores)' },
    AW: { n: 3, classes: ['ARRIVE'], why: 'its definition, the picker and the typed batch' },
  },
  'flows/warehouseFlow.js': {
    GW: { n: 1, classes: ['OTHER'], why: 'listMergedWarehouses itself (a shared reader, never filtered)' },
    LM: { n: 2, classes: ['OTHER'], why: 'its definition and the Add Warehouse duplicate check (points to Restore)' },
    WL: { n: 1, classes: ['OTHER'], why: 'listMergedWarehouses itself' },
  },
  'flows/warehouseRemoveFlow.js': {
    AP: { n: 1, classes: ['OTHER'], why: 'the removal door\'s own spellings' },
  },
  'repositories/inventoryRepository.js': {
    GW: { n: 1, classes: ['OTHER'], why: 'definition (a shared reader, never filtered)' },
  },
  'repositories/pendingUsersRepository.js': {
    PW: { n: 1, classes: ['OTHER'], why: 'definition (storage)' },
  },
  'repositories/usersRepository.js': {
    UI: { n: 3, classes: ['OTHER'], why: 'row serialisation (storage)' },
  },
  'services/allocationService.js': {
    SW: { n: 1, classes: ['SOURCE'], why: 'the store a linked person is supplied FROM' },
  },
  'services/approvalCards.js': {
    GW: { n: 1, classes: ['OTHER'], why: 'Add Warehouse card context (card text)' },
  },
  'services/auditFinalPdf.js': {
    AW: { n: 1, classes: ['OTHER'], why: 'AUD-P1: a pass-through to the audit\'s own store list, filtered where it is defined (a removed store is asked for no PDF; the PDF it owes is closed by the morning check, which reads the list strictly)' },
  },
  'services/branchOpsService.js': {
    UI: { n: 3, classes: ['OTHER'], why: 'the branch of a person (its first store)' },
  },
  'services/branchService.js': {
    BW: { n: 2, classes: ['OTHER'], why: 'definition (a Settings reader)' },
  },
  'services/customerRegion.js': {
    AP: { n: 1, classes: ['HISTORY'], why: 'regionMap: a removed store\'s customers stay in its region' },
    UI: { n: 2, classes: ['HISTORY'], why: 'viewerRegions: a person\'s area' },
  },
  'services/inventoryService.js': {
    GW: { n: 3, classes: ['OTHER'], why: 'the add_warehouse executor and a pass-through wrapper' },
    WL: { n: 4, classes: ['OTHER'], why: 'the add_warehouse and rename_warehouse list writes' },
    UI: { n: 4, classes: ['ASSIGN'], why: 'the add_contact store fallback: a removed store is never stamped' },
  },
  'services/linkedSupplyService.js': {
    SW: { n: 1, classes: ['SOURCE'], why: 'a linked request is supplied FROM that store (left as it is)' },
  },
  'services/locationService.js': {
    GW: { n: 1, classes: ['OTHER'], why: 'allPlaces itself (a shared reader, never filtered)' },
    AP: { n: 5, classes: ['OTHER'], why: 'allPlaces and its own helpers' },
    WL: { n: 2, classes: ['OTHER'], why: 'allPlaces itself' },
  },
  'services/myProductsService.js': {
    SW: { n: 1, classes: ['SOURCE'], why: 'sourceWarehouseFor: the store a linked customer or marketer sees stock FROM (left as it is)' },
  },
  'services/salesAccessService.js': {
    AP: { n: 1, classes: ['HISTORY'], why: 'Sales Access ticks: which places\' past sales a person sees' },
  },
  'services/supplyAssign.js': {
    UI: { n: 1, classes: ['OTHER'], why: 'the dispatch people of a store' },
  },
  'services/transferAudience.js': {
    UI: { n: 2, classes: ['HISTORY'], why: 'a person\'s area' },
  },
  'services/warehouseRemoval.js': {
    WL: { n: 2, classes: ['OTHER'], why: 'the removal guard reads the lists it discloses' },
    BW: { n: 1, classes: ['OTHER'], why: 'the removal guard: branch settings that list the store' },
    UI: { n: 1, classes: ['OTHER'], why: 'the removal guard: people whose only store it is' },
  },
  'services/warehouseRemovalCards.js': {
    WL: { n: 1, classes: ['OTHER'], why: 'the check card\'s other spellings' },
  },
};

/** Counts per token in one file's code (comments taken out). */
function countsIn(text) {
  const code = codeOf(text);
  const out = {};
  for (const [tok, re] of Object.entries(TOKENS)) {
    const n = (code.match(new RegExp(re.source, 'g')) || []).length;
    if (n) out[tok] = n;
  }
  return { code, counts: out };
}

function walk(srcRoot, visit) {
  const gone = (fn) => { try { return fn(); } catch (e) { if (e && e.code === 'ENOENT') return null; throw e; } };
  const go = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const stat = gone(() => fs.statSync(p));
      if (!stat) continue;
      if (stat.isDirectory()) { go(p); continue; }
      if (!name.endsWith('.js')) continue;
      const text = gone(() => fs.readFileSync(p, 'utf8'));
      if (text === null) continue;
      visit(path.relative(srcRoot, p).split(path.sep).join('/'), text);
    }
  };
  go(srcRoot);
}

/** Every file and token of the tree as it is: { rel: { TOKEN: n } }. */
function census(srcRoot) {
  const out = {};
  walk(srcRoot, (rel, text) => {
    const { counts } = countsIn(text);
    if (Object.keys(counts).length) out[rel] = counts;
  });
  return out;
}

/** Offenders against TABLE (or the table given): [] when every reader is classified and filtered where it must be. */
function scan(srcRoot, table = TABLE) {
  const offenders = [];
  const seen = new Set();
  walk(srcRoot, (rel, text) => {
    const { code, counts } = countsIn(text);
    const row = table[rel];
    if (!Object.keys(counts).length && !row) return;
    seen.add(rel);
    if (!row) {
      for (const [tok, n] of Object.entries(counts)) offenders.push(`${rel} → ${tok} ×${n} is not in the WH-R1 table`);
      return;
    }
    for (const tok of new Set([...Object.keys(counts), ...Object.keys(row)])) {
      const has = counts[tok] || 0;
      if (!row[tok]) { offenders.push(`${rel} → ${tok} ×${has} is not in the WH-R1 table`); continue; }
      if (row[tok].n !== has) offenders.push(`${rel} → ${tok} ×${has} (table says ×${row[tok].n})`);
    }
    const filtered = Object.values(row).some((r) => (r.classes || []).some((c) => FILTERED.has(c)));
    if (filtered && !READS_REGISTRY.test(code)) offenders.push(`${rel} → ARRIVE/ASSIGN but the file does not read warehouseRegistry`);
  });
  for (const rel of Object.keys(table)) if (!seen.has(rel)) offenders.push(`${rel} → in the WH-R1 table but not in the tree`);
  return offenders.sort();
}

/** Rows of the table that are not well formed (each class one of five, each row a why). */
function tableProblems(table = TABLE) {
  const out = [];
  for (const [rel, row] of Object.entries(table)) {
    for (const [tok, r] of Object.entries(row)) {
      if (!TOKENS[tok]) out.push(`${rel} → ${tok}: no such token`);
      if (!Number.isInteger(r.n) || r.n < 1) out.push(`${rel} → ${tok}: n`);
      if (!Array.isArray(r.classes) || !r.classes.length || r.classes.some((c) => !CLASSES.has(c))) out.push(`${rel} → ${tok}: classes`);
      if (!r.why || typeof r.why !== 'string') out.push(`${rel} → ${tok}: why`);
    }
  }
  return out;
}

module.exports = { TOKENS, CLASSES, TABLE, scan, census, countsIn, tableProblems };

if (require.main === module && process.argv.includes('--print')) {
  const c = census(path.join(__dirname, '..', 'src'));
  for (const [rel, counts] of Object.entries(c)) console.log(`${rel}\t${JSON.stringify(counts)}`);
}
