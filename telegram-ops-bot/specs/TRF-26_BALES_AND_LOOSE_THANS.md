# TRF-26 — a transfer carries complete bales and loose thans

**Status:** signed off by the owner on 19-Dec-2026, built the same day, joined with the live code and checked again on 20-Dec-2026; deployed 20-Dec-2026, alone (the waiting catalogue work is not part of it). The owner's live check is its first run on a phone.

A transfer between two stores counted and moved whole bale numbers only. An opened bale (a bale
some of whose thans were sold or moved) counted as one "bale"; the warehouse person saw a bare
number, could not see that it was opened, and ticking it sent every than it still held. This
build lets an order, the warehouse person's load, every card and the receipt speak of
**complete bales** (`B`) and **loose thans** (`t`) — `4B + 19t`.

---

## 1. The owner's words

16-Dec-2026, with two screenshots (the Supply Request shade picker showing `2B + 6t` per shade, and
a sent transfer card that read `Shade 3 ×3`):

> I have encountered a case where the available bales, which are closed, and the bales, which are
> open and have certain thans, need to be repacked together and go for the transfer to Lagos. The
> problem is that image number 2 shows only the bale, the shade, which is there for the transfer.
> I want you to make sure that he selects thans and Bales as per availability. It needs to be
> selected by the warehouse boy before he supplies. […] I can see that he can only select the
> bails, not the thans inside the Bales whichever is opened. Can you make sure that it is visible,
> as I see in image 1, if I select all from it? Confirm before implementation

On the first proposal (four questions):

> 1. No, the repacked thans are not in their original bail number when it got transferred from
> Kano, but the overall count of total thans for this transfer remains the same. Keeping that as
> a source of truth, restructure the display, and make sure the steps you have proposed are
> minimised for my warehouse boy.
> 2. Now, as a rule, if there is any order which we already have closed bail, then he must supply
> the complete bale first, followed by the open thans. Since, in all the warehouse transfers, we
> don't easily allow opening the bale and repackaging, this case of opening the bail and
> transferring will not exist.
> 3. Since I encountered this activity as a physical business case, go ahead and change the rule.
> 4. Go ahead.
> Once upon the implementation, give the PDF of how it will be used in an infographic, in a short
> way, for him to test. Make these changes in this approval queue screen also, for me to
> understand, by creating an additional switch, an additional button, or a toggle switch, as per
> convenience (review from me before implementation).

On the second layout:

> If there is both open and closed bales available to transfer from the warehouse than give him
> the option to select the loose than or complete bales or both. Give me more flexibility.

On the third layout (19-Dec-2026, the sign-off):

> This type of transfer back to lagos can be in warehouse tagged to certain customer who has
> confirmed to take supply (Customer tagging in reverse supply is not necessary but warehouse
> tagging is necessary). […] Go with all your recommendation above

Read as: the layout of the third proposal stands; **option A** (the order is a guide); the
one-tap chip for all loose thans; the destination store's selling screens are a second step. The
note on tagging is read as "a transfer always names the store it goes to; naming the customer is
optional", which is how TRF-25 already works (`🏬 Store stock, no customer`), so nothing changes
there. That reading was put back to the owner on 19-Dec-2026.

---

## 2. Decisions

| # | Decision |
|---|---|
| D1 | **Two units.** A *complete bale* (`B`) at a store is a bale every than of which (every status, the whole sheet) is `available` in that one store. A *loose than* (`t`) is an available than at the store whose bale is not complete there. Judged on the whole bale (design + number + container), never on one shade of it. |
| D2 | **A complete bale is never opened by a transfer.** It is loaded whole or not at all; its thans are never offered one by one. (Owner, point 2.) |
| D3 | **An order asks for complete bales, loose thans, or both** — any figure up to what the store holds of each. Nothing forces "bales first". (Owner: "give him the option to select the loose than or complete bales or both".) |
| D4 | **The order is a guide (option A).** The warehouse person loads any mix of complete bales and loose thans of the ordered design and shade, up to everything the store holds of it. He cannot add another design or shade. Every difference from the order — less, more, another mix — is said in words on his review screen, on the admins' approval card and on the record. A warehouse person's load still waits for an admin before stock moves (TRF-18, unchanged). |
| D5 | **Loose thans are picked three ways:** all loose thans of the line in one tap; all the thans of one opened bale in one tap; single thans inside an opened bale. Nothing is ticked before he taps and every tick can be undone. |
| D6 | **Loose thans are repacked and counted.** From the load onward no transfer card shows a bale number for a loose than, except the admin's "bale numbers" view, and (last check) the approval answer and the warehouse person's own message about a than that was NOT recorded (`🚫 not recorded: 8810 · 2t …`, so it comes off the truck). A typed order's pins (`📌 8815 (3t)`) are printed on the ORDER's cards until the load is logged (rule 4). In the record each than keeps its own row and the number it was received under: history, statements and the movement ledger depend on it. |
| D7 | **The total of thans is the check figure.** Once a load is logged, the FULL cards of a load that carries loose thans or went beyond its order (the review, the seals, the admins' approval and receipt cards, the receiver's card, the detail card) print `Total thans: 39 (20 in 4 bales + 19 loose)` (last check: not the one-line notices, list rows or My Tasks). |
| D8 | **The receiver** ticks complete bales by number and each line's loose thans as ONE unit with its count. A line whose count is short stays unticked and on the road. |
| D9 | **The admin's view switch.** One button on the admin's cards of a logged load cycles three views of the same load: bales + thans (default) → in thans → bale numbers. Admins only; it changes nothing. |
| D10 | **Colour names.** On a transfer that carries loose thans a line prints the catalogue colour when the design has one (`3 - Gray`), else `Shade 3`. An ordinary transfer keeps `Shade 3` (section 6). The name is stored on the line when the order is raised, either way. |
| D11 | **Fewest taps.** In the warehouse person's picker a line that matches the order opens the next line by itself. |
| D12 | **Two orders that differ only in loose thans are two loads.** The load key gains the than figure for lines that carry loose thans; every existing key stays as it is. |
| D13 | **A valve.** Settings `TRANSFER_LOOSE_THANS` (default 1). `0` = the doors and the warehouse person's picker count and move whole bale numbers exactly as before this build. A transfer that already carries loose thans is always drawn and dispatched the new way. |
| D14 | **Not in this build:** the destination store's stock and selling screens (section 7). |

---

## 3. The screens (the contract)

Names, numbers and figures below are made up.

### 3.1 Raising the order — 🚚 Transfer Stock

Design and shade chips read the store's holding, as the Supply Request does:
`9031-C · Cashmere (3B + 19t)` · `3 - Gray (2B + 6t)`.

The quantity screen of a shade that holds both:

```
🚚 9031-C · 3 - Gray
Kano office holds 2B + 6t
Chosen: 1B + 3t

[✅ Everything · 2B + 6t]
[0B] [1B ✓] [2B]
[0t] [1t] [2t] [3t ✓] [4t] [5t] [All 6t]
[➕ Add to transfer]
```

A shade that holds only one kind shows only that row. `Everything` adds the line in one tap.

From the Supply Request cart (`🚚 Transfer`, admins): a line whose quantity is everything the
store holds becomes all its complete bales and all its loose thans; a smaller quantity that the
complete bales cover becomes complete bales only; any other quantity is asked on the quantity
screen above before the wizard goes on. The bot never guesses.

Two more rules of that door (the cart fix, 19-Dec-2026, section 8): cart lines that are ONE shade
to a transfer (`3` and `3 `, `Black` and `BLACK`, the spellings of "no shade") are added up into
one line before they are read; and when the Supply Request was filtered to one container, a line
is read only when that container and the whole store read it the same. Otherwise it is asked.

**The cart says what it is as a transfer** (the cart fix, 19-Dec-2026). The cart counts PACKAGES
(bale numbers, an opened bale as one): that is the count of the customer's supply request the
same cart raises with ➡️ Checkout, and it stays. For an admin the Transfer button therefore names
the transfer's own count whenever that is not simply the cart's count in complete bales:

```
🛒 Supply Cart · 🏭 Kano office
…
Σ 10B
[➕ Add More] [🗑️ Remove]
[🚚 Transfer as 4B + 19t]
[➡️ Checkout] [❌ Cancel]
```

`🚚 Transfer as 1B + 4t + 3 packages to choose` when some lines will be asked on the quantity
screen, `🚚 Transfer · 3 packages to choose` when all of them will, `… · 1 line left out` when
the store no longer holds a line of the cart, and the plain `🚚 Transfer` when the transfer
carries exactly the cart's complete bales. After the tap the cart card reads:

```
🚚 Transfer Cart · 🏭 Kano office · 4B + 19t

🧵 9031-C
 • 3 - Gray · 2B + 6t
 • 6 - Black · 1B + 4t
 • 1 - White · 3t
 • 2 - Off White · 3t
 • 5 - Navy · 3t

🧵 9043-B
 • Shade 9 · 1B
```

A line that will be asked reads ` • 3 - Gray · 3 packages, bales and thans chosen next`; a line
the store no longer holds ` • … · not in Kano office any more, left out`. The cart's own lines,
its Σ, the quantity card and everything on the customer's path (➡️ Checkout, the supply request
and its cards) are byte for byte what they were.

When the cart was filtered to a container, the quantity screen of an asked line says what that
container holds (read at every draw), because its chips offer the whole store. The first sentence
names what the screen offers: `choose bales and thans`, or `choose how many bales` / `choose how
many thans` when the store holds one kind only.

```
The cart asked for 3 packages: choose bales and thans.
🚢 The cart was filtered to Jul26, which holds 2B + 3t of this shade. A transfer takes from the whole store.

🚚 77004 · 3
Kano office holds 5B + 3t
Chosen: 0B + 0t
[✅ Everything · 5B + 3t]
[0B] [1B] [2B] [3B] [4B] [5B]
[0t] [1t] [2t] [All 3t]
[❌ Cancel]
```

The typed line (`Transfer 832, 1186 to kano`): a typed number that is a complete bale is one
bale, as today; a typed number that is an opened bale loads its available thans as loose thans,
and the preload card says so.

### 3.2 The order card

```
✅ Transfer 16Dec·01 sent
Kano office → Lagos · 4B + 19t
👤 For customer Customer A
📅 Needed by 16-Dec-2026 · today
🧵 9031-C
 • 3 - Gray · 2B + 6t
 • 6 - Black · 1B + 4t
 • 1 - White · 3t
 • 2 - Off White · 3t
 • 5 - Navy · 3t
🧵 9043-B
 • Shade 9 · 1B
⏳ Waiting for Dispatcher D to dispatch.
```

A transfer that carries no loose thans keeps today's wording (`· 9 bale(s)`, ` • Shade 3 ×3`).

### 3.3 The warehouse person

```
🚚 16Dec·01 — line 1 of 6
9031-C · 3 - Gray
Ordered 2B + 6t · in store 2B + 6t
Loaded: 0B + 0t
📦 complete bale · 🧵 loose thans

[⬜ 📦 8801] [⬜ 📦 8802]
[⬜ 🧵 All 6 loose thans]
[⬜ 🧵 8803 · 4 thans] [➡️]
[⬜ 🧵 8810 · 2 thans] [➡️]
[➡ Next]
[↩ Not now] [❌ Decline]
```

- A tap on a complete bale loads it; a tap on `All 6 loose thans` loads every loose than of the
  line; a tap on an opened bale loads all its thans; `➡️` opens that bale:

```
🧵 Bale 8803 · 4 thans left
Loaded: 2 of 4

[☑️ #4 · 30y] [☑️ #5 · 30y]
[⬜ #6 · 28y] [⬜ #7 · 30y]
[📦 Take all 4] [🧹 Clear]
[⬅ Back]
```

- `Loaded:` always says the result (`2B`, `6t`, `1B + 4t`).
- When the load of a line equals the order, the next line opens by itself; otherwise `➡ Next`.
- The review before dispatch:

```
🚚 16Dec·01 — dispatch 4B + 21t?
 • 9031-C / 3 - Gray: 2B (8801, 8802) + 8t  ⚠️ ordered 2B + 6t
 • 9031-C / 6 - Black: 1B (8805) + 4t
 …
Total thans: 41 (20 in 4 bales + 21 loose)
Kano office → Lagos · 16-Dec-2026
```

The load photo and everything after it are as today.

### 3.4 The admin's approval card and the view switch

```
🛂 Transfer 16Dec·01 — awaiting your approval
📅 Left the store: 16-Dec-2026
🙋 Logged by Dispatcher D
Kano office → Lagos · 4B + 19t
Total thans: 39 (20 in 4 bales + 19 loose)
🧵 9031-C
 • 3 - Gray · 2B + 6t
 • 6 - Black · 1B + 4t
 …
[✅ Approve dispatch] [↩️ Send back]
[🔁 Show in thans]
[📄 Dispatch doc] [🧮 Reconcile dispatch doc]
```

A line that differs from the order adds `⚠️ ordered 2B + 6t` under it.

The button names the NEXT view:

| View | A line reads | The button then says |
|---|---|---|
| Bales + thans (default) | ` • 3 - Gray · 2B + 6t` | `🔁 Show in thans` |
| In thans | ` • 3 - Gray · 16 thans (10 in 2 bales + 6 loose)` | `🔁 Show bale numbers` |
| Bale numbers | ` • 3 - Gray · 2B + 6t` / `    Bales: 8801, 8802` / `    Loose from: 8803 (4), 8810 (2)` | `🔁 Show bales + thans` |

It sits on the dispatch approval card, the receipt confirmation card, and the transfer's own card
when an admin opens it from 🛂 Approvals or 📋 Transfers — once a load is logged in B + t (it
carries loose thans or went beyond its order). An ordinary load's cards have no switch (section 6). `🧮 Reconcile`
checks the complete bales' numbers against the document and says how many loose thans it does not
cover.

### 3.5 The receiver

```
📦 Transfer 16Dec·01 incoming
Kano office → Lagos · 4B + 19t
Total thans: 39 (20 in 4 bales + 19 loose)
🧵 9031-C
 • 3 - Gray · 2B (8801, 8802) + 6t
 • 6 - Black · 1B (8805) + 4t
 • 1 - White · 3t
 …
[✅ Received] [⚠️ Reject]
[📦 Only some arrived — tick them]
```

The tick list of a part delivery holds one chip per complete bale (`⬜ 8801`) and one per line's
loose thans (`⬜ 🧵 Gray · 6 loose`). Lists, My Tasks, My Requests, reminders and notices print
`4B + 19t` where they print `9 bale(s)` / `10B` today, and `2/4B + 6/19t` for a part delivery.

---

## 4. Rules changed (docs/BUSINESS_RULES.md, same change)

- **§8** gains the TRF-26 bullet (D1–D8); TRF-21's "Transfers move whole bales" and TRF-25's
  decision 3(c) "Bales only … No loose thans" are superseded by it.
- **§2** gains the clarification that a tap which takes a whole, named set — `📦 Take whole bale`,
  `✅ Tick all` on a return, `All N loose thans`, an opened bale's thans — is the operator's own
  tick of each unit in it: nothing is ticked before he taps, and he can untick.
- **§4** is extended from bale numbers to the mix: the load may differ from the order, and the
  card must say so in words.
- **§6c** gains the one exception to "never print both units for the same goods": the
  `Total thans:` line of a transfer, which always says how the total is made up.
- **§1** notes that a loose than keeps its bale number and than number in the record; the repack
  carries no number of its own and is counted at receipt.
- The rulings log gains the rows of 19-Dec-2026.

---

## 5. Technical design

Written by a design pass on 19-Dec-2026 and attacked by two independent reviewers before any code
(stock safety; regressions and the contract): 30 findings, 4 of them major, all adopted — section 5k.
Section 3 is the owner's contract; where this section and section 3 differ, section 3 wins.

### 5a. Data model

Everything rides the transfer's own ApprovalQueue row (`actionJSON`). No column, sheet or action code is added. The new pure module (5b) is the only code that reads the new fields. A row with none of them (a *legacy row*) is read exactly as today.

