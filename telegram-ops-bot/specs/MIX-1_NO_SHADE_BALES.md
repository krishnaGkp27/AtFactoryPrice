# MIX-1 — a bale with no shade works on every door, and reads "Mixed"

Built and deployed 04-Dec-2026 (the owner's word: "Go with your recommendations and deploy").

Owner, 04-Dec-2026, after the container of invoice SA/2026/594 (730 bales,
695 of them with an empty shade cell): "the packaging of some of the bales
has all or some colours/shade mixed together in a bale … I don't need to
update the colour/shade or find out the bale with the colour or shade. But I
need to upload the image of that catalogue, which exists inside that design
… The same goes for the operation in transfer by tap when there is no
explicit shade mentioned." On the five improvements proposed the same day:
"Go with the recommendation of others."

Locked as BUSINESS_RULES §1f.

## 1. What was wrong

The stock sheet holds an empty shade cell for such a bale. The code spelled
that empty cell five ways, each door with its own stand-in: `DEFAULT` (the
supply cart, the transfer tile), `(NO-SHADE)` (Sell Bundles), `-`, `—`, and
the cell itself. A door that compared its stand-in with the cell found
nothing. Each of these was proved offline before the change:

| Door | What happened |
|---|---|
| 🚚 Transfer Stock tile | the design opened on a shade chip `DEFAULT`, and the quantity screen then said `… is no longer available` |
| a transfer raised from the supply-request cart | the order was written and everyone was told; the dispatcher's picker then showed `(0 in stock)` |
| 🧵 Sell Bundles → Remove all | removed nothing for the no-shade group |
| Stock Value, the staff My Collection | lost the no-shade group's price (they handed their own dash to the price lookup) |
| many screens | printed `DEFAULT`, `(NO-SHADE)`, `—`, the bare word `Shade ` or a dangling separator |

## 2. The rule

**An empty shade means two different things, and only one of them is Mixed.**

| Where the empty shade is | It means | Screens say |
|---|---|---|
| on a stock ROW, or a group / line built from rows (a picker group, a transfer line, a sale item) | the bale has no shade: mixed colours | `Mixed` |
| on a REQUEST line a person wrote without naming a shade (a linked customer's design-level request, an order, a sample) | no shade was named | nothing (as before) |

One helper knows the stand-ins: `src/utils/shadeWords.js`.

| Function | Used for | Behaviour |
|---|---|---|
| `isNoShade(v)` | a shade read from a stock row, or a key a door minted from rows | true for `''`, `DEFAULT`, `(NO-SHADE)` (trimmed, any letter case) |
| `sameShade(a, b)` | every lookup that compares a wanted shade with a row's shade | equal trimmed and lower-cased, or both no-shade |
| `shadeWord(v)` | printing a row-derived shade | `Mixed`, or the value untouched |
| `shadeLabel(v)` | lines that read `Shade 3` | `Mixed` (never `Shade Mixed`), or `Shade <value>` |
| `keyWord(v)` | text that is a stored request reference (a cart line's `shadeRef`) | the non-empty stand-ins read `Mixed`; `''` stays `''` |

Hard rules, each pinned by tests:

- `Mixed` is a word on a screen. It is never stored in a sheet, a request, a
  session key or a callback, and never handed to a lookup.
- Keys, callbacks and stored values keep what they were (the supply cart
  keeps `DEFAULT`, Sell Bundles keeps `(NO-SHADE)`). The one change: the
  transfer tile mints `''` and a transfer request stores `''` for a no-shade
  line, whichever door built it.
- A real shade prints byte for byte as before. Two existing pins of a BLANK
  shade moved (`• Shade  ×5` and `• Shade — ×1t` now read `• Mixed ×…`); no
  other existing test changed.
- No customer paper changes: the invoice (PDF and web copy), the supply
  statement, the web ledger, the customer API, the linked customer's
  My Collection and the seven supply notices print what they printed.
- `Mixed` is never printed under a sale-card item whose design is unknown.

## 3. Now

**Transfers.** Every shade comparison in `transferService` goes through
`sameShade` (`availableBales`, the rows of a bale, the dispatcher's
candidates). A no-shade line is stored as `''`. An older open transfer whose
line still says `DEFAULT` dispatches and is received as any other, and its
receipt no longer writes the stand-in into Transactions. `transferGhosts.
linesKey` reads `''`, `DEFAULT` and `(NO-SHADE)` as one load, so the Send
guard sees a tile order and a typed order of the same bales as the same
load.

**The transfer tile.** A design whose only group is no-shade has nothing to
choose (BUSINESS_RULES §2: one option is navigation), so the shade step is
passed: design → `🚚 90253-A · Mixed` / `12 bale(s) available in Lagos.` /
`How many bales to transfer?`. ⬅ Back from the quantity returns to the
designs. A design that has both real shades and a no-shade group shows a
`Mixed (12 bls)` chip beside the others.

**Sell Bundles.** `Remove all` compares with the cart's own key, so it
removes the no-shade group. The design chip counts the no-shade group, and
the cart, the confirm card and the review card say `Mixed`. The cart groups
by shade, so the no-shade bales of several designs are ONE group; it then
says so: `🎨 Mixed · 3 designs — 210 yd · 7 than · 3 bale(s)`, each bale of
the opened group names its design (`· Bale 2001 · 90253-A — #1, #2 = 60 yd`)
and the button reads `🗑 Remove all Mixed (3 designs)`. With one design the
group reads as before.

**Prices.** Stock Value, the staff My Collection and the typed stock
summary read the price of the no-shade rows (an empty shade means ANY shade
to the price lookup, so the group is handed its own rows only).

**The word typed back.** `Mixed` is a word on a screen, so a person may type
it. `Stock 90253-A mixed` answers with the design's stock (the word is never
handed to the lookup as a shade: it would find nothing). `Price 9006 mixed
1500` is not queued: it would be approved and change no row, and dropping
the word would re-price the whole design, which is not what was typed. The
person gets the line that works, `Price 9006 1500`.

**Screens that now say Mixed** for a no-shade group: the transfer cards and
pickers (order, dispatch, receipt, bale breakdown), the supply request's
shade chips and every supply card drawn from the cart (the 🛂 inbox card, the
Dispatch card, the admins' message, the assignment card), Sell Bundles, Snap
Sale, the typed-sell review card, the typed-return cards, Stock by shade,
the audit's deep inspect, Store Sales, Customer Supplies, Supply Details,
the staff My Collection, the typed reports, Pending Supply, the Sales
Browser, the cart's `Removed …` line.

## 4. Code

| File | Change |
|---|---|
| `src/utils/shadeWords.js` (new) | the helper above |
| `src/utils/shadeButtons.js`, `src/utils/cartFormat.js` | the two shared builders print the word (chips; every supply card) |
| `src/services/transferService.js`, `src/services/transferGhosts.js`, `src/flows/transferFlow.js` | comparisons, the stored `''`, the passed shade step, the cards |
| `src/flows/bundleSaleFlow.js`, `src/flows/snapSaleFlow.js` | Remove all; the words; a Mixed cart group that holds several designs says so |
| `src/utils/typedRouter.js` | the typed word `Mixed` never reaches a lookup (`Stock …`, `Price …`) |
| `src/services/approvalCards.js` | the typed-return card's no-shade group |
| `src/services/stockValueReport.js`, `src/services/fieldCatalog.js`, `src/services/queryEngine.js` | the three price lookups; the words |
| `src/flows/stockByShadeFlow.js`, `warehouseAuditFlow.js`, `storeSalesFlow.js`, `soldBalesFlow.js`, `supplyDetailsDesignFlow.js`, `salesWorkflowView.js`, `salesBrowserFlow.js`, `src/services/supplyDetailsReport.js`, `src/ai/analytics.js` | the words |
| `src/controllers/telegramController.js` | one line: the cart's `Removed …` toast |

No sheet, column, Settings key or action code.

## 5. Not done, and what needs the owner's word

- **Screens the main controller draws** still print a dash or nothing for an
  empty shade: Check Stock (`• - · 4B`), the bale card (`Shade:` with nothing
  after it), Inventory Details, Stock Value (`Shade -`), Supply Details
  customer-wise, the customer history, the purchase pattern, the sample chip.
  The go named one controller line; these are a few lines each, on his word.
- **Entry doors** print their own token: Receive Goods confirms
  `✓ Shade: __none__`.
- **Update Price by shade** has no chip for the no-shade group (the
  design-level price reaches it).
- **A transfer line moves only the rows that match the line's shade**, so a
  bale whose thans carry different shades is split by a shade-level order
  (older than this change).
- A linked customer's design-level request still prints an empty bullet
  (`  •  · 5B`): it is a request line, not a stock row, so it is not Mixed.
- **The Sell Bundles cart groups by shade across designs** (older than this
  change: shade 3 of two designs is one group too). With mixed bales a cart
  of several designs is one `Mixed` group that names its designs. A cart
  grouped by design first would read better: a redesign of that card, on
  his word.
- **A shade cell that literally says `DEFAULT` or `(NO-SHADE)`** (any letter
  case) is read as empty, on purpose (BUSINESS_RULES §1f). No door writes
  those words into the sheet; a colour that staff named "Default" by hand
  would read `Mixed`.

## 5b. Known effects on older transfer rows

- **Ghost census (TRF-20).** `''`, `DEFAULT` and `(NO-SHADE)` are one load
  now. An older open order raised from the supply cart (its line says
  `DEFAULT`; it could not be dispatched before this change) and a typed
  order for the same design and quantity therefore share a load key. If the
  typed one has gone further, `scripts/list-ghost-transfers.js` lists the
  older one as its ghost. That is the census working as designed, but read
  the dry-run list before `decline-ghost-transfers.js --commit`: ruling D8
  (do different pinned bale numbers make two orders different loads?) is
  still open.
- **The Postgres shadow.** Two such open rows now hash to the same
  `lines_hash`, and the index `transfers_one_open_per_load` refuses the
  second mirror write until one of them closes. The sheet row is the
  record and is not affected; `scripts/transfers-parity.js` will name the
  row until then.

## 6. Live check (owner)

1. 🚚 Transfer Stock → a store that holds the December container → a design
   with no shade: the quantity screen opens at once and reads
   `· Mixed`; ⬅ Back returns to the designs; send 2 bales to Kano and check
   the dispatcher's picker lists the bales.
2. 📦 Supply Request → the same design → add to cart: the cart reads
   `• Mixed · 2B`; turn the cart into a transfer and check the dispatcher's
   picker is not empty.
3. 🧵 Sell Bundles → add two no-shade bales of one design → `Remove all`:
   both go.
4. A design that has real shades: every screen reads exactly as before.

## 7. Review, 04-Dec-2026

Four independent reviewers walked the transfer doors, the sale doors, the
reports and every door the change did not touch. No fault in what the
change set out to do: an empty cell, `DEFAULT` and `(NO-SHADE)` find the
same bales everywhere a transfer looks, the sale executor is untouched,
every real-shade screen is byte for byte as before, `Mixed` is stored
nowhere, and no customer paper imports a changed helper. Closed the same
day:

1. A Sell Bundles cart with no-shade bales of several designs was one
   undivided `Mixed` group whose Remove-all emptied every design without
   saying so. The group now names its reach (section 3).
2. Typed `Stock <design> Mixed` answered "No available stock": the word the
   screens print was handed to the lookup as a shade. Section 3.
3. The typed stock summary gave the Mixed group another shade's price.
   Section 3.

Recorded, not changed: the two effects on older transfer rows (section 5b)
and the reading of a cell that says `DEFAULT` (section 5).

