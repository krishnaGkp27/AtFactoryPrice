# MNU-2 — a personal row beside the fixed main menu

**Status: BUILT 24-Dec-2026 on the owner's word "Go with your recommendation and deploy" (placement B, the star, on by default). Section 7 is the build.**

## 1. The owner's words

- 10-Nov-2026 (AGT-1): "… make it adaptive to the usage of the users going ahead (as and when we had it
  before, where the chips get rearranged according to the usage)."
- 24-Dec-2026, on a screenshot of the main menu: "are you still rearranging the tiles on the basis of
  usage, personalised to that particular user?" Answer given: no. Rule 15 (17-Aug-2026) fixed the order
  ("Menu order is fixed and semantic, never sorted by usage") because the menu re-ordered itself between
  two openings. Offered: keep the grid fixed and add one personal row with the person's two most-used
  tiles. Owner: "Go with your recommendation, show me the layout first".

## 2. The layout (shown 24-Dec-2026)

The main menu's text, its grid, the order of the grid and `📋 More Options (n)` stay exactly as today.
One row of up to two buttons is added on the FIRST screen of a person's own chat:

```
👋 Hi Abdul (Operations)! What would you like to do?
[🛒 Sales & Marketing] [📦 Inventory]
[👥 CRM]               [💰 Finance]
[📍 Mark Attendance]   [📋 Tasks & Planning]
[🧵 Sell Bundles / Than] [🚚 Transfer Stock]     ← new
[📋 More Options (1)]
```

Two placements were drawn:

- **A, on top** (what was first offered): every grid tile moves one row down when the row appears and
  back up when it goes.
- **B, under the grid, above More Options** (recommended after the review): no grid tile ever moves;
  only More Options sits one row lower. After More Options the full grid is drawn as today, without the
  row, so nothing shifts and no tile shows twice.

A button reads as the tile reads in its own section, its own icon and name (`🚚 Transfer Stock`), and
opens the tile exactly as from its section. As first deployed on 24-Dec-2026 the button carried a star
in place of the icon (`⭐ Transfer Stock`); the owner had it removed the next day (section 8).

## 3. The rules (as built)

1. **What counts.** A tile opened by a tap (Postgres `usage_events`, surface `tap`, event `tile_tapped`,
   recorded since ANL-1 while Railway `ANALYTICS_ENABLED=1`). Typed script lines do not count. A tap on
   a tile's button anywhere counts (a reminder card too), and so does a tap on the starred button.
2. **The window.** The last four complete weeks, Monday to Sunday, Lagos. The row can change only on a
   Monday morning and is the same all week.
3. **The measure.** The number of different days on which the tile was opened, not raw taps (one busy
   sitting counts once). A tile needs at least 5 different days. The top two; a tie of days goes to the
   tile with more taps, then to the tile that comes first in the menu register. Inside the row the two
   are drawn in register order.
4. **Which tiles may appear.** Only tiles the person can reach in their menu at that moment (checked at
   every draw against the same list the grid is built from, so a tile whose access was removed leaves at
   once), and only tiles that are not already an entry of their first screen. Never the hidden customer
   tiles, never a tile whose button is not an `act:` tile (Remove Customer, Promote to Admin, Deactivate
   User).
5. **When no row is drawn.** Fewer than two tiles qualify: one wide button; none: the menu is byte for
   byte as today. No row for a marketer, a salesman or a linked customer, in a group chat, with
   recording off, or when the counts have not been read yet (counts are read once for everyone in the
   background and kept in memory; what is kept is the COUNTS, never the chosen row; how long a menu may
   wait is in section 7).
6. **Settings `MENU_PERSONAL_TILES`**: 2 (default) = one row of two, 1 = one tile, 0 = no row (the words
   off / no / false / none are read as 0). Live within the settings cache. The bot does not add the row
   to the sheet: it is added by hand.
7. **A starred tap ends a live flow** the way a section tap does (the tile is otherwise reached only
   through its section, which does), and is recorded as a tap on that tile.

## 4. What the build touches

- New `src/services/menuFavourites.js` (the pure pick, the one background read with a query time limit,
  the in-memory counts) with unit tests, and a characterization test over the real controller (the test
  harness has no database, so the counts reader is injected; every existing menu test stays unchanged).
- `telegramController.js` (ask-first; the owner's go covered it): 27 lines added, 9 removed (three of the
  changes are comments that still said the menu is sorted by usage). The builder gets the chat so a group never gets a
  row; the row is added on the first screen; the starred tap ends a live flow.
- `usageTracker.js`: the starred tap is counted as its tile.
- `settingsRepository.DEFAULTS`, the blank-cell test, the toggles table in the project note.
- BUSINESS_RULES rule 15, fifth bullet: a dated amendment (the grid's order stays fixed and semantic;
  one personal row may show up to two of the person's own most-opened tiles; it never shows a tile the
  person may not open). The MNU-1 spec and two controller comments state the same rule and are updated
  with it.
