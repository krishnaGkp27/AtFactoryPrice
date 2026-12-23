# RATE-3 — ✏️ Change rate and ↩️ Revert sale, under the invoice message

Status: **PROPOSAL, 22-Dec-2026. Nothing is built.** It waits for the owner's
word on section 9. The sale that started it is settled: he reverted it on
22-Dec and it was sold again and approved on 23-Dec. His "I have done with it.
Thank you." (23-Dec) closes that sale; it is not a go for this build. Written against the live code `62a8b7a0`; a build starts
from `origin/main`, not from the session branch.

Owner, 22-Dec-2026, with a screenshot of the message a sale approval ends
with (INV-2026-0142, `Paid 0`): *"In a hurry, I have made a mistake in giving
the rate for this particular sale. Can you make a feature giving an give me an
option to change the rate or to revert the sale. Let me know to proposal
before implementation."*

## 1. What exists today (read in the code and run offline)

- **Changing the rate of an approved sale: nothing.** No door, no request
  type. `invoicesRepository.updateStatus` exists and nobody calls it; the
  invoice page and the PDF never read the status, so an invoice can be neither
  corrected nor cancelled.
- **Reverting a sale: exists** (REV-1, 🛂 Approvals → ✅❌ Decided → the sale
  → ↩️ Revert this sale, two admins). Right for the plain case (approved in
  full, nothing paid, nothing returned, bales touched by nobody else). Wrong,
  and still `Changes applied.`, in these cases (22 runs of the real code):
  it un-sells every sold than of a whole-bale item, whoever bought it; it
  credits the price the stock sheet holds that day, not what was charged; a
  sale applied only in part is reverted as if complete (HLD-1); goods returned
  and sold on are un-sold from the new buyer; a failed credit is swallowed; it
  is up to three writes a than and cannot be resumed; an old waiting revert
  undoes a corrected re-sale. In every case the invoice and its link stay
  live, the seller's card still reads `ready to dispatch`, and the customer's
  goods page shows a return they never made.
- **The invoice message** goes to the approving admin and to the person who
  raised the sale (`invoiceService.deliver`), without buttons, and its message
  id is dropped. So a message already sent can never get buttons.
- **No card shows the typed rate or the total before the sale is booked**
  (Steps 3 to 5 of the wizard). A typed pair is read with `parseFloat`
  (`9045:1,500` becomes 1), a design code that is not in the sale is taken
  without a word, and a design left out is charged the FIRST rate while the
  invoice prints nothing for it.

From the owner's own exports (counts only): 309 approved sales, 289 with one
design; 46 with money entered, 11 of them paid in full; no invoice multiplier
in use; **no sale was ever reverted**; 7 of 197 bundle sales name a than that
an approved return also names. **One real case of the last fault above:
R-B5CE (20-Oct-2026), designs 9037, 202/201 and 408/204, typed `201/202:3800`.
By the code 202/201 (398 yd) was charged 3,750 instead of 3,800, 19,900 less,
and its invoice has no amount for that design.** Not checked on the live
sheets.

## 2. The principle

**After a rate change every record reads as if the right rate had been typed
when the sale was approved. After a revert every record reads as if the sale
had never been entered.** The request itself keeps the old figures, who asked,
who approved and when.

What follows from it, and makes the build simpler than the first draft:

- The corrected invoice lists what the sale sold, like any other invoice.
  Goods returned since stay on the paper and are a credit on the account, as
  today. (The first draft took them off the paper; dropped.)
- A return of these goods is credited at the right rate too: the account ends
  at right rate × yards still with the customer, whatever the return had
  credited.
- The approval applies the RATE, on fresh reads, to the sale as it is at that
  moment. Goods that came back while the request waited do not refuse it.
- The change reads what the account really holds for the sale and brings it to
  the right figure. So a design that was charged at another design's rate
  (R-B5CE), booked at 0, or whose charge failed at approval ends right as
  well; an unreadable ledger refuses.
- The account and the paper do not need the stock rows. A than that cannot be
  found (hand edit, moved, renumbered) never blocks the change; it is named,
  and only its price cell stays.

