# WA-1 — customers and marketers on WhatsApp

**Status: PLAN for final sign-off, 29-Nov-2026. Nothing is built.**
This replaces the plan of 23-Nov-2026 in this file. What changed is listed in
section 16.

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

One menu tile of 93 moves, with the two messages that follow it.

| Moves to WhatsApp | Stays on Telegram |
|---|---|
| A customer or marketer being recognised | Allocating designs and quantities to them |
| My Collection: designs, pictures, shades | Dispatch review, admin approval and supplier acceptance of every request, including those raised on WhatsApp |
| Taking the order: "Request this shade", "Take ALL" | Every sale, the approval wizard, the creation of the invoice |
| The answer to a request, in customer wording | Stock, transfers, returns, audits, payments, finance, tasks, attendance, staff administration, CRM, reports, backup |
| The invoice sent to the customer (stage 4) | Confirming which customer a WhatsApp number belongs to |
| | A staff marketer's own tiles: Add Prospect, Payments, My Requests (decision D2) |

Not in this plan, on either app: the supply notice, My Supplies, the
infographic, reminders, broadcasts about new designs.

Business Rules section 16 holds on both apps: a customer or marketer sees no
price, no stock figure, no store name and no staff name.

## 2. The integration

Meta's WhatsApp Cloud API, connected directly to the bot. No provider in
between (Twilio adds USD 0.005 to every message each way, 360dialog EUR 49 a
month per number), and no unofficial library (ruled out in August: it risks a
ban).

| Piece | State today |
|---|---|
| Sending an approved template through Meta | Built in August (`src/integrations/messaging/metaWhatsApp.js`), asleep |
| A one-time code over WhatsApp for the customer's web ledger | Built (`src/services/channelGateway.js`), needs its own two variables |
| Receiving a message, free-form replies, buttons, lists, pictures | Not built. This is the main work. |
| Recognising a customer or marketer by phone | Not built |

## 3. Stages and time

Build time is working days of sessions like every feature so far.

| Stage | What | Build time | Waits on |
|---|---|---|---|
| 0 | Meta set-up, Part A of the script | 1 to 2 hours of the owner's | The owner's login and the company papers |
| 1 | The foundation (section 3a) | 5 days | Stage 0 and the sign-off of section 12 |
| 2 | The customer's and the marketer's screens, the pictures, the answer in customer wording (section 3b) | 3 days | Stage 1 |
| 3 | Pilot: one customer and one marketer on the real number | 5 to 7 days of real use, about 1.5 days of fixes | The new SIM, Part B of the script, two approved templates |
| 4 | The invoice on the customer's WhatsApp (section 11) | 2 days | Stage 3 passing, one more approved template |
| 5 | Release to every customer and marketer, with a one-page guide for staff on linking | 1 day | The owner's go |

About 12.5 working days of build. About four to five weeks elapsed if the
owner's items arrive promptly.

Meta's business verification runs alongside and does not block the pilot or
the first customers. An unverified business may write first to 250 new people
in 24 hours and hold two numbers; replies to a customer who wrote do not
count. Verification raises the cap on numbers to 20 at once. It makes the
business eligible for 2,000 people: Meta then looks at message quality and
approves or denies the rise. Meta states "as little as 10 minutes and as long
as 14 business days" for the verification itself; forum posts this month
report longer.

### 3a. Stage 1 in detail

| Part | Days |
|---|---|
| The address Meta calls: the handshake, the signature check on the raw body, an answer within a quarter of a second, each message handled once even when Meta sends it twice, delivery reports recorded | 1 |
| The sender: text, picture, file, three buttons, a list, a template. One message at a time per person, the next after the one before is reported sent, and a wait when Meta's one-message-in-six-seconds limit is reached | 1 |
| Recognising a person: the WhatsApp account rows, the phone match against Customers and Marketers, the admins' link card on Telegram, unlink, allocations that follow the customer (section 7) | 1.5 |
| Consent, STOP and START, the pilot switch, the 24-hour window, the monthly cap | 0.5 |
| The database tables and the tap log (section 7) | 0.5 |
| A stand-in for Meta's API so every test runs with no real credentials, and the tests | 0.5 |

