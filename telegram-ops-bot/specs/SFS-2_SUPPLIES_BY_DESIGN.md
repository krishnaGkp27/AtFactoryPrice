# SFS-2 — Supplies of one warehouse by design (📦 Supply Details → 🏭 Warehouse wise)

**Status: BUILT 29-Dec-2026, the day it was signed off (§11). The return-credit repair of §7 is a commit of its own.**

## 1. The ask (owner, 29-Dec-2026)

First message: "Let me know how I can see the supply details for my particular warehouse.
Selecting a design shows up all the supply in chronological order. Once I select a date, it
shows up the person to whom I supplied, or the chips themselves will show the bail, the rate,
and the customer name, if it is possible. Let me know the layout before implementation. Also,
let me know if there is already such a thing existing under reporting."

Second message, with a hand sketch, in answer to the first layout (§9): "Let me know if you
understand the navigation in three steps, and let me know a suitable place where we can chip
in this navigation of three steps. The brief idea is: 1. Once we select the warehouse, it will
show up the designs which have been sold from there, in some better order decided by you. 2. On
tapping the chip again, it will show up the dates in ascending order of the supply, with the
chips showing the date and, with suffix T, how many units of than were supplied from there. 3.
On type tapping the chip, it will show up the complete detail of customer name, the date, and
the detail of the shade corresponding to the shades. I hope you understand. Let me know your
refined proposal of layout and the chips to fit in before implementation."

**The sketch, left to right (THE CONTRACT):** `Warehouse` with chips Lagos, Kano and more →
`Design` with chips 9043-A, 9043-B and more → `Ascending order of Date` with chips
`7 Feb 2t`, `11 Feb 4t` and more, and under them two boxes, `Show in Bales + thans` and
`Next` → a card: `Customer Name` / `Date` / `Shade: 1 - 4t, 2 - 5t, 3 - 2t`.

What it changed against the first layout: dates **ascending** (he had been offered newest
first); a chip is a **date and its thans**, not date · bale · rate · customer; thans are the
unit, bales + thans a **switch**; the warehouse leads **straight to the designs**, with no date
screen in between; the last card lists the shades.

**The answer to the layout (owner, the same day):** "Deploy so that I can test immediately". Then:
"Before you deploy let me know if the date is like the filter to select the duration?" He was told: no,
each date chip is one day, and `📅 By date, all designs` is the list of dates there is today, not a
filter; a duration can be added with the Sales Report's two taps (drawn with `📆 Pick dates` and
`All dates`). His ruling: "So what is the purpose of it than, I am already been shown the design
followed by supplies made on all dates? Instead of this let us use date picker."

**Read as:** the button `📅 By date, all designs` goes, and the older list behind it with it;
`📆 Pick dates` stands in its place. The date chips of a design stay as he sketched them.

## 2. What existed before (walked on the live code `610d9ab8`, made-up data)

| Screen (all under 📊 Reporting) | Shows | Missing |
|---|---|---|
| 📦 Supply Details → 🏭 Warehouse wise (6 taps) | store → date → customer → designs, bale numbers | a design step |
| 📦 Supply Details → 🎨 Stock by shade → store → design → shade (6 taps; admins + Dispatch) | date, customer, quantity, bale numbers, oldest first | one shade at a time |
| 🏬 Store Sales → store → date (4 taps) | customers, designs, shades, bale numbers | a design step |
| 📦 Supply Details → Design / Product wise → Date-wise (8 taps) | date → customer → bale numbers, value | the store: all stores mixed, none named |
| 📒 Customer Supplies → customer → date → 🔎 Full details (5 taps) | bale and rate (admins) | starts from the customer; the rate shown can be wrong (§7) |

Outside Reporting, the website's Movement page lists one design from one warehouse by date
with each customer (no thans per shade; admins and managers).

## 3. The place: 📊 Reporting → 📦 Supply Details → 🏭 Warehouse wise

- His first message names it ("the supply details for my particular warehouse"), it already
  starts with the warehouse, and `sdd:` is already routed: **no main-controller change**, no new
  tile, no sheet, Settings key, action code or approval change.