## 3. The screens (asserted word for word in the tests)

Made-up sale. Admins of Railway `ADMIN_IDS` only, in their own private chat.

**Under every invoice message sent to an admin after the build**
```
🧾 INV-2026-0001 — BUYER ONE
Total 45,000 · Paid 0 · Balance 45,000
🔗 Live copy: …
Forward this PDF (or the link) to the customer on WhatsApp.

[✏️ Change rate]  [↩️ Revert sale]
```
A seller's copy has no buttons. The same two buttons, and `🧾 Send the invoice
again`, stand on the sale's card in 📈 Sales Browser and on its record in
✅❌ Decided (whose rows gain customer, invoice number and total: five sales of
one day read alike today).

**Change rate, one design**
```
✏️ Change rate · INV-2026-0001
BUYER ONE · 9006 · 300 yd

Booked at 150/yd = 45,000
Last paid by BUYER ONE: 1,450/yd

Type the right rate per yard.

[1,450/yd]  [✖ Not now]
```

**Several designs** (the rate stands on the chip: the owner's own sketch of
24-Nov; no typed list is advertised)
```
✏️ Change rate · INV-2026-0002
BUYER ONE · Total 464,400

Tap the rate that is wrong.

[9006 · 1,450]  [9045 · 120]
[44200 · 95]
[✖ Not now]
```

**Check**
```
✏️ Check the new rate · INV-2026-0001
BUYER ONE

9006 · 300 yd · 150 → 1,500/yd
Total 45,000 → 450,000
Outstanding 62,000 → 467,000

[✅ Send for approval]
[✏️ Type again]  [✖ Not now]
```
Lines that print only when true: `60 yd came back: their credit moves to the
new rate too.` · `Also on the shelf: 2 thans 150 → 1,500/yd` · `502/1+2, sold
earlier: back to 1,300/yd` · `Paid 5,000 stays.` · `The invoice also listed
9045, 150 yd: not sold, comes off.` · `This sale has no invoice.` The
Outstanding line is left out when it says the same as the Total line.

**Sent**
```
⏳ Rate change sent · R-9A04
9006 · 150 → 1,500/yd

Nothing changes until another admin approves.
Abdul was told not to send the invoice yet.

[🔔 Remind approvers]  [↩️ Take it back]
```
The person who raised the sale: `⏸ Do not send INV-2026-0001 to BUYER ONE
yet. A corrected invoice is coming.`

**The other admin** (message, 🛂 Approvals and reminder; the sale's bill opens
from 🛂 Approvals)
```
🔔 Approval required · R-9A04
From: Krishna

✏️ Rate change · INV-2026-0001
BUYER ONE

9006 · 300 yd · 150 → 1,500/yd
Total 45,000 → 450,000
Last paid by BUYER ONE: 1,450/yd

[✅ Approve]  [❌ Reject]
```

**After the approval**, to both admins and the person who raised the sale
```
🧾 INV-2026-0001 — BUYER ONE · CORRECTED
Total 450,000 · Paid 0 · Balance 450,000
🔗 Live copy: (the same link)
This replaces the earlier PDF. Forward this one.
```
The caption of the earlier copies becomes `❌ INV-2026-0001 — BUYER ONE ·
REPLACED` / `Do not send this copy.` (sales approved after the build).

**Rejected** releases nothing. Both admins: `❌ Rejected. INV-2026-0001 is
still on hold.` `[✏️ Change rate] [↩️ Revert sale] [✅ The old rate is right]`.
Only the last button tells the seller to go on.

**Revert**
```
↩️ Revert this sale? · INV-2026-0001
BUYER ONE · 20-Dec-2026

Back on the shelf: 2B · 300 yd · Kano office
Taken off the account: 45,000
The invoice and its link will read CANCELLED.

Only when the goods are in the store.

