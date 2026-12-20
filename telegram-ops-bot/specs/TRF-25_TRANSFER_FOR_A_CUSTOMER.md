# TRF-25: a transfer that says why, for whom and by when

**SHIPPED 15-Dec-2026** (built 12-Dec-2026; deployed on the owner's word
"Also deploy the previous proposal on transfer"; before the deploy it was
tested offline only). The owner signed off the layout by role and the four
decisions on 12-Dec-2026 ("Go ahead with your recommendation for now and
close this transfer development thread"). Section 17 at the end is the build:
what was built, what was decided while building, how it was checked, and the
owner's live check. Sections 1 to 16 are the proposal and the layout as they
were signed off, word for word; where the build differs, section 17 says so.

The proposal as it was written on 11-Dec-2026 (nothing was built then):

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
| Raised by company employees | Yes | The tile opens for any active user who has it (`transferFlow.start`, 2926-2938). So does the typed line `Transfer 832, 1186 to kano`. The requester is not limited to their own store. |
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
  supply a customer. An employee may raise it only at the store(s) on their own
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
   sends, the requester's own view of the transfer, a late mark and one late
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
  destination is in their own area; their `🌐 All customers` is that area. An
  admin sees the destination's customers, and everyone behind `🌐 All
  customers`.
- **An employee's own area** (the region of rule 19) is the stores on their Users row,
  and every store the Locations register puts in the same city as one of
  them. Stores of one city count as one area only once that register is
  filled (`scripts/seed-locations.js`, your open step of CRM-R1). Until
  then an employee's area is their own stores, and a Lagos employee raising a
  transfer to IDUMOTA gets the screen below. An employee with no store on the
  Users row sees no customer list.
- **A customer the employee may not see.** The employee taps `📨 Name later`. The
  customer is then named by a person on the transfer whose own area holds the
  destination (the receiver, as a rule), or by an admin (section 4).
- The request stores the customer's id and name. Nothing is typed.
- **Nothing checks the choice.** An employee can tap `🏬 Store stock, no
  customer` to pass the customer. The admins' notice then reads `🏬 Stock for
  the store`, so they see it.
- ⬅ Back returns to step 5. The dispatcher and the receiver are then asked
  again, as today's ⬅ Back from the confirm card does.

The same step for an employee whose area does not hold the destination. The
second line names the receiver only when the receiver may name the customer; otherwise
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
  `📅 Add needed-by date`, which opens this screen. ⬅ Back from it returns to the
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

- Once a date is set, the button on the confirm card reads `📅 Change needed-by date`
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
[📅 Add needed-by date]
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
[📅 Change needed-by date]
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
know who the customer is, not the customer's credit terms. The door carries one line of
its own:

```
🆕 Add prospect
✓ Type: 🛒 Customer · no sale yet
🚚 Your transfer continues as soon as you submit this customer.

Enter the name of the shop or the person (reply in chat):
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
[📅 Change needed-by date]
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

They are asked at Send. The requester, on the receipt:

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
without the button. Its last line names the receiver only when the receiver may name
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

Every admin on the notice they get, and the receiver on the receiver's own notice (section 5):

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

Then everyone on the transfer gets one line. "Everyone on the transfer" is
the person who raised it, the dispatcher, the receiver and every admin; the
person who made the change is not told again (section 16):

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
[📅 Change needed-by date]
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

**The requester.** Today the requester's receipt has one button, 🏠 Back to menu. Who can
open a transfer's card from 📋 Transfers depends on the stage: while it waits
for dispatch, the dispatcher and the admins; on the road, the receiver and
the admins. Anyone else is answered "This card is for the assigned person
only" (`transferFlow.js` 2821-2825). While an admin reviews a dispatch the
list opens a status card for anyone. A settled transfer leaves the list; a
button on an older list message still opens its card for anyone. So the
requester cannot open their own transfer while it waits for dispatch or is on
the road. The requester gets `🔍 View details` only on the notices that arrive after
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
and from their own row in 📋 Transfers while the transfer is open. The requester acts on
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
[📅 Change needed-by date]
[◀ Less]
```

`📅 Change needed-by date` opens the date screen of step 8 while the transfer is open:
for the requester until the day has passed, for an admin at any time. Everyone
on the transfer gets one line:

```
📅 11Dec·01 now needed by 18-Dec-2026 (was 14-Dec) · Amina
[🔍 View details]
```

**The receiver (new).** Today the receiving store hears nothing until the
goods are dispatched. When a transfer is for a customer, named or still to be
named, and the receiver is not the requester, the receiver gets one notice at Send:

```
🚚 11Dec·01 is coming to Kano office — 7 bale(s) from Lagos
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
⏳ With Bello to dispatch · raised by Amina · today

Nothing to do yet. Your card with ✅ Received comes when the goods are on the road.
[🔍 View details]
```

**Later cards.** The admins' dispatch-review card, the receiver's card and the
receipt-review card carry the two lines, and every notice carries one short
line (section 16, point 3). Each of these builds its own text, so each is its
own edit (section 12). They are drawn in section 16.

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
📨 My requests · ⏳ Waiting

1. Transfer stock
    R-TR20 · 3h · ⏳ with the dispatcher
[⏳ Waiting · 1 ✓] [✅ Approved · 0] [❌ Rejected · 0]
[1]
[🏠 Menu]
```

Proposed:

```
📨 My requests · ⏳ Waiting

1. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd
    11Dec·01 · 3h · ⏳ with the dispatcher
[⏳ Waiting · 1 ✓] [✅ Approved · 0] [❌ Rejected · 0]
[1]
[🏠 Menu]
```

Its number opens the transfer's own view. The status card that says "Waiting
on approval · 0 of 1 signed" and offers 🔔 Remind approvers (refused for a
transfer today) is no longer shown for a transfer.

**When the load is dispatched short.** Today the dispatcher and the receiver
are told (`⚠️ Partially dispatched`), and the lines show `2/3 ⚠️ short` behind
View details. The requester's notice does not say it:

```
🚚 11Dec·01 approved & dispatched 🚚 — 2 bale(s) · Lagos → Kano office
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · today
[🔍 View details]
```

Proposed, so that the requester knows whom to tell:

```
🚚 11Dec·01 approved & dispatched 🚚 — 2 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
⚠️ 2 of 3 bales sent · 1 not sent
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · today
[🔍 View details]
```

The same line is on the admins' notices. The admins' approval card of the
logged dispatch, which today lists the bales and does not say that one is
missing, gains `⚠️ 2 of 3 bales logged · 1 short`. The dispatcher's and the
receiver's own messages already say "Partially dispatched" today and get no
short-load line of their own (section 16, point 6).

**When the goods arrive.** The notice goes to the people who are told today.
It names the customer, says whether the goods were on time, and says that
nothing is held. With the receipt gate on, the dispatcher and the receiver are
told today by a message of their own ("receipt 1 confirmed by ..."), which
gains the same line and sentence. With the gate off the receiver made the move,
and the receiver's own closing card stays as today (section 16). Today:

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
⏳ With Bello to dispatch · raised by Amina · 4d waiting
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · ⚠️ 1d late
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
  has passed. In the example that is just after midnight on 15 December, so
  the notice reads "3d waiting"; the reminder card above is drawn later that
  morning and reads "4d waiting". It goes to the requester and to every admin, whatever the stage,
  also while the transfer waits on an admin. The check runs every hour by
  itself; it does not depend on the reminder setting, and it looks at every
  open transfer, not only the ten oldest.

```
⚠️ 11Dec·01 · 🔴 LAG▸KAN · 7B is late
👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 1d late
⏳ With Bello to dispatch · raised by Amina · 3d waiting
[🔍 View details]
```

- `🔍 View details` opens for the requester too.
- With a customer still to be named, the same notice carries the button:

