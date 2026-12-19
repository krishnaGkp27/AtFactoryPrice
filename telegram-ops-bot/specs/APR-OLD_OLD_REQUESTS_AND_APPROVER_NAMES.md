# APR-OLD: an old request asks before it is approved, and every approver has a name

**Status: SHIPPED 19-Dec-2026** (owner: "Go with the recommendation. Please
finish up your build."). Four changes, one commit each:

| Commit | Change |
|---|---|
| `FIX-USAGEDUR` | The usage log no longer loses a batch because one figure does not fit. |
| `APR-NAME` | Every approver is shown by name; a Telegram name carries the number beside it. Old records too. |
| `ADM-1` | 👥 Manage Users opens with the admins, by number and name. |
| `APR-OLD` | Before an admin approves a request older than 14 days, the bot asks. |

Rule: `docs/BUSINESS_RULES.md` §27.

---

## 1. What happened

On 19-Dec-2026, 09:26 to 09:32 (Lagos), ONE admin went through three groups
of the 🛂 Approvals list, newest first, and approved everything in them: at
least 21 requests in six minutes.

- Seven were the owner's 📥 Photos from Drive requests of that week. Those
  were waiting for a second admin, as intended.
- Fourteen had waited **99 to 222 days**: old catalogue photos (among them
  the four `drive-import` photos of July), two `Add warehouse` requests of
  July, one request of the samples group, and three requests about people
  from June and July (two people added, one switched off).

Each old request was carried out against the records of THAT day, not of
the day it was raised: a person was added with the department and stores
asked for months earlier, a person was switched off, a photo of May replaced
the design's newer picture for the same container.

The owner saw it on his own phone as a row of closing cards that read

```
✅ Approved · 1 of 1
…
✅ <a ten-digit number> · 19-Dec 09:26
```

and asked: *"I can see all these approvals being approved by a user whose
number is shown, but there is no name for that. Let me know how I will get it
and who this user is. … There could be an approval made by mistake."*

What the investigation established (from the bot's own logs on Railway; the
live sheets were not read):

1. **Who.** Only an id in Railway `ADMIN_IDS` can tap Approve, so the number
   is one of the owner's admins. That id has no named row on the Users sheet
   and none on PendingUsers. The bot hid the person's Telegram name because
   of fault 2.
2. **The name fault.** The approval executor has no bot. It looked the
   approver up first, found no Users row, and the bare id went into a
   ten-minute name cache. The card built a moment later WITH the bot was
   served that cached id and never asked Telegram. The Approver cell of the
   ApprovalQueue sheet, the ✅❌ Decided record, 📨 My Requests and the
   📋 Status card therefore all carried the number.
3. **No rule for an old request.** A waiting request never expires. Its
   ✅ Approve works at any age and nothing asks first. The hourly reminder
   stops after 14 days, but the 🛂 inbox keeps the buttons for ever and shows
   the age only in small print.
4. **The usage log.** The approval handler logs how long the request had
   waited, in milliseconds. A request older than 24.8 days does not fit the
   integer column, and Postgres refused the whole 15-second batch: 86 usage
   events were lost that morning. No approval and no sheet was affected.

## 2. The four changes

### 2.1 FIX-USAGEDUR: one figure that does not fit no longer costs the batch

`src/services/usageTracker.js`.

- A duration or step count outside 0 to 2,147,483,647 (or not a whole
  number) is stored as empty, and the real figure is kept in the event's
  `meta` as `durationMsRaw` / `stepsRaw`. The column is not widened: the
  nightly rollup casts it to an integer.
- Text is cleaned of the two things Postgres refuses in text and JSON: a NUL
  character and a lone surrogate.
- When Postgres still refuses a whole batch for a DATA error (SQLSTATE class
  22 or 23), the batch is inserted again row by row, so one bad row costs
  one row. Any other error (a lost connection) behaves as before. At most
  500 rows are tried one by one; one warning line says how many were kept
  and how many were refused.

### 2.2 APR-NAME: an approver is shown by name

`src/services/approvalCards.js` (`lookupUser`, `approverText`,
`resolveUserLabel`), `src/services/approverStamp.js` (`labelFor`, `nameOf`,
`displayLabel`, `refreshTrail`), `src/services/adminNotice.js` (`boundBot`).

- **Where a name comes from**, in this order: the Users sheet; the
  PendingUsers sheet; the name the person gave Telegram; nowhere.
- **How an approver is printed:**
  - a Users-sheet name stands alone: `Musa`;
  - any other name carries the number: `Musa K (8794000000)`. A Telegram
    profile name is chosen by its holder, so it never stands alone on a
    record of who approved;
  - no name anywhere: the number.
- **The fault is closed in three places.** A "no name" found WITHOUT
  Telegram is never served to a caller who can ask Telegram. A "no name"
  FROM Telegram is believed for one minute, a name for ten. The executor's
  stamp uses the bot bound at boot, so the Approver cell itself now gets the
  name.
- **Telegram is never waited for more than three seconds.** The stamp is
  written on the way to closing a request; a slow answer prints the number,
  and the next reader asks again.
- **Old records.** The sheet is not rewritten. A stored bare number, alone or
  inside a pair (`Krishna + 8794000000`, or the `‖` pair on the
  PaymentRequests sheet), is looked up again each time a record is shown:
  the ✅❌ Decided record, 📨 My Requests (list and card), the 📋 Status
  card, the requester's closing card, the finance card. Anything that is not
  a bare number is shown exactly as stored.
- **Unchanged:** every other use of a person's name (requesters, sellers,
  receivers) reads exactly as before. The approver form is asked for
  explicitly (`{ approver: true }`).

