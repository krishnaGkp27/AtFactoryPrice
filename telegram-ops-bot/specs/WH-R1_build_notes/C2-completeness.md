# C2 — Completeness critic of the WH-R1 plans

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (paths below relative to it). Own sweep first (keyboards, callbacks, typed text, Settings keys / sheets, defaults, schedulers, web routes), then compared with P1, P2, P3, P4a, P4b, P5.

**Overall.** The site coverage is good: every keyboard I found that lists stores, every typed store parser, the web pin route and the Settings / sheet sources are named by at least one plan, and classified the way spec §4 / §7 does. No shared reader is filtered by any plan (`getWarehouses`, `listMergedWarehouses`, `allPlaces` are untouched everywhere; all filtering is at call sites through `warehouseRegistry`). The serious problems are not missing sites but **the plans do not fit together**: the registry API, the guard's result shape and the card text are each defined two or three different ways, and one combination makes every transfer refuse.

Findings, most severe first.

---

## F1 — MAJOR — `warehouseRegistry` API is defined three ways; P4a's calls against P1's module refuse everything

**Where.** P1 §3 (the module), P4a Design / Edits 3, 13, 16, 17, 20, 23–29, P4b §2/§4/§5/§6, P3 D1, P5 §2.

**Evidence.**
- P1 defines `isRemoved(name, opts = {})` and `pickable(list, opts = {})` as **async** (each does its own Settings read), plus `names`, `removedSet`, `split`, `cachedRemovedSet`, `nameProblem`, `markRemoved`, `unmark`. Nothing else.
- P4a calls `warehouseRegistry.isRemoved(to, removed)` **synchronously with a Set** (`if (warehouseRegistry.isRemoved(to, removed)) return { destinationRemoved: String(to) };`, Edits 16, 17, 20, 13, 25, …). Against P1's module that passes the Set as `opts` and returns a **Promise, which is always truthy**: every transfer is refused at creation (`destinationRemoved`), every dispatch refused, every `trf:dest:` / `gr:wh:` / `tdst:` tap bounced. P4a also calls `warehouseRegistry.mark(w, removed)`, `removedNameIn(names, set)`, `arrivedText(name)` — none exists in P1.
- P4b calls `reg.pickableIn(rem, list)`, `reg.isRemovedIn(rem, w)`, and `await reg.isRemoved(name)` (async, matches P1). P3 D1 expects `removedEntries({ strict })` and `pickable(names, set)` (sync, set given).
- P5 `tellGoodsBack` uses `registry.removedSet()` + `registry.key` only (fits P1).

**Fix.** P1 owns the module; give it ONE vocabulary and make every other plan use it:
- async, read the mark: `removedSet({ strict, fresh })`, `entries({ strict })` (= P3's `removedEntries`, `[{name,key}]`), `pickable(list, opts)`, `isRemoved(name, opts)`.
- pure, sync, take the set: `isIn(set, name)`, `pickableIn(set, list)`, `firstIn(set, names)` (P4a's `removedNameIn`), `markIn(set, name)` → `' · removed'` or `''` (P4a's `mark`).
- words: `arrivedText(name)` (the "🔒 <W> was removed …" refusal P4a reuses in five doors).
- Rewrite P4a edits 3, 9, 10, 13, 14, 16, 17, 20, 23–29 with `isIn` / `pickableIn` / `firstIn` / `markIn`; P4b's `isRemovedIn` → `isIn`.
- Add to P1's tests: `isRemoved(name, aSet)` throws a `TypeError('isRemoved takes (name, opts); use isIn(set, name)')` when `opts instanceof Set` — a cheap guard so the mismatch cannot ship silently.

---

## F2 — MAJOR — the guard's result shape differs between P2 (owner), P1 (executor) and P3 (door)

**Where.** P2 "The pure half" (`judge(name, { exceptRequestId })` → `{ ok, name, key, spellings, blockers:[{code,line}], notes, facts:{…soldRows…} }`, `ok:false` for blocked OR unreadable, `unreadableResult` has `failed`); P1 executor sketch l.338–344 (`verdict.blocks.length`, `verdict.blocks.map((b) => b.line…)`); P3 D1 (`judge({ name, key, excludeRequestId })` → `{ ok:true, blocked, lines, codes:Set, facts:{ pastSales, employees, customers, linked, catalogueOut, spellings } }`, `ok:false` = unreadable with `what`).

**Evidence.** With P2's object, P1's `verdict.blocks.length` throws `TypeError` inside the executor (the request stays pending with a raw error, never the refusal words); P3's door reads `verdict.lines` / `verdict.codes` / `facts.pastSales` (all undefined) and would draw every place as the check card (no 🔒 lines) — i.e. the signed-off refused screen is never drawn. The option name also differs (`exceptRequestId` vs `excludeRequestId`), so the executor would not leave its own request out and would always refuse itself ("a waiting request names it").

**Fix.** Freeze P2's shape as the contract (it is the guard's owner) and patch the two consumers: P1 → `verdict.blockers`; P3 D1/D6 → `blocked = verdict.blockers.length > 0`, `codes = new Set(verdict.blockers.map(b => b.code))`, `unreadable = !!verdict.failed`, `facts.soldRows` for past sales, `exceptRequestId`. Add one contract test in P2's unit file that asserts the exact key set of a blocked, an ok and an unreadable result, and one executor test (P1 #5) that its OWN request is left out — that test catches the option-name mismatch.

