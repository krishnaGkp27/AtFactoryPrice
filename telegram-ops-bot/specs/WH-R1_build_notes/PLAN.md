# WH-R1 — Remove a warehouse (and restore it) · THE BUILD PLAN

Checkout: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (all paths below relative to it, except `CLAUDE.md` = repo root).
Contract: `specs/WH-R1_REMOVE_WAREHOUSE.md` §2, §3, §4, §5, §7 (binding; §3 words are word for word).
Line numbers are THIS checkout's and drift as steps land: always find the anchor by grep.

---------------------------------------------------------------------------------------------------

# 1. Decisions

## 1a. Decisions taken here (not obvious from the spec)

1. **One vocabulary for the registry** (C2 F1). Async reads take an explicit MODE (`'lenient' | 'strict' | 'fresh'`) and throw a `TypeError` without one (C1 M2). Everything that takes a set is pure and sync (`isIn`, `pickableIn`, `firstIn`, `markIn`, `splitIn`). Not taken: P1's async `isRemoved(name, opts)` / P4a's sync `isRemoved(name, set)` (same name, two meanings: the source of F1's "every transfer refused").
2. **Mode per call site** — strict (fail closed): the guard, both executors, `arrivalProblem`, Add Warehouse dedup, Manage Users Save (added names), Add Employee submit, Add Contact `acconf:`, `submitCmsAdd`, web pin, C16, goods-back notice. Lenient (a failed read = nothing removed = the name is shown): every picker/screen, transfer creation, dispatch backstop, source marks, `sourceWarehouseFor`, executor `add_contact` store fallback. Fresh (no cache): `markRemoved`/`unmark`, the executors' "already in that state" check, the S0 list rewrites.
3. **ONE guard contract** (C1 M1 / C2 F2): `judge(name, { exceptRequestId })` → `{ unreadable:false, blocked, blockers:[{code,line}], facts, spellings, name, key }` or `{ unreadable:true, failed:[sheet…], blocked:true, blockers:[], facts:null, spellings:[], name, key }`. No `ok` field (it meant two things in P2). `name` is a string, never an object.
4. **Words live in one pure module**, `src/services/warehouseRemovalCards.js` (created in S2, because the approval card and the executor notes need it; the door consumes it in S3) (C2 F3). `judge` returns the 🔒 lines (all plans agreed on them); the cards module builds every screen.
5. **📒 `Past sales from it stay in every report` is printed ALWAYS on the check card** (C2 F3a): the §3 example is `Chinos · empty`, an 19-Dec mistake with no sales. Not taken: P3's "only when past sales > 0".
6. **Extra disclosure lines come AFTER the 👥 line** so the first five lines of the §3 check card are untouched: `🔗` pinned linked people, `📚` books out, `⚙️` departments / branch settings, `✏️` other spellings. The 👥 line names employees + customers only (§3 form). Linked people derived from a last purchase are NOT disclosed (they are steered away by decision 18).
7. **Refused card closing sentence**: P2's joined form (the §3 sentence is its special case). **Unreadable wording**: `⚠️ Could not read the <X> sheet just now. Nothing was changed.` + `Tap 🔄 Try again in a minute.`. **Chip label** without shelf stock: `· 3B on the road`, else `· in use`, else `· empty`.
8. **Rows `inventoryRepository.getAll` drops** (warehouse set, no bale number, no design): the guard reads the raw range `Inventory!A2:W` once and maps with the exported `inventoryRepository.parseRow`; such a row that is not sold BLOCKS on its own line with row numbers. C16 keeps the sentinel's snapshot (blind to them; stated in docs).
9. **Guard read order** (C1 m1): ApprovalQueue FIRST, then the other seven reads in parallel (`Promise.allSettled`). A request still pending blocks; one already approved has written its data before the later reads.
10. **"Only store" counts LIVE stores** (C1 m2 / C2 F4): the person's keys minus the strictly read removed set; block when the live set is exactly `{key}`; admins (ADMIN_IDS or sheet-role) never block; field roles block.
11. **Lock order of the remove executor** (C1 M3 adopted; C2 F6's order REJECTED): request id (existing, `executeApprovedAction`) → `transfer-create` → `bulk_receive_goods` → `settings:list:WAREHOUSES_REMOVED` → `settings:set`. Evidence that the other order deadlocks: `writeCustomerDecision` holds `transfer-create` then takes a transfer's request id (`transferService.js` `await mutex.runExclusive(r.requestId, () => approvalQueueRepository.updateActionJSON(r.requestId, patch));` inside `mutex.runExclusive('transfer-create', …)`), and dispatch holds a transfer's request id then takes `bulk_receive_goods` (`return mutex.runExclusive('bulk_receive_goods', () =>` inside `runExclusive(requestId, () => dispatchInner…)`). So `transfer-create → T → bulk_receive_goods` exists; `bulk_receive_goods → transfer-create` would close the cycle. `asyncMutex` is not re-entrant and has no timeout. Restore takes only `settings:list:WAREHOUSES_REMOVED`.
12. **`arrivalProblem(aj)` → `null | { message }`**, one table (union, C1 M4 / C2 F5), reads Settings (strict, 30 s cache ok) ONLY after a non-empty store name was found; no read for any other action. Per-action words (P4a/P4b), not P1's generic sentence.
13. **No `formatAction` entry in `evaluate.js`** (C1 m11; hard constraint). The admins' DM fact reads `All remove warehouse operations require 2nd admin approval.` (the existing fallback). P1 §1 / P3 E6 dropped. Owner may grant it later (open item).
14. **Settings class of `WAREHOUSES_REMOVED` = `'text'`** (C1 m9). P5's `'blank'` rejected: `settingsBlankCells.test.js` pins the blank class to exactly four keys (`assert.deepEqual(blanks.sort(), ['ATTENDANCE_CHASE_TEXT', 'ATTENDANCE_NOTIFY_IDS', 'INVOICE_RATE_MULTIPLIER', 'THAN_VISIBILITY_WAREHOUSES'])`).
15. **The Settings row is NOT added at boot**: `settingsRepository.set` appends the row on the first removal. No `server.js` / `schemaMapper` registration.
16. **S0 covers every Settings list rewrite reachable without the controller**: `add_bank`, `remove_bank`, `add_warehouse` (+ its swallowed Inventory read), `rename_warehouse` mirror (read moved BEFORE the stock rename), `unitDisplayService.setWarehouseMode` (same fault: a failed read writes `Kano office`), and `schemaMapper`'s `BANK_LIST` seed (C1 m4). All list writes run under ONE lock per key `settings:list:<KEY>` (lost update between two approvals). The controller's typed `add_bank`/`remove_bank` cases are left (no controller edit in S0; open item).
17. **Door gate = Railway `ADMIN_IDS` only + private chat** (drivePhotosFlow precedent), every tap, inside `inTurn(uid)`. The executor refuses a pair that is not two different `ADMIN_IDS` ids (`pairProblem`). Sole admin: the door says so and offers no reason chips.
18. **Linked customer's derived source store** (C2 F11, added beyond P4b): `myProductsService.sourceWarehouseFor`'s DERIVED path skips sold rows at a removed store (lenient); a PIN is kept.
19. **Audit picker**: hidden per spec §4 (+ the tap re-check of C2 F10). C1 m10 (show it when it holds live rows) rejected for now: §4 is binding; put to the orchestrator.
20. **Typed prefix resolution** (C2 F9): Catalogue Entry and the transfer typed hint resolve against the UNFILTERED list, then refuse / preselect nothing when the hit is removed.
21. **Strict reads in unit tests**: `warehouseRegistry._force(set|null)` seam (like `oldRequestGate.forceDays`). Not pinned by the harness (fake sheets answer an empty Settings tab = nothing removed). Pinned by hand in unit files that run an arrival-type executor or the sentinel with NO fake sheets.
22. **Repositories are required at CALL time** inside `warehouseRegistry` / `warehouseRemoval` (smoke `stubModule` replaces cache entries; top-level requires would keep an older module).
23. **Twin key** = `'wh:' + key(aj.name)` computed from the name, never `aj.key` (C1 m8). The executor keeps `aj.key !== key(aj.name)` as a tamper refusal.
24. **"Already done" on a re-run is decided by the request's own mark** `actionJSON.applied` (written by `updateActionJSON` right after the Settings mark), not by the Settings mark alone (C1 m3): a re-run after a lost status write still tells the admins.
25. **One door lock per name** `whr-name:<key>` around the door's last check + raise, for remove AND restore (C1 m6).
26. **`nameProblem` refused on the check card** (C1 m7), and extended: a name holding `,` `;` CR/LF, or a numeric-looking name that `readFresh` would turn into another string (`007`, `1e3`), cannot be removed by the bot.
27. **Markdown**: the door and the cards module are PLAIN text. Every new line that names a store inside an existing MARKDOWN message escapes it with `flowKit.mdEscape` (C2 F8); `arrivedText(name, { md: true })` does it once. Characterization tests use `telegramMarkdown.strict(bot)` and assert nothing refused.
28. **Transfers**: creation check LENIENT inside `transfer-create` (daily work must not stop on a Settings outage; the race is closed by the lock of decision 11); dispatch backstop LENIENT; receipt and reject never refused; goods-back notice on receipt into a removed destination and on every abort that sent rows home (C1 m5).
29. **Readers tripwire**: P4b's design (`scripts/warehouse-readers-scan.js` + test + smoke), plus P4a's flow-private tokens (C2 F12). Lands at the END of S4 (no `TODO-ARRIVE` class).
30. **One smoke section S56** for the whole feature (sub-checks added per step). P4b's and P5's "S56" are the same section.
31. **`rename_warehouse`**: follows §7 (refused only when it names a removed store) + S0's read-before-rename. Spec §6.4's "refuse outright" is put to the orchestrator.
32. **C16 on an unreadable mark**: one finding `… could not be read just now …, so this check did not run …` (counted 1, the nightly DM goes out). The mark read in `runAll` is settled (does not abort the other checks).
33. **Remove/restore cards go to every admin by `notifyAdminsApprovalRequest`** (requester excluded); the closing notice after approval goes to every admin EXCEPT the asker and the approver (they read the requester card / the approve reply, both carrying `result.note`). Reported to the owner (C2 F15).

## 1b. Every critic finding

| Finding | Verdict |
|---|---|
| C1 M1 three `judge` contracts | **adopted**: decision 3; contract test in `warehouseRemovalGuard.test.js` (exact key sets) + executor test passing `aj.name` |
| C1 M2 no default mode | **adopted**: decision 1–2 (mode required, `TypeError` otherwise; unit test) |
| C1 M3 remove executor must hold `transfer-create` | **adopted**: decision 11; concurrency test |
| C1 M4 `arrivalProblem` shapes / per-action read | **adopted**: decision 12; unit test asserts no Settings read for `sell_than`, `sale_bundle`, `return_thans`, `request_payment` with Settings throwing |
| C1 m1 parallel reads miss a request | **adopted**: decision 9 |
| C1 m2 only store counts removed stores | **adopted**: decision 10 |
| C1 m3 rerun after failed status write tells nobody | **adopted**: decision 24 |
| C1 m4 FIX-SETLIST misses schemaMapper + lost update | **adopted**: decision 16 (controller typed cases left: open item) |
| C1 m5 receipt into removed destination not told | **adopted**: decision 28 |
| C1 m6 remove+restore raced | **adopted**: decision 25 |
| C1 m7 `nameProblem` only at write | **adopted**: decision 26 |
| C1 m8 twin trusts `aj.key` | **adopted**: decision 23 |
| C1 m9 Settings class | **adopted**: `'text'` (decision 14) |
| C1 m10 audit hides returned goods | **rejected for now**: spec §4 lists `warehouseAuditFlow` as hidden (binding); open item |
| C1 m11 `formatAction` edits | **adopted**: no `formatAction` edit (decision 13) |
| C1 n1 rename outright | open item (decision 31) |
| C1 n2 fail-open windows | accepted; docs tell the owner to protect the cell |
| C1 n3 house edge cases | accepted; S1 commit message says a waiting employee `add_warehouse` now needs two signatures |
| C1 n4 punctuation variants | accepted; docs line |
| C2 F1 registry API three ways | **adopted**: decision 1 |
| C2 F2 guard shape | **adopted**: decision 3 (P2's shape minus `ok`, plus `unreadable`) |
| C2 F3 card words two owners | **adopted**: decisions 4–7; byte test of the §3 Chinos card with `soldRows: 0` |
| C2 F4 only store | **adopted**: decision 10 |
| C2 F5 arrival table | **adopted**: decision 12; `add_contact` only when it creates a customer; `add`/`add_stock` dropped (no executor branch exists) |
| C2 F6 race transfer creation | **adopted with C1's lock order** (C2's order rejected, evidence in decision 11) |
| C2 F7 APR-OLD test | **adopted**: door test 22 |
| C2 F8 Markdown escaping | **adopted**: decision 27 |
| C2 F9 prefix re-resolve | **adopted**: decision 20 |
| C2 F10 audit stale chip | **adopted**: S4 edit |
| C2 F11 linked derived store | **adopted**: decision 18 |
| C2 F12 two tripwires | **adopted**: decision 29 |
| C2 F13 usageTracker `whr:` | **adopted**: S3 |
| C2 F14 notice unread branch dead; `/revert_packages` | **adopted**: strict read in `tellGoodsBack`; `/revert_packages` open item |
| C2 F15 reportable decisions | listed in §4 Open |

---------------------------------------------------------------------------------------------------

# 2. Interfaces

## 2a. `src/services/warehouseRegistry.js` (S2, new — complete code)

```js
'use strict';
/**
 * WH-R1 (owner, 20-Dec-2026) — the ONE reader and writer of the removed-
 * warehouse mark: Settings WAREHOUSES_REMOVED (names, comma-separated; ; and
 * line breaks read too), compared by key(). Nothing else of a warehouse is
 * ever written by this feature. Shared readers (inventoryRepository.
 * getWarehouses, warehouseFlow.listMergedWarehouses, locationService.allPlaces)
 * are NEVER filtered: call sites filter through pickableIn / markIn.
 * Modes: 'lenient' (screens; a failed read = nothing removed), 'strict'
 * (decisions; 30 s cache, throws on a failed read), 'fresh' (no cache, throws).
 * Repositories are required at call time (smoke stubModule).
 */
const { runExclusive } = require('../utils/asyncMutex');
const logger = require('../utils/logger');

const KEY_NAME = 'WAREHOUSES_REMOVED';
const LOCK = `settings:list:${KEY_NAME}`;
const MODES = new Set(['lenient', 'strict', 'fresh']);
const REMOVED_MARK = ' · removed';
const settingsRepo = () => require('../repositories/settingsRepository');

let _forced = null;                     // test seam: Set | null
function _force(set) { _forced = set ? new Set([...set].map(key)) : null; }

/** NFC, \p{Cf} out, any whitespace (no-break incl.) = one space, trimmed, lower-case. */
function key(name) {
  return String(name == null ? '' : name).normalize('NFC')
    .replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
}
const tidy = (n) => String(n == null ? '' : n).normalize('NFC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();

/** Cell → [{name,key}], first spelling of a key kept. A Number cell (readFresh coerces) is read too. */
function parseCell(cell) {
  const out = []; const seen = new Set();
  for (const part of String(cell == null ? '' : cell).split(/[,;\r\n]+/)) {
    const k = key(part); if (!k || seen.has(k)) continue;
    seen.add(k); out.push({ name: tidy(part), key: k });
  }
  return out;
}
function formatCell(entries) { return entries.map((e) => e.name).join(','); }
/** The set held by a Settings map already read (the guard reads Settings itself). */
function fromSettings(settings) { return new Set(parseCell(settings && settings[KEY_NAME]).map((e) => e.key)); }

function needMode(mode) { if (!MODES.has(mode)) throw new TypeError(`warehouseRegistry: a read needs a mode ('lenient' | 'strict' | 'fresh'), got ${mode}`); }
async function readSettings(mode) {
  needMode(mode);
  const r = settingsRepo();
  if (mode === 'fresh') return r.getAllFresh();
  if (mode === 'strict') return r.getAllStrict();
  return r.getAll();                                   // DEFAULTS on failure → '' → nothing removed
}
/** [{name,key}] as stored. */
async function entries(mode) {
  if (_forced) { needMode(mode); return [..._forced].map((k) => ({ name: k, key: k })); }
  return parseCell((await readSettings(mode))[KEY_NAME]);
}
/** Set<key>. */
async function removedSet(mode) {
  if (_forced) { needMode(mode); return new Set(_forced); }
  return fromSettings(await readSettings(mode));
}
/** Lenient convenience for a SCREEN that hides removed names (order kept). */
async function pickable(list) { return pickableIn(await removedSet('lenient'), list); }

// pure, sync
const isIn = (set, name) => { const k = key(name); return !!k && !!set && set.has(k); };
const pickableIn = (set, list) => (list || []).filter((n) => !isIn(set, n));
const firstIn = (set, names) => (names || []).find((n) => isIn(set, n)) || null;
const markIn = (set, name) => (isIn(set, name) ? REMOVED_MARK : '');
const splitIn = (set, list) => ({ live: pickableIn(set, list), removed: (list || []).filter((n) => isIn(set, n)) });

/** The refusal a door shows when goods would arrive at a removed store. */
function arrivedText(name, { md = false } = {}) {
  const n = md ? require('../utils/flowKit').mdEscape(String(name)) : String(name);
  return `🔒 ${n} was removed. Goods cannot be received there.\nTo use it again: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.`;
}

/** Null, or why the bot cannot record this name as removed. */
function nameProblem(name) {
  const raw = String(name == null ? '' : name);
  if (!key(raw)) return 'The warehouse name is empty.';
  if (/[,;\r\n]/.test(raw)) return `"${raw.replace(/[\r\n]+/g, ' ')}" holds a comma, a semicolon or a line break, so the bot cannot record it as removed. Rename it on the sheet first.`;
  const t = raw.trim();
  if (!Number.isNaN(Number(t)) && String(Number(t)) !== t) return `"${t}" reads as a number on the Settings sheet, so the bot cannot record it as removed. Rename it on the sheet first.`;
  return null;
}

const why = (e) => (e && e.code === 'SHEETS_QUOTA' ? 'Google Sheets is rate-limiting' : (e && e.message) || 'unknown error');

/** Add / take off one name: lock, fresh strict read, write, fresh read that must show it. */
async function writeMark(name, adding) {
  if (adding) { const bad = nameProblem(name); if (bad) return { ok: false, message: `Nothing was changed: ${bad}` }; }
  const k = key(name);
  if (!k) return { ok: false, message: 'Nothing was changed: the warehouse name is empty.' };
  return runExclusive(LOCK, async () => {
    let list;
    try { list = parseCell((await settingsRepo().getAllFresh())[KEY_NAME]); }
    catch (e) { return { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${why(e)}). Tap ✅ Approve again in a minute.` }; }
    const has = list.some((e) => e.key === k);
    if (adding === has) return { ok: true, changed: false };
    const next = adding ? [...list, { name: tidy(name), key: k }] : list.filter((e) => e.key !== k);
    let writeErr = null;
    try { await settingsRepo().set(KEY_NAME, formatCell(next)); } catch (e) { writeErr = e; }
    let after;
    try { after = parseCell((await settingsRepo().getAllFresh())[KEY_NAME]); }
    catch (e) { return { ok: false, unclear: true, message: `It is not known whether ${tidy(name)} was ${adding ? 'marked removed' : 'restored'} (${why(writeErr || e)}). Do not reject. Tap ✅ Approve again in a minute.` }; }
    if (after.some((e) => e.key === k) !== adding) return { ok: false, message: `Nothing was changed: the Settings sheet did not take the change (${writeErr ? why(writeErr) : 'not found after the write'}). Tap ✅ Approve again in a minute.` };
    const lost = list.filter((e) => e.key !== k && !after.some((a) => a.key === e.key));
    if (lost.length) logger.error(`warehouseRegistry: marks lost during a write: ${lost.map((e) => e.name).join(', ')}`);
    return { ok: true, changed: true };
  });
}
const markRemoved = (name) => writeMark(name, true);
const unmark = (name) => writeMark(name, false);

