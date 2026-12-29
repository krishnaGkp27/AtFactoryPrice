# RET-9 — a return is credited at the rate its own sale charged

**Status: BUILT 29-Dec-2026, not live.** One line of the main controller waits for the owner's
word (§5), and it must go live together with the rest.

## 1. The fault

A return is credited at the rate on the stock row (Inventory column J, rule 6d / RET-3). The
sale writes its rate there. But the same cell was written again afterwards, on goods that were
already sold:

- **by a later sale** of another than of the same bale (every sale stamped its rate on all rows
  of the bale in that store, sold ones included; carried over from the oldest sale code, noted
  for the owner in `QTA-1_SHEETS_WRITE_QUOTA.md` §6 and never ruled on);
- **by every approved 💲 Update Price** of the design.

Shown to the owner on 29-Dec-2026 with made-up figures: a customer charged 43,500 for one than
was credited 48,000 after a later sale of the same bale, and 54,000 after a price update. It
works both ways: a lower later rate credits too little. The ↩️ Revert of a whole sale read the
same cells, and used the first than's rate for every than of a design.

**The owner's go (29-Dec-2026).** The repair was offered twice: "The fix is to credit the rate of
the original sale, and to stop later changes from touching sold goods", then as the first half of
"Shall I repair the return credit, and then build these three screens in Supply Details →
Warehouse wise?" His answer: "Deploy so that I can test immediately".

Since when: every return approved since 02-Sep-2026 (RET-3), for goods whose cell was written
over between the sale and the return. The live sheet was not read, so the cases are not counted.

## 2. The rule

1. **Goods already sold keep the rate their customer was charged.** No later sale and no price
   update writes the rate cell of a sold than. Update Price changes goods on the shelf and on the
   road only, and says so when it finds none.
2. **A return, and a whole-sale undo, credit what the sale charged.** For a sale approved from now
   on that is the stock row's own cell, and the request says so (`chargedOnRows`). For an older
   sale it is read from the approved sale's record, which never changed.
3. **Today's price is read from goods that are not sold.** Only when nothing unsold has a price
   does the rate of the design's latest sale stand in.

Recorded in `docs/BUSINESS_RULES.md` §6d.

## 3. How it works

**The writers** (`inventoryRepository`): `markThanSold`, `markPackageSold` and `markItemsSold`
write the charged rate in the write that sells the than, and the stamp on the rest of the bale
skips rows already sold; `updatePrice` skips sold rows. They, and the writes that put goods back,
take turns under one lock and decide on a fresh read: a price update, or a second sale of a bale,
worked out on a copy from before a sale wrote over the rate that sale had just charged. So that one
call Google never answers cannot hold them all until a restart, every call to Google Sheets now ends
after two minutes without an answer (`sheetsClient.CALL_TIMEOUT_MS`), as a dropped connection does.

**Sales approved from now on.** When every row a sale took carries exactly the rate its ledger
debit used, the executor saves `chargedOnRows: true` with the rates on the request: the row's own
cell is then the answer. (Not marked: a sale at a rate of 0; one bale number whose thans carry two
designs, which is debited at the first one's rate. A second run of the same request that charges
nothing takes the mark off.)

**Older sales: the look-up** (`services/chargedRate.js`). A stock row does not say which request
sold it.

- *Is it needed:* the cell gives way only when something on record can have written another figure
  over it since that sale: a later sale of the bale, a price update of these goods, or the sale's own
  stamp on a whole bale of two designs. A rate put right by hand on the sheet stands.
- *Which sale:* an approved sale to the row's buyer (any registered spelling), of the row's sale
  day, that names this than: by the row's own `bale_uid`, else by store, bale number and than
  number. A bale number corrected since is followed through the bale history. A rejected request
  that holds real rates had sold and booked its goods first, so it counts too. A sale whose than an
  approved return, or an admin's typed `/revert_packages`, brought back does not: the than was sold
  again since. A sale undone since still answers for the goods its undo left sold.
- *Did it sell it:* a sale writes a line in the bale history (BaleMovements) for every bale it
  sells, moments before its request is closed; a line belongs to the first sale closed after it.
  Where the bale has lines for that buyer and day, a request with none of its own only NAMED the
  than: another had sold it.
