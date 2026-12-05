# CAT-L1 — a catalogue entry is an inbound load

**Status:** built 05-Dec-2026 on top of CAT-E1 (the entry door), CAT-H1
(the screens) and FIX-CATRETURN, all live since 04-Dec-2026. Not deployed.

## The owner's words (05-Dec-2026)

- "You don't need to give me a sheet having the snapshot of the current
  situation with customers, a marketer, or anybody. You just give me the
  minimal data which I need to collect from my staff, Abdul."
- Asked whether a new sheet replaces the recorded number or adds to it:
  "since it acts as an inbound of catalogues, definitely it will add to it
  rather than replacing it with the first one. Make sure that you can
  differentiate between the new catalogue and the old catalogue [which] have
  same design number, attached to the time it is loaded or recorded, so there
  will not be any conflict."
- "Here, the load means the sheet which gives the quantity of the design. The
  load date will be the date when he submits the sheet, and it gets approved,
  so the approval date is the load's date."
- Shown two builds (loads kept apart all the way, with two new last columns;
  or one combined count): "Yes, go ahead with Build A and for others you can
  go ahead with the rest of your recommendation."

These replace CAT-E1 decision D1 ("a line with no customer is a COUNT that
replaces the recorded number") and its rule "A count never adds".

## Locked decisions

| # | Decision |
|---|---|
| L1 | **The sheet staff fill has four columns: `Place · Design · Big · Small`**, one row per place and design; Big and Small are how many catalogues came in. The door keeps reading the six-column layout too. `📄 Get the sheet template` sends the four columns. |
| L2 | **A line with no customer is an INBOUND. It adds.** It never replaces a number. |
| L3 | **Every approved entry is ONE load**, named by the day it is approved (Lagos) and the request: `05-Dec-2026 · R-4F72A1C3` (the first eight letters and digits of the request id). Screens show the date, and add `R-4F72` where two loads on one screen share a date. |
| L4 | **Stock is kept per load.** A new LAST column `Load` on CatalogStock (I) and on CatalogLedger (Q). An empty cell is `earlier stock`. The key of a stock row is design + size + place + load. |
| L5 | **Handing out asks "Which load?"** when two or more loads of that design and size have catalogues in the office at that place. The person chooses; the bot never does. One load: no question. |
| L6 | **A returned catalogue goes back to the load it came from.** |
| L7 | One admin approves, as before. The same lines sent again are refused, naming the load they made. A sheet with a row that cannot be read is not sent at all. |
| L8 | Everything goes through the existing 📥 Catalogue Entry door. No second door. |

## 1. Reading (the door)

- **Two layouts, never mixed.** Long: `Design · Size · Place · Quantity ·
  Customer · Given on` (as CAT-E1). Wide: `Place · Design · Big · Small`.
  A header that names Big / Small together with Size or Quantity stops the
  entry with its own sentence. The wide layout carries no customer.
- **Wide rows.** One sheet row gives up to two lines (Big, Small). A cell
  that is empty or `0` gives no line for that size. A row with neither is
  not read (`no Big and no Small`). The same place + design on two rows is
  not read (the second), as the same key twice is today. Messages name the
  sheet's row and, where it matters, the size (`Row 5 Big: …`).
- **Quantities.** An inbound line needs a whole number of 1 or more (typed
  `…, 0` with no customer: not read, `adds nothing`). A customer line needs 1
  or more, as today.
- **A customer line** (long layout only) is unchanged in what it means: a
  catalogue a customer already holds. It belongs to the load this entry
  makes.
- **A sheet with a body row that is not read cannot be submitted**: the card
  names the rows and says to correct the sheet and send it again. Rows above
  the header row do not count. A typed entry is as before: lines not read are
  shown, and what was read can be sent.
- **The same lines again** (order does not matter):
  - while an identical request waits: refused, as today;
  - identical to an entry approved within `CATALOG_ENTRY_REPEAT_DAYS` (30;
    `0` = never): refused at the door with `This sheet was already loaded on
    05-Dec-2026 (R-4F72). Nothing was added.` (typed lines: `These lines were
    already loaded on …`). When the approvals sheet cannot be read the entry
    cannot be sent just then (fail closed). The approval checks the same
    thing again as the backstop.
  - an approved entry whose approval added NOTHING (every line left as it
    was: a customer no longer on the list, a holding already on record) does
    not count: it loaded nothing, so the same lines may be entered again. An
    approved entry with no record of what its approval did still counts
    (fail safe). After a partial add the whole entry is still refused; the
    lines that were left are entered on their own (another fingerprint).
  - an entry approved under the OLD rule (a CAT-E1 count, on main since
    04-Dec-2026) within the window counts too: the same lines are matched on
    the fingerprint that rule gave them (`legacyHash`), at the door and at
    the approval, and the refusal names that entry's day and reference.

## 2. The cards

Wording is the builder's, in the house style (plain, one fact per line). The
facts each card must carry:

- **Check card** (the person): every inbound line with what it adds and how
  many are with us now at that place across all loads (`+3 · with us now 1`);
  customer lines as today; one line saying this makes a new load named on the
  day it is approved. A number that could not be read is never shown as 0.
- **Approval card** (admins, inbox, reminder): the same lines; the header
  says a new load; after approval the reply and the decided record carry the
  load's name (`Load 05-Dec-2026 · R-4F72`).
- **The sheet itself** stays with the request: its Telegram file id is kept
  on the request and the 🛂 card offers `📄 The file`. When the request is
  raised (not a merged double tap) the door also sends the same file to
  every admin in Railway `ADMIN_IDS` but the sender, captioned
  `📄 R-4F72 · <file name>`. Best effort: a send that fails is logged and
  never fails the Submit.
- The door's opening text speaks of catalogues that came in, not of a count.

## 3. What an approval writes

One all-or-nothing write, inside the catalogue lock, on a fresh read (all as
CAT-E1 §5). Its content changes:

- for every design + size + place of the entry, ONE NEW CatalogStock row:
  in office = the inbound quantity (0 when the entry only names a customer
  for it), with customers = the entry's customer lines for it, with marketers
  0, Load = this entry's load;
- one CatalogLedger row per customer line, Load = this entry's load;
- the request's own mark, now with `apply.load = { name, day }`.

Left alone and named, as today: a customer line whose holding is on record by
now, or whose customer is no longer on the list. The cases about a recorded
number that changed, and about two rows of one design + size + place, no
longer arise for an inbound: a new load's row collides with nothing.

**Written once.** The second-tap logic of CAT-E1 stands (the mark and the
token). In addition, a stock or ledger row whose Load ends ` · R-<this
request's eight characters>` is this request's load already written: nothing
is written again and the request is closed as saved earlier.

**An entry made under the old rule** (a waiting request whose lines are
counts) is not applied: the approval refuses with a sentence that says to
reject it and enter it again. ❌ Reject works.

## 4. Handing out

- **Supply Catalog / Loan to Marketer:** after the size, the loads of that
  design + size + place with catalogues in the office are listed (`05-Dec-2026
  · 9 in office`; `earlier stock · 4 in office`). One load: the step is
  skipped. The quantity limit is that load's number. The confirm card, the
  request (`load`: the name, or `''` for earlier stock) and the ledger row
  (column Q) carry it. Callback data carries the load's NAME (never a
  position in a list): `csf:ld:<name>` / `clf:ld:<name>`, `-` for earlier
  stock.
