# Business rules — the owner's locked decisions

**Read this before designing ANY feature or idea.** Every rule below was
locked by the owner (dates noted), usually after a real incident cost real
money or trust. A new feature that contradicts one of these is wrong by
definition — raise the conflict with the owner instead of building around it.

How to use: skim the rule titles; open the linked spec when you need the
full story. When the owner locks a new rule, ADD IT HERE in the same shape:
what, why (incident), where enforced.

---

## 1 · Identity: the printed bale number is the only key

**Locked 02-Aug-2026 (TRF-INT).**

- The bale number printed on the packing list is the **single source of
  truth and primary key** for request, dispatch, sale, and return. It is
  never modified, renamed, or replaced in anything a user sees or types.
- Bale numbers legitimately repeat over time and across warehouses. The
  internal `bale_uid` (Inventory col R) exists to disambiguate rows — it is
  **internal only** and must never surface to users.
- Enforced: `inventoryRepository` (uid plumbing), `transferService`
  (uid-scoped transitions), spec `specs/TRF-INT_BALE_INTEGRITY.md`.
- **Noted 19-Dec-2026 (TRF-26):** a loose than that travels in a transfer
  keeps its own row, with its bale number and than number, in the record —
  history, statements and the movement ledger depend on it. The repacked
  sack carries no number of its own; on the transfer's cards the loose
  thans are counted, not listed by number (rule 8). While loose thans of
  an opened bale are on the road, the thans of that bale left at the
  source — and those at the destination — are held against a bale switch
  or a bale-number correction until the transfer closes: the same hold
  this rule already gives a bale with a than on the road.

**Amended 02-Dec-2026 (PL-3) — no NEW bale number duplicates one in the sheet.**

> "I want only the bale number as primary key to address the bale and it's
> items inside. There shouldn't be any new bale number in the sheet with
> duplicates."

- A bale that ENTERS the stock sheet carries a number that is on no row of
  it: any warehouse, on the shelf, on the road or sold out. A file with one
  such number is stopped whole, at the upload and again at the approval.
  Nothing is left out silently, and the bot renumbers nothing: the new bale
  gets a number the sheet does not hold, in the file and on the bale.
- The **design is not a key** and never stops an entry (the same design
  comes in container after container; the container label tells the
  arrivals apart, rule 6b).
- Numbers that already repeat in the sheet stay as they are, and
  `bale_uid` goes on telling those rows apart. The rule is about what
  enters from now on.
- Two numbers are one bale when they differ only by spaces, letter case or
  the way one number is written (`0746`, `746.0` are `746`). A file that
  writes one number two ways is stopped as well.
- This tightens rule 5 ("sold is free") at the door it is enforced at.
  Enforced so far: the **Strict** Add Stock door (`stockImportService`,
  `addStockFlow`) and its approval (`inventoryService`,
  `bulk_receive_goods` with `uniqueBaleNumbers`). **Not yet** (owner's word
  needed on each): the Lenient mode of the same tile, 📥 Receive Goods and
  📷 Photo Receive, which still follow rule 5.
- Spec: `specs/PL-1_PACKING_LIST_UPLOAD.md` §PL-3.

**Amended 03-Dec-2026 (EDB-2) — a number recorded wrongly may be CORRECTED, to a number the sheet does not hold.**

> "Can you make a rule where an admin can change the bale number, making
> sure that the destination bale or the final bale number which they are
> going to change shall not exist in the existing sheet?"
>
> "The final conviction of editing the bale would be under one condition and
> rule: that is, the final bale number should not be present in the existing
> sheet. Everything else goes fine."

- The printed number stays the key. What may change is the number the SHEET
  holds for a bale, when it differs from the label: through ✏️ Edit Bale
  only (rule 1d) — an admin asks with the label photo, a second admin
  approves. Nothing else writes column A of a row that exists.
- **One rule: the new number is on no row of the stock sheet** — any
  warehouse, on the shelf, on the road or sold. The PL-3 test above decides
  (`0746`, `746.0` are `746`), and a number whose digits are the new number
  (`P6016`) counts as present. Checked when typed, at Send, and again at the
  approval on a fresh read, under the lock the container upload runs under.
- The new number is plain digits, 2 to 7 of them.
- Every row of that one bale takes the new number in one write — sold thans
  and thans in another store included — so it stays one bale. A row in
  another store is a than of the same bale only when its than number is not
  one the bale already has (and its received date and receipt do not
  contradict it): a store whose rows repeat a than number holds ANOTHER bale
  that shares the number — the mistyped-number case itself — and that bale
  keeps its number, its rows and its history. The old number is then free
  unless such a bale still holds it.
- **Two holds, both temporary** (about the moment, never about the number):
  a than of the bale is on the road or an open transfer names it; a request
  that is still waiting names the bale. The card says which, and what to
  finish first. Opening either needs the owner's word.
- The bale's history follows it: one `renumber` row in BaleMovements (rule
  6d), read back by every screen that joins history to stock. Printed
  history (ledger text, decided cards) keeps the number it was written with.
- A write that fails half-way is finished by the next ✅ Approve of the same
  request; it never renames twice.
- ↩️ Revert this sale, for a number a correction ever replaced, un-sells only
  thans sold to that sale's own customer — by the item's own `bale_uid`
  when the sale recorded one, else the number the bale carries now, then
  the old one, and only rows sold on the sale's own day. A freed number
  that another bale took later is never un-sold by mistake; an item that
  cannot be placed is left, named with its reason, and comes back through
  ↩️ Return goods.
- Enforced: `services/baleEditService.js` (`numberProblem`, `numberScope`,
  `apply`), `flows/editBaleFlow.js`, `services/baleRenumber.js`. Spec:
  `specs/EDB-2_BALE_NUMBER_CORRECTION.md`.

**Amended 15-Dec-2026 (EDB-3) — two numbers that are BOTH in the sheet may be switched.**

> "I need to switch the two bales with their bale number since the content
> inside the bale for them is incorrect. After swapping, it will get
> corrected. … Since this is a sensitive operation, make sure everything
> goes correctly."
>
> "You can swap the bail number instead only … No need to put the switch.
> Make it only possible when I am trying to change the bail from its
> previous one."

- The labels are right and the sheet's description is crossed: what the
  sheet lists under each number is really inside the other bale. A switch
  exchanges the bale number (column A) between the rows of the two bales, in
  one write. No other cell of those rows is changed (their updated-at cell
  is stamped), and no row is moved, added or removed.
- **This is the one exception to "the new number is on no row of the
  sheet"**: a number that another bale carries, when ALL of this holds, for
  both bales:
  1. each number is ONE bale (the number itself, never a number that only
     shares its digits); an old bale of another design or container with
     nothing left on the shelf is another bale and stops nothing, a second
     bale on the shelf or on the road under the same number does, **and so
     does an old bale that has the design of the bale about to take its
     number, in the same container** (the two would be one bale to every
     reader afterwards);
  2. every than of both is on the shelf, and **nothing was ever sold from
     either**: no sold row, no buyer, and no `sale`, `return`, `correction`
     or `restart` row in the bale's history (read per bale: rows under an
     earlier number of the same bale count, another bale's rows do not).
     The history is matched by number and container, never by design: a
     design corrected later leaves no link, so a sale on record under the
     bale's earlier design counts, unless another bale on the sheet carries
     that design and number. A sale recorded with no container that may be
     another bale's is passed over only when the two bales share one
     design: with two designs it always refuses, whether it is on record
     under the label's own design or under the design the label is about
     to take (a sale that names its container is never such a row);
  3. both are in one store, with all their rows;
  4. both are from one container and one receipt (with no receipt named,
     one received date; a row that names no receipt is placed by its date);
  5. no request that is still waiting names either bale, and no open
     transfer does (a transfer names its bales at its source and at its
     destination);
  6. the two do not read the same (design, shades, lengths, prices).
  The designs, the than counts and the lengths may differ.
- **Why it is stricter than a correction.** What happened to a bale stays
  with its printed number: every door finds goods by the label. A
  correction gives a bale a new number and its sold thans go with it,
  which is right. A switch would give a sold than to the OTHER label, which
  is wrong. So a pair with a sold than is not switched by this door.
- **No button, no tile.** The switch lives in the bale-number step of
  ✏️ Edit Bale and nowhere else: a number no row carries is a correction,
  as before; a number another bale carries opens the switch card, or the
  refusal with one line saying why a switch is not possible.
