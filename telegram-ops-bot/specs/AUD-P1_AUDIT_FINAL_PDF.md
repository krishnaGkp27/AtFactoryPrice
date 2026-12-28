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

## 2. What the code does today (live code `610d9ab8`)

- A design's tick is not stored. It is worked out at every draw: the newest `reconciled` row on the
  StockTakes tab for that design must equal the stock on the sheet now (`loadChecklist`). Any sale,
  receipt or transfer of that design removes the tick. A store can also become N/N with no count at
  all (its last open design sells out and leaves the list).
- A green design stays green while a NEWER count of it disagrees, or while it is flag-locked
  (`renderChecklist` tests `reconciled` before `locked`; misses and flags are read for today only).
  The tap pad cannot count a green design again (`Already reconciled today.`); only the typed sheet can.
- `reconcileDesign` is the only writer of `reconciled` rows. Two doors call it: the tap pad
  (`commitPadCount`, a live session, redraws the checklist) and the typed `AUDIT` sheet
  (`handleBatchText`, no session needed, one text reply, accepted from any allowed user in any chat,
  each line recorded under the SENDER's id).
- The audit session (`wh_audit_flow`) lives in memory for 60 minutes after the last change and is lost
  at every deploy. A `wai:` tap with no session answers "Audit reopened" and redraws the picker; only
  `wai:aclr:` and `wai:dv:` are served before that guard.
- A photo or document sent to the bot reaches the controller's `handleFileMessage`, which routes it by
  the TYPE of the open session and ends with the sentence "To upload a receipt, first type …". There is
  no branch for the audit.
- StockTakes is append-only, one row per audit event, read through a 30-second cache; an EMPTY result
  cell is read as `reconciled`. Its readers: the audit flow, the admins' delta card, the design movement
  page, and two handlers of the web ops page, which count and list every row.
- The audit has no notion of a round, a closing or a per-store record. The designs of the old-stock
  onboarding lists are counted as `new_design` rows and are never part of N/N.

## 3. The proposal

### 3.1 Three words

- **Complete.** The store's list is not empty, and for every design on it the newest count row of ANY
  kind is a `reconciled` row whose figures equal the stock now. (A later count that did not match, a
  flag, or a cleared flag leaves the design open until it is counted again. This is stricter than the
  N/N on the checklist: when the checklist reads N/N and the store is not complete, the checklist names
  the designs to count again.)
- **Request.** A row that records "a PDF is asked for this store", with the person asked.
- **Owed.** The store's newest request (opened, or sent back by an admin) has no submission and no
  closing after it.

### 3.2 When a request is opened, and who is asked

A request is opened when ALL of this holds, checked under one lock per store on a fresh read:

1. the step is on (Settings `AUDIT_FINAL_PDF`), the store is an audit store and is not removed;
2. no PDF is owed for the store (a newer count never opens a second request while one is owed);
3. the store is complete;
4. at least one count the store stands on is newer than the store's newest PDF row of any kind
   (request, submission, return, closing), or the store has none;
5. the newest count it stands on is at most `AUDIT_PDF_FRESH_DAYS` (14) days old;
6. at least `AUDIT_PDF_GAP_DAYS` (0) days have passed since the store's last request.

It is checked in four places: after a matching count on the tap pad; ONCE after a typed sheet (never
per line); when a person who may attach taps `📎 Attach the PDF` on the checklist; in the morning check.

**The person asked** is the sender of the newest count the store stands on. For a count that completes
the store that is the person who sent it. If that sender is not a Telegram id of a person who may still
use the bot, the next newest counter is taken; with nobody left, the request is opened with nobody asked
and every admin is told at once (the card of 3.7 step 4).

**Who may attach** (checked at every tap and again at Submit): the person asked, and every person (a
Telegram id, still allowed to use the bot) who sent a design's latest matching count for that store that
is newer than the store's last submission that was not sent back. Nobody else; an admin only when the
admin counted. After a send-back the person asked is the person who submitted.

### 3.3 The screens (plain text, as the audit's cards are)

The request, sent to the person's own chat (never a group), kept out of the session janitor:

```
📎 Kano office · final step
All 12 designs were reconciled · 24-Dec-2026

Send one PDF with the pictures of the goods in the store.

[📎 Attach the PDF]
[↩ Not now]
```

The store's checklist while a PDF is owed, or could be asked: for a person who may attach, the line
`📎 Final step: send the PDF of the store's pictures` and the button `📎 Attach the PDF`; for everyone
else (an admin who did not count included) the line `📎 Final PDF: waiting for <name> since 24-Dec`.

After `📎 Attach the PDF`:

```
📎 Kano office · final step
12 designs · counted 21-Dec to 24-Dec

Send the PDF now, as a file (📎 → File).

[↩ Not now]
```

After a PDF arrives (one card, drawn again under each file):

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
`📎 Kano office · <name> · file 1 of 1`), then ONE card:

