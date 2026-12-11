# TRF-25: a transfer that says why, for whom and by when

**PROPOSAL ONLY (11-Dec-2026). Nothing is built. No file of the bot was changed.**

Owner, 11-Dec-2026:

> I want to polish a feature where a transfer request needs to be raised from
> one warehouse to another warehouse, citing the reason, like the customer is
> demanding the goods, and the selection of the quantity in each design and
> shade, it will be done through company employees, mentioning the customer who
> is already in the company's system(if not than added), with the expected
> supply date.
>
> Let me know if we already have such a thing in place. Otherwise, build a
> proposal before final implementation.

The page with today's screens and the proposed ones side by side:
https://claude.ai/artifact/T845F1Fskz8rxVtTKE66pB

The cards in this file are drawn by a prototype. Every part that does not
change comes from the bot's own helpers (`linesBlock`, `headOf`,
`waitingLine`, `dispatcherCard`, `shortCard`, `compactOf`, `detailCard`,
the row label, the My Requests row). The stock, the people and the customers
are made up. Nothing has run on a phone.

## 1. The answer: partly in place

Read from the code on 11-Dec-2026 by six readers, each fact with its file and
line. The screens marked "today" were captured by driving the real controller
offline.

| You asked for | In place | What the bot does today |
|---|---|---|
| A transfer request from one warehouse to another | Yes | 🚚 Transfer Stock (📦 Inventory, Move Stock). One request, action `transfer_stock`. It reserves nothing. The dispatcher logs the bales and sends a photo. When the dispatcher is not an admin, an admin approves the load. The receiver reports the arrival with a photo, and an admin confirms the receipt (`transferService.js` 185-259, rule 8). |
| Raised by company employees | Yes | The tile opens for any active user who has it (`transferFlow.start`, 2926-2938). So does the typed line `Transfer 832, 1186 to kano`. The requester is not limited to his own store. |
| The quantity of each design and shade | Partly | The tile takes ONE design and ONE shade per request (`showDest`, 231-235). Its quantity chips are 1, 2, 5, 10 and All: 3 or 7 bales cannot be asked (`QTY_CHIPS`, 83). Bales only. Several lines in one request exist only for admins (the 🚚 Transfer button on the Supply Request cart, controller 7229-7233 and 11466-11491, and Snap Sale's transfer door) and for anyone who types bale numbers. |
| The reason | No | A transfer carries no reason, note or purpose. |
| The customer | No | Nothing on a transfer names a customer. No field joins a transfer to an order or a supply request. |
| A customer who is not on the list is added | Not from a transfer | The one door exists (➕ Add Contact, with the short 🆕 Add Prospect path). Samples, Orders and the receipt upload open it from inside (CON-2). |
| The expected supply date | No | The only date on a transfer is the day the goods left, entered by the dispatcher (TRF-16, past days only). The reminders count days waited. Nothing measures a transfer against a target day (`transferReminder.js`). |

What a transfer stores today, in full:

```
{"action":"transfer_stock","from":"Lagos","to":"Kano office","lines":[{"design":"9006","shade":"3","qty":2}],"dispatcher":"d1","receiver":"r1","stage":"requested","idemKey":"1d072853-c6bf-4aa7-bda0-ffe2bc28e269"}
```

Two neighbours carry part of what you asked:

- **📦 Supply Request.** Store, then designs, shades and quantities in a cart,
  then the customer, who sold it, who will supply it, the payment and "Select
  supply date" (Today, Tomorrow, Mon, Fri, calendar). It asks one store to
  supply a customer. An employee may raise it only at the store(s) on his own
  Users row (controller 6109-6131). It moves nothing between warehouses and
  has no reason.
- **📝 Quick Order Entry.** A customer, one design, a quantity and a scheduled
  date, written to the Orders sheet, with a reminder the day before. No
  warehouse, no shade, no approval, no effect on stock.

So when a customer wants goods that sit in another store, an employee today
raises one transfer per design and shade by taps (or types the bale numbers),
with nothing on it to say why, for whom or by when. After the goods arrive the
supply is raised at the destination store.

## 2. The proposal

The same tile and the same request type. Five changes:

1. **Several designs and shades in one request**, from the tile, for everyone
   who has it.
2. **Every number up to 20 by tap**, not only 1, 2, 5 and 10.
3. **One new screen, "Who is it for?"** One tap gives the reason and the
   customer. The other choice is `🏬 Store stock, no customer`.
4. **One new screen, the expected supply date**, asked when the transfer is for
   a customer.
5. **The facts travel with the transfer**: two lines on every card it already
   sends, the requester's own view of his transfer, a late mark and one late
   notice, the words "on time" or "late" when it closes, and a proper row in
   📨 My Requests.

Taps, counted from the first screen of the tile, with one dispatcher and one
receiver:

| Case | Today | Proposed |
|---|---|---|
| One design and shade, for a customer on the list | 6 taps, and none of the three facts | 8 taps |
| Your example: two shades of one design, for a customer | 12 taps in two requests, and up to 4 more to reach the tile again | 11 taps, in one request |
| One design and shade, stock for the store | 6 taps | 7 taps |

## 3. The steps

Steps 1, 2, 3 and 6 are as today.

### Step 4. How many bales (changed)

Today:

```
🚚 9006 · 3
6 bale(s) available in Lagos.

How many bales to transfer?
[1] [2] [5] [All 6]
[⬅ Back] [❌ Cancel]
```

Proposed:

```
🚚 9006 · 3
6 bale(s) available in Lagos.

How many bales to transfer?
[1] [2] [3] [4] [5]
[All 6]
[⬅ Back] [❌ Cancel]
```

Every number from 1 to 20 that is below the stock, then 25, 30, 40, 50, 75 and
100, then `All N`. For a stock of 60:

```
[1] [2] [3] [4] [5]
[6] [7] [8] [9] [10]
[11] [12] [13] [14] [15]
[16] [17] [18] [19] [20]
[25] [30] [40] [50]
[All 60]
```

Bales only, as today. What this request already holds of the same design and
shade is taken off the number shown. For a number that has no chip (22, say):
add the same shade again, 20 and then 2 more. It joins its line.

### Step 5. The goods so far, and where to (changed)

Today:

```
🚚 2× 9006/3
From Lagos

To which warehouse?
[🏭 Kano office]
[⬅ Back] [❌ Cancel]
```

Proposed:

```
🚚 Transfer from Lagos · 7 bale(s)

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

To which warehouse?
[🏭 Kano office] [🏭 IDUMOTA]
[➕ Add more goods] [🗑 Remove a line]
[⬅ Back] [❌ Cancel]
```

- A destination tap continues. A one-line request costs no extra tap.
- `➕ Add more goods` opens the shades of the design just picked, as the Supply
  Request does, with `🎨 Another design`. A design with one shade or none opens
  the design list. The number beside a shade is what is still free.

```
🚚 9006 — pick a shade:
🛒 In this transfer · 3 bale(s)
 • 9006 · Shade 3 ×3
[3 (3 bls)] [5 (4 bls)]
[🎨 Another design]
[⬅ Back] [❌ Cancel]
```

- The same design and shade added again is added to its line, never above the
  stock. A line that carries typed bale numbers is never merged.
- `🗑 Remove a line` appears with two lines or more. One tap removes a line and
  returns to step 5:

```
🚚 Transfer from Lagos · 7 bale(s)

🗑 Tap the line to remove:
[9006 · Shade 3 ×3]
[9006 · Shade 5 ×2]
[44200 · Mixed ×2]
[⬅ Back]
```

- ⬅ Back from these two screens returns to step 5. ⬅ Back on step 5 itself
  undoes the last line: that line is taken out and its quantity is asked
  again. The source cannot change once a line exists.

### Step 7. Who is it for? (new)

```
🚚 Lagos → Kano office · 7 bale(s)

Who is it for?
Kano office customers · 🆕 not bought yet
[👤 Arewa Stores] [👤 City Fabrics]
[👤 Garki Textiles] [👤 Sample Buyer Ltd]
[👤 Tudun Traders] [👤 Zaria Cloth House]
[🆕 Northern Styles] [🆕 Unity Tailors]
[Next ▶]
[🌐 All customers] [❔ Not listed]
[🏬 Store stock, no customer]
[⬅ Back to goods] [❌ Cancel]
(page 1 of 3 · A–Z)
```

- **One tap gives the reason and the customer.** A customer tapped = "a
  customer asked for it". `🏬 Store stock, no customer` is the other reason.
  More reasons can be listed in the Settings sheet (`TRANSFER_REASONS`); each
  becomes a chip on this screen.
- **Which customers.** The customers of the store the goods go to: Customers
  column N names that store, or is empty. Buyers first, A to Z; `🆕` never
  bought, last. Eight a page, two a row, as the customer step of the Supply
  Request.
- **Picking stays inside rule 19.** An employee sees that list only when the
  destination is in his own area; his `🌐 All customers` is his area. An
  admin sees the destination's customers, and everyone behind `🌐 All
  customers`.
- **His own area** (the region of rule 19) is the stores on his Users row,
  and every store the Locations register puts in the same city as one of
  them. Stores of one city count as one area only once that register is
  filled (`scripts/seed-locations.js`, your open step of CRM-R1). Until
  then an employee's area is his own stores, and a Lagos employee raising a
  transfer to IDUMOTA gets the screen below. An employee with no store on his
  Users row sees no customer list.
- **A customer the employee may not see.** He taps `📨 Name later`. The
  customer is then named by a person on the transfer whose own area holds the
  destination (the receiver, as a rule), or by an admin (section 4).
- The request stores the customer's id and name. Nothing is typed.
- **Nothing checks the choice.** An employee can tap `🏬 Store stock, no
  customer` to pass the customer. The admins' notice then reads `🏬 Stock for
  the store`, so they see it.
- ⬅ Back returns to step 5. The dispatcher and the receiver are then asked
  again, as today's ⬅ Back from the confirm card does.

The same step for an employee whose area does not hold the destination. The
second line names the receiver only when he may name the customer; otherwise
it reads "An admin names the customer":

```
🚚 Lagos → Kano office · 7 bale(s)

Who is it for?
Kano office is outside your area: its customers are not shown. Tunde or an admin names the customer.
[📨 Name later]
[🏬 Store stock, no customer]
[⬅ Back to goods] [❌ Cancel]
```

### Step 8. The expected supply date (new)

```
📅 Expected supply date · Sample Buyer Ltd
The goods must be at Kano office by this day.
[📅 Today (11-Dec-2026)]
[📅 Tomorrow (12-Dec-2026)]
[📅 In 3 days (Mon 14-Dec-2026)]
[📅 In 1 week (Fri 18-Dec-2026)]
[🗓 Pick from calendar]
[⬅ Back] [❌ Cancel]
```

- Asked only when the transfer is for a customer. One tap.
- It is the day the customer expects the goods. The transfer is on time when
  every bale that was sent has reached the destination store by that day.
- Today, tomorrow, in 3 days and in 1 week, each on its own row with its date,
  or a calendar up to 60 days ahead (`TRANSFER_EXPECTED_MAX_DAYS`). No past
  day. A date typed in words is not read. Today stays on the list because a
  transfer inside one city can arrive the same day.
- For a customer who is not named yet, or still waiting for approval, the
  first line carries no name:

```
📅 Expected supply date
The goods must be at Kano office by this day.
[📅 Today (11-Dec-2026)]
[📅 Tomorrow (12-Dec-2026)]
[📅 In 3 days (Mon 14-Dec-2026)]
[📅 In 1 week (Fri 18-Dec-2026)]
[🗓 Pick from calendar]
[⬅ Back] [❌ Cancel]
```

- A transfer for store stock asks no date. Its confirm card (below) carries
  `📅 Add a date`, which opens this screen. ⬅ Back from it returns to the
  confirm card:

```
📅 Date for this transfer
The goods must be at Kano office by this day.
[📅 Today (11-Dec-2026)]
[📅 Tomorrow (12-Dec-2026)]
[📅 In 3 days (Mon 14-Dec-2026)]
[📅 In 1 week (Fri 18-Dec-2026)]
[🗓 Pick from calendar]
[⬅ Back] [❌ Cancel]
```

- Once a date is set, the button on the confirm card reads `📅 Change date`
  and this screen also carries `🗑 No date`:

```
📅 Date for this transfer
The goods must be at Kano office by this day.
Now: 18-Dec-2026
[📅 Today (11-Dec-2026)]
[📅 Tomorrow (12-Dec-2026)]
[📅 In 3 days (Mon 14-Dec-2026)]
[📅 In 1 week (Fri 18-Dec-2026)]
[🗓 Pick from calendar]
[🗑 No date]
[⬅ Back] [❌ Cancel]
```

### Step 9. Confirm and send (changed)

Today:

```
🚚 Confirm transfer — 2 bale(s)

  🧵 9006 · Shade 3 · ×2 bls

Lagos → Kano office
Dispatcher: Bello
Receiver: Tunde

This sends an ORDER — Bello logs the actual bales when dispatching; nothing is locked until then.
[✅ Send]
[⬅ Back] [❌ Cancel]
```

Proposed:

```
🚚 Confirm transfer · 7 bale(s)

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

Lagos → Kano office
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
Dispatcher: Bello
Receiver: Tunde

This sends an ORDER — Bello logs the actual bales when dispatching; nothing is locked until then.
[✅ Send]
[⬅ Back] [❌ Cancel]
```

⬅ Back returns to the date. For store stock it returns to step 7, with or
without a date. The other forms of this card. A customer to be named later:

```
🚚 Confirm transfer · 7 bale(s)

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

Lagos → Kano office
👤 For a customer · to be named
📅 Needed by 14-Dec-2026 · in 3d
Dispatcher: Bello
Receiver: Tunde

This sends an ORDER — Bello logs the actual bales when dispatching; nothing is locked until then.
[✅ Send]
[⬅ Back] [❌ Cancel]
```

A new customer, still waiting for approval:

```
🚚 Confirm transfer · 7 bale(s)

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

Lagos → Kano office
👤 For New Trader Ltd
🆕 New customer · waiting for approval
📅 Needed by 14-Dec-2026 · in 3d
Dispatcher: Bello
Receiver: Tunde

This sends an ORDER — Bello logs the actual bales when dispatching; nothing is locked until then.
[✅ Send]
[⬅ Back] [❌ Cancel]
```

Stock for the store, without a date and with one:

```
🚚 Confirm transfer · 7 bale(s)

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

Lagos → Kano office
🏬 Stock for the store
Dispatcher: Bello
Receiver: Tunde

This sends an ORDER — Bello logs the actual bales when dispatching; nothing is locked until then.
[✅ Send]
[📅 Add a date]
[⬅ Back] [❌ Cancel]
```

```
🚚 Confirm transfer · 7 bale(s)

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

Lagos → Kano office
🏬 Stock for the store
📅 Needed by 18-Dec-2026 · in 7d
Dispatcher: Bello
Receiver: Tunde

This sends an ORDER — Bello logs the actual bales when dispatching; nothing is locked until then.
[✅ Send]
[📅 Change date]
[⬅ Back] [❌ Cancel]
```

### The typed line and the admins' cart

`Transfer 832, 1186 to kano` and the 🚚 Transfer button on the Supply Request
cart keep their own first card. They then pass through steps 7 and 8 before
the confirm card, like the tile.

On these two doors the destination and confirm cards carry ❌ Cancel only
today (no ⬅ Back). The new steps go back among themselves: the confirm card
to the date, the date to the customers. The customer step has ❌ Cancel only.

## 4. The customer is not listed

`❔ Not listed` on step 7 opens:

```
👤 The customer is not listed

➕ New customer: add them now and carry on with the transfer. An admin approves the customer as usual.

📨 Name later: send the transfer now. The customer is named on it afterwards.
[➕ New customer] [📨 Name later]
[⬅ Back to customers]
```

### ➕ New customer (recommended; needs your word)

The one ➕ Add Contact door opens from inside the transfer, on the short
🆕 Add Prospect path (name, phone, business card, store): the transfer needs to
know who the customer is, not his credit terms. The door carries one line of
its own:

```
🆕 Add prospect
✓ Type: 🛒 Customer · no sale yet
🚚 Your transfer continues as soon as you submit this customer.

Enter the full name (reply in chat):
[⬅️ Back to transfer] [❌ Cancel]
```

- The name check, the freeze (`CUSTOMER_CREATION_ENABLED`), the store rule and
  the number of approving admins are the door's own. Nothing about the door
  changes for anyone else.
- ⬅️ Back and ❌ Cancel return to step 7 with nothing lost. A door opened from
  a transfer keeps the transfer's 30-minute life (today a held door falls back
  to five minutes; this is one of the controller lines).
- At ✅ Submit the usual customer request goes to the admins, and the transfer
  continues at the date step at once. The transfer stores the id of that
  request and the name as it was entered there, marked as waiting. It stores
  no customer.
- **The admin may decide before the transfer is sent.** So Send reads the
  outcome noted on the customer request once more: approved, and the transfer
  goes out with the customer; not approved, and it goes out with that mark
  and `👤 Name the customer` on the receipt; still waiting, as below. When
  that read fails, nothing is sent and the card says "try again".
- **The transfer may never be sent** (Cancel, or 30 minutes without a tap).
  The customer request then stands on its own, like any other. Its card to
  the admins says only that it was raised while preparing a transfer.

Until an admin decides, the dispatcher's card reads:

```
🚚 Transfer 11Dec·01 — please dispatch
⏳ With Bello to dispatch · raised by Amina · today
Lagos → Kano office · 7 bale(s)
👤 For New Trader Ltd
🆕 New customer · waiting for approval
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
Receiver: Tunde

Accepting logs the actual bales you send. A load photo/PDF is required to complete the dispatch.
[✅ Accept & dispatch] [❌ Decline]
```

and the admins' notice:

```
🚚 11Dec·01 requested ⏳ — awaiting dispatch — 7 bale(s) · Lagos → Kano office
👤 New Trader Ltd 🆕 · 📅 14-Dec · in 3d
⏳ With Bello to dispatch · raised by Amina · today
[🔍 View details]
```

- **Approved as a customer.** The same approval notes the new customer's id
  on the customer request and writes the id and the name onto the waiting
  transfer, found by the request's id. No card looks anything up when it is
  drawn. Cards already in a chat are not redrawn, so the people on the
  transfer get one line:

```
👤 11Dec·01: New Trader Ltd is now a customer
[🔍 View details]
```

- **Rejected, or filed as a Contact or under Network.** The same decision
  marks the transfer, and the people on it get one line with the way forward:

```
👤 11Dec·01: New Trader Ltd was not approved
[👤 Name the customer]
[🔍 View details]
```

- Every card drawn after that says so, until someone names another customer:

```
🚚 TR-20261211-001 — awaiting dispatch ⏳
⏳ With Bello to dispatch · raised by Amina · today
Lagos → Kano office · 7 bale(s)
👤 For New Trader Ltd
⚠️ Not approved as a customer
📅 Needed by 14-Dec-2026 · in 3d
Dispatcher: Bello · Receiver: Tunde

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
[👤 Name the customer]
[📅 Change date]
[◀ Less]
```

- A customer is never matched by name.
- **A name that already exists.** The door refuses it, as today ("Go back and
  pick them from the customer list"). Inside a transfer the refusal carries
  the way forward for a customer who is not in the employee's list:

```
⚠️ New Trader Ltd already exists — CUST-0107.
Not in your list? Tap 📨 Name later: an admin names them.
[📨 Name later]
[⬅ Back to customers]
```

This needs two things from you. First, about 40 lines in 11 places of the main
controller file, where the door lives (an estimate; section 11 lists the
places). Second, one sentence added to rule 12: a transfer may show a customer
who is waiting for approval, always read from that customer's own request.

### 📨 Name later (no protected file)

The transfer goes out as "for a customer, to be named".

**Who can name the customer.** `👤 Name the customer` opens the customer list
of step 7 for the person who taps it, by rule 19. The button is drawn for
every admin, and for the requester and the receiver when the destination is
in their own area (step 7). So a customer of the destination's area can be
named by the store's own people. Any other customer is named by an admin. The
dispatcher cannot name.

They are asked at Send. The requester on his receipt:

```
✅ Transfer 11Dec·01 sent
Lagos → Kano office · 7 bale(s)
👤 For a customer · to be named
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

⏳ Waiting for Bello to dispatch.
[👤 Name the customer]
[🔍 View details]
[🏠 Back to menu]
```

A requester whose area does not hold the destination gets the same receipt
without the button. Its last line names the receiver only when he may name
the customer; otherwise it reads "An admin names the customer":

```
✅ Transfer 11Dec·01 sent
Lagos → Kano office · 7 bale(s)
👤 For a customer · to be named
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

⏳ Waiting for Bello to dispatch.
Tunde at Kano office or an admin names the customer.
[🔍 View details]
[🏠 Back to menu]
```

Every line that carries `👤 Name the customer` shows the button only to a
reader who may name. The dispatcher's copy has none.

Every admin on the notice they get, and the receiver on his (section 5):

```
🚚 11Dec·01 requested ⏳ — awaiting dispatch — 7 bale(s) · Lagos → Kano office
👤 customer to be named · 📅 14-Dec · in 3d
⏳ With Bello to dispatch · raised by Amina · today
[👤 Name the customer]
[🔍 View details]
```

A tap on a customer asks once, because the name cannot be changed afterwards:

```
👤 Name Sample Buyer Ltd as the customer of 11Dec·01?
It cannot be changed afterwards.
[✅ Yes, name]
[⬅ Back]
```

Then everyone on the transfer gets one line:

```
👤 11Dec·01 is for Sample Buyer Ltd · named by Tunde
[🔍 View details]
```

- Nobody is chased for the name. It is asked at Send, and again on the late
  notice (section 6) and the received notice, which carry the same line and
  the same button:

```
🚚 11Dec·01 received ✅ — 7 bale(s) · Lagos → Kano office
👤 customer to be named · 📅 14-Dec · ✅ on time
✅ Received by Tunde · 13-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[👤 Name the customer]
[🔍 View details]
```

- The button stays on the transfer's own view until a customer is named, also
  after the goods have arrived. Then it is only a record.

```
🚚 TR-20261211-001 — awaiting dispatch ⏳
⏳ With Bello to dispatch · raised by Amina · today
Lagos → Kano office · 7 bale(s)
👤 For a customer · to be named
📅 Needed by 14-Dec-2026 · in 3d
Dispatcher: Bello · Receiver: Tunde

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
[👤 Name the customer]
[📅 Change date]
[◀ Less]
```

Name later is part of the design either way: it serves a customer the
employee may not see, and an employee who is not sure yet. Without your word
for the controller, step 7 shows `📨 Name later` in place of `❔ Not listed`:
the employee adds the customer through ➕ Add Contact as today, and the
customer is named on the transfer afterwards.

### Not recommended: wait for the approval

Samples, Orders and the receipt upload wait for the admin's approval of the
new customer and then continue (CON-2). That wait lives in the bot's memory
for five minutes (see section 13). A transfer with several lines would
usually be lost.

## 5. After Send: what each person sees

**The dispatcher.** Today:

```
🚚 Transfer 11Dec·01 — please dispatch
⏳ With Bello to dispatch · raised by Amina · today
Lagos → Kano office · 7 bale(s)
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
Receiver: Tunde

Accepting logs the actual bales you send. A load photo/PDF is required to complete the dispatch.
[✅ Accept & dispatch] [❌ Decline]
```

Proposed, two new lines under the route:

```
🚚 Transfer 11Dec·01 — please dispatch
⏳ With Bello to dispatch · raised by Amina · today
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
Receiver: Tunde

Accepting logs the actual bales you send. A load photo/PDF is required to complete the dispatch.
[✅ Accept & dispatch] [❌ Decline]
```

**Every admin.** Today:

```
🚚 11Dec·01 requested ⏳ — awaiting dispatch — 7 bale(s) · Lagos → Kano office
⏳ With Bello to dispatch · raised by Amina · today
[🔍 View details]
```

Proposed, one short line:

```
🚚 11Dec·01 requested ⏳ — awaiting dispatch — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
⏳ With Bello to dispatch · raised by Amina · today
[🔍 View details]
```

Stock for the store:

```
🚚 11Dec·01 requested ⏳ — awaiting dispatch — 7 bale(s) · Lagos → Kano office
🏬 Stock for the store
⏳ With Bello to dispatch · raised by Amina · today
[🔍 View details]
```

**The requester.** Today his receipt has one button, 🏠 Back to menu. Who can
open a transfer's card from 📋 Transfers depends on the stage: while it waits
for dispatch, the dispatcher and the admins; on the road, the receiver and
the admins. Anyone else is answered "This card is for the assigned person
only" (`transferFlow.js` 2821-2825). While an admin reviews a dispatch the
list opens a status card for anyone. A settled transfer leaves the list; a
button on an older list message still opens its card for anyone. So the
requester cannot open his own transfer while it waits for dispatch or is on
the road. He gets `🔍 View details` only on the notices that reach him after
a dispatch or a decline. Proposed, the two lines and one button from the
start:

```
✅ Transfer 11Dec·01 sent
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

⏳ Waiting for Bello to dispatch.
[🔍 View details]
[🏠 Back to menu]
```

`🔍 View details` opens the transfer's own view, the card the admins open
today. The requester reaches the same view from 📨 My Requests at every stage,
and from his own row in 📋 Transfers while the transfer is open. He acts on
nothing there, with two exceptions: the date, and a customer that is still to
be named (section 4).

```
🚚 TR-20261211-001 — awaiting dispatch ⏳
⏳ With Bello to dispatch · raised by Amina · today
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
Dispatcher: Bello · Receiver: Tunde

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
[📅 Change date]
[◀ Less]
```

`📅 Change date` opens the date screen of step 8 while the transfer is open:
for the requester until the day has passed, for an admin at any time. Everyone
on the transfer gets one line:

```
📅 11Dec·01 now needed by 18-Dec-2026 (was 14-Dec) · Amina
[🔍 View details]
```

**The receiver (new).** Today the receiving store hears nothing until the
goods are dispatched. When a transfer is for a customer, named or still to be
named, and the receiver is not the requester, he gets one notice at Send:

```
🚚 11Dec·01 is coming to Kano office — 7 bale(s) from Lagos
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
⏳ With Bello to dispatch · raised by Amina · today

Nothing to do yet. Your card with ✅ Received comes when the dispatch is recorded.
[🔍 View details]
```

**Later cards.** The admins' dispatch-review card, the receiver's card, the
receipt-review card and every notice carry the same lines. Each of these
builds its own text, so each is its own edit (section 12).

**📋 Transfers and My Tasks.** The chips do not change (your ruling of
22-Sep-2026). The waiting line that is already under each row gains a customer
mark and the date: `· 👤 by 14-Dec`, or `· 👤 ⚠️ 2d late`. It never carries
the name. No line is added; with a long name of the holder the line can still
wrap on a phone. Today:

```
🚚 Open transfers

11Dec·01 7 bale(s) · 9006 Cashmere, 44200 Senator · Lagos → Kano office — ⏳ awaiting dispatch
   waiting on Bello · today
[11Dec·01 · 🔴 LAG▸KAN · 7B]
[🏠 Back to menu]
```

Proposed:

```
🚚 Open transfers

11Dec·01 7 bale(s) · 9006 Cashmere, 44200 Senator · Lagos → Kano office — ⏳ awaiting dispatch
   waiting on Bello · today · 👤 by 14-Dec
[11Dec·01 · 🔴 LAG▸KAN · 7B]
[🏠 Back to menu]
```

**📨 My Requests.** Today every transfer reads the same:

```
📨 My Requests · ⏳ Waiting

1. Transfer stock
    R-TR20 · 3h · ⏳ with the dispatcher
[1]
```

Proposed:

```
📨 My Requests · ⏳ Waiting

1. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd
    11Dec·01 · 3h · ⏳ with the dispatcher
[1]
```

Its number opens the transfer's own view. The status card that says "Waiting
on approval · 0 of 1 signed" and offers 🔔 Remind approvers (refused for a
transfer today) is no longer shown for a transfer.

**When the load is dispatched short.** Today the dispatcher and the receiver
are told (`⚠️ Partially dispatched`), and the lines show `2/3 ⚠️ short` behind
View details. The requester's notice does not say it:

```
🚚 11Dec·01 approved & dispatched 🚚 — 2 bale(s) · Lagos → Kano office
🚚 With Tunde to confirm arrival · today
[🔍 View details]
```

Proposed, so that he knows whom to tell:

```
🚚 11Dec·01 approved & dispatched 🚚 — 2 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
⚠️ 2 of 3 bales sent · 1 not sent
🚚 With Tunde to confirm arrival · today
[🔍 View details]
```

**When the goods arrive.** The notice goes to the people who are told today,
and to the receiver. It names the customer, says whether the goods were on
time, and says that nothing is held. Today:

```
🚚 11Dec·01 received ✅ — 7 bale(s) · Lagos → Kano office
✅ Received by Tunde · 13-Dec-2026
[🔍 View details]
```

Proposed:

```
🚚 11Dec·01 received ✅ — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time
✅ Received by Tunde · 13-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

The same line when the last bale came two days after the date:

```
👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 2d late
```

A load that was dispatched short keeps its short line to the end:

```
🚚 11Dec·01 received ✅ — 2 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time
⚠️ 2 of 3 bales sent · 1 not sent
✅ Received by Tunde · 13-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

The day of arrival is the day of the last receipt report that stood (a
cancelled report does not count) when the receipt gate is on, else the day of
the last receipt, else the day the transfer was closed, in Lagos time. The
word itself is not stored.

**Who sees the customer's name.** The requester, the dispatcher, the receiver
and the admins, whatever their area: the name is on the transfer for them.
This is an exception to rule 19 (decision 3e). Anyone else who meets the
transfer sees `👤 For a customer` and the date: the line in 📋 Transfers, and
the status cards a list button opens for anyone (a dispatch under review, a
settled transfer). The card that refuses a second order has its own line
(section 7).

## 6. Late

Before dispatch a transfer is late when its day has passed (Lagos time). A
dispatch that waits for an admin's approval has moved nothing and counts as
not dispatched. After dispatch the transfer is late while at least one
dispatched bale has neither been received nor reported received. A receipt
report that waits for an admin's confirmation counts as arrived; a report
that was cancelled does not. A bale that was asked for and never sent is not
waited for: it shows as short (section 5).

- The date line ends `· ⚠️ 2d late`. With part of the load received:
  `· 3 of 7 still to come · ⚠️ 2d late`. It is worked out when a card is
  drawn. Lateness itself is not stored.

```
⏰ Reminder — this transfer is still waiting
🚚 Transfer 11Dec·01 — please dispatch
⏳ With Bello to dispatch · raised by Amina · 5d waiting
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · ⚠️ 2d late
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
Receiver: Tunde

Accepting logs the actual bales you send. A load photo/PDF is required to complete the dispatch.
[✅ Accept & dispatch] [❌ Decline]
```

- **One notice, once per transfer**, at the first hourly check after the day
  has passed. It goes to the requester and to every admin, whatever the stage,
  also while the transfer waits on an admin. The check runs every hour by
  itself; it does not depend on the reminder setting, and it looks at every
  open transfer, not only the ten oldest.

```
⚠️ 11Dec·01 · 🔴 LAG▸KAN · 7B is late
👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 2d late
⏳ With Bello to dispatch · raised by Amina · 5d waiting
[🔍 View details]
```

- `🔍 View details` opens for the requester too.
- With a customer still to be named, the same notice carries the button:

```
⚠️ 11Dec·01 · 🔴 LAG▸KAN · 7B is late
👤 customer to be named · 📅 14-Dec · ⚠️ 2d late
⏳ With Bello to dispatch · raised by Amina · 5d waiting
[👤 Name the customer]
[🔍 View details]
```

- That the notice went out is kept in the Postgres transfer events
  (`late_told`), so a restart does not repeat it. Without a database it may
  repeat once after a restart.
- A date that was moved (section 5) is measured from the new day. A transfer
  that was already told late is not told again.
- The holder's own reminder keeps its pace (Settings `REMINDER_HOURS_ADMIN`,
  else `APPROVAL_REMINDER_HOURS`: every 6 hours unless the sheet says
  otherwise). Its card carries the late mark.
- The stale notice (`TRANSFER_STALE_DAYS`) is unchanged.
- When the transfer closes, the date line ends with `✅ on time` or
  `⚠️ 2d late` (section 5).

## 7. The same goods twice (your ruling of 22-Sep-2026)

Today one load is the route and the design, shade and quantity lines, whoever
raised it (TRF-20). While one is open, anyone who sends the same load again is
refused. Only an admin may send a second order knowingly ("Send anyway"); it
is marked ⧉ on its chip and on the admins' notice. All of that stays.

The card that refuses now also says for whom and by when the open transfer is:

```
⚠️ This load is already open — 11Dec·01
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
⏳ With Bello to dispatch · raised by Amina · today

Sending again would create a second order for the same load. Ask Amina or an admin.
[⬅ Back] [❌ Cancel]
```

- `📋 Open` is drawn on this card for the people on that transfer (its
  requester, its dispatcher, its receiver) and the admins, and it opens the
  transfer's own view, the card `🔍 View details` opens. Today it is drawn
  for everyone, and while the open transfer waits for dispatch or is on the
  road it answers "This card is for the assigned person only" to whoever is
  not the person whose move it is (section 5).
- For anyone else the last line says whom to ask: the requester of the open
  transfer or an admin. When the reader is that requester, it says "Ask an
  admin".
- **The name on this card.** The people on the open transfer and the admins
  see it, as on every card. So does a person who picked that same customer
  himself, as here. Anyone else reads `👤 For another customer`:

```
⚠️ This load is already open — 11Dec·01
Lagos → Kano office · 7 bale(s)
👤 For another customer
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
⏳ With Bello to dispatch · raised by Amina · today

Sending again would create a second order for the same load. Ask Amina or an admin.
[⬅ Back] [❌ Cancel]
```

- When the open transfer's customer is not named yet:

```
⚠️ This load is already open — 11Dec·01
Lagos → Kano office · 7 bale(s)
👤 For a customer · to be named
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
⏳ With Bello to dispatch · raised by Amina · today

Its customer is not named yet. Ask Amina or an admin.
[⬅ Back] [❌ Cancel]
```

- With several open orders of the same goods, the card shows the one that
  refuses: the order for the same customer when there is one, else the
  oldest order that refuses, else the oldest.

### Decision 2: the same goods for another customer

With customers on transfers this case becomes ordinary: two customers of one
store ask for 5 bales of the same design in the same week. The second employee
is refused, and he will be tempted to change the quantity to get through.

- **(a) As today.** He asks an admin, who raises the order himself and taps
  Send anyway.
- **(b) Recommended.** The employee may send the second order himself when
  his order names a customer on the list, every open order of those goods
  names a customer on the list, and none of them is his customer. It is
  marked ⧉ as an admin's is today, the dispatcher's card says so, and every
  admin is told. "On the list" means an active customer of the Customers
  sheet at the moment of Send.

What (b) does not check: the customer he taps. An employee who is refused can
tap another customer and get through. The order then carries that customer's
name and the ⧉ mark in front of every admin. (b) is never open against stock
for the store, a transfer with no reason on it, a customer who is not named
yet, or a new customer still waiting for approval or not approved.

With (b), the employee who asks for another customer sees:

```
⚠️ This load is already open — 11Dec·01
Lagos → Kano office · 7 bale(s)
👤 For another customer
📅 Needed by 14-Dec-2026 · in 3d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
⏳ With Bello to dispatch · raised by Amina · today

Yours is for Arewa Stores. A second order is marked ⧉ and the admins are told.
[⧉ Send as a second order]
[⬅ Back] [❌ Cancel]
```

His receipt, and the dispatcher's card of that second order:

```
✅ Transfer 11Dec·02 sent
⧉ Second order · same goods as 11Dec·01
Lagos → Kano office · 7 bale(s)
👤 For customer Arewa Stores
📅 Needed by 15-Dec-2026 · in 4d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2

⏳ Waiting for Bello to dispatch.
[🔍 View details]
[🏠 Back to menu]
```

```
🚚 Transfer 11Dec·02 — please dispatch
⧉ Second order · same goods as 11Dec·01
⏳ With Bello to dispatch · raised by Chidi · today
Lagos → Kano office · 7 bale(s)
👤 For customer Arewa Stores
📅 Needed by 15-Dec-2026 · in 4d
🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
Receiver: Tunde

Accepting logs the actual bales you send. A load photo/PDF is required to complete the dispatch.
[✅ Accept & dispatch] [❌ Decline]
```

The admins' notice, and its chip `11Dec·02 · ⧉🔴 LAG▸KAN · 7B`:

```
🚚 11Dec·02 requested ⏳ — awaiting dispatch · ⧉ second order, same goods as 11Dec·01 — 7 bale(s) · Lagos → Kano office
👤 Arewa Stores · 📅 15-Dec · in 4d
⏳ With Bello to dispatch · raised by Chidi · today
[🔍 View details]
```

The words on that notice change for every marked order. Today an admin's
"Send anyway" reads (Ngozi is an admin):

```
🚚 11Dec·02 requested ⏳ — awaiting dispatch · ⧉ sent anyway, duplicate of 11Dec·01 — 7 bale(s) · Lagos → Kano office
⏳ With Bello to dispatch · raised by Ngozi · today
[🔍 View details]
```

| Already open, the same goods and route | The new one is for | Today | With (b) |
|---|---|---|---|
| An order for customer X | the same customer X | Refused | Refused |
| An order for customer X | another customer on the list | Refused | The employee may send a second order ⧉ |
| An order for customer X | store stock, or a customer not named yet, waiting for approval or not approved | Refused | Refused |
| Stock for the store, or a transfer with no reason on it (raised before the build, with the valve off, or by Snap Sale's door) | anything | Refused | Refused |
| A customer not named yet, waiting for approval, not approved, or removed from the list since | anything | Refused | Refused |
| Several open orders | anything | Refused | Every open order is looked at. One "Refused" above refuses |

In every "Refused" case an admin may send a second order ⧉, as today. The ⧉
mark names the oldest open order of those goods.

What (b) changes in the build:

- The Send guard reads every open transfer of the same goods and route. Today
  it looks at the oldest only (`transferGhosts.findIdenticalOpen`).
- The rule is decided in the service, inside the exclusive section that finds
  the open transfers. Today the flow drops the request of anyone who is not an
  admin before the service sees it (`transferFlow.js` 313) and draws the
  button for admins only (381).
- The ghost finder: a marked second order must never make another order a
  ghost. Today it does (section 13, point 3). One condition and its test in
  `transferGhosts.findGhosts`. One side effect: an original that really was
  abandoned, and for which an admin knowingly sent a second order, is then
  no longer listed as a ghost, and `scripts/decline-ghost-transfers.js` no
  longer declines it. It shows in the STALE section of
  `scripts/list-ghost-transfers.js` (14 days, or `--days`), and the admins'
  stale notice reaches it after `TRANSFER_STALE_DAYS`, as today.
- The dispatcher's card and the requester's receipt of a marked order gain
  their line. The admins' notice changes its words, and so does the line
  `scripts/list-ghost-transfers.js` prints for a marked row. The audit line
  records what the transfer is for and who sent the second order.
- Not touched: the load key, the Postgres copy's hash and its index of one
  open row per load. A row marked ⧉ is already outside that index
  (`duplicate_of IS NULL`, migration 003).

Rule 21 (the same thing is not raised twice) is not changed: two orders for
two different customers are not the same thing. The 22-Sep row gains one
sentence. D8 (do different typed bale numbers make two orders different
loads) is a ruling of the same kind and is still open.

## 8. What does not change

- A request reserves nothing. The dispatcher ticks every bale himself. The
  photos. The admin's approval of a non-admin's dispatch. Receipts in several
  deliveries. The receipt gate. The cancel of a receipt.
- Who may raise a transfer, and between which warehouses.
- The row chips (`11Dec·01 · 🔴 LAG▸KAN · 7B`) and the references.
- The pace of the reminders and the stale rule.
- No sheet, no column, no action code. Who approves what does not change.
- One load is still the route and the goods. Only who may send a marked
  second order changes, and only with decision 2 (b).
- Transfers already open show no new line and finish as they are. A line is
  printed only when the request carries the fact.
- A decline and a reject are shown and told as today.
- Snap Sale's admins-only "this is a transfer" door, which creates and
  dispatches at once from a bill: nothing is asked there.

## 9. Decided here; say if you want it different

Five more defaults are in section 10, decision 3, because they are yours to
rule on.

1. **Store stock asks no date.** It can carry one.
2. **The late notice goes out once**, not at every reminder round.
3. **The receiver is told at Send** when the transfer is for a customer.
4. **Nothing is typed**: no typed reason, no typed customer search, no typed
   quantity.
5. **Two reasons to start with**: a customer asked, and stock for the store.
6. **After Send.** The date can be moved while the transfer is open: by the
   requester until the day has passed, by an admin at any time. So a
   requester cannot wipe out a late mark. The customer cannot be changed;
   only a customer that is not named yet, or was not approved, can be named.
   For a wrong customer: ask the dispatcher or an admin to decline the
   transfer, then raise it again. After dispatch it stays. With decision 2
   (b), raising it again before the decline would make a second order.
7. **Who names a customer later**: every admin, and the requester and the
   receiver when the destination is in their own area. One confirm, because
   it cannot be changed. Nobody is chased.
8. **The requester can open his own transfer** at every stage. Today he
   cannot while it waits for dispatch or is on the road.
9. **Nothing checks "store stock".** An employee can choose it to pass the
   customer step. The admins' notice shows `🏬 Stock for the store`.
10. **A short dispatch is told to the requester too.** Today it is not.
11. **The store of a customer added from a transfer** follows the door's own
    rule: a one-store employee's own store, otherwise the store he picks. Say
    if it should always be the transfer's destination (that changes rule 19).
12. **A valve.** Settings `TRANSFER_PURPOSE_STEPS` = 0 puts the tile back to
    today's steps. Transfers that already carry a customer or a date keep
    their lines and their late notice.

## 10. Your decisions

1. **The new customer.** May `➕ New customer` open the Add Contact door inside
   the transfer? It needs about 40 lines in the main controller file and one
   sentence in rule 12 (section 4). Recommended: yes. Without it, the transfer
   is sent first and the customer is named on it afterwards.
2. **The same goods for another customer.** (a) as today: the employee is
   refused and an admin sends the second order. (b) the employee may send it
   himself, marked ⧉, when his order and every open order of those goods
   each name a customer on the list, and none of them is his customer.
   Recommended: (b). It changes your rule of 22-Sep-2026, and it does not
   check the customer he taps (section 7).
3. **Five defaults. Say if any is wrong.**
   - (a) **The date** is the day the customer expects the goods. The transfer
     is on time when every bale that was sent has reached the destination
     store by that day. The bot does not follow the customer's own supply
     afterwards: that is the supply raised at the destination store.
   - (b) **Nothing is kept aside for the customer**, before or after arrival
     (rule 8). The received notice says so. A hold belongs with the hold
     proposal that waits for your go (HLD-1).
   - (c) **Bales only**, as every transfer today. No loose thans.
   - (d) **📋 Transfers and My Tasks**: the waiting line under each row gains
     a customer mark and the date. The chips stay as you ruled on 22-Sep.
   - (e) **The customer's name on the transfer** is shown to the requester,
     the dispatcher, the receiver and the admins, whatever their area. That
     is an exception to rule 19, which gains one sentence. Picking a customer
     stays inside rule 19, and stores of one city count as one area only once
     the Locations register is filled (step 7). Say the word and a person of
     another area sees only `👤 For a customer`.
4. **Your go** to build it as described.

## 11. What a build touches

| File | Change | Your word |
|---|---|---|
| `src/flows/transferFlow.js` | The cart on step 5, the quantity chips, steps 7 and 8, the confirm card, the lines on every card, the receiver's notice, the requester's view of his own transfer, `👤 Name the customer`, `📅 Change date`, the short mark on the requester's notice, the list's waiting line, the card that refuses a second order, the Back map | free |
| `src/services/transferService.js` | The request keeps the new facts; one function that names the customer or moves the date. With decision 2 (b): the Send guard reads every open order of the same goods and decides who may send a second one | free |
| `src/services/transferGhosts.js` | Only with decision 2 (b): a marked second order never makes another order a ghost. The script that declines ghosts is not edited, but it then leaves such an original alone | free |
| `src/services/transferReminder.js` | The late notice, once, in its own hourly pass over every open transfer | free |
| `src/utils/dateCalendar.js` | A future mode, off unless asked for, with its own callback names. Six other flows and the date-range helper use it and stay as they are | free |
| `src/repositories/settingsRepository.js` | Three defaults, each with its class in the blank-cell test | free |
| `src/services/approvalRegistry.js`, `myRequests.js`, `myRequestsFlow.js`, `approvalProgress.js` | A transfer's own row and reference in 📨 My Requests; its number opens the transfer's view | free |
| `src/services/inventoryService.js`, `approvalCards.js` | The approval or the refusal of the new customer notes the outcome on the customer request and writes it onto the waiting transfer; the customer request's card says it was raised while preparing a transfer | free |
| A new small sender, bound once in `server.js` | The one line to the people on a transfer when its new customer is decided. The code that approves holds no bot; the admins' notice is bound the same way since AUD-D2. `approvalEvents.js` is not needed for it | free |
| `scripts/list-ghost-transfers.js` | Only with decision 2 (b): the words it prints for a marked row | free |
| `src/repositories/transfersPgRepository.js` | A read of the `late_told` event (the file can only write events today) | free |
| `src/controllers/telegramController.js` | About 40 lines in 11 places (an estimate), only for `➕ New customer` inside the transfer: (1) the list of held flows; (2) the picker that returns to step 7; (3) the way from the transfer's button into the door; (4) the door's start on the short path, with the transfer's session life; (5) the return to the held flow; (6) the hold sentence; (7) the order of the name step's branches; (8) the refusal of a name that exists; (9) the Back handler; (10) the admin summary line; (11) the Submit branch | **yes** |
| `src/events/approvalEvents.js`, `src/risk/evaluate.js` | Not touched | |
| The load key, the Postgres load hash and its index | Not touched | |
| Sheets, columns, action codes, approval rules | None | |

- **Tests.** 13 characterization files drive the wizard through quantity,
  destination and Send and change in the same commit. Two unit files change
  (the Postgres transfer copy, the Settings blank cells), and the ghost
  finder's with decision 2 (b). The door's tests change for decision 1. New
  tests cover each new screen.
- **Guides.** The transfer request guide and the partial receipt guide copy
  card texts by hand and are rebuilt.
- **Settings.** `TRANSFER_PURPOSE_STEPS` (1), `TRANSFER_REASONS` (blank),
  `TRANSFER_EXPECTED_MAX_DAYS` (60). `transfer_flow` joins
  `FLOW_CLEANUP_HEAVY_TYPES`.
- **Storage.** On the transfer's own ApprovalQueue row: `purpose`,
  `customer`, `customerId`, `customerRequestId`, `expectedOn`. The Postgres
  copy stores the whole row already.
- **Rules.** Rule 8 gains a paragraph: a transfer says why, for whom and by
  when, and still reserves nothing. Rule 12 gains the sentence of decision 1.
  The 22-Sep row gains the sentence of decision 2 (b). Rule 19 gains the
  sentence of decision 3 (e).

## 12. What a build must respect

From the code map and the reviews (section 15).

- **Escape every name.** The cards are legacy Markdown. A customer name or a
  reason with `_` or `*` makes Telegram refuse the card, and the dispatcher's
  card is sent best-effort: the order would never reach him. One helper prints
  the lines everywhere, with a test that uses such a name.
- **The name is printed for the requester, the dispatcher, the receiver and
  the admins**, and on the card that refuses a second order also for a person
  who picked that same customer. The same helper is told who is reading on
  every path:
  the list, the status card of a dispatch under review and the settled card
  (both open for anyone who has the list), and the card that refuses a second
  order (section 7 says who reads the name there).
- **Each card is its own edit.** `headOf` is used by 15 texts (cards,
  receipts and the sealed messages after each step). `shortCard`,
  `buildAdminReviewCard`, `receiptReviewCard`, the list and My Tasks build
  their own text. The card builders read nothing: every fact they print is on
  the transfer's own row.
- **Who may tap what is checked at the tap.** `🔍 View details` has no check
  today: it opens for whoever holds the button. `👤 Name the customer` and
  `📅 Change date` check the person on every tap, and the customer list they
  open follows rule 19 for that person. A person who was offered as receiver
  only because nobody is attached to the store may have another area: the
  button is drawn by his area, not by his seat.
- **An area needs the Locations register.** A store with no city there is in
  no region (`customerRegion.regionMap`). For such a store the Supply
  Request's `🌐 All customers` falls back to the store itself today
  (controller 11556-11568), and that store is one of his own. This step falls
  back in the same spirit: to the stores on the person's own Users row.
- **The second order (decision 2 b).** The service decides, over every open
  transfer of the same goods, inside the same exclusive section. The flow
  only asks. A retry by its idempotency key finds its own row first, as today.
- **A new customer decided around Send.** The decision is noted on the
  customer request first, in its own details: the request is marked approved
  only later, so its status says nothing yet. Then the waiting transfers are
  looked for, under the same lock the Send uses. The Send reads that note
  inside the lock, never the status. A note that cannot be written stops the
  approval, and the admin approves again. So a decision just before or just
  after Send is not lost.
- **The Back map.** A step that is not in `stepBack`'s map goes to the source
  screen. Each new step needs its entry: the confirm card to the date, and
  for store stock to step 7; the date to the customers (the page kept), or to
  the confirm card when it was opened from there; the customers to step 5;
  step 5 to the quantity of the last line, which is taken out;
  the add-more and the remove-a-line screen to step 5. On the typed line and
  the cart (`cartOrigin`) the new steps go back among themselves and no
  further. The card that refuses a second order keeps its own ⬅ Back to the
  confirm card on every door.
- **`showDest` overwrites the lines** whenever a design is set. The cart
  clears the picked design once its line is stored.
- **The count available** takes off what the request already holds.
- **Callback names.** `trf:dd`, `trf:dm` and `trf:dq` belong to the departure
  date and are swallowed outside its step. The handler matches several names
  by prefix (`trf:dg`, `trf:rc:`, `trf:bl:`, `trf:rp:`). New names are checked
  against every existing one. A customer chip carries an index, never a name.
- **One Telegram message.** No transfer card has a length guard today. A
  request is capped at 40 lines, with a message.
- **The session.** The draft lives in memory for 30 minutes from the last tap.
  A restart loses it, as today. The door keeps that life (today a held door
  falls back to five minutes).
- **`createTransferRequest` copies a fixed list of fields.** The new ones are
  optional, so Snap Sale's direct call and old rows keep working.
- **The day of arrival** has three sources, in this order: the last receipt
  report that was confirmed or still waits (never a cancelled one), the last
  receipt, the closing time of the row converted to the Lagos day. A transfer
  received in one delivery with the receipt gate off has only the third.
- **A sheet that cannot be read is not an empty list.** The customer step
  shows a retry, never "no customers".

## 13. Found on the way

Older than this proposal. None of it is changed here unless you say so.

1. **A new customer added from a sample, an order or a receipt upload.** The
   person is told the flow "resumes automatically once an admin approves the
   new customer". The paused flow is kept in the bot's memory for five
   minutes. When the admin takes longer, or the bot restarts, nothing resumes
   (`sessionStore.js` 17; controller 8768-8777; `approvalEvents.js`
   3078-3085). Read from the code, not seen live.
2. **The requester cannot open his own transfer while it waits for dispatch
   or is on the road.** At those two stages only the person whose move it is
   and the admins can open a transfer's card (`transferFlow.js` 2821-2825).
   So `📋 Open` on the card that refuses a second order (the button at 380,
   "Open the existing one instead" at 387) answers "This card is for the
   assigned person only" to most employees. Sections 5 and 7 fix this as part
   of the build.
3. **A second order sent knowingly turns the first into a "ghost".** When an
   admin's "Send anyway" order is dispatched or received before the original,
   the ghost finder lists the ORIGINAL as a ghost (`transferGhosts.js`
   95-105), and `scripts/decline-ghost-transfers.js --commit` would decline
   it. Reproduced on the real function on 11-Dec-2026 with two made-up rows.
   Read the dry-run list before `--commit` (your step 2 of TRF-20). It is
   fixed with decision 2 (b); say the word and it is fixed on its own.
4. **The requester is not told when a load is dispatched short.** His notice
   reads "approved & dispatched" with the number sent and no mark
   (`transferFlow.js` 919). Section 5 fixes this as part of the build.
5. **📨 My Requests shows every transfer the same**: `Transfer stock` and the
   reference `R-TR20`. Its status card says "Waiting on approval · 0 of 1
   signed" and offers 🔔 Remind approvers, which is refused for a transfer.
   Section 5 fixes this as part of the build.
6. **The transfer reminder** runs every 6 hours unless the Settings sheet says
   otherwise (`REMINDER_HOURS_ADMIN`, else `APPROVAL_REMINDER_HOURS`), not
   hourly, and covers the 10 oldest open transfers per round.
   The 📋 list counts waiting days from the day the transfer was raised; the
   cards count from the day its stage began. The two can disagree.
7. **The 🚚 Transfer button on the Supply Request cart is for admins only**,
   while the tile and the typed line are open to every employee who has them.
8. **The staff guide for transfers** shows a destination card the tile does not
   draw (`scripts/build-transfer-request-guide.py`, the card of "Way B").
9. **The Supply Request's Mon and Fri date chips** never mean today: on a
   Monday, Mon is next week's Monday. The chip prints the date.

## 14. Considered and not proposed

- **A separate "Why?" screen** before the customer. One more tap for the same
  facts. It was the first draft.
- **What a transfer is for as part of the load's identity**: two customers
  would be two different loads, with no mark. It changes the load key, the
  Postgres copy's hash, the ghost lists and the parity check, and nobody is
  told. It was the second draft.
- **The employee's second order also against store stock or an older
  transfer.** One tap on any customer would then pass the guard with no
  second customer in sight. It was the third draft.
- **The date chips as Send buttons.** One tap fewer. A wrong tap would send
  the order, and the confirm card could not show the date before sending.
- **The destination preset** to a one-store employee's own store. One tap
  fewer. The bot would choose for him.
- **A stepper** for the quantity (−1, +1, +5). More taps for the small
  numbers that are asked most.
- **The customer or the date on the row chip.** Against your ruling of
  22-Sep-2026.
- **A typed reason or a typed customer search.** Each needs a line in the
  controller, and you asked for less typing.
- **"Top buyers of these designs" first.** It reads sold stock at every draw.
  The customer picker reads the Customers sheet alone (CUS-3).
- **A reminder to name the customer.** It is asked at Send and said again on
  the late and the received notice.
- **Changing the customer after Send.** A wrong customer is declined and
  raised again before dispatch.
- **Opening the Supply Request cart's Transfer button to employees.** The tile
  now does several lines for everyone.
- **A one-tap Supply Request from the received notice**, and **a "raise again"
  chip after a decline** that keeps the lines, the customer and the date. Both
  are later steps; the first changes the main controller.

## 15. How it was checked

- **Six readers** mapped the code, each fact with its file and line: how a
  transfer is created, every place that shows or reminds about one, the
  customer pickers and the one door, the date pickers and the reason inputs,
  the neighbouring features and your locked decisions, the tests and guides.
- **Today's screens** were captured by driving the real controller offline.
- **Two designers worked blind**: they saw the facts, never the draft. Both
  arrived at the same tile, the same request type, the facts on the request's
  own row, the lines on the cards, the chips unchanged, and lateness worked
  out when a card is drawn.
- **Three critics attacked the first draft** (your rules, the code, the people
  who use it). A second reviewer tried to refute each finding. 38 findings: 11
  major, 22 minor, 5 small. 33 confirmed, 5 plausible, none refuted, and 12
  further points from the second reviewers.
- **What changed because of them.** The first draft showed a destination's
  customers to an employee of another region: against rule 19 (step 7). It
  matched a new customer by name: against rule 12 (section 4). It counted 9
  taps and left out your own several-shade case (section 2). It asked the
  reason on its own screen (section 14). It told admins "once" on the card and
  "every round" in the text (section 6). It told the requester to raise a
  supply he often cannot raise (section 5).
- **A second check of the corrected proposal**, by three reviewers, each
  finding again tried by a second one. Are the first-round points closed: 36
  closed, 14 partly, 1 dropped on purpose. Is every statement about the bot
  true: 61 statements, 53 true, 7 inexact, 1 false. Does it read and work for
  you and your staff: 15 findings. In all 33 findings: 2 major, 18 minor, 13
  small. 32 confirmed, 1 plausible, none refuted, and 6 further points.
- **What changed because of the second check.** The requester could not open
  the card that carried `👤 Name the customer`, and "decline and raise again"
  was something only the dispatcher or an admin can do (sections 4, 5 and 9).
  The duplicate rule could not be built as it was written, and it would have
  changed the Postgres copy (section 14). The date now has one meaning, and a
  closed transfer says whether it was on time (step 8, section 5).
- **A third, narrow check of what had changed**, by two reviewers and a
  second reviewer for each. 29 findings: 5 major, 18 minor, 6 small. 25
  confirmed, 4 plausible, none refuted.
- **What changed because of the third check.** The employee's second order
  was open against store stock and older transfers, and was compared with the
  oldest open order only: it is now limited to named, different customers and
  looks at every open order (section 7). A second order sent knowingly turns
  the first into a "ghost" in today's bot (section 13). Showing the name
  across regions is now called what it is, an exception to rule 19 (decision
  3e). The receiver names a customer only inside his own region (section 4).
  The requester is told of a short dispatch (section 5). The main screens
  that were described and not drawn are drawn.
- **A fourth check of those corrections**, again by two reviewers and a
  second reviewer for each. 26 findings: 2 major, 17 minor, 7 small. 22
  confirmed, 2 plausible, 2 refuted, and 2 further points.
- **What changed because of the fourth check.** A region exists only for a
  store that has a city in the Locations register: the proposal now says what
  an employee's area is without it (step 7). An admin who decided a new
  customer before the transfer was sent was not seen by the transfer: Send
  now reads the customer request (section 4). A load dispatched short no
  longer closes as plainly "on time" (section 5). Naming a customer later
  asks once (section 4). The requester moves the date only until the day has
  passed (section 9). A cancelled receipt report does not count as an arrival
  (section 6).
- **A fifth, narrow check of those corrections alone.** 23 findings, none
  major: 12 minor, 11 small. 18 confirmed, 3 plausible, 2 refuted. The
  reviewer of the facts found no major fault in the changed parts; the
  reviewer for you and your staff judged the proposal fit to show. Their
  corrections, a sentence each, are applied. Those last corrections were not
  checked again.
- **In all**, five rounds raised 149 findings: 20 major, 87 minor, 42 small.
  4 were refuted. Every major and minor point that stood is closed in this
  text or stated in it as a limit. A few small points about how long a line
  is on a phone were left as they are.
