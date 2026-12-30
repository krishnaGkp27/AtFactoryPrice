# EXS-1 — the employee's expense sheet, pasted as it is

**Status: PROPOSAL ONLY (30-Dec-2026). Nothing is built. The owner: "No implementation before final
sign-off."** His answers to §7 come first, then a final proposal, then the build.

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

The sample he sent is a text copied out of a calculator-tape app (most likely CalcTape): one line per
entry, `+ 1,200.00 (bus to market)` for money the employee spent, `- 3,000.00 ( Send from boss)` for
money the owner already gave him, the purpose in brackets, then a rule of `=` and the tape's own total
`+ 6,300.00`. Read: spent, minus received, is what the company still owes the employee. (Every figure
and purpose in this file is made up: the repository is public.)

## 2. What exists today (read 30-Dec-2026, four readers, offline)

- **Money out has ONE pipeline: 💳 Payments** (`request_payment`, PAY-1 to PAY-6; `src/flows/paymentFlow.js`,
  `src/services/paymentService.js`, `paymentCards.js`). A person registers his bank account once (two
  admins), then asks: account → ONE amount (whole naira) → ONE reason of 3 to 120 characters → optional
  bill → confirm → `✅ Submit for approval`. Two admins approve (an admin's own request: one other
  admin; decided only in `src/risk/evaluate.js`); the last approver is asked the paying account when two
  or more are listed; the finance seat gets the card with `✔ Mark Done` / `✖ Decline`; the requester and
  both approvers get `💸 Paid …` or `✖ Payment declined …`. An id that approved can never pay
  (BUSINESS_RULES §13, four eyes). Record: the `PaymentRequests` row (A to T), the ApprovalQueue row,
  Postgres `payment_reasons` / `payment_events`.
