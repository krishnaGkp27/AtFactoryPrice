# DRV-1 — 📥 Photos from Drive

Status: SHIPPED 11-Dec-2026 (deployed on the owner's word: "go ahead with the deployment"). Not yet run on live Google Drive, Claude or Telegram: the owner's first run is the live check (section 10).

## 1. The owner's words

11-Dec-2026, with a Drive folder of seven catalogue pictures (four designs of the December container):

> "I want you to build code within the system of a Telegram bot where I can push to the Telegram bot that will
> retrieve the file from the drive. It has a specific location, as mentioned here, and will go through the same
> channel which already exists, asking for approval from the admin. The Telegram bot will keep on giving me the
> picture, the numbers, and the colour name, as we have it today in code, and I will keep on approving as the
> first admin finalizing both number and name of shade."

> "The person like me who is approving it will be the first admin. After making sure that all the sheets are
> mapped correctly and designs are mapped correctly with the proper container associated with the image, once I
> submit it, it goes to the second admin."

> "Connect the reader to the claude, which needs an Anthropic key on Railway."

> "For the folder, I ask you to copy it and derive it in a second place, which can be accessible to you."

> "Yes, you can test the main controller to make this new feature, but not disturb the existing one."

## 2. What it is

A second way INTO the existing catalogue-photo approval, never a second approval.

- 📷 Upload Product Photo (the existing door): a person sends a photo in the chat.
- 📥 Photos from Drive (this door): an admin taps, the bot fetches the pictures of one Drive folder, and hands
  them over one at a time with the design, the container and the shade numbers and colour names it could work
  out. The admin corrects them and taps ✅ Send for approval.

From ✅ Send onward everything is the existing path: a `pending` DesignAssets row, one `design_asset_upload`
request raised through `approvalGate.raise`, the photo and the card sent to the other admins, one admin approves
(never the person who sent it), the existing executor activates the photo. **No new action code, no sheet
column, no change to `risk/evaluate.js`, `approvalEvents.js`, the executor or the existing upload door.**

BUSINESS_RULES §3 holds link by link: goods → image (the Drive picture) → operator (the first admin, on the
card) → approval (the second admin). The reader only proposes; nothing it reads is written until a person sent
the card.

## 3. Decisions

| # | Decision | Source |
|---|---|---|
| D1 | The door is for admins: an id in Railway `ADMIN_IDS`, the same rule that decides the tile. An admin by the Users sheet only is refused like anyone else. It opens only in the person's private chat with the bot (chat id = user id): the tile and a tap anywhere else are refused with one plain line (`📥 Photos from Drive opens in your private chat with the bot.`), nothing is stripped or deleted there, and a typed line in another chat is not taken. Every tap and typed line re-checks. | owner: "the person like me … will be the first admin"; review 11-Dec |
| D2 | The first admin's ✅ Send is the SUBMIT. The existing rule then applies unchanged: one admin approves, never the sender. | owner, 11-Dec |
| D3 | The Drive location is ONE folder, kept in Settings `CATALOG_PHOTO_DRIVE_FOLDER` (id or link; blank by default). An admin sets or changes it from inside the door by sending the folder's link. | owner: "It has a specific location"; agent: in-bot set, so no sheet edit and no deploy for the next container |
| D4 | The bot reads the folder with its own Google account, read-only (`drive.readonly`). The folder must be shared with that account, view only. The owner's original folder stays private; a copy was made for the bot. | owner: "copy it … in a second place" |
| D5 | Design and page come from the FILE NAME, checked against the designs in stock. Nothing is guessed: a name that matches no design leaves the design empty and the admin types it. | agent; §3 "must ask a human, never guess" |
| D6 | The container is the one that holds the design in stock. Several → the admin picks. None → the admin picks (every container, or Generic). | owner: "the proper container associated with the image" |
| D7 | Shade numbers and colour names are proposed by the picture reader: Claude when `ANTHROPIC_API_KEY` is set, else OpenAI when its key is set, else nothing. The reader is the bot's ONE shade reader (`ai/colorDetector`), so the existing upload door gets the same proposal. | owner: "Connect the reader to the claude" |
| D8 | The picture given to the reader is a resized copy with no metadata. The original bytes (which carry the phone's GPS position) never leave Drive and the bot's memory. | agent |
| D9 | A picture already sent (its Drive file id is on a DesignAssets row that is pending, active or replaced) is not offered again. A rejected one is offered again. | owner: "un-uploaded" |
| D10 | With no photo live for the design + container, every picture is sent as a page (`catalogMode: 'add_page'`), so two pages of one design may be approved in either order. With a photo already live, the admin chooses: add a page (default) or replace. | agent |
| D11 | A typed design must be a design in stock. A photo under a code the stock sheet does not hold would never be shown. | agent; owner: "designs are mapped correctly" |

## 4. Screens

All text plain or escaped: a design code, file name or colour name with `_ * [ \`` must never make Telegram
refuse a card. Photo captions stay under 1,024 characters (`utils/textBudget`), other texts under 4,096.

### 4.1 Home (`act:drive_photos`, `dpi:home`)

```
📥 Photos from Drive
📁 Catalogue photos for the bot
7 pictures · 2 already sent · 5 to do
🤖 Reader: Claude

[▶ Start (5)]
[📁 Change folder]
[❌ Close]
```

- `🤖 Reader: Claude` · `🤖 Reader: OpenAI` · `🤖 Reader: not connected — you type each list`.
- Nothing to do: `✅ Every picture in this folder was already sent.` and no Start button.
- Files that are not a readable picture (HEIC, PDF, over 25 MB) are counted on one line:
  `⚠️ 2 files cannot be used: IMG_1.heic, list.pdf`. Subfolders are ignored and counted: `ℹ️ 1 subfolder ignored`.
- No folder set:

```
📥 Photos from Drive
No Drive folder is set yet.
Send the folder's link here.

The folder must be shared, view only, with:
<the bot's Google account>

[❌ Close]
```

- Folder not readable: `⚠️ The bot cannot open this folder.` + the reason in plain words (not shared with the
  bot's account · not found · Google did not answer) + the same share line + `[🔄 Try again] [📁 Change folder]
  [❌ Close]`.
- The DesignAssets sheet or the stock sheet could not be read: `⚠️ The records could not be read right now.
  Nothing is shown rather than a wrong list.` + `[🔄 Try again] [❌ Close]`. Never "0 already sent".

### 4.2 One picture

The message is the PHOTO with the design number stamped top right (the existing stamp), captioned:

```
📷 9121 · page 1 · picture 2 of 5
📄 9121-1.jpg
🚢 Container: Dec26
🤖 Read by Claude — check every number and name
Shades (12):
1. Black • 2. Navy • 3. Grey • 4. Brown …
```

Buttons:

```
[✅ Send for approval]
[✏️ Fix some shades] [📝 Type the whole list]
[🚢 Change container] [🔢 Change design]
[⏭ Skip] [❌ Stop]
```

Lines that depend on the state:

- Source of the list: `🤖 Read by Claude — check every number and name` · `🤖 Read by OpenAI — check …` ·
  `📋 From the earlier photo of 9121 — check` · `✍️ Typed by you` · `⚠️ No shades yet — tap 📝 Type the whole list`.
  A reader confidence under 0.5 adds `⚠️ The reader was not sure.`
- `🚢 Container: Dec26` · `🚢 Container: 🌐 Generic (all containers)` · `⚠️ Choose the container` (then the
  container chips are drawn on the card itself, one per container that holds the design).
- Design not found from the file name: first line `📷 Design not set · picture 2 of 5` and
  `⚠️ The file name matches no design in stock — tap 🔢 Change design`. The photo is then shown without a stamp.
- A photo is already live for this design + container: `📑 9121 has 2 pages live for Dec26 — this adds page 3`
  with the button row `[➕ Add as page 3 ✓] [♻️ Replace them]`; after Replace is chosen:
  `♻️ Replaces the 2 live pages of 9121 (Dec26) when approved` and, when other pictures of the same design are
  still to do or waiting, `Have this one approved before the other pages of 9121.`
- Page order (pages are shown in the order they are SENT; a warning, never a refusal): a page sent while a
  lower-numbered page of the same design in this folder is still not sent adds
  `⚠️ 9121-1.jpg is not sent yet: pages are shown in the order they are sent.`; a page sent while a
  higher-numbered page of the same design and container is already waiting or live (its number read back from the
  file name kept in the row's note) adds `⚠️ Page 3 of 9121 is already waiting or live for Dec26: this page will
  be shown after it.`
- **✅ Send for approval is drawn only when design, container and at least one shade are set**, and the photo on
  the card carries the stamp of that design.

Only the newest card is live. A tap on an older card answers `This card is out of date.` and removes its buttons.

### 4.3 Typed steps

Each is a short prompt with `[⬅ Back to the picture]`; typed `cancel` does the same. The prompt and the typed
message are removed afterwards where Telegram allows. A wrong line is refused with the reason and the step stays.

A typed step takes only its own lines; anything else is left to the rest of the bot:

- the folder step takes only text that parses as a folder reference or clearly is a link;
- ✏️ Fix, 📝 Whole and 🔢 Design are live for 10 minutes from their prompt; after that the step is closed and the
  line is not taken;
- in those three steps a line that is one of the bot's own typed script lines (its first word, standing on its
  own, is a verb of the typed script — `Stock`, `Sell`, `Return`, `Transfer`, `Balance`, `Help`, `Menu` … — or it
  starts with `/`) is not taken;
- while a picture is being fetched no typed step waits.

- **✏️ Fix some shades** — only what changes: `3:Navy, 7:Dark Green` sets or adds those numbers, `-5` removes
  shade 5. Commas or new lines between entries. Every entry must carry its number.
- **📝 Type the whole list** — replaces the list: `1:Black, 2:Navy, 3:Grey`, or plain names in order
  (`Black, Navy, Grey` → 1, 2, 3). Commas or new lines. Numbered and plain entries are not mixed. The prompt
  shows the current list as one tap-to-copy line.
- **🔢 Change design** — the design number as the stock sheet writes it (letter case and spaces do not matter).
  Not in stock → refused. The card is drawn again with the new stamp, the container worked out again.
- **📁 Change folder** — the folder's link or id. The bot checks it can list the folder BEFORE saving it.

Shade rules (`utils/shadeList.js`): number a whole number 1–999; name 1–30 characters after trimming; no number
twice in one message; at most 60 shades on a picture; result sorted by number.

### 4.4 Container picker (`🚢 Change container`)

The same card, buttons replaced: one chip per container that holds the design, then `📋 All containers` (every
arrival batch), `🌐 Generic (all containers)`, `⬅ Back to the picture`.

### 4.5 Send

1. Re-check: admin · the card is the live one · design, container, shades set · the Drive file is not already on
   a pending / active / replaced row (strict read; unreadable → nothing sent, the card says so).
2. `designAssetsService.stageUpload` (stamped and plain copies archived as today) with
   `notes: 'drive:<fileId> · <file name>'`.
3. `persistPending` with the Telegram file id of the card's photo and the container.
4. `approvalGate.raise` with the SAME call shape as the existing door (`fresh`, `guard: false`, its audit line),
   `actionJSON` = the existing fields + `source: 'drive'`, `driveFileId`, `driveFileName`.
   A raise that fails (throws or is refused) after the row was written: the queue is read by the request id.
   Row found → treated as raised (audit, admins told, the sent card). Row absent → the picture row is set
   `inactive` and the card says nothing was sent. The queue unreadable → nothing is deactivated, the card says the
   request may have been raised and to look in 🛂 Approvals, and the picture stays counted as sent (no ✅ Send).
5. `approvalEvents.notifyAdminsApprovalRequest` — the photo + the card to every other admin. Summary line:
   `Product photo: 9121 · Dec26 · page 1 · 12 shades — from Drive (9121-1.jpg)`. When a page is already live for
   the design + container it ends ` — NEW PAGE, keeps the existing photo` (add a page) or
   ` — REPLACES the live photo` (replace); with no page live there is no suffix.
6. The card loses its buttons and gains `✅ Sent for approval · R-XXXX — waiting for the second admin`.
7. The next picture is fetched and shown by itself. After the last one:
   `📥 Done · 5 sent · 1 skipped` + `[📥 Photos from Drive] [❌ Close]`.

A second tap of ✅ Send while the first is being handled answers `Already being sent.` and writes nothing.

`⏭ Skip` leaves the picture for the next run. `❌ Stop` ends the run and says how many were sent.

## 5. How each value is worked out

**Design and page from the file name** (`services/drivePhotos.parseFileName(name, designsInStock)`):

1. Drop the extension, trim.
2. A page mark is one or two digits at the end: `-2`, `_2`, ` - 2` (spaces around the dash), ` 2`, `(2)`.
3. When BOTH readings are designs in stock — the whole name (letter case and inner spaces ignored) and the part
   before a page mark — the design is NOT set and the card says `⚠️ The file name fits two designs in stock:
   91212 and 9121 page 2 — tap 🔢 Change design`.
4. Else the whole name is a design in stock → that design, no page number.
5. Else the part before the page mark is a design in stock → that design, that page. (`90253-A.jpg` is design
   `90253-A`; `9121-2.jpg` and `9121 - 2.jpg` are design `9121` page 2; `9059-C-2.jpg` is design `9059-C` page 2.)
6. Else the design is not set.

When the admin types the design (🔢 Change design), the page number is the file name's mark only when the typed
design is the part before the mark; otherwise the picture has no page number.

The design is written as the stock sheet spells it.

**Order**: by name with numbers compared as numbers, so `9121-1`, `9121-2`, `9121-10`.

**Container** (`drivePhotos.containersFor(design, inventoryRows)`): the distinct arrival batches of the rows of
that design, any status. One → set. Otherwise not set.

**Shades**: the reader on a copy at most 1,568 px on its long side, JPEG, no metadata → else, for a picture with
no page number or page 1, the list of the newest live photo of the same design → else none.

**Page mode**: no live photo for design + container → `add_page`, nothing asked. Live photo → `add_page` by
default, `replace` when the admin chose it.

## 6. The reader on Claude

`src/ai/colorDetector.js` keeps its one export `detectShadesFromPhoto(buffer, mime)` and its contract (an object
or `null`, never a throw). Inside:

1. `ANTHROPIC_API_KEY` set → Claude through the SDK the bot already uses for labels
   (`@anthropic-ai/sdk`, `client.messages.create`, model `config.ocr.anthropicModel`, adaptive thinking, the
   picture as a base64 image block before the text). Answer = the text blocks, parsed as the same JSON
   (`{shades:[{number,name}], confidence}`), a code fence tolerated.
2. Claude not set, failed or unparseable → the OpenAI call as it is today, when its key is set.
3. Else `null`.

The result gains `source: 'claude' | 'openai'`. New export `readerName()` → `'Claude' | 'OpenAI' | null`.
A test seam injects fake clients; no test touches the network. The sanitising of the list is unchanged.

## 7. Files

New:

- `src/flows/drivePhotosFlow.js` — session `drive_photos_flow`, callbacks `dpi:`, `start`, `handleCallback`,
  `handleText`.
- `src/services/drivePhotos.js` — pure: file name → design + page, order, containers, already-sent, caption and
  keyboard builders, summary line.
- `src/utils/shadeList.js` — the shade entry rules (`parseWhole`, `applyFix`, `format`).
- `src/repositories/driveReadClient.js` — read-only Drive: `parseFolderRef`, `folderInfo`, `listFolder`,
  `download` (size cap), `accountEmail`; errors named `not_configured` · `no_access` · `not_found` · `not_folder` ·
  `too_large` · `other`;
  a test seam for the Google client.

Changed, each as small as it can be:

- `src/ai/colorDetector.js` — §6.
- `src/services/activityRegistry.js` — one tile `drive_photos` · `📥 Photos from Drive` · hub `designs`,
  admins only.
- `src/controllers/telegramController.js` — owner approved 11-Dec ("not disturb the existing one"): one
  `act:drive_photos` case, one `dpi:` route, one typed-text hand-off for the session `drive_photos_flow`.
  Nothing else in that file.
- `src/repositories/settingsRepository.js` — `CATALOG_PHOTO_DRIVE_FOLDER: ''`.
- `src/repositories/designAssetsRepository.js` — only if it has no read that throws on failure: add one.

Callbacks (`dpi:`, all session-bound, every one re-checks admin, all under 64 bytes): `home` · `go` · `send` ·
`fix` · `whole` · `dz` · `ct` · `ct:<i>` · `ct:all` · `ct:g` · `md:a` · `md:r` · `skip` · `stop` · `fold` ·
`retry` · `back` · `close` · `noop`.

Settings: `CATALOG_PHOTO_DRIVE_FOLDER` — blank; the folder id or link. Written by the door (`📁 Change folder`),
audit `drive_photos_folder_set`.

## 8. Tests (zero credentials, no network — `test/helpers/noNetwork` first in every new file)

Unit: file name → design + page (the cases of §5, a design with a letter suffix, a name matching nothing, page
marks); name order; containers; already-sent by status; shade rules (whole list, fix, removals, every refusal);
caption under 1,024 with 60 shades; the reader (Claude answer parsed, fenced JSON, garbage → OpenAI fallback,
no key → null, a throw → null, `readerName`); the Drive client (link forms, paging, a refused folder, the size
cap).

Characterization through the REAL controller with a bot that refuses what Telegram refuses (text of a button not
a string, callback data over 64 bytes, a caption over 1,024, unbalanced Markdown):

- the tile is on an admin's menu and on nobody else's; a non-admin's `act:` and `dpi:` taps are refused;
- no folder → the link is typed → saved → the home card; an unreadable folder saves nothing;
- home counts; start; the card of a one-page design; ✅ Send → one pending DesignAssets row with the note
  `drive:<id>`, one ApprovalQueue row `design_asset_upload` by the sender, the other admin sent the photo and
  the card, the sender not; the row's fields are the ones the existing door writes;
- two pages of one design → both `add_page`; a design with a live photo → the page row, Replace → `replace`;
- several containers → no Send until one is picked; Change container; Generic;
- a file name matching no design → no Send until a design in stock is typed; a design not in stock refused;
- Fix some shades, Type the whole list, each refusal, Back;
- Skip, Stop, the Done card; an older card's tap; a double Send; a picture already sent is not offered;
- a failed stock / DesignAssets read shows the failed-read card; a failed Drive download skips nothing silently
  (the card says the picture could not be fetched, with Try again and Skip);
- the existing 📷 Upload Product Photo tests pass unchanged, and its reader path with no Anthropic key behaves
  exactly as before.

## 9. Not done

- The copy of an approval under 🛂 Approvals still shows no photo and no shade list for a photo request (as
  today); the message each admin is sent does.
- Subfolders, HEIC pictures, PDFs.
- Reading the container from a folder name.
- A picture sent with ♻️ Replace while other pages of the same design wait depends on the order of approval; the
  card says so.
- Two admins running the door on one folder at the same moment are protected only by the re-check at Send.
- The reader is not told the design or the earlier shade names.

- **Picture quality (parked by the owner, 11-Dec-2026: "Leave it for now. We'll do it later.").** A Drive original of
  5,100 to 6,000 px is stored and shown at 1,280 px (about 5 to 6% of its pixels): the door reuses the existing
  1,280 px, JPEG 88 rule, and Telegram recompresses a photo again. The originals stay in Drive and each row's note
  keeps its Drive file id, so a picture can be upgraded later. Proposed, not built: store and send at 2,560 px, and a
  `🔍 Full quality` button that sends the stamped picture as a file at the original resolution (one new last column
  on DesignAssets for its Telegram id; small additions to the controller and `approvalEvents.js`).

## 10. Owner's steps and live check

1. Railway → the bot's service → Variables: `ANTHROPIC_API_KEY` must be there. Without it the door works and
   the home card says `Reader: not connected`.
2. After the deploy: 📦 Inventory → 🎨 Designs → 📥 Photos from Drive → send the link of the folder
   "Catalogue photos for the bot" → the home card shows 7 pictures.
3. ▶ Start → 77032: check design, container, the two shades → ✅ Send for approval → the second admin's phone
   gets the picture and the card → ✅ Approve → 📦 Supply Request → 77032 shows the picture.
4. 9121 page 1 and page 2: fix a name with ✏️ Fix some shades, send both, have them approved in either order →
   the design shows two pages.
5. Open the door again: the sent pictures are not offered.

## 11. Review, 11-Dec-2026

An independent review of the build (edda34b7) and a second reviewer per finding; R7 was refuted. One line each.

- **DRV-W1** — a raise that threw: the queue is read by request id first; row there → treated as raised (audit,
  admins told, the sent card); row absent → the picture row set inactive, "nothing was sent"; the read itself
  failing → nothing deactivated, the card says the request may have been raised and to look in 🛂 Approvals, the
  picture stays counted as sent.
- **DRV-W2** — a DesignAssets write that threw: the cache is dropped and any row under the request id is set
  inactive, so a row that landed does not hide the picture for ever.
- **DRV-W3** — the notice's result is read: when nobody was messaged (or it threw) the sent card says `No admin
  could be messaged: it is waiting in 🛂 Approvals.`
- **DRV-W4 · D5 · D6** — the typed-step rules of §4.3: the folder step takes only a link; fix / whole / design
  close 10 minutes after their prompt and never take one of the bot's script lines; no typed step waits while a
  picture is fetched.
- **DRV-W5** — the two page-order warnings of §4.2.
- **DRV-W6 · D4** — D1: `ADMIN_IDS` only; the private chat only.
- **D1 (two admins)** — ✅ Send's re-check, archive, row and raise run under one lock per Drive file, on a fresh
  read: the second admin is told the picture was already sent and nothing is written twice.
- **D1 (doc)** — the summary-line suffix is in §4.5. The `dpi:` line of the callback registry in CLAUDE.md is not
  written (that file is outside this change).
- **D2** — the card remembers which design its photo is stamped with; ✅ Send is drawn and accepted only when that
  is the current design; a redraw Telegram refuses says so and offers 🔄 Try again.
- **D3 · B1** — ❌ Close or 📥 on a card that is not the session's live card retires that card only.
- **D7 · B4 · R3** — one picture's failure is worded as the picture (`This picture is no longer in the folder, or
  the bot cannot open it.`); a 403 on the media download is a quota or rate limit (`other`); a stream object is
  never printed as a message.
- **D8 · R4** — the flow prepares the Drive original (EXIF rotation, transparency onto white, a high-quality JPEG
  with no metadata) before normalising: a portrait phone picture keeps the normal size, a transparent PNG is not
  black; `imageOverlay` is unchanged.
- **D9** — §5: ` - 2` is a page mark; a name that fits two designs sets none; the typed design decides the page.
- **R1** — one token per run on the session; after every slow step (records, download, reader, archive, the
  folder check, the design read) a person who left the run gets nothing sent and nothing saved.
- **R2** — the Claude call: 60 s, one retry; every Drive call: 60 s for Google's answer to start (the body of a
  download was NOT bounded until last check P1); ❌ Stop and ❌ Close are answered and end the run while a picture
  is being fetched. The OpenAI call was unchanged (bounded from this door since last check P11).
- **R5** — the first balanced JSON object with a `shades` array is taken; the stop reason is logged when nothing
  parses.
- **R6** — a folder link with punctuation after it or words around it is read; a typed bare id is at least 20
  characters.
- **R7** — refuted; nothing done.
- **B2** — after ✏️ Fix the source line keeps saying where the list came from; `Typed by you` only after 📝 Type
  the whole list, or when there was no list.
- **B3** — a list the card cannot hold ends `(see 📝 Type the whole list)`.
- **T1–T6** — tests added: the already-sent re-check at Send and at the fetch, the REPLACES / NEW PAGE suffix and
  its absence, the strict reads, the earlier-photo source, the copy the OpenAI reader is given, typed cancel, the
  admin check on a typed line, the folder listing before saving, the 0.5 boundary, Send refused on a card that is
  not sendable (`test/characterization/drivePhotosCorners.test.js` and the unit files).

### Last check, 11-Dec-2026

An independent last check of e202ff46. One line each.

- **P1** — a download body that stops is ended: no bytes for 60 s, or not finished after 180 s, destroys the
  stream (kind `other`, "Google stopped sending the picture"); the lengths are options of `download`.
- **P2** — the `Fetching picture n of m` line carries one ❌ Stop; the late picture is dropped, the Stopped card
  counts what was sent, the line goes at once.
- **P3** — a card drawn during a run (the could-not-be-fetched card, a redraw, a prompt) checks the run is still
  current after each await; when it is gone the card is retired and nothing is saved.
- **P4** — a typed line goes to the rest of the bot only when it cannot answer the step: whole — one entry with a
  command first word, or a slash; fix — no `3:Navy` / `3=Navy` / `-3` entry, and a command first word or a slash;
  design — a command first word or a slash. `Check Blue, Navy` is a shade list.
- **P5** — a ✅ Send that passed its checks is finished whatever the admin does next; an admin who left gets one
  plain message (file name, R-XXXX), no session is touched and no next picture is fetched.
- **P6** — ❌ Stop or ❌ Close during a ✅ Send is answered at once (`It stops after this picture is sent.`); the
  Send finishes and the run ends with the Stopped card. A Send that fails keeps its card and drops the Stop.
- **P7** — the reader's JSON scan stops after 50 candidate starts. (The first cut also stopped at the first
  unclosed start; that defeated a stray brace in the prose before the answer, review R5, and was taken out.)
- **P8** — the per-file lock is replaced by an in-flight register: a second Send of a file another admin is
  sending right now is answered at once and writes nothing; afterwards the already-sent re-read answers.
- **P9** — §4.5 step 4 states the three branches built; R2 above no longer overstates the Drive timeouts.
- **P10** — the folder listing's timeout is asserted; `next()` storing step `card` before the fetching line is
  sent has its own test (the save stays: the step reaches the store through the stored object, and the save also
  refreshes the janitor's list of messages).
- **P11** — `detectShadesFromPhoto(buffer, mime, { timeoutMs })`: only with it is the OpenAI call bounded (that
  timeout, one retry); the Drive door passes 60 s; the existing upload door passes nothing and its call is
  unchanged.

### Narrow check of that pass, 11-Dec-2026

An independent reader checked the eleven points above (all hold) and raised two more, both closed with a test:

- the early stop in the JSON scan (P7 above);
- ❌ Stop on the fetching line could be tapped before the fetch was marked on the stored session, and then waited
  for the whole fetch: the fetch is now marked before its line is drawn (▶ Start, 🔄 Try again, the next picture),
  a Stop that arrives before the line's id is known is this run's, and the Stopped card is a message of its own
  so the line can be taken down without it.

