# TAG-1 · Tag a customer's shop on the map

**Status: SIGNED OFF by the owner on 01-Jan-2027 ("Go with your recommendation, build and deploy":
the layout of sections 3 to 6, and choice A of section 8), and DEPLOYED on 02-Jan-2027, both steps
together. Step 1 is section 16, with the owner's live check in section 17; how both were checked is
section 18.4.** Sections 1 to 15 are the proposal as he read it; what was decided
while building, and the words that differ from the drawings, are in section 16. Step 2 (the places on
👤 Customer Details and their map, 🗂 Tagged shops, 🗑 Remove a place, 🔔 Remind admins) is section 18.

The names in the examples are made up.

## 1. The owner's words

30-Dec-2026, first message: "I'm going to tag the customer shop directly into the Telegram bot and
then select whether it is a new customer or an existing customer from the list. Similar to the way
attendance is being marked by the employees, I will mark the location of the customer, like
geotagging, and immediately select the customer from the list or add the customer later. Let me know
my proposed understanding before implementation."

30-Dec-2026, second message: "Instead of keeping all the information in a Google Sheet, better keep
it in a database for improved query. Whatever other data is relevant and needs to be analysed will be
put in the sheet. Do your own analysis and understand which place is suitable. Let me know your
refined understanding on this machine.

Yes, there must be an approval before it stores directly into the sheet or the database by an
employee, before which it will be waiting in the queue to get approved by any of the admins. All the
employees in all the departments can tag it since this is a new feature. Anyone who is interested in
it shall be given this flexibility to do it once. If it is relevant, the admin will accept it under
the right category of product. Geotagging can be done for one customer having different places also.

Make a foundation in such a way that it can be made in that way. Let me know in case of any further
doubt. Finalise before implementation."

Then: "Can you expedite the process?"

31-Dec-2026, third message, on version 4 (which kept the waiting request on the ApprovalQueue tab
and asked six questions): "For daily database backup, I will release and switch them up on Railway as
soon as you are done.

For the queue in the sheet, you can use it there, but I would suggest using it on a database which
has proper functionality and rules already existing for you (instead of making and writing the code
for the approval). The sheet must only contain the snapshot of the current situation if I want to go
through and understand the present situation or to debug the error related to data. I hope you
understand.

As long as you are adhering to this principle, it is good to go. From the employee point of view
before sending, make a good arrangement for him to cache the data before he finally submits them all.
You may understand the technicalities and make best use of it, with all features properly looked at
suitable for this place.

Everything else looks good. Draft me the final proposal of layout: how it looks on the first screen,
then the second, then the third, not making it lengthier than three taps for submitting before
implementation. I will give the final sign-off then. Thank you."

## 2. What the third message settles

| His words | What follows |
|---|---|
| "I would suggest using it on a database which has proper functionality and rules already existing … (instead of making and writing the code for the approval)" | Read as: the queue of shop tags lives in the DATABASE, where a statement decides once and for all, and not on the ApprovalQueue tab. **A second reading is at least as likely** ("use the approval functions and rules the bot already has", which is the approval gate of rule 21, whose queue is on a sheet today). The two cannot both be had today, so the choice is put to him: section 8 |
| "The sheet must only contain the snapshot of the current situation … to understand the present situation or to debug" | One tab, `ShopTags`: a copy of the present state of every sent tag, written from the database. The bot never reads it |
| "make a good arrangement for him to cache the data before he finally submits them all" | Every answer is saved in the database the moment it is given, as the person's own saved tag. Nothing is lost by a pause, a dead phone or a restart of the bot. Read also as: several shops can be saved in a row and sent with one tap (`✅ Send all`). That second half is the agent's reading |
| "not making it lengthier than three taps for submitting" | Three taps on the bot's own buttons, from the tile's first screen: share, the customer, send. The honest count is in section 3 |
| "For daily database backup, I will … switch them up on Railway as soon as you are done" | His step, after the build. The agent does not touch Railway's backup settings |
| "Everything else looks good" | What he read in version 4 stands: `🆕 New customer` and `⏳ Add customer later` each ask one short line and the tag is sent with no customer · the admin opens the tag, sees the map and ticks the category · an admin's own tag is saved by that admin, the others told · several categories by ticks · everyone on the Users sheet may tag, marketers and salesmen without a customer list · the map for admins and the customer's region's staff · 🆕 Add Prospect offered from a tag · no position on any sheet |

**What changes from version 4, said plainly to him**

1. A sent tag waits in the database, not on the ApprovalQueue tab (his suggestion; the choice of
   section 8).
2. A tag is stored in the database BEFORE approval, as a saved tag and then as a waiting tag. His
   second message said "there must be an approval before it stores directly into the sheet or the
   database by an employee"; with his cache and his queue in the database this now reads: approval
   decides when a tag becomes a PLACE. A saved or waiting tag is nobody's shop.
3. The tab is `ShopTags` (every sent tag with its status), not `CustomerPlaces` (approved places
   only): his "snapshot of the current situation".
4. The tile's sign is 🏪, because 📍 is Mark Attendance's and both tiles reach everyone.

## 3. The three screens (the person who tags)

The tile is 🏪 Tag a Shop, in 👥 CRM, for every employee with no set-up, in their own private chat.

**Screen 1.** The tile opens a card and, under it, the line that carries the button attendance
uses:

```
🏪 Tag a shop
Stand at the shop, then tap 📡 Share my position.
[🏠 Menu]

👇 This button sends where you are standing.
[📡 Share my position]
```

When the person has tags that are saved and not sent, the card also reads `🗂 2 saved, not sent`
with `[🗂 My saved tags (2)]` and `[✅ Send all (2)]`.

Tap 1: `📡 Share my position`. As in attendance, Telegram asks its own OK before it sends.

**Screen 2.** The person's own map bubble appears, both messages of screen 1 come down, and the
bot answers with one line and a card:

```
📍 Position saved · 10:41. Not sent yet.

👤 Whose shop is this?
Tap the customer, or type part of the name.
page 1 of 4
[Bello Fabrics]      [Danjuma Stores]
[Garba & Sons]       [Halima Textiles 📍1]
[Next ▶]
[🆕 New customer]  [⏳ Add customer later]
[🏠 Menu]
```

Eight customers a page: the customers the person may see (rule 19: their own region; an admin:
everyone). Those with no place yet come first, then those already tagged, marked `📍` with their
number of places; A to Z inside each group. A typed part of a name narrows the list. The order is an
order only: nothing is chosen for the person (rule 2). `🏠 Menu` loses nothing: the tag is saved.

