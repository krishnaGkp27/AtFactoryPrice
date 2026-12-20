# WH-R1 — Remove a warehouse (and restore it)

**Status: SIGNED OFF 20-Dec-2026 (the owner, on the layout and its four points: "Go with all your recommendations"). Being built on a line of its own on top of the live code; not deployed.**

Owner, 20-Dec-2026, on the 🏭 Warehouses screen (Add Warehouse · Manage Warehouses · Display Units):
"I can see only warehouse addition. Can you make an option to remove warehouse, making sure that
removing warehouse will not have any impact on the goods getting deleted or something? Check all
the corner cases. Also let me know the layout soon."

Background: on 19-Dec-2026 two old `add_warehouse` requests (`Cashmere`, `Chinos`) were approved by
mistake (APR-OLD spec §5); no bot screen removes a warehouse.

## 1. What exists today (read from the code, 20-Dec-2026; the live sheets were not read)

- There is no Warehouses sheet. A warehouse name exists because
  (a) some Inventory row carries it — `inventoryRepository.getWarehouses()` reads EVERY row, sold
  and on-the-road rows included (a row on the road already carries its DESTINATION);
  (b) it is in the Settings CSV `WAREHOUSE_LIST` (written by the approved `add_warehouse`);
  (c) it is a row of the Locations register (`locationService.allPlaces` skips a `closed` row and
  then adds the name back from (a) or (b), without its city and kind).
- Pickers do not share one list. Six sources: all Inventory rows · available rows only ·
  `WAREHOUSE_LIST` · `allPlaces` · Users column I (every user's row feeds the transfer
  DESTINATION list, `transferFlow.showDest`, the typed "to kano" hint and Snap Sale) · others
  (`onboardingStock.stores()`, Settings `BRANCH_WAREHOUSES.<branch>`, CatalogStock rows).
- So taking a name out of `WAREHOUSE_LIST`, or setting Locations `closed`, hides nothing for a
  warehouse that ever held stock, and `closed` would strip the place's city (regions, the bill-check
  skip, the approvals location groups).
- `add_warehouse` and `rename_warehouse` are in `ALWAYS_APPROVAL_ACTIONS` only: ONE approval
  (`requiredAdminApprovals` = 1), although the screens and comments say "dual-admin".
- `rename_warehouse` has no screen and no typed line; only an old queued row could run it. Its
  executor rewrites the warehouse cell of every Inventory row, sold ones included, and nothing else
  (Users I / L, Customers N, Locations, catalogue sheets keep the old name).
- The `add_warehouse` executor reads Settings with `getAll()` (which answers the in-code defaults
  when the read fails) and then writes the whole `WAREHOUSE_LIST` back: a failed read at that
  moment replaces the list with the one new name.
- A sold row keeps the store it was sold from, and a return, a sale revert, a QTA-2 restart or a
  rejected transfer puts goods BACK into that store (rules §6, §6d, §8). A removed store can
  therefore receive goods again at any later date.
- An EMPTY Users column I means "not scoped" in several readers, and an empty Customers column N
  means "offered at every store". Clearing a cell widens access: a removal must never clean them.

## 2. The proposed rule

1. **Nothing is deleted or rewritten.** No Inventory, Transactions, ledger, customer, user or
   catalogue row changes. `WAREHOUSE_LIST` and the Locations register are left as they are.
2. **A removed warehouse is one mark**: Settings `WAREHOUSES_REMOVED` (the names, one key per name:
   NFC, trimmed, spaces collapsed, lower-case). Who, when and why are on the request and in
   AuditLog. One helper reads it (`services/warehouseRegistry`: `key`, `removedSet` strict,
   `isRemoved`, `pickable`). The shared readers (`getWarehouses`, `listMergedWarehouses`,
   `allPlaces`) are never filtered.
3. **Hidden only where goods would ARRIVE or a store is assigned** (list in §4). Never hidden where
   stock is chosen FROM: if goods come back to a removed store (a return, a revert, a rejected
   transfer), they are accepted, the admins are told, the store shows on the source pickers marked
   `· removed` so the goods can be sold or transferred out, and Data Health reports it.
4. **History keeps the name**: sold rows, Store Sales, Customer Supplies, Supply Details, Stock by
   shade, `/movement`, statements, decided requests, Sales Access.
5. **Refused while** (checked at Submit and again at approval, on fresh strict reads; an unreadable
   sheet refuses): any row at the store that is not `sold` (every spelling with the same key) ·
   an open transfer from or to it at any stage (part-delivered included) · any waiting request
   naming it (supply request, sale, return, receive / container upload, bale edit or switch,
   display units, catalogue requests, add user / add contact naming it, add / rename warehouse) ·
   a waiting request that cannot be read · catalogue books counted there.
6. **Two admins**, for remove and for restore (rule §14: removal is a reversible status flip behind
   two admins; RMV-1 is the precedent). New action codes `remove_warehouse`, `restore_warehouse`
   in `WRITE_ACTIONS` + `ALWAYS_APPROVAL_ACTIONS` + `DUAL_ADMIN_ACTIONS`; the executor refuses a
   pair that is not two different `ADMIN_IDS` admins; one open request per name (remove or restore).
