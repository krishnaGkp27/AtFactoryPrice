# P5 — Data Health C16, the goods-back notice, test infrastructure, smoke, documents

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (live code + spec). All line numbers are THIS checkout. Paths below are relative to `telegram-ops-bot/` unless they start with `CLAUDE.md`.

Assumed from S2 (other planners; adjust names if S2 differs): `src/services/warehouseRegistry.js` exports `key(name)` (spec §7) and `removedSet()` = strict async read returning `Set<key>` that THROWS when Settings cannot be read. `src/services/warehouseRemoval.js` exists (S2) and gains one function here (S5).

---

# 1 · Data Health check C16

## Facts

- The ONE list of checks: `src/services/consistencySentinel.js:679-695`
  `const CHECKS = [` … `{ id: 'C15', title: 'No dispatch is left half done', run: checkUnfinishedDispatch },` `];`
  and `:698` `const CHECK_TOTAL = CHECKS.length;` (comment at `:672-678`: "anything that says how many checks there are … counts it through CHECK_TOTAL, so the figure cannot drift").
- `runAll` reads ONE snapshot, `:722-726`:
  `const [inventory, movements, queueRows] = await Promise.all([ inventoryRepository.getAll(true), baleMovementsRepository.getAllStrict(), approvalQueueRepository.getAllWithRowIndex(), ]);`
  then `:730` `const ctx = { inventory, movements, pending, resolved, queueRows, now };` and `:732-735` each `c.run(ctx)` (sync or async) returns `string[]` or `{count, findings}`.
- A failed read aborts the run: docblock `:44-45` "a failed sheet read ABORTS the sweep instead of masquerading as an empty sheet"; `sweep` catches and logs `sentinel: sweep failed (no report sent)` (`:822-825`) and sends nothing.
- Counting: `checkCount(check)` `:428-430` = `count` when an integer, else `findings.length`. `buildReport` `:752-771` prints `⚠️ ${c.id} ${c.title} — ${checkCount(c)}:` and, collapsed, `✅ ${clean} other check${…} clean`. `reportKeyboard` `:774-782` prints `🔽 Show all ${total}` from `result.checks.length`.
- Data Health tile: `src/flows/dataHealthFlow.js:49` `` `🩺 *Data Health*\n\n_Running ${consistencySentinel.CHECK_TOTAL} cross-sheet checks…_` `` (no literal). Summary `:69-71` prints `` `${c.id} ${c.title}` `` INSIDE a Markdown message unescaped → a title must hold no `_ * [ \``. Drill-down escapes findings (`mdEscape(f)`, `:90`). → no change needed in the flow.
- `inventoryRepository.getAll(true)` `:172-183` drops rows with neither bale number nor design: `.filter((r) => r.packageNo || r.design)`; each row carries `rowIndex` (`parseRow(r, i + 2)`).
- Holding grammar: `unitDisplayService.buildBaleRoster(allRows)` + `formatQty(rows, { holding: true, roster })` (`:330`, exports `:403-417`) → `1B + 3t` (closed bale B, opened t, per store).
- Settings strict read exists: `settingsRepository.getAllStrict()` `:377-381` (throws on a failed read; shares the 30 s cache).
- Hard-coded check counts — every hit in `src/`, `test/`, `scripts/`:
  - `test/unit/services/consistencySentinel.test.js:515` `assert.deepEqual(ids, ['C1', … 'C15'], 'same checks, same order (EDB-3 adds C12–C15 last)');` ← MUST change.
  - `test/unit/services/consistencySentinel.test.js:514,519` use `CHECK_TOTAL` (fine); `:203` `/✅ \d+ other checks clean/` (fine); `:540` `/✅ 2 other checks clean$/` uses its own 4-check fixture (fine).
  - `test/characterization/dataHealthFlow.test.js:59-62` uses `CHECK_TOTAL` and `> 7` (fine).
  - No `Running 15` / `Show all 15` literal in code. Prose only: `CLAUDE.md` EDB-3 row "Data Health now runs 15 checks" and SEN-2 row "all eleven checks … Show all 11" (historical rows, leave).
- Test that pins the convention "no check reads a sheet of its own": `test/unit/services/consistencySentinelSwitch.test.js:280` `test('runAll: a failed read still aborts the whole run (no check reads a sheet of its own)'` — it fails BaleMovements and expects `runAll` to reject.

## Design

Read the mark in `runAll` (keeps "no check reads a sheet of its own"), but SETTLED: a failed mark read must not abort the other 15 checks (that would hide them all) and must not be read as "nothing removed" (that would hide C16 silently). So C16 reports, as its one finding, that it did not run.

```js
// runAll — 4th read, settled
async function readRemovedMark() {
  try { return { ok: true, set: await require('./warehouseRegistry').removedSet() }; }
  catch (e) { return { ok: false, why: (e && e.message) || 'unknown error' }; }
}
const [inventory, movements, queueRows, removed] = await Promise.all([ …three as today…, readRemovedMark() ]);
const ctx = { inventory, movements, pending, resolved, queueRows, now, removed };

/**
 * C16 — WH-R1: live stock at a removed warehouse. A removed store can receive
 * goods again (a return, a sale revert, a restart, a rejected transfer): the
 * goods are accepted, and this says they are there. Pure over the snapshot.
 * @param {{inventory: object[], removed: {ok:boolean, set?:Set<string>, why?:string}|Set<string>}} ctx
 * @returns {string[]}
 */
function checkRemovedWarehouseStock({ inventory, removed }) {
  const mark = removed instanceof Set ? { ok: true, set: removed } : (removed || { ok: true, set: new Set() });
  if (!mark.ok) return [`The list of removed warehouses (Settings WAREHOUSES_REMOVED) could not be read just now (${mark.why}), so this check did not run. Run 🩺 Data Health again in a minute.`];
  if (!mark.set || !mark.set.size) return [];
  const { key } = require('./warehouseRegistry');
  const status = (r) => String(r.status || '').trim().toLowerCase();
  const byKey = new Map(); // key → { spellings:Set, shelf:[], road:[], odd:[] }
  for (const r of inventory || []) {
    const k = key(r.warehouse);
    if (!k || !mark.set.has(k)) continue;
    const s = status(r);
    if (s === 'sold') continue;
    const g = byKey.get(k) || { spellings: new Set(), shelf: [], road: [], odd: new Map() };
    g.spellings.add(String(r.warehouse).trim());
    if (s === '' || s === 'available') g.shelf.push(r);
    else if (s === 'in_transit') g.road.push(r);
    else g.odd.set(s, [...(g.odd.get(s) || []), r]);
    byKey.set(k, g);
  }
  const roster = require('./unitDisplayService').buildBaleRoster(inventory || []);
  const qty = (rows) => require('./unitDisplayService').formatQty(rows, { holding: true, roster });
  const rowsOf = (rows) => { const n = rows.map((r) => r.rowIndex).filter(Boolean); return n.slice(0, 5).join(', ') + (n.length > 5 ? ', …' : ''); };
  return [...byKey.values()].sort(byName).map((g) => {
    const name = [...g.spellings].sort()[0];
    const parts = [];
    if (g.shelf.length) parts.push(`${qty(g.shelf)} on the shelf`);
    if (g.road.length) parts.push(`${qty(g.road)} on the road to it`);
    const oddN = [...g.odd.values()].reduce((n, rs) => n + rs.length, 0);
    if (oddN) parts.push(`${oddN} row${oddN === 1 ? '' : 's'} with an unusual status (${[...g.odd.keys()].map((s) => `"${s}"`).join(', ')})`);
    const all = [...g.shelf, ...g.road, ...[...g.odd.values()].flat()];
    const spelt = g.spellings.size > 1 ? ` (written ${[...g.spellings].sort().map((s) => `"${s}"`).join(' and ')})` : '';
    return `${name}${spelt} is removed but holds ${parts.join(' · ')} — rows ${rowsOf(all)}. `
      + 'Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse (🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore).';
  });
}
```
Register: `{ id: 'C16', title: 'No stock at a removed warehouse', run: checkRemovedWarehouseStock },` (title holds no Markdown character).

