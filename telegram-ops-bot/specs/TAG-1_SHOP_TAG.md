# TAG-1 · Tag a customer's shop on the map

**Status: PROPOSAL ONLY (30-Dec-2026). Nothing is built. The understanding and the layout were
sent to the owner the same day and wait for his word.**

## 1. The owner's words

30-Dec-2026: "I'm going to tag the customer shop directly into the Telegram bot and then select
whether it is a new customer or an existing customer from the list. Similar to the way attendance
is being marked by the employees, I will mark the location of the customer, like geotagging, and
immediately select the customer from the list or add the customer later. Let me know my proposed
understanding before implementation." He calls it a small feature attached to the existing
structure and wants it released quickly.

## 2. What exists today (read in the live code, `1ec49ba2`)

- A position reaches the bot only inside attendance: a REPLY-keyboard button
  `📡 Share my position` (`request_location`; an inline button cannot ask for a position), taken
  down by a new message with `remove_keyboard`. `server.js` hands every `msg.location` to
  `telegramController.handleLocationMessage`, which routes by session type and step and drops
  everything else without a word. Only latitude and longitude being numbers is checked: a
  forwarded position, a live position, a named place from the map search, a pin moved by hand and a
  position sent in a group are all accepted today. Telegram sends the bot no mark for a pin that
  was moved by hand.
- Attendance stores `lat,lng` as one text cell and shows a distance, never coordinates
  (owner ruling 03-Aug-2026).
- Customers has 15 columns (A to O); none holds a position. The live tab's first row is reported
  not to be the header (CLAUDE.md row of 20-Dec), and the start-up header repair leaves such a tab
  alone, so a new last column would get no header.
- A customer is picked from a list by id (never by name: rule 12b), paged eight a page
  (`utils/listPager`), with a typed search (Payment Received), and an employee sees only the
  customers of their own region (rule 19; `customerRegion`, `transferAudience`).
- A new customer is added through ONE door (rule 12b): ➕ Add Contact, with 🆕 Add Prospect as its
  short path (name, phone, business card, store), one admin's approval by default
  (`ADD_CUSTOMER_APPROVALS`).

## 3. The proposal

A new tile **📍 Tag a Shop** in 👥 CRM.

1. Tap the tile, then `📡 Share my position` at the shop (the attendance button; own chat, phone
   only). Refused, with one sentence: a forwarded position, a live position, a named place, a
   position older than five minutes, a group chat.
2. The position is SAVED at once as a waiting tag (who, when), before anything else is asked.
3. `👤 Whose shop is this?`: the customers the person may see, A to Z, eight a page, typed search by
   name or phone; `🆕 New customer`; `⏳ Add customer later`.
4. A customer tapped → one confirm card (`✅ Yes, this is ABBA's shop`) → `✅ Shop tagged`, with
   `🗺 Open map` and `↩️ Wrong customer`. No admin approval.
5. A customer who already has a position: the card says who tagged it, when and how far from here,
   and asks `✅ Replace with this one` / `⬅ Back`. The earlier one is kept in the history.
6. `🆕 New customer` opens the existing 🆕 Add Prospect door unchanged; the tag waits. After the
   admin's approval the person opens `⏳ Waiting tags` and picks the customer (two taps).
7. `⏳ Add customer later`: an optional typed note (the signboard), then the tag waits in
   `⏳ Waiting tags` (one's own; an admin sees everyone's). The count is on the tile's first screen.
8. 👤 Customer Details gains one line `📍 Shop tagged · 30-Dec-2026 · by Krishna` and a
   `🗺 Shop on map` button, for admins and the staff of the customer's region. Coordinates are
   never printed as text and never go on a customer's paper.

## 4. Decisions put to the owner (each with the recommendation)

| # | Decision | Recommendation |
|---|---|---|
| 1 | Where the position is kept | A new tab `CustomerShops` in the Google Sheet, one row a tag (a business record: rule 5b; he can see it; Google keeps its history). The alternative is a database table, which has no backup today and which he cannot open |
| 2 | Approval | None: saved at once (it moves no stock and no money; an admin at a desk cannot check a position). An exception to "writes need approval", recorded as a new rule 30 |
| 3 | Who may tag | Admins, and employees whose department lists the tile. Marketers and salesmen as a second step (their typed words are held back by a guard in the main controller) |
| 4 | Two positions for one customer | One position a customer; a new one replaces the old after a question; the old one stays in the history |
| 5 | A new customer's tag | Waits, and is attached by the person after the approval. Attaching it automatically at approval is a second step (it changes the door and the approval executor) |
| 6 | Who may open the map | Admins, and the staff of that customer's region |

## 5. What the build touches

- New: `src/flows/shopTagFlow.js` (session `shop_tag_flow`, callbacks `tgs:`),
  `src/services/shopTags.js` (pure rules), a repository, tests, this spec, rule 30.
- Ask-first: the main controller, about 20 added lines in five places (the location branch, the
  tile's `act:` case, the `tgs:` route, the typed-step hand-off, the line and button on Customer
  Details); one new sheet tab registered in `schemaMapper` (or one database table, migration 009).
- Not touched: `approvalEvents.js`, `risk/evaluate.js`, the Add Contact door, any existing column.

## 6. Limits to tell him

- The bot cannot prove the person stood at the shop: a pin moved by hand and a fake-GPS app look the
  same to it. It records who tagged and when.
- The share button works on a phone, not on Telegram Desktop.
- Regions exist only once the Locations sheet is seeded (his open step); until then an employee sees
  the customers of the stores on their own Users row and the customers not placed yet.
- A customer merged into another keeps the tag under the old id unless the build follows the merge
  (to be checked in the build).
- Read from the code and from two independent designs; the Telegram facts were not re-read on
  Telegram's page; nothing has run.
