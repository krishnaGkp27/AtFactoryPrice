# SFS-2 — Supplies of one design from one store (🧵 By design inside 🏬 Store Sales)

**Status: PROPOSAL, 29-Dec-2026. Nothing is built. Do not build before the owner's answer.**

## 1. The ask (owner, 29-Dec-2026)

"Let me know how I can see the supply details for my particular warehouse. Selecting a
design shows up all the supply in chronological order. Once I select a date, it shows up
the person to whom I supplied, or the chips themselves will show the bail, the rate, and
the customer name, if it is possible. Let me know the layout before implementation. Also,
let me know if there is already such a thing existing under reporting."

## 2. What exists today (walked on the live code `610d9ab8`, made-up data)

| Screen (all under 📊 Reporting) | Shows | Missing |
|---|---|---|
| 📦 Supply Details → 🎨 Stock by shade → store → design → shade (6 taps; admins + Dispatch) | date, customer, quantity, bale numbers, oldest first | the rate; one shade at a time |
| 🏬 Store Sales → store → date (4 taps) | customers, designs, shades, bale numbers | a design step; the rate |
| 📦 Supply Details → Design / Product wise → Date-wise (8 taps) | date → customer → bale numbers, value | the store: all stores mixed, none named |
| 📦 Supply Details → Warehouse wise (6 taps) | store → date → customer → designs, bale numbers | a design step; the rate |
| 📒 Customer Supplies → customer → date → 🔎 Full details (5 taps) | bale and rate (admins) | starts from the customer; the rate shown can be wrong (§6) |

No chip in the bot carries a bale, a rate and a customer together today.

## 3. Proposed layout (drawn with the bot's own helpers, made-up figures)

Entry: ONE new button `🧵 By design` on the date screen of a store, under the date tiles
and their paging row. Nothing else on that screen moves. Path: 📊 Reporting → 🏬 Store
Sales → store → 🧵 By design → design = five taps (four for a person with one store).

```
🏬 Sales — Lagos · 🧵 By design

Tap a design to see its supplies.

[🧵 7001 (9B + 5t)]
[🧵 7003-A (2B)]
[🧵 7002 (1B)]
[⬅ Dates]
[❌ Close]
```

```
🏬 Lagos · 🧵 7001
🚢 Mar26 + Jul26

Total: 9B + 5t · 1,500 yds
10 supplies · 05 Jul – 12 Sep 2026

date · bale · rate · customer
page 1 of 2

[12 Sep · 1B + 2t · 1,450 · Dan_Fod…]
[10 Sep · 8804 1t · 1,600 · Chidi T…]
[10 Sep · 8809 · 1,500 · Customer A]
[02 Sep · 8804 2t · 1,450 · Bello F…]
[28 Aug · 8806 · 1,450 · Amina Sto…]
[28 Aug · 8807 · 1,500 · Amina Sto…]
[28 Aug · 8805 · 1,450 · Sunrise T…]
[19 Aug · 8803 · 1,500 · Amina Sto…]
[Next ▶]
[⬅ Designs]
[❌ Close]
```

```
🧾 Lagos · 19 Aug 2026
👤 Customer A · 🧵 7001

 • Shade 3 ×2B (8801 ·Mar26, 8802 ·Mar26)

Total: 2B · 300 yds
Rate: 1,450/yd

[⬅ Supplies]
[❌ Close]
```

## 4. Rules of the view

- **One chip = one supply:** what one customer took of this design from this store on one
  day at one rate. A second rate the same day is a second chip.
- **Bale:** one whole bale prints its number; thans of one bale print number + count
  (`8804 2t`); goods out of several bales print the quantity (`2B`, `1B + 2t`), the
  numbers are on the card. Quantities only through `createQtyLabeller` (a store that
  sells in thans reads `t`, as on the tile today).
- **Rate:** bare (`1,450`; two decimals when it is not whole). `no rate` when the sale has
  none on record, never `0`, never a guess. Admins only (`pricingService.canSeeSalePrice`);
  a person who may not see it gets the same chip without that part, and the requests are
  not read for them.