Decisions:
- One line per removed store (findings count = stores, not rows: the action is per store).
- Status: every row whose trimmed lower-cased status is not `sold` counts (blank = on the shelf, as the codebase reads blank elsewhere — `transferService:1904` `state(r) … || 'available'`).
- No grace window: a row at a removed store is wrong at any age (the guard refused the removal while live rows existed; anything after is a return / revert / reject that the notice also reports).
- Known blind spot (state in the spec): a row with a warehouse but neither bale number nor design is dropped by `getAll` (`:179`) and cannot be seen by C16. S2's guard should read the raw range for its own "refused while" count; C16 keeps the sentinel's one snapshot.
- Words when the mark is unreadable: one finding that says the check did not run (counted 1, so the nightly DM is sent). Alternative (open question): `{count: 0, findings: [line]}` → no DM, but the tile prints `⚠️ C16 … — 0:` which reads badly.

## Edits

1. **S5** `src/services/consistencySentinel.js` docblock after `:40` (`transfer names — the stock changed under the load (EDB-3 §6).`): add
   ` *   C15 a dispatch that was started and did not finish (EDB-3);` (C15 is missing from the list today) and
   ` *   C16 live stock (any row that is not sold) at a warehouse Settings WAREHOUSES_REMOVED marks removed (WH-R1).`
2. **S5** same file: new function `checkRemovedWarehouseStock` placed after `checkUnfinishedDispatch` (ends `:668` `return findings;\n}`), before `/* ── orchestration ── */`.
3. **S5** `CHECKS` `:694`: after `{ id: 'C15', … checkUnfinishedDispatch },` add `{ id: 'C16', title: 'No stock at a removed warehouse', run: checkRemovedWarehouseStock },`.
4. **S5** `runAll` `:722-730`: add `readRemovedMark()` as the 4th member of `Promise.all`, and `removed` into `ctx`. `readRemovedMark` defined above `runAll`; require `./warehouseRegistry` at CALL time (tests and smoke stub module objects).
5. **S5** `_internals` `:870`: append `checkRemovedWarehouseStock, readRemovedMark, // WH-R1 C16`.

## Tests

- NEW `test/unit/services/consistencySentinelRemovedStore.test.js` (pure, no sheets):
  1. nothing removed (`new Set()`) → `[]`;
  2. removed `chinos`, rows `Chinos` available ×3 of one 5-than bale + one closed 5-than bale → one line `Chinos is removed but holds 1B + 3t on the shelf — rows …`;
  3. spellings `CHINOS`, ` chinos `, `Chinos` → ONE line, `(written "CHINOS" and "Chinos")` (key folds case/space);
  4. only `sold` rows at the removed store → `[]` (history keeps the name, rule 2.4);
  5. blank status counts as on the shelf; `in_transit` → `on the road to it`; `damaged` → `1 row with an unusual status ("damaged")`;
  6. a store NOT removed with live stock → `[]`;
  7. `removed = {ok:false, why:'quota'}` → exactly one line containing `could not be read just now (quota)` and naming no store;
  8. more than 5 rows → `rows a, b, c, d, e, …`;
  9. `runAll` (stub repos + `warehouseRegistry.removedSet`): C16 is last, `CHECK_TOTAL === 16`; `removedSet` throwing does NOT reject `runAll` and the other 15 checks still report;
  10. `sweep` with live stock at a removed store sends one DM containing `⚠️ C16 No stock at a removed warehouse — 1:`.
- CHANGE `test/unit/services/consistencySentinel.test.js`:
  - `:515` ids list → append `'C16'`; message → `'same checks, same order (EDB-3 adds C12–C15, WH-R1 adds C16 last)'`; `:516` add `byId.C16.findings` to the "tick when clean" array.
  - The runAll test (`:487-527`) and the sweep test (`:176-224`) run with NO fake sheets: `removedSet()` → `settingsRepository.getAllStrict()` → `sheetsClient.getSheets` throws `GOOGLE_CREDENTIALS_JSON and GOOGLE_SHEET_ID must be set` (`sheetsClient.js:174-176`) → C16 adds one "did not run" finding and `totalFindings` 1→2, clean 0→1. Fix: in each `origs`/`finally` pair stub `settingsRepository.getAllStrict = async () => ({})` (or stub `require(SRC/services/warehouseRegistry).removedSet = async () => new Set()`).
  - `test('a FAILED sheet read aborts the sweep …')` `:228` unchanged (BaleMovements still aborts).
- UNCHANGED (checked): `consistencySentinelSwitch.test.js` (fake sheets, no Settings tab → `readRange` returns `[]`, `fakeSheets.js:74-78` → nothing removed); `dataHealthFlow.test.js` (stubs `runAll`); `baleHoldsLoose.test.js`, `baleNumberSharedIdentity.test.js`, `baleNumberCorrectionSeam.test.js` (call checks directly).

---

# 2 · The notice when goods come back to a removed store

## Facts

- `src/services/adminNotice.js` API (`:57-64`): `async function tell(text, { except = [], only = null } = {})` → `{bound, sent, failed}`, plain text, every admin = Railway `ADMIN_IDS` ∪ Users-sheet admins (`adminIds()` `:35-42`), never throws; with no bot bound it only logs (`:46-49`). Bound once in `server.js` (comment `:9-12`); tests call `adminNotice.bind(fakeBot)`.
- Executor footer — `src/services/inventoryService.js`:
  - `:973` `let afterClosed = null;` (TRF-25: "a step an executor leaves for the moment the request IS marked approved").
  - `:2853-2857` `// TRF-25 — the request is marked approved: only now is it closed.` … `if (typeof afterClosed === 'function') { try { await afterClosed(); } catch (e) { logger.warn(...) } }` — runs only after `updateStatus(...'approved'...)` succeeded or was read back as landed (`:2794-2817`). Reached only when the branch did NOT return early.
- Where goods go back (each result row carries `warehouse`: `markThanAvailable` returns `{ ...than, status: 'available', … }` `inventoryRepository.js:1049-1052`; `markRowsAvailable` → `restored` rows `:1154-1157`):
  - `return_than` `:1077-1078` `const result = await stockEngine.returnThan(aj.packageNo, aj.thanNo, { warehouse: aj.warehouse, … })` / `if (!result) return { ok: false, message: 'Than not found or already available.' };`
  - `return_package` `:1101-1102` `const results = await stockEngine.returnPackage(…)` / `if (!results.length) return { ok: false, message: 'No sold thans to return.' };`
  - `return_thans` `:1198-1215` loop pushes to `results`; anchor after its refusal block: `const totalYards = results.reduce((sum, t) => sum + (Number(t.yards) || 0), 0);` (unique).
  - `return_bundle` `:1340-1349` loop pushes `{ it, r }` to `flipped`; anchor after refusal: `// RET-8 — each flipped than priced` (unique).
  - `revert_sale_bundle` `:1447-1448` `const result = await revertSaleBundle(aj.saleRefId, item.user);` / `if (!result.ok) return …`; `revertSaleBundle` collects every undone row in `returnedThans` (`:3123`, `:3129`, `:3242`) and returns `:3267` `return { ok: true, revertedThans: returnedThans.length, ...(skipped.length ? { skipped, customer } : {}) };` — no store today.
  - QTA-2 restart (`sale_bundle`) `:2222-2224` `const undone = await stockEngine.restartSaleRows(plan.revert, …)` / `restarted = { thans: undone.restored.length, … }` — the rows are put back and then SOLD AFRESH in the same request, so normally nothing stays live.