module.exports = {
  KEY_NAME, REMOVED_MARK, key, parseCell, formatCell, fromSettings,
  entries, removedSet, pickable, isIn, pickableIn, firstIn, markIn, splitIn,
  arrivedText, nameProblem, markRemoved, unmark, _force,
};
```
Notes: `set()` takes `settings:set` inside our lock (different key). `unmark` skips `nameProblem` (a removed name never held a comma). Registry mode for each call site: decision 2.

## 2b. `src/services/warehouseRemoval.js` (S2, new; S5 adds `tellGoodsBack`)

Exports: `judge`, `judgeFrom`, `readAll`, `requestNamesStore`, `holdingsByStore`, `openFor`, `pairProblem`, `arrivalProblem`, `applyApproved`, `AFTER_APPLY_HINT`, `TRANSFER_ACTIONS`, `WH_NAME_ACTIONS`, `_internals` (+ S5 `tellGoodsBack`). All repositories required inside functions.

```js
const TRANSFER_ACTIONS = new Set(['transfer_stock', 'transfer_than', 'transfer_package', 'transfer_batch']);
const WH_NAME_ACTIONS = new Set(['add_warehouse', 'rename_warehouse', 'remove_warehouse', 'restore_warehouse']);
const AFTER_APPLY_HINT = 'Tap ✅ Approve again: the change is already written, so it only closes the request.';
const SHEETS = ['ApprovalQueue', 'Inventory', 'CatalogStock', 'Users', 'Departments', 'Customers', 'Settings', 'PendingUsers'];
```

### `readAll()` — strict fresh reads; ApprovalQueue first
```js
async function readAll() {
  const failed = []; const data = {};
  try { data.pending = await require('../repositories/approvalQueueRepository').getAllPending(); }
  catch (_) { failed.push('ApprovalQueue'); }
  const inv = require('../repositories/inventoryRepository');
  const reads = {
    Inventory: async () => {
      const raw = await require('../repositories/sheetsClient').readRange('Inventory', 'A2:W');
      const all = raw.map((r, i) => inv.parseRow(r, i + 2));
      return { rows: all.filter((r) => r.packageNo || r.design), blank: all.filter((r) => !(r.packageNo || r.design) && r.warehouse) };
    },
    CatalogStock: async () => { const c = require('../repositories/catalogStockRepository'); c.invalidateCache(); return c.getAllStrict(); },
    Users: async () => { const u = require('../repositories/usersRepository'); u.invalidateCache(); return u.getAll(); },
    Departments: async () => { const d = require('../repositories/departmentsRepository'); d.invalidateCache(); return d.getAll(); },
    Customers: async () => { const c = require('../repositories/customersRepository'); c.invalidateCache(); return c.getAll(); },
    Settings: async () => require('../repositories/settingsRepository').getAllFresh(),
    PendingUsers: async () => require('../repositories/pendingUsersRepository').getAllStrict(),
  };
  const names = Object.keys(reads);
  const res = await Promise.allSettled(names.map((n) => reads[n]()));
  res.forEach((r, i) => { if (r.status === 'fulfilled') data[names[i]] = r.value; else failed.push(names[i]); });
  return { data, failed };
}
```
Builder: verify `departmentsRepository.invalidateCache` and `catalogStockRepository.invalidateCache` exist (P2 says yes); if a repository has no `invalidateCache`, call its uncached read.

### `judge(name, { exceptRequestId = '' } = {})`
```js
async function judge(name, { exceptRequestId = '' } = {}) {
  if (typeof name !== 'string') throw new TypeError('warehouseRemoval.judge(name: string, { exceptRequestId })');
  const reg = require('./warehouseRegistry'); const k = reg.key(name);
  const { data, failed } = await readAll();
  if (failed.length) return { unreadable: true, name, key: k, failed, blocked: true, blockers: [], facts: null, spellings: [] };
  return judgeFrom({ name, key: k, exceptRequestId,
    rows: data.Inventory.rows, blank: data.Inventory.blank, pending: data.pending, catalogue: data.CatalogStock,
    users: data.Users, departments: data.Departments, customers: data.Customers, settings: data.Settings,
    linked: data.PendingUsers, adminIds: (require('../config').access.adminIds || []).map((x) => String(x).trim()) });
}
```

### `judgeFrom(d)` — pure (P2's design, with decisions 8–10)
```
K = reg.key; at = (w) => K(w) === d.key; removed = reg.fromSettings(d.settings)
here = rows.filter(at warehouse); live = here.filter(status !== 'sold')
  (parseRow lower-cases + trims status; empty → 'available')
shelf = live.filter(status==='available'); road = live.filter(status==='in_transit'); unusual = rest of live
blankLive = blank.filter(at warehouse && status !== 'sold')
roster = unitDisplayService.buildBaleRoster(rows)
qty(rs) = unitDisplayService.formatQty(rs.map(r => ({...r, warehouse: d.key})), { holding:true, roster, empty:'' })
transfers: for p of pending (skip p.requestId === exceptRequestId):
   aj = p.actionJSON; unreadable when !aj || typeof aj!=='object' || Array.isArray(aj) || !aj.action  → unreadableReqs.push(ref)
   TRANSFER_ACTIONS: from=K(aj.from||aj.fromWarehouse), to=K(aj.to||aj.toWarehouse||aj.warehouse);
        if from or to === key → transfers.push({ ref: shortTransferRef(p.requestId), toHere: to===key, onRoad: aj.stage==='in_transit' })
   else requestNamesStore(aj, key) → requests.push(shortRequestRef(p.requestId))
books: cat = catalogue.filter(at warehouse); booksInOffice = Σ max(0,in_office_qty); booksOut = Σ max(0,with_customers_qty)+max(0,with_marketers_qty)
people: admins = Set(adminIds); byId = group users.filter(auth.isActiveRow) by user_id
   skip if admins.has(id) || rows.some(auth.isSheetAdminRow)
   liveKeys = Set(rows.flatMap(u=>u.warehouses).map(K).filter(Boolean).filter(k => !removed.has(k) || k === key))
   if !liveKeys.has(key) continue; liveKeys.size===1 → onlyStore.push(name) else employees++
departments = departments.filter(active && d.warehouses.some(at)).length
branchKeys = keys of settings matching /^BRANCH_WAREHOUSES\./i whose CSV some(at)
customers = customers.filter(c => !customersRepository.isHusk(c) && (c.stores||[]).some(at)).length
linkedPinned = linked.filter(status==='linked' && at(pinned_warehouse)).length
soldRows = here.length - live.length
spellings = distinct tidy texts with key===d.key from rows, blank, CSV(settings.WAREHOUSE_LIST), catalogue warehouses, minus d.name (exact)
blockers, in this order (lines exactly as below):
  shelf    `🔒 ${qty(shelf)} on the shelf`
  road     `🔒 ${qty(road)} on the road` + (roadTransfers = transfers.filter(toHere && onRoad)) ? ` (transfer ${refs})` / ` (transfers ${a, b})`
  unusual  `🔒 1 row with an unusual status` / `🔒 N rows with an unusual status`
  blank    `🔒 1 row with no bale number or design (row 812)` / `🔒 N rows with no bale number or design (rows 812, 813 and 900)` (5 numbers, then `and N more`)
  transfer `🔒 Open transfer 18Dec·02` / `🔒 Open transfers a, b` — transfers NOT already named on the road line
  requests `🔒 1 waiting request names it: R-4F72` / `🔒 N waiting requests name it: R-4F72, R-9A01` — readable refs then unreadable refs; at most 6 refs then `, and N more`
  books    `🔒 1 catalogue book is counted there` / `🔒 N catalogue books are counted there`
  only_store `🔒 ${name}'s only store is ${d.name}` (≤5 lines, then `🔒 and N more people have it as their only store`)
  name     `🔒 ${reg.nameProblem(d.name)}`  (decision 26)
return { unreadable:false, name:d.name, key:d.key, blocked: blockers.length>0, blockers, spellings,
         facts: { shelf, road, unusualRows, blankRows, transfers, requests, booksInOffice, booksOut, onlyStore,
                  employees, customers, departments, branchKeys, linkedPinned, soldRows, removed: removed.has(d.key) } }
