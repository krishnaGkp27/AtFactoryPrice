# ATT-RPT-2 — attendance by dates and by person

**Status:** built 09-Dec-2026 on top of ATT-RPT-1 (🗓 Attendance Report); the
screens rebuilt 10-Dec-2026 as short cards with drill-downs (R7, at the
owner's word: the people as chips, a person's days behind word filters as
plain lines); deployed 10-Dec-2026 on the owner's word ("Deploy the
attendance report on the live bot"). Tested offline before the deploy; the
live check is the owner's.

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
| R4 | **After the deadline** is counted and shown on the person's card as the filter chip `🕘 After 09:30 · 3` (first build: a line `After 09:30: 3`) (the time is Settings `ATTENDANCE_DEADLINE_TIME` as it is set today). It is worked out when the card is drawn; nothing is stored. |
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
| A7 | A mark made after the deadline counts under `After 09:30` whoever made it; a mark an admin made also counts under `✍️ By an admin` and carries ✍️ on its line. A mark whose time cell is empty or unreadable counts as marked, reads `time not recorded` on its line and is counted under `❔ Time not recorded`, never under `🕘 After 09:30`. (These are the filter chips of the person's card, R7.) When a day holds two rows the earlier one is used, and a row with a readable time is preferred to one without. | The figures are literal. |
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

**A button that is out of date** (a period that is no longer one, a day
that is not a working day of the period, a filter or a page that cannot be
read) — `This button is out of date. / Open the report again.` with `📊 Open
the report`. A person who is on neither the Users sheet nor the Attendance
sheet draws the same card with `No one with this id is on the Users sheet or
the Attendance sheet.` as its first line. A page number past the end of a
list is not out of date: it shows the list's last page.

## What does not change

The Sales Report's screens and buttons, byte for byte (its two test files
stay as they are). Marking attendance, the reminder, the chase, the admins'
notice, the settings. No mark is written, corrected or deleted here.

## How it is built

- **The figures** — `src/services/attendanceReportService.js`:
  `personFigures` (pure: one person, a period, the rows, the settings, the
  clock — A1), `buildReport` (everyone), `personReport` (one person),
  `listPeople` (A4), `resolvePeriod` (`7d` · `wk` · `mo` · `lm` ·
  `D<from>.<to>`). One read of Settings, Users and the Attendance sheet per
  card, each strict (A5): `settingsRepository.getAllStrict`,
  `usersRepository.getAll`, `attendanceRepository.getAllStrict`. The
  audience is `attendanceService.audienceFrom(cfg, users)` (R3).
- **Added for R7** (same file, nothing that existed changed what it returns):
  - `filterDays(figures, key)` and `filterCounts(figures)` — the days a
    filter lists and the count of every filter, both pure, both from one
    person's figures (`FILTER_KEYS` = `m n l a t x`). A chip's count is the
    length of its list, so the two never disagree; each working-day count
    equals the figure of the same name (`marked`, `notMarked`, `late`,
    `byAdmin`, `noTime`).
  - `dayReport({ period, day, now })` — one working day, built from each
    person's `personFigures` over the period (A1): marked (by time), not
    marked yet, not marked (A to Z), and the people not on the list today
    who marked. Its `Marked x of y` is the day chip's `x/y`. A person whose
    count starts after the day is not listed. A day that is not a working
    day of the period up to today answers `badDay`; a failed read answers
    `{ ok:false, what }`.
  - `buildReport().others` carries `marked` (the days of the period the
    person marked, working days and days off): the figure on the 🚪 chip.
    `people` keeps its order (ranked by percent, as smoke S22.3 pins); the
    flow sorts a copy A to Z.
- **The date range** — `src/utils/dateRange.js` (shared with the Sales
  Report, unchanged): the `D<from>.<to>` key, the label, `dayNo` / `isoOf`
  (a day carried on a button as a base-36 day number), the two-tap grid.
- **The screens** — `src/flows/attendanceReportFlow.js`, namespace
  `atd_rpt:` only (the controller already routes it; not edited). Every tap
  re-checks admin (`Admin only.` and nothing drawn for anyone else). No
  screen needs a session: every button carries the person's id, the period,
  the filter and the page itself (A8), so a card tapped after a restart
  draws the same card. The flow sets its session only when there is none or
  it is its own. Names and places in text are escaped (`]` left alone) and
  never sit inside bold; a button label is plain text.

| Callback | Carries |
|---|---|
| `atd_rpt:p:<period>[:<page>]` | the report, a page of people chips |
| `atd_rpt:u:<id>:<period>[:<filter>[:<page>]]` | one person; `filter` = `m` Marked · `n` Not marked · `l` After the deadline · `a` By an admin · `t` Time not recorded · `x` All days; `page` = page of its day lines |
| `atd_rpt:d:<period>[:<page>]` | By day, a page of day chips |
| `atd_rpt:y:<period>:<day>[:<page>]` | one day (`day` = base-36 day number since 2000-01-01), a page of its lines |
| `atd_rpt:c:<who>:<period>` | the start-day grid; `who` = `a` (the report), `<id>` or `<id>.<filter>` (a person, with the filter that was open); `period` = the card ⬅ Back returns to |
| `atd_rpt:s:<who>:<period>:dd:<ISO>` · `:dm:<YYYY-MM>` · `:noop` | start-grid cells |
| `atd_rpt:e:<who>:<period>:<from>:dd:<ISO>` · `:dm:<YYYY-MM>` · `:noop` | end-grid cells (the start day rides the button as ISO) |
| `atd_rpt:tab:<7d\|week\|month>` | an ATT-RPT-1 card still on a phone: the report |

