# CAT-H1 — sample catalogues by design, and FIX-CATLEDGER

Built 04-Dec-2026 on the session branch. After the build was started the
owner wrote "Show me the layout before implementation, please." The four
screens were shown to him the same day (in chat and as the page
https://claude.ai/artifact/Rfh6vLmN94soQJCnDim97K) with three choices.

**Approved by the owner, 04-Dec-2026:** "The sample catalogue screen looks
all good. Go ahead with the implementation. Keep it in the CRM tile. There
will be entries made for this through one admin approval, entered by one of
the employees in the company as a sheet or in the typing."

- The layout stands as shown: the tile stays where it is (👥 CRM →
  🧑‍💼 Marketers → 📊 Catalog Tracker opens on the list), `With marketers` is
  drawn only when a marketer holds a copy, the list is ordered most copies
  with us first.
- **Not deployed yet**: it goes live on his word to deploy.
- **His last sentence is a new door** (section 9): proposed to him, not built.

Owner, 04-Dec-2026, with two pictures (the Supply Request design screen and
the Stock by shade card): "I want to see the sample catalogue same like the
picture above to know the quantity of each catalogue remaining with us. Once
I select the design it show 2 option. 1. With us → Office/store/warehouse
(details). 2. With customer (registered) [Make the layout which brings out
which customer hold that design]. Example - image2, just design with customer
and the quantity with size they hold".

## 1. What was there

📊 Catalog Tracker (👥 CRM → 🧑‍💼 Marketers) opened on a menu of five views.
Stock Overview asked for a warehouse and then printed a text page per design
(`Big: 3 office / 1 cust / 0 mkt`). Nothing answered "how many of each
catalogue are left with us" at a glance, and nothing answered "who holds
design X".

## 2. Now

The tile opens on the catalogues **by design**. The other views are one tap
away under `📊 More views`, whose menu now starts with `📚 By Design`.

**The list** (the Supply Request's own layout: one design a row, eight a
page, `⬅️ Prev` · `More (N) ➡️`). The pair is *with us / total*, as the
supply request's pair is *remaining / opening*. Most copies with us first.

```
📚 Sample catalogues · 🏬 All places
📊 42 / 56 (with us / total)

Select design (1–8 of 11):
[90252 (9 / 9)]
[77019 (6 / 11)]
…
[More (3) ➡️]
[📊 More views] [🏠 Back to menu]
```

**One design** — the two options. A third, `🧑‍💼 With marketers`, is drawn
only when a marketer holds a copy (otherwise the numbers would not add up).

```
📚 77019 — sample catalogue
📊 6 / 11 (with us / total)
[🏬 With us (6)]
[👤 With customers (4)]
[🧑‍💼 With marketers (1)]
[⬅️ Designs] [🏠 Back to menu]
```

**With us** — one block per office, store or warehouse that holds a copy.

```
📚 77019 — with us
🏬 6 catalogues · 2 places

🏬 IDUMOTA — 4
📘 Big ×3 · 📗 Small ×1

🏬 Kano office — 2
📘 Big ×2
[⬅️ 77019] [⬅️ Designs]
[🏠 Back to menu]
```

**With customers** — the Stock by shade card's grammar: the day the oldest
copy went out, the customer, how many, and under it the sizes. Longest-held
first. Twelve people a page.

```
📚 77019 — with customers
👤 4 catalogues · 3 customers

15-Jul-26 — Alabi Johnson (2)
📘 Big ×2

06-Aug-26 — Sir Pee (1)
📗 Small ×1

01-Dec-26 — OKESON (1)
📘 Big ×1
```

Read-only. `⬅️ Designs` returns to the page the person left.

## 3. Where the numbers come from

| Figure | Source |
|---|---|
| with us, total, the counts on the buttons | the **CatalogStock** sheet (`InOfficeQty`, `WithCustomersQty`, `WithMarketersQty`), every size and place summed |
| the places and sizes under With us | the same rows, one by one |
| the people under With customers / With marketers | the **CatalogLedger** rows the bot can read (status `active`), plus every **approved** catalogue supply or loan request that no readable ledger row answers for |

When the stock sheet's count and the names do not add up, the card ends
`ℹ️ The stock sheet counts 4 with customers; 1 is named here.` It never picks
one of the two in silence.

Nothing is stored: every figure is computed when the card is drawn (rule 5b).

**A sheet that could not be read is not an empty sheet.** The names are
worked out from two records together: the ledger says which catalogues came
back, the approved requests name the ones the ledger cannot. So when the
ledger cannot be read (a quota refusal, a moment's outage) the card names
**nobody** and says why, with `🔄 Try again`:

```
📚 8001 — with customers

⚠️ The catalogue ledger could not be read just now, so nobody is named here.
The stock sheet counts 0 with customers. Tap 🔄 Try again in a minute.
```

Read as empty, the ledger would have made every catalogue ever supplied look
still out, the returned ones included. In the same way, when the stock sheet
cannot be read no screen says "no catalogue stock is recorded": it says the
sheet could not be read and offers `🔄 Try again`. When only the approvals
sheet cannot be read, the names the ledger holds are shown with the line
`⚠️ The approvals sheet could not be read just now: a name may be missing.`

## 4. FIX-CATLEDGER: the ledger row had no customer on it

Found while building this. The approval executor hands the ledger row to the
sheet writer in one spelling (`catalogSize`, `recipientName`, `dateOut`, and
no id) and the writer read the other (`catalog_size`, `recipient_name`,
`date_out`, `ledger_id`). So every approved catalogue supply or loan wrote:

```
LedgerId ''  · Design 77019 · CatalogSize '' · Warehouse IDUMOTA · Quantity 2
Action supply · RecipientType '' · RecipientName '' · Status active · DateOut ''
```

The counts on CatalogStock moved correctly. But the bot reads only ledger
rows that carry an id, so:

- By Customer and By Marketer in the tracker showed nobody;
- ↩️ Return Catalog had nothing to offer, so a catalogue could not be taken
  back through the bot;
- nothing could say who holds a design.

**Fixed forward**: `catalogLedgerRepository` reads both spellings and gives a
row an id (`CLG-20261204-1A2B3C4D`) when it has none. A supply approved from
now on is a complete row.

**The rows already in the sheet** stay as they are until the one-off is run
(owner step, dry run first):

```
node scripts/repair-catalog-ledger.js            # lists what it would fill in
node scripts/repair-catalog-ledger.js --commit   # fills the rows in
```

It matches a blank row to the request approved within five minutes of it
(same design, place, quantity and kind) and writes eight cells of that row:
LedgerId, CatalogSize, RecipientType, RecipientName, DateOut, RequestedBy,
ApprovedBy, ApprovalRequestId. No row is added, deleted or moved; a row it
cannot match is listed and left.

**The new view does not wait for the one-off**: it names the people from the
approved requests wherever the ledger cannot (section 3).

## 5. Code

| File | Change |
|---|---|
| `src/services/catalogueHoldings.js` (new) | pure: `designs`, `totals`, `withUs`, `outstanding`, `holders` |
| `src/flows/catalogueHoldingsView.js` (new) | the four screens; callbacks `ctr:dv:*` |
| `src/controllers/catalogFlowController.js` | the tile opens on the list; `ctr:dv:` is handed to the view; the menu's first row |
| `src/repositories/catalogLedgerRepository.js` | FIX-CATLEDGER: both spellings, an id when missing; `getAllStrict` (throws when the sheet could not be read; `getAll` still answers an empty list, as before) |
| `src/repositories/catalogStockRepository.js` | `getAllStrict`, the same |
| `scripts/repair-catalog-ledger.js` (new) | the one-off for the rows already in the sheet |

Callbacks (inside the tracker's namespace, so the main controller is not
touched): `ctr:dv:l:<page>` the list · `ctr:dv:ls` the list at the page left ·
`ctr:dv:d:<design>` one design · `ctr:dv:u:<design>` with us ·
`ctr:dv:c:<page>:<design>` with customers · `ctr:dv:m:<page>:<design>` with
marketers. No sheet, column, Settings key or action code.

## 6. Not done, and what needs the owner's word

- **A tile of its own.** The view lives behind 📊 Catalog Tracker (CRM →
  Marketers), three taps from the menu. A tile elsewhere (for example in
  📦 Inventory or 📊 Reporting) is one line in the menu register and one line
  in the main controller: say where.
- **By Customer / By Marketer** (the older tracker views) still read the
  ledger alone, so they show nobody for supplies approved before the fix
  until the one-off is run.
- **Counts from before 03-Oct-2026.** Until CAT-F1 an approved supply could
  rewrite a CatalogStock row with zeros. If such a row was never corrected
  in 🗂 Manage Catalog Stock, its count is wrong; the `ℹ️` line will show it.
- No filter by store on the list; no search by customer ("which catalogues
  does X hold" is By Customer).

## 7. Live check (owner)

1. 👥 CRM → 🧑‍💼 Marketers → 📊 Catalog Tracker: the design list, each chip
   `design (with us / total)`.
2. Tap a design → `🏬 With us` → the places and sizes; `⬅️` back → `👤 With
   customers` → the names, the day, the count and the sizes.
3. Supply one catalogue to a customer (📦 Supply Catalog, approve it) and
   open that design again: the customer is named, and ↩️ Return Catalog now
   offers it.
4. Run `node scripts/repair-catalog-ledger.js`, read the list, then
   `--commit`; open 📊 More views → 👤 By Customer: the older supplies are
   there too.

## 8. Review, 04-Dec-2026

An independent review found the matching and counting sound (nothing is
counted twice before or after the one-off; a returned catalogue is not named
from its request; loans and supplies never cross; the one-off is idempotent
and its cell ranges match the sheet), and one fault, closed the same day:
a CatalogLedger read that failed was read as an empty ledger, so the With
customers card named every catalogue ever supplied, returned ones included,
with no warning. Section 3 above ("a sheet that could not be read is not an
empty sheet") is the fix.

## 9. The entry door: proposed 04-Dec-2026, NOT built

Owner, 04-Dec-2026: "There will be entries made for this through one admin
approval, entered by one of the employees in the company as a sheet or in
the typing."

**What exists today.** 🗂 Manage Catalog Stock is admins only and writes the
CatalogStock sheet at once, with no approval (add: design → size → place →
quantity; view / edit: adjust a count). 📦 Supply Catalog, 📋 Loan to Marketer
and ↩️ Return Catalog are open to the departments that list them, one
catalogue line per request, one admin approves each. There is no sheet
upload and no way to enter many lines at once. So his sentence is a new
door, and it was shown to him as a layout before anything is built (his
standing wish: "Show me the layout before implementation, please.").

**Proposed** (the same page as above, second part):

1. A new tile `📥 Catalogue Entry` in 👥 CRM → 🧑‍💼 Marketers.
2. Two ways in, one check card. Typed inside the door, one line per entry:
   `design, size, place, quantity` and, for a catalogue with a customer,
   `, customer, day given`. Or a sheet (.xlsx / .csv) with the columns
   Design · Size · Place · Quantity · Customer · Given on; the bot sends a
   ready template.
3. The check card lists what was read (`🏬 With us` with the number recorded
   now beside each line; `👤 With customers`) and what was not read, with the
   reason. `✅ Submit for approval` raises ONE request.
4. One admin approves (never the person who entered it). On approval the
   with-us lines set the count of their design + size + place, the customer
   lines add to "with customers" and write one ledger row each, so the
   customer shows under With customers and the catalogue can be returned.

**Waiting for his word:**

| # | Question | Recommended |
|---|---|---|
| 1 | A line with no customer: a count that replaces the recorded number, or an addition | a count (idempotent: the same sheet twice changes nothing; the card shows the old number) |
| 2 | Who may enter | the departments he lists for the new tile, and every admin; an admin's own entry needs one other admin |
| 3 | 🗂 Manage Catalog Stock (admin, direct, no approval) | keep it for corrections |
| 4 | A customer name that is not on the customer list | the line is not read (BUSINESS_RULES §9: no free-typed customer names) |
| 5 | Sign-offs | a new action code (working name `catalog_entry`, tap-flow only, one admin, raised through the approval gate like `catalog_supply`); the main controller (one `act:` case, one prefix block, one file block, one typed-step block) |

Not in the proposal: marketers (a catalogue with a marketer goes through
📋 Loan to Marketer); a typed command outside the door (he is reducing typed
commands; these lines are typed inside a door opened by a tap).

