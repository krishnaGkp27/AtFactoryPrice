# CAT-E1 — catalogue entry: an employee enters, one admin approves

**Status: since 05-Dec-2026 CAT-L1 replaces the count rule** (`specs/CAT-L1_CATALOGUE_LOADS.md`). Wherever this document says a line with no customer is a count that replaces the recorded number, CAT-L1 is what holds: such a line adds, and every approved entry is one load.

Owner, 04-Dec-2026, approving the catalogue screens (CAT-H1): "There will be
entries made for this through one admin approval, entered by one of the
employees in the company as a sheet or in the typing."

The layout and five choices were shown to him the same day (the second part
of https://claude.ai/artifact/Rfh6vLmN94soQJCnDim97K). His answer: **"Go with
your recommendations and deploy"**.

Built 04-Dec-2026, reviewed independently three times the same day, then once
more on the last corrections alone (§11), and corrected after each round. Tested offline only: nothing here has run on a real phone or a real sheet
yet (live check: §9).

## 1. What was there

- 🗂 Manage Catalog Stock: admins only, written to the CatalogStock sheet at
  once, no approval, one design + size + place at a time.
- 📦 Supply Catalog, 📋 Loan to Marketer, ↩️ Return Catalog: one catalogue
  line per request, one admin approves.
- No sheet upload, no way to enter many lines at once, and no way for an
  employee to say "this is what we hold" or "this customer already holds
  one" (the position before the bot kept the record).

## 2. The owner's decisions (locked)

| # | Decision |
|---|---|
| D1 | ~~**A line with no customer is a COUNT.** It replaces the number recorded as with us for that design, size and place. The card shows the old number beside it.~~ **Replaced by CAT-L1 on 05-Dec-2026:** a line with no customer is an INBOUND that adds, and every approved entry is one load (`specs/CAT-L1_CATALOGUE_LOADS.md`). |
| D2 | **Who may enter:** the employees of the departments that list the new tile (`catalog_entry`), and every admin. An admin's own entry is approved by one OTHER admin. |
| D3 | **🗂 Manage Catalog Stock stays** as it is, for an admin's quick corrections with no approval. |
| D4 | **A customer who is not on the customer list is not read.** The employee adds the customer first, through ➕ Add Contact (BUSINESS_RULES §9). |
| D5 | **Sign-offs given:** a new request type `catalog_entry`, approved by ONE admin; changes in the main controller for the tile, the taps, the file and the typed lines. |

Locked as BUSINESS_RULES §23.

## 3. The door

Tile `📥 Catalogue Entry` in 👥 CRM → 🧑‍💼 Marketers, beside 📊 Catalog Tracker.
An admin sees it at once. An employee sees it once their department lists
`catalog_entry` (Departments sheet, `allowed_activities`). A marketer, a
salesman or a customer never.

The menu only hides a tile, so the door checks the person itself: at the
tile, at every tap, at every typed line and at every file. A person whose
department drops the tile while the door is open is shut out at the next
step. A check that cannot be made (the Users or Departments sheet did not
answer) is not a "no": the entry is kept, and the card reads `It could not
be checked just now whether Catalogue Entry is open to you. What you sent is
kept. Tap 🔄 Try again in a minute.` A tap in that state is answered and
changes nothing; a sheet sent in that state is said to be not read. ❌
Cancel needs no check: leaving is always possible.

The door opens in the person's own chat with the bot and nowhere else. What
they write or send in a group while the door is open is not the entry, and
no card is ever drawn in a group.

```
📥 Catalogue entry

Send what you counted, one line each:
design, size, place, quantity

With a customer? Add the name and the day it was given.

7001, Big, Store One, 3
7001, Big, Store One, 2, Customer name, 15-Jul-2026

Or send a sheet (.xlsx or .csv) with the same columns.
Places: Office Two · Store One
[📄 Get the sheet template]
[❌ Cancel]
```

The example lines use a design that already has a catalogue and the first
place the bot knows.

Two ways in, one check card:

- **Typed**, inside the door: one line per entry. Cells between commas, or
  between tabs (rows copied out of a spreadsheet). A cell written inside
  quotes keeps its commas (`"Bello, Sons"`). A first line that names the
  columns is the map and is passed over.
- **A sheet** (.xlsx or .csv, up to 1 MB): the first sheet of the file that
  is not hidden, the columns `Design · Size · Place · Quantity · Customer ·
  Given on`, found by their names when the first row names them, else by
  their position. The sheet is the rows that HOLD something, from the first
  filled cell to the last (up to 1,000 rows): borders or formatting far
  below the entries do not make it long, and a lone value far below is
  named by its row. A sheet wider than 26 columns is refused, never cut (a
  column the bot does not see could be the customers). A CSV keeps every
  cell as the text it is, and is read as UTF-8 when it is (what Google
  Sheets writes), else in the PC's own alphabet. A workbook that counts its
  days from 1904 (an older Mac Excel) is read to the right day. `📄 Get the
  sheet template` sends a ready .xlsx: the sheet "Entries" holds the column
  names and nothing else, the sheet "How to fill" the rules and the places.

**The row that names the columns** is the map (its first cell is `Design`,
or two or more of its cells are column names). It is looked for among the
first three filled rows: a title above it is reported as not read (`it is
above the row that names the columns`). Every name in it must be one the bot
reads, and each column is named once. Otherwise nothing is read and the card
says why: `The first row names a column the bot does not read: "Serial". The
columns are Design, Size, Place, Quantity, Customer, Given on.` A column the
bot would have to ignore, or choose between, is where a wrong number comes
from. (A column with such a name and NOTHING under it is passed over: it
loses nothing. A column called `Date` is not "Given on": on a count sheet it
is the day of the count.)

### Typed lines add up; a sheet replaces

Telegram cuts a long message into several. So the lines of every message
sent while the card is open belong to ONE entry, numbered in the order they
were sent, and one card is drawn for all the parts of one paste.

- More typed lines are added to a typed entry, one message after another
  (one line per message is fine).
- **A card that can be sent is never spoiled by what is sent after it.**
  Lines that would take the entry past 150 lines, or past one approval card,
  are not added: `With those lines the entry would be too long for one
  approval card, so they were not added. Submit what is on the card, then
  send the rest as a new entry.` An entry that was too long from its first
  message is shown whole, with `Send it in parts of about N lines`.
  After such a refusal **the entry takes no more typed lines** until it is
  submitted or started again: a long text that Telegram cut in two is never
  half added (its second part alone would have fitted).
- **A long text cut in the middle of a line.** Telegram cuts a text longer
  than 4,096 characters into several messages, and some of its apps cut it
  wherever the limit falls. `7002, Big, Store One, 12` can arrive as `…, 1`
  and `2`. So where a full-size message is followed by another, the line
  before the cut and the line after it are refused TOGETHER unless both are
  whole, valid lines: `a long message was cut in two here, and this line or
  the one beside it may have lost a part. Send both lines again`. A line
  beside the cut that is not read for a reason of its own keeps that reason
  (and, for an unknown place, the list of places), with the cut said after
  it.
- A sheet replaces whatever the entry held. A line typed while the sheet was
  on its way is answered with the sheet's notice, not dropped in silence.
- Lines typed onto a sheet's card are not mixed in: the card says to correct
  the sheet and send it again, or to tap ✏️ Send again and type instead.
- ✏️ Send again starts over with nothing kept.
- While the door is open every typed line is the entry's. A line the door
  cannot read is shown as not read, and is never sent.

**One thing at a time.** A message, a file and a tap of one person are each
finished before the next begins. A tap never meets a card that is half
drawn. A line that arrives while a card is being drawn is not taken as shown
by that card: its own turn draws its card (also just after the tile, and
just after ✏️ Send again).

**One card, and ✅ Submit sends what it shows.** The card is always the last
message: after typed lines or a file it is drawn as a new message under
them, and the card above comes down. Only that card's buttons work. A tap on
an older card is answered (`That card is an older one. Use the card at the
bottom.`) and its buttons are taken off; so is a tap on the card of a door
that is closed. A tap that comes while a sheet is being fetched, or while a
new card is on its way, waits its turn and then finds its card is the older
one: nothing is sent that the tapped card did not show. A card that arrives
after the door was closed is taken down again.

- **A second tap on the card the door was closed on** (a double tap of ✅
  Submit, a ❌ Cancel tapped while the entry was being sent) is answered for
  what happened: `Already sent for approval (R-4F72).`, or `Already
  cancelled. Nothing was sent.` The receipt keeps its 🔔 Remind approvers,
  📋 Status and 🏠 buttons. One request is raised, never two. (When the
  receipt could not be drawn on the tapped card and went out as a message of
  its own, the tap is told the same and the old card loses its buttons.)
- **✅ Submit on a card that does not show the whole entry** (a line joined
  the entry and its own card has not come) sends nothing, draws the card
  anew under the person's last message and says `More came in after this
  card was drawn. It is updated now: check it, then tap ✅ Submit again.`
- **A sheet whose turn comes after the door was closed** (it was sent while
  ✅ Submit or ❌ Cancel was on its way) is answered: `What you sent arrived
  after the catalogue entry was closed. Nothing was added: open 📥 Catalogue
  Entry and send it again.` When the tile was tapped again meanwhile, a new
  entry is already open, and the answer says so: `… arrived just as the
  catalogue entry was opened again. Nothing was added: send it again.` (the
  same for typed lines).
- **🔄 Try again with nothing kept** shows the door again, not an empty card.

A file's name is drawn as plain text, outside bold and italics (a name with
`_` or `*` in it must not break the card), and a long name is cut in the
middle by whole characters.

### What a line must be

| Cell | Rule |
|---|---|
| Design | a design the stock sheet or the catalogue stock knows (letter case and spaces do not matter; the card shows it as the sheet spells it) |
| Size | `Big` or `Small` |
| Place | an office, store or warehouse the bot knows; the full name, or a beginning of three letters or more that fits one place only (`kano` for `Kano office`) |
| Quantity | a whole number written in digits only (`3`; not `3.0`, `1,000` or `three`): 0 or more for a count, 1 or more for a customer line; 9,999 at most |
| Customer | empty for a catalogue that is with us; else a customer on the customer list (any registered spelling; not one that is waiting for approval, merged, rejected or removed; two customers under one name is nobody; a customer's own name wins over another customer's other spelling, as everywhere on the customer list) |
| Given on | only with a customer; optional; a day not in the future, day first: `15-Jul-2026`, `15 July 2026`, `15/07/2026`, `2026-07-15`, or a sheet's date cell. A real month, a year from 2000 on (two digits are this century, never a year that has not come: `99` is not a day), nothing after it but a time. **In a CSV file** a day in numbers that reads two ways (`7/5/2026`: 7 May or 5 July) is not read: a sheet set to another country writes its days month first |

A line that breaks a rule is **not read**, and the card says which line and
why. Nothing is guessed. Also not read:

- the same design, size and place counted twice in one entry; the same
  customer, design and size twice; a customer line for a holding that is
  already on record;
- **a line with more cells than columns** (`there are more cells than columns
  ("Sons"). A name with a comma in it goes inside "quotes"`; a sheet row:
  `there is something outside the six columns`): one comma too many must
  never move a name into another column. A stray tab on a comma line is a
  space, not a column;
- **a day with no customer** (`a day is given ("15-Jul-2026") but no
  customer`): that is a customer line that lost its customer, never a count;
- a count, or a customer line, for a design, size and place that the
  catalogue stock sheet holds in more than one row (an admin makes them one
  row first; no row is chosen between two, §5).

Characters that cannot be seen (pasted from a chat: zero-width spaces,
direction marks) are taken out before a cell is read.

One entry carries at most 150 lines, and **all of it must fit ONE approval
card** (§5).

## 4. The check card

```
📥 Catalogue entry · 4 lines read, 1 not read

🏬 With us
1. 7001 · 📘 Big · Store One · 3 (recorded 1)
2. 7001 · 📗 Small · Store One · 1 (recorded 0)
3. 7002 · 📘 Big · Office Two · 9 (recorded 9)

👤 With customers
4. 7001 · 📘 Big ×2 · First Buyer · since 15-Jul-26 · from Store One

⚠️ Not read
Line 5: the size is Big or Small, not "Large"

More lines you send are added. ✏️ Send again starts over.
[✅ Submit for approval]
[✏️ Send again] [❌ Cancel]
```

- Lines are numbered as the person sent them (a sheet: `Row 7` is row 7 of
  the sheet).
- `✅ Submit for approval` is offered only when at least one line was read
  and the entry fits one approval card.
- When the catalogue records cannot be read, nothing is shown: the card says
  so, keeps what was sent, and offers `🔄 Try again`. A card never prints
  "recorded 0" for a number it failed to read, and never passes a customer
  line because the ledger was not there to say the catalogue is already
  held.
- A card Telegram refuses for its marks is sent again as plain text.
- The card, a notice above it and the line below it are always ONE message:
  a long card names its last lines by number instead of passing 4,096
  characters.
- After ✅ Submit, once the request is on the approvals sheet the person is
  never told that nothing was sent, whatever fails after that (the receipt
  is sent again as plain text if it cannot be drawn). While an entry is
  being sent, a typed line or `cancel` is answered `This entry is being
  sent. Nothing was added.`

## 5. The approval

`✅ Submit for approval` raises ONE request, action `catalog_entry`, through
the approval gate. Every admin except the one who entered it gets:

```
🔔 Approval required · R-4F72
From: Abdul

📥 Catalogue entry · 4 lines
🏬 With us
1. 7001 · 📘 Big · Store One · 1 → 3
2. 7001 · 📗 Small · Store One · 0 → 1
3. 7002 · 📘 Big · Office Two · 9 → 9
👤 With customers
4. 7001 · 📘 Big ×2 · First Buyer · since 15-Jul-26 · from Store One
[✅ Approve] [❌ Reject]
```

The same card is shown in 🛂 Approvals (under 🧪 Samples & marketing) and by
the hourly reminder. The person gets a receipt with `🔔 Remind approvers`
and `📋 Status`. One admin approves. Nothing is saved before that tap.

**An admin approves what he can read.** The lines of an entry have about
3,300 characters on one card (a Telegram message holds 4,096). An entry
that does not fit is not sent: the check card says `This is too long for one
approval card … Send it in parts of about N lines`. In practice about 75
counts, or about 45 customer lines, per entry.

**The same lines are one request.** Two taps of one Submit are one request.
The same lines sent again while the first request waits, by anyone and in
any order, are refused at the door, and the card names the waiting request.

### What the approval writes

Decided on a fresh read at the tap, then:

| Line | Effect |
|---|---|
| a count, and the recorded number is still what the card showed | the number with us for that design, size and place becomes the count (a row is added when there was none) |
| a count, and the recorded number already equals the count | nothing to change |
| a count, and the recorded number changed since the entry was made | **left alone** and named in the reply: `… the recorded number changed from 1 to 0 since this was entered. Count again.` A supply or a return approved in between is never overwritten by an older count |
| a count, or a customer line, for a design, size and place the stock sheet now holds in more than one row | **left alone** and named: an admin makes them one row, then it is counted or entered again. No number and no ledger row is written for it; the rest of the entry is saved |
| a customer line | the number with customers for that design, size and place goes up by the quantity, and one ledger row is written (customer, size, quantity, the day given, the request), so the customer shows under 👤 With customers and the catalogue can be taken back with ↩️ Return Catalog |
| a customer line whose holding is on record by now, or whose customer is no longer on the list | left alone and named in the reply |

A customer line does not lower the number with us: it records what a
customer already holds, and the count says what is on the shelf. A customer
line with no day reads as held since the day it was put on record. A
customer renamed since the entry was made is written under the name the
list gives them now.

The approving admin AND the person who entered it are told the same thing:
what was saved, and every line that was left with its reason.

### One write: saved whole, or not at all

Everything an approval changes goes to Google as ONE request
(`sheetsClient.atomicWrite`, a `spreadsheets.batchUpdate`), and Google
applies such a request whole or not at all:

- the customer lines' rows on the CatalogLedger sheet;
- the rows of a design + size + place that had none, on CatalogStock;
- every other changed number on CatalogStock;
- the request's own cell on the ApprovalQueue sheet, with `apply.doneAt`
  and a token made for this attempt.

So **an entry is never half saved.** There is nothing to finish and nothing
to undo: either none of it is in the sheets and the request waits, or all of
it is and the request itself says so. One write for the whole entry,
whatever its size (the sheet's write limit is 60 a minute).

- The decision is made on a fresh read of both catalogue sheets, the decided
  requests and the customer list, inside the one catalogue lock (below).
  Nothing can move between that read and the write.
- **A write that fails saves nothing.** When Google refuses it (a quota, a
  request it will not take) the admin reads `Nothing was saved (…). Tap ✅
  Approve again in a minute, from 🛂 Approvals.` Any other error does not
  say whether the write was applied, so the reply keeps to what the sheets
  show: `Nothing is saved as far as the sheets show right now (…). Wait a
  minute, then tap ✅ Approve again from 🛂 Approvals: if the write did
  arrive late, that tap finds it and writes nothing again.` The request
  waits, can be approved again (it is decided afresh on the sheets as they
  are then) and can be rejected.
- **A write that answers with an error but did land** is recognised: the
  request is read back, and its cell carries this attempt's token only if
  the whole write landed. If the request cannot be read back the approval
  stops and says so; the next tap finds the mark and writes nothing again.
- **Saved, and only the request stayed open** (the entry was written and
  marking the request approved is what failed): ❌ Reject answers `this
  entry is already saved: an approval wrote it, and only the request stayed
  open. Tap ✅ Approve to close it.` ✅ Approve closes it and writes nothing
  again; its reply says the entry `was saved by an earlier approval on
  <day>`. Until then the waiting card itself carries `✅ Already saved by an
  approval on <day>. Only the request is still open: ✅ Approve closes it
  (❌ Reject is refused).`
- A read that fails stops the approval. Nothing is written on a guess.
- **One writer of a request's own cell at a time.** Every write of a
  request's details is read, merge, write, and the sheet has no
  compare-and-set. They now run one at a time per request
  (`approvalQueueRepository.withDetails`): a 🔔 reminder's mark and an
  approval's mark cannot write over each other.

The first build wrote in three steps and, on a second tap, worked out from
the numbers in the sheet whether its own step had landed. The review showed
that reading to be wrong whenever another catalogue request moved the same
row between the two taps (a customer's copy counted as saved when it was
not). One write removes the question.

### One lock for the catalogue stock numbers

Every writer of the CatalogStock sheet reads a row, works out the new
numbers and writes them back whole. Two that interleave lose one change.
All of them now run inside ONE lock (`services/catalogueLock`), each on a
fresh read: this entry's approval, the three older approvals (supply, loan,
return) and the admin's 🗂 Manage Catalog Stock (add, +/−, set exact).

**One reading of "the same design, size and place"** (`utils/catalogueKey`),
used by every one of them to find its row: letter case, spaces at the ends
or doubled inside, and characters that cannot be seen never make two rows
of one. A row one writer can reach, all of them can.

**Two rows of one design, size and place are written by nobody.** A sheet
typed by hand can hold the same design, size and place on two rows (`Store
One` and `Store  One`). No writer chooses between them: each asks for every
row of the key, and when there are several it writes nothing and names the
rows, `the CatalogStock sheet holds 7001 Big at Store One in 2 rows (rows 2
and 3). Make them one row in the sheet first.`

| Writer | With two rows of the key |
|---|---|
| 📥 Catalogue Entry, at the door | a count or a customer line for it is not read, and the card says why |
| its approval | such a line is left alone and named; the rest of the entry is saved |
| a supply, a loan, a return | refused, nothing is written, the request waits: `… Then tap ✅ Approve again, from 🛂 Approvals.` A return is refused only for a place it would read or write |
| 🗂 Manage Catalog Stock | the entry's card shows both rows with their numbers and no ± or Set exact; ➕ Add, ± and Set exact change neither row |

(The third review: with one reading for every writer, each took the FIRST of
two such rows. The admin's tool listed both rows and changed the first one
whichever was tapped.)

A sheet that cannot be read is never "no stock", "no such row" or "nothing
to return": the supply, loan and return approvals refuse and the request
waits; the admin's tool says `The catalogue stock could not be read right
now, so nothing was changed`, adds no second row for a design + size + place
that has one, and keeps the step open. Its NEW rows are sent once, with
their cells stored exactly as given, and looked for in the sheet after an
error before anything is said: `Nothing was added` only when Google refused
the write; after any other error, `The row was sent and the answer was not
clear. The sheet does not show it right now. Open 📋 View stock in a minute
BEFORE adding again: the row may still arrive.`

### Exact text

Every cell of the one write is stored exactly as given (typed cells, never
parsed by the sheet): a customer's name, a design code such as `0746` or
`10/11`, and a day are the text they are, never re-typed into a number, a
date or a formula. They have to be found again by that text. A design that
is a plain whole number is handed over as that number, as the sheet holds it
for every other row.

## 6. Rules

- **One admin.** `catalog_entry` is not a two-admin action. The person who
  entered it cannot approve it while another admin exists (the rule of every
  request).
- ~~**A count never adds.** Sending the same count twice changes nothing.~~
  **Replaced by CAT-L1 on 05-Dec-2026:** an inbound adds, as a new load;
  the same lines sent again are refused, naming the load they made
  (`specs/CAT-L1_CATALOGUE_LOADS.md` §1).
- **A customer line never doubles.** A holding on record is not added again,
  at the door or at the approval.
- **`Mixed`, `DEFAULT` and other screen words are not designs or places**:
  only what the sheets hold is accepted.
- **Fail closed.** An unreadable catalogue sheet, customer list or approvals
  sheet stops the door and stops the approval; nothing is written on a
  guess.
- **Nothing typed outside the door.** The lines are read only while the door
  is open (the owner is reducing typed commands; this is a typed step inside
  a door opened by a tap). Typed `cancel` closes it.
- **Saved whole or not at all.** No approval leaves an entry half in the
  sheets.
- Marketers are not entered here: a catalogue with a marketer goes through
  📋 Loan to Marketer.

## 7. Found on the way: FIX-CATSTOCK

🗂 Manage Catalog Stock → ➕ Add Catalog Stock, for a design + size + place
that had no row yet, told the admin "Added: 5 · New in-office total: 5" and
wrote a row with NO size and ZERO quantity (it handed the row over in one
spelling, the sheet writer read the other). Proved offline, fixed in its own
commit. Adding to a row that already existed was not affected.

The size and the quantity typed then are in no sheet. `node
scripts/list-unsaved-catalog-stock.js` (read-only) lists those rows with the
day each was written; that stock has to be entered again (this door, or the
admin's tool). The leftover rows no longer make a design appear on the
catalogue list.

## 8. Code

| File | Role |
|---|---|
| `src/services/catalogueEntry.js` (pure) | lines and sheet rows → an entry; the rules of §3; the check card and the approval summary; the one-card rule; the decision (`decide`) and what it writes (`settle`, `ledgerRowsOwed`); the closing report |
| `src/services/catalogueEntryApply.js` | the approval: fresh reads, the decision, the ONE write with the request's own mark, the read-back after an unclear answer; `rejectable` |
| `src/services/catalogueLock.js` | the one lock of the catalogue stock writers |
| `src/flows/catalogueEntryFlow.js` | the door: session `catalogue_entry_flow`, callbacks `cen:*`, typed lines, the file, the template, Submit |
| `src/services/inventoryService.js` | the `catalog_entry` executor branch; the rejection guard; the older catalogue executors inside the lock |
| `src/repositories/catalogStockRepository.js`, `catalogLedgerRepository.js` | the parts of the one write (`appendOp`, `quantityOps`); `findFresh` for a writer that must not take an unreadable sheet for a missing row |
| `src/repositories/approvalQueueRepository.js` | `actionJSONOp` (the request's mark as a part of the one write) and `withDetails` (one writer of a request's cell at a time; `updateActionJSON` runs under it) |
| `src/repositories/sheetsClient.js` | `atomicWrite(ops)`: rows added and cells changed on several sheets as ONE request, every cell stored exactly as given; sent once (never repeated on an unclear answer). `wasRefused(err)`: did Google refuse the write (nothing written), or does the error not say |
| `src/services/activityRegistry.js` | the tile |
| `src/services/approvalRegistry.js`, `approvalCards.js`, `src/flows/approvalsInboxFlow.js` | the request type's name, its one line, its card, its inbox group |
| `src/controllers/catalogFlowController.js` | the admin tool's three writes inside the lock, each on a strict fresh read |
| `src/services/usageTracker.js` | the `cen:` taps counted under `catalog_entry` |
| `src/utils/catalogueKey.js` | `text`, `norm`, `keyOf`, `isRow`: the one reading of "the same design, size and place" for every catalogue writer |
| `src/controllers/telegramController.js` | the `act:` case, the `cen:` route, the typed step, the file step (owner's sign-off D5) |

No sheet, no column, no Settings key. `src/risk/evaluate.js` and
`src/events/approvalEvents.js` are not changed.

Callbacks `cen:`: `tpl` the template · `submit` · `again` · `retry` ·
`cancel`.

Tests: `test/unit/services/catalogueEntry.test.js` (the rules, the cards,
the decision), `test/unit/services/catalogueEntryApply.test.js` (the one
write made to fail in every way, then a second tap; another request moving
the same row in between; a reminder's mark during the write),
`test/unit/repositories/sheetsClient.atomicWrite.test.js` (the request sent
to Google), `test/unit/flows/catalogueEntrySheet.test.js` (the sheet reader,
the template), `test/characterization/catalogueEntryDoor.test.js` (the whole
path through the real controller), `test/characterization/
manageCatalogStockAdd.test.js` (the admin tool on an unreadable sheet).

## 9. Owner: before use, and the live check

1. Departments sheet: add `catalog_entry` to `allowed_activities` of the
   department of everyone who will enter catalogues.
2. `node scripts/list-unsaved-catalog-stock.js`: the catalogue stock that
   was never saved (§7).
3. On an employee's phone: 👥 CRM → 🧑‍💼 Marketers → 📥 Catalogue Entry →
   type two counts and one customer line → the card shows `recorded N`
   beside each count → ✅ Submit for approval.
4. On an admin's phone: the approval message lists every line → ✅ Approve →
   the reply says what was saved.
5. 📊 Catalog Tracker → the design: With us shows the counts, With
   customers names the customer.
6. Once with a sheet: 📄 Get the sheet template → fill three rows → send it
   back → Submit → Approve.

## 10. Not done

- The template is empty: it does not come filled with the recorded stock
  for a stock-take (say the word).
- A customer line with no day shows the day it was approved as "since".
- Other kinds of files (.xls, a photo of a list) are answered, not read.
- A marketer's holding cannot be entered here (📋 Loan to Marketer).
- An entry longer than one approval card is not split automatically.
- When an approval is refused (a sheet could not be read, the write failed)
  the request is still WAITING, but the two generic lines every refused
  approval sends still say otherwise: the admin's reply opens `Approved but
  execution failed:` and the person who entered it is told their request
  `was approved but could not be completed`. Both are in
  `approvalEvents.js`, which needs the owner's word. The same file adds
  `Changes applied.` to an approval that had nothing to change.
- A typed line that is one of the bot's own (`Sell …`, a bale number) is
  shown as not read while the door is open; it is not handed to its own
  door. Handing it on would close the entry without a word: the owner's
  call.
- Two rows of one design, size and place are not made one by the bot: an
  admin does that in the sheet. The request screens of 📦 Supply Catalog and
  📋 Loan to Marketer still show each row's own number; the approval is
  where it is refused.
- The new all-or-nothing write has never been sent to the real Google
  Sheets. Its request was checked against the installed Google API
  definitions. If Google refuses it, an approval answers `Nothing was saved`
  and nothing is written.

## 11. The review of 04-Dec-2026

**Round 1.** Five independent reviewers (the approval, the door, the
reading of lines and sheets, the approval pipeline, the changes to code that
already existed), each finding then attacked by a second reviewer: 35
findings (32 confirmed, 1 held plausible, 2 refuted as the documented
behaviour) and 1 more added by a verifier. All closed, or listed in §10.

| Area | Found | What changed |
|---|---|---|
| The approval | A second tap after a failed step could count a customer's copy as saved when another request had moved the same row; a half-saved entry could be rejected; a reminder's mark could write over the approval's | ONE write for everything, with the request's own mark in it; one writer of a request's cell at a time |
| The door | A typed `cancel` during Submit said nothing was sent; Submit wiped another flow opened meanwhile; an older card's buttons acted on the newer entry; a sheet that did not answer read as "not open to you"; a group chat's messages joined the entry; the 13th one-line message was refused; a sheet sent just before Submit was dropped; a short sheet with formatting below row 1,000 was refused; a hidden first tab was read; a receipt that could not be drawn read as "nothing was saved" | each closed in `catalogueEntryFlow.js`, each with a test |
| Reading | A stray comma or an empty Customer cell turned a customer line into a COUNT; an unknown column name silently dropped that column; a column called `Number` was read as the quantity; a customer still waiting for approval counted as on the list; `1.000` read as 1; a word starting like a month read as a month | each closed in `catalogueEntry.js`, each with a test |
| The pipeline | The record of a decided long entry could pass one message and was then shown as a WAITING card with ✅ Approve | the record is bounded; 🛂 Approvals never falls back to a waiting card for a decided request |
| Older code | The admin tool added a second row when the stock sheet could not be read; the catalogue return closed part-done on a read that failed half-way, moved no number when returned to another place, or wrote a count below zero | the admin tool reads strictly; the return is rewritten as one write (FIX-CATRETURN, its own change) |

**Round 2**, on the corrections themselves. Four re-checkers, each finding
attacked by a verifier. Every round-1 finding was found closed except one
remainder (a two-digit year). The new write was compared with the installed
Google API definitions and found well formed; no way was found to write
anything twice. 26 new points: 1 major, 11 minor, 14 small. All closed, or
listed in §10.

| Area | Found in round 2 | What changed |
|---|---|---|
| The return (major) | It matched stock rows by letter case alone, the entry door by the fuller reading: a catalogue entered against a hand-typed row `Store  One` came back as a SECOND row, the old count untouched | one reading for every catalogue writer (`utils/catalogueKey`) |
| The door | A tap while a new card was on its way sent lines the tapped card did not show, and the receipt was then deleted; a long text cut in two was half added; lines that came while the records could not be read spoiled a card that could be sent; a line typed while a sheet was on its way vanished; a check that could not be made left ✅ Submit doing nothing | one thing at a time per person; the entry tied to the card that shows it; the entry closed to more lines after a length refusal; a card with 🔄 Try again |
| Reading | A UTF-8 CSV with no mark was read letter by letter (`Adébáyọ̀` garbled and refused); a 1904-system workbook's days came out 4 years early; a column beyond the 26th was dropped (customers read as counts); a `Date` column refused every count; a CSV day written month first was read day first | each closed, each with a test |
| The approval's words | An unclear error read "Nothing was saved" as a fact; a saved-but-open request looked like any waiting one | wording by whether Google refused; a line on the waiting card |
| The admin's Add | A new row could be sent twice on a retried error, and `0746` was stored as 746 and not found again | sent once, cells exact, looked for after an error |

**Round 3**, on the corrections of round 2. Three re-checkers (the door, the
reading, the writes), each finding attacked by a verifier. Every round-2
finding was found closed. 10 new points: 1 major, 5 minor, 4 small (8
confirmed, 2 held plausible, none refuted). All closed.

| Area | Found in round 3 | What changed |
|---|---|---|
| The stock rows (major) | With one reading for every writer, two rows that differ only in spacing became one key, and each writer took the FIRST of them: the admin's tool listed both rows and changed the first whichever was tapped | no writer chooses between two rows of one key: each names the rows and writes nothing (§5) |
| The door | A line typed while the door card was being drawn joined the entry and no card showed it; a sheet sent while ✅ Submit or ❌ Cancel was on its way was dropped without a word; a double tap of ✅ Submit took the receipt's buttons off and said the entry was closed; 🔄 Try again with nothing kept showed an empty card | a card counts as shown at the state it was drawn from; the sheet is answered; the card a door was closed on is remembered for ten minutes; the door is shown |
| Reading | A sheet's name was cut in the middle of a character on the request; a line beside a cut lost its own reason | cut by whole characters; both reasons are said |
| The replies | The admin's Add said "Nothing was added" after an error that does not say; a return that added a row did not say so; "saved on <day>" named the day in UTC | wording by whether Google refused; the added row is named; the day in Lagos |

Found while testing the round-3 corrections: 📋 View stock sorted the
repository's own cached list in place, so "the first row" of a key depended
on whether the list had been opened. It sorts a copy now.

**A last narrow check**, on the round-3 corrections alone. Two checkers (the
stock rows and the writers' replies; the door), each finding attacked by a
verifier. The stock rows: nothing found; every writer was driven with two
rows of one key and none wrote. The door: every round-3 point closed, and
four small points, none of which writes or sends anything wrong. All four
closed:

- the card a stale ✅ Submit brings up to date was redrawn in place, above
  the line the person had just typed: it is drawn under it now;
- when the receipt could not be drawn on the tapped card, a second tap was
  still told the entry was closed: it is told the entry was sent;
- a sheet or a line whose turn came just after the tile was tapped again was
  told to open the door that was already open;
- a line beside a cut that named an unknown place lost the list of places.
