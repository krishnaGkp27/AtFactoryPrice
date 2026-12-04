# PL-1 — Direct packing-list upload (owner-locked 13-Jul-2026)

Owner: "I will just upload sheet2 (packing list) and you need to check for
collision and than structure by your own and give short summary about new
packages which are going to get added. Once I approve it goes to 2nd admin
for approval post which it gets added in main inventory sheet with label
given."

## Flow

1. Add Stock (strict) → pick warehouse → send the supplier packing-list
   **.xlsx as-is** (no converter step).
2. Bot auto-detects the packing-list layout (any sheet whose header row is
   `S. | Carton | BALE …` with `THAN 1..7` yardage columns). Non-matching
   xlsx/csv files fall through to the normal strict table path unchanged.
3. Transform (same rules as scripts/convert-packing-list.js, now shared via
   `src/services/packingListImportService.js`):
   - 1 bale row → N than rows (PackageNo = Carton No.)
   - trust yardage CELLS over the "No of THAN" declaration (corrections
     counted + shown); skip bales with no yardage cells (listed)
   - exclude ZSHIPMENT / NOT FOR SALE rows
   - carry Indent + CS No (BULK-INDENT) + Shade; supplier from letterhead
   - reconcile: sum(than yards) == bale Net Yards per row
4. Validate via bulkRowValidator (maxRows raised to 6000 for this mode) +
   the scan of the stock sheet. The rule of that scan was replaced on
   02-Dec-2026: see **PL-3** below (a bale number already in the sheet
   stops the whole file; a design never does). Until then: any
   same-warehouse collision of a bale number OR a design blocked the whole
   file, and the same number in another warehouse was a note.
5. Preview = short summary: bales / thans / yards / designs / corrections /
   collision result → required Container label step → Submit.
6. Submit queues ONE `bulk_receive_goods` approval for the whole container.
   Requester's submit = 1st admin; 2nd admin approves (DUAL-1); executor
   appends to the main Inventory sheet with label + bale_uid per row.

## Big-container storage (>400 than rows)

ApprovalQueue ActionJSON lives in one sheet cell (~50k char cap) — a whole
container (3k+ rows) cannot ride in it. When rows > 400 the flow stages the
normalized rows as JSON under `data/uploads/pl-<sha256>.json` and the
actionJSON carries `balesStagedPath` + `stagedSha256` + counts instead of
`bales`. The executor re-reads the staged file, verifies the hash, and
proceeds. If the file is missing (bot redeployed between submit and
approval) the approval fails CLOSED with "re-upload the packing list" —
nothing partial is written.

## Out of scope

- Other suppliers' layouts (unrecognized → clear message, CSV path remains).
- Prices (land 0; owner sets via Update Price — prior decision).
- Multi-warehouse packing lists (single warehouse per upload, as today).

## PL-2 — the hand-entry template (18-Nov-2026)

Owner: "I want supplier packing list format to make manual entry."

`docs/PACKING_LIST_TEMPLATE.xlsx` is an empty packing list in the layout
above, for typing a container in by hand and uploading it through the same
door. Built by `scripts/build-packing-list-template.js`; rebuild it if the
reader's layout changes.

- Sheet `PACKING LIST`: header on rows 5 and 6, one row per bale from row 7.
  The S. No. column is already numbered 1 to 1,000, because the reader drops
  a row whose S. No. is blank.
- Sheet `HOW TO FILL`: the column guide, an example and the upload steps.
  Every row starts one column to the right, so the reader never takes it
  for a packing list.
- Columns the reader uses: B Carton No. (the bale number), D INDENT, E CS
  No., F LOT/DGN. (design), H SHADE, J No of THAN, K to Q the yards of
  thans 1 to 7, R Net Yards. C, G and I are not read.
- A bale of more than seven thans does not fit; it goes in the CSV form
  (PackageNo, ThanNo, Design, Yards, optional Shade; one row per than).

`test/unit/scripts/packingListTemplate.test.js` runs the template through
`packingListImportService` itself: the empty file is recognised and adds
nothing, typed bales become the right thans, and the committed file equals
what the script builds.

## PL-3 — the bale number is the only key (02-Dec-2026)

Owner, with the December container in hand (invoice SA/2026/600 and 601:
595 bales for sale, 85,478 yards, eight designs): "I wish to upload the
packaging list that I have received for the new goods … make it ready for
me for a one-time upload."

