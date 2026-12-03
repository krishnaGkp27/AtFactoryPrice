# EDB-2 — ✏️ Edit Bale corrects the bale number, to a number the sheet does not hold

**Status:** SHIPPED 03-Dec-2026 (Telegram). Extends `EDB-1_EDIT_BALE.md`: same
tile, same session, same `edit_bale` request, same two admins.

## The owner's words (03-Dec-2026)

> "The option which is present for edit bale in the inventory does not change
> the bale number from the bale which is not visible or available in the
> sheet. Can you make a rule where an admin can change the bale number, making
> sure that the destination bale or the final bale number which they are going
> to change shall not exist in the existing sheet?"

On the proposal (which held back bales with sold thans for a second step):

> "The final conviction of editing the bale would be under one condition and
> rule: that is, the final bale number should not be present in the existing
> sheet. Everything else goes fine. Shorten the steps and let me know after
> your final implementation. Go ahead with all the other recommendations."

Read as: **one rule** about the number; sold bales included from the start;
the shortest path the door can offer; digits only, the label photo and the
second admin stay (the recommendations).

## 1 · The rule

A bale's number in the stock sheet may be corrected **only** through ✏️ Edit
Bale: an admin asks, with the label photo; a second admin approves.

**The new number must be on no row of the Inventory sheet** — any warehouse;
on the shelf, on the road or sold. It is the PL-3 test
(`stockImportService.findExistingBaleNumbers`): `0746`, `746.0` and `746` are
one number. A number whose digits are the new number (`P6016`, `B-6016`)
counts as present too, because the typed Transfer / Snap / Sell Bale doors
compare digits.

Checked three times: when the number is typed, at ✅ Send, and at the second
admin's approval — the last one on a fresh read, under the lock the container
upload runs under, so an upload and a correction cannot both find the number
free.

The new number is plain digits, 2 to 7 of them, no leading zero (a leading
zero is dropped, never refused): what every typed line can read back.

## 2 · What is renumbered

Every row of that ONE bale, in one write — sold thans included, and thans
that sit in another store — so it stays one bale under the whole-bale grammar
(§6c).

"That one bale" is decided like this (`baleEditService.numberScope`):

- the rows with the bale's identity (`design | number | container`) in the
  store the admin opened — always;
- the rows with the same identity in ANOTHER store, store by store, when
  they can be thans of the same bale: none of their than numbers repeats a
  than number the bale already has (one bale holds each than number once),
  and their received date and receipt do not contradict the bale's (a blank
  on either side contradicts nothing). Two other stores must also fit EACH
  OTHER the same way: when they do not, neither is taken, and the door asks
  which bale is on the label.

A store whose rows repeat a than number is **another bale that shares the
number** — the mistyped-number case itself: a bale typed in as 6061 while the
real 6061 sits in another store. It keeps its number, its rows and its
history, and the card says so (`⚠️ Another bale 6061 of this design at Lagos
keeps its number.`).

A than added by the same request is appended under the new number and takes
the next than number of the WHOLE bale (so does a than added with no number
change: a bale never gets a than number it already has in another store). A design / shade / indent change in
the same request is stamped on every renumbered row (one bale, one identity).

The old number is free afterwards, unless such another bale still holds it.

## 3 · The two holds

Not rules about the number — states of the moment. The card says which, and
what to finish first:

