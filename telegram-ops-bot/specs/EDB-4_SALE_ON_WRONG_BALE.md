# EDB-4 — A sale entered on the wrong bale: one step inside ✏️ Edit Bale

**Status: SIGNED OFF 20-Dec-2026 and being built (section 13).** The owner
asked for the door, was sent the understanding of section 3, the rule of
section 4 in short and the layout of section 13, and answered "Go ahead with
the build and deploy". Sections 1 to 12 are the proposal as it was written
before the sign-off; where section 13 differs, section 13 stands.

Everything in section 9 was run OFFLINE on a prototype in a scratch copy of the
deployed code (`origin/main` `fec4d2cf`), on fake sheets with made-up rows. The
live sheet was not read. Nothing has run on a phone.

---

## 1. The owner's words

20-Dec-2026, on the Stock by shade card of 9043-B at Kano office (available:
one bale, `6148`; sold: four lines, each `6147 (1t)`):

> "I want to change the bail number 6147 to the bail number 6148 since the bail
> which was selected to sell was incorrect, so I need to swap it."

After the analysis of the routes that exist (three number corrections through
a spare number; a hand edit of two tabs) and the offer of a one-step door:

> "Yes, please make a one-step door for "sale entered on the wrong bail,"
> through which I can replace the bail number exactly. Everything else takes
> place by itself(internally) with proper logging. Please make these changes as
> soon as possible. Please make sure that the bill, which will be changed to
> the final bill number, must be available. Pertaining to this condition, you
> can make changes to this one door. Let me know your understanding and final
> conclusion before implementation."

Read as ("bill" = bale): the door lives in ✏️ Edit Bale and is typed
`6147 to 6148`; the bale that carries the FINAL number (6148) must be
available; everything else is internal and logged. His reading of "available"
is stated back to him in section 3 for him to confirm.

## 2. The case, and why neither existing door takes it

Two bales of one design, shade and container in one store. Staff opened the
bale LABELLED 6148 and sold from it, and each sale was entered on 6147.

| | On record | In the store |
|---|---|---|
| W = 6147 (typed first) | thans sold, to named customers on named days | sealed, whole |
| R = 6148 (the final number) | whole, on the shelf | opened, sold from |

The labels and the packing recorded under each number (thans, lengths) are
right. The SALE facts sit on the wrong number.

- **EDB-2 (number correction)** refuses: the new number must be on no row.
- **EDB-3 (switch)** refuses: "A switch is not possible: a than of 6147 was
  sold." Its rule is that what happened to a bale stays with its printed
  number, so a pair with a sold than is not switched. Its spec (section 11)
  left this case for the owner's rule.

This door is that rule: the one correction that says a sale was recorded on
the wrong printed number.

## 3. The understanding sent to the owner

- **What he types:** `6147 to 6148` in ✏️ Edit Bale. No new tile or button.
  Today the line is refused; it will open the card of section 7.
- **His condition:** 6148 must be available, read as: every than of 6148 is on
  the shelf in that store, nothing was ever sold from it on record, nothing of
  it is on the road, and no waiting request names it.
- **The result:** every sale recorded on 6147 is recorded on 6148, with the
  same customer, date, yards and rate. 6147 reads whole and on the shelf.
- **One photo:** bale 6147, still packed, with its label.
- **Two admins:** one asks, a different one approves. Both bales are held
  until the request is decided.
- **One write, logged.** Invoices, balances, payments and stock totals do not
  change.

## 4. The rule

Checked when the line is typed, at Send, and again at approval on fresh reads.
All of it must hold; otherwise ONE line says why and nothing is raised or
written.

