# EXS-1 — the employee's expense list, pasted as it is

**Status: PROPOSAL, second version (30-Dec-2026), after an independent review. Nothing is built.
The owner: "No implementation before final sign-off."** Three questions are asked of him (§11); the
build starts only on his word.

Every figure, name and purpose in this file is made up: the repository is public.

## 1. What the owner asked (30-Dec-2026)

> "I am taking the entry in this format from all my employees who maintain the ledger of their expenses
> throughout the day, and they post at the end of the day. … it contains the expenses in plus and minus
> contains the payment which I have made to them, with the purpose written inside the bracket, or it
> cannot be inside that. … I want you to take this entry directly on the bot from the employees and then
> convert it into a properly formatted display of expenses and the amount, with a final review made by
> the employee directly before he submits. Once he submits, it comes to me or the admin to approve. The
> bot will do all the calculation and reconciliation of the value once I tap on submit. It goes to the
> financier, who releases the money and makes the payment physically, as of what we already have in the
> bot. Then the financier pushes back the feedback that the payment is done or rejected. Once this final
> chain of process gets completed, it will log append this detail into my database of employees. Let me
> know your proposed layout before implementation. You can go ahead and break the complete process into
> smaller chunks, into two parts. Let me know in case of any doubt. No implementation before final
> sign-off."

The sample he sent is a text copied out of a calculator-tape app (most likely CalcTape, by schoettler
Software; not confirmed): one entry a line, `+ 1,200.00 (bus to market)` for money the employee spent,
`- 3,000.00 ( Send from boss)` for money the owner already gave him, the purpose in brackets, then a
row of `=` and the tape's own total `+ 6,300.00`. Spent, minus received, is what the company still owes
him. The sign and the amount fill a fixed field of 12 characters on every line, so it is an app's
export, not typing. His own sample names three different days inside its purposes and has the owner's
payment in the middle: tapes run over several days.

## 2. What exists today (four readers, then four critics with a second reader each; all offline)

- **Money out has ONE pipeline: 💳 Payments** (`request_payment`; `src/flows/paymentFlow.js`,
  `src/services/paymentService.js`, `paymentCards.js`). A person registers his bank account once (two
  admins), then asks: account → ONE amount in whole naira → ONE reason of 3 to 120 characters →
  optional bill → `✅ Submit for approval`. Two admins approve (an admin's own request: one other
  admin; decided only in `src/risk/evaluate.js`); the last approver is asked the paying account when
  two or more are listed; the finance seat gets the card with `✔ Mark Done` / `✖ Decline`; the
  requester and both approvers get `💸 Paid …` or `✖ Payment declined …`. An id that approved can never
  pay (BUSINESS_RULES 13). Record: the `PaymentRequests` row (A to T), the ApprovalQueue row, Postgres
  `payment_reasons` / `payment_events`.
- **Not there:** a reader for a pasted list; line items on a payment; netting of money already
  received; a cash payee; any per-employee money record (the Users sheet has no money column).
- **💸 Office Expense** (`record_office_expense`, `ofex:`) is the OFFICE cash book per branch: items
  typed one at a time, two admins, no finance step, nobody is paid back. It does not carry this
  feature and is not changed.
- **A pasted tape today** gets the chips card from an employee or an admin, and "Tap My Collection"
  with the menu from a marketer or salesman. Inside another flow's typed step it is taken as that
  step's answer. No amount reader of today accepts a leading sign or keeps two decimals
  (`paymentService.validateAmount('1.000,00')` answers 1).
- **Typed text already reaches the Payments door**: while a `payment_flow` session is open the
  controller hands every typed message to `paymentFlow.handleText`, whole (trimmed only, never split),
  for an employee, an admin and a field role (`telegramController.js` 3966-3970 and 4136-4142; run
  offline for all three). And every `pay:` button is routed to the payment flow. **So a paste step
  behind a button inside 💳 Payments needs no line in the main controller.**