The door would have refused it. Its rule R2 stopped a whole file when a
design in it was already in the chosen warehouse, sold out or not, and 200
of the 595 bales are design 44200, which came in March and in July as well.
Asked whether the door should stop a file only for a bale number still live
in that warehouse, the owner ruled:

> "I want only the bale number as primary key to address the bale and it's
> items inside. There shouldn't be any new bale number in the sheet with
> duplicates."

### The rule

| The scan finds | Before | Now |
|---|---|---|
| A bale number of the file on ANY row of the stock sheet: any warehouse, on the shelf, on the road or sold out | Stopped the file only in the chosen warehouse; elsewhere a note | Stops the whole file |
| The same bale number on two rows of one packing list | First row kept, the rest dropped with a warning line | Stops the whole file |
| A design that is already in the chosen warehouse | Stopped the whole file | A note on the summary card |

"In the sheet" is read as the whole Inventory sheet. Two numbers are the
same bale when they differ only by spaces, letter case or the way one number
is written (`0746`, `746.0` and `7.46E2` are `746`: the sheet stores what is
written the way a person types it, so each would land as the number 746). A
file that writes one number in two ways (`746` and `0746`) is stopped too:
its own checks compare the text as written, the sheet does not.

- **At the upload** (`stockImportService.detectInventoryConflicts`,
  `addStockFlow`): the card says how many numbers are in the sheet already,
  folds them into runs (`746–759, 761`), names the first eight with
  warehouse, design, shade, container and thans available, and says what to
  do. Nothing is queued, and the door stays open: the corrected file can be
  sent straight away. When every number of the file is there, the card says
  the file looks entered already.
- **At the approval** (`inventoryService`, `bulk_receive_goods`): a request
  raised through this door carries `uniqueBaleNumbers`. The executor reads
  the sheet afresh and, when one number of the request is there, writes
  NOTHING and says which numbers. Before, a colliding bale was left out
  without a word while the reply said "Changes applied". This also stops
  the second of two requests for one container. A request without the mark
  (the Lenient mode, or one queued before 02-Dec-2026) keeps the older gate.
- Nothing is renumbered by the bot. A new bale whose number is taken needs
  a number the sheet does not hold, in the file and on the bale itself.
- The design is not a key. The note asks for the container's own label;
  the container card says so when the label picked is ALREADY a container
  in the sheet ("This file will be ADDED to it"), because one tap on an
  old container's chip would file the new arrival under the old label.
- No Settings switch: the owner's rule has no "off".

### Also closed in this change

- "Re-upload different file" on the container card sent a strict upload
  into the Lenient file step, where the next file skipped the scan. A
  strict upload now returns to this door (`addStockFlow.reopenFileStep`),
  and after Submit there is no "Upload another" into the Lenient door.
- A result card Telegram refused as Markdown (a name with a `_` in it) was
  dropped twice and left the admin on "Parsing file…". It is now sent again
  as plain text with its buttons.
- The prompts no longer call every file a .csv, and no longer promise that
  a supplier's sheet is read "as it is".

### Not covered yet — the owner's word needed

The rule is general ("any new bale number"), and three other doors can
still bring a number in twice:

- the **Lenient** mode of the same tile. Its card (in the controller, an
  ask-first file) still reads "Same bale # is welcomed as a new physical
  bale", and the mode card still says Strict blocks a design;
- 📥 **Receive Goods** and 📷 **Photo Receive**: BUSINESS_RULES §5, a
  number live in that warehouse is refused, a sold one is free.

### The supplier changed its layout

This list has no Carton column (the bale number is under `BALE NO`), writes
the colour number under `No of COL`, has six than columns and no SHADE
column. The reader does not take it. For this container the sheet was
rewritten once, outside the bot, into the layout of
`docs/PACKING_LIST_TEMPLATE.xlsx`, every figure the supplier's own, and
checked against the supplier's sheet bale by bale and against the invoice.
Reading the new layout as it is waits for the owner's word.

What the December list holds, said here because it will come again:

- The sample bale (indent `ZSHIPMENT`) is left out and named on the card.
- **17 lengths in 15 bales are typed as a sum of two pieces** (`=30+30`,
  `=30+19`): bales 753, 1011, 1019, 1020, 1216, 4418, 4419, 4960, 4970,
  4980, 4985, 5006, 5033, 5063 and 5107. The cell shows the total (60, 49).
  In ten of them the supplier's own than count includes both pieces; in
  five it does not. The owner chose the lengths as the cell shows them
  (2,865 thans; the card says "Than-count corrections: 10"; the warehouse
  measures, ✏️ Edit Bale corrects). The same list with every piece as its
  own than (2,882 thans, no length above 40 yards) was prepared beside it,
  because the question was put to him before the formulas were read.
