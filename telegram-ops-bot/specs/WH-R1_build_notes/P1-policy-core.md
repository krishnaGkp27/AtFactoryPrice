# P1 — Policy, Settings, the registry module and the executors (WH-R1)

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (paths below are relative to it).
Contract: `specs/WH-R1_REMOVE_WAREHOUSE.md` §2, §3, §4, §5, §7.

---

# 1. Policy — `src/risk/evaluate.js`

## Facts
- `WRITE_ACTIONS` (l.14–68) ends `// EDB-3 — switching two bales …` / `'switch_bales',` / `];`. **`add_warehouse` and `rename_warehouse` are NOT in WRITE_ACTIONS** (they are only in ALWAYS).
- `ALWAYS_APPROVAL_ACTIONS` (l.81–197) holds `// P2 — dual-admin gate for warehouse structural changes.` / `'add_warehouse', 'rename_warehouse',` (l.88–89); ends `'switch_bales',` / `];` (l.196–197).
- `DUAL_ADMIN_ACTIONS` (l.208–271): no warehouse code. Last entries: `'release_backup',` (l.264) and the EDB-3 comment + `'switch_bales',` (l.270), `];` (l.271). Comment l.206: "Every entry here MUST also be in ALWAYS_APPROVAL_ACTIONS (unit test pins the invariant)."
- `requiredAdminApprovals({ action, requesterIsAdmin, adminCount, dual })` (l.287–294): `if (!dual && !DUAL_ADMIN_ACTIONS.includes(action)) return 1; if (requesterIsAdmin) return 1; … Math.max(1, Math.min(2, available))`.
- `needsTwoAdmins(aj)` (l.307–311): `if (DUAL_ADMIN_ACTIONS.includes(action)) return true; return require('../services/customerApprovals').twoAdminsNow(aj);`
- `evaluate()` (l.334–363): for ALWAYS actions `const who = isAdm ? '2nd admin' : (isDual ? 'two-admin' : 'admin');` → reason `All ${formatAction(action)} operations require ${who} approval.`
- `formatAction` map (l.365–382) has `receive_goods: 'goods receipt', add_warehouse: 'warehouse creation', rename_warehouse: 'warehouse rename',` and ends `switch_bales: 'bale switch', // EDB-3`.
- Exports (l.384–388): `evaluate, getThresholds, requiredAdminApprovals, needsTwoAdmins, WRITE_ACTIONS, ALWAYS_APPROVAL_ACTIONS, SUPER_ADMIN_APPROVAL_ACTIONS, DUAL_ADMIN_ACTIONS`.

### Tests / smoke that pin the lists (all verified)
| Where | What it pins | Effect of S1/S2 |
|---|---|---|
| `test/unit/risk/evaluate.test.js` l.35–47 | non-empty, no duplicates in WRITE/ALWAYS/SUPER | must keep: no duplicate when adding |
| same l.61–65 | `add_warehouse`, `rename_warehouse` ∈ ALWAYS | unchanged |
| same l.109–113 | every DUAL ⊆ ALWAYS | new codes must be in ALWAYS |
| same l.115–121 | inventory list ∈ ALWAYS ∧ DUAL | unchanged |
| same l.127–153 `requiredAdminApprovals matrix` | uses `add_contact`, `receive_goods`, `sale_bundle` only | unchanged |
| `scripts/smoke.js` S4 (l.236–305) | enum → policy only (`"action": "…"` line of `intentParser.js`) | green: new codes are not in the enum, and the enum has no `add_warehouse` (verified: only `add_bank`, `remove_bank`, `list_banks`, `report_warehouses`) |
| smoke S16.7 (l.2835–2841) | `add_warehouse` ∈ ALWAYS | unchanged |
| smoke S16.9 (l.2856–2880) | executes `add_warehouse` with a **stub settingsRepository `{ getAll, set }`** and expects `/already exists/` | **breaks in S0/S2** (strict read / registry read): stub must gain `getAllStrict` + `getAllFresh` |
| smoke S46.2 (l.7752) | DUAL ⊆ ALWAYS | new codes in both |
| smoke S46.4 (l.7764) | matrix on receive_goods/add_contact | unchanged |
| smoke S46 `everyListed` (l.~7782) | `needsTwoAdmins({action:a}) === true` for every DUAL entry | true by construction |
| smoke S4 KNOWN_SAFE | nothing warehouse-related | — |
No test pins "add_warehouse needs one approval" (searched `test/`, `scripts/` for `add_warehouse`: only S16.*, oldRequestConfirm, approverNames, approvalsInboxFlow card, usageTracker, oldRequestGate — none counts signatures of an EMPLOYEE-raised add_warehouse; every raiser there is an admin: `KRISHNA`/`MUSA`).

## Design
Two new codes, tap only, never in the intentParser enum. `formatAction` labels so `evaluate()` reads `All warehouse removal operations require 2nd admin approval.`

## Edits
- **S1** `src/risk/evaluate.js` `DUAL_ADMIN_ACTIONS` — after `'switch_bales',` (l.270) add:
  ```js
  // WH-R1 / WH-ADD2 (owner, 20-Dec-2026: "two admins for remove and for
  // restore, and Add Warehouse moves to two admins as well") — an employee's
  // add_warehouse needs two admins; an admin's own needs one OTHER admin.
  'add_warehouse',
  ```
  Also edit the ALWAYS comment block l.73–80 ("Warehouse mutations (add/rename) live here because …dual-admin sign-off") — leave text, add one line: `// WH-ADD2 — add_warehouse is now in DUAL_ADMIN_ACTIONS too (it was one approval until 20-Dec-2026).`
- **S2** same file:
  - `WRITE_ACTIONS` after `'switch_bales',`: `// WH-R1 — removing a warehouse, and restoring one (see ALWAYS list below).` + `'remove_warehouse', 'restore_warehouse',`
  - `ALWAYS_APPROVAL_ACTIONS` after `'switch_bales',`: comment quoting the owner ("making sure that removing warehouse will not have any impact on the goods") + `'remove_warehouse', 'restore_warehouse',`
  - `DUAL_ADMIN_ACTIONS` after `'add_warehouse',` (S1): `// WH-R1 — two admins; the executor refuses a pair that is not two different ADMIN_IDS admins.` + `'remove_warehouse', 'restore_warehouse',`
  - `formatAction`: after `rename_warehouse: 'warehouse rename',` add `remove_warehouse: 'warehouse removal', restore_warehouse: 'warehouse restore', // WH-R1`.
  Nothing else in the file (no change to `requiredAdminApprovals`, `needsTwoAdmins`, `evaluate`).

## Tests
- `test/unit/risk/evaluate.test.js` — add one block:
  - `WH-ADD2: add_warehouse is dual` — ∈ ALWAYS ∧ DUAL; `requiredAdminApprovals({action:'add_warehouse', requesterIsAdmin:false, adminCount:3}) === 2`; `…requesterIsAdmin:true… === 1`; `needsTwoAdmins({action:'add_warehouse'}) === true`; employee `evaluate()` reason matches `/warehouse creation operations require two-admin approval/`. (Fails before S1.)
  - `WH-R1: remove/restore are in all three tables` — like the RET-4 block (l.~201): ∈ WRITE ∧ ALWAYS ∧ DUAL; admin `evaluate()` → `/2nd admin/` and `/warehouse removal/`; employee → `/two-admin/`.
  - `WH-R1: tap-only` — read `src/ai/intentParser.js` text, assert the `"action": "…"` enum contains neither code (pins the "never in the enum" decision).