- **Two photos, always** (each bale's label with its cloth), whatever
  Settings `EDIT_BALE_PHOTO_REQUIRED` says. **Two different admins**: one
  asks, a different one approves, and the approval itself refuses a pair
  that is not two different Railway `ADMIN_IDS` admins. An admin by the
  Users sheet alone cannot ask for a switch: the door says so.
- **Done once, never twice.** A switch done twice puts the bales back, so
  the approval first looks for proof that it already ran (the request's own
  mark, the history row written for this request, or every row already
  carrying the partner's number), then checks the whole rule again on fresh
  reads, then sends ONE all-or-nothing write: the numbers, the history
  rows, the audit line and the request's mark together. A switch that is
  written cannot be rejected; ✅ Approve closes it. A wrong switch is undone
  by the same switch again (one case of legacy stock excepted: with two
  designs, when an old sold bale of the same design and number is on the
  sheet and one of the two names no container, the switch back is refused
  and the pair is put back by hand; spec section 16).
- **While a switch waits, both bales are frozen**, both ways, read from the
  waiting requests alone: the switch is not approved while another waiting
  request names either bale, and nothing that names either bale changes
  stock until the switch is decided. It stands on one condition: **whatever
  changes stock names its bales on its own request BEFORE it changes
  stock.** (An admin's own transfer dispatch now does: it records its
  picked numbers on its row before it moves anything, and a move found by
  row id refuses a row whose number is no longer the number picked.) A
  dispatch asks the freeze before it writes anything to a picked row, and
  the dispatcher's picker marks a held bale (`🔒`) and does not tick it.
  A new file that writes stock must be added to the smoke list S55.
- **The history stays with the printed number.** Unlike a correction, a
  switch does not send a bale's history after its rows: every row written
  under 759 stays with 759 (rule 6d, kind `switch`).
- Each number is copied in the form the sheet stores it (`0756` stays
  `0756`).
- Enforced: `services/baleSwitch.js` (`ruleProblem`, `soldOnRecord`, `judge`,
  `applyApproved`, `witnesses`, `freezeProblem`, `frozenProblem`,
  `frozenNumbers`),
  `flows/editBaleFlow.js`, `risk/evaluate.js` (`switch_bales`: ALWAYS +
  DUAL), `services/inventoryService.js`, `services/transferService.js`.
  Spec: `specs/EDB-3_BALE_SWITCH.md`.

**Amended 20-Dec-2026 (EDB-4) — a sale entered on the wrong bale is moved to the bale the goods left from.**

> "I want to change the bail number 6147 to the bail number 6148 since the
> bail which was selected to sell was incorrect, so I need to swap it."
>
> "Yes, please make a one-step door for 'sale entered on the wrong bail,'
> through which I can replace the bail number exactly. Everything else takes
> place by itself (internally) with proper logging. … Please make sure that
> the bill, which will be changed to the final bill number, must be
> available."
>
> On the rule in short and the layout: "Go ahead with the build and deploy".

- **The case.** Two bales W and R of one design, shade and container in one
  store. Staff opened the bale LABELLED R and sold from it, and each sale
  was entered on W. The labels and the packing recorded under each number
  are right; the SALE facts sit on the wrong number. A correction refuses
  (R is in the sheet) and a switch refuses (a than of W was sold).
- **The principle, restated.** What happened to a bale stays with its
  printed number (the switch's rule). This door corrects WHICH printed
  number the goods left from: it is the one place where a sale is taken off
  one label and put on another, and it does so only when a photo shows W
  still packed and a second admin agrees.
- **What is written.** For every sold than k of W, the rows W/k and R/k
  exchange the bale number (column A), in one write. No other cell changes
  (the updated-at cell is stamped), and no row is moved, added or removed.
  The sold rows keep their buyer, sale day, rate and row id, so they read
  as R's; R's paired shelf rows read as W's. No customer record, ledger
  row, invoice or stock total changes. EVERY sold than of W moves: single
  sales are not picked (a history row carries no than number, so a bale's
  sale history can only follow as a whole).
- **The rule** (`baleSaleMove.ruleProblem`), checked when the line is
  typed, at Send, and again at approval on fresh reads:
  1. R, the final number, is ONE bale, whole on the shelf in one store,
     with nothing on the road and **nothing ever sold from it**: no sold
     row, no buyer, and no `sale`, `return`, `correction` or `restart` row
     in its history as it reads today (the owner's condition: "must be
     available");
  2. W is ONE bale with at least one than sold, every other than on the
     shelf, nothing on the road. W's own earlier returns do not stop the
     door: its whole sale history follows the sales;
  3. the two are recorded alike: every row of both in ONE store (the sold
     rows' store included; a row with no store on record refuses), one
     design, one container (never an empty one), one receipt (with none
     named, one received date), one indent and one CS number. Every sale
     of W on record in the bale history names that same store: a sale row
     with no store, or another store, would not follow to R (the history
     link is written for the store), so such a pair is refused, and the
     refusal says it is a fault of the history (`A sale of 6147 is written
     in the bale history at Lagos, not at Kano office.` / `… with no
     store.` / `Its history cannot follow the sales: tell the developer.`).
     A history row with NO container that names another store cannot be
     told to be this bale's and is never reached by the link: it is passed
     over;
  4. each sold than k of W has R's than k, with the same shade and the
     same length; no than number is on two rows of either bale;
  5. no request that is still waiting names either bale, and no open
     transfer does;
  6. two different admins of Railway `ADMIN_IDS`: one asks, another
     approves.
  A than of R with no sold partner stays on the shelf under R, and the card
  counts it. Unequal lengths inside a pair are refused: the customer was
  charged for W's length and received R's than, and that case is the
  owner's to rule on.
- **No button, no tile.** The door is the bale-number step of ✏️ Edit Bale:
  `6147 to 6148`. When the typed number is another bale's **of the same
  design** and the switch answers "a than was sold" (or the typed bale has
  nothing on the shelf), this door is asked: it opens its card, or says in
  two short sentences why not. Which door answers a typed pair:
  - the open bale holds a sale, the typed bale is of its design: this door
    (its card, or its two sentences; when the reason is that the two bales
    are recorded differently, in than numbers, shade or length, the switch's
    own reason follows on a third line, because such a pair may have been
    typed for a switch);
  - nothing of the open bale was sold and the typed bale holds the sale:
    `Nothing of 6148 was sold. The sold thans are on 6147: type 6147 to 6148.`,
    said only when the pair typed that way round passes the whole rule
    once what can change is put aside (a than on the road is read as on
    the shelf, every than that can move as in the store where the sales
    are, nothing as waiting): a reason that passes with time must never
    hide one that never will (two receipts, another indent, sold thans
    in two stores: a sold than never moves). Else the switch's answer.
    The pair that line names, typed on the screen that said so, opens
    THAT bale and its card: by the numbers as the sheet stores them
    (`06148 to 6147` is the same pair) and by the rows the line was
    judged on (it never asks "which physical bale?" for a number that
    also lives elsewhere); only until the next tap or typed line; and
    never over changes of the open bale that were not sent, a new number
    included (it says to drop them first, and the bale stays open). A
    bale that is no longer on the sheet under that number, or a stock
    that cannot be read, is said in one line and bale W stays as it was;
  - two designs, or two whole bales with an old sale on record: the switch's
    answer, as before this door existed.
- **One photo** (W, still packed, with its label), whatever Settings
  `EDIT_BALE_PHOTO_REQUIRED` says.
- **Done once, never twice**, on the switch's terms: proof that it already
  ran (the request's mark, a `salemove` history row written for it, or
  every pair already exchanged), then two admins, then both bales exactly as
  they were sent (rows, buyers, sale days, pairs), then the rule again,
  then ONE all-or-nothing write of the numbers, the two history rows, the
  audit line and the request's mark. A written correction cannot be
  rejected; ✅ Approve closes it. It is undone by the same line typed the
  other way (`6148 to 6147`), while neither bale has changed since.
  **Numbers exchanged by hand in the sheet while the request waits** (every
  pair reads exchanged; no mark and no history row of this request): the
  approval runs the SAME checks as any other, on a copy of the stock in
  which only the numbers of the pair rows are put back (both bales exactly
  as sent, no empty row in the stock, the whole rule, two admins), and the
  numbers typed by hand must be in the form the rest of each bale holds
  (`06148` beside `6148` is one bale in two forms: refused). When
  everything else is as it was sent it writes NO stock cell, records the
  two history rows, the audit line and its mark, and tells every admin that
  the numbers were changed by hand before the approval. When anything else
  differs it records nothing and says so with the way out (`… The sheet
  already shows the numbers of these sales exchanged, by hand, not by an
  approval: nothing was recorded. Put the two numbers back in the sheet as
  they were, then reject this request. …`). Such a request cannot be
  rejected while the numbers stay exchanged: a rejection would leave them
  exchanged with no history behind them (the customer's supply would read
  under the wrong bale). ✅ Approve records the change, or the two numbers
  are put back first. 🩺 Data Health C12 says the same about a correction
  that waits in that state.
- **While it waits, both bales are frozen**, exactly as for a switch (the
  same helpers read both kinds of request), so nothing waits across it: a
  request raised before it would carry the row id of a row that holds the
  other number afterwards. The admin's typed `/revert_packages` is held too
  (a sale correction's bale HAS sold rows, a switch's has none): an un-sell
  with no approved request behind it asks the freeze in the stock engine
  (`stockEngine.assertNotHeld`) before it changes a row. Two more holds,
  for a waiting switch as well: **a store rename waits** while a switch or
  a correction names that store (the hold is read by store), and **a
  dispatcher's picker is read again from the stock once a request that
  held ANY bale of its own lists was decided** (asked at a tap on a held
  bale, whichever one; a request decided elsewhere in the store changes
  nothing on this screen): an approved request changed what the bales are,
  so every chip he still sees is out of date. The ticks that still stand are
  kept (never on a bale that is held now), that tap ticks nothing (rule
  2), and one line says so (`🔓 R-4F72 was decided: the bales here were
  read again. Check what is ticked.`). The chips of a picker that was
  read again carry its revision, so a late tap of a chip drawn from the
  earlier lists is answered (`The bales were read again — use the card on
  screen.`) and never resolved, by its position, against the new lists; a
  picker never read again has none and is exactly as before. It keeps the
  form it was opened in, and when the new card cannot be drawn, his next
  tap of an old chip is answered and draws it, with its one-time line. A
  chip of the older picker ticks only on the screen it was drawn for (the
  grid, or the search results), in exactly its own shape: from the review,
  the date or the photo step it is answered `That card is out of date —
  use the card on screen.` and ticks nothing. Before, the tap ticked the
  chip as drawn, and the dispatch then refused the load with the advice to
  decline the transfer.
- **After it, both numbers are handled by the goods.** ↩️ Revert this sale
  on a sale of either bale, entered before or after the correction, takes
  back only the thans sold to that sale's own customer on its day, never
  "every sold than of the bale" (rule 6d, `salemove`). Decided requests,
  their cards and paper bills keep the old number as text.
- Enforced: `services/baleSaleMove.js` (`ruleProblem`, `judge`,
  `applyApproved`, `witnesses`, `rejectable`), `services/baleSwitch.js` (the
  freeze, for both kinds), `services/baleRenumber.js` (the sale side),
  `flows/editBaleFlow.js`, `risk/evaluate.js` (`move_bale_sales`: ALWAYS +
  DUAL), `services/inventoryService.js`.
  Spec: `specs/EDB-4_SALE_ON_WRONG_BALE.md`.

## 1b · One live number, one design — guaranteed at sheet entry

**Locked 23-Aug-2026 (owner, during CARD-4).**

> "Every time the bale which is taken in the inventory sheet is unique
> (primary key). If there is any duplicate bale number that exists, then it
> will be sorted out during the entry of those numbers in the sheet, making
> sure there is no conflict between two bales having the same shared common
> number and having two different designs."

- Among LIVE stock, a printed bale number maps to exactly **one design**.
  Humans guarantee this at data-entry time; the bot may **assume** the
  mapping is unique and must not build flows around the conflicted case.
- Therefore: **no new ambiguity UX** (no "which design is 1003?" pickers,
  no multi-design accommodation) in any upcoming feature. Rule 6's
  "which warehouse?" ask stays — same number in two STORES is legitimate;
  same number under two DESIGNS is not.
- When code nonetheless DETECTS two designs under one live number, that is
  a **sheet-entry error**: be loud (flag it as a data error naming the
  bale, keep DMing admins until fixed), never guess a design, never
  silently zero a figure because of it (the CARD-4a incident), and never
  quietly pick one side.
- Enforced: GRN/intake live-collision rejection (rule 5),
  `baleAuditReport` boot scan (clusters spanning designs → admins DM'd
  until resolved), `consistencySentinel` daily check, and the card
  builders' refuse-to-guess posture (`enrichBundleItems`).
- Standing practice: every future feature's pre-implementation
  understanding states how it treats bale identity under this rule.

## 1c · Money is registered only against a verified employee Telegram ID

**Locked 23-Aug-2026 (owner, HARD RULE), after the OPAY/Muhammad card.**

> "Any approval which comes for like this has to have linked with telegram
>  ID associated as employee before. Make it as hard business rule."

- A payment ACCOUNT may be registered for an employee only when their
  Telegram ID already exists as an **ACTIVE row in the Users sheet**
  (onboarded via HR → Add User). Being on the env admin/employee list is
  NOT enough — a payee is a person on the register, not an ID in config.
- The approving admins must SEE the linkage on the card
  (`Linked Telegram: <name> · <id> ✓ registered employee`). A card with no
  linked identity says so and tells them not to approve.
- **Checked twice, deliberately:** at the door (nothing unverified is ever
  queued) and again in the EXECUTOR at approval time — so a request raised
  while someone was an employee cannot become a payable account after they
  were deactivated or removed.
- **Fails closed.** If the Users sheet cannot be read, the answer is
  refuse-and-retry; "cannot prove employment" must never read as approved.
- Contractors have no Telegram identity by design: PAY-1's rule stands in
  for it — an **admin** registers a contractor account and the card states
  that an admin is vouching.
- Because payment REQUESTS can only reference registered accounts, gating
  registration makes every downstream payment inherit the guarantee.
- Enforced: `services/employeeIdentity.js` (the one guard), `flows/
  paymentFlow.js` (door), `services/inventoryService.js`
  (`register_payment_account` executor), `services/paymentCards.js` (card).

## 1d · A bale's physical attributes are corrected on the card, dual-admin, never by a silent rewrite

**Locked 02-Sep-2026 (owner, the 6061 case — a 60-yd than that was two 30-yd pieces).**

> "The small quantum of change … a bale's details having the difference of
> physical attributes coming from the sheet. Edit the Telegram card of the
> bale in place, gated through dual admin approvals; upon the changes it
> creates the CRUD operation on my main inventory sheet."

- **One door:** ✏️ Edit Bale (`edit_bale`, dual-admin, label photo as
  evidence per rule 3). Editable there: design, shade, indent, yards per
  than, adding a than. **Never** there: status, customer, sale date, price
  (sales / returns / finance doors), warehouse (transfers).
- The executor re-reads the bale and **refuses if any row moved** since the
  edit was proposed; new thans take the next free number and a generated
  uid, **appended at the bottom** — than numbers are never renumbered.
- The Inventory sheet stays the single source of truth and the owner may
  edit it by hand: identity is `design | number | container`, not the uid;
  append, never insert; leave in-transit rows alone.
- Deferred by the owner: removing a than (shape undecided); money effects of
  a shrunk sold than (financial reconciliation later).
- Enforced: `flows/editBaleFlow.js`, `services/baleEditService.js`,
  `risk/evaluate.js` (ALWAYS + DUAL). Spec: `specs/EDB-1_EDIT_BALE.md`.
- **Amended 03-Dec-2026 (EDB-2):** the bale NUMBER is editable at this door
  too, under the one rule of §1 (the new number is on no row of the sheet).
  Unlike the other header fields it is written on every row of the bale,
  sold and other-store rows included, and it is refused while a than is on
  the road ("leave in-transit rows alone" stands). Shortest path: type
  `6061 to 6016`, send the label photo, ✅ Send.
  Spec: `specs/EDB-2_BALE_NUMBER_CORRECTION.md`.
- **Amended 15-Dec-2026 (EDB-3):** in the same number step, a number that
  ANOTHER bale carries switches the two (rule 1, 15-Dec amendment). Two
  lines above read differently for a switch, and only for a switch:
  "never there: price": the price shown under a number may change, because
  the price stays with the cloth (the card prints both prices when they
  differ); and "removing a than is deferred": a number listed with 6 thans
  may read 5 afterwards, because it now reads the other bale's rows. No row
  is deleted, no status, customer, sale date or store is written.
  Spec: `specs/EDB-3_BALE_SWITCH.md`.

- **Amended 20-Dec-2026 (EDB-4):** in the same number step, a number that
  ANOTHER bale carries, when a than of the open bale is sold and the other
  bale is whole on the shelf, moves the open bale's sales to it (rule 1,
  20-Dec amendment). One line above reads differently for it, and only for
  it: "no status, customer, sale date or store is written" still holds cell
  for cell, but a number listed with four sold thans reads whole
  afterwards, and the other number reads four thans sold, because each
  number now reads the rows of the pairs. One photo, of the bale that was
  believed sold, still packed.
  Spec: `specs/EDB-4_SALE_ON_WRONG_BALE.md`.

## 1e · Hand edits to the Inventory sheet keep the bot's grammar

**Locked 08-Sep-2026 (owner: "Go with your plan in phases", ISC-1).**

The Inventory sheet is the single source of truth and the owner edits it
by hand (rule 1d). The 04-Sep export showed what a free hand does over
six months: 105 sold rows dated `cashmere 12-February-2026` (unreadable
to every date window), one shade spelled `4-5.` beside `4-5`, one buyer
under four spellings, and 2,853 rows whose identity was their row
position. A hand edit is welcome; it must speak the bot's grammar:

- **Dates** (DateReceived K, SoldDate M): one date per cell, nothing else
  in the cell — type `2026-02-12` (or any shape the normaliser reads:
  `12-February-2026`, `12/02/2026`); never a word in front of it. The
  cell's DISPLAY is a column format, not something typed per row.
- **Buyer** (SoldTo L): spelled exactly as the Customers row — copy it,
  do not retype it. A new spelling is a new person to seven readers.
- **Shade** (E): match the spelling the design already uses (the chips in
  the shade picker are the reference); no trailing dots, no free words.
- **Never sort or insert rows** while any row has a blank `bale_uid` (R);
  after ISC-1's backfill every row carries a permanent id and sorting is
  safe. Append at the bottom, never insert (rule 1d).
- **Never reformat column V** (`arrival_batch`) or write a container label
  in a new shape (audit F3): a text label beside date-typed cells splits
  one container into two.
  **Amended 03-Dec-2026** (owner, with his ruling of 14-Aug-2026 put in
  front of him: *"Keep Dec26B"*): a second container that lands in the
  same month takes the month's label and a letter, `Dec26B` beside
  `Dec26`. It is plain text by design: Google cannot read it as a date,
  and no reader of a label depends on its shape. This replaces "labels
  graduate to an exact date" (audit F3, 14-Aug-2026). The first
  container of a month keeps the plain shape, and a label already in
  the sheet is still never rewritten or reformatted.
- **Price** (J) is a number or blank — never text, never a symbol.
- The sentinel now reads the sheet nightly for exactly these slips
  (C9 unreadable sale date, C10 duplicate uid, C11 two spellings of one
  shade) and DMs the admins; the audit script lists every row on demand.
- Enforced: `services/inventoryAudit.js`, `services/consistencySentinel.js`
  (C9–C11), `scripts/audit-inventory-sheet.js`. Spec:
  `specs/ISC-1_INVENTORY_SHEET_CLEANUP.md`.

## 1f · A bale of mixed colours keeps no shade, and reads "Mixed"

**Locked 04-Dec-2026 (owner, on the container of invoice SA/2026/594: "the
packaging of some of the bales has all or some colours/shade mixed together
in a bale … I don't need to update the colour/shade or find out the bale
with the colour or shade. But I need to upload the image of that catalogue,
which exists inside that design … The same goes for the operation in
transfer by tap when there is no explicit shade mentioned"; on the
improvements proposed the same day: "Go with the recommendation of
others").**

- A bale that holds several colours keeps an **empty shade cell** in the
  Inventory sheet. No colour is recorded per than and none is looked up.
  The design's catalogue picture carries the colours.
- Such a bale works on every door a bale with a shade works on: transfer
  (tile, cart, typed line), supply request, sale, return. A door never
  refuses a bale, or fails to find it, because its shade cell is empty.
- On a screen a no-shade bale, or a group of them, reads **Mixed**. The
  word is display only: it is never written to a sheet, a request, a
  session key or a callback, and never handed to a lookup. Nobody types
  `Mixed` into the sheet either: the shade cell of such a bale stays
  empty (a cell that says `Mixed` would be a shade of that name, a
  different thing that looks the same on a screen).
- **Two meanings of an empty shade.** On a stock row, or a group or line
  built from stock rows, empty = no shade = Mixed. On a request line a
  person wrote without naming a shade (a linked customer's design-level
  request, an order, a sample), empty = none was named, and is not Mixed.
- A shade cell that says `DEFAULT` or `(NO-SHADE)` (any letter case) is
  read as empty: those are the stand-ins older code used for "no shade".
- A person may type the word back. It still never reaches a lookup as a
  shade: `Stock 90253-A mixed` answers with the design's stock, and
  `Price 9006 mixed 1500` is not queued (it would change no row); the
  person is given the line that works.
- A design that has only no-shade stock has one option at the shade step,
  so the step is passed (§2: one option is navigation, not selection).
- A real shade reads exactly as before. No customer paper changes.
- Enforced: `src/utils/shadeWords.js` (`isNoShade`, `sameShade`,
  `shadeWord`, `shadeLabel`, `keyWord`), used by `transferService`,
  `transferFlow`, `bundleSaleFlow`, `typedRouter` and every screen that
  prints a shade group. Spec: `specs/MIX-1_NO_SHADE_BALES.md`.

## 2 · The bot NEVER selects physical stock

**Locked 02-Aug-2026 (TRF-15), after transfer 02Aug·01** — FIFO pre-ticks
logged bales 867/842/873/863 while the truck carried 869/843/874/864.

- No FIFO picks, no auto-pick buttons, no smart-pack baskets, no pre-ticked
  chips — anywhere: transfer, dispatch, sale, return, or any future flow.
- **Confirmation of physical goods comes only from the warehouse operator.**
  Suggestions/guidance are allowed (e.g. "📌 Ordered: 869, 843"), but the
  operator must tick every unit himself; the bot never pre-applies.
- Auto-advancing a step that has exactly ONE option (e.g. a design with a
  single shade) is navigation, not selection — allowed.
- Enforced: `transferFlow` picker (all lines open unticked, Dispatch button
  withheld at zero ticks), `transferService.dispatch` (refuses calls
  without explicit picks), Bundle Sale Smart-Pack retired. Spec:
  `specs/TRF-14_PINNED_BALES.md` (TRF-15 section).
- **Clarified 25-Sep-2026 (SELL-T3c, owner: "I want this to be auto
  selected with option to make changes as existing"):** a bale the
  human TYPES whole — `771` in a `Sell 771, 6189/5 …` line — loads every
  available than of that bale, the same as tapping `📦 Take whole bale`.
  Naming the bale names its thans (SELL-T1 has loaded typed whole bales
  since 20-Jul); the bot chooses nothing and substitutes nothing. The
  chips then open ticked so he can drop one. `771 x3` still opens
  unticked — three of six is a choice, and the choice is his. Spec:
  `specs/SELL-T3_TYPED_THAN_LIST.md` (SELL-T3c section).
- **Clarified 19-Dec-2026 (TRF-26, owner: "make sure the steps you have
  proposed are minimised for my warehouse boy"; on the layout: "Go with
  all your recommendation above"):** a tap that takes a WHOLE, NAMED set —
  `📦 Take whole bale`, `✅ Tick all` on a return, and on a transfer
  `All N loose thans` of a line or all the thans of one opened bale — is
  the operator's own tick of every unit in that set. Nothing is ticked
  before he taps, every such tick can be undone, and the bot still chooses
  nothing. When the load of a line equals the order, the picker opens the
  next line by itself: navigation, as the one-option rule above. Spec:
  `specs/TRF-26_BALES_AND_LOOSE_THANS.md`.
- **Clarified 20-Dec-2026 (EDB-4):** when the sales entered on one bale are
  moved to another (rule 1), the bot pairs each sold than with the SAME
  than number of the other bale. That is identity, not selection: the admin
  named both bales, every sold than moves, and a pair that does not match
  in than number, shade and length refuses the whole request. The bot
  chooses no goods.

## 3 · Source-of-truth chain: goods → image → operator → approval

**Locked 02-Aug-2026; photos mandatory since TRF-6.**

- The physical goods are the truth; the **image (photo/PDF)** is their
  record; the operator confirms against it; the admin approves. In that
  order — nothing skips a link.
- Dispatch and receipt each REQUIRE a load photo/PDF; the action applies
  only when the file lands. No skip buttons.
- Numbers read from an image (snap sale / snap transfer) are a legitimate
  pick source — the image IS the truth. Ambiguous OCR matches must ask a
  human, never guess.
- Future: TRF-13 (owner: "later") will machine-read the dispatch PDF
  against the logged bales and flag mismatches before ✅ Received.
- **Exception (AUD-P1, the owner's go 30-Dec-2026):** the PDF of a store's
  pictures that ends a warehouse audit is accepted at once, with no admin
  approval. The counts it stands on are already matched and it moves no
  stock; every admin receives it and any admin can ask for a new one (§29).

## 4 · Typed orders pin their numbers; deviation is loud, never silent

**Locked 02-Aug-2026 (TRF-14).**

- When a requester types bale numbers, those numbers ride the order to the
  end: shown on every card, shown to the dispatcher as ordered guidance.
- The dispatcher MAY dispatch different bales (physical truth wins), but
  the confirm screen must say so in words ("order asked for *869* — you
  are dispatching *867* instead") before the button.
- **Extended 19-Dec-2026 (TRF-26, owner: "give him the option to select the
  loose than or complete bales or both. Give me more flexibility"):** the
  same holds for the MIX and the quantity of a transfer. The order is a
  guide: the warehouse person loads complete bales, loose thans or both of
  the ordered design and shade, up to everything the store holds of it,
  and every difference from the order — less, more, another mix — is said
  in words on his review screen, on the admins' approval card and on the
  record (`⚠️ ordered 2B + 6t`). He cannot add a design or a shade the
  order does not name. A warehouse person's load still waits for an admin
  before stock moves (rule 8, TRF-18).

## 5 · Bale-number collisions: live is blocked, sold is free

**Locked 02-Aug-2026 (TRF-INT rules 1–2).**

- GRN/intake must reject a bale number that is **live** (available or
  in-transit) in that same warehouse — per-line rejection naming the
  clashing bale. A **sold** number may be re-intaken (new physical bale).
- A bale in transit exists in NEITHER warehouse's stock and cannot be
  requested or dispatched again; the dispatcher gets a definite error
  naming its state ("869 is IN TRANSIT, headed to Kano office").
- Enforced: `inventoryService` receive executors (`liveBaleConflicts`),
  `goodsReceiptFlow` submit gate, `transferFlow` search notes,
  `baleAuditReport` boot scan (DMs admins until duplicates are resolved).
- **02-Dec-2026:** at the Strict Add Stock door a sold number is no longer
  free, and a number in another warehouse stops the file too: see the
  amendment to rule 1 (PL-3). The doors named above still follow this rule.

## 6 · Every stock action is warehouse-pinned

**Locked 02-Aug-2026 (TRF-INT rule 3 + OPEN_ITEMS 12e / TRF-INT4).**

- Cards always show WHICH warehouse a bale is acting from — requester and
  admin ends alike.
- Sales, returns, and transfers act only on rows in their own warehouse:
  one action can never flip same-numbered bales in two warehouses. A typed
  number live in two warehouses gets a "which warehouse?" ask.

## 6b · Reports bifurcate by container

**Locked 02-Aug-2026 (SDG-2).**

- Several arrival containers now run at once, so a cumulative per-design
  figure that clubs every arrival answers nothing. Supply reports pick a
  container FIRST and scope every level below it — including the "total"
  side of a supplied/total pair.
- The picked container rides the header of every card beneath it, and
  "🌍 All containers" stays available for the deliberate cross-arrival view.
- Container labels match case-insensitively; unlabelled rows bucket under
  `(unlabelled)` rather than disappearing.
- **Exception (SFS-2, the owner's sketch, 29-Dec-2026):** 📦 Supply Details →
  🏭 Warehouse wise asks for no container. The sketch goes from the warehouse
  straight to its designs, then their dates. The design screen says
  `all containers`; the date card names the container, and goods of two
  containers on one date are separate lines.

## 6b · The words: than, bale, bundle, container

**Recorded 31-Aug-2026** at the owner's request ("making it clear would have a
consistent meaning all across the business dependencies"), from how the code
actually stores goods.

- **Than** — the atom. One Inventory row = one than: a physical roll with its
  OWN yardage (typically 25–30 yd, it varies per than). Everything the bot
  knows is derived by grouping than rows at read time.
- **Bale** — a grouping, not a stored object: the set of than rows sharing one
  printed bale number (plus warehouse and `bale_uid`, since printed numbers
  recycle across arrivals). Hard invariant: one bale = one **design** (rule
  1b, enforced). One bale = one **shade** is only a Lagos convention — Kano
  poly-colour bales carry ~6 shades, one per than row.
- **Bundle** — NOT a unit. Never a column, never a quantity. It exists in two
  code senses only: `sale_bundle`, the action code for "a cart of items
  approved as one sale" (whole bales or loose thans), and the name of the Kano
  than-picking tile. `StockTakes.*_bundles` columns are MISNAMED and hold
  loose-than counts.
- **Container** — the arrival batch (`arrival_batch`, e.g. "Mar25"): the
  shipment goods came in on. Not a quantity word. (`ProductTypes.container_label`
  is the packaging word — "Bale" for fabric — and is the only other legitimate
  use; a card saying "N container(s)" for bales is a bug.)
- **Yards** — the continuous measure. Every than carries yards; all money is
  per yard — the unit is management's (§17; reworded 09-Sep-2026 on the
  owner's CUR-1 ruling R16, from *"all money is Naira per yard"*). Yards are
  the only universally additive figure across mixed bale/than records, so any
  gap or reconciliation arithmetic settles in yards.

## 6c · One quantity grammar: B, t, or "..B + ..t"

**Locked 02-Aug-2026 (TV-8).** Supersedes the per-screen unit choices.

**Amended 31-Aug-2026 — packaging wins.** The two reasons below collided on one
case: a whole, unopened bale sold from a than-visibility store read "1B" on the
approval card (CARD-5, item's own packaging) and "8t" in the sold-history
drills (reason 1, store-based). The owner ruled for the item's own packaging —
the same ruling he locked for the DML-1 movement ledger ("each line speaks the
item's OWN packaging; a movement that took the whole roster counts in bales,
anything less in thans"). Reason (1) is therefore demoted to what it started
as: a **stock-listing display preference** for than-visibility stores. A
SALE or MOVEMENT line is typed on whether the customer took the whole roster,
never on which store it left. Engine alignment (`formatQty`'s than-visibility
branch in the sold-goods drills) is a pending follow-up; the approval card,
invoice and movement ledger already obey the amended rule.

**Amended 23-Nov-2026 — a store's stock (TV-9).** The owner, on the 📦 Supply
Request store screen (`🏭 IDUMOTA · 201B + 4t`, `🏭 Kano office · 273t`,
`🏭 Lagos · 102B`): *"you can see that Kano office is showing only in Thans
with suffix T. Make sure the bales which are open will always show in Thans
plus the bales which are closed, showing all the Thans available in that will
be treated as bales with suffix B. So please make this correction for Kano
office, showing both in B and T."* What a store **holds now** (its available
stock) is counted the same way in every store, than-selling ones included: a
**closed** bale — every than of the bale still available in that one
store — is `1B`; an **opened** bale counts its remaining thans as `t`
(`1B + 3t`). Reason (1)'s stock-listing preference no longer applies to a
store's holding on the screens that obey TV-9: the supply request's store
chips and its Total (the Total is the sum of the chips), 📦 Check Stock's
`Available Σ` and By-shade lines, and the 🎨 Stock-by-shade card's ✅ Available
section. A bale split between two stores is loose thans in each, and a than
with no printed bale number is a loose than. What was sold, supplied, returned
or moved, and carts and requests, are unchanged. The screens not yet switched are listed in
`specs/TV-9_STORE_STOCK_BALES_AND_THANS.md` and wait for the owner's word.
TV-9b (same day, owner: *"Go with all your recommendations"*): on the supply
request's design and shade screens a than-selling store prints its remaining /
opening pair in the same grammar — `📊 1B + 3t / 3B`, `9006 (1B + 3t / 3B)`,
Take ALL `(1B + 4t)` — where the opening half counts a bale as `1B` only when
every than of it was received for that design or shade (so one shade of a
multi-colour bale is `1t`, never `1B`). Bale stores keep their bales pair
(`2B / 2B`), and the 🚚 in-transit chip and the "How many bales?" card are
unchanged.

> "Only the customer taking the goods from an allowed store (Kano office,
> Lagos office) will be showing thans. Remaining will be showing bales with
> suffix B, or bales plus thans ..B + ..t."

- A quantity is counted in **thans** for two independent reasons, and both
  fold into one label: (1) the goods left a than-visibility warehouse
  (Settings `THAN_VISIBILITY_WAREHOUSES`), or (2) the customer took only
  PART of a bale — a bale-only store that starts breaking bales ("moving
  the warehouse into small store"). Everything else counts in **bales**.
- Whole bales first, then every loose than from either source, added:
  `6B` · `250t` · `4B + 21t`.
- **Never print both units for the same goods.** "2B · 4 thans" counted
  one delivery twice and is banned.
- "Whole" means the customer took EVERY than of that bale, judged against
  the bale's full than roster (all statuses), keyed
  design|packageNo|arrival_batch so a re-used printed number in a
  different container stays its own bale.
- Yards are a measure, not a packaging unit — they still print alongside.
- Engine: `unitDisplayService.createQtyLabeller()` / `formatQty()`. Any new
  screen showing a fabric quantity uses it; hardcoded `${n}B` / `${n}t`
  is a bug.
- Navigation tiles that describe a **stock position** rather than what a
  customer received (container and category filter chips, the design
  remaining / opening pair) keep their stock-position form rather than the
  sold-goods rule — owner's call, so the pairs stay readable. The pair is counted in **bales** in a bale store
  (`2B / 2B`) and, in a than-selling store, as **closed bales + loose thans**
  (`1B + 3t / 3B`, TV-9b). A store's holding on the three TV-9 screens
  follows the 23-Nov-2026 amendment above.
- **TRF-21 (owner default, 30-Sep-2026):** a transfer row part-way through
  its receipt prints `received/logged` bales — `6/10B` — on the 🛂 inbox,
  📋 list and My Tasks rows (the TRF-20 row shape; the legend explains it).
  A row rejected after a partial delivery keeps the fraction (`❌ … 6/10B`:
  six at the destination, four sent home). Transfers move whole bales, so
  the row stays in B.
- **TRF-26 (owner, 19-Dec-2026):** a transfer that carries loose thans
  counts complete bales and loose thans — `4B + 19t`, part-way
  `2/4B + 6/19t`; the sentence above holds only for a transfer with no
  loose thans. On a transfer a **complete** bale is one every than of which
  is available in the source store, judged on the whole bale (design,
  number, container), never on one shade of it. **The one exception to
  "never print both units for the same goods"** is the `Total thans:` line
  of a logged transfer, which always says how the total is made up —
  `Total thans: 39 (20 in 4 bales + 19 loose)` — because the owner made the
  total of thans the check figure of a repacked load ("the overall count
  of total thans for this transfer remains the same. Keeping that as a
  source of truth"). The total is never written with the unit letter
  (`39t` would read as loose thans, rule 7). The `Total thans:` line is on
  the FULL cards of a logged load that carries loose thans or went beyond
  its order (the warehouse person's review and seals, the admins' approval
  and receipt cards, the receiver's card, the detail card) — not on
  one-line notices, list rows or My Tasks. A transfer whose order and load
  carry no loose thans and that is not beyond its order keeps today's
  words, `· 9 bale(s)` and ` • Shade 3 ×3` (last check, 19-Dec-2026).
- **Noted 20-Dec-2026 (EDB-4):** the card of a sale entered on the wrong
  bale counts thans in WORDS (`6147 · 4 thans sold · 1 on the shelf`,
  `6148 · 5 thans on the shelf · 150 yd`), as the switch card does. It
  describes two named bales than by than, not a quantity of stock, so the
  `B` / `t` letters are not used on it; the layout is the owner's, signed
  off word for word.
- **SFS-2 (the owner's sketch, 29-Dec-2026):** 📦 Supply Details →
  🏭 Warehouse wise counts **thans first in every warehouse**, Lagos and the
  other bale stores included (`07 Feb · 2t`; his words: "with suffix T, how
  many units of than were supplied from there"). Bales are a switch on the
  same screens, `Show in bales + thans`: there a bale is `1B` when ONE
  customer took every than of it on ONE date from that warehouse, Kano
  included (packaging wins, 31-Aug-2026), counted supply by supply and added
  up, so chips, headers, lines and totals always agree. A whole bale of
  several colours is one line, `Multi-colour · 1B (6120)`; its colours are in
  the thans view. 🏬 Store Sales and 📒 Customer Supplies still print a whole
  Kano bale in thans (the pending follow-up above).

## 6d · Bale movement history lives in its own sheet

**Locked 03-Aug-2026 (BMV-1).** The owner first approved two Inventory
columns, then reversed: *"please don't add any unnecessary columns in
inventory sheet. but you can add in different sheet."*

- **The Inventory sheet takes no movement columns.** Its Status and
  Warehouse remain the current truth and its shape stays A..W. Adding a
  column there needs a fresh owner ruling — "we already have the data" is
  not one.
- Every state change appends one row per **BALE** to the **BaleMovements**
  sheet: `MovedOn · BaleNo · Design · Shade · Container · Thans ·
  FromState · ToState · Kind · Ref · User · Current`.
- `MovedOn` is the **business date** — the day the goods physically left,
  the sale date, the return date. Never the machine write time, which is
  the sheet's own Timestamp column.
- `FromState`/`ToState` are `<status> @ <warehouse>`, and `FromState`
  carries the ORIGIN (`in_transit @ IDUMOTA`) — a row's Warehouse column
  is rewritten to the destination at dispatch, so the origin would
  otherwise be lost.
- `Current` marks each bale's newest row, so "what is on the road and
  since when" is a one-filter answer. Identity for that flag is
  design|bale number|container, because printed numbers are re-used across
  arrivals (§5).
- Append-only: rows are never edited or deleted, so a bale's whole chain
  survives. Intake writes nothing — it is a birth, not a transition, and
  GoodsReceipts is already the intake record.
- **`Ref` is per-BALE, and `Kind` tells a return from a correction
  (RET-2, 07-Aug-2026).** A batch flip must stamp each bale with its OWN
  buyer — an unscoped revert legitimately spans two stores (§5), and the
  Supply Ledger scopes a customer by this column. `return` means an
  APPROVED customer return and is the only thing the ledger credits;
  `correction` means an admin un-did a mis-entered sale (`/revert_packages`)
  — no approval, no goods moved — and erases that sale from BOTH sides of
  the ledger instead of showing the customer a return they never made.
- **`restart` is the bot putting back a half-done sale's own thans in the
  same pass that sells them again (QTA-2, 27-Sep-2026; owner: "it should
  revert and restart for complete sale").** Sold → available, dated the
  day of the restart, `Ref` = the customer; the very next rows are the
  same thans sold again on the request's own sale date. It is neither a
  `return` (no goods came back — never a credit) nor a `correction` (the
  sale is not erased — it is re-made), so the Supply Ledger and the
  movement ledger (DML-1) ignore it and keep ONE supply. The Postgres
  stock_events shadow, whose event list is closed, records the same state
  change as a `correction`.
- **`renumber` is a bale's number being corrected (EDB-2, 03-Dec-2026;
  rule 1).** One row per corrected bale: `BaleNo` = the NEW number, `Ref` =
  `was 6061` (`was 6061 | 9006` when the same request changed the design),
  FromState = ToState — nothing moved. It takes the `Current` flag from the
  old number's rows. It is not a sale, a return, a transfer or a
  correction of a sale, and no ledger counts it; it is the link every
  reader of this sheet follows (`services/baleRenumber.resolver`) so the
  rows written under the old number stay with the bale. It applies only to
  rows written before it: a freed number given to another bale later keeps
  that bale's own rows. The older rows are never rewritten. When another
  bale shares the old identity and keeps the number, the row is scoped to
  the corrected bale's stores (`Ref` = `was 6061 @ IDUMOTA; Lagos`): only
  history written in those stores follows it, and the other bale keeps its
  rows and one `Current` row. A bale whose rows sit in several stores notes
  them without scoping anything: `was 6061 [IDUMOTA; Lagos]`.
- **`switch` is two bales' numbers being exchanged (EDB-3, 15-Dec-2026;
  rule 1).** One row per bale: `BaleNo` = the label, `Design` / `Shade` /
  `Thans` = what that label holds AFTER the switch, `Ref` = `with 756 |
  was 5t` (the other label, and the than count this label had before),
  FromState = ToState, `User` = `approval:<request>`. It becomes the bale's
  `Current` row. **No reader follows it:** what happened to a bale stays
  with its printed number, so every earlier row written under 759 stays
  with 759. It is not a sale, a return, a transfer or a correction, and no
  ledger counts it. No `renumber` row is written for the numbers (two of
  them would send both bales' history to one number).
  Only when the two designs differ, one more row per bale, kind `renumber`
  with the NUMBER UNCHANGED (`Ref` = `was 759 | 9059`) and no `Current`
  flag: the label's earlier rows follow it to the design it reads now. That
  is the one use of a `renumber` row for a design alone.
  The rows of one switch are written in the same all-or-nothing write as
  the numbers themselves, with the `Current` cells they change; the `User`
  cell is the proof the approval looks for before it would run again. A
  move logged before a switch carries the than count the sheet held then:
  `/movement` reads an earlier whole-bale move by the `was Nt` of the first
  switch row written after it.
- **`salemove` is the sales of one bale moved to another (EDB-4,
  20-Dec-2026; rule 1).** Two rows in the same all-or-nothing write as the
  numbers, each the bale's `Current` row, `User` = `approval:<request>`,
  FromState = ToState, `Thans` = the sold thans moved:
  - for the bale that TAKES the sales: `BaleNo` = R, `Ref` =
    `was 6147 @ Kano office` (store-scoped, the form a scoped `renumber`
    uses). **Only the sale side follows it:** history rows of kind `sale`,
    `return`, `correction` and `restart` written before it under W in that
    store read as R's, and so do lookups about a decided sale (the revert).
    Every other row of W (intake, transfers, edits, switch rows) stays with
    W. A sale of W entered AFTER the correction stays with W.
  - for the bale the sales were entered on: `BaleNo` = W, `Ref` =
    `sales to 6148 | 4t`. Nobody follows it.
  The reader keeps two indexes: a row that is not on the sale side is read
  from the one built without these steps, so it reads exactly as before
  whatever the log holds. Older `Current` flags come down by EXACT identity
  (design, number, the pair's container); a history row written with an
  empty container keeps its flag. It is not a sale, a return or a transfer,
  and no ledger counts it. For a decided sale BOTH numbers of the pair count
  as touched by a correction: the revert goes by the goods (customer and
  day), never by the number alone. A new reader of BaleMovements skips the
  kind as a move and maps its rows through `baleRenumber.resolver`. A reader
  that asks about a ROW of a bale's own log, not about the sale the row
  records, reads it under the number it was written for (`forSale: false`):
  the `Current` flag belongs to the label, so 🩺 Data Health C4 counts a
  bale's old sale rows with that bale even after its sales were moved.
- **An approved `return` credits the buyer at the booked rate (RET-3,
  02-Sep-2026).** The rate is the request's own `pricePerYard` if the return
  card set one, else the sold row's price (the sale executor stamped the
  enriched rate there). No rate on record → the stock still comes back and
  the missing credit is reported on the approve reply and in AuditLog —
  never a silent ₦0. A request's `returnedOn` dates the movement.
  **RET-8 (owner, 20-Nov-2026): a than with no rate on the sale record is
  asked of the admin who approves first.** For each buyer and design with
  such thans that admin types the rate the customer was charged (or taps the
  rate they last paid, or says on purpose `no credit`); nothing is approved
  until they confirm the credit, the rates are frozen on the request
  (`rateFill`, `rateFillBy`), every signature names the rates it was given
  for, and a second admin sees the entered rate before their approval
  counts. A than that carries its own rate is always credited at it — an
  entered rate never replaces a recorded one. No credit for such a than
  happens only as that admin's deliberate choice (`⏭ No credit for these`),
  named on every card after it (`no credit — chosen by Musa`). A return signed before this
  rule finishes as before (no credit for the gap). The entered rate is named
  to admins only; the requester sees the credit, as before. The requester
  may not enter the rate on their own return while another admin exists (the
  self-approval rule; a sole admin may). When the credit booked is not the
  credit the approvals were given for — a than's sale row gained a rate in
  between, or a than was skipped — the admins' reply says so by name.
- **A return is raised per SET of thans, with a date, a condition and an
  optional photo (RET-4, 04-Sep-2026).** One request (`return_thans`) lists
  the ticked thans of ONE bale in the warehouse it was SOLD from (§6 /
  TRF-INT4); both admins sign that one request, so every than in it still
  carries two signatures (DUAL-1). `returnedOn` dates the movement and the
  Transactions row; the ledger credit keeps its posting day (TIME-1).
  Condition (`good` / `damaged` / `cut` / `other`, plus a note) is recorded on
  the request and in AuditLog and shown on both cards — it does **not** change
  the stock status; the than goes back to `available` like any return. A
  held-out-of-sale status is a separate ruling and a separate door. The photo
  is optional, exactly one, forwarded to both admins. Cross-warehouse returns
  stay out until §6 is re-ruled; the card is built so a "returned to" step
  slots between the thans and the date. A ticked than that has been RE-SOLD to
  someone else by the time the second admin signs is **skipped and named on
  the approve reply** — never flipped, never credited to the first buyer: the
  request is only good for the thans that still belong to the customer it
  names. And, until the typed door is re-ruled, a **typed** return ("Return
  than 2 from Bale 5801") still raises the older dateless `return_than`
  request — the date, condition and photo exist on the ↩️ Return goods card
  only.
- Price, category, bin and container edits are not movements and write
  nothing.
- A failed movement write never undoes or blocks a physical stock move.

## 7 · Bales and loose thans are separate cargo

**Locked 01-Aug-2026 (APX-6c).**

- "3B, 5T" means 3 bales AND 5 loose thans travelling together. A `T`
  count never refers to thans inside the bales.
- Thans can leave bales and mix into loose stock (e.g. Kano office);
  partial bales are written `256+6` (whole + loose), never `256.6`.

## 8 · Transfers are staged; nothing locks at request

**Locked with TRF-5 (instant transfers retired).**

- Chain: request (an ORDER — reserves nothing) → dispatcher logs the
  actual bales + photo → in-transit → receiver confirms + photo → live at
  destination. Reject after dispatch sends the logged rows home.
- Transfer ids are `TR-YYYYMMDD-NNN`, seeded from the sheet so restarts
  can't mint duplicates (TRID-1).
- **TRF-18 (owner, 05-Aug-2026): a NON-ADMIN's completed dispatch does not
  move stock — it goes to admin approval first** ("Once Abdul raises a
  request for transfer, it will come to admin for approval"). The package
  (picks + departure date + photo) parks at stage `admin_review`; stock
  flips only on the admin's ✅. Send-back returns it to the dispatcher with
  nothing moved. An ADMIN dispatching flips immediately — their action is
  the approval. The admin may act in either seat: receive on behalf of the
  receiver, raise/dispatch on behalf of the dispatcher.
- **Reconciliation on the review card is ON TAP only** (owner, 05-Aug-2026,
  superseding "auto" from earlier the same day): no OCR runs when the card
  is created; 🧮 reads the dispatch doc and dots the matches in place.
- **TRF-21 (owner, 30-Sep-2026): a transfer may be RECEIVED in several
  deliveries** ("whichever goods he receives by that time, they can be
  updated instantly"). Each delivery is its own receipt — the receiver
  ticks the bales physically in front of them (an UNTICKED list, rule 2),
  sends that delivery's photo (rule 3), and exactly those bales go live at
  the destination; the rest stay `in_transit` and the transfer stays open
  until the last bale. One Transactions row per delivery. Reject after a
  partial delivery returns only the bales still on the road; a bale once
  received stays at the destination. The record rides the transfer's own
  row (`receivedBales`, `receivedUids`, `receipts[]`) — no column, no
  sheet. `approved` still means received in full. Dispatch is unchanged:
  one load, one photo.
- **TRF-24 (owner, 22-Nov-2026): a delivery is reported when it arrives, or
  everything received is reported together in ONE receipt** ("the recipient
  has to log all the bales which he has received over the period of time
  instantly … or, if he is logging at the end of the day, he must raise a
  single request card having all the bales which he has received"). Several
  receipts raised together for goods that arrived over the day are not the
  rule. An admin holds it with `✖ Cancel Receipt n` on the first card: the
  receipt is cancelled with a reason (the first one-tap reason is this
  rule), nothing moves, and the receiver has his card back to report once.
  A cancelled receipt keeps its number and its document on the record.
- **TRF-25 (owner, 12-Dec-2026): a transfer says why, for whom and by when,
  and still reserves nothing** ("a transfer request needs to be raised from
  one warehouse to another warehouse, citing the reason, like the customer
  is demanding the goods, and the selection of the quantity in each design
  and shade … mentioning the customer who is already in the company's system
  (if not than added), with the expected supply date"). The tile takes
  several designs and shades in one request. One tap on "Who is it for?"
  gives the reason AND the customer; `🏬 Store stock, no customer` is the
  other reason. A transfer for a customer carries the day that customer
  expects the goods, and it is on time when every bale that was SENT has
  reached the destination store by that day (a receipt report that waits
  for an admin counts as arrived, a cancelled one does not; a bale that was
  asked for and never sent is short, not late). **Nothing is held for the
  customer:** the dispatcher still ticks every bale by hand (rule 2), and
  once the goods are received the supply is raised at the destination like
  any other. The customer is PICKED from the list (rule 9), inside rule 19;
  one who is not listed is added through the one door (rule 12b) or named
  later, once, by a person who may. A late transfer is told once, to the
  person who raised it and to every admin. The facts ride the transfer's own
  row (`purpose`, `customer`, `customerId`, `customerRequestId`,
  `expectedOn`): no column, no sheet, no action code. Settings
  `TRANSFER_PURPOSE_STEPS` = 0 puts the tile back as it was. Spec:
  `specs/TRF-25_TRANSFER_FOR_A_CUSTOMER.md`.
- **TRF-26 (owner, 19-Dec-2026): a transfer carries complete bales and
  loose thans** ("the available bales, which are closed, and the bales,
  which are open and have certain thans, need to be repacked together and
  go for the transfer … I want you to make sure that he selects thans and
  Bales as per availability. It needs to be selected by the warehouse boy
  before he supplies"). It supersedes "Transfers move whole bales"
  (TRF-21) and "Bales only … No loose thans" (TRF-25, decision 3 c).
  - **A complete bale is never opened by a transfer** ("in all the
    warehouse transfers, we don't easily allow opening the bale and
    repackaging, this case of opening the bail and transferring will not
    exist"): it is loaded whole or not at all. Loose thans come only from
    bales that are already open.
  - **Bales, loose thans, or both**, at the order and at the load ("give
    him the option to select the loose than or complete bales or both").
    Nothing forces bales first.
  - **The order is a guide** (rule 4): the warehouse person loads what is
    physically there of the ordered design and shade; the difference is
    said in words; an admin still approves a warehouse person's load
    before stock moves.
  - **Loose thans are repacked and counted** ("the repacked thans are not
    in their original bail number when it got transferred … but the overall
    count of total thans for this transfer remains the same. Keeping that
    as a source of truth"). No transfer card lists a loose than by bale
    number, except: the admin's "bale numbers" view; the approval answer
    and the warehouse person's own message about a than that was NOT
    recorded (`🚫 not recorded: 8810 · 2t …`, so it can be taken off the
    truck); and a typed order's pins on the ORDER's cards (`📌 8815 (3t)`,
    rule 4 — typed numbers are printed), until the load is logged. The
    receiver confirms each line's loose thans as ONE unit with its count,
    and a line whose count is short stays on the road. The full cards of a
    logged load print the total of thans (rule 6c). A colour name
    (`3 - Gray`) is printed on a transfer that carries loose thans; an
    ordinary transfer keeps `Shade 3` (the name is stored on the line all
    the same).
  - **An ordinary transfer is recorded as before** (last check,
    19-Dec-2026). When the order and the load carry no loose thans and no
    line was loaded beyond its order, the dispatch writes exactly the
    record a transfer wrote before TRF-26, and the receipt, the reject,
    the cards, the lists and Data Health read it as before; only the order
    screens and the warehouse person's picker change form, and its
    package keeps its picks for a replay that moves a complete bale whole
    or not at all. Its approval card is today's card, with no view switch.
    The size of the record is checked on what the dispatch itself writes,
    so such a load is carried up to the same size as before (less a small
    room kept for the load photo's link).
  - **The admin's view switch** ("Make these changes in this approval queue
    screen also, for me to understand, by creating an additional switch"):
    one button on the admin's cards of a logged load cycles bales + thans →
    in thans → bale numbers. It changes nothing.
  - **A transfer always names the store it goes to; naming the customer is
    optional** ("Customer tagging in reverse supply is not necessary but
    warehouse tagging is necessary"), as TRF-25 already works. Nothing is
    held for the customer in the destination store.
  - **The Supply Request cart, raised as a transfer** (owner, 19-Dec-2026,
    on the cart still reading an opened bale as one bale: "Go with the
    recommendation"). The cart counts packages (bale numbers, an opened
    bale as one), because the same cart raises the customer's supply
    request. For an admin its Transfer button and the "Transfer Cart"
    message say what the transfer will carry, in complete bales and loose
    thans (`🚚 Transfer as 4B + 19t`). A cart quantity that is neither
    "everything the store holds" nor covered by the complete bales is
    asked, never guessed (rule 2); so is a line counted under one
    container when the whole store reads it differently; cart lines that
    are one shade written two ways are one line. A customer's supply
    request still counts packages: the owner's word is owed on changing
    that (its cards are drawn in the approvals file).
  - The record rides the transfer's own row: no column, no sheet, no action
    code. Settings `TRANSFER_LOOSE_THANS` = 0 puts the doors and the
    warehouse person's picker back to whole bale numbers. Not in this
    build: the destination store's stock and selling screens still list
    the received thans under the bale number they came from. Spec:
    `specs/TRF-26_BALES_AND_LOOSE_THANS.md`.
  - **What the records say of such a load.** A unit of a load is a
    complete bale (by its number) or one line's loose thans (by count).
    Each unit is received, reported, confirmed, cancelled or sent home as
    a whole, and resolves to its own rows by row id — never to "every row
    with that number". A row whose number was edited on the road is not
    received with a part delivery: it stays on the road and the admins
    are warned. The Transactions row of a delivery counts thans when that
    delivery carries loose thans, and bales otherwise. The movement
    history (rule 6d) still writes one row per bale for a move of some of
    its thans, with the count of thans moved; its `Current` flag then
    says where the moved thans are, not the ones left behind.

## 9 · Customers are entities; assignment happens at approval

**Locked 29-Jul-2026 (CUS-1 family).**

- Customer creation is tap-only through CRM — no free-typed customer
  names anywhere.
  **Amended 17-Nov-2026 (owner, CUS-4):** *"My office employees aren't able
  to add customer by direct typing. Can you propose an immediate fix."* —
  then *"Go with all your recommendations."* A typed customer line (name,
  phone number and town, with or without `Customer` in front) is read
  locally and opens the ➕ Add Contact confirm card filled in. What this
  rule protected is kept: the line saves nothing by itself; a person
  confirms with Submit; the Settings freeze and the name / alias collision
  check stand in front of it; an admin approves. It is a shortcut into the
  one door (§12b), never a second door. The phone number is the signal: no
  phone number, no customer. A sale flow still never carries a typed
  customer name. Valve: Settings `TYPED_CUSTOMER_LINE = 0`.
- Sale flows do not carry customer/rate/payment; the admin assigns them at
  approval time.

## 9b · Every sale carries seller, date and bill — no assumptions

**Locked 10-Aug-2026 (owner: "Yes, date, salesperson and bill on the same
than sale card. Yes, sales bill is always required. Make it mandatory
everywhere in the business rules.").**

- **The sales bill is mandatory on every sale door.** No sale reaches the
  approval queue without a photo or PDF of the bill attached to the
  request; the approver sees the bill before deciding. This binds Sell
  Bale (Lagos), the Kano than sale, Snap Sale and any future sale door.
  *Supply requests stay OPTIONAL* — owner ruling the same day; they are a
  request for goods, not a completed sale.
- **The salesperson is PICKED, never assumed.** The submitter is offered
  first but the seller is a chip, because the person typing is not always
  the person who sold. It is stamped on the queue row and written to
  Transactions column M by every sale executor (SLP-1).
- **Amended 11-Sep-2026 (owner):** the chip order on every sale door
  (supply request, Sell Bale, Order) is 🙋 *Me* first — only when the
  submitter is an admin or in Sales — then 👤 *Customer direct* (the
  customer came on their own, or an admin raised it on their behalf with
  no seller), then the Sales list. The stored value is exactly
  `Customer direct`: one label, so direct sales group together in
  Transactions column M instead of scattering across customer names. A
  linked customer's own 📦 My Products request is stamped `Customer
  direct` automatically. Engine: `services/salespersonChips.js`.
- **Payment word (owner, 11-Sep-2026):** the requester's chip for goods
  not paid for is ⏳ *Not yet paid (credit)*, stored as `Not yet paid` —
  the word the admin's sale wizard already uses — so a request and its
  approval never name one fact two ways. `Credit` is no longer offered
  as a payment mode anywhere; it survives only as a customer's payment
  TERMS attribute in CRM (CON-1).
- **The sale date is TAPPED, never assumed.** Chips + a 90-day calendar;
  no future dates; beyond yesterday is flagged BACKDATED on the approval
  card and stamped on the record (owner rule, 21-Jul).
- A flow that cannot collect one of the three does not queue the sale — it
  asks again. A silent default is a wrong record nobody can spot later.
- **The AUTOMATED bill check needs a BALE to check** (VRF-3, owner
  15-Aug-2026, on a screenshot of ten false ❌ lines: *"stop doing bill
  checks for the sale which is made in thans… there is no use of wasting
  the credit unless you find that there is a complete bale sold in the
  approval card"*). A than's bill line carries no bale number, so the
  bale-row OCR can only ever report every line missing — after paying for
  the read. A **thans-only sale is never machine-checked**; a sale
  carrying **any complete bale is**, and a **mixed** sale is checked on
  its bale lines alone, with its thans named once so the verdict never
  implies it covered more than it did. Goods that cannot be classified
  are checked: uncertainty always degrades TOWARDS verifying. This rule
  keys on the GOODS, so unlike §VRF-2 below it needs no sheet to work.
- **The AUTOMATED bill check is warehouse-only** (VRF-2, owner 14-Aug-2026:
  *"stop giving the approval check from any store, but keep it intact from
  warehouse supply"*). A warehouse bill lists bale numbers, so the OCR can
  reconcile it against the request. A store's bill is a handwritten
  than-receipt with no bale rows on it, so the same check could only ever
  answer "No bale rows recognised" — a false warning on every store sale,
  which teaches the eye to skip the 🔬 line and costs the warehouse checks
  their meaning. **The bill itself stays mandatory and is still forwarded
  with the card for every sale, store included** — only the machine read is
  dropped, and only where it cannot work. A request spanning a store and a
  warehouse is still checked, and an unregistered place is treated as a
  warehouse: the check is never lost to a missing row or an unreachable
  sheet.
- **The bill check NAMES the bales it flags** (VRF-4, owner 08-Sep-2026,
  on a card reading `2 differ · 1 missing · 1 extra`: *"I cannot precisely
  see the exact bill number where I need to find the ambiguity"*). A count
  tells the approver how much to doubt; a bale number tells them where to
  look. The flagged numbers ride the approval card itself, under the 🔬
  summary, with the checker's one-word reason (`4412 (qty)`, `847 (bill
  reads 2522)`); confirmed bales stay a count because they need no eye.
  The full verdict is one chip away in the inbox, rebuilt from what the
  check already persisted — **never a second OCR read**. Spec:
  `specs/VRF-4_BILL_CHECK_NAMES_THE_BALES.md`.

## 9c · A payment into a bank names its account

**Locked 17-Nov-2026 (owner: "I have 2 accounts in zenith bank whose
abbreviation needs to be used to capture the payment in particular account
for accounting"; on the proposal: "Go with all your recommendations").**
Spec: `specs/BANK-4_ACCOUNT_CHIPS.md`.

- **One chip per bank; the account is the second tap.** A bank with two or
  more accounts registered under it (🏦 Manage Banks, `Zenith — AFP`,
  `Zenith — BP`) asks which account before anything is stored. **A bank
  that holds accounts is never saved without one** — there is no "account
  not known" choice. One account under a bank is stamped without asking
  (the one-option rule, §2); a bank with none is the bank, as before.
- **The requester names the bank; the admin names the account.** The
  supply request's payment chip lists each bank once. The account is the
  admin's answer at approval (wizard Step 3) and on 💵 Payment Received.
- **A payee's bank is a bank.** The Register-account picker lists each
  bank once; one of the company's own accounts is never offered as a
  payee's bank.
- **Accounting keeps one Bank code.** A received bank payment stays on
  code 1002, ledger name `Bank`. The account rides the narration
  (`… via Bank · Zenith — AFP`) and the one trailing column
  `Ledger_Entries.bank_account` (L), on the Bank row only. **Never a
  guess:** an account the stored payment mode does not name is left blank
  or at the bank's name. No earlier row is rewritten.
- **The customer's copy names the bank alone** (owner, the same day, on
  the invoice printing the account: *"No need for customer copy to show
  bank account details. Let it be same as before, plain and simple."*).
  Which of the company's accounts received a payment is an accounting
  fact: it stays on the Invoices row, the ledger narration, column L, the
  Transactions row and the staff's cards. The invoice PDF, its web copy
  and the customer's web ledger print the bank and nothing after it
  (`bankEntry.publicBank` / `publicMode` / `publicNarration` — the one
  boundary; a new customer-facing surface prints through it).
- **A typed registered bank name is a payment into it.** `Zenith` or
  `Paid to Zenith` at Step 3 opens the account chips; `GTBank` alone is
  `Paid to GTBank`. A word typed while the account chips are open that is
  not one of the accounts is refused — the sale is not sealed under it.

## 6e · Places have a city and a kind

**Locked 14-Aug-2026 (LOC-1).**

- Every physical place is registered in the **Locations** sheet with its
  `location` (city) and `kind`: a **warehouse** (bulk) or a **store**
  (physically smaller, different supply packaging, sells in thans — e.g.
  Lagos office, Kano office). Owner-edited; `planned` status declares a
  place before it holds stock.
- The register **annotates**, it never gates: place names still come from
  Inventory and WAREHOUSE_LIST, and any place missing from the register is
  shown under **Unassigned** — never hidden from a screen or a count.
- A location groups its warehouses AND its stores together.
- **`kind` carries consequences, so registering a place is a real act.**
  It already decides whether a sale's bill gets the automated OCR check
  (§9b). Any rule that keys on `kind` must fail TOWARDS the warehouse
  behaviour, because an unregistered place and an unreachable register
  both read as `warehouse` — a missing row may never be what silently
  disables a check.

## 13 · Money leaving the business (PAY-1)

**Locked 14-Aug-2026** (owner's hand-drawn system design + rulings).

- **The bot never moves money.** A human transfers it at the bank; the
  bot records the request, the approvals, and that the transfer happened.
- **An account number is registered once, then only ever PICKED.** No
  payment names a typed account. A wrong number is an unrecoverable
  transfer to a stranger, so the care goes into the register, not the
  moment of payment — and the number is typed TWICE at registration,
  because it is the one field nothing else can check.
- **Every financially related action is dual-admin, registration
  included** — owner's words: *"All the financially related transactions
  go through Dual Admin for now. This includes the first one."*
- **ONE finance Telegram ID makes payments at any moment in time.** A
  business rule, not a convenience. That ID alone marks a payment done or
  declines it, and its own approval counts as one of the two signatures.
  It is resolved by READING the Users sheet (the single active member of
  the Finance department) — the owner maintains that membership by hand
  and the bot never writes it. A sheet naming zero or several finance
  people degrades to all-admins **with a warning**: an unfinished sheet
  must never strand approved money in a queue nobody can see.
- **₦50,000 badges, it does not gate.** Above the line a request renders
  `⚠️ large payment` everywhere; the approval requirement is unchanged
  because it is already the maximum. The line is a Settings key
  (`PAYMENT_THRESHOLD_NGN`) so it can become a real gate at scaling.
- **Self only.** An employee raises against their OWN registered account
  — *"Abdul can raise for himself. Yerima will raise for himself."* A
  contractor, who may not use Telegram at all, is raised for by an admin
  against the contractor's registered account. Nobody ever raises money
  into another employee's bank account.
- **Approved ≠ paid.** Approval authorises; the money leaves on Mark
  Done. Finance may still **Decline** an approved payment (wrong account,
  no funds, a duplicate) — with a reason, which reaches the requester.
- **Evidence is offered, never demanded** (owner's choice): the bill at
  raise time and the transfer proof at Mark Done are both optional.
- **History is snapshot, not looked up.** A payment row keeps the account
  number and bank as they were when it was raised, so correcting an
  account next month cannot rewrite where last month's money went.

## 10 · Storage layering

**Locked 16-Jul-2026 (owner rule; also in CLAUDE.md).**

- Google Sheets hold RAW tabular business records only (masters, ledgers,
  edges, invoices). Logging, telemetry, event trails, and operational
  state go to Railway Postgres. Derived facts are computed at read time,
  never persisted to a sheet.
- Never reorder or rename existing sheet columns; new columns go at the
  end; new sheets register in `schemaMapper`.
- Anything tunable is a Settings-sheet key with an in-code default —
  business knobs are never hardcoded.

- **Refined 10-Sep-2026 (owner):** *"Make sure all the approved request /
  fulfilled resides in the Google Sheet. But during the phase it is in
  process it can buffer itself in the SQL database in Postgres on Railway."*
  Applied: the `PaymentRequests` sheet row is the complete record of an
  approved or paid request — payee, account, amount, **reason** (one trailing
  column, added 10-Sep), both approvers, who paid and when, proof id, decline
  reason. Postgres keeps the in-process buffer and the trail
  (`payment_events`, `payment_reasons`, the future codes). The general rule
  stands: a finished business record lives on its sheet; logging and
  in-flight state live in Postgres.
- **Ruled 09-Sep-2026 (owner, PAY-2):** *"all the logging activities shall
  not be populated in the Google Sheet but can use the PostgreSQL database
  on Railway."* Applied: the payment reason, the payment event trail (raised
  / signed / approved / finance card sent / reminder / done / declined /
  rejected / notified) and the future reason-code index live in Railway
  Postgres (`payment_reasons`, `payment_events`, `payment_reason_codes`).
  The `PaymentRequests` sheet keeps only what it already held, in its
  existing columns; no new sheet column is added for any of this.

## 11 · Approvals gate every write

- Write actions ride the approval pipeline (`approvalQueueRepository` →
  admin cards → `executeApprovedAction`). The approval semantics
  (`WRITE_ACTIONS`, `ALWAYS_APPROVAL_ACTIONS`) change only with the
  owner's explicit sign-off — adding a NEW action code included.

## 12 · Customer truth lives in TWO sheets; ids are solid entities

**Owner, 06-Aug-2026** (after the shared-customer-id incident): *"no
recommendation, no guessing, only solid customers"* · *"only the source of
truth related to the customer will be the inventory sheet and the customer
sheet. Everything else, you can make a separate logging if not existing."*

- The **Customers sheet** is the register of who a customer IS (identity,
  status, contact); the **Inventory sheet** is the record of what they were
  SUPPLIED (sold rows: soldTo + soldDate per than). Nothing else is a
  source of truth about a customer — any other store is derived or a log.
- `customer_id` is a solid entity key: minted with a random suffix
  (CUS-ID3) so a deploy/restart can never re-mint a shared id. The four
  historical shared ids were re-keyed by the CUS-ID1 guarded one-off.
- No surface may GUESS a customer: pickers offer only live registry
  entities under canonical names; a spelling that resolves to a different
  canonical customer requires the admin's explicit confirm (CUS-ID2);
  unresolvable history strings are dropped, never offered.
- The owner monitors a per-customer GOODS ledger (supplies only, **no
  finance**), derived at read time (SLG-1). Format locked 07-Aug-2026:
  Date | Particular | Debit | Credit | Balance — the three money columns
  stay EMPTY, reserved for the finance portal, with a blank row after each
  entry for an in-between payment. Debits derive from Inventory sold rows;
  credits ONLY from approved-return transitions in the BaleMovements log.
  An admin CORRECTION (§6d) is not a credit — it erases the mis-entered
  sale from both sides. The Particular opens the goods detail with its
  documents.

### 12b · One door adds a person, and it asks WHAT KIND first

**Owner, 15-Aug-2026** (after an Add Customer card arrived with no triage
chips): *"Keep single entry of any user added in telegram. Add contact
flow has perfect build in this situation. For any other addition contact
will have sub-categories if-needed. All other employees still keep on
added through railway variables."*

- **One tile — ➕ Add Contact.** There is no second creation door. Its
  first question is the KIND of person (🛒 Customer · 👷 Worker · 🤝 Agent
  · 🚚 Supplier · 📎 Other) — the contact's own `type`, so nothing new is
  stored.
- **Sub-categories only when needed:** a Customer is asked trade category,
  credit limit and payment terms; every other kind walks straight past
  them. A card never carries an empty trade line.
- **One shape leaves the door:** every person queues as `add_contact`, so
  every person-card carries the CNET-2 triage chips. The `add_customer`
  action stays in the enum, policy and executor so rows already pending
  keep approving — it is simply no longer produced.
- **A plain Approve HONOURS the requested kind.** A Customer-typed request
  approved without touching a chip lands in BOTH registers (CRM row +
  bound Contacts node). Silence used to mean "phonebook", which re-created
  the very split-brain CNET-2 was built to end. Every other kind keeps the
  phonebook default; the chips remain the admin's override.
- **Both registers, always together.** Anything that creates a customer
  creates its bound node in the same breath — the approval executor and
  the admin ⚡ Quick Add one-liner alike. A customer with no node is a bug,
  not a state.
- **Employees are not here.** They keep arriving through the Railway
  variables, the Add Employee door and the IDR-2 pending-user triage.

---

- **Every payment request carries a reason (PAY-2, 09-Sep-2026).** Typed,
  3–120 characters, asked after the amount, never skippable; printed on the
  confirm, approval and finance cards. Repeating reasons become the
  requester's own chips (phase 2) and bind to a code index (phase 3) —
  both queries over the Postgres rows, never a sheet column.
- **The finance seat is the Railway `FINANCE_IDS` id first (PAY-2).** The
  finance card goes to every id in `FINANCE_IDS`; if that is empty, to the
  single Users row in department Finance; if both are empty, to all env
  admins with the warning line. Mark Done / Decline are honoured from any
  of those ids.
- **Done and Decline are reflected back (PAY-2).** The requester and the
  two admins who signed receive the Paid (with the proof screenshot when
  one was attached) or Declined notice; every copy of the finance card
  loses its buttons; the inbox record shows who paid or declined and when.
  An admin's Reject flips the PaymentRequests row to `rejected`.
- **The finance card names the pair** (`✅ Approved: A ‖ B`) and the
  requester by name, never a raw id.
- **FOUR EYES ON THE MONEY — the hands that approve are never the hands
  that pay (owner ruling, 14-Sep-2026: "make a rule that the person who is
  approving shall not be paying from the same Telegram ID. Any time in the
  future make a workaround this").** A payment is released only by a
  Telegram id that gave NEITHER of its two approvals. Being the finance
  seat is not enough; signing forfeits the right to release that one
  payment, for that id, permanently. Every future payment feature is built
  around this rule, not through it: there is no Settings knob, no admin
  override and no "just this once" path, and any flow that moves money out
  inherits the same check.
  - **Enforced at the tap**, not only on the screen: `✔ Mark Done` from a
    signer's id is refused even if an old card, a stale list or a
    re-sent message still shows the button. The button is also withheld
    from that id's copy of the card, so the refusal is the backstop and
    not the first thing the person meets.
  - **The escape hatch is ✖ Decline, never a bypass.** A signer who is the
    only finance seat may still DECLINE the payment they approved — that
    moves no money — and the requester raises it again for different
    hands. A stuck payment is always resolvable without weakening the
    rule.
  - **Said early, not discovered late.** When a payment is approved and
    every finance seat it would go to has signed it, the approving admins
    are told at that moment that nobody can release it, rather than
    finding out when the money is due.
  - **Consequence the owner accepted:** with only two admins, where one is
    the office phone that also holds the finance seat, a payment both of
    them sign cannot be paid by either. The configuration, not the rule,
    is what has to give: a third admin, or a finance id that never
    approves.
  - **The completing signature is saved before the payment is approved
    (11-Nov-2026, PAY-4b + PAY-6).** The pair of approvers is written to
    the request BEFORE the payment row is set approved; if that write is
    refused, nothing is approved and the admin is told to tap again. A
    signature that cannot be recorded can therefore never leave its owner
    free to pay.
- **THE PAYING ACCOUNT IS NAMED BY THE LAST APPROVER, AND FINANCE SEES
  BOTH ACCOUNTS (owner ruling, 11-Nov-2026: "the account through which the
  payment will go through shall also be mentioned with the bank name, so
  that each transaction is clubbed with the source and the recipient, both
  visible to Financer (the person who will pay)").** PAY-6.
  - **Who decides:** the admin who gives the LAST approval taps the company
    account the money is paid from (asked when two or more are listed; one
    account is stamped without asking; none listed = no paying account, as
    before). Until that tap nothing is approved.
  - **Finance cannot change it.** The finance card shows `📤 From` and
    `📥 To` together; finance has ✔ Mark Done and ✖ Decline only. If the
    money cannot leave from the named account, finance declines with the
    reason and the request is raised again.
  - **Accounts are kept by NAME** (owner: "It will be maintained through
    name, later will be shown as qr code information when tapped on chips.
    But this will be polished later"): `BANK — ACCOUNT NAME`, no account
    number, from Settings `PAYMENT_SOURCE_ACCOUNTS`, else the named entries
    already in `BANK_LIST` (🏦 Manage Banks). Account numbers and the QR
    detail on tap are a later release.
  - **Recorded as a snapshot** in PaymentRequests column T `paid_from`, in
    the same write that approves the payment (owner's go for the one
    trailing column). It is text as chosen that day, never a lookup.
  - **An unreadable account list stops the approval** rather than letting
    a payment through with no paying account.
**Amended 19-Nov-2026 (CON-2, owner's go):** the three "➕ New customer"
buttons inside Samples, Orders and the receipt upload are shortcuts INTO
this door, kind already set — never a second form. The flow they were
tapped in is held inside the door; Submit raises the same `add_contact`
request, writes no Customers row before approval, and the flow resumes on
the decision (continues when approved as a customer; returns to its
customer picker when routed to the phonebook or rejected — a paused order
or receipt is no longer thrown away). The name is checked at the name step
for every customer entry: an existing customer's name, or frozen creation,
is refused there. Spec: `specs/CON-2_ONE_CUSTOMER_DOOR.md`.

**Amended 19-Nov-2026 (PRS-1, owner: "go ahead with the prospect door as
per your own recommendation"):** 🆕 *Add Prospect* is a second TILE, never a
second door (§12b). It opens this door's own session with the kind set to
Customer and asks the short path — name, phone, business card, store —
then the same confirm card, the same `add_contact` request and the same
admin decision. A prospect carries a phone number OR a business card; the
card is a photo kept on the request's own row (no sheet column) and shown
from the customer card while they have not bought. Marketers, salesmen and
the Sales / Marketing departments are offered the tile without a sheet
edit. A marketer's typed words stay ignored everywhere except the answers
of a flow they opened from one of their own tiles: the prospect door, and
the typed steps of 💳 Payments (which the view-only guard had swallowed
since PAY-1 — fixed the same day). Spec: `specs/PRS-1_ADD_PROSPECT.md`.

**Amended 27-Nov-2026 (ACA-1, owner: "I want to make a toggle for admin to
add customer through one admin approval or 2 admin. I need it on urgent
basis and make it default to 1 admin for now."):** how many admins stand
behind a NEW CUSTOMER is the owner's switch — Settings
`ADD_CUSTOMER_APPROVALS`, **1** (default) or **2**.

- **1 — one admin is enough.** An employee's request is approved by one
  admin. An admin's own customer entry is approved by that admin: the
  self-approval guard steps aside for a customer entry, and for nothing
  else (an admin's own Worker / Agent / Supplier / Other entry, and every
  other kind of request, still needs another admin — unless that admin
  routes their own entry to 🛒 Customer, which makes it a customer entry;
  they could have raised it as one). **One admin's word is
  never a silent one:** every other admin is told when an admin approves
  their own customer entry.
- **2 — two admins.** An employee's request needs two different admins; an
  admin's own entry needs one other admin (the requester counts as the
  first — the DUAL-1 matrix, so a one-admin set-up still works); the admin's
  ⚡ Quick Add, which writes at once on one admin's word, is closed.
- **It follows what the request CREATES, not the button.** A request raised
  as a Customer, or routed to 🛒 Customer by the approving admin, is a
  customer; one routed to 📒 Contact or 🕸 Network is not and keeps its one
  admin — at any point, also after a first approval was given for 🛒
  Customer (no customer is created that way). Every way in is covered — ➕ Add Contact, 🆕 Add Prospect, the typed
  customer line, the held doors of CON-2.
- The fixed two-admin list (`DUAL_ADMIN_ACTIONS`) is unchanged: the switch
  is read beside it by one question, `risk/evaluate.needsTwoAdmins`.
- **Fail closed.** A Settings read that fails keeps the last value read.
  While no read has succeeded since the bot started, the switch is treated
  as 2 and opens no self-approval — the owner's 2 never becomes 1 because
  Google refused a read. A cell that starts with 2 or says "two" is two.
- A routing chip (📒 / 🕸 / 🛒) the self-approval guard refuses leaves no
  routing on the request.

Spec: `specs/ACA-1_ADD_CUSTOMER_APPROVALS.md`.

**Amended 12-Dec-2026 (TRF-25, owner's sign-off): a transfer may carry a
customer who is still waiting for approval.** `➕ New customer` inside
🚚 Transfer Stock is one more shortcut INTO this door, on its short prospect
path, and the transfer does not wait: it carries on at once. The transfer
stores the id of the customer's OWN request and the name as it was entered
there, marked as waiting. It never stores a customer of its own making. The
admin's decision on that request writes the outcome onto the transfer:
approved as a customer, the transfer takes the customer's id; rejected, or
filed as a contact or under the network, the transfer says "not approved as
a customer" and a person who may names another. The people on the transfer
are told in one line, once, when the request is closed. **A customer is
never matched by name.** The request says `🚚 Raised while preparing a
transfer` on every card admins see. Spec:
`specs/TRF-25_TRANSFER_FOR_A_CUSTOMER.md` §4 and §17.

## 14 · Removing a person is a status flip, never a deletion

**Locked 16-Aug-2026** (owner, after the removal impact analysis): *"I can
see these problems can be curbed with the recommendation which you put in
the file. Please go ahead with the recommendation."*

- **The bot cannot delete, and must not learn how.** `sheetsClient` exposes
  read / append / update / find and nothing else; there is no row-delete
  anywhere in the codebase. Removal is therefore a **status flip**, which is
  what §12 requires anyway — the Inventory sold rows recording what a
  customer was supplied are history and are never rewritten.
- **`inactive` is the one word for "gone".** No new status vocabulary. It
  was already hidden by `customerEntity.HIDDEN_STATUSES` and respected by
  the contact graph; RMV-1 made `customersRepository` and the phone lookup
  agree. A *new* word would be caught by the whitelists and sail through
  every blacklist — hiding the person from some screens while leaving them
  a valid sale target. Any reason or note for a removal goes in its own
  column; **the status cell stays machinery, not commentary.**
- **Every reading of a status is normalised** (trimmed, lower-cased),
  because those cells are hand-editable. A BLANK status still means active.
- **Removing a user is an ACCESS problem the bot cannot finish.** The
  allow-set is `env ids ∪ active sheet rows`, and `isAdmin()` consults the
  env list before the sheet. For anyone carried in a Railway variable — per
  §12b, that is how employees arrive — a sheet flip revokes nothing. Any
  removal surface must SAY so and name the variables to edit. The proof of
  revocation is the removed person messaging the bot and getting the
  stranger reply.
- **Removal must be reversible.** A wrong removal is recovered in-bot,
  under the same two-admin gate, not by hand-editing the workbook.
- **Money is disclosed, not enforced.** An outstanding balance is shown on
  the removal card so two admins decide with it in view; it never blocks
  the removal. (Mirrors §13: thresholds badge, they do not gate.)
- **Two admins, and the gate must be real.** A removal action belongs in
  `WRITE_ACTIONS`, `ALWAYS_APPROVAL_ACTIONS` **and** `DUAL_ADMIN_ACTIONS`.
  Membership of the first two alone yields a single tap — the defect that
  shipped in PAY-1 and was repaired 16-Aug-2026. Tests assert the number of
  taps `requiredAdminApprovals()` returns, never list membership.
- **A warehouse is removed the same way** (WH-R1, 20-Dec-2026): a mark,
  two admins, reversible in the same door. See §28.

---

## 15 · One live menu per chat, and the web displays what Telegram decides

**Locked 17-Aug-2026** (owner brief + UI/UX audit; MNU-1 / WEB-1).

- **Navigation edits; it does not append.** Walking three levels deep and
  back adds ZERO messages to the chat. Appending is reserved for genuine
  events — a new approval, a scheduled digest.
- **But the anchor must be visible when it updates.** A Telegram edit does
  not move the message, does not scroll the client, and keeps the original
  timestamp, so editing a message that has scrolled away is a silent no-op
  from the user's side. When two or more messages sit below the live menu,
  it is re-sent at the bottom and the old one retired.
- **Send before delete, always.** A failed send must leave the user with a
  working menu, never none. A failed delete strips the old keyboard instead
  — an abandoned menu that is still tappable is its own bug.
- **No tap is silent.** Every callback is answered; a re-anchor says so.
- **Menu order is fixed and semantic**, never sorted by usage. The surface
  people hit most often must be the one they can build muscle memory for.
  (Amended 24-Dec-2026, MNU-2: one personal row under the fixed grid; see
  below. The grid itself is still never sorted.)
- **The menu is always one tap away** — a registered Menu button and `/menu`
  are infrastructure, not features. No flow may depend on scrolling history
  to find a live keyboard.
- **The web DISPLAYS; Telegram DECIDES.** Dense views — paginated approval
  lists, reports — belong on atfactoryprice.live, which is read-only by
  design. There is no approve/reject endpoint in the ops API and there must
  not be: writes ride the two-admin pipeline in Telegram, with its
  self-approval and dual-signature guards.

**Amended 23-Nov-2026 (NAV-3)** — owner, on a screenshot of the main menu
and of the 📦 Supply Request store screen: *"I want to change the navigation
if the user taps on sales and marketing, goes to the second image as attached
above. Whatever features which you see in between, you need to understand and
distribute among other tiles in any other second most relevant place"*; on the
chart: *"Go with all your recommendations"*.

- **A module may be a door.** 🛒 Sales & Marketing has no screen of its own:
  in its usual slot on the main menu, under its own name, one tap opens the
  🏭 Supply Request (the store screen, or the design screen for a one-store
  person), drawn IN PLACE of the menu message. It is offered exactly to the
  people who may open the Supply Request. Nothing offers "⬅ Back to Sales &
  Marketing" — that would restart the request; such a screen offers the menu.
- **The rest moved, whole, to its second most relevant home:** 🧵 Sell
  Bundles / Than · 💰 Sell Bale lead 📦 Inventory's own tiles (for an admin;
  an employee's order follows their department list); the 🎨 Designs
  group (7) sits under 📦 Inventory, the 🧑‍💼 Marketers group (7) under 👥 CRM,
  the 📝 Orders group (Quick Order Entry · My Orders · Mark Order Delivered)
  under 📋 Tasks & Planning. 📸 Snap Sale and 🧵 My Collection stayed put.
- **Moves never change who may do what.** Only a tile's place changed — its
  code, name, icon and button did not — so department lists, old buttons in
  people's chats, audit history and usage counts all keep working.

**Amended 24-Dec-2026 (MNU-2)** — owner, on a screenshot of the main menu:
*"are you still rearranging the tiles on the basis of usage, personalised to
that particular user?"*; on the layout shown: *"Go with your recommendation
and deploy"*.

- **The grid stays fixed.** Its order and its first screen are the same for
  everyone who holds the same tiles, as locked on 17-Aug. More Options keeps
  its name and sits directly under the row.
- **One personal row, under the grid.** On the first screen of a person's own
  chat, above More Options, up to two buttons, each with its tile's own icon and name (no star: owner,
  25-Dec-2026), open the tiles
  that person opened on the most different days of the last four complete
  weeks. Under the grid, never above it: a row on top would move every grid
  tile each time the row appears or goes.
- **It never shows what the person may not open.** The row is picked at every
  draw from the tiles the person can reach at that moment, and never repeats
  an entry of their first screen. It is not drawn in a group chat, nor for a
  marketer, a salesman or a linked customer.
- **The counts change at most once a week** (the window moves on a Monday); a
  tile needs at least five different days, and only taps count: typed lines
  are not counted. The row follows the person's access at once and the
  Settings cell within half a minute. It is absent until the counts have been
  read once after a restart; if a new week's counts cannot be read, last
  week's row stays.
- **Settings `MENU_PERSONAL_TILES`**: 2 (default) · 1 · 0 = no row. A row that
  was switched off stays off while the Settings sheet cannot be read.

### 15b · Customer money views live on the website, not in the bot

**Locked 22-Aug-2026** (owner, dropping the proposed in-bot receivables
queue). Pending-payment / outstanding-balance queues and any further
finance buildup are NOT built in the Telegram bot: they will be integrated
on the website, fed from another data source, meeting the bot's data at a
point on the site. This extends the SLG-1 Option B lock (money columns
reserved for the finance portal). The bot keeps only the money surfaces it
already has (payment approval cards, the typed ledger statement, the
enrichment outstanding line); no new list/queue/report of customer money
is added bot-side without a fresh owner ruling. The bot-side pending queue
is GOODS ONLY — the 🚚 Pending Supply view (SUPQ-1).

---

## 16 · Three kinds of people, and who may take commission

**Locked 23-Aug-2026** (owner, designing MYP-1; "different firms differ,
but this goes as our company rules for now").

- **A marketer is NOT part of the company.** They join through the
  identity LINK path like a customer — never through Add Employee. The
  defining distinction between the three kinds: **a marketer can take
  commission; an employee cannot; a customer cannot.**
- **Linked customers and marketers get exactly ONE bot surface:** the
  📦 My Products view. Every other tile, flow, callback and typed
  action refuses them — the field-role fence, extended.
- **The display set is the ALLOCATION, nothing else** (owner,
  23-Aug-2026, v4 — supersedes the earlier purchase-history default).
  A linked person sees exactly the designs (and shades, where the
  matrix set shade rows) the admin allocated to them. Purchase history
  feeds only the supplied-so-far numbers and the internal source
  warehouse; it never decides what they see.
- **The recursive one-grammar law.** Every product chip everywhere
  reads `design (doneB / totalB)` — the same grammar the admin sees —
  but the TOTAL is always the reader's own scope: warehouse totals on
  the admin's screens, the admin's allocation on a linked person's
  screen. Same syntax, scoped truth.
- **No warehouse fact of ANY kind reaches a linked person** (owner,
  23-Aug-2026, STK-PRIV final). No live count, no availability word
  (the earlier ✅ in-stock / ⛔ out-of-stock wording is withdrawn), no
  warehouse or market name, no price. Their world is
  supplied-to-them / allocated-to-them, full stop. Staff OPERATIONAL
  surfaces (dept-gated stock work: pickers, check-stock, audits) are
  not product surfaces and keep their numbers.
- **A linked person's tap RAISES a real supply request** — the exact
  srf_ pipeline shape (dispatch feasibility → admin approval →
  warehouse-boy), quantity = remaining allocation, never typed.
  *SHP-1 (02-Sep-2026, PENDING the owner's ruling — proposed as D5 in
  specs/SHP-1_SHADE_PHOTOS.md and built on "build this"):* where the shade
  has a garment photo the tap SHOWS it first and ✅ Request this shade
  raises; a shade with no photo keeps the one-tap raise. Settings
  `SHADE_PHOTOS_ENABLED = 0` restores one-tap everywhere. The
  admin decides; nothing moves on the tap (§15 unchanged). One open
  request per (person, design, shade).
- **Allocation is governed from the admin's dashboard matrix**
  (customers + marketers × design set, shade-level where wanted), and
  the allocated quantity can NEVER exceed the actual available quantity
  in that warehouse at the time of writing — every write door validates
  against live stock.
- **§15c — the web may OPERATE non-approval admin toggles** behind the
  magic-link login (the allocation matrix is the first). Approvals and
  every two-admin action stay Telegram-only (§15 unchanged).

## 17 · Currency display: expenses carry ₦; sale invoices and Inventory-changing outputs carry a bare number

**Ruled 08-Sep-2026 (owner); rulings closed 08/09-Sep; release A shipped
09-Sep-2026, release B pending the owner's live check (see the last bullets).
The surface list itself lives in `specs/CUR-1_CURRENCY_DISPLAY.md` §5.**
Owner's words:
*"keep the expenses in naira, with the symbol of naira intact at all the
places. But whatever invoices we are generating through our sale, or any
updation in sheet which changes our inventory sheet, must be without the
currency symbol or unit. Hence, this will be upon management to decide
what value will fit in (I think we have a Railway variable)."*

- **Expenses side** — the office cash book (EXP-1), PAY-1 payment requests,
  the evening and daily expense reports and their drill-downs: amounts in
  naira with the ₦ symbol intact everywhere.
- **Sales / inventory side** — invoices generated from a sale, and every
  output of an update that changes the Inventory sheet (rates, stock values
  on cards and reports): money printed as a bare number, no symbol, no unit.
  The unit is management's to decide through the Railway environment
  variable (`CURRENCY`, read in `src/config/index.js`, default `NGN` today),
  never hardcoded.
- **Amended 08-Sep-2026 (owner, after the CUR-1 research):** *"Make a
  two-variable currency. If I want to give the invoice to the customer
  directly, I will put the second multiplier on the rate which I provided,
  and that will fill the remaining fields dependent on it, using that
  multiplier with the rate (but without currency symbol). Freeze the label
  per invoice later with a new column. I am not working on the landed cost
  but I will make changes in those fields also as per the first value of
  currency, without the second variable and without currency symbol."*
  Variable 1 = `CURRENCY`, the accounting unit rates are entered and booked
  in; variable 2 = a multiplier on the entered rate for the customer copy of
  an invoice, every dependent field refilled from the multiplied rate, no
  symbol. Landed cost follows variable 1 only, bare. Per-invoice freeze
  comes later as a trailing column. Doubts D1–D6 in `specs/CUR-1_CURRENCY_DISPLAY.md`.
- **Closed 08-Sep-2026 (owner): "Go with as recommended"** on every CUR-1
  ruling R1–R18 and doubt D1–D6, with this clarification in his words:
  *"if there is no multiplier or variable, it doesn't get converted into the
  local currency (Nigeria). In all the places where the second variable is
  fulfilled or supplied during approval, it will show the value in local
  currency but without the currency symbol."* So: no multiplier → the
  entered variable-1 value, unconverted, bare; multiplier set globally
  (Settings) or supplied by the approving admin → the local-currency value,
  bare. Layouts to be approved before implementation: `specs/CUR-2_INVOICE_MULTIPLIER.md`.
- **Amended 09-Sep-2026 (owner, the integrity ruling — his words):** *"Whenever
  the multiplier is provided it will get reflected in the invoice, but in my
  sheet whatever internal calculation happens will happen only WITHOUT the
  multiplier, with both recorded and stored separately, making it consistent
  over the ledger and transaction. Make an arrangement for having these two
  fields handled separately with integrity."* So the Invoices row holds
  BASE figures only (`lines_json`, `subtotal`, `total`, `amount_paid_at_issue`,
  `balance_after_issue` — variable 1, never multiplied) and the factor sits
  alone in the one trailing column `rate_multiplier` (blank = none, never
  `1`); the document is re-rendered from stored base × stored factor; the
  ledger, Transactions and the statement move by the base figures only.
- **Closed 09-Sep-2026 — the four bullets that were "open until CUR-1
  reports" (CUR-1 R1–R18, D1–D6 and CUR-2 Q1–Q6 + D7, each "as
  recommended"):**
  - *Surface list.* Side A (`₦`, always): the EXP-1 cash book, 🌅 Open
    Branch, the 20:00 finance report, PAY-1 payment requests, task
    incentives (R11 — a payout; the stored `Incentives.currency` is the
    literal `NGN`, never the env), the approval reminder's expense/payment
    lines. Side B (bare): the sale invoice (PDF, `/i/<token>`, Telegram
    caption), the sale wizard's chips and acks, price update, Edit Bale,
    Check Stock, Stock Value, container/allocation values, supply reports,
    rankings, purchase pattern, customer 360, the reports engine and
    analytics (R17), catalogue price badges (R9), landed cost — sealed rate
    2 dp, `$` inputs kept, FX pair hardcoded (R8), the return credit line
    (R4), the customer statement / `/balance` / `/ledger` / the
    "Outstanding as of today" line (R5), customer payment IN — Record
    Payment card, receipt flow, payment-recorded replies (R6; closes
    `docs/CUSTOMER_PAYMENT_DOOR_2026-09-08.md` Q13), credit limit and
    "Owes …" (R12). Trial balance and daybook stay exactly as today until
    the finance portal takes them (R5a). Input prompts still NAME the unit
    the admin must type, and the AI data context keeps its per-number code
    (R18). The full site table: `specs/CUR-1_CURRENCY_DISPLAY.md` §5.
  - *Blank `CURRENCY`.* Means `NGN` (D6) — variable 1 is the accounting
    CODE only (ledger narrations, the FX pair's quote leg, incentive rows),
    never a display unit. There is NO label variable: the once-printed
    header label of CUR-1 R14 was superseded by the multiplier ruling
    (R2b/R12b) — a customer copy is converted, never labelled. The second
    variable is `INVOICE_RATE_MULTIPLIER` (Settings cell; env of the same
    name is its boot default; blank / 0 / 1 = none).
  - *Statement and cards.* SLED-1 statement, the OTP ledger, the return and
    payment approval cards: side B, bare, variable 1. The invoice is the ONLY
    local-currency paper; the customer's own ledger stays in variable 1
    (D7 — a per-customer ledger cannot be multiplied because each invoice
    may freeze a different factor).
  - *Transactions and narrations.* Transactions carries no unit column
    (`PricePerYard`, `AmountPaid` are bare) — nothing to change. Ledger
    narrations keep the stored code (`… Cash NGN 5000`), forward-only, no
    rewrite of history (R7).
- **Shipped 09-Sep-2026 — release A** (CUR-1 build steps 1–5 + the CUR-2
  multiplier on the Settings-fulfilled path): `src/utils/money.js` is the
  one money module (`expense` / `sale` / `saleRate` / `code`); the invoice
  prints bare in both states; `Invoices.rate_multiplier` (col W) freezes the
  factor at issue; the S-CUR smoke lint runs in warn mode. **Release B
  (pending the owner's live check and go):** the wizard's Step 5 in
  `approvalEvents.js` (supplied-during-approval door, `INVOICE_MULTIPLIER_ASK`),
  the `telegramController.js` sweep, deletion of the `format.js` shims,
  S-CUR in fail mode. Until release B ships, the surfaces those two files
  print still carry their old symbols — the shims keep them exactly as
  today.
- **PENDING OWNER APPROVAL (verbatim, CUR-2 step 5 — not yet in force):**
  *"Shipped <date>: the multiplier is frozen per invoice in Invoices column
  W; the sale wizard's prompts name no unit — R18 is superseded for the sale
  wizard because the amendment made 'Naira' factually wrong there; the
  customer's OTP ledger stays in variable 1 (D7)."* Recorded here so the
  release-B session inserts the owner's yes/no, not its own wording; the
  Column-W half is already true (release A), the wizard half is release B.

- **Ruled 09-Sep-2026 (owner), after release A:** *"There must not be any
  invoice showing the factor (multiplier). It is the internal process of
  entering the details which has to be shown internally if required, not
  to the other Telegram user or customers."* The factor appears only on the
  wizard card while the approving admin enters it, in `Invoices.rate_multiplier`
  and in the AuditLog payload. It is never printed on the invoice document,
  the invoice caption, the approved reply, the requester's card, the sealed
  wizard card, or any message to another Telegram user.

## 18 · Who may see a store's sales is ticked by an admin, per person — nothing until ticked

**Owner ruling, 24-Sep-2026** ("grant access to see the sales from different
warehouses to different employees … through checkboxes"; "only kano details are
being shown to the kano manager, not the other warehouses").

- An **admin** sees every place's sales on every report door, as before.
- Anyone else sees the sales of exactly the places an admin ticked for them in
  👥 Human Resources → 🔐 **Sales Access** (Users sheet column L
  `store_sales_places`). With nothing ticked they see **nothing**: the 🏬 Store Sales
  and 📒 Customer Supplies tiles are hidden and a stale tap is refused in one line —
  even if a department's `allowed_activities` lists Customer Supplies. A grant ADDS
  both tiles; no grant REMOVES both.
- The grant is **immediate** (one admin, no second signature — read access only, one
  tap revokes), **logged** (AuditLog `sales_access_updated`) and **told** (a one-line
  DM to the person when they GAIN access). **A removal is silent** — no removal
  message ever reaches an employee (owner, 24-Sep-2026); the tiles simply leave
  their menu.
- The grant governs 🏬 Store Sales and 📒 Customer Supplies together (including
  which sale bills the day card offers). 📦 Supply Details is **not** yet governed
  (owner: "needs more polishing, leave this for now") — keep it out of a
  place-bound department's CSV until it is.
- Column L is separate from column I `warehouses` (the supply-door scope): granting
  a report never changes where a person may raise a supply from.
- A failed Users read scopes a person to **nothing**, never to every place.

Spec: `specs/SSA-1_SALES_ACCESS.md`. Code: `src/services/salesAccessService.js`.

## 19 · A customer belongs to the region of their stores; an employee sees only their own region

**Locked 30-Oct-2026 (owner, CRM-R1).**

> "a separate selection of chips from different regions … Lagos (Lagos +
> Idumota) … Kano office … This separation of customers will take place in
> all other regions." — "this bifurcation … shall always be done as and when
> required … employees who belong to a certain region shall not be seen from
> another region, only admin can see all of them at once." — "Prospect will
> be given a region as and when they get added by employees … tagged
> temporarily."

- **Region = the city of a store** in the Locations register (LOC-1). A
  customer belongs to the region(s) of the stores on their Customers row
  (col N, CUS-3). Computed every time a screen opens — never tagged by hand,
  never on a schedule; a newly registered city is a region at once.
- **A buyer's store is stamped by the approved sale** (CUS-3). **A prospect's
  store is stamped when they are added** — the adding employee's own store
  (one store: silently; several, or an admin: a chip pick, or "place later")
  — and is *provisional* until the first sale; the region's staff or an admin
  may correct it on the customer's card (`🏙 Change store`).
- **An employee sees only the region(s) of the stores on their own Users row**
  (col I): 👤 Customer Details opens on their region; another region is
  refused; the supply request's `🌐 All customers` is their region's. **Only
  an admin sees every region, or everyone at once.** A blank stores cell
  (`❔ Not placed yet`) is the admin's to place; it is offered to a store's
  picker as CUS-3 always did.
- Never a fraction of this: no customer is hidden from an admin, and the
  `❔ Not placed yet` chip exists exactly so that nobody is lost.
- Enforced: `src/services/customerRegion.js`; `telegramController`
  (`cd:rg|pg|cs|css`, `acst:`, `srf_cu:__all__`); the `add_contact`
  executor. Spec: `specs/CRM-R1_CUSTOMER_REGIONS.md`.
- **Amended 12-Dec-2026 (TRF-25, owner's sign-off): on a transfer, the
  customer's NAME is read by the people on that transfer, whatever their
  area** — the person who raised it, the dispatcher, the receiver and the
  admins: the dispatcher packs for that customer and the receiver supplies
  them. Anyone else who meets the transfer reads `👤 For a customer`, and
  the lists never carry the name. **Picking stays inside this rule:** "Who
  is it for?" offers a store's customers only to a person whose own area
  holds that store (the stores on their Users row, and every store the
  Locations register puts in the same city as one of them); a customer the
  person may not see is named later by the receiving store's own people or
  by an admin. Enforced: `src/services/transferAudience.js`.

## 20 · Typed words never reach the AI for the sheet

**Locked 01-Nov-2026 (owner, TXT-1).**

> "I would like to make all sheet read and write prohibited through AI
> model API. It would either get through [the script lines] or get message
> to open chips." — "Go with switch."

- **No sheet read or write is ever driven by an AI model's reading of a
  typed sentence.** A typed message is either one of the local script
  lines the bot reads itself — `Sell 1100/1, 1091/1 kano` or the bare
  `Sell 1111, 1112 to Abba` (SELL-T3 / T3d),
  `Return 771, 779, 6189/5` (RET-5), `Transfer 832, 1186, 786 to kano`
  (TRF-23), every number resolved against live stock, a tap still
  required; and since 03-Nov-2026 (TXT-2) the bale card for `1112` /
  `Bale details of 1112` — or it gets the chips card (`👋 I work with the
  chips, not sentences.` + the lines it reads + `🏠 Menu`). OpenAI is not
  called for text. New local lines are added from the typed-text census,
  one detector + the existing branch + a test each.
- **The switch is the owner's:** Settings `AI_TEXT_PARSER` — `0` (default)
  as above; `reads` = the AI may answer a QUESTION about the sheet, and an
  action it names that would change the sheet is refused
  (`✋ Typed words never change the sheet.`) — "read" is an explicit list,
  anything else is a write; `1` = the behaviour before 01-Nov-2026. No
  deploy either way.
- **Photo reading is not this rule:** the bill check on a sale card, the
  bale-label and task-note OCR read pictures, not the sheet, and a person
  confirms every figure on chips before anything is written.
- A typed line the bot cannot read is never guessed at: it gets the card,
  never "Need more info", never a half-understood action.
- Enforced: `src/utils/typedRouter.js` (`mode`, `isRead`, `READ_ACTIONS`,
  `sendChipsCard`); `telegramController` at the former intent-parser call.
  Spec: `specs/TXT-1_NO_AI_TEXT.md`.
- **TXT-3 (04-Nov-2026, owner's final go):** the whole typed script is a CONSTANT
  syntax — first word = verb, body read deterministically (`typedRouter.localIntent`),
  every line landing on its existing branch so every write still opens its approval
  card; a known verb with a bad body gets its own line back; `help` shows the script;
  an unknown first word gets the chips card and is counted (`nlp_off`, first 40
  characters). No typed payment line (01-Nov ruling stands). Spec §8.

## 21 · One gate for every request; the same thing is not raised twice

**Locked 10-Nov-2026 (owner, APG-1 + PAY-5).**

**One exception, the owner's own (01-Jan-2027, rule 30): a shop tag is approved in the database,
outside this gate. No other request type may follow it without his word.**

> "There are multiple salary requests being raised by the employee. It
> should not happen with them asking for the same approval again and again."
> — "I want to build a strong foundation on which all other approvals also
> sit. Otherwise every gate and channel will have its own method / path."
> — "increase the reminder hours from 4 to a day. Everything else looks good
> with twin rules, salary, and scope." — "make sure that the requester …
> gets the notification back as and when approved by the admin, one by one,
> with the name and number of approvers required."

- **Every request is raised through the approval gate**
  (`approvalGate.raise`) — never by writing the queue directly. Since
  10-Nov-2026 (phases 2 and 3, owner: "Go with all the remaining phases")
  every door is on it; the smoke check S-APG fails on any direct queue
  write outside the gate.
- **Two taps of one Submit are one request**, on every door: the same
  person raising the same request again within seconds
  (Settings `APPROVAL_DOUBLE_TAP_SECONDS`, 20) is handed the first one's
  request. No second row, no second admin card.
- **The typed AI sentences that changed the sheet have tap doors**
  (11-Nov-2026): a customer's payment is 💰 Finance → 💵 Payment Received;
  the revert of a sale is 🛂 Approvals → ✅❌ Decided → the sale →
  ↩️ Revert this sale (admins, dual approval, one revert per sale). Both
  raise the same request types the typed lines raised.
- **A customer's payment received takes TWO admin approvals** (owner
  ruling 15-Nov-2026: *"Two"*): an employee's entry needs two admins, an
  admin's own entry one OTHER admin. The same holds for an office-expense
  batch. The confirm card says which (`Two admins approve it …` /
  `Another admin approves it …`); nothing moves the customer's balance
  before the last signature.
- **A request may name the admin asked first; it is never held by one
  person** (owner, 16-Nov-2026, PRC-2: *"the employee will select the admin
  from the admin list to send for approval"*; *"Go with the
  recommendation"*). On 💵 Payment Received the employee picks
  `🛂 <admin>` or `👥 Any admin`; the named admin alone gets the card, the
  others get it at the first signature or after Settings
  `ASKED_ADMIN_WIDEN_HOURS` (4) with no answer — checked every hour, so the
  other admins get the full card at the wait time whether approval reminders
  are on or off (PRC-2b, 16-Nov-2026; a card that reached no admin is tried again the next hour). The number of approvals does
  not change. Every admin sees the request in 🛂 Approvals marked
  `🙋 Asked: <name>` and may approve or reject it at any time. An employee
  may leave the amount blank (`⏭ Amount not known`): the admin giving the
  FIRST approval types it and the second admin's approval checks it; the
  amount is then frozen (to change it, reject and raise again). An admin's
  own entry always carries its amount. **A signature is bound to the figure
  its signer saw** (PRC-2 review 1, 16-Nov-2026): the second admin approves
  an amount another admin typed only from a check card that shows it
  (`✅ Approve 50,000`, the figure riding the chip — a card that still says
  "not entered" records nothing); every signature stores its amount, and the
  last approval is refused, recording nothing, when the signatures and the
  request disagree (reject and raise again).
- **A request type states its own rule in one place**
  (`approvalRegistry`): what makes two of it the same, and whether a twin is
  refused, flagged or ignored. **The default is flag**: admins see
  ⚠️ Possible duplicate, nothing is refused — refusing by default could
  block a genuine repeat order. A door refuses only once the owner has
  ruled for it.
- **Payments (ruled, amended 11-Nov-2026):** a duplicate is the same
  **account number, name and amount** while one is open — waiting on
  approval, or approved and not yet paid. *"Then the admin will be able to
  refuse it."* The **same person's** repeat is stopped at the door and the
  open request is shown instead. A request raised by **another person on
  someone's behalf** is never refused by the bot — *"you don't have to
  refuse it on your own, but the admin will be notified"*: it is raised,
  the card says who raised it for whom and which request it repeats, and
  the admin has ⧉ Reject as duplicate. An admin may also send their own
  repeat anyway; it is then marked ⧉ on every card.
- **Salary (ruled):** picked by chip with its month; one salary per
  employee per month, a paid one included. A salary advance is its own
  chip. A typed "salary" is sent to the chip.
- **Submit fires once** on a gate door: the button goes at the tap and one
  confirm is one request.
- **The requester pushes with 🔔 Remind approvers, not with a second
  request**: the same card to the admins who have not signed, once a day
  (Settings `REQUEST_NUDGE_HOURS`).
- **The requester is told at every signature**, by name and time, with the
  count the request needs (`1 of 2`, `2 of 2`, `1 of 1`), and who rejected
  it and — for a duplicate — which request is still open.
- **Who signs is unchanged**: one admin or two stays with the policy lists
  (§8, §13); the gate does not decide or execute.
- Valve: Settings `APPROVAL_TWIN_GUARD = 0` stops every refusal (the flag
  stays), live within the settings cache.

## 22 · A backup never goes to one admin alone

**Locked 19-Nov-2026 (owner, BKP-3).**

> "This backup job should never be happening alone to a single admin. It
> may cause risk to the company data, so make it available only through
> two admins. It will get stricter later."

- **The backup files are the whole company record.** They leave the bot
  only under this rule, and the rule is checked in the one function that
  sends them.
- **"Admin" here means an id in the Railway `ADMIN_IDS` list.** Never a
  role typed into the Users sheet, never an id typed into a Settings cell:
  both can be changed by anyone who can edit the workbook.
- **The daily backup goes to two or more admins, or it does not go.** A
  group, a channel or any other chat is never a recipient. Settings
  `OFFSITE_BACKUP_IDS` may only narrow the list among the admins.
- **A backup on demand takes two admins.** One asks, a DIFFERENT one
  approves (`release_backup`, the ordinary approval queue). The files go
  to those two and to nobody else, and every admin is told who asked and
  who approved.
- **No one-admin fallback.** Elsewhere a sole admin may approve their own
  request so that a one-admin deployment still works. Not here: with one
  admin there is no backup on demand and no daily backup.
- **It only gets stricter.** A change that lets a backup reach one person,
  or a chat that is not an admin, is raised with the owner first. Any new
  door that hands out the company's records in bulk follows this rule.

Spec: `specs/BKP-3_TWO_ADMINS_ON_BACKUP.md` (§6 lists what is not yet
closed).

**Tightened the same day (BKP-4, owner, on the first nightly files in every
admin's chat):** *"I did not ask you to send the backup of the sheet like
this so easily … Can you delete it all? Let you disable this function
entirely for any other admin and give it a switch inside the sheet
itself."*

- **The backup is OFF unless the owner switches it on.** The switch is a
  row on the Settings sheet, `OFFSITE_BACKUP_ENABLED`: `1` is on; `0`, an
  empty cell, a missing row and a sheet that cannot be read are all off.
  Off means no daily backup and none on demand.
- **Nobody receives a backup by default.** Only the admins NAMED in the
  Settings row `OFFSITE_BACKUP_IDS` do, and "every admin" is never a
  default again. An admin who is not named has no part in the function:
  no file, no schedule, no request, no approval card, no notice.
- **The two-admin rule above still stands** when it is on: two or more
  named admins, or nothing is sent.
- **What was sent can be taken back.** Every file the backup sends is
  recorded with its chat and message id, and `🗑 Delete the backup files
  already sent` removes the files of the last 48 hours (Telegram's limit)
  from every admin's chat. Any admin may run it.
- **No bulk-data door opens by default.** A new function that hands out
  the company's records starts switched off, with its switch in the sheet.

Spec: `specs/BKP-4_SWITCH_AND_CLEANUP.md`.

## 23 · A catalogue entry is a count or a named holding, behind one admin

**Locked 04-Dec-2026 (owner, CAT-E1).**

> "There will be entries made for this through one admin approval, entered
> by one of the employees in the company as a sheet or in the typing."

On the layout and its five choices: *"Go with your recommendations and
deploy"*.

- **A line with no customer is a COUNT.** It replaces the number recorded
  as with us for that design, size and place. It never adds. The card
  shows the recorded number beside it.
- **A line with a customer records what that customer already holds.** The
  customer is on the customer list (§9) or the line is not read. It does
  not lower the number with us: the count says what is on the shelf.
- **One admin approves, and nothing is saved before that.** The person who
  entered it cannot approve it while another admin exists. The door is for
  the departments that list the tile, and for admins.
- **An admin approves what he can read.** An entry whose lines do not fit
  one approval card is not sent; it is sent in parts.
- **Nothing is guessed.** A line that breaks a rule is not read, and the
  card says which line and why. A sheet that cannot be read shows nothing,
  never "recorded 0".
- **An older count never overwrites a newer fact.** A count whose recorded
  number changed between the entry and the approval is left alone and
  named: count again.
- **An entry is saved whole, or not at all.** Everything an approval
  changes (the customers on the ledger, the stock numbers, the request's
  own mark) is ONE write. A write that fails saves nothing and the request
  waits; it can be approved again or rejected. An entry that IS saved, with
  only the request still open, cannot be rejected: ✅ Approve closes it.
- **A catalogue that comes back is counted where it is.** A return lowers
  the count out at the place the catalogue was GIVEN FROM and raises "with
  us" at the place it CAME BACK TO, in one write; no count is ever written
  below zero.
- **One lock for the catalogue stock numbers.** Every writer of the
  CatalogStock sheet (this approval, a supply, a loan, a return, the
  admin's own tool) runs inside `services/catalogueLock`, on a fresh read.
  A new writer of that sheet does the same.
- **One reading of "the same design, size and place".** Every catalogue
  writer finds its row with `utils/catalogueKey`: letter case, spaces at
  the ends or doubled inside, and characters that cannot be seen never make
  two rows of one. A row one writer can reach, all of them can.
- **Two rows of one design, size and place are written by nobody.** Where
  the stock sheet holds the same design, size and place on more than one
  row (typed by hand, twice), no catalogue writer chooses between them: the
  entry door does not read a line for it, an approval leaves such a line
  alone, a supply, a loan and a return wait, and the admin's own tool
  changes neither row. Each names the rows; an admin makes them one row in
  the sheet.
- **A sheet that could not be read is not an empty sheet.** No catalogue
  writer takes "could not be read" for "no stock", "no such row" or
  "nothing to return": it stops, writes nothing, and says so.
- **✅ Submit sends what the card shows.** At the entry door a message, a
  file and a tap of one person are handled one at a time, and the entry
  that is sent is the one the card at the bottom was drawn from. Lines
  that would make a card that can be sent too long are not added; a long
  text that Telegram cut in the middle of a line is not read as two lines.
- **🗂 Manage Catalog Stock stays** the admin's direct tool for quick
  corrections, with no approval.

Specs: `specs/CAT-E1_CATALOGUE_ENTRY.md`,
`specs/FIX-CATRETURN_CATALOGUE_RETURN.md`.

## 24 · The attendance report counts the people asked to mark

**Locked 09-Dec-2026 (owner, ATT-RPT-2).**

> "Right now, admin cannot check the attendance of the employees by
> selecting the date or the short chips, showing them the total. Can you go
> through it and let me know how we can bring in the date selection, as we
> have done before, if we want to check the attendance of a person from the
> starting to the ending date?"

On the layout and four recommendations: *"Go with all your
recommendations"*.

- **Who is counted: everyone asked to mark.** Every active employee with a
  department who is not an admin, plus the Required Users list — the same
  people the 09:00 reminder and the chase address. Not the Required Users
  list alone. *(Before: the report's totals counted the Required list only,
  so with an empty list they were empty.)* The report follows Settings
  `ATTENDANCE_AUDIENCE` exactly as the reminder and the chase do: when that
  cell says `list`, only the Required Users list is asked to mark, and only
  it is counted.
- **A mark after the deadline is counted and shown.** It counts as marked,
  and the person's card says how many on its filter chip `🕘 After 09:30 · 3` (the time is Settings
  `ATTENDANCE_DEADLINE_TIME` as it is set today). It is worked out when the
  card is drawn; nothing is stored. A mark exactly at the deadline is on
  time.
- **A working day with no mark is `Not marked`, never `Absent`.** Leave and
  holidays are not recorded, so the bot cannot tell an absence from a day
  off.
- Today is counted once it is marked, or once `ATTENDANCE_CUTOFF_TIME` has
  passed; before that it reads `not marked yet` and is outside the totals.
  Working days before the day a person was added (Users `created_at`) are
  not counted; when the person has a mark older than that day, the count
  starts at that first mark instead, so no mark is ever left off a card, and
  the card says which of the two it used. A mark on a day that is not a
  working day is listed as a day off, outside the totals. A mark whose time
  was not recorded counts as marked and is shown as `time not recorded`: it
  is never counted as after the deadline.
- The report is read-only and for admins only. A sheet that could not be
  read shows no figure: never "0 days".
- **Short cards, people as chips, days behind word filters (owner,
  10-Dec-2026).** *"I want a proper navigation of one or two drill-downs,
  showing the candidate name on the chips. Once tapped, it will drill down
  and open the details of them. I don't want everything to be working on
  card, since it will make it tall."* The report's first card is short: each
  person is a chip with the name and the total (`🟡 Abdul · 22/25`), eight a
  page. A person's chip opens that person's own card: the totals, then
  filter chips in words (`✅ Marked · 22` · `⏳ Not marked · 3` ·
  `🕘 After 09:30 · 5` · `✍️ By an admin · 2` · `📋 All days · 25`); a
  filter shows its days in place, on the same card, as plain lines, twelve a
  page, and the same chip again closes them. No card carries a long list.
  Shown the days as chips and the filters as one row of icons, he answered:
  *"No, this doesn't look good. Please go back to the previous layout."*

Spec: `specs/ATT-RPT-2_ATTENDANCE_BY_DATES_AND_PERSON.md`.

## 25 · A catalogue picture from Drive is checked by the first admin, approved by the second

**Locked 11-Dec-2026 (owner, DRV-1).**

> "I want you to build code within the system of a Telegram bot where I can
> push to the Telegram bot that will retrieve the file from the drive. It has
> a specific location … and will go through the same channel which already
> exists, asking for approval from the admin. The Telegram bot will keep on
> giving me the picture, the numbers, and the colour name, as we have it
> today in code, and I will keep on approving as the first admin finalizing
> both number and name of shade."

> "The person like me who is approving it will be the first admin. After
> making sure that all the sheets are mapped correctly and designs are
> mapped correctly with the proper container associated with the image,
> once I submit it, it goes to the second admin."

- **A second way in, never a second approval.** 📥 Photos from Drive ends in
  the same `design_asset_upload` request as 📷 Upload Product Photo: one
  admin approves, never the person who sent it. Rule 3 holds link by link:
  the goods, the picture in Drive, the first admin on the card, the second
  admin's approval.
- **The door is for admins**: an id in Railway `ADMIN_IDS`, in their own
  private chat with the bot. A role typed into the Users sheet does not
  open it.
- **Nothing the bot reads is written until a person sent the card.** The
  design and page come from the file name and must be a design in stock;
  the container is the one that holds the design; the shade numbers and
  colour names are the picture reader's proposal. Each is shown on the
  card, each can be changed, and ✅ Send is offered only when design,
  container and at least one shade are set. A file name that fits two
  designs sets none: the admin types it.
- **The picture reader is Claude** when `ANTHROPIC_API_KEY` is set (then
  OpenAI, then nothing). It is the bot's one shade reader, so 📷 Upload
  Product Photo gets the same proposal. The reader is given a resized copy
  with no metadata: the original, which carries the phone's position,
  never leaves Drive and the bot's memory.
- **One Drive folder**, kept in Settings `CATALOG_PHOTO_DRIVE_FOLDER` and
  set by sending the folder's link inside the door. The bot reads it with
  its own Google account, read-only; the folder is shared with that
  account, view only. The owner's own folders stay private: a copy is made
  for the bot.
- **A picture is sent once.** One whose Drive file is on a photo row that is
  waiting, live or replaced is not offered again; a rejected one is.
- **Pages are shown in the order they were sent.** With no photo live for
  the design and container every picture is sent as a page, so two pages
  may be approved in either order; with a photo already live the admin
  chooses between adding a page and replacing.

## 26 · The audit report is counted in the store's unit; two admins move a store

**Locked 05-Dec-2026 (owner, AUD-D2).** On a screenshot of the admins'
📊 Audit delta card for IDUMOTA in thans:

> "When, in the case of stores present in Lagos (that is, cashmira, Chinos,
> Idumota), the reconciliation audit report, the audit delta which I have
> attached in the image, must be counted in bales unless and otherwise there
> is any design where it is opened and entered as Bales + bundles(thans) and
> we have bundles available in the store as well. Make a thumb rule which
> will only get toggled for any store by two admin approvals."

On the layout and its four choices: *"Go with all your recommendations"*.

- **The thumb rule.** The admins' audit delta card arrives in **bales** for
  a store in Lagos and in **thans** for a store in Kano. The city is the one
  the audit tile groups the store under, so a new store follows its city.
  Any other city follows the bales rule.
- **A design still shows what it holds.** In the bales view a design sealed
  on both sides reads in bales, a design with loose thans reads `xB + yt`,
  a design with every bale opened reads in thans (the 29-Oct rule, kept). A
  bale opened since the last count reads `book 12B → counted 11B + 4t`,
  `1t short`: it is never forced into bales.
- **Two admins move one store.** One admin asks, a DIFFERENT admin approves;
  only admins can ask; one request per store at a time; every admin is told
  when it changes. The admin who asked cannot approve it, and the write
  itself refuses a pair that is not two different admins. A request that
  such a pair has already written is closed by the next Approve (closing
  writes nothing), so this rule leaves none that can be neither approved
  nor rejected.
- **Only the audit report changes.** The unit decides the view the card
  arrives in. It does not change the count, the match / recount decision,
  what the auditor is told, 🔬 Deep inspect, 📐 Display Units, or any sale
  screen. The chip on the card still shows the other views.
- **A card always arrives, and in one message.** A Settings sheet that
  cannot be read is the rule. A long card prints every design that fits,
  names the rest by code, and its Store line counts every design.
- **On the card:** bales are named before thans, each unit with its own net;
  a zero part is not printed (`12B`, never `12B + 0t`); bale sizes are
  folded (`book: 85 bales of 5t, 9 of 4t, 10 of 3t`).

Where: `src/services/auditUnit.js` (the rule, the store's own Settings row
`AUDIT_UNIT.<store>`, the switch), `src/services/auditDeltaViews.js` (the
card), `src/flows/warehouseAuditFlow.js` (the arriving view, the admins' row
and card), `src/risk/evaluate.js` (`set_audit_unit`).
Spec: `specs/AUD-D2_AUDIT_REPORT_UNIT.md`.

## 27 · An old request asks before it is approved, and every approval names its approver

**Locked 19-Dec-2026 (owner, APR-OLD).**

> "I can see all these approvals being approved by a user whose number is
> shown, but there is no name for that. Let me know how I will get it and who
> this user is. Also, the approval which is being approved, I need to check
> against which approval and what access has been provided to them. There
> could be an approval made by mistake"

That morning one admin approved everything waiting in three groups of the
🛂 Approvals list in six minutes; fourteen of the requests were 99 to 222
days old, and each was carried out against the records of that day. On the
four changes proposed: *"Go with the recommendation."*

- **A request that has waited 14 days or more asks before it is approved.**
  The bot shows the admin how old it is, what it is, and who raised it when,
  with `✅ Approve anyway` and `❌ Reject`. Nothing is signed, written or
  started until ✅ Approve anyway. The number of days is Settings
  `APPROVAL_OLD_DAYS` (14; `0` = the question is off; an empty cell is 14).
- **It is a question, not a lock.** An old request can still be approved,
  and who may approve is decided where it always was (§11, §21). Each admin
  answers for themselves: on a two-admin request the second admin is asked
  too. An answer stands for one hour.
- **A request whose date cannot be read, or lies in the future, is asked
  about.**
- **Every door that approves asks:** the request's card, the 🛂 inbox, the
  routing chips of a person request (before the routing is written), a sale
  wizard picked up again, the supplier picker of a request that was never
  approved (the person who was picked is assigned at the answer), and the
  buttons of the steps an approval opens (a typed amount, an entered rate,
  the paying account), whose figure is carried through the question.
- **Not asked:** rejecting; closing a sale whose goods are gone as done (it
  runs nothing); a transfer's own steps (§8 has its own reminders); a
  re-pick after a supplier declined; the last step of the sale wizard.
- **A request that cannot be read approves nothing.** The admin is told to
  tap again.
- **Every approval names its approver.** The name on the Users sheet stands
  alone. A person with no Users row is shown by the name they gave Telegram
  WITH their number beside it (`Musa K (8794000000)`): a Telegram name is
  chosen by its holder, so it never stands alone on a record of who
  approved. Only when no name can be found is the number shown alone.
  Records already written with a bare number are looked up again when they
  are shown; the sheet is not rewritten.
- **The admins are listed on 👥 Manage Users**, by number and name. Who can
  approve in 🛂 Approvals is the Railway `ADMIN_IDS` list and nothing typed
  into a sheet (§22 says the same of the backup). A person who holds the
  admin role on the Users sheet without being on that list is named there
  too, with what the bot lets them do. **What it lets them do is older than
  this rule and is the owner's to rule on:** among other things a request
  of theirs that needs two admins is approved by one admin, they approve
  transfer dispatches and confirm receipts, a transfer they dispatch
  themselves moves stock at once, and they see customer balances.

Spec: `specs/APR-OLD_OLD_REQUESTS_AND_APPROVER_NAMES.md`.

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
  without regard to capitals, extra spaces or characters that cannot be seen.
  Who removed it, when and why are on the request and in AuditLog. (§14:
  removal is a status flip.)
- **It disappears only where goods would ARRIVE or a store is ASSIGNED**:
  receiving goods and containers, a transfer's destination, a new employee's
  or customer's store, display units, the warehouse audit, the catalogue
  places, Manage Users, the web pin. A request that would land goods at, or
  assign, a removed store is refused when it is approved; a new transfer to
  one is refused when it is raised and again when it is dispatched. A screen
  that writes with no approval (Manage Users 💾 Save, Manage Catalog Stock
  ➕ Add, 🏙 Change store) checks the list again at its write.
- **It is never hidden where stock is chosen FROM.** A removed store that
  holds goods again shows on the selling and transfer pickers marked
  `· removed`, so the goods can be sold or moved out.
- **History keeps the name.** Past sales, Store Sales, Customer Supplies,
  Supply Details, Stock by shade, the movement ledger, statements, decided
  requests and Sales Access read as before.
- **Refused while the warehouse is in use**, checked when the card is drawn,
  again at Send and again at approval, each time on fresh reads (a sheet
  that cannot be read refuses): goods on the shelf or on the road there (any
  row that is not sold), an open transfer from or to it, any other waiting
  request that names it (or a waiting request that cannot be read),
  catalogue books counted in the office there, or an active employee whose
  ONLY store it is. Employees and customers who have it among several
  stores are counted on the card; their records are not changed, and no
  cell of theirs is ever cleaned (an empty store cell would widen what they
  see). For the same reason Manage Users does not save a list in which
  every store left is a removed one.
- **Two admins**, for removing and for restoring (§14). Only an admin of the
  Railway `ADMIN_IDS` list can ask; that admin is the first, one OTHER such
  admin approves, and the approval refuses any other pair. One request per
  name may wait at a time. A removal or a restore that is already in force
  cannot be rejected: ✅ Approve closes it. **Add Warehouse needs two admins
  as well from this day**: an employee's request two, an admin's own one
  other admin.
- **Restore is the same door** (↩️ Restore a removed warehouse). ➕ Add
  Warehouse for a removed name says it was removed and points to ↩️ Restore,
  at the door and again at approval, so an old waiting Add Warehouse request
  cannot bring a name back.
- **Goods that come back are accepted, never refused.** A return, a sale
  revert, a restarted sale, a rejected transfer, a receipt or a than added
  with ✏️ Edit Bale puts goods into the store they belong to, even a removed
  one. Every admin is told at once, and 🩺 Data Health (check C16) names the
  store every night until the goods are gone or the warehouse is restored.
- **The cell is a safety valve.** Emptying `WAREHOUSES_REMOVED` by hand
  undoes every removal at once. Like every Settings cell it bypasses the two
  admins: protect it. A name that holds a comma, a semicolon or a line
  break, that reads as a number, or that reads `0`, `off` or `none` is not
  removed by the bot (in the cell those three words name nothing). Two names
  that differ by punctuation (`Kano-office`, `Kano office`) are two
  warehouses.

Spec: `specs/WH-R1_REMOVE_WAREHOUSE.md`.

## 29 · An audit ends with a PDF of the store's pictures, asked once a week from the person who counted

**Locked 30-Dec-2026 (owner, AUD-P1).**

> 28-Dec: "the final step would be to add the PDF of a reference showing the
> physical images of goods present in the warehouse. What I expect from the
> bot is that it should ask the person who has done the reconciliation for
> the PDF of the warehouse images for his final submission, attached soon
> after 100% reconciliation of that particular warehouse is met, with the
> same person who did in the reconciliation, with his data, must attach the
> PDFs."
>
> 29-Dec: "You may consider asking for the PDF after every 1 week, as soon as
> the next reconciliation of 100% is met."
>
> 30-Dec, asked whether a store where nothing was sold and nothing counted
> since its last PDF is asked again: "Every week, build and deploy".

- **When a store is asked.** When it is at 100%: its list is not empty and
  every design on it stands on a matching count (the newest count of the
  design, of any kind, is a match whose book figures equal the stock now; a
  later count that did not match keeps the design open until it is counted
  again; an admin's cleared flag is a tap, not a count). 0 of 0 is never
  100%.
- **Once a week, every week.** The first time, as soon as the store is at
  100%. After that the store has a request day: every 7 days from the day
  the bot last asked. On that day a store at 100% is asked whether or not
  anything was sold or counted since the last PDF; a store below 100% is
  asked as soon as a count completes it. However often a store drops and
  returns to 100% inside the week, it is asked once. Settings
  `AUDIT_PDF_EVERY_DAYS` (7; `0` = at every return to 100% with a new count;
  a cell that is not a number is 7).
- **The week starts the day the bot asked**, not the day the PDF was sent.
  The store's request days are fixed from that day (every 7 days); a PDF
  settles the request of its week, and the next request comes on the first
  request day after it. So a PDF sent 6 days late is followed by a request
  the next day, and one sent 8 days late by a request 6 days later. A store
  that reaches 100% late, or whose request day falls on a day off, is asked
  on that later day, and its request days count from it. An admin's request
  for a new PDF starts no new week. A request closed without a PDF is that
  week's request.
- **One request at a time.** While a PDF is not sent, no second request is
  opened for that store.
- **Who is asked: the person who counted.** The sender of the newest count
  the store stands on. One design counted again is enough: that person is
  then asked for the whole store. The bot knows who SENT a count, not who
  stood in the store. When nobody who counted can be asked (nobody who
  counted may use the bot any more, the person asked has left, or the card
  cannot be delivered), every admin is told at once; a person who counts a
  design of that store afterwards is given the card.
- **Who may send it:** the person asked, and anyone whose count the store
  stands on (for a design on its list now: the sender of its newest matching
  count, unless a later count of that design did not match). Under "every
  week" a request needs no new count, so this is not limited to counts made
  since the last PDF. Nobody else: an admin only when the admin counted.
- **What is sent:** PDF files only, up to 5, in the person's own chat with
  the bot. A picture or another file is refused and the step stays open.
- **No admin approval** (the exception to §3). The PDF is recorded at once.
  Every admin of the Railway `ADMIN_IDS` list, except the sender, receives
  each PDF and one card: every design with the figure counted and the day,
  who counted how many, and what changed since. Any admin can ask for a new
  PDF with one tap and a reason; the first one stays on record.
- **Stock that moved before the PDF arrived** does not refuse it: the PDF is
  accepted, and the admins' card names the designs whose figures changed.
- **The person's cards show no figure.** The count is blind (rulings of
  20-Jul and 16-Sep-2026) and stays blind here: the request, the step and
  the receipt name the number of designs and the days they were counted on.
  The figures are on the admins' card alone.
- **If it is not sent:** the person is asked again each working morning
  (the attendance working days; 09:00 Lagos, Settings
  `AUDIT_PDF_REMINDER_HOUR`, never before 06:00 or after 17:00). After 3
  days every admin is told, once, and any admin can close it without a PDF
  with one reason (the notice given at once when nobody can be asked is a
  separate one). A PDF owed for a store that has no goods left, was removed
  (§28) or is no longer audited is closed by the bot, and every admin is
  told.
- **Nothing is decided on a sheet that could not be read.** The morning
  check reads the store list strictly: when the stock sheet, the Settings
  sheet or the Users sheet cannot be read, it closes nothing, opens nothing
  and tells nobody, and runs again five minutes later. A store never drops
  off the list, and a person is never taken for "cannot use the bot",
  because a read failed. A stock sheet that answers with no rows at all is
  not a store without goods: nothing is closed on it.
- **A store never asked before** is asked only when its newest count is at
  most 14 days old, so the first day does not ask for stores counted months
  ago.
- **Where it is kept.** The PDF stays in Telegram: the bot keeps its file
  reference and passes it on, and downloads nothing. The record is four
  kinds of store-level rows on the StockTakes tab (asked, sent, sent back,
  closed), with no new column. The PDF is in no backup and cannot be opened
  from the sheet.
- **Switch:** Settings `AUDIT_FINAL_PDF` (1; `0` = the audit as it was
  before, nothing is asked). A step switched off stays off while the
  Settings sheet cannot be read.
- **Not changed:** the count, the two-miss flag, the admins' delta card, any
  approval rule.

Spec: `specs/AUD-P1_AUDIT_FINAL_PDF.md`.

## 30 · A shop tag is a customer's place on the map: saved by its tagger, approved by one admin, kept in the database

TAG-1, owner 30-Dec-2026 to 01-Jan-2027. His words: *"I'm going to tag the customer shop directly
into the Telegram bot … Similar to the way attendance is being marked by the employees"*; *"there
must be an approval … waiting in the queue to get approved by any of the admins. All the employees
in all the departments can tag it … If it is relevant, the admin will accept it under the right
category of product. Geotagging can be done for one customer having different places also."*;
*"I would suggest using it on a database which has proper functionality and rules already existing
… The sheet must only contain the snapshot of the current situation … make a good arrangement for
him to cache the data before he finally submits them all"*; on the final layout with a sent tag
waiting in the database: *"Go with your recommendation, build and deploy"*.

- **What it is.** A shop tag is a customer's place on the map. Every employee may tag (an active
  Users row, a marketer or salesman included; an id of Railway `EMPLOYEE_IDS` that has no row; an
  admin too), in their own chat, by sharing their position with the button Mark Attendance uses. One
  customer may have several places; a tag near another place of the same customer is FLAGGED
  (Settings `SHOP_TAG_NEAR_M`, 50 m), never refused. A place points to its customer by id (rule 12).
- **Two doors, one button.** Mark Attendance and this tile both ask for a position with the same
  words. Only the door the person opened last takes what is shared: opening one ends the other's
  wait, and going on to any other tile ends this one's. A position meant for attendance never
  becomes a shop's, and a shop's never marks anybody present.
- **Saved as it is given.** The position is saved the moment it arrives, as that person's own
  saved tag, and every answer after it as it is tapped or typed: a pause, a dead phone or a
  restart of the bot loses nothing. Several tags can be saved and sent together. A saved tag that
  is not sent in Settings `SHOP_TAG_DRAFT_DAYS` days (14; `0` = never) is deleted: its person is
  warned on the mornings before, and told when it happens; nothing is deleted before a morning line
  has said so, also when the number in Settings was made smaller.
  A saved tag is nobody's shop and no admin sees it.
- **Whose shop.** The person picks the customer from the customers they may see (rule 19: their
  own area; an admin everyone), or types what is on the shop's signboard (`🆕 New customer`,
  `⏳ Add customer later`): the tag is then sent with no customer and cannot be approved until its
  tagger or an admin names the customer, by a tap, by id (once an admin has named it the tagger does
  not change it; the name typed at the shop stays on every card beside it). A marketer or salesman,
  and an employee with no store on their Users row, is shown no customer list. A new customer is still added
  through the one door (rule 12b) with its own approval. A marketer's or salesman's typed line at
  an open tag step joins the typed words rule 12b lets them send.
- **One admin, never the tagger.** A sent tag waits for ONE admin of Railway `ADMIN_IDS` (never a
  Users-sheet role, never its tagger), who opens it, sees the map (no map, no approval), and approves
  it under at least one product category of the admin's OWN choosing (the tagger's ticks are a
  printed hint and are never applied), or rejects it with one reason; what was read on the card is
  what is decided (a card that is out of date decides nothing). The first decision stands; every other card says
  who decided; the tagger is told. An admin's own tag is saved by that admin under a category at
  once and the other admins are told. Nothing is a place before approval. The customer is read
  afresh at approval: a missing, merged, rejected or inactive customer approves nothing. A tag
  that has waited as long as rule 27's limit asks first.
- **Where it lives (an exception to rules 10, 11, 12 and 21).** The queue and the record live in
  the DATABASE (`shop_tags`, its trail `shop_tag_events`), and the database's own rules guard
  them: a status moves only along one line (saved, waiting, approved or rejected; approved,
  removed), by one statement that names the status it leaves, so of two admins who tap at once one
  decides. A shop tag is approved by an admin but it is NOT a request on the ApprovalQueue tab and
  is not raised through the approval gate: **no other request type may follow it without the
  owner's word, and shop tags join the general queue when that queue itself moves to the
  database.** It therefore has its own row in 🛂 Approvals and is not in 📨 My Requests, the hourly
  reminder, ✅❌ Decided or the digest counts.
- **The sheet is a snapshot.** The tab `ShopTags` is a copy of the present state of every SENT tag
  (waiting and approved always; rejected and removed for Settings `SHOP_TAG_DECIDED_DAYS`, 30),
  rewritten whole from the database. The bot never uses it as data, and anything typed into it is
  overwritten. It carries NO position (an exception to rule 10's "nothing derived is kept on a
  sheet", by his words above).
- **The position.** Latitude and longitude live in the tag's own database row and in the map
  message Telegram shows, and nowhere else: not on a sheet, not in a log line, not on a card, not
  on a customer's paper, not with a linked customer or linked marketer. The map is opened by
  admins, and by the staff of the customer's region (rule 19: the people whose own area holds one of
  the customer's stores; a customer with no store on record is opened by admins only; never by a
  marketer or salesman). A rejected tag's position is deleted with the decision. A forwarded position, a live position, a place picked from the map search, a
  position that is not fresh and a position sent in a group are not taken. The bot cannot prove
  the person stood at the shop; it records who tagged and when.
- **An approved place.** For those who may open the map, 👤 Customer Details prints one line for each
  place of the customer (its name or number, its categories, who tagged it and when) and
  `🗺 Places on map`. 🗂 Tagged shops (admins of `ADMIN_IDS`) lists the places by customer, by category and by person.
  `🗑 Remove this place` takes one admin and one reason: the row, its tagger and its approver stay on
  record, it is no longer shown as a place, and the other admins are told. The tagger of a waiting
  tag may remind the admins once a day.
- **Switch:** Settings `SHOP_TAG_ENABLED` (1; `0` = nothing can be tagged, sent or decided). A
  feature switched off stays off while the Settings sheet cannot be read.

Spec: `specs/TAG-1_SHOP_TAG.md`.

## Direction recorded (15-Dec-2026): each person sees what concerns their work

Not a build yet. The owner, signing off the bale switch:

> "Remove the first line since the sheet and everything is the internal
> activity, not the frontend for the workers. Going ahead, I will separate
> the views based on the concern of each person/department in the company
> based on their activities."

- **How the records are kept is internal.** A message that goes to workers
  (not admins) says what changed for their work: which bale holds what,
  what to load, what arrived. It does not speak of the sheet, of rows or of
  how the bot stores things. Applied first in EDB-3: the line the store's
  dispatch and warehouse people get after a switch says "the records were
  corrected" and names what each bale holds.
- **Views will be separated by person and department**, on the owner's
  word, feature by feature. Until he asks, existing screens are not
  rewritten; a NEW message for workers follows the line above.

## Incident log (why these rules exist)

| Date | Incident | Rule born |
|---|---|---|
| 31-Jul-2026 | Duplicate transfer ids after redeploy — tapping one chip opened another transfer's card | §8 (TRID-1) |
| 01-Aug-2026 | 46-page dispatch PDF vs card: 14/43 bale numbers differ (unverified mix of causes; 3 foreign pages) | §3 (TRF-13 queued) |
| 02-Aug-2026 | Transfer 02Aug·01: typed 869/843/874/864/903, FIFO pre-pick logged 867/842/873/863/903 | §2, §4 (TRF-14/15, REP-2 repair) |
| 02-Aug-2026 | Typed sale could flip a duplicated number in both warehouses | §6 (12e / TRF-INT4) |
| 07-Aug-2026 | `/revert_packages` logged admin corrections as customer returns, all stamped with the first row's buyer | §6d (RET-2) |
| 19-Aug-2026 | One Kano sale queued FIVE times with five refs — the sales-bill photo fires submit (an album fires it per photo), the button stayed live through the slow work, and the queue append was blind | SUB-1 (single-flight + render-minted id + appendOnce + card-level duplicate flag) |
| 15-Aug-2026 | ➕ Add Customer queued a card with no triage chips: which card an admin saw depended on which of two doors the requester used, and an approved customer could exist with no network node | §12b (CON-1) |
| 31-Aug-2026 | A whole bale sold from Kano read "1B" on the sale card and "8t" in the sold-history drills — two locked rules (CARD-5, TV-8 reason 1) answering one case differently; the vocabulary (than/bale/bundle/container) had never been written down | §6b, §6c amendment (packaging wins) |
| 31-Aug-2026 | The DML-1 movement ledger cannot state a blind count's gap in yards — StockTakes has no counted_yards and the count never records WHICH bales — so the gap is stated in packaging and never invented; measured at the count, not against today's book | DML-1 (`specs/DML-1_BUILD_SPEC.md`) |
| 01-Sep-2026 | Who approved a request survived only in the JSON blob or AuditLog; a dual approval recorded admin #1 and lost admin #2, an admin-raised dual action recorded neither, `new_customer` recorded nobody anywhere; a naive column would have named the RECEIVER (transfers) or the DISPATCH HAND (supply) as the signing authority | APR-1 (ApprovalQueue col H `Approver`, `approverStamp`) |
| 01-Sep-2026 | The workbook had ~51 tabs; four registered sheets had no live reader and two no writer; `BranchOpsLog` is the office CASH LEDGER despite its name and stays; operational state also hides as columns inside business sheets | SHT-1 (`docs/SHEET_STORAGE_SPLIT.md`) |
| 02-Sep-2026 | Every return approved since returns moved behind approval credited the customer ₦0: the executors emitted the ledger event without a rate and `recordReturn` skips a zero amount; the only in-bot "fix" (Record Payment) would corrupt the cash book | RET-3 (`specs/RET-3_RETURN_CREDIT.md`) |
| 02-Sep-2026 | A return could not say WHEN the goods came back, what shape they were in, or show them; and each than needed its own dual-admin request | RET-4 (`specs/RET-3_RETURN_CREDIT.md` Part B) |
| 08-Sep-2026 | Expenses and sale invoices printed money the same way — ₦ inline at dozens of sites; the owner separated the two sides: expenses keep ₦, sale invoices and Inventory-changing outputs show a bare number with the unit set by management through the env | §17 (CUR-1 research pending) |
| 09-Sep-2026 | A customer copy of an invoice may be converted by a rate multiplier; had the factor been applied at read time from a Settings cell, every past invoice would re-price when the cell changed, and a multiplied figure written into the Invoices row would have put the sheet at odds with the ledger and Transactions | §17 amendments (CUR-1 release A, CUR-2 §7 freeze rule: base figures on the row, the factor alone in `Invoices.rate_multiplier`, document = stored base × stored factor) |

| 08-Sep-2026 | The Inventory export showed five SoldDate shapes (105 cells with a word in front of the date, unreadable to every window), one buyer under four spellings, `4-5.` beside `4-5`, 2,853 rows identified only by row position, one duplicate uid, 374 sold rows at zero price — all hand edits nothing reported | §1e (ISC-1: audit module, sentinel C9–C11, guarded one-offs) |
| 16-Sep-2026 | Audit checklist: a reconciled (green) chip shows the figure the auditor entered that day, ADMINS ONLY — `✅ 9006 · 12B + 3t · 20-Aug-26` (rule-6c grammar). An auditor's chips stay blind (WAU-3): a green figure IS today's book figure and the full re-audit sheet re-counts green designs. Owner: "Go ahead with admins only." | AUD-C1 (`src/flows/warehouseAuditFlow.js` `doneChipLabel`) |
| 22-Sep-2026 | Transfers (TRF-20, owner go): ONE load = route + multiset of (design, shade, qty), whoever raised it; an identical OPEN transfer refuses a second Send (admins may "Send anyway", stamped ⧉ duplicateOf); the reference is minted when the confirm card is drawn and a retry can never write a second row; every transfer row reads `18Sep·02 · 🔴 LAG▸KAN · 10B` (date · dot · route · quantity — no design, "the row will get crowded"); a stuck transfer nags its holder hourly and every admin after `TRANSFER_STALE_DAYS`; the legacy single-bale/than tap doors are deleted; ghosts (open pre-dispatch twins of a transfer that went further) are declined by script, never by hand-editing the sheet; a declined transfer names the decliner in Approver column H. PENDING D8: whether disjoint pinned bale numbers make two orders different loads. **Amended 12-Dec-2026 (TRF-25, owner's sign-off, decision 2 b): an EMPLOYEE may send the second order without an admin, marked ⧉, when that order and EVERY open order of those goods each name a customer on the list (an active customer at the moment of Send) and none of them is for the same customer; never against stock for the store, a transfer with no reason on it, or a customer not named yet, waiting for approval or not approved. The mark reads "second order, same goods as <ref>" for every marked order, an admin's "Send anyway" included, and names the oldest open order; a marked order never makes another order a ghost.** | TRF-20 (`specs/TRF-20_ONE_TRANSFER.md`); TRF-25 §7 |
| 23-Sep-2026 | A customer is removed INSIDE the bot, behind two admins, never by editing the sheet: ➖ Remove Customer (CRM hub) → reason → card disclosing outstanding balance (never a gate), supplies on record and network children → second admin approves → status `inactive` + dated note on the Customers row and its Contacts node; no row is ever deleted; ↩️ Restore is the same door. Owner: "make a provision inside the bot to deactivate the customer with two admin approvals." | RMV-1 Phase B (`src/flows/customerRemoveFlow.js`) |
| 24/25-Sep-2026 | Google refused a Sheets write mid-way through a 33-than bundle sale (60 writes/min/user; the executor wrote per item): 27 thans left stock with no Transactions row, no ledger debit, no invoice, and the request stayed pending. A plain re-approve would have refused those 27 and charged the customer for 6. Rule: a sale is ONE Inventory write (whole or refused whole), the client waits under the cap instead of letting Google refuse, and a bundle whose own earlier run flipped some thans without the books is RESTARTED on the next Approve (owner: "revert and restart for complete sale") — those thans are put back (movement kind `restart`, §6d) and the whole request is sold afresh in one pass, booked once; a row another approved (or booked-then-rejected) sale of the same customer/day covers — under any spelling of the customer — is left sold and refused by name, a pending one blocks until decided, rows stranded by a customer change are refused, a request whose sale books already exist is closed without touching stock and only its missing book rows are written, and when the records cannot be read nothing is written | QTA-1 / QTA-2 (`specs/QTA-1_SHEETS_WRITE_QUOTA.md` §8, `src/services/saleRestart.js`) |
| 07-Oct-2026 | The finance seat (Railway `FINANCE_IDS`) is a PAYMENT-ONLY seat: it receives the finance card for every dual-approved payment, pays it (✔ Mark Done / ✖ Decline, PAY-4 four eyes still binding) and sees its 💳 Waiting-for-me-to-pay queue — and nothing else about money. Customer outstanding (typed balance) and ₦ container values are now ADMINS ONLY (FIN-V2; narrows FIN-V1 06-Aug and CV-1 13-Jul). The seat's MENU is its department: a `Finance` department with `allowed_activities = payments` (seed: `scripts/seed-finance-department.js`); a person in more departments keeps their union. Owner: "stop this feature … customer outstanding and the value of the container"; "adding a finance with it set to payments only. If the person has some more allowed activities, let it be like that." | `telegramController` `check_balance` + `canSeeContainerValues`; `test/characterization/checkBalanceGate.test.js` |
| 07-Oct-2026 | The sale approval wizard can step BACK before the sale is sealed: Step 3 carries `⬅ Change rate`, Step 4 `⬅ Change payment mode`, Step 5 `⬅ Change amount`; the earlier answer stays until replaced and Step 2 prints `Entered: 1,500/yd — tap or type to change it.` Only the step a chip was drawn on may go back (a stale card's chip toasts). Owner: "Once I give the rate … it is not giving me a back option to change or correct the price before final submission." | `approvalEvents` `backRow` / `enr:back:*`; `test/unit/events/approvalEvents.wizardBack.test.js` |
| 07-Oct-2026 | A transfer receipt takes TWO people: the recipient reports it (which bales, with the receipt document — one document per delivery, many on one card) and ONE admin, never the reporter, confirms it on the transfer's own card; only the confirmation flips the rows from in_transit to available (TRF-22). A report an admin sends back moves nothing and keeps its number. Never a reversal after the fact: the gate is where a wrong receipt is caught. Valve: Settings `TRANSFER_RECEIPT_REVIEW` (default 1). Owner: "one extra gate after the goods are received … one admin will approve, which will flip the bill details from in transit to received"; "two people: the recipient and the admin." | `specs/TRF-22_RECEIPT_GATE.md`; `transferService.reportReceipt` / `confirmReportedReceipt` |
| 09-Oct-2026 | The Design Wise sales report printed a design several times (ranked per design+shade) and `39 Bales · 195 thans` on every row — the double count §6c bans. Owner: *"show the design with how many are sold written in brackets, first showing the bales (suffix B) + thans (suffix T) from all the stores or warehouses"*, then *"remove shade-wise view"*, *"remove the value"*. Now ONE line per design, every place summed, the bracket in the §6c grammar from the one labeller, then yards; no shade, no money, no cut. | SRP-2 (`salesReportFlow.designReport`) |
| 10-Oct-2026 | The CARD-3 sale card wrapped three bales per line, printed `@Lagos` / `#1` (blue tappable links on a phone), the tally twice, a legend, `👤 set at approval`, the bill twice (📎 line + 📄 button) and the salesperson twice (🧑 line + footer). Owner: *"reframe the layout in a more elegant manner"*, the shade must show its *"colour specified as in the supply details"*, *"no need to mention the label, like cashmira"*, no catalogue chips. CARD-6: tally once on the first line; one bale per line (number · yards · store); shade heading `1 - Dark Brown` from the catalogue, `Shade 3` when unnamed, never a guess; no category, no legend, no `@`/`#`, no 📎 line, no customer line until there is one, `🧑` only when not the requester. | CARD-6 (`approvalCards.buildSaleCard`) |
| 17-Oct-2026 | The supply request asked for a container, then a category, then the store — four screens before a design, the seller restating what the stock already knows (owner: *"Is there any chance of minimising the drill-down steps?"*; *"I don't want to display anything on typing"*). Rule: a picking flow opens on the STORE with everything in; container and category are FILTERS on the design screen (chips shown only where there is a choice, `All` first, the pick named in the header), never steps. Under All the catalogue album is captioned with every container it spans, keeping CAT-C1's promise. A request raised under All carries no container; one raised under a filter stays pinned to it. | SRF-5 (`specs/SRF-5_FEWER_STEPS.md`) |
| 18-Oct-2026 | A 25-bale sale card sorted its lines by number while the bill listed them in its own order, and named the five doubtful bales only in a footnote (owner: *"rearrange the bale number exactly in that sequence which you see in the PDF … mark only those … with a small red dot"*, then *"a green tick for rows that match … greater than 75% … no symbol"*, no dot on a loose than, and a re-check door *"each admin can tap only once"* with the result shown to all admins). Rule: a bill-checked sale card follows the BILL's row order within each design/shade group, marks a confirmed bale `✅` and a differing or missing one `🔴` at the end of its line, marks nothing it never checked, and drops every mark above `BILL_MARKS_OFF_ABOVE_PCT` (default 75) saying so on the check line. Re-check: one tap per admin per request, one vision read per tap (a tap within a minute of another's is served that result), the result to every admin, a failed re-read keeps the earlier verdict. | VRF-5 (`specs/VRF-5_BILL_ORDER_AND_MARKS.md`) |
| 19-Oct-2026 | Every customer picker listed every customer of every store (owner: *"Kafaya takes the supply from Lagos and Idumota, so she must not be shown to the Kano office, and vice versa"*; *"don't go through a real-time check inquiry all the time"*; *"let the granularity of storing it be store first"*; *"declared customer who has never bought will always show in last to pick, with some different identification"*). Rule: a customer's stores live on the Customers sheet — column N `stores` (CSV of the stores they buy from, stamped at the first approved sale from each store) and column O `first_sale_at` (stamped once). A store's picker offers the customers whose cell names the store (a blank cell = offered everywhere until placed), buyers first and the never-bought LAST marked `🆕`; every scoped picker keeps a `🌐 All customers` door and typed search, so an out-of-place sale is one tap away, never blocked. Store granularity now; city grouping through Locations later. Same ruling: every sale card line carries an aligned serial number (CARD-7). | CUS-3 (`specs/CUS-3_CUSTOMER_STORES.md`, `src/services/customerScope.js`) |
| 20-Oct-2026 | A return had to be raised one bale at a time, by taps, and the typed line queued sight-unseen with no date, condition or photo (owner: *"I need the script for returning it … separated by commas … it will add it all together whichever bale is selected … then it goes to admin"*; *"No need to write customer name — it will show up when the employee selects the bale number and than from it, as like in sell. Don't make it bound to return from single customer only."*). Rule: `Return 771, 779, 6189/5` opens ONE review card in the sell line's grammar; a bare bale loads every than of it still sold, whoever bought them; every than carries the buyer the SALE RECORD names — the customer is never typed and never a boundary, and one line may return several customers' goods; one date, condition and photo per line; one dual-admin request (`return_bundle`); on approval each than goes back to the store it was sold from and each buyer is credited separately at the rate they were charged. A whole-bale line means the whole bale (every sold than ticked, nothing on the shelf); otherwise per than. The old typed line opens the same card; the tile stays. | RET-5 (`specs/RET-5_TYPED_MULTI_RETURN.md`, `src/flows/returnBundleFlow.js`) |
| 23-Oct-2026 | A supply request's assignee was chosen by the admin AFTER approval, so the admin card could name nobody and no stage (owner, on R-0735: *"to whom it is assigned is not visible from this place … he needs to select the exact person to whom he has to assign the task, and this is also visible only to the admin groups"*). Rule: the requester names who will supply at raise time (`🚚 Who will supply it?`, the store's dispatch people — active, in Dispatch / Warehouse / Logistics, attached to the store; `🛂 Let admin choose` only when nobody qualifies); the choice is shown to ADMINS only (inbox, DM, reminder) with a waiting line naming the stage and holder; ✅ Approve assigns that person without a picker; an admin may override before approving (`✎ Assign someone else`); the Dispatch-review card never shows the name. | SRF-6 (`specs/SRF-6_WHO_WILL_SUPPLY.md`, `src/services/supplyAssign.js`) |
| 26-Oct-2026 | Every attendance mark is BROADCAST the moment it saves — `🕘 Attendance · Abdul marked Present` / `📍 Kano office · 08:42 · 26-Oct-2026` / the verification facts — to the whole Railway `ADMIN_IDS` pool through the 🔔 Notifications feed (default ON, per-admin switchable). Owner: "all the marks from the employees will go to all the admins in the admin pool … Later, I will make a separate holder for this required responsibility" — that holder is Settings `ATTENDANCE_NOTIFY_IDS` (CSV of ids; set = only those people, the pool is silent; blank = the pool). A repeat tap or an unconfirmed save sends nothing (ATT-V2 covers failures). Same day, ATT-N2: a mark with a photo ends the card with `📷 Show photo` — the selfie lands under the card as a peek with `🗑 Hide` (ATT-E1 posture), for the pool or the named holder; no position chip (03-Aug: distance only). | ATT-N1/N2 (`src/services/attendanceNotify.js`; `specs/ATT-N1_ATTENDANCE_NOTIFY.md`) |
| 28-Oct-2026 | The missing are CHASED, not just nudged: from 📊 Today an admin picks who (everyone missing · a department · picked people) and how often (once · every 30 · every 60 min, until the 🕒 Cutoff); each person holds ONE live card — `⏰ Attendance not marked · 2nd reminder` / the day and the deadline / `Unmarked days count against your transport allowance and your salary payment.` / `📍 Mark now` — the previous card deleted when the next is sent, rewritten to `✅ Marked at …` the moment they mark; nobody marked is ever chased; a redeploy ends a manual chase. The audience is the 09:00 nudge's (departments + the Required list). Automatic mode (`ATTENDANCE_CHASE_AUTO`) exists and is OFF at launch (owner). 📍 Mark now takes the card down and opens the mark flow; a single configured location skips the location step there (one-option navigation, §2) — the tile keeps its status-first screen. Owner: "the admin can give a constant alert … to the departments or employee group … a button to mark it now"; "Keep as you shown in example"; "Also per person pick"; "All other go as per recommendation". | ATT-R1 (`src/services/attendanceChase.js`; `specs/ATT-R1_ATTENDANCE_CHASE.md`) |
| 29-Oct-2026 | The audit delta card reckons in THANS: a sealed bale is its OWN than count on the book (never a flat figure, never a fraction of a bale); a bale figure stands alone only when both sides are sealed bales; an opened bale is explained (`3 bales opened (6+5+5 = 16t) · 15t found`), an ambiguous one is a range, a sealed bale gone with nothing found loose is `missing`; one chip cycles thans → bales (each design in the form its record has) → both; "bundles" is not a unit (§6b) — `t`. Owner: "than is a lower unit, which will give us a guarantee in a reconciliation. In bales, it may cause confusion unless the store has supplied only in bales"; "Lock in the layout". | AUD-D1 (`src/services/auditDeltaViews.js`; `specs/AUD-D1_AUDIT_DELTA_VIEWS.md`) |
| 30-Oct-2026 | Customers by REGION (§19): 👤 Customer Details opens on region chips (Lagos = Lagos + IDUMOTA, Kano = Kano office — from the Locations register; largest first), then a list paged eight a page with ◀ Back / Next ▶ (no See all); `🆕 Prospects`, `❔ Not placed yet` (until it empties), `🌐 All customers` for admins; an employee lands straight in their own region and can see no other; a prospect is tagged with the adding employee's store (provisional) at ➕ Add Contact and re-placed from the card; the supply request's `🌐 All customers` is the region for employees. Owner: "Go." | CRM-R1 (`src/services/customerRegion.js`; `specs/CRM-R1_CUSTOMER_REGIONS.md`) |
| 31-Oct-2026 | Abdul's typed transfer line bounced four times as "Need more info" — the intent parser's OFFLINE fallback, OpenAI had stopped answering, the failure swallowed with no log; the typed transfer line was the one typed door still riding the provider (TRF-23 read it locally the same day). Owner, 01-Nov: no sheet read or write through the AI model at all — script lines or the chips card | §20 (TXT-1: `src/utils/typedRouter.js`; `specs/TXT-1_NO_AI_TEXT.md`) |
| 04-Nov-2026 | The bill check on a sale card no longer needs a paid vision API: `OCR_PROVIDER=local` (or `auto`, which tries it first) reads the bill in-process — a PDF's text layer exactly, a photo-per-page PDF or a photo through Tesseract. Printed numbers read well; HANDWRITING reads poorly and is reported as unreadable or marked off, never guessed (the 75% marks-off rule stands). The card says which reader marked it (`🔬 Bill check (local):`). No sheet, no knob — two Railway variables, no deploy. Owner: "Since I am not integrating the OpenAI API for now … what other different permanent solution"; "Final go". | VRF-6 (`src/services/vision/local.js`; `specs/VRF-6_LOCAL_BILL_READER.md`) |
| 10-Nov-2026 | Two identical ₦70,000 salary requests from one employee reached the admins a second apart: the payment door's Submit stayed tappable while the sheet was written, and the duplicate warning could not see payments (each carries its own payment id). Owner: one foundation under every approval, the same payment not raised twice, salary by month, a daily reminder instead of a re-raise, the requester told at every signature | §21 (APG-1 + PAY-5: `src/services/approvalGate.js`, `approvalRegistry.js`, `approvalProgress.js`; `specs/APG-1_APPROVAL_GATE.md`) |
| 15-Nov-2026 | The Payment Received confirm card and the PRC-1 / EXP-1 notes said ONE admin approves while the gate (`risk/evaluate.js`) has always asked for two — the card promised less than the bot did. Owner asked "one or two?" and ruled *"Two"*: a customer's payment received and an office-expense batch each take two admin approvals (an admin's own entry: one other admin). The code was right; the words were corrected | §APG (`specs/PRC-1_PAYMENT_RECEIVED_AND_REVERT.md` Approval) |
| 16-Nov-2026 | A customer's payment received went to every admin at once and needed its amount at entry, while the employee often knows WHO should check it and sometimes not HOW MUCH was paid. Owner: *"the employee will select the admin from the admin list to send for approval"*, *"if the amount is known … I will attach the amount also"*, then *"Go with the recommendation"*: the named admin is asked first, two approvals stay, never stuck on one person, a blank amount is typed at the first approval and checked by the second | §21 (PRC-2: `src/services/askedApprover.js`, `src/flows/paymentReceivedFlow.js`; `specs/PRC-2_ASK_AN_ADMIN.md`) |
| 04-Nov-2026 | On a sale card a bale the seller loaded WHOLE (a bare typed number, 📦 Take whole bale) and still whole at submit is ONE line and one B (`481 · 150 yd`, `10B · 1,500 yd`), whichever door raised it; a than dropped from it un-wholes the bale (its thans print one per line, `9B + 4t`); a bale typed as `6189/5` stays a than line; a flagged than keeps its bale than by than. The request still carries every than; nothing in execution changes. Owner, on Abdul's 50-line card: "It is not the same way it was coming before"; layout shown; "Go". | SELL-T3e (`approvalCards.foldWholeBales`; `specs/SELL-T3_TYPED_THAN_LIST.md`) |
| 19-Nov-2026 | A marketer who met a new buyer had no way to record them (one tile, typed words ignored), a salesperson had an eight-question form, and the business card stayed in a pocket. Owner: "go ahead with the prospect door as per your own recommendation" | §12b amendment (PRS-1) |
| 19-Nov-2026 | The offsite backup shipped with `📤 Send me a backup now`: one admin, one tap, the whole workbook and the database records in that chat, nobody else told; and its recipient list was a Settings cell any workbook editor could point at any chat. Owner the same day: "This backup job should never be happening alone to a single admin … make it available only through two admins" | §22 (BKP-3) |
| 19-Nov-2026 | The first nightly backup (02:20) put the whole workbook and the database records in every admin's chat: the job was ON by default and its default recipients were every admin. Owner: "I did not ask you to send the backup of the sheet like this so easily … Can you delete it all? … disable this function entirely for any other admin and give it a switch inside the sheet itself" | §22 tightened (BKP-4) |
| 20-Nov-2026 | Abdul typed a return three ways (`Return 631/1+2+3+4+5,614/1 to Idumota`, then with `package`, then with `from soldier madam`) and got the generic chips card each time. A first fix that read the words around the numbers was taken out the same day: every wording a person can add is a new way for a count, a phone number or a date to be read as a bale. Owner: *"I want to close all other door of this script … a single window should be there for all this process so that they should not go and make any mistake for my employees."* **A return is typed ONE way: `Return` and numbers only — `Return 631/1+2+3, 614`.** No customer name, no store, no other word; the buyer and the store come from the sale record (R3). Every other message that opens with Return gets that one line back — no numbers are read out of words, no AI, no chips card — and the same rule holds on the open return card. What the one line cannot place is reported, never dropped | RET-7 (`specs/RET-5_TYPED_MULTI_RETURN.md` §RET-7) |
| 20-Nov-2026 | A return whose sold rows carried no rate was approved with NO credit to the buyer; the only remedy was posting it by hand. Owner: *"Go with all your recommendations"* — the admin who approves enters the missing rate, and the credit posts with the return. An entered rate never replaces a rate on the sale record; no credit only as an admin's deliberate choice (`⏭ No credit for these`), never by default | RET-8 (`specs/RET-8_RETURN_RATE_AND_CARD.md`; `src/services/returnRate.js`, `src/flows/returnRateStep.js`; §6d RET-3 bullet) |
| 23-Nov-2026 | The supply request's store screen read `🏭 Kano office · 273t` beside `🏭 IDUMOTA · 201B + 4t`: a than-selling store's stock printed every than as t, sealed bales included. Owner: *"Make sure the bales which are open will always show in Thans plus the bales which are closed … will be treated as bales with suffix B … for Kano office, showing both in B and T."* A store's AVAILABLE stock counts a closed bale (every than of it available there) as B and an opened bale's thans as t, in every store; the supply request store chips + Total, Check Stock and the Stock-by-shade ✅ Available section obey it; what a customer took is unchanged | §6c amendment (TV-9, `unitDisplayService.countQty` `holding: true`) |
| 27-Nov-2026 | An admin who added a customer was sent the approval card and refused on it (`You cannot approve your own request — a second admin must review it`); an employee's customer took one admin. Owner: *"I want to make a toggle for admin to add customer through one admin approval or 2 admin. I need it on urgent basis and make it default to 1 admin for now."* Settings `ADD_CUSTOMER_APPROVALS`: 1 = one admin is enough (an admin approves their own customer entry); 2 = two admins (employee: two different admins; admin: one other; Quick Add closed) | §12b amendment (ACA-1, `services/customerApprovals.js`) |
| 02-Dec-2026 | The December container (595 bales, 200 of them design 44200) would have been refused: the Strict Add Stock door stopped a whole file for a DESIGN that was already in the chosen warehouse, a rule older than container labels. Asked whether to stop a file only for a bale number still live there, the owner ruled on the key itself: *"I want only the bale number as primary key to address the bale and it's items inside. There shouldn't be any new bale number in the sheet with duplicates."* A number already on any row of the sheet stops the file (upload and approval); a design never does. Found on the way: the approval dropped colliding bales without a word, and a "Re-upload" button moved a strict upload into the lenient door | §1 amendment (PL-3: `stockImportService`, `addStockFlow`, `inventoryService` `uniqueBaleNumbers`; `specs/PL-1_PACKING_LIST_UPLOAD.md`) |
| 23-Nov-2026 | The main menu's 🛒 Sales & Marketing opened a screen of three groups (Orders · Marketers · Designs, 20 tiles) and the Supply Request sat two taps further in (📝 Orders → 🏭 Supply Request). Owner: *"I want to change the navigation if the user taps on sales and marketing, goes to the second image … distribute among other tiles in any other second most relevant place"*; on the chart: *"Go with all your recommendations"* | §15 amendment (NAV-3) |
| 03-Dec-2026 | ✏️ Edit Bale could correct a bale's design, shade, indent and yards but not its NUMBER, and §1 said the number is never modified — a bale recorded under a wrong number could only be put right by hand in the sheet. Owner: *"Can you make a rule where an admin can change the bale number, making sure that the … final bale number which they are going to change shall not exist in the existing sheet?"*; on a proposal that held back bales with sold thans: *"The final conviction of editing the bale would be under one condition and rule: that is, the final bale number should not be present in the existing sheet. Everything else goes fine. Shorten the steps."* One rule (the new number is on no row of the sheet, the PL-3 test), sold bales included, every row of the bale in one write, the label photo and the second admin kept, the path cut to: type `6061 to 6016`, send the photo, Send. Two temporary holds kept on the agent's judgement (a bale on the road; a waiting request that names the bale), each worded as what to finish first. The history is not rewritten: one `renumber` row links old to new and every reader follows it | §1 + §1d amendments, §6d `renumber` (EDB-2: `baleEditService`, `editBaleFlow`, `baleRenumber`; `specs/EDB-2_BALE_NUMBER_CORRECTION.md`) |
| 03-Dec-2026 | A second container (invoice SA/2026/594, 730 bales, 27 designs) came with a packing list unlike December's: each bale holds several colours, one than per colour, the lengths are headed MTR and the invoice bills them as metres. The owner ruled before the file was prepared: *"It is actually in yards rather than in metres. Keep the numerical values same changing the unit in yards"*; the colours: *"Leave the shade blank"*; of the 58 bales the supplier marks WHITE SOLID, *"Only 90266-H is white"* (shade `WHITE`); the eleven lengths typed as a sum stay as the cells show; the container label is `Dec26B`. That label was first recommended without his ruling of 14-Aug (a second container in one month gets an exact date) in view; shown that ruling, he kept it: *"Keep Dec26B"*. The colour of each than is not recorded (the upload door takes one shade per bale). A rehearsal of the upload found older weak spots this container meets (tap transfer of a blank shade, lists cut short, typed rates at approval); the owner: *"I will go for fix later"* | §1e amended (the label of a second container in one month); `specs/PL-1_PACKING_LIST_UPLOAD.md` (the container of invoice SA/2026/594) |
| 04-Dec-2026 | Many designs with stock had no catalogue photo, and the only mention of it was one message on the day a container landed. Owner: *"I want to build a feature where a reminder needs to be sent with the design number that doesn't have the image associated, for the admin. The admin will allocate this work to the member of Telegram employed under it, like Abdul or Yarima, and they will get a reminder as set (daily, 6 hours or any other) by the admin."* On the proposal: *"go"*. A design has no image when it has no approved catalogue photo at all (any container), and only designs with stock on the shelf count; the admins get one card a day at 09:00 and only when something is missing; an admin gives designs to an employee with an interval (once · 6 h · 12 h · daily · 2 days); the employee gets one live card with a chip per design that opens the existing upload door on it; reminders go out 08:00–18:00 Lagos, Monday to Saturday; a design leaves the list the moment its photo is approved, and the work closes itself. The photo's own approval is unchanged (rule 3: the picture counts only once an admin has approved it; today one admin, never the uploader). The assignments are operational state and live in Postgres (rule 10) | PWK-1 (`services/photoWork.js`, `photoWorkReminder.js`, `flows/photoWorkFlow.js`; `specs/PWK-1_PHOTO_WORK.md`) |
| 04-Dec-2026 | Asked whether each than of the SA/2026/594 container should get its colour later, the owner ruled on bales of mixed colours: *"the packaging of some of the bales has all or some colours/shade mixed together in a bale … there can be 5 different colour/shade in each. In that case, I don't need to update the colour/shade or find out the bale with the colour or shade. But I need to upload the image of that catalogue, which exists inside that design."* The shade of such a bale stays as the packing list gives it (empty); no colour is recorded per than and none is looked up; the catalogue picture of the design carries the colours. *"The same goes for the operation in transfer by tap when there is no explicit shade mentioned"*: read by the agent as "a transfer must work for a bale with no shade" and put back to him with the list of improvements, before anything is built | `specs/PL-1_PACKING_LIST_UPLOAD.md` (the container of invoice SA/2026/594) |
| 04-Dec-2026 | 695 of the 730 bales of that container have an empty shade cell, and the doors spelled the empty cell five ways (`DEFAULT`, `(NO-SHADE)`, `-`, `—`, the cell itself). Proved offline: the Transfer Stock tile opened such a design and then said "no longer available"; a transfer raised from the supply cart was written, everyone was told, and the dispatcher's picker showed 0 in stock; Sell Bundles' Remove all removed nothing; two price lookups lost the group's price. Owner on the improvements proposed: *"Go with the recommendation of others"*. One helper now holds the comparison and the word | §1f (MIX-1: `src/utils/shadeWords.js`; `specs/MIX-1_NO_SHADE_BALES.md`) |
| 04-Dec-2026 | The same rehearsal found pickers that stop at a fixed number and say nothing (Transfer Stock 30 designs, Sell Bale 24 designs and 12 bales, Sell Bundles 12 designs and 20 bales, Update Price 45, the photo picker 24), and two messages that named the first 12 or 20 designs of a container. With 27 designs in one container a design past the cut could not be reached by tapping. One paging grammar, the one accepted on Customer Details (CRM-R1): `◀ Back` / `Next ▶` under the chips, `page 2 of 3` as the last line, a page the size of the old cut so a list that fitted is unchanged; the two messages name every design that fits the message | PGN-1 (`src/utils/listPager.js`, `src/utils/textBudget.js`; `specs/PGN-1_NO_LIST_IS_CUT.md`) |
| 04-Dec-2026 | A container of 730 bales sat between Submit and the second admin's Approve on 03-Dec while four deploys replaced the bot's disk, the one place its rows waited. The rows now wait in the database as well, and the Approve reads whichever copy matches the request's fingerprint | STG-1 (`src/services/stagedRows.js`; `specs/STG-1_STAGED_CONTAINER_SURVIVES_RESTART.md`) |
| 04-Dec-2026 | Sample catalogues could be entered only one at a time: an admin's direct tool with no approval, or one supply / loan / return request per catalogue. An employee had no way to say "this is what we hold" or "this customer already holds one". Owner: *"There will be entries made for this through one admin approval, entered by one of the employees in the company as a sheet or in the typing."* A line with no customer is a count that replaces the recorded number; a customer line names a customer on the list; one admin approves a card that shows every line | §23 (CAT-E1, `specs/CAT-E1_CATALOGUE_ENTRY.md`) |
| 04-Dec-2026 | Found while building that door, proved offline: 🗂 Manage Catalog Stock → ➕ Add Catalog Stock told the admin "Added: 5" and wrote a row with no size and zero quantity for every design + size + place that had no row yet (the tool and the sheet writer spelled the fields differently). The quantities typed there were never saved | FIX-CATSTOCK (`catalogStockRepository.toRow`; `scripts/list-unsaved-catalog-stock.js` lists the rows) |
| 04-Dec-2026 | The independent review of that door (five reviewers, each finding attacked by a second one) proved three faults offline. (1) The door's own approval wrote in three steps and, after a failure, could count a customer's copy as saved when another catalogue request had moved the same row in between. (2) ↩️ Return Catalog, returned to another place than the catalogue was given from, moved no number at all or wrote a count below zero; a sheet that failed to read half-way closed the request part-done. (3) The admin's Add wrote a second row for the same design, size and place when the stock sheet could not be read. An approval and a return are now each ONE all-or-nothing write, and an unreadable sheet stops every catalogue writer. A second round on those corrections found the return matching its stock row by letter case alone while the entry door matched by the fuller reading (a catalogue entered against a hand-typed row `Store  One` came back as a second row), and a tap at the door that could send lines the tapped card did not show: one reading of a row for every catalogue writer, and one thing at a time at the door | §23 (CAT-E1 §11; FIX-CATRETURN: `src/services/catalogueReturn.js`, `specs/FIX-CATRETURN_CATALOGUE_RETURN.md`; `src/utils/catalogueKey.js`) |
| 04-Dec-2026 | A third round, on the corrections of the second, found what the one reading had brought with it: two stock rows that differ only in spacing (`Store One`, `Store  One`) were now ONE key, and every writer took the first of them. 🗂 Manage Catalog Stock listed both rows and changed the first whichever was tapped (proved offline). No writer chooses between two rows of one key any more: each names the rows and writes nothing | §23 (CAT-E1 §5, §11; `utils/catalogueKey.rowsOf`, `catalogStockRepository.findAllFresh`) |
| 05-Dec-2026 | The audit delta card for IDUMOTA arrived in thans (the 29-Oct layout): a store that holds sealed bales read `9060 · 📉 4–5t short` with about a hundred bale sizes listed one by one, and a card that long could be refused by Telegram and reach nobody (the failure was only logged). Owner: Lagos stores are counted in bales unless a design is opened and holds loose thans; *"Make a thumb rule which will only get toggled for any store by two admin approvals"*; on the layout: *"Go with all your recommendations"*. This amends the 29-Oct row in three points: the card arrives in the store's unit (Lagos bales, Kano thans; the three views and the chip stay), the Store line names bales first with a net per unit, a zero part is not printed and sizes are folded. A first draft that rode the 📐 Display Units switch was dropped before it was shown: that switch changes every sold, supplied and returned figure of a store | §26 (AUD-D2: `src/services/auditUnit.js`; `specs/AUD-D2_AUDIT_REPORT_UNIT.md`) |
| 09-Dec-2026 | An admin could not read attendance by dates or by person: 🗓 Attendance Report had three fixed periods for everyone and no single person, and its totals counted only the Required Users list while the reminder, the chase and the digest addressed every department member — with the list empty, the per-person totals were empty. Owner: *"if we want to check the attendance of a person from the starting to the ending date"*; *"Go with all your recommendations"*. Now: `📅 7d` · `Week` · `Month` · `Last month` · `📆 Pick dates` (the Sales Report's two taps) and `👤 One person` (totals and one line per working day); everyone asked to mark is counted; a mark after the deadline is counted and shown; a working day with no mark reads `Not marked`. | §24 (ATT-RPT-2, `specs/ATT-RPT-2_ATTENDANCE_BY_DATES_AND_PERSON.md`) |
| 11-Dec-2026 | Seven catalogue pictures of four December designs sat in a Drive folder; the only ways in were a person sending each photo in the chat and typing every shade, or a one-off script run by hand with a hand-written shade list that skipped the stamp and wrote the approval queue directly. The picture reader ran on an OpenAI key that had stopped answering. | Rule 25 (DRV-1): 📥 Photos from Drive fetches the folder, proposes design, container and shades, the first admin corrects and sends, the second admin approves through the existing request; the one shade reader asks Claude first. No new approval type, no sheet column, the existing upload door untouched. An independent review (four readers, each finding attacked by a second) found four serious faults, all in rare failure cases (two admins sending one picture at the same moment; a queue write that landed and then reported an error; a design change whose new card Telegram refused; a slow read coming back over another flow), each closed with a test. |
| 12-Dec-2026 | A transfer request carried no reason, no customer and no date, and the 🚚 Transfer Stock tile took one design and shade per request (quantity chips 1 / 2 / 5 / 10 / All). Owner: "a transfer request needs to be raised … citing the reason, like the customer is demanding the goods … mentioning the customer who is already in the company's system (if not than added), with the expected supply date"; on the layout by role: "Go ahead with your recommendation". | §8, §12b, §19 amendments and the 22-Sep row (TRF-25) |
| 12-Dec-2026 | The admins' "receive mismatch" warning (a receipt flipped fewer rows than the dispatch logged: the Inventory sheet was changed outside the transfer pipeline) named its audit event with a bare underscore inside a Markdown message. Telegram refuses such a message, the send was best-effort, and no admin was ever warned although the receiver's card said "admins notified". Found while building TRF-25. | A message is tested by reading it the way Telegram does: `test/helpers/telegramMarkdown.js` (`strict(bot)`); a name inside bold or italic is printed raw, or plain and escaped (FIX-TRFWARN, TRF-25) |
| 12-Dec-2026 | Found while building TRF-25, on a bot that refuses what Telegram refuses and keeps every refusal: several transfer messages of a large load were longer than one Telegram message, their sends were best-effort, and so they reached nobody without a word — the admins' dispatch approval card (nobody could approve the dispatch), the card with ✅ Confirm receipt of a large receipt (the receipt could not be confirmed from it), the receiver's card after a confirmed or cancelled receipt, the forwarded receipt photo. | A message that lists bale numbers is built as ONE message, measured on what Telegram shows: every number while it fits, else the most per list that fit, never a dropped line, and words in front of a card are counted with it (`transferFlow.fitBalesAt`); `test/characterization/transferLargeLoad.test.js` runs transfers of up to 840 bales through every step and turn (TRF-25 §17) |
| 15-Dec-2026 | Bales 759 and 756 at Kano office: what the sheet listed under each number was really inside the other bale. ✏️ Edit Bale refused 756 as the new number of 759 (`756 is already in the sheet … A bale number is used once.`), and three corrections through a spare number would have filed each bale's history under the other number. Owner: *"I need to switch the two bales with their bale number since the content inside the bale for them is incorrect … Since this is a sensitive operation, make sure everything goes correctly"*; then *"You can swap the bail number instead only … No need to put the switch. Make it only possible when I am trying to change the bail from its previous one"*; then, signing off, *"Remove the first line since the sheet and everything is the internal activity, not the frontend for the workers … All other looks good. Go ahead with the deployment."* | §1 (15-Dec amendment), §1d, §6d `switch` (EDB-3); the direction on views above |
| 15-Dec-2026 | Found while proposing the switch, reproduced offline: an admin's own transfer dispatch changed stock first and wrote its bale numbers on its request only afterwards, and found its rows by row id alone. A number exchanged between two bales in that moment would have put the wrong number on the road, and nothing that reads the waiting requests could see the dispatch coming. The dispatch now records its picked numbers on its row before it moves anything, and a move by row id refuses a row whose number is no longer the number picked. | §1 (15-Dec amendment: "whatever changes stock names its bales first"), §8 |
| 15-Dec-2026 | Found the same day, reproduced offline: a label picture sent as a File in ✏️ Edit Bale reached no admin (only a photo was passed on), and a bale edit's picture was never shown again in 🛂 Approvals or in the hourly reminder. Both kinds now reach every other admin before the card, the inbox carries a chip that opens the picture, and the reminder sends it again. | §3 (the image is the evidence the second admin signs against) (FIX-EDBPHOTO) |
| 19-Dec-2026 | Between 09:26 and 09:32 one admin went through three groups of the 🛂 Approvals list and approved at least 21 requests; fourteen had waited 99 to 222 days (old catalogue photos, two warehouses, two people added, one switched off) and each ran against the records of that day. A waiting request never expired and nothing asked before an old one was approved. The approver had no row on the Users sheet, and every card and record showed a bare number: the executor looked the name up without a bot and the miss was cached, so Telegram was never asked. 86 usage-log events were lost the same morning because the age of an old request, in milliseconds, did not fit an integer column and Postgres refused the whole batch. | §27 (APR-OLD, APR-NAME, ADM-1, FIX-USAGEDUR) |
| 19-Dec-2026 | Found while building §27, read from the code: an Approve on a request that could not be READ (both reads of the queue failed) went on with no row, so every guard that starts with "is there a row" was skipped (decided already, your own request, super-admin only, the second admin of a two-admin request) and the executor read the queue by itself: when its own read then succeeded, the request was carried out on that one tap. | §27: a request that cannot be read approves nothing |
| 19-Dec-2026 | Found by the independent review of §27's admins list, read from the code and reproduced in a test: `⧉ Reject as duplicate` accepted anyone the bot calls an admin (the Users-sheet role included), wrote `Duplicate of R-XXXX …` on the request, and then handed the tap to the ordinary reject, which takes only an id of `ADMIN_IDS`. A person with the sheet role alone was refused AFTER the reason was written: the request stayed open carrying a reject reason nobody had decided. Older than §27 (10-Nov-2026). | FIX-DUPNOTE: the chip asks the reject's own question before it writes |
| 19-Dec-2026 | A transfer for a customer had to carry a design's complete bales AND the thans left in its opened bales, repacked together (owner, 16-Dec, with the Supply Request picker reading `2B + 6t` beside a transfer card reading `Shade 3 ×3`). An opened bale counted as one bale on every transfer door, the warehouse person saw bare numbers and could neither see nor choose the thans, ticking an opened bale sent every than it held, and every card counted in bales. Owner's rulings of 19-Dec: the repacked thans are no longer in their bale number and the total of thans is the truth; a complete bale is never opened for a transfer; bales, loose thans or both, at the order and at the load; the order is a guide and every difference is said in words; one tap may take all the loose thans of a line; a view switch on the admin's card; the destination store's selling screens are a second step. | §8 (TRF-26), §2, §4, §6c, §1 |
| 20-Dec-2026 | Bales 6147 and 6148 at Kano office (9043-B, shade 9): staff opened the bale labelled 6148 and sold four thans from it between February and August, and each sale was entered on 6147. On 16-Dec the sealed bale labelled 6147 was loaded for Lagos; the transfer moved the one than the sheet still had on the shelf under 6147, so the bale card read Kano office with four sold thans and one in Lagos. ✏️ Edit Bale refused `6147 to 6148` twice over: the number is in the sheet, and a switch takes only two bales nothing was sold from. Owner: *"I want to change the bail number 6147 to the bail number 6148 since the bail which was selected to sell was incorrect"*; *"make a one-step door for 'sale entered on the wrong bail,' through which I can replace the bail number exactly. Everything else takes place by itself (internally) with proper logging … the bill, which will be changed to the final bill number, must be available"*; on the rule in short and the layout, *"Go ahead with the build and deploy"*. | §1 (20-Dec amendment), §1d, §2, §6c, §6d `salemove` (EDB-4) |
| 20-Dec-2026 | Found while building EDB-4, reproduced in a test: the admin's typed `/revert_packages` un-sells a bale's sold rows with no request behind it and never asked the freeze. For a bale switch that could not matter (a bale in a switch has no sold row); a bale in a waiting sale correction has, so the command could un-sell the very sales the correction was sent for (the correction's approval then refused: nothing wrong was written, but the request had to be raised again). | §1 (20-Dec amendment): an un-sell with no approved request behind it asks the freeze in the stock engine first (`stockEngine.assertNotHeld`) |
| 20-Dec-2026 | Found by the scenario tests of EDB-4, reproduced on the real stock code: a dispatcher's picker left open while a bale switch or a sale correction was approved kept its lists as first read. A tap on the formerly held chip ticked it "like any other" (EDB-3), although the approval had changed what that number is (a complete bale now opened, or another shade); the dispatch then refused the load (`No stock left for any line — decline the transfer instead`). Nothing moved, but the advice was wrong: the transfer was good. | §1 (20-Dec amendment): a picker whose held bale is free again is read again from the stock; the tap ticks nothing |
| 20-Dec-2026 | Found by the review of EDB-4, read from the code (older than it, the same for a bale switch): an approved store rename moved every row of the store to the new name while a switch or a correction waited there. The hold is read by store, so both bales were free under the new name, and the waiting request could afterwards only be refused as "not as it was sent". | §1 (20-Dec amendment): a store rename waits for a switch or a correction that names the store |
| 20-Dec-2026 | Found by the scenario tests of EDB-4, older than it (RET-5, live since 20-Oct-2026): 🩺 Data Health C2 reports a `return` in the bale history that no approved return stands behind, and it did not know `return_bundle`, the request every typed return raises. Each approved typed return was therefore reported, by bale, every night once it was older than the recency window, although two admins had approved it. No stock, money or request is touched by Data Health. | FIX-C2RETURN: C2 notes every bale an approved typed return names, on the day it was approved and on the day the goods came back (the return card's own day, which may lie well before the approval) |
| 20-Dec-2026 | Found by the scenario tests of EDB-4: 🩺 Data Health C4 (one Current row per bale) read old sale rows through the sale side of the history reader. After a sale correction of bales whose old history rows carry no container (their Current flags are left up on purpose) it reported `NO Current row` for one bale and `2 Current rows` for the other, every night. | §6d (`salemove`): the Current flag belongs to the label; C4 reads each row under the number it was written for |
| 20-Dec-2026 | Found by the independent review of EDB-4's own corrections, reproduced by a second reader, before anything was live: the approval of a sale correction whose numbers were ALREADY exchanged by hand in the sheet skipped the re-check of both bales and the rule, and recorded the history rows, the audit line and the two-admin mark. Seven other hand edits made at the same time (a paired than sold or moved since, another store, a design changed, the two bales swapped whole) and an open transfer were each approved. No stock cell is written on that path; the record would have been wrong. | §1 (20-Dec amendment): by hand, the same checks run on a copy of the stock with only the pair numbers put back; such a request cannot be rejected while the numbers stay exchanged |
| 20-Dec-2026 | Found by the same review, older than EDB-4 (the legacy dispatcher's picker): a chip tap that arrives late, with the review screen already on display, ticked a bale by its POSITION in the list and, at the line's quantity, swapped the oldest tick out; the picker was redrawn while the step stayed "review". Reachable only as a race (a tap in flight, or a second device). After a bale switch or a sale correction the same position can be another bale. | §1 (20-Dec amendment): a chip ticks only on the screen it was drawn for, and carries the picker's revision once the picker was read again |
| 20-Dec-2026 | Two warehouses, `Cashmere` and `Chinos`, had been added by mistake on 19-Dec (two old Add Warehouse requests approved in one pass), and no screen could take a warehouse away; the only way out was to edit the Settings list by hand, which hides the name from the store pickers and leaves every screen that reads the stock sheet showing it. | **§28 (WH-R1).** ➖ Remove Warehouse: one mark, two admins, nothing deleted, restorable in the same door; refused while the warehouse is in use. Add Warehouse needs two admins from this day. |
| 20-Dec-2026 | Found while building WH-R1, read from the code and reproduced in a test (older than it): the approvals that rewrite a Settings list (Add Bank, Remove Bank, Add Warehouse, the rename's mirror, display units) read Settings with the reader that answers the built-in defaults when the read fails. A failed read at the moment of approval replaced the whole list with the one new entry. | **FIX-SETLIST.** Each such approval reads the sheet afresh under one lock per list and writes nothing when the read fails. A Settings list is never rebuilt from a read that could not be made. |
| 20-Dec-2026 | Found by the final review of WH-R1, reproduced by a second reader, before anything was live: a removal whose mark was written while its request stayed open (the status write failed) could be neither approved nor rejected once its asker had left the admin list, and then blocked every restore of that name; and when the request's own stamp had failed as well, the next Approve closed it in silence. | **§28.** An Approve that finds the name already in the request's end state closes the request first, in the ordinary words, and the admins are told. The guard is not run again on that path: goods may be back by then, and a request that can be neither approved nor rejected must not exist. |
| 20-Dec-2026 | Found while checking WH-R1, reproduced on the live code (older than it): the chips of 🗂 Manage Catalog Stock → ➕ Add acted on whatever session was open. An old quantity chip tapped while 📦 Supply Catalog was open added catalogue stock to that screen's design, or wrote a row with no design and no size, and closed that screen; an old size, place or ◀️ Back chip changed that screen's session and drew the Add over its card. | **FIX-CMSSTALE.** A chip of a guided screen acts only on that screen's own session, and only when the session holds the answers of the steps before it; the write itself refuses a session that is not complete. The fix refuses and does nothing else: a first version that started a new Add from an old design chip left cards with live buttons and was taken out. Rows with an empty design, size or place written before the fix are deleted by hand. |
| 20-Dec-2026 | Found while closing WH-R1's last check, shown by a probe on the live code (older than it): the session store hands a screen the session object itself, and a chip handler writes onto that object before it saves. An ➕ Add Catalog Stock entry that was still being saved held that object, so one tap on a design, size or place chip of an older card changed the row that was then written: 5 tapped for one place went to another place or another design, and the result card named that other row. | **FIX-CMSSNAP.** A Submit that has to wait (for a lock, a sheet, an answer) works on a copy of its session taken at the tap: what the card showed is what is saved, and what is checked is what is written. |
| 20-Dec-2026 | Found by the same review: two screens write a store with no approval (👥 Manage Users → 💾 Save, 🗂 Manage Catalog Stock → ➕ Add), so their write could land between a removal's check and its mark; and the door said "Nothing was sent" after a Send whose answer was lost, although the request could be waiting in 🛂 Approvals. | **§28.** A screen that assigns a store with no approval runs its check and its write under the removal's own lock, with no Telegram call inside it. A card never says "nothing was sent" or "nothing was changed" once a write was tried: it says what is known. |
| 29-Dec-2026 | Owner, on the layout of the supplies of one warehouse by design (SFS-2), of a button that led to the older list of every date: *"So what is the purpose of it than, I am already been shown the design followed by supplies made on all dates? Instead of this let us use date picker."* | **A long list of dates is narrowed with the date picker, never with a second list of the same facts.** `📆 Pick dates` is the Sales Report's two taps (start day, end day) wherever a report offers a duration (Sales Report, Attendance Report, Supply Details by warehouse); every chip, header and total on the screen then counts that duration, the header names it, and one tap (`All dates`) clears it. A screen that repeats what the drill already shows is removed, not kept beside it. |

When an incident spawns a new rule: fix, spec, then add the rule HERE.