- Bale 1020 holds three colours: the supplier typed the colour as `2+6+5`
  and the sheet shows 13. The file carries the text `2+6+5`, which the
  stock card, the bale card, the typed sell line and the supply request's
  shade picker all show as they would a number.
- In July the supplier wrote some of these designs with a letter
  (`9059-C`, `9060-A`); this list writes `9059` and `9060` with colour
  numbers. The list's own codes were kept. The two spellings are two
  designs to the bot until the owner says otherwise.
- The 79 bales of ready-made garments on the third sheet are counted in
  pieces and are not stock the bot knows.

A whole container is more than one approval row can carry, so its rows wait
in a file on the bot's own disk between Submit and the second admin's
Approve. A restart in between loses that file; the approval then says
"re-upload the packing list" and writes nothing. Submit and Approve belong
in one sitting, and nothing is deployed in between.

## PL-3b — the one big write (02-Dec-2026)

A container is 2,865 rows in ONE append to the stock sheet. A review of
that write before the December upload found four ways it could go wrong
without anybody being told. All four are closed in the executor
(`inventoryService`, `bulk_receive_goods`), for both modes of the tile.

| What could happen | Before | Now |
|---|---|---|
| Google answers 503 after it has written the rows | The client sent the same rows again: the container twice, the reply "Changes applied" | The append is sent once (`appendRows … { retry503: false }`). On any failure the sheet is read and the rows are looked for by their ids (`inventoryRepository.appendBale`, `confirm`): all there = it went through |
| The stock write fails after the receipt header was written | The header stayed with nothing under it, and its file hash answered "already imported" for ever: the approval could not be repeated and the file could not be sent again | The reply says `Nothing was added … tap ✅ Approve again in 10 minutes`. A receipt with NO stock row under it is read by its age (`stockImportService.receiptStanding`): younger than 10 minutes it is *settling* (see PL-3c), up to 7 days it is a failed attempt — the door lets the file in again and the executor uses that header instead of writing a second one. A receipt WITH stock under it and its books written refuses in true words (`already in the stock sheet as GRN-… (N rows)`); an older empty one is left alone, as before |
| One completely empty row inside the stock | Google appends after the table that starts at A1, so the rows would be INSERTED at the gap and every row below would move. The bot skips empty rows when it reads, so nobody would see it | `inventoryRepository.firstGapRow` is checked at the door and again right before the write: the card names the row and nothing is added |
| Two thans of one bale get the same internal id | The generator's four-character tail repeats now and then (it did in July, `BAL-20260713-864-bjwg` twice) | Ids minted in one call are unique within it |

When the write fails and the sheet cannot be read either, the reply says
`could not confirm … Do not approve again and do not send the file again`
and names the receipt to look for. Nothing is ever re-sent by the bot.

Not done, and why:

- The staged rows still live on the bot's own disk (see above): a restart
  between Submit and Approve still means sending the file again. Keeping
  them in the database needs a table, which needs the owner's word.
- Whether Google's table detection really stops at an empty row, and
  whether Google can apply an append after it answered with an error,
  could not be tried from here; both checks follow Google's documented
  rules and the Contacts incident of 14-Aug (SHEET-FIX-1).

## PL-3c — what the review found (02-Dec-2026)

Three independent reviewers went over PL-3 and PL-3b before the deploy: the
code, a rehearsal of the owner's exact taps with the real file, and the two
upload files against the supplier's sheet. The files were confirmed correct.
The code and the screens had gaps, closed here.

**The write could still happen twice** (two findings, one of them made by
PL-3b itself):

- Two requests for one file, the second approved while the first one's
  write was in flight: the first's receipt header was in the sheet with no
  stock under it yet, so the second took it for a leftover and wrote the
  container again. Every bulk receive now runs under ONE lock
  (`inventoryService`, `runBulkReceive` behind
  `mutex.runExclusive('bulk_receive_goods')`): the second waits, then sees
  what the first wrote.
- After a failed write the bot looked at the sheet once and said "approve
  again". Had Google applied the rows after that look, the next tap wrote
  them again. A receipt younger than `SETTLE_MINUTES` (10) with no stock
  under it is now **settling**: an Approve adds nothing and says how many
  minutes are left, and the door does not take the file. Google gives one
  request 180 seconds; the bot's retries and its write governor add to it.
