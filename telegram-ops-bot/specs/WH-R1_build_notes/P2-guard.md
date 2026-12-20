# P2 — The guard (`warehouseRemoval.judge`) and its data

Checkout read: `/tmp/claude-0/s/505878056360/scratchpad/wh/telegram-ops-bot` (paths below are relative to it). Every line number was checked in this checkout.

## Facts

### 1. Inventory

- `src/repositories/inventoryRepository.js:172` `async function getAll(fresh = false)`. Cache 5 s (`CACHE_TTL_MS = 5000`, :72); `fresh=true` skips it. The read is `const rows = await sheets.readRange(SHEET, 'A2:W');` (:178), then
  `_allCache = rows.map((r, i) => parseRow(r, i + 2)).filter((r) => r.packageNo || r.design);` (:179).
  - **It drops every row that has neither a bale number (A) nor a design (D)**, whatever its warehouse and status.
  - **A failed read throws.** `sheetsClient.readRange` (:250) is `withRetry(... values.get ...)` and has no catch, so the error goes up to the caller (no empty list, no defaults).
- `parseRow` (:96) is exported (:1546, `parseRow,`). Status is `status: str(r[7]).toLowerCase() || 'available'` (:107): trimmed, lower-cased, and **an EMPTY status cell reads `available`**. Warehouse is `warehouse: str(r[8])` (:108), trimmed only (case and inner spaces are kept).
- `getWarehouses()` (:959): `const all = await getAll(); ... all.forEach((r) => { if (r.warehouse) set.add(r.warehouse); }); return Array.from(set).sort();`. The cache is allowed, sold rows are included, and spellings are not merged. **Not changed.**
- Status values written to Inventory rows: `available`, `sold`, `in_transit`. `with_customer` / `returned` belong to the Samples sheet, not Inventory (`telegramController.js:5304-5305`). Anything else is a hand edit.
- A row on the road carries its DESTINATION. On dispatch: `stockEngine.transition(picked, AVAILABLE, IN_TRANSIT, aj.to, …)` (`transferService.js:1115`, also :1395), and `transitionBales` writes `if (toWarehouse != null) updates.push({ range: \`I${r.rowIndex}\`, values: [[toWarehouse]] });` (`inventoryRepository.js:1382`). A reject sends the rows back to `aj.from` (`transferService.js:1428`, :1918). So an `in_transit` row at store X is goods coming TO X. Goods leaving X are not at X any more, but the open transfer from X names X.
- Holding grammar, `src/services/unitDisplayService.js`:
  - `buildBaleRoster(allRows)` (:256) counts the thans of each bale across every status.
  - `countQty(rows, { holding: true, roster })` (:292): with `holding` the than-store branch is skipped (`const thanSet = byRoster ? new Set() : …`, :297). A bale is `1B` when every than of its roster is among `rows` **in one store** (`const g = opts.holding ? \`${wh}\u0000${k}\` : k;`, :311, with `wh` = the warehouse trimmed and lower-cased). A row with no bale number counts as 1t (:309).
  - `formatQty(rows, opts)` (:330) gives `formatCounts({ ...countQty(rows, opts), empty: opts.empty || '0B' })`, for example `"4B + 21t"`.
  - `createQtyLabeller(allRows)` (:381) is async (it reads Settings for the than-stores), and `holding` ignores what it reads. **The pure guard therefore calls `buildBaleRoster` + `formatQty(..., { holding: true, roster })` directly, with no labeller and no async.**
- No existing reader keeps the dropped rows. `scanUidCells` (:728) reads `A2:R` raw, but only for the id one-offs.

### 2. Transfers

- A transfer is ONE ApprovalQueue row. The action is `transfer_stock` (`transferService.js`, `ACTION`, raised at :296 with `action: ACTION, from, to, … stage: STAGES.REQUESTED`). The stages are `requested` → `admin_review` → `in_transit` (:39). Column E stays `pending` until the transfer is received (`approved`) or declined / reverted (`rejected`). A part-delivered transfer is still `pending`, at stage `in_transit`, with `receivedBales` / `receiptReports`.
- **An open transfer = a pending row whose action is `transfer_stock`, or one of the legacy `transfer_than` / `transfer_package` / `transfer_batch`** (these are still in the executor list, `inventoryService.js` `action === 'transfer_*'`).
- Route fields: `transferRow.route(aj)` (`src/services/transferRow.js:130`) reads `from` and `to || toWarehouse || warehouse` (the legacy rows).
- Short reference: `approvalCards.shortTransferRef(requestId)` (`src/services/approvalCards.js:1552`) turns `TR-20261218-002` into `18Dec·02`, and falls back to `shortRequestRef`.