| Hold | Card |
|---|---|
| A than of the bale is on the road | `Bale 6061 is on the road. Correct its number after it is received.` (with the transfer's reference when one names it) |
| A transfer that is still open names the bale, nothing sent yet | `Transfer R-XXXX is open and names bale 6061. Correct its number once that transfer is closed.` |
| A request that is still waiting names the bale (a sale, a return, a price change, another edit) | `Request R-4F72 (…) is waiting and names bale 6061. Approve or reject it first, then correct the number.` |

Why they stay: every executor finds its bale by the number written on the
request. A sale approved after the correction would sell its other items and
skip this one; a partial receipt would not find the bale. Both are checked
again at approval. When the open requests cannot be read, nothing is changed
(`Could not check the open requests just now. Try again in a minute.`).

Also refused, as part of the rule: a number that a waiting stock receipt
(a container file staged for approval included) or another waiting bale edit
already asks for.

A waiting bale-number edit holds BOTH numbers: the one the bale stands on
and the one it is being given.

At the approval a refusal by the rule (the number is in the sheet by then)
cannot be waited out, so its message ends: `This request cannot go through
now. Reject it in 🛂 Approvals and raise the correction again with another
number.` A number another waiting request asks for ends: `Decide that one
first, then tap ✅ Approve here again, or reject this one.`

### If a write fails half-way

The executor writes in this order: the number on every row (one call), the
history row, then any than the same request adds. If something fails after
the number is in the sheet, the request stays waiting and **a second ✅
Approve finishes it**: the executor sees that the rows already carry the new
number, adds what is missing (the history row, an added than, the audit
line) and closes the request. It never renames twice and never asks the rule
again about a number that is already this bale's.

- the added than failed: `Bale 6061 is now 6016 in the sheet, but the new
  than(s) were not added. Tap ✅ Approve again to add them.`
- the history row failed: `Bale 6061 is now 6016 in the sheet, but its
  history line was not written. Tap ✅ Approve again to finish.`
- finishing, the history cannot be read: `Bale 6061 is already 6016 in the
  sheet. Could not read its history just now. Tap ✅ Approve again in a
  minute.`
- finished: `✅ Bale 6061 is now 6016: finished on this approval.`

## 4 · The steps

Shortest path — four actions, then the second admin:

1. 📦 Inventory → ✏️ Edit Bale
2. type `6061 to 6016` (also `6061 > 6016`, `6061 => 6016`, `6061 = 6016`)
3. send the label photo — the bot asks for it at once
4. ✅ Send for approval

Or from the card of a bale already open: `🔢 Bale number` → type the number
(the pair `6061 to 6016` is read there too, and on the card and the photo
step). A bare number typed on the card or the photo step changes nothing and
is answered `To change the bale number tap 🔢 Bale number, or type 6061 to
6016.`

When the old number's rows sit in two stores but are one bale (§2), the
"which bale" picker is skipped for a typed pair; when they are different
bales the picker appears as before.
With `EDIT_BALE_PHOTO_REQUIRED = 0` step 3 is skipped and the card opens
with ✅ Send.

The screens, as printed:

```
✏️ Bale 6061 — bale number
Now: 6061

Type the number printed on the bale. It must not be in the sheet already.
[↩ Keep 6061]   [⬅ Back to card]
```

- not digits: `⚠️ A bale number is digits only, 2 to 7 of them, e.g. 6016.`
- the rule: `⚠️ 6016 is already in the sheet: IDUMOTA, design 9006, shade 6, container Jul26, sold. A bale number is used once.`
- asked for elsewhere: `⚠️ 6016 is already asked for in request R-XXXX (waiting). Decide that one first.`
- the number it has: `The bale number stays 6061 — that is the number it has now.`

A refusal keeps the number step open: the next number typed is read.

```
✏️ Edit Bale 6061 · 9006 · #3 · IDUMOTA
Indent: ST/1321 · 📦 Jul26
Bale number: 6061 → 6016
all 7 thans of this bale, 2 of them at Lagos (sold)
5 thans · 150 yd
…
[🔢 6061 → 6016 ✎]
```

The second admin's card:

```
✏️ Edit bale 6061 · 9006 · #3 · IDUMOTA · 📦 Jul26
Bale number: 6061 → 6016
every than of the bale: 7 rows in 2 stores
…
Re-checked at approval: refused if the bale moved, or if 6016 is on any row of the sheet by then.
```

After approval, to both admins: `✅ Bale 6061 is now 6016: 7 row(s) renumbered. … Type 6016 from now on.`

## 5 · History follows the bale

Inventory is rewritten; history is not (BaleMovements is append-only, §6d).
The correction is itself one history row:

`BaleNo = 6016 · Kind = renumber · Ref = was 6061` (`was 6061 | 9006` when
the request also changed the design). FromState = ToState: a correction is
not a move. The old number's `Current` flag comes down with it. A bale whose
rows sit in more than one store notes them: `was 6061 [IDUMOTA; Lagos]` —
the bale's home stores, used only to tell its oldest history (rows logged
with no container label) from another bale's.

When ANOTHER bale shares the old identity and keeps the number (§2), the row
is scoped to the corrected bale's stores: `Ref = was 6061 @ IDUMOTA; Lagos`.
Only history written in those stores follows the correction; the other
bale's rows stay with it, and so does its `Current` flag (if the flag sat on
a row of the corrected bale, the other bale's newest row takes it).

`services/baleRenumber.resolver(moves)` reads those rows back and answers,
for any movement row, which bale it is about today. A correction applies
only to rows written before it, so a freed number later given to another
bale stays with each bale's own rows (the swap: A 6061→6016, then B
6099→6061). The readers that join history to stock map every row through it:

- the customer's Supply Ledger (`supplyLedgerService`) — a supply before the
  correction and a return after it are one bale;
- the Design Movement Ledger `/movement` (`designMovementService`) — no sale
  counted twice, transfers attached to the number the bale carries now;
- 🩺 Data Health (`consistencySentinel`) — C1 (a sold row has its sale
  movement), the return check, C4 (one Current row per bale);