```
`nameOf(rows)` = first non-empty `name`, else `user_id`. `shortRequestRef`/`shortTransferRef` from `approvalCards` (lazy require).

### `requestNamesStore(aj, key)` — pure (P2, verbatim)
```js
function requestNamesStore(aj, key) {
  if (!key || !aj || typeof aj !== 'object') return false;
  const K = require('./warehouseRegistry').key;
  const hit = (v) => typeof v === 'string' && K(v) === key;
  const each = (list, f) => (Array.isArray(list) ? list : []).some((x) => x && f(x));
  const strs = (list) => each(list, (x) => (typeof x === 'string' ? hit(x) : hit(x.warehouse) || hit(x.name)));
  return hit(aj.warehouse) || hit(aj.from) || hit(aj.to) || hit(aj.toWarehouse) || hit(aj.fromWarehouse)
    || hit(aj.returnWarehouse)
    || !!(aj.filters && typeof aj.filters === 'object' && hit(aj.filters.warehouse))
    || each(aj.items, (x) => hit(x.warehouse)) || each(aj.bales, (x) => typeof x === 'object' && hit(x.warehouse))
    || each(aj.returnItems, (x) => hit(x.warehouse))
    || each(aj.counts, (x) => hit(x.place)) || each(aj.holdings, (x) => hit(x.place)) || each(aj.inbound, (x) => hit(x.place))
    || strs(aj.warehouses) || strs(aj.stores)
    || (WH_NAME_ACTIONS.has(aj.action) && (hit(aj.name) || hit(aj.oldName) || hit(aj.newName)));
}
```
`name` counts only for the four warehouse actions (a customer called "Chinos" never blocks). `revert_sale_bundle` names no store (decided; it never blocks).

### `holdingsByStore(rows)` (pure) → `Map<key, { name, spellings, shelf:{bales,thans}, road:{bales,thans}, live }>` — the door's chips (same roster rule).

### `openFor(key, pending, { exclude } = {})` (pure)
First pending row whose `actionJSON.action` ∈ {remove_warehouse, restore_warehouse}, `requestId !== exclude`, and `key(actionJSON.name) === key` → `{ requestId, action, user, createdAt }` | null.

### `pairProblem(askerId, approverId, verb /* 'removal' | 'restore' */)`
```js
function pairProblem(askerId, approverId, verb) {
  const admins = (require('../config').access.adminIds || []).map((x) => String(x).trim());
  const a = String(askerId || '').trim(); const b = String(approverId || '').trim();
  if (!a || !admins.includes(a)) return `Nothing was changed: the person who asked for this warehouse ${verb} is not on the bot's own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list asks again.`;
  if (!b || a === b || !admins.includes(b)) return `Nothing was changed: a warehouse ${verb} needs a second admin from the bot's own admin list (Railway ADMIN_IDS).`;
  return null;
}
```

### `arrivalProblem(aj)` — the table

| Action | Field(s) | Refusal `message` (`<W>` = the name as the request holds it) |
|---|---|---|
| `receive_goods` | `warehouse` | `🔒 <W> was removed, so nothing was received. ❌ Reject this request, or restore the warehouse first (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse) and approve again.` |
| `bulk_receive_goods` | `warehouse` (`runBulkReceive` writes `warehouse: aj.warehouse` for every row) | same |
| `set_unit_display` | `warehouse` | `🔒 <W> was removed, so its display unit is not changed. ❌ Reject this request, or restore the warehouse first.` |
| `add_user` | `warehouses[]` | `Nothing was changed: <W> was removed as a warehouse. ❌ Reject this request and add the person again without it.` |
| `add_contact` | `stores[]`, only when `(aj.destination \|\| (aj.type === 'customer' ? 'customer' : 'contact')) === 'customer'` | `Nothing was created: the store on this request, <W>, was removed. ❌ Reject it and add the customer again with another store, or place them later.` |
| `catalog_entry` | `counts[].place`, `holdings[].place`, `inbound[].place` | `Nothing was saved: <W> was removed (lines 3, 7). ❌ Reject this entry and send it again without those lines.` (` (lines …)` only when `.line` known) |
| `catalog_return` | `returnWarehouse` | `Nothing was changed: the catalogues would return to <W>, which was removed. ❌ Reject this return and raise it again to another place.` |
| `add_warehouse` | `name` | `Nothing was changed: <W> was removed as a warehouse. ❌ Reject this request and use ↩️ Restore a removed warehouse (🏭 Warehouses → ➖ Remove Warehouse).` |
| `rename_warehouse` | `oldName`, `newName` | `Nothing was changed: <W> was removed as a warehouse, so nothing is renamed. ❌ Reject this request.` |
| unreadable mark (any row above) | — | `Nothing was changed: the list of removed warehouses could not be read just now. Tap ✅ Approve again in a minute.` |

NEVER in the table: `return_*`, `revert_sale_bundle`, `sale_bundle` (QTA-2 restart), every sale, `edit_bale`, `switch_bales`, `catalog_supply`, `catalog_loan`, `transfer_*` (no executor branch), `remove_warehouse`, `restore_warehouse`.

```js
const ARRIVAL = {
  receive_goods: (aj) => [aj.warehouse], bulk_receive_goods: (aj) => [aj.warehouse], set_unit_display: (aj) => [aj.warehouse],
  add_user: (aj) => (Array.isArray(aj.warehouses) ? aj.warehouses : []),
  add_contact: (aj) => ((aj.destination || (aj.type === 'customer' ? 'customer' : 'contact')) === 'customer' && Array.isArray(aj.stores) ? aj.stores : []),
  catalog_entry: (aj) => [...(aj.counts || []), ...(aj.holdings || []), ...(aj.inbound || [])].map((x) => x && x.place),
  catalog_return: (aj) => [aj.returnWarehouse], add_warehouse: (aj) => [aj.name], rename_warehouse: (aj) => [aj.oldName, aj.newName],
};
async function arrivalProblem(aj) {
  const pick = ARRIVAL[aj && aj.action]; if (!pick) return null;             // no read
  const reg = require('./warehouseRegistry');
  let names; try { names = pick(aj).filter((n) => typeof n === 'string' && reg.key(n)); } catch (_) { names = []; }
  if (!names.length) return null;                                              // no read
  let removed;
  try { removed = await reg.removedSet('strict'); }
  catch (_) { return { message: 'Nothing was changed: the list of removed warehouses could not be read just now. Tap ✅ Approve again in a minute.' }; }
  const hit = reg.firstIn(removed, names); if (!hit) return null;
  return { message: WORDS[aj.action](hit, aj) };                              // table above; catalog_entry collects .line of every hit place
}
```

### `applyApproved({ requestId, aj, requestedBy, approvedBy, pending })`
```js
async function applyApproved({ requestId, aj, requestedBy, approvedBy, pending }) {
  const reg = require('./warehouseRegistry'); const cards = require('./warehouseRemovalCards');
  const removing = aj.action === 'remove_warehouse'; const verb = removing ? 'removal' : 'restore';
  const name = String(aj.name || '').trim(); const k = reg.key(name);
  const refuse = (message) => ({ ok: false, message });
  if (!k) return refuse('Nothing was changed: the request names no warehouse.');
  if (aj.key && aj.key !== k) return refuse('Nothing was changed: the request was altered (its name and key differ). Reject it.');
  const pair = pairProblem(requestedBy, approvedBy, verb); if (pair) return refuse(pair);
  const done = (wrote) => ({ ok: true, note: cards.closingNote(aj, { wrote }), tell: wrote });
  const stamp = async () => {                                                  // decision 24
    try { await require('../repositories/approvalQueueRepository').updateActionJSON(requestId, { applied: { at: new Date().toISOString(), by: String(approvedBy) } }); }
    catch (e) { require('../utils/logger').warn(`WH-R1 ${requestId}: applied mark not written: ${e.message}`); }
    try { await require('../repositories/auditLogRepository').append(removing ? 'warehouse_removed' : 'warehouse_restored',
      { requestId, name, key: k, reason: aj.reason || '', reasonCode: aj.reasonCode || '', requestedBy, approvedBy, facts: aj.facts || null }, approvedBy); }
    catch (e) { require('../utils/logger').warn(`WH-R1 ${requestId}: audit not written: ${e.message}`); }
  };
  let now;
  try { now = await reg.removedSet('fresh'); }
  catch (e) { return refuse(`Nothing was changed: the list of removed warehouses could not be read just now (${e.message}). Tap ✅ Approve again in a minute.`); }
  if (removing === now.has(k)) return done(!!aj.applied);                    // already in the wanted state

  if (!removing) {
    const other = openFor(k, pending, { exclude: requestId });
    if (other) return refuse(`Nothing was changed: another request for ${name} is waiting (${shortRequestRef(other.requestId)}). Decide that one first.`);
    const u = await reg.unmark(name); if (!u.ok) return refuse(u.message);
    await stamp(); return done(true);
  }
  const mutex = require('../utils/asyncMutex');
  return mutex.runExclusive('transfer-create', () => mutex.runExclusive('bulk_receive_goods', async () => {
    const v = await judge(name, { exceptRequestId: requestId });
    if (v.unreadable) return refuse(`Nothing was changed: the ${listSheets(v.failed)} could not be read just now. Tap ✅ Approve again in a minute.`);
    if (v.blocked) return refuse(`Nothing was changed: ${name} is still in use: ${v.blockers.map((b) => b.line.replace(/^🔒 /, '')).join(' · ')}. Reject this request, or approve it again once that is finished.`);
    const m = await reg.markRemoved(name); if (!m.ok) return refuse(m.message);
    await stamp(); return done(true);
  }));
}
```
`listSheets(['Inventory'])` → `Inventory sheet`; two → `Inventory and Users sheets`; three+ → `Inventory, Users and Customers sheets` (shared with the cards module's unreadable line).

## 2c. Request payloads (raised through `approvalGate.raise`, tap only, never in the intentParser enum)

- `remove_warehouse`: `{ action:'remove_warehouse', name, key, reason, reasonCode, facts }` — `reason` ∈ `Added by mistake | Closed | Duplicate name`, `reasonCode` ∈ `mistake | closed | duplicate`, `facts` = `verdict.facts` at Send (frozen; "Checked when it was asked"). Executor adds `applied: { at, by }`.
- `restore_warehouse`: `{ action:'restore_warehouse', name, key }` (+ `applied`).
- `name` = the spelling shown on the chip (remove) / as stored in the mark (restore); `key` = `warehouseRegistry.key(name)`.

## 2d. `whr:` callbacks (S3; every tap: ADMIN_IDS → private chat → session → newest card → index re-resolve)

| data | session | does |
|---|---|---|
| `whr:start` | entry | new session → pick list |
| `whr:rs` | entry | new session → restore list (from the pick screen and Add Warehouse) |
| `whr:pg:<n>` / `whr:rpg:<n>` | yes | page of remove / restore list (re-read, same message) |
| `whr:p:<i>` | yes | pick `session.groups[i]` → refused / check / waiting / gone |
| `whr:rp:<i>` | yes | pick `session.removed[i]` → restore check / waiting / gone |
| `whr:why:<m\|c\|d>` | step `check`/`send` | reason → send card (mints `session.requestId` if none) |
| `whr:send` | step `send` | remove: re-check and raise |
| `whr:rsend` | step `restore_check` | restore: re-check and raise |
| `whr:back` | yes | check/refused/waiting/gone → pick; send → check; restore_check → restore list |
| `whr:retry` | yes | redraw `session.failedStep` |
| `whr:cancel` | any | `❌ Cancelled. Nothing was changed.` + `[🏠 Back to menu → act:__back__]`, session cleared |
| `whr:noop` | entry | answer silently |

Toasts: `Admin only.` (show_alert) · `➖ Remove Warehouse opens in your private chat with the bot.` · `This screen has expired. Open ➖ Remove Warehouse again.` (+ strip buttons) · `That card is an older one. Use the card at the bottom.` (+ strip buttons) · `That chip belongs to an earlier list. Pick again.` (+ redraw) · `Already sending…`. Longest callback `whr:rpg:<n>` < 64 bytes.

## 2e. Words (all PLAIN text; footer row F = `[⬅ Back to Warehouses → act:__hub__:warehouses] [🏠 Menu → act:__back__]` from `menuNav.hubAndMenuFooterRow('warehouses','Warehouses')`)

**Hub** (registry order; two a row by the hub builder): `[🏭 Add Warehouse] [🏭 Manage Warehouses]` / `[➖ Remove Warehouse] [📐 Display Units]`.

**S-PICK** (§3, word for word):
```
➖ Remove a warehouse
Nothing is deleted. Goods, sales and reports stay as they are.
```
(+ `\npage 1 of 2` when pages > 1). Chips two a row, eight a page, `whr:p:<abs index>` → `navRow` → `[↩️ Restore a removed warehouse (N)] → whr:rs` only when N > 0 → F. Order: groups with `live === 0` first A–Z (en, case-insensitive), then the rest A–Z. Chip = `cards.chipLabel(g)`: `<name> · 730B` | `<name> · 201B + 4t` | `<name> · 3B on the road` | `<name> · in use` | `<name> · empty`; name shortened (never the count) to fit 60 chars. None: `➖ Remove a warehouse\nNo warehouse to remove.` + restore row (if N) + F.

**S-REFUSED** (§3 example word for word):
```
➖ Remove <name>: not possible yet
<blocker lines>
<closing sentence>
```
closing: `acts` = goods (shelf|road|unusual|blank) → `Move the goods out with 🚚 Transfer Stock`; books → `move the catalogue books with 🗂 Manage Catalog Stock`; only_store → `give them another store in 👥 Manage Users`; name → `rename it on the sheet`. `work` = transfer|requests|road-with-transfer. acts empty → `Finish these first.`; else `acts.join(', ')` + (work ? ` and finish these first.` : ` first.`); first letter upper-cased. Keyboard `[⬅ Back → whr:back] [🏠 Menu → act:__back__]`.

**S-CHECK** (§3 example word for word):
```
➖ Remove <name>?
✅ No goods on the shelf or on the road
✅ No waiting request names it
✅ No catalogue books                         ← `✅ No catalogue books in the office` when booksOut > 0
📒 Past sales from it stay in every report    ← ALWAYS
👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)   ← parts > 0 only; `1 employee` / `1 customer`; dropped when both 0
🔗 1 linked person is pinned to it (their record is not changed)                    ← linkedPinned > 0 (`N linked people are pinned …`)
📚 3 catalogue books given from there are still out; they can be returned to another place   ← booksOut > 0 (`1 catalogue book … is still out`)
⚙️ Also listed by: 1 department, 1 branch setting (not changed)                     ← either > 0
✏️ Also written as: LAGOS · lagos             ← spellings (≤ 4)