- *Which rate:* the one of the design on that line, worked out by the function that priced the
  ledger debit (`getPricePerYard`). The design on the row may have been corrected since.
- *Several sales at several rates name one than* (a sale sent twice, a bale sold in two parts):
  the last one that sold every than it named of the bale sold this one. A later one only named it,
  unless goods of the bale came back in between. No such sale: nothing is guessed.
- **No sale found, no rates on it, or no telling: the stock cell stands, as before.**
- The queue, the bale history, the stock sheet or the customer list cannot be read: nothing is
  guessed. The doors say so and open nothing; the approval moves nothing, gives the card its
  buttons back and tells the requester nothing (`Nothing was returned: the approved sales or the
  bale history could not be read just now. Tap ✅ Approve again in a minute.`).

**Where it is used.** Both doors (the typed `Return …` line and ↩️ Return goods) price the review
card, the confirm card and the request with it. All four return executors read it again before
the first than moves. The whole-sale undo asks it which sale sold each than, so it puts back its own
goods and no other's, at what they were charged.

**Goods sold at 0.** An approved sale can charge nothing. Both doors and the admins' card then say
`Sold at 0`, and the question to the admin who approves first (RET-8) offers `⏭ No credit for these`
first and no older rate. Every admin who signs after that reads `sold at 0` beside the rate that was
typed, and so does the decided record. On a card from before the repair, which priced such goods at
the list price, nothing is credited and the reply says `the sale charged nothing`.

**A refused ledger entry** names who is owed what (`Buyer One is owed 43,500 (1 than, 30 yd)`): the
card of a return raised earlier may show another figure.

**A return raised before the repair** and approved after it carries the old figure on its card.
It is credited at the sale's rate, and the admins are told:
`⚠️ Buyer One: credited 43,500, not the 54,000 the approvals were given for — the sale charged 1,450/yd.`
The decided record in 🛂 Approvals says both figures: `43,500 credited (approved for 54,000)`.

**Prices.** `pricingService.resolveSalePrice` (Check Stock, the typed `Stock …` line, Stock Value,
My Collection) reads unsold rows first; `balePriceOf` gives the bale card and a than added by
✏️ Edit Bale the bale's price, never the rate an earlier than of it was sold at. **Goods that come
back**, and a than added to a bale that is sold out, go on the shelf at today's price
(`pricingService.shelfPriceOf`): the unsold thans of its shade in its bale decide, else the unsold
goods of its design and shade (the price most of them carry: the rest of a bale sold at a special
price says nothing about another bale), else the price of the design when all that is left of it reads
one, else the rate they were sold at.
Before the repair every price update had already rewritten them while they were sold; without this
one old rate on the shelf would have been read as the design's price. The credit is worked out from
the rate the goods were sold at, never from this one.

No sheet, column, Settings key, action code or approval rule changes. `approvalEvents.js` and
`risk/evaluate.js` are not touched.

## 4. What it cannot know

- **Goods sold before 14-Jul-2026.** Their requests carry no rates. The stock cell stands, and it
  may have been written over: check the credit on such a return's card against the invoice.
- **Reports of goods sold earlier.** Cells written over before the repair stay as they are. The
  rate in 📒 Customer Supplies → 🔎 Full details, and in the sale listings of the reports, can still
  be a later one for goods sold before this day. Nothing repairs those cells.
- **Goods sold at no rate** (a sale approved with the rate left at 0). The return no longer picks
  up a list price for them: the admin who approves first is asked for the rate (RET-8).
- **Two older sales that could both have sold a than**, to one buyer on one day at two rates, with
  goods of the bale back in between, or each having sold only part of what it named: the cell stands.
- **An older sale that was closed more than five minutes after it sold** (Google refused the write
  that closes it; or a sale of more than about 100 bales while the bot still sold them one by one, until
  26-Sep-2026). Its history lines are not known as its own and the cell stands, as before the repair.
- **An older sale still waiting because its closing write was refused, or without its line in the
  bale history, beside another sale of the same than to the same buyer on the same day.** The other
  one can answer. In 1,500 dense random histories with a quarter of the closing writes refused, 5 of
  11,772 thans were credited worse than from the cell, and 3,548 rightly where the cell was wrong.
