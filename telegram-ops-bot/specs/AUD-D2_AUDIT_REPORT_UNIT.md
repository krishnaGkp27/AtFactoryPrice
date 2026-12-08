# AUD-D2 — The audit report arrives in the store's unit: Lagos in bales, Kano in thans, moved by two admins

**Status: BUILT 05-Dec-2026, tested offline only. NOT deployed** (it goes live on
the owner's word).

## The owner's words

05-Dec-2026, with a screenshot of the admins' 📊 Audit delta card for IDUMOTA in
its thans view (`9060 · 📉 4–5t short`, `1 bale missing (of 5, 5, 5, …` about a
hundred sizes `… on the book)`, `Store: … ±7–10t short uncertain`):

> "When, in the case of stores present in Lagos (that is, cashmira, Chinos,
> Idumota), the reconciliation audit report, the audit delta which I have
> attached in the image, must be counted in bales unless and otherwise there
> is any design where it is opened and entered as Bales + bundles(thans) and
> we have bundles available in the store as well. Make a thumb rule which
> will only get toggled for any store by two admin approvals. Let me know
> your final layout before implementation."

On the layout and its four questions, the same day:

> "Go with all your recommendations"

## What he approved (the four answers)

| # | Question | Answer (the recommendation) |
|---|---|---|
| 1 | Audit only, or the whole store? | **The audit report only.** The 📐 Display Units switch is not used and not changed: it also changes how a store's sold, supplied and returned goods are listed, inside the all-stores reports too. |
| 2 | What is "two admins"? | **One admin asks, a different admin approves.** Only admins can ask. |
| 3 | A bale opened since the last count | **`book 12B → counted 11B + 4t`, `1t short`**: the design shows its loose thans. It is not forced into bales. |
| 4 | The chip on a Lagos card | **It stays**: thans are one tap away. |

His yes also covered a new request type for the switch (`set_audit_unit`, in
`ALWAYS_APPROVAL_ACTIONS` and `DUAL_ADMIN_ACTIONS` of `src/risk/evaluate.js`)
and three changes to the layout he locked on 29-Oct (AUD-D1).

## 1. The rule

The unit the admins' audit delta card **arrives** in:

| The store is in | The card arrives in |
|---|---|
| Kano | thans (as before) |
| any other city | bales |

- The city is the one the audit tile groups the store under
  (`warehouseAuditFlow.locationOf`): Settings `LOCATION.<store>` when there is
  such a row, else a store whose name contains "kano" is Kano and every other
  store is Lagos. So IDUMOTA, the Cashmere store, the Chinos store and the
  Lagos warehouse arrive in bales, Kano office stays in thans, and a new store
  follows its city with nothing to set.
- One store can be moved to the other unit by two admins (section 3). The move
  is one Settings row, `AUDIT_UNIT.<store>` = `bales` or `thans`.
- A row with any other word, an empty cell, or no row is the rule. A Settings
  sheet that cannot be read is the rule. The card always goes out.

**Only the arriving view changes.** Not changed: how the auditor counts and
what he is told (his reply stays blind), the StockTakes rows, the match /
recount decision, the 🚩 flag card, cards already sent, Kano office's card,
🔬 Deep inspect and its own setting `AUDIT_MODE.<store>`, 📐 Display Units and
every sale screen. The chip still cycles all three views on every card.

## 2. The card

How each design reads in the bales view (his rule of 29-Oct, unchanged):

| The design in that store | It reads |
|---|---|
| Sealed bales on both sides | bales: `book 10B → counted 9B` |
| Bales and loose thans | both: `book 266B + 4t → counted 266B + 6t` |
| Every bale opened | thans: `book 7t → counted 6t` |

The card of 4 Dec as it now arrives for IDUMOTA (pinned word for word; the
44200 split is an example):

```
📊 Audit delta — IDUMOTA · counted by Abdul · 04-Dec-2026
Counted vs book · sealed bales + loose thans, as counted

9060 · 📉 1B short
   book 10B → counted 9B · recount asked

9121 · 📉 1B short
   book 104B → counted 103B · recount asked

9122 · 📈 1B over
   book 112B → counted 113B · recount asked

44200 · 📈 2t over
   book 266B + 4t → counted 266B + 6t · recount asked

Store: 📉 2B short · 📈 1B over · net 📉 1B · 📈 2t over

✅ 11 matched the book exactly
[🔁 Show both]
```

A bale opened since the last count, 4 of its 5 thans found:

```
9045 · 📉 1t short
   book 12B → counted 11B + 4t
   1 bale opened (5t) · 4t found · recount asked
```

Three changes to the card, in **every** view and for every store:

1. **The Store line names bales first and adds the net of each unit** when it
   went both ways: `Store: 📉 2B short · 📈 1B over · net 📉 1B · 📈 2t over`.
   A net of nothing reads `net = 0B` (it used to print an up arrow with 0).
2. **A zero part is not printed**: `12B`, never `12B + 0t`; `counted 19t`,
   never `0B + 19t`. A side with nothing counted reads `0B` on a design that
   is sealed bales on both sides, else `0t`. In the both view a side already
   written in thans alone carries no second than figure.
3. **Bale sizes are folded**: `1 bale missing (book: 85 bales of 5t, 9 of 4t,
   10 of 3t)` replaces one number per bale. The short sum of the 29-Oct layout
   stays (`3 bales opened (6+5+5 = 16t)`); beyond six terms it is folded
   (`10 bales opened (5t each = 50t)`, `12 bales opened (4 bales of 6t, 8 of 5t
   = 64t)`).

And the card is kept within one Telegram message. A card over 4,096 characters
was refused by Telegram and reached nobody; the failure was only logged. A card
that fits is printed whole, as before. Only a card that does not fit is cut:
every design that still fits beside the "more designs" line is printed whole
(never cut in the middle), the rest are named by code on that line (`…and 12
more designs not shown here: 9060, 9121, …`), and the Store line always counts
every design.

## 3. The switch

**Where:** 🔍 Warehouse Audit → the store → a row for admins,
`📐 Audit report: in bales` (it names the unit now in force). An employee does
not get the row, and a forged tap from one opens nothing.

The card:

```
📐 IDUMOTA · audit report
Now: BALES (the Lagos rule)
Change to: THANS
Only the audit report changes.
Two admins: you ask, another admin approves.
[✅ Ask to change to thans]
[⬅ Back]
```

- `Now:` says where the unit comes from: `(the Lagos rule)` / `(the Kano
  rule)`, or `(set for this store)` when the store has its own row. For a
  store that was moved, `Change to:` names the rule it returns to:
  `Change to: BALES (the Lagos rule)`.
- **✅ Ask** raises one request and writes no setting. Every OTHER admin is
  sent:

```
🔔 Approval required · R-4F72
From: Krishna

📐 Audit report unit
IDUMOTA: bales → thans
[✅ Approve]   [❌ Reject]
```

  The same two lines are the request's card in 🛂 Approvals →
  `🏭 Warehouse & labels` and in the hourly reminder. 📨 My Requests lists it
  on one line: `📐 Audit report unit · IDUMOTA: bales → thans`.