- **The approval** finds the row of design + size + place + load on a fresh
  read and writes the stock numbers and the ledger row as ONE all-or-nothing
  write (it was two writes). A request raised before this change carries no
  load: it is served from the only load that has catalogues in the office for
  that design + size + place; when two or more have, it is refused (`reject
  it and raise it again to choose the load`) and waits.
- **Return Catalog:** the ledger row names its load. Same place: that load's
  row. Another place: that load's row at that place, added when there is none
  and named in the reply (as FIX-CATRETURN does today, now with the load).
- **🗂 Manage Catalog Stock** (admins, no approval, as before): the list
  shows one line per row with its load; ± and Set exact change the row that
  was tapped (the button names the sheet row and a short fingerprint of its
  key; when the sheet no longer agrees: `The sheet changed. Open the list
  again.`); ➕ Add adds to the earlier-stock row of that design + size + place
  (or makes it). It never makes a load: a load is an approved entry.

## 5. The screens

- Totals are the SUM of all loads everywhere (the hand-out's design list and
  the tracker's Stock Overview today keep the last row's number: they sum).
- The loads of a design are listed only where a named load exists: on
  📚 Catalogues by design → With us, and in the Manage list. Newest first,
  earlier stock last. With only earlier stock every screen is as it was.
- By customer / by marketer: a holding line names its load when the ledger
  row has one.
- 🛂 Approvals: `catalog_supply` joins 🧪 Samples & marketing; the supply,
  loan and return cards name size, quantity, recipient and load.

## 6. Storage

| Sheet | New last column | Holds |
|---|---|---|
| CatalogStock | I `Load` | the load of the row; empty = earlier stock |
| CatalogLedger | Q `Load` | the load the handed-out catalogue was taken from |

The header cell is added to a live sheet by the boot heal; no data row is
touched and no existing column moves. Settings: `CATALOG_ENTRY_REPEAT_DAYS`
(30).

`src/risk/evaluate.js` and `src/events/approvalEvents.js` are not changed.

## 7. Not done

- **Old buttons of the admin's tool.** A 🗂 Manage Catalog Stock card drawn
  before this change carries buttons that name design + size + place
  (`cms:edit:` / `cms:adj:` / `cms:setqt|`). They still work, and only on
  the earlier-stock row (the only row there was when they were drawn). New
  cards name the sheet row and a fingerprint of its key.
- **Which-load chips carry a short tag of the design + size + place**
  (`csf:ld:<tag>:<name>`, earlier stock `-`), so a chip of an older card
  cannot choose a load for another size or design. A load name typed by
  hand that is too long for a button, or typed as `-`, rides as a
  fingerprint of the name (`csf:lf:<tag>:<fingerprint>`), checked against
  the sheet at the tap.
