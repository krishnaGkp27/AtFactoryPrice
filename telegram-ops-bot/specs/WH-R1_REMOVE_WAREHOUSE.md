# WH-R1 — Remove a warehouse (and restore it)

**Status: PROPOSAL, 20-Dec-2026. Nothing is built. The layout was shown to the owner the same day; build only on his go.**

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

## 3. The screens (as shown to the owner)

See the chat of 20-Dec-2026; the layout is copied into §3 when the owner signs it off.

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
