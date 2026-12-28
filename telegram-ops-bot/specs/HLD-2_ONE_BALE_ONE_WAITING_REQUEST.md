# HLD-2 · One bale, one waiting request — and a requester may cancel his own request

**Status: PROPOSAL ONLY (28-Dec-2026). Nothing is built. The owner's answers to section 9 are owed.**
No code, sheet, Settings key or rule was changed for this document. `docs/BUSINESS_RULES.md` is
edited only once the owner has ruled.

Contents: 0 what the owner asked · 1 what the bot does today · 2 the two requests of 19-Dec ·
3 the two rules · 4 the design · 5 step 1, the repairs · 6 step 3, transfers and Edit Bale ·
7 the cards · 8 files and size · 9 the owner's decisions · 10 how this was checked · 11 build notes.

---

## 0. What the owner asked

**27-Dec-2026**, with two sale cards of Abdul (both dated 19-Dec, Lagos, seven bales the same):

> "I have rejected one sale just now, but I could see that there were two sales requested with the
> same bail number. I don't know how you are handling the concurrency, since if there is one bail
> already requested for approval, it must lock properly. Another request should not be raised unless
> the same person goes back and rejects first one by himself before admin approves it. Let me know
> your advice or idea on this. After you investigate the issue upon this, let me know your
> understanding. Am I clear to you? before implementation. Ask in case of any doubt."

**09-Dec-2026**, on the sale that "applied only 6 of 8 bales":

> "you may block the existing thans/Bales which are already in the queue and not yet approved"

So the lock was asked for twice. The proposal written on 09-Dec by another session (HLD-1, on the
branch `claude/fresh-chat-dump-file-25wqzm`, never answered, never built) proposed the lock and did
NOT propose that a requester ends his own request, for one reason: the goods of a waiting sale have
usually left the shelf, and a cancel would free them on the sheet with no admin decision. The
owner's words of 27-Dec ask for exactly that cancel. This document keeps the lock, adds the cancel
with protections for that reason (4.5), and puts the question to the owner (9, question 2).

No rule on this is in `docs/BUSINESS_RULES.md` today. Related rules: 8 (a transfer ORDER reserves
nothing), TRF-18 decision 6 (a bale of a load parked for an admin that is taken meanwhile is dropped
from the load and reported), 21 (a repeated request is flagged by default; a door refuses only once
the owner has ruled; the requester pushes with 🔔 Remind approvers, not with a second request), 2
(the bot chooses nothing). A ruling on "what makes two SALES the same" has been owed since
10-Nov-2026 (APG-1 phase 2).

---

## 1. What the bot does today

Live code `origin/main` `610d9ab8`. Every line below was reproduced offline on a copy of that code
with fake sheets, a fake bot and made-up people, customers and bale numbers (no credentials, no
network). "Run by the lead" marks what the lead re-ran himself after the investigators.

### 1.1 Why two requests could name the same bales

- A bale stays `available` on the stock sheet until an admin's approval sells it. Raising a request
  writes nothing to stock.
- No sale door and no part of the approval gate looks at the requests that are still waiting. The
  gate (`approvalGate.raiseOnce`) knows three things: the same request id sent again, the same
  person sending the identical request within 20 seconds, and a twin rule per request type. No sale
  type declares a twin rule.
- The "Possible duplicate" line on admin cards needs the same person, the same action and an
  IDENTICAL stored request within 10 minutes. It can never fire for the typed sale line or the
  typed return, because those requests carry `submittedAt` / `requesterMessageId`, which the
  detector does not leave out (`src/utils/duplicateApprovals.js`). It would not have caught the
  owner's case either (7 of 8 bales, not identical).
- A requester cannot end his own request anywhere. ❌ Reject is for Railway `ADMIN_IDS` only; a
  requester has 🔔 Remind approvers and 📋 Status.
- The executor's lock is per request id. Nothing is shared between two different requests.
- All three main sale doors (typed `Sell …` line, 🧵 Sell Bundles, 💰 Sell Bale) draw the same
  admin card, so the cards do not say which door was used.

Reproduced on all three doors: the second request is raised with no warning to anybody (run by the
lead: 0 messages mention the first request or the word duplicate).

### 1.2 What happens to two overlapping sale requests

| Order of the admin's taps | Result (made-up figures) |
|---|---|
| Reject the first, then approve the second | Clean. The second sells all its bales once: one Transactions row, ledger = invoice. **Run by the lead.** This is the owner's state on 27-Dec. |
| Approve the first, then the second | No bale is sold twice. The second's wizard runs with no warning; after the last step the admin reads `⚠️ Request R-… approved, but applied only 1 of 29 Bale`. The request is recorded approved, the typed payment is credited in full and the invoice bills everything that was ASKED (880 yd billed where 62 yd were sold). **Run by the lead.** |
| Both approved at the same moment (two admins, or one admin with two wizards open) | BOTH apply in full: the shared bales are booked as sold twice, both customers are charged in full, both admins read `✅ … approved. Sale and ledger updated.`, and both invoices can carry the same number. **Run by the lead.** How wide "the same moment" is on the real Google Sheet was modelled, not measured. |

### 1.3 Faults found on the way (all older than this proposal, all on the live bot)