- The hold is renewed on EVERY attempt (second re-check): when a receipt
  with no stock under it is used again, this attempt's time is written on
  it BEFORE the stock rows are sent (`goodsReceiptsRepository.claimForAttempt`,
  columns G and K in one write). Counted from the first writing only, the
  hold did nothing for a second failed write. If the receipt cannot be
  marked, nothing is written.
- When the receipts cannot be read at approval, nothing is written (it used
  to go on "optimistically" and could write a second receipt).

**A run that stopped after the stock write could not be closed.** Stock in,
request waiting; the reply said "have the other admin reject it", and the
container then stood as rejected. A receipt's note now ends with the
request it belongs to (`· req <id>`, `stockImportService.receiptNote`), so
an Approve can tell its OWN earlier run from another request for the same
file. What it finds under the receipt decides:

| Under the receipt | The request | Result |
|---|---|---|
| Bales and yards are not what the header says | any | Nothing written: "the two do not match … needs a look" |
| Whole | another request's receipt (or one from before 02-Dec) | Refused as a second copy; when that other request's books are unwritten the reply names it: "Approve R-XXXX to finish it" |
| Whole, no Transactions row | its own | The books are finished (`finishBulkReceiveBooks`) and the request closes as approved; nothing is added |
| Whole, Transactions row there | its own | Nothing is written; the request closes as approved (only its status was missing) |

**Screens that pointed the wrong way:**

- After Submit the first (summary) card kept live buttons. A tap answered
  "This upload session has expired … Nothing was submitted. Please re-upload
  the file and submit again", or "Cancelled.", while the request was with
  the second admin — and following it made a second request. The summary
  card now loses its buttons when the container card takes over, the "Send
  the file" prompt loses its ❌ Cancel when the file is accepted, and for an
  hour after a Submit the cards of THAT upload (by message id, not by
  person) answer `✅ This upload was submitted (R-XXXX). Nothing more to tap
  here.` A later upload that ran out of time still gets the plain truth.
  ❌ Cancel on an old card with no upload open says there is nothing to
  cancel.
- The container card says "Pick or type a container", but typed words were
  only read after ✏️ Type new container; before that they went to the chips
  card, whose 🏠 Menu button ended the upload. A label typed while that card
  is on screen is now taken, also as a correction of one already set.
- A label that does not look like the ones in the sheet (`Jul26`: three
  letters, two digits) is flagged on the card. Said, never refused. The
  prompt's own example now has that shape.
- The second admin's card for a whole container told him to "review the
  source file" he had no link to. The request now carries what the staged
  rows hold per design (`stagedByDesign`), and the card lists it — the card
  he is sent, and the copy under 🛂 Approvals and in the hourly reminder
  (`approvalCards.buildCardFromActionJSON`), which showed no figures.
- A file arriving renews the door's fifteen minutes.
- A stopped file left the door in a state where the corrected file was
  answered by another flow; the door now stays open (see PL-3).
- One number written two ways inside a file is stopped (see PL-3).
- The plain-text last resort keeps underscores in names.

Still open after this (owner's word, or outside this change):

- The mode card before the door (in the controller) still says Strict
  blocks a design, and the Lenient mode still welcomes a repeated number.
- The words of a failed approval ("Approved but execution failed …") and
  the photo notice's tile name ("🖼 Upload Design Photo"; the tile is
  📷 Upload Product Photo) live in `approvalEvents.js`.
- 💲 Update Price stamps a design in every container, sold rows included:
  pricing 44200 for the new container re-prices March's and July's.
- In the photo step a second photo of one design sent before the first is
  approved replaces it instead of becoming page 2.

Tests: `test/unit/repositories/inventoryAppendConfirm.test.js`,
`test/unit/repositories/sheetsClient.appendOnce.test.js`, the `retry503`
case in `sheetsClient.writeGovernor.test.js`, `receiptStanding`,
`spellingClashes` and the number spellings in
`test/unit/services/stockImportService.test.js`, and the sections "the one
big write" and "after the review" of
`test/characterization/addStockPackingList.test.js` (two approvals at one
moment, rows that arrive late, the books finished, the unreadable receipts,
the staged container that fails once, the fresh read, the stale buttons,
the typed label).

Tests: `test/unit/services/stockImportService.test.js` (the rule and the
number comparison), `test/characterization/addStockPackingList.test.js`
(the door through the real controller: the cards, the container label, the
second admin, the stock sheet; a number in the sheet as a stop in every
status and warehouse; a design as a note; the rule again at the approval;
two requests for one container; the old-label warning; the strict re-upload;
the unread layout; the lost file; the plain-text last resort).