- **Undoing one of two sales that both name a than**, when the records do not say which sold it: the
  than stays sold, is named (`the records do not say which sale sold them, use ↩️ Return goods`) and
  comes back through a return.
- **A renamed store, a buyer spelled in a way no customer carries, a bale whose design was corrected
  on its own and its number after that.** The sale is not found and the cell stands; if an earlier
  sale of the same than to the same buyer on the same day is found, that one answers.
- **A shade that is sold out while the design's other shades are priced apart.** Goods of it that come
  back go on the shelf at the rate they were sold at: a price change found nothing of that shade to
  change, and says so when it changed nothing at all.

## 5. The one line in the main controller (the owner's word needed)

💲 Update Price → a design → a shade shows `Current price` and offers +5 / −5 chips from it.
`showUpdatePriceNudgePicker` takes the LAST row of the design with a price, sold or not. While
every price update rewrote sold rows too, all rows agreed; after the repair the last row can be
an old sale's rate. Asked on 29-Dec-2026. **The repair does not go live without it.** The change,
prepared and tested outside the build (the two lines that take the last price become one):

```js
const currentPrice = pricingService.resolveSalePrice(matches, session.design).price; // RET-9 — goods not sold decide
```

## 6. In the same deploy: faults found on the way

Each is older than this repair and has its own commit and tests.

- **FIX-RETURNBOOKS — a refused write no longer costs the customer the credit.** A return puts
  the thans back one write at a time, then writes a Transactions row, then books the credit. A
  write Google refused on the way threw the approval away: the thans already back stayed on the
  shelf, the next Approve skipped them as "not sold", and nobody was credited. Now whatever came
  back is credited; the rest is named (`8801/3+4 (not saved, send another return for them)`);
  a refused Transactions row is listed for posting by hand. Refused at the very first than,
  nothing has moved and the request waits, as before. When Google cannot be reached until the end, so
  that the request itself is not closed either, the message to the approving admin names who is still
  owed what (`Buyer One is owed 130,500 (3 thans, 90 yd)`) and says that ❌ Reject closes it. The same for ↩️ Revert this sale, whose
  refused reversal was passed over in silence. A write whose ANSWER was lost may have landed: the
  rows are read again before it counts as failed (`inventoryRepository.putBack`), else the goods were
  on the shelf with nobody credited and no return could name them; a ledger entry is looked for by its
  own id (`ledgerRepository.append`), else it was named as missing and credited twice. (Putting the thans back in ONE
  write, as a sale does since QTA-1, is still owed.)
- **FIX-REVERTGOODS — undoing a sale puts back only that sale's own goods.** A bale can leave in two
  parts, one than to one customer and the rest to another. ↩️ Revert this sale on the second put the
  first customer's than back too, credited to the wrong statement. A than another sale sold, to somebody
  else or to the same customer on the same day, now stays sold and is named (`8801/1+2 (sold by another
  sale)`); on a number that sits on bales of two containers the item's own row goes back. Goods it
  cannot find sold are named instead of passed over, and when the approved sales or the customers cannot
  be read nothing is undone.
- **FIX-HALFBOOKED — a sale finished by a second Approve is debited once, at its rates.** A bundle sale
  waits with a placeholder rate of 0. When its first run stopped before the ledger, the second
  Approve debited the customer at that 0. It now writes the missing entries at the rates the first run
  stamped on the rows it sold, and only for its own goods: a bale of the list that another sale of the
  same customer and day sold is on that sale's books.
- **FIX-COVERSROW — a than is not sold twice because its label changed.** A sale approved again
  takes back the thans its own stopped run had sold and leaves another sale's. After a corrected
  bale number or a renamed store it took the other sale's than for its own, and charged it again; so it
  did with goods an undo had left sold. The other way round, goods that came back and were sold again
  the same day were refused as "a duplicate" and never booked.
- **FIX-LASTPAID — the "last paid" chip.** RET-8 gave the admin who enters a missing rate a chip
  with the rate this customer last paid. It never appeared: the step asked a module for a function
  under the wrong name, and the tests had put their stand-in at that same wrong name.