```
⚠️ 11Dec·01 · 🔴 LAG▸KAN · 7B is late
👤 customer to be named · 📅 14-Dec · ⚠️ 1d late
⏳ With Bello to dispatch · raised by Amina · 3d waiting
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
  for their own order, as here. Anyone else reads `👤 For another customer`:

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
is refused, and will be tempted to change the quantity to get through.

- **(a) As today.** The employee asks an admin, who raises the order and taps
  Send anyway.
- **(b) Recommended.** The employee may send the second order without an admin when
  that order names a customer on the list, every open order of those goods
  names a customer on the list, and none of them is for the same customer. It is
  marked ⧉ as an admin's is today, the dispatcher's card says so, and every
  admin is told. "On the list" means an active customer of the Customers
  sheet at the moment of Send.

What (b) does not check: the customer the employee taps. An employee who is refused can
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

That employee's receipt, and the dispatcher's card of that second order:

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

- A request reserves nothing. The dispatcher ticks every bale by hand. The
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
- A decline and a reject are shown and told as today, with two additions:
  their notices carry the one short line that every notice carries, and the
  receiver who got the notice at Send is told of a decline (section 16).
- Snap Sale's admins-only "this is a transfer" door, which creates and
  dispatches at once from a bill: nothing is asked there.

## 9. Decided here; say if you want it different

Five more defaults are in section 10, decision 3, because they are yours to
rule on.

1. **Store stock asks no date.** It can carry one.
2. **The late notice goes out once**, not at every reminder round.
3. **The receiver is told at Send** when the transfer is for a customer, and
   is then also told of a decline (section 16, point 5).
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
8. **The requester can open their own transfer** at every stage. Today that
   is not possible while it waits for dispatch or is on the road.
9. **Nothing checks "store stock".** An employee can choose it to pass the
   customer step. The admins' notice shows `🏬 Stock for the store`.
10. **A short dispatch says so** on the notices of the requester and the
    admins and on the admins' approval card (section 16, point 6). Today those
    do not say it.
11. **The store of a customer added from a transfer** follows the door's own
    rule: a one-store employee's own store, otherwise the store the person picks. Say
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
   without an admin, marked ⧉, when that order and every open order of those goods
   each name a customer on the list, and none of them is for the same customer.
   Recommended: (b). It changes your rule of 22-Sep-2026, and it does not
   check the customer the employee taps (section 7).
3. **Five defaults. Say if any is wrong.**
   - (a) **The date** is the day the customer expects the goods. The transfer
     is on time when every bale that was sent has reached the destination
     store by that day. The bot does not follow the customer's own supply
     afterwards: that is the supply raised at the destination store.
   - (b) **Nothing is kept aside for the customer**, before or after arrival
     (rule 8). The received notice says so. A hold belongs with the hold
     proposal that waits for your go (HLD-1).
   - (c) **Bales only**, as every transfer today. No loose thans. *(Superseded 19-Dec-2026 by TRF-26: a transfer carries complete bales and loose thans — `specs/TRF-26_BALES_AND_LOOSE_THANS.md`.)*
   - (d) **📋 Transfers and My Tasks**: the waiting line under each row gains
     a customer mark and the date. The chips stay as you ruled on 22-Sep.
   - (e) **The customer's name on the transfer** is shown to the requester,
     the dispatcher, the receiver and the admins, whatever their area. That
     is an exception to rule 19, which gains one sentence. Picking a customer
     stays inside rule 19, and stores of one city count as one area only once
     the Locations register is filled (step 7). Say the word and a person of
     another area sees only `👤 For a customer`.
4. **Your go** to build it as described.

The layout by role (section 16) was put to you for the same sign-off: every
screen and message of this proposal, person by person.

## 11. What a build touches

| File | Change | Your word |
|---|---|---|
| `src/flows/transferFlow.js` | The cart on step 5, the quantity chips, steps 7 and 8, the confirm card, the lines on every card, the receiver's notice, the requester's view of their own transfer, `👤 Name the customer`, `📅 Change needed-by date`, the short mark on the requester's and the admins' notices and on the admins' approval card, the receiver's decline notice, the list's waiting line, the card that refuses a second order, the Back map | free |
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
  card is sent best-effort: the order would never reach the dispatcher. One helper prints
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
  `📅 Change needed-by date` check the person on every tap, and the customer list they
  open follows rule 19 for that person. A person who was offered as receiver
  only because nobody is attached to the store may have another area: the
  button is drawn by that person's area, not by the seat.
- **An area needs the Locations register.** A store with no city there is in
  no region (`customerRegion.regionMap`). For such a store the Supply
  Request's `🌐 All customers` falls back to the store itself today
  (controller 11556-11568), and that store is one of the employee's own. This step falls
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
2. **The requester cannot open their own transfer while it waits for dispatch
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
4. **The requester is not told when a load is dispatched short.** The requester's notice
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
10. **Seen while recording the layout by role** (section 16). When the
    receiver rejects a load, the dispatcher is not told, although the bales
    are back on the sending store's books (`transferFlow.js` 1550-1551:
    the admins and the requester are told); when an admin declines or
    rejects in another person's place, that person is not told either. A
    received transfer names the admin who approved the dispatch, and the
    admin who confirmed the receipt is not named (📨 My Requests, ✅❌
    Decided); a rejected load names that admin together with the receiver.
    Three sentences do not fit what happens: after ✅ Received the receiver
    reads that stock goes live when the photo arrives, although an admin
    must confirm first; a decline before dispatch says "bales back at
    Lagos" although nothing left; after a delivery in parts the dispatcher
    gets the receiver's sentence "Your card is updated".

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
  fewer. The bot would choose for the employee.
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
  supply that the requester often cannot raise (section 5).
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
  3e). The receiver names a customer only inside the receiver's own region (section 4).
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
- **The layout by role** (section 16) was added afterwards, at your word, and
  checked on its own three times. Those checks are described at the end of
  section 16.

## 16. The layout by role (for the sign-off)

Owner, 11-Dec-2026, on the proposal:

> Give me comprehensive layout of how it will look on telegram from
> user(employee:office_staff) and the the admin and other if any in each row
> of representation. I will give final sign-off before implementation

Shown to the owner as a page: https://claude.ai/artifact/DA8QKZRv9ZAJVkgP4ycBNj

Every row of that page is one moment in the life of a transfer. Every column
is one person's Telegram chat at that moment: the office employee who raises
the transfer (Amina), the admins (Ngozi, Kemi), the dispatcher at the sending
store (Bello), the receiver at the receiving store (Tunde), and where it
matters an employee who is not on the transfer (Chidi). All names are made up.
The customer gets no message from the bot at any point.

How it was made: a whole transfer was driven through the bot's real code
offline, with made-up stock and people, on a fixed calendar (raised 11
December, dispatched the same day, received 13 December). Every message each
chat received was recorded. The proposal's lines were then added by the rules
below, and the new screens come from the prototype of sections 3 to 7. Nothing
has run on a phone or on the live sheet.

### The rows of the page

| Row | Moment | Tag |
|---|---|---|
| A1 | Steps 1 to 3: from which warehouse, which design, which shade | As today |
| A2 | Step 4: how many bales | Changed |
| A3 | Step 5: the goods so far, and where they go | Changed |
| A4 | Step 6: who dispatches, who receives | As today |
| A5 | Step 7: who is it for? | New |
| A6 | Step 8: the expected supply date | New |
| A7 | Step 9: confirm and send | Changed |
| A8 | The other reason: stock for the store, no customer | New |
| A9 | The other doors into a transfer | Changed |
| B1 | Send | Changed |
| B2 | While it waits for dispatch: what each person can open | Changed |
| B3 | The dispatcher accepts, picks the bales and sends the load photo | Changed |
| B4 | An admin approves the dispatch: the goods are on the road | Changed |
| B5 | On the road: what each person can open | Changed |
| B6 | The receiver reports the goods, with a document | Changed |
| B7 | An admin confirms the receipt: the transfer closes | Changed |
| B8 | After it is closed | Changed |
| C1 | The needed-by date is moved | New |
| C2 | The load is dispatched short | Changed |
| C3 | Only some bales arrive | Changed |
| C4 | An admin cancels a receipt | Changed |
| C5 | The dispatcher declines | Changed |
| C6 | An admin sends the dispatch back | Changed |
| C7 | The receiver rejects the load | Changed |
| C8 | The receiver rejects the rest after part of the load was received | Changed |
| C9 | The day passes and the goods have not arrived: late | New |
| D1 | ❔ Not listed: the two ways | New, Decision 1 |
| D2 | ➕ New customer: the Add Contact door, inside the transfer | New, Decision 1 |
| D3 | An admin decides the customer before the transfer is sent | New, Decision 1 |
| D4 | The transfer is sent while the customer waits for approval | New, Decision 1 |
| D5 | After Send, an admin approves the customer, or does not | New, Decision 1 |
| D6 | 📨 Name later: the transfer is sent, the customer is named afterwards | New |
| D7 | Someone names the customer | New |
| D8 | The customer is still not named when the transfer is late or arrives | New |
| E1 | A second employee sends the same goods: refused | Changed |
| E2 | For another customer, a marked second order may be sent | New, Decision 2 (b) |
| E3 | An admin sends it anyway | Changed |
| F1 | 📋 Transfers | Changed |
| F2 | 📋 My Tasks | Changed |
| F3 | 🛂 Approvals, 🚚 Transfers | As today |
| F4 | 📨 My Requests | Changed |

"Decision 1" and "Decision 2 (b)" mark the rows that exist only with that
decision (section 10).

### One transfer, four seats

The short form of the usual path and its common turns. The table does not cover every moment: the rest, and the full cards, follow below.

| Moment | Office staff | Admin | Dispatcher | Receiver |
|---|---|---|---|---|
| Send | Receipt, now with 🔍 View details | Notice: for whom, by when | The dispatch card: Accept, Decline | A heads-up (new), when it is for a customer |
| Dispatch is logged | The load photo | Approval card: Approve dispatch, Send back | Own screens, as today | Nothing |
| Dispatch is approved | Notice: approved and dispatched | Notice | One line: in transit | The receive card: Received, Reject, Only some arrived |
| Goods are reported | The receipt document | Card: Confirm Receipt, Cancel Receipt | The receipt document | Own screens, as today |
| Receipt is confirmed | Notice: received, on time or late | Notice | Notice | Notice |
| Date is moved | Moves it, or one line | Moves it, or one line | One line | One line |
| Sent short | Told how many were not sent (new) | Approval card and notices say so (new) | Told, as today | Card says so, as today |
| Only some arrive | Notice: partly received | Card to confirm that delivery; notice | Notice | Ticks the bales; card for the rest |
| Receipt is cancelled | Not told | Cancels with a reason; notice | Not told | The receive card comes back |
| Declined | Notice | Notice | Declines | Notice (new), when the heads-up was sent |
| Dispatch is sent back | Not told | Sends it back; notice | Notice, and the dispatch card again | Nothing |
| Load is rejected | Notice | Notice | Not told | Rejects |
| Late | One late notice (new) | One late notice (new); today's warning also comes while it waits on the dispatcher or the receiver | Mark on the reminder | Mark on the reminder, once on the road |
| New customer is decided after Send | One line | Decides; the other admins get one line | One line | One line |
| Customer named later | One line | One line | One line | Names the customer, or one line |
| Same goods again | Not told | Notice of a marked second order, when one is sent | The dispatch card of the second order | A heads-up for the second order |

### Decided while drawing the layout

Putting every chat side by side showed six things the first proposal left open. Each is decided here as shown. Say if you want one different.

1. The new date button is named 📅 Change needed-by date. On a store-stock transfer it starts as 📅 Add needed-by date. The first proposal called it "Change date". The dispatcher already has a button 📅 Change date for the day the goods left the store (row B3), and an admin would have met two buttons with one name.
2. Two dates on one card. Once a dispatch is logged, a card shows the day the goods left (📅 Left the store on the admins' approval card, 📅 Left Lagos on the later cards) and 📅 Needed by. Both keep the 📅 sign; the words tell them apart (rows B3, B4, B6).
3. Where the two lines sit. Directly under the line that names the route, on: every card that asks someone to act, also when a reminder brings it again; the transfer's own view; the two status cards a list button opens; and the confirm card and receipt of the person who raises the transfer. Every notice gets one short line directly under its first line, also a decline, a send-back and a reject. These stay as today: every working screen a person passes through to finish a tap (the bale picker and review, the photo prompts, the tick screen, an admin's or a receiver's confirm and reason screens); the card that replaces one's own card after the tap ("sent for admin approval", "receipt reported", "approved by you", "cancelled by you", declined, sent back, rejected); and today's warning to the admins for a transfer that has waited three days or more.
4. "Everyone on the transfer" means the person who raised it, the dispatcher, the receiver and every admin. The person who made the change is not told again.
5. The receiver is told when a transfer is declined (row C5), when the receiver got the heads-up at Send. The same chat that was told the goods were coming is told when they are not.
6. A load sent short says so to everyone. The first proposal added the line to the notice of the person who raised the transfer. Here it is also on the admins' notices, and on the admins' approval card, which today lists the bales that were logged and does not say that one is missing (row C2). The dispatcher's and the receiver's own messages already say "Partially dispatched" today and get no short-load line of their own.

Points 1, 3, 4, 5 and 6 replace or extend what sections 3 to 11 said before
this layout: the button was called "Change date" there, every notice was said
to carry "the same lines" as the cards, "everyone on the transfer" was not
defined, a decline was told as today, and a short dispatch was told to the
person who raised the transfer only. Those sections are amended to match.

### The cards the earlier sections named and did not draw

The admins' approval card of a logged dispatch (every admin):

```
🛂 Transfer 11Dec·01 — awaiting your approval
📅 Left the store: 11-Dec-2026
🙋 Logged by Bello