### 3b. Stage 2 in detail

| Part | Days |
|---|---|
| One shared service for "what this person may see", used by Telegram and WhatsApp | 0.5 |
| The screens of section 4, with their empty, already-requested and fully-supplied states, and old buttons checked again when tapped | 1.5 |
| The picture bridge: a stored catalogue or shade picture is fetched once, uploaded to Meta and reused for 30 days | 0.5 |
| The answer through one router, in customer wording on both apps. Staff cards say the request came by WhatsApp | 0.5 |

Offline tests cover the logic. Receiving messages and sending pictures can
only be proven on the live platform, so the pilot will bring fixes.

## 4. What the customer and the marketer see

Every step is a new message. WhatsApp cannot redraw a card in place. The
screens are the same for a customer and for a marketer.

**1. The person writes anything.**

```
Hello Amib International.
Messages here are from AtFactoryPrice about your supplies.
Reply STOP at any time to end them.

[My Collection]
```

The second and third lines appear on the first contact only.

**2. My Collection.** A list of ten rows: nine designs and "More designs".

```
Your collection · 14 designs
Supplied to you / allocated to you, in bales.

[Choose a design]
   202/201 (28B / 48B)
   9006 (12B / 20B)
   …
   More designs
```

**3. A design.** The catalogue picture, then a list of its shades. With three
shades or fewer the shades are buttons under the picture, in one message.

```
[picture]  202/201

202/201 · choose a shade
[Choose a shade]
   Shade 3 (2B / 4B)      Navy Blue
   Shade 5 (1B / 2B)      Black
   Take ALL
   Back to designs
```

**4. A shade.** The garment picture with three buttons.

```
[picture]  202/201 · 3 - Navy Blue (2B / 4B)

[Request this shade]  [Full picture]  [Back]
```

**5. After the request.** The order is for what is left of the allocation, as
on Telegram today. Nothing is typed.

```
Request sent. Your admin will confirm supply.

[My Collection]
```

**6. The answer.** One message per request, in customer wording, when an admin
approves or anyone rejects. Nothing is sent at the Dispatch step or when the
supplier accepts.

```
Your request for 202/201 · 3 - Navy Blue is confirmed. We will supply it shortly.
```

**7. The invoice (stage 4).**

```
[PDF]  INV-2611-014.pdf
Your invoice INV-2611-014 from AtFactoryPrice.

[View online]
```

**Other replies.**

| The person | The bot |
|---|---|
| Sends a voice note, a picture or a file | "I can read text and taps here. For anything else please call your sales contact." At most once in ten minutes. |
| Is not known yet | "Thank you. This number serves AtFactoryPrice customers. Your message has been passed to our team." Once in 24 hours. Admins get the link card. |
| Writes STOP | "You will get no more messages here. Write START to come back." Nothing further is sent, paid or free. |
| Taps a button on an old message | The request is checked again as if tapped now. An order already open answers "You already have an open request for this." |

Not used: Meta's picture-card row (2 to 10 cards, each a picture, 160
characters and a button), which could show every shade of a design in one
message. Meta's pages disagree on what it is: its documentation files it with
ordinary replies, and its pricing page lists it as a marketing template, which
costs about eight times as much for Nigeria. It may be tried in the pilot only
by sending one and reading the price category Meta reports for it.

## 5. What cannot be the same

Read on Meta's own pages on 29-Nov-2026 and re-read by an independent
checker.

