# EDB-3 · Switch two bales on the stock sheet

**SIGNED OFF by the owner on 15-Dec-2026 (his third message below): build it
and deploy it. This text is the contract of the build.** The owner approved the
card and asked for no separate Switch button in his second message, and for no
line above the card in his third.

**BUILT on 15 and 16-Dec-2026 and DEPLOYED on 16-Dec-2026.** The sections below are corrected to what
was built; section 16 lists where the build differs from the text the owner
signed, what the reviews of the build found, and what was not done.

## The owner's words (15-Dec-2026)

On ✏️ Edit Bale refusing the typed number 756 for bale 759 (`⚠️ 756 is already in
the sheet: Kano office, design 9059, shade 4, container Dec26, on the shelf. A
bale number is used once.`):

> "There is a case I have encountered right now. Where I need to switch the two
> bales with their bale number since the content inside the bale for them is
> incorrect. After swapping, it will get corrected. Let me know your idea and
> proposal about it. Earlier, the change of bail number was happening only if
> the final bail number is not present in the sheet. I want a direct switch
> from edit bail inside inventory to switch the bail number in the sheet with
> proper logging(as of now). Since this is a sensitive operation, make sure
> everything goes correctly."

The same day, on the first proposal (which put a `🔁 Switch 759 and 756`
button on the refusal screen):

> "Instead of changing the content inside the bail and swapping the rows other
> than the bail number, you can swap the bail number instead only, is it what
> you are doing? No need to put the switch. Make it only possible when I am
> trying to change the bail from its previous one. The card which you have
> shown me, is okay. You can place it. Let me know your final proposal before
> final sign-off and implementation"

Read as:

- **Yes, only the bale number is swapped.** On the stock sheet the write
  touches column A (the bale number) of the rows of the two bales, and their
  updated-at cell. No other cell of any row is changed, and no row is moved,
  added or removed. Seen from each label, everything else on its rows (design,
  shade, thans, lengths, price) then reads what the other bale's rows held:
  that is the correction, and it is the same result as moving the contents.
  Outside the stock sheet the approval also adds the history rows (and moves
  the Current mark off the older ones), the request's own mark and one
  AuditLog line (sections 5 and 7).