Tap 2: the customer.

**Screen 3.** The same message becomes the check card:

```
🏪 Check and send · T-0042
👤 Bello Fabrics
🕙 31-Dec-2026 10:41
What does it sell? Optional.
[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]
[☐ Senator]  [☐ TR]
[✅ Send for approval]
[➕ Save this, tag another]
[✏️ Name this place]  [⬅ Change customer]
[🗑 Delete]
```

Tap 3: `✅ Send for approval`.

```
📨 Sent for approval · T-0042
👤 Bello Fabrics · 🕙 31-Dec-2026 10:41
One admin approves it. You will be told.
```

The receipt carries no button (it is the person's record and stays in the chat); one line under it
offers `[🏪 Tag another shop]` `[🏠 Menu]`.

**The honest count.** Three taps on the bot's buttons from the tile's first screen, when the
customer is among the first eight: Share, the customer, Send. On top of that: Telegram's own OK
after Share, every time, as in attendance; one `Next ▶` a page, or a few typed letters, for a
customer further down; and the taps that open the tile: one when the tile is on the person's first
menu screen (it is the person's only CRM tile, or it sits on their personal row, which it reaches
once they tag on five different days), two inside 👥 CRM or behind More Options, three when both.

**On the check card**

- The ticks of "What does it sell?" are optional and are the tagger's hint for the admin. All open
  unticked.
- `✏️ Name this place` asks one typed line (`Kwari shop`): it tells one customer's places apart. A
  place with no name reads by its number and day (`T-0042 · 31-Dec-2026`); no place number is ever
  counted (a merge or a removal would renumber).
- When an approved place or a waiting tag of the SAME customer lies within Settings
  `SHOP_TAG_NEAR_M` (50), the card says so before sending: `⚠️ 12 m from a place of Bello Fabrics
  already tagged (Musa, 12-Dec-2026)`. It flags; it never refuses.
- A position the phone itself reports as rough (worse than Settings `SHOP_TAG_ROUGH_M`, 100 m) is
  saved all the same; the card says so and offers `📡 Share again`, which brings the Share button
  back (two taps). The new position REPLACES the tag's position: it never makes a second tag.
- `🗑 Delete` asks once.

**The other two ways through screen 2** (as in version 4)

- `🆕 New customer` asks one typed line, what is written on the shop's signboard, and goes to screen
  3 (`👤 New customer: "Blue gate, Kwari"`). Three taps and one typed line. The tag is SENT with no
  customer. Under the receipt a message of its own offers `🆕 Add Prospect`, the existing door (rule
  12b).
- `⏳ Add customer later` asks the same one line and goes to screen 3 (`👤 Customer to add later:
  "Blue gate, Kwari"`). The tag is SENT with no customer.
- In both cases the tagger (from `📨 My sent tags`) or an admin names the customer on the waiting
  tag, by a tap on the list; approval needs it.
- A marketer or salesman, and an employee with no store on their Users row, has no customer list:
  screen 2 asks for the shop's name instead of showing chips.

**Not taken as a position, with one sentence why:** a forwarded position, a live position, a named
place picked from the map search, a position that is not fresh, a position sent in a group.

## 4. What "saved" means (his "cache")

- The position is written to the database the moment it arrives, as that person's saved tag, and
  each answer after it (the customer, the ticks, the place's name) as it is tapped or typed.
- The step that waits for the position is remembered in the database too: a restart of the bot
  between opening the tile and sharing loses nothing.
- The person can stop at any step. The tag waits under `🗂 My saved tags` and opens where it
  stopped. Every button of a tag's card carries the tag's number and works after a restart.
- `➕ Save this, tag another` keeps the tag saved, NOT sent, and returns to screen 1; the card and
  the receipt then read `🗂 2 saved, not sent` with `✅ Send all (2)`. Send all sends every saved tag
  that names a customer or carries a shop's name (`📨 Sent 2 for approval. 1 stays saved: it has no
  customer yet.`).
- A second tap on Send, or a Send whose answer was lost on a poor network, sends nothing twice.
- While a person has unsent tags they get one line each working morning (`🗂 2 shop tags are saved
  and not sent. T-0042 is deleted in 3 days.` with `🗂 My saved tags` and `✅ Send all`; when several go
  on the same morning `T-0042 and 4 more are deleted tomorrow.`). A saved tag that is still not sent
  after Settings `SHOP_TAG_DRAFT_DAYS` (14; 0 = never) is deleted, and the person is told. Nothing is
  deleted in silence.
- A saved tag is nobody's shop and no admin sees it (the admins' tile shows only how many each
  person has saved). Only an approved tag is a place.
- When tagging is not possible the tile says `🏪 Tagging is not available right now. Try again in a
  few minutes.` and takes nothing. (Staff are never told about sheets or databases: direction of
  15-Dec-2026.)

## 5. The admin

Every admin of Railway `ADMIN_IDS` except the tagger is sent the tag:

```
🏪 Shop tag to approve · T-0042
From: Abdul · 31-Dec-2026 10:41
👤 Bello Fabrics · Kwari shop
🏷 Abdul ticked: Cashmere, TR
⚠️ 12 m from another place of Bello Fabrics (Musa, 12-Dec-2026)
[📍 Open to approve]
```

`📍 Open to approve` reads the tag afresh, sends the map (a Telegram map message that cannot be
forwarded) and the card:

```
🏪 T-0042 · Bello Fabrics · Kwari shop
Abdul · 31-Dec-2026 10:41 · within 18 m
🏷 Abdul ticked: Cashmere, TR
Which category?
[☐ Cashmere] [☐ Chinos] [☐ Gaberdine]
[☐ Senator]  [☐ TR]
[👤 Change customer]  [❌ Reject]
[⬅ Waiting tags]
```

- Every chip opens unticked; the tagger's ticks are printed as a hint, never applied (his words:
  "the admin will accept it under the right category of product"). Once one is ticked the card
  gains `✅ Approve under Cashmere, TR`. Three taps for the admin too: open, tick, approve.
- A tag with no customer reads `👤 New customer: "Blue gate, Kwari"` and offers `👤 Name the
  customer` (every customer, by id, with a typed search) in place of Approve. A customer who does
  not exist yet is added first through the existing door.
- `❌ Reject` asks one reason chip: `Not relevant` · `Wrong customer` · `Already tagged` · `Wrong
  position`.
- The first admin's decision is the decision. Every other admin's card loses its button and reads
  `✅ Approved by Musa` or `❌ Rejected by Musa`. The tagger is told: `✅ Approved by Musa · T-0042 ·
  Bello Fabrics · Cashmere, TR`, or `❌ Rejected by Musa · T-0042 · Not relevant`.
- A tag that has waited as long as rule 27's limit (Settings `APPROVAL_OLD_DAYS`, 14) says its age
  and asks `✅ Approve anyway` first.
- Where waiting tags are found: the message above; the tile's `⏳ Waiting tags (n)`; a row of its
  own in 🛂 Approvals, `🏪 Shop tags (n)`, drawn also when no request waits; and one line to the
  admins each working morning while any tag waits.
- When one Send delivers three tags or more, each admin gets ONE message (`🏪 Abdul sent 5 shop
  tags` · `[Open]`), not five cards.
- The tagger may remind the admins from `📨 My sent tags` (`🔔 Remind admins`, once a day a tag).

**An admin's own tag** (an id of Railway `ADMIN_IDS`): screen 3 reads `Which category?`, needs at
least one tick, and its button reads `✅ Save`: one tap more than an employee. The place is saved at
once; every other admin is told in one line. An admin has no `Send all`: each own tag is saved from
its own card. An admin's own tag with no customer stays under `🗂 My saved tags` until the admin
names the customer. An admin on the Users sheet only is treated as an employee here.

## 6. After approval

- 👤 Customer Details: one line per place, `📍 Kwari shop · Cashmere, TR · tagged 31-Dec-2026 by
  Abdul`, and `🗺 Places on map`, for admins and the staff of the customer's region.
- The tile, for admins: `⏳ Waiting tags (n)`, `🗂 Tagged shops` (by customer, by category, by
  person), `🗑 Remove a place` (asks once; the row is kept; the other admins are told).
- The tile, for the tagger: `🗂 My saved tags` and `📨 My sent tags` (waiting, approved, rejected).
- The bot's own cards never print coordinates, and none go on a customer's paper or to a linked
  customer or linked marketer. The map message is the only way the bot shows a position.

## 7. Where things are kept

| What | Where |
|---|---|
| Saved tags, waiting tags, approved places, rejected tags | The database: table `shop_tags` |
| The trail: who did what, when (saved, sent, named, approved, rejected, removed). Never a position | The database: table `shop_tag_events` |
| The present state of every sent tag, for reading and for finding a data error | The sheet tab `ShopTags`: written from the database. The bot never reads it |
| The customer | The `Customers` tab, unchanged. A tag points to the customer by id |

The schema and the statements as the review wrote and ran them are kept beside this file:
`specs/TAG-1_SQL_MODEL.sql` (a model for the build, not a migration; its head lists what the build
adds).

Migration `009_shop_tags` (006 is kept for WA-1; the BRC-1 proposal, on hold, also names 009: the
one built second takes 010; an id is never renamed once applied). Both tables: one bigserial key, no
foreign key, no generated column and no insert trigger (what the offsite backup and its restore
need: run on a real PostgreSQL 16 with the real dump and restore scripts).

`shop_tags`: `id` (shown as `T-0042`); `status` (`open` = the tile was opened and no position has
arrived yet → `saved` → `waiting` → `approved` or `rejected`; `approved` → `removed`); `lat`,
`lng`, `accuracy_m`, `tg_message_id`; `tagged_by` (a number), `tagged_at`; `customer_id`,
`customer_name` (a snapshot for display), `shop_name` (the typed line of a tag with no customer),
`place_name` (optional); `hint` (the tagger's ticks, as names), `category_options` (the list as it
was first offered on that tag), `categories` (as approved); `sent_at`; `named_by`, `named_at`;
`decided_by`, `decided_at`, `reject_reason`; `own_admin`; `rev` (counted up at every change, so a
card that is out of date decides nothing); `admin_cards` (each admin's message, so the buttons can be
taken off everywhere); `admins_told_at`, `tagger_told_at` (so a card or a notice that could not be
sent is sent later); `removed_by`, `removed_at`, `remove_reason`. A view `shop_places` shows the
approved rows only, and every reader of places reads that view.

**Held by the database itself** (each run on a real PostgreSQL 16 in the review):

- One position message is one tag (`tagged_by` + `tg_message_id` unique): a message Telegram
  delivers twice makes one tag.
- A status moves only along the line above (a trigger), and each move is one statement that names
  the status it leaves: of two admins who tap at the same moment one decides, the other is told who
  did. A sent tag's answers are frozen, but for naming its customer.
- An approved place has a customer, an approver, a time and at least one category from the list
  that was offered; its approver is not its tagger unless it is an admin's own save; a tag with a
  position keeps it in range; a rejected tag has no position and keeps who, when and why; only a
  saved tag can be deleted, so the 14-day sweep cannot remove a place.
- A move and its trail row are one statement.

**Checked by code, because the database cannot know it:** who is an admin (Railway `ADMIN_IDS`);
that the customer exists and is active on the Customers tab (read strictly at approval: a read that
fails approves nothing; a merged, rejected or inactive customer approves nothing and offers `👤
Change customer`); that the card the admin tapped is the tag as it stands (`rev`).

**The tab `ShopTags`** (registered in `schemaMapper`): tag, status, customer id, customer, shop
name, place name, categories, the tagger's ticks, tagged by, tagged at, sent at, decided by, decided
at, reason, near (`12 m · T-0031`), written at. One row per SENT tag: waiting and approved ones
always, rejected and removed ones for Settings `SHOP_TAG_DECIDED_DAYS` (30). Saved tags are not on
it. **No position**: latitude and longitude stay in the database and the map button shows them. It
is written from the database by ONE all-or-nothing write from cell A1 (the header, every row, blank
rows below), after a change (held back a minute), once after start-up and once a day. A database
that answers with no tags never overwrites a tab that holds rows: the admins are told instead.
Anything typed into the tab by hand is overwritten.

When tagging cannot reach the database the tile says so and takes nothing: there is no sheet
fallback.

## 8. The one choice that is his: where a sent tag waits

His sentence can be read two ways (section 2), and the first reading departs from his own rule 21
(10-Nov-2026: "a strong foundation on which all other approvals also sit. Otherwise every gate and
channel will have its own method / path"). The screens of sections 3 to 6 are the same either way.

| | A · in the database (as drawn; recommended) | B · on the general Approvals queue |
|---|---|---|
| The waiting tag | A row of `shop_tags`. Nothing of it on a sheet but the snapshot | Also a request on the ApprovalQueue tab (no position), raised through the approval gate; saved tags and the record stay in the database |
| His words | "I would suggest using it on a database"; "The sheet must only contain the snapshot" | "For the queue in the sheet, you can use it there" |
| Rule 21 | An exception: the first approval that does not go through the gate. Fenced: no other request type may follow without his word, and shop tags join the general queue when that queue itself moves to the database (the last step of the storage split) | Kept |
| Approval code | Written new for tags, and small: one statement decides | The general handler is reused; glue is written between two stores (a tag approved in the database while its request could not be marked on the sheet, and the like) |
| 🛂 Approvals | A row of its own, `🏪 Shop tags (n)` | A group like any other |
| 📨 My Requests, 📋 Status | Not there: the tagger has `📨 My sent tags` | There |
| Reminders | One line each working morning; the tagger's `🔔 Remind admins` once a day | The hourly re-send of every waiting card (30 waiting tags would be 30 cards an hour, unless tags are taken out of it as transfers are) |
| ✅❌ Decided, the morning digest, Business at a glance, the web page's count, 🧹 Stale, ⧉ Possible duplicates | Not counted there; the admins' `🗂 Tagged shops` and the tab instead | Counted |
| When Google Sheets is slow or refuses writes | Tags are still sent and decided (only the customer is read from a sheet) | Sending and deciding wait, as for every request |
| New request type | None | One (`tag_shop`, one admin) |

Recommended: A. It is what he suggested, it keeps his new principle without an exception, and a tag
is then one row in one place, decided by one statement. Its price is the exception to rule 21, which
only he can grant.

## 9. Sign-off needed (for A)

- `src/controllers/telegramController.js`: about 26 added and 3 changed lines in 9 places: the
  position entry (the tag flow is asked whenever no attendance step is waiting, also when there is
  no session), the tile's `act:` case, the `tgs:` route, the typed-step hand-off, the same hand-off
  for a marketer's or salesman's typed line, the tile offered to everyone (two places in the menu
  builder), the line and the button on Customer Details.
- `src/db/migrations.js`: migration `009_shop_tags`: two new tables (`shop_tags`,
  `shop_tag_events`), one view, one trigger.
- `src/services/schemaMapper.js`: one new tab, `ShopTags` (the snapshot).
- `server.js`: one startup line (one tick: cards and notices that are owed, the snapshot's daily
  write, the 14-day sweep, the morning lines).
- `docs/BUSINESS_RULES.md`: a new rule 30 (below), with the exception to rule 21.

Not touched: `src/events/approvalEvents.js`, `src/risk/evaluate.js`,
`src/services/inventoryService.js`, any existing sheet column. No new action code.

Not ask-first: new `src/flows/shopTagFlow.js`, `src/services/shopTags.js` (the pure rules),
`shopTagCards.js`, `shopTagSheet.js` (the snapshot), `shopTagTick.js`,
`src/repositories/shopTagsRepository.js` (the ONLY file that names the two tables; with an in-memory
twin for tests); `approvalsInboxFlow.js` (the row, in both branches of its home screen);
`customerEntity.mergeInto` (a merged customer's tags and places take the surviving id);
`customersRepository.js` (a strict read); `sheetsClient.js` (growing a tab);
`activityRegistry.js`; `settingsRepository.js` and its blank-cells test (`SHOP_TAG_ENABLED` 1,
`SHOP_TAG_NEAR_M` 50, `SHOP_TAG_ROUGH_M` 100, `SHOP_TAG_DRAFT_DAYS` 14, `SHOP_TAG_DECIDED_DAYS` 30,
`SHOP_TAG_REMINDER_HOUR` 9); `usageTracker.js`; the test bot (it has no map message today);
`scripts/shop-tags-sql-check.js` (the statements run on a real PostgreSQL).

For B instead: a new request type `tag_shop` (one admin; `risk/evaluate.js` not changed, as for
Catalogue Entry), one branch in `inventoryService.executeApprovedAction` and one in its reject path,
and no exception to rule 21; the rest as above.

## 10. Rule 30 (to be written into BUSINESS_RULES in the same change; worded for A)

A shop tag is a customer's place on the map. Every employee may tag. A tag is saved for its tagger
until it is sent; a sent tag waits for ONE admin of Railway `ADMIN_IDS`, never its tagger, who
opens it, sees the map, and approves it under at least one product category of the admin's own
choosing, or rejects it with a reason; an admin's own tag is saved by that admin and the other
admins are told. Nothing is a place before approval. One customer may have several places; a tag
near another is flagged, never refused. A place points to its customer by id.

The queue and the record live in the database, and the database's own rules guard them (owner,
31-Dec-2026). Exceptions, each his ruling of 30 and 31-Dec-2026: to rules 10 and 12 (where a record
lives: a place and its position are in the database only); to rules 11 and 21 (a shop tag is
approved by one admin, but it is not a request on the ApprovalQueue tab and is not raised through
the approval gate; no other request type may follow it without his word, and shop tags join the
general queue when that queue moves to the database); and to rule 10's "nothing derived is kept on a
sheet" (the `ShopTags` tab is a snapshot of the present state, written from the database and never
read by the bot: "The sheet must only contain the snapshot of the current situation"). The tab
carries no position.

The bot's cards never print coordinates and none go on a customer's paper or to a linked customer or
linked marketer; the map is opened by admins and by the staff of the customer's region. A marketer's
or salesman's typed line for a tag joins the typed words rule 12b lets them send.

## 11. What a build must respect

From the reviews of versions 2 to 5 (30 and 31-Dec-2026):

1. **A position lives only in its `shop_tags` row and in the map message Telegram shows.**
   `shopTagsRepository` is the only file that names the two tables (a smoke check fails on any
   other). It checks latitude and longitude as finite numbers in range before the statement, sends
   them as bound parameters, catches every database error and throws a NEW error with the error
   code and the constraint's name only: PostgreSQL prints the whole refused row in an error's
   detail, and the live handlers log the error object. No position in a session, a log line, a
   usage event, an audit line, a trail row, an insights report or a sheet. One test sends a refused
   write through the real logger and sink and finds the digits in neither.
2. Every write runs under the SERVER's time limit (`SET LOCAL statement_timeout` and
   `lock_timeout` inside a transaction): error 57014 means not saved. After any other timeout or a
   lost connection the bot never says "not saved": it reads the row and says what is true. (A
   client-side limit gave "not saved" for an approval that then landed: run in the review.) Every
   statement names the status it leaves, so a repeat is harmless, and the messages after a decision
   are sent from the row's state.
3. A refusal comes from the statement's WHERE (no row moved); a CHECK or the trigger is the
   backstop. Every answer ends `… AND tagged_by = $2 AND status = 'saved'`; naming a waiting tag's
   customer ends `… AND status = 'waiting' AND customer_id IS NOT DISTINCT FROM $old`; the approval
   writes the categories the button showed and ends `… AND status = 'waiting' AND rev = $rev AND
   tagged_by <> $admin`.
4. "Admin" means `config.access.adminIds`, never `auth.isAdmin`, for the direct save and for every
   Approve and Reject. Telegram ids are stored as numbers (as text, `' 777'` approved the tag of
   `'777'`).
5. Approve first reads the customer's row strictly (a new strict read of the Customers tab): a
   failed read approves nothing and says try again; a missing, merged, rejected or inactive
   customer approves nothing and offers `👤 Change customer`.
6. The customer list is built from the person's own area (`transferAudience.areaOf` with
   `customerScope.inStore`), never from `customersFor`; and BEFORE it the flow tests
   `fieldRoles.isFieldRole`: a marketer or salesman gets the shop-name step, never a customer chip,
   also when their Users row carries a store (pinned by a test).
7. The position entry of the controller asks the tag flow whenever no attendance step is waiting,
   also with no session and while another flow's session is live. A fresh private position from a
   person with an `open` or a saved-and-open tag is taken; one that fits nothing is answered in one
   line (and the Share button taken down) only for a person who opened the tag tile that day: a
   late attendance share stays as it is today. That entry is not wrapped by the navigation guard:
   the flow draws its own `🏠 Menu` on every draw of screen 2 and refuses a group chat itself.
8. A venue arrives with a location too: refused by its own field. A position with `live_period` or
   `forward_origin` is refused.
9. The Share button needs a reply keyboard, and a message carries either that or inline buttons:
   screen 1 is a card and a line; the acknowledgement takes the keyboard down; the card of screen 2
   is drawn at the bottom, under the person's own map bubble; `📡 Share again` and `Tag another`
   send a new keyboard line. Both messages of screen 1 are deleted when the position arrives.
10. A tag's card is not the session's card: its message id is kept on the tag row, every button
    carries the tag's number and works with no session, the session is cleared on purpose at Send,
    and any tap on a card arms its typed step again (the janitor would otherwise delete a paused
    card or rewrite it to "nothing was saved"). A typed line is taken only in a step the person
    opened, and never when it starts with one of the bot's script verbs.
11. The category list is stored on the tag the first time its chips are drawn, and ticks are stored
    as names; the chips index that stored list, never the live one.
12. A near place is flagged, not refused; the distance is worked out again at each draw; the
    builder catches its own errors.
13. The `🆕 Add Prospect` button is sent on a message of its own. A new customer is joined to its
    tag by a person's tap on the list, by id; never by name.
14. Admins' cards are recorded by one statement (`admin_cards = admin_cards || $2`), never by
    read-then-write. One tick (at start-up and every five minutes) sends what is owed: a waiting
    tag whose admins were not told, a decided tag whose tagger was not told.
15. Places are read only through the view `shop_places`; the repository offers no all-tags reader
    to the flows.
16. The tab is written by ONE `sheetsClient.atomicWrite` from cell A1 (the header constant
    `schemaMapper` registers, every row, blank rows down to the last grid row), never by
    `updateRange` and never cleared first; not awaited by a tap; the tab is grown first when
    needed. No code reads it.
17. The row in 🛂 Approvals is added in BOTH branches of the inbox's home screen (with no request
    waiting it says so and still shows the tags), its count is bounded at two seconds, and a count
    that fails draws the row without a number.
18. One contract test states the outcome of every statement and runs against both stores: the
    in-memory twin in `npm test`, a real PostgreSQL through `scripts/shop-tags-sql-check.js`
    (PostgreSQL 16 starts on the build machine without root in a second). Before release that
    script passes: the migration through `migrate()` twice, every statement, the two-session races,
    the real dump and restore. The tile answers a missing table with "not ready, try again".
19. A restore of the two tables is run with `SHOP_TAG_ENABLED = 0` into EMPTY tables.
20. Names are printed through `approvalCards.lookupUser` in the approver form (rule 27). Rule 27's
    age question uses `oldRequestGate.limitDays` and `ageDaysOf` with the flow's own two buttons.
21. Step 1 carries everything a tag needs to be sent and decided by anyone who is offered the tile:
    the field-role typed hand-off, the waiting-tags list, the tagger's lists, the tick.

## 12. Limits to tell him

- The bot cannot prove the person stood at the shop: Telegram gives it no mark for a pin moved by
  hand, and a fake-position app looks the same. It records who tagged and when.
- The share button works on a phone, not on Telegram Desktop, and Telegram asks its own OK before
  it sends the position.
- A new shop needs its customer added (through the existing door, with an admin's approval) before
  an admin can approve the tag.
- An employee with no store on their Users row, and a marketer or salesman, sees no customer list
  and types the shop's name. Regions exist only once the Locations sheet is seeded (his open step).
- The database holds the queue and the record, and it had no scheduled backup when read on
  22-Dec-2026: his step, as he wrote. When the bot's own offsite backup is switched on, its data
  file holds the positions.
- A person who receives the map message can open the pin in a maps app.
- A note typed into the `ShopTags` tab does not stay; the tab should be protected.
- Nothing has run but the database statements of the review.

## 13. Telegram facts, read on Telegram's Bot API page on 30-Dec-2026

- A position carries latitude and longitude "as defined by the sender", an accuracy radius (0 to
  1,500 m, optional), and fields for a live position. No field says the pin was placed by hand.
- The share button (`request_location`) is "available in private chats only", and only a reply
  keyboard can carry it: an inline button cannot ask for a position.
- A forwarded message carries `forward_origin`. A named place (venue) arrives with a location too.
- A map message sent by the bot accepts `protect_content` (read from a summary of the page: to be
  read again at the build).
- The page does not say how live-position updates reach a bot.

## 14. Release in two steps

Step 1, one to two days: the tile for everyone (marketers and salesmen included), the three
screens, saved tags and Send all, the admins' message and the opened tag with the map, the
categories, Approve and Reject, an admin's own save, the waiting-tags list and the row in
🛂 Approvals, the tagger's lists, the two tables, the `ShopTags` tab, the tick, a merged customer's
tags. Step 2, about a day after it: the line and the map on Customer Details, `🗂 Tagged shops` and
Remove a place, the morning lines, `🔔 Remind admins`.

## 15. How it was reviewed

- Before version 1: four readers of the live code, two independent designs.
- Round 1, on version 2: three reviewers, 34 findings, 7 major.
- Round 2, on version 3: two skeptics and the Telegram facts, 27 findings, 6 major.
- Round 3, on version 5 as first drafted (31-Dec-2026): three readers (his words; can the bot draw
  it; the database), 30 findings, 6 filed as major: the second reading of his sentence and the
  missing question (section 8); the tap count told too kindly (section 3); "Add customer later"
  turned into a private draft that could lose a visit (put back as in version 4); a position shared
  after a restart dropped in silence (the wait is now remembered in the database); a salesman with
  a store shown a customer list; a position printed into a log through a database error's detail.
  The database reader wrote the tables and the ten statements and ran them, the races between two
  sessions, the time limits, the migration and the real dump and restore on a local PostgreSQL 16.
  This text is corrected for all 30. The corrections were not read by another reviewer.

## 16. The build, step 1 (01-Jan-2027)

**Sign-off.** The owner, on version 5 and its question: "Go with your recommendation, build and
deploy". Read as: choice A of section 8 (a sent tag waits in the database), the five points of
section 9, step 1 and then step 2. He switches on Railway's daily database backup himself.

### 16.1 Where things are

| File | What |
|---|---|
| `src/db/migrations.js` (`009_shop_tags`) | the two tables, the view, the guards |
| `src/repositories/shopTagsRepository.js` | the only file that names them; its in-memory twin for tests |
| `src/services/shopTags.js` | who is an admin, which customers a person is shown, is a customer live, the switch, who is told what, once |
| `src/services/shopTagCards.js` | every word and every button |
| `src/services/shopTagSheet.js` | the `ShopTags` tab, written whole (`sheetsClient.replaceTab`: one request) |
| `src/services/shopTagTick.js` | every five minutes: what is owed, the 14-day sweep, the morning lines, the tab |
| `src/flows/shopTagFlow.js` | the screens, the taps, the typed steps, the position |
| The controller | the tile in both menu builders, `case 'tag_shop'`, the route `tgs:`, two typed hand-offs, the position entry, and the lines that take the Share button down when another tile is tapped or the menu is typed (41 lines added and 4 changed, in ten places) |
| `attendanceFlow.js`, `attendanceAdminFlow.js` | marking attendance (and setting its GPS site) ends a wait for a shop's position; a place tapped on an older attendance card marks also while another screen is open |

Callbacks, Settings keys and the tables are listed in CLAUDE.md. `approvalEvents.js`,
`risk/evaluate.js` and `inventoryService.js` are untouched and there is no new action code (smoke
S57.3).

### 16.2 What was decided while building (each follows from the layout; say if different)

1. **Where the tile sits.** 👥 CRM → 🏪 Tag a Shop for everybody of the office. A person who had no
   CRM tile has it on the main menu; for a person whose ONE CRM tile stood on the main menu, that
   tile is now inside 👥 CRM together with this one. A marketer or salesman has it as a tile of its
   own beside 🧵 My Collection and 🆕 Add Prospect.
2. **The wait for a position** is one row in the database: it lasts 12 hours after the tile was
   opened, and 30 minutes after 📡 Share again on a saved tag. Going on to another tile, 🏠 Menu or
   📍 Mark Attendance ends it. **Mark Attendance and this tile never take each other's position**:
   both have a button with the same words, and only the door the person opened last takes what is
   shared. A line typed for the menu (`hi`, `menu`, `/menu`, `/start`) counts as going on, and a
   second share right after attendance is left unanswered, as it always was.
3. **A position nobody waited for** is answered only for a person who used the tile in the last
   twelve hours, with both doors named: `That position was not used. Open 🏪 Tag a Shop or 📍 Mark
   Attendance first, then share.` Everybody else's stays unanswered, as today, and so does one
   shared in a group.
4. **Another screen of the bot is never thrown away by a list.** With a supply cart or a transfer
   open, the tag's lists work by tapping and do not ask to type; only a step that can only be typed
   (a name) and opening the tile end the other screen, as a tap on any section does.
5. **A name step takes a signboard that starts with a word of the bot's script** (`Stock & Sons`);
   the same line with a digit in it (`Stock 9006`), an AUDIT message and a line with no letter in it
   (a bale number, a rate) go to their own door, and so does a rate an admin types for a sale
   approval touched after the tag's card (this refines build point 10 of section 11). A marketer's
   or salesman's line is always the answer, because those roles have no typed script. A typed
   `cancel` goes one step back, and on `Whose shop is this?` it leaves the tag saved.
6. **`⬅ Waiting tags` on an opened tag** takes the map and the card down and sends the list as a new
   message, so a map never stays above a list.
7. **No map, no approval.** When Telegram does not show the map to that admin the card offers no
   category: a place is never approved unseen. A tick, an approval and a rejection are each checked
   against the card they were read on; on an outdated card nothing is done and the card is redrawn.
8. **The name typed at the shop stays on every card** (`Typed at the shop: "Blue gate"`) once a
   customer was picked, so that a wrong pick is seen. Once an admin has named the customer the
   tagger does not change it.
9. **A name sent as new that is on the customer list** is said so, with a button to name it; 🆕 Add
   Prospect is offered only for the others, and not while Settings `CUSTOMER_CREATION_ENABLED` is 0.
10. **`➕ Save this, tag another` of an admin whose tag is finished** saves the place, as `✅ Save`
    does; an admin's unfinished tags are called "not finished", never "not sent".
11. **The morning lines are in step 1** (section 14 had them in step 2): the 14-day deletion needs its
    warning from the first day. Nothing is deleted unwarned: a tag goes only when the last morning line
    (of the five days before) called it deleted tomorrow. Else the morning only warns (`… is deleted
    tomorrow`) and the tag goes the day after: after a weekend (no line goes out on Sunday), after
    days on which the feature was off or the bot was down, and when Settings says fewer days than
    the last line did. Settings `SHOP_TAG_DRAFT_DAYS`: 0 = never
    deleted, otherwise three days at least. The line says how many tags go on the same morning.
12. **A message that cannot be delivered** is tried again by the five-minute job: an admin who was
    not reached while another was, for an hour (the card of a waiting tag, and the one line about an
    own saved tag); a decision's notice, for three days; a deleted tag's notice, for an hour. Each
    call of that job to Telegram is given up after half a minute, so that one phone that never
    answers keeps nobody else from their line.
13. **An admin's list of customers** has every live customer; an employee's the customers of the own
    stores and of the other stores of their city (rule 19); one with no store on the Users row, and a
    marketer or salesman, type the shop's name instead.
14. **Who may tag**: every active Users row, an id of Railway `EMPLOYEE_IDS` that has no row, and the
    admins. A row that says inactive is refused.
15. **Categories longer than 24 characters are not offered**, and at most 24 of them (a button row
    must stay readable and within Telegram's limits).
16. **The switch is strict**: until the Settings sheet was read once after a start, tagging is "not
    available right now", never "on" by guess.
17. **The `ShopTags` tab is made again** when it is not in the workbook (it could not be made at a
    start, or somebody deleted it): it is a copy, and the next write brings it back whole.
18. **A merge of two customers** moves their tags and places to the surviving customer; it waits two
    seconds at most for that, and the five-minute job repeats a move that did not land. An
    admin's open card of such a tag stays valid: an approval saves the place under the surviving
    customer.
19. **One card of a saved tag stands at a time.** Opened again from 🗂 My saved tags, its earlier card
    is taken down (or says `T-0042 is open on a newer card.` with no button, when it is too old to be
    deleted): an older card would send the tag under the customer it still names. A message is taken
    down by its number only while it still is that card: it can have become a receipt, or the menu
    (`_drawn` in `shopTagFlow`, memory).
20. **A card that arrives late** (the customer list of a cold start takes seconds) never takes the
    place of a screen the person opened meanwhile: it is then for tapping only. Of two quick taps the
    later one wins: 📍 Mark Attendance tapped while the tile (or 📡 Share again) is on its way leaves
    attendance alone on the screen. A customer list of more than one page that is for tapping only
    offers `🔎 Search by name`, for the tagger and for an admin alike: it closes the other open
    screen (🛂 Approvals, a supply request), and a typed part of the name then finds the customer.
21. **When the tab cannot be written** the same cause is logged once an hour, and after about an hour
    of refusals by Google (a protected tab) the admins are told once a day. A request Google never
    answers is given up after ten minutes.

Limits that stay: a customer's name on a tag is the name at the time it was picked (a merge is
followed, a name corrected by hand on the Customers tab is not; the customer's number is right); a
bot that is killed in the very moment between a decision and its message to the tagger does not send
that message again (the decision stands under 📨 My sent tags), and the same goes for the line that
tells the other admins of an admin's own saved tag or of a removed place (both stand under 🗂 Tagged
shops and on the `ShopTags` tab); on a morning that only warns, a line
that Telegram refuses at that moment is not sent again that day, and its tag goes the day after (its
person is told of that).

**Words that differ from the drawings of sections 3 to 5** (the drawings stay as the owner signed
them):

- Screen 2 ends `[🗑 Delete] [🏠 Menu]`. A person with no customer list has `[✏️ Type the name]` above
  it; an employee whose store has no customer yet reads `No customer is listed for your store yet.`
- The receipt also carries the place's name. The line under it reads `Another shop?`, or `🗂 2 saved,
  not sent.`, and the older messages of a tag become one line (`📨 Sent · T-0042 · Bello Fabrics`).
- `✅ Send all` answers `📨 Sent 2 for approval: T-0041, T-0042.` / `One admin approves each. You will
  be told.`, then what still needs its customer named and what stays saved.
- A typed name that is on the customer list: `👤 "bello fabrics" is on the customer list already.`
  with the way to name it. A person with no customer list is offered 🆕 Add Prospect for any name
  that is not.
- An admin's own unfinished tags read `not finished`, never `not sent`.
- Three tags or more in one Send: `🏪 Abdul sent 5 shop tags for approval.` with `[⏳ Open the waiting
  tags]`. The tagger's `✅ Approved by …` line also carries the place's name.

### 16.3 Limits, as built

- An admin's opened map that is more than 48 hours old cannot be taken down by the bot (Telegram's
  own limit): it stays in that admin's private chat, and cannot be forwarded.
- The bot knows what the phone sent, not where the person stood (section 12).
- Tag numbers can skip: a number is taken when a person opens the tile, and a saved tag that is
  deleted takes its number with it.
- Two copies of the bot running in the same second (a deploy at 09:00) could send a morning line
  twice. A message of the five-minute job that Telegram answers only after half a minute counts as
  not sent: it can come twice, and the first of two cards of a waiting tag then keeps its button (a
  tap on it says who decided). Nothing can be decided twice.
- A restore of the offsite backup brings the positions back with the two tables; switch
  `SHOP_TAG_ENABLED` to 0 for the time of a restore. After it the number of a deleted newest tag can
  be given out a second time (the trail then shows both).
- PostgreSQL writes a row it refuses, position included, into its own server log (not the bot's log).
  The flow checks a position before the database sees it, so this needs a fault to happen at all.
- A photo sent when the shop's name is asked is answered by the older text about receipts; the step
  goes on waiting for the typed name.
- A notice for an admin who could not be reached, and the notice of a deleted tag, are tried again
  from memory: a restart in between loses them (the morning line still says that tags wait, and a
  deletion was announced the mornings before).
- The line `📍 Position saved · 10:41. Not sent yet.` stays above a tag that is sent more than two
  days after its position was shared: Telegram neither deletes nor edits it then.
- To take the feature away: `SHOP_TAG_ENABLED = 0`, not a rollback. The tables, the tab and the
  Settings rows do no harm to older code.

## 17. The owner's live check (step 1)

1. **An employee's phone.** 👥 CRM → 🏪 Tag a Shop → `📡 Share my position` → a customer → `✅ Send
   for approval`. The chat keeps `📨 Sent for approval · T-0001`.
2. **Your phone.** `🏪 Shop tag to approve · T-0001` → `📍 Open to approve`: the map, then the card.
   Tick a category → `✅ Approve under …`. The employee reads `✅ Approved by …`, and the other
   admin's card says who decided.
3. **Saving first.** The employee tags two shops with `➕ Save this, tag another`, then opens the
   tile: `🗂 2 saved, not sent` → `✅ Send all (2)`.
4. **A new shop.** `🆕 New customer` → type what the signboard says → send. `🆕 Add Prospect` is
   offered; on your phone the tag reads `👤 New customer: "…"` and asks for its customer first.
5. **Your own tag.** The same tile on your phone: tick a category → `✅ Save`. No approval; the
   other admins get one line.
6. **Attendance after a tag.** Right after using the tile an employee marks attendance as always: it
   must be recorded, and no tag may appear from it.
7. **The sheet.** A new tab `ShopTags` with one row for each sent tag, and no position on it.
8. **Railway.** Switch on the daily backups of the Postgres database (your step).

## 18. The build, step 2 (01-Jan-2027)

What the layout's section 6 promised, on top of step 1: no new table, no new sheet, no new
Settings key. The controller gained the lines on 👤 Customer Details (one line a place, the button,
and the card drawn without the places when long notes and places together pass one message).

| Part | File |
|---|---|
| The taps of an approved place and 🔔 Remind admins (`pl` · `pg` · `pf` · `pi` · `pm` · `pr` · `pd` · `pc` · `rn`) | `src/flows/shopPlacesFlow.js`, handed its taps by `shopTagFlow` (which owns the person's turn, the switch and the error handling) |
| Their words and buttons (pure) | `src/services/shopPlaceCards.js` |
| Who may see where a shop is; the lines on 👤 Customer Details; the customer's present name | `src/services/shopPlaces.js` |
| Tests | `test/characterization/shopPlaces.test.js`, `test/unit/services/shopPlaceCards.test.js`, and the new cases of `test/contracts/shopTagsContract.js` |

### 18.1 What it does

1. **👤 Customer Details**, for an admin and for the staff of the customer's region: one line a
   place (`📍 Kwari shop · Cashmere, TR · tagged 31-Dec-2026 by Abdul`, five at most, then
   `📍 …and 2 more`) and `🗺 Places on map`. One place opens its map at once; with several a list
   opens first, each row its map. The map cannot be forwarded and closes with ✖ Close.
2. **🗂 Tagged shops (n)** on the tile, admins only: the figures, then by customer, by category
   or by person (most places first, eight a page), the places of one, and one place: its
   categories, who tagged it, who approved it, `🗺 Show on map`, `🗑 Remove this place`.
3. **🗑 Remove this place** asks one reason (`Shop closed` · `Wrong position` · `Wrong customer` ·
   `Tagged twice`). The row stays in the database with its tagger and its approver; it is no
   place any more; every other admin is told who removed what and why; the `ShopTags` tab shows
   it as removed for 30 days, and names who removed it and when in its two last columns
   (`removed_by`, `removed_at`). There is no way back from it but tagging the shop again on the spot.
   🗑 stands in the last row of the place's card, where the next card has `⬅ Keep it`: a second tap
   of the same finger removes nothing.
4. **🔔 Remind admins** on the tagger's own waiting tag: not in the first hour after Send, then once
   in 20 hours. The admins get the tag's card again with `🔔 Abdul asks again · waiting 2h`. The day is
   used up only when an admin was reached; an admin who was missed is tried again by the next checks.

### 18.2 What a later change must respect

(a) who may see where a shop is, is `shopPlaces.maySee` and nothing else (the lines, the list and
the map all ask it, at every tap); a customer with no store on record is in nobody's region, so
admins only; (b) a removal is told from the ROW: removing clears `admins_told_at`, the notice is
claimed before it goes out (`shopTags.tellAdminsRemoved`) and given back when nobody was reached,
and the tick sends what is still owed (`owed().removed`) for three days; (c) a reminder uses the
day up only when an admin was reached (`releaseRemind`); (d) a customer is named as the Customers
sheet names it now (`shopPlaces.named`), the name stored on the tag stands when the row is gone;
(e) a category on a button is the hash of its name exactly as stored, a customer is the id, or a
hash when the id (typed by hand on the sheet) is too long for a button; (f) 🗑 Remove this place and
⬅ Keep it stand in the same spot, and no reason stands there; (g) an outcome that is not known is
never called "did not go through": the removal may still arrive, and the tick then tells the others.

### 18.3 The owner's live check (step 2)

1. 👥 CRM → 👤 Customer Details → a customer whose shop you approved: the `📍` line is there;
   `🗺 Places on map` opens the map; ✖ Close takes it down.
2. 👥 CRM → 🏪 Tag a Shop → `🗂 Tagged shops (n)` → 👤 By customer → a shop → `🗺 Show on map`.
3. On a test tag: `🗑 Remove this place` → a reason. The other admin reads who removed it and why;
   the shop is gone from Customer Details; its row in the `ShopTags` tab reads `removed`.
4. An employee with a tag that has waited over an hour: `📨 My sent tags` → the tag →
   `🔔 Remind admins`: every admin gets the card again; the button is gone until the next day.
5. An employee of another city opens that customer by an old button: no `📍` line and no map.

### 18.4 How both steps were checked

- **Step 1:** four readers of different sides (who may do what, the owner's words, the bot's other
  screens, the flow), each finding attacked by a second reader: 68 points, all confirmed, seven filed
  as major with three causes: an attendance position could become a shop tag; the admin's waiting list
  could throw away an open supply cart; an admin's screen could later be written over.
- **Step 2:** two readers, a second one each: 19 points, none major.
- **The corrections:** three fresh readers, a second one each: 32 points and what the second readers
  found besides. The major ones: a customer list that arrived late took the place of an attendance
  step; a place tapped on an older attendance card was not marked when attendance asks for neither a
  position nor a photo; a saved tag could be deleted without a line that had said so.
- **The last corrections:** two more readers, a second one each: 9 points, none major.
- Each point is closed with a test or is a limit in section 16.3. The very last changes (the later of
  two taps wins, `🔎 Search by name`, a Telegram call that never answers during a live Send) were
  checked by their tests, by faults planted in the code and by the readers' own scripts.
- **The release itself** (`deploy/tag-1`, `dec6b38b`) was tried by the last of the second readers:
  the suite, the smoke harness and the SQL check again; the first start on a workbook and a database
  as the live bot leaves them (one new tab, the migration once), also with the old and the new bot
  side by side; attendance on an older card in every combination; every Telegram call of step 2's
  screens cut, garbled or refused once (580 runs: no position outside its row and its map); random
  taps against the live bot; 64 random stories of five people. Nothing open was found there.
- **The deploy** (02-Jan-2027, 01:02 Lagos): Railway reports success; the bot's log shows
  `migrations: applied 009_shop_tags` and `creating sheet "ShopTags"`, then two rounds of the
  five-minute job without a warning, and no error in the bot's or the database's log. Read from the
  logs only: no tag had been made yet.
- Every statement and the whole contract ran on a real PostgreSQL 18.7, and so did three simulated
  weeks of the morning job. The server itself was run with a stand-in for Telegram and for Google,
  from the shared position to the approval: the position was in its row and in the map message only.
- **Nothing had run on a phone, on live Telegram, on the live sheet or on the live database.**