- **Extra fields on a payment request survive every step**: a `request_payment` carrying a list of 40
  lines went through the real gate, both approvals, the paying-account question, the finance card and
  Mark Done with no code change, and the lines were whole on the ApprovalQueue row at every step.
- **Rules that apply:** 13 (every financial action is dual-admin; self only; an account is registered
  once and then only picked; approved is not paid; four eyes; every payment carries a reason; a bill
  is offered), 1c (money only against an active Users row), 20 (a typed line is read by local code
  only, a tap is still required, a line that cannot be read is never guessed at), 21 (every request
  through `approvalGate.raise`; the payment duplicate key is account + name + amount while one is
  open; salary only by its chip, once a month; "a door refuses only once the owner has ruled for it"),
  17 (expense figures print the naira sign through `money.expense`), 10 and scope rule 5b (a finished
  business record lives on a Google Sheet; logs in Postgres; derived figures at read time).

## 3. The design in one paragraph

The list rides the existing payment request. Behind one new button in 💳 Payments the employee pastes
his list; the bot reads it with local code, shows ONE check card, and his `✅ Submit for approval`
raises ONE `request_payment` for the net amount with the lines on the request (`actionJSON.list`).
Everything after that is today's chain, unchanged: the admins, the paying account, the finance card,
Mark Done or Decline, the notices. When finance marks it paid, the lines are written to a new tab, one
row a line, in the same write as the "paid" status.

**Why this carrier.** No new place can release money: self only, the registered account, the number
of admins, four eyes and the finance seat are inherited. No new action code, and no change to
`src/controllers/telegramController.js`, `src/risk/evaluate.js` or `src/events/approvalEvents.js`. A
request type of its own would give one source for the amount and its own duplicate rule, but would
have to rebuild the paying-account step, the finance card dispatch, the inbox group and the reject
clean-up, and would need the risk file.

**Its three limits (said to the owner):** a list with nothing to pay cannot be sent (a payment must be
above zero); one admin instead of two only through the approval rules file; an admin cannot strike a
single line.

## 4. Words

To the owner: **expense list**. On screens: the button `🧮 Send my expenses`, the employee's card
`🧮 My expenses`, the admins' card `🧮 <name>'s expenses`. Never "sheet" (to staff a sheet is a
spreadsheet file, and the Google Sheet is never mentioned to them), "tape", "ledger" or "claim" on a
screen, and never a bare "Expenses" on a card an admin approves (admins already get `💸 Office
expenses` cards). Where a payment shows one reason, the bot writes `Expenses · 16 lines` (plain words,
no sign in front: the finance card puts its own sign there).

## 5. Part 1 — from the employee's list to the approval

1. **The door.** 💳 Payments (on every person's menu) gets one new button, `🧮 Send my expenses`. It
   works only in the person's own chat with the bot. A person with no approved bank account is told so
   here, before any paste, with `🏦 Register account`. With two or more own accounts he first taps one
   (`Pay into which account?`); with one it is shown on the card. Only the person's OWN accounts are
   offered, never a contractor's.

```
🧮 Send my expenses

Copy your list from the app and paste it here.
Only what is new since the last list you sent.
[❌ Cancel]
```

2. **The paste** is read by local code (§7). A new paste replaces the card on screen.
3. **The check card**: every line, in the list's own order and numbering; a received line keeps its
   minus sign; the totals and the account stand last, just above the buttons. Drawn as plain text (a
   purpose is free text and must be shown exactly as it will be stored).

```
🧮 My expenses · 5 lines

1. ₦1,200 · bus to market
2. ₦2,500 · lunch for the loaders
3. − ₦3,000 · Send from boss
4. ₦4,100 · packing tape
5. ₦1,500 · bus back

Spent ₦9,300 − received ₦3,000
To pay you: ₦6,300 ✅ same as your total
🏦 GTBank 0123456789