## The container of invoice SA/2026/594 (03-Dec-2026)

Owner, one day after the December list, with a second supplier workbook:
"I want to upload one more packing list having offloaded recently. Modify
the file in the same way as above." No code changed: the supplier's sheet
was rewritten once, outside the bot, into the layout of
`docs/PACKING_LIST_TEMPLATE.xlsx`, as for the December list.

### A third layout

`S. | BALE | IND | CS | DGN NO | Q | No of COL | No of Than | THAN 1..6 |
Net MTR | Net WEIGHT | Gross WEIGHT`, header on two rows, the bale number
under `BALE`. What this list holds, and the December list did not:

- **A bale holds several colours.** The six THAN columns are colour
  columns: one than of each colour, and an empty column is a colour the
  bale does not hold (ten bales of 90252). `No of COL` is a count of the
  filled columns (a formula), not a colour number. There is no shade to
  read per bale.
- **The lengths are headed MTR** and the invoice bills the same total as
  metres. December's list was in yards.
- **Design codes carry a letter** (`90253-A` to `-J`, `90266-A` to `-S`,
  `9030-A`, `9030-B`, `90249-T` to `-V`) beside one plain code (`90252`).
- The sample bale's indent is `SHIPMENT`, not `ZSHIPMENT`.
- The quality column (`Q`) is hidden in the supplier's workbook.

### The owner's rulings

| Question | Ruling, in his words |
|---|---|
| Metres or yards? | "It is actually in yards rather than in metres. Keep the numerical values same changing the unit in yards" |
| How to write the colours (the door takes one shade per bale)? | "Leave the shade blank" |
| The supplier marks 58 bales WHITE SOLID: 90266-H (35 bales, counted as one colour), 90253-I (21) and bales 392 and 393 of 90252 (counted as six colours). Which are white? | "Only 90266-H is white" |
| Eleven lengths are typed as a sum of two pieces. One length, or each piece its own than? | "Lengths as the cells show" (as for December) |
| Which container label, when December's list went in as `Dec26`? | `Dec26B`. Recommended at first without his ruling of 14-Aug-2026 in view (a second container in one month gets an exact date); shown that ruling, he chose "Keep Dec26B". BUSINESS_RULES §1e is amended. |

So: every length is written as the supplier's number and is yards; the
shade is blank on 695 bales and `WHITE` on the 35 bales of 90266-H; a
second container of one month takes the month's label and a letter. The
container card notes that `Dec26B` is not shaped like `Jul26`; that is a
note, Submit stays offered, and no reader of a container label depends on
its shape (every reader compares the whole label, upper-cased).

### What the list holds

- 731 rows: **730 bales for sale** and the sample bale 2676, which the
  file marks `ZSHIPMENT` so the card says `Excluded (not for sale): 2676`.
  The invoice counts 731 packages: its 90249-V line holds the sample.
- **4,363 thans, 129,121 yards, 27 designs**, bale numbers 261 to 470 and
  2001 to 2675. None is in the December list.
- **11 lengths in 11 bales are typed as a sum of two pieces** (`=30+30`,
  `=29+24`, `=27+23`): bales 385 to 391, 2301, 2503, 2504 and 2505. In all
  eleven the supplier's own than count includes both pieces. The file
  carries each as ONE length (50 to 60 yards), the owner's choice; the
  card says `Than-count corrections: 13 bale(s)`. The other form (each
  piece its own than, 4,374 thans) was built, checked and not sent, so
  that only one file for this container exists.
- Bales 392 and 393: the supplier counts 5 thans and lists six lengths.
  The lengths are trusted, as the reader always does; the warehouse counts
  these two.
- Where a bale has an empty colour column (2503, 2504, 2505, 385 to 391)
  the reader numbers the thans over the filled cells, so than 3 is not
  colour column 3 there.

### How it was checked

The file against the supplier's sheet bale by bale, three ways: the
converter's own checks, a second reader written by an independent checker,
and a read of the raw XML with no spreadsheet library. Every formula of
the supplier's sheet recalculated to its stored value. The invoice against
the packing list, line by line. The upload through the real controller,
offline, with the whole December container already in the sheet: the
cards, the label, the second admin's Approve, every row written; a number
already in the sheet, in any store, stops the file; nothing is written
twice by a double Approve or by two requests. Not checked, because it
cannot be from here: the live sheet and Google's own behaviour.

### Older weak spots this container meets (owner: "I will go for fix later")

Found by that rehearsal. None is in the upload; each has a way round.