### 2.3 ADM-1: the admins on 👥 Manage Users

`src/services/userRoster.js` (new), `showUserManagement` in the main
controller (approved by the owner for this).

The screen now opens with:

```
👑 Admins · 4
• Krishna (777) · you
• Musa (888)
⚠️ No name on the Users sheet (name from Telegram):
• Musa K (8794000000)
• 9990001111 · no name found
Set in Railway: ADMIN_IDS
```

- The list is the Railway `ADMIN_IDS` variable, in its order, each id once.
  These are the only people who can approve a request.
- An admin whose Users rows are all inactive is marked `· row inactive`
  (the Railway list still lets them approve).
- People who are admin on the Users sheet only are named on one line as
  people who cannot approve requests.
- The names are looked up together and the whole block waits at most three
  seconds; a block that cannot be built says so and the user list still
  shows.
- **Fixed on the way (FIX-USERSMD):** a user name holding `_` or `*` made
  Telegram refuse the whole screen. The user rows are now drawn safely.

To give an admin a proper name: add a row for that id on the Users sheet
(➕ Add Employee with the same id). The number then disappears from the
records, because a Users-sheet name stands alone.

### 2.4 APR-OLD: an old request asks first

`src/services/oldRequestGate.js` (new), three insertions in
`src/events/approvalEvents.js` (approved by the owner for this), two
callbacks in `src/services/approvalGate.js`.

Before an admin's ✅ Approve on a request that is **14 days old or more** is
taken, the bot replies to the tapped card:

```
⚠️ This request is 157 days old
Add warehouse · Cashmere
Raised by Krishna · 15-Jul-2026
[✅ Approve anyway]  [❌ Reject]
```

- **Nothing is signed, written or started until ✅ Approve anyway.** The
  request's own card keeps its buttons meanwhile.
- **✅ Approve anyway** and **❌ Reject** decide nothing by themselves. Each
  hands the tap to the ordinary approval handler, so every guard runs again
  (admins only, not your own request, already decided, two admins where two
  are needed). The request's own card is sealed as usual; an open 🛂 inbox
  card ends the way an inbox decision ends (`N still pending`).
- **Each admin answers for themselves.** On a two-admin request the second
  admin gets their own question. An answer is kept for one hour, in memory,
  per admin and request, so the steps an approval may open afterwards (the
  paying account, a typed amount or rate, the sale wizard) do not ask again.
  After a restart the admin is asked once more.
- **A date that cannot be read is asked about** (`⚠️ The date of this
  request cannot be read`).
- **The routing chips of a person request** (🛒 Customer · 📒 Contact ·
  🕸 Network) ask BEFORE the routing is written, and the card adds
  `You chose: 📒 Contact`; ✅ Approve anyway then files the person that way.
- **A sale wizard picked up again** after a restart asks first.
- **The setting:** Settings `APPROVAL_OLD_DAYS`, default 14. `0` switches the
  question off. A missing row, an empty cell or a cell that is not a number
  is 14. Live within 30 seconds, no deploy.
- **If the question itself fails** (a fault in this code), the fault is
  logged and the approval goes on: a confirmation must never be the reason
  nothing can be approved.

**Not asked, on purpose:**

