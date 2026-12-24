# WH-R1 — Remove a warehouse (and restore it)

**Status: SHIPPED 20-Dec-2026 (deployed the same day on the owner's word: "Deploy remove warehouse immediately"). Signed off by the owner on 20-Dec-2026 (on the layout and its four points: "Go with all your recommendations"). Built on a line of its own on top of the live code and joined into the session branch; `main` was fast-forwarded to that line, without the catalogue work that is still waiting. Section 8 is the build, section 9 the owner's live check.**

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

## 8. The build (20-Dec-2026)

Built on a line of its own on top of the live code, one commit a step, so that it can go live
without the catalogue work that is still waiting. While it was being built another session put
EDB-4 (a sale entered on the wrong bale) live; the build was moved onto that code and every gate
run again there.

**Deployed on 20-Dec-2026** on the owner's word ("Deploy remove warehouse immediately"): `main` was
fast-forwarded from `fd61e935` to this line. The full gates ran on that code (6,227 tests, smoke
624, lint 0 errors); the commit that went live differs from the gated one only by this note in two
documents. Before the deploy nothing had run on a phone, on live Telegram or on the live sheet.

| Commit | What it does |
|---|---|
| FIX-SETLIST | Found on the way, older than this build. The approvals that rewrite a Settings list (Add Bank, Remove Bank, Add Warehouse, the store rename's mirror, display units) read Settings with the lenient reader, which answers the in-code defaults when the read fails: a failed read at that moment replaced the whole list with the one new entry. Each now reads afresh under one lock per list (`inventoryService.withSettingsList`, `settingsRepository.getAllFresh`) and writes nothing when the read fails. The start-up seed of `BANK_LIST` reads strictly. |
| WH-ADD2 | `add_warehouse` joins `DUAL_ADMIN_ACTIONS`. An employee's request needs two admins; an admin's own needs one other admin. The door's sentence about who approves comes from the gate's own count. |
| WH-R1 (1/5) | `warehouseRegistry` (the mark, the name key, the three read modes), `warehouseRemoval` (the guard, the open-work scan, the arrival check, the two executors, `rejectable`), `warehouseRemovalCards` (every word), the two action codes, the registry entries, the admins' card, the inbox group. |
| WH-R1 (2/5) | The door `warehouseRemoveFlow` (`whr:`), the tile, Manage Warehouses with removed names apart, Add Warehouse's answer for a removed name. |
| WH-R1 (3/5) | The stock doors: Add Stock, container upload, Photo Receive, Receive Goods, the transfer's destination (creation inside the `transfer-create` lock, the dispatch backstop inside the existing locks), Snap Sale, display units, the audit; the `· removed` mark on the source pickers. |
| WH-R1 (4/5) | People, customers and catalogues: Manage Users store ticks, Add Employee, the Add Contact store step and Change store, the catalogue place pickers and Catalogue Entry, the web pin endpoint; the classified list of files that read a store list (smoke S56.8). |
| WH-R1 (5/5) | Goods back at a removed store are told to every admin (`tellGoodsBack`), and Data Health check C16. |
| WH-R1: what the final review found | The points the final review confirmed (section 8.3), each with a test. |
| WH-R1: the last check of the review fixes, and the tests it showed missing | The seven points of the last independent check and the tests the planted faults showed missing (section 8.3). |
| WH-R1: what the check of the last commit found | Three small points and one corner of a request altered by hand (section 8.3). |
| WH-R1: the Add's card stays with the screen that is drawn on it · WH-R1: the catalogue Add ends as it does on the live bot | Two tries at keeping a screen the person opened while ➕ Add was still writing (keep its session; keep its card), each found by the next reader to leave a worse corner. Both were taken out: the Add ends exactly as on the live bot (section 8.3, and 8.1 point 15). |
| FIX-CMSSTALE (three commits) | Found on the way, older than this build and the same on the live bot. The chips of ➕ Add Catalog Stock (design, size, place, quantity, ◀️ Back) acted on whatever session was open: an old quantity chip tapped while 📦 Supply Catalog was open added stock to that screen's design, or wrote a row with no design and no size; an old size, place or Back chip changed that screen's session and drew the Add over its card. The fix is refusals only: a chip acts only on an Add that holds the answers of the steps before it, a design chip does nothing while another screen is open (with no session it starts an Add as before), and the write refuses a session that is not a complete Add (`⚠️ Nothing was added: that button is from an earlier screen. Open ➕ Add Catalog Stock again.`). An ordinary Add reads and writes exactly as before. |
| FIX-CMSSNAP | Found on the way (by a probe, while the last check's point was being closed), older than this build and the same on the live bot. The session store hands out the session object itself, and a chip handler writes onto that object before it saves. A Submit that was still being saved held that object, so ONE tap on a design, size or place chip of an older card changed the row that was then written: 5 tapped for one place went to another place, or to another design, and the result card named that other row. The Submit now works on a copy taken at the tap, so the place that is checked against the removed list is always the place that is written. |
| WH-R1: a tap of the Add that is not taken says so · WH-R1: one answer for one entry, in words that are true in every case | The last independent read of the Add screen found one point worse than the live bot: a second, DIFFERENT entry made while the first was still being saved (another quantity, another place after ◀️ Back, a second Add finished meanwhile) was passed over without a word, where the live bot saves both. It is still not saved, and now says so, once: `⚠️ Not added: 7001 · Big · 10 at Testhouse. It had to wait and was not saved. Open 📋 View stock before you add it again.` An entry that was already answered says nothing more when it is tapped again (section 8.1 point 15). The second commit is what the two readers of the first one found: words that were not true after an unclear write, the same refusal said twice for a double tap, and five untested cases. |

### 8.1 Decided by the agent inside the signed-off rule (say the word for any of them)

1. `rename_warehouse` (no screen raises it; only an old queued row could run it) is refused only
   when it names a removed store. Section 6 point 4 recommended refusing it outright; the owner's
   go was read as covering the layout and its four points, so the narrower reading was built.
2. The goods-back notice and the closing notice go to every admin the bot knows (Railway
   `ADMIN_IDS` and the Users-sheet admins), as the bale-switch notices do. The closing notice skips
   the admin who asked and the admin who approved: each has their own message.
3. A department, or a `BRANCH_WAREHOUSES` setting, whose only store is removed is counted on the
   card and does not block. A marketer or salesman whose only store it is blocks like an employee.
4. A waiting sale revert never blocks a removal: its goods go back, are accepted, and the admins
   are told.
5. A store that has catalogue books still OUT with customers or marketers can be removed (they can
   be returned to another place); only books counted in the office block.
6. The warehouse audit hides a removed store even when goods came back to it: they are sold,
   moved out, or the store is restored first.
7. The Supply Catalog and Loan to Marketer place steps hide a removed place (the spec named the
   return destination, Manage Catalog Stock and Catalogue Entry).
8. A person whose stores are ALL removed is offered no store (Add Contact places the customer
   later; the catalogue hand-out says `No place of yours is open. Ask an admin to give you a store
   in 👥 Manage Users.`), never every store.
9. `src/events/approvalEvents.js` and `src/services/myProductsService.js` are not changed. A
   refusal at approval therefore reads under the generic line `⚠️ Approved but execution failed:`
   and the request stays waiting; what a linked customer or marketer sees is unchanged.
10. 👥 Manage Users → 💾 Save does not save a list in which every store left is a removed one
    (`⚠️ Nothing was saved: every store left on this list was removed. Tick a store that is in use,
    or untick the removed one as well.`). It is the removal's own rule (never an employee whose
    only store is removed) seen from the other side. An empty list is saved as before.
11. A than added with ✏️ Edit Bale to a bale of a removed store (possible once every than of that
    bale is sold) is accepted like any goods that come back, and every admin is told at once.
12. The typed transfer line `Transfer … to <store>`: a removed store is taken out before the one
    match is preselected; when the words typed ARE a removed store's name, no other store is
    preselected in its place and the card says `🔒 <name> was removed. Pick another destination.`
13. An Approve that finds the name already in the request's end state (an earlier run of the same
    request wrote the mark and its status write failed; or the cell was edited by hand) closes the
    request in the ordinary words and tells the admins; the guard and the pair check are not run
    again on that path, and the stamp and the audit line carry `markFound`. Running the guard there
    could leave a request that can be neither approved (goods are back) nor rejected (the mark is
    written). Whether a request can be REJECTED is decided on the mark as it reads at that moment,
    never on the request's own stamp: while its change is in force it cannot be rejected (✅ Approve
    closes it); once the mark was put back by hand it can. A list that cannot be read refuses the
    reject. A request whose stored name and key differ (the queue cell was altered by hand) is
    refused by ✅ Approve with the words "Reject it", and its reject is never refused.