- **No load decided = nothing chosen.** While `Which load?` is on screen
  (or no load is settled yet), a quantity chip, ✏️ Custom, a typed quantity,
  ◀️ Back to the quantity or a recipient chip of an older card draws the
  load step again (or settles the one load). ✅ Submit then refuses and
  raises nothing: `⚠️ That card is an older one. Nothing was sent.` A
  hand-out is never raised from a load the person was not shown.
- **A place or a design chosen unsettles what was decided under the earlier
  one** (the size, the load, the quantity, the recipient), also when the chip
  is one of an older card. A load settled for one design never rides on to
  another: the size is asked again, then `Which load?` where it is owed.
- **Submit sends only from the confirm card, with everything decided**: the
  place, the design, the size, the load, a quantity of 1 or more and a
  recipient. An older card's ✅ Submit or recipient chip draws the step that
  is owed and raises nothing. A size chip drops the earlier size's load,
  quantity and recipient before the loads are read, so two taps handled at
  the same time cannot send one size with another size's load. The approval
  refuses a request that names no quantity or no recipient (`… Reject it and
  raise it again.`): before, a missing quantity counted as 1 and the
  catalogue went to an unnamed holder.
- **➕ Register New Marketer** inside 📋 Loan to Marketer never resumed the
  loan, although its card said it would. The card now says to open 📋 Loan
  to Marketer again once the marketer is approved. Resuming it is not built.
- **The template has no drop-down for the place.** The place is typed (its
  full name, or a beginning of three letters or more that fits one place);
  the sheet "How to fill" lists the places, and a place the bot does not
  know stops the sheet with its row named.
- **The confirm card's Load line** carries no bold, so any load name draws
  (as the breadcrumb).
- **The Stock Summary of 🗂 Manage Catalog Stock** names the load of each
  row where a design + size + place holds a named load, in the sheet's own
  order (not newest first).
- **📊 Recent Activity** in the tracker does not name loads.
- **A load cannot be renamed or merged** in the bot. An admin edits column
  I / Q by hand; the next read follows the sheet.
- **🗂 Manage Catalog Stock → ➕ Add** adds to earlier stock only (as §4).
  Whether the owner wants ➕ Add kept now that an inbound has its own door
  is his word (CAT-E1 D3 keeps it).
- **Customer names in buttons** (Supply Catalog, Return Catalog, the
  tracker) are still cut at 64 bytes by `cbSafe`, as before this change.
- `scripts/list-unsaved-catalog-stock.js` (A2:H) and
  `scripts/repair-catalog-ledger.js` (A2:P) were left as they are: they
  look at rows written before loads, and neither needs the Load column.

## 8. Owner: live check

On a phone, as an admin, with a second admin ready. Use one design that has
catalogues in the office at one place today.

1. 👥 CRM → 🧑‍💼 Marketers → 📥 Catalogue Entry → 📄 Get the sheet
   template. Check the sheet has four columns: Place, Design, Big, Small.
2. Fill one row: your place, the design, `3` under Big, nothing under
   Small. Send the sheet back as a file. The check card shows the line as
   `+3 · with us now …` and says it makes a new load. Tap ✅ Submit for
   approval.
3. The second admin opens 🛂 Approvals → 🧪 Samples & marketing, opens the
   entry, taps 📄 The file (the sheet comes back), then ✅ Approve. The
   reply names the load: `Load <today> · R-XXXX`.
4. Open 👥 CRM → 🧑‍💼 Marketers → 📥 Catalogue Entry again and send the same
   sheet. The card says `This sheet was already loaded on <today> (R-XXXX).
   Nothing was added.` and offers no Submit. (A sheet sent with the door
   closed is not read as a catalogue entry.)
5. 📊 Catalog Tracker → the design → 🏬 With us. The place shows the total
   and, under it, one line for today's load and one for `earlier stock`.
6. 📦 Supply Catalog → the place → the design → 📘 Big. The bot asks
   🗂 Which load? with two chips (`<today> · 3 in office` and `earlier
   stock · N in office`). Tap today's load. The quantity screen says
   `(3 available)`. Pick 1, pick a customer; the confirm card shows
   `🗂 Load: <today>`. Tap ✅ Submit for Approval.
7. The second admin opens it in 🛂 Approvals → 🧪 Samples & marketing. The
   card shows Size, Quantity, Customer, Place and `Load: <today> ·
   R-XXXX`. ✅ Approve.
8. 🗂 Manage Catalog Stock → 📋 View / Edit Stock. The design shows two
   lines: `… · <today> — 2 in` and `… · earlier stock — N in` (unchanged).
9. ↩️ Return Catalog → 👤 From Customer → that customer. The item reads
   `… · load <today>`. Select it, return it to the same place, submit; the
   second admin approves. 📋 View / Edit Stock shows today's load back at
   3 in; earlier stock unchanged.
10. In 📋 View / Edit Stock tap the earlier-stock line, then ➖ Remove -1.
    Only that line changes. Tap ◀️ Back to list and check today's load is
    still 3.
11. For a design with ONE load at that place, 📦 Supply Catalog goes from
    the size straight to the quantity: no load question.
