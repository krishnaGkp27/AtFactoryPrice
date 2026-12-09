# ATT-RPT-2 — attendance by dates and by person

**Status:** built 09-Dec-2026 on top of ATT-RPT-1 (🗓 Attendance Report); tested offline only.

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

## How it is built

- **The figures** — `src/services/attendanceReportService.js`:
  `personFigures` (pure: one person, a period, the rows, the settings, the
  clock — A1), `buildReport` (everyone), `personReport` (one person),
  `listPeople` (the picker, A4), `resolvePeriod` (`7d` · `wk` · `mo` · `lm`
  · `D<from>.<to>`). One read of Settings, Users and the Attendance sheet
  per card, each strict (A5): `settingsRepository.getAllStrict`,
  `usersRepository.getAll`, the new `attendanceRepository.getAllStrict`
  (`getAll` still answers `[]` on a failed read for its older callers).
  The audience is `attendanceService.audienceFrom(cfg, users)`, the pure
  half of `getAudience` (R3); `attendanceService.getConfigStrict` is
  `getConfig` over the strict Settings read.
- **The date range** — `src/utils/dateRange.js` holds the Sales Report's
  pure range pieces (the `D<from>.<to>` key, its parser, the range label,
  the two-tap grid over `dateCalendar.calendarRows` with the callback
  prefix as an argument). `salesReportFlow.js` calls it and exports what it
  exported; its two test files are unchanged and pass.
- **The screens** — `src/flows/attendanceReportFlow.js`, namespace
  `atd_rpt:` only (the controller already routes it; not edited). Every
  button carries the person's id and the period (A8); the calendar keeps
  its start day in the button, so no screen needs a session and a card
  tapped after a restart draws the same card. Every tap re-checks admin.
  Names and places are Markdown-escaped and never sit inside bold.

| Callback | Carries |
|---|---|
| `atd_rpt:tab:<7d\|week\|month>` | an ATT-RPT-1 card: the everyone card |
| `atd_rpt:p:<period>` | the everyone card (chips, Refresh) |
| `atd_rpt:l:<page>:<period>` | the people list, page |
| `atd_rpt:u:<id>:<period>[:<page>]` | one person's card, page of day lines |
| `atd_rpt:c:<who>:<period>` | the start-day grid; `who` = `a` (everyone) or the person's id; `period` = the card ⬅ Back returns to |
| `atd_rpt:s:<who>:<period>:dd:<ISO>` · `:dm:<YYYY-MM>` · `:noop` | start-grid cells |
| `atd_rpt:e:<who>:<period>:<from>:dd:<ISO>` · `:dm:<YYYY-MM>` · `:noop` | end-grid cells (the start day rides the button) |

The longest is the end grid's day cell, 57 bytes with a 13-digit id.

## Not done

- **No export** (the old unused `toCsv` now serialises the new shape; still
  no button) and **no per-day evidence** (a day line does not open that
  day's selfie or distance): the owner's word.
- **No holiday or leave list.** A public holiday on a working weekday
  counts as `Not marked` (R5 says why the word is not `Absent`).
- **Who was asked to mark on a past day is not recorded.** The audience is
  read as it is today: a person who changed department or left is counted
  by today's Users sheet (a leaver appears under A4 only when they marked
  in the period). The deadline and the cutoff are today's settings too.
- **Only a `present` row counts as a mark** (an empty status reads present,
  as the repository already does). Nothing writes another status today.
- **A day line on the everyone card is left out past 31 working days**
  (`Last month` always fits; a long picked range says so in one line).
- **A person's card counts from the earlier of `created_at` and their first
  mark ever** (A3, agent's reading: a mark proves they were there).
- **Today's Full View, Mark on Behalf and the admin hub's Today panel still
  count the Required Users list alone** — not touched by this change (R1).
- **The everyone card for a period that ends today shows the Today block
  for the audience only**; an admin's or leaver's mark today is named under
  `Also marked, not on the list today`.
- **Nothing has run on a real phone or sheet.**

## Owner: live check

1. Main menu → 📊 Reporting → 🗓 **Attendance Report**. The card reads
   `📊 Attendance Report` / `Last 7 days · <dates>` / `<n> working days`,
   then `📅 Today · …`, `Day by day`, `Per person`. Check that everyone
   with a department is in `Per person`, not only the Required Users list.
2. Tap `📅 Week`, `📅 Month`, `📅 Last month`: the title and the dates
   change, the tapped chip shows ✅, and `Last month` has no Today block.
3. Tap `📆 Pick dates` → `◀` to last month → tap a day → the card reads
   `From <day> — to which date? Tap a day.`, the day is shown as `[12]` and
   the days before it are dots → tap a later day. The card is titled with
   the range (`12 Nov – 03 Dec 2026`) and no chip is ticked.
4. Tap `👤 One person` → `Next ▶` if there is a second page → tap a
   person. The card reads `👤 <name> · <period>`, `✅ Marked x of y working
   days (z%)`, `⏳ Not marked n`, and, when not zero, `🕘 After 09:30: n`
   and `✍️ Marked by an admin: n`; then one line per working day
   (`Mon 03 Nov · Lagos office · 09:51 🕘`, `Tue 04 Nov · not marked`).
5. On that card tap `📅 Last month`: the same person, last month.
6. Tap `📆 Pick dates`, pick a start and an end day: you come back to the
   same person's card for that range.
7. Pick a range longer than 31 working days for one person: the day lines
   end with `page 1 of 2`; `Next ▶` shows the rest.
8. Tap `👥 Change person`: the list for the same period.
9. Before 23:30 on a working day, check that a person who has not marked
   today shows `not marked yet` on today's line and that today is not in
   their `Not marked` total.
10. On an employee's phone, 📊 Reporting does not offer 🗓 Attendance
    Report (admins only, as before).