7. **Restore is the same door.** ➕ Add Warehouse for a removed name answers "was removed — use
   ↩️ Restore" (door and executor), so an old waiting add request cannot bring a name back.

## 3. The screens (as shown to the owner and signed off, 20-Dec-2026)

The words below are the contract: the tests assert them.

**The Warehouses screen** gains one tile (registry order: Add Warehouse · Manage Warehouses ·
Remove Warehouse · Display Units):

```
🏭 Warehouses
[🏭 Add Warehouse]    [🏭 Manage Warehouses]
[➖ Remove Warehouse] [📐 Display Units]
```

**Pick the warehouse** (each chip shows what it holds on the shelf; two chips a row, eight a page):

```
➖ Remove a warehouse
Nothing is deleted. Goods, sales and reports stay as they are.

[Cashmere · empty]  [Chinos · empty]
[Cashmere Store · 730B]  [IDUMOTA · 201B + 4t]
[↩️ Restore a removed warehouse (1)]
```

**Still in use: refused, with the reasons**

```
➖ Remove Lagos: not possible yet
🔒 102B on the shelf
🔒 3B on the road (transfer 18Dec·02)
🔒 2 waiting requests name it: R-4F72, R-9A01
Move the goods out with 🚚 Transfer Stock and finish these first.
```

**Empty: the check card**

```
➖ Remove Chinos?
✅ No goods on the shelf or on the road
✅ No waiting request names it
✅ No catalogue books
📒 Past sales from it stay in every report
👥 Still pointing at it: 2 employees, 5 customers (their records are not changed)

Why?
[Added by mistake] [Closed] [Duplicate name]
```

A reason chip turns the same card into the send card (`Reason: Added by mistake` in place of
`Why?`, then `[✅ Send for approval]`). A second admin approves.

**Restore** is the same door (`↩️ Restore a removed warehouse (n)`), with the same two admins.
➕ Add Warehouse for a removed name answers that it was removed and points to ↩️ Restore.

The owner's four points, all taken as recommended: (1) two admins for remove and for restore, and
Add Warehouse moves to two admins as well; (2) refused while an employee's ONLY store is the one
being removed; (3) refused while catalogue books are counted there; (4) the protected files: two
new approval types in `risk/evaluate.js`, additions to the main controller for the tile and the
store pickers it draws, one new Settings row, no sheet column.

## 4. Where the mark must be read (from the map)

Pickers and lists (goods arrive, or a store is assigned): `warehouseFlow.listMergedWarehouses`
callers (Manage Warehouses shows removed names apart; Add Employee filters; the add dedup points to
Restore) · `addStockFlow` allowed list, validator, typed new name, `addstock:wh` tap ·
`bulkReceiveFlow.listAllowedWarehouses` · `photoReceiveFlow.listAllowedWarehouses` (and its
single-store default) · `goodsReceiptFlow.listAllWarehouses` + `gr:wh` tap ·
`transferFlow.showDest`, the typed line's destination, `snapSaleFlow.showTransferDest` ·
`unitDisplayFlow` · `warehouseAuditFlow.auditWarehouses` + `auditCountParser` · the controller's
Manage Users store ticks · `userAddFlow.resolveWarehouseChoices` · the Add Contact store step and
🏙 Change store · the catalogue place pickers (supply / loan, return destination, Manage Catalog
Stock add, Catalogue Entry place names) · the web pin endpoint.

Executors and services: `bulk_receive_goods`, `receive_goods`, add stock (refuse a removed
destination) · transfer creation and dispatch (refuse a removed destination) · catalogue return
destination · `add_warehouse` (point to Restore) · returns / reverts / restarts (accept, then tell
the admins).

Left unfiltered: `getWarehouses`, `allPlaces`, Store Sales, Supply Details, Stock by shade, Sales
Access ticks, Stock Overview, `/movement`, the available-only pickers (Supply Request store screen,
Transfer source, Sell Bale, Sell Bundles).

Open-work scan: one pure function over `approvalQueueRepository.getAllPending()` reading every
field a request keeps a store in (`warehouse`, `from`, `to`, `toWarehouse`, `filters.warehouse`,
`items[].warehouse`, `bales[].warehouse`, `returnWarehouse`, `returnItems[].warehouse`,
`inbound[].place`, `warehouses[]`, `stores[]`, `name`, `oldName`, `newName`), modelled on
`baleEditService.requestNamesBale`.

## 5. Corner cases found (each must have a test)

Sold history brings the name back through `getWarehouses` · letter-case and spacing variants of one
name (`LAGOS` / `Lagos`; `canonicalizeWarehouseName` title-cases) · a return or revert long after
the removal · a transfer rejected back to its source · a wizard opened before the removal and
submitted after it · an old button or a typed new-warehouse name · an old waiting `add_warehouse`
for the same name · a person, department or `BRANCH_WAREHOUSES` row whose only store is the removed
one · a linked customer whose source store is derived from their last purchase · catalogue books at
a place with no cloth · a failed read taken for "no stock" · a waiting request whose JSON cannot be
read · an Inventory row with a warehouse but neither bale number nor design (dropped by `getAll`) ·
a status spelled unusually (count every row that is not `sold`) · two admins, never the requester,
never a sole admin · a request left waiting past 14 days (APR-OLD asks; the guards run again).