1. **R is available (the owner's condition).** R is ONE bale; every than of it
   is on the shelf, in one store; nothing was ever sold from it on record (no
   sold row, no buyer, and no `sale` / `return` / `correction` / `restart` row
   in its history as read today); nothing of it is on the road.
2. **W has a sale to move.** W is ONE bale; at least one than of it is sold;
   every other than of it is on the shelf; nothing of it is on the road. W's
   own earlier returns do not stop the door (its whole sale history follows the
   sales, section 6).
3. **The two bales are recorded alike.** Every row of both is in one store (the
   sold rows' store cell included); one design; one container, not empty; one
   receipt (with no receipt named, one received date); one indent and one CS
   number.
4. **Each sold than has its partner.** For every sold than k of W, R has a than
   k, with the same shade (`shadeWords.sameShade`) and the same length. No than
   number is on two rows of either bale.
5. **Nothing else is in flight.** No waiting request and no open transfer names
   either bale (a transfer names its bales at its source and its destination).
6. **Two admins.** Asked by an id of Railway `ADMIN_IDS`; approved by a
   DIFFERENT id of that list.

The door moves EVERY sold than of W. There is no picking of single sales: a
history row carries no than number, so a bale's sale history can only follow
as a whole. The photo of W still packed is the proof that none of W's sales
was a real sale of W.

When R has more thans than W sold, the rest stay on the shelf under R, and the
card names them (`6148 · 4 thans sold · 1 than on the shelf (than 5 · 30 yd)`).
The sheet claims those thans today already; the card makes the admin look.

### Refusal lines (for the admin)

| Case | Line |
|---|---|
| Nothing of W is sold | `Nothing of 6147 was sold. To exchange two untouched bales, the switch is offered.` |
| A than of R is sold, or R was sold from on record | `6148 must be whole on the shelf with nothing ever sold from it. A than of 6148 is sold.` / `… A sale of 6148 is on record.` |
| A than of either is on the road, or an open transfer names it | `Not possible yet: bale 6148 is on the road (transfer 12Dec·03). Do it after the transfer is received.` |
| W sold a than number R does not have | `6147/5 was sold and 6148 has no than 5. Each sold than needs the same than number in 6148.` |
| Lengths differ in a pair | `6147/2 was sold as 30 yd and 6148/2 is 28 yd. The thans must be the same length.` |
| Shades differ in a pair | `6147/2 is shade 9 and 6148/2 is shade 7. The thans must be the same shade.` |
| Rows in two stores | `6147 has thans in two stores (Kano office, Lagos). Both bales must be wholly in one store.` |
| Design, container or receipt differs | `6147 is from Feb26 and 6148 from Mar26. Both bales must be from one container and one receipt.` |
| Indent or CS number differs | `6147 and 6148 have different indents (ST/1400, ST/1401). Correct the indent in ✏️ Edit Bale first.` |
| A than number twice in a bale | `6148 lists than 3 twice. This door needs each than once.` |
| No container on record | `6147 has no container on record. Set the container first.` |
| A number is two bales | `Two bales on the shelf carry the number 6148 (Kano office, Lagos). It needs one bale on each number.` |
| A waiting request names either | `Not possible yet: request R-4F72 (sale) is waiting and names bale 6148. Decide it first.` |
| Not on the admin list | the EDB-3 line (`NOT_ON_LIST`) |

A message to store staff never speaks of the sheet (the owner's direction of
15-Dec-2026). These lines are for the admin who typed the line.

## 5. What one approval writes

ONE `sheetsClient.atomicWrite`, all or nothing:

1. **Inventory:** for each pair (sold row W/k, shelf row R/k), column A of the
   two rows is exchanged, each number copied in the form the other bale stores
   it (`baleSwitch.storedForms`); the updated-at cell of those rows is stamped.
   No other cell. No row is added, moved or removed. The sold rows keep their
   buyer, sale day, rate stamp and row id, so they now read as R's.
2. **BaleMovements:** two rows of a new kind, working name `salemove`, and the
   Current flag taken down on the older rows of the two identities
   (section 6).
3. **AuditLog:** one line (`move_bale_sales`) with the request, both numbers,
   the store, every pair by row and row id, the photo, and both admins.
4. **The request's own mark** (`actionJSON.apply.doneAt` and a token), so a
   second Approve finds that it already ran.

No write to Transactions, the ledger, Invoices or any customer record.

## 6. The history link

Old history rows are never rewritten (rule 6d). The correction is one more
row, as for a number correction, but only the SALE history follows it.

| Row | BaleNo | Thans | FromState = ToState | Kind | Ref | User | Current |
|---|---|---|---|---|---|---|---|
| for R | 6148 | pairs | R's state after | `salemove` | `was 6147 @ Kano office` | `approval:<request>` | YES |
| for W | 6147 | pairs | `available @ <store>` | `salemove` | `sales to 6148 \| 4t` | `approval:<request>` | YES |

- The row for R is a step that `baleRenumber.resolver` follows ONLY for history
  rows of the sale family (`sale`, `return`, `correction`, `restart`) and for
  lookups about a decided SALE record (`locate`, `currentNumberFor`,
  `successors`). Older sale rows that name 6147 are read as 6148's.
- The step is **store-scoped** (`@ <store>`, the form `parseRef` already
  reads), so a bale with the same number in another store is never reached.
- The row for W does not read as `was …`: no reader follows it.
- W's other history (transfers, edits, switch rows) stays with W.
- Current flags are taken down by EXACT identity (design, number, container as
  written or as resolved, in that store), never by the loose match that lets an
  empty container stand for any.
- The extension is additive: with no row of the new kind in the log, every
  reader behaves exactly as today.

The change to `baleRenumber.js`, as run in the prototype (22 lines added, 6
changed; the store scope of the step is the Ref's own, no code):

```diff
 const KIND = 'renumber';
+const SALE_MOVE_KIND = 'salemove';
+const SALE_FAMILY = new Set(['sale', 'return', 'correction', 'restart']);
+const isSaleMove = (m) => !!m && str(m.kind).toLowerCase() === SALE_MOVE_KIND;
+/** Does a lookup about this row take sale-only steps? */
+const saleSide = (m) => !!m && (m.forSale === true || SALE_FAMILY.has(str(m.kind).toLowerCase()));
@@ indexOf
-    if (!isRenumber(m)) continue;
+    if (!isRenumber(m) && !isSaleMove(m)) continue;
@@ the step
       fromDesign, from: p.from, stamp: stampOf(m.timestamp, m.rowIndex),
+      saleOnly: isSaleMove(m),
@@ resolver → current(m)
+    const sale = saleSide(m);
-      const next = list.find((s) => reaches(s, rowStores) && writtenAfter(s, st));
+      const next = list.find((s) => (!s.saleOnly || sale) && reaches(s, rowStores) && writtenAfter(s, st));
@@ currentNumber
+    forSale: was.forSale === true,
@@ locate
-  const cur = resolver(moves)({ design, baleNo, container, timestamp: at, rowIndex: row, ...where });
+  const cur = resolver(moves)({ design, baleNo, container, timestamp: at, rowIndex: row, ...where, forSale: true });
@@ successors
-    if (!isRenumber(m)) continue;
+    if (!isRenumber(m) && !isSaleMove(m)) continue;
-    const now = cur(m).baleNo || str(m.baleNo);
+    const now = cur({ ...m, forSale: true }).baleNo || str(m.baleNo);
```

Why not the alternatives (both weighed and attacked in the review):

- **Exchange every row of both bales, logged as a chain of number
  corrections** (what the three corrections through a spare number do today):
  the same result only when the two bales are recorded identically; wrong as
  soon as the than counts differ; and the chain also carries W's transfers and
  edits to R.
- **Swap the sale cells instead of the numbers:** the only form that is right
  when lengths differ inside a pair, but it takes the sale off the row whose id
  the decided sale request recorded, so a later Revert by that id finds a shelf
  row and stops. Kept as a possible later extension for the unequal-length
  case, on the owner's word.

## 7. The door, step by step

1. ✏️ Edit Bale, typed `6147 to 6148` (the start screen, the card or the photo
   step). `editBaleFlow.acceptNumber` already reaches `baleSwitch.judge`, which
   answers `sold` for this pair. On that answer the new judge is asked; on yes
   the card below opens, on no its one line replaces the switch's line. A bale
   whose every than is sold is found by the door today (run).
2. The card. Plain text, nothing drawn above it (figures are examples):

```
🧾 Sale entered on the wrong bale
🏭 Kano office · 🚢 Feb26
9043-B · Shade 9

Now
6147 · 4 thans sold
6148 · 4 thans on the shelf · 120 yd

After
6148 · 4 thans sold
6147 · 4 thans on the shelf · 120 yd

Sales that move to 6148
1. 27-Feb-2026 · ABBA · than 1 · 30 yd
2. 13-Jul-2026 · Qaribullah · than 2 · 30 yd
3. 06-Aug-2026 · Qaribullah · than 3 · 30 yd
4. 18-Aug-2026 · Qaribullah · than 4 · 30 yd

Customers, dates, rates and invoices stay as they are.
Stock totals do not change.

📷 6147 ❗
Send a photo of bale 6147: still packed, with its label.
```

3. The photo (a File is taken too; an album is refused), then
   `✅ Send for approval`: ONE request of its own type (working name
   `move_bale_sales`) through `approvalGate.raise`; its payload names both
   numbers in `packageNos`, and stores the pairs' rows as the card showed them.
4. Every other admin of `ADMIN_IDS` is sent the photo, then the card, with
   ✅ Approve and ❌ Reject (also in 🛂 Approvals, the reminder, 📨 My
   Requests). The asker's own Approve is refused.
5. ✅ Approve: proof that it already ran first (the request's mark; a `salemove`
   row written for this request; every stored pair already exchanged, found by
   row and row id), then the stored rows against the sheet, then the rule again
   on fresh reads, then the ONE write under the locks of EDB-3 in its order; an
   unclear answer is read back from the mark; a written move cannot be rejected
   (✅ Approve closes it).
6. Afterwards every admin is told (`🧾 Sales of 6147 are now on 6148 · R-XXXX` /
   `Asked by … · approved by …`), and the store's dispatch and warehouse people
   get one line that does not speak of the sheet (bale 6147 is whole and on the
   shelf; bale 6148 is the one that was sold from).
7. Undo: the same door typed the other way (`6148 to 6147`), under the same
   rule. It works only while nothing was sold, returned or moved from either
   bale since.

## 8. What the build must hold (each from the review, each with a test)

1. **Store scope and exact flags.** The step is written store-scoped; Current
   flags come down by exact identity. Run: with an unscoped step, a bale 6147
   of the same design in another store with an empty container cell had its
   sale history read as 6148's and its Current flag cleared. The prototype
   wrote the step unscoped (`was 6147`); the scoped form is the fix and is NOT
   run yet: the build runs every Revert variant with it, among them a decided
   sale whose items name no store (a scoped step reaches only a row whose store
   is known; such a sale must then be found by row id, or left and named).
2. **The freeze, both ways.** `waitingSwitches` / `freezeProblem` /
   `frozenProblem` / `frozenNumbers` read ONE action today (`switch_bales`);
   they are widened to the new action, so no approval, dispatch or bale edit
   touches either bale while a move waits, and a move is neither raised nor
   approved while a waiting request names either bale. Run with the freeze
   bypassed: a waiting backdated sale of 6148/3 to the same customer on an old
   sale day was taken by the QTA-2 restart for its own half-done run and booked
   a second sale.
3. **Re-read before the write.** Under the locks, the paired rows are read
   again and must be exactly as stored on the request (status, buyer, day,
   number, than, length, row id). Sales take no store lock: a sale of a paired
   than landing between the read and the write would put a new buyer's row on
   the sealed bale.
4. **Done once.** Witnesses first, as in section 7 step 5, then `rejectable`.
   Run: with no witness, the same request approved again after 6148 was
   returned in full and 6147 sold on passed the pairing rule; only "R was never
   sold from" stopped it. Both stay.
5. **R never sold from** (rule 1) is checked on the history as read today,
   through the resolver, with the sale side on.
6. **An empty container cell refuses** (rule 3). History rows of the two bales
   that were written with an empty container are left where the resolver puts
   them and keep their own Current flag.
7. **`saleRestart` and the duplicate check** compare the bale number literally;
   the freeze is what protects them. A request raised before a move carries the
   row id of the row that now holds the OTHER number: another reason nothing
   may wait across a move.
8. **Nightly checks:** two checks modelled on C12 / C13 (a written move whose
   request waits or was rejected; two move rows of one request per bale), and
   C2 takes a `salemove` Ref's old number as an alias the way it takes a
   `renumber`'s.
9. **Readers that name kinds:** `designMovementService` drops `renumber` rows by
   name; it must drop `salemove` by name too. A new reader of BaleMovements
   skips the kind as a move.
10. **The switch after a move and a move after a switch** are run in full
    (photos, Send, approval, the approval-time recheck). Run so far: after the
    move the switch door opens its card for 6147, which was refused before.
11. **S55:** the new service writes column A through
    `inventoryRepository.baleNumberOps`; it is added to
    `scripts/stock-writers-scan.js` with why it is safe.
12. **The shared approval core** of `baleSwitch` (`applyLocked`, `historyPlan`,
    `readBack`, `tellAfterClose`) is private. It is reused by export or
    rewritten for pairs; the switch's own tests stay green unchanged.

## 9. What was run (offline, prototype in a scratch copy)

Six helpers: a prototype builder, a build map, a rule analyst, then readers,
doors and an adversary on the prototype. I re-ran the main case myself.

| What | Result |
|---|---|
| The reader change against the existing tests | 315 + 166 tests pass, 0 fail (the 23 files that use the resolver, its readers, Edit Bale, the switch and the revert) |
| Main case, all sales logged / only the August sales logged / none logged / rows with no row id | the sold rows read 6148 with the same buyers, days and rates; 6147 reads whole; Stock by shade, both bale cards, Store Sales, both customers' Supply Ledgers, the movement page, the bale histories and all 15 Data Health checks read right |
| W partly sold (three of five), R five thans | right on every reader; the bale card lists W's thans in row order (4, 5, 1, 2, 3): cosmetic |
| R with one than more than W sold | every sale reader right; 6148 keeps `1/5 available`: shown on the card (rule, section 4) |
| Each bale with an older transfer in its history | the transfers stay with their own bale |
| ↩️ Revert of an old sale (the request names 6147) | un-sold exactly that sale's than, now under 6148; one credit, once; in five variants (row ids, item id, no history rows, both, no row ids) |
| The trap: 6147 sold whole to a new customer, then an old sale reverted | the new customer's goods untouched in every variant |
| Typed `Return 6148`, `Return 6147` | the four sold thans with the right buyers, days and rates; nothing sold |
| A new sale of 6147; of the than of 6148 that was not paired | both went through; checks clean |
| A number correction of 6148 afterwards (`6148 to 6199`) | all its rows renumbered; ledger and revert follow to 6199 |
| The existing switch with 6147 afterwards | the card opens (refused before the move); run to the card only |
| The undo (`6148 to 6147`), then the move again | Inventory back cell for cell (except updated-at), one Current row per bale, every reader identical to the start; the second move clean |
| The same move twice | refused each time, by the rule alone in the prototype (section 8, point 4) |
| Eight refusals (R sold, R short, lengths, a waiting request, the same admin, …) | each refused with its reason |

Not run: the door itself (no flow, card, gate or freeze exists yet); the
store-scoped form of the step (section 8, point 1); 📒 Customer Supplies (it
reads the same sold rows as Store Sales); a full switch after a move; the
Postgres `stock_events` parity script.

Faults that exist today and that the move carries along without repairing
(each seen on the no-move baseline too): a sold row after 03-Aug-2026 with no
sale history row is reported by C1 under the bale's number, now 6148; history
rows written with an empty container read the same before and after.

## 10. Sign-offs, decisions, limits

**Needs the owner's word (asked 20-Dec-2026):**

- a new action code (working name `move_bale_sales`) in `src/risk/evaluate.js`:
  `WRITE_ACTIONS`, `ALWAYS_APPROVAL_ACTIONS`, `DUAL_ADMIN_ACTIONS`; tap only;
- BUSINESS_RULES 1 (a third way column A of an existing row is written, and the
  principle restated: history stays with the label the goods left from, and
  this door corrects which label that was), 1d, 6d (the new kind and who
  follows it), with notes at 2 (pairing by than number is identity, not
  selection) and 6c;
- the change to `baleRenumber.js` of section 6.

**Not needed:** the main controller, `approvalEvents.js`, any sheet column or
Settings key (EDB-3 needed none of them either; the `edb:` route and the photo
hand-off already reach the flow).

**Decided by the agent, to be said to him:** "available" = whole on the shelf
and never sold from on record; one photo (W still packed); the leftover of R is
shown, not ticked; W's earlier returns do not stop the door; every sold than of
W moves; unequal lengths refuse.

**Limits he is told:**

- Unequal lengths inside a pair are refused: the customer was charged for W's
  length and received R's than. That case is his to rule on.
- The undo holds only while neither bale changed since.
- Decided requests, their cards and paper bills keep `6147` as text; a later
  Revert finds the right goods through the link. The Revert card will still
  print `6147/3`.
- Two admins together can change which of two like bales reads as sold. Totals
  do not change; every admin and the store are told each time; the audit line
  lists every row.
- His own pair has not been seen: the two bale cards (typed `6147`, then
  `6148`) decide whether it passes rules 3 and 4.

## 11. Build list

| File | Change |
|---|---|
| `src/services/baleSaleMove.js` (new) | judge, the rule, the payload, the card and summary builders, witnesses, the plan, `applyApproved`, `rejectable`, the notices |
| `src/services/baleRenumber.js` | section 6 |
| `src/services/baleSwitch.js` | the freeze helpers read both actions; what the new service reuses is exported |
| `src/flows/editBaleFlow.js` | the branch in `acceptNumber`, the one-photo step, Send, `edb:mvs:` / `edb:mvp`, drop on any other tap, the hold in `submit()` |
| `src/services/inventoryService.js` | the executor branch (`afterApplyHint`, `afterClosed`), the reject guard |
| `src/risk/evaluate.js` | the action code (sign-off) |
| `approvalRegistry`, `approvalCards`, `approvalsInboxFlow`, `approvalReminder`, `approvalGate` (nudge) | the entry, the label and summary, the category and photo chip, the photo re-sent |
| `src/services/consistencySentinel.js` | two checks; the C2 alias |
| `src/services/designMovementService.js` | drop the kind by name |
| `scripts/stock-writers-scan.js` | the new writer |
| tests | unit (the service, the resolver cases), characterization through the controller harness (the door, after Send, the freeze, the readers and doors of section 9), planted faults |
| `docs/BUSINESS_RULES.md`, this spec, `CLAUDE.md`, a one-page guide | on sign-off |

The size is that of the switch (EDB-3: 47 files). The scratch prototype
(`baleSaleMove.js`, 312 lines, and the probes) lives outside the repository and
may be gone; sections 5, 6 and 8 are enough to rebuild it.

## 12. Addendum, 20-Dec-2026: the owner's pair after transfer 16Dec·01 (nothing built)

**New fact (owner's screenshots, 20-Dec).** Bale 6147 has FIVE thans on the sheet: thans 1 to 4 sold
(Kano office), than 5 on the shelf. Transfer `16Dec·01` (Kano office to Lagos, 9 bales) carried the
line `9043-B Shade 9 ×1B (6147)`, was dispatched, received and confirmed. Owner: "I can see the bail
6147 is still showing in the Kano office, even after I approved it for transfer."

**Why (run offline on the deployed code, four probes, made-up rows; the live sheet NOT read).**
- A transfer moves only the rows of the picked number that read `available` in the source store
  (`transferService.availableBales`, `rowsOfPkg`). For 6147 that was than 5 alone. The four sold rows
  keep the store they were sold from.
- The bale card prints ONE store: the store of the bale's first row (`inventoryService.getPackageSummary`,
  `thans[0].warehouse`), here a sold than at Kano office. It prints no store per than, and draws a than
  on the road like a sold one.
- No transfer card says that only one than moved: the picker chip is a bare `6147`, the cards say
  `×1B (6147)`, the Transactions quantity counts bales. BaleMovements (`Thans = 1`) and the stored
  uids are right.
- Where than 5 is seen: Stock by shade, Lagos, 9043-B, shade 9 (`6147 (1t)`); Sell Bale at Lagos.
- Physical state against the sheet: Lagos holds the sealed 6147 (5 thans), the sheet says 1 than;
  Kano office holds the opened 6148 (about 1 than), the sheet says 5. **Sell or move nothing of
  9043-B shade 9 in either store until the correction is done.**

**The rule of section 4 refuses this pair as written** (rule 3, every row of both bales in one store).
**Amended rule (prototyped, run):** every SOLD than of W, its partner than of R, and every than of R
sit in one store (the store the sales were made from); the thans of W that are NOT sold must be on the
shelf (not on the road) and may be in another store. R's history row stays store-scoped
(`was 6147 @ Kano office`); W's row reads `sales to 6148 | 4t [Kano office; Lagos]`. Same-store cases
give the same result as before.

**After the move on this pair:** 6148 = thans 1 to 4 sold (same buyers, days, row ids) + than 5 on the
shelf at Kano office (right). 6147 = four thans on the shelf at Kano office (on record) + than 5 in
Lagos. **One ordinary transfer** of 6147 from Kano office to Lagos (the paper half of the 16-Dec
shipment; the typed line `Transfer 6147 to Lagos` preloads it; no duplicate refusal because 16Dec·01
is closed) then gives exactly the target: 6147 = 5 thans in Lagos. Run offline: every reader right,
15 of 15 nightly checks clean, Revert of an old sale takes back the right than (first run of the
store-scoped step on a revert), typed `Return 6148` right. The undo is refused once 6147 has moved on
(needs its own wording).

**Why the door does not move the four thans itself (prototyped, rejected):** writing the store cell
inside the door leaves the movement page wrong in both stores unless the door also writes a transfer
movement row and a Transactions row; it would be a second stock mover with no receipt by a second
person. The ordinary transfer writes every record through the code that already writes them.

**The window between the move and the transfer:** Kano office shows four thans of 6147 that are not
there, and they can be sold (run). No worse than today (Kano shows 6148 whole). Guard: a line on the
move card and both steps in one sitting; a hard hold = the EDB-3 freeze widened (his word).

**What works today, without the door (run, two independent runs agree):** the three number corrections
through a spare number are each accepted in this state, renumber 6147's rows in BOTH stores, and leave
the stores reversed (6147 = 5 thans at Kano office, 6148 = 4 sold + than 5 in Lagos). Two transfers
then reach the target (6147 Kano office to Lagos; 6148 than 5 Lagos to Kano office, a move that never
happened). Five requests, seven pictures. Each step must wait for the one before; the 16-Dec transfer
must be closed first (with than 5 on the road, step 2 is refused and 6148 is left renamed).
A hand edit leaves old sales that Revert cannot find.

**What the second readers added (each re-ran the probes; nothing refuted):**
- Either route needs transfer `16Dec·01` fully CLOSED: all nine bales confirmed received, no receipt
  waiting for an admin. Run with it still open: on today's route the first correction is approved and
  the second is refused (`Transfer R-… is open and names bale 6147` / `Bale 6147 is on the road`),
  which leaves 6148 renamed 96148.
- On today's route the label photos of the first two corrections cannot show the typed numbers; the
  approving admin must know. Each step waits for the one before; nothing else may take 96148.
- Lagos is wrong the other way: a sale of 6147 there would bill 30 yd for a bale of 150 yd.
- Which physical bale was loaded on 16-Dec is recorded nowhere: it is the owner's statement. Both
  bales are to be seen and counted before any correction (6148 on record: five thans of 30 yd).
- The catch-up transfer is records only: no cloth travels, yet it asks a load photo and a receipt
  document. The staff are to be told.
- After the catch-up transfer the move cannot be undone by the door.
- A hand edit in this state would also need the store cell of four rows changed, and (run) after it a
  Revert of an old sale can un-sell ANOTHER customer's than once the sealed bale is sold on: not offered.
- The typed line `Transfer 6147 to Lagos` picks its source by count, then alphabetically: the
  requester checks `From` on the card.

**The owner's second request (20-Dec):** "For such cases where the part of the bale is sold and the
rest is transferred to some other warehouse, exclusively mark it for the available than, so that it
doesn't make confusion. Show me the layout before implementation." Layout proposed to him (nothing
built): a bale that is not whole on the shelf is printed with its thans wherever a transfer names it
(picker chip `6147 · 1t of 5`; cards `• Shade 9 ×1t (6147 · 1t of 5)`; tally `8B + 1t`; receipt
`6147 · 1 than of 5`), in `src/flows/transferFlow.js` + a pure helper in `transferService.js` (no
ask-first file); and the bale card prints each than's store and a than on the road as its own line
(`inventoryService.getPackageSummary` + about six lines of the main controller, ask-first).
Not proposed: changing what the Transactions quantity means.

## 13. The sign-off, 20-Dec-2026: the original rule and the layout as shown

**The owner's words, in order (20-Dec-2026):**

> "Let me return the bail back to Kano office, and then make a switch, and then
> make a transfer back to Lagos, the correct one. Will it be better without
> amending the rules? Let me know before implementation."

> "Let me know, in short, that one-step door original rule so that I can give
> you sign-off."

> "Show me the layout before implementation."

> "Go ahead with the build and deploy"

Read as: he brings than 5 of 6147 back to Kano office himself, so both bales
sit in ONE store when the door is used. The rule built is the ORIGINAL rule of
section 4. **The amended rule of section 12 (W's unsold thans in another store)
is NOT built, and neither is the transfer-card marker of section 12** (TRF-26,
live since 20-Dec-2026, counts an opened bale as loose thans on every transfer
door). The sign-off covers the new request type with its entries in
`src/risk/evaluate.js` (two admins), BUSINESS_RULES 1, 1d and 6d, and the change
to how the bale history is read. It does not cover the main controller,
`approvalEvents.js`, a sheet column or a Settings key, and the build needs none.

**The rule, as it was put to him in short** (section 4 in full stands):

| Check | Rule |
|---|---|
| The final number (R, typed second) | Whole on the shelf, nothing ever sold from it, nothing on the road |
| One store | Every than of both bales reads in the same store |
| Recorded alike | Same design, container, receipt and indent; each pair of thans has the same shade and length |
| Nothing waiting | No waiting request and no open transfer names either bale |
| Two admins | The one who asks and a different one who approves |

All sold thans move (no picking). A than of R with no sold partner stays on the
shelf under R. Both bales are frozen while the request waits. One history row
per bale, an audit line, a notice to every admin and to the store. Undo: the
same line typed the other way, as long as neither bale has changed since.

**The layout he was shown and signed off** (drawn for his pair as it reads once
than 5 is back in Kano office; the container name is an example). In ✏️ Edit
Bale the line `6147 to 6148` opens the card at once, with nothing above it:

```
🧾 Sale entered on the wrong bale
🏭 Kano office · 🚢 Feb26
9043-B · Shade 9

Now
6147 · 4 thans sold · 1 on the shelf
6148 · 5 thans on the shelf · 150 yd

After
6148 · 4 thans sold · 1 on the shelf
6147 · 5 thans on the shelf · 150 yd

Sales that move to 6148
1. 27-Feb-2026 · ABBA · than 1 · 30 yd
2. 06-Aug-2026 · Qaribullah · than 2 · 30 yd
3. 13-Jul-2026 · Qaribullah · than 3 · 30 yd
4. 18-Aug-2026 · Qaribullah · than 4 · 30 yd

Customers, dates, rates and invoices stay as they are.
Stock totals do not change.

📷 6147 ❗
Send a photo of bale 6147: still packed, with its label.
```

After the photo the last two lines become `📷 6147 ✅`, and the buttons are
`[✅ Send for approval]` and, under it, `[📷 Replace photo]  [❌ Cancel]`.

When the pair fails a check there is ONE message in place of the card, in two
short sentences, for example (typed before the return of than 5):

```
⚠️ 6147 has thans in two stores (Kano office, Lagos).
Both bales must be wholly in one store.
```

The other admin receives the photo, then:

```
🔔 Approval required · R-4F72
From: Krishna

🧾 Sale entered on the wrong bale
(the same card as above)

[✅ Approve]  [❌ Reject]
```

The asker's own Approve is refused. While the request waits both bales show 🔒
and cannot be sold, moved or edited.

After the approval every admin is told:

```
🧾 Sales of 6147 are now on 6148 · R-4F72
Asked by Krishna · approved by Musa
4 thans · ABBA 1 · Qaribullah 3
```

The store's dispatch and warehouse people get one message that does not speak
of the sheet:

```
📦 9043-B shade 9 · Kano office
Bale 6147 is whole: 5 thans.
Bale 6148 is the opened one: 1 than left.
```

**What follows from the layout (it replaces the card of section 7):**

- The sales are listed in the order of their than numbers.
- A bale line reads `<n> · <k> thans sold · <j> on the shelf` when the bale has
  both, `<n> · <k> thans sold` when every than is sold, and
  `<n> · <j> thans on the shelf · <yards> yd` when every than is on the shelf
  (`1 than`, never `1 thans`).
- Under "Now" the bale the sales were entered on comes first; under "After" the
  bale that takes them comes first, so the same two descriptions are read in
  the same order with the numbers exchanged.
- The leftover of R is counted on its line (`· 1 on the shelf`); it is not
  listed than by than.

**Decided by the agent for the build, said to the owner in the final report:**

- When the typed number belongs to another bale and the switch answers "a than
  was sold", the new door is asked. It opens its card, or says in two short
  sentences why not; the switch's own sentence is then not shown.
- When nothing of the first bale was sold and the SECOND one holds the sold
  thans, the message says to type the two numbers the other way round.
- The two nightly checks for the switch (a written switch whose request waits or
  was rejected; two history rows of one request) are widened to this door, so
  🩺 Data Health still runs 15 checks.
- After a correction BOTH numbers count as touched for ↩️ Revert this sale: a
  later sale of either bale is reverted by the goods (customer and day), never
  by the bale number alone.
- The history reader keeps two indexes: one without the new kind, used for
  every row that is not of the sale family, and one with it. A row that is not
  a sale, a return, a correction or a restart is read exactly as before,
  whatever the log holds.
- Callbacks `edb:mvs:<W>:<R>` (✅ Send for approval) and `edb:mvp` (📷 Replace
  photo); 🛂 Approvals files the request with the bale edits.