Why?
```
Keyboard `[Added by mistake → whr:why:m] [Closed → whr:why:c] [Duplicate name → whr:why:d]` / `[⬅ Back → whr:back] [❌ Cancel → whr:cancel]`. Sole admin: `Why?` → `🔒 A second admin must approve this, and you are the only admin. Nothing can be sent.`, no reason row.

**S-SEND**: S-CHECK with `Why?` → `Reason: <label>`; keyboard `[✅ Send for approval → whr:send]` / `[⬅ Back] [❌ Cancel]`. A raise error adds `⚠️ Could not send: <e.message>. Nothing was sent. Tap ✅ Send for approval again.` above `Reason:` (same requestId).

**S-RESTORE-PICK**: `↩️ Restore a removed warehouse\nIt comes back where goods arrive and where a store is assigned.` · chips (mark's names A–Z, two a row, eight a page, `whr:rp:<i>`, `whr:rpg:<n>`) · `[➖ Remove a warehouse → whr:start]` · F. Empty: `↩️ Restore a removed warehouse\nNo warehouse is removed.` + `[➖ Remove a warehouse]` + F.

**S-RESTORE-CHECK**: `↩️ Restore <name>?\nIt comes back where goods arrive and where a store is assigned.\nNothing else changes: its goods, sales and records were never touched.` · `[✅ Send for approval → whr:rsend]` / `[⬅ Back] [❌ Cancel]` (sole admin: the 🔒 line, no send).

**S-SENT** (on the flow message, session cleared after): `⏳ Sent for approval · R-4F72` (or `⏳ Already sent for approval · R-4F72`) / `➖ Remove Chinos · Added by mistake` (restore `↩️ Restore Chinos`) / `One other admin approves. Nothing changes until then, and the checks run again at approval.` / `⚠️ The card reached no other admin. They can approve it in 🛂 Approvals → 🏭 Warehouse & labels.` (only when sent 0). Keyboard `approvalGate.receiptRow(id)` + `[🏠 Menu → act:__back__]`.

**S-WAITING**: `⏳ A request for <name> is already waiting · R-4F72` / `➖ Remove · asked by Musa · 2h ago` (`↩️ Restore · …`) / `One request at a time for one warehouse.` Keyboard: own → `receiptRow(id)`; another admin's → `[✅ Approve → approve:<id>] [❌ Reject → reject:<id>]`; then `[⬅ Back] [🏠 Menu]`.

**S-GONE**: `➖ Remove <name>\nℹ️ <name> is already removed. Nothing to do.` · `↩️ Restore <name>\nℹ️ <name> is not removed any more. Nothing to do.` · `ℹ️ <name> is not in the list any more.`; `[⬅ Back] [🏠 Menu]`.

**S-FAILED**: `➖ Remove a warehouse` (or `↩️ Restore a removed warehouse`) / `⚠️ Could not read the <Inventory sheet | Inventory and Users sheets | …> just now. Nothing was changed.` / `Tap 🔄 Try again in a minute.` · `[🔄 Try again → whr:retry]` · F.

**Admin card** (`cards.adminCard(aj, { decided })`, through `approvalCards.buildCardFromActionJSON`):
```
➖ Remove warehouse — Chinos
Reason: Added by mistake
Checked when it was asked:
✅ No goods on the shelf or on the road
✅ No waiting request names it
✅ No catalogue books
📒 Past sales from it stay in every report
👥 / 🔗 / 📚 / ⚙️ / ✏️ lines as on the check card (from aj.facts)
Nothing is deleted: goods, sales and reports stay as they are.
The checks run again when you approve: if anything has changed, nothing is removed.   ← not when decided
```
restore: `↩️ Restore warehouse — Chinos\nIt comes back where goods arrive and where a store is assigned.\nNothing else changes: its goods, sales and records were never touched.`

**Closing note** (`cards.closingNote(aj, { wrote })`, = `result.note`): remove `🏭 Chinos is removed. It is hidden where goods arrive or a store is assigned; its goods, sales and records stay as they were. ↩️ Restore brings it back.` · restore `🏭 Chinos is restored. It is offered again where goods arrive and where a store is assigned.` · already (not this request's write) `🏭 Chinos was already removed. Nothing was written.` / `🏭 Chinos was not removed. Nothing was written.`

**Notice to the other admins** (`cards.noticeText(aj, { ref, askerName, approverName })`, `afterClosed`, only when `tell`): `➖ Warehouse Chinos removed · R-4F72\nReason: Added by mistake\nAsked by Krishna · approved by Musa\nNothing was deleted. ↩️ Restore in 🏭 Warehouses brings it back.` · `↩️ Warehouse Chinos restored · R-4F72\nAsked by Krishna · approved by Musa`.

**Add Warehouse, removed name** (Markdown; name has passed `NAME_RE`): admin `⚠️ *Chinos* was removed.\nTo bring it back, use ↩️ Restore: two admins approve it.` + `[↩️ Restore a removed warehouse → whr:rs]`; employee `⚠️ *Chinos* was removed.\nAn admin can bring it back with ↩️ Restore in 🏭 Warehouses.`; both + `[🔄 Try again → wh:retry]` + cancel row. Read failure: `Could not check the removed warehouses just now. Nothing was sent. Tap 🔄 Try again in a minute.`

**Other doors**: picker toast `🔒 <W> was removed. Pick another warehouse.` · transfer at Send `⚠️ Nothing was sent: <W> was removed. Pick another warehouse.` · dispatch `🔒 <W> was removed. This transfer cannot be dispatched: ❌ Decline it, or restore <W> first.` · Manage Users tick `<W> was removed. It cannot be given to anyone.` · Save `⚠️ Nothing was saved: <W> was removed. Open the list again.` / `⚠️ Nothing was saved: the warehouse list could not be checked just now. Tap 💾 Save again.` · CMS add `⚠️ Nothing was added: <W> was removed.` / `⚠️ Nothing was added: the warehouse list could not be checked just now. Try again.` · catalogue return none open `No place to return to is open. Restore one first.` · Catalogue Entry reason `place "<x>" was removed` · Add Contact `🏙 That store was removed. Pick another one, or place later.` · Add Employee submit `<W> was removed as a warehouse. Untick it and submit again.` / `The warehouse list could not be checked just now. Nothing was sent. Tap ✅ Submit again.` · web pin 422 `"<W>" was removed as a warehouse. Pick another one, or Auto.`, 503 `The warehouse list could not be checked just now. Nothing was changed. Try again.` · audit `⚠️ <W> was removed, so it is not audited. Restore it first (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse).` · Manage Warehouses `\n\n➖ Removed (N): A · B\n_Hidden where goods arrive or a store is assigned. Their sales stay in every report._`.

**Goods-back notice** (S5): `⚠️ Goods are back at a removed warehouse: Chinos` / `Why: a return was approved (R-4F72).` / `Chinos now holds 1B + 3t on the shelf.` (left out when Inventory cannot be re-read) / `Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.` Why lines: returns `a return was approved (R-…)`; `revert_sale_bundle` `a sale was reverted (R-…)`; `sale_bundle` `a half-done sale was restarted (R-…)`; `transfer_stock` `transfer 20Dec·02 was rejected and its bales went back`; `transfer_receipt` `transfer 20Dec·02 was received there`.

**C16**: title `No stock at a removed warehouse`; finding `<name> (written "CHINOS" and "Chinos") is removed but holds 1B + 3t on the shelf · 2B on the road to it · 1 row with an unusual status ("damaged") — rows 12, 13, …. Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore).`; unreadable `The list of removed warehouses (Settings WAREHOUSES_REMOVED) could not be read just now (<why>), so this check did not run. Run 🩺 Data Health again in a minute.`

---------------------------------------------------------------------------------------------------

# 3. Steps

Each step: one commit, `npm test`, `npm run smoke` green, `npm run lint` 0 errors at its end. Tests use made-up names only and zero credentials.

## S0 FIX-SETLIST — a failed Settings read never rewrites a Settings list

**Change `src/repositories/settingsRepository.js`**
- Anchor `module.exports = { getAll, getAllStrict, set, ensureRow, invalidateCache, ensureHeader, DEFAULTS };` → add `getAllFresh: readFresh,`. JSDoc above `async function readFresh()`: `/** No cache; throws when the sheet cannot be read; refreshes the cache. FIX-SETLIST / WH-R1. */`.

**Change `src/services/inventoryService.js`** — one private helper near `paymentApproverPair` (grep `function paymentApproverPair`):
```js
/** FIX-SETLIST — read → change → write ONE Settings list on a fresh strict read, under one lock per key.
 *  change(settings) returns { value } to write, { refuse } to stop, or nothing to write nothing. */