- `scripts/smoke.js`: optional `S16.7b` — `DUAL_ADMIN_ACTIONS.includes('add_warehouse')`. Not required.

---

# 2. Settings — `src/repositories/settingsRepository.js`

## Facts
- `DEFAULTS` object l.17–~296 (ends with `SHEET_BACKUP_RETENTION_DAYS: 14,` / `};`). `ADD_CUSTOMER_APPROVALS: 1` l.200; `OFFSITE_BACKUP_ENABLED: 0` l.109; `THAN_VISIBILITY_WAREHOUSES: 'Kano office'` l.66.
- `blankValue(key)` l.337–339: number default → default; else `''`.
- Cache l.360–367: `CACHE_TTL_MS = 30 * 1000; let _cache = null;` `invalidateCache()` zeroes it.
- `getAllStrict()` l.377–381: **serves the 30 s cache** (`if (_cache && now - _cacheTs < CACHE_TTL_MS) return { ..._cache }; return readFresh();`) — throws only when the sheet must be read and the read fails.
- `readFresh()` l.383–403: `sheets.readRange(SHEET, 'A2:C')`, strips one leading `'`, `map[k] = isNaN(Number(v)) ? v : Number(v)` (**a value that looks numeric comes back as a Number** — a warehouse named `123` would read as `123`), writes `_cache`. **Not exported.**
- `getAll()` l.405–418: cache, else `readFresh()`; on throw `logger.warn(...)` and `return { ...DEFAULTS }` (errors not cached).
- `set(key, value)` l.420–449: under `runExclusive('settings:set', …)`; reads `A2:C`, picks the LAST row whose key matches; **missing row → `sheets.appendRows(SHEET, [[key, valueStr, updatedAt]])`** (the first write creates the row); writes `"'" + String(value)`; then `invalidateCache()`.
- `ensureRow(key, value)` l.457–466: adds the row only when absent (BKP-4 precedent `offsiteBackup.ensureSwitchRows` l.811–821; ACA-1 `customerApprovals.js:168`).
- Export l.468: `{ getAll, getAllStrict, set, ensureRow, invalidateCache, ensureHeader, DEFAULTS }`.
- `test/unit/repositories/settingsBlankCells.test.js`: `IN_DEFAULTS` table (every DEFAULTS key needs a class; l.202–215 asserts both ways); class `blank` is pinned to exactly four keys (l.~306 `deepEqual(blanks.sort(), ['ATTENDANCE_CHASE_TEXT', 'ATTENDANCE_NOTIFY_IDS', 'INVOICE_RATE_MULTIPLIER', 'THAN_VISIBILITY_WAREHOUSES'])`); `text` keys must have a string default and an empty cell reads `''`; a scan (l.233–258) fails on any `settings.KEY` / `all.KEY` / `s.KEY` read without a class.

## Design
- **Fresh strict read**: export the existing `readFresh` under a clear name — the smallest change: `module.exports = { getAll, getAllStrict, getAllFresh: readFresh, … }`, with a JSDoc line on `readFresh`: "no cache; throws when the sheet cannot be read; refreshes the cache." Used by the two executors, `markRemoved`/`unmark`, and the S0 fixes where a list is rewritten.
- **New key** `WAREHOUSES_REMOVED: ''` in DEFAULTS (comment: WH-R1, comma list of names, compared by `warehouseRegistry.key`; blank = nothing removed; written only by the two executors; clearing by hand undoes every removal). With a default in DEFAULTS, a failed lenient `getAll()` reads `''` = nothing removed = the name is shown (spec §7 "a failed read shows the name").
- **Class**: `text` in `IN_DEFAULTS` (`WAREHOUSES_REMOVED: 'text',  // WH-R1 — empty = nothing is removed`). Not `blank`: the blank list is pinned to four keys and the empty meaning equals the consumer default anyway.
- **Row at boot: NO.** `set()` appends the row on the first removal, so no boot code, no `server.js`/`schemaMapper` change, no empty row for an owner to wonder about. (Precedents that add at boot are switches the owner must SEE to turn on; this mark is written by the bot.) Docs (S6) name the row.

## Edits
- **S0** `settingsRepository.js` l.468: add `getAllFresh: readFresh` to the export; JSDoc above `async function readFresh()`.
- **S2** `DEFAULTS`: before `// CUR-2 …`-unrelated tail, e.g. after `ADD_CUSTOMER_APPROVALS: 1,` add
  ```js
  // WH-R1 (owner, 20-Dec-2026) — the warehouses taken out of new work, by
  // name, comma-separated (a hand edit with ; or a new line is read too),
  // compared by services/warehouseRegistry.key. Blank = nothing removed.
  // Written only by the remove_warehouse / restore_warehouse executors.
  WAREHOUSES_REMOVED: '',
  ```
- **S2** `test/unit/repositories/settingsBlankCells.test.js` `IN_DEFAULTS`: add `WAREHOUSES_REMOVED: 'text',` (else l.203 fails).

## Tests
- `test/unit/repositories/settingsFresh.test.js` (new): `getAllFresh` reads the sheet even when the cache is warm (fake `readRange` counts calls: `getAllStrict()` twice = 1 read, `getAllFresh()` after = 2); throws when `readRange` throws; refreshes the cache (a following `getAll()` makes no read).
- settingsBlankCells passes with the new row (existing test; the `text` checks run on the key automatically).

---

# 3. `src/services/warehouseRegistry.js` (new, S2)

## Facts that constrain it
- Every picker reader found is `async` (`warehouseFlow.listMergedWarehouses` l.108, `goodsReceiptFlow.listAllWarehouses` l.123, `bulkReceiveFlow.listAllowedWarehouses` l.626, `photoReceiveFlow.listAllowedWarehouses` l.1007, `transferFlow.showDest` l.838, `snapSaleFlow.showTransferDest` l.453, `warehouseAuditFlow.auditWarehouses` l.107, `userAddFlow.resolveWarehouseChoices` l.488, `locationService.allPlaces` l.39). `utils/auditCountParser.parseAuditBatch(text, knownWarehouses)` (l.42) is sync but takes the list as a parameter — filter at its async caller `warehouseAuditFlow.js:832`. **No sync reader is needed**; a sync `cachedRemovedSet()` is offered only for a sync card builder (approvalCards), see below.
- House normaliser precedent: `utils/catalogueKey.js:30` `text = (v) => String(v ?? '').replace(/\p{Cf}/gu, '').trim()`; `\s` in JS already covers U+00A0, U+2007, U+202F.
- `warehouseFlow.canonicalizeWarehouseName` (l.83) title-cases — never a key; `locationService` `norm` (l.27) = trim+lower only.

