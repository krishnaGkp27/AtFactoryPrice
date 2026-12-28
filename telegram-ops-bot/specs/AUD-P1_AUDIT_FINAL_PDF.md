# AUD-P1 · The audit's final step: a PDF of the store's pictures

**Status: PROPOSAL ONLY (28-Dec-2026). Nothing is built. The layout was sent to the owner; build nothing before his word.**

## 1. The owner's words

28-Dec-2026, on a screenshot of the Warehouse Audit checklist of Kano office
(`Reconciled 12/12 designs`, twelve green chips dated 21, 23 and 24 Dec):

> Here, in the attached image, you can see all the design has been reconciled. Now the final step
> would be to add the PDF of a reference showing the physical images of goods present in the
> warehouse. What I expect from the bot is that it should ask the person who has done the
> reconciliation for the PDF of the warehouse images for his final submission, attached soon after
> 100% reconciliation of that particular warehouse is met, with the same person who did in the
> reconciliation, with his data, must attach the PDFs. Show me the layout with your concise
> understanding before implementation.

## 2. What the code does today (live code `610d9ab8`, read by five independent readers)

- A design's tick is not stored. It is worked out at every draw: the newest `reconciled` row on the
  StockTakes tab for that design must equal the stock on the sheet now (`loadChecklist`). Any sale,
  receipt or transfer of that design removes the tick. A store can also become N/N with no count at
  all (its last open design sells out).
- A green design stays green while a NEWER count of it disagrees, or while it is flag-locked
  (`renderChecklist` tests `reconciled` before `locked`; flags are read for today only).
- `reconcileDesign` is the only writer of `reconciled` rows. Two doors call it: the tap pad
  (`commitPadCount`, a live session, redraws the checklist) and the typed `AUDIT` sheet
  (`handleBatchText`, no session needed, one text reply, accepted from any allowed user in any chat).
- The audit session (`wh_audit_flow`) lives in memory for 60 minutes after the last change and is lost
  at every deploy. A `wai:` tap with no session answers "Audit reopened" and redraws the picker; only
  `wai:aclr:` and `wai:dv:` are served before that guard.
- A file sent to the bot is routed by the TYPE of the open session in the controller's
  `handleFileMessage`. There is no branch for the audit: a PDF sent during an audit gets the
  receipt-upload sentence.
- StockTakes is append-only, one row per audit event, read through a 30-second cache. Its readers:
  the audit flow, the admins' delta card, the design movement page, and two handlers of the web ops
  page (`apiController` "audits today" and the audit feed), which count and list every row.
- The audit has no notion of a round, a closing or a per-store record.

## 3. The proposal

### 3.1 The moment a store is completed is recorded

"Complete" means: the store's list is not empty, every design on it has a valid matching count, and no
design has a later disagreeing count or flag that was not followed by a matching count or a cleared
flag (any day).

When the bot sees that a store is complete and holds counts that no earlier completion covers, it
records the completion once: store, who, when, the count rows it stands on. It sees this in three
places: after a matching count (tap pad, or once after a typed sheet), in the morning check, and when
a person who counted taps `📎 Attach the PDF` on the checklist.

Why a record: 100% does not last. Without it the request would vanish at the next sale, and Submit
would refuse a PDF for a store that was complete when it was counted.

### 3.2 A PDF is owed

A PDF is owed while the store's newest completion has no submission after it, or while the newest
submission was sent back by an admin.

- **Who is asked:** the person whose count completed the store.
- **Who may attach:** that person, and anyone whose count is part of that completion and is newer than
  the previous submission. Nobody else; an admin only when the admin counted.
- **What the person sees:** designs by code and count dates, the files. Never a figure (the blind rule:
  a matched figure is the book figure; figures are for admins only, ruling of 16-Sep-2026).

### 3.3 The screens (plain text, as the audit's cards are)

The request, sent to the person's own chat (never a group), not tracked by the session janitor:

```
📎 Kano office · final step
All 12 designs are reconciled.

Send one PDF with the pictures of the goods in the store.

[📎 Attach the PDF]
[↩ Not now]
```

The same line and button on the store's checklist while a PDF is owed:
`📎 Final step: send the PDF of the store's pictures` / `[📎 Attach the PDF]`.

