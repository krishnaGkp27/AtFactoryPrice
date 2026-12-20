# P4a — the stock doors (where goods ARRIVE; where stock is chosen FROM)

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (HEAD `c37a930f`). Every line below was read in this checkout. "L" = line.

## Facts

### Shared
- `settingsRepository.getAll()` L405–417: 30 s cache; a failed read logs and answers `{ ...DEFAULTS }` (so `WAREHOUSES_REMOVED` reads blank = nothing removed = the name SHOWS: lenient is safe for screens). `getAllStrict()` L377–381: same 30 s cache, throws on a failed read.
- `bulkRowValidator.validate` L80–81 lower-cases `opts.allowedWarehouses`; L134–138 an unknown name gives `Warehouse "X" is not registered. Allowed: …` (no "removed" wording).
- Executor head `inventoryService.executeApprovedActionInner` L938–948: `const pending = await approvalQueueRepository.getAllPending(); … const frozen = require('./baleSwitch').freezeProblem({ pending, requestId, aj }); if (frozen) return { ok: false, message: frozen.message };` — the place for `arrivalProblem` (right after it, before L995 `if (aj.action === 'sell_than')`).
- No executor branch exists for `add` / `add_stock` (grep: only `evaluate.js` lists them, and the 🛂 `intake` category L87 of `approvalsInboxFlow`). They land nothing.
- `transfer_stock` has NO branch in `executeApprovedActionInner`; its life is `transferService` only. Legacy `transfer_than|transfer_package|transfer_batch` L2114 already refuse.

