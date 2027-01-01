# AUD-P1 · The audit's final step: a PDF of the store's pictures

**Status: BUILT 30-Dec-2026 on the owner's word "Every week, build and deploy" (deployed the same day: `main` fast-forwarded to the build's own commits, `AUD-P1 (1/3)` to `(6/6)` and `FIX-TTLCACHE`). Sections 1 to 8 are the proposal as it was put to him; SECTION 9 IS THE BUILD and says where it differs. Section 10 is how it was checked, 11 the owner's live check, 12 the limits.**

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

29-Dec-2026, on the layout and its six decisions (his answer to decision 2, "how often"):

> You may consider asking for the PDF after every 1 week, as soon as the next reconciliation of 100%
> is met. Refine your understanding. Let me know your understanding before implementation again.

Read as: a store is asked at most once a week. After the bot has asked, it opens no new request for
that store until the same weekday of the next week, however often the store drops and returns to 100%;
from that day it asks as soon as the store is at 100% again with a count made since the last PDF. His
words are an offer he wants played back ("You may consider", "Let me know your understanding … again"):
the refined rule waits for his yes. The other five decisions were not answered and stand as
recommendations until he says so.

**One question put to him with the refined understanding (29-Dec-2026):** a store where nothing was
sold and nothing counted since its last PDF. Read from his words ("the next reconciliation of 100%"):
no new count, no new PDF, however many weeks pass (recommended, and what 3.2 says). The other reading:
a PDF every week even then. If he says "every week", see the variant at the end of 3.2.

30-Dec-2026, his answer to that question and to the approval question under it:

> Every week, build and deploy

Read as: a PDF from each store every week, also when nothing was sold or counted since the last one
(the variant, not the recommendation); the weekly rule and the recommendations of section 4 stand;
the build and its deploy to the live bot are approved, with the changes named in the question (about
five lines in the main controller file, one line in the startup file, four new kinds of rows on the
StockTakes tab, five Settings keys, the web page's filters, rule 29). **Section 9 is what was built.**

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

### 3.1 The words

- **Complete.** The store's list is not empty, and for every design on it the newest count row of ANY
  kind is a `reconciled` row whose figures equal the stock now. (A later count that did not match, a
  flag, or a cleared flag leaves the design open until it is counted again. This is stricter than the
  N/N on the checklist: when the checklist reads N/N and the store is not complete, the checklist names
  the designs to count again.)
- **PDF rows.** Four kinds, each for a store (3.6): `pdf_requested` (a request is opened, with the
  person asked), `pdf_submitted`, `pdf_returned` (an admin asked for a new PDF: the same request asked
  again, the person asked is the submitter) and `pdf_closed`.
- **Owed.** The store's newest `pdf_requested` or `pdf_returned` row has no `pdf_submitted` and no
  `pdf_closed` row after it.
- **Which rule reads which rows.** The week (rule 6): the newest `pdf_requested` row ONLY. A new count
  (rule 4): the newest PDF row of ANY kind. Who may attach: counts newer than the newest
  `pdf_submitted` row that was not sent back.
- **Days.** Every count of days (the week, the 14 days of rule 5, the 3 days of 3.7) is the difference
  between two Lagos calendar days (`normDay` of the stored time against `todayInLagos()`, through
  `dateRange.dayNo`): never the first ten characters of the stored time, which is a UTC instant, and
  never a multiple of 24 hours. A PDF row whose time cannot be read counts as written today.

### 3.2 When a request is opened, and who is asked

A request is opened when ALL of this holds, checked under one lock per store on a fresh read:

1. the step is on (Settings `AUDIT_FINAL_PDF`), the store is an audit store and is not removed;
2. no PDF is owed for the store (a newer count never opens a second request while one is owed);
3. the store is complete;
4. at least one count the store stands on is newer than the store's newest PDF row of any kind
   (request, submission, return, closing), or the store has none;
5. the newest count it stands on is at most F days old, F = the larger of `AUDIT_PDF_FRESH_DAYS` (14)
   and `AUDIT_PDF_EVERY_DAYS` + 7 (so a longer period set by the owner is never blocked by this rule).
   It holds on every day, not only the first: a store that became complete with no fresh count is not
   asked until a design is counted again, and its checklist says so (`📎 Next PDF: count a design
   again`);
6. THE WEEK (owner, 29-Dec-2026): the store's last OPENED request (its newest `pdf_requested` row; a
   send-back is never counted here) lies at least `AUDIT_PDF_EVERY_DAYS` (7) days back, or the store
   has none. Asked on Thursday the 24th, the next request is possible from Thursday the 31st. An
   admin's send-back is the same week's PDF asked again: it opens no new week and does not move it. A
   request that was closed without a PDF still counts as that week's request.

**The weekly rhythm that follows** (the same words go into rule 29 and the message to the owner):

- The first time, a store is asked as soon as it is complete (rule 5 permitting).
- Until the same weekday of the next week no new request is opened, however often the store drops and
  returns to 100%.
