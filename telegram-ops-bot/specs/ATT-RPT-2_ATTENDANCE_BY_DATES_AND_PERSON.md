# ATT-RPT-2 — attendance by dates and by person

**Status:** built 09-Dec-2026 on top of ATT-RPT-1 (🗓 Attendance Report); the
screens redrawn 10-Dec-2026 as short cards with drill-downs (R7, at the
owner's word); tested offline only; not deployed.

## The owner's words (09-Dec-2026)

> "Right now, admin cannot check the attendance of the employees by selecting
> the date or the short chips, showing them the total. Can you go through it
> and let me know how we can bring in the date selection, as we have done
> before, if we want to check the attendance of a person from the starting to
> the ending date?"

Shown what exists, a layout and four recommendations: **"Go with all your
recommendations"**.

### 10-Dec-2026, on the first build's cards

Shown the first build (one card with a line per person and a line per day):

> "I want a proper navigation of one or two drill-downs, showing the
> candidate name on the chips. Once tapped, it will drill down and open the
> details of them. I don't want everything to be working on card, since it
> will make it tall."

> "Did you add the filter on a single screen, which will toggle the
> dates(marked details)in place, and when the person taps on the chips, it
> will open the detail for it?"

Shown the layout of R7 below, and then the same with the days as chips and
the filters as one row of icons: **"No, this doesn't look good. Please go
back to the previous layout."** So: the days are plain lines, the filters
are word chips.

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
| R3 | **Who is counted:** everyone who is asked to mark — every active employee with a department who is not an admin, plus the Required Users list (`attendanceService.getAudience`). Not the Required list alone. This follows Settings `ATTENDANCE_AUDIENCE`, as the reminder and the chase do: `departments` (the default) is the above; with `list` only the Required Users list is asked to mark, and only it is counted. |
| R4 | **After the deadline** is counted and shown as `After 09:30: 3` (the time is Settings `ATTENDANCE_DEADLINE_TIME` as it is set today). It is worked out when the card is drawn; nothing is stored. |
| R5 | A working day with no mark reads **`Not marked`**, never `Absent`: leave and holidays are not recorded. |
| R6 | **`👤 One person`**: the list of people, then that person's card with totals and one line per working day. The period buttons stay on the card, so the dates change without choosing the person again. *(10-Dec: the list of people IS the report's first card — R7.)* |
| R7 | **Short cards, one or two drill-downs (owner, 10-Dec-2026).** The report's first card is short: the people are CHIPS, each with the name and the total (`🟡 Abdul · 22/25`), eight a page. A tap opens that person's card: the totals, and FILTER chips in words (`✅ Marked · 22` · `⏳ Not marked · 3` · `🕘 After 09:30 · 5` · `✍️ By an admin · 2` · `📋 All days · 25`). A filter shows its days IN PLACE on the same card, as plain lines, twelve at a time with `Next ▶` / `◀ Back`; the same filter tapped again closes the list. No card carries a long list. The days are NOT chips, and the filters are not a row of icons (he saw that layout and refused it). |

## Decided by the agent (the owner may change any)

| # | Decision | Why |
|---|---|---|
| A1 | ONE function works out a person's figures for a period. The card for everyone and the card for one person both print from it. | The two cards can never disagree. |
| A2 | **Today** is counted once it is marked, or once the cutoff (`ATTENDANCE_CUTOFF_TIME`) has passed. Before that its line reads `not marked yet` and it is outside the totals. | A total drawn at 08:00 must not call the day missed. |
| A3 | Working days before the day a person was added (Users `created_at`) are not counted, and the card says from which day it counts. When the person has a mark older than that day, the count starts at that first mark instead (`Counted from 02 Dec 2026, their first mark.`). With no readable date the whole period counts. A person with several Users rows is read from the active row. | A new employee is not shown as missing days before they joined; a mark is never left off a card. |
| A4 | The list of people is everyone in R3, then anyone else who has a mark inside the period (a person who has left, an admin who marked), named as not on the list today. | A leaver's last month can still be read for the final salary. |
| A5 | When the Attendance sheet, the Users sheet or the settings cannot be read, no figure is shown: the card says so and offers 🔁 Refresh. | An unreadable sheet is never "0 days". |
| A6 | Nothing is cut in silence, and nothing is folded into "…and N more". People: eight chips a page. A person's days under a filter: at most twelve lines a page, fewer when the lines are long (a page ends where the message runs out of room and the rest opens the next page); a place name over 60 characters is cut with `…`. By day: eight day chips a page; one day's people twelve lines a page. Every list has `◀ Back` / `Next ▶` and says `page 1 of 3`. | R7: a card stays short. Telegram holds 4,096 characters a message. |
| A7 | A mark made after the deadline counts under `After 09:30` whoever made it; a mark an admin made also counts under `Marked by an admin` and carries ✍️ on its line. A mark whose time cell is empty or unreadable counts as marked, reads `time not recorded` on its line and is counted under `Time not recorded`, never under `After 09:30`. When a day holds two rows the earlier one is used, and a row with a readable time is preferred to one without. | The figures are literal. |
| A8 | Buttons carry the person's id and the period itself, never a position in a list. | A button on an older card cannot open another person, and still works after a restart. |
| A9 | The `Today` block is printed only when the period includes today. | A report for last month is not about today. |

