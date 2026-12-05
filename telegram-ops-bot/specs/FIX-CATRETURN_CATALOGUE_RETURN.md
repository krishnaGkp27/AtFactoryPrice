# FIX-CATRETURN — a catalogue return is one write, and both places end up right

Found 04-Dec-2026 by the independent review of the catalogue entry door
(`specs/CAT-E1_CATALOGUE_ENTRY.md` §11). The faults are older than that
door; a catalogue entered through it is taken back through ↩️ Return
Catalog, so they were fixed before it went live. Tested offline only.

## What was wrong

↩️ Return Catalog (👥 CRM → 🧑‍💼 Marketers) asks who returns, which
catalogues, and to which place; one admin approves. The approval then:

1. **Returned to another place than it was given from, moved the wrong
   numbers.** The count out ("with customers" or "with marketers") was
   lowered at the RETURN place, not at the place the catalogue was given
   from.
   - The return place had no row for that design and size: the ledger row
     was marked returned and NO number moved. The catalogues that came back
     were on no row, and the place they were given from still counted them
     out with nobody named.
   - The return place had a row: its "with customers" went BELOW ZERO, and
     the place the catalogue was given from still counted it out.
2. **A sheet that failed to read in the middle of a return passed as
   "nothing to do".** With two catalogues on one request, the second was
   skipped, or its ledger row was marked returned and never added back to
   the stock, and the request was closed as approved.
3. **Two writes per catalogue** (the ledger row, then the numbers): a
   failure between them left the two sheets disagreeing, and a second tap
   could not repair it.

All three proved offline on the old code by the reviewers.

## Now

`src/services/catalogueReturn.js`. One fresh read of the CatalogStock and
CatalogLedger sheets inside the one catalogue lock; the whole return worked
out from that read (`plan`, pure); ONE write (`sheetsClient.atomicWrite`)
for every ledger row and every number: saved whole, or not at all.

| | Rule |
|---|---|
| The count out | lowered at the place the catalogue was GIVEN FROM (the ledger row's own place): "with customers", or "with marketers" for a marketer's loan |
| "With us" | raised at the place it CAME BACK TO; ~~a row is added there when the place has none for that design and size~~ **Replaced by CAT-L1 on 05-Dec-2026:** the row is the load's row at the place it came back to (`catalogueReturn.plan`); one is added when that place has none for that load |
| Finding the row | by the one reading of "the same design, size and place" every catalogue writer uses (`utils/catalogueKey`): letter case, doubled spaces and characters that cannot be seen do not hide a row. (Found by the second review round: the entry door matched this way and the return by letter case alone, so a catalogue entered against a hand-typed row `Store  One` came back as a SECOND row.) |
| Never below zero | when the stock sheet counts fewer out than came back, that count becomes 0 and the reply says so, once per row, with the count as the sheet held it: `The stock sheet counted 1 with customers for 7001 Big at Store One, and 3 came back: that count is 0 now.` |
| Two rows of one design, size and place | where the stock sheet holds a place this return would read or write on more than one row (`Store One` and `Store  One`), no row is chosen: `Nothing was changed: the CatalogStock sheet holds 7001 Big at Store One in 2 rows (rows 2 and 3). Make them one row in the sheet first. Then tap ✅ Approve again, from 🛂 Approvals.` The request waits. (Found by the third review round: the first of the rows was lowered, whichever of them really counted the copies out.) |
| No row at the place it was given from | nothing is lowered there, what came back is still counted with us, and the reply says so: `The stock sheet has no row for 7001 Big at Store One, the place this catalogue was given from, so no count was lowered there. If another row still counts it out, lower that count in the sheet. This return has counted it with us already.` No other row is touched on a guess |
| A row the return adds | named in the reply, so the same copies are not also counted on another row by hand: `A new row was added to the stock sheet: 7001 Big at Office Two · 2 with us.` |
| Already returned | a ledger row that is already marked returned is passed over, so a second ✅ Approve writes nothing twice; the reply says which lines were passed over |
| Another status | a ledger row that is neither active nor returned (a hand edit such as `lost`) is passed over and named by its own status |
| A sheet that cannot be read | the return stops before anything is written: `Nothing was changed: the catalogue sheets could not be read right now (…). Tap ✅ Approve again in a minute, from 🛂 Approvals.` The request waits |
| The write fails | nothing is changed; the request waits; the next ✅ Approve does all of it once. A refusal Google states reads `Nothing was changed (…)`; any other error keeps to what the sheets show: `Nothing is changed as far as the sheets show right now (…). Wait a minute, then tap ✅ Approve again …` |
| The write answers with an error but landed | recognised by reading the ledger back (every row of the return reads returned); nothing is written again |

The plain case (back to the place it was given from, the counts agree) reads
exactly as before: the reply gains no line. A return that adds a row says so.

The ledger row gets the same three cells as before: the status `returned`,
when it came back, and who approved the return.

## Not changed

- The ↩️ Return Catalog screens, the request, who approves.
- ~~📦 Supply Catalog and 📋 Loan to Marketer still write the stock numbers
  and then the ledger row as two writes (a failure between them was not
  reported by the review; moving them to one write is a small follow-up,
  the owner's word).~~ **Replaced by CAT-L1 on 05-Dec-2026:** a hand-out is
  now one write (`catalogueHandout.apply`).
- No sheet, column, Settings key or action code.

## Code and tests

| File | Role |
|---|---|
| `src/services/catalogueReturn.js` | `plan` (pure), `note`, `apply` |
| `src/repositories/catalogLedgerRepository.js` | `returnedOps`: the returned rows as parts of the one write |
| `src/services/inventoryService.js` | the `catalog_return` branch hands over to the service |

`test/unit/services/catalogueReturn.test.js` (17: another place with and
without a row, a marketer's loan, counts that do not agree, an unreadable
sheet, the write failing, the write landing behind an error, a row that
differs only in spacing, two lines against one short count, a line with
another status, a place on two rows of the stock sheet),
`test/unit/services/catalogExecutorFields.test.js` (the executor path),
`test/characterization/catalogueEntryDoor.test.js` (an entered catalogue
taken back to another place, through the real controller).

## Owner: live check

1. 📊 Catalog Tracker → a design → With customers: pick a customer who
   holds a catalogue given from one place.
2. ↩️ Return Catalog → From Customer → that customer → the catalogue →
   return it to ANOTHER place → Submit → the other admin approves.
3. 📊 Catalog Tracker → the design → With us: the place it came back to
   counts it; With customers no longer names the customer.

Returns approved BEFORE this fix to another place than the catalogue was
given from left the counts wrong (see "What was wrong"). They are not
repaired by this change: ~~correct those rows with 📥 Catalogue Entry (a
count) or 🗂 Manage Catalog Stock.~~ **Replaced by CAT-L1 on 05-Dec-2026:**
correct those rows with 🗂 Manage Catalog Stock only. A Catalogue Entry now
adds a new load; it corrects nothing.
