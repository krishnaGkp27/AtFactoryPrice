# TAG-1 · Tag a customer's shop on the map

**Status: PROPOSAL ONLY. Nothing is built. Version 3 (30-Dec-2026): the refined understanding after
the owner's second message, corrected by an independent review. It waits for his word.**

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

## 2. What his second message decides

| His sentence | What it decides |
|---|---|
| "better keep it in a database for improved query" | The record of an approved place lives in Railway Postgres, not in a sheet tab |
| "there must be an approval before it stores … by an employee … waiting in the queue to get approved by any of the admins" | Nothing is a record before approval. An employee's tag is a request in the bot's approval queue; ONE admin, any admin, approves it |
| "All the employees in all the departments can tag it" | The tile is offered to every employee, with no Departments-sheet step |
| "If it is relevant, the admin will accept it under the right category of product" | The admin judges the tag and picks the product category at approval (the stock's categories: Cashmere, Chinos, Gaberdine, Senator, TR, and any other the stock uses) |
| "Geotagging can be done for one customer having different places also" | One customer may have several places; nothing limits their number |
| "add the customer later" (first message) | A tag may be SENT with no customer; the customer is named on it later |

## 3. Where each thing is kept (the analysis he asked for)

| Data | Home | Why |
|---|---|---|
| An approved place: position, customer id, category, note, who tagged it and when, who approved it and when | Postgres table `customer_places` (new) | It is queried: the places of a customer, by category, by person, by date, by distance from a point |
| A tag while it waits, and the decided request afterwards | The `ApprovalQueue` tab, as for every request (no new column). The position rides inside the request's own cell | His "waiting in the queue"; the queue is this tab today |
| The customer | The `Customers` tab, unchanged. A place points to the customer by id | It is the customer master already |
| A summary for analysis in the sheet | Not written now. On his word: one tab `CustomerPlaces`, one row per approved place (customer, place, category, tagged by, approved by, dates; no position) | A second copy can drift from the first; the reading screens are in the bot |

Nothing is written to the database before approval: no draft row. From the share to ✅ Send the
position lives in the person's open step only (a restart or a long pause there means sharing again).
From Send to the decision it lives on the request. At approval the executor inserts the place, once
per request.

This amends storage rule 10 (5b in CLAUDE.md), which keeps approved business records in the sheet:
on his word of 30-Dec-2026 the place record lives in the database. Scope: this record only.

## 4. The table

`customer_places`, migration 009 (006 is kept for WA-1; the BRC-1 proposal, on hold, also names 009:
whichever is built second takes 010).

- `id` bigserial, the only key; no foreign key (what the offsite backup needs).
- `request_id` text, unique: the approval writes once. An admin's direct save carries an id of its
  own (`direct:<minted>`).
- `customer_id` text (the Customers id; never a name), `customer_name` text (a snapshot for display).
- `lat`, `lng` double precision (six decimals), `accuracy_m` when Telegram gives it, `tg_message_id`.
- `note` text (the signboard or a word that tells this place from the customer's others).
- `categories` text (the product categories, as the admin picked them).
- `tagged_by`, `tagged_at`, `approved_by`, `approved_at`.
- `status`: `approved` or `removed`; `removed_by`, `removed_at`, `remove_reason`.

A customer's places are numbered when they are read, in the order they were approved (a removed one
keeps its number). No number is stored, so two approvals at the same moment cannot give one number
twice.

Repository with an in-memory twin for tests (model: `photoWorkRepository`); every call bounded
inside a transaction with a statement timeout (the pool sets none); ids and numbers normalised in one
place. Outside tests the tile says so and takes nothing when no database is configured. When two
customers are merged, the folded customer's places are re-pointed to the surviving id in the same
approval (`merge_customers` branch).

## 5. The person who tags (tile 📍 Tag a Shop, callbacks `tgs:`, own private chat)

1. The tile → `📡 Share my position`, the button attendance uses (a phone only). Not taken, with one
   sentence why: a forwarded position, a live position, a named place from the map search, a
   position older than five minutes, a group chat. A position sent after the step has closed gets
   one line and the button is taken down (today it gets silence, for attendance too).
2. `👤 Whose shop is this?`
   - the customers the person may see, by id, eight a page, with a typed search (rule 19: the
     customers of their own region). A person with no store on their Users row, and a marketer or
     salesman, has no list;
   - `🆕 New customer` and `⏳ Add customer later`: both ask ONE short line (the signboard or the
     owner's name) and the tag is sent with no customer. After `🆕 New customer` the receipt also
     carries `🆕 Add Prospect` for a person who holds that tile: the existing door, unchanged
     (rule 12b).
3. One check card, sent with one tap:

```
📍 Tag a shop · check
👤 Bello Fabrics
🕙 30-Dec-2026 10:41
⚠️ 12 m from Place 1 of Bello Fabrics (Musa, 12-Dec-2026)
What does it sell? Optional.
[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]
[☐ Senator] [☐ TR]
[✅ Send for approval]
[✏️ Add a note]  [❌ Cancel]
```

   The ⚠️ line is drawn only when the customer already has a place, or a waiting tag, near this one
   (Settings `SHOP_TAG_NEAR_M`, 50). It never refuses: his sentence allows several places, and the
   house rule is to flag (rule 21). What the shop sells is the tagger's hint for the admin, not the
   decision.
4. `✅ Send for approval` raises ONE `tag_shop` request through the approval gate (twin rule: flag).
   Receipt: `📨 Sent for approval · R-4F72` / `One admin approves it.` It shows in 📨 My Requests.
5. While a tag with no customer waits, the tagger opens it (the tile → `⏳ My waiting tags`) and taps
   `👤 Name the customer` (the same list, by id). The admins are told in one line.
6. On the decision the tagger is told: `✅ Approved · R-4F72` / `📍 Bello Fabrics · Place 2 ·
   Cashmere, TR`, or `❌ Rejected by Musa · Not relevant`.

## 6. The admin

Every admin of Railway `ADMIN_IDS` except the tagger gets the request, and meets the same button on
every copy of it (the first message, 🛂 Approvals, the hourly reminder, 🔔 Remind approvers, and the
tile's `⏳ Waiting tags (n)`):

```
🔔 Approval required · R-4F72
From: Abdul

📍 Shop tag
👤 Bello Fabrics
🕙 30-Dec-2026 10:41
Abdul says it sells: Cashmere, TR
⚠️ 12 m from Place 1 of Bello Fabrics
[📍 Open to approve]  [❌ Reject]
```

A tag with no customer reads `👤 Customer not named yet · "Blue gate, Kwari"`.

`📍 Open to approve` sends the map (a Telegram map message that cannot be forwarded) and the tag's
own card: the category chips, all unticked (rule 2), `👤 Name the customer` or `👤 Change customer`
(the admin's list is every customer), `✅ Approve under Cashmere, TR`, and `❌ Reject` with reason
chips (`Not relevant` · `Wrong customer` · `Already tagged` · `Wrong position`).

- Approve is drawn only when the tag names a customer who exists and at least one category is
  ticked.
- The ticks are held on the card until Approve. The tap then, in this order: checks that the admin
  is in `ADMIN_IDS` and the request still waits; asks rule 27's question for an old request; writes
  the ticks on the request UNDER THAT ADMIN'S ID; hands the tap to the ordinary approval handler, so
  every guard of an approval runs; and takes the ticks off again when the handler did not approve.
  The executor accepts only the ticks of the admin who approves. `approvalEvents.js` is not changed.
- The executor inserts the place once per request, then the request is marked approved. Every
  refusal (no category of this admin, no customer, the customer no longer active, the database not
  answering) leaves the request waiting, gives the card its buttons back and says why in one
  sentence. A request whose place is written cannot be rejected: ✅ Approve closes it.
- A new customer: the admin approves the customer first (their own request from the Add Prospect
  door), then names them on the tag and approves the tag. The bot does not join the two by itself in
  this release: an ordinary new-customer request does not record the id of the customer it creates,
  and a customer is never matched by name.

**An admin's own tag (his word needed):** recommended: an admin of Railway `ADMIN_IDS` ticks the
category on the check card and `✅ Save` stores the place at once; every other admin is told in one
line; one AuditLog line. His sentence speaks of an employee's tag. A person who is an admin on the
Users sheet only is treated as an employee here. If he says no, an admin's tag goes to one other
admin like anyone's.

## 7. After approval

- 👤 Customer Details: one line per place, `📍 Place 2 · Cashmere, TR · tagged 30-Dec-2026 by Abdul`,
  and `🗺 Places on map`.
- The tile, for admins: `🗂 Tagged shops` (by customer, by category), `⏳ Waiting tags (n)`,
  `🗑 Remove a place` (asks once; the row is kept with who removed it and why; the other admins are
  told).
- Coordinates are never printed as text, never go on a customer's paper, and never reach a linked
  customer or a linked marketer.

## 8. His word needed (each with the recommendation)

| # | Question | Recommendation |
|---|---|---|
| 1 | An admin's own tag | Saved by that admin at once, the other admins told (section 6) |
| 2 | One category for a place, or several | Several, by ticks; at least one to approve (he wrote "the right category") |
| 3 | "do it once" | Read as: everyone may use it from the first day, with no limit. A tag near an existing place is flagged for the admin, not refused. Say if a limit was meant (once per place, or once per person) |
| 4 | Who may open a customer's place on the map | Admins, and the staff of that customer's region. This is an exception to his attendance ruling of 03-Aug-2026 (distance only, no position chip), which was applied to admins too |
| 5 | Marketers and salesmen | They get the tile but no customer list (they are view-only): they send with a note or through 🆕 New customer, and an admin names the customer |
| 6 | A copy for analysis in the sheet | Not now (section 3) |
| 7 | Daily backups of the database | Switch them on in Railway before this goes live: none are scheduled today (read 22-Dec-2026), and the place record lives there |

## 9. What a build touches

Ask-first:

- `src/controllers/telegramController.js`: about 26 added and 3 changed lines in 9 places: the
  location branch (and the one line for a position that arrives after the step closed), the tile's
  `act:` case, the `tgs:` route, the typed-step hand-off, the same hand-off for a marketer's or
  salesman's typed note, the tile offered to everyone (two places in the menu builder), the line and
  the button on Customer Details.
- `src/db/migrations.js`: migration 009, the new table.
- A new request type `tag_shop`, one admin. `src/risk/evaluate.js` is NOT changed (as for Catalogue
  Entry: a request type outside the two-admin list needs one admin, and only `ADMIN_IDS` can
  approve).
- `docs/BUSINESS_RULES.md`: a new rule 30 (section 10 below).

Not ask-first: new `src/flows/shopTagFlow.js`, `src/services/shopTags.js` (the pure rules),
`src/repositories/customerPlacesRepository.js`; `inventoryService.js` (the executor branch, the
reject guard, the merge re-point); `approvalCards.js` (the card and `keyboardForRequest`);
`approvalsInboxFlow.js` (the group and the tag's own button in place of the plain Approve);
`approvalRegistry.js` (the entry; twin rule flag); `oldRequestGate.js` (the ticks carried through
"Approve anyway"); `usageTracker.js`; `activityRegistry.js`; `settingsRepository.js`
(`SHOP_TAG_ENABLED` 1, `SHOP_TAG_NEAR_M` 50); the test bot (it has no map message today).

Not touched: `src/events/approvalEvents.js`, any sheet column or tab, `server.js`.

## 10. Rule 30 (to be written into BUSINESS_RULES in the same change)

A shop tag is a customer's place on the map. An employee's tag is a request that ONE admin approves
under a product category; nothing is a record before that. The record lives in the database (an
exception to rule 10, his word of 30-Dec-2026). One customer may have several places. A place points
to its customer by id. A tag near an existing place is flagged, never refused. Coordinates are never
printed as text, never go on a customer's paper and never reach a linked customer or a linked
marketer; the map is opened by (his answer to question 4). (His answers to questions 1, 2 and 5.)

## 11. What a build must respect (review findings, 30-Dec-2026)

Three independent reviewers attacked version 2 of this design (the owner's words and the rules; the
approval path; storage and the phone side). Version 3 is corrected for every point below.

1. No row before approval. Version 2 kept a draft row in the database from the moment of the share;
   that is the "saved at once" he had just answered.
2. A tag is sent with no customer when the person has none to name. Version 2 held such a tag back
   as a private draft, which emptied "add the customer later" and left a person with no store on
   their Users row unable to send anything.
3. The approving admin's choice is written under that admin's id, after the checks and the
   old-request question, taken off when the tap did not approve, and read by the executor for the
   approving admin alone. Version 2 wrote it on the row first: another admin's plain Approve could
   then have approved under ticks that admin never saw.
4. Every copy of the request an admin meets carries the tag's own button
   (`approvalCards.keyboardForRequest`, the inbox card, `notifyAdminsApprovalRequest` with its
   `opts.keyboard`). In version 2 only one message per admin could approve.
5. Every refusal of the executor returns the code `APPROVAL_NOT_RECORDED` with a whole sentence (the
   message is printed as written and the buttons come back), and the branch catches its own database
   errors; any other refusal reads "Approved but execution failed" and tells the tagger the request
   was approved.
6. The request stores the customer's name under a key that is NOT `customer` or `customerName`: the
   approval handler reads the ledger of a request that carries one of those and sends the approving
   admin the customer's outstanding balance (`approvalEvents.js` about line 2831).
7. The executor: INSERT with the request id as the unique key, inside a transaction with a statement
   timeout (a timeout there means not written); the queue's status write last; a place already there
   for this request closes it without writing, with `afterApplyHint`; a `rejectable` guard.
8. A near place is flagged, not refused, and the distance is worked out again when the admin's card
   is drawn.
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

## 12. Limits to tell him

- The bot cannot prove the person stood at the shop: Telegram gives it no mark for a pin moved by
  hand, and a fake-position app looks the same. It records who tagged and when.
- The share button works on a phone, not on Telegram Desktop.
- The waiting request keeps the position inside its cell on the ApprovalQueue tab, also after the
  decision.
- A new shop takes two approvals (the customer, then the tag) and one tap to name the customer.
- An employee with no store on their Users row sees no customer list and sends with a note. Regions
  exist only once the Locations sheet is seeded (his open step).
- The database has no scheduled backup today.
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
with the map and the categories, the record, the tagger told. Step 2, the day after: the line and
the map on Customer Details, the admins' lists and Remove a place, marketers and salesmen, the
re-point at a customer merge.