## The screens (R7, 10-Dec-2026)

Two screens for the question the owner asked (report → person), and one
side door (by day). Every screen redraws the message that was tapped.

### 1. The report — `p:<period>[:<page>]`

```
📊 Attendance Report
Last month · 01 Nov – 30 Nov 2026
25 working days · 3 people

Tap a person.

[🟡 Person A · 22/25]  [🟠 Person B · 17/25]
[🟡 Person C · 10/13]
[📅 7d] [📅 Week] [📅 Month] [✅ 📅 Last month]
[📆 Pick dates]  [📅 By day]
[⬅ Back to menu]
```

- **Text.** The title (bold), the period line (`Last 7 days · 03 Dec –
  09 Dec 2026`, or the picked range alone), `<n> working day(s) · <n>
  people` (`1 person`; ` · page 1 of 2` when the chips run over a page).
  When the period includes today, one line: `📅 Today · Wed 09 Dec · marked
  1 of 3 · 2 not marked yet` (` · 1 not marked` after the cutoff; `📅 Today ·
  Sun 06 Dec · not a working day`). No names in the text. Then `Tap a
  person.`
- **People chips**, two a row, eight a page, A to Z: the dot of the level
  (🟢 95% and above · 🟡 75% · 🟠 50% · 🔴 below · ⚪ no working day counted),
  the name, `marked/working` (`⚪ Person D · —` with no day counted). After
  them, A to Z, anyone who marked in the period and is not on the list
  today (A4): `🚪 Person E · 3 marked`; when such a chip exists the text
  gains `🚪 = marked in this period, not on the list today`. A button label
  is plain text; a long name is cut so the figure stays on the chip.
- **`◀ Back` / `Next ▶`** directly under the chips when there are more than
  eight.
- **Period chips** (the open one ticked; none ticked for a picked range),
  `📆 Pick dates`, `📅 By day`, `⬅ Back to menu`. No Refresh button: a tap
  on a period chip redraws the card.
- **Nobody is asked to mark:** the sentence of the setting (departments /
  list) stands in place of `Tap a person.`; chips of people who marked
  anyway are still offered.

### 2. One person — `u:<id>:<period>[:<filter>[:<page>]]`

Closed (as it opens):

```
👤 Person A · Last month · 01 Nov – 30 Nov 2026
✅ Marked 22 of 25 working days (88%)

Tap a filter to see its days.

[✅ Marked · 22]  [⏳ Not marked · 3]
[🕘 After 09:30 · 5]  [✍️ By an admin · 2]
[📋 All days · 25]
[📅 7d] [📅 Week] [📅 Month] [✅ 📅 Last month]
[📆 Pick dates]  [⬅ Back to report]
```

A filter open (the same message):

```
👤 Person A · Last month · 01 Nov – 30 Nov 2026
✅ Marked 22 of 25 working days (88%)

⏳ Not marked · 3 days
Mon 09 Nov
Tue 17 Nov
Wed 25 Nov

[✅ Marked · 22]  [⏳ Not marked · 3 ✓]
[🕘 After 09:30 · 5]  [✍️ By an admin · 2]
[📋 All days · 25]
(the same two rows below)
```