```
📎 Audit final submission · Kano office (Kano)
By <name> · 28-Dec-2026 16:42 · 1 PDF
12 of 12 designs reconciled on 24-Dec-2026

 1. 9006 · 17t · 21-Dec
 2. 9018-B · 2B · 21-Dec
 …
12. 9059 · 36t · 24-Dec
Counted by: <name> 10 · <name> 2
Figures changed since: none

[↩️ Ask for a new PDF]
```

Further lines, each only when it has something to say: `Counted again since, did not match: …` and
`New in the store since: …`. `Figures changed since` compares the count of bales and loose thans only.

`↩️ Ask for a new PDF` redraws the card with one-tap reasons (`📷 Pictures unclear` ·
`🏬 Not the whole store` · `📄 Wrong file` · `⬅ Back`); nothing is typed. The person gets the request
card again with the reason and the admin's name. The first submission stays on record.

The checklist afterwards: `📎 Final PDF: 28-Dec-26 · <name> · 1 file`, and for admins and the
submitter `[📎 Show the PDF]`, which sends the files again.

### 3.4 Rules of the PDF step

- **Two ways in.** The `📎 Attach the PDF` button (it works with no session, re-checks everything at the
  tap, and opens the step as a tile does: a screen the person had open is ended). Or the PDF sent
  plainly: taken when the person has the step open, or has no other screen open and may attach an owed
  PDF for exactly one store; with another screen open, or several stores owed, the bot answers with the
  request card(s) and takes nothing.
- PDF only (mime or `.pdf` name). A photo keeps the step open: `This is a picture. Send the PDF as a
  file (📎 → File).` Any other file is named and refused.
- Up to 5 files; the same file twice is taken once; files are taken one at a time.
- The bot keeps Telegram's file reference and sends by it; it does not download the PDF, so Telegram's
  20 MB download limit for bots does not apply. No Drive copy.
- Only in the person's own chat.
- The file list lives in the session: 60 idle minutes, a deploy, or another screen loses an unsent
  list; `📎 Attach the PDF` starts it again and says so.
- **Submit** runs under the store's lock on a fresh read. It is accepted while the PDF is still owed and
  the person may still attach, whatever stock did since. Otherwise it writes nothing, ends the step and
  says why (`Already sent by <name> at 16:42` · `The PDF is not asked for any more`).
- One submission per request.

### 3.5 After Submit

- The submission is recorded (id minted before the write, never re-sent blindly, read back after an
  unclear answer), with the ids of the count rows it stands on: the person's data and the PDF together.
- The PDFs and the card go to the admins by a direct loop (not through the notifications feed: an admin
  who switched an event off would get no PDF). When no admin could be reached the person is told.
- `↩️ Ask for a new PDF`: an admin of `ADMIN_IDS`, re-checked at the tap; never on one's own submission
  while another admin exists; only while that submission is the store's newest PDF row (else
  `A newer count or submission exists`); a second admin's tap answers `Already asked by <name>`.

### 3.6 Where it is kept

Four new kinds of rows on the existing StockTakes tab, each for a store: `pdf_requested`,
`pdf_submitted`, `pdf_returned`, `pdf_closed`. No new column, no new sheet, no database table.

- The design cell is EMPTY (a placeholder could be typed as a design). The result cell is ALWAYS
  written. A reader decides the kind of a row by the result alone. `warehouse` and `location` are
  written as the count rows carry them.
- `auditor` = who caused the row: the counter or the tapper, the submitter, the admin, `auto` for the
  morning check.