---

## F3 — MAJOR — the check / refused card text has two owners with different rules; the signed §3 Chinos card can come out without its 📒 line

**Where.** P2 "Check card (`ok`)" / "Refused card" / `chipLabel` / `cardText` in `warehouseRemoval.js`; P3 D2/D5 `warehouseRemovalCards.js` (`checkText`, `refusedText`, `chipLabel`, `groupPlaces`), "words live here, nowhere else".

**Evidence.**
- `📒 Past sales from it stay in every report`: P2 prints it **always** ("the §3 example shows it for Chinos"); P3 prints it **only when `facts.pastSales > 0`**. Chinos in §3 is `· empty` and was added by mistake on 19-Dec (spec header): it most likely has no sales, so P3's rule drops a line of the signed-off example. P3's own test 7 seeds past sales, so it would not notice.
- Line order: P2 puts `📚` and `✏️` before `👥`; P3 puts `👥` then `🔗`, `📚`, `✏️`.
- Refused closing sentence: P2 joins one sentence (`Move the goods out with 🚚 Transfer Stock, move the catalogue books with 🗂 Manage Catalog Stock and finish these first.`); P3 appends separate sentences (`… Move the catalogue books with 🗂 Manage Catalog Stock.`).
- Unreadable line: P2 `⚠️ Could not read the Inventory sheet just now. Nothing was changed. Try again in a moment.`; P3 S-FAILED `⚠️ Could not read the <what> sheet just now. Nothing was changed.\nTap 🔄 Try again in a minute.`
- Chip label for live-but-unusual rows: P2 `· N rows`, P3 `· in use`.

**Fix.** One module owns the words: `warehouseRemovalCards.js` (P3), pure; P2's `judge` returns data + the 🔒 lines only (they are in P2's table and both agree on them). Decide and test once: (a) `📒` printed **always** on the check card (it is a reassurance the owner signed on an `· empty` store; "stay in every report" is true with zero sales too) — recommended; (b) the extra disclosed lines (`🔗`, `📚`, `✏️`) after `👥`, so the §3 example's first five lines are untouched; (c) the refused closing sentence = P2's joined form (the §3 sentence is its special case); (d) one unreadable wording. Add a byte-for-byte test of the §3 check card built from facts with `soldRows: 0`.

---

## F4 — MAJOR — "an employee's ONLY store" counts stores that are already removed

**Where.** P2 People block (`const keys = new Set(rowsOfId.flatMap((u) => u.warehouses).map(K).filter(Boolean)); … if (keys.size === 1) onlyStore.push(…)`); P4b §4 Design states the cross-area requirement ("'only store' must count the person's stores that are NOT already removed") but P2 does not adopt it.

**Evidence.** A person with Users column I = `Chinos, Lagos`: remove Chinos (allowed: two stores) → then remove Lagos: `keys.size === 2` → not blocked, counted as `employees += 1` (disclosed). The person now has no live store — exactly the case the owner's point (2) ("refused while an employee's ONLY store is the one being removed") forbids. After that, P4b's Add Contact step finds `mine` empty and offers every place; the catalogue supply step falls back to every warehouse; i.e. scope silently widens.