- **No Switch button, no tile, no other way in.** The switch exists only
  inside the bale-number step of ✏️ Edit Bale: changing a bale's number to a
  number another bale carries IS the switch, and the card opens directly.
  (Three number corrections through a spare number stay possible, as any
  correction does. Once the switch exists that route should not be used: it
  files each bale's history under the other number.)
- **The switch card is approved as shown** (section 4).
- Nothing is built before his sign-off.

The same day, on the final proposal:

> "Remove the first line since the sheet and everything is the internal
> activity, not the frontend for the workers. Going ahead, I will separate the
> views based on the concern of each person/department in the company based on
> their activities. All other looks good. Go ahead with the deployment. Let me
> know when you're finished."

Read as:

- **No line above the card.** The card opens with its own first line
  (`🔁 Switch two bales`).
- **Everything else is signed off** (section 12): the rule of section 3, the
  new request type with its entries in `src/risk/evaluate.js`, two photos
  always, two different admins checked again at the write, the rule text, the
  line to the store's people, the label-photo fix. Build and deploy; the
  switch goes live on its own (the audit-report change, AUD-D2, keeps waiting
  for its own word).
- **His direction for later, not a build now:** screens will be separated by
  what concerns each person or department; how the records are kept (the
  sheet) is internal and is not what a worker's screen talks about. Recorded
  in BUSINESS_RULES. Applied in this build in one place: the line the store's
  dispatch and warehouse people get after a switch does not speak of the
  sheet (section 4, step 7).

Every figure for bale 759 in the examples below is made up. The live sheet
cannot be read from the agent's session.

## 1 · What a switch is

Two bales are in the sheet, 759 and 756. What the sheet lists under each number
(design, shade, how many thans, each than's length) is really inside the other
bale. Staff read the printed labels, so the labels are right and the sheet's
description is crossed.

A switch makes the sheet say, under each printed number, what is really inside
that bale. It is done by exchanging column A (the bale number) between the rows
of the two bales, in one write. Nothing else on the stock sheet is written: no
other cell of those rows (only their updated-at cell is stamped), and no row is
moved, added or removed.

**The principle: what happened to a bale stays with its printed number.** Every
door that moves stock finds the goods by the printed number: a sale, a
transfer's ticked bales, a return. So a than sold "from 759" was cut from the
bale whose label says 759, and a bale moved to another store was found by its
label. Only the description of the contents changes places.

Exchanging column A moves the whole row. What travels with it:

| Columns | What they are | After the exchange |
|---|---|---|
| B Indent, C CSNo, D Design, E Shade, F ThanNo, G Yards, N NetMtrs, O NetWeight, W design_category | the contents (the packing list's facts) | right: they belong to the cloth |
| H Status, I Warehouse, L SoldTo, M SoldDate | what happened to the label | **wrong unless both bales are the same in all four**: this is why the rule of section 3 exists |
| K DateReceived, T grn_id, V arrival_batch, S addedAt | how the label arrived | wrong unless both bales came in one container and one receipt |
| J PricePerYard | the price of the cloth | travels with the cloth; the card prints both prices when they differ |
| R bale_uid | the row's own id | travels with the row (it is one id per than, and the than counts may differ) |
| A PackageNo, P UpdatedAt | the bale number, and the time of the last write | **the only two cells the switch writes** |
| Q ProductType, U bin_location | retired, never written | not touched |

So exchanging the numbers is exactly the same thing as exchanging the contents
only while the two bales differ in nothing but their contents. Section 3 is
that condition.

## 2 · What exists today

- **A number correction (EDB-2, 03-Dec-2026)** changes a bale's number only to
  a number that is on no row of the sheet. It refuses 756 for 759, as the
  owner saw.
- **Two ordinary bale edits**, one per bale (design, shade, length per than,
  add a than), put the right description under each label. This works today
  when both bales have the **same number of thans**. It cannot remove a than,
  so it cannot turn a bale listed with 6 thans into one with 5.
- **Three number corrections through a spare number** (759 to a free number,
  756 to 759, the free number to 756) work through today's door: checked
  offline. Three requests, three photos, three approvals. Between the steps a
  label has no row in the sheet, the first step asks for a photo of a label
  that does not exist, and each bale's earlier history is filed under the
  other number afterwards.

Two plain corrections cannot do it: the second number is always "in the sheet".
And logging a switch as two `renumber` rows is wrong: the history reader then
sends both bales' history to one number (reproduced offline, in both row
orders).

## 3 · The rule: when a switch is allowed

A switch is allowed only when ALL of this holds. It is checked when the number
is typed, at Send, and again at the second admin's approval on a fresh read.

1. Both numbers are in the sheet, they differ, and each is ONE bale. The
   typed number must be the other bale's number itself (`0756` = `756`), never
   a number that only shares its digits (`P756`). Each bale is every row the
   sheet holds for it, in every store (`baleEditService.numberScope`). An old
   bale of another design or container that carries the same number and has
   no than on the shelf is another bale: it is not touched and does not stop
   the switch. Two bales on the shelf with one number do. **And so does an
   old bale that has the design of the bale about to take its number, in the
   same container** (759 holds design 9060, and an old, sold-out bale 756 of
   design 9060 is on the sheet): after a switch the two would be filed as one
   bale, and the old bale's sale would read as the live bale's.
2. Every than of both bales is on the shelf, and **nothing was ever sold from
   either bale**: no row is sold, on the road or carries a buyer, and the bale
   history holds no row of kind `sale`, `return`, `correction` (a sale put
   back by `/revert_packages`) or `restart` for either. The history is read
   per bale through `baleRenumber.resolver`: rows written under an earlier
   number of the bale count, another bale's rows under the same number do
   not. `renumber` and `switch` rows never refuse, so an earlier number
   correction is allowed and a switch can be undone.
   **The history is matched by number and container, not by design**
   (`baleSwitch.soldOnRecord`): ✏️ Edit Bale can correct a design and writes
   no history row for it, so a sale on record under the bale's earlier design
   counts (`a than of 759 was sold (on record under design 9059)`). A sale on
   record under another design does not count when the sheet holds another
   bale of that design and number (it is that bale's). A history row with no
   container is this bale's, unless another bale of the same design and
   number still has a than sold. That exception holds for a pair of ONE
   design only. With two designs a sale row that names NO container refuses
   in two cases, each of which would leave a sale that cannot be told from
   this label's: it is on record under the label's own design (the switch
   writes a design link for each label, section 7, and the history reader
   would send the row along with it), or under the design the label is
   about to take (from then on it would read as this label's, and the pair
   could not be switched back). A sale row that names its container is never
   carried by the link, so for it the exception stands whatever the pair's
   own container cell holds.
3. Both bales are in the same store, with all their rows.
4. Both bales are from the same container, and from the same receipt. When
   neither names a receipt, they have the same received date. A row that
   names no receipt is placed by its received date (the date of a row that
   names the receipt); an empty receipt cell is never counted as a second
   receipt.
5. No request that is still waiting names either bale (a sale, a return, a
   transfer at any open stage, a one-bale price change, another bale edit or
   switch), and no open transfer names either. A transfer names its bales at
   its source AND at its destination: a bale an open transfer has already
   delivered is still named by it (`baleEditService.requestNamesBale`).
6. The two bales do not read the same in design, shades, lengths and prices
   (a switch would change nothing a card shows).

Who may ask: an admin whose id is in Railway `ADMIN_IDS`. An admin by the
Users sheet alone can open ✏️ Edit Bale but is told at the number step that a
switch is asked by an admin on the bot's own admin list (the approval accepts
no other asker).

The two designs may differ. The than counts and the lengths may differ. A bale
that was moved between stores earlier may be switched (sections 7 and 9 say
what its old records show).

Under this rule no sale, no store's stock total, no customer's record and no
money figure changes.

**This rule is stricter than the owner's word for a number correction**
(03-Dec: "Everything else goes fine", sold bales included). The reason is in
section 1: a correction gives a bale a new number and its sold thans go with
it, which is right. A switch gives a sold than to the OTHER label, which is
wrong. What the owner gives up: a pair with a sold than cannot be switched by
this door (section 11 says what can be done for it).

### What the screen says when a switch is not possible

The card is not opened. Today's refusal is shown as it is, and one line under
it names the first reason:

| Reason | The line |
|---|---|
| something was sold | `A switch is not possible: a than of 759 was sold. It needs two bales nothing was ever sold from.` |
| a sale on record under the bale's earlier design | `A switch is not possible: a than of 759 was sold (on record under design 9059). It needs two bales nothing was ever sold from.` |
| two designs, and a sale with no container that may be another bale's (under the label's own design, or under the design it is about to take) | `A switch is not possible: a sale of a bale 759 is on record with no container named, and cannot be told from this bale's. It needs two bales nothing was ever sold from.` |
| an old bale of the same number has the design this bale holds | `A switch is not possible: another bale 756 of design 9060 is already on the sheet (Lagos, sold). After a switch the two would read as one bale.` |
| on the road | `A switch is not possible: bale 759 is on the road (transfer 12Dec·03). Switch after it is received.` |
| an open transfer | `A switch is not possible: transfer 12Dec·03 is open and names bale 759.` |
| an open transfer that an admin is dispatching this minute | `A switch is not possible: transfer 12Dec·03 is being dispatched right now and names bale 759. Try again in a few minutes.` |
| an open transfer whose dispatch was started and did not finish | `A switch is not possible: transfer 12Dec·03 is open and names bale 759: its dispatch was started and did not finish. 🩺 Data Health says what to do with that transfer.` (what to do depends on where the bales are: nightly check C15 looks and says) |
| one bale with thans in two stores | `A switch is not possible: bale 756 has thans in two stores (Kano office, Lagos). It needs both bales in one store.` |
| two stores | `A switch is not possible: 759 is at Lagos and 756 at Kano office. It needs both bales in one store.` |
| two containers | `A switch is not possible: 759 is from Dec26 and 756 from Dec26B.` |
| two receipts, or two received dates | `A switch is not possible: 759 and 756 came in on two receipts.` |
| a waiting request | `A switch is not possible: request R-4F72 (sale) is waiting and names bale 756. Decide it first.` |
| a number on two bales on the shelf | `A switch is not possible: two bales on the shelf carry the number 756 (Kano office, Lagos). It needs one bale on each number.` |
| the same on the sheet | `A switch is not possible: 759 and 756 read the same on the sheet: design, shades, lengths and prices.` |
| a number stored in two forms | `A switch is not possible: the number of bale 759 is stored in two forms on the sheet (rows 2, 3). Make them the same in the sheet first.` |
| the person is an admin by the Users sheet alone | `A switch is not possible: it can only be asked by an admin on the bot's own admin list (Railway ADMIN_IDS).` |
| only a sold-out bale carries the number | `A switch is not possible: no bale on the shelf carries 756.` |
| only the digits match | `A switch is not possible: 756 only matches P756 by its digits.` |
| a sheet could not be read | `Could not check the sheet, the open requests and the bale history just now. Try again in a minute.` |

## 4 · The door: steps and cards (proposed)

Inside ✏️ Edit Bale, in its bale-number step, and nowhere else. No tile, no
button of its own, nothing new to type. Admins only, as today.

1. Open bale 759 and tap `🔢 Bale number`, or type `759 to 756`, exactly as
   for a number correction today.
2. What the typed number is decides what happens. The order is: read the
   waiting requests and the stock sheet fresh (as today), then judge the
   number:
   - **a number no row of the sheet carries:** a number correction, as today
     (EDB-2, unchanged; other changes on the card may ride with it, as today);
   - **a number another bale carries, and the whole rule of section 3 passes
     for BOTH bales:** the switch card of step 3 opens at once;
   - **a number another bale carries, and the rule does not pass:** today's
     refusal, with one line saying why a switch is not possible (section 3).

   "Another bale carries it" means: a bale with a than on the shelf whose
   number is the typed number itself (`0756` = `756`). The partner is found by
   that key alone. Today's check (`baleEditService.numberProblem`) answers
   "taken" before it looks at anything else, also for a number that only
   shares the digits and for a sold-out bale, so the door cannot lean on it:
   it judges the rule itself, for both bales, 759's own holds included.

   The bale history is read (strictly) only once the typed number is found on
   another bale. A free number never waits on it. A history read that fails
   shows the could-not-check line and opens no card.

   The step's own prompt changes by one sentence. Today: `Type the number
   printed on the bale. It must not be in the sheet already.` Proposed: `Type
   the number printed on the bale. If another bale here carries it, the bot
   offers to switch the two.` Under a refusal of the number (it is taken, or
   held) the prompt is drawn without that sentence; a number that could not
   be read as a number keeps it. The entry screen's hint (`To correct the number itself, type
   both: 6061 to 6016`) gains the same sentence.

3. The switch card (approved by the owner, 15-Dec-2026). Nothing is drawn
   above it: the line the final proposal put there (`756 is another bale
   here. Changing 759 to 756 switches the two.`) was removed at his word the
   same day.

```
🔁 Switch two bales
🏭 Kano office · 🚢 Dec26

On the sheet now
759 · 9059 · shade 7 · 5 thans · 150 yd
756 · 9059 · shade 4 · 6 thans · 172 yd

After the switch
759 · 9059 · shade 4 · 6 thans · 172 yd
756 · 9059 · shade 7 · 5 thans · 150 yd

Nothing was ever sold from either bale.
Stock totals do not change.

📷 759 ❗ · 📷 756 ❗
Send a photo of bale 759: its label and the cloth inside.

[⬅ Back to card]  [❌ Cancel]
```

   When the two bales carry different prices, each line ends with its price
   (`· 1,450/yd`) and the card says `The price stays with the cloth.`

4. Two photos, one at a time: bale 759, then bale 756. Each shows the label
   and the cloth, so the second admin can check the shade and count the thans
   against the "After the switch" lines. **A switch always needs both photos**,
   whatever Settings `EDIT_BALE_PHOTO_REQUIRED` says. The same file twice (a
   copy sent again or forwarded) is refused (`⚠️ That is the same picture as
   bale 759. Send the photo of bale 756.`). Two pictures sent together as an album are refused (`⚠️ Send one
   photo at a time: first bale 759.`), because the bot cannot tell which
   picture is which bale. The card shows `📷 759 ✅ · 📷 756 ❗` and offers
   `📷 Replace 759 photo`.
5. `✅ Send for approval`. The rule is checked again on a fresh read. One
   request is raised through the approval gate. It carries both bales' rows
   exactly as the switch card showed them, and both photos. If the fresh read
   at Send finds either bale's rows different from those, nothing is sent and
   the card is drawn again with `⚠️ The sheet changed since this card was
   drawn. Check it and send again.` Both photos are sent to every other admin (as a photo or
   as a file, whichever way they were sent), then the card.
6. The other admin's message:

```
🔔 Approval required · R-4F72
From: Krishna

🔁 Switch two bales
🏭 Kano office · 🚢 Dec26

On the sheet now
759 · 9059 · shade 7 · 5 thans · 150 yd
756 · 9059 · shade 4 · 6 thans · 172 yd

After the switch
759 · 9059 · shade 4 · 6 thans · 172 yd
756 · 9059 · shade 7 · 5 thans · 150 yd

📷 Two photos above: bale 759, bale 756.
Checked again at approval: nothing is changed if either bale
was sold from, moved or edited since this was sent.

[✅ Approve]  [❌ Reject]
```

   The last sentence of the card is ONE line (the break above is this page's
   width). In 🛂 Approvals the card says `Two photos below` and carries one
   chip per photo; both pictures can be open together (a chip replaces only
   its own earlier copy). The hourly reminder and 🔔 Remind approvers send
   both photos again, in the form they were sent, BEFORE the card. The asker
   cannot approve it.
7. After the approval every admin is told:

```
🔁 Bales 759 and 756 were switched on the sheet · R-4F72
759 is now 9059 · shade 4 · 6 thans · 172 yd
756 is now 9059 · shade 7 · 5 thans · 150 yd
Asked by Krishna · approved by Musa
```

   When one admin's Approve wrote the switch and another's closed the request
   (section 5, step 3), the last line reads `Asked by Krishna · approved by
   Musa · closed by Office`, and the Approver cell names both. When the mark
   that names the writer was lost, nobody is called the approver: `Asked by
   Krishna · closed by Office` and `The approval that wrote it is not named
   on the request.`

   The store's dispatch and warehouse people (the people the supply request
   offers for that store, admins left out) get one line each, which does not
   speak of the sheet:

```
🔁 Bales 759 and 756: the records were corrected.
759 is 9059 · shade 4 · 6 thans · 172 yd
756 is 9059 · shade 7 · 5 thans · 150 yd
The labels on the bales stay as they are.
```

A wrong switch is undone by the same switch again (two admins). One case of
legacy stock is refused on the way back; section 16 names it.

Details of the door:

- Typing the number opens the CARD, never the switch itself: nothing is sent
  before both photos and ✅ Send, and nothing is written before the second
  admin's approval. ⬅ Back to card returns to bale 759 with nothing changed.
  This replaces the first draft's safeguard "a switch is never started by
  typing alone" (the owner, 15-Dec: no separate button). A number typed by
  mistake shows the other bale by name and asks for its photo.
- `✅ Send for approval` on the switch card carries both numbers and acts only
  for the pair the session holds now. A button left on an older message
  answers `This switch card is out of date. Open ✏️ Edit Bale again.`
- While a switch card is open, any other Edit Bale button or a typed `759 to
  <another number>` first drops the switch (its photos included) and then
  acts as today; a newly typed number is judged afresh. A picture is taken
  for a switch bale only while the switch card asks for it; a further picture
  when both are held changes nothing, and the card says `📷 Both photos are
  held. To change one, tap Replace 759 photo or Replace 756 photo first.`
  (Every Edit Bale button acts on the session, whatever message it sits on.)
- ✅ Send sends what its own tap saw: if the pair is typed again or a photo is
  replaced while Send is still reading, nothing is sent from the older tap
  and the newer card stands.
- A bale whose rows hold its number in two forms (a number on some rows, text
  on others) is refused when the number is typed, and again at Send.
- A switch is sent on its own, and this is checked only once the rule has
  passed. A shade, a length or an added than waiting on the card of bale 759
  answers `Send or drop the other changes first. A switch is sent on its own.`
  and opens no switch card. A number correction accepted earlier on this card
  is dropped: the switch replaces it. A label photo already held is not used:
  the switch asks for both of its own.
- A plain bale edit's Send also refuses while a waiting switch names its bale.
  Today that Send looks only for another edit of the same bale.
- Both photos arrive on the flow's existing step `photo` (a field says which
  bale the next picture is for). This keeps the main controller untouched.
- The switch session lives 60 minutes (two bales to walk to).
- While this one waits, no second switch, bale edit or number correction can
  be sent for either bale, and no number correction can take either number as
  its new number: the door counts every waiting request that names either
  number and refuses with its reference (`⚠️ Request R-4F72 (bale switch) is
  waiting and names bale 756. Decide it first.`).

## 5 · What is written, and how it cannot be half done or done twice

**A switch done twice puts the bales back as they were.** Unlike a number
correction, the second run of a switch is not harmless. So the approval first
looks for proof that it already ran, before it looks at anything else.

At the second admin's approval, in this order:

0. The asker and the approver must be two different admins from Railway
   `ADMIN_IDS` (as the backup release does, `offsiteBackup.releasePair`). Else: `Nothing was
   changed: a switch needs a second admin.` A sole admin cannot switch alone.
   When it is the ASKER who is not on that list (a request raised before the
   door checked it): `Nothing was changed: the person who asked for this
   switch is not on the bot's own admin list (Railway ADMIN_IDS). Reject
   this request; an admin on that list raises the switch again.`
1. Locks, in this order and never taken twice: the request's own lock (the
   executor's), `bulk_receive_goods`, `dispatch-wh:<the store>` (the lock a
   transfer dispatch from that store holds), `withDetails(request)`,
   `bale-movements` last. Inside them only builders of cells and rows are
   called; none of `baleMovementsRepository.append`, `updateActionJSON`,
   `applyBaleEdit` or `baleRenumber.record` (each would wait for itself). A
   test runs the apply with a timeout, so a nested lock fails the suite
   instead of hanging the bot. These locks hold inside one bot process only;
   section 6 is what holds across two.
2. Read the waiting requests strictly, then the stock sheet fresh, then the
   bale history strictly. A failed read stops everything (`Nothing was
   changed: the bale history could not be read. Tap ✅ Approve again in a
   minute.`).
3. **Already done?** Any ONE of three witnesses is enough:
   - the request carries its done mark (a token, who, when);
   - the bale history holds a `switch` row written for this request (its User
     cell is `approval:<this request>`). This row is added in the same write,
     and no other writer ever rewrites it;
   - every stored row, at its own row, still has its id, than number, design,
     shade, length and container, and now carries the PARTNER's number.

   Then nothing is written to stock. What is missing is finished: the done
   mark if another writer lost it, the audit line if the mark says it is
   missing; the request is closed and the admins are told.
4. Else both bales' live rows must equal the rows stored on the request (row,
   id, than number, length, status, number, design, shade, store, container,
   receipt). Else: `Nothing was changed: bale 759 is not as it was when this
   was sent. Reject this request. A new switch shows the bales as they are
   now.` This sentence is used only when none of the three witnesses is found.
5. An empty row inside the stock stops the write and names the row
   (`inventoryRepository.firstGapRow`: a row added at such a gap would move
   every row below it). It is checked here, after step 3, because only a
   write by row number needs it.
6. The rule of section 3 again, for each bale with its own rows, on these
   reads.
7. ONE all-or-nothing write (`sheetsClient.atomicWrite`, the write the
   catalogue entry approval uses), sent once, carrying together:
   - column A, and the updated-at cell, of every row of both bales. Each row
     gets the partner's column A cell exactly as it is stored (read
     unformatted in step 2: a number stays a number, text stays text). A bale
     whose rows hold its number in two forms stops the switch. (A bale edit
     today writes through another call, which turns every digit string into a
     number; `atomicWrite` stores a string as text, so the stored form must be
     copied.);
   - the history rows of section 7, with their Current cells written as plain
     cells in this write;
   - the request's own done mark (`approvalQueueRepository.actionJSONOp`).
8. The stock cache is cleared at once, also after an unclear answer. If the
   write's answer is not clear, the witnesses are read back. Three answers:
   Google refused the write (`Nothing was saved (…)`); a witness is there (all
   of it is saved: go on); it cannot be told (`It is not known whether bales
   759 and 756 were switched. Do not reject. Tap ✅ Approve again in a
   minute.`). The next ✅ Approve finds a witness of step 3, or finds the
   bales untouched and writes then.
9. Read both bales' rows fresh (never from the cache) and the waiting requests
   once more. If any row is not as it was written, or a request naming either
   number appeared meanwhile, every admin is told with the rows. Nothing is
   undone by the bot.
10. The request is marked approved (its last write), and the admins are
    told. (As built, the AuditLog line rides in the one write of step 7.) If
    the status write fails, the request is read back: when it reads approved
    (the write landed and only its answer was lost) the approval carries on,
    for every kind of request. Else the next ✅ Approve finds a witness,
    writes nothing to stock, and finishes. The approving admin's message for
    that case says `Applied. Only the request could not be marked approved
    (…). Tap ✅ Approve again from 🛂 Approvals: it closes the request and
    changes nothing twice.`

A request that is already done cannot be rejected (`This switch is already
saved. Tap ✅ Approve to close it.`): the reject path looks for the same three
witnesses on fresh reads.

Also in the build, because a switch writes by row number:

- Every bale edit and the single 📥 Receive Goods approval run under the same
  `bulk_receive_goods` lock, so none of them can add a row while a switch
  writes. (Today a plain bale edit and a single receipt take no such lock.)

## 6 · While a switch waits, both bales are frozen

The hold works both ways and is read from the waiting requests alone, so it
holds across a restart and across two bot processes during a deploy.

**The one condition it stands on: whatever changes stock names its bales on
its own request BEFORE it changes stock, and stays named until it is done.**
Then:

- **The switch waits for everything else.** It is not approved while any other
  waiting request names either bale (rule 5).
- **Everything else waits for the switch.** A step that would change stock for
  a bale named by a waiting switch is refused before anything is written:
  `Nothing was changed: bale 756 is in a bale switch that is still waiting
  (R-4F72). Decide the switch first, then approve this again.`

Whichever of the two looks second sees the other: the switch has been waiting
since it was sent and stays waiting until its own last write, and the other
request has named the bale since before its stock change.

Who names its bales today, checked against the code:

| What changes stock | Names its bales before the change? | In the build |
|---|---|---|
| a sale, a return, a revert, a bale edit, a one-bale price change | yes, from the moment it is raised; its request is marked approved by its LAST write, after its stock write | the check, once, in `inventoryService.executeApprovedActionInner`, before any action runs, on the waiting list it has just read (a switch does not hold itself) |
| a transfer dispatch sent for an admin's review | yes: the picked bales are parked on the row (`pendingDispatch`) before anything flips | the check FIRST, before the dispatch writes an id to a picked row or parks anything, and again when the admin approves it |
| **a transfer dispatch by an admin (pick and flip in one step)** | **no: today the row gets its bale numbers only AFTER the flip, and the flip finds its rows by id alone** | **it parks its picked numbers on its row first (the same field), then checks, then reads the stock and flips; and a flip by id refuses a row whose number is no longer the number picked (`Stock changed while dispatching`)** |
| a transfer receipt, a partial receipt, the return of a rejected load | they act only on bales on the road, which rule 2 excludes, and the row names them | the check, for completeness |
| a design-wide price change, a design's category | name no bale; they write a cell that belongs to the cloth and stays on its row | nothing: harmless at any moment |
| a receipt (single, or a container) | adds rows at the bottom, under the `bulk_receive_goods` lock (section 5) | nothing more |
| a warehouse rename | rewrites the store of every row | nothing: the switch then finds its bales not as when sent, or is already done (the third witness does not compare the store) |
| `/revert_packages` (an admin's command, no approval) | acts only on sold rows; a bale in a waiting switch has none | named on the smoke list |

A smoke check keeps this list closed: every call of a stock-changing function
of `stockEngine`, written `stockEngine.x(` or `require('./stockEngine').x(`,
must sit in a file on an explicit list, so a new caller cannot appear without
its check.

**Seen before the work is done.** The dispatcher's bale picker reads the
waiting switches of its store when it opens: a held bale is drawn `🔒 759`,
its tick is not taken, and the card says `🔒 759: in a bale switch that waits
for an admin (R-4F72). It cannot be loaded until the switch is decided.` A
tap on a held bale reads the holds once more (a read that fails lifts
nothing). **Changed 20-Dec-2026 (EDB-4 review):** a bale whose switch was
decided meanwhile is no longer "ticked like any other". An approved switch
has changed what the two numbers are, so once a request that held ANY bale
of the picker was decided the picker is read again from the stock: the
ticks that still stand are kept (never on a bale held now), that tap ticks
nothing, and one line says so (`🔓 R-4F72 was decided: the bales here were
read again. Check what is ticked.`). Its chips then carry a revision
(`trf:bl:t:0:r1`; in the bales-and-thans picker the tail `r1` on the
screen's name), and a late tap of an older chip is answered `The bales were
read again — use the card on screen.` A store rename now waits while a
switch names the store (`specs/EDB-4_SALE_ON_WRONG_BALE.md`, section 14).
A switch raised after the picker opened is caught when the dispatch is sent
(`Nothing was moved: bale 759 is in a bale switch that is still waiting
(R-4F72). It is free once an admin has approved or rejected the switch.`).

**A row that had no id of its own.** A legacy row is read as a stand-in for
its position (`BAL-LEGACY-<row>`), and a dispatch or the back-fill script may
give it a real id later. A switch that waits on such rows compares them by
position and by their other cells: an id that appeared since changes nothing.

If a sale and a switch both wait on one bale, an admin rejects one of them.
The right one to reject is the sale: it was picked from the crossed
description, and it is raised again after the switch.

## 7 · The log

- **Bale history (BaleMovements), one row per bale, in the one write:**
  `BaleNo 759 · Kind switch · Ref with 756 | was 5t · Design / Shade / Thans =
  what 759 holds after the switch · FromState = ToState = available @ Kano
  office · User approval:<request>`. It becomes that bale's Current row. The
  history reader (`baleRenumber.resolver`) does NOT follow a `switch` row:
  every earlier row written under 759 stays with 759. No `renumber` row is
  written for the numbers.
- **Only when the two designs differ:** one more row per bale, `BaleNo 759 ·
  Kind renumber · Ref was 759 | <old design>`, so the label's earlier rows
  follow it to its corrected design. Written with no Current flag. This is a
  new use of the `renumber` row (same number, the design alone differs): the
  reader already reads it (checked offline in eight cases, and a switch back
  returns every row to its label), but rule 6d must name it.
- **The Current cells** are written as plain cells inside the one write: the
  flag comes down on every older row of both bales (under the old and the new
  design), goes up on the two `switch` rows, and is left empty on the design
  rows. `baleMovementsRepository.append` is never used here (it flags every
  row it writes).
- **AuditLog:** one `switch_bales` line: both numbers, the store, the
  container, each bale before and after (design, shades, thans, yards, price),
  every row with its row number and id, both photos, the request, both admins.
- **The request** stays in 🛂 Approvals under ✅❌ Decided with both photos and
  the before and after card, and in 📨 My Requests.
- Printed history is not rewritten. Under the rule nothing was ever sold from
  either bale, so no invoice, ledger line or customer supply names them.

One reader is taught the switch in the same release (display only):

- **📗 Movement (`/movement`).** A move logged before a switch carries the
  than count the sheet held then. The reader compares each earlier move of a
  bale with the `was Nt` of the FIRST `switch` row of that bale (by the
  history reader's identity) written after the move: equal means the whole
  bale moved, and it is counted with the bale's true thans. A move with no
  later `switch` row is read as today. Without this an old whole-bale move
  reads as loose thans, with a loose than that never existed in the opening
  (run offline on today's reader). **Limit:** a bale that reached its store in
  parts (several rows, none carrying the whole count of that time), or whose
  count was changed since by ✏️ Edit Bale's add-a-than, keeps reading its old
  moves as loose thans. The stock itself is right.

## 8 · What does not change, what a build touches, and the sign-offs

Does not change: no sheet column, no new sheet, no Settings key, no change to
the main controller or to `approvalEvents.js`. The number correction keeps its
rule (a number that is in the sheet is refused); the switch is the one
exception: a number another bale carries, under the rule of section 3.

**Sign-offs a build needs from the owner:**

1. **A new request type `switch_bales`** (two admins, tap only, never typed),
   with its entries in `src/risk/evaluate.js` (`WRITE_ACTIONS`,
   `ALWAYS_APPROVAL_ACTIONS`, `DUAL_ADMIN_ACTIONS`, the label). A type of its
   own means the number-correction code never sees a switch. The review found
   that a switch carried as a number correction (`edits.number`) is taken by
   the existing path as a half-done correction on a second Approve, and one tap
   then merges the history of both labels for good.
2. **BUSINESS_RULES**, five sentences:
   - rule 1, the 03-Dec amendment "the new number is on no row of the stock
     sheet": two numbers that are both in the sheet may be switched, under
     section 3;
   - rule 1, "The bale's history follows it": after a switch the history
     stays with the printed number, not with the rows;
   - rule 1d, "Never there: status, customer, sale date, price … warehouse":
     a switch may change the price shown under a number (the price stays with
     the cloth);
   - rule 1d, "Deferred by the owner: removing a than": a number listed with 6
     thans may read 5 after a switch; no row is deleted;
   - rule 6d: the new kind `switch`, and the `renumber` row used for a design
     alone.

Files: `src/flows/editBaleFlow.js` (the number step, the card, two photos,
Send);
new `src/services/baleSwitch.js` (the rule for both bales, the plan, the
apply, the witnesses, the read-back, the freeze helper);
`src/services/baleEditService.js` (`requestNamesBale` and `numberProblem` learn
the switch; every apply under the lock); `src/services/baleRenumber.js` and
`src/repositories/baleMovementsRepository.js` (row builders, no write);
`src/services/inventoryService.js` (the executor branch, the freeze check, the
reject guard, `afterApplyHint`, `afterClosed`, the receipt under the lock);
`src/services/transferService.js` (an admin's dispatch parks its picked bales
before it flips; the freeze check at each stock change), `transferRepair.js`;
`src/repositories/inventoryRepository.js` (a flip by id also checks the number
picked; an unformatted read of column A); `src/services/approvalCards.js`,
`approvalRegistry.js`, `src/flows/approvalsInboxFlow.js` (the group
📦 Stock intake, beside the bale edit), `src/services/approvalReminder.js` (the
card, the one-line summary, the duplicate rule on the sorted pair, a chip per
photo in the inbox, both photos sent again with the reminder);
`src/services/designMovementService.js` (the reader of section 7);
`src/services/consistencySentinel.js` (nightly checks: a switch that is
rejected or waiting while the sheet shows it done; two `switch` rows of one
request; a transfer whose stored number differs from its rows' number);
`scripts/smoke.js`; `src/risk/evaluate.js` (sign-off 1); tests;
`docs/BUSINESS_RULES.md` (sign-off 2).

Tests a build must have: the eight history cases of the review (same and
different designs; no history, an earlier transfer, an earlier correction, a
switch back); a second Approve of a finished switch writes nothing; Approve
after an unclear write; reject after a finished write; each refusal of section
3; the freeze both ways; the forced orders "switch reads, sale lands, switch
writes" and "an admin's dispatch picks, the switch writes, the dispatch flips"
(reproduced offline against today's code: the wrong label goes on the road);
a move logged in parts and a bale switched twice in `/movement`; two photos,
an album, the same file twice, a photo sent as a file; the apply under a
timeout; every card on a bot that refuses what Telegram refuses.

## 9 · Limits and known effects

- **Old stock.** For a bale received before the bale history was kept, a than
  that was sold and returned long ago is not seen by rule 2. The card prints
  both prices whenever they differ, which is where such a sale leaves its mark.
- **The id text.** A row's id reads `BAL-<day>-<number at intake>-…`. After a
  switch the rows under 759 carry ids that read 756. No reader takes the
  number from the id; a person reading the sheet by hand may.
- **A cart or screen opened before the switch** still shows the old
  description. A sale raised from it afterwards sells the right than (by the
  label), but its card and invoice print the shade and length the seller saw.
  The notice to the store's people (question 6) is the guard; the invoice built
  from what was sold (HLD-1, step 1) is the cure.
- **A sheet sorted or edited by hand in the seconds of the write** cannot be
  stopped by any lock. Step 9 of section 5 tells every admin.
- **Two bot processes during a deploy.** The freeze holds, because it reads
  the waiting requests. The locks of section 5 do not. If the same switch is
  approved in both processes within the same seconds, the bales are still
  switched once (the write carries fixed values), but each bale gets two
  `switch` rows of one request and two Current rows. Readers treat two
  `switch` rows of one request as one, and the nightly check reports it.
- **A closed transfer's bale list (`📦 view all`), not corrected in this
  build.** It finds its bales by the rows' ids, which travel with the cloth.
  For a transfer that moved one of the two bales before the switch, the list
  then prints the OTHER number under the old description, and puts the number
  that really travelled under `design not recoverable`. The same already
  happens today after a number correction. Display only. Correcting it (the
  transfer's own numbers, each with what its label holds today, for transfers
  closed before the switch) is sized apart and waits for the owner's word.
- **A legacy transfer card** (one that stored no bales per line) may drop a
  switched bale from its dispatched line. Display only.
- **A refused approval** still opens with the generic line `Approved but
  execution failed:` although the request is still waiting. The same holds
  for a sale, return or bale edit refused by the freeze of section 6: it is
  refused at its last step, so for a sale the admin has already walked the
  wizard (customer, rates, payment), and the person who raised it is told "was
  approved but could not be completed" while the request still waits. Both
  wordings, and an earlier check at the wizard's first step, are in
  `approvalEvents.js` (the owner's word).
- **Two photographs of one label cannot be told apart by the bot.** It refuses
  only the same file sent twice. The second admin checks each photo's label
  against the bale its caption names.
- **A design corrected with ✏️ Edit Bale leaves no history row** (older than
  this build; section 11 names it). The switch's own "nothing was ever sold"
  test does not lean on the design (rule 2). The other readers of the bale
  history (`/movement`, the customer's supply ledger, Data Health) still lose
  such a bale's earlier rows at the design change.
- **An old bale known to the history alone.** When the sheet no longer holds
  a bale's rows (deleted by hand) and its history carries no sale, rows of
  its number in the same container are read as the label's own earlier rows
  after a switch.
- **A status write that fails twice** (the write lands, its answer is lost,
  and the read-back fails too): the request is closed, the approving admin
  is told to tap Approve again, and that tap answers "already resolved". The
  switch is written and logged; only the notices to the other admins and to
  the store's people were not sent.
- **🔔 Remind approvers** re-sends a switch's two photos; it does not re-send
  a plain bale edit's label (the hourly reminder does).
- **Not covered:** a pair with a sold than (section 11); a bale in two stores;
  two bales of two containers.

## 10 · How the proposal was checked

(Before the build. The build's own checks are in section 16.) Nothing ran on a
phone or on the live sheet. Offline, with made-up stock and the repository's
own stand-ins:

- **Investigation (four helpers):** the owner's refusal reproduced word for
  word; the spare-number route run through the real door; two `renumber` rows
  shown to merge both bales' history; a column A exchange tried in eight stock
  states (it is exactly right only for the pairs section 3 allows).
- **Attack on the first draft (four reviewers, each finding checked by a
  second one):** 38 findings: 29 confirmed, 8 plausible, 1 refuted; 3 major.
  All are taken into this text. The three major ones: a switch carried as a
  number correction (section 8, sign-off 1); a sale landing between the
  switch's read and its write (section 6); and an older fault in today's bale
  edit (section 13).
- **A last narrow check of the corrected text (three reviewers, each finding
  checked by a second one):** 22 findings: 16 confirmed, 6 plausible, none
  refuted; 1 major, 15 minor, 6 nits. The major one: an admin's direct
  transfer dispatch writes its bale numbers on its request only after it has
  changed the stock, and finds its rows by id alone, so the first freeze did
  not cover it (reproduced offline: the wrong number goes on the road).
  Section 6 now makes that dispatch name its bales first. All 22 are taken
  into this text.
- **A check of the owner's change of 15-Dec (no Switch button; the card opens
  from the typed number): two reviewers, each finding checked by a third:**
  13 findings (11 confirmed, 2 plausible, none refuted; none major after the
  check; 10 minor, 3 nits) and 3 further points. All are taken into sections
  1, 3 and 4: the request carries the rows the card showed; what happens to
  other changes, an earlier correction and a held photo; older buttons and a
  newly typed pair while a switch card waits; what "another bale carries it"
  means, with two more refusal lines; the history read only when needed; the
  prompt's wording. **The corrections made after this last check were not
  checked again.**

## 11 · A pair with a sold than (not in this build)

Kano office sells than by than, so the crossing may be noticed only after a
than has gone. Then:

- **Both bales have the same number of thans:** correct each bale with ✏️ Edit
  Bale (design, shade, lengths). The sale stays with its label and its than
  number, and the sold than then reads as the cloth that really went. Where
  the sold than's length differs, the customer's supply views then show the
  new length while the invoice and the ledger keep the billed figure: the
  card warns, and the money is reconciled by hand (rule 1d, deferred). If the
  two designs differ, Data Health reports the sold than every night until the
  design link of section 7 exists for a plain edit (the owner's word, open
  since EDB-2).
- **The than counts differ:** no door can correct it today. It needs either
  "remove a than" (deferred by the owner, shape undecided) or a switch that
  moves the sale to the same than number of the other rows. Both change what a
  customer was supplied, so both need the owner's rule first: which than the
  sale stays with, and whether the customer's yards are corrected.

## 12 · What the owner has decided, and what is still his

Decided by the owner (15-Dec-2026):

- only the bale number is swapped (section 1);
- no Switch button: the switch lives in the bale-number step of ✏️ Edit Bale
  and opens from the typed number (section 4);
- the switch card as shown (section 4, step 3), with no line above it;
- "All other looks good. Go ahead with the deployment": the recommended
  answer of points 1 to 6 and 8 below stands. Point 7 needs no answer before
  the build: the door itself says, when he types the number, whether 759 and
  756 can be switched and why not.

The points, as the final proposal put them to him:

1. **The rule of section 3** (both bales on the shelf, nothing ever sold from
   either, one store, one container, nothing waiting). Recommended: yes.
2. **A new request type `switch_bales`** with its entries in
   `src/risk/evaluate.js`. Recommended: yes.
3. **Two photos, always:** each bale's label together with its cloth.
   Recommended: yes.
4. **Two different admins, checked again when it is applied,** so a sole admin
   can never switch alone. Recommended: yes.
5. **The rule text** in BUSINESS_RULES (rules 1, 1d, 6d). Recommended: yes.
6. **Tell the store's dispatch and warehouse people after a switch** (one
   line naming both bales and what each now holds). Recommended: yes.
7. **Bales 759 and 756 today:** are both on the shelf at Kano office, with
   nothing sold from either? Two screenshots of the bale cards (type `759`,
   then `756`) answer it, and show whether the than counts differ.
8. **The older fault of section 13:** fix it now, as its own small change?
   Recommended: yes.

## 13 · Found on the way (older than this proposal)

Fixed in this build: the first three points below (the label photo in its own
commit, FIX-EDBPHOTO; the status word; the lock). The fourth waits for the
owner's word.

- **A label photo sent as a File reaches no admin.** ✏️ Edit Bale stores it,
  but the other admin is sent the picture only when it came as a photo. And a
  bale edit's photo is never shown in 🛂 Approvals or in the hourly reminder
  (the card only says `📎 Label photo attached`). Reproduced offline. Fix:
  send the label through `approvalCards.forwardAttachmentsToAdmins` for both
  kinds, add the photo chip to the inbox, forward it again with the reminder.
  None of these files needs the owner's word. FIXED: a label sent either way
  reaches the other admin, opens from a chip in 🛂 Approvals, and is sent
  again with the hourly reminder.
- **The refusal says "on the shelf" for a bale with a sold than or a than on
  the road** (`baleEditService.statusWord` answers "on the shelf" whenever any
  row is available). FIXED: `partly sold`, `partly on the road`.
- **A plain bale edit and a number correction read the stock and then write
  with no lock against a sale approved in between.** For them the effect is
  small (the than keeps its own bale). The freeze of section 6 does not cover
  them; putting them under the lock (section 5) narrows it. DONE: every bale
  edit and the single receipt run under the `bulk_receive_goods` lock.
- **↩️ Revert this sale, for a sale whose goods were already returned and then
  sold again, un-sells the later sale** when no number correction ever touched
  the bale (that path has no buyer or day test; the corrected path has).
  Reproduced offline. A fix changes the revert, so it needs the owner's word.

## 14 · Bales 759 and 756

- **Nothing sold from either, both on the shelf in one store:** ✏️ Edit Bale →
  type `759 to 756` → a photo of each bale (its label and its cloth) →
  ✅ Send for approval → the other admin approves. The door says at the first
  step whether the two can be switched, and why not.
- **A than already sold:** section 11.

## 15 · Build plan and size

Five commits, each with its tests, then independent review:

1. the fix of section 13 (the label photo), alone;
2. the freeze's ground: an admin's dispatch parks its picked bales before it
   flips, a flip by id checks the number picked, bale edits and the single
   receipt under the lock (each is right without the switch);
3. the switch (service, door, request type, cards, log) with the freeze;
4. the movement reader of section 7 and the nightly checks;
5. rules, this spec, the project note, a one-page staff guide.

About 35 to 50 hours of work including two review rounds: 5 to 6 working
days. Nothing goes live without the owner's word.

## 16 · As built (15 and 16-Dec-2026)

Built in the five commits of section 15 on the owner's word of 15-Dec-2026
("All other looks good. Go ahead with the deployment."), reviewed, corrected
and deployed on 16-Dec-2026. Deployed alone: the audit-report unit (AUD-D2)
and the other waiting work are not part of it.

### Where the build differs from the text the owner signed

Each is a build decision; none changes what the owner approved on the card.

- **No line above the card** (his third message). The store people's line
  after a switch does not speak of the sheet either (`🔁 Bales 759 and 756:
  the records were corrected.`): how the records are kept is internal.
- **The audit line rides in the one write** (section 5 planned it after the
  write): the numbers, the history rows, the audit line and the request's
  mark land together or not at all.
- **The notices go out after the request is closed** (`afterClosed`), so
  nobody is told of a switch whose request still waits.
- **No freeze check at a transfer's receipt or at the return of a rejected
  load** (section 6 listed it "for completeness"): both act only on bales on
  the road, which a switch never holds.
- **Three more refusals than the signed table:** a bale whose number is
  stored in two forms; one bale with thans in two stores (it is one bale, the
  reason is the two stores); more than one bale of the same design and
  container under one number.
- **The rule gained two clauses in the review of the build** (section 3,
  rules 1 and 2): an old bale of the same number that has the design of the
  bale about to take that number stops the switch; and the "nothing was ever
  sold" test goes by number and container, not by design.
- **The reminder and 🔔 Remind approvers send the two pictures BEFORE the
  card** (the card says "Two photos above"); in 🛂 Approvals the card says
  "below" and the two chips keep both pictures on screen together.
- **A switch is asked by an admin in Railway `ADMIN_IDS`**, said at the door.
- **The dispatcher's picker marks a held bale** (`🔒 759`) and does not tick
  it; the freeze is asked before a dispatch writes anything to a picked row.
- **A status write whose answer is lost** is read back, for every kind of
  request: when the request reads approved the approval carries on (the
  transfer's "a new customer was decided" notice now goes out at once in
  that case; its own fallback stays for a read-back that fails too). Only a
  request id that sits on ONE row is read back this way.
- **Nightly checks C12 to C15** (Data Health): a switch written while its
  request waits or was rejected (a rejected one only on its own mark or
  history rows); two `switch` rows of one request; an open transfer whose
  rows carry another number; a dispatch an admin started that did not finish
  (C15 looks where the bales are: still on the shelf, `Dispatch the transfer
  again or decline it`; on the road, `Do not dispatch it again and do not
  decline it: tell the developer, the transfer needs a repair`; on the road
  with ANOTHER open transfer that picked them since, `Its bales went on the
  road with transfer … since. Dispatch this transfer again or decline it`).
- **The smoke list (S55)** covers the callers of `stockEngine` and the files
  that call the stock sheet's own writing functions, under any local name
  (a name bound later, a second name, a holder object, a destructure from
  the name). It lives in `scripts/stock-writers-scan.js` and has its own
  unit test, so the guard cannot be switched off unnoticed. Comments are
  taken out by reading the code, so a `//` or `/*` inside a string or a
  regular expression hides nothing; a test compares that reading with a
  JavaScript parser on every file of `src` and `scripts`. It is a tripwire
  for the ordinary forms, not a proof: it does not follow the module through
  a function call into another file under a new name.
- **Left as it is, on purpose:** a number that could not be read as a number
  keeps the prompt's sentence about a switch (section 4).

### What the reviews of the build found

Offline only: nothing has run on a phone, on live Telegram or on the live
sheet. Made-up stock, people and requests.

- **Commits 1 and 2** (the label photo; the freeze's ground): each built, then
  read by an independent reviewer. No major fault. A flip that lands and then
  answers with an error keeps the transfer's note of its bales (so they stay
  held); the wording of the park's failure was corrected.
- **The switch, round 1** (four reviewers: the write, the rule, the freeze,
  the door; each finding attacked by a second reviewer): 26 findings, all
  confirmed or plausible, none refuted. Two were major, both in the rule and
  both closed with tests: a sale recorded under a bale's earlier design was
  not seen (a design corrected with ✏️ Edit Bale leaves no history row), and
  a switch could give a bale the identity of an old sold bale of the same
  number. Neither can happen now. The others were minor: who is told and
  with which words on rare failure paths, the dispatcher's picker, the two
  photos in 🛂 Approvals, a Send that raced a re-typed pair.
- **The corrections, round 2** (three reviewers, each finding attacked by a
  second reviewer): 8 points, none major. Six were closed with tests: with
  two designs a sale recorded with no container could be refiled under the
  wrong design by the switch's own design link (now refused); the picker
  kept a bale locked after its switch was decided; the nightly check and the
  door advised "dispatch again or decline" also when the load was already on
  the road; a dispatch in progress was called a stopped one; the status word
  spoke of two bales as one; the read-back trusted a request id found on two
  rows. One was refuted by the code (the door is open to admins only), one
  was a widening of the smoke list, done.
- **Faults planted in the code to test the tests:** 246 single faults in the
  first build, one at a time: 156 were caught by the tests. Of the 90 that
  were not, about half could not change any outcome; for the others tests
  were added (each check of the rule on its own, the approval's re-checks,
  the witnesses, the audit line, the lock, the duplicate rule, a single
  receipt whose every number is live, the smoke list itself). 22 more faults
  were planted in the round-2 corrections: 21 caught, and a test was added
  for the last. 44 tests were added in this step.
- **The round-2 corrections, last check** (16-Dec; two reviewers, each
  finding attacked by a second reviewer): 6 points, none major, none that
  moves stock or money. Five were closed with tests: with two designs a sale
  with no container under the design the label is ABOUT to take was let
  through (after the switch it read as the label's, and the pair could not
  be switched back); a pair whose own container cell is empty was refused
  for a sale that does name its container; the smoke list missed a
  destructure from a bound name and a call written after a string holding
  `//` or `/*`; the nightly check called bales "on the road" for a stalled
  transfer when ANOTHER transfer had picked and sent them since; the
  picker's re-read of a held bale could write an older session back over a
  Cancel or a next-line tap made during the read. One is recorded as a
  limit (below: a history row with no container that is not a sale).
  20 more faults were planted in these corrections: 18 caught at once, one
  that cannot change an outcome, and a test was added for the last.
- **Not checked by another reviewer:** these last corrections themselves
  (they were checked by their tests and by the planted faults).

### Not done, the owner's word

- **A pair with a sold than** (section 11).
- **↩️ Revert this sale** on goods returned and sold again (section 13).
- **A design-only ✏️ Edit Bale writes no history row** (sections 9 and 11):
  the switch does not lean on it, the other history readers do.
- **A dispatch whose move landed but whose transfer was not updated** (the
  answer was lost twice): the transfer keeps the note of its bales, Data
  Health reports it every night, and the transfer row is repaired by hand.
  A step that finishes such a dispatch by itself is not built.
- **When the waiting requests cannot be read as the dispatcher's picker
  opens**, nothing is marked; the dispatch itself asks again and refuses.
- **The generic lines of `approvalEvents.js`** when an approval is refused
  (`Approved but execution failed:`, `was approved but could not be
  completed`, the raw request id in that line): the request still waits.
- **A closed transfer's bale list after a switch** (section 9).
- **🔔 Remind approvers does not re-send a plain bale edit's label.**
- **A history row with no container that is not a sale** (a transfer, a
  receipt), of an OLD bale with the same design and number as one of the
  pair, when no history row of that old bale names a container: before the
  switch it already read as either bale's; after a switch of two designs it
  follows the label to its new design and keeps its `Current` mark (the
  movement log takes that mark down by exact container, as for every other
  movement). It changes no stock and no money. Refusing such a pair would be
  a new reason the owner has not seen; his word.
- **The switch back, on legacy stock only.** With two designs, when an OLD
  sold bale on the sheet has the same design and number as one of the pair
  and one of the two names no container (an empty container cell), the
  switch is allowed: afterwards the two no longer read as one bale. The same
  switch again is then refused by rule 1 (`another bale 759 of design 9059
  is already on the sheet`), because it would put back two bales that read
  as one. Nothing is written by the refusal; such a pair is put back by
  hand. A number of the December containers cannot meet this (their upload
  refused every number that was on the sheet). An exception for "the state
  that was there before" was weighed and not built: it would have to prove
  from the history that the old bale was already there.
- **A tap on a bale that is still held** changes nothing and says nothing
  more: the card already says why. **The nightly check stays cautious** when
  a stalled transfer's bales were sold or received elsewhere (`could not be
  told`), although a decline is harmless there.
- **A direct swap of a pair with thans in two stores, or of two containers.**