14. A Settings entry that reads `0`, `off` or `none` names nothing, and a warehouse so named is
    not removed by the bot.
15. 🗂 Manage Catalog Stock → ➕ Add: every Add carries an id of its own, and a Submit saves what
    its card showed when it was tapped. Of two entries that overlap the first is saved and one that
    waited behind it is not (the live bot saved both, so a double tap counted twice there). When it
    is an entry that was already answered (saved, warned about as unclear, or told), tapped again,
    it says nothing more: one answer for one entry, however often it is tapped. Any other entry
    that is not taken (another quantity, another place, size or design, a second Add finished
    meanwhile, an Add the person left while the tap waited) is told, once, in plain text:
    `⚠️ Not added: <design> · <size> · <quantity> at <place>. It had to wait and was not saved.
    Open 📋 View stock before you add it again.` The words say only what is true in every one of
    those cases, and never "add it again" without looking: an earlier entry may be in the sheet.
    After a write whose answer is unclear the Add takes a new id, so only a deliberate new tap
    tries again. The Add ENDS as it does on the live bot: once its row is written the session in
    the store is closed and the Add's card comes down, also when the person opened another screen
    while the row was being written (that screen is closed with it). Keeping that screen was tried
    twice during the review and taken out both times: the Add's chips carry no mark of the Add they
    belong to, so a kept screen meant either a session with no card or a card left with live chips.
