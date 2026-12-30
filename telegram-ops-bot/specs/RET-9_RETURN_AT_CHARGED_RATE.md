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
2. **A return, and a whole-sale undo, credit what the sale charged.** A sale approved from now on
   lists on its own request the thans it sold and the rate of each (§3). For an older sale the rate
   is read from the approved sale's record, which never changed.
3. **Today's price is read from goods that are not sold.** Only when nothing unsold has a price
   does the rate of the design's latest sale stand in.

Recorded in `docs/BUSINESS_RULES.md` §6d.

## 3. How it works

**A sale says what it sold** (`services/saleGoods`). Which thans a sale takes off the shelf, and at
what rate, is known exactly once: in the write that marks them sold. Everything the bot had to know
about it later (which sale a than belongs to, what a sale that stopped half-way still owes the books)
used to be worked out from bale numbers, sale days, time stamps and history lines. Now that write also
puts the list on the sale's own request, in the same single request to Google, so both are there or
neither is:

```js
actionJSON.sold = { at, to, goods: [ [design, rate, [['<bale_uid>#<than>', yards], …]], null, … ] }
//  at     the time stamp the same write puts on every row it sells (Inventory P)
//  to     the customer it sold them to
//  goods  one entry for each item of the request: the design and the rate per yard its ledger debit uses,
//         and each than with its yards; null for an item it could not sell
```

A than goes by its row's own id, so a bale number corrected later, a renamed store or a sale moved to
another bale changes nothing. A row from before ids, and a row whose id sits on another row as well, gets
an id of its own in that write, as a transfer already gives them. A return and an undo list on THEIR
request the thans they really brought back (`actionJSON.cameBack`, each with the time of the write that
put it back), in the write that closes the request. Two questions then have one exact answer: which sale
sold the than a row shows, and where the goods of a sale are now (still with its customer · back and
credited · back on the shelf with no credit, put there by hand · with somebody else · not on the sheet).
What asks them:

- **the credit of a return:** the rate on the list. When the row's rate cell holds another figure than
  the one that sale wrote there, somebody put it there by hand (nothing the bot writes puts another rate
  on a sold row), and that figure stands. A cell the sheet may only be SHOWING rounded (a column without
  decimals shows 3.2 as 3) is read as it is stored before it is called another figure;
- **↩️ Revert this sale:** the goods of the list its customer still has go back in ONE write, all of them
  or none, each reversed at its rate; the rest is named with the reason;
- **a second ✅ Approve** of a sale that stopped half-way, and ❌ Reject of it (below). These two, every
  return and every undo run ONE AT A TIME, each from its first read to its closing write (one lock,
  `goods-back`): a return says what it brought back only when it closes, so a sale decided while a return
  of its goods was still running would take them for put back by hand;
- **the admin's typed `/revert_packages`:** goods of a sale that lists them and still waits stay where they are
  (`Nothing was reverted: R-4F72 sold bale 8801 and still waits. ✅ Approve finishes it; ↩️ Revert this
  sale undoes it after that.`).

*When the list does not fit.* A request is one cell of 50,000 characters, of which 2,000 are kept free. A
list of about 45 bales of five typed or ticked than by than fits, or about 200 whole bales. A larger sale is
made as before, without its list, and is read like an older one.

**A sale that stopped half-way** (Google refused a write, the bot was restarted). Its goods are out, some
or none of its books are written, the request waits; its card and the nightly check say `The goods of this
request left the shelf at an earlier ✅ Approve that stopped half-way. Tap ✅ Approve: the bot finishes it,
or says what is left to do. Nothing is sold or charged twice.` The next ✅ Approve reads the list:

- nothing is on the books and nothing came back: the goods are put back and the whole request is sold
  afresh at what is entered now (the owner's ruling of 27-Sep-2026, QTA-2);
- else it is finished: what is missing on the books is written once for the goods on the list, at the rates
  of the first run. Goods that came back in between were credited, so they are debited. A payment that is on
  the ledger stands; if none is, the one entered now is recorded. Whoever entered another figure now is told
  (`ℹ️ R-4F72 keeps the rates of its first Approve: 44200 at 1,450/yd, not the 1,700/yd typed now. To charge
  another rate, ↩️ Revert this sale and sell again.`);
- another customer was picked on the second card: sold to him while nothing is on the books, else refused by
  name;
- ❌ Reject is refused while its goods are out or were credited: rejected, they would stay so with nothing
  booked. Goods put back by hand in the sheet itself free it.

**The writers** (`inventoryRepository`): `markThanSold`, `markPackageSold` and `markItemsSold` write the
charged rate in the write that sells the than, and the stamp on the rest of the bale skips rows already
sold; `updatePrice` skips sold rows. They, and the writes that put goods back, take turns under one lock and
decide on a fresh read: a price update, or a second sale of a bale, worked out on a copy from before a sale
wrote over the rate that sale had just charged. So that one call Google never answers cannot hold them all
until a restart, a call to Google Sheets without an answer is given up after 200 seconds, the sign-in too
(`sheetsClient.CALL_TIMEOUT_MS`; Google ends a request itself after 180). Google's library sends a read, and
the write of a single row, up to three times: such a call ends after about ten minutes at the latest, and the
admin reads `Google Sheets did not answer`. Goods put back and ledger entries are looked for on the sheet
after that (§6), so the longest wait there is about twenty minutes and about thirteen, and the admin reads
`Google did not say whether …`.

**Sales approved before this repair: the look-up** (`services/chargedRate.js`). They have no list, and a
stock row does not say which request sold it.

- *Is it needed:* the cell gives way only when its row was written again after that sale was closed.
  Every sale and every price update that wrote over sold goods also wrote the row's own time stamp
  (Inventory P), so the row says it by itself, whatever is missing on record (but for the seconds
  between a sale's stock write and its closing write, §4). Two more cases give way:
  another sale of the bale ran before this one was closed (two approvals at once), and the sale's own
  stamp on a whole bale of two designs. A rate put right by hand on the sheet leaves the stamp as it
  was and stands, until the bot writes that row for another reason (a corrected number or design, a
  renamed store, a later sale of the rest of the bale or a price update on the live version): from then
  on the sale's rate is credited, also when the correction was made after that write. To correct the rate
  of such goods, return them and enter the rate at the approval. (For goods of a sale that lists them a
  hand correction always stands, see above.) Goods their sale charged NOTHING for are the exception: a
  rate typed into their cells afterwards is not credited; the approving admin is asked, as the rule on
  goods sold at 0 says.
- *Which sale:* an approved sale to the row's buyer (any registered spelling), of the row's sale
  day, that names this than: by the row's own `bale_uid`, else by store, bale number and than
  number. A bale number corrected since is followed through the bale history. A rejected request
  that holds real rates had sold and booked its goods first, so it counts too. A sale whose than came
  back since does not: the than was sold again.
- *What came back:* a return, and an undo, list it (above): each than by its own id, or by its container
  when the row has none, because one number can sit on two bales of a store. A than on that list that
  reads sold was written again since; one that was not is the other bale's. A return from before this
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

**For every sale:**

- **Goods put back on the shelf by hand in the sheet** are not credited: nobody said they came back. If
  their sale had charged them they stay charged, as before; if it had stopped before its books they are
  simply not part of it, and its next Approve sells the whole request afresh.
- **A length corrected with ✏️ Edit Bale between two Approves of a stopped sale.** Finished, the sale is
  debited for the yards it sold; sold afresh, for the yards of today. A return or an undo credits the
  yards on the row at that moment, so after a corrected length of a SOLD than the two differ by the
  correction (as for any completed sale; Edit Bale says so: `the customer was billed for the old figure`).
- **The bot restarted in the middle of a return or an undo** (a deploy while it runs): goods it had already
  put back are on the shelf and its next Approve finds them `not sold`, so they are not credited, as on the
  live bot. The message names them; credit them by hand (or sell and return them again). Do not deploy
  while a return is being approved.
- **A waiting sale WITHOUT a list** (stopped before the deploy, or too large for one) is not protected from
  the typed `/revert_packages`: its goods are put back, and its next Approve sells and charges it again, as
  on the live bot. And `/movement` prints no hint for a waiting sale that lists its goods, also in the rare
  state where a second stop has left them on the shelf in the book.
- **A return the admin closed with ❌ Reject after a full outage, as the message says**, and a return that
  needed two Approves (its list holds what the second run brought back). Later steps do not know, or not of
  all, that those goods came back. A sale that says what it sold still loses none of its own goods to this;
  but if that sale had itself stopped half-way, its next Approve takes them for put back by hand.
- **Goods sold again to the SAME customer by a sale without a list** (one too large for it, or made by the
  earlier version after a rollback), when they had come back without a return or an undo of this version
  (put back by hand, or brought back by the earlier version after a rollback). They read as still being
  those of the first sale, which has one.
- **After a rollback to the earlier version:** a sale of this version that had stopped half-way and is
  finished by the earlier one keeps its list with the rates of its first Approve; when other rates were
  typed at the second, its goods are credited at the first ones once this version runs again. And a rate
  cell the earlier version wrote over is taken for a figure put there by hand. Before a rollback, finish
  every sale that stopped half-way.
- **A price that was never approved in the bot.** A shade sold out, with no 💲 Update Price for it since
  its goods came in, comes back at the rate it was sold at. Where an opened bale of the shade is left that
  a customer bought from at a special price, that price is on the rest of its bale, and goods of the shade
  come back at it. The credit is not touched by either.
- **A return of so many thans that its list does not fit the request's cell.** It is kept without the
  list and read by the thans it names, as one from before the repair.
- **A write Google carries out seconds after it answered `busy`** can be on the ledger twice, as before.
- **✅ Mark as done** (`approvalEvents.js`, not touched) does not ask whether goods are out. For a bundle
  sale that says what it sold it is not offered before the wizard; it is offered after an Approve that
  found nothing left to sell (its goods were put back and all sold to somebody else since). 📸 Snap Sale
  and the single-than door have no second run and keep it.

**For goods sold before this repair** (their sale has no list):

- **Before 14-Jul-2026** the requests carry no rates. The stock cell stands, and it may have been written
  over: check the credit on such a return's card against the invoice.
- **Reports.** Cells written over before the repair stay as they are. The rate in 📒 Customer Supplies →
  🔎 Full details, and in the sale listings of the reports, can still be a later one. Nothing repairs those
  cells.
- **Two sales that could both have sold a than**, to one buyer on one day at two rates, with goods of the
  bale back in between, or each having sold only part of what it named: the cell stands.
- **A sale that was closed more than five minutes after it sold, or still waits because Google refused the
  write that closes it** (or a sale of more than about 100 bales while the bot still sold them one by one,
  until 26-Sep-2026). Its history lines are not known as its own, and the cell stands. An undo does not know
  its goods either: undoing it names them as `sold by another sale` when another sale to the same buyer on
  the same day names them too (bring them back with ↩️ Return goods), and undoing that other sale can put
  them back with its own, as before the repair.
- **A sale still waiting because its closing write was refused, or without its line in the bale history,
  beside another sale of the same than to the same buyer on the same day.** The other one can answer. In
  1,500 dense random histories with a quarter of the closing writes refused, 5 of 11,772 thans were credited
  worse than from the cell, and 3,545 rightly where the cell was wrong; with history lines refused instead,
  3 of 12,107 and 5,453.
- **📸 Snap Sale and the single-than door, when the second write, the rate on the row, was refused.** The
  row kept the price on the shelf, and the credit is that price: it cannot be told from a rate put right by
  hand.
- **A return from before the repair that named a than and left it** (it was somebody else's by then). When
  that than's row was written again later, the than counts as back and the cell stands.
- **Undoing one of two sales that both name a than**, when the records do not say which sold it: the than
  stays sold, is named (`the records do not say which sale sold them: if they came back, use ↩️ Return
  goods`) and comes back through a return.
- **A renamed store, a buyer spelled in a way no customer carries, a bale whose design was corrected on its
  own and its number after that**, for a sale from before the lists whose request names a whole bale (a
  Snap Sale and the single-than door included; a list of thans names each by its row's id and is found).
  The sale is not found and the cell stands; if an earlier sale of the same than to the same buyer on the
  same day is found, that one answers.
- **A sale and a price update approved within the same seconds**, between the sale's stock write and its
  closing write. The row is then not known to have been written again, and the cell stands.
- **One number on two bales of one store, whose rows have no id of their own.** Which bale a sale took is
  known only from what came back since. A than can then be credited at his other sale's rate, as before the
  repair and far less often.
- **A sale that stopped half-way before the deploy and is approved after it** is found by its goods, as the
  live bot does it: the ones of the request's customer and day. Three things are better than there: it is
  finished at the rates its first run had saved, else at those entered now, never at the door's placeholder
  of 0; goods another request says it sold are not taken from it; and it does not claim goods of a request
  that says what it sold. Everything else is as before, a debit at the rates entered now included: those
  rates are saved nowhere, so a later return of such goods is credited at the rate on their rows, the one
  of the first Approve. **At the second Approve of such a sale, enter the same rates as the first time**
  (or finish every stopped sale before the deploy).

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

Each is older than this repair and has its own tests.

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
  first customer's than back too, credited to the wrong statement. A sale that says what it sold (§3) is
  undone from its list, in one write. For an older one a than another sale sold, to somebody else or to the
  same customer on the same day, stays sold and is named (`8801/1+2 (sold by another sale)`, `sold on
  another day`, `the records do not say which sale sold them: if they came back, use ↩️ Return goods`); on a
  number that sits on two bales the item's own row goes back, and where the rows have no id the one this
  customer has. Goods it cannot find sold are named instead of passed over (`already returned`, `not found
  sold to Buyer One`). When Google stops an older undo half way, only this sale's own goods are for
  ↩️ Return goods to bring back; the others keep their own reason. When the approved sales or the customers
  cannot be read nothing is undone.
- **FIX-HALFBOOKED — a sale that stopped half-way is finished once, at its own rates, from its own list**
  (§3). On the live bot the second ✅ Approve worked from what happened to be sold to that customer on that
  day: it debited him at the door's placeholder rate of 0 when the first run had stopped before the ledger,
  again for a bale another sale of the same day had sold, and not at all for goods that had come back, and
  been credited, in between; it could take another sale's goods for its own, or refuse its own as `a
  duplicate`. ❌ Reject closed such a request with the goods out and nothing booked. A customer could owe too
  much or too little by whole bales. Goods another request says it sold are now that request's, for a
  request from before the list too.
- **FIX-TWOTHANS — two thans of one bale typed apart.** `Return 8802/1, 8802/2` loaded one than and
  said `8802 — already on the list`; so did `8802/2` typed on the open card. The goods, and the credit,
  were short by a than unless the employee read that line. A bale named again now adds the thans it does
  not hold yet (`➕ Added 1 than.`), or all of them when it is named bare; one that was unticked is ticked
  again, and one somebody else returned meanwhile is named.
- **FIX-LASTPAID — the "last paid" chip.** RET-8 gave the admin who enters a missing rate a chip
  with the rate this customer last paid. It never appeared: the step asked a module for a function
  under the wrong name, and the tests had put their stand-in at that same wrong name.
- **An approval is done when its request is closed.** The audit line after it was a write like the others:
  refused, the admin read `Approved but execution failed` about a request that was carried out and closed.
  It is logged now.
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
  the ledger's debits and credits captured. `test/helpers/realBooks.js` is the same business with the real
  ledger, invoices and payments, and `cut(...)`: Google refuses the writes from a chosen one on, or one
  lands and its answer is lost. Each repair's tests were run against the code before it and fail there.
- **The credit, at random** (`test/characterization/returnRateHistories.test.js`; `RET9_HISTORIES=2000`
  for a long run): sales, sales sent twice, partial returns, resales, corrected bale numbers and
  designs, reverts and price updates in random order, each credit compared with what the ledger was
  debited for that than, and each undone sale checked for goods another sale sold. 7,200 histories,
  half as the bot works from now on, half with the cells of sold goods written over at random, as until
  this day: every credit right; for about 1% no answer is on record and the cell stood; about 3,100
  undos, a third of them beside another sale of the same bale, buyer and day, left 28 thans they could
  not tell and named them.
- **Sales that stop half-way.** In the tests: a stop at each of the thirteen writes of a sale, refused or
  with its answer lost, times nine things that can happen before the next ✅ Approve, and stops upon stops;
  the yardstick is always what the customer owes on his statement. Beside them about 12,800 random ones,
  no statement wrong.
- **A write refused at every possible step** of every kind of return and of the undo: 2,475 runs, each
  credited exactly once.
- **Ordinary days, on the live bot and on this one side by side:** about 48,000 sales, returns, undos,
  payments and price updates with nothing going wrong, every answer, message and sheet cell compared. The
  differences are the ones this repair is for, and two small ones: an undo names the goods it did not find,
  and writes one line a bale in the history instead of one a than.
- **Independent review:** seven rounds, each finding attacked by a second reader (36, 33, 23, 27, 16, 19
  and 21 points). The first look-up was rewritten after the first. From the third round on every serious fault sat
  in code that worked out afterwards what a sale had sold, and most of them in the repair of the round
  before. That code was taken out: a sale says itself what it sold (§3). Three critics attacked that design
  before it was written (8, 12 and 15 points, each adopted or in §4). The
  seventh round read that new foundation (three readers, a second reader each: 21 points and three more
  from the second readers; none refuted; four filed as major, of which two stood as major: a rate put right
  by hand to a figure near the sale's own, or after the bot had written the row, was not credited; and
  goods that came back from ANOTHER customer could be booked to an earlier stopped sale that lists them,
  four rare things in a row). The list itself held: in 1,500 random sales, 9,312 thans, it was exactly what
  the write did, and 12,150 histories against an independent yardstick were all right. What the readers
  found sat around it and is closed, each point with a test, or named in §4 and §9: the hand-corrected
  rate; the buyer a return names; one turn at a time for returns, undos and a stopped sale's second
  Approve or Reject (two decisions at the same moment: 166 of 1,800 crossing histories wrong before, 0 of
  300 after; the reader's own sweep wrong at every point before, right at every point after); a store
  renamed between two Approves; a payment typed again; Edit Bale on rows that got their ids since; the
  duplicate flag. The repairs of this last round were checked by the readers' own programs, by tests and by
  planted faults, not by another reader.
- **Planted faults:** about 1,020 single faults in the changed lines, over all rounds, to test the tests; a
  test was written for each one that could change an outcome (24 in the last round's repairs: 22 caught at
  once, one test added, one could not be planted).
- **Not run:** a phone, live Telegram, the live sheet.

## 8. The owner's live check

1. Until it is live: before approving a return, compare the credit on its card with what the
   customer was charged. (The deploy goes out between midnight and 09:00 Lagos and not on a Monday: the
   day's messages, and the Monday alert, are on record only from their first pass under this version.)
   A customer payment that is still waiting at that moment after an Approve that failed: look at his
   statement first, the live version may have booked it already under a key the new one cannot see.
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
  everything it asked for (`HLD-2` §1.3); a return that was applied but could not be marked approved
  stays waiting until an admin rejects it (the message says so); a sale's rate is also stamped on an
  unsold bale of another container with the same number; a sale from before the repair whose request names
  a whole bale is matched by the number and the store the bale had then: once that number was corrected or
  the store renamed, a second sale to the same customer with the same sale day that names those thans or
  the whole bale takes the first one's thans for its own and charges them again (as on the live bot;
  impossible between two sales that say what they sold, and for a first sale that named its thans by
  their row ids).
- Putting the thans of a return back in ONE write, together with the list of what came back, as a sale
  is made and undone. Until then a return can stop between two thans: when Google refuses a write, what
  came back is credited and the rest is named; when the bot is restarted at that moment, what came back
  is not credited (§4).
- The OTHER signer of a return whose booked credit differs from the card is not told; the approving
  admin and the decided record are.
- A once-a-day message that some of its people could not be sent counts as sent; those are not tried
  again after a restart.