- `note` = one line of JSON starting `{"pdf":1,`:
  request `{"pdf":1,"ask":"<id>","n":12,"from":"2026-12-21","to":"2026-12-24"}` ·
  submission `{"pdf":1,"req":"<request id>","files":[{"id":"…","u":"…","name":"…","size":0}],"rows":["ST-…"]}` ·
  return `{"pdf":1,"sub":"<submission id>","ask":"<submitter id>","why":"unclear"}` (it IS the new request) ·
  closing `{"pdf":1,"req":"<request id>","why":"…"}`.
  File names are the sender's text: capped at 60 characters.

### 3.7 The morning check

Once each working morning (the attendance working days; `AUDIT_PDF_REMINDER_HOUR` = 9, Lagos; remembered
per day in Postgres `job_runs`; with no database it may repeat after a restart):

1. An owed PDF whose store has no goods on its list, is removed or no longer exists is closed
   (`pdf_closed`), and every admin is told once.
2. A request is opened wherever the rule of 3.2 holds (this is how a store already at 100% on the first
   day, and a store completed by a sale, are asked).
3. For each owed PDF the request card is sent again to the person asked (one live card: the previous
   one is taken down).
4. A PDF owed for `AUDIT_PDF_TELL_ADMINS_DAYS` (3) days is told to every admin once:
   `📎 Kano office · final PDF not sent` / `Asked: <name> · since 24-Dec-2026 (3 days)` /
   `[✖ Close without a PDF]` (reason chips; any admin of `ADMIN_IDS`; `pdf_closed`; the person told).

### 3.8 Settings (each with an in-code default; the bot adds no row)

`AUDIT_FINAL_PDF` (1; 0 = the audit as before) · `AUDIT_PDF_REMINDER_HOUR` (9) ·
`AUDIT_PDF_GAP_DAYS` (0) · `AUDIT_PDF_FRESH_DAYS` (14) · `AUDIT_PDF_TELL_ADMINS_DAYS` (3; 0 = never).

## 4. Decisions put to the owner (each with the recommendation)