📦 11Dec·01 — 7 bales
Lagos → Kano office
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d

🧵 9006 · Cashmere
 • Shade 3 ×3B (801, 802, 803)
 • Shade 5 ×2B (821, 822)

🧵 44200 · Senator
 • Mixed ×2B (901, 902)

[✅ Approve dispatch] [↩️ Send back]
[📄 Dispatch doc]
[🧮 Reconcile dispatch doc]
```

The notices when the dispatch is approved. The person who raised the
transfer, and every admin but the one who approved:

```
🚚 11Dec·01 approved & dispatched 🚚 — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · today
[🔍 View details]
```

The dispatcher:

```
✅ 11Dec·01 approved — the goods are now in transit to Kano office.
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
```

The receiver's card:

```
📦 Transfer 11Dec·01 incoming
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · today
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
📅 Left Lagos: 11-Dec-2026
🧣 9006 · Cashmere
 • Shade 3 ×3 (801, 802, 803)
 • Shade 5 ×2 (821, 822)
🧵 44200 · Senator
 • Mixed ×2 (901, 902)

Confirm when the goods arrive and match — a photo/PDF of the received goods is required:
[✅ Received] [⚠️ Reject]
[📦 Only some arrived — tick them]
[📦 7 bales — view all]
[📄 Dispatch doc]
```

The admins' card of a reported receipt (every admin):

```
📥 Receipt 1 to confirm
🚚 11Dec·01 · Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · tomorrow
🛂 Receipt 1 with the admins to confirm · reported by Tunde · today
📅 Left Lagos: 11-Dec-2026 · dispatched by Bello
🟡 0 of 7 received · 🚚 7 still on the road

🧣 9006 · Cashmere
 • Shade 3 ×3 (801 🛂, 802 🛂, 803 🛂)
 • Shade 5 ×2 (821 🛂, 822 🛂)
🧵 44200 · Senator
 • Mixed ×2 (901 🛂, 902 🛂)

📎 Receipt 1 · Tunde · 13-Dec-2026 · 801, 802, 803, 821, 822, 901, 902 · 🛂 awaiting an admin
[🛂 Confirm Receipt 1]
[✖ Cancel Receipt 1]
[📦 7 bales — view all]
[📄 Dispatch doc]
[📎 Receipt 1]
[🔎 View details]
```

The closing notices. The person who raised the transfer:

```
🚚 11Dec·01 received ✅ — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time
✅ Received by Tunde · 13-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

Every admin but the one who confirmed:

```
🚚 11Dec·01 received ✅ · receipt 1 confirmed by Kemi — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time
✅ Received by Tunde · 13-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

The dispatcher and the receiver:

```
✅ 11Dec·01 — receipt 1 confirmed by Kemi
👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time
801, 802, 803, 821, 822, 901, 902 now live at Kano office. Every bale is received — the transfer is closed.

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