| On Telegram today | On WhatsApp |
|---|---|
| One card that redraws in place | Every step is a new message. Meta offers no call to edit or delete a sent message. |
| Up to 24 design chips on one card | A list of 10 rows in total |
| Shade chips directly under the picture | A list carries no picture. A picture carries at most 3 buttons. So: the picture, then the list. |
| Long chip labels | 24 characters a row with 72 on a second line, 20 a button |
| Pop-up notes | Ordinary messages |
| The bot removes its old cards | Old messages stay. Old buttons are checked again when tapped. |
| Catalogue pages as one album | One picture per message |
| Messages as fast as the bot likes | To one person: one message every 6 seconds on average. A burst of up to 45 is allowed and then paid back by waiting. The order of two messages sent together is not guaranteed. |
| Free, unlimited messages | Per delivered message. See section 10. |
| The bot may write at any time | Free-form messages only within 24 hours of the person's last message. After that only a pre-approved template. Meta decides on a template within 24 hours. |
| A person is a Telegram id | A phone number, and since April 2026 also Meta's business-scoped id. A person who takes a WhatsApp username can arrive with the id alone. |

Only on WhatsApp: the bot may write first to a customer who agreed, a
delivery report for every message (sent, delivered, read, failed), and a
business profile with name, logo and address.

## 6. How a person is recognised

1. The person writes to the number. A bill, a QR code or a staff message
   carries the link `wa.me/<number>?text=Hi`.
2. The bot looks the phone number up: the Customers sheet (column C), then the
   Marketers sheet (column C). Numbers are compared in one normal form
   (`src/utils/phone.js`).
3. Admins get a card on Telegram: `WhatsApp +234 806 256 2752 wrote "Hi" ·
   matches Amib International by phone` with `Link to Amib International` ·
   `Another customer` · `A marketer` · `Ignore`. One card per number in 24
   hours.
4. One tap links the account. If the person wrote less than 24 hours ago the
   greeting goes at once; later it goes as the `collection_ready` template.

A person who hides their number behind a WhatsApp username arrives with Meta's
business-scoped id and no number. The bot stores that id and asks for the
number with Meta's "share your contact" button. Meta makes a new id when the
person changes phone number, so a changed number is linked again.

Only a customer or a marketer exists on WhatsApp. A staff member who writes to
the number is told the number serves customers, unless an admin links that
number as a marketer.

## 7. Storage

**One sheet change, for sign-off.** The identity register (the PendingUsers
sheet) gains two last columns. No existing column moves.

| Column | Name | Holds |
|---|---|---|
| P | `whatsapp_number` | The WhatsApp phone number of the account |
| Q | `whatsapp_user_id` | Meta's business-scoped id of the account |