- The asker's card then reads `⏳ A change to THANS is waiting for another
  admin · R-4F72 · asked by you` / `Nothing changes until another admin
  approves it.`, with 🔔 Remind approvers and 📋 Status.
- **The admin who asked cannot approve it** (`🔒 You cannot approve your own
  request`). A different admin's ✅ Approve applies it at once.
- On approval: the store's Settings row is written, the approving admin's
  reply and the asker's closing card carry `📐 IDUMOTA: the audit report now
  arrives in thans.` (the closing card then ends with its `Ref R-XXXX` line),
  and every other admin is told:

```
📐 Audit report unit changed · R-4F72
IDUMOTA: bales → thans
Asked by Krishna · approved by Musa
Only the audit report of this store changes.
```

- The next audit of that store arrives in the new unit.
- **One request per store at a time**, whoever asks: while one waits, the card
  shows it and offers no second Ask. The Ask reads the waiting list itself,
  under a lock per store, before it raises anything: the rule holds when two
  admins ask at the same instant, when the list cannot be read (nothing is
  raised) and when the approval gate's twin valve (`APPROVAL_TWIN_GUARD`) is
  off.
- A rejection changes nothing; the store can be asked again.
- With no other admin able to approve, nothing can be asked (`🔐 Changing it
  needs two admins, and there is no other admin to approve.`).
- A waiting list that cannot be read is not "nothing is waiting": the card
  says so and offers `🔄 Try again`, no Ask.
- A Settings sheet that cannot be read: the card does not show the city's
  rule as the unit in force. It says the unit is not known, offers
  `🔄 Try again` and no Ask, and the row on the store screen reads
  `📐 Audit report` with no unit. An Ask tapped at such a moment asks nothing
  and the card says so (`The settings could not be read just now. Nothing was
  asked.`). (The delta card itself still goes out, by the rule.)
- The Ask button carries the unit it asks for AND the store it was drawn for
  (`wai:auask:<t|b>:<tag>`). A card drawn before the store was moved cannot
  ask the wrong way (`… is already in thans. Nothing was asked.`), and a card
  left on screen from an earlier visit cannot ask for the store the admin is
  looking at now (`That button was for another store. Nothing was asked.`).
- A request that asks for the unit the store is already in (the row was typed
  by hand since it was raised) moves nothing: its approval says `the audit
  report was already in thans. Nothing changed.` and nobody is told "changed".
- Typed words on the unit card change nothing, and the reply says so: `This
  card works by its buttons. Nothing typed here is added or changed.` /
  `⬅ Back on the card returns to the store.` (Design numbers typed for an
  ➕ Add designs prompt that was left open for this card are not added.)

## 4. As built

| File | What |
|---|---|
| `src/services/auditUnit.js` (new) | The rule (`ruleFor`), the store's own row under any spelling (`overrideIn`), `resolve` (never throws: the delta card) and `resolveStrict` (throws on an unreadable Settings sheet: the card an admin acts on), `viewFor`, `storeTag`; the switch: `payloadFor`, `approvalSummary`, `findOpen` (throws on an unreadable queue), `approversFor`, `pairProblem`, `write`, `applyApproved`. |
| `src/services/auditDeltaViews.js` | The three card changes and the one-message budget (`storeParts`, `foldSizes`, `CARD_LIMIT`). The chip, the key and the rebuild after a restart are unchanged. |
| `src/flows/warehouseAuditFlow.js` | `handleBatchText` sends the view of the store's unit; the admins' row on both store screens, the unit card (`renderAuditUnit`, step `audit_unit`), the ask (`askAuditUnit`); callbacks `wai:au` and `wai:auask:<t|b>:<tag>`. |
| `src/risk/evaluate.js` | `set_audit_unit` in `WRITE_ACTIONS`, `ALWAYS_APPROVAL_ACTIONS` and `DUAL_ADMIN_ACTIONS` (the owner's yes, 05-Dec). Tap-only: not in the intent parser's list. |
| `src/services/approvalRegistry.js` | The request type: `📐 Audit report unit`, one open request per store (refused at the door, whoever asks), its one line. |
| `src/services/approvalCards.js`, `src/flows/approvalsInboxFlow.js` | The label, the two-line card, the 🏭 Warehouse & labels group. |
| `src/services/inventoryService.js` | The executor branch: `auditUnit.applyApproved`. |
| `src/services/adminNotice.js` (new), `server.js` (one line) | A line to every admin from a place that holds no bot (an executor is called without it). Bound once at boot; unbound, the line is logged and nobody is messaged. |

Not touched: `src/controllers/telegramController.js`, `src/events/approvalEvents.js`,
📐 Display Units (`unitDisplayFlow`, `unitDisplayService`), any sheet's columns.
No new sheet. One new kind of Settings row (`AUDIT_UNIT.<store>`), written only
by the executor.

**The two admins, at every layer.** The flow offers the row and the Ask to
admins only. The approval handler refuses the asker's own ✅ Approve while
another admin exists. The executor (`auditUnit.applyApproved`) refuses unless
the asker and the approver are two DIFFERENT admins, so the one case the
handler lets through (a sole admin approving their own request) moves no
store either. An Approve tap is accepted from the Railway `ADMIN_IDS` only
(the house rule of every approval), so "another admin" at the Ask means
another id in that list. Nothing is ever WRITTEN without that pair. The one
thing the executor does without it is close a request that such a pair has
already written (see "no dead end" below): that writes nothing to Settings.

**What an approval writes.** The store's own row: a row the store already has,
under any spelling of the prefix or the name, is the row that is written (two
spellings: both); a store with none gets `AUDIT_UNIT.<store>`. One cell per
row, through `settingsRepository.set`; no list is rewritten. It applies the
requested end state, so a second Approve after a half-finished one changes
nothing twice. AuditLog gets `audit_unit_changed` (store, from, to, changed,
the rows written, who asked, who approved). One change is one line that
counts: a later Approve of the same request, once the admins were told, writes
its line with `repeat: true`.

**What a refused write says** (each is true on its path, and the request
waits):

| What happened | The approver reads |
|---|---|
| The Settings sheet could not be read (nothing was written) | `The audit report of IDUMOTA has not changed: the Settings sheet could not be read right now (…). The request is still waiting. Approve it again from 🛂 Approvals in a minute.` |
| The request could not be marked (nothing was written) | `… has not changed: the request could not be marked right now (…). …` |
| The write failed and the row, read again, does not say the new unit | `… has not changed: the Settings sheet could not be written right now (…). …` |
| The write failed and the row cannot be read again | `It is not known whether the audit report of IDUMOTA changed: the Settings sheet could not be written or read back right now (…). The request is still waiting. Approve it again from 🛂 Approvals in a minute. Approving again changes nothing twice.` |
| The write failed but the row, read again, says the new unit | done: the write landed although its answer was an error |
| The unit was applied, and the request itself could not be marked approved | `Applied. Only the request could not be marked approved (…). Wait one minute, then tap ✅ Approve again from 🛂 Approvals: it closes the request and changes nothing twice.` (not the sale wording of that failure, which names a `Mark as done` button this request does not have) |
| The pair is no longer two admins, an earlier Approve tried to write, and the Settings sheet cannot be read | `Nothing was changed: the Settings sheet could not be read right now, so it is not known whether an earlier Approve of this request already moved the audit report of IDUMOTA. The request is still waiting. Approve it again from 🛂 Approvals in a minute.` |

**Every change is announced, once.** Before its first write an approval notes
on the request itself the unit the store was in (`applyTried.was`) and the
admin whose Approve it was (`applyTried.by`); a later admin's Approve of the
same request is noted beside it (`applyTried.also`). Whether the store changed is
judged against that unit, also by a later Approve of the same request: a
write whose outcome could not be learned is still announced by the Approve
that follows it, and a request for the unit the store was already in is
announced by none. Once the admins have been told, the request notes that too
(`applyTried.told`): an Approve repeated because the request could not be
marked approved writes the same setting again and tells nobody a second time.

**When more than one admin's Approve is needed.** An admin whose Approve could
not be finished read an error. When another Approve then goes through:

- the notice to the other admins (when it had not gone out yet) names every
  admin who approved: `Asked by Krishna · approved by Musa and Office`
  (`Musa, Office and Sani` with three). It also reaches the admins whose
  earlier Approve failed: they are "other admins" at that moment, and it is
  how they learn the store moved. An Approve that only closes a request
  already written ("No dead end" below) is not an approval of the change and
  is not named;
- **once the request is marked approved**, EVERY admin whose earlier Approve
  could not be finished is sent one line (not the admin who closed it: the
  approval itself answers that one):

```
📐 IDUMOTA: the audit report now arrives in thans.
You approved R-4F72 earlier and it could not be finished then; Office has now closed it.
```

That line is sent by the executor after its last write (`afterClosed`, a step
the service hands back; `inventoryService` runs it once the request is marked
approved, and its failure fails nothing). So it is never sent while the
request is still open, and never twice. Who is owed it: the admins the
request's own mark names (`by`, `also`), and the admins this running bot saw
begin an Approve (so one whose Approve failed before anything could be marked
is told too, unless the bot restarted in between). No message says whose
write landed: an Approve that answered with an error may or may not have
written the row, and the bot does not guess. No notice says "closed": it goes
out before the request is marked approved.

**A request whose write has landed is closed by Approve, never rejected.** An
Approve can write the setting and still leave the request waiting (its answer
lost, or the request not marked approved). Rejecting such a request would
leave the store moved with no approved request. So ❌ Reject is refused for a
request that an Approve has tried to write when the store is now in the unit
it asks for (`the audit report of IDUMOTA is already in thans, the unit this
request asks for, and an earlier Approve of this request tried to write it.
Nothing was rejected. Approve it from 🛂 Approvals to close it; to move the
store back, ask again from 🔍 Warehouse Audit.`), and also while the Settings
sheet cannot be read to tell. The sentence is true whether that Approve wrote
the row or someone typed it since. A request no Approve has tried, or one
whose store is not in the new unit, is rejected as any other.

**No dead end.** Such a request can always be closed, also when the pair is
no longer two different admins (the admin who asked has left the admins
since, or is the only admin left and approves their own request). When a
valid pair's Approve has marked the request (`applyTried`, written only after
the two-admin check) AND the store's row already says the unit it asks for,
an Approve writes nothing and closes the request, with the audit line and the
notices above. With the row saying anything else the Approve is refused
(`Nothing was changed. …`) and the request can be rejected; while the row
cannot be read neither happens, and both say to try again. So this service
never leaves a request that it will neither apply nor let be rejected, and no
store moves on one admin's word. Who may TAP Approve or Reject is the queue's
own rule, older than this change: see section 7 for the one admin set-up in
which the queue itself refuses every tap.

**Two spellings of one store's row** (only by hand: the bot writes one). When
they disagree, the spelling that comes later in the sheet's key order decides.
An approval writes every spelling; the unit in force moves at one of those
writes, and after a write that stopped half-way the row is read again to learn
whether it did. The next Approve brings the rows into line.

## 5. Decided by the agent (say if different)

| # | Point | Decision |
|---|---|---|
| D1 | Who is "an admin" here | Whoever the bot treats as an admin (`auth.isAdmin`: Railway `ADMIN_IDS` and Users-sheet admins) may ask; an Approve is taken from Railway `ADMIN_IDS` only, as for every request. Not the stricter Railway-only rule of the backup (§22): this setting changes a view, and whoever can edit the workbook can type the row anyway. |
| D2 | A store moved back to its rule | The row is rewritten with the rule's own word (`bales`), not blanked. The card then reads `(set for this store)`. If the store's city is changed later, the row still decides. |
| D3 | A third city | Follows the bales rule (thans only for Kano). |
| D4 | The two buttons of the unit card | One under the other, so the long label is never cut on a phone. |
| D5 | Bales first on the Store line | In all three views (one order everywhere). On a thans card it only shows when the count holds sealed bales the book does not have. |
| D6 | The fold | Always for the sizes the book holds (`book: …`); for a sum only beyond six terms. |
| D7 | Who is told at approval | The approver and the asker by the approval itself; every other admin by one notice. |

## 6. Limits (told to the owner)

- **The setting is a Settings row.** Someone who can edit that sheet can type
  `AUDIT_UNIT.<store>` by hand, and the bot will follow it. Protect those rows
  (Data → Protect sheets and ranges) if that matters.
- **Tested offline only.** Nothing has run on a real phone or sheet.
- A request raised before a store's own row was typed by hand shows the unit
  it was asked from; the approval applies the unit it asks for, and says so
  when the store was already there.
- **When an approval is refused by the write** (the sheet could not be
  written, or the pair is not two different admins), the approving admin's
  message still opens `Approved but execution failed:` and the asker is told
  the request `was approved but could not be completed`, although it is still
  waiting; the card that was tapped has lost its buttons, so the next Approve
  is from 🛂 Approvals. This is the wording of every refused approval
  (`src/events/approvalEvents.js`, an ask-first file): the owner's word.
- Two stores whose names differ only in letter case or in spacing are one
  store for this setting (one row, one waiting request).
- **Told once, with one exception.** That the admins were told is noted on
  the request and remembered by the running bot. If that note cannot be
  saved, the request cannot be marked approved either, AND the bot restarts
  before the next Approve, the admins are told a second time and a second
  audit line counts. Three failures together; the second notice is true.

## 7. Noticed, not changed (the owner's word)

- On a design that keeps loose thans, a missing bale with FEWER loose thans
  than the book reads `1 bale opened (5t) · -2t found`. Older than this
  change (AUD-D1); a wording such as `1 bale missing · 2t fewer loose` is a
  layout decision.
- The 🚩 Stock audit flag card still says "bales + bundles" (rule §6b says
  `t`). Not part of this request.
- The tap pad sends the admins no delta card on a first mismatch; only the
  AUDIT batch does. Not part of this request.
- The inbox and the approval DM reach the Railway `ADMIN_IDS` only; a
  Users-sheet admin can ask here but is sent no approval card (the house rule
  of every request).
- **The "Mark as done" line on other request types.** When an action was
  applied and Google refuses the write that marks the request approved, the
  executor's general message tells the admin to tap Approve again and choose
  `✅ Mark as done`. Only a sale is offered that button. This request type now
  has its own true line (section 4); a bundle sale has its own too. For every
  other type the general line stands, and whether a second Approve is safe
  there differs type by type (some executors would apply twice). Older than
  this change (11-Nov); to be decided type by type: the owner's word.
- **A request nobody can tap, in one admin set-up** (the queue's rule, every
  request type). The approval handler takes ✅ Approve and ❌ Reject from the
  Railway `ADMIN_IDS` only, and refuses an admin's taps on their OWN request,
  Approve and Reject alike, while any other admin exists; it counts
  Users-sheet admins as "other". So if the admin who asked becomes the only
  id in Railway `ADMIN_IDS` while someone is still an admin on the Users
  sheet, nobody can approve or reject that admin's waiting requests until the
  two lists agree again (add the other admin to `ADMIN_IDS`, or change their
  role on the sheet). `src/events/approvalEvents.js`, an ask-first file: the
  owner's word.

## 8. Live check (owner)

The check starts WITHOUT an audit: every AUDIT message is a real audit. It
writes StockTakes rows, and a design that differs from the book twice in one
day is flagged and locked for that day. So no made-up count is ever sent to
"see the card". (The first version of this section asked for a batch "with a
short sealed design and an opened bale"; the check of the owner's one-page
note, 08-Dec-2026, found that this invites a made-up count.)

1. 🔍 Warehouse Audit → Lagos → IDUMOTA: the admins' button reads
   `📐 Audit report: in bales`. For Kano office it reads
   `📐 Audit report: in thans`.
2. On IDUMOTA tap that button, then `✅ Ask to change to thans`. Musa gets
   `🔔 Approval required` with `IDUMOTA: bales → thans`; you do not. The
   Settings sheet has no new row yet.
3. Tap ✅ Approve on your own request from 🛂 Approvals: refused. Musa
   approves: the Settings sheet gains exactly one row
   `AUDIT_UNIT.IDUMOTA = thans`; you, Musa and the third admin are each told;
   the button reads `📐 Audit report: in thans`.
4. Musa asks to change it back, you approve: the same row now says `bales`.
5. At the next REAL AUDIT message for IDUMOTA (a count on the tap pad sends
   the admins no such card) the card's second line reads `Counted vs
   book · sealed bales + loose thans, as counted` and its chip `🔁 Show both`
   (a Kano card: `… in thans …` and `🔁 Show in bales`). Figures are listed
   only for designs that differ from the book: a sealed design reads `book
   10B → counted 9B`, an opened bale `book 12B → counted 11B + 4t`; with no
   difference the card says `No increases, no decreases.` Tapping the chip
   twice shows both, then thans, where bale sizes are folded.

The owner's one-page note for his go carries the same check:
`docs/AUD-D2_DEPLOY_NOTE.pdf` (build: `python3
scripts/build-aud-d2-deploy-note.py`; its cards are the bot's own, captured
offline by `scripts/aud-d2-capture/capture.js`, and the build stops unless
the page is one page and every card, button and figure it names was drawn by
the bot in that capture).

## 9. Tests

- `test/unit/services/auditDeltaViews.test.js` (13): the 29-Oct layout with
  the changed pins, the Lagos card word for word, the opened bale, the fold,
  the Store line and its nets, the one-message budget, a card that fits
  printed whole, a cut card printing every design that still fits.
- `test/unit/services/auditUnit.test.js` (16): the rule, a cell that is not a
  unit, the store's own row, `resolve` and an unreadable sheet, `resolveStrict`,
  the store tag, the request in words, `write`, `findOpen`, what an approval
  writes, logs and says (a change told once, no change, each refusal, an
  answer lost on the way back, a request closed by another admin), when a
  request may be rejected, that none is left that can be neither approved
  nor rejected, and that every admin whose Approve could not be finished is
  told once the request is closed.
- `test/unit/services/adminNotice.test.js` (2): every admin but the excepted;
  a line for named admins alone never reaches someone who is not an admin.
- `test/unit/flows/auditFullSheet.test.js` (8): the thans arrival for IDUMOTA
  changed on purpose; Kano, a moved store, a junk cell, an unreadable sheet,
  and that the count and the auditor's reply are the same in both units.
- `test/characterization/auditUnitSwitch.test.js` (26): the whole path
  through the real controller and the real approval pipeline.

## 10. The independent review (05-Dec-2026)

Four reviewers, one lens each (the card; the rule and the arriving view; the
two-admin rule end to end; the screens and this spec against the code), each
probing the real code offline; then a second reviewer for each lens tried to
refute every finding. 13 findings; 11 confirmed, 1 plausible, 1 refuted; two
of them were the same fault found twice. **No major fault**: no way found to
move a store without two different admins, to write the wrong unit, or to
show an auditor a book figure or this setting. Besides, 53 deliberate
one-line faults were put into the new code in a separate copy: the tests
caught 52, and the gap got its assertion.

| Finding | Severity | What was done |
|---|---|---|
| A card that fits one message hid designs: 500 characters were always kept free for the "more designs" line (a Kano card of 40 to 45 designs used to arrive whole) | minor | A card that fits is printed whole; room is kept only when a card must be cut. Limit 4,096. |
| An Ask button on a card left from an earlier visit raised the request for the store the admin was looking at now (found by two reviewers) | minor | The button names its store; a tap for another store asks nothing. |
| A refused approval told the approver to tap ✅ Approve again on a card that had lost its buttons | minor | The message says where to approve again. The generic wording around it is `approvalEvents.js` (Limits). |
| A waiting list that failed at the tap, or the gate's valve switched off, let a second request for one store through; its approval then told everyone "changed" | nit | The Ask reads the waiting list itself under the store's lock; an approval that changes nothing says so and tells nobody. |
| A write that stopped between two hand-typed spellings said "Nothing was changed" while one cell had changed | nit | The message says the unit has not changed (true: the deciding row is written last), and a write that landed with a lost answer is recognised. |
| "The last row wins" was not true for two spellings of one store | nit | The comment and this spec say which spelling decides. |
| The row stayed on screen during ➕ Add designs but did nothing | nit | It opens the card from there too. |
| Typed words on the unit card were answered with "Tap ✖ Close", a button the card does not have | nit | The reply names the card's own buttons. |
| During a Settings outage the unit card showed the city's rule as the unit in force (plausible, not reproduced) | nit | The card and the row read strictly and say the unit is not known. |
| The Settings key list of the blank-cell test did not name the new rows | nit | Added. |
| Three sentences of this spec (My Requests, the closing card's last line, a test count) | nit | Corrected. |
| Two stores differing only in spacing share one row and one waiting request | refuted | Deliberate (one spelling of a store's name); listed under Limits. |

### The re-check of the corrections

Two fresh reviewers (the card and the write; the Ask and the screens), each
finding checked by a second one, went over the corrections above. Of the ten
first-round findings in their areas, eight were closed and two only partly;
they found nine further points, all confirmed, **none major**, one minor.

| Finding | Severity | What was done |
|---|---|---|
| A write that landed with its answer lost, while the sheet could not be read back either, was reported as "has not changed"; the next Approve then found the store already moved and told nobody; and while it waited the request could be rejected, leaving the store moved | minor | The message says the outcome is not known. The request notes the unit the store was in before its first write, so the next Approve still announces the change, once. A request whose write has landed cannot be rejected: Approve closes it. |
| On a lost answer the notice said "changed" for a store already in that unit, and the audit line named no row | nit | The unit before the write is read before the write; the audit line names the rows of the attempt. |
| "An approval writes the deciding spelling last" was untrue with a junk spelling after it | nit | The sentence and the comment say what the code does: the row is read again after a write that stopped half-way. |
| A Settings READ failure was reported as "could not be written" | nit | It says "could not be read". |
| A card that had to be cut kept more room free than its "more designs" line needed, hiding 5 to 7 designs that fit | nit | Every design that still fits beside the real line is printed. |
| The typed-words reply named a ✅ Ask button that some states of the card do not have | nit | The reply names only ⬅ Back, which every state has. |
| A Settings read that failed once at the Ask redrew the card with no word that nothing was asked | nit | The card says so. |
| Design numbers typed after leaving ➕ Add designs for the unit card were dropped without a word | nit | The reply says nothing typed there is added. |
| The outage test passed even with the Ask's strict read removed | nit | The test now taps the Ask in the direction a lenient read would have raised. |

Deliberate one-line faults, second run on the corrected code: 64 put in, 62
caught; the two that were not (the request type's own twin rule, now a second
line of defence behind the Ask's own check; a name list left hanging) got a
test each. Third run, on the code after this re-check: 73 put in, 73 caught.
A last run on the reject guard and the announce-once note: 9 put in, 8 caught;
the ninth changes nothing a user or a test could see.

### The last check

One more reviewer went over the reject guard and the announce-once note alone,
and a second one checked each point. Four points, all confirmed, **none
major**: two minor, two nits.

| Finding | Severity | What was done |
|---|---|---|
| A request whose Approve had written the setting but could not finish could be neither rejected (the guard) nor approved once the pair was no longer two admins (the admin who asked had left the admins, or was the only one left): it waited for ever | minor | Such a request is closed by an Approve that writes nothing (section 4, "No dead end"). Nothing is written without two different admins. |
| When another admin closed such a request, the admin whose Approve had read an error was never told how it ended | minor | That admin is sent one line; the notice names both admins. |
| A repeated Approve wrote a second audit line that also said `changed: true` | nit | One line counts; the later one carries `repeat: true`. |
| The reject refusal said "this request has already moved" the store, which is not known when the row was typed by hand since | nit | The sentence says what is known: the store is in the unit the request asks for, and an earlier Approve tried to write it. |

### The check of that last correction

Two more reviewers went over the correction above alone (the path that closes
a request already written; every state of a waiting request and what each
message says), and a second reviewer tried to refute each finding. The
two-admin rule held again: no write to Settings and no change of a store's
unit without two different admins, no way for the bot's own doors to put the
mark on a request, no request closed while its store is not in the unit asked
for. Six findings, all confirmed, two of them the same fault: **none major**,
two minor, three nits.

| Finding | Severity | What was done |
|---|---|---|
| The line to the admin whose Approve could not be finished said "has now closed it" before the request was closed, and was sent again on every retry (found by both reviewers) | minor | The executor sends it once the request is marked approved (`afterClosed`). The notice to the other admins no longer says "closed"; it names the admins who approved. |
| With the pair no longer two admins and the Settings sheet unreadable, the Approve answered with the pair rule, which read as "this can never be approved" | minor | It says the sheet could not be read and to approve again in a minute. |
| "Every waiting request can be approved or rejected" does not hold when the admin who asked is the only id in Railway `ADMIN_IDS` and a Users-sheet admin exists: the queue refuses every tap | nit | The sentence is narrowed to what this service does; the queue's rule is listed in section 7 (`approvalEvents.js`, the owner's word). |
| When the request could not be marked approved after the unit was applied, the message told the admin to choose `Mark as done`, a button only a sale has, and said "booked" | nit | This request type has its own true line: applied, tap ✅ Approve again from 🛂 Approvals. |
| If the "admins were told" note fails, the request cannot be marked approved and the bot restarts, the admins are told twice | nit | Listed under Limits (three failures together; the second notice is true). |

Deliberate one-line faults on the lines of the last check: 37 put in, 34
caught; the three that were not (the names in the notice, and two cases of
the "named admins only" list) got a test each, and all 37 were then caught.
On the lines of this correction: 29 put in, 27 caught; one got a test, the
other changes nothing a user or a test could see.

### The final check

One reviewer went over the correction above alone, with a second one to
refute what it found. It ran the approvals of other request types (a sale, a
payment, a catalogue entry, a payment received) and compared their closing
steps before and after: unchanged, message for message. One finding,
confirmed, **minor**:

| Finding | Severity | What was done |
|---|---|---|
| With two admins whose Approves each ended in an error, only the first of them was told how the request ended; the second was left with "tap ✅ Approve again" as his last message | minor | Every admin whose earlier Approve could not be finished is told once the request is closed. A later admin is noted on the request beside the first (`applyTried.also`), and the running bot remembers an Approve that failed before anything could be marked. The notice names every admin who approved. |

Deliberate one-line faults on these lines: 30 put in, 30 caught. This last
correction was checked by its tests and those faults, not by another reviewer.

### The check of the owner's one-page note (08-Dec-2026)

The note was read by two independent readers (every statement against the
code; the owner's own reading), and a second reviewer tried to refute each of
their 18 findings: 11 confirmed, 7 refuted. One was **major**, and it was
about the check steps, not about the change: they asked for an AUDIT message
"to see the card", which invites a made-up count on real stock (section 8
above is corrected with the note). The rest were wording: what to do when an
approval answers with an error, how to read the net on the Store line (it is
per unit), what the Ask itself writes, the city step of the path.

The corrected note was then read once more by a fresh reader, with a second
one on its two larger points: no false statement and no harmful step; six
small points, all applied (the delta card comes from an AUDIT message, not
from a count on the tap pad; an error line may begin "Approved but execution
failed" while the request is still waiting; the lock lasts until an admin
clears the flag; the button shows its new unit when the store is opened
again).

Noticed there, not changed (the owner's word, a layout question): on a bales
card whose bales went one way and whose loose thans went both ways, the Store
line reads `Store: 📉 1B short · 📉 1t short · 📈 2t over · net 📈 1t`. The
net is the loose thans' own, and a reader can take it for the store's. A
divider between the two units (`… 1B short | 📉 1t short · 📈 2t over · net
📈 1t`) would make that plain.