16. After ✅ Send for approval whose answer was lost, the door says what is known (`It is not
    known whether it was sent … Tap ✅ Send for approval again: it will not be sent twice.`). A
    second Send finds the first request by its id and raises nothing new; a reason changed in
    between is taken only when the queue shows that no request was written; when the request was
    decided meanwhile the tap is answered with what happened (`R-XXXX was already sent with the
    reason "Added by mistake" and is rejected. To ask again, tap ❌ Cancel and open ➖ Remove
    Warehouse again.`); ❌ Cancel names the request that is waiting.

### 8.2 Known limits (none loses goods, stock or a record)

- A removal hides a store on a screen within 30 seconds (the Settings cache). In that window, or
  while the Settings sheet cannot be read, a transfer ORDER to a removed store can still be raised;
  its dispatch asks again on the list the bot last read, and a receipt is never refused (the admins
  are told, and C16 reports it).
- Emptying or editing the `WAREHOUSES_REMOVED` cell by hand bypasses the two admins: protect it.
- `Kano-office` and `Kano office` are two names, and so is a full-width spelling of a name. A name
  with `,` `;` or a line break, one that reads as a number (`007`), or `0` / `off` / `none`, is not
  removed by the bot.
- The pick list is every store the stock sheet, `WAREHOUSE_LIST` or the Locations register names.
  A name that exists only on a person's row, or only as a catalogue place, is not listed.
- Goods put back by the admin's typed `/revert_packages` (it has no request behind it) get no
  instant notice; C16 names the store that night.
- C16 does not see a row that has neither a bale number nor a design (the nightly snapshot leaves
  such rows out); the removal guard does count them.
- While the Settings sheet cannot be read and the bot holds no recent copy of it, an approval that
  would land goods at a store, 🏙 Change store, ➕ Add in Manage Catalog Stock and a 💾 Save in
  👥 Manage Users that adds a store are refused (`… could not be read just now` /
  `… could not be checked just now`), also when nothing is removed.
- 👥 Manage Users → 💾 Save: the refusal of a list in which every store left is removed also stops
  a Save that changes nothing. Older and unchanged: a fast double tap of Save writes the same list
  twice and answers twice, and a Users write that fails is not said to the admin (the Save button
  stays, the list is as it was).
