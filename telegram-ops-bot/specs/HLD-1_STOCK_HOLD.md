# HLD-1 · One than, one request: stock named by a waiting request is on hold

**Status: PROPOSAL ONLY (09-Dec-2026). Nothing is built. Nothing changes in the bot until the owner says go.**

Owner, 09-Dec-2026, on a screenshot of the bot's reply to an approved sale:

> "Let me know the issue of writing on the sheet as shown in the image and the root cause of
> having this issue. To avoid such concurrency, you may block the existing thans/Bales which
> are already in the queue and not yet approved. Let me know your recommendation. Ask me in
> case of any doubt before implementation."

The reply in the screenshot:

```
⚠️ Request R-E767 approved, but applied only 6 of 8 Bales. Ledger updated for what was applied.

⚠️ Partial apply — 1 of 8 item(s) did NOT apply (6 Bales / 7 thans / 210 yds were recorded):
  • Bale 768 Than 2: already sold to ABBA on 2026-12-08 under request R-9E9B — a duplicate, not sold again
```

## 1. What happened

Two sale requests named Bale 768 Than 2. R-9E9B was approved first and sold it. R-E767 was
approved next: the bot refused to sell that than a second time and sold the other 7.

The live sheets were not read (this session holds no key to the data door). Everything below
is from the code and from an offline reproduction that gives the same reply word for word
(`test/characterization/saleOverlapIncident.test.js`).

What the approval of R-E767 wrote:

| Record | What it holds | Right? |
|---|---|---|
| Inventory | the 7 thans flipped to sold; 768/2 not touched (it stays sold under R-9E9B) | yes |
| BaleMovements | one sale row per bale for the 7 | yes |
| Transactions | one row: the yards of the 7, `7 thans`, the payment typed | yes |
| Ledger (the customer's statement) | a debit per design for the 7 thans | yes |
| Payment | the amount the admin typed, in full | it was typed for a bill of 8 |
| **Invoice (PDF and link)** | **all 8 thans**, the unsold one included | **no** |
| The reply's first line | `6 of 8 Bales` = 6 bale numbers against 8 thans; the fact is 7 of 8 thans | misleading |

Two things for the owner, today:

1. **Do not use ↩️ Revert this sale on R-E767** (nor on any sale that was "applied only n of m").
   The revert walks the 8 requested items: it would put 768/2 back on the shelf although
   R-9E9B's sale of it stays booked, and credit the customer for 8 thans where 7 were charged.
   Reproduced offline (third test of the file above).
2. **Compare the two paper bills.** If the bill of R-E767 really carried 8 thans, one than left
   the store that the sheet still shows on the shelf, and the customer was charged for 7. If the
   two bills share 768/2 by mistake, the books are right and only the invoice of R-E767 is wrong.

## 2. Root cause

**The bot lets two waiting requests carry the same than.**

- A than stays `available` on the stock sheet until an approval flips it. Raising a request
  writes nothing to stock.
- Every sale door decides "can this be picked" from that one cell: the tile's chips, the typed
  line, and the re-check at Submit (`bundleSaleService.reconcileWithLive`). None reads the
  waiting requests.
- The approval gate compares nothing for a sale (no rule declared for `sale_bundle`), and the
  "Possible duplicate" flag needs the same person and an identical request within 10 minutes.
- So the clash is found only by the executor, after an admin has approved and typed the
  customer, rate and payment.

Both requests were waiting at the same time. Once one is approved the door refuses the than
(not offered on the tile; `Not loaded` on a typed line; the cart is trimmed at Submit), so the
second could not have been raised afterwards.

Before the second approval the only warning was on cards rebuilt from the sheet (🛂 inbox, the
hourly reminder): a ⚠️ on that line and `1 of 8 item(s) marked ⚠️ have no available stock`. The
message sent when the request was raised is fixed text, and the wizard says nothing.

The same gap is on every sale door, with other damage:

| Door | Raises | When another request took part of the stock |
|---|---|---|
| 🧵 Sell Bundles / Than, typed `Sell …` line | `sale_bundle`, than items | the item fails: a partial sale (this incident) |
| 💰 Sell Bale, 📸 Snap Sale (PDF) | `sale_bundle`, whole-bale items | the bale's remaining thans are sold **with no message**; the invoice bills the yards seen at Submit |
| 📸 Snap Sale (one photo) | `sell_package` | the remaining thans are sold; the books take the **queued** yards |

Two more weaknesses found on the way:

- **Two approvals in the same second.** The executor's lock is per request. Two different
  requests naming one than, approved at the same instant, can both read it as available and
  both sell and book it. The 5-second stock cache makes this worse for the single-bale doors:
  a read in flight can put pre-sale rows back into the cache after a sale.
- **A transfer loaded and waiting for an admin** (`admin_review`) names its bales while they
  still read available. A sale may take one; the approval of the dispatch then drops it
  without naming it.

## 3. Recommendation

Three steps, in this order. Each is its own release with its own tests and review.

### Step 1 · The books and the paper agree (fixes; nothing changes for staff)

- The request records **what was actually sold** (and what was left out, with the reason), in
  the same write that stores the rates and the payment.
- **The invoice is built from what was sold**, for every sale door (today: from what was asked;
  on Sell Bale and Snap PDF, from the yards seen at Submit).
- **↩️ Revert takes back only what that sale sold**: its own items, and only rows sold to its
  customer on its day.
- **One lock and a fresh read at every stock flip** (inside `inventoryRepository`, never
  nested; the restart's put-back and re-sale as one section; a stale read can no longer refill
  the cache). Two approvals in the same second cannot both sell one than.
- **The partial message counts thans** (`applied 7 of 8 thans`), says when the payment is more
  than what was sold, and tells the requester which item was left out.
- Snap single books what was flipped. A whole-bale item that lost thans since Submit is
  reported, never sold in silence.

### Step 2 · The hold (the owner's idea)

**The rule: a bale or than named by a request that is still waiting cannot go into another
request. It is free again the moment that request is rejected.**

- **Nothing is stored.** The hold is read from the waiting requests each time (storage rule:
  derived facts are computed at read time). No sheet, column or status changes.
- **One place enforces it for every door: the approval gate.** Under one lock it reads the
  waiting list afresh and refuses a request whose stock another waiting request names. Two
  people tapping Submit at the same instant cannot both pass. A waiting list that cannot be
  read refuses (`Could not check the open requests. Nothing was sent. Try again in a minute.`).
- **What counts as the same stock:** the same bale number (0746 = 746), the same store (an
  unknown store counts as the same), and the same than, or either side naming the whole bale.
  A sale's item is identified the way the sale writer identifies it.
- **What holds:** a waiting sale's thans and bales; a bale loaded on a transfer that waits for
  an admin. **What does not:** a transfer ORDER (rule 8 stays: an order reserves nothing), a
  supply request (it names no bale).
- **The doors show it early**, so nobody builds a cart that will be refused:

```
🧵 Bale 768 · Kano office
[ ⬜ #1 · 30y ]  [ 🔒 #2 ]  [ ⬜ #3 · 30y ]
🔒 #2 is in request R-9E9B · Abdul · waiting 2h
```

```
⚠️ Not loaded (1)
• 768/2 — in request R-9E9B, waiting for admin
```

  A bale with a held than is never loaded or printed as a whole bale (`1B`).
- **A refusal always has a way out:**

```
⛔ Not sent. Nothing was raised.
768/2 is already in request R-9E9B (Abdul · waiting 2h).
One than goes in one request only.

[🗑 Send without 768/2]  [🔔 Ask admins to decide R-9E9B]  [❌ Cancel]
```

  `🔔 Ask admins` sends every admin one line with Open and Reject. The cart and the bill are
  kept. Employee texts name the request, who raised it and how long it has waited: never a
  customer, a rate or an amount.
- **No "send anyway"**, for admins too: two requests cannot both get one than. The admin
  rejects the other request.
- **No expiry.** A waiting sale means the goods have left the shelf, so the hold is true until
  an admin approves or rejects. Data Health lists, every night, holds older than a few days and
  any stock named by two waiting requests.
- **Switch:** Settings `STOCK_HOLD_GUARD` (1; 0 = nothing is refused, the admin card still
  warns). Live within a minute, no deploy.
- **Day one.** The hold is on from the deploy, and requests already waiting hold their stock.
  The same hour every admin gets, once, the list of what the waiting requests hold, with their
  age, so old forgotten requests are decided first. A seller blocked by one of them uses
  `🔔 Ask admins`. Before that deploy the owner is asked to decide what waits under
  🛂 Approvals → Sales.

### Step 3 · The approval asks first

- At ✅ Approve, before the wizard: when part of the request cannot be sold any more, or is
  named by another waiting request, the admin sees it and chooses.

```
⚠️ R-E767 · 1 of 8 thans cannot be sold
• 768/2 — sold to ABBA on 08-Dec under R-9E9B

[✅ Continue with the other 7]  [❌ Reject]  [✖ Not now]
```

- The wizard, the ledger, the Transactions row and the invoice then all use the confirmed 7.
  The executor sells exactly the confirmed set or nothing: if anything changed while the admin
  typed, nothing is written and the card comes back. The requester is told what was left out.
- A request's own half-done run (QTA-2) is never listed as "cannot be sold": it restarts as now.
- Then the transfer side (the dispatcher's picker shows held bales locked; a dispatch cannot
  take a bale a waiting sale names) and returns (a sold than in a waiting return or revert is
  not put into another one).

### Considered and not recommended

- **A `reserved` status written into the stock sheet at Submit.** Every picker would hide the
  stock for free, but it writes to the stock sheet before any approval (rule 11), stores a
  derived fact, needs an un-reserve at every reject (a failed write strands stock as
  invisible), and every report, count and audit that reads `available` changes meaning.
- **A claims table in Postgres.** A second record that must be released on every close path;
  not worth it while the bot is one process.
- **No hold, only an all-or-nothing approval.** It protects the books but the seller learns of
  the clash only at approval, after the bill is written. It is kept as step 3, behind the hold.
- **The requester withdrawing his own waiting request.** It would free stock that, for a
  waiting sale, has usually left the shelf, with no admin decision. Not proposed. A one-tap
  "replace my own request" can be looked at later if waiting for an admin proves a nuisance.

## 4. Questions for the owner

1. **Two protected files.** Sell Bale sends its request from the main controller file. Without
   about a dozen lines there, a refused Sell Bale would say nothing. The approval file needs
   the corrected partial message (step 1) and the "ask first" card (step 3). May both be changed
   for this?
2. **At approval, when part of a request can no longer be sold:** ask the admin first, with
   "Continue with the other 7" or "Reject" (recommended); or always refuse the whole request, so
   the seller raises it again with a correct bill; or keep today's behaviour (sell the rest, say
   so afterwards).

