# APR-OLD: an old request asks before it is approved, and every approver has a name

**Status: SHIPPED 20-Dec-2026** (built 19-Dec; owner, 19-Dec: "Go with the
recommendation. Please finish up your build."). Four changes, one commit
each, and one small fix the review of them found:

| Commit | Change |
|---|---|
| `FIX-USAGEDUR` | The usage log no longer loses a batch because one figure does not fit. |
| `APR-NAME` | Every approver is shown by name; a Telegram name carries the number beside it. Old records too. |
| `ADM-1` | 👥 Manage Users opens with the admins, by number and name. |
| `APR-OLD` | Before an admin approves a request that has waited 14 days or more, the bot asks. |
| `FIX-DUPNOTE` | ⧉ Reject as duplicate asks the same admin question as the reject it hands over to (section 2.5). |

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
   is one of the owner's admins (the id ends 7067). That id has no named row
   on the Users sheet and none on PendingUsers. The bot hid the person's
   Telegram name because of fault 2.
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
  500 rows are tried one by one, the pass gives up after ten refusals in a
  row, and one warning line says how many were kept and how many refused.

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
- **Two lookups of one person at the same moment** (one with a bot, one
  without) cannot undo each other: the slower one, when it found nothing
  and could not ask Telegram, never replaces what the other found.
- **Old records.** The sheet is not rewritten. A stored bare number, alone or
  inside a pair (`Krishna + 8794000000`, or the `‖` pair on the
  PaymentRequests sheet), is looked up again each time a record is shown:
  the ✅❌ Decided record, 📨 My Requests (list and card), the 📋 Status
  card, the requester's closing card, a rejected transfer's card, the finance
  card and the Paid / Declined notices of a payment. Anything that is not a
  bare number is shown exactly as stored.
- **A payment's approver pair** is built one name per approver id (from the
  ids the four-eyes rule reads), joined with `‖` as before.
- **Unchanged:** every other use of a person's name (requesters, sellers,
  receivers) reads exactly as before. The approver form is asked for
  explicitly (`{ approver: true }`). The finance seat who paid or declined
  a payment is not an approver: the ✅❌ Decided record names them plainly
  (`💸 Paid by Ali B · …`), as the Paid and Declined notices do.
- **Fixed on the way:** the ✅❌ Decided record's last line was italic with
  the decider's name inside it; a name holding `_` made Telegram refuse the
  whole record. The line is now safe for any name.

### 2.3 ADM-1: the admins on 👥 Manage Users

`src/services/userRoster.js` (new), `src/middlewares/auth.js`
(`isActiveRow`, `isSheetAdminRow`), `showUserManagement` in the main
controller (approved by the owner for this).

The screen now opens with:

```
👑 Admins · 4
• Krishna (777) · you
• Musa (888)
⚠️ No name on the Users sheet:
• Musa K (8794000000) · name from Telegram
• 9990001111 · no name found
They approve in 🛂 Approvals. The list is the Railway variable ADMIN_IDS.

⚠️ Admin role on the Users sheet, not in ADMIN_IDS:
• Office (5151)
They cannot approve in 🛂 Approvals. Where the bot checks the admin role
instead of that list, they pass. Among other things:
• a request of theirs that needs two admins is approved by one admin
• they get the task manager's tiles: Assign Task, Snap Task, Team Tasks,
  Pending Sign-off
• they approve transfer dispatches and confirm receipts, and a transfer
  they dispatch themselves moves stock at once
• they see customer balances and ledgers
• where their department lists the tile, they open 👋 Pending Users and
  the promote and deactivate doors
To end it, change the role on their Users row.
```

- The first list is the Railway `ADMIN_IDS` variable, in its order, each id
  once. These are the only people who can approve in 🛂 Approvals.
- A name is taken from the Users rows the screen has already read; only an
  admin with no named row is looked up further (PendingUsers, then
  Telegram). The tails say where it came from: `name from Telegram` ·
  `no name found` · `name not read in time, open again` (Telegram did not
  answer within four seconds) · `not a Telegram id: nobody can use it` (a
  typing mistake in the variable).