**Fix.** In `judgeFrom`, take `removed` (the strict set P2 already reads in Settings) and count `keys = live keys = keys − removed`; block when `keys` is exactly `{key}`. Same for the disclosed counts. Test: `Chinos` already removed, person holds `Chinos, Lagos`, removing `Lagos` → `🔒 Musa's only store is Lagos`.

---

## F5 — MINOR — the arrival table (`arrivalProblem`) is defined three ways

**Where.** P1 `ARRIVAL` map; P4a "`warehouseRemoval.arrivalProblem(aj)` — the stock rows"; P4b "arrivalProblem — rows for this area" (signature `arrivalProblem(aj, { removed })`).

**Evidence.** P1 has `add` / `add_stock` (P4a: no executor branch exists, nothing lands), lacks `set_unit_display` (P4a refuses it), and refuses `add_contact` for any `stores` (P4b: only when the request creates a CUSTOMER — `dest === 'customer'`; a 📒 Contact / 🕸 Network route writes no store and must pass). `catalog_return` field (`returnWarehouse`) and `catalog_entry` fields (`counts[].place`, `holdings[].place`) are left as "P4b" in P1. P4b passes the set in; P1 reads it inside. Refusal words differ (P1 "Nothing was changed: … so nothing can arrive there or be assigned to it …"; P4a "🔒 <W> was removed, so nothing was received …").

**Fix.** P1 owns the table; merge: `receive_goods`/`bulk_receive_goods` → `warehouse`; `set_unit_display` → `warehouse`; `add_user` → `warehouses[]`; `add_contact` → `stores[]` only when `(aj.destination || (aj.type === 'customer' ? 'customer' : 'contact')) === 'customer'`; `catalog_entry` → `counts[].place`, `holdings[].place` (+ `inbound[].place` for later code); `catalog_return` → `returnWarehouse`; `add_warehouse` → `name`; `rename_warehouse` → `oldName`, `newName`. Drop `add` / `add_stock` (nothing to gate; keeps the "no read" promise). One signature `arrivalProblem(aj)` (reads strictly, once, only when a store is named). One wording set, P4a's per-action lines. Test each row + `add_contact` routed to 📒 Contact with a removed store → not refused.

---

## F6 — MINOR — remove approval and transfer creation can race (the lock P4a asks for is not in P1)

**Where.** P4a "Transfer creation gate" point 5 ("P2 should run the remove executor's open-work scan + mark write inside `mutex.runExclusive('transfer-create', …)`"); P1 executor runs under `bulk_receive_goods` only (l.336–344), lock order list l.202 has no `transfer-create`.

**Evidence.** `createTransferRequest` checks the mark (none) → the remove executor scans pending (the transfer row is not written yet) and writes the mark → the transfer row lands. Result: an open order to a removed store. P4a's dispatch backstop then refuses dispatch, so no goods land, but the order is a ghost that no screen explains.

**Fix.** P1: in the `remove_warehouse` branch take `transfer-create` inside `bulk_receive_goods` (order: request → `bulk_receive_goods` → `transfer-create` → `settings:WAREHOUSES_REMOVED` → `settings:set`); verify no code path takes `transfer-create` then `bulk_receive_goods` (grep). Add P1 test 12b: a transfer raised to Chinos concurrently with its removal → exactly one of the two succeeds.

---

## F7 — MINOR — spec §5 corner "a request left waiting past 14 days (APR-OLD asks; the guards run again)" has no named test

**Where.** All six plans (only P5 mentions §27 of BUSINESS_RULES as a numbering fact).

**Evidence.** `grep -n "Approve anyway\|apg:oy\|forceDays\|days old"` over the plans: nothing in a test list. The harness pins `oldRequestGate.forceDays(0)` (CLAUDE.md), so every characterization test skips the question unless told otherwise.