### 3. Waiting requests

- `approvalQueueRepository.getAllPending()` (`src/repositories/approvalQueueRepository.js:73`): `const rows = await sheets.readRange(SHEET, 'A2:H'); return rows.filter((r) => (r[4] || '').toString().toLowerCase() === 'pending').map((r) => ({ requestId: r[0], ..., actionJSON: safeParse(r[2]), ... }))`.
  - **It is strict: a failed read throws.**
  - Column E is compared lower-cased but NOT trimmed, so a hand-typed `pending ` is not read as waiting. This is older than this feature and is left alone.
  - `safeParse` (:207) is `try { return JSON.parse(str || '{}'); } catch { return {}; }`. **An unreadable ActionJSON comes back as `{}`**: an object with no `action`. A cell holding valid JSON that is not an object (`"5"`, `null`) comes back as that value.
- Short request reference: `approvalCards.shortRequestRef(id)` (:1541) gives `R-` + the first 4 alphanumerics, upper-cased.
- The model to copy: `baleEditService.requestNamesBale(aj, number)` (`src/services/baleEditService.js:342-396`). It is pure, walks named fields of the request, and adds `to` for a `transfer_stock` (:394).
- Action codes that can wait (`approvalGate.raise` call sites, 49 of them, plus the executor branches in `inventoryService.js`). The store fields of each, read from its payload builder:

| Action | Field(s) naming a store | Where |
|---|---|---|
| `transfer_stock` | `from`, `to` | `transferService.js:296` (+41 lines) |
| `transfer_than` / `transfer_package` / `transfer_batch` (legacy) | `from`, `to`, `toWarehouse`, `fromWarehouse`, `warehouse` | `transferRow.route`; executor branches |
| `supply_request` | `warehouse` | `telegramController.js:11846`; `linkedSupplyService.js:87` (the linked person's store, from `myProductsService.sourceWarehouseFor`) |
| `sale_bundle` | `warehouse`, `items[].warehouse` | `bundleSaleService.js:339`; `telegramController.js:7748`; `snapSaleFlow.js:654` |
| `sell_than` / `sell_package` | `warehouse` | `inventoryService.js:203/263`; `snapSaleFlow.js:806` |
| `return_than` | `warehouse` | `telegramController.js:9152` |
| `return_thans` | `warehouse` | `returnFlow.js` `buildActionJSON` (`warehouse: String(session.warehouse || '')`) |
| `return_bundle` | `items[].warehouse`, `stores[]` | `returnBundleFlow.js:226-295` |
| `return_package` (legacy) | `warehouse` | executor branch |
| `receive_goods` | `warehouse` | `goodsReceiptFlow.js:477` |
| `bulk_receive_goods` | `warehouse`, `bales[].warehouse` (staged uploads have `bales: []`, the rows are in the staged file) | `bulkReceiveFlow.js:537`; `photoReceiveFlow.js:969` |
| `edit_bale` / `switch_bales` | `warehouse` | `editBaleFlow.js:911/695` |
| `update_price` | `filters.warehouse` | `telegramController.js:4786` (typed), :9047 (tap) |
| `set_unit_display` | `warehouse` | `unitDisplayFlow.js:127` (`{ action: ACTION, warehouse, mode, mode_before }`) |
| `catalog_supply` / `catalog_loan` | `warehouse` | `catalogFlowController.js:501` |
| `catalog_return` | `returnWarehouse`, `returnItems[].warehouse` | `catalogFlowController.js:801-803` |
| `catalog_entry` | `counts[].place`, `holdings[].place` | `catalogueEntry.js:737-749` `toActionJSON` |
| `add_user` | `warehouses[]` | `userAddFlow.js:689` (+62 lines) |
| `add_contact` | `stores[]` | `telegramController.js:8744` (+82 lines) |
| `add_warehouse` | `name` | `warehouseFlow.js:316` (`{ action: 'add_warehouse', name }`) |
| `rename_warehouse` | `oldName`, `newName` | executor branch only (no screen) |
| `remove_warehouse` / `restore_warehouse` (new) | `name`, `key` | this feature |
| `revert_sale_bundle` | **none** (`saleRefId`, `customer`, `goods`: `saleRevert.js:98-106`) | see Risks |
| `record_office_expense` | `branch` (a CITY, not a store: not read) | `branchOpsService.js:265` |
| All the rest (`request_payment`, `record_payment`, `register_payment_account`, `add_bank`, `remove_bank`, `give_sample`, `design_asset_upload`, `set_design_category`, `merge_customers`, `remove_customer`, `restore_customer`, `update_contact_info`, `add_contact_link`, `register_marketer`, `deactivate_user`, `promote_admin`, `task_reminder_enable`, `set_reminder_config`, `finalize_landed_cost`, `release_backup`) | none | — |

- In this checkout `catalog_entry` keeps its places in `counts[].place` and `holdings[].place`. **`inbound[].place` (spec §4) was not found in this checkout** (it is CAT-L1, not live). The scan reads it anyway, so that code merged later is covered.
- `customer` / `name` in `add_contact` / `give_sample` is a person's name. **`name` is read as a store ONLY for the warehouse actions**, so a customer called "Chinos" never blocks.

### 4. Catalogue books

- CatalogStock header: `'Design', 'CatalogSize', 'Warehouse', 'TotalQty', 'InOfficeQty', 'WithCustomersQty', 'WithMarketersQty', 'UpdatedAt'` (`src/repositories/catalogStockRepository.js:13-16`). There are 8 columns and **no `Load` column in this checkout**.
- Parsed fields: `warehouse: str(r[2])`, `in_office_qty: num(r[4])`, `with_customers_qty: num(r[5])`, `with_marketers_qty: num(r[6])` (:22-33). The loader keeps rows with a design only (`.filter((r) => r.design)`).
- The cache (`ttlCache(10000, …)`) catches a read failure into `failed` (:91-95). `getAllStrict()` (:108) throws `c.failed`. A fresh strict read is `invalidateCache(); await getAllStrict();`, the pattern of `findAllFresh` (:151-154).
- Place comparison: `catalogueKey.norm(v)` = `text(v).toLowerCase().replace(/\s+/g, ' ')`, where `text` removes `\p{Cf}` and trims (`src/utils/catalogueKey.js`). The guard compares with `warehouseRegistry.key` (a superset: it also does NFC and turns a no-break space into a space).

### 5. People

- `usersRepository.getAll()` (`src/repositories/usersRepository.js:110`): a 30 s cache, then `await sheets.readRange(SHEET, 'A2:L')`, with no catch. **It is strict, and a failed read throws.** The fresh form is `usersRepository.invalidateCache()` (exported) followed by `getAll()`. Rows with no `user_id` are dropped.
- Column I: `warehouses: str(r[8]).split(',').map((w) => w.trim()).filter(Boolean)` (:55). Comma only, no key normalisation. Role: `str(r[2]) || 'employee'`. Status: `str(r[5]) || 'active'`. One person may have several rows (re-onboarding appends a row, :126).
- `auth.isActiveRow(u)` = `!!u && String(u.status || 'active').trim().toLowerCase() === 'active' && !!u.user_id` (`src/middlewares/auth.js:46`). `auth.isSheetAdminRow(u)` = `isActiveRow(u) && String(u.role || '').toLowerCase() === 'admin'` (:58). The Railway admins are `config.access.adminIds` (`src/config/index.js:71`).
- Field roles: `fieldRoles.isFieldRole(role)` (`src/services/fieldRoles.js:35`, marketer / salesman). Their My Products view is scoped to Users column I. `userAddFlow` warns: "A marketer/salesman with no warehouse will see no products".
- Departments column G `warehouses` (MG-1, the stores a marketing group draws stock from): `str(r[6]).split(',')…` (`departmentsRepository.js:41`). The ttlCache loader has no catch, so a failure throws. Fresh read: `invalidateCache()` + `getAll()`.
- `BRANCH_WAREHOUSES.<branch>`: read only by `userAddFlow.resolveWarehouseChoices` (:488) to offer stores to a new employee. **When the list for a branch is empty it falls back to the full merged list** (:492-494).

### 6. Customers

- Column N: `stores: parseCsv(r[13])` (`customersRepository.js`). It is a CSV, deduplicated by upper case.
- `getAll()` goes through ttlCache with no catch, so it is strict; fresh = `invalidateCache()` + `getAll()`.
- Dead rows: `HUSK_STATUSES = new Set(['merged', 'rejected', 'inactive'])` and `isHusk` (:101-102), **not exported**. `customerScope.inStore(c, store)` exists (`customerScope.js:31`), but the guard compares by `warehouseRegistry.key`.

### 7. Linked customers and marketers

- The pin is stored in PendingUsers column O `pinned_warehouse` (`pendingUsersRepository.js:88`, `pinned_warehouse: str(r[14])`). It is linked when status = `linked` and `link_type` is customer / marketer (`linkedAccessService.js:28-37`).
- `pendingUsersRepository.getAll()` (:107) is **lenient**: `try { … } catch (_) { return []; }`. `parse` (:68) is not exported. **A strict read must be added** (see Edits).
- With no pin, the source store is the store of the person's LATEST sold row whose `soldTo` is one of their names: `myProductsService.sourceWarehouseFor` (:150-161), whose names are `linkName` plus the linked customer's `name` and `aliases` (`aliasSetFor`, :23; `customerEntity.namesFor` = `[name, ...aliases]`).

## Design

New file `src/services/warehouseRemoval.js` (step S2). Only the guard half is planned here; `arrivalProblem` and apply live in the same file and are planned elsewhere. It needs `warehouseRegistry.key` (S2, the registry plan).

```js
/** Strict fresh reads. Each one throws on failure. */
async function readAll() → {
  inventory: { rows, blank },          // one sheetsClient.readRange('Inventory','A2:W') + inventoryRepository.parseRow
  pending,                             // approvalQueueRepository.getAllPending()
  catalogue,                           // catalogStockRepository.invalidateCache(); getAllStrict()
  users,                               // usersRepository.invalidateCache(); getAll()
  departments,                         // departmentsRepository.invalidateCache(); getAll()
  customers,                           // customersRepository.invalidateCache(); getAll()
  settings,                            // settingsRepository.invalidateCache(); getAllStrict()
  linked,                              // pendingUsersRepository.getAllStrict()   (new)
  adminIds,                            // config.access.adminIds.map(String)
}
```

- Inventory is read ONCE, raw, so the rows `getAll` would drop can be seen. `rows` = the parsed rows with a bale number or a design (the same rows `getAll` keeps). `blank` = the other parsed rows that carry a warehouse.
- The 8 reads run with `Promise.allSettled`. Each rejected one adds its name to `failed`: `Inventory`, `ApprovalQueue`, `CatalogStock`, `Users`, `Departments`, `Customers`, `Settings`, `PendingUsers`.

```js
async function judge(name, { exceptRequestId = '' } = {}) {
  const k = registry.key(name);
  const { data, failed } = await readAllSettled();
  if (failed.length) return unreadableResult(name, k, failed);
  return judgeFrom({ name, key: k, exceptRequestId, ...data });
}

function judgeFrom(data) → {
  ok: boolean, name, key,
  spellings: string[],                 // every distinct spelling seen with this key, other than `name`
  blockers: [{ code, line }],
  notes:    [{ line }],
  facts: { shelf, road, unusualRows, blankRows, transfers, roadTransfers, requests,
           unreadableRequests, booksInOffice, booksOut, onlyStore, employees, customers,
           departments, branchKeys, linkedPinned, linkedLastBought, soldRows, removed },
}
```

`unreadableResult(name, key, failed)` returns `{ ok: false, name, key, spellings: [], failed, blockers: [{ code: 'unreadable', line }], notes: [], facts: null }`.

The line: `⚠️ Could not read the Inventory sheet just now. Nothing was changed. Try again in a moment.` With two sheets it reads `the Inventory and Users sheets`; with three or more, `the Inventory, Users and Customers sheets`.

### The pure half

```js
const K = registry.key;
const at = (w) => K(w) === key;

// 1. Inventory
const here    = rows.filter((r) => at(r.warehouse));
const live    = here.filter((r) => r.status !== 'sold');
const shelf   = live.filter((r) => r.status === 'available');   // an empty status cell reads available (parseRow)
const road    = live.filter((r) => r.status === 'in_transit');
const unusual = live.filter((r) => r.status !== 'available' && r.status !== 'in_transit');
const blankLive = blank.filter((r) => at(r.warehouse) && r.status !== 'sold');
const roster  = unitDisplay.buildBaleRoster(rows);               // EVERY row, every store and status
const asOne   = (rs) => rs.map((r) => ({ ...r, warehouse: key })); // spellings of one store count as one store
const qty     = (rs) => unitDisplay.formatQty(asOne(rs), { holding: true, roster, empty: '' });
facts.shelf = qty(shelf); facts.road = qty(road); facts.soldRows = here.length - live.length;

// 2. Transfers and requests
const TRANSFER = new Set(['transfer_stock', 'transfer_than', 'transfer_package', 'transfer_batch']);
for (const p of pending) {
  if (String(p.requestId) === String(exceptRequestId)) continue;
  const aj = p.actionJSON;
  if (!aj || typeof aj !== 'object' || Array.isArray(aj) || !aj.action) { unreadable.push(p); continue; }
  if (TRANSFER.has(aj.action)) {
    const from = K(aj.from || aj.fromWarehouse), to = K(aj.to || aj.toWarehouse || aj.warehouse);
    if (from === key || to === key) transfers.push({ ref: shortTransferRef(p.requestId), toHere: to === key, onRoad: aj.stage === 'in_transit' });
    continue;
  }
  if (requestNamesStore(aj, key)) requests.push(shortRequestRef(p.requestId));
}
// The road line names the transfers TO this store that are at stage in_transit, but only when there are road rows.
// Every other transfer goes on the "Open transfer" line, so no transfer is named twice.

// 3. Catalogue
const cat = catalogue.filter((r) => at(r.warehouse));
booksInOffice = Σ max(0, in_office_qty); booksOut = Σ max(0, with_customers_qty) + max(0, with_marketers_qty);

// 4. People
const admins = new Set(adminIds);
const byId = group users.filter(auth.isActiveRow) by user_id;
for (const [id, rowsOfId] of byId) {
  if (admins.has(id) || rowsOfId.some(auth.isSheetAdminRow)) continue;   // admins are never scoped
  const keys = new Set(rowsOfId.flatMap((u) => u.warehouses).map(K).filter(Boolean));
  if (!keys.has(key)) continue;
  if (keys.size === 1) onlyStore.push(nameOf(rowsOfId));                  // BLOCKS (field roles included)
  else employees += 1;                                                    // disclosed
}
departments = departments.filter((d) => isActive(d) && d.warehouses.some(at)).length;    // disclosed
branchKeys  = Object.keys(settings).filter((k) => /^BRANCH_WAREHOUSES\./i.test(k)
               && splitCsv(settings[k]).some(at));                                         // disclosed

// 5. Customers
customers = customers.filter((c) => !isHusk(c) && (c.stores || []).some(at)).length;     // disclosed

// 6. Linked people
for (const l of linked.filter(isLinked)) {
  if (str(l.pinned_warehouse)) { if (at(l.pinned_warehouse)) linkedPinned += 1; continue; }
  const names = aliasNames(l, customers);   // link_name + the customer's (by link_id) name + aliases, norm()
  const latest = newest sold row (status sold, soldTo, soldDate) whose norm(soldTo) is in names;
  if (latest && at(latest.warehouse)) linkedLastBought += 1;
}

// 7. Spellings (disclosed): distinct trimmed warehouse texts with this key, from Inventory rows,
//    Settings WAREHOUSE_LIST and CatalogStock, other than `name`.
// 8. removed = registry.removedFrom(settings).has(key)   (fact only; idempotency is the executor's own check)
```

`requestNamesStore(aj, key)` is pure and returns a boolean (`key` is already a key):

```js
const WH_NAME_ACTIONS = new Set(['add_warehouse', 'rename_warehouse', 'remove_warehouse', 'restore_warehouse']);
function requestNamesStore(aj, key) {
  if (!key || !aj || typeof aj !== 'object') return false;
  const K = registry.key;
  const hit = (v) => typeof v === 'string' && K(v) === key;
  const each = (list, f) => (Array.isArray(list) ? list : []).some((x) => x && f(x));
  const strs = (list) => each(list, (x) => (typeof x === 'string' ? hit(x) : hit(x.warehouse) || hit(x.name)));
  return hit(aj.warehouse) || hit(aj.from) || hit(aj.to) || hit(aj.toWarehouse) || hit(aj.fromWarehouse)
    || hit(aj.returnWarehouse)
    || !!(aj.filters && typeof aj.filters === 'object' && hit(aj.filters.warehouse))
    || each(aj.items, (x) => hit(x.warehouse))
    || each(aj.bales, (x) => typeof x === 'object' && hit(x.warehouse))
    || each(aj.returnItems, (x) => hit(x.warehouse))
    || each(aj.counts, (x) => hit(x.place)) || each(aj.holdings, (x) => hit(x.place))
    || each(aj.inbound, (x) => hit(x.place))          // CAT-L1, when merged
    || strs(aj.warehouses) || strs(aj.stores)
    || (WH_NAME_ACTIONS.has(aj.action) && (hit(aj.name) || hit(aj.oldName) || hit(aj.newName) || (aj.key === key)));
}
```

Inside `strs`, an object entry is read through its `warehouse` (or its `name`, a `{name}` object in a store list). This `name` is unrelated to `aj.name`: it is never a customer's name.

### Card words (pure, `cardText(result, { reason })`)

The judge returns plain lines. The door escapes the names for Markdown (or sends plain text). `n(x, one, many)` picks the singular or the plural form. `list(refs)` joins at most 6 references with `, `, then adds `, and N more`.

**Blocker lines, in this order:**

| code | line |
|---|---|
| `shelf` | `🔒 ${facts.shelf} on the shelf` → `🔒 102B on the shelf`, `🔒 201B + 4t on the shelf` |
| `road` | `🔒 ${facts.road} on the road` + ` (transfer 18Dec·02)` / ` (transfers 18Dec·02, 19Dec·01)` when road transfers exist |
| `unusual` | `🔒 1 row with an unusual status` / `🔒 2 rows with an unusual status` |
| `blank` | `🔒 1 row with no bale number or design (row 812)` / `🔒 3 rows with no bale number or design (rows 812, 813 and 900)` (at most 5 row numbers, then `and N more`) |
| `transfer` | `🔒 Open transfer 18Dec·02` / `🔒 Open transfers 18Dec·02, 19Dec·01` (only the transfers not already named on the road line) |
| `requests` | `🔒 1 waiting request names it: R-4F72` / `🔒 2 waiting requests name it: R-4F72, R-9A01` (the count includes the unreadable ones, after the readable ones) |
| `books` | `🔒 1 catalogue book is counted there` / `🔒 6 catalogue books are counted there` |
| `only_store` | one line per person, `🔒 Musa's only store is Chinos` (at most 5, then `🔒 and 3 more people have it as their only store`) |

**Refused card:**

```
➖ Remove ${name}: not possible yet
<blocker lines>
<closing sentence>
```

The closing sentence:
- `acts` = (any of shelf / road / unusual / blank ? `Move the goods out with 🚚 Transfer Stock`) + (books ? `move the catalogue books with 🗂 Manage Catalog Stock`) + (only_store ? `give them another store in 👥 Manage Users`).
- `work` = any of transfer / requests, or road transfers.
- If `acts` is empty: `Finish these first.` Otherwise `acts.join(', ')` + (`work` ? ` and finish these first.` : ` first.`).
- The §3 case gives exactly `Move the goods out with 🚚 Transfer Stock and finish these first.`

**Check card (`ok`):**

```
➖ Remove ${name}?
✅ No goods on the shelf or on the road
✅ No waiting request names it
✅ No catalogue books                         (✅ No catalogue books in the office, when books are out)
📒 Past sales from it stay in every report    (always: the §3 example shows it for Chinos)
📚 3 catalogue books given from here are still out (they can be returned to another place)   (if out > 0; "1 catalogue book … is")
✏️ Also written as: LAGOS                     (if other spellings; at most 4, quoted when a spelling has outer or doubled spaces)
👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)
```

- The `👥` line lists only the non-zero parts, in this order: `N employee(s)`, `N customer(s)`, `N department(s)`, `N linked person/people` (pinned + last bought), `N branch setting(s)`. The whole line is dropped when every part is zero.
- Then a blank line, and `Why?` or `Reason: ${reason}`. The keyboard is the door's.
- The §3 example output is byte-identical to the contract.

**Chip helper:**

`holdingsByStore(rows, blank)` returns `Map key → { shelf, road, liveRows }`, built with the same `qty`.

`chipLabel(name, h)`:
- `${name} · ${h.shelf}` when there is shelf stock,
- else `${name} · ${h.road} on the road`,
- else `${name} · ${liveRows} rows` when only unusual or blank rows are there,
- else `${name} · empty`.

For example `Cashmere Store · 730B` and `Chinos · empty`. The chip screen reads `inventoryRepository.getAll()` leniently (spec §7 Reads): a failed read shows the names with no figure, which loses nothing. The blank rows are then unseen, and the card that follows the chip re-checks strictly.

## Edits

1. **S2 · new `src/services/warehouseRemoval.js`**: `readAll`, `judge`, `judgeFrom`, `requestNamesStore`, `holdingsByStore`, `chipLabel`, `cardText`, `refusedLines`, `checkLines`, `unreadableLine`, `TRANSFER_ACTIONS`, `WH_NAME_ACTIONS`; `_internals` for the tests. Requires: `warehouseRegistry`, `unitDisplayService`, `approvalCards` (`shortRequestRef`, `shortTransferRef`; lazy require, because approvalCards is heavy), `middlewares/auth` (`isActiveRow`, `isSheetAdminRow`), `config`, `utils/text`, and the repositories.

2. **S2 · `src/repositories/pendingUsersRepository.js`**: add `getAllStrict`. The anchor is the existing lenient `getAll`:
   ```js
   async function getAll() {
     try {
       const rows = await sheets.readRange(SHEET, 'A2:O');
   ```
   New, next to it, and add `getAllStrict,` to `module.exports`:
   ```js
   /** WH-R1 — the same rows, but a failed read throws (the warehouse guard must not take "unreadable" for "nobody is linked"). */
   async function getAllStrict() {
     const rows = await sheets.readRange(SHEET, 'A2:O');
     return rows.map((r, i) => parse(r, i + 2)).filter((u) => u.telegram_id);
   }
   ```
   Why: `getAll` answers `[]` on a failed read.

3. **S2 · `src/repositories/customersRepository.js`**: export `isHusk`. The anchor is `getAll, findById, findByName, searchByName,` in `module.exports` (:189). Add `isHusk,` to that line. This is one token; it avoids a second copy of the husk statuses.

4. **S2 · Inventory read in the guard**: no edit to `inventoryRepository`. The guard calls `require('../repositories/sheetsClient').readRange('Inventory', 'A2:W')` and maps it with the exported `inventoryRepository.parseRow`. Why: it is one read that gives both the rows `getAll` keeps and the rows it drops. Fixtures that stub `inventoryRepository.getAll` (for example `test/helpers/transferLooseFixture.js:109`) do not feed it. No guard test uses them; the characterization tests use `fakeSheets`, which serves `readRange`.

5. **S2 · new `test/unit/services/warehouseRemovalGuard.test.js`** (pure `judgeFrom` + `requestNamesStore` + `cardText`), and **new `test/unit/services/warehouseRemovalReads.test.js`** (`judge` against `createFakeSheets` installed with `controllerHarness.installFakeSheets`, with one sheet made to throw).

There are no changes to `approvalEvents.js`, the controller, `evaluate.js` or any sheet.

## Tests

`test/unit/services/warehouseRemovalGuard.test.js`. Every name is made up (`Chinos`, `Store One`, `Musa`, `ABBA`). The helper is `D(over)`, a base data set where everything is empty.

1. `sold-only history: ok, past-sales note, no blockers` (sold rows at Chinos; `facts.soldRows` = 3).
2. `getWarehouses-style history: a sold row of another spelling does not block`.
3. `letter case and spaces: "LAGOS ", "lagos", "Lagos" are one store`: an available row under `LAGOS` blocks the removal of `Lagos`, and `spellings` contains `LAGOS`.
4. `shelf: closed bales read B, an opened bale reads t`: a 5-than bale whole and 4 thans of another → `🔒 1B + 4t on the shelf`. The roster comes from every row, so a bale whose other thans are sold elsewhere reads as t.
5. `shelf: an empty status cell is on the shelf` (rows parsed with `parseRow`, status `''`).
6. `road: rows in_transit at the store, transfer to it at stage in_transit` → `🔒 3B on the road (transfer 18Dec·02)`, and no separate transfer line.
7. `road with no matching transfer` → `🔒 3B on the road`, with no parentheses.
8. `open transfer FROM the store at stage requested blocks` → `🔒 Open transfer 18Dec·02`.
9. `open transfer TO the store at stage admin_review blocks`.
10. `part-delivered transfer (pending, in_transit, receivedBales) blocks both stores`: run for the source and for the destination.
11. `a received (approved) or rejected transfer does not block`: not in pending, so it is absent from the input.
12. `legacy transfer_package with toWarehouse blocks`.
13. `two transfers → plural line` → `🔒 Open transfers 18Dec·02, 19Dec·01`.
14. `unusual status (damaged, "in transit" with a space) blocks` → `🔒 2 rows with an unusual status`; `"Sold "` is sold.
15. `blank-identity row (warehouse, no bale number, no design, not sold) blocks with its row number` → `🔒 1 row with no bale number or design (row 812)`.
16. `blank-identity sold row does not block`.
17. `waiting supply_request names it` → `🔒 1 waiting request names it: R-4F72`.
18. `requestNamesStore: every field of the table` (table-driven: each field from §Facts 3 → true; the same payloads for another store → false).
19. `requestNamesStore: a customer called like the store does not count` (`add_contact {name:'Chinos'}`, `give_sample {customer:'Chinos'}` → false; `add_contact {stores:['Chinos']}` → true).
20. `requestNamesStore: add_warehouse name, rename oldName/newName, restore_warehouse name count`.
21. `a waiting add_warehouse of another spelling ("chinos ") blocks`.
22. `exceptRequestId leaves the request itself out, and only it`: its own remove is excluded; a second remove of the same name blocks.
23. `unreadable ActionJSON ({} from safeParse, or a non-object) blocks and is counted` → `🔒 2 waiting requests name it: R-4F72, R-9A01` (one readable, one `{}`).
24. `revert_sale_bundle does not name a store` (pins the decision; see Risks).
25. `more than 6 references: ", and N more"`.
26. `catalogue books in the office block` → `🔒 6 catalogue books are counted there`; singular `🔒 1 catalogue book is counted there`.
27. `catalogue place "Store  One" with an invisible character matches "Store One"`.
28. `catalogue books only out: not a blocker; note and "in the office" wording`.
29. `catalogue books at a place with no cloth block` (no Inventory row at all).
30. `active employee whose only store it is blocks` → `🔒 Musa's only store is Chinos`.
31. `only store written twice ("Chinos, CHINOS") is still the only store`.
32. `employee with two stores: disclosed, not blocking` → `👥 Still pointing at it: 1 employee …`.
33. `Railway admin (ADMIN_IDS) whose only store it is does not block`.
34. `sheet-role admin whose only store it is does not block`.
35. `inactive employee is ignored`; `a person with an old inactive row and a new active row is judged by the active row`.
36. `marketer (field role) whose only store it is blocks`.
37. `more than 5 only-store people → "🔒 and N more people have it as their only store"`.
38. `department whose warehouses include it: disclosed` (`1 department`).
39. `BRANCH_WAREHOUSES.<branch> listing it: disclosed` (`1 branch setting`), case-insensitive on the key.
40. `customers naming it in column N: counted; merged / inactive / rejected customers are not`.
41. `linked customer pinned to it: counted`.
42. `linked customer with no pin whose last purchase was from it: counted; a later purchase elsewhere: not counted`.
43. `refused card: the §3 example word for word`. Input: 102B on the shelf, 3B on the road with transfer 18Dec·02 at stage in_transit, two waiting requests. Expected output, exactly:
    `➖ Remove Lagos: not possible yet\n🔒 102B on the shelf\n🔒 3B on the road (transfer 18Dec·02)\n🔒 2 waiting requests name it: R-4F72, R-9A01\nMove the goods out with 🚚 Transfer Stock and finish these first.`
44. `check card: the §3 Chinos example word for word` (2 employees with several stores, 5 customers, `Why?`); then the same with `reason: 'Added by mistake'` → `Reason: Added by mistake`.
45. `closing sentence variants` (requests only → `Finish these first.`; books only → `Move the catalogue books with 🗂 Manage Catalog Stock first.`; people + requests).
46. `chipLabel: "Cashmere Store · 730B", "IDUMOTA · 201B + 4t", "Chinos · empty", road-only, unusual-only`.
47. `judgeFrom never throws on missing fields` (rows without `stores` / `warehouses`, `settings` without BRANCH keys).

`test/unit/services/warehouseRemovalReads.test.js` (async `judge` on `createFakeSheets`):

48. `a failed read refuses and names the sheet`. For each of Inventory / ApprovalQueue / CatalogStock / Users / Customers / Settings / PendingUsers in turn, `readRange` for that sheet throws: `ok:false`, `failed` = [that name], one `unreadable` blocker, `facts:null`, and **no "No goods" line**.
49. `two failed reads are named together` (`the Inventory and Users sheets`).
50. `judge reads fresh`: a Users row added to the fake after a first `judge` is seen by the second (the caches are invalidated).
51. `judge end to end on seeded sheets: empty store → ok; one available row → shelf blocker`.

Existing tests: none change. `pendingUsersRepository` and `customersRepository` gain exports only.

## Risks and open questions

- **Rows `getAll` drops**: decided, they BLOCK when they are not sold, on a line of their own with their row numbers (spec §7 has no wording for them; `unusual status` would be false, because their status usually reads `available`). Reported to the owner.
- **A waiting `revert_sale_bundle` does not name its store** (only `saleRefId`). It does not block. If it is approved after the removal, the goods go back to the removed store, and the admins are told (rule §2.3 and the arrival notice, S5). Resolving the sale row to block it instead would need an extra queue lookup per revert. Recommended: leave it as it is.
- **Staged container uploads** (`bales: []`, the rows in the staged file) are seen only through `aj.warehouse`. A multi-store file names only `warehouses[0]`. Older than this feature; acceptable.
- **Departments whose ONLY warehouse it is**: disclosed, not blocked (the spec blocks employees only). A marketing group would draw from nothing. Since the store must already hold no live stock, nothing visible changes. The owner's word is open.
- **`BRANCH_WAREHOUSES` listing only this store**: disclosed. After the S4 filter, the branch list for a new employee is empty and `resolveWarehouseChoices` falls back to the full list, so a new employee is still offered every store. Harmless.
- **Field roles block like employees** (agent's reading of "an active employee (not an admin)"): a marketer whose only store is removed would see no products.
- **Pending column E with a trailing space** is not read as waiting (`getAllPending`). Older than this feature; noted, not changed.
- **Cost**: 8 sheet reads per check card, per Send and per approval (the Inventory read is the largest). This is acceptable for an admin-only, rare action. The chip screen stays on cached reads.
- **The chip label when the store has no shelf stock but has road rows** (`Lagos · 3B on the road`) is beyond the two forms the contract shows. Recommended, because `empty` there would be false.
- Dependency: `warehouseRegistry.key` and `removedFrom(settings)` (or an equivalent that reads the set from a settings map) must be exported by the registry plan. If the registry exposes only `removedSet()` (async), the guard reads `settings.WAREHOUSES_REMOVED` itself through the registry's parser.