- **Not there:** a reader for a pasted list; line items in a payment; netting of money already
  received; a cash payee; an expense or reimbursement type; any per-employee money record ("database of
  employees" exists only as the Users sheet, 12 columns, no money column).
- **💸 Office Expense (EXP-1, `record_office_expense`, `ofex:`)** is the OFFICE cash book per branch
  (`BranchOpsLog`): items typed one at a time, up to 20, two admins, no finance step, nobody is paid
  back, and `➕ Cash received` is saved with no approval. Its balance has the opposite sign (cash in hand
  at the office). A tape through its arithmetic reads as a negative balance. It does not carry this feature.
- **A pasted tape today** gets the chips card (`👋 I work with the chips, not sentences.`); inside
  another flow it is taken for that flow's typed answer. No amount reader accepts a leading sign, the
  real minus sign, an en dash or two decimals kept.
- **Two models to follow:** the catalogue entry door (`src/flows/catalogueEntryFlow.js`: pasted lines,
  ONE check card, `⚠️ Not read` with line number and reason, Submit sends what the card shows) and the
  typed customer line (CUS-4: a locally read line opens a filled confirm card; a tap submits).
- **Typed text already reaches the Payments door:** the controller hands a typed message to
  `paymentFlow.handleText` while a `payment_flow` session is open, for field roles too
  (`telegramController.js` 3966-3970 and 4136-4142). A step that lives inside that session needs no
  controller line.
- **Rules that apply:** §13 (every financial action is dual-admin; self only; an account is registered
  once and then only picked; approved is not paid; four eyes), §1c (money only against an active Users
  row), §20 (a typed line is read by local code only, a tap is still required, a line that cannot be read
  is never guessed at; "No typed payment line (01-Nov ruling stands)"), §17 (expense figures print with
  the naira sign through `money.expense`), §10 / scope rule 5b (a finished business record lives on a
  sheet; logs in Postgres; derived figures at read time), §21 (every request through
  `approvalGate.raise`).

## 3. Proposed design in one paragraph

The sheet rides the existing payment request. The bot reads the paste with local code, shows the
employee ONE review card, and his `✅ Submit for approval` raises ONE `request_payment` for the net
amount, with the lines on the request (`actionJSON.sheet`). Everything after that is today's chain,
unchanged: two admins, the paying account, the finance card, Mark Done or Decline, the notices. So no
new action code and no change to `src/risk/evaluate.js` or `src/events/approvalEvents.js`. When finance
marks it paid, the lines are appended to a new record sheet, one row a line.

## 4. Part 1 — from the employee's sheet to the approval

1. **Two ways in.** (a) The employee pastes the sheet into his own chat with the bot, as he does on
   WhatsApp today. (b) 💳 Payments → `🧾 Expense sheet` → paste. (a) needs about 13 lines in the main
   controller and one sentence in rule 20; (b) needs neither.
2. **The bot reads it** (local code, no AI): each line is a sign, an amount, a purpose with or without
   brackets; the rule line; the total. It adds the lines itself and compares with the total on the sheet.
3. **The review card** (the employee's final check):

```
🧾 Expense sheet · 30-Dec-2026

Spent · 4 lines
1. ₦1,200 · bus to market
2. ₦2,500 · lunch for the loaders
3. ₦4,100 · packing tape
4. ₦1,500 · bus back

Received · 1 line
1. ₦3,000 · Send from boss

Spent ₦9,300 − received ₦3,000
To be paid to you: ₦6,300
✅ Same as the total on your sheet

🏦 Into: GTBank 0123456789
[✅ Submit for approval]
[✏️ Send the sheet again] [❌ Cancel]
```

   - A line the bot cannot read is named with its number, and the sheet is not sent until it is
     corrected: nothing is guessed.
   - The lines do not add up to the sheet's own total: both figures are shown and the sheet is not sent.
   - Received is more than spent: nothing to pay, the sheet is not sent yet.
   - No registered bank account: the card says so and offers `🏦 Register account` (the existing door).
   - At most 40 lines a sheet (it must fit one approval card).
4. **Submit** raises one request; the same sheet sent twice is refused.
5. **The admins' card**: the message every other admin gets, and its copy in 🛂 Approvals → 💳 Payments:

```
🔔 Approval required · R-4F72
From: Abdul

🧾 Expense sheet · to pay ₦6,300
Spent ₦9,300 · 4 lines
1. ₦1,200 · bus to market
2. ₦2,500 · lunch for the loaders
3. ₦4,100 · packing tape
4. ₦1,500 · bus back
Received ₦3,000 · 1 line
1. ₦3,000 · Send from boss
Account: 0123456789 · GTBank
[✅ Approve] [❌ Reject]
```

   The amount is the bot's own sum of the lines, worked out again at the approval. The employee is told
   at each signature, as for every payment (`🔏 Approval 1 of 2`, `✅ Approved · 2 of 2`, `❌ Rejected by …`).

## 5. Part 2 — from the approval to the employee record

6. **Finance** gets today's card, unchanged but for the reason line (`🧾 Expense sheet · 4 lines`),
   pays outside the bot, and taps `✔ Mark Done` (with a proof screenshot if he has one) or `✖ Decline`
   with a typed reason. The employee and both approvers get `💸 Paid …` or `✖ Payment declined …`.
7. **The employee record**: a new sheet tab `EmployeeExpenses`, one row a line, appended in one write
   when finance marks the sheet paid: date paid · employee · spent or received · amount · purpose · the
   sheet's reference and date · who approved · who paid · the paying account. A declined or rejected
   sheet appends nothing: it stays in 📨 My Requests and ✅❌ Decided, and can be sent again.
8. **Repeats:** lines that were already on an earlier sheet of the same employee are marked on the
   admins' card (`⚠️ 3 lines were on his sheet R-3A10, paid 29-Dec`). Marked, not refused: "bus 1,500"
   can be true twice.

## 6. What it costs

| | Part 1 | Part 2 |
|---|---|---|
| New files | a pure tape reader, the review step, tests | the record's repository, tests |
| Existing files, not ask-first | `paymentFlow.js` (a button, the step's hand-off), `paymentCards.js` (the lines on the admins' card), `approvalRegistry.js` + `paymentService.js` (a twin key of its own for a sheet) | `paymentFlow.js` (the append where Mark Done writes), `schemaMapper.js` |
| Ask-first | the main controller, about 13 lines, ONLY for the paste with no door open; BUSINESS_RULES §20 one sentence | one new sheet tab |
| Not touched | `src/risk/evaluate.js`, `src/events/approvalEvents.js`, every existing sheet | the same |
| Settings | `EXPENSE_SHEET_ENABLED` (1; 0 = the paste is not read, the button is not drawn) | none |

## 7. Questions asked of the owner (30-Dec-2026), each with the recommendation

1. **The minus lines** are money he sent the employee outside the bot, taken as the employee wrote them
   and shown to the admins. (Recommended reading.) A sheet whose total is not above zero is not sent.
2. **After a sheet is paid:** the employee starts a new tape (recommended), or keeps one tape running?
   A running tape repeats old lines on every sheet.
3. **One admin or two:** two, as for every payment today (recommended). One would be a change of the
   approval rules.
4. **How it is paid:** into the employee's registered bank account, as today (recommended), or cash
   (new).
5. **Paste straight into the chat** with no button first (recommended; the controller lines and the
   sentence in rule 20 need his yes).
6. **The new tab `EmployeeExpenses`** for the record.

## 8. Not checked, and what follows the answers

- The live sheet was not read: who the finance seat is, how many admins there are, which employees
  already have a registered account.
- The tape app's export beyond the one sample (other separators, a heading above the tape, a percent
  or multiplication line) is not known.
- Before the final proposal: a private prototype through the real controller, and independent critics
  on the design (the twin key, the card lengths, a paste cut in two by Telegram, kobo, the rules).