A WhatsApp account is its own row. Its first column, which holds a Telegram id
on every row today, holds `wa:` followed by the phone number in digits (or by
Meta's id when no number is known). That value is the account's id everywhere
the bot stores "who": the approval queue, the allocation sheet, the logs. It
can never equal a Telegram id, so a message meant for WhatsApp can never reach
a Telegram chat by mistake. This follows the ruling of 14-Aug-2026: identity
in one sheet, a new column for a new attribute.

**Allocations follow the customer, not the account.** Today an allocation row
is keyed on the Telegram id of the linked account
(`myProductsService.buildFor`). A customer linked on both apps would see
nothing on WhatsApp. The rule: accounts linked to the same customer, or to the
same marketer, share one allocation, stored under the account that was linked
first. The allocation page shows one line per customer. The one-open-request
check works on the same basis, so the same order cannot be raised once from
each app. No sheet change.

**In the Railway database** (logs and event trails never go to a sheet),
migration 006:

| Table | Holds |
|---|---|
| `wa_messages` | Each message received and sent: time, direction, kind, Meta's id, delivery status, whether it was a template. No message text beyond the button tapped. It gives the 24-hour window, the once-only handling and the month's count. |
| `wa_consent_events` | First contact, STOP, START, with the time |
| `wa_media` | Which Meta media id stands for which stored picture, and when it expires |
| `usage_events` (exists) | Every tap, role `customer` or `marketer`, channel `whatsapp` |

## 8. Code

| New | Role |
|---|---|
| `src/controllers/whatsappController.js` | The address Meta calls: the handshake, the signature check, one message in |
| `src/services/whatsapp/` | Sender, identity, consent, the window, the cap, the picture bridge |
| `src/flows/customerCollectionWa.js` | The screens of section 4 |
| `src/services/customerCollection.js` | What a person may see, shared by Telegram and WhatsApp |
| `src/services/customerNotices.js` | The answer and the invoice message, in customer wording, for either app |
| `server.js` | Three routes (`GET` and `POST /wa/webhook`, `GET /privacy`), and the raw body kept for the signature check on that address only |
| Migration 006 | The three tables |

**Ask-first files this plan touches, for sign-off:**

| File | Change |
|---|---|
| `src/events/approvalEvents.js` | `notifyEmployee`, the one function every notice to a requester passes through (17 call sites), asks first whether the requester is a linked customer or marketer. If so the notice goes through `customerNotices`: customer wording, one message per decision, on the person's own app. This also closes the gap found on 20-Nov (an admin's name and a store name on a linked customer's rejection). Stage 4 adds one chip after the invoice is delivered to staff. |
| `src/controllers/telegramController.js` | One block: the admins' link card for a WhatsApp account (`wal:` taps) |
| `src/services/schemaMapper.js` | The two header cells |

Other files changed, not ask-first: `myProductsService.js` and
`linkedSupplyService.js` (allocations and the open-request check by customer),
`apiController.js` (the allocation page lists one line per customer),
`pendingUsersRepository.js` (the two columns), `pendingUsersFlow.js` (the
Pending Users list leaves WhatsApp accounts to their own card),
`approvalCards.js` (a request raised on WhatsApp says so), `usageTracker.js`
(roles `customer` and `marketer`), `src/config/index.js` (three variables).

No new action code. An order is the existing `supply_request`. A WhatsApp
account never becomes staff: `auth.isAllowed` stays false for it, as for a
linked Telegram account today.

## 9. Switches and keys

Settings sheet:

| Key | Default | Meaning |
|---|---|---|
| `WHATSAPP_CUSTOMER_ENABLED` | 0 | 1 = the bot answers on WhatsApp |
| `WHATSAPP_PILOT_NUMBERS` | blank | While set, only these numbers are answered. Blank with the switch on = every linked customer and marketer. |
| `WHATSAPP_MONTHLY_CAP_MESSAGES` | 4000 | Delivered messages in a calendar month after which the bot stops answering browsing and tells every admin. About USD 20 at today's rate. 0 = no cap. |
| `INVOICE_WA_SEND` | 0 | Stage 4. 0 = no invoice goes to WhatsApp. 1 = the approving admin is offered one tap. 2 = sent automatically at approval. |

Railway variables (values typed by the owner, never in chat):

| Variable | What |
|---|---|
| `WHATSAPP_META_ACCESS_TOKEN` | The permanent token (name exists in the code) |
| `WHATSAPP_META_PHONE_NUMBER_ID` | The number's id (name exists in the code) |
| `WHATSAPP_META_WABA_ID` | The WhatsApp Business Account id (Meta now calls it the Messaging account) |
| `WHATSAPP_META_APP_SECRET` | Proves a message really came from Meta |
| `WHATSAPP_META_VERIFY_TOKEN` | A word chosen by the owner, typed in Meta and in Railway |

`WHATSAPP_PROVIDER` stays unset until the build ships, so nothing wakes early.

## 10. Cost

Meta's own rate card, effective 1-Oct-2026, for a recipient in Nigeria, in US
dollars per delivered message. Meta bills in a currency chosen when the
account is created. Naira is not offered, so dollars are the practical choice
and the card must be able to pay in dollars. The rates are before tax:
Nigerian VAT of 7.5% may be added (not confirmed).

| Kind of message | Rate | When |
|---|---|---|
| A free-form reply (Meta's "service" message) | 0.0067 | Each one after the first 1,000 a month on the number. The first 1,000 are free. |
| A utility template (an answer, an invoice) | 0.0067 | Every one, inside or outside the 24 hours |
| A marketing template (a broadcast) | 0.0516 | Every one. Not in this plan. |
| A message the customer sends | 0 | |

Until 30-Sep-2026 free-form replies were free without limit. Meta's marketing
site still says so; its dated pricing page and its rate card say otherwise,
and the plan follows those.

One visit that ends in an order is about 7 messages from the bot. Taking 10
messages a visit:

| Visits a month | Bot messages | Charged | Cost a month |
|---|---|---|---|
| 100 | 1,000 | 0 | 0 |
| 300 | 3,000 | 2,000 | USD 13.40 |
| 1,000 | 10,000 | 9,000 | USD 60.30 |

An answer or an invoice sent as a template adds USD 0.0067 each: 200 a month
is USD 1.34.

Nothing else is charged: Meta has no set-up or monthly fee, the number is the
company's own SIM, Railway is unchanged, and Telegram stays free. Without a
payment method on the account Meta stops delivering free-form replies once the
free 1,000 are used.

Meta's terms allow a rate increase from the first day of the month after it is
published. None was published on 29-Nov-2026. Re-read the pricing page in
December and again before the release.

## 11. The invoice on WhatsApp (stage 4)

Today `invoiceService.deliver` sends the PDF to the approving admin and to the
staff member who raised the sale, with the line "Forward this PDF (or the
link) to the customer on WhatsApp." (`approvalEvents.js`, after a sale is
approved).