**Fix.** P3 test 22 in `warehouseRemoveDoor.test.js`: a `remove_warehouse` row dated 15 days back, `oldRequestGate.forceDays(14)`; 888 taps `approve:` → the `⚠️ This request is 15 days old` card, nothing written; meanwhile an `available` row appears at Chinos; `apg:oy:<RID>` → the executor's guard refuses (`still in use`), mark not written, request pending.

---

## F8 — MINOR — new refusal lines are interpolated into Markdown cards unescaped; P4a / P4b tests do not use the strict bot

**Where.** P4a edits 13 (`goodsReceiptFlow` render is `parse_mode: 'Markdown'`, `goodsReceiptFlow.js:89`), 19/20/22 (`transferFlow.showDest` texts are Markdown: `` `${note}🚚 *${session.from}* → to which warehouse?` ``), 5–7 (`addStockFlow` messages are Markdown, e.g. `addStockFlow.js:162` `` `🏭 Target warehouse: *${warehouse}*` ``); P4b `acconf:` notice and `submitCmsAdd` lines; P4a/P4b test lists (no `telegramMarkdown.strict`).

**Evidence.** A store name with `_` or `*` (Inventory names were never validated — P3 says so) inside `🔒 ${w} was removed…` under legacy Markdown makes Telegram refuse the message: the person gets no screen (a dead end), exactly when the store was removed.

**Fix.** Every new line that names a store in a Markdown message escapes it with `flowKit.mdEscape` outside bold (or the line is sent in its own plain message); `arrivedText(name, { md: true })` does it once. P4a's and P4b's characterization files wrap the bot with `test/helpers/telegramMarkdown.strict(bot)`, add a removed store named `Shed_well`, and assert `refused` is empty at the end of each test.

---

## F9 — MINOR — a typed prefix / substring silently re-resolves to another store once one is removed

**Where.** `src/services/catalogueEntry.js:341-348` `placeOf` (exact, else a UNIQUE prefix of ≥ 3 chars) with P4b's edit (removed places left out of `ctx.places`, removed check on the EXACT key only); `src/flows/transferFlow.js:6594-6596` typed `to <word>` hint (`includes(q)`, `cands.length === 1`) with P4a edit 21 (filter the candidates first).