- After the warehouse the **designs** open. The date list of 24-Jul-2026 (SDD-1: date → customer →
  designs, with the 02-Aug sale-document buttons) is gone by his ruling above. What it showed is in
  📒 Customer Supplies (customer → date, with `📄 Sale doc` and `🧮 Reconcile sale doc`) and, per
  store and day, in 🏬 Store Sales.
- Six taps from the main menu to the details, as on this button today.
- Not chosen: a button of its own in Reporting (five taps, but the twelfth there; it can be done
  without the controller through a registry callback, as `rmc:start` is); inside 🏬 Store Sales
  (the first layout: his sketch has no date screen between warehouse and design, and he closed that
  tile to additions on 22-Sep); inside Stock by shade (seven taps, admins + Dispatch only).

## 4. The screens (as the bot draws them; made-up figures)

```
📦 Supply Details — Kano office
14 designs · 154t · all containers

Most supplied first · page 1 of 2

[9043-A (49t)] [9031-C (16t)]
[9006 (13t)] [9031-A (13t)]
   … 12 chips
[Show in bales + thans] [Next ▶]
[📆 Pick dates]
[⬅ Warehouses] [❌ Close]
```

```
🧵 9043-A · Kano office
49t on 17 dates
07 Feb – 19 Dec 2026

Oldest first · page 1 of 2

[07 Feb · 2t] [11 Feb · 11t]
[19 Feb · 1t] [02 Mar · 2t]
   … 12 chips
[Show in bales + thans] [Next ▶]
[📆 Pick dates]
[⬅ Designs] [❌ Close]
```

```
🧵 9043-A · Kano office
📅 11 Feb 2026 · 🚢 Mar26

👤 Customer B
 1 - White · 4t (6101, 6104)
 2 - Off White · 5t (6102)
 3 - Gray · 2t (6103)

Total: 11t · 330 yds

[Show in bales + thans]
[⬅ Dates] [❌ Close]
```

After `Show in bales + thans` the same card reads ` 2 - Off White · 1B (6102)` and
`Total: 1B + 6t · 330 yds`, and the button reads `Show in thans`.

`📆 Pick dates` draws the Sales Report's month grid twice, `From which date? Tap a day.` and
`From 01 Nov 2026 — to which date? Tap a day.`, and then the screen it was opened from:

```
📦 Supply Details — Kano office
📆 01 Nov – 30 Nov 2026
2 designs · 13t · all containers

Most supplied first

[9043-A (11t)] [9031-C (2t)]
[Show in bales + thans]
[📆 Pick dates] [All dates]
[⬅ Warehouses] [❌ Close]
```

## 5. Rules of the view

- **The duration** (his "date picker"): start day, then end day, both counted; the same day twice is a
  one-day duration. It is on the designs and on a design's dates, holds for both, and for the next
  warehouse, until `All dates` or until the tile is opened again. Every chip, header and total counts
  that duration only. The calendar reaches back to the warehouse's first supply, never into the future.
  The start day rides the end grid's buttons, so a double tap on it does not end the duration there.
  A sale whose date cell nobody can read belongs to no duration: it is listed under All dates, and
  the header of a duration says how much it leaves out (`5t with no readable date, not counted here`).