Stage 4 adds, under that message, the chip `Send to <customer> on WhatsApp`.
It appears only when the sale's customer has a linked WhatsApp account that
has not written STOP. One tap shows the number and asks once; the second tap
sends the PDF and the live link `/i/<token>` to the customer:

- within 24 hours of the customer's last message: an ordinary file message;
- later: the `invoice_ready` template, whose header is the PDF.

What is sent is the customer copy that exists today, unchanged: the entered
figures times the frozen factor (section 17 of the Business Rules), the bank
without the account (BANK-4b). No figure is printed in the message itself.
The send is recorded in `wa_messages` and on the admin's card.

`INVOICE_WA_SEND` = 2 sends without the tap. That is for later: a sent
message cannot be taken back.

## 12. Decisions for sign-off

| # | Decision | Default | Why |
|---|---|---|---|
| D1 | A new number used only by the bot | Yes | Keeping a number in the app as well needs a paid provider |
| D2 | A staff marketer's Add Prospect, Payments and My Requests stay on Telegram | Yes | They are staff work, not orders |
| D3 | One number for customers and marketers | Yes | One profile, one free 1,000 |
| D4 | The order is for what is left of the allocation; no quantity is typed | Yes | The same as Telegram today |
| D5 | An admin confirms each link once | Yes | A wrong match would show one customer another's collection |
| D6 | The answer is one message, in customer wording, on both apps | Yes | Section 16: no admin name, no store name |
| D7 | The invoice goes by one tap of the approving admin, not automatically | Yes | A sent message cannot be taken back |
| D8 | The customer's Telegram screen stays until the owner retires it | Yes | Nothing is lost during the pilot |
| D9 | Display name `AtFactoryPrice` | Yes | The name on the website. Meta reviews it. |
| D10 | The bot serves a privacy page at `ops.atfactoryprice.live/privacy` | Yes | Meta asks for one and the website has none |
| D11 | A monthly cap of 4,000 delivered messages | Yes | About USD 20; one cell changes it |
| D12 | The sheet change of section 7 and the three ask-first files of section 8 | Needs a yes | Project rule |

## 13. Message templates to submit

Drafted for the owner's approval. All four are utility templates, in English.

| Name | Text |
|---|---|
| `collection_ready` | Hello {{1}}, your AtFactoryPrice collection is ready. Reply to this message to open it. |
| `supply_request_confirmed` | Hello {{1}}, your request for {{2}} is confirmed. We will supply it shortly. |
| `supply_request_declined` | Hello {{1}}, we could not confirm your request for {{2}}. Please contact us for details. |
| `invoice_ready` | Header: the invoice PDF. Body: Hello {{1}}, your invoice {{2}} from AtFactoryPrice is attached. Button: View online. |

## 14. Needed from the owner