[↩️ Send for approval]
[✏️ Only the rate is wrong]  [✖ Not now]
```
With money on the sale: `Paid with this sale: 5,000 · Cash.` and two send
buttons, `[↩️ Send · the 5,000 stays on the account]` and `[↩️ Send · the
5,000 will be entered again]`. The second is a book correction, never a
refund: money leaving the business stays with the finance phone (rule 13).
The other admin's card carries the same facts and the line about the store.
The seller and the store are told to hold (`⏸ Hold these goods at Kano office:
501, 502/3+4.`, no customer named to the store), then the outcome.

**What the customer sees.** Corrected: the invoice with the right figures and
one small grey line under the status, `Corrected 2026-12-22 · replaces the
earlier copy of this invoice`. Cancelled: `CANCELLED · 2026-12-22` / `This
invoice is cancelled. Nothing is due on it.` / `Please ignore any earlier copy
of it.`, no goods, no amounts. The day is written as the paper writes its
other days. Drawings were sent to the owner with the proposal (INV-1 decision
4: the owner confirms a template before it is built). Nothing changes on an
invoice that was never corrected.

## 4. Rules of the rate change

1. Two different admins of `ADMIN_IDS`: one asks, another approves (rule 13,
   14-Aug: every financially related action is dual-admin). New request type
   `correct_sale_rate`.
2. One open change per sale: while a rate change or a revert of a sale waits,
   another one is refused, whoever asks, and the refusal shows the waiting
   request's own buttons. The check and the raise run under one lock per sale.
3. The asker may take their own request back until somebody decides it.
4. Up to 90 days after the sale (as far as 📈 Sales Browser reaches).
5. Same invoice number, same link, same frozen multiplier. The Invoices row is
   rewritten; its `status` cell reads `corrected 2026-12-22 R-9A04`; the
   earlier lines and totals are kept on the approved request. **No new sheet
   column.**
6. Money received with the sale is not touched, except when the sale was
   entered as paid in full (paid = the first total): then the card asks what
   was really paid (`450,000, in full` · `45,000` · `✏️ Another amount`),
   prints what was recorded since and the balance each answer leads to.
   The pair is read from the ledger, never from the request: a payment that
   was never booked is said so.
7. The stock sheet's price follows on this sale's thans and on unsold thans of
   the same bales that still carry the wrong rate. A than of another buyer
   that this sale had overwritten goes back to the rate of its own sale; one
   whose sale is not found is named. All of it is on both admins' cards.
8. When the account is right and only the paper is wrong, typing the booked
   rate offers `🧾 Correct the invoice only` (same two admins, no ledger row).
9. The statement line names no rate: `Sale: INV-2026-0001 corrected, 300 yds
   9006, to BUYER ONE`. (With a multiplier in use a rate there would give the
   factor away; rule 17.)

## 5. Rules of the revert

1. Only thans this sale sold, still sold to this customer: found by row id,
   buyer and day, never by bale number alone. A later sale that really took
   the than keeps it.
2. Credited exactly what was charged, whatever the stock sheet's price says
   today. Goods already returned are not credited twice; a return that had
   credited another amount is put right.
3. What cannot be placed is left, named on the card BEFORE it is sent, stays
   charged and stays on the invoice (the owner's rule of 03-Dec for renumbered
   bales, kept; the first draft refused the whole revert).
4. Offered 7 days, as today (`APPROVALS_DECIDED_DAYS`). Later the button says
   how old the sale is and prints the typed line for goods that came back.
5. The invoice is cancelled: `status` `cancelled 2026-12-22 R-…`; the number
   is never reused (INV-1 §6a).
6. Logged as `correction`, not `return`: the customer's page then shows
   neither the sale nor a return they never made.
7. Goods of other buyers that the wrong sale had overwritten are put right as
   in section 4.7.
8. A revert request raised before this build carries no figures: its approval
   is refused with a sentence, ask again from the sale.

This closes the revert hazard of HLD-1 (R-E767) and is that proposal's step 1
as far as a revert needs it.

## 6. The mistake itself: show the total before the sale is booked

The payment card (Step 3) gains one line per design and, with several, the
total; `⬅ Change rate` is already on it:
```
📋 Confirm sale — R-20E0
👤 BUYER ONE
9006 · 300 yd × 150 = 45,000