After `📎 Attach the PDF` (the button works with no session and re-checks everything at the tap):

```
📎 Kano office · final step
12 designs · counted 21-Dec to 24-Dec

Send the PDF now, as a file (📎 → File).

[↩ Not now]
```

After a PDF arrives (one card, redrawn under the files):

```
📎 Kano office · final step
12 designs · counted 21-Dec to 24-Dec

1. Kano office 28 Dec.pdf · 14 MB

Send another PDF to add it, or submit.

[✅ Submit]
[🗑 Remove last]  [❌ Cancel]
```

After Submit, the person: `✅ Final submission sent · Kano office` / `12 designs · 1 PDF · 28-Dec-2026 16:42`.

Every admin of Railway `ADMIN_IDS` except the submitter gets each PDF (caption
`📎 Kano office · <name> · file 1 of 1`), then:

```
📎 Audit final submission · Kano office (Kano)
By <name> · 28-Dec-2026 16:42 · 1 PDF
12 of 12 designs reconciled

 1. 9006 · 17t · 21-Dec
 2. 9018-B · 2B · 21-Dec
 …
12. 9059 · 36t · 24-Dec
Counted by: <name> 10 · <name> 2
Changed since the count: none

[↩️ Ask for a new PDF]
```

`↩️ Ask for a new PDF` redraws the card with one-tap reasons (`📷 Pictures unclear` ·
`🏬 Not the whole store` · `📄 Wrong file` · `⬅ Back`); nothing is typed. The person gets the request
again with the reason and the admin's name. The first submission stays on record.

The checklist afterwards: `📎 Final submission: 28-Dec-26 · <name> · 1 PDF`, and for admins and the
submitter `[📎 Show the PDF]`, which sends the files again.

### 3.4 Rules of the PDF step

- PDF only (mime or `.pdf` name). A photo or another file keeps the step open and says what to send.
- Up to 5 files; the same file twice is taken once; files are taken one at a time.
- The bot keeps Telegram's file reference; it does not download the PDF, so Telegram's 20 MB download
  limit for bots does not apply. The file is not copied to Drive.
- Only in the person's own chat.
- The file list lives in the session: 60 idle minutes, a deploy, or opening another screen loses an
  unsent list; `📎 Attach the PDF` starts it again and says so.
- `📎 Attach the PDF` is refused while the person has another screen open with unsaved work.
- Submit is accepted for the completion as it stood. Stock that moved since is named on the admins'
  card; it does not refuse the PDF.
- One submission per completion: one lock per store, a fresh read, the button taken off at the tap.

### 3.5 The morning check

Once each working morning (09:00 Lagos): a store that is complete with uncovered counts gets its
completion recorded and its request sent; a PDF still owed is asked for again from the same person.
Remembered per day in Postgres `job_runs` (exists); with no database it may repeat after a restart.

### 3.6 Where it is kept

Three new kinds of rows on the existing StockTakes tab, each for a store (design cell empty, result
always written): `completed`, `submitted`, `submission_returned`. No new column, no new sheet, no
database table. The note cell holds a fixed, parseable text: the count rows a completion stands on;
the files of a submission; the submission a return answers and its reason.

## 4. Decisions put to the owner (each with the recommendation)

| # | Decision | Recommended |
|---|---|---|
| 1 | Several people counted: who attaches? | One PDF set for the whole store. The person whose count completed it is asked; anyone who counted in that round may attach; nobody else. |
| 2 | How often? | After every count that leaves the store at 100%, a full re-count included. A Settings number can space the requests. |
| 3 | Stock moved between 100% and the PDF | The PDF is accepted for the moment the store was completed; the admins' card names what changed since. |
| 4 | Must an admin accept the PDF? | No. It is filed at once; any admin can ask for a new one with a reason. |
| 5 | A reminder | Each working morning to the person, until it is attached. |
| 6 | Where the PDF is kept | In Telegram (every admin gets a copy in their chat); the record on the StockTakes tab; no Drive copy. |

## 5. What the build touches

- **Main controller (ask-first):** ONE insertion of 5 lines in `handleFileMessage` after the catalogue
  entry block, no line changed: a file sent while an audit session is open goes to the audit flow.
