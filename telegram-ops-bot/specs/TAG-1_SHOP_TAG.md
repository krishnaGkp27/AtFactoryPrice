# TAG-1 · Tag a customer's shop on the map

**Status: PROPOSAL ONLY. Nothing is built. Version 4 (30-Dec-2026): the final understanding after
the owner's second message, corrected by two rounds of independent review. It waits for his word.**

The names in the examples are made up.

## 1. The owner's words

30-Dec-2026, first message: "I'm going to tag the customer shop directly into the Telegram bot and
then select whether it is a new customer or an existing customer from the list. Similar to the way
attendance is being marked by the employees, I will mark the location of the customer, like
geotagging, and immediately select the customer from the list or add the customer later. Let me know
my proposed understanding before implementation."

30-Dec-2026, second message, on the first understanding (which proposed a sheet tab and no
approval):

"Instead of keeping all the information in a Google Sheet, better keep it in a database for improved
query. Whatever other data is relevant and needs to be analysed will be put in the sheet. Do your own
analysis and understand which place is suitable. Let me know your refined understanding on this
machine.

Yes, there must be an approval before it stores directly into the sheet or the database by an
employee, before which it will be waiting in the queue to get approved by any of the admins. All the
employees in all the departments can tag it since this is a new feature. Anyone who is interested in
it shall be given this flexibility to do it once. If it is relevant, the admin will accept it under
the right category of product. Geotagging can be done for one customer having different places also.

Make a foundation in such a way that it can be made in that way. Let me know in case of any further
doubt. Finalise before implementation."

Later the same day: "Can you expedite the process?"

## 2. What his second message decides, and what is a reading

| His sentence | What follows | Decided by him, or a reading |
|---|---|---|
| "Instead of keeping all the information in a Google Sheet, better keep it in a database for improved query." | A place and its position are kept in the database. No position is written to any sheet | Decided |
| "Whatever other data is relevant and needs to be analysed will be put in the sheet. Do your own analysis and understand which place is suitable." | The analysis is section 3: the facts he would analyse (customer, category, who, when) are also written to a sheet tab at approval, without the position | Delegated to the agent: decided in section 3, "say if different" |
| "there must be an approval before it stores directly into the sheet or the database by an employee, before which it will be waiting in the queue to get approved by any of the admins" | An employee's tag is a request in the bot's approval queue. ONE admin, any admin, approves it. Nothing is a place before that | Decided. Where the position waits meanwhile is section 3 |
| "All the employees in all the departments can tag it since this is a new feature. Anyone who is interested in it shall be given this flexibility to do it once." | Every employee gets the tile, with no Departments-sheet step | Decided for employees. READING: "do it once" sets no limit; marketers and salesmen are question 3 |
| "If it is relevant, the admin will accept it under the right category of product." | The admin judges the tag and picks the category at approval | Decided. READING: "category of product" is the stock's design category (Cashmere, Chinos, Gaberdine, Senator, TR, and any other the stock uses), not the customer's trade category (Wholesale, Retail …). One or several is question 2 |
| "Geotagging can be done for one customer having different places also." | One customer may have several places; nothing limits their number | Decided |
| "… or add the customer later" (first message) | A tag may be SENT with no customer; it waits with the admins until someone names the customer | READING (he wrote it before he asked for approval) |

## 3. Where each thing is kept (the analysis he asked for)

| Data | Kept in | Why |
|---|---|---|
| A waiting tag's position | The database, tied to its request (table `place_tags_waiting`). Deleted when the tag is rejected | His rule of 10-Sep-2026: while a request is in process "it can buffer itself in the SQL database". It is not a place, and no screen counts it as one |
| The request itself: who, when, the customer or the note, the tagger's hint. NO position | The `ApprovalQueue` tab, as for every request (no new column) | This tab is the bot's queue: his "waiting in the queue" |
| An approved place: position, customer id, category, note, who tagged it and when, who approved it and when | The database, table `customer_places` | His word of 30-Dec. It is queried by customer, by category, by person, by date and by distance from a point |
| The facts of an approved place that he would analyse: customer, note, category, tagged by, approved by, dates. NO position | A new tab `CustomerPlaces`, one row per approved place, written at approval | "Whatever … needs to be analysed will be put in the sheet", and his rule of 10-Sep that an approved request "resides in the Google Sheet". He cannot open the database himself; he can filter a tab |
| The customer | The `Customers` tab, unchanged. A place points to the customer by id | It is the customer master already |