- A count made after the store's last PDF row counts for the next PDF. A count made BEFORE a PDF was
  sent, sent again or closed without a PDF is covered by that row: a PDF sent late covers every count
  made before it was sent (the submission stands on the store's counts at Submit, 3.5).
- From that weekday the bot asks as soon as the store is complete with such a count: at the count that
  completes it, or at the 09:00 check of a working day when the store already is complete, or became
  complete without a count (the same day, or the next working day when that day is a day off).
- One design counted again is a new reconciliation: the PDF is then asked for the whole store, from
  the person who sent that count.
- Nothing counted since the last PDF row: nothing is asked, however many weeks pass. There is no new
  reconciliation and nobody to ask. (The tap pad cannot count a ticked design again; only the typed
  sheet can.)
- While a PDF is still owed no new request is opened; the reminders of 3.7 go on.
- `AUDIT_PDF_EVERY_DAYS` = 0 asks at every return to 100% (the rule of the first layout).

**Variant, only if the owner answers "every week" to the question of section 1:** rules 4 and 5 do not
apply to a store that already has a PDF: from the weekday of rule 6 a complete store is asked whether
or not anything was counted, and the person asked is the sender of its newest count, else the person
who sent its last PDF. Not part of the proposal until he says so.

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

The request, sent to the person's own chat (never a group), kept out of the session janitor. Its
date is the day the request was opened, and the line says "asked": under the weekly rule the morning
check opens most requests, on a day nobody counted. The store was checked complete at that moment:

```
📎 Kano office · final step
All 12 designs reconciled · asked 24-Dec-2026

Send one PDF with the pictures of the goods in the store.

[📎 Attach the PDF]
[↩ Not now]
```

The store's checklist while a PDF is owed, or could be asked (rules 1 to 6 hold at this draw): for a
person who may attach, the line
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
12 of 12 designs reconciled · asked 24-Dec-2026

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

The checklist afterwards: `📎 Final PDF: 24-Dec-26 · <name> · 1 file · no new request before 31-Dec`,
and for admins and the submitter `[📎 Show the PDF]`, which sends the files again. The tail names the
weekday of rule 6, counted from the day the request was opened (a late PDF or a send-back does not move
it). It is a floor, not a promise (the store must also be complete with a new count), it is printed
only while that day is ahead, and never when the period is 0. After a closing the line reads
`📎 Final PDF: not sent · closed 01-Jan by <name>`. A request card left from before, tapped when
nothing is owed, answers `Already sent by <name>` or `No new PDF is asked for this store before 31-Dec`.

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
  It stands on the store's latest matching counts AT SUBMIT (the fresh read), and the admins' card
  lists those: a count made between the request and a late PDF is on that PDF's record.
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

Once a working day (the attendance working days, Settings `ATTENDANCE_WORKING_DAYS`, Monday to
Saturday by default), at the first check at or after `AUDIT_PDF_REMINDER_HOUR` (9, Lagos): a bot that
was down at 09:00 catches up the same day. Remembered per day in Postgres `job_runs`; with no database
it may repeat after a restart:

1. An owed PDF whose store has no goods on its list, is removed or no longer exists is closed
   (`pdf_closed`), and every admin is told once.
2. A request is opened wherever the rule of 3.2 holds. This is how a store already at 100% on the first
   day is asked, and how the WEEKLY request is opened when the week ends on a store that is already
   complete with a count made since the last PDF.
3. For each owed PDF, except a request opened in this run, the request card is sent again to the person
   asked (one live card: the previous one is taken down).
4. A PDF owed for `AUDIT_PDF_TELL_ADMINS_DAYS` (3) days or more is told to every admin once, at the
   first check on which that holds (after a send-back the days count from the send-back):
   `📎 Kano office · final PDF not sent` / `Asked: <name> · since 24-Dec-2026 (3 days)` /
   `[✖ Close without a PDF]` (reason chips; any admin of `ADMIN_IDS`; `pdf_closed`; the person told).

### 3.8 Settings (each with an in-code default; the bot adds no row)

`AUDIT_FINAL_PDF` (1; 0 = the audit as before) · `AUDIT_PDF_REMINDER_HOUR` (9) ·
`AUDIT_PDF_EVERY_DAYS` (7; 0 = at every return to 100%) · `AUDIT_PDF_FRESH_DAYS` (14) ·
`AUDIT_PDF_TELL_ADMINS_DAYS` (3; 0 = never).

`AUDIT_PDF_EVERY_DAYS`: a cell that starts with a whole number is that number; an empty cell, a
negative number or any other text (`weekly`, `7 days` is read as 7) is 7, never 0. It is read at every
check and nothing is stored on a request: a change applies to every store from the next check, within
the 30 seconds of the Settings cache. To change it the owner adds the row by hand.

## 4. Decisions put to the owner (each with the recommendation)

| # | Decision | Recommended |
|---|---|---|
| 1 | Several people counted: who is asked, who may send? | One PDF set for the whole store. The bot asks the person who sent the last count. Anyone who counted since the last PDF may send it; nobody else. |
| 2 | How often? | **Proposed by the owner, 29-Dec-2026: once a week.** "You may consider asking for the PDF after every 1 week, as soon as the next reconciliation of 100% is met." The refined rule (3.2 rule 6 and the rhythm list) and its one question (section 1) wait for his yes. (First recommended: at every return to 100%.) |
| 3 | Stock moved between 100% and the PDF | The PDF is accepted; the admins' card names what changed since. |
| 4 | Must an admin accept the PDF? | No: it is filed at once and any admin can send it back with a reason. (Rule 3 ends with an admin's approval after an image; here the counts are matched and the PDF moves no stock. His answer is recorded in rule 29.) |
| 5 | Reminder, and when it is not sent | Each working morning to the person; after 3 days every admin is told and can close it without a PDF. |
| 6 | Where the PDF is kept | In Telegram (every admin gets a copy in their chat); the record on the StockTakes tab; no Drive copy; in no backup. |

Decided by the agent, to be told to him: the week is counted from the day the bot last ASKED (not from
the day the PDF was sent), so a late PDF does not move the rhythm; when the week ends on a store that is
already at 100%, the person is asked that morning; a week with no count since the last PDF asks nothing;
a PDF sent late covers every count made before it was sent; one design counted again is enough for a
new request; on the first day only stores whose last count is at most 14 days old are asked; a PDF owed
for a store that has no goods any more is closed by the bot.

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
14. `handleFile` (the controller's one hook) never throws. In a group chat it returns false. When the
    records it needs cannot be read it returns false for a person who has no step open, so the old
    sentence is still sent, and answers a person who has the step open.
15. It is built on the live code. The audit-unit change (AUD-D2), built and waiting, edits the same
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
- The week is not a calendar week and nothing forces a weekly count: a store whose stock did not move,
  and which nobody counted, is not asked again. A store that returns to 100% three times inside one
  week is asked once.
- Kano office is asked at the first working morning's check after this goes live only if it still
  reads 12/12 then and its last count (24-Dec) is at most 14 days old, so until 7-Jan-2027; otherwise
  at the next count that completes it.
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
owed PDF where none can be made. This version answers each (3.1, 3.2, 3.4, 3.7).

Round 3 (29-Dec-2026), on the owner's weekly rule and the refined understanding before it was sent:
three reviewers (the readings of his sentence; the rule played through twelve sequences; every sentence
of the reply against the proposal and the code): 32 points, 3 major. (1) The likeliest wrong reading, "a
PDF every week", was not exposed: a store where nothing is sold or counted sends one PDF and then none;
it is now put to him as the one question. (2) A PDF sent late swallowed a count made before it while the
text said such counts "count for the next PDF": the rule is kept and said plainly, and the submission
stands on the counts at Submit. (3) He answered only "how often": the reply now says the other five are
still recommendations. Smaller points closed in this file: which rows each rule reads, how days are
counted, the period's cell that is not a number, rule 5 against a longer period, the checklist tail as
a floor, "3 days" not "3 mornings", the card's "asked" date, the hook that never throws. Several
findings compared the reply with an older draft file, not with the message really sent on 28-Dec, and
were false alarms. The corrected text has not been checked again.

## 9. The build (30-Dec-2026)

### 9.1 The rule as built

Where this differs from 3.2, this stands.

**Complete.** The store's list is not empty, and for every design on it the newest count row of any
kind is a `reconciled` row whose book figures equal the stock now. A `flag_cleared` row is an admin's
tap, not a count, and is passed over (the flag card's button outlives the flag: a clear tapped after
the design was counted again must not open it).

**A request is opened** when the step is on, no PDF is owed, the store is complete, and:

| The store | The condition |
|---|---|
| was never asked | its newest standing count is at most F days old, F = max(`AUDIT_PDF_FRESH_DAYS` 14, period + 7) |
| was asked before, period P ≥ 1 (7) | today is on or after its next request day (below). **Nothing needs to have been sold or counted since the last PDF** ("every week") |
| was asked before, P = 0 | a standing count is newer than the store's newest PDF row, and at most F days old |

**The request days.** They are fixed from the Lagos day R the last request was OPENED: R, R + P,
R + 2P, … The next request is opened on the first of those days after the day S that request was
settled (a PDF that stands, or a closing): `R + P × (floor((S − R) / P) + 1)`.

| Asked Thu 24-Dec, the PDF sent | Next request day |
|---|---|
| the same day, or up to Wed 30-Dec (6 days late) | Thu 31-Dec |
| Thu 31-Dec to Wed 06-Jan | Thu 07-Jan |
| closed without a PDF on Sun 27-Dec | Thu 31-Dec |

A store that is below 100% on its request day is asked at the count that completes it, and its request
days count from that later day (Thu becomes Sat). A request day on a day off is opened on the next
working morning, and the days count from it. An admin's request for a new PDF opens no new request and
moves no day. A request row whose time cannot be read sets no floor (the store is asked as soon as it
is complete, and the new row has a proper time).

**When it is opened.** At the count that completes the store (the tap pad at once; a typed sheet once,
after its reply), at the tap of 📎 Attach the PDF by a person who may send, or at the morning check.
Always under the store's lock, on a fresh read of the sheet, with Settings read strictly.

**Who is asked.** The sender of the newest count the store stands on who may still use the bot; else
the next newest such counter; else the sender of the last PDF; else nobody, and every admin is told.
"May still use the bot" is asked only after the Users sheet was read once in the process.

**Who may send it** (changed by the review of the build, to be told to the owner): the person asked,
and anyone who sent a count the store stands on now: for each design on the list now, the sender of its
newest matching count, unless a later count of that design did not match. A count whose figure moved
with a sale since still is its sender's; a count of a design that left the store is nobody's. The
proposal said "a count since the last PDF"; under "every week" a request needs no new count, and that
rule would have shut out everybody but the person asked.

**Days** are Lagos calendar days. Rows are ordered by their instant, then their day, then their place
on the sheet.

### 9.2 The record

Four results on StockTakes, design cell empty, the detail as one JSON line in the note cell:

| Result | Auditor cell | Note |
|---|---|---|
| `pdf_requested` | who caused it (a person, or `auto`) | `{pdf:1, ask, n, from, to}`: the person asked ('' = nobody), the number of designs, the days the standing counts span |
| `pdf_submitted` | the sender | `{pdf:1, req, files:[{id,u,name,size}], rows:[…]}`: the request it settles, the files by Telegram's reference, the count rows it stands on |
| `pdf_returned` | the admin | `{pdf:1, sub, ask, why}`: the submission sent back, the person asked again, the reason code |
| `pdf_closed` | the admin, or `auto` | `{pdf:1, req, why}` |

Each is written once (`stockTakesRepository.appendConfirmed`: the id is minted first, the append is not
repeated, and after an error the sheet is read for the id). No reader of the audit takes one for a
count (`isPdfRow`): the ticks, the day's two-miss state, the admins' delta card, the web page.

### 9.3 The screens

As 3.3, plain text. What the build added or changed:

- **The request card** (the person's own chat): `📎 <store> · final step` / `All N designs reconciled ·
  asked DD-MMM-YYYY` / `Send one PDF with the pictures of the goods in the store.` /
  `[📎 Attach the PDF]` `[↩ Not now]`. One live card per store and person. After a send-back its second
  line reads `A new PDF is asked by <admin>: <reason>.`
- **A PDF sent plainly** (no button tapped). The checklist of a store on screen names the store: the
  file is that store's when its PDF is owed (also when several stores wait), or when this person may
  open its request at that moment (the checklist then reads "send the PDF"; the request is written as
  📎 Attach the PDF writes it). With no screen open, or another store's checklist, and exactly one
  store waiting, the file is that store's. The card then says, for as long as the step is open,
  `⚠️ Taken as the PDF of the pictures of <store>. Another document? Tap ❌ Cancel.` In the middle of a
  count (the pad, the Add designs prompt, a store list) the file is NOT taken and the count stays; so
  with another flow's screen, or several stores and none on screen. The request card then comes back
  under `⚠️ That file was not taken: a count is open …` / `… another screen is open …` / `… a PDF is
  asked for more than one store …`.
- **The step's card** is drawn again below each file; only the newest one answers (an older card says
  `That card is out of date. Use the card at the bottom.` and loses its buttons).
- **The receipt** `✅ Final submission sent · <store>` / `N designs · K PDF · DD-MMM-YYYY HH:MM` carries
  NO button: it is the person's record of what was sent and when, and a Menu button would turn that
  very message into the menu. A card that ends the step WITHOUT a PDF (`Your files were not recorded`,
  `The PDF step was closed`) carries `[🏠 Menu]`.
- **The checklist line**: `📎 Final step: send the PDF of the store's pictures` with the Attach button
  first (a person who may send) · `📎 Final PDF: waiting for <name> since DD-Mon` (everyone else) ·
  `📎 Final PDF: DD-Mon-YY · <name> · K files · no new request before DD-Mon` with `📎 Show the PDF` for
  admins and the sender · `📎 Final PDF: not sent · closed DD-Mon by <name> · no new request before …` ·
  `📎 Next PDF: count again first: <designs>` · `📎 Next PDF: count a design again`. The checklist waits
  at most 2.5 seconds for it and is otherwise drawn as before.
- **The admins' card** `📎 Audit final submission · <store> (<city>)` / `By <name> · <when> · K PDFs` /
  `X of N designs reconciled · asked <day>` / one line a design `n. <design> · <figure> · <day>` /
  `Counted by: …` / `Figures changed since: …` (+ `Counted again since, did not match`, `New in the
  store since`) with `[↩️ Ask for a new PDF]`. It is one message by construction (the head and the
  closing lines are measured first; the designs that do not fit are named on one line).
- **The admins' notice** `📎 <store> · final PDF not sent` / `Asked: <name> · since <day> (N days)`
  (`…, who can no longer use the bot` · `…, whom the bot could not reach`) or `📎 <store> · final PDF:
  nobody to ask`, with `[✖ Close without a PDF]`.

### 9.4 The step's rules as built

- PDF files only (by type, or by a name ending `.pdf`), up to 5, in the person's own chat. A picture or
  another file keeps the step open and says so. The same file twice is taken once.
- ✅ Submit writes ONE `pdf_submitted` row; its id is minted at the first tap and kept, so a second tap
  after an unclear answer records nothing twice. Every admin of Railway `ADMIN_IDS` but the sender gets
  each PDF (by Telegram's reference; nothing is downloaded) and the card. They are sent it ONCE,
  whichever path gets there first (`completeSubmission`), with the files that are on the RECORD. An
  admin is never sent again what they already have: what is still missing for an admin (a file, the
  card, everything) is tried again by the follow-up look, three times, and that alone. A submission
  counts as SENT ON once one admin has the card (mark `sent:<id>`); only a PDF that NO admin has is
  sent on by the morning check (step 5: one try a day, for three days; a try that could not even
  read the PDF is not counted), and the receipt then says `No admin could be reached just now …`;
  the sender is not sent that receipt again by the check, and gets one more when the PDF arrived.
  When the three looks are over and an admin still has not got all of it while another has the
  card, the admins who have it are told once: `<name> could not be sent all of it. It is on record:
  open it from the store's audit list (📎 Show the PDF).` Any admin can open a PDF from the store's
  checklist.
- An admin's send-back or closing whose answer was lost is finished by that admin's next tap, once
  (mark `tap:…`, so not again after a restart). While the database cannot be asked the tap answers
  `It could not be checked just now. Tap again in a minute.` and the card keeps its buttons.
- A Submit whose answer was lost: the person reads `It is not known whether the PDF was recorded. Tap
  ✅ Submit again in a minute`; the sheet is looked at again by itself (60, 120, 180 seconds) and a row
  that is there is finished exactly as a Submit that answered. Leaving the step after such a Submit
  looks at the sheet first: a PDF that is on record is sent on, never dropped with "not sent".
- ↩ Not now · ❌ Cancel · a typed `cancel` · an audit button tapped meanwhile (✖ Close of an older
  audit card too) leave the step; refused while the PDF is being written. A step opened from the
  store's checklist returns to it. A PDF that is on record but cannot be sent on at that moment is not
  called "sent": the step stays, and its card becomes the receipt when the sending-on works.
- The step remembers its own card on its file list (`fs.cardId`), so an older copy of the audit's
  session written back by a screen that was still drawing cannot make that card "out of date"; a
  checklist is not drawn over a step that a PDF opened while the list was being read; a card sent
  while the step ended is taken down and the receipt stays.
- Typed words: in a group they are not the step's. `cancel` and `/cancel` close the step. `done`,
  `send`, `submit`, `ok` stay in the step (`Tap ✅ Submit to send it.`). A line whose first word is a
  verb of the bot's typed script (`Stock 9006`, `Sell 771, 779`, `Bale 1112`, `help`) goes to its own
  door only while NO file is on the list; with a file on it the line is kept (`Typed lines are not
  read while a PDF is on the list. Tap ✅ Submit, or ❌ Cancel first.`), because such a line can open
  another screen and the files would be gone without a word. Anything else (a bare number too) gets
  `Typed words are not read here. Send the PDF as a file`.
- While the outcome of a Submit is not known, the list is closed: no file is added and none removed
  (the first Submit may be on record with the list as it was). Only a Submit that ANSWERS opens it
  again; a later tap that fails before it could look does not.
- A checklist opened in a GROUP is not taken over by a PDF sent in the person's own chat (the audit
  session knows the chat it was opened in); a script line typed in a group while a file is on the
  list is kept, and the person is told in their own chat.
- The session is the audit's own (`wh_audit_flow`, step `await_pdf`), one hour, renewed at every file.
- An admin's ↩️ Ask for a new PDF (one tap, one reason of three) and ✖ Close without a PDF (one reason
  of three) each write one row; an admin's own write whose answer was lost is finished by that admin's
  next tap. An admin cannot send back their own submission while another admin exists.
- The person's cards carry no figure (the count is blind): designs are counted, days are named.

### 9.5 The morning check as built

Every five minutes (first three minutes after a start) a check looks whether today's run is due: a
working day (the attendance working days), at or after `AUDIT_PDF_REMINDER_HOUR` (9; only 6 to 17 are
taken) and before 18:00 Lagos, once a day (memory and Postgres `job_runs`, job `audit_final_pdf`).
Nothing is read before 06:00 or from 18:00. A run:

0. tells every closing by the bot of the last three days that was not told yet, read off the sheet:
   after an answer that was lost, after a restart, and until one admin was reached; the person once;
1. closes an owed PDF of a store that was removed, is no longer audited or has no goods on its list,
   and tells every admin and the person at once (a closing this very run wrote is told by memory,
   also while the database cannot be asked). The bot closes NOTHING when the stock sheet names no
   store with goods at all (it answered empty, or its warehouse cells are gone): the check then
   comes back five minutes later. A store whose closing failed is left alone for the rest of that
   run. (A rule "never every owing store at once" was built in round 3 and taken out again in round
   4: two stores that truly had no goods stayed owed without end);
2. opens a request wherever the rule holds, and sends the card;
3. asks the person of each owed PDF again: one try a day (remembered across a restart), not on the day
   the request went out. When the request names nobody who can be asked, somebody whose count the
   store stands on, and who may send, is asked;
4. tells every admin, by two notices that are decided each for itself and have a mark each. AT ONCE
   (mark `<row>:now`) when nobody can be asked, the person asked can no longer use the bot, or the
   card could not be delivered, also when that happens after the other notice was given; and ONCE
   (mark `<row>`) when the PDF has been owed for `AUDIT_PDF_TELL_ADMINS_DAYS` (3) days. One card
   serves both when both are due;
5. sends on a PDF that is on record and that NO admin has (a restart after a Submit whose answer was
   lost; no admin could be reached): one try a day, for three days.

Every mark is kept in memory and in Postgres `job_runs` (`audit_final_pdf_told:<key>`,
`audit_final_pdf_reminded:<store key>`); a question to the database is given up on after 8 seconds.
A first notice then goes by memory; a step that would send something AGAIN on "no mark" (a closing
told, a PDF sent on, an admin's finished tap resumed) waits for an answer instead of guessing. A
reminder and a notice are claimed before they are sent, and a check that was given up on stops at its
next step, so checks released together send nothing twice. The keys of the marks: `<row>` and
`<row>:now` the two notices · `closed:<row>` / `closedp:<row>` a closing by the bot told to the
admins / to the person · `sent:<row>` a PDF sent on · `tap:<r|c>:<id>:<admin>` an admin's finished
send-back or closing tap.

**Nothing is decided on a sheet that could not be read.** The store list is read strictly
(`auditWarehouses({ strict: true })`: Inventory, Settings, the removed list), and so are Settings and
the Users sheet. A failed read ends the run with nothing written or sent; the day is not marked done
and the next check runs it. A run that could not finish a step (a card that did not reach the person
at opening, a notice that reached no admin) is run again five minutes later; an undeliverable reminder
is tried once a day and then told to the admins, so no check repeats for ever. A run that has not come
back after 15 minutes is given up on.

### 9.6 Files

| File | What it holds |
|---|---|
| `src/services/auditFinalPdf.js` | the rules (pure: `parseSettings`, `pdfState`, `snapshot`, `nextRequestDay`, `decide`, `personToAsk`, `counters`, `mayAttach`) and the writes (`ensureRequest`, `submit`, `sendBack`, `close`), each under the store's lock on a fresh read |
| `src/services/auditFinalPdfCards.js` | every word of every card, and the sends that need only a bot (`sendRequestCard`, `tellAdmins`, `fanOut`) |
| `src/flows/auditFinalPdfFlow.js` | the step: `handleCallback` (every `wai:fs:` tap), `handleFile` (the controller's last file branch), `handleStepText`, `afterCount`, `checklistPart`, `completeSubmission` |
| `src/services/auditFinalPdfReminder.js` | the morning check |
| `src/repositories/stockTakesRepository.js` | `PDF_RESULTS`, `isPdfRow`, `getAllFresh`, `appendConfirmed`; `rowsForDay` leaves PDF rows out |
| `src/flows/warehouseAuditFlow.js` | the hooks: the checklist's lines and buttons, `afterCount` after a matching count and once after a typed sheet, `wai:fs:` before the session guard, the strict store list |
| `src/controllers/telegramController.js` | ONE insertion (7 lines): the last branch of `handleFileMessage` |
| `server.js` | one line: the morning check is started |
| `src/controllers/apiController.js` | the web page's audit count and feed leave PDF rows out |
| `src/utils/ttlCache.js` | FIX-TTLCACHE (own commit): a read that was on its way when a row was written is not kept in the cache |

Callbacks, all `wai:fs:`: `a:<tag>` Attach · `n:<tag>` Not now (request card) · `s` Submit · `d` Remove
last · `x` leave the step · `v:<submission>` Show the PDF · `r:` / `rb:` / `rw:<submission>:<u|w|f>` ask
for a new PDF · `c:` / `cb:` / `cw:<request>:<a|g|n>` close without a PDF. The store tag is the first
eight hex characters of the SHA-1 of the store's name, lower-cased and trimmed.

Settings (in-code defaults; the bot adds no row): `AUDIT_FINAL_PDF` 1 · `AUDIT_PDF_EVERY_DAYS` 7 ·
`AUDIT_PDF_REMINDER_HOUR` 9 · `AUDIT_PDF_FRESH_DAYS` 14 · `AUDIT_PDF_TELL_ADMINS_DAYS` 3.

### 9.7 What a later change must respect

1. No reader of StockTakes may take a PDF row for a count: a new reader filters with
   `stockTakesRepository.isPdfRow`.
2. A PDF row is written through `appendConfirmed` only, inside the store's lock
   (`audit-final-pdf:<store>`), after a fresh read. No Telegram send happens inside that lock.
3. Whatever closes or refuses something for a store that is "not on the list" reads the list strictly.
   A screen reads it leniently.
4. A person is never taken for "cannot use the bot" before `finalPdf.ensureUsersRead()`.
5. The person's cards never carry a figure; a new card of the person is checked against the test's
   `NO_FIGURE` pattern.
6. A submission reaches the admins through `completeSubmission` only (once per process, the files of
   the record). A new path that finds a submission on the sheet calls it.
7. A handler that awaits never writes an older copy of the session back: `sessionStore.set` keeps a
   SHALLOW copy, so it reads the session again after an await.
8. The step lives in the audit's own session type. A new audit button needs no code here: while the
   step is open every `wai:` tap but `wai:fs:` and `wai:close` returns to the checklist.
9. AUD-D2 (the audit report's unit, built and not deployed) edits the same flow file and store screen;
   its callbacks start `wai:au`, these start `wai:fs:`.
10. To take the step away use Settings `AUDIT_FINAL_PDF` = 0, not a rollback: code from before this
    change counts the PDF rows already on the sheet as audits on the web page.
11. A message is sent once by claiming it BEFORE the send (`_remindedOn`, `_told`, `_fanned`), and
    the claim is taken back when nobody was reached. A new send of the check follows that order.
12. A plain file is decided inside the person's lock on the session as it is then, and is never
    taken while the audit is in the middle of a count: a new audit step that holds typed or tapped
    work is, by default, such a step (only `checklist` takes a file).
13. A new notice of the morning check gets a mark of its own (`wasTold` / `markTold`); two notices
    never share one.

## 10. How the build was checked

**The gate, on the code that went live:** 6,446 tests pass, smoke 624, lint 0 errors on the code that went live. Before the build the live code stood at 6,304
tests; the build added 134 of its own (the rules, the record, and the whole step through the real
controller with a recording bot, fake sheets and a stand-in for `job_runs`) and one for FIX-TTLCACHE.

**Independent review, four rounds; every finding of rounds 1 to 3 was attacked by a second reader.**

| Round | What was read | Who | Found |
|---|---|---|---|
| 1 | the first build | five readers (the rules, the step, the morning check, the cards and notices, the code that was there before), a second reader each | ONE MAJOR fault, found by three readers and closed before anything was live: the morning check read the store list leniently, so one failed read of the stock sheet made stores drop off the list and their owed PDFs were closed as "not audited any more". About forty smaller points (who may send under "every week", a cleared flag taken for a count, the Users sheet not read yet, a PDF sent with the checklist open not taken, a Submit whose answer was lost never reaching the admins, typed script lines swallowed, a check that could hang for good) |
| 2 | the corrections of round 1 | three readers, a second reader each, and 431 single faults planted in the code to test the tests (253 caught at once) | no major fault; about thirty smaller points, most of them rare timing cases (a card taken for out of date after an older copy of the session was written back, a file sent in the middle of a count ending the count, a receipt deleted by a card that was on its way, an unreachable admin never sent the PDF, a closing by the bot that nobody was told) |
| 3 | the corrections of round 2 | two readers, a second reader each | eighteen points, one filed as major and closed before anything was live: when ONE file of a submission could not be delivered to an admin, that admin would have been sent the card and the other files again at every check, every five minutes for three days. The others: the list lock released by a failing tap, a notice lost when a person became unreachable after the days notice, re-sends after a restart when the database could not be asked, the bot closing every owing store at once on a broken stock read |
| 4 | the corrections of round 3 | two readers | about 1,400 sending scenarios (1, 2 and 5 files to 1, 2 and 3 admins, every single piece failing once, always, or for everybody, with restarts and four days of checks) and the notices over eight days played tick by tick: nothing was sent twice and nothing was lost with the database up. No major fault; thirteen points (two minor, eleven notes). Closed with tests: a closing by the bot told at once also while the database is down; an admin missed after the three looks named to the admin who has it; the check's try of the day not spent by a failed read; no repeated receipt; a tap that cannot be checked; a cancel said once; the Users read. One correction of round 3 was taken out again (the bot never closing every owing store at once: it left truly empty stores owed without end). These last corrections were checked by their tests, eight planted faults (seven caught; the eighth cannot change an outcome that matters) and the gate, not by another reader |

What the planted faults of round 2 showed to be untested was given tests where it can change an
outcome: more than one file, a sender who is not the person asked, the marks across a restart, a
closing by the bot, the follow-up look, five files, the hour of the step.

**Not checked by anyone:** a real phone, live Telegram (its burst limit for several PDFs and a card to
one chat; message ids across a group and a private chat), the live sheet (how its time cells come
back), the live Postgres `job_runs`, and whether every id of Railway `ADMIN_IDS` can receive messages.


## 11. The owner's live check

Nothing has run on a phone, on live Telegram, on the live sheet or on the live database. The first
request is the first real run.

1. **The first request.** The morning check runs on working days from 09:00 to 18:00 Lagos, and for
   the first time about three minutes after a restart. So after a deploy inside those hours the
   person who sent Kano office's newest count gets the request card within minutes, IF the store
   still reads complete and its newest count is at most 14 days old (counts of 21 to 24 Dec: until
   7-Jan-2027). A sale since then takes the store below 100%: it is then asked at the count that
   completes it. After a deploy outside those hours: the next working morning.
2. **The person's phone:** `📎 Kano office · final step` / `All N designs reconciled · asked <day>` /
   `[📎 Attach the PDF] [↩ Not now]`. Tap 📎 Attach the PDF, send ONE PDF as a file (📎 → File): the
   card lists it. Send a picture: it is refused with one sentence. Tap ✅ Submit: the card becomes
   `✅ Final submission sent · Kano office` / `N designs · 1 PDF · <day and time>`.
3. **Each admin's phone:** the PDF, then the card `📎 Audit final submission · Kano office (Kano)` with
   one line a design (figure and day), `Counted by: …` and `Figures changed since: …`. The sender, if
   an admin, gets neither.
4. **The checklist** (🔍 Warehouse Audit → Kano → Kano office): `📎 Final PDF: 30-Dec-26 · <name> · 1
   file · no new request before 06-Jan`; an admin and the sender have `📎 Show the PDF`.
5. **A new PDF:** on the admins' card tap `↩️ Ask for a new PDF` → `The pictures are unclear`: the
   person gets the card again with the reason; their new PDF comes with a new card.
6. **The StockTakes tab** gained rows with an empty design cell and the results `pdf_requested`,
   `pdf_submitted` (and `pdf_returned` after step 5). No column was added and no count row changed.
7. **The switch:** add a Settings row `AUDIT_FINAL_PDF` = `0`: within half a minute the checklist
   carries no PDF line and nothing is asked. Back to `1`.
8. **The week:** on the same weekday of the next week the store is asked again, at 09:00 if it is at
   100% then, else at the count that completes it.

## 12. Limits, and what was noticed and not changed

**Limits, told to the owner**

- The PDF exists in Telegram only: in the chats it was sent to, and by its reference on the record.
  It is in no backup and cannot be opened from the sheet or the web page.
- The bot does not look inside the PDF. It cannot tell what is pictured.
- The bot knows who SENT each count, not who stood in the store.
- A store that reads N/N with a later count that did not match is not asked until that design is
  counted again; the checklist names it.
- Designs and stores that are not in the system yet (the old-stock lists) are outside the 100%.
- The request day is not a calendar weekday for ever: a store that completes late, or whose day falls
  on a day off, is asked on that later day and its days count from it.
- A store renamed on the stock sheet (also a mere change of spelling) while a PDF is owed drops off
  the list under its old name: the owed PDF is closed by the bot as "not audited any more", and its
  count rows stay under the old name (older than this change).
- A button of the audit tapped in the very instant a PDF arrives can write its older copy of the
  session over the step: the step's card then says `That step is closed. Tap 📎 Attach the PDF again.`
  when tapped. Nothing is recorded wrongly; the PDF is attached again.
- Who may send has no age limit: a design that left the store and came back gives the person who
  counted it long ago the right to send while it is on the list. The admins' card names the sender.
- When the person asked left and a counter is asked instead, the admins' notice names the person who
  is reminded, not "in place of".
- Without Postgres (never in production) the check's marks live in memory: after a restart a reminder
  and a notice of that day can repeat, a closing by the bot is told again, and a PDF of the last
  three days is sent on once more. With Postgres configured but not answering, a first notice and a
  reminder can repeat once per restart; nothing is sent on or told as closed a second time.
- An admin who could not be reached for the first six minutes after a Submit, while another admin
  got the PDF, is not sent it later by the bot (an id that can never be reached must not keep the
  check busy). The admin who has it is told by name; the PDF opens from the store's checklist.
- After a restart, a PDF that no admin has the CARD of is sent on as if for the first time: an admin
  who had the files and not the card gets the files again, once.
- While the stock sheet names no store with goods at all, nothing is closed, the people of the
  stores that would be closed are not asked, and the check comes back every five minutes. Right for
  a misread; if it were the true state for days, those requests would wait with nobody told.
- The notice "could not be reached" comes a day late when, on the same day, the person's card could
  not be delivered, no admin could be reached either, and the bot restarted.
- The typed `AUDIT` sheet is accepted in a group chat (older than this change); the PDF step works in
  the person's own chat only.

**Noticed and not changed (the owner's word)**

- A typed greeting or `/menu` draws the main menu without ending an open flow (house-wide); the step
  then stays open under it until its hour ends.
- `sessionJanitor.leaveFlow` reads `auxMsgIds` while sessions store `_auxMsgIds` (older).
- The audit's own tap handler reads the session before its awaits and stores that copy afterwards
  (older; the cause of the limit above). One lock per person around the audit's taps and the file
  would close it; it changes the timing of every audit tap, so it was not done on the day of the
  deploy.