| What | Where | Until it is fixed |
|---|---|---|
| The 🚚 Transfer Stock tile, and a transfer raised from the supply-request cart, cannot pick a bale whose shade is blank (695 of the 730 bales): the screen calls the blank shade `DEFAULT` and the stock lookup compares that word with the empty cell | `transferFlow.js` (`r.shade \|\| 'DEFAULT'`), `transferService.availableBales`, the cart line in the controller | The typed line: `Transfer 2001, 2002 to kano` |
| Lists cut short without a word: Transfer Stock 30 designs, Sell Bale 24 designs and 12 bales of a design, Sell Bundles 12 designs, Update Price 45 designs; the photo upload list 24 codes, the photo notice 20 names, the second admin's card 12 designs | `transferFlow.js`, `sellBaleFlow.js`, `bundleSaleFlow.js`; Update Price and the photo list are in the controller, the notice in `approvalEvents.js` | The typed lines by bale number and the Supply Request reach every bale; `Price 90253-A 1500`; ✏️ Type a design number in the photo door |
| Sale approval, Step 2: a typed pair whose code is not exactly the design's (`90253-a:1500`, or `90253:1500`) is accepted; the design is charged the first rate typed and the invoice prints it at 0 | `approvalEvents.js` (the typed reply), `inventoryService` (the first-rate fallback), `invoiceService` | Type each code as the card prints it, or one rate for all, and compare the Outstanding line |
| A design code ending in `-A`, typed alone, is read as a bale number (`Bale 90253 not found.`); the code without its letter finds no stock | the bale-card reader | `Stock 90253-A` |
| A blank shade reads differently from screen to screen: `DEFAULT`, `(NO-SHADE)`, a dash, nothing | several | Nothing to do; all mean "no shade recorded" |

### Ruled 04-Dec-2026: a bale of mixed colours keeps no shade

Asked whether each than should get its colour once the catalogue pictures
are in, the owner answered: "the packaging of some of the bales has all or
some colours/shade mixed together in a bale … there can be 5 different
colour/shade in each. In that case, I don't need to update the colour/shade
or find out the bale with the colour or shade. But I need to upload the
image of that catalogue, which exists inside that design."

- The shade of such a bale stays empty, as the packing list gives it. No
  colour is recorded per than, and nothing is to be built that fills one.
- The catalogue picture of the design is what carries the colours. (The
  Supply Request already shows it: a design with one shade or none skips
  the shade step and its quantity card carries the picture.)
- "The same goes for the operation in transfer by tap when there is no
  explicit shade mentioned": read as "a transfer must work for a bale
  with no shade". Today the tile does not (first row of the table above).
  That reading was put back to him with the list below.

### Proposed to the owner, 04-Dec-2026; three of five built the same day

He asked for the list "before implementing". His answer, 04-Dec: "As we go
ahead, we are going to minimise the typed request unless the telemetry
shows that it was used at a much higher time … Only for your
recommendation in typed rates at approval design code, typed alone, or
anything else like that. Go with the recommendation of others."

| # | Item | State |
|---|---|---|
| 1 | A bale with no shade works everywhere; screens say `Mixed` | **built, MIX-1** (`specs/MIX-1_NO_SHADE_BALES.md`, BUSINESS_RULES §1f) |
| 2 | No list is cut: Back and Next on Transfer Stock, Sell Bale, Sell Bundles, Update Price and the photo picker; the second admin's card and the photo notice name every design | **built, PGN-1** (`specs/PGN-1_NO_LIST_IS_CUT.md`) |
| 3 | Typed rates at approval: letter case ignored, a code that is not on the request refused, no design booked at another design's rate | **not built.** Typed; re-proposed to him as taps (one chip per design at Step 2). Waits for his choice |
| 4 | A design code typed alone (`90253-A`) answers with its stock | **not built.** Typed; waits for his choice |
| 5 | A container waiting for approval survives a restart | **built, STG-1** (`specs/STG-1_STAGED_CONTAINER_SURVIVES_RESTART.md`, one new database table) |

Protected files touched, both named in the proposal he approved: the
controller (Update Price and the photo picker paged, the cart line's word)
and `approvalEvents.js` (the photo notice, one statement). The typed rates
in `approvalEvents.js` are item 3 and were not touched.

Deployed 04-Dec-2026, on his word ("Go with your recommendations and deploy").

### Still open, the owner's word needed

- Teaching the reader this layout, or December's.
- The other three stock doors and the rule of 02-Dec (PL-3).