The first build's `atd_rpt:l:<page>:<period>` (the people list) never went
live and is gone: an old or unknown verb draws the out-of-date card. The
longest button is the end grid's day cell opened from a person's card with
a filter open: **62 bytes** with a 16-digit id and a picked range
(`atd_rpt:e:1234567890123456.m:D7kk.7lb:2026-11-12:dd:2026-12-09`), measured
in `attendanceReportCorners.test.js`. Every other button is shorter (a
person's page button is 40 bytes with a 16-digit id).

**Choices the contract left open, and what was decided:**

- The report's `<n> people` counts the people asked to mark; the 🚪 chips
  are not in that count. The `🚪 = …` line is printed when the page on
  screen shows a 🚪 chip.
- A name on a chip is cut at 22 characters with `…` so the figure stays on
  the chip. `🚪 <name> · <n> marked` counts days marked in the period,
  working days and days off alike.
- The person card closed reads `Tap a filter to see its days.`; with no day
  at all (no chip) it reads `No day to list.` The `📋 All days` chip is drawn
  only when its count is not zero. A button that names a filter whose count
  is zero (an old button, or a period chip that kept it) draws the card
  closed.
- Under a filter other than All days a day with no mark is the date alone
  (`Mon 09 Nov`); a marked day with no place and a readable time reads
  `Fri 06 Nov · 09:51`.
- The day chip ends ` ⏳` while somebody counted that day has not marked yet
  (today before the cutoff); when everyone has marked today it has no ⏳.
- The day card: the title in bold (`📅 *Mon 23 Nov 2026*`), `Marked x of y`
  (` · n not marked yet` on today before the cutoff); `⏳ <name> · not
  marked yet` / `⏳ <name> · not marked` (the drawing's ⏳ for both); a 🚪
  person reads `✅ <name> · <place> · <time> (not on the list today)`,
  listed by time; when a line carries 🕘 or ✍️ the card ends `🕘 after
  09:30 · ✍️ marked by an admin`. A day with nobody to list reads `Nobody
  to list for this day.` A day button whose number no calendar holds, a day
  outside the period, a Sunday or a day after today draws the out-of-date
  card.
- `⬅ Back to report` opens the report's first page for the period.
- The end grid carries its start day as ISO, as the first build did (62
  bytes is within the limit; a base-36 start day was not needed).
- Smoke S22.6 checked that the people's names were in the card's TEXT. In
  R7 they are on the chips: S22.6 now checks the chips carry the name and
  the total and the text carries no name. `buildReport`'s shape is unchanged
  apart from the added `others[].marked`.

Tests: `test/unit/services/attendanceReportFigures.test.js` (the figures,
`filterDays` / `filterCounts`, `dayReport`, the report and person views),
`test/characterization/attendanceReportByDates.test.js` (the screens through
the real controller), `test/characterization/attendanceReportCorners.test.js`
(the corners of the review, the 64-byte measure), `scripts/smoke.js` S22.

## Not done

- **No export** (`toCsv` exists, no button) and **no per-day evidence** (a
  day line does not open that day's selfie or distance): the owner's word.
- **No holiday or leave list.** A public holiday on a working weekday
  counts as `Not marked` (R5 says why the word is not `Absent`).
- **Who was asked to mark on a past day is not recorded.** The audience is
  read as it is today: a person who changed department or left is counted
  by today's Users sheet (a leaver appears as a 🚪 chip only when they
  marked in the period). The deadline and the cutoff are today's settings
  too.
- **Only a `present` row counts as a mark** (an empty status reads present).
- **A person who left and was added again** keeps their old marks, so
  their count starts at the first of those marks (A3) and the working days
  between leaving and coming back read `Not marked`: the owner's word.
- **The deadline and the cutoff are read as a whole time cell**: `09:30`,
  `9:30`, `09:30:00`, `9:30 PM`. Anything else reads as the default.
- **The report has no Refresh button** (R7): a tap on the open period chip
  redraws it. The failed-read card is the only one with `🔁 Refresh`.
- **By day has no Pick dates button** (the contract's drawing has none):
  pick the dates on the report, then open By day.
- **Today's Full View, Mark on Behalf and the admin hub's Today panel still
  count the Required Users list alone** — not touched (R1).
- **Nothing has run on a real phone or sheet.**

## Independent review (09-Dec-2026)

*About the first build of 09-Dec (one tall card). The fixes it records still
stand in the screens of R7.*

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

*About the first build of 09-Dec, as above. Its fixes still stand.*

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

### The review of the rebuilt screens (10-Dec-2026)

Three readers again (the figures on the new screens, every screen and
button through the real controller with 20 people, the tests and the
documents), each finding attacked by a second reader. No wrong figure, no
crash, no dead button, nobody else's data: the chips, the person cards, the
filter lists and the day cards agreed for every person and period tried,
before and after the cutoff and under three time zones; the layout matched
the drawings line by line; all ten live-check steps were carried out. Five
points confirmed, one in the code:

1. With `ATTENDANCE_AUDIENCE` = `list` and an empty Required list, the
   card's sentence printed the setting's name with a bare underscore.
   Telegram's Markdown refuses such a card, so each tap left the old card
   and sent a new plain one. The name is now escaped; a test draws that
   card through a bot that refuses what Telegram refuses.
2. R4, A7 and BUSINESS_RULES §24 quoted lines of the first build (`After
   09:30: 3`, `Marked by an admin`): now the filter chips.
3. Live-check steps 3, 8 and 9 quoted what an admin would not see as
   written (All days counts a day-off mark; By day opens on the oldest day;
   today's card says `not marked yet`).
4. The project notes still described the first build: rewritten.

A last reader then drew every screen through a bot that refuses what
Telegram refuses (names and places full of `_ * \` [ ]`, a place of only
underscores, each of the three failed reads on each screen) and carried out
the ten live-check steps again: nothing refused, every step as written, no
wrong figure. Two sentences of the documents were corrected (what an unknown
person and a page past the end draw).

Refuted: the report card being taken down by the session janitor after
about 35 minutes without a tap (the house rule for every flow's card since
SJ-1, as for ATT-RPT-1's card); `listPeople` kept though no screen calls
it now (a tested service function, harmless).

## Owner: live check

Checked on a working day (Monday to Saturday) before 23:30.

1. Main menu → 📊 Reporting → 🗓 **Attendance Report**. The card reads
   `📊 Attendance Report` / `Last 7 days · <dates>` / `<n> working days ·
   <n> people`, then one line `📅 Today · <day> · marked x of y · …` with no
   names, then `Tap a person.` Under it: one chip per person, A to Z, with a
   dot and the total (`🟡 Abdul · 5/6`), two a row. With more than eight
   people the text ends `· page 1 of 2` on the third line and `Next ▶` sits
   under the chips. There is no `🔁 Refresh` button.
2. Tap `📅 Last month`. The second line reads `Last month · 01 Nov – 30 Nov
   2026`, the third `25 working days · …`, there is no `📅 Today` line, and
   the chip reads `✅ 📅 Last month`.
3. Tap a person's chip. The card reads `👤 <name> · Last month · 01 Nov –
   30 Nov 2026`, `✅ Marked x of 25 working days (z%)`, then `Tap a filter
   to see its days.` The filter chips read `✅ Marked · n`, `⏳ Not marked ·
   n`, `🕘 After 09:30 · n`, `✍️ By an admin · n` (a chip with 0 is not
   shown), and `📋 All days · 25` alone on its row (more than 25 when the
   person also marked on a day off: All days lists that mark too).
4. Tap `⏳ Not marked · n`. The same message now lists the days, one a line
   (`Mon 09 Nov`), under `⏳ Not marked · n days`, and the chip reads
   `⏳ Not marked · n ✓`. With more than twelve days the list ends `page 1
   of 2` and `Next ▶` sits directly under the filter chips.
5. Tap `✅ Marked · n`: the list switches to the marked days with place and
   time (`Mon 02 Nov · Lagos office · 08:42`; `🕘` when after the deadline,
   `✍️` when an admin marked). Tap `✅ Marked · n ✓` again: the list closes
   and the card reads `Tap a filter to see its days.` again.
6. Open `📋 All days · 25`, then tap `📅 Month`: the same person and the
   same filter, for this month.
7. Tap `📆 Pick dates` → `◀` to November → tap 12 → the card reads `From 12
   Nov 2026 — to which date? Tap a day.` → `▶` → tap a later day. You are
   back on the same person's card for that range, with All days still open,
   and no period chip is ticked.
8. Tap `⬅ Back to report`, then `📅 Month`, then `📅 By day`. The card
   reads `📅 By day` / `This month · <dates>` / `<n> working days`, and one
   chip per working day, oldest first, eight a page (`Mon 07 Dec · 2/3`);
   with more than eight days `Next ▶` shows the rest. Today's chip is the
   last one and ends `⏳` while someone has not marked yet.
9. Tap a past day. The card reads `📅 <day>` / `Marked x of y`, then
   `✅ <name> · <place> · <time>` for each mark and `⏳ <name> · not marked`
   for each person who did not (on today's card, before 23:30, the line
   reads `· not marked yet` and the second line `Marked x of y · n not
   marked yet`). Tap `⬅ Back to days`: the page of chips that holds that
   day.
10. On an employee's phone, 📊 Reporting does not offer 🗓 Attendance
    Report (admins only, as before).