- No sheet, no new table, no action code, no `approvalEvents.js` or `risk/evaluate.js` change.

## 5. How the draft was checked (24-Dec-2026)

Three independent reviewers (the usage data; every place the menu is drawn; the locked rules and the
row's behaviour over time), each finding attacked by a second reader: 28 findings, none refuted, one
filed as major and confirmed in part.

- **The major one (F1): a row above the grid moves the whole grid** each time the row appears or goes,
  which is the fault rule 15 was written against. A simulation of the first draft's rule (a sliding
  30-day window, raw taps) changed the row up to 19 times in 180 days for two tiles in a near tie.
  Answered by placement B and by rules 2 and 3 above.
- Adopted from the others: counts are cached, never the row (rule 18 would otherwise be broken for the
  sales tiles); never in a group chat (the menu IS drawn in groups); candidates come from what the grid
  surfaces, not from the raw allowed list; the database read gets a real time limit and never holds a
  menu draw (the pool has none today); `📋 More Options` itself is recorded as a tile tap and must be
  dropped before ranking; the row is drawn on the first screen only.
- Known and accepted: the row means "most tapped", not "most used" (typed lines are not counted); taps
  are recorded before a tile's own refusal; a shared phone gets one row for everyone who uses it; a tile
  stays about four weeks after a person stops opening it; an old menu message left in the chat keeps the
  buttons it was drawn with (as every old keyboard does today).
- Not checked: since when production records usage (the nightly usage summary ran on 23 and 24-Dec, so
  it is on; the agent has no key to read the figures). With less than four weeks of data the rows fill
  in gradually.

## 6. The owner's word

24-Dec-2026: "Go with your recommendation and deploy". Read as: placement B (under the grid), the star in
front of the tile's name, on by default; the controller lines and the amendment of rule 15 are covered.

## 7. The build (24-Dec-2026)

- `src/services/menuFavourites.js`: `weekWindow` (four complete Lagos weeks; the key is this week's
  Monday), ONE read of `usage_events` for everyone (`SQL`; a per-query limit of 8 s and an outer limit
  of 10 s; one read in flight; a failure is remembered for ten minutes), the counts kept in memory,
  `candidatesFrom` (what the grid surfaces, minus first-screen entries; only plain `act:` tiles),
  `pick`, `rowFor` (never throws), `tileOf`, `warm`.
- **The menu does not wait for the database.** `usageTracker.init()` reads the window at start-up
  (`warm`), so the first menu normally has its row. If nothing has been read yet, ONE draw per process
  waits at most 700 ms; every other draw is drawn at once, without the row. On a Monday the old row
  stays while the new week is read.
- **The off switch holds, and comes first.** Settings is read before anything else, with the STRICT
  read (the plain read answers the in-code defaults when the sheet fails, which would switch a row back
  on that the owner had switched off), through the repository's 30 s cache, which the menu builder's own
  Settings reads have already filled: the row costs no extra sheet read in the ordinary case. With `0`
  in the cell nothing else is asked, the database included. One read in flight is shared by every draw.
  A sheet that cannot be read keeps the last value read; a sheet that does not answer is waited for
  1.5 s by one draw, and by no other draw while that same read is out; until Settings has been read once
  in a process there is no row. A cell that starts with a number is that number (`0 tiles` is 0); the
  words off, no, none, false, zero, disabled are 0; any other text is the default 2.