Wrong? Correct it in the app and paste again.
[✅ Submit for approval]
[❌ Cancel]
```

4. **When it cannot be sent** the card says why in a few lines and offers only `❌ Cancel`; the good
   lines are not listed again:
   - a line cannot be read: `⚠️ Line 3 could not be read:` and the line as pasted;
   - the lines do not add up to the list's own total: both figures and the difference;
   - the list has no total of its own: `Copy the whole list, down to the total.`;
   - nothing to pay: `Spent ₦9,300 − received ₦12,000 / Nothing to pay you: you still hold ₦2,700. /
     Keep your list. Send it when you have spent more than you received.`;
   - it still holds lines he already sent (§8): `Lines 1 to 5 (₦6,300) are your list R-3A10, paid
     29-Dec. Send only what is new.`;
   - it does not fit one approval card (§7, size).
5. **Submit** raises one request. The receipt:

```
⏳ Sent for approval · R-4F72
5 lines · to pay you ₦6,300
Two admins approve, then finance pays. You are told at each step.
[🔔 Remind approvers] [📋 Status]
```

6. **The admins' card** (the message every other admin gets; the same card in 🛂 Approvals → 💳
   Payments, in the reminder and after 🔔 Remind approvers, all from the one builder
   `paymentCards.buildApprovalSummary`):

```
🔔 Approval required · R-4F72
From: Abdul

🧮 Abdul's expenses · 30-Dec · 5 lines
1. ₦1,200 · bus to market
2. ₦2,500 · lunch for the loaders
3. − ₦3,000 · Send from boss
4. ₦4,100 · packing tape
5. ₦1,500 · bus back
Spent ₦9,300 − received ₦3,000
To pay ₦6,300 ✅ same as his own total
🏦 GTBank 0123456789

