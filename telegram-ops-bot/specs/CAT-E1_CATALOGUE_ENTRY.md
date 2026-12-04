# CAT-E1 — catalogue entry: an employee enters, one admin approves

Owner, 04-Dec-2026, approving the catalogue screens (CAT-H1): "There will be
entries made for this through one admin approval, entered by one of the
employees in the company as a sheet or in the typing."

The layout and five choices were shown to him the same day (the second part
of https://claude.ai/artifact/Rfh6vLmN94soQJCnDim97K). His answer: **"Go with
your recommendations and deploy"**.

Built 04-Dec-2026. Tested offline only: nothing here has run on a real phone
or a real sheet yet (live check: §9).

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
| D1 | **A line with no customer is a COUNT.** It replaces the number recorded as with us for that design, size and place. The card shows the old number beside it. |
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
step.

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
- **A sheet** (.xlsx or .csv, up to 1 MB): the first sheet of the file, the
  columns `Design · Size · Place · Quantity · Customer · Given on`, found by
  their names when the first row names them, else by their position. A CSV
  keeps every cell as the text it is. `📄 Get the sheet template` sends a
  ready .xlsx: the sheet "Entries" holds the column names and nothing else,
  the sheet "How to fill" the rules and the places.

### Typed lines add up; a sheet replaces

Telegram cuts a long message into several. So the lines of every message
sent while the card is open belong to ONE entry, numbered in the order they
were sent, and one card is drawn for all the parts of one paste.

- More typed lines are added to a typed entry.
- A sheet replaces whatever the entry held.
- Lines typed onto a sheet's card are not mixed in: the card says to correct
  the sheet and send it again, or to tap ✏️ Send again and type instead.
- ✏️ Send again starts over with nothing kept.

The card is always the last message: after typed lines or a file it is drawn
as a new message under them, and the card above comes down.

### What a line must be

| Cell | Rule |
|---|---|
| Design | a design the stock sheet or the catalogue stock knows (letter case and spaces do not matter; the card shows it as the sheet spells it) |
| Size | `Big` or `Small` |
| Place | an office, store or warehouse the bot knows; the full name, or a beginning of three letters or more that fits one place only (`kano` for `Kano office`) |
| Quantity | a whole number: 0 or more for a count, 1 or more for a customer line; 9,999 at most |
| Customer | empty for a catalogue that is with us; else a customer on the customer list (any registered spelling; not one that was merged, rejected or removed; two customers under one name is nobody) |
| Given on | optional; a day not in the future, day first: `15-Jul-2026`, `15/07/2026`, `2026-07-15`, or a sheet's date cell |

A line that breaks a rule is **not read**, and the card says which line and
why. Nothing is guessed. Also not read: the same design, size and place
counted twice in one entry; the same customer, design and size twice; a
customer line for a holding that is already on record.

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
| a customer line | the number with customers for that design, size and place goes up by the quantity, and one ledger row is written (customer, size, quantity, the day given, the request), so the customer shows under 👤 With customers and the catalogue can be taken back with ↩️ Return Catalog |
| a customer line whose holding is on record by now, or whose customer is no longer on the list | left alone and named in the reply |

A customer line does not lower the number with us: it records what a
customer already holds, and the count says what is on the shelf. A customer
line with no day reads as held since the day it was put on record. A
customer renamed since the entry was made is written under the name the
list gives them now.

The approving admin AND the person who entered it are told the same thing:
what was saved, and every line that was left with its reason.

### The order of the writes, and a failure half-way

1. **The decision is made once** and written onto the request (`apply`)
   before anything else is written. Every later tap applies that same
   decision.
2. The customer lines' ledger rows: one append. A row this request already
   wrote is found by the request's id and never written again.
3. A design + size + place that had no row: one append, with its numbers.
4. Every other changed number: ONE update. All of it lands, or none.
5. `apply.doneAt`: a later tap changes nothing and says the same again.

At most three writes to the catalogue sheets for the whole entry, whatever
its size (the sheet's write limit is 60 a minute).

- A step that fails leaves the request WAITING, and the next ✅ Approve goes
  on from there. Nothing is written twice.
- A write that answers with an error is looked for in the sheet before
  anything is said about it: rows that did arrive count as done.
- A number is written only while the sheet still holds the number it was
  when the decision was made. The new number already there means done. Any
  other number means something else moved it: that row is left and named
  (`the number with us is 7, not 9 or 5 … Check it in 🗂 Manage Catalog
  Stock`). A row that was there and is gone is not put back.
- A read that fails stops the approval. Nothing is written on a guess.
- **An entry that is partly saved cannot be rejected**: ❌ Reject answers
  `an approval of this entry stopped half-way and part of it is saved. It
  cannot be rejected: tap ✅ Approve to finish it.` A waiting entry that was
  never started, or whose approval failed before any write, is rejected as
  any other request.

### One lock for the catalogue stock numbers

Every writer of the CatalogStock sheet reads a row, works out the new
numbers and writes them back whole. Two that interleave lose one change.
All of them now run inside ONE lock (`services/catalogueLock`), each on a
fresh read: this entry's approval, the three older approvals (supply, loan,
return) and the admin's 🗂 Manage Catalog Stock (add, +/−, set exact).

On the way, the supply, loan and return approvals stopped treating a sheet
that cannot be read as "no stock" or "nothing to return": they refuse, and
the request waits.

### Exact text

The rows this approval adds are written exactly as given (the Sheets
client's `raw` option, new): a customer's name, a design code such as `0746`
or `10/11`, and a day are stored as the text they are, never re-typed by the
sheet into a number or a date. They have to be found again by that text. A
design that is a plain whole number is handed over as that number, as the
sheet holds it for every other row.

## 6. Rules

- **One admin.** `catalog_entry` is not a two-admin action. The person who
  entered it cannot approve it while another admin exists (the rule of every
  request).
- **A count never adds.** Sending the same count twice changes nothing.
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
| `src/services/catalogueEntryApply.js` | the approval: fresh reads, the decision kept on the request, the three writes, the read-backs; `rejectable` |
| `src/services/catalogueLock.js` | the one lock of the catalogue stock writers |
| `src/flows/catalogueEntryFlow.js` | the door: session `catalogue_entry_flow`, callbacks `cen:*`, typed lines, the file, the template, Submit |
| `src/services/inventoryService.js` | the `catalog_entry` executor branch; the rejection guard; the older catalogue executors inside the lock |
| `src/repositories/catalogStockRepository.js`, `catalogLedgerRepository.js` | one-call batch writes (`appendMany`, `applyQuantities`) |
| `src/repositories/sheetsClient.js` | `appendRows(…, { raw: true })`: cells stored exactly as given |
| `src/services/activityRegistry.js` | the tile |
| `src/services/approvalRegistry.js`, `approvalCards.js`, `src/flows/approvalsInboxFlow.js` | the request type's name, its one line, its card, its inbox group |
| `src/controllers/catalogFlowController.js` | the admin tool's three writes inside the lock |
| `src/controllers/telegramController.js` | the `act:` case, the `cen:` route, the typed step, the file step (owner's sign-off D5) |

No sheet, no column, no Settings key. `src/risk/evaluate.js` and
`src/events/approvalEvents.js` are not changed.

Callbacks `cen:`: `tpl` the template · `submit` · `again` · `retry` ·
`cancel`.

Tests: `test/unit/services/catalogueEntry.test.js` (the rules, the cards,
the decision), `test/unit/services/catalogueEntryApply.test.js` (a write
made to fail at every step, then a second tap),
`test/unit/flows/catalogueEntrySheet.test.js` (the sheet reader, the
template), `test/characterization/catalogueEntryDoor.test.js` (the whole
path through the real controller).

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