- **Customer:** last, cut with `…` to what is left of 34 characters (the repository's own
  figure for a full-width button; today's date tiles on this screen are 32). Full on the
  card. Not measured on the owner's phone: one constant, to be set after his first look.
- **Order:** designs most sold first; supplies newest first (RULING OWED: his word was
  "chronological"), customers A to Z inside a day, an unreadable date last as typed.
- **Paging:** `utils/listPager`, eight a page, `◀ Back` / `Next ▶`, `page 1 of 2`; nothing cut.
- **Containers:** no container step; the second line names them, and on the card a bale
  number carries its container when the design came in more than one.
- **Who:** exactly the people and places of 🏬 Store Sales (rule 18), re-checked on every tap.
- **No amount** on any of these screens (the owner took the value off this tile).
- A failed stock read is a message with a retry, never an empty list; a failed read of the
  requests draws the list without rates and says so.

## 5. Where the rate comes from

The approved request that sold the row: `actionJSON.enrichment.ratePerUnitByDesign`, on
every approved sale since INV-1a (14-Jul-2026), read with the executor's own rule
(`inventoryService.getPricePerYard`, to be exported). Rows are tied to their request with
`saleRestart.ownRowsByItem`; sales undone by an approved revert are left out
(`revertedSaleIds`); a bale number corrected since (EDB-2, EDB-3, EDB-4) is mapped through
`services/baleRenumber` first, or the sale would read `no rate`. One read of the decided
requests, kept 30 seconds (as RATE-1). NOT `Inventory.PricePerYard`: see §6.

## 6. Live fault found on the way (older than this; NOT fixed; owner's word asked)

`Inventory.PricePerYard` holds one rate per bale number and store, and two things rewrite it
on goods that are already sold: a later sale of another than of the same bale
(`inventoryRepository.markItemsSold`, the `stamp` block; pinned by
`test/characterization/saleBundleOneWrite.test.js`, open ruling in QTA-1 §6), and an approved
💲 Update Price of the design (`updatePrice` has no status filter).

**An approved return is credited at that cell** (`returnCreditFor`; the typed line, the
↩️ Return goods tile and the approval card all read it). Reproduced offline on the live code:
two thans of 30 yd sold to one customer at 1,450 (43,500 a than); he returns ONE of them after

- another than of the bale was sold to somebody else at 1,600 → credited 48,000;
- or the design's price was updated to 1,800 → credited 54,000.

📒 Customer Supplies → 🔎 Full details prints the rewritten rate as well. How often it has
happened on the live sheet is not known (the sheet was not read).

Proposed fix, its own commit, before or beside the view: a return is credited at the rate of
the approved sale it came from (the cell stays the fallback for older sales); a later sale or
price update no longer touches the rate of sold rows.

## 7. Rules touched, and files

- SFS-1 is a locked layout ("No more functionalities, no more unnecessary items"): one button
  is added to it. Needs his word; his go on this layout is that word.
- Rule 15b (no new list of customer money without a fresh ruling): his request for the rate,
  recorded in BUSINESS_RULES in the same change. Rule 6b (container first): departed from, said
  to him. Rule 18: gains one sentence (the same ticks; no rate for a ticked person).
- Changed: `src/flows/storeSalesFlow.js` (one row, three screens, `sfs:bd` · `sfs:g:<i>` ·
  `sfs:gp:<n>` · `sfs:s:<i>` · `sfs:sp:<n>`), a new read-only `src/services/saleRates.js`,
  one export in `inventoryService.js`, the S-CUR list in `scripts/smoke.js`, tests on the strict
  bot. NOT changed: the main controller (`sfs:` is already routed), `risk/evaluate.js`,
  `approvalEvents.js`, any sheet, column, Settings key or action code.
- Considered and not recommended: a tile of its own (four taps instead of five, but a twelfth
  Reporting tile and about seven controller lines); a button inside Supply Details → Warehouse
  wise (six taps).

## 8. Asked of the owner, 29-Dec-2026

1. Newest supply on top, or oldest on top? (recommended: newest)
2. Fix the return credit of §6? (recommended: yes, first)
3. His go to build the view.
