# WA-1 — customers and linked marketers on WhatsApp

**Status: SIGNED OFF by the owner on 29-Nov-2026 with the defaults of section
13. The items of D13 are approved one at a time, the protected files last.
The invoice is dropped for now. The build has started: section 20 is the log.
Nothing has run on live WhatsApp yet.**

Third version of the plan. It replaces the plan of 23-Nov-2026 and the first
rewrite of 29-Nov, which two independent reviewers (one against the code, one
against Meta's pages) corrected the same day. Section 18 lists what changed.

Owner, 19-Nov-2026: "I would like to migrate to WhatsApp to show them more
trust and credibility." 23-Nov-2026: "release the feature as we have in the
Telegram now." 29-Nov-2026: "I am not going for complete migration. … One
which remains in telegram bot: All the operational activities concerned with
employee and admin. Migration: All customer / marketer related activities to
take orders and invoice generation (later code integration especially for
whatsapp bot)."

The Meta set-up script is `docs/COWORK_WA1_META_SETUP.md`. The list of company
papers is `docs/WA-1_DOCUMENTS_NEEDED.pdf`. The owner's reading copy of this
plan is the Claude doc "WhatsApp Migration Plan".

## 1. The split (owner's ruling, 29-Nov-2026)

One menu tile of 93 moves, with the message that follows it.

| Moves to WhatsApp now | Stays on Telegram |
|---|---|
| A customer or linked marketer being recognised | Allocating designs and quantities to them |
| My Collection: designs, pictures, shades | Dispatch review, admin approval and supplier acceptance of every request, including those raised on WhatsApp |
| Taking the order: "Request this shade", "Take ALL" | Every sale, the approval wizard, the creation of the invoice |
| The answer to a request, in customer wording | Stock, transfers, returns, audits, payments, finance, tasks, attendance, staff administration, CRM, reports, backup |
| | Confirming which customer a WhatsApp number belongs to, and unlinking one |
| | A staff marketer's and a salesman's screens (section 2) |

**Later, with its own rulings:** the invoice on WhatsApp (section 12).

**Left exactly as it is:** the customer's web ledger behind a one-time code
(`channelGateway`, variables `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_ID`: never
give these the new number, see section 3), the invoice page and PDF that staff
send by hand, the supply ledger page (`/sl/`), the tracked share links
(`/d/`), which are the marketers' customer-facing tool today.

**Not in this plan, on either app:** the supply notice, My Supplies, the
infographic, reminders, broadcasts about new designs.

An order on WhatsApp does not become an invoice by itself. Staff supply the
goods and enter the sale on Telegram as today; the approved sale creates the
invoice.

Business Rules section 16 holds on both apps: a customer or marketer sees no
price, no stock figure, no store name and no staff name.

## 2. Which marketers

The code has two kinds, with different screens, data and rights.

| Kind | Where they live | Their screen today | In this plan |
|---|---|---|---|
| Linked marketer | The identity sheet, link type `marketer`, an id from the Marketers sheet | The same My Collection as a linked customer: pictures, shades, "Request this shade" | Moves to WhatsApp |
| Staff marketer | The Users sheet, role `marketer` | Categories and "Allocated to you: N bales". No picture, no shade, no order button. Allocations keyed on the staff Telegram id. | Stays on Telegram, with Add Prospect, Payments and My Requests |
| Salesman | The Users sheet, role `salesman` | A text catalogue of his store with prices | Stays on Telegram |

Moving a staff marketer would mean a Marketers-sheet row (a two-admin
approval), a link, allocations entered again, and a ruling that a view-only
role may now raise orders. That is separate work and is not estimated here
(decision D1).

## 3. The integration

Meta's WhatsApp Cloud API, connected directly to the bot. No provider in
between (Twilio adds USD 0.005 to every message each way, 360dialog EUR 49 a
month per number), and no unofficial library (ruled out in August: it risks a
ban).

**Twilio, asked by the owner on 29-Nov-2026 ("if Twilio will help me to reduce
the time or cost, then definitely I will go with it"): it reduces neither.**
Twilio's own pages, read that day:

- "You must complete business verification on Meta before you can move into
  production." The business still creates its own Meta business portfolio and
  WhatsApp account, through Twilio's sign-up, and Meta's verification with the
  company papers is still the business's own step. Twilio adds that Meta's
  processing "can take several weeks". Going direct, the pilot may start before
  verification (section 4).
- "Twilio's per-message fee for WhatsApp is $0.005, inbound or outbound", on
  top of Meta's own charges, plus USD 0.001 for a message that fails. A visit
  is about ten bot messages and seven to ten taps from the customer, so 300
  visits a month is about USD 25 to 30 to Twilio on top of the USD 13.40 to
  Meta (section 11).
- Its sandbox is "for testing and discovery purposes only" and reaches only
  people who have first joined it. Meta gives a free test number and test
  account for the same purpose, with no payment method needed.
- The build time is in the screens, the recognising of a person, the queue and
  the tests (section 4a). A provider would replace only the wire format of
  sending and receiving, a small part of the 19 days, and its own formats
  would take that place.

The one thing only a provider's sign-up gives: keeping one number in the
WhatsApp Business app and on the API at the same time (Meta calls it
coexistence, section 13 D3). The plan gives the bot its own new number, so it
does not apply. Whether Twilio offers it was not checked.

Not checked: whether Twilio or another partner offers Meta's partner-led
verification for a business like this one. Twilio's page says the business
verifies itself.

| Piece | State today |
|---|---|
| `src/integrations/messaging/metaWhatsApp.js` (August) | A 30-line sender of body-only templates, English only, on Graph API v20.0, which Meta retired on 24-Sep-2026. It has no caller and logs to a sheet. **Replaced, not reused.** Its switch is `MESSAGING_PROVIDER`, not `WHATSAPP_PROVIDER`. |
| A one-time code over WhatsApp for the customer's web ledger (`channelGateway`) | Sends the code as free text, which Meta delivers only within 24 hours of the person's last message. Left alone. When the login is wanted, the code goes through the new sender as an authentication template: later. |
| Receiving a message, free-form replies, buttons, lists, pictures | Not built. This is the main work. |
| Recognising a customer or marketer by phone | Not built |

The Graph API version is one setting, started on the newest version Meta
lists. `notify_wholesaler` and `broadcast_wholesalers` (action codes with no
executor) and the sheets `WhatsAppOutbound` and `WhatsAppTemplates` are not
used by this plan; retiring them is a later ruling.

## 4. Stages and time

Build time is working days of sessions like every feature so far.

| Stage | What | Build time | Waits on |
|---|---|---|---|
| 0 | Meta set-up, Part A of the script (test accounts) | 1 to 2 hours of the owner's | The owner's login and the company papers |
| 1 | The foundation (section 4a) | 9 to 10 days | Stage 0 and the sign-off of section 13 |
| 2 | The screens, the pictures, the answer (section 4b) | 5 to 6 days | Stage 1 |
| 3 | Pilot: one customer and one linked marketer on the real number | About a week of real use, 2 to 3 days of fixes | The new SIM and its PIN, Part B of the script, a card on Meta, the approved templates |
| 4 | Release to every linked customer and marketer, with a one-page guide for staff on linking | 1 day | The owner's go, and Meta's verification of the business and approval of its display name |
| Later | The invoice on WhatsApp (section 12) | 3.5 days, or 5.5 with a one-time code before the web copy opens | The owner's rulings on the invoice |

About 19 working days for stages 1 to 4. Six to eight weeks elapsed.

**Verification.** The pilot does not wait for it: an unverified business may
deliver to 250 different people in any 24 hours outside open windows and hold
two numbers, and replies inside an open window do not count. The release
does wait. Until the business is verified and the number's display name has
passed review, a chat shows the bare phone number and the name appears only
inside the profile, which defeats the purpose of the move. Verification
raises the cap on numbers to 20 at once and makes the business eligible for
2,000 people, which Meta then approves or denies on message quality. Meta
states "as little as 10 minutes and as long as 14 business days"; forum posts
this month report longer.

### 4a. Stage 1 in detail

| Part | Days |
|---|---|
| The address Meta calls: the handshake, the signature check on the raw bytes, bodies of up to 3 MB holding many events, each event stored before the answer goes back and handled once even when Meta sends it twice, delivery reports with their charged / free mark, Meta's account and template events passed to admins on Telegram as one line each | 1.5 |
| The sender: text, picture, file, three buttons, a list, a link button, the share-contact button, a template. One queue per person, kept in the database so it survives a restart. The next message goes when the one before is reported delivered or read, or after about 5 seconds. Meta's limit of one message in six seconds to a person is waited out (retry after 1, 4, 16, 64 and 256 seconds: Meta says to retry "until successful", and a full burst of 45 takes 270 seconds to pay back). A send that got no answer is never repeated blindly: its delivery report is looked for first, by the queue's own id carried on every message. Every label is cut to Meta's limits by one helper. | 2 |
| Recognising a person (section 7): the account rows, the match, the admins' card and list on Telegram, unlink, the guards that keep a WhatsApp account out of staff screens, allocations and the pin that follow the customer (section 8) | 3.5 |
| The opt-in question and its record, STOP and START, the stop action for admins, the pilot switch, the 24-hour window, the monthly cap, the hourly cap on unknown numbers | 1 |
| The database tables with in-memory twins for the tests (section 8) | 0.75 |
| A stand-in for Meta's API, which refuses anything over Meta's limits, so every test runs with no real credentials; the tests | 1 |

### 4b. Stage 2 in detail

| Part | Days |
|---|---|
| One shared service for "what this person may see and still order", used by Telegram and WhatsApp. The Telegram screen must not change by a byte. | 0.75 |
| The screens of section 5 with their states: paging, no picture, a design with no shade split, several catalogue pages, already requested, fully supplied, old buttons checked again | 2 |
| The picture bridge: a catalogue or shade picture is read from Drive (or fetched from Telegram where Drive has no copy), re-encoded to what Meta accepts (JPEG, under 5 MB, longest edge at most 4,096 pixels), uploaded to Meta and reused until a few days before the 30-day expiry | 1.5 |
| The answer (section 9): seven notices in `approvalEvents.js` pass what happened; a router gives a linked person one answer in customer wording. Today's wording is pinned by a test first. Staff cards name the customer and say the request came by WhatsApp. | 1.5 |

Offline tests cover the logic. Receiving messages and sending pictures can
only be proven on the live platform, so the pilot will bring fixes.

## 5. What the customer and the linked marketer see

Every step is a new message. WhatsApp cannot redraw a card in place.

**1. The first message, to anyone, once.** Nothing else is sent until the
person agrees.

```
AtFactoryPrice will send answers to your requests and documents
for your orders to this WhatsApp number.
Reply STOP at any time to end them.

[Agree]  [No thanks]
```

**2. After Agree, for a linked person.**

```
Hello Sample Textiles Ltd.

[My Collection]
```

For a person not yet linked: "Thank you. We are confirming your account and
will write to you here." Admins get the card of section 7.

**3. My Collection.** A list of ten rows: nine designs and "More designs".
The row title is the design code alone, cut at 24 characters. The figures go
on the second line.

```
Your collection · 14 designs

[Choose a design]
   202/201            28B supplied of 48B allocated
   9006               12B supplied of 20B allocated
   …
   More designs
```

**4. A design.** The catalogue picture (one message per catalogue page), then
a list of its shades: seven shades, "Take ALL", "More shades", "Back to
designs".

```
[picture]  202/201

202/201 · choose a shade
[Choose a shade]
   Shade 3            Navy Blue · 2B / 4B
   Shade 5            Black · 1B / 2B
   Take ALL
   Back to designs
```

**5. A shade.** The garment picture with three buttons. "Full picture"
answers with a link button that opens the stored picture at an unguessable
address on `ops.atfactoryprice.live`. A picture file is not a document type
Meta supports, so it is not sent as a file.

```
[picture]  202/201 · 3 - Navy Blue (2B / 4B)

[Request this shade]  [Full picture]  [Back]
```

**6. After the request.** The order is for what is left of the allocation, as
on Telegram today. Nothing is typed.

```
Request sent. We will confirm your supply here.

[My Collection]
```

**7. The answer.** One message per request, in customer wording: confirmed
when an admin approves, or "cannot be supplied" when anyone rejects at any
step, also after a confirmation. Nothing is sent at the Dispatch step or when
the supplier accepts.

```
Your request for 202/201 · 3 - Navy Blue is confirmed. We will supply it shortly.
```

**Other replies.**

| The person | The bot |
|---|---|
| Taps No thanks, or writes STOP, UNSUBSCRIBE or CANCEL | "Understood. We will not write to you here. Write START to come back." Nothing further is sent, paid or free. |
| Sends a voice note, a picture or a file | "I can read text and taps here. For anything else please call <the company's number>." At most once in ten minutes. |
| Taps a button on an old message | The request is checked again as if tapped now. |
| Asks for a shade already ordered | "You already have an open request for this." An order counts as open from the request until a sale of that design and shade to that customer is approved, the request is rejected, or `LINKED_ORDER_OPEN_DAYS` (14) pass. Today the check ends when the supplier accepts, so the same order can be raised twice; the fix applies to Telegram too. |

Not used: Meta's picture-card row (2 to 10 cards, each a picture and a
button). Meta's documentation files it with ordinary replies and its pricing
page lists it as a marketing template, which costs 7.7 times as much for
Nigeria. It may be tried in the pilot only by sending one and reading the
price category Meta reports for it.

## 6. What cannot be the same

Read on Meta's own pages on 29-Nov-2026 and re-read by independent checkers.

| On Telegram today | On WhatsApp |
|---|---|
| One card that redraws in place | Every step is a new message. Meta offers no call to edit or delete a sent message. |
| Up to 24 design chips on one card | A list of 10 rows in total |
| Shade chips directly under the picture | A list carries no picture. A picture carries at most 3 buttons. So: the picture, then the list. |
| Long chip labels | 24 characters a row with 72 on a second line, 20 a button. Meta refuses a message with a field over its limit. |
| Pop-up notes | Ordinary messages |
| The bot removes its old cards | Old messages stay. Old buttons are checked again when tapped. |
| Catalogue pages as one album | One picture per message |
| Messages as fast as the bot likes | To one person: one message every 6 seconds on average. A burst of up to 45 is allowed and then paid back by waiting. The order of two messages sent together is not guaranteed. |
| Free, unlimited messages | Per delivered message. See section 11. |
| The bot may write at any time | Free-form messages only within 24 hours of the person's last message. After that only a pre-approved template, and only to a person who opted in. Meta decides on a template within 24 hours. |
| A person is a Telegram id | Meta's business-scoped id, present on every message since April 2026, and usually the phone number. A person who takes a WhatsApp username can arrive with the id alone. |
| The bot's name is on every chat | Until the business is verified and its display name approved, a chat shows the phone number |

Only on WhatsApp: the bot may write first to a person who agreed, a delivery
report for every message (sent, delivered, read, failed), and a business
profile with name, logo, address and a contact number.

## 7. How a person is recognised

1. The person writes to the number. A bill, a QR code or a staff message
   carries the link `wa.me/<number>?text=Hi AtFactoryPrice, please send my
   order updates here`.
2. They get the question of section 5 and tap Agree. The answer is stored
   with its time, the wording version and Meta's message id. Templates go
   only to accounts that hold one.
3. The bot looks the account up: by Meta's id first, then by the number. A
   new number is matched against live customers (Customers column C), the
   Marketers sheet (column C) and the Contacts sheet's `whatsapp` column,
   in one normal form (`src/utils/phone.js`).
4. Admins get a card on Telegram, through the admin feed so the Notifications
   switch applies: `WhatsApp +234 800 000 0001 wrote "Hi" and agreed · matches
   Sample Textiles Ltd by phone` with `Link to Sample Textiles Ltd` · `Another
   customer` · `A marketer` · `Ignore`. When two live customers share the
   number there is no one-tap link: the card says so and the admin picks. At
   most ten such cards an hour (`WHATSAPP_UNKNOWN_CARDS_PER_HOUR`), one per
   number in 24 hours.
5. One tap links the account. Each tap re-checks the row first, the other
   admins' copies are sealed, the linked-access cache is dropped and the
   `user.identity_linked` audit line is written.
6. If the person wrote less than 24 hours ago the greeting goes at once.
   Admins are reminded on Telegram 20 hours after an unlinked person wrote.
   Later than 24 hours the greeting goes as the `account_linked` template.

Admins also get a list, "WhatsApp Numbers" in CRM: the numbers waiting and
the numbers linked, each with Link, Unlink and Stop messages. Nothing like it
exists for Telegram accounts today.

**A number is not a person.** SIMs change hands. On every incoming message
the bot compares Meta's id with the one stored for that number. If they
differ, the account goes back to waiting, the collection is not shown, and
admins get the card again. Meta's own notices that a person changed number
or id go through the same confirmation. A number is accepted only from the
answer to Meta's "share your contact" button, never from a contact card
shared by hand.

Only a customer or a linked marketer exists on WhatsApp. Anyone else is told
the number serves AtFactoryPrice customers.

## 8. Storage

**One sheet change, for sign-off.** The identity register (the PendingUsers
sheet) gains two last columns. No existing column moves.

| Column | Name | Holds |
|---|---|---|
| P | `whatsapp_number` | The WhatsApp phone number of the account, when known |
| Q | `whatsapp_user_id` | Meta's business-scoped id of the account |

A WhatsApp account is its own row. **Its first column, which holds a Telegram
id on every row today, holds an id the bot mints once: `wa` followed by ten
lower-case letters and digits, for example `wa7k2m9x4q1b`.** It contains no
colon and no phone number, it never changes, and it can never equal a
Telegram id. That value is the account's id wherever the bot stores "who":
the approval queue and the logs. This follows the ruling of 14-Aug-2026
(identity in one sheet, a new column for a new attribute) and stretches the
meaning of that column, which is why it is named in the sign-off.

A WhatsApp row's status is never `pending`: it is `wa_waiting`, then `linked`
or `ignored`. The Add Employee screen lists `pending` rows by name, and a
WhatsApp account must never appear there.

**Allocations and the warehouse pin follow the customer, not the account.**
Today an allocation row is keyed on the Telegram id of the linked account,
and the pin (column O) sits on the account's row. The rule: a new allocation
row is keyed on the customer id or the marketer id. Rows written earlier
under a Telegram account id are still read, and are rewritten under the
customer id the next time they are saved. The pin is read from the
customer's accounts (the first one set). One function in
`linkedAccessService` resolves both, and every reader and the one write door
use it. The allocation page shows one line per customer. No sheet change.

_(Numbering, 04-Dec-2026: this was written as migration 006. That number went to STG-1's `staged_uploads` table, which shipped first; migrations are append-only, so these four tables take the next free number, 007 as of that day. Still not approved and not written.)_

**In the Railway database** (logs and event trails never go to a sheet),
migration 007:

| Table | Holds | In the offsite backup |
|---|---|---|
| `wa_consent_events` | Agree, No thanks, STOP, START, an admin's stop: time, wording version, Meta's message id | Yes |
| `wa_messages` | Each message received and sent: time, direction, kind, the button tapped, Meta's id, delivery status, whether Meta charged it. No message text. It gives the 24-hour window, the once-only handling, the month's count and the tap log. | No |
| `wa_outbox` | The outgoing queue | No |
| `wa_media` | Which Meta media id stands for which stored picture, per phone number id, and when it expires | No |

With no database the WhatsApp side answers nothing and tells admins once.
`usage_events` is not used: it has no channel column and exists only while
`ANALYTICS_ENABLED` is 1.

## 9. Code

| New | Role |
|---|---|
| `src/controllers/whatsappController.js` | The address Meta calls |
| `src/services/whatsapp/` | Sender and queue, identity, consent, the window, the cap, the picture bridge, the label helper |
| `src/flows/customerCollectionWa.js` | The screens of section 5. Ids carry the design and shade; nothing is kept in the shared session store, so the session janitor never treats a WhatsApp id as a Telegram chat. |
| `src/flows/whatsappAccountsFlow.js` | The admins' card and the WhatsApp Numbers list (`wal:`) |
| `src/services/customerCollection.js` | What a person may see and still order, shared by Telegram and WhatsApp |
| `src/services/customerNotices.js` | The answer in customer wording, for either app |
| `test/helpers/fakeMeta.js` | A stand-in for Meta's API for the tests. It refuses what Meta refuses and keeps its own copy of the limits, so a wrong number in the bot's copy cannot agree with itself. By default it behaves as the live platform does: it accepts a message first and reports it afterwards, fails a free-form message outside the 24-hour window, refuses more than Meta allows to one person, sends only an approved template, expires a picture id after 30 days, and keeps one record per person. It can lose Meta's answer on purpose, and it builds signed incoming calls in Meta's shapes. |
| `scripts/wa-register-number.js` | The one-off call that registers the real number with its PIN |
| `web/privacy.html` | The privacy page, with a "how to have your data deleted" section |
| Migration 007 | The four tables |

**Files that need the owner's word, for sign-off:**

| File | Change |
|---|---|
| `src/events/approvalEvents.js` | The seven notices a supply request can send its raiser (dispatch confirmed, dispatch rejected, supplier declined, approved and assigned, supplier accepted, rejected, failed) each pass what happened. `notifyEmployee` then asks whether the request carries the `raisedByLinked` stamp. If so the notice goes through `customerNotices`: customer wording, "confirmed" once per request, "cannot be supplied" once, on the person's own app. Decided on the stamp, not on the account's link today. This changes what linked customers on Telegram are told (D8) and closes the gap found on 20-Nov. `getRequesterDisplayName` names the customer. **A characterization test pins today's seven notices before the file is touched.** |
| `src/controllers/telegramController.js` | One `wal:` dispatch block and one `act:` case for the WhatsApp Numbers tile; the `pu:` handlers leave WhatsApp rows alone |
| `src/services/schemaMapper.js` | The two header cells |
| `server.js` | `/wa/webhook` gets its own raw-body reader with a 3 MB limit, placed before the general JSON reader that every request passes through; `GET /privacy` |
| `docs/BUSINESS_RULES.md` | Section 16 says a linked person has exactly one screen in the bot. It will say: the same one screen, on Telegram or on WhatsApp. A new section records consent, the account id and the SIM rule. |

Other files changed: `pendingUsersRepository.js` (the range A:O is written in
four places), `pendingUsersFlow.js`, `userAddFlow.js` (its picker skips an id
that is not digits) and `inventoryService.js` (the `add_user` executor refuses
one), `myRequests.js` and `myRequestsFlow.js` (the admin's "By person" view
accepts such an id), `linkedAccessService.js`, `myProductsService.js`,
`linkedSupplyService.js`, `allocationService.js`, `apiController.js`,
`web/allocations.html`, `marketerCatalogFlow.js` and `allocateMarketerFlow.js`
(read through the same resolver; a staff marketer's behaviour unchanged),
`approvalCards.js` (`resolveUserLabel` never asks Telegram about a WhatsApp
id), `identityService.js`, `activityRegistry.js` (one admin tile),
`offsiteBackup.js` (three tables excluded), `settingsRepository.js` and the
blank-cell test (a class for each new key), `src/config/index.js`.

No new action code. An order is the existing `supply_request`. A WhatsApp
account never becomes staff: `auth.isAllowed` reads the Users sheet and two
env lists only, and the two guards above keep a WhatsApp id out of the Users
sheet.

## 10. Switches and keys

Settings sheet:

| Key | Default | Meaning |
|---|---|---|
| `WHATSAPP_CUSTOMER_ENABLED` | 0 | `0` = the bot answers nobody on WhatsApp. `pilot` = only the numbers in `WHATSAPP_PILOT_NUMBERS`. `1` = every linked customer and marketer. |
| `WHATSAPP_PILOT_NUMBERS` | blank | The pilot numbers. Blank = nobody. |
| `WHATSAPP_MONTHLY_CAP_MESSAGES` | 4000 | Delivered messages in the account's month, counted from Meta's delivery reports, after which the bot stops answering browsing and tells every admin. About USD 20 at today's rate. 0 = no cap. |
| `WHATSAPP_UNKNOWN_CARDS_PER_HOUR` | 10 | Link cards to admins for unknown numbers, per hour |
| `LINKED_ORDER_OPEN_DAYS` | 14 | How long an order that was accepted and not yet sold still counts as open (both apps) |

Railway variables (values typed by the owner, never in chat):

| Variable | What |
|---|---|
| `WHATSAPP_META_ACCESS_TOKEN` | The permanent token of the system user |
| `WHATSAPP_META_PHONE_NUMBER_ID` | The number's id. The test number's in Part A, the real number's after Part B. |
| `WHATSAPP_META_WABA_ID` | The Messaging account id (formerly the WhatsApp Business Account id). The test account's in Part A, the production account's after Part B. |
| `WHATSAPP_META_APP_SECRET` | Proves a message really came from Meta |
| `WHATSAPP_META_VERIFY_TOKEN` | A word chosen by the owner, typed in Meta and in Railway |
| `WHATSAPP_META_PIN` | The 6-digit PIN of the real number, used once by the register script and kept safe by the owner |

Nothing calls the old sender, so no variable wakes anything early.

## 11. Cost

Meta's own rate card, effective 1-Oct-2026, for a recipient in Nigeria, in US
dollars per delivered message. Meta bills in a currency chosen when the
account is created and it cannot be changed. Naira is not offered, so the
choice is dollars. Meta takes Visa and Mastercard. The rates are before tax:
Nigerian VAT of 7.5% may be added (not confirmed).

| Kind of message | Rate | When |
|---|---|---|
| A free-form reply (Meta's "service" message) | 0.0067 | Each one after the first 1,000 a month on the number. The first 1,000 are free. |
| A utility template (an answer sent after 24 hours) | 0.0067 | Every one, inside or outside the 24 hours |
| A marketing template | 0.0516 | Every one. Not in this plan. If Meta files one of our templates as marketing, it is not used. |
| A message the customer sends | 0 | |

Until 30-Sep-2026 free-form replies were free without limit. Meta's marketing
site still says so; its dated pricing page and its rate card say otherwise,
and the plan follows those.

One visit that ends in an order is at least 7 messages from the bot, more for
a design with several catalogue pages. Taking 10 messages a visit:

| Visits a month | Bot messages | Charged | Cost a month |
|---|---|---|---|
| 100 | 1,000 | 0 | 0 |
| 300 | 3,000 | 2,000 | USD 13.40 |
| 1,000 | 10,000 | 9,000 | USD 60.30 |

Nothing else is charged: Meta has no set-up or monthly fee, the number is the
company's own SIM, Railway is unchanged, and Telegram stays free. A payment
method is needed before the first template leaves the real number; only the
test number sends without one.

Meta's terms allow a rate increase from the first day of the month after it is
published. None was published on 29-Nov-2026. Re-read the pricing page in
December and again before the release.

## 12. The invoice on WhatsApp (later, not in this sign-off)

The owner's words: "invoice generation (later code integration especially for
whatsapp bot)". Read here as: one tap sends the customer the invoice that
staff created on Telegram. A customer cannot ask for an invoice on WhatsApp.

It cannot be built on today's rules. The owner must rule first:

| # | Question | Why |
|---|---|---|
| 1 | Is the invoice the stated exception to section 16, and does the WAREHOUSE cell stay on what a customer receives? | The PDF prints rates, totals and a warehouse; section 16 says a customer sees neither in the bot |
| 2 | Does the salesperson's name stay on the web copy? | Section 16: no staff name |
| 3 | INV-1 decision 5: the web copy opens only after a one-time code. Build it now, drop it, or leave it? | It was never built; the controller still runs in "token-only test mode" and every PDF prints "Secured with WhatsApp code". Building it needs an authentication template. |
| 4 | INV-1 decision 9: no business name on the invoice. | The WhatsApp profile and the message would name AtFactoryPrice |
| 5 | Section 15b: a new money view for customers through the bot needs a fresh ruling. | |
| 6 | What happens to a sent invoice when the sale is reverted? | Nothing voids an invoice today; the customer would keep a live link |
| 7 | Is the reading above what was meant? | |

Found for that build: invoices are created for six sale actions and delivered
for three (those that pass the approval wizard); the send must be offered on
the admin's copy only and from the sale card, by a session-free tap that
carries the invoice number; the customer is matched on the customer id only,
never on the name; "sent on <date> to <number>" is recorded against the
invoice; an automatic send stays out until the rulings exist. The template
(a PDF header with a link button) is Meta's own order-confirmation pattern.
The invoice number reads `INV-2026-0014`.

## 13. Decisions for sign-off

| # | Decision | Default | Why |
|---|---|---|---|
| D1 | The marketers who move are linked marketers. Staff marketers and salesmen keep their Telegram screens, with Add Prospect, Payments and My Requests. | Yes | Section 2 |
| D2 | The invoice on WhatsApp is not part of this build | Yes | Section 12 |
| D3 | A new number used only by the bot | Yes | Keeping a number in the app as well needs a paid provider. A number that has sent paid messages cannot be deleted for 30 days, so the choice of SIM is hard to undo. |
| D4 | One number for customers and marketers | Yes | One profile, one free 1,000 |
| D5 | The order is for what is left of the allocation; no quantity is typed | Yes | The same as Telegram today |
| D6 | Each person taps Agree once before anything further is sent | Yes | Meta's policy: a recorded opt-in |
| D7 | An admin confirms each link once | Yes | A wrong match would show one customer another's collection |
| D8 | The answer is one message, in customer wording, on both apps | Yes | Section 16: no admin name, no store name |
| D9 | The customer's Telegram screen stays until the owner retires it | Yes | Nothing is lost during the pilot |
| D10 | Display name `AtFactoryPrice`; the release to everyone waits for Meta's verification and its approval of the name | Yes | Until then a customer sees a bare number |
| D11 | The bot serves a privacy page with a data-deletion section at `ops.atfactoryprice.live/privacy` | Yes | Meta asks for both and the website has neither |
| D12 | A monthly cap of 4,000 delivered messages | Yes | About USD 20; one cell changes it |
| D13 | The sheet change of section 8, the rule change and the files of section 9 | Needs a yes | Project rule |

**The owner's sign-off, 29-Nov-2026:** "Go with the default, and you can make
changes in the files starting it last. Then keep on asking me one by one. I
will give you the approval." and "Let us drop the invoice part for now. We'll
look into it later."

Read as: D1 to D12 stand as their defaults. D13 is approved item by item, each
asked on its own, the protected files last. Section 12 stays out.

| # | D13 item | State |
|---|---|---|
| 1 | Migration 007: the four database tables of section 8 | Asked 29-Nov-2026 |
| 2 | The identity sheet: columns P and Q, the minted id in column A, the two header cells in `schemaMapper.js` | Not yet asked |
| 3 | `server.js`: the raw-body reader for `/wa/webhook`, and `GET /privacy` | Not yet asked |
| 4 | `docs/BUSINESS_RULES.md`: section 16's wording and the new section | Not yet asked |
| 5 | `src/events/approvalEvents.js`: the seven notices (a test pins today's wording first) | Not yet asked |
| 6 | `src/controllers/telegramController.js`: the `wal:` block, the `act:` case, the `pu:` handlers | Not yet asked |

Nothing in this table is changed before its own yes.

## 14. Message templates to submit

Drafted for the owner's approval. Utility templates, language English (`en`),
each with the footer "Reply STOP to end these messages." Samples use made-up
values, never a real customer.

| Name | Text |
|---|---|
| `account_linked` | Hello {{1}}, your WhatsApp number is now linked to your AtFactoryPrice account, as you asked. Reply to this message to continue. |
| `supply_request_confirmed` | Hello {{1}}, your request for {{2}} is confirmed. We will supply it shortly. |
| `supply_request_declined` | Hello {{1}}, we are unable to supply your request for {{2}}. Reply to this message or call {{3}} for details. |

After Meta approves a template the bot reads its category. A template filed
as MARKETING is not used and admins are told. A paused or disabled template
tells admins to phone the customer.

## 15. Needed from the owner

| # | Item | Needed for | When |
|---|---|---|---|
| 1 | The answers to section 13 | The build | **Given 29-Nov-2026** (section 13) |
| 2 | The Facebook account that will own the business, with two-factor on. Meta advises a second person with full control, added by the owner. | The Meta set-up | Now |
| 3 | The legal company name, registered address and business phone, exactly as on the documents, or the name of the file in Drive | Meta's verification | **Partly given 29-Nov-2026:** the legal name is Black Panther Investment Management Limited, registered in Nigeria; the business phone was given in chat. It is the number behind the website's WhatsApp buttons today, so it is in use on WhatsApp and stays as it is; the bot gets its own new SIM (D3). Still owed: the registered address and the CAC registration number, exactly as printed. |
| 4 | The company papers of section 15a, placed in Drive by the owner and uploaded to Meta by the owner | Meta's verification | Now |
| 5 | The website address to give Meta, an email on that domain, and the legal name shown beside the brand on the website (section 15a) | Verification and the display-name review | Now |
| 6 | Part A of the script: 1 to 2 hours | The test number and five Railway variables | Now |
| 7 | Rough numbers: how many customers and marketers will use it, how many orders a month | Sizing the cap | Now |
| 8 | Which kind the marketers are (section 2) | D1 | Now |
| 9 | A new SIM for the bot, never used on WhatsApp | The real number | Before the pilot |
| 10 | A 6-digit PIN of the owner's choosing, typed into Railway and kept safe | Registering the number | Before the pilot |
| 11 | A Visa or Mastercard that can pay in dollars, added on Meta's screen | The first template from the real number | Before the pilot |
| 12 | The profile: display name, a square logo (512 to 1,024 pixels), one line about the business, address, hours, a phone number customers can call | The profile and the bot's "please call" reply | Before the pilot |
| 13 | Approval of the wording: the opt-in question, the three templates, the privacy page | Meta's template review and going Live | Before the pilot |
| 14 | The pilot people: one customer and one linked marketer, with their WhatsApp numbers. They save the bot's number. | The pilot | Before the pilot |
| 15 | Part B of the script | Connecting Meta to the bot | After stage 2 |
| 16 | A live check on the phone at the end of each stage | The next stage | During the build |

**The company documents (owner, 23-Nov-2026).** "I will be uploading the all
necessary documents related to the company, which will be stored in Drive …
you can fetch it as and when needed, asking me the permission, since those
are the sensitive documents." The rule for every session:

- Ask the owner in chat before each read, and name the file. No search of his
  Drive without that.
- Read only what the task needs (the legal name, the address, the phone, a
  registration number). Say what was taken.
- Never copy a document, or a picture of one, into the repository, a commit,
  a spec, a test or any outside service. The connector is used to read only.
- Meta's upload is the owner's own click. No agent uploads a company
  document anywhere.

Found while preparing this: the website's contact page shows no phone number
and there is no privacy page. Meta's reviewers compare the website with what
is typed into the business details, and the display name must show a clear
link to the legal name. The name, address and phone on the website are the
website workstream, which is outside the bot's folder.

### 15a. What Meta's verification asks for

From Meta's own Help Centre articles "How to verify your business in Meta
Business Suite" and "Official documents to upload to verify your business",
read on 29-Nov-2026. This replaces the list of 23-Nov, which followed
partners' guides; `docs/WA-1_DOCUMENTS_NEEDED.pdf` is rebuilt to match.

**The form.** Meta's words: "Provide your business details, including the
legal business name, address, phone number and website. Check that the
details you enter exactly match the details of your legal business entity.
Also make sure your business website loads and is HTTPS compliant."

| Field | For this company |
|---|---|
| Legal business name | Black Panther Investment Management Limited, letter for letter as on the CAC certificate |
| Address | The registered address, as on the CAC record (owed) |
| Phone number | The business phone the owner gave on 29-Nov (the number on the website's WhatsApp buttons). It must be able to receive a call or a text if that is the way chosen to confirm. |
| Website | The company website, on https, loading, and showing the legal name |

Then Meta looks for a matching record. "If no matching record is found … you
may be asked to upload official documents." Then one way to confirm the
connection is chosen: "email, phone, text message, WhatsApp message or domain
verification". With email, Meta "may also" ask for proof that the company
owns the website's domain; domain verification is a DNS record or a tag on
the website. A decision "may take up to 14
business days". "If you edit your business details, then you need to complete
the verification process again", so the details are typed once, correctly.
Only a person with full control of the business portfolio can start it.

**The documents Meta accepts.** They must "validate the legal name of your
business and your business's official mailing address or phone number", be
"not expired" and "issued by the relevant authorities". English is accepted.
Personal details Meta does not need may be covered.

| Meta's type | For a Nigerian company | Proves |
|---|---|---|
| Certificate / Articles of Incorporation | CAC Certificate of Incorporation | The legal name |
| Business registration or licence document | CAC status report (check that the copy prints the registered address) | The legal name and the address |
| Government-issued business tax document ("Self-filed tax documents are not accepted") | The TIN certificate issued by the tax authority | The legal name |
| Business bank statement | A company account statement, first page | The legal name and the address |
| Utility bill ("accepted only for Business Address and Phone number. The Legal Business Name must be on the utility bill.") | An electricity or telephone bill in the company's name | The address or the phone, never the name |

Needed at the least: one paper for the legal name and one that shows that name
together with the address or the phone. The rest are kept ready in case Meta
refuses one.

**Optional, and not part of verification:** the WhatsApp profile (about line,
description, address up to 256 characters, email, websites, picture). Only
the display name and the business category are asked when the number is
added.

**The name customers will see.** The legal name is not "AtFactoryPrice".
Meta's display-name rule: "A WhatsApp Business Platform display name must have
a clear relationship with the business's legal name", and where it is not
obvious the relationship must be "clearly mentioned on external websites".
So before the display name is reviewed the website must say it in words, for
example in the footer and on the contact page: "AtFactoryPrice is a brand of
Black Panther Investment Management Limited". A business-name or trademark
certificate for "AtFactoryPrice" helps if one exists; Meta's document list
does not name it. Decision D10 stands with this as its condition.

**The website today**, from the website files in this repository, read on
29-Nov-2026: the legal name appears on no page; there is no privacy page
(the policies folder holds cancellation, refund and return only); the
WhatsApp buttons carry the business phone; the files name
`atfactoryprice.com` as the site's address, while the bot runs on
`ops.atfactoryprice.live`. Owed from the owner: which address is the public
website. Adding the legal-name line to the website is the website workstream,
outside the bot's folder, and needs the owner's word.

## 16. Meta set-up: what Part B must do

Found by the platform reviewer; the script is corrected to match.

- Part A's phone number id and account id belong to Meta's **test** accounts.
  Adding the real number creates a production WhatsApp account and a
  production Messaging account. Part B records both production ids and
  replaces both Railway values. Adding the real number is the first thing
  proved in Part B.
- Dollars and the Lagos time zone are chosen when the production account is
  created.
- The templates are created in the production account, and the card is added
  there.
- Typing the SMS code does not make the number usable. Meta requires one more
  call, `register`, with a 6-digit PIN that becomes the number's two-step
  PIN. `scripts/wa-register-number.js` makes it; the number's status must
  then read CONNECTED. The call is limited to 10 tries in 72 hours.
- Meta's events to subscribe to: messages, template status, template
  category, template quality, the number's name and quality, account updates
  and alerts. Each reaches admins on Telegram as one line.
- Going Live needs an app icon, the privacy address and a data-deletion
  address.

## 17. Not verified, and open

- Nothing in this plan has run on live WhatsApp.
- Whether the phone number on the Customers and Marketers sheets is each
  person's WhatsApp number. The live sheets were not read.
- "No call to edit or delete a sent message" rests on the absence of one in
  Meta's reference, not on a sentence that says so.
- Whether a Nigerian card passes for dollar charges (many naira cards have a
  low limit abroad), and the tax line on Meta's bill.
- One line on Meta's phone-number page lists "scaled capabilities" among the
  conditions for a number, against its other pages. Adding the real number is
  therefore proved first in Part B.
- Where the app secret, the event list and the payment method sit on Meta's
  screens today. The script tells Claude to stop when a screen differs.
- From 2027 Meta adds a new id for the WhatsApp account, and from 2028 calls
  must name it in place of the phone number id.
- Who runs the register script. It must run where the Railway variables can
  be read, and the build machine cannot read them. The set-up script
  therefore has the owner run it with the Railway command line (work B2,
  step 4). If he has none on his computer, the same call can get a button
  for admins on the WhatsApp Numbers screen of step 6; that is asked with
  D13 item 6.
- How Meta answers a send to an id it has retired. No saved page says.
- **The owner's word needed, outside this build:** a request waiting at the
  Dispatch step is reminded to nobody, and the customer has no "where is my
  request" view. It exists on Telegram today and matters more once WhatsApp
  is the main order channel.

## 18. What changed

Against the plan of 23-Nov-2026:

| Then | Now |
|---|---|
| Customers only | Customers and linked marketers, by the owner's split of 29-Nov |
| Replies inside 24 hours taken as free | 1,000 a month free, then USD 0.0067 each (Meta, 1-Oct-2026). A monthly cap is added. |
| Stages 1 and 2 put at 4 to 5 days | About 15 days |
| Two templates | Three |

Against the first rewrite of 29-Nov-2026, after the review:

| First rewrite | Now | Found by |
|---|---|---|
| 12.5 working days | About 19, without the invoice | Code |
| The invoice as stage 4 | Out of this build; seven rulings needed (section 12) | Code |
| "A marketer" as one kind | Linked marketers only (section 2) | Code |
| A notice line with STOP | An explicit, recorded Agree before any template | Meta's pages |
| The account id `wa:` plus the phone number | A minted id; number and Meta's id beside it; a changed pairing is treated as unknown | Both |
| "Allocations follow the customer" in three files, under the first-linked account | Keyed on the customer id, one resolver, seven places, with the pin | Code |
| The answer as "one router" | Seven call sites pass the event; decided on the request's stamp; a test pins today's wording first | Code |
| Verification blocks nothing | It gates the release, because of the name customers see | Meta's pages |
| `collection_ready` as a utility template | Reworded as `account_linked`; mostly avoided by linking within 24 hours | Meta's pages |
| Part B of the script | The register call and its PIN, the production ids, templates and card on the production account, more events, a data-deletion address | Meta's pages |
| An old "Request this shade" button is harmless | It could raise the same order twice after the supplier accepted; closed on both apps | Code |
| "Full picture" as a file | A link to the picture | Meta's pages |
| A WhatsApp account never becomes staff | True with two guards on Add Employee | Code |
| The blank pilot list means everyone | Blank means nobody | Code |
| The August sender reused | Replaced | Both |

## 19. Sources

Meta's Help Centre, read 29-Nov-2026:
[how to verify a business](https://www.facebook.com/business/help/2058515294227817),
[about business verification](https://www.facebook.com/business/help/1095661473946872),
"Official documents to upload to verify your business" (linked from the first),
[display name guidelines](https://www.facebook.com/business/help/757569725593362).
Twilio's documentation, read 29-Nov-2026:
[self sign-up](https://www.twilio.com/docs/whatsapp/self-sign-up),
[sandbox](https://www.twilio.com/docs/whatsapp/sandbox),
[the WhatsApp API](https://www.twilio.com/docs/whatsapp/api).

Meta's developer pages, read 29-Nov-2026:
[pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing),
[messaging limits](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits),
[about the platform (rate limits)](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform),
[list messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages),
[reply buttons](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages),
[picture-card rows](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-media-carousel-messages),
[document messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/document-messages),
[message types](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages),
[template components](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components),
[template categories](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization),
[media](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media),
[business-scoped ids](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids),
[phone numbers](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers),
[display names](https://developers.facebook.com/documentation/business-messaging/whatsapp/display-names),
[accounts](https://developers.facebook.com/documentation/business-messaging/whatsapp/whatsapp-business-accounts),
[webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview),
[business verification](https://www.facebook.com/business/help/595597942906808),
[messaging policy](https://whatsappbusiness.com/policy/).
Providers: [Twilio](https://www.twilio.com/en-us/whatsapp/pricing),
[360dialog](https://360dialog.com/pricing). Telegram:
[bot FAQ](https://core.telegram.org/bots/faq).

## 20. Build log

Each step is one commit. A step that needs an item of D13 (section 13) waits
for that item's own yes. Nothing here has run on live WhatsApp; the first
live proof is the test number of Part A of the set-up script.

| Step | What | Needs | State |
|---|---|---|---|
| 1 | The wire layer (below) | Nothing: new files only | Shipped 29-Nov-2026. Reviewed 29-Nov, re-checked 30-Nov-2026. |
| 2 | The four database tables, with in-memory twins for the tests | D13 item 1 | Asked 29-Nov-2026 |
| 3 | The sender's queue: one queue per person, kept in the database; the next message on the delivery report or after about 5 seconds; Meta's per-person limit waited out; the 24-hour window; the monthly cap | Step 2 | |
| 4 | The address Meta calls and the privacy page | D13 item 3 | |
| 5 | Consent: the opt-in question and its record, STOP and START, the pilot switch | Step 2 | |
| 6 | Recognising a person: the account rows, the match, the admins' card and the WhatsApp Numbers list, the two Add Employee guards | D13 items 2 and 6 | |
| 7 | Allocations and the pin follow the customer: one resolver, seven places | Asked with D13 item 2, because it changes what the allocation sheet's id column holds for new rows | |
| 8 | The shared collection service and the screens of section 5 | Steps 3 to 7 | |
| 9 | The picture bridge | Step 3 | |
| 10 | The one answer to the customer | D13 item 5 | Today's seven notices are pinned by a test (30-Nov-2026, below). The change itself waits for the yes. |
| 11 | Business Rules section 16 | D13 item 4 | |

### Step 1: the wire layer (29-Nov-2026; reviewed 29-Nov, re-checked 30-Nov)

New files, called by nothing yet: no address, no database, no screen.

| File | What it is |
|---|---|
| `src/services/whatsapp/limits.js` | Meta's field limits as read on its pages on 29-Nov-2026, and the one helper that cuts a label to them. A letter, a flag or a joined emoji is kept whole or left out. Labels that would read the same after the cut are cut where they differ instead, so two long design codes can still be told apart. |
| `src/services/whatsapp/payloads.js` | The message bodies: text, picture, file, three reply buttons, a list of ten rows, a link button, Meta's share-contact button, a template, a read receipt. Display text is cut to the limit; structure (a fourth button, an eleventh row, a repeated id, two choices that read the same) is refused, because Meta refuses a whole message for one field over its limit and a repaired structure would hide a design or mis-route a tap. The caller says who a message is for in one of three ways: a phone number written with its plus sign and country code (`phone`), the digits Meta itself handed over (`waId`), or one of Meta's ids (`userId`). Bare digits with nothing said about them are refused, never repaired into an address: nothing says where their country code is. A picture is never sent as a file. |
| `src/services/whatsapp/webhook.js` | The address check, the proof that a call is Meta's (HMAC-SHA256 of the raw bytes, keyed with the app secret), and one call turned into a flat list of events with a once-only key each. With no secret set, or one that only looks set (white space, characters that are never shown), nothing is accepted. A person is identified by Meta's id. The phone number may be absent; when present it is always Meta's own digits. A contact that names somebody else is never lent to a message. A number is taken only from the answer to Meta's share-contact button. A report about a group names no phone number. A delivery report says whether the message is of a kind Meta bills; Meta charges it only when it is delivered, so the count of charged messages is kept per message. At most 2,000 events are read from one call, and one unreadable update never costs the others. |
| `src/services/whatsapp/graphClient.js` | The calls to Meta: send, read receipt, upload a picture or a file, register a number with its PIN, read the number's state. Each failure is named in the bot's own words and says two things, never both: whether trying again can help, and whether the call may have gone through although no answer came back. A connection that was never made is worth another try. An answer that never came, or a gateway error that names no code of Meta's, is unclear. The token and the PIN are cut out of every error, also when Meta's own text repeats them, repeats a long piece of the token, or writes the PIN with spaces between its digits. A set-up that cannot work (no token, a token with a character that cannot be sent, an address that is not https, a network function that is not one) says why and calls nothing. It replaces the August sender. The Graph version is one setting, `v27.0`. |
| `test/helpers/fakeMeta.js` | A stand-in for Meta's API for the tests. It refuses what Meta refuses and keeps its own copy of the limits, so a wrong number in the bot's copy cannot agree with itself. It accepts a message first and reports it afterwards, as the live platform does, closes the 24-hour window, holds Meta's per-person limit as Meta's own worked example reads, expires a picture id after 30 days, and builds signed incoming calls in Meta's shapes. It keeps one record per person and refuses, loudly, a test that names one person's id with another's number. A SIM that changed hands and an id Meta has retired each have their own fixture. |
| `test/helpers/noNetwork.js` | Loaded first by every WhatsApp test file. It replaces the machine's real network call with one that fails, so no test, and no mistake in a test, can reach Meta. Each file ends by checking that it was never used. |

Proven offline by the 253 tests under `test/unit/services/whatsapp/`:
every message kind is accepted by the stand-in; each of the stand-in's 67
limit and shape rules refuses a hand-made message that breaks it; a forged,
altered, almost-right or unsigned call is refused; each of the 50 failure
codes the bot knows is named as on Meta's page. Not proven, and only
provable live: that Meta's platform behaves as its pages say.

**Reviewed on 29-Nov by three independent reviewers** (against Meta's saved
pages, for security, and for logic and honest tests): 36 findings, 3 of them
major.

| Found | Now |
|---|---|
| A recipient was built by keeping every digit of whatever it was given: one of Meta's ids, or a number typed without its country code, became a phone number nobody chose | The caller says what it holds: a number with its plus sign, Meta's own digits, or one of Meta's ids. Anything else is refused, never repaired. |
| A send that got no answer, or a gateway's 502, was marked "worth another try": the same message could have reached a customer twice | Such a send is marked as possibly delivered and not worth a blind second try. A test loses Meta's answer on purpose and finds the message again by its delivery report. |
| Meta's own error text went into the bot's errors as it stood | The access token and the PIN are cut out of it and it is kept short |
| A delivery report was read as "charged" on the `sent` report | It is read as "of a kind Meta bills". Meta charges on delivery, and puts the price on one report of a message. |
| The stand-in let more through than Meta: any number of messages to one person, free-form text outside the 24 hours, a template that is not approved, a body with no content type | It refuses or fails them as Meta's pages say, by default |
| The stand-in gave one person two different ids, and built Meta's changed-number notice in a shape Meta does not send | One record per person; the notice as on Meta's page |
| Two long design codes that start alike became two identical rows | They are cut where they differ; two rows that still read the same are refused |
| A label could end in half a flag or half a joined emoji | A letter is kept whole or left out |
| Several tests claimed more than they checked | Each claim is now asserted |

**Re-checked on 30-Nov by three further reviewers.** They were given the code
and the 36 findings and told to prove each one closed or still open: 21
closed, 2 closed in another way than first suggested, 13 closed only in part.
They added 29 points of their own, none of them major. All of it is closed in
the second commit of this step.

| Found by the re-check | Now |
|---|---|
| Bare digits were still taken for a phone number when they came as a number, or under the name `phone` | Refused. Only digits named as Meta's own are taken without a plus sign. |
| A report about a group gave the group's id as a phone number | It names no number |
| A gateway error with no code of Meta's was read as Meta's verdict; a connection that was never made was read as "may have gone through" | The first is unclear. The second is worth another try. |
| The client used the machine's real network call when it was handed something that was not a network function | It calls nothing and says why |
| A piece of the token, or the PIN written with spaces between its digits, could still appear in an error | Cut out as well |
| Two rows with the same title were refused although their headings or second lines differ; two that differ only by a character that is never shown were let through | Rows are compared as a customer sees them: heading, title and second line, without the characters that are never shown |
| A picture link with `?v=2` after its name passed as a file | The link's path is read; it is refused |
| A title, a file name or a callback value that was not text was printed as `[object Object]` or `true` | It is treated as missing, or refused |
| The stand-in offered a second, more lenient reading of Meta's per-person limit, and gave every send an acceptance word that Meta gives to templates only | One reading, Meta's own worked example; the word for templates only |
| The stand-in quietly merged two people when a test named one's id with another's number | It refuses. A SIM that changed hands has its own fixture. |

**Every line was then changed on purpose.** 1,379 small changes (a `<` for a
`<=`, a check taken out, a constant altered, two lines swapped) were made to
the five files, one at a time, and the tests run against each. 1,349 made a
test fail. Where one did not and should have, a test was added. The 30 left
were each read, and none changes an outcome: a guard that a later line
repeats, a bound that no input can reach, a refusal that only changes its
words, a shortcut that only saves time.

**One real call left the build machine during the re-check.** A reviewer's
probe handed the client something that was not a network function. The
client of that moment fell back to the machine's real one, and one request
left for Meta's server with a made-up token and the example id from Meta's
documentation. It was answered with an authorisation refusal. Whether Meta
or the build machine's own gateway gave that answer cannot be told; the
machine's network was open, so it most likely reached Meta. With a made-up
token no message could be sent, and no account of the business was involved.
The request named a real customer's phone number, which the probe had copied
from an older example in this repository. Two locks now stand against a
repeat: the client calls
nothing when it is handed something that is not a network function, and
every WhatsApp test file switches the real network off before anything else
is loaded. The WhatsApp files use made-up numbers only.

**Decided against a reviewer's suggestion:**

- A message with no callback data is still sent; the client only reports
  that its delivery report cannot be matched. The queue of step 3 sets it on
  every message.
- The lenient reading of the per-person limit was removed, not kept as an
  option. Meta's own worked example ("a burst of 20 requires a ~2-minute
  wait") matches the strict reading only.
- Two rows are the same when heading, title and second line together read
  the same, not when the titles alone do.

**Carried to later steps:**

- Every phone number in an incoming event is Meta's own digits. Later code
  hands it to the builders as `waId`, never as `phone`.
- The answer to the share-contact button carries two things: Meta's digits
  for the number, and the number as the card wrote it. Only the first is
  ever used as an address.
- Step 3: the queue puts its own id in every message's callback data; it
  never repeats an unclear send before looking for its report; it counts a
  charged message once, when it is billable and delivered or read; its tests
  run under the stand-in's one reading of Meta's per-person limit.
- Step 9: the picture bridge keeps a picture's longest edge at 4,096 pixels.
  The wire layer does not open the bytes.
- Not on Meta's pages: how an emoji is counted against a character limit
  (the bot counts the larger way); whether Meta takes a media id as the
  header of a link button (the bot sends a link only); how Meta answers a
  send to an id it has retired (the stand-in refuses it, as its own choice).

### Built ahead, because they need no approval (30-Nov-2026)

| File | What it is |
|---|---|
| `scripts/wa-register-number.js` | The one call that registers the real number with its 6-digit PIN (section 16, work B2 of the set-up script). A dry run by default: it reads the number's state from Meta and says what `--commit` would do. A number that already reads CONNECTED is left alone. With `--commit` it makes one call and never a second: when no clear answer comes back it says UNCLEAR and to read the state first, because the PIN may already be set and Meta allows 10 tries in 72 hours. The PIN comes from the Railway variable only. An argument with digits in it stops the script before anything is called and is not printed back. Neither the PIN nor the token is ever printed. Not run: there is no production number yet. 22 tests, against the stand-in. |
| `test/characterization/supplyNoticesLinkedCustomer.test.js` | What a linked customer on Telegram is told today, word for word, at each of the seven notices a supply request can send: Dispatch confirmed, Dispatch rejected, approved and assigned, the supplier declined, the supplier accepted, an admin rejected, a failure. One request with one decline is five messages, each naming a member of staff, and the rejection card names the store. This is the pin that section 9 requires before `approvalEvents.js` is touched (D13 item 5); the customer wording of step 10 will change these lines on purpose, in the same commit as this test. |
