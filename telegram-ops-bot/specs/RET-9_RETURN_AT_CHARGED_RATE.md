# RET-9 — a return is credited at the rate its own sale charged

**Status: BUILT 29 and 30-Dec-2026, not live.** One line of the main controller waits for the owner's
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
call Google never answers cannot hold them all until a restart, a call to Google Sheets without an
answer is given up after 200 seconds, the sign-in too (`sheetsClient.CALL_TIMEOUT_MS`; Google ends a
request itself after 180). Google's library sends a read, and the write of a single row, up to three
times: such a call ends after about ten minutes at the latest, and the admin reads `Google Sheets did
not answer`. Goods put back and ledger entries are looked for on the sheet after that (§6), so the
longest wait there is about twenty minutes and about thirteen, and the admin reads `Google did not say
whether …`.

**Sales approved from now on.** When every row a sale took carries exactly the rate its ledger
debit used, the executor saves `chargedOnRows: true` with the rates on the request: the row's own
cell is then the answer. (Not marked: a sale at a rate of 0; one bale number whose thans carry two
designs, which is debited at the first one's rate. A second run of the same request that charges
nothing takes the mark off.)

**Older sales: the look-up** (`services/chargedRate.js`). A stock row does not say which request
sold it.

- *Is it needed:* the cell gives way only when its row was written again after that sale was closed.
  Every sale and every price update that wrote over sold goods also wrote the row's own time stamp
  (Inventory P), so the row says it by itself, whatever is missing on record (but for the seconds
  between a sale's stock write and its closing write, §4). Two more cases give way:
  another sale of the bale ran before this one was closed (two approvals at once), and the sale's own
  stamp on a whole bale of two designs. A rate put right by hand on the sheet leaves the stamp as it
  was and stands, until the bot writes that row for another reason (a corrected number or design, a
  renamed store): from then on the sale's rate is credited.
- *Which sale:* an approved sale to the row's buyer (any registered spelling), of the row's sale
  day, that names this than: by the row's own `bale_uid`, else by store, bale number and than
  number. A bale number corrected since is followed through the bale history. A rejected request
  that holds real rates had sold and booked its goods first, so it counts too. A sale whose than came
  back since does not: the than was sold again.
- *What came back:* a return, and an undo, list on their own request the thans they really brought
  back (`actionJSON.cameBack`, in the one write that closes the request): each by its own id, or by
  its container when the row has none, because one number can sit on two bales of a store. A than on
  that list that reads sold was written again since; one that was not is the other bale's. A return from before this
  repair only names its thans; one of them counts as back when its row was written again after that
  return. An undo from before it undid the whole sale. An admin's typed `/revert_packages` is read
  from the bale history. A sale undone in part still answers for the goods its undo left sold.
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
the list price, nothing is credited and the reply says `the sale charged nothing`. Goods sold at 0 and
goods with no rate on record can be on one return: the question then keeps the rate this customer last
paid as its first chip, for both, and says how many were sold at 0; the employee's own card counts both
as `without a rate`.

**A rate per yard is printed only when every than carries it.** Thans sold at two rates read
`132,000 (90 yds, at the rates charged)`: their average is a figure nobody was charged.

**A refused ledger entry** names who is owed what (`Buyer One is owed 43,500 (1 than, 30 yd)`): the
card of a return raised earlier may show another figure.

**A return raised before the repair** and approved after it carries the old figure on its card.
It is credited at the sale's rate, and the approving admin is told:
`⚠️ Buyer One: credited 43,500, not the 54,000 the approvals were given for — the sale charged 1,450/yd.`
The decided record in 🛂 Approvals says both figures: `43,500 credited (approved for 54,000)`.

**Prices.** `pricingService.resolveSalePrice` (Check Stock, the typed `Stock …` line, Stock Value,
My Collection) reads unsold rows first, and so does the bale card (`balePriceOf`); the card of a bale
that is sold out shows the rate it was sold at. **Goods that come back**, and a than added by ✏️ Edit
Bale, go on the shelf at today's price (`pricingService.shelfPriceOf`), the first of these that answers:

1. what the unsold thans of its shade in its own bale carry;
2. the last price approved for its design and shade since it came into stock (💲 Update Price finds
   nothing to change on the sheet while a shade is sold out; this is where its price then comes from);
3. what most unsold goods of its design and shade carry;
4. the rate it was sold at.

Before the repair every price update had already rewritten such goods while they were sold; without
this one old rate on the shelf would have been read as the design's price. Nobody is charged or
credited from this price: a sale takes the rate typed at its approval, a credit the rate charged.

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
- **A sale that was closed more than five minutes after it sold, or still waits because Google refused
  the write that closes it** (or a sale of more than about 100 bales while the bot still sold them one by
  one, until 26-Sep-2026). Its history lines are not known as its own. For an older sale the cell stands,
  as before the repair. An undo does not know its goods either: undoing it names them as `sold by another
  sale` when another sale to the same buyer on the same day names them too (bring them back with
  ↩️ Return goods), and undoing that other sale can put them back with its own, as before the repair.
- **An older sale still waiting because its closing write was refused, or without its line in the
  bale history, beside another sale of the same than to the same buyer on the same day.** The other
  one can answer. In 1,500 dense random histories with a quarter of the closing writes refused, 5 of
  11,772 thans were credited worse than from the cell, and 3,545 rightly where the cell was wrong; with
  history lines refused instead, 3 of 12,107 and 5,453.
- **An older sale of one than (📸 Snap Sale, the single-than door) whose second write, the rate on the
  row, Google refused.** The row kept the price on the shelf, and the credit is that price, as before
  the repair: it cannot be told from a rate put right by hand.
- **A return from before the repair that named a than and left it** (it was somebody else's by then).
  When that than's row was written again later, the than counts as back and the cell stands, as before.
- **A sale stopped by an outage before any of its books were written, whose goods another sale of the
  same customer and day named without selling them.** Approved again it is refused as `a duplicate`,
  as before the repair: the goods read sold and are on no statement. Reject it, bring them back by hand
  and sell them under a fresh request. Where the other sale names only some thans of a whole bale, the
  rest is sold and booked, and each than left is named in the reply.
- **A half-booked sale of which two designs or more are missing on the ledger, after its goods came
  back.** Nothing is guessed: the admin is told how many yards the request sold and what to compare.
- **Undoing one of two sales that both name a than**, when the records do not say which sold it: the
  than stays sold, is named (`the records do not say which sale sold them: if they came back, use ↩️ Return goods`) and
  comes back through a return.
- **A renamed store, a buyer spelled in a way no customer carries, a bale whose design was corrected
  on its own and its number after that.** The sale is not found and the cell stands; if an earlier
  sale of the same than to the same buyer on the same day is found, that one answers.
- **A price that was never approved in the bot.** A shade sold out, with no 💲 Update Price for it since
  its goods came in, comes back at the rate it was sold at. Where an opened bale of the shade is left that
  a customer bought from at a special price, that price is on the rest of its bale, and goods of the shade
  come back at it. The credit is not touched by either.
- **An older sale and a price update approved within the same seconds**, between the sale's stock write and
  its closing write. The row is then not known to have been written again, and the cell stands.
- **A return of so many thans that its list does not fit the request's cell.** It is kept without the
  list and read by the thans it names, as one from before the repair.
- **A sale stopped by an outage from the ledger on, whose goods all came back and were sold to somebody
  else, or to the same customer on another day, before it is approved again.** The card says `already sold
  or gone` and offers `✅ Mark as done` or `❌ Reject`; that its debit is missing is not said, as before the
  repair. While such goods are back on the shelf, the waiting sale's card also reads like a fresh one.
- **A return the admin closed with ❌ Reject after a full outage, as the message says.** Later steps do not
  know its goods came back. If they are sold to the same customer again the same day and THAT sale stops
  before its books, approving it again answers `a duplicate`: reject it, bring the goods back and sell again.
- **One number on two bales of one store, whose rows have no id of their own.** A sale names their thans by
  number alone, so which bale it sold is known only from what came back since. When thans of both went to
  one customer with one sale day, and a return or a sale that stopped half way lies in between, a than can
  be refused by name as `a duplicate` though this sale took it, or be credited at his other sale's rate. The
  bot of before this repair mixes such goods up far more often.
- **A return, or an undo, that needed two Approves**, because Google refused the rest of its goods and its
  closing write in the same minute. Its list holds what the second run brought back. If a than of the first
  run is sold to the same customer again with the same sale day and THAT sale stops before its books,
  approving it again answers `a duplicate`: reject it, bring the goods back and sell again. The same for a
  than sold to him again while the return that brought it back was still running.
- **A write Google carries out seconds after it answered `busy`** can be on the ledger twice, as before.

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
  a refused Transactions row or credit is listed for posting by hand. Refused at the very first than,
  nothing has moved and the request waits, as before. When Google cannot be reached until the end, so
  that the request itself is not closed either, the message to the approving admin names who is still
  owed what (`Buyer One is owed 130,500 (3 thans, 90 yd)`) and says that ❌ Reject closes it: never
  ✅ Approve again, because by then the goods can be sold to the same customer once more and a second run
  would bring those back. The same for ↩️ Revert this sale, whose refused reversal was passed over in
  silence. (Putting the thans back in ONE write, as a sale does since QTA-1, is still owed.)
  - *A write whose ANSWER was lost* may have landed. The sheet is looked at again, at once and after 2, 7
    and 22 seconds (`sheetsClient.lookAgain`; it gives up after a minute): "it is there" counts at once,
    "it is not there" only from the last look, because a write can land a moment after its connection was
    cut. This holds for a than put back (`inventoryRepository.putBack`), else the goods were on the shelf
    with nobody credited and no return could name them; and for a ledger entry, by its own id
    (`ledgerRepository.writeOnce`), else it was named as missing and credited twice.
  - *A busy Google* (503) is waited for as the client always did, six tries in about a minute; the ledger
    is looked at before each new try, so an entry is not written twice. A refusal that comes after such an
    answer is not believed before the sheet was looked at: the busy try can have landed.
  - *When nothing can be read either*, the admin reads that it is not known, where to look, what is owed
    and what to tap, never that something is missing: `Google did not say whether 8801/1 is back on the
    shelf, and the stock sheet cannot be read now. Look there first: if it is back, credit Buyer One 43,500
    by hand and tap ✅ Approve again for the rest; if it is not, tap ✅ Approve again` ("for the rest" only
    while something of the rest is still his; goods with no rate on record are named without a figure). The
    decided record then reads `credit not known to be on the ledger — look at the statement`.
- **FIX-PAYTWICE — a customer's payment approved again after an outage is booked once.** The entry had a
  fresh key on every run and nothing looked for an earlier one: when its answer was lost, or the balance
  cell behind it was refused, the request kept waiting and the second Approve booked the payment again. It
  is keyed to its request now (`<request>-PAY`, as a sale's payment has been since QTA-2) and looked for
  before it is written; with an unreadable ledger nothing is recorded and the admin is told to tap again.
  A payment that is on the ledger is never told as failed any more: the balance cell on the Customers sheet
  (statements and invoices do not read it) is best effort, the approving admin is told when it may still read
  too much, and such a request cannot be rejected: ✅ Approve again closes it.
- **FIX-REVERTGOODS — undoing a sale puts back only that sale's own goods.** A bale can leave in two
  parts, one than to one customer and the rest to another. ↩️ Revert this sale on the second put the
  first customer's than back too, credited to the wrong statement. A than another sale sold, to somebody
  else or to the same customer on the same day, now stays sold and is named (`8801/1+2 (sold by another
  sale)`, `sold on another day`, `the records do not say which sale sold them: if they came back, use ↩️ Return goods`); on
  a number that sits on two bales the item's own row goes back, and where the rows have no id the one this
  customer has. Goods it cannot find sold are named
  instead of passed over. When Google stops it half way, only this sale's own goods are for ↩️ Return
  goods to bring back; the others keep their own reason. When the approved sales or the customers cannot
  be read nothing is undone.
- **FIX-HALFBOOKED — a sale finished by a second Approve is debited once, at its rates.** A bundle sale
  waits with a placeholder rate of 0. When its first run stopped before the ledger, the second
  Approve debited the customer at that 0. It now writes the missing entries at the rates the first run
  charged, and only what is missing: the yards of its own Transactions row less the yards its ledger
  entries already hold, each read from the entry itself. So it stays right when some of the goods came
  back in between (their return is credited, so their sale has to be debited), when another sale of the
  same customer and day sold a bale of the list, and when all of them came
  back: then the request is closed, and nothing is sold or charged again. That it ran before is known
  from the rates saved on it, or from its goods' rows, written after it was raised. Goods that run never
  took (a than sold weeks ago out of a bale now sold whole, a bale that was gone by then) are not missing
  goods: a row last written before the run began was never part of it. The rates are those of its ledger
  entries, else those saved on it, else those it stamped on the rows it wrote, else, for a sale of one design,
  the one on its Transactions row; the ones typed now only where none of these says. The invoice is issued
  from the same yards and rates. When it cannot be told of which design or at which rate the missing yards are, or
  its Transactions row is missing too and its goods have changed since, or a design it debited was corrected
  since, nothing is written and the admin is told what to compare. A rate typed at the second Approve that is not the one the first run charged is
  not used, and whoever typed it is told: `ℹ️ R-4F72 keeps the rates of its first Approve: 44200 at
  1,450/yd, not the 1,700/yd typed now. To charge another rate, ↩️ Revert this sale and sell again.`
- **FIX-COVERSROW — a than is not sold twice because its label changed.** A sale approved again
  takes back the thans its own stopped run had sold and leaves another sale's. After a corrected
  bale number or a renamed store it took the other sale's than for its own, and charged it again; so it
  did with goods an undo had left sold. The other way round, goods that came back and were sold again
  the same day were refused as "a duplicate" and never booked. A than is taken from the sale that sold
  it only when a return LISTS it as back; one that a return from before this repair merely names can
  still be that sale's.
- **FIX-TWOTHANS — two thans of one bale typed apart.** `Return 8802/1, 8802/2` loaded one than and
  said `8802 — already on the list`; so did `8802/2` typed on the open card. The goods, and the credit,
  were short by a than unless the employee read that line. A bale named again now adds the thans it does
  not hold yet (`➕ Added 1 than.`), or all of them when it is named bare; one that was unticked is ticked
  again, and one somebody else returned meanwhile is named.
- **FIX-LASTPAID — the "last paid" chip.** RET-8 gave the admin who enters a missing rate a chip
  with the rate this customer last paid. It never appeared: the step asked a module for a function
  under the wrong name, and the tests had put their stand-in at that same wrong name.
- **FIX-DAILYRUN — once a day means once a day.** The attendance reminder, the morning digest, the
  evening expense report and Data Health kept "sent today" in memory only, so a restart after their
  hour sent them again (29-Dec: five employees got the morning's reminder a second time at 18:22).
  A pass that reached somebody is now also recorded in Postgres `job_runs` (`services/dailyRun`), and
  so are a morning with nobody missing and a Data Health night with nothing wrong. One that Telegram
  refused, or a digest or expense report that had nothing to send yet, is not: a restart tries it. The
  Monday cold-customer alert (`server.js`) had the same fault and is the fifth. Without a database, or
  with one that does not answer in ten seconds, they go by memory, as before.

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
  this day: every credit right; for about 1% no answer is on record and the cell stood; about 3,100
  undos, a third of them beside another sale of the same bale, buyer and day, left 28 thans they could
  not tell and named them.
- **Independent review, first round:** four readers with a second reader each on the first build (36
  points, all confirmed). The first look-up could credit a wrong rate where the live bot is right: a
  design corrected since the sale, a sale that only named a than, one number on two bales. It was
  rewritten; every point is closed with a test or listed in §4 and §9.
- **Second round, on the finished build:** four readers with a second reader each (33 points, six
  major, all in rare cases of two sales to one customer on one day, for goods sold before the repair or
  a sale stopped half way): the cell overruled by an earlier sale's rate, goods of his other sale put
  back by an undo or charged again by a second Approve. Each is closed with a test or listed in §4.
- **Third look (30-Dec), at the repairs of the second round alone:** three readers with a second reader
  each (23 points, one major): after a return that Google stopped half way, the same list sent twice could
  be charged twice, because a than the return only NAMED counted as back. Since then a return lists what
  it really brought back. Each point is closed with a test or listed in §4 and §9.
- **The reviewers' own programs**, which the build does not hold, run on the final code: histories
  written by the live code and by the new one, 1,500 in each of twelve worlds (all 24,105 thans of the
  new code's own sales right, also with Google refusing or losing answers); a write refused at every
  possible step of every kind of return and of the undo, 2,475 runs, each credited exactly once; 1,332
  sales stopped half way and approved again, each booked once.
- **Planted faults:** about 300 single faults in the lines changed since the first round and 242 in
  those of the third, to test the tests; a test was written for each one that could change an outcome.
- **Not run:** a phone, live Telegram, the live sheet.

## 8. The owner's live check

1. Until it is live: before approving a return, compare the credit on its card with what the
   customer was charged. (The deploy goes out between midnight and 09:00 Lagos and not on a Monday: the
   day's messages, and the Monday alert, are on record only from their first pass under this version.)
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
  letter case (`invoiceService.rateFor`); the invoice of a sale that applied only in part bills
  everything it asked for; a return that was applied but could not be marked approved
  stays waiting until an admin rejects it (a sale has ✅ Mark as done; the message says so); a sale's
  rate is also stamped on an unsold bale of another container with the same number;
  a whole-bale sale names no row, so it is matched by the number the bale had then: once that number was
  corrected, a second sale of thans of that bale to the same customer with the same sale day takes the
  first one's thans for its own and charges them again.
- The OTHER signer of a return whose booked credit differs from the card is not told; the approving
  admin and the decided record are.
- A once-a-day message that some of its people could not be sent counts as sent; those are not tried
  again after a restart.