The confirming admin's card becomes the closed card, which anyone on the
transfer can open afterwards:

```
🚚 11Dec·01
✅ Received by Tunde · 13-Dec-2026
7 bale(s) · 9006 Cashmere, 44200 Senator · Lagos → Kano office
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · ✅ on time
[📦 7 bales — view all]
[📄 Dispatch doc]
[📎 Receipt 1]
[📋 Transfers] [🏠 Menu]
```

The transfer's own view on the road, as the person who raised it opens it:

```
🚚 TR-20261211-001 — in transit 🚚
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · 1d waiting
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 2d
📅 Left Lagos: 11-Dec-2026
Dispatcher: Bello · Receiver: Tunde

🧣 9006 · Cashmere
 • Shade 3 ×3 (801, 802, 803)
 • Shade 5 ×2 (821, 822)
🧵 44200 · Senator
 • Mixed ×2 (901, 902)
📸 Dispatch photo
[📅 Change needed-by date]
[📦 7 bales — view all]
[📄 Dispatch doc]
[◀ Less]
```

The same button opens this screen, shown here as opened on 11 December. The
person who raised the transfer may use it until the day has passed, an admin
at any time:

```
📅 Expected supply date · Sample Buyer Ltd
The goods must be at Kano office by this day.
Now: 14-Dec-2026
[📅 Today (11-Dec-2026)]
[📅 Tomorrow (12-Dec-2026)]
[📅 In 3 days (Mon 14-Dec-2026)]
[📅 In 1 week (Fri 18-Dec-2026)]
[🗓 Pick from calendar]
[⬅ Back]
```

Someone who is not on the transfer, opening the two cards a list button opens
for anyone. While an admin reviews the dispatch:

```
🛂 11Dec·01 — awaiting admin approval
🛂 With the admins to approve · logged by Bello · today
7 bale(s) · 9006 Cashmere, 44200 Senator · Lagos → Kano office
👤 For a customer
📅 Needed by 14-Dec-2026 · in 3d
Nothing moves until an admin approves. You will be told if it is sent back.
[📦 7 bales — view all]
[⬅ Back] [📋 Transfers] [🏠 Menu]
```

After the transfer is closed:

```
🚚 11Dec·01
✅ Received by Tunde · 13-Dec-2026
7 bale(s) · 9006 Cashmere, 44200 Senator · Lagos → Kano office
👤 For a customer
📅 Needed by 14-Dec-2026 · ✅ on time
[📦 7 bales — view all]
[📄 Dispatch doc]
[📎 Receipt 1]
[⬅ Back] [📋 Transfers] [🏠 Menu]
```

A load dispatched short, when the dispatch is approved and when the goods
arrive (the person who raised the transfer):

```
🚚 11Dec·01 approved & dispatched 🚚 — 6 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
⚠️ 6 of 7 bales sent · 1 not sent
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · today
[🔍 View details]
```

```
🚚 11Dec·01 received ✅ — 6 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · ✅ on time
⚠️ 6 of 7 bales sent · 1 not sent
✅ Received by Tunde · 13-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

The admins' approval card of a dispatch that was logged short:

```
🛂 Transfer 11Dec·01 — awaiting your approval
📅 Left the store: 11-Dec-2026
🙋 Logged by Bello

📦 11Dec·01 — 6 bales
Lagos → Kano office
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · in 3d
⚠️ 6 of 7 bales logged · 1 short

🧵 9006 · Cashmere
 • Shade 3 ×2B (801, 802)
 • Shade 5 ×2B (821, 822)

🧵 44200 · Senator
 • Mixed ×2B (901, 902)

[✅ Approve dispatch] [↩️ Send back]
[📄 Dispatch doc]
[🧮 Reconcile dispatch doc]
```

Only some bales arrive and an admin confirms that delivery. The receiver's
notice carries the card for the rest:

```
✅ 11Dec·01 — receipt 1 confirmed by Kemi
801, 802, 803 now live at Kano office · 4 still on the road (821, 822, 901, 902).
Your card is updated — use it for the next delivery.

📦 Transfer 11Dec·01 incoming
🚚 With Tunde to confirm the rest · 3 of 7 received · left 11-Dec-2026 · today
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · tomorrow
📅 Left Lagos: 11-Dec-2026
🧣 9006 · Cashmere
 • Shade 3 ×3 (801 ✅, 802 ✅, 803 ✅)
 • Shade 5 ×2 (821, 822)
🧵 44200 · Senator
 • Mixed ×2 (901, 902)
✅ 3 of 7 received · 🚚 4 still on the road (821, 822, 901, 902)

✅ Received confirms the remaining 4 — a photo/PDF of the goods is required:
[✅ Received] [⚠️ Reject]
[📦 Only some arrived — tick them]
[📦 7 bales — view all]
[📄 Dispatch doc]
[📎 Receipt 1]
```

The dispatcher declines. The person who raised the transfer, every admin, and
(new) the receiver who got the notice at Send:

```
🚚 11Dec·01 declined ❌ — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec
❌ Closed by Bello · bales back at Lagos · 11-Dec-2026
[🔍 View details]
```

An admin sends a logged dispatch back. The dispatcher:

```
↩️ 11Dec·01 sent back by admin — nothing moved. Open the transfer and log the bales again.
👤 Sample Buyer Ltd · 📅 14-Dec · in 3d
[🚚 Open transfer]
```

The receiver rejects the load. The person who raised the transfer and every
admin:

```
🚚 11Dec·01 rejected ❌ — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec
❌ Closed by Ngozi + Tunde · bales back at Lagos · 13-Dec-2026
[🔍 View details]
```

The receiver rejects the rest after part of the load was received. The person
who raised the transfer and every admin:

```
🚚 11Dec·01 rejected ❌ — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec
❌ Closed by Ngozi + Tunde · 4 bale(s) back at Lagos · 3 kept at Kano office · 14-Dec-2026
[🔍 View details]
```

After the day has passed. The late notice goes out just after midnight on 15
December; the cards below are drawn later that morning. The transfer's own
view of the person who raised it, without the date button:

```
🚚 TR-20261211-001 — awaiting dispatch ⏳
⏳ With Bello to dispatch · raised by Amina · 4d waiting
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · ⚠️ 1d late
Dispatcher: Bello · Receiver: Tunde

🧣 9006 · Cashmere
 • Shade 3 ×3
 • Shade 5 ×2
🧵 44200 · Senator
 • Mixed ×2
[◀ Less]
```

The warning every admin gets today for a transfer that has waited three days
or more also comes, unchanged, while it waits on the dispatcher or the
receiver:

```
⚠️ 11Dec·01 · 🔴 LAG▸KAN · 7B has waited 4d on Bello to dispatch.
[📋 Open 11Dec·01]
```

A dispatch that waits for an admin comes again on the reminder round, with the
late mark:

```
🛂 Transfer 11Dec·01 — awaiting your approval
📅 Left the store: 11-Dec-2026
🙋 Logged by Bello

📦 11Dec·01 — 7 bales
Lagos → Kano office
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · ⚠️ 1d late

🧵 9006 · Cashmere
 • Shade 3 ×3B (801, 802, 803)
 • Shade 5 ×2B (821, 822)

🧵 44200 · Senator
 • Mixed ×2B (901, 902)

[✅ Approve dispatch] [↩️ Send back]
[📄 Dispatch doc]
[🧮 Reconcile dispatch doc]
```

The receiver's own reminder once the goods are on the road, and the receive
card with part of the load received:

```
⏰ Reminder — this transfer is still waiting
📦 Transfer 11Dec·01 incoming
🚚 With Tunde to confirm arrival · left 11-Dec-2026 · 4d waiting
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · ⚠️ 1d late
📅 Left Lagos: 11-Dec-2026
🧣 9006 · Cashmere
 • Shade 3 ×3 (801, 802, 803)
 • Shade 5 ×2 (821, 822)
🧵 44200 · Senator
 • Mixed ×2 (901, 902)