### Site 1 — `src/flows/addStockFlow.js` (Strict door, admin only)
- List: `_listAllowedWarehouses()` L591–601 = `inventoryRepository.getWarehouses()` ∪ Settings `WAREHOUSE_LIST` via `getAll()`; `catch → []`.
- Picker `_renderWarehousePicker` L632–672: chips `addstock:whi:<i>` (index into `session.warehouses`), plus `[{ text: '➕ New warehouse', callback_data: 'addstock:wh:NEW' }]` L657.
- Taps (`handleCallback` L95): `addstock:wh:NEW` L143 → typed step; `addstock:whi:` L155–165 (`session.warehouses[idx]`); legacy name tap `addstock:wh:` L168–173 (`const warehouse = data.slice('addstock:wh:'.length);` — any name, no check); `addstock:retry` L131–140 (`session?.warehouse`).
- Typed new name `handleTextMessage` L555–570: `const name = (text || '').trim().replace(/\s+/g, ' ');` → `await _openFileStep(bot, chatId, userId, name);` — no add_warehouse approval, no check.
- ALL four paths and `reopenFileStep` L189–197 (called by `bulkReceiveFlow` `br:retry` L733) end in `_openFileStep(bot, chatId, userId, warehouse)` L205.
- File: `handleDocument` L215; validator allow-list L396–399: `const allowed = Array.from(new Set([...allowedWarehouses, session.warehouse]));` — the picked name is ADDED back, so filtering the list alone never blocks this door.
- The session is then turned into `bulk_receive_flow` (L489–514, `warehouse: session.warehouse`, `_strict`) and submitted by `bulkReceiveFlow` `br:submit`.
- Lenient mode = `bulkReceiveFlow` (file's own Warehouse column; L244–247).

### Site 1b — `bulk_receive_goods` request + executor
- Request built in `bulkReceiveFlow.submit` L478; destination `aj.warehouse = session.summary.warehouses[0] || ''` L539. Staged rows (`stagedRows.stage`, L519–533) carry NO warehouse; the request decides (`runBulkReceive` writes `warehouse: aj.warehouse` L736).
- `photoReceiveFlow` raises the same action, `warehouse: verdict.summary.warehouses[0] || ''` L925.
- Executor branch L1803–1812 `mutex.runExclusive('bulk_receive_goods', () => runBulkReceive(...))`; `runBulkReceive` L491.

### Site 2 — receive doors
- `bulkReceiveFlow.listAllowedWarehouses` L626–636 (same union, `catch → []`); used L244. Single-warehouse check L261. `_internals.listAllowedWarehouses` exported L858.
- `photoReceiveFlow.listAllowedWarehouses` L1007–1017; used L870. Single-store default L888: `warehouse: r._warehouse || (allowed && allowed.length === 1 ? allowed[0] : ''),` — `_warehouse` is set NOWHERE in `src` (grep), so the default decides. Today with ≥2 names every OCR row has `''` → validator "Warehouse is required". **Filtering this list would turn "two names, one removed" into a silent auto-attach to the other store.**
- `goodsReceiptFlow.listAllWarehouses` L123–130 (no try/catch); picker `showWarehouseStep` L132–147, chips carry the RAW name `gr:wh:${warehouses[i]}` L136–137; tap L632–637 `session.warehouse = data.slice('gr:wh:'.length);` (no check; the callback was already answered at L591). Submit L423; `aj = { action: 'receive_goods', warehouse: session.warehouse, … }` L450–452. Executor L1797 → `runSingleReceive` L398 (`warehouse: aj.warehouse` L418/436).
- receive family destination fields: `receive_goods.warehouse`, `bulk_receive_goods.warehouse` (both doors). Nothing else in the family.

### Site 3 — transfers
- Destination list `transferFlow.showDest` L838–888: `const inv = await availableInventory(); const users = await usersRepository.getAll(); … for (const u of users) for (const w of (u.warehouses || [])) if (w) set.add(w); const dests = [...set].sort().filter((w) => w !== session.from);` — every Users row, any status. Three renders (pSteps L862, cartOrigin L883, else L886).
- Tap `trf:dest:` L7039–7043: `const w = pick(session._dests, …); if (w) { session.to = w; … await resolvePeople(...) }`.
- Typed line `startFromText` L6512; destination hint L6587–6597: `const set = new Set(bales.filter((b) => b.avail > 0).map((b) => b.warehouse)…); … users … const cands = [...set].filter((w) => w !== source && String(w).toLowerCase().includes(q)); if (cands.length === 1) dest = cands[0];` → `to: dest || undefined` L6601; `trf:pl:go` L6928–6932 goes straight to `resolvePeople` when `session.to` is set.
- Supply Request cart door (`startWithPrefill` region L6060–6085, `startCartBt` L6150–6185): sets `from` + lines, then `showDest` — no destination of its own.
- `snapSaleFlow.showTransferDest` L453–472: `inventoryRepository.getAll()` (ALL rows, no status filter) ∪ Users I; source not excluded; tap `tdst:` L755–761 index into `session._dests`; raise L560 `transferService.createTransferRequest({ from: g.from, to, … })`, handles only `made.duplicate` L564, then `transferService.dispatch` at once L572.
- THE one creation function: `transferService.createTransferRequest` L203 (callers: `transferFlow.submit` L1076, `snapSaleFlow` L560 — grep, nothing else). Structured early returns exist: `{ expectedInvalid }` L258, `{ duplicate, … }` L272, `{ existing … }` L226/237; L310 `if (made.duplicate || made.existing || made.expectedInvalid) return made;`. Precedent for a lenient Settings read inside it: `expectedMaxDays()` L349–355 (`getAll()`, catch → 60).
- `transferFlow.submit` L1065: handles `created.duplicate` L1092, `created.expectedInvalid` L1099; any throw → the "may not have been sent / Try again" path (TRF-25 rule e), so a refusal must be a RETURN value, never a throw.
- Dispatch: `dispatch` L883 / `submitForAdminReview` L895 → `dispatchInner` L952 (stage check L955–957); `approveDispatch` L904 (stage check L909–911). Receipt `confirmReceiptInner` L1520 (rows already carry `aj.to`, written at dispatch). Reject `abortInner` L1872 sends rows home to `aj.from` (`stockEngine.transition(…, AVAILABLE, aj.from, …)` ~L1918) and returns `{ ok: true, aj, kind, mismatch, returned: state.remaining, kept }`.
- Source picker `showSource` L336–350: `availableInventory()`; chips `📦 ${w}` → `trf:wh:<i>`.

### Site 4 — settings doors
- `unitDisplayFlow.renderWarehousePicker` L67–92: `inventoryRepository.getWarehouses()` (every row, sold included); chips `udf:wh:<i>` (`session._whs`), tap L214–216. Raises `set_unit_display {warehouse, mode, mode_before}` L130; executor L1470–1475 writes `THAN_VISIBILITY_WAREHOUSES`.
- `warehouseAuditFlow.auditWarehouses` L107–122 = getWarehouses ∪ `WAREHOUSE_LIST` ∪ `onboardingStock.stores()` (code constant: `CASHMERE STR`, `CHINOS STR`, `IDUMOTA`, `MAIN OFFICE`), case-insensitive dedupe. Used by the picker `renderLocationPicker` L361 (chips `wai:loc:<i>`, then `wai:wh:<i>` L966) and the typed batch `handleBatchText` L833–834 → `parseAuditBatch(msg.text, warehouses)`; parser L48–51: unknown name → `Unknown warehouse "X". Keep the first line exactly as it was in the count sheet.`
- `onboardingStock.stores()` is read ONLY by `auditWarehouses` L119 (grep).
- `BRANCH_WAREHOUSES.<branch>`: read ONLY by `branchService.getBranchWarehouses` L48–55, called ONLY by `userAddFlow.resolveWarehouseChoices` L488–497 (store ASSIGNMENT — the P4 people planner's site; noted here for completeness).

### Site 5 — source pickers (keep + mark)
- Supply Request: `getSupplyWarehouses` controller L6228–6245 (available rows, scope, container, category). Chip label L6401: ``return [{ text: `🏭 ${w} · ${unitDisplayService.formatCounts({ ...c, empty: '0B' })}`, callback_data: `srf_wh:${w}` }];`` Drawn by `proceedAfterContainer` L6363; one-store skip L6370–6377 (no chip drawn).
- Transfer source: `showSource` L346: ``chunk(whs.map((w, i) => ({ text: `📦 ${w}`, callback_data: `trf:wh:${i}` })), 2)``.
- Sell Bale `showWarehouses` L273–297: L291–292 ``{ text: `🏭 ${warehouses[i]}`, callback_data: `sb:wh:${i}` }``.
- Sell Bundles `renderWarehousePicker` L646; one-store skip L656–663; chip L668 ``warehouses.map((w) => ([{ text: `🏬 ${w}`, callback_data: `bs:wh:${w}` }]))``; typed-line hint chips L306 ``{ text: `🏭 ${w}`, callback_data: `bs:wh:${w}` }``.

### Site 6 — goods put BACK (never refused)
All go through `stockEngine` → `inventoryRepository.markThanAvailable` (returns `{ ...than, status: 'available', … }`, so `.warehouse` is the store the goods landed in, L1049–1052) / `markPackageAvailable` (array of the same, L1096–1099) / `markRowsAvailable` (restart) / `transitionBales` (reject).
| Action | Executor line | What holds the landed rows | Their store |
|---|---|---|---|
| `return_than` | L1069–1094 | `result` (stockEngine.returnThan, L1077) | `result.warehouse` (= `aj.warehouse`) |
| `return_package` | L1095–1116 | `results[]` (L1101) | `results[i].warehouse` |
| `return_thans` | L1117–1295 | `results[]` (L1197, push L1208) | `results[i].warehouse` (= `aj.warehouse`) |
| `return_bundle` | L1296–1440 | `flipped[]` = `{ it, r }` (L1343) | `f.r.warehouse` (one per buyer group; items may span stores) |
| `revert_sale_bundle` | L1441–1463 → `revertSaleBundle` L3034–3267 | `returnedThans[]` internal (L3242) — **NOT returned** (return value L3267 is `{ ok, revertedThans: <count>, skipped? }`) | `t.warehouse` of each |
| QTA-2 restart (inside `sale_bundle`) | L2159–2232 | `undone.restored[]` (stockEngine.restartSaleRows L2222) | `.warehouse`; then the same request SELLS them again, so net nothing stays unless the re-sale skips items |
| transfer reject / cancel after dispatch | `transferService.abortInner` L1872 | return `{ returned: state.remaining }` (numbers/units, not rows) | `aj.from` (always one store) |
| transfer receipt | `confirmReceiptInner` L1520 / `confirmReportedReceipt` L1798 | `aj` | `aj.to` (can only be removed by a hand edit of the cell — see Design) |
| direct `inventoryService.returnThan` / `returnPackage` (non-approval) | L~280–320 | `result` / `results` | `.warehouse`; no caller found by grep (`inventoryService.returnPackage(` / `.returnThan(`) |

### Site 7 — other destination doors found by grep
- Edit Bale "add a than" appends rows at the bale's OWN store (`baleEditService` L237/L556 `warehouse: tpl.warehouse`): a correction of a bale already there, not a choice of store.
- `switch_bales`: swaps numbers inside one store (rule 3); no destination.
- `pinned_warehouse` (PendingUsers col O; `linkedAccessService` L35, `myProductsService` L135–140, `apiController` L890/905): the web pin endpoint — a store ASSIGNMENT (P4 people/web planner).
- Catalogue places, Manage Users ticks, Add Employee, Add Contact store: other planners.
- No other keyboard built from a warehouse list carries a destination (grep of `callback_data` with `${w|wh|warehouse|name|place}` and `_dests|_whs|_warehouses`). Not found: any typed "receive into X" line.

## Design

### What this area needs from `services/warehouseRegistry.js` (S2 builds it; P2 owns it)
```js
key(name) -> string                         // §7 Names
async removedSet({ strict = false } = {}) -> Set<key>   // lenient: getAll(); strict: getAllStrict() (throws)
isRemoved(name, set) -> boolean             // set.has(key(name))
async pickable(names, { set } = {}) -> string[]   // names minus removed, order kept, LENIENT when no set
mark(name, set) -> ' · removed' | ''        // the source-picker suffix
removedNameIn(names, set) -> string|null    // first name in `names` whose key is removed (as written)
arrivedText(name) -> string                 // the door's refusal, below
```
Door refusal (one sentence set, used by every door):
- `ARRIVE_REFUSED(name)` = `🔒 ${name} was removed. Goods cannot be received there.\nTo use it again: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.`
- Transfer at Send: `⚠️ Nothing was sent: ${to} was removed. Pick another warehouse.`
- Picker tap overtaken by a removal (toast, `show_alert`): `🔒 ${name} was removed. Pick another warehouse.`
Names in Markdown cards go through the flow's existing escaper (`mdEscape` / `safe`).

### `warehouseRemoval.arrivalProblem(aj)` — the stock rows of its table
Called once, in `executeApprovedActionInner` right after `freezeProblem` (L948). Returns `null` at once (no read) for an action not in the table. For an action in the table: STRICT read (`removedSet({ strict: true })`); a throw → refuse with the unreadable line; nothing written.
| Action | Field(s) naming the destination | Refusal |
|---|---|---|
| `bulk_receive_goods` (Strict + Lenient + Photo Receive) | `aj.warehouse` | `🔒 <W> was removed, so nothing was received. Restore it first (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse) and approve again, or ❌ Reject this request.` |
| `receive_goods` | `aj.warehouse` | same |
| `set_unit_display` | `aj.warehouse` | `🔒 <W> was removed, so its display unit is not changed. ❌ Reject this request, or restore the warehouse first.` |
| `transfer_stock` | `aj.to` | defensive only (no executor branch; never reached today): same words as receive |
| `return_*`, `revert_sale_bundle`, `sale_bundle` (incl. QTA-2 restart), `edit_bale`, `switch_bales`, every sale | — | **never refused** (§7; a sale/edit takes FROM or corrects in place) |
| `add`, `add_stock` | — | no executor branch: nothing to gate |
Unreadable: `Nothing was done: the list of removed warehouses could not be read just now. Tap ✅ Approve again in a minute.`
(The admin sees these after `approvalEvents`' generic prefix "Approved but execution failed:" — unchangeable here; the request stays pending, so the words still read true.)
Staged container rows of a refused `bulk_receive_goods` stay where they are (file + `staged_uploads`) until approved after a restore, rejected, or swept at 30 days — no change.

### Transfer creation gate (inside `createTransferRequest`) — LENIENT, recommended
Placed inside the `transfer-create` lock, AFTER the `idemKey` block (L222–238, so a retry of a transfer that already landed is still answered `existing`) and BEFORE the customer-decision step (L248):
```js
const removed = await warehouseRegistry.removedSet();          // lenient, 30 s cache
if (warehouseRegistry.isRemoved(to, removed)) return { destinationRemoved: String(to) };
```
L310 becomes `if (made.duplicate || made.existing || made.expectedInvalid || made.destinationRemoved) return made;`.
Why lenient, not strict:
1. Transfers are daily work; a strict read refuses every transfer whenever the Settings read fails with a cold cache. Strict reads elsewhere gate rare admin acts (remove / restore / Add Warehouse dedup / approvals of arrivals).
2. The miss is bounded and loses nothing: a failed read answers DEFAULTS (blank = nothing removed), so at worst an ORDER is raised to a removed store. Nothing moves until dispatch, which checks again (below); if goods still land, P5's notice and Data Health C16 report them, and the store stays sellable from the source pickers (`· removed`).
3. In the same outage the queue write of the transfer itself (a Sheets write) is very likely to fail too.
4. It matches the precedent in the same function (`expectedMaxDays`, lenient), and keeps every existing `transferService` unit test (which stubs repositories and has no Settings sheet) unchanged.
5. The real race (a removal approved while a transfer is being raised) is closed by a LOCK, not by strictness: **P2 should run the remove executor's open-work scan + mark write inside `mutex.runExclusive('transfer-create', …)`** (the lock this check already sits in). Then either the transfer exists when the removal scans (removal refused: "open transfer"), or the mark exists when the transfer checks (transfer refused).

### Dispatch backstop (lenient) — `transferService`
A transfer can point at a removed store only if `WAREHOUSES_REMOVED` was edited by hand (the guard refuses removal while any open transfer names it, and creation refuses it). For that case:
- `dispatchInner` (after the stage check L957) and `approveDispatch` (after the stage check L911):
```js
const gone = await destinationRemoved(aj);   // lenient
if (gone) return { ok: false, message: `🔒 ${gone} was removed. This transfer cannot be dispatched: ❌ Decline it, or restore ${gone} first.` };
```
- Receipt (`confirmReceiptInner`, `reportReceipt`, `confirmReportedReceipt`): **not refused** — the goods are already on the road, their rows already carry `aj.to`; refusing strands them. P5's notice covers "goods arrived at a removed store".
- Reject / abort: never refused (goods go home to `aj.from`).

### Photo Receive single-store default (keep today's behaviour)
The default is computed from the UNFILTERED list; only the allow-list is filtered:
```js
const all = await listAllowedWarehouses();                       // unchanged reader
const removed = await warehouseRegistry.removedSet();            // lenient
const allowed = all.filter((w) => !warehouseRegistry.isRemoved(w, removed));
… warehouse: r._warehouse || (all.length === 1 ? all[0] : ''),
… const gone = warehouseRegistry.removedNameIn(synthetic.rows.map((r) => r.warehouse), removed);
if (gone) { await renderError(bot, chatId, userId, warehouseRegistry.arrivedText(gone)); return; }
```
Never auto-attaches a different store because one was removed.

### Audit (filter the picker, explain the typed header)
`auditWarehouses({ includeRemoved = false } = {})`: builds as today; when `!includeRemoved` returns `await warehouseRegistry.pickable([...seen.values()])` (sorted as now). `handleBatchText` reads `auditWarehouses({ includeRemoved: true })`, parses, then:
```js
if (parsed.ok && warehouseRegistry.isRemoved(parsed.warehouse, await warehouseRegistry.removedSet())) {
  await bot.sendMessage(chatId, `⚠️ ${parsed.warehouse} was removed, so it is not audited. Restore it first (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse).`);
  return true;
}
```
(Filters `onboardingStock.stores()` too, since it is merged inside `auditWarehouses`.)

## Edits

Format: **[step] file · function** — anchor → sketch — why.

1. **[S4] `src/flows/addStockFlow.js` · `_renderWarehousePicker`** — anchor `warehouses = await _listAllowedWarehouses();` (L640) → `warehouses = await warehouseRegistry.pickable(await _listAllowedWarehouses());` — removed store not offered (lenient).
2. **[S4] addStockFlow · new helper** `async function _removedRefusal(warehouse) { const set = await warehouseRegistry.removedSet(); return warehouseRegistry.isRemoved(warehouse, set) ? warehouseRegistry.arrivedText(warehouse) : null; }`.
3. **[S4] addStockFlow · `handleCallback` `addstock:whi:`** — anchor `await bot.answerCallbackQuery(callbackQuery.id, { text: \`→ ${warehouse}\` });` (L161) → before it: `const no = await _removedRefusal(warehouse); if (no) { await bot.answerCallbackQuery(callbackQuery.id, { text: \`🔒 ${warehouse} was removed. Pick another warehouse.\`, show_alert: true }); await _renderWarehousePicker(bot, chatId, userId); return true; }` — a picker drawn before the removal.
4. **[S4] addStockFlow · `addstock:wh:` legacy** — anchor `const warehouse = data.slice('addstock:wh:'.length);` (L169) → same three lines after it — an old name-carrying card.
5. **[S4] addStockFlow · `handleTextMessage` typed new name** — anchor `await bot.sendMessage(chatId, \`🏭 Target warehouse: *${name}* (new)\`` (L568) → before it: `const no = await _removedRefusal(name); if (no) { await bot.sendMessage(chatId, no, { reply_markup: _cancelOnlyKeyboard() }); return true; }` (session stays on the typed step; another name may be typed) — the typed-name bypass, any case/spacing (key()).
6. **[S4] addStockFlow · `_openFileStep`** — anchor `_setSession(userId, { type: SESSION_AWAIT_FILE, warehouse });` (L206) → first line: `const no = await _removedRefusal(warehouse); if (no) { sessionStore.clear(userId); await bot.sendMessage(chatId, no, { reply_markup: { inline_keyboard: [[{ text: '🏠 Menu', callback_data: 'act:__back__' }]] } }); return; }` — backstop for `addstock:retry` and `reopenFileStep` (`br:retry`).
7. **[S4] addStockFlow · `handleDocument`** — anchor `_setSession(userId, { type: SESSION_AWAIT_FILE, warehouse: session.warehouse, promptMessageId: session.promptMessageId });` (L218) → after it the same refusal (`reply_markup` Menu, session cleared) — a file sent into a session opened before the removal.
8. **[S4] `src/flows/bulkReceiveFlow.js` · `listAllowedWarehouses`** — anchor `return Array.from(new Set([...(fromInv || []), ...extra])).sort();` (L632) → `return await warehouseRegistry.pickable(Array.from(new Set([...(fromInv || []), ...extra])).sort());` (`await` so the existing catch still holds) — the "Allowed:" hint never lists a removed store (the strict door has its own copy, edit 1).
9. **[S4] bulkReceiveFlow · `handleDocument`** — anchor `const allowedWarehouses = await listAllowedWarehouses();` (L244) → before it: `const gone = warehouseRegistry.removedNameIn((parseResult.rows || []).map((r) => r.warehouse), await warehouseRegistry.removedSet()); if (gone) { await renderError(bot, chatId, userId, warehouseRegistry.arrivedText(gone)); return true; }` — a clear reason instead of "not registered".
10. **[S4] bulkReceiveFlow · `submit`** — anchor `const mappedBales = session.bales.map((b) => ({` (L486) → before it: `const dest = (session.summary.warehouses || [])[0] || ''; if (dest && warehouseRegistry.isRemoved(dest, await warehouseRegistry.removedSet())) { await render(bot, chatId, userId, warehouseRegistry.arrivedText(dest), [cancelRow()]); return; }` — covers Strict (add stock), Lenient and a preview left open across a removal; nothing staged, nothing raised.
11. **[S4] `src/flows/photoReceiveFlow.js` · submit block** — anchor `const allowed = await listAllowedWarehouses();` (L870) and `warehouse: r._warehouse || (allowed && allowed.length === 1 ? allowed[0] : ''),` (L888) → the "Photo Receive single-store default" sketch above (default from the unfiltered list; allow-list filtered; removed-name refusal before validate) — never a silent auto-attach to another store.
12. **[S4] `src/flows/goodsReceiptFlow.js` · `showWarehouseStep`** — anchor `const warehouses = await listAllWarehouses();` (L133) → `const warehouses = await warehouseRegistry.pickable(await listAllWarehouses());` — not offered.
13. **[S4] goodsReceiptFlow · `gr:wh:` tap** — anchor `session.warehouse = data.slice('gr:wh:'.length);` (L633) → before it: `const w = data.slice('gr:wh:'.length); if (warehouseRegistry.isRemoved(w, await warehouseRegistry.removedSet())) { await render(bot, chatId, userId, \`🔒 ${w} was removed. Pick another warehouse.\`, [cancelRow()]); await showWarehouseStep(bot, chatId, userId); return true; }` (the callback is already answered at L591, so text not toast; simplest: draw the warehouse step with the line on top — `showWarehouseStep(bot, chatId, userId, { note })`, one optional param prepended to `prompt`) — old card / hand-made callback.
14. **[S4] goodsReceiptFlow · `submit`** — anchor `const aj = {\n    action: 'receive_goods',` (L450) → before it: `if (warehouseRegistry.isRemoved(session.warehouse, await warehouseRegistry.removedSet())) { await render(bot, chatId, userId, warehouseRegistry.arrivedText(session.warehouse), [[{ text: '⬅ Change warehouse', callback_data: 'gr:back:warehouse' }], cancelRow()]); return; }` — a wizard opened before the removal, bales already typed (kept; only the warehouse is asked again).
15. **[S2] `src/services/inventoryService.js` · `executeApprovedActionInner`** — anchor `if (frozen) return { ok: false, message: frozen.message };` (L948) → after it: `const arrival = await require('./warehouseRemoval').arrivalProblem(aj); if (arrival) return { ok: false, message: arrival };` — the final strict gate (table above). (Shared with P2/P3; one call site for every arrival action.)
16. **[S4] `src/services/transferService.js` · `createTransferRequest`** — anchor `// TRF-25 (decision 1) — a NEW customer this transfer waits on may have` (L240, first line after the idemKey block) → insert the lenient check returning `{ destinationRemoved: String(to) }`; anchor `if (made.duplicate || made.existing || made.expectedInvalid) return made;` (L310) → add `|| made.destinationRemoved`. Nothing written, no audit, no mirror.
17. **[S4] transferService · `dispatchInner`** — anchor `const aj = row.actionJSON;\n  // TRF-26 — complete bales and loose thans (v2 picks) take their own path.` (L958–959) → between: `const gone = await destinationRemoved(aj); if (gone) return { ok: false, message: … };` + new small helper `async function destinationRemoved(aj) { const set = await warehouseRegistry.removedSet(); return warehouseRegistry.isRemoved(aj && aj.to, set) ? String(aj.to) : ''; }`.
18. **[S4] transferService · `approveDispatch`** — anchor `const pending = aj.pendingDispatch;` (L912) → before it the same two lines.
19. **[S4] `src/flows/transferFlow.js` · `showDest`** — anchor `const dests = [...set].sort().filter((w) => w !== session.from);` (L846) → `const dests = await warehouseRegistry.pickable([...set].sort().filter((w) => w !== session.from));`; signature `showDest(bot, chatId, userId, { note = '' } = {})`, `note` prepended to the three render texts (L866, L883, L886) — not offered; and the Send refusal can redraw this screen.
20. **[S4] transferFlow · `trf:dest:` tap** — anchor `if (w) { session.to = w; sessionStore.set(userId, session); await resolvePeople(bot, chatId, userId); }` (L7042) → before it: `if (w && warehouseRegistry.isRemoved(w, await warehouseRegistry.removedSet())) { await showDest(bot, chatId, userId, { note: \`🔒 ${w} was removed. Pick another warehouse.\n\n\` }); return true; }`.
21. **[S4] transferFlow · `startFromText` hint** — anchor `const cands = [...set].filter((w) => w !== source && String(w).toLowerCase().includes(q));` (L6595) → `const cands = await warehouseRegistry.pickable([...set].filter(...));` — a hint that only matches a removed store preselects nothing; the user picks on the filtered `showDest`.
22. **[S4] transferFlow · `submit`** — anchor `if (created.expectedInvalid) {` (L1099) → before it:
    ```js
    if (created.destinationRemoved) {
      session._submitting = false; delete session.to; delete session.idemKey; sessionStore.set(userId, session);
      await showDest(bot, chatId, userId, { note: `⚠️ Nothing was sent: ${created.destinationRemoved} was removed. Pick another warehouse.\n\n` });
      return;
    }
    ```
    (`idemKey` dropped: the next card is a new send, as `expectedInvalid` does.) Covers the wizard, the typed line and the cart door (all submit here).
23. **[S4] transferFlow · `showSource`** — anchor ``chunk(whs.map((w, i) => ({ text: `📦 ${w}`, callback_data: `trf:wh:${i}` })), 2)`` (L346) → `const removed = await warehouseRegistry.removedSet();` above, label `` `📦 ${w}${warehouseRegistry.mark(w, removed)}` `` — keep + mark; callbacks unchanged.
24. **[S4] `src/flows/snapSaleFlow.js` · `showTransferDest`** — anchor `const dests = [...set].sort();` (L461) → `const dests = await warehouseRegistry.pickable([...set].sort());`.
25. **[S4] snapSaleFlow · `tdst:` tap** — anchor `const w = (session._dests || [])[Number(rest.slice(5))];` (L756) → after `if (!w || !session.batch) return true;`: `if (warehouseRegistry.isRemoved(w, await warehouseRegistry.removedSet())) { await showTransferDest(bot, chatId, userId); return true; }` (the redraw no longer lists it; a one-line note is optional).
26. **[S4] snapSaleFlow · raise loop** — anchor `if (made.duplicate) {` (L564) → before it: `if (made.destinationRemoved) { failed.push({ from: g.from, message: \`${made.destinationRemoved} was removed — nothing was sent\` }); continue; }` — without it `requestId = made.requestId` is undefined and `dispatch(undefined)` fails with "transfer not found".
27. **[S4] `src/controllers/telegramController.js` · `proceedAfterContainer` (L6363, chip label)** — anchor ``return [{ text: `🏭 ${w} · ${unitDisplayService.formatCounts({ ...c, empty: '0B' })}`, callback_data: `srf_wh:${w}` }];`` (L6401) → one line above `const rows = warehouses.map((w) => {` (L6398): `const removedWh = await require('../services/warehouseRegistry').removedSet();`; label `` `🏭 ${w} · ${unitDisplayService.formatCounts({ ...c, empty: '0B' })}${require('../services/warehouseRegistry').mark(w, removedWh)}` `` — keep + mark (controller: one read line + one label; callbacks unchanged). `getSupplyWarehouses` unchanged.
28. **[S4] `src/flows/sellBaleFlow.js` · `showWarehouses`** — anchor ``const row = [{ text: `🏭 ${warehouses[i]}`, callback_data: `sb:wh:${i}` }];`` (L291–292) → `const removed = await warehouseRegistry.removedSet();` before the loop; both labels `` `🏭 ${warehouses[i]}${warehouseRegistry.mark(warehouses[i], removed)}` ``.
29. **[S4] `src/flows/bundleSaleFlow.js` · `renderWarehousePicker`** — anchor ``const rows = warehouses.map((w) => ([{ text: `🏬 ${w}`, callback_data: `bs:wh:${w}` }]));`` (L668) → read the set above; label `` `🏬 ${w}${warehouseRegistry.mark(w, removed)}` ``. Optional, same rule: the typed hint chips L306.
30. **[S4] `src/flows/unitDisplayFlow.js` · `renderWarehousePicker`** — anchor `const warehouses = await inventoryRepository.getWarehouses();` (L70) → `const warehouses = await require('../services/warehouseRegistry').pickable(await inventoryRepository.getWarehouses());` — not offered; the executor refuses an old one (`arrivalProblem`, set_unit_display row).
31. **[S4] `src/flows/warehouseAuditFlow.js` · `auditWarehouses` + `handleBatchText`** — anchor `return [...seen.values()].sort();` (L121) → `return includeRemoved ? [...seen.values()].sort() : warehouseRegistry.pickable([...seen.values()].sort());` with signature `auditWarehouses({ includeRemoved = false } = {})`; anchor `const warehouses = await auditWarehouses();\n  const parsed = parseAuditBatch(msg.text, warehouses);` (L833–834) → `auditWarehouses({ includeRemoved: true })` + the removed-header refusal after `if (!parsed.ok) {…}`. `auditCountParser` unchanged.
32. **[S4] `src/flows/userAddFlow.js` · `resolveWarehouseChoices`** (BRANCH_WAREHOUSES; owned by the people planner — listed so nobody does it twice) — anchor `if (branchWh.length) return { list: branchWh, scoped: true };` (L492) → `branchWh = await warehouseRegistry.pickable(branchWh);` before it (a branch whose only store is removed falls through to the merged list, itself filtered there).

Edit count (this area): 32 entries (31 that this area builds; #15 is a shared one-liner, #32 belongs to the people planner).

## Tests

New (all with the controller harness / fakeSheets, made-up names `Testhouse`, `Shedwell`, `Northyard`; Settings seeded `['WAREHOUSES_REMOVED', 'Shedwell']`):
- `test/characterization/removedStoreArrivals.test.js`
  - Strict Add Stock: picker has no `Shedwell` chip; a `addstock:whi:<i>` drawn before the removal (session list built, then Settings changed + cache cleared) answers `🔒 Shedwell was removed. Pick another warehouse.` with `show_alert` and redraws; legacy `addstock:wh:Shedwell` same; typed new name `shedwell ` (case + trailing space) → `ARRIVE_REFUSED`, session still on the typed step; a file sent into a session opened before the removal → refused, nothing staged.
  - Lenient (`bulkReceiveFlow`): a file whose Warehouse column says `SHEDWELL` → `ARRIVE_REFUSED`, not "not registered"; the "Allowed:" list never names it; a preview opened before the removal → `br:submit` refused, queue unchanged.
  - Photo Receive: register = [`Testhouse`, `Shedwell`] with `Shedwell` removed → OCR rows get `''` (not auto-attached to `Testhouse`); register = [`Shedwell`] removed → `ARRIVE_REFUSED`.
  - Receive Goods: no `🏭 Shedwell` chip; a hand-made `gr:wh:Shedwell` → re-asked; a wizard at confirm when the removal lands → submit refused with `⬅ Change warehouse`, bales kept.
  - Approval: a `bulk_receive_goods` and a `receive_goods` waiting for `Shedwell` → ✅ Approve refuses with the table words, request still `pending`, Inventory unchanged, staged rows still present; with Settings unreadable → the unreadable line.
- `test/characterization/removedStoreTransfers.test.js`
  - `showDest`: `Shedwell` on a Users row column I (and an inactive user) → not offered; `trf:dest:<i>` from a list drawn before → redraw with the note; typed `Transfer 832 to shed` → no preselected destination; cart door → filtered dest list.
  - Send after the removal (session.to set before): `⚠️ Nothing was sent: Shedwell was removed. Pick another warehouse.`, no queue row, no audit `transfer.requested`, no mirror; a retry with the idemKey of a transfer that LANDED before the removal still answers "already sent" (order of checks).
  - Source keeps + marks: `Shedwell` holding 2 available bales shows `📦 Shedwell · removed`; a transfer FROM it is raised normally.
  - Dispatch backstop: a transfer to `Shedwell` whose mark was set by hand → `dispatch` / `submitForAdminReview` / `approveDispatch` refuse with the decline words, no row moved; receipt of an in-transit load to `Shedwell` still goes through (asserted: rows available at `Shedwell`); a reject sends goods home to a removed source without refusal.
  - Snap Sale: dest list has no `Shedwell`; a `createTransferRequest` refusal lands in `failed` with the words, `dispatch` never called.
- `test/characterization/removedStoreSourceMarks.test.js` — Supply Request store chips `🏭 Shedwell · 2B · removed` with `srf_wh:Shedwell` unchanged; Sell Bale `🏭 Shedwell · removed` / `sb:wh:<i>`; Sell Bundles `🏬 Shedwell · removed` / `bs:wh:Shedwell`; with `WAREHOUSES_REMOVED` blank every label byte-for-byte as before; with Settings read failing (lenient) no mark and nothing hidden.
- `test/characterization/removedStoreSettingsDoors.test.js` — Display Units picker omits `Shedwell`; a waiting `set_unit_display` for it → approval refused, `THAN_VISIBILITY_WAREHOUSES` unchanged; audit picker omits `Shedwell` and the onboarding store `CHINOS STR` when `CHINOS STR` is removed; `AUDIT Shedwell` batch → the removed line, no StockTakes row.
- `test/unit/services/transferService.destinationRemoved.test.js` — `createTransferRequest` returns `{ destinationRemoved }` (spelling variants `SHEDWELL`, `Shedwell  `), writes nothing; `dispatchInner`/`approveDispatch` refusal; existing tests run with no Settings (lenient → defaults → unaffected).
- `test/unit/services/warehouseRemoval.arrivalProblem.test.js` (if P2 does not already own it) — each table row; null without a read for every other action; return/revert/restart/sale never refused; strict read failure → the unreadable line.
- `test/unit/scripts/warehouseReadersScan.test.js` (S4 "readers tripwire") — scans `src/**/*.js` for `getWarehouses(`, `listMergedWarehouses(`, `allPlaces(`, `listAllowedWarehouses(`, `listAllWarehouses(`, `auditWarehouses(`, `WAREHOUSE_LIST`, and `u.warehouses` fed into a destination set; each hit must be in a classification map `{file: 'filtered' | 'source-marked' | 'history' | 'shared-reader'}`; a new hit fails with "classify this warehouse reader".

Existing tests that may change:
- None should change their assertions (blank `WAREHOUSES_REMOVED` = identical screens). Watch: tests that pin the exact NUMBER of Settings reads or `settingsRepository.getAll` call order (`unitDisplayFlow.test.js`, `addStockPackingList.test.js`, `snapTransferBatch.test.js`, `transferFlow.test.js`); the extra lenient read is cached (30 s) and answers DEFAULTS without a Settings sheet.
- `bulkReceiveFlow._internals.listAllowedWarehouses` stays async with the same result when nothing is removed.
- `warehouseAuditOnboarding.test.js` / `warehouseAuditChecklist.test.js`: `auditWarehouses()` default arg — no change with blank mark.

## Risks and open questions

1. **Lenient at transfer creation** (recommended, justified above) depends on P2 taking the `transfer-create` lock in the remove executor; without it a removal and a transfer to that store can both succeed in the same second.
2. **Arrival gate reads strictly at approval**; existing unit tests that run `receive_goods` / `bulk_receive_goods` / `set_unit_display` through the executor without a Settings sheet (`unitDisplayService.setMode.test.js`, `receiveDetailAllDesigns.test.js`, `edb3GroundUploadLock.test.js`, `approverColumnIntegration.test.js`, `approvalEvents.staleAck.test.js`) will be refused if `getAllStrict` throws there — `warehouseRegistry` needs a test seam (e.g. `force(set|null)`) pinned in `controllerHarness.installFakeSheets` and by hand in those unit files, OR the strict read must treat a missing Settings sheet in fakes as empty. P2's call; flagged.
3. **Approval words** follow `approvalEvents`' generic "Approved but execution failed:" prefix (file may not change); the request stays pending, so the words stay true but read awkwardly.
4. **Audit of a removed store**: §4 says filter. If goods come back to a removed store, nobody can audit them there until it is restored. Owner's word? (Recommend: keep filtered, Data Health C16 + the notice lead to restore or transfer out.)
5. **Edit Bale "add a than" / switch at a removed store** (goods returned there): not refused here (correction in place, not a choice of destination). Say if it should be.
6. **One-store skips**: Supply Request (L6370) and Sell Bundles (L656) skip the store step when one store holds stock — a removed store that is the only one with stock opens straight into its designs with no `· removed` mark. Accept, or mark the header? (Recommend accept; it is the only stock there is.)
7. **Snap Sale destination** today includes every Inventory row's store (sold-only stores too) and the source itself; only the removal filter is added — the older width is left as found.
8. **Transfer dispatch refusal** wording mentions ❌ Decline; when an admin-only path calls `approveDispatch`, the admin sees it as the reply. Fine; no new button.
9. **`revert_sale_bundle` does not return the stores it put goods back into** (`revertSaleBundle` L3267 returns a count). P5 needs either `stores: [...new Set(returnedThans.map(t => t.warehouse))]` added to that return (one line) or a hook in `stockEngine` (every put-back passes `returnThan` / `returnPackage` / `restartSaleRows` / `transition(event 'reject'|'receive')`). Facts given above; design is P5's.
10. Not found in this checkout: any `r._warehouse` writer (Photo Receive), any caller of the direct `inventoryService.returnThan` / `returnPackage`, any executor branch for `add` / `add_stock`.