Step 3 — Payment mode: …
```
At Step 2 a pair is read whole (`9045:1,500` is 1,500); a code that is not in
the sale is refused by name; a design left out is asked for, never charged the
first rate. This is the only part that needs `src/events/approvalEvents.js`.
The name on Steps 3 and 5 is escaped in the same change (a `_` in a buyer's
name makes Telegram refuse the card today; no present buyer has one).

## 7. Goods already sold keep their own rate

Today a sale stamps its rate on every row of that bale number in the store,
sold ones included, and 💲 Update Price rewrites sold rows as well
(`inventoryRepository.markItemsSold` 440-458, `updatePrice` 1186-1205; the
ruling has been owed since QTA-1 §6). A later return is then credited at a
rate the customer never paid. New: both change only goods still on the shelf.
In 500 random chains of sales, returns, changes and reverts, 28 accounts ended
wrong without this and 0 with it, so it belongs to the first release.

## 8. What the approval writes

One `sheetsClient.atomicWrite`, saved whole or not at all, with the request's
own mark (the pattern of the bale switch): the ledger row per changed design,
the price cells, the Invoices row, the Transactions rate cell when it was the
first design's, the sale's own record (so the next `last paid` chip is right),
the audit line. An unclear answer is read back from the mark; a second Approve
changes nothing; a written change cannot be rejected. Then the messages: sent
first, reported from what really arrived (`Sent to Krishna and Musa. It did
not reach Abdul: forward it to him.`), and finished by the hourly job after a
restart. No Transactions log row and no history column: the approved request is
the record.

## 9. The owner's word

| # | Question | Recommended |
|---|---|---|
| 1 | A rate change takes two admins, one asks and another approves | Yes (his rule of 14-Aug) |
| 2 | The customer's paper as drawn: same number and link, one small grey line; a reverted sale reads CANCELLED | Yes |
| 3 | Goods already sold keep their own rate (section 7) | Yes |
| 4 | The total shown before a sale is booked (section 6) | Yes |

Decided by the agent, say if different: money received stays, asked only for a
sale entered as paid in full · take back your own request · 90 days for a
rate, 7 for a revert · the unsold rest of an opened bale takes the corrected
rate · the seller and the store are told to hold on one admin's word · the
person who raised the sale is told only while their Users row is active ·
an invoice printed with a multiplier says `The paper prints this rate
converted. Type it as it was booked.` (the factor is not named).

**Rules of his that change:** 17 / INV-1 (an invoice is frozen at issue: from
then on it changes only through an approved correction) · 6d (`correction` had
no approval; an approved revert is logged as one) · 21 (one open change per
sale is refused, whoever asks; the revert also stands under the invoice) · 6d
RET-8 (an entered rate never replaces a recorded one: except through this
door). A new section of BUSINESS_RULES is written with the build. Rule 1b:
the door never picks a bale by its number; it follows the rows of the sale,
through `baleRenumber.resolver` when a number or a sale was corrected since.

## 10. Build order and files

Two releases, each tested, reviewed and deployed on its own word: **first the
rate change with sections 6 and 7** (enough for INV-2026-0142 and R-B5CE),
**then the revert**.

Ask-first files: `src/risk/evaluate.js` (`correct_sale_rate` in three lists and
one label) · `src/controllers/telegramController.js` (five lines that hand a
typed number to the open step) · `src/events/approvalEvents.js` (section 6
only). No schema change. The buttons ride `abx:`, which already leads into a
free file.

New: `services/saleGoods.js` (what a sale sold, what is left, what was
charged), `services/saleRateCorrection.js`, `flows/saleFixFlow.js`,
`services/saleFixCards.js`, `services/saleFixNotice.js`. Changed:
`saleRevert.js`, `inventoryService.js`, `inventoryRepository.js`,
`ledgerRepository.js`, `transactionsRepository.js`, `invoicesRepository.js`,
`invoiceService.js`, `invoiceWebController.js`, `approvalsInboxFlow.js`,
`salesBrowserFlow.js` (its total comes from the invoice), `approvalCards.js`,
`approvalRegistry.js`, `scripts/stock-writers-scan.js`.

## 11. What the build must respect (from three reviews of the first draft)

A throwaway prototype was run through the real controller, then attacked by
three reviewers (money, his rules, screens and failures): 64 points, 20
serious. Those not already answered above:

1. A Send button carries the rate its card shows; only the newest step card
   answers. (A card reading 1,500 booked 1,450.)
2. `Sent` is said only after the row is saved; the request id is minted once
   and reused on a retry; a failed write says `Not sent`.
3. A number typed while a sale's approval also waits for a rate is never
   guessed: `1,500 for which? [INV-2026-0001 9006] [R-1DEC 9045]`. After a
   restart or 30 minutes a late number answers `The rate step had closed.` with
   the button, never a bale look-up.
4. A number that is one of the sale's own design codes is not a rate.
   `1500/yd`, `1,500` and `3.20` are read; three decimals and words are not.
5. `Not now` removes its own card. `✏️ Only the rate is wrong` turns the
   revert question itself into the rate step.
6. A refusal always carries a button; an edit Telegram refuses draws a new
   message.
7. The balance is worked out when a card is drawn, never stored on the
   request; the second admin's card shows none.
8. A return that covers goods of several sales in one ledger row is split by
   the rates the return itself stored; if they do not add up to the row, the
   change is refused and names the return.
9. Two sales of one bale to one customer on one day, one through 💰 Sell Bale
   (whose item holds no yards): `not known` is never read as `all of it`; the
   sale's own ledger row says how many yards it charged.
10. A payment taken by the old rule into Cash is reversed in Cash (the pair
    itself), and a bank payment keeps its account in column L.
11. One sheet read per tap, reused inside the step; fresh reads at Send and at
    approval only.
12. One lock shared by sales, returns, price updates, changes and reverts, in
    the bale switch's order; a bale held by a waiting switch or sale
    correction refuses, as today.
13. `The corrected invoice was sent` is printed only when it was; a sale whose
    invoice was never written gets one at the right rate.
14. Tests of 25 existing files or cases change on purpose (17 of them raise a
    revert without figures); `saleOverlapIncident.test.js` has the revert
    fault pinned and is turned round.
15. **The one revert made before this build** (the owner's own, 22-Dec-2026;
    his ApprovalQueue export of that day holds no earlier one). Its history
    rows read `Kind return · Ref <customer> · User <who asked>`: nothing in
    them names the sale, so no reader can tell them from goods that really
    came back. The customer's 📒 Supply Ledger therefore lists a return of 79
    thans, and when the second sale carries the first one's date it shows the
    customer holding 79 thans too few (run offline on the live code, 23-Dec:
    10 thans supplied, reverted, sold again on the same date reads `Net with
    customer: 0 thans`; dated another day the net is right). Display only:
    stock, account and invoice do not read it. Release 2 brings a small
    owner-run script, dry run first, that finds those rows by the approved
    revert request (the sale's bales, the minutes of its approval) and turns
    their Kind into the correction kind the new revert writes.

## 12. Found on the way, not part of this

- 💰 Sell Bale sells every bale of that number in the store, another design
  and container included, and bills both (run on the live code). On the
  19-Dec snapshot no store holds two bales with one number, so it cannot
  happen on present stock.
- The trial balance counts a returned or reverted sale as revenue; left as it
  is by rule 17 (R5a), so a rate corrected downwards stays too high there.
- The customer's web statement leaves out every `Return:` line.
- `Balance <customer>` reads the Customers sheet cell, which no sale raises;
  `Ledger <customer>` is the account.
- Two sales approved in the same moment can get one invoice number.

## 13. How this was checked

The live revert, the booking of a sale and the invoice were run offline on an
untouched copy of the live code (made-up buyers, no network). The first draft
was prototyped and reviewed as above. **This corrected version has not been
run again**; the build starts with its own tests. Not checked: live Telegram,
the live sheets, the sale of the screenshot.