**Evidence.** `Chinos` and `Chinos Store` both exist: today `Chin` is ambiguous in Catalogue Entry (refused) and `to chin` preselects nothing. After `Chinos` is removed, both plans filter first, so `Chin` / `to chin` now resolve uniquely to `Chinos Store` — a guess at a store the person may not have meant (Catalogue Entry's rule is "a wrong number comes from a guess").

**Fix.** Resolve against the UNFILTERED list, then refuse when the hit is removed: Catalogue Entry → `placeOf(ctx.allPlaces, r.place)`; if the result's key is removed → `place "Chin" was removed` (or ambiguous when the prefix fits a removed and a live place). Transfer hint → compute `cands` on the full set; when it is one removed store, preselect nothing (and say nothing). Tests for both.

---

## F10 — MINOR — 🔍 Warehouse Audit: a store list drawn before the removal still opens an audit of the removed store

**Where.** `src/flows/warehouseAuditFlow.js:1569-1580` (`wai:wh:<i>` takes `session._warehouses[i]` with no check) and `:1557-1566` (`wai:loc:`); P4a edit 31 filters `auditWarehouses()` and the typed `AUDIT <name>` header only.

**Evidence.** The audit writes StockTakes directly (no approval behind it), so a stale chip is the only gate. Every other filtered picker in P4a/P4b has a tap re-check; this one does not.

**Fix.** In `wai:wh:` after `const wh = …`: `if (wh && await warehouseRegistry.isRemoved(wh)) { await renderWarehousePicker(bot, chatId, userId); return true; }` (the redraw no longer lists it). Test in P4a's `removedStoreSettingsDoors.test.js`.

---

## F11 — MINOR — the linked customer's derived source store keeps pointing at a removed store

**Where.** `src/services/myProductsService.js:150-161` `sourceWarehouseFor` (pin, else the store of the person's LATEST sold row); used by `linkedSupplyService.js:62` (the `supply_request.warehouse`), `allocationService.js:30` (the §16 cap) and `apiController.js:903` (the matrix). P2 test 42 only COUNTS such people (disclosed); P4b §6 classifies it SOURCE, unfiltered.

**Evidence.** A linked customer whose last purchase came from Chinos keeps raising supply requests "from Chinos" (no live stock after removal: the guard required it) and every allocation is capped at 0 there — until they happen to buy elsewhere. This is "a default that points at a removed store" and it is the spec §5 corner "a linked customer whose source store is derived from their last purchase".

**Fix (recommended; one place, not a shared list reader).** In the DERIVED path only: skip sold rows whose store is removed (`warehouseRegistry.removedSet()` lenient; a failed read changes nothing), so the next most recent live store is used, or `null` (= all stores) when none. A PIN is the admin's record and stays (disclosed by the guard). Test: last purchase at removed Chinos, an earlier one at Lagos → `Lagos`; only Chinos → `null`. If the owner's word is wanted first, at least test and document the current behaviour (P2 #42 counts it; nothing asserts what the customer then sees).

---

## F12 — MINOR — two different readers tripwires are planned

**Where.** P4a Tests (`test/unit/scripts/warehouseReadersScan.test.js`, tokens incl. `listAllowedWarehouses(`, `auditWarehouses(`, classes `filtered|source-marked|history|shared-reader`) vs P4b §8 (`scripts/warehouse-readers-scan.js` + the same test file name + smoke S56, tokens GW/LM/AP/WL/BW/UI, classes ARRIVE/ASSIGN/SOURCE/HISTORY/OTHER with counts, `TODO-ARRIVE` until S4).

**Fix.** Build P4b's (it reuses `stock-writers-scan.codeOf`, counts per file, enforces "ARRIVE/ASSIGN ⇒ requires warehouseRegistry", has a smoke hook). Add P4a's two extra tokens (`listAllowedWarehouses(`, `listAllWarehouses(`, `auditWarehouses(`) to its TOKENS so the flows' private readers are tracked too. Drop P4a's version.

---

## F13 — NOTE — `usageTracker.PREFIX_FEATURES` has no `whr:`

**Where.** `src/services/usageTracker.js:25-112` (`'wh:': 'manage_warehouses'`, `adm_w*: 'assign_warehouse'`). No plan adds the new prefix.

**Fix.** One line `'whr:': 'remove_warehouse',` (S3). `'whr:x'.startsWith('wh:')` is false (P3 checked), so without it the taps are counted as unknown, not mis-filed.

---

## F14 — NOTE — goods-back notice: two put-back paths are not hooked, and its "unread" branch is dead

**Where.** P5 §2.
- `tellGoodsBack` reads `registry.removedSet()` LENIENT, which never throws (DEFAULTS on failure), so the `catch → { unread: true }` branch and P5 unit test 4 cannot happen as written. Either read `{ strict: true }` (then a failed read logs and sends nothing, as designed) or drop the branch and the test.
- Not hooked (P5 names the first itself): controller `/revert_packages` (`telegramController.js:4352-4375`) and the receipt doors `transferService.confirmReceiptInner` / `confirmReportedReceipt` when the DESTINATION was marked removed by a hand edit of the cell (P4a: receipt is not refused). Both are covered only by C16 at 20:00. Acceptable; say it in spec §8.

---

## F15 — NOTE — decisions the plans took that should be reported to the owner (not defects)

- `rename_warehouse`: spec §6 decision 4 recommends the dormant executor refuse outright; P1 follows §7 (refuse only for a removed name, plus S0's strict read). The owner's "Go with all your recommendations" was said of the four points of §3, which do not include rename. Fine as planned; list it under "your word" in spec §8.
- The closing notice goes to every admin EXCEPT the asker and the approver (P3 E8, P1 test 2); spec §7 says "every admin is told in one message". The asker gets the requester card and the approver the reply from `approvalEvents`, so all are told — say so in spec §8.
- Departments column G (MG-1 marketing groups) and `BRANCH_WAREHOUSES.<branch>` whose only store is removed: disclosed, not blocked (P2). After removal the group's Supply Request scope is a removed store with no stock (`marketerOverlay.getGroupWarehouses` → `supplyScopeWarehouses`, controller `:6153`), and Add Employee for that branch falls back to the full list unscoped (P4b). Both visible and harmless; report.
- `branchOpsService.resolveBranch` (`:91`) uses `warehouses[0]` as a daily-ops branch when `branch` is blank (P4b Risks). Unchanged.
- Attendance locations (`ATTENDANCE_LOCATIONS`, `attendanceService.js:29,47`) are their own list, not warehouses: correctly untouched by every plan.

---

## Checked and found complete (no finding)

- **Keyboards / callbacks carrying a store**: `addstock:whi:` / `addstock:wh:` / typed NEW name (P4a 1–7), `gr:wh:` (P4a 12–14), `br:` lenient file + submit (P4a 8–10), photo receive + its single-store default (P4a 11), `trf:dest:` / `showDest` / typed hint / submit (P4a 19–22), `tdst:` (P4a 24–26), `udf:wh:` (P4a 30 + executor), `wai:` (P4a 31; see F10), `usr:wh:` + `resolveWarehouseChoices` + submit (P4b §2), `adm_wu:` / `adm_wt:` / `adm_ws:` Manage Users ticks (P4b §1), `acst:` / `acconf:` / `cd:cs:` / `cd:css:` / `_cdPlaces` (P4b §4), `csf:wh:` / `clf:wh:` / `crf:rtwh:` / `cms:awh:` / `submitCmsAdd` / Catalogue Entry places + template (P4b §5), `/api/ops/pin` (P4b §6). Source pickers marked: `srf_wh:` (controller `:6401`), `trf:wh:`, `sb:wh:`, `bs:wh:` (P4a 23, 27–29). History left: Store Sales, Supply Details, Stock by shade (`stockByShadeFlow` `_whs`), Sales Access (`salesAccessService.listPlaces`), customer regions, approvals inbox location groups, `rxw:` reports.
- **Shared readers never filtered**: no plan edits `inventoryRepository.getWarehouses` (`:959`), `warehouseFlow.listMergedWarehouses` (`:108`) or `locationService.allPlaces` (`:39`).
- **Other writers of a store reference**: `departmentsRepository.updateWarehouses` has no caller (sheet only); `locationsRepository.append` has no caller in `src` or `scripts`; `PUT /api/settings` writes only `RISK_THRESHOLD` / `LOW_STOCK_THRESHOLD` (`apiController.js:74-77`), so it cannot touch `WAREHOUSES_REMOVED`.
- **AI path** (`AI_TEXT_PARSER=1`): `transfer_*` intents go to `transferFlow.startFromText` (controller `:4800-4818`, filtered by P4a); `add` opens Add Stock (filtered); `add_user` / `add_contact` reach the executor gate. No intent writes a store directly.
- **Spec §3 screens**: hub order and two-a-row layout (hub builder `telegramController.js:5960-5964` pairs entries; P3 test 1); pick screen, refused screen, check / send card, restore, Add-Warehouse answer — all planned word for word in P3 (subject to F3's single-owner fix); plain text, so names with `_ * [` and a backtick are safe on the door's own screens (P3 test 19 on a strict bot).
- **Telegram limits on the door**: longest callback `whr:rpg:<n>` / `whr:why:m`; chip text cut to 60 chars keeping the count; 🔒 lists capped (6 refs, 5 rows, 5 people; P2).
- **Spec §5 corners with a named test**: sold history (P2 1–2), case / spacing (P2 3, P3 4, P4a), return / revert later (P5 §2 tests), rejected transfer back to source (P5 char. test), wizard opened before / submitted after (P4a, P4b, P3 13), old button / typed new name (P4a, P3 15, addWarehouseRemovedName 5), old waiting `add_warehouse` (P1 11, P2 21), person / department / BRANCH only store (P2 30–39; see F4), linked customer (P2 42; see F11), books with no cloth (P2 26), failed read ≠ no stock (P2, P3 14), unreadable JSON (P2 23), blank-identity row (P2 15), unusual status (P2 14), two admins / never requester / never sole admin (P1 1, 8; P3 9, 17). Missing: APR-OLD (F7).
- **Documents (S6)**: BUSINESS_RULES §28 + incident row; CLAUDE.md pending row, callback registry, key files, Settings toggle row; `docs/add-warehouse.md`, `docs/DATA_COLLECTIONS.md`, `docs/csv-import-template.md`; spec §8 (P5 §6).