## Design
```js
'use strict';
const settingsRepository = require('../repositories/settingsRepository');
const { runExclusive } = require('../utils/asyncMutex');
const logger = require('../utils/logger');

const KEY_NAME = 'WAREHOUSES_REMOVED';
const LOCK = 'settings:WAREHOUSES_REMOVED';
const FORBIDDEN = /[,;\r\n]/;

/** NFC, format chars (\p{Cf}: zero-width, BOM, soft hyphen) removed, any
 *  whitespace incl. no-break read as one space, trimmed, lower-case. */
function key(name) {
  return String(name == null ? '' : name).normalize('NFC')
    .replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** The cell → [{ name, key }] (first spelling of a key wins, order kept).
 *  Accepts a Number (readFresh coerces "123"). Splits on , ; and line breaks. */
function parseCell(cell) { … String(cell ?? '').split(/[,;\r\n]+/) … dedupe by key, drop empty keys }

/** The cell a list is written as: names joined by ',' (WAREHOUSE_LIST convention). */
function formatCell(entries) { return entries.map((e) => e.name).join(','); }

async function readSettings({ strict = false, fresh = false } = {}) {
  if (fresh) return settingsRepository.getAllFresh();      // throws
  if (strict) return settingsRepository.getAllStrict();    // throws on a needed read that fails
  return settingsRepository.getAll();                      // DEFAULTS on failure → '' → nothing removed
}

/** [{name,key}] as stored. strict/fresh throw on a failed read. */
async function names(opts = {}) { const s = await readSettings(opts); remember(s); return parseCell(s && s[KEY_NAME]); }

/** Set<key>. Lenient: a failed read = empty set (the name is shown; logged once by getAll). */
async function removedSet(opts = {}) { return new Set((await names(opts)).map((e) => e.key)); }

async function isRemoved(name, opts = {}) { const k = key(name); return !!k && (await removedSet(opts)).has(k); }

/** The live ones (order kept). For pickers where goods ARRIVE or a store is ASSIGNED. */
async function pickable(list, opts = {}) { const r = await removedSet(opts); return (list || []).filter((n) => !r.has(key(n))); }

/** { live, removed } — for Manage Warehouses (removed shown apart) and source pickers (`· removed` mark). */
async function split(list, opts = {}) { … }

/** Sync, no read: the set from the LAST read this process made (any mode), or empty.
 *  Only for a synchronous builder; never for a decision. */
function cachedRemovedSet() { return new Set(_last); }   // _last filled by remember(s)

/** Refuse a name the cell cannot hold. */
function nameProblem(name) {
  const raw = String(name == null ? '' : name);
  if (!key(raw)) return 'The warehouse name is empty.';
  if (FORBIDDEN.test(raw)) return `"${raw.replace(/[\r\n]+/g, ' ')}" holds a comma, a semicolon or a line break, so the bot cannot record it as removed. Rename it on the sheet first.`;
  return null;
}

/**
 * Add the name to the mark. One lock, a fresh strict read, the write, then a
 * fresh read that must show it. Idempotent.
 * @returns {Promise<{ok:true, changed:boolean, name:string}|{ok:false, message:string}>}
 */
async function markRemoved(name) {
  const bad = nameProblem(name); if (bad) return { ok: false, message: `Nothing was changed: ${bad}` };
  return runExclusive(LOCK, async () => {
    let list;
    try { list = parseCell((await settingsRepository.getAllFresh())[KEY_NAME]); }
    catch (e) { return { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${why(e)}). Tap ✅ Approve again in a minute.` }; }
    const k = key(name);
    if (list.some((e) => e.key === k)) return { ok: true, changed: false, name: list.find((e) => e.key === k).name };
    const next = [...list, { name: String(name).replace(/\s+/g, ' ').trim(), key: k }];
    let writeErr = null;
    try { await settingsRepository.set(KEY_NAME, formatCell(next)); } catch (e) { writeErr = e; }
    // verify (also covers a write that landed but answered with an error)
    let after;
    try { after = parseCell((await settingsRepository.getAllFresh())[KEY_NAME]); }
    catch (e) { return { ok: false, unclear: true, message: `It is not known whether ${name} was marked removed (${why(writeErr || e)}). Do not reject. Tap ✅ Approve again in a minute.` }; }
    const has = after.some((e) => e.key === k);
    const lost = list.filter((e) => !after.some((a) => a.key === e.key));
    if (!has) return { ok: false, message: `Nothing was changed: the Settings sheet did not take the mark (${why(writeErr) || 'not found after the write'}). Tap ✅ Approve again in a minute.` };
    if (lost.length) logger.error(`warehouseRegistry: marks lost during write: ${lost.map((e) => e.name).join(', ')}`);
    return { ok: true, changed: true, name };
  });
}

/** Take the name off the mark (every spelling with the same key). Same shape. */
async function unmark(name) { … mirror of markRemoved: absent → { ok:true, changed:false }; verify absent after }

module.exports = { KEY_NAME, key, parseCell, formatCell, names, removedSet, isRemoved, pickable, split, cachedRemovedSet, nameProblem, markRemoved, unmark };
```
Notes:
- `unmark` must not be blocked by `nameProblem` for `,`/`;` (a hand-edited cell could never hold one anyway); it removes by key.
- `set()` takes its own lock `settings:set` inside ours (different key, no deadlock). Lock order everywhere: request lock → `bulk_receive_goods` (remove only) → `settings:WAREHOUSES_REMOVED` → `settings:set`.
- Lenient reads: `getAll()` failure returns DEFAULTS where the key is `''` → empty set → every name shown (loses nothing); strict modes throw and the caller says "could not be read".

## Tests — `test/unit/services/warehouseRegistry.test.js` (new)
1. `key`: `'  Lagos '`, `'LAGOS'`, `'La\u00A0gos'`? (no — `'Lagos\u00A0Office'` = `'lagos office'`), `'Lagos\u200B'`, `'Lago\u0301s'` vs NFC composed, `'Kano   office'` → equal keys; `'Kano-office'` ≠ `'Kano office'`.
2. `parseCell`: `'Cashmere, Chinos'`, `'Cashmere;Chinos\nIDUMOTA'`, `''`, `null`, `123` (Number) → names; duplicates by key collapse to the first spelling.
3. Lenient vs strict: fake `readRange` throws for `Settings` → `removedSet()` = empty, `pickable(['A'])` = `['A']`; `removedSet({strict:true})` rejects; `{fresh:true}` rejects.
4. `markRemoved`: writes `'Chinos'` on a missing row (row appended, value `'Chinos`); second call `changed:false` and no write; `'Cash,mere'` refused with no write; Settings read failure → `ok:false`, no `set` call; `set` throws but the row landed (fake writes then throws) → `ok:true`; `set` throws and nothing landed → `ok:false`.
5. Two concurrent `markRemoved('A')`, `markRemoved('B')` → cell holds both (the lock).
6. `unmark('chinos')` removes `Chinos` and `CHINOS`; absent → `changed:false`, no write.
7. `pickable` keeps order; `split` returns `{live, removed}`.

---

# 4. `executeApprovedAction` — structure (`src/services/inventoryService.js`)