| Path | Why |
|---|---|
| ✅ Mark as done on a sale whose goods are gone | It runs nothing: no stock, no money. |
| A transfer's own admin steps (approve the dispatch, confirm a receipt) | A transfer has its own stages, its own hourly reminder and its own "waited N days" notice. |
| The supplier picker of a supply request | It follows an Approve that was already asked. |
| The last step of the sale wizard | The wizard only opens after an Approve that was asked. |
| ❌ Reject | Rejecting an old request is the safe direction. |

## 3. Decided by the agent (say if different)

1. **14 days**, the same age at which the hourly reminder already gives up.
2. **A confirmation, not a lock.** An old request can still be approved; the
   owner asked for a confirm step, not an expiry.
3. **In memory, one hour.** Nothing is written to the sheet for a question.
4. **Fail open** on a fault of the question itself (see above).
5. **A Telegram name always carries the number**; a Users-sheet name never
   does.
6. **The sheet is not rewritten** for old records; they are looked up when
   shown.
7. **No boot write.** The bot does not add the `APPROVAL_OLD_DAYS` row to
   the Settings sheet; add it by hand to change the number.

## 4. Known limits

- After ✅ Approve anyway on a card whose original is gone (deleted, or its
  buttons already removed), the confirm card stands in for it. If that
  approval then opens a picker (two paying accounts), the confirm card keeps
  its two buttons after the request is decided; a tap on them answers
  `Already approved`.
- The answer is per admin: three admins who each open the same old request
  are each asked once.
- The Paid / Declined notices of a payment and a transfer's waiting line
  still print names as before (they name the payer and the holder, not an
  approver).
- A person's Telegram name is what they typed into Telegram. It is shown as
  typed.

## 5. Still open from the investigation (the owner's checks)

Not changed by this build:

- **The two warehouses approved that morning** are now offered wherever a
  store is picked. If the real stores are spelled differently there are two
  names for one store. No bot screen removes a warehouse: edit the Settings
  cell `WAREHOUSE_LIST`.
- **The old photos.** An approved old photo replaced the design's current
  picture for the same container. A replaced picture has no restore button:
  send the right one again.
- **The three people requests** (two added, one switched off): check their
  department and stores on 👥 Manage Users.
- The bot downloads Drive files of the old `drive-import` requests with a
  scope that reaches only files it created, so those photos could not be
  fetched.
- `Add warehouse` takes one admin.
- 👥 Manage Users lists a deactivated person with no mark.

## 6. Tests

| File | What it pins |
|---|---|
| `test/unit/services/usageTracker.test.js` | figures that do not fit, text that Postgres refuses, the row-by-row pass and when it runs |
| `test/unit/services/approverNames.test.js` | where a name comes from, the cache, the approver form, the stamp, stored numbers looked up again, a Telegram that does not answer |
| `test/characterization/approverNames.test.js` | through the real controller: the Approver cell, the closing card, the Decided record, My Requests, the status card |
| `test/characterization/manageUsersAdmins.test.js` | the admins block and the user rows on a bot that refuses what Telegram refuses |
| `test/unit/services/oldRequestGate.test.js` | the limit, the verdict, the card, the answer's memory, the buttons |
| `test/characterization/oldRequestConfirm.test.js` | through the real controller: young and old, both buttons, refusals first, two admins, the inbox, the routing chips, the wizard, the Settings cell, an unreadable date, the gate failing |

The controller harness and the older handler tests whose requests carry no
date switch the question off (`oldRequestGate.forceDays(0)`); a test of the
question switches it back on.

## 7. The owner's live check

1. 👥 Human Resources → 👥 Manage Users: the screen opens with
   `👑 Admins`, each with a number and a name. The admin of that morning is
   the one under `⚠️ No name on the Users sheet`. Add a Users row for that
   id to give them a proper name.
2. 🛂 Approvals → ✅❌ Decided → one of the requests approved on 19-Dec:
   the record names the approver (`<Telegram name> (<number>)`), no longer
   the number alone.
3. Raise any small request from an employee's phone and approve it from an
   admin phone: it is approved at once (it is young).
4. Have an admin tap ✅ Approve on a request older than 14 days (any left in
   🛂 Approvals): the question appears as a reply, the request is still
   waiting, ✅ Approve anyway approves it, ❌ Reject rejects it.
5. Settings sheet: add the row `APPROVAL_OLD_DAYS` with `0` and the question
   stops; delete the row (or type 14) and it is back.