- Transfer reject — `src/services/transferService.js` `abortInner` `:1872-1952`: only `kind === 'rejected'` (stage `in_transit`) moves goods: `:1917-1921` `const flipped = (hasUids && !homeUids.length) ? [] : await require('./stockEngine').transition(…, IN_TRANSIT, AVAILABLE, aj.from, …, { event: 'reject', … });` — `flipped` is block-scoped inside `if (kind === 'rejected') {` (`:1880`). Request closed at `:1941` `updateStatus(requestId, 'rejected', …)`; last step `:1949` `await mirror(requestId, kind, byUserId, …)`; return `:1951`. `declined` moves nothing; `sendBackFromReview` (`:933-950`) moves nothing. The `transition(... AVAILABLE, aj.from ...)` at `:1427-1429` is the DISPATCH safety net (rows that never left the source) — not an arrival, no notice.
- Display refs: `approvalCards.shortRequestRef(id)` `:1541-1544` (`R-4F72`); `approvalCards.shortTransferRef` (imported by `transferFlow.js:75`, `TR-20260724-003 → 24Jul·03`).
- Other paths that put sold rows back, NOT in the brief: controller `/revert_packages` (`telegramController.js:4352-4375`, calls `stockEngine.returnPackage`) and the exported `inventoryService.returnThan` / `returnPackage` (`:290`, `:306`). Not hooked (protected controller; legacy helpers) — C16 covers them. Open question.

## Design