## Facts
- `executeApprovedAction(requestId, approvedBy, enrichment)` l.904: `mutex.runExclusive(requestId, () => executeApprovedActionInner(...))` + usage tracking; returns the inner result.
- `executeApprovedActionInner` l.938: `const pending = await approvalQueueRepository.getAllPending();` (uncached `readRange('ApprovalQueue','A2:H')`, `approvalQueueRepository.js:73`; unreadable JSON becomes `{}` via `safeParse` l.207 — **a request that cannot be read is a pending row whose `actionJSON` has no `action`**). `item` not found → `{ ok:false, message:'Request not found or already resolved.' }`.
- l.947–948: `const frozen = require('./baleSwitch').freezeProblem({ pending, requestId, aj }); if (frozen) return { ok: false, message: frozen.message };`
- Locals l.949–988: `customMessage`, `closingNote`, `afterClosed` (l.973, TRF-25), `afterApplyHint` (l.978, EDB-3), `stampSigners`, `erpFailures`.
- Branch chain l.995–2765, ends `} else { return { ok: false, message: 'Unknown action type.' }; }`.
- Shared tail l.2767–2871: invoice for sale actions; `approverStamp.labelFor`; `approvalQueueRepository.updateStatus(requestId,'approved',…)`; on throw: read back via `getAllWithRowIndex()` (one row, `approved` → carry on); else with `afterApplyHint` throws `Applied. Only the request could not be marked approved (${why}). ${afterApplyHint}`; then `afterClosed()` in try/catch (l.2855–2857); `auditLogRepository.append('approval_approved', …)`; returns `{ ok:true, bundleReport, message: customMessage, erpFailures, invoice, approver, creditNote, rateNote, note: paymentNote || closingNote }`.
- **Refusal path, as the admin reads it** (`approvalEvents.js`, NOT to be changed): main approve path l.2674–2675 calls the executor; `ok:false` → l.2848–2855: `'Request not found…'` → `Already decided — nothing to do.`; `result.code === 'APPROVAL_NOT_RECORDED'` → buttons restored + `⚠️ ${result.message}`; **else** `⚠️ Approved but execution failed: ${result.message}` to the admin and `⚠️ Your request (…) was approved but could not be completed. Admin has been notified.` to the requester. The request stays `pending` (nothing marks it). `result.note` is appended to the admin's `✅ Request … approved by X. Changes applied.` (plain text, no parse mode, l.~2704) and passed into the requester's closing card (l.2729–2736).
- DUAL gate (`approvalEvents.js` l.2364–2470): `needsTwoAdmins` → `prior = actionJSON.approvals`; `requesterIsAdmin = auth.isAdmin(item.user)` (env + sheet admins); `adminCount` = env ∪ sheet admins minus an admin requester; `requiredAdminApprovals({…, dual:true})`; first signature saved as `{ approvals:[...prior, adminId], signoffs: trail }` via `updateActionJSON`, request stays pending. H1 self-approval guard l.2214–2262: own request refused while ANOTHER admin (env ∪ sheet) exists → a sole admin CAN approve their own; a sheet-only admin can tap.
- Executors that read Settings leniently and write a whole list back (all verified):
  - `add_bank` l.1605–1619: `getAll()` → `banks` → push → `set('BANK_LIST', …)` — **a failed read replaces the whole bank list with the one new bank.**
  - `remove_bank` l.1620–1627: failed read → `banks=[]` → `Bank "X" not found.` (wrong, not destructive).
  - `add_warehouse` l.1848–1878: `getAll()` → `existing` → push → `set('WAREHOUSE_LIST', existing.join(','))` — **failed read replaces WAREHOUSE_LIST with the one new name**; also `try { fromInv = await inventoryRepository.getWarehouses(); } catch (_) {}` — a failed Inventory read is taken for "no warehouses" and the dedup is skipped.
  - `rename_warehouse` l.2090–2113: renames Inventory FIRST (`stockEngine.renameWarehouse`), then the mirror `try { getAll() … if (idx >= 0) set(...) } catch (_) {}` — a failed read gives `existing=[]`, `idx=-1`, **no write** (not destructive; the mirror is silently skipped).
  - `set_unit_display` l.1470–1475 → `unitDisplayService.setWarehouseMode` (`unitDisplayService.js:177–189`): `getAll()` → `computeWarehouseCsv(settings.THAN_VISIBILITY_WAREHOUSES, …)` → `set(...)`. A failed read yields the DEFAULT `'Kano office'` → **the owner's list is replaced by `Kano office` ± one name.** Same fault.
  - `set_reminder_config` l.2613: writes ONE key, not a list — fine.
- Same fault outside executors (report only; not in this feature): controller typed `add_bank`/`remove_bank` l.5112–5137 (behind the ALWAYS gate, likely dead); `schemaMapper.js:728–731` seeds `BANK_LIST` with defaults when `getAll()` fails at boot and `set()`'s own read then succeeds (would overwrite the live list).

---

# 5. S0 FIX-SETLIST

## Design
Every executor that rewrites a Settings list reads it with `settingsRepository.getAllFresh()` (fresh: a hand edit inside the 30 s cache must not be lost either) and on a throw returns `ok:false`, writing nothing. One shared sentence:

`Nothing was changed: the Settings sheet could not be read (<reason>). Tap ✅ Approve again in a minute.` (`<reason>` = `e.code === 'SHEETS_QUOTA' ? 'Google Sheets is rate-limiting' : e.message`). The admin reads it as `⚠️ Approved but execution failed: Nothing was changed: …` (generic prefix, `approvalEvents.js`, not touched); the request stays waiting.

Small private helper in `inventoryService.js` (next to `paymentApproverPair`, l.~2877):
```js
/** FIX-SETLIST — the Settings map fresh, or the refusal an executor returns. */
async function settingsForListWrite() {
  try { return { settings: await require('../repositories/settingsRepository').getAllFresh() }; }
  catch (e) { return { refused: { ok: false, message: `Nothing was changed: the Settings sheet could not be read (${e && e.code === 'SHEETS_QUOTA' ? 'Google Sheets is rate-limiting' : (e && e.message) || 'unknown error'}). Tap ✅ Approve again in a minute.` } }; }
}
```

## Edits (all S0)
1. `add_bank` l.1608 — anchor `const all = await settingsRepo2.getAll();` (first of two) → `const read = await settingsForListWrite(); if (read.refused) return read.refused; const all = read.settings;`
2. `remove_bank` l.1622 — same anchor (second occurrence, inside `remove_bank`) → same three lines.
3. `add_warehouse` l.1864 — anchor `const allS = await settingsRepo3.getAll();` → same; and l.1870 `try { fromInv = await inventoryRepository.getWarehouses(); } catch (_) { /* repo unavailable */ }` → `try { fromInv = await inventoryRepository.getWarehouses(); } catch (e) { return { ok: false, message: \`Nothing was changed: the stock sheet could not be read to check the name (${e.message}). Tap ✅ Approve again in a minute.\` }; }`. Comment: FIX-SETLIST.
4. `rename_warehouse` l.2090 — move the Settings read BEFORE the stock rename: right after the `if (!oldName || !newName)` line insert `const read = await settingsForListWrite(); if (read.refused) return read.refused;` and in the mirror replace `const allS = await settingsRepo4.getAll();` by `const allS = read.settings;` (the mirror `try/catch` stays for the write). So an unreadable Settings sheet renames nothing.
5. `src/services/unitDisplayService.js` `setWarehouseMode` l.184 — `const settings = await settingsRepository.getAll();` → `const settings = await settingsRepository.getAllFresh();` (throws). The executor branch (inventoryService l.1470) gets `try { await unitDisplayService.setWarehouseMode(...) } catch (e) { return { ok:false, message: \`Nothing was changed: … (${e.message}) …\` }; }` — only when the throw is a read failure; simplest: catch all, same sentence with "the display units could not be saved". Recommended to include (same fault class); say so in the commit if the owner's scope is read narrowly.
6. `scripts/smoke.js` S16.9 stub l.2862–2865 — add `getAllStrict: async () => ({ WAREHOUSE_LIST: '' }), getAllFresh: async () => ({ WAREHOUSE_LIST: '' }),` (and to the S16.6 stub l.2822 for symmetry). Without it S16.9 throws a TypeError.