- After a Send whose answer was lost, an admin who goes back to the list and picks the same
  warehouse is shown the request that is waiting; the other admins then reach it through
  🛂 Approvals, the hourly reminder or 🔔 Remind approvers, not through a second message.
- A Send whose answer was lost and whose row reaches the sheet only after the bot looked for it
  could leave two waiting requests for one name (worked out from the code, not seen in a run).
  Each then refuses the other at approval: reject one.
- Within one ➕ Add of Manage Catalog Stock, a quantity tapped while the bot is still saving and
  then changed (⬅ Back, another place, another quantity) saves the FIRST entry; the later one is
  not saved and the bot says so (`⚠️ Not added: …`): it is entered again. The live bot saves both.
  The same holds for a second Add finished on another card while the first is being saved, and for
  a tap that waited (another admin was saving, or a removal was being approved) while the person
  left the Add: that card is left on screen and its buttons do nothing more.
- The same design, size, place and quantity entered AGAIN on purpose while the first is still being
  saved (through ◀️ Back and back again, or typed with ✏️ Custom) is taken for the same Submit
  tapped twice: one row is saved, the result card says so, and nothing more is said (the live bot
  adds both). A number typed for ✏️ Custom after an earlier tap of the same Add was saved goes to
  the bot's ordinary typed reader, because the Add is closed by then (the same on the live bot).
- Older, the same before this build: a catalogue stock write that THROWS (not a refusal the bot
  reads) leaves that tap unanswered, and a tap waiting behind it then writes. And a typed design
  that holds `*`, `[` or a backtick makes Telegram refuse the Add's own cards (the row is still
  written); the new refusal is plain text and is delivered.