| # | Fault | Evidence |
|---|---|---|
| F-A | **Two waiting returns of one bale, approved together, credit the customer twice.** One admin who is the last signer of both and taps the two Approve buttons together is enough; no slow sheet is needed. | 5 of 5 runs: two credits of 135,000 for a bale worth 225,000, statement 180,000 where 225,000 is right. **Run by the lead.** |
| F-B | A forgotten twin return, approved after the bale was sold again to the same customer, un-sells the NEW sale and credits again. The sale day stored on the return's item (`soldOn`) is never read by the executor. | statement 225,000 where 450,000 is right |
| F-C | **An admin's ❌ Reject on a sale that is already applied in part closes it and leaves the goods sold with no books.** A sale can read "waiting" while its thans are sold (the approval's stock write landed and the run stopped) or while it is sold AND booked (only the closing status write failed). Reject has no check for sales; ✅ Approve again would have finished it. `✅ Mark as done (no re-run)` has no check and takes no lock either. | B1: request rejected, 10 thans sold, no Transactions / ledger / invoice. B2: request rejected while the customer is charged 450,000 and holds an invoice; ↩️ Revert is closed for it. B3: Approve again finishes it correctly. **Run by the lead.** |
| F-D | A sale that applies only in part bills everything that was asked, and credits the typed payment in full. | 1.2 row 2; also by the transfer route: a dispatch takes one bale of a waiting sale, the sale then applies 7 of 29, invoice for all 880 yd |
| F-E | Two sales approved in the same moment can get the same invoice number. The number is minted under a lock that is released before the invoice row is written (`invoiceService.js` ~144-150 and ~221). | both invoices `INV-2026-0001` |
| F-F | A long "applied only" reply exceeds Telegram's 4,096 characters: the admin reads only an error while the sale is booked. It counts than items against bale numbers (`1 of 29 Bale`). | 6,735-character reply refused |
| F-G | ↩️ Revert on a partly applied sale puts back every requested item, including goods another sale sold, and credits all of them. Also without overlapping requests (sale → return → resale → revert). | the earlier session's `saleOverlapIncident.test.js` passes 3 of 3 on today's code: the faults are still there |
| F-H | A whole-bale sale item (💰 Sell Bale, Snap PDF) stores a bale as number + store only. At approval EVERY available than under that number in that store is sold. A than returned or put back by `/revert_packages` while the sale waits, a than added with ✏️ Edit Bale, or another bale that arrived under the same printed number, is sold with it; the admin sees three figures in one approval. | card raised at 88 yd; inbox card rebuilt from live stock says 118 yd; the wizard offers `Paid in full — 132,000` (88 yd); the ledger books 177,000 (118 yd); a customer who paid in full reads as owing 45,000 |
| F-I | If the gate refused a sale today, the doors would mislead: typed line / Sell Bundles `✅ Already submitted. Request: undefined` and the cart cleared; Sell Bale only removes its buttons; Snap Sale freezes on "Submitting…". | read and run |
| F-J | When a request is rejected (or would be cancelled) while an admin is inside its wizard, the admin reads `⚠️ Approved but execution failed: Request not found or already resolved.` and the requester `… was approved but could not be completed`. Both are false: nothing was approved. | run |
| F-K | A sale request id can sit on TWO queue rows: the queue append is re-sent after a 503 that arrives after the row was written. Every button reads and writes the first row of an id; the second stays "waiting" for ever. Today it is a dead line in the inbox; under a lock it would hold a bale for ever. The boot repair of doubled ids looks at transfer ids only (`queueRepair.js` ~99). | run on live code: one Submit, two rows |
| F-L | The bot's copy of each sales bill to Google Drive has been failing since at least 22-Dec-2026 (Railway logs: `Failed to upload sale doc … Service Accounts do not have storage quota`, and `file is too big`). The bills stay in Telegram with their requests. | logs of 22, 23 and 27-Dec |

Not a fault, found sound: a cancel (as designed in 4.5) against an approval of the same request,
either order and in the same moment, ends right in one process, because the executor re-reads the
waiting row under the request's own lock.

---

## 2. The two requests of 19-Dec (the owner's state on 28-Dec)

Both were raised by Abdul for Lagos on 19-Dec. Seven bales are the same in both (9031-C: 6306,
6314, 6290, 6292, 6294, 6296, 6315). They differ in the eighth bale only:

| | Eighth bale | Total |
|---|---|---|
| Rejected by the owner on 27-Dec | 6147 · 30 yd (9043-B, royal blue) | 848 yd |
| R-F990, still waiting | 6443 · 62 yd (9031-C, navy) | 880 yd |

The second looks like a corrected copy of the first. Which one matches the paper bill is not known
to the bot: only the two bill photos tell. 6147 is the bale of the owner's sale correction of
20-Dec (EDB-4): on that day it read four thans sold at Kano office and one than of 30 yd on the
shelf in Lagos, which is what the rejected request named.

**What to do (told to the owner on 28-Dec):**

1. Before approving R-F990, compare the two bill photos: the eighth bale (6147 or 6443) and the
   total (848 or 880). R-F990's bill: 🛂 Approvals → 💰 Sales → the request → `📄 Sales bill`. The
   rejected request's bill: 🛂 Approvals → ✅❌ Decided → the request → `📄 Sales bill` (kept there
   7 days, until about 03-Jan-2027; both photos are also in the admins' chat of 19-Dec).
2. If R-F990 is the right one: approve it normally. It sells its eight bales once (1.2, row 1).
3. If the rejected one was right: reject R-F990 as well and have Abdul send the right list again
   (a rejected request cannot be opened again).
4. Standing, until the repairs of section 5 are live: never use ↩️ Revert on a sale that "applied
   only n of m"; when an approval ends in an error, tap ✅ Approve again, not ❌ Reject; one admin
   approves sales at a time.

---

## 3. The two rules (as proposed)

**R-LOCK — one bale, one waiting request.** Stock named by a request that waits for approval
cannot be put into another request, by anyone, through any sale or return screen. It is free again
the moment that request is approved, rejected by an admin, or cancelled by the person who raised it.

**R-CANCEL — the requester's own way out.** The person who raised a request may cancel it himself
while it waits and no admin has signed or started it. Every admin is told at once. The record stays.
A corrected request may REPLACE the waiting one in a single step (4.6).

The word on every screen is **Cancel** (the house word: ✖ Cancel Receipt, ❌ Cancel on every sale
card). "Rejected" stays the admins' word, so that `Rejected by Abdul` is never read as an admin's
decision.

---

## 4. The design

### 4.1 What is locked, and when two requests name the same stock

- **Unit:** exactly what the waiting request names. A whole-bale item (💰 Sell Bale, Snap Sale)
  locks every than of that bale number in that store. Than items lock those thans only; the bale's
  other thans stay free. So in a than-selling store (Kano office) two waiting sales may still show
  the same bale number with different thans (`1100/1` in one, `1100/3` in the other). Either side
  naming the whole bale collides with any than of it.