- ↩️ Revert this sale (`inventoryService.revertSaleBundle`) — finds the goods
  of a sale that was approved under the old number. For a number that a
  correction ever replaced it un-sells only thans **sold to that sale's
  customer**: by the item's own `bale_uid` when the sale recorded one (the
  exact rows, whatever the number is now), else under the number the bale
  carries now, then the number the sale names — and only rows sold on the
  sale's own day (a row sold on another day is never this sale's goods). A freed number that another bale took later can never be
  un-sold by mistake. When two bales of one number were sold to the same
  customer on the same day and the history cannot tell which one this sale
  was (not even by the time of its approval), nothing is guessed; when one
  sale sold both, both are its goods — taken only when the thans sold to
  the customer that day are exactly the ones that sale's run sold. An item it cannot place is left alone
  and named with its reason (`⚠️ Left as they are: 6061 (which of two bales
  of this number sold to ABBA that day was this sale's could not be told);
  6062/3 (not found sold to ABBA).`; when nothing at all was reverted:
  `Nothing was reverted: …`). Such goods come back through ↩️ Return goods. A number no
  correction touched reverts exactly as before. When the history cannot be
  read the revert waits (`Could not read the bale history just now. Nothing
  was reverted.`).
- `scripts/list-uncredited-returns.js` (the RET-3 report) — prices a return
  logged under the old number from the bale's rows under the new one.

Also kept: the request itself in 🛂 Approvals → ✅❌ Decided (old number, new
number, photo, both admins) and the AuditLog `edit_bale` line
(`numberFrom`, `numberTo`, `rowsRenumbered`).

Printed history is not rewritten: ledger narrations, decided cards and the
old `bale_uid` text keep the number they were written with.

If the history row cannot be written the request stays waiting and the next
✅ Approve writes it (§3). The AuditLog line holds the identity as well (old
and new number, design before and after, container).

## 6 · What was not changed

No new action code (`edit_bale`, already in `ALWAYS_APPROVAL_ACTIONS` and
`DUAL_ADMIN_ACTIONS`), no new sheet column, no Settings key, no controller /
`evaluate.js` / `approvalEvents.js` change. The new writes: column A of rows
that exist (with design / shade / indent on the same rows when the request
changes them), through `inventoryRepository.applyBaleEdit` only; and, for a
store-scoped correction, the `Current` flag of the other bale's newest
BaleMovements row. A new value `renumber` appears in the BaleMovements
`Kind` column.
`EDIT_BALE_PHOTO_REQUIRED = 0` still lets an edit go without the photo.

## 7 · Not done

- Correcting the number of a bale while it is on the road, or while a
  request naming it waits (the two holds). Owner's word opens either.
- A direct swap of two bales' numbers: free one with a spare number first.
- The Edit Bale finder reads the number exactly as the sheet holds it.
- A design-only correction through this door still leaves the bale's earlier
  history under the old design (older than this change); the same
  `renumber` row can carry it — say the word.
- After the correction the old number answers "not found" on the typed
  lines; the Transfer line, Snap Sale and the typed Sell Bale preload fall
  back to a bale whose number ENDS in the digits typed, as they do for any
  number that is not in the sheet.
- A store-scoped correction (another bale keeps the old number) follows the
  history written in the stores the corrected bale's rows sit in today. A
  row written in a store the bale has since left whole stays filed under
  the old number. No stock or money depends on it.
- Two bales of one design and number in ONE store, one of them corrected:
  the other bale's oldest history (rows logged with no container label)
  cannot be told from the corrected bale's and is filed with it. A display
  matter in the Supply Ledger, `/movement` and Data Health for that one old
  sale; the revert's goods test still protects the stock.
- A revert of a sale whose numbers were corrected un-sells than by than
  (one write each). Under the Sheets write cap a large one is slow, never
  refused.
- When the approval refuses (the rule, a hold), the approving admin's
  message still opens `Approved but execution failed:` and the requester is
  told the request "was approved but could not be completed" — the generic
  wording of every executor refusal (`approvalEvents.js`, ask-first). The
  request is still waiting.
- Lenient Add Stock, 📥 Receive Goods and 📷 Photo Receive still accept a
  number that another store holds (the PL-3 ruling owed).

## 8 · Live check (owner)

1. ✏️ Edit Bale → `<a real bale> to <a number not in the sheet>` → photo →
   ✅ Send. The other admin approves. The sheet shows the new number on
   every row of the bale; BaleMovements gained one `renumber` row.
2. Type the new number in chat → the bale card. Type the old one → not found.
3. Try a number that IS in the sheet (also one that only a SOLD bale holds,
   and one written with a leading zero) → refused on the number screen.
4. A bale with a sold than: correct it, then open that customer's Supply
   Ledger — the supply is listed once, under the new number.