- **Thans first, in every warehouse** (his "with suffix T", and the sketch's first chip is Lagos):
  one sold row = 1t. This departs from rule 6c's bales for a bale store and from this button's
  owner-locked unit of July; the sketch is the ruling, recorded in 6c.
- **Bales + thans:** counted per supply, one customer on one date: a bale is `1B` when every than
  of it went to that customer on that date from that warehouse, else its thans (rule 6c as amended
  31-Aug-2026: packaging wins, Kano included). `countQty(rows, { received: true })` per customer and
  date, then added up, so chips, headers and cards always agree. Store Sales and Customer Supplies
  still print a whole Kano bale in thans (the follow-up owed in rule 6c).
- **A whole bale of several colours** (usual in Kano) is one line in that view,
  `Multi-colour · 1B (6120)`: its colours are in the thans view. Printing `1t` under each colour
  over `Total: 1B` did not add up. Never `Mixed`, which means no shade on record (rule 1f).
- **The switch** is the button he drew, in his words, without an icon so that it fits half the
  width beside `Next ▶` (433 px of about 480 on his phone, measured on his screenshots). Alone it has
  a full row; with `◀ Back` and `Next ▶` both on screen it takes the row below. It is on all three
  screens, not on the warehouse list, and keeps its state inside the session.
- **Designs:** most supplied first, by thans (the order was left to the agent; he chose "most
  supplied first" for Design wise on 25-Jul, which counts bales), figure in brackets (his wording of
  09-Oct-2026). **Dates:** oldest first; a date cell that is not a date goes last, as typed, and
  stays out of the header's range. The chips carry the year (`07 Feb 26 · 2t`) once a design has
  supplies in two calendar years, i.e. from January 2027.
- **Two chips a row, 12 a page, at most 7 rows of chips;** a chip longer than 21 characters takes a
  row of its own and the others stay in pairs. From three pages on, `Last ⏭` beside `Next ▶`: oldest
  first puts the newest supply on the last page. Nothing is cut (PGN-1).
- **The card:** design and warehouse; date and container; one block a customer (largest first; with
  two or more, each name carries its own total); one line a shade with the catalogue's colour name
  (`Shade 3` when it has none, `Mixed` for no shade) and the bale numbers in brackets; the total with
  yards (his ruling of 25-Jul: yards only on the last level). Goods of two containers on one date
  are separate lines, each with its container, because colour lists and bale numbers differ between
  containers. A long date continues on further pages (20 lines a page), nothing cut; a customer whose
  lines run over is named again at the top, `(continued)`.
- **Containers:** no container step (his sketch has none, and Warehouse wise never had one); rule 6b
  is departed from and the header says `all containers`, the card names the container.
- **Rate:** not shown. His first message asked for it, the sketch does not show it. On his word: one
  line per customer and rate, admins only, read as §8 says, never from the stock cell.
- **Who:** as today: whoever may open 📦 Supply Details, for every warehouse. 🔐 Sales Access does
  not cover this tile (rule 18, his "leave this for now"); said to him, with the offer to apply the
  ticks here (`salesAccessService.scopeFor` + `filterRows`, no controller change; an employee with
  nothing ticked would then see no warehouse).
- A than returned drops off (it is no longer sold); an emptied list says so. A failed stock read is a
  message with a retry, never zeros.

## 6. Checked before the layout was shown

Drawn through the real controller with a stand-in that refuses what Telegram refuses, on a private
prototype. Three independent reviewers (the sketch and his words; the counting on awkward data; the
rules and the place); their findings are in §3 to §5.

## 7. Live fault found on the way (older than this; NOT fixed; asked again 29-Dec)

`Inventory.PricePerYard` holds one rate per bale number and store, and two things rewrite it
on goods that are already sold: a later sale of another than of the same bale
(`inventoryRepository.markItemsSold`, the `stamp` block; pinned by
`test/characterization/saleBundleOneWrite.test.js`, open ruling in QTA-1 §6), and an approved
💲 Update Price of the design (`updatePrice` has no status filter).

**An approved return is credited at that cell** (`returnCreditFor`; the typed line, the
↩️ Return goods tile and the approval card all read it). Reproduced offline on the live code:
two thans of 30 yd sold to one customer at 1,450 (43,500 a than); one of them comes back after

- another than of the bale was sold to somebody else at 1,600 → credited 48,000;
- or the design's price was updated to 1,800 → credited 54,000.

📒 Customer Supplies → 🔎 Full details prints the rewritten rate as well. How often it has
happened on the live sheet is not known (the sheet was not read).

Proposed fix, its own commit, before the view: a return is credited at the rate of the approved
sale it came from (the cell stays the fallback for older sales); a later sale or price update no
longer touches the rate of sold rows.

## 8. Where a charged rate is read from (for §7, and for the rate line if he wants it)

The approved request that sold the row: `actionJSON.enrichment.ratePerUnitByDesign`, on
every approved sale since INV-1a (14-Jul-2026), read with the executor's own rule
(`inventoryService.getPricePerYard`, to be exported). Rows are tied to their request with
`saleRestart.ownRowsByItem`; sales undone by an approved revert are left out
(`revertedSaleIds`); a bale number corrected since (EDB-2, EDB-3, EDB-4) is mapped through
`services/baleRenumber` first. NOT `Inventory.PricePerYard`: see §7.

## 9. The first layout (superseded by his sketch)

One button `🧵 By design` on the date screen of 🏬 Store Sales → designs → one chip per supply
(`02 Sep · 8804 2t · 1,450 · Bello F…`), newest first, → a card with the rate. In the history of
this file (commit `a1fc575e`).

## 10. Still open, the owner's word

- The rate on the card (left out: his sketch does not show it): one line per customer, admins only,
  read as §8 says, never from the stock cell.
- Whether the 🔐 Sales Access ticks should cover this button (rule 18 says not yet; they do not).

## 11. The build (29-Dec-2026)

`src/flows/supplyDetailsFlow.js`, rewritten: five steps (`pick_warehouse`, `pick_design`,
`design_dates`, `design_day`, `pick_dates`), read-only. No controller, sheet, column, Settings key,
action code or approval change; the `sd:warehouse` button and the `sdd:` route were there. Buttons say
where they lead (`sdd:to:<step>`, `sdd:u:<b|t>`, pages by number), so a double tap does nothing twice.
Each tap takes a turn: a slow stock read that comes back after a later tap, or after Close, draws
nothing. A read that fails is `⚠️ The supplies could not be read just now.` with `🔄 Try again`. A card
left from before a restart becomes the warehouse list (`That card had expired.`); ❌ Close and an empty
calendar cell on such a card touch nothing else that is open.
SDD-1's date, customer and detail screens and SDD-2's document buttons on them were deleted with their
tests; `services/saleDocReconcile` stays (Customer Supplies, Design wise, transfers).

Full gate on the code that went live: 6,304 tests, smoke 624, lint 0 errors. Tests: `test/characterization/supplyDetailsFlow.test.js` (the real controller, the real stock
repository over an in-memory sheet, a bot that refuses what Telegram refuses): his sketch word for
word, the switch, whole bales, colours, containers, names with Markdown marks, pages, two years, the
date picker and its limits, a failed read, overtaken reads, returned goods, old buttons, and random
stock against a count of its own in both views, with and without a duration.

Reviewed the same day by two independent readers (the taps and the calendar; the figures and the
words): no major point. One counted 10,700 screens and 3,700 date cards on its own from the raw rows,
in both views, with and without a duration: no figure differed. Closed with tests: what a duration
leaves out is said; ⬅ Back on the end grid stays in the month that was reached; the year is on the
chips when a duration runs over a year's end; one store spelled in two letter cases is one store;
❌ Close and empty cells of old cards. **Known, older than this and not changed here:** the colour name
of a shade on a design's SECOND catalogue page is not found (`approvalCards.shadeNamesFor` reads one
page; the sale and return cards share it); a card picked up again 15 to 30 minutes after it was left
can be deleted by the janitor while in use (`sessionJanitor.tick`). **To tell the owner:** an employee
who has Supply Details but no place ticked in 🔐 Sales Access has no list of ONE warehouse by date any
more (Store Sales and Customer Supplies are hidden from them); Design / Product wise → 📅 Date-wise
still gives them the dates of all warehouses, with the sale documents.

**Owner's live check:** 📊 Reporting → 📦 Supply Details → 🏭 Warehouse wise → Kano office (designs,
most supplied first) → a design (dates, oldest first) → a date (customer, shades, bale numbers) →
`Show in bales + thans` → ⬅ Dates → ⬅ Designs → `📆 Pick dates` → a start day, an end day (the header
shows the duration, the figures shrink to it) → `All dates` → Lagos.