- **Same stock:** the bale number compared folded (trimmed; `0746` = `746` = `746.0`), the store
  (`item.warehouse || request.warehouse`, trimmed, without regard to capitals; a side with no store
  anywhere counts as the same store), the than number folded (`02` = `2`).
- **It may over-block, never under-block.** The executor compares the number as exact text; the
  lock folds it. Two old bales `746` and `0746`, or two bales that share a printed number in one
  store, lock each other. The one way out of an over-block is to cancel or reject the other
  request, and the card says so. The first draft's identity was measured against the rows the
  executor would really sell on 17 real pairs: 13 agreed, 3 blocked wrongly, 1 was missed. One wrong
  block came from reading the store from the item only (corrected above); the others are over-blocks
  of the kind just named. The miss is a row with NO bale number whose row id no longer resolves: two
  reviewers read the executor differently there (one: it sells the first match of store and than;
  the other: it finds no row), so the build pins that case with a test first and compares such a
  claim the way the executor finds it.
- **A typed whole bale with one than held by another request** is not loaded as a whole bale and is
  never printed `1B`. The card names the holding request and offers `Load the other 4 thans` as the
  person's own tap (rule 2: the bot removes units, it never picks them).
- **One request is the FIRST row of its id** (the row every button reads). A later row with the same
  id never holds (F-K). The gate's queue append is sent once (`retry503: false`) and the id is
  looked for after any error before the door answers.
- **A waiting row that cannot be read** (its details cell does not parse) holds nothing and is named
  to the admins by the nightly check (4.10). Approve on such a row sells nothing today.
- **Nothing is stored.** The lock is read from the waiting requests each time. No sheet, column,
  status word or action code.

### 4.2 Which waiting requests hold

Against a NEW SALE (step 2):

- every waiting sale (`sale_bundle`, `sell_package`);
- a waiting bale switch or sale correction (`switch_bales`, `move_bale_sales`: both bales, whole)
  and a waiting bale edit (`edit_bale`: the bale). Today such a sale IS raised and its approval is
  then refused by the freeze after the admin walked the whole wizard, while the switch's own
  approval is refused because a waiting request names the bale: each sends the admin to the other.
  The door refusal uses their existing words (`… Decide it first`).

Against a NEW RETURN or REVERT (step 2): a waiting return or sale revert that names the same sold
than (`return_bundle`, `return_thans`, `return_than`, `return_package`, `revert_sale_bundle`).

Step 3 (section 6): a transfer load logged and waiting for an admin; and, the other way round, a
waiting sale against a load and against an admin's direct dispatch.

Never a holder: a transfer ORDER (rule 8), a supply request, an order, a sample.

A waiting sale and a waiting return of one bale name different thans (available against sold): no
overlap was found. A than that comes BACK into a bale a waiting whole-bale sale names is fault F-H
and is closed by repair 5.6.

### 4.3 Where it is enforced: the gate

In `approvalGate.raiseOnce`, after the same-id answer and the double-tap merge (both answered as
today), before the door's own record (`prepare`):

- **One shared lock, `stock-hold`,** held from ONE fresh read of the waiting list until the queue
  append has returned. That one read also serves the same-id answer and the twin check (one queue
  read a Submit where the typed line makes three today).
- **Inside the lock nothing waits long:** one attempt at the read with a deadline of a few seconds
  (no retry ladder: today a refused read is retried after 2, 4, 8, 16, 32 s), the append sent once,
  a request timeout on those Sheets calls (the Sheets client has none today). A seller who cannot
  get the lock within a few seconds reads `Other requests are being sent. Tap Submit again.` with
  the cart and the bill kept. Reason: the lock is shared by every sale Submit of every store. In a
  model with the real retry constants and reads refused for a while, the fourth seller in line was
  answered after 280 s; with one call that never answers, nobody was.
- **The same-id answer is given only for a row that still waits.** Today a second tap whose first
  row was rejected in between is still answered `Already submitted … Waiting for admin approval`
  and nothing waits. A decided row gets a new id and goes on to the check. An "already queued"
  answer says `Your earlier tap did go through: R-XXXX is waiting.` and sends the admins its card
  when none is on record.
- **Lock order, one rule:** a request's own lock (`mutex(requestId)`, the executor's and Reject's)
  is always taken BEFORE `stock-hold`, never inside it; the per-id append lock is inside
  `stock-hold`. The lock has no timeout and is not re-entrant, so a second order would let two taps
  wait on each other for ever. The four doors that call the gate under a lock of their own
  (transfer, catalogue entry, Drive photo, warehouse removal) raise no sale and never take
  `stock-hold`. A raise that names no stock is not behind the lock.
- **Two bot processes at a deploy:** each has its own lock table. For a few seconds two people can
  still send the same bale; the approval side (4.7) then refuses both and an admin decides.
  Optional: after its append the gate reads the queue once more and tells both sellers and the
  admins at once when an earlier row overlaps.