- An admin whose Users rows are all switched off is marked
  `row switched off on the Users sheet, still an admin`: the Railway list
  still lets them approve.
- **The second block appears only when it has someone to name**: a person
  with the admin role on an ACTIVE Users row who is not in `ADMIN_IDS`. The
  lines under it say what the code does for such a person today; each was
  read in the code that grants it, and the list is not complete ("among
  other things"). It changes nothing: it makes visible what was already so.
  The list was corrected three times by independent review. The first cut
  said such a person could reject a duplicate and ask to revert a sale
  (neither holds) and left out the line that matters most (a payment they
  raise needs ONE approval). The second said the bot treats them as an
  admin "in most other places" (the admin tiles of 👥 Human Resources and
  every approval card go by `ADMIN_IDS`), that they open the add-employee
  door (its tile asks `ADMIN_IDS`) and see the trial balance (reached only
  when the AI may read typed text): all three were cut. The third said
  their menu is their department's, when the task manager's four tiles are
  added to it whatever the department lists and although they manage
  nobody; and that they enter without approval what an admin does, when
  the doors where an admin writes directly (⚡ Quick Add, 🗂 Manage Catalog
  Stock, ➕ Add Warehouse) ask `ADMIN_IDS`. Both sentences were cut, the
  task tiles were named, and the line about transfers now says the part
  that moves stock. Each line that was added is held against the code by a
  test (the task tiles through the real menu; the direct dispatch beside
  the transfer gate's own tests), so a later change of the code fails a
  test instead of leaving the screen wrong.
- The block is drawn in the admin's own chat with the bot only. Elsewhere
  one line says to open the screen there.
- A block that cannot be built says so in one line and the user list still
  shows.
- **Fixed on the way (FIX-USERSMD):** a user name, department or store
  holding `_` or `*` made Telegram refuse the whole screen. The user rows
  are now drawn safely.

To give an admin a proper name: add a row for that id on the Users sheet
(➕ Add Employee with the same id). The number then disappears from the
records, because a Users-sheet name stands alone.

### 2.4 APR-OLD: an old request asks first

`src/services/oldRequestGate.js` (new), insertions in
`src/events/approvalEvents.js` (approved by the owner for this), two
callbacks in `src/services/approvalGate.js`, one line in
`src/flows/approvalsInboxFlow.js`.

Before an admin's ✅ Approve on a request that is **14 days old or more** is
taken, the bot replies to the tapped card:

```
⚠️ This request is 157 days old
Add warehouse · Cashmere
Raised by Krishna · 15-Jul-2026
[✅ Approve anyway]  [❌ Reject]
```

- **Nothing is signed, written or started until ✅ Approve anyway.** The
  request's own card keeps its buttons meanwhile, and nobody else is told
  anything.
- **✅ Approve anyway** and **❌ Reject** decide nothing by themselves. Each
  hands the tap to the ordinary approval handler, so every guard runs again
  (admins only, not your own request, already decided, two admins where two
  are needed). The request's own card is sealed as usual; an open 🛂 inbox
  card ends the way an inbox decision ends (`N still pending`). The confirm
  card itself is closed with what was answered
  (`✅ You answered: approve anyway` / `❌ You answered: reject`).
- **Where the question sits:** after the refusals that come first (not an
  admin, decided already, your own request, super-admin only) and before
  the first step that signs, writes or opens anything. A tap that one of
  those refuses is never asked about. Two refusals can only be made further
  down and may therefore follow a question (section 4).
- **Each admin answers for themselves.** On a two-admin request the second
  admin gets their own question. An answer is kept for one hour, in memory,
  per admin and request, so the steps an approval may open afterwards (the
  paying account, a typed amount or rate, the sale wizard, the supplier
  picker) do not ask again. After a restart, or after the hour, the admin is
  asked once more.
- **A step's own figure is carried through the question.** When the question
  falls on a step's button (✅ Approve with 50,000, ✅ Approve with this
  credit, a paying-account chip) because the request grew old or the hour
  passed in between, nothing is saved; ✅ Approve anyway then carries the
  amount, the rate or the account that button carried.
- **A date that cannot be read is asked about**
  (`⚠️ The date of this request cannot be read`), and so is a date more than
  a day in the future (`⚠️ The date of this request is in the future`). A
  date is read the way the card prints it: `12/06/2026` is the 12th of June.
- **The routing chips of a person request** (🛒 Customer · 📒 Contact ·
  🕸 Network) ask BEFORE the routing is written, and the card adds
  `You chose: 📒 Contact`; ✅ Approve anyway then files the person that way.
  A place picked in the network is kept across the question. On an admin's
  own request the handler's refusal comes first and nothing is asked; where
  the handler would let the admin approve it (their own customer entry
  while one admin is enough, ACA-1; or the only admin there is), the chip
  asks first like anyone else's, and nothing is written. Should the handler
  ever ask after a routing was saved (the chip's reading and the handler's
  disagreeing), the routing is taken off the row again.
- **A sale wizard picked up again** after a restart asks first.
- **A pick on the supplier picker** of a supply request that was never
  approved asks first (a picker card can sit in a chat for months). The
  question is the tap's one answer and the picker keeps its buttons. The
  card adds `You chose: 🧑 Bello` and its own ✅ Approve anyway button
  carries that person, so the answer assigns the person THAT card names,
  through the picker's own handler: two picks draw two cards and each
  assigns its own person, and the pick holds after a restart and after the
  hour. A stale picker (the request decided, or someone assigned already)
  says so and is not asked about. A re-pick after the supplier declined is
  not asked about: the request was approved already. The pick's own answer
  (`Assigning...`) is best-effort: the request is read first, and a slow
  read no longer drops the pick when Telegram refuses the late answer.
- **The setting:** Settings `APPROVAL_OLD_DAYS`, default 14. `0` switches the
  question off. A missing row, an empty cell or a cell that is not a number
  is 14; a fraction below one day is one day. Live within 30 seconds, no
  deploy.
- **If the question itself fails** (a fault in this code), the fault is
  logged and the approval goes on: a confirmation must never be the reason
  nothing can be approved. If the confirm card cannot be SENT, nothing is
  approved and the admin is told so (`… The confirmation could not be
  shown, so nothing was approved. Tap again in a moment.`).

**A request that cannot be read approves nothing (found by the review of the
first build).** When both reads of the queue failed, the handler used to go
on with no row: every guard was skipped (each starts with "is there a row":
decided already, your own request, super-admin only, the second admin of a
two-admin request), and the executor read the queue by itself, so a read
that succeeded a moment later carried the request out on that one tap. An
Approve now answers
`Could not read this request just now. Nothing was approved. Tap ✅ Approve
again in a moment.` and the 🛂 inbox keeps its card for that next try. A
request that is simply not there behaves as before.

**Not asked, on purpose:**

| Path | Why |
|---|---|
| ❌ Reject | Rejecting an old request is the safe direction. |
| ✅ Mark as done on a sale whose goods are gone | It runs nothing: no stock, no money. |
| A transfer's own admin steps (approve the dispatch, confirm a receipt) | A transfer has its own stages, its own hourly reminder and its own "waited N days" notice. |
| A re-pick after a supplier declined | The request was approved already. |
| The last step of the sale wizard | The wizard only opens after an Approve that was asked. |

### 2.5 FIX-DUPNOTE: ⧉ Reject as duplicate asks the reject's own question

`src/services/approvalGate.js` (`rejectAsDuplicate`). Older than this build
(10-Nov-2026); found while the admins list was being checked.

The chip accepted anyone the bot calls an admin (an id of `ADMIN_IDS`, or
the admin role on the Users sheet), wrote `Duplicate of R-XXXX …` on the
request, and then handed the tap to the ordinary reject, which takes only
an id of `ADMIN_IDS`. A person with the sheet role alone was refused AFTER
the reason was written: the request stayed open carrying a reject reason
nobody had decided. The chip now asks the same question as the reject,
before anything is written. For an admin of `ADMIN_IDS` nothing changes.

## 3. Decided by the agent (say if different)

1. **14 days**, the same age at which the hourly reminder already gives up.
2. **A confirmation, not a lock.** An old request can still be approved; the
   owner asked for a confirm step, not an expiry.
3. **In memory, one hour.** Nothing is written to the sheet for a question.
4. **Fail open** on a fault of the question itself; **fail closed** on a
   request that cannot be read and on a confirm card that cannot be sent.
5. **A Telegram name always carries the number**; a Users-sheet name never
   does.
6. **The sheet is not rewritten** for old records; they are looked up when
   shown.
7. **No boot write.** The bot does not add the `APPROVAL_OLD_DAYS` row to
   the Settings sheet; add it by hand to change the number.
8. **The supplier picker is asked about** when its request was never
   approved (the first build left it out; its review asked for it).

## 4. Known limits

- **A step card is not redrawn by the answer.** When the question fell on a
  step's button (the typed amount, the entered rate), ✅ Approve anyway
  approves with that figure and seals the approval card, but the step card
  keeps its text and buttons. A tap on it afterwards changes nothing and
  then closes it with the usual line.
- **After a restart the carried figure is gone.** The question's memory is
  in memory: ✅ Approve anyway then goes on without the figure and the step
  asks for it again.
- **A question can be followed by a refusal.** Two refusals are made after
  the point where the question sits: the admin who gave the first of two
  approvals tapping ✅ Approve again more than an hour later (`You already
  gave the first approval`), and a step button whose figure has changed
  since. Such a tap is asked about and then refused; nothing is written.
- **❌ Reject on the confirm card of an admin's own customer entry is
  refused.** While one admin is enough for a customer (ACA-1) an admin may
  approve their own entry, so they are asked about an old one; but nobody
  rejects their own request while another admin exists (the older guard
  refuses it), so that card's ❌ Reject answers `You cannot approve your
  own request` after the card already reads `❌ You answered: reject`. The
  request stays waiting.
- The answer is per admin: three admins who each open the same old request
  are each asked once.
- **The 🛂 inbox still shows the age in small print only** (`157d ago` under
  the card, the dot on the group). The question is where the age is said
  plainly.
- A person's Telegram name is what they typed into Telegram. It is shown as
  typed, with the number beside it.
- **Seen, not changed (older than this build):** ✅ Mark as done (no re-run)
  closes ANY waiting request it is pointed at as approved without carrying
  it out; it is offered only on a sale whose goods are gone, and only an
  admin in `ADMIN_IDS` can tap it, but its handler does not check the
  request's kind. The owner's word is needed to narrow it.
- **Seen, not changed:** a person with the admin role on the Users sheet who
  is not in `ADMIN_IDS` is treated as an admin outside 🛂 Approvals (see
  2.3). The screen now says so; whether such a person should have those
  powers is the owner's ruling.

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
| `test/characterization/approverNames.test.js` | through the real controller: the Approver cell, the closing card, the Decided record, My Requests, the status card, a rejected transfer, a payment |
| `test/characterization/manageUsersAdmins.test.js` | the admins block and the user rows on a bot that refuses what Telegram refuses |
| `test/unit/services/oldRequestGate.test.js` | the limit, the date, the verdict, the card, the answer's memory, which message the answer is handed on with, the two buttons |
| `test/characterization/oldRequestConfirm.test.js` | through the real controller: young and old, both buttons, refusals first, a request that cannot be read, two admins, the inbox, the three routing chips, the wizard, the supplier picker, the Settings cell, unreadable and future dates, the gate failing |
| `paymentReceivedAskAdmin`, `returnRateStep`, `paymentPayFrom` (one test each) | the step's own figure carried through the question |
| `test/unit/services/approvalGate.test.js` (one test) | ⧉ Reject as duplicate from an admin by the Users sheet alone writes nothing |
| `test/unit/flows/transferAdminGate.test.js` (one test) | a person with the admin role on the Users sheet alone dispatches a transfer at once, as the screen says |

The controller harness and fifteen older handler tests switch the question
off (`oldRequestGate.forceDays(0)`): their fixtures carry dates of months
ago, or no date, and mean nothing by them. A test of the question switches
it back on. One of the fifteen, the fail-closed guard test, would otherwise
pass whatever the two guards it tests did (a request with no date is asked
about, and the question stops the approval): the review found it.

## 7. How it was built and checked

**Built twice.** The first build was complete and under review on 19-Dec
when the machine the agent works on was replaced. Nothing of it had been
saved to GitHub, so it was lost, with the record of that first review. It
was built again from the proposal and from what that review had found (the
request that cannot be read, section 2.4; the supplier picker, which the
first build did not ask about). Since then every commit is saved to the
session branch on GitHub the moment it is made.

**The gate on what went live:** 5,230 tests pass, smoke 614, lint 0 errors.

**Independent review of the rebuilt code, three rounds, each finding
attacked by a second reader. No major fault in any round:** nothing was
found that approves, assigns or rejects a request it should not, or that
touches stock or money.

| Round | Read by | Found | What was done |
|---|---|---|---|
| 1. The whole build | four readers (the question; the names; the admins list and the usage log; the tests) | 15 points: 11 confirmed, 3 in part, 1 refuted | The supplier pick answered the tap and took the buttons off before the question: reordered. An admin's own person request had its routing written before the question: the chip now asks first. Two lookups of one person at once could undo each other: closed. The finance seat who paid was printed as an approver: plain again. The admins list said two things that do not hold: rewritten; one of them led to FIX-DUPNOTE. A fail-closed test passed whatever the guard did: the question is now switched off in fifteen older handler tests. Two points were recorded as known limits (section 4). |
| 2. The corrections of round 1 | three readers | 5 points and 2 more from the second readers | The own-request routing and the name lookup were found sound. The supplier pick was kept in one memory slot per admin and request, so two picks, or a pick after the hour, could assign the wrong person: the pick now rides the confirm card's own button and the card names the person. A slow read could drop the pick's answer: best-effort now. The admins list still said three things that do not hold: cut. |
| 3. The corrections of round 2 | two readers | 4 points on the admins list: 1 confirmed, 3 in part | The supplier pick was found sound (how the button's tail is read, the 64-byte limit with real ids, a crafted or stale tail, two cards, the answer after a restart). The admins list said the person's menu is their department's: the task manager's tiles are added to it. Rewritten a third time, and each line that was added is now held against the code by a test (section 2.3). |

**Faults planted in the code to test the tests.** In round 1, 113
one-line faults were planted in the nine source files of the build: 100 were
caught by a test at once. Of the other 13, seven could change an outcome,
and all seven fail the suite today (tests were added for six; the seventh,
the wait for Telegram taken away, was already stopping the run in a way the
counter did not read). The last six cannot change what the bot does: a
limit moved by one millisecond or to an hour no clock shows, a guard that
is never false where it stands, a pass over the separators of a pair. The
corrections of rounds 1 to 3 were checked the same way by hand: 13 more
faults, each caught (one after a test was added for it).

**Not read by another reviewer:** the third rewrite of the admins list
(the text of an information block and its tests). It was checked by its
tests, by three planted faults, and by the full gate.

**Nothing has run on a phone, on live Telegram, on the live sheet or on the
live database.** Every test ran on stand-ins. Two things rest on Telegram
doing what its documentation says: it gives the bot the name of a person
who has opened the bot (`getChat`), and it shows only the first answer to
a tap. The owner's live check (section 8) is the first real run.

**Privacy.** The id of the admin of that morning is not written anywhere
in the repository; every id and name in the tests is made up.

## 8. The owner's live check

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
