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
same bale when they differ only by spaces, letter case or leading zeros
(`0746` is `746`: the sheet stores what is written the way a person types
it, so `0746` would land as the number 746).

- **At the upload** (`stockImportService.detectInventoryConflicts`,
  `addStockFlow`): the card says how many numbers are in the sheet already,
  folds them into runs (`746–759, 761`), names the first eight with
  warehouse, design, shade, container and thans available, and says what to
  do. Nothing is queued. When every number of the file is there, the card
  says the file looks entered already.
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
| The stock write fails after the receipt header was written | The header stayed with nothing under it, and its file hash answered "already imported" for ever: the approval could not be repeated and the file could not be sent again | The reply says `Nothing was added … tap ✅ Approve again`. A receipt of the last 7 days with NO stock row under it is a failed attempt (`stockImportService.receiptStanding`): the door lets the file in again and the executor uses that header instead of writing a second one. A receipt WITH stock under it refuses in true words (`already in the stock sheet as GRN-… (N rows)`); an older empty one is left alone, as before |
| One completely empty row inside the stock | Google appends after the table that starts at A1, so the rows would be INSERTED at the gap and every row below would move. The bot skips empty rows when it reads, so nobody would see it | `inventoryRepository.firstGapRow` is checked at the door and again right before the write: the card names the row and nothing is added |
| Two thans of one bale get the same internal id | The generator's four-character tail repeats now and then (it did in July, `BAL-20260713-864-bjwg` twice) | Ids minted in one call are unique within it |

When the write fails and the sheet cannot be read either, the reply says
`could not confirm … Do not approve again and do not send the file again`
and names the receipt to look for. Nothing is ever re-sent by the bot.

Not done, and why:

- A bot that stops between the stock write and the end of the approval
  leaves the stock in, the request waiting and no Transactions row. The
  reply to a second Approve is true (`already in the stock sheet as GRN-…`)
  and the other admin rejects the leftover request. Finishing the books by
  itself is a separate piece of work.
- The staged rows still live on the bot's own disk (see above): a restart
  between Submit and Approve still means sending the file again. Keeping
  them in the database needs a table, which needs the owner's word.
- Two approvals of two requests for one container in the same second are
  not serialised. One after the other, the second is refused.
- Whether Google's table detection really stops at an empty row could not
  be tried from here; the check follows Google's documented rule and the
  Contacts incident of 14-Aug (SHEET-FIX-1).

Tests: `test/unit/repositories/inventoryAppendConfirm.test.js`,
`test/unit/repositories/sheetsClient.appendOnce.test.js`, the `retry503`
case in `sheetsClient.writeGovernor.test.js`, `receiptStanding` in
`test/unit/services/stockImportService.test.js`, and the section "the one
big write" of `test/characterization/addStockPackingList.test.js`.

Tests: `test/unit/services/stockImportService.test.js` (the rule and the
number comparison), `test/characterization/addStockPackingList.test.js`
(the door through the real controller: the cards, the container label, the
second admin, the stock sheet; a number in the sheet as a stop in every
status and warehouse; a design as a note; the rule again at the approval;
two requests for one container; the old-label warning; the strict re-upload;
the unread layout; the lost file; the plain-text last resort).
