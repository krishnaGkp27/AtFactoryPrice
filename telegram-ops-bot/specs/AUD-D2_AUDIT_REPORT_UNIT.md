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
was refused by Telegram and reached nobody; the failure was only logged. Now
every design that fits is printed whole (never cut in the middle), the rest
are named by code on one line (`…and 12 more designs not shown here: 9060,
9121, …`), and the Store line always counts every design.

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
  `🏭 Warehouse & labels`, in the hourly reminder and in 📨 My Requests.
- The asker's card then reads `⏳ A change to THANS is waiting for another
  admin · R-4F72 · asked by you` / `Nothing changes until another admin
  approves it.`, with 🔔 Remind approvers and 📋 Status.
- **The admin who asked cannot approve it** (`🔒 You cannot approve your own
  request`). A different admin's ✅ Approve applies it at once.
- On approval: the store's Settings row is written, the approving admin's
  reply and the asker's closing card end `📐 IDUMOTA: the audit report now
  arrives in thans.`, and every other admin is told:

```
📐 Audit report unit changed · R-4F72
IDUMOTA: bales → thans
Asked by Krishna · approved by Musa
Only the audit report of this store changes.
```

- The next audit of that store arrives in the new unit.
- **One request per store at a time**, whoever asks: while one waits, the card
  shows it and offers no second Ask.
- A rejection changes nothing; the store can be asked again.
- With no other admin able to approve, nothing can be asked (`🔐 Changing it
  needs two admins, and there is no other admin to approve.`).
- A waiting list that cannot be read is not "nothing is waiting": the card
  says so and offers `🔄 Try again`, no Ask.
- The Ask button carries the unit it asks for, so a card drawn before the
  store was moved cannot ask the wrong way (`… is already in thans. Nothing
  was asked.`).

## 4. As built

| File | What |
|---|---|
| `src/services/auditUnit.js` (new) | The rule (`ruleFor`), the store's own row under any spelling (`overrideIn`), `resolve` (never throws), `viewFor`; the switch: `payloadFor`, `approvalSummary`, `findOpen` (throws on an unreadable queue), `approversFor`, `pairProblem`, `write`, `applyApproved`. |
| `src/services/auditDeltaViews.js` | The three card changes and the one-message budget (`storeParts`, `foldSizes`, `CARD_LIMIT`). The chip, the key and the rebuild after a restart are unchanged. |
| `src/flows/warehouseAuditFlow.js` | `handleBatchText` sends the view of the store's unit; the admins' row on both store screens, the unit card (`renderAuditUnit`, step `audit_unit`), the ask (`askAuditUnit`); callbacks `wai:au` and `wai:auask:<t|b>`. |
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
another id in that list.

**What an approval writes.** The store's own row: a row the store already has,
under any spelling of the prefix or the name, is the row that is written (two
spellings: both); a store with none gets `AUDIT_UNIT.<store>`. One cell per
row, through `settingsRepository.set`; no list is rewritten. It applies the
requested end state, so a second Approve after a half-finished one changes
nothing twice. A Settings sheet that cannot be read or written changes
nothing and the request waits (`Nothing was changed: the Settings sheet could
not be written right now (…). Tap ✅ Approve again in a minute.`). AuditLog
gets `audit_unit_changed` (store, from, to, who asked, who approved).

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
  it was asked from; the approval applies the unit it asks for.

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

## 8. Live check (owner)

1. Have Abdul send one AUDIT batch for IDUMOTA with a short sealed design and
   an opened bale. Your card arrives in **bales**: the sealed design reads
   `book 10B → counted 9B`, the opened one `book 12B → counted 11B + 4t`, the
   Store line starts with bales, the chip reads `🔁 Show both`.
2. Tap the chip twice: both, then thans. In thans the sizes are folded
   (`book: 9 bales of 5t, 1 of 4t`), not listed.
3. An AUDIT batch for Kano office still arrives in **thans**.
4. 🔍 Warehouse Audit → Lagos → IDUMOTA → `📐 Audit report: in bales` →
   `✅ Ask to change to thans`. Musa gets `🔔 Approval required` with
   `IDUMOTA: bales → thans`; you do not. The Settings sheet has no new row yet.
5. Tap ✅ Approve on your own request from 🛂 Approvals: refused.
6. Musa approves: the Settings sheet gains exactly one row
   `AUDIT_UNIT.IDUMOTA = thans`; you, Musa and the third admin are each told.
   The next IDUMOTA audit arrives in thans.
7. Musa asks to change it back, you approve: the same row now says `bales`.

## 9. Tests

- `test/unit/services/auditDeltaViews.test.js` (12): the 29-Oct layout with
  the changed pins, the Lagos card word for word, the opened bale, the fold,
  the Store line and its nets, the one-message budget.
- `test/unit/services/auditUnit.test.js` (8): the rule, a cell that is not a
  unit, the store's own row, `resolve` and an unreadable sheet, the request in
  words, `write`, `findOpen`.
- `test/unit/services/adminNotice.test.js` (2).
- `test/unit/flows/auditFullSheet.test.js` (8): the thans arrival for IDUMOTA
  changed on purpose; Kano, a moved store, a junk cell, an unreadable sheet,
  and that the count and the auditor's reply are the same in both units.
- `test/characterization/auditUnitSwitch.test.js` (15): the whole path
  through the real controller and the real approval pipeline.
