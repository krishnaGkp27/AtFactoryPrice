# C1 — Safety critique of the WH-R1 plans (P1–P5)

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot`. Every "evidence" line was opened there.
No plan edits `src/events/approvalEvents.js` (checked: every mention is read-only or a call). Nothing found that
deletes or rewrites an Inventory, Transactions, ledger, customer, user or catalogue row, `WAREHOUSE_LIST` (other
than the existing `add_warehouse` write S0 hardens) or Locations. The findings below are about the seams between
the plans, where a literal build would go wrong.

---

## M1 · major — three incompatible `judge` contracts; a literal build can disarm the executor's guard

**Where:** P1 §7 `applyApproved` (`judge({ name, excludeRequestId: requestId, pending: fresh })`, then
`verdict.ok` / `verdict.message` / `verdict.blocks`); P2 Design (`judge(name, { exceptRequestId })` →
`{ ok, blockers, notes, facts }`); P3 D1 (`judge({ name, key, excludeRequestId })` → `{ ok, blocked, lines, codes, facts }`
or `{ ok:false, what }`).

**Evidence:** P2's `judge` starts `const k = registry.key(name)`. Passing P1's object makes the key
`"[object object]"`: no row, no transfer, no request matches, so the verdict has no blockers. P1 then reads
`verdict.blocks.length` (undefined in P2's shape → TypeError) or, if the builder "fixes" that to `blockers`, writes the
mark on a store that holds stock. In the other direction, P3 treats `ok:false` as "a sheet could not be read" while in
P2 `ok:false` also means "blocked", so a store with 102B on the shelf would be shown "Could not read the … sheet". P1's
`refuse(verdict.message)` reads a field neither P2 nor P3 returns (`Approved but execution failed: undefined`).

**Fix:** freeze ONE contract in S2 before any caller is written:
`judge(name, { exceptRequestId }) → { unreadable: false, blocked, blockers:[{code,line}], notes, facts, message }`
or `{ unreadable: true, failed:[sheet…], message }`. `message` is the one-line refusal the executor returns. The door
and the executor both call that. Add the executor test P1 lists as #4 (a live row added after Send → refused, mark not
written) and one where the name passed is the request's own `aj.name`, so a wrong argument shape fails the suite.

## M2 · major — `removedSet()` has no agreed default mode; one choice blocks daily work, the other fails open

**Where:** P1 §3 (`removedSet(opts)` lenient unless `{strict}`/`{fresh}`); P5 header ("`removedSet()` = strict async
read … THROWS") and its C16 `readRemovedMark()` / `tellGoodsBack` call it bare expecting a throw; P4a calls it bare in
`createTransferRequest`, `dispatchInner`, `approveDispatch`, the controller's Supply Request chips, Sell Bale, Sell Bundles
and every picker, expecting lenient.

**Evidence:** `settingsRepository.getAll()` answers `{ ...DEFAULTS }` on a failed read (settingsRepository.js:405-418)
and `getAllStrict()` throws (:377-381). If the registry is strict by default, a Settings outage makes
`createTransferRequest` throw — which `transferFlow.submit` turns into "may not have been sent / Try again" (P4a Facts,
TRF-25 rule e) — and makes `dispatchInner` and the Supply Request store screen throw: unrelated daily work stops. If it
is lenient by default, C16 and the goods-back notice read an empty set on a failed read and say nothing (fail open,
the opposite of what P5 designs).

**Fix:** no default. Export two names, `removedSetLenient()` (screens, transfer create, dispatch backstop, source marks)
and `removedSetStrict()` (guard, executors, arrival hook, Add Warehouse dedup, Manage Users save, web pin, C16, notice),
or make `removedSet` throw on a missing `{ mode }`. List each call site's mode in S2's JSDoc and test both on an
unreadable Settings sheet.

## M3 · major — the transfer-creation race is closed only if the remove executor holds `transfer-create`, and P1 does not

**Where:** P1 §7 (`mutex.runExclusive('bulk_receive_goods', …)` only); P4a Design "Transfer creation gate" point 5 and
Risk 1 ("P2 should run the remove executor's open-work scan + mark write inside `transfer-create`").

**Evidence:** `createTransferRequest` runs inside `mutex.runExclusive('transfer-create', …)` (transferService.js:217)
and does not take `bulk_receive_goods`. A transfer raised after the guard's ApprovalQueue read and before
`markRemoved` is neither seen by the guard nor refused at creation; its dispatch backstop is lenient. `asyncMutex` is
not re-entrant and has no timeout (utils/asyncMutex.js:36-50), so a wrong lock order hangs both keys until a restart.
Existing orders: dispatch = request → `bulk_receive_goods` → `dispatch-wh:*` (:1185-1186, :923); `writeCustomerDecision` /
`settleCustomerDecision` = `transfer-create` → a transfer's request id (:734-780).

**Fix:** remove executor order: request id (outer, existing) → `transfer-create` → `bulk_receive_goods` →
`settings:WAREHOUSES_REMOVED` → `settings:set`. No holder of `bulk_receive_goods` takes `transfer-create` (grep: the only
takers are lines 217, 734, 764 of transferService), so this order cannot cycle; state it in the module header and add a
concurrency test (remove approval + `createTransferRequest` to the same store started together → exactly one succeeds,
and both promises settle).

## M4 · major — `arrivalProblem` has three return types, two action tables, and one variant reads Settings for every approval

**Where:** P1 §7 (returns `{ message }` | null; table: receive_goods, bulk_receive_goods, add, add_stock, add_user,
add_contact, catalog_entry, catalog_return, add_warehouse, rename_warehouse); P4a Edit 15 (`if (arrival) return { ok:false,
message: arrival }` — expects a string; table adds `set_unit_display`, omits the people/catalogue rows); P4b §
"arrivalProblem" (`arrivalProblem(aj, { removed })` → `''` or text, with "`removed` = strict set read once by the
executor").

**Evidence:** with P1's object and P4a's call site the admin reads `[object Object]`. P4b's form makes the executor read
Settings strictly before EVERY action, so a Settings outage refuses every sale, payment and return approval — the brief's
"must make no sheet read for an action that cannot land goods" and "a Sheets outage must not block returns".

**Fix:** one table in S2, the union: `receive_goods`, `bulk_receive_goods` (`aj.warehouse` only — `runBulkReceive` writes
`warehouse: aj.warehouse` for every row, inventoryService.js:736), `set_unit_display`, `add_user` (`warehouses[]`),
`add_contact` (`stores[]`, only when the request creates a customer), `catalog_entry`, `catalog_return`
(`returnWarehouse`), `add_warehouse` (`name`), `rename_warehouse` (`oldName`, `newName`). Signature `arrivalProblem(aj)`
→ `null | { message }`; the strict read happens only after a non-empty store name was found. Unit test: for `sell_than`,
`sale_bundle`, `return_thans`, `request_payment` the fake records NO Settings read and nothing is refused with Settings
throwing.

---

## m1 · minor — the guard's reads run in parallel, so a request approved between them is seen by neither

**Where:** P2 Design (`readAll` with `Promise.allSettled`, 8 reads at once).

**Evidence:** an approval writes its data first and marks the row `approved` last (shared tail, inventoryService.js
`updateStatus` after the branch). If the Users / Customers / CatalogStock read lands before an `add_user` /
`add_contact` / `catalog_entry` / return writes, and the ApprovalQueue read lands after its status write, the guard sees
no row and no waiting request. `bulk_receive_goods`-locked writers are safe only because P1 reads inside that lock.

**Fix:** read ApprovalQueue FIRST, then the other seven (in parallel among themselves). A request still pending blocks;
one already marked approved has its data written before the later reads.

## m2 · minor — "only store" counts stores that are already removed

**Where:** P2 Design §4 (`keys = new Set(rowsOfId.flatMap(u => u.warehouses).map(K))`, `keys.size === 1` blocks); P4b
§4 states the opposite requirement ("only store must count the person's stores that are NOT already removed").

**Evidence:** a person holding `[A (removed), B]` has `keys.size === 2`; removing B is "disclosed", and the person is
left with no live store, against the owner's point (2).

**Fix:** drop keys in the strict removed set before the count (`keys` minus `removed`); test `[A removed, B]` → removing
B blocks.

## m3 · minor — after a failed status write, the re-run is "already removed" and nobody is told

**Where:** P1 §7 `done({ already })` (`afterClosed: already ? null : …`) with `afterApplyHint`.

**Evidence:** run 1 writes the mark, the status write fails, the admin is told to tap again; run 2 finds the mark and
returns `already`, so the close happens with no admin notice (and the "was already removed" note to an admin who
removed it).

**Fix:** decide "already" by the request's own record (AuditLog `warehouse_removed` with this `requestId`, written with
the mark), not by the mark alone; the closing run tells the admins whenever this request's mark was written.

## m4 · minor — FIX-SETLIST misses two list rewrites and the lost-update between two approvals

**Where:** P1 §5 (S0 limited to executors; `schemaMapper` called "out of scope").

**Evidence:** `schemaMapper.js:728-731`: `const all = await settingsRepo.getAll(); if (!all.BANK_LIST) await
settingsRepo.set('BANK_LIST', 'GTBank,Zenith,FirstBank,Access,UBA')` — `BANK_LIST` is not in DEFAULTS, so a failed boot
read overwrites the live bank list (PAY-6 / BANK-4 chips) when `set()`'s own read then succeeds. Every list write is
read → modify → `set()` with no shared lock (`set` locks only its own write, :420-449): two `add_warehouse` (or
`add_bank`) approvals of different names at once lose one name. The controller's typed `add_bank` / `remove_bank`
(telegramController.js:5112-5137) have the lenient pattern too (reachable only with `AI_TEXT_PARSER=1`).

**Fix:** in S0 — `getAllStrict` in `schemaMapper`'s seed (a throw logs and skips); one helper
`withSettingsList(key, fn)` = `runExclusive('settings:list:'+key, read fresh → fn → set)` used by add_bank, remove_bank,
add_warehouse, the rename mirror and `setWarehouseMode`. Leave the typed controller cases as a noted follow-up (no
controller edit in S0).

## m5 · minor — goods received into a removed destination raise no notice

**Where:** P5 Edit 16 wires `tellGoodsBack` only in `abortInner` for `kind === 'rejected'`; P4a Site 3 says the receipt
is not refused and "P5's notice covers" it.

**Evidence:** `confirmReceiptInner` / `confirmReportedReceipt` (transferService.js:1517, :1799) are not wired; a transfer
that reached a removed store (hand edit, or the lenient fail-open of M2/M3) lands silently until the night's C16. Other
abort kinds that send rows home (a revert after dispatch) are not wired either.

**Fix:** call `tellGoodsBack({ requestId, action: 'transfer_stock', stores: [aj.to] })` after a receipt that flipped
rows, and in `abortInner` for every kind that moved rows home (`wentHome > 0`), not only `rejected`.

## m6 · minor — a remove/restore pair for one name can both be raised; both then refuse for ever

**Where:** P3 D6 `onSend` / restore send (`openRequestFor` read, then `approvalGate.raise`, no lock); the gate's twin is
per action (`findOpenTwin` filters on the same action, approvalGate.js:186-198).

**Evidence:** two admins sending remove and restore of `Chinos` in the same second both read "no open request". At
approval, remove's guard sees the restore as a waiting request naming it, restore's `other` check sees the remove:
both refuse until someone rejects one.

**Fix:** wrap the door's last check + raise in `mutex.runExclusive('whr-name:'+key, …)`.

## m7 · minor — a name the mark cannot hold is refused only after the second admin approves

**Where:** P1 §3 `nameProblem` is called only inside `markRemoved`; P3's door never calls it.

**Evidence:** a hand-written Inventory name with `,` `;` or a line break, and (see below) a numeric-looking name, reach
the send card, are approved, and fail at the write.

**Fix:** call `warehouseRegistry.nameProblem(name)` on the check card; draw the problem as a 🔒 line, no reason chips.
Extend `nameProblem`: refuse a name that `readFresh` would turn into a different number (`!isNaN(Number(n)) &&
String(Number(n)) !== n.trim()`, e.g. `007`, `1e3`), since a single-entry cell holding it reads back as a Number
(settingsRepository.js:400) and can never match its key.

## m8 · minor — the twin key trusts the stored `aj.key`

**Where:** P3 E5 (`twin.key: aj.key ? 'wh:'+aj.key : null`) and D1 `openRequestFor` (`actionJSON.key === key`); P1 §9
computes `key(aj.name)`.

**Fix:** compute from `aj.name` everywhere (twin, `openRequestFor`, guard); the executor's `aj.key !== key(name)` refusal
(P1 §7) stays as a tamper check.

## m9 · minor — conflicting Settings class for the new key

**Where:** P1 §2 (`WAREHOUSES_REMOVED: 'text'`) vs P5 §5 table (`'blank'`).

**Evidence:** P1 cites the test pinning the `blank` class to exactly four keys
(`settingsBlankCells.test.js` ~:306); `'blank'` fails it.

**Fix:** `'text'`.

## m10 · minor — the audit picker hides goods that came back to a removed store

**Where:** P4a Edit 31 and Risk 4.

**Evidence:** after a return to a removed store the goods are live there, the source pickers show it marked, but the
🔍 audit picker and the typed `AUDIT` header refuse it; the stock cannot be counted until a restore.

**Fix:** treat the audit as a source-side screen: list a removed store only when it holds live rows, marked
`· removed`; or ask the owner. Do not refuse the typed header for such a store.

## m11 · minor — `evaluate.js` edits beyond the allowed list

**Where:** P1 §1 (`formatAction` entries, one extra comment line in the ALWAYS block), P3 E6.

**Evidence:** the constraint allows only the two codes and `add_warehouse` joining `DUAL_ADMIN_ACTIONS`. Without the
labels `formatAction` falls back to `action.replace(/_/g,' ')` (evaluate.js:379): "All remove warehouse operations
require 2nd admin approval."

**Fix:** drop the `formatAction` entries and the comment line, or get the parent's explicit yes; comments beside the new
list entries are fine.

---

## n1 · note — `rename_warehouse` stays an Inventory-wide rewrite path

`rename_warehouse` rewrites the warehouse cell of every Inventory row, sold ones included (inventoryService.js:2090-2113).
The plans refuse it only when it names a removed store (P1 §7 ARRIVAL, P2 scan) and move the Settings read first (S0).
The spec's §6 decision 4 recommends refusing it outright. The owner's "Go with all your recommendations" was given on
"the layout and its four points" (§3), and those four points do not include it. Ask the parent. The safest form is one
line at the top of the branch: `return { ok:false, message:'Nothing was changed: renaming a warehouse is retired. Reject this request.' }`.

## n2 · note — fail-open windows that are accepted

With the lenient reads at transfer creation and dispatch, a single Settings outage can let a transfer reach a removed
store. Nothing is lost: the store shows `· removed` on source pickers, and C16 reports it. A hand edit of
`WAREHOUSES_REMOVED` bypasses both admins and the guard (spec §7). Tell the owner to protect the cell, as P5's docs
already do.

## n3 · note — approval edge cases that are house rules, not bugs

- A sheet-role admin's `add_warehouse` counts as an admin's own request, so after S1 it needs one other admin.
- With only one admin, that admin approves their own `add_warehouse` (the H1 guard). Remove and restore are safe from
  this: the `ADMIN_IDS` pair check refuses (P1 §6), and the door says so up front.
- A forged ApprovalQueue asker cell is the BKP-3 limit already accepted.
- An employee's `add_warehouse` that is already waiting when S1 deploys takes two signatures from then on. Say so in
  the S1 commit message.

## n4 · note — the key does not merge punctuation variants

`Kano-office` and `Kano office` have different keys, so they count as two stores. Removing one leaves the other offered
everywhere, and stock filed under the other spelling does not block the removal. P2/P3's `✏️ Also written as` line
covers case and spacing variants only. Mention it in the docs.