- The starred button's callback is `act:__fav__:<the tile's recorded name>`. The controller's `act:`
  handler ends a live flow (as a section tap does), remembers the tile's section for the Back footer,
  and opens the tile through the tile's own case. A button that names no tile draws the first screen
  again and ends nothing. `usageTracker.classifyCallback` records the tap as the tile's own
  (`meta.via = 'fav'`).
- The row is drawn only on the first screen, only when the chat is the person's own
  (`String(chatId) === String(userId)`), never for a field role. The builder gained a third argument,
  the chat; both wrappers pass it.
- Settings `MENU_PERSONAL_TILES` (default 2; 1; 0 = no row; never more than 2).
- Tests: `test/unit/services/menuFavourites.test.js` (33), `test/characterization/menuPersonalRow.test.js`
  (22). In every other test the row does not exist: the harness has no database, so recording is off.

### How the build was checked

- The full gate on the code that went live: tests, smoke, lint with 0 errors (figures in the project
  note's row).
- An independent review of the build before the deploy: three reviewers (the service; the controller
  and every screen it could disturb; the rules, documents and tests), each finding attacked by a second
  reader, and 168 faults planted in the new code to test the tests. No major fault: no way was found to
  show or open a tile a person may not open, to move a grid tile, or to break an existing screen. The
  reviewers compared a starred tap with the tile's own tap for all 94 tiles and two people (188 the
  same, 0 different) and the grid with and without the row in 900 random draws (never different).
- What the review found, all closed before the deploy: `MENU_PERSONAL_TILES = 0` did not hold while the
  Settings sheet could not be read (the plain read answers the default 2); every menu draw waited
  700 ms while the first read was still running, not one draw; no test covered the real start-up read
  or the real on-switch; a test of the field-role guard could not fail; two controller comments still
  said the menu is sorted by usage. 41 of the 168 planted faults survived; the 21 that could change an
  outcome each have a test now.
- The corrections were then checked by two more independent readers, each with a second reader, who
  ran them through the real Settings repository and the real controller: the corrections do what they
  say (the off switch through an outage and at a restart, one waiting draw among several drawn at the
  same moment, no extra sheet read in the ordinary case). They raised two more small points, both
  closed: with the counts looked at before Settings, a `0` no longer stopped the database from being
  asked, and a `0` typed while the only menus drawn were those of people with nothing recorded was not
  remembered through an outage (Settings is read first again, by every draw); and reads of the row could
  answer out of order (one shared read now). They also asked for a test of several menus drawn at the
  same moment and of the state a process really starts from: both added. That last round of changes was
  checked by its tests, planted faults and the full gate, not by another reader.
- The SQL was not run on a real Postgres server (none is reachable from the build machine): it was read
  against the driver and a stand-in server. A statement Postgres refuses fails safe: no row, one line in
  the log, asked again after ten minutes. Nothing has run on a phone.

### The owner's live check

1. `/menu` on your phone: the grid as before; under it your own row, or no row when fewer than five
   days of taps are recorded for any tile outside your first screen.
2. Tap a starred tile: it opens as from its section.
3. `📋 More Options`: the full grid, no row. `⬅ Back`: the first screen with the row.
4. An employee's phone: their own two tiles, only ones they may open.
5. To switch it off: add a Settings row `MENU_PERSONAL_TILES` with the value `0` (the bot does not add
   the row). Within half a minute no menu has the row. `2` or deleting the row brings it back.

### Limits

- The row means "most tapped": typed lines are not counted, and a tap on a tile's button anywhere
  counts (a reminder card too).
- A shared phone gets one row for everyone who uses it.
- A tile stays about four weeks after a person stops opening it.
- An old menu message left in the chat keeps the buttons it was drawn with. A starred button on such a
  message still opens its tile after the person's access to it was removed, exactly as the tile's own
  button on an old section screen does today: the tile's own guards decide, the menu does not.
- After a restart, if the database or the Settings sheet cannot be read, menus have no row until a read
  succeeds (the database is asked again at the first menu drawn ten minutes or more after a failure);
  the grid is not affected. If the Monday read keeps failing, last week's row stays until it succeeds.
- The longest one menu can wait for the row is about 2.2 s, once: 700 ms for the first read of the
  counts and 1.5 s for a Settings sheet that does not answer. The menu builder's own Settings reads,
  which are older and have no limit, come before either.
- `0` hides the row and stops the weekly read; the one read at start-up is still made.
- To take the row away, use Settings `0`, not a rollback of the code: with the code rolled back, a
  starred button left on an old menu message answers "Feature coming soon".

### Noticed, not changed (the owner's word)

- The Settings cache itself (every reader, older than this build): two Settings reads that overlap and
  answer out of order leave the older value in the 30 s cache. For the row this can matter only when a
  read hangs across an edit of the cell and the sheet then fails before the next read.

- A person who is asked to mark attendance and whose department also lists another Human Resources
  tile gets Human Resources as a section, and that section's screen does not list 📍 Mark Attendance
  (the menu builder adds the tile for the attendance audience; the section screen does not). Older than
  this build. Such a person can now reach the tile from their row once it qualifies; the section screen
  itself needs a change in the controller.

## 8. The star removed (25-Dec-2026)

Owner, on the live row: "Can you remove this star button, Let the original icon be placed there, All
other arrangements looks good."; on the understanding sent back: "Please make quick changes so I can
test live".

- A row button now reads `<the tile's own icon> <its name>`, exactly as the tile's button in its
  section (`menuFavourites.buttonFor`). Nothing else changed: the place of the row, how its tiles are
  chosen, who gets it, the switch, the callback (`act:__fav__:<tile>`) and what a tap does.
- The row is no longer marked as personal: it reads as two more tiles under the grid. Said to the
  owner before the change.
- A menu message drawn before the change keeps its starred buttons until the menu is drawn again;
  both forms open the same tile.
- One line of code in the row's own file; no change to the main controller, a sheet or a setting. The
  tests tell the row by its callback, never by a sign in its text, and one test holds every row button
  against its tile's own icon and name.