- Older, the same on the live bot: an ➕ Add whose write finishes after the person opened another
  screen closes that screen (its session; and its card when it was drawn on the Add's message).
  And the Add's chips carry no mark of the Add they belong to: a chip on an Add card that was left
  on screen (Telegram does not delete a message older than 48 hours; an Add started by a design
  chip after its session ran out is sent as new cards) acts on the Add that is open now, once that
  Add has reached the chip's step. FIX-CMSSTALE closes the case of ANOTHER screen being open; a
  mark on the chips is the full cure and was not built.
- A name typed into the `WAREHOUSES_REMOVED` cell by hand while a removal of that name waits makes
  the next ✅ Approve close that request as removed without the guard (the audit line says
  `markFound`); until then the request cannot be rejected.
- One-store shortcuts (a person with one store in the Supply Request or Sell Bundles) open a
  removed store that holds goods without the `· removed` mark.
- A checklist audit already open on a store when it is removed can still record its counts.
- A person who is re-activated, or changed from admin to employee, after their only store was
  removed has no store in use until an admin gives one in 👥 Manage Users.
- A linked customer's or marketer's own screens (`myProductsService`, deliberately not changed)
  can still take a removed store that holds goods as the source of a request; the request is then
  handled like any other for that store.
- A sale from goods that came back to a removed store stamps the buyer's stores with that name
  (it is history: the sale did happen there).
- A removed store drops out of 🏬 Store Sales once the goods that were returned to it have been
  moved out and it has no other sold row (a returned than leaves its sale day, as it always did).
- With ONE admin in Railway `ADMIN_IDS` and another person who is an admin only on the Users
  sheet, a request that needs two admins can never be completed (the count includes the sheet
  admin, only a Railway admin can approve). Older than this build and the same for every
  two-admin request; with two Railway admins it does not arise. It belongs to the open ruling of
  19-Dec-2026 on what a sheet-role admin may do.
- The status cards count the admins of Railway `ADMIN_IDS`; the sentence on the Add Warehouse door
  counts the Users-sheet admins too, as the deciding gate does. With such a person on the sheet the
  two can read differently (the same open ruling).
- The typed `add_bank` / `remove_bank` lines in the main controller still read the list leniently
  (FIX-SETLIST closed the approvals; a task for the three remaining lists is noted).
- 🩺 Data Health reads `Running 16` and lists C16 even when nothing is removed, and Manage
  Warehouses gained its Remove button: the two screens that are not byte for byte as before.

### 8.3 Checked

Gates on the build line: 6227 tests pass, smoke 624, lint 0 errors (6295 tests on the session
branch, which also holds the waiting catalogue work). Everything ran on stand-ins for Telegram, the
sheets and the database: **nothing has run on a phone, on live Telegram or on the live sheet.**

- **Before any code** the build plan (six area plans) was attacked by two reviewers, one for safety
  and one for completeness: 34 points, 8 of them major, all in the plan (three different shapes of
  the guard's answer between the plans; an employee's "only store" counted stores that were already
  removed; the card's words had two owners). All were adopted into the plan the build was typed from.
- **The finished build** was read in seven areas (the write and its locks; the door; the store
  pickers; goods back and Data Health; the interplay with the other request types; the owner's
  story played end to end; faults planted to test the tests), each finding attacked by a second
  reader: **no major fault**, 19 minor points, 20 notes, 2 refuted. In the played story Inventory, Transactions, Users,
  Customers, CatalogStock, Locations and `WAREHOUSE_LIST` were identical cell for cell before and
  after a removal and a restore; the only writes were the mark, the request and the audit line.
- **Planted faults:** 247 single faults in the new code, 233 caught by a test. Of the 14 left, 4
  showed a missing test (the guard's admin list; a failed Settings read on the restore path; the
  gate's refusal of a second request for one name; a button condition that can never be false,
  which was taken out), each closed; 10 cannot change an outcome.
- **What the review found and what was done** (each with a test): a removal whose mark was written
  while its request stayed open could be neither approved nor rejected once its asker had left the
  admin list (an Approve that finds the end state closes the request first); two screens that write a
  store with no approval could land between a removal's check and its mark (they now run under the
  removal's lock, with no Telegram call inside it); the door said "Nothing was sent" after a Send
  whose answer was lost; a than added with ✏️ Edit Bale to a removed store was not told; a few
  messages printed a store name unescaped; smaller wording points. Three fixers on separate files,
  each followed by an independent checker in its own copy, closed 17 points; the checkers found 2
  more (Cancel after a lost Send; a reason changed after it), closed too.
- **The last independent check** (two fresh readers on the fixed code): no major fault, 7 minor
  points (the ➕ Add double tap; a stamped request whose mark was put back by hand; the typed
  transfer line when the removed store is not among the candidates; a false alert after a Send that
  wrote nothing; three untested branches). All closed; every new test was seen to fail with its
  fault planted.
- **The check of that last commit** (one more reader, in its own copy; 17 faults planted, 13
  caught, 3 of the 4 left unable to change an outcome): no major fault, 3 minor points and 4 notes.
  Closed with tests: a new reason picked after a lost Send whose request had been DECIDED meanwhile
  was answered with "ask another admin to reject it"; the unclear-write half of the ➕ Add double
  tap had no test; ➕ Add closed whatever session was open when its write finished, also another
  screen's (older than this build, the same on the live bot); a request altered by hand whose mark
  was in its end state could be neither approved nor rejected. Eight faults planted in those last
  lines were all caught by the new tests. Two notes are recorded as limits in 8.2.
- **Two more readers, on the catalogue ➕ Add screen alone.** The rounds above had brought two
  changes to how ➕ Add ends when the person opens another screen while its row is being written.
  The first reader found that keeping that screen's session while the Add's card came down left a
  session with no card. The fix for that, and the first version of FIX-CMSSTALE (found on the
  way: an old chip of ➕ Add acted on whatever session was open), were read by a second reader, who
  found one major fault before anything was live (an old design chip started an Add tied to no
  message, whose cards stayed on screen with live chips that later added to another Add) and one
  minor (the Add's own card could stay with live chips). Both tries were taken out: the Add ends
  exactly as on the live bot, and FIX-CMSSTALE refuses and does nothing else.
- **That screen against the live code, by trace through the real controller:** 15 of 16 ordinary
  ways through the Add read the same call for call (Telegram calls, the session after each step,
  the stock rows; the Add's own id aside), and the sixteenth is an intended refusal (a quantity
  chip tapped before the place is chosen wrote a row with an empty place on the live code). All 9
  cases in which the write finishes late read the same but for one refused chip. In 59 old-chip
  cases the new code writes nothing and touches no other screen's session or card; the live code
  wrote stock in ten of them (in six it added to another screen's design, in three it wrote a row
  with an empty design, size or place, in one an old design chip took another screen over and the
  Add then ran on it). Tests: nine in `cmsStaleChips.test.js`, the ending pinned in
  `whrCatalogueDoors.test.js`; 13 + 6 faults planted in those lines, all caught.
- **One reader on the whole change to that screen against the live code** (in its own copy; 35
  faults planted, 27 applied, 25 caught, and the 2 left need a blank or empty answer that no
  ordinary path produces): no major fault, one minor point WORSE than the live bot and four notes.
  The point: a Submit that had to wait and then found its Add gone was passed over without a word.
  That is right for the same Submit tapped twice, but it also swallowed a different entry (another
  quantity, another place after ◀️ Back, a second Add finished on another card, a tap that waited
  for the removal's lock while the person left the Add), where the live bot saves both. Closed:
  such an entry is still not saved (a double tap must not count twice) and is now told, in plain
  text; the same Submit tapped twice stays silent. Six tests; 18 faults planted in those lines,
  all caught.
- **FIX-CMSSNAP, found by a probe while that point was being closed** (older than this build; the
  probe was run on the live code and showed the same): one tap on a design, size or place chip of
  an older card, made while an entry was still being saved, changed the row that was then written,
  because the waiting Submit and the next chip handler shared one session object. The Submit now
  works on a copy taken at the tap. Four tests in `cmsSaveInProgress.test.js`; with the copy taken
  out three of them fail.
- **Two last readers on those two commits**, each in its own copy. One tried interleavings: 19
  scenarios with two admins, holding either lock, run on the new code, the code before it and the
  live code. No fault: nothing was written that the tapped card did not show, no entry was lost
  without a word, no refusal named an entry that was saved, every lock was released, and the
  memory never silenced an unrelated later tap. The other read the tests and the words (31 faults
  planted): no fault in the code, one minor point in the words (after a warning about an unclear
  write, "the screen changed … add it again" was not true and stood beside "BEFORE adding again"),
  the same refusal said twice for a double tap that waited while the person left, and three
  planted faults that change a message and were caught by no test. Closed in one commit: the
  refusal now reads `⚠️ Not added: 7001 · Big · 10 at Testhouse. It had to wait and was not saved.
  Open 📋 View stock before you add it again.`, which is true in every case it can appear in; an
  entry is answered once however often it is tapped; five cases were added (three taps; three
  different entries and their repeats; two taps that waited while the person left; a chip of an
  older card tapped while two entries wait, for the words and for who is told; a design with an
  underscore on the strict bot). 28 faults planted in the final lines, all caught.
- **The final tip against the tip the earlier readers had read, by trace:** the 16 ordinary ways,
  the 59 old-button cases, the left-over-card case and the 9 slow-write cases read the same call
  for call; in 12 overlapping-tap and unclear-write cases the only differences are the four new
  refusals. That last commit was checked by its tests, the planted faults and these traces, not by
  another reader.

## 9. The owner's live check

1. 🏭 Warehouses → ➖ Remove Warehouse. Every warehouse is a chip with what it holds.
2. Tap a warehouse that has goods (Lagos). The card says `not possible yet` and why. Nothing changed.
3. Tap `Cashmere` (added by mistake on 19-Dec). The check card lists what was checked. Tap
   `Added by mistake`, then ✅ Send for approval. Your own ✅ Approve is refused: one OTHER admin
   approves.
4. The other admin approves. Then: 🏭 Manage Warehouses lists `Cashmere` under Removed; it is gone
   from the store list of 📥 Receive Goods and from a transfer's destination; 🏬 Store Sales and the
   other reports read as before; the Settings sheet has the row `WAREHOUSES_REMOVED` = `Cashmere`.
   Protect that cell (Data → Protect sheets and ranges).
5. ➕ Add Warehouse → type `Cashmere`. The bot says it was removed and points to ↩️ Restore.
6. ➖ Remove Warehouse → ↩️ Restore a removed warehouse → `Cashmere` → ✅ Send for approval → the
   other admin approves. It is back everywhere. Remove it again if it was a mistake, and `Chinos`.
7. From an employee's phone ask for a new warehouse (📥 Receive Goods → ➕ New warehouse): it now
   needs two admins.