- **`server.js`:** one line to start the morning check.
- **StockTakes:** three new result values (rows as above); the repository gains readers for them.
- **Web ops page:** its two handlers leave the new rows out of "audits today" and the feed.
- **New Settings keys:** `AUDIT_FINAL_PDF` (1; 0 = the audit as before), `AUDIT_PDF_GAP_DAYS` (0),
  `AUDIT_PDF_REMINDER_HOUR` (9).
- **BUSINESS_RULES:** a new section 29.
- Not touched: the count, the blind rule, the two-miss flag, the delta card, `risk/evaluate.js`,
  `approvalEvents.js`, any action code, any sheet's columns.

## 6. What the build must respect (each from the readers' reports)

1. New `wai:` buttons that work outside a session are served BEFORE the session guard, beside
   `wai:aclr:` and `wai:dv:`. Names start `wai:fs:`; never `wai:au` (the waiting audit-unit build).
2. Before a submission exists a button names its store by a short tag (first characters + a short hash
   of the normalised name), checked against `auditWarehouses()` at the tap; afterwards by the
   submission row's id. 64 bytes.
3. The request card is sent to the PERSON's id through `navGuard.unwrap(bot)` and is kept out of
   `session.flowMessageId`. Its second button reads `↩ Not now` (a way out for the guard).
4. The waiting step is armed only at the Attach tap, inside the audit's own session type (step
   `await_pdf`), with `ttlMs` of 60 minutes renewed at every file. While it is armed every checklist
   tap checks the step.
5. Files are taken one at a time (`asyncMutex.runExclusive` per person), a repeat is dropped by
   `file_unique_id`, the card is redrawn once per file BELOW the files. The flow answers a non-PDF
   itself and returns true.
6. Completion is checked ONCE after a typed sheet, never per line. 0 of 0 is not complete. A removed
   warehouse is never asked.
7. Every "newer than" compares instants, with the day and then the row number as fallbacks.
8. The submission id is minted before the write; the append is not repeated blindly; after an unclear
   answer the tab is read afresh and the id looked for. The Submit path reads without the 30-second
   cache.
9. The result cell is always written (an empty one reads as `reconciled`). The design cell stays empty:
   a placeholder could be typed as a design. A reader decides the row's kind by the result alone.
10. Admins: Railway `ADMIN_IDS` for the fan-out and for `↩️ Ask for a new PDF`, re-checked at the tap;
    never on one's own submission while another admin exists; a second admin's tap answers
    `Already asked by <name>`. Sent by a direct loop, not through the notifications feed (an admin who
    switched the event off would get no PDF).
11. The admins' card is plain text, fitted to ONE message (`textBudget.fitLines`), names by
    `approvalCards.resolveUserLabel`, figures by `unitDisplayService.formatCounts`, the date alone where
    an old row has no figure. Never the word "bundles". A file name is the sender's text: shortened.
12. Messages to the person never speak of the sheet or of how records are kept.
13. A card left from before a return, or from before a newer completion, answers and changes nothing.
14. It is built on the live code. The audit-unit change (AUD-D2), built and waiting, edits the same
    flow and the same store screen: the two must be joined.

## 7. Known limits, to be told to the owner

- The PDF exists in Telegram only: in the chats it was sent to, and by its reference. It is in no
  backup and cannot be opened from the sheet.
- The bot does not look inside the PDF. It cannot tell what is pictured.
- A store already at 100% on the day this goes live is asked at the next morning check, or at once
  when a person who counted opens the store and taps the button.
- A count typed on somebody's behalf belongs to whoever sent it; the admins' card names who counted
  what.
- The audit can be opened by any allowed user through an old button, and a typed sheet is accepted in
  a group chat (both older than this proposal; the PDF step itself works in the person's own chat
  only).

## 8. How the proposal was checked

Five independent readers on the live code (the flow, the records, files and sessions, notices, the
locked rules): 93 points against the first draft, 24 of them major. The largest: 100% is not a lasting
state; a store can read 100% with an open disagreement; "the same person" has no single answer in the
data; asking for a new PDF contradicted the first draft's own rule for who may attach; a PDF cannot
reach the audit without a controller change. This version answers each. The corrected design has not
been attacked again.