Result of a refusal: `{ ok: false, refused: 'hold', hold: { conflicts: [ { requestId, raisedBy,
createdAt, items } ] } }`, grouped by holding request (one flag "own" cannot say "seven in my
request, two in Musa's").

### 4.4 The sale doors

There are four live raises of a sale: `telegramController.js` ~7770 (💰 Sell Bale),
`bundleSaleService.js` ~283 (typed line and 🧵 Sell Bundles), `snapSaleFlow.js` ~642 (PDF) and ~806
(photo). `inventoryService.sellThan` / `sellPackage` also raise and have no caller: delete or cover.

**Release condition:** the lock is not switched on before all four branch on the refusal (F-I), with
a smoke check that fails on a sale raise that does not.

The doors show the lock EARLY, so nobody builds a cart that will be refused. Held stock is treated
like sold stock, never ticked for the person:

- **Typed line:** one more reason block on the existing review card (7.1), one block per holding
  request.
- **🧵 Sell Bundles and 💰 Sell Bale:** the chip reads `🔒 6306`; a tap ticks nothing, is answered
  by a toast, and the card is redrawn with the block and its button (a toast carries no button). In
  a than-selling store the chips are thans. `Take ALL` / `Take whole bale` do not take held stock
  and say `2 held, not taken`; count chips do not count it.
- **📸 Snap Sale, PDF:** a held bale goes to the PDF's existing skipped list with the lock reason,
  like a sold one, and Submit carries the rest. (Its confirm card has no way to drop one bale.)
- **After a refusal at Submit** the session, the cart and the bill are kept and the session's life
  is extended (the typed line, Sell Bundles and Snap Sale keep a session 5 minutes after the last
  tap, Sell Bale 20).
- **Words to an employee** name the request, who raised it and how long it has waited: never a
  customer, a rate or an amount. (Today's "already sold to <customer>" reason on the same card is
  older and is left as it is; see 9, "your word needed".) The holder is named because the lock is
  per store: he sells from the same store.

### 4.5 Cancel

**Where the button is:** 📨 My Requests → the request; the 📋 Status card; the receipt after Submit
(the sale receipts gain the short reference and `🔔 Remind approvers · 📋 Status · ✖ Cancel`: today
the typed door's receipt prints the long id and only a Menu button, and Sell Bale's is drawn in the
controller with no button); the 🔒 block of 4.4 when the holding request is his own. Session-free;
every tap checks again. It is offered to an admin who raised the request too: an admin cannot
reject his own request while another admin exists.

**Allowed only when ALL hold** (any read that fails refuses):

1. the row reads waiting, its id sits on one row, and the tapper raised it;
2. the request type allows it. Step 2: the sale family and the return family. The cancel is built
   as a MODE of `rejectApprovalInner` (the same per-type branches, another actor check, other
   words), so that no type can be switched on later without its clean-up: a payment request would
   otherwise leave its PaymentRequests row "pending approval", an account registration would keep
   its number blocked, an office expense would keep counting, an add-contact would not resume the
   held sample or order, a supply request reads "waiting" after the admin approved and assigned it,
   a transfer needs its own cancel;
3. no admin has signed it;
4. **nothing of it has been applied:** on a FRESH read of the stock sheet no row of its items reads
   sold on its sale day, whether to its customer or to anybody else unless another request explains
   that row (`saleRestart.planRestart`: its OWN rows and its STRANDED rows), and no books
   (Transactions, ledger, invoice) exist under its id. The first draft of this rule read "sold to
   its customer" only and would have closed a half-sold sale with "Nothing was sold" (two
   reviewers reproduced it). The stock cache lives 5 seconds and is not cleared after a write that
   ended in an error, so the read must be fresh. The refusal is neutral, because in one such case
   nobody started an approval: `Some of its bales already read sold. It cannot be cancelled here.
   Tell an admin.`