The order:

- From the share to ✅ Send, the position lives in the person's open step only. Nothing is written
  anywhere. A restart or a long pause there means sharing again.
- At Send: the position is written to `place_tags_waiting` under a request id minted once, then the
  request is raised with that id. A retry repeats only what is missing.
- At approval: ONE database transaction inserts the place into `customer_places` and deletes the
  waiting row. Then the request is marked approved (the queue's last write). Then the summary line is
  written to the tab.
- At a rejection: the waiting row is deleted. A rejected tag leaves no position anywhere.
- A waiting row whose request no longer waits is swept after 30 days. The waiting table is kept out
  of the offsite backup (a working copy, as a container's waiting rows are).
- The database is the record. The tab is a copy for reading: a line that could not be written is
  added by the next approval or by the daily check (compared by place id); a removed place changes
  its line's status cell.

This is an exception to storage rule 10 (5b in CLAUDE.md) and to rule 12 (the Customers tab as the
only source of truth about a customer): on his word of 30-Dec-2026 the position of a customer's
place lives in the database only. Scope: this record.

## 4. The tables and the tab

Migration 009 (006 is kept for WA-1; the BRC-1 proposal, on hold, also names 009: whichever is built
second takes 010). Both tables: one bigserial key, no foreign key.

`customer_places`, the record:

- `id`; `request_id` text, unique (the approval writes once; an admin's direct save carries
  `direct:<minted>`).
- `customer_id` text (the Customers id; never a name), `customer_name` text (a snapshot for
  display).
- `lat`, `lng` double precision (six decimals), `accuracy_m` when Telegram gives it,
  `tg_message_id`.
- `note` text; `categories` text; `tagged_by`, `tagged_at`; `approved_by`, `approved_at`.
- `status`: `approved` or `removed`; `removed_by`, `removed_at`, `remove_reason`.
- `sheet_line` (whether the summary line is on the tab).

`place_tags_waiting`, the holding table: `id`; `request_id` text, unique; `lat`, `lng`,
`accuracy_m`, `tg_message_id`; `tagged_by`, `tagged_at`.

The tab `CustomerPlaces` (registered in `schemaMapper`): place id, customer id, customer, note,
categories, tagged by, tagged at, approved by, approved at, status, request.

No place number is stored. A customer's places are listed in the order they were approved, and a
notice names a place by its note and its day, never by a number (a customer merge would renumber).
When two customers are merged, the folded customer's places are re-pointed to the surviving id in
the same approval (`merge_customers` branch).

Repository with an in-memory twin for tests (model: `photoWorkRepository`); every call bounded
inside a transaction with a statement timeout (the pool sets none: a timeout there means not
written); ids and numbers normalised in one place. Outside tests the tile says so and takes nothing
when no database is configured.

## 5. The person who tags (tile 📍 Tag a Shop, callbacks `tgs:`, own private chat)

1. The tile → `📡 Share my position`, the button attendance uses (a phone only). Not taken, with one
   sentence why: a forwarded position, a live position, a named place from the map search, a
   position older than five minutes, a group chat. A position that arrives after the step has
   closed is answered in one line and the button is taken down, but only for a person whose tag
   step the flow remembers closing (a late attendance share stays as it is today).
2. `👤 Whose shop is this?`
   - the customers the person may see, by id, eight a page, with a typed search (rule 19: the
     customers of their own region). A person with no store on their Users row, and a marketer or
     salesman, has no list;
   - `🆕 New customer` and `⏳ Add customer later`: both ask ONE short line (the signboard or the
     owner's name) and the tag is sent with no customer. After `🆕 New customer`, a message of its
     own under the receipt carries `🆕 Add Prospect`: the existing door, unchanged (rule 12b). Who is
     offered it is question 5.
3. One check card, sent with one tap:

```
📍 Tag a shop · check
👤 Bello Fabrics
🕙 30-Dec-2026 10:41
⚠️ 12 m from another place of Bello Fabrics (Musa, 12-Dec-2026)
What does it sell? Optional.
[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]
[☐ Senator] [☐ TR]
[✅ Send for approval]
[✏️ Add a note]  [❌ Cancel]
```

   The ⚠️ line is drawn when an approved place or a waiting tag lies within Settings
   `SHOP_TAG_NEAR_M` (50) of this position: of the same customer, or, for a tag with no customer,
   of anyone. It never refuses (rule 21: the default is to flag; a door refuses only once he has
   ruled for it). What the shop sells is the tagger's hint for the admin, not the decision.
4. `✅ Send for approval` raises ONE `tag_shop` request through the approval gate. Receipt:
   `📨 Sent for approval · R-4F72` / `One admin approves it.` It shows in 📨 My Requests.
5. While a tag with no customer waits, the tagger opens it (the tile → `⏳ My waiting tags`) and taps
   `👤 Name the customer` (the same list, by id). The admins are told in one line.
6. The decision reaches the tagger on the house closing card: `✅ Approved · 1 of 1` with the
   approver's name and the time, then `📍 Bello Fabrics · Cashmere, TR`; or
   `❌ Rejected by Musa · Not relevant`.

## 6. The admin

Every admin of Railway `ADMIN_IDS` except the tagger gets the request. Every copy of it carries the
tag's own button: the first message, 🛂 Approvals, the hourly reminder, 🔔 Remind approvers, and the
tile's `⏳ Waiting tags (n)`:

```
🔔 Approval required · R-4F72
From: Abdul

📍 Shop tag
👤 Bello Fabrics
🕙 30-Dec-2026 10:41
Abdul says it sells: Cashmere, TR
⚠️ 12 m from another place of Bello Fabrics
[📍 Open to approve]  [❌ Reject]
```

A tag with no customer reads `👤 Customer not named yet · "Blue gate, Kwari"`. It waits with the
admins and is in the hourly reminder until someone names the customer or rejects it.

`📍 Open to approve` reads the request afresh and sends the map (a Telegram map message that cannot
be forwarded) and the tag's own card: the category chips, all unticked (rule 2), `👤 Name the
customer` or `👤 Change customer` (the admin's list is every customer), `✅ Approve under Cashmere,
TR`, and `❌ Reject` with reason chips (`Not relevant` · `Wrong customer` · `Already tagged` ·
`Wrong position`).

- Approve is drawn only when the tag names a customer who exists and at least one category is
  ticked.
- The Approve tap, in this order: checks that the admin is in `ADMIN_IDS` and the request still
  waits; asks rule 27's question for an old request; writes this admin's ticks on the request, with
  the customer id the card showed; hands the tap to the ordinary approval handler, so every guard of
  an approval runs; then reads the request again and takes the ticks off unless it reads approved.
  `approvalEvents.js` is not changed.
- The executor, in this order: a place already written for this request closes it and writes
  nothing; else it takes only the ticks of the admin who approves, and refuses when there are none,
  when the customer id with the ticks is not the request's customer now, when that customer is not
  active, or when a ticked name is not a category; else it writes the place. Every refusal leaves
  the request waiting, gives the card its buttons back and says why in one sentence. A request whose
  place is written cannot be rejected: ✅ Approve closes it.
- Naming or changing the customer is one write under the request's own lock, on a fresh read, and it
  takes every admin's ticks off.
- A new customer: the admin approves the customer first (their own request from the Add Prospect
  door; one admin or two, as Settings `ADD_CUSTOMER_APPROVALS` says), then names them on the tag and
  approves the tag. The bot does not join the two by itself in this release: an ordinary
  new-customer request does not record the id of the customer it creates, and a customer is never
  matched by name.

**An admin's own tag (question 1).** Recommended: an admin of Railway `ADMIN_IDS` ticks the category
on the check card and `✅ Save` stores the place at once; every other admin is told in one line; one
AuditLog line. An admin's tag with no customer raises no request: it waits under that admin's
`⏳ My waiting tags` and in the admins' `⏳ Waiting tags`, and the admin who names the customer and
ticks the category saves it. A person who is an admin on the Users sheet only is treated as an
employee here. If he says no, an admin's tag goes to one other admin like anyone's.

## 7. After approval

- 👤 Customer Details: one line per place, `📍 Kwari shop · Cashmere, TR · tagged 30-Dec-2026 by
  Abdul`, and `🗺 Places on map`.
- The tile, for admins: `🗂 Tagged shops` (by customer, by category, by person), `⏳ Waiting tags
  (n)`, `🗑 Remove a place` (asks once; the row is kept with who removed it and why; the other admins
  are told; question 1).
- The bot's own cards never print coordinates, and no coordinates go on a customer's paper or to a
  linked customer or linked marketer. The map message is the only way a position is shown.

## 8. His word needed (each with the recommendation)

| # | Question | Recommendation |
|---|---|---|
| 1 | An admin's own tag, and an admin removing a place | Done by that admin alone, the other admins told. His sentence speaks of an employee's tag. The other answer: one other admin approves each |
| 2 | One category for a place, or several | Several, by ticks; at least one to approve. He wrote "the right category" |
| 3 | "Anyone who is interested in it shall be given this flexibility to do it once" | Read as: everyone on the Users sheet may tag from the first day, with no limit. Marketers and salesmen are included, with no customer list (they are view-only): they send with a note and an admin names the customer. Version 1 had them as a second step. A linked customer or linked marketer never gets the tile (rule 16) |
| 4 | Who may open a customer's place on the map | As proposed before: admins, and the staff of that customer's region. Say if it should be narrower |
| 5 | `🆕 Add Prospect` from a tag | Offered to everyone who tags, as a shortcut into the one door; the customer still needs an admin's approval. The other answer: only those who hold that tile today, and an admin adds the customer from the note |
| 6 | Daily backups of the database | Switch them on in Railway before this goes live: none were scheduled when read on 22-Dec-2026; Railway may charge for the storage |

Decided by the agent, on his "Do your own analysis", to be told to him ("say if different"):

- The position never goes to a sheet. While a tag waits, its position waits in the database, tied to
  the request, and is deleted if the tag is rejected.
- The summary tab `CustomerPlaces`, without the position, written at approval.
- The tagger's optional "What does it sell?" ticks: a hint for the admin, no extra tap.
- A place near an existing one is flagged for the admin, never refused.
- A tag with no customer waits with the admins and is in the hourly reminder until it is named or
  rejected.

## 9. What a build touches

Ask-first:

- `src/controllers/telegramController.js`: about 26 added and 3 changed lines in 9 places: the
  location branch (and the one line that asks the flow about a late position), the tile's `act:`
  case, the `tgs:` route, the typed-step hand-off, the same hand-off for a marketer's or salesman's
  typed note, the tile offered to everyone (two places in the menu builder), the line and the button
  on Customer Details.
- `src/db/migrations.js`: migration 009, the two tables.
- `src/services/schemaMapper.js`: the new tab `CustomerPlaces`.
- A new request type `tag_shop`, one admin. `src/risk/evaluate.js` is NOT changed (as for Catalogue
  Entry: a request type outside the two-admin list needs one admin, and only `ADMIN_IDS` can
  approve).
- `docs/BUSINESS_RULES.md`: a new rule 30 (section 10 below).

Not ask-first: new `src/flows/shopTagFlow.js`, `src/services/shopTags.js` (the pure rules),
`src/repositories/customerPlacesRepository.js`; `inventoryService.js` (the executor branch, the
reject guard and the waiting row's removal at a rejection, the merge re-point); `approvalCards.js`
(the card, its own one-line summary, and `keyboardForRequest`); `approvalsInboxFlow.js` (the group,
and a tag opened in its own flow on a fresh read, as transfers are); `approvalRegistry.js` (the
entry); `oldRequestGate.js` (a kind of its own for the ticks, with its hand-back to the tag flow);
`offsiteBackup.js` (the waiting table added to the excluded list); `usageTracker.js`;
`activityRegistry.js`; `settingsRepository.js` (`SHOP_TAG_ENABLED` 1, `SHOP_TAG_NEAR_M` 50); the
test bot (it has no map message today).

Not touched: `src/events/approvalEvents.js`, `src/risk/evaluate.js`, `server.js`, any existing sheet
column.

## 10. Rule 30 (to be written into BUSINESS_RULES in the same change)

A shop tag is a customer's place on the map. An employee's tag is a request that ONE admin approves
under a product category; nothing is a place before that. The place and its position live in the
database (an exception to rules 10 and 12, his word of 30-Dec-2026); a waiting tag's position waits
there too and is deleted at a rejection; the approved place's other facts are copied to the
`CustomerPlaces` tab. One customer may have several places. A place points to its customer by id.
The bot's cards never print coordinates and none go on a customer's paper or to a linked customer or
linked marketer; the map is opened by (his answer to question 4). A marketer's or salesman's typed
note for a tag joins the typed words rule 12b lets them send. (His answers to questions 1, 2, 3
and 5, among them whether a near place is flagged or refused.)

## 11. What a build must respect (review findings, 30-Dec-2026)

Round 1 (three reviewers on version 2):

1. No row at the share. Version 2 kept a draft row from the moment of the share, seen by no admin
   and with no expiry: the "saved at once" he had just answered.
2. A tag is sent with no customer when the person has none to name. Held back as a private draft it
   emptied "add the customer later" and left a person with no store on their Users row unable to
   send anything.
3. The approving admin's choice is written after the checks and the old-request question, and read
   by the executor for the approving admin alone. Written on the row first, another admin's plain
   Approve could have approved under ticks that admin never saw.
4. Every copy of the request an admin meets carries the tag's own button
   (`approvalCards.keyboardForRequest` for the reminder and the nudge, the inbox, and
   `notifyAdminsApprovalRequest` with its `opts.keyboard`).
5. Every refusal of the executor returns the code `APPROVAL_NOT_RECORDED` with a whole sentence (the
   message is printed as written and the buttons come back), and the branch catches its own database
   errors; any other refusal reads "Approved but execution failed" and tells the tagger the request
   was approved.
6. The request stores the customer's name under a key that is NOT `customer` or `customerName`: the
   approval handler reads the ledger of a request that carries one of those and sends the approving
   admin the customer's outstanding balance (`approvalEvents.js` about line 2831). The registry
   entry therefore needs its own one-line summary.
7. The executor: the insert keyed by the request id, inside a transaction with a statement timeout;
   the queue's status write last; `afterApplyHint`; a `rejectable` guard.
8. A near place is flagged, not refused, and the distance is worked out again at each draw. The
   gate's twin rule does nothing for nearness (a twin is the equality of one payload): the near line
   is the flow's and the card builder's own text, and the builder catches its own database errors (a
   throw falls through to the generic card, which has no such line).
9. The customer list is built from the person's own area (`transferAudience.areaOf` with
   `customerScope.inStore`), never from `customersFor`, which needs a destination store.
10. "Admin" for the direct save means `config.access.adminIds`, never `auth.isAdmin` (which also
    answers yes for a Users-sheet admin).
11. A new customer's tag is joined to the customer by a person's tap on the list. A join by itself
    would need the Add Contact door and its approval to carry an id (the work TRF-25 did for
    transfers: 64 controller lines and three major review findings).
12. The location entry of the controller is the one entry not wrapped by the navigation guard: the
    flow draws its own Back and Menu buttons, refuses a group chat itself, and gives the wait step a
    long life.

Round 2 (two skeptics on version 3):

13. No position in a sheet. Version 3 carried the position in the request's cell on the
    ApprovalQueue tab, for good, also for a rejected tag: against "Instead of keeping all the
    information in a Google Sheet" and against "before it stores directly into the sheet".
14. The approval handler's return value does not say whether it approved (it returns nothing when it
    approved, when the executor refused, when it failed and when the request was already decided).
    After the hand-over the flow reads the request again.
15. An admin's ticks are stored with the customer id that admin's card showed, and the executor
    refuses when the request's customer is another one now. A change of customer takes every admin's
    ticks off.
16. The customer is named under the request's own lock (`mutex.runExclusive(requestId)`, the
    executor's), on a fresh read (model: `transferService.nameCustomer`). `updateActionJSON` alone
    locks the cell only, and a naming could land between the executor's read and its insert.
17. `updateActionJSON` merges top-level keys only and cannot delete one: one top-level key per admin
    (`ticks_<admin id>`), blanked to take it off.
18. The category chips never index the live list (it is re-read every minute and can change): the
    list is copied onto the request at Send and the chips index that copy. Names do not fit a
    button's 64 bytes; a position mask does.
19. The inbox draws an item card from the list as it was when the list was drawn: a tag is opened
    from there in its own flow on a fresh read, and Approve exists on the tag's own card alone.
20. The old-request question keeps a button tail only for the kinds it knows: the ticks need a kind
    of their own in `oldRequestGate.js` and a hand-back to the tag flow; if the tail is lost the
    executor's refusal is the net.
21. After a place was written and the status write failed, the tag's card shows what was written and
    ONE closing Approve with no chips.
22. The `🆕 Add Prospect` button is sent on a message of its own: tapped on the receipt, the door
    would draw itself into the receipt.
23. Two plain paths remain and end in the executor's refusal: "Approve anyway" with a lost tail, and
    `apz:done` (✅ Mark as done), which marks ANY waiting request approved without carrying it out
    (older than this design; the owner's open ruling of 19-Dec).

## 12. Limits to tell him

- The bot cannot prove the person stood at the shop: Telegram gives it no mark for a pin moved by
  hand, and a fake-position app looks the same. It records who tagged and when.
- The share button works on a phone, not on Telegram Desktop.
- From the share to ✅ Send nothing is saved: a restart or a long pause there means sharing again.
- A new shop takes the customer's approval, then the tag's, and one tap on the list to name the
  customer.
- An employee with no store on their Users row sees no customer list and sends with a note. Regions
  exist only once the Locations sheet is seeded (his open step).
- He cannot open the database himself: the `CustomerPlaces` tab and the bot's screens are his view
  of it. The database had no scheduled backup when read on 22-Dec-2026.
- A person who receives the map message can open the pin in a maps app.
- Read from the code and reviewed on paper; nothing has run.

## 13. Telegram facts, read on Telegram's Bot API page on 30-Dec-2026

- A position carries latitude and longitude "as defined by the sender", an accuracy radius (0 to
  1,500 m, optional), and fields for a live position. No field says the pin was placed by hand.
- The share button (`request_location`) is "available in private chats only", and only a reply
  keyboard can carry it: an inline button cannot ask for a position.
- A forwarded message carries `forward_origin`. A named place (venue) arrives with a location too,
  so a venue must be refused by its own field.
- A map message sent by the bot accepts `protect_content` (read from a summary of the page: to be
  read again at the build).
- The page does not say how live-position updates reach a bot. The build refuses any position that
  carries `live_period`.

## 14. Release in two steps (offered to the owner)

Step 1, about a day: the tile, the share, the customer or the note, the request, the admin's card
with the map and the categories, the record, the tagger told. Step 2, the day after: the
`CustomerPlaces` tab (with the lines of step 1's approvals), the line and the map on Customer
Details, the admins' lists and Remove a place, marketers and salesmen, the re-point at a customer
merge.

## 15. How it was reviewed

- Before version 1: four readers of the live code, two independent designs.
- Round 1, on version 2: three reviewers (the owner's words and the rules; the approval path;
  storage and the phone side): 34 findings, 7 major.
- Round 2, on version 3: two skeptics (the owner's words; whether the new parts can be built) and
  the Telegram facts read on Telegram's page: 27 findings, 6 major.
- Version 4 is corrected for all of them. It was not reviewed again. Nothing has run.