Decided by the agent, say if different:

- The hold applies to everyone, admins included, and to a request raised for another person.
- A hold never expires; only an admin's decision frees it.
- When the waiting list cannot be read for a moment, a sale is refused with "try again in a
  minute" (not sent with a warning).
- The order: step 1, then step 2 for the sale doors, then step 3 with transfers and returns.

## 5. What the build must respect (from the review)

- **Every caller of the gate handles a refusal in the same commit as the gate.** Today each
  sale door reads "no row created" as "already submitted": Sell Bundles would answer
  `✅ Already submitted. Request: undefined` and clear the cart; Snap Sale and Sell Bale would
  stay silent. Callers: `bundleSaleService.submitForApproval` and `bundleSaleFlow` submit,
  `snapSaleFlow` (two raises), the controller's Sell Bale submit. A smoke check fails on a
  stock-naming caller that does not branch on the refusal. Pin the trap with a test first.
- **The lock.** One key for every writer of a claim (every stock-naming raise; in step 3 the
  transfer's park and dispatch). Inside it: one bounded read and the append, nothing else.
  Order of locks: request, transfer store, hold, stock flip. The stock-flip lock is taken only
  at the leaf. `asyncMutex` is not re-entrant and has no timeout.
- **The hold check runs after the double-tap merge and the same-id retry**, and excludes the
  request's own id. A refusal caused only by the requester's own waiting request says so
  (`768/2 is already in your request R-9E9B`).
- **The picker reads through a short cache** (seconds); only the gate refuses, always from a
  fresh read. During a deploy two processes overlap for a few seconds: a pair can slip through
  and is caught by the approval side.
- **Stores and thans are compared with the executor's own helpers** (trimmed, upper-cased
  store; numeric than). A row with no bale number is claimed by its `bale_uid`, never by an
  empty number.
- **The whole-bale size counts held thans** on both whole-bale taps (`bs:take_all`,
  `bs:wholebale`) and on the typed loader.
- **The pre-approval check uses `saleRestart.planRestart`'s reading**, not the per-bale
  `allItemsGone`: a than sold to the same customer on the same day is this request's own run
  only when no other request explains it.
- **A warehouse rename** leaves waiting requests with the old store name: compare through the
  same name resolution the doors use, or refuse a rename while requests wait on that store.
- Rules to amend with the owner's ruling, in the same change: a new section for the hold; §21
  (a stock door refuses; the default for twins stays "flag"); §8 keeps "an order reserves
  nothing" and gains "a loaded transfer waiting for an admin holds its bales".

## 6. How this was checked

- **Map:** six read-only investigators, one area each (the executor and the books, the bundle
  door, the other sale doors, the approval side, transfers, the other request types and the
  plumbing), every fact with file and line.
- **Reproduction:** the incident re-run offline through the real controller, door, gate,
  wizard, executor, ledger and invoice code. The reply matches the screenshot word for word;
  the same result for one employee and for two. Now pinned in
  `test/characterization/saleOverlapIncident.test.js` (three tests: the fault, the sound door
  behaviour once one request is approved, the revert hazard).
- **Attack on the proposal:** four critics (concurrency, staff and business rules, money and
  documents, completeness), each finding checked by a second reviewer, plus one independent
  design. 33 findings: 23 confirmed, 10 plausible, none refuted (parts of two were). Five
  distinct major points, all taken into this document: a refusal read as "already submitted";
  a lock that needs a fresh read; a pre-approval check that could strand a half-done run; the
  Submit-time yards on Sell Bale and Snap PDF; the revert of a partial sale. The independent
  design reached the same two halves: the hold at the gate, and an approval that books exactly
  what the admin confirmed.

## 7. Not in this proposal

- Editing the items of a waiting request (dropping one than without rejecting the whole).
- The rate stamp that rewrites the price of thans already sold from the same bale (the ruling
  owed since QTA-2).
- A return of a than into a bale that a waiting whole-bale sale names.
- The two old return shapes (`return_than`, `return_package`) that credit whoever holds the
  than now: named for step 3.