Confirm when the goods arrive and match — a photo/PDF of the received goods is required:
[✅ Received] [⚠️ Reject]
[📦 Only some arrived — tick them]
[📦 7 bales — view all]
[📄 Dispatch doc]
```

```
📦 Transfer 11Dec·01 incoming
🚚 With Tunde to confirm the rest · 3 of 7 received · left 11-Dec-2026 · 3d waiting
Lagos → Kano office · 7 bale(s)
👤 For customer Sample Buyer Ltd
📅 Needed by 14-Dec-2026 · 4 of 7 still to come · ⚠️ 2d late
📅 Left Lagos: 11-Dec-2026
🧣 9006 · Cashmere
 • Shade 3 ×3 (801 ✅, 802 ✅, 803 ✅)
 • Shade 5 ×2 (821, 822)
🧵 44200 · Senator
 • Mixed ×2 (901, 902)
✅ 3 of 7 received · 🚚 4 still on the road (821, 822, 901, 902)

✖ Receipt 2 was cancelled — Report all the bales you have received in one receipt.

✅ Received confirms the remaining 4 — a photo/PDF of the goods is required:
[✅ Received] [⚠️ Reject]
[📦 Only some arrived — tick them]
[📦 7 bales — view all]
[📄 Dispatch doc]
[📎 Receipt 1] [📎 Receipt 2]
[📋 Transfers] [🏠 Menu]
```

The closing notice when the goods arrive two days after the day:

```
🚚 11Dec·01 received ✅ — 7 bale(s) · Lagos → Kano office
👤 Sample Buyer Ltd · 📅 14-Dec · ⚠️ 2d late
✅ Received by Tunde · 16-Dec-2026

Nothing is held: the supply can be raised at Kano office now.
[🔍 View details]
```

📋 Transfers after the day has passed:

```
🚚 Open transfers

11Dec·01 7 bale(s) · 9006 Cashmere, 44200 Senator · Lagos → Kano office — ⏳ awaiting dispatch
   waiting on Bello · 4d waiting · 👤 ⚠️ 1d late
[11Dec·01 · 🔴 LAG▸KAN · 7B]
[🏠 Back to menu]
```

A store-stock transfer with a date, when the goods arrive:

```
🚚 11Dec·01 received ✅ — 7 bale(s) · Lagos → Kano office
🏬 Stock for the store · 📅 18-Dec · ✅ on time
✅ Received by Tunde · 13-Dec-2026
[🔍 View details]
```

The admin had already refused the new customer when the transfer was sent
(decision 1). The receipt:

```
✅ Transfer 11Dec·01 sent
Lagos → Kano office · 7 bale(s)
👤 For New Trader Ltd
⚠️ Not approved as a customer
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

The customer is still to be named after the goods have arrived. The
transfer's own view keeps the button:

```
🚚 TR-20261211-001 — received ✅
✅ Received by Tunde · 13-Dec-2026
Lagos → Kano office · 7 bale(s)
👤 For a customer · to be named
📅 Needed by 14-Dec-2026 · ✅ on time
📅 Left Lagos: 11-Dec-2026
Dispatcher: Bello · Receiver: Tunde

🧣 9006 · Cashmere
 • Shade 3 ×3 (801, 802, 803)
 • Shade 5 ×2 (821, 822)
🧵 44200 · Senator
 • Mixed ×2 (901, 902)
📸 Dispatch photo
📸 Receipt photo
[👤 Name the customer]
[📦 7 bales — view all]
[📄 Dispatch doc]
[📎 Receipt 1]
[◀ Less]
```

An admin sends the same goods anyway. With decision 2 (a) the other admins'
notice keeps today's words:

```
🚚 11Dec·02 requested ⏳ — awaiting dispatch · ⧉ sent anyway, duplicate of 11Dec·01 — 7 bale(s) · Lagos → Kano office
👤 Arewa Stores · 📅 15-Dec · in 4d
⏳ With Bello to dispatch · raised by Ngozi · today
[🔍 View details]
```

The admins' card for a new customer raised from inside a transfer (decision
1): the door's own card, with one line of its own:

```
🔔 Approval required · R-4F72
From: Amina

Add contact: New Trader Ltd (customer)
Phone: 0803 555 0142
Address: —
Category: Retail
Credit limit: 0
Payment terms: COD
Notes: —
Store: Kano office (provisional)
🆕 Prospect · no sale yet
🚚 Raised while preparing a transfer
[✅ Approve] [❌ Reject]
```

📋 My Tasks, for the dispatcher, the receiver and an admin:

```
🚚 Transfers waiting on you
   11Dec·01 7 bale(s) · Lagos → Kano office
     ⏳ waiting for you to dispatch · 👤 by 14-Dec

📋 My Tasks — 0 open
Tap a task to open it.

Nothing open right now.
[🚚 Dispatch · 11Dec·01 · LAG▸KAN · 7B]
[⬅ Back to Tasks] [🏠 Menu]
```

```
🚚 Transfers waiting on you
   11Dec·01 7 bale(s) · Lagos → Kano office
     🚚 in transit — confirm receipt · 👤 by 14-Dec

📋 My Tasks — 0 open
Tap a task to open it.

Nothing open right now.
[📦 Receive · 11Dec·01 · LAG▸KAN · 7B]
[⬅ Back to Tasks] [🏠 Menu]
```

```
🚚 Transfers waiting on you
   11Dec·01 7 bale(s) · Lagos → Kano office
     🛂 parked — waiting for your approval · 👤 by 14-Dec

📋 My Tasks — 0 open
Tap a task to open it.

Nothing open right now.
[🛂 Approve · 11Dec·01 · LAG▸KAN · 7B]
[⬅ Back to Tasks] [🏠 Menu]
```

📨 My Requests after the transfer is closed:

```
📨 My requests · ✅ Approved
Decided in the last 7 days.

1. Transfer · LAG▸KAN · 7B · Sample Buyer Ltd
    11Dec·01 · ✅ received 13-Dec 18:00 · Ngozi
[⏳ Waiting · 0] [✅ Approved · 1 ✓] [❌ Rejected · 0]
[1]
[🏠 Menu]
```

### Found while recording, not changed

- Someone is not told. When the receiver rejects a load, the dispatcher is not told, although the bales are back on the sending store's books (rows C7, C8). When an admin declines or rejects in another person's place, that person is not told either.
- Who is named on a closed transfer. A received transfer names the admin who approved the dispatch; the admin who confirmed the receipt is not named (📨 My Requests in row B8, and ✅❌ Decided). A rejected load names that admin together with the receiver ("Closed by Ngozi + Tunde", row C7).
- Three sentences that do not fit. After ✅ Received the receiver reads that stock goes live when the photo arrives, although an admin must confirm first (row B6). A decline before dispatch says "bales back at Lagos" although nothing left (row C5). After a delivery in parts the dispatcher gets the receiver's sentence "Your card is updated" (row C3).

### How the layout was checked

- **How the cards were made.** The cards that do not change are the bot's
  real messages, recorded offline as described at the top of this section.
  The proposal's lines were added by one set of rules. Seven cards were drawn
  both ways (the recording plus the rules, and the prototype of sections 3 to
  7) and came out identical.
- **A first check** by four reviewers, each with one question. Is every card
  called "as today" really what the bot sends? Does every new line follow the
  proposal? Is a person or a moment missing? Can you and your staff read it?
  A second reviewer tried to refute each finding. 51 findings: 50 confirmed
  (1 major, 23 minor, 26 small) and 1 refuted, and 5 further points from the
  second reviewers.
- **The major one.** The table "One transfer, four seats" said the admins'
  approval card shows a short dispatch. It does not today. The line is now
  proposed on that card and listed as point 6.
- **What else changed because of the first check.** Words about waiting time
  that did not fit the calendar. The late notice was drawn a day late.
  Moments were missing: the reminders, the stale warning, a reject after part
  of the load arrived, the typed line, the admins' My Tasks, an admin who
  decides a new customer before Send, a customer still not named when the
  goods are late or arrive, store stock with a date, the receipt gate off,
  one person in two seats. Some rows carried the wrong tag.