| # | Decision | Recommended |
|---|---|---|
| 1 | Several people counted: who is asked, who may send? | One PDF set for the whole store. The bot asks the person who sent the last count. Anyone who counted since the last PDF may send it; nobody else. |
| 2 | How often? | Each time counts bring the store to 100%, a re-count of a store already at 100% included; never a second request while one is open. A Settings number of days can space the requests. |
| 3 | Stock moved between 100% and the PDF | The PDF is accepted; the admins' card names what changed since. |
| 4 | Must an admin accept the PDF? | No: it is filed at once and any admin can send it back with a reason. (Rule 3 ends with an admin's approval after an image; here the counts are matched and the PDF moves no stock. His answer is recorded in rule 29.) |
| 5 | Reminder, and when it is not sent | Each working morning to the person; after 3 mornings every admin is told and can close it without a PDF. |
| 6 | Where the PDF is kept | In Telegram (every admin gets a copy in their chat); the record on the StockTakes tab; no Drive copy; in no backup. |

Decided by the agent, to be told to him: on the first day only stores whose last count is under 14 days
old are asked; a PDF owed for a store that has no goods any more is closed by the bot.

## 5. What the build touches

- **Main controller (ask-first):** ONE insertion of about 5 lines in `handleFileMessage`, as its LAST
  branch before the "To upload a receipt …" sentence, with no session condition; no line changed:
  `const handled = await require('../flows/auditFinalPdfFlow').handleFile(bot, msg); if (handled) return;`
  The module returns true only for a person who has the step open or may attach an owed PDF.
- **`server.js`:** one line to start the morning check.
- **New modules:** `src/services/auditFinalPdf.js` (the rules, pure, and the record readers),
  `src/flows/auditFinalPdfFlow.js` (the step, the cards, the admins' taps),
  `src/services/auditFinalPdfReminder.js` (the morning check).
- **`warehouseAuditFlow.js`:** small hooks only: the checklist line and button, the check after a
  matching count and after a typed sheet, the `wai:fs:` taps handed over before the session guard.
- **`stockTakesRepository.js`:** constants and readers for the four new results, a fresh read.
- **Web ops page:** its two handlers leave the new rows out of "audits today" and the feed.
- **Settings:** five keys (3.8), each with a class in the blank-cell test.
- **BUSINESS_RULES:** a new section 29.
- Not touched: the count, the blind rule, the two-miss flag, the delta card, `risk/evaluate.js`,
  `approvalEvents.js`, any action code, any sheet's columns.

## 6. What the build must respect (each from the reviewers' reports)

1. New `wai:` buttons that work outside a session are served BEFORE the session guard, beside
   `wai:aclr:` and `wai:dv:`. Names start `wai:fs:`; never `wai:au` (the waiting audit-unit build).
2. Before a submission exists a button names its STORE by a short tag (first characters + a short hash
   of the normalised name), checked against `auditWarehouses()` at the tap, and always acts on the
   store's newest request: it carries on when the tapper may attach, else says who is asked. After a
   submission a button names the submission row's id. 64 bytes.
3. The request card is sent to the PERSON's id through `navGuard.unwrap(bot)` and is kept out of
   `session.flowMessageId`. Its second button reads `↩ Not now` (a way out for the guard).
4. The step lives in the audit's own session type (step `await_pdf`), `ttlMs` 60 minutes renewed at
   every file. While it is open every checklist tap checks the step.
5. Files are taken one at a time (`asyncMutex.runExclusive` per person), a repeat is dropped by
   `file_unique_id`, the card is drawn again BELOW each file. The flow answers a photo or another file
   itself and returns true; for anyone else it returns false and the old sentence is sent.
6. Completeness is checked ONCE after a typed sheet. 0 of 0 is never complete.
7. Every "newer than" compares instants, with the day and then the row number as fallbacks.
8. EVERY write of a PDF row (request, submission, return, closing) is made under the store's lock on a
   fresh read, with its id minted before the write, never repeated blindly, and looked for after an
   unclear answer. The count's own reply never waits on the request and never fails with it; the
   morning check is the last retry.
9. An empty result cell reads as `reconciled`: always write the result; a unit test holds that no PDF
   row enters `latestFor`, `todayStateFor`, the delta card or the movement page.
10. Admins: Railway `ADMIN_IDS` for the fan-out, for `↩️ Ask for a new PDF` and for
    `✖ Close without a PDF`, each re-checked at the tap. Names by `approvalCards.resolveUserLabel`.
11. The admins' card is plain text, fitted to ONE message (`textBudget.fitLines`, the rest named by
    code), figures by `unitDisplayService.formatCounts`, the date alone where an old row has no figure.
    Never the word "bundles". Captions stay under 1,024 characters.
12. The person's cards show designs by code and count dates, never a figure (the blind rule), and never
    speak of the sheet or of how records are kept.
13. A card left from before a send-back answers and changes nothing. A card that names a store never
    goes dead: it acts on the store's newest request (point 2).
14. It is built on the live code. The audit-unit change (AUD-D2), built and waiting, edits the same
    flow and the same store screen: AUD-D2 is put back on top afterwards and still goes live on its own
    word.

## 7. Known limits, to be told to the owner

- The PDF exists in Telegram only: in the chats it was sent to, and by its reference. It is in no
  backup and cannot be opened from the sheet or the web page.
- The bot does not look inside the PDF. It cannot tell what is pictured.
- The bot knows who SENT each count, not who stood in the store. A count typed for a worker belongs to
  the sender, and the sender is the one asked.
- A store that reads N/N with a later count that did not match is not asked until that design is
  counted again; the checklist names it.
- Designs and stores that are not in the system yet (the old-stock lists) are outside the 100%.
- Kano office is asked at the first morning check after this goes live only if it still reads 12/12
  then and its last count is under 14 days old; otherwise at the next count that completes it.
- The typed `AUDIT` sheet is accepted in a group chat (older than this proposal); the PDF step itself
  works in the person's own chat only.

## 8. How the proposal was checked

Round 1: five independent readers on the live code (the flow, the records, files and sessions, notices,
the locked rules): 93 points against the first draft, 24 major. Round 2: two reviewers on the corrected
design (the rules played through eleven sequences; every sentence of the message to the owner held
against the code): 23 points, 7 major. The largest of round 2: a PDF sent without tapping the button
would have been answered with the receipt sentence; nobody was defined to ask when no count completes
the store (a sale, the first day); a later count by another person moved the request and killed the
first person's card; after a send-back the rules could refuse the very person asked; nothing ended an
owed PDF where none can be made. This version answers each (3.1, 3.2, 3.4, 3.7). It has not been
attacked a third time.