async function withSettingsList(key, change) {
  const settingsRepo = require('../repositories/settingsRepository');
  return mutex.runExclusive(`settings:list:${key}`, async () => {
    let settings;
    try { settings = await settingsRepo.getAllFresh(); }
    catch (e) { return { refuse: { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${e && e.code === 'SHEETS_QUOTA' ? 'Google Sheets is rate-limiting' : (e && e.message) || 'unknown error'}). Tap ✅ Approve again in a minute.` } }; }
    const out = (await change(settings)) || {};
    if (typeof out.value === 'string') await settingsRepo.set(key, out.value);
    return out;
  });
}
```
- `add_bank` (anchor `} else if (aj.action === 'add_bank') {`): body becomes `const r = await withSettingsList('BANK_LIST', (all) => { …same parse, dedupe, normalize…; if dup return { refuse: { ok:false, message:`Bank "${entry}" already exists.` } }; banks.push(entry); return { value: banks.join(',') }; }); if (r.refuse) return r.refuse;` (the `Bank name missing.` check stays before the call).
- `remove_bank`: same shape; `not found` → `{ refuse }`.
- `add_warehouse` (anchor `const allS = await settingsRepo3.getAll();`): wrap read+dedup+push+set in `withSettingsList('WAREHOUSE_LIST', …)`; the Inventory read anchor `try { fromInv = await inventoryRepository.getWarehouses(); } catch (_) { /* repo unavailable */ }` → `try { fromInv = await inventoryRepository.getWarehouses(); } catch (e) { return { refuse: { ok: false, message: `Nothing was changed: the stock sheet could not be read to check the name (${e.message}). Tap ✅ Approve again in a minute.` } }; }` (inside the change callback).
- `rename_warehouse`: right after `if (!oldName || !newName) return …` insert a pre-read `let pre; try { pre = await require('../repositories/settingsRepository').getAllFresh(); } catch (e) { return { ok:false, message:`Nothing was changed: the Settings sheet could not be read (${e.message}). Tap ✅ Approve again in a minute.` }; }` (nothing renamed on an unreadable sheet); the mirror block `try { const settingsRepo4 = …; const allS = await settingsRepo4.getAll(); …` → `try { await withSettingsList('WAREHOUSE_LIST', (allS) => { …same idx logic…; return idx >= 0 ? { value: existing.join(',') } : null; }); } catch (_) {}`.
- `set_unit_display` (anchor `await unitDisplayService.setWarehouseMode(aj.warehouse, aj.mode);`) → `try { await unitDisplayService.setWarehouseMode(aj.warehouse, aj.mode); } catch (e) { return { ok: false, message: `Nothing was changed: the display unit could not be saved (${e.message}). Tap ✅ Approve again in a minute.` }; }`.

**Change `src/services/unitDisplayService.js` `setWarehouseMode`** — anchor `const settings = await settingsRepository.getAll();` → wrap the read+compute+set in `require('../utils/asyncMutex').runExclusive('settings:list:THAN_VISIBILITY_WAREHOUSES', async () => { const settings = await settingsRepository.getAllFresh(); …; await settingsRepository.set(…); })` (throws on a failed read).

**Change `src/services/schemaMapper.js`** — anchor `const all = await settingsRepo.getAll();\n      if (!all.BANK_LIST) {` → `const all = await settingsRepo.getAllStrict();` (a throw lands in the existing catch `SchemaMapper: could not seed BANK_LIST —`).

**Change `scripts/smoke.js`** — S16.6 and S16.9 settings stubs (anchor `getAll: async () => ({ WAREHOUSE_LIST: '' }),`) add `getAllStrict: async () => ({ WAREHOUSE_LIST: '' }), getAllFresh: async () => ({ WAREHOUSE_LIST: '' }),`. Re-run smoke; any other section that runs `add_bank`/`remove_bank`/`set_unit_display` with a `{getAll,set}` stub gains `getAllFresh` the same way.

**Change `test/unit/services/unitDisplayService.setMode.test.js`** — anchor `settingsRepository.getAll = async () => ({ THAN_VISIBILITY_WAREHOUSES: current });` → also stub `settingsRepository.getAllFresh` the same (restore it in the test's finally/after).

**Tests (new)**
- `test/unit/repositories/settingsFresh.test.js`: `getAllFresh reads the sheet with a warm cache` (fake `readRange` counts: `getAllStrict()`×2 = 1 read, then `getAllFresh()` = 2) · `getAllFresh throws when the read fails` · `getAllFresh refreshes the cache` (a following `getAll()` makes no read).
- `test/unit/services/settingsListWrites.test.js` (controller harness `installFakeSheets`, `readRange` wrapped to throw for `Settings`; `invalidateCache()` before each; each case seeds one ApprovalQueue row and calls `inventoryService.executeApprovedAction(id, ADMIN)`): `add_bank with Settings unreadable writes nothing and stays pending` (before: BANK_LIST = the one bank) · `add_bank reads fresh: a hand edit inside the cache window is kept` · `remove_bank unreadable → "could not be read"` · `add_warehouse unreadable Settings → WAREHOUSE_LIST untouched` · `add_warehouse unreadable Inventory → refused` · `rename_warehouse unreadable Settings → Inventory column I unchanged` · `set_unit_display unreadable → THAN_VISIBILITY_WAREHOUSES unchanged` · `two add_warehouse approvals at once keep both names` (concurrent `executeApprovedAction` on two rows) · `happy paths unchanged` (append; `/already exists/`).
- `test/unit/services/schemaMapperBankSeed.test.js` (or a case in an existing schemaMapper test if one stubs Settings): a failed Settings read at boot writes no `BANK_LIST`.

Green: whole suite + smoke.

## S1 WH-ADD2 — `add_warehouse` needs two admins

**Change `src/risk/evaluate.js`** — `DUAL_ADMIN_ACTIONS`, anchor (the last entries) `'switch_bales',\n];` inside `const DUAL_ADMIN_ACTIONS = [` → before `];`:
```js
  // WH-ADD2 (owner, 20-Dec-2026: "Add Warehouse moves to two admins as well") — an employee's request needs two admins; an admin's own needs one other admin.
  'add_warehouse',
```
Nothing else in the file.

**Change `src/flows/warehouseFlow.js`** — helper `function approverWords(userId) { return auth.isAdmin(userId) ? 'one other admin (you cannot approve your own)' : 'two admins'; }`; anchors:
- `'_Will be queued for 2nd-admin approval — your submit cannot self-approve._'` → `` `_Will be queued for approval by ${approverWords(userId)}._` `` (check the function has `userId` in scope; it is `render`'s caller — pass it).
- `_On submit: queued for 2nd-admin approval. Once approved,` → `_On submit: queued for approval by ${approverWords(userId)}. Once approved,`.
- `• Approver: 2nd admin (you cannot self-approve)` → `• Approver: ${approverWords(userId)}`.

**Change `scripts/smoke.js` S16.7** — assertion becomes `risk.ALWAYS_APPROVAL_ACTIONS.includes('add_warehouse') && risk.DUAL_ADMIN_ACTIONS.includes('add_warehouse') && risk.requiredAdminApprovals({ action:'add_warehouse', requesterIsAdmin:false, adminCount:3 }) === 2 && risk.requiredAdminApprovals({ action:'add_warehouse', requesterIsAdmin:true, adminCount:3 }) === 1`, message `S16.7 risk: add_warehouse is two-admin (employee → 2, admin → 1 other)`.

**Tests**
- `test/unit/risk/evaluate.test.js` new block `WH-ADD2: add_warehouse is dual`: in ALWAYS ∧ DUAL; counts 2 / 1 as above; `needsTwoAdmins({action:'add_warehouse'}) === true`; employee `evaluate()` reason matches `/two-admin approval/`.
- `test/characterization/addWarehouseTwoAdmins.test.js` (harness, `ADMIN_IDS='777,888'`, `EMPLOYEE_IDS='4242'`, fake Settings/ApprovalQueue/AuditLog/Inventory): `an employee's Add Warehouse needs two admins` (4242 via `gr:wh_new` or `warehouseFlow.start` → name `Testwh` → `wh:submit`; 777 `approve:` → still pending, `actionJSON.approvals = ['777']`, WAREHOUSE_LIST unchanged; 888 → approved, WAREHOUSE_LIST has `Testwh`) · `an admin's own needs one other admin` (777 raises; 888 approves at once) · `the submitted card says who approves` (`two admins` / `one other admin`).
- Run unchanged: `oldRequestConfirm`, `approverNames`, `oldRequestGate.test.js` (admin-raised fixtures).

Commit message notes: an EMPLOYEE's `add_warehouse` already waiting at deploy needs two signatures from then on.

## S2 core

**Create** `src/services/warehouseRegistry.js` (§2a, complete), `src/services/warehouseRemoval.js` (§2b), `src/services/warehouseRemovalCards.js` (pure words, §2e):
```
REASONS = { m:{code:'mistake',label:'Added by mistake'}, c:{code:'closed',label:'Closed'}, d:{code:'duplicate',label:'Duplicate name'} }
groupPlaces({ rows, settings, locationNames }) → [{ key, name, spellings, shelf, road, live }]   // name = spelling with most rows, then A–Z; sort live===0 first A–Z, then A–Z
chipLabel(g) · pickText({ pg, empty }) · restoreText({ pg, empty }) · refusedText(name, verdict) · closingSentence(codes)
checkText(name, verdict, { reasonLabel, soleAdmin, sendError }) · restoreCheckText(name, { soleAdmin }) · receiptText({ mode, name, reasonLabel, ref, duplicate, reached })
waitingText({ name, open, askerName, age }) · goneText({ mode, name, missing }) · failedText({ mode, failed }) · unreadableLine(failed) · listSheets(failed)
adminCard(aj, { decided }) · closingNote(aj, { wrote }) · noticeText(aj, { ref, askerName, approverName })
```
`checkText`/`adminCard` share one `disclosureLines(facts)`.

**Change `src/repositories/settingsRepository.js`** — DEFAULTS, after `ADD_CUSTOMER_APPROVALS: 1,`:
```js
  // WH-R1 (owner, 20-Dec-2026) — the warehouses taken out of new work, by name, comma-separated (; or a
  // new line read too), compared by services/warehouseRegistry.key. Blank = nothing removed. Written only
  // by the remove_warehouse / restore_warehouse executors; clearing it by hand undoes every removal.
  WAREHOUSES_REMOVED: '',
```
**Change `test/unit/repositories/settingsBlankCells.test.js`** — `IN_DEFAULTS`: `WAREHOUSES_REMOVED: 'text',  // WH-R1 — empty = nothing is removed`.

**Change `src/repositories/pendingUsersRepository.js`** — next to `async function getAll() {`:
```js
/** WH-R1 — the same rows; a failed read throws (the warehouse guard must not take "unreadable" for "nobody is linked"). */
async function getAllStrict() {
  const rows = await sheets.readRange(SHEET, 'A2:O');
  return rows.map((r, i) => parse(r, i + 2)).filter((u) => u.telegram_id);
}
```
(match the filter `getAll` uses — read it first); export `getAllStrict`.
**Change `src/repositories/customersRepository.js`** — `module.exports` line `getAll, findById, findByName, searchByName,` → add `isHusk,`.

**Change `src/risk/evaluate.js`** — `WRITE_ACTIONS` before its `];` (after `'switch_bales',`): `'remove_warehouse', 'restore_warehouse', // WH-R1 — remove / restore a warehouse (two admins)`; same line in `ALWAYS_APPROVAL_ACTIONS` and in `DUAL_ADMIN_ACTIONS` (after S1's `'add_warehouse',`). Nothing else.

**Change `src/services/approvalRegistry.js`** — anchor `release_backup: {` (entries object); add before it:
```js
  // WH-R1 — a warehouse removed by one Settings mark, and restored; two admins. The twin is a same-action
  // backstop; one open request per NAME across both actions is the door's lock + strict read and the executor.
  remove_warehouse: { icon: '➖', label: 'Remove warehouse',
    twin: { key: (aj) => { const k = require('./warehouseRegistry').key(aj && aj.name); return k ? `wh:${k}` : null; }, policy: 'refuse', scope: 'open', anyRequester: true },
    oneLine: (aj) => [aj.name, aj.reason].filter(Boolean).join(' · ') },
  restore_warehouse: { icon: '↩️', label: 'Restore warehouse',
    twin: { key: (aj) => { const k = require('./warehouseRegistry').key(aj && aj.name); return k ? `wh:${k}` : null; }, policy: 'refuse', scope: 'open', anyRequester: true },
    oneLine: (aj) => aj.name || '' },
```
**Change `src/services/approvalCards.js`** — `ACTION_LABELS` (anchor `const ACTION_LABELS = {`): add `remove_warehouse: '➖ remove warehouse', restore_warehouse: '↩️ restore warehouse',`. `buildCardFromActionJSON`, below `if (aj.action === 'add_warehouse') return await buildAddWarehouseCard(aj);`:
```js
    // WH-R1 — a warehouse removal / restore: what was checked, and that nothing is deleted.
    if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') return require('./warehouseRemovalCards').adminCard(aj, { decided: !!(opts && opts.decided) });
```
**Change `src/flows/approvalsInboxFlow.js`** — anchor `actions: ['add_warehouse', 'rename_warehouse', 'set_unit_display', 'set_design_category'], dual: true },` → `actions: ['add_warehouse', 'rename_warehouse', 'remove_warehouse', 'restore_warehouse', 'set_unit_display', 'set_design_category'], dual: true },`.

**Change `src/services/inventoryService.js`**
1. Arrival hook — anchor `if (frozen) return { ok: false, message: frozen.message };` → after it:
```js
  // WH-R1 — a request that would land goods at, or assign, a REMOVED warehouse is refused when approved.
  // No read for any other action (warehouseRemoval.arrivalProblem).
  const arriving = await require('./warehouseRemoval').arrivalProblem(aj);
  if (arriving) return { ok: false, message: arriving.message };
```
2. Branch — anchor `} else if (aj.action === 'release_backup') {` → insert before it:
```js
  } else if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') {
    // WH-R1 (owner, 20-Dec-2026) — ONE Settings mark (WAREHOUSES_REMOVED); no sheet row is deleted or rewritten.
    const removal = require('./warehouseRemoval');
    const res = await removal.applyApproved({ requestId, aj, requestedBy: item.user, approvedBy, pending });
    if (!res.ok) return { ok: false, message: res.message };
    closingNote = res.note;
    afterApplyHint = removal.AFTER_APPLY_HINT;
    if (res.tell) afterClosed = async () => {
      const approvalCards = require('./approvalCards'); const adminNotice = require('./adminNotice');
      const bot = adminNotice.boundBot();
      await adminNotice.tell(require('./warehouseRemovalCards').noticeText(aj, {
        ref: approvalCards.shortRequestRef(requestId),
        askerName: await approvalCards.resolveUserLabel(item.user, bot),
        approverName: await approvalCards.resolveUserLabel(approvedBy, bot),
      }), { except: [String(item.user), String(approvedBy)] });
    };
```
(verify `adminNotice.boundBot` and `resolveUserLabel` names by grep; EDB-3 uses both.)

**Change `scripts/smoke.js`** — new `runS56()` registered beside `runS55` (grep `runS55`): S56.1 `risk.WRITE_ACTIONS/ALWAYS/DUAL` include both codes; S56.2 `requiredAdminApprovals({action:'remove_warehouse', requesterIsAdmin:true, adminCount:2}) === 1`; S56.3 `settingsRepository.DEFAULTS` has `WAREHOUSES_REMOVED` (read the source, as S46 does); S56.4 `src/events/approvalEvents.js` source does not contain `remove_warehouse` (pins "not changed"). Then run smoke and patch every executor section whose settings stub lacks `getAllStrict` and runs an arrival action naming a store (expected candidates: S14c `bulk_receive_goods`, S19/S37/S38 `add_user`): add `getAllStrict: async () => ({ … })` to that stub (same object as its `getAll`).

**Existing unit tests to patch after `npm test`** (they run an arrival executor with NO fake sheets; a strict read then fails): add `require(SRC/services/warehouseRegistry)._force(new Set())` at top and `_force(null)` in `after`. Candidates: `test/unit/services/inventoryService.addUser.test.js`, `catalogExecutorFields.test.js`, `unitDisplayService.setMode.test.js`, `receiveDetailAllDesigns.test.js`, `test/unit/events/approverColumnIntegration.test.js`, `approvalEvents.staleAck.test.js`. Patch only the files that fail; record them in the commit.

**Tests (new)**
- `test/unit/services/warehouseRegistry.test.js`: `key folds case, spaces, no-break space, zero-width, NFC; Kano-office ≠ Kano office` · `parseCell reads , ; and new lines, a Number cell, dedupes by key` · `a read without a mode throws TypeError` (`removedSet()`, `entries()`) · `lenient: a failed Settings read = empty set; strict/fresh reject` · `isIn / pickableIn / firstIn / markIn / splitIn keep order` · `nameProblem: comma, semicolon, line break, 007, 1e3 refused; 2001 and Kano office accepted` · `markRemoved appends the row on a missing key; a second call writes nothing` · `markRemoved: read fails → no set call; set throws but landed → ok; set throws and nothing landed → ok:false` · `two concurrent markRemoved keep both names` · `unmark removes every spelling of the key; absent → changed:false` · `_force(set) answers every mode; _force(null) restores`.
- `test/unit/services/warehouseRemovalGuard.test.js` (pure `judgeFrom`, `requestNamesStore`): P2's tests 1–47 renumbered, with these changes: (25) refs cap; (30–37) only-store with LIVE keys: `[Chinos removed, Lagos]` removing Lagos → `🔒 Musa's only store is Lagos`; (41) linked pinned counted; (42) dropped (last-bought not disclosed); plus **contract tests**: `a blocked verdict has exactly the keys unreadable, name, key, blocked, blockers, facts, spellings` · `an ok verdict has the same keys with blocked:false` · `judge(name-object) throws TypeError` · `nameProblem name blocks on its own line`.
- `test/unit/services/warehouseRemovalReads.test.js` (`judge` on `createFakeSheets`): each of the eight sheets failing in turn → `unreadable:true`, `failed` names it, no blockers · two failures named together · `judge reads fresh` (a Users row added between two calls is seen) · `ApprovalQueue is read before the others` (fake records call order) · end to end empty store → not blocked; one available row → shelf blocker.
- `test/unit/services/warehouseRemovalCards.test.js`: `groupPlaces` one group for `LAGOS`/`Lagos`/`lagos `; Locations-only and WAREHOUSE_LIST-only names `· empty`; sort order of §3 · `chipLabel` five forms + 60-char cut keeps the count · `refusedText: the §3 Lagos block byte for byte` (`➖ Remove Lagos: not possible yet\n🔒 102B on the shelf\n🔒 3B on the road (transfer 18Dec·02)\n🔒 2 waiting requests name it: R-4F72, R-9A01\nMove the goods out with 🚚 Transfer Stock and finish these first.`) · closing sentence variants · `checkText: the §3 Chinos block byte for byte with soldRows: 0` (`➖ Remove Chinos?\n✅ No goods on the shelf or on the road\n✅ No waiting request names it\n✅ No catalogue books\n📒 Past sales from it stay in every report\n👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)\n\nWhy?`) · with reason → `Reason: Added by mistake` · singulars · extra lines after 👥 · sole admin line · `adminCard` remove / restore / decided · `closingNote` four forms · `noticeText` two forms · names with `_ * [ \`` pass unchanged; every card ≤ 4,096.
- `test/unit/services/warehouseRemovalApply.test.js` (FakeSheets via `installFakeSheets`; `config.access.adminIds` set + restored; `adminNotice.bind(fakeBot)`; drive `inventoryService.executeApprovedAction`): `pairProblem` four cases · `remove: mark written, approved, AuditLog warehouse_removed, actionJSON.applied set, note "is removed", notice to the third admin only` · `the request's own name is passed as a string` (aj.name `Chinos` → judge called with `'Chinos'`; spy) · `run twice after a lost status write: second run closes, says "is removed", tells the admins` (applied mark present) · `mark already present, no applied mark → "was already removed", no notice, no Settings write` · `a live row added after Send → refused "still in use", no mark, pending` · `its own request is left out` · `a waiting restore of CHINOS blocks the remove; a waiting remove blocks the restore` · `Settings unreadable → refused, nothing written` · `sole admin approving own request → refused` · `sheet-only admin approver → refused` · `restore happy + idempotent` · `aj.key tampered → refused` · `afterApplyHint on a failed status write` · **concurrency**: `remove approval and createTransferRequest to Chinos started together → exactly one succeeds, both settle` and `remove approval and a receive_goods approval to Chinos together → never both written`.
- `test/unit/services/warehouseRemovalArrival.test.js`: each table row refused (incl. `cHinos ` spelling) and passed when not removed · `add_contact routed to contact/network with a removed store passes` · `catalog_entry names its lines` · `return_thans, revert_sale_bundle, sale_bundle, sell_than, request_payment, catalog_supply: no Settings read with Settings throwing, never refused` (fake records reads) · `unreadable mark + receive_goods → the unreadable words` · `a request with an empty warehouse makes no read`.
- `test/unit/services/warehouseRemovalRegistry.test.js`: twin key `wh:chinos` from `name: ' CHINOS '` for both codes, ignoring `aj.key` · `describe()` = `➖ Remove warehouse · Chinos · Added by mistake` · `approvalGate.raise` twice for the same name by two admins → second `{ ok:false, refused:'twin' }` · `openFor` finds a restore for `Chinos`, honours `exclude`, ignores other actions.
- `test/unit/risk/evaluate.test.js` block `WH-R1`: both codes in W ∧ A ∧ D; admin `evaluate()` → `/2nd admin/`; employee → `/two-admin/`; the intentParser enum contains neither (read the source).

Green: suite + smoke + lint. No screen changes yet (nothing can raise the new codes except tests).

## S3 door

**Create `src/flows/warehouseRemoveFlow.js`** — `SESSION_TYPE = 'wh_remove_flow'`, exports `{ SESSION_TYPE, start, handleCallback, _internals }`. Session: `{ type, chatId, flowMessageId, mode, step, page, rpage, groups:[{key,name,spellings}], removed:[{key,name}], target, verdict, reasonKey, requestId, _submitting, failedStep, startedAt }`.
```js
const render = makeRenderer({ parseMode: null });            // flowKit; plain text
const isEnvAdmin = (id) => (config.access.adminIds || []).map(String).includes(String(id));
const otherAdmins = (id) => (config.access.adminIds || []).map(String).filter((x) => x !== String(id));
const inTurn = (id, fn) => mutex.runExclusive(`whr:${id}`, fn);
const nameLock = (key, fn) => mutex.runExclusive(`whr-name:${key}`, fn);

start(bot, chatId, userId, messageId, mode='remove'): !isEnvAdmin → sendMessage 'Admin only.'; chat !== user → PRIVATE_ONLY; inTurn: new session; showPick | showRestoreList.
readPlaces(): rows = await inventoryRepository.getAll(true) (throws → failed 'Inventory');
              settings = await settingsRepository.getAllStrict() (throws → 'Settings');
              locationNames = try (await locationService.allPlaces()).map(p => p.name) catch [];
              removed = await warehouseRegistry.entries('lenient');
              groups = cards.groupPlaces({ rows, settings, locationNames }).filter(g => !removedKeys.has(g.key))
showPick: paginate(groups, s.page, 8) → chips (cards.chipLabel, `whr:p:${pg.start+i}`) chunked 2 → navRow → restore row (if removed.length) → F → render(cards.pickText)
onPick(i): g = s.groups[i] (else toast EARLIER + showPick);
   try { removed = await reg.removedSet('strict'); pending = await approvalQueueRepository.getAllPending(); } catch → showFailed
   if reg.isIn(removed, g.name) → showGone; open = warehouseRemoval.openFor(g.key, pending) → showWaiting
   v = await warehouseRemoval.judge(g.name); v.unreadable → showFailed(v.failed)
   s.verdict = v; v.blocked → render(cards.refusedText(g.name, v), [[BACK, MENU]]) step 'refused'
   else render(cards.checkText(g.name, v, { soleAdmin: !otherAdmins(uid).length }), checkKeyboard) step 'check'
onReason(k): step ∈ {check, send} && REASONS[k]; sole admin → toast; s.reasonKey=k; s.step='send'; s.requestId ||= idGenerator.requestId(); render send card
onSend(): step==='send' && target && reasonKey && requestId; _submitting guard;
   nameLock(target.key, async () => {
     removed strict → gone; pending → open (other id) → waiting; v = judge(target.name, { exceptRequestId: s.requestId });
     unreadable → failed; blocked → refused card;
     aj = { action:'remove_warehouse', name: target.name, key: target.key, reason: label, reasonCode: code, facts: { ...v.facts } };
     risk = await riskEvaluate.evaluate({ action:'remove_warehouse', userId: uid });
     raised = await approvalGate.raise({ requestId: s.requestId, userId: uid, actionJSON: aj, riskReason: risk.reason || 'dual_admin_required', auditMeta: { name: aj.name, key: aj.key, reasonCode: aj.reasonCode } });
     !raised.ok → showWaiting(twin)
     reached = raised.created ? ((await approvalEvents.notifyAdminsApprovalRequest(bot, raised.requestId, await approvalCards.resolveUserLabel(uid, bot), await approvalCards.buildCardFromActionJSON(raised.actionJSON), risk.reason, uid)) || {}).sent || 0 : null;
     render(cards.receiptText(...), [approvalGate.receiptRow(raised.requestId), [MENU]]); sessionStore.clear(uid)
   }) catch → _submitting=false; send card with sendError
onRestorePick / onRestoreSend: same shape; restore checks = still removed (strict) + openFor; aj = { action:'restore_warehouse', name: entry.name, key: entry.key }.
handleCallback: inTurn(uid): (1) isEnvAdmin else toast 'Admin only.' show_alert; (2) private chat; (3) entry verbs need no session; (4) no/other session → EXPIRED + strip; (5) message_id !== flowMessageId → OLDER + strip; (6) dispatch. Always answer the callback once.
```
Every read failure → `showFailed(mode, failedSheets)` with `failedStep` set; `whr:retry` redraws it.

**Change `src/services/activityRegistry.js`** — after the `manage_warehouses` tile (anchor `{ code: 'manage_warehouses',     label: 'Manage Warehouses',`):
```js
  // WH-R1 — ➖ Remove Warehouse / ↩️ Restore (two admins). ADMINS ONLY: Railway ADMIN_IDS (the flow re-checks).
  { code: 'remove_warehouse',      label: 'Remove Warehouse',          icon: '➖', callback: 'act:remove_warehouse',  hub: 'warehouses', adminOnly: true },
```
**Change `src/controllers/telegramController.js`** (surgical, owner-approved scope):
- After the `case 'add_warehouse': { … break; }` block: `case 'remove_warehouse':\n        // WH-R1 — the flow re-checks ADMIN_IDS and the private chat.\n        await require('../flows/warehouseRemoveFlow').start(bot, chatId, uid, messageId);\n        break;`
- `FLOW_CALLBACK_ROUTES`, below `{ prefixes: ['wh:'], handle: (bot, cq) => warehouseFlow.handleCallback(bot, cq) },`: `{ prefixes: ['whr:'], handle: (bot, cq) => require('../flows/warehouseRemoveFlow').handleCallback(bot, cq) }, // WH-R1` (`'whr:x'.startsWith('wh:')` is false).
- `case 'manage_wh'`: between `const { raw: whs } = await warehouseFlow.listMergedWarehouses();` and `menuNav.backToMenuRow(),` (current code quoted in P3 E12):
```js
        // WH-R1 — removed names listed apart (lenient: a failed read shows them with the others).
        const whReg = require('../services/warehouseRegistry');
        const removedWh = await whReg.entries('lenient');
        const activeWh = whReg.pickableIn(new Set(removedWh.map((r) => r.key)), whs);
        const { mdEscape: mdWh } = require('../utils/flowKit');
        let text = '🏭 *Warehouses*\n\n';
        if (activeWh.length === 0) {
          text += '_No warehouses registered yet._\nTap below to add one.\n';
        } else {
          for (const w of activeWh) text += `• ${mdWh(w)}\n`;
          text += '\nTo assign a warehouse to a user, use 👥 Manage Users.';
        }
        if (removedWh.length) text += `\n\n➖ Removed (${removedWh.length}): ${removedWh.map((r) => mdWh(r.name)).join(' · ')}\n_Hidden where goods arrive or a store is assigned. Their sales stay in every report._`;
        const rows = [
          [{ text: '➕ Add Warehouse', callback_data: 'act:add_warehouse' }, { text: '➖ Remove Warehouse', callback_data: 'act:remove_warehouse' }],
          menuNav.backToMenuRow(),
        ];
```
**Change `src/flows/warehouseFlow.js`** — helper `answerRemoved(bot, chatId, userId, name)` (P3 E13 code, with `warehouseRegistry.removedSet('strict')` and `isIn`; registry required inside the function); call `if (await answerRemoved(bot, chatId, userId, name)) return true;` BEFORE `const { lower } = await listMergedWarehouses();` in `handleText`, and before `await submit(bot, chatId, userId);` in the `wh:submit` branch (use `session.name`).
**Change `src/services/usageTracker.js`** — `PREFIX_FEATURES`: `'whr:': 'remove_warehouse',`.
**Change `scripts/smoke.js` S56** — add: controller source has `case 'remove_warehouse':` and `prefixes: ['whr:']`; activityRegistry tile `remove_warehouse` in hub `warehouses` right after `manage_warehouses`, `adminOnly`.

**Tests (new)**
- `test/characterization/warehouseRemoveDoor.test.js` (harness; `strictBot()` = `telegramMarkdown.strict` + `refused[]` asserted empty after each test; `ADMIN_IDS='777,888,999'`, `EMPLOYEE_IDS='4242'`; fake Inventory / Settings (`Key, Value, UpdatedAt`) / ApprovalQueue / AuditLog / Users / Customers / CatalogStock / Departments / PendingUsers; `idGenerator.requestId = () => RID`; `adminNotice.bind(bot)`; made-up names Cashmere, Chinos, Cashmere Store, IDUMOTA, Lagos; people Krishna, Musa): 1 `the Warehouses hub reads Add · Manage · Remove · Display Units` · 2 `an employee and a sheet-role admin cannot open the door` (`act:remove_warehouse`, `whr:start` → `Admin only.`, no session) · 3 `the pick screen word for word` (§3 chips + `[↩️ Restore a removed warehouse (1)]`, callbacks ≤ 64 bytes) · 4 `one name written two ways is one chip` + `✏️ Also written as: LAGOS` · 5 `eight a page` (11 places; page 2 edits the same message; a page-2 chip opens its own place) · 6 `still in use: the §3 refused card` (102B available, 3B in transit under `TR-20261218-002` at stage in_transit, two pending requests) · 7 `the §3 check card, then a reason makes the send card; Back from send → Why?` · 8 `send queues ONE remove_warehouse with name/key/reason/reasonCode/facts; 888 and 999 get the card; 777 does not; a second whr:send adds no row; WAREHOUSES_REMOVED unchanged` · 9 `777's own approve refused; 888 approves: WAREHOUSES_REMOVED = Chinos; Inventory, WAREHOUSE_LIST, Users, Customers, Locations byte-identical; 888's reply ends with the closing note; 999 gets the notice once; 777 the closing card` · 10 `restore list, confirm card, two admins, mark taken off` · 11 `one open request per name` (S-WAITING with 888's request and Approve/Reject; own → receipt chips; restore blocks remove and vice versa) · 12 `removed / restored meanwhile → S-GONE` · 13 `the checks run again at Send` (a row becomes available after the check card → refused, nothing queued) · 14 `a failed read is never "nothing there"` (Inventory at pick, ApprovalQueue at Send, Settings strict → S-FAILED; Try again draws the list after the fault clears) · 15 `older cards and expired screens` · 16 `private chat only` · 17 `sole admin` (separate file or reset config: `ADMIN_IDS='777'`) · 18 `Cancel changes nothing` · 19 `a name holding _ * [ and a backtick` through pick, check, send, the admin DM, 🛂 drill-in, Manage Warehouses — nothing refused · 20 `listed in 🛂 Warehouse & labels, My Requests, Status` · 21 `Manage Warehouses lists removed names apart with both buttons` · 22 **APR-OLD**: `a remove_warehouse 15 days old: oldRequestGate.forceDays(14); 888 approve → the "15 days old" card, nothing written; an available row appears at Chinos; apg:oy:<RID> → refused "still in use", no mark, pending` · 23 `a remove and a restore of one name sent in the same second → one is raised, the other sees it waiting` (two concurrent `whr:send`/`whr:rsend` through the name lock).
- `test/characterization/addWarehouseRemovedName.test.js`: removed name → "was removed" + `whr:rs` for an admin; employee: no Restore button; `LAGOS` typed for removed `Lagos`; failed Settings read → Try again, nothing queued; removed while the confirm card was open → `wh:submit` refused; an old waiting `add_warehouse` for a removed name → approval refused with the restore words (arrival hook); a name not removed still reaches the confirm card.
- `test/unit/services/usageTracker.test.js` (extend if it enumerates prefixes): `whr:` → `remove_warehouse`.

Watch unchanged: smoke S16.8, `salesDoorNavigation.test.js`, `activityRegistry.nav3.test.js`, `approvalsInboxFlow.test.js`.

## S4 pickers (hide where goods arrive / a store is assigned; mark where stock is chosen from)

All reads lenient unless marked STRICT. `reg` = `require('../services/warehouseRegistry')` (call-time inside the function in controller code). Names in Markdown messages through `mdEscape` / `arrivedText(name, { md: true })`.

**Stock doors (P4a, rewritten to the §2a vocabulary)**
1. `src/flows/addStockFlow.js` `_renderWarehousePicker`: `warehouses = await _listAllowedWarehouses();` → `warehouses = await reg.pickable(await _listAllowedWarehouses());`.
2. addStockFlow helper `async function _removedRefusal(w) { return reg.isIn(await reg.removedSet('lenient'), w) ? reg.arrivedText(w, { md: true }) : null; }`.
3. `addstock:whi:` — before `await bot.answerCallbackQuery(callbackQuery.id, { text: \`→ ${warehouse}\` });`: refused → answer `🔒 ${warehouse} was removed. Pick another warehouse.` (show_alert) + redraw picker; return.
4. `addstock:wh:` legacy — after `const warehouse = data.slice('addstock:wh:'.length);`: same.
5. typed new name — before `await bot.sendMessage(chatId, \`🏭 Target warehouse: *${name}* (new)\``: refused → send `arrivedText(name,{md:true})` with `_cancelOnlyKeyboard()`; stay on the typed step.
6. `_openFileStep` first line (anchor `_setSession(userId, { type: SESSION_AWAIT_FILE, warehouse });`): refused → clear session, send refusal + `[🏠 Menu → act:__back__]`.
7. `handleDocument` after `_setSession(userId, { type: SESSION_AWAIT_FILE, warehouse: session.warehouse, promptMessageId: session.promptMessageId });`: same refusal.
8. `src/flows/bulkReceiveFlow.js` `listAllowedWarehouses`: `return Array.from(new Set([...(fromInv || []), ...extra])).sort();` → `return await reg.pickable(Array.from(new Set([...(fromInv || []), ...extra])).sort());`.
9. bulkReceiveFlow `handleDocument` before `const allowedWarehouses = await listAllowedWarehouses();`: `const gone = reg.firstIn(await reg.removedSet('lenient'), (parseResult.rows || []).map((r) => r.warehouse)); if (gone) { await renderError(bot, chatId, userId, reg.arrivedText(gone, { md: true })); return true; }` (check `renderError` parse mode; use md only when Markdown).
10. bulkReceiveFlow `submit` before `const mappedBales = session.bales.map((b) => ({`: dest = `(session.summary.warehouses || [])[0] || ''`; removed → render refusal + `[cancelRow()]`; return (nothing staged).
11. `src/flows/photoReceiveFlow.js` submit block (anchors `const allowed = await listAllowedWarehouses();`, `warehouse: r._warehouse || (allowed && allowed.length === 1 ? allowed[0] : ''),`): `const all = await listAllowedWarehouses(); const removedSet = await reg.removedSet('lenient'); const allowed = reg.pickableIn(removedSet, all);` default from `all` (`all.length === 1 ? all[0] : ''`); before validate `const gone = reg.firstIn(removedSet, rows.map((r) => r.warehouse)); if (gone) → renderError(arrivedText)`. Never auto-attaches another store.
12. `src/flows/goodsReceiptFlow.js` `showWarehouseStep`: `const warehouses = await listAllWarehouses();` → `await reg.pickable(await listAllWarehouses())`; add optional `{ note = '' } = {}` param prepended to the prompt.
13. `gr:wh:` before `session.warehouse = data.slice('gr:wh:'.length);`: removed → `await showWarehouseStep(bot, chatId, userId, { note: \`🔒 ${mdEscape(w)} was removed. Pick another warehouse.\n\n\` }); return true;` (callback already answered upstream).
14. goodsReceiptFlow `submit` before `const aj = {\n    action: 'receive_goods',`: removed → render `arrivedText(session.warehouse, {md:true})` + `[⬅ Change warehouse → gr:back:warehouse]` + cancel row (verify that callback exists; else draw the warehouse step with the note); return.
15. `src/services/transferService.js` `createTransferRequest` — inside `transfer-create`, at the anchor `// TRF-25 (decision 1) — a NEW customer this transfer waits on may have` (first line after the idemKey block): `if (reg.isIn(await reg.removedSet('lenient'), to)) return { destinationRemoved: String(to) };`; anchor `if (made.duplicate || made.existing || made.expectedInvalid) return made;` → add `|| made.destinationRemoved`.
16. transferService helper `async function destinationRemoved(aj) { const set = await reg.removedSet('lenient'); return reg.isIn(set, aj && aj.to) ? String(aj.to) : ''; }`; `dispatchInner` after its stage check (anchor `const aj = row.actionJSON;\n  // TRF-26 — complete bales and loose thans (v2 picks) take their own path.` → insert between) and `approveDispatch` before `const pending = aj.pendingDispatch;`: `const gone = await destinationRemoved(aj); if (gone) return { ok: false, message: \`🔒 ${gone} was removed. This transfer cannot be dispatched: ❌ Decline it, or restore ${gone} first.\` };`. Receipt and reject: never refused.
17. `src/flows/transferFlow.js` `showDest`: `const dests = [...set].sort().filter((w) => w !== session.from);` → `const dests = await reg.pickable([...set].sort().filter((w) => w !== session.from));`; signature `showDest(bot, chatId, userId, { note = '' } = {})`, `note` prepended to the three render texts.
18. `trf:dest:` before `if (w) { session.to = w; sessionStore.set(userId, session); await resolvePeople(bot, chatId, userId); }`: removed → `await showDest(bot, chatId, userId, { note: \`🔒 ${mdEscape(w)} was removed. Pick another warehouse.\n\n\` }); return true;`.
19. typed hint (anchor `const cands = [...set].filter((w) => w !== source && String(w).toLowerCase().includes(q));`): keep `cands` on the FULL set; then `if (cands.length === 1 && reg.isIn(await reg.removedSet('lenient'), cands[0])) dest = undefined; else if (cands.length === 1) dest = cands[0];` (decision 20).
20. `submit` before `if (created.expectedInvalid) {`: `if (created.destinationRemoved) { session._submitting = false; delete session.to; delete session.idemKey; sessionStore.set(userId, session); await showDest(bot, chatId, userId, { note: \`⚠️ Nothing was sent: ${mdEscape(created.destinationRemoved)} was removed. Pick another warehouse.\n\n\` }); return; }`.
21. `showSource` (anchor ``chunk(whs.map((w, i) => ({ text: `📦 ${w}`, callback_data: `trf:wh:${i}` })), 2)``): read set above; label `` `📦 ${w}${reg.markIn(removedSet, w)}` ``.
22. `src/flows/snapSaleFlow.js` `showTransferDest`: `const dests = [...set].sort();` → `await reg.pickable([...set].sort())`; `tdst:` after `if (!w || !session.batch) return true;`: removed → `await showTransferDest(bot, chatId, userId); return true;`; raise loop before `if (made.duplicate) {`: `if (made.destinationRemoved) { failed.push({ from: g.from, message: \`${made.destinationRemoved} was removed — nothing was sent\` }); continue; }`.
23. Controller Supply Request chips: one line above `const rows = warehouses.map((w) => {` in `proceedAfterContainer`: `const removedWh = await require('../services/warehouseRegistry').removedSet('lenient');`; label anchor ``return [{ text: `🏭 ${w} · ${unitDisplayService.formatCounts({ ...c, empty: '0B' })}`, callback_data: `srf_wh:${w}` }];`` → append `${require('../services/warehouseRegistry').markIn(removedWh, w)}` to the text. Callbacks unchanged.
24. `src/flows/sellBaleFlow.js` `showWarehouses`: set read before the loop; labels `` `🏭 ${warehouses[i]}${reg.markIn(removedSet, warehouses[i])}` ``.
25. `src/flows/bundleSaleFlow.js` `renderWarehousePicker` (anchor ``const rows = warehouses.map((w) => ([{ text: `🏬 ${w}`, callback_data: `bs:wh:${w}` }]));``) and typed-hint chips (``{ text: `🏭 ${w}`, callback_data: `bs:wh:${w}` }``): append `markIn`.
26. `src/flows/unitDisplayFlow.js` `renderWarehousePicker`: `const warehouses = await inventoryRepository.getWarehouses();` → `await reg.pickable(await inventoryRepository.getWarehouses())`; the `udf:wh:<i>` tap is index-based into the filtered list (old executor request refused by `arrivalProblem`).
27. `src/flows/warehouseAuditFlow.js` `auditWarehouses({ includeRemoved = false } = {})`: `return [...seen.values()].sort();` → `const list = [...seen.values()].sort(); return includeRemoved ? list : reg.pickable(list);`; `handleBatchText` (anchor `const warehouses = await auditWarehouses();\n  const parsed = parseAuditBatch(msg.text, warehouses);`) → `auditWarehouses({ includeRemoved: true })` + after the `if (!parsed.ok) {…}` block the audit refusal (§2e); `wai:wh:` after `const wh = …`: `if (wh && reg.isIn(await reg.removedSet('lenient'), wh)) { await renderWarehousePicker(bot, chatId, userId); return true; }` (C2 F10; verify the picker function name).

**People, customers, catalogue, web (P4b, rewritten)**
28. Controller `adm_wu:` — anchor `const warehouses = await inventoryRepository.getWarehouses();\n    const user = await usersRepository.findByUserId(targetUserId);` → read `rem = reg.removedSet('lenient')`, `current`, then `offered = [...reg.pickableIn(rem, await inventoryRepository.getWarehouses()), ...current.filter((w) => !inv.includes(w) || reg.isIn(rem, w))]` deduped, held-removed last; text `` `${has ? '✅' : '⬜'} ${w}${reg.markIn(rem, w)}` ``; session gains `heldAtStart: [...current]`.
29. `adm_wt:` after `if (!session || session.type !== 'adm_flow') return;`: `if (reg.isIn(rem, wh) && !(session.heldAtStart || []).includes(wh) && !session.pendingWarehouses.includes(wh)) { await bot.answerCallbackQuery(callbackQuery.id, { text: \`${wh} was removed. It cannot be given to anyone.\` }); return; }`; redraw with the same `offered` rule.
30. `adm_ws:` before `const ok = await usersRepository.updateWarehouses(...)`: `added = pending − (heldAtStart || [])`; if added: STRICT `removedSet('strict')` (catch → `⚠️ Nothing was saved: the warehouse list could not be checked just now. Tap 💾 Save again.`; return); any added removed → `⚠️ Nothing was saved: <W> was removed. Open the list again.`; return. (The callback is already answered `Saving...`: send messages.) The Save message's `parse_mode: 'Markdown'` names stores raw today — escape the joined list with `mdEscape` (decision 27).
31. `src/flows/userAddFlow.js` `resolveWarehouseChoices`: `rem = await reg.removedSet('lenient'); branchWh = reg.pickableIn(rem, branchWh);` before `if (branchWh.length) return { list: branchWh, scoped: true };`; merged → `reg.pickableIn(rem, merged.raw || [])`.
32. `renderWarehousesStep`: before `const selected = new Set(session.data.warehouses || []);` → `session.data.warehouses = (session.data.warehouses || []).filter((w) => all.includes(w)); sessionStore.set(userId, session);`.
33. `usr:wh:` before `toggleWarehouse`: removed and not already ticked → redraw; return.
34. `submit` before the `aj` build: STRICT check of `d.warehouses` → `renderError(…, '<W> was removed as a warehouse. Untick it and submit again.', 'usr:back:confirm')` / read failure → `'The warehouse list could not be checked just now. Nothing was sent. Tap ✅ Submit again.'` (verify `renderError` signature).
35. Controller `_cdPlaces` (anchor `return places.filter((p) => p.status !== 'closed').map((p) => p.name)`): wrap the result `return require('../services/warehouseRegistry').pickable(<that expression>);` (async function already).
36. `showAddCustomerStoreStepOrConfirm`: after `mine = …u.warehouses.filter(Boolean) : [];` → `mine = await require('../services/warehouseRegistry').pickable(mine);` (before the one-store stamp).
37. `acst:` after resolving the pick: removed → `delete session.stores; delete session._storeChoices; sessionStore.set(uid, session); await showAddCustomerStoreStepOrConfirm(bot, chatId, uid); return;`.
38. `acconf:` before the payload build: STRICT; `session.stores` holding a removed store → `delete session.stores`, send `🏙 That store was removed. Pick another one, or place later.`, `showAddCustomerStoreStepOrConfirm`; return. Read failure → same "could not be checked" line, nothing raised.
39. `cd:css:` (anchor `const place = places[idx];`): `if (!place) → redraw the chips` (the list is already filtered by `_cdPlaces`).
40. `src/services/inventoryService.js` `add_contact` fallback (anchor `if (u && Array.isArray(u.warehouses) && u.warehouses.length === 1) stores = [u.warehouses[0]];`) → `… && !require('./warehouseRegistry').isIn(await require('./warehouseRegistry').removedSet('lenient'), u.warehouses[0])) stores = [u.warehouses[0]];`.
41. `src/controllers/catalogFlowController.js`: `startCatFlow` one-store auto-pick → `await reg.pickable((user && user.warehouses) || [])`; `renderWarehousePicker` list and its `getWarehouses()` fallback → `pickable`; tap `${prefix}:wh:` removed → redraw; `renderReturnWhPicker` → `reg.pickableIn(rem, Array.from(whSet))`, empty → `No place to return to is open. Restore one first.` + Back/Cancel; `crf:rtwh:` removed → redraw; `showCmsAddWarehousePicker` → `pickable`; `cms:awh:` removed → redraw; `submitCmsAdd` before the lock: STRICT → `⚠️ Nothing was added: <W> was removed.` / `⚠️ Nothing was added: the warehouse list could not be checked just now. Try again.`.
42. `src/flows/catalogueEntryFlow.js` `placeNames()` → `reg.pickable(names)`; `loadContext` adds `allPlaces: <unfiltered names>, removed: [...await reg.removedSet('lenient')]`. `src/services/catalogueEntry.js` `read` (anchor `const place = placeOf(ctx.places, r.place); if (!place) {`): before it `const hitAll = ctx.allPlaces ? placeOf(ctx.allPlaces, r.place) : null; if (hitAll && (ctx.removed || []).includes(require('./warehouseRegistry').key(hitAll))) { no(line, \`place ${quoted(r.place)} was removed\`, 'place'); continue; }` (decision 20; `key` is pure).
43. `src/controllers/apiController.js` `postOpsPin` inside `if (warehouse) {` before the Inventory check: STRICT → 503 / 422 words (§2e). Unpin never refused.
44. `src/services/myProductsService.js` `sourceWarehouseFor` (decision 18): after `const aliases = await aliasSetFor(info);` → `const rem = await require('./warehouseRegistry').removedSet('lenient');`; loop condition gains `&& !require('./warehouseRegistry').isIn(rem, r.warehouse)`.

**Readers tripwire (last in S4)** — `scripts/warehouse-readers-scan.js`: `TOKENS = { GW: /\bgetWarehouses\s*\(/g, LM: /\blistMergedWarehouses\s*\(/g, AP: /\ballPlaces\s*\(/g, WL: /\bWAREHOUSE_LIST\b/g, BW: /\bgetBranchWarehouses\s*\(|\bBRANCH_WAREHOUSES\b/g, UI: /\b(?:u|user|target)\.warehouses\b/g, LA: /\blistAllowedWarehouses\s*\(/g, LW: /\blistAllWarehouses\s*\(/g, AW: /\bauditWarehouses\s*\(/g }`; `TABLE = { '<rel>': { <TOKEN>: { n, classes: [...], why } } }` with classes ∈ `ARRIVE | ASSIGN | SOURCE | HISTORY | OTHER`; `scan(srcRoot)` reuses `require('./stock-writers-scan').codeOf`, counts per file and token, reports `<rel> → <TOKEN> ×n (table says ×m)`, an unknown file/token, and `<rel> → ARRIVE/ASSIGN but the file does not read warehouseRegistry` (`/require\([^)]*warehouseRegistry/`). Build `TABLE` by running a `--print` mode on the S4 tree and classifying each row as P4b §8's table does (ARRIVE: addStock, bulkReceive, photoReceive, goodsReceipt, transfer dest, snap dest, audit, catalogue return/CMS/entry; ASSIGN: Manage Users, userAddFlow, Add Contact `_cdPlaces`/`mine`, unitDisplay, catalogue supply/loan; SOURCE: supply scope, My Collection, marketer catalog; HISTORY: regions, transferAudience, Sales Access, tracker view; OTHER: definitions, labels, storage, approvalEvents notice routing, add/rename executors). `test/unit/scripts/warehouseReadersScan.test.js`: `the real source tree is []` · on a temp tree: a new `getWarehouses()` in an unknown file is reported; a count change is reported; an ARRIVE file without the registry require is reported; a token in a comment is not counted, in a string is · every class is one of the five and every row has a `why`. Smoke S56 gains `scan(src) === []`.

**Tests (new)** — all characterization files use `telegramMarkdown.strict(bot)`, a removed store `Shed_well` (underscore) and `Shedwell`, live `Testhouse`, `Northyard`; Settings seeded `['WAREHOUSES_REMOVED','Shedwell']`; `settingsRepository.invalidateCache()` between scenarios:
- `test/characterization/removedStoreArrivals.test.js` — Add Stock (no chip; stale `addstock:whi:`; legacy `addstock:wh:Shedwell`; typed `shedwell `; file into an old session) · Lenient file column `SHEDWELL` → arrivedText · `br:submit` of an old preview refused · Photo Receive two-store register does not auto-attach · Receive Goods (no chip; hand-made `gr:wh:Shedwell`; submit refused, bales kept) · approval of waiting `bulk_receive_goods` / `receive_goods` refused, Inventory unchanged, staged rows kept; Settings unreadable → unreadable words.
- `test/characterization/removedStoreTransfers.test.js` — `showDest` excludes Shedwell (Users row, inactive user too) · stale `trf:dest:` → note · typed `Transfer 832 to shed` preselects nothing; `to chin` with `Chinos` removed and `Chinos Store` live preselects nothing (F9) · Send after removal → `⚠️ Nothing was sent…`, no row/audit/mirror · retry of a transfer that landed before → still "already sent" · source marked `📦 Shedwell · removed` and a transfer FROM it raised · dispatch / submitForAdminReview / approveDispatch refused on a hand-edited mark; receipt goes through; reject home to a removed source not refused · Snap Sale lands in `failed`, no dispatch.
- `test/characterization/removedStoreSourceMarks.test.js` — Supply Request `🏭 Shedwell · 2B · removed` (`srf_wh:Shedwell` unchanged), Sell Bale, Sell Bundles; blank mark = byte-identical labels; lenient failure = no mark, nothing hidden.
- `test/characterization/removedStoreSettingsDoors.test.js` — Display Units hides; waiting `set_unit_display` refused; audit picker hides (incl. an onboarding store); stale `wai:wh:` redraws; `AUDIT Shedwell` batch refused, no StockTakes row.
- `test/unit/services/transferService.destinationRemoved.test.js` — `{ destinationRemoved }` for `SHEDWELL`, `Shedwell  `; nothing written; existing transfer tests unaffected without Settings.
- `test/characterization/whrManageUsersTicks.test.js`, `test/unit/flows/userAddFlow.removedStores.test.js`, `test/characterization/whrAddContactStore.test.js`, `test/unit/services/addContactStoreFallback.test.js`, `test/characterization/whrCatalogueDoors.test.js`, `test/unit/services/catalogueEntry.removedPlace.test.js` (+ prefix `Chin` → refused as removed, F9), `test/unit/services/warehousePin.test.js` (extend: 422, unpin, 503) — the cases in P4b §Tests 1–8, with `[Chinos removed, Kano office]` employee stamped `Kano office`.
- `test/unit/services/myProductsService.sourceRemoved.test.js` — last purchase at removed Chinos + earlier at Lagos → `Lagos`; only Chinos → `null`; pin to a removed store kept.
- `test/unit/scripts/warehouseReadersScan.test.js` (above).

Existing tests: no assertion should change (blank mark = identical screens). Watch: `unitDisplayFlow.test.js`, `addStockPackingList.test.js`, `snapTransferBatch.test.js`, `transferFlow.test.js`, `warehouseAuditOnboarding.test.js`, `warehouseAuditChecklist.test.js`, `userAddFlow.roles.test.js`, `typedCustomerLine.test.js`, `prospectDoor.test.js`, `customerRegions.test.js`, `addCustomerApprovals.test.js`, `manageCatalogStockAdd.test.js`, `catalogueEntryDoor.test.js`, `catalogueEntrySheet.test.js`. A strict door read in a test with no Settings fake but stubbed repositories → `_force(new Set())`.

## S5 health and notice

**Change `src/services/warehouseRemoval.js`** — add `tellGoodsBack` (P5 design) with these changes: the mark read is `reg.removedSet('strict')` (throw → log `WH-R1 goods-back notice <id>: removed list unreadable — not told` and return `{ told: 0, unread: true }`; C16 reports at night); `_told` keyed by the caller's key; WHAT gains `transfer_receipt: (id) => \`transfer ${shortTransferRef(id)} was received there\``; live rows for the "now holds" line = status `''`/`available`; never throws.

**Change `src/services/inventoryService.js`**
- After `let afterClosed = null;` → `const backTo = []; // WH-R1 — stores goods were put BACK into by this request (never refused)`.
- `return_than` after `if (!result) return { ok: false, message: 'Than not found or already available.' };` → `backTo.push(result.warehouse || aj.warehouse);`
- `return_package` after `if (!results.length) return { ok: false, message: 'No sold thans to return.' };` → `backTo.push(...results.map((t) => t.warehouse || aj.warehouse));`
- `return_thans` before `const totalYards = results.reduce((sum, t) => sum + (Number(t.yards) || 0), 0);` → same push.
- `return_bundle` before `// RET-8 — each flipped than priced` → `backTo.push(...flipped.map((f) => (f.r && f.r.warehouse) || (f.it && f.it.warehouse)));`
- `revert_sale_bundle` after `if (!result.ok) return { ok: false, message: result.message || 'Revert failed.' };` → `backTo.push(...(result.stores || []));` and in `revertSaleBundle` the final `return { ok: true, revertedThans: returnedThans.length, …` gains `stores: [...new Set(returnedThans.map((t) => t.warehouse).filter(Boolean))],`.
- QTA-2 restart after `restarted = { thans: undone.restored.length,` (the statement) → `backTo.push(...undone.restored.map((r) => r.warehouse));`
- Footer, after the `afterClosed` try/catch block → `if (backTo.length) await require('./warehouseRemoval').tellGoodsBack({ key: requestId, requestId, action: aj.action, stores: backTo });`

**Change `src/services/transferService.js`**
- `abortInner`: after `let mismatch = null;` → `let wentHome = 0; // WH-R1`; after EVERY `stockEngine.transition(… AVAILABLE, aj.from, …)` result inside abortInner that sends rows home (`flipped`) → `wentHome += (flipped || []).length;`; after `await mirror(requestId, kind, byUserId,` statement → `if (wentHome) await require('./warehouseRemoval').tellGoodsBack({ key: requestId, requestId, action: 'transfer_stock', stores: [aj.from] });`
- `confirmReceiptInner` before `return { ok: true, aj: ajOut, mismatch, closed: !remaining.length, received: picked, remaining, delivery: receipts.length };` → `if (picked && picked.length) await require('./warehouseRemoval').tellGoodsBack({ key: \`${requestId}#${receipts.length}\`, requestId, action: 'transfer_receipt', stores: [aj.to] });` (covers `confirmReportedReceipt`, which calls it).

**Change `src/services/consistencySentinel.js`** — docblock: add `C15 a dispatch that was started and did not finish (EDB-3);` and `C16 live stock (any row that is not sold) at a warehouse Settings WAREHOUSES_REMOVED marks removed (WH-R1).`; new `readRemovedMark()` (`try { return { ok:true, set: await require('./warehouseRegistry').removedSet('strict') }; } catch (e) { return { ok:false, why: (e && e.message) || 'unknown error' }; }`) above `runAll`; `runAll`'s `Promise.all([ … inventoryRepository.getAll(true), …])` gains `readRemovedMark()` as the 4th member and `removed` in `const ctx = { inventory, movements, pending, resolved, queueRows, now, removed };`; `checkRemovedWarehouseStock` (P5 code, words §2e) after `checkUnfinishedDispatch`; `CHECKS` after the C15 entry `{ id: 'C16', title: 'No stock at a removed warehouse', run: checkRemovedWarehouseStock },`; `_internals` += `checkRemovedWarehouseStock, readRemovedMark`.

**Change `test/unit/services/consistencySentinel.test.js`** — the ids list (anchor `'same checks, same order (EDB-3 adds C12–C15 last)'`) gains `'C16'`, message `'same checks, same order (EDB-3 adds C12–C15, WH-R1 adds C16 last)'`; the "clean" array gains `byId.C16.findings`; the runAll and sweep tests pin `warehouseRegistry._force(new Set())` (restore after).

**Change `scripts/smoke.js` S56** — `consistencySentinel` CHECKS contains `'C16'`; `inventoryService.js` source contains `tellGoodsBack(`.

**Tests (new)**
- `test/unit/services/consistencySentinelRemovedStore.test.js` — P5 §1 tests 1–10 (`CHECK_TOTAL === 16`; a throwing mark does not reject `runAll`).
- `test/unit/services/warehouseGoodsBack.test.js` — P5 §2 tests 1–8, with test 4 = strict read throws → nothing sent, `{unread:true}`; plus `transfer_receipt` wording and per-delivery key.
- `test/characterization/warehouseGoodsBack.test.js` — employee `return_bundle` into removed `Kano office`, A1 then A2: not refused, than `available` at Kano office, one notice per admin, a repeat tap sends nothing; an in_transit transfer FROM removed Kano office rejected via `transferService.abort` → bales home + one notice naming `20Dec·02`; a transfer to a hand-removed destination received → one notice.
- `revertSaleBundle` returns `stores` (extend an existing revert test found by `grep -l revertSaleBundle test`, else the unit file above).

## S6 docs

- `docs/BUSINESS_RULES.md`: new `## 28 · Removing a warehouse hides it where goods would arrive; nothing is deleted` after §27's `Spec: \`specs/APR-OLD_OLD_REQUESTS_AND_APPROVER_NAMES.md\`.` and before `## Direction recorded (15-Dec-2026)` (P5 §6 text, with: "Add Warehouse needs two admins from this day"; the cell is a safety valve; punctuation variants such as `Kano-office` / `Kano office` are two names); §14 bullet after `never list membership.`: `- **A warehouse is removed the same way** — a mark, two admins, reversible; see §28.`; incident-log last row (P5 §6 item 23 text).
- `CLAUDE.md`: pending row after the last row (P5 item 24, with the date and the real owner checks); callback registry bullet (verbs from the flow's header, §2d); key-files row (`warehouseRegistry` modes, `warehouseRemoval`, `warehouseRemovalCards`, `warehouseRemoveFlow`, `scripts/warehouse-readers-scan.js`); Settings toggles row `WAREHOUSES_REMOVED | blank | …` (P5 item 27).
- `docs/add-warehouse.md`, `docs/DATA_COLLECTIONS.md`, `docs/csv-import-template.md` (P5 items 28–30).
- `specs/WH-R1_REMOVE_WAREHOUSE.md`: status line → shipped/built; new §8 "The build": steps, decisions of §1a reported to the owner, tests, the known limits (C16 blind to blank-identity rows; `/revert_packages` and the direct `inventoryService.returnThan/returnPackage` not hooked; the lenient transfer windows; a hand edit of the cell bypasses both admins; punctuation variants; the remaining items of §4 below).

---------------------------------------------------------------------------------------------------

# 4. Open for the orchestrator

1. **`rename_warehouse`**: spec §6.4 recommends making its executor refuse outright; the owner's "Go with all your recommendations" was said of §3's layout and four points. Plan follows §7 (refused only for a removed name; S0 reads Settings before renaming). One line refuses it outright if the owner's word covers §6.4.
2. **`formatAction` label** (`warehouse removal` / `warehouse restore`) in `evaluate.js` is outside the allowed edit list; without it the admins' DM reads `All remove warehouse operations require 2nd admin approval.`
3. **Audit of a removed store holding returned goods** (C1 m10): hidden per §4; the goods cannot be counted there until a restore. Owner's word to show it marked instead.
4. **Controller typed `add_bank` / `remove_bank`** (lenient read-then-rewrite; reachable only with `AI_TEXT_PARSER=1`): left, needs a controller edit outside this feature.
5. **`/revert_packages`** (controller) and the exported `inventoryService.returnThan` / `returnPackage` put goods back with no instant notice; C16 reports them at 20:00.
6. **C16 on an unreadable mark** counts 1 (the nightly DM goes out saying the check did not run). Alternative `{count:0}`.
7. **Reported decisions (not defects)**: the closing notice skips the asker and the approver (they read `result.note`); departments and `BRANCH_WAREHOUSES` whose only store is removed are disclosed, not blocked (Add Employee for such a branch falls back to the full live list); field roles (marketer, salesman) block like employees; `revert_sale_bundle` waiting never blocks a removal (its goods go back and the admins are told); refusals at approval reach the admin under the generic `⚠️ Approved but execution failed:` prefix (`approvalEvents.js` not changed; the request stays waiting); Catalogue Entry customer lines (`holdings`) at a removed place are refused too; Supply/Loan catalogue place pickers hide a removed place; one-store skips (Supply Request, Sell Bundles) open a removed store's designs with no `· removed` mark.
8. **Lenient windows accepted**: during a Settings outage a transfer ORDER may be raised to a removed store (dispatch re-checks; receipt is never refused; the notice + C16 report it). The owner should protect the `WAREHOUSES_REMOVED` cell.
9. **Builder must verify before typing** (not found / not re-checked by the synthesizer): `departmentsRepository.invalidateCache`, `catalogStockRepository.invalidateCache`, `adminNotice.boundBot`, `goodsReceiptFlow` callback `gr:back:warehouse`, the `renderError` signatures of `bulkReceiveFlow` / `userAddFlow`, `warehouseAuditFlow`'s picker function name for `wai:wh:`, every `stockEngine.transition(… aj.from …)` inside `abortInner`. If one is missing, use the nearest existing equivalent and say so in the commit.