## Tests — `test/unit/services/settingsListWrites.test.js` (new; FakeSheets via `test/helpers/controllerHarness.installFakeSheets`, `fake.readRange` wrapped to throw for `'Settings'`; `settingsRepository.invalidateCache()` before each)
Each seeds an ApprovalQueue row and calls `inventoryService.executeApprovedAction(id, ADMIN)`:
- `add_bank` with Settings unreadable → `ok:false`, message matches `/Settings sheet could not be read/`; the Settings rows unchanged (no `BANK_LIST` written); queue row still `pending`. **Before the fix**: `BANK_LIST` becomes `Opay` alone → fails.
- `add_bank` with Settings readable after a WARM cache that is stale (cache read `GTB`, sheet now `GTB,Zenith` by hand) → result list `GTB,Zenith,Opay` (pins the fresh read; fails before).
- `remove_bank` unreadable → `/could not be read/` (before: `not found`).
- `add_warehouse` unreadable Settings → `ok:false`, `WAREHOUSE_LIST` untouched (before: replaced by the new name). Inventory unreadable (fake throws for `Inventory`) → `ok:false /stock sheet could not be read/` (before: approved).
- `rename_warehouse` unreadable Settings → `ok:false`, Inventory column I unchanged (before: renamed).
- `set_unit_display` unreadable Settings → `ok:false`, `THAN_VISIBILITY_WAREHOUSES` unchanged (before: `Kano office…` written).
- Readable happy paths unchanged: `add_bank` appends; `add_warehouse` appends; duplicate refused `/already exists/`.

---

# 6. The pair check

## Facts
- `offsiteBackup.releasePair(release)` l.529–539: `admins = envAdmins()` (`config.access.adminIds` as trimmed strings, l.475); `a = requestedBy`, `b = approvedBy`; missing → refuse; `a === b` → `A backup needs two different admins…`; either not in ADMIN_IDS → refuse. Called by the `release_backup` executor (l.1885–1898) as `releaseAllowed({ requestedBy: item.user, approvedBy })`.
- `baleSwitch.pairProblem(askerId, approverId)` l.770–778: asker not on `ADMIN_IDS` → `Nothing was changed: the person who asked for this switch is not on the bot's own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list raises the switch again.`; `!b || a === b || !onAdminList(b)` → `Nothing was changed: a switch needs a second admin.` Called in `applyApproved` l.985 with `requestedBy` = `item.user` (executor l.2755).
- Who asked = queue column B `item.user`. Who approved = executor parameter `approvedBy` (the final tapper). Earlier signatures: `actionJSON.approvals` (ids) and `actionJSON.signoffs` (`{id,name,at}`), written by the DUAL gate; `approverIds` is PAY-4b's payment-only field (executor-written, `request_payment` branch). For an ADMIN requester of a dual action `requiredAdminApprovals` = 1, so the first OTHER admin's tap executes and `approvals` is empty.