One function in `warehouseRemoval` (S2's module), called from two places only.

```js
const _told = new Set(); // requestIds already announced in this process

/**
 * WH-R1 — goods were put back into a store that is marked removed. They are
 * accepted (never refused); every admin is told ONCE per request. Never throws.
 * Says nothing when no named store is removed, when the mark cannot be read,
 * or when the store holds no live row any more (a restart sold them afresh).
 * @param {{requestId:string, action:string, stores:string[]}} p
 * @returns {Promise<{told:number, unread?:boolean}>}
 */
async function tellGoodsBack({ requestId, action, stores }) {
  try {
    const registry = require('./warehouseRegistry');
    const wanted = [...new Set((stores || []).map((s) => String(s || '').trim()).filter(Boolean))];
    if (!wanted.length || _told.has(String(requestId))) return { told: 0 };
    let removed;
    try { removed = await registry.removedSet(); }
    catch (e) { logger.warn(`WH-R1 goods-back notice ${requestId}: removed list unreadable — not told: ${e.message}`); return { told: 0, unread: true }; }
    const hitKeys = [...new Set(wanted.map(registry.key))].filter((k) => removed.has(k));
    if (!hitKeys.length) return { told: 0 };
    let rows = null;
    try { rows = await require('../repositories/inventoryRepository').getAll(true); } catch (_) { rows = null; }
    const uds = require('./unitDisplayService');
    const roster = rows ? uds.buildBaleRoster(rows) : null;
    const what = WHAT[action] ? WHAT[action](requestId) : `${shortRequestRef(requestId)} was approved`;
    const blocks = [];
    for (const k of hitKeys) {
      const name = wanted.find((s) => registry.key(s) === k);
      let held = null;
      if (rows) {
        const live = rows.filter((r) => registry.key(r.warehouse) === k && ['', 'available'].includes(String(r.status || '').trim().toLowerCase()));
        if (!live.length) continue;                     // nothing stayed: say nothing
        held = uds.formatQty(live, { holding: true, roster });
      }
      blocks.push(noticeText({ name, what, held }));
    }
    if (!blocks.length) return { told: 0 };
    _told.add(String(requestId));
    await require('./adminNotice').tell(blocks.join('\n\n'));
    return { told: blocks.length };
  } catch (e) { logger.warn(`WH-R1 goods-back notice ${requestId} failed: ${e.message}`); return { told: 0 }; }
}

const WHAT = {
  return_than: (id) => `a return was approved (${shortRequestRef(id)})`,
  return_package: (id) => `a return was approved (${shortRequestRef(id)})`,
  return_thans: (id) => `a return was approved (${shortRequestRef(id)})`,
  return_bundle: (id) => `a return was approved (${shortRequestRef(id)})`,
  revert_sale_bundle: (id) => `a sale was reverted (${shortRequestRef(id)})`,
  sale_bundle: (id) => `a half-done sale was restarted (${shortRequestRef(id)})`,
  transfer_stock: (id) => `transfer ${shortTransferRef(id)} was rejected and its bales went back`,
};
```

Message (plain text, one block per store):
```
⚠️ Goods are back at a removed warehouse: Chinos
Why: a return was approved (R-4F72).
Chinos now holds 1B + 3t on the shelf.
Sell them or move them out with 🚚 Transfer Stock, or restore the warehouse: 🏭 Warehouses → ➖ Remove Warehouse → ↩️ Restore a removed warehouse.
```
When Inventory cannot be re-read, the third line is left out (the notice still goes; it never fails the return). When the mark cannot be read: nothing is sent, a warning is logged; C16 reports it at night.

`shortRequestRef` / `shortTransferRef`: lazy `require('./approvalCards')` inside the function (approvalCards is heavy and imports many repositories).

## Edits

6. **S5** `src/services/warehouseRemoval.js` (new in S2): add `tellGoodsBack`, `WHAT`, `noticeText`, `_told`; export `tellGoodsBack` and `_internals: { _told, noticeText }`.
7. **S5** `src/services/inventoryService.js` after `:973` `let afterClosed = null;` add:
   ```js
   // WH-R1 — stores goods were put BACK into by this request (a return, a
   // revert, a restart). Never refused; when a store is removed, every admin
   // is told once the request is closed. Empty for every other action.
   const backTo = [];
   ```
8. **S5** `return_than`: after `if (!result) return { ok: false, message: 'Than not found or already available.' };` add `backTo.push(result.warehouse || aj.warehouse);`
9. **S5** `return_package`: after `if (!results.length) return { ok: false, message: 'No sold thans to return.' };` add `backTo.push(...results.map((t) => t.warehouse || aj.warehouse));`
10. **S5** `return_thans`: immediately before `const totalYards = results.reduce((sum, t) => sum + (Number(t.yards) || 0), 0);` add `backTo.push(...results.map((t) => t.warehouse || aj.warehouse));`
11. **S5** `return_bundle`: immediately before `// RET-8 — each flipped than priced` add `backTo.push(...flipped.map((f) => f.r.warehouse || f.it.warehouse));`
12. **S5** `revert_sale_bundle`: after `if (!result.ok) return { ok: false, message: result.message || 'Revert failed.' };` add `backTo.push(...(result.stores || []));`
13. **S5** `revertSaleBundle` `:3267`: `return { ok: true, revertedThans: returnedThans.length, stores: [...new Set(returnedThans.map((t) => t.warehouse).filter(Boolean))], ...(skipped.length ? { skipped, customer } : {}) };` (additive key; the only caller is `:1447`).
14. **S5** restart: after `:2224` `restarted = { thans: undone.restored.length, … };` add `backTo.push(...undone.restored.map((r) => r.warehouse));`
15. **S5** footer: after the `afterClosed` block (`:2855-2857`, ends `logger.warn(\`afterClosed for ${requestId} failed: ${e.message}\`); }\n  }`) add:
    ```js
    // WH-R1 — goods put back into a removed store were accepted; tell every admin once.
    if (backTo.length) await require('./warehouseRemoval').tellGoodsBack({ requestId, action: aj.action, stores: backTo });
    ```
    (never throws; after the request is closed, so a slow notice cannot leave it open).
16. **S5** `src/services/transferService.js` `abortInner`: after `:1878` `let mismatch = null;` add `let wentHome = 0; // WH-R1`; after the `flipped` assignment (`:1917-1921`) add `wentHome = flipped.length;`; after `:1949-1950` `await mirror(requestId, kind, byUserId, …);` add
    ```js
    // WH-R1 — bales sent home to a source that is removed are accepted; every admin is told once.
    if (kind === 'rejected' && wentHome) await require('./warehouseRemoval').tellGoodsBack({ requestId, action: 'transfer_stock', stores: [aj.from] });
    ```
    Runs inside the request mutex (`abort` `:1867-1870`) — one cached Settings read + one Inventory read; acceptable, and it cannot throw.
- Nothing here changes stock: `scripts/stock-writers-scan.js` unaffected (no new caller of `ENGINE_CHANGERS` / `REPO_WRITERS`).

## Tests

- NEW `test/unit/services/warehouseGoodsBack.test.js` (stub `warehouseRegistry.removedSet`, `inventoryRepository.getAll`, `adminNotice.bind(recorder)`):
  1. a return into `Chinos` with `chinos` removed → one message to each admin, text exactly the four lines above with `1B + 3t`;
  2. the same requestId again → nothing (once per request);
  3. a store not removed → nothing, Inventory not read;
  4. `removedSet` throws → nothing sent, returns `{unread:true}`, never throws;
  5. Inventory read throws → notice sent without the "now holds" line;
  6. removed store with zero live rows (restart sold them again) → nothing;
  7. two removed stores in one request → one message, two blocks;
  8. `transfer_stock` wording uses `shortTransferRef` (`TR-20261220-002` → `20Dec·02`).
- NEW `test/characterization/warehouseGoodsBack.test.js` — model `test/characterization/returnBundleFlow.test.js:145-170` (employee raises `return_bundle`, `approve:` by A1 then A2): seed fake `Settings` with header + `['WAREHOUSES_REMOVED', 'Kano office', '']` (call `settingsRepository.invalidateCache()` after seeding — 30 s cache, `settingsRepository.js:360`); `adminNotice.bind(noticeBot)`; assert: after A1 still pending and no notice; after A2 the than `6189/5` is `available` at `Kano office` (return NOT refused), `noticeBot` sent exactly one message per admin containing `Goods are back at a removed warehouse: Kano office`; a repeat `approve:` tap sends nothing more. Plus one case: an `in_transit` transfer FROM `Kano office` (removed) rejected via `transferService.abort` → bales `available` at Kano office, one notice naming the transfer ref.
- NEW (unit) `revertSaleBundle` returns `stores` — add to an existing revert test if one exists (`grep -l revertSaleBundle test`), else in the new unit file with stubbed repos.

---

# 3 · Smoke harness (`scripts/smoke.js`)

## Facts / what changes

- **S4** (`:250-300`): lints the intentParser `action` ENUM against `WRITE_ACTIONS` / `ALWAYS_APPROVAL_ACTIONS` / `KNOWN_SAFE`. `remove_warehouse` / `restore_warehouse` are tap-only and must NOT enter the enum (CLAUDE.md recipe 5) → S4 unchanged.
- **S16.6** (`:2817-2833`): `listMergedWarehouses` with stubs `getAll` only → unchanged (the shared reader is never filtered).
- **S16.7** (`:2835-2841`) asserts only `ALWAYS_APPROVAL_ACTIONS.includes('add_warehouse')` with message "dual-admin inherited" (untrue today). **S1**: add `&& risk.DUAL_ADMIN_ACTIONS.includes('add_warehouse')` and `risk.requiredAdminApprovals({ action: 'add_warehouse', requesterIsAdmin: false, adminCount: 3 }) === 2` and `=== 1` for `requesterIsAdmin: true`; message `S16.7 risk: add_warehouse is two-admin (employee → 2, admin → 1 other)`.
- **S16.8** (`:2843-2852`): Add before Manage in hub `warehouses` → still true with the new tile placed after Manage (spec §3 order).
- **S16.9** (`:2854-2879`): stubs `settingsRepository` with `{ getAll, set }` only, then runs the `add_warehouse` executor and expects `/already exists/`. **Breaks at S0** (executor moves to `getAllStrict`) and again at **S2** (`arrivalProblem` / the removed-name check read the mark strictly). Edit: stub `{ getAll: async () => ({ WAREHOUSE_LIST: '' }), getAllStrict: async () => ({ WAREHOUSE_LIST: '' }), set: async () => {} }`, and before re-requiring `inventoryService` also `delete require.cache[require.resolve('../src/services/warehouseRegistry')]` and `…/warehouseRemoval` (a module loaded earlier holds the S16.6 stub object). Better still: S2 writes `warehouseRegistry` / `warehouseRemoval` with CALL-TIME `require('../repositories/settingsRepository')`, which makes `stubModule` (`:620-627`, replaces the cache entry) reach them.
- **Executor sections that S2's `arrivalProblem` can break** (they run the real executor for arrival-type actions with stubbed / credential-less Settings): S14c `bulk_receive_goods` (`:1909`, `:1950`), S19 `add_user` (`:3314`), S37/S38 `add_user` with `warehouses: ['Kano office']` (`:7071`), promote/deactivate (`:3423-3475`, not arrival — only if `arrivalProblem` reads before checking the action). If `arrivalProblem` reads the mark strictly (fail closed) these refuse → fail. Mitigation for S2: (a) `arrivalProblem` returns `null` without any read when the request names no store (cheap first test), and (b) the sections that DO name a store get `getAllStrict` on their settings stub. Run `npm run smoke` after S2 and patch exactly those that fail.
- **S26.1** (`:4415-4429`) lists schemaMapper sheets — no new sheet → unchanged.
- **S46** (`:7740-7795`): `notAlways` (`DUAL ⊆ ALWAYS`) — new codes must be in both (S2); `everyListed` (`needsTwoAdmins` true for every DUAL action) — automatic; S46.3 closedGaps list unchanged. Passes if S2 follows the spec.
- **S-APG** (`:8272-8299`): any `approvalQueue*.append(`/`appendOnce(` outside `approvalGate.js` / the repository fails. The new flow MUST raise via `approvalGate.raise` (spec §7 says so); the raise count only grows (≥ 40 required).
- **S55** (`:8495-8513`) + `scripts/stock-writers-scan.js`: offenders = files calling `stockEngine` `ENGINE_CHANGERS` (`:38-41`) or `inventoryRepository` `REPO_WRITERS` (`:53-57`) outside the allowed lists. `warehouseRegistry` / `warehouseRemoval` / `warehouseRemoveFlow` only READ (`getAll`, `getWarehouses`) and write Settings (`settingsRepository.set`) → green. The new `backTo` lines and the notice are in `inventoryService.js` / `transferService.js`, already allowed, and call no changer. **Trap:** if S2 adds a NEW export to `inventoryRepository` (e.g. a raw read that keeps rows with no bale/design, for the guard's §5 corner case), `test/unit/scripts/stockWritersScan.test.js:177-181` fails ("a new export of inventoryRepository … add it to READERS") → add the name to `READERS` there.
- Callback prefixes: smoke checks specific features' prefixes (`prefixes: ['dcat:']` `:7592`, `['sb:']` `:8524` …); none enumerates all prefixes. No Settings-key or tile enumeration in smoke.

## Edits

17. **S0** `scripts/smoke.js` S16.9 settings stub gains `getAllStrict` (and the two cache deletes once S2 exists).
18. **S1** `scripts/smoke.js` S16.7 asserts DUAL membership + the approval counts.
19. **S2** `scripts/smoke.js`: patch the executor sections that `npm run smoke` shows failing (expected: none if `arrivalProblem` reads only when a store is named and the stubs serve `getAllStrict`; otherwise S14c, S19, S38).
20. **S3** `scripts/smoke.js` NEW `runS56()` (source coupling, house style of S51/S54.16), registered beside `runS55` (`:8609`): controller has `case 'remove_warehouse':` and `prefixes: ['whr:']`; `risk.WRITE_ACTIONS`, `ALWAYS_APPROVAL_ACTIONS`, `DUAL_ADMIN_ACTIONS` contain both new codes; `requiredAdminApprovals({action:'remove_warehouse', requesterIsAdmin:true, adminCount:2}) === 1`; `settingsRepository.DEFAULTS` has `WAREHOUSES_REMOVED` (read from source, as S46 does `:7786`); `activityRegistry` tile `remove_warehouse` in hub `warehouses` right after `manage_warehouses`; `src/events/approvalEvents.js` does not mention `remove_warehouse` (pins "not changed"). S5 adds S56.x: `consistencySentinel` CHECKS contains `'C16'` and `inventoryService.js` source contains `tellGoodsBack(`.

---

# 4 · Test infrastructure

## Facts

- `test/helpers/controllerHarness.js`: `installFakeSheets(fake)` `:45-58` overwrites `sheetsClient` methods (`readRange`, `readRangeUnformatted`, `appendRows`, `updateRange`, `findRowIndex`, `batchUpdateRanges`, `atomicWrite`, `getSheetNames`, `addSheet`, `getSheets`, `spreadsheetId`) and pins `oldRequestGate.forceDays(0)` (`:54`); returns a restore fn that also calls `forceDays(null)`. `installFakeIntent(fn)` `:66-87` stubs the parser, pins `typedRouter.forceMode('1')` and `transferFlow._internals.looseThans.force(false)`. `loadController()` `:89-91`. It deletes `DATABASE_URL` at load (`:31`). Env `ADMIN_IDS` / `EMPLOYEE_IDS` must be set BEFORE requiring it (`:17-21`).
- `test/helpers/fakeSheets.js`: `createFakeSheets({ Sheet: [header, ...rows] })`; `readRange` on a sheet not seeded returns `[]` (`:74-78`), slices by the range's start row (seed WITH the header row); `_store` = the Map for assertions.
- Seeding: Settings = `Settings: [['key','value','updated_at'], ['WAREHOUSES_REMOVED','Chinos','']]` (`settingsRepository` reads `A2:C`, `:384`); Inventory = 23-column rows (A..W; see `designCategoryFlow.test.js:27-30` `invRow`, status idx 7, warehouse idx 8); Users = header `['user_id','name','role','branch','access_level','status','created_at','departments','warehouses','manages','notification_prefs','store_sales_places']` (`salesHubNavigation.test.js:40`); Customers / ApprovalQueue / CatalogStock seeded the same way (header + rows) or the repository stubbed directly (`customerRemove.test.js:39-56` stubs `getAll`, `appendOnce`, `getAllPending`, `updateStatus`). Settings has a 30 s cache: call `settingsRepository.invalidateCache()` between scenarios.
- `test/helpers/fakeBot.js`: `createFakeBot()` records `calls` (`method`, `args.chatId`, `args.text`, `args.opts`), `allText()`, `callsTo(method)`. `test/helpers/charFixture.js`: `cb(data, uid, msgId)`, `lastKb`, `kbTexts`.
- `test/helpers/telegramMarkdown.js:69` `strict(bot)` — sendMessage/editMessageText refuse unparsable legacy Markdown, > 4,096 characters, callback data > 64 bytes. Use it for every new screen; test with a warehouse name holding `_` (allowed? `NAME_RE` allows letters, digits, spaces, `-` only — so test the reason text and the employee names, e.g. `Musa_K`).
- **Model test: `test/characterization/designCategoryFlow.test.js`** (180 lines; admin-raised, ALWAYS-gated, the requester's own Approve refused, the second admin's Approve executes and the sheet is asserted). Skeleton:
  ```js
  process.env.ADMIN_IDS = '777,888';
  process.env.EMPLOYEE_IDS = 'emp1';
  const { createFakeBot } = require('../helpers/fakeBot');
  const { createFakeSheets } = require('../helpers/fakeSheets');
  const { installFakeSheets, installFakeIntent, loadController, SRC } = require('../helpers/controllerHarness');
  const { cb, kbTexts: lastKb } = require('../helpers/charFixture');
  const fakeSheets = createFakeSheets({ Inventory: [HEADER, invRow('P1', '80045'), …] });
  installFakeSheets(fakeSheets);
  installFakeIntent(() => ({ action: 'unknown', confidence: 0 }));
  const controller = loadController();
  // …stub usersRepository.getAll / findByUserId, auditLogRepository.append…
  function armQueue() {             // in-memory ApprovalQueue
    let row = null; const calls = { appended: null };
    approvalQueueRepository.append = async (rec) => { calls.appended = rec; row = { ...rec, status: 'pending' }; return rec; };
    approvalQueueRepository.appendOnce = async (rec) => { const ex = await approvalQueueRepository.getByRequestId(rec.requestId); if (ex) return { created: false, existing: ex }; await approvalQueueRepository.append(rec); return { created: true, existing: null }; };
    approvalQueueRepository.getByRequestId = async () => (row ? JSON.parse(JSON.stringify(row)) : null);
    approvalQueueRepository.getAllPending = async () => (row && row.status === 'pending' ? [JSON.parse(JSON.stringify(row))] : []);
    approvalQueueRepository.updateStatus = async (id, status) => { row.status = status; return true; };
    approvalQueueRepository.updateActionJSON = async (id, patch) => { row.actionJSON = { ...row.actionJSON, ...patch }; return true; };
    return calls;
  }
  // drive: act:<tile> → chips → submit
  await controller.handleCallbackQuery(bot, cb('act:set_design_category', 777)); …
  // own approve refused:
  await controller.handleCallbackQuery(botSelf, cb(`approve:${requestId}`, 777));
  assert.ok(botSelf.callsTo('answerCallbackQuery').map((c) => (c.args.opts && c.args.opts.text) || '').some((t) => /cannot approve your own/i.test(t)));
  assert.equal((await approvalQueueRepository.getAllPending()).length, 1);
  // second admin executes:
  await controller.handleCallbackQuery(bot2, cb(`approve:${requestId}`, 888));
  assert.match(bot2.allText(), /approved/i);
  assert.ok(fakeSheets._store.get('Inventory').slice(1).filter(…).every(…));   // the executor's write
  ```
  For an EMPLOYEE raising a two-admin request (Add Warehouse after S1) use `returnBundleFlow.test.js:150-160`: `approve:` by A1 → `getAllPending().length === 1` (still waiting), `approve:` by A2 → executed. For WH-R1 the executor result is asserted on the fake `Settings` tab: `fakeSheets._store.get('Settings')` row `WAREHOUSES_REMOVED` holds the name, and `WAREHOUSE_LIST` / `Locations` / `Inventory` are byte-identical before/after (deep-equal a snapshot).
- `customerRemove.test.js` (RMV-1, the precedent) does NOT drive the second approval — it stops at the queued row; use it only for the door's screens.
- Test seam needed by S2 (recommend): `warehouseRegistry._forceRemoved(Set|null)` like `oldRequestGate.forceDays` — and the harness need not pin it (fake Settings returns DEFAULTS = nothing removed). It is for unit tests that run the real executor WITHOUT fake sheets.

## Tests that S2 may force to change (run after S2; these run the real executor for an arrival-type action with no fake sheets)

- `test/unit/services/inventoryService.addUser.test.js` (`add_user`, `warehouses: ['Lagos', 'Kano']`, no fake sheets) — a strict mark read fails without credentials → refused. Stub `removedSet` / use the seam.
- `test/unit/services/catalogExecutorFields.test.js` (`catalog_return` with a place; stubs `sheetsClient.atomicWrite` only).
- `test/unit/services/usersStatusCaseSites.test.js:56` stubs `sheets.readRange` returning `[]` for non-Users sheets → Settings read = DEFAULTS → fine.
- Fake-sheet suites (`addStockPackingList`, `edb3GroundUploadLock`, `pendingLinkOnApproval`, `baleSwitch`, TRF suites) → no Settings tab → nothing removed → fine.

---

# 5 · Other existing tests this build forces to change

| Test | Why | Step | Change |
|---|---|---|---|
| `test/unit/services/consistencySentinel.test.js:515-516`, runAll `:487-527`, sweep `:176-224` | C16 added; credential-less Settings read | S5 | ids + C16; stub `getAllStrict` / `removedSet` (§1) |
| `test/unit/repositories/settingsBlankCells.test.js:41-118` (`IN_DEFAULTS`) | new DEFAULTS key; `:202-215` fails "is in DEFAULTS but has no class" | S2 | add `WAREHOUSES_REMOVED: 'blank', // WH-R1 — blank = no warehouse is removed` (default `''`, a string: `:223-231` type check passes) |
| `test/unit/risk/evaluate.test.js:62` (`add_warehouse`, `rename_warehouse` ∈ ALWAYS) | still passes | S1/S2 | ADD: `add_warehouse`, `remove_warehouse`, `restore_warehouse` ∈ `DUAL_ADMIN_ACTIONS`; `requiredAdminApprovals({action:'add_warehouse', requesterIsAdmin:false, adminCount:3}) === 2`, `requesterIsAdmin:true → 1`; same for the two new codes; both new codes ∈ `WRITE_ACTIONS`. Structural `:34-46` (no duplicates) must stay green |
| `test/unit/scripts/stockWritersScan.test.js:177-181` | only if S2 adds an `inventoryRepository` export | S2 | add it to `READERS` |
| `test/characterization/approvalsInboxFlow.test.js:342-360` (APX-4 add-warehouse card) | only if S2 changes `approvalCards.buildAddWarehouseCard` (e.g. a "was removed" line) | S2 | add a case: removed name → card says so |
| `test/characterization/oldRequestConfirm.test.js`, `approverNames.test.js`, `test/unit/services/oldRequestGate.test.js` | use `add_warehouse` as a generic request; every fixture is ADMIN-raised (`KRISHNA`/`MUSA` ∈ `ADMIN_IDS`; `oldRequestConfirm:42`, `approverNames:22`) → one OTHER admin still suffices after S1 | S1 | expected unchanged; run them. If S2's executor refuses `add_warehouse` for a removed name they stay green (nothing removed in their sheets) |
| `test/unit/services/activityRegistry.nav3.test.js:36` (child hubs of inventory) | hub list unchanged (new tile, not hub) | — | none |
| warehouses-hub tile enumeration | none exists (`grep manage_warehouses test` → none) | S3 | new characterization test asserts the four-tile order of spec §3 |
| Add Warehouse door / executor with ONE approval | none exists in `test/` (only smoke S16.x) | S1 | new test: employee raises `add_warehouse` → A1 leaves it pending → A2 writes `WAREHOUSE_LIST` |
| Data Health tests | `dataHealthFlow.test.js` uses `CHECK_TOTAL`, stubs `runAll` | — | none |
| `test/unit/services/approvalGate.test.js:409` (every request type describes itself) | only if it walks every registry entry | S2 | registry entries for the two codes need a `summary` |

---

# 6 · Documents (S6)

## Facts

- `docs/BUSINESS_RULES.md` (2,203 lines). Rule 14 `:1352` `## 14 · Removing a person is a status flip, never a deletion` — "**Locked 16-Aug-2026** … `sheetsClient` exposes read / append / update / find and nothing else; there is no row-delete anywhere" · "**Removal must be reversible.** A wrong removal is recovered in-bot, under the same two-admin gate" · "**Two admins, and the gate must be real.** A removal action belongs in `WRITE_ACTIONS`, `ALWAYS_APPROVAL_ACTIONS` **and** `DUAL_ADMIN_ACTIONS`. … Tests assert the number of taps `requiredAdminApprovals()` returns, never list membership." (`:1384-1388`).
- Last numbered section: `:2049` `## 27 · An old request asks before it is approved, and every approval names its approver` (26 reserved for AUD-D2, `:2052-2053`). Next = **28**, inserted after §27's `Spec: \`specs/APR-OLD_OLD_REQUESTS_AND_APPROVER_NAMES.md\`.` (`:2104`) and before `:2106` `## Direction recorded (15-Dec-2026)`.
- Section shape (§27): `## N · Title` / `**Locked <date> (owner, <CODE>).**` / `> quote` / context paragraph / bullets with bold lead / `Spec: \`…\`.`
- Incident log `:2125` `## Incident log (why these rules exist)` / `| Date | Incident | Rule born |` / `|---|---|---|`; rows `| 19-Dec-2026 | … | §27 … |`; the table ends just before `:2203` `When an incident spawns a new rule: fix, spec, then add the rule HERE.` (one blank line inside the table at the 15-Aug row is pre-existing; append the new row after the LAST row).
- `CLAUDE.md` (repo root `/tmp/.../wh/CLAUDE.md`) formats:
  - (a) pending table `:18` `| Priority | Task | Owner | Steps doc |`; rows like `:127` `| **0 — OWNER LIVE CHECK (deployed 20-Dec-2026)** | **BCD-1 … SHIPPED 20-Dec-2026 …** (owner …: "…"). … **Owner: …** | **Owner** | \`telegram-ops-bot/specs/…\`; \`src/…\` |`. Last row `:128` (Customers header, `**0 — OWNER LOOK (found 20-Dec-2026)**`); `:132` `Remove each row (and this section when empty) once signed off.`
  - (b) callback registry `:204` `## Callback-prefix registry`, bullets like `:221` `- Photo Work (PWK-1, 04-Dec-2026) rides \`pwk:\` — \`home\` the tile · \`as\` Assign · … ; every tap re-checks who is tapping`.
  - (c) key source files `:304-306` `| File | Role |` rows like `:345` `| \`src/services/photoWork.js\` + \`photoWorkCards.js\` + … | PWK-1 (04-Dec-2026) — … |`.
  - (d) Settings toggles `:453-455` `| Key | Default | Meaning |`, last row `:495` `CATALOG_PHOTO_DRIVE_FOLDER`; then `:497` "New defaults live in `settingsRepository.DEFAULTS` …".
- Out-of-date documents about the Warehouses screens:
  - `docs/add-warehouse.md` (60 lines): "with dual-admin approval" (untrue until S1); dedup section lacks the removed-name answer; no mention of ➖ Remove Warehouse.
  - `docs/DATA_COLLECTIONS.md:350-357` `### Add Warehouse (WH-C1)` "**Approval:** Dual-admin (requester excluded)"; no Remove section.
  - `docs/csv-import-template.md:32` "Use ⚙️ Admin → Manage Warehouses to add one (dual-admin sign-off)" — wrong path (Add Warehouse is its own tile) and a removed store must be named.
  - `docs/OPEN_ITEMS.md:31` lists `wh:` Add Warehouse in a prefix list — add `whr:` only if that list is meant to be complete (it is an APX-5 triage list; leave).
  - No staff PDF guide covers the Warehouses hub (`grep` over `scripts/*.py` → none).

## Edits

21. **S6** `docs/BUSINESS_RULES.md`: new section after `:2104`:

```markdown
## 28 · Removing a warehouse hides it where goods would arrive; nothing is deleted

**Locked 20-Dec-2026 (owner, WH-R1).**

> "I can see only warehouse addition. Can you make an option to remove
> warehouse, making sure that removing warehouse will not have any impact on
> the goods getting deleted or something? Check all the corner cases. Also let
> me know the layout soon."

On the layout and its four points: *"Go with all your recommendations."*
(Two old Add Warehouse requests, Cashmere and Chinos, had been approved by
mistake the day before, and no screen could take a warehouse away.)

- **Nothing is deleted or rewritten.** No Inventory, Transactions, ledger,
  customer, user or catalogue row changes. The Settings list
  `WAREHOUSE_LIST` and the Locations register stay as they are. A removed
  warehouse is ONE mark: its name in Settings `WAREHOUSES_REMOVED`, compared
  without regard to capitals or extra spaces. Who removed it, when and why are
  on the request and in AuditLog. (§14: removal is a status flip.)
- **It disappears only where goods would ARRIVE or a store is ASSIGNED**:
  receiving goods and containers, a transfer's destination, a new employee's or
  customer's store, display units, the warehouse audit, the catalogue places,
  Manage Users. It is never hidden where stock is chosen FROM.
- **History keeps the name.** Past sales, Store Sales, Customer Supplies,
  Supply Details, Stock by shade, the movement ledger, statements and decided
  requests read as before.
- **Refused while the warehouse is in use** — checked when the card is drawn,
  again at Send and again at approval: goods on the shelf or on the road there
  (any row that is not sold), an open transfer from or to it, any waiting
  request that names it (or a waiting request that cannot be read), catalogue
  books counted in the office there, or an employee whose ONLY store it is.
  Employees and customers who have it among several stores are named on the
  card; their records are not changed.
- **Two admins**, for removing and for restoring (§14). The admin who asks is
  the first; one other admin approves. Add Warehouse needs two admins as well
  from this day: an employee's request two, an admin's own one other admin.
- **Restore is the same door** (↩️ Restore a removed warehouse). ➕ Add
  Warehouse for a removed name says it was removed and points to ↩️ Restore,
  so an old waiting Add Warehouse request cannot bring a name back.
- **Goods that come back are accepted.** A return, a sale revert, a restarted
  sale or a rejected transfer puts goods back into the store they came from,
  even a removed one; every admin is told, the store shows on the selling and
  transfer pickers marked `· removed` so the goods can be sold or moved out,
  and 🩺 Data Health (C16) names it every night until they are gone.
- **The cell is a safety valve.** Emptying `WAREHOUSES_REMOVED` by hand
  undoes every removal at once (like every Settings cell, it bypasses the two
  admins: protect it).

Spec: `specs/WH-R1_REMOVE_WAREHOUSE.md`.
```

22. **S6** `docs/BUSINESS_RULES.md` §14: after the "**Two admins, and the gate must be real.**" bullet (ends `never list membership.` `:1388`) add one bullet: `- **A warehouse is removed the same way** — a mark, two admins, reversible; see §28.`
23. **S6** incident log, new last row (before `When an incident spawns a new rule`):
    `| 20-Dec-2026 | Two old Add Warehouse requests (Cashmere, Chinos) had been approved by mistake on 19-Dec and no screen could take a warehouse away. Read from the code: taking a name out of WAREHOUSE_LIST, or closing it in Locations, hides nothing for a store that ever held stock (every picker also reads the stock sheet), and closing it strips its city; Add Warehouse took ONE admin although the screens said two; and a failed Settings read during an Add Warehouse approval would have replaced the whole WAREHOUSE_LIST with the one new name. | §28 (WH-R1), FIX-SETLIST |`
24. **S6** `CLAUDE.md` pending table: new row after `:128`:
    `| **0 — OWNER LIVE CHECK** | **WH-R1 ➖ Remove a warehouse (and ↩️ Restore) SHIPPED <date>** (owner 20-Dec-2026: "make an option to remove warehouse, making sure that removing warehouse will not have any impact on the goods getting deleted or something? Check all the corner cases."; on the layout and its four points: "Go with all your recommendations"). 🏭 Warehouses gains ➖ Remove Warehouse (`whr:`, Railway \`ADMIN_IDS\` admins): pick → the check card (✅ / 🔒 lines) → a reason chip → ✅ Send for approval → ONE other admin approves. **Nothing is deleted**: the name goes into Settings \`WAREHOUSES_REMOVED\` (new key, the only write); \`WAREHOUSE_LIST\`, Locations, Inventory, Users, Customers and the catalogue sheets are not touched. Hidden where goods arrive or a store is assigned; shown \`· removed\` where stock is chosen from; history unchanged. Refused while the store holds any row that is not sold, has an open transfer, is named by a waiting request (or one cannot be read), has catalogue books in the office, or is an employee's only store. Restore = the same door, two admins. Add Warehouse now needs two admins (an admin's own: one other) and answers "was removed — use ↩️ Restore" for a removed name. Goods put back into a removed store (return, revert, restart, rejected transfer) are accepted and every admin is told once; 🩺 Data Health C16 reports live stock at a removed store. Fixed on the way: FIX-SETLIST — a failed Settings read during an Add Warehouse approval no longer rewrites WAREHOUSE_LIST. **Owner: (1) remove Chinos (empty) → the other admin approves → Chinos is gone from 📥 Receive Goods, 🚚 Transfer Stock's destination and Manage Users, and still in Store Sales; (2) try Lagos → refused with its reasons; (3) ↩️ Restore Chinos; (4) protect the Settings cell \`WAREHOUSES_REMOVED\`.** | **Owner** | \`telegram-ops-bot/specs/WH-R1_REMOVE_WAREHOUSE.md\`; \`docs/BUSINESS_RULES.md\` §28; \`src/services/warehouseRegistry.js\`, \`warehouseRemoval.js\`; \`src/flows/warehouseRemoveFlow.js\` |`
25. **S6** `CLAUDE.md` callback registry: new bullet after `:221` (Photo Work):
    `- Remove Warehouse (WH-R1, <date>) rides \`whr:\` — <the verbs exactly as the flow's header comment lists them: open, page, pick, a reason chip, send, restore list, back, cancel>; every tap re-checks Railway \`ADMIN_IDS\`, and the guard is asked again at Send` (copy the verbs from `src/flows/warehouseRemoveFlow.js` at S6; do not invent them now).
26. **S6** `CLAUDE.md` key source files: new row after `:345` (photoWork):
    `| \`src/services/warehouseRegistry.js\` + \`warehouseRemoval.js\` + \`src/flows/warehouseRemoveFlow.js\` | WH-R1 (<date>) — a removed warehouse. \`warehouseRegistry\` is the ONE reader of the mark (Settings \`WAREHOUSES_REMOVED\`): \`key\` (NFC, invisible characters out, spaces collapsed, lower-case — every comparison of a warehouse name for this feature), \`removedSet\` (strict: throws on a failed read), \`isRemoved\`, \`pickable\` (a lenient filter for a screen). The shared readers \`getWarehouses\`, \`listMergedWarehouses\` and \`allPlaces\` are NEVER filtered: a new picker where goods arrive or a store is assigned filters through \`pickable\`; a picker where stock is chosen FROM marks a removed store \`· removed\`. \`warehouseRemoval\`: \`judge\` (the guard, on fresh strict reads), the open-work scan, \`arrivalProblem\` (asked once in \`executeApprovedAction\`: a request that lands goods at, or assigns, a removed store is refused), the two executors, the pair check, and \`tellGoodsBack\` (a return / revert / restart / rejected transfer into a removed store is accepted and every admin told once) |`
27. **S6** `CLAUDE.md` Settings toggles: new row after `:495`:
    `| \`WAREHOUSES_REMOVED\` | blank | WH-R1 — the warehouses that are removed, by name, comma-separated (\`;\` or a new line read too), compared without regard to capitals or spaces. Blank = nothing removed. Written only by the approved ➖ Remove / ↩️ Restore requests (two admins); emptying the cell by hand undoes every removal at once (a safety valve that bypasses the two admins — protect it). Hides a store where goods arrive or a store is assigned; history and selling screens keep it |`
28. **S6** `docs/add-warehouse.md`: "with dual-admin approval" stays but becomes true — add under Flow step 4: "An employee's request needs two admins; an admin's own needs one other admin (WH-R1, add_warehouse ∈ DUAL_ADMIN_ACTIONS)."; Deduplication gains "A name that is REMOVED (Settings `WAREHOUSES_REMOVED`) is refused with 'was removed — use ↩️ Restore' (door and executor)."; new section "## Removing a warehouse" pointing to 🏭 Warehouses → ➖ Remove Warehouse and `specs/WH-R1_REMOVE_WAREHOUSE.md`; Smoke coverage gains S56.
29. **S6** `docs/DATA_COLLECTIONS.md:356` Approval line → "Two admins (an employee's request: two; an admin's own: one other admin; WH-R1)"; add a `### Remove Warehouse (WH-R1)` block in the same shape (What / Who / Entry `whr:` / Lands in: ApprovalQueue + Settings WAREHOUSES_REMOVED + AuditLog / Approval: two admins / fields: warehouse 🟢 tap, reason 🟢 tap).
30. **S6** `docs/csv-import-template.md:32` → "Must already exist and not be removed (`Kano`, `Lagos`, …). Use 🏭 Warehouses → 🏭 Add Warehouse to add one (two admins)."
31. **S6** `specs/WH-R1_REMOVE_WAREHOUSE.md` status line `:3` → "SHIPPED <date> …" plus a §8 "The build" (what each step did, tests, review), house style.

---

# All edits by step

| # | Step | File | Site |
|---|---|---|---|
| 17 | S0 | `scripts/smoke.js` | S16.9 settings stub `getAllStrict` |
| 18 | S1 | `scripts/smoke.js` | S16.7 DUAL + counts |
| — | S1 | `test/unit/risk/evaluate.test.js` | add_warehouse two-admin counts (new asserts) |
| — | S1 | new characterization test | employee Add Warehouse needs A1 + A2 |
| — | S2 | `test/unit/repositories/settingsBlankCells.test.js` | `IN_DEFAULTS.WAREHOUSES_REMOVED: 'blank'` |
| — | S2 | `test/unit/risk/evaluate.test.js` | two new codes in W/A/D + counts |
| 19 | S2 | `scripts/smoke.js` | executor sections that fail after `arrivalProblem` |
| — | S2 | `test/unit/services/inventoryService.addUser.test.js`, `catalogExecutorFields.test.js` | stub `removedSet` / seam (if they fail) |
| — | S2 | `test/unit/scripts/stockWritersScan.test.js` | `READERS` (only if a new inventoryRepository export) |
| 20 | S3 | `scripts/smoke.js` | new `runS56` + registration at `:8609` |
| 1–5 | S5 | `src/services/consistencySentinel.js` | docblock, function, CHECKS, runAll read, `_internals` |
| 6 | S5 | `src/services/warehouseRemoval.js` | `tellGoodsBack` |
| 7–15 | S5 | `src/services/inventoryService.js` | `backTo` decl, six pushes, `revertSaleBundle` `stores`, footer call |
| 16 | S5 | `src/services/transferService.js` | `abortInner` `wentHome` + call |
| — | S5 | `test/unit/services/consistencySentinel.test.js` | ids list + two stubs |
| — | S5 | new `consistencySentinelRemovedStore.test.js`, `warehouseGoodsBack.test.js` (unit), `warehouseGoodsBack.test.js` (characterization) | |
| — | S5 | `scripts/smoke.js` S56 | C16 + `tellGoodsBack(` presence |
| 21–23 | S6 | `docs/BUSINESS_RULES.md` | §28, §14 bullet, log row |
| 24–27 | S6 | `CLAUDE.md` | pending row, `whr:` bullet, key-files row, Settings row |
| 28–31 | S6 | `docs/add-warehouse.md`, `docs/DATA_COLLECTIONS.md`, `docs/csv-import-template.md`, spec | |

---

# Risks and open questions

1. **C16 on an unreadable mark**: recommended = one finding "did not run" (counted 1, nightly DM goes out). Alternative `{count:0}` sends no DM but prints `— 0:` on the tile. Owner-facing wording either way; pick before S5.
2. **The mark read in `runAll` is settled** (does not abort the run) — a deliberate exception to "a failed read aborts". Justified: the mark is not a stock sheet, and aborting would hide 15 checks. The pinned test `consistencySentinelSwitch.test.js:280` still holds (BaleMovements failure still aborts).
3. **`arrivalProblem` reading strictly will break credential-less unit tests and smoke sections** (S14c `:1909`, S19 `:3314`, S38 `:7071`; `inventoryService.addUser.test.js`, `catalogExecutorFields.test.js`). Recommend to the S2 planner: read the mark only when the request names a store, require `warehouseRegistry`/`settingsRepository` at call time, and give `warehouseRegistry` a `_forceRemoved` test seam.
4. **Numeric warehouse names**: `settingsRepository.readFresh` turns a cell that is a number into a Number (`:398`) — a single removed name like `1020` arrives as `1020`. `warehouseRegistry` must `String()` the value before splitting.
5. **Goods-back paths not hooked**: the controller's `/revert_packages` (`telegramController.js:4352-4375`) and the exported `inventoryService.returnThan` / `returnPackage` (`:290`, `:306`). Hooking the first means touching the parked controller; C16 catches both at night. Owner's word if he wants the instant notice there too.
6. **Once per request is in process memory** (`_told`): a second bot process during a deploy could tell twice; the footer runs once per closed request anyway, so the risk is two processes closing the same request, which the executor prevents (status check). Acceptable.
7. **C16 cannot see a row with a warehouse but neither bale number nor design** (`inventoryRepository.getAll` `:179` drops it). Spec §5 corner case — the guard (S2) must count it from a raw read; C16 keeps the shared snapshot. State it in the spec's §8.
8. **QTA-2 restart**: the put-back rows are sold afresh in the same request, so the notice normally says nothing (zero live rows). If the resale skipped some, the notice reports what the store holds NOW, which may include older stock at that store (already in C16). Wording says "now holds", not "came back", for that reason.
9. **The notice counts the whole store's shelf**, not just this request's rows — simpler and what the admin must act on; spec §3 only asks that admins be told.
10. `CLAUDE.md` `whr:` verbs and the pending row's live-check steps depend on S3's final screens; draft marked `<…>` must be filled at S6 from the code.