Two admins approve.
[✅ Approve] [❌ Reject]
```

   The alternative, named to the owner: totals only with one button `🔽 Show the 5 lines`.
   The employee is told at each signature as for every payment; in 📨 My Requests, on the status card
   and on the progress cards the request reads `🧮 Expenses · to pay ₦6,300 · 5 lines` (the
   one-liner of `approvalRegistry.js` reads `actionJSON.list`).
7. **From here today's chain runs by itself**: the paying-account question to the last approver, the
   finance card, Mark Done or Decline, the notices. So a list approved under Part 1 can already be
   paid.

## 6. Part 2 — from the approval to the employee record

8. **Finance** gets today's card; only the reason text is new. Finance sees the total, never the
   lines (the card is sent as the caption of a bill when there is one: 1,024 characters).

```
💳 Payment — Abdul · employee
📥 To: 0123456789 · GTBank
💰 ₦6,300
📝 Expenses · 5 lines
✅ Approved: Chidi ‖ Amina
[✔ Mark Done] [✖ Decline]
```

9. **The feedback** is today's: `💸 Paid — ₦6,300 to Abdul (employee) / 📝 Expenses · 5 lines / Paid by
   Ngozi · 30-Dec-2026, 19:10` to the employee and both approvers, or `✖ Payment declined …` with
   finance's typed reason.
10. **The record**: a new tab **`EmployeeExpenses`**, one row a line, written when finance marks the
    list paid, in the SAME all-or-nothing write as the "paid" status. Columns, in this order:
    `paid_on` (a real date) · `employee` · `kind` (spent / received) · `amount` (a plain number, kobo
    kept) · `purpose` (as typed, stored as text) · `list` (the request reference) · `line` ·
    `approved_by` · `paid_by` · `employee_id` · `payment_id`.

    | paid_on | employee | kind | amount | purpose | list | line |
    |---|---|---|---|---|---|---|
    | 30-Dec-2026 | Abdul | spent | 1200 | bus to market | R-4F72 | 1 |
    | 30-Dec-2026 | Abdul | received | 3000 | Send from boss | R-4F72 | 3 |

    A list that an admin rejected or finance declined writes nothing; it can be sent again. Totals
    per employee and per month work in Google Sheets with no code; totals per purpose do not (free
    text). The tab is read unformatted by the bot from the start.
11. **How the write is made** (review finding, major): Mark Done today is a plain write with no lock;
    two taps at the same moment both write and both send the Paid notice, and a paid payment can be
    turned into "declined" by a Decline reason typed afterwards. For a payment that carries a list,
    Mark Done and Decline run under ONE lock per payment, on a fresh read; the status cells and the
    record rows go out in ONE `sheetsClient.atomicWrite`, each row carrying the payment id and its
    line number as its mark; a second tap finds the mark and writes nothing; after an unclear answer
    the mark is read back; a payment found paid with no rows gets them at the next look (the repair,
    which also back-fills lists paid between Part 1 and Part 2). A decline is refused unless the row
    is still approved.
12. **One more line on the admins' card, only when there is something**: `💳 Also paid to him in the
    bot since his last list: ₦5,000 · 28-Dec · "advance for market"` (payments marked paid for that
    person that are neither a salary nor an earlier list; worked out once at Submit and kept on the
    request, so every copy shows the same).

## 7. How a list is read (local code, nothing guessed)

A new pure reader (its own file and tests); `paymentService.validateAmount` is never used on a line.

- **A line** is a sign, an amount and a purpose. Signs: `+` and every form of the minus sign (hyphen,
  the real minus U+2212, en and em dash, the full-width forms). Any run of spaces, tabs and
  non-breaking spaces; invisible characters removed; Windows line ends; blank lines passed over.
- **The amount** has ONE form: digits, optional commas in groups of exactly three, an optional point
  with one or two decimals; `₦`, `NGN` or `N` may stand in front; it ends at a space, a bracket or the
  end of the line; at most 100,000,000. `1.000,00`, `1 000,00`, `2k`, `1,000/-` are named, not read.
  The amount is always the first figure after the sign.
- **The purpose** stands in round or square brackets, or without brackets. Every line needs one (as
  every payment needs a reason, rule 13): a line without is named. Without brackets, a purpose that
  starts with a figure or holds a second figure standing alone is named (`+ 2 bags @ 500` must never
  read as ₦2): "write the purpose in brackets". Inside brackets anything is allowed.
- **The total is required.** Only a row of three or more `=` is the rule line; the amount line after
  it is the list's own total, and the bot's sum must equal it to the kobo. A list with no total, two
  lists in one message, a subtotal that does not fit, a line of another operation (× ÷ %) and any
  other line that holds a figure are named and the list is not sent. A line with no sign and no
  figure above the first entry (a name, the word Expenses) is passed over and said.
- **Kobo.** Every amount is read into whole kobo and added as whole numbers. Lines keep their kobo
  (`₦26.88`). The amount to pay is the net rounded ONCE to the whole naira (payments are whole naira),
  and when that changed the figure both are shown: `= ₦254.25 · To pay you: ₦254 (payments are whole
  naira)`. ONE pure function gives the figure to the check card, the request, the admins' card, the
  re-check at approval, the finance card and the record; a test holds them equal on random lists.
- **Salary.** A line whose purpose reads as a salary is named: `Line 4 is a salary: ask for it with
  💼 Salary.` (rule 21: salary only by its chip, once a month).
- **Size.** Submit is offered only when the admins' card, as it will be sent, fits 3,300 shown
  characters (the house margin under Telegram's 4,096; about 40 lines of ordinary length; a card over
  the limit reaches no admin today). One purpose is at most 60 characters. Above the limit: `This list
  has 57 lines. One list takes about 40, so that an admin can read every line. Send it as two lists,
  each with its own total.` The not-read list on a card is capped at 10 lines with a count, and an
  echoed line is cut.
- **Markdown.** Purposes are printed with no parse mode on the flow's own cards (`Tp_29Dec` is refused
  by Telegram as Markdown and `house_29_Dec` is silently changed); the admins' message already escapes
  everything. Tested with `test/helpers/telegramMarkdown.strict(bot)` and a purpose holding `_ * [` and
  a backtick.
- **Inside the payment flow's other typed steps** (amount, reason, decline reason) a text that reads
  as a list is refused with one line and the step stays.

## 8. The same lines twice

- **The list's own duplicate rule** (amends rule 21 for lists; the owner's word): today's payment key
  (account + name + amount) would refuse a second list with the same total while the first is unpaid,
  and tell the employee to "ask an admin to raise it", which no admin can do. For a request that
  carries a list the LINES decide: sign, whole kobo, purpose with spaces collapsed and letter case
  ignored, in order, plus the person; never the pasted text, never the total alone. A request is told
  to be a list by `actionJSON.list`, never by its reason text. Between a list and a plain payment of
  the same amount into the same account the old key stays as a flag for the admins.
- **A list that still holds a list he already sent** is refused on his own card: when all the lines
  of an earlier list of his (waiting, approved or paid within `EXPENSE_LIST_REPEAT_DAYS`, 30; 0 =
  never) stand in the new list in the same order, the card names them with their sum. For an earlier
  list of one or two lines only the very same list again is refused. Rejected and declined lists do
  not count: they must be sendable again. Read from the earlier requests, not from the record tab.
- **An honest identical day** (the same three lines as yesterday, no day in the purposes) is refused
  the same way; the card says: `If these are new, write the day in the bracket (bus 30Dec) and paste
  again.`
- **Not caught:** a line respelled on purpose; a single old line left among new ones. The admins see
  every line.
- **This rests on question 1** (§11): a new tape after each list sent. If the owner's staff keep ONE
  running tape and write his payments as minus lines, the bot must instead recognise the lines it
  already holds, by position, and work out only the rest: a larger build, and the list's own total
  then proves less.

## 9. Checks on the amount

One sheet has three copies of its figure (the lines, the request, cell G of the PaymentRequests row),
and today the approval trusts cell G: with that cell edited by hand between the two approvals the
request went through and the finance card showed the edited figure. For a request with a list: the
`request_payment` branch of `inventoryService.executeApprovedAction` (not an ask-first file) adds the
lines again at the last approval and refuses when the sum differs from the request's amount or from
cell G; Mark Done does the same before its write. A refusal at approval is shown under the generic
`⚠️ Approved but execution failed:` line of `approvalEvents.js` (not changed) and the request stays
waiting.

## 10. Who, and what must be set up

- **Who can send a list:** every active person with an approved bank account of his own. Marketers
  and salesmen too (their typed text reaches an open Payments door). An admin's own list needs one
  other admin; an admin who is only on the Railway list, with no Users row, cannot register an account
  and so cannot send a list. A finance person's own list is approved by the admins and then marked
  paid by himself (today's rule for every payment).
- **People per list:** the employee, two admins, and a person who approved neither to pay.
- **Before staff start (the owner):** each employee registers his bank account once (💳 Payments → 🏦
  Register account; two admins approve); the finance phone is an id that never approves (Railway
  `FINANCE_IDS`; until then any admin who signed neither approval can pay); every employee starts a
  new tape on the first day, and older amounts are settled as today; amount columns on PaymentRequests
  keep a plain number format.
- **Not built in:** a bill photo with a list (rule 13 offers one on a payment; said to the owner); a
  reason on an admin's Reject (none exists for any request; the admin tells the employee what to
  change); taking a list back after Submit; cash.

## 11. Asked of the owner (30-Dec-2026)

1. **After a list is sent**: a new tape (recommended; the bot then refuses a list that still holds
   lines he already sent), or one running tape with his payments as minus lines (a larger build)?
2. **One admin or two?** He wrote "me or the admin". Recommended: two, his rule for all money
   (15-Nov-2026). One means a change in `src/risk/evaluate.js` and to rule 13.
3. **The record**: the new tab `EmployeeExpenses`. Yes?

**Stated to him as defaults ("unless you say otherwise"):** one way in (the button; a paste with no
button first is possible later and needs the main controller, a sentence of rule 20 and, for field
roles, of the view-only rule); every line needs a purpose; paid into the registered bank account;
the whole list is approved or rejected; nothing to pay = not sent; no bill photo; a salary line is not
taken; about 40 lines, kobo kept on the lines and the amount paid rounded to the naira; 💸 Request
payment and Office Expense unchanged; the admins' card lists every line.

## 12. Cost

| | Part 1 | Part 2 |
|---|---|---|
| New files | the pure reader; the list step of the door; tests | the record's repository; tests |
| Existing files (none is ask-first) | `paymentFlow.js` (the button, the paste step, `payloadOf` carries the list, the first admins' message is built from the stored request); `paymentCards.js` (the lines on the admins' card); `approvalRegistry.js` + `paymentService.js` (the list's own duplicate key, the one-liner); `inventoryService.js` (the re-check at approval) | `paymentFlow.js` + `paymentRequestsRepository.js` (Mark Done and Decline under one lock, one write); `schemaMapper.js` (the tab) |
| Needs the owner's yes | the change to rule 21 for lists | the new tab |
| Not touched | `telegramController.js`, `risk/evaluate.js`, `approvalEvents.js`, every existing sheet | the same |
| Settings | `EXPENSE_LIST_ENABLED` (1; 0 = the button is not drawn), `EXPENSE_LIST_REPEAT_DAYS` (30); each needs a default, a class in `settingsBlankCells.test.js` and a row in the toggles table; an unreadable Settings sheet reads the default | none |

New files print money through `money.expense` and hold no literal naira sign (smoke S-CUR); the
callbacks live under `pay:` and are added to the callback registry in CLAUDE.md.

## 13. Older faults met on the way (live today, not part of this build unless said)

1. **Mark Done has no lock**: two taps at the same moment write twice and send two Paid notices (no
   money moves). Closed for lists by §6 point 11; the same lock should cover every payment.
2. **A paid payment can be turned into "declined"**: one finance seat taps Decline, another marks it
   done, the first then types his reason: the row reads declined and can be raised and paid again.
   Needs two finance people at the same moment. Closed by the same lock.
3. **A supply request's reject or decline reason has no expiry** (`approvalEvents.pendingReason`, in
   memory until a restart): after ❌ Reject at the Dispatch step, or a supplier's Decline, the NEXT
   text that person types, whenever, is taken as the reason and the request is rejected. Ask-first
   file.
4. **A payment that finance declined reads "Approved"** in 📨 My Requests and on its status card; only
   the Payments hub's own list says declined.
5. **An approval card over 4,096 characters reaches no admin** while the requester reads "Sent for
   approval" and 🔔 Remind approvers answers "Reminder sent" (the send result is never read).
6. **Money cells are read back as shown**: with a thousands format on PaymentRequests column G,
   17,600 would read as 17. Whether the live column carries such a format was not checked.
7. **The Payments door and the typed customer line act in a group chat** when used there.

## 14. How this was checked, and what was not

- Four readers mapped the existing code. The first draft was attacked by four critics (the code
  claims, the tape format with a prototype reader and 90 variants, the money logic, the owner's eyes),
  each finding re-read by a second reader: 60 findings, none refuted (49 confirmed, 11 in part), and 20
  further points from the second readers. None overturned the carrier; they changed: one way in
  instead of two, the total made compulsory, the amount checked again at approval and at payment, the
  record written in the same write as "paid", the list's own duplicate rule, and a list that holds
  already-sent lines refused instead of marked.
- **This second version has not been attacked again.** Before any code the build plan is.
- Nothing ran on a phone, on live Telegram, on the live sheet or the live database; the live sheets
  and the Railway variables were not read (who the finance seat is, which employees have an account).
- The tape app's text export is known from ONE sample; its manual pages could not be opened from the
  build machine. Three more real pastes (another phone, an iPhone if any, one with a subtotal or a
  note line) would test the reader on real lists before the build.