| # | Item | Needed for | When |
|---|---|---|---|
| 1 | The answers to section 12 | The build | Now |
| 2 | The Facebook account that will own the business, with two-factor on | The Meta set-up | Now |
| 3 | The legal company name, registered address and business phone, exactly as on the documents, or the name of the file in Drive | Meta's verification | Now |
| 4 | Registration certificate, a bill or bank statement, the tax certificate. Uploaded by the owner. | Meta's verification | Now |
| 5 | The website address to give Meta, and an email on that domain | Meta's verification | Now |
| 6 | Part A of the script: 1 to 2 hours | The test number and five Railway variables | Now |
| 7 | Rough numbers: how many customers and marketers will use it, how many orders and invoices a month | Sizing the cap | Now |
| 8 | A new SIM for the bot, never used on WhatsApp | The real number | Before the pilot |
| 9 | A payment card for Meta, added on Meta's screen | Messages beyond the free 1,000 | Before the pilot |
| 10 | The profile: display name, a square logo, one line about the business, address, hours | The business profile | Before the pilot |
| 11 | Approval of the wording: the consent line, the four templates, the privacy page | Meta's template review | Before the pilot |
| 12 | The pilot people: one customer and one marketer, with their WhatsApp numbers | The pilot | Before the pilot |
| 13 | Part B of the script | Connecting Meta to the bot | After stage 2 |
| 14 | A live check on the phone at the end of each stage | The next stage | During the build |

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
is typed into the business details. D10 covers the privacy page. The name,
address and phone on the website are the website workstream, which is outside
the bot's folder.

## 15. Not verified

- Nothing in this plan has run on live WhatsApp.
- Whether the phone number on the Customers and Marketers sheets is each
  person's WhatsApp number. The live sheets were not read.
- "No call to edit or delete a sent message" rests on the absence of one in
  Meta's reference, not on a sentence that says so.
- Whether Meta's picture-card row can be sent as an ordinary reply (its pages
  disagree).
- Whether a file arrives byte for byte unchanged. The "Full picture" button
  depends on it.
- The policy and the terms do not mention messaging a business's own staff.
  It matters only for a staff member linked as a marketer.
- Card types, invoice timing and Nigerian tax on Meta's bill: its billing help
  page could not be read.
- Where the app secret, the webhook fields and the payment method sit on
  Meta's screens today. The script tells Claude to stop when a screen differs.

## 16. What changed since 23-Nov-2026

| Then | Now |
|---|---|
| Customers only | Customers and marketers, by the owner's split of 29-Nov |
| Invoices not mentioned | Stage 4 |
| Replies inside 24 hours taken as free | 1,000 a month free, then USD 0.0067 each (Meta, 1-Oct-2026). A monthly cap is added. |
| Stages 1 and 2 put at 4 to 5 days | 8 days. Added: marketers, allocations that are keyed on the account, Meta's one-message-in-six-seconds limit, delivery order, the cap, the picture bridge, a stand-in for Meta's API for the tests. |
| Verification called the slow part of release | It does not block the pilot or the first customers (250 new people a day without it) |
| Two templates | Four |
| A WhatsApp row's first column left open | It holds `wa:` and the number |

## 17. Sources

Meta, read 29-Nov-2026:
[pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing),
[messaging limits](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits),
[about the platform (rate limits)](https://developers.facebook.com/documentation/business-messaging/whatsapp/about-the-platform),
[list messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-list-messages),
[reply buttons](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-reply-buttons-messages),
[picture-card rows](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/interactive-media-carousel-messages),
[message types](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages),
[template components](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/components),
[media](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media),
[business-scoped ids](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids),
[phone numbers](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers),
[webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview),
[business verification](https://www.facebook.com/business/help/595597942906808),
[messaging policy](https://whatsappbusiness.com/policy/).
Providers: [Twilio](https://www.twilio.com/en-us/whatsapp/pricing),
[360dialog](https://360dialog.com/pricing). Telegram:
[bot FAQ](https://core.telegram.org/bots/faq).