**How it is written:** under the request's own lock, then inside
`approvalQueueRepository.withDetails(requestId)` (the order the bale switch, the sale correction
and the catalogue entry use), ONE read of the queue; refuse unless the row to be written reads
waiting; build the cell writes from that read; ONE `sheetsClient.atomicWrite` of status `rejected`,
the resolved time, the Approver cell `Abdul (cancelled own request)`, and on the request
`withdrawn { by, byName, at, reason, replacedBy }`; after an unclear answer read the mark back
before anything is said; then AuditLog `request_cancelled`. Other writers change the details cell
under `withDetails` with no look at the status (the bill check seconds after every Submit, 🔔 Remind
approvers, the wizard's customer and draft): written under the request's lock alone, the cancel's
mark was lost in a run. `handleMarkDone` gets the request's lock. A request near the 50,000
characters of one cell is checked before the write.

**No new status word.** Every reader works unchanged with `rejected`; a new word would drop the
record out of ✅❌ Decided. The screens that print "Rejected by" print `✖ Cancelled by Abdul (his
own request)` when the request carries `withdrawn`: the status card, 📨 My Requests (`✖ cancelled
28-Dec 14:02`), ✅❌ Decided (its header counts them apart: `1 ✅ · 1 ❌ · 1 ✖`), and the answer to
an admin's late tap on his old card (`Abdul cancelled this request on 28-Dec. Nothing to do.`).

**The words never say "Nothing was sold" or "the bales are free".** A sale request is raised with
its bill, usually after the customer left with the goods. The cards say `This sale is not recorded
now. If the goods left the store, send it again.` Three protections stand behind that sentence:

1. every admin gets the cancel with the bale numbers, the reason and `📋 Open` (the record with its
   bill), see 7.3;
2. a nightly Data Health line, computed at read time, lists a sale cancelled by its requester whose
   bales still read on the shelf and are in no later request; a replacement clears it by itself;
3. a nightly line lists waiting sales older than 3 days with what they hold (a waiting sale now
   holds stock, so a request left waiting, or raised for goods not taken, blocks colleagues).

### 4.6 Replace

- Offered on the 🔒 block only when the new list DIFFERS from his waiting request. When every
  typed bale is in his own waiting request (the same list again), the card shows that request with
  🔔 Remind approvers (rule 21).
- **The tap ends nothing.** It marks the cart `replaces R-4F72` and loads the bales that request
  holds (the check leaves out that request's stock for its own requester). The old request keeps
  waiting and holding.
- **At Submit, in one step:** the old request's lock, then `stock-hold`, one fresh read; the old
  request must pass every check of 4.5; then ONE `atomicWrite` appends the new row and closes the
  old one as cancelled (`withdrawn.replacedBy` = the new id). If he stops half-way, his session
  ends or the Submit is refused, nothing has changed: `Not sent. R-4F72 still waits and still holds
  its bales.`
- The bill card lists what the old request held that the new one does not (`Not in the new list:
  6147`).
- The admins get ONE message: the new card headed `🔁 Replaces R-4F72 (raised 19-Dec) · out: 6147 ·
  in: 6443`. The old raise day stays in view (a replacement is under an hour old, so the
  old-request question of rule 27 is not asked for it).
- When an admin approved the old request meanwhile: `R-4F72 was approved by Musa on 27-Dec 14:05.
  It can no longer be cancelled or replaced. Tell an admin what is wrong.` with `🔔 Tell the admins
  one bale is wrong`. Today the corrected line would load the one right bale, offer Continue, and a
  one-bale sale would be raised while the wrong bale stays sold.

The first draft ended the old request at the first tap ("take back, then load"). Three reviewers
showed the result: the admins were told "Replaced by a new request he is preparing", a pause of
five minutes ended the session, the goods that had left were in no request, and another seller's
cart could take one of the freed bales before his new Submit.

### 4.7 The approval side: two waiting requests that share stock cannot both be approved

For requests that were already waiting when the lock goes live, for a pair that slipped through
during a deploy, and while the switch is on `warn` (4.10): when an admin taps ✅ Approve on a sale
or return and ANOTHER waiting request names some of the same stock, nothing is approved and the
card shows the pair and what differs (7.4).

- **Before anything else on the approve path:** before the old-request question (else a 15-day-old
  request asks "Approve anyway?" and then refuses) and before the wizard, also when a wizard is
  picked up again. In `approvalEvents.js`.
- **Again in the executor, as a hard stop with its OWN result code** (as `APPROVAL_NOT_RECORDED`
  has), so the admin gets the stop card and the requester gets nothing. Whatever the executor
  refuses today is printed as `Approved but execution failed: …` to the admin and `… was approved
  but could not be completed` to the requester (F-J). In the prototype's run of the same-moment
  double approval both admins and both requesters got those false lines; the stock was untouched in
  10 of 10 rounds.
- **A request that has itself started is not stopped.** In the executor the stop comes AFTER the
  executor's own-run recognition: a request whose own rows are already sold on its day, or whose
  books exist, is decided by the existing restart rules (QTA-2), which already answer a twin with
  the right advice (`Approve R-A first — it closes without selling anything again — then Reject
  this one`). The first draft put the stop "before any action": it broke that rule and three
  existing tests (`inventoryService.saleBundleRestart.test.js`), and its card sent the admin to
  reject a sale that was already sold and booked.
- **The card never offers a wrong Reject.** When the OTHER request has started: `R-A has already
  been applied in part. Approve R-A first. Then reject this one; its seller sends it again.` and no
  Reject button for R-A. A Reject button is drawn only for a request the guard of 5.1 would let the
  admin reject, and never for his own request (he is offered ✖ Cancel there).
- When one person raised both: `Ask Abdul which one is right` (he can cancel the wrong one).
- Its own words when the other request is a transfer load (step 3), printed by the transfer's own
  label (every transfer id shortens to the same `R-TR20` today).
- `✅ Mark as done (no re-run)` is never offered or named on this card.

### 4.8 A blocked seller: 🔔 Ask to free these bales

Its own action, not today's reminder (which answers anybody but the requester `Only the person who
raised it can remind`, allows one reminder a request a day whoever tapped, and tells the admins
"<requester> asks for a decision").

- **To the holder:** `🔔 Abdul needs 6306 · 6314, which are in your waiting request R-9E9B.` with
  `✖ Cancel my request` and `📋 Open`. He is the one person who can free the bales without an
  admin.
- **To every admin:** `🔔 Abdul is blocked by R-9E9B (Musa · waiting 2h). He needs 6306 · 6314.`
  with `📋 Open R-9E9B`.
- One ask per asker per request per hour. It still reaches the admins for a request older than 14
  days (the hourly reminder is silent after 14 days).
- The blocked seller is told when the bales are free: `🔓 6306 · 6314 are free now.` The session
  keeps his typed line for that (today it keeps the list of what did not load, not the line).
- An admin who meets the same lock gets `📋 Open` and `❌ Reject` in place of Ask.

### 4.9 When the open requests cannot be read

Today a Submit goes through while the queue cannot be read (the gate's reads fail open; the typed
line after about two minutes of retries). Under the lock every sale Submit depends on that one
read for the first time.

**Proposed: not sent.** `Not sent. Google Sheets is busy, so the open requests could not be
checked. Your cart and bill are kept. Tap Submit again in a minute.` One quick attempt (4.3), the
session kept alive.

**The alternative** keeps the owner's rule at approval instead of at the door: raise the request
with a `not checked` mark on its admin card and let the stop of 4.7 hold the line. It never loses a
sale record; an overlapping pair can then wait until an admin decides. Both keep one bale out of
two sales, because an approval that cannot read the queue does not run.

### 4.10 The switch, go-live in two moves, the nightly checks

**One Settings cell, `STOCK_HOLD_GUARD`, three values:** `1` = locked; `warn` = the doors only warn
(a request raised over another carries `⚠️ Shares 7 bales with R-4F72 (Abdul · waiting 8d)` on its
admin card, drawn in `approvalCards.js`) and the approval stop of 4.7 stays ON; `0` = everything
off, exactly as before (the emergency valve, also for a fault in the stop itself). The in-code
default is `warn`; the bot adds the row at boot as `warn` when it is missing and never changes a row
that is there; an empty cell reads as `warn`; the owner types `1` to lock. It is independent of
`APPROVAL_TWIN_GUARD` (rule 21's valve for
repeated requests such as payments): this one protects stock. Owner step: protect the cell; whoever
can edit it can switch the lock off.

**Go-live in two moves**, because from the moment the lock is on every old waiting sale holds its
bales, the hourly reminder has been silent for any request older than 14 days, and a seller blocked
by a forgotten request at night has no admin to ask:

1. deploy with the cell on `warn`; every admin gets ONCE (remembered in Postgres `job_runs`) the
   list of waiting requests that share stock, the waiting sales with what they hold and their age,
   and any request id that sits on two rows;
2. the admins clear 💰 Sales; on the owner's word the cell goes to `1`.

**Data Health gains four nightly checks** (today 16; a new check is also added to the three
hand-written lists in the EDB-4 scenario tests): two waiting requests name the same stock · waiting
sales older than 3 days that hold stock · a sale cancelled by its requester whose bales are still on
the shelf and in no later request · a request id on more than one row, and a waiting row that
cannot be read.

**What "locked" does not mean after step 2** (said to the owner in these words): a transfer can
still take a bale a waiting sale names, until step 3; an admin who edits the sheet by hand, or types
`/revert_packages`, is not stopped by a waiting request; at a deploy two people can send the same
bale for a few seconds and the approval then refuses both.

---

## 5. Step 1 — the repairs (faults that exist today; nothing changes on a seller's screen)

Proposed FIRST: each protects money today, the lock leans on 5.1, and only 5.1's guard on Mark as
done and the true words of 5.8 need the protected approvals file.

| # | Repair | Closes |
|---|---|---|
| 5.1 | An admin's ❌ Reject and `✅ Mark as done` refuse a sale that has already been applied in part or in full: `This sale is already applied in part. ✅ Approve finishes it.` Read as: books under its id, or sold rows of its items on its day that no other waiting request of the same customer and day covers. For two twins that both read applied, the Reject stays allowed and the card names the request to approve next (else such a pair could be ended by nobody). The check that offers "every bale is gone → Mark as done" reads same-day sold rows that no request explains as "started", not as "gone". | F-C |
| 5.2 | One lock, and a fresh stock read inside it, around the stock step of every sale and return approval. | 1.2 row 3 (both sold), F-A |
| 5.3 | The return executor leaves out a than whose sale day is not the day stored on the item (`soldOn`), and says so. | F-B |
| 5.4 | The invoice, the Transactions row, the ledger and the credited payment come from what was SOLD. With the owner's answer to question 3 (section 9) an approval that cannot sell everything it names writes nothing instead (5.6). | F-D |
| 5.5 | The invoice number's lock is held until the invoice row is written. | F-E |
| 5.6 | A sale approval stops before any write when a bale of the request is no longer on the shelf (and is not this request's own run), or when a whole-bale item no longer matches what the request stored (thans, yards). One card names the bales and why. From now on the sale doors store design, container, than count and yards on every whole-bale item, and the lock and the executor match on them when present. | F-D, F-H; the 09-Dec incident |
| 5.7 | The "applied only" reply counts thans as thans and bales as bales and is cut to fit one message. | F-F |
| 5.8 | ↩️ Revert takes back only what that sale sold. The words when a request was decided while an admin was inside its wizard are the true ones. | F-G, F-J |
| 5.9 | The "Possible duplicate" detector leaves out `submittedAt`, `requesterMessageId` and the request id, so it works for the typed sale line and the typed return. | 1.1 |
| 5.10 | A request id on two rows: the gate's append is sent once and looked for after an error; a read-only script lists doubled ids before go-live; the later of two identical rows is closed, not renamed. | F-K |

Fault F-L (the Drive copy of sales bills) is the known follow-up already recorded in `CLAUDE.md`
(OAuth-as-user upload for `driveBackup`); it is not part of this proposal.

---

## 6. Step 3 — transfers, both directions together, and Edit Bale

The first draft locked one direction only (a load waiting for an admin against a new sale) in the
lock's first step. Reproduced on the prototype: a warehouse person logs a load onto a bale that a
waiting sale names (a park is a change of the transfer's own row and never passes the gate); two
waiting requests then name the bale; the stop refuses the SALE, the request that named the bale
first; the admin approves the dispatch; the sale then applies in part. So both directions go in ONE
step, after the sale side:

- a load (`submitForAdminReview`) and an admin's direct dispatch refuse a bale or than a waiting
  sale names, at the two existing `frozenProblem` call sites; the dispatcher's picker draws it
  `🔒`. The check must run under the gate's lock: with the check alone, a sale raise that started 20
  to 80 ms after the load's logging began got through together with the load;
- a load that waits for an admin (stage `admin_review`, never one marked `direct`, in its source
  store) holds against a new sale. This changes TRF-18 decision 6;
- a load of bales and loose thans names its loose thans by row id and the opened bale by number: a
  typed than sale stores each than's own row id, so the two are compared by row id when the ids are
  real ones; for a legacy position id the opened bale is held whole;
- two loads waiting for an admin cannot name one bale;
- a typed transfer ORDER that names bale numbers: its preload card says `9102 is in sale request
  R-…, waiting for approval`. Whether such an order counts as "another request" in the owner's
  words is his decision (rule 8 says an order reserves nothing);
- ✏️ Edit Bale's Send and its approval refuse while a waiting sale names the bale.

A store rename is not a case: nothing on the live bot can raise one (no screen, no typed line); one
line in the spec of a rename door if it is ever built.

---

## 7. The cards

Drawn from the cards the bot draws today, with the new lines added. Names and numbers are examples.

### 7.1 The typed sale line, when some bales are in his own waiting request

```
🧵 Sell Thans — 2 of 29 typed than(s) loaded
From Lagos

📦 6443 · 9031-C · Shade 5 — than 1, 2 · 62 yd
━━━━━━━━━━
2 than · 62 yd · 1 bale(s)

🔒 Not loaded (7) · in your request R-4F72, waiting for approval
 6306 · 6314 · 6290 · 6292 · 6294 · 6296 · 6315

[🔎 Open 6443]
[🔁 Replace R-4F72 with this list]
[✅ Continue with 1B]
[🛒 Edit list]  [➕ Add more]
[❌ Cancel]
```

After `🔁 Replace R-4F72 with this list` the seven bales load, the card says `🔁 This request will
replace R-4F72 when you send it.` and nothing has changed yet.

Held by another person:

```
🔒 Not loaded (2) · in request R-9E9B · Musa · waiting 2h
 6306 · 6314
[🔔 Ask to free these bales]
```

A race between the review card and Submit:

```
⛔ Not sent.
6306 and 6314 are now in request R-9E9B (Musa · waiting 1 min).
One bale goes in one request only. Your cart and bill are kept.
[🔄 Open the list again]  [❌ Cancel]
```

### 7.2 Cancel

```
📋 Request R-4F72
Sale bale · 8B · Lagos
Raised by Abdul · 19-Dec 14:02 · 8d waiting
🛂 Waiting on approval · 0 of 1 signed
[🔔 Remind approvers]  [✖ Cancel this request]
[⬅ Back to list]  [🏠 Menu]
```

```
✖ Cancel R-4F72?
Sale · Lagos · 8B
6306 · 6314 · 6290 · 6292 · 6294 · 6296 · 6315 · 6147
After this the sale is NOT recorded. If the goods left the store, send it again.
The admins will be told. Why?
[Wrong bale]  [Wrong date or seller]
[Sent twice]  [Customer returned the goods]
[⬅ Keep it]
```

```
✖ Cancelled · R-4F72
This sale is not recorded now.
```

The bale numbers are on the confirm card because two of a person's requests can read the same line
(`Sale bale · 8B · Lagos`; the typed door stores no yards).

### 7.3 What every admin gets

```
✖ Abdul cancelled his own request R-4F72
Sale · Lagos · 8B · raised 19-Dec
6306 · 6314 · 6290 · 6292 · 6294 · 6296 · 6315 · 6147
Reason: wrong bale
[📋 Open]
```

A replacement is one message, the new request's ordinary card, headed:

```
🔁 Replaces R-4F72 (raised 19-Dec) · out: 6147 · in: 6443
```

### 7.4 ✅ Approve on one of two waiting requests that share stock

```
⛔ R-F990 cannot be approved yet
It shares 7 bales with R-4F72 (Abdul · waiting 8d).
Only in R-4F72: 6147 · 30 yd
Only in R-F990: 6443 · 62 yd
Compare the two bills. Abdul raised both: ask him which one is right.
[📋 Open R-4F72]  [📋 Open R-F990]
[❌ Reject R-4F72]  [❌ Reject R-F990]
```

When the other one has already started:

```
⛔ R-F990 cannot be approved yet
R-4F72 has already been applied in part.
Approve R-4F72 first. Then reject this one; its seller sends it again.
[📋 Open R-4F72]
```

### 7.5 A sale that can no longer be approved as raised (repair 5.6)

```
⛔ R-F990 cannot be approved as raised
Not on the shelf any more:
 6306 · sold on 21-Dec under R-77AB
 6314 · on the road, transfer 18Dec·02
Reject it; the seller sends it again with what is right.
[📋 Open]  [❌ Reject]
```

---

## 8. Files and size

A private prototype of the lock's core was built on a copy of the live code, to the FIRST draft, by
one reviewer and re-run by a second and by the lead: `specs/HLD-2_prototype_first_draft.patch`
(13 files, 874 lines added, 30 removed; reference only: not reviewed, no tests of its own, and it
carries the first draft's faults behind two switches; do NOT apply it as it is). What it showed:
the owner's case stops at the door (7 bales not loaded, no second row, the admins sent nothing);
two people sending one bale in the same moment, 20 rounds: exactly one request created in 20
(untouched code: both created in 20); a cancel against the admin's last tap, 32 + 20 rounds: none
broken; two overlapping waiting sales approved in the same moment, 10 rounds: neither sold in 10.
The existing suite on it: 6,277 pass / 5 fail as drafted (3 from the stop's placement, 4.7; 2 from
a missing Settings class) and 6,280 / 2 with the stop placed after the own-run recognition; smoke
623 ok / 1 failed (check S29.12, whose stub meets the fail-closed read: about two lines of fixture);
lint 0 errors. The untouched tree: 6,282 pass, smoke 624, lint 0 errors.

- **New:** `src/services/stockHold.js` (identity and claims: `claimsOf`, `conflicts`, `heldIn`,
  `overlapProblem`), a shared card builder, tests.
- **Changed, not ask-first:** `approvalGate.js`, `approvalRegistry.js`, `inventoryService.js`,
  `approvalQueueRepository.js`, `bundleSaleService.js`, `bundleSaleFlow.js`, `sellBaleFlow.js`,
  `snapSaleFlow.js`, `returnBundleFlow.js` and the return tile, `myRequestsFlow.js`,
  `myRequests.js`, `approvalProgress.js`, `approvalCards.js`, `approvalsInboxFlow.js`,
  `saleRestart.js`, `saleRevert.js`, `invoiceService.js`, `duplicateApprovals.js`,
  `consistencySentinel.js`, `settingsRepository.js`, `sheetsClient.js` (a request timeout),
  `docs/BUSINESS_RULES.md`, this spec. Step 3: `transferService.js`, `transferFlow.js`,
  `editBaleFlow.js`, `baleSwitch.js`.
- **Ask-first:** `telegramController.js`, 6 to 10 lines at the Sell Bale raise for its refusal and
  3 to 5 for its receipt's buttons; `approvalEvents.js`, about 45 to 70 lines in five to eight
  places: the stop before the old-request question and the wizard and on a resumed wizard (about
  18), the two failure sites with the true words (about 22), the "Already rejected" answer in
  `handleApprovalCallback` and the "Rejection failed" line, Step 1's write guarded and the wizard
  stopping when its request no longer waits (about 12), the guard and the lock on `handleMarkDone`.
- **Not touched:** `risk/evaluate.js` (no action code, no change of who signs), no sheet column.
- **New Settings key:** `STOCK_HOLD_GUARD` (4.10), with its class in
  `test/unit/repositories/settingsBlankCells.test.js`.

Size, the builder's estimate in production lines: the prototype's 836 lines are a little over half
of the lock and the cancel; left: the card builder about 130, Sell Bundles chips 80 to 110, Sell
Bale chips and the way back 70 to 90, Snap Sale 50 to 70, the approvals file as above, the cancel's
leftovers 45 to 60, Ask to free 40 to 50, the picker cache about 25, Data Health 50 to 70, the
day-one list 70 to 90, the smoke check and fixtures about 35; tests 700 to 1,000. The repairs of
section 5 and step 3 are on top.

Costs to know: one more read of the whole queue per typed line and per Submit; a cancel reads six
sheets for its confirm card and six at the tap; the short cache is for the pickers only, never for
the gate, and is cleared on a raise, a decision, a cancel and (step 3) a park.

---

## 9. The owner's decisions

Asked on 28-Dec-2026, each with the lead's recommendation:

1. **The lock holds for admins too, with no "send anyway".** An admin frees a bale by rejecting the
   other request (or cancelling his own). Consequence: when a bale sits in somebody's waiting
   request and no admin answers, at night for instance, that bale cannot be recorded in a new sale
   until the request is decided or cancelled. Recommended: yes.
2. **A seller may cancel a sale whose goods have left the store,** with the three protections of
   4.5. Recommended: yes (it is the owner's rule of 27-Dec; the 09-Dec proposal had refused it).
3. **When a bale of a request is gone by the time an admin approves it:** refuse the approval and
   ask for a corrected request (recommended, 5.6), or sell the rest as today ("applied only 7 of
   8") with a corrected invoice.
4. **Transfers lock too, both directions, as the step after sales** (section 6). It changes the
   rule that a parked load's bale taken meanwhile is dropped and reported. Recommended: yes.
5. **The two protected files** (`approvalEvents.js`, the main controller) may be changed as listed
   in section 8. Needed.
6. **The order:** the repairs (5), then the lock and the cancel (4), then transfers (6), each
   deployed on his word. Recommended.

Decided by the lead unless the owner says otherwise: the lock is per than where thans are sold ·
two waiting returns of one than are locked the same way · the word is Cancel · old waiting sales
are listed to the admins and cleared before the lock is switched on · a lock never ends by itself
(the nightly lines and 🔔 Ask to free show it) · when Google Sheets cannot be read the sale is not
sent and the seller taps again (4.9) · the switch `STOCK_HOLD_GUARD` with three values.

Your word needed, smaller: whether a typed transfer ORDER that names a bale counts as "another
request" (section 6) · whether today's "already sold to <customer>" reason on a seller's card
should stop naming the customer.

---

## 10. How this was checked

All offline, on copies of the live code, with fake sheets, a fake bot, made-up data, no credentials
and the network closed. **Nothing has run on a phone, on live Telegram or on the live sheet. The
live queue was not read:** which door the two real requests came through, how far apart they were
sent and their stored details are not known.

- **The map (27-Dec):** six investigators (the sale doors; the incident reproduced; the gate, locks
  and caches; what a requester's cancel meets; the owner's rulings; the 09-Dec proposal). The lead
  re-ran the three orders of 1.2, the executor race and a reject inside an open wizard.
- **The first draft** was then attacked by three reviewers (stock safety and races; every door and
  request type; the owner's rules, staff and wording) and built privately by a fourth; a second
  reader tried to refute every finding. **64 findings, 63 confirmed (one of them "plausible, not
  shown"), 1 refuted** (a store rename, which nothing can raise), and 25 further points from the
  second readers. The lock at the gate, the early 🔒, the cancel and the stop all worked in the
  owner's case and under same-moment races. **19 findings were filed as major;** none of them is a
  fault of the lock's principle, all are in what stood around it:
  - the cancel's "nothing was sold" check was narrower than the function it cited (4.5, check 4);
  - the stop "before any action" broke the restart rules and sent admins to reject a sold sale
    (4.7), and the Reject guard it leans on was three steps away (5.1);
  - Replace ended the old request before the new one existed (4.6);
  - a request id on two rows would have held a bale for ever (4.1, 5.10);
  - the one shared lock was held across retried Sheets calls with no time limit (4.3);
  - the transfer side was locked one way, and the earlier request lost (6);
  - two waiting returns credit twice (F-A), a whole-bale sale sells whatever is under the number
    (F-H), Reject closes a half-applied sale (F-C): all on the live bot today;
  - the cards told staff "Nothing was sold" and gave the admins no follow-up (4.5); a blocked
    seller's one button had nothing behind it (4.8); old waiting sales would have held from the
    first minute (4.10); the draft said nothing about what to do today (2).
- **The lead re-ran** after the attack: two waiting returns approved together by one admin (270,000
  credited in 5 of 5), Reject on a half-applied sale (B1, B2, B3), a whole-bale sale after a than
  came back into its bale (ledger 177,000 for 118 yd against an invoice of 132,000 for 88 yd; the
  customer who paid in full reads as owing 45,000), the owner's case on the prototype with every
  card, the same-moment raise (exactly one created in 20), the cancel against the admin's last tap
  (20 rounds, none broken).
- This version has not been attacked again. The repairs of section 5 and the transfer side of
  section 6 are designs on paper: none was prototyped except a 38-line dispatch-side probe.

---

## 11. Build notes

What a build must respect (each was a review finding):

- (a) The lock decides on its own fresh read; a cache is for pickers only. A stale mark must never
  sell or block for long: clear it on a raise, a decision, a cancel and a park; a picker whose read
  fails draws with no marks and never fails.
- (b) Lock order: a request's own lock, then `stock-hold`, then the per-id append lock. Nothing
  inside `stock-hold` takes a request's lock; nothing inside it waits on a retry ladder.
- (c) Every writer of a queue row's status writes only a row it has just read as waiting, built
  from that read, inside `withDetails`; an unclear answer is read back.
- (d) A request that has started (own rows sold on its day, books under its id) is never offered
  Reject, Cancel or Mark as done; ✅ Approve finishes it. "Started" is read on a fresh stock read,
  own rows AND stranded rows.
- (e) No door is switched on before it branches on the refusal; a refusal never clears a cart.
- (f) A text to an employee names a request, its requester and its age: never a customer, a rate
  or an amount; a row with no bale number never prints its row id.
- (g) The cancel is a mode of the reject, so a type cannot be opened to it without its clean-up.
- (h) No test bot that accepts anything: every new screen is tested on the strict bot (4,096
  characters, 64 bytes of callback data, legacy Markdown) and every list of bale numbers is fitted
  with `utils/textBudget`.
- (i) Tests tap the callback the DRAWN keyboard carries.

Tests to write first (they pin today's faults, then turn green with each repair): two overlapping
sales in the three orders of 1.2 on each sale door; two waiting returns approved together (F-A) and
the forgotten twin (F-B); Reject and Mark as done on a sale applied in part and applied in full
(F-C); the invoice of a partly applied sale (F-D); two approvals and one invoice number (F-E); the
long reply (F-F); Revert after a partial sale (F-G, the earlier session's
`saleOverlapIncident.test.js`); a whole-bale sale after a returned than, after `/revert_packages`,
after Edit Bale (F-H); a refused raise on each of the four doors (F-I); a decision inside an open
wizard (F-J); one Submit, two rows (F-K).