## 6. Decisions put to the owner

1. Two admins for remove and restore (recommended), and whether Add Warehouse moves to two as well.
2. A person whose only store is the one being removed: refuse until they are reassigned
   (recommended), or list them and go on.
3. Catalogue books counted at the place: refuse (recommended), or list them.
4. The dormant `rename_warehouse` request type: make its executor refuse (recommended).
5. Files that need his word: `risk/evaluate.js` (two action codes), the main controller (the tile,
   its route, the Manage Warehouses screen, the store ticks and store steps it draws), one new
   Settings key. No sheet column.

## 7. The build contract (what the code must do)

Decided by the agent inside the signed-off rule; each is reported to the owner.

**Names.** `warehouseRegistry.key(name)`: NFC, characters that cannot be seen removed, a no-break
space read as a space, trimmed, spaces collapsed, lower-case. Every comparison of a warehouse name
made for this feature uses it.

**The mark.** Settings `WAREHOUSES_REMOVED`: the names, comma-separated (the convention of
`WAREHOUSE_LIST`; a hand edit with `;` or a new line is read too), compared by key. Blank = nothing
is removed. Written only by the two executors, under one lock, after a fresh strict read; a name
holding `,` `;` or a line break cannot be removed by the bot. `WAREHOUSE_LIST`, the Locations
register and every other sheet are not written. Clearing the cell by hand undoes every removal (an
emergency valve; it bypasses the two admins, like every Settings cell).

**Reads.** A screen reads the mark leniently (`settingsRepository.getAll`, 30 s cache; a failed
read shows the name, which loses nothing). The guard, the two executors and the Add Warehouse
dedup read strictly; a read that fails changes nothing and says so.

**Hidden** (goods arrive, or a store is assigned): the list in §4. **Shown and marked `· removed`**
where stock is chosen FROM and the store holds available rows: the Supply Request store chips, the
Transfer Stock source, Sell Bale and Sell Bundles. **Never filtered:** the shared readers and the
history screens.

**The guard** (`warehouseRemoval.judge`), on fresh strict reads, at the check card, at Send and in
the executor (which leaves its own request out):

| Blocks | Line on the card |
|---|---|
| a row at the store (any spelling of the key) whose status is not `sold` | `🔒 102B on the shelf` · `🔒 3B on the road` · `🔒 2 rows with an unusual status` |
| an open transfer from or to it, at any stage | `🔒 Open transfer 18Dec·02` |
| any other waiting request that names it; a waiting request that cannot be read | `🔒 2 waiting requests name it: R-4F72, R-9A01` |
| catalogue books counted IN THE OFFICE there | `🔒 6 catalogue books are counted there` |
| an active employee (not an admin) whose ONLY store it is | `🔒 Musa's only store is Chinos` |

Disclosed, never blocking: past sales (`📒`), employees and customers who have it among several
stores, linked people pinned to it, catalogue books given from there that are still out (they can
be returned to another place: only books in the office can be moved, so only those block), other
spellings of the name.

**The requests.** `remove_warehouse` `{ name, key, reason, reasonCode, facts }` and
`restore_warehouse` `{ name, key }`, raised through `approvalGate.raise`, tap only, asked only by an
admin in Railway `ADMIN_IDS`, in `WRITE_ACTIONS` + `ALWAYS_APPROVAL_ACTIONS` + `DUAL_ADMIN_ACTIONS`.
The asking admin is the first of the two; one OTHER admin approves; the executor refuses a pair
that is not two different `ADMIN_IDS` admins. One open request per name (a remove and a restore of
one name cannot both wait). `add_warehouse` joins `DUAL_ADMIN_ACTIONS` (an employee's request needs
two admins; an admin's own still needs one other admin).

**The executors.** Remove: the pair, then the guard again, then the mark. Restore: the pair, then
the mark taken off. Each is safe to run twice (a name already removed, or already restored, is a
success that writes nothing). After the request is closed every admin is told in one message.

**Every request that would land goods at, or assign, a removed store is refused when it is
approved** (`warehouseRemoval.arrivalProblem`, asked once in `executeApprovedAction` before any
action): container and goods receipts, a new employee's stores, a new customer's store, a catalogue
entry's place, a catalogue return's place, an old Add Warehouse or rename for the name. A return,
a sale revert or a restart is NEVER refused: the goods go back to the store they came from, and
when that store is removed every admin is told. A new transfer to a removed store is refused when
it is raised.

**Data Health** gains one check: live stock (any row that is not `sold`) at a removed warehouse.

**Not changed:** `approvalEvents.js`; any sheet column; the Locations register; what a person's
Users row or a customer's row holds.
