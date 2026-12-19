# TRF-26 — a transfer carries complete bales and loose thans

**Status:** signed off by the owner on 19-Dec-2026, being built on the session branch. Not deployed.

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
| D6 | **Loose thans are repacked and counted.** From the load onward no transfer card shows a bale number for a loose than, except the admin's "bale numbers" view. In the record each than keeps its own row and the number it was received under: history, statements and the movement ledger depend on it. |
| D7 | **The total of thans is the check figure.** Once a load is logged, every card that shows the load prints `Total thans: 39 (20 in 4 bales + 19 loose)`. |
| D8 | **The receiver** ticks complete bales by number and each line's loose thans as ONE unit with its count. A line whose count is short stays unticked and on the road. |
| D9 | **The admin's view switch.** One button on the admin's cards of a logged load cycles three views of the same load: bales + thans (default) → in thans → bale numbers. Admins only; it changes nothing. |
| D10 | **Colour names.** A line prints the catalogue colour when the design has one (`3 - Gray`), else `Shade 3` as today. The name is stored on the line when the order is raised. |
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
when an admin opens it from 🛂 Approvals or 📋 Transfers — once a load is logged. `🧮 Reconcile`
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

Written by the design pass (below, section 5a onward).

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
