# ATT-RPT-2 — attendance by dates and by person

**Status:** being built 09-Dec-2026 on top of ATT-RPT-1 (🗓 Attendance Report).

## The owner's words (09-Dec-2026)

> "Right now, admin cannot check the attendance of the employees by selecting
> the date or the short chips, showing them the total. Can you go through it
> and let me know how we can bring in the date selection, as we have done
> before, if we want to check the attendance of a person from the starting to
> the ending date?"

Shown what exists, a layout and four recommendations: **"Go with all your
recommendations"**.

## What existed

🗓 Attendance Report (admins): three fixed periods (7d · Week · Month), one
card for everyone. No date picking, no single person, no past day. Its
per-employee lines counted only the manual Required Users list, while the
morning reminder, the chase and the digest address everyone with a
department: with a short or empty list the totals were short or empty.

## Locked decisions

| # | Decision |
|---|---|
| R1 | It lives inside 🗓 Attendance Report. Admins only. Read-only. No sheet change, no new Settings key, no change to the main controller. |
| R2 | **Periods:** `📅 7d` · `📅 Week` · `📅 Month` · `📅 Last month` · `📆 Pick dates`. Pick dates is the Sales Report's calendar: tap the start day, then the end day; both are included; one year back; no day in the future. |
| R3 | **Who is counted:** everyone who is asked to mark — every active employee with a department who is not an admin, plus the Required Users list (`attendanceService.getAudience`). Not the Required list alone. |
| R4 | **After the deadline** is counted and shown as `After 09:30: 3` (the time is Settings `ATTENDANCE_DEADLINE_TIME` as it is set today). It is worked out when the card is drawn; nothing is stored. |
| R5 | A working day with no mark reads **`Not marked`**, never `Absent`: leave and holidays are not recorded. |
| R6 | **`👤 One person`**: the list of people, then that person's card with totals and one line per working day. The period buttons stay on the card, so the dates change without choosing the person again. |

## Decided by the agent (the owner may change any)

| # | Decision | Why |
|---|---|---|
| A1 | ONE function works out a person's figures for a period. The card for everyone and the card for one person both print from it. | The two cards can never disagree. |
| A2 | **Today** is counted once it is marked, or once the cutoff (`ATTENDANCE_CUTOFF_TIME`) has passed. Before that its line reads `not marked yet` and it is outside the totals. | A total drawn at 08:00 must not call the day missed. |
| A3 | Working days before the day a person was added (Users `created_at`) are not counted, and the card says from which day it counts. With no readable date the whole period counts. | A new employee is not shown as missing days before they joined. |
| A4 | The list of people is everyone in R3, then anyone else who has a mark inside the period (a person who has left, an admin who marked), named as not on the list today. | A leaver's last month can still be read for the final salary. |
| A5 | When the Attendance sheet, the Users sheet or the settings cannot be read, no figure is shown: the card says so and offers 🔁 Refresh. | An unreadable sheet is never "0 days". |
| A6 | Nothing is cut in silence. One person: 31 day lines a page with `◀ Back` / `Next ▶`. Everyone: a line per day for periods of up to 31 working days, else one line says they are left out; the per-employee lines that do not fit are counted. | Telegram holds 4,096 characters a message. |
| A7 | A mark made after the deadline counts under `After 09:30` whoever made it; a mark an admin made also counts under `Marked by an admin` and carries ✍️ on its line. | The figures are literal. |
| A8 | Buttons carry the person's id and the period itself, never a position in a list. | A button on an older card cannot open another person, and still works after a restart. |
| A9 | The `Today` block is printed only when the period includes today. | A report for last month is not about today. |

## The cards

Wording is the builder's, in the house style. The facts each must carry:

**Everyone** — title with the period (`Last 7 days`, `This week`, `This month`,
`Last month`, or `12 Nov – 03 Dec 2026`), how many working days it has, the
Today block (A9), the line per day (A6), then one line per person from A1
(`🟢 Abdul — 22/26 days (85%)`), most present first. Buttons: the four period
chips (the active one ticked), `📆 Pick dates`, `👤 One person`, `🔁 Refresh`,
the way back.

**One person** (the layout the owner was shown):

```
👤 Abdul · 01 Nov – 30 Nov 2026
✅ Marked 22 of 26 working days (85%)
⏳ Not marked 4
🕘 After 09:30: 3
✍️ Marked by an admin: 2

Sat 01 Nov · Lagos office · 08:42
Mon 03 Nov · Lagos office · 09:51 🕘
Tue 04 Nov · not marked
…
[📅 7d] [📅 Week] [📅 Month] [📅 Last month]
[📆 Pick dates]  [👥 Change person]
```

A line of zero is left out (`After 09:30`, `Marked by an admin`). A day that
is not a working day is not listed unless the person marked on it (then it is
listed and named as an extra day, outside the totals).

**Pick dates** — the Sales Report's two taps: `From which date? Tap a day.`,
then `From 12 Nov 2026 — to which date? Tap a day.` with the start day marked
and the days before it inert. Opened from a person's card it returns to that
person's card.

## What does not change

The Sales Report's screens and buttons, byte for byte (its two test files
stay as they are). Marking attendance, the reminder, the chase, the admins'
notice, the settings. No mark is written, corrected or deleted here.

## Not done

Filled in at the end of the build.

## Owner: live check

Filled in at the end of the build.