- **Head.** `👤 <name> · <period line>`; `ℹ️ Not on the attendance list
  today.` (A4); `ℹ️ Counted from <day>, the day they were added.` /
  `…, their first mark.` (A3); `✅ Marked x of y working day(s) (z%)`, or
  `No working day to count in this period.`; `➕ Marked on a day off: n
  (outside the totals)`; `⏳ Today is not marked yet (outside the totals).`
  The counts of not marked, after the deadline and by an admin are on the
  filter chips, not repeated as lines.
- **Filter chips**, in this order, two a row, a chip whose count is zero
  not drawn: `✅ Marked · n` · `⏳ Not marked · n` · `🕘 After <deadline> · n`
  · `✍️ By an admin · n` · `❔ Time not recorded · n` (A7) · then alone on
  its row `📋 All days · n` (every day the card lists, in order: marked, not
  marked, today not marked yet, a mark on a day off). The open filter ends
  ` ✓`; tapping it again closes the list (`u:<id>:<period>`); tapping
  another switches.
- **The list** under the head: `<icon> <filter> · n day(s)`, then one plain
  line a day — a marked day `Fri 06 Nov · Lagos office · 09:51 🕘 ✍️` (the
  place, the time, 🕘 when after the deadline, ✍️ when an admin made it;
  `time not recorded` in place of a time that cannot be read), a day with no
  mark `Mon 09 Nov` (in All days: `Mon 09 Nov · not marked`, `· not marked
  yet`, `· day off` after a mark on a day off). Twelve lines a page (A6),
  `page 1 of 2` under them, `◀ Back` / `Next ▶` directly under the filter
  chips.
- **Period chips** keep the person and the open filter
  (`u:<id>:<new period>:<filter>`); **`📆 Pick dates`** too (the calendar
  returns to the same person with the same filter). A filter that has no
  day in the new period opens the card closed.
- **`⬅ Back to report`** opens screen 1 for the same period. *(The layout
  shown to the owner also drew `👥 Change person`; it led to the same
  screen, so there is one button.)*

### 3. By day — `d:<period>[:<page>]`, then `y:<period>:<day>[:<page>]`

```
📅 By day
Last month · 01 Nov – 30 Nov 2026
25 working days · page 1 of 4

Tap a day.

[Mon 02 Nov · 2/2]  [Tue 03 Nov · 2/2]
[Wed 04 Nov · 1/2]  [Thu 05 Nov · 2/2]
[Fri 06 Nov · 2/2]  [Sat 07 Nov · 1/2]
[Mon 09 Nov · 1/2]  [Tue 10 Nov · 2/2]
[Next ▶]
[📅 7d] [📅 Week] [📅 Month] [✅ 📅 Last month]
[⬅ Back to report]
```

One chip a working day of the period (up to today), oldest first, two a
row, eight a page: `marked/counted` that day (people not yet added that day
are not counted); today before the cutoff ends ` ⏳`. A day opens:

```
📅 Wed 04 Nov 2026
Marked 1 of 2

✅ Person A · Lagos office · 08:42
⏳ Person B · not marked

[⬅ Back to days]
```

Marked first (by time), then `not marked yet`, then `not marked`, each A to
Z; a person who marked and is not on the list today is listed after them
with `(not on the list today)`; twelve lines a page. `⬅ Back to days` opens
the page of chips that holds the day.

### The calendar, the failed read, the old button

**Pick dates** — the Sales Report's two taps, unchanged from the first
build: `From which date? Tap a day.`, then `From 12 Nov 2026 — to which
date? Tap a day.` with the start day marked and the days before it inert.
Opened from the report it returns to the report; opened from a person's
card it returns to that person with the filter that was open
(`c:<who>:<period>`, who = `a` · `<id>` · `<id>.<filter>`).

**A sheet that cannot be read** (A5) — the message of the first build, with
`🔁 Refresh` (the same tap again) and `⬅ Back to menu`. The only Refresh
button left.

