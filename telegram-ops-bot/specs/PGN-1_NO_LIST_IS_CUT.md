# PGN-1 — no list is cut: long pickers get pages

Built and deployed 04-Dec-2026 (the owner's word: "Go with your recommendations and deploy").

Found on the rehearsal of the container of invoice SA/2026/594 (27 designs,
730 bales): several pickers stop at a fixed number and say nothing, so a
design or a bale past the cut cannot be reached by tapping. Proposed to the
owner on 04-Dec as item 2 of five ("no list is cut: Back / Next on Transfer
Stock, Sell Bale, Sell Bundles, Update Price, the photo picker; the second
admin's card and the photo notice name every design"; the proposal named the
controller and the approvals file). Owner: "Go with the recommendation of
others."

## 1. What was cut

| Screen | Cut at | What the person saw |
|---|---|---|
| 🚚 Transfer Stock → designs | 30 designs | nothing |
| 💰 Sell Bale → designs | 24 designs | nothing |
| 💰 Sell Bale → bales of a design | 12 bales | `…N more — narrow by design` (a chip that did nothing) |
| 🧵 Sell Bundles → designs | 12 designs | nothing |
| 🧵 Sell Bundles → bale list | 20 bales | nothing |
| 💲 Update Price → designs | 45 designs | nothing |
| 📷 Upload Product Photo → designs | 24 designs | nothing |
| the second admin's container card | 12 designs | `…+N more designs` |
| the photo notice after a container lands | 20 designs | `…+N more` |

## 2. The grammar (one, for every paged list)

The grammar the owner accepted on Customer Details (CRM-R1).

- **Page size = the old cut.** A list that fitted is drawn byte for byte as
  before: no extra row, no extra line.
- **The row** `◀ Back` · `Next ▶` is the first row after the item chips. On
  the first page it holds `Next ▶` alone, on the last `◀ Back` alone. It
  replaces the dead `…N more` chip.
- **The last line of the text** reads `page 2 of 3`.
- A page tap redraws the same message. The page is remembered in the
  session: coming back from a deeper step returns to the page the person
  left; choosing another store, container or design starts at page 1.
- A chip carries its position in the WHOLE list, so a tap means the same on
  any page. A page that no longer exists (the list shrank) shows the last
  page: no error.
- **Two Backs.** Where a paged screen also has a step-back button that read
  just `⬅ Back`, that button names where it goes while the list has more
  than one page: `⬅ Back to warehouses` (Transfer Stock), `⬅ Back to
  containers` (Sell Bundles). With one page it keeps its old label.
- Every paged screen keeps its own exit row on every page.

`src/utils/listPager.js`: `paginate(list, page, size)` · `navRow(pg, cbFor)`
· `pageSuffix(pg, sep)`.

## 3. The paged screens

| Screen | A page | Page callback | Page kept in |
|---|---|---|---|
| 🚚 Transfer Stock → designs | 30 | `trf:dgpg:<n>` | `session._dgPage` |
| 💰 Sell Bale → designs | 24 | `sb:dgpg:<n>` | `session.dgPage` |
| 💰 Sell Bale → bales | 12 | `sb:blpg:<n>` | `session.blPage` |
| 🧵 Sell Bundles → designs | 12 | `bs:dgpg:<n>` | the flow's session |
| 🧵 Sell Bundles → bale list | 20 | `bs:blpg:<n>` | the flow's session |
| 💲 Update Price → designs | 45 | `uppg:<n>` | `session.page` |
| 📷 Upload Product Photo → designs | 24 | `dap:dpg:<n>` | `session.designPage` |

The photo picker is now drawn on the flow's own message, so a page tap
edits it in place (the first draw sends it, as before).

## 4. Named in full

Two messages are a text, not a keyboard, so they have no pages. They name
every item that fits a Telegram message (4,096 characters) and count only
what cannot fit. `src/utils/textBudget.js`: `countWithin` · `joinWithin` ·
`fitLines`. A line is never cut in the middle.

- **The second admin's container card** (also the copy under 🛂 Approvals and
  in the reminder): one line per design, all of them while the block stays
  within its room; past that, the remaining designs are named by code on
  one line (`  …and 14 more: 90253-A, 90254-B, …`).
- **The photo notice** after a container lands (`📸 New container Dec26B
  landed — 27 design(s) need a FRESH catalogue photo:`): every design code
  that fits, then `…+N more`. Design codes are escaped (`_`, `*`, a
  backtick, `[`), so a code with one of them can no longer make Telegram
  refuse the whole notice. `]` is left alone: this Markdown would print the
  backslash.

## 5. Code

| File | Change |
|---|---|
| `src/utils/listPager.js` (new) | the paging helper |
| `src/utils/textBudget.js` (new) | the text-room helper |
| `src/flows/transferFlow.js` | `showDesigns` paged |
| `src/flows/sellBaleFlow.js` | designs and bales paged |
| `src/flows/bundleSaleFlow.js` | designs and the bale list paged |
| `src/controllers/telegramController.js` | Update Price and the photo picker paged; two callback branches (`uppg:`, `dap:dpg:`) |
| `src/services/approvalCards.js` | `buildReceiveDetail`: every design |
| `src/events/approvalEvents.js` | the photo notice: every design, codes escaped (one statement) |

No sheet, column, Settings key or action code.

## 6. Not done, and what needs the owner's word

Lists that are still cut (outside what the go named):

- people pickers: the transfer's dispatcher / receiver list (12), the
  seller list (24);
- 📝 Quick Order Entry: the first 40 customers with no search, 90 designs;
- 💲 Update Price → the shade picker of one design.

## 7. Live check (owner)

1. 🚚 Transfer Stock → a store with more than 30 designs: `Next ▶` under the
   chips, `page 1 of 2` as the last line, the step-back button reads
   `⬅ Back to warehouses`; a design on page 2 opens its own quantity screen.
2. 💰 Sell Bale → a design with more than 12 bales: page 2, add a bale, come
   back: still page 2.
3. 💲 Update Price → `Next ▶` → a design on page 2 → ⬅ Back: page 2 again.
4. 📷 Upload Product Photo → `Next ▶`: the same message changes, no second
   message is sent.
5. A store with few designs: every screen exactly as before.

## 8. Review, 04-Dec-2026

An independent review found no fault: a page number that is not a number,
is negative or is out of range lands on a page that exists; a list that
shrinks lands on its last page; a one-page list is byte for byte as before;
every page, first and last, keeps its own exit row; a chip tapped after the
list changed behaves exactly as the unpaged chip did; with 300 long design
codes the container card stays under Telegram's limit on the admins'
message, the 🛂 card and the reminder. One leftover was corrected: the photo
notice no longer escapes `]`.