## Design — `warehouseRemoval.pairProblem(askerId, approverId, verb)`
```js
/** Two different Railway ADMIN_IDS admins: the asker and the approver. Null when they are. */
function pairProblem(askerId, approverId, verb /* 'removal' | 'restore' */) {
  const admins = (config.access.adminIds || []).map((x) => String(x).trim());
  const a = String(askerId || '').trim(); const b = String(approverId || '').trim();
  if (!a || !admins.includes(a)) return `Nothing was changed: the person who asked for this warehouse ${verb} is not on the bot's own admin list (Railway ADMIN_IDS). Reject this request; an admin on that list asks again.`;
  if (!b || a === b || !admins.includes(b)) return `Nothing was changed: a warehouse ${verb} needs a second admin from the bot's own admin list (Railway ADMIN_IDS).`;
  return null;
}
```
Closes: sole-admin self-approval (H1 lets it through), a Users-sheet-only admin's tap, a forged request row. A signature stored in `approvals` by a sheet admin does not count either (only `approvedBy` + `item.user` are used, as BKP-3/EDB-3).

---

# 7. The two executor branches and the arrival hook (S2)

## Design
### Placement
Both branches go right after the `add_warehouse` branch (l.1848–1884, before `} else if (aj.action === 'release_backup') {`). Body lives in `services/warehouseRemoval.js`; the branch only maps the result (keeps the hot file small):

```js
} else if (aj.action === 'remove_warehouse' || aj.action === 'restore_warehouse') {
  // WH-R1 (owner, 20-Dec-2026) — a warehouse is removed by ONE Settings mark
  // (WAREHOUSES_REMOVED); nothing on any sheet row is deleted or rewritten.
  const removal = require('./warehouseRemoval');
  const res = await removal.applyApproved({ requestId, aj, requestedBy: item.user, approvedBy, pending });
  if (!res.ok) return { ok: false, message: res.message };
  closingNote = res.note;
  afterApplyHint = removal.AFTER_APPLY_HINT;
  afterClosed = res.afterClosed || null;
```

### `warehouseRemoval.applyApproved`
```js
const AFTER_APPLY_HINT = 'Tap ✅ Approve again: the mark is already written, so it only closes the request.';

async function applyApproved({ requestId, aj, requestedBy, approvedBy, pending }) {
  const removing = aj.action === 'remove_warehouse';
  const verb = removing ? 'removal' : 'restore';
  const name = String(aj.name || '').trim();
  const k = registry.key(name);
  if (!k) return refuse('Nothing was changed: the request names no warehouse.');
  if (aj.key && aj.key !== k) return refuse('Nothing was changed: the request was altered (its name and key differ). Reject it.');
  const pair = pairProblem(requestedBy, approvedBy, verb);
  if (pair) return refuse(pair);

  // fresh strict: is it already in the wanted state? (safe to run twice)
  let removedNow;
  try { removedNow = await registry.removedSet({ fresh: true }); }
  catch (e) { return refuse(`Nothing was changed: the list of removed warehouses could not be read (${why(e)}). Tap ✅ Approve again in a minute.`); }
  if (removing && removedNow.has(k)) return done({ already: true });
  if (!removing && !removedNow.has(k)) return done({ already: true });

  if (removing) {
    // the guard again, under the lock every stock intake writes in, so a
    // container or a bale edit cannot land between the check and the mark
    return mutex.runExclusive('bulk_receive_goods', async () => {
      let fresh;
      try { fresh = await approvalQueueRepository.getAllPending(); }   // read INSIDE the lock, before stock
      catch (e) { return refuse(`Nothing was changed: the waiting requests could not be read (${why(e)}). …`); }
      const verdict = await judge({ name, excludeRequestId: requestId, pending: fresh });   // P2 owns judge
      if (!verdict.ok) return refuse(verdict.message);                 // unreadable sheet → message
      if (verdict.blocks.length) return refuse(`Nothing was changed: ${name} is still in use — ${verdict.blocks.map((b) => b.line.replace(/^🔒 /, '')).join(' · ')}. Reject this request, or approve it again once that is finished.`);
      const m = await registry.markRemoved(name);
      if (!m.ok) return refuse(m.message);
      return done({ already: false });
    });
  }
  // restore: one open request per name — a waiting remove of the same key blocks it
  const other = (pending || []).find((p) => String(p.requestId) !== String(requestId)
    && ['remove_warehouse', 'restore_warehouse'].includes(p.actionJSON && p.actionJSON.action)
    && registry.key(p.actionJSON.name) === k);
  if (other) return refuse(`Nothing was changed: another request for ${name} is waiting (${shortRef(other.requestId)}). Decide that one first.`);
  const u = await registry.unmark(name);
  if (!u.ok) return refuse(u.message);
  return done({ already: false });

  function done({ already }) {
    return {
      ok: true,
      note: removing
        ? (already ? `➖ ${name} was already removed. Nothing changed again.` : `➖ ${name} is removed. It is no longer offered where goods arrive or a store is assigned. Nothing was deleted: goods, sales and reports stay as they are.`)
        : (already ? `↩️ ${name} was not removed. Nothing changed.` : `↩️ ${name} is restored and offered everywhere again.`),
      afterClosed: already ? null : () => tellAdmins({ removing, name, requestId, aj, requestedBy, approvedBy }),
    };
  }
}
```
- `refuse(m)` = `{ ok:false, message:m }`.
- Audit (inside `done` when `!already`, best-effort try/catch — the shared tail writes `approval_approved` too): `auditLogRepository.append(removing ? 'warehouse_removed' : 'warehouse_restored', { requestId, name, key: k, reason: aj.reason || '', reasonCode: aj.reasonCode || '', requestedBy, approvedBy, facts: aj.facts || null }, approvedBy)`. Write it BEFORE returning ok (the mark is written; the audit is the record of who/why). `auditLogRepository.append(eventType, payload, user)` (l.22) is the API; precedent RMV-1 l.1592 `auditLogRepository.append(aj.action, {...}, approvedBy)`.
- `tellAdmins` (afterClosed, runs only once the request IS marked approved; never fails the approval): one plain message through `services/adminNotice.tell(text, { except: [requestedBy, approvedBy] })` (API: `tell(text, { except = [], only = null })`, best-effort, never throws; env ∪ sheet admins; precedent `baleSwitch.tellAfterClose` l.~1130 excludes asker and closer because both read it on their own messages — the approver gets `result.note`, the asker the closing card with `result.note`). Text:
  ```
  ➖ Warehouse removed: Chinos · R-4F72
  Asked by Krishna · approved by Musa
  Reason: Added by mistake
  Nothing was deleted. Goods, sales and reports stay as they are.
  ```
  (restore: `↩️ Warehouse restored: Chinos · R-4F72` / `Asked by … · approved by …`). Names through `approvalCards.resolveUserLabel(id, adminNotice.boundBot())`; ref through `approvalCards.shortRequestRef`.

### The arrival hook — `warehouseRemoval.arrivalProblem(aj)`
Inserted in `executeApprovedActionInner` right after l.948 (`if (frozen) return { ok: false, message: frozen.message };`):
```js
  // WH-R1 — a request that would land goods at, or assign, a REMOVED
  // warehouse is refused when approved. No read for any other action.
  const arriving = await require('./warehouseRemoval').arrivalProblem(aj);
  if (arriving) return { ok: false, message: arriving.message };
```
Shape:
```js
/** action → (aj) => the store names it would land goods at / assign. P4a + P4b fill the bodies. */
const ARRIVAL = {
  receive_goods:      (aj) => [aj.warehouse],
  bulk_receive_goods: (aj) => [aj.warehouse, ...(…items/summary warehouses — P4a)],
  add: (aj) => [aj.warehouse], add_stock: (aj) => [aj.warehouse],
  add_user:           (aj) => [...(aj.warehouses || [])],
  add_contact:        (aj) => [...(aj.stores || [])],   // P4b: exact field (stores CSV / array)
  catalog_entry:      (aj) => …place fields (P4b),
  catalog_return:     (aj) => …return place (P4b),
  add_warehouse:      (aj) => [aj.name],
  rename_warehouse:   (aj) => [aj.oldName, aj.newName],
};
// NEVER here: return_*, revert_sale_bundle, sale_bundle restart, transfer_stock
// (rejected-back), remove_warehouse, restore_warehouse — goods go back to the
// store they came from (§7); S5 tells the admins.

async function arrivalProblem(aj) {
  const pick = ARRIVAL[aj && aj.action];
  if (!pick) return null;                                  // no read
  let names; try { names = uniqByKey(pick(aj).flat().filter((n) => registry.key(n))); } catch (_) { names = []; }
  if (!names.length) return null;                          // no read
  let removed;
  try { removed = await registry.removedSet({ strict: true }); }  // 30 s cache ok: our own writes invalidate it
  catch (e) { return { message: `Nothing was changed: the list of removed warehouses could not be read (${why(e)}). Tap ✅ Approve again in a minute.` }; }
  const hit = names.filter((n) => removed.has(registry.key(n)));
  if (!hit.length) return null;
  if (aj.action === 'add_warehouse') return { message: `Nothing was changed: ${hit[0]} was removed as a warehouse. Reject this request and use ↩️ Restore a removed warehouse (🏭 Warehouses → ➖ Remove Warehouse).` };
  return { message: `Nothing was changed: ${hit.join(', ')} ${hit.length === 1 ? 'was' : 'were'} removed as a warehouse, so nothing can arrive there or be assigned to it. Reject this request and raise it again for another store, or restore the warehouse first.` };
}
```
- Fail CLOSED on an unreadable mark, but only for a request that names a store (others make no read). An empty-store request makes no read.
- Transfers (`transfer_stock`) never reach `executeApprovedAction` (no branch; their stages run in `transferService`) — the "new transfer to a removed store" refusal belongs to P4 (raise + dispatch).
- Order: after `freezeProblem` (a frozen bale message wins; neither writes).

## Tests — `test/unit/services/warehouseRemovalApply.test.js` (new; FakeSheets; `config.access.adminIds` set and restored; `adminNotice.bind(fakeBot)`)
1. `pairProblem`: asker not in ADMIN_IDS → message; same id → second admin; approver sheet-only admin → second admin; two env admins → null.
2. Remove happy path via `executeApprovedAction` (a `remove_warehouse` row by admin A, approved by B, empty store): `WAREHOUSES_REMOVED` = `Chinos`; queue row `approved`; AuditLog has `warehouse_removed` with reason; `result.note` matches `/Chinos is removed/`; adminNotice sent to the third admin only (not A, not B).
3. Run twice: second `executeApprovedAction` on a re-seeded pending row with the mark already present → `ok:true`, note `/already removed/`, no Settings write (count `updateRange`/`appendRows` on `Settings`), no second admin notice.
4. Guard again at approval: a live row (`status: available`) at `Chinos` added AFTER submit → `ok:false`, `/still in use/`, no mark, row stays pending.
5. Guard leaves its own request out: the request itself names `Chinos` → still approved.
6. A waiting `restore_warehouse` for `CHINOS` blocks the remove; a waiting remove for `Chinos` blocks the restore.
7. Settings unreadable (fake throws for `Settings`) → `ok:false /could not be read/`, nothing written, pending.
8. Sole admin (`ADMIN_IDS = A`, A raised, A approves through `executeApprovedAction(id, A)`) → refused.
9. Restore happy path and idempotent restore (not removed → `ok:true`, `/was not removed/`, no write).
10. `afterApplyHint`: `updateStatus` fails once (fake throws for the status write) and read-back does not show approved → thrown error message contains `Tap ✅ Approve again: the mark is already written`; next call closes with `already`.
11. Arrival hook: `receive_goods` to `Chinos` while removed → `ok:false /was removed as a warehouse/`, Inventory untouched; same with `cHinos ` spelling; `add_warehouse` for `chinos` → `/use ↩️ Restore/`; `add_user` with `warehouses:['Chinos','Lagos']` → refused; `return_thans` whose store is removed → NOT refused by the hook; `sell_than` → **no Settings read** (fake `readRange` call log has no `Settings` read caused by the hook — assert with the cache invalidated); unreadable Settings + `receive_goods` → refused; unreadable Settings + `sale_bundle` → hook makes no read, not refused.
12. Lock: `remove` approval and a `receive_goods` approval to the same store started together → exactly one outcome: either the receive lands and the remove is refused (still in use / waiting request), or the remove lands and the receive is refused; never both written.

---

# 8. S1 WH-ADD2

## Facts — every text stating Add Warehouse's approvers
- `src/flows/warehouseFlow.js`: header l.4 "dual-admin-gated"; l.183–185 comment; **user-visible**: l.199 `'_Will be queued for 2nd-admin approval — your submit cannot self-approve._'`; l.248 `_On submit: queued for 2nd-admin approval. …_`; l.332 `• Approver: 2nd admin (you cannot self-approve)`; l.318 `riskReason: risk.reason || 'dual_admin_required'` (reason from `evaluate()`; after S1 an employee reads `All warehouse creation operations require two-admin approval.`, an admin `… require 2nd admin approval.`).
- `src/flows/goodsReceiptFlow.js` l.9, l.518 comments "dual-admin" (no user text); delegates employees to `warehouseFlow.start` (l.521–534) — **the only door an employee reaches**.
- Controller `case 'add_warehouse'` l.10647–10655 comment "dual-admin approval policy"; entry admin-only.
- `src/services/activityRegistry.js` l.178 comment; `src/flows/approvalsInboxFlow.js` l.96 group `warehouse` already `dual: true` (⚠️ badge) — unchanged; add `'remove_warehouse', 'restore_warehouse'` to that group's actions (S2/S3; P3 owns it).
- `approvalGate.requiredFor(row)` l.348–361: `needsTwoAdmins(aj)` → `requiredAdminApprovals({…, dual:true})` with pool = env admins minus an admin requester → after S1 an employee's add_warehouse reads `🔏 1 of 2` on status / My Requests / progress cards automatically. No edit.
- Tests asserting the old wording: none (`grep "2nd-admin approval\|self-approve" test/` hits only landedCost and sellThanList, unrelated). Smoke S16.9b only checks the flow does not refuse a non-admin.

## Edits (S1)
- `src/risk/evaluate.js` — §1 above.
- `src/flows/warehouseFlow.js` — make the three texts true for both requesters (one helper):
  ```js
  /** WH-ADD2 — who approves, in the requester's words. */
  function approverWords(userId) {
    return auth.isAdmin(userId) ? 'one other admin (you cannot approve your own)' : 'two admins';
  }
  ```
  l.199 → `` `_Will be queued for approval by ${approverWords(userId)}._` `` · l.248 → `` `_On submit: queued for approval by ${approverWords(userId)}. Once approved, …_` `` · l.332 → `` `• Approver: ${approverWords(userId)}` `` (`render` already has `userId`; `handleText` has `userId`). Comments l.4/183–185 get "(two admins since WH-ADD2)".
- `src/flows/goodsReceiptFlow.js` — none (comments already say dual).
- Waiting requests when the rule changes: decided at TAP time by `needsTwoAdmins(item.actionJSON)` in `approvalEvents` — an EMPLOYEE's add_warehouse already waiting needs two signatures from the deploy on (the next tap is recorded as `🔏 1 of 2`); an ADMIN's waiting request still needs one other admin (unchanged); a request already half-signed does not exist (it was single). Requests decided before stay decided. Say so in the S1 commit and docs.

## Tests (S1)
- evaluate.test.js block (§1).
- `test/characterization/addWarehouseTwoAdmins.test.js` (new, controller harness): employee (via `gr:wh_new` → `wh:*` → submit) raises `add_warehouse 'Testwh'`; admin A taps `approve:` → row stays `pending`, `actionJSON.approvals = [A]`, `WAREHOUSE_LIST` unchanged; admin B taps → `approved`, `WAREHOUSE_LIST` contains `Testwh`. Admin-raised: one other admin approves at once. Submitted card text: employee sees `two admins`, admin sees `one other admin`. (Fails before S1: first tap approves.)
- Existing tests unaffected: `oldRequestConfirm.test.js`, `approverNames.test.js` raise as admins (`KRISHNA` in ADMIN_IDS / Users-sheet admin; requester admin → 1 approval).

---

# 9. Approval registry and gate

## Facts
- Entry shape (`approvalRegistry.js` l.1–40, `entryFor` l.178–188): `{ icon, label, twin: { key(aj), policy: 'refuse'|'flag'|'off', scope: 'open'|'window', anyRequester, refuse? }, oneLine(aj), nudge }`; `DEFAULT_TWIN = { key:null, policy:'flag', scope:'window', anyRequester:false }`.
- Precedents: `release_backup` `twin: { key: () => 'backup', policy: 'refuse', scope: 'open', anyRequester: true }` (l.98–103); `switch_bales` l.118–130.
- `approvalGate.findOpenTwin` l.168–219: the queue scan filters `r.actionJSON.action === action` — **a twin is only ever the SAME action code.** So one twin rule cannot span `remove_warehouse` + `restore_warehouse`. `registerTwinSource(action, fn)` (l.76) can look across codes, but it is **fail-open** (`twin source … failed (allowing)`, l.186) and so is the queue read (l.192).
- `raise()` returns `{ ok:false, refused:'twin', twin }` for a refused twin (l.287–290).

## Design
- Two entries (S2), same key on both so each code refuses its own repeat:
  ```js
  // WH-R1 (owner, 20-Dec-2026) — a warehouse removed by one Settings mark, and restored; two admins.
  remove_warehouse: {
    icon: '➖', label: 'Remove warehouse',
    twin: { key: (aj) => { const k = require('./warehouseRegistry').key(aj && aj.name); return k ? `wh:${k}` : null; }, policy: 'refuse', scope: 'open', anyRequester: true },
    oneLine: (aj) => [aj.name || '', aj.reason || ''].filter(Boolean).join(' · '),
  },
  restore_warehouse: {
    icon: '↩️', label: 'Restore warehouse',
    twin: { key: <same>, policy: 'refuse', scope: 'open', anyRequester: true },
    oneLine: (aj) => aj.name || '',
  },
  ```
  (`approvalRegistry` is documented "Pure — no I/O": `warehouseRegistry.key` is pure; require it lazily or copy the 2-line key there. Recommend: export `key` from a tiny pure section and require it lazily inside the function.)
- **Cross-code rule ("one open request per name")** is enforced on STRICT reads, never by the gate:
  - Door (P3): before raising, `warehouseRemoval.openFor(key, pending)` over `approvalQueueRepository.getAllPending()` (a failed read refuses: "could not be read"); for remove, `judge` already counts any waiting request naming the store (its scan reads `name`), so a waiting restore blocks a remove as `🔒 1 waiting request names it: R-…`.
  - Executor: remove → `judge` (excluding itself) under the lock; restore → the explicit `other` check in §7.
  - Gate: the twin rule above stops the same code twice at the same instant (double tap / two admins).
- `warehouseRemoval.openFor(key, pending, { exclude })` → the first pending row whose action is remove/restore and whose `key(name)` matches (pure).

## Tests
- `test/unit/services/warehouseRemovalRegistry.test.js` (new; there is no `approvalRegistry.test.js` — registry cases live in `approvalGate.test.js`, e.g. l.420): `twinKeyOf({action:'remove_warehouse', name:' CHINOS '}) === 'wh:chinos'`; same for restore; `describe({action:'remove_warehouse', name:'Chinos', reason:'Added by mistake'})` = `➖ Remove warehouse · Chinos · Added by mistake`.
- Gate: `approvalGate.raise` twice for `remove_warehouse 'Chinos'` by two admins → second `{ ok:false, refused:'twin' }`.
- `openFor`: finds a restore for `chinos` when asked about `Chinos`; ignores the excluded id; ignores other actions.

---

# 10. AuditLog

## Facts
- `auditLogRepository.append(eventType, payload, user)` l.22–34 (one row: ISO time, event, JSON payload, user); `appendMany`, `appendOp` (for `atomicWrite`) exist. Precedents: `approval_queued` (warehouseFlow l.321), `remove_customer`/`restore_customer` (executor l.1592), `approval_first_signoff` (approvalEvents), the shared tail's `approval_approved`.

## Lines to write
| When | Event | Payload | User |
|---|---|---|---|
| door Submit (P3; `approvalGate.raise` default audit or the flow's own) | `approval_queued` | `{ requestId, action, name, reasonCode }` | asker |
| executor, mark written | `warehouse_removed` | `{ requestId, name, key, reason, reasonCode, requestedBy, approvedBy, facts }` | approver |
| executor, mark taken off | `warehouse_restored` | `{ requestId, name, key, requestedBy, approvedBy }` | approver |
| shared tail (exists) | `approval_approved` | as today | approver |
| arrival refusal | none (the request stays waiting; usageTracker already logs `exec_error` with the message, `executeApprovedAction` l.913–920) | — | — |
| S5 goods back to a removed store (P5) | `warehouse_removed_goods_back` | `{ name, requestId, action }` | approver |
Already-removed / already-restored runs write no audit line of their own.

---

# Tests — summary of new / changed files
New:
- `test/unit/risk/evaluate.test.js` (extend) — §1, §8.
- `test/unit/repositories/settingsFresh.test.js` — §2.
- `test/unit/services/warehouseRegistry.test.js` — §3.
- `test/unit/services/settingsListWrites.test.js` — §5 (S0; each case fails before).
- `test/unit/services/warehouseRemovalApply.test.js` — §6, §7.
- `test/unit/services/warehouseRemovalRegistry.test.js` — §9.
- `test/characterization/addWarehouseTwoAdmins.test.js` — §8.
Changed:
- `test/unit/repositories/settingsBlankCells.test.js` — `WAREHOUSES_REMOVED: 'text'`.
- `scripts/smoke.js` S16.6 / S16.9 stubs — add `getAllStrict` / `getAllFresh` (S0).

# Risks and open questions
1. **Refusal wording is the generic one.** Every executor refusal reaches the admin as `⚠️ Approved but execution failed: Nothing was changed: …` and the requester as "approved but could not be completed" (`approvalEvents.js` l.2852–2854, not changeable). An alternative that needs no approvalEvents change: return `code: 'APPROVAL_NOT_RECORDED'` from the new branches — that path shows `⚠️ <message>` alone, restores the card's buttons and does not ping the requester (l.2844–2850). It is semantically "nothing was approved" — true here — but reuses a PAY-4 code. Recommend: keep the plain refusal (precedent EDB-3/BKP-3); list the option to the owner.
2. **Race remove ↔ arrival.** Closed for receive/bulk receive/bale edits by taking `bulk_receive_goods` inside the remove executor and reading the waiting list INSIDE it (a receive in flight is still `pending` and blocks; one finished has its rows on the sheet). Not closed for `add_user` / `add_contact` / catalogue requests raised AFTER the remove's pending read and approved in the same seconds: they can assign a store being removed. Data Health C16 checks stock only. Acceptable; say so.
3. **`rename_warehouse`** — spec §6 decision 4 recommends making the dormant executor refuse outright; §7 (binding) only refuses it when it names a removed store. Plan follows §7 (+ S0 strict read first). Owner's "Go with all your recommendations" may cover §6.4 — builder to confirm with the parent before refusing all renames.
4. **`set_unit_display`** has the same list-rewrite fault (default `Kano office` written on a failed read). Included in S0 as recommended; drop it if S0 is read as the three named executors only.
5. **Out of scope, found:** `schemaMapper.js:728–731` can overwrite a live `BANK_LIST` with the five defaults at boot when the first Settings read fails and `set()`'s read succeeds; controller typed `add_bank`/`remove_bank` (l.5112–5137) same lenient pattern (probably unreachable behind ALWAYS). Suggest a separate task.
6. `readFresh` coerces numeric-looking values: `parseCell` must `String()` the cell (a store named `2001` would otherwise be a Number and `.split` throws).
7. The pair check counts only Railway `ADMIN_IDS`; a Users-sheet admin may be shown the card and tap (DUAL gate counts sheet admins) and will be refused by the executor with "needs a second admin from … ADMIN_IDS". Doors and cards should say who can approve (P3).
8. A warehouse name already holding `,` `;` or a line break (only possible by hand in Inventory) can never be removed by the bot — refused with the rename hint. None known; the live sheet was not read.
9. After S1 an employee-raised `add_warehouse` already waiting at deploy needs a second admin; `adminCount` counts sheet admins, so with only one admin total it degrades to 1 (unchanged house rule).