- **FIX-DAILYRUN — once a day means once a day.** The attendance reminder, the morning digest, the
  evening expense report and Data Health kept "sent today" in memory only, so a restart after their
  hour sent them again (29-Dec: five employees got the morning's reminder a second time at 18:22).
  A pass that reached somebody is now also recorded in Postgres `job_runs` (`services/dailyRun`);
  one that Telegram refused, or that had nothing to say yet, is not, so a restart tries it. The
  Monday cold-customer alert (`server.js`) had the same fault. Without a database, or with one that
  does not answer in ten seconds, they go by memory, as before.

## 7. Checks

- **Tests:** everything offline. `test/helpers/saleWorld.js` runs the real controller, executors and
  repositories over in-memory sheets: sales by all four doors, returns by both doors, two admins,
  the ledger's debits and credits captured. Each repair's tests were run against the code before it
  and fail there.
- **Random histories** (`test/characterization/returnRateHistories.test.js`; `RET9_HISTORIES=2000`
  for a long run): sales, sales sent twice, partial returns, resales, corrected bale numbers and
  designs, reverts and price updates in random order, each credit compared with what the ledger was
  debited for that than, and each undone sale checked for goods another sale sold. 7,200 histories,
  half as the bot works from now on, half with the cells of sold goods written over at random, as until
  this day: every credit right; for about 1% no answer is on record and the cell stood; about 1,000
  undos, a third of them beside another sale of the same bale, buyer and day, left 27 thans they could
  not tell and named them.
- **Independent review, first round:** four readers with a second reader each on the first build (36
  points, all confirmed). The first look-up could credit a wrong rate where the live bot is right: a
  design corrected since the sale, a sale that only named a than, one number on two bales. It was
  rewritten; every point is closed with a test or listed in §4 and §9.
- **Second round, on the finished build:** four readers with a second reader each (33 points, six
  major, all in rare cases of two sales to one customer on one day, for goods sold before the repair or
  a sale stopped half way): the cell overruled by an earlier sale's rate, goods of his other sale put
  back by an undo or charged again by a second Approve. Each is closed with a test or listed in §4.
  Their own random programs, which the build does not hold, were run on the result: 1,500 histories a
  world, written by the live code and by the new one.
- **Planted faults:** about 300 single faults in the lines changed since the first round, to test the
  tests; a test was written for each one that could change an outcome.
- **Not run:** a phone, live Telegram, the live sheet.

## 8. The owner's live check

1. Until it is live: before approving a return, compare the credit on its card with what the
   customer was charged. (The deploy goes out between midnight and 09:00 Lagos: the day's messages are
   on record only from their first pass under this version.)
2. After the deploy: pick a bale of which two thans were sold at two different rates (or sell one
   than, then approve a price update for that design). Type `Return <bale>/<than>` for the first
   one: the card's credit must be the rate of THAT sale.
3. Approve it with two admins: the customer's statement moves by the same figure.
4. 💲 Update Price for a design that has sold goods: `Current price` reads the price of what is on
   the shelf.

## 9. Not done

- **Returns already credited at a wrong rate** (since 02-Sep-2026) are not listed or corrected.
  A read-only list can be made from the approved returns and the sales behind them; correcting a
  customer's ledger needs the owner's word case by case.
- **Cells written over earlier** are not repaired (the sale's rate is on record for goods sold
  since 14-Jul-2026, so a one-time script could; it writes to the sheet, so it needs his word).
- `scripts/list-uncredited-returns.js` prices past returns from today's cells and does not know
  the typed return's ledger entries.
- Older faults met and left: the invoice prints 0 for a design whose rate was typed in another
  letter case (`invoiceService.rateFor`); a return that was applied but could not be marked approved
  stays waiting until an admin rejects it (a sale has ✅ Mark as done; the message says so); a sale's
  rate is also stamped on an unsold bale of another container with the same number;
  a whole-bale sale approved twice after its bale's number was corrected is still matched by the old
  number (it names no row).
- The OTHER signer of a return whose booked credit differs from the card is not told; the approving
  admin and the decided record are.