- **A second check** of the corrected layout. Of the 55 points of the first
  check, 47 were closed, 3 were closed in another way and 5 were closed in
  part (all small). It raised 26 further findings: 24 confirmed, 1 plausible,
  1 refuted. Of the 25 that stood, 7 were minor and 18 small, none major. 2
  more points came from the second reviewers.
- **What changed because of the second check.** The short-load line was
  printed twice on the dispatcher's notice, which already says "Partially
  dispatched" today. The late cases are labelled as separate cases. The notes
  on the receipt gate and on one person in two seats say exactly who is told.
  A wholly new message is marked as new in every form of the layout.
- **A third, narrow check** of those corrections alone. Of 27 points, 25 were
  closed; the other 2 waited only for the page address and for this
  paragraph, which are now filled in. It raised 6 further findings, 1 minor
  and 5 small, all confirmed. They are applied, a sentence each. Those last
  corrections were not checked again.
- **In all**, the three checks raised 83 findings and 7 further points. 1 was
  major and 2 were refuted. Every point that stood is applied.
- **What was not checked.** Nothing has run on a phone or on the live sheet.
  The finished page was opened at desktop, tablet and phone width: no
  sideways overflow, no cut-off box, no script error. After the checks the
  wording of this file and of the first page was changed in about forty
  places to say "the requester" or "the employee" where it said "he" or
  "his". No statement was changed. That rewording was not checked by another
  reviewer.


## 17. The build (12-Dec-2026)