**A button that is out of date** (a period that is no longer one, a person
or a day that is not there, a filter that is not one) — `This button is out
of date. / Open the report again.` with `📊 Open the report`.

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
- **A person who left and was added again** keeps their old marks, so
  their count starts at the first of those marks (A3) and the working days
  between leaving and coming back read `Not marked`. The Users sheet does
  not record the day a person left, so the bot cannot leave that gap out:
  the owner's word on whether such a gap should be counted.
- **The deadline and the cutoff are read as a whole time cell**: `09:30`,
  `9:30`, `09:30:00`, `9:30 PM`. Anything else reads as the default (09:30,
  23:30); the card prints the time it used (`After 09:30`). The chase reads
  the same cells in 24-hour form only.
- **Today's Full View, Mark on Behalf and the admin hub's Today panel still
  count the Required Users list alone** — not touched by this change (R1).
- **The everyone card for a period that ends today shows the Today block
  for the audience only**; an admin's or leaver's mark today is named under
  `Also marked, not on the list today`.
- **Nothing has run on a real phone or sheet.**

## Independent review (09-Dec-2026)

Three readers (the figures, the screens and buttons, regressions and the
documents), each finding then attacked by a second reader. Eight points
confirmed, none serious, all closed with a test:

1. The card called a count that starts at a first mark "the day they were
   added" (three findings, one cause). The figures now say which of the two
   decided and the card names it; BUSINESS_RULES §24 states the rule.
2. A mark with an empty time cell counted silently as on time, and on a day
   with two rows it hid the other row's time and its late mark. Now: a
   readable row is preferred, and an unreadable time reads
   `time not recorded` (A7).
3. A deadline or cutoff typed as `9:30 PM` was read as 09:30. Now read as
   21:30; a cell that is not wholly a time reads as the default.
4. Long place names squeezed the last days of a page into a `…and 2 more`
   line that no page showed in full. Now a page ends where the room runs
   out (`listPager.paginateWithin`) and the place is cut at 60 characters.
5. A made-up range key (`Dzzzzzz.zzzzzz`) threw instead of drawing the
   out-of-date card. `dateRange.parseRangeKey` now answers "not a range";
   the Sales Report reads the same key as its last 30 days, as for any
   unreadable key.
6. A closing square bracket in a name or a place printed a backslash
   (`Store [x\]`). The report now escapes only what legacy Markdown can
   escape.

Checked and found right: the four periods at a month start, a year end and
on a Monday; marked + not marked = the working days counted; the deadline
compared in Lagos time; today before and after the cutoff; the everyone card
and the person card giving the same figures for the same person and period;
a failed read never showing a figure; every button of every screen with 150
people, 13-digit ids and a full year of marks (longest callback 57 bytes,
largest message 3,826 characters); a non-admin tap; the Sales Report's
calendar byte for byte in 384 cases; `getConfig` / `getAudience` unchanged
for the reminder, the chase, the digest and the admin screens; the new tests
under four time zones and two other dates.

Tests: `test/unit/services/attendanceReportFigures.test.js`,
`test/characterization/attendanceReportByDates.test.js`,
`test/characterization/attendanceReportCorners.test.js`,
`test/unit/utils/listPager.test.js`.

### The last check (09-Dec-2026)

Two more readers after the fixes: one attacked each fix, one carried out the
ten live-check steps through the real controller, button by button, and
checked every sentence of the project notes and of BUSINESS_RULES §24
against the code. All ten steps held. Five small points, all closed:

1. The calendar opened from a person's card took its title from the first
   Users row of the id, not the active one (a person added again under
   another name). It now reads the row the card reads.
2. A time cell that holds a day and no time (`2026-12-08`) was read as
   midnight and printed as 01:00, and could hide a real, later mark of the
   same day. It now reads `time not recorded`.
3. With Settings `ATTENDANCE_AUDIENCE` = `list` the report counts the
   Required list alone (as the reminder and the chase do), and the card's
   line for an empty audience gave a wrong reason. The line now names the
   setting; R3 and §24 say the count follows it.
4. The layout and step 4 quoted day lines with weekdays that are wrong for
   November 2026. Corrected.
5. A closed period with no working day said `no working day counted yet`.
   "Yet" is now printed only while today may still count.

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
   (`Tue 03 Nov · Lagos office · 09:51 🕘`, `Wed 04 Nov · not marked`).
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