**The bale key used everywhere in this build** (`transferUnits.bKey`): `UPPER(design) | stockImportService.baleKey(number) | UPPER(container)`. `0746` and `746` are one bale (as at `expect`, `frozenProblem` and Edit Bale). The roster, completeness, pick resolution, `wholeGroups` and `typedBaleMap` all use it; `baleIdentity.baleKey` (literal number) is never used by TRF-26 code.

**The mark.** `aj.unitMode = 'bt'` is written by `createTransferRequest` when the wizard that raised the order had B + t on (5g).

**An order line.** New keys are written only when set:

| key | meaning |
|---|---|
| `design`, `shade`, `qty` | unchanged. `qty` = **complete bales** ordered; may be 0 on a `bt` line |
| `bales` | unchanged: typed complete-bale pins, capped to `qty` |
| `thans` | loose thans ordered (integer ≥ 1; left out when 0) |
| `looseFrom` | typed opened-bale pins `[{packageNo:'8815', thans:3}]` (guidance only) |
| `shadeName` | catalogue colour name taken when the order is raised (D10) |

**After dispatch** (top level, and the same set inside `pendingDispatch` while an admin reviews):

| field | meaning | legacy row |
|---|---|---|
| `bales` | **complete bale numbers only**, flat | as today |
| `baleUids` | uid of **every** row moved, complete and loose; its length = total thans | as today |
| `openedBales` | distinct numbers of **every** bale with a row riding as a loose than (incl. a bale whose flip-back failed, 5c). Named for the holds and C14; never counted | absent |
| `units` | receipt units: complete numbers, then `t#<i>` per dispatched line with loose thans > 0 | absent (`bales` is the unit list) |
| `dispatched[i]` | `{design, shade, shadeName?, requested, sent, bales}` as today (`requested`/`sent` = complete bales), plus `baleAt` (review of step 1: one `[start, count]` into the top-level `baleUids` per entry of `bales` — where that complete bale's rows sit; no id is stored twice), `baleThans`, `reqThans`, `thans`, `thanUids`, `looseFrom:[{packageNo, thans}]`, `mixedBales` | as today |
| `short` | as today, extended: some line has `sent < requested` **or** `thans < reqThans` (read by the shortfall readers only) | as today |
| `differs` | some line's load ≠ its order (more, less or another mix) — what every card prints in words | absent |
| `pendingDispatch` | as today, plus `mode:'bt'`, v2 `picks` (loose `u` rewritten to the real minted uid before parking), `openedBales`, `dropped:[{n, th?, why}]` | as today |
| `receivedBales`, `receiptReports[].bales`, `receipts[].bales` | hold **units** (numbers and `t#i`) | numbers |
| `receivedUids` | uids of every unit received, loose ones included (C3 keeps working) | as today |

**The v2 pick shape**, told apart by `!Array.isArray(p) && p.v === 2`:
`{v:2, lines:[{b:[{n:'8801', c:'Dec26'}], t:[{u:'BAL-…', r:412, n:'8803', th:'4', c:'Dec26'}]}]}`. `r`/`u` are what the picker saw (`u` may be `BAL-LEGACY-*` in the session). Callback data never carries them.

**The loose-than token** `t#<i>` (`i` = index into `dispatched`). `#` is never part of a printed number; `transferUnits.isLooseToken` strips tokens before every number comparison, every `transition` number list (every path, 5c) and every hold. A complete-bale number matching `/^t#\d+$/i` is refused at dispatch.

**Example row** (in transit, Kano office → Lagos):

```json
{"action":"transfer_stock","from":"Kano office","to":"Lagos","unitMode":"bt","stage":"in_transit",
 "lines":[{"design":"9031-C","shade":"3","shadeName":"Gray","qty":2,"thans":6},
          {"design":"9031-C","shade":"1","shadeName":"White","qty":0,"thans":3,"looseFrom":[{"packageNo":"8815","thans":3}]},
          {"design":"9043-B","shade":"9","qty":1,"bales":["8830"]}],
 "bales":["8801","8802","8830"],"openedBales":["8803","8810","8815"],
 "baleUids":["…26 uids…"],"units":["8801","8802","8830","t#0","t#1"],
 "dispatched":[
  {"design":"9031-C","shade":"3","shadeName":"Gray","requested":2,"sent":2,"bales":["8801","8802"],"baleThans":10,
   "reqThans":6,"thans":8,"thanUids":["…8…"],"looseFrom":[{"packageNo":"8803","thans":4},{"packageNo":"8810","thans":4}]},
  {"design":"9031-C","shade":"1","shadeName":"White","requested":0,"sent":0,"bales":[],"baleThans":0,
   "reqThans":3,"thans":3,"thanUids":["…3…"],"looseFrom":[{"packageNo":"8815","thans":3}]},
  {"design":"9043-B","shade":"9","requested":1,"sent":1,"bales":["8830"],"baleThans":5,"reqThans":0,"thans":0,"thanUids":[],"looseFrom":[]}],
 "short":false,"differs":true,"dispatchedOn":"2026-12-19",
 "receivedBales":["8801","t#1"],"receivedUids":["…"],"receipts":[{"bales":["8801","t#1"],"rows":8}]}
```

### 5b. New pure module `src/services/transferUnits.js`

No I/O, writes nothing (not a stock writer). Depends on `unitDisplayService.formatCounts`, `stockImportService.baleKey` (lazy), `shadeWords` (`sameShade`, `isNoShade`, `shadeLabel`), `shadeButtons.formatShadeRef`.

| export | returns | legacy row / line |
|---|---|---|
| `bKey(row \| {design,n,c})` | the one bale key (5a) | n/a |
| `holdingOf(allRows, store, design, shade?)` | `{complete:[{n,c,key,uids,thans,shades,mixed}], opened:[{n,c,key,rows:[{r,u,th,y}]}], loose:[rows], unnumbered, counts:{bales,thans}}`. Roster over ALL rows by `bKey`. **Complete** at `store` = every row of the key `available` in that store. Judged across all shades, then split by shade (a complete bale belongs to shade S when one row `sameShade` S; `mixed` = also other shades). Loose = available rows of design+shade in `store` whose bale is not complete. Empty-number rows left out, counted in `unnumbered` | n/a |
| `designHoldings` / `shadeHoldings` | chip figures `[{design,bales,thans,unnumbered}]` / `[{shade,…}]` | n/a |
| `normaliseLine(l)` | `{design, shade('' when none), qty≥0, bales?, thans?, looseFrom?, shadeName?}`; kept when `qty>0 ‖ thans>0` | a line with no thans is byte-identical to today's `cleanLines` |
| `lineCounts` · `requestCounts(aj)` · `loadCounts(aj)` | `{bales, thans}` · over `lines` · `{bales, thans, baleThans}` over `dispatched`, else `pendingDispatch.dispatched` | thans 0 |
| `carriesLoose(aj)` | some line thans > 0 or some (pending) dispatched thans > 0 | `false` |
| `qtyText(counts)` | `formatCounts` (`2B + 6t`, `3t`) | — |
| `lineQtyText(l)` | `· 2B + 6t` when the line has thans, else `×3` | `×qty` |
| `shadeText(l)` | `formatShadeRef(shade, shadeName)` when stored, else `shadeLabel(shade)` | `Shade 3` / `Mixed` |
| `diffWords(d)` · `loadDiffLine(aj)` | `''` or `⚠️ ordered 2B + 6t` · `⚠️ The load differs from the order: sent 1B + 12t of 2B ordered` | `''` |
| `totalLine(aj)` | `Total thans: 39 (20 in 4 bales + 19 loose)` when the load carries loose thans | `''` |
| `VIEWS=['b','t','n']`, `nextView`, `viewChip` | the chip names the NEXT view | — |
| `adminLines(d, view, {cap})` | one dispatched line in view b / t / n; `cap` per fitBalesAt | — |
| `looseToken(i)`, `isLooseToken(u)`, `tokenIndex(u)`, `numbersOnly(units)` | the `t#i` grammar; `numbersOnly` strips tokens | — |
| `unitsOf(aj)` | `aj.units` when an array, else `aj.bales` | `aj.bales` |
| `unitLabel(aj, u)` | a number, or `🧵 Gray · 6 loose`; when two units of one load would read the same, the design is added (`🧵 9043-B Gray · 3 loose`) | the number |
| `unitList(aj, units, cap)` | the unit-aware replacement of `baleListPreview` / `balesWithin` for unit lists (`8801, 8802 + 🧵 Gray · 6 loose`) | today's list |
| `unitCounts(aj, units)` | number = 1B; token = `dispatched[i].thans` t | `{bales:n, thans:0}` |
| `fractionText(aj, receivedUnits)` | `2/4B + 6/19t` (a zero-total part left out) | `6/10B` |
| `uidsOfUnits(aj, units, rows, remainingUids)` | token → `dispatched[i].thanUids ∩ remaining`; number → the `baleAt` slice of every dispatched bale written with the SAME literal text, `∩ remaining` (review of step 1; a row with no `baleAt` falls back to the number match: uid in remaining, not in any `thanUids`, `bKey`-number equal); a row found that no longer carries its unit's number (a number unit's own; a token's line `looseFrom`) is `stale:[{unit, uid}]`, not resolved; also `empty:[unit]` and `all` | number path = today |
| `receiptItems(aj, remaining)` | picker items `{unit, label, group}` | numbers |
| `linesKeyPart(l)` | `''` or `\|t6` | `''` |
| `isV2Picks(p)` | v2 shape? | false |
| `resolvePicks(inv, aj, picks)` | flip rules of 5c on a fresh read: `{lines:[{complete:[{n,c,key,rows}], loose:[rows]}], dropped, rows, numbers, groups}` (`numbers` = complete ∪ opened; `groups` = `[{key, uids, store}]` per complete bale) | n/a |
| `uniqueAfterMint(inv, uidByRow, plan)` | early drop of rows whose final uid is held by >1 row of the read (`why:'shared id'`); the binding check is in the write (5c) | n/a |
| `cartLineRead(holding, qty)` · `cartRead(allRows, store, cart, {roster, view})` | the cart door's reading and the cart's own preview, ONE function for both (the cart fix): a line is `read` (`{qty, thans}`), `ask`, `gone` or `bare` (only rows with no bale number). `cartRead` first adds up lines that are one shade (design compared upper-case, shade by `sameShade`; the first keeps its place, spelling and colour name), reads each against the store, and under a container `view` (the rows of the container the Supply Request was filtered to) keeps a reading only when the view reads the line the same, else `ask`. Returns `{lines, total:{bales,thans}, asks, packages, out, plain}`; `plain` = complete bales only, nothing asked or left out | n/a |
| `settle(plan, flipped, groupDrops)` | `{dispatched, bales, openedBales, units, uids, short, differs, dropped}`. A complete bale is kept only if the write kept its whole group; a dropped group is reported `no longer complete`, never recorded as loose thans. Every bale with a flipped loose row joins `openedBales` and its line's `looseFrom` | n/a |

### 5c. transferService and inventoryRepository

| function | change |
|---|---|
| `createTransferRequest` | `cleanLines = lines.map(normaliseLine)` filtered on `design && (qty>0 ‖ thans>0)`; explicit `unitMode` param (only `'bt'` accepted) stored on `aj`. `loadKey` through the changed `linesKey` |
| duplicate guard | none here: `transferGhosts.linesKey` keeps `qty>0 ‖ thans>0` and appends `linesKeyPart`. Every existing key unchanged; `2B` ≠ `2B + 6t` (D12) |
| `dispatchPickAndFlip` | first statement: `if (isV2Picks(manualPicks)) return dispatchUnits(...)`. **Legacy branch guard:** array picks on a row that `carriesLoose(aj)` or has any `qty<=0` line are refused (`This load must be picked again.`), and a line with `qty<=0` is skipped before its pick loop. Legacy rows never have such lines, so today's behaviour is unchanged |
| **`dispatchUnits`** (new, same file) | Runs under `requestId` → `bulk_receive_goods` → `dispatch-wh:<from>` (the order baleSwitch already uses), so Edit Bale cannot append to or rewrite a bale inside the window. `direct = !opts.parked`; when `parked` (the approval replay) there is **no park write and `unpark` is a no-op**, exactly as `dispatchPickAndFlip`. Steps: 1) fresh `getAll(true)`. 2) `plan = resolvePicks`. 3) no rows → refuse. 4) `frozenProblem(plan.numbers)`. 5) `ensureRowUids(plan.rows, {taken})`. 6) `uniqueAfterMint`; refuse if nothing left; every uid non-empty. 7) stageOnly → park `{mode:'bt', picks (minted u), bales, openedBales, baleUids, dispatched, dropped, leftOn, submittedBy, submittedAt:new}` + stage `admin_review`; return. Direct (not parked) → park the same with `direct:true`. 8) `frozenProblem` again. 9) `stockEngine.transition(numbersOnly(plan.numbers), AVAILABLE, IN_TRANSIT, aj.to, {uids, expect, wholeGroups: plan.groups, uniqueUids:true, on, fromWarehouse, ref})`; never with `uids.length === 0`. 10) **Safety net:** if any group shows part-flipped in the result (only possible through a race the write check missed), flip exactly those uids back `IN_TRANSIT → AVAILABLE` at `aj.from` by uid (event `reject`) and report the bale `no longer complete`; if the flip-back fails the rows are recorded as loose thans and the number joins `openedBales` (never silent). 11) `settle`; nothing kept → `unpark` and refuse as today. 12) patch `{stage, bales, openedBales, baleUids, units, dispatched, short, differs, dispatchedAt, dispatchedOn, approvedBy?, pendingDispatch:null}` (last check: an ORDINARY load — `ordinaryLoad` — writes the legacy patch instead, and parks today's fields plus `mode` and compact v2 picks; the size check measures only these writes, section 8 "Last check"); audit `transfer.dispatched {dispatched, short, differs, dropped}`. Error path after the flip as today |
| `expect` for v2 | uid → `{n, design, warehouse}` taken from the **pick** (`pick.n`, line design, `aj.from`), not from the fresh read |
| complete-bale rule (flip and replay, fresh read) | pick `{n,c}` on line `l` passes iff rows with `bKey` = (l.design, n, c) exist; every row of that key is `available` in `aj.from`; one row `sameShade(l.shade)`; key not taken earlier in this load; `n` not a token. Else dropped: `gone` · `no longer complete` · `not this shade` · `twice` |
| loose-than rule (flip and replay) | found by a real `u` held by exactly one row, else (legacy pick before the park) by rowIndex `r` with the same number, than number and container and no real uid. Row is `available`, in `aj.from`, design = l.design, `sameShade`, non-empty number, **`baleKey(row.packageNo) === baleKey(pick.n)`**, its bale not complete in `aj.from`, not picked twice. Else dropped (`gone`, `moved`, `bale complete again`) |
| cap | none by the order (option A); a row can be picked once |
| `approveDispatch`, `sendBackFromReview`, `pkgToken` | unchanged; the replay passes `pending.picks` with `{parked:true}`, v2 routes to `dispatchUnits`, every rule checked again. A replay refused by a freeze leaves `pendingDispatch` (picks, `submittedAt`) untouched |
| replay drops | a loose than dropped at the replay (e.g. `bale complete again` after another transfer was rejected home) produces an instruction on the approval answer and the dispatcher's seal: `🚫 not recorded: 8803 · 4t (bale complete again). Take them off the truck, or send the transfer back and pick 8803 as a complete bale.` |
| `receiptState` | `bales = unitsOf(aj)`; returns `bt = Array.isArray(aj.units)` |
| `confirmReceiptInner` | duplicate block on `units`. When `bt` (review of step 1): the CLOSING delivery flips every remaining uid by id (as the legacy whole receipt); a part delivery flips `uidsOfUnits(...).uids` (rows that still carry their unit's number); the number list passed to `transition` is `numbersOnly(picked)` on **every** path; the `hasUids && !uids.length → []` guard kept. Mismatch when `bt`: a row did not flip, a unit resolved nothing, or a row was stale — counted in B + t (`expected` / `flipped` `{bales, thans}`, `expectedBales` = complete bales), with `stale` and `empty`. Transactions: decided per DELIVERY — Qty = **total thans** of the delivery when it carries loose thans, else today's bale count; design and colour of the lines whose units arrived. Mirror/audit count complete bales as `bales` and gain `thans` / `counts` |
| `reportReceipt`, `confirmReportedReceipt`, `sendBackReceipt` | no code change (unit strings) |
| `abortInner` | when `bt` (review of step 1): nothing received yet → every remaining uid home by id (legacy); after a part delivery → the remaining uids minus the rows the RECORD gives a received unit (`baleAt` / `thanUids`), and a remaining unit that resolves no row records the reject mismatch (B + t); numbers = `numbersOnly(remaining)`; empty uids → no flip. Audit counts = `unitCounts` |
| mirror | no change (`lines_hash` follows `linesKey`) |
| `inventoryRepository.ensureRowUids(rows, opts)` | `opts.taken` (every uid on the sheet) → mint with `mintUniqueUid`; without it unchanged |
| `inventoryRepository.transitionBales(…, opts)` | three new opts, checked on the function's **own fresh read** just before `batchUpdateRanges`; absent = today's behaviour byte for byte. `expect` values may be `{n, design, warehouse}` (design and warehouse compared too). `uniqueUids:true` drops (and returns in `dropped`) any uid held by >1 row of that read. `wholeGroups:[{key, uids, store}]`: a group is flipped only when the rows with that `bKey` (any status) are exactly its uids and all eligible and in `store`; otherwise the whole group is left and returned in `groupDrops`. Returns `moved` as today plus `dropped`/`groupDrops` on a separate property so existing callers read nothing new |

### 5d. transferFlow (screen by screen)

The session keeps `bt` (5g). With `bt` false every screen is byte-identical to today.

| screen / builder | change |
|---|---|
| `showDesigns` / `showShades` | read `getAll()`; chips `9031-C · Cashmere (3B + 19t)`, `3 - Gray (2B + 6t)` (names from `approvalCards.shadeNamesFor`, kept in `session._names`); what the request already holds is taken off each kind |
| `showQty` | always the 3.1 frame: `🚚 9031-C · 3 - Gray` / `Kano office holds 2B + 6t` / `Chosen: 1B + 3t`, `✅ Everything · 2B + 6t` (`trf:qe`). **Both kinds:** a B row (`trf:qb:<n>`), a t row (`trf:qt:<n>`), `➕ Add to transfer` (`trf:qa`, when choice > 0). **One kind only:** Everything + that one row, where a chip adds the line at once (`trf:qtyb:<n>` / `trf:qtyt:<n>`; fewest taps, spec "shows only that row"). `ℹ️ 1 of these bales also holds other shades: it travels whole.` and `ℹ️ 2 thans without a bale number are not offered.` when they apply. Chips `qtyChipValues`, 5 a row (≤ 60 buttons) |
| `heldQty` / `addToCart` / `undoLastAdd` / `removeLine` | carry `thans`, `shadeName`; `heldQty` → `{bales, thans}`; undo subtracts both, a 0 + 0 line goes |
| `cartPeek`, `showRemove`, `showDest` head, `showConfirm` | through `lineQtyText` / `qtyText(requestCounts)` |
| `startPrefilled` (cart door) | with `bt` and `unit === 'package'`, per line against `holdingOf` (P = complete + opened bales): `qty === P` → `{qty:B, thans:T}`; `qty ≤ B` → `{qty, thans:0}`; **anything else (incl. `qty > P`)** joins `session._ask`, and the 3.1 frame is drawn per asked line (`The cart asked for 3 packages: choose bales and thans.`, ❌ Cancel only); the choice **replaces** the asked line (never merged), then `showDest`. A line holding nothing is dropped and named. **The cart fix:** the reading is `transferUnits.cartRead` through `readCart(all, from, cart, container)` (same-shade lines added up first; under a container filter a line is read only when the container and the whole store agree), and the SAME reading draws the cart's preview: `cartTransferButton` (the admin's button label; it may read `inventoryRepository.recentAll(60 s)` instead of the sheet and waits at most 2 s) and `cartTransferText` (the "Transfer Cart" message; a fresh stock read of at most 2 s, else null; colour names the cart did not carry are looked up in what is left of those 2 s, and a name that does not come in time is left out (`Shade 3`) — the counts are never given up for a name; null when Telegram would refuse the text or it is over 4,096 characters as shown). An asked line under a container filter keeps `_inView` (the filter's label) on the session line; the quantity screen reads what that container holds on every draw (`inViewNote`); the choice replaces the line, so it reaches no later screen and no request. Both are null, and the old label / text stands, when the feature is off, when the store holds nothing available (the door then shows the store list), and when the reading is plain |
| `typedBaleMap` / `startFromText` | when `bt`, entries grouped by `bKey` (not `warehouse\|packageNo`); a typed number matching several keys in the store — the SAME written number in two containers (last check: `746` and `0746` in two containers are two bales, each its own number, never "two bales here") — is listed `⚠️ 832 is two bales here — pick it in the tile` and not loaded. Complete → pinned as today; opened → its available rows, under each row's own shade, `thans += k`, `looseFrom.push`; card `ℹ️ 8803 is open — its 4 thans go as loose thans` |
| `linesBlock`, `designHead` | ` • ${shadeText(l)} ${lineQtyText(l)}`, pins `(8801)` and `📌 8815 (3t)` |
| `headOf`, `totalBales`, `compactOf`, `shortCard`, `myQueueSection`, `sentReceipt`, `dispatcherCard`, `detailCard` (incl. `📦 Delivery i:` → `unitCounts`), `stateLabel`, `waitingLine` (incl. `N bale(s) back at …` → `qtyText(unitCounts)`) | when `carriesLoose`: `· 4B + 19t` (load once logged, else order), fractions `fractionText`, `totalLine` after the head on load cards |
| `startDispatchPicker` | reads `getAll()`, decides `bt` (5g); per line `cb`, `ob` (each with rows), `selB` / `selT`, held numbers from `baleSwitch.frozenNumbers` |
| `showBalePicker` (bt) | header exactly as spec 3.3: `🚚 16Dec·01 — line 1 of 6` / `9031-C · 3 - Gray` / `Ordered 2B + 6t · in store 2B + 6t` / `Loaded: 0B + 0t` / `📦 complete bale · 🧵 loose thans`, plus `📌 Ordered: 8801 · 8815 (3t)` when the order carries pins and `⚠️ 8815 is not here` for a missing pin. Chips `⬜/✅ 📦 8801` (`trf:bl:c:<i>`, 3 a row, 21 a page `trf:bl:cp:<n>`); `⬜/✅ 🧵 All N loose thans` (`trf:bl:la`, skips 🔒 and says so); `⬜/◪/✅ 🧵 8803 · 4 thans` (`trf:bl:o:<j>`) + `➡️` (`trf:bl:od:<j>`), 8 a page (`trf:bl:op:<n>`); `🔒` held; `➡ Next`, `✅ Review`, `◀ Prev line`, `↩ Not now`, `❌ Decline`. Untick on second tap; no cap. **Auto-advance (D11):** after an adding tap, if load = order (> 0) the next line with a choice opens (or the review) |
| opened-bale detail (step `dispatch_open`) | `🧵 Bale 8803 · 4 thans left` / `Loaded: 2 of 4`; `☑️/⬜ #4 · 30y` 2 a row (`trf:bl:ot:<k>`, 24 a page `trf:bl:otp:<n>`), `📦 Take all 4` (`trf:bl:oa`), `🧹 Clear` (`trf:bl:oc`), `⬅ Back` (`trf:bl:ob`). Auto-advance from here closes the detail and opens the next line |
| routing | `od:`, `ot:`, `oa:`, `oc:`, `ob`, `otp:` are routed **before** the `dispatch_search` early return; `dispatch_open` joins the accepted step list and `DISPATCH_CHAIN_STEPS`. `j` always indexes the line's `ob` list, never `_matches` |
| search (bt) | complete matches toggle (`trf:bl:m:<i>`); an opened match is a row `trf:bl:od:<j>` (j into `ob`); search shown from `SEARCH_MIN` complete + opened |
| `showDispatchConfirm` (bt) | `dispatch 4B + 21t?`, per line `• 9031-C / 3 - Gray: 2B (8801, 8802) + 8t  ⚠️ ordered 2B + 6t` (fitBalesAt), `Total thans:`, route, date |
| `completeDispatch` | v2 `manualPicks` from the session; seals `qtyText(loadCounts)`, `🚫 not loaded: 8805 (no longer complete)` and the replay instruction (5c) from `dropped` |
| `buildAdminReviewCard` (bt) | `adminLines(d, view)` over the STORED `pendingDispatch.dispatched`, `Total thans:`, `diffWords`, `dropped`, `🔁 <next view>` row. Also on `receiptReviewCard`, `receiverCard` (admins only) and the settled `showActionCard` |
| view switch | `trf:vw:<id>:<v>:<tok\|->`. Id is `TR-…` (15) or a legacy UUID (36); tok ≈ 8: worst 7+36+1+1+1+8 = 54 bytes. Session-free; admin checked per tap; `findTransfer`; draws the stage's card with `opts.view` and edits the tapped message. **The back button is copied from the tapped message's own keyboard** (its ⬅ Back callback: `trf:list`, `abx:cat:transfers` or `myr:l:…` all survive); `own` rows rebuilt from `query.from.id` via `purposeRows`. A stale `tok` → toast `This card is out of date`. A view tap clears 🧮 Reconcile marks (a read; re-run it) |
| `showBaleNumbers` / `balesChipRow` / `buildBaleBreakdown` | for a bt row the chip and list gate on `baleUids.length` (a loose-only load has a chip); label `📦 4B + 19t — view all`. `buildBaleBreakdown` counts as bales only uids outside every `thanUids`. **Admins** get view `n` with `Loose from: 8803 (4t)`; **everyone else** gets the complete numbers plus `19 loose thans (counted, no numbers)` (D6). `splitForMessages` cut regex accepts `Bales:` / `Loose from:` |
| reconcile | complete numbers only (via the fixed `buildBaleBreakdown`) + `19 loose thans are counted, not read from the document.` |
| `receiverCard` / `dispatchedBlock` | ` • 3 - Gray · 2B (8801 ✅, 8802) + 6t 🛂`; shortNote: when bt, `loadDiffLine(aj)` from `differs` instead of `short of stock`; pending-report line `Receipt n (…)` through `unitList`. Partial door when > 1 unit remains and no unit repeats |
| `startReceivePicker` / `showReceivePicker` | items `receiptItems`; `⬜ 8801` / `⬜ 🧵 Gray · 6 loose`; `_rcvSel` holds units |
| unit text sites | `receiptLine`, `reportsBlock`, `receiptReviewCard`, `showReceiptReview`, `lineOfBale`, `announceReceipt`, `askReceiptDoc` seal and photo prompt (`… ticked`), `completeReceipt` seals and the photo captions (`captionBales` / `balesWithin` of `rep.bales` / `res.received`), `handleAction` reject / abort texts: through `unitList` / `unitLabel` / `qtyText(unitCounts)` / `fractionText` |
| `looseThans` seam | `_internals.looseThans.force(v)`, mirroring `purposeSteps` |

Every name and shade goes through `transferPurpose.md` / `bold`.

### 5e. Other modules

| module | change |
|---|---|
| `transferGhosts` | `linesKey` keeps `qty>0 ‖ thans>0`, appends `linesKeyPart` |
| `transferRow` | `baleCount` / `receivedCount` / `qty` gain a `carriesLoose` branch (`4B + 19t`, `2/4B + 6/19t`); `T` kept for `transfer_than`; `duty` uses `fractionText`; `LEGEND` adds `t loose thans` |
| `transferPurpose` | `progressOf` over `unitsOf` + `toComeText`; `dueWords` `2B + 6t still to come`; `shortSentLine` / `shortLoggedLine` (bt) from `differs`: `⚠️ sent 3B + 19t of 4B + 19t ordered` |
| `transferReminder`, `transferNotice`, `myRequests`, `approvalsInboxFlow`, `approvalRegistry`, `transfersPgRepository`, `transferRepair` | no change (through the builders above, or one fixed fingerprint) |
| `consistencySentinel` | C14 claims `{bales:[...bales, ...openedBales], uids}` (row and `pendingDispatch`); C15 names `bales` and `loose thans of <openedBales>`; C3 unchanged |
| `baleEditService` | `requestNamesBale` reads `openedBales` (row and pd), `l.looseFrom`, `d.looseFrom`, skips tokens; `baleSwitch.namesBale` / `transferNaming` follow. Hold message: an opened bale counts as received when its line's token is in `receivedBales` (no false "on the road") |
| `utils/duplicateApprovals` | no change (review of step 1: the keys step 1 added also dropped other request types' fields from the fingerprint — a sale's `docVerify.differs` — and were taken out again) |
| `inventoryRepository` | `ensureRowUids{taken}`, `transitionBales{expect objects, uniqueUids, wholeGroups}` (5c) |
| `settingsRepository` / `settingsBlankCells.test.js` | `TRANSFER_LOOSE_THANS` (0 until build step 4, then 1) / class `'number'` |
| `test/helpers/controllerHarness` | `looseThans.force(false)` inside `installFakeIntent`, beside `typedRouter.forceMode('1')`, reset in its restore function |
| scripts | ghost/parity scripts: no change. `stock-writers-scan`: no change (no new writer file; S55 order kept) |
| docs | BUSINESS_RULES §1 (an opened bale's thans left at the source stay held while its loose thans travel, at both stores, until the transfer closes), §2, §4, §6c, §8 (TRF-26 bullet; a movement row of an opened bale carries its thans count and its Current flag is not where its thans are; a `transfer_stock` Transactions row of a loose load counts thans), rulings rows; `CLAUDE.md` callback registry (`trf:qb/qt/qe/qa/qtyb/qtyt`, `trf:bl:c/la/o/od/ot/oa/oc/ob/cp/op/otp`, `trf:vw`), Settings row, pending-task row |

### 5f. The controller addition

Three places, seven lines added and one changed in all (the first was approved with the feature,
the other two with the cart fix: "Go with the recommendation", 19-Dec-2026). `risk/evaluate.js`
and `approvalEvents.js` are not touched.

1. `showCartSummary`, the admin's branch: the label of the Transfer button comes from
   `transferFlow.cartTransferButton(session.warehouse, session.cart, session.arrivalBatch)`, with
   `'🚚 Transfer'` when it answers null.
2. `buildTransferCartText`: returns `transferFlow.cartTransferText(session.warehouse, cart,
   session.arrivalBatch)` when it is not null, else the text it always built.
3. The `srf_cart:transfer` hand-over (around line 11550), which also passes the container the
   cart was filtered to:

```js
const transferLines = (session.cart || []).map((c) => ({ design: c.design, shade: c.shade, qty: c.quantity, shadeName: c.shadeName }));
…
await require('../flows/transferFlow').start(bot, chatId, uid, null, {
  from: session.warehouse, lines: transferLines,
  unit: 'package', // TRF-26 — a cart quantity counts bale numbers, opened bales included
  container: session.arrivalBatch || '', // …of this container only, when the cart was filtered to one
});
```

With B + t off, `startPrefilled` ignores the three keys and rebuilds `{design, shade, qty}`; `supplyCart.transferHandoff.test.js` stays green unchanged (harness pin).

### 5g. The valve `TRANSFER_LOOSE_THANS`

`looseThansOn()` beside `purposeStepsOn()`: blank = default; `0/false/no/off` = off; failed read = on; `force()` in tests. The B + t screens live in the TRF-25 wizard, so **both doors use one rule: `bt = looseThansOn() && pSteps`** (the tile, the cart door and the typed line alike); the old pre-TRF-25 wizard never receives a `thans` line. Stated in the Settings row: `TRANSFER_PURPOSE_STEPS = 0` brings back the old tile whole, loose thans included.

| entry point | read | effect |
|---|---|---|
| `start()` / `startFromText()` | once at start → `session.bt` | B + t screens, names, cart resolution, opened bales as loose thans; Send stores `unitMode:'bt'` |
| `startDispatchPicker()` | at Accept → `session.bt = carriesLoose(order) ‖ (aj.unitMode === 'bt' && looseThansOn())` | new picker + v2 picks, else today's |
| everything else | never | follows the row's own fields |

| row | valve on | valve 0 |
|---|---|---|
| legacy | today's picker, cards, receipt | the same |
| `bt`, order without thans | new picker; old wording unless the load carries loose thans | today's picker |
| `bt` with thans, or a logged loose load | new way | still the new way (D13) |

### 5h. Build order

Each step ends with `npm test`, `npm run smoke`, `npm run lint` at 0 errors. **`DEFAULTS.TRANSFER_LOOSE_THANS = 0` through steps 1–3 and switched to 1 in step 4's commit; nothing is deployed before step 4**, so no loose order can be raised before its picker exists.

1. **Pure module + service + repository + holds.** Tests: `test/unit/services/transferUnits.test.js` (classification incl. `0746`/`746` with one sold, multi-shade, split stores, two containers, no-number rows; texts; tokens; `unitLabel` disambiguation; `uidsOfUnits`; `settle`; legacy outputs). `test/unit/services/transferServiceLoose.test.js` (park; replay; replay refused by a freeze leaves `pendingDispatch` unchanged; a bale opened/edited between review and approval dropped as `no longer complete` and never recorded loose; a sale inside the window → whole group left; a than sold → dropped; two legacy thans of one bale → distinct uids, only the ticked one moves; a loose row renumbered by a switch → `moved`; `transition` never sees an empty uid list or a token (captured args, receipt and abort, whole and part); a qty-0 line with array picks refused; partial token receipt; reject after partial; report → confirm; cancel; legacy array picks byte-identical). `test/unit/repositories/transitionBalesGuards.test.js` (`wholeGroups`, `uniqueUids`, `expect` objects; no opts = today). `test/unit/repositories/ensureRowUidsUnique.test.js`. `test/unit/services/transferGhostsLoose.test.js`. `test/unit/services/baleHoldsLoose.test.js` (freeze and edit hold see an opened bale; the hold lifts when the transfer closes or is rejected; C14 clean; C15 names them; "on the road" wording after the token is received). **Existing test changed:** `settingsBlankCells.test.js` (new key's class).
2. **Order entry.** Valve, tile screens, cart door (5f), typed line, order / sent / dispatcher cards. Tests: `transferLooseOrder.test.js` (chips, both-kinds and one-kind frames, Everything, merge/undo, `unnumbered` note, `4B + 19t`, strict Markdown bot), `supplyCartLooseHandoff.test.js` (qty = P, qty ≤ B, qty between, qty > P asked and replaced), `typedTransferOpenedBale.test.js` (incl. a number of two bales), `transferLooseValveOff.test.js` (force(false), and purpose steps off with the valve on: tile and typed line identical to today).
3. **Warehouse person and admin.** Tests: `transferLoosePicker.test.js` (header text, no pre-ticks, all-loose, opened bale, untick, auto-advance incl. from the detail, 🔒, paging, search on an opened bale, more than ordered with diff words, replay instruction), `transferAdminViews.test.js` (cycle; admin-only; stale token; back from `trf:list`, `abx:` and `myr:`; own rows kept; 36-char id ≤ 64 bytes; ≤ 100 buttons asserted by hand; reconcile on a mixed load). **Existing test extended:** `transferLargeLoad.test.js` (loose loads up to 40 lines × 30 thans through every step, nothing refused).
4. **Receiver and every list; valve default → 1.** Tests: `transferLooseReceipt.test.js` (end to end with TRF-22 on and off; short line stays on the road; reject after partial; receiver's 📦 list shows no opened-bale number; every message and caption grepped for `/t#\d/`). **Existing tests extended:** `transferRow.test.js`, the `transferPurpose` tests. Then the staff infographic PDF from captured cards.

### 5i. Invariants for the reviewer

1. A legacy row and array picks run today's paths; only `isV2Picks` / `Array.isArray(aj.units)` / `carriesLoose` enter new branches; `transitionBales` without the new opts behaves as today.
2. A loose than is flipped only by its uid; `rowsOfPkg` never touches a v2 pick; array picks never ride a loose or qty-0 line.
3. `transition` never receives an empty `uids` or a token in a v2 dispatch, receipt or abort.
4. Every uid flipped in a v2 dispatch is held by exactly one row **of the write's own read** (`uniqueUids`).
5. A complete bale moves only whole: the write itself flips its group all or nothing on its own read (`wholeGroups`), the dispatch holds `bulk_receive_goods`, and any part-flip that still slips through is flipped back and reported; it is never recorded as loose thans unless the flip-back itself fails (then named in `openedBales`).
6. Write order in `dispatchUnits`: freeze → `ensureRowUids` → park (naming `bales` + `openedBales` + `baleUids`) → freeze → flip; the replay (`parked`) neither parks nor unparks.
7. Every bale with a row riding loose is in `openedBales` (row and park); `requestNamesBale` and C14 read it.
8. No token reaches a number comparison, a `transition` number list or a hold.
9. A receipt/abort of unit `u` flips exactly `uidsOfUnits(u)`.
10. Reject after a partial delivery sends home only uids of units still on the road.
11. `bales`, `requested`, `sent` mean complete bales; total thans = `baleUids.length` = Σ(`baleThans` + `thans`).
12. Every loose row flipped carries the number its pick named (`expect` from the pick).
13. No pick ticked before a tap; every tap undoable; no design/shade outside the line.
14. No non-admin card prints a bale number for a loose than (D6).
15. Messages fit through `fitBalesAt` / `splitForMessages`; callbacks ≤ 64 bytes; keyboards ≤ 100 buttons; names through `transferPurpose`; quantities through `formatCounts`.

### 5j. Deliberately not done

- The destination store's selling and stock screens (spec §7); a repack number; one movement row per than; holding goods for a customer (the transfer names its destination store, as the owner asked; a customer stays optional).
- Rows with no bale number: not offered, counted in a note.
- A line's loose thans are one receipt unit (D8); the "same complete number twice → no partial receipt" block stays.
- Snap transfers and `transferRepair` stay on whole numbers.
- On order screens a complete bale holding two shades counts under each (the load tells the truth).
- Loose thans are not reconciled against the dispatch document; a view tap clears reconcile marks.
- Legacy rows are not converted. Edit Bale's own uid minting is not changed (the write-time `uniqueUids` check covers the transfer).

### 5k. Review of the design

| # | finding | verdict |
|---|---|---|
| 1 | complete bale can go in part between read and flip | **adopted** — `wholeGroups` checked in `transitionBales`' own read, `bulk_receive_goods` taken in v2 dispatch, flip-back safety net |
| 2 | two bale keys (roster literal vs normalised) | **adopted** — one `bKey` with `stockImportService.baleKey` for roster and picks (verified: `baleKeyOf` uses the raw number) |
| 3 | part-taken bale not named after the flip | **adopted** — settle puts every bale with a loose row in `openedBales`/`looseFrom`; part-taken now normally flipped back |
| 4 | uid uniqueness judged on a stale snapshot | **adopted** — `uniqueUids` on the write's read; Edit Bale minting left alone (the write check suffices) |
| 5 | tokens reach `transition` on receive / whole-load reject | **adopted** — `numbersOnly` on every path + captured-args test |
| 6 | legacy body takes a bale for a qty-0 line | **adopted** — refusal guard + skip `qty<=0` lines (verified the push-then-break order) |
| 7 | uid-built bale lists show opened bales; loose-only load has no chip | **adopted** — `buildBaleBreakdown` and the chip gate fixed |
| 8 | replay silently drops loaded loose thans | **adopted** — instruction text on approval answer and seal |
| 9 | opened bale held at both stores until close | **adopted** — BUSINESS_RULES §1 + test that the hold lifts |
| 10 | movement row of an opened bale | **adopted** — documented in §8, no code |
| 11 | text Qty reads back wrong | **adopted** — Qty = total thans (number), breakdown in audit/mirror, rule in §8 |
| 12 | 📦 list shows loose numbers to non-admins; loose-only load no list | **adopted** — admin-only view `n`, gate on `baleUids` (verified `balesChipRow` is on receiver cards) |
| 13 | raw `t#i` on unlisted surfaces | **adopted** — `unitList` helper, every site named, `/t#\d/` grep test |
| 14 | replay would park/unpark | **adopted** — `direct = !opts.parked` (verified in `dispatchPickAndFlip`) |
| 15 | part-moved bale recorded as loose | **adopted** — merged with #1 (flip back, report `no longer complete`) |
| 16 | loose rule ignores the number | **adopted** — number check + `expect` from the pick |
| 17 | valve coupled to purpose steps, doors differ | **adopted** — one rule `on && pSteps` in all doors, stated in the Settings row |
| 18 | step 2 unsafe before step 3 | **adopted** — default 0 until step 4, no deploy before it |
| 19 | search guard swallows `od:` | **adopted** — routed before the guard; `j` into `ob` (verified the early return) |
| 20 | view switch loses My Requests back, own rows, reconcile marks | **adopted, better fix** — back copied from the tapped keyboard (no bytes), `own` rebuilt, marks cleared and said |
| 21 | one-kind screen differs from 3.1 | **adopted** — 3.1 frame with Everything + one row whose chip adds at once |
| 22 | screen details left to guess | **adopted** — header/legend/📌, auto-advance from detail, label disambiguation, `typedBaleMap` by `bKey`, asked line replaced |
| 23 | `short` misfires, receiver says "short of stock" | **adopted** — receiver and short lines print `differs` words when bt |
| 24 | harness pin location | **adopted** — inside `installFakeIntent` (verified) |
| 25 | callback length assumed UUID | **adopted** — both id forms, 54 bytes worst case, test with 36-char id |
| 26 | existing tests to name | **adopted** — `settingsBlankCells`, `transferLargeLoad`, `transferRow` named per step |
| 27 | Qty text (second critic) | **adopted** — same as #11 |
| 28 | "on the road" wording after the token arrives | **adopted** — hold message reads the token |
| 29 | unnumbered rows counted differently from Supply Request | **adopted** — `ℹ️ … not offered` note on the quantity screen |
| 30 | cart qty > P becomes everything | **adopted** — qty > P is asked (spec: "any other quantity is asked") |

---

## 6. Decided by the agent (the owner asked to see functionality and screens only)

- **An ordinary transfer reads, records and carries as before.** A transfer whose order and load
  carry no loose thans and no line of which was loaded beyond its order
  (`transferUnits.ordinaryLoad`, the negation of `loadInBt`) keeps today's RECORD (last check: the
  dispatch writes the legacy fields in the legacy shape — `stage`, `bales`, `baleUids`,
  `dispatched: [{design, shade, requested, sent, bales}]`, `short`, `dispatchedAt`,
  `dispatchedOn`, `approvedBy`, `pendingDispatch: null` — and none of the new ones), today's cards
  (`· 9 bale(s)`, ` • Shade 3 ×3`, the approval card with no view switch) and today's capacity
  (less the small room the size check keeps for the load photo's link); only the order screens and
  the warehouse person's picker change form. Its parked package carries today's fields in today's
  shape plus `mode: 'bt'` and its v2 picks (compact), so the admin's replay still moves a complete
  bale whole or not at all. Tests drive an all-complete-bales store through the whole chain with
  the valve ON and OFF and compare the cards, the record key for key and the Inventory cells.
- **Where an ordinary transfer still differs from the old picker, on purpose** (final check):
  (1) a bale that is OPENED is offered as loose thans, never as a bale (D2), so in a store with
  opened bales the old picker's "1 bale" of four remaining thans is `4t` here, and an order that
  takes them is not an ordinary one; a bale opened after an ordinary order was raised is left out
  at the dispatch in words, where the old dispatch moved what was left of it as "a bale";
  (2) one number in two containers: only the bale of the picked container moves (the old dispatch
  moved both under the one number); (3) a complete bale whose rows carry two shades moves WHOLE
  (the picker says `also holds other shades: it travels whole`), where the old dispatch moved only
  the ordered shade's rows; the record names the ordered shade and the receipt moves exactly the
  rows that left; (4) a complete bale written two ways on its rows (`0746` and `746`) is one bale
  and moves whole — and because the old receipt finds a bale's rows by the text of its number,
  such a load is NOT recorded the old way but by its row ids (`transferUnits.plainSpelling`);
  (5) the order's lines carry `shadeName`, and the parked package `mode`, its compact picks and
  `dropped`: no old reader looks at them.
- **The holds.** While loose thans of an opened bale are on the road, a bale switch or a
  bale-number correction of that bale is held at both stores until the transfer closes — the same
  hold rule 1 already gives a bale with a than on the road.
- **The Transactions row of a delivery.** Decided per DELIVERY, not per load. A delivery that
  carries loose thans (one `t#<i>` unit or more) has Qty = the total number of thans of that
  delivery (a number: the thans of its complete bales plus its loose thans); the `2B + 6t` split is
  in the audit line and the Postgres mirror. A delivery of complete bales only counts bales, as
  today, even on a load that also carries loose thans. The row's design and colour are those of
  the lines whose units arrived in that delivery: a delivery of one line's loose thans names that
  line alone.
- **A count that is short at receipt** stays unticked and on the road; the admins see the transfer
  open with that line still to come, as a missing bale today.
- **The Supply Request cart, read as a transfer** (the cart fix, section 8). Only the TRANSFER
  side of the cart changed: the admin's button and the "Transfer Cart" message. The cart's own
  lines and Σ, the quantity card and the customer's supply request still count packages, because
  the cart is shared with that request: its stored items are `{design, shade, shadeName,
  quantity}` and three of its cards (Dispatch full details, "Supply request approved", "New supply
  assignment") are drawn in `approvalEvents.js`, a file that needs the owner's word. The preview
  and the door use one reading (`transferUnits.cartRead`), so they cannot disagree. The label is a
  hint and never holds the cart card up: at most two seconds, a snapshot of the stock up to a
  minute old is good enough for it, and on a slow or failed read the plain button stands; the
  message after the tap and the door itself always read the sheet. One shade written two ways is
  one line. Under a container filter a line is read only when the container and the whole store
  agree, else it is asked, and the asked screen says what the container holds. **Known limit
  (older than the fix, the same before it):** the cart keeps no memory of the filter each line was
  added under, so the door judges every line by the filter in force at the tap. A line added under
  one container and tapped after the filter was changed (to another container, or to all) can
  still be read as complete bales of the whole store where the person meant that container's
  `1B + 3t`. Closing it means stamping the container on each cart line as it is added, in the
  controller's cart (which merges lines by design and shade): part of the step proposed in
  section 7. A transfer line names no container in any case: the order is a guide (D5).

---

## 7. Not in this build

- **The destination store after receipt.** The received loose thans are available rows there
  under the bale number they came from. The store chip of the Supply Request and Check Stock
  count them as loose thans; Stock by shade at a bale store, the Supply Request design / shade /
  quantity screens, Sell Bale and Sell Bundles still count or list them by that number. Showing
  and selling repacked thans by count is the second step (owner, 19-Dec-2026: go with the
  recommendation).
- **Holding goods for a customer.** A transfer names its customer; nothing in the destination
  store is held for them.
- **A new number for the repacked sack.**
- **The movement ledger** still writes one row per bale for a move of some of its thans.
- **Rows with no bale number** are not offered by the transfer doors.
- **A flip that fails after it wrote** (older than this feature; a legacy load behaves the same):
  when the dispatch write lands but its answer is an error, or the movement log / the stock shadow
  throws after it, the rows are on the road while the row still stands at `admin_review` with its
  package (an admin's replay) or carries a direct park. A second ✅ Approve then finds every pick
  `gone` and refuses, and ↩️ Send back clears the package without looking where the rows are, so
  the goods on the road are named by no transfer (Data Health C3 names them; C15 covers only a
  direct park). Not done here: mark such a row for repair, and refuse a send-back whose parked
  rows are in transit.
- **Left by the last check** (19-Dec-2026), each older than this feature and the same for a legacy
  load; to be put to the owner as a follow-up:
  - When a pick is left out at an approval, the receiver and the other admins are not told (only the
    approving admin and the warehouse person are). If the goods left on the truck before the
    approval, the receiver gets goods that are not on the record with no word.
  - A load that passed at dispatch can still fail to be recorded at a later receipt, after several
    reports that were sent back or many part deliveries: each report and each receipt keeps its own
    list, and the closing write marks the request approved before it writes the record. Follow-up:
    measure each receipt, report and send-back write before it is made, and store a report compactly.
- **Left by the review of the whole feature, pass B** (19-Dec-2026), each in one line:
  - **Closed for the transfer, 19-Dec-2026 (the cart fix, section 8):** the admin's button and the
    "Transfer Cart" message now speak in complete bales and loose thans. **Still open, the owner's
    word needed:** the cart's own lines and Σ, and the quantity card before it, still count bale
    numbers (an opened bale as one), so a cart reads `Σ 10B` above a button `🚚 Transfer as
    4B + 19t`. They are the customer's supply request too: making that request count B + t means
    its quantity card (`2B + 6t available`, chips `[1B] [2B] [All · 2B + 6t]`), its cart lines, its
    stored items and its Dispatch / approval / assignment cards, three of which are drawn in
    `approvalEvents.js`. Proposed as its own step with a layout first.
  - A typed order's pins of opened bales (`📌 8815 (3t)`) are printed on the ORDER's cards for
    everyone, as rule 4 requires for typed numbers, until the load is logged.
  - While a package waits for an admin, the lists and a non-admin's card head show the order and
    the admin's card shows the load.
  - Older than this feature (a legacy transfer behaves the same): a stale ✅ Approve tap shows a raw
    error; bold inside italic in the receipt photo prompt; the detail card's title and the photo
    captions print the long id; the receiver's old card is left as it was after a confirmed
    receipt; ▶ Continue from the search step in the busy prompt; a stale ↩ Not now clears another
    transfer's picks; the departure date printed twice on the receiver's card.

---

## 8. Build log

### Step 1 — the stock logic, no screen change (19-Dec-2026)

Built as section 5h step 1. Gates on the result: 5,163 tests pass (65 new), smoke 614, lint 0 errors.
Where the build differs from section 5, the build is right:

- **Locks.** `dispatchPickAndFlip` already runs inside `dispatch-wh:<from>`, and the mutex is not
  re-entrant, so a v2 load is routed one level up: `dispatchInner` and `approveDispatch` (both
  inside the request's own lock) call `lockedUnits` = `bulk_receive_goods` → `dispatch-wh:<from>`,
  the order the bale switch uses, each lock once. `dispatchPickAndFlip` refuses a v2 pick.
- **`settle(plan, flipped, groupDrops, {stuck})`**: the plan carries `order` and `store`; rows of a
  part-flipped complete bale that could not be put back are recorded as loose thans and their
  number joins `openedBales`.
- **Why a pick was left out** (`dropped[].why`): `gone` · `moved` · `twice` ·
  `no longer complete` · `not this shade` · `bale complete again` · `shared id` ·
  `not a bale number` · `taken`. `transferUnits.replayNotes(dropped)` words them for the cards;
  a v2 result also carries `conflicts` (the dropped complete bales) for the existing reader.
- **`totalLine`**: `Total thans: 3 (3 loose)` for a load with no complete bale; `5 in 1 bale` for one.
- **A guarded flip with no row ids moves nothing** (it never falls back to flipping by number).
- **Receipt and reject of a units row** resolve every unit through `uidsOfUnits`. *(Corrected by
  the review of step 1, below: a renumbered row was neither received nor reported.)*
- **Audit and mirror** of a units row gain `thans` and `counts`; the Transactions row of a
  delivery with loose thans counts thans (section 6, decided per delivery since the review).
- **`duplicateApprovals`**: *(taken out again by the review of step 1, below.)*
- Left as found: `ensureRowUids` without `taken` can still hand two rows one id (legacy callers);
  the v2 dispatch passes `taken` and the write checks again.

### Step 2 — order entry (19-Dec-2026)

Built as section 5h step 2: the valve reader (`transferFlow.looseThansOn`, seam
`_internals.looseThans.force`, pinned off in `controllerHarness.installFakeIntent`), the tile's
order screens (5d), the cart door (5d, 5f: the controller passes `shadeName` and
`unit: 'package'`), the typed line, and the order cards (`linesBlock`, `headOf`, `compactOf`,
`shortCard`, the receiver's heads-up, `myQueueSection`, the confirm card, the receipt, the
dispatcher's card, the detail card) through `transferUnits`. Send stores `unitMode: 'bt'`. The
valve default stays 0. Tests: `transferLooseOrder` (9), `supplyCartLooseHandoff` (5),
`typedTransferOpenedBale` (5), `transferLooseValveOff` (4); no existing test changed.
Where the build differs from section 5, the build is right:

- **A failed Settings read is the in-code default**, not "on": the default is 0 until step 4,
  and a read failure must not open loose orders before the picker exists. From step 4 the
  default is 1, so a failed read is then "on", as 5g says.
- **An ordinary order prints no colour name.** D10's name is stored on every line, but a card
  prints it only when the order carries loose thans: an ordinary transfer reads `Shade 3 ×3`
  with the valve on or off (section 6). In an order that carries loose thans every line reads
  B + t, a bales-only line too (`Shade 9 · 1B`, spec 3.2), not `×1`.
- **The quantity screen.** Chips in rows of 7 (spec 3.1 draws `[0t] … [All 6t]` on one row),
  not 5. The bale row ends with the figure (`2B`), the than row with `All 6t`, as 3.1 draws them.
  `0B` / `0t` carry no ✓. The one-kind form has no `Chosen:` line (its chip adds at once) and no
  `All N` chip (`✅ Everything` is that). When the request already holds some of the shade, the
  screen adds `Already in this transfer: 1B + 3t`.
- **The cart door** asks with ❌ Cancel only; a stray ⬅ Back changes nothing. A cart line the
  store holds nothing of is named on the destination screen (`⚠️ Not in Kano office any more,
  left out: …`); when nothing of the cart is left, the design list opens.
- **The typed line** reads `⚠️ 832 is two bales here — pick it in the tile` among the skipped
  lines; the number is not loaded.
- Not in this step: the 📋 Transfers / My Tasks row labels (`transferRow`, step 4).

### Step 3, part A — the warehouse person (19-Dec-2026)

Built as section 5h step 3 for the warehouse person: `startDispatchPicker` decides the mode as 5g
says (a row that carries loose thans always; a row marked `unitMode: 'bt'` while the valve is on;
else today's picker, untouched) and opens `startDispatchPickerBt`, which loads per line the
complete and opened bales from `transferUnits.holdingOf` on EVERY row, the typed pins and the
holds of a waiting bale switch. The picker screen (spec 3.3, word for word), the opened-bale
screen (step `dispatch_open`), the search on complete and opened bales, the review before
dispatch, and `completeDispatch` handing v2 picks to the service; the seals of an admin dispatcher
(stock moves at once) and of a warehouse person (parked for an admin) print B + t, the total of
thans, the difference from the order and what was left out and why (`🚫 not loaded: …` for a
complete bale, `transferUnits.replayNotes` for loose thans). Tests:
`test/characterization/transferLoosePicker.test.js` (12). No existing test changed. The admin's
approval card, the view switch, the bale list and reconcile (part B) and the receiver (step 4) are
not touched: the admin approves a loose package on today's card.
Where the build differs from section 5, the build is right:

- **The header.** The five lines of 3.3, then, only when they apply: `📌 Ordered: 8801 · 8815 (3t)`,
  `⚠️ 8815 is not here` (`are` for several), `ℹ️ 8801 also holds other shades: it travels whole.`,
  `📦 page 1 of 2` / `🧵 page 1 of 2`, the no-number note, and the 🔒 line of a held bale
  (today's words). `Loaded: 0B + 0t` until something is loaded, then `qtyText`.
- **Rows.** `↩ Not now` and `❌ Decline` share one row (3.3 draws them so; 5d did not say).
  `◀ Prev line` sits under `➡ Next`, as today. Each list pages with the house `◀ Back` / `Next ▶`
  row directly under it (`trf:bl:cp:<n>`, `trf:bl:op:<n>`, `trf:bl:otp:<n>`).
- **Ticks.** A complete bale chip `⬜ / ✅ / 🔒`; `All N loose thans` and an opened bale `⬜ / ◪ /
  ✅` (◪ = some of it). A second tap unticks: a complete bale; an opened bale whose thans are all
  loaded; `All N loose thans` when every free loose than is loaded (else it loads the rest).
  A complete bale that holds two shades is listed under both lines; ticking it on one line takes
  it off the other (it travels once; a pick on two lines would be dropped as `twice`).
- **A held bale.** Drawn 🔒, never ticked by any tap (chip, opened-bale chip, its thans, Take all);
  `All N loose thans` skips it and the card's 🔒 line says which. The hold is read again at the tap,
  as today (`stillHeld`).
- **Auto-advance (D11)** after any tap that ADDED goods (chip, all loose, opened bale, than, Take
  all, a search result), when the line's complete bales and loose thans both equal its order; an
  untick never moves. From the opened-bale screen it closes the screen.
- **Taps on the wrong screen change nothing.** The grid's taps are taken only while the grid is on
  the card (`dispatch_pick`); the opened-bale screen takes only its own; a legacy picker takes none
  of the new ones and the new picker none of the legacy `t:` chips.
- **The opened-bale screen** prints a than as `#4 · 30y` (no `· 30y` when the yards are 0 or blank).
- **The review** (spec 3.3) uses the short reference; a line with nothing loaded reads
  `nothing loaded  ⚠️ ordered 1B`; the photo line of today closes it. The date reads `19-Dec-2026`.
  With nothing loaded at all it says `nothing loaded yet` and offers no Dispatch.
- **Seals.** The gate's seal reads `2B + 6t picked ✔`. After the photo, a load that carries loose
  thans, that the service trimmed, or that is more than the order, is sealed in B + t; a load of
  complete bales as picked keeps today's seal word for word (section 6). A refused B + t dispatch
  prints the service's reason and what it left out.
- **Search.** A complete bale is a checkbox; an opened bale is one row `⬜ 🧵 8803 · 4 thans ➡️`
  that opens its screen. The prompt reads `Loaded: …`, never `n/qty`.

### Step 3, part B — the admin (19-Dec-2026)

Built as section 5h step 3 for the admin. A load is *logged the new way* when its package waiting
for an admin is marked `mode: 'bt'` (or carries v2 picks), or, once on the road or settled, when
the row carries `units` (`transferFlow.loggedBt`); a legacy row keeps every card it had.

- **The dispatch approval card** (`buildAdminReviewCard`, spec 3.4) of a load that carries loose
  thans: today's three head lines, then the route with the LOAD in B + t, `Total thans:`, the
  customer and date lines (TRF-25), each line through `transferUnits.adminLines` from the STORED
  `pendingDispatch.dispatched`, `    ⚠️ ordered 2B + 6t` under a line that differs from its order,
  and what the park left out (`dropNotes(pendingDispatch.dropped)`). Keyboard: `✅ Approve dispatch`
  · `↩️ Send back`, then the view chip, then `📄 Dispatch doc` and `🧮 Reconcile dispatch doc` on one
  row (spec 3.4). A load of complete bales logged the new way keeps today's text word for word in
  the default view and gains only the view row. *(Corrected by the last check: an ordinary load —
  no loose thans, nothing beyond its order — has today's card with no view row.)*
- **The view switch** `trf:vw:<id>:<b|t|n>:<tok|->` (`handleViewSwitch`, `viewCardFor`):
  session-free, admins only on every tap, changes nothing. `viewCardFor` draws the card of the
  stage the transfer is at NOW: the dispatch approval card (its package token must match) or the
  settled card (token `-`); anything else, a wrong token, a re-logged or approved package →
  `This card is out of date — open the transfer again from 📋 Transfers.` and nothing is drawn.
  Step 4 adds the receipt cards as one more branch there. The tapped message is edited in place;
  its navigation row (the one with 📋 Transfers, whose ⬅ Back is `trf:list`, `abx:cat:transfers` or
  `myr:l:…`) is copied from the tapped keyboard, and only then are the reader's own rows
  (`purposeRows`) drawn again — a DM copy gains no rows. A view tap draws no reconcile marks.
- **The settled card** an admin opens (`settledCard`, used by `showActionCard`): a load logged
  the new way gets the view row; with loose thans (or in another view) the card adds
  `Total thans:` and the lines in that view. Anyone else, and a legacy row, reads today's card.
- **The approval answer** (`handleReviewApprove`) of a load that carries loose thans, that the
  replay trimmed, or that is more than the order: the admin's card reads `— approved by you,
  dispatched` with the lines in B + t (`btLoadLine`), `Total thans:`, the difference and what was
  left out; the warehouse person's message gains the same notes (with the instruction of 5c for
  loose thans left out). A load of complete bales as picked keeps today's words.
- **The bale list** (`balesChipRow`, `showBaleNumbers`, `buildBaleBreakdown` → `btBreakdown`) of a
  load that carries loose thans: gated on the rows moved (a load of loose thans alone has a list),
  chip `📦 4B + 19t — view all`, built from the stored lines: an admin reads the bale-numbers view
  with `Loose from:`; anyone else reads the complete bales' numbers and one line `19 loose thans
  (counted, no numbers)` (D6). `splitForMessages` continues a long `    Bales:` / `    Loose from:`
  line as `    Bales, continued: …`.
- **Reconcile** (on the approval card and on the bale list) reads the complete bales' numbers only
  (`pendingDispatch.bales` / `bales` are complete bales), draws its 🟢 marks on the bale-numbers
  view, and ends `19 loose thans are counted, not read from the document.`

Tests: `test/characterization/transferAdminViews.test.js` (12); `transferLargeLoad.test.js`
extended with 4 loose loads (40 lines × 2B + 30t, 40 lines × 30t, 12 lines × 21B + 30t, 3 lines),
each through the order, the picker, the review, the parked package, both admins' cards in all
three views and the approval, on the bot that keeps every refusal. No existing test changed.
*(Corrected by the review of the whole feature, pass A: the three large loads cannot be recorded —
a request's details are one sheet cell of at most 50,000 characters, and the test's fake sheet had
no limit and short ids. They are now refused at the dispatch in true words; see that review.)*
Where the build differs from section 5, the build is right:

- **`adminLines`** takes `esc` (the Markdown escape), `mark` (a reconcile's 🟢) and `loose: false`
  (no `Loose from:` for a reader who is not an admin). In view `t` a part that is zero is left out
  (`3 thans (3 loose)`, `5 thans (5 in 1 bale)`), as `totalLine` does; a list cut to zero reads
  `N bale(s)`.
- **A bale-numbers view that cannot hold one number a line** (40 long lines) is drawn as the
  default view with `Not every bale number is printed here: 📦 view all lists them.` and the 📦
  chip — never a card clipped by lines.
- **A reconcile on a load with loose thans** always redraws in the bale-numbers view (the marks are
  on numbers); on a load of complete bales it keeps today's card.
- The approval inbox and My Requests open the transfer through `showActionCard` as before; the
  callback registry line for `trf:vw` belongs in the root `CLAUDE.md`, outside this folder: not
  written here.

### Step 4, part A — the receiver and the receipt (19-Dec-2026)

Built as section 5h step 4 for the receiver and the receipt; the valve default stays 0 (part B
turns it on), and `transferRow`, `transferPurpose`, the reminder, the notices' own builders and
My Requests are not touched (part B). A row is *received the new way* when it carries `units` and
its order or load carries loose thans (`transferFlow.unitsBt`); every other row, a units row of
complete bales only included, keeps today's words on every receipt card (section 6).

- **The receiver's card** (`receiverCard`, spec 3.5 word for word): the route in B + t, `Total
  thans:` under it, each line through `dispatchedBlockBt` — ` • 3 - Gray · 2B (8801 ✅, 8802) + 6t
  🛂` (the complete numbers with their ✅ / 🛂 marks; the loose thans one count with the mark of
  their unit; never a loose than's bale number); a line that differs from its order ends with
  `  ⚠️ ordered 2B + 6t`, a line with nothing loaded reads `nothing loaded`. Where today's card
  says "short of stock" it prints `transferUnits.loadDiffLine` (only when the load differs). The
  part-delivery door shows while more than one unit is on the road and no number repeats
  (`unitsRepeat`, the service's rule). A waiting report is named `🛂 Receipt 1 (8801 + 🧵 Gray · 6
  loose) is with the admins …` outside any italic (a colour name may hold a Markdown character).
- **The part-delivery picker** (`showReceivePickerBt`): one chip per complete bale and one per
  line's loose thans (`transferUnits.receiptItems` / `unitLabel`; when two lines would read the
  same, the design and then `(line n)` are added), paged at 24, nothing ticked, a second tap
  unticks; the text lists what is on the road line by line; `✅ Confirm 1B + 6t of 4B + 19t
  arrived`, `Ticked: 1B + 6t of 4B + 19t`, the seal `1B + 6t ticked ✔` and the photo prompt
  `… of the 1B + 6t received now (8801 + 🧵 Gray · 6 loose) … the other 3B + 13t stay on the road`.
  The sentence under the list says a line's loose thans are one tick, ticked only when all of
  them are here (D8).
- **Every text that names a receipt** goes through `transferUnits` (`unitList` escaped →
  `unitWords`, `unitCounts` → `unitQty`, `fractionText`): `receiptLine` (`✅ 1/4B + 6/19t received ·
  🚚 3B + 13t still on the road (8802, 8805, 8830 + 🧵 Black · 4 loose …)`, and after a reject `✅
  1B + 6t received at Lagos · ↩ 3B + 13t returned to Kano office`), `reportsBlock`, the admins'
  receipt card (`receiptReviewCard`: head `· 4B + 19t`, `Total thans:`, `🟡 1/4B + 6/19t received ·
  🚚 3B + 13t still on the road`), its drill-down (`This delivery (1B + 6t):`, one line per complete
  bale and ` • 6 loose thans · 9031-C · 3 - Gray` per line of loose thans, `Already confirmed: …`,
  `After this: 2/4B + 6/19t received — …`), `announceReceipt`, `completeReceipt` (report seal and
  caption; the delivery's seal, caption and the dispatcher's `📦 This delivery:`; the closing seal
  `the goods are now live`), the shared label `receivedLabel` (`received ✅ (all 4B + 19t, in 2
  deliveries)`, `partly received 📦 (1/4B + 6/19t)`), `stateLabel`, `waitingLine` (`· 1/4B + 6/19t
  received`, `3B + 13t back at … · 1B + 6t kept at …`), the detail card (`Total thans:` and `📦
  Delivery 1: 1B + 6t · …`), and the ✅ Received prompt, the reject confirmation and its result
  (`❌ … rejected — 3B + 13t reverted to Kano office. 1B + 6t received earlier stay at Lagos.`).
  Photo captions (no parse mode) use `unitList` unescaped. The admins' mismatch warning was
  already worded by `mismatchWords` (step 1 review); it is now tested through the real receipt.
- **The view switch** on the admins' receipt card and on the receiver's card an ADMIN opens
  (`showActionCard` passes `admin`; the receiver's own copies never carry it): `viewCardFor` gains
  the in-transit stage. Its token is `transitTok` — `r<n>` while receipt n waits for the admins,
  else `i<units received>x<reports made>` — so a card drawn before a delivery was confirmed or a
  report was made or cancelled is out of date and can never bring back a ✅ Confirm of a settled
  receipt. In views `t` / `n` the lines are `btViewBody`'s (admins: `Loose from:`); view `b` is the
  receiver's block with its numbers and marks. A DM copy of the receipt card keeps its heading
  (`📥 Receipt 1 to confirm`, read from the tapped message's text) and its `🔎 View details` row.
- **The bale list on the road** needed no change (part B's `btBreakdown`): tested for the receiver
  (no opened bale's number) and for an admin (`Loose from:`).

Tests: `test/characterization/transferLooseReceipt.test.js` (11), on the bot that refuses what
Telegram refuses, every message, caption and button grepped for `/t#\d/`, the D6 check over
everything the receiver and the warehouse person are sent after the load is on the road. No
existing test changed, none of the feature's own tests changed.
Where the build differs from section 5, the build is right:

- **The receipt card's default view** prints the receiver's block (complete numbers with ✅ / 🛂),
  not `adminLines`' view `b` (no numbers): on a receipt the admin checks numbers against the
  report. The other two views are the admin views of spec 3.4.
- **A part-delivery chip** carries the line's whole loose count; a line whose count is short is
  left unticked (D8) — the picker says so in one sentence; there is no per-than receipt.
- **`(line n)`**: `unitLabel` adds the line number when design and colour still read the same
  (two lines of one design with the same colour name); spec 3.5 named the design only.

### Step 4, part B — every list and label, the valve, the end-to-end runs (19-Dec-2026)

Built as section 5h step 4 for the lists and labels; the valve is ON. A row counts in B + t only
when its order or its load carries loose thans (`transferUnits.carriesLoose`); every other row, a
load of complete bales logged the new way included, keeps today's label and words (section 6).

- **The row** (`transferRow`): `label` / `dutyLabel` / `qty` read `4B + 19t` (the logged load once
  there is one, else the order — as the cards' head), and part-way through a receipt, or closed
  after a part delivery, the fraction `2/4B + 6/19t` (`receivedUnits`: the received units while some
  are here and some still to come; units the load never carried do not count). My Tasks' line reads
  `🚚 2/4B + 6/19t received — confirm the rest as it arrives`. **The legend**: `LEGEND` is kept
  word for word; `LEGEND_BT` (`B complete bales · t loose thans · 2/4B + 6/19t = received so far`) is
  printed only by a list that holds a transfer with loose thans (`legendFor(rows)`): the 🛂 inbox's
  transfers page. These follow without a change of their own: 📋 Transfers (its row buttons), My
  Tasks, My Requests (`transferWords` reads `transferRow.qty`), the reminder's stale notice and the
  late notice (`transferRow.label`). 📋 Transfers' text badge of a part delivery reads `📦 2/4B +
  6/19t received`.
- **The registry** (`approvalRegistry`): `transfer_stock` gains a one-line summary only for a
  transfer that carries loose thans (`KAN▸LAG · 4B + 19t · Customer A`); any other transfer returns
  '' and reads the generic line as before. No twin rule is declared (the default stands).
- **The words of progress** (`transferPurpose`): `progressOf` counts receipt UNITS
  (`transferUnits.unitsOf`: a legacy row's units are its bales, so its figures are the same) — a load
  of loose thans alone was never "dispatched" before, as it has no complete bale number; when the load
  carries loose thans it adds `toComeText` (`1B + 6t`, the key is absent otherwise, so a legacy
  row's progress object is unchanged), and `dueWords` then reads ` · 1B + 6t still to come · ⚠️ 2d
  late`. `shortSentLine` / `shortLoggedLine` of a load logged the new way that carries loose thans
  are worded from the difference with the order, more included: `⚠️ sent 3B + 19t of 4B + 19t
  ordered` / `⚠️ logged 2B + 8t of 2B + 9t ordered` (`btDiff`; '' when the load equals the order).
- **The reminder and the notices** (`transferReminder`, `transferNotice`) needed no code: they print
  through `transferRow.label`, `transferPurpose` and the flow's cards.
- **The valve**: `DEFAULTS.TRANSFER_LOOSE_THANS = 1`. A blank cell and a failed read mean on; `0`
  (or off / no / false) is off. The test harness keeps pinning it off for every test written before
  the feature (`installFakeIntent`).

Tests: `test/characterization/transferLooseEndToEnd.test.js` (5) runs the REAL
`inventoryRepository` and `stockEngine` over the fake sheet (only `sheetsClient` is fake) through the
real controller: a warehouse person's order of 2B + 6t and 3t loaded with one complete bale, all
loose thans of a line and two single thans of an opened bale, approved, a part delivery confirmed,
the rest — the Inventory cells of every row, the request's fields and the than left in the opened
bale (available at the source under its own number) checked after each step; the same with an admin
dispatching and a reject after a part delivery; section 6 — a store of complete bales only carried to
received with the valve on and off (the same cells after every step, the same text message by
message after Send, the same lists); a legacy row received with the valve on exactly as today; the
reminder, the stale notice, the late notice and the registry's line in B + t, with a name holding
`_ * [` and a backtick. `transferLargeLoad.test.js` gains 4 receipt runs of the loose loads (the
receiver's card, the part-delivery picker page by page, the admins' receipt card in its three views,
the lists, the closing) on the bot that keeps every refusal; its earlier cases are untouched.
`transferRow.test.js` +4, `transferPurpose.test.js` +2 (earlier cases untouched).
**Feature test changed:** `transferLooseValveOff.test.js` — its valve case now asserts the default 1
(blank and a failed read = on, 0 = off), because this step changes that default.
`settingsBlankCells.test.js`: the comment of the key's class only.
Where the build differs from section 5, the build is right:

- **The legend is not changed for every list**: today's `LEGEND` stays (a list of ordinary transfers
  reads as before, section 6); the B + t legend is printed only when the list holds a transfer with
  loose thans.
- **`shortLoggedLine` reads `logged`**, not `sent`: nothing has moved while a package waits for an
  admin (today's words say `bales logged`).
- **`progressOf` counts units for every row**: for a legacy row and a load of complete bales the
  units are the bale numbers, so the figures are the ones of before.
- **The registry gets an entry for `transfer_stock`** with a one-line summary only (the design said
  "no change"; the task asked for the summary): '' for any transfer without loose thans, so nothing
  changes for those.
- **A row closed after a part delivery** keeps its fraction (`❌ … 0/1B + 2/8t` on its label, `0/1B
  + 2/8t` in My Requests' rejected list), as `transferRow.label` did for a legacy row (`6/10B`).

### Review of step 1 (19-Dec-2026)

An independent review of step 1 (two reviewers, each finding attacked by a skeptic, then 143
planted faults of which 45 survived the tests) reproduced the faults below with probe scripts.
Each fix was first pinned by a test that failed on the step-1 code. Gates after the fixes: see the
commit.

**Found and fixed**

- **A receipt or a reject took the rows of the wrong bale** (major). A number unit was resolved to
  every remaining row whose number was equal after normalising, across every line: receiving `746`
  also received `0746` of the same load (two containers), silently. Now settle records per complete
  bale WHERE its rows sit in the load's id list (`dispatched[i].baleAt`, `[start, count]` parallel
  to `bales`, also in the parked package; no id is stored twice), and `uidsOfUnits` resolves a
  number through `baleAt` of every line whose `bales` hold the SAME literal text (`746` is not
  `0746`), a token through `thanUids`. Only a row with no `baleAt` falls back to the old number
  match (and its partial-receipt guard then reads `746` and `0746` as one). A row of a unit that no
  longer carries the unit's number is reported `stale` (unit and row id).
- **Rows left on the road with no warning** (major). The closing delivery now flips every remaining
  row id by id, as the legacy whole receipt does, and records the receive mismatch when a row was
  stale or did not flip. A part delivery flips only the ticked units' rows that still carry their
  number; a stale row stays on the road and the mismatch names its unit (the admins' warning is the
  existing `transfer.receive_mismatch` message, now worded in B + t with `number changed on the
  road: …`). A reject with nothing received sends every remaining row home by id (legacy); after a
  part delivery it sends home the remaining ids minus the rows the record gives a received unit,
  and a remaining unit that resolves no row records the reject mismatch. The mismatch record, the
  audit lines and the Postgres mirror of a units row count complete bales as `bales` and loose
  thans as `thans` / `counts`, never a token as a bale (receipt, part receipt, report, reject).
- **A bale complete again inside the dispatch window was opened** (minor). `transitionBales` gains a
  third opt-in check on its own read, `looseBales: [{key, store, uids}]`: a loose row whose bale is
  complete in that store on that read is not flipped and is returned in `completeAgain` (a third
  non-enumerable list). An expectation object may also carry `shade` (compared with `sameShade`)
  and `container`; `dispatchUnits` passes the line's shade and the container the row had on the
  plan's read. Settle words such a row `bale complete again`. With none of the options the write is
  byte for byte the write of before.
- **Wording of what was left out.** What the write dropped for a shared id reaches settle and reads
  `shared id` (a complete bale with such a row too). A v2 result's `conflicts` (printed by the
  existing readers as "taken by another transaction") holds only complete bales lost to another
  action (`gone`, `no longer complete`, `taken`), never `twice`, `not a bale number`, `not this
  shade` or `shared id`.
- **Data Health C14.** For a row (or a parked package, direct or for review) with `baleAt` /
  `looseFrom`, each id is checked against the number it must carry: a complete bale's id its own
  number, a line's loose id the numbers of that line's `looseFrom`
  (`transferUnits.expectedNumbersByUid`). A complete bale's row renumbered to an opened bale of the
  same load is found. Legacy rows are unchanged.
- **The Transactions row** is decided per delivery (section 6 corrected).
- **`utils/duplicateApprovals.js`** is back exactly as before the feature: the keys step 1 added
  also dropped other request types' fields (a sale's `docVerify.differs`) from the fingerprint, and
  brought nothing (a dispatched row already differs by its row ids and its date).
- **Tests for the planted faults that survived:** a failed admin replay keeps the parked package
  (write flips nothing; a switch between the two freezes), a park write that fails flips nothing,
  the first freeze stops before any id is written or parked, a package that cannot be told apart
  is not parked, the exact refusal when nothing resolves, an empty flip is never recorded as
  dispatched, the park after a throwing flip (kept when rows landed, taken off when nothing moved),
  the reject audit in B + t, a token only for lines with loose thans, `carriesLoose` over the
  dispatched lines, `not this shade` for a complete bale, the container and id rules of a legacy
  row pick, the store and design rules of a loose pick, the bale-number comparison of an object
  expectation, `uniqueUids` over the whole sheet, `wholeGroups` when an id left the bale and on its
  own, C14 with a parked package and with a token in `bales`, the "on the road" wording of an
  opened bale on two loose lines, the Transactions design of a one-line loose delivery.
- **Feature tests changed** (each because a fix changed what they assert): `transferUnits.test.js`
  (`uidsOfUnits` returns `stale` / `all` too; settle's line carries `baleAt`),
  `transferServiceLoose.test.js` (the loose expectation carries shade and container; the closing
  delivery of complete bales books 2 bales, not 4 thans).

**Left, and why**

- The pre-existing fault of a flip that throws after writing (section 7): it behaves the same for a
  legacy load and is older than this feature.
- Survivors judged equivalent or defence in depth by the review (`completeIn` on an empty key,
  `holdingOf`'s repeat guard, `uniqueAfterMint`'s legacy check, settle's group check, the qty-0
  skip behind the legacy guard, the complete-bale expectation's store and design, the empty-id
  guard, the put-back accounting, `requestNamesBale`'s three redundant sources): no test added.

### Review of the whole feature (19-Dec-2026)

A second independent review of the whole feature (four reviewers each followed by a skeptic, the
owner's case played end to end, 213 planted faults). Its findings were worked in passes; each fix
was first pinned by a test that failed on the code before it.

#### Pass A — the warehouse person's picker, the dispatch and the record

**Found and fixed**

- **A repeated or late tap landed on the NEXT line** (major, reproduced: a double tap of `All 3
  loose thans` on line 1 loaded line 2 unseen; a tap kept from line 1 ticked line 3). Auto-advance
  (D11) redraws the same message, and the grid's callbacks were bare positions. Every tap of the
  B + t picker now names the screen it was drawn for: `trf:bl:<verb>:<at>[:<n>]`, `<at>` = the
  line (`2`), the line and the opened bale (`2.5`) or the line and the search (`2s3`) — the grid's
  chips, `All N loose thans`, an opened bale's row and its ➡️, both lists' paging, `➡ Next` /
  `✅ Review`, `◀ Prev line`, 🔎 Search, the opened-bale screen, the search results and their
  `◀ Back to bales`. A tap whose `<at>` is not what is on screen changes nothing and is answered
  with a toast (`That line is done — you are on line 2 now.`, `… — the review is on screen now.`,
  `That screen is closed — use the card on screen.`, `Those results are out of date …`); an
  untagged picker tap reads `That card is out of date`. The check (`btTapToast`) runs before the
  tap is answered, so the toast is the tap's own answer; a grid ➡️ is taken only on the grid, a
  result's ➡️ only on its own results. Callbacks stay under 64 bytes (the longest is
  `trf:bl:ot:<line>.<bale>:<than>`). The legacy picker is unchanged byte for byte. Also: `▶
  Continue` of the busy-switch card from the search step now draws the grid WITH the grid's step
  (before, every grid tap was then dead — older than TRF-26; the legacy picker keeps its behaviour).
- **What was left out, in true words** (`transferUnits.replayNotes(dropped, {moment})`,
  `transferUnits.leftOutBales`, the flow's `dropNotes(dropped, cap, moment)`). A loose than `bale
  complete again` keeps spec 5c's instruction while the package waits (moment `review`), and after
  stock moved (moment `done`: an admin's own dispatch, the approval answer, the warehouse person's
  message at the approval) reads `Take them off the truck; to send them, raise a new transfer and
  pick 8803 as a complete bale.` — never "send the transfer back". `gone` / `taken` / `moved` /
  `shared id` read `They are not on this transfer: take them off the truck.`; `twice` prints
  nothing (it is recorded once). A complete bale left out reads `🚫 not recorded: 8802 (no longer
  complete). It is not on this transfer: take it off the truck, or send its thans in a new transfer
  as loose thans.` (any other reason: `… or send it again in a new transfer.`) instead of `🚫 not
  loaded:` with no instruction. A refused dispatch (moment `refused`) names only what and why: the
  refusal says what to do. The park seal's difference line reads `logged … of … ordered`
  (`loadDiffLine(aj, {verb:'logged'})`): nothing has moved. The warehouse person's park seal of a
  complete-bales-only load MORE than its order is now sealed in B + t with the difference (section
  6: only a load not more than its order keeps today's words), as the admin's seal already was.
  D6: the warehouse person's own message names a left-out than's bale number (the exception).
- **The size of the record** (minor, measured): a request is ONE ApprovalQueue cell, and Google
  refuses a cell over 50,000 characters. (a) The parked package keeps a loose pick as its row id
  and the number it named only (`{u, n}`; the replay finds it by the id, which is always real by
  then, and checks the number again); row, than and container were needed only before the id was
  real. (b) `transferService.recordTooLarge` measures, before anything is written or moved, the
  record as the park, the in-transit write and a received load would leave it
  (`approvalQueueRepository.actionJSONLength`, `ACTION_JSON_MAX`; room = the limit less 5,000 for
  deliveries, reports and documents) and refuses with `This load is too large to record in one
  transfer: 600 loose thans. Send at most about 380 loose thans in one transfer, and the rest in a
  second one.` (a load with complete bales: `21B + 30t (135 thans)` / `about N thans`) — never "try
  again". It runs on the warehouse person's park, on the admin's direct dispatch and again on the
  approval's replay. Measured with real-length ids (`BAL-YYYYMMDD-<n>-xxxx`): a park costs about
  105 characters a loose than and 40 a complete-bale than; a request records 330 loose thans on two
  lines, 240 on 40 lines (each line costs too), 12 lines of 2B + 18t, and refuses 420 on one line
  and 360 on 40 lines ("about" is the load's own cost a than, less a tenth); the legacy path is
  unchanged. *(Corrected by the last check: that check measured a received load it guessed at and
  refused ordinary loads of complete bales the bot carried before; it now measures only what the
  dispatch writes — see "Last check" below for the limits measured since.)* (c) `transferLargeLoad.test.js`'s loose cases run on a sheet that refuses a cell
  over 50,000 characters, with ids of real length: four loads are recorded and carried through the
  receipt; five (40 × 9t, 1 × 420t, 40 × (2B + 30t), 40 × 30t, 12 × (21B + 30t)) are refused at the dispatch with nothing
  written or moved. The legacy cases of that file are untouched.
- **`All N loose thans` with a held bale** names what one tap loads: `All 4 loose thans · 2 held`;
  every loose than held reads `🔒 🧵 6 loose thans held` (the 🔒 line says which bale and why).
- **A complete bale of two shades** loaded on one line is drawn `☑️ 📦 8850 · line 1` on the other
  line (and in the search results); a tap there changes nothing and says `8850 is loaded on line 1
  — untick it there first.` The opened-bale screen of a bale whose thans have two shades reads
  `🧵 Bale 8860 · 2 thans of 6 - Black left (4 in the bale)`.

**Tests** — `test/characterization/transferLoosePickerTaps.test.js` (24, every chip tapped by the
callback the drawn keyboard really carries, found by its label) and
`test/unit/services/transferUnitsLeftOut.test.js` (7). Seen failing before their fix: the two A1
replays, the old-bale-screen tap, the admin's dispatch with a bale no longer complete, the park seal
"logged" and its more-than-ordered seal, the three record-size tests, and the unit wording tests.
The tests the planted faults showed missing (S1–S13, S15, S16, S18): pages 2 of the complete bales,
of the opened bales and of their ➡️, `#26` of a 29-than bale; `All` after one than; a ◪ row; a
two-shade bale across two lines; a legacy row's than (ids minted at dispatch) moved; Review with
nothing loaded; a held bale from the search; grid taps on the search and the review; no
auto-advance after an untick; the typed order's header lines; the seals of a complete-bales-only
load (more, and a bale left out); no `not loaded` beside a loose than's own line. Each was checked
against its planted fault (29 faults, every one caught).
**Feature tests changed:** `transferLoosePicker.test.js` (the drawn callbacks carry the line; `All
4 loose thans · 2 held`; the park seal says `logged`; a gone than's words; its search test reaches
🔎 by the drawn button, which the test had tapped hand-built from the review), the fixture
(`transferLooseFixture.tapper` now taps the drawn callback for a picker tap, `untagged`),
`transferLargeLoad.test.js` (above), `transferAdminViews.test.js` (its split bale list parked
900B + 260t, a load the request's cell cannot hold — now refused; it parks 400 eight-digit bales
and 10t, which fit the cell and still need two messages).

**Left, and why**

- `toggleComplete` still takes a bale off another line: no tap reaches that path any more (the toast
  answers first); kept as a guard (planted fault F19 is now equivalent).
- The admin's approval card of a package of complete bales only (today's card) does not print a bale
  left out at the park: that card's layout is pass B's.
- A receipt or reject write is not measured: the dispatch refuses a load whose received record would
  not fit, with a margin; a load that is sent back and reported many times could still grow past it.
- `in store` on a line still counts a two-shade bale loaded on the other line (the chip says where
  it is).

#### Pass B — the order, the admin and the receiver

**Found and fixed** (each pinned first by a test that failed on the code before it)

- **B1 (major, reproduced): a load of complete bales MORE than its order was hidden on the admins'
  approval card** (` • Shade 9 ×2B (8830, 8831)`, no difference); the admin learnt of it only
  after ✅ Approve. One rule now, in one place: `transferUnits.loadInBt(aj)` = the load carries
  loose thans OR some line went beyond its order (`loadOverOrder`). Only a load with no loose thans
  that is at most its order keeps today's words (section 6). It decides the admins' approval card
  (`buildAdminReviewCard`), the approval answer, both seals (`completeDispatch`), the receiver's
  card, the admins' receipt card, the detail card and every receipt text (through the flow's
  `unitsBt` and `headOf`). Such a card reads ` • Shade 9 · 2B` / `    ⚠️ ordered 1B` (the
  approval card), ` • Shade 9 · 2B (8830, 8831)  ⚠️ ordered 1B` and `⚠️ The load differs from the
  order: sent 2B of 1B ordered` (the receiver). A load LESS than its order keeps today's card.
- **B2: reconcile on a load with loose thans** (`reconcileLoad`, `looseReconcileLines`). A number
  read from the document that is one of the load's opened bales (`openedBales` of the row or the
  package, `looseFrom` of its lines) is no longer `Doc-only`. An admin reads `On the document, the
  bales the loose thans came from: 8803, 8810` under `19 loose thans are counted, not read from the
  document.`; anyone else reads no such number (D6) and ONE sentence: `8 loose thans (counted, no
  numbers; not read from the document)`.
- **B3: the typed line.** With B + t, the typed numbers are grouped by `transferUnits.bKey` (spec
  5d): `746` and `0746` are one bale, counted once (an opened one: all its available thans, every
  spelling), named by the number first typed; a second spelling reads `ℹ️ 0746 is the same bale as
  746`. The preload card says one true line per case: `ℹ️ 8801 travels whole — the than part was
  ignored`, `ℹ️ 8803 is open — all its 4 thans go as loose thans (the than part was ignored)`;
  `📦 Bales:` lists the complete bales only (no line when there is none). `parseTypedTransfer`
  returns which numbers carried a than part (`suffixed`); a worded than part, which names no bale,
  reads `ℹ️ The than part of N number(s) was ignored`. The legacy card is unchanged.
- **B4: the Supply Request cart door.** A choice on the quantity screen is checked against a fresh
  read (`takeQtyBt`); when it no longer fits the screen is drawn again, and an ASKED line that holds
  nothing any more is left out and named (`dropAskedLine`): the next asked line, else the
  destination, else (nothing left) the design list with the reason above it. The same reason is
  printed above the design list when nothing of the cart is in the store from the start
  (`cartLeftOutNote`). A line whose only rows there carry no bale number reads `5500 · Shade 2 has
  only thans without a bale number in Kano office: a transfer does not offer them, left out`.
- **B5:** the quantity screen says three true figures once the request holds some of the shade
  (`Kano office holds 2B + 6t` / `Already in this transfer: 1B` / `Still free: 1B + 6t`); a shade
  chip cuts a long colour name, never its figure (`chipWithFigure`, 60 characters); a quantity chip
  of the OTHER mode (a legacy `trf:qty:` in a B + t wizard, a B + t chip in a legacy one) is
  answered `That card is out of date — use the one on screen.` and changes nothing; the confirm
  card, the typed preload card and the dispatcher's order card read `logs the actual goods` for an
  order with loose thans; the cancel reasons of a receipt of a load with loose thans read `📦 Report
  everything in one receipt` / `🔢 The goods do not match` (same order, same callbacks:
  `RECEIPT_CANCEL_REASONS_BT`); the part-delivery list and its chips follow the card above it (by
  design as the card groups them, line by line, a line's complete bales before its loose thans).
- **B6: speed.** `designHoldings` and `shadeHoldings` build the whole-sheet roster once and read
  each design's rows only (`holdingOf(rows, …, {roster})`); the warehouse person's picker
  (`startDispatchPickerBt`, also its per-bale count), the cart door and the write's
  "complete again" check (`inventoryRepository.transitionBales`, `completeOn(…, roster)`) build it
  once too. Measured on 40,000 rows and 200 designs: the design list 5.9 s → 0.45 s.
  `transferUnits._stats.rosterBuilds` counts the builds; a test holds every screen to at most 2.

**Tests** — `test/characterization/transferLooseOrderAdminReceiver.test.js` (20) and
`test/unit/services/transferPassB.test.js` (3). Seen failing before their fix: every B1, B2, B3,
B4 and B6 test, and B5's three figures, long name, other-mode toast, part-delivery order and cancel
reasons. B5's "goods" wording and the B7 tests (S14, S17, S19, S20, S21, S22, S23) each caught
their planted fault (10 faults planted, every one caught).
**Feature tests changed:** `typedTransferOpenedBale.test.js` (`📦 Bales: 8801` — opened bales are
no longer listed as bales; `logs the actual goods`), `transferLooseOrder.test.js` (the three
figures), `transferLooseReceipt.test.js` (the part-delivery list and chips in the card's order; the
cancel chip `📦 Report everything in one receipt`).

**Left, and why** — the items of section 7 marked "pass B"; lists (`transferRow`) still count a
complete-bales-only load beyond its order as `N bale(s)` / `2B` in today's form (a list row has
no room for the difference; the cards say it).

### Last check (19-Dec-2026)

A last independent check (one reviewer, probes on the real service and stock code, a skeptic on
each finding) found two major points and five smaller ones. Each fix was first pinned by a test
that failed on the code before it (`test/characterization/transferOrdinaryRecord.test.js`, 11
tests; 10 of them fail on the earlier code, the eleventh — the "about N" figure is one the same
check accepts — guards the new measure).

**Found and fixed**

- **R1 (major): ordinary loads were refused at dispatch.** With the valve on every order raised on
  the tile is marked `bt` and went through `dispatchUnits`, which recorded even a load of complete
  bales in the new, larger shape and measured it against a projection of a receipt in parts: loads
  the bot carried before (above about 138 bales of 5 thans) were refused. Now:
  (a) `transferUnits.ordinaryLoad(aj, dispatched)` — the one rule, the negation of `loadInBt`: the
  order carries no loose thans, the load carries none, and no line went beyond its order. For such
  a load `dispatchUnits` writes the SAME fields the legacy dispatch writes, in the same shape
  (`stage`, `bales`, `baleUids` in the order the write returned them, `dispatched:
  [{design, shade, requested, sent, bales}]`, `short`, `dispatchedAt`, `dispatchedOn`,
  `approvedBy`, `pendingDispatch: null`; no `units`, `openedBales`, `baleAt`, `baleThans`,
  `reqThans`, `thans`, `thanUids`, `looseFrom`, `differs`, `shadeName`). Its parked package keeps
  `bales`, `baleUids` and `dispatched` in today's shape plus `mode: 'bt'` and the v2 picks stored
  compactly (`transferUnits.compactPicks`: `{n:['8801','8802'], c:'Dec26'}` a line; `resolvePicks`
  reads both forms), and `dropped` only when something was left out. Everything after the dispatch
  runs today's code. The whole-bale checks of the flip itself (`wholeGroups`, `uniqueUids`, the
  locks, the replay rules) are unchanged for every load, and what was left out is still said in
  true words on the seals and, for a trimmed ordinary load, on the approval answer and the
  warehouse person's message (`dropNotes`, in place of "taken by another transaction"). The admins'
  approval card of such a package is today's card with no view row (`loggedBt` now also asks
  `loadInBt`). Proved on the real stock code: for the same picks the record after the dispatch
  (warehouse person + approval, and an admin's own dispatch), after a part receipt and after the
  closing receipt is equal key for key with the valve on and off (except `unitMode`, ids and
  times), and so are the Inventory cells.
  (b) `transferService.recordTooLarge` measures ONLY what this dispatch is about to write, exactly
  as it will be stored: the parked package (warehouse person); the park and the record on the road
  (an admin's own dispatch); the record on the road (the approval's replay). Room = the cell's
  50,000 less 1,000 for the fields written right after (the load photo's link, a reminder's stamp);
  it makes no guess about later receipts. Its "about N" is the load's own cost a than (the record
  with its per-item lists emptied is the fixed part), less a twentieth, rounded down to ten; a test
  sends a load of N and the same check accepts it.
- **R2:** 📋 Open transfers' text line printed the ORDER's count for a load of complete bales
  loaded beyond its order (`1 bale(s)` beside a `2B` button). `compactOf` now uses the load once it
  is logged, by the one rule (`loadInBt`).
- **R3:** the other admins' "approved & dispatched" notice of such a load did not say so. The
  notice's head (`shortCard`) and its difference line follow `loadInBt`; `transferPurpose.btDiff`
  words a load beyond its order too (`⚠️ sent 2B of 1B ordered`), and the line is added even on a
  transfer with no purpose line.
- **R4:** the typed line with the valve on printed the typed digits (`📦 Bales: 2`) where the legacy
  card prints the bale they stand for (`8802`), and worded a last-digits match as "the same bale".
  The card names the bale by its own number; a second spelling of one number reads `0746 is the
  same bale as 746`; digits read as the end of a longer number read `1 was read as bale 8801,
  already in this transfer`.
- **R5:** an admin's ✅ Approve of a package logged the new way of which nothing is left gave the
  old general toast. It now names what is gone and why (`transferUnits.leftOutBales` /
  `replayNotes`, moment `refused`) — in the alert when it fits Telegram's 200 characters, else in a
  message under the card — and says ↩️ Send back; the package stays and nothing moves.
- **R6:** sections 2 (D6, D7, D10), 3.4, 5d, 6 and 7 and BUSINESS_RULES rules 6c and 8 now say what
  the code does: the `Total thans:` line is on the full cards of a logged load that carries loose
  thans or went beyond its order, not on one-line notices, list rows or My Tasks; a colour name is
  printed on a transfer that carries loose thans, an ordinary one keeps `Shade 3`; an ordinary
  transfer keeps today's record, cards and capacity; the exceptions to "no bale number of a loose
  than"; a typed number is "two bales here" only when the SAME written number is in two containers.

**Measured limits** (probe on the real service and stock code, a sheet that refuses a cell over
50,000 characters, row ids of real length `BAL-YYYYMMDD-<number>-xxxx`, short design and colour
names, store stock, no customer). A warehouse person's park and an admin's own dispatch have the
same limit in every case.

| load | valve on | valve off (legacy) |
|---|---|---|
| ordinary, one line, bales of 5 thans | 315B (1,575 thans); 316B refused in words, nothing written ("about 1,490") | 321B (1,605 thans); 322B: the park write is refused by the sheet (warehouse person: an error; admin: "Nothing was moved … Try again") |
| ordinary, 20 lines, bales of 5 thans | 299B (1,495 thans) | 308B (1,540 thans) |
| loose thans only, one line | 441 thans; 444 refused ("about 420") | — |
| loose thans only, 10 lines | 423 thans; 426 refused ("about 400") | — |
| loose thans only, 40 lines | 369 thans; 372 refused ("about 350") | — |
| mixed, 2B + 6t a line | 39 lines (624 thans); 40 lines refused ("about 600") | — |

Why the ordinary limits are not exactly the same: the check keeps 1,000 characters for what is
written right after the dispatch (≈ 6 bales of 5 thans at ≈ 160 characters a bale), and the package
carries `mode: 'bt'` (13 characters) and its picks with the container once a line (≈ 17 characters a
line more than the legacy list of numbers). The legacy dispatch has no check: it writes until the
sheet refuses the cell. Long colour names and a customer cost a few characters a line more (in
`transferLargeLoad.test.js`, whose lines carry long colour names and a customer, 40 lines of 9 loose
thans are refused).

**Tests changed** (each because a fix changed what it asserts): `transferServiceLoose.test.js`
(a load of complete bales `746` / `0746` at its order is now an ordinary load with the legacy
record: the 746-is-not-0746 receipt runs on that and on a load beyond its order; the "units row
before baleAt" case uses the load beyond its order, which is a units row), `transferAdminViews.test.js`
(an ordinary package has no view row: its buttons equal the legacy package's), `transferLargeLoad.test.js`
(one line of 420 loose thans is now recorded; one line of 450 is refused in its place; the
receipt runs keep their four loads — a load of one receipt unit has no part delivery).

**Left, and why** (section 7): the receiver and the other admins are not told what an approval left
out; a load that passed at dispatch can still fail to be recorded at a later receipt after several
sent-back reports or many part deliveries (the closing write marks the request approved before the
record). Both are older than this feature and the same for a legacy load: a follow-up for the owner.

### Final narrow check (19-Dec-2026)

One more independent reviewer, with a skeptic, attacked the last commit alone: "with the feature
on, an ordinary transfer is recorded, received, rejected and shown as with the feature off".
Compared by probe on the real stock code and found EQUAL, feature on against off: an order of
three lines and three designs through a warehouse person's park and an admin's approval, and
through an admin's own dispatch, each received in one go, in three parts with the receipt gate off
and on (report, confirm, a report cancelled and made again), and rejected before and after a part
delivery; short lines and a line left empty; a bale sold whole before the dispatch and between the
park and the approval; a typed order whose numbers were loaded; one number on two designs; rows
with no id of their own; a transfer raised before the feature, or with the valve set to 0 after it
was raised; the records in parts (16 characters apart: the `unitMode` mark); the seals, the
approval card and the Transactions rows.

**Found and fixed** (each first pinned by a test that failed):

- **A complete bale written two ways on its rows** (major, reproduced: rows 1–2 `0746`, rows 3–5
  `746`). The new dispatch moves the whole bale (one bale by the bale key), but the last check's
  legacy record made the OLD receipt and reject find its rows by the text of the number: after a
  part delivery and a reject two rows stayed on the road, the transfer closed as rejected and
  nothing warned. An ordinary load keeps the legacy record only while every row of each complete
  bale carries the text the record names it by (`transferUnits.plainSpelling`); otherwise it is
  recorded by its row ids (the units record), where a unit resolves to its own rows.
- **Rule 4 on the new review** (reproduced). A typed order pinned `8801`; the warehouse person
  loaded `8802`: the old review says `order asked for 8801 — you are dispatching 8802 instead` /
  `Only dispatch a different bale if it is what is PHYSICALLY loaded.`, the new one said nothing.
  `pinWarnings` prints the same words on the new review, for complete pins (`… — not selected`
  when nothing stands in) and for an opened bale's pin (`order asked for loose thans of 8803 — you
  are loading from 8810 instead`).
- **A bale sold whole after it was picked** read `no longer complete`, with the advice to send its
  thans as loose thans. A complete bale with no than left in the source store is `gone`, and its
  words are `It is not on this transfer and no longer in the store's stock: take it off the truck.`

**Left, by design** (section 6 now says each): an opened bale is loose thans; one number in two
containers moves the picked container's bale only; a two-shade complete bale moves whole; an
ordinary load of 316 to 321 bales of 5 is refused in words where the old dispatch still wrote it
(the room kept for the fields written right after the dispatch).


### The Supply Request cart, read as a transfer (19-Dec-2026)

**The owner's word.** The report of the build named the one path where three counts met: the
Supply Request chip reads `2B + 6t`, the cart counts the same goods as `4B` (bale numbers, an
opened bale as one), the transfer as `2B + 6t`. "Fixing it means a change in the main controller.
I recommend yes." Owner, 19-Dec-2026: **"Go with the recommendation. Finish it and let me know so
I can go ahead."**

**What was found before building.** The cart is not the transfer's alone. ➡️ Checkout raises the
customer's `supply_request` from the same cart; its stored items are `{design, shade, shadeName,
quantity}` in packages, and its cards are drawn from them: the inbox / DM / reminder card in
`approvalCards.js`, and the Dispatch full details, "Supply request approved" and "New supply
assignment" cards in `approvalEvents.js`, a file that needs the owner's word. So the cart's own
lines, its Σ and the quantity card were left exactly as they are, and the fix was made where the
cart turns into a transfer. This is narrower than "the cart counts B + t", and the report to the
owner says so.

**Built** (sections 3.1, 5b, 5d, 5f, 6):

- `transferUnits.cartLineRead` / `cartRead`: the cart door's reading as two pure functions. The
  door (`startCartBt`) and the cart's own preview both call `readCart`, so they cannot disagree.
- `transferFlow.cartTransferButton`: for an admin the cart's button reads `🚚 Transfer as
  4B + 19t`, `… + 3 packages to choose`, `🚚 Transfer · 3 packages to choose`, `… · 1 line left
  out`; the plain `🚚 Transfer` when the transfer is exactly the cart's complete bales, when the
  feature is off, and when the stock cannot be read in two seconds. It may read the stock
  snapshot of the last minute (`inventoryRepository.recentAll`, read-only, new) instead of the
  sheet: the label never holds the cart card.
- `transferFlow.cartTransferText`: the "Transfer Cart" message in the transfer's words. It falls
  back to the text the controller always built when the feature is off, the cart is plain, the
  stock read takes over two seconds, or the text would be over 4,096 characters as Telegram shows
  it.
- Two rules of the door itself, in `cartRead`: one shade written two ways is one line; under a
  container filter a line is read only when the container and the whole store read it the same,
  else it is asked, and the asked screen says what the container holds.
- Controller: seven lines added and one changed, in three places (5f).

**Review 1** (three reviewers, a skeptic each, planted faults; on the first build): 12 findings,
all confirmed, none that moves stock or money. The door read 7,000 random carts exactly as before
the change, and the preview agreed with the door on 1,500. Introduced by the build and fixed: the
label counted LINES to choose where a reader takes packages (now packages, with the word);
`1 packages`; the cart's `B` and the transfer's `B` on one card with nothing between them (the
label now says `Transfer as …`); the left-out wording was not the door's own; the preview was
shown where the door would open the store list; a colour name that was not text; the cart card
waited on a sheet read (up to a minute on a refused read: now two seconds at most, and the
snapshot); a long cart made a message Telegram would refuse. Older, in the door, found on the way
and fixed in the shared reading: one shade spelled two ways was read twice (a transfer for 4B was
raised where the store held 2B + 6t), and a cart counted under a container filter was read on the
whole store (an opened bale of the container became a complete bale of another). Planted faults:
73, 63 caught; tests added for the 7 that could change an outcome.

**Review 2** (two reviewers, a skeptic each, planted faults; on the fixes): the door identical to
before on 7,000 random carts with no filter and no doubled shade, and on 3,000 with the feature
off; the merge checked against an independent computation on 6,000 carts and followed through to
Send; the container view is the Supply Request's own filter; the customer's path byte for byte
the same for an admin and an employee, with the same stored request. Six findings, all confirmed,
none major: (1) a line asked because of the container was asked on the whole store's figures with
no word about the container — the asked screen now says what the container holds; (2) the button
could read a stock snapshot taken before this process's own last write, for up to a minute (a
read overtaken by a write) — `recentAll` now refuses a snapshot whose read began before the last
write; (3) the label said nothing of a line left out — it does now; (4) the two-second limit
covered the stock read but not the colour-name lookups — one limit for the whole message; (5) in
the tests the button could read another stock than the door — the fixture closes that; (6) older,
NOT closed: a line added under one container and tapped after the filter was changed (section 6).
Planted faults: 113, 90 caught; of the 23 left, 16 cannot change an outcome (each reasoned), and
tests were added for the other 7 (the first colour name of a merged line, a "bare" line under a
view, the KIND comparison of the view rule, a store with nothing available, the shipped waiting
times, the length measured on the shown text). Those 7 and 12 faults planted in this round's
corrections were then planted again: 18 caught, 1 that cannot change an outcome.

**Review 3** (one reviewer on the corrections line by line, one playing the path end to end, a
skeptic each). Played on the real controller and a bot that refuses what Telegram refuses: the
owner's case from the cart to the sent transfer — the button, the Transfer Cart message, the
destination, the confirm card, the receipt, the dispatcher's card and the stored request all say
`4B + 19t`, the request holds no internal key; a cart filtered to a container with a line chosen
by chips; a cart with a line read, a line asked and a line gone; a cart with nothing left; the
feature off and an employee's Checkout, every bot call byte for byte what the code before the
cart fix sent. `getAll` returns and caches exactly as before; `cartRead` equal to the previous
build on 16,000 random runs. Five findings, all confirmed, none major: (1) the container
sentence was fixed at the tap and could quote stock that had since moved — it is read at every
draw now; (2) the two-second limit on the whole message cost the COUNTS when only a colour name
was slow (the message fell back to bale numbers while the button and the door said B + t) — the
names are now looked up in what is left of the wait and left out when late; (3) `choose bales and
thans` on a screen that offers one kind — the sentence names the kind; (4) the snapshot can still
be up to a minute old after a write of this process that landed while its answer was lost (the
writers drop the snapshot only once a write answered) — the comment says so; the label is a hint
and the door reads the sheet; (5) left as it is: the asked screen's title prints a shade with no
colour name as `3` where the cards print `Shade 3` (the title of every quantity screen, as the
shade chips above it). The 11 faults planted in these last corrections were all caught.

**Gates on the final code:** 5,416 tests pass (5,367 before the cart fix), smoke 614, lint 0
errors. Nothing of it has run on a phone, on live Telegram or on the live sheet.

**Known limits, each older than the fix and the same before it** (to be put to the owner with the
next step, section 7):

- The cart keeps no memory of the container each line was added under (section 6).
- A complete bale that holds two shades is one package under EACH shade in the Supply Request, so
  a cart that takes both shades counts it twice; the transfer counts it once per line it rides on,
  as the transfer's own cards do.
- The same bale number in two containers is one package to the Supply Request (it counts numbers)
  and two bales to a transfer (a bale is its number AND its container): "All" of such a shade is
  then a smaller quantity than the store holds, and is read as that many complete bales.
- The cart above the button still reads `Σ 10B`: packages, not complete bales.

### Joined with the live code of 19/20-Dec, and the final check (20-Dec-2026)

Before this build could go live, another session put six commits on `main` (`f6f9f246..fec4d2cf`:
APR-OLD an old request asks before it is approved, APR-NAME every approver by name, ADM-1 the
admins on Manage Users, FIX-DUPNOTE, FIX-USAGEDUR). Eight of their files are files of this build
too (`src/flows/transferFlow.js`, `src/flows/approvalsInboxFlow.js`, the controller,
`settingsRepository.js`, the controller harness, the blank-cells test, `CLAUDE.md`,
`docs/BUSINESS_RULES.md`). The session branch was joined with `main`: the two documents
conflicted (each side had added rows at the same place; both are kept) and every code file merged
by itself.

A clean merge of text proves nothing about meaning, so the join was checked three ways, each by an
independent checker on the code that would go live (`main` + this build, without the waiting
catalogue work), each finding attacked by a second one:

- **The join, hot spot by hot spot.** `withCloser` (APR-NAME) against this build's cards;
  `approverStamp` (this build adds no call to it); `auth.js` (ADM-1 moved code, `isAdmin` answers
  as before); the old-request question (APR-OLD leaves a transfer's own admin steps out by its own
  spec, and no transfer tap passes through `handleApprovalCallback`); the harness that switches
  that question off for older tests (no test of this build taps `approve:`, so nothing passes for
  that reason); the decided record in the inbox; the changed services this build does not call.
  **One point, minor, confirmed and closed with a test:** the admins' view switch (`trf:vw:`)
  redraws the card from the stored row, and on a CLOSED transfer whose closer is stored as a bare
  number it printed the number where the opened card printed the name. `handleViewSwitch` now
  looks the closer up as `showActionCard` does (one line; `transferAdminViews.test.js`, which
  fails without it).
- **The last corrections of the cart fix**, which had been checked by tests and planted faults
  only: read in full, probed on the unlabelled container, on failing colour-name lookups and on a
  name with Markdown marks. Nothing found.
- **The owner's case played once more**, on the real stock code and a bot that refuses what
  Telegram refuses, with the old-request question at its real default: the cart
  (`🚚 Transfer as 4B + 19t`) → the wizard → the warehouse person's load (nothing moves) → the
  admin's card and its three views → approve (exactly the 39 rows on the road) → a part delivery
  reported (nothing moves) → confirmed (16 thans in Lagos, 23 on the road) → the rest → received
  (39 in Lagos, no other row touched, no row added or removed); and the same with a reject after
  the part delivery (16 stay in Lagos, 23 back in Kano office). No message refused, no error. A
  second point (`Closed by <admin> + <receiver>` after such a reject) was refuted: it is the
  record of who released and who closed, older than this build. Not played: the Supply Request's
  own screens before the cart, and the customer and date steps (both are in the tests).

**Gates on the joined code:** 5,617 tests pass on the session branch (this build, the waiting
catalogue work and `main`) and 5,549 on `main` + this build alone; smoke 614, lint 0 errors on
both. Nothing has run on a phone, on live Telegram or on the live sheet.