Built on the owner's sign-off of 12-Dec-2026: the layout by role with its six
points, and the four decisions as recommended (1 the new customer inside the
transfer, 2 b the employee's marked second order, 3 the five defaults, 4 go).
Tested offline only before it went live. Deployed on 15-Dec-2026 on the
owner's word ("Also deploy the previous proposal on transfer"): `main` was
fast-forwarded to the transfer's three commits and one note commit, after the
full gate was run again that day on the code that went live.

### What was built

Everything in sections 2 to 7 and 16:

- **The tile.** Several designs and shades in one request (`➕ Add more
  goods`, `🎨 Another design`, `🗑 Remove a line`, ⬅ Back undoes the last
  addition); every quantity below the stock up to 20 by tap, then 25, 30, 40,
  50, 75, 100, then `All N`; "Who is it for?" (one tap gives the reason and
  the customer); the expected supply date (four quick days or a calendar
  ahead); the confirm card with the facts; the receipt with `🔍 View details`.
- **The facts on every card.** Two lines under the route on every card that
  asks someone to act and on the transfer's own view; one short line on every
  notice; the mark on the lists' waiting line, never the name; the receiving
  store told at Send; a short load said to the person who raised it and to
  the admins; "on time" or "late" when the transfer closes; the sentence that
  nothing is held.
- **After Send.** `👤 Name the customer` (once), `📅 Change needed-by date`,
  one line to everyone on the transfer after either; everyone on a transfer
  opens it at every stage; a proper row in 📨 My Requests.
- **Late.** One notice, once, to the person who raised it and every admin, at
  the first hourly check after the day.
- **The same goods twice.** The refusing card says for whom and by when; an
  employee may send a marked second order for another listed customer.
- **A customer who is not listed.** `➕ New customer` opens the ➕ Add Contact
  door from inside the transfer; `📨 Name later` sends it "to be named".

### Where the build decided something the proposal left open

1. **The switch is a true valve.** With Settings `TRANSFER_PURPOSE_STEPS` = 0
   the tile is the old wizard, byte for byte, and none of the new buttons
   does anything. It is read once, when a wizard starts: a request already
   open stays on the wizard it started on. Transfers already sent keep their
   cards and buttons either way.
2. **Only the confirm card sends, and every tap belongs to its own screen.**
   A Send button left on an earlier card sends nothing. A picker tap left
   over from an earlier screen (a store, a design, a shade, a destination, a
   person) changes nothing once the request has moved on: the request carries
   a customer and a date from step to step, and a destination changed under
   them would keep the customer of the other store.
3. **A date chip carries its own day, and the day is checked again at Send.**
   "Tomorrow" on a card drawn yesterday cannot book a day the card did not
   show. A confirm card left open over midnight (Lagos) would send
   yesterday: the service refuses to store a day that has passed or lies too
   far ahead, nothing is sent, and the day is asked again (`⚠️ Nothing was
   sent: that day cannot be picked any more. Pick again.`). A transfer for a
   customer always carries a day.
4. **The quantity of a shade the request already holds** reads
   `3 bale(s) still free in Lagos · 3 already in this transfer.` /
   `How many more bales?`. A design or a shade the request already holds in
   full is not offered again.
5. **Step 7.** The page line reads `page 1 of 2 · A–Z` as the last line of
   the text. Behind `🌐 All customers` the switch back reads
   `🏭 <store> customers`. A list that cannot be read shows
   `⚠️ The customer list could not be read right now. Nothing is lost.` with
   `🔄 Try again`, `📨 Name later`, `🏬 Store stock, no customer` and the way
   out; never an empty list. `❔ Not listed` is offered only where a customer
   can be added now (the store is in the person's own area, the door is
   wired, and adding customers is not paused in Settings
   `CUSTOMER_CREATION_ENABLED`); elsewhere the chip is `📨 Name later`.
6. **The date screen** shows `Now: <date>` once a date is set. The calendar
   reads `📅 Pick the day · up to 60 days ahead`.
7. **The card that refuses a second order**, last line by reader: an admin
   reads "Open the existing one instead"; the person who raised the open
   order reads "Ask an admin"; anyone else reads "Ask <that person> or an
   admin"; when the open order's customer is not named yet it says so.
   `📋 Open` is drawn for the people on the open order and the admins, and it
   opens that transfer for each of them. Its title reads
   `⚠️ This load is already open — 12Dec·05` (the reference is inside the
   bold title; the backticks the old card puts around it are printed as
   typed by Telegram, so the new card has none).
8. **A request takes at most 40 lines**, and says so at the cap.
9. **After Send, the tapped message becomes the transfer's own view.** The
   picker reads `👤 Name the customer of <ref>`. The date screen's third line
   reads `<ref> · now: <date>`. Taking a date off (store stock) tells
   everyone `📅 <ref>: the needed-by date was taken off (was 14-Dec) · <who>`.
10. **A transfer that closed without arriving (declined, rejected) takes no
    customer name by hand.** It is for nobody any more. When the request of
    its new customer is decided later, its record takes the decision and
    nobody is told.
11. **The new customer (decision 1).**
    - The wizard's card comes down when the door opens, and the transfer
      returns on a fresh card under the door's messages. A second tap of
      `➕ New customer` opens nothing and says nothing.
    - The door keeps the transfer's 30-minute life. Its "submitted" card
      carries no `⬅ Back · 🏠 Menu` footer while the transfer carries on
      under it (those taps would end the transfer).
    - The customer's request is marked as raised from a transfer and carries
      on every card `🚚 Raised while preparing a transfer`.
    - After the door's Submit the wizard remembers that customer. Whenever
      "Who is it for?" is drawn again for a store in the person's own area
      (⬅ Back from the date, or back over the goods and forward again), it
      says how that request stands NOW and offers to carry on with them:
      `🆕 <name> is waiting for the admins' approval.` /
      `Pick someone else and that request still stays with the admins.` with
      a first chip `🆕 <name> · continue`; `✅ <name> is now a customer.`
      with the same chip once an admin approved; `⚠️ <name> was not approved
      as a customer.` / `Pick another customer, or 📨 Name later.` with NO
      chip once an admin decided otherwise (a chip left on an older card
      carries nothing on); `🆕 <name> was sent to the admins for approval.`
      when the request cannot be read just now (Send reads it again).
    - **How the approval finds its own customer.** The id the customer will
      carry is minted BEFORE the customer is written, and kept in a note on
      the customer's request (`transferOutcome {state:'approving',
      customerId}`). An approval that a refused sheet write stops half-way is
      finished by the next ✅ Approve, which looks for a customer with exactly
      that id: one customer, one network node. It never looks for a name: a
      customer of the same name that another request created in between is
      somebody else's, and the transfer's own request is then refused as for
      any name that exists.
    - **Once an Approve has created the customer, the request cannot be
      rejected or filed as a contact.** The admin reads that the customer
      exists and that ✅ Approve (or 🛒 Customer) finishes it.
    - **"Not approved" only once the request is closed.** A refusal (filed
      as a contact, placed under the network, rejected) is noted on the
      request first, so a note that cannot be written saves nothing. It is
      written onto the waiting transfer, and its people are told, only after
      the request is closed. Until then the transfer says "waiting for
      approval": the admin may still approve the same request as a customer.
      An approval is taken as soon as it is noted: the customer exists.
    - **The people on a transfer are told once.** The right to tell is a
      mark on the transfer (`customerDecisionTold`), taken in the SAME write
      that settles it and under the transfer's own lock, by whoever gets
      there first: the step that closes the request, somebody opening the
      transfer (its view or its own card), or the hourly reminder. Whoever
      comes after finds the mark and tells nobody. So nobody is told twice
      when a transfer is opened between the request closing and its closing
      step; and nobody is left untold when that step never ran (the request's
      last write landed and answered with an error): the next reader, or the
      next hourly reminder, settles the transfer and tells its people. A
      decision already known when the transfer was sent is said by the
      sender's receipt and by every card from the first, and owes no later
      line. A transfer that closed without arriving takes the record and
      nobody is told; one whose goods were already received is told like an
      open one, by the hourly pass too. When the write that settles a
      transfer lands and then answers with an error, the mark it wrote is
      looked for on the row: if it is there, that call tells. With no bot to
      tell with (a test, a script) the record is put right and the mark is
      not taken.
    - **The admin who decides the customer is told too** (the proposal said
      everyone minus the person who made the change): that admin decided a
      customer, the approval's own reply says "Changes applied." and nothing
      more, and the line is how they learn that a transfer took it.
12. **Names in a card.** Telegram's legacy Markdown honours no escape inside
    bold or italic. A name is printed raw in bold, or plain and escaped when
    it holds a star, so a name with `_` or `*` is delivered and reads as it
    was typed. The waiting line (`⏳ With <name> to dispatch`), the
    Dispatcher / Receiver line of the transfer's own view, a design code and
    a shade name follow the same rule now. A view Telegram still refuses is
    sent again as plain words (and the tapped card gives up its buttons), so
    a person is never left on the screen they tapped.
13. **The main controller: 64 lines added and 8 removed**, in twelve places
    (the estimate was about 40 lines in eleven): the eleven of section 11 and
    the empty keyboard on the door's submitted card.
14. **The reader's own buttons on every card a list opens.** Whatever card
    📋 Transfers, My Tasks or 📨 My Requests opens (the status card while an
    admin reviews a dispatch, the admin's approval card, the dispatcher's or
    receiver's card an admin opens in their place, the receipt to confirm,
    the settled card), it carries `👤 Name the customer` and `📅 Change
    needed-by date` for a reader who may use them, under the card's own
    buttons. The layout drew those cards without them; the proposal promises
    the name "until a customer is named, also after the goods have arrived"
    and the date "for an admin at any time", and nobody is chased for a
    name, so the buttons must be reachable where people look.
15. **The second-order line** `⧉ Second order · same goods as <ref>` is on
    the dispatcher's card and the receipt of a marked order that says what it
    is for. An older row, or one raised with the steps switched off, prints
    no new line (the admins' notice keeps its old words there).
16. **A very large transfer is delivered, message by message.** A message
    past Telegram's 4,096 characters (a photo caption past 1,024) reaches
    nobody, and most sends here are best-effort, so the failure is silent.
    The length is measured on what Telegram SHOWS (the bold, italic and link
    marks are not counted), so a message that fitted before is printed
    exactly as before. Past that, every list of bale numbers in the message
    shows the most numbers that still fit (one cap for all the lists of a
    message, so a short line stays whole) and how many more
    (`• Shade 1 ×13 (10000, 10001, 10002 … +10)`); no line is dropped; and
    the card says where the whole list is (`Not every bale number is printed
    here: 📦 view all lists them.`). Words in front of a card (a reminder's
    heading, what a confirmation or a cancellation just did) are counted
    WITH the card. This holds for: the receiver's card, the transfer's own
    view, the admins' dispatch approval card (which gains the 📦 button when
    numbers were left out), the dispatcher's own confirm card before
    Dispatch, the receiver's arrival list, the receipt to confirm (its first
    card and the card with ✅ Confirm receipt: one bale a line while that
    fits, else by design and shade), the notices of a delivery and of a
    confirmed or cancelled receipt, the seals (fitted together with the
    photo line and the file's link added under them) and the photo captions
    (fitted with their opening words). A card too long even with no bale
    number at all (forty lines of very long design codes and shade names)
    goes out with its first whole lines and
    `This card is too long to show in full. 📦 view all on the transfer's
    card lists every bale.`, with every button. `📦 view all` always lists
    every number: a list too long for one message goes out in several, each
    filled, and a piece that starts inside a design says so
    (`🧵 9100 (continued)` / ` • Shade 1, continued: …`). One test drives
    whole transfers of 15, 252, 480 and 840 bales through every step, and
    through decline, send-back, reject after a part, a cancelled receipt,
    the lists and the reminders, on a bot that refuses what Telegram refuses
    and keeps every refusal, the swallowed ones included: none.
17. **A Send whose answer is an error** draws `⚠️ The transfer may not have
    been sent` with the reason and `🔄 Try again`. The write may have landed
    before the error, so the card does not claim to know. Try again is the
    same send: a transfer that did go out is found and never raised twice,
    and whoever was not told yet (the dispatcher, the admins, the receiving
    store) is told then, each once (a step is marked done only when its
    message went out; the admins admin by admin). When that transfer was
    declined in between, Try again
    and Cancel both show it (`🚚 Transfer <ref> went out, and it is closed
    now`) and raise nothing. `❌ Cancel` looks at the queue first: a transfer
    that went out is not called cancelled (the card says it went out and who
    can decline it). Until the answer is known the request cannot be edited.
18. **Built by the helpers, decided by them** (section 16 drew neither way):
    on the transfer's own view the buttons come in this order: Name the
    customer, Change / Add needed-by date, the bale and document chips, Less;
    `◀ Less` returns to the notice's shape with its short line; the My
    Requests list is plain text, so a name is printed there as typed.

### Found on the way and fixed (older than this build)

- **The admins' "receive mismatch" warning could never be delivered**
  (FIX-TRFWARN). When a receipt flips fewer rows than the dispatch logged,
  every admin is warned and the receiver's card says "admins notified". The
  warning named its audit event with a bare underscore in a Markdown message;
  Telegram refuses such a message and the send was best-effort, so no admin
  was ever warned. Fixed in its own commit, with a test that reads the
  message the way Telegram does.
- **A staff name with `_` or `*`** made Telegram refuse the transfer's own
  view (the Dispatcher / Receiver line), and printed a stray backslash in
  the waiting line. See point 12.
- **Messages of a large load that reached nobody** (each was longer than
  one Telegram message, and the send was best-effort): the admins' dispatch
  approval card (from about 500 bales on 40 lines), so nobody could approve
  the dispatch; the card with ✅ Confirm receipt for a receipt of about 150
  bales or more, so that receipt could not be confirmed from its card; the
  receiver's card after a confirmed or a cancelled receipt of a large load;
  the receipt photo forwarded to the admins (its caption listed every
  bale). See point 16.
- **🧮 Reconcile dispatch doc on the bale list did nothing but close the
  list.** Every transfer tap first takes down the person's open document
  and list views; the list's own Reconcile button went through that sweep
  too, so the list was deleted before it could be redrawn with the result.
  The tapped list now stays (`ephemeralDocs.sweep(…, { except })`).

### Found on the way, not changed

- The points of section 13 and of "Found while recording, not changed" in
  section 16 stand as they were, except the ones this build fixes (everyone
  on a transfer can open it; a short load is told; My Requests; the ghost
  finder).
- The approving admin's own reply to ✅ Approve of a customer request reads
  "Changes applied." and nothing more (`approvalEvents.js`, not touched).
- When an approval is refused by the code that carries it out (a name that
  exists, a customer already created), the admin's message opens
  `Approved but execution failed:` although the request is still waiting.
  That is the wording of every such refusal (`approvalEvents.js`).
- The ➕ Add Contact door, older than this build: its receipt after Submit
  prints the raw request id; a name that holds `*` makes Telegram refuse its
  phone step; a request filed as a contact whose last write is refused adds
  a second phonebook row when it is approved again.
- With Settings `ADD_CUSTOMER_APPROVALS` = 2 the first admin's Approve only
  signs; the paths above were tested with one admin approving.
- A typed sentence with the word "send" in it ("Please send three bales to
  Kano") gets the transfer hint card, not the chips card (TXT-3).
- After an admin confirms a receipt, the tapped message becomes the
  receiver's card headed "You are acting for <receiver>" (TRF-22).
- On the old tile only (Settings `TRANSFER_PURPOSE_STEPS` = 0): a Send that
  fails still reads "Could not create the transfer", and a retry that finds
  the transfer tells nobody again (a retry after a decline is shown the
  closed transfer on both tiles). The new tile does both properly
  (point 17).
- The dispatcher ticks every bale by hand (rule 2), 21 chips a line and a
  search by number beyond that: a load of several hundred bales is slow to
  dispatch by design.

### How it was checked

- **Tests.** 4,858 tests pass, 0 fail (`npm test`); smoke 613 ok, 0
  failed; lint 0 errors. 245 of them are new with this build, in 18 new
  test files and 16 changed ones. On the transfer alone, without the audit
  change that waits for its own word, 4,801 pass (the same gate, run on
  that commit). Every card in those tests goes through a bot that
  refuses what Telegram refuses: Markdown it cannot parse, a message over
  4,096 characters, a button over 64 bytes (`test/helpers/telegramMarkdown`).
- **Against the signed-off layout.** All 13 scenarios of the layout were
  driven through the real wizard and the messages compared with the
  recorded cards: 443 messages, every one parses and none is over one
  message; 414 compared with a card, 382 identical, 32 different, and every
  difference is one of the build decisions above or a slip of the
  recording's own rule set (the late notice was never drawn there; one date
  was a day off). No fault of the build.
- **A first review** by four independent reviewers, one lens each (the
  wizard, the services, the cards, and a mutation run that broke the code
  183 times to see whether a test notices), each finding then attacked by a
  second reviewer. 32 findings, none refuted. After the second reviewer, 3
  were major: an approval that created the customer could still be
  rejected, which told the transfer "not approved" about a customer who
  existed; a retried approval could take a customer of the same name that
  another request had created; and the Name / Change-date buttons could not
  be reached from the lists once a dispatch was logged or the goods had
  arrived. All three sit in the approval of a new customer after a refused
  sheet write, or in a missing button: none wrote stock or money wrongly.
  The mutation run: 142 of 183 deliberate faults were caught; of the 41
  that were not, 16 could not change an outcome and 25 could. 23 tests were
  added for those and every one of the 24 faults planted again was caught.
- **A second review** of the fixes, two reviewers with a second reviewer
  each: 8 findings (none major), all confirmed. The largest: the people on
  a transfer could be told a decision early and then again (closed by
  "not approved only once the request is closed"); a card of a very large
  load that could not be delivered (point 16); and "Nothing was sent" said
  when the write had in fact landed (point 17).
- **A third, narrow check** of the last fixes, two reviewers with a second
  reviewer each: 10 findings, none major (6 minor, 4 cosmetic), all
  confirmed, all closed: the "told once" rule above (three of them), the
  retried Send after a decline, the size rule measured on what Telegram
  shows, the receiver's message after a confirmed receipt, the step-7 line
  after a rejection, the multi-message list, the plain copy. They also
  noted three older faults (the Reconcile button, an uncapped caption, two
  uncapped notices): fixed. The end-to-end size test written for these
  fixes then found three more messages a large load made undeliverable
  (the card with ✅ Confirm receipt, the receiver's card after a cancelled
  receipt, a heading counted outside its card): fixed. 33 deliberate faults
  were planted in this round's fixes, one at a time: every one is caught by
  a test (four only after the test was extended).
- **A fourth check**, of the third round's fixes, two reviewers with a
  second reviewer each: 5 findings, none major (3 minor, 2 cosmetic), all
  confirmed, all closed: the hourly pass did not reach a transfer already
  received; a settling write that landed and then answered with an error
  told nobody; the admins' step of the Send announcement was marked done
  whatever happened; a card of very wide lines could still be too long;
  seals and captions kept a wider margin than they needed. The same
  reviewers compared 400 random ordinary transfers (1 to 60 bales, every
  state) card by card with the code before the size rule: not one byte
  differs. They ran 300,000 random strings through the bot's reader of
  Telegram's Markdown and through the test helper: no disagreement. They
  raced a decision against readers and the reminder: everyone was told
  once. 10 deliberate faults were planted in these last five fixes: each is
  caught by a test. **These last five fixes were not checked by another
  reviewer**: the checking stops here.
- **What was not checked.** Nothing has run on a phone, on live Telegram or
  on the live sheet. The guides' cards are the bot's own, drawn offline.

### The owner's live check (it is live since 15-Dec-2026)

Use made-up small quantities of a real design; every step below writes a real
transfer request, so decline the ones you do not want to move.

1. **Several lines, for a customer.** 📦 Inventory → 🔁 Move Stock → 🚚
   Transfer Stock → a store → a design → a shade → a number → `➕ Add more
   goods` → another shade → a number → the receiving store → the people →
   "Who is it for?": tap a customer → `In 3 days` → the confirm card reads
   `👤 For customer …` and `📅 Needed by …` → ✅ Send. The dispatcher's card
   and the admins' notice carry the same two facts; the receiving store gets
   one line that goods are coming.
2. **Store stock.** The same with `🏬 Store stock, no customer`: no date is
   asked.
3. **Name later.** From a phone whose store is not the receiving store's
   city: step 7 shows no customer and says who names one → `📨 Name later` →
   a day → Send. On an admin phone the notice carries `👤 Name the
   customer`: name one. Everyone on the transfer gets one line.
4. **A new customer.** `❔ Not listed` → `➕ New customer` → the name, the
   phone, skip the card → Submit. The transfer comes back at the date; pick
   a day and send it. Approve the customer from 🛂 Approvals: the transfer's
   card now reads `👤 For customer <name>` and its people get one line.
5. **The date.** Open the transfer from 📨 My Requests → `📅 Change
   needed-by date` → another day: everyone gets one line.
6. **The same goods twice.** Raise the same goods again for another customer
   from another employee's phone: the card names the open order and offers
   `⧉ Send as a second order`.
7. **Late.** Leave one transfer open past its day: within the hour after
   midnight the person who raised it and the admins get one late notice,
   once.
8. **The valve.** Settings `TRANSFER_PURPOSE_STEPS` = 0: the tile is the old
   one. Back to 1.

### Before and after the deploy (owner steps)

- **Stores of one city are one area only once the Locations register is
  filled**: `node scripts/seed-locations.js`, then `--commit` (the open step
  of CRM-R1). Until then an employee sees a store's customers only when that
  store is on the employee's own Users row.
- **Customers appear under a store** by Customers column N (`stores`); a
  blank cell is offered everywhere (CUS-3). `node
  scripts/backfill-customer-stores.js` fills it from the sold history.
- **Read the dry-run list before `scripts/decline-ghost-transfers.js
  --commit`** (TRF-20 step 2): a marked second order no longer makes the
  first one a ghost, and the list says "second order, same goods as".
- **Staff guides**, rebuilt from the bot's own cards:
  `docs/TRF_TRANSFER_REQUEST_GUIDE.pdf` (5 pages, raising a transfer) and
  `docs/TRF-21_PARTIAL_RECEIPT_GUIDE.pdf` (13 pages, receiving in parts,
  now with the admin's confirm step of 07-Oct-2026). Rebuild:
  `python3 scripts/build-transfer-request-guide.py` and
  `python3 scripts/build-transfer-receipt-guide.py`; each build stops if a
  card or a quoted phrase is not what the bot draws.
